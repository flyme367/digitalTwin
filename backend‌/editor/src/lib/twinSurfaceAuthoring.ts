import type { Twin3DPreset } from "./editorTypes"
import {
  isInternalTwinMetaNodeId,
  type TwinLegacyCuboid,
  type TwinMaterialDef,
  type TwinNodeKind,
  type TwinSceneDocumentFields,
  type TwinSceneNode,
  type TwinVector3,
} from "./twinSceneTypes"

export interface MaterialPaintState {
  materialId: string
  materialName: string
  swatch: string
}

const NON_MATERIAL_ASSIGNABLE_KINDS = new Set<TwinNodeKind>([
  "transformGroup",
  "water",
  "shallowWater",
  "terrain",
  "materialBrush",
  "vegetationBrush",
  "particleSystem",
  "parametricLine",
  "gisImagery",
  "gisTerrain",
  "gisVector",
  "layerAnimation",
  "explodeAnimation",
  "pathAnimation",
  "carouselAnimation",
  "spotLight",
  "pointLight",
  "volumetricCloud",
  "panorama",
  "marker",
  "flyline",
  "fence",
  "pipeline",
  "streamer",
  "polygon",
  "heatmap",
  "videoFusion",
  "militaryPlot",
])

export function isFrustumTriggerAllowedForNode(
  node?: Pick<TwinSceneNode, "kind" | "props"> | null,
): boolean {
  if (!node) return false
  if (
    node.kind === "primitive" ||
    node.kind === "water" ||
    node.kind === "shallowWater" ||
    node.kind === "terrain" ||
    node.kind === "materialBrush" ||
    node.kind === "spotLight" ||
    node.kind === "pointLight"
  ) {
    return true
  }
  if (
    (node.kind === "gltfModel" && node.props?.isMap3d === true) ||
    (node.kind === "transformGroup" &&
      (node.props?.isMap3dChild === true || node.props?.kitPieceType === "map3d-group"))
  ) {
    return true
  }
  const pieceType = node.props?.kitPieceType
  return (
    pieceType === "transform-node" ||
    pieceType === "mesh" ||
    pieceType === "water-producer" ||
    pieceType === "model-piece-v2" ||
    pieceType === "ao-region"
  )
}

export function isMaterialAssignableNode(
  node: TwinSceneNode | undefined,
  materials?: TwinMaterialDef[],
): boolean {
  if (!node) return false
  if (NON_MATERIAL_ASSIGNABLE_KINDS.has(node.kind)) return false
  if (node.kind === "gltfModel" && node.props?.isMap3d === true) return false
  const kit = node.props?.kitPieceType
  if (
    kit === "ao-region" ||
    kit === "decal" ||
    kit === "shallow-water" ||
    kit === "material-brush" ||
    kit === "water-producer" ||
    kit === "pbr-material-proxy" ||
    kit === "terrain-material-layer" ||
    kit === "military-plot-layer" ||
    (typeof kit === "string" &&
      (kit.endsWith("-manager") ||
        kit.endsWith("-manager-v2") ||
        kit.endsWith("-v2") ||
        kit.startsWith("military-")))
  ) {
    return false
  }
  if (
    node.materialId &&
    materials?.some(
      (m) =>
        m.id === node.materialId &&
        (m.kind === "aoRegion" ||
          m.props?.isSurfaceWaterV2 === true ||
          m.props?.isDecalMaterial === true),
    )
  ) {
    return false
  }
  return true
}

export function isSurfaceWaterTarget(
  node: TwinSceneNode | undefined,
  mat?: TwinMaterialDef,
): boolean {
  if (
    node &&
    (node.kind === "water" ||
      node.kind === "shallowWater" ||
      node.props?.kitPieceType === "shallow-water" ||
      node.props?.kitPieceType === "water-producer")
  ) {
    return true
  }
  if (mat && (mat.props?.isSurfaceWaterV2 === true || mat.kind === "water")) {
    return true
  }
  return false
}

export function isTerrainBrushMaterialTarget(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return (
    node.kind === "terrain" ||
    node.kind === "materialBrush" ||
    node.props?.kitPieceType === "material-brush" ||
    node.props?.kitPieceType === "pbr-material-proxy" ||
    node.props?.kitPieceType === "terrain-material-layer"
  )
}

function isLibraryOrVegetationOwnerNode(node: TwinSceneNode): boolean {
  const kpt = typeof node.props?.kitPieceType === "string" ? node.props.kitPieceType : ""
  return (
    node.kind === "vegetationBrush" ||
    kpt === "tree-manager" ||
    kpt === "vegetation-group" ||
    kpt === "model-manager-v2" ||
    kpt === "model-piece-v2" ||
    kpt === "piece-group" ||
    kpt === "inline-library-mesh" ||
    kpt === "inline-primitive-leaf" ||
    kpt === "model-path"
  )
}

function nodeReferencesMaterial(node: TwinSceneNode, matId: string): boolean {
  if (node.materialId === matId) return true
  const bound = node.props?.boundMaterialIds
  return Array.isArray(bound) && bound.includes(matId)
}

export function isInternalHiddenMaterial(
  mat: TwinMaterialDef | undefined,
  nodes?: readonly TwinSceneNode[],
): boolean {
  if (!mat) return true
  if (
    mat.kind === "aoRegion" ||
    mat.props?.isDecalMaterial === true ||
    mat.props?.isLibraryInternalMaterial === true ||
    mat.props?.isVegetationInternalMaterial === true
  ) {
    return true
  }
  if (
    nodes &&
    nodes.some((n) => n.materialId === mat.id && n.props?.kitPieceType === "ao-region")
  ) {
    return true
  }
  if (
    nodes &&
    nodes.some((n) => nodeReferencesMaterial(n, mat.id)) &&
    nodes.every(
      (n) =>
        !nodeReferencesMaterial(n, mat.id) ||
        n.props?.kitPieceType === "decal" ||
        n.props?.kitPieceType === "ao-region" ||
        isLibraryOrVegetationOwnerNode(n),
    )
  ) {
    return true
  }
  return false
}

/**
 * Live ShanHaiBi v4.7.14 hides active `地形 > 地形材质` from the top-level `材质` tab
 * (keeping it strictly inside `场景 > 地表 > 地形 > 地形材质`), whereas `材质笔刷 > 非水体材质`
 * remains listed in the `材质` tab with `删除` disabled. Once `地形` is deleted, an unreferenced
 * `地形材质` becomes visible/removable via `清理未使用材质`.
 */
export function isHiddenFromMaterialTab(
  mat: TwinMaterialDef | undefined,
  nodes?: readonly TwinSceneNode[],
): boolean {
  if (isInternalHiddenMaterial(mat, nodes)) return true
  if (!mat || !nodes || mat.props?.isSurfaceProxyMaterial !== true) return false
  const ownedByActiveTerrain = nodes.some(
    (n) =>
      (n.kind === "terrain" && n.materialId === mat.id) ||
      (n.props?.kitPieceType === "pbr-material-proxy" &&
        n.props?.proxyMaterialId === mat.id &&
        n.parentId !== undefined &&
        nodes.some((p) => p.id === n.parentId && p.kind === "terrain")),
  )
  if (!ownedByActiveTerrain) return false
  const usedByNonTerrain = nodes.some(
    (n) =>
      n.kind !== "terrain" &&
      !(
        n.props?.kitPieceType === "pbr-material-proxy" &&
        n.parentId !== undefined &&
        nodes.some((p) => p.id === n.parentId && p.kind === "terrain")
      ) &&
      (n.materialId === mat.id || n.props?.proxyMaterialId === mat.id),
  )
  return !usedByNonTerrain
}

export function isMaterialUnableToReplace(
  mat: TwinMaterialDef | undefined,
  nodes?: readonly TwinSceneNode[],
): boolean {
  if (!mat) return true
  if (
    mat.kind === "aoRegion" ||
    mat.props?.unableReplace === true ||
    mat.props?.isSurfaceWaterV2 === true ||
    mat.props?.isSurfaceProxyMaterial === true ||
    mat.props?.isDecalMaterial === true
  ) {
    return true
  }
  if (
    nodes?.some(
      (n) =>
        (n.materialId === mat.id &&
          (n.kind === "water" ||
            n.kind === "shallowWater" ||
            n.kind === "materialBrush" ||
            n.props?.kitPieceType === "decal" ||
            n.props?.kitPieceType === "ao-region")) ||
        (n.props?.proxyMaterialId === mat.id &&
          n.props?.kitPieceType === "pbr-material-proxy"),
    )
  ) {
    return true
  }
  return false
}

export function isMaterialRemovable(
  mat: TwinMaterialDef | undefined,
  nodes?: readonly TwinSceneNode[],
): boolean {
  if (!mat) return false
  if (
    mat.props?.isGltfMaterial === true ||
    mat.props?.isDecalMaterial === true
  ) {
    return false
  }
  if (
    (mat.props?.isSurfaceWaterV2 === true || mat.props?.isSurfaceProxyMaterial === true) &&
    !nodes
  ) {
    return false
  }
  if (
    nodes?.some(
      (n) =>
        (n.materialId === mat.id &&
          (n.kind === "water" ||
            n.kind === "shallowWater" ||
            n.kind === "materialBrush" ||
            n.props?.kitPieceType === "decal" ||
            n.props?.kitPieceType === "ao-region")) ||
        (n.props?.proxyMaterialId === mat.id &&
          n.props?.kitPieceType === "pbr-material-proxy"),
    )
  ) {
    return false
  }
  return true
}

export function listNodesUsingMaterial(
  nodes: readonly TwinSceneNode[] | undefined,
  materialId: string,
): TwinSceneNode[] {
  if (!nodes || !materialId) return []
  return nodes.filter(
    (n) =>
      !isInternalTwinMetaNodeId(n.id) &&
      n.props?.kitPieceType !== "ao-region" &&
      n.props?.kitPieceType !== "decal" &&
      (n.materialId === materialId ||
        n.props?.proxyMaterialId === materialId ||
        (Array.isArray(n.props?.boundMaterialIds) &&
          (n.props.boundMaterialIds as unknown[]).includes(materialId))),
  )
}

export function cloneIndependentMaterialForNode(
  materials: readonly TwinMaterialDef[],
  sourceMaterial: TwinMaterialDef,
  nextId: string,
): TwinMaterialDef {
  const baseName = (sourceMaterial.name || "材质").replace(/\(\d+\)$/, "").trim() || "材质"
  const taken = new Set(materials.map((m) => m.name))
  let idx = 1
  let candidateName = `${baseName}(${idx})`
  while (taken.has(candidateName)) {
    idx += 1
    candidateName = `${baseName}(${idx})`
  }
  const cloned = structuredClone(sourceMaterial)
  if (cloned.props) {
    delete cloned.props.isGltfMaterial
    delete cloned.props.unableReplace
    delete cloned.props.isSurfaceWaterV2
    delete cloned.props.isSurfaceProxyMaterial
    delete cloned.props.isShallowWaterMaterial
    delete cloned.props.isDecalMaterial
    if (Object.keys(cloned.props).length === 0) {
      delete cloned.props
    }
  }
  return {
    ...cloned,
    id: nextId,
    name: candidateName,
  }
}

export type SurfaceDocumentLike = TwinSceneDocumentFields & {
  cuboids?: TwinLegacyCuboid[]
}

export type SurfaceCenterMode = "keep" | "world" | "self"
export type SurfacePointWaterKind = "lake" | "pool" | "river"
export type SurfacePointAuthoringKind =
  | SurfacePointWaterKind
  | "polygonPlane"
  | "curvedPatch"
  | "parametricLine"
export type ParametricLineAuthoringStyle = "solid" | "dashed" | "segments"
export type SurfaceRiverToolMode = "position" | "scaling"

/** Returns true for open-path authoring kinds (`river`, `curvedPatch`, `parametricLine`) requiring `>= 2` points. */
export function isOpenPathAuthoringKind(kind: SurfacePointAuthoringKind): boolean {
  return kind === "river" || kind === "curvedPatch" || kind === "parametricLine"
}

/** Returns true for ribbon authoring kinds (`river`, `curvedPatch`) supporting per-point width scaling. */
export function isRibbonAuthoringKind(kind: SurfacePointAuthoringKind): boolean {
  return kind === "river" || kind === "curvedPatch"
}

export function defaultRibbonWidthForKind(kind: SurfacePointAuthoringKind): number {
  return kind === "curvedPatch" ? 3 : 10
}

export interface SurfaceAuthoringState {
  nodeId: string
  layerId: string
  waterKind: SurfacePointAuthoringKind
  /** Sub-style when `waterKind === "parametricLine"` (`solid` / `dashed` / `segments`). */
  parametricLineKind?: ParametricLineAuthoringStyle
  minPoints: number
  offset: TwinVector3
  centerMode: SurfaceCenterMode
  riverToolMode?: SurfaceRiverToolMode
  draftPoints: TwinVector3[]
  draftWidths?: number[]
  selectedPointIndex?: number
  isNewNode?: boolean
  /** True once live 3D preview has written draft geometry into the scene node prior to commit. */
  livePreviewApplied?: boolean
  /** Snapshot captured before editing an existing node so cancel cleanly restores original geometry. */
  initialSnapshot?: {
    position: TwinVector3
    props: Record<string, unknown>
  }
}

export interface ShallowOutflowPoint {
  position: TwinVector3
  radius: number
  flowRate: number
  ignoreY?: boolean
  riseHeight?: number
}

export const SURFACE_PRESET_IDS = new Set([
  "3d-water-ocean",
  "3d-water-lake",
  "3d-water-pool",
  "3d-water-river",
  "3d-shallow-water",
  "3d-material-brush",
  "3d-procedural-terrain",
])

export function isTwinSurfacePresetId(presetId?: string): boolean {
  return Boolean(presetId && SURFACE_PRESET_IDS.has(presetId))
}

export const TERRAIN_CREATE_DEFAULTS = {
  width: 1000,
  height: 1000,
  subdivisions: 100,
} as const

export interface TerrainCreateConfigDraft {
  width: string
  height: string
  subdivisions: string
}

/** Both drag-to-canvas and double-click creation of `地形` open its dimension config modal first. */
export function shouldOpenTerrainCreateModal(
  presetId: string | undefined,
  hasTerrainConfig: boolean,
): boolean {
  return presetId === "3d-procedural-terrain" && !hasTerrainConfig
}

/** Parse and clamp the `地形` creation modal inputs with default fallbacks for blank/non-positive entries. */
export function parseTerrainCreateConfigDraft(draft: TerrainCreateConfigDraft): {
  width: number
  height: number
  subdivisions: number
} {
  const parsePositive = (raw: string, fallback: number, min: number, truncate: boolean): number => {
    const trimmed = raw.trim()
    if (!trimmed) return fallback
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback
    const normalized = truncate ? Math.trunc(parsed) : parsed
    return Math.max(min, normalized)
  }
  return {
    width: parsePositive(draft.width, TERRAIN_CREATE_DEFAULTS.width, 0.1, false),
    height: parsePositive(draft.height, TERRAIN_CREATE_DEFAULTS.height, 0.1, false),
    subdivisions: parsePositive(draft.subdivisions, TERRAIN_CREATE_DEFAULTS.subdivisions, 1, true),
  }
}

/** Point/path water types (`湖泊`, `泳池`, `河流`) always enter canvas vertex drafting on creation. */
export function shouldStartInteractivePointWater(presetId?: string): boolean {
  return (
    presetId === "3d-water-lake" ||
    presetId === "3d-water-pool" ||
    presetId === "3d-water-river"
  )
}

/** Resolve spawn position: terrain sits at `y = 0` (`[0,0,0]` by default, or drop XZ), others keep `y = sizeY/2`. */
export function resolveTwinSurfaceSpawnCenter(
  presetId: string,
  explicitCenter: TwinVector3 | undefined,
  fallbackCenter: TwinVector3,
  sizeY: number,
): TwinVector3 {
  const clampCoord = (value: number) => Math.max(-10_000, Math.min(10_000, value))
  if (presetId === "3d-procedural-terrain") {
    return explicitCenter
      ? [clampCoord(explicitCenter[0]), 0, clampCoord(explicitCenter[2])]
      : [0, 0, 0]
  }
  if (explicitCenter) {
    return [
      clampCoord(explicitCenter[0]),
      Number((sizeY / 2).toFixed(2)),
      clampCoord(explicitCenter[2]),
    ]
  }
  return fallbackCenter
}

export function uniqueSurfaceName(existingNames: Iterable<string>, baseName: string): string {
  const taken = existingNames instanceof Set ? existingNames : new Set(existingNames)
  if (!taken.has(baseName)) return baseName
  let idx = 2
  while (taken.has(`${baseName} ${idx}`)) idx += 1
  return `${baseName} ${idx}`
}

export function findExistingOceanNode(
  nodes: readonly TwinSceneNode[] | undefined,
): TwinSceneNode | undefined {
  return nodes?.find((n) => n.kind === "water" && n.props?.waterKind === "ocean")
}

/** Collect node IDs plus all descendants referenced by `parentId` or `children`. */
export function collectDescendantTwinNodeIds(
  nodes: readonly TwinSceneNode[] | undefined,
  rootIds: Iterable<string>,
): Set<string> {
  const removeIds = new Set<string>(rootIds)
  if (!nodes || nodes.length === 0 || removeIds.size === 0) return removeIds
  let added = true
  while (added) {
    added = false
    for (const node of nodes) {
      if (removeIds.has(node.id) && Array.isArray(node.children)) {
        for (const cid of node.children) {
          if (!removeIds.has(cid)) {
            removeIds.add(cid)
            added = true
          }
        }
      }
      if (node.parentId && removeIds.has(node.parentId) && !removeIds.has(node.id)) {
        removeIds.add(node.id)
        added = true
      }
    }
  }
  return removeIds
}

export function removeTwinNodesCascade(
  nodes: readonly TwinSceneNode[] | undefined,
  rootIds: Iterable<string>,
): { nodes: TwinSceneNode[] | undefined; removedIds: Set<string> } {
  const removedIds = collectDescendantTwinNodeIds(nodes, rootIds)
  if (!nodes) return { nodes, removedIds }
  const nextNodes = nodes
    .filter((n) => !removedIds.has(n.id))
    .map((n) =>
      Array.isArray(n.children) && n.children.some((cid) => removedIds.has(cid))
        ? { ...n, children: n.children.filter((cid) => !removedIds.has(cid)) }
        : n,
    )
  return { nodes: nextNodes, removedIds }
}

/** Attach a Surface node under the lazy `场景 -> 地表` folder (`group-surface`). */
export function attachNodeToRoleFolderCore(
  nodes: TwinSceneNode[],
  childNode: TwinSceneNode,
  role: "models" | "shapes" | "plotting" | "lights" | "panorama" | "surface" | "decals",
  createIfMissing = false,
): { nodes: TwinSceneNode[]; attachedNode: TwinSceneNode } {
  const folderNames: Record<typeof role, { id: string; name: string }> = {
    models: { id: "group-models", name: "模型层" },
    shapes: { id: "group-shapes", name: "形状" },
    plotting: { id: "group-plotting", name: "标绘层" },
    lights: { id: "group-lights", name: "灯光" },
    panorama: { id: "group-panorama", name: "全景层" },
    surface: { id: "group-surface", name: "地表" },
    decals: { id: "group-decals", name: "贴花层" },
  }
  let working = [...nodes]
  let folder = working.find(
    (n) =>
      n.kind === "transformGroup" &&
      (n.props?.folderRole === role ||
        n.id === folderNames[role].id ||
        n.name === folderNames[role].name),
  )
  if (!folder && createIfMissing) {
    folder = {
      id: folderNames[role].id,
      name: folderNames[role].name,
      kind: "transformGroup",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      children: [],
      props: { folderRole: role, isBuiltinGroup: true },
    }
    if (role !== "panorama") {
      const panoIdx = working.findIndex(
        (n) =>
          n.kind === "transformGroup" &&
          (n.props?.folderRole === "panorama" || n.id === "group-panorama" || n.name === "全景层"),
      )
      if (panoIdx >= 0) {
        working = [...working.slice(0, panoIdx), folder, ...working.slice(panoIdx)]
      } else {
        working = [...working, folder]
      }
    } else {
      working = [...working, folder]
    }
  }
  if (!folder) {
    return { nodes: [...working, childNode], attachedNode: childNode }
  }
  const attached: TwinSceneNode = { ...childNode, parentId: folder.id }
  const folderId = folder.id
  working = working.map((n) => {
    if (n.id !== folderId) return n
    const prev = Array.isArray(n.children) ? n.children : []
    return prev.includes(attached.id) ? n : { ...n, children: [...prev, attached.id] }
  })
  return { nodes: [...working, attached], attachedNode: attached }
}

function makeWaterMaterialDef(
  id: string,
  name: string,
  water: TwinMaterialDef["water"],
  extraProps?: Record<string, unknown>,
  pbrOverrides?: Partial<TwinMaterialDef["pbr"]>,
): TwinMaterialDef {
  const isShallow = extraProps?.isShallowWaterMaterial === true
  return {
    id,
    name,
    kind: "water",
    water,
    pbr: {
      ssrEnabled: true,
      reflectivityColor: "#ffffff",
      f0Coeff: 1,
      ...(!isShallow
        ? {
            normalTextureUrl: "builtin://water-bump",
            normalStrength: 1,
          }
        : {}),
      ...pbrOverrides,
    },
    props: {
      unableReplace: true,
      isSurfaceWaterV2: true,
      "force-depth-write-when-reflect": true,
      "reflection-color": "#ffffff",
      "reflectance-color": "#ffffff",
      "compute-irradiance-fragment": false,
      "specular-intensity": 1,
      ...extraProps,
    },
  }
}

function makeTerrainProxyPbrMaterialDef(
  id: string,
  name: string,
  roughness: number,
  overrides?: Partial<TwinMaterialDef["pbr"]>,
  extraProps?: Record<string, unknown>,
): TwinMaterialDef {
  return {
    id,
    name,
    kind: "pbr",
    pbr: {
      ior: 1.51,
      roughness,
      metallic: 0,
      backfaceCulling: true,
      receiveVideoFusion: true,
      receiveSnow: true,
      receiveWater: true,
      receiveAoRegion: true,
      emissiveNightOnly: true,
      lightmapNightOnly: true,
      ...overrides,
    },
    props: {
      unableReplace: true,
      isSurfaceProxyMaterial: true,
      "ambient-impact-analytical": 0,
      ...extraProps,
    },
  }
}

function makeTerrainLayerNode(opts: {
  id: string
  name: string
  parentId: string
  albedoTexture: string
  bumpTexture?: string
  mixTexture?: string
}): TwinSceneNode {
  return {
    id: opts.id,
    name: opts.name,
    kind: "transformGroup",
    parentId: opts.parentId,
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      kitPieceType: "terrain-material-layer",
      "albedo-texture": opts.albedoTexture,
      "bump-texture": opts.bumpTexture ?? "",
      "mix-terrain-texture": opts.mixTexture ?? "",
      "texture-uvScale": [1, 1],
    },
  }
}

function normalizeOutflowList(raw: unknown): ShallowOutflowPoint[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => {
      const pos = Array.isArray(item.position) ? item.position : [0, 1, 0]
      const out: ShallowOutflowPoint = {
        position: [Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0] as TwinVector3,
        radius: Number(item.radius) || 10,
        flowRate: Number(item.flowRate) || 5,
      }
      if (typeof item.ignoreY === "boolean") out.ignoreY = item.ignoreY
      if (typeof item.riseHeight === "number" && Number.isFinite(item.riseHeight)) {
        out.riseHeight = Math.max(0, item.riseHeight)
      }
      return out
    })
}

export interface TwinSurfaceCreationResult<TLayer extends TwinLegacyCuboid = TwinLegacyCuboid> {
  layer: TLayer
  rootNode: TwinSceneNode
  extraNodes: TwinSceneNode[]
  newMaterials: TwinMaterialDef[]
  surfaceAuthoring: SurfaceAuthoringState | null
  routedNodes: TwinSceneNode[]
}

/** Build exact 1:1 Shanhaibi v4.7.14 hierarchy, materials, and initial authoring state for all 7 `地表` presets. */
export function buildTwinSurfaceCreationResult<TLayer extends TwinLegacyCuboid>(params: {
  sceneNodes: readonly TwinSceneNode[]
  sceneMaterials: readonly TwinMaterialDef[]
  sceneCuboids: readonly TLayer[]
  preset: Twin3DPreset
  layerId: string
  layerSize: TwinVector3
  center: TwinVector3
  interactiveClick: boolean
  makeId: () => string
  terrainConfig?: { width: number; height: number; subdivisions: number }
  buildLayer: (args: {
    id: string
    name: string
    center: TwinVector3
    size: TwinVector3
    materialId?: string
    nodeExt: Record<string, unknown>
  }) => TLayer
}): TwinSurfaceCreationResult<TLayer> {
  const {
    sceneNodes,
    sceneMaterials,
    sceneCuboids,
    preset,
    layerId,
    layerSize,
    center,
    interactiveClick,
    makeId,
    terrainConfig,
    buildLayer,
  } = params

  const nodeNames = new Set(sceneNodes.map((n) => n.name))
  const cuboidNames = new Set(sceneCuboids.map((c) => c.name).filter((n): n is string => Boolean(n)))
  const allNames = new Set([...nodeNames, ...cuboidNames])
  const matNames = new Set(sceneMaterials.map((m) => m.name))

  const rootName = uniqueSurfaceName(allNames, preset.name)
  const rootId = `node-${layerId}`
  const nextMatName = (base: string) => {
    const n = uniqueSurfaceName(matNames, base)
    matNames.add(n)
    return n
  }

  let primaryMatId: string | undefined
  const newMaterials: TwinMaterialDef[] = []
  const extraNodes: TwinSceneNode[] = []
  let rootChildren: string[] | undefined
  let rootPosition: TwinVector3 = [...center]
  let selectable = true
  let castShadows = true
  let surfaceAuthoring: SurfaceAuthoringState | null = null
  const extraProps: Record<string, unknown> = {
    ...preset.nodeProps,
    isLibraryModel: true,
    sourceLayerId: layerId,
  }

  if (preset.id === "3d-water-ocean") {
    primaryMatId = `mat-${makeId()}`
    selectable = false
    castShadows = false
    extraProps.alphaIndex = Number.MAX_VALUE
    extraProps["custom-SSR-depth"] = false
    extraProps["receive-decal"] = true
    extraProps["sync-rotation"] = true
    newMaterials.push(
      makeWaterMaterialDef(primaryMatId, nextMatName("海洋材质"), {
        waveshapeType: "gerstner",
        waterType: "ocean",
        useVertexDisplacement: false,
        crestFoamStrength: 1,
        banksideFoamStrength: 1,
        foamWidth: 1,
        waveStrength: [1, 1, 1],
        animSpeed: 1,
        flowDir: [1, 0],
        foamEnabled: true,
        refractionColor: "#008099",
        scatterColor: "#338c8c",
        depthAlphaFactor: 0.72,
        maxTransparentDepth: 15,
      }),
    )
  } else if (
    preset.id === "3d-water-lake" ||
    preset.id === "3d-water-pool" ||
    preset.id === "3d-water-river"
  ) {
    const waterKind: SurfacePointWaterKind =
      preset.id === "3d-water-river" ? "river" : preset.id === "3d-water-pool" ? "pool" : "lake"
    const waterPresets: Record<
      SurfacePointWaterKind,
      {
        label: string
        offset: TwinVector3
        config: NonNullable<TwinMaterialDef["water"]>
      }
    > = {
      lake: {
        label: "湖泊材质",
        offset: [0, 1, 0],
        config: {
          waveshapeType: "gerstner",
          waterType: "ocean",
          useVertexDisplacement: false,
          crestFoamStrength: 1,
          banksideFoamStrength: 1,
          foamWidth: 1,
          waveStrength: [1, 1, 1],
          animSpeed: 1,
          flowDir: [1, 0],
          foamEnabled: true,
          refractionColor: "#008099",
          scatterColor: "#338c8c",
          depthAlphaFactor: 0.72,
          maxTransparentDepth: 15,
        },
      },
      pool: {
        label: "泳池材质",
        offset: [0, 1, 0],
        config: {
          waveshapeType: "gerstner",
          waterType: "pool",
          useVertexDisplacement: false,
          crestFoamStrength: 1,
          banksideFoamStrength: 1,
          foamWidth: 1,
          waveStrength: [1, 1, 1],
          animSpeed: 1,
          flowDir: [1, 0],
          foamEnabled: true,
          refractionColor: "#008099",
          scatterColor: "#338c8c",
          depthAlphaFactor: 0.72,
          maxTransparentDepth: 15,
        },
      },
      river: {
        label: "河流材质",
        offset: [0, 0, 0],
        config: {
          waveshapeType: "gerstner",
          waterType: "river",
          useVertexDisplacement: false,
          crestFoamStrength: 1,
          banksideFoamStrength: 1,
          foamWidth: 1,
          waveStrength: [1, 1, 1],
          animSpeed: 1,
          flowDir: [0, 1],
          mainDirRatio: 0.85,
          foamEnabled: true,
          refractionColor: "#008099",
          scatterColor: "#338c8c",
          depthAlphaFactor: 0.72,
          maxTransparentDepth: 15,
        },
      },
    }
    const spec = waterPresets[waterKind]
    extraProps.offset = [...spec.offset]
    extraProps.alphaIndex = Number.MAX_VALUE
    extraProps["custom-SSR-depth"] = false
    extraProps["receive-decal"] = true
    extraProps["sync-rotation"] = true
    if (waterKind === "lake" || waterKind === "pool") {
      extraProps["curve-polygon"] = false
    }
    if (interactiveClick) {
      rootPosition = [...spec.offset]
      extraProps.surfaceAuthoringHidden = true
      surfaceAuthoring = {
        nodeId: rootId,
        layerId,
        waterKind,
        minPoints: waterKind === "river" ? 2 : 3,
        offset: [...spec.offset] as TwinVector3,
        centerMode: "keep",
        ...(waterKind === "river" ? { riverToolMode: "position" as const, draftWidths: [] } : {}),
        draftPoints: [],
        isNewNode: true,
      }
    }
    selectable = false
    primaryMatId = `mat-${makeId()}`
    newMaterials.push(makeWaterMaterialDef(primaryMatId, nextMatName(spec.label), spec.config))
  } else if (preset.id === "3d-shallow-water") {
    primaryMatId = `mat-${makeId()}`
    newMaterials.push(
      makeWaterMaterialDef(
        primaryMatId,
        nextMatName("浅水模拟材质"),
        {
          foamEnabled: true,
          refractionColor: "#008099",
          scatterColor: "#338c8c",
          maxTransparentDepth: 15,
        },
        { isShallowWaterMaterial: true },
      ),
    )
    const producerId = `outflow-${makeId()}`
    // Child `water-producer` is parented to `shallowWater`, so both its node transform and
    // `shallow_water.rs` basin emitter coordinates are parent-local offsets (`[0, 1, 0]`).
    const producerPos: TwinVector3 = [0, 1, 0]
    extraNodes.push({
      id: producerId,
      name: "出水点",
      kind: "transformGroup",
      parentId: rootId,
      visible: true,
      selectable: true,
      position: producerPos,
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        kitPieceType: "water-producer",
        "water-produce-range-size": [10, 10],
        "water-producer-ignore-y": false,
        "water-producer-rise-height": 0.01,
        "flow-rate": 5,
      },
    })
    rootChildren = [producerId]
    extraProps.outflowPoints = [{ position: producerPos, radius: 10, flowRate: 5 }]
    extraProps.emitterRiseHeights = [-1]
    extraProps.refractionColor = "#008099"
    extraProps.scatterColor = "#338c8c"
    extraProps.maxTransparentDepth = 15
    extraProps.alphaIndex = Number.MAX_VALUE
    extraProps["shallow-water-alpha-index"] = Number.MAX_VALUE
    extraProps["heightmap-update-frequency"] = 0.4
    extraProps["gis-capture"] = ""
  } else if (preset.id === "3d-material-brush") {
    primaryMatId = `mat-${makeId()}`
    const nonWaterMatId = `mat-${makeId()}`
    newMaterials.push(
      makeWaterMaterialDef(
        primaryMatId,
        nextMatName("水体材质"),
        {
          waveshapeType: "normalMap",
          waterType: "ocean",
          useVertexDisplacement: false,
          crestFoamStrength: 1,
          banksideFoamStrength: 0.5,
          foamWidth: 1,
          waveStrength: [1, 1, 1],
          animSpeed: 0.2,
          flowDir: [1, 0],
          foamEnabled: true,
          refractionColor: "#008099",
          scatterColor: "#338c8c",
          maxTransparentDepth: 15,
        },
        undefined,
        {
          normalTextureUrl: "builtin://water-bump",
          normalStrength: 1,
        },
      ),
      makeTerrainProxyPbrMaterialDef(nonWaterMatId, nextMatName("非水体材质"), 0.85, {
        albedoColor: "#eef5e6",
        albedoTextureUrl: "builtin://terrain-grass",
        normalTextureUrl: "builtin://terrain-grass-normal",
        normalStrength: 0.95,
        albedoUvScale: [1, 1],
      }),
    )
    const proxyId = `matproxy-${makeId()}`
    const grassId = `tml-${makeId()}`
    extraNodes.push(
      {
        id: proxyId,
        name: "非水体材质",
        kind: "transformGroup",
        parentId: rootId,
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        children: [grassId],
        props: {
          kitPieceType: "pbr-material-proxy",
          proxyMaterialId: nonWaterMatId,
        },
      },
      makeTerrainLayerNode({
        id: grassId,
        name: "草地",
        parentId: proxyId,
        albedoTexture: "builtin://terrain-grass",
      }),
    )
    rootChildren = [proxyId]
    extraProps.targetMaterialId = nonWaterMatId
    extraProps.alphaIndex = Number.MAX_VALUE
    extraProps["custom-SSR-depth"] = false
    extraProps["receive-decal"] = true
    extraProps["sync-rotation"] = true
    extraProps["water-mask-texture"] = ""
    extraProps["water-capture-mesh"] = ""
  } else if (preset.id === "3d-procedural-terrain") {
    const width = terrainConfig?.width ?? Number(preset.nodeProps?.width ?? 1000)
    const height = terrainConfig?.height ?? Number(preset.nodeProps?.height ?? 1000)
    const subdivisions = terrainConfig?.subdivisions ?? Number(preset.nodeProps?.subdivisions ?? 100)
    selectable = false
    extraProps.width = width
    extraProps.height = height
    extraProps.depth = height
    extraProps.subdivisions = subdivisions
    extraProps["terrain-json-path"] = ""
    extraProps.heightmapMaxHeight = 100
    extraProps.terrainMode = "flat"
    extraProps.brushActive = true
    extraProps["receive-decal"] = true
    extraProps.alphaIndex = Number.MAX_VALUE

    primaryMatId = `mat-${makeId()}`
    newMaterials.push(
      makeTerrainProxyPbrMaterialDef(primaryMatId, nextMatName("地形材质"), 0.86, {
        albedoColor: "#ffffff",
        albedoTextureUrl: "builtin://terrain-detail",
        normalTextureUrl: "builtin://terrain-land-normal",
        normalStrength: 1.15,
        albedoUvScale: [48, 48],
      }),
    )
    const proxyId = `matproxy-${makeId()}`
    const grassId = `tml-${makeId()}`
    const landId = `tml-${makeId()}`
    extraNodes.push(
      {
        id: proxyId,
        name: "地形材质",
        kind: "transformGroup",
        parentId: rootId,
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        children: [grassId, landId],
        props: {
          kitPieceType: "pbr-material-proxy",
          proxyMaterialId: primaryMatId,
        },
      },
      makeTerrainLayerNode({
        id: grassId,
        name: "草地",
        parentId: proxyId,
        albedoTexture: "builtin://terrain-grass",
      }),
      makeTerrainLayerNode({
        id: landId,
        name: "土地",
        parentId: proxyId,
        albedoTexture: "builtin://terrain-land",
        bumpTexture: "builtin://terrain-land-normal",
      }),
    )
    rootChildren = [proxyId]
  }

  const rootNode: TwinSceneNode = {
    id: rootId,
    name: rootName,
    kind: preset.nodeKind ?? "water",
    visible: true,
    selectable,
    highlightOnPick: true,
    castShadows,
    ...(primaryMatId ? { materialId: primaryMatId } : {}),
    position: rootPosition,
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    ...(rootChildren ? { children: rootChildren } : {}),
    props: extraProps,
  }

  const layer = buildLayer({
    id: layerId,
    name: rootName,
    center: rootPosition,
    size: layerSize,
    materialId: primaryMatId,
    nodeExt: extraProps,
  })

  const attached = attachNodeToRoleFolderCore([...sceneNodes], rootNode, "surface", true)
  const routedNodes = [...attached.nodes, ...extraNodes]

  return {
    layer,
    rootNode: attached.attachedNode,
    extraNodes,
    newMaterials,
    surfaceAuthoring,
    routedNodes,
  }
}

export function appendSurfaceAuthoringPoint(
  state: SurfaceAuthoringState,
  worldPos: TwinVector3,
): SurfaceAuthoringState {
  const nextPoint: TwinVector3 = [
    Number((worldPos[0] - state.offset[0]).toFixed(3)),
    state.offset[1],
    Number((worldPos[2] - state.offset[2]).toFixed(3)),
  ]
  const nextPoints = [...state.draftPoints, nextPoint]
  const defW = defaultRibbonWidthForKind(state.waterKind)
  const nextWidths = isRibbonAuthoringKind(state.waterKind)
    ? [
        ...(state.draftWidths ?? state.draftPoints.map(() => defW)),
        state.draftWidths?.[state.draftWidths.length - 1] ?? defW,
      ]
    : state.draftWidths
  return {
    ...state,
    draftPoints: nextPoints,
    selectedPointIndex: nextPoints.length - 1,
    ...(nextWidths ? { draftWidths: nextWidths } : {}),
  }
}

/** Moves an existing draft control point (`pointIndex`) to a new world XZ coordinate. */
export function moveSurfaceAuthoringPoint(
  state: SurfaceAuthoringState,
  pointIndex: number,
  worldPos: TwinVector3,
): SurfaceAuthoringState {
  if (pointIndex < 0 || pointIndex >= state.draftPoints.length) return state
  const nextPoints = state.draftPoints.map((pt, idx) =>
    idx === pointIndex
      ? ([
          Number((worldPos[0] - state.offset[0]).toFixed(3)),
          state.offset[1],
          Number((worldPos[2] - state.offset[2]).toFixed(3)),
        ] as TwinVector3)
      : pt,
  )
  return {
    ...state,
    draftPoints: nextPoints,
    selectedPointIndex: pointIndex,
  }
}

/** Inserts a new control point right after `afterIndex` (wrapping on closed lake/pool rings). */
export function insertSurfaceAuthoringPoint(
  state: SurfaceAuthoringState,
  afterIndex: number,
  worldPos: TwinVector3,
): SurfaceAuthoringState {
  const n = state.draftPoints.length
  if (n < 2 || afterIndex < 0 || afterIndex >= n) return state
  const insertAt = afterIndex + 1
  const nextPoint: TwinVector3 = [
    Number((worldPos[0] - state.offset[0]).toFixed(3)),
    state.offset[1],
    Number((worldPos[2] - state.offset[2]).toFixed(3)),
  ]
  const nextPoints = [
    ...state.draftPoints.slice(0, insertAt),
    nextPoint,
    ...state.draftPoints.slice(insertAt),
  ]
  let nextWidths = state.draftWidths
  if (isRibbonAuthoringKind(state.waterKind)) {
    const defW = defaultRibbonWidthForKind(state.waterKind)
    const base = state.draftPoints.map((_, idx) => state.draftWidths?.[idx] ?? defW)
    const wA = base[afterIndex] ?? defW
    const wB = base[(afterIndex + 1) % n] ?? wA
    const interpW = Number(((wA + wB) * 0.5).toFixed(2))
    nextWidths = [...base.slice(0, insertAt), interpW, ...base.slice(insertAt)]
  }
  return {
    ...state,
    draftPoints: nextPoints,
    selectedPointIndex: insertAt,
    ...(nextWidths ? { draftWidths: nextWidths } : {}),
  }
}

/** Removes a single draft control point at `pointIndex` while maintaining ribbon widths & selection. */
export function removeSurfaceAuthoringPoint(
  state: SurfaceAuthoringState,
  pointIndex: number,
): SurfaceAuthoringState {
  if (pointIndex < 0 || pointIndex >= state.draftPoints.length) return state
  const nextPoints = state.draftPoints.filter((_, idx) => idx !== pointIndex)
  const nextWidths =
    isRibbonAuthoringKind(state.waterKind) && state.draftWidths
      ? state.draftWidths.filter((_, idx) => idx !== pointIndex)
      : state.draftWidths
  const nextSelected =
    nextPoints.length === 0 ? undefined : Math.max(0, Math.min(pointIndex, nextPoints.length - 1))
  return {
    ...state,
    draftPoints: nextPoints,
    ...(nextWidths ? { draftWidths: nextWidths } : {}),
    selectedPointIndex: nextSelected,
  }
}

export function popSurfaceAuthoringPoint(
  state: SurfaceAuthoringState,
): SurfaceAuthoringState {
  if (state.draftPoints.length === 0) return state
  const nextPoints = state.draftPoints.slice(0, -1)
  const nextWidths =
    isRibbonAuthoringKind(state.waterKind) && state.draftWidths
      ? state.draftWidths.slice(0, nextPoints.length)
      : state.draftWidths
  return {
    ...state,
    draftPoints: nextPoints,
    ...(nextWidths ? { draftWidths: nextWidths } : {}),
    ...(state.selectedPointIndex !== undefined
      ? { selectedPointIndex: Math.max(0, Math.min(state.selectedPointIndex, nextPoints.length - 1)) }
      : {}),
  }
}

export function adjustRiverAuthoringWidth(
  state: SurfaceAuthoringState,
  pointIndex: number,
  width: number,
): SurfaceAuthoringState {
  if (
    !isRibbonAuthoringKind(state.waterKind) ||
    pointIndex < 0 ||
    pointIndex >= state.draftPoints.length
  ) {
    return state
  }
  const defW = defaultRibbonWidthForKind(state.waterKind)
  const clamped = Number(Math.max(0.5, Math.min(200, width)).toFixed(2))
  const base = state.draftPoints.map((_, idx) => state.draftWidths?.[idx] ?? defW)
  base[pointIndex] = clamped
  return {
    ...state,
    draftWidths: base,
    selectedPointIndex: pointIndex,
  }
}

export interface SurfaceAuthoringStats {
  pointCount: number
  pathLengthM: number
  polygonAreaM2: number
}

/** Computes live metric path length (meters) and polygon area (m²) for the authoring HUD. */
export function computeSurfaceAuthoringStats(
  state: Pick<SurfaceAuthoringState, "waterKind" | "parametricLineKind" | "draftPoints">,
): SurfaceAuthoringStats {
  const pts = state.draftPoints
  const pointCount = pts.length
  if (pointCount < 2) {
    return { pointCount, pathLengthM: 0, polygonAreaM2: 0 }
  }
  const isClosed = !isOpenPathAuthoringKind(state.waterKind) && pointCount >= 3
  let pathLengthM = 0
  if (state.waterKind === "parametricLine" && state.parametricLineKind === "segments") {
    for (let i = 0; i + 1 < pointCount; i += 2) {
      const a = pts[i]!
      const b = pts[i + 1]!
      pathLengthM += Math.hypot(b[0] - a[0], b[2] - a[2])
    }
  } else {
    const edgeCount = isClosed ? pointCount : pointCount - 1
    for (let i = 0; i < edgeCount; i += 1) {
      const a = pts[i]!
      const b = pts[(i + 1) % pointCount]!
      pathLengthM += Math.hypot(b[0] - a[0], b[2] - a[2])
    }
  }
  let polygonAreaM2 = 0
  if (isClosed) {
    let twiceArea = 0
    for (let i = 0; i < pointCount; i += 1) {
      const a = pts[i]!
      const b = pts[(i + 1) % pointCount]!
      twiceArea += a[0] * b[2] - b[0] * a[2]
    }
    polygonAreaM2 = Math.abs(twiceArea) * 0.5
  }
  return {
    pointCount,
    pathLengthM: Number(pathLengthM.toFixed(1)),
    polygonAreaM2: Number(polygonAreaM2.toFixed(1)),
  }
}

export type WaterAuthoringShortcutAction =
  | { type: "commit" }
  | { type: "cancel" }
  | { type: "removePoint"; pointIndex: number }
  | { type: "setRiverMode"; mode: SurfaceRiverToolMode }
  | { type: "adjustRiverWidth"; pointIndex: number; deltaM: number }

/** Resolves keyboard shortcuts while drawing/editing Lake, Pool, River, PolygonPlane, CurvedPatch, or ParametricLine points. */
export function resolveWaterAuthoringShortcutAction(
  key: string,
  state: SurfaceAuthoringState,
  opts?: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
): WaterAuthoringShortcutAction | null {
  if (opts?.ctrlKey || opts?.metaKey || opts?.altKey) return null
  if (key === "Enter") return { type: "commit" }
  if (key === "Escape") return { type: "cancel" }
  if (key === "Backspace" || key === "Delete") {
    if (state.draftPoints.length === 0) return null
    const idx =
      state.selectedPointIndex !== undefined &&
      state.selectedPointIndex >= 0 &&
      state.selectedPointIndex < state.draftPoints.length
        ? state.selectedPointIndex
        : state.draftPoints.length - 1
    return { type: "removePoint", pointIndex: idx }
  }
  if (isRibbonAuthoringKind(state.waterKind)) {
    if (key === "1") return { type: "setRiverMode", mode: "position" }
    if (key === "2") return { type: "setRiverMode", mode: "scaling" }
    if ((key === "[" || key === "]") && state.draftPoints.length > 0) {
      const idx =
        state.selectedPointIndex !== undefined &&
        state.selectedPointIndex >= 0 &&
        state.selectedPointIndex < state.draftPoints.length
          ? state.selectedPointIndex
          : state.draftPoints.length - 1
      const step = opts?.shiftKey ? 5 : 1
      return { type: "adjustRiverWidth", pointIndex: idx, deltaM: key === "]" ? step : -step }
    }
  }
  return null
}

/**
 * Reconciles saved per-point river `widths` against the node's `widthRatio` (`宽度比例`) so
 * re-entering authoring mode after adjusting `宽度比例` in the inspector matches the live 3D width.
 */
export function reconcileRiverDraftWidths(
  existingWidths: readonly number[] | undefined,
  widthRatio: number,
  pointCount: number,
  defaultWidth = 10,
): number[] {
  const baseW = Number.isFinite(defaultWidth) && defaultWidth > 0 ? defaultWidth : 10
  const safeRatio = Number.isFinite(widthRatio) && widthRatio > 0 ? Math.min(20, Math.max(0.05, widthRatio)) : 1
  const fallbackWidth = Number(Math.max(0.5, Math.min(200, safeRatio * baseW)).toFixed(2))
  if (!existingWidths || existingWidths.length === 0) {
    return Array.from({ length: pointCount }, () => fallbackWidth)
  }
  const base = Array.from({ length: pointCount }, (_, idx) => {
    const raw = existingWidths[idx] ?? existingWidths[existingWidths.length - 1]
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : fallbackWidth
  })
  if (base.length === 0) return base
  const mean = Math.max(0.5, base.reduce((acc, w) => acc + w, 0) / base.length)
  const scale = (safeRatio * baseW) / mean
  if (Math.abs(scale - 1) <= 1e-3) {
    return base.map((w) => Number(Math.max(0.5, Math.min(200, w)).toFixed(2)))
  }
  return base.map((w) => Number(Math.max(0.5, Math.min(200, w * scale)).toFixed(2)))
}

export interface RiverCorridorSample {
  centerline: TwinVector3[]
  leftBank: TwinVector3[]
  rightBank: TwinVector3[]
}

/**
 * Samples a river's world-space centerline and left/right bank polygons along the exact same
 * Catmull-Rom spline, smoothstep width interpolation, and concave inner-bank curvature clamping
 * used by `engine-rs`'s `build_river_ribbon_mesh_with_widths`, so the 2D SVG authoring overlay
 * aligns 1:1 with the 3D curved river ribbon.
 */
export function sampleCatmullRomRiverCorridor(
  worldPoints: readonly TwinVector3[],
  widths: readonly number[] | undefined,
  opts?: { smoothness?: number; useCurve?: boolean; closed?: boolean; defaultWidth?: number },
): RiverCorridorSample {
  const n = worldPoints.length
  if (n < 2) {
    return { centerline: [...worldPoints], leftBank: [], rightBank: [] }
  }
  const smoothness =
    typeof opts?.smoothness === "number" && Number.isFinite(opts.smoothness)
      ? Math.max(0, Math.min(10, opts.smoothness))
      : 0.5
  const useSpline = (opts?.useCurve ?? true) && smoothness > 0.05
  const stepsPerSeg = useSpline ? Math.max(10, Math.min(36, Math.round(smoothness * 10 + 10))) : 4
  const isClosed = Boolean(opts?.closed) && n >= 3
  const segCount = isClosed ? n : n - 1
  const defW =
    typeof opts?.defaultWidth === "number" && Number.isFinite(opts.defaultWidth) && opts.defaultWidth > 0
      ? opts.defaultWidth
      : 10
  const ptWidths = worldPoints.map((_, i) => {
    const w = widths?.[i] ?? widths?.[widths.length - 1]
    return typeof w === "number" && Number.isFinite(w) && w > 0.05 ? Math.min(200, Math.max(0.5, w)) : defW
  })

  const catmull = (p0: TwinVector3, p1: TwinVector3, p2: TwinVector3, p3: TwinVector3, t: number): TwinVector3 => {
    const t2 = t * t
    const t3 = t2 * t
    const evalAxis = (a: number, b: number, c: number, d: number) =>
      0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
    return [
      evalAxis(p0[0], p1[0], p2[0], p3[0]),
      evalAxis(p0[1], p1[1], p2[1], p3[1]),
      evalAxis(p0[2], p1[2], p2[2], p3[2]),
    ]
  }

  const spine: Array<{ pos: TwinVector3; width: number }> = []
  for (let seg = 0; seg < segCount; seg += 1) {
    const i0 = isClosed ? (seg + n - 1) % n : Math.max(0, seg - 1)
    const i1 = seg
    const i2 = isClosed ? (seg + 1) % n : seg + 1
    const i3 = isClosed ? (seg + 2) % n : Math.min(n - 1, seg + 2)
    const p0 = worldPoints[i0]!
    const p1 = worldPoints[i1]!
    const p2 = worldPoints[i2]!
    const p3 = worldPoints[i3]!
    const w1 = ptWidths[i1]!
    const w2 = ptWidths[i2]!
    const count = seg + 1 === segCount ? stepsPerSeg + 1 : stepsPerSeg
    for (let step = 0; step < count; step += 1) {
      const t = step / stepsPerSeg
      const pos: TwinVector3 = useSpline
        ? catmull(p0, p1, p2, p3, t)
        : [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t, p1[2] + (p2[2] - p1[2]) * t]
      const wt = t * t * (3 - 2 * t)
      spine.push({ pos, width: Math.max(0.5, w1 + (w2 - w1) * wt) })
    }
  }

  const centerline: TwinVector3[] = []
  const leftBank: TwinVector3[] = []
  const rightBank: TwinVector3[] = []
  const m = spine.length
  for (let i = 0; i < m; i += 1) {
    const cur = spine[i]!
    const pos = cur.pos
    let tx: number
    let tz: number
    if (isClosed && m >= 3 && (i === 0 || i + 1 === m)) {
      tx = spine[1]!.pos[0] - spine[m - 2]!.pos[0]
      tz = spine[1]!.pos[2] - spine[m - 2]!.pos[2]
    } else if (i === 0) {
      tx = spine[1]!.pos[0] - pos[0]
      tz = spine[1]!.pos[2] - pos[2]
    } else if (i + 1 === m) {
      tx = pos[0] - spine[i - 1]!.pos[0]
      tz = pos[2] - spine[i - 1]!.pos[2]
    } else {
      tx = spine[i + 1]!.pos[0] - spine[i - 1]!.pos[0]
      tz = spine[i + 1]!.pos[2] - spine[i - 1]!.pos[2]
    }
    const tLen = Math.hypot(tx, tz)
    if (tLen > 1e-4) {
      tx /= tLen
      tz /= tLen
    } else {
      tx = 0
      tz = 1
    }
    const rx = -tz
    const rz = tx
    const halfW = cur.width * 0.5
    let negHalfW = halfW
    let posHalfW = halfW

    const prevIdx = i > 0 ? i - 1 : isClosed && m >= 3 ? m - 2 : -1
    const nextIdx = i + 1 < m ? i + 1 : isClosed && m >= 3 ? 1 : -1
    if (prevIdx >= 0 && nextIdx >= 0) {
      const pDx = pos[0] - spine[prevIdx]!.pos[0]
      const pDz = pos[2] - spine[prevIdx]!.pos[2]
      const nDx = spine[nextIdx]!.pos[0] - pos[0]
      const nDz = spine[nextIdx]!.pos[2] - pos[2]
      const pLen = Math.hypot(pDx, pDz)
      const nLen = Math.hypot(nDx, nDz)
      if (pLen > 1e-4 && nLen > 1e-4) {
        const pdx = pDx / pLen
        const pdz = pDz / pLen
        const ndx = nDx / nLen
        const ndz = nDz / nLen
        const dot = Math.max(-1, Math.min(1, pdx * ndx + pdz * ndz))
        const turnAngle = Math.acos(dot)
        if (turnAngle > 0.04) {
          const rCurve = Math.min(pLen, nLen) / turnAngle
          const maxInner = Math.max(0.25, rCurve * 0.88)
          if (maxInner < halfW) {
            const innerSign = (ndx - pdx) * rx + (ndz - pdz) * rz
            if (innerSign > 0) posHalfW = maxInner
            else if (innerSign < 0) negHalfW = maxInner
          }
        }
      }
    }

    centerline.push(pos)
    leftBank.push([pos[0] - rx * negHalfW, pos[1], pos[2] - rz * negHalfW])
    rightBank.push([pos[0] + rx * posHalfW, pos[1], pos[2] + rz * posHalfW])
  }

  return { centerline, leftBank, rightBank }
}

/**
 * Syncs draft authoring points/widths/offset into the live scene node for zero-flicker 3D preview
 * as soon as `draftPoints.length >= minPoints`. Does not touch undo history.
 */
export function applyLiveSurfaceAuthoringPreview<T extends SurfaceDocumentLike>(
  scene: T,
  state: SurfaceAuthoringState,
): { nextScene: T; applied: boolean } {
  if (state.draftPoints.length < state.minPoints) {
    return { nextScene: scene, applied: false }
  }
  const committed = validateAndCommitSurfaceAuthoring(scene, state)
  if (!committed.ok) {
    return { nextScene: scene, applied: false }
  }
  return { nextScene: committed.nextScene, applied: true }
}

/**
 * Clears an active live 3D authoring preview when the user undoes points below `minPoints`
 * (keeping a new drafting node alive and hidden, or restoring an existing node's pre-edit snapshot).
 */
export function clearLiveSurfaceAuthoringPreview<T extends SurfaceDocumentLike>(
  scene: T,
  state: SurfaceAuthoringState,
): T {
  if (!state.isNewNode) {
    return state.initialSnapshot ? cancelSurfaceAuthoring(scene, state).nextScene : scene
  }
  const clearProps = (prev: Record<string, unknown> | undefined) => {
    const next: Record<string, unknown> = {
      ...prev,
      points: [],
      surfaceAuthoringHidden: true,
    }
    if (state.waterKind === "polygonPlane" || state.waterKind === "curvedPatch") {
      next.polygonPoints = []
      next["polygon-points"] = ""
    }
    if (isRibbonAuthoringKind(state.waterKind)) {
      delete next.widths
    }
    if (state.waterKind === "parametricLine") {
      next.segments = []
    }
    return next
  }
  return {
    ...scene,
    nodes: (scene.nodes ?? []).map((n) =>
      n.id === state.nodeId
        ? { ...n, position: [...state.offset] as TwinVector3, props: clearProps(n.props) }
        : n,
    ),
    cuboids: (scene.cuboids ?? []).map((c) => {
      const rec = c as TwinLegacyCuboid & { nodeExt?: Record<string, unknown> }
      return c.id === state.layerId
        ? {
            ...c,
            center: [...state.offset] as TwinVector3,
            ...(rec.nodeExt ? { nodeExt: clearProps(rec.nodeExt) } : {}),
          }
        : c
    }),
  }
}

/** Cancel surface authoring; removes uncommitted new nodes (even if live-previewed) or restores edited nodes to their pre-edit snapshot. */
export function cancelSurfaceAuthoring<T extends SurfaceDocumentLike>(
  scene: T,
  state: SurfaceAuthoringState,
): { nextScene: T; removedNewNode: boolean } {
  const target = (scene.nodes ?? []).find((n) => n.id === state.nodeId)
  if (!state.isNewNode) {
    if (!target || !state.initialSnapshot) {
      return { nextScene: scene, removedNewNode: false }
    }
    const snap = state.initialSnapshot
    const nextNodes = (scene.nodes ?? []).map((n) =>
      n.id === state.nodeId
        ? { ...n, position: [...snap.position] as TwinVector3, props: { ...snap.props } }
        : n,
    )
    const nextCuboids = (scene.cuboids ?? []).map((c) => {
      const rec = c as TwinLegacyCuboid & { nodeExt?: Record<string, unknown> }
      return c.id === state.layerId
        ? {
            ...c,
            center: [...snap.position] as TwinVector3,
            ...(rec.nodeExt ? { nodeExt: { ...snap.props } } : {}),
          }
        : c
    })
    return {
      nextScene: { ...scene, nodes: nextNodes, cuboids: nextCuboids },
      removedNewNode: false,
    }
  }
  const existingPoints = Array.isArray(target?.props?.points)
    ? target.props.points
    : Array.isArray(target?.props?.polygonPoints)
      ? target.props.polygonPoints
      : []
  if (!target || (existingPoints.length >= state.minPoints && !state.livePreviewApplied)) {
    return { nextScene: scene, removedNewNode: false }
  }
  const cascade = removeTwinNodesCascade(scene.nodes, [target.id])
  const remainingNodes = cascade.nodes ?? []
  const nextCuboids = (scene.cuboids ?? []).filter(
    (c) => c.id !== state.layerId && !(c.id && cascade.removedIds.has(c.id)),
  )
  const removedMatId = target.materialId
  const stillReferenced =
    removedMatId !== undefined &&
    remainingNodes.some((n) => n.materialId === removedMatId || n.props?.proxyMaterialId === removedMatId)
  const nextMaterials =
    removedMatId && !stillReferenced
      ? (scene.materials ?? []).filter((m) => m.id !== removedMatId)
      : scene.materials
  return {
    nextScene: {
      ...scene,
      nodes: remainingNodes,
      cuboids: nextCuboids,
      ...(nextMaterials !== scene.materials ? { materials: nextMaterials } : {}),
    },
    removedNewNode: true,
  }
}

export function validateAndCommitSurfaceAuthoring<T extends SurfaceDocumentLike>(
  scene: T,
  state: SurfaceAuthoringState,
): { ok: true; nextScene: T } | { ok: false; error: string } {
  if (state.draftPoints.length < state.minPoints) {
    return {
      ok: false,
      error: isOpenPathAuthoringKind(state.waterKind) ? "至少需要2个点" : "至少需要3个点",
    }
  }
  const nPts = state.draftPoints.length
  const avgX = state.draftPoints.reduce((acc, p) => acc + p[0], 0) / nPts
  const avgZ = state.draftPoints.reduce((acc, p) => acc + p[2], 0) / nPts
  let nextPos: TwinVector3 = [...state.offset]
  let committedPoints: TwinVector3[] = state.draftPoints.map(
    (p) => [p[0], 0, p[2]] as TwinVector3,
  )
  if (state.centerMode === "self") {
    nextPos = [avgX + state.offset[0], state.offset[1], avgZ + state.offset[2]]
    committedPoints = state.draftPoints.map(
      (p) => [p[0] - avgX, 0, p[2] - avgZ] as TwinVector3,
    )
  } else if (state.centerMode === "world") {
    nextPos = [0, 0, 0]
    committedPoints = state.draftPoints.map(
      (p) => [p[0] + state.offset[0], state.offset[1], p[2] + state.offset[2]] as TwinVector3,
    )
  }
  const formatPolygonPointsText = (pts: readonly TwinVector3[]): string =>
    pts
      .map(([x, y, z]) => `${Number(x.toFixed(3))},${Number(y.toFixed(3))},${Number(z.toFixed(3))}`)
      .join(";")
  const defRibbonW = defaultRibbonWidthForKind(state.waterKind)
  const committedWidths =
    isRibbonAuthoringKind(state.waterKind) &&
    Array.isArray(state.draftWidths) &&
    state.draftWidths.length > 0
      ? committedPoints.map((_, idx) => {
          const w = state.draftWidths?.[idx]
          return typeof w === "number" && Number.isFinite(w) && w > 0
            ? Number(w.toFixed(2))
            : defRibbonW
        })
      : undefined
  const avgRibbonWidthScale =
    committedWidths && committedWidths.length > 0
      ? Number(
          Math.max(
            0.1,
            committedWidths.reduce((acc, w) => acc + w, 0) / (committedWidths.length * defRibbonW),
          ).toFixed(3),
        )
      : undefined
  const ribbonExtraProps = committedWidths
    ? {
        widths: committedWidths,
        ...(avgRibbonWidthScale !== undefined
          ? { widthRatio: avgRibbonWidthScale, "width-scale": avgRibbonWidthScale }
          : {}),
      }
    : {}
  const segmentPairs =
    state.waterKind === "parametricLine" && state.parametricLineKind === "segments"
      ? (() => {
          const pairs: Array<{ start: TwinVector3; end: TwinVector3 }> = []
          for (let i = 0; i + 1 < committedPoints.length; i += 2) {
            pairs.push({ start: committedPoints[i]!, end: committedPoints[i + 1]! })
          }
          return pairs
        })()
      : undefined
  const polygonExtraProps =
    state.waterKind === "polygonPlane"
      ? {
          polygonPoints: committedPoints,
          "polygon-points": formatPolygonPointsText(committedPoints),
          centerMode: state.centerMode,
        }
      : state.waterKind === "curvedPatch"
        ? {
            polygonPoints: committedPoints,
            "polygon-points": formatPolygonPointsText(committedPoints),
            centerMode: state.centerMode,
            ...ribbonExtraProps,
          }
        : state.waterKind === "parametricLine"
          ? {
              centerMode: state.centerMode,
              ...(segmentPairs ? { segments: segmentPairs } : {}),
            }
          : { centerMode: state.centerMode, ...ribbonExtraProps }
  const nextNodes = (scene.nodes ?? []).map((n) =>
    n.id === state.nodeId
      ? {
          ...n,
          position: nextPos,
          props: {
            ...n.props,
            points: committedPoints,
            offset: [...state.offset],
            surfaceAuthoringHidden: false,
            ...polygonExtraProps,
          },
        }
      : n,
  )
  const nextCuboids = (scene.cuboids ?? []).map((c) => {
    const rec = c as TwinLegacyCuboid & { nodeExt?: Record<string, unknown> }
    return c.id === state.layerId
      ? {
          ...c,
          center: nextPos,
          ...(rec.nodeExt
            ? {
                nodeExt: {
                  ...rec.nodeExt,
                  points: committedPoints,
                  offset: [...state.offset],
                  surfaceAuthoringHidden: false,
                  ...polygonExtraProps,
                },
              }
            : {}),
        }
      : c
  })
  return {
    ok: true,
    nextScene: {
      ...scene,
      nodes: nextNodes,
      cuboids: nextCuboids,
    },
  }
}

/** Sync child `出水点` (`water-producer`) nodes whenever parent `浅水模拟.props.outflowPoints` changes. */
export function syncShallowWaterProducersFromOutflow<T extends SurfaceDocumentLike>(
  scene: T,
  shallowNodeId: string,
  outflowPointsRaw: unknown,
  makeId: () => string = () => Math.random().toString(36).slice(2, 10),
): T {
  const nodes = scene.nodes ?? []
  const parent = nodes.find((n) => n.id === shallowNodeId)
  if (!parent) return scene
  const outflow = normalizeOutflowList(outflowPointsRaw)
  const existingProducers = nodes.filter(
    (n) => n.parentId === shallowNodeId && n.props?.kitPieceType === "water-producer",
  )
  const reusedOrNew: TwinSceneNode[] = outflow.map((pt, idx) => {
    const existing = existingProducers[idx]
    const id = existing?.id ?? `outflow-${makeId()}`
    const name = existing?.name ?? (idx === 0 ? "出水点" : `出水点 ${idx + 1}`)
    return {
      ...(existing ?? {
        kind: "transformGroup" as const,
        visible: true,
        selectable: true,
        rotationDeg: [0, 0, 0] as TwinVector3,
        scale: [1, 1, 1] as TwinVector3,
      }),
      id,
      name,
      parentId: shallowNodeId,
      position: [...pt.position] as TwinVector3,
      props: {
        ...existing?.props,
        kitPieceType: "water-producer",
        "water-produce-range-size": [pt.radius, pt.radius],
        "water-producer-ignore-y": Boolean(pt.ignoreY ?? existing?.props?.["water-producer-ignore-y"] ?? false),
        "water-producer-rise-height": Number(
          pt.riseHeight ?? existing?.props?.["water-producer-rise-height"] ?? 0.01,
        ),
        "flow-rate": pt.flowRate,
      },
    }
  })
  const oldProducerIds = new Set(existingProducers.map((p) => p.id))
  const nonProducerNodes = nodes.filter((n) => !oldProducerIds.has(n.id))
  const emitterRiseHeights = outflow.map((pt, idx) => {
    const existing = existingProducers[idx]
    const ignoreY = Boolean(pt.ignoreY ?? existing?.props?.["water-producer-ignore-y"] ?? false)
    const rise = Number(pt.riseHeight ?? existing?.props?.["water-producer-rise-height"] ?? 0.01)
    return ignoreY ? Math.max(0, Number.isFinite(rise) ? rise : 0.01) : -1
  })
  const newChildIds = reusedOrNew.map((n) => n.id)
  const nextNodes = nonProducerNodes.map((n) => {
    if (n.id !== shallowNodeId) return n
    const keptChildren = (n.children ?? []).filter((cid) => !oldProducerIds.has(cid))
    return {
      ...n,
      children: [...keptChildren, ...newChildIds],
      props: { ...n.props, outflowPoints: outflow, emitterRiseHeights },
    }
  })
  return {
    ...scene,
    nodes: [...nextNodes, ...reusedOrNew],
  }
}

/** Append one `出水点` to a `浅水模拟` (or its child `出水点`) and sync both node & cuboid `outflowPoints`. */
export function appendShallowWaterProducer<T extends SurfaceDocumentLike>(
  scene: T,
  targetId: string,
  makeId: () => string = () => Math.random().toString(36).slice(2, 10),
): { nextScene: T; createdProducerId: string | null } {
  const nodes = scene.nodes ?? []
  let shallowNode = nodes.find(
    (n) =>
      n.kind === "shallowWater" &&
      (n.id === targetId || n.props?.sourceLayerId === targetId),
  )
  if (!shallowNode) {
    const selected = nodes.find((n) => n.id === targetId)
    if (selected?.props?.kitPieceType === "water-producer" && selected.parentId) {
      shallowNode = nodes.find((n) => n.id === selected.parentId && n.kind === "shallowWater")
    }
  }
  if (!shallowNode) return { nextScene: scene, createdProducerId: null }

  const existing = normalizeOutflowList(shallowNode.props?.outflowPoints)
  const offsetX = (existing.length % 4) * 6 - 3
  const nextPt: ShallowOutflowPoint = {
    position: [offsetX, 1, 0],
    radius: 10,
    flowRate: 5,
  }
  const nextOutflow = [...existing, nextPt]
  const syncedScene = syncShallowWaterProducersFromOutflow(scene, shallowNode.id, nextOutflow, makeId)
  const updatedParent = (syncedScene.nodes ?? []).find((n) => n.id === shallowNode.id)
  const nextRiseHeights = updatedParent?.props?.emitterRiseHeights
  const sourceLayerId =
    typeof shallowNode.props?.sourceLayerId === "string" ? shallowNode.props.sourceLayerId : undefined
  const nextCuboids = sourceLayerId
    ? (syncedScene.cuboids ?? []).map((c) => {
        const rec = c as TwinLegacyCuboid & { nodeExt?: Record<string, unknown> }
        return c.id === sourceLayerId && rec.nodeExt
          ? {
              ...c,
              nodeExt: {
                ...rec.nodeExt,
                outflowPoints: nextOutflow,
                ...(Array.isArray(nextRiseHeights) ? { emitterRiseHeights: nextRiseHeights } : {}),
              },
            }
          : c
      })
    : syncedScene.cuboids
  const createdProducerId =
    updatedParent?.children && updatedParent.children.length > 0
      ? updatedParent.children[updatedParent.children.length - 1]!
      : null
  return {
    nextScene: { ...syncedScene, cuboids: nextCuboids },
    createdProducerId,
  }
}

/** Recompute a `浅水模拟` node's `outflowPoints` from all currently visible child `出水点` nodes. */
export function resyncShallowWaterOutflowPoints<T extends SurfaceDocumentLike>(
  scene: T,
  shallowNodeId: string,
): T {
  const nodes = scene.nodes ?? []
  const parent = nodes.find((n) => n.id === shallowNodeId && n.kind === "shallowWater")
  if (!parent) return scene
  const siblingProducers = nodes.filter(
    (n) =>
      n.parentId === parent.id &&
      n.props?.kitPieceType === "water-producer" &&
      n.visible !== false &&
      n.props?.enable !== false,
  )
  const nextOutflow: ShallowOutflowPoint[] = siblingProducers.map((p) => {
    const rawSize = p.props?.["water-produce-range-size"]
    const radius = Array.isArray(rawSize) ? Math.max(0.1, Number(rawSize[0]) || 10) : 10
    const flowRate = Number(p.props?.["flow-rate"] ?? 5)
    const ignoreY = Boolean(p.props?.["water-producer-ignore-y"])
    const rawRise = Number(p.props?.["water-producer-rise-height"] ?? 0.01)
    const riseHeight = Number.isFinite(rawRise) ? Math.max(0, rawRise) : 0.01
    return {
      position: [...(p.position ?? [0, 0, 0])] as TwinVector3,
      radius,
      flowRate: Number.isFinite(flowRate) ? flowRate : 5,
      ...(ignoreY ? { ignoreY: true, riseHeight } : {}),
    }
  })
  const emitterRiseHeights = nextOutflow.map((pt) =>
    pt.ignoreY ? Math.max(0, Number(pt.riseHeight ?? 0.01) || 0) : -1,
  )
  const sourceLayerId =
    typeof parent.props?.sourceLayerId === "string" ? parent.props.sourceLayerId : undefined
  return {
    ...scene,
    nodes: nodes.map((n) =>
      n.id === parent.id
        ? { ...n, props: { ...n.props, outflowPoints: nextOutflow, emitterRiseHeights } }
        : n,
    ),
    cuboids: sourceLayerId
      ? (scene.cuboids ?? []).map((c) => {
          const rec = c as TwinLegacyCuboid & { nodeExt?: Record<string, unknown> }
          return c.id === sourceLayerId && rec.nodeExt
            ? { ...c, nodeExt: { ...rec.nodeExt, outflowPoints: nextOutflow, emitterRiseHeights } }
            : c
        })
      : scene.cuboids,
  }
}

/** Sync edits on a `water-producer` (`出水点`) node back to its parent `浅水模拟.props.outflowPoints`. */
export function syncShallowWaterFromProducerNode<T extends SurfaceDocumentLike>(
  scene: T,
  producerNodeId: string,
): T {
  const nodes = scene.nodes ?? []
  const producer = nodes.find((n) => n.id === producerNodeId)
  if (!producer || !producer.parentId) return scene
  return resyncShallowWaterOutflowPoints(scene, producer.parentId)
}

export const MAX_TERRAIN_MATERIAL_LAYERS = 32

/** Append a new `terrain-material-layer` under `地形材质` / `非水体材质` (or its parent `地形`/`材质笔刷`). */
export function appendTerrainMaterialLayer<T extends SurfaceDocumentLike>(
  scene: T,
  targetId: string,
  opts: {
    name?: string
    albedoTexture?: string
    bumpTexture?: string
    makeId?: () => string
  } = {},
):
  | { ok: true; nextScene: T; createdLayerId: string; containerId: string }
  | { ok: false; error: string } {
  const nodes = scene.nodes ?? []
  const target = nodes.find((n) => n.id === targetId)
  if (!target) {
    return { ok: false, error: "未找到目标材质容器" }
  }
  const container =
    target.props?.kitPieceType === "pbr-material-proxy"
      ? target
      : target.props?.kitPieceType === "terrain-material-layer" && target.parentId
        ? nodes.find(
            (n) => n.id === target.parentId && n.props?.kitPieceType === "pbr-material-proxy",
          )
        : nodes.find(
            (n) => n.parentId === target.id && n.props?.kitPieceType === "pbr-material-proxy",
          )
  if (!container) {
    return { ok: false, error: "当前节点不支持添加地形材质层" }
  }
  const existingLayers = nodes.filter(
    (n) => n.parentId === container.id && n.props?.kitPieceType === "terrain-material-layer",
  )
  if (existingLayers.length >= MAX_TERRAIN_MATERIAL_LAYERS) {
    return { ok: false, error: "已达到最大材质数量限制" }
  }
  const makeId = opts.makeId ?? (() => Math.random().toString(36).slice(2, 10))
  const layerId = `tml-${makeId()}`
  const layerName = uniqueSurfaceName(
    existingLayers.map((l) => l.name),
    opts.name?.trim() || "材质层",
  )
  const newLayer = makeTerrainLayerNode({
    id: layerId,
    name: layerName,
    parentId: container.id,
    albedoTexture: opts.albedoTexture ?? "builtin://terrain-grass",
    bumpTexture: opts.bumpTexture ?? "",
  })
  const nextNodes = [
    ...nodes.map((n) =>
      n.id === container.id
        ? { ...n, children: [...(n.children ?? []), layerId] }
        : n,
    ),
    newLayer,
  ]
  return {
    ok: true,
    nextScene: { ...scene, nodes: nextNodes },
    createdLayerId: layerId,
    containerId: container.id,
  }
}

export const DEFAULT_TERRAIN_BRUSH_SIZE = 100
export const DEFAULT_TERRAIN_BRUSH_STRENGTH = 1.0
export const DEFAULT_TERRAIN_BRUSH_SOFTNESS = 0.1

const EPHEMERAL_BRUSH_UI_PROP_KEYS = new Set([
  "brushActive",
  "brushType",
  "brushShape",
  "brushSize",
  "brushStrength",
  "brushSoftness",
  "sculptMode",
  "sculptDirection",
  "eraseMode",
  "materialToolMode",
  "paintActive",
  "vegetationToolMode",
])

/**
 * Returns `true` when `patch` mutates only ephemeral editor brush UI parameters
 * (tool mode, active toggle, size/strength/softness/shape) without altering 3D geometry
 * or scene content, so Undo/Redo history stays clean and focused on real sculpt edits.
 */
export function isEphemeralBrushToolPatch(patch: Record<string, unknown>): boolean {
  const keys = Object.keys(patch)
  if (keys.length === 0) return false
  return keys.every((k) => EPHEMERAL_BRUSH_UI_PROP_KEYS.has(k))
}

/**
 * Normalizes discrete mouse wheel notches (`|delta| >= 80`) and high-frequency macOS
 * trackpad `Shift + scroll` streams into smooth, bounded brush-size steps.
 */
export function consumeBrushWheelDelta(
  accum: number,
  deltaX: number,
  deltaY: number,
  threshold = 40,
): { steps: number; nextAccum: number } {
  const rawDelta = Math.abs(deltaY) >= Math.abs(deltaX) ? deltaY : deltaX
  if (!Number.isFinite(rawDelta) || Math.abs(rawDelta) < 0.01) {
    return { steps: 0, nextAccum: accum }
  }
  const safeThreshold = Math.max(8, threshold)
  if (Math.abs(rawDelta) >= 80) {
    return { steps: rawDelta < 0 ? 1 : -1, nextAccum: 0 }
  }
  const base = accum * rawDelta < 0 ? 0 : accum
  const sum = base + rawDelta
  if (Math.abs(sum) < safeThreshold) {
    return { steps: 0, nextAccum: sum }
  }
  const dir = sum < 0 ? 1 : -1
  const remainder = sum - Math.sign(sum) * safeThreshold
  const clampedRem = Math.max(-safeThreshold * 0.9, Math.min(safeThreshold * 0.9, remainder))
  return { steps: dir, nextAccum: clampedRem }
}

export type TerrainSculptMode = "raise" | "lower" | "smooth" | "flatten" | "hole"

export type TerrainEffectiveSculptAction =
  | "raise"
  | "lower"
  | "smooth"
  | "flatten"
  | "flattenZero"
  | "holeCarve"
  | "holeRestore"

export function resolveTerrainSculptMode(
  props?: Record<string, unknown> | null,
): TerrainSculptMode {
  const raw = props?.sculptMode ?? props?.sculptDirection
  if (raw === "lower" || raw === "smooth" || raw === "flatten" || raw === "hole") {
    return raw
  }
  return "raise"
}

export function resolveEffectiveTerrainSculptAction(
  mode: TerrainSculptMode,
  modifiers?: { ctrlKey?: boolean; shiftKey?: boolean },
): TerrainEffectiveSculptAction {
  if (modifiers?.shiftKey) {
    return "smooth"
  }
  const ctrl = Boolean(modifiers?.ctrlKey)
  switch (mode) {
    case "raise":
      return ctrl ? "lower" : "raise"
    case "lower":
      return ctrl ? "raise" : "lower"
    case "smooth":
      return "smooth"
    case "flatten":
      return ctrl ? "flattenZero" : "flatten"
    case "hole":
      return ctrl ? "holeRestore" : "holeCarve"
  }
}

export function stepTerrainBrushSize(
  current: number,
  direction: 1 | -1,
  min = 0.5,
  max = 1000,
): number {
  const base = Number.isFinite(current) && current > 0 ? current : 100
  const probe = direction < 0 ? Math.max(min, base - 0.01) : base
  const step =
    probe < 10
      ? 1
      : probe < 30
        ? 2
        : probe < 80
          ? 5
          : probe < 200
            ? 10
            : probe < 500
              ? 25
              : 50
  const raw = base + direction * step
  const clamped = Math.min(max, Math.max(min, raw))
  return Math.round(clamped * 10) / 10
}

export function stepTerrainBrushStrength(
  current: number,
  direction: 1 | -1,
  min = 0.1,
  max = 20,
): number {
  const base = Number.isFinite(current) && current >= 0 ? current : 1.0
  const probe = direction < 0 ? Math.max(min, base - 0.001) : base
  const step = probe < 1 ? 0.1 : probe < 4 ? 0.2 : probe < 10 ? 0.5 : 1.0
  const raw = base + direction * step
  const clamped = Math.min(max, Math.max(min, raw))
  return Math.round(clamped * 100) / 100
}

/** Arc-length resampling along a brush drag polyline so long strokes stay seamless and bounded. */
export function resampleTerrainBrushStroke(
  points: readonly TwinVector3[],
  spacing: number,
  maxStamps = 24,
): TwinVector3[] {
  if (points.length <= 1) return points.length === 1 ? [points[0]!] : []
  const safeMax = Math.max(2, Math.trunc(maxStamps))
  let totalLen = 0
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!
    const b = points[i]!
    totalLen += Math.hypot(b[0] - a[0], b[2] - a[2])
  }
  const baseStep = Math.max(0.5, Number.isFinite(spacing) ? spacing : 4)
  if (totalLen < 1e-3) {
    return [points[0]!]
  }
  const effectiveStep = Math.max(baseStep, totalLen / (safeMax - 1))
  const out: TwinVector3[] = [points[0]!]
  let nextEmitDist = effectiveStep
  let traversed = 0
  for (let i = 1; i < points.length && out.length < safeMax; i += 1) {
    const a = points[i - 1]!
    const b = points[i]!
    const segLen = Math.hypot(b[0] - a[0], b[2] - a[2])
    if (segLen < 1e-4) continue
    while (traversed + segLen >= nextEmitDist && out.length < safeMax) {
      const t = Math.max(0, Math.min(1, (nextEmitDist - traversed) / segLen))
      out.push([
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
      ])
      nextEmitDist += effectiveStep
    }
    traversed += segLen
  }
  const tail = points[points.length - 1]!
  const lastOut = out[out.length - 1]!
  if (
    out.length < safeMax &&
    Math.hypot(tail[0] - lastOut[0], tail[2] - lastOut[2]) >= effectiveStep * 0.45
  ) {
    out.push(tail)
  }
  return out
}

export function buildTerrainMountainPresetPatch(
  props?: Record<string, unknown> | null,
): Record<string, unknown> {
  const alreadyAlpine = props?.terrainMode === "alpine"
  const prevSeed = Number(props?.terrainSeed ?? 0)
  const nextSeed =
    alreadyAlpine && Number.isFinite(prevSeed) ? (Math.max(0, Math.trunc(prevSeed)) + 1) % 64 : 0
  const curMaxH = Number(props?.heightmapMaxHeight ?? 100)
  const heightmapMaxHeight = Number.isFinite(curMaxH) && curMaxH > 0 ? curMaxH : 100
  return {
    terrainMode: "alpine",
    terrainSeed: nextSeed,
    heightmapUrl: "",
    "terrain-json-path": "",
    sculptStamps: [],
    flattenZones: [],
    heightmapMaxHeight,
  }
}

export function buildTerrainResetFlatPatch(): Record<string, unknown> {
  return {
    terrainMode: "flat",
    terrainSeed: 0,
    heightmapUrl: "",
    "terrain-json-path": "",
    sculptStamps: [],
    layerPaintStamps: [],
    flattenZones: [],
  }
}

export function resolveTerrainBrushShortcutPatch(params: {
  code: string
  shiftKey: boolean
  props?: Record<string, unknown> | null
  isTerrain: boolean
  isTerrainLayer: boolean
  isMaterialBrush?: boolean
}): { patch: Record<string, unknown>; label: string } | null {
  const { code, shiftKey, props, isTerrain, isTerrainLayer, isMaterialBrush = false } = params
  if (!isTerrain && !isTerrainLayer && !isMaterialBrush) return null

  if (code === "BracketLeft" || code === "BracketRight") {
    const dir: 1 | -1 = code === "BracketRight" ? 1 : -1
    if (shiftKey) {
      if (isMaterialBrush) {
        const cur = Number(props?.brushStrength ?? props?.strength ?? 1)
        const next = stepTerrainBrushStrength(cur, dir, 0.05, 1)
        return {
          patch: { brushStrength: next, strength: next },
          label: "调整材质笔刷强度",
        }
      }
      const cur = Number(props?.brushStrength ?? 1.0)
      const next = stepTerrainBrushStrength(cur, dir, 0.1, 20)
      return {
        patch: { brushStrength: next },
        label: "调整地形笔刷强度",
      }
    }
    if (isMaterialBrush) {
      const cur = Number(props?.brushRadius ?? props?.["brush-radius"] ?? 2)
      const next = stepTerrainBrushSize(cur, dir, 0.5, 100)
      return {
        patch: { brushRadius: next, "brush-radius": next },
        label: "调整材质笔刷大小",
      }
    }
    const cur = Number(props?.brushSize ?? 100)
    const next = stepTerrainBrushSize(cur, dir, 0.5, 1000)
    return {
      patch: { brushSize: next },
      label: "调整地形笔刷大小",
    }
  }

  if (shiftKey) return null

  if (code === "KeyB" && (isTerrain || isTerrainLayer)) {
    const nextActive = !props?.brushActive
    return {
      patch: {
        brushType: isTerrainLayer ? "materialPaint" : "sculpt",
        brushActive: nextActive,
      },
      label: nextActive ? "启用地形笔刷" : "暂停地形笔刷",
    }
  }

  if (!isTerrain) return null

  const modeByCode: Record<string, { mode: TerrainSculptMode; label: string }> = {
    Digit1: { mode: "raise", label: "切换到地形雕塑(隆起)" },
    Digit2: { mode: "lower", label: "切换到下凹雕刻" },
    Digit3: { mode: "smooth", label: "切换到地形平滑" },
    Digit4: { mode: "flatten", label: "切换到地形压平" },
    Digit5: { mode: "hole", label: "切换到地形挖洞" },
  }
  const matched = modeByCode[code]
  if (!matched) return null
  return {
    patch: {
      brushType: "sculpt",
      brushActive: true,
      sculptDirection: matched.mode,
      sculptMode: matched.mode,
    },
    label: matched.label,
  }
}
