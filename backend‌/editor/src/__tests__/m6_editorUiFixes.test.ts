import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ByteBuffer } from "flatbuffers"

import {
  isPointOnWhaleTwinDragBar,
  isPointOverInteractiveWhaleTwin,
  isViewportPresetDragTypes,
  nextShanhaibiGizmoMode,
  normalizeViewportWheelDeltas,
  resolve3dDropCenter,
  resolveViewportWheelDispatch,
  safariGestureScaleToWheelDelta,
  shouldPreventViewportNativeMouseDown,
} from "@/components/EditorViewport"
import type { EditableLayer } from "@/lib/editorTypes"
import { TwinNodeInspector } from "@/components/inspector/TwinNodeInspector"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  kitPieceOptionDefinitionsFor,
  resolve3dNodeSchemaType,
} from "@/kits/optionSchema"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import { kitPiecesToTwinSceneDocument } from "@/lib/kitScene3dBridge"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import {
  decodeTwinNodePayload,
  encodeTwinNodePayload,
  unpackTwinSceneDocument,
} from "@/lib/twinSceneWire"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"

const noop = () => {}
const editorRoot = path.resolve(import.meta.dirname, "../..")

function makeTwinDoc(overrides: Partial<TwinSceneDocument> = {}): TwinSceneDocument {
  return {
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [createDefaultTwinCamera()],
    materials: [],
    nodes: [],
    cuboids: [],
    ...overrides,
  }
}

function renderInspector(doc: TwinSceneDocument, targetId: string): string {
  return renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(TwinNodeInspector, {
        scene: doc,
        selectedTarget: { kind: "node", id: targetId },
        selectedLayer: null,
        onSelectTarget: noop,
        onUpdateScene: noop,
      }),
    ),
  )
}

describe("M6 Editor UI & 3D Inspector Genuine Fixes", () => {
  it("T1-05-01 & T1-06-03: EditorViewport disables board ContextMenu in 3D mode, stops macOS contextmenu popup, and handles 3D preset drops", () => {
    const src = fs.readFileSync(
      path.resolve(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    assert.ok(src.includes("disabled={!board || previewActive}"))
    assert.ok(src.includes("onContextMenu={(event) => {"))
    assert.ok(src.includes("event.preventDefault()"))
    assert.ok(src.includes('dataTransfer.types.includes("application/x-dt-preset")'))
    assert.ok(src.includes("resolve3dDropCenter("))

    // Verify 3D ray-plane drop projection lands cleanly at target point for center cursor
    const camPose = {
      position: [10, 10, 10] as [number, number, number],
      target: [2, 0, -4] as [number, number, number],
    }
    const centerDrop = resolve3dDropCenter({
      localX: 500,
      localY: 400,
      width: 1000,
      height: 800,
      cameraPose: camPose,
    })
    assert.ok(Math.abs(centerDrop[0] - 2) < 0.01)
    assert.equal(centerDrop[1], 0)
    assert.ok(Math.abs(centerDrop[2] - -4) < 0.01)

    // Verify upward-tilted horizon camera falls back safely without NaN
    const horizonFallback = resolve3dDropCenter({
      localX: 500,
      localY: 10,
      width: 1000,
      height: 800,
      cameraPose: { position: [0, 1, 0], target: [0, 10, 10] },
    })
    assert.equal(
      horizonFallback.every((v) => Number.isFinite(v)),
      true,
    )
    assert.equal(horizonFallback[1], 0)
  })

  it("A6/A8/A10/T1-06-03: optionSchema exposes thinInstance-matrices-json, water foam-width/flow-dir, layer-animation initial-expand, path-animation waypoints, fence-height, flyline curvature, and AO/video fusion flags", () => {
    const thinKeys = kitPieceOptionDefinitionsFor("thin-instance").map((d) => d.key)
    assert.ok(thinKeys.includes("thinInstance-matrices-json"))
    assert.ok(thinKeys.includes("source-model-url"))
    assert.ok(thinKeys.includes("receive-ao-area"))
    assert.ok(thinKeys.includes("receive-video-fusion"))

    const waterKeys = kitPieceOptionDefinitionsFor("water").map((d) => d.key)
    assert.ok(waterKeys.includes("foam-width"))
    assert.ok(waterKeys.includes("flow-dir"))

    const layerAnimDefs = kitPieceOptionDefinitionsFor("layer-animation")
    const initExpand = layerAnimDefs.find((d) => d.key === "initial-expand")
    assert.equal(initExpand?.type, "boolean")
    assert.equal(layerAnimDefs.find((d) => d.key === "target-building")?.type, "select")

    const pathAnimDefs = kitPieceOptionDefinitionsFor("path-animation")
    assert.ok(pathAnimDefs.some((d) => d.key === "waypoints"))
    assert.equal(pathAnimDefs.find((d) => d.key === "target-id")?.type, "select")

    assert.ok(kitPieceOptionDefinitionsFor("fence").some((d) => d.key === "fence-height"))
    assert.ok(kitPieceOptionDefinitionsFor("flyline-manager").some((d) => d.key === "curvature"))

    for (const geoType of ["box", "ground", "mesh", "gltf", "sphere", "cylinder", "cone"]) {
      const keys = kitPieceOptionDefinitionsFor(geoType).map((d) => d.key)
      assert.ok(keys.includes("receive-ao-area"), `${geoType} missing receive-ao-area`)
      assert.ok(keys.includes("receive-video-fusion"), `${geoType} missing receive-video-fusion`)
    }

    assert.equal(resolve3dNodeSchemaType("instancedMesh"), "thin-instance")
    assert.equal(resolve3dNodeSchemaType("gisTerrain"), "gis-terrain")
  })

  it("Zero-JSON FlatBuffers DTCD bridge & wire roundtrip preserves new schema fields cleanly", () => {
    const doc = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "mat-w1",
          type: "water-material",
          name: "水体材质",
          options: { "foam-width": 1.4, "flow-dir": [0.6, 0.8] },
        },
        {
          uid: "water-1",
          type: "water",
          name: "湖泊",
          options: {
            "wave-kind": "fft",
            "water-size": [80, 60],
            "foam-width": 1.4,
            "flow-dir": [0.6, 0.8],
          },
          pieces: [{ uid: "mref-1", type: "material-ref", options: { "target-uid": "mat-w1" } }],
        },
        {
          uid: "inst-1",
          type: "thin-instance",
          name: "实例树阵",
          options: {
            "source-model-url": "/assets/tree.glb",
            "thinInstance-matrices-json": "/assets/tree_matrices.json",
            "lod-distance": 320,
            "receive-ao-area": true,
            "receive-video-fusion": true,
          },
        },
        {
          uid: "path-1",
          type: "path-animation",
          name: "巡检路径",
          options: {
            "target-id": "inst-1",
            waypoints: [
              [0, 0, 0],
              [12, 3, -4],
            ],
          },
        },
        {
          uid: "layer-anim-1",
          type: "layer-animation",
          name: "楼层展开",
          options: {
            "target-building": "inst-1",
            "initial-expand": true,
          },
        },
        {
          uid: "fly-1",
          type: "flyline-manager",
          name: "飞线组",
          options: { curvature: 0.75 },
          pieces: [
            {
              uid: "fly-item-1",
              type: "flyline",
              options: {
                "start-position": [0, 0, 0],
                "end-position": [20, 0, 10],
              },
            },
          ],
        },
      ],
    })

    const matW1 = doc.materials?.find((m) => m.id === "mat-w1")
    assert.equal(matW1?.water?.foamWidth, 1.4)
    assert.deepEqual(matW1?.water?.flowDir, [0.6, 0.8])

    const docNodes = doc.nodes ?? []
    const instNode = docNodes.find((n) => n.id === "inst-1")!
    assert.equal(instNode.props?.matricesJsonUrl, "/assets/tree_matrices.json")
    assert.equal(instNode.props?.sourceModelUrl, "/assets/tree.glb")
    assert.equal(instNode.props?.receiveAoRegion, true)
    assert.equal(instNode.props?.receiveVideoFusion, true)

    const layerAnimNode = docNodes.find((n) => n.id === "layer-anim-1")!
    assert.equal(layerAnimNode.props?.initialExpand, true)

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-m6-test",
        name: "M6 Test Board",
        scene: {
          ...doc,
          view: "scene",
          background: "#0d131a",
          cuboids: [],
        },
      },
    })
    assert.equal(String.fromCharCode(...snapshot.slice(4, 8)), "DTCD")

    const root = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
    const decoded = unpackTwinSceneDocument(root.activeBoard()!.twinScene()!)
    const decodedNodes = decoded.nodes ?? []

    const wireWater = decodedNodes.find((n) => n.id === "water-1")!
    assert.equal(wireWater.props?.waveKind, "fft")
    assert.equal(wireWater.props?.sizeX, 80)
    assert.equal(wireWater.props?.sizeZ, 60)

    const wireInst = decodedNodes.find((n) => n.id === "inst-1")!
    assert.equal(wireInst.props?.matricesJsonUrl, "/assets/tree_matrices.json")
    assert.equal(wireInst.props?.receiveAoRegion, true)
    assert.equal(wireInst.props?.receiveVideoFusion, true)

    const wirePath = decodedNodes.find((n) => n.id === "path-1")!
    assert.equal(wirePath.props?.targetNodeId, "inst-1")
    assert.deepEqual(wirePath.props?.waypoints, [
      [0, 0, 0],
      [12, 3, -4],
    ])

    const wireLayerAnim = decodedNodes.find((n) => n.id === "layer-anim-1")!
    assert.equal(wireLayerAnim.props?.initialExpand, true)

    const wireFly = decodedNodes.find((n) => n.id === "fly-1")!
    const pairs = wireFly.props?.pairs as Array<{ curvature?: number }>
    assert.equal(pairs[0]?.curvature, 0.75)

    // Direct encode/decode check on instancedMesh fallback
    const [pType, pObj] = encodeTwinNodePayload("instancedMesh", {
      gltfUrl: "/assets/fallback.glb",
      lodDistance: 250,
    })
    assert.ok(pObj)
    const roundInst = decodeTwinNodePayload(pType, pObj)
    assert.equal(roundInst.sourceModelUrl, "/assets/fallback.glb")
  })

  it("TwinNodeInspector renders interactive controls for shallowWater, materialBrush, vegetationBrush, gisTerrain, tiles3d monomers, pathAnimation, layerAnimation, marker, heatmap, and obeys zero-JSON guard", () => {
    const inspectorSrc = fs.readFileSync(
      path.resolve(editorRoot, "src/components/inspector/TwinNodeInspector.tsx"),
      "utf8",
    )
    assert.equal(inspectorSrc.includes("JSON.stringify"), false)
    assert.equal(inspectorSrc.includes("JSON.parse"), false)

    const doc = makeTwinDoc({
      nodes: [
        {
          id: "sw-1",
          name: "浅水节点",
          kind: "shallowWater",
          visible: true,
          position: [0, 0, 0],
          props: {
            running: true,
            outflowPoints: [{ position: [1, 2, 3], radius: 2, flowRate: 5 }],
          },
        },
        {
          id: "mb-1",
          name: "材质笔刷",
          kind: "materialBrush",
          visible: true,
          position: [0, 0, 0],
          props: { brushActive: false, strokes: [] },
        },
        {
          id: "vb-1",
          name: "植被笔刷",
          kind: "vegetationBrush",
          visible: true,
          position: [0, 0, 0],
          props: { paintActive: false, instances: [] },
        },
        {
          id: "gis-1",
          name: "GIS地形",
          kind: "gisTerrain",
          visible: true,
          position: [0, 0, 0],
          props: { flattenZones: [] },
        },
        {
          id: "t3d-1",
          name: "倾斜摄影",
          kind: "tiles3d",
          visible: true,
          position: [0, 0, 0],
          props: {
            monomers: [
              {
                id: "m1",
                name: "1号楼",
                polygon: [
                  [0, 0, 0],
                  [10, 0, 0],
                  [10, 0, 10],
                ],
                overlayColor: "#38bdf8",
                cull: false,
                flatten: true,
                heightOffset: 2,
                listenHover: true,
                cullPrecision: 1,
              },
            ],
          },
        },
        {
          id: "pa-1",
          name: "路径动画",
          kind: "pathAnimation",
          visible: true,
          position: [0, 0, 0],
          props: {
            targetNodeId: "sw-1",
            waypoints: [
              [0, 0, 0],
              [10, 0, 5],
            ],
          },
        },
        {
          id: "la-1",
          name: "楼层动画",
          kind: "layerAnimation",
          visible: true,
          position: [0, 0, 0],
          props: { targetBuildingId: "t3d-1", initialExpand: true },
        },
        {
          id: "mk-1",
          name: "点位管理",
          kind: "marker",
          visible: true,
          position: [0, 0, 0],
          props: {
            items: [
              {
                key: "k1",
                name: "塔吊1",
                position: [4, 0, -2],
                lonLatAlt: [0, 0, 0],
                useGeo: false,
                stateId: "default",
              },
            ],
          },
        },
        {
          id: "hm-1",
          name: "热力图",
          kind: "heatmap",
          visible: true,
          position: [0, 0, 0],
          props: {
            points: [{ position: [2, 0, 3], lonLatAlt: [0, 0, 0], useGeo: false, value: 90 }],
          },
        },
        {
          id: "w-1",
          name: "湖泊水体",
          kind: "water",
          visible: true,
          position: [0, 0, 0],
          props: { foamWidth: 1.2, flowDir: [1, 0] },
        },
      ],
    })

    const swHtml = renderInspector(doc, "sw-1")
    for (const label of ["浅水模拟控制", "暂停", "重置", "截取GIS深度", "添加出水点", "出水点 1"]) {
      assert.ok(swHtml.includes(label), `shallowWater missing ${label}`)
    }

    const mbHtml = renderInspector(doc, "mb-1")
    assert.ok(mbHtml.includes("开始绘制"))
    assert.ok(mbHtml.includes("添加笔触"))

    const vbHtml = renderInspector(doc, "vb-1")
    assert.ok(vbHtml.includes("绘制植被"))
    assert.ok(vbHtml.includes("喷洒植被簇"))

    const gisHtml = renderInspector(doc, "gis-1")
    assert.ok(gisHtml.includes("地形编辑"))
    assert.ok(gisHtml.includes("添加压平区域"))
    assert.ok(gisHtml.includes("完成压平"))

    const t3dHtml = renderInspector(doc, "t3d-1")
    for (const label of ["绘制单体化区块", "覆盖物颜色", "监听鼠标移动事件", "是否压平", "开启裁剪"]) {
      assert.ok(t3dHtml.includes(label), `tiles3d missing ${label}`)
    }

    const paHtml = renderInspector(doc, "pa-1")
    assert.ok(paHtml.includes("目标节点 ID"))
    assert.ok(paHtml.includes("添加路径点"))

    const laHtml = renderInspector(doc, "la-1")
    assert.ok(laHtml.includes("初始展开"))
    assert.ok(laHtml.includes("目标建筑 ID"))

    const mkHtml = renderInspector(doc, "mk-1")
    assert.ok(mkHtml.includes("应用坐标数据"))
    assert.ok(mkHtml.includes("塔吊1"))

    const hmHtml = renderInspector(doc, "hm-1")
    assert.ok(hmHtml.includes("应用热力数据"))
    assert.ok(hmHtml.includes("90"))

    const waterHtml = renderInspector(doc, "w-1")
    assert.ok(waterHtml.includes("白沫宽度"))
    assert.ok(waterHtml.includes("水流方向"))
  })
})

describe("2D board whaletwin drag bar and canvas panning rules", () => {
  it("detects whaletwin top drag bar hits above the top edge while excluding body, handles, locked, mouseThrough, and off-stage coords", () => {
    const baseWhale: EditableLayer = {
      id: "whale-1",
      name: "鲸孪生 · 3D空场景",
      presetId: "3d-whaletwin",
      category: "3d",
      center: [0, 0, 0],
      size: [16, 0.1, 9],
      color: [1, 1, 1],
    }
    const viewportMetrics = {
      originX: 160,
      originY: 90,
      scaleX: 0.5,
      scaleY: 0.5,
    }
    const baseParams = {
      cuboids: [baseWhale],
      selectedIds: ["whale-1"],
      widthPx: 1920,
      heightPx: 1080,
      viewportMetrics,
      stageWidth: 1280,
      stageHeight: 720,
    }
    // layer rect in viewport: x=160..1120 (w=960), y=90..630 (h=540)
    // barH = clamp(30 * 0.5, 16, 30) = 16 -> drag bar covers y=74..90
    assert.equal(
      isPointOnWhaleTwinDragBar({ ...baseParams, localX: 400, localY: 82 }),
      "whale-1",
    )
    // Also matches when merely hovered (not selected).
    assert.equal(
      isPointOnWhaleTwinDragBar({
        ...baseParams,
        selectedIds: [],
        hoveredLayerId: "whale-1",
        localX: 400,
        localY: 82,
      }),
      "whale-1",
    )
    // Inside 3D body does not hit top drag bar.
    assert.equal(
      isPointOnWhaleTwinDragBar({ ...baseParams, localX: 640, localY: 360 }),
      null,
    )
    // Top-center / corner resize handles win within 8px radius.
    assert.equal(
      isPointOnWhaleTwinDragBar({ ...baseParams, localX: 640, localY: 88 }),
      null,
    )
    assert.equal(
      isPointOnWhaleTwinDragBar({ ...baseParams, localX: 162, localY: 88 }),
      null,
    )
    // Locked / mouseThrough / non-whaletwin / off-stage return null.
    assert.equal(
      isPointOnWhaleTwinDragBar({
        ...baseParams,
        cuboids: [{ ...baseWhale, locked: true }],
        localX: 400,
        localY: 82,
      }),
      null,
    )
    assert.equal(
      isPointOnWhaleTwinDragBar({
        ...baseParams,
        cuboids: [{ ...baseWhale, widgetConfig: { mouseThrough: true } }],
        localX: 400,
        localY: 82,
      }),
      null,
    )
    assert.equal(
      isPointOnWhaleTwinDragBar({
        ...baseParams,
        cuboids: [{ ...baseWhale, presetId: "shape-rect", category: "suite" }],
        localX: 400,
        localY: 82,
      }),
      null,
    )
    assert.equal(
      isPointOnWhaleTwinDragBar({ ...baseParams, localX: 400, localY: -2 }),
      null,
    )
  })

  it("restricts 2D canvas panning cursor/state to Space+Left drag and wires cursor-move for the top drag bar", () => {
    const src = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    assert.ok(
      src.includes("if (board ? spacePressed && event.button === 0 : event.button === 1 || spacePressed)"),
      "Expected 2D board panning guard on Space + Left mouse button",
    )
    assert.ok(
      src.includes("board && !previewActive && hoveringWhaleDragBar") && src.includes('"cursor-move"'),
      "Expected cursor-move class when hovering whaletwin top drag bar",
    )
  })
})

describe("Shanhaibi 3D canvas gizmo & shading toolbar parity", () => {
  it("cycles 3D transform gizmo modes on Tab matching Shanhaibi position -> rotation -> scaling", () => {
    assert.equal(nextShanhaibiGizmoMode("translate"), "rotate")
    assert.equal(nextShanhaibiGizmoMode("rotate"), "scale")
    assert.equal(nextShanhaibiGizmoMode("scale"), "translate")
    assert.equal(nextShanhaibiGizmoMode("orbit"), "translate")
  })

  it("wires top-left 3-button gizmo bar, top-right 3-button shading bar, and Tab cycling", () => {
    const viewportSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    const sceneEditorSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(viewportSrc.includes('data-gizmo-control="true"'))
    assert.ok(viewportSrc.includes('data-render-control="true"'))
    assert.ok(viewportSrc.includes("#0d70c5"))
    assert.ok(viewportSrc.includes('case "Tab":'))
    assert.ok(
      viewportSrc.includes('onPointerDown={(e) => e.stopPropagation()}'),
      "Expected 3D overlay toolbars to stop pointerdown propagation to stageRef",
    )
    assert.ok(
      sceneEditorSrc.includes("onViewportShadingChange={handleViewportShadingChange}"),
    )
  })

  it("prevents native text selection & selection-drag when long-pressing/orbiting the 3D canvas while preserving editable inputs and 2D contextmenu", () => {
    // 3D mode prevents native mousedown across left/middle/right orbit & pan buttons
    assert.equal(shouldPreventViewportNativeMouseDown(0, false, false), true)
    assert.equal(shouldPreventViewportNativeMouseDown(1, false, false), true)
    assert.equal(shouldPreventViewportNativeMouseDown(2, false, false), true)
    // 2D board mode prevents left/middle native selection while leaving right-click contextmenu intact
    assert.equal(shouldPreventViewportNativeMouseDown(0, true, false), true)
    assert.equal(shouldPreventViewportNativeMouseDown(1, true, false), true)
    assert.equal(shouldPreventViewportNativeMouseDown(2, true, false), false)
    // Preview mode prevents native mousedown for all buttons
    assert.equal(shouldPreventViewportNativeMouseDown(2, true, true), true)

    // 3D dragover does not treat arbitrary text/plain selection or tab drags as copyable presets
    assert.equal(
      isViewportPresetDragTypes(
        { types: ["text/plain"] },
        { board: false, isTwinEditMode: true, hasDropPresetHandler: true, hasActivePresetDrag: false },
      ),
      false,
    )
    assert.equal(
      isViewportPresetDragTypes(
        { types: ["text/plain"] },
        { board: false, isTwinEditMode: true, hasDropPresetHandler: true, hasActivePresetDrag: true },
      ),
      true,
    )
    assert.equal(
      isViewportPresetDragTypes(
        { types: ["application/x-dt-preset"] },
        { board: false, isTwinEditMode: true, hasDropPresetHandler: true, hasActivePresetDrag: false },
      ),
      true,
    )

    const viewportSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    assert.ok(viewportSrc.includes("draggable={false}"))
    assert.ok(viewportSrc.includes("onMouseDown={handleCanvasMouseDown}"))
    assert.ok(viewportSrc.includes("onDragStart={handleCanvasDragStart}"))
    assert.ok(viewportSrc.includes('target.addEventListener("mousedown", onNativeMouseDown)'))
    assert.ok(viewportSrc.includes('target.addEventListener("dragstart", onNativeDragStart)'))
    assert.ok(viewportSrc.includes('el.addEventListener("selectstart", preventNativeSelectionOrDrag)'))
    assert.ok(viewportSrc.includes('el.addEventListener("dragstart", preventNativeSelectionOrDrag)'))

    const railSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/ComponentRail.tsx"),
      "utf8",
    )
    assert.ok(railSrc.includes("flex h-full min-h-0 w-[50px] shrink-0 flex-col border-r select-none"))

    const cssSrc = fs.readFileSync(path.join(editorRoot, "src/index.css"), "utf8")
    assert.ok(cssSrc.includes("-webkit-user-select: none;"))
    assert.ok(cssSrc.includes(".editor-shell input,"))
    assert.ok(cssSrc.includes("-webkit-user-select: text;"))
  })

  it("normalizes wheel deltaMode units, routes macOS trackpad pinch/Safari gestures, and persists embedded WhaleTwin cameras", () => {
    assert.deepEqual(
      normalizeViewportWheelDeltas({ deltaX: 2, deltaY: -120, deltaMode: 0 }),
      { dx: 2, dy: -120 },
    )
    assert.deepEqual(
      normalizeViewportWheelDeltas({ deltaX: 0, deltaY: -3, deltaMode: 1 }),
      { dx: 0, dy: -120 },
    )
    assert.deepEqual(
      normalizeViewportWheelDeltas({ deltaX: 0, deltaY: 1, deltaMode: 2, viewportHeight: 1000 }),
      { dx: 0, dy: 850 },
    )
    assert.deepEqual(
      normalizeViewportWheelDeltas({ deltaX: Number.NaN, deltaY: Number.POSITIVE_INFINITY, deltaMode: 0 }),
      { dx: 0, dy: 0 },
    )

    const whaleLayer: EditableLayer = {
      id: "whale-1",
      name: "鲸孪生",
      presetId: "3d-whaletwin",
      category: "3d",
      center: [0, 0, 0],
      size: [16, 0.1, 9],
      color: [1, 1, 1],
    }
    const overlayCard: EditableLayer = {
      id: "overlay-card",
      name: "顶部装饰",
      presetId: "shape-rect",
      category: "suite",
      center: [0, 0, 0],
      size: [6, 0.1, 4],
      color: [0.2, 0.5, 0.9],
    }
    const viewportMetrics = { originX: 160, originY: 90, scaleX: 0.5, scaleY: 0.5 }

    // Unselected WhaleTwin beneath 2D overlay returns null; outside overlay hits WhaleTwin.
    assert.equal(
      isPointOverInteractiveWhaleTwin({
        cuboids: [whaleLayer, overlayCard],
        selectedIds: ["overlay-card"],
        localX: 640,
        localY: 360,
        widthPx: 1920,
        heightPx: 1080,
        viewportMetrics,
      }),
      null,
    )
    assert.equal(
      isPointOverInteractiveWhaleTwin({
        cuboids: [whaleLayer, overlayCard],
        selectedIds: [],
        localX: 220,
        localY: 140,
        widthPx: 1920,
        heightPx: 1080,
        viewportMetrics,
      }),
      "whale-1",
    )

    // Selected WhaleTwin (even covered by 2D overlay or locked) returns WhaleTwin ID.
    assert.equal(
      isPointOverInteractiveWhaleTwin({
        cuboids: [{ ...whaleLayer, locked: true }, overlayCard],
        selectedIds: ["whale-1"],
        localX: 640,
        localY: 360,
        widthPx: 1920,
        heightPx: 1080,
        viewportMetrics,
      }),
      "whale-1",
    )

    // Backboard WhaleTwin resolves when uncovered or selected.
    assert.equal(
      isPointOverInteractiveWhaleTwin({
        cuboids: [],
        backboardLayers: [whaleLayer],
        selectedIds: [],
        localX: 640,
        localY: 360,
        widthPx: 1920,
        heightPx: 1080,
        viewportMetrics,
      }),
      "whale-1",
    )

    // macOS trackpad pinch (ctrlKey without physical modifier) dollies over WhaleTwin & scales 5x.
    assert.deepEqual(
      resolveViewportWheelDispatch({
        board: true,
        previewActive: false,
        deltaX: 0,
        deltaY: -6,
        deltaMode: 0,
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        physicalModKeyPressed: false,
        overInteractiveWhaleTwin: true,
      }),
      { dx: 0, dy: -30, ctrl: false, shift: false, isTrackpadPinch: true },
    )
    // Outside WhaleTwin on 2D board, trackpad pinch zooms 2D board.
    assert.deepEqual(
      resolveViewportWheelDispatch({
        board: true,
        previewActive: false,
        deltaX: 0,
        deltaY: -6,
        deltaMode: 0,
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        physicalModKeyPressed: false,
        overInteractiveWhaleTwin: false,
      }),
      { dx: 0, dy: -30, ctrl: true, shift: false, isTrackpadPinch: true },
    )
    // Physical Ctrl+Wheel stays ctrl: true for 2D board zoom even over WhaleTwin.
    assert.deepEqual(
      resolveViewportWheelDispatch({
        board: true,
        previewActive: false,
        deltaX: 0,
        deltaY: -120,
        deltaMode: 0,
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        physicalModKeyPressed: true,
        overInteractiveWhaleTwin: true,
      }),
      { dx: 0, dy: -120, ctrl: true, shift: false, isTrackpadPinch: false },
    )
    // 3D mode scales trackpad pinch dy with ctrl: false.
    assert.deepEqual(
      resolveViewportWheelDispatch({
        board: false,
        previewActive: false,
        deltaX: 0,
        deltaY: 8,
        deltaMode: 0,
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        physicalModKeyPressed: false,
        overInteractiveWhaleTwin: false,
      }),
      { dx: 0, dy: 40, ctrl: false, shift: false, isTrackpadPinch: true },
    )

    // Safari gesture scale deltas: pinch out -> negative dy (zoom in); pinch in -> positive dy (zoom out).
    assert.ok(safariGestureScaleToWheelDelta(1.2, 1.0) < -50)
    assert.ok(safariGestureScaleToWheelDelta(0.8, 1.0) > 50)
    assert.equal(safariGestureScaleToWheelDelta(0, 1.0), 0)

    const viewportSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    assert.ok(viewportSrc.includes('target.addEventListener("gesturestart"'))
    assert.ok(viewportSrc.includes('target.addEventListener("gesturechange"'))
    assert.ok(viewportSrc.includes('target.addEventListener("gestureend"'))

    const sceneEditorSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(sceneEditorSrc.includes("onEmbeddedCameraChange={handleEmbeddedCameraChange}"))
  })

  it("prevents single-click menu thumbnail spawn (drag or double-click adds) and wires 3D selected-model focus controls", () => {
    const railSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/ComponentRail.tsx"),
      "utf8",
    )
    assert.equal(railSrc.includes("onClick={(event) => handlePresetClick"), false)
    assert.equal(railSrc.includes("onClick={(event) => void handleKitClick"), false)
    assert.ok(railSrc.includes("onClick={() => setSelectedCardId(preset.id)}"))
    assert.ok(railSrc.includes("onDoubleClick={(event) => handlePresetAdd(preset, event)}"))
    assert.ok(railSrc.includes("onClick={() => setSelectedCardId(`kit:${entry.id}`)}"))
    assert.ok(railSrc.includes("onDoubleClick={(event) => void handleKitAdd(entry, event)}"))
    assert.ok(railSrc.includes("onClick={() => onSelectCard(asset)}"))
    assert.ok(railSrc.includes("onDoubleClick={(event) => onDoubleClickCard(asset, event)}"))

    const viewportSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    assert.ok(viewportSrc.includes('data-gizmo-action="focus"'))
    assert.ok(viewportSrc.includes('aria-label="聚焦选中模型"'))
    assert.ok(viewportSrc.includes("hostRef.current?.pick3dNodeAt(x, y, true)"))
  })
})
