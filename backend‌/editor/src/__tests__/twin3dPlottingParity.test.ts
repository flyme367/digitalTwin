import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  computeCategoryCounts,
  defaultTwin3DSubCategoryFor,
  filterComponentPresets,
  isStickyTwin3DCategory,
} from "@/components/ComponentRail"
import { Twin3DCardThumb } from "@/components/Twin3DMenuIcons"
import { TwinPlottingViewportToolbar } from "@/components/TwinPlottingViewportToolbar"
import { InspectorPanel, getTwin3dTriggerOptions } from "@/components/InspectorPanel"
import { PlottingNodeInspector } from "@/components/inspector/PlottingNodeInspector"
import { TwinNodeInspector } from "@/components/inspector/TwinNodeInspector"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DEFAULT_BOARD_SETTINGS, type EditableScene } from "@/lib/editorTypes"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import { TwinNodePayload } from "@/lib/generated/canvas-document/twin-node-payload"
import { TWIN_3D_CATEGORY_TREE } from "@/lib/twin3dCatalog"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import {
  decodeCanvasDocumentToBoard,
  decodeTwinNodePayload,
  encodeTwinNodePayload,
} from "@/lib/twinSceneWire"
import { isMaterialAssignableNode } from "@/lib/twinSurfaceAuthoring"
import {
  MILITARY_PLOT_SPECS,
  addPlottingChildInstance,
  applyPlottingAuthoringHoverPreview,
  buildTwinPlottingCreationResult,
  canClonePlottingNode,
  canDragPlottingNode,
  canDropPlottingNode,
  canRemovePlottingNode,
  canRenamePlottingNode,
  cleanupDanglingFollowMeshRefs,
  comparePlottingOrigin,
  formatPlottingTsv,
  getAllowedPlottingGizmoModes,
  getPlottingControlHandles,
  insertPlottingMidpointHandleWorld,
  syncPlottingManagerPayloads,
  updatePlottingControlHandleWorld,
  validateAndCommitPlottingAuthoring,
} from "@/lib/twinPlottingAuthoring"

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const KITS_ROOT = path.resolve(TEST_DIR, "../../../kits")

function makeBaseScene(nodes: TwinSceneNode[] = []): TwinSceneDocument {
  return {
    schemaVersion: 2,
    sceneSettings: {
      ...createDefaultTwinSceneSettings(),
      worldOrigin: {
        activePresetIndex: 0,
        presets: [
          { name: "默认原点", lon: 120, lat: 30, alt: 0 },
          { name: "园区B原点", lon: 121, lat: 31, alt: 5 },
        ],
      },
    },
    sky: createDefaultTwinSkySettings(),
    cameras: [createDefaultTwinCamera()],
    materials: [],
    nodes,
  }
}

function makeEditableScene(nodes: TwinSceneNode[] = []): EditableScene {
  return {
    ...makeBaseScene(nodes),
    view: "scene",
    cuboids: [],
  }
}

describe("ShanHaiBi 1:1 标绘 (Plotting) catalog, routing, restrictions, UI & FlatBuffers parity", () => {
  it("matches exact 261 presets, 9 subcategories, 9 标记 tertiary tags, 152 VIP badges, and sticky rail", () => {
    const counts = computeCategoryCounts(TWIN_3D_PRESETS, "dark", "", true)
    assert.equal(counts.get("marker"), 261)
    assert.equal(defaultTwin3DSubCategoryFor("marker", true), "标记")
    assert.equal(isStickyTwin3DCategory("marker", true), true)

    const plottingPresets = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "marker")
    assert.equal(plottingPresets.length, 261)
    assert.ok(!plottingPresets.some((p) => p.id === "3d-sensor-tower"))
    assert.ok(!plottingPresets.some((p) => p.id.startsWith("3d-glb-mark-")))

    const expectedSubCounts: Record<string, number> = {
      标记: 157,
      飞线: 10,
      电子围栏: 32,
      管道: 10,
      流光: 27,
      多边形: 11,
      热力图: 4,
      视频融合: 1,
      军事标绘: 9,
    }
    assert.deepEqual(
      TWIN_3D_CATEGORY_TREE.marker.map((c) => c.id),
      Object.keys(expectedSubCounts),
    )
    for (const [sub, expectedCount] of Object.entries(expectedSubCounts)) {
      const matched = filterComponentPresets({
        is3DMode: true,
        themeTab: "dark",
        activeCategory: "marker",
        subCategory: sub,
        tertiaryTag: "全部",
        normalizedQuery: "",
      })
      assert.equal(matched.length, expectedCount, `Subcategory ${sub} count mismatch`)
    }

    const expectedMarkerTags: Record<string, number> = {
      全部: 157,
      通用标记: 54,
      免费标记: 1,
      智慧园区: 12,
      智慧城市: 11,
      大场景标记: 9,
      智慧管廊: 5,
      主题标记: 37,
      浅色系: 24,
    }
    for (const [tag, expectedCount] of Object.entries(expectedMarkerTags)) {
      const matched = filterComponentPresets({
        is3DMode: true,
        themeTab: "dark",
        activeCategory: "marker",
        subCategory: "标记",
        tertiaryTag: tag,
        normalizedQuery: "",
      })
      assert.equal(matched.length, expectedCount, `Tag ${tag} count mismatch`)
    }

    const vipCount = plottingPresets.filter((p) => p.nodeProps?.vipBadge === true).length
    assert.equal(vipCount, 152)
    assert.ok(plottingPresets.some((p) => p.name === "热力图-立住"))
  })

  it("verifies all 261 WebP thumbnails exist on disk with valid RIFF/WEBP headers", () => {
    const plottingPresets = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "marker")
    for (const preset of plottingPresets) {
      assert.ok(
        preset.thumbnailUrl?.startsWith("/kits/plotting/thumbs/"),
        `Missing /kits/plotting/thumbs url on ${preset.id}`,
      )
      const rel = preset.thumbnailUrl!.replace(/^\/kits\//, "")
      const absPath = path.join(KITS_ROOT, rel)
      assert.ok(fs.existsSync(absPath), `Missing thumb file on disk: ${absPath}`)
      const buf = fs.readFileSync(absPath)
      assert.ok(buf.length >= 16, `Empty thumb file: ${absPath}`)
      assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF", `Not RIFF: ${absPath}`)
      assert.equal(buf.subarray(8, 12).toString("ascii"), "WEBP", `Not WEBP: ${absPath}`)

      if (preset.id === "3d-plot-mk-001-4dd49ef0" || preset.nodeProps?.vipBadge === true) {
        const html = renderToStaticMarkup(React.createElement(Twin3DCardThumb, { preset }))
        assert.ok(html.includes(preset.thumbnailUrl!))
      }
    }
  })

  it("routes 8 categories to 标绘层 and all 9 military-* symbols to GIS层 -> 军事标绘层", () => {
    let seq = 0
    const nextId = () => `id-${++seq}`
    const markerPreset = TWIN_3D_PRESETS.find((p) => p.name === "定位-A")!
    const createdMarker = buildTwinPlottingCreationResult(makeBaseScene(), markerPreset, nextId, [5, 0, 5])
    const plottingFolder = createdMarker.nextScene.nodes?.find((n) => n.props?.folderRole === "plotting")
    assert.ok(plottingFolder && plottingFolder.name === "标绘层")
    assert.equal(createdMarker.createdNode.parentId, plottingFolder.id)
    assert.equal(createdMarker.createdNode.props?.["origin-current"], 0)
    assert.ok(createdMarker.plottingAuthoring)
    assert.equal(createdMarker.plottingAuthoring?.placementKind, "point")

    const originCheck = comparePlottingOrigin(createdMarker.nextScene, createdMarker.createdNode)
    assert.equal(originCheck.mismatch, false)
    const mismatched = comparePlottingOrigin(createdMarker.nextScene, {
      ...createdMarker.createdNode,
      props: { ...createdMarker.createdNode.props, "origin-current": 1 },
    })
    assert.equal(mismatched.mismatch, true)

    const militaryPresets = TWIN_3D_PRESETS.filter(
      (p) => p.twinCategory === "marker" && p.subCategory === "军事标绘",
    )
    assert.equal(militaryPresets.length, 9)
    let scene = makeBaseScene()
    for (const mp of militaryPresets) {
      const res = buildTwinPlottingCreationResult(scene, mp, nextId, [0, 0, 0])
      scene = res.nextScene
      const gisFolder = scene.nodes?.find((n) => n.props?.folderRole === "gis")
      const milLayer = scene.nodes?.find((n) => n.props?.kitPieceType === "military-plot-layer")
      assert.ok(gisFolder && milLayer)
      assert.equal(milLayer.parentId, gisFolder.id)
      assert.equal(res.createdNode.parentId, milLayer.id)
      assert.ok(res.plottingAuthoring)
      assert.equal(res.plottingAuthoring?.placementKind, "military")
    }
  })

  it("enforces all plotting hierarchy, clone, rename, delete, drag/drop, material & follow-mesh guards", () => {
    const nodes: TwinSceneNode[] = [
      { id: "group-gis", name: "GIS层", kind: "transformGroup", props: { folderRole: "gis", isBuiltinGroup: true } },
      {
        id: "military-plot-layer",
        name: "军事标绘层",
        kind: "transformGroup",
        parentId: "group-gis",
        props: { kitPieceType: "military-plot-layer", canRename: false, canClone: false, canDrag: false },
      },
      {
        id: "mil-1",
        name: "攻击箭头",
        kind: "militaryPlot",
        parentId: "military-plot-layer",
        props: { kitPieceType: "military-attack-arrow" },
      },
      { id: "group-plotting", name: "标绘层", kind: "transformGroup", props: { folderRole: "plotting", isBuiltinGroup: true } },
      {
        id: "mk-mgr",
        name: "定位-A",
        kind: "marker",
        parentId: "group-plotting",
        props: { kitPieceType: "marker-manager-v2" },
      },
      {
        id: "mk-child",
        name: "标记点",
        kind: "marker",
        parentId: "mk-mgr",
        position: [1, 2, 3],
        props: { kitPieceType: "marker-v2", key: "k1", "mark-text": "点1", "follow-mesh": "box-1" },
      },
      {
        id: "mk-data-child",
        name: "数据点",
        kind: "marker",
        parentId: "mk-mgr",
        props: { kitPieceType: "data-marker-v2", "from-data": true, "can-remove": false },
      },
      {
        id: "vf-child",
        name: "投影融合子项",
        kind: "videoFusion",
        parentId: "group-plotting",
        props: { kitPieceType: "fusion-v2", canClone: false },
      },
      { id: "box-1", name: "建筑模型", kind: "primitive", position: [10, 0, 10] },
    ]

    for (const k of ["marker", "flyline", "fence", "pipeline", "streamer", "polygon", "heatmap", "videoFusion", "militaryPlot"] as const) {
      assert.equal(isMaterialAssignableNode({ id: `n-${k}`, name: k, kind: k }), false)
    }
    assert.equal(isMaterialAssignableNode(nodes[1]), false)
    assert.equal(isMaterialAssignableNode(nodes[8]), true)

    assert.equal(canRenamePlottingNode(nodes[1]).allowed, false)
    assert.equal(canRenamePlottingNode(nodes[3]).allowed, false)
    assert.equal(canClonePlottingNode(nodes[1]).allowed, false)
    assert.equal(canClonePlottingNode(nodes[7]).allowed, false)
    assert.equal(canClonePlottingNode(nodes[6]).allowed, false)
    assert.equal(canRemovePlottingNode(nodes[6]).allowed, false)
    assert.equal(
      canRemovePlottingNode({ ...nodes[6], props: { ...nodes[6].props, "can-remove": true } }).allowed,
      true,
    )
    assert.equal(canDragPlottingNode(nodes[1]).allowed, false)
    assert.equal(canDragPlottingNode(nodes[6]).allowed, false)

    assert.equal(canDropPlottingNode(nodes, "mil-1", "military-plot-layer").allowed, true)
    assert.equal(canDropPlottingNode(nodes, "mil-1", "group-plotting").allowed, false)
    assert.equal(canDropPlottingNode(nodes, "mk-child", "military-plot-layer").allowed, false)
    assert.equal(canDropPlottingNode(nodes, "mk-child", "mk-mgr").allowed, true)
    assert.equal(canDropPlottingNode(nodes, "box-1", "mk-mgr").allowed, false)
    assert.equal(canDropPlottingNode(nodes, "box-1", "group-plotting").allowed, false)

    const cleaned = cleanupDanglingFollowMeshRefs(makeBaseScene(nodes), new Set(["box-1"]))
    const cleanedChild = cleaned.nodes?.find((n) => n.id === "mk-child")
    assert.equal(cleanedChild?.props?.["follow-mesh"], "")

    const synced = syncPlottingManagerPayloads(makeBaseScene(nodes))
    const mgr = synced.nodes?.find((n) => n.id === "mk-mgr")
    assert.ok(mgr && Array.isArray(mgr.props?.items) && mgr.props.items.length === 2)
    const tsv = formatPlottingTsv(makeBaseScene(nodes), "mk-mgr")
    assert.ok(tsv.includes("k1\t点1\t1,2,3"))
  })

  it("enforces military symbol control-point min/max bounds and interactive commit", () => {
    let seq = 0
    const nextId = () => `mp-${++seq}`
    assert.equal(MILITARY_PLOT_SPECS["military-attack-arrow"].minPoints, 3)
    assert.equal(MILITARY_PLOT_SPECS["military-double-arrow"].maxPoints, 5)
    assert.equal(MILITARY_PLOT_SPECS["military-gathering-place"].minPoints, 3)
    assert.equal(MILITARY_PLOT_SPECS["military-gathering-place"].maxPoints, 3)

    const arrowPreset = TWIN_3D_PRESETS.find((p) => p.nodeProps?.kitPieceType === "military-double-arrow")!
    const created = buildTwinPlottingCreationResult(makeBaseScene(), arrowPreset, nextId, [0, 0, 0])
    const auth = created.plottingAuthoring!
    const tooFew = validateAndCommitPlottingAuthoring(
      created.nextScene,
      { ...auth, draftPoints: [[0, 0, 0], [5, 0, 0]] },
      nextId,
    )
    assert.equal(tooFew.ok, false)

    const tooMany = validateAndCommitPlottingAuthoring(
      created.nextScene,
      {
        ...auth,
        draftPoints: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 0, 0], [5, 0, 0]],
      },
      nextId,
    )
    assert.equal(tooMany.ok, false)

    const valid = validateAndCommitPlottingAuthoring(
      created.nextScene,
      { ...auth, draftPoints: [[0, 0, 0], [4, 0, 0], [4, 0, 4], [0, 0, 4]] },
      nextId,
    )
    assert.equal(valid.ok, true)

    const toolbarHtml = renderToStaticMarkup(
      React.createElement(TwinPlottingViewportToolbar, {
        scene: created.nextScene,
        plottingAuthoring: { ...auth, draftPoints: [[0, 0, 0], [2, 0, 0]] },
      }),
    )
    assert.ok(toolbarHtml.includes("军事标绘绘制"))
    assert.ok(toolbarHtml.includes("2 / 3..5"))
  })

  it("renders PlottingNodeInspector and Data-tab bindings across plotting types", () => {
    let seq = 0
    const nextId = () => `insp-${++seq}`
    const noop = () => {}
    const heatmapPreset = TWIN_3D_PRESETS.find((p) => p.name === "热力图-立住")!
    const hmCreated = buildTwinPlottingCreationResult(makeBaseScene(), heatmapPreset, nextId)

    const inspHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: hmCreated.nextScene,
          selectedLayer: null,
          selectedTarget: { kind: "node", id: hmCreated.createdNode.id },
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(inspHtml.includes("data-plotting-mode=\"heatmap\""))
    assert.ok(inspHtml.includes("热力图-立体柱"))
    assert.ok(inspHtml.includes("柱体粗细"))
    assert.ok(inspHtml.includes("最大值倍率"))
    assert.ok(inspHtml.includes("渐变权重"))
    assert.ok(inspHtml.includes("最大高度"))
    assert.ok(inspHtml.includes("热力圈颜色"))

    const mkPreset = TWIN_3D_PRESETS.find((p) => p.name === "定位-A")!
    const mkCreated = buildTwinPlottingCreationResult(makeBaseScene(), mkPreset, nextId)
    const mkDataHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardId: "board-1::whale-1",
          boardName: "三维孪生",
          scene: makeEditableScene(mkCreated.nextScene.nodes ?? []),
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: null,
          activeTab: "data",
          onTabChange: noop,
          stateMode: "default",
          onStateModeChange: noop,
          grid: false,
          onGridChange: noop,
          rulers: false,
          onRulersChange: noop,
          onSelectBoard: noop,
          onUpdateSettings: noop,
          onBackgroundChange: noop,
          onUpdateLayer: noop,
          dataSources: [],
          selectedTwinTarget: { kind: "node", id: mkCreated.createdNode.id },
          isTwinEditMode: true,
          onUpdateTwinScene: noop,
        }),
      ),
    )
    assert.ok(mkDataHtml.includes("数据标记层"))
    assert.ok(mkDataHtml.includes("复制自由标记数据"))

    const milNode: TwinSceneNode = {
      id: "mil-solid",
      name: "立体箭头",
      kind: "militaryPlot",
      props: {
        kitPieceType: "military-attack-arrow",
        clampToGround: false,
        solidHeight: 3.5,
      },
    }
    const milHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PlottingNodeInspector, {
          scene: makeBaseScene([milNode]),
          node: milNode,
          onPatchNode: () => {},
        }),
      ),
    )
    assert.ok(milHtml.includes("立体高度"))

    const dataChild: TwinSceneNode = {
      id: "data-m1",
      name: "数据标记点",
      kind: "marker",
      props: { kitPieceType: "data-marker-v2", "from-data": true },
    }
    const childHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PlottingNodeInspector, {
          scene: makeBaseScene([dataChild]),
          node: dataChild,
          onPatchNode: () => {},
        }),
      ),
    )
    assert.ok(childHtml.includes("位置字段处于只读锁定状态"))
    const added = addPlottingChildInstance(mkCreated.nextScene, mkCreated.createdNode.id, nextId, [1, 0, 2])
    assert.ok(added.childNode)

    // Verify new marker-manager-v2 / fence-manager / tube-marker-manager / fusion-v2 inspector options
    const mkMgrHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PlottingNodeInspector, {
          scene: mkCreated.nextScene,
          node: mkCreated.createdNode,
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(mkMgrHtml.includes("状态样式配置"))
    assert.ok(mkMgrHtml.includes("背景跟随文本"))
    assert.ok(mkMgrHtml.includes("全局缩放"))
    assert.ok(mkMgrHtml.includes("文字无光照"))

    const fenceMgrNode: TwinSceneNode = {
      id: "fence-mgr-1",
      name: "围栏管理器",
      kind: "fence",
      props: { kitPieceType: "fence-manager" },
    }
    const fenceHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PlottingNodeInspector, {
          scene: makeBaseScene([fenceMgrNode]),
          node: fenceMgrNode,
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(fenceHtml.includes("顶部光管发光贴图"))
    assert.ok(fenceHtml.includes("LOD 与交互状态"))

    const tubeMgrNode: TwinSceneNode = {
      id: "tube-mgr-1",
      name: "管道管理器",
      kind: "pipeline",
      props: { kitPieceType: "tube-marker-manager" },
    }
    const tubeHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PlottingNodeInspector, {
          scene: makeBaseScene([tubeMgrNode]),
          node: tubeMgrNode,
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(tubeHtml.includes("泛光自适应"))

    const fusNode: TwinSceneNode = {
      id: "fus-1",
      name: "视频融合子项",
      kind: "videoFusion",
      props: { kitPieceType: "fusion-v2" },
    }
    const fusHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PlottingNodeInspector, {
          scene: makeBaseScene([fusNode]),
          node: fusNode,
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(fusHtml.includes("透视相机与投影控制"))
  })

  it("enforces interactive 3D gizmo modes, live hover preview, direction handles & plotting triggers", () => {
    assert.equal(getAllowedPlottingGizmoModes({ kind: "primitive", props: {} }), null)
    for (const [kind, piece] of [
      ["marker", "marker-v2"],
      ["marker", "marker-manager-v2"],
      ["flyline", "flyline-manager"],
      ["flyline", "flyline"],
      ["fence", "fence"],
      ["fence", "electronic-fence"],
      ["pipeline", "tube-marker"],
      ["streamer", "light-trail"],
      ["polygon", "polygon"],
      ["heatmap", "heatmap"],
      ["videoFusion", "fusion-v2"],
      ["videoFusion", "plane-video-fusion"],
      ["militaryPlot", "military-attack-arrow"],
    ] as const) {
      assert.deepEqual(
        getAllowedPlottingGizmoModes({ kind, props: { kitPieceType: piece } }),
        ["translate", "rotate", "scale"],
      )
    }
    assert.deepEqual(
      getAllowedPlottingGizmoModes({ kind: "marker", props: { kitPieceType: "data-marker-v2" } }),
      ["rotate", "scale"],
    )
    assert.deepEqual(
      getAllowedPlottingGizmoModes({ kind: "pipeline", props: { kitPieceType: "data-tube-marker" } }),
      ["translate", "rotate"],
    )
    assert.deepEqual(
      getAllowedPlottingGizmoModes({ kind: "videoFusion", props: { kitPieceType: "data-fusion-v2" } }),
      ["rotate"],
    )
    assert.deepEqual(
      getAllowedPlottingGizmoModes({ kind: "transformGroup", props: { kitPieceType: "military-plot-layer" } }),
      [],
    )

    // Verify interactive hover preview, 2-point directional flyline commit, and draggable endpoint/aim handles
    let seq = 0
    const nextId = () => `ix-${++seq}`
    const flyPreset = TWIN_3D_PRESETS.find((p) => p.name === "曳光箭头")!
    const flyCreated = buildTwinPlottingCreationResult(makeBaseScene(), flyPreset, nextId)
    assert.equal(flyCreated.plottingAuthoring?.completionMode, "fixed-count")
    assert.equal(flyCreated.plottingAuthoring?.maxPoints, 2)
    const hoveredFly = applyPlottingAuthoringHoverPreview(
      flyCreated.nextScene,
      { ...flyCreated.plottingAuthoring!, draftPoints: [[-4, 0, -2]] },
      [6, 0, 4],
    )
    const flyHandlesPreview = getPlottingControlHandles(hoveredFly, flyCreated.createdNode.id)
    assert.ok(flyHandlesPreview && flyHandlesPreview.handles.length === 2)
    assert.deepEqual(flyHandlesPreview.handles[0].worldPos, [-4, 0, -2])
    assert.deepEqual(flyHandlesPreview.handles[1].worldPos, [6, 0, 4])

    const draggedFly = updatePlottingControlHandleWorld(
      hoveredFly,
      flyCreated.createdNode.id,
      1,
      [8, 0, -3],
    )
    const updatedHandles = getPlottingControlHandles(draggedFly, flyCreated.createdNode.id)
    assert.deepEqual(updatedHandles?.handles[1].worldPos, [8, 0, -3])

    const polyPreset = TWIN_3D_PRESETS.find((p) => p.name === "黄色多边形")!
    const polyCreated = buildTwinPlottingCreationResult(makeBaseScene(), polyPreset, nextId)
    const insertedPoly = insertPlottingMidpointHandleWorld(
      polyCreated.nextScene,
      polyCreated.createdNode.id,
      0,
      [0, 0, -5],
    )
    assert.ok(insertedPoly && insertedPoly.insertedIndex === 1)
    assert.equal(
      getPlottingControlHandles(insertedPoly.nextScene, polyCreated.createdNode.id)?.handles.length,
      5,
    )

    const vfPreset = TWIN_3D_PRESETS.find((p) => p.name === "投影视频融合")!
    const vfCreated = buildTwinPlottingCreationResult(makeBaseScene(), vfPreset, nextId)
    const aimedVf = updatePlottingControlHandleWorld(
      vfCreated.nextScene,
      vfCreated.createdNode.id,
      0,
      [6, 0, 0],
    )
    const aimedNode = aimedVf.nodes?.find((n) => n.id === vfCreated.createdNode.id)
    assert.ok(aimedNode && Math.abs((aimedNode.rotationDeg?.[1] ?? 0) + 90) < 1)

    const mkTrigs = getTwin3dTriggerOptions({
      id: "mk-mgr",
      name: "标记管理器",
      kind: "marker",
    }).map((t) => t.value)
    assert.ok(mkTrigs.includes("markerHover"))
    assert.ok(mkTrigs.includes("markerUnhover"))
    assert.ok(mkTrigs.includes("carouselEnd"))

    const flyTrigs = getTwin3dTriggerOptions({
      id: "fly-mgr",
      name: "飞线管理器",
      kind: "flyline",
    }).map((t) => t.value)
    assert.ok(flyTrigs.includes("markerClick"))
    assert.ok(flyTrigs.includes("markerSelect"))
    assert.ok(flyTrigs.includes("markerDeselect"))
    assert.ok(flyTrigs.includes("markerHover"))
  })

  it("round-trips all extended plotting fields via pure native DTCD FlatBuffers with zero JSON", () => {
    const cases: [TwinSceneNode["kind"], Record<string, unknown>, TwinNodePayload][] = [
      [
        "militaryPlot",
        {
          symbolKind: "military-attack-arrow",
          points: [[0, 0, 0], [2, 0, 1], [6, 0, 0]],
          color: "#ef4444",
          fillColor: "#ef444466",
          strokeWidth: 4,
          animated: true,
          clampToGround: false,
          solidHeight: 2.5,
          activeOutlineColor: "#facc15",
        },
        TwinNodePayload.NodeMilitaryPlotPayload,
      ],
      [
        "heatmap",
        {
          mode: "bar3d",
          renderMode: "bar3d",
          radius: 12,
          intensity: 1.4,
          precision: 0.5,
          blur: 0.9,
          divisions: 48,
          barSize: 1.2,
          barMinHeight: 0.4,
          barBloomWeight: 1.6,
          barGradientWeight: 0.7,
          positionOffset: [1, 0.2, -1],
          rotationYOffset: 30,
          bumpTextureUrl: "/kits/plotting/textures/bump.webp",
          opacityTextureUrl: "/kits/plotting/textures/alpha.webp",
          gradientColors: ["#22c55e", "#ef4444"],
          points: [{ position: [0, 0, 0], value: 85 }],
        },
        TwinNodePayload.NodeHeatmapPayload,
      ],
      [
        "videoFusion",
        {
          kind: "projection",
          targetNodeIds: ["mesh-1"],
          fov: 55,
          size: [16, 9],
          near: 0.5,
          far: 150,
          depthBias: 0.005,
          videoUrl: "/kits/assets/cam.mp4",
          protocolType: "rtsp",
          hlsUrl: "https://media.example.com/cam.m3u8",
          rtspUrl: "rtsp://10.0.0.10/live",
          rtspTransport: "tcp",
          allowH265: true,
          planeDistance: 14,
          backFaceCulling: false,
        },
        TwinNodePayload.NodeVideoFusionPayload,
      ],
    ]

    for (const [kind, props, expectedUnion] of cases) {
      const [unionType, payloadObj] = encodeTwinNodePayload(kind, props)
      assert.equal(unionType, expectedUnion)
      const decoded = decodeTwinNodePayload(unionType, payloadObj)
      for (const [k, v] of Object.entries(props)) {
        if (k !== "points") {
          assert.deepEqual(decoded[k], v, `Round-trip mismatch on ${kind}.${k}`)
        }
      }
    }

    const docNodes: TwinSceneNode[] = cases.map(([kind, props], idx) => ({
      id: `wire-${idx}`,
      name: `wire-${kind}`,
      kind,
      props,
    }))
    const { snapshot } = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "77777777-7777-4777-8777-777777777777",
        name: "Plotting Parity",
        scene: {
          view: "scene",
          schemaVersion: 2,
          nodes: docNodes,
        },
      },
    })
    const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decodedBoard)
    assert.equal(decodedBoard.scene.nodes?.[0]?.props?.clampToGround, false)
    assert.equal(decodedBoard.scene.nodes?.[0]?.props?.solidHeight, 2.5)
    assert.equal(decodedBoard.scene.nodes?.[0]?.props?.activeOutlineColor, "#facc15")
    assert.equal(decodedBoard.scene.nodes?.[1]?.props?.renderMode, "bar3d")
    assert.equal(decodedBoard.scene.nodes?.[1]?.props?.divisions, 48)
    assert.equal(decodedBoard.scene.nodes?.[2]?.props?.rtspUrl, "rtsp://10.0.0.10/live")
    assert.equal(decodedBoard.scene.nodes?.[2]?.props?.backFaceCulling, false)
    for (const n of decodedBoard.scene.nodes ?? []) {
      for (const [pk, pv] of Object.entries(n.props ?? {})) {
        assert.ok(!pk.endsWith("Json") && !pk.endsWith("_json"), `Unexpected JSON prop key ${pk}`)
        if (typeof pv === "string" && (pv.trim().startsWith("{") || pv.trim().startsWith("["))) {
          assert.fail(`Unexpected JSON string value in ${pk}: ${pv}`)
        }
      }
    }
  })
})
