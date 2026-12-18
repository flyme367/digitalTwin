import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"

import {
  applyNodeStateOverridesToScene,
  dispatchPreviewCustomEventRules,
  shouldSyncPreviewDocument,
  uint8ArraysEqual,
} from "@/components/ProjectPreview"
import {
  resolveInitialCameraPose,
  shouldPersistCameraChange,
} from "@/components/SceneEditor"
import type { EditableLayer } from "@/lib/editorTypes"
import type { Scene } from "@/lib/projects"
import {
  TwinCanvasHost,
  serializeCanvasDocument,
  type TwinDocumentInput,
} from "@/lib/twinRenderer"
import {
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"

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

function makeEmbeddedParkScene(): Scene {
  return {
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
              color: [0.2, 0.66, 0.91],
              opacity: 1,
              nodeExt: {
                "state:state-1:color": "#00FFAAFF",
                "state:state-1:opacity": 0.65,
              },
            },
          ],
        },
      },
    ],
  }
}

describe("M6 Round 6 editor fixes", () => {
  it("T1-10-04 & T1-12-04: ProjectPreview skips duplicate host.update when DTCD bytes are unchanged and memoizes SceneEditor previewBoards", () => {
    const makeDocInput = (color: [number, number, number]): TwinDocumentInput => ({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "board-1",
        name: "看板 1",
        scene: {
          view: "board",
          cuboids: [
            {
              id: "tower-a",
              name: "办公塔楼 A",
              center: [0, 0, 0],
              size: [100, 1, 100],
              color,
            },
          ],
        },
      },
      foreboard: null,
      backboard: null,
      selectedIds: [],
      showGrid: false,
      showRulers: false,
      zoom: "fit",
    })

    const hostA = { id: "host-a" } as unknown as TwinCanvasHost
    const hostB = { id: "host-b" } as unknown as TwinCanvasHost

    const snap1 = serializeCanvasDocument(makeDocInput([0.2, 0.66, 0.91])).snapshot
    const snap1Clone = serializeCanvasDocument(makeDocInput([0.2, 0.66, 0.91])).snapshot
    const snap2 = serializeCanvasDocument(makeDocInput([0.0, 1.0, 0.66])).snapshot

    assert.equal(uint8ArraysEqual(snap1, snap1Clone), true)
    assert.equal(uint8ArraysEqual(snap1, snap2), false)

    assert.equal(shouldSyncPreviewDocument(null, hostA, snap1), true)
    assert.equal(shouldSyncPreviewDocument({ host: hostA, snapshot: snap1 }, hostA, snap1Clone), false)
    assert.equal(shouldSyncPreviewDocument({ host: hostA, snapshot: snap1 }, hostB, snap1Clone), true)
    assert.equal(shouldSyncPreviewDocument({ host: hostA, snapshot: snap1 }, hostA, snap2), true)

    const sceneEditorSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.match(
      sceneEditorSrc,
      /const previewBoards = useMemo\(\s*\(\) => toProjectBoards\(boards, foreboard, backboard\),\s*\[boards, foreboard, backboard\]/,
    )
    assert.match(
      sceneEditorSrc,
      /const serializedForeboard = useMemo\(/,
    )
    assert.match(
      sceneEditorSrc,
      /const serializedBackboard = useMemo\(/,
    )
  })

  it("T1-12-04: dispatchPreviewCustomEventRules records 3D switchNodeState override and applyNodeStateOverridesToScene preserves state across DTCD round-trip", () => {
    const baseScene = makeEmbeddedParkScene()
    const recorded: Array<[string, string, string]> = []
    const hostCalls: Array<[string, string, string]> = []
    const mockHost = {
      switchNodeState: (slotId: string, nodeId: string, stateName: string) => {
        hostCalls.push([slotId, nodeId, stateName])
        return true
      },
    } as unknown as TwinCanvasHost

    const res = dispatchPreviewCustomEventRules(
      { eventName: "e2eReadyEvent", layerId: "whaletwin-main" },
      {
        boardScene: baseScene,
        orderedBoardIds: ["board-1"],
        host: mockHost,
        getLayerEntry: (id) => {
          const found = baseScene.cuboids?.find((c) => c.id === id)
          return found ? { boardId: "board-1", layer: found as EditableLayer } : undefined
        },
        updateLayer: () => {},
        updateKitPopup: () => {},
        updateKitTab: () => {},
        setCarouselPlaying: () => {},
        isCarouselPlaying: () => false,
        navigateBoard: () => {},
        onRecordNodeState: (slotId, nodeId, stateName) => {
          recorded.push([slotId, nodeId, stateName])
        },
      },
    )

    assert.equal(res.matchedCount, 1)
    assert.deepEqual(hostCalls, [["whaletwin-main", "office-tower-a", "state-1"]])
    assert.deepEqual(recorded, [["whaletwin-main", "office-tower-a", "state-1"]])

    const overriddenScene = applyNodeStateOverridesToScene(baseScene, {
      "whaletwin-main::office-tower-a": "state-1",
    })
    const { snapshot } = serializeCanvasDocument({
      mode: "preview",
      activeBoard: {
        id: "board-1",
        name: "园区",
        scene: overriddenScene,
      },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const wrapper = decoded.scene.cuboids?.find((c) => c.id === "whaletwin-main")
    const tower = wrapper?.twinScene?.cuboids?.find((c) => c.id === "office-tower-a")
    assert.ok(tower)
    assert.ok(Math.abs(tower.color[0] - 0) < 1e-3)
    assert.ok(Math.abs(tower.color[1] - 1) < 1e-3)
    assert.ok(Math.abs(tower.color[2] - 170 / 255) < 1e-3)
    assert.equal(tower.nodeExt?.activeState, "state-1")

    const revertedScene = applyNodeStateOverridesToScene(baseScene, {
      "whaletwin-main::office-tower-a": "default",
    })
    const revertedTower = revertedScene.cuboids?.[0]?.twinScene?.cuboids?.[0]
    assert.deepEqual(revertedTower?.color, [0.2, 0.66, 0.91])
    assert.equal(revertedTower?.nodeExt?.activeState, "default")
  })

  it("T1-05-06: handleCameraChange ignores uncommitted (commit === false) pose updates and FPS preset spawns at eye height 1.7m", () => {
    assert.equal(shouldPersistCameraChange(false), false)
    assert.equal(shouldPersistCameraChange(true), true)

    const sceneEditorSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(
      sceneEditorSrc.includes("if (!editingTwinLayer || !shouldPersistCameraChange(commit)) return"),
    )

    const aerialPose = {
      position: [11, 8.5, 13] as [number, number, number],
      target: [0, 0.7, 0] as [number, number, number],
    }
    assert.deepEqual(resolveInitialCameraPose(aerialPose, "fps"), {
      position: [11, 1.7, 13],
      target: [0, 1.7, 0],
    })
    assert.deepEqual(resolveInitialCameraPose(aerialPose, "arcRotate"), aerialPose)
    assert.deepEqual(resolveInitialCameraPose(aerialPose, "walk"), aerialPose)

    // Degenerate top-down pose still yields a non-zero horizontal look direction at eye height
    assert.deepEqual(
      resolveInitialCameraPose(
        { position: [5, 12, 8], target: [5, 0, 8] },
        "fps",
      ),
      {
        position: [5, 1.7, 8],
        target: [5, 1.7, -2],
      },
    )
  })

  it("T1-05-05 & T1-05-06: TwinCanvasHost forwards startWalkPatrol (camelCase & snake_case) and EditorViewport syncs mainCameraId", () => {
    const calls: Array<[string, string, boolean]> = []
    const fakeHostCamel = {
      disposed: false,
      instance: {
        startWalkPatrol: (cameraId: string, loopPatrol: boolean) => {
          calls.push(["camel", cameraId, loopPatrol])
        },
      },
    }
    TwinCanvasHost.prototype.startWalkPatrol.call(fakeHostCamel, "cam-walk-1", true)

    const fakeHostSnake = {
      disposed: false,
      instance: {
        start_walk_patrol: (cameraId: string, loopPatrol: boolean) => {
          calls.push(["snake", cameraId, loopPatrol])
        },
      },
    }
    TwinCanvasHost.prototype.startWalkPatrol.call(fakeHostSnake, "cam-walk-2", false)

    const fakeHostThrowing = {
      disposed: false,
      instance: {
        startWalkPatrol: () => {
          throw new Error("boom")
        },
      },
    }
    assert.doesNotThrow(() =>
      TwinCanvasHost.prototype.startWalkPatrol.call(fakeHostThrowing, "cam-walk-3", true),
    )
    assert.deepEqual(calls, [
      ["camel", "cam-walk-1", true],
      ["snake", "cam-walk-2", false],
    ])

    const viewportSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    assert.ok(viewportSrc.includes("hostRef.current?.setActiveCamera(activeMainCameraId)"))

    const inspectorSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/inspector/TwinNodeInspector.tsx"),
      "utf8",
    )
    assert.ok(inspectorSrc.includes("onStartWalkPatrol?.(cam.id, isLoopPatrol)"))
  })
})
