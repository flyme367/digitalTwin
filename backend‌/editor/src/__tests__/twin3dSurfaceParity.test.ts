import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))

import {
  computeCategoryCounts,
  filterComponentPresets,
} from "@/components/ComponentRail"
import {
  InspectorPanel,
  TRIGGER_LABEL_MAP,
  TWIN_3D_ACTION_ITEMS,
  getTwin3dTriggerOptions,
  isFrustumTriggerAllowedForNode,
  resolveTwinFrustumCheckChecked,
} from "@/components/InspectorPanel"
import { kitFileUrl } from "@/kits/chartAdapter"
import {
  dispatchEditorViewport3dDtevEvent,
  resolve3dTerrainPlanePoint,
  tryResolve3dTerrainPlanePoint,
} from "@/components/EditorViewport"
import {
  applyTwinBrushPaintToScene,
  reconcileTwinTargetAfterHistoryJump,
  resolveActiveTwinBrushTarget,
} from "@/components/SceneEditor"
import { LayerList } from "@/components/LayerList"
import { Twin3DCardThumb, Twin3DResourceThumbSvg } from "@/components/Twin3DMenuIcons"
import { TwinSurfaceViewportToolbar } from "@/components/TwinSurfaceViewportToolbar"
import { KitOptionRow } from "@/components/inspector/KitConfigPanel"
import {
  TwinNodeInspector,
  applyMaterialOptionPatch,
  applyNodeSchemaOptionPatch,
  countMaterialReferences,
  twinNodeToSchemaOptions,
} from "@/components/inspector/TwinNodeInspector"
import {
  createPublished3dDtevDispatcher,
  isTwin3dDtevEvent,
} from "@/charts/publishedBoard"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  isKitOptionVisible,
  kitPieceOptionDefinitionsFor,
  resolve3dNodeSchemaType,
} from "@/kits/optionSchema"
import {
  DEFAULT_BOARD_SETTINGS,
  type EditableLayer,
  type EditableScene,
  type Twin3DPreset,
} from "@/lib/editorTypes"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import { TwinNodePayload } from "@/lib/generated/canvas-document/twin-node-payload"
import {
  canDeleteTwinNode,
  canDragTwinNode,
  isPhysicsCapableGw,
} from "@/lib/twinFxSceneAuthoring"
import { isBuiltinEngineResourceUri, serializeCanvasDocument } from "@/lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinLegacyCuboid,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"
import {
  decodeCanvasDocumentToBoard,
  decodeTwinNodePayload,
  encodeTwinNodePayload,
} from "@/lib/twinSceneWire"
import { applyTwin3dFxActionToBoardScene } from "@/lib/layerInteractions"
import {
  MAX_TERRAIN_MATERIAL_LAYERS,
  TERRAIN_CREATE_DEFAULTS,
  adjustRiverAuthoringWidth,
  appendShallowWaterProducer,
  appendSurfaceAuthoringPoint,
  appendTerrainMaterialLayer,
  applyLiveSurfaceAuthoringPreview,
  buildTerrainMountainPresetPatch,
  buildTerrainResetFlatPatch,
  buildTwinSurfaceCreationResult,
  cancelSurfaceAuthoring,
  clearLiveSurfaceAuthoringPreview,
  computeSurfaceAuthoringStats,
  insertSurfaceAuthoringPoint,
  moveSurfaceAuthoringPoint,
  parseTerrainCreateConfigDraft,
  reconcileRiverDraftWidths,
  removeSurfaceAuthoringPoint,
  resolveTwinSurfaceSpawnCenter,
  resolveWaterAuthoringShortcutAction,
  sampleCatmullRomRiverCorridor,
  cloneIndependentMaterialForNode,
  consumeBrushWheelDelta,
  findExistingOceanNode,
  isEphemeralBrushToolPatch,
  isHiddenFromMaterialTab,
  isMaterialRemovable,
  isMaterialUnableToReplace,
  isSurfaceWaterTarget,
  isTwinSurfacePresetId,
  popSurfaceAuthoringPoint,
  removeTwinNodesCascade,
  resampleTerrainBrushStroke,
  resolveEffectiveTerrainSculptAction,
  resolveTerrainBrushShortcutPatch,
  resolveTerrainSculptMode,
  resyncShallowWaterOutflowPoints,
  shouldOpenTerrainCreateModal,
  shouldStartInteractivePointWater,
  stepTerrainBrushSize,
  stepTerrainBrushStrength,
  syncShallowWaterFromProducerNode,
  validateAndCommitSurfaceAuthoring,
  type SurfaceAuthoringState,
} from "@/lib/twinSurfaceAuthoring"

const noop = () => {}
let testSeq = 1

function makeEmptyTwinDoc(): TwinSceneDocument {
  return {
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [createDefaultTwinCamera()],
    materials: [],
    nodes: [],
    cuboids: [],
  }
}

function insertSurface(
  doc: TwinSceneDocument,
  preset: Twin3DPreset,
  opts: { interactiveClick?: boolean; terrainConfig?: { width: number; height: number; subdivisions: number } } = {},
) {
  const makeId = () => `id-${testSeq++}`
  const layerId = `layer-${testSeq++}`
  const res = buildTwinSurfaceCreationResult<TwinLegacyCuboid>({
    sceneNodes: doc.nodes ?? [],
    sceneMaterials: doc.materials ?? [],
    sceneCuboids: doc.cuboids ?? [],
    preset,
    layerId,
    layerSize: [...preset.defaultSize3D],
    center: [0, 0, 0],
    interactiveClick: opts.interactiveClick ?? true,
    makeId,
    terrainConfig: opts.terrainConfig,
    buildLayer: ({ id, name, center, size }) => ({
      id,
      name,
      category: "3d",
      presetId: preset.id,
      center,
      size,
      color: [...preset.defaultColor],
    }),
  })
  return {
    res,
    doc: {
      ...doc,
      cuboids: [...(doc.cuboids ?? []), res.layer],
      nodes: res.routedNodes,
      materials: [...(doc.materials ?? []), ...res.newMaterials],
    } satisfies TwinSceneDocument,
  }
}

function renderInspectorHtml(doc: TwinSceneDocument, targetNodeId: string): string {
  return renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(TwinNodeInspector, {
        scene: doc,
        selectedTarget: { kind: "node", id: targetNodeId },
        selectedLayer: null,
        onSelectTarget: noop,
        onUpdateScene: noop,
      }),
    ),
  )
}

function readWebpDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath)
  assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF", `${filePath} invalid RIFF`)
  assert.equal(buf.subarray(8, 12).toString("ascii"), "WEBP", `${filePath} invalid WEBP`)
  const chunk = buf.subarray(12, 16).toString("ascii")
  if (chunk === "VP8L") {
    const bits = buf.readUInt32LE(21)
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    }
  }
  assert.equal(chunk, "VP8X", `${filePath} unsupported WebP chunk ${chunk}`)
  return {
    width: (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16)) + 1,
    height: (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16)) + 1,
  }
}

describe("Shanhaibi 3D 地表 (Surface & Terrain) 1:1 Parity", () => {
  it("exposes exact 7 地表 presets (水体 6 + 地形 1) with VIP badges and 90x90 circular/relief thumbnails", () => {
    const counts = computeCategoryCounts(TWIN_3D_PRESETS, "dark", "", true)
    assert.equal(counts.get("terrain"), 7)

    const allTerrain = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "terrain",
      subCategory: "全部",
      normalizedQuery: "",
    }) as Twin3DPreset[]
    assert.deepEqual(
      allTerrain.map((p) => p.name),
      ["海洋", "湖泊", "泳池", "河流", "浅水模拟", "材质笔刷", "地形"],
    )

    const waterItems = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "terrain",
      subCategory: "水体",
      normalizedQuery: "",
    })
    assert.equal(waterItems.length, 6)

    const terrainItems = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "terrain",
      subCategory: "地形",
      normalizedQuery: "",
    })
    assert.equal(terrainItems.length, 1)
    assert.equal(terrainItems[0]?.name, "地形")

    for (const preset of allTerrain) {
      assert.equal(isTwinSurfacePresetId(preset.id), true)
      assert.equal(preset.thumbnailUrl, `/kits/surface/thumbs/${preset.id}.webp`)
      const thumbPath = path.resolve(
        TEST_DIR,
        `../../../kits/surface/thumbs/${preset.id}.webp`,
      )
      assert.ok(fs.existsSync(thumbPath), `${preset.name} missing 4x WebP thumb at ${thumbPath}`)
      assert.deepEqual(
        readWebpDimensions(thumbPath),
        { width: 360, height: 360 },
        `${preset.name} WebP must be 360x360 4x Retina`,
      )
      const cardHtml = renderToStaticMarkup(React.createElement(Twin3DCardThumb, { preset }))
      assert.ok(
        cardHtml.includes(`src="/kits/surface/thumbs/${preset.id}.webp"`),
        `${preset.name} Twin3DCardThumb missing HD WebP src`,
      )
      assert.ok(cardHtml.includes('aria-label="VIP"'), `${preset.name} Twin3DCardThumb missing VIP badge`)
      const svgHtml = renderToStaticMarkup(
        React.createElement(Twin3DResourceThumbSvg, { preset }),
      )
      assert.ok(svgHtml.includes('viewBox="0 0 90 90"'), `${preset.name} missing 90x90 viewBox`)
      assert.ok(svgHtml.includes("#f5a623"), `${preset.name} missing VIP crown badge`)
    }

    const byId = new Map(allTerrain.map((p) => [p.id, p]))
    const pool = insertSurface(makeEmptyTwinDoc(), byId.get("3d-water-pool")!, {
      interactiveClick: true,
    })
    const oceanSample = insertSurface(makeEmptyTwinDoc(), byId.get("3d-water-ocean")!)
    const lakeSample = insertSurface(makeEmptyTwinDoc(), byId.get("3d-water-lake")!)
    const riverSample = insertSurface(makeEmptyTwinDoc(), byId.get("3d-water-river")!)
    for (const sample of [oceanSample, lakeSample, pool, riverSample]) {
      const mat = sample.res.newMaterials[0]
      assert.equal(mat?.water?.refractionColor, "#008099", `${mat?.name} must match live v4.7.14 #008099`)
      assert.equal(mat?.water?.scatterColor, "#338c8c", `${mat?.name} must match live v4.7.14 #338c8c`)
      assert.equal(mat?.water?.maxTransparentDepth, 15, `${mat?.name} absorption-distance must default 15m`)
      assert.equal(mat?.water?.useVertexDisplacement, false, `${mat?.name} use-vertex-displacement must default false`)
    }
    assert.equal(oceanSample.res.newMaterials[0]?.water?.waterType, "ocean")
    assert.equal(lakeSample.res.newMaterials[0]?.water?.waterType, "ocean")
    assert.equal(pool.res.newMaterials[0]?.water?.waterType, "pool")
    assert.equal(riverSample.res.newMaterials[0]?.water?.waterType, "river")
  })

  it("evaluates water-material visibleWhen rules across waveshape-type and water-type modes", () => {
    const defs = kitPieceOptionDefinitionsFor("water-material")
    const defsByKey = new Map(defs.map((d) => [d.key, d]))
    const isVis = (key: string, opts: Record<string, unknown>) =>
      isKitOptionVisible(defsByKey.get(key)!, opts, defsByKey)

    const oceanGerstner = { "waveshape-type": "gerstner", "water-type": "ocean" }
    assert.equal(isVis("water-type", oceanGerstner), true)
    assert.equal(isVis("use-vertex-displacement", oceanGerstner), true)
    assert.equal(isVis("crest-foam-strength", oceanGerstner), true)
    assert.equal(isVis("bankside-foam-strength", oceanGerstner), true)
    assert.equal(isVis("bankside-foam-thickness", oceanGerstner), true)
    assert.equal(isVis("wave-strength", oceanGerstner), true)

    const poolGerstner = { "waveshape-type": "gerstner", "water-type": "pool" }
    assert.equal(isVis("water-type", poolGerstner), true)
    assert.equal(isVis("wave-strength", poolGerstner), true)
    assert.equal(isVis("use-vertex-displacement", poolGerstner), false)
    assert.equal(isVis("crest-foam-strength", poolGerstner), false)
    assert.equal(isVis("bankside-foam-strength", poolGerstner), false)
    assert.equal(isVis("bankside-foam-thickness", poolGerstner), false)

    const oceanFft = { "waveshape-type": "fft", "water-type": "ocean" }
    assert.equal(isVis("water-type", oceanFft), true)
    assert.equal(isVis("wave-strength", oceanFft), false)

    const brushNormalMap = { "waveshape-type": "normalMap", "water-type": "ocean" }
    assert.equal(isVis("water-type", brushNormalMap), false)
    assert.equal(isVis("use-vertex-displacement", brushNormalMap), false)
    assert.equal(isVis("crest-foam-strength", brushNormalMap), false)
    assert.equal(isVis("wave-strength", brushNormalMap), false)
    assert.equal(isVis("bankside-foam-strength", brushNormalMap), true)
    assert.equal(isVis("bankside-foam-thickness", brushNormalMap), true)
  })

  it("implements 1:1 creation hierarchies, 海洋 singleton, point validation, 浅水模拟 sync, 材质笔刷 ref counts, and cascade deletion", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    let doc = makeEmptyTwinDoc()

    // 1. 海洋 + singleton guard
    const ocean1 = insertSurface(doc, byId.get("3d-water-ocean")!)
    doc = ocean1.doc
    const surfaceFolder = doc.nodes?.find((n) => n.id === "group-surface")
    assert.equal(surfaceFolder?.name, "地表")
    assert.equal(ocean1.res.rootNode.castShadows, false)
    assert.equal(doc.materials?.[0]?.name, "海洋材质")
    assert.equal(findExistingOceanNode(doc.nodes)?.id, ocean1.res.rootNode.id)

    // 2. 湖泊 / 泳池 / 河流 authoring + min point validation
    const lake = insertSurface(doc, byId.get("3d-water-lake")!, { interactiveClick: true })
    doc = lake.doc
    assert.ok(lake.res.surfaceAuthoring)
    assert.equal(lake.res.surfaceAuthoring.minPoints, 3)
    const tooFewLake = validateAndCommitSurfaceAuthoring(doc, lake.res.surfaceAuthoring)
    assert.deepEqual(tooFewLake, { ok: false, error: "至少需要3个点" })

    let lakeState = appendSurfaceAuthoringPoint(lake.res.surfaceAuthoring, [10, 0, 10])
    lakeState = appendSurfaceAuthoringPoint(lakeState, [30, 0, 10])
    lakeState = appendSurfaceAuthoringPoint(lakeState, [20, 0, 30])
    lakeState = { ...lakeState, centerMode: "self" }
    const validLake = validateAndCommitSurfaceAuthoring(doc, lakeState)
    assert.equal(validLake.ok, true)
    if (validLake.ok) {
      doc = validLake.nextScene
      const committedLake = doc.nodes?.find((n) => n.id === lake.res.rootNode.id)
      assert.equal(committedLake?.position?.[0], 20)
      assert.equal((committedLake?.props?.points as unknown[])?.length, 3)
    }

    const river = insertSurface(doc, byId.get("3d-water-river")!, { interactiveClick: true })
    assert.equal(river.res.surfaceAuthoring?.minPoints, 2)
    assert.deepEqual(validateAndCommitSurfaceAuthoring(river.doc, river.res.surfaceAuthoring!), {
      ok: false,
      error: "至少需要2个点",
    })

    // 3. 浅水模拟 + 出水点 bidirectional sync
    const shallow = insertSurface(doc, byId.get("3d-shallow-water")!)
    doc = shallow.doc
    const producer1 = doc.nodes?.find(
      (n) => n.parentId === shallow.res.rootNode.id && n.props?.kitPieceType === "water-producer",
    )
    assert.ok(producer1)
    assert.equal(resolve3dNodeSchemaType(producer1.kind, producer1.props), "water-producer")
    const added = appendShallowWaterProducer(doc, shallow.res.rootNode.id, () => "p2")
    doc = added.nextScene
    assert.ok(added.createdProducerId)
    assert.equal(
      (doc.nodes?.find((n) => n.id === shallow.res.rootNode.id)?.props?.outflowPoints as unknown[])
        ?.length,
      2,
    )
    doc = {
      ...doc,
      nodes: doc.nodes?.map((n) =>
        n.id === producer1.id
          ? { ...n, position: [12, 3, -4], props: { ...n.props, "flow-rate": 18 } }
          : n,
      ),
    }
    doc = syncShallowWaterFromProducerNode(doc, producer1.id)
    const firstOutflow = (
      doc.nodes?.find((n) => n.id === shallow.res.rootNode.id)?.props?.outflowPoints as Array<{
        position: number[]
        flowRate: number
      }>
    )?.[0]
    assert.deepEqual(firstOutflow?.position, [12, 3, -4])
    assert.equal(firstOutflow?.flowRate, 18)

    // 4. 材质笔刷 multi-instance + 水体材质 + 非水体材质 -> 草地 + refCount + cascade delete
    const brush1 = insertSurface(doc, byId.get("3d-material-brush")!)
    doc = brush1.doc
    const brush2 = insertSurface(doc, byId.get("3d-material-brush")!)
    doc = brush2.doc
    const nonWaterProxy = doc.nodes?.find(
      (n) => n.parentId === brush1.res.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )
    const brushGrass = doc.nodes?.find(
      (n) => n.parentId === nonWaterProxy?.id && n.props?.kitPieceType === "terrain-material-layer",
    )
    assert.equal(nonWaterProxy?.name, "非水体材质")
    assert.equal(brushGrass?.name, "草地")
    assert.equal(isBuiltinEngineResourceUri(String(brushGrass?.props?.["albedo-texture"])), true)
    assert.ok(
      countMaterialReferences(
        doc.nodes,
        doc.cuboids,
        String(nonWaterProxy?.props?.proxyMaterialId),
      ) >= 1,
    )

    // Cascade deletion removes brush1 proxy & grandchild without orphans
    const cascaded = removeTwinNodesCascade(doc.nodes, [brush1.res.rootNode.id])
    assert.equal(cascaded.nodes?.some((n) => n.id === nonWaterProxy?.id), false)
    assert.equal(cascaded.nodes?.some((n) => n.id === brushGrass?.id), false)
    doc = { ...doc, nodes: cascaded.nodes }

    const nonWaterProxy2 = doc.nodes?.find(
      (n) => n.parentId === brush2.res.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )
    const brushGrass2 = doc.nodes?.find(
      (n) => n.parentId === nonWaterProxy2?.id && n.props?.kitPieceType === "terrain-material-layer",
    )

    // 5. 地形 1000x1000x100 + 地形材质 -> 草地 + 土地
    const terrainRes = insertSurface(doc, byId.get("3d-procedural-terrain")!, {
      terrainConfig: { width: 1000, height: 1000, subdivisions: 100 },
    })
    doc = terrainRes.doc
    const terrainProxy = doc.nodes?.find(
      (n) => n.parentId === terrainRes.res.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )
    const terrainLayers = doc.nodes?.filter((n) => n.parentId === terrainProxy?.id) ?? []
    assert.deepEqual(
      terrainLayers.map((l) => l.name),
      ["草地", "土地"],
    )

    // Inspector & viewport toolbar SSR coverage (1:1 live v4.7.14: 海洋 has 水>尺寸/分段数; 海洋材质 has 波形种类)
    const oceanNodeHtml = renderInspectorHtml(doc, ocean1.res.rootNode.id)
    assert.ok(oceanNodeHtml.includes("分段数"))
    assert.equal(oceanNodeHtml.includes("波形种类"), false)
    const oceanMatHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: doc,
          selectedTarget: { kind: "material", id: ocean1.res.rootNode.materialId! },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(oceanMatHtml.includes("波形种类"))
    assert.ok(renderInspectorHtml(doc, nonWaterProxy2!.id).includes("v4.7.14"))
    assert.ok(renderInspectorHtml(doc, terrainProxy!.id).includes("地形材质 | v4.7.14"))
    assert.ok(renderInspectorHtml(doc, brushGrass2!.id).includes("基础贴图"))
    assert.ok(renderInspectorHtml(doc, terrainRes.res.rootNode.id).includes("地形"))
    assert.ok(renderInspectorHtml(doc, producer1.id).includes("出水区域大小"))

    const toolbarLakeHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        surfaceAuthoring: lake.res.surfaceAuthoring,
      }),
    )
    assert.ok(toolbarLakeHtml.includes("editor-control"))
    assert.ok(toolbarLakeHtml.includes("保持不变"))

    const toolbarShallowHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: shallow.res.rootNode.id },
      }),
    )
    assert.ok(toolbarShallowHtml.includes("water-producer-controll-container"))
    assert.ok(toolbarShallowHtml.includes("添加出水点"))

    const toolbarBrushHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: brush2.res.rootNode.id },
      }),
    )
    assert.ok(toolbarBrushHtml.includes("截取地形"))

    const toolbarTerrainHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: terrainRes.res.rootNode.id },
      }),
    )
    assert.ok(toolbarTerrainHtml.includes("terrain-brush-toolbar"))
    assert.ok(toolbarTerrainHtml.includes("导入地形高度图"))
  })

  it("roundtrips DTCD FlatBuffers payloads for all 地表 nodes", () => {
    const [oceanType, oceanPayload] = encodeTwinNodePayload("water", {
      waterKind: "ocean",
      waveType: "gerstner",
      "ground-size": [1000, 1000],
      "ground-subdivisions": 100,
    })
    assert.equal(oceanType, TwinNodePayload.NodeWaterBodyPayload)
    const oceanDecoded = decodeTwinNodePayload(oceanType, oceanPayload)
    assert.equal(oceanDecoded.sizeX, 1000)
    assert.equal(oceanDecoded.subdivisions, 100)

    const [riverType, riverPayload] = encodeTwinNodePayload("water", {
      waterKind: "river",
      "curve-polygon": true,
      "width-scale": 2.5,
      smooth: 0.75,
      close: true,
    })
    const riverDecoded = decodeTwinNodePayload(riverType, riverPayload)
    assert.equal(riverDecoded.useCurve, true)
    assert.equal(riverDecoded.widthRatio, 2.5)
    assert.equal(riverDecoded.smoothness, 0.75)
    assert.equal(riverDecoded.closed, true)

    const [shallowType, shallowPayload] = encodeTwinNodePayload("shallowWater", {
      "simulation-range-width": 80,
      "simulation-range-height": 90,
      "simulation-precision": 0.5,
      "update-times-per-frame": 8,
      "enable-foam": false,
      "refraction-color": "#008099",
      "scattering-color": "#338c8c",
      "absorption-distance": 20,
    })
    const shallowDecoded = decodeTwinNodePayload(shallowType, shallowPayload)
    assert.equal(shallowDecoded.simWidth, 80)
    assert.equal(shallowDecoded.simLength, 90)
    assert.equal(shallowDecoded.precision, 0.5)
    assert.equal(shallowDecoded.foamEnabled, false)
    assert.equal(shallowDecoded.maxTransparentDepth, 20)

    const [terrainType, terrainPayload] = encodeTwinNodePayload("terrain", {
      width: 1000,
      height: 1000,
      subdivisions: 100,
    })
    const terrainDecoded = decodeTwinNodePayload(terrainType, terrainPayload)
    assert.equal(terrainDecoded.width, 1000)
    assert.equal(terrainDecoded.height, 1000)
    assert.equal(terrainDecoded.subdivisions, 100)

    const { snapshot } = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "44444444-4444-4444-8444-444444444444",
        name: "Surface DTCD",
        scene: {
          view: "scene",
          schemaVersion: 2,
          materials: [
            {
              id: "mat-water-ext",
              name: "自定义水体材质",
              kind: "water",
              water: {
                waveshapeType: "normalMap",
                waterType: "pool",
                useVertexDisplacement: true,
                crestFoamStrength: 0.4,
                banksideFoamStrength: 1.6,
                waveStrength: [0.5, 2, 0.5],
                foamEnabled: false,
                refractionColor: "#008099",
                scatterColor: "#338c8c",
                maxTransparentDepth: 18,
              },
            },
          ],
          nodes: [
            {
              id: "w-ocean",
              name: "海洋",
              kind: "water",
              materialId: "mat-water-ext",
              props: { waterKind: "ocean", sizeX: 1000, sizeZ: 1000 },
            },
            {
              id: "t-main",
              name: "地形",
              kind: "terrain",
              props: { width: 1000, height: 1000, subdivisions: 100 },
            },
          ],
        },
      },
    })
    assert.ok(snapshot.byteLength > 0)

    const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decodedBoard)
    const decodedWaterMat = decodedBoard.scene.materials?.find((m) => m.id === "mat-water-ext")
    assert.ok(decodedWaterMat?.water)
    assert.equal(decodedWaterMat.water.waveshapeType, "normalMap")
    assert.equal(decodedWaterMat.water.waterType, "pool")
    assert.equal(decodedWaterMat.water.useVertexDisplacement, true)
    assert.ok(Math.abs((decodedWaterMat.water.crestFoamStrength ?? 0) - 0.4) < 1e-6)
    assert.ok(Math.abs((decodedWaterMat.water.banksideFoamStrength ?? 0) - 1.6) < 1e-6)
    assert.deepEqual(decodedWaterMat.water.waveStrength, [0.5, 2, 0.5])
    assert.equal(decodedWaterMat.water.foamEnabled, false)
  })

  it("enforces 1:1 ShanHaiBi v4.7.14 delete/drag guards, 浅水模拟材质 filtering, river & terrain-layer toolbars, and 4-tab (样式/交互/数据/代码) parity across all 7 地表 items", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    let doc = makeEmptyTwinDoc()

    const ocean = insertSurface(doc, byId.get("3d-water-ocean")!)
    doc = ocean.doc
    const lake = insertSurface(doc, byId.get("3d-water-lake")!, { interactiveClick: true })
    doc = lake.doc
    const pool = insertSurface(doc, byId.get("3d-water-pool")!, { interactiveClick: true })
    doc = pool.doc
    const river = insertSurface(doc, byId.get("3d-water-river")!, { interactiveClick: true })
    doc = river.doc
    const shallow = insertSurface(doc, byId.get("3d-shallow-water")!)
    doc = shallow.doc
    const brush = insertSurface(doc, byId.get("3d-material-brush")!)
    doc = brush.doc
    const terrain = insertSurface(doc, byId.get("3d-procedural-terrain")!, {
      terrainConfig: { width: 1000, height: 1000, subdivisions: 100 },
    })
    doc = terrain.doc

    // 1. keep-mode commit avoids double Y offset (node.position.y = offset[1], local points.y = 0)
    let lakeAuth = appendSurfaceAuthoringPoint(lake.res.surfaceAuthoring!, [0, 0, 0])
    lakeAuth = appendSurfaceAuthoringPoint(lakeAuth, [20, 0, 0])
    lakeAuth = appendSurfaceAuthoringPoint(lakeAuth, [10, 0, 20])
    const keptLake = validateAndCommitSurfaceAuthoring(doc, { ...lakeAuth, centerMode: "keep" })
    assert.equal(keptLake.ok, true)
    if (keptLake.ok) {
      doc = keptLake.nextScene
      const lakeNode = doc.nodes?.find((n) => n.id === lake.res.rootNode.id)
      assert.equal(lakeNode?.position?.[1], 1)
      const pts = lakeNode?.props?.points as number[][]
      assert.equal(pts.length, 3)
      assert.equal(pts[0]?.[1], 0)
    }

    // 2. Delete & drag guards + non-removable surface proxy/water materials
    const nodes = doc.nodes ?? []
    const surfaceFolder = nodes.find((n) => n.id === "group-surface")!
    const producer = nodes.find((n) => n.props?.kitPieceType === "water-producer")!
    const nonWaterProxy = nodes.find(
      (n) => n.parentId === brush.res.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const terrainProxy = nodes.find(
      (n) => n.parentId === terrain.res.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const grassLayer = nodes.find(
      (n) => n.parentId === terrainProxy.id && n.name === "草地",
    )!
    const brushGrassLayer = nodes.find(
      (n) => n.parentId === nonWaterProxy.id && n.name === "草地",
    )!

    const shallowHtml = renderInspectorHtml(doc, shallow.res.rootNode.id)
    assert.ok(shallowHtml.includes("模拟区域宽度"), "浅水模拟 must expose 模拟 section")
    assert.ok(shallowHtml.includes("水流热力图"), "浅水模拟 must expose 水流热力图 section")
    assert.ok(shallowHtml.includes("物理仿真"), "浅水模拟 must expose 物理仿真 section")
    assert.ok(shallowHtml.includes("空间位置检测"), "浅水模拟 must expose 空间位置检测 section")
    assert.ok(shallowHtml.includes("变换"), "浅水模拟 must expose 变换 section")
    assert.equal(shallowHtml.includes("转向相机"), false, "浅水模拟 must NOT leak 基础设置 in live v4.7.14")
    assert.equal(shallowHtml.includes("启用面板"), false, "浅水模拟 must NOT leak 面板 in live v4.7.14")
    const shallowDefs = kitPieceOptionDefinitionsFor("shallow-water")
    assert.ok(
      shallowDefs.some((d) => d.key === "simulation-range-width" && d.unit === "米"),
      "浅水模拟 schema must define 模拟区域宽度 with 米 unit",
    )
    assert.ok(
      shallowDefs.some((d) => d.key === "heatmap-max-speed" && d.unit === "m/s"),
      "浅水模拟 schema must define 最大流速 with m/s unit",
    )
    assert.ok(
      shallowDefs.some((d) => d.key === "rotation" && d.group === "变换"),
      "浅水模拟 schema must define 变换 > 旋转",
    )
    const producerHtml = renderInspectorHtml(doc, producer.id)
    assert.ok(producerHtml.includes("出水区域大小"), "出水点 must expose 出水点 section")
    assert.ok(producerHtml.includes("物理仿真"), "出水点 must expose 物理仿真 section")
    assert.ok(producerHtml.includes("变换"), "出水点 must expose 变换 section")
    assert.equal(producerHtml.includes("仅在夜晚显示"), false, "出水点 must NOT leak 基础设置 in live v4.7.14")
    assert.equal(producerHtml.includes("启用面板"), false, "出水点 must NOT leak 面板 in live v4.7.14")
    const producerDefs = kitPieceOptionDefinitionsFor("water-producer")
    assert.ok(
      producerDefs.some((d) => d.key === "water-producer-rise-height" && d.unit === "米"),
      "出水点 schema must define 抬高水面高度 with 米 unit",
    )
    const lakeHtml = renderInspectorHtml(doc, lake.res.rootNode.id)
    assert.ok(lakeHtml.includes("偏移"), "湖泊 must expose 变换 > 偏移")
    assert.equal(lakeHtml.includes("宽度比例"), false)
    const oceanHtmlCheck = renderInspectorHtml(doc, ocean.res.rootNode.id)
    assert.equal(oceanHtmlCheck.includes("曲线开关"), false)

    assert.equal(canDeleteTwinNode(surfaceFolder, null, nodes), false)
    assert.equal(canDeleteTwinNode(nonWaterProxy, null, nodes), false)
    assert.equal(canDeleteTwinNode(terrainProxy, null, nodes), false)
    assert.equal(canDeleteTwinNode(ocean.res.rootNode, null, nodes), true)
    assert.equal(canDeleteTwinNode(shallow.res.rootNode, null, nodes), true)
    assert.equal(canDeleteTwinNode(producer, null, nodes), true)
    assert.equal(canDeleteTwinNode(grassLayer, null, nodes), true)
    assert.equal(canDeleteTwinNode(brushGrassLayer, null, nodes), false)

    assert.equal(canDragTwinNode(nonWaterProxy, nodes), false)
    assert.equal(canDragTwinNode(terrainProxy, nodes), false)
    assert.equal(canDragTwinNode(grassLayer, nodes), false)
    assert.equal(canDragTwinNode(producer, nodes), false)

    for (const mat of doc.materials ?? []) {
      assert.equal(
        isMaterialRemovable(mat, nodes),
        false,
        `Surface material "${mat.name}" must be non-removable while parent surface exists`,
      )
    }

    // 3. 浅水模拟材质 inspector matches live v4.7.14 3 groups ONLY (基础设置 / 反射 / 调试)
    const shallowMatId = shallow.res.rootNode.materialId!
    const shallowMatHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: doc,
          selectedTarget: { kind: "material", id: shallowMatId },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(shallowMatHtml.includes("浅水模拟材质 | v4.7.14"))
    assert.ok(shallowMatHtml.includes("开启白沫"))
    assert.ok(shallowMatHtml.includes("折射颜色"))
    assert.ok(shallowMatHtml.includes("散射颜色"))
    assert.ok(shallowMatHtml.includes("最大透明深度"))
    assert.ok(shallowMatHtml.includes("贴合法线贴图"))
    assert.equal(shallowMatHtml.includes("动画速度"), false, "浅水模拟材质 must NOT leak 法线>动画速度")
    assert.equal(shallowMatHtml.includes("水流方向"), false, "浅水模拟材质 must NOT leak 法线>水流方向")
    assert.equal(shallowMatHtml.includes("波形种类"), false)
    assert.equal(shallowMatHtml.includes("波浪强度"), false)

    // 4. All 地表 per-node floating canvas toolbars (`编辑`, `添加出水点`, `截取地形`, `地形雕塑` vs `材质绘制`)
    const lakeIdleToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: lake.res.rootNode.id },
      }),
    )
    assert.ok(lakeIdleToolbarHtml.includes("编辑"), "湖泊 idle toolbar must show 编辑")
    assert.equal(lakeIdleToolbarHtml.includes("保持不变"), false)

    const riverToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        surfaceAuthoring: river.res.surfaceAuthoring,
      }),
    )
    assert.ok(riverToolbarHtml.includes('data-river-mode="position"'))
    assert.ok(riverToolbarHtml.includes('data-river-mode="scaling"'))

    const brushWaterToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "material", id: brush.res.rootNode.materialId! },
      }),
    )
    assert.ok(brushWaterToolbarHtml.includes("截取地形"), "水体材质 toolbar must show 截取地形")
    assert.equal(brushWaterToolbarHtml.includes("地形雕塑"), false)

    const brushGrassToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: brushGrassLayer.id },
      }),
    )
    assert.ok(brushGrassToolbarHtml.includes("截取地形"), "材质笔刷>草地 toolbar must show 截取地形")
    assert.equal(brushGrassToolbarHtml.includes("地形雕塑"), false)
    assert.equal(brushGrassToolbarHtml.includes("导入地形高度图"), false)

    const terrainToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: terrain.res.rootNode.id },
      }),
    )
    assert.ok(terrainToolbarHtml.includes("导入地形高度图"))
    assert.ok(terrainToolbarHtml.includes("地形雕塑"))

    const grassToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: grassLayer.id },
      }),
    )
    assert.ok(grassToolbarHtml.includes("terrain-brush-toolbar"))
    assert.ok(grassToolbarHtml.includes("材质绘制"))
    assert.ok(grassToolbarHtml.includes("笔刷强度"))
    assert.equal(grassToolbarHtml.includes("导入地形高度图"), false)

    // 5. 4-tab InspectorPanel checks (交互 / 数据 / 代码) across all 7 地表 root nodes + 出水点 + 海洋材质
    const editableScene: EditableScene = {
      view: "scene",
      ...doc,
      cuboids: [],
    }
    const renderTab = (
      tab: "interaction" | "data" | "code",
      target: { kind: "node"; id: string } | { kind: "material"; id: string },
    ) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardName: "地表场景",
            scene: editableScene,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer: null,
            resolvedLayers: [],
            activeTab: tab,
            onTabChange: noop,
            boards: [],
            stateMode: "default",
            onStateModeChange: noop,
            grid: false,
            onGridChange: noop,
            rulers: false,
            onRulersChange: noop,
            onSelectBoard: noop,
            onUpdateSettings: noop,
            onBackgroundChange: noop,
            isTwinEditMode: true,
            selectedTwinTarget: target,
            onUpdateLayer: noop,
            onUpdateTwinScene: noop,
          }),
        ),
      )

    const surfaceRootChecks: Array<{ node: (typeof nodes)[number]; title: string }> = [
      { node: ocean.res.rootNode, title: "海洋" },
      { node: lake.res.rootNode, title: "湖泊" },
      { node: pool.res.rootNode, title: "泳池" },
      { node: river.res.rootNode, title: "河流" },
      { node: shallow.res.rootNode, title: "浅水模拟" },
      { node: brush.res.rootNode, title: "材质笔刷" },
      { node: terrain.res.rootNode, title: "地形" },
      { node: producer, title: "出水点" },
    ]

    for (const { node, title } of surfaceRootChecks) {
      assert.equal(isFrustumTriggerAllowedForNode(node), true, `${title} must allow frustum triggers`)
      const dataHtml = renderTab("data", { kind: "node", id: node.id })
      assert.ok(dataHtml.includes("联动字段绑定"), `${title} data tab missing 联动字段绑定`)
      assert.ok(dataHtml.includes("联动字段"), `${title} data tab missing 联动字段`)
      assert.ok(dataHtml.includes("联动值"), `${title} data tab missing 联动值`)
      assert.ok(dataHtml.includes("数据联动"), `${title} data tab missing 数据联动`)
      assert.ok(dataHtml.includes("数据筛选"), `${title} data tab missing 数据筛选`)
      assert.ok(dataHtml.includes("看板公共数据"), `${title} data tab missing 看板公共数据`)
      assert.ok(dataHtml.includes("组件自有数据"), `${title} data tab missing 组件自有数据`)

      const codeHtml = renderTab("code", { kind: "node", id: node.id })
      assert.ok(codeHtml.includes(`>${title}</dd>`), `${title} code tab missing display title`)
      assert.ok(codeHtml.includes("4.7.14"), `${title} code tab missing 4.7.14`)
      assert.ok(codeHtml.includes("mesh数量"), `${title} code tab missing mesh数量`)
    }

    // 浅水模拟 unique trigger + 更新次数 in Code tab
    const shallowTriggers = getTwin3dTriggerOptions(shallow.res.rootNode, nodes, {
      kind: "node",
      id: shallow.res.rootNode.id,
    })
    assert.ok(
      shallowTriggers.some((t) => t.value === "shallowWaterUpdate" && t.label === "浅水模拟更新"),
      "浅水模拟 must expose 浅水模拟更新 trigger",
    )
    const shallowCodeHtml = renderTab("code", { kind: "node", id: shallow.res.rootNode.id })
    assert.ok(shallowCodeHtml.includes("更新次数"), "浅水模拟 code tab must display 更新次数")

    // 海洋材质 data tab shows 数据联动/数据筛选/看板公共数据 without 联动字段绑定
    const oceanMatDataHtml = renderTab("data", {
      kind: "material",
      id: ocean.res.rootNode.materialId!,
    })
    assert.equal(oceanMatDataHtml.includes("联动字段绑定"), false)
    assert.ok(oceanMatDataHtml.includes("数据联动"))
    assert.ok(oceanMatDataHtml.includes("数据筛选"))
    assert.ok(oceanMatDataHtml.includes("看板公共数据"))
  })

  it("enforces local producer coords, hidden/deleted producer resync, self-mode XYZ offset, terrain layer sculpting, unused surface proxy cleanup & shallowWaterUpdate interaction dispatch", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    const baseDoc = makeEmptyTwinDoc()

    // 1. Shallow water placed at non-origin [40, 0, 30] spawns parent-local 出水点 at [0, 1, 0]
    const swPreset = byId.get("3d-shallow-water")!
    const swRes = buildTwinSurfaceCreationResult<TwinLegacyCuboid>({
      sceneNodes: baseDoc.nodes ?? [],
      sceneMaterials: baseDoc.materials ?? [],
      sceneCuboids: baseDoc.cuboids ?? [],
      preset: swPreset,
      layerId: "layer-sw-off",
      layerSize: [...swPreset.defaultSize3D],
      center: [40, 0, 30],
      interactiveClick: true,
      makeId: () => `sw-${testSeq++}`,
      buildLayer: ({ id, name, center, size }) => ({
        id,
        name,
        category: "3d",
        presetId: swPreset.id,
        center,
        size,
        color: [...swPreset.defaultColor],
      }),
    })
    let doc: TwinSceneDocument = {
      ...baseDoc,
      cuboids: [swRes.layer],
      nodes: swRes.routedNodes,
      materials: [...swRes.newMaterials],
    }
    const producer = doc.nodes!.find((n) => n.props?.kitPieceType === "water-producer")!
    assert.deepEqual(producer.position, [0, 1, 0])
    const outflows0 = doc.nodes!.find((n) => n.id === swRes.rootNode.id)?.props
      ?.outflowPoints as Array<{ position: number[] }>
    assert.deepEqual(outflows0?.[0]?.position, [0, 1, 0])

    // Appending 2nd producer also uses parent-local coordinates, not world center + offset
    const appended = appendShallowWaterProducer(doc, swRes.rootNode.id, () => "p-local-2")
    doc = appended.nextScene
    const producer2 = doc.nodes!.find((n) => n.id === appended.createdProducerId)!
    assert.deepEqual(producer2.position, [3, 1, 0])

    // Hiding producer 1 removes it from active outflowPoints on resync
    doc = {
      ...doc,
      nodes: doc.nodes!.map((n) =>
        n.id === producer.id ? { ...n, visible: false, props: { ...n.props, enable: false } } : n,
      ),
    }
    doc = resyncShallowWaterOutflowPoints(doc, swRes.rootNode.id)
    const outflowsHidden = doc.nodes!.find((n) => n.id === swRes.rootNode.id)?.props
      ?.outflowPoints as Array<{ position: number[] }>
    assert.equal(outflowsHidden.length, 1)
    assert.deepEqual(outflowsHidden[0]?.position, [3, 1, 0])

    // Deleting remaining producer clears outflowPoints completely
    doc = {
      ...doc,
      nodes: doc.nodes!.filter((n) => n.id !== producer2.id),
    }
    doc = resyncShallowWaterOutflowPoints(doc, swRes.rootNode.id)
    const outflowsAfterDelete = doc.nodes!.find((n) => n.id === swRes.rootNode.id)?.props
      ?.outflowPoints as unknown[]
    assert.equal(outflowsAfterDelete.length, 0)

    // 2. Self-mode surface authoring honors non-zero offset X & Z alongside Y
    const lake = insertSurface(doc, byId.get("3d-water-lake")!, { interactiveClick: true })
    doc = lake.doc
    let lakeAuth = appendSurfaceAuthoringPoint(lake.res.surfaceAuthoring!, [10, 0, 10])
    lakeAuth = appendSurfaceAuthoringPoint(lakeAuth, [30, 0, 10])
    lakeAuth = appendSurfaceAuthoringPoint(lakeAuth, [20, 0, 30])
    const selfWithOffset = validateAndCommitSurfaceAuthoring(doc, {
      ...lakeAuth,
      offset: [5, 0.5, -3],
      centerMode: "self",
    })
    assert.equal(selfWithOffset.ok, true)
    if (selfWithOffset.ok) {
      const committed = selfWithOffset.nextScene.nodes?.find((n) => n.id === lake.res.rootNode.id)
      assert.equal(committed?.position?.[0], 25)
      assert.equal(committed?.position?.[1], 0.5)
      assert.ok(Math.abs((committed?.position?.[2] ?? 0) - (50 / 3 - 3)) < 1e-6)
    }

    // 3. Terrain material layer (`草地`) activates ancestor terrain sculpting & unused terrain proxy material becomes removable after cascade delete
    const terrain = insertSurface(doc, byId.get("3d-procedural-terrain")!, {
      terrainConfig: { width: 1000, height: 1000, subdivisions: 100 },
    })
    doc = terrain.doc
    const terrainProxy = doc.nodes!.find(
      (n) => n.parentId === terrain.res.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const grassLayer = doc.nodes!.find((n) => n.parentId === terrainProxy.id && n.name === "草地")!
    const terrainMat = doc.materials!.find((m) => m.id === terrain.res.rootNode.materialId)!
    assert.equal(isMaterialRemovable(terrainMat, doc.nodes), false)
    const clonedMat = cloneIndependentMaterialForNode(doc.materials!, terrainMat, "mat-cloned-terrain")
    assert.equal(isMaterialRemovable(clonedMat, doc.nodes), true)

    const editableTerrainScene: EditableScene = {
      view: "scene",
      ...doc,
      cuboids: [],
      nodes: doc.nodes!.map((n) =>
        n.id === grassLayer.id
          ? {
              ...n,
              props: {
                ...n.props,
                brushActive: true,
                brushShape: "square",
                brushSize: 80,
                brushStrength: 2,
                brushSoftness: 0.4,
              },
            }
          : n,
      ),
    }
    const brushTarget = resolveActiveTwinBrushTarget(
      editableTerrainScene,
      true,
      { kind: "node", id: grassLayer.id },
      [],
    )
    assert.equal(brushTarget?.brushKind, "terrainSculpt")
    assert.equal(brushTarget?.nodeId, terrain.res.rootNode.id)
    assert.equal(brushTarget?.brushPropsNodeId, grassLayer.id)
    const sculpted = applyTwinBrushPaintToScene(
      editableTerrainScene,
      brushTarget!,
      [15, 0, -10],
      [[15, 0, -10]],
    )
    const sculptedTerrain = sculpted.nodes?.find((n) => n.id === terrain.res.rootNode.id)
    const stamps = sculptedTerrain?.props?.sculptStamps as number[]
    assert.ok(Array.isArray(stamps) && stamps.length === 6)
    assert.equal(stamps[0], 15)
    assert.equal(stamps[1], -10)
    assert.equal(stamps[2], 40)
    assert.equal(stamps[5], 1) // square shape from 草地 brush toolbar

    const afterTerrainDelete = removeTwinNodesCascade(doc.nodes, [terrain.res.rootNode.id])
    assert.equal(
      isMaterialRemovable(terrainMat, afterTerrainDelete.nodes),
      true,
      "unused terrain proxy material must become removable for 清理未使用材质 after deleting terrain",
    )

    // 4. shallowWaterUpdate DTEV event dispatches dt:shallow-water-update & fires bound interaction rule
    const dispatchedWindowEvents: Array<{ name: string; detail: unknown }> = []
    const updatedParams: Array<{ key: string; value: string }> = []
    const interactionScene: EditableScene = {
      view: "scene",
      ...doc,
      cuboids: [],
      interactions: [
        {
          id: "rule-sw-upd",
          name: "浅水步进计数",
          enabled: true,
          trigger: "shallowWaterUpdate",
          targetNodeId: swRes.rootNode.id,
          action: "update-param",
          target: "sw_step",
          actionPayload: "sw_step=stepped",
          delayMs: 0,
        },
      ],
    }
    dispatchEditorViewport3dDtevEvent(
      {
        type: "shallowWaterUpdate",
        layerId: "",
        nodeId: swRes.rootNode.id,
        updateCount: 24,
      },
      {
        scene: interactionScene,
        isBoard: false,
        dispatchWindowEvent: (name, detail) => dispatchedWindowEvents.push({ name, detail }),
        onUpdateParam: (key, value) => updatedParams.push({ key, value }),
      },
    )
    assert.equal(dispatchedWindowEvents.length, 1)
    assert.equal(dispatchedWindowEvents[0]?.name, "dt:shallow-water-update")
    assert.deepEqual(updatedParams, [{ key: "sw_step", value: "stepped" }])
  })

  it("wires camera-frustum-check on surface/producer nodes, strips leaked legacy sections on terrain-material-layer and non-assignable surface nodes, and routes shallowWaterUpdate in /publish/ & embedded boards", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    let doc = makeEmptyTwinDoc()

    const ocean = insertSurface(doc, byId.get("3d-water-ocean")!)
    doc = ocean.doc
    const lake = insertSurface(doc, byId.get("3d-water-lake")!, { interactiveClick: true })
    doc = lake.doc
    const pool = insertSurface(doc, byId.get("3d-water-pool")!, { interactiveClick: true })
    doc = pool.doc
    const river = insertSurface(doc, byId.get("3d-water-river")!, { interactiveClick: true })
    doc = river.doc
    const shallow = insertSurface(doc, byId.get("3d-shallow-water")!)
    doc = shallow.doc
    const brush = insertSurface(doc, byId.get("3d-material-brush")!)
    doc = brush.doc
    const terrain = insertSurface(doc, byId.get("3d-procedural-terrain")!, {
      terrainConfig: { width: 1000, height: 1000, subdivisions: 100 },
    })
    doc = terrain.doc

    const nodes = doc.nodes ?? []
    const producer = nodes.find((n) => n.props?.kitPieceType === "water-producer")!
    const terrainProxy = nodes.find(
      (n) => n.parentId === terrain.res.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const grassLayer = nodes.find(
      (n) => n.parentId === terrainProxy.id && n.name === "草地",
    )!
    const soilLayer = nodes.find(
      (n) => n.parentId === terrainProxy.id && n.name === "土地",
    )!

    // 1. camera-frustum-check round-trip succeeds on all allowed surface + producer + model-piece nodes, stays false on plain gltfModel
    for (const node of [
      ocean.res.rootNode,
      lake.res.rootNode,
      pool.res.rootNode,
      river.res.rootNode,
      shallow.res.rootNode,
      brush.res.rootNode,
      terrain.res.rootNode,
      producer,
    ]) {
      const patched = applyNodeSchemaOptionPatch(node, "camera-frustum-check", true)
      assert.equal(patched.frustumCheck, true, `${node.name} must persist frustumCheck=true`)
      assert.equal(
        twinNodeToSchemaOptions(patched)["camera-frustum-check"],
        true,
        `${node.name} must read camera-frustum-check=true`,
      )
      const disabled = applyNodeSchemaOptionPatch(patched, "camera-frustum-check", false)
      assert.equal(disabled.frustumCheck, false)
      assert.equal(twinNodeToSchemaOptions(disabled)["camera-frustum-check"], false)
    }
    const plainGltf = applyNodeSchemaOptionPatch(
      { id: "gltf-plain", name: "普通GLTF", kind: "gltfModel", visible: true },
      "camera-frustum-check",
      true,
    )
    assert.equal(plainGltf.frustumCheck, false)
    assert.equal(twinNodeToSchemaOptions(plainGltf)["camera-frustum-check"], false)

    // 2. terrain-material-layer (草地/土地) inspector renders ONLY 基本设置 (基础贴图/法线贴图/UV缩放) with zero leaked legacy sections
    const renderInspector = (nodeId: string) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: doc,
            selectedTarget: { kind: "node", id: nodeId },
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
          }),
        ),
      )

    for (const layerNode of [grassLayer, soilLayer]) {
      const html = renderInspector(layerNode.id)
      assert.ok(html.includes("基本设置"), `${layerNode.name} must render 基本设置`)
      assert.ok(html.includes("基础贴图"), `${layerNode.name} must render 基础贴图`)
      assert.ok(html.includes("法线贴图"), `${layerNode.name} must render 法线贴图`)
      assert.ok(html.includes("UV缩放"), `${layerNode.name} must render UV缩放`)
      assert.equal(
        html.includes("/builtin://"),
        false,
        `${layerNode.name} must NOT corrupt builtin:// URI with a leading slash`,
      )
      assert.ok(
        html.includes('value="builtin://terrain-'),
        `${layerNode.name} must display clean builtin://terrain-* URI`,
      )
      for (const leaked of [
        "基本属性",
        "显示组件",
        "锁定组件",
        "位置与尺寸",
        "GIS 经纬度定位",
        "材质与外观",
        "绑定材质",
        "启用物理仿真",
      ]) {
        assert.equal(
          html.includes(leaked),
          false,
          `${layerNode.name} must NOT leak legacy section/field "${leaked}"`,
        )
      }
    }
    assert.equal(kitFileUrl("builtin://terrain-grass"), "builtin://terrain-grass")
    assert.equal(kitFileUrl("builtin://terrain-land-normal"), "builtin://terrain-land-normal")

    // 3. All 地表 nodes render native ShanHaiBi sections (基础设置/变换) with ZERO leaked legacy sections (基本属性/位置与尺寸/材质与外观)
    for (const surfaceNode of [
      ocean.res.rootNode,
      lake.res.rootNode,
      pool.res.rootNode,
      river.res.rootNode,
      shallow.res.rootNode,
      brush.res.rootNode,
      terrain.res.rootNode,
      producer,
    ]) {
      const html = renderInspector(surfaceNode.id)
      for (const leaked of [
        "基本属性",
        "位置与尺寸",
        "材质与外观",
        "绑定材质",
        "GIS 经纬度定位",
      ]) {
        assert.equal(
          html.includes(leaked),
          false,
          `${surfaceNode.name} must NOT expose legacy "${leaked}"`,
        )
      }
      assert.ok(html.includes("变换"), `${surfaceNode.name} must expose native ShanHaiBi 变换 section`)
    }

    // 3b. Surface spatial entries expose check-frustum-camera (检测相机) when camera-frustum-check=true,
    //     and sync always-render / room aliases + resolveTwinFrustumCheckChecked
    for (const schemaName of ["water", "shallow-water", "terrain", "material-brush"] as const) {
      const defs = kitPieceOptionDefinitionsFor(schemaName)
      const defsMap = new Map(defs.map((d) => [d.key, d]))
      const camDef = defs.find((d) => d.key === "check-frustum-camera")
      assert.ok(camDef, `${schemaName} must define check-frustum-camera (检测相机)`)
      assert.equal(isKitOptionVisible(camDef!, { "camera-frustum-check": false }, defsMap), false)
      assert.equal(isKitOptionVisible(camDef!, { "camera-frustum-check": true }, defsMap), true)
    }
    const oceanAlways = applyNodeSchemaOptionPatch(ocean.res.rootNode, "always-render", true)
    assert.equal(oceanAlways.props?.["always-render"], true)
    assert.equal(oceanAlways.props?.["always-select-as-active-mesh"], true)
    assert.equal(oceanAlways.props?.disableFrustumCulling, true)
    const oceanRoom = applyNodeSchemaOptionPatch(oceanAlways, "room", true)
    assert.equal(oceanRoom.props?.room, true)
    assert.equal(oceanRoom.props?.["camera-enter-check"], true)
    assert.equal(
      resolveTwinFrustumCheckChecked({
        frustumCheck: false,
        props: { "camera-frustum-check": true },
      }),
      true,
    )

    // 4. Published runtime (/publish/) dispatches shallowWaterUpdate + dt:shallow-water-update & embedded board EditorViewport resolves nodeId when layerId=""
    const swEvt = {
      type: "shallowWaterUpdate" as const,
      layerId: "",
      nodeId: shallow.res.rootNode.id,
      updateCount: 37,
    }
    assert.equal(isTwin3dDtevEvent(swEvt), true)
    const publishedWindowEvents: Array<{ name: string; detail: unknown }> = []
    const publishedMatchedRules: Array<{ ruleId: string; updateCount?: number }> = []
    const embeddedTwinScene: TwinSceneDocument = {
      ...doc,
      interactions: [
        {
          id: "pub-sw-rule",
          name: "发布态浅水更新",
          enabled: true,
          trigger: "shallowWaterUpdate",
          targetNodeId: shallow.res.rootNode.id,
          action: "update-param",
          target: "pub_sw",
          actionPayload: "pub_sw=ok",
          delayMs: 0,
        },
      ],
    }
    const dispatchPublished = createPublished3dDtevDispatcher({
      getSceneContext: () => ({
        twinScene: embeddedTwinScene,
        unstrippedLayer: undefined,
        layerRows: [],
      }),
      runLayerRules: noop,
      runTwinRule: (rule, payload) => {
        publishedMatchedRules.push({
          ruleId: rule.id,
          updateCount: Number((payload.row as Record<string, unknown> | undefined)?.updateCount),
        })
      },
      controlPopup: noop,
      dispatchWindowEvent: (name, detail) => publishedWindowEvents.push({ name, detail }),
    })
    const pubResult = dispatchPublished(swEvt)
    assert.equal(pubResult.matchedTwinRules, 1)
    assert.deepEqual(publishedMatchedRules, [{ ruleId: "pub-sw-rule", updateCount: 37 }])
    assert.equal(publishedWindowEvents[0]?.name, "dt:shallow-water-update")

    // Embedded 2D board with empty layerId="" resolves embedded cuboid twinScene by nodeId
    const embeddedBoardScene: EditableScene = {
      view: "board",
      cuboids: [
        {
          id: "layer-3d-embed",
          name: "3D场景",
          category: "3d",
          presetId: "3d-twin-scene",
          center: [0, 0, 0],
          size: [800, 600, 1],
          color: [0.1, 0.2, 0.3],
          twinScene: { ...embeddedTwinScene, cuboids: [] },
        },
      ],
    }
    const embeddedParams: Array<{ key: string; value: string }> = []
    dispatchEditorViewport3dDtevEvent(swEvt, {
      scene: embeddedBoardScene,
      isBoard: true,
      dispatchWindowEvent: noop,
      onUpdateParam: (key, value) => embeddedParams.push({ key, value }),
    })
    assert.deepEqual(embeddedParams, [{ key: "pub_sw", value: "ok" }])
  })

  it("supports top-left 偏移 / 物体中心 (保持不变/世界中心/自身) / 取消 / 完成 & 编辑 toolbar for 多边形平面", () => {
    const polyLayerId = "layer-poly-1"
    const polyNodeId = "node-poly-1"
    const polyScene: EditableScene = {
      view: "scene",
      cuboids: [
        {
          id: polyLayerId,
          name: "多边形平面",
          category: "3d",
          presetId: "3d-primitive-polygon-plane",
          center: [0, 0, 0],
          size: [3, 0.1, 3],
          color: [0.24, 0.62, 0.84],
          nodeKind: "primitive",
          nodeExt: { shape: "polygonPlane", points: [] },
        },
      ],
      nodes: [
        {
          id: polyNodeId,
          name: "多边形平面",
          kind: "primitive",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            shape: "polygonPlane",
            sourceLayerId: polyLayerId,
            points: [],
          },
        },
      ],
    }

    // 1. Idle state renders top-left `编辑` button
    const idleHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: polyScene,
        selectedTwinTarget: { kind: "node", id: polyNodeId },
      }),
    )
    assert.ok(idleHtml.includes('aria-label="编辑"'))
    assert.ok(idleHtml.includes("编辑"))

    // 2. Active authoring state renders `偏移 [0][1][0]`, `物体中心 [保持不变]`, `取消`, `完成`
    let state: SurfaceAuthoringState = {
      nodeId: polyNodeId,
      layerId: polyLayerId,
      waterKind: "polygonPlane",
      minPoints: 3,
      offset: [0, 1, 0],
      centerMode: "keep",
      draftPoints: [],
    }
    const authoringHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: polyScene,
        selectedTwinTarget: { kind: "node", id: polyNodeId },
        surfaceAuthoring: state,
      }),
    )
    assert.ok(authoringHtml.includes('aria-label="多边形平面点位绘制控制"'))
    assert.ok(authoringHtml.includes("偏移"))
    assert.ok(authoringHtml.includes("物体中心"))
    assert.ok(authoringHtml.includes("保持不变"))
    assert.ok(authoringHtml.includes("取消"))
    assert.ok(authoringHtml.includes("完成"))

    // 3. < 3 points fails with exact ShanHaiBi message `至少需要3个点`
    state = appendSurfaceAuthoringPoint(state, [0, 0, 0])
    state = appendSurfaceAuthoringPoint(state, [4, 0, 0])
    const tooFew = validateAndCommitSurfaceAuthoring(polyScene, state)
    assert.equal(tooFew.ok, false)
    if (!tooFew.ok) {
      assert.equal(tooFew.error, "至少需要3个点")
    }

    // 4. >= 3 points commits across all 3 `物体中心` modes: keep / world / self
    state = appendSurfaceAuthoringPoint(state, [4, 0, 6])
    state = appendSurfaceAuthoringPoint(state, [0, 0, 6])

    const keepRes = validateAndCommitSurfaceAuthoring(polyScene, {
      ...state,
      offset: [0, 1, 0],
      centerMode: "keep",
    })
    assert.equal(keepRes.ok, true)
    if (keepRes.ok) {
      const n = keepRes.nextScene.nodes![0]!
      assert.deepEqual(n.position, [0, 1, 0])
      assert.equal(n.props?.centerMode, "keep")
      assert.equal(Array.isArray(n.props?.points) ? n.props.points.length : 0, 4)
      assert.equal(Array.isArray(n.props?.polygonPoints) ? n.props.polygonPoints.length : 0, 4)
      assert.equal(typeof n.props?.["polygon-points"], "string")
    }

    const selfRes = validateAndCommitSurfaceAuthoring(polyScene, {
      ...state,
      offset: [1, 2, -1],
      centerMode: "self",
    })
    assert.equal(selfRes.ok, true)
    if (selfRes.ok) {
      const n = selfRes.nextScene.nodes![0]!
      assert.deepEqual(n.position, [3, 2, 2])
      assert.deepEqual(n.props?.points, [
        [-2, 0, -3],
        [2, 0, -3],
        [2, 0, 3],
        [-2, 0, 3],
      ])
    }

    const worldRes = validateAndCommitSurfaceAuthoring(polyScene, {
      ...state,
      offset: [1, 2, -1],
      centerMode: "world",
    })
    assert.equal(worldRes.ok, true)
    if (worldRes.ok) {
      const n = worldRes.nextScene.nodes![0]!
      assert.deepEqual(n.position, [0, 0, 0])
      assert.deepEqual(n.props?.points, [
        [1, 2, -1],
        [5, 2, -1],
        [5, 2, 5],
        [1, 2, 5],
      ])
    }
  })

  it("enforces 1:1 v4.7.14 物理仿真, 面板详情, water/proxy material filtering, and builtin://water-bump DTCD roundtrip", () => {
    let doc = makeEmptyTwinDoc()
    const addPreset = (id: string) => {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === id)
      assert.ok(preset, `missing preset ${id}`)
      const inserted = insertSurface(doc, preset)
      doc = inserted.doc
      return inserted.res
    }

    const ocean = addPreset("3d-water-ocean")
    const lake = addPreset("3d-water-lake")
    const pool = addPreset("3d-water-pool")
    const river = addPreset("3d-water-river")
    const shallow = addPreset("3d-shallow-water")
    const brush = addPreset("3d-material-brush")
    const terrain = addPreset("3d-procedural-terrain")

    const producer = doc.nodes!.find((n) => n.props?.kitPieceType === "water-producer")!
    const brushNonWaterProxy = doc.nodes!.find(
      (n) => n.parentId === brush.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const terrainProxy = doc.nodes!.find(
      (n) => n.parentId === terrain.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    assert.ok(producer && brushNonWaterProxy && terrainProxy)

    const renderTarget = (target: { kind: "node" | "material"; id: string }, sceneDoc = doc) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: sceneDoc,
            selectedTarget: target,
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
          }),
        ),
      )

    // 1. All 7 地表 root items are physics-capable and expose full 5-option 物理仿真 + 查看面板详情 (without 标记为房间)
    const rootNodes = [
      { node: ocean.rootNode, expectedSubtitle: "海洋 | v4.7.14", hasPanel: true },
      { node: lake.rootNode, expectedSubtitle: "湖泊 | v4.7.14", hasPanel: true },
      { node: pool.rootNode, expectedSubtitle: "泳池 | v4.7.14", hasPanel: true },
      { node: river.rootNode, expectedSubtitle: "河流 | v4.7.14", hasPanel: true },
      { node: shallow.rootNode, expectedSubtitle: "浅水模拟 | v4.7.14", hasPanel: false },
      { node: brush.rootNode, expectedSubtitle: "材质笔刷 | v4.7.14", hasPanel: true },
      { node: terrain.rootNode, expectedSubtitle: "地形 | v4.7.14", hasPanel: true },
    ]
    for (const { node, expectedSubtitle, hasPanel } of rootNodes) {
      assert.equal(isPhysicsCapableGw(node), true, `${node.name} must be physics-capable`)
      const html = renderTarget({ kind: "node", id: node.id })
      assert.ok(html.includes(expectedSubtitle), `${node.name} subtitle must be "${expectedSubtitle}"`)
      assert.ok(html.includes("物理仿真"), `${node.name} must render 物理仿真 section`)
      assert.ok(html.includes("启用物理仿真"), `${node.name} must render 启用物理仿真 toggle`)
      assert.equal(html.includes("标记为房间"), false, `${node.name} must NOT leak 标记为房间`)
      if (hasPanel) {
        assert.ok(html.includes("面板"), `${node.name} must render 面板 section`)
        const panelOnDoc: TwinSceneDocument = {
          ...doc,
          nodes: doc.nodes!.map((n) =>
            n.id === node.id ? applyNodeSchemaOptionPatch(n, "panel-enable", true) : n,
          ),
        }
        const panelOnHtml = renderTarget({ kind: "node", id: node.id }, panelOnDoc)
        assert.ok(
          panelOnHtml.includes("查看面板详情"),
          `${node.name} must render 查看面板详情 when panel-enable=true`,
        )
      }
    }

    // 1b. Physics conditional sub-options (是否动态/禁用同步/质量/形状) become visible when enable-physics=true
    for (const schemaName of ["water", "shallow-water", "water-producer", "terrain", "material-brush"] as const) {
      const defs = kitPieceOptionDefinitionsFor(schemaName)
      const defsMap = new Map(defs.map((d) => [d.key, d]))
      for (const physKey of ["dynamic", "disable-sync", "mass", "shape"] as const) {
        const def = defsMap.get(physKey)
        assert.ok(def, `${schemaName} must define physics option "${physKey}"`)
        assert.equal(isKitOptionVisible(def!, { "enable-physics": false }, defsMap), false)
        assert.equal(isKitOptionVisible(def!, { "enable-physics": true }, defsMap), true)
      }
    }

    // 1c. 浅水模拟 renders explicit 开始模拟 + 暂停模拟 + 重置模拟 + 截取GIS深度 buttons
    const shallowHtml = renderTarget({ kind: "node", id: shallow.rootNode.id })
    for (const btnLabel of ["开始模拟", "暂停模拟", "重置模拟", "截取GIS深度"]) {
      assert.ok(shallowHtml.includes(btnLabel), `浅水模拟 must render "${btnLabel}" button`)
    }

    // 2. Water materials (海洋/湖泊/泳池/河流) render ONLY 基础设置 + 反射 + 调试 with force-depth-write-when-reflect=true
    for (const matId of [
      ocean.rootNode.materialId!,
      lake.rootNode.materialId!,
      pool.rootNode.materialId!,
      river.rootNode.materialId!,
    ]) {
      const mat = doc.materials!.find((m) => m.id === matId)!
      assert.equal(mat.props?.["force-depth-write-when-reflect"], true, `${mat.name} must default 强制被反射 ON`)
      const html = renderTarget({ kind: "material", id: matId })
      assert.ok(html.includes("基础设置"), `${mat.name} must render 基础设置`)
      assert.ok(html.includes("反射"), `${mat.name} must render 反射`)
      assert.ok(html.includes("强制被反射"), `${mat.name} must render 强制被反射`)
      assert.ok(html.includes("调试"), `${mat.name} must render 调试`)
      assert.ok(html.includes("显示线框"), `${mat.name} must render 显示线框`)
      for (const leaked of [
        ">基础色<",
        ">粗糙/金属<",
        ">法线<",
        ">发光<",
        ">光照<",
        ">透明度<",
        "水深对alpha影响参数",
        "透明模式",
        ">次表面<",
        ">深度<",
        "深度偏移",
        "折射率IOR",
        "切换成内置材质",
      ]) {
        assert.equal(
          html.includes(leaked),
          false,
          `${mat.name} (gerstner) must NOT leak PBR section/field "${leaked}"`,
        )
      }
    }

    // 3. 材质笔刷 > 水体材质 (normalMap) defaults to builtin://water-bump & banksideFoamStrength=0.5 and roundtrips DTCD
    const brushWaterMat = doc.materials!.find((m) => m.id === brush.rootNode.materialId)!
    assert.equal(brushWaterMat.water?.waveshapeType, "normalMap")
    assert.equal(brushWaterMat.water?.banksideFoamStrength, 0.5)
    assert.equal(brushWaterMat.pbr?.normalTextureUrl, "builtin://water-bump")
    assert.equal(brushWaterMat.props?.["force-depth-write-when-reflect"], true)
    assert.equal(isBuiltinEngineResourceUri("builtin://water-bump"), true)
    assert.equal(kitFileUrl("builtin://water-bump"), "builtin://water-bump")
    const brushWaterHtml = renderTarget({ kind: "material", id: brushWaterMat.id })
    assert.ok(brushWaterHtml.includes("法线"), "材质笔刷>水体材质 (normalMap) must render 法线 section")
    assert.ok(
      brushWaterHtml.includes("builtin://water-bump"),
      "材质笔刷>水体材质 must expose builtin://water-bump normal map",
    )
    assert.ok(
      brushWaterHtml.indexOf(">基础设置<") < brushWaterHtml.indexOf(">法线<") &&
        brushWaterHtml.indexOf(">法线<") < brushWaterHtml.indexOf(">反射<") &&
        brushWaterHtml.indexOf(">反射<") < brushWaterHtml.indexOf(">调试<"),
      "surface water material sections must follow exact ShanHaiBi order: 基础设置 -> 法线 -> 反射 -> 调试",
    )
    assert.equal(brushWaterHtml.includes("基础色"), false)
    assert.equal(brushWaterHtml.includes("折射率IOR"), false)

    const { snapshot: dtcdBytes, mediaUrls } = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "55555555-5555-4555-8555-555555555555",
        name: "Surface WaterBump DTCD",
        settings: DEFAULT_BOARD_SETTINGS,
        scene: {
          view: "scene",
          schemaVersion: 2,
          sceneSettings: doc.sceneSettings,
          sky: doc.sky,
          cameras: doc.cameras,
          materials: doc.materials,
          nodes: doc.nodes,
          cuboids: [],
        },
      },
    })
    assert.equal(
      mediaUrls.has("builtin://water-bump"),
      false,
      "builtin://water-bump must NOT be queued as an external HTTP media fetch",
    )
    const decoded = decodeCanvasDocumentToBoard(dtcdBytes)
    const rtBrushMat = decoded?.scene.materials?.find((m) => m.id === brushWaterMat.id)
    assert.equal(rtBrushMat?.pbr?.normalTextureUrl, "builtin://water-bump")
    assert.equal(rtBrushMat?.water?.waveshapeType, "normalMap")

    // 4. 浅水模拟材质 renders 基础设置 (开启白沫/折射颜色/散射颜色/最大透明深度) + 反射 + 调试 with zero leaked PBR sections
    const shallowMat = doc.materials!.find((m) => m.id === shallow.rootNode.materialId)!
    const shallowMatHtml = renderTarget({ kind: "material", id: shallowMat.id })
    assert.ok(shallowMatHtml.includes("开启白沫"))
    assert.ok(shallowMatHtml.includes("折射颜色"))
    assert.ok(shallowMatHtml.includes("散射颜色"))
    assert.ok(shallowMatHtml.includes("最大透明深度"))
    assert.ok(shallowMatHtml.includes("反射"))
    assert.ok(shallowMatHtml.includes("显示线框"))
    for (const leaked of [
      ">基础色<",
      ">粗糙/金属<",
      ">发光<",
      ">光照<",
      ">透明度<",
      "水深对alpha影响参数",
      ">次表面<",
      ">深度<",
      "折射率IOR",
      "切换成内置材质",
    ]) {
      assert.equal(shallowMatHtml.includes(leaked), false, `浅水模拟材质 must NOT leak "${leaked}"`)
    }

    // 5. 非水体材质 & 地形材质 proxy defaults + stripped fields + 添加材质层 button + UV/强度 always visible even when textures empty
    for (const proxyNode of [brushNonWaterProxy, terrainProxy]) {
      const matId = String(proxyNode.props?.proxyMaterialId)
      const mat = doc.materials!.find((m) => m.id === matId)!
      assert.equal(mat.pbr?.emissiveNightOnly, true, `${proxyNode.name} emissiveNightOnly must default true`)
      assert.equal(mat.pbr?.lightmapNightOnly, true, `${proxyNode.name} lightmapNightOnly must default true`)
      assert.equal(mat.props?.["ambient-impact-analytical"], 0, `${proxyNode.name} AO影响所有光照 must default 0`)

      const clearedDoc: TwinSceneDocument = {
        ...doc,
        materials: doc.materials!.map((m) =>
          m.id === matId && m.pbr
            ? { ...m, pbr: { ...m.pbr, albedoTextureUrl: "", normalTextureUrl: "" } }
            : m,
        ),
      }
      const html = renderTarget({ kind: "node", id: proxyNode.id }, clearedDoc)
      assert.ok(html.includes("添加材质层"), `${proxyNode.name} must render 添加材质层 button`)
      assert.ok(html.includes("折射率IOR"), `${proxyNode.name} must render 折射率IOR`)
      assert.ok(html.includes("基础色"), `${proxyNode.name} must render 基础色 even with empty texture`)
      assert.ok(html.includes("法线"), `${proxyNode.name} must render 法线 even with empty texture`)
      assert.ok(html.includes("UV缩放"), `${proxyNode.name} must keep UV缩放 visible`)
      assert.ok(html.includes("UV偏移"), `${proxyNode.name} must keep UV偏移 visible`)
      assert.equal(html.includes("切换成内置材质"), false, `${proxyNode.name} must NOT leak 切换成内置材质`)
      assert.equal(html.includes("使用独立原点"), false, `${proxyNode.name} must NOT leak 使用独立原点`)
    }
  })

  it("enforces 1:1 v4.7.14 地表 folder 4-tab parity, proxy/layer 4 triggers, camera dropdowns, 32-layer cap, and LayerList non-water proxy row parity", () => {
    let doc = makeEmptyTwinDoc()
    doc = {
      ...doc,
      cameras: [
        ...doc.cameras!,
        {
          ...createDefaultTwinCamera(),
          id: "cam-secondary",
          name: "俯瞰相机",
        },
      ],
    }
    const addPreset = (id: string) => {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === id)
      assert.ok(preset)
      const inserted = insertSurface(doc, preset)
      doc = inserted.doc
      return inserted.res
    }

    const ocean = addPreset("3d-water-ocean")
    const brush = addPreset("3d-material-brush")
    const terrain = addPreset("3d-procedural-terrain")

    const surfaceFolder = doc.nodes!.find(
      (n) => n.id === "group-surface" || n.props?.folderRole === "surface",
    )!
    const brushNonWaterProxy = doc.nodes!.find(
      (n) => n.parentId === brush.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const terrainProxy = doc.nodes!.find(
      (n) => n.parentId === terrain.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const terrainGrass = doc.nodes!.find(
      (n) => n.parentId === terrainProxy.id && n.props?.kitPieceType === "terrain-material-layer",
    )!
    const brushGrass = doc.nodes!.find(
      (n) => n.parentId === brushNonWaterProxy.id && n.props?.kitPieceType === "terrain-material-layer",
    )!
    assert.ok(surfaceFolder && brushNonWaterProxy && terrainProxy && terrainGrass && brushGrass)

    // 1. 地表 folder (group-surface) 4-tab parity: 样式=子组件组+基本设置, 交互=4 triggers, 数据=no 联动字段绑定, 代码=子组件组 (no mesh数量)
    const folderStyleHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: doc,
          selectedTarget: { kind: "node", id: surfaceFolder.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(folderStyleHtml.includes("子组件组 | v4.7.14"))
    assert.ok(folderStyleHtml.includes("基本设置"))
    for (const leaked of ["基本属性", "位置与尺寸", "GIS 经纬度定位", "绑定材质"]) {
      assert.equal(folderStyleHtml.includes(leaked), false, `地表 folder must NOT leak "${leaked}"`)
    }

    const editableScene: EditableScene = {
      view: "scene",
      sceneSettings: doc.sceneSettings,
      sky: doc.sky,
      cameras: doc.cameras,
      materials: doc.materials,
      nodes: doc.nodes,
      cuboids: [],
    }
    const renderPanelTab = (tab: "data" | "code", targetId: string) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardName: "地表场景",
            scene: editableScene,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer: null,
            resolvedLayers: [],
            activeTab: tab,
            onTabChange: noop,
            boards: [],
            stateMode: "default",
            onStateModeChange: noop,
            grid: false,
            onGridChange: noop,
            rulers: false,
            onRulersChange: noop,
            onSelectBoard: noop,
            onUpdateSettings: noop,
            onBackgroundChange: noop,
            isTwinEditMode: true,
            selectedTwinTarget: { kind: "node", id: targetId },
            onUpdateLayer: noop,
            onUpdateTwinScene: noop,
          }),
        ),
      )

    const folderDataHtml = renderPanelTab("data", surfaceFolder.id)
    assert.equal(folderDataHtml.includes("联动字段绑定"), false, "地表 folder data tab must NOT show 联动字段绑定")
    const folderCodeHtml = renderPanelTab("code", surfaceFolder.id)
    assert.ok(folderCodeHtml.includes(">子组件组</dd>"), "地表 folder code tab must display 名称=子组件组")
    assert.equal(folderCodeHtml.includes("mesh数量"), false, "地表 folder code tab must NOT show mesh数量")

    // 2. Exact 4 triggers on 地表 folder, 非水体材质, 地形材质, 草地/土地 (no leaked distance/frustum triggers)
    const expectedFourTriggers = ["objectClick", "objectHoverEnter", "objectHoverLeave", "custom-event"]
    for (const node of [surfaceFolder, brushNonWaterProxy, terrainProxy, terrainGrass, brushGrass]) {
      const triggers = getTwin3dTriggerOptions(node, doc.nodes, {
        kind: "node",
        id: node.id,
      }).map((t) => t.value)
      assert.deepEqual(
        triggers,
        expectedFourTriggers,
        `${node.name} must expose exact 4 triggers without leaked distance/frustum triggers`,
      )
    }

    // 3. check-frustum-camera populates scene cameras when camera-frustum-check=true
    const docWithFrustum: TwinSceneDocument = {
      ...doc,
      nodes: doc.nodes!.map((n) =>
        n.id === ocean.rootNode.id ? applyNodeSchemaOptionPatch(n, "camera-frustum-check", true) : n,
      ),
    }
    const oceanFrustumHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: docWithFrustum,
          selectedTarget: { kind: "node", id: ocean.rootNode.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(oceanFrustumHtml.includes("检测相机"))

    // 4. appendTerrainMaterialLayer: works from proxy, layer child, or parent terrain; rejects invalid/non-terrain; enforces 32-layer cap
    const badMissing = appendTerrainMaterialLayer(doc, "non-existent-id")
    assert.equal(badMissing.ok, false)
    const badOcean = appendTerrainMaterialLayer(doc, ocean.rootNode.id)
    assert.equal(badOcean.ok, false)

    let cappedDoc = doc
    const fromLayerChild = appendTerrainMaterialLayer(cappedDoc, terrainGrass.id, {
      makeId: () => `cap-child`,
    })
    assert.equal(fromLayerChild.ok, true)
    if (fromLayerChild.ok) {
      assert.equal(fromLayerChild.containerId, terrainProxy.id)
      cappedDoc = fromLayerChild.nextScene
    }

    const fromTerrainRoot = appendTerrainMaterialLayer(cappedDoc, terrain.rootNode.id, {
      makeId: () => `cap-root`,
    })
    assert.equal(fromTerrainRoot.ok, true)
    if (fromTerrainRoot.ok) {
      cappedDoc = fromTerrainRoot.nextScene
      const created = cappedDoc.nodes!.find((n) => n.id === fromTerrainRoot.createdLayerId)
      assert.equal(created?.name, "材质层 2")
    }

    // Fill remaining slots up to MAX_TERRAIN_MATERIAL_LAYERS (32), starting from 4 (草地, 土地, 材质层, 材质层 2)
    let fillIdx = 4
    while (fillIdx < MAX_TERRAIN_MATERIAL_LAYERS) {
      const idx = fillIdx
      const step = appendTerrainMaterialLayer(cappedDoc, terrainProxy.id, {
        makeId: () => `fill-${idx}`,
      })
      assert.equal(step.ok, true, `layer #${idx + 1} must succeed`)
      if (step.ok) cappedDoc = step.nextScene
      fillIdx += 1
    }
    const overflow = appendTerrainMaterialLayer(cappedDoc, terrainProxy.id, {
      makeId: () => "overflow-33",
    })
    assert.equal(overflow.ok, false, "33rd terrain material layer must be rejected at 32-layer cap")
    if (!overflow.ok) {
      assert.ok(overflow.error.includes("最大材质数量限制"))
    }

    // 5. LayerList SSR: live v4.7.14 hides row-level 隐藏/锁定 on ALL material rows (地形材质 & 非水体材质),
    //    and hides active 地形材质 from top-level 材质 tab while keeping 非水体材质 + water materials visible
    const layerListHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(LayerList, {
          layers: (doc.cuboids ?? []) as never[],
          board: false,
          isTwinEditMode: true,
          twinScene: doc,
          selectedTwinTarget: { kind: "node", id: terrainProxy.id },
          onSelect: noop,
          onUpdate: noop,
          onDuplicate: noop,
          onRemove: noop,
          onMove: noop,
          onSelectTwinTarget: noop,
          onUpdateTwinScene: noop,
          onDeleteTwinTarget: noop,
          onCopyTwinData: noop,
        }),
      ),
    )
    assert.ok(layerListHtml.includes("地表"))
    assert.equal(
      layerListHtml.includes('aria-label="隐藏 地形材质"'),
      false,
      "地形>地形材质 material row must NOT expose row-level 隐藏 toggle (only right-click context menu)",
    )
    assert.equal(
      layerListHtml.includes('aria-label="锁定 地形材质"'),
      false,
      "地形>地形材质 material row must NOT expose row-level 锁定 toggle (only right-click context menu)",
    )
    assert.equal(
      layerListHtml.includes('aria-label="隐藏 非水体材质"'),
      false,
      "材质笔刷>非水体材质 must NOT expose 隐藏 toggle",
    )
    assert.equal(
      layerListHtml.includes('aria-label="锁定 非水体材质"'),
      false,
      "材质笔刷>非水体材质 must NOT expose 锁定 toggle",
    )

    const materialTabHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(LayerList, {
          layers: (doc.cuboids ?? []) as never[],
          board: false,
          isTwinEditMode: true,
          twinSubTab: "material",
          twinScene: doc,
          selectedTwinTarget: { kind: "material", id: ocean.rootNode.materialId! },
          onSelect: noop,
          onUpdate: noop,
          onDuplicate: noop,
          onRemove: noop,
          onMove: noop,
          onSelectTwinTarget: noop,
          onUpdateTwinScene: noop,
          onDeleteTwinTarget: noop,
          onCopyTwinData: noop,
        }),
      ),
    )
    assert.ok(materialTabHtml.includes("海洋材质"), "材质 tab must list 海洋材质")
    assert.ok(materialTabHtml.includes("水体材质"), "材质 tab must list 材质笔刷>水体材质")
    assert.ok(materialTabHtml.includes("非水体材质"), "材质 tab must list 材质笔刷>非水体材质")
    assert.equal(
      materialTabHtml.includes("地形材质"),
      false,
      "材质 tab must hide active 地形>地形材质 (matching live v4.7.14)",
    )

    const terrainMat = doc.materials!.find((m) => m.id === terrain.rootNode.materialId)!
    const nonWaterMat = doc.materials!.find(
      (m) => m.id === String(brushNonWaterProxy.props?.proxyMaterialId),
    )!
    assert.equal(isHiddenFromMaterialTab(terrainMat, doc.nodes), true)
    assert.equal(isHiddenFromMaterialTab(nonWaterMat, doc.nodes), false)
    const afterTerrainDel = removeTwinNodesCascade(doc.nodes, [terrain.rootNode.id])
    assert.equal(
      isHiddenFromMaterialTab(terrainMat, afterTerrainDel.nodes),
      false,
      "orphaned 地形材质 becomes visible in 材质 tab for 清理未使用材质 after deleting 地形",
    )

    // 6. All non-shallow surface water materials preload builtin://water-bump, and 2nd+ bump UV edits sync pbr.albedoUvScale/Offset
    const oceanMat = doc.materials!.find((m) => m.id === ocean.rootNode.materialId)!
    assert.equal(oceanMat.pbr?.normalTextureUrl, "builtin://water-bump")
    assert.equal(oceanMat.pbr?.normalStrength, 1)
    let waterUvMat = applyMaterialOptionPatch(oceanMat, "waveshape-type", "normalMap")
    waterUvMat = applyMaterialOptionPatch(waterUvMat, "bump-texture-uvScale", [4, 4])
    waterUvMat = applyMaterialOptionPatch(waterUvMat, "bump-texture-uvScale", [8, 6])
    waterUvMat = applyMaterialOptionPatch(waterUvMat, "bump-texture-uvOffset", [0.1, 0.2])
    waterUvMat = applyMaterialOptionPatch(waterUvMat, "bump-texture-uvOffset", [0.3, 0.5])
    assert.deepEqual(waterUvMat.pbr?.albedoUvScale, [8, 6])
    assert.deepEqual(waterUvMat.pbr?.albedoUvOffset, [0.3, 0.5])
    const freshNormalWater = applyMaterialOptionPatch(
      { id: "m-empty-w", name: "空水", kind: "water", pbr: {} },
      "waveshape-type",
      "normalMap",
    )
    assert.equal(freshNormalWater.pbr?.normalTextureUrl, "builtin://water-bump")
  })

  it("covers full 1:1 multi-ocean, last-layer & authoring delete locks, orphan water cleanup, producer rise-height, stream foam hiding, path params, shallowWater/transformNode actions, river scaling width, Ctrl negative sculpt & post-capture brush toolbars", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    let doc = makeEmptyTwinDoc()

    // 1. Multi-instance 海洋 creates distinct nodes & materials
    const ocean1 = insertSurface(doc, byId.get("3d-water-ocean")!)
    doc = ocean1.doc
    const ocean2 = insertSurface(doc, byId.get("3d-water-ocean")!)
    doc = ocean2.doc
    assert.equal(ocean1.res.rootNode.name, "海洋")
    assert.equal(ocean2.res.rootNode.name, "海洋 2")
    assert.notEqual(ocean1.res.rootNode.materialId, ocean2.res.rootNode.materialId)

    // 2. Orphan water material becomes removable after parent deletion, while active surface water & proxy remain locked
    const ocean2Mat = doc.materials!.find((m) => m.id === ocean2.res.rootNode.materialId)!
    assert.equal(isMaterialRemovable(ocean2Mat, doc.nodes), false)
    assert.equal(isMaterialUnableToReplace(ocean2Mat, doc.nodes), true)
    const afterOcean2Del = removeTwinNodesCascade(doc.nodes, [ocean2.res.rootNode.id])
    assert.equal(
      isMaterialRemovable(ocean2Mat, afterOcean2Del.nodes),
      true,
      "Orphaned water material must become removable for 清理未使用材质 after parent deletion",
    )
    doc = { ...doc, nodes: afterOcean2Del.nodes }

    // 3. 地形 last terrain-material-layer delete guard + proxy unableReplace=true
    const terrain = insertSurface(doc, byId.get("3d-procedural-terrain")!)
    doc = terrain.doc
    const terrainProxy = doc.nodes!.find(
      (n) => n.parentId === terrain.res.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const terrainMat = doc.materials!.find((m) => m.id === terrainProxy.props?.proxyMaterialId)!
    assert.equal(isMaterialUnableToReplace(terrainMat, doc.nodes), true)
    const terrainLayers = doc.nodes!.filter(
      (n) => n.parentId === terrainProxy.id && n.props?.kitPieceType === "terrain-material-layer",
    )
    assert.equal(terrainLayers.length, 2)
    assert.equal(canDeleteTwinNode(terrainLayers[0], null, doc.nodes), true)
    // Remove one layer -> remaining single layer MUST be non-deletable!
    const afterOneLayerRemoved = removeTwinNodesCascade(doc.nodes, [terrainLayers[0]!.id]).nodes!
    assert.equal(
      canDeleteTwinNode(terrainLayers[1], null, afterOneLayerRemoved),
      false,
      "Last remaining terrain-material-layer under 地形材质 must be non-deletable",
    )

    // 4. Active surfaceAuthoring blocks deleting 湖泊/河流, popSurfaceAuthoringPoint & cancelSurfaceAuthoring edge cases
    const lake = insertSurface(doc, byId.get("3d-water-lake")!)
    doc = lake.doc
    assert.ok(lake.res.surfaceAuthoring)
    assert.equal(
      canDeleteTwinNode(lake.res.rootNode, null, doc.nodes, lake.res.surfaceAuthoring),
      false,
      "Node under active surfaceAuthoring must NOT be deletable",
    )
    assert.equal(canDeleteTwinNode(lake.res.rootNode, null, doc.nodes, null), true)
    // Pop on empty state is safe no-op
    const poppedEmpty = popSurfaceAuthoringPoint(lake.res.surfaceAuthoring!)
    assert.equal(poppedEmpty.draftPoints.length, 0)
    // Cancel uncommitted new lake deletes empty node & its unused water material
    const lakeMatId = lake.res.rootNode.materialId!
    const canceledNew = cancelSurfaceAuthoring(doc, lake.res.surfaceAuthoring!)
    assert.equal(canceledNew.removedNewNode, true)
    assert.equal(canceledNew.nextScene.nodes!.some((n) => n.id === lake.res.rootNode.id), false)
    assert.equal(canceledNew.nextScene.materials!.some((m) => m.id === lakeMatId), false)
    doc = canceledNew.nextScene

    // 5. River scaling width editing, toolbar input & commit roundtrip
    const river = insertSurface(doc, byId.get("3d-water-river")!)
    doc = river.doc
    let riverAuth = appendSurfaceAuthoringPoint(river.res.surfaceAuthoring!, [0, 0, 0])
    riverAuth = appendSurfaceAuthoringPoint(riverAuth, [20, 0, 0])
    riverAuth = appendSurfaceAuthoringPoint(riverAuth, [40, 0, 10])
    riverAuth = popSurfaceAuthoringPoint(riverAuth)
    assert.equal(riverAuth.draftPoints.length, 2)
    assert.equal(riverAuth.draftWidths?.length, 2)
    riverAuth = { ...riverAuth, riverToolMode: "scaling" }
    riverAuth = adjustRiverAuthoringWidth(riverAuth, 1, 24)
    assert.deepEqual(riverAuth.draftWidths, [10, 24])
    const riverScalingToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        surfaceAuthoring: riverAuth,
      }),
    )
    assert.ok(riverScalingToolbarHtml.includes('aria-label="点位宽度"'))
    assert.ok(riverScalingToolbarHtml.includes('value="24"'))
    const riverCommitted = validateAndCommitSurfaceAuthoring(doc, riverAuth)
    assert.equal(riverCommitted.ok, true)
    if (riverCommitted.ok) {
      doc = riverCommitted.nextScene
      const rNode = doc.nodes!.find((n) => n.id === river.res.rootNode.id)!
      assert.deepEqual(rNode.props?.widths, [10, 24])
      assert.equal(rNode.props?.widthRatio, 1.7)
      // Cancelling re-edit (isNewNode=false) must preserve committed river node
      const cancelReEdit = cancelSurfaceAuthoring(doc, { ...riverAuth, isNewNode: false })
      assert.equal(cancelReEdit.removedNewNode, false)
      assert.equal(cancelReEdit.nextScene.nodes!.some((n) => n.id === rNode.id), true)
    }

    // 6. water-producer rise-height visibility, roundtrip & parent outflow sync
    const sw = insertSurface(doc, byId.get("3d-shallow-water")!)
    doc = sw.doc
    const producer = doc.nodes!.find(
      (n) => n.parentId === sw.res.rootNode.id && n.props?.kitPieceType === "water-producer",
    )!
    const prodDefs = kitPieceOptionDefinitionsFor("water-producer")
    const prodDefsMap = new Map(prodDefs.map((d) => [d.key, d]))
    const riseDef = prodDefs.find((d) => d.key === "water-producer-rise-height")!
    assert.ok(riseDef, "water-producer must define water-producer-rise-height (抬高水面高度)")
    assert.equal(isKitOptionVisible(riseDef, { "water-producer-ignore-y": false }, prodDefsMap), false)
    assert.equal(isKitOptionVisible(riseDef, { "water-producer-ignore-y": true }, prodDefsMap), true)
    const patchedProducer = applyNodeSchemaOptionPatch(
      applyNodeSchemaOptionPatch(producer, "water-producer-ignore-y", true),
      "water-producer-rise-height",
      0.35,
    )
    assert.equal(twinNodeToSchemaOptions(patchedProducer)["water-producer-rise-height"], 0.35)
    doc = {
      ...doc,
      nodes: doc.nodes!.map((n) => (n.id === producer.id ? patchedProducer : n)),
    }
    doc = syncShallowWaterFromProducerNode(doc, producer.id)
    const syncedSw = doc.nodes!.find((n) => n.id === sw.res.rootNode.id)!
    const outflowList = (syncedSw.props?.outflowPoints ?? []) as Array<{
      ignoreY?: boolean
      riseHeight?: number
    }>
    const firstOutflow = outflowList[0]!
    assert.equal(firstOutflow.ignoreY, true)
    assert.equal(firstOutflow.riseHeight, 0.35)

    // 7. water-material stream (溪流) hides displacement & foam just like pool; path params & basic/panel options roundtrip
    const waterMatDefs = kitPieceOptionDefinitionsFor("water-material")
    const waterMatMap = new Map(waterMatDefs.map((d) => [d.key, d]))
    for (const k of [
      "use-vertex-displacement",
      "crest-foam-strength",
      "bankside-foam-strength",
      "bankside-foam-thickness",
    ]) {
      const def = waterMatMap.get(k)!
      assert.equal(
        isKitOptionVisible(def, { "waveshape-type": "gerstner", "water-type": "stream" }, waterMatMap),
        false,
        `${k} must hide when water-type === stream`,
      )
      assert.equal(
        isKitOptionVisible(def, { "waveshape-type": "gerstner", "water-type": "ocean" }, waterMatMap),
        true,
        `${k} must show when water-type === ocean`,
      )
    }
    const patchedTerrain = applyNodeSchemaOptionPatch(
      applyNodeSchemaOptionPatch(terrain.res.rootNode, "heightmapMaxHeight", 120),
      "terrain-json-path",
      "heights.json",
    )
    assert.equal(patchedTerrain.props?.heightScale, 120)
    assert.equal(patchedTerrain.props?.maxHeight, 120)
    assert.equal(twinNodeToSchemaOptions(patchedTerrain)["terrain-json-path"], "heights.json")
    const oceanDefs = kitPieceOptionDefinitionsFor("water")
    const oceanDefsMap = new Map(oceanDefs.map((d) => [d.key, d]))
    assert.equal(
      isKitOptionVisible(
        oceanDefsMap.get("allow-unhighlight-on-pick")!,
        { pickable: true, "highlight-on-pick": true },
        oceanDefsMap,
      ),
      true,
    )
    assert.equal(
      isKitOptionVisible(
        oceanDefsMap.get("vertex-color")!,
        { "use-vertex-color": true },
        oceanDefsMap,
      ),
      true,
    )
    assert.equal(
      isKitOptionVisible(
        oceanDefsMap.get("panel-rotation-3D")!,
        { "panel-enable": true, "mark-panel-face-mode": "normal" },
        oceanDefsMap,
      ),
      true,
    )

    // 8. Exclusive shallowWater actions + transformNode actions catalog & live execution
    for (const expectedAction of [
      "shallow-water-start",
      "shallow-water-pause",
      "shallow-water-reset",
      "shallow-water-capture-gis",
      "select-node",
      "unselect-node",
      "set-node-opacity",
      "highlight-node",
    ]) {
      assert.ok(
        TWIN_3D_ACTION_ITEMS.some((item) => item.value === expectedAction),
        `TWIN_3D_ACTION_ITEMS must include ${expectedAction}`,
      )
    }
    assert.equal(TRIGGER_LABEL_MAP.shallowWaterUpdate, "浅水模拟更新")

    let fxScene = { nodes: doc.nodes ?? [], cuboids: [] as Array<{ id?: string; twinScene?: { nodes?: typeof doc.nodes } }> }
    const pauseRes = applyTwin3dFxActionToBoardScene(fxScene, "shallow-water-pause", {
      target: sw.res.rootNode.id,
    })
    assert.equal(pauseRes.changed, true)
    fxScene = pauseRes.scene
    assert.equal(fxScene.nodes.find((n) => n.id === sw.res.rootNode.id)?.props?.running, false)

    const startRes = applyTwin3dFxActionToBoardScene(fxScene, "shallow-water-start", {
      target: sw.res.rootNode.id,
    })
    assert.equal(startRes.changed, true)
    fxScene = startRes.scene
    assert.equal(fxScene.nodes.find((n) => n.id === sw.res.rootNode.id)?.props?.running, true)

    const resetRes = applyTwin3dFxActionToBoardScene(fxScene, "shallow-water-reset", {
      target: sw.res.rootNode.id,
    })
    assert.equal(resetRes.changed, true)
    fxScene = resetRes.scene
    assert.equal(fxScene.nodes.find((n) => n.id === sw.res.rootNode.id)?.props?.resetTick, 1)
    assert.equal(fxScene.nodes.find((n) => n.id === sw.res.rootNode.id)?.props?.updateCount, 0)

    const gisRes = applyTwin3dFxActionToBoardScene(fxScene, "shallow-water-capture-gis", {
      target: sw.res.rootNode.id,
    })
    assert.equal(gisRes.changed, true)
    fxScene = gisRes.scene
    assert.equal(fxScene.nodes.find((n) => n.id === sw.res.rootNode.id)?.props?.gisDepthCaptured, true)

    const opRes = applyTwin3dFxActionToBoardScene(fxScene, "set-node-opacity", {
      target: ocean1.res.rootNode.id,
      actionPayload: "40",
    })
    assert.equal(opRes.changed, true)
    assert.equal(opRes.scene.nodes.find((n) => n.id === ocean1.res.rootNode.id)?.opacity, 0.4)

    const hlRes = applyTwin3dFxActionToBoardScene(opRes.scene, "highlight-node", {
      target: ocean1.res.rootNode.id,
      actionPayload: "#00ff88",
    })
    assert.equal(hlRes.changed, true)
    assert.equal(hlRes.scene.nodes.find((n) => n.id === ocean1.res.rootNode.id)?.highlightColor, "#00ff88")

    // 9. Post-capture 材质笔刷 per-node toolbars (水体材质 vs 非水体材质>草地) + Ctrl negative terrain sculpt
    const brush = insertSurface(doc, byId.get("3d-material-brush")!)
    doc = brush.doc
    const capturedDoc: TwinSceneDocument = {
      ...doc,
      nodes: doc.nodes!.map((n) =>
        n.id === brush.res.rootNode.id
          ? { ...n, props: { ...n.props, terrainCaptured: true, brushActive: true } }
          : n,
      ),
    }
    const brushWaterHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: capturedDoc,
        selectedTwinTarget: { kind: "material", id: brush.res.rootNode.materialId! },
      }),
    )
    assert.ok(brushWaterHtml.includes("涂抹"))
    assert.ok(brushWaterHtml.includes("擦除"))
    assert.ok(brushWaterHtml.includes("笔刷大小"))

    const brushProxy = capturedDoc.nodes!.find(
      (n) => n.parentId === brush.res.rootNode.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const brushGrass = capturedDoc.nodes!.find(
      (n) => n.parentId === brushProxy.id && n.props?.kitPieceType === "terrain-material-layer",
    )!
    const brushGrassHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: capturedDoc,
        selectedTwinTarget: { kind: "node", id: brushGrass.id },
      }),
    )
    assert.ok(brushGrassHtml.includes("terrain-brush-toolbar"))
    assert.ok(brushGrassHtml.includes("绘制"))
    assert.ok(brushGrassHtml.includes("橡皮"))
    assert.ok(brushGrassHtml.includes("笔刷柔和度"))

    const terrainToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: terrain.res.rootNode.id },
      }),
    )
    assert.ok(terrainToolbarHtml.includes("导入地形高度图"))
    assert.ok(terrainToolbarHtml.includes("地形雕塑"))
    assert.ok(terrainToolbarHtml.includes("下凹雕刻"))
    const strengthInputTag = terrainToolbarHtml.match(/<input[^>]*id="terrain-brush-strength"[^>]*>/)?.[0] ?? ""
    const sizeInputTag = terrainToolbarHtml.match(/<input[^>]*id="terrain-brush-size"[^>]*>/)?.[0] ?? ""
    const softnessInputTag = terrainToolbarHtml.match(/<input[^>]*id="terrain-brush-softness"[^>]*>/)?.[0] ?? ""
    assert.match(
      strengthInputTag,
      /\bw-12\b/,
      "terrain-brush-strength input must use w-12 so 1.0 does not clip",
    )
    assert.match(
      strengthInputTag,
      /\bmd:text-\[11px\]/,
      "terrain-brush-strength input must override Input's md:text-sm (14px) with md:text-[11px]",
    )
    assert.match(
      sizeInputTag,
      /\bw-12\b/,
      "terrain-brush-size input must use w-12",
    )
    assert.match(
      sizeInputTag,
      /\bmd:text-\[11px\]/,
      "terrain-brush-size input must override Input's md:text-sm (14px) with md:text-[11px]",
    )
    assert.match(
      softnessInputTag,
      /\bw-12\b/,
      "terrain-brush-softness input must use w-12 so 0.1 does not clip",
    )
    assert.match(
      softnessInputTag,
      /\bmd:text-\[11px\]/,
      "terrain-brush-softness input must override Input's md:text-sm (14px) with md:text-[11px]",
    )

    const sculptScene: EditableScene = {
      view: "scene",
      cuboids: [],
      nodes: [
        {
          ...terrain.res.rootNode,
          props: { ...terrain.res.rootNode.props, brushActive: true, brushStrength: 2, brushSize: 40 },
        },
      ],
    }
    const sculptTarget = resolveActiveTwinBrushTarget(
      sculptScene,
      true,
      { kind: "node", id: terrain.res.rootNode.id },
      [],
    )!
    assert.equal(sculptTarget.brushKind, "terrainSculpt")
    const carvedUp = applyTwinBrushPaintToScene(sculptScene, sculptTarget, [10, 0, 10])
    const upStamps = carvedUp.nodes![0]!.props!.sculptStamps as number[]
    assert.ok(upStamps[3]! > 0, "Normal sculpt stroke must emit positive delta_y")
    const carvedDown = applyTwinBrushPaintToScene(sculptScene, sculptTarget, [10, 0, 10], undefined, {
      ctrlKey: true,
    })
    const downStamps = carvedDown.nodes![0]!.props!.sculptStamps as number[]
    assert.ok(downStamps[3]! < 0, "Ctrl + left sculpt stroke must emit negative delta_y")
  })

  it("fixes review regressions: opacity edge values (empty/1%), proxy isSurfaceWaterTarget, river width-scale min & rotation, authoring inspector trash lock, and runtime highlight selectedIds", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    let doc = makeEmptyTwinDoc()
    const ocean = insertSurface(doc, byId.get("3d-water-ocean")!)
    doc = ocean.doc
    const terrain = insertSurface(doc, byId.get("3d-procedural-terrain")!)
    doc = terrain.doc
    const lake = insertSurface(doc, byId.get("3d-water-lake")!, { interactiveClick: true })
    doc = lake.doc

    // 1. PBR terrain proxy material must NOT be misclassified as a surface water target
    const terrainMat = doc.materials!.find((m) => m.id === terrain.res.rootNode.materialId)!
    const oceanMat = doc.materials!.find((m) => m.id === ocean.res.rootNode.materialId)!
    assert.equal(isSurfaceWaterTarget(undefined, terrainMat), false)
    assert.equal(isSurfaceWaterTarget(undefined, oceanMat), true)
    assert.equal(isMaterialUnableToReplace(terrainMat, doc.nodes), true)

    // 2. set-node-opacity edge cases: empty -> 1.0 (NOT 0), "1" -> 0.01 (NOT 1.0), "0" -> 0, "0.35" -> 0.35, "100" -> 1
    const baseFxScene = {
      nodes: doc.nodes ?? [],
      cuboids: [] as Array<{ id?: string; twinScene?: { nodes?: typeof doc.nodes } }>,
    }
    const opEmpty = applyTwin3dFxActionToBoardScene(baseFxScene, "set-node-opacity", {
      target: ocean.res.rootNode.id,
      actionPayload: "",
    })
    assert.equal(opEmpty.scene.nodes.find((n) => n.id === ocean.res.rootNode.id)?.opacity, 1)
    const opOnePct = applyTwin3dFxActionToBoardScene(baseFxScene, "set-node-opacity", {
      target: ocean.res.rootNode.id,
      actionPayload: "1",
    })
    assert.equal(opOnePct.scene.nodes.find((n) => n.id === ocean.res.rootNode.id)?.opacity, 0.01)
    const opZero = applyTwin3dFxActionToBoardScene(baseFxScene, "set-node-opacity", {
      target: ocean.res.rootNode.id,
      actionPayload: "0",
    })
    assert.equal(opZero.scene.nodes.find((n) => n.id === ocean.res.rootNode.id)?.opacity, 0)
    const opFrac = applyTwin3dFxActionToBoardScene(baseFxScene, "set-node-opacity", {
      target: ocean.res.rootNode.id,
      actionPayload: "0.35",
    })
    assert.equal(opFrac.scene.nodes.find((n) => n.id === ocean.res.rootNode.id)?.opacity, 0.35)

    // 3. water schema: river width-scale allows 0.1..20 and exposes rotation
    const waterDefs = kitPieceOptionDefinitionsFor("water")
    const waterDefsMap = new Map(waterDefs.map((d) => [d.key, d]))
    assert.equal(waterDefsMap.get("width-scale")?.min, 0.1)
    assert.equal(
      isKitOptionVisible(waterDefsMap.get("rotation")!, { waterKind: "river" }, waterDefsMap),
      true,
    )

    // 4. TwinNodeInspector hides top-right 删除节点 button while surfaceAuthoring targets the node
    const lakeInspectorAuthoringHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: doc,
          selectedTarget: { kind: "node", id: lake.res.rootNode.id },
          selectedLayer: null,
          surfaceAuthoring: lake.res.surfaceAuthoring,
          onSelectTarget: noop,
          onUpdateScene: noop,
          onDeleteTarget: noop,
        }),
      ),
    )
    assert.equal(
      lakeInspectorAuthoringHtml.includes('aria-label="删除节点"'),
      false,
      "TwinNodeInspector must hide 删除节点 button while surfaceAuthoring is active for that node",
    )
    const lakeInspectorIdleHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: doc,
          selectedTarget: { kind: "node", id: lake.res.rootNode.id },
          selectedLayer: null,
          surfaceAuthoring: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
          onDeleteTarget: noop,
        }),
      ),
    )
    assert.equal(
      lakeInspectorIdleHtml.includes('aria-label="删除节点"'),
      true,
      "TwinNodeInspector should show 删除节点 button when surfaceAuthoring is inactive",
    )
  })

  it("syncs 材质笔刷 activeBrushChannel & targetMaterialId when switching selection between 水体材质 and 非水体材质>草地, and preserves 海洋材质 normalMap section order", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    const brushRes = insertSurface(makeEmptyTwinDoc(), byId.get("3d-material-brush")!)
    const brushDoc = brushRes.doc
    const brushRoot = brushRes.res.rootNode
    const waterMatId = brushRoot.materialId!
    const nonWaterProxy = brushDoc.nodes!.find(
      (n) => n.parentId === brushRoot.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const nonWaterMatId = String(nonWaterProxy.props?.proxyMaterialId)
    const grassLayer = brushDoc.nodes!.find(
      (n) => n.parentId === nonWaterProxy.id && n.props?.kitPieceType === "terrain-material-layer",
    )!
    assert.ok(waterMatId && nonWaterMatId && waterMatId !== nonWaterMatId)

    // Simulate clicking 截取地形 on 水体材质: terrainCaptured=true, brushActive=true, activeBrushChannel="water", targetMaterialId=waterMatId
    const sourceLayerId = String(brushRoot.props?.sourceLayerId)
    const brushCuboid: EditableLayer = {
      id: sourceLayerId,
      name: brushRoot.name,
      category: "3d",
      presetId: "3d-material-brush",
      center: [0, 0, 0],
      size: [20, 1, 20],
      color: [0.3, 0.5, 0.7],
      nodeKind: "materialBrush",
      nodeExt: {
        terrainCaptured: true,
        brushActive: true,
        eraseMode: false,
        materialToolMode: "paint",
        activeBrushChannel: "water",
        targetMaterialId: waterMatId,
        strokes: [],
      },
    }
    let scene: EditableScene = {
      view: "scene",
      ...brushDoc,
      cuboids: [brushCuboid],
      nodes: (brushDoc.nodes ?? []).map((n) =>
        n.id === brushRoot.id
          ? {
              ...n,
              props: {
                ...n.props,
                terrainCaptured: true,
                brushActive: true,
                eraseMode: false,
                materialToolMode: "paint",
                activeBrushChannel: "water",
                targetMaterialId: waterMatId,
                strokes: [],
              },
            }
          : n,
      ),
    }

    // 1. Switch selection directly to 非水体材质 > 草地 (without re-clicking 绘制) and paint
    const grassTarget = resolveActiveTwinBrushTarget(
      scene,
      true,
      { kind: "node", id: grassLayer.id },
      [],
    )
    assert.ok(grassTarget, "草地 under active 材质笔刷 must resolve an active brush target")
    assert.equal(grassTarget.brushKind, "materialBrush")
    assert.equal(grassTarget.nodeId, brushRoot.id)
    assert.equal(grassTarget.brushChannel, "layer")
    assert.equal(grassTarget.targetMaterialId, nonWaterMatId)

    scene = applyTwinBrushPaintToScene(scene, grassTarget, [4, 0, 6], [
      [4, 0, 6],
      [6, 0, 8],
    ])
    const afterGrassNode = scene.nodes!.find((n) => n.id === brushRoot.id)!
    const afterGrassCuboid = scene.cuboids.find((c) => c.id === brushRoot.props?.sourceLayerId)!
    assert.equal(afterGrassNode.props?.activeBrushChannel, "layer")
    assert.equal(afterGrassNode.props?.targetMaterialId, nonWaterMatId)
    assert.equal(afterGrassCuboid.nodeExt?.activeBrushChannel, "layer")
    assert.equal(afterGrassCuboid.nodeExt?.targetMaterialId, nonWaterMatId)
    assert.equal((afterGrassNode.props?.strokes as unknown[])?.length, 1)

    // 2. Switch selection back to 水体材质 (without re-clicking 涂抹) and paint
    const waterTarget = resolveActiveTwinBrushTarget(
      scene,
      true,
      { kind: "material", id: waterMatId },
      [],
    )
    assert.ok(waterTarget, "水体材质 under active 材质笔刷 must resolve an active brush target")
    assert.equal(waterTarget.brushKind, "materialBrush")
    assert.equal(waterTarget.nodeId, brushRoot.id)
    assert.equal(waterTarget.brushChannel, "water")
    assert.equal(waterTarget.targetMaterialId, waterMatId)

    scene = applyTwinBrushPaintToScene(scene, waterTarget, [10, 0, 12], [
      [10, 0, 12],
      [12, 0, 14],
    ])
    const afterWaterNode = scene.nodes!.find((n) => n.id === brushRoot.id)!
    const afterWaterCuboid = scene.cuboids.find((c) => c.id === brushRoot.props?.sourceLayerId)!
    assert.equal(afterWaterNode.props?.activeBrushChannel, "water")
    assert.equal(afterWaterNode.props?.targetMaterialId, waterMatId)
    assert.equal(afterWaterCuboid.nodeExt?.activeBrushChannel, "water")
    assert.equal(afterWaterCuboid.nodeExt?.targetMaterialId, waterMatId)
    assert.equal((afterWaterNode.props?.strokes as unknown[])?.length, 2)

    // 3. Erase mode with 0 strokes still syncs stale channel when switching to 草地, and is a no-op once synced
    let emptyEraseScene: EditableScene = {
      ...scene,
      nodes: scene.nodes!.map((n) =>
        n.id === brushRoot.id
          ? {
              ...n,
              props: {
                ...n.props,
                eraseMode: true,
                materialToolMode: "erase",
                activeBrushChannel: "water",
                targetMaterialId: waterMatId,
                strokes: [],
              },
            }
          : n,
      ),
      cuboids: scene.cuboids.map((c) =>
        c.id === brushRoot.props?.sourceLayerId
          ? {
              ...c,
              nodeExt: {
                ...c.nodeExt,
                eraseMode: true,
                materialToolMode: "erase",
                activeBrushChannel: "water",
                targetMaterialId: waterMatId,
                strokes: [],
              },
            }
          : c,
      ),
    }
    const grassEraseTarget = resolveActiveTwinBrushTarget(
      emptyEraseScene,
      true,
      { kind: "node", id: grassLayer.id },
      [],
    )!
    emptyEraseScene = applyTwinBrushPaintToScene(emptyEraseScene, grassEraseTarget, [2, 0, 2])
    const syncedEraseNode = emptyEraseScene.nodes!.find((n) => n.id === brushRoot.id)!
    assert.equal(syncedEraseNode.props?.activeBrushChannel, "layer")
    assert.equal(syncedEraseNode.props?.targetMaterialId, nonWaterMatId)
    assert.equal((syncedEraseNode.props?.strokes as unknown[])?.length, 0)
    const noopRepeat = applyTwinBrushPaintToScene(emptyEraseScene, grassEraseTarget, [2, 0, 2])
    assert.equal(noopRepeat, emptyEraseScene)

    // 4. Root 材质笔刷 target preserves existing channel without overriding
    const rootTarget = resolveActiveTwinBrushTarget(
      scene,
      true,
      { kind: "node", id: brushRoot.id },
      [],
    )!
    assert.equal(rootTarget.brushChannel, undefined)
    assert.equal(rootTarget.targetMaterialId, undefined)

    // 5. 海洋材质 in normalMap mode renders sections in exact order: 基础设置 -> 法线 -> 反射 -> 调试
    const oceanRes = insertSurface(makeEmptyTwinDoc(), byId.get("3d-water-ocean")!)
    const oceanMatId = oceanRes.res.rootNode.materialId!
    const oceanNormalDoc: TwinSceneDocument = {
      ...oceanRes.doc,
      materials: oceanRes.doc.materials!.map((m) =>
        m.id === oceanMatId ? applyMaterialOptionPatch(m, "waveshape-type", "normalMap") : m,
      ),
    }
    const oceanNormalHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: oceanNormalDoc,
          selectedTarget: { kind: "material", id: oceanMatId },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    const idxBasic = oceanNormalHtml.indexOf(">基础设置<")
    const idxNormal = oceanNormalHtml.indexOf(">法线<")
    const idxReflect = oceanNormalHtml.indexOf(">反射<")
    const idxDebug = oceanNormalHtml.indexOf(">调试<")
    assert.ok(
      idxBasic > 0 && idxBasic < idxNormal && idxNormal < idxReflect && idxReflect < idxDebug,
      `Expected 基础设置(${idxBasic}) < 法线(${idxNormal}) < 反射(${idxReflect}) < 调试(${idxDebug})`,
    )
  })

  it("tracks per-stroke channels & materials across mixed 水体材质 / 草地 / 材质层 paints, isolates channel erasing, roundtrips DTCD, and exposes 水体材质 in Inspector selector", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    const brushRes = insertSurface(makeEmptyTwinDoc(), byId.get("3d-material-brush")!)
    const brushRoot = brushRes.res.rootNode
    const waterMatId = brushRoot.materialId!
    const nonWaterProxy = brushRes.doc.nodes!.find(
      (n) => n.parentId === brushRoot.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const nonWaterMatId = String(nonWaterProxy.props?.proxyMaterialId)
    const grassLayer = brushRes.doc.nodes!.find(
      (n) => n.parentId === nonWaterProxy.id && n.props?.kitPieceType === "terrain-material-layer",
    )!
    // Add a second non-water layer (材质层) under 非水体材质
    const addLayerRes = appendTerrainMaterialLayer(brushRes.doc, nonWaterProxy.id, {
      makeId: () => `layer2-${testSeq++}`,
    })
    assert.equal(addLayerRes.ok, true)
    const secondLayerId = addLayerRes.ok ? addLayerRes.createdLayerId : ""
    const brushDoc = addLayerRes.ok ? addLayerRes.nextScene : brushRes.doc
    const sourceLayerId = String(brushRoot.props?.sourceLayerId)

    let scene: EditableScene = {
      view: "scene",
      ...brushDoc,
      cuboids: [
        {
          id: sourceLayerId,
          name: brushRoot.name,
          category: "3d",
          presetId: "3d-material-brush",
          center: [0, 0, 0],
          size: [20, 1, 20],
          color: [0.3, 0.5, 0.7],
          materialId: waterMatId,
          nodeKind: "materialBrush",
          nodeExt: {
            ...brushRoot.props,
            terrainCaptured: true,
            brushActive: true,
            eraseMode: false,
            materialToolMode: "paint",
            activeBrushChannel: "water",
            targetMaterialId: waterMatId,
            strokes: [],
          },
        },
      ],
      nodes: (brushDoc.nodes ?? []).map((n) =>
        n.id === brushRoot.id
          ? {
              ...n,
              props: {
                ...n.props,
                terrainCaptured: true,
                brushActive: true,
                eraseMode: false,
                materialToolMode: "paint",
                activeBrushChannel: "water",
                targetMaterialId: waterMatId,
                strokes: [],
              },
            }
          : n,
      ),
    }

    // 1. Paint water stroke
    const waterTarget = resolveActiveTwinBrushTarget(scene, true, { kind: "material", id: waterMatId }, [])!
    scene = applyTwinBrushPaintToScene(scene, waterTarget, [-6, 0, -6], [
      [-6, 0, -6],
      [-5, 0, -5],
    ])
    // 2. Switch to 草地 -> paint grass stroke
    const grassTarget = resolveActiveTwinBrushTarget(scene, true, { kind: "node", id: grassLayer.id }, [])!
    scene = applyTwinBrushPaintToScene(scene, grassTarget, [4, 0, 4], [
      [4, 0, 4],
      [5, 0, 5],
    ])
    // 3. Switch to second layer 材质层 -> paint another non-water layer stroke
    const secondLayerTarget = resolveActiveTwinBrushTarget(scene, true, { kind: "node", id: secondLayerId }, [])!
    assert.equal(secondLayerTarget.brushChannel, "layer")
    assert.equal(secondLayerTarget.targetMaterialId, nonWaterMatId)
    scene = applyTwinBrushPaintToScene(scene, secondLayerTarget, [10, 0, 10], [
      [10, 0, 10],
      [11, 0, 11],
    ])

    const mixedNode = scene.nodes!.find((n) => n.id === brushRoot.id)!
    assert.deepEqual(mixedNode.props?.strokeChannels, ["water", "layer", "layer"])
    assert.deepEqual(mixedNode.props?.strokeMaterialIds, [waterMatId, nonWaterMatId, nonWaterMatId])

    // 4. Channel-scoped erase: erasing at [-6,0,-6] on 草地 with large radius must NOT remove the water stroke!
    const eraseGrassScene: EditableScene = {
      ...scene,
      nodes: scene.nodes!.map((n) =>
        n.id === brushRoot.id
          ? { ...n, props: { ...n.props, eraseMode: true, materialToolMode: "erase", brushRadius: 12 } }
          : n,
      ),
      cuboids: scene.cuboids.map((c) =>
        c.id === sourceLayerId
          ? { ...c, nodeExt: { ...c.nodeExt, eraseMode: true, materialToolMode: "erase", brushRadius: 12 } }
          : c,
      ),
    }
    const afterGrassErase = applyTwinBrushPaintToScene(eraseGrassScene, grassTarget, [-6, 0, -6], [
      [-6, 0, -6],
      [-5, 0, -5],
    ])
    const postEraseNode = afterGrassErase.nodes!.find((n) => n.id === brushRoot.id)!
    assert.equal(
      (postEraseNode.props?.strokeChannels as string[])?.[0],
      "water",
      "erasing on 草地 must preserve previously painted 水体材质 strokes",
    )
    assert.equal((postEraseNode.props?.strokes as unknown[])?.length, 4)

    // 5. Erasing an empty channel when only the other channel has strokes syncs metadata without appending a bogus erase stroke
    const waterOnlyEraseScene: EditableScene = {
      ...scene,
      nodes: scene.nodes!.map((n) =>
        n.id === brushRoot.id
          ? {
              ...n,
              props: {
                ...n.props,
                eraseMode: true,
                materialToolMode: "erase",
                activeBrushChannel: "water",
                targetMaterialId: waterMatId,
                strokes: [{ points: [[-6, 0, -6], [-5, 0, -5]], radius: 2, strength: 1 }],
                strokeChannels: ["water"],
                strokeMaterialIds: [waterMatId],
              },
            }
          : n,
      ),
      cuboids: scene.cuboids.map((c) =>
        c.id === sourceLayerId
          ? {
              ...c,
              nodeExt: {
                ...c.nodeExt,
                eraseMode: true,
                materialToolMode: "erase",
                activeBrushChannel: "water",
                targetMaterialId: waterMatId,
                strokes: [{ points: [[-6, 0, -6], [-5, 0, -5]], radius: 2, strength: 1 }],
                strokeChannels: ["water"],
                strokeMaterialIds: [waterMatId],
              },
            }
          : c,
      ),
    }
    const syncedOnly = applyTwinBrushPaintToScene(waterOnlyEraseScene, grassTarget, [4, 0, 4])
    const syncedOnlyNode = syncedOnly.nodes!.find((n) => n.id === brushRoot.id)!
    assert.equal(syncedOnlyNode.props?.activeBrushChannel, "layer")
    assert.equal(syncedOnlyNode.props?.targetMaterialId, nonWaterMatId)
    assert.equal((syncedOnlyNode.props?.strokes as unknown[])?.length, 1)
    assert.deepEqual(syncedOnlyNode.props?.strokeChannels, ["water"])

    // 6. Cuboid-only stale channel still triggers sync even when node props already match
    const cuboidStaleScene: EditableScene = {
      ...syncedOnly,
      cuboids: syncedOnly.cuboids.map((c) =>
        c.id === sourceLayerId
          ? { ...c, nodeExt: { ...c.nodeExt, activeBrushChannel: "water", targetMaterialId: waterMatId } }
          : c,
      ),
    }
    const resyncedCuboid = applyTwinBrushPaintToScene(cuboidStaleScene, grassTarget, [4, 0, 4])
    const fixedCuboid = resyncedCuboid.cuboids.find((c) => c.id === sourceLayerId)!
    assert.equal(fixedCuboid.nodeExt?.activeBrushChannel, "layer")
    assert.equal(fixedCuboid.nodeExt?.targetMaterialId, nonWaterMatId)

    // 7. DTCD FlatBuffers roundtrip preserves strokeChannels, strokeMaterialIds, activeBrushChannel & strokes
    const { snapshot: dtcdBytes } = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "66666666-6666-4666-8666-666666666666",
        name: "MaterialBrush Mixed Channel DTCD",
        settings: DEFAULT_BOARD_SETTINGS,
        scene: {
          view: "scene",
          cuboids: [
            {
              id: "wt-brush-rt",
              name: "鲸孪生",
              category: "3d",
              presetId: "3d-whaletwin",
              center: [0, 0, 0],
              size: [1920, 1080, 1],
              color: [0.2, 0.3, 0.4],
              twinScene: {
                schemaVersion: 2,
                sceneSettings: scene.sceneSettings ?? createDefaultTwinSceneSettings(),
                sky: scene.sky ?? createDefaultTwinSkySettings(),
                cameras: scene.cameras ?? [createDefaultTwinCamera()],
                materials: scene.materials ?? [],
                nodes: scene.nodes ?? [],
                cuboids: scene.cuboids,
              },
            },
          ],
        },
      },
    })
    const decodedBoard = decodeCanvasDocumentToBoard(dtcdBytes)
    assert.ok(decodedBoard, "DTCD roundtrip must decode board")
    const rtTwin = decodedBoard.scene.cuboids?.find((c) => c.id === "wt-brush-rt")?.twinScene
    const rtBrush = rtTwin?.nodes?.find((n) => n.id === brushRoot.id)
    assert.ok(rtBrush, "DTCD roundtrip must preserve materialBrush node")
    assert.equal(rtBrush.props?.activeBrushChannel, "layer")
    assert.equal(rtBrush.props?.targetMaterialId, nonWaterMatId)
    assert.deepEqual(rtBrush.props?.strokeChannels, ["water", "layer", "layer"])
    assert.deepEqual(rtBrush.props?.strokeMaterialIds, [waterMatId, nonWaterMatId, nonWaterMatId])
    assert.equal((rtBrush.props?.strokes as unknown[])?.length, 3)

    // 8. TwinNodeInspector 材质笔刷绘制 exposes 水体材质 cleanly when activeBrushChannel === "water"
    const waterActiveDoc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: scene.sceneSettings ?? createDefaultTwinSceneSettings(),
      sky: scene.sky ?? createDefaultTwinSkySettings(),
      cameras: scene.cameras ?? [createDefaultTwinCamera()],
      materials: scene.materials ?? [],
      nodes: (scene.nodes ?? []).map((n) =>
        n.id === brushRoot.id
          ? { ...n, props: { ...n.props, activeBrushChannel: "water", targetMaterialId: waterMatId } }
          : n,
      ),
      cuboids: scene.cuboids,
    }
    const brushInspectorHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: waterActiveDoc,
          selectedTarget: { kind: "node", id: brushRoot.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(
      brushInspectorHtml.includes("水体材质"),
      "材质笔刷 Inspector 绘制材质 selector must recognize 水体材质 when activeBrushChannel is water",
    )

    // 9. Undo/Redo selection reconciliation prevents dangling Inspector targets after Ctrl+Z / Ctrl+Shift+Z
    const emptyRestoredScene: EditableScene = {
      view: "scene",
      ...makeEmptyTwinDoc(),
      cuboids: [
        {
          id: "car-layer-1",
          name: "俩厢车白1",
          category: "3d",
          presetId: "3d-model",
          center: [0, 0, 0],
          size: [2, 1.5, 4],
          color: [1, 1, 1],
        },
      ],
      nodes: [
        {
          id: "car-node-1",
          name: "俩厢车白1",
          kind: "primitive",
          props: { sourceLayerId: "car-layer-1" },
        },
      ],
    }
    // Undoing creation of 材质笔刷 while selected on 草地 reconciles back to restored selection's paired node
    assert.deepEqual(
      reconcileTwinTargetAfterHistoryJump(
        emptyRestoredScene,
        { kind: "node", id: grassLayer.id },
        ["car-layer-1"],
      ),
      { kind: "node", id: "car-node-1" },
    )
    // Undoing creation of 材质笔刷 while selected on 水体材质 with empty selection falls back to { kind: "scene" }
    assert.deepEqual(
      reconcileTwinTargetAfterHistoryJump(
        emptyRestoredScene,
        { kind: "material", id: waterMatId },
        [],
      ),
      { kind: "scene" },
    )
    // Undoing strokes within an active 材质笔刷 session preserves valid 水体材质 & 草地 targets
    assert.deepEqual(
      reconcileTwinTargetAfterHistoryJump(scene, { kind: "material", id: waterMatId }, []),
      { kind: "material", id: waterMatId },
    )
    assert.deepEqual(
      reconcileTwinTargetAfterHistoryJump(scene, { kind: "material", id: waterMatId }, [grassLayer.id]),
      { kind: "node", id: grassLayer.id },
    )
    // Redoing creation of 材质笔刷 resolves its paired root node from restored sourceLayerId
    assert.deepEqual(
      reconcileTwinTargetAfterHistoryJump(scene, { kind: "node", id: "car-node-1" }, [sourceLayerId]),
      { kind: "node", id: brushRoot.id },
    )
  })

  it("enforces 1:1 ShanHaiBi v4.7.14 地形 defaults, inspector parity (no material header / no GIS flatten / visible 选择原点), and multi-layer material painting with DTCD roundtrip", () => {
    const terrainPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-procedural-terrain")!
    const created = insertSurface(makeEmptyTwinDoc(), terrainPreset, {
      terrainConfig: { width: 1000, height: 1000, subdivisions: 100 },
    })
    const root = created.res.rootNode
    assert.equal(root.selectable, false, "地形 是否可选中 must default to false matching live v4.7.14")
    assert.equal(root.props?.["receive-decal"], true, "地形 接受贴花 must default to true matching live v4.7.14")
    assert.equal(root.props?.terrainMode, "flat", "地形 must default to flat-datum sculptable mode")
    assert.equal(root.props?.brushActive, true, "地形 carving brush must default to active matching live v4.7.14")
    assert.equal(root.props?.heightmapMaxHeight, 100, "地形 最大高度 must default to 100 matching live v4.7.14")
    assert.equal(root.props?.alphaIndex, Number.MAX_VALUE, "地形 alphaIndex must match live v4.7.14")

    // Inspector SSR: 选择原点 visible by default, NO 材质 header link, NO GIS 地形压平编辑
    const terrainHtml = renderInspectorHtml(created.doc, root.id)
    assert.ok(terrainHtml.includes("选择原点"), "地形 基础设置 must expose 选择原点 by default")
    assert.equal(
      terrainHtml.includes("地形压平编辑"),
      false,
      "Procedural 地形 must NOT show GIS-only 地形压平编辑 section",
    )
    assert.equal(
      terrainHtml.includes("创建独立材质"),
      false,
      "Procedural 地形 header must NOT show material-assignment header bar",
    )

    // Painting on 土地 (layer index 1) emits layerPaintStamps with layerIndex=1 and zero height bump
    const proxy = created.doc.nodes!.find(
      (n) => n.parentId === root.id && n.props?.kitPieceType === "pbr-material-proxy",
    )!
    const landLayer = created.doc.nodes!.find(
      (n) => n.parentId === proxy.id && n.name === "土地",
    )!
    const sceneWithLandBrush: EditableScene = {
      view: "scene",
      ...created.doc,
      cuboids: [],
      nodes: created.doc.nodes!.map((n) =>
        n.id === landLayer.id
          ? {
              ...n,
              props: {
                ...n.props,
                brushActive: true,
                brushType: "materialPaint",
                brushShape: "circle",
                brushSize: 60,
                brushStrength: 1.0,
                brushSoftness: 0.2,
              },
            }
          : n,
      ),
    }
    const landTarget = resolveActiveTwinBrushTarget(
      sceneWithLandBrush,
      true,
      { kind: "node", id: landLayer.id },
      [],
    )
    assert.equal(landTarget?.brushKind, "terrainSculpt")
    assert.equal(landTarget?.brushPropsNodeId, landLayer.id)
    const painted = applyTwinBrushPaintToScene(
      sceneWithLandBrush,
      landTarget!,
      [25, 0, -15],
      [[25, 0, -15]],
    )
    const updatedTerrain = painted.nodes!.find((n) => n.id === root.id)!
    const paintStamps = updatedTerrain.props?.layerPaintStamps as number[]
    assert.ok(Array.isArray(paintStamps) && paintStamps.length === 7, "expected 7-float layerPaintStamps entry")
    assert.equal(paintStamps[0], 25)
    assert.equal(paintStamps[1], -15)
    assert.equal(paintStamps[2], 30)
    assert.equal(paintStamps[6], 1, "土地 layer must record layerIndex=1")
    const sculptStamps = updatedTerrain.props?.sculptStamps as number[]
    assert.equal(sculptStamps[3], 0, "material-layer painting must NOT displace terrain height")

    // DTCD FlatBuffers roundtrip preserves terrainMode, layerPaintStamps, heightmapMaxHeight
    const { snapshot } = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "55555555-5555-4555-8555-555555555555",
        name: "terrain-parity",
        scene: {
          view: "scene",
          schemaVersion: 2,
          materials: created.doc.materials,
          nodes: painted.nodes,
        },
      },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    const roundtripped = decoded?.scene.nodes?.find((n) => n.id === root.id)
    assert.equal(roundtripped?.props?.terrainMode, "flat")
    assert.equal(roundtripped?.props?.heightmapMaxHeight, 100)
    assert.deepEqual(roundtripped?.props?.layerPaintStamps, paintStamps)

    // terrain-json-path registration: binaryAssetUrls collects JSON heightfield URLs & inspector input accepts .json
    const jsonUrl = "/api/project-assets/0123456789abcdef/application/json"
    const terrainWithJson = applyNodeSchemaOptionPatch(
      applyNodeSchemaOptionPatch(
        { ...root, props: { ...root.props, heightmapUrl: "data:image/png;base64,AAAA" } },
        "terrain-json-path",
        jsonUrl,
      ),
      "heightmapMaxHeight",
      180,
    )
    assert.equal(terrainWithJson.props?.heightmapUrl, "", "setting terrain-json-path must clear stale heightmapUrl")
    assert.equal(terrainWithJson.props?.heightmapScaleOverride, true)
    const serializedJson = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "55555555-5555-4555-8555-555555555556",
        name: "terrain-json-parity",
        scene: {
          view: "scene",
          schemaVersion: 2,
          materials: created.doc.materials,
          nodes: created.doc.nodes!.map((n) => (n.id === root.id ? terrainWithJson : n)),
        },
      },
    })
    assert.equal(
      serializedJson.binaryAssetUrls?.get(jsonUrl),
      jsonUrl,
      "serializeCanvasDocument must collect terrain-json-path into binaryAssetUrls for BinaryAssetHub ingestion",
    )
    const terrainDefs = kitPieceOptionDefinitionsFor("terrain")
    const jsonOptDef = terrainDefs.find((d) => d.key === "terrain-json-path")!
    const jsonRowHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(KitOptionRow, {
          idPrefix: "test-terrain",
          def: jsonOptDef,
          sourceType: "terrain",
          rawVal: jsonUrl,
          disabled: false,
          defsByKey: new Map(terrainDefs.map((d) => [d.key, d])),
          effectiveOptions: { "terrain-json-path": jsonUrl },
          privateFields: [],
          dataConditions: [],
          onPatch: () => {},
        }),
      ),
    )
    assert.ok(
      jsonRowHtml.includes('accept=".json,application/json"'),
      "地形 高度Json路径 inspector file picker must accept .json files instead of image-only accept",
    )
  })

  it("supports quick terrain tools (平滑/压平/挖洞透空/生成山脉/重置平地), keyboard shortcuts ([ ] / 1-5 / B / Shift / Ctrl), and unclamped terrain plane fallback", () => {
    const terrainPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-procedural-terrain")!
    const created = insertSurface(makeEmptyTwinDoc(), terrainPreset, {
      terrainConfig: { width: 1000, height: 1000, subdivisions: 100 },
    })
    const root = created.res.rootNode

    // 1. Toolbar renders all baseline ShanHaiBi controls PLUS quick terrain tools (only for terrain, not layer)
    const terrainToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: created.doc,
        selectedTwinTarget: { kind: "node", id: root.id },
      }),
    )
    for (const expected of [
      "导入地形高度图",
      "地形雕塑",
      "下凹雕刻",
      "平滑",
      "压平",
      "挖洞透空",
      "生成山脉",
      "重置平地",
    ]) {
      assert.ok(terrainToolbarHtml.includes(expected), `terrain toolbar missing "${expected}"`)
    }
    const grassLayer = created.doc.nodes!.find(
      (n) => n.props?.kitPieceType === "terrain-material-layer" && n.name === "草地",
    )!
    const layerToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: created.doc,
        selectedTwinTarget: { kind: "node", id: grassLayer.id },
      }),
    )
    assert.equal(layerToolbarHtml.includes("生成山脉"), false)
    assert.equal(layerToolbarHtml.includes("挖洞透空"), false)

    // 2. Effective sculpt actions with Shift (smooth) & Ctrl (invert / flattenZero / holeRestore)
    assert.equal(resolveTerrainSculptMode({ sculptMode: "hole" }), "hole")
    assert.equal(resolveEffectiveTerrainSculptAction("raise", { shiftKey: true }), "smooth")
    assert.equal(resolveEffectiveTerrainSculptAction("hole", { shiftKey: true }), "smooth")
    assert.equal(resolveEffectiveTerrainSculptAction("flatten", { ctrlKey: true }), "flattenZero")
    assert.equal(resolveEffectiveTerrainSculptAction("hole", { ctrlKey: false }), "holeCarve")
    assert.equal(resolveEffectiveTerrainSculptAction("hole", { ctrlKey: true }), "holeRestore")

    // 3. applyTwinBrushPaintToScene emits exact 6-tuple codes for smooth(2/3), flatten(4/5), hole(6/7)
    const makeTerrainScene = (extraProps: Record<string, unknown>): EditableScene => ({
      view: "scene",
      cuboids: [],
      nodes: [{ ...root, props: { ...root.props, brushActive: true, brushSize: 80, brushStrength: 2, ...extraProps } }],
    })
    const target = { brushKind: "terrainSculpt" as const, nodeId: root.id }

    const shiftedSmooth = applyTwinBrushPaintToScene(
      makeTerrainScene({ sculptMode: "raise" }),
      target,
      [20, 15, -10],
      [[20, 15, -10]],
      { shiftKey: true },
    )
    const smoothStamps = shiftedSmooth.nodes![0]!.props!.sculptStamps as number[]
    assert.equal(smoothStamps[5], 2, "Shift+drag in circular raise mode must emit Smooth circle code 2")
    assert.ok(smoothStamps[3]! > 0 && smoothStamps[3]! <= 1)

    const flattened = applyTwinBrushPaintToScene(
      makeTerrainScene({ sculptMode: "flatten", brushShape: "square" }),
      target,
      [10, 22.5, 5],
      [[10, 22.5, 5]],
    )
    const flatStamps = flattened.nodes![0]!.props!.sculptStamps as number[]
    assert.equal(flatStamps[5], 5, "Square flatten must emit code 5")
    assert.equal(flatStamps[3], 22.5, "Flatten must preserve sampled 3D hit elevation Y")

    const flattenedZero = applyTwinBrushPaintToScene(
      makeTerrainScene({ sculptMode: "flatten" }),
      target,
      [10, 22.5, 5],
      [[10, 22.5, 5]],
      { ctrlKey: true },
    )
    assert.equal((flattenedZero.nodes![0]!.props!.sculptStamps as number[])[3], 0)

    const holeCarved = applyTwinBrushPaintToScene(
      makeTerrainScene({ sculptMode: "hole" }),
      target,
      [0, 12, 0],
      [[0, 12, 0]],
    )
    const holeStamps = holeCarved.nodes![0]!.props!.sculptStamps as number[]
    assert.equal(holeStamps[5], 6)
    assert.equal(holeStamps[3], 1)

    const holeRestored = applyTwinBrushPaintToScene(
      makeTerrainScene({ sculptMode: "hole", brushShape: "square" }),
      target,
      [0, 0, 0],
      [[0, 0, 0]],
      { ctrlKey: true },
    )
    const restoreStamps = holeRestored.nodes![0]!.props!.sculptStamps as number[]
    assert.equal(restoreStamps[5], 7)
    assert.equal(restoreStamps[3], -1)

    // 4. Long drag stroke resamples smoothly up to 24 stamps without diluting height to 1/8th
    const longLine = Array.from({ length: 50 }, (_, i) => [i * 6, 0, 0] as [number, number, number])
    const resampled = resampleTerrainBrushStroke(longLine, 12, 24)
    assert.ok(resampled.length >= 16 && resampled.length <= 24)
    const longRidge = applyTwinBrushPaintToScene(
      makeTerrainScene({ brushSize: 40, brushStrength: 2 }),
      target,
      longLine[0]!,
      longLine,
    )
    const ridgeStamps = longRidge.nodes![0]!.props!.sculptStamps as number[]
    assert.ok(ridgeStamps.length >= 60, "long drag must emit dense continuous stamps")
    assert.ok(
      ridgeStamps[3]! >= 1.8,
      `long ridge per-stamp delta must not collapse to 1/N (got ${ridgeStamps[3]})`,
    )

    // 5. Mountain preset cycles seeds; Reset flat clears all stamps & heightmaps
    const m1 = buildTerrainMountainPresetPatch({ terrainMode: "flat", heightmapMaxHeight: 120 })
    assert.equal(m1.terrainMode, "alpine")
    assert.equal(m1.terrainSeed, 0)
    assert.equal(m1.heightmapMaxHeight, 120)
    const m2 = buildTerrainMountainPresetPatch(m1)
    assert.equal(m2.terrainSeed, 1)
    const resetPatch = buildTerrainResetFlatPatch()
    assert.equal(resetPatch.terrainMode, "flat")
    assert.deepEqual(resetPatch.sculptStamps, [])
    assert.deepEqual(resetPatch.layerPaintStamps, [])
    assert.equal(resetPatch.heightmapUrl, "")
    assert.equal(resetPatch["terrain-json-path"], "")

    // 6. Keyboard shortcut mapping ([ ] / Shift+[ ] / 1-5 / B) & adaptive stepping
    assert.equal(stepTerrainBrushSize(100, 1), 110)
    assert.equal(stepTerrainBrushSize(10, -1), 9)
    assert.equal(stepTerrainBrushStrength(1.0, 1), 1.2)
    assert.equal(stepTerrainBrushStrength(1.0, -1), 0.9)
    const growRes = resolveTerrainBrushShortcutPatch({
      code: "BracketRight",
      shiftKey: false,
      props: { brushSize: 100 },
      isTerrain: true,
      isTerrainLayer: false,
    })
    assert.equal(growRes?.patch.brushSize, 110)
    const strRes = resolveTerrainBrushShortcutPatch({
      code: "BracketLeft",
      shiftKey: true,
      props: { brushStrength: 2.0 },
      isTerrain: true,
      isTerrainLayer: false,
    })
    assert.equal(strRes?.patch.brushStrength, 1.8)
    const holeKey = resolveTerrainBrushShortcutPatch({
      code: "Digit5",
      shiftKey: false,
      props: { brushActive: false },
      isTerrain: true,
      isTerrainLayer: false,
    })
    assert.equal(holeKey?.patch.sculptMode, "hole")
    assert.equal(holeKey?.patch.brushActive, true)
    const pauseKey = resolveTerrainBrushShortcutPatch({
      code: "KeyB",
      shiftKey: false,
      props: { brushActive: true },
      isTerrain: true,
      isTerrainLayer: false,
    })
    assert.equal(pauseKey?.patch.brushActive, false)

    // 7. Unclamped terrain plane fallback reaches far corners of a 1000m terrain (unlike ±80m drop clamp)
    //    AND sky rays return null instead of snapping brush strokes to the world origin (0,0,0)
    const farPoint = resolve3dTerrainPlanePoint({
      localX: 850,
      localY: 350,
      width: 1000,
      height: 800,
      cameraPose: { position: [0, 320, 560], target: [0, 0, 0] },
      fovDeg: 45,
    })
    assert.ok(
      Math.hypot(farPoint[0], farPoint[2]) > 120,
      `terrain plane fallback must not clamp to ±80m box, got ${JSON.stringify(farPoint)}`,
    )
    const skyPoint = tryResolve3dTerrainPlanePoint({
      localX: 500,
      localY: 20,
      width: 1000,
      height: 800,
      cameraPose: { position: [0, 40, 260], target: [0, 40, 0] },
      fovDeg: 45,
    })
    assert.equal(skyPoint, null, "sky ray above horizon must return null instead of snapping to origin")

    // 8. Freshly inserted terrain defaults (no explicit brushSize/brushStrength/brushSoftness)
    //    must match toolbar/preview (R=50m, softness=0.1) and stay monotonic when strength rises 1.0 -> 1.2
    const freshScene: EditableScene = {
      view: "scene",
      cuboids: [],
      nodes: [root],
    }
    const freshClick = applyTwinBrushPaintToScene(freshScene, target, [0, 0, 0], [[0, 0, 0]])
    const freshStamps = freshClick.nodes![0]!.props!.sculptStamps as number[]
    assert.equal(freshStamps[2], 50, "default brushSize=100 must stamp radius=50m matching preview ring")
    assert.equal(freshStamps[4], 0.1, "default brushSoftness must match toolbar/preview 0.1")
    const bumpedClick = applyTwinBrushPaintToScene(
      makeTerrainScene({ brushSize: 100, brushStrength: 1.2, brushSoftness: 0.1 }),
      target,
      [0, 0, 0],
      [[0, 0, 0]],
    )
    const bumpedStamps = bumpedClick.nodes![0]!.props!.sculptStamps as number[]
    assert.ok(
      bumpedStamps[3]! > freshStamps[3]!,
      `increasing strength 1.0 -> 1.2 must strengthen sculpt (${freshStamps[3]} -> ${bumpedStamps[3]})`,
    )

    // 9. Ephemeral brush tool patches bypass Undo history pollution while geometry patches stay undoable
    assert.equal(isEphemeralBrushToolPatch({ brushSize: 120 }), true)
    assert.equal(
      isEphemeralBrushToolPatch({
        brushType: "sculpt",
        brushActive: true,
        sculptDirection: "smooth",
        sculptMode: "smooth",
      }),
      true,
    )
    assert.equal(isEphemeralBrushToolPatch({ sculptStamps: [] }), false)
    assert.equal(isEphemeralBrushToolPatch(buildTerrainMountainPresetPatch()), false)
    assert.equal(isEphemeralBrushToolPatch(buildTerrainResetFlatPatch()), false)
    assert.equal(isEphemeralBrushToolPatch({}), false)

    // 10. Shift+Wheel accumulator handles discrete mouse notches AND high-frequency macOS trackpad deltas
    assert.deepEqual(consumeBrushWheelDelta(0, 0, -120), { steps: 1, nextAccum: 0 })
    assert.deepEqual(consumeBrushWheelDelta(0, -100, 0), { steps: 1, nextAccum: 0 })
    let trackpadAccum = 0
    let trackpadSteps = 0
    for (let i = 0; i < 12; i += 1) {
      const r = consumeBrushWheelDelta(trackpadAccum, -4, 0)
      trackpadAccum = r.nextAccum
      trackpadSteps += r.steps
    }
    assert.equal(
      trackpadSteps,
      1,
      `12 gentle -4px macOS trackpad ticks (-48px total) must step once, not explode (got ${trackpadSteps})`,
    )
  })

  it("enforces full 1:1 live ShanHaiBi v4.7.14 水体 rework (tutorial link, 贴合法线贴图 visibility, units, custom-SSR-depth=false, alphaIndex=MAX_VALUE, ergonomic point drag/insert/delete, live preview cancel/restore, and emitterRiseHeights)", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    let doc = makeEmptyTwinDoc()

    const ocean = insertSurface(doc, byId.get("3d-water-ocean")!)
    doc = ocean.doc
    const lake = insertSurface(doc, byId.get("3d-water-lake")!, { interactiveClick: true })
    doc = lake.doc
    const pool = insertSurface(doc, byId.get("3d-water-pool")!, { interactiveClick: true })
    doc = pool.doc
    const river = insertSurface(doc, byId.get("3d-water-river")!, { interactiveClick: true })
    doc = river.doc
    const shallow = insertSurface(doc, byId.get("3d-shallow-water")!)
    doc = shallow.doc
    const brush = insertSurface(doc, byId.get("3d-material-brush")!)
    doc = brush.doc

    // 1. Exact live v4.7.14 node defaults: alphaIndex=Number.MAX_VALUE, custom-SSR-depth=false, NO ModelMaterialHeaderBar
    for (const node of [
      ocean.res.rootNode,
      lake.res.rootNode,
      pool.res.rootNode,
      river.res.rootNode,
      brush.res.rootNode,
    ]) {
      const opts = twinNodeToSchemaOptions(node)
      assert.equal(opts["custom-SSR-depth"], false, `${node.name} custom-SSR-depth must default false`)
      assert.equal(node.props?.alphaIndex, Number.MAX_VALUE, `${node.name} alphaIndex must default Number.MAX_VALUE`)
      const html = renderInspectorHtml(doc, node.id)
      assert.equal(html.includes("未绑定材质"), false, `${node.name} must NOT render ModelMaterialHeaderBar`)
    }

    // 2. Water materials: 查看教程 URL, 贴合法线贴图 ALWAYS visible even when reflection-texture is empty, 米 unit
    const waterMatDefs = kitPieceOptionDefinitionsFor("water-material")
    const waterMatMap = new Map(waterMatDefs.map((d) => [d.key, d]))
    const irrDef = waterMatMap.get("compute-irradiance-fragment")!
    assert.ok(irrDef, "water-material must define compute-irradiance-fragment")
    assert.equal(
      isKitOptionVisible(irrDef, { "reflection-texture": "" }, waterMatMap),
      true,
      "贴合法线贴图 must remain ALWAYS visible on water materials even when reflection-texture is empty",
    )
    assert.equal(waterMatMap.get("absorption-distance")?.unit, "米")

    for (const matId of [
      ocean.res.rootNode.materialId!,
      shallow.res.rootNode.materialId!,
      brush.res.rootNode.materialId!,
    ]) {
      const matHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: doc,
            selectedTarget: { kind: "material", id: matId },
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
          }),
        ),
      )
      assert.ok(
        matHtml.includes("https://www.shanhaibi.com/docs/v1/gm17ptb54wr6vaps/"),
        `Water material ${matId} must render 查看教程 doc link`,
      )
      assert.ok(matHtml.includes("贴合法线贴图"), `Water material ${matId} must render 贴合法线贴图`)
      assert.ok(matHtml.includes("米"), `Water material ${matId} must show 米 unit on 最大透明深度`)
    }

    // 3. Ergonomic authoring helpers: append, move, insert, remove, live stats, and shortcuts
    let lakeAuth = lake.res.surfaceAuthoring!
    lakeAuth = appendSurfaceAuthoringPoint(lakeAuth, [0, 1, 0])
    lakeAuth = appendSurfaceAuthoringPoint(lakeAuth, [20, 1, 0])
    lakeAuth = appendSurfaceAuthoringPoint(lakeAuth, [20, 1, 10])
    assert.deepEqual(computeSurfaceAuthoringStats(lakeAuth), {
      pointCount: 3,
      pathLengthM: 52.4,
      polygonAreaM2: 100,
    })

    // Insert vertex on edge 1->2 at [20, 1, 5] and move vertex 2 to [0, 1, 10] -> 20x10 rectangle = 200 m²
    lakeAuth = insertSurfaceAuthoringPoint(lakeAuth, 2, [0, 1, 10])
    assert.equal(lakeAuth.draftPoints.length, 4)
    assert.equal(computeSurfaceAuthoringStats(lakeAuth).polygonAreaM2, 200)
    lakeAuth = moveSurfaceAuthoringPoint(lakeAuth, 3, [0, 1, 20])
    assert.equal(lakeAuth.draftPoints[3]?.[2], 20)
    lakeAuth = removeSurfaceAuthoringPoint(lakeAuth, 3)
    assert.equal(lakeAuth.draftPoints.length, 3)

    // Live 3D preview updates scene node cleanly AND cancel still cleans up a live-previewed new node!
    const previewRes = applyLiveSurfaceAuthoringPreview(doc, lakeAuth)
    assert.equal(previewRes.applied, true)
    const previewNode = previewRes.nextScene.nodes?.find((n) => n.id === lakeAuth.nodeId)
    assert.equal((previewNode?.props?.points as unknown[])?.length, 3)
    const cancelNew = cancelSurfaceAuthoring(previewRes.nextScene, {
      ...lakeAuth,
      livePreviewApplied: true,
    })
    assert.equal(cancelNew.removedNewNode, true, "cancelling a live-previewed brand-new lake must remove it cleanly")
    assert.equal(
      cancelNew.nextScene.nodes?.some((n) => n.id === lakeAuth.nodeId),
      false,
    )

    // Cancelling an edited existing node with initialSnapshot restores original points verbatim
    const editedExistingState = {
      ...lakeAuth,
      isNewNode: false,
      livePreviewApplied: true,
      initialSnapshot: {
        position: [5, 1, 5] as [number, number, number],
        props: { points: [[0, 0, 0], [1, 0, 0], [1, 0, 1]] },
      },
    }
    const restoredExisting = cancelSurfaceAuthoring(previewRes.nextScene, editedExistingState)
    assert.equal(restoredExisting.removedNewNode, false)
    const restoredNode = restoredExisting.nextScene.nodes?.find((n) => n.id === lakeAuth.nodeId)
    assert.deepEqual(restoredNode?.position, [5, 1, 5])
    assert.equal((restoredNode?.props?.points as unknown[])?.length, 3)

    // River point insertion interpolates widths + keyboard shortcuts work cleanly
    let riverAuth = river.res.surfaceAuthoring!
    riverAuth = appendSurfaceAuthoringPoint(riverAuth, [0, 0, 0])
    riverAuth = appendSurfaceAuthoringPoint(riverAuth, [30, 0, 0])
    riverAuth = adjustRiverAuthoringWidth(riverAuth, 0, 8)
    riverAuth = adjustRiverAuthoringWidth(riverAuth, 1, 20)
    riverAuth = insertSurfaceAuthoringPoint(riverAuth, 0, [15, 0, 5])
    assert.deepEqual(riverAuth.draftWidths, [8, 14, 20], "inserted river midpoint must interpolate neighbor widths")
    assert.deepEqual(resolveWaterAuthoringShortcutAction("Enter", riverAuth), { type: "commit" })
    assert.deepEqual(resolveWaterAuthoringShortcutAction("Escape", riverAuth), { type: "cancel" })
    assert.deepEqual(resolveWaterAuthoringShortcutAction("2", riverAuth), {
      type: "setRiverMode",
      mode: "scaling",
    })
    assert.deepEqual(resolveWaterAuthoringShortcutAction("]", riverAuth, { shiftKey: true }), {
      type: "adjustRiverWidth",
      pointIndex: 1,
      deltaM: 5,
    })
    assert.deepEqual(resolveWaterAuthoringShortcutAction("Delete", riverAuth), {
      type: "removePoint",
      pointIndex: 1,
    })

    // Toolbar renders live stats + 撤销 during drawing, and 浅水模拟 toolbar exposes quick 暂停/重置/截取GIS深度
    const lakeToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        surfaceAuthoring: lakeAuth,
      }),
    )
    assert.ok(lakeToolbarHtml.includes("surface-authoring-stats"))
    assert.ok(lakeToolbarHtml.includes("100m²"))
    assert.ok(lakeToolbarHtml.includes("撤销"))
    const swToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinSurfaceViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: shallow.res.rootNode.id },
      }),
    )
    assert.ok(swToolbarHtml.includes("添加出水点"))
    assert.ok(swToolbarHtml.includes("暂停"))
    assert.ok(swToolbarHtml.includes("重置"))
    assert.ok(swToolbarHtml.includes("截取GIS深度"))

    // 4. ShallowWater producer ignore-y & rise-height syncs emitterRiseHeights for Rust SWE physics
    const producer = doc.nodes!.find(
      (n) => n.parentId === shallow.res.rootNode.id && n.props?.kitPieceType === "water-producer",
    )!
    const docWithRise: TwinSceneDocument = {
      ...doc,
      nodes: doc.nodes!.map((n) =>
        n.id === producer.id
          ? {
              ...n,
              props: {
                ...n.props,
                "water-producer-ignore-y": true,
                "water-producer-rise-height": 0.45,
              },
            }
          : n,
      ),
    }
    const syncedSwDoc = resyncShallowWaterOutflowPoints(docWithRise, shallow.res.rootNode.id)
    const syncedSwNode = syncedSwDoc.nodes!.find((n) => n.id === shallow.res.rootNode.id)!
    assert.deepEqual(syncedSwNode.props?.emitterRiseHeights, [0.45])
  })

  it("handles review regressions: surfaceAuthoringHidden clear on undo below minPoints, river width-scale/widths sync, Catmull-Rom corridor clamping, and emitterRiseHeights on append", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    let doc = makeEmptyTwinDoc()

    // 1. New interactive Lake starts hidden (`surfaceAuthoringHidden=true`), appears at 3 points,
    // and cleanly clears/hides again when undoing back to 2 points (< minPoints).
    const lake = insertSurface(doc, byId.get("3d-water-lake")!, { interactiveClick: true })
    doc = lake.doc
    assert.equal(lake.res.rootNode.props?.surfaceAuthoringHidden, true)
    let auth = lake.res.surfaceAuthoring!
    auth = appendSurfaceAuthoringPoint(auth, [0, 1, 0])
    auth = appendSurfaceAuthoringPoint(auth, [12, 1, 0])
    auth = appendSurfaceAuthoringPoint(auth, [12, 1, 12])
    const live3 = applyLiveSurfaceAuthoringPreview(doc, auth)
    assert.equal(live3.applied, true)
    const node3 = live3.nextScene.nodes!.find((n) => n.id === auth.nodeId)!
    assert.equal(node3.props?.surfaceAuthoringHidden, false)
    assert.equal((node3.props?.points as unknown[] | undefined)?.length, 3)

    const popped = popSurfaceAuthoringPoint({ ...auth, livePreviewApplied: true })
    const clearedDoc = clearLiveSurfaceAuthoringPreview(live3.nextScene, popped)
    const nodeCleared = clearedDoc.nodes!.find((n) => n.id === auth.nodeId)!
    assert.equal(nodeCleared.props?.surfaceAuthoringHidden, true)
    assert.deepEqual(nodeCleared.props?.points, [])

    // 2. River `width-scale` inspector edits scale `props.widths` proportionally & reconcile on re-edit.
    const river = insertSurface(doc, byId.get("3d-water-river")!, { interactiveClick: true })
    doc = river.doc
    let rAuth = river.res.surfaceAuthoring!
    rAuth = appendSurfaceAuthoringPoint(rAuth, [0, 0, 0])
    rAuth = appendSurfaceAuthoringPoint(rAuth, [30, 0, 0])
    rAuth = adjustRiverAuthoringWidth(rAuth, 1, 20) // [10, 20], mean=15 -> widthRatio=1.5
    const rCommit = validateAndCommitSurfaceAuthoring(doc, rAuth)
    assert.equal(rCommit.ok, true)
    if (rCommit.ok) {
      const rNode = rCommit.nextScene.nodes!.find((n) => n.id === rAuth.nodeId)!
      assert.deepEqual(rNode.props?.widths, [10, 20])
      assert.equal(rNode.props?.widthRatio, 1.5)
      const doubled = applyNodeSchemaOptionPatch(rNode, "width-scale", 3)
      assert.equal(doubled.props?.widthRatio, 3)
      assert.deepEqual(doubled.props?.widths, [20, 40])
      // External/stale doc where widthRatio=3 while widths=[10, 20] reconciles cleanly to [20, 40]
      assert.deepEqual(reconcileRiverDraftWidths([10, 20], 3, 2), [20, 40])
    }

    // 3. Catmull-Rom river corridor samples curved interior points and clamps acute hairpin inner banks.
    const hairpin = sampleCatmullRomRiverCorridor(
      [
        [0, 0, 0],
        [0, 0, 12],
        [4, 0, 14],
        [4, 0, 0],
      ],
      [40, 40, 40, 40],
      { smoothness: 0.5, useCurve: true, closed: false },
    )
    assert.ok(hairpin.centerline.length > 12, "Catmull-Rom corridor must sample curved interior rows")
    const minBankSpan = hairpin.leftBank.reduce((best, lb, i) => {
      const rb = hairpin.rightBank[i]!
      return Math.min(best, Math.hypot(rb[0] - lb[0], rb[2] - lb[2]))
    }, Number.POSITIVE_INFINITY)
    assert.ok(
      minBankSpan < 36,
      `Catmull-Rom hairpin corridor must clamp inner bank below 40m (got ${minBankSpan})`,
    )

    // 4. `appendShallowWaterProducer` keeps `emitterRiseHeights` synced alongside `outflowPoints`.
    const sw = insertSurface(doc, byId.get("3d-shallow-water")!)
    const prod1 = sw.doc.nodes!.find(
      (n) => n.parentId === sw.res.rootNode.id && n.props?.kitPieceType === "water-producer",
    )!
    const swWithRise: TwinSceneDocument = {
      ...sw.doc,
      nodes: sw.doc.nodes!.map((n) =>
        n.id === prod1.id
          ? {
              ...n,
              props: {
                ...n.props,
                "water-producer-ignore-y": true,
                "water-producer-rise-height": 0.6,
              },
            }
          : n,
      ),
    }
    const appended = appendShallowWaterProducer(
      resyncShallowWaterOutflowPoints(swWithRise, sw.res.rootNode.id),
      sw.res.rootNode.id,
      () => "p-next",
    )
    const swAfterAppend = appended.nextScene.nodes!.find((n) => n.id === sw.res.rootNode.id)!
    assert.deepEqual(swAfterAppend.props?.emitterRiseHeights, [0.6, -1])

    // 5. Lake/Pool `变换 > 偏移` (`offset`) updates live `node.position`, and gizmo drags reflect back in `offset`.
    const movedLakeNode = applyNodeSchemaOptionPatch(node3, "offset", [12, 5, -3])
    assert.deepEqual(movedLakeNode.position, [12, 5, -3])
    assert.deepEqual(movedLakeNode.props?.offset, [12, 5, -3])
    const gizmoDraggedLake = { ...movedLakeNode, position: [18, 7, 4] as [number, number, number] }
    assert.deepEqual(twinNodeToSchemaOptions(gizmoDraggedLake).offset, [18, 7, 4])
  })

  it("matches ShanHaiBi v4.7.14 modal gating and drop-position parity across terrain and water presets", () => {
    const byId = new Map(TWIN_3D_PRESETS.map((p) => [p.id, p]))
    // Only `地形` opens a creation config modal (both on drag-drop and double-click), and only prior to confirmation.
    assert.equal(shouldOpenTerrainCreateModal("3d-procedural-terrain", false), true)
    assert.equal(shouldOpenTerrainCreateModal("3d-procedural-terrain", true), false)
    for (const waterId of [
      "3d-water-ocean",
      "3d-water-lake",
      "3d-water-pool",
      "3d-water-river",
      "3d-shallow-water",
      "3d-material-brush",
    ]) {
      assert.equal(
        shouldOpenTerrainCreateModal(waterId, false),
        false,
        `${waterId} must not open a creation modal`,
      )
    }

    // Modal string draft parser supports clean typing, clamping, and empty/non-positive fallbacks.
    assert.deepEqual(
      parseTerrainCreateConfigDraft({ width: "500", height: "600", subdivisions: "64.9" }),
      { width: 500, height: 600, subdivisions: 64 },
    )
    assert.deepEqual(
      parseTerrainCreateConfigDraft({ width: "", height: "-5", subdivisions: "0" }),
      TERRAIN_CREATE_DEFAULTS,
    )
    assert.deepEqual(
      parseTerrainCreateConfigDraft({ width: "0.01", height: "0.05", subdivisions: "2" }),
      { width: 0.1, height: 0.1, subdivisions: 2 },
    )

    // Interactive point/path authoring triggers on both click and drag for lake/pool/river only.
    assert.equal(shouldStartInteractivePointWater("3d-water-lake"), true)
    assert.equal(shouldStartInteractivePointWater("3d-water-pool"), true)
    assert.equal(shouldStartInteractivePointWater("3d-water-river"), true)
    assert.equal(shouldStartInteractivePointWater("3d-water-ocean"), false)
    assert.equal(shouldStartInteractivePointWater("3d-shallow-water"), false)
    assert.equal(shouldStartInteractivePointWater("3d-material-brush"), false)
    assert.equal(shouldStartInteractivePointWater("3d-procedural-terrain"), false)

    // Spawn center sits flush on y = 0 for terrain (preserving dragged XZ or defaulting to [0,0,0]).
    assert.deepEqual(
      resolveTwinSurfaceSpawnCenter("3d-procedural-terrain", [12, 3.5, -8], [2, 0.7, 0], 1.4),
      [12, 0, -8],
    )
    assert.deepEqual(
      resolveTwinSurfaceSpawnCenter("3d-procedural-terrain", undefined, [2, 0.7, 0], 1.4),
      [0, 0, 0],
    )
    assert.deepEqual(
      resolveTwinSurfaceSpawnCenter("3d-water-ocean", [15, 9, -6], [2, 0.05, 0], 0.1),
      [15, 0.05, -6],
    )

    const terrainPreset = byId.get("3d-procedural-terrain")!
    const customTerrain = buildTwinSurfaceCreationResult<TwinLegacyCuboid>({
      sceneNodes: [],
      sceneMaterials: [],
      sceneCuboids: [],
      preset: terrainPreset,
      layerId: "layer-drag-terrain",
      layerSize: [...terrainPreset.defaultSize3D],
      center: resolveTwinSurfaceSpawnCenter("3d-procedural-terrain", [12, 4, -8], [0, 0, 0], 1.4),
      interactiveClick: false,
      makeId: () => "drag-1",
      terrainConfig: { width: 500, height: 600, subdivisions: 64 },
      buildLayer: ({ id, name, center, size }) => ({
        id,
        name,
        category: "3d",
        presetId: terrainPreset.id,
        center,
        size,
        color: [...terrainPreset.defaultColor],
      }),
    })
    assert.deepEqual(customTerrain.rootNode.position, [12, 0, -8])
    assert.equal(customTerrain.rootNode.props?.width, 500)
    assert.equal(customTerrain.rootNode.props?.height, 600)
    assert.equal(customTerrain.rootNode.props?.depth, 600)
    assert.equal(customTerrain.rootNode.props?.subdivisions, 64)
  })

  it("supports curvedPatch & parametricLine (solid/dashed/segments) draw bar, zero-residue cancel, and FlatBuffers XZ/segments round-trip", () => {
    const baseScene: TwinSceneDocument = {
      schemaVersion: 2,
      nodes: [
        {
          id: "node-cp-1",
          name: "曲线面片",
          kind: "primitive",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: { shape: "curvedPatch", width: 4, surfaceAuthoringHidden: true, points: [], polygonPoints: [] },
        },
        {
          id: "node-seg-1",
          name: "线段组",
          kind: "parametricLine",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: { lineType: "segments", lineWidth: 2, color: "#38bdf8", surfaceAuthoringHidden: true, points: [], segments: [] },
        },
      ],
      materials: [],
      cameras: [createDefaultTwinCamera()],
      sky: createDefaultTwinSkySettings(),
      sceneSettings: createDefaultTwinSceneSettings(),
    }

    // 1. CurvedPatch authoring: toolbar renders position/scaling controls, <2 pts fails, >=2 commits widths + polygonPoints.
    let cpState: SurfaceAuthoringState = {
      nodeId: "node-cp-1",
      layerId: "layer-cp-1",
      waterKind: "curvedPatch",
      minPoints: 2,
      offset: [0, 0.1, 0],
      centerMode: "keep",
      riverToolMode: "position",
      draftWidths: [],
      draftPoints: [],
      isNewNode: true,
    }
    const cpTooFew = validateAndCommitSurfaceAuthoring(baseScene, appendSurfaceAuthoringPoint(cpState, [0, 0, 0]))
    assert.equal(cpTooFew.ok, false)
    if (!cpTooFew.ok) assert.ok(cpTooFew.error.includes("2个点"))

    cpState = appendSurfaceAuthoringPoint(cpState, [0, 0, 0])
    cpState = appendSurfaceAuthoringPoint(cpState, [10, 0, 8])
    cpState = adjustRiverAuthoringWidth(cpState, 1, 6.5)
    assert.deepEqual(cpState.draftWidths, [3, 6.5])
    const cpToolbarHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinSurfaceViewportToolbar, {
          scene: baseScene,
          selectedTwinTarget: { kind: "node", id: "node-cp-1" },
          surfaceAuthoring: cpState,
        }),
      ),
    )
    assert.ok(cpToolbarHtml.includes("曲线面片点位绘制控制"))
    assert.ok(cpToolbarHtml.includes("曲线面片控制模式 scaling"))
    assert.ok(cpToolbarHtml.includes("2点"))

    const cpCommitted = validateAndCommitSurfaceAuthoring(baseScene, cpState)
    assert.equal(cpCommitted.ok, true)
    if (cpCommitted.ok) {
      const cpNode = cpCommitted.nextScene.nodes!.find((n) => n.id === "node-cp-1")!
      assert.equal(cpNode.props?.surfaceAuthoringHidden, false)
      assert.deepEqual(cpNode.props?.widths, [3, 6.5])
      // FlatBuffers primitive encoding must preserve XZ (not XY!) in polygonPoints.
      const [pType, pPayload] = encodeTwinNodePayload(cpNode.kind, cpNode.props)
      assert.equal(pType, TwinNodePayload.NodePrimitivePayload)
      const decodedPrim = decodeTwinNodePayload(pType, pPayload)
      assert.deepEqual(decodedPrim.polygonPoints, [
        [0, 0],
        [10, 8],
      ])
    }

    // Cancel on new node strips it cleanly with zero residue.
    const cancelled = cancelSurfaceAuthoring(baseScene, cpState)
    assert.equal(cancelled.removedNewNode, true)
    assert.equal(cancelled.nextScene.nodes?.some((n) => n.id === "node-cp-1"), false)

    // 2. ParametricLine (segments) authoring + FlatBuffers round-trip with lineType & lineWidth.
    let segState: SurfaceAuthoringState = {
      nodeId: "node-seg-1",
      layerId: "layer-seg-1",
      waterKind: "parametricLine",
      parametricLineKind: "segments",
      minPoints: 2,
      offset: [0, 0.2, 0],
      centerMode: "keep",
      draftPoints: [],
      isNewNode: true,
    }
    segState = appendSurfaceAuthoringPoint(segState, [0, 0, 0])
    segState = appendSurfaceAuthoringPoint(segState, [4, 0, 0])
    segState = appendSurfaceAuthoringPoint(segState, [10, 0, 0])
    segState = appendSurfaceAuthoringPoint(segState, [10, 0, 3])
    // Disjoint segments stats = 4m + 3m = 7.0m (NOT counting gap from (4,0,0) to (10,0,0)!).
    const segStats = computeSurfaceAuthoringStats(segState)
    assert.equal(segStats.pointCount, 4)
    assert.equal(segStats.pathLengthM, 7)

    const segCommitted = validateAndCommitSurfaceAuthoring(baseScene, segState)
    assert.equal(segCommitted.ok, true)
    if (segCommitted.ok) {
      const segNode = segCommitted.nextScene.nodes!.find((n) => n.id === "node-seg-1")!
      const committedSegs = Array.isArray(segNode.props?.segments) ? segNode.props.segments : []
      assert.equal(committedSegs.length, 2)
      const [lType, lPayload] = encodeTwinNodePayload(segNode.kind, segNode.props)
      assert.equal(lType, TwinNodePayload.NodeParametricLinePayload)
      const decodedLine = decodeTwinNodePayload(lType, lPayload)
      assert.equal(decodedLine.lineKind, "segmentGroup")
      assert.equal(decodedLine.lineType, "segments")
      assert.equal(decodedLine.width, 2)
      assert.equal(decodedLine.lineWidth, 2)
      assert.equal((decodedLine.segments as unknown[]).length, 2)
    }

    // Idle [编辑] button appears for both curvedPatch and parametricLine when selected,
    // but NOT for model-path (which renders its own TwinModelViewportToolbar).
    for (const nodeId of ["node-cp-1", "node-seg-1"]) {
      const idleHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinSurfaceViewportToolbar, {
            scene: baseScene,
            selectedTwinTarget: { kind: "node", id: nodeId },
            surfaceAuthoring: null,
          }),
        ),
      )
      assert.ok(idleHtml.includes('aria-label="编辑"'), `Expected idle 编辑 toolbar for ${nodeId}`)
    }
    const modelPathScene: TwinSceneDocument = {
      ...baseScene,
      nodes: [
        ...(baseScene.nodes ?? []),
        {
          id: "node-mpath-1",
          name: "模型路径",
          kind: "parametricLine",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: { kitPieceType: "model-path", points: [[0, 0, 0], [5, 0, 0]] },
        },
      ],
    }
    const modelPathHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinSurfaceViewportToolbar, {
          scene: modelPathScene,
          selectedTwinTarget: { kind: "node", id: "node-mpath-1" },
          surfaceAuthoring: null,
        }),
      ),
    )
    assert.equal(modelPathHtml, "", "TwinSurfaceViewportToolbar must not duplicate 编辑 for model-path")

    // 4. unselect-node clears both selected and highlighted flags cleanly.
    const hlStart = applyTwin3dFxActionToBoardScene(
      {
        nodes: [
          {
            id: "node-hl-test",
            name: "测试盒",
            kind: "primitive",
            visible: true,
            selectable: true,
            position: [0, 0, 0],
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            props: { shape: "box" } as Record<string, unknown>,
          },
        ],
        cuboids: [],
      },
      "highlight-node",
      { target: "node-hl-test", actionPayload: "#f59e0b" },
    )
    assert.equal(hlStart.scene.nodes?.[0]?.props?.highlighted, true)
    const hlCleared = applyTwin3dFxActionToBoardScene(hlStart.scene, "unselect-node", {
      target: "node-hl-test",
    })
    assert.equal(hlCleared.scene.nodes?.[0]?.props?.selected, false)
    assert.equal(hlCleared.scene.nodes?.[0]?.props?.highlighted, false)
  })
})
