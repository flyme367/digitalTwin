import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"

import {
  applyNodeSchemaOptionPatch,
  twinNodeToSchemaOptions,
} from "@/components/inspector/TwinNodeInspector"
import {
  CanvasDocumentSnapshot,
  TwinAutoSelectMode,
} from "@/lib/generated/canvas-document/canvas_document"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import {
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import {
  decodeCanvasDocumentToBoard,
  decodeTwinNodePayload,
  encodeTwinNodePayload,
  unpackTwinSceneDocument,
} from "@/lib/twinSceneWire"

const editorRoot = path.resolve(import.meta.dirname, "../..")

function makeTwinDoc(overrides: Partial<TwinSceneDocument> = {}): TwinSceneDocument {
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

function roundTripDtcd(doc: TwinSceneDocument) {
  const { snapshot } = serializeCanvasDocument({
    mode: "editor",
    activeBoard: {
      id: "board-t1-marker-aliases",
      name: "Tier 1 Marker & VideoFusion Aliases",
      scene: {
        ...doc,
        view: "scene",
        cuboids: [],
      },
    },
  })
  const root = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
  const fbsTwin = root.activeBoard()!.twinScene()!
  const unpacked = unpackTwinSceneDocument(fbsTwin)
  const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
  return { snapshot, fbsTwin, unpacked, decodedBoard }
}

describe("M6 Tier-1 marker-manager-v2 & videoFusion pure-FlatBuffers mappings", () => {
  it("enforces zero JSON serialization in TwinNodeInspector, twinSceneWire, and this test file", () => {
    const inspectorSrc = fs.readFileSync(
      path.resolve(editorRoot, "src/components/inspector/TwinNodeInspector.tsx"),
      "utf8",
    )
    const wireSrc = fs.readFileSync(path.resolve(editorRoot, "src/lib/twinSceneWire.ts"), "utf8")
    const testSrc = fs.readFileSync(
      path.resolve(editorRoot, "src/__tests__/m6_tier1MarkerAliases.test.ts"),
      "utf8",
    )
    const jsonCallRe = /\bJSON\.(?:stringify|parse)\b/
    assert.equal(jsonCallRe.test(inspectorSrc), false)
    assert.equal(jsonCallRe.test(wireSrc), false)
    assert.equal(jsonCallRe.test(testSrc), false)
  })

  it("bi-directionally maps all marker-manager-v2 schema keys in TwinNodeInspector", () => {
    let markerNode: TwinSceneNode = {
      id: "mk-v2-1",
      name: "数据标记",
      kind: "marker",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      props: {
        kitPieceType: "data-marker-v2",
        autoSelect: "carousel",
        carouselIntervalSec: 5,
      },
    }

    // Setting auto-select-way to "carousel" keeps carousel active even when carousel-display was not explicitly toggled
    markerNode = applyNodeSchemaOptionPatch(markerNode, "auto-select-way", "carousel")
    assert.equal(markerNode.props?.autoSelect, "carousel")
    assert.equal(twinNodeToSchemaOptions(markerNode)["auto-select-way"], "carousel")
    assert.equal(twinNodeToSchemaOptions(markerNode)["carousel-display"], true)

    markerNode = applyNodeSchemaOptionPatch(markerNode, "carousel-duration", 2)
    assert.equal(markerNode.props?.carouselIntervalSec, 2)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "carousel-duration", 0.05)
    assert.equal(markerNode.props?.carouselIntervalSec, 0.25)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "carousel-duration", 2)

    markerNode = applyNodeSchemaOptionPatch(markerNode, "carousel-loop", false)
    assert.equal(markerNode.props?.carouselLoop, false)

    // Explicit carousel-display change maps bi-directionally without clobbering autoSelect
    markerNode = applyNodeSchemaOptionPatch(markerNode, "carousel-display", false)
    assert.equal(markerNode.props?.carouselDisplay, false)
    assert.equal(markerNode.props?.autoSelect, "carousel")
    assert.equal(twinNodeToSchemaOptions(markerNode)["carousel-display"], false)

    markerNode = applyNodeSchemaOptionPatch(markerNode, "hide-others-when-select", true)
    assert.equal(markerNode.props?.hideUnselectedOnSelect, true)

    markerNode = applyNodeSchemaOptionPatch(markerNode, "coexist-active", true)
    assert.equal(markerNode.props?.simultaneousSelect, true)

    markerNode = applyNodeSchemaOptionPatch(markerNode, "cancel-click-enable", false)
    assert.equal(markerNode.props?.clickToDeselect, false)

    markerNode = applyNodeSchemaOptionPatch(markerNode, "position-tween", false)
    assert.equal(markerNode.props?.positionTween, false)

    markerNode = applyNodeSchemaOptionPatch(markerNode, "disable-click", true)
    assert.equal(markerNode.props?.disableClick, true)
    assert.equal(markerNode.selectable, false)

    markerNode = applyNodeSchemaOptionPatch(markerNode, "distance", 0.1)
    assert.equal(markerNode.props?.autoSelectDistanceM, 0.5)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "distance", 75)
    assert.equal(markerNode.props?.autoSelectDistanceM, 75)

    markerNode = applyNodeSchemaOptionPatch(markerNode, "mark-display-diatance-range", [0, 3200])
    assert.equal(markerNode.props?.lodDistance, 3200)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "mark-lod-check", false)
    assert.equal(markerNode.props?.lodDistance, 0)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "mark-lod-check", true)
    assert.equal(markerNode.props?.lodDistance, 3200)

    markerNode = applyNodeSchemaOptionPatch(markerNode, "distance-enable", true)
    assert.equal(markerNode.props?.distanceEnable, true)
    assert.equal(markerNode.props?.autoSelect, "distance")

    // Reverse projection from camelCase-only props
    const camelOnlyNode: TwinSceneNode = {
      id: "mk-camel",
      name: "Camel标记",
      kind: "marker",
      visible: true,
      selectable: false,
      props: {
        autoSelect: "carousel",
        carouselIntervalSec: 3.5,
        carouselLoop: false,
        carouselDisplay: true,
        distanceEnable: false,
        autoSelectDistanceM: 120,
        hideUnselectedOnSelect: true,
        simultaneousSelect: true,
        clickToDeselect: false,
        positionTween: false,
        disableClick: true,
        lodDistance: 2400,
      },
    }
    const opts = twinNodeToSchemaOptions(camelOnlyNode)
    assert.equal(opts["auto-select-way"], "carousel")
    assert.equal(opts["carousel-duration"], 3.5)
    assert.equal(opts["carousel-loop"], false)
    assert.equal(opts["carousel-display"], true)
    assert.equal(opts["distance-enable"], false)
    assert.equal(opts.distance, 120)
    assert.equal(opts["hide-others-when-select"], true)
    assert.equal(opts["coexist-active"], true)
    assert.equal(opts["cancel-click-enable"], false)
    assert.equal(opts["position-tween"], false)
    assert.equal(opts["disable-click"], true)
    assert.equal(opts["mark-lod-check"], true)
    assert.deepEqual(opts["mark-display-diatance-range"], [0, 2400])
  })

  it("round-trips T1-09-02 marker-manager-v2 Inspector patches and kebab-case fallbacks through DTCD FlatBuffers", () => {
    let markerNode: TwinSceneNode = {
      id: "mk-t1-09-02",
      name: "T1-09-02 轮播标记",
      kind: "marker",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      props: {
        kitPieceType: "data-marker-v2",
        autoSelect: "carousel",
        carouselIntervalSec: 5,
        items: [
          { key: "mk-101", name: "北门哨口", position: [0, 0, 0], useGeo: false, stateId: "default" },
          { key: "mk-102", name: "配电房", position: [2, 0, 1], useGeo: false, stateId: "default" },
        ],
      },
    }

    markerNode = applyNodeSchemaOptionPatch(markerNode, "auto-select-way", "carousel")
    markerNode = applyNodeSchemaOptionPatch(markerNode, "carousel-duration", 2)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "hide-others-when-select", true)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "coexist-active", true)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "cancel-click-enable", false)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "position-tween", false)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "disable-click", true)
    markerNode = applyNodeSchemaOptionPatch(markerNode, "mark-display-diatance-range", [0, 3500])

    const { fbsTwin, unpacked, decodedBoard } = roundTripDtcd(
      makeTwinDoc({
        nodes: [markerNode],
      }),
    )

    const rawPayload = fbsTwin.unpack().nodes[0]?.payload as {
      autoSelect: TwinAutoSelectMode
      carouselIntervalSec: number
      hideUnselectedOnSelect: boolean
      simultaneousSelect: boolean
      clickToDeselect: boolean
      positionTween: boolean
      lodDistance: number
    }
    assert.equal(rawPayload.autoSelect, TwinAutoSelectMode.Carousel)
    assert.equal(rawPayload.carouselIntervalSec, 2)
    assert.equal(rawPayload.hideUnselectedOnSelect, true)
    assert.equal(rawPayload.simultaneousSelect, true)
    assert.equal(rawPayload.clickToDeselect, false)
    assert.equal(rawPayload.positionTween, false)
    assert.equal(rawPayload.lodDistance, 3500)

    const rtMarker = unpacked.nodes?.find((n) => n.id === "mk-t1-09-02")
    assert.equal(rtMarker?.selectable, false)
    assert.equal(rtMarker?.props?.autoSelect, "carousel")
    assert.equal(rtMarker?.props?.carouselIntervalSec, 2)
    assert.equal(rtMarker?.props?.hideUnselectedOnSelect, true)
    assert.equal(rtMarker?.props?.simultaneousSelect, true)
    assert.equal(rtMarker?.props?.clickToDeselect, false)
    assert.equal(rtMarker?.props?.positionTween, false)
    assert.equal(rtMarker?.props?.lodDistance, 3500)

    const boardMarker = decodedBoard?.scene.nodes?.find((n) => n.id === "mk-t1-09-02")
    assert.equal(boardMarker?.props?.carouselIntervalSec, 2)
    assert.equal(boardMarker?.props?.hideUnselectedOnSelect, true)

    // Direct kebab-case fallback encoding in encodeTwinNodePayload("marker", ...)
    const [kebabType, kebabObj] = encodeTwinNodePayload("marker", {
      "auto-select-way": "carousel",
      "hide-others-when-select": true,
      "carousel-duration": 1.5,
      "mark-panel-carousel-time": 9,
      "coexist-active": true,
      "cancel-click-enable": false,
      "position-tween": false,
      "mark-display-diatance-range": [0, 4200],
    })
    const kebabDecoded = decodeTwinNodePayload(kebabType, kebabObj)
    assert.equal(kebabDecoded.autoSelect, "carousel")
    assert.equal(kebabDecoded.hideUnselectedOnSelect, true)
    assert.equal(kebabDecoded.carouselIntervalSec, 1.5)
    assert.equal(kebabDecoded.simultaneousSelect, true)
    assert.equal(kebabDecoded.clickToDeselect, false)
    assert.equal(kebabDecoded.positionTween, false)
    assert.equal(kebabDecoded.lodDistance, 4200)

    // mark-panel-carousel-time fallback and camelCase precedence
    const [legacyType, legacyObj] = encodeTwinNodePayload("marker", {
      "auto-select-way": "distance",
      "mark-panel-carousel-time": 7.5,
      "mark-display-diatance-range": "0, 1800",
    })
    const legacyDecoded = decodeTwinNodePayload(legacyType, legacyObj)
    assert.equal(legacyDecoded.autoSelect, "distance")
    assert.equal(legacyDecoded.carouselIntervalSec, 7.5)
    assert.equal(legacyDecoded.lodDistance, 1800)

    const [prefType, prefObj] = encodeTwinNodePayload("marker", {
      autoSelect: "none",
      "auto-select-way": "carousel",
      carouselIntervalSec: 4,
      "carousel-duration": 1,
      hideUnselectedOnSelect: false,
      "hide-others-when-select": true,
    })
    const prefDecoded = decodeTwinNodePayload(prefType, prefObj)
    assert.equal(prefDecoded.autoSelect, "none")
    assert.equal(prefDecoded.carouselIntervalSec, 4)
    assert.equal(prefDecoded.hideUnselectedOnSelect, false)
  })

  it("bi-directionally maps videoFusion affect-targets <-> targetNodeIds and round-trips through DTCD", () => {
    let vfNode: TwinSceneNode = {
      id: "vf-proj-1",
      name: "投影视频融合",
      kind: "videoFusion",
      visible: true,
      position: [2, 1, 0],
      props: {
        kind: "projection",
        videoUrl: "/kits/assets/demo.mp4",
        fov: 45,
        near: 0.5,
        far: 200,
      },
    }

    assert.equal(twinNodeToSchemaOptions(vfNode)["affect-targets"], "")

    vfNode = applyNodeSchemaOptionPatch(vfNode, "affect-targets", "ground-1, wall-2")
    assert.deepEqual(vfNode.props?.targetNodeIds, ["ground-1", "wall-2"])
    assert.equal(twinNodeToSchemaOptions(vfNode)["affect-targets"], "ground-1, wall-2")

    const { unpacked } = roundTripDtcd(
      makeTwinDoc({
        nodes: [vfNode],
      }),
    )
    const rtVf = unpacked.nodes?.find((n) => n.id === "vf-proj-1")
    assert.deepEqual(rtVf?.props?.targetNodeIds, ["ground-1", "wall-2"])

    // Clearing affect-targets yields empty targetNodeIds
    vfNode = applyNodeSchemaOptionPatch(vfNode, "affect-targets", "  ")
    assert.deepEqual(vfNode.props?.targetNodeIds, [])
    assert.equal(twinNodeToSchemaOptions(vfNode)["affect-targets"], "")

    // Non-videoFusion clipping node preserves clippingTargetId mapping
    let groundNode: TwinSceneNode = {
      id: "ground-clip",
      name: "裁切地面",
      kind: "primitive",
      visible: true,
      props: { shape: "ground" },
    }
    groundNode = applyNodeSchemaOptionPatch(groundNode, "affect-targets", "bldg-1")
    assert.equal(groundNode.props?.clippingTargetId, "bldg-1")
    assert.equal(groundNode.props?.targetNodeIds, undefined)
    assert.equal(twinNodeToSchemaOptions(groundNode)["affect-targets"], "bldg-1")

    // Direct wire fallback from props["affect-targets"]
    const [vfType, vfObj] = encodeTwinNodePayload("videoFusion", {
      kind: "projection",
      "affect-targets": "mesh-a, mesh-b",
    })
    assert.deepEqual(decodeTwinNodePayload(vfType, vfObj).targetNodeIds, ["mesh-a", "mesh-b"])

    const [vfArrType, vfArrObj] = encodeTwinNodePayload("videoFusion", {
      kind: "projection",
      "affect-targets": ["mesh-a", "mesh-b"],
    })
    assert.deepEqual(decodeTwinNodePayload(vfArrType, vfArrObj).targetNodeIds, ["mesh-a", "mesh-b"])

    // Full DTCD round-trip with string[] affect-targets and zero JSON
    const arrayDtcd = roundTripDtcd(
      makeTwinDoc({
        nodes: [
          {
            id: "vf-proj-arr",
            name: "视频融合数组",
            kind: "videoFusion",
            visible: true,
            position: [2, 1, 0],
            props: {
              kind: "projection",
              "affect-targets": ["mesh-a", "mesh-b"],
            },
          },
        ],
      }),
    )
    assert.equal(CanvasDocumentSnapshot.bufferHasIdentifier(new ByteBuffer(arrayDtcd.snapshot)), true)
    assert.equal(Buffer.from(arrayDtcd.snapshot).includes('{"'), false)
    const rtVfArr = arrayDtcd.unpacked.nodes?.find((n) => n.id === "vf-proj-arr")
    assert.deepEqual(rtVfArr?.props?.targetNodeIds, ["mesh-a", "mesh-b"])
    const boardVfArr = arrayDtcd.decodedBoard?.scene.nodes?.find((n) => n.id === "vf-proj-arr")
    assert.deepEqual(boardVfArr?.props?.targetNodeIds, ["mesh-a", "mesh-b"])
  })
})
