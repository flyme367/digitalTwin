import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { EditableLayer } from "@/lib/editorTypes"
import {
  buildExtendedLayerOptionPatch,
  readExtendedLayerOption,
} from "@/lib/luaExtensionAdapterHelpers"
import {
  LuaExtensionBridge,
  wrapLuaWorkerHostDispatch,
  type LuaExtensionHostAdapter,
  type LuaExtensionSceneNodeSnapshot,
} from "@/lib/luaExtensionBridge"
import { LUA_INTERNAL_RPC_EVENT } from "@/lib/luaScriptHost"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import type { LuaScriptCommand } from "@/lib/luaScriptWire"
import {
  createDefaultWhaleMap2dConfig,
  createMap2dDrillTracker,
  writeWhaleMap2dConfigPatch,
} from "@/lib/whaleMap2dRuntime"

function createMapLayer(id = "map-1"): EditableLayer {
  return {
    id,
    name: "浙江省态势地图",
    category: "map",
    presetId: "map-gis-darkblue",
    center: [0, 0, 0],
    size: [640, 420, 1],
    color: [0.1, 0.3, 0.7],
    widgetConfig: writeWhaleMap2dConfigPatch(
      undefined,
      createDefaultWhaleMap2dConfig("map-gis-darkblue"),
    ),
  }
}

async function createMapLuaHarness(opts: {
  code: string
  wireMap2dCallbacks: boolean
}) {
  const engine = await LuaScriptSandboxEngine.create()
  let layer = createMapLayer("map-1")
  const logs: Array<{ level: string; message: string }> = []
  const errors: Array<{ kind: string; message: string }> = []
  const drillToCalls: Array<{ targetId: string; adcode: string; name: string }> = []
  const drillUpCalls: string[] = []
  const flyToCalls: Array<{
    targetId: string
    lon: number
    lat: number
    zoom: number
    durationMs: number
  }> = []
  const rpcs: Array<{ scriptId: string; targetNodeId?: string; payloadJson: string }> = []
  const optionWrites: Array<{ targetId: string; optPath: readonly string[]; value: unknown }> = []
  const pendingEvents: Array<{ targetNodeId?: string; eventName: string; payloadJson: string }> = []
  let draining = false
  let bridge!: LuaExtensionBridge

  const processCommands = (cmds: readonly LuaScriptCommand[]) => {
    for (const cmd of cmds) {
      if (cmd.kind === "log") {
        logs.push({ level: cmd.level, message: cmd.message })
      } else if (cmd.kind === "scriptError") {
        errors.push({ kind: cmd.errorKind, message: cmd.message })
      } else if (cmd.kind === "emitEvent" && cmd.eventName === LUA_INTERNAL_RPC_EVENT) {
        rpcs.push({
          scriptId: cmd.scriptId,
          ...(cmd.targetNodeId !== undefined ? { targetNodeId: cmd.targetNodeId } : {}),
          payloadJson: cmd.payloadJson,
        })
        bridge.handleRpc({
          scriptId: cmd.scriptId,
          targetNodeId: cmd.targetNodeId ?? "",
          payloadJson: cmd.payloadJson,
        })
      }
    }
  }

  const dispatchTarget = wrapLuaWorkerHostDispatch({
    dispatchEvent(event) {
      pendingEvents.push({
        ...(event.targetNodeId !== undefined ? { targetNodeId: event.targetNodeId } : {}),
        eventName: event.eventName,
        payloadJson: event.payloadJson ?? "{}",
      })
      if (draining) return
      draining = true
      try {
        while (pendingEvents.length > 0) {
          const ev = pendingEvents.shift()!
          const cmds = engine.handleInput({ kind: "dispatchEvent", event: ev })
          processCommands(cmds)
        }
      } finally {
        draining = false
      }
    },
  })

  const buildNodeSnapshot = (): Record<string, LuaExtensionSceneNodeSnapshot> => ({
    [layer.id]: {
      id: layer.id,
      key: layer.id,
      name: layer.name ?? layer.id,
      type: layer.presetId ?? "map-gis-darkblue",
      visible: !layer.hidden,
      childIds: [],
      options: {
        zoom: readExtendedLayerOption(layer, ["zoom"]),
        center: readExtendedLayerOption(layer, ["center"]),
        "drill-path": readExtendedLayerOption(layer, ["drill-path"]),
        "tile-mask-mode": readExtendedLayerOption(layer, ["tile-mask-mode"]),
      },
    },
  })

  const adapter: LuaExtensionHostAdapter = {
    getProjectSnapshot: () => ({
      id: "proj-map2d",
      name: "地图测试项目",
      title: "地图测试项目",
      currentBoardId: "board-1",
      currentBoardName: "主看板",
    }),
    getSceneNodesSnapshot: () => buildNodeSnapshot(),
    readLayerOption: (targetId, optPath) => {
      if (targetId !== layer.id) return undefined
      return readExtendedLayerOption(layer, optPath)
    },
    writeLayerOption: (targetId, optPath, value) => {
      if (targetId !== layer.id) return
      optionWrites.push({ targetId, optPath: [...optPath], value })
      const patch = buildExtendedLayerOptionPatch(layer, optPath, value)
      if (patch) {
        layer = { ...layer, ...patch }
      }
    },
    applyLinkage: () => {},
    withdrawLinkage: () => {},
    applySelection: () => {},
    withdrawSelection: () => {},
    readData: () => [],
    readFieldData: () => [],
    ...(opts.wireMap2dCallbacks
      ? {
          map2dDrillTo: (targetId: string, adcode: string, name?: string) => {
            drillToCalls.push({ targetId, adcode, name: name ?? "" })
          },
          map2dDrillUp: (targetId: string) => {
            drillUpCalls.push(targetId)
          },
          map2dFlyTo: (
            targetId: string,
            lon: number,
            lat: number,
            zoom: number,
            durationMs: number,
          ) => {
            flyToCalls.push({ targetId, lon, lat, zoom, durationMs })
          },
        }
      : {}),
  }

  bridge = new LuaExtensionBridge(dispatchTarget, adapter)

  const loadCmds = engine.handleInput({
    kind: "loadScripts",
    scripts: [
      {
        id: "ext-map2d",
        name: "Map2D E2E",
        targetNodeId: "map-1",
        enabled: true,
        code: opts.code,
      },
    ],
  })
  processCommands(loadCmds)
  bridge.syncAll({
    "ext-map2d": {
      scriptId: "ext-map2d",
      name: "Map2D E2E",
      isExtension: true,
      enabled: true,
      elementId: "map-1",
    },
  })
  bridge.notifyLifecyclePhase("mounted", "ext-map2d")
  bridge.notifyLifecyclePhase("ready", "ext-map2d")

  return {
    bridge,
    logs,
    errors,
    rpcs,
    optionWrites,
    drillToCalls,
    drillUpCalls,
    flyToCalls,
    getLayer: () => layer,
    dispose: () => {
      bridge.dispose()
      engine.close()
    },
  }
}

describe("WhaleMap2d Wasmoon Lua 5.4 end-to-end sandbox integration", () => {
  it("runs drill_to, drill_up, fly_to, get_option/set_option, and map-* event dispatch through the real prelude", async () => {
    const code = `
      local MapExt = Extension.extend({
        mounted = function(self)
          local el = self.element
          el:add_event_listener("map-drill-down", function(ev)
            console.log("ev:down:" .. tostring(ev.adcode) .. ":" .. tostring(ev.depth))
          end)
          el:add_event_listener("map-drill-up", function(ev)
            console.log("ev:up:" .. tostring(ev.adcode) .. ":" .. tostring(ev.depth))
          end)
          el:add_event_listener("map-region-click", function(ev)
            console.log("ev:region:" .. tostring(ev.adcode) .. ":" .. tostring(ev.name))
          end)
          el:add_event_listener("map-marker-click", function(ev)
            console.log("ev:marker:" .. tostring(ev.id) .. ":" .. tostring(ev.name))
          end)
        end,
        ready = function(self)
          local el = self.element

          -- Invalid calls must fail fast without firing RPCs.
          local bad_drill = el:drill_to(12345)
          local bad_fly = el:fly_to(0 / 0, 30.27, 8, 500)
          console.log("invalid:" .. tostring(bad_drill) .. "," .. tostring(bad_fly))

          -- Valid map2d commands.
          local ok_dt = el:drill_to("330000", "浙江省")
          local ok_du = el:drill_up()
          local ok_ft = el:fly_to(120.15, 30.27, 8, 500)
          console.log("cmds:" .. tostring(ok_dt) .. "," .. tostring(ok_du) .. "," .. tostring(ok_ft))

          -- Round-trip option updates against readExtendedLayerOption / buildExtendedLayerOptionPatch.
          el:set_option("zoom", 8.5)
          el:set_option("center", { 120.15, 30.27 })
          el:set_option("drill-path", { "100000", "330000" })
          el:set_option("tile-mask-mode", "clip-inside")

          local z = el:get_option("zoom")
          local c = el:get_option("center")
          local dp = el:get_option("drill-path")
          local mm = el:get_option("tile-mask-mode")
          console.log(string.format("opts:%.1f|%.2f,%.2f|%s,%s|%s", z, c[1], c[2], dp[1], dp[2], mm))
        end,
      })
      return MapExt
    `

    const h = await createMapLuaHarness({ code, wireMap2dCallbacks: true })
    try {
      h.bridge.dispatchElementEvent("map-1", "map-drill-down", {
        event: "drillChanged",
        adcode: "330000",
        depth: 1,
      })
      h.bridge.dispatchElementEvent("map-1", "map-drill-up", {
        event: "drillChanged",
        adcode: "100000",
        depth: 0,
      })
      h.bridge.dispatchElementEvent("map-1", "map-region-click", {
        event: "regionSelected",
        adcode: "330100",
        name: "杭州市",
      })
      h.bridge.dispatchElementEvent("map-1", "map-marker-click", {
        event: "markerClicked",
        id: "mk-hz",
        name: "西湖站点",
      })

      assert.deepEqual(h.errors, [], `unexpected Lua errors: ${JSON.stringify(h.errors)}`)
      const messages = h.logs.map((l) => l.message)

      assert.ok(messages.includes("invalid:false,false"), `logs=${JSON.stringify(messages)}`)
      assert.ok(messages.includes("cmds:true,true,true"), `logs=${JSON.stringify(messages)}`)
      assert.ok(
        messages.includes("opts:8.5|120.15,30.27|100000,330000|clip-inside"),
        `logs=${JSON.stringify(messages)} rpcs=${JSON.stringify(h.rpcs)}`,
      )
      assert.deepEqual(h.drillToCalls, [
        { targetId: "map-1", adcode: "330000", name: "浙江省" },
      ])
      assert.deepEqual(h.drillUpCalls, ["map-1"])
      assert.deepEqual(h.flyToCalls, [
        { targetId: "map-1", lon: 120.15, lat: 30.27, zoom: 8, durationMs: 500 },
      ])

      const layer = h.getLayer()
      assert.equal(readExtendedLayerOption(layer, ["zoom"]), 8.5)
      assert.deepEqual(
        readExtendedLayerOption(layer, ["center"]),
        [120.15, 30.27],
        `rpcs=${JSON.stringify(h.rpcs)} errors=${JSON.stringify(h.errors)}`,
      )
      assert.deepEqual(readExtendedLayerOption(layer, ["drill-path"]), ["330000"])
      assert.equal(readExtendedLayerOption(layer, ["tile-mask-mode"]), "clip-inside")

      assert.ok(messages.includes("ev:down:330000:1"), `logs=${JSON.stringify(messages)}`)
      assert.ok(messages.includes("ev:up:100000:0"), `logs=${JSON.stringify(messages)}`)
      assert.ok(messages.includes("ev:region:330100:杭州市"), `logs=${JSON.stringify(messages)}`)
      assert.ok(messages.includes("ev:marker:mk-hz:西湖站点"), `logs=${JSON.stringify(messages)}`)
    } finally {
      h.dispose()
    }
  })

  it("classifies depth 2 -> 1 drill-up cleanly without double events or spurious drill-down", () => {
    const tracker = createMap2dDrillTracker()
    assert.equal(tracker.onDrillChanged("map-1", 1), "map-drill-down")
    assert.equal(tracker.onDrillChanged("map-1", 2), "map-drill-down")
    // Direct drillChanged 2 -> 1 (no preceding backClicked) emits map-drill-up, never map-drill-down.
    assert.equal(tracker.onDrillChanged("map-1", 1), "map-drill-up")
    // Drill back down to city, then pop via backClicked + drillChanged -> single map-drill-up only.
    assert.equal(tracker.onDrillChanged("map-1", 2), "map-drill-down")
    assert.equal(tracker.onBackClicked("map-1"), "map-drill-up")
    assert.equal(tracker.onDrillChanged("map-1", 1), null)
    // Pop back to national root via backClicked + drillChanged -> single map-drill-up only.
    assert.equal(tracker.onBackClicked("map-1"), "map-drill-up")
    assert.equal(tracker.onDrillChanged("map-1", 0), null)
    // Independent layer state does not leak across layers.
    assert.equal(tracker.onDrillChanged("map-2", 1), "map-drill-down")
    assert.equal(tracker.onDrillChanged("map-2", 0), "map-drill-up")
    // Unseeded tracker (e.g. reload while drilled down to depth 2) must not emit spurious drill-down after backClicked.
    const reloaded = createMap2dDrillTracker()
    assert.equal(reloaded.onBackClicked("map-reloaded"), "map-drill-up")
    assert.equal(reloaded.onDrillChanged("map-reloaded", 1), null)
    assert.equal(reloaded.onDrillChanged("map-reloaded", 0), "map-drill-up")

    // armBackDrillUp defers map-drill-up to the immediately-following drillChanged so Lua receives
    // full adcode + name + depth across depth 3 -> 2 -> 1 -> 0 AND unseeded reloads.
    const armed = createMap2dDrillTracker()
    assert.equal(armed.onDrillChanged("map-3", 1), "map-drill-down")
    assert.equal(armed.onDrillChanged("map-3", 2), "map-drill-down")
    assert.equal(armed.onDrillChanged("map-3", 3), "map-drill-down")
    armed.armBackDrillUp("map-3")
    assert.equal(armed.onDrillChanged("map-3", 2), "map-drill-up")
    armed.armBackDrillUp("map-3")
    assert.equal(armed.onDrillChanged("map-3", 1), "map-drill-up")
    armed.armBackDrillUp("map-3")
    assert.equal(armed.onDrillChanged("map-3", 0), "map-drill-up")
    const armedReloaded = createMap2dDrillTracker()
    armedReloaded.armBackDrillUp("map-rel-2")
    assert.equal(armedReloaded.onDrillChanged("map-rel-2", 1), "map-drill-up")
    armedReloaded.armBackDrillUp("map-rel-2")
    assert.equal(armedReloaded.onDrillChanged("map-rel-2", 0), "map-drill-up")
  })

  it("falls back to writeLayerOption when map2d host callbacks are omitted", async () => {
    const code = `
      local MapExt = Extension.extend({
        ready = function(self)
          local el = self.element
          el:drill_to("330000")
          el:fly_to(120.15, 30.27, 8, 500)
          el:drill_up()
        end,
      })
      return MapExt
    `

    const h = await createMapLuaHarness({ code, wireMap2dCallbacks: false })
    try {
      assert.deepEqual(h.errors, [], `unexpected Lua errors: ${JSON.stringify(h.errors)}`)
      assert.deepEqual(h.optionWrites, [
        { targetId: "map-1", optPath: ["drill-path"], value: ["330000"] },
        { targetId: "map-1", optPath: ["center"], value: [120.15, 30.27] },
        { targetId: "map-1", optPath: ["zoom"], value: 8 },
        { targetId: "map-1", optPath: ["drill-path"], value: ["100000"] },
      ])
      const layer = h.getLayer()
      assert.deepEqual(
        readExtendedLayerOption(layer, ["center"]),
        [120.15, 30.27],
        `rpcs=${JSON.stringify(h.rpcs)} errors=${JSON.stringify(h.errors)}`,
      )
      assert.equal(readExtendedLayerOption(layer, ["zoom"]), 8)
      assert.deepEqual(readExtendedLayerOption(layer, ["drill-path"]), ["100000"])
    } finally {
      h.dispose()
    }
  })
})
