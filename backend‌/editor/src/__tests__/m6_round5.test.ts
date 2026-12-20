import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"

import { shouldCaptureViewportPointer } from "@/components/EditorViewport"
import {
  dispatchPreviewCustomEventRules,
  isHostSyncedForPreviewBoard,
  type PreviewHostSyncRecord,
} from "@/components/ProjectPreview"
import type { EditableLayer } from "@/lib/editorTypes"
import type { Scene } from "@/lib/projects"
import { serializeCanvasDocument, type TwinCanvasHost } from "@/lib/twinRenderer"
import {
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"
import {
  decodeCanvasDocumentToBoard,
  decodeTwinNodePayload,
  encodeTwinNodePayload,
} from "@/lib/twinSceneWire"

const editorRoot = path.resolve(import.meta.dirname, "../..")

function makeTwinDoc(overrides?: Partial<TwinSceneDocument>): TwinSceneDocument {
  return {
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [],
    materials: [],
    nodes: [],
    interactions: [],
    dataBindings: [],
    extensions: [],
    ...overrides,
  }
}

describe("M6 Round 5 editor fixes", () => {
  it("T1-10-03 & T1-12-04: twinSceneWire defaults selectSpeed/resetSpeed to 5 and round-trips LayerNode.nodeExt state colors via FlatBuffers", () => {
    const [payloadType, payload] = encodeTwinNodePayload("layerAnimation", {
      targetBuildingId: "bldg-1",
      selectMode: "verticalLift",
    })
    const decodedPayload = decodeTwinNodePayload(payloadType, payload)
    assert.equal(decodedPayload.selectSpeed, 5)
    assert.equal(decodedPayload.resetSpeed, 5)
    assert.equal(decodedPayload.selectDistance, 5)

    const [customType, customPayload] = encodeTwinNodePayload("layerAnimation", {
      targetBuildingId: "bldg-1",
      selectSpeed: 2,
      resetSpeed: 8,
    })
    const decodedCustom = decodeTwinNodePayload(customType, customPayload)
    assert.equal(decodedCustom.selectSpeed, 2)
    assert.equal(decodedCustom.resetSpeed, 8)

    const officeTower: EditableLayer = {
      id: "office-tower-a",
      name: "办公塔楼 A",
      center: [0, 4, 0],
      size: [6, 8, 6],
      color: [0.6, 0.7, 0.8],
      nodeExt: {
        "state:state-1:color": "#00ffaa",
        "state:state-1:opacity": 0.45,
      },
    }

    const { snapshot } = serializeCanvasDocument({
      mode: "preview",
      activeBoard: {
        id: "board-park",
        name: "园区沙盘",
        scene: {
          view: "board",
          cuboids: [
            {
              id: "whaletwin-main",
              name: "鲸孪生 · 园区沙盘",
              presetId: "3d-whaletwin-park",
              center: [0, 0, 0],
              size: [1920, 1, 1080],
              color: [0.1, 0.1, 0.15],
              twinScene: {
                ...makeTwinDoc({
                  nodes: [
                    {
                      id: "layer-anim-1",
                      name: "分层动画",
                      kind: "layerAnimation",
                      visible: true,
                      position: [0, 0, 0],
                      props: { targetBuildingId: "office-tower-a" },
                    },
                  ],
                }),
                view: "scene",
                cuboids: [officeTower],
              },
            },
          ],
        },
      },
    })

    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const wrapper = decoded.scene.cuboids?.find((c) => c.id === "whaletwin-main")
    assert.ok(wrapper?.twinScene)
    const rtAnim = wrapper.twinScene.nodes?.find((n) => n.id === "layer-anim-1")
    assert.equal(rtAnim?.props?.selectSpeed, 5)
    assert.equal(rtAnim?.props?.resetSpeed, 5)

    const rtTower = wrapper.twinScene.cuboids?.find((c) => c.id === "office-tower-a")
    assert.ok(rtTower?.nodeExt)
    assert.equal(rtTower.nodeExt["state:state-1:color"], "#00ffaa")
    assert.ok(Math.abs(Number(rtTower.nodeExt["state:state-1:opacity"]) - 0.45) < 1e-4)
  })

  it("T1-12-02 & T1-10-03: EditorViewport guards setPointerCapture against button === 2 when board === true in previewActive", () => {
    assert.equal(shouldCaptureViewportPointer(0, true), true)
    assert.equal(shouldCaptureViewportPointer(1, true), true)
    assert.equal(shouldCaptureViewportPointer(2, true), false)
    assert.equal(shouldCaptureViewportPointer(0, false), true)
    assert.equal(shouldCaptureViewportPointer(1, false), true)
    assert.equal(shouldCaptureViewportPointer(2, false), true)

    const viewportSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    const matches = viewportSrc.match(/shouldCaptureViewportPointer\(event\.button,\s*board\)/g) ?? []
    assert.equal(matches.length, 2)
  })

  it("T1-12-04: ProjectPreview syncs host.update before mounted/ready hooks and dispatches switchNodeState for board.layers cuboids", () => {
    const hostA = { id: "host-a" } as unknown as TwinCanvasHost
    const hostB = { id: "host-b" } as unknown as TwinCanvasHost
    const syncedA: PreviewHostSyncRecord = { host: hostA, boardId: "board-1" }

    assert.equal(isHostSyncedForPreviewBoard(null, hostA, "board-1"), false)
    assert.equal(isHostSyncedForPreviewBoard(syncedA, null, "board-1"), false)
    assert.equal(isHostSyncedForPreviewBoard(syncedA, hostB, "board-1"), false)
    assert.equal(isHostSyncedForPreviewBoard(syncedA, hostA, "board-2"), false)
    assert.equal(isHostSyncedForPreviewBoard(syncedA, hostA, "board-1"), true)

    const previewSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/ProjectPreview.tsx"),
      "utf8",
    )
    const devListenerIdx = previewSrc.indexOf('window.addEventListener("dt:dev-event"')
    const hostUpdateIdx = previewSrc.indexOf("host.update(documentInput")
    const syncAssignIdx = previewSrc.indexOf("syncedHostBoardRef.current = { host, boardId: board.id }")
    const mountedIdx = previewSrc.indexOf("!isHostSyncedForPreviewBoard(syncedHostBoardRef.current, host, board.id)")
    const readyIdx = previewSrc.indexOf("extensionBridge.startLifecycle(extScriptIds)")

    assert.ok(devListenerIdx > 0)
    assert.ok(hostUpdateIdx > devListenerIdx)
    assert.ok(syncAssignIdx > hostUpdateIdx)
    assert.ok(mountedIdx > syncAssignIdx)
    assert.ok(readyIdx > mountedIdx)

    const nodeStateCalls: Array<[string, string, string]> = []
    const boardStateCalls: Array<[string, string | undefined]> = []
    const recordBoardState = (stateId: string, targetId?: string) => {
      boardStateCalls.push([stateId, targetId])
    }
    const mockHost = {
      switchNodeState: (slotId: string, nodeId: string, stateName: string) => {
        nodeStateCalls.push([slotId, nodeId, stateName])
        return true
      },
    } as unknown as TwinCanvasHost

    const embeddedParkScene: Scene = {
      view: "board",
      cuboids: [
        {
          id: "whaletwin-main",
          name: "鲸孪生 · 园区沙盘",
          presetId: "3d-whaletwin-park",
          center: [0, 0, 0],
          size: [1920, 1, 1080],
          color: [0.1, 0.1, 0.15],
          twinScene: {
            ...makeTwinDoc({
              interactions: [
                {
                  id: "rule-ext-ready",
                  enabled: true,
                  trigger: "custom-event",
                  eventName: "e2eReadyEvent",
                  action: "switch-state",
                  targetNodeId: "office-tower-a",
                  target: "office-tower-a",
                  targetStateId: "state-1",
                  delayMs: 0,
                },
              ],
            }),
            view: "scene",
            cuboids: [
              {
                id: "office-tower-a",
                name: "办公塔楼 A",
                center: [0, 4, 0],
                size: [6, 8, 6],
                color: [0.6, 0.7, 0.8],
                nodeExt: { "state:state-1:color": "#00ffaa" },
              },
            ],
          },
        },
      ],
    }

    const resEmbedded = dispatchPreviewCustomEventRules(
      { eventName: "e2eReadyEvent", layerId: "whaletwin-main" },
      {
        boardScene: embeddedParkScene,
        orderedBoardIds: ["b1"],
        host: mockHost,
        getLayerEntry: (id) => {
          const found = embeddedParkScene.cuboids?.find((l) => l.id === id)
          return found ? { boardId: "b1", layer: found as EditableLayer } : undefined
        },
        updateLayer: () => {},
        updateKitPopup: () => {},
        updateKitTab: () => {},
        setCarouselPlaying: () => {},
        isCarouselPlaying: () => false,
        navigateBoard: () => {},
        onSwitchState: recordBoardState,
      },
    )
    assert.equal(resEmbedded.matchedCount, 1)
    assert.deepEqual(nodeStateCalls, [["whaletwin-main", "office-tower-a", "state-1"]])
    assert.equal(boardStateCalls.length, 0)

    nodeStateCalls.length = 0
    const direct3dScene: Scene = {
      view: "scene",
      ...makeTwinDoc({
        interactions: [
          {
            id: "rule-ext-ready-direct",
            enabled: true,
            trigger: "custom-event",
            eventName: "e2eReadyEvent",
            action: "switch-state",
            targetNodeId: "office-tower-a",
            target: "office-tower-a",
            targetStateId: "state-1",
            delayMs: 0,
          },
        ],
      }),
      cuboids: [
        {
          id: "office-tower-a",
          name: "办公塔楼 A",
          center: [0, 4, 0],
          size: [6, 8, 6],
          color: [0.6, 0.7, 0.8],
          nodeExt: { "state:state-1:color": "#00ffaa" },
        },
      ],
    }

    const resDirect = dispatchPreviewCustomEventRules(
      { eventName: "e2eReadyEvent", layerId: "__scene__" },
      {
        boardScene: direct3dScene,
        orderedBoardIds: ["b1"],
        host: mockHost,
        getLayerEntry: () => undefined,
        updateLayer: () => {},
        updateKitPopup: () => {},
        updateKitTab: () => {},
        setCarouselPlaying: () => {},
        isCarouselPlaying: () => false,
        navigateBoard: () => {},
        onSwitchState: recordBoardState,
      },
    )
    assert.equal(resDirect.matchedCount, 1)
    assert.deepEqual(nodeStateCalls, [["", "office-tower-a", "state-1"]])
    assert.equal(boardStateCalls.length, 0)
  })
})
