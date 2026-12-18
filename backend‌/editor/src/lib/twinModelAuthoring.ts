/**
 * Pure-TypeScript 1:1 Shanhaibi v4.7.14 authoring helpers for all 6 Model (`模型`) node types:
 * 1. `场景模型` (`gltf`)
 * 2. `网格模型` (`mesh`)
 * 3. `网格模型实例` (`thin-instance` + `source-mesh-group`)
 * 4. `模型组` (`transform-node`)
 * 5. `库模型` (`model-manager-v2` / `model-piece-v2` / `inline-library-mesh` / `model-path`)
 * 6. `植被笔刷` (`tree-manager` + single `植被` container + `model-path`)
 *
 * ZERO React / DOM / JSON-blob dependencies (publish-safe, pure FlatBuffers `DTCD` typed props).
 */

import type {
  EditableLayer,
  EditableScene,
  Twin3DPreset,
  TwinSelectedTarget,
} from "@/lib/editorTypes"
import type { ModelManifest } from "@/lib/modelImportCore"
import type { Vector } from "@/lib/projects"
import { isMap3dAnyNode } from "@/lib/twinMap3dAuthoring"
import { isPlottingNode } from "@/lib/twinPlottingAuthoring"
import {
  getModelLibConfigSchemaForNode,
  getModelLibItemMeta,
  type ModelLibConfigSchema,
  type ModelLibLayerTreeNode,
} from "@/lib/twin3dModelLibCatalog"
import type {
  TwinMaterialDef,
  TwinSceneDocument,
  TwinSceneNode,
  TwinVector3,
} from "@/lib/twinSceneTypes"

export type ModelInspectorRole =
  | "scene-model"
  | "mesh"
  | "mesh-instance"
  | "source-mesh-group"
  | "model-group"
  | "library-manager"
  | "library-piece"
  | "library-inline-mesh"
  | "model-path"
  | "enclosure"
  | "enclosure-wall"
  | "vegetation-container"
  | "vegetation-brush"

export type ModelViewportToolMode =
  | "none"
  | "library-add"
  | "library-path"
  | "vegetation-add"
  | "vegetation-brush"
  | "vegetation-path"
  | "vegetation-erase"

export type ModelTransformGizmoMode = "translate" | "rotate" | "scale"

export interface LibraryPlacementOptions {
  rotationDeg: number
  randomRotation: boolean
  scale: number
  gridSnap: boolean
  snapStep: number
}

export const DEFAULT_LIBRARY_PLACEMENT_OPTIONS: LibraryPlacementOptions = {
  rotationDeg: 0,
  randomRotation: false,
  scale: 1,
  gridSnap: false,
  snapStep: 1,
}

export type ModelPathLineType = "straight" | "curve"
export type ModelPathArrangeMode = "count" | "spacing"

export interface ModelPathConfig {
  closed: boolean
  offset: TwinVector3
  lineType: ModelPathLineType
  arrangeMode: ModelPathArrangeMode
  count: number
  spacing: number
  randomSpacing: number
  followDirection?: boolean
  directionDeg: number
  directionVec3?: TwinVector3
  randomDirection?: number
  randomScale: number
  pathScale: TwinVector3
  waypoints: TwinVector3[]
}

export interface SampledPathTransform {
  position: TwinVector3
  rotationYDeg: number
  rotationDeg?: TwinVector3
  scale: TwinVector3
}

export interface VegetationBrushToolParams {
  mode: "add" | "brush" | "erase"
  brushRadius: number
  brushShape: "circle" | "square"
  paintDensity: number
  baseSize: number
  randomSize: boolean
  sizeBias: number
  rotationDeg: number
  randomRotation: boolean
}

export interface VegetationInstanceRecord {
  position: TwinVector3
  rotationYDeg: number
  scale: number
  modelUrl: string
  pathNodeId?: string
}

const MODEL_LIBRARY_SUBCATEGORIES = new Set([
  "建筑物",
  "交通工具",
  "室外装饰",
  "家具装饰",
  "设备",
  "交通设施",
  "人和动物",
  "环境",
  "商品样品",
  "交通套件",
  "农业基础",
  "工业套件",
  "室内家具",
  "机房套件",
  "医疗设备",
  "军事模型",
  "农作物",
])

const EXCLUDED_PRIMITIVE_KIT_PIECES = new Set([
  "ao-region",
  "decal",
  "ground",
  "clip-plane",
  "water-producer",
  "terrain-material-layer",
  "pbr-material-proxy",
])

function asNum(v: unknown, fb: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}

function asBool(v: unknown, fb: boolean): boolean {
  return typeof v === "boolean" ? v : fb
}

function asVec3(v: unknown, fb: TwinVector3): TwinVector3 {
  if (Array.isArray(v) && v.length >= 3) {
    const x = Number(v[0])
    const y = Number(v[1])
    const z = Number(v[2])
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      return [x, y, z]
    }
  }
  return fb
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function round3(v: number): number {
  return Number(v.toFixed(3))
}

function kitPieceTypeOf(node: TwinSceneNode | undefined): string {
  if (!node?.props) return ""
  const raw = node.props.kitPieceType ?? node.props.pieceType
  return typeof raw === "string" ? raw.trim() : ""
}

function isFolderNode(node: TwinSceneNode | undefined): boolean {
  if (!node?.props) return false
  return typeof node.props.folderRole === "string" && node.props.folderRole.length > 0
}

/** True when `node` is a `场景模型` (`gltf`), excluding 3D maps, library pieces & enclosure walls. */
export function isSceneModelRootNode(node: TwinSceneNode | undefined): boolean {
  if (!node || isMap3dAnyNode(node) || isPlottingNode(node)) return false
  const kpt = kitPieceTypeOf(node)
  if (kpt === "model-piece-v2" || kpt === "model-manager-v2" || kpt === "enclosure-wall") {
    return false
  }
  if (node.kind === "gltfModel") return true
  return kpt === "gltf"
}

/** True when `node` is a `库模型` manager container (`model-manager-v2`). */
export function isLibraryModelManagerNode(node: TwinSceneNode | undefined): boolean {
  if (!node || isMap3dAnyNode(node)) return false
  return kitPieceTypeOf(node) === "model-manager-v2"
}

/** True when `node` is a `库模型` placed instance (`model-piece-v2`). */
export function isLibraryModelPieceNode(node: TwinSceneNode | undefined): boolean {
  if (!node || isMap3dAnyNode(node)) return false
  return kitPieceTypeOf(node) === "model-piece-v2"
}

/** True when `node` is an inline child mesh inside a library model (`内联库高性能模型`). */
export function isLibraryInlineMeshNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return kitPieceTypeOf(node) === "inline-library-mesh"
}

/** True when `node` is a `源网格组` (`source-mesh-group`) holding linked `thin-instance` nodes. */
export function isSourceMeshGroupNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return kitPieceTypeOf(node) === "source-mesh-group"
}

/** True when `node` is a `网格模型实例` (`thin-instance` / `instancedMesh`). */
export function isModelInstanceNode(node: TwinSceneNode | undefined): boolean {
  if (!node || isMap3dAnyNode(node) || isPlottingNode(node)) return false
  return node.kind === "instancedMesh" || kitPieceTypeOf(node) === "thin-instance"
}

/** True when `node` is a `模型路径` child of a library model or vegetation brush. */
export function isModelPathNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return kitPieceTypeOf(node) === "model-path"
}

/** True when `node` is a `圈地` (`enclosure`) spline enclosure group (e.g. `铁轨`). */
export function isEnclosureNode(node: TwinSceneNode | undefined): boolean {
  if (!node || isMap3dAnyNode(node) || isPlottingNode(node)) return false
  return kitPieceTypeOf(node) === "enclosure"
}

/** True when `node` is a `围墙` (`enclosure-wall`) child swept/tiled along an enclosure spline. */
export function isEnclosureWallNode(node: TwinSceneNode | undefined): boolean {
  if (!node || isMap3dAnyNode(node) || isPlottingNode(node)) return false
  return kitPieceTypeOf(node) === "enclosure-wall"
}

/** True when `node` edits viewport ground-pick spline control points (`model-path` or `enclosure`). */
export function isSplinePathEditableNode(node: TwinSceneNode | undefined): boolean {
  return isModelPathNode(node) || isEnclosureNode(node)
}

/** True when `node` is the single `植被` container (`vegetation-group` / `folderRole === "vegetation"`). */
export function isVegetationContainerNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return (
    kitPieceTypeOf(node) === "vegetation-group" ||
    node.props?.folderRole === "vegetation"
  )
}

/** True when `node` is a `植被笔刷` (`tree-manager` / `vegetationBrush`). */
export function isVegetationBrushNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return node.kind === "vegetationBrush" || kitPieceTypeOf(node) === "tree-manager"
}

/** True when `node` is a `网格模型` (`mesh` inside a `场景模型`, distinct from `基础模型 -> 形状` primitives). */
export function isModelMeshNode(node: TwinSceneNode | undefined): boolean {
  if (!node || isMap3dAnyNode(node) || isPlottingNode(node)) return false
  const kpt = kitPieceTypeOf(node)
  if (
    kpt === "model-piece-v2" ||
    kpt === "model-manager-v2" ||
    kpt === "inline-library-mesh" ||
    kpt === "model-path" ||
    EXCLUDED_PRIMITIVE_KIT_PIECES.has(kpt)
  ) {
    return false
  }
  return kpt === "mesh" || node.props?.gltfSubMesh === true
}

/** True when `node` is a `模型组` (`transform-node`), excluding special containers/folders/FX groups. */
export function isModelGroupNode(node: TwinSceneNode | undefined): boolean {
  if (!node || isMap3dAnyNode(node) || isPlottingNode(node)) return false
  if (node.kind !== "transformGroup") return false
  if (isFolderNode(node)) return false
  const kpt = kitPieceTypeOf(node)
  if (
    kpt === "model-manager-v2" ||
    kpt === "source-mesh-group" ||
    kpt === "inline-library-mesh" ||
    kpt === "vegetation-group" ||
    kpt === "animation" ||
    kpt === "physics-constraint" ||
    kpt === "particle-system-set" ||
    kpt === "terrain-material-layer" ||
    kpt === "pbr-material-proxy" ||
    kpt === "ao-region" ||
    kpt === "volumetric-layer" ||
    kpt === "model-layer" ||
    kpt === "water-producer" ||
    kpt === "enclosure" ||
    kpt === "enclosure-wall"
  ) {
    return false
  }
  return (
    kpt === "" ||
    kpt === "transform-node" ||
    kpt === "piece-group" ||
    kpt === "inline-primitive-leaf" ||
    kpt === "model"
  )
}

/** Resolves which of the 6+ model inspector templates applies to `node`, or `null` for non-model nodes. */
export function resolveModelInspectorRole(
  node: TwinSceneNode | undefined,
): ModelInspectorRole | null {
  if (!node) return null
  if (isVegetationContainerNode(node)) return "vegetation-container"
  if (isVegetationBrushNode(node)) return "vegetation-brush"
  if (isEnclosureWallNode(node)) return "enclosure-wall"
  if (isEnclosureNode(node)) return "enclosure"
  if (isModelPathNode(node)) return "model-path"
  if (isLibraryModelManagerNode(node)) return "library-manager"
  if (isLibraryModelPieceNode(node)) return "library-piece"
  if (isLibraryInlineMeshNode(node)) return "library-inline-mesh"
  if (isSourceMeshGroupNode(node)) return "source-mesh-group"
  if (isModelInstanceNode(node)) return "mesh-instance"
  if (isSceneModelRootNode(node)) return "scene-model"
  if (isModelMeshNode(node)) return "mesh"
  if (isModelGroupNode(node)) return "model-group"
  return null
}

export function isModelRelatedNode(node: TwinSceneNode | undefined): boolean {
  return resolveModelInspectorRole(node) !== null
}

/** Human-readable Shanhaibi v4.7.14 header subtitle for a model inspector role. */
export function modelRoleSubtitle(role: ModelInspectorRole): string {
  switch (role) {
    case "scene-model":
      return "场景模型"
    case "mesh":
      return "网格模型(Mesh)"
    case "mesh-instance":
      return "网格模型实例"
    case "source-mesh-group":
      return "源网格组"
    case "model-group":
      return "模型组"
    case "library-manager":
    case "library-piece":
      return "库模型"
    case "library-inline-mesh":
      return "内联库高性能模型"
    case "model-path":
      return "模型路径"
    case "enclosure":
      return "圈地"
    case "enclosure-wall":
      return "围墙"
    case "vegetation-container":
      return "子组件组"
    case "vegetation-brush":
      return "植被笔刷"
  }
}

/** True when `node` is a descendant of a `场景模型` whose `show-children` / `showSubElements` is `false`. */
export function isModelChildHiddenByShowChildren(
  node: TwinSceneNode,
  allNodes: readonly TwinSceneNode[],
): boolean {
  let parentId = node.parentId
  let depth = 0
  while (parentId && depth < 16) {
    const parent = allNodes.find((n) => n.id === parentId)
    if (!parent) break
    if (isSceneModelRootNode(parent)) {
      const show =
        typeof parent.props?.["show-children"] === "boolean"
          ? parent.props["show-children"]
          : typeof parent.props?.showSubElements === "boolean"
            ? parent.props.showSubElements
            : true
      if (!show) return true
    }
    parentId = parent.parentId
    depth += 1
  }
  return false
}

const WHOLE_SCENE_GLB_PRESET_IDS: ReadonlySet<string> = new Set([
  "3d-glb-future-city",
  "3d-glb-party-building",
  "3d-glb-glow-city-red",
  "3d-glb-glow-city-blue",
  "3d-glb-ancient-town",
  "3d-glb-guiyang-ref",
  "3d-glb-ground-base",
  "3d-glb-oblique-sample",
])

/** True when a 3D catalog preset uses `traffic-rail-enclosure` (`圈地 -> 围墙`) spline mode. */
export function isRailEnclosureCatalogPreset(
  preset: Partial<Twin3DPreset> | undefined,
): boolean {
  if (!preset) return false
  const schemaId =
    typeof preset.nodeProps?.configSchema === "string"
      ? preset.nodeProps.configSchema
      : typeof preset.nodeProps?.modellibSchemaId === "string"
        ? preset.nodeProps.modellibSchemaId
        : ""
  return (
    schemaId === "traffic-rail-enclosure" ||
    preset.id === "3d-modellib-traffic-rail-track"
  )
}

/** Returns whether a 3D catalog preset represents a `模型库` library model (`model-manager-v2`). */
export function isLibraryModelCatalogPreset(preset: Partial<Twin3DPreset>): boolean {
  if (preset.twinCategory !== "model") return false
  if (isRailEnclosureCatalogPreset(preset)) return false
  if (preset.id && WHOLE_SCENE_GLB_PRESET_IDS.has(preset.id)) return false
  if (preset.nodeKind === "vegetationBrush" || preset.subCategory === "植被") return false
  if (preset.subCategory === "3D地图" || preset.subCategory === "全景天空" || preset.subCategory === "精灵图") {
    return false
  }
  if (preset.nodeKind === "marker" || preset.nodeKind === "water") return false
  if (preset.subGroup === "模型库" || preset.subGroup === "模型套件") {
    return Boolean(preset.subCategory && MODEL_LIBRARY_SUBCATEGORIES.has(preset.subCategory))
  }
  return false
}

/** Returns whether a library catalog preset has its mesh origin anchored at base center (`min_y = 0`). */
export function isOriginAtBaseLibraryPreset(
  preset?: { nodeProps?: Record<string, unknown> } | null,
): boolean {
  return preset?.nodeProps?.originAtBase === true
}

/** Resolves initial spawn center for library models: `min_y = 0` GLBs rest directly on `y = 0` or picked surface Y. */
export function resolveLibraryModelSpawnCenter(params: {
  size: TwinVector3
  explicitCenter?: TwinVector3
  placedCenter: TwinVector3
  originAtBase: boolean
}): TwinVector3 {
  const clampXZ = (v: number) => Math.max(-10_000, Math.min(10_000, v))
  if (params.explicitCenter) {
    const y = params.originAtBase
      ? Number(clampXZ(params.explicitCenter[1] ?? 0).toFixed(2))
      : Number((params.size[1] / 2).toFixed(2))
    return [
      clampXZ(params.explicitCenter[0]),
      y,
      clampXZ(params.explicitCenter[2]),
    ]
  }
  return params.originAtBase
    ? [params.placedCenter[0], 0, params.placedCenter[2]]
    : params.placedCenter
}

/** Returns whether a 3D catalog preset represents a `植被` brush species. */
export function isVegetationCatalogPreset(preset: Partial<Twin3DPreset>): boolean {
  return (
    preset.nodeKind === "vegetationBrush" ||
    preset.subCategory === "植被" ||
    preset.id === "3d-green-belt" ||
    preset.id === "3d-vegetation-willow-brush" ||
    preset.id === "tree-manager"
  )
}

/**
 * Returns `true` when every key in `patch` is an editor-only transient brush/tool UI control
 * (e.g. toggling `添加/笔刷/橡皮` or adjusting brush radius/density/size/rotation), which should
 * update live state silently without polluting Undo history or forcing a 3D scene rebuild.
 */
const TRANSIENT_MODEL_BRUSH_PROP_KEYS: ReadonlySet<string> = new Set([
  "paintActive",
  "vegetationToolMode",
  "brushRadius",
  "brush-radius",
  "brush-shape",
  "density",
  "paint-density",
  "paint-base-size",
  "enable-random-paint-size",
  "paint-size-bias",
  "paint-rotation",
  "enable-random-paint-rotation",
  "sizeMin",
  "sizeMax",
  "rotMinDeg",
  "rotMaxDeg",
])

export function isTransientModelBrushPropPatch(patch: Record<string, unknown>): boolean {
  const keys = Object.keys(patch)
  return keys.length > 0 && keys.every((k) => TRANSIENT_MODEL_BRUSH_PROP_KEYS.has(k))
}

/** Counts active instances for a `库模型` manager, `源网格组`, or `植被笔刷` to render `[count]` badge in the tree. */
export function countModelNodeInstances(
  node: TwinSceneNode,
  allNodes: readonly TwinSceneNode[],
): number | null {
  if (isLibraryModelManagerNode(node)) {
    // Live ShanHaiBi v4.7.14 counts both placed pieces (`model-piece-v2`) and child `模型路径` (`model-path`).
    return allNodes.filter(
      (n) =>
        n.parentId === node.id && (isLibraryModelPieceNode(n) || isModelPathNode(n)),
    ).length
  }
  if (isSourceMeshGroupNode(node)) {
    return allNodes.filter(
      (n) => n.parentId === node.id && isModelInstanceNode(n),
    ).length
  }
  if (isVegetationBrushNode(node)) {
    return Array.isArray(node.props?.instances) ? node.props.instances.length : 0
  }
  return null
}

/** Parse multi-level `lod-radius` thresholds into a sorted ascending finite number array (e.g. `[30, 5000]`). */
export function parseLodRadiusLevels(props: Record<string, unknown> | undefined): number[] {
  const raw = props?.["lod-radius"] ?? props?.lodRadiusLevels
  const parsed: number[] = []
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const n = Number(item)
      if (Number.isFinite(n) && n > 0) parsed.push(Number(n.toFixed(2)))
    }
  } else if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    parsed.push(Number(raw.toFixed(2)))
  } else if (typeof raw === "string") {
    const matches = raw.match(/\d+(?:\.\d+)?/g)
    if (matches) {
      for (const m of matches) {
        const n = Number(m)
        if (Number.isFinite(n) && n > 0) parsed.push(Number(n.toFixed(2)))
      }
    }
  }
  if (parsed.length === 0) {
    const lodDist = asNum(props?.lodDistance, 30)
    const cullDist = asNum(props?.cullDistance, 5000)
    if (cullDist > lodDist) return [lodDist, cullDist]
    return [Math.max(1, lodDist), Math.max(lodDist + 100, 5000)]
  }
  parsed.sort((a, b) => a - b)
  return parsed
}

/** Builds typed props patch synchronizing multi-level `lod-radius` with scalar `lodDistance`/`cullDistance`. */
export function buildLodRadiusPropsPatch(levels: readonly number[]): Record<string, unknown> {
  const clean = levels
    .filter((v) => Number.isFinite(v) && v > 0)
    .map((v) => Number(v.toFixed(2)))
    .sort((a, b) => a - b)
  const effective = clean.length > 0 ? clean : [30, 5000]
  return {
    "lod-radius": effective,
    lodDistance: effective[0]!,
    cullDistance: effective[effective.length - 1]!,
  }
}

function uniqueName(existing: ReadonlySet<string>, base: string): string {
  const trimmed = base.trim() || "未命名"
  if (!existing.has(trimmed)) return trimmed
  let idx = 2
  while (existing.has(`${trimmed} ${idx}`)) idx += 1
  return `${trimmed} ${idx}`
}

/**
 * Expands a WASM-generated `ModelManifest` into child `TwinSceneNode[]` and `TwinMaterialDef[]`
 * under a `场景模型` root (`gltf`), creating:
 * - `模型组` (`transform-node`)
 * - `网格模型` (`mesh`)
 * - `源网格组` (`source-mesh-group`) + `网格模型实例` (`thin-instance`) for shared meshes
 */
export function expandImportedModelManifest(params: {
  rootNodeId: string
  rootName: string
  assetUrl: string
  manifest: ModelManifest
  existingMaterials?: readonly TwinMaterialDef[]
  makeId: () => string
}): {
  childNodes: TwinSceneNode[]
  rootChildIds: string[]
  createdMaterials: TwinMaterialDef[]
  rootPropsPatch: Record<string, unknown>
} {
  const { rootNodeId, rootName, assetUrl, manifest, existingMaterials = [], makeId } = params
  const existingMatNames = new Set(existingMaterials.map((m) => m.name))
  const createdMaterials: TwinMaterialDef[] = []
  const matIdByIndex = new Map<number, string>()

  const hasUnstyledMesh = manifest.nodes.some(
    (n) =>
      (n.kind === "mesh" || n.kind === "meshInstance" || n.meshIndex !== null) &&
      n.materialIndex === null,
  )
  const rawMats = [...manifest.materials]
  let defaultMatId: string | undefined

  for (const mat of rawMats) {
    const matId = `mat-${makeId()}`
    const name = uniqueName(existingMatNames, mat.name || `${rootName}_材质${mat.index + 1}`)
    existingMatNames.add(name)
    matIdByIndex.set(mat.index, matId)
    const transparencyMode =
      mat.alphaMode === "mask"
        ? "alphaTest"
        : mat.alphaMode === "blend" || mat.alpha < 0.999
          ? "alphaBlend"
          : "opaque"
    createdMaterials.push({
      id: matId,
      name,
      kind: "pbr",
      pbr: {
        lit: true,
        unlit: false,
        disableLighting: false,
        ior: 1.51,
        backfaceCulling: !mat.doubleSided,
        twoSidedLighting: mat.doubleSided,
        receiveVideoFusion: true,
        receiveSnow: true,
        receiveWater: true,
        receiveAoRegion: true,
        albedoColor: mat.baseColorHex || "#cbd5e1",
        metallic: clamp(mat.metallic, 0, 1),
        roughness: clamp(mat.roughness, 0.04, 1),
        emissiveColor: mat.emissiveHex || "#000000",
        emissiveIntensity: mat.emissiveHex && mat.emissiveHex !== "#000000" ? 1 : 0,
        alpha: clamp(mat.alpha, 0, 1),
        transparencyMode,
      },
      props: {
        sourceModelRootId: rootNodeId,
        sourceModelUrl: assetUrl,
        gltfMaterialName: mat.name || name,
        gltfMaterialIndex: mat.index,
      },
    })
  }

  if (hasUnstyledMesh) {
    const fallbackId = `mat-${makeId()}`
    const fallbackName = uniqueName(existingMatNames, "__GLTFLoader._default")
    existingMatNames.add(fallbackName)
    defaultMatId = fallbackId
    createdMaterials.push({
      id: fallbackId,
      name: fallbackName,
      kind: "pbr",
      pbr: {
        lit: true,
        unlit: false,
        disableLighting: false,
        ior: 1.51,
        backfaceCulling: true,
        twoSidedLighting: false,
        receiveVideoFusion: true,
        receiveSnow: true,
        receiveWater: true,
        receiveAoRegion: true,
        albedoColor: "#ffffff",
        metallic: 0,
        roughness: 0.85,
        emissiveColor: "#000000",
        emissiveIntensity: 0,
        alpha: 1,
        transparencyMode: "opaque",
      },
      props: {
        sourceModelRootId: rootNodeId,
        sourceModelUrl: assetUrl,
        gltfMaterialName: "__GLTFLoader._default",
        gltfMaterialIndex: rawMats.length,
      },
    })
  }

  // Group shared-mesh instances under `source-mesh-group` containers.
  const instanceGroupByNodeIndex = new Map<number, { groupNodeId: string; sourceName: string }>()
  const sourceGroupNodes: TwinSceneNode[] = []
  const sourceGroupChildren = new Map<string, string[]>()

  for (const grp of manifest.instanceGroups) {
    const groupNodeId = `node-${makeId()}`
    const sourceName = grp.sourceName || `源网格_${grp.meshIndex + 1}`
    sourceGroupChildren.set(groupNodeId, [])
    sourceGroupNodes.push({
      id: groupNodeId,
      name: `${sourceName} (源网格组)`,
      parentId: rootNodeId,
      kind: "transformGroup",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      children: [],
      props: {
        kitPieceType: "source-mesh-group",
        gltfRootId: rootNodeId,
        sourceMeshIndex: grp.meshIndex,
        sourceMeshName: sourceName,
        sourceModelUrl: assetUrl,
        "child-selection-exclusive": false,
      },
    })
    for (const ni of grp.nodeIndices) {
      instanceGroupByNodeIndex.set(ni, { groupNodeId, sourceName })
    }
  }

  const nodeIdByManifestIdx = new Map<number, string>()
  for (const mn of manifest.nodes) {
    nodeIdByManifestIdx.set(mn.index, `node-${makeId()}`)
  }

  const childIdsByParent = new Map<string, string[]>()
  const pushChild = (parentId: string, childId: string) => {
    const list = childIdsByParent.get(parentId) ?? []
    list.push(childId)
    childIdsByParent.set(parentId, list)
  }

  for (const grpNode of sourceGroupNodes) {
    pushChild(rootNodeId, grpNode.id)
  }

  const createdNodes: TwinSceneNode[] = []
  for (const mn of manifest.nodes) {
    const nodeId = nodeIdByManifestIdx.get(mn.index)!
    const instGrp = instanceGroupByNodeIndex.get(mn.index)
    const parentId = instGrp
      ? instGrp.groupNodeId
      : mn.parentIndex !== null && nodeIdByManifestIdx.has(mn.parentIndex)
        ? nodeIdByManifestIdx.get(mn.parentIndex)!
        : rootNodeId
    pushChild(parentId, nodeId)
    if (instGrp) {
      sourceGroupChildren.get(instGrp.groupNodeId)?.push(nodeId)
    }

    const isMeshNode =
      instGrp !== undefined ||
      mn.kind === "mesh" ||
      mn.kind === "meshInstance" ||
      mn.meshIndex !== null
    const materialId =
      mn.materialIndex !== null
        ? matIdByIndex.get(mn.materialIndex)
        : isMeshNode
          ? defaultMatId
          : undefined
    const boundsHalfExtents: TwinVector3 | undefined =
      mn.boundsMin && mn.boundsMax
        ? [
            Math.max(0.1, round3((mn.boundsMax[0] - mn.boundsMin[0]) * 0.5)),
            Math.max(0.1, round3((mn.boundsMax[1] - mn.boundsMin[1]) * 0.5)),
            Math.max(0.1, round3((mn.boundsMax[2] - mn.boundsMin[2]) * 0.5)),
          ]
        : undefined

    const basePos: TwinVector3 = [round3(mn.position[0]), round3(mn.position[1]), round3(mn.position[2])]
    const baseRot: TwinVector3 = [
      round3(mn.rotationDeg[0]),
      round3(mn.rotationDeg[1]),
      round3(mn.rotationDeg[2]),
    ]
    const baseScale: TwinVector3 = [round3(mn.scale[0]), round3(mn.scale[1]), round3(mn.scale[2])]

    if (instGrp || mn.kind === "meshInstance") {
      createdNodes.push({
        id: nodeId,
        name: mn.name || `实例_${mn.index + 1}`,
        parentId,
        kind: "instancedMesh",
        visible: true,
        nightOnly: false,
        selectable: false,
        highlightOnPick: true,
        highlightColor: "#ffff00",
        position: basePos,
        rotationDeg: baseRot,
        scale: baseScale,
        ...(materialId ? { materialId } : {}),
        castShadows: true,
        receiveShadows: true,
        opacity: 1,
        collision: false,
        children: [],
        props: {
          kitPieceType: "thin-instance",
          gltfSubMesh: true,
          gltfRootId: rootNodeId,
          gltfMeshName: mn.name,
          sourceMeshGroupId: instGrp?.groupNodeId ?? "",
          sourceMeshName: instGrp?.sourceName ?? mn.name,
          sourceModelUrl: "",
          "sync-rotation": true,
          "allow-unhighlight-on-pick": true,
          "receive-decal": true,
          billboard: "0",
          "use-vertex-color": false,
          "vertex-color": "#ffffff",
          "custom-SSR-depth": false,
          "SSR-depth": 10,
          vertexCount: mn.vertexCount,
          triangleCount: mn.triangleCount,
          ...(boundsHalfExtents ? { boundsHalfExtents } : {}),
        },
      })
    } else if (mn.kind === "mesh") {
      createdNodes.push({
        id: nodeId,
        name: mn.name || `网格_${mn.index + 1}`,
        parentId,
        kind: "primitive",
        visible: true,
        nightOnly: false,
        selectable: false,
        highlightOnPick: true,
        highlightColor: "#ffff00",
        position: basePos,
        rotationDeg: baseRot,
        scale: baseScale,
        ...(materialId ? { materialId } : {}),
        castShadows: true,
        receiveShadows: true,
        opacity: 1,
        collision: false,
        children: [],
        props: {
          kitPieceType: "mesh",
          shape: "box",
          gltfSubMesh: true,
          gltfRootId: rootNodeId,
          gltfMeshName: mn.name,
          "sync-rotation": true,
          "allow-unhighlight-on-pick": true,
          "receive-decal": true,
          billboard: "0",
          "exclude-from-shallow-water": false,
          "use-vertex-color": false,
          "vertex-color": "#ffffff",
          alphaIndex: 0,
          "custom-SSR-depth": false,
          "SSR-depth": 10,
          "is-floor": false,
          "heat-distortion": false,
          "always-render": false,
          "camera-frustum-check": false,
          "check-frustum-camera": "activeCamera",
          room: false,
          "room-inside-culling": true,
          "room-outside-culling": true,
          "room-sky-culling": true,
          "room-foliage-culling": true,
          vertexCount: mn.vertexCount,
          triangleCount: mn.triangleCount,
          ...(boundsHalfExtents ? { boundsHalfExtents } : {}),
        },
      })
    } else {
      createdNodes.push({
        id: nodeId,
        name: mn.name || `模型组_${mn.index + 1}`,
        parentId,
        kind: "transformGroup",
        visible: true,
        nightOnly: false,
        selectable: false,
        highlightOnPick: true,
        highlightColor: "#ffff00",
        position: basePos,
        rotationDeg: baseRot,
        scale: baseScale,
        children: [],
        props: {
          kitPieceType: "transform-node",
          gltfSubGroup: true,
          gltfRootId: rootNodeId,
          gltfNodeName: mn.name,
          "child-selection-exclusive": false,
          "sync-rotation": true,
          "allow-unhighlight-on-pick": true,
          "face-camera-y": false,
        },
      })
    }
  }

  const allChildren: TwinSceneNode[] = [
    ...sourceGroupNodes.map((g) => ({
      ...g,
      children: sourceGroupChildren.get(g.id) ?? [],
    })),
    ...createdNodes.map((n) => ({
      ...n,
      children: childIdsByParent.get(n.id) ?? [],
    })),
  ]

  const rootPropsPatch: Record<string, unknown> = {
    kitPieceType: "gltf",
    modelUrl: assetUrl,
    gltfUrl: assetUrl,
    model: assetUrl,
    showSubElements: true,
    "show-children": true,
    "warmup-enabled": false,
    "child-selection-exclusive": true,
    "sync-rotation": true,
    "allow-unhighlight-on-pick": true,
    animationClips: manifest.animationClips,
    importSourceFormat: manifest.sourceFormat,
    importOutputFormat: manifest.outputFormat,
    boundsMin: manifest.boundsMin,
    boundsMax: manifest.boundsMax,
    importOriginalBytes: manifest.stats.originalBytes,
    importOptimizedBytes: manifest.stats.optimizedBytes,
    importTriangles: manifest.stats.optimizedTriangles,
    importVertices: manifest.stats.optimizedVertices,
    importDrawCalls: manifest.stats.estimatedDrawCalls,
  }

  return {
    childNodes: allChildren,
    rootChildIds: childIdsByParent.get(rootNodeId) ?? [],
    createdMaterials,
    rootPropsPatch,
  }
}

/**
 * Expands a WASM-parsed `ModelManifest` under an existing unexpanded `场景模型` (`gltf`) root
 * (e.g. a built-in catalog city/campus GLB or legacy scene root), staying idempotent if already expanded.
 */
export function expandSceneModelSubmeshesWithManifest<
  TScene extends { nodes?: TwinSceneNode[]; materials?: TwinMaterialDef[] },
>(params: {
  scene: TScene
  rootNodeId: string
  manifest: ModelManifest
  makeId: () => string
}): {
  nextScene: TScene
  expandedCount: number
} {
  const { scene, rootNodeId, manifest, makeId } = params
  const nodes = scene.nodes ?? []
  const root = nodes.find((n) => n.id === rootNodeId)
  if (!root || !isSceneModelRootNode(root)) {
    return { nextScene: scene, expandedCount: 0 }
  }
  const alreadyExpanded = nodes.some(
    (n) => n.parentId === rootNodeId || n.props?.gltfRootId === rootNodeId,
  )
  if (alreadyExpanded) {
    return { nextScene: scene, expandedCount: 0 }
  }
  const assetUrl =
    (typeof root.props?.modelUrl === "string" && root.props.modelUrl) ||
    (typeof root.props?.gltfUrl === "string" && root.props.gltfUrl) ||
    ""
  const expanded = expandImportedModelManifest({
    rootNodeId: root.id,
    rootName: root.name,
    assetUrl,
    manifest,
    existingMaterials: scene.materials ?? [],
    makeId,
  })
  const preservedRootProps: Record<string, unknown> = {}
  for (const key of [
    "show-children",
    "showSubElements",
    "warmup-enabled",
    "enable-warmup",
    "controlVisibleNameField",
    "visible-mesh-name",
    "controlVisibleValueField",
    "visible-mesh-value",
    "controlColorNameField",
    "color-mesh-name",
    "controlColorValueField",
    "color-mesh-value",
    "publicDataSourceId",
    "sourceLayerId",
    "fileName",
  ]) {
    if (root.props?.[key] !== undefined) {
      preservedRootProps[key] = root.props[key]
    }
  }
  const updatedNodes = nodes.map((n) =>
    n.id === root.id
      ? {
          ...n,
          children: [
            ...new Set([...(Array.isArray(n.children) ? n.children : []), ...expanded.rootChildIds]),
          ],
          props: {
            ...n.props,
            ...expanded.rootPropsPatch,
            ...preservedRootProps,
          },
        }
      : n,
  )
  return {
    nextScene: {
      ...scene,
      materials: [...(scene.materials ?? []), ...expanded.createdMaterials],
      nodes: [...updatedNodes, ...expanded.childNodes],
    },
    expandedCount: expanded.childNodes.length,
  }
}

const PRESERVED_REPLACE_CHILD_PROP_KEYS = [
  "sync-rotation",
  "allow-unhighlight-on-pick",
  "receive-decal",
  "billboard",
  "faceCamera",
  "face-camera-y",
  "exclude-from-shallow-water",
  "skipShallowWater",
  "use-vertex-color",
  "useVertexColors",
  "vertex-color",
  "alphaIndex",
  "custom-SSR-depth",
  "SSR-depth",
  "reflectionThickness",
  "is-floor",
  "vrGround",
  "heat-distortion",
  "heatDistortion",
  "always-render",
  "camera-frustum-check",
  "check-frustum-camera",
  "room",
  "isRoom",
  "room-inside-culling",
  "room-outside-culling",
  "room-sky-culling",
  "room-foliage-culling",
  "child-selection-exclusive",
  "panel-detail-view",
  "panel-size-2D",
  "panel-size-3D",
  "panel-offset-2D",
  "panel-offset-3D",
  "panel-rotation-3D",
  "panel-use-ancestor-rotation",
  "panel-select-state",
  "panel-hover-state",
] as const

function collectDescendantIds(nodes: readonly TwinSceneNode[], rootId: string): Set<string> {
  const result = new Set<string>()
  const queue = [rootId]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const n of nodes) {
      if (n.parentId === cur && !result.has(n.id)) {
        result.add(n.id)
        queue.push(n.id)
      }
    }
  }
  return result
}

/**
 * Replaces the model file on an existing `场景模型` (`gltf`) node while matching previous child
 * nodes by `name` (1:1 per Shanhaibi manual) to preserve transforms, visibility, material overrides,
 * popups, physics, room culling, and spatial settings.
 */
export function replaceSceneModelPreservingChildOverrides(params: {
  scene: EditableScene
  rootNodeId: string
  fileName: string
  assetUrl: string
  manifest: ModelManifest
  makeId: () => string
}): {
  nextScene: EditableScene
  preservedCount: number
} {
  const { scene, rootNodeId, fileName, assetUrl, manifest, makeId } = params
  const allNodes = scene.nodes ?? []
  const rootNode = allNodes.find((n) => n.id === rootNodeId)
  if (!rootNode) {
    return { nextScene: scene, preservedCount: 0 }
  }

  const oldDescendantIds = collectDescendantIds(allNodes, rootNodeId)
  const oldChildrenByName = new Map<string, TwinSceneNode>()
  const preservedNonModelChildren: TwinSceneNode[] = []

  const validReplacementClips = (manifest.animationClips ?? [])
    .map((c) => c.trim())
    .filter(Boolean)

  for (const n of allNodes) {
    if (!oldDescendantIds.has(n.id)) continue
    const kpt = kitPieceTypeOf(n)
    if (kpt === "animation") {
      // Only preserve GLTF clip animation children when the replacement model actually carries
      // animation clips; dropping stale clip nodes avoids `No animation clips found in glTF`.
      if (validReplacementClips.length > 0) {
        const prevClip =
          typeof n.props?.activeClip === "string"
            ? n.props.activeClip.trim()
            : typeof n.props?.clipName === "string"
              ? n.props.clipName.trim()
              : ""
        const resolvedClip =
          prevClip && validReplacementClips.includes(prevClip)
            ? prevClip
            : validReplacementClips[0]!
        preservedNonModelChildren.push({
          ...n,
          props: {
            ...n.props,
            animationClips: validReplacementClips,
            activeClip: resolvedClip,
            clipName: resolvedClip,
          },
        })
      }
      continue
    }
    if (!oldChildrenByName.has(n.name)) {
      oldChildrenByName.set(n.name, n)
    }
  }

  const expanded = expandImportedModelManifest({
    rootNodeId,
    rootName: rootNode.name,
    assetUrl,
    manifest,
    existingMaterials: scene.materials ?? [],
    makeId,
  })

  let preservedCount = 0
  const mergedChildren = expanded.childNodes.map((child) => {
    const prev = oldChildrenByName.get(child.name)
    if (!prev) return child
    preservedCount += 1
    const nextProps: Record<string, unknown> = { ...child.props }
    if (prev.props) {
      for (const key of PRESERVED_REPLACE_CHILD_PROP_KEYS) {
        if (prev.props[key] !== undefined) {
          nextProps[key] = prev.props[key]
        }
      }
    }
    return {
      ...child,
      visible: prev.visible ?? child.visible,
      nightOnly: prev.nightOnly ?? child.nightOnly,
      selectable: prev.selectable ?? child.selectable,
      highlightOnPick: prev.highlightOnPick ?? child.highlightOnPick,
      ...(prev.highlightColor ? { highlightColor: prev.highlightColor } : {}),
      ...(prev.position ? { position: [...prev.position] as TwinVector3 } : {}),
      ...(prev.rotationDeg ? { rotationDeg: [...prev.rotationDeg] as TwinVector3 } : {}),
      ...(prev.scale ? { scale: [...prev.scale] as TwinVector3 } : {}),
      ...(prev.independentOrigin ? { independentOrigin: { ...prev.independentOrigin } } : {}),
      ...(prev.materialId ? { materialId: prev.materialId } : {}),
      castShadows: prev.castShadows ?? child.castShadows,
      receiveShadows: prev.receiveShadows ?? child.receiveShadows,
      opacity: prev.opacity ?? child.opacity,
      collision: prev.collision ?? child.collision,
      ...(prev.popup ? { popup: structuredClone(prev.popup) } : {}),
      ...(prev.distanceCheck ? { distanceCheck: { ...prev.distanceCheck } } : {}),
      ...(prev.frustumCheck !== undefined ? { frustumCheck: prev.frustumCheck } : {}),
      ...(prev.physics ? { physics: { ...prev.physics } } : {}),
      props: nextProps,
    }
  })

  const remainingNodes = allNodes.filter((n) => !oldDescendantIds.has(n.id))
  const nextRootChildIds = [
    ...preservedNonModelChildren
      .filter((c) => c.parentId === rootNodeId)
      .map((c) => c.id),
    ...expanded.rootChildIds,
  ]

  const updatedNodes = remainingNodes.map((n) =>
    n.id === rootNodeId
      ? {
          ...n,
          children: nextRootChildIds,
          props: {
            ...n.props,
            ...expanded.rootPropsPatch,
            fileName,
          },
        }
      : n,
  )

  const pairedLayerId =
    typeof rootNode.props?.sourceLayerId === "string" ? rootNode.props.sourceLayerId : rootNodeId
  const nextCuboids = scene.cuboids.map((layer) =>
    layer.id === pairedLayerId
      ? {
          ...layer,
          nodeExt: {
            ...layer.nodeExt,
            ...expanded.rootPropsPatch,
            fileName,
          },
        }
      : layer,
  )

  return {
    nextScene: {
      ...scene,
      cuboids: nextCuboids,
      nodes: [...updatedNodes, ...preservedNonModelChildren, ...mergedChildren],
      materials: [...(scene.materials ?? []), ...expanded.createdMaterials],
    },
    preservedCount,
  }
}

/**
 * Creates a linked `网格模型实例` (`thin-instance`) from an existing `网格模型` (`mesh`) or
 * `网格模型实例`, sharing its source mesh and material under a `源网格组` (`source-mesh-group`).
 */
export function createLinkedMeshInstance(params: {
  scene: TwinSceneDocument
  sourceNodeId: string
  makeId: () => string
  offset?: TwinVector3
}): {
  nextScene: TwinSceneDocument
  createdInstanceId: string | null
  sourceGroupId: string | null
} {
  const { scene, sourceNodeId, makeId, offset = [2, 0, 0] } = params
  const nodes = scene.nodes ?? []
  const source = nodes.find((n) => n.id === sourceNodeId)
  if (!source || (!isModelMeshNode(source) && !isModelInstanceNode(source))) {
    return { nextScene: scene, createdInstanceId: null, sourceGroupId: null }
  }

  let nextNodes = [...nodes]
  let groupId: string
  const existingParent = source.parentId
    ? nextNodes.find((n) => n.id === source.parentId)
    : undefined

  if (existingParent && isSourceMeshGroupNode(existingParent)) {
    groupId = existingParent.id
  } else {
    // Wrap source under a new `source-mesh-group` sibling at source's parent level.
    groupId = `node-${makeId()}`
    const sourceModelUrl =
      typeof source.props?.sourceModelUrl === "string"
        ? source.props.sourceModelUrl
        : typeof source.props?.modelUrl === "string"
          ? source.props.modelUrl
          : ""
    const groupNode: TwinSceneNode = {
      id: groupId,
      name: `${source.name} (源网格组)`,
      ...(source.parentId ? { parentId: source.parentId } : {}),
      kind: "transformGroup",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      children: [source.id],
      props: {
        kitPieceType: "source-mesh-group",
        sourceMeshName: source.name,
        sourceModelUrl,
        ...(typeof source.props?.gltfRootId === "string"
          ? { gltfRootId: source.props.gltfRootId }
          : {}),
        "child-selection-exclusive": false,
      },
    }
    nextNodes = nextNodes.map((n) => {
      if (n.id === source.parentId) {
        const prevChildren = n.children ?? []
        const replaced = prevChildren.includes(source.id)
          ? prevChildren.map((cid) => (cid === source.id ? groupId : cid))
          : [...prevChildren, groupId]
        return { ...n, children: replaced }
      }
      if (n.id === source.id) {
        return {
          ...n,
          parentId: groupId,
          kind: "instancedMesh",
          props: {
            ...n.props,
            kitPieceType: "thin-instance",
            sourceMeshGroupId: groupId,
            sourceMeshName:
              typeof n.props?.sourceMeshName === "string" ? n.props.sourceMeshName : n.name,
            sourceModelUrl,
          },
        }
      }
      return n
    })
    nextNodes.push(groupNode)
  }

  const createdInstanceId = `node-${makeId()}`
  const existingNames = new Set(nextNodes.map((n) => n.name))
  const instanceName = uniqueName(existingNames, `${source.name}_实例`)
  const srcPos = source.position ?? [0, 0, 0]
  const srcRot = source.rotationDeg ?? [0, 0, 0]
  const srcScale = source.scale ?? [1, 1, 1]
  const sourceModelUrl =
    typeof source.props?.sourceModelUrl === "string"
      ? source.props.sourceModelUrl
      : typeof source.props?.modelUrl === "string"
        ? source.props.modelUrl
        : ""

  const instanceNode: TwinSceneNode = {
    id: createdInstanceId,
    name: instanceName,
    parentId: groupId,
    kind: "instancedMesh",
    visible: source.visible ?? true,
    nightOnly: source.nightOnly ?? false,
    selectable: source.selectable ?? false,
    highlightOnPick: source.highlightOnPick ?? true,
    highlightColor: source.highlightColor ?? "#ffff00",
    position: [
      round3(srcPos[0] + offset[0]),
      round3(srcPos[1] + offset[1]),
      round3(srcPos[2] + offset[2]),
    ],
    rotationDeg: [...srcRot] as TwinVector3,
    scale: [...srcScale] as TwinVector3,
    ...(source.materialId ? { materialId: source.materialId } : {}),
    castShadows: source.castShadows ?? true,
    receiveShadows: source.receiveShadows ?? true,
    opacity: source.opacity ?? 1,
    collision: source.collision ?? false,
    children: [],
    props: {
      kitPieceType: "thin-instance",
      userLinkedInstance: true,
      ...(source.props?.gltfSubMesh ? { gltfSubMesh: true } : {}),
      ...(typeof source.props?.gltfRootId === "string"
        ? { gltfRootId: source.props.gltfRootId }
        : {}),
      gltfMeshName:
        typeof source.props?.gltfMeshName === "string" ? source.props.gltfMeshName : source.name,
      sourceMeshGroupId: groupId,
      sourceMeshName:
        typeof source.props?.sourceMeshName === "string"
          ? source.props.sourceMeshName
          : source.name,
      sourceModelUrl,
      shape: typeof source.props?.shape === "string" ? source.props.shape : "box",
      "sync-rotation": asBool(source.props?.["sync-rotation"], true),
      "allow-unhighlight-on-pick": asBool(source.props?.["allow-unhighlight-on-pick"], true),
      "receive-decal": asBool(source.props?.["receive-decal"], true),
      billboard: typeof source.props?.billboard === "string" ? source.props.billboard : "0",
      "use-vertex-color": asBool(source.props?.["use-vertex-color"], false),
      "vertex-color":
        typeof source.props?.["vertex-color"] === "string"
          ? source.props["vertex-color"]
          : "#ffffff",
      "custom-SSR-depth": asBool(source.props?.["custom-SSR-depth"], false),
      "SSR-depth": asNum(source.props?.["SSR-depth"], 10),
    },
  }

  nextNodes = nextNodes.map((n) =>
    n.id === groupId
      ? { ...n, children: [...(n.children ?? []), createdInstanceId] }
      : n,
  )
  nextNodes.push(instanceNode)

  return {
    nextScene: { ...scene, nodes: nextNodes },
    createdInstanceId,
    sourceGroupId: groupId,
  }
}

/**
 * Propagates a material change on one `网格模型实例` (`thin-instance`) to all sibling instances
 * sharing the same `源网格组` (`source-mesh-group`) — 1:1 per Shanhaibi manual.
 */
export function syncSharedInstanceMaterial(
  scene: TwinSceneDocument,
  instanceNodeId: string,
  materialId: string | undefined,
): TwinSceneDocument {
  const nodes = scene.nodes ?? []
  const target = nodes.find((n) => n.id === instanceNodeId)
  if (!target) return scene
  const groupId =
    typeof target.props?.sourceMeshGroupId === "string" && target.props.sourceMeshGroupId
      ? target.props.sourceMeshGroupId
      : target.parentId
  const parent = groupId ? nodes.find((n) => n.id === groupId) : undefined
  const shouldSyncSiblings = Boolean(parent && isSourceMeshGroupNode(parent))

  return {
    ...scene,
    nodes: nodes.map((n) => {
      const match =
        n.id === instanceNodeId ||
        (shouldSyncSiblings &&
          isModelInstanceNode(n) &&
          (n.parentId === groupId || n.props?.sourceMeshGroupId === groupId))
      if (!match) return n
      if (materialId) {
        return { ...n, materialId }
      }
      const { materialId: _omit, ...rest } = n
      return rest
    }),
  }
}

function isFlatWirePropValue(value: unknown): boolean {
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return true
  }
  if (Array.isArray(value)) {
    return (
      value.every((v) => typeof v === "number" && Number.isFinite(v)) ||
      value.every((v) => typeof v === "string")
    )
  }
  return false
}

const LIBRARY_MANAGER_ONLY_META_KEYS = new Set([
  "independent-origin-enable",
  "independent-origin-point",
  "origin-current",
  "group-enable",
  "ssr-enabled",
  "ssr-depth",
  "receive-ao-area",
])

function extractFlatModelLibMetaProps(
  sourceProps: Readonly<Record<string, unknown>> | undefined,
  presetId?: string,
  targetRole: "manager" | "piece" = "manager",
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (sourceProps) {
    if (sourceProps.originAtBase === true) out.originAtBase = true
    for (const key of ["modellibSlug", "modellibItemId", "configSchema", "catalogSubCategory", "catalogTag"]) {
      if (typeof sourceProps[key] === "string" && sourceProps[key].trim()) {
        out[key] = sourceProps[key].trim()
      }
    }
    if (
      Array.isArray(sourceProps.visualEffectKeys) &&
      sourceProps.visualEffectKeys.every((v) => typeof v === "string")
    ) {
      out.visualEffectKeys = [...sourceProps.visualEffectKeys]
    }
  }
  const schema = getModelLibConfigSchemaForNode(sourceProps, presetId)
  if (schema) {
    for (const sec of schema.sections) {
      if (sec.title === "动画" || (targetRole === "piece" && sec.title.startsWith("组级"))) {
        continue
      }
      for (const field of sec.fields) {
        if (field.key === "play-animation" || field.key.startsWith("animation-")) {
          continue
        }
        if (targetRole === "piece" && LIBRARY_MANAGER_ONLY_META_KEYS.has(field.key)) {
          continue
        }
        if (field.default !== undefined && isFlatWirePropValue(field.default) && !(field.key in out)) {
          out[field.key] = Array.isArray(field.default) ? [...field.default] : field.default
        }
      }
    }
    for (const fx of schema.visualEffects) {
      if (
        fx.key.startsWith("scene-") ||
        fx.key === "rotor-animation" ||
        fx.key === "idle-animation"
      ) {
        continue
      }
      for (const field of fx.fields) {
        if (field.key === "play-animation" || field.key.startsWith("animation-")) {
          continue
        }
        if (targetRole === "piece" && LIBRARY_MANAGER_ONLY_META_KEYS.has(field.key)) {
          continue
        }
        if (field.default !== undefined && isFlatWirePropValue(field.default) && !(field.key in out)) {
          out[field.key] = Array.isArray(field.default) ? [...field.default] : field.default
        }
      }
    }
  }
  return out
}

/**
 * Creates a `库模型` (`model-manager-v2`) container + its initial `model-piece-v2` instance
 * (and paired `EditableLayer` so 3D viewport selection/gizmos work seamlessly).
 */
export function createLibraryModelFromPreset(params: {
  scene: EditableScene
  preset: Twin3DPreset
  center: Vector
  size: Vector
  makeId: () => string
  attachToModelsFolder: (
    nodes: TwinSceneNode[],
    node: TwinSceneNode,
  ) => { nodes: TwinSceneNode[]; attachedNode: TwinSceneNode }
}): {
  nextScene: EditableScene
  managerNode: TwinSceneNode
  pieceNode: TwinSceneNode
  pieceLayer: EditableLayer
} {
  const { scene, preset, center, size, makeId, attachToModelsFolder } = params
  const nodes = scene.nodes ?? []
  const existingNames = new Set(nodes.map((n) => n.name))

  // Reuse existing `model-manager-v2` for the same presetId if one already exists!
  const existingManager = nodes.find(
    (n) => isLibraryModelManagerNode(n) && n.props?.presetId === preset.id,
  )

  const modelUrl =
    typeof preset.assetUrl === "string" && preset.assetUrl.trim()
      ? preset.assetUrl.trim()
      : typeof preset.nodeProps?.modelUrl === "string"
        ? preset.nodeProps.modelUrl.trim()
        : ""
  const shape =
    typeof preset.nodeProps?.shape === "string" ? preset.nodeProps.shape : "box"

  let managerNode: TwinSceneNode
  let nextNodes = [...nodes]

  if (existingManager) {
    managerNode = existingManager
  } else {
    const managerId = `node-${makeId()}`
    const managerName = uniqueName(existingNames, preset.name)
    const modelLibMeta = extractFlatModelLibMetaProps(preset.nodeProps, preset.id)
    const draftManager: TwinSceneNode = {
      id: managerId,
      name: managerName,
      kind: "transformGroup",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      children: [],
      props: {
        ...modelLibMeta,
        kitPieceType: "model-manager-v2",
        presetId: preset.id,
        modelUrl,
        model: modelUrl,
        shape,
        defaultSize: [size[0], size[1], size[2]],
        defaultColor: [...preset.defaultColor],
        "support-placement-type": ["point", "path"],
        "ssr-enabled": true,
        "ssr-depth": 10,
        "receive-ao-area": true,
        isLibraryModel: true,
      },
    }
    const attached = attachToModelsFolder(nextNodes, draftManager)
    nextNodes = attached.nodes
    managerNode = attached.attachedNode
  }

  const added = addLibraryModelPieceAt({
    scene: { ...scene, nodes: nextNodes },
    managerId: managerNode.id,
    position: [center[0], center[1], center[2]],
    makeId,
  })

  return {
    nextScene: added.nextScene,
    managerNode:
      added.nextScene.nodes?.find((n) => n.id === managerNode.id) ?? managerNode,
    pieceNode: added.pieceNode!,
    pieceLayer: added.pieceLayer!,
  }
}

/**
 * Ensures active camera far-clipping and room-scale distance handle kilometer-scale library
 * models (`山体A` ~5 km / `山体B` ~6.4 km) without far-plane clipping or landing inside the mesh.
 */
export function applyMacroLibraryCameraFraming(params: {
  scene: EditableScene
  center: Vector
  size: Vector
}): EditableScene {
  const { scene, center, size } = params
  const maxSpan = Math.max(Math.abs(size[0] ?? 0), Math.abs(size[2] ?? 0))
  if (!Number.isFinite(maxSpan) || maxSpan < 500) return scene

  const minFar = Math.max(25_000, Math.ceil(maxSpan * 4))
  const cameras = scene.cameras ?? []
  let changed = false

  const nextCameras = cameras.map((cam, idx) => {
    if (idx !== 0) return cam
    const curFar = cam.far ?? cam.zDistance?.[1] ?? 5000
    const nextFar = Math.max(curFar, minFar)
    const curZNear = cam.zDistance?.[0] ?? cam.near ?? 1
    const nextMaxRadius = Math.max(cam.limits?.maxRadius ?? 5000, 100_000)

    const p = cam.pose?.position ?? [11, 8.5, 13]
    const t = cam.pose?.target ?? [0, 0.7, 0]
    const curDist = Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2])
    const shouldReframe = curDist < 150

    const dist = Math.max(maxSpan * 0.72, 3400)
    const targetY = Math.max(0, (size[1] ?? 0) * 0.14)
    const nextPose = shouldReframe
      ? {
          position: [
            Number((center[0] + dist * 0.34).toFixed(2)),
            Number((dist * 0.54).toFixed(2)),
            Number((center[2] + dist * 0.76).toFixed(2)),
          ] as Vector,
          target: [center[0], Number(targetY.toFixed(2)), center[2]] as Vector,
        }
      : cam.pose

    if (
      nextFar === cam.far &&
      cam.zDistance?.[1] === nextFar &&
      cam.limits?.maxRadius === nextMaxRadius &&
      !shouldReframe
    ) {
      return cam
    }
    changed = true
    return {
      ...cam,
      far: nextFar,
      zDistance: [curZNear, nextFar] as [number, number],
      limits: {
        ...cam.limits,
        maxRadius: nextMaxRadius,
      },
      pose: nextPose,
    }
  })

  if (!changed) return scene
  const primaryPose = nextCameras[0]?.pose ?? scene.camera
  return {
    ...scene,
    cameras: nextCameras,
    ...(primaryPose ? { camera: primaryPose } : {}),
  }
}

function findSchemaFieldBoolDefault(
  schema: ModelLibConfigSchema | undefined,
  fieldKey: string,
  fallback: boolean,
): boolean {
  if (!schema) return fallback
  for (const sec of schema.sections) {
    for (const f of sec.fields) {
      if (f.key === fieldKey && typeof f.default === "boolean") return f.default
    }
  }
  for (const fx of schema.visualEffects) {
    for (const f of fx.fields) {
      if (f.key === fieldKey && typeof f.default === "boolean") return f.default
    }
  }
  return fallback
}

function findSchemaFieldDefault(
  schema: ModelLibConfigSchema | undefined,
  fieldKey: string,
): unknown {
  if (!schema) return undefined
  for (const sec of schema.sections) {
    for (const f of sec.fields) {
      if (f.key === fieldKey) return f.default
    }
  }
  for (const fx of schema.visualEffects) {
    for (const f of fx.fields) {
      if (f.key === fieldKey) return f.default
    }
  }
  return undefined
}

function isSpotlightTreeNode(entry: ModelLibLayerTreeNode): boolean {
  return entry.type === "聚光灯"
}

function isLampBulbLeafName(name: string): boolean {
  return name === "路灯-光源" || name === "路灯光源"
}

interface SpotLightChildDefaults {
  enable: boolean
  showAtNight: boolean
  syncRotation: boolean
  intensity: number
  tyndallIntensity: number
  diffuseColor: string
  range: number
  originRadius: number
  targetRadius: number
}

function resolveSpotlightChildDefaults(schema: ModelLibConfigSchema | undefined): SpotLightChildDefaults {
  const defaults: SpotLightChildDefaults = {
    enable: true,
    showAtNight: true,
    syncRotation: true,
    intensity: 0.8,
    tyndallIntensity: 0,
    diffuseColor: "#FFB169",
    range: 15,
    originRadius: 1,
    targetRadius: 40,
  }
  const meta =
    schema?.layerAssociation &&
    typeof schema.layerAssociation.spotlightChildNode === "object" &&
    schema.layerAssociation.spotlightChildNode !== null
      ? (schema.layerAssociation.spotlightChildNode as Record<string, unknown>)
      : undefined
  const sections = Array.isArray(meta?.sections) ? meta.sections : []
  for (const rawSec of sections) {
    if (!rawSec || typeof rawSec !== "object") continue
    const fields = Array.isArray((rawSec as { fields?: unknown }).fields)
      ? ((rawSec as { fields: unknown[] }).fields)
      : []
    for (const rawField of fields) {
      if (!rawField || typeof rawField !== "object") continue
      const f = rawField as { key?: unknown; default?: unknown }
      switch (f.key) {
        case "enable":
          if (typeof f.default === "boolean") defaults.enable = f.default
          break
        case "show-at-night":
          if (typeof f.default === "boolean") defaults.showAtNight = f.default
          break
        case "sync-rotation":
          if (typeof f.default === "boolean") defaults.syncRotation = f.default
          break
        case "intensity":
          if (typeof f.default === "number" && Number.isFinite(f.default)) defaults.intensity = f.default
          break
        case "tyndallIntensity":
          if (typeof f.default === "number" && Number.isFinite(f.default)) defaults.tyndallIntensity = f.default
          break
        case "diffuseColor":
          if (typeof f.default === "string" && f.default.trim()) defaults.diffuseColor = f.default.trim()
          break
        case "range":
          if (typeof f.default === "number" && Number.isFinite(f.default)) defaults.range = f.default
          break
        case "origin-radius":
          if (typeof f.default === "number" && Number.isFinite(f.default)) defaults.originRadius = f.default
          break
        case "target-radius":
          if (typeof f.default === "number" && Number.isFinite(f.default)) defaults.targetRadius = f.default
          break
      }
    }
  }
  return defaults
}

function buildInlineLayerTreeNodes(params: {
  entries: readonly ModelLibLayerTreeNode[]
  parentId: string
  pieceId: string
  isTopLevel: boolean
  schemaInlineTypeLabel: string
  defaultUseVertexColor: boolean
  preferInlineHighPerfPrimitiveLeaves?: boolean
  materialIdByMeshName?: ReadonlyMap<string, string>
  materialIdsByMeshName?: ReadonlyMap<string, readonly string[]>
  makeId: () => string
  leafIndexRef: { current: number }
  outNodes: TwinSceneNode[]
}): string[] {
  const childIds: string[] = []
  for (const entry of params.entries) {
    if (isSpotlightTreeNode(entry)) continue
    const id = `node-${params.makeId()}`
    childIds.push(id)
    const nested = (entry.children ?? []).filter((c) => !isSpotlightTreeNode(c))
    const hasChildren = nested.length > 0
    const isPrimitiveSuffix = /_primitive\d+$/i.test(entry.name)
    const isExplicitHighPerf = entry.type === "内联库高性能模型"
    const isExplicitModelNode = entry.type === "内联库模型节点"
    const isPrimitiveLeaf =
      !hasChildren &&
      ((isPrimitiveSuffix &&
        !(params.preferInlineHighPerfPrimitiveLeaves && isExplicitHighPerf)) ||
        (!params.isTopLevel &&
          !isExplicitHighPerf &&
          !isExplicitModelNode &&
          !isLampBulbLeafName(entry.name)))
    const inlineMeshKind =
      hasChildren ||
      isExplicitModelNode ||
      (params.schemaInlineTypeLabel === "内联库模型节点" && !isExplicitHighPerf)
        ? "inline-library-model"
        : "inline-library-highperf"

    const subIds = hasChildren
      ? buildInlineLayerTreeNodes({
          entries: nested,
          parentId: id,
          pieceId: params.pieceId,
          isTopLevel: false,
          schemaInlineTypeLabel: params.schemaInlineTypeLabel,
          defaultUseVertexColor: params.defaultUseVertexColor,
          preferInlineHighPerfPrimitiveLeaves: params.preferInlineHighPerfPrimitiveLeaves,
          materialIdByMeshName: params.materialIdByMeshName,
          materialIdsByMeshName: params.materialIdsByMeshName,
          makeId: params.makeId,
          leafIndexRef: params.leafIndexRef,
          outNodes: params.outNodes,
        })
      : []

    const leafIdx = isPrimitiveLeaf ? params.leafIndexRef.current++ : undefined
    const resolvedMaterialId = !hasChildren
      ? (params.materialIdByMeshName?.get(entry.name) ??
          params.materialIdByMeshName?.get("*"))
      : undefined
    const boundMaterialIds = !hasChildren
      ? (params.materialIdsByMeshName?.get(entry.name) ??
          params.materialIdsByMeshName?.get("*"))
      : undefined
    params.outNodes.push({
      id,
      name: entry.name,
      parentId: params.parentId,
      kind: "transformGroup",
      visible: true,
      selectable: false,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      ...(resolvedMaterialId ? { materialId: resolvedMaterialId } : {}),
      children: subIds,
      props: !isPrimitiveLeaf
        ? {
            kitPieceType: "inline-library-mesh",
            inlineMeshKind,
            gltfRootId: params.pieceId,
            gltfMeshName: entry.name,
            "use-vertex-color":
              inlineMeshKind === "inline-library-highperf"
                ? params.defaultUseVertexColor
                : false,
            "vertex-color": "#ffffff",
            ...(boundMaterialIds && boundMaterialIds.length > 1
              ? { boundMaterialIds: [...boundMaterialIds] }
              : {}),
            isLibraryModel: true,
          }
        : {
            kitPieceType: "inline-primitive-leaf",
            locked: true,
            gltfRootId: params.pieceId,
            gltfMeshName: entry.name,
            ...(leafIdx !== undefined ? { primitiveIndex: leafIdx } : {}),
            "use-vertex-color": false,
            "vertex-color": "#ffffff",
            isLibraryModel: true,
          },
    })
  }
  return childIds
}

/** Places a new `model-piece-v2` child instance (plus paired inline mesh & viewport layer) under a `model-manager-v2`. */
export function addLibraryModelPieceAt(params: {
  scene: EditableScene
  managerId: string
  position: TwinVector3
  rotationDeg?: TwinVector3
  scale?: TwinVector3
  pathNodeId?: string
  nightOnly?: boolean
  makeId: () => string
}): {
  nextScene: EditableScene
  pieceNode: TwinSceneNode | null
  pieceLayer: EditableLayer | null
} {
  const {
    scene,
    managerId,
    position,
    rotationDeg = [0, 0, 0],
    scale = [1, 1, 1],
    pathNodeId,
    nightOnly = false,
    makeId,
  } = params
  const nodes = scene.nodes ?? []
  const manager = nodes.find((n) => n.id === managerId && isLibraryModelManagerNode(n))
  if (!manager) {
    return { nextScene: scene, pieceNode: null, pieceLayer: null }
  }

  const existingPieces = nodes.filter(
    (n) => n.parentId === manager.id && isLibraryModelPieceNode(n),
  )
  const existingNames = new Set(nodes.map((n) => n.name))
  let idx = existingPieces.length + 1
  let pieceName = `${manager.name}${idx}`
  while (existingNames.has(pieceName)) {
    idx += 1
    pieceName = `${manager.name}${idx}`
  }

  const layerId = makeId()
  const pieceId = `node-${layerId}`
  const inlineGroupId = `node-${makeId()}`
  const modelUrl = typeof manager.props?.modelUrl === "string" ? manager.props.modelUrl : ""
  const shape = typeof manager.props?.shape === "string" ? manager.props.shape : "box"
  const defSize = asVec3(manager.props?.defaultSize, [1.8, 3.0, 1.8])
  const defColor = asVec3(manager.props?.defaultColor, [0.26, 0.62, 0.94])

  const presetId = typeof manager.props?.presetId === "string" ? manager.props.presetId : ""
  const slug = typeof manager.props?.modellibSlug === "string" ? manager.props.modellibSlug : undefined
  const itemId =
    typeof manager.props?.modellibItemId === "string" ? manager.props.modellibItemId : undefined
  const pieceMetaProps = extractFlatModelLibMetaProps(manager.props, presetId || undefined, "piece")
  const schema = getModelLibConfigSchemaForNode(manager.props, presetId || undefined)
  const itemMeta = getModelLibItemMeta(itemId ?? (presetId || undefined), slug)
  const schemaInlineNodeMeta =
    schema?.layerAssociation &&
    typeof schema.layerAssociation.inlineMeshNode === "object" &&
    schema.layerAssociation.inlineMeshNode !== null
      ? (schema.layerAssociation.inlineMeshNode as Record<string, unknown>)
      : undefined
  const schemaInlineDefaultVertexColor =
    typeof schemaInlineNodeMeta?.defaultUseVertexColor === "boolean"
      ? schemaInlineNodeMeta.defaultUseVertexColor
      : undefined
  const defaultUseVertexColor =
    schemaInlineDefaultVertexColor ??
    findSchemaFieldBoolDefault(schema, "use-vertex-color", true)
  const schemaInlineTypeLabel =
    typeof schemaInlineNodeMeta?.typeLabel === "string" ? schemaInlineNodeMeta.typeLabel : ""

  // Register / reuse embedded library PBR materials in `组件图层 -> 材质`
  const nextMaterials: TwinMaterialDef[] = [...(scene.materials ?? [])]
  const existingMatNames = new Set(nextMaterials.map((m) => m.name))
  const materialIdByMeshName = new Map<string, string>()
  const materialIdsByMeshName = new Map<string, string[]>()
  const appendMeshMat = (key: string, matId: string) => {
    const list = materialIdsByMeshName.get(key)
    if (list) {
      if (!list.includes(matId)) list.push(matId)
    } else {
      materialIdsByMeshName.set(key, [matId])
    }
  }
  const itemMaterialSpecs = itemMeta?.item.materials ?? []
  for (const [specIdx, spec] of itemMaterialSpecs.entries()) {
    const gltfMatKey = spec.gltfMaterialName || spec.name
    const foundMat = nextMaterials.find(
      (m) =>
        m.props?.sourceLibraryPresetId === presetId &&
        m.props?.gltfMaterialName === gltfMatKey &&
        (m.props?.gltfMaterialIndex === undefined || m.props?.gltfMaterialIndex === specIdx),
    )
    let resolvedMat: TwinMaterialDef
    if (foundMat) {
      resolvedMat = foundMat
    } else {
      const matId = `mat-${makeId()}`
      const matName = uniqueName(existingMatNames, spec.name)
      existingMatNames.add(matName)
      const emissiveColor = spec.emissiveColor || "#000000"
      const hasEmissive = emissiveColor.toLowerCase() !== "#000000"
      const emissiveIntensity =
        typeof spec.emissiveIntensity === "number" && Number.isFinite(spec.emissiveIntensity)
          ? clamp(spec.emissiveIntensity, 0, 16)
          : hasEmissive
            ? 1
            : 0
      const alpha =
        typeof spec.alpha === "number" && Number.isFinite(spec.alpha)
          ? clamp(spec.alpha, 0, 1)
          : 1
      const transparencyMode =
        spec.transparencyMode ?? (alpha < 0.999 ? "alphaBlend" : "opaque")
      const doubleSided = spec.doubleSided === true
      const ior =
        typeof spec.ior === "number" && Number.isFinite(spec.ior)
          ? clamp(spec.ior, 1, 3)
          : 1.51
      resolvedMat = {
        id: matId,
        name: matName,
        kind: "pbr",
        pbr: {
          lit: true,
          unlit: false,
          disableLighting: false,
          ior,
          backfaceCulling: !doubleSided,
          twoSidedLighting: doubleSided,
          receiveVideoFusion: true,
          receiveSnow: true,
          receiveWater: true,
          receiveAoRegion: true,
          albedoColor: spec.albedoColor || "#cbd5e1",
          metallic: clamp(spec.metallic, 0, 1),
          roughness: clamp(spec.roughness, 0.04, 1),
          emissiveColor,
          emissiveIntensity,
          alpha,
          transparencyMode,
          ...(spec.alphaCutoff !== undefined ? { alphaCutoff: clamp(spec.alphaCutoff, 0, 1) } : {}),
        },
        props: {
          sourceLibraryPresetId: presetId,
          gltfMaterialName: gltfMatKey,
          gltfMaterialIndex: specIdx,
        },
      }
      nextMaterials.push(resolvedMat)
    }
    if (spec.meshNames && spec.meshNames.length > 0) {
      for (const mn of spec.meshNames) {
        if (!materialIdByMeshName.has(mn)) {
          materialIdByMeshName.set(mn, resolvedMat.id)
        }
        appendMeshMat(mn, resolvedMat.id)
      }
    }
    if (itemMaterialSpecs.length === 1 || !spec.meshNames || spec.meshNames.length === 0) {
      if (!materialIdByMeshName.has("*")) {
        materialIdByMeshName.set("*", resolvedMat.id)
      }
      appendMeshMat("*", resolvedMat.id)
    }
  }
  if (itemMaterialSpecs.length === 0) {
    // Reuse dynamically hydrated GLB PBR materials already registered in `scene.materials`
    // for 2nd+ library instances (`library-add`) and `模型路径` spawned instances.
    const hydratedMats = nextMaterials.filter((m) => {
      const p = m.props
      if (!p) return false
      return (
        (presetId && p.sourceLibraryPresetId === presetId) ||
        (modelUrl && p.sourceModelUrl === modelUrl)
      )
    })
    for (const mat of hydratedMats) {
      const rawMeshNames = Array.isArray(mat.props?.gltfMeshNames)
        ? (mat.props.gltfMeshNames as unknown[]).filter(
            (x): x is string => typeof x === "string" && x.trim().length > 0,
          )
        : []
      if (rawMeshNames.length > 0) {
        for (const mn of rawMeshNames) {
          if (!materialIdByMeshName.has(mn)) {
            materialIdByMeshName.set(mn, mat.id)
          }
          appendMeshMat(mn, mat.id)
        }
      }
      if (hydratedMats.length === 1 || rawMeshNames.length === 0) {
        if (!materialIdByMeshName.has("*")) {
          materialIdByMeshName.set("*", mat.id)
        }
        appendMeshMat("*", mat.id)
      }
    }
  }
  const animChildMeta =
    schema?.layerAssociation &&
    typeof schema.layerAssociation.animationChildNode === "object" &&
    schema.layerAssociation.animationChildNode !== null
      ? (schema.layerAssociation.animationChildNode as Record<string, unknown>)
      : undefined
  const animNamingPattern =
    typeof animChildMeta?.naming === "string" ? animChildMeta.naming.trim() : ""
  const rawLayerTreeEntries = itemMeta?.item.layerTree ?? []
  const wrappedInstChildren =
    rawLayerTreeEntries.length === 1 ? rawLayerTreeEntries[0]?.children?.[0]?.children : undefined
  const wrappedInlineNode = wrappedInstChildren?.find((c) => c.name === "内联节点")
  const wrappedActionNode = wrappedInstChildren?.find((c) => c.name.endsWith("Action"))
  const wrappedSpotLightNodes = (wrappedInstChildren ?? []).filter((c) => isSpotlightTreeNode(c))
  const spotlightMeta =
    schema?.layerAssociation &&
    typeof schema.layerAssociation.spotlightChildNode === "object" &&
    schema.layerAssociation.spotlightChildNode !== null
      ? (schema.layerAssociation.spotlightChildNode as Record<string, unknown>)
      : undefined
  const spotlightChildSpecs: Array<{ id: string; name: string }> =
    wrappedSpotLightNodes.length > 0
      ? wrappedSpotLightNodes.map((c) => ({ id: `node-${makeId()}`, name: c.name }))
      : spotlightMeta && schema?.id === "traffic-lamp"
        ? [{ id: `node-${makeId()}`, name: "路灯体积光" }]
        : []

  interface AnimClipChildSpec {
    id: string
    name: string
    play: boolean
    countFrame: number
  }
  const perModelClipsRaw =
    animChildMeta?.perModelClips &&
    typeof animChildMeta.perModelClips === "object" &&
    animChildMeta.perModelClips !== null
      ? (animChildMeta.perModelClips as Record<string, unknown>)
      : undefined
  const perModelClipEntry =
    itemId && perModelClipsRaw && typeof perModelClipsRaw[itemId] === "object"
      ? (perModelClipsRaw[itemId] as {
          clips?: unknown
          defaultPlay?: unknown
          frames?: unknown
        })
      : undefined
  const wrappedAnimNodes = (wrappedInstChildren ?? []).filter(
    (c) => c.type === "动画" || c.name.endsWith("Action"),
  )
  const animClipsFromEntry = Array.isArray(perModelClipEntry?.clips)
    ? perModelClipEntry.clips.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
    : []
  const animClipSpecs: AnimClipChildSpec[] = []
  if (wrappedAnimNodes.length > 0 || animClipsFromEntry.length > 0) {
    const orderedClipNames =
      wrappedAnimNodes.length > 0
        ? wrappedAnimNodes.map((c) => c.name)
        : animClipsFromEntry
    const defaultPlayMap =
      perModelClipEntry?.defaultPlay && typeof perModelClipEntry.defaultPlay === "object"
        ? (perModelClipEntry.defaultPlay as Record<string, unknown>)
        : undefined
    const schemaCountFrame = Number(findSchemaFieldDefault(schema, "animation-count-frame") ?? 198) || 198
    const entryFrames =
      typeof perModelClipEntry?.frames === "number" && Number.isFinite(perModelClipEntry.frames)
        ? perModelClipEntry.frames
        : schemaCountFrame
    const defaultSchemaPlay = Boolean(findSchemaFieldDefault(schema, "play-animation") ?? true)
    for (const clipName of orderedClipNames) {
      const clipPlay =
        defaultPlayMap && typeof defaultPlayMap[clipName] === "boolean"
          ? Boolean(defaultPlayMap[clipName])
          : defaultSchemaPlay
      animClipSpecs.push({
        id: `node-${makeId()}`,
        name: clipName,
        play: clipPlay,
        countFrame: entryFrames,
      })
    }
  } else if (animNamingPattern && !animNamingPattern.includes("/")) {
    const animChildName = animNamingPattern.includes("<modelKey>")
      ? (wrappedActionNode?.name ??
        rawLayerTreeEntries.find((e) => e.name.endsWith("Action"))?.name ??
        (itemId ? `${itemId}Action` : ""))
      : animNamingPattern
    if (animChildName) {
      const animCountFrame =
        Number(findSchemaFieldDefault(schema, "animation-count-frame") ?? 432) || 432
      animClipSpecs.push({
        id: `node-${makeId()}`,
        name: animChildName,
        play: Boolean(findSchemaFieldDefault(schema, "play-animation") ?? true),
        countFrame: animCountFrame,
      })
    }
  }
  const animNamesSet = new Set(animClipSpecs.map((s) => s.name))

  const pieceChildIds = [
    ...animClipSpecs.map((s) => s.id),
    ...spotlightChildSpecs.map((s) => s.id),
    inlineGroupId,
  ]

  const pieceNode: TwinSceneNode = {
    id: pieceId,
    name: pieceName,
    parentId: manager.id,
    kind: modelUrl ? "gltfModel" : "primitive",
    visible: true,
    nightOnly: Boolean(nightOnly),
    selectable: false,
    highlightOnPick: true,
    highlightColor: "#ffff00",
    position: [round3(position[0]), round3(position[1]), round3(position[2])],
    rotationDeg: [round3(rotationDeg[0]), round3(rotationDeg[1]), round3(rotationDeg[2])],
    scale: [round3(scale[0]), round3(scale[1]), round3(scale[2])],
    castShadows: true,
    receiveShadows: true,
    opacity: 1,
    collision: false,
    children: pieceChildIds,
    props: {
      ...pieceMetaProps,
      kitPieceType: "model-piece-v2",
      sourceLayerId: layerId,
      isLibraryModel: true,
      presetId,
      ...(modelUrl ? { modelUrl, gltfUrl: modelUrl } : {}),
      shape,
      width: defSize[0],
      height: defSize[1],
      depth: defSize[2],
      ...(nightOnly ? { "show-at-night": true } : {}),
      "child-selection-exclusive": false,
      "sync-rotation": true,
      "allow-unhighlight-on-pick": true,
      "receive-decal": true,
      "follow-mesh": "",
      ...(pathNodeId ? { generatedByPathId: pathNodeId } : {}),
    },
  }

  const inlineDescendantNodes: TwinSceneNode[] = []
  const rawInlineEntries = wrappedInlineNode
    ? (wrappedInlineNode.children ?? [])
    : animNamesSet.size > 0
      ? rawLayerTreeEntries.filter((entry) => !animNamesSet.has(entry.name))
      : rawLayerTreeEntries
  const layerTreeEntries = rawInlineEntries.filter((entry) => !isSpotlightTreeNode(entry))
  let inlineChildIds: string[]

  if (layerTreeEntries.length > 0) {
    const leafIndexRef = { current: 0 }
    inlineChildIds = buildInlineLayerTreeNodes({
      entries: layerTreeEntries,
      parentId: inlineGroupId,
      pieceId,
      isTopLevel: true,
      schemaInlineTypeLabel,
      defaultUseVertexColor,
      preferInlineHighPerfPrimitiveLeaves: presetId.startsWith("3d-modellib-vehicles-"),
      materialIdByMeshName,
      materialIdsByMeshName,
      makeId,
      leafIndexRef,
      outNodes: inlineDescendantNodes,
    })
  } else {
    const inlineMeshId = `node-${makeId()}`
    const inlineMeshKind =
      schemaInlineTypeLabel === "内联库模型节点"
        ? "inline-library-model"
        : "inline-library-highperf"
    const fallbackMaterialId = materialIdByMeshName.get("*")
    const fallbackBoundIds =
      materialIdsByMeshName.get("*") ??
      (itemMaterialSpecs.length === 0
        ? Array.from(
            new Set(
              Array.from(materialIdsByMeshName.values()).flat(),
            ),
          )
        : [])
    inlineChildIds = [inlineMeshId]
    inlineDescendantNodes.push({
      id: inlineMeshId,
      name: `${manager.name}_主体网格`,
      parentId: inlineGroupId,
      kind: "transformGroup",
      visible: true,
      selectable: false,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      ...(fallbackMaterialId ? { materialId: fallbackMaterialId } : {}),
      children: [],
      props: {
        kitPieceType: "inline-library-mesh",
        inlineMeshKind,
        gltfRootId: pieceId,
        ...(fallbackBoundIds.length > 0 ? { boundMaterialIds: fallbackBoundIds } : {}),
        "use-vertex-color":
          inlineMeshKind === "inline-library-highperf" ? defaultUseVertexColor : false,
        "vertex-color": "#ffffff",
        isLibraryModel: true,
      },
    })
  }

  const inlineGroupNode: TwinSceneNode = {
    id: inlineGroupId,
    name: "内联节点",
    parentId: pieceId,
    kind: "transformGroup",
    visible: true,
    selectable: false,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    children: inlineChildIds,
    props: {
      kitPieceType: "piece-group",
      isInlineContainer: true,
      isLibraryModel: true,
    },
  }

  const extraChildNodes: TwinSceneNode[] = []
  if (animClipSpecs.length > 0) {
    const animLoop = findSchemaFieldDefault(schema, "animation-loop") ?? true
    const animSpeed = Number(findSchemaFieldDefault(schema, "animation-speed") ?? 1) || 1
    const animSubframes = findSchemaFieldDefault(schema, "animation-subframes") ?? true
    const animFromRaw = Number(findSchemaFieldDefault(schema, "animation-from") ?? 0)
    const animFrom = Number.isFinite(animFromRaw) ? animFromRaw : 0
    const targetMeshNode =
      typeof animChildMeta?.targetMeshNode === "string" ? animChildMeta.targetMeshNode.trim() : ""
    const schemaDefaultCount = Number(findSchemaFieldDefault(schema, "animation-count-frame"))
    const schemaDefaultTo = Number(findSchemaFieldDefault(schema, "animation-to"))
    const totalFramesLocked = Boolean(animChildMeta?.totalFramesLocked)
    for (const spec of animClipSpecs) {
      const animToRaw =
        Number.isFinite(schemaDefaultCount) &&
        Number.isFinite(schemaDefaultTo) &&
        schemaDefaultCount === spec.countFrame
          ? schemaDefaultTo
          : spec.countFrame
      const animTo = Number.isFinite(animToRaw) ? animToRaw : spec.countFrame
      extraChildNodes.push({
        id: spec.id,
        name: spec.name,
        parentId: pieceId,
        kind: "transformGroup",
        visible: true,
        selectable: false,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        children: [],
        props: {
          kitPieceType: "animation",
          locked: animChildMeta?.lockedByDefault !== false,
          targetNodeId: pieceId,
          "target-id": pieceId,
          ...(targetMeshNode ? { targetMeshNode } : {}),
          "animation-name": spec.name,
          activeClip: spec.name,
          "play-animation": spec.play,
          playing: spec.play,
          defaultPlayAnimation: spec.play,
          "animation-loop": Boolean(animLoop),
          loopAnim: Boolean(animLoop),
          "animation-speed": animSpeed,
          speed: animSpeed,
          "animation-subframes": Boolean(animSubframes),
          subframes: Boolean(animSubframes),
          "animation-count-frame": spec.countFrame,
          countFrame: spec.countFrame,
          "animation-from": animFrom,
          animationFrom: animFrom,
          startFrame: animFrom,
          from: animFrom,
          "animation-to": animTo,
          animationTo: animTo,
          endFrame: animTo,
          to: animTo,
          ...(totalFramesLocked ? { totalFramesLocked: true } : {}),
          isLibraryModel: true,
        },
      })
    }
  }

  if (spotlightChildSpecs.length > 0) {
    const spotCfg = resolveSpotlightChildDefaults(schema)
    for (const spotSpec of spotlightChildSpecs) {
      const isLeftHeadlight = spotSpec.name.includes("左大灯")
      const isRightHeadlight = spotSpec.name.includes("右大灯")
      const isVehicleHeadlight = isLeftHeadlight || isRightHeadlight
      const spotX = isVehicleHeadlight
        ? round3((isRightHeadlight ? 1 : -1) * Math.max(0.5, defSize[0] * 0.34))
        : defSize[0] > 1.0
          ? round3(defSize[0] * 0.25)
          : 0
      const spotY = isVehicleHeadlight
        ? round3(Math.max(0.45, defSize[1] * 0.4))
        : round3(Math.max(0.8, defSize[1] * 0.9))
      const spotZ = isVehicleHeadlight ? round3(-defSize[2] * 0.46) : 0
      extraChildNodes.push({
        id: spotSpec.id,
        name: spotSpec.name,
        parentId: pieceId,
        kind: "spotLight",
        visible: spotCfg.enable,
        nightOnly: isVehicleHeadlight ? true : spotCfg.showAtNight,
        selectable: true,
        position: [spotX, spotY, spotZ],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        children: [],
        props: {
          kitPieceType: "volumetric-spot-light",
          enable: spotCfg.enable,
          enabled: spotCfg.enable,
          "show-at-night": isVehicleHeadlight ? true : spotCfg.showAtNight,
          nightOnly: isVehicleHeadlight ? true : spotCfg.showAtNight,
          "sync-rotation": spotCfg.syncRotation,
          syncRotation: spotCfg.syncRotation,
          intensity: spotCfg.intensity,
          tyndallIntensity: spotCfg.tyndallIntensity,
          "tyndall-intensity": spotCfg.tyndallIntensity,
          volumetricGodRay: spotCfg.tyndallIntensity > 0,
          color: spotCfg.diffuseColor,
          diffuseColor: spotCfg.diffuseColor,
          range: spotCfg.range,
          rangeM: spotCfg.range,
          lightRadius: spotCfg.originRadius,
          "origin-radius": spotCfg.originRadius,
          coneRadius: spotCfg.targetRadius,
          "target-radius": spotCfg.targetRadius,
          shadowStrength: 1,
          isLibraryModel: true,
        },
      })
    }
  }

  const pieceLayer: EditableLayer = {
    id: layerId,
    name: pieceName,
    category: "3d",
    presetId: typeof manager.props?.presetId === "string" ? manager.props.presetId : undefined,
    center: [round3(position[0]), round3(position[1]), round3(position[2])],
    size: [
      round3(defSize[0] * scale[0]),
      round3(defSize[1] * scale[1]),
      round3(defSize[2] * scale[2]),
    ],
    color: [defColor[0], defColor[1], defColor[2]],
    ...(rotationDeg[1] !== 0 ? { rotation: round3(rotationDeg[1]) } : {}),
    nodeKind: pieceNode.kind,
    nodeExt: { ...pieceNode.props },
  }

  const nextNodes = nodes.map((n) =>
    n.id === manager.id
      ? { ...n, children: [...(n.children ?? []), pieceId] }
      : n,
  )
  nextNodes.push(pieceNode, ...extraChildNodes, inlineGroupNode, ...inlineDescendantNodes)

  return {
    nextScene: {
      ...scene,
      cuboids: [...scene.cuboids, pieceLayer],
      materials: nextMaterials,
      nodes: nextNodes,
    },
    pieceNode,
    pieceLayer,
  }
}

/** Normalizes a placement yaw angle in degrees into `[0, 360)` rounded to 0.1°. */
export function normalizePlacementYawDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0
  const wrapped = ((deg % 360) + 360) % 360
  const rounded = Math.round(wrapped * 10) / 10
  return rounded >= 360 ? 0 : rounded
}

/** Snaps X/Z world coordinates onto a uniform grid of `snapStep` meters while preserving Y. */
export function snapWorldPositionToGrid(
  worldPos: TwinVector3,
  snapStep: number,
): TwinVector3 {
  const step = clamp(Number.isFinite(snapStep) && snapStep > 0 ? snapStep : 1, 0.1, 50)
  return [
    round3(Math.round(worldPos[0] / step) * step),
    round3(worldPos[1]),
    round3(Math.round(worldPos[2] / step) * step),
  ]
}

/** Computes the next `addLibraryModelPieceAt` transform from ground-pick position + placement toolbar options. */
export function resolveNextLibraryPlacementTransform(params: {
  worldPos: TwinVector3
  defaultSize: TwinVector3
  originAtBase: boolean
  options: LibraryPlacementOptions
  randomSeed?: number
}): {
  position: TwinVector3
  rotationDeg: TwinVector3
  scale: TwinVector3
} {
  const { worldPos, defaultSize, originAtBase, options, randomSeed } = params
  const snapped = options.gridSnap
    ? snapWorldPositionToGrid(worldPos, options.snapStep)
    : ([round3(worldPos[0]), round3(worldPos[1]), round3(worldPos[2])] as TwinVector3)
  const s = round3(clamp(Number.isFinite(options.scale) ? options.scale : 1, 0.1, 20))
  const y = originAtBase ? round3(snapped[1]) : round3((defaultSize[1] * s) / 2)
  const yaw = options.randomRotation
    ? normalizePlacementYawDeg((randomSeed ?? Math.random()) * 360)
    : normalizePlacementYawDeg(options.rotationDeg)
  return {
    position: [round3(snapped[0]), y, round3(snapped[2])],
    rotationDeg: [0, yaw, 0],
    scale: [s, s, s],
  }
}

/** Removes the most recently placed `model-piece-v2` child (and descendants + layer) under a `库模型` manager. */
export function removeLastLibraryModelPiece(
  scene: EditableScene,
  managerId: string,
): {
  nextScene: EditableScene
  removedName: string | null
} {
  const nodes = scene.nodes ?? []
  const manager = nodes.find((n) => n.id === managerId && isLibraryModelManagerNode(n))
  if (!manager) {
    return { nextScene: scene, removedName: null }
  }
  const pieces = nodes.filter(
    (n) => n.parentId === manager.id && isLibraryModelPieceNode(n),
  )
  const lastPiece = pieces[pieces.length - 1]
  if (!lastPiece) {
    return { nextScene: scene, removedName: null }
  }
  const dropNodeIds = new Set<string>([lastPiece.id])
  for (const descId of collectDescendantIds(nodes, lastPiece.id)) {
    dropNodeIds.add(descId)
  }
  const dropLayerIds = new Set<string>()
  if (typeof lastPiece.props?.sourceLayerId === "string" && lastPiece.props.sourceLayerId) {
    dropLayerIds.add(lastPiece.props.sourceLayerId)
  }
  return {
    nextScene: {
      ...scene,
      cuboids: scene.cuboids.filter((c) => !dropLayerIds.has(c.id)),
      nodes: nodes
        .filter((n) => !dropNodeIds.has(n.id))
        .map((n) =>
          n.id === manager.id
            ? { ...n, children: (n.children ?? []).filter((cid) => !dropNodeIds.has(cid)) }
            : n,
        ),
    },
    removedName: lastPiece.name,
  }
}

/** Reads typed `ModelPathConfig` from a `模型路径` or `圈地` node's flat props (handles both nested triplets & DTCD flat FloatList). */
export function readModelPathConfig(node: TwinSceneNode): ModelPathConfig {
  const p = node.props ?? {}
  const waypoints: TwinVector3[] = []
  const rawPts = Array.isArray(p.points)
    ? p.points
    : Array.isArray(p.waypoints)
      ? p.waypoints
      : []
  if (rawPts.length > 0 && rawPts.every((v) => typeof v === "number" && Number.isFinite(v))) {
    for (let i = 0; i + 2 < rawPts.length; i += 3) {
      waypoints.push([Number(rawPts[i]), Number(rawPts[i + 1]), Number(rawPts[i + 2])])
    }
  } else {
    for (const pt of rawPts) {
      if (Array.isArray(pt) && pt.length >= 3) {
        const x = Number(pt[0])
        const y = Number(pt[1])
        const z = Number(pt[2])
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          waypoints.push([x, y, z])
        }
      }
    }
  }
  const rawDirDeg = clamp(asNum(p.pathDirectionDeg, 0), -180, 180)
  const rawDirVec = asVec3(p.pathDirectionVec3 ?? p.direction, [0, rawDirDeg, 0])
  const dirVec: TwinVector3 = [
    clamp(rawDirVec[0], -180, 180),
    clamp(
      typeof p.pathDirectionDeg === "number" &&
        Number.isFinite(p.pathDirectionDeg) &&
        !(Array.isArray(p.pathDirectionVec3) && p.pathDirectionVec3.length >= 3)
        ? p.pathDirectionDeg
        : rawDirVec[1],
      -180,
      180,
    ),
    clamp(rawDirVec[2], -180, 180),
  ]
  return {
    closed: asBool(p.pathClosed ?? p.closed, false),
    offset: asVec3(p.pathOffset ?? p.offset, [0, 0, 0]),
    lineType: p.pathLineType === "curve" ? "curve" : "straight",
    arrangeMode: p.pathArrangeMode === "spacing" ? "spacing" : "count",
    count: Math.round(clamp(asNum(p.pathCount, 10), 1, 100)),
    spacing: clamp(asNum(p.pathSpacing, 10), 0.01, 100),
    randomSpacing: clamp(asNum(p.pathRandomSpacing, 0), 0, 1),
    followDirection: asBool(p.pathFollowDirection, true),
    directionDeg: dirVec[1],
    directionVec3: dirVec,
    randomDirection: (() => {
      const raw = asNum(p.pathRandomDirection, 0)
      return raw > 1 ? clamp(raw / 360, 0, 1) : clamp(raw, 0, 1)
    })(),
    randomScale: clamp(asNum(p.pathRandomScale, 0), 0, 1),
    pathScale: asVec3(node.scale, [1, 1, 1]),
    waypoints,
  }
}

function deterministicHash01(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453
  return x - Math.floor(x)
}

function catmullRomPoint(
  p0: TwinVector3,
  p1: TwinVector3,
  p2: TwinVector3,
  p3: TwinVector3,
  t: number,
): TwinVector3 {
  const t2 = t * t
  const t3 = t2 * t
  const calc = (a: number, b: number, c: number, d: number) =>
    0.5 *
    (2 * b +
      (-a + c) * t +
      (2 * a - 5 * b + 4 * c - d) * t2 +
      (-a + 3 * b - 3 * c + d) * t3)
  return [
    calc(p0[0], p1[0], p2[0], p3[0]),
    calc(p0[1], p1[1], p2[1], p3[1]),
    calc(p0[2], p1[2], p2[2], p3[2]),
  ]
}

function buildDensePolyline(
  waypoints: readonly TwinVector3[],
  lineType: ModelPathLineType,
  closed: boolean,
): TwinVector3[] {
  if (waypoints.length < 2) return [...waypoints]
  const pts: TwinVector3[] = [...waypoints]
  if (closed && pts.length >= 3) {
    pts.push(pts[0]!)
  }
  if (lineType === "straight" || pts.length < 3) {
    return pts
  }
  const dense: TwinVector3[] = []
  const segs = pts.length - 1
  const stepsPerSeg = 12
  for (let i = 0; i < segs; i += 1) {
    const p0 = pts[Math.max(0, i - 1)]!
    const p1 = pts[i]!
    const p2 = pts[i + 1]!
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!
    for (let s = 0; s < stepsPerSeg; s += 1) {
      dense.push(catmullRomPoint(p0, p1, p2, p3, s / stepsPerSeg))
    }
  }
  dense.push(pts[pts.length - 1]!)
  return dense
}

/**
 * Returns the world-space polyline/Catmull-Rom curve points (with `config.offset` applied)
 * for 3D viewport rendering of a `模型路径` overlay.
 */
export function sampleModelPathCurvePolyline(config: ModelPathConfig): TwinVector3[] {
  const poly = buildDensePolyline(config.waypoints, config.lineType, config.closed)
  return poly.map((p) => [
    round3(p[0] + config.offset[0]),
    round3(p[1] + config.offset[1]),
    round3(p[2] + config.offset[2]),
  ])
}

export interface BrushFootprintSamplingOptions {
  circleSegments?: number
  squareEdgeSubdivisions?: number
}

/**
 * Generates closed ground-plane perimeter points (`y = center[1] + 0.05`) for rendering
 * a perspective-projected circle or square vegetation brush footprint in the 3D viewport.
 */
export function buildBrushFootprintWorldPoints(
  center: TwinVector3,
  radius: number,
  shape: "circle" | "square",
  options?: BrushFootprintSamplingOptions,
): TwinVector3[] {
  const r = clamp(Number.isFinite(radius) ? radius : 4, 0.25, 500)
  const y = round3(center[1] + 0.05)
  const pts: TwinVector3[] = []
  if (shape === "square") {
    const corners: [number, number][] = [
      [center[0] - r, center[2] - r],
      [center[0] + r, center[2] - r],
      [center[0] + r, center[2] + r],
      [center[0] - r, center[2] + r],
    ]
    const sub = clamp(Math.round(options?.squareEdgeSubdivisions ?? 4), 2, 64)
    for (let e = 0; e < 4; e += 1) {
      const a = corners[e]!
      const b = corners[(e + 1) % 4]!
      for (let s = 0; s < sub; s += 1) {
        const t = s / sub
        pts.push([round3(a[0] + (b[0] - a[0]) * t), y, round3(a[1] + (b[1] - a[1]) * t)])
      }
    }
    return pts
  }
  const segs = clamp(Math.round(options?.circleSegments ?? 32), 8, 256)
  for (let i = 0; i < segs; i += 1) {
    const theta = (i / segs) * Math.PI * 2
    pts.push([
      round3(center[0] + Math.cos(theta) * r),
      y,
      round3(center[2] + Math.sin(theta) * r),
    ])
  }
  return pts
}

/**
 * Builds closed-loop midpoint probe points `[0.5*(P_i + P_{i+1})]` so steep (`>75°`) cliff lips
 * and sharp ridge crests between consecutive brush perimeter vertices can be detected and lifted.
 */
export function buildClosedLoopMidpoints(pts: readonly TwinVector3[]): TwinVector3[] {
  if (pts.length < 3) return []
  const mids: TwinVector3[] = []
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]!
    const b = pts[(i + 1) % pts.length]!
    mids.push([round3((a[0] + b[0]) * 0.5), round3((a[1] + b[1]) * 0.5), round3((a[2] + b[2]) * 0.5)])
  }
  return mids
}

/**
 * Projects brush perimeter or stroke points using 4-stride `[px, py, pz, groundY]` outward
 * surface-normal samples (`P + n * normalBias`), optionally inserting ridge-crest midpoint
 * vertices and convex cliff-lip Minkowski miter corners so steep (`>75°`) cliff chords never cut underground.
 */
export function projectBrushPointsWithNormalBias(params: {
  points: readonly TwinVector3[]
  surfaceSamples?: Float32Array | readonly number[] | null
  pairOffset?: number
  normalBias?: number
  closedLoop?: boolean
  midpointPairOffset?: number
}): TwinVector3[] {
  const {
    points,
    surfaceSamples,
    pairOffset = 0,
    normalBias = 0.22,
    closedLoop = false,
    midpointPairOffset,
  } = params
  if (points.length === 0) return []
  const bias = clamp(Number.isFinite(normalBias) ? normalBias : 0.22, 0.02, 5)
  interface SampledVertex {
    orig: TwinVector3
    proj: TwinVector3
    groundY: number | null
  }
  const readSampled = (pairIdx: number, fallback: TwinVector3): SampledVertex => {
    const base = pairIdx * 4
    if (surfaceSamples && base + 2 < surfaceSamples.length) {
      const px = surfaceSamples[base]!
      const py = surfaceSamples[base + 1]!
      const pz = surfaceSamples[base + 2]!
      const gy = base + 3 < surfaceSamples.length ? surfaceSamples[base + 3]! : Number.NaN
      if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
        return {
          orig: fallback,
          proj: [round3(px), round3(py), round3(pz)],
          groundY: Number.isFinite(gy) ? gy : null,
        }
      }
    }
    return {
      orig: fallback,
      proj: [fallback[0], round3(fallback[1] + bias), fallback[2]],
      groundY: null,
    }
  }

  const baseSampled = points.map((pt, idx) => readSampled(pairOffset + idx, pt))
  if (
    !closedLoop ||
    baseSampled.length < 3 ||
    midpointPairOffset === undefined ||
    !surfaceSamples
  ) {
    return baseSampled.map((s) => s.proj)
  }

  const expanded: SampledVertex[] = []
  const n = baseSampled.length
  for (let i = 0; i < n; i += 1) {
    const cur = baseSampled[i]!
    const next = baseSampled[(i + 1) % n]!
    expanded.push(cur)
    const midOrig: TwinVector3 = [
      round3((cur.orig[0] + next.orig[0]) * 0.5),
      round3((cur.orig[1] + next.orig[1]) * 0.5),
      round3((cur.orig[2] + next.orig[2]) * 0.5),
    ]
    const midSample = readSampled(midpointPairOffset + i, midOrig)
    if (midSample.groundY !== null) {
      const chordMidY = 0.5 * (cur.proj[1] + next.proj[1])
      if (midSample.proj[1] > chordMidY + 0.04) {
        expanded.push(midSample)
      }
    }
  }

  // Insert planar Minkowski miter corners whenever a sub-chord straddles an unsampled convex cliff lip
  // (`0.04 < tFromHigh < 0.96`), eliminating chord corner-cutting on >75° cliff crests while skipping concave valley toes.
  const out: TwinVector3[] = []
  const m = expanded.length
  for (let i = 0; i < m; i += 1) {
    const a = expanded[i]!
    const b = expanded[(i + 1) % m]!
    out.push(a.proj)
    if (a.groundY === null || b.groundY === null) continue
    const high = a.groundY >= b.groundY ? a : b
    const low = a.groundY >= b.groundY ? b : a
    const gyH = high.groundY!
    const gyL = low.groundY!
    if (gyH - gyL <= bias) continue
    const segDx = low.orig[0] - high.orig[0]
    const segDz = low.orig[2] - high.orig[2]
    const segHoriz = Math.hypot(segDx, segDz)
    if (segHoriz < 1e-3) continue

    const shiftHx = high.proj[0] - high.orig[0]
    const shiftHz = high.proj[2] - high.orig[2]
    const shiftLx = low.proj[0] - low.orig[0]
    const shiftLz = low.proj[2] - low.orig[2]
    // Strictly positive only at convex crests where outward surface normals diverge (`dot > 0`).
    const convexDot = segDx * (shiftLx - shiftHx) + segDz * (shiftLz - shiftHz)
    if (convexDot <= bias * segHoriz * 0.25) continue

    const nHx = shiftHx / bias
    const nHy = clamp((high.proj[1] - gyH) / bias, 0.02, 1)
    const nHz = shiftHz / bias
    const nLx = shiftLx / bias
    const nLy = clamp((low.proj[1] - gyL) / bias, 0.02, 1)
    const nLz = shiftLz / bias
    const ux = segDx / segHoriz
    const uz = segDz / segHoriz
    const slopeAlongChord = (nLx * ux + nLz * uz) / nLy
    if (slopeAlongChord <= 1.0) continue

    const dFromLow = (gyH - gyL) / slopeAlongChord
    const tFromHigh = 1 - dFromLow / segHoriz
    if (tFromHigh <= 0.04 || tFromHigh >= 0.96) continue

    const lipX = high.orig[0] + segDx * tFromHigh
    const lipZ = high.orig[2] + segDz * tFromHigh
    const denom = Math.max(0.7, 1 + nHx * nLx + nHy * nLy + nHz * nLz)
    out.push([
      round3(lipX + ((nHx + nLx) / denom) * bias),
      round3(Math.max(high.proj[1], gyH + ((nHy + nLy) / denom) * bias)),
      round3(lipZ + ((nHz + nLz) / denom) * bias),
    ])
  }
  return out
}

/**
 * Generates a subdivided rotated ground-plane rectangle footprint + `+Z` forward orientation vector
 * for perspective-projected model placement and drag-drop previews in the 3D viewport.
 */
export function buildModelFootprintWorldPoints(params: {
  center: TwinVector3
  size: TwinVector3
  rotationDeg?: number
  scale?: number
}): {
  corners: TwinVector3[]
  forwardBase: TwinVector3
  forwardTip: TwinVector3
} {
  const { center, size, rotationDeg = 0, scale = 1 } = params
  const s = clamp(Number.isFinite(scale) ? scale : 1, 0.1, 20)
  const hx = clamp((size[0] * s) / 2, 0.25, 200)
  const hz = clamp((size[2] * s) / 2, 0.25, 200)
  const y = round3(center[1] + 0.06)
  const rad = (normalizePlacementYawDeg(rotationDeg) * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)

  const rotateLocal = (lx: number, lz: number): TwinVector3 => [
    round3(center[0] + lx * cos + lz * sin),
    y,
    round3(center[2] - lx * sin + lz * cos),
  ]

  const baseCorners: [number, number][] = [
    [-hx, -hz],
    [hx, -hz],
    [hx, hz],
    [-hx, hz],
  ]
  const corners: TwinVector3[] = []
  const sub = 4
  for (let e = 0; e < 4; e += 1) {
    const a = baseCorners[e]!
    const b = baseCorners[(e + 1) % 4]!
    for (let k = 0; k < sub; k += 1) {
      const t = k / sub
      corners.push(rotateLocal(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    }
  }
  const arrowLen = Math.max(hz + 0.6, 1.1)
  return {
    corners,
    forwardBase: [round3(center[0]), y, round3(center[2])],
    forwardTip: rotateLocal(0, arrowLen),
  }
}

/**
 * Samples instance transforms along a `模型路径` (straight or Catmull-Rom curve) supporting
 * count/spacing arrangement, random spacing, direction offset, random scale, and XYZ offset.
 */
export function sampleModelPathTransforms(config: ModelPathConfig): SampledPathTransform[] {
  const poly = buildDensePolyline(config.waypoints, config.lineType, config.closed)
  const dirVec: TwinVector3 = config.directionVec3 ?? [0, config.directionDeg, 0]
  if (poly.length === 0) return []
  if (poly.length === 1) {
    const p = poly[0]!
    const rotY = round3(dirVec[1])
    return [
      {
        position: [
          round3(p[0] + config.offset[0]),
          round3(p[1] + config.offset[1]),
          round3(p[2] + config.offset[2]),
        ],
        rotationYDeg: rotY,
        rotationDeg: [round3(dirVec[0]), rotY, round3(dirVec[2])],
        scale: [...config.pathScale] as TwinVector3,
      },
    ]
  }

  const cumLen: number[] = [0]
  let totalLen = 0
  for (let i = 1; i < poly.length; i += 1) {
    const a = poly[i - 1]!
    const b = poly[i]!
    totalLen += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
    cumLen.push(totalLen)
  }
  if (totalLen < 1e-4) return []

  const sampleCount =
    config.arrangeMode === "spacing"
      ? clamp(Math.floor(totalLen / Math.max(0.01, config.spacing)) + 1, 1, 100)
      : clamp(Math.round(config.count), 1, 100)

  const sampleAtDist = (dist: number): { pos: TwinVector3; dirDeg: number } => {
    const clamped = clamp(dist, 0, totalLen)
    let segIdx = 0
    while (segIdx < cumLen.length - 2 && cumLen[segIdx + 1]! < clamped) {
      segIdx += 1
    }
    const segStart = cumLen[segIdx]!
    const segEnd = cumLen[segIdx + 1]!
    const t = segEnd > segStart ? (clamped - segStart) / (segEnd - segStart) : 0
    const a = poly[segIdx]!
    const b = poly[segIdx + 1]!
    const pos: TwinVector3 = [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ]
    const dx = b[0] - a[0]
    const dz = b[2] - a[2]
    const yawRad = Math.atan2(dx, dz)
    const dirDeg = (yawRad * 180) / Math.PI
    return { pos, dirDeg }
  }

  const out: SampledPathTransform[] = []
  const denom = Math.max(1, sampleCount - 1)
  const stepDist = totalLen / denom
  const followDir = config.followDirection ?? true
  const rawRandDir = clamp(asNum(config.randomDirection, 0), 0, 360)
  const randDirDeg = rawRandDir > 1 ? rawRandDir : rawRandDir * 360
  for (let i = 0; i < sampleCount; i += 1) {
    const baseDist = sampleCount === 1 ? totalLen * 0.5 : i * stepDist
    const jitterRatio = (deterministicHash01(i * 17 + 3) - 0.5) * config.randomSpacing
    const dist =
      i === 0 || i === sampleCount - 1
        ? baseDist
        : clamp(baseDist + stepDist * jitterRatio, 0, totalLen)
    const sampled = sampleAtDist(dist)
    const baseYaw = followDir ? sampled.dirDeg : 0
    const dirJitter =
      randDirDeg > 0 ? (deterministicHash01(i * 37 + 5) * 2 - 1) * randDirDeg * 0.5 : 0
    const scaleJitter =
      1 + (deterministicHash01(i * 31 + 11) * 2 - 1) * config.randomScale * 0.5
    const finalYaw = round3(baseYaw + dirVec[1] + dirJitter)
    out.push({
      position: [
        round3(sampled.pos[0] + config.offset[0]),
        round3(sampled.pos[1] + config.offset[1]),
        round3(sampled.pos[2] + config.offset[2]),
      ],
      rotationYDeg: finalYaw,
      rotationDeg: [round3(dirVec[0]), finalYaw, round3(dirVec[2])],
      scale: [
        round3(Math.max(0.05, config.pathScale[0] * scaleJitter)),
        round3(Math.max(0.05, config.pathScale[1] * scaleJitter)),
        round3(Math.max(0.05, config.pathScale[2] * scaleJitter)),
      ],
    })
  }
  return out
}

/** Creates a `模型路径` child node under a `库模型` manager or `植被笔刷` node. */
export function createModelPathChild(params: {
  scene: EditableScene
  parentId: string
  initialWaypoints?: readonly TwinVector3[]
  makeId: () => string
}): {
  nextScene: EditableScene
  pathNode: TwinSceneNode | null
} {
  const { scene, parentId, initialWaypoints = [], makeId } = params
  const nodes = scene.nodes ?? []
  const parent = nodes.find((n) => n.id === parentId)
  if (!parent || (!isLibraryModelManagerNode(parent) && !isVegetationBrushNode(parent))) {
    return { nextScene: scene, pathNode: null }
  }

  const pathId = `node-${makeId()}`
  const existingNames = new Set(nodes.map((n) => n.name))
  const name = uniqueName(existingNames, "模型路径")
  const pathNode: TwinSceneNode = {
    id: pathId,
    name,
    parentId: parent.id,
    kind: "parametricLine",
    visible: true,
    nightOnly: false,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    children: [],
    props: {
      kitPieceType: "model-path",
      lineKind: "solid",
      color: "#38bdf8",
      width: 2,
      points: initialWaypoints.map((pt) => [round3(pt[0]), round3(pt[1]), round3(pt[2])]),
      pathClosed: false,
      pathOffset: [0, 0, 0],
      pathLineType: "straight",
      pathArrangeMode: "count",
      pathCount: 10,
      pathSpacing: 10,
      pathRandomSpacing: 0,
      pathFollowDirection: true,
      pathDirectionDeg: 0,
      pathDirectionVec3: [0, 0, 0],
      pathRandomDirection: 0,
      pathRandomScale: 0,
    },
  }

  const nextNodes = nodes.map((n) =>
    n.id === parent.id ? { ...n, children: [...(n.children ?? []), pathId] } : n,
  )
  nextNodes.push(pathNode)

  const synced = syncModelPathChildren(
    { ...scene, nodes: nextNodes },
    pathId,
    makeId,
  )
  return {
    nextScene: synced,
    pathNode: synced.nodes?.find((n) => n.id === pathId) ?? pathNode,
  }
}

/**
 * Synchronizes an `enclosure` (`圈地`, e.g. `铁轨`) spline & visibility state onto its child
 * `enclosure-wall` (`围墙`) `gltfModel` node so Engine/Publish tile the track cleanly.
 */
export function syncEnclosureWallNode<T extends { nodes?: TwinSceneNode[] }>(
  scene: T,
  enclosureNodeId: string,
): T {
  const nodes = scene.nodes ?? []
  const enclosure = nodes.find((n) => n.id === enclosureNodeId && isEnclosureNode(n))
  if (!enclosure) return scene
  const cfg = readModelPathConfig(enclosure)
  const encVisible = enclosure.visible !== false && enclosure.props?.enable !== false
  const nextNodes = nodes.map((n) => {
    if (n.parentId !== enclosure.id || !isEnclosureWallNode(n)) return n
    const wallSelfEnabled = n.props?.enable !== false
    return {
      ...n,
      visible: encVisible && wallSelfEnabled,
      props: {
        ...n.props,
        points: cfg.waypoints.map((pt) => [round3(pt[0]), round3(pt[1]), round3(pt[2])]),
        offset: [...cfg.offset],
        closed: cfg.closed,
        pathLineType: cfg.lineType,
      },
    }
  })
  return { ...scene, nodes: nextNodes }
}

/**
 * Creates a `圈地 -> 围墙` hierarchy under `模型层` for live-aligned `铁轨` (`traffic-rail-enclosure`)
 * without creating an intermediate `model-manager-v2` container or stray static track before points are placed.
 */
export function createRailEnclosureFromPreset(params: {
  scene: EditableScene
  preset: Twin3DPreset
  size?: Vector
  initialPoints?: readonly TwinVector3[]
  makeId: () => string
  attachToModelsFolder: (
    nodes: TwinSceneNode[],
    node: TwinSceneNode,
  ) => { nodes: TwinSceneNode[]; attachedNode: TwinSceneNode }
}): {
  nextScene: EditableScene
  enclosureNode: TwinSceneNode
  wallNode: TwinSceneNode
} {
  const { scene, preset, size, initialPoints = [], makeId, attachToModelsFolder } = params
  const nodes = scene.nodes ?? []
  const existingNames = new Set(nodes.map((n) => n.name))

  const modelUrl =
    typeof preset.assetUrl === "string" && preset.assetUrl.trim()
      ? preset.assetUrl.trim()
      : typeof preset.nodeProps?.modelUrl === "string"
        ? preset.nodeProps.modelUrl.trim()
        : ""
  const baseSize: TwinVector3 = [
    size?.[0] && Number.isFinite(size[0]) ? round3(size[0]) : 1.5,
    size?.[1] && Number.isFinite(size[1]) ? round3(size[1]) : 0.7,
    size?.[2] && Number.isFinite(size[2]) ? round3(size[2]) : 5.0,
  ]
  const normalizedPts: TwinVector3[] = initialPoints.map((pt) => [
    round3(pt[0]),
    round3(pt[1]),
    round3(pt[2]),
  ])

  const enclosureId = `node-${makeId()}`
  const wallId = `node-${makeId()}`
  const enclosureName = uniqueName(existingNames, preset.name)
  const metaProps = extractFlatModelLibMetaProps(preset.nodeProps, preset.id, "piece")

  const wallNode: TwinSceneNode = {
    id: wallId,
    name: "围墙",
    parentId: enclosureId,
    kind: modelUrl ? "gltfModel" : "primitive",
    visible: true,
    nightOnly: false,
    selectable: false,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    castShadows: true,
    receiveShadows: true,
    opacity: 1,
    collision: false,
    children: [],
    props: {
      kitPieceType: "enclosure-wall",
      locked: true,
      presetId: preset.id,
      ...(modelUrl ? { modelUrl, gltfUrl: modelUrl } : {}),
      enable: true,
      "wall-size": [4.59, 0.693],
      "base-size": baseSize,
      points: normalizedPts,
      offset: [0, 0, 0],
      closed: false,
      pathLineType: "straight",
      isLibraryModel: true,
    },
  }

  const draftEnclosure: TwinSceneNode = {
    id: enclosureId,
    name: enclosureName,
    kind: "transformGroup",
    visible: true,
    nightOnly: false,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    children: [wallId],
    props: {
      ...metaProps,
      kitPieceType: "enclosure",
      presetId: preset.id,
      ...(modelUrl ? { modelUrl, gltfUrl: modelUrl } : {}),
      "enclosure-selection-setting": "default",
      enable: true,
      points: normalizedPts,
      offset: [0, 0, 0],
      closed: false,
      pathLineType: "straight",
      isLibraryModel: true,
    },
  }

  const attached = attachToModelsFolder([...nodes], draftEnclosure)
  const nextScene: EditableScene = {
    ...scene,
    nodes: [...attached.nodes, wallNode],
  }
  return {
    nextScene,
    enclosureNode: attached.attachedNode,
    wallNode,
  }
}

/**
 * Re-samples a `模型路径` or `圈地` node and updates its generated children.
 */
export function syncModelPathChildren(
  scene: EditableScene,
  pathNodeId: string,
  makeId: () => string,
): EditableScene {
  const nodes = scene.nodes ?? []
  const maybeEnclosure = nodes.find((n) => n.id === pathNodeId && isEnclosureNode(n))
  if (maybeEnclosure) {
    return syncEnclosureWallNode(scene, maybeEnclosure.id)
  }
  const pathNode = nodes.find((n) => n.id === pathNodeId && isModelPathNode(n))
  if (!pathNode || !pathNode.parentId) return scene
  const parent = nodes.find((n) => n.id === pathNode.parentId)
  if (!parent) return scene

  const cfg = readModelPathConfig(pathNode)
  const transforms =
    pathNode.visible === false ? [] : sampleModelPathTransforms(cfg)

  if (isLibraryModelManagerNode(parent)) {
    // Remove previous path-generated pieces (and their inline descendants + paired layers).
    const oldPieces = nodes.filter(
      (n) =>
        n.parentId === parent.id &&
        isLibraryModelPieceNode(n) &&
        n.props?.generatedByPathId === pathNodeId,
    )
    const removeNodeIds = new Set<string>()
    const removeLayerIds = new Set<string>()
    for (const old of oldPieces) {
      removeNodeIds.add(old.id)
      for (const descId of collectDescendantIds(nodes, old.id)) {
        removeNodeIds.add(descId)
      }
      if (typeof old.props?.sourceLayerId === "string") {
        removeLayerIds.add(old.props.sourceLayerId)
      }
    }

    let cleanedScene: EditableScene = {
      ...scene,
      cuboids: scene.cuboids.filter((c) => !removeLayerIds.has(c.id)),
      nodes: nodes
        .filter((n) => !removeNodeIds.has(n.id))
        .map((n) =>
          n.id === parent.id
            ? { ...n, children: (n.children ?? []).filter((cid) => !removeNodeIds.has(cid)) }
            : n,
        ),
    }

    const pathNightOnly = Boolean(pathNode.nightOnly ?? pathNode.props?.["show-at-night"])
    for (const tr of transforms) {
      cleanedScene = addLibraryModelPieceAt({
        scene: cleanedScene,
        managerId: parent.id,
        position: tr.position,
        rotationDeg: tr.rotationDeg ?? [0, tr.rotationYDeg, 0],
        scale: tr.scale,
        pathNodeId,
        nightOnly: pathNightOnly,
        makeId,
      }).nextScene
    }
    return cleanedScene
  }

  if (isVegetationBrushNode(parent)) {
    const prevInstances = Array.isArray(parent.props?.instances)
      ? (parent.props.instances as VegetationInstanceRecord[])
      : []
    const kept = prevInstances.filter((inst) => inst.pathNodeId !== pathNodeId)
    const modelUrl =
      typeof parent.props?.modelUrl === "string"
        ? parent.props.modelUrl
        : typeof parent.props?.gltfUrl === "string"
          ? parent.props.gltfUrl
          : ""
    const generated: VegetationInstanceRecord[] = transforms.map((tr) => ({
      position: tr.position,
      rotationYDeg: tr.rotationYDeg,
      scale: round3((tr.scale[0] + tr.scale[1] + tr.scale[2]) / 3),
      modelUrl,
      pathNodeId,
    }))
    const nextInstances = [...kept, ...generated]
    const nextPathIds = encodeVegetationInstancePathIds(nextInstances)
    const pairedLayerId =
      typeof parent.props?.sourceLayerId === "string" ? parent.props.sourceLayerId : parent.id
    return {
      ...scene,
      cuboids: scene.cuboids.map((c) =>
        c.id === pairedLayerId
          ? {
              ...c,
              nodeExt: { ...c.nodeExt, instances: nextInstances, instancePathNodeIds: nextPathIds },
            }
          : c,
      ),
      nodes: nodes.map((n) =>
        n.id === parent.id
          ? {
              ...n,
              props: { ...n.props, instances: nextInstances, instancePathNodeIds: nextPathIds },
            }
          : n,
      ),
    }
  }

  return scene
}

function encodeVegetationInstancePathIds(
  instances: readonly VegetationInstanceRecord[],
): string[] {
  if (!instances.some((inst) => typeof inst.pathNodeId === "string" && inst.pathNodeId.length > 0)) {
    return []
  }
  return instances.map((inst) => (typeof inst.pathNodeId === "string" ? inst.pathNodeId : ""))
}

/**
 * Removes a `模型路径` (`model-path`) node along with all library pieces (`generatedByPathId`)
 * and vegetation brush instances (`pathNodeId`) generated by that path so no orphaned instances
 * remain after deleting the path.
 */
export function removeModelPathNodeCascade(
  scene: EditableScene,
  pathNodeId: string,
): EditableScene {
  const nodes = scene.nodes ?? []
  const pathNode = nodes.find((n) => n.id === pathNodeId && isModelPathNode(n))
  if (!pathNode) return scene

  const removeIds = new Set<string>([pathNodeId])
  for (const descId of collectDescendantIds(nodes, pathNodeId)) {
    removeIds.add(descId)
  }
  for (const candidate of nodes) {
    if (isLibraryModelPieceNode(candidate) && candidate.props?.generatedByPathId === pathNodeId) {
      removeIds.add(candidate.id)
      for (const descId of collectDescendantIds(nodes, candidate.id)) {
        removeIds.add(descId)
      }
    }
  }

  const removeLayerIds = new Set<string>()
  for (const candidate of nodes) {
    if (removeIds.has(candidate.id) && typeof candidate.props?.sourceLayerId === "string") {
      removeLayerIds.add(candidate.props.sourceLayerId)
    }
  }

  const parentBrush = pathNode.parentId
    ? nodes.find((n) => n.id === pathNode.parentId && isVegetationBrushNode(n))
    : undefined
  const filteredBrushInstances = parentBrush && Array.isArray(parentBrush.props?.instances)
    ? (parentBrush.props.instances as VegetationInstanceRecord[]).filter(
        (inst) => inst.pathNodeId !== pathNodeId,
      )
    : null
  const filteredBrushPathIds = filteredBrushInstances
    ? encodeVegetationInstancePathIds(filteredBrushInstances)
    : null
  const brushPairedLayerId =
    parentBrush && typeof parentBrush.props?.sourceLayerId === "string"
      ? parentBrush.props.sourceLayerId
      : parentBrush?.id

  return {
    ...scene,
    cuboids: scene.cuboids
      .filter((c) => !removeLayerIds.has(c.id))
      .map((c) =>
        filteredBrushInstances && brushPairedLayerId && c.id === brushPairedLayerId
          ? {
              ...c,
              nodeExt: {
                ...c.nodeExt,
                instances: filteredBrushInstances,
                instancePathNodeIds: filteredBrushPathIds ?? [],
              },
            }
          : c,
      ),
    nodes: nodes
      .filter((n) => !removeIds.has(n.id))
      .map((n) => {
        let nextNode = n
        if (Array.isArray(n.children) && n.children.some((cid) => removeIds.has(cid))) {
          nextNode = { ...nextNode, children: n.children.filter((cid) => !removeIds.has(cid)) }
        }
        if (filteredBrushInstances && parentBrush && n.id === parentBrush.id) {
          nextNode = {
            ...nextNode,
            props: {
              ...nextNode.props,
              instances: filteredBrushInstances,
              instancePathNodeIds: filteredBrushPathIds ?? [],
            },
          }
        }
        return nextNode
      }),
  }
}

/**
 * Ensures there is at most 1 top-level `植被` container (`子组件组`) directly under `场景`
 * (sibling of `模型层`/`形状`/`标绘层`), and inserts or selects a species `植被笔刷` (`tree-manager`)
 * inside it — 1:1 with live ShanHaiBi v4.7.14!
 */
export function ensureVegetationSpeciesBrush(params: {
  scene: EditableScene
  preset: Twin3DPreset
  makeId: () => string
  initialPoint?: TwinVector3
  attachContainerToModelsFolder?: (
    nodes: TwinSceneNode[],
    container: TwinSceneNode,
  ) => { nodes: TwinSceneNode[]; attachedNode: TwinSceneNode }
}): {
  nextScene: EditableScene
  containerNode: TwinSceneNode
  brushNode: TwinSceneNode
  brushLayerId: string
  reusedExistingSpecies: boolean
} {
  const { scene, preset, makeId, initialPoint } = params
  let nextNodes = [...(scene.nodes ?? [])]

  let containerNode = nextNodes.find((n) => isVegetationContainerNode(n))
  if (!containerNode) {
    const containerId = `node-${makeId()}`
    const draftContainer: TwinSceneNode = {
      id: containerId,
      name: "植被",
      kind: "transformGroup",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      children: [],
      props: {
        kitPieceType: "vegetation-group",
        folderRole: "vegetation",
      },
    }
    nextNodes = [...nextNodes, draftContainer]
    containerNode = draftContainer
  }

  // If the same vegetation species (`presetId`) already exists under `植被`, reuse & focus it
  // (and plant 1 instance at `initialPoint` when dragged directly onto the 3D canvas).
  const existingSpecies = nextNodes.find(
    (n) =>
      isVegetationBrushNode(n) &&
      (n.props?.presetId === preset.id || n.name === preset.name),
  )
  if (existingSpecies) {
    const existingLayerId =
      typeof existingSpecies.props?.sourceLayerId === "string"
        ? existingSpecies.props.sourceLayerId
        : existingSpecies.id
    let workingScene: EditableScene = { ...scene, nodes: nextNodes }
    if (initialPoint) {
      workingScene = applyVegetationToolAction({
        scene: workingScene,
        brushNodeId: existingSpecies.id,
        worldPoint: initialPoint,
        overrideMode: "add",
      })
    }
    const updatedBrush =
      workingScene.nodes?.find((n) => n.id === existingSpecies.id) ?? existingSpecies
    return {
      nextScene: workingScene,
      containerNode,
      brushNode: updatedBrush,
      brushLayerId: existingLayerId,
      reusedExistingSpecies: true,
    }
  }

  const layerId = makeId()
  const brushId = `node-${layerId}`
  const modelUrl =
    typeof preset.assetUrl === "string" && preset.assetUrl.trim()
      ? preset.assetUrl.trim()
      : typeof preset.nodeProps?.modelUrl === "string"
        ? preset.nodeProps.modelUrl.trim()
        : ""

  const initialInstances: VegetationInstanceRecord[] = initialPoint
    ? [
        {
          position: [round3(initialPoint[0]), round3(initialPoint[1]), round3(initialPoint[2])],
          rotationYDeg: 0,
          scale: 1,
          modelUrl,
        },
      ]
    : []

  const brushNode: TwinSceneNode = {
    id: brushId,
    name: preset.name,
    parentId: containerNode.id,
    kind: "vegetationBrush",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    children: [],
    props: {
      kitPieceType: "tree-manager",
      sourceLayerId: layerId,
      presetId: preset.id,
      ...(modelUrl ? { modelUrl, gltfUrl: modelUrl } : {}),
      paintActive: true,
      vegetationToolMode: "add",
      brushRadius: 50,
      "brush-radius": 50,
      "brush-shape": "circle",
      density: 50,
      "paint-density": 50,
      "paint-base-size": 1,
      "enable-random-paint-size": true,
      "paint-size-bias": 0.2,
      "paint-rotation": 0,
      "enable-random-paint-rotation": true,
      sizeMin: 0.8,
      sizeMax: 1.2,
      rotMinDeg: 0,
      rotMaxDeg: 360,
      "lod-radius": [30, 5000],
      lodDistance: 30,
      cullDistance: 5000,
      "exceed-culled": false,
      exceedCulled: false,
      "tree-sway-frequency": 1,
      swayFrequency: 1,
      "tree-standalone-wind-control": false,
      standaloneWind: false,
      "tree-wind-speed": 25,
      windSpeed: 25,
      "tree-wind-direction": 0,
      windDirectionDeg: 0,
      "tree-differentiation": true,
      "main-freq": 0.012,
      "interval-color-A": "#ffffff",
      "interval-color-B": "#ffffff",
      "moisture-strength": 0.15,
      "warm-strength": 0.18,
      "elevation-strength": 0.07,
      "detail-amount": 0.08,
      instances: initialInstances,
    },
  }

  const brushLayer: EditableLayer = {
    id: layerId,
    name: preset.name,
    category: "3d",
    presetId: preset.id,
    center: [0, 0, 0],
    size: [10, 4, 10],
    color: [...preset.defaultColor],
    nodeKind: "vegetationBrush",
    nodeExt: { ...brushNode.props },
  }

  nextNodes = nextNodes.map((n) =>
    n.id === containerNode.id
      ? { ...n, children: [...(n.children ?? []), brushId] }
      : n,
  )
  nextNodes.push(brushNode)

  return {
    nextScene: {
      ...scene,
      cuboids: [...scene.cuboids, brushLayer],
      nodes: nextNodes,
    },
    containerNode: nextNodes.find((n) => n.id === containerNode.id) ?? containerNode,
    brushNode,
    brushLayerId: layerId,
    reusedExistingSpecies: false,
  }
}

/** Reads `VegetationBrushToolParams` from a `植被笔刷` node's props. */
export function readVegetationBrushToolParams(
  props: Record<string, unknown> | undefined,
): VegetationBrushToolParams {
  const p = props ?? {}
  const rawMode = p.vegetationToolMode
  const mode: "add" | "brush" | "erase" =
    rawMode === "brush" || rawMode === "erase" ? rawMode : "add"
  return {
    mode,
    brushRadius: clamp(asNum(p["brush-radius"] ?? p.brushRadius, 50), 0.5, 500),
    brushShape: p["brush-shape"] === "square" ? "square" : "circle",
    paintDensity: clamp(asNum(p["paint-density"] ?? p.density, 50), 1, 100),
    baseSize: clamp(asNum(p["paint-base-size"], 1), 0.1, 20),
    randomSize: asBool(p["enable-random-paint-size"], true),
    sizeBias: clamp(asNum(p["paint-size-bias"], 0.2), 0, 0.5),
    rotationDeg: clamp(asNum(p["paint-rotation"], 0), -360, 360),
    randomRotation: asBool(p["enable-random-paint-rotation"], true),
  }
}

/**
 * Applies a viewport click/stroke on a `植被笔刷` node according to the active Shanhaibi tool
 * mode: `add` (single placement), `brush` (circle/square scatter), or `erase` (radius removal).
 */
export function applyVegetationToolAction(params: {
  scene: EditableScene
  brushNodeId: string
  worldPoint: TwinVector3
  overrideMode?: "add" | "brush" | "erase"
  sampleGroundY?: (x: number, z: number) => number | undefined
}): EditableScene {
  const { scene, brushNodeId, worldPoint, overrideMode, sampleGroundY } = params
  const nodes = scene.nodes ?? []
  const brush = nodes.find(
    (n) => n.id === brushNodeId || n.props?.sourceLayerId === brushNodeId,
  )
  if (!brush || !isVegetationBrushNode(brush)) return scene

  const tool = readVegetationBrushToolParams(brush.props)
  const mode = overrideMode ?? tool.mode
  const prevInstances = Array.isArray(brush.props?.instances)
    ? (brush.props.instances as VegetationInstanceRecord[])
    : []
  const modelUrl =
    typeof brush.props?.modelUrl === "string"
      ? brush.props.modelUrl
      : typeof brush.props?.gltfUrl === "string"
        ? brush.props.gltfUrl
        : ""

  let nextInstances: VegetationInstanceRecord[]
  if (mode === "erase") {
    const r = Math.max(0.5, tool.brushRadius)
    nextInstances = prevInstances.filter((inst) => {
      const dx = inst.position[0] - worldPoint[0]
      const dz = inst.position[2] - worldPoint[2]
      if (tool.brushShape === "square") {
        return Math.abs(dx) > r || Math.abs(dz) > r
      }
      return Math.hypot(dx, dz) > r
    })
  } else if (mode === "add") {
    const idx = prevInstances.length
    const scale = tool.randomSize
      ? round3(
          Math.max(
            0.1,
            tool.baseSize * (1 + (deterministicHash01(idx * 13 + 7) * 2 - 1) * tool.sizeBias),
          ),
        )
      : round3(tool.baseSize)
    const rotationYDeg = tool.randomRotation
      ? Math.round(deterministicHash01(idx * 29 + 5) * 360)
      : Math.round(tool.rotationDeg)
    nextInstances = [
      ...prevInstances,
      {
        position: [round3(worldPoint[0]), round3(worldPoint[1]), round3(worldPoint[2])],
        rotationYDeg,
        scale,
        modelUrl,
      },
    ]
  } else {
    // Brush scatter (`circle` or `square`) proportional to `paintDensity` (1..100).
    const count = clamp(Math.round(tool.paintDensity / 12), 2, 12)
    const r = Math.max(1, Math.min(tool.brushRadius, 250))
    const added: VegetationInstanceRecord[] = []
    for (let k = 0; k < count; k += 1) {
      const seed = prevInstances.length + k + 1
      let ox = 0
      let oz = 0
      if (tool.brushShape === "square") {
        ox = (deterministicHash01(seed * 19 + 1) * 2 - 1) * r
        oz = (deterministicHash01(seed * 23 + 2) * 2 - 1) * r
      } else {
        const angle = deterministicHash01(seed * 19 + 1) * Math.PI * 2
        const rad = Math.sqrt(deterministicHash01(seed * 23 + 2)) * r
        ox = Math.cos(angle) * rad
        oz = Math.sin(angle) * rad
      }
      const scale = tool.randomSize
        ? round3(
            Math.max(
              0.1,
              tool.baseSize *
                (1 + (deterministicHash01(seed * 37 + 3) * 2 - 1) * tool.sizeBias),
            ),
          )
        : round3(tool.baseSize)
      const rotationYDeg = tool.randomRotation
        ? Math.round(deterministicHash01(seed * 41 + 9) * 360)
        : Math.round(tool.rotationDeg)
      const px = round3(worldPoint[0] + ox)
      const pz = round3(worldPoint[2] + oz)
      const sampledY = sampleGroundY?.(px, pz)
      const py =
        sampledY !== undefined && Number.isFinite(sampledY)
          ? round3(sampledY)
          : round3(worldPoint[1])
      added.push({
        position: [px, py, pz],
        rotationYDeg,
        scale,
        modelUrl,
      })
    }
    nextInstances = [...prevInstances, ...added]
  }

  const nextPathIds = encodeVegetationInstancePathIds(nextInstances)
  const pairedLayerId =
    typeof brush.props?.sourceLayerId === "string" ? brush.props.sourceLayerId : brush.id
  return {
    ...scene,
    cuboids: scene.cuboids.map((c) =>
      c.id === pairedLayerId
        ? {
            ...c,
            nodeExt: { ...c.nodeExt, instances: nextInstances, instancePathNodeIds: nextPathIds },
          }
        : c,
    ),
    nodes: nodes.map((n) =>
      n.id === brush.id
        ? {
            ...n,
            props: { ...n.props, instances: nextInstances, instancePathNodeIds: nextPathIds },
          }
        : n,
    ),
  }
}

/**
 * Applies a continuous dragged stroke on a `植被笔刷` node (`brush` scatter or `erase` sweep),
 * spacing stamps proportionally to the brush radius so dragging paints/erases smoothly.
 */
export function applyVegetationStrokeAction(params: {
  scene: EditableScene
  brushNodeId: string
  strokePoints: readonly TwinVector3[]
  overrideMode?: "add" | "brush" | "erase"
  sampleGroundY?: (x: number, z: number) => number | undefined
}): EditableScene {
  const { scene, brushNodeId, strokePoints, overrideMode, sampleGroundY } = params
  if (strokePoints.length === 0) return scene
  const brush = (scene.nodes ?? []).find(
    (n) => n.id === brushNodeId || n.props?.sourceLayerId === brushNodeId,
  )
  if (!brush || !isVegetationBrushNode(brush)) return scene
  const tool = readVegetationBrushToolParams(brush.props)
  const mode = overrideMode ?? tool.mode
  if (mode === "add" || strokePoints.length === 1) {
    return applyVegetationToolAction({
      scene,
      brushNodeId: brush.id,
      worldPoint: strokePoints[0]!,
      overrideMode: mode,
      sampleGroundY,
    })
  }
  const minStep =
    mode === "erase"
      ? Math.max(0.4, Math.min(tool.brushRadius * 0.35, 12))
      : Math.max(1.2, Math.min(tool.brushRadius * 0.55, 25))
  let working = scene
  let lastApplied: TwinVector3 | null = null
  for (const pt of strokePoints) {
    if (
      lastApplied &&
      Math.hypot(pt[0] - lastApplied[0], pt[2] - lastApplied[2]) < minStep
    ) {
      continue
    }
    working = applyVegetationToolAction({
      scene: working,
      brushNodeId: brush.id,
      worldPoint: pt,
      overrideMode: mode,
      sampleGroundY,
    })
    lastApplied = pt
  }
  return working
}

/**
 * Evaluates `由名称控制` (`控制显示` + `控制颜色`) on a `场景模型` (`gltf`) node against data rows
 * and returns a map of matched descendant node names -> `{ visible?, color? }`.
 */
export function evaluateSceneModelNameOverrides(
  rootNode: TwinSceneNode,
  rows: readonly Record<string, unknown>[],
): Map<string, { visible?: boolean; color?: string }> {
  const map = new Map<string, { visible?: boolean; color?: string }>()
  if (!isSceneModelRootNode(rootNode) || rows.length === 0) return map
  const p = rootNode.props ?? {}
  const visNameField =
    typeof p.controlVisibleNameField === "string" ? p.controlVisibleNameField.trim() : ""
  const visValField =
    typeof p.controlVisibleValueField === "string" ? p.controlVisibleValueField.trim() : ""
  const colNameField =
    typeof p.controlColorNameField === "string" ? p.controlColorNameField.trim() : ""
  const colValField =
    typeof p.controlColorValueField === "string" ? p.controlColorValueField.trim() : ""

  for (const row of rows) {
    if (
      visNameField &&
      visValField &&
      row[visNameField] !== undefined &&
      row[visValField] !== undefined &&
      row[visValField] !== null &&
      String(row[visValField]).trim() !== ""
    ) {
      const targetName = String(row[visNameField]).trim()
      if (targetName) {
        const rawVal = row[visValField]
        const visible =
          typeof rawVal === "boolean"
            ? rawVal
            : rawVal !== 0 &&
              String(rawVal).trim().toLowerCase() !== "false" &&
              String(rawVal).trim() !== "0"
        const prev = map.get(targetName) ?? {}
        map.set(targetName, { ...prev, visible })
      }
    }
    if (colNameField && colValField && row[colNameField] !== undefined) {
      const targetName = String(row[colNameField]).trim()
      const rawCol = row[colValField]
      if (targetName && typeof rawCol === "string" && rawCol.trim()) {
        const prev = map.get(targetName) ?? {}
        map.set(targetName, { ...prev, color: rawCol.trim() })
      }
    }
  }
  return map
}

/**
 * Applies `由名称控制` (`控制显示` + `控制颜色`) from all `场景模型` (`gltf`) roots onto their
 * matching descendant nodes (and root fallback props for unexpanded GLTFs). Pure TS & publish-safe.
 */
export function applyAllSceneModelNameControls(
  nodes: readonly TwinSceneNode[],
  publicRowsOrResolver:
    | readonly Record<string, unknown>[]
    | ((sourceId?: string) => readonly Record<string, unknown>[]) = [],
  boundRowsByNode?: ReadonlyMap<string, readonly Record<string, unknown>[]>,
): TwinSceneNode[] {
  const roots = nodes.filter(isSceneModelRootNode)
  if (roots.length === 0) return [...nodes]

  const resolveRows =
    typeof publicRowsOrResolver === "function"
      ? publicRowsOrResolver
      : () => publicRowsOrResolver

  // Build descendant-to-root index once so overrides never leak across separate `场景模型` roots.
  const nodeById = new Map<string, TwinSceneNode>()
  for (const n of nodes) nodeById.set(n.id, n)

  const findSceneModelRootId = (node: TwinSceneNode): string | null => {
    if (typeof node.props?.gltfRootId === "string" && node.props.gltfRootId.trim()) {
      return node.props.gltfRootId.trim()
    }
    let cur = node.parentId ? nodeById.get(node.parentId) : undefined
    let guard = 0
    while (cur && guard < 32) {
      if (isSceneModelRootNode(cur)) return cur.id
      cur = cur.parentId ? nodeById.get(cur.parentId) : undefined
      guard += 1
    }
    return null
  }

  const configuredNameControlRoots = new Set<string>()
  const overridesByRoot = new Map<string, Map<string, { visible?: boolean; color?: string }>>()
  for (const root of roots) {
    const p = root.props ?? {}
    const hasNameControl =
      (typeof p.controlVisibleNameField === "string" && p.controlVisibleNameField.trim()) ||
      (typeof p.controlColorNameField === "string" && p.controlColorNameField.trim())
    if (!hasNameControl) continue
    configuredNameControlRoots.add(root.id)

    const sourceId =
      typeof p.publicDataSourceId === "string" && p.publicDataSourceId.trim()
        ? p.publicDataSourceId.trim()
        : undefined
    const boundRows = boundRowsByNode?.get(root.id)
    const rows = boundRows && boundRows.length > 0 ? boundRows : resolveRows(sourceId)
    if (!rows || rows.length === 0) continue

    const ov = evaluateSceneModelNameOverrides(root, rows)
    if (ov.size > 0) {
      overridesByRoot.set(root.id, ov)
    }
  }

  const stripStaleForwardedRootKeys = (
    props: Record<string, unknown> | undefined,
    clearVisible: boolean,
    clearColor: boolean,
  ): { nextProps: Record<string, unknown>; changed: boolean } => {
    const base = props ?? {}
    const visKeys = [
      "visible-mesh-name",
      "visible-mesh-value",
      "visible-mesh-names",
      "visible-mesh-values",
    ]
    const colKeys = [
      "color-mesh-name",
      "color-mesh-value",
      "color-mesh-names",
      "color-mesh-values",
    ]
    const keysToDrop = [
      ...(clearVisible ? visKeys : []),
      ...(clearColor ? colKeys : []),
    ].filter((k) => k in base)
    if (keysToDrop.length === 0) {
      return { nextProps: base, changed: false }
    }
    const nextProps = { ...base }
    for (const k of keysToDrop) {
      delete nextProps[k]
    }
    return { nextProps, changed: true }
  }

  if (overridesByRoot.size === 0) {
    if (configuredNameControlRoots.size === 0) return [...nodes]
    return nodes.map((node) => {
      if (!configuredNameControlRoots.has(node.id)) return node
      const stripped = stripStaleForwardedRootKeys(node.props, true, true)
      return stripped.changed ? { ...node, props: stripped.nextProps } : node
    })
  }

  // Track which named targets matched concrete expanded leaf sub-mesh nodes under each root,
  // while cascading multi-level ancestor group overrides (`模型组` / `inline-library-mesh`)
  // nearest-first down `parentId` to all expanded descendants.
  const parentIdsWithKids = new Set<string>()
  for (const candidate of nodes) {
    if (candidate.parentId) parentIdsWithKids.add(candidate.parentId)
  }
  const matchedChildTargets = new Map<string, Set<string>>()
  const updated = nodes.map((node) => {
    const rootId = findSceneModelRootId(node)
    if (!rootId) return node
    const rootMap = overridesByRoot.get(rootId)
    if (!rootMap) return node

    let effVisible: boolean | undefined
    let effColor: string | undefined
    let matchedDirect = false
    let cur: TwinSceneNode | undefined = node
    const visited = new Set<string>()
    while (cur && cur.id !== rootId && !visited.has(cur.id)) {
      visited.add(cur.id)
      const curMeshName =
        typeof cur.props?.gltfMeshName === "string" && cur.props.gltfMeshName.trim()
          ? cur.props.gltfMeshName.trim()
          : ""
      const curOv = rootMap.get(cur.name) ?? (curMeshName ? rootMap.get(curMeshName) : undefined)
      if (curOv) {
        if (cur.id === node.id) {
          matchedDirect = true
          // Only mark leaf sub-mesh targets as consumed so intermediate group targets are ALSO
          // forwarded to root `visible-mesh-names` / `color-mesh-names` for unexpanded Bevy GLTF primitives.
          if (!parentIdsWithKids.has(node.id) && node.kind !== "transformGroup") {
            const set = matchedChildTargets.get(rootId) ?? new Set<string>()
            set.add(node.name)
            if (curMeshName) set.add(curMeshName)
            matchedChildTargets.set(rootId, set)
          }
        }
        if (effVisible === undefined && curOv.visible !== undefined) {
          effVisible = curOv.visible
        }
        if (effColor === undefined && curOv.color) {
          effColor = curOv.color
        }
      }
      cur = cur.parentId ? nodeById.get(cur.parentId) : undefined
    }

    if (!matchedDirect && effVisible === undefined && effColor === undefined) {
      return node
    }
    const extraProps: Record<string, unknown> = {}
    if (effColor) {
      extraProps.color = effColor
      extraProps.albedoColorOverride = effColor
      extraProps["use-vertex-color"] = true
      extraProps["vertex-color"] = effColor
    }
    return {
      ...node,
      ...(effVisible !== undefined ? { visible: effVisible } : {}),
      ...(Object.keys(extraProps).length > 0
        ? { props: { ...node.props, ...extraProps } }
        : {}),
    }
  })

  // Forward ALL unmatched visible/color overrides onto root props via FlatBuffers-native
  // `StrList` / `FloatList` arrays (plus singular first-entry keys for backward compatibility),
  // while stripping stale forwarded keys when rows empty out or move onto expanded leaf nodes.
  return updated.map((node) => {
    if (!configuredNameControlRoots.has(node.id)) return node
    const rootMap = overridesByRoot.get(node.id)
    if (!rootMap) {
      const stripped = stripStaleForwardedRootKeys(node.props, true, true)
      return stripped.changed ? { ...node, props: stripped.nextProps } : node
    }
    const matched = matchedChildTargets.get(node.id)
    const patch: Record<string, unknown> = {}
    const visNames: string[] = []
    const visValues: number[] = []
    const colNames: string[] = []
    const colValues: string[] = []

    for (const [targetName, ov] of rootMap.entries()) {
      if (matched?.has(targetName)) continue
      if (ov.visible !== undefined) {
        if (patch["visible-mesh-name"] === undefined) {
          patch["visible-mesh-name"] = targetName
          patch["visible-mesh-value"] = ov.visible
        }
        visNames.push(targetName)
        visValues.push(ov.visible ? 1 : 0)
      }
      if (ov.color) {
        if (patch["color-mesh-name"] === undefined) {
          patch["color-mesh-name"] = targetName
          patch["color-mesh-value"] = ov.color
        }
        colNames.push(targetName)
        colValues.push(ov.color)
      }
    }
    if (visNames.length > 0) {
      patch["visible-mesh-names"] = visNames
      patch["visible-mesh-values"] = visValues
    }
    if (colNames.length > 0) {
      patch["color-mesh-names"] = colNames
      patch["color-mesh-values"] = colValues
    }
    const stripped = stripStaleForwardedRootKeys(
      node.props,
      visNames.length === 0,
      colNames.length === 0,
    )
    if (!stripped.changed && Object.keys(patch).length === 0) {
      return node
    }
    return { ...node, props: { ...stripped.nextProps, ...patch } }
  })
}

/** Returns a monotonic-safe wall-clock millisecond timestamp for UI dedupe guards. */
export function currentAddTimestampMs(): number {
  return Date.now()
}

/** Short-window dedupe guard preventing double-fired UI add triggers (e.g. dblclick + stray click/drop). */
export function shouldGuardDuplicatePresetAdd(
  lastAdd: { id: string; atMs: number } | null,
  presetId: string,
  nowMs: number,
  windowMs = 320,
): boolean {
  if (!lastAdd || !presetId) return false
  return lastAdd.id === presetId && nowMs >= lastAdd.atMs && nowMs - lastAdd.atMs < windowMs
}

/** Returns true when `id` points to the scene's default ground plane (`3d-ground` / `node-ground-default`). */
export function isDefaultGroundTargetId(
  id: string | null | undefined,
  scene: Pick<EditableScene, "cuboids" | "nodes">,
): boolean {
  if (!id) return false
  if (id === "node-ground-default") return true
  const layer = scene.cuboids.find((c) => c.id === id)
  if (layer?.presetId === "3d-ground") return true
  const node = (scene.nodes ?? []).find((n) => n.id === id)
  if (!node) return false
  if (node.props?.presetId === "3d-ground" || node.props?.kitPieceType === "ground") {
    return true
  }
  if (typeof node.props?.sourceLayerId === "string") {
    const paired = scene.cuboids.find((c) => c.id === node.props?.sourceLayerId)
    if (paired?.presetId === "3d-ground") return true
  }
  return false
}

export type Twin3dDoubleClickAction =
  | { action: "focus"; targetId: string; needsSelect: boolean }
  | { action: "deselect" }
  | { action: "exit-3d" }
  | { action: "none" }

/**
 * Classifies a 3D viewport double-click (1:1 ShanHaiBi interaction):
 * - Double-clicking a real 3D model (or one of its inline sub-meshes / helper lights) resolves to
 *   the owning `model-piece-v2` (and its paired layer ID), selects it if needed, and focuses it.
 * - Double-clicking `model-manager-v2`, blank sky, or the default ground plane never focuses the
 *   ground or manager container; if a model was selected (including on click 1 of the double-click),
 *   it deselects without kicking out of 3D edit mode; otherwise it exits 3D edit mode cleanly.
 */
export function classify3dDoubleClickAction(params: {
  hitId: string | null | undefined
  scene: Pick<EditableScene, "cuboids" | "nodes">
  selectedIds: readonly string[]
  hasActiveAuthoringTool: boolean
  hadRecentSelection?: boolean
}): Twin3dDoubleClickAction {
  const { hitId, scene, selectedIds, hasActiveAuthoringTool, hadRecentSelection = false } = params
  const nodes = scene.nodes ?? []
  const nodeById = new Map(nodes.map((n) => [n.id, n]))

  let resolvedHitId: string | null = null
  if (hitId && !isDefaultGroundTargetId(hitId, scene)) {
    const directNode = nodeById.get(hitId)
    if (directNode) {
      let current: TwinSceneNode | undefined = directNode
      const isInlineSubmesh = (n: TwinSceneNode) => {
        const kpt = n.props?.kitPieceType
        return (
          kpt === "inline-library-mesh" ||
          kpt === "inline-primitive-leaf" ||
          kpt === "piece-group"
        )
      }
      const isHelperChild = (n: TwinSceneNode) =>
        n.kind === "spotLight" || n.kind === "pointLight" || n.kind === "pathAnimation"

      if (isInlineSubmesh(current)) {
        let hops = 0
        while (current && isInlineSubmesh(current) && current.parentId && hops < 16) {
          const parent = nodeById.get(current.parentId)
          if (!parent || isLibraryModelManagerNode(parent)) break
          current = parent
          hops += 1
        }
      } else if (isHelperChild(current) && current.parentId) {
        let cursor = nodeById.get(current.parentId)
        let hops = 0
        while (cursor && hops < 16) {
          if (isLibraryModelPieceNode(cursor)) {
            current = cursor
            break
          }
          if (isLibraryModelManagerNode(cursor)) break
          cursor = cursor.parentId ? nodeById.get(cursor.parentId) : undefined
          hops += 1
        }
      }

      if (
        current &&
        !isLibraryModelManagerNode(current) &&
        !isDefaultGroundTargetId(current.id, scene)
      ) {
        resolvedHitId = current.id
      }
    } else {
      resolvedHitId = hitId
    }
  }

  if (resolvedHitId) {
    const matchedNode = nodeById.get(resolvedHitId)
    const pairedLayerId =
      typeof matchedNode?.props?.sourceLayerId === "string" &&
      scene.cuboids.some((c) => c.id === matchedNode.props?.sourceLayerId)
        ? matchedNode.props.sourceLayerId
        : undefined
    const targetId = pairedLayerId ?? resolvedHitId
    const alreadySelected =
      selectedIds.includes(targetId) ||
      selectedIds.includes(resolvedHitId) ||
      (hitId ? selectedIds.includes(hitId) : false)
    return { action: "focus", targetId, needsSelect: !alreadySelected }
  }
  if (hasActiveAuthoringTool) {
    return { action: "none" }
  }
  if (selectedIds.length > 0 || hadRecentSelection) {
    return { action: "deselect" }
  }
  return { action: "exit-3d" }
}

export type Twin3dDeletePlan =
  | { kind: "noop" }
  | { kind: "blocked"; reason: string }
  | { kind: "camera"; id: string }
  | { kind: "material"; id: string }
  | { kind: "model-path"; id: string }
  | { kind: "targets"; nodeIds: string[]; cuboidIds: string[] }

/**
 * Resolves the authoritative delete plan for keyboard `Delete`/`Backspace` in 3D edit mode across
 * single-select (`model-manager-v2`, `model-piece-v2`, `model-path`, v2-only nodes, paired cuboids,
 * cameras, materials) and multi-select (`Ctrl+Click`).
 */
export function resolveTwin3dDeleteSelection(params: {
  scene: EditableScene
  selectedIds: readonly string[]
  selectedTwinTarget: TwinSelectedTarget
  canDeleteNode?: (node: TwinSceneNode) => { allowed: boolean; reason?: string }
}): Twin3dDeletePlan {
  const { scene, selectedIds, selectedTwinTarget, canDeleteNode } = params
  const nodes = scene.nodes ?? []
  const cuboids = scene.cuboids ?? []

  if (
    selectedIds.length === 0 &&
    (!selectedTwinTarget ||
      selectedTwinTarget.kind === "scene" ||
      selectedTwinTarget.kind === "sky")
  ) {
    return { kind: "noop" }
  }
  if (selectedTwinTarget?.kind === "camera") {
    return { kind: "camera", id: selectedTwinTarget.id }
  }
  if (selectedTwinTarget?.kind === "material") {
    return { kind: "material", id: selectedTwinTarget.id }
  }

  // Collect all candidate IDs from multi-select + active twin target.
  const rawIds: string[] = []
  const pushUnique = (id: string | undefined) => {
    if (id && !rawIds.includes(id)) rawIds.push(id)
  }
  for (const id of selectedIds) pushUnique(id)
  if (selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid") {
    pushUnique(selectedTwinTarget.id)
  }
  if (rawIds.length === 0) return { kind: "noop" }

  const nodeIds: string[] = []
  const cuboidIds: string[] = []
  let blockedReason: string | undefined

  const addNodeId = (id: string) => {
    if (!nodeIds.includes(id)) nodeIds.push(id)
  }
  const addCuboidId = (id: string) => {
    if (!cuboidIds.includes(id)) cuboidIds.push(id)
  }

  for (const id of rawIds) {
    const directNode = nodes.find((n) => n.id === id)
    const directCuboid = cuboids.find((c) => c.id === id)
    const pairedNode =
      directNode ??
      (directCuboid ? nodes.find((n) => n.props?.sourceLayerId === directCuboid.id) : undefined)
    const pairedCuboid =
      directCuboid ??
      (pairedNode && typeof pairedNode.props?.sourceLayerId === "string"
        ? cuboids.find((c) => c.id === pairedNode.props?.sourceLayerId)
        : undefined)

    if (pairedNode) {
      if (pairedNode.props?.locked === true || pairedNode.props?.isBuiltinGroup === true) {
        continue
      }
      if (pairedCuboid?.locked) {
        continue
      }
      if (canDeleteNode) {
        const check = canDeleteNode(pairedNode)
        if (!check.allowed) {
          if (!blockedReason && check.reason) blockedReason = check.reason
          continue
        }
      }
      if (rawIds.length === 1 && isModelPathNode(pairedNode)) {
        return { kind: "model-path", id: pairedNode.id }
      }
      addNodeId(pairedNode.id)
      if (pairedCuboid) addCuboidId(pairedCuboid.id)
    } else if (directCuboid) {
      if (directCuboid.locked) continue
      addCuboidId(directCuboid.id)
    }
  }

  if (nodeIds.length === 0 && cuboidIds.length === 0) {
    return blockedReason ? { kind: "blocked", reason: blockedReason } : { kind: "noop" }
  }
  return { kind: "targets", nodeIds, cuboidIds }
}

export interface ScreenCrosshairLine {
  axis: "x" | "y" | "z"
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * Projects 1:1 ShanHaiBi 3D X/Y/Z sky-blue placement crosshair helper lines (`辅助线`)
 * through `center` with camera near-plane clipping so lines never invert or vanish behind
 * the camera plane.
 */
export function build3dCrosshairScreenLines(params: {
  center: readonly number[]
  width: number
  height: number
  cameraPose?: { position: Vector; target: Vector } | null
  fovDeg?: number
  spanXZ?: number
  spanY?: number
}): ScreenCrosshairLine[] {
  const pose = params.cameraPose
  if (!pose) return []
  const w = Math.max(1, params.width)
  const h = Math.max(1, params.height)
  const [px, py, pz] = pose.position
  const [tx, ty, tz] = pose.target
  const fx = tx - px
  const fy = ty - py
  const fz = tz - pz
  const fLen = Math.hypot(fx, fy, fz)
  if (fLen <= 1e-4) return []
  const fux = fx / fLen
  const fuy = fy / fLen
  const fuz = fz / fLen
  let rx = -fuz
  let rz = fux
  const rLen = Math.hypot(rx, rz)
  if (rLen <= 1e-4) return []
  rx /= rLen
  rz /= rLen
  const ux = -rz * fuy
  const uy = rz * fux - rx * fuz
  const uz = rx * fuy

  const fovRad = ((params.fovDeg ?? 45) * Math.PI) / 180
  const tanHalf = Math.tan(fovRad / 2)
  const aspect = w / h
  const near = 0.12

  const cx = params.center[0] ?? 0
  const cy = params.center[1] ?? 0
  const cz = params.center[2] ?? 0
  const camDist = Math.hypot(cx - px, cy - py, cz - pz)
  const spanXZ = params.spanXZ ?? clamp(camDist * 1.4, 24, 260)
  const spanY = params.spanY ?? clamp(camDist * 0.55, 8, 90)

  const projectPoint = (pt: [number, number, number]): { x: number; y: number } | null => {
    const vx = pt[0] - px
    const vy = pt[1] - py
    const vz = pt[2] - pz
    const depth = vx * fux + vy * fuy + vz * fuz
    if (depth < near - 1e-3) return null
    const rightProj = vx * rx + vz * rz
    const upProj = vx * ux + vy * uy + vz * uz
    const ndcX = rightProj / (depth * tanHalf * aspect)
    const ndcY = upProj / (depth * tanHalf)
    if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) return null
    return {
      x: (ndcX + 1) * 0.5 * w,
      y: (1 - ndcY) * 0.5 * h,
    }
  }

  const clipAndProject = (
    axis: "x" | "y" | "z",
    aIn: [number, number, number],
    bIn: [number, number, number],
  ): ScreenCrosshairLine | null => {
    let a: [number, number, number] = [...aIn]
    let b: [number, number, number] = [...bIn]
    const da = (a[0] - px) * fux + (a[1] - py) * fuy + (a[2] - pz) * fuz - near
    const db = (b[0] - px) * fux + (b[1] - py) * fuy + (b[2] - pz) * fuz - near
    if (da <= 0 && db <= 0) return null
    if (da < 0) {
      const t = clamp(-da / (db - da), 0, 1)
      a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
    } else if (db < 0) {
      const t = clamp(-db / (da - db), 0, 1)
      b = [b[0] + (a[0] - b[0]) * t, b[1] + (a[1] - b[1]) * t, b[2] + (a[2] - b[2]) * t]
    }
    const p1 = projectPoint(a)
    const p2 = projectPoint(b)
    if (!p1 || !p2) return null
    return { axis, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y }
  }

  const lines: ScreenCrosshairLine[] = []
  const xLine = clipAndProject("x", [cx - spanXZ, cy, cz], [cx + spanXZ, cy, cz])
  const zLine = clipAndProject("z", [cx, cy, cz - spanXZ], [cx, cy, cz + spanXZ])
  const yLine = clipAndProject("y", [cx, Math.min(0, cy), cz], [cx, cy + spanY, cz])
  if (xLine) lines.push(xLine)
  if (zLine) lines.push(zLine)
  if (yLine) lines.push(yLine)
  return lines
}
