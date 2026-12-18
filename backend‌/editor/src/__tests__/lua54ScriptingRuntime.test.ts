import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { Builder } from "flatbuffers"

import { mountPublishedProject } from "@/charts/publishedBoard"
import { resolvePreviewLuaHostReady } from "@/components/ProjectPreview"
import { attachChartScriptFile } from "@/components/inspector/ChartScriptFilePicker"
import {
  PublishedBoard,
  PublishedProject,
} from "@/lib/generated/published-project/published_project"
import {
  compilePublishedProjectBytes,
  decodePublishedProject,
  encodeRuntimeValue,
} from "@/lib/publishedProject"
import { TwinCanvasHost, serializeCanvasDocument } from "@/lib/twinRenderer"
import {
  DEFAULT_LUA54_SCRIPT_TEMPLATE,
  OFFICIAL_LUA54_SCRIPT_TEMPLATES,
  applyTwinExtensionHook,
  parseTwinExtensionHook,
  parseTwinExtensionLanguage,
  parseTwinExtensionSettingsJson,
  stripTwinExtensionHookPragma,
  validateExtensionScriptSyntax,
} from "@/lib/cesiumCompatBridge"
import {
  LuaScriptWorkerHost,
  applyLuaCommandsToCanvasHost,
  collectChangedBoundRowsLuaTelemetry,
  collectLua54ScriptsFromScene,
  collectLuaNodeSnapshotsFromScene,
  extractLuaTelemetryFromBoundRows,
  extractLuaTelemetryFromRows,
  registerDirectLua54SyntaxValidator,
  validateLua54SyntaxAsync,
  type LuaCanvasHostAdapter,
  type LuaScriptWorkerLike,
} from "@/lib/luaScriptHost"
import {
  LUA54_TWIN_COMPLETIONS,
  createLua54CompletionSource,
  parseLua54Diagnostic,
} from "@/lib/luaCodeMirrorSupport"
import { EditorState } from "@codemirror/state"
import { CompletionContext } from "@codemirror/autocomplete"
import { LUA54_SANDBOX_PRELUDE } from "@/lib/luaScriptPrelude"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import {
  DTLB_MAGIC,
  LUA_PATCH_OPACITY,
  LUA_PATCH_POSITION,
  LUA_PATCH_ROTATION_DEG,
  LUA_PATCH_SCALE,
  LUA_PATCH_VISIBLE,
  decodeLuaScriptCommands,
  decodeLuaScriptInput,
  encodeLuaScriptCommands,
  encodeLuaScriptInput,
  type LuaScriptCommand,
  type LuaScriptInput,
} from "@/lib/luaScriptWire"
import type { LuaWorkerInboundMessage, LuaWorkerOutboundMessage } from "@/lib/luaScript.worker"

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 8_000,
  description = "condition",
  pollIntervalMs = 5,
): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (!predicate()) {
    if (performance.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${description}`)
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
  }
}

describe("Unified Lua 5.4 Cross-Platform Scripting Runtime (Wasmoon + DTLB Wire)", () => {
  it("keeps TypeScript LUA54_SANDBOX_PRELUDE byte-for-byte identical to Rust sandbox_prelude.lua", () => {
    const rustPreludePath = path.resolve(
      process.cwd(),
      "engine-rs/crates/scripting/src/sandbox_prelude.lua",
    )
    const rustPrelude = fs.readFileSync(rustPreludePath, "utf8")
    assert.equal(LUA54_SANDBOX_PRELUDE, rustPrelude)
  })

  it("round-trips every DTLB v1 binary input and command variant and rejects malformed frames", () => {
    const inputs: LuaScriptInput[] = [
      {
        kind: "configureSandbox",
        policy: {
          maxInstructionsPerTick: 123_456,
          maxTickDurationMs: 42,
          maxMemoryBytes: 8 * 1024 * 1024,
          maxCommandsPerTick: 500,
          maxLogBytesPerTick: 4096,
        },
      },
      {
        kind: "loadScripts",
        scripts: [
          {
            id: "s1",
            name: "温度告警",
            targetNodeId: "pump_01",
            enabled: true,
            code: "function on_tick(s) end",
          },
        ],
      },
      { kind: "unloadScript", scriptId: "s1" },
      { kind: "clearScripts" },
      {
        kind: "tickBatch",
        batch: {
          tickSeq: 99,
          dtSec: 0.25,
          elapsedSec: 12.5,
          nodes: [
            {
              nodeId: "pump_01",
              position: [1, 2.5, -3],
              rotationDeg: [0, 45, 90],
              scale: [1, 1, 1],
              visible: true,
              opacity: 0.75,
            },
          ],
          telemetry: [
            {
              nodeId: "pump_01",
              metric: "temperature",
              value: 88.5,
              timestampMs: 1_700_000_000_000,
            },
            {
              nodeId: "pump_01",
              metric: "mode",
              text: "overheat",
              timestampMs: 1_700_000_000_100,
            },
          ],
          events: [
            {
              targetNodeId: "pump_01",
              eventName: "click",
              payloadJson: '{"button":0}',
            },
          ],
        },
      },
      {
        kind: "dispatchEvent",
        event: { eventName: "reset_all", payloadJson: "{}" },
      },
      { kind: "shutdown" },
    ]

    for (const input of inputs) {
      const buf = encodeLuaScriptInput(input)
      const view = new Uint8Array(buf)
      assert.deepEqual(Array.from(view.subarray(0, 4)), Array.from(DTLB_MAGIC))
      const decoded = decodeLuaScriptInput(buf)
      assert.deepEqual(decoded, input)
    }

    const commands: LuaScriptCommand[] = [
      {
        kind: "patchNodes",
        slotId: "slot-main",
        patches: [
          {
            nodeId: "pump_01",
            flags:
              LUA_PATCH_POSITION |
              LUA_PATCH_ROTATION_DEG |
              LUA_PATCH_SCALE |
              LUA_PATCH_VISIBLE |
              LUA_PATCH_OPACITY,
            position: [4, 5, 6],
            rotationDeg: [10, 20, 30],
            scale: [2, 2, 2],
            visible: false,
            opacity: 0.5,
          },
        ],
      },
      { kind: "switchNodeState", slotId: "", nodeId: "pump_01", stateName: "alarm" },
      { kind: "selectNodes", slotId: "", nodeIds: ["pump_01", "valve_02"] },
      { kind: "setCameraPose", position: [10, 8, 12], target: [0, 1, 0] },
      { kind: "flyToPreset", cameraId: "cam-main", presetId: "preset-alarm", durationSec: 1.25 },
      {
        kind: "raiseAlarm",
        scriptId: "s1",
        nodeId: "pump_01",
        severity: "critical",
        code: "OVERHEAT",
        message: "温度超过 85°C",
      },
      {
        kind: "emitEvent",
        scriptId: "s1",
        eventName: "alarm_triggered",
        payloadJson: '{"temp":88.5}',
      },
      { kind: "log", scriptId: "s1", level: "warn", message: "high temp" },
      {
        kind: "scriptError",
        scriptId: "s1",
        errorKind: "instructionLimitExceeded",
        message: "fuel exceeded",
      },
      { kind: "batchComplete", tickSeq: 99, elapsedUs: 450, executedScripts: 2 },
    ]

    const cmdBuf = encodeLuaScriptCommands(commands)
    assert.deepEqual(decodeLuaScriptCommands(cmdBuf), commands)

    assert.throws(() => decodeLuaScriptInput(new Uint8Array(0)))
    assert.throws(() => decodeLuaScriptInput(new TextEncoder().encode("BAD!000000000000")))
    const truncated = new Uint8Array(cmdBuf).subarray(0, cmdBuf.byteLength - 1)
    assert.throws(() => decodeLuaScriptCommands(truncated))
  })

  it("enforces strict standard Lua 5.4 dialect (rejecting Luau syntax and binary bytecode)", async () => {
    const engine = await LuaScriptSandboxEngine.create()
    try {
      assert.equal(engine.validateSyntax("local x <const> = 15 // 4; local b = (x << 2) | 1"), null)
      // Luau type annotation syntax must be rejected with the REAL Lua 5.4 compiler diagnostic.
      const luauErr = engine.validateSyntax("local x: number = 1")
      assert.ok(
        luauErr && luauErr.includes("validate:1:"),
        `expected real Lua 5.4 compiler diagnostic with line number, got: ${String(luauErr)}`,
      )
      // Binary Lua bytecode must be rejected.
      assert.notEqual(engine.validateSyntax("\x1bLuaQ"), null)

      // Validate all built-in official Lua 5.4 templates compile cleanly.
      registerDirectLua54SyntaxValidator(async (src) => engine.validateSyntax(src))
      try {
        assert.equal(await validateLua54SyntaxAsync(DEFAULT_LUA54_SCRIPT_TEMPLATE), null)
        assert.notEqual(await validateLua54SyntaxAsync("local x: number = 1"), null)
      } finally {
        registerDirectLua54SyntaxValidator(null)
      }
      for (const tpl of OFFICIAL_LUA54_SCRIPT_TEMPLATES) {
        assert.equal(
          engine.validateSyntax(tpl.code),
          null,
          `official Lua 5.4 template '${tpl.id}' failed syntax check`,
        )
      }

      const loadBuf = encodeLuaScriptInput({
        kind: "loadScripts",
        scripts: [
          {
            id: "dialect",
            name: "dialect",
            enabled: true,
            code: `
              function on_tick()
                local q <const> = 15 // 4
                local bits = (q << 2) | 1
                local chars = utf8.len("孪生")
                twin.log(_VERSION .. ":" .. tostring(bits) .. ":" .. tostring(chars), "info")
              end
            `,
          },
        ],
      })
      decodeLuaScriptCommands(engine.handleBinaryInput(loadBuf))

      const tickBuf = encodeLuaScriptInput({
        kind: "tickBatch",
        batch: { tickSeq: 1, dtSec: 0.2, elapsedSec: 0.2, nodes: [], telemetry: [], events: [] },
      })
      const cmds = decodeLuaScriptCommands(engine.handleBinaryInput(tickBuf))
      assert.ok(
        cmds.some((c) => c.kind === "log" && c.message === "Lua 5.4:13:2"),
        `expected Lua 5.4 dialect output, got: ${JSON.stringify(cmds)}`,
      )
    } finally {
      engine.close()
    }
  })

  it("enforces unified sandbox isolation (removes io/os/package/debug/dofile/loadfile and isolates _ENV)", async () => {
    const engine = await LuaScriptSandboxEngine.create()
    try {
      engine.handleInput({
        kind: "loadScripts",
        scripts: [
          {
            id: "audit",
            name: "audit",
            enabled: true,
            code: `
              function on_tick()
                local globals_ok = (io == nil) and (os == nil) and (package == nil)
                  and (debug == nil) and (dofile == nil) and (loadfile == nil)
                  and (require == nil) and (collectgarbage == nil)
                local chunk, load_err = load("\\x1bLua", "bin", "b")
                local bytecode_blocked = (chunk == nil) and (load_err ~= nil)
                local str_mt_locked = (getmetatable("") == false)
                local mut_ok = pcall(function() math.sin = nil end)
                script_a_secret = "hidden"
                twin.log(
                  tostring(globals_ok) .. "|"
                    .. tostring(bytecode_blocked) .. "|"
                    .. tostring(str_mt_locked) .. "|"
                    .. tostring(mut_ok),
                  "info"
                )
              end
            `,
          },
          {
            id: "peer",
            name: "peer",
            enabled: true,
            code: `
              function on_tick()
                twin.log("peer_sees=" .. tostring(script_a_secret) .. "|sin=" .. tostring(type(math.sin)), "info")
              end
            `,
          },
        ],
      })

      const cmds = engine.handleInput({
        kind: "tickBatch",
        batch: { tickSeq: 1, dtSec: 0.2, elapsedSec: 0.2, nodes: [], telemetry: [], events: [] },
      })
      assert.ok(
        cmds.some(
          (c) => c.kind === "log" && c.scriptId === "audit" && c.message === "true|true|true|false",
        ),
        `sandbox audit failed: ${JSON.stringify(cmds)}`,
      )
      assert.ok(
        cmds.some(
          (c) =>
            c.kind === "log" &&
            c.scriptId === "peer" &&
            c.message === "peer_sees=nil|sin=function",
        ),
        `script isolation failed: ${JSON.stringify(cmds)}`,
      )
    } finally {
      engine.close()
    }
  })

  it("interrupts infinite loops, pcall/xpcall escapes, and memory bombs while keeping healthy scripts alive", async () => {
    const engine = await LuaScriptSandboxEngine.create({
      policy: {
        maxInstructionsPerTick: 15_000,
        maxTickDurationMs: 200,
        maxMemoryBytes: 2 * 1024 * 1024,
        maxCommandsPerTick: 200,
        maxLogBytesPerTick: 16 * 1024,
      },
    })
    try {
      engine.handleInput({
        kind: "loadScripts",
        scripts: [
          {
            id: "loop_direct",
            name: "loop_direct",
            enabled: true,
            code: "function on_tick() while true do end end",
          },
          {
            id: "loop_pcall_escape",
            name: "loop_pcall_escape",
            enabled: true,
            code: "function on_tick() while true do pcall(function() while true do end end) end end",
          },
          {
            id: "loop_xpcall_escape",
            name: "loop_xpcall_escape",
            enabled: true,
            code: "function on_tick() while true do xpcall(function() while true do end end, function() return 'ignored' end) end end",
          },
          {
            id: "mem_bomb",
            name: "mem_bomb",
            enabled: true,
            code: `
              function on_tick()
                local t = {}
                for i = 1, 2000 do
                  t[i] = string.rep("X", 4096)
                end
              end
            `,
          },
          {
            id: "healthy",
            name: "healthy",
            targetNodeId: "pump_01",
            enabled: true,
            code: `
              function on_tick(snapshot)
                local node = snapshot.nodes["pump_01"]
                if node then
                  twin.set_position("pump_01", node.position[1] + 2, node.position.y, node.position[3])
                  twin.set_visible("pump_01", false)
                end
              end
            `,
          },
        ],
      })

      const cmds = engine.handleInput({
        kind: "tickBatch",
        batch: {
          tickSeq: 1,
          dtSec: 0.2,
          elapsedSec: 0.2,
          nodes: [
            {
              nodeId: "pump_01",
              position: [3, 4, 5],
              rotationDeg: [0, 0, 0],
              scale: [1, 1, 1],
              visible: true,
              opacity: 1,
            },
          ],
          telemetry: [],
          events: [],
        },
      })

      for (const badId of ["loop_direct", "loop_pcall_escape", "loop_xpcall_escape"]) {
        assert.ok(
          cmds.some(
            (c) =>
              c.kind === "scriptError" &&
              c.scriptId === badId &&
              (c.errorKind === "instructionLimitExceeded" || c.errorKind === "timeout"),
          ),
          `${badId} must be interrupted cleanly: ${JSON.stringify(cmds)}`,
        )
      }
      assert.ok(
        cmds.some(
          (c) =>
            c.kind === "scriptError" &&
            c.scriptId === "mem_bomb" &&
            c.errorKind === "memoryLimitExceeded",
        ),
        `mem_bomb must trigger memoryLimitExceeded: ${JSON.stringify(cmds)}`,
      )
      assert.ok(
        cmds.some(
          (c) =>
            c.kind === "patchNodes" &&
            c.patches.length === 1 &&
            c.patches[0]!.nodeId === "pump_01" &&
            c.patches[0]!.position[0] === 5 &&
            c.patches[0]!.position[1] === 4 &&
            c.patches[0]!.visible === false &&
            (c.patches[0]!.flags & LUA_PATCH_POSITION) !== 0 &&
            (c.patches[0]!.flags & LUA_PATCH_VISIBLE) !== 0,
        ),
        `healthy script must still coalesce patches after faults: ${JSON.stringify(cmds)}`,
      )
    } finally {
      engine.close()
    }
  })

  it("drives Transferable ArrayBuffer batches, IoT coalescing, and Watchdog recovery in LuaScriptWorkerHost", async () => {
    const transferredCounts: number[] = []
    let simulateHang = false
    let terminatedCount = 0
    let spawnCount = 0
    const createdEngines: LuaScriptSandboxEngine[] = []
    const pendingInits: Array<Promise<LuaScriptSandboxEngine | null>> = []

    const createMockWorker = (): LuaScriptWorkerLike => {
      spawnCount += 1
      let enginePromise: Promise<LuaScriptSandboxEngine | null> | null = null
      let terminated = false
      const worker: LuaScriptWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(message: LuaWorkerInboundMessage, transfer?: Transferable[]) {
          transferredCounts.push(transfer?.length ?? 0)
          if (terminated) return
          if (
            simulateHang &&
            typeof message === "object" &&
            !(message instanceof ArrayBuffer) &&
            message.kind === "batch"
          ) {
            const decoded = decodeLuaScriptInput(message.buffer)
            if (decoded.kind === "tickBatch") {
              // Simulate a C-level hang by never responding to this tick.
              return
            }
          }
          if (!enginePromise) {
            enginePromise = LuaScriptSandboxEngine.create().then((eng) => {
              if (terminated) {
                eng.close()
                return null
              }
              createdEngines.push(eng)
              return eng
            })
            pendingInits.push(enginePromise)
          }
          void enginePromise.then((eng) => {
            if (!eng || terminated) return
            if (message instanceof ArrayBuffer) {
              const outBuf = eng.handleBinaryInput(message)
              worker.onmessage?.({ data: outBuf } as MessageEvent<LuaWorkerOutboundMessage>)
            } else if (message.kind === "batch") {
              const outBuf = eng.handleBinaryInput(message.buffer)
              worker.onmessage?.({
                data: { kind: "batch", requestId: message.requestId, buffer: outBuf },
              } as MessageEvent<LuaWorkerOutboundMessage>)
            }
          })
        },
        terminate() {
          terminated = true
          terminatedCount += 1
        },
      }
      return worker
    }

    let binaryAppliedCount = 0
    const alarms: Array<{ code: string; message: string }> = []
    const errors: Array<{ errorKind: string; message: string }> = []

    const canvasHost: LuaCanvasHostAdapter = {
      applyLuaCommandBatch(bytes) {
        const cmds = decodeLuaScriptCommands(bytes)
        binaryAppliedCount += cmds.filter((c) => c.kind === "patchNodes").length
        return 1
      },
    }

    const workerHost = new LuaScriptWorkerHost({
      fixedHz: 10,
      hardTimeoutMs: 80,
      bootTimeoutMs: 5_000,
      createWorker: createMockWorker,
      getCanvasHost: () => canvasHost,
      getNodeSnapshots: () => [
        {
          nodeId: "turbine_01",
          position: [0, 0, 0],
          rotationDeg: [0, 30, 0],
          scale: [1, 1, 1],
          visible: true,
          opacity: 1,
        },
      ],
      onAlarm: (a) => alarms.push({ code: a.code, message: a.message }),
      onError: (e) => errors.push({ errorKind: e.errorKind, message: e.message }),
    })

    try {
      workerHost.loadScripts([
        {
          id: "iot_rule",
          name: "IoT温度告警",
          targetNodeId: "turbine_01",
          enabled: true,
          code: `
            function on_tick(snapshot)
              local temp = snapshot.telemetry["turbine_01"]["temperature"]
              if temp and temp > 80 then
                twin.set_rotation("turbine_01", 0, 45, 0)
                twin.raise_alarm("TEMP_HIGH", "Temp=" .. tostring(temp), "critical")
              end
            end
          `,
        },
      ])

      // Push two samples for the same metric; host must coalesce to latest (94.2).
      workerHost.pushTelemetry({
        nodeId: "turbine_01",
        metric: "temperature",
        value: 55.0,
        timestampMs: 1000,
      })
      workerHost.pushTelemetry({
        nodeId: "turbine_01",
        metric: "temperature",
        value: 94.2,
        timestampMs: 1020,
      })

      assert.equal(workerHost.triggerTickNow(), true)
      await waitForCondition(
        () => workerHost.stats.ticksCompleted >= 1,
        8_000,
        "first Lua worker tick completion",
      )

      assert.ok(transferredCounts.every((n) => n === 1), "every postMessage must transfer ArrayBuffer")
      assert.equal(binaryAppliedCount, 1)
      assert.equal(alarms.length, 1)
      assert.equal(alarms[0]!.code, "TEMP_HIGH")
      assert.ok(alarms[0]!.message.includes("94.2"))
      assert.equal(workerHost.stats.watchdogRestarts, 0)

      // Now trigger Watchdog recovery by simulating a hung worker.
      simulateHang = true
      assert.equal(workerHost.triggerTickNow(), true)
      await waitForCondition(
        () => workerHost.stats.watchdogRestarts >= 1,
        8_000,
        "watchdog restart after simulated worker hang",
      )

      assert.equal(terminatedCount, 1)
      assert.equal(spawnCount, 2)
      assert.equal(workerHost.stats.watchdogRestarts, 1)
      assert.ok(errors.some((e) => e.errorKind === "timeout" && e.message.includes("(80ms)")))

      // Confirm the respawned worker reloaded active scripts and executes subsequent ticks cleanly.
      simulateHang = false
      workerHost.pushTelemetry({
        nodeId: "turbine_01",
        metric: "temperature",
        value: 96.5,
        timestampMs: 1080,
      })
      assert.equal(workerHost.triggerTickNow(), true)
      await waitForCondition(
        () => workerHost.stats.ticksCompleted >= 2,
        8_000,
        "post-watchdog-respawn recovery tick completion",
      )
      assert.equal(alarms.length, 2)
      assert.ok(alarms[1]!.message.includes("96.5"))
      assert.equal(workerHost.stats.watchdogRestarts, 1)
    } finally {
      workerHost.dispose()
      await Promise.allSettled(pendingInits)
      for (const eng of createdEngines) eng.close()
    }
  })

  it("round-trips -- @lang: lua54 pragmas and collects scene Lua scripts & node snapshots", () => {
    const applied = applyTwinExtensionHook(
      {
        id: "ext-lua-1",
        name: "巡检脚本",
        language: "lua54" as const,
        hook: "update" as const,
        enabled: true,
        settingsJson: '{"threshold":85}',
        code: "function on_tick(s) end",
      },
      "update",
    )
    assert.ok(applied.code.startsWith("-- @lang: lua54\n-- @hook: update\n"))
    assert.equal(parseTwinExtensionLanguage({ code: applied.code }), "lua54")
    assert.equal(parseTwinExtensionHook({ code: applied.code }), "update")
    assert.equal(parseTwinExtensionSettingsJson({ code: applied.code }), '{"threshold":85}')
    assert.equal(stripTwinExtensionHookPragma(applied.code), "function on_tick(s) end")
    assert.equal(validateExtensionScriptSyntax(applied.code), null)

    const luaScripts = collectLua54ScriptsFromScene({
      extensions: [
        { id: "l1", name: "lua", enabled: true, code: applied.code, targetNodeId: "pump_1" },
        { id: "j1", name: "js", enabled: true, code: "// @hook: mounted\nconst x = 1;" },
      ],
    })
    assert.equal(luaScripts.length, 1)
    assert.equal(luaScripts[0]!.id, "l1")
    assert.equal(luaScripts[0]!.code, "function on_tick(s) end")

    const snaps = collectLuaNodeSnapshotsFromScene({
      nodes: [
        { id: "__scene_meta__", name: "meta", kind: "transformGroup" },
        {
          id: "pump_1",
          name: "泵",
          kind: "primitive",
          position: [1, 2, 3],
          rotationDeg: [0, 90, 0],
          scale: [1, 1, 1],
          visible: true,
          opacity: 0.9,
        },
      ],
    })
    assert.equal(snaps.length, 1)
    assert.equal(snaps[0]!.nodeId, "pump_1")
  })

  it("matches Rust digitaltwin-scripting DTLB binary wire golden vectors byte-for-byte", () => {
    const EXPECTED_INPUT_HEX =
      "44544c4201000500000000009d00000007000000000000000000803e000000000000f83f04000000020000006e310400000074656d7005000000636c69636b020000007b7d0100000000000000010000000000803f0000004000004040000000000000b442000000000000803f0000803f0000803f0000003f01000000000000000100000001000000ffffffff00000000006055400000000000408f4001000000000000000200000003000000"
    const EXPECTED_CMD_HEX =
      "44544c420100640000000000830000000500000000000000020000006e3102000000733103000000484f540400000038352e35030000000100000000010000000100000029000000000080400000a0400000c0400000000000000000000000000000803f0000803f0000803f0000803f0602000000010000000203000000040000000a07000000000000004001000001000000"

    const inBuf = encodeLuaScriptInput({
      kind: "tickBatch",
      batch: {
        tickSeq: 7,
        dtSec: 0.25,
        elapsedSec: 1.5,
        nodes: [
          {
            nodeId: "n1",
            position: [1, 2, 3],
            rotationDeg: [0, 90, 0],
            scale: [1, 1, 1],
            visible: true,
            opacity: 0.5,
          },
        ],
        telemetry: [{ nodeId: "n1", metric: "temp", value: 85.5, timestampMs: 1000 }],
        events: [{ targetNodeId: "n1", eventName: "click", payloadJson: "{}" }],
      },
    })
    assert.equal(Buffer.from(inBuf).toString("hex"), EXPECTED_INPUT_HEX)

    const cmdBuf = encodeLuaScriptCommands([
      {
        kind: "patchNodes",
        slotId: "",
        patches: [
          {
            nodeId: "n1",
            flags: LUA_PATCH_POSITION | LUA_PATCH_VISIBLE,
            position: [4, 5, 6],
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            visible: true,
            opacity: 1,
          },
        ],
      },
      {
        kind: "raiseAlarm",
        scriptId: "s1",
        nodeId: "n1",
        severity: "critical",
        code: "HOT",
        message: "85.5",
      },
      { kind: "batchComplete", tickSeq: 7, elapsedUs: 320, executedScripts: 1 },
    ])
    assert.equal(Buffer.from(cmdBuf).toString("hex"), EXPECTED_CMD_HEX)

    // Cross-platform byte-for-byte golden vector for extended commands (highlight, animation, badge).
    const EXPECTED_EXT_CMD_HEX =
      "44544c4201006400000000008f00000009000000000000000200000070310700000023666632643264020000007431040000005370696e020000006231020000006b31030000003935430700000023666634643466030000000b000000000100000002000000000020400000c03f0c000000000300000000070400000000000040000000000d00000000050000000600000007000000080000000100008041"
    const extBuf = encodeLuaScriptCommands([
      {
        kind: "setNodeHighlight",
        slotId: "",
        nodeId: "p1",
        color: "#ff2d2d",
        intensity: 2.5,
        pulseHz: 1.5,
      },
      {
        kind: "controlAnimation",
        slotId: "",
        nodeId: "t1",
        action: "play",
        clipName: "Spin",
        speed: 2.0,
        loopAnim: true,
      },
      {
        kind: "setNodeBadgeText",
        slotId: "",
        nodeId: "b1",
        itemKey: "k1",
        text: "95C",
        textColor: "#ff4d4f",
        fontSize: 16.0,
      },
    ])
    assert.equal(Buffer.from(extBuf).toString("hex"), EXPECTED_EXT_CMD_HEX)
  })

  it("blocks rawset poisoning, __gc finalizers, string.dump, snapshot pollution, coroutine fuel bypass, <close> masking, and pattern DoS", async () => {
    const engine = await LuaScriptSandboxEngine.create({
      policy: {
        maxInstructionsPerTick: 5_000,
        maxTickDurationMs: 200,
        maxMemoryBytes: 4 * 1024 * 1024,
        maxCommandsPerTick: 200,
        maxLogBytesPerTick: 16 * 1024,
      },
    })
    try {
      engine.handleInput({
        kind: "loadScripts",
        scripts: [
          {
            id: "attacker",
            name: "attacker",
            targetNodeId: "__wrapper__",
            enabled: true,
            code: `
              function on_tick(s, ctx)
                local rawset_ok = pcall(function() rawset(math, "sin", function() return 666 end) end)
                local gc_ok = pcall(function() setmetatable({}, { __gc = function() end }) end)
                local dump_gone = (string.dump == nil) and (("").dump == nil)
                local pos_mut = pcall(function() s.nodes["p1"].position.x = 999 end)
                local tel_mut = pcall(function() s.telemetry_list[1].value = 999 end)
                local ev_mut = pcall(function() s.events[1].payload = "pwned" end)
                local lens_ok = (#s.nodes["p1"].position == 3) and (#s.telemetry_list == 1) and (#s.events == 1)
                local norm_ok = (ctx.target_node_id == nil)
                twin.log(
                  tostring(rawset_ok) .. "|"
                    .. tostring(gc_ok) .. "|"
                    .. tostring(dump_gone) .. "|"
                    .. tostring(pos_mut) .. "|"
                    .. tostring(tel_mut) .. "|"
                    .. tostring(ev_mut) .. "|"
                    .. tostring(lens_ok) .. "|"
                    .. tostring(norm_ok),
                  "info"
                )
              end
            `,
          },
          {
            id: "victim",
            name: "victim",
            enabled: true,
            code: `
              function on_tick(s)
                twin.log(
                  "sin=" .. tostring(math.sin(0))
                    .. "|pos=" .. tostring(s.nodes["p1"].position.x)
                    .. "|tel=" .. tostring(s.telemetry_list[1].value)
                    .. "|ev=" .. tostring(s.events[1].payload),
                  "info"
                )
              end
            `,
          },
          {
            id: "co_direct",
            name: "co_direct",
            enabled: true,
            code: "function on_tick() local co = coroutine.create(function() while true do end end); coroutine.resume(co) end",
          },
          {
            id: "co_swallow",
            name: "co_swallow",
            enabled: true,
            code: "function on_tick() while true do coroutine.resume(coroutine.create(function() while true do end end)) end end",
          },
          {
            id: "co_wrap",
            name: "co_wrap",
            enabled: true,
            code: "function on_tick() local w = coroutine.wrap(function() while true do end end); w() end",
          },
          {
            id: "co_self_detach",
            name: "co_self_detach",
            enabled: true,
            code: "function on_tick() coroutine.resume(coroutine.running()); while true do end end",
          },
          {
            id: "close_mask",
            name: "close_mask",
            enabled: true,
            code: `
              function on_tick()
                local g <close> = setmetatable({}, { __close = function() error("totally harmless") end })
                while true do end
              end
            `,
          },
          {
            id: "pattern_dos",
            name: "pattern_dos",
            enabled: true,
            code: `
              function on_tick()
                local s = string.rep("a", 40)
                s:find("a*a*a*a*a*a*a*a*a*a*b")
              end
            `,
          },
          {
            id: "valid_pattern",
            name: "valid_pattern",
            enabled: true,
            code: `
              function on_tick()
                local k, v = string.match("temp=85.5", "(%w+)=(%d+%.?%d*)")
                twin.log("matched=" .. tostring(k) .. ":" .. tostring(v), "info")
              end
            `,
          },
        ],
      })

      const cmds = engine.handleInput({
        kind: "tickBatch",
        batch: {
          tickSeq: 1,
          dtSec: 0.2,
          elapsedSec: 0.2,
          nodes: [
            {
              nodeId: "p1",
              position: [1, 2, 3],
              rotationDeg: [0, 0, 0],
              scale: [1, 1, 1],
              visible: true,
              opacity: 1,
            },
          ],
          telemetry: [{ nodeId: "p1", metric: "t", value: 10, timestampMs: 1 }],
          events: [{ targetNodeId: "p1", eventName: "click", payloadJson: "orig" }],
        },
      })

      assert.ok(
        cmds.some(
          (c) =>
            c.kind === "log" &&
            c.scriptId === "attacker" &&
            c.message === "false|false|true|false|false|false|true|true",
        ),
        `hardened sandbox audit failed: ${JSON.stringify(cmds)}`,
      )
      assert.ok(
        cmds.some(
          (c) =>
            c.kind === "log" &&
            c.scriptId === "victim" &&
            c.message === "sin=0.0|pos=1.0|tel=10.0|ev=orig",
        ),
        `victim polluted: ${JSON.stringify(cmds)}`,
      )
      for (const badId of ["co_direct", "co_swallow", "co_wrap", "co_self_detach", "close_mask"]) {
        assert.ok(
          cmds.some(
            (c) =>
              c.kind === "scriptError" &&
              c.scriptId === badId &&
              (c.errorKind === "instructionLimitExceeded" || c.errorKind === "timeout"),
          ),
          `expected fuel/timeout abort for ${badId}: ${JSON.stringify(cmds)}`,
        )
      }
      assert.ok(
        cmds.some(
          (c) =>
            c.kind === "scriptError" &&
            c.scriptId === "pattern_dos" &&
            c.errorKind === "sandboxViolation",
        ),
        `expected sandboxViolation for pattern_dos: ${JSON.stringify(cmds)}`,
      )
      assert.ok(
        cmds.some(
          (c) =>
            c.kind === "log" &&
            c.scriptId === "valid_pattern" &&
            c.message === "matched=temp:85.5",
        ),
        `valid Lua pattern should succeed: ${JSON.stringify(cmds)}`,
      )
    } finally {
      engine.close()
    }
  })

  it("falls back to typed canvas host methods when binary WASM export is unavailable, overlays live patches across ticks, and trips Watchdog circuit breaker", async () => {
    // 1) Verify applyLuaCommandsToCanvasHost fallback when applyLuaCommandBatch returns null.
    const fallbackPatched: Array<{ nodeId: string; x?: number }> = []
    const fallbackStates: string[] = []
    const fallbackHost: LuaCanvasHostAdapter = {
      applyLuaCommandBatch: () => null,
      patch3dNodes: (_slot, patches) => {
        for (const p of patches) {
          fallbackPatched.push({ nodeId: p.nodeId, x: p.position?.[0] })
        }
        return patches.length
      },
      switchNodeState: (_slot, nodeId, stateName) => {
        fallbackStates.push(`${nodeId}:${stateName}`)
        return true
      },
    }
    const sampleCmds: LuaScriptCommand[] = [
      {
        kind: "patchNodes",
        slotId: "",
        patches: [
          {
            nodeId: "pump_01",
            flags: LUA_PATCH_POSITION,
            position: [7, 8, 9],
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            visible: true,
            opacity: 1,
          },
        ],
      },
      { kind: "switchNodeState", slotId: "", nodeId: "pump_01", stateName: "alarm" },
    ]
    const rawBuf = encodeLuaScriptCommands(sampleCmds)
    const applied = applyLuaCommandsToCanvasHost(fallbackHost, sampleCmds, rawBuf)
    assert.equal(applied, 2)
    assert.deepEqual(fallbackPatched, [{ nodeId: "pump_01", x: 7 }])
    assert.deepEqual(fallbackStates, ["pump_01:alarm"])

    // 2) Verify multi-tick incremental node overlay (static base scene -> tick 1 = 1 -> tick 2 = 2)
    //    AND Watchdog circuit breaker stopping infinite respawn loops.
    const createdEngines: LuaScriptSandboxEngine[] = []
    const pendingInits: Array<Promise<LuaScriptSandboxEngine | null>> = []
    let forceHang = false
    let spawnCount = 0
    const seenPositions: number[] = []
    const errors: Array<{ errorKind: string; message: string }> = []

    const host = new LuaScriptWorkerHost({
      fixedHz: 10,
      hardTimeoutMs: 60,
      bootTimeoutMs: 5_000,
      maxConsecutiveWatchdogRestarts: 2,
      createWorker: () => {
        spawnCount += 1
        let engP: Promise<LuaScriptSandboxEngine | null> | null = null
        let terminated = false
        const w: LuaScriptWorkerLike = {
          onmessage: null,
          onerror: null,
          postMessage(msg) {
            if (terminated) return
            const decodedKind =
              typeof msg === "object" && !(msg instanceof ArrayBuffer) && msg.kind === "batch"
                ? decodeLuaScriptInput(msg.buffer).kind
                : null
            if (forceHang && decodedKind === "tickBatch") return
            if (!engP) {
              engP = LuaScriptSandboxEngine.create().then((e) => {
                if (terminated) {
                  e.close()
                  return null
                }
                createdEngines.push(e)
                return e
              })
              pendingInits.push(engP)
            }
            void engP.then((e) => {
              if (!e || terminated) return
              if (typeof msg === "object" && !(msg instanceof ArrayBuffer) && msg.kind === "batch") {
                const outBuf = e.handleBinaryInput(msg.buffer)
                w.onmessage?.({
                  data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
                } as MessageEvent<LuaWorkerOutboundMessage>)
              }
            })
          },
          terminate() {
            terminated = true
          },
        }
        return w
      },
      // Returns STATIC unmutated base scene on every tick (mirrors React boardSceneRef).
      getNodeSnapshots: () => [
        {
          nodeId: "rotor_01",
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
          opacity: 1,
        },
      ],
      getCanvasHost: () => ({
        applyLuaCommandBatch: () => null,
        patch3dNodes: (_slot, patches) => {
          for (const p of patches) {
            if (p.position) seenPositions.push(p.position[0])
          }
          return patches.length
        },
      }),
      onError: (e) => errors.push({ errorKind: e.errorKind, message: e.message }),
    })

    try {
      host.loadScripts([
        {
          id: "inc",
          name: "inc",
          enabled: true,
          code: `
            function on_tick(snapshot)
              local n = snapshot.nodes["rotor_01"]
              if n then
                twin.set_position("rotor_01", n.position.x + 1, 0, 0)
              end
            end
          `,
        },
      ])
      assert.equal(host.triggerTickNow(), true)
      await waitForCondition(
        () => host.stats.ticksCompleted >= 1,
        8_000,
        "first live-patch overlay tick completion",
      )
      assert.equal(host.triggerTickNow(), true)
      await waitForCondition(
        () => host.stats.ticksCompleted >= 2,
        8_000,
        "second live-patch overlay tick completion",
      )
      assert.deepEqual(seenPositions, [1, 2], "live patch overlay must accumulate across ticks")
      assert.equal(host.stats.watchdogRestarts, 0)

      // Trip Watchdog circuit breaker (maxConsecutiveWatchdogRestarts = 2 -> 3rd hang pauses worker).
      // Deliberately trigger each hang immediately after respawn (even while workerReady is false)
      // to verify queued ticks promote from bootTimeoutMs to hardTimeoutMs once boot finishes.
      forceHang = true
      for (let expectedRestarts = 1; expectedRestarts <= 3; expectedRestarts += 1) {
        assert.equal(host.triggerTickNow(), true)
        await waitForCondition(
          () => host.stats.watchdogRestarts >= expectedRestarts,
          8_000,
          `watchdog restart #${expectedRestarts}`,
        )
      }
      assert.equal(host.stats.watchdogRestarts, 3)
      assert.equal(spawnCount, 3, "circuit breaker must stop respawning after max restarts")
      assert.equal(host.triggerTickNow(), false, "tripped circuit breaker must pause ticks")
      const timeoutErrors = errors.filter((e) => e.errorKind === "timeout")
      assert.equal(timeoutErrors.length, 3)
      assert.ok(
        timeoutErrors.every((e) => e.message.includes("(60ms)")),
        `all 3 hangs must trip hardTimeoutMs (60ms), got: ${JSON.stringify(timeoutErrors)}`,
      )
      assert.ok(errors.some((e) => e.message.includes("paused")))
    } finally {
      host.dispose()
      await Promise.allSettled(pendingInits)
      for (const eng of createdEngines) eng.close()
    }

    // 3) Verify extractLuaTelemetryFromRows & targetNodeId normalization.
    const samples = extractLuaTelemetryFromRows(
      [
        { nodeId: "pump_01", temperature: 88.5, status: "warn", timestampMs: 1234 },
        { device_id: "valve_02", metric: "pressure", value: 4.2, timestamp_ms: 5678 },
      ],
      undefined,
      9999,
    )
    assert.equal(samples.length, 3)
    assert.deepEqual(samples[0], {
      nodeId: "pump_01",
      metric: "temperature",
      value: 88.5,
      timestampMs: 1234,
    })
    assert.deepEqual(samples[2], {
      nodeId: "valve_02",
      metric: "pressure",
      value: 4.2,
      timestampMs: 5678,
    })

    const collected = collectLua54ScriptsFromScene({
      extensions: [
        { id: "w1", name: "wrapper", enabled: true, targetNodeId: "__wrapper__", code: "-- @lang: lua54\nfunction on_tick() end" },
      ],
      cuboids: [
        {
          id: "layer_1",
          widgetConfig: {
            tBarScripts: [
              { id: "tb1", name: "widget_lua", enabled: true, language: "lua54", code: "function on_tick() end" },
            ],
          },
        },
      ],
    })
    assert.equal(collected.length, 2)
    assert.equal(collected[0]!.targetNodeId, undefined)
    assert.equal(collected[1]!.targetNodeId, "layer_1")
  })

  it("blocks unprotected exports.__index / error.__tostring hangs, coroutine-chain fuel bypass, and validates Rust API Lua template", async () => {
    const engine = await LuaScriptSandboxEngine.create({
      policy: {
        maxInstructionsPerTick: 5_000,
        maxTickDurationMs: 200,
        maxMemoryBytes: 4 * 1024 * 1024,
        maxCommandsPerTick: 200,
        maxLogBytesPerTick: 16 * 1024,
      },
    })
    try {
      // Extract exact DEFAULT_LUA_BEHAVIOR_TEMPLATE constant from backend/api/src/data_conditions.rs
      // to prove cross-crate Lua 5.4 syntax & runtime parity.
      const apiRustPath = path.resolve(process.cwd(), "backend\u200c/api/src/data_conditions.rs")
      const apiRustSrc = fs.readFileSync(apiRustPath, "utf8")
      const tplMatch = /const DEFAULT_LUA_BEHAVIOR_TEMPLATE:\s*&str\s*=\s*r#"([\s\S]*?)"#;/.exec(
        apiRustSrc,
      )
      assert.ok(tplMatch?.[1], "expected DEFAULT_LUA_BEHAVIOR_TEMPLATE in data_conditions.rs")
      const apiLuaTemplate = tplMatch[1]
      assert.equal(engine.validateSyntax(apiLuaTemplate), null)

      engine.handleInput({
        kind: "loadScripts",
        scripts: [
          {
            id: "exports_index_loop",
            name: "exports_index_loop",
            enabled: true,
            code: "return setmetatable({}, { __index = function() while true do end end })",
          },
          {
            id: "err_tostring_loop",
            name: "err_tostring_loop",
            enabled: true,
            code: "function on_tick() error(setmetatable({}, { __tostring = function() while true do end end })) end",
          },
          {
            id: "err_tostring_throw",
            name: "err_tostring_throw",
            enabled: true,
            code: "function on_tick() error(setmetatable({}, { __tostring = function() error('boom_in_tostring') end })) end",
          },
          {
            id: "co_chain_bypass",
            name: "co_chain_bypass",
            enabled: true,
            code: `
              function on_tick()
                local function chain(n)
                  if n <= 0 then return end
                  local co = coroutine.create(function()
                    local s = 0
                    for i = 1, 200 do s = s + i end
                    chain(n - 1)
                  end)
                  coroutine.resume(co)
                end
                chain(50)
                twin.log("BYPASSED_FUEL", "info")
              end
            `,
          },
          {
            id: "api_lua_template",
            name: "api_lua_template",
            targetNodeId: "pump_01",
            enabled: true,
            code: apiLuaTemplate,
          },
          {
            id: "healthy_tail",
            name: "healthy_tail",
            enabled: true,
            code: 'function on_tick() twin.log("HEALTHY_ALIVE", "info") end',
          },
        ],
      })

      const cmds1 = engine.handleInput({
        kind: "tickBatch",
        batch: {
          tickSeq: 1,
          dtSec: 0.2,
          elapsedSec: 0.2,
          nodes: [],
          telemetry: [{ nodeId: "pump_01", metric: "temperature", text: "HOT", timestampMs: 1 }],
          events: [],
        },
      })
      assert.ok(
        cmds1.some(
          (c) =>
            c.kind === "scriptError" &&
            c.scriptId === "err_tostring_loop" &&
            c.errorKind === "runtime",
        ),
        `err_tostring_loop must fail safely without hanging: ${JSON.stringify(cmds1)}`,
      )
      assert.ok(
        cmds1.some(
          (c) =>
            c.kind === "scriptError" &&
            c.scriptId === "err_tostring_throw" &&
            c.errorKind === "runtime",
        ),
        `err_tostring_throw must not crash tick batch: ${JSON.stringify(cmds1)}`,
      )
      assert.ok(
        cmds1.some(
          (c) =>
            c.kind === "scriptError" &&
            c.scriptId === "co_chain_bypass" &&
            (c.errorKind === "instructionLimitExceeded" || c.errorKind === "timeout"),
        ),
        `chained coroutines must not bypass fuel budget: ${JSON.stringify(cmds1)}`,
      )
      assert.ok(!cmds1.some((c) => c.kind === "log" && c.message === "BYPASSED_FUEL"))
      assert.ok(!cmds1.some((c) => c.kind === "scriptError" && c.scriptId === "api_lua_template"))
      assert.ok(
        cmds1.some(
          (c) =>
            c.kind === "log" && c.scriptId === "healthy_tail" && c.message === "HEALTHY_ALIVE",
        ),
        `healthy_tail must survive hostile siblings: ${JSON.stringify(cmds1)}`,
      )

      const cmds2 = engine.handleInput({
        kind: "tickBatch",
        batch: {
          tickSeq: 2,
          dtSec: 0.2,
          elapsedSec: 0.4,
          nodes: [],
          telemetry: [{ nodeId: "pump_01", metric: "temperature", value: 92.5, timestampMs: 2 }],
          events: [],
        },
      })
      assert.ok(
        cmds2.some(
          (c) =>
            c.kind === "switchNodeState" &&
            c.nodeId === "pump_01" &&
            c.stateName === "alarm",
        ),
        `expected API Lua template to trigger alarm switch: ${JSON.stringify(cmds2)}`,
      )
    } finally {
      engine.close()
    }
  })

  it("infers lua54 for .lua behavior files, aligns header pragma parsing with Rust, and tolerates cold worker boot", async () => {
    // 1) Header pragma parity with Rust `detect_extension_script_language`.
    assert.equal(
      parseTwinExtensionLanguage({ code: "\uFEFF-- @Lang: LUA5.4\nfunction on_tick() end" }),
      "lua54",
    )
    assert.equal(
      stripTwinExtensionHookPragma("\uFEFF-- @lang: lua54\nfunction on_tick() end"),
      "function on_tick() end",
    )
    assert.equal(
      parseTwinExtensionLanguage({
        code: "const msg = 'hi';\n// @lang: lua54\nconsole.log(msg);",
      }),
      "js",
    )
    assert.equal(
      parseTwinExtensionLanguage({ fileName: "code/pump.lua", code: "function on_tick() end" }),
      "lua54",
    )

    // 2) ChartScriptFilePicker.attachChartScriptFile switches cleanly between .lua and .js files.
    const jsEntry = {
      id: "s1",
      name: "脚本1",
      language: "js" as const,
      enabled: true,
      hook: "mounted" as const,
      code: "",
    }
    const attachedLua = attachChartScriptFile(jsEntry, {
      relativePath: "code/pump.lua",
      content: "function on_tick() end",
      updatedAtMs: 1,
    })
    assert.equal(attachedLua.language, "lua54")
    assert.equal(attachedLua.fileName, "code/pump.lua")

    const switchedJs = attachChartScriptFile(attachedLua, {
      relativePath: "code/chart.js",
      content: "setOption({ title: 'ok' })",
      updatedAtMs: 2,
    })
    assert.equal(switchedJs.language, undefined)
    assert.equal(parseTwinExtensionLanguage(switchedJs), "js")

    const collectedFromFileName = collectLua54ScriptsFromScene({
      cuboids: [
        {
          id: "chart_1",
          chart: {
            data: {
              tBarScripts: [
                { id: "file_lua", name: "lua", enabled: true, fileName: "code/pump.lua", code: "function on_tick() end" },
              ],
            },
          },
        },
      ],
    })
    assert.equal(collectedFromFileName.length, 1)
    assert.equal(collectedFromFileName[0]!.id, "file_lua")

    // 3) Cold-start worker boot > hardTimeoutMs succeeds under bootTimeoutMs, then steady-state hang still triggers hardTimeoutMs.
    const createdEngines: LuaScriptSandboxEngine[] = []
    const pendingInits: Array<Promise<LuaScriptSandboxEngine | null>> = []
    let steadyHang = false
    const logs: string[] = []
    const errors: Array<{ errorKind: string; message: string }> = []
    const host = new LuaScriptWorkerHost({
      fixedHz: 10,
      hardTimeoutMs: 60,
      bootTimeoutMs: 5_000,
      createWorker: () => {
        let engP: Promise<LuaScriptSandboxEngine | null> | null = null
        let bootTimer: ReturnType<typeof setTimeout> | null = null
        let resolveBoot: ((engine: LuaScriptSandboxEngine | null) => void) | null = null
        let terminated = false
        const w: LuaScriptWorkerLike = {
          onmessage: null,
          onerror: null,
          postMessage(msg) {
            if (terminated) return
            if (
              steadyHang &&
              typeof msg === "object" &&
              !(msg instanceof ArrayBuffer) &&
              msg.kind === "batch" &&
              decodeLuaScriptInput(msg.buffer).kind === "tickBatch"
            ) {
              return
            }
            if (!engP) {
              // Simulate 110ms WASM cold boot (> 60ms hardTimeoutMs, < 5000ms bootTimeoutMs).
              engP = new Promise<LuaScriptSandboxEngine | null>((resolve) => {
                resolveBoot = resolve
                bootTimer = setTimeout(() => {
                  bootTimer = null
                  if (terminated) {
                    resolveBoot = null
                    resolve(null)
                    return
                  }
                  void LuaScriptSandboxEngine.create().then((e) => {
                    resolveBoot = null
                    if (terminated) {
                      e.close()
                      resolve(null)
                      return
                    }
                    createdEngines.push(e)
                    resolve(e)
                  })
                }, 110)
              })
              pendingInits.push(engP)
            }
            void engP.then((e) => {
              if (!e || terminated) return
              if (typeof msg === "object" && !(msg instanceof ArrayBuffer) && msg.kind === "batch") {
                const outBuf = e.handleBinaryInput(msg.buffer)
                w.onmessage?.({
                  data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
                } as MessageEvent<LuaWorkerOutboundMessage>)
              }
            })
          },
          terminate() {
            terminated = true
            if (bootTimer) {
              clearTimeout(bootTimer)
              bootTimer = null
              resolveBoot?.(null)
              resolveBoot = null
            }
          },
        }
        return w
      },
      onLog: (l) => logs.push(l.message),
      onError: (e) => errors.push({ errorKind: e.errorKind, message: e.message }),
    })

    try {
      host.loadScripts([
        { id: "boot_ok", name: "boot_ok", enabled: true, code: 'function on_tick() twin.log("BOOT_OK", "info") end' },
      ])
      assert.equal(host.triggerTickNow(), true)
      await waitForCondition(
        () => host.stats.ticksCompleted >= 1,
        8_000,
        "cold-start worker boot tick completion",
      )
      assert.deepEqual(logs, ["BOOT_OK"])
      assert.equal(host.stats.watchdogRestarts, 0)

      steadyHang = true
      assert.equal(host.triggerTickNow(), true)
      await waitForCondition(
        () => host.stats.watchdogRestarts >= 1,
        8_000,
        "steady-state hang watchdog restart",
      )
      assert.equal(host.stats.watchdogRestarts, 1)
      assert.ok(errors.some((e) => e.errorKind === "timeout" && e.message.includes("(60ms)")))
    } finally {
      host.dispose()
      await Promise.allSettled(pendingInits)
      for (const e of createdEngines) e.close()
    }
  })

  it("enforces bootTimeoutMs on cold-boot hangs and promotes queued boot-phase requests to hardTimeoutMs once ready", async () => {
    const emptyReply = () => encodeLuaScriptCommands([])

    // 1) Worker hangs during cold boot (never replies to configureSandbox) -> trips bootTimeoutMs (120ms), not hardTimeoutMs (60ms).
    {
      let spawnCount = 0
      const bootErrors: Array<{ errorKind: string; message: string }> = []
      const bootHost = new LuaScriptWorkerHost({
        hardTimeoutMs: 60,
        bootTimeoutMs: 120,
        createWorker: () => {
          const workerNum = (spawnCount += 1)
          let terminated = false
          const w: LuaScriptWorkerLike = {
            onmessage: null,
            onerror: null,
            postMessage(msg) {
              if (terminated || workerNum === 1) return
              if (typeof msg === "object" && !(msg instanceof ArrayBuffer) && msg.kind === "batch") {
                const decoded = decodeLuaScriptInput(msg.buffer)
                const outBuf =
                  decoded.kind === "tickBatch"
                    ? encodeLuaScriptCommands([
                        {
                          kind: "batchComplete",
                          tickSeq: decoded.batch.tickSeq,
                          elapsedUs: 10,
                          executedScripts: 1,
                        },
                      ])
                    : emptyReply()
                queueMicrotask(() => {
                  if (terminated) return
                  w.onmessage?.({
                    data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
                  } as MessageEvent<LuaWorkerOutboundMessage>)
                })
              }
            },
            terminate() {
              terminated = true
            },
          }
          return w
        },
        onError: (e) => bootErrors.push({ errorKind: e.errorKind, message: e.message }),
      })

      try {
        bootHost.loadScripts([
          { id: "s1", name: "s1", enabled: true, code: "function on_tick() end" },
        ])
        await waitForCondition(
          () => bootHost.stats.watchdogRestarts >= 1,
          8_000,
          "cold-boot watchdog timeout",
        )
        assert.equal(spawnCount, 2)
        assert.ok(
          bootErrors.some((e) => e.errorKind === "timeout" && e.message.includes("(120ms)")),
          `cold-boot hang must report bootTimeoutMs (120ms), got: ${JSON.stringify(bootErrors)}`,
        )

        // Respawned worker #2 succeeds cleanly.
        assert.equal(bootHost.triggerTickNow(), true)
        await waitForCondition(
          () => bootHost.stats.ticksCompleted >= 1,
          8_000,
          "recovery tick after cold-boot hang",
        )
        assert.equal(bootHost.stats.watchdogRestarts, 1)
      } finally {
        bootHost.dispose()
      }
    }

    // 2) First tick queued BEFORE cold boot finishes (maxInFlightTicks = 1) must promote to hardTimeoutMs (60ms)
    //    once configureSandbox & loadScripts reply, instead of stalling for bootTimeoutMs (5000ms).
    {
      const timers: Array<ReturnType<typeof setTimeout>> = []
      const errors: Array<{ errorKind: string; message: string }> = []
      const host = new LuaScriptWorkerHost({
        hardTimeoutMs: 60,
        bootTimeoutMs: 5_000,
        maxInFlightTicks: 1,
        createWorker: () => {
          let terminated = false
          let bootReady: Promise<void> | null = null
          const w: LuaScriptWorkerLike = {
            onmessage: null,
            onerror: null,
            postMessage(msg) {
              if (terminated) return
              if (typeof msg !== "object" || msg instanceof ArrayBuffer || msg.kind !== "batch") {
                return
              }
              const decoded = decodeLuaScriptInput(msg.buffer)
              if (decoded.kind === "tickBatch") {
                // Simulate hung script on the very first tick queued during cold boot.
                return
              }
              if (!bootReady) {
                bootReady = new Promise<void>((resolve) => {
                  const t = setTimeout(resolve, 110)
                  timers.push(t)
                })
              }
              void bootReady.then(() => {
                if (terminated) return
                w.onmessage?.({
                  data: { kind: "batch", requestId: msg.requestId, buffer: emptyReply() },
                } as MessageEvent<LuaWorkerOutboundMessage>)
              })
            },
            terminate() {
              terminated = true
            },
          }
          return w
        },
        onError: (e) => errors.push({ errorKind: e.errorKind, message: e.message }),
      })

      try {
        host.loadScripts([
          { id: "hang_first_tick", name: "hang_first_tick", enabled: true, code: "function on_tick() end" },
        ])
        assert.equal(host.triggerTickNow(), true)
        await waitForCondition(
          () => host.stats.watchdogRestarts >= 1,
          8_000,
          "hardTimeoutMs watchdog on first tick queued during cold boot",
        )
        assert.ok(
          errors.some((e) => e.errorKind === "timeout" && e.message.includes("(60ms)")),
          `queued first tick must promote to hardTimeoutMs (60ms), got: ${JSON.stringify(errors)}`,
        )
      } finally {
        host.dispose()
        for (const t of timers) clearTimeout(t)
      }
    }

    // 3) Queued loadScripts that hangs AFTER configureSandbox finishes cold boot must also promote to hardTimeoutMs (60ms).
    {
      const timers: Array<ReturnType<typeof setTimeout>> = []
      const errors: Array<{ errorKind: string; message: string }> = []
      const host = new LuaScriptWorkerHost({
        hardTimeoutMs: 60,
        bootTimeoutMs: 5_000,
        createWorker: () => {
          let terminated = false
          const w: LuaScriptWorkerLike = {
            onmessage: null,
            onerror: null,
            postMessage(msg) {
              if (terminated) return
              if (typeof msg !== "object" || msg instanceof ArrayBuffer || msg.kind !== "batch") {
                return
              }
              const decoded = decodeLuaScriptInput(msg.buffer)
              if (decoded.kind === "configureSandbox") {
                const t = setTimeout(() => {
                  if (terminated) return
                  w.onmessage?.({
                    data: { kind: "batch", requestId: msg.requestId, buffer: emptyReply() },
                  } as MessageEvent<LuaWorkerOutboundMessage>)
                }, 110)
                timers.push(t)
              }
              // Drop loadScripts to simulate a hang after worker boot succeeded.
            },
            terminate() {
              terminated = true
            },
          }
          return w
        },
        onError: (e) => errors.push({ errorKind: e.errorKind, message: e.message }),
      })

      try {
        host.loadScripts([
          { id: "hang_init", name: "hang_init", enabled: true, code: "function on_init() end" },
        ])
        await waitForCondition(
          () => host.stats.watchdogRestarts >= 1,
          8_000,
          "hardTimeoutMs watchdog on loadScripts hang after configureSandbox boot",
        )
        assert.ok(
          errors.some((e) => e.errorKind === "timeout" && e.message.includes("(60ms)")),
          `queued loadScripts hang must promote to hardTimeoutMs (60ms), got: ${JSON.stringify(errors)}`,
        )
      } finally {
        host.dispose()
        for (const t of timers) clearTimeout(t)
      }
    }
  })

  it("merges __dtcdRuntimeStub overlays onto DTCD layers, preserves intentionally empty boards, and rejects corrupt stub DTCD", () => {
    const buildStubDtpj = (
      boardSpecs: Array<{
        id: string
        name: string
        snapshot: Uint8Array
        runtime: unknown
      }>,
    ): ArrayBuffer => {
      const builder = new Builder(2048)
      const boardOffsets = boardSpecs.map((b) => {
        const idOff = builder.createString(b.id)
        const nameOff = builder.createString(b.name)
        const snapOff = PublishedBoard.createCanvasSnapshotVector(builder, b.snapshot)
        return PublishedBoard.createPublishedBoard(builder, idOff, nameOff, snapOff, 0)
      })
      const runtimeOffsets = boardSpecs.map((b) => encodeRuntimeValue(builder, b.runtime, 0))
      const nameOff = builder.createString("Stub测试项目")
      const boardsVec = PublishedProject.createBoardsVector(builder, boardOffsets)
      const runtimeVec = PublishedProject.createRuntimeVector(builder, runtimeOffsets)
      PublishedProject.startPublishedProject(builder)
      PublishedProject.addName(builder, nameOff)
      PublishedProject.addBoards(builder, boardsVec)
      PublishedProject.addRuntime(builder, runtimeVec)
      PublishedProject.finishPublishedProjectBuffer(
        builder,
        PublishedProject.endPublishedProject(builder),
      )
      const out = builder.asUint8Array()
      return new Uint8Array(out).buffer
    }

    const board0Snap = serializeCanvasDocument({
      mode: "editor",
      activeRole: "board",
      activeBoard: {
        id: "b0",
        name: "主看板",
        scene: {
          view: "board",
          cuboids: [
            {
              id: "layer-box",
              name: "示例方块",
              center: [0, 0, 0],
              size: [100, 1, 100],
              color: [0.2, 0.4, 0.8],
            },
          ],
        },
      },
      foreboard: null,
      backboard: null,
      showGrid: false,
      showRulers: false,
      zoom: "fit",
    }).snapshot

    const board1Snap = serializeCanvasDocument({
      mode: "editor",
      activeRole: "board",
      activeBoard: {
        id: "b1",
        name: "独立3D",
        scene: {
          view: "scene",
          cuboids: [],
          nodes: [
            {
              id: "tower-1",
              name: "塔楼",
              kind: "primitive",
              position: [1, 2, 3],
              rotationDeg: [0, 0, 0],
              scale: [1, 1, 1],
              visible: true,
              opacity: 1,
            },
          ],
        },
      },
      foreboard: null,
      backboard: null,
      showGrid: false,
      showRulers: false,
      zoom: "fit",
    }).snapshot

    // 1) Stubbed multi-board project: DTCD layers & view:"scene" survive (even when stub view is "3d"),
    //    behaviorFiles merge into projectSettings, and __dtcdRuntimeStub marker is stripped.
    const stubBytes = buildStubDtpj([
      {
        id: "b0",
        name: "主看板",
        snapshot: board0Snap,
        runtime: {
          view: "board",
          cuboids: [],
          __dtcdRuntimeStub: true,
          layerInteractions: {
            "layer-box": [
              {
                id: "rule-nav",
                name: "切换看板",
                enabled: true,
                trigger: "click",
                action: "navigate-board",
                actionPayload: "b1",
                delayMs: 0,
              },
            ],
          },
          projectSettings: {
            behaviorFiles: [
              { relativePath: "code/keep.lua", content: "-- @lang: lua54\n", updatedAtMs: 42 },
            ],
          },
        },
      },
      {
        id: "b1",
        name: "独立3D",
        snapshot: board1Snap,
        runtime: {
          view: "3d",
          cuboids: [],
          __dtcdRuntimeStub: true,
        },
      },
    ])
    const decoded = decodePublishedProject(stubBytes)
    assert.equal(decoded.boards?.length, 2)
    assert.equal(decoded.boards?.[0]?.scene.cuboids?.length, 1)
    assert.equal(decoded.boards?.[0]?.scene.cuboids[0]?.id, "layer-box")
    assert.deepEqual(
      (decoded.boards?.[0]?.scene.cuboids[0] as { interactions?: Array<{ id?: string; actionPayload?: string }> })
        ?.interactions?.map((r) => [r.id, r.actionPayload]),
      [["rule-nav", "b1"]],
    )
    assert.equal(
      "layerInteractions" in (decoded.boards![0]!.scene as unknown as Record<string, unknown>),
      false,
    )
    assert.equal(
      "__dtcdRuntimeStub" in (decoded.boards![0]!.scene as unknown as Record<string, unknown>),
      false,
    )
    assert.equal(decoded.boards?.[1]?.scene.view, "scene")
    assert.ok(decoded.boards?.[1]?.scene.nodes?.some((n) => n.id === "tower-1"))
    assert.equal(
      "__dtcdRuntimeStub" in (decoded.boards![1]!.scene as unknown as Record<string, unknown>),
      false,
    )
    const files = (decoded.projectSettings as { behaviorFiles?: Array<{ relativePath: string }> } | undefined)
      ?.behaviorFiles
    assert.deepEqual(files?.map((f) => f.relativePath), ["code/keep.lua"])

    // 2) Non-stub intentionally empty saved board stays empty (does NOT resurrect DTCD layers).
    const intentionallyEmptyBytes = buildStubDtpj([
      {
        id: "b0",
        name: "空看板",
        snapshot: board0Snap,
        runtime: { view: "board", cuboids: [] },
      },
    ])
    const decodedEmpty = decodePublishedProject(intentionallyEmptyBytes)
    assert.deepEqual(decodedEmpty.boards?.[0]?.scene.cuboids, [])

    // 3) Stub with corrupt DTCD snapshot must throw instead of silently returning an empty stub.
    const corruptStubBytes = buildStubDtpj([
      {
        id: "b0",
        name: "损坏",
        snapshot: new Uint8Array([0, 1, 2, 3]),
        runtime: { view: "board", cuboids: [], __dtcdRuntimeStub: true },
      },
    ])
    assert.throws(() => decodePublishedProject(corruptStubBytes), /DTCD/)

    // 4) Re-compiling a decoded stub project produces a clean non-stub DTPJ without losing layers.
    const recompiled = compilePublishedProjectBytes({
      id: "11111111-1111-4111-8111-111111111111",
      name: decoded.name,
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: decoded.boards![0]!.scene,
      boards: decoded.boards!,
      projectSettings: decoded.projectSettings,
      draftRevision: "rev-1",
      publishedHash: null,
      publishedSlug: null,
      createdAt: "",
      updatedAt: "",
    })
    const reDecoded = decodePublishedProject(new Uint8Array(recompiled).buffer)
    assert.equal(reDecoded.boards?.[0]?.scene.cuboids?.length, 1)
    assert.deepEqual(
      (reDecoded.boards?.[0]?.scene.cuboids[0] as { interactions?: Array<{ id?: string }> })
        ?.interactions?.map((r) => r.id),
      ["rule-nav"],
    )
    assert.equal(
      "__dtcdRuntimeStub" in (reDecoded.boards![0]!.scene as unknown as Record<string, unknown>),
      false,
    )
  })

  it("defers Lua worker until onStatus(ready), buffers pre-ready telemetry, replays overlays across host.update, and switches boards cleanly", async () => {
    // 1) Pure Preview host readiness helper.
    assert.equal(resolvePreviewLuaHostReady(null), false)
    assert.equal(resolvePreviewLuaHostReady(null, true), false)
    const pendingHost = { getBackend: () => undefined } as unknown as TwinCanvasHost
    const readyHost = { getBackend: () => "webgpu" as const } as unknown as TwinCanvasHost
    assert.equal(resolvePreviewLuaHostReady(pendingHost), false)
    assert.equal(resolvePreviewLuaHostReady(pendingHost, true), true)
    assert.equal(resolvePreviewLuaHostReady(readyHost), true)
    assert.equal(resolvePreviewLuaHostReady(readyHost, false), false)

    // 2) LuaScriptWorkerHost: loadScripts clears stale stagedEvents; handleWorkerMessage applies
    //    patchNodes BEFORE onEmitEvent; reapplyPatchedNodes replays untouched nodes and drops stale ones.
    {
      const createdEngines: LuaScriptSandboxEngine[] = []
      let baseNodePos: [number, number, number] = [0, 0, 0]
      const appliedOrder: string[] = []
      const replayedBatches: LuaScriptCommand[][] = []
      const emittedEvents: string[] = []
      const receivedEvents: string[] = []

      const wHost = new LuaScriptWorkerHost({
        fixedHz: 10,
        hardTimeoutMs: 500,
        bootTimeoutMs: 5_000,
        createWorker: () => {
          let terminated = false
          const engP = LuaScriptSandboxEngine.create().then((e) => {
            if (terminated) {
              e.close()
              return null
            }
            createdEngines.push(e)
            return e
          })
          const w: LuaScriptWorkerLike = {
            onmessage: null,
            onerror: null,
            postMessage(msg) {
              if (terminated || typeof msg !== "object" || msg instanceof ArrayBuffer || msg.kind !== "batch") {
                return
              }
              void engP.then((e) => {
                if (!e || terminated) return
                const outBuf = e.handleBinaryInput(msg.buffer)
                w.onmessage?.({
                  data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
                } as MessageEvent<LuaWorkerOutboundMessage>)
              })
            },
            terminate() {
              terminated = true
            },
          }
          return w
        },
        getNodeSnapshots: () => [
          { nodeId: "n_keep", position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1], visible: true, opacity: 1 },
          { nodeId: "n_changed", position: baseNodePos, rotationDeg: [0, 0, 0], scale: [1, 1, 1], visible: true, opacity: 1 },
        ],
        getCanvasHost: () => ({
          applyLuaCommandBatch(bytes) {
            const cmds = decodeLuaScriptCommands(bytes)
            appliedOrder.push("apply")
            replayedBatches.push(cmds)
            return cmds.filter((c) => c.kind === "patchNodes").length
          },
        }),
        onEmitEvent: (ev) => {
          appliedOrder.push(`event:${ev.eventName}`)
          emittedEvents.push(ev.eventName)
        },
        onLog: (l) => receivedEvents.push(l.message),
      })

      try {
        // Stage an event before loading new board scripts -> loadScripts must drop stale stagedEvents.
        wHost.pushBatchedEvent({ eventName: "stale_evt", payloadJson: "{}" })
        wHost.loadScripts([
          {
            id: "s1",
            name: "s1",
            enabled: true,
            code: `
              function on_init()
                twin.set_visible("n_keep", false, "slot-a")
                twin.set_visible("n_changed", false, "slot-a")
                twin.emit_event("init_done", {})
              end
              function on_event(ev)
                twin.log("got:" .. tostring(ev.name), "info")
              end
            `,
          },
        ])
        await waitForCondition(() => emittedEvents.includes("init_done"), 8_000, "init_done event")
        assert.equal(appliedOrder[0], "apply", "patchNodes must be applied before onEmitEvent fires")
        assert.equal(appliedOrder[1], "event:init_done")

        assert.equal(wHost.triggerTickNow(), true)
        await waitForCondition(() => wHost.stats.ticksCompleted >= 1, 8_000, "tick after reload")
        assert.deepEqual(receivedEvents, [], "stale stagedEvents must not leak past loadScripts")

        // Mutate n_changed's base scene position; reapplyPatchedNodes must replay ONLY n_keep.
        replayedBatches.length = 0
        baseNodePos = [9, 0, 0]
        const reapplied = wHost.reapplyPatchedNodes()
        assert.equal(reapplied, 1)
        const patchCmds = replayedBatches
          .flat()
          .filter((c): c is Extract<LuaScriptCommand, { kind: "patchNodes" }> => c.kind === "patchNodes")
        assert.equal(patchCmds.length, 1)
        assert.equal(patchCmds[0]!.slotId, "slot-a")
        assert.deepEqual(patchCmds[0]!.patches.map((p) => p.nodeId), ["n_keep"])
        assert.equal(patchCmds[0]!.patches[0]!.visible, false)
      } finally {
        wHost.dispose()
        await new Promise((r) => setTimeout(r, 10))
        for (const e of createdEngines) e.close()
      }
    }

    // 3) End-to-end mountPublishedProject with delayed async TwinCanvasHost init.
    const prevWindow = (globalThis as { window?: unknown }).window
    const prevDocument = (globalThis as { document?: unknown }).document
    const prevWorker = (globalThis as { Worker?: unknown }).Worker
    const prevCustomEvent = (globalThis as { CustomEvent?: unknown }).CustomEvent
    const hostProto = TwinCanvasHost.prototype as unknown as {
      init: (initialInput: unknown, publishedWire?: unknown) => Promise<void>
    }
    const origInit = hostProto.init

    const listeners = new Map<string, Set<(ev: Event) => void>>()
    const dispatchedAlarms: Array<{ code: string; message: string }> = []
    const dispatchedEvents: Array<{ eventName: string }> = []
    const opLog: string[] = []
    // Pre-create Wasmoon engines in clean Node context (no fake `window`/`document`, mirroring a real Web Worker).
    const prebuiltEngines = [
      await LuaScriptSandboxEngine.create(),
      await LuaScriptSandboxEngine.create(),
    ]
    let nextEngineIdx = 0
    let workerSpawns = 0
    let workerTerminates = 0
    const readyGate = {
      triggered: false,
      resolve: () => {},
    }

    class FakeCustomEvent {
      readonly type: string
      readonly detail: unknown
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type
        this.detail = init?.detail
      }
    }

    class FakeWorker {
      onmessage: ((event: MessageEvent<LuaWorkerOutboundMessage>) => void) | null = null
      onerror: ((event: { message?: string }) => void) | null = null
      private terminated = false
      private readonly engine: LuaScriptSandboxEngine
      constructor() {
        workerSpawns += 1
        const eng = prebuiltEngines[nextEngineIdx]
        if (!eng) throw new Error(`Unexpected extra Worker spawn #${workerSpawns}`)
        nextEngineIdx += 1
        this.engine = eng
      }
      postMessage(msg: LuaWorkerInboundMessage) {
        if (this.terminated || typeof msg !== "object" || msg instanceof ArrayBuffer || msg.kind !== "batch") {
          return
        }
        queueMicrotask(() => {
          if (this.terminated) return
          const outBuf = this.engine.handleBinaryInput(msg.buffer)
          this.onmessage?.({
            data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
          } as MessageEvent<LuaWorkerOutboundMessage>)
        })
      }
      terminate() {
        if (!this.terminated) {
          this.terminated = true
          workerTerminates += 1
        }
      }
    }

    const fakeWindow = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = listeners.get(type)
        if (!set) {
          set = new Set()
          listeners.set(type, set)
        }
        set.add(fn)
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        listeners.get(type)?.delete(fn)
      },
      dispatchEvent(ev: { type: string; detail?: unknown }) {
        if (ev.type === "dt:lua-alarm" && ev.detail) {
          dispatchedAlarms.push(ev.detail as { code: string; message: string })
        }
        if (ev.type === "dt:dev-event" && ev.detail) {
          dispatchedEvents.push(ev.detail as { eventName: string })
        }
        for (const fn of Array.from(listeners.get(ev.type) ?? [])) {
          fn(ev as unknown as Event)
        }
        return true
      },
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      location: { origin: "http://localhost:3000", search: "" },
    }
    ;(globalThis as { window?: unknown }).window = fakeWindow
    ;(globalThis as { document?: unknown }).document = {
      createElement: () => ({
        style: {},
        dataset: {},
        classList: { add() {}, remove() {}, toggle() {} },
        setAttribute() {},
        getAttribute: () => null,
        addEventListener() {},
        removeEventListener() {},
        append() {},
        appendChild() {},
        replaceChildren() {},
        remove() {},
        requestFullscreen: async () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
        clientWidth: 800,
        clientHeight: 600,
      }),
      documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
      addEventListener() {},
      removeEventListener() {},
    }
    ;(globalThis as { Worker?: unknown }).Worker = FakeWorker
    ;(globalThis as { CustomEvent?: unknown }).CustomEvent = FakeCustomEvent

    hostProto.init = function (this: TwinCanvasHost, initialInput: unknown) {
      return new Promise<void>((resolve) => {
        readyGate.triggered = true
        readyGate.resolve = () => {
          const mutable = this as unknown as {
            instance?: unknown
            backend?: string
            pendingInput?: unknown
            redraw?: (input: unknown) => void
            onStatus?: (s: { ready: boolean; backend?: string }) => void
          }
          mutable.instance = {
            update_document() {
              opLog.push("update_document")
            },
            apply_lua_command_batch(bytes: Uint8Array) {
              const cmds = decodeLuaScriptCommands(bytes)
              const patches = cmds
                .filter((c): c is Extract<LuaScriptCommand, { kind: "patchNodes" }> => c.kind === "patchNodes")
                .flatMap((c) => c.patches.map((p) => `${p.nodeId}:${p.visible}`))
              if (patches.length > 0) opLog.push(`patch:${patches.join(",")}`)
              return patches.length
            },
            update_control() {},
            register_image() {},
            update_media_runtime() {},
            pointer_down() {},
            pointer_up() {},
            trigger_board_transition() {},
            free() {},
          }
          mutable.backend = "webgl2"
          mutable.redraw?.(mutable.pendingInput ?? initialInput)
          mutable.onStatus?.({ ready: true, backend: "webgl2" })
          resolve()
        }
      })
    }

    const canvasStub = {
      style: {},
      dataset: {} as Record<string, string>,
      parentElement: null,
      clientWidth: 800,
      clientHeight: 600,
      width: 800,
      height: 600,
      after() {},
      before() {},
      replaceWith() {},
      insertAdjacentElement() {},
      contains: () => false,
      setAttribute() {},
      getAttribute: () => null,
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    } as unknown as HTMLCanvasElement

    let player: ReturnType<typeof mountPublishedProject> | null = null
    try {
      player = mountPublishedProject(canvasStub, {
      id: "proj-pub-lua",
      name: "Publish Lua Readiness",
      boards: [
        {
          id: "board-lua",
          name: "Lua看板",
          scene: {
            view: "scene",
            cuboids: [],
            nodes: [
              {
                id: "tower_a",
                name: "塔楼A",
                kind: "primitive",
                position: [0, 0, 0],
                rotationDeg: [0, 0, 0],
                scale: [1, 1, 1],
                visible: true,
                opacity: 1,
              },
            ],
            extensions: [
              {
                id: "ext-1",
                name: "oninit-and-tel",
                enabled: true,
                targetNodeId: "tower_a",
                code: `-- @lang: lua54
function on_init(ctx)
  twin.set_visible(ctx.target_node_id, false)
  twin.emit_event("pub_lua_init", {})
end
function on_tick(snapshot, ctx)
  local t = snapshot.telemetry[ctx.target_node_id]["temperature"]
  if type(t) == "number" and t >= 90 and not twin.state.fired then
    twin.state.fired = true
    twin.raise_alarm("PRE_READY_ALARM", "t=" .. tostring(t), "critical", ctx.target_node_id)
  end
end`,
              },
            ],
          },
        },
        {
          id: "board-plain",
          name: "无脚本看板",
          scene: { view: "board", cuboids: [] },
        },
      ],
    })

      // Before onStatus({ ready: true }): Worker MUST NOT be spawned yet.
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(workerSpawns, 0, "Worker must not spawn before TwinCanvasHost reports ready")
      assert.equal(dispatchedEvents.length, 0)

      // Dispatch dt:lua-telemetry BEFORE ready (must coalesce 40 -> 97 and deliver once ready).
      fakeWindow.dispatchEvent(
        new FakeCustomEvent("dt:lua-telemetry", {
          detail: [{ nodeId: "tower_a", metric: "temperature", value: 40 }],
        }),
      )
      fakeWindow.dispatchEvent(
        new FakeCustomEvent("dt:lua-telemetry", {
          detail: [{ nodeId: "tower_a", metric: "temperature", value: 97 }],
        }),
      )

      assert.equal(readyGate.triggered, true, "expected TwinCanvasHost.init to be called")
      readyGate.resolve()

      await waitForCondition(
        () => dispatchedEvents.some((e) => e.eventName === "pub_lua_init"),
        8_000,
        "pub_lua_init after ready",
      )
      assert.equal(workerSpawns, 1)
      assert.ok(
        opLog.includes("patch:tower_a:false"),
        `on_init patch must be applied after ready, got opLog=${JSON.stringify(opLog)}`,
      )

      await waitForCondition(
        () => dispatchedAlarms.some((a) => a.code === "PRE_READY_ALARM"),
        8_000,
        "buffered pre-ready telemetry alarm",
      )
      assert.ok(dispatchedAlarms[0]!.message.includes("97"))

      // Trigger recomputeAndSync() via dt:update-param -> update_document followed synchronously by replay patch.
      const beforeIdx = opLog.length
      fakeWindow.dispatchEvent(
        new FakeCustomEvent("dt:update-param", { detail: { key: "region", value: "east" } }),
      )
      const tail = opLog.slice(beforeIdx)
      const updIdx = tail.indexOf("update_document")
      const replayIdx = tail.indexOf("patch:tower_a:false", updIdx + 1)
      assert.ok(updIdx >= 0 && replayIdx > updIdx, `expected replay patch after update_document, got ${JSON.stringify(tail)}`)

      // Switch to board-plain (no Lua) -> terminates worker; switch back -> respawns and re-runs on_init.
      player.selectBoard("board-plain")
      assert.equal(workerTerminates, 1)
      const prevInitCount = dispatchedEvents.filter((e) => e.eventName === "pub_lua_init").length
      player.selectBoard("board-lua")
      await waitForCondition(
        () => dispatchedEvents.filter((e) => e.eventName === "pub_lua_init").length > prevInitCount,
        8_000,
        "pub_lua_init after switching back to Lua board",
      )
      assert.equal(workerSpawns, 2)
    } finally {
      player?.dispose()
      hostProto.init = origInit
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
      if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document
      else (globalThis as { document?: unknown }).document = prevDocument
      if (prevWorker === undefined) delete (globalThis as { Worker?: unknown }).Worker
      else (globalThis as { Worker?: unknown }).Worker = prevWorker
      if (prevCustomEvent === undefined) delete (globalThis as { CustomEvent?: unknown }).CustomEvent
      else (globalThis as { CustomEvent?: unknown }).CustomEvent = prevCustomEvent
      await new Promise((r) => setTimeout(r, 10))
      for (const e of prebuiltEngines) e.close()
    }
    assert.equal(workerTerminates, 2, "dispose must terminate active Lua worker")
    assert.equal(listeners.get("dt:lua-telemetry")?.size ?? 0, 0, "dispose must remove dt:lua-telemetry listener")
  })

  it("executes extended highlight/emissive, animation control, and 3D badge text commands in Wasmoon and round-trips DTLB binary wire", async () => {
    const engine = await LuaScriptSandboxEngine.create()
    try {
      engine.handleInput({
        kind: "loadScripts",
        scripts: [
          {
            id: "ext-cmds",
            name: "扩展指令",
            targetNodeId: "pump_01",
            enabled: true,
            code: `
              function on_tick(snapshot)
                twin.set_highlight("pump_01", "#ff2d2d", 3.0, 2.0)
                twin.set_emissive("valve_02", "#22c55e", 1.25, "slot-a")
                twin.clear_highlight("pump_02")
                twin.play_animation("turbine_01", "Spin", { speed = 2.0, loop = true })
                twin.pause_animation("turbine_02")
                twin.stop_animation("turbine_03")
                twin.seek_animation("turbine_04", 36, "Inspect")
                twin.set_badge_text("sensor_01", "温度 92.5°C", {
                  item_key = "m1",
                  color = "#ff4d4f",
                  font_size = 16,
                })
                twin.set_label_text("sensor_02", "正常", "#38bdf8")
              end
            `,
          },
        ],
      })

      const cmds = engine.handleInput({
        kind: "tickBatch",
        batch: {
          tickSeq: 1,
          dtSec: 0.2,
          elapsedSec: 0.2,
          nodes: [],
          telemetry: [],
          events: [],
        },
      })

      const encoded = encodeLuaScriptCommands(cmds)
      const decoded = decodeLuaScriptCommands(encoded)
      assert.deepEqual(decoded, cmds)

      assert.ok(
        decoded.some(
          (c) =>
            c.kind === "setNodeHighlight" &&
            c.nodeId === "pump_01" &&
            c.color === "#ff2d2d" &&
            c.intensity === 3 &&
            c.pulseHz === 2,
        ),
      )
      assert.ok(
        decoded.some(
          (c) =>
            c.kind === "setNodeHighlight" &&
            c.slotId === "slot-a" &&
            c.nodeId === "valve_02" &&
            c.color === "#22c55e" &&
            c.intensity === 1.25 &&
            c.pulseHz === 0,
        ),
      )
      assert.ok(
        decoded.some(
          (c) =>
            c.kind === "setNodeHighlight" &&
            c.nodeId === "pump_02" &&
            c.color === undefined &&
            c.intensity === 0,
        ),
      )
      assert.ok(
        decoded.some(
          (c) =>
            c.kind === "controlAnimation" &&
            c.nodeId === "turbine_01" &&
            c.action === "play" &&
            c.clipName === "Spin" &&
            c.speed === 2 &&
            c.loopAnim === true,
        ),
      )
      assert.ok(
        decoded.some(
          (c) => c.kind === "controlAnimation" && c.nodeId === "turbine_02" && c.action === "pause",
        ),
      )
      assert.ok(
        decoded.some(
          (c) =>
            c.kind === "controlAnimation" &&
            c.nodeId === "turbine_03" &&
            c.action === "stop" &&
            c.frame === 0,
        ),
      )
      assert.ok(
        decoded.some(
          (c) =>
            c.kind === "controlAnimation" &&
            c.nodeId === "turbine_04" &&
            c.action === "seek" &&
            c.clipName === "Inspect" &&
            c.frame === 36,
        ),
      )
      assert.ok(
        decoded.some(
          (c) =>
            c.kind === "setNodeBadgeText" &&
            c.nodeId === "sensor_01" &&
            c.itemKey === "m1" &&
            c.text === "温度 92.5°C" &&
            c.textColor === "#ff4d4f" &&
            c.fontSize === 16,
        ),
      )
      assert.ok(
        decoded.some(
          (c) =>
            c.kind === "setNodeBadgeText" &&
            c.nodeId === "sensor_02" &&
            c.itemKey === undefined &&
            c.text === "正常" &&
            c.textColor === "#38bdf8" &&
            c.fontSize === undefined,
        ),
      )

      // Verify typed LuaCanvasHostAdapter fallback handles all 3 extended command families.
      const calls: string[] = []
      const fallbackHost: LuaCanvasHostAdapter = {
        setNodeHighlight(_slot, nodeId, color, intensity, pulseHz) {
          calls.push(`hl:${nodeId}:${color ?? "clear"}:${intensity}:${pulseHz}`)
          return true
        },
        controlNodeAnimation(_slot, nodeId, opts) {
          calls.push(`anim:${nodeId}:${opts.action}:${opts.clipName ?? ""}`)
          return true
        },
        setNodeBadgeText(_slot, nodeId, text, opts) {
          calls.push(`badge:${nodeId}:${text}:${opts?.itemKey ?? ""}`)
          return true
        },
      }
      const applied = applyLuaCommandsToCanvasHost(fallbackHost, decoded)
      assert.equal(applied, 9)
      assert.ok(calls.includes("hl:pump_01:#ff2d2d:3:2"))
      assert.ok(calls.includes("hl:pump_02:clear:0:0"))
      assert.ok(calls.includes("anim:turbine_01:play:Spin"))
      assert.ok(calls.includes("badge:sensor_01:温度 92.5°C:m1"))
    } finally {
      engine.close()
    }
  })

  it("extracts and deduplicates boundRowsByNode telemetry for Preview/Publish parity", () => {
    const bound = new Map<string, Array<Record<string, unknown>>>([
      ["pump_01", [{ temperature: 86.5, status: "warn" }]],
      ["__scene_meta__", [{ ignored: 1 }]],
      ["valve_02", [{ nodeId: "explicit_valve", pressure: 4.2 }]],
    ])

    const all = extractLuaTelemetryFromBoundRows(bound, 1234)
    assert.ok(all.some((s) => s.nodeId === "pump_01" && s.metric === "temperature" && s.value === 86.5))
    assert.ok(all.some((s) => s.nodeId === "pump_01" && s.metric === "status" && s.text === "warn"))
    assert.ok(all.some((s) => s.nodeId === "explicit_valve" && s.metric === "pressure" && s.value === 4.2))
    assert.ok(!all.some((s) => s.nodeId === "__scene_meta__"))

    // Change-tracking helper emits on first pass, skips identical subsequent renders, and re-emits on update.
    const sigs = new Map<string, string>()
    const first = collectChangedBoundRowsLuaTelemetry(bound, sigs, 2000)
    assert.equal(first.length, 3)

    const unchanged = collectChangedBoundRowsLuaTelemetry(
      new Map<string, Array<Record<string, unknown>>>([
        ["pump_01", [{ temperature: 86.5, status: "warn" }]],
        ["valve_02", [{ nodeId: "explicit_valve", pressure: 4.2 }]],
      ]),
      sigs,
      2100,
    )
    assert.equal(unchanged.length, 0, "unchanged boundRowsByNode must not re-push stale telemetry")

    const updated = collectChangedBoundRowsLuaTelemetry(
      new Map<string, Array<Record<string, unknown>>>([
        ["pump_01", [{ temperature: 94.0, status: "critical" }]],
        ["valve_02", [{ nodeId: "explicit_valve", pressure: 4.2 }]],
      ]),
      sigs,
      2200,
    )
    assert.equal(updated.length, 2)
    assert.ok(updated.some((s) => s.nodeId === "pump_01" && s.metric === "temperature" && s.value === 94.0))
    assert.ok(updated.some((s) => s.nodeId === "pump_01" && s.metric === "status" && s.text === "critical"))
  })

  it("provides CodeMirror 6 Lua 5.4 diagnostic line mapping and twin.* / node ID autocompletion", async () => {
    const sampleCode = `local a = 1\nlocal b: number = 2\nreturn a + b`
    const diag = parseLua54Diagnostic(
      sampleCode,
      `[string "@validate"]:2: syntax error near ':'`,
    )
    assert.equal(diag.line, 2)
    assert.equal(sampleCode.slice(diag.from, diag.to), "local b: number = 2")

    // Verify REAL Wasmoon Lua 5.4 compiler diagnostic format ("validate:2: ...") maps accurately!
    const engine = await LuaScriptSandboxEngine.create()
    try {
      const realErr = engine.validateSyntax(sampleCode)
      assert.ok(realErr && realErr.includes("validate:2:"), `unexpected real Wasmoon error: ${String(realErr)}`)
      const realDiag = parseLua54Diagnostic(sampleCode, realErr!)
      assert.equal(realDiag.line, 2)
      assert.equal(sampleCode.slice(realDiag.from, realDiag.to), "local b: number = 2")
    } finally {
      engine.close()
    }

    // Verify all extended APIs exist in LUA54_TWIN_COMPLETIONS.
    const labels = new Set(LUA54_TWIN_COMPLETIONS.map((c) => c.label))
    for (const expected of [
      "set_highlight",
      "set_emissive",
      "clear_highlight",
      "play_animation",
      "pause_animation",
      "stop_animation",
      "seek_animation",
      "control_animation",
      "set_badge_text",
      "set_label_text",
      "patch_node",
      "raise_alarm",
    ]) {
      assert.ok(labels.has(expected), `missing twin.${expected} completion`)
    }

    const source = createLua54CompletionSource(() => ["pump_01", "turbine_01"])

    // Member completion after `twin.set_`
    const state1 = EditorState.create({ doc: "twin.set_" })
    const res1 = source(new CompletionContext(state1, state1.doc.length, true))
    assert.ok(res1 && res1.options.some((o) => o.label === "set_highlight"))
    assert.ok(res1 && res1.options.some((o) => o.label === "set_badge_text"))

    // Scene node ID completion inside `twin.set_highlight("p`
    const state2 = EditorState.create({ doc: `twin.set_highlight("p` })
    const res2 = source(new CompletionContext(state2, state2.doc.length, true))
    assert.ok(res2 && res2.options.some((o) => o.label === "pump_01"))
    assert.ok(res2 && res2.options.some((o) => o.label === "turbine_01"))

    // Snapshot member completion after `snapshot.`
    const state3 = EditorState.create({ doc: "snapshot." })
    const res3 = source(new CompletionContext(state3, state3.doc.length, true))
    assert.ok(res3 && res3.options.some((o) => o.label === "telemetry"))
    assert.ok(res3 && res3.options.some((o) => o.label === "nodes"))
  })

  it("ignores NaN/invalid animation actions in Wasmoon and replays extended overlays via reapplyPatchedNodes", async () => {
    const createdEngines: LuaScriptSandboxEngine[] = []
    const replayedBatches: LuaScriptCommand[][] = []
    const wHost = new LuaScriptWorkerHost({
      fixedHz: 10,
      createWorker: () => {
        let terminated = false
        const engP = LuaScriptSandboxEngine.create().then((e) => {
          if (terminated) {
            e.close()
            return null
          }
          createdEngines.push(e)
          return e
        })
        const w: LuaScriptWorkerLike = {
          onmessage: null,
          onerror: null,
          postMessage(msg) {
            if (terminated || typeof msg !== "object" || msg instanceof ArrayBuffer || msg.kind !== "batch") {
              return
            }
            void engP.then((e) => {
              if (!e || terminated) return
              const outBuf = e.handleBinaryInput(msg.buffer)
              w.onmessage?.({
                data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
              } as MessageEvent<LuaWorkerOutboundMessage>)
            })
          },
          terminate() {
            terminated = true
          },
        }
        return w
      },
      getCanvasHost: () => ({
        applyLuaCommandBatch(bytes) {
          const decoded = decodeLuaScriptCommands(bytes)
          replayedBatches.push(decoded)
          return decoded.length
        },
      }),
    })
    try {
      wHost.loadScripts([
        {
          id: "ext_overlay",
          name: "扩展覆盖回放",
          enabled: true,
          code: `
            function on_init()
              twin.control_animation("bad_nan", { action = 0/0 })
              twin.control_animation("bad_inf", { action = math.huge })
              twin.control_animation("bad_tbl", { action = {} })
              twin.set_highlight("pump_01", "#ff2d2d", 2.5, 1.5)
              twin.play_animation("turbine_01", "Spin", { speed = 2.0, loop = true })
              twin.set_badge_text("badge_01", "95.0°C", { item_key = "m1", color = "#ff4d4f", font_size = 16 })
            end
          `,
        },
      ])
      await waitForCondition(
        () =>
          replayedBatches
            .flat()
            .some((c) => c.kind === "setNodeBadgeText" && c.nodeId === "badge_01"),
        8_000,
        "initial extended commands applied",
      )
      assert.equal(wHost.stats.errorsReceived, 0, "NaN/invalid actions must not trigger script errors")
      const initAnims = replayedBatches.flat().filter((c) => c.kind === "controlAnimation")
      assert.equal(initAnims.length, 1)
      assert.equal(initAnims[0]!.nodeId, "turbine_01")

      // Simulate an external host.update(...) followed by reapplyPatchedNodes().
      replayedBatches.length = 0
      const reapplied = wHost.reapplyPatchedNodes()
      assert.equal(reapplied, 3)
      const replayed = replayedBatches.flat()
      assert.ok(replayed.some((c) => c.kind === "setNodeHighlight" && c.nodeId === "pump_01" && c.color === "#ff2d2d"))
      assert.ok(replayed.some((c) => c.kind === "controlAnimation" && c.nodeId === "turbine_01" && c.action === "play"))
      assert.ok(replayed.some((c) => c.kind === "setNodeBadgeText" && c.nodeId === "badge_01" && c.text === "95.0°C"))

      // Clearing highlight deletes highlight overlay; subsequent pause & text-only badge merge prior options.
      wHost.loadScripts([
        {
          id: "ext_overlay_merge",
          name: "扩展覆盖合并",
          enabled: true,
          code: `
            function on_init()
              twin.set_highlight("pump_01", "#ff2d2d", 2.5, 1.5)
              twin.clear_highlight("pump_01")
              twin.play_animation("turbine_01", "Spin", { speed = 2.0, loop = true })
              twin.pause_animation("turbine_01")
              twin.set_badge_text("badge_01", "95.0°C", { item_key = "m1", color = "#ff4d4f", font_size = 16 })
              twin.set_badge_text("badge_01", "96.5°C", { item_key = "m1" })
            end
          `,
        },
      ])
      replayedBatches.length = 0
      await waitForCondition(
        () =>
          replayedBatches
            .flat()
            .some((c) => c.kind === "setNodeBadgeText" && c.text === "96.5°C"),
        8_000,
        "merged extended commands applied",
      )
      replayedBatches.length = 0
      const mergedReapplied = wHost.reapplyPatchedNodes()
      assert.equal(mergedReapplied, 2, "cleared highlight must not be replayed; animation + badge must merge")
      const mergedReplay = replayedBatches.flat()
      assert.ok(!mergedReplay.some((c) => c.kind === "setNodeHighlight"))
      assert.ok(
        mergedReplay.some(
          (c) =>
            c.kind === "controlAnimation" &&
            c.nodeId === "turbine_01" &&
            c.action === "pause" &&
            c.clipName === "Spin" &&
            c.speed === 2 &&
            c.loopAnim === true,
        ),
      )
      assert.ok(
        mergedReplay.some(
          (c) =>
            c.kind === "setNodeBadgeText" &&
            c.nodeId === "badge_01" &&
            c.text === "96.5°C" &&
            c.textColor === "#ff4d4f" &&
            c.fontSize === 16,
        ),
      )

      // Clearing overlay resets all extended overlays too.
      wHost.resetNodeOverlay()
      replayedBatches.length = 0
      assert.equal(wHost.reapplyPatchedNodes(), 0)
    } finally {
      wHost.dispose()
      await new Promise((r) => setTimeout(r, 10))
      for (const e of createdEngines) e.close()
    }
  })
})
