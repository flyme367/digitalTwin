import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "../components/ui/tooltip"
import { ComponentRail, filterComponentPresets } from "../components/ComponentRail"
import { resolveEngineCameraOverride } from "../components/EditorViewport"
import { GeoJsonImportDialog } from "../components/GeoJsonImportDialog"
import {
  InspectorPanel,
  TWIN_3D_BASE_TRIGGERS,
  isFrustumTriggerAllowedForNode,
} from "../components/InspectorPanel"
import { LayerList } from "../components/LayerList"
import { syncPairedTwinNodesForLayerPatch } from "../components/SceneEditor"
import { Twin3DCardThumb } from "../components/Twin3DMenuIcons"
import { Map3dNodeInspector } from "../components/inspector/Map3dNodeInspector"
import {
  applyMaterialOptionPatch,
  applyNodeSchemaOptionPatch,
  applyP01OptionPatch,
  applyP02OptionPatch,
  twinNodeToSchemaOptions,
  twinSceneToP01Options,
} from "../components/inspector/TwinNodeInspector"
import { parseMarkerActionTarget } from "../lib/layerInteractions"
import type { TwinSceneDocument } from "../lib/twinSceneTypes"
import { buildOfficialWhaleTwinScene } from "../lib/whaleTwinPresets"
import {
  DEFAULT_BOARD_SETTINGS,
  createDefaultTwinScene,
  type EditableLayer,
  type EditableScene,
  type Twin3DPreset,
} from "../lib/editorTypes"
import {
  TWIN_3D_PRESETS,
  getTwin3DSecondaryCategories,
  getTwin3DTertiaryTags,
} from "../lib/twin3dCatalog"
import { SYNCED_MAP3D_CATALOG } from "../lib/twin3dMapCatalogData"
import { resolveSceneWithTwinDataBindings } from "../lib/twinDataBinding"
import {
  buildTwinFxOrSceneCreationResult,
  canDeleteTwinNode,
  canDragTwinNode,
  canReparentTwinNode,
} from "../lib/twinFxSceneAuthoring"
import { createPublished3dDtevDispatcher } from "../charts/publishedBoard"
import {
  applyAllMap3dNameControls,
  applyMap3dChangeToCurrentOrigin,
  applyMap3dDrillDownInScene,
  applyMap3dLookAtCamera,
  applyMap3dOriginDecision,
  buildGeoJsonMap3dCreationResult,
  buildMap3dLinkedShowcaseForeboard,
  buildMap3dRegionVisualOverlayNodes,
  buildSampleMap3dPoiRows,
  buildSampleMap3dTimelineRows,
  buildTwinMap3dCreationResult,
  canApplyOriginOnMap3dNode,
  canReorderMap3dNode,
  collectMap3dElementUids,
  collectMap3dTimelinePlans,
  collectMap3dTourPlans,
  computeMap3dNodeWorldBounds,
  convertGeoJsonToMap3dGeoPack,
  countMap3dDescendantMeshes,
  enforceMap3dExclusiveSelection,
  extractMap3dLinkageBroadcast,
  findLegacyMap3dUpgradeTargets,
  findMap3dRegionByCategoryName,
  getMap3dDrillStack,
  isMap3dChildHiddenByShowChildren,
  isMap3dMeshNode,
  isMap3dPreset,
  isMap3dRootNode,
  isMap3dSubGroupNode,
  isMap3dVisibleUnderCityOrigin,
  normalizeAdminRegionName,
  parseGeoJsonToMap3dFeatures,
  projectLonLatToMap3dLocalXZ,
  resolveAdminRegionAdcode,
  resolveMap3dPoiClickPopupMeta,
  resolveMap3dRegionDefaultPosition,
  sampleMap3dColorRamp,
  syncShowcaseForeboardWithMap3d,
  upgradeLegacyMap3dInScene,
  type Map3dGeoPack,
} from "../lib/twinMap3dAuthoring"
import { serializeCanvasDocument } from "../lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
} from "../lib/twinSceneTypes"
import { decodeCanvasDocumentToBoard } from "../lib/twinSceneWire"
import { isMaterialAssignableNode } from "../lib/twinSurfaceAuthoring"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BACKEND_ROOT = path.resolve(__dirname, "../../..")
const THUMBS_DIR = path.join(BACKEND_ROOT, "kits", "map3d", "thumbs")

function createEmptyEditable3dScene(): EditableScene {
  const base = createDefaultTwinScene("3d-empty")
  return {
    ...base,
    view: "scene",
    cuboids: [],
    nodes: base.nodes ?? [],
    materials: base.materials ?? [],
    cameras: base.cameras ?? [createDefaultTwinCamera()],
    sceneSettings: base.sceneSettings ?? createDefaultTwinSceneSettings(),
  }
}

describe("ShanHaiBi 1:1 模型 > 3D地图 Parity Suite", () => {
  it("exposes exact 71 synced 3D map presets (34 写实风 + 37 科技风) + 导入geojson card (= 72) and all 71 WebP thumbnails", () => {
    const modelSubcats = getTwin3DSecondaryCategories("model")
    const mapSubcat = modelSubcats.find((s) => s.id === "3D地图")
    assert.ok(mapSubcat, "模型 > 3D地图 secondary category must exist")
    assert.deepEqual(mapSubcat.addAction, {
      id: "add-map3d-geojson",
      label: "导入geojson",
      actionKind: "import-map3d-geojson",
    })
    assert.deepEqual(getTwin3DTertiaryTags("model", "3D地图"), ["全部", "写实风", "科技风"])

    const mapPresets = TWIN_3D_PRESETS.filter(
      (p) => p.twinCategory === "model" && p.subCategory === "3D地图",
    )
    assert.equal(mapPresets.length, 71, "3D地图 must have 71 presets (+ 1 导入geojson card = 72)")
    const realistic = mapPresets.filter((p) => p.tertiaryTag === "写实风")
    const tech = mapPresets.filter((p) => p.tertiaryTag === "科技风")
    assert.equal(realistic.length, 34, "写实风 must have 34 map presets (+ 导入geojson = 35)")
    assert.equal(tech.length, 37, "科技风 must have 37 map presets (+ 导入geojson = 38)")

    // Verify exact upstream ShanHaiBi naming quirks
    const names = mapPresets.map((p) => p.name)
    assert.equal(names[0], "安徽省")
    assert.equal(names[4], "西藏藏族自治区")
    assert.equal(names[15], "黑龙江")
    assert.equal(names[20], "江西省")
    assert.equal(names[32], "江西省")
    assert.equal(names[33], "山东省科技风")
    assert.equal(names[38], "西藏自治区_科技风")
    assert.equal(names[51], "黑龙江省_科技风")
    assert.equal(names[67], "中国地图科技风_科技风")
    assert.equal(names[68], "中国写实风")
    assert.equal(names[69], "庐山市_科技风")
    assert.equal(names[70], "江西省-九江市")

    // Every single synced entry must have a real WebP thumbnail on disk & valid outline polygon
    assert.equal(SYNCED_MAP3D_CATALOG.length, 71)
    for (let i = 0; i < SYNCED_MAP3D_CATALOG.length; i += 1) {
      const entry = SYNCED_MAP3D_CATALOG[i]!
      assert.ok(isMap3dPreset(mapPresets[i]))
      assert.ok(entry.outlinePoints.length >= 12, `${entry.name} outline polygon too small`)
      assert.ok(entry.subRegions.length >= 1, `${entry.name} subRegions empty`)
      const fileName = path.basename(entry.thumbnailUrl)
      const absThumb = path.join(THUMBS_DIR, fileName)
      assert.ok(fs.existsSync(absThumb), `Missing thumbnail on disk: ${absThumb}`)
      const stat = fs.statSync(absThumb)
      assert.ok(stat.size > 200, `Thumbnail file ${fileName} is unexpectedly empty`)
    }

    // Verify ComponentRail and Twin3DCardThumb render clean markup
    const thumbHtml = renderToStaticMarkup(
      React.createElement(Twin3DCardThumb, { preset: mapPresets[33]! }),
    )
    assert.ok(thumbHtml.includes("/kits/map3d/thumbs/3d-map-34.webp"))

    const railHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ComponentRail, {
          mode: "3d",
          onAddPreset: () => {},
          onImportMap3dGeoJson: () => {},
        }),
      ),
    )
    assert.ok(railHtml.includes("模型"))

    const allFiltered = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "model",
      subCategory: "3D地图",
      tertiaryTag: "全部",
      normalizedQuery: "",
    })
    const realisticFiltered = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "model",
      subCategory: "3D地图",
      tertiaryTag: "写实风",
      normalizedQuery: "",
    })
    const techFiltered = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "model",
      subCategory: "3D地图",
      tertiaryTag: "科技风",
      normalizedQuery: "",
    })
    assert.equal(allFiltered.length, 71)
    assert.equal(realisticFiltered.length, 34)
    assert.equal(techFiltered.length, 37)
  })

  it("builds 1:1 sub-node hierarchies, transforms, and PBR materials for 科技风 (49 meshes) and 写实风", () => {
    const baseScene = createEmptyEditable3dScene()
    const shandongTech = TWIN_3D_PRESETS.find((p) => p.name === "山东省科技风")!
    let seq = 0
    const techRes = buildTwinMap3dCreationResult({
      scene: baseScene,
      preset: shandongTech,
      makeId: () => `sd-${++seq}`,
    })

    assert.equal(techRes.rootNode.name, "山东省科技风")
    assert.equal(techRes.rootNode.kind, "gltfModel")
    assert.deepEqual(techRes.rootNode.rotationDeg, [0, 180, 0])
    assert.deepEqual(techRes.rootNode.scale, [1, 1, -1])
    assert.equal(
      countMap3dDescendantMeshes(techRes.rootNode.id, techRes.nextScene.nodes ?? []),
      49,
      "山东省科技风 (16 cities) must have 1 发光 + 16 * 3 = 49 meshes",
    )
    const matNames = (techRes.nextScene.materials ?? []).map((m) => m.name)
    assert.ok(matNames.includes("发光"))
    assert.ok(matNames.includes("表面"))
    assert.ok(matNames.includes("侧边"))
    assert.ok(matNames.includes("__GLTFLoader._default"))
    const techSurfaceMat = (techRes.nextScene.materials ?? []).find((m) => m.name === "表面")!
    const techSideMat = (techRes.nextScene.materials ?? []).find((m) => m.name === "侧边")!
    assert.equal(techSurfaceMat.pbr?.albedoTextureUrl, "builtin://map3d-tech-surface")
    assert.deepEqual(techSurfaceMat.pbr?.albedoUvScale, [36, 36])
    assert.equal(techSideMat.pbr?.albedoTextureUrl, "builtin://map3d-tech-side")
    const techNodes = techRes.nextScene.nodes ?? []
    const techJinanGroup = techNodes.find(
      (n) => isMap3dSubGroupNode(n) && n.props?.mapSubRegionName === "济南市",
    )!
    const techJinanChildren = techNodes.filter((n) => n.parentId === techJinanGroup.id)
    assert.equal(
      techJinanChildren.length,
      3,
      "科技风 cityGroup must parent surface, side, and border together for unified 60fps lift",
    )
    assert.equal(techJinanChildren[0]!.props?.height, 0.092, "科技风 slab must use sleek 0.092 height")

    // Routed under 模型层
    const modelFolder = (techRes.nextScene.nodes ?? []).find(
      (n) => n.id === techRes.rootNode.parentId,
    )
    assert.equal(modelFolder?.name, "模型层")

    // 写实风: Scene Collection -> Export, 江苏省, Empty; scale [1, 8, -1]
    const jiangsuReal = TWIN_3D_PRESETS.find((p) => p.name === "江苏省")!
    const realRes = buildTwinMap3dCreationResult({
      scene: techRes.nextScene,
      preset: jiangsuReal,
      makeId: () => `js-${++seq}`,
    })
    assert.deepEqual(realRes.rootNode.scale, [1, 8, -1])
    const sceneCollection = (realRes.nextScene.nodes ?? []).find(
      (n) => n.parentId === realRes.rootNode.id && n.name === "Scene Collection",
    )
    assert.ok(sceneCollection, "写实风 map must contain Scene Collection group")
    const scChildren = (realRes.nextScene.nodes ?? [])
      .filter((n) => n.parentId === sceneCollection.id)
      .map((n) => n.name)
    assert.deepEqual(scChildren, ["Export", "江苏省", "Empty"])

    // 中国写实风 uses scale [1, 2, -1]
    const chinaReal = TWIN_3D_PRESETS.find((p) => p.name === "中国写实风")!
    const chinaRes = buildTwinMap3dCreationResult({
      scene: baseScene,
      preset: chinaReal,
      makeId: () => `cn-${++seq}`,
    })
    assert.deepEqual(chinaRes.rootNode.scale, [1, 2, -1])
  })

  it("handles GeoJSON import (Polygon + MultiPolygon) and origin confirmation dialog (确认 vs 取消)", () => {
    const sampleGeoJson = JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { name: "南山区" },
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [113.88, 22.48],
                [113.99, 22.48],
                [113.99, 22.58],
                [113.88, 22.58],
                [113.88, 22.48],
              ],
            ],
          },
        },
        {
          type: "Feature",
          properties: { name: "福田区" },
          geometry: {
            type: "MultiPolygon",
            coordinates: [
              [
                [
                  [114.01, 22.51],
                  [114.08, 22.51],
                  [114.08, 22.57],
                  [114.01, 22.57],
                  [114.01, 22.51],
                ],
              ],
            ],
          },
        },
      ],
    })

    const badParse = parseGeoJsonToMap3dFeatures("{broken json", "深圳")
    assert.equal(badParse.ok, false)

    const parsed = parseGeoJsonToMap3dFeatures(sampleGeoJson, "深圳市自定义")
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.features.length, 2)

    let seq = 0
    const created = buildGeoJsonMap3dCreationResult({
      scene: createEmptyEditable3dScene(),
      parsed,
      fileName: "shenzhen.geojson",
      makeId: () => `gj-${++seq}`,
    })
    assert.equal(created.rootNode.name, "深圳市自定义")
    assert.equal(
      countMap3dDescendantMeshes(created.rootNode.id, created.nextScene.nodes ?? []),
      7,
      "1 发光 + 2 districts * 3 meshes = 7 meshes",
    )

    // Origin confirmation: 确认 creates named origin, activates it & keeps position [0, 0, 0]
    const confirmedScene = applyMap3dOriginDecision(
      created.nextScene,
      created.originPrompt,
      true,
    )
    const originsAfterConfirm = confirmedScene.sceneSettings?.worldOrigin?.presets ?? []
    assert.ok(originsAfterConfirm.some((o) => o.name === "深圳市自定义"))
    assert.equal(
      confirmedScene.sceneSettings?.worldOrigin?.activePresetIndex,
      originsAfterConfirm.length - 1,
    )
    const confirmedRoot = (confirmedScene.nodes ?? []).find(
      (n) => n.id === created.rootNode.id,
    )
    assert.ok(confirmedRoot)
    assert.deepEqual(confirmedRoot.position, [0, 0, 0])

    // Origin cancellation: 取消 keeps 位置1 unchanged AND keeps the map visible in viewport at [0, 0, 0]
    const cancelledScene = applyMap3dOriginDecision(
      created.nextScene,
      created.originPrompt,
      false,
    )
    const originsAfterCancel = cancelledScene.sceneSettings?.worldOrigin?.presets ?? []
    assert.equal(originsAfterCancel.length, 1)
    assert.equal(originsAfterCancel[0]?.name, "位置1")
    const cancelledRoot = (cancelledScene.nodes ?? []).find(
      (n) => n.id === created.rootNode.id,
    )
    assert.ok(cancelledRoot)
    assert.deepEqual(cancelledRoot.position, [0, 0, 0])

    // All generated 3D map PBR materials must be double-sided (backfaceCulling: false)
    for (const mat of created.nextScene.materials ?? []) {
      if (mat.props?.ownerMapId === created.rootNode.id && mat.pbr) {
        assert.equal(mat.pbr.backfaceCulling, false)
        assert.equal(mat.pbr.twoSidedLighting, true)
      }
    }
  })

  it("enforces all ShanHaiBi layer association constraints (sub-node lockouts, 材质, 动效, 显示子元素, 子元素选中互斥)", () => {
    let seq = 0
    const shandong = TWIN_3D_PRESETS.find((p) => p.name === "山东省科技风")!
    const { nextScene, rootNode } = buildTwinMap3dCreationResult({
      scene: createEmptyEditable3dScene(),
      preset: shandong,
      makeId: () => `rule-${++seq}`,
    })
    const nodes = nextScene.nodes ?? []
    const subGroup = nodes.find((n) => isMap3dSubGroupNode(n))!
    const subMesh = nodes.find((n) => isMap3dMeshNode(n))!

    // Tree drag / reparent / delete / origin / reorder rules
    assert.equal(canDragTwinNode(rootNode, nodes), false)
    assert.equal(canDragTwinNode(subGroup, nodes), false)
    assert.equal(canDragTwinNode(subMesh, nodes), false)
    assert.equal(canReparentTwinNode(subMesh, rootNode, nodes), false)
    assert.equal(canDeleteTwinNode(rootNode, null), true)
    assert.equal(canDeleteTwinNode(subGroup, null), false)
    assert.equal(canDeleteTwinNode(subMesh, null), false)
    assert.equal(canApplyOriginOnMap3dNode(rootNode), true)
    assert.equal(canApplyOriginOnMap3dNode(subGroup), false)
    assert.equal(canApplyOriginOnMap3dNode(subMesh), false)
    assert.equal(canReorderMap3dNode(rootNode), true)
    assert.equal(canReorderMap3dNode(subGroup), false)
    assert.equal(canReorderMap3dNode(subMesh), false)

    // Material assignability: rejected on root & 模型组, accepted on child Mesh
    assert.equal(isMaterialAssignableNode(rootNode, nextScene.materials), false)
    assert.equal(isMaterialAssignableNode(subGroup, nextScene.materials), false)
    assert.equal(isMaterialAssignableNode(subMesh, nextScene.materials), true)

    // 显示子元素 gating
    assert.equal(isMap3dChildHiddenByShowChildren(subMesh, nodes), false)
    const hiddenChildrenNodes = nodes.map((n) =>
      n.id === rootNode.id
        ? { ...n, props: { ...n.props, "show-children": false, showSubElements: false } }
        : n,
    )
    assert.equal(isMap3dChildHiddenByShowChildren(subMesh, hiddenChildrenNodes), true)

    // 子元素选中互斥
    const twoMeshes = nodes.filter((n) => isMap3dMeshNode(n)).slice(0, 2)
    assert.deepEqual(
      enforceMap3dExclusiveSelection([twoMeshes[0]!.id, twoMeshes[1]!.id], nodes),
      [twoMeshes[0]!.id],
    )

    // 动效 rules: 路径动画 allowed, 爆炸动画 allowed, 分层动画 blocked with "当前组件无法添加分层动画", 轮播动画 in 动画层
    const makeLayer = (args: {
      id: string
      name: string
      center: [number, number, number]
      size: [number, number, number]
      materialId?: string
      nodeExt?: Record<string, unknown>
    }): EditableLayer => ({
      id: args.id,
      name: args.name,
      category: "3d",
      center: args.center,
      size: args.size,
      color: [1, 1, 1],
      nodeExt: args.nodeExt,
    })

    const layerAnimPreset = TWIN_3D_PRESETS.find((p) => p.name === "分层动画")! as Twin3DPreset
    const layerAnimRes = buildTwinFxOrSceneCreationResult({
      scene: nextScene,
      preset: layerAnimPreset,
      selectedTwinTarget: { kind: "node", id: rootNode.id },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: false,
      defaultCameraPose: { position: [10, 10, 10], target: [0, 0, 0] },
      makeId: () => `fx-${++seq}`,
      buildLayer: makeLayer,
    })
    assert.deepEqual(layerAnimRes, { ok: false, error: "当前组件无法添加分层动画" })

    const explodePreset = TWIN_3D_PRESETS.find((p) => p.name === "爆炸动画")! as Twin3DPreset
    const explodeRes = buildTwinFxOrSceneCreationResult({
      scene: nextScene,
      preset: explodePreset,
      selectedTwinTarget: { kind: "node", id: rootNode.id },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: false,
      defaultCameraPose: { position: [10, 10, 10], target: [0, 0, 0] },
      makeId: () => `fx-${++seq}`,
      buildLayer: makeLayer,
    })
    assert.equal(explodeRes.ok, true)

    const pathPreset = TWIN_3D_PRESETS.find((p) => p.name === "路径动画")! as Twin3DPreset
    const pathRes = buildTwinFxOrSceneCreationResult({
      scene: nextScene,
      preset: pathPreset,
      selectedTwinTarget: { kind: "node", id: rootNode.id },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: false,
      defaultCameraPose: { position: [10, 10, 10], target: [0, 0, 0] },
      makeId: () => `fx-${++seq}`,
      buildLayer: makeLayer,
    })
    assert.equal(pathRes.ok, true)
  })

  it("renders 1:1 right-side config menus (样式, 数据 由名称控制, 代码 更多 mesh数量) & evaluates runtime overrides + FlatBuffers DTCD round-trip", () => {
    let seq = 0
    const shandong = TWIN_3D_PRESETS.find((p) => p.name === "山东省科技风")!
    const created = buildTwinMap3dCreationResult({
      scene: createEmptyEditable3dScene(),
      preset: shandong,
      makeId: () => `ui-${++seq}`,
    })
    const sceneWithData: EditableScene = {
      ...created.nextScene,
      nodes: (created.nextScene.nodes ?? []).map((n) =>
        n.id === created.rootNode.id
          ? {
              ...n,
              props: {
                ...n.props,
                dataSourceScope: "own",
                controlVisibleNameField: "name",
                controlVisibleValueField: "visible",
                controlColorNameField: "name",
                controlColorValueField: "color",
                ownDataJson: JSON.stringify([
                  { name: "济南市", visible: true, color: "#ef4444" },
                  { name: "青岛市", visible: false, color: "#22c55e" },
                ]),
              },
            }
          : n,
      ),
    }

    const nodes = sceneWithData.nodes ?? []
    const rootNode = nodes.find((n) => isMap3dRootNode(n))!
    const groupNode = nodes.find((n) => isMap3dSubGroupNode(n))!
    const meshNode = nodes.find((n) => isMap3dMeshNode(n) && n.props?.mapMeshPart === "surface")!

    const twinDocWithData = { ...sceneWithData, schemaVersion: 2 }

    // 1. Root 场景模型 style inspector
    const rootStyleHtml = renderToStaticMarkup(
      React.createElement(Map3dNodeInspector, {
        scene: twinDocWithData,
        node: rootNode,
        selectedLayer: created.layer,
        onSelectTarget: () => {},
        onUpdateScene: () => {},
      }),
    )
    for (const label of [
      "场景模型",
      "v4.7.14",
      "选择设置",
      "使用独立原点",
      "选择原点",
      "子元素选中互斥",
      "模型设置",
      "模型文件",
      "显示子元素",
      "启用预热",
      "变换",
      "面板",
      "物理仿真",
      "空间位置检测",
    ]) {
      assert.ok(rootStyleHtml.includes(label), `Root inspector missing label: ${label}`)
    }

    // 2. Child 模型组 style inspector
    const groupStyleHtml = renderToStaticMarkup(
      React.createElement(Map3dNodeInspector, {
        scene: twinDocWithData,
        node: groupNode,
        onSelectTarget: () => {},
        onUpdateScene: () => {},
      }),
    )
    assert.ok(groupStyleHtml.includes("模型组"))
    assert.ok(groupStyleHtml.includes("整体垂直面向相机"))
    assert.ok(!groupStyleHtml.includes("模型设置"))

    // 3. Child 网格模型 (Mesh) style inspector (all 16 controls + 材质 bar)
    const meshStyleHtml = renderToStaticMarkup(
      React.createElement(Map3dNodeInspector, {
        scene: twinDocWithData,
        node: meshNode,
        onSelectTarget: () => {},
        onUpdateScene: () => {},
      }),
    )
    for (const label of [
      "网格模型",
      "材质：表面",
      "接受贴花",
      "碰撞检测",
      "转向相机",
      "产生阴影",
      "接受阴影",
      "不透明度(%)",
      "不参与浅水模拟",
      "使用顶点颜色",
      "alphaIndex",
      "设置反射厚度",
      "VR地面",
      "热扭曲",
    ]) {
      assert.ok(meshStyleHtml.includes(label), `Mesh inspector missing label: ${label}`)
    }

    // 4. InspectorPanel `数据` tab (`由名称控制`) & `代码` tab (`更多` -> `mesh数量` = 49)
    const dataTabHtml = renderToStaticMarkup(
      React.createElement(InspectorPanel, {
        boardName: "3D空场景",
        scene: sceneWithData,
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: created.layer,
        activeTab: "data",
        onTabChange: () => {},
        stateMode: "default",
        onStateModeChange: () => {},
        grid: true,
        onGridChange: () => {},
        rulers: true,
        onRulersChange: () => {},
        onSelectBoard: () => {},
        onUpdateSettings: () => {},
        onBackgroundChange: () => {},
        onUpdateLayer: () => {},
        isTwinEditMode: true,
        selectedTwinTarget: { kind: "node", id: rootNode.id },
      }),
    )
    for (const label of [
      "由名称控制",
      "控制显示",
      "控制颜色",
      "物体名称",
      "物体颜色",
      "联动字段绑定",
      "数据联动",
      "数据筛选",
      "看板公共数据",
      "组件自有数据",
    ]) {
      assert.ok(dataTabHtml.includes(label), `Data tab missing label: ${label}`)
    }

    const codeTabHtml = renderToStaticMarkup(
      React.createElement(InspectorPanel, {
        boardName: "3D空场景",
        scene: sceneWithData,
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: created.layer,
        activeTab: "code",
        onTabChange: () => {},
        stateMode: "default",
        onStateModeChange: () => {},
        grid: true,
        onGridChange: () => {},
        rulers: true,
        onRulersChange: () => {},
        onSelectBoard: () => {},
        onUpdateSettings: () => {},
        onBackgroundChange: () => {},
        onUpdateLayer: () => {},
        isTwinEditMode: true,
        selectedTwinTarget: { kind: "node", id: rootNode.id },
      }),
    )
    assert.ok(codeTabHtml.includes("场景模型"))
    assert.ok(codeTabHtml.includes("4.7.14"))
    assert.ok(codeTabHtml.includes("mesh数量"))
    assert.ok(codeTabHtml.includes(">49<"))
    assert.equal(collectMap3dElementUids(rootNode.id, nodes).length > 49, true)

    // 5. LayerList renders cleanly in twin edit mode
    const layerListHtml = renderToStaticMarkup(
      React.createElement(LayerList, {
        layers: sceneWithData.cuboids,
        board: false,
        isTwinEditMode: true,
        twinScene: { ...sceneWithData, schemaVersion: 2 },
        selectedTwinTarget: { kind: "node", id: rootNode.id },
        onSelect: () => {},
        onUpdate: () => {},
        onDuplicate: () => {},
        onRemove: () => {},
        onMove: () => {},
      }),
    )
    assert.ok(layerListHtml.includes("山东省科技风"))

    // 6. Live runtime evaluation via resolveSceneWithTwinDataBindings (`由名称控制`)
    const resolved = resolveSceneWithTwinDataBindings(sceneWithData, {})
    const jinanSurface = (resolved.scene.nodes ?? []).find(
      (n) => n.name === "山东省_济南市" && n.kind === "primitive",
    )!
    const qingdaoSurface = (resolved.scene.nodes ?? []).find(
      (n) => n.name === "山东省_青岛市" && n.kind === "primitive",
    )!
    assert.equal(jinanSurface.visible, true)
    assert.equal(jinanSurface.props?.albedoColorOverride, "#ef4444")
    assert.equal(qingdaoSurface.visible, false)

    // 7. Pure FlatBuffers DTCD encode/decode round-trip (zero JSON inside FlatBuffers)
    const serialized = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-map3d",
        name: "3D地图测试",
        scene: resolved.scene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    assert.equal(
      String.fromCharCode(
        serialized.snapshot[4] ?? 0,
        serialized.snapshot[5] ?? 0,
        serialized.snapshot[6] ?? 0,
        serialized.snapshot[7] ?? 0,
      ),
      "DTCD",
    )
    assert.equal(
      serialized.binaryAssetUrls.size,
      0,
      "Procedural 3D map must not register non-existent .glbx network fetches",
    )

    const decoded = decodeCanvasDocumentToBoard(serialized.snapshot)
    assert.ok(decoded, "DTCD round-trip must decode")
    const decodedNodes = decoded.scene.nodes ?? []
    const decodedRoot = decodedNodes.find((n) => n.id === rootNode.id)!
    assert.equal(decodedRoot.name, "山东省科技风")
    assert.deepEqual(decodedRoot.scale, [1, 1, -1])
    const decodedJinan = decodedNodes.find(
      (n) => n.name === "山东省_济南市" && n.kind === "primitive",
    )!
    assert.equal(decodedJinan.props?.shape, "polygonPlane")
    assert.ok(Array.isArray(decodedJinan.props?.polygonPoints))
    assert.ok((decodedJinan.props!.polygonPoints as unknown[]).length >= 3)
    assert.equal(decodedJinan.props?.albedoColorOverride, "#ef4444")
  })

  it("verifies 1:1 GeoJsonImportDialog height extrusion, compareCityOrigin / 原点应用 / 定位, realistic UV bounds, and extended inspector controls", () => {
    let seq = 0
    const xinjiang = TWIN_3D_PRESETS.find(
      (p) => p.name === "新疆维吾尔自治区" && p.tertiaryTag === "写实风",
    )!
    const createdXj = buildTwinMap3dCreationResult({
      scene: createEmptyEditable3dScene(),
      preset: xinjiang,
      makeId: () => `xj-${++seq}`,
    })

    // Realistic surface uses 4K orthophoto satellite albedo + 2K DEM normal map + 16-bit DEM via mediaUrls (zero .glbx binaryAssetUrls)
    const xjSurfaceMat = (createdXj.nextScene.materials ?? []).find(
      (m) => m.props?.ownerMapId === createdXj.rootNode.id && m.props?.map3dRole === "surface",
    )!
    assert.equal(xjSurfaceMat.pbr?.albedoTextureUrl, "/kits/map3d/textures/650000/albedo.webp")
    assert.equal(xjSurfaceMat.pbr?.normalTextureUrl, "/kits/map3d/textures/650000/normal.webp")
    const xjSurfaceMesh = (createdXj.nextScene.nodes ?? []).find(
      (n) => isMap3dMeshNode(n) && n.props?.mapMeshPart === "surface",
    )!
    assert.equal(xjSurfaceMesh.props?.mapDemUrl, "/kits/map3d/textures/650000/dem.png")
    assert.ok(
      Array.isArray(xjSurfaceMesh.props?.mapUvBounds) &&
        (xjSurfaceMesh.props!.mapUvBounds as number[]).length === 8,
    )

    const xjSerialized = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-xj",
        name: "新疆写实风",
        scene: createdXj.nextScene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    assert.equal(xjSerialized.binaryAssetUrls.size, 0)
    assert.ok(xjSerialized.mediaUrls.has("/kits/map3d/textures/650000/albedo.webp"))
    assert.ok(xjSerialized.mediaUrls.has("/kits/map3d/textures/650000/normal.webp"))
    assert.ok(xjSerialized.mediaUrls.has("/kits/map3d/textures/650000/dem.png"))

    // Auto-upgrade legacy Voronoi/thumbnail map in place once real GeoPack loads
    assert.equal(findLegacyMap3dUpgradeTargets(createdXj.nextScene).length, 1)
    const sampleGeoPack: Map3dGeoPack = {
      adcode: 650000,
      regionKey: "新疆维吾尔自治区",
      bboxLonLat: [73.4, 34.3, 96.4, 49.2],
      bboxMercator: [8170000, 4070000, 10730000, 6310000],
      localBounds: [-5.75, -5.0, 5.75, 5.0],
      mapUvBounds: [5.75, -5.0, -5.75, 5.0, 0, 0, 1, 1],
      minElevM: 277,
      maxElevM: 5758,
      recommendedRelief: 0.10375,
      albedoTextureUrl: "/kits/map3d/textures/650000/albedo.webp",
      normalTextureUrl: "/kits/map3d/textures/650000/normal.webp",
      demTextureUrl: "/kits/map3d/textures/650000/dem.png",
      features: [
        {
          name: "乌鲁木齐市",
          polygons: [
            [
              [-0.4, -0.4],
              [0.4, -0.4],
              [0.4, 0.4],
              [-0.4, 0.4],
            ],
          ],
        },
      ],
    }
    const upgraded = upgradeLegacyMap3dInScene({
      scene: createdXj.nextScene,
      geoPacks: new Map([[650000, sampleGeoPack]]),
      makeId: () => `xj-upg-${++seq}`,
    })
    assert.equal(upgraded.upgradedCount, 1)
    assert.equal(findLegacyMap3dUpgradeTargets(upgraded.scene).length, 0)
    const upgradedSurf = (upgraded.scene.nodes ?? []).find(
      (n) => isMap3dMeshNode(n) && n.props?.mapMeshPart === "surface",
    )!
    assert.equal(upgradedSurf.props?.mapRelief, 0.10375)
    assert.equal(upgradedSurf.props?.mapSubRegionName, "乌鲁木齐市")

    // compareCityOrigin + 原点应用 (applyMap3dChangeToCurrentOrigin) + 定位 (applyMap3dLookAtCamera)
    const confirmedXj = applyMap3dOriginDecision(
      createdXj.nextScene,
      createdXj.originPrompt,
      true,
    )
    const xjRootAfterConfirm = (confirmedXj.nodes ?? []).find(
      (n) => n.id === createdXj.rootNode.id,
    )!
    assert.equal(
      isMap3dVisibleUnderCityOrigin(
        xjRootAfterConfirm,
        confirmedXj.sceneSettings?.worldOrigin,
      ),
      true,
    )

    // Switch scene origin back to preset 0 (`位置1`) while adaptive=false -> hidden by compareCityOrigin
    const mismatchedScene: EditableScene = {
      ...confirmedXj,
      sceneSettings: {
        ...confirmedXj.sceneSettings!,
        worldOrigin: {
          ...confirmedXj.sceneSettings!.worldOrigin!,
          adaptive: false,
          activePresetIndex: 0,
        },
      },
    }
    assert.equal(
      isMap3dVisibleUnderCityOrigin(
        xjRootAfterConfirm,
        mismatchedScene.sceneSettings?.worldOrigin,
      ),
      false,
    )

    // Adaptive origin reveals all origins simultaneously
    assert.equal(
      isMap3dVisibleUnderCityOrigin(xjRootAfterConfirm, {
        ...mismatchedScene.sceneSettings!.worldOrigin!,
        adaptive: true,
      }),
      true,
    )

    // 原点应用 converts ENU offset & syncs origin-current to activePresetIndex (0)
    const syncedOriginScene = applyMap3dChangeToCurrentOrigin(
      mismatchedScene,
      createdXj.rootNode.id,
    )
    const syncedRoot = (syncedOriginScene.nodes ?? []).find(
      (n) => n.id === createdXj.rootNode.id,
    )!
    assert.equal(
      isMap3dVisibleUnderCityOrigin(
        syncedRoot,
        syncedOriginScene.sceneSettings?.worldOrigin,
      ),
      true,
    )
    assert.equal(syncedRoot.props?.["origin-current"], 0)
    assert.ok(Math.hypot(syncedRoot.position![0], syncedRoot.position![2]) > 100_000)

    // 定位 auto-frames within limits and warns when exceeding maxRadius
    const framedOk = applyMap3dLookAtCamera(confirmedXj, createdXj.rootNode.id)
    assert.equal(framedOk.ok, true)
    const tightLimitScene: EditableScene = {
      ...syncedOriginScene,
      cameras: (syncedOriginScene.cameras ?? []).map((c) => ({
        ...c,
        limits: { minRadius: 1, maxRadius: 500, minBetaDeg: 1, maxBetaDeg: 85 },
      })),
    }
    const framedExceeded = applyMap3dLookAtCamera(tightLimitScene, createdXj.rootNode.id)
    assert.deepEqual(framedExceeded, {
      ok: false,
      warning: "物体位置超出相机设置，请先修改相机相关设置",
    })

    // GeoJSON custom height extrusion
    const parsedGeo = parseGeoJsonToMap3dFeatures(
      JSON.stringify({
        type: "Feature",
        properties: { name: "测试区" },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [120.1, 30.2],
              [120.2, 30.2],
              [120.2, 30.3],
              [120.1, 30.3],
              [120.1, 30.2],
            ],
          ],
        },
      }),
      "自定义高度区",
    )
    assert.equal(parsedGeo.ok, true)
    if (parsedGeo.ok) {
      const customHeightRes = buildGeoJsonMap3dCreationResult({
        scene: createEmptyEditable3dScene(),
        parsed: parsedGeo,
        fileName: "custom.geojson",
        makeId: () => `ch-${++seq}`,
        extrudeHeight: 2.8,
      })
      const customSurf = (customHeightRes.nextScene.nodes ?? []).find(
        (n) => isMap3dMeshNode(n) && n.props?.mapMeshPart === "surface",
      )!
      assert.equal(customSurf.props?.height, 2.8)
    }

    // Extended Mesh inspector conditional controls (选中高亮/高亮颜色, 顶点颜色, 反射厚度值, 四向弹窗朝向, 相机视锥/位置关系)
    const activeMesh: typeof xjSurfaceMesh = {
      ...xjSurfaceMesh,
      selectable: true,
      highlightOnPick: true,
      highlightColor: "#00ffff",
      frustumCheck: true,
      distanceCheck: { enabled: true, nearM: 40, farM: 120 },
      popup: {
        enabled: true,
        panelUid: "board-popup-1",
        mode: "threeDFollow",
        size: [4, 2.5],
        offset: [0, 20, 0],
        faceMode: "none",
        showMode: "all",
        syncHoverClick: false,
      },
      props: {
        ...xjSurfaceMesh.props,
        pickable: true,
        "highlight-on-pick": true,
        "highlight-color": "#00ffff",
        "use-vertex-color": true,
        "vertex-color": "#ff5500",
        "custom-SSR-depth": true,
        "SSR-depth": 12.5,
        panelEnabled: true,
        popupTargetId: "board-popup-1",
        "panel-face-mode": "normal",
        "camera-distance-check": true,
        "camera-frustum-check": true,
        room: true,
        rvt_properties: { adcode: "650100" },
      },
    }
    const extendedMeshHtml = renderToStaticMarkup(
      React.createElement(Map3dNodeInspector, {
        scene: {
          ...confirmedXj,
          schemaVersion: 2,
          nodes: (confirmedXj.nodes ?? []).map((n) => (n.id === activeMesh.id ? activeMesh : n)),
        },
        node: activeMesh,
        boards: [{ id: "board-popup-1", name: "详情弹窗" }],
        onSelectTarget: () => {},
        onUpdateScene: () => {},
      }),
    )
    for (const label of [
      "网格模型(Mesh)",
      "选中高亮",
      "允许取消高亮",
      "高亮颜色",
      "不转向相机",
      "顶点颜色",
      "反射厚度值",
      "查看面板详情",
      "应用父级旋转",
      "面板选中状态",
      "面板悬停状态",
      "相机视锥关系",
      "画面外也渲染",
      "视锥内外检测",
      "检测相机",
      "相机位置关系",
      "相机进入检测",
      "在外隐藏内部",
      "在内隐藏外部",
    ]) {
      assert.ok(extendedMeshHtml.includes(label), `Extended mesh inspector missing: ${label}`)
    }

    const extendedCodeHtml = renderToStaticMarkup(
      React.createElement(InspectorPanel, {
        boardName: "3D空场景",
        scene: {
          ...confirmedXj,
          nodes: (confirmedXj.nodes ?? []).map((n) => (n.id === activeMesh.id ? activeMesh : n)),
        },
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: createdXj.layer,
        activeTab: "code",
        onTabChange: () => {},
        stateMode: "default",
        onStateModeChange: () => {},
        grid: true,
        onGridChange: () => {},
        rulers: true,
        onRulersChange: () => {},
        onSelectBoard: () => {},
        onUpdateSettings: () => {},
        onBackgroundChange: () => {},
        onUpdateLayer: () => {},
        isTwinEditMode: true,
        selectedTwinTarget: { kind: "node", id: activeMesh.id },
      }),
    )
    assert.ok(extendedCodeHtml.includes("检测物体距离"))
    assert.ok(extendedCodeHtml.includes("数据参数"))
    assert.ok(extendedCodeHtml.includes("650100"))

    // Verify GeoJsonImportDialog component exports cleanly
    assert.equal(typeof GeoJsonImportDialog, "function")

    // Verify EditorViewport liveCameraPose yields immediately to external focus updates (`定位` / `定位到物体`)
    const draggedPose = {
      position: [-0.4, 26.4, -34.9] as [number, number, number],
      target: [0, 0, -16.5] as [number, number, number],
    }
    const basePose = {
      position: [0, 15, -35] as [number, number, number],
      target: [0, 0, -16.5] as [number, number, number],
    }
    const focusedPose = {
      position: [0, 9.805, 8.812] as [number, number, number],
      target: [0, 0.15, -0.06] as [number, number, number],
    }
    const liveEntry = {
      boardKey: "board-1::whaletwin-main",
      pose: draggedPose,
      baseScenePose: basePose,
    }
    // During an uncommitted drag, scene still holds basePose -> live drag pose stays active
    assert.deepEqual(
      resolveEngineCameraOverride(liveEntry, "board-1::whaletwin-main", basePose),
      draggedPose,
    )
    // Once React catches up to draggedPose -> yield so scene drives directly
    assert.equal(
      resolveEngineCameraOverride(liveEntry, "board-1::whaletwin-main", draggedPose),
      null,
    )
    // When `定位` / `定位到物体` updates scene camera externally to focusedPose -> yield immediately!
    assert.equal(
      resolveEngineCameraOverride(liveEntry, "board-1::whaletwin-main", focusedPose),
      null,
    )
  })

  it("verifies per-region centered pivots, UV shift invariance, state-aware inspector, interaction triggers, data binding, and non-corrupting gizmo transforms", () => {
    let seq = 0
    const xinjiang = TWIN_3D_PRESETS.find(
      (p) => p.name === "新疆维吾尔自治区" && p.tertiaryTag === "写实风",
    )!
    const geoPack: Map3dGeoPack = {
      adcode: 650000,
      regionKey: "新疆维吾尔自治区",
      bboxLonLat: [73.4, 34.3, 96.4, 49.2],
      bboxMercator: [8170000, 4070000, 10730000, 6310000],
      localBounds: [-5.75, -5.0, 5.75, 5.0],
      mapUvBounds: [5.75, -5.0, -5.75, 5.0, 0, 0, 1, 1],
      minElevM: 277,
      maxElevM: 5758,
      recommendedRelief: 0.1,
      albedoTextureUrl: "/kits/map3d/textures/650000/albedo.webp",
      normalTextureUrl: "/kits/map3d/textures/650000/normal.webp",
      demTextureUrl: "/kits/map3d/textures/650000/dem.png",
      features: [
        {
          name: "乌鲁木齐市",
          polygons: [
            [
              [-3.0, -2.0],
              [-1.0, -2.0],
              [-1.0, 0.0],
              [-3.0, 0.0],
            ],
          ],
        },
        {
          name: "喀什地区",
          polygons: [
            [
              [1.5, 1.0],
              [4.5, 1.0],
              [4.5, 3.0],
              [1.5, 3.0],
            ],
          ],
        },
      ],
    }

    const created = buildTwinMap3dCreationResult({
      scene: createEmptyEditable3dScene(),
      preset: xinjiang,
      makeId: () => `xj-reg-${++seq}`,
      geoPack,
    })
    const nodes = created.nextScene.nodes ?? []

    // 1. Each region subGroup owns its local centroid (`[-2, 0, -1]` and `[3, 0, 2]`), with shifted polygonPoints & shifted mapUvBounds
    const urumqiGroup = nodes.find(
      (n) => isMap3dSubGroupNode(n) && n.props?.mapSubRegionName === "乌鲁木齐市",
    )!
    const kashgarGroup = nodes.find(
      (n) => isMap3dSubGroupNode(n) && n.props?.mapSubRegionName === "喀什地区",
    )!
    assert.deepEqual(urumqiGroup.position, [-2, 0, -1])
    assert.deepEqual(resolveMap3dRegionDefaultPosition(urumqiGroup), [-2, 0, -1])
    assert.deepEqual(kashgarGroup.position, [3, 0, 2])

    const urumqiSurface = nodes.find(
      (n) => n.parentId === urumqiGroup.id && isMap3dMeshNode(n) && n.props?.mapMeshPart === "surface",
    )!
    assert.deepEqual(urumqiSurface.position, [0, 0, 0])
    const localPts = urumqiSurface.props?.polygonPoints as [number, number][]
    assert.deepEqual(localPts[0], [-1, -1])
    // Verify shifted UV bounds evaluate to the exact same UV as unshifted global coordinates:
    // original x=-3 -> u = (-3 - 5.75)/(-5.75 - 5.75) = 0.76087
    const uvBounds = urumqiSurface.props?.mapUvBounds as number[]
    const uOrig = (-3 - 5.75) / (-5.75 - 5.75)
    const uShifted = (localPts[0]![0] - uvBounds[0]!) / (uvBounds[2]! - uvBounds[0]!)
    assert.ok(Math.abs(uOrig - uShifted) < 1e-4)

    // 2. Full ancestor TRS world bounds & lookAt framing for an individually elevated region
    const liftedScene: EditableScene = {
      ...created.nextScene,
      nodes: nodes.map((n) =>
        n.id === urumqiGroup.id
          ? {
              ...n,
              position: [-2, 0.25, -1],
              props: {
                ...n.props,
                "state:lifted:label": "选中抬升",
                "state:lifted:position": [-2, 0.5, -1],
                "state:lifted:color": "#22d3ee",
              },
            }
          : n,
      ),
    }
    const urumqiBounds = computeMap3dNodeWorldBounds(urumqiGroup.id, liftedScene.nodes ?? [])!
    // Root has Ry(180) * S(1, 8, -1): local (-2, 0.25, -1) -> world (+2, +2.0, -1)
    assert.ok(Math.abs(urumqiBounds.center[0] - 2) < 1e-3)
    assert.ok(urumqiBounds.center[1] > 2.0)
    assert.ok(Math.abs(urumqiBounds.center[2] - -1) < 1e-3)
    const framedRegion = applyMap3dLookAtCamera(liftedScene, urumqiGroup.id)
    assert.equal(framedRegion.ok, true)
    if (framedRegion.ok) {
      assert.ok(Math.abs(framedRegion.nextCameraPose.target[0] - 2) < 0.05)
    }

    // 3. State-aware Map3dNodeInspector on region 模型组 + extended room culling on 网格模型
    const liftedUrumqi = (liftedScene.nodes ?? []).find((n) => n.id === urumqiGroup.id)!
    const groupStateHtml = renderToStaticMarkup(
      React.createElement(Map3dNodeInspector, {
        scene: { ...liftedScene, schemaVersion: 2 },
        node: liftedUrumqi,
        activeStateId: "lifted",
        onSelectTarget: () => {},
        onUpdateScene: () => {},
      }),
    )
    for (const label of [
      "正在编辑状态：选中抬升",
      "状态染色",
      "区域网格 (3)",
      "区域独立材质",
      "顶面",
      "侧面",
      "边界线",
      "接受贴花",
      "重置变换",
    ]) {
      assert.ok(groupStateHtml.includes(label), `Region group inspector missing: ${label}`)
    }

    const roomMesh = {
      ...urumqiSurface,
      props: {
        ...urumqiSurface.props,
        room: true,
        "room-sky-culling": true,
        "room-foliage-culling": true,
      },
    }
    const roomMeshHtml = renderToStaticMarkup(
      React.createElement(Map3dNodeInspector, {
        scene: { ...liftedScene, schemaVersion: 2 },
        node: roomMesh,
        onSelectTarget: () => {},
        onUpdateScene: () => {},
      }),
    )
    assert.ok(roomMeshHtml.includes("在内隐藏天空"))
    assert.ok(roomMeshHtml.includes("在内隐藏植被"))

    // 4. Per-region Interaction triggers (`选中时` / `取消选中时`), Data tab (`当前区域：`), and Code tab (`区域名称`)
    assert.ok(TWIN_3D_BASE_TRIGGERS.some((t) => t.value === "objectSelect" && t.label === "选中时"))
    assert.ok(TWIN_3D_BASE_TRIGGERS.some((t) => t.value === "objectDeselect" && t.label === "取消选中时"))

    const regionDataHtml = renderToStaticMarkup(
      React.createElement(InspectorPanel, {
        boardName: "3D空场景",
        scene: liftedScene,
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: null,
        activeTab: "data",
        onTabChange: () => {},
        stateMode: "default",
        onStateModeChange: () => {},
        grid: true,
        onGridChange: () => {},
        rulers: true,
        onRulersChange: () => {},
        onSelectBoard: () => {},
        onUpdateSettings: () => {},
        onBackgroundChange: () => {},
        onUpdateLayer: () => {},
        isTwinEditMode: true,
        selectedTwinTarget: { kind: "node", id: urumqiGroup.id },
      }),
    )
    assert.ok(regionDataHtml.includes("当前区域：乌鲁木齐市"))
    assert.ok(regionDataHtml.includes("绑定当前区域数据"))

    const regionCodeHtml = renderToStaticMarkup(
      React.createElement(InspectorPanel, {
        boardName: "3D空场景",
        scene: liftedScene,
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: null,
        activeTab: "code",
        onTabChange: () => {},
        stateMode: "default",
        onStateModeChange: () => {},
        grid: true,
        onGridChange: () => {},
        rulers: true,
        onRulersChange: () => {},
        onSelectBoard: () => {},
        onUpdateSettings: () => {},
        onBackgroundChange: () => {},
        onUpdateLayer: () => {},
        isTwinEditMode: true,
        selectedTwinTarget: { kind: "node", id: urumqiGroup.id },
      }),
    )
    assert.ok(regionCodeHtml.includes("区域名称"))
    assert.ok(regionCodeHtml.includes("乌鲁木齐市"))

    // 5. Gizmo commit (`syncPairedTwinNodesForLayerPatch`) must preserve polygonPlane `props.height` & region `scale`
    const origHeight = urumqiSurface.props?.height
    const afterMeshMove = syncPairedTwinNodesForLayerPatch(
      liftedScene.nodes,
      urumqiSurface.id,
      undefined,
      { center: [0, 0.2, 0], size: [1, 1, 1] },
    )!
    const movedSurf = afterMeshMove.find((n) => n.id === urumqiSurface.id)!
    assert.deepEqual(movedSurf.position, [0, 0.2, 0])
    assert.equal(movedSurf.props?.height, origHeight)
    assert.deepEqual(movedSurf.scale, [1, 1, 1])

    const afterGroupScale = syncPairedTwinNodesForLayerPatch(
      liftedScene.nodes,
      urumqiGroup.id,
      undefined,
      { center: [-2, 0.25, -1], size: [1, 2.5, 1] },
    )!
    const scaledGroup = afterGroupScale.find((n) => n.id === urumqiGroup.id)!
    assert.deepEqual(scaledGroup.scale, [1, 2.5, 1])
  })

  it("supports published objectSelect/objectDeselect + popup close, fuzzy data choropleth/lift/metrics, and multi-level drill-down with parent UV crop", () => {
    // 1. Data-driven fuzzy region matching, choropleth color ramp, elevation lift, and popup metric injection
    assert.equal(normalizeAdminRegionName("新疆维吾尔自治区_巴音郭楞蒙古自治州"), "巴音郭楞")
    assert.equal(normalizeAdminRegionName("乌鲁木齐市"), "乌鲁木齐")
    assert.equal(normalizeAdminRegionName("乌鲁木齐"), "乌鲁木齐")
    assert.equal(sampleMap3dColorRamp(0, "heat"), "#1e3a8a")
    assert.equal(sampleMap3dColorRamp(1, "heat"), "#ef4444")
    const stepLow = sampleMap3dColorRamp(0.1, "ocean", undefined, 4)
    const stepLow2 = sampleMap3dColorRamp(0.2, "ocean", undefined, 4)
    assert.equal(stepLow, stepLow2, "values in same choropleth band must share identical step color")

    const base = createEmptyEditable3dScene()
    const xjPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-map-06")!
    let seq = 1
    const created = buildTwinMap3dCreationResult({
      scene: base,
      preset: xjPreset,
      makeId: () => `dd-${seq++}`,
      geoPack: {
        adcode: 650000,
        regionKey: "新疆维吾尔自治区",
        bboxLonLat: [73.5, 34.3, 96.4, 49.2],
        bboxMercator: [8_144_498, 4_040_342, 10_767_866, 6_338_205],
        localBounds: [-5.75, -5.03, 5.75, 5.03],
        mapUvBounds: [5.75, -5.03, -5.75, 5.03, 0, 0, 1, 1],
        minElevM: 0,
        maxElevM: 5000,
        recommendedRelief: 0.1,
        albedoTextureUrl: "/kits/map3d/textures/650000/albedo.webp",
        normalTextureUrl: "/kits/map3d/textures/650000/normal.webp",
        demTextureUrl: "/kits/map3d/textures/650000/dem.png",
        features: [
          {
            name: "乌鲁木齐市",
            polygons: [[[-2.5, -1.5], [-1.5, -1.5], [-1.5, -0.5], [-2.5, -0.5]]],
          },
          {
            name: "巴音郭楞蒙古自治州",
            polygons: [[[1.0, 1.0], [3.0, 1.0], [3.0, 3.0], [1.0, 3.0]]],
          },
        ],
      },
    })
    const withDataProps = created.nextScene.nodes!.map((n) =>
      n.id === created.rootNode.id
        ? {
            ...n,
            props: {
              ...n.props,
              dataSourceScope: "own",
              controlValueNameField: "region",
              controlValueField: "gdp",
              controlValueLabel: "GDP(亿)",
              controlValueChoroplethEnabled: true,
              controlColorRampPreset: "heat",
              controlValueLiftMax: 0.2,
              controlPopupInjectEnabled: true,
              ownDataJson: JSON.stringify([
                { region: "乌鲁木齐", gdp: 4200, 等级: "核心" },
                { region: "巴音郭楞", gdp: 1600, 等级: "高增长" },
              ]),
            },
          }
        : n,
    )
    const controlled = applyAllMap3dNameControls(withDataProps)
    const urumqiGrp = controlled.find(
      (n) => isMap3dSubGroupNode(n) && n.props?.mapSubRegionName === "乌鲁木齐市",
    )!
    const bayinGrp = controlled.find(
      (n) => isMap3dSubGroupNode(n) && n.props?.mapSubRegionName === "巴音郭楞蒙古自治州",
    )!
    const urumqiSurf = controlled.find(
      (n) => n.parentId === urumqiGrp.id && n.props?.mapMeshPart === "surface",
    )!
    const urumqiBorder = controlled.find(
      (n) => n.parentId === urumqiGrp.id && n.props?.mapMeshPart === "border",
    )!
    assert.equal(urumqiSurf.props?.albedoColorOverride, "#ef4444")
    assert.equal(urumqiBorder.props?.albedoColorOverride, undefined, "border outline must stay untinted")
    assert.ok((urumqiGrp.position?.[1] ?? 0) >= 0.199, "top-value region must lift by liftMax=0.2")
    assert.equal(bayinGrp.position?.[1] ?? 0, 0, "min-value region stays at base Y")
    assert.equal(urumqiGrp.props?.dataMetricLabel, "GDP(亿)")
    assert.equal(urumqiGrp.props?.dataMetricValue, 4200)
    assert.equal(urumqiGrp.props?.dataPopupSummary, "等级: 核心")

    // 2. Published/Preview DTEV dispatcher: objectSelect / objectDeselect + click popup open/close
    const firedRules: string[] = []
    const popupStates: Array<[string, boolean]> = []
    const dispatcher = createPublished3dDtevDispatcher({
      getSceneContext: () => ({
        twinScene: {
          nodes: [
            {
              ...urumqiGrp,
              popup: {
                enabled: true,
                panelUid: "panel-urumqi",
                mode: "threeDFollow",
                showMode: "click",
              },
            },
          ],
          interactions: [
            {
              id: "r-sel",
              enabled: true,
              delayMs: 0,
              trigger: "objectSelect",
              targetNodeId: urumqiGrp.id,
              action: "switch-state",
              target: `${urumqiGrp.id}:lifted`,
            },
            {
              id: "r-desel",
              enabled: true,
              delayMs: 0,
              trigger: "objectDeselect",
              targetNodeId: urumqiGrp.id,
              action: "switch-state",
              target: `${urumqiGrp.id}:default`,
            },
          ],
        },
        layerRows: [],
      }),
      runLayerRules: () => {},
      runTwinRule: (rule) => {
        firedRules.push(`${rule.trigger}:${rule.target}`)
      },
      controlPopup: (uid, payload) => {
        popupStates.push([uid, payload === "open"])
      },
    })
    const selRes = dispatcher({
      type: "layerSelected",
      layerId: "whale-1",
      nodeId: urumqiGrp.id,
      ids: [urumqiGrp.id],
    })
    assert.equal(selRes.popupTransition?.mode, "3dFollow")
    assert.equal(selRes.popupTransition?.open, true)
    assert.ok(firedRules.some((r) => r.includes("objectSelect")))

    const deselRes = dispatcher({
      type: "layerSelected",
      layerId: "whale-1",
      nodeId: undefined,
      ids: [],
    })
    assert.equal(deselRes.popupTransition?.open, false)
    assert.ok(firedRules.some((r) => r.includes("objectDeselect")))
    assert.deepEqual(popupStates, [
      ["panel-urumqi", true],
      ["panel-urumqi", false],
    ])

    // 3. Multi-level administrative drill-down + parent 4K UV sub-rect cropping + breadcrumb stack
    assert.equal(resolveAdminRegionAdcode("新疆维吾尔自治区_乌鲁木齐市"), 650100)
    assert.equal(resolveAdminRegionAdcode("喀什"), 653100)
    assert.equal(resolveAdminRegionAdcode("全国"), 100000)

    const mockUrumqiGeoJson = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { name: "天山区", adcode: 650102 },
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [87.55, 43.75],
                [87.75, 43.75],
                [87.75, 43.9],
                [87.55, 43.9],
                [87.55, 43.75],
              ],
            ],
          },
        },
        {
          type: "Feature",
          properties: { name: "水磨沟区", adcode: 650105 },
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [87.6, 43.82],
                [87.9, 43.82],
                [87.9, 44.0],
                [87.6, 44.0],
                [87.6, 43.82],
              ],
            ],
          },
        },
      ],
    }
    const urumqiPack = convertGeoJsonToMap3dGeoPack(mockUrumqiGeoJson, 650100, "乌鲁木齐市", {
      bboxMercator: [8_144_498, 4_040_342, 10_767_866, 6_338_205],
      albedoTextureUrl: "/kits/map3d/textures/650000/albedo.webp",
      normalTextureUrl: "/kits/map3d/textures/650000/normal.webp",
      demTextureUrl: "/kits/map3d/textures/650000/dem.png",
      recommendedRelief: 0.09,
    })!
    assert.ok(urumqiPack, "GeoJSON must convert into Map3dGeoPack")
    assert.equal(urumqiPack.features.length, 2)
    assert.equal(urumqiPack.albedoTextureUrl, "/kits/map3d/textures/650000/albedo.webp")
    const [, , , , u0, v0, u1, v1] = urumqiPack.mapUvBounds
    assert.ok(u0 > 0.1 && u1 < 0.9 && u0 < u1, `expected cropped U within Xinjiang, got ${u0}..${u1}`)
    assert.ok(v0 > 0.1 && v1 < 0.9 && v0 < v1, `expected cropped V within Xinjiang, got ${v0}..${v1}`)

    const drilled = applyMap3dDrillDownInScene({
      scene: { ...created.nextScene, nodes: withDataProps },
      rootId: created.rootNode.id,
      targetAdcode: 650100,
      targetName: "乌鲁木齐市",
      geoPack: urumqiPack,
      nextStack: [
        { adcode: 650000, name: "新疆维吾尔自治区", regionKey: "新疆维吾尔自治区" },
        { adcode: 650100, name: "乌鲁木齐市", regionKey: "乌鲁木齐市" },
      ],
      makeId: () => `dd-${seq++}`,
    })
    const drilledRoot = drilled.scene.nodes!.find((n) => n.id === created.rootNode.id)!
    assert.equal(drilledRoot.name, "乌鲁木齐市")
    assert.equal(drilledRoot.props?.map3dAdcode, 650100)
    assert.equal(getMap3dDrillStack(drilledRoot).length, 2)
    assert.ok(
      drilled.scene.nodes!.some((n) => isMap3dSubGroupNode(n) && n.props?.mapSubRegionName === "天山区"),
    )
    assert.ok(drilled.nextCameraPose, "drill-down must return framing camera pose")

    // 4. Region-linked 3D bars, curved flylines, and pulsing ripple rings synthesize idempotently and refresh on drill-down
    const withVizProps = withDataProps.map((n) =>
      n.id === created.rootNode.id
        ? {
            ...n,
            props: {
              ...n.props,
              showRegionLabels: true,
              regionVizBarsEnabled: true,
              regionVizBarMaxHeight: 2.6,
              regionVizFlylinesEnabled: true,
              regionVizFlylineHub: "乌鲁木齐",
              regionVizFlylineColor: "#38bdf8",
              regionVizRipplesEnabled: true,
              regionVizRippleTopN: 2,
              regionVizRippleColor: "#fbbf24",
            },
          }
        : n,
    )
    const controlledWithViz = applyAllMap3dNameControls(withVizProps)
    const barBatches = controlledWithViz.filter((n) => n.props?.mapVizPart === "bar-batch")
    const legacyBars = controlledWithViz.filter(
      (n) => n.props?.mapVizPart === "bar" || n.props?.mapVizPart === "bar-cap",
    )
    const flyNodes = controlledWithViz.filter((n) => n.props?.mapVizPart === "flyline")
    const rippleBatches = controlledWithViz.filter((n) => n.props?.mapVizPart === "ripple-batch")
    const legacyRipples = controlledWithViz.filter((n) => n.props?.mapVizPart === "ripple")
    assert.equal(barBatches.length, 1, "all 3D metric bars must batch into 1 single draw-call mesh")
    assert.equal(legacyBars.length, 0, "per-region bar/cap entities must be replaced by bar-batch")
    assert.equal(barBatches[0]!.props?.mapBarCount, 2, "matched 2 data regions must pack into bar-batch")
    const packedBars = barBatches[0]!.props?.mapBarPacked as number[] | undefined
    assert.equal(
      packedBars?.length,
      16,
      "2 bars × 8 floats must pack cleanly into mapBarPacked",
    )
    assert.ok(
      Array.isArray(barBatches[0]!.props?.mapBarLocalXZ) &&
        barBatches[0]!.props?.mapDemUrl === "/kits/map3d/textures/650000/dem.png",
      "bar-batch must carry DEM grounding metadata",
    )
    assert.equal(flyNodes.length, 1, "must synthesize a unified world-space curved flyline overlay")
    assert.equal(flyNodes[0]!.kind, "flyline")
    const flyPairs = flyNodes[0]!.props?.pairs as Array<{ id: string }>
    assert.ok(Array.isArray(flyPairs) && flyPairs.length >= 1, "flyline must radiate from hub to targets")
    assert.equal(rippleBatches.length, 1, "all concentric ripples must merge into 1 ripple-batch node")
    assert.equal(legacyRipples.length, 0, "legacy per-ring ripple nodes must be replaced by ripple-batch")
    assert.equal(rippleBatches[0]!.props?.mapRippleCount, 4, "topN=2 regions × 2 rings = 4 packed ripples")

    // Idempotency check: re-running applyAllMap3dNameControls must never duplicate overlay nodes
    const controlledAgain = applyAllMap3dNameControls(controlledWithViz)
    assert.equal(
      controlledAgain.filter((n) => n.props?.isMap3dVizOverlay === true).length,
      controlledWithViz.filter((n) => n.props?.isMap3dVizOverlay === true).length,
    )

    // Drilled scene automatically re-anchors bar-batch, flylines, and ripples to sub-districts (`天山区`, `水磨沟区`)
    const drilledWithViz = applyAllMap3dNameControls(
      drilled.scene.nodes!.map((n) =>
        n.id === created.rootNode.id
          ? {
              ...n,
              props: {
                ...n.props,
                ownDataJson: "[]",
                regionVizBarsEnabled: true,
                regionVizFlylinesEnabled: true,
                regionVizRipplesEnabled: true,
                regionVizRippleTopN: 2,
              },
            }
          : n,
      ),
    )
    const drilledBarBatches = drilledWithViz.filter((n) => n.props?.mapVizPart === "bar-batch")
    assert.equal(drilledBarBatches.length, 1, "drilled 2-district map must re-anchor 1 bar-batch")
    assert.equal(drilledBarBatches[0]!.props?.mapBarCount, 2)
    assert.ok(
      Array.isArray(drilledBarBatches[0]!.props?.mapBarRegionNames) &&
        (drilledBarBatches[0]!.props!.mapBarRegionNames as string[]).includes("天山区"),
    )

    // 5. Map3dNodeInspector renders persistent region label & 3D linked visualization sections
    const inspectorHtml = renderToStaticMarkup(
      React.createElement(Map3dNodeInspector, {
        scene: { schemaVersion: 2, ...created.nextScene, nodes: withVizProps },
        node: withVizProps.find((n) => n.id === created.rootNode.id)!,
        onSelectTarget: () => {},
        onUpdateScene: () => {},
      }),
    )
    assert.ok(inspectorHtml.includes("区域标注（常驻名称 / 数值）"))
    assert.ok(inspectorHtml.includes("显示区域名称标注"))
    assert.ok(inspectorHtml.includes("区域联动可视化（3D柱图 / 飞线 / 涟漪）"))
    assert.ok(inspectorHtml.includes("一键开启大屏联动"))
    assert.ok(inspectorHtml.includes("3D 指标柱图"))
    assert.ok(inspectorHtml.includes("跨区动态飞线"))
    assert.ok(inspectorHtml.includes("重点区域扩散涟漪"))
    assert.ok(inspectorHtml.includes("显示图例色带 HUD"))
    assert.ok(inspectorHtml.includes("全息坐标底座"))
    assert.ok(inspectorHtml.includes("行政边界流光"))
    assert.ok(inspectorHtml.includes("经纬度点位直投 (POI)"))
    assert.ok(inspectorHtml.includes("3D 表面热力图 (DEM贴合)"))
    assert.ok(inspectorHtml.includes("大屏轮播巡检与跨图表联动"))

    // 6. Single-draw-call Geo POI batch (strictly polygon-interior), DEM heatmap, Holo Base, Auto Tour, and 2D<->3D Linkage
    const vizRootNode = withVizProps.find((n) => n.id === created.rootNode.id)!
    const sampleInteriorPois = buildSampleMap3dPoiRows(vizRootNode, withVizProps)
    assert.ok(sampleInteriorPois.length >= 2, "must synthesize interior sample POIs from polygons")
    const poisWithOutOfPolygonCorner = [
      ...sampleInteriorPois,
      { name: "越界空角点", lon: 74.2, lat: 48.5, value: 999, status: "alarm" },
    ]
    const withFlagshipProps = withVizProps.map((n) =>
      n.id === created.rootNode.id
        ? {
            ...n,
            props: {
              ...n.props,
              map3dPoiEnabled: true,
              map3dPoiJson: JSON.stringify(poisWithOutOfPolygonCorner),
              map3dHeatmapEnabled: true,
              regionVizHoloBaseEnabled: true,
              regionVizBorderFlowEnabled: true,
              regionTourEnabled: true,
              regionTourIntervalSec: 3,
            },
          }
        : n,
    )
    const controlledFlagship = applyAllMap3dNameControls(withFlagshipProps)
    const poiBatches = controlledFlagship.filter((n) => n.props?.mapVizPart === "poi-batch")
    const heatmaps = controlledFlagship.filter((n) => n.props?.mapVizPart === "heatmap")
    const holoBases = controlledFlagship.filter((n) => n.props?.mapVizPart === "holo-base")
    assert.equal(poiBatches.length, 1, "all Geo POIs must merge into 1 single draw call node")
    const packedPois = poiBatches[0]!.props?.mapPoiPacked as number[]
    assert.equal(
      packedPois.length,
      sampleInteriorPois.length * 7,
      "all polygon-interior sample POIs must survive while bbox-corner out-of-polygon POI is clipped out",
    )
    const poiLabels = (poiBatches[0]!.props?.mapPoiLabels as string[]) ?? []
    assert.ok(
      !poiLabels.some((lbl) => lbl.includes("越界空角点")),
      "out-of-polygon corner POI label must never leak into mapPoiLabels",
    )
    assert.ok(
      Array.isArray(poiBatches[0]!.props?.mapPoiLocalXZ) &&
        poiBatches[0]!.props?.mapDemUrl === "/kits/map3d/textures/650000/dem.png",
      "poi-batch must carry DEM grounding metadata",
    )
    const poiPopup = resolveMap3dPoiClickPopupMeta(controlledFlagship, poiBatches[0]!.id, "poi:0")
    assert.ok(poiPopup && poiPopup.title.length > 0 && poiPopup.fields.length >= 3)
    assert.ok(
      poiPopup!.regionShortName === "乌鲁木齐市" || poiPopup!.regionShortName === "巴音郭楞蒙古自治州",
      "clicked POI must resolve its containing administrative sub-region",
    )
    assert.equal(heatmaps.length, 1, "DEM surface heatmap must synthesize 1 single mesh")
    assert.equal(holoBases.length, 1, "holographic compass base must synthesize 1 single mesh")

    const flagshipRoot = controlledFlagship.find((n) => n.id === created.rootNode.id)!
    assert.ok(
      projectLonLatToMap3dLocalXZ(87.6, 43.8, flagshipRoot) !== null,
      "in-bounds Xinjiang coordinate must project cleanly",
    )
    assert.equal(
      projectLonLatToMap3dLocalXZ(121.5, 31.2, flagshipRoot),
      null,
      "out-of-bounds Shanghai coordinate must filter out cleanly",
    )
    const tourPlans = collectMap3dTourPlans(controlledFlagship)
    assert.equal(tourPlans.length, 1)
    assert.equal(tourPlans[0]!.targets[0]!.shortName, "乌鲁木齐市")
    const revMatch = findMap3dRegionByCategoryName(controlledFlagship, "巴音郭楞")
    assert.ok(revMatch && revMatch.shortName === "巴音郭楞蒙古自治州")
    const bc = extractMap3dLinkageBroadcast(controlledFlagship, revMatch!.regionNode.id)
    assert.ok(bc && bc.broadcastEnabled && bc.shortName === "巴音郭楞蒙古自治州" && bc.adcode === 652800)

    // 7. Extensions: 60fps lift sync node IDs, 5-year Timeline Playback, & 2D+3D Showcase Foreboard Generator
    assert.equal(
      (barBatches[0]!.props?.mapBarRegionNodeIds as string[] | undefined)?.length,
      2,
      "bar-batch must attach mapBarRegionNodeIds for 60fps lift sync",
    )
    assert.equal(
      (rippleBatches[0]!.props?.mapRippleRegionNodeIds as string[] | undefined)?.length,
      4,
      "ripple-batch must attach mapRippleRegionNodeIds for 60fps lift sync",
    )
    assert.equal(
      (poiBatches[0]!.props?.mapPoiRegionNodeIds as string[] | undefined)?.length,
      sampleInteriorPois.length,
      "poi-batch must attach mapPoiRegionNodeIds for 60fps lift sync",
    )

    const sampleTlRows = buildSampleMap3dTimelineRows(vizRootNode, withVizProps)
    assert.equal(sampleTlRows.length, 10, "2 regions × 5 years (2022–2026) = 10 timeline rows")
    const withTimelineProps = withVizProps.map((n) =>
      n.id === created.rootNode.id
        ? {
            ...n,
            props: {
              ...n.props,
              timelineEnabled: true,
              timelineField: "year",
              controlValueNameField: "name",
              controlValueField: "value",
              ownDataJson: JSON.stringify(sampleTlRows),
            },
          }
        : n,
    )
    const tlPlans = collectMap3dTimelinePlans(withTimelineProps, "", [], { map3dTimeline: "2023" })
    assert.equal(tlPlans.length, 1)
    assert.deepEqual(tlPlans[0]!.frames, ["2022", "2023", "2024", "2025", "2026"])
    assert.equal(tlPlans[0]!.activeFrame, "2023")

    const eval2022 = applyAllMap3dNameControls(withTimelineProps, [], { map3dTimeline: "2022" })
    const eval2026 = applyAllMap3dNameControls(withTimelineProps, [], { map3dTimeline: "2026" })
    const bar2022 = eval2022.find((n) => n.props?.mapVizPart === "bar-batch")!
    const bar2026 = eval2026.find((n) => n.props?.mapVizPart === "bar-batch")!
    const bar2022H = (bar2022.props!.mapBarPacked as number[])[4]!
    const bar2026H = (bar2026.props!.mapBarPacked as number[])[4]!
    assert.ok(bar2026H > bar2022H, `2026 bar height (${bar2026H}) must grow taller than 2022 (${bar2022H})`)

    const tlRoot = withTimelineProps.find((n) => n.id === created.rootNode.id)!
    const showcaseFore = buildMap3dLinkedShowcaseForeboard({
      projectId: "proj-demo",
      mapRoot: tlRoot,
      allNodes: withTimelineProps,
    })
    assert.equal(showcaseFore.scene.cuboids.length, 3)
    assert.equal(showcaseFore.settings?.widthPx, 1920)
    assert.equal(showcaseFore.scene.settings?.widthPx, 1920)
    const headerLayer = showcaseFore.scene.cuboids.find((c) => c.id === "hud-map3d-header")!
    assert.equal(headerLayer.presetId, "text-title")
    assert.ok(headerLayer.widgetConfig?.subtitle?.includes("2D↔3D"))
    const syncedFore2022 = syncShowcaseForeboardWithMap3d(showcaseFore.scene, eval2022)
    const syncedFore2026 = syncShowcaseForeboardWithMap3d(showcaseFore.scene, eval2026)
    const rankLayer2022 = syncedFore2022.cuboids.find((c) => c.id === "hud-map3d-rank-bar")!
    const rankLayer2026 = syncedFore2026.cuboids.find((c) => c.id === "hud-map3d-rank-bar")!
    const rank2022 = (rankLayer2022.chart!.data.rows as Array<{ value: number }>)[0]!.value
    const rank2026 = (rankLayer2026.chart!.data.rows as Array<{ value: number }>)[0]!.value
    assert.ok(rank2026 > rank2022, "2D foreground ranking chart must update live across timeline frames")
    assert.equal(
      (rankLayer2026.chart!.data.chart as Record<string, unknown>).yAxisColor,
      "#f8fafc",
      "ranking chart must use high-contrast white labels",
    )

    // 8. True 3D -> 2D reverse chart filtering + multi-level drill-down data/POI/chart continuity
    const syncedFilteredBayingol = syncShowcaseForeboardWithMap3d(
      showcaseFore.scene,
      eval2026,
      "巴音郭楞",
    )
    const filteredRankRows = syncedFilteredBayingol.cuboids.find(
      (c) => c.id === "hud-map3d-rank-bar",
    )!.chart!.data.rows as Array<{ name: string; color?: string }>
    assert.equal(
      filteredRankRows.find((r) => r.name.includes("巴音郭楞"))?.color,
      "#f59e0b",
      "selected 3D prefecture must highlight in gold on left 2D ranking chart",
    )
    const filteredTrendLayer = syncedFilteredBayingol.cuboids.find(
      (c) => c.id === "hud-map3d-trend-line",
    )!
    const filteredTrendCfg = filteredTrendLayer.chart!.data.chart as Record<string, unknown>
    assert.ok(
      String(filteredTrendCfg.title).includes("巴音郭楞蒙古自治州"),
      "3D region selection must filter lower-right 5-year trend chart to selected prefecture",
    )
    const unfilteredTrendLayer = syncedFore2026.cuboids.find(
      (c) => c.id === "hud-map3d-trend-line",
    )!
    const total2026 = (unfilteredTrendLayer.chart!.data.rows as Array<{ value: number }>)[4]!.value
    const bayingol2026 = (filteredTrendLayer.chart!.data.rows as Array<{ value: number }>)[4]!.value
    assert.ok(
      bayingol2026 > 0 && bayingol2026 < total2026,
      "filtered prefecture 2026 trend value must reflect that prefecture rather than province total",
    )

    // Multi-level drill-down auto-synthesizes county timeline rows + interior county POIs & restores on drill-up
    const withTimelineAndPoi = withTimelineProps.map((n) =>
      n.id === created.rootNode.id
        ? {
            ...n,
            props: {
              ...n.props,
              map3dPoiEnabled: true,
              map3dPoiJson: JSON.stringify(sampleInteriorPois),
            },
          }
        : n,
    )
    const drilledShowcase = applyMap3dDrillDownInScene({
      scene: { ...created.nextScene, nodes: withTimelineAndPoi },
      rootId: created.rootNode.id,
      targetAdcode: 650100,
      targetName: "乌鲁木齐市",
      geoPack: urumqiPack,
      nextStack: [
        { adcode: 650000, name: "新疆维吾尔自治区", regionKey: "新疆维吾尔自治区" },
        { adcode: 650100, name: "乌鲁木齐市", regionKey: "乌鲁木齐市" },
      ],
      makeId: () => `dds-${seq++}`,
    })
    const evalDrilled2026 = applyAllMap3dNameControls(drilledShowcase.scene.nodes!, [], {
      map3dTimeline: "2026",
    })
    const drilledPois = evalDrilled2026.find((n) => n.props?.mapVizPart === "poi-batch")
    assert.ok(drilledPois, "drilled prefecture must auto-synthesize interior county poi-batch")
    const syncedDrilledFore = syncShowcaseForeboardWithMap3d(showcaseFore.scene, evalDrilled2026)
    const drilledHeader = syncedDrilledFore.cuboids.find((c) => c.id === "hud-map3d-header")!
    assert.ok(
      drilledHeader.widgetConfig?.title?.includes("新疆维吾尔自治区 · 乌鲁木齐市"),
      "foreboard header must reflect active drill-down path",
    )
    const drilledRankNames = (
      syncedDrilledFore.cuboids.find((c) => c.id === "hud-map3d-rank-bar")!.chart!.data
        .rows as Array<{ name: string }>
    ).map((r) => r.name)
    assert.ok(
      drilledRankNames.includes("天山区") && drilledRankNames.includes("水磨沟区"),
      "foreboard ranking chart must automatically list drilled sub-districts",
    )

    // Drill back up to root restores original province ownDataJson & map3dPoiJson losslessly
    const xinjiangPack = {
      adcode: 650000,
      regionKey: "新疆维吾尔自治区",
      bboxLonLat: [73.5, 34.3, 96.4, 49.2] as [number, number, number, number],
      bboxMercator: [8_144_498, 4_040_342, 10_767_866, 6_338_205] as [number, number, number, number],
      localBounds: [-5.75, -5.03, 5.75, 5.03] as [number, number, number, number],
      mapUvBounds: [5.75, -5.03, -5.75, 5.03, 0, 0, 1, 1] as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ],
      minElevM: 0,
      maxElevM: 5000,
      recommendedRelief: 0.1,
      albedoTextureUrl: "/kits/map3d/textures/650000/albedo.webp",
      normalTextureUrl: "/kits/map3d/textures/650000/normal.webp",
      demTextureUrl: "/kits/map3d/textures/650000/dem.png",
      features: [
        {
          name: "乌鲁木齐市",
          polygons: [[[-2.5, -1.5], [-1.5, -1.5], [-1.5, -0.5], [-2.5, -0.5]] as [number, number][]],
        },
        {
          name: "巴音郭楞蒙古自治州",
          polygons: [[[1.0, 1.0], [3.0, 1.0], [3.0, 3.0], [1.0, 3.0]] as [number, number][]],
        },
      ],
    }
    const drilledBackUp = applyMap3dDrillDownInScene({
      scene: drilledShowcase.scene,
      rootId: created.rootNode.id,
      targetAdcode: 650000,
      targetName: "新疆维吾尔自治区",
      geoPack: xinjiangPack,
      nextStack: [{ adcode: 650000, name: "新疆维吾尔自治区", regionKey: "新疆维吾尔自治区" }],
      makeId: () => `ddu-${seq++}`,
    })
    const restoredRoot = drilledBackUp.scene.nodes!.find((n) => n.id === created.rootNode.id)!
    assert.equal(
      restoredRoot.props?.ownDataJson,
      JSON.stringify(sampleTlRows),
      "drilling back to root must losslessly restore original province timeline dataset",
    )
    assert.equal(
      restoredRoot.props?.map3dPoiJson,
      JSON.stringify(sampleInteriorPois),
      "drilling back to root must losslessly restore original province Geo POIs",
    )
  })

  it("replicates 1:1 right-side menus and live runtime behavior across all 8 target levels of 写实风3D地图 and 科技风3D地图", () => {
    const realisticTwin = buildOfficialWhaleTwinScene("3d-whaletwin-realistic-map")
    const techTwin = buildOfficialWhaleTwinScene("3d-whaletwin-tech-map")
    assert.ok(realisticTwin, "missing 写实风3D地图 scene")
    assert.ok(techTwin, "missing 科技风3D地图 scene")

    const makeBoardWithWidget = (
      presetId: string,
      name: string,
      twin: NonNullable<typeof techTwin>,
    ): {
      boardScene: EditableScene
      widgetLayer: EditableLayer
    } => {
      const widgetLayer: EditableLayer = {
        id: `layer-${presetId}`,
        name,
        category: "3d",
        presetId,
        center: [0, 0, 0],
        size: [960, 1, 540],
        color: [0.1, 0.2, 0.3],
        widgetConfig: {},
        twinScene: {
          ...structuredClone(twin),
          cuboids: [],
        } as EditableScene,
      }
      return {
        widgetLayer,
        boardScene: {
          view: "board",
          cuboids: [widgetLayer],
        },
      }
    }

    const renderInspector = (
      sceneArg: EditableScene,
      selectedLayer: EditableLayer | null,
      activeTab: "style" | "interaction" | "data" | "code",
      isTwinEditMode: boolean,
      selectedTwinTarget?:
        | { kind: "scene" }
        | { kind: "sky" }
        | { kind: "camera"; id: string }
        | { kind: "node"; id: string }
        | { kind: "material"; id: string },
      stateMode = "default",
    ) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardName: "子看板1",
            scene: sceneArg,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer,
            activeTab,
            onTabChange: () => {},
            stateMode,
            onStateModeChange: () => {},
            grid: false,
            onGridChange: () => {},
            rulers: false,
            onRulersChange: () => {},
            onSelectBoard: () => {},
            onUpdateSettings: () => {},
            onBackgroundChange: () => {},
            onUpdateLayer: () => {},
            onUpdateTwinScene: () => {},
            isTwinEditMode,
            selectedTwinTarget,
          }),
        ),
      )

    // 1. Outer 2D Board Widget (写实风3D地图 & 科技风3D地图)
    const techBoard = makeBoardWithWidget("3d-whaletwin-tech-map", "科技风3D地图", techTwin!)
    const realisticBoard = makeBoardWithWidget(
      "3d-whaletwin-realistic-map",
      "写实风3D地图",
      realisticTwin!,
    )
    const outerStyleHtml = renderInspector(
      techBoard.boardScene,
      techBoard.widgetLayer,
      "style",
      false,
    )
    for (const label of [
      "组件旋转",
      "锁定宽高比",
      "响应式布局",
      "边框设置",
      "背景设置",
      "组件封面",
    ]) {
      assert.ok(outerStyleHtml.includes(label), `Outer style missing ${label}`)
    }
    const outerDataHtml = renderInspector(
      techBoard.boardScene,
      techBoard.widgetLayer,
      "data",
      false,
    )
    for (const label of [
      "数据联动",
      "联动其他组件",
      "受其他组件联动",
      "数据筛选",
      "数据条件字段",
    ]) {
      assert.ok(outerDataHtml.includes(label), `Outer data missing ${label}`)
    }

    // Build editable 3D inner scene for 科技风3D地图 and 写实风3D地图
    const makeInner3dScene = (layer: EditableLayer): EditableScene => ({
      ...createDefaultTwinScene("3d-whaletwin"),
      ...structuredClone(layer.twinScene!),
      view: "scene",
      cuboids: [],
    })
    const techInner = makeInner3dScene(techBoard.widgetLayer)
    const realisticInner = makeInner3dScene(realisticBoard.widgetLayer)
    const techDoc = techInner as unknown as TwinSceneDocument

    // 2. Inner 场景 (P01): headers + 6-layer bloom cluster 层1..层6 round-trip
    const sceneHtml = renderInspector(techInner, null, "style", true, { kind: "scene" })
    for (const secHeader of ["基础设置", "指北针偏移", "昼夜", "泛光", "辉光"]) {
      assert.ok(sceneHtml.includes(secHeader), `Scene P01 missing section ${secHeader}`)
    }
    const p01Opts = twinSceneToP01Options(techDoc)
    const bloomCluster = p01Opts["bloom-level"] as Record<string, unknown>
    assert.deepEqual(bloomCluster.indexes, ["层1", "层2", "层3", "层4", "层5", "层6"])
    const patchedP01 = applyP01OptionPatch(techDoc, "bloom-level", {
      ...bloomCluster,
      层1: { "bloom-level-kernel": 48, "bloom-level-tint": "#38bdf8" },
      层6: { "bloom-level-kernel": 3, "bloom-level-tint": "#f43f5e" },
    })
    assert.equal(patchedP01.sceneSettings?.postProcess?.bloom?.layers?.[0]?.kernel, 48)
    assert.equal(patchedP01.sceneSettings?.postProcess?.bloom?.layers?.[5]?.tint, "#f43f5e")

    // 3. Inner 天空 (P02) & 4. 鸟瞰相机 (Camera)
    const skyHtml = renderInspector(techInner, null, "style", true, { kind: "sky" })
    assert.ok(skyHtml.includes("大气散射") || skyHtml.includes("雾效"), "Sky P02 inspector rendered")
    const patchedSkyDoc = applyP02OptionPatch(techDoc, "fog2-density", 0.015)
    assert.equal(
      patchedSkyDoc.sky?.fog?.enabled,
      true,
      "fog2-density > 0 must auto-enable sky.fog.enabled",
    )
    const camId = techInner.cameras?.[0]?.id ?? "cam-default"
    const camHtml = renderInspector(techInner, null, "style", true, { kind: "camera", id: camId })
    assert.ok(camHtml.includes("当前视角"), "Camera inspector missing 当前视角 sync banner")

    // 5. Inner 模型层 (浙江省_科技风): frustum triggers allowed & 数据筛选开关
    const mapRoot = techInner.nodes!.find((n) => isMap3dRootNode(n))!
    assert.ok(mapRoot, "Tech map root node exists")
    assert.equal(isFrustumTriggerAllowedForNode(mapRoot), true)
    const mapInteractHtml = renderInspector(techInner, null, "interaction", true, {
      kind: "node",
      id: mapRoot.id,
    })
    assert.ok(mapInteractHtml.includes("添加交互"), "Map3D interaction tab rendered")
    const mapDataHtml = renderInspector(techInner, null, "data", true, {
      kind: "node",
      id: mapRoot.id,
    })
    assert.ok(mapDataHtml.includes("数据筛选开关"), "Map3D data tab missing 数据筛选开关")
    assert.ok(mapDataHtml.includes("拖入数据字段"), "Map3D data tab missing 拖入数据字段")

    // 6. Inner 形状 > 平面: exact 7-section order without duplicate cuboid cards
    const groundPlane = techInner.nodes!.find(
      (n) => n.kind === "primitive" && n.props?.shape === "ground",
    )!
    assert.ok(groundPlane, "Tech map ground plane exists")
    const planeStyleHtml = renderInspector(techInner, null, "style", true, {
      kind: "node",
      id: groundPlane.id,
    })
    const expectedPlaneSections = [
      "基础设置",
      "平面",
      "裁切平面",
      "变换",
      "面板",
      "物理仿真",
      "空间位置检测",
    ]
    let lastPos = -1
    for (const sec of expectedPlaneSections) {
      const pos = planeStyleHtml.indexOf(sec, lastPos + 1)
      assert.ok(pos > lastPos, `Ground plane section order violation at ${sec}`)
      lastPos = pos
    }
    const planeCodeHtml = renderInspector(techInner, null, "code", true, {
      kind: "node",
      id: groundPlane.id,
    })
    assert.ok(planeCodeHtml.includes("平面"), "Ground plane code tab displays 平面")
    const initPlaneOpts = twinNodeToSchemaOptions(groundPlane)
    assert.equal(initPlaneOpts.opacity, 100, "Ground plane opacity must map 1.0 -> 100%")
    const halfOpacityPlane = applyNodeSchemaOptionPatch(groundPlane, "opacity", 45)
    assert.ok(Math.abs((halfOpacityPlane.opacity ?? 1) - 0.45) < 1e-6)
    const prevW = groundPlane.props!.width as number
    const prevGs = (initPlaneOpts["ground-size"] as [number, number])[0]
    const doubledPlane = applyNodeSchemaOptionPatch(groundPlane, "ground-size", [
      prevGs * 2,
      prevGs * 2,
    ])
    assert.ok(
      Math.abs(((doubledPlane.props?.width as number) ?? 0) - prevW * 2) < 1e-4,
      "ground-size must scale Mercator plane world width proportionally",
    )
    const clippedPlane = applyNodeSchemaOptionPatch(
      applyNodeSchemaOptionPatch(groundPlane, "clip", true),
      "affect-targets",
      mapRoot.id,
    )
    assert.equal(clippedPlane.props?.clippingTargetId, mapRoot.id)

    // 7. Inner 标绘层 > 免费标记1: 6-section 标记组 style, per-state editing, pre-authored visual angle interaction, and live geo data binding
    const freeMarker = techInner.nodes!.find((n) => n.id === "node-tech-map-marker-1")!
    assert.ok(freeMarker, "免费标记1 node exists in 科技风3D地图")
    const markerStyleDefault = renderInspector(
      techInner,
      null,
      "style",
      true,
      { kind: "node", id: freeMarker.id },
      "default",
    )
    for (const sec of [
      "基础设置",
      "标记状态",
      "标记主体",
      "样式配置",
      "标记文本",
      "标记面板",
      "自动选中",
    ]) {
      assert.ok(markerStyleDefault.includes(sec), `免费标记1 style missing ${sec}`)
    }
    const markerInteractHtml = renderInspector(techInner, null, "interaction", true, {
      kind: "node",
      id: freeMarker.id,
    })
    assert.ok(
      markerInteractHtml.includes("visual angle"),
      "免费标记1 pre-authored visual angle interaction missing",
    )
    assert.ok(
      markerInteractHtml.includes("(100m, 75°)"),
      "visual angle interaction subtitle should format distance and beta cleanly",
    )
    const instantParsed = parseMarkerActionTarget(
      {
        target: freeMarker.id,
        actionPayload: JSON.stringify({
          markerId: freeMarker.id,
          durationSec: 1.5,
          distance: 100,
          alpha: 0,
          beta: 75,
          switchMode: "instant",
        }),
      },
      "__board__",
    )
    assert.equal(instantParsed.durationSec, 0, "switchMode: instant must zero durationSec")

    const markerDataHtml = renderInspector(techInner, null, "data", true, {
      kind: "node",
      id: freeMarker.id,
    })
    for (const label of [
      "自由标记层",
      "复制自由标记数据",
      "数据标记层",
      "是否跟随路径旋转",
      "数据联动",
      "选中传递",
      "数据筛选",
      "看板公共数据",
      "组件自有数据",
    ]) {
      assert.ok(markerDataHtml.includes(label), `免费标记1 data tab missing ${label}`)
    }

    // Verify live runtime ownDataJson Geo projection onto Zhejiang 3D map top surface
    const sceneWithMarkerOwnData: EditableScene = {
      ...techInner,
      nodes: techInner.nodes!.map((n) =>
        n.id === freeMarker.id
          ? {
              ...n,
              props: {
                ...n.props,
                dataSourceScope: "own",
                "mark-location-type": "geo",
                "mark-key": "id",
                "mark-name": "name",
                "mark-location-data": "location",
                ownDataJson: JSON.stringify([
                  { id: "hz", name: "杭州市", location: "120.155,30.274,0" },
                  { id: "wz", name: "温州市", location: "120.699,27.994,0" },
                ]),
              },
            }
          : n,
      ),
    }
    const { scene: resolvedMarkerScene } = resolveSceneWithTwinDataBindings(
      sceneWithMarkerOwnData,
      { dataSources: [] },
    )
    const resolvedFreeMarker = resolvedMarkerScene.nodes!.find(
      (n) => n.id === "node-tech-map-marker-1",
    )!
    const spawnedItems = resolvedFreeMarker.props?.items as Array<{
      key: string
      name: string
      position: [number, number, number]
    }>
    assert.equal(spawnedItems.length, 2, "ownDataJson must spawn 2 live 3D pins")
    assert.equal(spawnedItems[0].name, "杭州市")
    assert.ok(
      Math.abs(spawnedItems[0].position[0]) < 25 && Math.abs(spawnedItems[0].position[2]) < 25,
      `Hangzhou WGS84 pin must project inside Zhejiang local map bounds, got ${JSON.stringify(spawnedItems[0].position)}`,
    )
    assert.ok(
      spawnedItems[0].position[1] > 0.3,
      `Hangzhou pin Y must sit on top of extruded Zhejiang surface, got ${spawnedItems[0].position[1]}`,
    )

    // 8. Inner 材质: 视频播放完 shown on BOTH realistic .webm and tech map-tech-hud.webp + 代码 > 更多 > PBR材质
    const techHudMat = techInner.materials!.find((m) =>
      m.pbr?.albedoTextureUrl?.includes("map-tech-hud.webp"),
    )!
    const realisticHudMat = realisticInner.materials!.find((m) =>
      m.pbr?.albedoTextureUrl?.includes("map-realistic-hud.webm"),
    )!
    assert.ok(techHudMat && realisticHudMat, "HUD ring materials exist in both presets")
    const techHudStyleHtml = renderInspector(techInner, null, "style", true, {
      kind: "material",
      id: techHudMat.id,
    })
    const realisticHudStyleHtml = renderInspector(realisticInner, null, "style", true, {
      kind: "material",
      id: realisticHudMat.id,
    })
    assert.ok(
      techHudStyleHtml.includes("视频播放完") && techHudStyleHtml.includes("从第几秒开始循环播放"),
      "Tech HUD ring material must expose 视频播放完 & 从第几秒开始循环播放",
    )
    assert.ok(
      realisticHudStyleHtml.includes("视频播放完") &&
        realisticHudStyleHtml.includes("从第几秒开始循环播放"),
      "Realistic HUD ring material must expose 视频播放完 & 从第几秒开始循环播放",
    )
    const matCodeHtml = renderInspector(techInner, null, "code", true, {
      kind: "material",
      id: techHudMat.id,
    })
    assert.ok(matCodeHtml.includes("PBR材质"), "Material code tab 更多 must display PBR材质")
    const boostedMat = applyMaterialOptionPatch(
      applyMaterialOptionPatch(techHudMat, "albedo-strength", 3),
      "albedo-texture-level",
      2.5,
    )
    assert.ok(
      Math.abs((boostedMat.pbr?.albedoStrength ?? 0) - 7.5) < 1e-6,
      "albedo-strength * albedo-texture-level must multiply cleanly into pbr.albedoStrength",
    )
  })

  it("preserves GeoJSON Polygon & MultiPolygon inner holes through authoring, FlatBuffers wire round-trip & GeoPack conversion", () => {
    const geoJsonWithHoles = JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { name: "千岛湖区" },
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [118.8, 29.4],
                [119.2, 29.4],
                [119.2, 29.8],
                [118.8, 29.8],
                [118.8, 29.4],
              ],
              // Inner lake hole 1
              [
                [118.9, 29.5],
                [119.0, 29.5],
                [119.0, 29.6],
                [118.9, 29.6],
                [118.9, 29.5],
              ],
              // Inner lake hole 2
              [
                [119.05, 29.62],
                [119.12, 29.62],
                [119.12, 29.70],
                [119.05, 29.70],
                [119.05, 29.62],
              ],
              // Degenerate 2-point hole that must be ignored cleanly
              [
                [118.85, 29.45],
                [118.86, 29.45],
              ],
              // Collinear zero-area 3-point hole that must also be ignored cleanly
              [
                [118.84, 29.46],
                [118.88, 29.46],
                [118.92, 29.46],
                [118.84, 29.46],
              ],
            ],
          },
        },
        {
          type: "Feature",
          properties: { name: "双岛群" },
          geometry: {
            type: "MultiPolygon",
            coordinates: [
              [
                [
                  [119.3, 29.4],
                  [119.6, 29.4],
                  [119.6, 29.7],
                  [119.3, 29.7],
                  [119.3, 29.4],
                ],
                // Hole in first island
                [
                  [119.4, 29.5],
                  [119.5, 29.5],
                  [119.5, 29.6],
                  [119.4, 29.6],
                  [119.4, 29.5],
                ],
              ],
              [
                // Second island without any hole
                [
                  [119.65, 29.45],
                  [119.75, 29.45],
                  [119.75, 29.55],
                  [119.65, 29.55],
                  [119.65, 29.45],
                ],
              ],
            ],
          },
        },
      ],
    })

    const parsed = parseGeoJsonToMap3dFeatures(geoJsonWithHoles, "镂空湖泊地图")
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.features.length, 2)
    // Polygon with 2 valid holes (degenerate 2-pt hole stripped)
    assert.equal(parsed.features[0]!.polygons.length, 1)
    assert.equal(parsed.features[0]!.holes?.[0]?.length, 2)
    assert.equal(parsed.features[0]!.holes?.[0]?.[0]?.length, 4)
    assert.equal(parsed.features[0]!.holes?.[0]?.[1]?.length, 4)
    // MultiPolygon: island 0 has 1 hole, island 1 has 0 holes
    assert.equal(parsed.features[1]!.polygons.length, 2)
    assert.equal(parsed.features[1]!.holes?.[0]?.length, 1)
    assert.equal(parsed.features[1]!.holes?.[1]?.length, 0)

    let seq = 0
    const created = buildGeoJsonMap3dCreationResult({
      scene: createEmptyEditable3dScene(),
      parsed,
      fileName: "hollow-lakes.geojson",
      makeId: () => `hole-${++seq}`,
      style: "tech",
    })
    const nodes = created.nextScene.nodes ?? []

    // Glow mesh must NOT receive mapPolygonHoles
    const glowMesh = nodes.find((n) => n.props?.mapMeshPart === "glow")
    assert.ok(glowMesh)
    assert.equal(glowMesh.props?.mapPolygonHoles, undefined)

    // 千岛湖区 surface/side/border must each carry 2 encoded holes (2 * (2 + 4*2) = 20 floats)
    const lakeMeshes = nodes.filter((n) => n.props?.mapSubRegionName === "千岛湖区" && n.kind === "primitive")
    assert.equal(lakeMeshes.length, 3, "surface, side, border")
    for (const m of lakeMeshes) {
      const encoded = m.props?.mapPolygonHoles as number[] | undefined
      assert.ok(Array.isArray(encoded), `${m.name} must carry mapPolygonHoles`)
      assert.equal(encoded.length, 20, "2 quad holes => 2 * (ownerIdx + count + 8 coords) = 20 floats")
      assert.equal(encoded[0], 0)
      assert.equal(encoded[1], 4)
      assert.equal(encoded[10], 0)
      assert.equal(encoded[11], 4)
    }

    // 双岛群_1 has 1 hole (10 floats); 双岛群_2 has no hole (undefined)
    const island1Surf = nodes.find(
      (n) => n.props?.mapSubRegionName === "双岛群_1" && n.props?.mapMeshPart === "surface",
    )
    const island2Surf = nodes.find(
      (n) => n.props?.mapSubRegionName === "双岛群_2" && n.props?.mapMeshPart === "surface",
    )
    assert.ok(island1Surf && island2Surf)
    assert.equal((island1Surf.props?.mapPolygonHoles as number[] | undefined)?.length, 10)
    assert.equal(island2Surf.props?.mapPolygonHoles, undefined)

    // FlatBuffers round-trip must losslessly preserve mapPolygonHoles on save/reload & publish
    const wire = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "board-holes",
        name: "Hollow GeoJSON Board",
        settings: DEFAULT_BOARD_SETTINGS,
        scene: created.nextScene,
      },
    })
    const decoded = decodeCanvasDocumentToBoard(wire.snapshot)
    assert.ok(decoded, "FlatBuffers round-trip must decode cleanly")
    const rtLakeSurf = decoded.scene.nodes?.find(
      (n) => n.props?.mapSubRegionName === "千岛湖区" && n.props?.mapMeshPart === "surface",
    )
    assert.ok(rtLakeSurf)
    assert.deepEqual(
      rtLakeSurf.props?.mapPolygonHoles,
      lakeMeshes[0]!.props?.mapPolygonHoles,
      "mapPolygonHoles must survive FlatBuffers serialization losslessly",
    )

    // convertGeoJsonToMap3dGeoPack strips duplicate closing vertices, drops zero-area holes, & preserves owner indices
    const pack = convertGeoJsonToMap3dGeoPack(JSON.parse(geoJsonWithHoles), 330127, "淳安县")
    assert.ok(pack)
    assert.equal(pack.features[0]?.polygons[0]?.length, 4, "closing vertex must be deduplicated in GeoPack")
    assert.equal(pack.features[0]?.holes?.[0]?.length, 2, "2-pt and collinear zero-area holes must be stripped")
    assert.equal(pack.features[0]?.holes?.[0]?.[0]?.length, 4)
    assert.equal(pack.features[1]?.holes?.[0]?.length, 1)
    assert.equal(pack.features[1]?.holes?.[1]?.length, 0)

    // Centered hollow donut: imported GeoJSON exposes geo bounds, sample POI lands on solid land outside central hole,
    // POI inside the lake hole is rejected, and heatmap overlay forwards `mapPolygonHoles`.
    const donutGeoJson = JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { name: "环形岛" },
          geometry: {
            type: "GeometryCollection",
            geometries: [
              {
                type: "Polygon",
                coordinates: [
                  [
                    [118.8, 29.4],
                    [119.2, 29.4],
                    [119.2, 29.8],
                    [118.8, 29.8],
                    [118.8, 29.4],
                  ],
                  [
                    [118.9, 29.5],
                    [119.1, 29.5],
                    [119.1, 29.7],
                    [118.9, 29.7],
                    [118.9, 29.5],
                  ],
                ],
              },
            ],
          },
        },
      ],
    })
    const donutPack = convertGeoJsonToMap3dGeoPack(JSON.parse(donutGeoJson), 330128, "环形岛")
    assert.ok(donutPack && donutPack.features[0]?.holes?.[0]?.length === 1, "GeoPack must support GeometryCollection holes")

    const donutParsed = parseGeoJsonToMap3dFeatures(donutGeoJson, "环形岛地图")
    assert.equal(donutParsed.ok, true)
    if (!donutParsed.ok) return
    assert.ok(Array.isArray(donutParsed.bboxMercator) && donutParsed.bboxMercator.length === 4)
    assert.ok(Array.isArray(donutParsed.localBounds) && donutParsed.localBounds.length === 4)

    let dSeq = 0
    const donutRealistic = buildGeoJsonMap3dCreationResult({
      scene: createEmptyEditable3dScene(),
      parsed: donutParsed,
      fileName: "donut.geojson",
      makeId: () => `donut-${++dSeq}`,
      style: "realistic",
    })
    const donutNodes = donutRealistic.nextScene.nodes ?? []
    const donutRoot = donutNodes.find((n) => n.id === donutRealistic.rootNode.id)!
    const donutSurf = donutNodes.find((n) => n.props?.mapMeshPart === "surface")!
    assert.ok(
      typeof donutSurf.props?.mapRelief === "number" && donutSurf.props.mapRelief > 0,
      "realistic GeoJSON map must activate DEM province-grid relief path",
    )
    assert.ok(Array.isArray(donutSurf.props?.mapUvBounds))
    assert.equal((donutSurf.props?.mapPolygonHoles as number[] | undefined)?.length, 10)

    // Sample POI on a centered donut must NOT fall into the central lake hole (119.0, 29.6)
    const samplePois = buildSampleMap3dPoiRows(donutRoot, donutNodes)
    assert.equal(samplePois.length, 1, "sample POI must be generated on solid annulus")
    const projSample = projectLonLatToMap3dLocalXZ(samplePois[0]!.lon, samplePois[0]!.lat, donutRoot)
    assert.ok(projSample, "imported GeoJSON must project sample POI back to local XZ")
    assert.ok(
      Math.max(Math.abs(projSample[0]), Math.abs(projSample[1])) > 2.8,
      `sample POI must lie outside central lake hole (half-width ~2.875), got ${JSON.stringify(projSample)}`,
    )

    // Overlay builder accepts solid-ring POI, rejects hole-center POI (119.0, 29.6), and forwards holes to heatmap
    const overlayRootNodes = donutNodes.map((n) =>
      n.id === donutRoot.id
        ? {
            ...n,
            props: {
              ...n.props,
              map3dPoiEnabled: true,
              map3dHeatmapEnabled: true,
              map3dPoiJson: JSON.stringify([
                { name: "湖心误点", lon: 119.0, lat: 29.6, value: 99 },
                { name: "环岛实地点", lon: 118.85, lat: 29.6, value: 88 },
              ]),
            },
          }
        : n,
    )
    const overlays = buildMap3dRegionVisualOverlayNodes(overlayRootNodes)
    const poiOverlay = overlays.find((n) => n.props?.mapVizPart === "poi-batch")
    const heatmapOverlay = overlays.find((n) => n.props?.mapVizPart === "heatmap")
    assert.ok(poiOverlay, "solid-land POI must emit poi-batch overlay")
    assert.equal(
      (poiOverlay.props?.mapPoiPacked as number[] | undefined)?.length,
      7,
      "hole-center POI must be excluded leaving only 1 valid POI",
    )
    assert.ok(heatmapOverlay, "heatmap overlay must be emitted")
    assert.equal((heatmapOverlay.props?.mapPolygonHoles as number[] | undefined)?.length, 10, "heatmap must receive mapPolygonHoles")
  })
})
