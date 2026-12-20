import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { Builder, ByteBuffer } from "flatbuffers"
import { ChartSnapshot, AxisValueFormat, ChartFont, Bar3dShape } from "@/charts/protocol/chart"
import {
  createPublished3dDtevDispatcher,
  mountPublishedProject,
  twinInteractionRuleToLayerRule,
} from "@/charts/publishedBoard"
import { encodeChartSnapshot } from "@/charts/wire"
import { kitWidgetToChartState } from "@/kits/chartAdapter"
import {
  applyTwinExtensionHook,
  createMountedCesiumBridge,
  parseTwinExtensionHook,
  stripTwinExtensionHookPragma,
} from "@/lib/cesiumCompatBridge"
import type { LuaScriptWorkerLike, LuaWorkerOutboundMessage } from "@/lib/luaScriptHost"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import { executeDataSource } from "@/lib/data/execution"
import {
  DataFeedEnvelope,
  DataFeedKind,
  DataParseResponseMsgT,
  DataParsedTableT,
  DataProxyResponseMsgT,
  DataRowT,
  DataValueKind,
  DataValueT,
} from "@/lib/generated/data-feed/data_feed"
import type { ResolvedTable } from "@/lib/dataEngine"
import {
  CanvasEventSnapshot,
  EventKind,
  PlottingDiagnosticKind,
} from "@/lib/generated/canvas-event/canvas_event"
import { kitPiecesToTwinSceneDocument } from "@/lib/kitScene3dBridge"
import {
  LayerInteractions,
  PLAYABLE_LAYER_ACTIONS,
  twinInteractionRuleToLayerRule as canonicalTwinInteractionRuleToLayerRule,
} from "@/lib/layerInteractions"
import { compilePublishedProjectBytes, decodePublishedProject } from "@/lib/publishedProject"
import {
  applyTwinDataBindings,
  boardHasTwinBindings,
  evaluateMicroScript,
  filterRowsByLinkage,
  lonLatAltToEnu,
  normalizeChineseCommaString,
  parseCoordTuple,
  resolveTwinSelectionPassParams,
  validateTwinPlottingE8,
  type TwinBindingTweenState,
} from "@/lib/twinDataBinding"
import {
  TwinCanvasHost,
  decodeCanvasEvent,
  executeChartInteractionAction,
  interpolateParamTemplate,
  serializeCanvasDocument,
  type TwinDocumentInput,
} from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import type { TwinSceneDocument } from "@/lib/twinSceneTypes"

function buildMockCanvas(): HTMLCanvasElement {
  return {
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    dataset: {},
    style: {},
    parentElement: null,
    after: () => {},
    before: () => {},
    remove: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  } as unknown as HTMLCanvasElement
}

function withDomStub<T>(fn: () => T): T {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevWindow = (globalThis as { window?: unknown }).window
  const windowListeners = new Map<string, Set<(e: Event) => void>>()
  const stubEl = () => ({
    style: {},
    dataset: {},
    append() {},
    replaceChildren() {},
    addEventListener() {},
    removeEventListener() {},
    remove() {},
    requestFullscreen: async () => {},
  })
  ;(globalThis as { document?: unknown }).document = {
    createElement: stubEl,
    documentElement: stubEl(),
    fullscreenElement: null,
    addEventListener() {},
    removeEventListener() {},
  }
  ;(globalThis as { window?: unknown }).window = {
    addEventListener(type: string, cb: (e: Event) => void) {
      let set = windowListeners.get(type)
      if (!set) {
        set = new Set()
        windowListeners.set(type, set)
      }
      set.add(cb)
    },
    removeEventListener(type: string, cb: (e: Event) => void) {
      windowListeners.get(type)?.delete(cb)
    },
    dispatchEvent(evt: Event) {
      const set = windowListeners.get(evt.type)
      if (set) {
        for (const cb of Array.from(set)) cb(evt)
      }
      return true
    },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    localStorage: { removeItem() {} },
    sessionStorage: { removeItem() {} },
    location: { origin: "http://localhost:3000", href: "http://localhost:3000/", assign() {} },
    open() {},
  }

  const docObj = (globalThis as unknown as { document?: Record<string, unknown> }).document
  if (docObj && docObj.baseURI === undefined) {
    docObj.baseURI = new URL("../../node_modules/wasmoon/dist/index.html", import.meta.url).href
  }

  const hostProto = TwinCanvasHost.prototype as unknown as {
    init: (initialInput: unknown, publishedWire?: unknown) => Promise<void>
  }
  const origInit = hostProto.init
  hostProto.init = async function () {}
  const cleanup = () => {
    hostProto.init = origInit
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { window?: unknown }).window = prevWindow
  }
  try {
    const out = fn()
    if (out && typeof (out as { then?: unknown }).then === "function") {
      return (out as unknown as Promise<unknown>).finally(cleanup) as T
    }
    cleanup()
    return out
  } catch (err) {
    cleanup()
    throw err
  }
}

describe("M4.3 Workstream 1: F16.1/F16.2 3D Interactions, WASM Wrappers & PlottingDiagnostic", () => {
  it("decodes EventKind.PlottingDiagnostic (25) from DTEV FlatBuffers", () => {
    const builder = new Builder(256)
    const layerOff = builder.createString("layer-twin-1")
    const nodeOff = builder.createString("marker-node-1")
    const msgOff = builder.createString("标绘坐标含中文逗号，已规范化")
    CanvasEventSnapshot.startCanvasEventSnapshot(builder)
    CanvasEventSnapshot.addKind(builder, EventKind.PlottingDiagnostic)
    CanvasEventSnapshot.addLayerId(builder, layerOff)
    CanvasEventSnapshot.addNodeId(builder, nodeOff)
    CanvasEventSnapshot.addDiagnosticCode(builder, PlottingDiagnosticKind.ChineseCommaNormalized)
    CanvasEventSnapshot.addDiagnosticMessage(builder, msgOff)
    CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
      builder,
      CanvasEventSnapshot.endCanvasEventSnapshot(builder),
    )

    const decoded = decodeCanvasEvent(builder.asUint8Array())
    assert.deepEqual(decoded, {
      type: "plottingDiagnostic",
      layerId: "layer-twin-1",
      nodeId: "marker-node-1",
      code: PlottingDiagnosticKind.ChineseCommaNormalized,
      message: "标绘坐标含中文逗号，已规范化",
    })
  })

  it("interpolates {:payload.row.*} templates and executes 3D marker/camera actions", () => {
    const templateResult = interpolateParamTemplate("dev={:payload.row.device.id}&cat={:payload.category}", {
      layerId: "chart-1",
      seriesIndex: 0,
      dataIndex: 1,
      category: "泵站A",
      numericValue: 42,
      row: { device: { id: "pump-07" } },
    })
    assert.equal(templateResult, "dev=pump-07&cat=泵站A")

    const calls: string[] = []
    const callbacks = {
      updateParam: (k: string, v: string) => calls.push(`param:${k}=${v}`),
      selectMarker: (slotId: string, markerId: string) => calls.push(`select:${slotId}:${markerId}`),
      deselectMarker: (slotId: string, markerId: string) => calls.push(`deselect:${slotId}:${markerId}`),
      switchMarkerView: (slotId: string, markerId: string, dur?: number) =>
        calls.push(`focus:${slotId}:${markerId}:${dur ?? "def"}`),
      switchCamera: (camId: string, presetId?: string, dur?: number) =>
        calls.push(`cam:${camId}:${presetId ?? ""}:${dur ?? "def"}`),
    }

    const baseEv = {
      layerId: "twin-1",
      seriesIndex: 0,
      dataIndex: 0,
      category: "mk-1",
      row: { stationCode: "ST-99" },
    }
    executeChartInteractionAction(
      {
        id: "r1",
        enabled: true,
        trigger: "click",
        action: "update-param",
        target: "__board__",
        actionPayload: "station={:payload.row.stationCode}",
        delayMs: 0,
      },
      baseEv,
      callbacks,
    )
    executeChartInteractionAction(
      {
        id: "r2",
        enabled: true,
        trigger: "click",
        action: "select-marker",
        target: "slot-a::mk-2",
        delayMs: 0,
      },
      baseEv,
      callbacks,
    )
    executeChartInteractionAction(
      {
        id: "r3",
        enabled: true,
        trigger: "click",
        action: "deselect-marker",
        target: "slot-a::",
        actionPayload: "",
        delayMs: 0,
      },
      baseEv,
      callbacks,
    )
    executeChartInteractionAction(
      {
        id: "r4",
        enabled: true,
        trigger: "click",
        action: "switch-marker-view",
        target: "__self__",
        actionPayload: '{"markerId":"mk-3","durationSec":1.5}',
        delayMs: 0,
      },
      baseEv,
      callbacks,
    )
    executeChartInteractionAction(
      {
        id: "r5",
        enabled: true,
        trigger: "click",
        action: "switch-camera",
        target: "cam-main::aerial",
        delayMs: 0,
      },
      baseEv,
      callbacks,
    )

    assert.deepEqual(calls, [
      "param:station=ST-99",
      "select:slot-a:mk-2",
      "deselect:slot-a:",
      "focus:twin-1:mk-3:1.5",
      "cam:cam-main:aerial:def",
    ])
  })

  it("supports all M4.3 3D actions in LayerInteractions and forwards TwinCanvasHost WASM calls", () => {
    for (const action of [
      "switch-state",
      "control-popup",
      "update-param",
      "select-marker",
      "deselect-marker",
      "switch-marker-view",
      "switch-camera",
    ] as const) {
      assert.ok(PLAYABLE_LAYER_ACTIONS.includes(action), `Missing action ${action}`)
    }

    const doc: TwinDocumentInput = {
      mode: "published",
      activeBoard: {
        id: "b1",
        name: "Board 1",
        scene: {
          view: "board",
          cuboids: [
            {
              id: "btn-1",
              name: "Btn",
              center: [0, 0, 0],
              size: [100, 1, 40],
              color: [0, 0.5, 1],
              interactions: [
                { id: "i1", enabled: true, trigger: "click", action: "select-marker", target: "twin-layer::mk-10", delayMs: 0 },
                { id: "i2", enabled: true, trigger: "click", action: "switch-marker-view", target: "twin-layer::mk-10", delayMs: 0 },
                { id: "i3", enabled: true, trigger: "click", action: "switch-camera", target: "cam-1::preset-1", delayMs: 0 },
                { id: "i4", enabled: true, trigger: "click", action: "switch-state", target: "twin-layer::node-1", targetStateId: "alarm", delayMs: 0 },
                { id: "i5", enabled: true, trigger: "click", action: "control-popup", target: "popup-1", actionPayload: "open", delayMs: 0 },
                { id: "i6", enabled: true, trigger: "click", action: "update-param", target: "__board__", actionPayload: "zone=north", delayMs: 0 },
              ],
            },
            {
              id: "popup-1",
              name: "Popup",
              hidden: true,
              center: [0, 0, 0],
              size: [200, 1, 120],
              color: [0, 0, 0],
            },
            {
              id: "twin-layer",
              name: "Twin",
              center: [0, 0, 0],
              size: [400, 1, 300],
              color: [0, 0, 0],
              twinScene: { schemaVersion: 2, nodes: [] },
            },
          ],
        },
      },
    }

    const li = new LayerInteractions()
    const runRes = li.run(doc, "btn-1", "click")
    assert.equal(runRes.changed, true)
    assert.deepEqual(runRes.effects, [
      { type: "selectMarker", slotId: "twin-layer", markerId: "mk-10" },
      { type: "switchMarkerView", slotId: "twin-layer", markerId: "mk-10" },
      { type: "switchCamera", cameraId: "cam-1", presetId: "preset-1" },
      { type: "switchNodeState", slotId: "twin-layer", nodeId: "node-1", stateName: "alarm" },
      { type: "controlPopup", targetId: "popup-1", payload: "open" },
      { type: "updateParam", key: "zone", value: "north" },
    ])
    const applied = li.apply(doc)
    assert.equal(applied.activeBoard.scene.cuboids?.find((c) => c.id === "popup-1")?.hidden, false)

    // Verify TwinCanvasHost WASM forwarding & default slot resolution
    withDomStub(() => {
      const host = new TwinCanvasHost(buildMockCanvas(), doc, () => {})
      const wasmCalls: unknown[][] = []
      ;(host as unknown as { instance: unknown }).instance = {
        select_marker: (...args: unknown[]) => wasmCalls.push(["select_marker", ...args]),
        deselect_marker: (...args: unknown[]) => wasmCalls.push(["deselect_marker", ...args]),
        focus_marker_view: (...args: unknown[]) => wasmCalls.push(["focus_marker_view", ...args]),
        switch_node_state: (...args: unknown[]) => wasmCalls.push(["switch_node_state", ...args]),
        free: () => {},
      }
      assert.equal(host.selectMarker("", "mk-1"), true)
      assert.equal(host.deselectMarker("slot-x", ""), true)
      assert.equal(host.focusMarkerView("", "mk-1", 1.2), true)
      assert.equal(host.switchNodeState("", "node-1", "warning"), true)
      assert.deepEqual(wasmCalls, [
        ["select_marker", "twin-layer", "mk-1"],
        ["deselect_marker", "slot-x", ""],
        ["focus_marker_view", "twin-layer", "mk-1", 1.2],
        ["switch_node_state", "twin-layer", "node-1", "warning"],
      ])
      host.dispose()
    })
  })
})

describe("M4.3 Workstream 2: F16.3 Twin Data Binding, E8 Diagnostics, Bridge & Upstream DTDF", () => {
  it("normalizes Chinese commas, converts xzy space tuples & lonLatAlt ENU coordinates", () => {
    assert.deepEqual(normalizeChineseCommaString("10，20，30"), {
      text: "10,20,30",
      hadChineseComma: true,
    })
    assert.deepEqual(parseCoordTuple("10，30，5", "xzy"), {
      vec: [10, 5, 30],
      hadChineseComma: true,
    })
    assert.deepEqual(parseCoordTuple("120.1,30.28,15", "xyz"), {
      vec: [120.1, 30.28, 15],
      hadChineseComma: false,
    })

    const origin = { adaptive: false, lon: 120.0, lat: 30.28, alt: 0 }
    assert.deepEqual(lonLatAltToEnu(120.0, 30.28, 0, origin), [0, 0, 0])
    const eastEnu = lonLatAltToEnu(120.01, 30.28, 12, origin)
    assert.ok(eastEnu[0] > 900 && eastEnu[0] < 1050, `expected ~960m east, got ${eastEnu[0]}`)
    assert.ok(Math.abs(eastEnu[1] - 12) < 0.2, `expected ~12m up, got ${eastEnu[1]}`)
    const northEnu = lonLatAltToEnu(120.0, 30.29, 0, origin)
    assert.ok(northEnu[2] < -1000 && northEnu[2] > -1200, `expected ~-1108m -Z for +north, got ${northEnu[2]}`)
  })

  it("evaluates microScript, linkage whitelist/blacklist, tweens, GLTF by-name, conditional styles, E8 & selectionPass", () => {
    assert.equal(evaluateMicroScript("{:value} * 2", { v: 5 }, 5), 10)
    assert.equal(
      evaluateMicroScript('if ({:data}.temp > 80) return "alarm"; return "normal";', { temp: 95 }, "normal"),
      "alarm",
    )

    const rows = [
      { id: "k1", name: "A区", lon: 120.01, lat: 30.28, alt: 10, temp: 90, meshVis: false, meshColor: "#ff0000" },
      { id: "k2", name: "B区", lon: 120.02, lat: 30.29, alt: 20, temp: 30, meshVis: true, meshColor: "#00ff00" },
      { id: "k1", name: "A区-dup", lon: 120.03, lat: 30.30, alt: 5, temp: 40, meshVis: true, meshColor: "#0000ff" },
    ]

    const whiteFiltered = filterRowsByLinkage(
      rows,
      { id: "db", targetNodeId: "mk-node", mode: "space", fieldMap: { linkageMode: "whitelist", linkageField: "name" } },
      [{ sourceLayerId: "chart-1", sourceMode: "local", categoryField: "name", categoryValue: "A区", seriesIndex: 0, dataIndex: 0 }],
    )
    assert.equal(whiteFiltered.length, 1)
    assert.equal(whiteFiltered[0]!.name, "A区")

    const blackFiltered = filterRowsByLinkage(
      rows,
      { id: "db", targetNodeId: "mk-node", mode: "space", fieldMap: { linkageMode: "blacklist", linkageField: "name" } },
      [{ sourceLayerId: "chart-1", sourceMode: "local", categoryField: "name", categoryValue: "A区", seriesIndex: 0, dataIndex: 0 }],
    )
    assert.equal(blackFiltered.length, 2)

    const twinDoc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: { worldOrigin: { adaptive: false, lon: 120.0, lat: 30.28, alt: 0 } },
      nodes: [
        {
          id: "mk-node",
          name: "Markers",
          kind: "marker",
          props: { "mark-offset": "1，2，3" },
        },
        {
          id: "gltf-1",
          name: "Pump",
          kind: "gltfModel",
          position: [0, 0, 0],
          props: {},
        },
      ],
      dataBindings: [
        {
          id: "db-mk",
          targetNodeId: "mk-node",
          mode: "lonLatAlt",
          sourceId: "ds-1",
          tweenMs: 400,
          fieldMap: {
            key: "id",
            name: "name",
            lon: "lon",
            lat: "lat",
            alt: "alt",
            styleConditionId: "cond-hot",
            styleState: "alarm",
            selectionParam: "selectedDevice",
            selectionField: "name",
          },
        },
        {
          id: "db-gltf",
          targetNodeId: "gltf-1",
          mode: "space",
          sourceId: "ds-2",
          tweenMs: 200,
          fieldMap: {
            coord: "pos",
            "visible-mesh-name": "coverMesh",
            "visible-mesh-value": "meshVis",
            "color-mesh-name": "bodyMesh",
            "color-mesh-value": "meshColor",
            styleConditionId: "cond-hot",
            styleColor: "#ef4444",
            styleState: "overheat",
          },
        },
      ],
    }

    const ds1Tables = new Map<string, ResolvedTable[]>([
      ["ds-1", [{ id: "t1", name: "t1", columns: [], columnTypes: {}, rows }]],
      [
        "ds-2",
        [
          {
            id: "t2",
            name: "t2",
            columns: [],
            columnTypes: {},
            rows: [{ pos: "10,20,5", temp: 92, meshVis: false, meshColor: "#ff8800" }],
          },
        ],
      ],
    ])
    const dataConditions = [
      {
        id: "cond-hot",
        name: "高温告警",
        field: "temp",
        operator: "gt" as const,
        value: "80",
      },
    ]

    const tweenState: TwinBindingTweenState = new Map()
    // Seed initial position at t=0, change target at t=100, then sample midway at t=200 (50% of 200ms)
    applyTwinDataBindings(
      twinDoc,
      { resolvedTablesBySourceId: ds1Tables, dataConditions, nowMs: 0 },
      tweenState,
    )
    ds1Tables.set("ds-2", [
      {
        id: "t2",
        name: "t2",
        columns: [],
        columnTypes: {},
        rows: [{ pos: "30,40,15", temp: 92, meshVis: false, meshColor: "#ff8800" }],
      },
    ])
    applyTwinDataBindings(
      twinDoc,
      { resolvedTablesBySourceId: ds1Tables, dataConditions, nowMs: 100 },
      tweenState,
    )
    const resMid = applyTwinDataBindings(
      twinDoc,
      { resolvedTablesBySourceId: ds1Tables, dataConditions, nowMs: 200 },
      tweenState,
    )
    assert.equal(resMid.activeTweens, true)
    const gltfNode = resMid.doc.nodes!.find((n) => n.id === "gltf-1")!
    assert.ok(gltfNode.position![0] > 10 && gltfNode.position![0] < 30, `expected lerped X, got ${gltfNode.position![0]}`)
    const resSettled = applyTwinDataBindings(
      twinDoc,
      { resolvedTablesBySourceId: ds1Tables, dataConditions, nowMs: 300 },
      tweenState,
    )
    assert.equal(resSettled.activeTweens, false)
    assert.equal(resSettled.doc.nodes!.find((n) => n.id === "gltf-1")!.position![0], 30)
    assert.equal(gltfNode.props?.["visible-mesh-name"], "coverMesh")
    assert.equal(gltfNode.props?.["visible-mesh-value"], false)
    assert.equal(gltfNode.props?.["color-mesh-name"], "bodyMesh")
    assert.equal(gltfNode.props?.["color-mesh-value"], "#ff8800")
    assert.equal(gltfNode.props?.activeState, "overheat")
    assert.equal(gltfNode.props?.color, "#ef4444")

    const mkNode = resMid.doc.nodes!.find((n) => n.id === "mk-node")!
    assert.equal(mkNode.props?.positionTween, true)
    assert.equal(mkNode.props?.["mark-offset"], "1,2,3")
    const items = mkNode.props?.items as Array<Record<string, unknown>>
    assert.equal(items.length, 3)
    assert.equal(items[0]!.useGeo, true)
    assert.equal(items[0]!.stateId, "alarm")
    assert.equal(items[1]!.stateId, "default")

    assert.ok(resMid.diagnostics.some((d) => d.code === "chineseComma" && d.field === "mark-offset"))
    assert.ok(resMid.diagnostics.some((d) => d.code === "duplicateMarkerKey" && d.nodeId === "mk-node"))
    assert.equal(boardHasTwinBindings(twinDoc), true)

    const passParams = resolveTwinSelectionPassParams(
      resMid.doc,
      { type: "markerClicked", layerId: "l1", nodeId: "mk-node", markerId: "k2", markerKey: "k2" },
      resMid.boundRowsByNode,
    )
    assert.deepEqual(passParams, [{ key: "selectedDevice", value: "B区" }])

    // Direct E8 validation check
    const e8 = validateTwinPlottingE8({
      nodes: [
        {
          id: "n-e8",
          name: "E8",
          kind: "marker",
          props: {
            "mark-size": "10，20",
            items: [
              { key: "dup", position: [0, 0, 0] },
              { key: "dup", position: [1, 0, 1] },
            ],
          },
        },
      ],
    })
    assert.equal(e8.filter((d) => d.code === "chineseComma").length, 1)
    assert.equal(e8.filter((d) => d.code === "duplicateMarkerKey").length, 1)
  })

  it("extracts piece-level dataBindings in kitPiecesToTwinSceneDocument", () => {
    const doc = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "mk-mgr-1",
          name: "设备标记",
          type: "marker-manager-v2",
          options: {
            sourceId: "ds-markers",
            "mark-location-type": "geo",
            "mark-key": "deviceId",
            "mark-name": "deviceName",
            "mark-location-data": "coord",
            "position-tween": true,
          },
        },
        {
          uid: "gltf-piece-1",
          name: "厂房",
          type: "gltf",
          options: {
            "visible-mesh-name": "roof",
            "visible-mesh-value": false,
            "color-mesh-name": "wall",
            "color-mesh-value": "#38bdf8",
          },
        },
      ],
    })
    assert.equal(doc.dataBindings?.length, 2)
    assert.equal(doc.dataBindings?.[0]?.targetNodeId, "mk-mgr-1")
    assert.equal(doc.dataBindings?.[0]?.mode, "lonLatAlt")
    assert.equal(doc.dataBindings?.[0]?.sourceId, "ds-markers")
    assert.equal(doc.dataBindings?.[1]?.targetNodeId, "gltf-piece-1")
    assert.equal(doc.dataBindings?.[1]?.fieldMap?.["visible-mesh-name"], "roof")
  })

  it("handles upstream DTDF ParseResponse in execution.ts without parseStrictJson rejection", async () => {
    const fbb = new Builder(256)
    const tableT = new DataParsedTableT(
      ["Sheet1"],
      "Sheet1",
      ["name", "value"],
      [
        new DataRowT([
          new DataValueT(DataValueKind.Text, false, BigInt(0), 0, "传感器1", [], []),
          new DataValueT(DataValueKind.Float, false, BigInt(0), 88, null, [], []),
        ]),
      ],
      "sensors",
    )
    const pr = new DataParseResponseMsgT(tableT, []).pack(fbb)
    DataFeedEnvelope.startDataFeedEnvelope(fbb)
    DataFeedEnvelope.addKind(fbb, DataFeedKind.ParseResponse)
    DataFeedEnvelope.addParseResponse(fbb, pr)
    DataFeedEnvelope.finishDataFeedEnvelopeBuffer(fbb, DataFeedEnvelope.endDataFeedEnvelope(fbb))
    const dtdfBytes = fbb.asUint8Array().slice()

    const origFetch = globalThis.fetch
    // 1. Direct upstream DTDF ParseResponse (local fallback when proxy unavailable)
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.includes("/api/data-proxy")) {
        throw new TypeError("proxy disabled in unit test")
      }
      return new Response(dtdfBytes, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    try {
      const jsonRes = await executeDataSource(
        {
          id: "ds-dtdf-json",
          name: "DTDF JSON",
          type: "json",
          connectorType: "json",
          endpoint: "http://127.0.0.1:8787/feed.dt",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
        },
        { projectParams: [] },
      )
      assert.equal(jsonRes.error, undefined)
      assert.equal(jsonRes.tables[0]?.rows[0]?.name, "传感器1")
      assert.equal(jsonRes.tables[0]?.rows[0]?.value, 88)

      // 2. ProxyResponse with DTDF parsedTable & non-JSON bodyText (exercises execution.ts:635 & 941 guard)
      const proxyFbb = new Builder(256)
      const proxyMsg = new DataProxyResponseMsgT(
        200,
        [],
        [],
        "non-json-body-text",
        tableT,
        BigInt(2),
        null,
      ).pack(proxyFbb)
      DataFeedEnvelope.startDataFeedEnvelope(proxyFbb)
      DataFeedEnvelope.addKind(proxyFbb, DataFeedKind.ProxyResponse)
      DataFeedEnvelope.addProxyResponse(proxyFbb, proxyMsg)
      DataFeedEnvelope.finishDataFeedEnvelopeBuffer(
        proxyFbb,
        DataFeedEnvelope.endDataFeedEnvelope(proxyFbb),
      )
      const proxyDtdfBytes = proxyFbb.asUint8Array().slice()
      globalThis.fetch = (async () =>
        new Response(proxyDtdfBytes, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })) as typeof fetch

      const apiRes = await executeDataSource(
        {
          id: "ds-dtdf-api",
          name: "DTDF API",
          type: "api",
          connectorType: "api",
          endpoint: "https://example.invalid/api.dt",
          parseMode: "jsonPath",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
        },
        { projectParams: [] },
      )
      assert.equal(apiRes.error, undefined)
      assert.equal(apiRes.tables[0]?.rows[0]?.name, "传感器1")
      assert.equal(apiRes.tables[0]?.rows[0]?.value, 88)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

describe("M4.3 Workstream 3: F16.4/F8.5 Lua 5.4 Extension Lifecycle & Cesium Compat Bridge", () => {
  it("roundtrips all 7 extension hooks losslessly through DTCD & DTPJ via Lua pragma", () => {
    const hooks = ["mounted", "ready", "update", "destroy", "dataChange", "click", "custom"] as const
    const extensions = hooks.map((hook, idx) =>
      applyTwinExtensionHook(
        {
          id: `ext-${idx}`,
          name: `hook-${hook}`,
          enabled: true,
          code: `twin.state.hook = "${hook}"`,
        },
        hook,
      ),
    )

    const input: TwinDocumentInput = {
      mode: "published",
      activeBoard: {
        id: "b-scene",
        name: "3D Scene",
        scene: {
          view: "scene",
          cuboids: [],
          extensions,
        },
      },
    }

    const wire = serializeCanvasDocument(input)
    const decodedBoard = decodeCanvasDocumentToBoard(wire.snapshot)
    assert.ok(decodedBoard)
    const decodedExts = decodedBoard.scene.extensions ?? []
    assert.equal(decodedExts.length, 7)
    for (let i = 0; i < hooks.length; i += 1) {
      assert.equal(parseTwinExtensionHook(decodedExts[i]!), hooks[i])
      assert.equal(stripTwinExtensionHookPragma(decodedExts[i]!.code), `twin.state.hook = "${hooks[i]}"`)
    }

    const dtpj = compilePublishedProjectBytes({
      id: "00000000-0000-0000-0000-000000000123",
      name: "Extension Project",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: input.activeBoard.scene,
      boards: [{ id: "b-scene", name: "3D Scene", scene: input.activeBoard.scene }],
      draftRevision: null,
      publishedHash: null,
      createdAt: "",
      updatedAt: "",
      publishedSlug: null,
    })
    const decodedProject = decodePublishedProject(dtpj.slice().buffer)
    const rtExts = decodedProject.boards?.[0]?.scene.extensions ?? []
    assert.equal(rtExts.length, 7)
    for (let i = 0; i < hooks.length; i += 1) {
      assert.equal(parseTwinExtensionHook(rtExts[i]!), hooks[i])
    }
  })

  it("provides local { Cesium, viewer } bridge in Element.getMountedInstance() and fires lifecycle hooks", async () => {
    const poseCalls: unknown[][] = []
    const presetCalls: unknown[][] = []
    let clockUpdatedHour: number | undefined
    const bridge = createMountedCesiumBridge({
      host: {
        setCesiumCameraPose: (...args) => poseCalls.push(args),
        flyToCameraPreset: (...args) => presetCalls.push(args),
      },
      twinScene: {
        schemaVersion: 2,
        sceneSettings: {
          worldOrigin: { adaptive: false, lon: 120.0, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 10 },
          mainCameraId: "cam-main",
        },
        cameras: [{ id: "cam-main", name: "Main", kind: "cesium", pose: { position: [0, 50, 100], target: [0, 0, 0] } }],
        nodes: [{ id: "tower-1", name: "Tower", kind: "gltfModel", position: [20, 5, -10] }],
      },
      onUpdateTwinScene: (patch) => {
        if (patch.sceneSettings?.dayNight?.hour !== undefined) {
          clockUpdatedHour = patch.sceneSettings.dayNight.hour
        }
      },
    })

    const dest = bridge.Cesium.Cartesian3.fromDegrees(120.01, 30.28, 30)
    const expected = lonLatAltToEnu(120.01, 30.28, 30, { adaptive: false, lon: 120.0, lat: 30.28, alt: 0 })
    assert.ok(Math.abs(dest.x - expected[0]) < 1e-6)
    assert.ok(Math.abs(dest.y - expected[1]) < 1e-6)
    assert.ok(Math.abs(dest.z - expected[2]) < 1e-6)

    bridge.viewer.camera.setView({ destination: dest, orientation: { heading: 0, pitch: -0.5 } })
    assert.equal(poseCalls.length, 1)
    bridge.viewer.camera.lookAt([10, 0, 10], new bridge.Cesium.HeadingPitchRange(0, -0.5, 25))
    assert.equal(poseCalls.length, 2)
    await bridge.viewer.flyTo("tower-1")
    assert.equal(poseCalls.length, 3)
    await bridge.viewer.flyTo("preset-overview", { duration: 0.9 })
    assert.deepEqual(presetCalls, [["cam-main", "preset-overview", 0.9]])
    bridge.viewer.clock.hour = 18.5
    assert.equal(clockUpdatedHour, 18.5)

    // Test mountPublishedProject Lua 5.4 Extension lifecycle via Wasmoon worker factory
    const scriptErrors: string[] = []
    const createLuaWorker = (): LuaScriptWorkerLike => {
      let terminated = false
      const engP = LuaScriptSandboxEngine.create().then((e) => {
        if (terminated) {
          e.close()
          return null
        }
        return e
      })
      const worker: LuaScriptWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(msg) {
          if (terminated || typeof msg !== "object" || msg instanceof ArrayBuffer || msg.kind !== "batch") {
            return
          }
          void engP.then((e) => {
            if (!e || terminated) return
            const outBuf = e.handleBinaryInput(msg.buffer)
            worker.onmessage?.({
              data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
            } as MessageEvent<LuaWorkerOutboundMessage>)
          })
        },
        terminate() {
          terminated = true
          void engP.then((e) => e?.close())
        },
      }
      return worker
    }

    await withDomStub(async () => {
      const hostProto = TwinCanvasHost.prototype as unknown as {
        init: (initialInput: unknown, publishedWire?: unknown) => Promise<void>
      }
      const prevTestInit = hostProto.init
      hostProto.init = async function (this: TwinCanvasHost) {
        const mutable = this as unknown as { onStatus?: (s: { ready: boolean; backend?: string }) => void }
        queueMicrotask(() => mutable.onStatus?.({ ready: true, backend: "webgl2" }))
      }
      const player = mountPublishedProject(
        buildMockCanvas(),
        {
          id: "proj-ext",
          name: "Ext Runtime",
          boards: [
            {
              id: "b1",
              name: "Board 3D",
              scene: {
                view: "scene",
                cuboids: [
                  {
                    id: "layer-2d",
                    name: "2D Chart",
                    center: [0, 0, 0],
                    size: [200, 1, 100],
                    color: [0, 0.5, 1],
                    widgetConfig: {
                      tBarScripts: [
                        {
                          id: "s-2d",
                          name: "2d-check",
                          hook: "mounted",
                          enabled: true,
                          code: `local E = {}\nfunction E:mounted()\n  Extension.set_param("ext2d", "2d:" .. self.element.id)\nend\nreturn E`,
                        },
                      ],
                    },
                  },
                ],
                extensions: [
                  applyTwinExtensionHook(
                    {
                      id: "e-mounted",
                      name: "mounted",
                      enabled: true,
                      code: `local E = {}\nfunction E:mounted()\n  local inst = self.element:get_mounted_instance()\n  Extension.set_param("ext3d", "mounted:" .. tostring(inst ~= nil))\nend\nfunction E:ready()\n  Extension.set_param("ext3dReady", "ready")\nend\nreturn E`,
                    },
                    "mounted",
                  ),
                ],
              },
            },
            {
              id: "b2",
              name: "Board 2",
              scene: { view: "board", cuboids: [] },
            },
          ],
        },
        "b1",
        {
          luaWorkerFactory: createLuaWorker,
          onScriptError: (err) => {
            scriptErrors.push(err instanceof Error ? err.message : String(err))
          },
        },
      )

      try {
        const deadline = Date.now() + 8_000
        while (
          Date.now() < deadline &&
          !player.getParams().some((p) => p.key === "ext3dReady")
        ) {
          await new Promise((r) => setTimeout(r, 15))
        }

        assert.equal(player.getParams().find((p) => p.key === "ext2d")?.value, "2d:layer-2d")
        assert.equal(player.getParams().find((p) => p.key === "ext3d")?.value, "mounted:true")
        assert.equal(player.getParams().find((p) => p.key === "ext3dReady")?.value, "ready")
        assert.equal(scriptErrors.length, 0)

        player.setParam("filter", "a")
        assert.equal(player.getParams().find((p) => p.key === "filter")?.value, "a")

        player.selectBoard("b2")
        assert.equal(player.activeBoardId, "b2")
      } finally {
        hostProto.init = prevTestInit
        player.dispose()
      }
    })
  })
})

describe("M4.3 Workstream 4: Chart3D Adapter & Standalone Publish Site", () => {
  it("translates Shanhaibi 3D pie and bar option keys through kitWidgetToChartState into DTCH", () => {
    const pieState = kitWidgetToChartState({
      type: "widget.echarts.pie3",
      options: {
        label: true,
        "label-position": "outside",
        "label-font": { size: 15, family: "monospace", color: "#fef08a" },
        "label-text-type": "percent",
        "label-decimal-places": 1,
        "label-newline": false,
        "label-auto-align": true,
        "label-auto-line": true,
        "label-auto-vertical-distance": 16,
        "label-auto-horizontal-distance": 24,
        "label-center-distance": 80,
        "label-line-width": 2,
        "label-line-first-length": 12,
        "label-line-second-length": 50,
      },
    })
    assert.ok(pieState)
    const pieBytes = encodeChartSnapshot({
      id: "kit-pie3",
      name: "Pie3D",
      color: "#1087e4",
      chart: pieState,
    })
    const pieSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(pieBytes)).unpack()
    assert.equal(pieSnap.style?.pie3dLabelAutoAlign, true)
    assert.equal(pieSnap.style?.pie3dLabelAutoLine, true)
    assert.equal(pieSnap.style?.pie3dLabelAutoVerticalDistance, 16)
    assert.equal(pieSnap.style?.pie3dLabelAutoHorizontalDistance, 24)
    assert.equal(pieSnap.style?.pie3dLabelFormat, AxisValueFormat.Percent)
    assert.equal(pieSnap.style?.labelFont, ChartFont.Monospace)
    assert.equal(pieSnap.style?.labelMultiline, false)
    assert.equal(pieSnap.style?.pie3dCenterDist, 80)

    const barState = kitWidgetToChartState({
      type: "widget.echarts.column3",
      options: {
        label: true,
        "label-font": { size: 13, family: "思源黑体", color: "#ffffff" },
        "label-color-mode": "follow",
        "zero-removal": true,
        "label-text-type": "percent",
        "label-offset-x": 4,
        "label-vertical-offset": -10,
        "series-shape-type-column-3d": "cylinder",
      },
    })
    assert.ok(barState)
    const barBytes = encodeChartSnapshot({
      id: "kit-col3",
      name: "Col3D",
      color: "#1087e4",
      chart: barState,
    })
    const barSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(barBytes)).unpack()
    assert.equal(barSnap.style?.labelFont, ChartFont.Cjk)
    assert.equal(barSnap.style?.labelColorMode, true)
    assert.equal(barSnap.style?.hideZeroLabels, true)
    assert.equal(barSnap.style?.labelFormat, AxisValueFormat.Percent)
    assert.equal(barSnap.style?.labelOffsetX, 4)
    assert.equal(barSnap.style?.labelOffsetY, -10)
    assert.equal(barSnap.style?.bar3dShape, Bar3dShape.Cylinder)
  })

  it("includes guestMode badge/logout, manual DTPJ refresh, and cloud dropdown listeners in publish/site without React/Vite", () => {
    const siteDir = path.resolve(process.cwd(), "backend\u200c/publish/site")
    const html = fs.readFileSync(path.join(siteDir, "index.html"), "utf8")
    const mainJs = fs.readFileSync(path.join(siteDir, "main.js"), "utf8")

    assert.ok(html.includes('class="guest-badge"'))
    assert.ok(html.includes('class="bar-btn guest-logout-btn"'))
    assert.ok(mainJs.includes("deployment.guestMode === true"))
    assert.ok(mainJs.includes("loadProjectBySlug(slug)"))
    assert.ok(mainJs.includes("dt:cloud-settings-changed"))
    assert.ok(mainJs.includes("onCloudQualityChange"))
    assert.ok(mainJs.includes("onCloudResolutionChange"))
    assert.ok(mainJs.includes("onCloudAspectChange"))
    assert.equal(/\breact\b|\bvite\b|\bshadcn\b/i.test(mainJs), false)
  })
})

describe("M4.3 Remediation Regressions: Custom-Event 3D Dispatch & E8 Empty Marker Items", () => {
  it("dispatches custom-event rules from board.scene.interactions and embedded 3d-whaletwin layer.twinScene.interactions in publishedBoard.ts", () => {
    const calls: unknown[][] = []
    const hostProto = TwinCanvasHost.prototype as unknown as {
      update: (input: TwinDocumentInput, wire?: unknown) => void
      selectMarker: (slotId: string, markerId: string) => boolean
      deselectMarker: (slotId: string, markerId: string) => boolean
      focusMarkerView: (slotId: string, markerId: string, dur?: number) => boolean
      setActiveCamera: (cameraId: string) => void
      flyToCameraPreset: (cameraId: string, presetId: string, dur: number) => void
      switchNodeState: (slotId: string, nodeId: string, stateName: string) => boolean
    }
    const orig = {
      update: hostProto.update,
      selectMarker: hostProto.selectMarker,
      deselectMarker: hostProto.deselectMarker,
      focusMarkerView: hostProto.focusMarkerView,
      setActiveCamera: hostProto.setActiveCamera,
      flyToCameraPreset: hostProto.flyToCameraPreset,
      switchNodeState: hostProto.switchNodeState,
    }
    hostProto.update = () => {}
    hostProto.selectMarker = (slotId, markerId) => {
      calls.push(["selectMarker", slotId, markerId])
      return true
    }
    hostProto.deselectMarker = (slotId, markerId) => {
      calls.push(["deselectMarker", slotId, markerId])
      return true
    }
    hostProto.focusMarkerView = (slotId, markerId, dur) => {
      calls.push(["focusMarkerView", slotId, markerId, dur])
      return true
    }
    hostProto.setActiveCamera = (cameraId) => {
      calls.push(["setActiveCamera", cameraId])
    }
    hostProto.flyToCameraPreset = (cameraId, presetId, dur) => {
      calls.push(["flyToCameraPreset", cameraId, presetId, dur])
    }
    hostProto.switchNodeState = (slotId, nodeId, stateName) => {
      calls.push(["switchNodeState", slotId, nodeId, stateName])
      return true
    }

    try {
      withDomStub(() => {
        const player = mountPublishedProject(
          buildMockCanvas(),
          {
            id: "proj-custom-3d",
            name: "3D Custom Event Runtime",
            boards: [
              {
                id: "b-scene",
                name: "3D Scene",
                scene: {
                  view: "scene",
                  cuboids: [],
                  interactions: [
                    {
                      id: "r-scene-state",
                      enabled: true,
                      trigger: "custom-event",
                      eventName: "scene:alarm",
                      targetNodeId: "node-a",
                      action: "switch-state",
                      target: "__self__",
                      targetStateId: "alarm",
                      delayMs: 0,
                    },
                    {
                      id: "r-scene-cam",
                      enabled: true,
                      trigger: "custom-event",
                      eventName: "scene:alarm",
                      targetNodeId: "node-a",
                      action: "switch-camera",
                      target: "cam-main::overview",
                      delayMs: 0,
                    },
                    {
                      id: "r-scene-param",
                      enabled: true,
                      trigger: "custom-event",
                      eventName: "scene:alarm",
                      targetNodeId: "node-a",
                      action: "update-param",
                      target: "__board__",
                      actionPayload: "lastNode={:payload.row.nodeName}",
                      delayMs: 0,
                    },
                  ],
                },
              },
              {
                id: "b-embedded",
                name: "2D Board With 3D Twin",
                scene: {
                  view: "board",
                  cuboids: [
                    {
                      id: "whale-slot-1",
                      name: "鲸孪生",
                      presetId: "3d-whaletwin",
                      center: [0, 0, 0],
                      size: [400, 1, 300],
                      color: [0, 0, 0],
                      twinScene: {
                        schemaVersion: 2,
                        view: "scene",
                        cuboids: [],
                        interactions: [
                          {
                            id: "r-twin-marker",
                            enabled: true,
                            trigger: "custom-event",
                            eventName: "twin:focus",
                            targetNodeId: "mk-node",
                            action: "select-marker",
                            target: "__board__",
                            actionPayload: "mk-7",
                            delayMs: 0,
                          },
                          {
                            id: "r-twin-state",
                            enabled: true,
                            trigger: "custom-event",
                            eventName: "twin:focus",
                            targetNodeId: "pump-1",
                            action: "switch-state",
                            target: "__self__",
                            targetStateId: "running",
                            delayMs: 0,
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
          "b-scene",
        )

        const win = (globalThis as unknown as { window: Window }).window
        win.dispatchEvent(
          new CustomEvent("dt:dev-event", {
            detail: { eventName: "scene:alarm", payload: { nodeName: "A1" } },
          }),
        )

        assert.ok(
          calls.some((c) => c[0] === "switchNodeState" && c[1] === "" && c[2] === "node-a" && c[3] === "alarm"),
          `Expected scene custom-event switchNodeState, got ${JSON.stringify(calls)}`,
        )
        assert.ok(
          calls.some((c) => c[0] === "flyToCameraPreset" && c[1] === "cam-main" && c[2] === "overview"),
          `Expected scene custom-event flyToCameraPreset, got ${JSON.stringify(calls)}`,
        )
        assert.equal(player.getParams().find((p) => p.key === "lastNode")?.value, "A1")

        calls.length = 0
        player.selectBoard("b-embedded")
        win.dispatchEvent(
          new CustomEvent("dt:interaction-event", {
            detail: { eventName: "twin:focus", layerId: "__board__" },
          }),
        )

        assert.ok(
          calls.some((c) => c[0] === "selectMarker" && c[1] === "whale-slot-1" && c[2] === "mk-7"),
          `Expected embedded twinScene selectMarker on whale-slot-1, got ${JSON.stringify(calls)}`,
        )
        assert.ok(
          calls.some((c) => c[0] === "switchNodeState" && c[1] === "whale-slot-1" && c[2] === "pump-1" && c[3] === "running"),
          `Expected embedded twinScene switchNodeState on whale-slot-1, got ${JSON.stringify(calls)}`,
        )

        player.dispose()
      })
    } finally {
      Object.assign(hostProto, orig)
    }
  })

  it("detects duplicate mark-key and Chinese commas in extraRowsByNode when marker.props.items is empty [] or undefined", () => {
    const emptyItemsDoc: TwinSceneDocument = {
      schemaVersion: 2,
      nodes: [
        {
          id: "mk-empty-items",
          name: "EmptyItemsMarker",
          kind: "marker",
          props: { items: [] },
        },
        {
          id: "mk-undef-items",
          name: "UndefItemsMarker",
          kind: "marker",
        },
      ],
    }

    const extraRowsByNode = new Map<string, Array<Record<string, unknown>>>([
      [
        "mk-empty-items",
        [
          { "mark-key": "dup-k", position: "10，20，30" },
          { "mark-key": "dup-k", position: "11,21,31" },
        ],
      ],
      [
        "mk-undef-items",
        [
          { key: "u-dup", "coordinate-data": "1，2，3" },
          { key: "u-dup", "coordinate-data": "4,5,6" },
        ],
      ],
    ])

    const diags = validateTwinPlottingE8(emptyItemsDoc, extraRowsByNode)
    assert.equal(
      diags.filter((d) => d.nodeId === "mk-empty-items" && d.code === "duplicateMarkerKey").length,
      1,
    )
    assert.equal(
      diags.filter((d) => d.nodeId === "mk-empty-items" && d.code === "chineseComma").length,
      1,
    )
    assert.equal(
      diags.filter((d) => d.nodeId === "mk-undef-items" && d.code === "duplicateMarkerKey").length,
      1,
    )
    assert.equal(
      diags.filter((d) => d.nodeId === "mk-undef-items" && d.code === "chineseComma").length,
      1,
    )
  })
})

describe("M4.3 R3 Remediation Regressions", () => {
  it("preserves targetNodeId and slotId on embedded 3d-whaletwin DTEV rules in createPublished3dDtevDispatcher and mountPublishedProject", () => {
    assert.equal(twinInteractionRuleToLayerRule, canonicalTwinInteractionRuleToLayerRule)
    const convertedState = twinInteractionRuleToLayerRule(
      {
        id: "dtev-switch",
        enabled: true,
        trigger: "objectClick",
        targetNodeId: "pump-1",
        action: "switch-state",
        target: "__self__",
        targetStateId: "alarm",
        delayMs: 0,
      },
      "whale-slot-1",
    )
    assert.equal(convertedState.target, "whale-slot-1::pump-1")

    const convertedSceneSentinel = twinInteractionRuleToLayerRule(
      {
        id: "dtev-scene-sentinel",
        enabled: true,
        trigger: "objectClick",
        targetNodeId: "__scene__",
        action: "switch-state",
        target: "__self__",
        targetStateId: "night",
        delayMs: 0,
      },
      "whale-slot-1",
    )
    assert.equal(convertedSceneSentinel.target, "whale-slot-1")

    const dispatchedRules: Array<{ ruleId: string; target: string; action: string }> = []
    const dispatcher = createPublished3dDtevDispatcher({
      getSceneContext: () => ({
        twinScene: {
          schemaVersion: 2,
          view: "scene",
          nodes: [
            {
              id: "pump-1",
              name: "Pump 1",
              kind: "gltfModel",
              popup: { enabled: true, panelUid: "popup-pump-1", mode: "2dFollow", showMode: "click" },
            },
          ],
          interactions: [
            {
              id: "r-emb-state",
              enabled: true,
              trigger: "objectClick",
              targetNodeId: "pump-1",
              action: "switch-state",
              target: "__self__",
              targetStateId: "running",
              delayMs: 0,
            },
            {
              id: "r-emb-select-mk",
              enabled: true,
              trigger: "objectClick",
              targetNodeId: "pump-1",
              action: "select-marker",
              target: "__board__",
              actionPayload: "mk-1",
              delayMs: 0,
            },
            {
              id: "r-emb-deselect-mk",
              enabled: true,
              trigger: "objectClick",
              targetNodeId: "pump-1",
              action: "deselect-marker",
              target: "__board__",
              actionPayload: "",
              delayMs: 0,
            },
            {
              id: "r-emb-view-mk",
              enabled: true,
              trigger: "objectClick",
              targetNodeId: "pump-1",
              action: "switch-marker-view",
              target: "__self__",
              actionPayload: "mk-1",
              delayMs: 0,
            },
            {
              id: "r-emb-cam",
              enabled: true,
              trigger: "objectClick",
              targetNodeId: "pump-1",
              action: "switch-camera",
              target: "cam-2",
              actionPayload: "preset-a",
              delayMs: 0,
            },
            {
              id: "r-emb-popup",
              enabled: true,
              trigger: "objectClick",
              targetNodeId: "pump-1",
              action: "control-popup",
              target: "__self__",
              actionPayload: "open",
              delayMs: 0,
            },
            {
              id: "r-emb-param",
              enabled: true,
              trigger: "objectClick",
              targetNodeId: "pump-1",
              action: "update-param",
              target: "__board__",
              actionPayload: "pickedNode={:payload.row.nodeId}",
              delayMs: 0,
            },
          ],
        },
        unstrippedLayer: {
          id: "whale-slot-1",
          name: "鲸孪生",
          presetId: "3d-whaletwin",
          center: [0, 0, 0],
          size: [400, 1, 300],
          color: [0, 0, 0],
          twinScene: { schemaVersion: 2, view: "scene", cuboids: [] },
        },
        layerRows: [],
      }),
      runLayerRules: () => {},
      runTwinRule: (rule, payload) => {
        dispatchedRules.push({ ruleId: rule.id, target: rule.target, action: rule.action })
        executeChartInteractionAction(rule, payload, {})
      },
      controlPopup: () => {},
      dispatchWindowEvent: () => {},
    })

    const res = dispatcher({
      type: "objectClicked",
      layerId: "whale-slot-1",
      nodeId: "pump-1",
      hitPoint: [0, 0, 0],
      button: 0,
    })
    assert.equal(res.matchedTwinRules, 7)
    assert.equal(dispatchedRules.find((r) => r.ruleId === "r-emb-state")?.target, "whale-slot-1::pump-1")
    assert.equal(dispatchedRules.find((r) => r.ruleId === "r-emb-select-mk")?.target, "whale-slot-1::mk-1")
    assert.equal(dispatchedRules.find((r) => r.ruleId === "r-emb-deselect-mk")?.target, "whale-slot-1::")
    assert.equal(dispatchedRules.find((r) => r.ruleId === "r-emb-view-mk")?.target, "whale-slot-1::mk-1")
    assert.equal(dispatchedRules.find((r) => r.ruleId === "r-emb-cam")?.target, "cam-2")
    assert.equal(dispatchedRules.find((r) => r.ruleId === "r-emb-popup")?.target, "popup-pump-1")

    // End-to-end mountPublishedProject check: DTEV objectClicked -> host.switchNodeState("whale-slot-1", "pump-1", "running")
    const hostProto = TwinCanvasHost.prototype as unknown as {
      update: (input: TwinDocumentInput, wire?: unknown) => void
      switchNodeState: (slotId: string, nodeId: string, stateName: string) => boolean
      selectMarker: (slotId: string, markerId: string) => boolean
      deselectMarker: (slotId: string, markerId: string) => boolean
      focusMarkerView: (slotId: string, markerId: string, dur?: number) => boolean
      flyToCameraPreset: (cameraId: string, presetId: string, dur: number) => void
    }
    const orig = {
      update: hostProto.update,
      switchNodeState: hostProto.switchNodeState,
      selectMarker: hostProto.selectMarker,
      deselectMarker: hostProto.deselectMarker,
      focusMarkerView: hostProto.focusMarkerView,
      flyToCameraPreset: hostProto.flyToCameraPreset,
    }
    const calls: unknown[][] = []
    hostProto.update = () => {}
    hostProto.switchNodeState = (slotId, nodeId, stateName) => {
      calls.push(["switchNodeState", slotId, nodeId, stateName])
      return true
    }
    hostProto.selectMarker = (slotId, markerId) => {
      calls.push(["selectMarker", slotId, markerId])
      return true
    }
    hostProto.deselectMarker = (slotId, markerId) => {
      calls.push(["deselectMarker", slotId, markerId])
      return true
    }
    hostProto.focusMarkerView = (slotId, markerId, dur) => {
      calls.push(["focusMarkerView", slotId, markerId, dur])
      return true
    }
    hostProto.flyToCameraPreset = (cameraId, presetId, dur) => {
      calls.push(["flyToCameraPreset", cameraId, presetId, dur])
    }

    try {
      withDomStub(() => {
        let capturedListener: ((ev: unknown) => void) | undefined
        const innerOrigInit = (TwinCanvasHost.prototype as unknown as { init: (...args: unknown[]) => unknown }).init
        ;(TwinCanvasHost.prototype as unknown as { init: (...args: unknown[]) => unknown }).init = function () {
          capturedListener = (this as unknown as { onEvent?: (ev: unknown) => void }).onEvent
          return Promise.resolve()
        }
        try {
          const player = mountPublishedProject(buildMockCanvas(), {
            id: "proj-dtev-r3",
            name: "DTEV R3",
            boards: [
              {
                id: "b-main",
                name: "Board",
                scene: {
                  view: "board",
                  cuboids: [
                    {
                      id: "whale-slot-1",
                      name: "鲸孪生",
                      presetId: "3d-whaletwin",
                      center: [0, 0, 0],
                      size: [400, 1, 300],
                      color: [0, 0, 0],
                      twinScene: {
                        schemaVersion: 2,
                        view: "scene",
                        cuboids: [],
                        interactions: [
                          {
                            id: "dtev-pump-state",
                            enabled: true,
                            trigger: "objectClick",
                            targetNodeId: "pump-1",
                            action: "switch-state",
                            target: "__self__",
                            targetStateId: "alarm",
                            delayMs: 0,
                          },
                          {
                            id: "dtev-pump-param",
                            enabled: true,
                            trigger: "objectClick",
                            targetNodeId: "pump-1",
                            action: "update-param",
                            target: "__board__",
                            actionPayload: "pickedNode={:payload.row.nodeId}",
                            delayMs: 0,
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          })
          assert.ok(capturedListener)
          capturedListener!({
            type: "objectClicked",
            layerId: "whale-slot-1",
            nodeId: "pump-1",
            hitPoint: [1, 2, 3],
            button: 0,
          })
          assert.ok(
            calls.some(
              (c) =>
                c[0] === "switchNodeState" &&
                c[1] === "whale-slot-1" &&
                c[2] === "pump-1" &&
                c[3] === "alarm",
            ),
            `Expected switchNodeState("whale-slot-1", "pump-1", "alarm"), got ${JSON.stringify(calls)}`,
          )
          assert.equal(player.getParams().find((p) => p.key === "pickedNode")?.value, "pump-1")
          player.dispose()
        } finally {
          ;(TwinCanvasHost.prototype as unknown as { init: (...args: unknown[]) => unknown }).init = innerOrigInit
        }
      })
    } finally {
      Object.assign(hostProto, orig)
    }
  })

  it("does not rewrite __scene__ or __all__ sentinel targetNodeId into slot::__scene__ in publishedBoard runCustomEventRules", () => {
    const calls: unknown[][] = []
    const hostProto = TwinCanvasHost.prototype as unknown as {
      update: (input: TwinDocumentInput, wire?: unknown) => void
      switchNodeState: (slotId: string, nodeId: string, stateName: string) => boolean
    }
    const orig = {
      update: hostProto.update,
      switchNodeState: hostProto.switchNodeState,
    }
    hostProto.update = () => {}
    hostProto.switchNodeState = (slotId, nodeId, stateName) => {
      calls.push(["switchNodeState", slotId, nodeId, stateName])
      return true
    }

    try {
      withDomStub(() => {
        const player = mountPublishedProject(buildMockCanvas(), {
          id: "proj-sentinel-r3",
          name: "Sentinel R3",
          boards: [
            {
              id: "b-emb",
              name: "Embedded",
              scene: {
                view: "board",
                cuboids: [
                  {
                    id: "whale-slot-1",
                    name: "鲸孪生",
                    presetId: "3d-whaletwin",
                    center: [0, 0, 0],
                    size: [400, 1, 300],
                    color: [0, 0, 0],
                    twinScene: {
                      schemaVersion: 2,
                      view: "scene",
                      cuboids: [],
                      interactions: [
                        {
                          id: "r-scene-sentinel",
                          enabled: true,
                          trigger: "custom-event",
                          eventName: "evt-scene-scope",
                          targetNodeId: "__scene__",
                          action: "switch-state",
                          target: "__self__",
                          targetStateId: "state-2",
                          delayMs: 0,
                        },
                        {
                          id: "r-all-sentinel",
                          enabled: true,
                          trigger: "custom-event",
                          eventName: "evt-all-scope",
                          targetNodeId: "__all__",
                          action: "switch-state",
                          target: "__self__",
                          targetStateId: "state-3",
                          delayMs: 0,
                        },
                      ],
                    },
                  },
                ],
              },
            },
            {
              id: "b-root",
              name: "RootScene",
              scene: {
                view: "scene",
                cuboids: [],
                interactions: [
                  {
                    id: "r-root-scene-sentinel",
                    enabled: true,
                    trigger: "custom-event",
                    eventName: "evt-root-scene",
                    targetNodeId: "__scene__",
                    action: "switch-state",
                    target: "__self__",
                    targetStateId: "night",
                    delayMs: 0,
                  },
                ],
              },
            },
          ],
        })

        const win = (globalThis as unknown as { window: Window }).window
        win.dispatchEvent(new CustomEvent("dt:dev-event", { detail: { eventName: "evt-scene-scope" } }))
        assert.equal(calls.length, 0, `Must not call switchNodeState for __scene__: ${JSON.stringify(calls)}`)
        assert.equal(player.getEffectiveStateMode("whale-slot-1"), "state-2")

        win.dispatchEvent(new CustomEvent("dt:dev-event", { detail: { eventName: "evt-all-scope" } }))
        assert.equal(calls.length, 0, `Must not call switchNodeState for __all__: ${JSON.stringify(calls)}`)
        assert.equal(player.getEffectiveStateMode("whale-slot-1"), "state-3")

        player.selectBoard("b-root")
        win.dispatchEvent(new CustomEvent("dt:dev-event", { detail: { eventName: "evt-root-scene" } }))
        assert.equal(calls.length, 0, `Must not call switchNodeState for root __scene__: ${JSON.stringify(calls)}`)
        assert.equal(player.getEffectiveStateMode(), "night")

        player.dispose()
      })
    } finally {
      Object.assign(hostProto, orig)
    }
  })

  it("uses row['mark-key'] fallback in applyTwinDataBindings and validates extraRowsByNode even when marker.props.items is non-empty", () => {
    const doc: TwinSceneDocument = {
      schemaVersion: 2,
      nodes: [
        {
          id: "mk-bound",
          name: "BoundMarker",
          kind: "marker",
          props: { items: [] },
        },
      ],
      dataBindings: [
        {
          id: "db-mk",
          targetNodeId: "mk-bound",
          mode: "space",
          sourceId: "ds-mk",
          fieldMap: { coord: "coordinate-data" },
        },
      ],
    }

    const resolvedTablesBySourceId = new Map<string, ResolvedTable[]>([
      [
        "ds-mk",
        [
          {
            id: "t1",
            name: "t1",
            columns: ["mark-key", "name", "coordinate-data"],
            columnTypes: {},
            rows: [
              { "mark-key": "dup-mk", name: "A", "coordinate-data": "10，20，30" },
              { "mark-key": "dup-mk", name: "B", "coordinate-data": "11,21,31" },
            ],
          },
        ],
      ],
    ])

    const res = applyTwinDataBindings(doc, { resolvedTablesBySourceId })
    const items = res.doc.nodes![0]!.props!.items as Array<Record<string, unknown>>
    assert.deepEqual(
      items.map((it) => it.key),
      ["dup-mk", "dup-mk"],
    )
    assert.equal(
      res.diagnostics.filter((d) => d.nodeId === "mk-bound" && d.code === "chineseComma").length,
      1,
    )
    assert.equal(
      res.diagnostics.filter((d) => d.nodeId === "mk-bound" && d.code === "duplicateMarkerKey").length,
      1,
    )

    // Static non-empty marker.props.items + extraRowsByNode duplicate mark-key must also be flagged
    const staticWithExtraDoc: TwinSceneDocument = {
      schemaVersion: 2,
      nodes: [
        {
          id: "mk-static-plus-extra",
          name: "StaticPlusExtra",
          kind: "marker",
          props: {
            items: [{ key: "static-1", name: "Static 1", position: [0, 0, 0] }],
          },
        },
      ],
    }
    const extraRows = new Map<string, Array<Record<string, unknown>>>([
      [
        "mk-static-plus-extra",
        [
          { "mark-key": "extra-dup", position: "1,2,3" },
          { "mark-key": "extra-dup", position: "4,5,6" },
        ],
      ],
    ])
    const staticDiags = validateTwinPlottingE8(staticWithExtraDoc, extraRows)
    assert.equal(
      staticDiags.filter(
        (d) => d.nodeId === "mk-static-plus-extra" && d.code === "duplicateMarkerKey",
      ).length,
      1,
    )
  })
})
