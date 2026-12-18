/**
 * Unified Lua 5.4 Sandbox Engine powered by `Wasmoon` (Lua 5.4 compiled to WebAssembly).
 *
 * Runs inside the dedicated Web Worker (`luaScript.worker.ts`) in browsers and directly in Node.js
 * unit tests. Enforces the exact same Lua 5.4 dialect, scrubbed globals (`io`, `os`, `package`,
 * `debug`, `dofile`, `loadfile`, `require`, `collectgarbage`), text-only `load`, read-only stdlib
 * proxies, per-script `_ENV`, instruction fuel + wall-clock deadline + C allocator memory cap, and
 * `DTLB` v1 binary Command Pattern protocol as Native `mlua` (`lua54` + `vendored`).
 *
 * ZERO React imports (100% Web Worker, publish-bundle, and Node test safe).
 */

import { LuaFactory, type LuaEngine } from "wasmoon"
import { LUA54_SANDBOX_PRELUDE } from "@/lib/luaScriptPrelude"
import {
  DEFAULT_LUA_SANDBOX_POLICY,
  LUA_PATCH_FIELD_MASK,
  LUA_PATCH_OPACITY,
  LUA_PATCH_POSITION,
  LUA_PATCH_ROTATION_DEG,
  LUA_PATCH_SCALE,
  LUA_PATCH_VISIBLE,
  decodeLuaScriptInput,
  encodeLuaScriptCommands,
  type LuaAlarmSeverity,
  type LuaAnimationControlAction,
  type LuaNodePatchCommand,
  type LuaNodeSnapshotEntry,
  type LuaSandboxPolicy,
  type LuaScriptCommand,
  type LuaScriptErrorKind,
  type LuaScriptInput,
  type LuaScriptLogLevel,
  type LuaTelemetrySample,
  type LuaTickBatchSnapshot,
} from "@/lib/luaScriptWire"

const SEVERITY_BY_CODE: readonly LuaAlarmSeverity[] = ["info", "warning", "critical"]
const ANIM_ACTION_BY_CODE: readonly LuaAnimationControlAction[] = [
  "play",
  "pause",
  "stop",
  "seek",
]
const LOG_LEVEL_BY_CODE: readonly LuaScriptLogLevel[] = ["debug", "info", "warn", "error"]
const ERROR_KIND_BY_CODE: readonly LuaScriptErrorKind[] = [
  "syntax",
  "runtime",
  "instructionLimitExceeded",
  "timeout",
  "memoryLimitExceeded",
  "sandboxViolation",
  "workerCrashed",
]

interface LuaRuntimeController {
  configure_policy(maxInst: number, maxDurationMs: number, maxMemoryBytes: number): void
  gc_collect(): void
  validate_syntax(code: string): string
  unload_script(scriptId: string): void
  clear_scripts(): void
  load_script(
    scriptId: string,
    name: string,
    targetNodeId: string | undefined,
    enabled: boolean,
    code: string,
  ): void
  run_tick(
    tickSeq: number,
    dtSec: number,
    elapsedSec: number,
    telemetryList: Array<Record<string, unknown>>,
    eventsList: Array<Record<string, unknown>>,
  ): number
  dispatch_event(targetNodeId: string | undefined, eventName: string, payloadJson: string): number
}

interface FlatNodeLookup {
  id: string
  px: number
  py: number
  pz: number
  rx: number
  ry: number
  rz: number
  sx: number
  sy: number
  sz: number
  visible: boolean
  opacity: number
}

const WASMOON_HOST_WRAPPER_LUA = `
local raw_host, prelude_src = ...
local wrapped_host = {
    now_ms = raw_host.now_ms,
    begin_invocation = raw_host.begin_invocation,
    end_invocation = raw_host.end_invocation,
    recover_after_oom = raw_host.recover_after_oom,
    emit_patch = raw_host.emit_patch,
    emit_switch_state = raw_host.emit_switch_state,
    emit_select_nodes = raw_host.emit_select_nodes,
    emit_node_highlight = raw_host.emit_node_highlight,
    emit_control_animation = raw_host.emit_control_animation,
    emit_badge_text = raw_host.emit_badge_text,
    emit_camera_pose = raw_host.emit_camera_pose,
    emit_fly_to_preset = raw_host.emit_fly_to_preset,
    emit_alarm = raw_host.emit_alarm,
    emit_event = raw_host.emit_event,
    emit_log = raw_host.emit_log,
    emit_error = raw_host.emit_error,
    get_telemetry = raw_host.get_telemetry,
    get_node = function(node_id)
        local d = raw_host.get_node_flat(node_id)
        if d == nil then
            return nil
        end
        return {
            id = d.id,
            position = { [1] = d.px, [2] = d.py, [3] = d.pz, x = d.px, y = d.py, z = d.pz },
            rotation = { [1] = d.rx, [2] = d.ry, [3] = d.rz, x = d.rx, y = d.ry, z = d.rz },
            scale = { [1] = d.sx, [2] = d.sy, [3] = d.sz, x = d.sx, y = d.sy, z = d.sz },
            visible = d.visible,
            opacity = d.opacity,
        }
    end,
}
local chunk, err = load(prelude_src, "@sandbox_prelude.lua", "t")
if not chunk then
    error("failed to load Lua 5.4 sandbox prelude: " .. tostring(err))
end
return chunk(wrapped_host, true)
`

const utf8Encoder = new TextEncoder()

function utf8ByteLength(s: string): number {
  return utf8Encoder.encode(s).byteLength
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now()
}

function classifyJsError(err: unknown): LuaScriptErrorKind {
  const text = err instanceof Error ? err.message : String(err)
  if (text.includes("__DT_ABORT_FUEL__")) return "instructionLimitExceeded"
  if (text.includes("__DT_ABORT_TIMEOUT__")) return "timeout"
  if (text.includes("not enough memory") || text.includes("__DT_ABORT_MEMORY__")) {
    return "memoryLimitExceeded"
  }
  if (text.includes("sandbox:")) return "sandboxViolation"
  return "runtime"
}

function extractStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string" && v.length > 0)
  }
  if (raw && typeof raw === "object") {
    const out: string[] = []
    const rec = raw as Record<string, unknown>
    for (let i = 1; i <= 100_000; i += 1) {
      const val = rec[String(i)]
      if (val === undefined) break
      if (typeof val === "string" && val.length > 0) out.push(val)
    }
    return out
  }
  return []
}

export interface LuaScriptSandboxOptions {
  /** Optional custom URL for `wasmoon/dist/glue.wasm` (used in Vite browser Workers). */
  wasmUri?: string
  /** Initial sandbox resource limits. */
  policy?: Partial<LuaSandboxPolicy>
}

/**
 * Sandboxed Wasmoon Lua 5.4 execution engine mirroring `engine-rs/crates/scripting/src/runtime/native.rs`.
 */
export class LuaScriptSandboxEngine {
  private readonly engine: LuaEngine
  private readonly runtime: LuaRuntimeController
  private policy: LuaSandboxPolicy
  private closed = false

  private readonly nodesById = new Map<string, LuaNodeSnapshotEntry>()
  private readonly telemetryByKey = new Map<string, LuaTelemetrySample>()
  private readonly patchOrder: Array<{ slotId: string; nodeId: string; key: string }> = []
  private readonly patchMap = new Map<string, LuaNodePatchCommand>()
  private readonly commands: LuaScriptCommand[] = []
  private emittedCommandCount = 0
  private emittedLogBytes = 0
  private commandCapWarned = false

  private constructor(
    engine: LuaEngine,
    runtime: LuaRuntimeController,
    policy: LuaSandboxPolicy,
  ) {
    this.engine = engine
    this.runtime = runtime
    this.policy = policy
  }

  /**
   * Initializes a new sandboxed Wasmoon Lua 5.4 VM and verifies the Lua 5.4 dialect.
   */
  static async create(options: LuaScriptSandboxOptions = {}): Promise<LuaScriptSandboxEngine> {
    const policy: LuaSandboxPolicy = {
      ...DEFAULT_LUA_SANDBOX_POLICY,
      ...options.policy,
    }
    // Override Emscripten default `_` (process.argv[1]) and `LANG` with pure ASCII so
    // `environ_get` never asserts on non-ASCII workspace paths (e.g. `backend\u200C`) or locales.
    const factory = new LuaFactory(options.wasmUri, {
      _: "./lua54",
      LANG: "C.UTF-8",
    })
    const engine = await factory.createEngine({
      openStandardLibs: true,
      traceAllocations: true,
    })

    const version = await engine.doString("return _VERSION")
    if (version !== "Lua 5.4") {
      engine.global.close()
      throw new Error(`expected unified Lua 5.4 runtime, got '${String(version)}'`)
    }

    // Create a placeholder instance reference populated once runtime controller returns.
    let selfRef: LuaScriptSandboxEngine | null = null

    const rawHost = {
      now_ms: () => nowMs(),
      begin_invocation: () => {
        if (!selfRef || selfRef.closed) return
        const cap = selfRef.policy.maxMemoryBytes
        selfRef.engine.global.setMemoryMax(cap > 0 ? cap : undefined)
      },
      end_invocation: () => {
        if (!selfRef || selfRef.closed) return
        // Lift memory cap while trusted host harness collects results/errors.
        selfRef.engine.global.setMemoryMax(undefined)
      },
      recover_after_oom: () => {
        if (!selfRef || selfRef.closed) return
        selfRef.engine.global.setMemoryMax(undefined)
        try {
          selfRef.runtime.gc_collect()
        } catch {
          // ignore GC error
        }
      },
      emit_patch: (
        slotId: string,
        nodeId: string,
        flags: number,
        px: number,
        py: number,
        pz: number,
        rx: number,
        ry: number,
        rz: number,
        sx: number,
        sy: number,
        sz: number,
        visible: boolean,
        opacity: number,
      ) => {
        selfRef?.recordPatch(typeof slotId === "string" ? slotId : "", {
          nodeId: String(nodeId),
          flags: (Number(flags) >>> 0) & LUA_PATCH_FIELD_MASK,
          position: [Number(px), Number(py), Number(pz)],
          rotationDeg: [Number(rx), Number(ry), Number(rz)],
          scale: [Number(sx), Number(sy), Number(sz)],
          visible: Boolean(visible),
          opacity: Number(opacity),
        })
      },
      emit_switch_state: (slotId: string, nodeId: string, stateName: string) => {
        selfRef?.pushCommand({
          kind: "switchNodeState",
          slotId: typeof slotId === "string" ? slotId : "",
          nodeId: String(nodeId),
          stateName: String(stateName),
        })
      },
      emit_select_nodes: (slotId: string, nodeIdsRaw: unknown) => {
        selfRef?.pushCommand({
          kind: "selectNodes",
          slotId: typeof slotId === "string" ? slotId : "",
          nodeIds: extractStringArray(nodeIdsRaw),
        })
      },
      emit_node_highlight: (
        slotId: string,
        nodeId: string,
        color: string | null | undefined,
        intensity: number,
        pulseHz: number,
      ) => {
        const col = typeof color === "string" && color.length > 0 ? color : undefined
        selfRef?.pushCommand({
          kind: "setNodeHighlight",
          slotId: typeof slotId === "string" ? slotId : "",
          nodeId: String(nodeId),
          ...(col !== undefined ? { color: col } : {}),
          intensity: Number(intensity),
          pulseHz: Number(pulseHz),
        })
      },
      emit_control_animation: (
        slotId: string,
        nodeId: string,
        actionCode: number,
        clipName: string | null | undefined,
        speed: number | null | undefined,
        loopAnim: boolean | null | undefined,
        frame: number | null | undefined,
      ) => {
        const action = ANIM_ACTION_BY_CODE[Math.trunc(Number(actionCode))] ?? "play"
        const clip = typeof clipName === "string" && clipName.length > 0 ? clipName : undefined
        const spd =
          typeof speed === "number" && Number.isFinite(speed) ? Number(speed) : undefined
        const lp = typeof loopAnim === "boolean" ? loopAnim : undefined
        const fr =
          typeof frame === "number" && Number.isFinite(frame) ? Number(frame) : undefined
        selfRef?.pushCommand({
          kind: "controlAnimation",
          slotId: typeof slotId === "string" ? slotId : "",
          nodeId: String(nodeId),
          action,
          ...(clip !== undefined ? { clipName: clip } : {}),
          ...(spd !== undefined ? { speed: spd } : {}),
          ...(lp !== undefined ? { loopAnim: lp } : {}),
          ...(fr !== undefined ? { frame: fr } : {}),
        })
      },
      emit_badge_text: (
        slotId: string,
        nodeId: string,
        itemKey: string | null | undefined,
        text: string,
        textColor: string | null | undefined,
        fontSize: number | null | undefined,
      ) => {
        const key = typeof itemKey === "string" && itemKey.length > 0 ? itemKey : undefined
        const col = typeof textColor === "string" && textColor.length > 0 ? textColor : undefined
        const sz =
          typeof fontSize === "number" && Number.isFinite(fontSize) ? Number(fontSize) : undefined
        selfRef?.pushCommand({
          kind: "setNodeBadgeText",
          slotId: typeof slotId === "string" ? slotId : "",
          nodeId: String(nodeId),
          ...(key !== undefined ? { itemKey: key } : {}),
          text: String(text ?? ""),
          ...(col !== undefined ? { textColor: col } : {}),
          ...(sz !== undefined ? { fontSize: sz } : {}),
        })
      },
      emit_camera_pose: (
        px: number,
        py: number,
        pz: number,
        tx: number,
        ty: number,
        tz: number,
      ) => {
        selfRef?.pushCommand({
          kind: "setCameraPose",
          position: [Number(px), Number(py), Number(pz)],
          target: [Number(tx), Number(ty), Number(tz)],
        })
      },
      emit_fly_to_preset: (cameraId: string, presetId: string, durationSec: number) => {
        selfRef?.pushCommand({
          kind: "flyToPreset",
          cameraId: String(cameraId),
          presetId: String(presetId),
          durationSec: Number(durationSec),
        })
      },
      emit_alarm: (
        scriptId: string,
        nodeId: string | null | undefined,
        severityCode: number,
        code: string,
        message: string,
      ) => {
        const severity = SEVERITY_BY_CODE[Math.trunc(Number(severityCode))] ?? "warning"
        selfRef?.pushCommand({
          kind: "raiseAlarm",
          scriptId: String(scriptId),
          ...(typeof nodeId === "string" && nodeId.length > 0 ? { nodeId } : {}),
          severity,
          code: String(code),
          message: String(message),
        })
      },
      emit_event: (
        scriptId: string,
        targetNodeId: string | null | undefined,
        eventName: string,
        payloadJson: string,
      ) => {
        selfRef?.pushCommand({
          kind: "emitEvent",
          scriptId: String(scriptId),
          ...(typeof targetNodeId === "string" && targetNodeId.length > 0
            ? { targetNodeId }
            : {}),
          eventName: String(eventName),
          payloadJson: String(payloadJson),
        })
      },
      emit_log: (scriptId: string, levelCode: number, message: string) => {
        const level = LOG_LEVEL_BY_CODE[Math.trunc(Number(levelCode))] ?? "info"
        selfRef?.pushCommand({
          kind: "log",
          scriptId: String(scriptId),
          level,
          message: String(message),
        })
      },
      emit_error: (scriptId: string, kindCode: number, message: string) => {
        const errorKind = ERROR_KIND_BY_CODE[Math.trunc(Number(kindCode))] ?? "runtime"
        selfRef?.pushCommand({
          kind: "scriptError",
          scriptId: String(scriptId),
          errorKind,
          message: String(message),
        })
      },
      get_node_flat: (nodeId: string): FlatNodeLookup | undefined => {
        const node = selfRef?.nodesById.get(String(nodeId))
        if (!node) return undefined
        return {
          id: node.nodeId,
          px: node.position[0],
          py: node.position[1],
          pz: node.position[2],
          rx: node.rotationDeg[0],
          ry: node.rotationDeg[1],
          rz: node.rotationDeg[2],
          sx: node.scale[0],
          sy: node.scale[1],
          sz: node.scale[2],
          visible: node.visible,
          opacity: node.opacity,
        }
      },
      get_telemetry: (nodeId: string, metric: string) => {
        const sample = selfRef?.telemetryByKey.get(`${String(nodeId)}\0${String(metric)}`)
        if (!sample) return undefined
        return {
          node_id: sample.nodeId,
          metric: sample.metric,
          ...(sample.value !== undefined ? { value: sample.value } : {}),
          ...(sample.text !== undefined ? { text: sample.text } : {}),
          timestamp_ms: sample.timestampMs,
        }
      },
    }

    // Bootstrap the unified sandbox prelude via a temporary global that is scrubbed immediately.
    engine.global.set("__dt_boot_host", rawHost)
    engine.global.set("__dt_boot_prelude", LUA54_SANDBOX_PRELUDE)
    const runtime = engine.doStringSync(`
      local h = __dt_boot_host
      local p = __dt_boot_prelude
      __dt_boot_host = nil
      __dt_boot_prelude = nil
      local fn, err = load(${JSON.stringify(WASMOON_HOST_WRAPPER_LUA)}, "@wasmoon_wrapper.lua", "t")
      if not fn then error(err) end
      return fn(h, p)
    `) as LuaRuntimeController

    const instance = new LuaScriptSandboxEngine(engine, runtime, policy)
    selfRef = instance
    runtime.configure_policy(
      policy.maxInstructionsPerTick,
      policy.maxTickDurationMs,
      policy.maxMemoryBytes,
    )
    return instance
  }

  /**
   * Validates standard Lua 5.4 syntax using Wasmoon's real Lua 5.4 parser (no execution).
   * Returns `null` when valid or the Lua 5.4 compiler diagnostic message when invalid.
   */
  validateSyntax(code: string): string | null {
    if (this.closed) return "Lua 5.4 sandbox engine is closed"
    if (code.length > 0 && code.charCodeAt(0) === 0x1b) {
      return "sandbox: binary Lua bytecode is not permitted"
    }
    this.engine.global.setMemoryMax(undefined)
    try {
      const err = this.runtime.validate_syntax(code)
      return typeof err === "string" && err.length > 0 ? err : null
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    }
  }

  /** Returns current Lua VM heap allocation in bytes (via Wasmoon `traceAllocations`). */
  getMemoryUsedBytes(): number {
    if (this.closed) return 0
    return this.engine.global.getMemoryUsed()
  }

  /** Executes a typed [`LuaScriptInput`] and returns the resulting [`LuaScriptCommand`] batch. */
  handleInput(input: LuaScriptInput): LuaScriptCommand[] {
    if (this.closed) {
      return [
        {
          kind: "scriptError",
          scriptId: "__worker__",
          errorKind: "workerCrashed",
          message: "Lua 5.4 sandbox engine is closed",
        },
      ]
    }
    this.beginBatch()

    switch (input.kind) {
      case "configureSandbox":
        this.policy = { ...input.policy }
        this.engine.global.setMemoryMax(undefined)
        this.runtime.configure_policy(
          this.policy.maxInstructionsPerTick,
          this.policy.maxTickDurationMs,
          this.policy.maxMemoryBytes,
        )
        return []

      case "loadScripts": {
        this.engine.global.setMemoryMax(undefined)
        try {
          this.runtime.clear_scripts()
        } catch {
          // ignore
        }
        const maxSourceBytes =
          this.policy.maxMemoryBytes > 0
            ? Math.max(64 * 1024, Math.min(4 * 1024 * 1024, this.policy.maxMemoryBytes))
            : 4 * 1024 * 1024
        for (const script of input.scripts) {
          const codeBytes = utf8ByteLength(script.code)
          if (codeBytes > maxSourceBytes) {
            this.pushCommand({
              kind: "scriptError",
              scriptId: script.id,
              errorKind: "memoryLimitExceeded",
              message: `script source size (${codeBytes} bytes) exceeds limit (${maxSourceBytes} bytes)`,
            })
            continue
          }
          try {
            this.runtime.load_script(
              script.id,
              script.name,
              script.targetNodeId,
              script.enabled,
              script.code,
            )
          } catch (err) {
            this.recoverMemory()
            this.pushCommand({
              kind: "scriptError",
              scriptId: script.id,
              errorKind: classifyJsError(err),
              message: err instanceof Error ? err.message : String(err),
            })
          }
        }
        return this.collectBatch()
      }

      case "unloadScript":
        this.engine.global.setMemoryMax(undefined)
        try {
          this.runtime.unload_script(input.scriptId)
        } catch (err) {
          this.recoverMemory()
          this.pushCommand({
            kind: "scriptError",
            scriptId: input.scriptId,
            errorKind: classifyJsError(err),
            message: err instanceof Error ? err.message : String(err),
          })
        }
        return this.collectBatch()

      case "clearScripts":
        this.engine.global.setMemoryMax(undefined)
        try {
          this.runtime.clear_scripts()
        } catch {
          // ignore
        }
        return this.collectBatch()

      case "tickBatch":
        return this.executeTickBatch(input.batch)

      case "dispatchEvent":
        this.engine.global.setMemoryMax(undefined)
        try {
          this.runtime.dispatch_event(
            input.event.targetNodeId,
            input.event.eventName,
            input.event.payloadJson,
          )
        } catch (err) {
          this.recoverMemory()
          this.pushCommand({
            kind: "scriptError",
            scriptId: "__runtime__",
            errorKind: classifyJsError(err),
            message: err instanceof Error ? err.message : String(err),
          })
        }
        return this.collectBatch()

      case "shutdown":
        this.engine.global.setMemoryMax(undefined)
        try {
          this.runtime.clear_scripts()
        } catch {
          // ignore
        }
        const out = this.collectBatch()
        this.close()
        return out
    }
  }

  /**
   * Decodes a raw `DTLB` v1 binary [`LuaScriptInput`] buffer, executes it in Wasmoon Lua 5.4,
   * and returns a Transferable `DTLB` v1 binary [`LuaScriptCommand`] `ArrayBuffer`.
   */
  handleBinaryInput(buffer: ArrayBuffer | Uint8Array): ArrayBuffer {
    const input = decodeLuaScriptInput(buffer)
    const commands = this.handleInput(input)
    return encodeLuaScriptCommands(commands)
  }

  /** Releases the underlying Wasmoon WebAssembly Lua 5.4 state. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.nodesById.clear()
    this.telemetryByKey.clear()
    try {
      this.engine.global.close()
    } catch {
      // ignore double close
    }
  }

  private executeTickBatch(batch: LuaTickBatchSnapshot): LuaScriptCommand[] {
    const startMs = nowMs()
    this.loadSnapshot(batch)
    this.engine.global.setMemoryMax(undefined)

    const telemetryList = batch.telemetry.map((sample) => ({
      node_id: sample.nodeId,
      metric: sample.metric,
      ...(sample.value !== undefined ? { value: sample.value } : {}),
      ...(sample.text !== undefined ? { text: sample.text } : {}),
      timestamp_ms: sample.timestampMs,
    }))
    const eventsList = batch.events.map((ev) => ({
      ...(ev.targetNodeId !== undefined ? { target_node_id: ev.targetNodeId } : {}),
      name: ev.eventName,
      payload: ev.payloadJson,
    }))

    let executedScripts = 0
    try {
      const count = this.runtime.run_tick(
        batch.tickSeq,
        batch.dtSec,
        batch.elapsedSec,
        telemetryList,
        eventsList,
      )
      executedScripts = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
    } catch (err) {
      this.recoverMemory()
      this.pushCommand({
        kind: "scriptError",
        scriptId: "__runtime__",
        errorKind: classifyJsError(err),
        message: err instanceof Error ? err.message : String(err),
      })
    }

    this.nodesById.clear()
    this.telemetryByKey.clear()

    const out = this.collectBatch()
    const elapsedUs = Math.max(0, Math.round((nowMs() - startMs) * 1000))
    out.push({
      kind: "batchComplete",
      tickSeq: batch.tickSeq,
      elapsedUs,
      executedScripts,
    })
    return out
  }

  private recoverMemory(): void {
    this.engine.global.setMemoryMax(undefined)
    try {
      this.runtime.gc_collect()
    } catch {
      // ignore
    }
  }

  private beginBatch(): void {
    this.patchOrder.length = 0
    this.patchMap.clear()
    this.commands.length = 0
    this.emittedCommandCount = 0
    this.emittedLogBytes = 0
    this.commandCapWarned = false
  }

  private loadSnapshot(batch: LuaTickBatchSnapshot): void {
    this.nodesById.clear()
    for (const node of batch.nodes) {
      this.nodesById.set(node.nodeId, node)
    }
    this.telemetryByKey.clear()
    for (const sample of batch.telemetry) {
      this.telemetryByKey.set(`${sample.nodeId}\0${sample.metric}`, sample)
    }
  }

  private canEmitCommand(): boolean {
    const cap = this.policy.maxCommandsPerTick
    if (cap > 0 && this.emittedCommandCount >= cap) {
      if (!this.commandCapWarned) {
        this.commandCapWarned = true
        this.commands.push({
          kind: "scriptError",
          scriptId: "__runtime__",
          errorKind: "runtime",
          message: `command budget exceeded (${cap} commands per tick)`,
        })
      }
      return false
    }
    this.emittedCommandCount += 1
    return true
  }

  private recordPatch(slotId: string, incoming: LuaNodePatchCommand): void {
    const key = `${slotId}\0${incoming.nodeId}`
    const existing = this.patchMap.get(key)
    if (existing) {
      const f = incoming.flags & LUA_PATCH_FIELD_MASK
      existing.flags |= f
      if ((f & LUA_PATCH_POSITION) !== 0) existing.position = incoming.position
      if ((f & LUA_PATCH_ROTATION_DEG) !== 0) existing.rotationDeg = incoming.rotationDeg
      if ((f & LUA_PATCH_SCALE) !== 0) existing.scale = incoming.scale
      if ((f & LUA_PATCH_VISIBLE) !== 0) existing.visible = incoming.visible
      if ((f & LUA_PATCH_OPACITY) !== 0) existing.opacity = incoming.opacity
      return
    }
    if (!this.canEmitCommand()) return
    this.patchOrder.push({ slotId, nodeId: incoming.nodeId, key })
    this.patchMap.set(key, incoming)
  }

  private pushCommand(cmd: LuaScriptCommand): void {
    if (cmd.kind === "scriptError") {
      this.commands.push(cmd)
      return
    }
    if (cmd.kind === "log") {
      const maxBytes = this.policy.maxLogBytesPerTick
      const msgBytes = utf8ByteLength(cmd.message)
      if (maxBytes > 0 && this.emittedLogBytes + msgBytes > maxBytes) {
        return
      }
      this.emittedLogBytes += msgBytes
    }
    if (!this.canEmitCommand()) return
    this.commands.push(cmd)
  }

  private collectBatch(): LuaScriptCommand[] {
    const out: LuaScriptCommand[] = []
    if (this.patchOrder.length > 0) {
      const slotOrder: string[] = []
      const bySlot = new Map<string, LuaNodePatchCommand[]>()
      for (const entry of this.patchOrder) {
        const patch = this.patchMap.get(entry.key)
        if (!patch) continue
        let list = bySlot.get(entry.slotId)
        if (!list) {
          list = []
          bySlot.set(entry.slotId, list)
          slotOrder.push(entry.slotId)
        }
        list.push(patch)
      }
      for (const slotId of slotOrder) {
        const patches = bySlot.get(slotId)
        if (patches && patches.length > 0) {
          out.push({ kind: "patchNodes", slotId, patches })
        }
      }
      this.patchOrder.length = 0
      this.patchMap.clear()
    }
    for (const cmd of this.commands) {
      out.push(cmd)
    }
    this.commands.length = 0
    return out
  }
}
