/**
 * Main-thread Web Worker host controller for decoupled Lua 5.4 (Wasmoon) scripting.
 *
 * Features:
 * - Dedicated module Web Worker (`luaScript.worker.ts`) — zero main-thread Lua execution.
 * - Flat binary `DTLB` v1 `ArrayBuffer` Transferable zero-copy messaging.
 * - Downsampled fixed-rate scheduler (`1–10Hz`, default `5Hz`) + in-flight backpressure.
 * - Coalesced high-frequency IoT telemetry staging (`(nodeId, metric)` -> latest sample).
 * - Hard Watchdog timer: terminates hung workers (`worker.terminate()`), reports `timeout`,
 *   and auto-respawns a clean Worker with active scripts reloaded.
 *
 * ZERO React imports (100% publish-bundle & Node test safe).
 */

import type {
  LuaWorkerInboundMessage,
  LuaWorkerOutboundMessage,
} from "@/lib/luaScript.worker"
export type { LuaWorkerInboundMessage, LuaWorkerOutboundMessage }
import { detectScriptLanguage } from "@/lib/jsExtensionRuntime"
import {
  maskLuaCommentsAndStrings,
  parseTwinExtensionSettingsJson,
  stripTwinExtensionHookPragma,
} from "@/lib/cesiumCompatBridge"
import {
  isInternalTwinMetaNodeId,
  type TwinExtensionScript,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import {
  DEFAULT_LUA_SANDBOX_POLICY,
  LUA_PATCH_OPACITY,
  LUA_PATCH_POSITION,
  LUA_PATCH_ROTATION_DEG,
  LUA_PATCH_SCALE,
  LUA_PATCH_VISIBLE,
  decodeLuaScriptCommands,
  encodeLuaScriptCommands,
  encodeLuaScriptInput,
  type LuaNodePatchCommand,
  type LuaNodeSnapshotEntry,
  type LuaSandboxPolicy,
  type LuaScriptCommand,
  type LuaScriptEventInput,
  type LuaScriptInput,
  type LuaScriptSource,
  type LuaTelemetrySample,
} from "@/lib/luaScriptWire"

export interface LuaCanvasHostAdapter {
  /**
   * Fast-path binary command batch application straight into Bevy WASM `TwinCanvas`.
   * Returns `null` when the loaded WASM build does not export `apply_lua_command_batch`
   * so callers fall back cleanly to typed adapter methods.
   */
  applyLuaCommandBatch?: (bytes: Uint8Array) => number | null
  /** Fallback typed node live patch method on `TwinCanvasHost`. */
  patch3dNodes?: (
    slotId: string,
    patches: ReadonlyArray<{
      nodeId: string
      position?: [number, number, number]
      rotationDeg?: [number, number, number]
      scale?: [number, number, number]
      visible?: boolean
      opacity?: number
    }>,
  ) => number
  switchNodeState?: (slotId: string, nodeId: string, stateName: string) => boolean
  select3dNodes?: (slotId: string, nodeIds: readonly string[]) => boolean
  setNodeHighlight?: (
    slotId: string,
    nodeId: string,
    color: string | undefined,
    intensity: number,
    pulseHz: number,
  ) => boolean
  controlNodeAnimation?: (
    slotId: string,
    nodeId: string,
    options: {
      action: "play" | "pause" | "stop" | "seek"
      clipName?: string
      speed?: number
      loopAnim?: boolean
      frame?: number
    },
  ) => boolean
  setNodeBadgeText?: (
    slotId: string,
    nodeId: string,
    text: string,
    options?: {
      itemKey?: string
      textColor?: string
      fontSize?: number
    },
  ) => boolean
  setCesiumCameraPose?: (
    posX: number,
    posY: number,
    posZ: number,
    targetX: number,
    targetY: number,
    targetZ: number,
  ) => void
  flyToCameraPreset?: (cameraId: string, presetId: string, durationSec: number) => void
}

export interface LuaScriptWorkerLike {
  onmessage: ((event: MessageEvent<LuaWorkerOutboundMessage>) => void) | null
  onerror: ((event: { message?: string }) => void) | null
  postMessage(message: LuaWorkerInboundMessage, transfer?: Transferable[]): void
  terminate(): void
}

export const LUA_INTERNAL_RPC_EVENT = "__shb_rpc__"

const CANVAS_COMMAND_KINDS = new Set<LuaScriptCommand["kind"]>([
  "patchNodes",
  "switchNodeState",
  "selectNodes",
  "setCameraPose",
  "flyToPreset",
  "setNodeHighlight",
  "controlAnimation",
  "setNodeBadgeText",
])

export interface LuaExtensionRpcEvent {
  scriptId: string
  targetNodeId: string
  payloadJson: string
}

export interface LuaExtensionScriptMeta {
  scriptId: string
  name: string
  isExtension: boolean
  enabled: boolean
  elementId: string
  layerId?: string
  settingsJson?: string
  rawSettings?: Record<string, unknown>
}

export interface LuaScriptWorkerHostOptions {
  /** Fixed tick rate in Hz (`1..=10`, default `5`). */
  fixedHz?: number
  /** Maximum unacknowledged ticks in flight before skipping ticks (default `2`). */
  maxInFlightTicks?: number
  /** Hard main-thread watchdog timeout in milliseconds before terminating & respawning Worker. */
  hardTimeoutMs?: number
  /** Cold-start boot grace timeout in milliseconds while Worker script & Wasmoon WASM load. */
  bootTimeoutMs?: number
  /** Maximum consecutive watchdog restarts before tripping the circuit breaker (default `3`). */
  maxConsecutiveWatchdogRestarts?: number
  /** Sandbox limits enforced inside the Wasmoon Lua 5.4 VM. */
  policy?: Partial<LuaSandboxPolicy>
  /** Optional custom Worker factory (used in tests or custom hosts). */
  createWorker?: () => LuaScriptWorkerLike
  /** Snapshot provider invoked at the downsampled tick cadence (`1–10Hz`). */
  getNodeSnapshots?: () => LuaNodeSnapshotEntry[]
  /** Optional Bevy canvas host adapter for direct command application. */
  getCanvasHost?: () => LuaCanvasHostAdapter | null | undefined
  /** Callback fired for every decoded command batch (plus raw binary buffer). */
  onCommandBatch?: (commands: readonly LuaScriptCommand[], rawBuffer: ArrayBuffer) => void
  /** Callback fired for script alarms (`twin.raise_alarm`). */
  onAlarm?: (alarm: Extract<LuaScriptCommand, { kind: "raiseAlarm" }>) => void
  /** Callback fired for custom events (`twin.emit_event`). */
  onEmitEvent?: (event: Extract<LuaScriptCommand, { kind: "emitEvent" }>) => void
  /** Callback fired for internal ShanHaiBi Extension RPC requests (`__shb_rpc__`). */
  onExtensionRpc?: (rpc: LuaExtensionRpcEvent) => void
  /** Callback fired for script logs (`twin.log` / `print` / `console.*`). */
  onLog?: (log: Extract<LuaScriptCommand, { kind: "log" }>) => void
  /** Callback fired for script syntax/runtime/fuel/timeout/memory/worker errors. */
  onError?: (err: Extract<LuaScriptCommand, { kind: "scriptError" }>) => void
}

export interface LuaWorkerHostStats {
  ticksSent: number
  ticksCompleted: number
  ticksDroppedBackpressure: number
  watchdogRestarts: number
  commandsApplied: number
  errorsReceived: number
  lastBatchElapsedUs: number
}

function defaultCreateLuaWorker(): LuaScriptWorkerLike {
  return new Worker(new URL("./luaScript.worker.ts", import.meta.url), {
    type: "module",
    name: "digitaltwin-lua54-wasmoon",
  }) as unknown as LuaScriptWorkerLike
}

/**
 * Applies a decoded [`LuaScriptCommand`] batch to a [`LuaCanvasHostAdapter`].
 * Uses the zero-JSON binary `applyLuaCommandBatch` fast path when available.
 */
export function applyLuaCommandsToCanvasHost(
  host: LuaCanvasHostAdapter | null | undefined,
  commands: readonly LuaScriptCommand[],
  rawBuffer?: ArrayBuffer,
): number {
  if (!host || commands.length === 0) return 0
  if (!commands.some((cmd) => CANVAS_COMMAND_KINDS.has(cmd.kind))) return 0
  if (rawBuffer && typeof host.applyLuaCommandBatch === "function") {
    try {
      const applied = host.applyLuaCommandBatch(new Uint8Array(rawBuffer))
      if (typeof applied === "number" && Number.isFinite(applied) && applied >= 0) {
        return applied
      }
    } catch {
      // fall through to typed adapter methods
    }
  }
  let applied = 0
  for (const cmd of commands) {
    switch (cmd.kind) {
      case "patchNodes":
        if (host.patch3dNodes && cmd.patches.length > 0) {
          applied += host.patch3dNodes(
            cmd.slotId,
            cmd.patches.map((p) => ({
              nodeId: p.nodeId,
              ...((p.flags & LUA_PATCH_POSITION) !== 0 ? { position: p.position } : {}),
              ...((p.flags & LUA_PATCH_ROTATION_DEG) !== 0 ? { rotationDeg: p.rotationDeg } : {}),
              ...((p.flags & LUA_PATCH_SCALE) !== 0 ? { scale: p.scale } : {}),
              ...((p.flags & LUA_PATCH_VISIBLE) !== 0 ? { visible: p.visible } : {}),
              ...((p.flags & LUA_PATCH_OPACITY) !== 0 ? { opacity: p.opacity } : {}),
            })),
          )
        }
        break
      case "switchNodeState":
        if (host.switchNodeState?.(cmd.slotId, cmd.nodeId, cmd.stateName)) applied += 1
        break
      case "selectNodes":
        if (host.select3dNodes?.(cmd.slotId, cmd.nodeIds)) applied += 1
        break
      case "setCameraPose":
        host.setCesiumCameraPose?.(
          cmd.position[0],
          cmd.position[1],
          cmd.position[2],
          cmd.target[0],
          cmd.target[1],
          cmd.target[2],
        )
        applied += 1
        break
      case "flyToPreset":
        host.flyToCameraPreset?.(cmd.cameraId, cmd.presetId, cmd.durationSec)
        applied += 1
        break
      case "setNodeHighlight":
        if (
          host.setNodeHighlight?.(cmd.slotId, cmd.nodeId, cmd.color, cmd.intensity, cmd.pulseHz)
        ) {
          applied += 1
        }
        break
      case "controlAnimation":
        if (
          host.controlNodeAnimation?.(cmd.slotId, cmd.nodeId, {
            action: cmd.action,
            ...(cmd.clipName !== undefined ? { clipName: cmd.clipName } : {}),
            ...(cmd.speed !== undefined ? { speed: cmd.speed } : {}),
            ...(cmd.loopAnim !== undefined ? { loopAnim: cmd.loopAnim } : {}),
            ...(cmd.frame !== undefined ? { frame: cmd.frame } : {}),
          })
        ) {
          applied += 1
        }
        break
      case "setNodeBadgeText":
        if (
          host.setNodeBadgeText?.(cmd.slotId, cmd.nodeId, cmd.text, {
            ...(cmd.itemKey !== undefined ? { itemKey: cmd.itemKey } : {}),
            ...(cmd.textColor !== undefined ? { textColor: cmd.textColor } : {}),
            ...(cmd.fontSize !== undefined ? { fontSize: cmd.fontSize } : {}),
          })
        ) {
          applied += 1
        }
        break
      default:
        break
    }
  }
  return applied
}

/**
 * Main-thread host managing a dedicated Wasmoon Lua 5.4 Web Worker with Transferable zero-copy
 * binary batches, downsampled ticks, coalesced IoT telemetry, and watchdog crash recovery.
 */
export class LuaScriptWorkerHost {
  private readonly options: LuaScriptWorkerHostOptions
  private readonly policy: LuaSandboxPolicy
  private readonly fixedHz: number
  private readonly maxInFlightTicks: number
  private readonly hardTimeoutMs: number
  private readonly bootTimeoutMs: number
  private readonly maxConsecutiveWatchdogRestarts: number
  private readonly createWorkerFn: () => LuaScriptWorkerLike

  private worker: LuaScriptWorkerLike | null = null
  private workerReady = false
  private disposed = false
  private activeScripts: LuaScriptSource[] = []
  private consecutiveWatchdogFaults = 0
  private circuitBreakerTripped = false
  private nextRequestId = 1
  private nextTickSeq = 1
  private inFlightRequests = new Map<
    number,
    { isTick: boolean; timer: ReturnType<typeof setTimeout>; usingBootTimeout: boolean }
  >()
  private inFlightTicks = 0
  private tickTimer: ReturnType<typeof setInterval> | null = null
  private lastTickWallMs = 0
  private bootWallMs = 0

  private readonly stagedTelemetry = new Map<string, LuaTelemetrySample>()
  private readonly stagedEvents: LuaScriptEventInput[] = []
  private readonly patchedNodeOverlay = new Map<
    string,
    Partial<LuaNodeSnapshotEntry> & { slotId?: string }
  >()
  private readonly highlightOverlay = new Map<
    string,
    Extract<LuaScriptCommand, { kind: "setNodeHighlight" }>
  >()
  private readonly animationOverlay = new Map<
    string,
    Extract<LuaScriptCommand, { kind: "controlAnimation" }>
  >()
  private readonly badgeTextOverlay = new Map<
    string,
    Extract<LuaScriptCommand, { kind: "setNodeBadgeText" }>
  >()
  private readonly lastBaseNodeSignatures = new Map<string, string>()

  readonly stats: LuaWorkerHostStats = {
    ticksSent: 0,
    ticksCompleted: 0,
    ticksDroppedBackpressure: 0,
    watchdogRestarts: 0,
    commandsApplied: 0,
    errorsReceived: 0,
    lastBatchElapsedUs: 0,
  }

  constructor(options: LuaScriptWorkerHostOptions = {}) {
    this.options = options
    this.policy = {
      ...DEFAULT_LUA_SANDBOX_POLICY,
      ...options.policy,
    }
    this.fixedHz = Math.max(1, Math.min(10, options.fixedHz ?? 5))
    this.maxInFlightTicks = Math.max(1, options.maxInFlightTicks ?? 2)
    this.hardTimeoutMs = Math.max(50, options.hardTimeoutMs ?? 500)
    this.bootTimeoutMs = Math.max(
      this.hardTimeoutMs,
      options.bootTimeoutMs ?? Math.max(this.hardTimeoutMs, 10_000),
    )
    this.maxConsecutiveWatchdogRestarts = Math.max(
      1,
      options.maxConsecutiveWatchdogRestarts ?? 3,
    )
    this.createWorkerFn = options.createWorker ?? defaultCreateLuaWorker
    this.bootWallMs = Date.now()
    this.lastTickWallMs = this.bootWallMs
  }

  /** Starts the downsampled fixed-rate tick timer (1–10Hz). */
  start(): void {
    if (this.disposed) return
    if (this.tickTimer !== null) return
    this.bootWallMs = Date.now()
    this.lastTickWallMs = this.bootWallMs
    const intervalMs = Math.round(1000 / this.fixedHz)
    this.tickTimer = setInterval(() => {
      this.triggerTickNow()
    }, intervalMs)
  }

  /** Stops the fixed-rate tick timer without terminating the Worker. */
  stop(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer)
      this.tickTimer = null
    }
  }

  /** Clears any cached live-patch transform & extended-command overlays (e.g. on scene reset). */
  resetNodeOverlay(): void {
    this.patchedNodeOverlay.clear()
    this.highlightOverlay.clear()
    this.animationOverlay.clear()
    this.badgeTextOverlay.clear()
    this.lastBaseNodeSignatures.clear()
  }

  /** Re-applies untouched Lua live-patch & extended-command overlays after an external full `host.update(...)`. */
  reapplyPatchedNodes(): number {
    if (
      this.disposed ||
      (this.patchedNodeOverlay.size === 0 &&
        this.highlightOverlay.size === 0 &&
        this.animationOverlay.size === 0 &&
        this.badgeTextOverlay.size === 0)
    ) {
      return 0
    }
    const host = this.options.getCanvasHost?.()
    if (!host) return 0
    const rawNodes = this.options.getNodeSnapshots?.() ?? []
    this.reconcileBaseNodeSignatures(rawNodes)

    const bySlot = new Map<string, LuaNodePatchCommand[]>()
    for (const [nodeId, entry] of this.patchedNodeOverlay.entries()) {
      let flags = 0
      if (entry.position !== undefined) flags |= LUA_PATCH_POSITION
      if (entry.rotationDeg !== undefined) flags |= LUA_PATCH_ROTATION_DEG
      if (entry.scale !== undefined) flags |= LUA_PATCH_SCALE
      if (entry.visible !== undefined) flags |= LUA_PATCH_VISIBLE
      if (entry.opacity !== undefined) flags |= LUA_PATCH_OPACITY
      if (flags === 0) continue
      const slotId = entry.slotId ?? ""
      let list = bySlot.get(slotId)
      if (!list) {
        list = []
        bySlot.set(slotId, list)
      }
      list.push({
        nodeId,
        flags,
        position: entry.position ? [...entry.position] : [0, 0, 0],
        rotationDeg: entry.rotationDeg ? [...entry.rotationDeg] : [0, 0, 0],
        scale: entry.scale ? [...entry.scale] : [1, 1, 1],
        visible: entry.visible ?? true,
        opacity: entry.opacity ?? 1,
      })
    }
    const cmds: LuaScriptCommand[] = []
    for (const [slotId, patches] of bySlot.entries()) {
      cmds.push({ kind: "patchNodes", slotId, patches })
    }
    for (const hl of this.highlightOverlay.values()) {
      cmds.push(hl)
    }
    for (const anim of this.animationOverlay.values()) {
      cmds.push(anim)
    }
    for (const badge of this.badgeTextOverlay.values()) {
      cmds.push(badge)
    }
    if (cmds.length === 0) return 0
    const rawBuffer = encodeLuaScriptCommands(cmds)
    return applyLuaCommandsToCanvasHost(host, cmds, rawBuffer)
  }

  /** Loads or reloads the active set of Lua 5.4 scripts into the background Worker. */
  loadScripts(scripts: readonly LuaScriptSource[]): void {
    if (this.disposed) return
    this.activeScripts = scripts.map((s) => ({ ...s }))
    this.consecutiveWatchdogFaults = 0
    this.circuitBreakerTripped = false
    this.stagedEvents.length = 0
    this.resetNodeOverlay()
    const hasEnabled = this.activeScripts.some((s) => s.enabled)
    if (!hasEnabled && !this.worker) {
      return
    }
    if (hasEnabled) {
      this.reconcileBaseNodeSignatures(this.options.getNodeSnapshots?.() ?? [])
    }
    this.ensureWorker()
    this.sendInput({ kind: "loadScripts", scripts: this.activeScripts }, false)
  }

  /** Stages a high-frequency IoT telemetry sample, coalescing by `(nodeId, metric)`. */
  pushTelemetry(sample: LuaTelemetrySample): void {
    if (this.disposed) return
    this.stagedTelemetry.set(`${sample.nodeId}\0${sample.metric}`, sample)
  }

  /** Stages a discrete event for delivery in the next tick batch. */
  pushBatchedEvent(event: LuaScriptEventInput): void {
    if (this.disposed) return
    this.stagedEvents.push(event)
  }

  /** Immediately dispatches a discrete 3D/custom event without waiting for the fixed tick cadence. */
  dispatchEvent(event: LuaScriptEventInput): void {
    if (this.disposed || this.circuitBreakerTripped) return
    const isInternalBridgeEvent = event.eventName.startsWith("__shb_")
    if (!this.activeScripts.some((s) => s.enabled) && !isInternalBridgeEvent) return
    this.ensureWorker()
    this.sendInput({ kind: "dispatchEvent", event }, false)
  }

  /** Executes one downsampled tick batch if scripts are active and backpressure permits. */
  triggerTickNow(): boolean {
    if (this.disposed || this.circuitBreakerTripped) return false
    if (!this.activeScripts.some((s) => s.enabled)) return false
    if (this.inFlightTicks >= this.maxInFlightTicks) {
      this.stats.ticksDroppedBackpressure += 1
      return false
    }
    this.ensureWorker()

    const now = Date.now()
    const dtSec = Math.max(0.001, Math.min(0.5, (now - this.lastTickWallMs) / 1000))
    this.lastTickWallMs = now
    const elapsedSec = Math.max(0, (now - this.bootWallMs) / 1000)

    const rawNodes = this.options.getNodeSnapshots?.() ?? []
    const nodes = this.mergeLiveNodeOverlay(rawNodes)
    const telemetry = Array.from(this.stagedTelemetry.values())
    this.stagedTelemetry.clear()
    const events = this.stagedEvents.splice(0, this.stagedEvents.length)

    const tickSeq = this.nextTickSeq
    this.nextTickSeq += 1
    this.inFlightTicks += 1
    this.stats.ticksSent += 1

    this.sendInput(
      {
        kind: "tickBatch",
        batch: {
          tickSeq,
          dtSec,
          elapsedSec,
          nodes,
          telemetry,
          events,
        },
      },
      true,
    )
    return true
  }

  /** Permanently shuts down the Worker, cancels all timers, and releases resources. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stop()
    this.clearInFlightTimers()
    this.inFlightTicks = 0
    if (this.worker) {
      try {
        const shutdownBuf = encodeLuaScriptInput({ kind: "shutdown" })
        this.worker.postMessage(
          { kind: "batch", requestId: 0, buffer: shutdownBuf },
          [shutdownBuf],
        )
      } catch {
        // ignore shutdown post error
      }
      this.worker.onmessage = null
      this.worker.onerror = null
      this.worker.terminate()
      this.worker = null
    }
    this.workerReady = false
    this.stagedTelemetry.clear()
    this.stagedEvents.length = 0
    this.resetNodeOverlay()
    this.activeScripts = []
  }

  private reconcileBaseNodeSignatures(rawNodes: readonly LuaNodeSnapshotEntry[]): void {
    for (let i = 0; i < rawNodes.length; i += 1) {
      const node = rawNodes[i]!
      const sig = `${node.position[0]},${node.position[1]},${node.position[2]}|${node.rotationDeg[0]},${node.rotationDeg[1]},${node.rotationDeg[2]}|${node.scale[0]},${node.scale[1]},${node.scale[2]}|${node.visible ? 1 : 0}|${node.opacity}`
      const prevSig = this.lastBaseNodeSignatures.get(node.nodeId)
      if (prevSig !== undefined && prevSig !== sig) {
        // Base scene document changed externally (e.g. user edit/reset): drop stale Lua overlay.
        this.patchedNodeOverlay.delete(node.nodeId)
      }
      this.lastBaseNodeSignatures.set(node.nodeId, sig)
    }
  }

  private mergeLiveNodeOverlay(rawNodes: readonly LuaNodeSnapshotEntry[]): LuaNodeSnapshotEntry[] {
    if (rawNodes.length === 0) return []
    this.reconcileBaseNodeSignatures(rawNodes)
    const out: LuaNodeSnapshotEntry[] = []
    for (let i = 0; i < rawNodes.length; i += 1) {
      const node = rawNodes[i]!
      const overlay = this.patchedNodeOverlay.get(node.nodeId)
      if (!overlay) {
        out.push(node)
      } else {
        out.push({
          nodeId: node.nodeId,
          position: overlay.position ? [...overlay.position] : node.position,
          rotationDeg: overlay.rotationDeg ? [...overlay.rotationDeg] : node.rotationDeg,
          scale: overlay.scale ? [...overlay.scale] : node.scale,
          visible: overlay.visible !== undefined ? overlay.visible : node.visible,
          opacity: overlay.opacity !== undefined ? overlay.opacity : node.opacity,
        })
      }
    }
    return out
  }

  private recordPatchedNodesOverlay(commands: readonly LuaScriptCommand[]): void {
    for (const cmd of commands) {
      if (cmd.kind === "patchNodes") {
        for (const p of cmd.patches) {
          const entry = this.patchedNodeOverlay.get(p.nodeId) ?? {}
          if (cmd.slotId || entry.slotId === undefined) entry.slotId = cmd.slotId
          if ((p.flags & LUA_PATCH_POSITION) !== 0) entry.position = [...p.position]
          if ((p.flags & LUA_PATCH_ROTATION_DEG) !== 0) entry.rotationDeg = [...p.rotationDeg]
          if ((p.flags & LUA_PATCH_SCALE) !== 0) entry.scale = [...p.scale]
          if ((p.flags & LUA_PATCH_VISIBLE) !== 0) entry.visible = p.visible
          if ((p.flags & LUA_PATCH_OPACITY) !== 0) entry.opacity = p.opacity
          this.patchedNodeOverlay.set(p.nodeId, entry)
        }
      } else if (cmd.kind === "setNodeHighlight") {
        const key = `${cmd.slotId}\0${cmd.nodeId}`
        if (!cmd.color || cmd.intensity <= 0) {
          this.highlightOverlay.delete(key)
        } else {
          this.highlightOverlay.set(key, cmd)
        }
      } else if (cmd.kind === "controlAnimation") {
        const key = `${cmd.slotId}\0${cmd.nodeId}`
        const prev = this.animationOverlay.get(key)
        const mergedClip = cmd.clipName ?? prev?.clipName
        const mergedSpeed = cmd.speed ?? prev?.speed
        const mergedLoop = cmd.loopAnim ?? prev?.loopAnim
        const mergedFrame =
          cmd.action === "play"
            ? cmd.frame
            : cmd.frame !== undefined
              ? cmd.frame
              : prev?.frame
        this.animationOverlay.set(key, {
          kind: "controlAnimation",
          slotId: cmd.slotId,
          nodeId: cmd.nodeId,
          action: cmd.action,
          ...(mergedClip !== undefined ? { clipName: mergedClip } : {}),
          ...(mergedSpeed !== undefined ? { speed: mergedSpeed } : {}),
          ...(mergedLoop !== undefined ? { loopAnim: mergedLoop } : {}),
          ...(mergedFrame !== undefined ? { frame: mergedFrame } : {}),
        })
      } else if (cmd.kind === "setNodeBadgeText") {
        const key = `${cmd.slotId}\0${cmd.nodeId}\0${cmd.itemKey ?? ""}`
        const prev = this.badgeTextOverlay.get(key)
        const mergedColor = cmd.textColor ?? prev?.textColor
        const mergedFontSize = cmd.fontSize ?? prev?.fontSize
        this.badgeTextOverlay.set(key, {
          kind: "setNodeBadgeText",
          slotId: cmd.slotId,
          nodeId: cmd.nodeId,
          ...(cmd.itemKey !== undefined ? { itemKey: cmd.itemKey } : {}),
          text: cmd.text,
          ...(mergedColor !== undefined ? { textColor: mergedColor } : {}),
          ...(mergedFontSize !== undefined ? { fontSize: mergedFontSize } : {}),
        })
      }
    }
  }

  private ensureWorker(): void {
    if (this.worker || this.disposed) return
    this.workerReady = false
    const worker = this.createWorkerFn()
    worker.onmessage = (event: MessageEvent<LuaWorkerOutboundMessage>) => {
      if (this.worker !== worker) return
      this.handleWorkerMessage(event.data)
    }
    worker.onerror = (event) => {
      if (this.worker !== worker) return
      const msg = event?.message || "Lua 5.4 Web Worker crashed unexpectedly"
      this.handleWorkerFault("workerCrashed", msg)
    }
    this.worker = worker
    this.sendInput({ kind: "configureSandbox", policy: this.policy }, false)
  }

  private scheduleRequestTimer(
    requestId: number,
    timeoutMs: number,
  ): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
      if (!this.inFlightRequests.has(requestId)) return
      this.handleWorkerFault(
        "timeout",
        `Lua 5.4 Web Worker watchdog timeout exceeded (${timeoutMs}ms); worker terminated and respawned`,
      )
    }, timeoutMs)
  }

  private promoteNextBootTimeoutRequest(): void {
    const first = this.inFlightRequests.entries().next()
    if (first.done) return
    const [nextRequestId, entry] = first.value
    if (!entry.usingBootTimeout) return
    clearTimeout(entry.timer)
    entry.usingBootTimeout = false
    entry.timer = this.scheduleRequestTimer(nextRequestId, this.hardTimeoutMs)
  }

  private sendInput(input: LuaScriptInput, isTick: boolean): void {
    if (!this.worker || this.disposed) return
    const requestId = this.nextRequestId
    this.nextRequestId += 1
    const buffer = encodeLuaScriptInput(input)
    const usingBootTimeout = !this.workerReady
    const timeoutMs = usingBootTimeout ? this.bootTimeoutMs : this.hardTimeoutMs
    const timer = this.scheduleRequestTimer(requestId, timeoutMs)

    this.inFlightRequests.set(requestId, { isTick, timer, usingBootTimeout })
    this.worker.postMessage({ kind: "batch", requestId, buffer }, [buffer])
  }

  private handleWorkerMessage(msg: LuaWorkerOutboundMessage): void {
    if (this.disposed) return
    let rawBuffer: ArrayBuffer | null = null
    let requestId: number | null = null

    if (msg instanceof ArrayBuffer) {
      rawBuffer = msg
    } else if (msg && typeof msg === "object" && msg.kind === "batch") {
      rawBuffer = msg.buffer
      requestId = msg.requestId
    } else {
      return
    }

    this.workerReady = true

    if (requestId !== null) {
      const inflight = this.inFlightRequests.get(requestId)
      if (inflight) {
        clearTimeout(inflight.timer)
        this.inFlightRequests.delete(requestId)
        if (inflight.isTick) {
          this.inFlightTicks = Math.max(0, this.inFlightTicks - 1)
        }
      }
    }

    // Worker has proven it finished cold WASM boot; promote the next queued boot-phase request
    // from the generous cold-boot timeout to the steady-state hard watchdog timeout.
    this.promoteNextBootTimeoutRequest()

    let commands: LuaScriptCommand[]
    try {
      commands = decodeLuaScriptCommands(rawBuffer)
    } catch (err) {
      this.emitError({
        kind: "scriptError",
        scriptId: "__worker__",
        errorKind: "runtime",
        message: err instanceof Error ? err.message : String(err),
      })
      return
    }

    // Apply scene mutations & record overlay before dispatching user-facing callbacks so
    // `dt:dev-event` / `dt:lua-alarm` listeners observe the updated scene state (and a
    // synchronous `recomputeAndSync()` or board switch cannot discard/race this batch).
    this.recordPatchedNodesOverlay(commands)
    const host = this.options.getCanvasHost?.()
    if (host) {
      this.stats.commandsApplied += applyLuaCommandsToCanvasHost(host, commands, rawBuffer)
    }

    for (const cmd of commands) {
      if (this.disposed) return
      if (cmd.kind === "batchComplete") {
        this.consecutiveWatchdogFaults = 0
        this.stats.ticksCompleted += 1
        this.stats.lastBatchElapsedUs = cmd.elapsedUs
      } else if (cmd.kind === "raiseAlarm") {
        this.options.onAlarm?.(cmd)
      } else if (cmd.kind === "emitEvent") {
        if (cmd.eventName === LUA_INTERNAL_RPC_EVENT) {
          this.options.onExtensionRpc?.({
            scriptId: cmd.scriptId,
            targetNodeId: cmd.targetNodeId ?? "",
            payloadJson: cmd.payloadJson,
          })
        } else {
          this.options.onEmitEvent?.(cmd)
        }
      } else if (cmd.kind === "log") {
        this.options.onLog?.(cmd)
      } else if (cmd.kind === "scriptError") {
        this.emitError(cmd)
      }
    }
    if (this.disposed) return
    this.options.onCommandBatch?.(commands, rawBuffer)
  }

  private handleWorkerFault(errorKind: "timeout" | "workerCrashed", message: string): void {
    if (this.disposed) return
    this.clearInFlightTimers()
    this.inFlightTicks = 0
    if (this.worker) {
      this.worker.onmessage = null
      this.worker.onerror = null
      try {
        this.worker.terminate()
      } catch {
        // ignore terminate failure
      }
      this.worker = null
    }
    this.workerReady = false
    this.consecutiveWatchdogFaults += 1
    this.stats.watchdogRestarts += 1
    this.emitError({
      kind: "scriptError",
      scriptId: "__worker__",
      errorKind,
      message,
    })
    if (this.disposed) return

    if (this.consecutiveWatchdogFaults > this.maxConsecutiveWatchdogRestarts) {
      this.circuitBreakerTripped = true
      this.emitError({
        kind: "scriptError",
        scriptId: "__worker__",
        errorKind: "workerCrashed",
        message: `Lua 5.4 Web Worker paused after ${this.consecutiveWatchdogFaults} consecutive hangs/crashes; update scripts to resume`,
      })
      return
    }

    // Auto-respawn clean Worker and reload active scripts if any remain enabled.
    if (!this.worker && this.activeScripts.some((s) => s.enabled)) {
      this.ensureWorker()
      this.sendInput({ kind: "loadScripts", scripts: this.activeScripts }, false)
    }
  }

  private clearInFlightTimers(): void {
    for (const entry of this.inFlightRequests.values()) {
      clearTimeout(entry.timer)
    }
    this.inFlightRequests.clear()
  }

  private emitError(err: Extract<LuaScriptCommand, { kind: "scriptError" }>): void {
    this.stats.errorsReceived += 1
    this.options.onError?.(err)
  }
}

function normalizeLuaTargetNodeId(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed || trimmed === "__scene__" || trimmed === "__wrapper__") {
    return undefined
  }
  return trimmed
}

const LUA_EXTENSION_SIGNATURE_RE =
  /(?:function\s+(?:[A-Za-z_][A-Za-z0-9_]*\s*[:.]\s*)?(?:created|mounted|ready|update|destroy|on_enable|on_disable|on_property_changed|onEnable|onDisable|onPropertyChanged)\s*\(|\b(?:created|mounted|ready|update|destroy|on_enable|on_disable|on_property_changed|onEnable|onDisable|onPropertyChanged)\s*=\s*function\s*\(|\bExtension\.(?:extend|define|create)\s*(?:\(|\{)|\b(?:Decimal|Vector|Select|Color|Paragraph|Font|File|Field)(?:\.default)?\s*\(|\b(?:Element|ElementArray)\.(?:empty|default)\s*\()/

/**
 * Returns true when a Lua 5.4 script uses the ShanHaiBi Extension class/descriptor API
 * (as opposed to legacy `on_init` / `on_tick` / `on_event` hooks only).
 */
export function detectLuaExtensionScript(code: string): boolean {
  if (typeof code !== "string" || !code.trim()) return false
  return LUA_EXTENSION_SIGNATURE_RE.test(maskLuaCommentsAndStrings(code))
}

function parseSettingsRecord(settingsJson?: string): Record<string, unknown> | undefined {
  if (typeof settingsJson !== "string" || !settingsJson.trim()) return undefined
  try {
    const parsed = JSON.parse(settingsJson) as unknown
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // ignore malformed settingsJson
  }
  return undefined
}

export type LuaExtensionScriptSceneInput = {
  extensions?: readonly TwinExtensionScript[] | null
  cuboids?: ReadonlyArray<{
    id?: string
    twinScene?: { extensions?: readonly TwinExtensionScript[] | null } | null
    widgetConfig?: unknown
    chart?: { data?: unknown } | null
  }> | null
}

/**
 * Collects Lua 5.4 / JS Extension scripts across one or more scenes (e.g. active board +
 * foreboard + backboard), preserving scene order and deduplicating by script ID.
 */
export function collectLua54ExtensionScriptsFromScenes(
  scenes: ReadonlyArray<LuaExtensionScriptSceneInput | null | undefined>,
  options?: { extensionsOnly?: boolean },
): {
  sources: LuaScriptSource[]
  scriptMeta: Record<string, LuaExtensionScriptMeta>
} {
  const sources: LuaScriptSource[] = []
  const scriptMeta: Record<string, LuaExtensionScriptMeta> = {}
  const seenIds = new Set<string>()
  const extensionsOnly = options?.extensionsOnly === true

  const pushEntry = (params: {
    id: string
    name: string
    targetNodeId?: string
    layerId?: string
    enabled: boolean
    code: string
    settingsJson?: string
  }) => {
    if (!params.id || seenIds.has(params.id)) return
    const stripped = stripTwinExtensionHookPragma(params.code)
    const isJsExtension =
      detectScriptLanguage(stripped) === "js" &&
      /\b(?:export\s+default|class\s+[A-Za-z_$][\w$]*\s+extends\s+Extension)\b/.test(stripped)
    const isExtension = detectLuaExtensionScript(stripped) || isJsExtension
    if (extensionsOnly && !isExtension) return
    // Keep legacy non-Extension disabled scripts unloaded; Extensions load with enabled=true
    // so toggle/lifecycle state updates live via `__shb_set_enabled__` without full reloads.
    if (!isExtension && !params.enabled) return
    seenIds.add(params.id)
    const targetNodeId = normalizeLuaTargetNodeId(params.targetNodeId)
    const elementId = targetNodeId ?? params.layerId ?? ""
    sources.push({
      id: params.id,
      name: params.name,
      ...(elementId ? { targetNodeId: elementId } : {}),
      enabled: true,
      code: stripped,
    })
    const rawSettings = parseSettingsRecord(params.settingsJson)
    scriptMeta[params.id] = {
      scriptId: params.id,
      name: params.name,
      isExtension,
      enabled: params.enabled,
      elementId,
      ...(params.layerId ? { layerId: params.layerId } : {}),
      ...(params.settingsJson ? { settingsJson: params.settingsJson } : {}),
      ...(rawSettings ? { rawSettings } : {}),
    }
  }

  const pushExts = (exts: readonly TwinExtensionScript[] | null | undefined, layerId?: string) => {
    if (!Array.isArray(exts)) return
    for (const ext of exts) {
      if (!ext || typeof ext.code !== "string") continue
      pushEntry({
        id: ext.id,
        name: ext.name || ext.id,
        targetNodeId: ext.targetNodeId,
        layerId,
        enabled: ext.enabled !== false,
        code: ext.code,
        settingsJson: parseTwinExtensionSettingsJson(ext),
      })
    }
  }

  const pushRawTBarScripts = (rawScripts: unknown, layerId?: string) => {
    if (!Array.isArray(rawScripts)) return
    for (const item of rawScripts) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue
      const raw = item as Record<string, unknown>
      if (typeof raw.code !== "string") continue
      const id =
        typeof raw.id === "string" && raw.id
          ? raw.id
          : `lua-${layerId || "board"}-${sources.length + 1}`
      const name = typeof raw.name === "string" && raw.name ? raw.name : id
      const targetNodeId =
        typeof raw.targetNodeId === "string" ? raw.targetNodeId : layerId
      const settingsJson = typeof raw.settingsJson === "string" ? raw.settingsJson : undefined
      pushEntry({
        id,
        name,
        targetNodeId,
        layerId,
        enabled: raw.enabled !== false,
        code: raw.code,
        settingsJson,
      })
    }
  }

  for (const scene of scenes) {
    if (!scene) continue
    pushExts(scene.extensions)
    if (Array.isArray(scene.cuboids)) {
      for (const layer of scene.cuboids) {
        pushExts(layer?.twinScene?.extensions, layer?.id)
        const widgetCfg =
          layer?.widgetConfig && typeof layer.widgetConfig === "object"
            ? (layer.widgetConfig as Record<string, unknown>)
            : undefined
        const chartData =
          layer?.chart?.data && typeof layer.chart.data === "object"
            ? (layer.chart.data as Record<string, unknown>)
            : undefined
        pushRawTBarScripts(widgetCfg?.tBarScripts, layer?.id)
        pushRawTBarScripts(chartData?.tBarScripts, layer?.id)
      }
    }
  }

  return { sources, scriptMeta }
}

export function collectLua54ExtensionScriptsFromScene(
  scene?: LuaExtensionScriptSceneInput | null,
  options?: { extensionsOnly?: boolean },
): {
  sources: LuaScriptSource[]
  scriptMeta: Record<string, LuaExtensionScriptMeta>
} {
  return collectLua54ExtensionScriptsFromScenes([scene], options)
}

/**
 * Extracts all enabled Lua 5.4 extension scripts from a 3D scene, embedded WhaleTwin layers,
 * and layer-attached `tBarScripts`.
 */
export function collectLua54ScriptsFromScene(scene?: {
  extensions?: readonly TwinExtensionScript[] | null
  cuboids?: ReadonlyArray<{
    id?: string
    twinScene?: { extensions?: readonly TwinExtensionScript[] | null } | null
    widgetConfig?: unknown
    chart?: { data?: unknown } | null
  }> | null
} | null): LuaScriptSource[] {
  if (!scene) return []
  const out: LuaScriptSource[] = []
  const pushExts = (exts: readonly TwinExtensionScript[] | null | undefined) => {
    if (!Array.isArray(exts)) return
    for (const ext of exts) {
      if (!ext || typeof ext.code !== "string" || ext.enabled === false) continue
      const targetNodeId = normalizeLuaTargetNodeId(ext.targetNodeId)
      out.push({
        id: ext.id,
        name: ext.name || ext.id,
        ...(targetNodeId ? { targetNodeId } : {}),
        enabled: true,
        code: stripTwinExtensionHookPragma(ext.code),
      })
    }
  }
  const pushRawTBarScripts = (rawScripts: unknown, fallbackTargetNodeId?: string) => {
    if (!Array.isArray(rawScripts)) return
    for (const item of rawScripts) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue
      const raw = item as Record<string, unknown>
      if (typeof raw.code !== "string" || raw.enabled === false) continue
      const id = typeof raw.id === "string" && raw.id ? raw.id : `lua-${out.length + 1}`
      const name = typeof raw.name === "string" && raw.name ? raw.name : id
      const targetNodeId = normalizeLuaTargetNodeId(
        typeof raw.targetNodeId === "string" ? raw.targetNodeId : fallbackTargetNodeId,
      )
      out.push({
        id,
        name,
        ...(targetNodeId ? { targetNodeId } : {}),
        enabled: true,
        code: stripTwinExtensionHookPragma(raw.code),
      })
    }
  }
  pushExts(scene.extensions)
  if (Array.isArray(scene.cuboids)) {
    for (const layer of scene.cuboids) {
      pushExts(layer?.twinScene?.extensions)
      const widgetCfg =
        layer?.widgetConfig && typeof layer.widgetConfig === "object"
          ? (layer.widgetConfig as Record<string, unknown>)
          : undefined
      const chartData =
        layer?.chart?.data && typeof layer.chart.data === "object"
          ? (layer.chart.data as Record<string, unknown>)
          : undefined
      pushRawTBarScripts(widgetCfg?.tBarScripts, layer?.id)
      pushRawTBarScripts(chartData?.tBarScripts, layer?.id)
    }
  }
  return out
}

const TELEMETRY_NODE_ID_KEYS = [
  "nodeId",
  "node_id",
  "deviceId",
  "device_id",
  "targetNodeId",
  "id",
] as const
const TELEMETRY_META_KEYS = new Set<string>([
  ...TELEMETRY_NODE_ID_KEYS,
  "timestamp",
  "timestampMs",
  "timestamp_ms",
  "ts",
  "time",
])

/**
 * Converts tabular IoT / data-source polling rows into flat [`LuaTelemetrySample`] entries ready
 * for coalescing via `LuaScriptWorkerHost.pushTelemetry(...)`.
 */
export function extractLuaTelemetryFromRows(
  rows: ReadonlyArray<Record<string, unknown>>,
  fallbackNodeId?: string,
  timestampMs = Date.now(),
): LuaTelemetrySample[] {
  const out: LuaTelemetrySample[] = []
  for (const row of rows) {
    if (!row || typeof row !== "object") continue
    let nodeId = ""
    for (const key of TELEMETRY_NODE_ID_KEYS) {
      const candidate = row[key]
      if (typeof candidate === "string" && candidate.trim()) {
        nodeId = candidate.trim()
        break
      }
    }
    if (!nodeId && fallbackNodeId) {
      nodeId = fallbackNodeId
    }
    if (!nodeId) continue

    const rawTs = row.timestampMs ?? row.timestamp_ms ?? row.timestamp ?? row.ts
    const sampleTs =
      typeof rawTs === "number" && Number.isFinite(rawTs) ? rawTs : timestampMs

    // Support explicit `{ nodeId, metric, value?, text? }` format as well as wide metric columns.
    if (typeof row.metric === "string" && row.metric.trim()) {
      const value =
        typeof row.value === "number" && Number.isFinite(row.value) ? row.value : undefined
      const text =
        typeof row.text === "string"
          ? row.text
          : typeof row.value === "string"
            ? row.value
            : undefined
      if (value !== undefined || text !== undefined) {
        out.push({
          nodeId,
          metric: row.metric.trim(),
          ...(value !== undefined ? { value } : {}),
          ...(text !== undefined ? { text } : {}),
          timestampMs: sampleTs,
        })
      }
      continue
    }

    for (const [metric, rawVal] of Object.entries(row)) {
      if (TELEMETRY_META_KEYS.has(metric)) continue
      if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
        out.push({ nodeId, metric, value: rawVal, timestampMs: sampleTs })
      } else if (typeof rawVal === "string") {
        out.push({ nodeId, metric, text: rawVal, timestampMs: sampleTs })
      } else if (typeof rawVal === "boolean") {
        out.push({ nodeId, metric, value: rawVal ? 1 : 0, text: String(rawVal), timestampMs: sampleTs })
      }
    }
  }
  return out
}

/**
 * Extracts flat [`LuaTelemetrySample`] entries from a per-node bound-row map (`boundRowsByNode`),
 * forwarding each node's key as `fallbackNodeId` when rows omit an explicit `nodeId` column.
 */
export function extractLuaTelemetryFromBoundRows(
  boundRowsByNode: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>> | null | undefined,
  timestampMs = Date.now(),
): LuaTelemetrySample[] {
  if (!boundRowsByNode || boundRowsByNode.size === 0) return []
  const out: LuaTelemetrySample[] = []
  for (const [nodeId, rows] of boundRowsByNode.entries()) {
    if (!Array.isArray(rows) || rows.length === 0) continue
    const cleanRows = rows.filter(
      (r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && !Array.isArray(r),
    )
    if (cleanRows.length === 0) continue
    const fallbackId = nodeId && !isInternalTwinMetaNodeId(nodeId) ? nodeId : undefined
    out.push(...extractLuaTelemetryFromRows(cleanRows, fallbackId, timestampMs))
  }
  return out
}

function computeBoundRowsSignature(rows: ReadonlyArray<Record<string, unknown>>): string {
  try {
    return JSON.stringify(rows)
  } catch {
    return `len:${rows.length}:${Date.now()}`
  }
}

/**
 * Extracts [`LuaTelemetrySample`] entries only for nodes whose `boundRowsByNode` content changed
 * since the previous call, updating `prevSignatures` in place so unrelated UI re-renders never
 * overwrite fresher `dt:lua-telemetry` events.
 */
export function collectChangedBoundRowsLuaTelemetry(
  boundRowsByNode: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>> | null | undefined,
  prevSignatures: Map<string, string>,
  timestampMs = Date.now(),
): LuaTelemetrySample[] {
  if (!boundRowsByNode || boundRowsByNode.size === 0) {
    prevSignatures.clear()
    return []
  }
  const activeKeys = new Set<string>()
  const changed = new Map<string, ReadonlyArray<Record<string, unknown>>>()
  for (const [nodeId, rows] of boundRowsByNode.entries()) {
    activeKeys.add(nodeId)
    if (!Array.isArray(rows) || rows.length === 0) {
      prevSignatures.delete(nodeId)
      continue
    }
    const cleanRows = rows.filter(
      (r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && !Array.isArray(r),
    )
    if (cleanRows.length === 0) {
      prevSignatures.delete(nodeId)
      continue
    }
    const sig = computeBoundRowsSignature(cleanRows)
    if (prevSignatures.get(nodeId) !== sig) {
      prevSignatures.set(nodeId, sig)
      changed.set(nodeId, cleanRows)
    }
  }
  for (const existingKey of prevSignatures.keys()) {
    if (!activeKeys.has(existingKey)) {
      prevSignatures.delete(existingKey)
    }
  }
  return extractLuaTelemetryFromBoundRows(changed, timestampMs)
}

export type LuaNodeSnapshotSceneInput = {
  nodes?: readonly TwinSceneNode[] | null
  cuboids?: ReadonlyArray<{
    twinScene?: { nodes?: readonly TwinSceneNode[] | null } | null
  }> | null
}

/**
 * Extracts flat immutable node snapshots across one or more scenes (e.g. active board +
 * foreboard + backboard), deduplicating by node ID.
 */
export function collectLuaNodeSnapshotsFromScenes(
  scenes: ReadonlyArray<LuaNodeSnapshotSceneInput | null | undefined>,
): LuaNodeSnapshotEntry[] {
  const out: LuaNodeSnapshotEntry[] = []
  const seenIds = new Set<string>()
  const pushNodes = (nodes: readonly TwinSceneNode[] | null | undefined) => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      if (!node || !node.id || isInternalTwinMetaNodeId(node.id) || seenIds.has(node.id)) continue
      seenIds.add(node.id)
      const pos = node.position ?? [0, 0, 0]
      const rot = node.rotationDeg ?? [0, 0, 0]
      const scl = node.scale ?? [1, 1, 1]
      out.push({
        nodeId: node.id,
        position: [Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0],
        rotationDeg: [Number(rot[0]) || 0, Number(rot[1]) || 0, Number(rot[2]) || 0],
        scale: [Number(scl[0]) || 1, Number(scl[1]) || 1, Number(scl[2]) || 1],
        visible: node.visible !== false,
        opacity: typeof node.opacity === "number" && Number.isFinite(node.opacity) ? node.opacity : 1,
      })
    }
  }
  for (const scene of scenes) {
    if (!scene) continue
    pushNodes(scene.nodes)
    if (Array.isArray(scene.cuboids)) {
      for (const layer of scene.cuboids) {
        pushNodes(layer?.twinScene?.nodes)
      }
    }
  }
  return out
}

/**
 * Extracts flat immutable node snapshots from a 3D scene and any embedded WhaleTwin layers
 * for downsampled binary `DTLB` `TickBatch` transfer to the Wasmoon Lua 5.4 Web Worker.
 */
export function collectLuaNodeSnapshotsFromScene(
  scene?: LuaNodeSnapshotSceneInput | null,
): LuaNodeSnapshotEntry[] {
  return collectLuaNodeSnapshotsFromScenes([scene])
}

let validatorWorker: Worker | null = null
let validatorReqId = 1
const pendingValidations = new Map<number, (error: string | null) => void>()

type DirectLua54SyntaxValidator = (code: string) => Promise<string | null>
let directSyntaxValidator: DirectLua54SyntaxValidator | null = null

/**
 * Registers an in-process Lua 5.4 syntax validator used only in non-Worker environments
 * (such as Node.js unit tests) without pulling `wasmoon` into the main browser bundle.
 */
export function registerDirectLua54SyntaxValidator(fn: DirectLua54SyntaxValidator | null): void {
  directSyntaxValidator = fn
}

/**
 * Validates standard Lua 5.4 syntax asynchronously inside a dedicated Wasmoon Web Worker
 * (or via a registered direct validator in non-browser Node.js environments).
 * Returns `null` when syntax is valid, or the Lua 5.4 compiler diagnostic message.
 */
export async function validateLua54SyntaxAsync(code: string): Promise<string | null> {
  if (!code || !code.trim()) return null
  if (code.charCodeAt(0) === 0x1b) {
    return "sandbox: binary Lua bytecode is not permitted"
  }
  if (typeof Worker !== "undefined") {
    if (!validatorWorker) {
      validatorWorker = new Worker(new URL("./luaScript.worker.ts", import.meta.url), {
        type: "module",
        name: "digitaltwin-lua54-validator",
      })
      validatorWorker.onmessage = (event: MessageEvent<LuaWorkerOutboundMessage>) => {
        const msg = event.data
        if (!msg || typeof msg !== "object" || msg instanceof ArrayBuffer) return
        if (msg.kind !== "validate") return
        const resolve = pendingValidations.get(msg.requestId)
        if (!resolve) return
        pendingValidations.delete(msg.requestId)
        resolve(msg.error)
      }
      validatorWorker.onerror = () => {
        for (const resolve of pendingValidations.values()) {
          resolve("Lua 5.4 语法校验 Worker 初始化失败")
        }
        pendingValidations.clear()
        validatorWorker?.terminate()
        validatorWorker = null
      }
    }
    const id = validatorReqId
    validatorReqId += 1
    return new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => {
        if (pendingValidations.delete(id)) {
          resolve("Lua 5.4 语法校验超时")
        }
      }, 4000)
      pendingValidations.set(id, (err) => {
        clearTimeout(timer)
        resolve(err)
      })
      validatorWorker?.postMessage({ kind: "validate", requestId: id, code })
    })
  }

  if (directSyntaxValidator) {
    return directSyntaxValidator(code)
  }
  // Fallback dynamic import for Node environments that didn't eagerly import luaScriptSandbox.
  const { LuaScriptSandboxEngine } = await import("@/lib/luaScriptSandbox")
  const engine = await LuaScriptSandboxEngine.create()
  try {
    return engine.validateSyntax(code)
  } finally {
    engine.close()
  }
}
