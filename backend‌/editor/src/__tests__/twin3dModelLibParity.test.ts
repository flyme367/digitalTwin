import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { Twin3DCardThumb } from "@/components/Twin3DMenuIcons"
import { filterComponentPresets } from "@/components/ComponentRail"
import {
  EditorViewport,
  MODEL_PLACEMENT_CURSOR_STYLE,
  resolveViewportStageCursor,
} from "@/components/EditorViewport"
import {
  InspectorPanel,
  isFrustumTriggerAllowedForNode,
} from "@/components/InspectorPanel"
import { KitOptionRow } from "@/components/inspector/KitConfigPanel"
import { ModelNodeInspector } from "@/components/inspector/ModelNodeInspector"
import { ModelPhysicsSection } from "@/components/model/ModelCommonSections"
import {
  TwinNodeInspector,
  applyNodeSchemaOptionBatchPatch,
  applyNodeSchemaOptionPatch,
  countMaterialReferences,
  twinNodeToSchemaOptions,
  twinSceneToP01Options,
} from "@/components/inspector/TwinNodeInspector"
import { listNodesUsingMaterial } from "@/lib/twinSurfaceAuthoring"
import { kitPieceOptionDefinitionsFor } from "@/kits/optionSchema"
import { kitPiecesToTwinSceneDocument } from "@/lib/kitScene3dBridge"
import {
  applyNodePhysicsPatch,
  canDeleteTwinNode,
  canDragTwinNode,
  canReparentTwinNode,
} from "@/lib/twinFxSceneAuthoring"
import {
  classifyOfficialModelPreset,
  resetModelNodeSectionDefaults,
  resolveModelContextMenuSpec,
} from "@/lib/twinModelRoleRegistry"
import {
  collectExtraSchemaSections,
  evaluateSchemaFieldDependency,
} from "@/components/model"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  DEFAULT_BOARD_SETTINGS,
  createDefaultTwinScene,
  type EditableScene,
  type Twin3DPreset,
} from "@/lib/editorTypes"
import { TWIN_3D_PRESETS, getTwin3DTertiaryTags } from "@/lib/twin3dCatalog"
import {
  MODEL_LIB_CATEGORY_BY_SLUG,
  buildModelLibPresetsFromManifest,
  buildModelLibTertiaryTags,
  getLoadedModelLibManifest,
  getModelLibConfigSchema,
  hasLoadedModelLibManifest,
  parseModelLibConfigSchema,
  parseModelLibManifest,
  type ModelLibConfigSchema,
  type ModelLibSlug,
} from "@/lib/twin3dModelLibCatalog"
import {
  createLibraryModelFromPreset,
  createModelPathChild,
  createRailEnclosureFromPreset,
  isLibraryModelCatalogPreset,
  isOriginAtBaseLibraryPreset,
  isRailEnclosureCatalogPreset,
  readModelPathConfig,
  removeModelPathNodeCascade,
  resolveLibraryModelSpawnCenter,
  resolveModelInspectorRole,
  sampleModelPathTransforms,
  syncModelPathChildren,
} from "@/lib/twinModelAuthoring"
import { collectDocumentBinaryAssetUrls, serializeCanvasDocument } from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"

const editorRoot = path.resolve(import.meta.dirname, "../..")

function makeBlankScene(): EditableScene & TwinSceneDocument {
  return {
    view: "scene",
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [createDefaultTwinCamera()],
    materials: [],
    nodes: [],
    interactions: [],
    dataBindings: [],
    extensions: [],
    cuboids: [],
  }
}

describe("ShanHaiBi v4.7.14 ModelLib Data-Driven Catalog, Badges & Base-Origin Placement", () => {
  it("keeps twin3dModelLibCatalog completely free of JSON.stringify and JSON.parse", () => {
    const src = fs.readFileSync(
      path.resolve(editorRoot, "src/lib/twin3dModelLibCatalog.ts"),
      "utf8",
    )
    assert.equal(src.includes("JSON.stringify"), false)
    assert.equal(src.includes("JSON.parse"), false)
  })

  it("parses manifest.json & config schema into /kits/modellib/ GLB presets with crown badges and tags", () => {
    const schemaRaw = {
      id: "rock-basic",
      appliesTo: ["岩石"],
      sections: [
        {
          title: "基础配置",
          fields: [
            { key: "lod-bias", label: "LOD 偏移", control: "slider", default: 1.0, min: 0.2, max: 3, step: 0.1 },
          ],
        },
      ],
      layerAssociation: { rootMode: "single-piece" },
      visualEffects: [
        {
          key: "moss-tint",
          label: "苔藓着染",
          fields: [{ key: "moss-strength", label: "苔藓浓度", control: "slider", default: 0.4, min: 0, max: 1 }],
        },
      ],
    }
    const schema = parseModelLibConfigSchema(schemaRaw)
    assert.ok(schema)
    const schemaMap = new Map<string, ModelLibConfigSchema>([[schema.id, schema]])

    const manifest = parseModelLibManifest({
      category: "环境",
      slug: "environment",
      tertiaryTags: ["地形", "岩石", "空标签"],
      items: [
        {
          id: "granite-rock-01",
          name: "花岗岩01",
          tertiaryTag: "岩石",
          premium: true,
          thumb: "granite-rock-01.webp",
          approxSizeMeters: [2.4, 1.35, 1.9],
          description: "自然风化花岗岩模块",
          configSchema: "rock-basic",
          layerTree: [{ name: "主体网格", children: [] }],
          visualEffects: ["moss-tint"],
        },
        {
          id: "alpine-terrain-a",
          name: "山地地形A",
          tertiaryTag: "地形",
          premium: false,
          thumb: "thumbs/environment/alpine-terrain-a.webp",
          approxSizeMeters: [12, 5.5, 10],
          description: "标准地形山体",
          layerTree: [],
          visualEffects: [],
        },
      ],
    })
    assert.ok(manifest)
    assert.deepEqual(buildModelLibTertiaryTags(manifest), ["全部", "地形", "岩石"])

    const presets = buildModelLibPresetsFromManifest(manifest, schemaMap)
    assert.equal(presets.length, 2)

    const vipPreset = presets[0]
    assert.equal(vipPreset.twinCategory, "model")
    assert.equal(vipPreset.subGroup, "模型库")
    assert.equal(vipPreset.subCategory, "环境")
    assert.equal(vipPreset.tertiaryTag, "岩石")
    assert.equal(vipPreset.nodeKind, "gltfModel")
    assert.equal(vipPreset.assetUrl, "/kits/modellib/glb/environment/granite-rock-01.glb")
    assert.equal(vipPreset.thumbnailUrl, "/kits/modellib/thumbs/environment/granite-rock-01.webp")
    assert.deepEqual(vipPreset.defaultSize3D, [2.4, 1.35, 1.9])
    assert.equal(vipPreset.nodeProps?.vipBadge, true)
    assert.equal(vipPreset.nodeProps?.originAtBase, true)
    assert.equal(vipPreset.nodeProps?.configSchema, "rock-basic")
    assert.deepEqual(vipPreset.nodeProps?.visualEffectKeys, ["moss-tint"])
    assert.equal(isLibraryModelCatalogPreset(vipPreset), true)
    assert.equal(isOriginAtBaseLibraryPreset(vipPreset), true)

    const vipHtml = renderToStaticMarkup(React.createElement(Twin3DCardThumb, { preset: vipPreset }))
    assert.ok(vipHtml.includes("/kits/modellib/thumbs/environment/granite-rock-01.webp"))
    assert.ok(vipHtml.includes('aria-label="VIP"'))

    const freePreset = presets[1]
    assert.equal(freePreset.nodeProps?.vipBadge, undefined)
    assert.equal(freePreset.thumbnailUrl, "/kits/modellib/thumbs/environment/alpine-terrain-a.webp")
    const freeHtml = renderToStaticMarkup(React.createElement(Twin3DCardThumb, { preset: freePreset }))
    assert.equal(freeHtml.includes('aria-label="VIP"'), false)
  })

  it("places originAtBase GLB presets at y=0 (or ground hit Y) and preserves half-height for legacy primitives", () => {
    const manifest = parseModelLibManifest({
      category: "设备",
      slug: "equipment",
      tertiaryTags: ["公共设备"],
      items: [
        {
          id: "cabinet-01",
          name: "户外配电柜",
          tertiaryTag: "公共设备",
          premium: false,
          thumb: "cabinet-01.webp",
          approxSizeMeters: [1.2, 2.0, 0.9],
          configSchema: "equip-std",
          layerTree: [],
          visualEffects: [],
        },
      ],
    })
    assert.ok(manifest)
    const [glbPreset] = buildModelLibPresetsFromManifest(manifest)

    assert.deepEqual(
      resolveLibraryModelSpawnCenter({
        size: glbPreset.defaultSize3D,
        placedCenter: [2, 1.0, -4],
        originAtBase: true,
      }),
      [2, 0, -4],
    )
    assert.deepEqual(
      resolveLibraryModelSpawnCenter({
        size: glbPreset.defaultSize3D,
        explicitCenter: [5, 0, -3],
        placedCenter: [0, 0, 0],
        originAtBase: true,
      }),
      [5, 0, -3],
    )
    assert.deepEqual(
      resolveLibraryModelSpawnCenter({
        size: [1.2, 2.0, 0.9],
        explicitCenter: [5, 0, -3],
        placedCenter: [0, 0, 0],
        originAtBase: false,
      }),
      [5, 1, -3],
    )

    let seq = 0
    const created = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: glbPreset,
      center: [2, 0, -4],
      size: glbPreset.defaultSize3D,
      makeId: () => `test-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })

    assert.equal(created.managerNode.props?.originAtBase, true)
    assert.equal(created.managerNode.props?.modellibSlug, "equipment")
    assert.equal(created.managerNode.props?.modellibItemId, "cabinet-01")
    assert.equal(created.managerNode.props?.configSchema, "equip-std")
    assert.equal(created.pieceNode.kind, "gltfModel")
    assert.deepEqual(created.pieceNode.position, [2, 0, -4])
    assert.equal(created.pieceNode.props?.originAtBase, true)

    const docInput = {
      mode: "preview" as const,
      activeRole: "board" as const,
      activeBoard: {
        id: "main",
        name: "主场景",
        scene: created.nextScene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    }

    const binaryUrls = collectDocumentBinaryAssetUrls(docInput)
    assert.equal(
      binaryUrls.get("/kits/modellib/glb/equipment/cabinet-01.glb"),
      "/kits/modellib/glb/equipment/cabinet-01.glb",
    )

    // Ensure DTCD FlatBuffers serialization round-trips without error
    const encoded = serializeCanvasDocument(docInput)
    assert.ok(encoded.snapshot.byteLength > 0)
    assert.equal(
      encoded.binaryAssetUrls.get("/kits/modellib/glb/equipment/cabinet-01.glb"),
      "/kits/modellib/glb/equipment/cabinet-01.glb",
    )
  })

  it("ensures every loaded manifest category replaces placeholders 100% and exposes valid tertiary tags", () => {
    for (const [slug, categoryLabel] of Object.entries(MODEL_LIB_CATEGORY_BY_SLUG) as [ModelLibSlug, string][]) {
      const tags = getTwin3DTertiaryTags("model", categoryLabel)
      assert.equal(tags[0], "全部")
      assert.ok(tags.length >= 2)
      const items = TWIN_3D_PRESETS.filter(
        (p) => p.twinCategory === "model" && p.subCategory === categoryLabel,
      )
      assert.ok(items.length > 0, `Category ${categoryLabel} must have presets`)
      if (hasLoadedModelLibManifest(slug)) {
        for (const item of items) {
          assert.equal(item.nodeKind, "gltfModel", `${item.id} in ${categoryLabel} must be gltfModel`)
          assert.ok(item.assetUrl?.startsWith(`/kits/modellib/glb/${slug}/`))
          assert.ok(item.thumbnailUrl?.startsWith(`/kits/modellib/thumbs/${slug}/`))
          assert.equal(item.nodeProps?.originAtBase, true)
        }
      }
    }
  })

  it("validates environment manifest, multi-primitive 山体A & highperf 岩石1 layerTree, origin & inspector parity", () => {
    const schemaSrc = fs.readFileSync(
      path.resolve(editorRoot, "src/components/model/ModelSchemaExtraSections.tsx"),
      "utf8",
    )
    assert.equal(schemaSrc.includes("JSON.stringify"), false)
    assert.equal(schemaSrc.includes("JSON.parse"), false)

    const envManifest = getLoadedModelLibManifest("environment")
    assert.ok(envManifest, "environment manifest.json must be loaded")
    assert.equal(envManifest.items.length, 14)
    assert.deepEqual(getTwin3DTertiaryTags("model", "环境"), ["全部", "地形", "岩石"])

    const terrainSchema = getModelLibConfigSchema("environment-terrain")
    const rockSchema = getModelLibConfigSchema("environment-rock")
    assert.ok(terrainSchema)
    assert.ok(rockSchema)
    assert.deepEqual(collectExtraSchemaSections(terrainSchema), {
      extraSections: [],
      extraVisualEffects: [],
    })
    assert.deepEqual(collectExtraSchemaSections(rockSchema), {
      extraSections: [],
      extraVisualEffects: [],
    })

    const renderInspector = (scene: EditableScene, nodeId: string) => {
      const node = (scene.nodes ?? []).find((n) => n.id === nodeId)
      assert.ok(node)
      return renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(ModelNodeInspector, {
            scene: { schemaVersion: 2, ...scene } as TwinSceneDocument,
            node,
            boards: [],
            onSelectTarget: () => {},
            onUpdateScene: () => {},
          }),
        ),
      )
    }

    // 1. 山体A (`mountain-a`) -> multi-primitive `内联库模型节点` + locked `_primitive0/_primitive1`
    const mountainPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-environment-mountain-a")
    assert.ok(mountainPreset)
    assert.equal(mountainPreset.nodeProps?.vipBadge, true)

    let seq = 0
    const mRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: mountainPreset,
      center: [0, 0, 0],
      size: mountainPreset.defaultSize3D,
      makeId: () => `env-m-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const mNodes = mRes.nextScene.nodes ?? []
    const mInline = mNodes.find((n) => n.name === "山" && resolveModelInspectorRole(n) === "library-inline-mesh")
    assert.ok(mInline)
    assert.equal(mInline.props?.inlineMeshKind, "inline-library-model")

    const prim0 = mNodes.find((n) => n.name === "山_primitive0")
    const prim1 = mNodes.find((n) => n.name === "山_primitive1")
    assert.ok(prim0 && prim1)
    assert.equal(prim0.props?.locked, true)
    assert.equal(prim0.props?.primitiveIndex, 0)
    assert.equal(prim1.props?.locked, true)
    assert.equal(prim1.props?.primitiveIndex, 1)

    const mPieceHtml = renderInspector(mRes.nextScene, mRes.pieceNode.id)
    assert.ok(mPieceHtml.includes("跟随物体"))
    const modelInspectorSrc = fs.readFileSync(
      path.resolve(editorRoot, "src/components/inspector/ModelNodeInspector.tsx"),
      "utf8",
    )
    for (const targetLabel of ["不跟随", "天空", "相机", "模型层", "形状", "标绘层"]) {
      assert.ok(modelInspectorSrc.includes(targetLabel))
    }

    const mInlineHtml = renderInspector(mRes.nextScene, mInline.id)
    assert.ok(mInlineHtml.includes("内联库模型节点"))
    assert.equal(mInlineHtml.includes("使用顶点颜色"), false)

    const prim0Html = renderInspector(mRes.nextScene, prim0.id)
    assert.ok(prim0Html.includes("图元节点"))
    assert.ok(prim0Html.includes("是否显示"))

    // 2. 岩石1 (`rock-1`) -> single-mesh `内联库高性能模型` with `use-vertex-color: true`
    const rockPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-environment-rock-1")
    assert.ok(rockPreset)
    const rRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: rockPreset,
      center: [4, 0, 2],
      size: rockPreset.defaultSize3D,
      makeId: () => `env-r-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const rNodes = rRes.nextScene.nodes ?? []
    const rInline = rNodes.find((n) => n.name === "岩石1" && resolveModelInspectorRole(n) === "library-inline-mesh")
    assert.ok(rInline)
    assert.equal(rInline.props?.inlineMeshKind, "inline-library-highperf")
    assert.equal(rInline.props?.["use-vertex-color"], true)
    const rInlineHtml = renderInspector(rRes.nextScene, rInline.id)
    assert.ok(rInlineHtml.includes("内联库高性能模型"))
    assert.ok(rInlineHtml.includes("使用顶点颜色"))
    // Manager keeps group props (`receive-ao-area`), while piece node does NOT shadow them (`ENV-03`).
    assert.equal(rRes.managerNode.props?.["receive-ao-area"], true)
    assert.equal(rRes.pieceNode.props?.["receive-ao-area"], undefined)
    assert.equal(rRes.pieceNode.props?.["ssr-enabled"], undefined)
    assert.equal(rRes.pieceNode.props?.["ssr-depth"], undefined)
    assert.equal(rRes.pieceNode.props?.["group-enable"], undefined)
    assert.equal(rRes.pieceNode.props?.["independent-origin-enable"], undefined)
    const rMgrHtml = renderInspector(rRes.nextScene, rRes.managerNode.id)
    assert.ok(rMgrHtml.includes("是否接收AO区域"))

    // 3. Schema extra dependency evaluation for upcoming categories
    assert.equal(evaluateSchemaFieldDependency({ key: "gate-open", equals: true }, { "gate-open": true }), true)
    assert.equal(evaluateSchemaFieldDependency({ key: "gate-open", equals: true }, { "gate-open": false }), false)
  })

  it("validates equipment manifest (20 items, 全部-only card, nested hull->center->primitives, wind-turbine centerAction) & code tab distance check", () => {
    const equipManifest = getLoadedModelLibManifest("equipment")
    assert.ok(equipManifest, "equipment manifest.json must be loaded")
    assert.equal(equipManifest.items.length, 20)
    assert.deepEqual(getTwin3DTertiaryTags("model", "设备"), ["全部", "公共设施", "公共设备"])

    // `楼顶信号站` belongs to `全部` only (empty tertiaryTag)
    const rooftopPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-equipment-rooftop-signal-station")
    assert.ok(rooftopPreset)
    assert.equal(rooftopPreset.tertiaryTag, undefined)

    const stdSchema = getModelLibConfigSchema("equipment-standard")
    const wtSchema = getModelLibConfigSchema("equipment-wind-turbine")
    assert.ok(stdSchema && wtSchema)
    assert.deepEqual(collectExtraSchemaSections(stdSchema), {
      extraSections: [],
      extraVisualEffects: [],
    })
    assert.deepEqual(collectExtraSchemaSections(wtSchema), {
      extraSections: [],
      extraVisualEffects: [],
    })

    // Wind turbine (`风力发电机`) spawns locked `centerAction` (`animation`) under `pieceNode` + nested `hull -> center -> center_primitive0/1`
    const wtPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-equipment-wind-turbine")
    assert.ok(wtPreset)
    let seq = 0
    const wtRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: wtPreset,
      center: [3, 0, 4],
      size: wtPreset.defaultSize3D,
      makeId: () => `eq-wt-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const wtNodes = wtRes.nextScene.nodes ?? []

    const centerAction = wtNodes.find(
      (n) => n.name === "centerAction" && n.parentId === wtRes.pieceNode.id,
    )
    assert.ok(centerAction, "wind-turbine must attach centerAction child under pieceNode")
    assert.equal(centerAction.props?.kitPieceType, "animation")
    assert.equal(centerAction.props?.locked, true)
    assert.equal(centerAction.props?.targetMeshNode, "center")
    assert.equal(centerAction.props?.["play-animation"], true)
    assert.equal(centerAction.props?.["animation-loop"], true)
    assert.equal(centerAction.props?.["animation-count-frame"], 432)
    assert.equal(centerAction.props?.["animation-from"], 0)
    assert.equal(centerAction.props?.["animation-to"], 432)

    const inlineGroup = wtNodes.find(
      (n) => n.parentId === wtRes.pieceNode.id && n.props?.kitPieceType === "piece-group",
    )
    assert.ok(inlineGroup)
    assert.equal(
      wtNodes.some((n) => n.parentId === inlineGroup.id && n.name === "centerAction"),
      false,
      "centerAction must not be duplicated inside 内联节点",
    )

    const hull = wtNodes.find((n) => n.name === "hull" && n.parentId === inlineGroup.id)
    const center = wtNodes.find((n) => n.name === "center" && n.parentId === hull?.id)
    const cp0 = wtNodes.find((n) => n.name === "center_primitive0" && n.parentId === center?.id)
    const cp1 = wtNodes.find((n) => n.name === "center_primitive1" && n.parentId === center?.id)
    assert.ok(hull && center && cp0 && cp1)
    assert.equal(hull.props?.kitPieceType, "inline-library-mesh")
    assert.equal(center.props?.kitPieceType, "inline-library-mesh")
    assert.equal(cp0.props?.kitPieceType, "inline-primitive-leaf")
    assert.equal(cp1.props?.kitPieceType, "inline-primitive-leaf")
    assert.equal(cp0.props?.locked, true)

    // `animation-count-frame` supports 432 without clamping to 240
    const animDefs = kitPieceOptionDefinitionsFor("animation")
    const countDef = animDefs.find((d) => d.key === "animation-count-frame")
    assert.ok(countDef && (countDef.max ?? 0) >= 432)
    const centerOpts = twinNodeToSchemaOptions(centerAction)
    assert.equal(centerOpts["animation-count-frame"], 432)
    assert.equal(centerOpts["animation-to"], 432)

    const centerActionHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { schemaVersion: 2, ...wtRes.nextScene } as TwinSceneDocument,
          selectedTarget: { kind: "node", id: centerAction.id },
          selectedLayer: null,
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    assert.ok(centerActionHtml.includes("关联物体"))
    assert.ok(centerActionHtml.includes("风力发电机1"))
    assert.ok(centerActionHtml.includes("基础设置"))
    assert.ok(centerActionHtml.includes("播放动画"))
    assert.equal(centerActionHtml.includes("绑定模型节点ID"), false)
    assert.equal(centerActionHtml.includes("(gltfModel)"), false)
    assert.equal(centerActionHtml.includes("基本属性"), false)
    assert.equal(centerActionHtml.includes("位置与尺寸"), false)
    assert.equal(centerActionHtml.includes("材质与外观"), false)

    // Code tab exposes live `检测物体距离` when `camera-distance-check` is enabled on a library model instance
    const withDistScene: EditableScene = {
      ...wtRes.nextScene,
      nodes: (wtRes.nextScene.nodes ?? []).map((n) =>
        n.id === wtRes.pieceNode.id
          ? applyNodeSchemaOptionPatch(n, "camera-distance-check", true)
          : n,
      ),
    }
    const pieceNodeWithDist = (withDistScene.nodes ?? []).find((n) => n.id === wtRes.pieceNode.id)!
    assert.equal(pieceNodeWithDist.distanceCheck?.enabled, true)

    const codeTabHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardName: "主场景",
          scene: withDistScene,
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: wtRes.pieceLayer,
          resolvedLayers: [wtRes.pieceLayer],
          activeTab: "code",
          onTabChange: () => {},
          boards: [],
          stateMode: "default",
          onStateModeChange: () => {},
          grid: false,
          onGridChange: () => {},
          rulers: false,
          onRulersChange: () => {},
          onSelectBoard: () => {},
          onUpdateSettings: () => {},
          onBackgroundChange: () => {},
          isTwinEditMode: true,
          selectedTwinTarget: { kind: "node", id: pieceNodeWithDist.id },
          onUpdateLayer: () => {},
          onUpdateTwinScene: () => {},
        }),
      ),
    )
    assert.ok(codeTabHtml.includes("检测物体距离"))

    // Updated live equipment captures: `基站` (`信号塔_脏迹处理` single-mesh `内联库高性能模型`, `use-vertex-color: true`)
    // and `楼顶信号站` (`楼顶信号站 -> 楼顶信号站_primitive0..2`, `[1.6, 6.5, 1.6]`)
    const baseStationPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-equipment-base-station")
    assert.ok(baseStationPreset)
    assert.deepEqual(baseStationPreset.defaultSize3D, [1.5, 8.0, 1.5])
    const bsRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: baseStationPreset,
      center: [0, 0, 0],
      size: baseStationPreset.defaultSize3D,
      makeId: () => `eq-bs-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const bsNodes = bsRes.nextScene.nodes ?? []
    const bsInlineGroup = bsNodes.find(
      (n) => n.parentId === bsRes.pieceNode.id && n.props?.kitPieceType === "piece-group",
    )
    assert.ok(bsInlineGroup)
    const bsInline = bsNodes.find(
      (n) => n.parentId === bsInlineGroup.id && n.name === "信号塔_脏迹处理",
    )
    assert.ok(bsInline, "base-station must expose single leaf 信号塔_脏迹处理 directly under 内联节点")
    assert.equal(bsInline.props?.kitPieceType, "inline-library-mesh")
    assert.equal(bsInline.props?.inlineMeshKind, "inline-library-highperf")
    assert.equal(bsInline.props?.["use-vertex-color"], true)
    assert.equal(bsNodes.some((n) => n.name === "基站_primitive0"), false)
    const bsInlineHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { schemaVersion: 2, ...bsRes.nextScene } as TwinSceneDocument,
          selectedTarget: { kind: "node", id: bsInline.id },
          selectedLayer: null,
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    assert.ok(bsInlineHtml.includes("内联库高性能模型"))
    assert.ok(bsInlineHtml.includes("使用顶点颜色"))

    assert.deepEqual(rooftopPreset.defaultSize3D, [1.6, 6.5, 1.6])
    const rtRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: rooftopPreset,
      center: [5, 0, 0],
      size: rooftopPreset.defaultSize3D,
      makeId: () => `eq-rt-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const rtNodes = rtRes.nextScene.nodes ?? []
    const rtRoot = rtNodes.find((n) => n.name === "楼顶信号站" && resolveModelInspectorRole(n) === "library-inline-mesh")
    assert.ok(rtRoot)
    for (let idx = 0; idx < 3; idx += 1) {
      const primLeaf: (typeof rtNodes)[number] | undefined = rtNodes.find(
        (n) => n.parentId === rtRoot.id && n.name === `楼顶信号站_primitive${idx}`,
      )
      assert.ok(primLeaf, `missing 楼顶信号站_primitive${idx}`)
      assert.equal(primLeaf.props?.kitPieceType, "inline-primitive-leaf")
      assert.equal(primLeaf.props?.locked, true)
    }

    // Scene Visual Effects (`scene-visual-effects.json`) controls, PrePass options, and `[r, g, b]` bloom-level-tint
    const sceneDefs = kitPieceOptionDefinitionsFor("scene")
    const prePassPos = sceneDefs.find((d) => d.key === "PrePass-position-type")
    assert.ok(prePassPos?.options && prePassPos.options.length === 2)
    assert.equal(prePassPos.defaultValue, "low")
    assert.deepEqual(sceneDefs.find((d) => d.key === "vignette-weight")?.visibleWhen, {
      key: "vignette",
      equals: true,
    })

    const vec3TintDoc = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "scene-vec3-tint",
          type: "scene",
          name: "Scene",
          options: {
            bloom: true,
            "bloom-level": {
              indexes: ["层1"],
              层1: { "bloom-level-kernel": 0.3, "bloom-level-tint": [0.3465, 0.3465, 0.3465] },
            },
          },
          pieces: [],
        },
      ],
    })
    assert.equal(vec3TintDoc.sceneSettings?.postProcess?.bloom?.kernel, 0.3)
    assert.equal(vec3TintDoc.sceneSettings?.postProcess?.bloom?.tint, "#585858")

    const sceneInspectorHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: vec3TintDoc,
          selectedTarget: { kind: "scene" },
          selectedLayer: null,
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    assert.ok(sceneInspectorHtml.includes("泛光"))
    assert.ok(sceneInspectorHtml.includes("渲染"))

    const sceneDefsByKey = new Map(sceneDefs.map((d) => [d.key, d]))
    const p01Opts = twinSceneToP01Options(vec3TintDoc)
    const bloomLevelDef = sceneDefsByKey.get("bloom-level")!
    const prePassPosDef = sceneDefsByKey.get("PrePass-position-type")!
    const expandedRowHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(
          "div",
          null,
          React.createElement(KitOptionRow, {
            idPrefix: "test-scene",
            def: bloomLevelDef,
            sourceType: "scene",
            rawVal: p01Opts["bloom-level"],
            disabled: false,
            defsByKey: sceneDefsByKey,
            effectiveOptions: p01Opts,
            privateFields: [],
            dataConditions: [],
            onPatch: () => {},
          }),
          React.createElement(KitOptionRow, {
            idPrefix: "test-scene",
            def: prePassPosDef,
            sourceType: "scene",
            rawVal: p01Opts["PrePass-position-type"],
            disabled: false,
            defsByKey: sceneDefsByKey,
            effectiveOptions: p01Opts,
            privateFields: [],
            dataConditions: [],
            onPatch: () => {},
          }),
        ),
      ),
    )
    assert.ok(expandedRowHtml.includes("泛光层"))
    assert.ok(expandedRowHtml.includes("位置精度"))

    // Verify #38 UI fixes: physics defaults (`dynamic=true, disableSync=true`, shape `盒子`)
    // and independentOrigin `[120, 30.28, 0]` fallback (not `worldOrigin.alt=5.1`)
    const physicsEnabledNodes = applyNodePhysicsPatch(
      withDistScene.nodes ?? [],
      pieceNodeWithDist.id,
      { enabled: true },
    )
    const physNode = physicsEnabledNodes.find((n) => n.id === pieceNodeWithDist.id)!
    assert.equal(physNode.physics?.enabled, true)
    assert.equal(physNode.physics?.dynamic, true)
    assert.equal(physNode.physics?.disableSync, true)

    const physReset = resetModelNodeSectionDefaults(physNode, "physics")
    assert.equal(physReset.props?.dynamic, true)
    assert.equal(physReset.props?.["disable-sync"], true)

    const physPieceHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ModelPhysicsSection, {
          node: physNode,
          allNodes: physicsEnabledNodes,
          open: true,
          onOpenChange: () => {},
          onUpdateScene: () => {},
          onPatchNode: () => {},
        }),
      ),
    )
    assert.ok(physPieceHtml.includes("禁用同步"))
    assert.ok(physPieceHtml.includes("物理形状"))

    const alt51MgrScene: EditableScene = {
      ...wtRes.nextScene,
      sceneSettings: {
        ...wtRes.nextScene.sceneSettings,
        worldOrigin: { adaptive: false, lon: 120, lat: 30.28, alt: 5.1 },
      },
      nodes: (wtRes.nextScene.nodes ?? []).map((n) =>
        n.id === wtRes.managerNode.id
          ? {
              ...n,
              independentOrigin: { enabled: true, lon: 120, lat: 30.28, alt: 0 },
              props: { ...n.props, "independent-origin-enable": true },
            }
          : n,
      ),
    }
    const mgrNodeWithOrigin = (alt51MgrScene.nodes ?? []).find((n) => n.id === wtRes.managerNode.id)!
    assert.equal(mgrNodeWithOrigin.independentOrigin?.alt, 0)

    // Verify #47 EQUIP-04: every field default in scene-visual-effects.json matches default 3D空场景
    const fxRefPath = path.resolve(
      editorRoot,
      "../kits/modellib/reference/config/scene-visual-effects.json",
    )
    const fxRef = JSON.parse(fs.readFileSync(fxRefPath, "utf8")) as {
      sections?: Array<{ fields?: Array<{ key: string; default?: unknown }> }>
      visualEffects?: Array<{ fields?: Array<{ key: string; default?: unknown }> }>
    }
    const blankOpts = twinSceneToP01Options(
      createDefaultTwinScene("3d-whaletwin") as unknown as TwinSceneDocument,
    )
    for (const sec of [...(fxRef.sections ?? []), ...(fxRef.visualEffects ?? [])]) {
      for (const field of sec.fields ?? []) {
        if (field.default === undefined) continue
        assert.deepEqual(
          blankOpts[field.key],
          field.default,
          `scene-visual-effects.json default mismatch for ${field.key}`,
        )
        const def = sceneDefsByKey.get(field.key)
        assert.ok(def, `scene kitPieceOptionDefinitions missing ${field.key}`)
        assert.deepEqual(
          def.defaultValue,
          field.default,
          `scene optionSchema default mismatch for ${field.key}`,
        )
      }
    }
  })

  it("integrates traffic manifest, deduplicated traffic-lamp emissive controls, and people-animals Action/articulated subtrees", () => {
    const trafficManifest = getLoadedModelLibManifest("traffic")
    if (!trafficManifest) throw new Error("traffic manifest should be loaded")
    assert.equal(trafficManifest.items.length, 30)
    assert.deepEqual(buildModelLibTertiaryTags(trafficManifest), [
      "全部",
      "路灯",
      "道路",
      "基础设施",
      "构筑物",
      "道路设施",
    ])
    const trafficById = new Map(trafficManifest.items.map((entry) => [entry.id, entry]))
    for (const onlyAllId of ["bus-stop", "road-planter"]) {
      const entry = trafficById.get(onlyAllId)
      assert.ok(entry, `traffic manifest missing ${onlyAllId}`)
      assert.equal(entry.tertiaryTag, "")
    }

    const lampPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-traffic-streetlight-standard")
    if (!lampPreset) throw new Error("3d-modellib-traffic-streetlight-standard preset should exist")
    let seq = 0
    const lampRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: lampPreset,
      center: [0, 0, 0],
      size: lampPreset.defaultSize3D,
      makeId: () => `tr-lamp-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const lampNodes = lampRes.nextScene.nodes ?? []
    const lampSpotChild = lampNodes.find(
      (n) => n.parentId === lampRes.pieceNode.id && n.kind === "spotLight" && n.name === "路灯体积光",
    )
    assert.ok(lampSpotChild, "常规路灯1 must attach real 路灯体积光 (spotLight) child")
    assert.equal(lampSpotChild.props?.kitPieceType, "volumetric-spot-light")
    assert.equal(lampSpotChild.nightOnly, true)
    assert.equal(lampSpotChild.props?.intensity, 0.8)
    assert.equal(lampSpotChild.props?.tyndallIntensity, 0)
    assert.equal(lampSpotChild.props?.color, "#FFB169")
    assert.equal(lampSpotChild.props?.rangeM, 15)
    assert.equal(lampSpotChild.props?.lightRadius, 1)
    assert.equal(lampSpotChild.props?.coneRadius, 40)

    const lampInlineGroup = lampNodes.find(
      (n) => n.parentId === lampRes.pieceNode.id && n.props?.kitPieceType === "piece-group",
    )
    assert.ok(lampInlineGroup)
    assert.equal(
      lampNodes.some((n) => n.parentId === lampInlineGroup.id && n.name === "路灯体积光"),
      false,
      "路灯体积光 spotLight must not be duplicated inside 内联节点",
    )
    const lampPoleMesh = lampNodes.find(
      (n) => n.parentId === lampInlineGroup.id && n.name === "路灯-1",
    )
    const lampBulbMesh = lampNodes.find(
      (n) => n.parentId === lampInlineGroup.id && n.name === "路灯-光源",
    )
    assert.ok(lampPoleMesh && lampBulbMesh)
    assert.equal(lampPoleMesh.props?.inlineMeshKind, "inline-library-highperf")
    assert.equal(lampBulbMesh.props?.inlineMeshKind, "inline-library-highperf")
    assert.equal(lampBulbMesh.props?.["use-vertex-color"], true)
    assert.ok(!lampNodes.some((n) => n.props?.kitPieceType === "inline-library-mesh" && n.name.includes("[1]")))
    assert.equal(lampRes.managerNode.props?.["lamp-emissive-enabled"], undefined)
    assert.equal(lampRes.pieceNode.props?.["lamp-emissive-enabled"], undefined)
    assert.equal(lampRes.pieceNode.props?.["lamp-emissive-color"], undefined)
    assert.equal(lampRes.pieceNode.props?.["lamp-emissive-intensity"], undefined)

    const lampSpotHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { schemaVersion: 2, ...lampRes.nextScene } as TwinSceneDocument,
          selectedTarget: { kind: "node", id: lampSpotChild.id },
          selectedLayer: null,
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    for (const label of ["聚光灯", "是否生效", "仅在夜晚显示", "跟随路径旋转", "光线强度", "丁达尔效应", "发光光色", "光程", "光源半径", "照射区半径"]) {
      assert.ok(lampSpotHtml.includes(label), `spotLight inspector missing ${label}`)
    }

    const lampMgrHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ModelNodeInspector, {
          scene: { schemaVersion: 2, ...lampRes.nextScene } as TwinSceneDocument,
          node: lampRes.managerNode,
          boards: [],
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    assert.ok(!lampMgrHtml.includes("开启灯头自发光"))
    assert.ok(!lampMgrHtml.includes("模型视觉效果"))

    // 公园路灯 (`park-lamp`): `体积光1` child + `公园路灯 -> [公园路灯_primitive0..3, 路灯光源]`
    const parkLampPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-traffic-park-lamp")
    assert.ok(parkLampPreset)
    const parkRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: parkLampPreset,
      center: [3, 0, 0],
      size: parkLampPreset.defaultSize3D,
      makeId: () => `tr-park-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const parkNodes = parkRes.nextScene.nodes ?? []
    assert.ok(
      parkNodes.some((n) => n.parentId === parkRes.pieceNode.id && n.kind === "spotLight" && n.name === "体积光1"),
      "公园路灯 must attach 体积光1 spotLight child",
    )
    const parkBulb = parkNodes.find((n) => n.name === "路灯光源")
    assert.ok(parkBulb)
    assert.equal(parkBulb.props?.kitPieceType, "inline-library-mesh")
    assert.equal(parkBulb.props?.inlineMeshKind, "inline-library-highperf")
    assert.equal(parkBulb.props?.["use-vertex-color"], true)
    assert.ok(parkNodes.some((n) => n.name === "公园路灯_primitive3" && n.props?.locked === true))

    // Live-sampled traffic-standard deltas (`trash-bin`, `highway-guardrail`, `pole-camera`, `pillar-display`, `bus-stop`, `road-planter`)
    const checkTrafficTree = (presetId: string, leafCheck: (nodes: TwinSceneNode[]) => void) => {
      const p = TWIN_3D_PRESETS.find((item) => item.id === presetId)
      assert.ok(p, `missing traffic preset ${presetId}`)
      const res = createLibraryModelFromPreset({
        scene: makeBlankScene(),
        preset: p,
        center: [0, 0, 0],
        size: p.defaultSize3D,
        makeId: () => `tr-std-${++seq}`,
        attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
      })
      leafCheck(res.nextScene.nodes ?? [])
    }
    checkTrafficTree("3d-modellib-traffic-trash-bin", (nodes) => {
      assert.ok(nodes.some((n) => n.name === "垃圾桶_primitive2" && n.props?.locked === true))
    })
    checkTrafficTree("3d-modellib-traffic-highway-guardrail", (nodes) => {
      const leaf = nodes.find((n) => n.name === "公路护栏" && n.props?.kitPieceType === "inline-library-mesh")
      assert.ok(leaf)
      assert.equal(leaf.props?.inlineMeshKind, "inline-library-highperf")
      assert.equal(leaf.props?.["use-vertex-color"], true)
    })
    checkTrafficTree("3d-modellib-traffic-pole-camera", (nodes) => {
      assert.ok(nodes.some((n) => n.name === "摄像头_primitive3" && n.props?.locked === true))
    })
    checkTrafficTree("3d-modellib-traffic-pillar-display", (nodes) => {
      assert.ok(nodes.some((n) => n.name === "状体显示器" && n.props?.inlineMeshKind === "inline-library-model"))
      assert.ok(nodes.some((n) => n.name === "状体显示器_primitive1" && n.props?.locked === true))
    })
    checkTrafficTree("3d-modellib-traffic-bus-stop", (nodes) => {
      assert.ok(nodes.some((n) => n.name === "站台_primitive10" && n.props?.locked === true))
    })
    checkTrafficTree("3d-modellib-traffic-road-planter", (nodes) => {
      const leaf = nodes.find((n) => n.name === "绿化带花池" && n.props?.kitPieceType === "inline-library-mesh")
      assert.ok(leaf)
      assert.equal(leaf.props?.inlineMeshKind, "inline-library-highperf")
    })

    const peopleManifest = getLoadedModelLibManifest("people-animals")
    if (!peopleManifest) throw new Error("people-animals manifest should be loaded")
    assert.equal(peopleManifest.items.length, 15)
    assert.deepEqual(buildModelLibTertiaryTags(peopleManifest), [
      "全部",
      "人物",
      "鸟类",
      "鱼类",
      "家畜",
    ])
    const peopleById = new Map(peopleManifest.items.map((entry) => [entry.id, entry]))
    for (const onlyAllId of ["cleanroom-suit", "capybara"]) {
      const entry = peopleById.get(onlyAllId)
      assert.ok(entry, `people-animals manifest missing ${onlyAllId}`)
      assert.equal(entry.tertiaryTag, "")
    }

    const opPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-people-animals-operator")
    if (!opPreset) throw new Error("3d-modellib-people-animals-operator preset should exist")
    const opRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: opPreset,
      center: [0, 0, 0],
      size: opPreset.defaultSize3D,
      makeId: () => `pa-op-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const opNodes = opRes.nextScene.nodes ?? []
    const opAnimChildren = opNodes.filter(
      (n) => n.parentId === opRes.pieceNode.id && n.props?.kitPieceType === "animation",
    )
    assert.deepEqual(
      opAnimChildren.map((n) => n.name),
      ["idle", "walk", "run", "down", "inspect"],
    )
    for (const animNode of opAnimChildren) {
      assert.equal(animNode.props?.["play-animation"], true)
      assert.equal(animNode.props?.["animation-count-frame"], 198)
      assert.equal(animNode.props?.["animation-to"], 198)
      assert.equal(animNode.props?.locked, true)
      assert.equal(animNode.props?.totalFramesLocked, true)
    }
    const actionChild = opAnimChildren[0]!
    const opInlineGroup = opNodes.find(
      (n) => n.parentId === opRes.pieceNode.id && n.name === "内联节点",
    )
    assert.ok(opInlineGroup)
    const opWrapperGroup = opNodes.find(
      (n) => n.parentId === opInlineGroup.id && n.name === "工人_Body",
    )
    assert.ok(opWrapperGroup, "operator must preserve 工人_Body wrapper group under 内联节点")
    assert.equal(opWrapperGroup.props?.kitPieceType, "inline-library-mesh")
    assert.equal(opWrapperGroup.props?.inlineMeshKind, "inline-library-model")
    const opLeafParts = opNodes.filter((n) => n.parentId === opWrapperGroup.id)
    for (const leaf of opLeafParts) {
      assert.equal(leaf.props?.kitPieceType, "inline-library-mesh")
      assert.equal(leaf.props?.inlineMeshKind, "inline-library-model")
    }
    const opInlineNames = opNodes
      .filter((n) => n.props?.kitPieceType === "inline-library-mesh")
      .map((n) => n.name)
    assert.ok(opInlineNames.includes("操作员_head"))
    assert.ok(opInlineNames.includes("操作员_arm_l"))
    assert.ok(!opInlineNames.some((name) => name.includes("[1]")))

    // Suit man: idle:true, walk:false, run:false; 男人 wrapper
    const suitPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-people-animals-suit-man")
    assert.ok(suitPreset)
    const suitRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: suitPreset,
      center: [2, 0, 0],
      size: suitPreset.defaultSize3D,
      makeId: () => `pa-suit-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const suitAnims = (suitRes.nextScene.nodes ?? []).filter(
      (n) => n.parentId === suitRes.pieceNode.id && n.props?.kitPieceType === "animation",
    )
    assert.deepEqual(
      suitAnims.map((n) => [n.name, n.props?.["play-animation"]]),
      [["idle", true], ["walk", false], ["run", false]],
    )
    assert.ok(suitRes.nextScene.nodes?.some((n) => n.name === "男人" && n.props?.kitPieceType === "inline-library-mesh"))

    // Eagle: Action 1125 frames; Capybara: down 297.5 frames; Goldfish: 0 动画 nodes
    const eaglePreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-people-animals-eagle")
    assert.ok(eaglePreset)
    const eagleRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: eaglePreset,
      center: [4, 0, 0],
      size: eaglePreset.defaultSize3D,
      makeId: () => `pa-eagle-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const eagleAnim = (eagleRes.nextScene.nodes ?? []).find(
      (n) => n.parentId === eagleRes.pieceNode.id && n.props?.kitPieceType === "animation",
    )
    assert.ok(eagleAnim)
    assert.equal(eagleAnim.name, "Action")
    assert.equal(eagleAnim.props?.["animation-count-frame"], 1125)

    const capyPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-people-animals-capybara")
    assert.ok(capyPreset)
    const capyRes = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: capyPreset,
      center: [6, 0, 0],
      size: capyPreset.defaultSize3D,
      makeId: () => `pa-capy-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const capyAnim = (capyRes.nextScene.nodes ?? []).find(
      (n) => n.parentId === capyRes.pieceNode.id && n.props?.kitPieceType === "animation",
    )
    assert.ok(capyAnim)
    assert.equal(capyAnim.name, "down")
    assert.equal(capyAnim.props?.["animation-count-frame"], 297.5)

    for (const staticSlug of ["goldfish", "koi", "dolphin", "cattle", "chick", "hen", "duck"]) {
      const staticPreset = TWIN_3D_PRESETS.find((p) => p.id === `3d-modellib-people-animals-${staticSlug}`)
      assert.ok(staticPreset, `missing static preset ${staticSlug}`)
      const staticRes = createLibraryModelFromPreset({
        scene: makeBlankScene(),
        preset: staticPreset,
        center: [8, 0, 0],
        size: staticPreset.defaultSize3D,
        makeId: () => `pa-static-${staticSlug}-${++seq}`,
        attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
      })
      const staticAnims = (staticRes.nextScene.nodes ?? []).filter(
        (n) => n.parentId === staticRes.pieceNode.id && n.props?.kitPieceType === "animation",
      )
      assert.equal(staticAnims.length, 0, `static species ${staticSlug} must have 0 动画 nodes`)
    }

    const actionHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { schemaVersion: 2, ...opRes.nextScene } as TwinSceneDocument,
          selectedTarget: { kind: "node", id: actionChild.id },
          selectedLayer: null,
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    assert.ok(actionHtml.includes("关联物体"))
    assert.ok(actionHtml.includes("操作员1"))
    assert.ok(!actionHtml.includes("绑定模型节点ID"))

    // Verify final live VIP crown parity: ONLY `streetlight-standard`, `operator`, `eagle` are free;
    // `chick`, `electrical-box`, `wind-turbine`, `sedimentation-tank` and all other cards are crowned.
    for (const crownedId of [
      "3d-modellib-people-animals-chick",
      "3d-modellib-equipment-electrical-box",
      "3d-modellib-equipment-wind-turbine",
      "3d-modellib-equipment-sedimentation-tank",
    ]) {
      const p = TWIN_3D_PRESETS.find((item) => item.id === crownedId)
      assert.ok(p, `missing preset ${crownedId}`)
      assert.equal(p.nodeProps?.vipBadge, true, `expected crown on ${crownedId}`)
    }
    const fourSlugSet = new Set(["equipment", "traffic", "people-animals", "environment"])
    const freeModelLibIds = TWIN_3D_PRESETS.filter(
      (p) =>
        p.id.startsWith("3d-modellib-") &&
        fourSlugSet.has(String(p.nodeProps?.modellibSlug ?? "")) &&
        p.nodeProps?.vipBadge === undefined,
    )
      .map((p) => p.id)
      .sort()
    assert.deepEqual(freeModelLibIds, [
      "3d-modellib-people-animals-eagle",
      "3d-modellib-people-animals-operator",
      "3d-modellib-traffic-streetlight-standard",
    ])

    // Verify EQUIP-04 wire f32 precision cleaning (`0.12`, `0.3`, `0.03` & all scene-visual-effects defaults preserved cleanly across DTCD roundtrip)
    const blankScene3d = createDefaultTwinScene("3d-whaletwin")
    const { snapshot: blankSnap } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: { id: "b-blank-f32", name: "3D空场景", scene: blankScene3d },
    })
    const decodedBlank = decodeCanvasDocumentToBoard(blankSnap)
    assert.ok(decodedBlank)
    const roundtrippedOpts = twinSceneToP01Options(decodedBlank.scene as unknown as TwinSceneDocument)
    assert.equal(roundtrippedOpts["dithering-intensity"], 0.12)
    assert.equal(roundtrippedOpts["bloom-level-kernel"], 0.3)
    assert.equal(roundtrippedOpts["SSR-blur-strength"], 0.03)
    const fxJsonPath = path.resolve(
      editorRoot,
      "../kits/modellib/reference/config/scene-visual-effects.json",
    )
    const fxJson = JSON.parse(fs.readFileSync(fxJsonPath, "utf8")) as {
      sections?: Array<{ fields?: Array<{ key: string; default?: unknown }> }>
      visualEffects?: Array<{ fields?: Array<{ key: string; default?: unknown }> }>
    }
    for (const sec of [...(fxJson.sections ?? []), ...(fxJson.visualEffects ?? [])]) {
      for (const field of sec.fields ?? []) {
        if (field.default === undefined) continue
        assert.deepEqual(
          roundtrippedOpts[field.key],
          field.default,
          `DTCD roundtrip mismatch for ${field.key}`,
        )
      }
    }
  })

  it("never falls back to primitive boxes/cylinders for the 4 manifest-backed modellib categories", () => {
    const targetCategories = new Set(Object.values(MODEL_LIB_CATEGORY_BY_SLUG))
    const targetPresets = TWIN_3D_PRESETS.filter((p) => targetCategories.has(p.subCategory ?? ""))
    assert.ok(targetPresets.length >= 79, `expected all 4 modellib categories loaded, got ${targetPresets.length}`)
    for (const preset of targetPresets) {
      assert.equal(
        preset.nodeKind,
        "gltfModel",
        `preset ${preset.id} (${preset.name}) fell back to ${preset.nodeKind}`,
      )
      const url = typeof preset.nodeProps?.modelUrl === "string" ? preset.nodeProps.modelUrl : ""
      assert.ok(
        url.startsWith("/kits/modellib/glb/") && url.endsWith(".glb"),
        `preset ${preset.id} missing /kits/modellib/glb/*.glb modelUrl: ${url}`,
      )
    }
    for (const requiredName of ["岩石1", "售货机（通用型）", "常规路灯", "操作员"]) {
      const hit = targetPresets.find((p) => p.name === requiredName)
      assert.ok(hit, `missing required gltfModel preset for ${requiredName}`)
      assert.equal(hit.nodeKind, "gltfModel")
    }
  })

  it("supports traffic rail-track (铁轨) 圈地 -> 围墙 Option A spline authoring, inspector UI, and DTCD roundtrip", () => {
    const railPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-traffic-rail-track")
    assert.ok(railPreset, "missing 3d-modellib-traffic-rail-track preset")
    assert.equal(isRailEnclosureCatalogPreset(railPreset), true)
    assert.equal(
      isLibraryModelCatalogPreset(railPreset),
      false,
      "rail-track must bypass standard model-manager-v2 placement",
    )

    let seq = 0
    const created = createRailEnclosureFromPreset({
      scene: makeBlankScene(),
      preset: railPreset,
      size: railPreset.defaultSize3D,
      makeId: () => `rail-${++seq}`,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    assert.equal(created.enclosureNode.name, "铁轨")
    assert.equal(created.enclosureNode.props?.kitPieceType, "enclosure")
    assert.equal(resolveModelInspectorRole(created.enclosureNode), "enclosure")
    assert.equal(created.wallNode.name, "围墙")
    assert.equal(created.wallNode.parentId, created.enclosureNode.id)
    assert.equal(created.wallNode.props?.kitPieceType, "enclosure-wall")
    assert.equal(resolveModelInspectorRole(created.wallNode), "enclosure-wall")
    assert.deepEqual(created.wallNode.props?.["wall-size"], [4.59, 0.693])

    // Add spline vertices & offset on `铁轨` and sync onto child `围墙`
    const withPoints = {
      ...created.nextScene,
      nodes: (created.nextScene.nodes ?? []).map((n) =>
        n.id === created.enclosureNode.id
          ? {
              ...n,
              props: {
                ...n.props,
                points: [[0, 0, 0], [0, 0, 12], [10, 0, 12]],
                offset: [1, 0, 2],
                pathOffset: [1, 0, 2],
                closed: true,
              },
            }
          : n,
      ),
    }
    const synced = syncModelPathChildren(
      withPoints,
      created.enclosureNode.id,
      () => `sync-${++seq}`,
    )
    const syncedEnc = synced.nodes?.find((n) => n.id === created.enclosureNode.id)
    const syncedWall = synced.nodes?.find((n) => n.id === created.wallNode.id)
    assert.ok(syncedEnc && syncedWall)
    assert.deepEqual(syncedWall.props?.points, [[0, 0, 0], [0, 0, 12], [10, 0, 12]])
    assert.deepEqual(syncedWall.props?.offset, [1, 0, 2])
    assert.equal(syncedWall.props?.closed, true)

    // Inspector UI checks (`圈地` exposes 选择设置 / 偏移 / 编辑; `围墙` exposes 尺寸 4.59 / 0.693 米)
    const encHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ModelNodeInspector, {
          scene: { schemaVersion: 2, ...synced } as TwinSceneDocument,
          node: syncedEnc,
          boards: [],
          onSelectTarget: () => {},
          onUpdateScene: () => {},
          onEditEnclosure: () => {},
        }),
      ),
    )
    for (const label of ["圈地", "选择设置", "偏移", "编辑"]) {
      assert.ok(encHtml.includes(label), `enclosure inspector missing ${label}`)
    }

    const wallHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ModelNodeInspector, {
          scene: { schemaVersion: 2, ...synced } as TwinSceneDocument,
          node: syncedWall,
          boards: [],
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    for (const label of ["围墙", "尺寸", "4.59", "0.693", "米"]) {
      assert.ok(wallHtml.includes(label), `enclosure-wall inspector missing ${label}`)
    }

    // DTCD serialize + decode roundtrip preserves GLB binary URL, flat FloatList waypoints, and wall-size
    const encoded = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "rail-board",
        name: "铁轨测试",
        scene: synced,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    assert.equal(
      encoded.binaryAssetUrls.get("/kits/modellib/glb/traffic/rail-track.glb"),
      "/kits/modellib/glb/traffic/rail-track.glb",
    )
    const decoded = decodeCanvasDocumentToBoard(encoded.snapshot)
    assert.ok(decoded)
    const decodedEnc = decoded.scene.nodes?.find((n) => n.id === created.enclosureNode.id)
    const decodedWall = decoded.scene.nodes?.find((n) => n.id === created.wallNode.id)
    assert.ok(decodedEnc && decodedWall)
    assert.deepEqual(decodedEnc && readModelPathConfig(decodedEnc).waypoints, [
      [0, 0, 0],
      [0, 0, 12],
      [10, 0, 12],
    ])
    assert.deepEqual(decodedWall.props?.["wall-size"], [4.59, 0.693])
  })

  it("renders the Option G obsidian-float-cube SVG cursor for model library placement and yields to Space/panning/Escape", () => {
    assert.ok(MODEL_PLACEMENT_CURSOR_STYLE.startsWith('url("data:image/svg+xml,'))
    assert.ok(MODEL_PLACEMENT_CURSOR_STYLE.endsWith('") 16 27, crosshair'))
    const decodedSvg = decodeURIComponent(MODEL_PLACEMENT_CURSOR_STYLE)
    assert.ok(decodedSvg.includes("width='32' height='32' viewBox='0 0 32 32'"))
    assert.ok(decodedSvg.includes("linearGradient id='t'"))
    assert.ok(decodedSvg.includes("linearGradient id='l'"))
    assert.ok(decodedSvg.includes("linearGradient id='r'"))
    assert.ok(decodedSvg.includes("radialGradient id='sh'"))
    assert.ok(decodedSvg.includes("linearGradient id='rim'"))
    assert.ok(decodedSvg.includes("#71717a"))
    assert.ok(decodedSvg.includes("ellipse cx='16' cy='27'"))
    assert.ok(decodedSvg.includes("M16 4.5L25.5 9.8L16 15.1L6.5 9.8Z"))
    assert.ok(decodedSvg.includes("M6.5 9.8L16 15.1V24.6L6.5 19.3Z"))
    assert.ok(decodedSvg.includes("M16 15.1L25.5 9.8V19.3L16 24.6Z"))
    assert.ok(decodedSvg.includes("M16 4.5L25.5 9.8V19.3L16 24.6L6.5 19.3V9.8Z"))
    assert.ok(decodedSvg.includes("M7.2 10.2L16 15.1L24.8 10.2M16 15.1V24.1"))

    const base = {
      board: false,
      isTwinEditMode: true,
      previewActive: false,
      panning: false,
      spacePressed: false,
      hoveringWhaleDragBar: false,
      spatialMeasureMode: "none" as const,
      activeBrushMode: null,
      terrainPickingActive: false,
      modelGroundPickActive: true,
      activeMaterialPaint: null,
      plottingAuthoring: null,
      surfaceAuthoring: null,
      pathAuthoring: null,
      particleAuthoring: null,
    }

    const active = resolveViewportStageCursor(base)
    assert.equal(active.modelPlacementCursor, "obsidian-float-cube")
    assert.equal(active.cursorStyle, MODEL_PLACEMENT_CURSOR_STYLE)

    const spaceHeld = resolveViewportStageCursor({ ...base, spacePressed: true })
    assert.equal(spaceHeld.cursorClass, "cursor-grab")
    assert.equal(spaceHeld.cursorStyle, undefined)
    assert.equal(spaceHeld.modelPlacementCursor, undefined)

    const midPan = resolveViewportStageCursor({ ...base, panning: true })
    assert.equal(midPan.cursorClass, "cursor-grabbing")
    assert.equal(midPan.cursorStyle, undefined)
    assert.equal(midPan.modelPlacementCursor, undefined)

    const plottingWins = resolveViewportStageCursor({
      ...base,
      plottingAuthoring: {
        targetNodeId: "plot-1",
        pieceType: "fence-manager",
        placementKind: "path",
        completionMode: "double-click",
        minPoints: 2,
        maxPoints: 16,
        draftPoints: [],
        continuousPointMode: false,
      },
    })
    assert.equal(plottingWins.plottingCursorKind, "path")
    assert.equal(plottingWins.modelPlacementCursor, undefined)
    assert.notEqual(plottingWins.cursorStyle, MODEL_PLACEMENT_CURSOR_STYLE)

    const brushWins = resolveViewportStageCursor({
      ...base,
      activeBrushMode: "vegetationBrush",
    })
    assert.equal(brushWins.cursorClass, "cursor-crosshair")
    assert.equal(brushWins.cursorStyle, undefined)
    assert.equal(brushWins.modelPlacementCursor, undefined)

    const terrainWins = resolveViewportStageCursor({
      ...base,
      terrainPickingActive: true,
    })
    assert.equal(terrainWins.cursorClass, "cursor-crosshair")
    assert.equal(terrainWins.cursorStyle, undefined)

    const measureWins = resolveViewportStageCursor({
      ...base,
      spatialMeasureMode: "distance",
    })
    assert.equal(measureWins.cursorClass, "cursor-crosshair")
    assert.equal(measureWins.cursorStyle, undefined)

    const cancelled = resolveViewportStageCursor({
      ...base,
      modelGroundPickActive: false,
    })
    assert.equal(cancelled.cursorClass, "cursor-default")
    assert.equal(cancelled.cursorStyle, undefined)
    assert.equal(cancelled.modelPlacementCursor, undefined)

    const noop = () => {}
    const activeHtml = renderToStaticMarkup(
      React.createElement(EditorViewport, {
        boardId: "board-1::whaletwin-1",
        boardName: "鲸孪生",
        scene: { ...createDefaultTwinScene(), view: "scene", cuboids: [] },
        settings: DEFAULT_BOARD_SETTINGS,
        zoom: "fit",
        grid: true,
        rulers: true,
        disabled: false,
        onZoomChange: noop,
        onFitPercentChange: noop,
        isTwinEditMode: true,
        modelGroundPickActive: true,
        onSelect: noop,
        onMoveLayer: noop,
        onResizeLayer: noop,
      }),
    )
    assert.ok(activeHtml.includes('data-model-placement-cursor="obsidian-float-cube"'))
    assert.ok(activeHtml.includes("[cursor:inherit]"))
    assert.ok(activeHtml.includes("16 27, crosshair"))

    const idleHtml = renderToStaticMarkup(
      React.createElement(EditorViewport, {
        boardId: "board-1::whaletwin-1",
        boardName: "鲸孪生",
        scene: { ...createDefaultTwinScene(), view: "scene", cuboids: [] },
        settings: DEFAULT_BOARD_SETTINGS,
        zoom: "fit",
        grid: true,
        rulers: true,
        disabled: false,
        onZoomChange: noop,
        onFitPercentChange: noop,
        isTwinEditMode: true,
        modelGroundPickActive: false,
        onSelect: noop,
        onMoveLayer: noop,
        onResizeLayer: noop,
      }),
    )
    assert.equal(idleHtml.includes("data-model-placement-cursor"), false)
    assert.ok(idleHtml.includes("cursor-default"))

    const sceneEditorSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(sceneEditorSrc.includes("return cancelModelPlacement()"))
    assert.ok(sceneEditorSrc.includes("onCancelModelGroundPick={"))
    assert.ok(
      sceneEditorSrc.includes("已添加库模型「${preset.name}」，点击场景可继续放置实例"),
    )
  })

  it("integrates all 92 ShanHaiBi 1:1 models + 55 split tanks (147 total) into 模型套件 -> 工业套件 with real GLBs, embedded animations, WebPs & 1:1 config parity", () => {
    const manifest = getLoadedModelLibManifest("industrial-kit")
    assert.ok(manifest, "industrial-kit manifest.json must be loaded")
    assert.equal(manifest.category, "工业套件")
    assert.equal(manifest.subGroup, "模型套件")
    assert.equal(manifest.items.length, 147)
    assert.equal(manifest.items[0]?.name, "六轴机械臂")
    assert.equal(manifest.items[45]?.name, "采油机")
    assert.equal(manifest.items[91]?.name, "水轮机")
    assert.equal(manifest.items[92]?.id, "p1-tank-01")
    assert.equal(manifest.items[146]?.id, "p3-tank-10")

    const seenIds = new Set<string>()
    const seenNames = new Set<string>()
    const modellibDir = path.resolve(editorRoot, "../kits/modellib")

    for (const item of manifest.items) {
      assert.equal(seenIds.has(item.id), false, `duplicate industrial-kit id ${item.id}`)
      seenIds.add(item.id)
      assert.equal(seenNames.has(item.name), false, `duplicate industrial-kit name ${item.name}`)
      seenNames.add(item.name)

      const glbPath = path.join(modellibDir, "glb/industrial-kit", `${item.id}.glb`)
      const thumbPath = path.join(modellibDir, "thumbs/industrial-kit", `${item.id}.webp`)
      assert.ok(fs.existsSync(glbPath), `missing GLB file ${glbPath}`)
      assert.ok(fs.existsSync(thumbPath), `missing WebP thumb ${thumbPath}`)

      const glbBuf = fs.readFileSync(glbPath)
      assert.equal(glbBuf.subarray(0, 4).toString("ascii"), "glTF")
      assert.ok(glbBuf.byteLength <= 30 * 1024 * 1024, `${item.id}.glb exceeds 30 MiB`)
      const jsonLen = glbBuf.readUInt32LE(12)
      const gltfJson = JSON.parse(glbBuf.subarray(20, 20 + jsonLen).toString("utf8")) as {
        nodes?: Array<{ name?: string; mesh?: number }>
        meshes?: Array<{ primitives?: unknown[] }>
        animations?: Array<{ name?: string; channels?: unknown[] }>
      }
      const glbNodeNames = new Set(
        (gltfJson.nodes ?? []).filter((n) => typeof n.mesh === "number" && n.name).map((n) => n.name!),
      )
      const glbPrimitiveLeafNames = new Set<string>()
      for (const n of gltfJson.nodes ?? []) {
        if (typeof n.mesh !== "number" || !n.name) continue
        const primCount = gltfJson.meshes?.[n.mesh]?.primitives?.length ?? 0
        for (let pIdx = 0; pIdx < primCount; pIdx += 1) {
          glbPrimitiveLeafNames.add(`${n.name}_primitive${pIdx}`)
        }
      }
      const animByName = new Map(
        (gltfJson.animations ?? []).filter((a) => a.name).map((a) => [a.name!, a]),
      )

      const collectLeaves = (
        nodes: typeof item.layerTree,
      ): Array<{ name: string; type?: string }> => {
        const out: Array<{ name: string; type?: string }> = []
        for (const n of nodes) {
          if (n.children && n.children.length > 0) {
            out.push(...collectLeaves(n.children))
          } else {
            out.push({ name: n.name, type: n.type })
          }
        }
        return out
      }
      for (const leaf of collectLeaves(item.layerTree)) {
        if (leaf.type === "动画") {
          const clip = animByName.get(leaf.name)
          assert.ok(
            clip && (clip.channels?.length ?? 0) > 0,
            `${item.id}.glb missing animated clip "${leaf.name}" with channels`,
          )
        } else {
          assert.ok(
            glbNodeNames.has(leaf.name) || glbPrimitiveLeafNames.has(leaf.name),
            `${item.id} GLB missing leaf node "${leaf.name}"`,
          )
        }
      }

      if (item.configSchema === "industrial-kit-animated") {
        assert.ok(
          (gltfJson.animations?.length ?? 0) >= 1,
          `${item.id}.glb must embed >= 1 glTF animation`,
        )
      }

      // Every industrial-kit model (all 92 Sculta + 55 tanks) must declare lossless PBR materials
      assert.ok(
        (item.materials?.length ?? 0) >= 1,
        `${item.id} manifest item must declare >= 1 PBR material`,
      )
      const leafMeshNames = new Set(
        collectLeaves(item.layerTree)
          .filter((l) => l.type !== "动画")
          .map((l) => l.name),
      )
      const coveredLeaves = new Set<string>()
      for (const matSpec of item.materials ?? []) {
        for (const mn of matSpec.meshNames ?? []) {
          assert.ok(
            leafMeshNames.has(mn),
            `${item.id} material "${matSpec.name}" references unknown leaf "${mn}"`,
          )
          coveredLeaves.add(mn)
        }
      }
      assert.equal(
        coveredLeaves.size,
        leafMeshNames.size,
        `${item.id} must map every leaf mesh (${leafMeshNames.size}) to a PBR material (got ${coveredLeaves.size})`,
      )

      const webpBuf = fs.readFileSync(thumbPath)
      assert.equal(webpBuf.subarray(0, 4).toString("ascii"), "RIFF")
      assert.equal(webpBuf.subarray(8, 12).toString("ascii"), "WEBP")
    }

    // Catalog & tag filtering under `模型 -> 模型套件 -> 工业套件` (strictly zero box placeholders)
    const allKitPresets = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "model",
      subCategory: "工业套件",
      normalizedQuery: "",
    }) as Twin3DPreset[]
    assert.equal(allKitPresets.length, 147, `expected 147 real GLB items, got ${allKitPresets.length}`)
    assert.equal(allKitPresets.filter((p) => p.nodeProps?.modellibSlug === "industrial-kit").length, 147)

    const all11Tags = [
      "机械臂",
      "AGV",
      "物流生产",
      "仓储",
      "货物",
      "生产设备",
      "化工",
      "环境治理",
      "锻造熔炼",
      "储能电力",
      "污水处理",
    ]
    for (const tag of all11Tags) {
      const tagHits = filterComponentPresets({
        is3DMode: true,
        themeTab: "dark",
        activeCategory: "model",
        subCategory: "工业套件",
        tertiaryTag: tag,
        normalizedQuery: "",
      }) as Twin3DPreset[]
      assert.ok(tagHits.length > 0, `tag "${tag}" must include >= 1 real industrial-kit preset`)
      assert.ok(
        tagHits.every((p) => p.nodeProps?.modellibSlug === "industrial-kit"),
        `tag "${tag}" must contain only real industrial-kit presets`,
      )
      if (tag === "机械臂") {
        assert.equal(tagHits.length, 3)
      }
      if (tag === "锻造熔炼") {
        assert.ok(tagHits.some((p) => p.name === "电炉"))
      }
      if (tag === "储能电力") {
        assert.ok(tagHits.some((p) => p.name === "220KV变压器"))
      }
    }
    for (const query of ["六轴机械臂", "水轮机", "采油机", "球形化工储罐", "模块化组合水箱"]) {
      const qHits = filterComponentPresets({
        is3DMode: true,
        themeTab: "dark",
        activeCategory: "model",
        subCategory: "工业套件",
        normalizedQuery: query,
      }) as Twin3DPreset[]
      assert.equal(qHits.length, 1, `expected exact search hit for "${query}"`)
      assert.equal(qHits[0]?.subGroup, "模型套件")
      assert.equal(qHits[0]?.subCategory, "工业套件")
    }

    // Schema check (`collectExtraSchemaSections` must have zero extra sections/effects for both schemas)
    const kitSchema = getModelLibConfigSchema("industrial-kit-standard")
    assert.ok(kitSchema, "industrial-kit-standard schema must load")
    assert.deepEqual(collectExtraSchemaSections(kitSchema), {
      extraSections: [],
      extraVisualEffects: [],
    })
    const kitAnimSchema = getModelLibConfigSchema("industrial-kit-animated")
    assert.ok(kitAnimSchema, "industrial-kit-animated schema must load")
    assert.deepEqual(collectExtraSchemaSections(kitAnimSchema), {
      extraSections: [],
      extraVisualEffects: [],
    })

    // 0. Exhaustive 147-model placement, PBR auto-registration, animation child & hierarchy guard audit
    let seq = 0
    const makeId = () => `ind-${++seq}`
    const kitAnimPerModel = (
      kitAnimSchema.layerAssociation?.animationChildNode as
        | { perModelClips?: Record<string, { clips: string[]; frames: number }> }
        | undefined
    )?.perModelClips ?? {}

    let animatedPlacedCount = 0
    let standardPlacedCount = 0
    for (const item of manifest.items) {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === `3d-modellib-industrial-kit-${item.id}`)
      assert.ok(preset, `missing preset for industrial-kit item ${item.id}`)
      assert.equal(isLibraryModelCatalogPreset(preset), true)
      assert.equal(isOriginAtBaseLibraryPreset(preset), true)
      assert.equal(classifyOfficialModelPreset(preset), "library-model")

      const placed = createLibraryModelFromPreset({
        scene: makeBlankScene(),
        preset,
        center: [2, 0, -3],
        size: preset.defaultSize3D,
        makeId,
        attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
      })
      const placedMats = placed.nextScene.materials ?? []
      assert.equal(
        placedMats.length,
        item.materials?.length ?? 0,
        `${item.id} must register ${item.materials?.length ?? 0} PBR materials, got ${placedMats.length}`,
      )

      // Placing a 2nd instance reuses existing PBR materials without duplicating them
      const placed2 = createLibraryModelFromPreset({
        scene: placed.nextScene,
        preset,
        center: [8, 0, -3],
        size: preset.defaultSize3D,
        makeId,
        attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
      })
      assert.equal(
        (placed2.nextScene.materials ?? []).length,
        placedMats.length,
        `${item.id} 2nd placement must reuse registered PBR materials`,
      )

      const nodes = placed.nextScene.nodes ?? []
      const inlineContainer = nodes.find(
        (n) => n.parentId === placed.pieceNode.id && n.props?.kitPieceType === "piece-group",
      )
      assert.ok(inlineContainer && inlineContainer.name === "内联节点", `${item.id} missing 内联节点`)
      assert.equal(canDeleteTwinNode(placed.managerNode, null), true)
      assert.equal(canDeleteTwinNode(placed.pieceNode, null), true)
      assert.equal(canDeleteTwinNode(inlineContainer, null), false)
      assert.equal(canDragTwinNode(placed.managerNode, nodes), true)
      assert.equal(canDragTwinNode(placed.pieceNode, nodes), false)
      assert.equal(canDragTwinNode(inlineContainer, nodes), false)
      assert.deepEqual(
        resolveModelContextMenuSpec(placed.managerNode).map((a) => a.label),
        ["添加模型路径", "恢复默认配置"],
      )
      assert.deepEqual(
        resolveModelContextMenuSpec(placed.pieceNode).map((a) => a.label),
        ["恢复默认配置"],
      )
      assert.deepEqual(resolveModelContextMenuSpec(inlineContainer), [])

      // Every leaf mesh/primitive must bind a registered PBR material & be non-deletable/non-draggable
      const parentWithInlineKids = new Set<string>()
      for (const n of nodes) {
        const kpt = n.props?.kitPieceType
        if ((kpt === "inline-library-mesh" || kpt === "inline-primitive-leaf") && n.parentId) {
          parentWithInlineKids.add(n.parentId)
        }
      }
      const matIdSet = new Set(placedMats.map((m) => m.id))
      const leafMeshes = nodes.filter((n) => {
        const kpt = n.props?.kitPieceType
        return (
          kpt === "inline-primitive-leaf" ||
          (kpt === "inline-library-mesh" && !parentWithInlineKids.has(n.id))
        )
      })
      assert.ok(leafMeshes.length >= 1, `${item.id} must have >= 1 leaf mesh node`)
      for (const leaf of leafMeshes) {
        assert.ok(
          leaf.materialId && matIdSet.has(leaf.materialId),
          `${item.id} leaf "${leaf.name}" must bind a registered PBR material`,
        )
        assert.equal(canDeleteTwinNode(leaf, null), false)
        assert.equal(canDragTwinNode(leaf, nodes), false)
        if (leaf.props?.kitPieceType === "inline-primitive-leaf") {
          assert.equal(leaf.props?.locked, true)
          assert.deepEqual(resolveModelContextMenuSpec(leaf), [])
        }
      }

      // Animation child node parity across all 34 animated vs 113 standard items
      const animNodes = nodes.filter(
        (n) => n.parentId === placed.pieceNode.id && n.props?.kitPieceType === "animation",
      )
      if (item.configSchema === "industrial-kit-animated") {
        animatedPlacedCount += 1
        const expected = kitAnimPerModel[item.id]
        assert.ok(expected, `missing perModelClips for ${item.id}`)
        assert.deepEqual(
          animNodes.map((a) => a.name),
          expected.clips,
          `${item.id} animation clip nodes mismatch`,
        )
        for (const animNode of animNodes) {
          assert.equal(animNode.props?.locked, true)
          assert.equal(animNode.props?.totalFramesLocked, true)
          assert.equal(animNode.props?.isLibraryModel, true)
          assert.equal(animNode.props?.targetNodeId, placed.pieceNode.id)
          assert.equal(animNode.props?.["play-animation"], true)
          assert.equal(animNode.props?.["animation-loop"], true)
          assert.equal(animNode.props?.["animation-count-frame"], expected.frames)
          assert.equal(animNode.props?.["animation-from"], 0)
          assert.equal(animNode.props?.["animation-to"], expected.frames)
          assert.equal(canDeleteTwinNode(animNode, null), false)
          assert.equal(canDragTwinNode(animNode, nodes), false)
        }
      } else {
        standardPlacedCount += 1
        assert.equal(animNodes.length, 0, `${item.id} standard item must have 0 动画 nodes`)
      }
    }
    assert.equal(animatedPlacedCount, 34)
    assert.equal(standardPlacedCount, 113)

    // 1. Place single-mesh Part 1 tank (`p1-tank-01`)
    const p1Preset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-industrial-kit-p1-tank-01")
    assert.ok(p1Preset)
    assert.equal(isLibraryModelCatalogPreset(p1Preset), true)
    assert.equal(isOriginAtBaseLibraryPreset(p1Preset), true)
    assert.equal(classifyOfficialModelPreset(p1Preset), "library-model")

    const p1Res = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: p1Preset,
      center: [4, 0, -2],
      size: p1Preset.defaultSize3D,
      makeId,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    assert.deepEqual(p1Res.pieceNode.position, [4, 0, -2])
    assert.equal(p1Res.pieceNode.props?.originAtBase, true)
    assert.equal((p1Res.nextScene.materials ?? []).length, 1)

    const p1Nodes = p1Res.nextScene.nodes ?? []
    const p1InlineContainer = p1Nodes.find(
      (n) => n.parentId === p1Res.pieceNode.id && n.props?.kitPieceType === "piece-group",
    )
    assert.ok(p1InlineContainer && p1InlineContainer.name === "内联节点")
    const p1Leaf = p1Nodes.find(
      (n) => n.parentId === p1InlineContainer.id && n.props?.kitPieceType === "inline-library-mesh",
    )
    assert.ok(p1Leaf)
    assert.equal(p1Leaf.props?.inlineMeshKind, "inline-library-highperf")
    assert.equal(p1Leaf.props?.["use-vertex-color"], false)
    assert.equal(p1Leaf.materialId, p1Res.nextScene.materials![0]!.id)

    // 2nd placement of p1-tank-01 reuses existing material without duplicating in `materials`
    const p1Res2 = createLibraryModelFromPreset({
      scene: p1Res.nextScene,
      preset: p1Preset,
      center: [12, 0, -2],
      size: p1Preset.defaultSize3D,
      makeId,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    assert.equal((p1Res2.nextScene.materials ?? []).length, 1)

    // 2. Place 4-material multi-mesh Part 3 tank (`p3-tank-01`)
    const p3Preset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-industrial-kit-p3-tank-01")
    assert.ok(p3Preset)
    const p3Res = createLibraryModelFromPreset({
      scene: p1Res2.nextScene,
      preset: p3Preset,
      center: [-10, 0, 5],
      size: p3Preset.defaultSize3D,
      makeId,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    // 1 material from p1 + 4 materials from p3 = 5 total
    assert.equal((p3Res.nextScene.materials ?? []).length, 5)
    const p3Nodes = p3Res.nextScene.nodes ?? []
    const p3InlineContainer = p3Nodes.find(
      (n) => n.parentId === p3Res.pieceNode.id && n.props?.kitPieceType === "piece-group",
    )!
    const p3GroupNode = p3Nodes.find(
      (n) => n.parentId === p3InlineContainer.id && n.props?.kitPieceType === "inline-library-mesh",
    )!
    assert.equal(p3GroupNode.props?.inlineMeshKind, "inline-library-model")
    const p3Leaves = p3Nodes.filter(
      (n) => n.parentId === p3GroupNode.id && n.props?.kitPieceType === "inline-primitive-leaf",
    )
    assert.equal(p3Leaves.length, 5)
    for (const leaf of p3Leaves) {
      assert.equal(leaf.props?.locked, true)
      assert.ok(leaf.materialId, `leaf ${leaf.name} must bind a registered PBR material`)
    }

    // 3. Delete guard checks (`canDeleteTwinNode`)
    assert.equal(canDeleteTwinNode(p1Res.managerNode, null), true)
    assert.equal(canDeleteTwinNode(p1Res.pieceNode, null), true)
    assert.equal(canDeleteTwinNode(p1InlineContainer, null), false)
    assert.equal(canDeleteTwinNode(p1Leaf, null), false)
    assert.equal(canDeleteTwinNode(p3Leaves[0], null), false)

    // 4. `ModelNodeInspector` SSR for manager, piece, empty `内联节点`, leaf & `模型路径`
    const renderModelInspector = (scene: EditableScene, targetNode: TwinSceneNode) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(ModelNodeInspector, {
            scene: { schemaVersion: 2, ...scene } as TwinSceneDocument,
            node: targetNode,
            boards: [],
            onSelectTarget: () => {},
            onUpdateScene: () => {},
            onCreateModelPath: () => {},
          }),
        ),
      )

    const mgrHtml = renderModelInspector(p1Res2.nextScene, p1Res2.managerNode)
    for (const label of ["库模型", "产生SSR反射", "是否接收AO区域"]) {
      assert.ok(mgrHtml.includes(label), `manager inspector missing ${label}`)
    }

    const pieceHtml = renderModelInspector(p1Res2.nextScene, p1Res.pieceNode)
    for (const label of ["子元素选中互斥", "接受贴花", "跟随物体", "变换", "面板", "物理仿真", "空间位置检测"]) {
      assert.ok(pieceHtml.includes(label), `piece inspector missing ${label}`)
    }

    const inlineContainerHtml = renderModelInspector(p1Res2.nextScene, p1InlineContainer)
    assert.ok(inlineContainerHtml.includes("内联节点"))
    assert.equal(inlineContainerHtml.includes("基础设置"), false)

    const leafHtml = renderModelInspector(p1Res2.nextScene, p1Leaf)
    assert.ok(leafHtml.includes("内联库高性能模型"))
    assert.ok(leafHtml.includes("使用顶点颜色"))

    // 5. `模型路径` new controls (`沿路径方向`, `随机方向`) & transform sampling
    const withPath = createModelPathChild({
      scene: p3Res.nextScene,
      parentId: p3Res.managerNode.id,
      initialWaypoints: [
        [0, 0, 0],
        [10, 0, 5],
        [20, 0, 0],
      ],
      makeId,
    })
    assert.ok(withPath.pathNode)
    assert.equal(canDeleteTwinNode(withPath.pathNode, null), true)
    const pathCfg = readModelPathConfig(withPath.pathNode)
    assert.equal(pathCfg.count, 10)
    assert.equal(pathCfg.spacing, 10)
    assert.equal(pathCfg.followDirection, true)
    assert.equal(pathCfg.randomDirection, 0)

    const pathInspectorHtml = renderModelInspector(withPath.nextScene, withPath.pathNode)
    for (const label of ["模型路径", "距离", "沿路径方向", "方向", "随机方向", "随机缩放"]) {
      assert.ok(pathInspectorHtml.includes(label), `model-path inspector missing ${label}`)
    }
    const spacingModePath: TwinSceneNode = {
      ...withPath.pathNode,
      props: { ...withPath.pathNode.props, pathArrangeMode: "spacing" },
    }
    const spacingInspectorHtml = renderModelInspector(withPath.nextScene, spacingModePath)
    assert.ok(spacingInspectorHtml.includes('aria-label="距离"'), "spacing mode must label input 距离")

    // Deleting a model-path cascades to remove all generated sibling pieces & paired cuboids
    const pathGeneratedPieces = (withPath.nextScene.nodes ?? []).filter(
      (n) => n.props?.generatedByPathId === withPath.pathNode!.id,
    )
    assert.equal(pathGeneratedPieces.length, 10)
    assert.equal(
      pathGeneratedPieces.every((n) => n.nightOnly === false),
      true,
      "default model-path generated pieces must start with nightOnly=false",
    )

    // Toggling 仅在夜晚显示 on model-path propagates nightOnly to all path-generated instances on sync
    const nightPathScene: EditableScene = {
      ...withPath.nextScene,
      nodes: (withPath.nextScene.nodes ?? []).map((n) =>
        n.id === withPath.pathNode!.id
          ? { ...n, nightOnly: true, props: { ...n.props, "show-at-night": true } }
          : n,
      ),
    }
    const syncedNightPath = syncModelPathChildren(nightPathScene, withPath.pathNode.id, makeId)
    const nightPieces = (syncedNightPath.nodes ?? []).filter(
      (n) => n.props?.generatedByPathId === withPath.pathNode!.id,
    )
    assert.equal(nightPieces.length, 10)
    assert.equal(
      nightPieces.every((n) => n.nightOnly === true && n.props?.["show-at-night"] === true),
      true,
      "model-path 仅在夜晚显示 must propagate nightOnly=true to every generated piece",
    )

    const afterPathDelete = removeModelPathNodeCascade(withPath.nextScene, withPath.pathNode.id)
    assert.equal(
      (afterPathDelete.nodes ?? []).some((n) => n.id === withPath.pathNode!.id),
      false,
    )
    assert.equal(
      (afterPathDelete.nodes ?? []).some((n) => n.props?.generatedByPathId === withPath.pathNode!.id),
      false,
      "deleting model-path must remove all path-generated library pieces",
    )
    assert.equal(
      afterPathDelete.cuboids.length,
      p3Res.nextScene.cuboids.length,
      "deleting model-path must remove paired cuboids of generated pieces",
    )

    // Verify lossless sRGB tank PBR material values match their GLB factors
    const p1Mat = p1Res.nextScene.materials?.[0]
    assert.equal(p1Mat?.pbr?.albedoColor, "#bbbdc1")
    assert.ok(Math.abs((p1Mat?.pbr?.metallic ?? -1) - 0.05) < 0.01)
    assert.ok(Math.abs((p1Mat?.pbr?.roughness ?? -1) - 0.6372) < 0.01)

    // Verify resetModelNodeSectionDefaults resets library-piece receive-decal & follow-mesh and model-path aliases
    const modifiedPiece: TwinSceneNode = {
      ...p3Res.pieceNode,
      props: { ...p3Res.pieceNode.props, "receive-decal": false, receiveDecals: false, "follow-mesh": "camera" },
    }
    const resetPiece = resetModelNodeSectionDefaults(modifiedPiece, "basic")
    assert.equal(resetPiece.props?.["receive-decal"], true)
    assert.equal(resetPiece.props?.receiveDecals, true)
    assert.equal(resetPiece.props?.["follow-mesh"], "")
    const modifiedPath: TwinSceneNode = {
      ...withPath.pathNode,
      props: { ...withPath.pathNode.props, pathClosed: true, closed: true, pathOffset: [1, 2, 3], offset: [1, 2, 3] },
    }
    const resetPath = resetModelNodeSectionDefaults(modifiedPath, "basic")
    assert.equal(resetPath.props?.pathClosed, false)
    assert.equal(resetPath.props?.closed, false)
    assert.deepEqual(resetPath.props?.offset, [0, 0, 0])

    const noFollowSamples = sampleModelPathTransforms({
      closed: false,
      offset: [0, 0, 0],
      lineType: "straight",
      arrangeMode: "count",
      count: 4,
      spacing: 5,
      randomSpacing: 0,
      followDirection: false,
      directionDeg: 15,
      randomDirection: 0,
      randomScale: 0,
      pathScale: [1, 1, 1],
      waypoints: [
        [0, 0, 0],
        [10, 0, 8],
        [20, 0, 0],
      ],
    })
    assert.equal(noFollowSamples.every((s) => s.rotationYDeg === 15), true)

    const randDirSamples = sampleModelPathTransforms({
      closed: false,
      offset: [0, 0, 0],
      lineType: "straight",
      arrangeMode: "count",
      count: 4,
      spacing: 5,
      randomSpacing: 0,
      followDirection: false,
      directionDeg: 0,
      randomDirection: 90,
      randomScale: 0,
      pathScale: [1, 1, 1],
      waypoints: [
        [0, 0, 0],
        [20, 0, 0],
      ],
    })
    assert.ok(new Set(randDirSamples.map((s) => s.rotationYDeg)).size > 1)
    const normalizedRandDirSamples = sampleModelPathTransforms({
      closed: false,
      offset: [0, 0, 0],
      lineType: "straight",
      arrangeMode: "count",
      count: 4,
      spacing: 10,
      randomSpacing: 0,
      followDirection: false,
      directionDeg: 0,
      randomDirection: 0.5,
      randomScale: 0,
      pathScale: [1, 1, 1],
      waypoints: [
        [0, 0, 0],
        [20, 0, 0],
      ],
    })
    assert.ok(new Set(normalizedRandDirSamples.map((s) => s.rotationYDeg)).size > 1)

    // 6. `InspectorPanel` SSR for `library-piece` Data (`联动字段绑定`) & Code (`mesh数量`, `检测物体距离`)
    const pieceWithDistScene: EditableScene = {
      ...withPath.nextScene,
      nodes: (withPath.nextScene.nodes ?? []).map((n) =>
        n.id === p3Res.pieceNode.id
          ? applyNodeSchemaOptionPatch(n, "camera-distance-check", true)
          : n,
      ),
    }
    const pieceWithDist = (pieceWithDistScene.nodes ?? []).find((n) => n.id === p3Res.pieceNode.id)!

    const renderPanelTab = (tab: "data" | "code", overrideScene: EditableScene = pieceWithDistScene) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardName: "主场景",
            scene: overrideScene,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer: p3Res.pieceLayer,
            resolvedLayers: [p3Res.pieceLayer],
            activeTab: tab,
            onTabChange: () => {},
            boards: [],
            stateMode: "default",
            onStateModeChange: () => {},
            grid: false,
            onGridChange: () => {},
            rulers: false,
            onRulersChange: () => {},
            onSelectBoard: () => {},
            onUpdateSettings: () => {},
            onBackgroundChange: () => {},
            isTwinEditMode: true,
            selectedTwinTarget: { kind: "node", id: pieceWithDist.id },
            onUpdateLayer: () => {},
            onUpdateTwinScene: () => {},
          }),
        ),
      )

    const dataHtml = renderPanelTab("data")
    assert.ok(dataHtml.includes("联动字段绑定"), "library-piece data tab must show 联动字段绑定")
    assert.ok(dataHtml.includes("看板公共数据"))
    assert.ok(dataHtml.includes("组件自有数据"))
    const ownDataScene: EditableScene = {
      ...pieceWithDistScene,
      nodes: (pieceWithDistScene.nodes ?? []).map((n) =>
        n.id === p3Res.pieceNode.id
          ? { ...n, props: { ...n.props, dataSourceScope: "own" } }
          : n,
      ),
    }
    const ownDataHtml = renderPanelTab("data", ownDataScene)
    assert.ok(ownDataHtml.includes("开启数据逐条轮播"))

    const codeHtml = renderPanelTab("code")
    assert.ok(codeHtml.includes("mesh数量"), "library-piece code tab must show mesh数量")
    assert.ok(codeHtml.includes(">5</dd>"), "p3-tank-01 must report 5 mesh leaves")
    assert.ok(codeHtml.includes(">库模型</dd>"), "library-piece code tab must display component type 库模型")
    assert.ok(codeHtml.includes("检测物体距离"))

    // 7. FlatBuffers DTCD roundtrip preserves GLB URLs, PBR materials, materialId & path properties
    const encoded = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "main",
        name: "工业套件测试",
        scene: pieceWithDistScene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    assert.ok(encoded.snapshot.byteLength > 0)
    assert.equal(
      encoded.binaryAssetUrls.get("/kits/modellib/glb/industrial-kit/p1-tank-01.glb"),
      "/kits/modellib/glb/industrial-kit/p1-tank-01.glb",
    )
    assert.equal(
      encoded.binaryAssetUrls.get("/kits/modellib/glb/industrial-kit/p3-tank-01.glb"),
      "/kits/modellib/glb/industrial-kit/p3-tank-01.glb",
    )
    const decoded = decodeCanvasDocumentToBoard(encoded.snapshot)
    assert.ok(decoded)
    assert.equal((decoded.scene.materials ?? []).length, 5)
    const decodedP1Leaf = decoded.scene.nodes?.find((n) => n.id === p1Leaf.id)
    assert.equal(decodedP1Leaf?.materialId, p1Leaf.materialId)
    const decodedPath = decoded.scene.nodes?.find((n) => n.id === withPath.pathNode!.id)
    assert.ok(decodedPath)
    assert.equal(readModelPathConfig(decodedPath).followDirection, true)
    assert.equal(readModelPathConfig(decodedPath).randomDirection, 0)

    // 8. Deep 1:1 ShanHaiBi config parity for new 92 models: animated multi-clip, translucent/emissive/IOR PBR, 4 tabs, delete/reparent guards
    const placeById = (scene: EditableScene, id: string, center: [number, number, number]) => {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === `3d-modellib-industrial-kit-${id}`)
      assert.ok(preset, `missing industrial-kit preset ${id}`)
      return createLibraryModelFromPreset({
        scene,
        preset,
        center,
        size: preset.defaultSize3D,
        makeId,
        attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
      })
    }

    const robotRes = placeById(makeBlankScene(), "six-axis-robot-arm", [0, 0, 0])
    const turbineRes = placeById(robotRes.nextScene, "hydro-turbine", [8, 0, 0])
    const pumpRes = placeById(turbineRes.nextScene, "oil-pumpjack", [16, 0, 0])
    const eq2Res = placeById(pumpRes.nextScene, "equipment-2", [24, 0, 0])
    const agvRes = placeById(eq2Res.nextScene, "agv-forklift", [32, 0, 0])
    const floccRes = placeById(agvRes.nextScene, "flocculation-tank", [40, 0, 0])

    const richScene = floccRes.nextScene
    const richMats = richScene.materials ?? []
    const richNodes = richScene.nodes ?? []

    // Verify lossless linear->sRGB, translucent, emissive & custom-IOR PBR auto-registration
    const abbBlue = richMats.find((m) => m.props?.gltfMaterialName === "abb_blue")
    assert.ok(abbBlue && abbBlue.pbr?.albedoColor === "#2466c7", "abb_blue must be linear->sRGB encoded (#2466c7)")
    const forkliftYellow = richMats.find((m) => m.props?.gltfMaterialName === "forklift_yellow")
    assert.ok(forkliftYellow && forkliftYellow.pbr?.albedoColor === "#f0bd19")
    const windowGlass = richMats.find((m) => m.props?.gltfMaterialName === "window_glass")
    assert.ok(windowGlass, "equipment-2 window_glass must be registered")
    assert.equal(windowGlass.pbr?.transparencyMode, "alphaBlend")
    assert.ok(Math.abs((windowGlass.pbr?.alpha ?? 1) - 0.32) < 0.01)
    const amberBeacon = richMats.find((m) => m.props?.gltfMaterialName === "amber_beacon")
    assert.ok(amberBeacon, "agv-forklift amber_beacon must be registered")
    assert.equal(amberBeacon.pbr?.emissiveColor, "#f5850d")
    assert.equal(amberBeacon.pbr?.emissiveIntensity, 1.5)
    const clarifierWater = richMats.find((m) => m.props?.gltfMaterialName === "clarifier_water")
    assert.ok(clarifierWater, "flocculation-tank clarifier_water must be registered")
    assert.equal(clarifierWater.pbr?.transparencyMode, "alphaBlend")
    assert.ok(Math.abs((clarifierWater.pbr?.alpha ?? 1) - 0.72) < 0.01)
    assert.ok(Math.abs((clarifierWater.pbr?.ior ?? 1.5) - 1.33) < 0.01)

    // Verify multi-clip animated children on 水轮机 (3 clips, 150 frames) & 采油机 (5 clips, 500 frames)
    const turbineAnims = richNodes.filter(
      (n) => n.parentId === turbineRes.pieceNode.id && n.props?.kitPieceType === "animation",
    )
    assert.deepEqual(
      turbineAnims.map((n) => n.name),
      ["涡轮1Action", "涡轮2Action", "涡轮3Action"],
    )
    const pumpAnims = richNodes.filter(
      (n) => n.parentId === pumpRes.pieceNode.id && n.props?.kitPieceType === "animation",
    )
    assert.deepEqual(
      pumpAnims.map((n) => n.name),
      ["Action", "Action.001", "Action.002", "Action.003", "Action.004"],
    )

    // Reparent guard: another draggable node cannot be dropped into any library internal node
    const turbineInline = richNodes.find(
      (n) => n.parentId === turbineRes.pieceNode.id && n.props?.kitPieceType === "piece-group",
    )!
    assert.equal(canReparentTwinNode(robotRes.managerNode, turbineRes.managerNode, richNodes), false)
    assert.equal(canReparentTwinNode(robotRes.managerNode, turbineRes.pieceNode, richNodes), false)
    assert.equal(canReparentTwinNode(robotRes.managerNode, turbineInline, richNodes), false)
    assert.equal(canReparentTwinNode(robotRes.managerNode, turbineAnims[0]!, richNodes), false)

    // Library embedded animation frame clamping respects locked countFrame (150) & syncs from/to aliases
    const lockedCountAttempt = applyNodeSchemaOptionPatch(turbineAnims[0]!, "animation-count-frame", 30)
    assert.equal(lockedCountAttempt.props?.["animation-count-frame"], 150)
    const clampedToAnim = applyNodeSchemaOptionPatch(turbineAnims[0]!, "animation-to", 999)
    assert.equal(clampedToAnim.props?.["animation-to"], 150)
    assert.equal(clampedToAnim.props?.to, 150)
    const clampedFromAnim = applyNodeSchemaOptionPatch(turbineAnims[0]!, "animation-from", 300)
    assert.equal(clampedFromAnim.props?.["animation-from"], 150)
    assert.equal(clampedFromAnim.props?.from, 150)
    const clampedNegFrom = applyNodeSchemaOptionPatch(turbineAnims[0]!, "animation-from", -15)
    assert.equal(clampedNegFrom.props?.["animation-from"], 0)
    const validWindow = applyNodeSchemaOptionPatch(
      applyNodeSchemaOptionPatch(turbineAnims[0]!, "animation-from", 40),
      "animation-to",
      10,
    )
    assert.equal(validWindow.props?.["animation-from"], 40)
    assert.equal(validWindow.props?.["animation-to"], 40)

    // Batch reset on library animation node restores 0..150 without altering locked countFrame
    const resetLibAnim = applyNodeSchemaOptionBatchPatch(
      applyNodeSchemaOptionBatchPatch(turbineAnims[1]!, [
        ["play-animation", false],
        ["animation-speed", 2.5],
        ["animation-from", 20],
        ["animation-to", 90],
      ]),
      [
        ["play-animation", true],
        ["animation-loop", true],
        ["animation-speed", 1],
        ["animation-subframes", true],
        ["animation-from", 0],
        ["animation-to", 150],
      ],
    )
    assert.equal(resetLibAnim.props?.["play-animation"], true)
    assert.equal(resetLibAnim.props?.["animation-speed"], 1)
    assert.equal(resetLibAnim.props?.["animation-count-frame"], 150)
    assert.equal(resetLibAnim.props?.["animation-from"], 0)
    assert.equal(resetLibAnim.props?.["animation-to"], 150)

    // Batch reset on non-library animation node resets from=50, to=80 cleanly back to 0..0 (no stale-closure clamp)
    const customAnimNode: TwinSceneNode = {
      id: "node-custom-anim",
      name: "CustomAnim",
      kind: "transformGroup",
      visible: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        kitPieceType: "animation",
        "animation-count-frame": 100,
        "animation-from": 50,
        "animation-to": 80,
      },
    }
    const resetCustomAnim = applyNodeSchemaOptionBatchPatch(customAnimNode, [
      ["animation-from", 0],
      ["animation-to", 0],
    ])
    assert.equal(resetCustomAnim.props?.["animation-from"], 0)
    assert.equal(resetCustomAnim.props?.["animation-to"], 0)

    // Delete button visibility in inspector headers: shown on manager/piece/model-path, hidden on internal sub-nodes & animations
    const renderNodeWithDelete = (scene: EditableScene, targetId: string) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: { schemaVersion: 2, ...scene } as TwinSceneDocument,
            selectedTarget: { kind: "node", id: targetId },
            selectedLayer: null,
            onSelectTarget: () => {},
            onUpdateScene: () => {},
            onDeleteTarget: () => {},
          }),
        ),
      )

    const turbinePieceStyleHtml = renderNodeWithDelete(richScene, turbineRes.pieceNode.id)
    assert.ok(turbinePieceStyleHtml.includes("关联动效"))
    assert.ok(turbinePieceStyleHtml.includes("涡轮1Action"))
    assert.ok(turbinePieceStyleHtml.includes("涡轮3Action"))
    assert.ok(turbinePieceStyleHtml.includes('aria-label="删除节点"'))

    const turbineAnimStyleHtml = renderNodeWithDelete(richScene, turbineAnims[0]!.id)
    assert.ok(turbineAnimStyleHtml.includes("动画 | v4.7.14"))
    assert.ok(turbineAnimStyleHtml.includes("关联物体"))
    assert.ok(turbineAnimStyleHtml.includes("水轮机1"))
    assert.ok(turbineAnimStyleHtml.includes("播放动画"))
    assert.ok(turbineAnimStyleHtml.includes("总帧数"))
    assert.equal(
      turbineAnimStyleHtml.includes('aria-label="删除节点"'),
      false,
      "animation child node inspector must not render delete button",
    )
    assert.ok(
      /aria-label="关联物体"[^>]*disabled=""|disabled=""[^>]*aria-label="关联物体"/.test(
        turbineAnimStyleHtml,
      ),
      "embedded library animation child must lock 关联物体 target selector",
    )
    assert.ok(
      /aria-label="起始帧数"[^>]*max="150"|max="150"[^>]*aria-label="起始帧数"/.test(
        turbineAnimStyleHtml,
      ),
      "embedded library animation 起始帧数 spinbutton must enforce max=150",
    )
    assert.ok(
      /aria-label="结束帧数"[^>]*max="150"|max="150"[^>]*aria-label="结束帧数"/.test(
        turbineAnimStyleHtml,
      ),
      "embedded library animation 结束帧数 spinbutton must enforce max=150",
    )

    // Locked library-manager must hide inspector delete button
    const lockedMgrScene: EditableScene = {
      ...richScene,
      nodes: richNodes.map((n) =>
        n.id === turbineRes.managerNode.id ? { ...n, props: { ...n.props, locked: true } } : n,
      ),
    }
    const lockedMgrHtml = renderNodeWithDelete(lockedMgrScene, turbineRes.managerNode.id)
    assert.equal(
      lockedMgrHtml.includes('aria-label="删除节点"'),
      false,
      "locked library-manager inspector must not expose delete button",
    )

    const turbineInlineStyleHtml = renderNodeWithDelete(richScene, turbineInline.id)
    assert.equal(turbineInlineStyleHtml.includes('aria-label="删除节点"'), false)
    assert.equal(turbineInlineStyleHtml.includes('aria-label="模型默认配置菜单"'), false)

    const robotLeaf = richNodes.find(
      (n) => n.name === "ABB-IRB5720_180kg-260_06-1.291_primitive0",
    )!
    assert.ok(robotLeaf && robotLeaf.materialId)
    const robotLeafStyleHtml = renderNodeWithDelete(richScene, robotLeaf.id)
    assert.ok(robotLeafStyleHtml.includes("图元节点"))
    assert.ok(robotLeafStyleHtml.includes("材质："), "bound primitive leaf must display registered PBR material link")
    assert.equal(robotLeafStyleHtml.includes('aria-label="删除节点"'), false)

    // 4-tab InspectorPanel verification for animated piece (六轴机械臂 & 采油机), animation child (涡轮1Action), and model-path
    const renderRichTab = (
      tab: "style" | "interaction" | "data" | "code",
      targetNodeId: string,
      overrideScene: EditableScene = richScene,
    ) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardName: "主场景",
            scene: overrideScene,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer: null,
            resolvedLayers: [],
            activeTab: tab,
            onTabChange: () => {},
            boards: [],
            stateMode: "default",
            onStateModeChange: () => {},
            grid: false,
            onGridChange: () => {},
            rulers: false,
            onRulersChange: () => {},
            onSelectBoard: () => {},
            onUpdateSettings: () => {},
            onBackgroundChange: () => {},
            isTwinEditMode: true,
            selectedTwinTarget: { kind: "node", id: targetNodeId },
            onUpdateLayer: () => {},
            onUpdateTwinScene: () => {},
          }),
        ),
      )

    // Interaction tab on piece & animation child
    const robotInteractHtml = renderRichTab("interaction", robotRes.pieceNode.id)
    assert.ok(robotInteractHtml.includes("添加交互"))
    assert.ok(robotInteractHtml.includes("批量设置交互"))
    const animInteractHtml = renderRichTab("interaction", turbineAnims[0]!.id)
    assert.ok(animInteractHtml.includes("添加交互"))

    // Data tab on animation child (1:1 ShanHaiBi parity: 数据联动 / 数据筛选 / 数据条件字段 / 看板公共数据 / 组件自有数据)
    const animDataHtml = renderRichTab("data", turbineAnims[0]!.id)
    assert.ok(animDataHtml.includes("数据联动"), "animation child data tab must show 数据联动")
    assert.ok(animDataHtml.includes("数据筛选"))
    assert.ok(animDataHtml.includes("数据条件字段"))
    assert.ok(animDataHtml.includes("看板公共数据"))
    assert.ok(animDataHtml.includes("组件自有数据"))
    const animOwnDataScene: EditableScene = {
      ...richScene,
      nodes: richNodes.map((n) =>
        n.id === turbineAnims[0]!.id ? { ...n, props: { ...n.props, dataSourceScope: "own" } } : n,
      ),
    }
    const animOwnDataHtml = renderRichTab("data", turbineAnims[0]!.id, animOwnDataScene)
    assert.ok(animOwnDataHtml.includes("开启数据逐条轮播"))

    // Code tab: exact component display title (`库模型`, `动画`, `模型路径`) & exact GLB leaf mesh count (`19` for 六轴机械臂, `14` for 采油机)
    const robotCodeHtml = renderRichTab("code", robotRes.pieceNode.id)
    assert.ok(robotCodeHtml.includes(">库模型</dd>"))
    assert.ok(robotCodeHtml.includes(">19</dd>"), "six-axis-robot-arm must report 19 primitive meshes")
    const pumpCodeHtml = renderRichTab("code", pumpRes.pieceNode.id)
    assert.ok(pumpCodeHtml.includes(">14</dd>"), "oil-pumpjack must report 14 mixed leaf meshes (11 prim + 3 single)")
    const animCodeHtml = renderRichTab("code", turbineAnims[0]!.id)
    assert.ok(animCodeHtml.includes(">动画</dd>"))
    assert.ok(animCodeHtml.includes("4.7.14"))

    // Model path on animated multi-material model (`六轴机械臂`) reuses PBR materials without duplicating
    const robotMatCountBeforePath = (richScene.materials ?? []).length
    const robotPathRes = createModelPathChild({
      scene: richScene,
      parentId: robotRes.managerNode.id,
      initialWaypoints: [
        [0, 0, 0],
        [10, 0, 0],
      ],
      makeId,
    })
    assert.ok(robotPathRes.pathNode)
    assert.equal(
      (robotPathRes.nextScene.materials ?? []).length,
      robotMatCountBeforePath,
      "model-path synced pieces must reuse existing PBR materials without duplicating",
    )
    const robotPathCodeHtml = renderRichTab("code", robotPathRes.pathNode.id, robotPathRes.nextScene)
    assert.ok(robotPathCodeHtml.includes(">模型路径</dd>"))

    // FlatBuffers DTCD roundtrip of full rich scene (animated + translucent + emissive + custom IOR + path)
    const richEncoded = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "main-92",
        name: "工业套件92模型测试",
        scene: robotPathRes.nextScene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    assert.ok(richEncoded.snapshot.byteLength > 0)
    for (const glbId of [
      "six-axis-robot-arm",
      "hydro-turbine",
      "oil-pumpjack",
      "equipment-2",
      "agv-forklift",
      "flocculation-tank",
    ]) {
      const url = `/kits/modellib/glb/industrial-kit/${glbId}.glb`
      assert.equal(richEncoded.binaryAssetUrls.get(url), url, `DTCD missing GLB URL ${url}`)
    }
    const richDecoded = decodeCanvasDocumentToBoard(richEncoded.snapshot)
    assert.ok(richDecoded)
    const decodedMats = richDecoded.scene.materials ?? []
    const decodedGlass = decodedMats.find((m) => m.id === windowGlass.id)
    assert.equal(decodedGlass?.pbr?.transparencyMode, "alphaBlend")
    assert.ok(Math.abs((decodedGlass?.pbr?.alpha ?? 1) - 0.32) < 0.01)
    const decodedBeacon = decodedMats.find((m) => m.id === amberBeacon.id)
    assert.equal(decodedBeacon?.pbr?.emissiveColor?.toLowerCase(), "#f5850d")
    assert.ok(Math.abs((decodedBeacon?.pbr?.emissiveIntensity ?? 0) - 1.5) < 0.01)
    const decodedWater = decodedMats.find((m) => m.id === clarifierWater.id)
    assert.ok(Math.abs((decodedWater?.pbr?.ior ?? 1.5) - 1.33) < 0.01)
    const decodedTurbineAnim = richDecoded.scene.nodes?.find((n) => n.id === turbineAnims[0]!.id)
    assert.equal(decodedTurbineAnim?.props?.["animation-count-frame"], 150)
    assert.equal(decodedTurbineAnim?.props?.["play-animation"], true)
  })

  it("exhaustively verifies all 14 环境 models (23 PBR materials, multi-material rocks, 山_primitive vertex color, 3D 模型路径 方向, 4 tabs & DTCD roundtrip)", () => {
    const envManifest = getLoadedModelLibManifest("environment")
    assert.ok(envManifest, "environment manifest.json must load")
    assert.equal(envManifest.items.length, 14)

    const totalDeclaredMats = envManifest.items.reduce(
      (sum, item) => sum + (item.materials?.length ?? 0),
      0,
    )
    assert.equal(totalDeclaredMats, 23, "all 14 environment GLBs must declare their exact 23 PBR materials")

    let seq = 0
    const makeId = () => `env14-${++seq}`
    for (const item of envManifest.items) {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === `3d-modellib-environment-${item.id}`)
      assert.ok(preset, `missing preset for environment item ${item.id}`)
      assert.equal(preset.nodeProps?.vipBadge, true)
      assert.equal(isOriginAtBaseLibraryPreset(preset), true)

      const placed = createLibraryModelFromPreset({
        scene: makeBlankScene(),
        preset,
        center: [2, 0, -4],
        size: preset.defaultSize3D,
        makeId,
        attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
      })
      const mats = placed.nextScene.materials ?? []
      assert.equal(
        mats.length,
        item.materials?.length ?? 0,
        `${item.id} must auto-register ${item.materials?.length} PBR materials`,
      )

      // 2nd placement reuses registered PBR materials without duplication
      const placed2 = createLibraryModelFromPreset({
        scene: placed.nextScene,
        preset,
        center: [10, 0, -4],
        size: preset.defaultSize3D,
        makeId,
        attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
      })
      assert.equal(
        (placed2.nextScene.materials ?? []).length,
        mats.length,
        `${item.id} 2nd placement must reuse registered PBR materials`,
      )

      // Every registered PBR material must resolve >= 1 referencing node (`使用该材质的组件` & `countMaterialReferences`)
      const nodes = placed.nextScene.nodes ?? []
      for (const m of mats) {
        assert.ok(
          listNodesUsingMaterial(nodes, m.id).length >= 1,
          `${item.id} material "${m.name}" must list >= 1 bound component`,
        )
        assert.ok(
          countMaterialReferences(nodes, placed.nextScene.cuboids, m.id) >= 1,
          `${item.id} material "${m.name}" must report refCount >= 1`,
        )
      }

      // Delete & drag guards
      const inlineContainer = nodes.find(
        (n) => n.parentId === placed.pieceNode.id && n.props?.kitPieceType === "piece-group",
      )!
      assert.equal(canDeleteTwinNode(placed.managerNode, null), true)
      assert.equal(canDeleteTwinNode(placed.pieceNode, null), true)
      assert.equal(canDeleteTwinNode(inlineContainer, null), false)
      assert.equal(isFrustumTriggerAllowedForNode(placed.pieceNode), true)
    }

    // Verify 山体A (`mountain-a`) primitive vertex-color + PBR link + 3D 模型路径 方向 + 4-tab InspectorPanel
    const mountainPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-environment-mountain-a")!
    const mPlaced = createLibraryModelFromPreset({
      scene: makeBlankScene(),
      preset: mountainPreset,
      center: [0, 0, 0],
      size: mountainPreset.defaultSize3D,
      makeId,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const prim0 = (mPlaced.nextScene.nodes ?? []).find((n) => n.name === "山_primitive0")!
    assert.ok(prim0 && prim0.materialId)
    const prim0Html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ModelNodeInspector, {
          scene: { schemaVersion: 2, ...mPlaced.nextScene } as TwinSceneDocument,
          node: prim0,
          boards: [],
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    assert.ok(prim0Html.includes("图元节点"))
    assert.ok(prim0Html.includes("是否显示"))
    assert.ok(prim0Html.includes("使用顶点颜色"))
    assert.ok(prim0Html.includes("shore_sand"))

    // Verify multi-material rock (`rock-5`) exposes both `brown_rock` & `pale_shear` in inspector
    const rock5Preset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-environment-rock-5")!
    const r5Placed = createLibraryModelFromPreset({
      scene: mPlaced.nextScene,
      preset: rock5Preset,
      center: [5, 0, 5],
      size: rock5Preset.defaultSize3D,
      makeId,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const r5Leaf = (r5Placed.nextScene.nodes ?? []).find(
      (n) => n.name === "岩石5" && resolveModelInspectorRole(n) === "library-inline-mesh",
    )!
    assert.equal((r5Leaf.props?.boundMaterialIds as string[])?.length, 2)
    const r5LeafHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ModelNodeInspector, {
          scene: { schemaVersion: 2, ...r5Placed.nextScene } as TwinSceneDocument,
          node: r5Leaf,
          boards: [],
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    assert.ok(r5LeafHtml.includes("brown_rock"))
    assert.ok(r5LeafHtml.includes("pale_shear"))

    // Verify 3D 模型路径 `方向 [X, Y, Z]` sampling, sync & DTCD roundtrip
    const withPath = createModelPathChild({
      scene: r5Placed.nextScene,
      parentId: r5Placed.managerNode.id,
      initialWaypoints: [
        [0, 0, 0],
        [10, 0, 0],
      ],
      makeId,
    })
    assert.ok(withPath.pathNode)
    const tiltedScene: EditableScene = {
      ...withPath.nextScene,
      nodes: (withPath.nextScene.nodes ?? []).map((n) =>
        n.id === withPath.pathNode!.id
          ? {
              ...n,
              props: {
                ...n.props,
                pathFollowDirection: false,
                pathDirectionVec3: [15, 45, -10],
                pathDirectionDeg: 45,
              },
            }
          : n,
      ),
    }
    const syncedTilted = syncModelPathChildren(tiltedScene, withPath.pathNode.id, makeId)
    const pathPieces = (syncedTilted.nodes ?? []).filter(
      (n) => n.props?.generatedByPathId === withPath.pathNode!.id,
    )
    assert.equal(pathPieces.length, 10)
    for (const pp of pathPieces) {
      assert.deepEqual(pp.rotationDeg, [15, 45, -10])
    }
    const pathNodeAfter = (syncedTilted.nodes ?? []).find((n) => n.id === withPath.pathNode!.id)!
    const pathHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ModelNodeInspector, {
          scene: { schemaVersion: 2, ...syncedTilted } as TwinSceneDocument,
          node: pathNodeAfter,
          boards: [],
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    assert.ok(pathHtml.includes('aria-label="方向 X"'))
    assert.ok(pathHtml.includes('aria-label="方向 Y"'))
    assert.ok(pathHtml.includes('aria-label="方向 Z"'))

    // FlatBuffers DTCD roundtrip preserves 24-style multi-material boundMaterialIds & 3D pathDirectionVec3
    const encoded = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "env-dtcd",
        name: "环境14模型",
        scene: syncedTilted,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    const decoded = decodeCanvasDocumentToBoard(encoded.snapshot)
    assert.ok(decoded)
    const decodedLeaf = decoded.scene.nodes?.find((n) => n.id === r5Leaf.id)
    assert.equal((decodedLeaf?.props?.boundMaterialIds as string[])?.length, 2)
    const decodedPath = (decoded.scene.nodes ?? []).find((n) => n.id === withPath.pathNode?.id)
    assert.ok(decodedPath)
    assert.deepEqual(readModelPathConfig(decodedPath).directionVec3, [15, 45, -10])
  })
})
