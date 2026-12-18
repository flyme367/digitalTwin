import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Builder } from "flatbuffers"

import {
  createPublished3dDtevDispatcher,
  isTwin3dDtevEvent,
  matchTwin3dInteractionRules,
  resolveTwinPopupTransition,
} from "@/charts/publishedBoard"
import { dispatchEditorViewport3dDtevEvent } from "@/components/EditorViewport"
import { CanvasEventSnapshot, EventKind } from "@/lib/generated/canvas-event/canvas_event"
import type { EditableScene } from "@/lib/editorTypes"
import { decodeCanvasEvent, type TwinCanvasEvent } from "@/lib/twinRenderer"

function buildDtevBytes(fill: (b: Builder) => void): Uint8Array {
  const builder = new Builder(256)
  fill(builder)
  return builder.asUint8Array().slice()
}

function makeTestTwinScene(): EditableScene {
  return {
    view: "scene",
    schemaVersion: 2,
    nodes: [
      {
        id: "mk-cluster",
        name: "传感器标绘",
        kind: "marker",
        position: [0, 0, 0],
        popup: {
          enabled: true,
          panelUid: "popup-default",
          mode: "2dFollow",
          size: [280, 160],
          offset: [0, 2, 0],
          showMode: "click",
          syncHoverClick: false,
        },
        props: {
          items: [
            { key: "sensor-1", name: "1号传感", popupPanelUid: "popup-sensor-1" },
            { key: "sensor-2", name: "2号传感" },
          ],
        },
      },
      {
        id: "hover-node",
        name: "悬停对象",
        kind: "primitive",
        position: [4, 0, 0],
        popup: {
          enabled: true,
          panelUid: "popup-hover",
          mode: "3dFollow",
          size: [240, 120],
          offset: [0, 1.5, 0],
          showMode: "hover",
          syncHoverClick: false,
        },
      },
      {
        id: "fixed-node",
        name: "固定弹窗对象",
        kind: "polygon",
        position: [-4, 0, 0],
        popup: {
          enabled: true,
          panelUid: "popup-fixed",
          mode: "2dFixed",
          size: [300, 180],
          offset: [0, 0, 0],
          showMode: "all",
          syncHoverClick: false,
        },
      },
    ],
    interactions: [
      {
        id: "r-obj-click",
        enabled: true,
        trigger: "objectClick",
        targetNodeId: "hover-node",
        action: "switch-state",
        target: "twin-board-layer",
        targetStateId: "alarm",
        delayMs: 0,
      },
      {
        id: "r-dist-near",
        enabled: true,
        trigger: "distanceNear",
        targetNodeId: "mk-cluster",
        action: "show-layer",
        target: "hud-detail-layer",
        delayMs: 0,
      },
      {
        id: "r-dist-far",
        enabled: true,
        trigger: "distanceFar",
        targetNodeId: "mk-cluster",
        action: "hide-layer",
        target: "hud-detail-layer",
        delayMs: 0,
      },
      {
        id: "r-frustum-enter",
        enabled: true,
        trigger: "frustumEnter",
        targetNodeId: "fixed-node",
        action: "control-popup",
        target: "popup-fixed",
        actionPayload: "open",
        delayMs: 0,
      },
      {
        id: "r-frustum-exit",
        enabled: true,
        trigger: "frustumExit",
        targetNodeId: "fixed-node",
        action: "control-popup",
        target: "popup-fixed",
        actionPayload: "close",
        delayMs: 0,
      },
    ],
    cuboids: [
      {
        id: "hud-detail-layer",
        name: "详情面板",
        center: [0, 0, 0],
        size: [2, 1, 1],
        color: [1, 1, 1],
        hidden: true,
      },
      {
        id: "twin-board-layer",
        name: "孪生图层",
        center: [0, 0, 0],
        size: [10, 1, 8],
        color: [0.2, 0.3, 0.4],
        interactions: [
          {
            id: "lr-marker-select",
            enabled: true,
            trigger: "markerSelect",
            action: "toggle-layer",
            target: "hud-detail-layer",
            delayMs: 0,
          },
        ],
      },
    ],
  }
}

describe("M3.4 Plotting & DTEV 3D Trigger / Popup Dispatch", () => {
  it("dispatches all 14 DTEV event types in EditorViewport", () => {
    const scene = makeTestTwinScene()
    const customEvents: Array<{ name: string; detail: unknown }> = []
    const selectedHistory: string[][] = []
    const popupCalls: Array<[string, string | undefined]> = []
    const stateSwitches: Array<[string, string | undefined]> = []
    const visChanges: Array<[string, boolean]> = []
    const openPopups = new Map<string, boolean>()

    const all14: TwinCanvasEvent[] = [
      { type: "layerSelected", layerId: "twin-board-layer", nodeId: "mk-cluster", ids: ["mk-cluster"] },
      { type: "objectClicked", layerId: "twin-board-layer", nodeId: "hover-node", hitPoint: [1, 2, 3], button: 0 },
      { type: "objectHoverEnter", layerId: "twin-board-layer", nodeId: "hover-node" },
      { type: "objectHoverLeave", layerId: "twin-board-layer", nodeId: "hover-node" },
      { type: "markerClicked", layerId: "twin-board-layer", nodeId: "mk-cluster", markerId: "sensor-1", markerKey: "sensor-1" },
      { type: "markerSelected", layerId: "twin-board-layer", nodeId: "mk-cluster", markerId: "sensor-1", markerKey: "sensor-1" },
      { type: "markerDeselected", layerId: "twin-board-layer", nodeId: "mk-cluster", markerId: "sensor-1", markerKey: "sensor-1" },
      { type: "distanceNear", layerId: "twin-board-layer", nodeId: "mk-cluster", distanceM: 12.4 },
      { type: "distanceFar", layerId: "twin-board-layer", nodeId: "mk-cluster", distanceM: 150.0 },
      { type: "frustumEnter", layerId: "twin-board-layer", nodeId: "fixed-node" },
      { type: "frustumExit", layerId: "twin-board-layer", nodeId: "fixed-node" },
      { type: "presetViewReached", cameraId: "cam-main", presetId: "preset-1" },
      { type: "walkPatrolFinished", cameraId: "cam-walk" },
      { type: "pointerLockChanged", cameraId: "cam-fps", locked: true },
    ]

    for (const evt of all14) {
      const handled = dispatchEditorViewport3dDtevEvent(evt, {
        scene,
        isBoard: false,
        onSelectIds: (ids) => selectedHistory.push(ids),
        onControlPopup: (targetId, payload) => popupCalls.push([targetId, payload]),
        onSwitchState: (stateId, targetId) => stateSwitches.push([stateId, targetId]),
        onToggleLayerVisibility: (id, hidden) => visChanges.push([id, hidden]),
        openPopups,
        dispatchWindowEvent: (name, detail) => customEvents.push({ name, detail }),
      })
      assert.equal(handled, true, `Expected EditorViewport to handle ${evt.type}`)
    }

    assert.equal(customEvents.length, 14)
    assert.deepEqual(
      customEvents.map((e) => e.name),
      [
        "dt:layer-selected",
        "dt:object-clicked",
        "dt:object-hover-enter",
        "dt:object-hover-leave",
        "dt:marker-clicked",
        "dt:marker-selected",
        "dt:marker-deselected",
        "dt:distance-near",
        "dt:distance-far",
        "dt:frustum-enter",
        "dt:frustum-exit",
        "dt:preset-view-reached",
        "dt:walk-patrol-finished",
        "dt:pointer-lock-changed",
      ],
    )
    assert.deepEqual(selectedHistory, [["mk-cluster"]])
    assert.deepEqual(stateSwitches, [["alarm", "twin-board-layer"]])
    assert.ok(visChanges.some(([id, hidden]) => id === "hud-detail-layer" && hidden === false))
    assert.ok(visChanges.some(([id, hidden]) => id === "hud-detail-layer" && hidden === true))
    assert.ok(popupCalls.some(([id, mode]) => id === "popup-hover" && mode === "open"))
    assert.ok(popupCalls.some(([id, mode]) => id === "popup-hover" && mode === "close"))
    assert.ok(popupCalls.some(([id, mode]) => id === "popup-sensor-1" && mode === "open"))
    assert.ok(popupCalls.some(([id, mode]) => id === "popup-sensor-1" && mode === "close"))
    assert.ok(popupCalls.some(([id, mode]) => id === "popup-fixed" && mode === "open"))
    assert.ok(popupCalls.some(([id, mode]) => id === "popup-fixed" && mode === "close"))
  })

  it("handles all 11 3D DTEV events in publishedBoard, matching twin & unstripped layer rules and TwoDFollow/TwoDFixed/ThreeDFollow popups", () => {
    const scene = makeTestTwinScene()
    const twinRulesExecuted: string[] = []
    const layerRulesExecuted: string[] = []
    const popupControlCalls: Array<[string, string | undefined]> = []
    const dispatchedCustom: string[] = []

    const dispatcher = createPublished3dDtevDispatcher({
      getSceneContext: (layerId) => ({
        twinScene: scene,
        unstrippedLayer: scene.cuboids?.find((l) => l.id === layerId) as never,
        layerRows: [],
      }),
      runLayerRules: (rules) => {
        for (const r of rules) layerRulesExecuted.push(r.id)
      },
      runTwinRule: (rule) => {
        twinRulesExecuted.push(rule.id)
      },
      controlPopup: (targetId, payload) => {
        popupControlCalls.push([targetId, payload])
      },
      dispatchWindowEvent: (name) => {
        dispatchedCustom.push(name)
      },
    })

    // Decode binary DTEV FlatBuffers packets for ALL 11 3D DTEV variants -> published dispatch
    const encodedEvents: Uint8Array[] = [
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("mk-cluster")
        const id0 = b.createString("mk-cluster")
        const idsVec = CanvasEventSnapshot.createIdsVector(b, [id0])
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.LayerSelected)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addIds(b, idsVec)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("hover-node")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.ObjectClicked)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("hover-node")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.ObjectHoverEnter)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("hover-node")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.ObjectHoverLeave)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("mk-cluster")
        const mid = b.createString("sensor-1")
        const mkey = b.createString("sensor-1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.MarkerClicked)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addMarkerId(b, mid)
        CanvasEventSnapshot.addMarkerKey(b, mkey)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("mk-cluster")
        const mid = b.createString("sensor-1")
        const mkey = b.createString("sensor-1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.MarkerSelected)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addMarkerId(b, mid)
        CanvasEventSnapshot.addMarkerKey(b, mkey)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("mk-cluster")
        const mid = b.createString("sensor-1")
        const mkey = b.createString("sensor-1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.MarkerDeselected)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addMarkerId(b, mid)
        CanvasEventSnapshot.addMarkerKey(b, mkey)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("mk-cluster")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.DistanceNear)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addDistanceM(b, 8.5)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("mk-cluster")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.DistanceFar)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addDistanceM(b, 140.0)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("fixed-node")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.FrustumEnter)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
      buildDtevBytes((b) => {
        const lid = b.createString("twin-board-layer")
        const nid = b.createString("fixed-node")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.FrustumExit)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(
          b,
          CanvasEventSnapshot.endCanvasEventSnapshot(b),
        )
      }),
    ]

    const results = encodedEvents.map((bytes) => {
      const decoded = decodeCanvasEvent(bytes)
      assert.ok(decoded && isTwin3dDtevEvent(decoded))
      return dispatcher(decoded)
    })

    // MarkerSelected matched unstripped layer rule
    assert.equal(results[5]?.matchedLayerRules, 1)
    assert.deepEqual(layerRulesExecuted, ["lr-marker-select"])
    assert.equal(results[5]?.popupTransition?.panelUid, "popup-sensor-1")
    assert.equal(results[5]?.popupTransition?.mode, "2dFollow")
    assert.equal(results[5]?.popupTransition?.open, true)
    assert.equal(results[6]?.popupTransition?.open, false)
    // ObjectHoverEnter/Leave on hover-node
    assert.equal(results[2]?.popupTransition?.panelUid, "popup-hover")
    assert.equal(results[2]?.popupTransition?.mode, "3dFollow")
    assert.equal(results[2]?.popupTransition?.open, true)
    assert.equal(results[3]?.popupTransition?.open, false)
    // FrustumEnter/Exit on fixed-node
    assert.equal(results[9]?.matchedTwinRules, 1)
    assert.equal(results[9]?.popupTransition?.mode, "2dFixed")
    assert.equal(results[9]?.popupTransition?.open, true)
    assert.equal(results[10]?.popupTransition?.open, true) // showMode: "all" stays open

    assert.deepEqual(twinRulesExecuted, [
      "r-obj-click",
      "r-dist-near",
      "r-dist-far",
      "r-frustum-enter",
      "r-frustum-exit",
    ])
    assert.ok(popupControlCalls.some(([id, act]) => id === "popup-sensor-1" && act === "open"))
    assert.ok(popupControlCalls.some(([id, act]) => id === "popup-sensor-1" && act === "close"))
    assert.ok(popupControlCalls.some(([id, act]) => id === "popup-hover" && act === "open"))
    assert.ok(popupControlCalls.some(([id, act]) => id === "popup-fixed" && act === "open"))
    assert.deepEqual(dispatchedCustom, [
      "dt:layer-selected",
      "dt:object-clicked",
      "dt:object-hover-enter",
      "dt:object-hover-leave",
      "dt:marker-clicked",
      "dt:marker-selected",
      "dt:marker-deselected",
      "dt:distance-near",
      "dt:distance-far",
      "dt:frustum-enter",
      "dt:frustum-exit",
    ])
  })

  it("matches TwinInteractionRule aliases and resolves syncHoverClick popup state", () => {
    const scene = makeTestTwinScene()
    const rules = matchTwin3dInteractionRules(scene.interactions, {
      type: "distanceNear",
      layerId: "",
      nodeId: "mk-cluster",
      distanceM: 5,
    })
    assert.equal(rules.length, 1)
    assert.equal(rules[0]?.id, "r-dist-near")

    const openState = new Map<string, boolean>()
    const syncNodes = [
      {
        id: "sync-node",
        name: "Sync",
        kind: "marker" as const,
        popup: {
          enabled: true,
          panelUid: "popup-sync",
          mode: "2dFollow" as const,
          size: [200, 100] as [number, number],
          offset: [0, 1, 0] as [number, number, number],
          showMode: "click" as const,
          syncHoverClick: true,
        },
      },
    ]
    const hoverOpens = resolveTwinPopupTransition(
      syncNodes,
      { type: "objectHoverEnter", layerId: "", nodeId: "sync-node" },
      openState,
    )
    assert.equal(hoverOpens?.open, true)
    assert.equal(hoverOpens?.panelUid, "popup-sync")
  })

  it("normalizes default-show in EditorViewport and prevents markerClicked close or k1->k2 popup flap", () => {
    const scene: EditableScene = {
      view: "scene",
      schemaVersion: 2,
      nodes: [
        {
          id: "default-show-node",
          name: "Default Show",
          kind: "marker",
          popup: {
            enabled: true,
            panelUid: "popup-default-show",
            mode: "2dFollow",
            size: [240, 140],
            offset: [0, 1, 0],
            showMode: "default-show" as never,
            syncHoverClick: false,
          },
        },
        {
          id: "shared-cluster",
          name: "Shared Panel Cluster",
          kind: "marker",
          popup: {
            enabled: true,
            panelUid: "popup-shared",
            mode: "2dFollow",
            size: [240, 140],
            offset: [0, 1, 0],
            showMode: "click",
            syncHoverClick: false,
          },
          props: {
            items: [{ key: "k1" }, { key: "k2" }],
          },
        },
      ],
      cuboids: [],
    }

    const viewportPopups: Array<[string, string | undefined]> = []
    const viewportOpenMap = new Map<string, boolean>()
    const viewportActiveMarkers = new Map<string, string>()

    // 1) "default-show" opens even on objectHoverLeave (treated as "all")
    dispatchEditorViewport3dDtevEvent(
      { type: "objectHoverLeave", layerId: "", nodeId: "default-show-node" },
      {
        scene,
        isBoard: false,
        onControlPopup: (id, payload) => viewportPopups.push([id, payload]),
        openPopups: viewportOpenMap,
        activeMarkerByPanel: viewportActiveMarkers,
        dispatchWindowEvent: () => {},
      },
    )
    assert.deepEqual(viewportPopups, [["popup-default-show", "open"]])

    // 2) Clicking an already-selected marker when cancel-click-enable=false emits only markerClicked;
    //    must keep popup open rather than toggling to close.
    const pubCalls: Array<[string, string | undefined]> = []
    const pubDispatcher = createPublished3dDtevDispatcher({
      getSceneContext: () => ({ twinScene: scene, layerRows: [] }),
      runLayerRules: () => {},
      runTwinRule: () => {},
      controlPopup: (id, payload) => pubCalls.push([id, payload]),
      dispatchWindowEvent: () => {},
    })
    pubDispatcher({ type: "markerSelected", layerId: "", nodeId: "shared-cluster", markerId: "k1", markerKey: "k1" })
    pubDispatcher({ type: "markerClicked", layerId: "", nodeId: "shared-cluster", markerId: "k1", markerKey: "k1" })
    assert.deepEqual(pubCalls, [
      ["popup-shared", "open"],
      ["popup-shared", "open"],
    ])

    // 3) Switching k1 -> k2 sharing popup-shared (markerClicked(k2), markerDeselected(k1), markerSelected(k2))
    //    must NOT emit close flap.
    pubCalls.length = 0
    pubDispatcher({ type: "markerClicked", layerId: "", nodeId: "shared-cluster", markerId: "k2", markerKey: "k2" })
    pubDispatcher({ type: "markerDeselected", layerId: "", nodeId: "shared-cluster", markerId: "k1", markerKey: "k1" })
    pubDispatcher({ type: "markerSelected", layerId: "", nodeId: "shared-cluster", markerId: "k2", markerKey: "k2" })
    assert.ok(
      !pubCalls.some(([, act]) => act === "close"),
      `Expected zero close flap on k1->k2 shared panel switch, got: ${JSON.stringify(pubCalls)}`,
    )

    // Same in EditorViewport: k1 -> k2 switch does not close, then clicking k2 again with cancel-click-enable=true closes.
    viewportPopups.length = 0
    const sendVp = (evt: TwinCanvasEvent) =>
      dispatchEditorViewport3dDtevEvent(evt, {
        scene,
        isBoard: false,
        onControlPopup: (id, payload) => viewportPopups.push([id, payload]),
        openPopups: viewportOpenMap,
        activeMarkerByPanel: viewportActiveMarkers,
        dispatchWindowEvent: () => {},
      })
    sendVp({ type: "markerSelected", layerId: "", nodeId: "shared-cluster", markerId: "k1", markerKey: "k1" })
    sendVp({ type: "markerClicked", layerId: "", nodeId: "shared-cluster", markerId: "k1", markerKey: "k1" })
    sendVp({ type: "markerClicked", layerId: "", nodeId: "shared-cluster", markerId: "k2", markerKey: "k2" })
    sendVp({ type: "markerDeselected", layerId: "", nodeId: "shared-cluster", markerId: "k1", markerKey: "k1" })
    sendVp({ type: "markerSelected", layerId: "", nodeId: "shared-cluster", markerId: "k2", markerKey: "k2" })
    assert.ok(!viewportPopups.some(([, act]) => act === "close"))
    sendVp({ type: "markerClicked", layerId: "", nodeId: "shared-cluster", markerId: "k2", markerKey: "k2" })
    sendVp({ type: "markerDeselected", layerId: "", nodeId: "shared-cluster", markerId: "k2", markerKey: "k2" })
    assert.equal(viewportPopups.at(-1)?.[1], "close")
  })
})
