import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Builder } from "flatbuffers"

import {
  DTEV_TRIGGER_ALIASES,
  createPublished3dDtevDispatcher,
  isTwin3dDtevEvent,
  matchTwin3dInteractionRules,
} from "@/charts/publishedBoard"
import { CanvasEventSnapshot, EventKind } from "@/lib/generated/canvas-event/canvas_event"
import {
  LayerInteractions,
  PLAYABLE_LAYER_ACTIONS,
  parseFlyToActionTarget,
  parseFlyToDurationSec,
  twinInteractionRuleToLayerRule,
} from "@/lib/layerInteractions"
import {
  TwinCanvasHost,
  decodeCanvasEvent,
  executeChartInteractionAction,
  type TwinDocumentInput,
} from "@/lib/twinRenderer"
import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import type { TwinCameraDef, TwinSceneNode } from "@/lib/twinSceneTypes"

function buildDtevMarkerClickedBytes(layerId: string, nodeId: string, markerId: string): Uint8Array {
  const builder = new Builder(256)
  const lid = builder.createString(layerId)
  const nid = builder.createString(nodeId)
  const mid = builder.createString(markerId)
  const mkey = builder.createString(markerId)
  CanvasEventSnapshot.startCanvasEventSnapshot(builder)
  CanvasEventSnapshot.addKind(builder, EventKind.MarkerClicked)
  CanvasEventSnapshot.addLayerId(builder, lid)
  CanvasEventSnapshot.addNodeId(builder, nid)
  CanvasEventSnapshot.addMarkerId(builder, mid)
  CanvasEventSnapshot.addMarkerKey(builder, mkey)
  CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
    builder,
    CanvasEventSnapshot.endCanvasEventSnapshot(builder),
  )
  return builder.asUint8Array().slice()
}

describe("M6 Tier-3 T3-03 Interaction Dispatch, fly-to & update-param", () => {
  it("parses fly-to durations cleanly from key=value strings, plain numeric ms/sec, and fallback", () => {
    assert.equal(parseFlyToDurationSec("durationMs=400"), 0.4)
    assert.equal(parseFlyToDurationSec("durationMs=450"), 0.45)
    assert.equal(parseFlyToDurationSec("durationSec=1.2"), 1.2)
    assert.equal(parseFlyToDurationSec("duration=0.8"), 0.8)
    assert.equal(parseFlyToDurationSec("400"), 0.4)
    assert.equal(parseFlyToDurationSec("1.5"), 1.5)
    assert.equal(parseFlyToDurationSec("500ms"), 0.5)
    assert.equal(parseFlyToDurationSec("2s"), 2)
    assert.equal(parseFlyToDurationSec(""), 0.6)
    assert.equal(parseFlyToDurationSec("invalid-duration"), 0.6)
    assert.equal(parseFlyToDurationSec("-10"), 0.6)
  })

  it("executes fly-to for marker/node targets and camera/preset targets in executeChartInteractionAction", () => {
    const calls: string[] = []
    const cameras: TwinCameraDef[] = [
      {
        id: "cam-main",
        name: "主相机",
        kind: "arcRotate",
        pose: { position: [12, 9, 14], target: [0, 0.7, 0] },
        presets: [
          {
            id: "preset-b1",
            name: "B1视角",
            position: [5.5, 4.0, 5.5],
            target: [2.5, 1.5, 0.2],
            durationSec: 0.4,
          },
        ],
      },
    ]
    const nodes: TwinSceneNode[] = [
      {
        id: "marker-b1",
        name: "B1 研发中心标记",
        kind: "marker",
        position: [2.5, 2.2, 0.2],
      },
    ]
    const embeddedLayer = {
      id: "whaletwin-main",
      name: "鲸孪生",
      center: [0, 0, 0],
      size: [800, 1, 500],
      color: [0, 0, 0],
      twinScene: {
        schemaVersion: 2,
        cameras,
        nodes,
      },
    } as unknown as EditableLayer

    const callbacks = {
      getLayer: (id: string) => (id === "whaletwin-main" ? embeddedLayer : undefined),
      switchMarkerView: (slotId: string, markerId: string, durationSec?: number) => {
        calls.push(`marker:${slotId}:${markerId}:${durationSec ?? "def"}`)
      },
      switchCamera: (cameraId: string, presetId?: string, durationSec?: number) => {
        calls.push(`camera:${cameraId}:${presetId ?? ""}:${durationSec ?? "def"}`)
      },
    }
    const baseEvent = {
      layerId: "whaletwin-main",
      seriesIndex: 0,
      dataIndex: 0,
      category: "marker-b1-default",
      row: { nodeId: "marker-b1", markerId: "marker-b1-default" },
    }

    const rMarker = executeChartInteractionAction(
      {
        id: "int-b1-fly",
        enabled: true,
        trigger: "markerClicked",
        action: "fly-to",
        target: "marker-b1",
        actionPayload: "durationMs=400",
        delayMs: 0,
      },
      baseEvent,
      callbacks,
    )
    assert.deepEqual(rMarker, { handled: true, action: "fly-to" })

    const rCamColon = executeChartInteractionAction(
      {
        id: "int-cam-colon",
        enabled: true,
        trigger: "markerClicked",
        action: "fly-to",
        target: "cam-main::preset-b1",
        actionPayload: "durationMs=400",
        delayMs: 0,
      },
      baseEvent,
      callbacks,
    )
    assert.deepEqual(rCamColon, { handled: true, action: "fly-to" })

    const rPresetId = executeChartInteractionAction(
      {
        id: "int-preset-id",
        enabled: true,
        trigger: "markerClicked",
        action: "fly-to",
        target: "preset-b1",
        actionPayload: "durationSec=1.2",
        delayMs: 0,
      },
      baseEvent,
      callbacks,
    )
    assert.deepEqual(rPresetId, { handled: true, action: "fly-to" })

    const rCamId = executeChartInteractionAction(
      {
        id: "int-cam-id",
        enabled: true,
        trigger: "markerClicked",
        action: "fly-to",
        target: "cam-main",
        delayMs: 0,
      },
      baseEvent,
      callbacks,
    )
    assert.deepEqual(rCamId, { handled: true, action: "fly-to" })

    assert.deepEqual(calls, [
      "marker:whaletwin-main:marker-b1:0.4",
      "camera:cam-main:preset-b1:0.4",
      "camera:cam-main:preset-b1:1.2",
      "camera:cam-main::0.6",
    ])
  })

  it("fixes update-param to use rule.target as paramKey and actionPayload as paramVal when concrete target is provided", () => {
    const updated: Array<[string, string]> = []
    const callbacks = {
      updateParam: (key: string, value: string) => {
        updated.push([key, value])
      },
    }
    const baseEvent = {
      layerId: "whaletwin-main",
      seriesIndex: 0,
      dataIndex: 0,
      category: "marker-b1-default",
      row: { stationCode: "ST-01" },
    }

    // T3-03 pattern: target="building", actionPayload="B1"
    executeChartInteractionAction(
      {
        id: "int-b1-param",
        enabled: true,
        trigger: "markerClicked",
        action: "update-param",
        target: "building",
        actionPayload: "B1",
        delayMs: 0,
      },
      baseEvent,
      callbacks,
    )

    // T3-04 pattern: target="selectedBuilding", actionPayload="核心主楼"
    executeChartInteractionAction(
      {
        id: "int-obj-param",
        enabled: true,
        trigger: "objectClicked",
        action: "update-param",
        target: "selectedBuilding",
        actionPayload: "核心主楼",
        delayMs: 0,
      },
      baseEvent,
      callbacks,
    )

    // Concrete target with empty payload falls back to event.category
    executeChartInteractionAction(
      {
        id: "int-empty-payload",
        enabled: true,
        trigger: "markerClicked",
        action: "update-param",
        target: "building",
        actionPayload: "",
        delayMs: 0,
      },
      baseEvent,
      callbacks,
    )

    // Concrete target with {:payload.*} template
    executeChartInteractionAction(
      {
        id: "int-tpl-payload",
        enabled: true,
        trigger: "markerClicked",
        action: "update-param",
        target: "station",
        actionPayload: "{:payload.row.stationCode}",
        delayMs: 0,
      },
      baseEvent,
      callbacks,
    )

    // Existing sentinel target + key=value and legacy key-in-payload behavior remain intact
    executeChartInteractionAction(
      {
        id: "int-kv",
        enabled: true,
        trigger: "click",
        action: "update-param",
        target: "__board__",
        actionPayload: "zone=north",
        delayMs: 0,
      },
      baseEvent,
      callbacks,
    )
    executeChartInteractionAction(
      {
        id: "int-legacy",
        enabled: true,
        trigger: "click",
        action: "update-param",
        target: "__self__",
        actionPayload: "legacyKey",
        delayMs: 0,
      },
      baseEvent,
      callbacks,
    )

    assert.deepEqual(updated, [
      ["building", "B1"],
      ["selectedBuilding", "核心主楼"],
      ["building", "marker-b1-default"],
      ["station", "ST-01"],
      ["zone", "north"],
      ["legacyKey", "marker-b1-default"],
    ])
  })

  it("handles fly-to and update-param consistently in twinInteractionRuleToLayerRule and LayerInteractions.run", () => {
    assert.ok(PLAYABLE_LAYER_ACTIONS.includes("fly-to"))

    const cameras: TwinCameraDef[] = [
      {
        id: "cam-main",
        name: "Main",
        kind: "arcRotate",
        pose: { position: [12, 9, 14], target: [0, 0.7, 0] },
        presets: [
          {
            id: "preset-b1",
            name: "B1",
            position: [5, 4, 5],
            target: [2, 1, 0],
            durationSec: 0.4,
          },
        ],
      },
    ]

    const markerFlyRule = twinInteractionRuleToLayerRule(
      {
        id: "int-b1-fly",
        enabled: true,
        trigger: "markerClicked",
        targetNodeId: "marker-b1",
        action: "fly-to",
        target: "marker-b1",
        actionPayload: "durationMs=400",
        delayMs: 0,
      },
      "whaletwin-main",
      [{ id: "marker-b1", name: "B1", kind: "marker" }],
      cameras,
    )
    assert.equal(markerFlyRule.target, "marker-b1")

    const selfFlyRule = twinInteractionRuleToLayerRule(
      {
        id: "int-self-fly",
        enabled: true,
        trigger: "markerClicked",
        targetNodeId: "marker-b1",
        action: "fly-to",
        target: "__self__",
        actionPayload: "durationMs=400",
        delayMs: 0,
      },
      "whaletwin-main",
      [{ id: "marker-b1", name: "B1", kind: "marker" }],
      cameras,
    )
    assert.equal(selfFlyRule.target, "marker-b1")

    const presetFlyRule = twinInteractionRuleToLayerRule(
      {
        id: "int-preset-fly",
        enabled: true,
        trigger: "markerClicked",
        action: "fly-to",
        target: "preset-b1",
        actionPayload: "durationMs=500",
        delayMs: 0,
      },
      "whaletwin-main",
      [],
      cameras,
    )
    assert.equal(presetFlyRule.target, "cam-main::preset-b1")

    const parsedSlotMarker = parseFlyToActionTarget(
      { target: "whaletwin-main::marker-b1", actionPayload: "durationMs=400" },
      {
        twinCameras: cameras,
        resolveSlotLayer: (id) => id === "whaletwin-main",
      },
    )
    assert.deepEqual(parsedSlotMarker, {
      kind: "marker",
      slotId: "whaletwin-main",
      markerId: "marker-b1",
      durationSec: 0.4,
    })

    const doc: TwinDocumentInput = {
      mode: "published",
      activeBoard: {
        id: "board-1",
        name: "Board",
        scene: {
          view: "board",
          cuboids: [
            {
              id: "whaletwin-main",
              name: "鲸孪生",
              center: [0, 0, 0],
              size: [800, 1, 500],
              color: [0, 0, 0],
              twinScene: {
                schemaVersion: 2,
                cameras,
                nodes: [{ id: "marker-b1", name: "B1", kind: "marker" }],
              },
              interactions: [
                {
                  id: "li-fly-marker",
                  enabled: true,
                  trigger: "click",
                  action: "fly-to",
                  target: "marker-b1",
                  actionPayload: "durationMs=400",
                  delayMs: 0,
                } as InteractionRule,
                {
                  id: "li-fly-cam",
                  enabled: true,
                  trigger: "click",
                  action: "fly-to",
                  target: "cam-main::preset-b1",
                  actionPayload: "durationSec=1.2",
                  delayMs: 0,
                } as InteractionRule,
                {
                  id: "li-param",
                  enabled: true,
                  trigger: "click",
                  action: "update-param",
                  target: "building",
                  actionPayload: "B1",
                  delayMs: 0,
                } as InteractionRule,
              ],
            },
          ],
        },
      },
    }

    const li = new LayerInteractions()
    const runRes = li.run(doc, "whaletwin-main", "click")
    assert.deepEqual(runRes.effects, [
      { type: "switchMarkerView", slotId: "whaletwin-main", markerId: "marker-b1", durationSec: 0.4 },
      { type: "switchCamera", cameraId: "cam-main", presetId: "preset-b1", durationSec: 1.2 },
      { type: "updateParam", key: "building", value: "B1" },
    ])
  })

  it("dispatches binary MarkerClicked DTEV through publishedBoard to fly-to, control-popup, and update-param, and keeps objectClicked/markerClicked aliasing consistent on marker nodes", async () => {
    assert.ok(DTEV_TRIGGER_ALIASES.markerClicked.includes("markerClicked"))
    assert.ok(DTEV_TRIGGER_ALIASES.markerClicked.includes("objectClicked"))
    assert.ok(DTEV_TRIGGER_ALIASES.markerClicked.includes("object-click"))

    const nodes: TwinSceneNode[] = [
      {
        id: "marker-b1",
        name: "B1 研发中心标记",
        kind: "marker",
        position: [2.5, 2.2, 0.2],
        popup: { enabled: true, mode: "3dFollow" },
      },
      {
        id: "bldg-b1",
        name: "B1 研发大楼",
        kind: "primitive",
        position: [2.5, 1.0, 0.2],
      },
    ]
    const twinScene = {
      schemaVersion: 2,
      view: "scene" as const,
      cameras: [
        {
          id: "cam-main",
          name: "鸟瞰相机",
          kind: "arcRotate" as const,
          pose: { position: [12, 9, 14] as [number, number, number], target: [0, 0.7, 0] as [number, number, number] },
        },
      ],
      nodes,
      interactions: [
        {
          id: "int-b1-fly",
          enabled: true,
          trigger: "markerClicked",
          targetNodeId: "marker-b1",
          action: "fly-to",
          target: "marker-b1",
          actionPayload: "durationMs=400",
          delayMs: 0,
        },
        {
          id: "int-b1-popup",
          enabled: true,
          trigger: "markerClicked",
          targetNodeId: "marker-b1",
          action: "control-popup",
          target: "marker-b1",
          delayMs: 0,
        },
        {
          id: "int-b1-param",
          enabled: true,
          trigger: "markerClicked",
          targetNodeId: "marker-b1",
          action: "update-param",
          target: "building",
          actionPayload: "B1",
          delayMs: 0,
        },
      ],
    }

    // ObjectClicked on a marker node aliases markerClicked, whereas ObjectClicked on a primitive node does NOT
    assert.equal(
      matchTwin3dInteractionRules(
        twinScene.interactions,
        { type: "objectClicked", layerId: "whaletwin-main", nodeId: "marker-b1" },
        nodes,
      ).length,
      3,
    )
    assert.equal(
      matchTwin3dInteractionRules(
        [
          {
            id: "any-marker",
            enabled: true,
            trigger: "markerClicked",
            action: "update-param",
            target: "building",
            actionPayload: "B1",
            delayMs: 0,
          },
        ],
        { type: "objectClicked", layerId: "whaletwin-main", nodeId: "bldg-b1" },
        nodes,
      ).length,
      0,
    )

    const switchMarkerCalls: Array<[string, string, number | undefined]> = []
    const updatedParams: Array<[string, string]> = []
    let popupOpen = false
    let popupToggleCount = 0

    const embeddedLayer = {
      id: "whaletwin-main",
      name: "鲸孪生",
      presetId: "3d-whaletwin",
      center: [0, 0, 0],
      size: [800, 1, 500],
      color: [0, 0, 0],
      twinScene,
    } as unknown as EditableLayer

    const dispatcher = createPublished3dDtevDispatcher({
      getSceneContext: () => ({
        twinScene,
        unstrippedLayer: embeddedLayer,
        layerRows: [],
      }),
      runLayerRules: () => {},
      runTwinRule: (rule, payload) => {
        executeChartInteractionAction(rule, payload, {
          getLayer: (id) => (id === "whaletwin-main" ? embeddedLayer : undefined),
          switchMarkerView: (slotId, markerId, dur) => {
            switchMarkerCalls.push([slotId, markerId, dur])
          },
          controlPopup: (_targetId, mode) => {
            popupToggleCount += 1
            popupOpen = mode === "open" ? true : mode === "close" ? false : !popupOpen
          },
          updateParam: (k, v) => {
            updatedParams.push([k, v])
          },
        })
      },
      controlPopup: () => {},
      dispatchWindowEvent: () => {},
    })

    // Decode real FlatBuffers DTEV MarkerClicked packet
    const bytes = buildDtevMarkerClickedBytes("whaletwin-main", "marker-b1", "marker-b1-default")
    const decoded = decodeCanvasEvent(bytes)
    assert.ok(decoded && isTwin3dDtevEvent(decoded) && decoded.type === "markerClicked")

    const res = dispatcher(decoded)
    assert.equal(res.matchedTwinRules, 3)
    assert.deepEqual(switchMarkerCalls, [["whaletwin-main", "marker-b1", 0.4]])
    assert.deepEqual(updatedParams, [["building", "B1"]])
    assert.equal(popupToggleCount, 1)
    assert.equal(popupOpen, true)

    // Wait a microtask, then simulate engine-rs emitting ObjectClicked + MarkerClicked in the same frame batch
    await Promise.resolve()
    popupOpen = false
    popupToggleCount = 0
    switchMarkerCalls.length = 0
    updatedParams.length = 0

    dispatcher({
      type: "objectClicked",
      layerId: "whaletwin-main",
      nodeId: "marker-b1",
      hitPoint: [2.5, 2.2, 0.2],
      button: 0,
    })
    dispatcher(decoded)

    assert.equal(popupToggleCount, 1, "Control-popup toggle must fire once, not open+close in same click batch")
    assert.equal(popupOpen, true)
    assert.deepEqual(switchMarkerCalls, [["whaletwin-main", "marker-b1", 0.4]])
    assert.deepEqual(updatedParams, [["building", "B1"]])
  })

  it("toggles embedded twinScene 3D node visibility in LayerInteractions.run (preview mode parity)", () => {
    const runtime = new LayerInteractions()
    const input = {
      mode: "preview",
      activeBoard: {
        id: "board-day",
        name: "白模日景",
        scene: {
          cuboids: [
            {
              id: "vp-day",
              twinScene: {
                nodes: [{ id: "fx-hud-blur", name: "blur", kind: "transformGroup", visible: true }],
              },
            },
            {
              id: "hud-card",
              hidden: false,
            },
            {
              id: "tb-hud",
              interactions: [
                {
                  id: "r-card",
                  enabled: true,
                  trigger: "click",
                  action: "toggle-layer",
                  target: "hud-card",
                  order: "parallel",
                  delayMs: 0,
                },
                {
                  id: "r-blur",
                  enabled: true,
                  trigger: "click",
                  action: "toggle-layer",
                  target: "fx-hud-blur",
                  order: "parallel",
                  delayMs: 0,
                },
              ],
            },
          ],
        },
      },
    } as unknown as TwinDocumentInput

    const first = runtime.run(input, "tb-hud", "click")
    assert.equal(first.changed, true)
    const applied1 = runtime.apply(input)
    const vp1 = applied1.activeBoard.scene.cuboids?.find((c) => c.id === "vp-day")
    const card1 = applied1.activeBoard.scene.cuboids?.find((c) => c.id === "hud-card")
    assert.equal(card1?.hidden, true)
    assert.equal(vp1?.twinScene?.nodes?.[0]?.visible, false)

    const second = runtime.run(input, "tb-hud", "click")
    assert.equal(second.changed, true)
    const applied2 = runtime.apply(input)
    const vp2 = applied2.activeBoard.scene.cuboids?.find((c) => c.id === "vp-day")
    const card2 = applied2.activeBoard.scene.cuboids?.find((c) => c.id === "hud-card")
    assert.equal(card2?.hidden, false)
    assert.equal(vp2?.twinScene?.nodes?.[0]?.visible, true)
  })

  it("schedules sequential camera-preset-flyto delayMs in TwinCanvasHost and cancels queued stops on immediate flyTo", async () => {
    const host = Object.create(TwinCanvasHost.prototype) as unknown as {
      disposed: boolean
      pendingInput: TwinDocumentInput | undefined
      layerInteractions: LayerInteractions
      interactionEpoch: number
      activeInteractionDelayTimers: Set<ReturnType<typeof setTimeout>>
      activeCameraDelayTimers: Set<ReturnType<typeof setTimeout>>
      flyToCameraPreset: (cam: string, preset: string, dur: number, easing?: string) => void
      setActiveCamera: (cam: string) => void
      redraw: () => void
      runLayerInteraction: (layerId: string, trigger: string, testRule?: InteractionRule) => void
      clearPendingInteractionDelayTimers: () => void
    }
    const calls: string[] = []
    host.disposed = false
    host.layerInteractions = new LayerInteractions()
    host.interactionEpoch = 0
    host.activeInteractionDelayTimers = new Set()
    host.activeCameraDelayTimers = new Set()
    host.redraw = () => {}
    host.flyToCameraPreset = (_cam, preset) => calls.push(preset)
    host.setActiveCamera = (cam) => calls.push(`cam:${cam}`)
    host.pendingInput = {
      mode: "preview",
      activeBoard: {
        id: "board-dark",
        name: "暗色全景",
        scene: {
          cuboids: [
            {
              id: "tb-tour",
              interactions: [
                {
                  id: "t0",
                  enabled: true,
                  trigger: "click",
                  action: "camera-preset-flyto",
                  target: "cam-main::preset-0",
                  order: "sequential",
                  delayMs: 0,
                },
                {
                  id: "t1",
                  enabled: true,
                  trigger: "click",
                  action: "camera-preset-flyto",
                  target: "cam-main::preset-1",
                  order: "sequential",
                  delayMs: 35,
                },
                {
                  id: "t2",
                  enabled: true,
                  trigger: "click",
                  action: "camera-preset-flyto",
                  target: "cam-main::preset-2",
                  order: "sequential",
                  delayMs: 35,
                },
              ],
            },
            {
              id: "tb-home",
              interactions: [
                {
                  id: "h0",
                  enabled: true,
                  trigger: "click",
                  action: "camera-preset-flyto",
                  target: "cam-main::preset-hero",
                  order: "parallel",
                  delayMs: 0,
                },
              ],
            },
          ],
        },
      },
    } as unknown as TwinDocumentInput

    host.runLayerInteraction("tb-tour", "click")
    await new Promise((r) => setTimeout(r, 15))
    assert.deepEqual(calls, ["preset-0"], "tour must not fire all stops synchronously")
    await new Promise((r) => setTimeout(r, 40))
    assert.deepEqual(calls, ["preset-0", "preset-1"], "second stop fires after delayMs")

    // Clicking tb-home cancels queued `preset-2`.
    host.runLayerInteraction("tb-home", "click")
    await new Promise((r) => setTimeout(r, 70))
    assert.deepEqual(calls, ["preset-0", "preset-1", "preset-hero"])
    assert.equal(host.activeCameraDelayTimers.size, 0)
    host.clearPendingInteractionDelayTimers()
  })
})
