import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"

import { applyCameraOptionPatch } from "@/components/inspector/TwinNodeInspector"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinCameraDef,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"

function makeTwinDocWithCamera(camera: TwinCameraDef): TwinSceneDocument {
  return {
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [camera],
    materials: [],
    nodes: [],
    interactions: [],
    dataBindings: [],
    extensions: [],
  }
}

describe("M6 Round 7 editor fixes", () => {
  it("T1-05-06: toggling collision on default FPS camera materializes collision defaults and packs jump=true in FlatBuffers DTCD", () => {
    const fpsCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-fps-1",
      name: "第一人称相机 (FPS)",
      kind: "fps",
    }
    assert.equal(fpsCam.collision, undefined)

    const patched = applyCameraOptionPatch(fpsCam, "collision", true)
    assert.deepEqual(patched.collision, {
      enabled: true,
      size: [0.8, 1.8, 0.8],
      gravity: true,
      jump: true,
      lockPointer: false,
    })

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-fps",
        name: "FPS Board",
        scene: {
          ...makeTwinDocWithCamera(patched),
          view: "scene",
          cuboids: [],
        },
      },
    })

    const root = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
    const fbCam = root.activeBoard()?.twinScene()?.cameras(0)
    assert.ok(fbCam)
    const fbCol = fbCam.collision()
    assert.ok(fbCol)
    assert.equal(fbCol.enabled(), true)
    assert.equal(fbCol.gravity(), true)
    assert.equal(fbCol.jump(), true)
    assert.equal(fbCol.lockPointer(), false)

    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const rtCam = decoded.scene.cameras?.[0]
    assert.ok(rtCam?.collision)
    assert.equal(rtCam.collision.enabled, true)
    assert.equal(rtCam.collision.gravity, true)
    assert.equal(rtCam.collision.jump, true)
  })

  it("T1-05-06: serializeCanvasDocument defaults omitted collision.jump to true and preserves explicit jump=false", () => {
    const omittedJumpCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-fps-omitted",
      kind: "fps",
      collision: { enabled: true },
    }
    const { snapshot: omittedSnap } = serializeCanvasDocument({
      mode: "preview",
      activeBoard: {
        id: "board-omitted",
        name: "Omitted Jump Board",
        scene: {
          ...makeTwinDocWithCamera(omittedJumpCam),
          view: "scene",
          cuboids: [],
        },
      },
    })
    const omittedRoot = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(omittedSnap))
    const omittedCol = omittedRoot.activeBoard()?.twinScene()?.cameras(0)?.collision()
    assert.ok(omittedCol)
    assert.equal(omittedCol.enabled(), true)
    assert.equal(omittedCol.gravity(), true)
    assert.equal(omittedCol.jump(), true)

    const disabledJumpCam = applyCameraOptionPatch(omittedJumpCam, "enable-jumping", false)
    assert.equal(disabledJumpCam.collision?.jump, false)
    const { snapshot: disabledSnap } = serializeCanvasDocument({
      mode: "preview",
      activeBoard: {
        id: "board-disabled",
        name: "Disabled Jump Board",
        scene: {
          ...makeTwinDocWithCamera(disabledJumpCam),
          view: "scene",
          cuboids: [],
        },
      },
    })
    const disabledRoot = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(disabledSnap))
    const disabledCol = disabledRoot.activeBoard()?.twinScene()?.cameras(0)?.collision()
    assert.ok(disabledCol)
    assert.equal(disabledCol.enabled(), true)
    assert.equal(disabledCol.gravity(), true)
    assert.equal(disabledCol.jump(), false)
  })
})
