import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"
import { ChartSnapshot } from "@/charts/protocol/chart"
import { encodeChartSnapshot } from "@/charts/wire"
import { filterComponentPresets } from "@/components/ComponentRail"
import { buildLuaSampleCodeSnippets } from "@/components/inspector/OptionRoleMenu"
import { kitSections } from "@/components/inspector/chartKitSections"
import {
  createShanhaibiBoardScriptRegistry,
  createShanhaibiIframeHandle,
  isShanhaibiIframeHandle,
} from "@/lib/cesiumCompatBridge"
import { LuaExtensionBridge, wrapLuaWorkerHostDispatch } from "@/lib/luaExtensionBridge"
import { LUA_INTERNAL_RPC_EVENT } from "@/lib/luaScriptHost"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import type { LuaScriptCommand } from "@/lib/luaScriptWire"
import { handleShanhaibiInboundPostMessage } from "@/lib/shanhaibiIframeBridge"
import {
  createDefaultTwinSceneSettings,
  type TwinSceneDocumentFields,
} from "@/lib/twinSceneTypes"
import { chartCatalog, chartPaletteNode } from "@/vendor/data-wind/data/chartCatalog"

describe("WhaleTwin Phase 5 Polish, iframe/postMessage Integration & 3D Charts Parity", () => {
  it("supports official ShanHaiBi iframe handle (self.iframe:on_message / post_message) and external window.postMessage script & setOption protocols", async () => {
    const vars: Record<string, string> = { area: "A区" }
    let twinScene: TwinSceneDocumentFields = {
      schemaVersion: 2,
      sceneSettings: {
        ...createDefaultTwinSceneSettings(),
        dayNight: { mode: "manual", hour: 12 },
      },
      nodes: [
        {
          id: "agv-node",
          name: "巡检车",
          kind: "gltfModel",
          visible: true,
          position: [0, 0, 0],
        },
      ],
    }
    const chartOpts: Record<string, unknown> = { barWidth: 10 }

    const registry = createShanhaibiBoardScriptRegistry({
      getProjectName: () => "数孪系统集成大屏",
      getProjectVariable: (k) => vars[k] ?? "",
      setProjectVariable: (k, v) => {
        vars[k] = v
      },
      listLayers: () => [
        { id: "twin-layer-1", name: "园区鲸孪生", twinScene },
        { id: "bar3d-layer-1", name: "基础3D分组柱状图" },
      ],
      getStandaloneTwinScene: () => null,
      updateTwinScene: (slotId, updater) => {
        if (slotId === "twin-layer-1") {
          twinScene = { ...twinScene, ...updater(twinScene) }
        }
      },
      readLayerOption: (_layerId, path) => {
        const key = Array.isArray(path) ? String(path[0]) : String(path ?? "")
        return key ? chartOpts[key] : chartOpts
      },
      writeLayerOption: (_layerId, pathOrPatch, value) => {
        const key = Array.isArray(pathOrPatch) ? String(pathOrPatch[0]) : String(pathOrPatch)
        chartOpts[key] = value
      },
      readLayerRows: () => [],
      getMountedInstanceForLayer: () => null,
      getExtensionInstancesForTarget: () => [],
      onApplySelection: () => {},
      onWithdrawSelection: () => {},
    })

    // 1. Verify `createShanhaibiIframeHandle` + Lua `self.iframe:on_message` & `self.iframe:post_message`
    const outboundIframeMsgs: Array<{ data: unknown; targetOrigin: string }> = []
    const iframeHandle = createShanhaibiIframeHandle(null, {
      onOutboundPostMessage: (data, targetOrigin) => {
        outboundIframeMsgs.push({ data, targetOrigin })
      },
    })
    assert.equal(isShanhaibiIframeHandle(iframeHandle), true)
    const receivedFromChildIframe: unknown[] = []
    const unsubIframe = iframeHandle.onMessage((ev) => {
      receivedFromChildIframe.push(ev.data)
    })
    iframeHandle.dispatchMessage({
      data: { msg: "子页面发来的告警" },
      origin: "https://child.example.com",
      source: null,
    })
    assert.deepEqual(receivedFromChildIframe, [{ msg: "子页面发来的告警" }])
    iframeHandle.postMessage({ msg: "点击了红按钮" }, "*")
    assert.deepEqual(outboundIframeMsgs, [{ data: { msg: "点击了红按钮" }, targetOrigin: "*" }])
    unsubIframe()

    // Also verify Lua 5.4 `self.iframe:on_message` / `self.iframe:post_message`
    const luaOutbound: Array<{ data: unknown; origin: string }> = []
    const luaReceived: unknown[] = []
    const engine = await LuaScriptSandboxEngine.create()
    try {
      let bridge: LuaExtensionBridge
      const pendingEvs: Array<{ targetNodeId?: string; eventName: string; payloadJson: string }> = []
      let draining = false
      const drain = (cmds: LuaScriptCommand[]) => {
        for (const cmd of cmds) {
          if (cmd.kind === "emitEvent") {
            if (cmd.eventName === LUA_INTERNAL_RPC_EVENT) {
              bridge.handleRpc({
                scriptId: cmd.scriptId,
                targetNodeId: cmd.targetNodeId ?? "",
                payloadJson: cmd.payloadJson,
              })
            } else {
              try {
                luaReceived.push(JSON.parse(cmd.payloadJson))
              } catch {
                luaReceived.push(cmd.payloadJson)
              }
            }
          }
        }
      }
      bridge = new LuaExtensionBridge(
        wrapLuaWorkerHostDispatch({
          dispatchEvent(ev) {
            pendingEvs.push({
              ...(ev.targetNodeId !== undefined ? { targetNodeId: ev.targetNodeId } : {}),
              eventName: ev.eventName,
              payloadJson: ev.payloadJson ?? "{}",
            })
            if (draining) return
            draining = true
            try {
              while (pendingEvs.length > 0) {
                drain(engine.handleInput({ kind: "dispatchEvent", event: pendingEvs.shift()! }))
              }
            } finally {
              draining = false
            }
          },
        }),
        {
          getProjectSnapshot: () => ({ id: "b1", name: "Proj", title: "Proj", currentBoardId: "b1", variables: {} }),
          getSceneNodesSnapshot: () => ({
            "bar3d-layer-1": { id: "bar3d-layer-1", key: "bar3d-layer-1", name: "Bar3D", type: "chart", visible: true, childIds: [], options: {} },
          }),
          readLayerOption: () => undefined,
          writeLayerOption: () => {},
          applyLinkage: () => {},
          withdrawLinkage: () => {},
          readData: () => [],
          getIframeElement: () => ({
            contentWindow: {
              postMessage: (data: unknown, origin: string) => luaOutbound.push({ data, origin }),
            },
          }) as unknown as HTMLIFrameElement,
        },
      )
      engine.handleInput({
        kind: "loadScripts",
        scripts: [
          {
            id: "iframe-lua",
            name: "IframeLua",
            targetNodeId: "bar3d-layer-1",
            enabled: true,
            code: `
local Ext = {}
function Ext:mounted()
  self.iframe:on_message(function(ev)
    twin.emit_event("iframe_got", ev.data)
    self.iframe:post_message({ msg = "Lua回执" }, "*")
  end)
end
return Ext
`.trim(),
          },
        ],
      })
      bridge.syncAll({
        "iframe-lua": { scriptId: "iframe-lua", name: "IframeLua", isExtension: true, enabled: true, elementId: "bar3d-layer-1", layerId: "bar3d-layer-1" },
      })
      bridge.startLifecycle(["iframe-lua"])
      bridge.notifyIframeMessage("bar3d-layer-1", { msg: "来自子页面" }, "https://child.example.com")
      assert.deepEqual(luaReceived, [{ msg: "来自子页面" }])
      assert.deepEqual(luaOutbound, [{ data: { msg: "Lua回执" }, origin: "*" }])
    } finally {
      engine.close()
    }

    // 2. Verify external parent webpage -> `this.element.addEventListener("message", ...)` + 1-arg `source.postMessage("Got it")` (`oymtalfycysxrbdn` §1)
    const sceneElem = registry.resolveElementByUidPath(["board-0", "twin-layer-1", "scene"])
    const repliesToHost: Array<{ msg: unknown; origin?: string }> = []
    sceneElem.addEventListener("message", (rawEv) => {
      const ev = rawEv as {
        data: { action?: string; data?: { daytime?: number } }
        source: { postMessage: (msg: unknown) => void } | null
      }
      if (ev.data?.action === "customMessage" && typeof ev.data.data?.daytime === "number") {
        sceneElem.setOption(["daytime"], ev.data.data.daytime)
        // Official manual uses single-argument `source.postMessage("Got it")`!
        ev.source?.postMessage("Got it")
      }
    })

    const customRes = handleShanhaibiInboundPostMessage(
      {
        data: { action: "customMessage", data: { daytime: 20 } },
        origin: "https://host-portal.example.com",
        source: {
          postMessage: (msg: unknown, targetOrigin: string) => {
            repliesToHost.push({ msg, origin: targetOrigin })
          },
        },
      },
      { getRegistry: () => registry },
    )
    assert.equal(customRes.handled, true)
    assert.equal(customRes.scriptListenersNotified, 1)
    assert.equal(twinScene.sceneSettings?.dayNight?.hour, 20)
    assert.deepEqual(repliesToHost, [
      { msg: "Got it", origin: "https://host-portal.example.com" },
    ])

    // 3. Verify zero-code `action: "setOption"` (both official `optionPath` and `OptionRoleMenu` `optionPaths` snippet!)
    const directRes = handleShanhaibiInboundPostMessage(
      {
        data: JSON.stringify({
          action: "setOption",
          data: {
            elementUID: ["c9ozws2ktrjk", "twin-layer-1", "scene"],
            optionPath: ["daytime"],
            optionValue: 6,
          },
        }),
        origin: "https://host-portal.example.com",
      },
      { getRegistry: () => registry },
    )
    assert.equal(directRes.handled, true)
    assert.equal(twinScene.sceneSettings?.dayNight?.hour, 6)

    // Verify OptionRoleMenu Lua snippet compatibility
    const snippet = buildLuaSampleCodeSnippets(["barWidth"], 24, ["bar3d-layer-1"])
    assert.ok(snippet.setOptionCode.includes('{ "barWidth" }'))
    assert.ok(snippet.setOptionCode.includes("24"))
    handleShanhaibiInboundPostMessage(
      {
        data: {
          action: "setOption",
          data: {
            elementUID: ["bar3d-layer-1"],
            optionPaths: ["barWidth"],
            optionValue: 24,
          },
        },
        origin: "https://host-portal.example.com",
      },
      { getRegistry: () => registry },
    )
    assert.equal(chartOpts.barWidth, 24)

    // 4. Verify `getOption`, `setParam`, `switchBoard`, `flyToCameraPreset`, and `allowedOrigins` (`iframeWhitelist`) blocking
    let switchedBoard: string | undefined
    let cameraCmd: { cameraId: string; presetId?: string } | undefined
    handleShanhaibiInboundPostMessage(
      {
        data: { action: "setParam", data: { key: "area", value: "B区" } },
        origin: "https://trusted.local",
      },
      { getRegistry: () => registry, allowedOrigins: ["https://trusted.local"] },
    )
    assert.equal(vars.area, "B区")

    const blockedRes = handleShanhaibiInboundPostMessage(
      {
        data: { action: "setParam", data: { key: "area", value: "恶意覆盖" } },
        origin: "https://untrusted.evil",
      },
      { getRegistry: () => registry, allowedOrigins: ["https://trusted.local"] },
    )
    assert.equal(blockedRes.handled, false)
    assert.equal(vars.area, "B区")

    handleShanhaibiInboundPostMessage(
      {
        data: { action: "switchBoard", data: { boardId: "sub-board-2" } },
        origin: "https://trusted.local",
      },
      {
        getRegistry: () => registry,
        onSwitchBoard: (t) => {
          switchedBoard = t.boardId
        },
      },
    )
    assert.equal(switchedBoard, "sub-board-2")

    handleShanhaibiInboundPostMessage(
      {
        data: {
          action: "flyToCameraPreset",
          data: { cameraId: "cam-main", presetId: "preset-2", durationSec: 1.5 },
        },
        origin: "https://trusted.local",
      },
      {
        getRegistry: () => registry,
        onControlCamera: (c) => {
          cameraCmd = c
        },
      },
    )
    assert.deepEqual(cameraCmd, {
      cameraId: "cam-main",
      presetId: "preset-2",
      durationSec: 1.5,
    })
  })

  it("exposes all 6 official 3D图表 presets under Fig 1 3D > 3D图表 tab with full manual shape/center-sum/angle options and DTCH encoding", () => {
    const presets3dCharts = filterComponentPresets({
      is3DMode: false,
      themeTab: "dark",
      activeCategory: "3d",
      subCategory: "3D图表",
      normalizedQuery: "",
    })
    assert.deepEqual(
      presets3dCharts.map((p) => p.name),
      [
        "基础3D分组柱状图",
        "基础3D堆叠柱状图",
        "基础3D饼状图",
        "基础3D环形图",
        "基础3D玫瑰图",
        "基础3D玫瑰环图",
      ],
    )

    // Check BAR3D_SHAPE newly aligned manual fields (`barWidthMode`, `bar3dShapeMode`, `bar3dRadius`)
    const barSections = kitSections("bar3dGrouped", "bar3dGrouped", {})
    assert.ok(barSections)
    const barShapeKeys = new Set(
      barSections
        .find((s) => s.id === "shape")
        ?.tabs?.flatMap((t) => t.groups.flatMap((g) => g.fields.map((f) => f.key))) ?? [],
    )
    for (const k of ["barWidthMode", "barWidth", "bar3dShape", "bar3dShapeMode", "bar3dRadius"]) {
      assert.ok(barShapeKeys.has(k), `Missing ${k} in BAR3D_SHAPE`)
    }

    // Verify `bar3dShapeMode: "taper"` ("三角形") & `bar3dRadius` encode cleanly into Bar3dOptionsT
    const barEntry = chartCatalog.find((e) => e.label === "基础3D分组柱状图")!
    const barNode = chartPaletteNode(barEntry, "dark")
    const barBytes = encodeChartSnapshot({
      id: "p5-bar3d",
      name: "3D分组柱状图",
      color: "#1087e4",
      chart: {
        kind: "bar3dGrouped",
        data: {
          ...barNode.data,
          chart: {
            ...(barNode.data?.chart as Record<string, unknown>),
            bar3dShapeMode: "taper",
            bar3dRadius: 4,
          },
        },
      },
    })
    const barSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(barBytes)).unpack()
    assert.equal(barSnap.style?.bar3dOptions?.bar3dShapeMode, 2)
    assert.equal(barSnap.style?.bar3dOptions?.bar3dRadius, 4)

    // Check PIE3D / DONUT3D / ROSERING3D reference manifest fields & label center distance
    const pieSections = kitSections("pie3d", "pie3d", {})!
    const pieShapeKeys = new Set(
      pieSections.find((s) => s.id === "shape")?.groups?.flatMap((g) => g.fields.map((f) => f.key)) ??
        [],
    )
    for (const k of [
      "pie3dBorderWidth",
      "pie3dBorderColor",
      "pie3dEndAngle",
      "pie3dUpliftAngle",
      "pie3dDepth",
      "pie3dUpliftHeight",
    ]) {
      assert.ok(pieShapeKeys.has(k), `Missing ${k} in PIE3D_SHAPE`)
    }
    const pieCenterDistField = pieSections
      .find((s) => s.id === "labels")
      ?.groups?.flatMap((g) => g.fields)
      .find((f) => f.key === "pie3dLabelCenterDistance")
    assert.ok(pieCenterDistField, "pie3d must expose pie3dLabelCenterDistance")
    assert.equal(pieCenterDistField.fallback, 73)

    const donutSections = kitSections("donut3d", "donut3d", {})!
    const donutShapeKeys = new Set(
      donutSections
        .find((s) => s.id === "shape")
        ?.groups?.flatMap((g) => g.fields.map((f) => f.key)) ?? [],
    )
    assert.ok(donutShapeKeys.has("pie3dInnerRatio"))

    const roseRingSections = kitSections("roseRing3d", "roseRing3d", {})!
    const roseRingShapeKeys = new Set(
      roseRingSections
        .find((s) => s.id === "shape")
        ?.groups?.flatMap((g) => g.fields.map((f) => f.key)) ?? [],
    )
    assert.ok(roseRingShapeKeys.has("pie3dInnerMultiple"))
    assert.ok(roseRingShapeKeys.has("pie3dInnerRatio"))
  })
})
