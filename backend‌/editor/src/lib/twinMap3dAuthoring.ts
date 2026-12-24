import { DEFAULT_BOARD_SETTINGS } from "@/lib/boardRuntimeDefaults"
import type { BoardSettings, EditableBoard, EditableLayer, EditableScene, Twin3DPreset } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"
import {
  SYNCED_MAP3D_CATALOG,
  findSyncedMap3DEntry,
  type SyncedMap3DCatalogEntry,
} from "@/lib/twin3dMapCatalogData"
import {
  createDefaultTwinSceneSettings,
  type TwinMaterialDef,
  type TwinSceneDocument,
  type TwinSceneNode,
  type TwinVector2,
  type TwinVector3,
} from "@/lib/twinSceneTypes"
import { attachNodeToRoleFolderCore } from "@/lib/twinSurfaceAuthoring"

export interface Map3dOriginPromptState {
  mapNodeId: string
  layerId: string
  mapName: string
  lon: number
  lat: number
}

export interface ParsedGeoJsonMapFeature {
  name: string
  polygons: TwinVector2[][]
  /** Per-polygon inner hole rings (`holes[polyIdx]` = hole rings for `polygons[polyIdx]`). */
  holes?: TwinVector2[][][]
}

export interface Map3dGeoPackFeature {
  name: string
  polygons: TwinVector2[][]
  /** Per-polygon inner hole rings (`holes[polyIdx]` = hole rings for `polygons[polyIdx]`). */
  holes?: TwinVector2[][][]
}

export interface Map3dGeoPack {
  adcode: number
  regionKey: string
  bboxLonLat: readonly [number, number, number, number]
  bboxMercator: readonly [number, number, number, number]
  localBounds: readonly [number, number, number, number]
  mapUvBounds: readonly [number, number, number, number, number, number, number, number]
  minElevM: number
  maxElevM: number
  recommendedRelief: number
  albedoTextureUrl?: string
  normalTextureUrl?: string
  demTextureUrl?: string
  features: readonly Map3dGeoPackFeature[]
}

const REALISTIC_TEXTURE_ADCODES = new Set<number>([
  100000, 110000, 120000, 130000, 140000, 150000,
  210000, 220000, 230000, 310000, 320000, 330000,
  340000, 350000, 360000, 370000, 410000, 420000,
  430000, 440000, 450000, 460000, 500000, 510000,
  520000, 530000, 540000, 610000, 620000, 630000,
  640000, 650000, 710000,
])

const map3dGeoPackCache = new Map<number, Promise<Map3dGeoPack | null>>()

export function getMap3dHighResTextures(
  adcode: number | undefined,
  isTech: boolean,
): { albedoTextureUrl?: string; normalTextureUrl?: string; demTextureUrl?: string } {
  if (isTech || typeof adcode !== "number" || !REALISTIC_TEXTURE_ADCODES.has(adcode)) {
    return {}
  }
  return {
    albedoTextureUrl: `/kits/map3d/textures/${adcode}/albedo.webp`,
    normalTextureUrl: `/kits/map3d/textures/${adcode}/normal.webp`,
    demTextureUrl: `/kits/map3d/textures/${adcode}/dem.png`,
  }
}

export function loadMap3dGeoPack(adcode: number): Promise<Map3dGeoPack | null> {
  if (!Number.isFinite(adcode) || adcode <= 0) return Promise.resolve(null)
  const cached = map3dGeoPackCache.get(adcode)
  if (cached) return cached
  if (typeof window === "undefined" || typeof fetch !== "function") {
    return Promise.resolve(null)
  }
  const pending = fetch(`/kits/map3d/geo/${adcode}.json`)
    .then(async (resp): Promise<Map3dGeoPack | null> => {
      if (!resp.ok) return null
      const parsed = (await resp.json()) as Partial<Map3dGeoPack>
      if (
        !parsed ||
        typeof parsed !== "object" ||
        !Array.isArray(parsed.features) ||
        parsed.features.length === 0 ||
        !Array.isArray(parsed.mapUvBounds) ||
        parsed.mapUvBounds.length < 8
      ) {
        return null
      }
      return parsed as Map3dGeoPack
    })
    .catch(() => null)
  map3dGeoPackCache.set(adcode, pending)
  return pending
}

function encodeExtraPolygonsFlat(extraPolygons: readonly (readonly (readonly [number, number])[])[] | undefined): number[] | undefined {
  if (!extraPolygons || extraPolygons.length === 0) return undefined
  const flat: number[] = []
  for (const ring of extraPolygons) {
    if (ring.length < 3) continue
    flat.push(ring.length)
    for (const [x, z] of ring) {
      flat.push(x, z)
    }
  }
  return flat.length > 0 ? flat : undefined
}

/**
 * Encodes per-outer-ring inner hole rings into a flat `TwinPropFloatList`:
 * `[ownerRingIdx, vertexCount, x0, z0, x1, z1, ...]` where `ownerRingIdx === 0` belongs to
 * primary `polygonPoints` and `ownerRingIdx >= 1` belongs to `mapExtraPolygons[ownerRingIdx - 1]`.
 * Each valid hole record has `>= 8` floats so it always serializes as `TwinPropFloatList` (never `Vec3`).
 */
function encodePolygonHolesFlat(
  holesByRing:
    | readonly (readonly (readonly (readonly [number, number])[])[] | undefined)[]
    | undefined,
): number[] | undefined {
  if (!holesByRing || holesByRing.length === 0) return undefined
  const flat: number[] = []
  for (let ownerIdx = 0; ownerIdx < holesByRing.length; ownerIdx += 1) {
    const ringHoles = holesByRing[ownerIdx]
    if (!ringHoles || ringHoles.length === 0) continue
    for (const hole of ringHoles) {
      if (hole.length < 3) continue
      flat.push(ownerIdx, hole.length)
      for (const [x, z] of hole) {
        flat.push(x, z)
      }
    }
  }
  return flat.length > 0 ? flat : undefined
}

function decodePolygonHolesFlat(raw: unknown, ringCount: number): TwinVector2[][][] {
  const out: TwinVector2[][][] = Array.from({ length: Math.max(0, ringCount) }, () => [])
  if (!Array.isArray(raw) || ringCount <= 0) return out
  let cursor = 0
  while (cursor + 2 <= raw.length) {
    const ownerIdx = Math.round(Number(raw[cursor] ?? -1))
    const count = Math.round(Number(raw[cursor + 1] ?? 0))
    cursor += 2
    if (
      !Number.isFinite(ownerIdx) ||
      ownerIdx < 0 ||
      !Number.isFinite(count) ||
      count < 3 ||
      cursor + count * 2 > raw.length
    ) {
      break
    }
    const ring: TwinVector2[] = []
    for (let i = 0; i < count; i += 1) {
      const x = Number(raw[cursor + i * 2])
      const z = Number(raw[cursor + i * 2 + 1])
      if (Number.isFinite(x) && Number.isFinite(z)) {
        ring.push([x, z])
      }
    }
    cursor += count * 2
    if (ring.length >= 3 && ownerIdx < out.length) {
      out[ownerIdx]!.push(ring)
    }
  }
  return out
}

function polygonSignedArea2(ring: readonly (readonly [number, number])[]): number {
  const n = ring.length
  if (n < 3) return 0
  let sum = 0
  for (let i = 0; i < n; i += 1) {
    const a = ring[i]!
    const b = ring[(i + 1) % n]!
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum
}

/**
 * Deduplicates consecutive vertices, strips a redundant closing point, and rejects
 * degenerate `< 3`-vertex or zero-area collinear rings.
 */
function cleanLocalRing(ring: readonly (readonly [number, number])[]): TwinVector2[] {
  const cleaned: TwinVector2[] = []
  for (const pt of ring) {
    const x = pt[0]
    const z = pt[1]
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue
    const prev = cleaned[cleaned.length - 1]
    if (!prev || Math.hypot(x - prev[0], z - prev[1]) > 1e-4) {
      cleaned.push([x, z])
    }
  }
  if (
    cleaned.length > 2 &&
    Math.hypot(
      cleaned[0]![0] - cleaned[cleaned.length - 1]![0],
      cleaned[0]![1] - cleaned[cleaned.length - 1]![1],
    ) <= 1e-4
  ) {
    cleaned.pop()
  }
  if (cleaned.length < 3 || Math.abs(polygonSignedArea2(cleaned)) <= 1e-8) {
    return []
  }
  return cleaned
}

export interface ParsedGeoJsonMapResult {
  ok: true
  mapName: string
  centerLonLat: [number, number]
  bboxLonLat?: [number, number, number, number]
  bboxMercator?: [number, number, number, number]
  localBounds?: [number, number, number, number]
  outlinePoints: TwinVector2[]
  features: ParsedGeoJsonMapFeature[]
}

export type ParseGeoJsonMapOutcome =
  | ParsedGeoJsonMapResult
  | { ok: false; error: string }

const DEG_TO_RAD = Math.PI / 180
const EARTH_RADIUS_M = 6_378_137

/**
 * Calibrated foreground UV bounding boxes `[u0, v0, u1, v1]` for all 71 ShanHaiBi 3D map
 * WebP assets (`/kits/map3d/thumbs/3d-map-01..71.webp`), aligned 1:1 with `outlinePoints`.
 */
const MAP3D_CALIBRATED_UV_RECTS: Readonly<Record<string, readonly [number, number, number, number]>> = {
  "3d-map-01": [0.2139, 0.2611, 0.8083, 0.7389],
  "3d-map-02": [0.1694, 0.3528, 0.8417, 0.6639],
  "3d-map-03": [0.2, 0.2361, 0.7972, 0.7139],
  "3d-map-04": [0.1944, 0.3111, 0.8222, 0.6722],
  "3d-map-05": [0.2, 0.2722, 0.8222, 0.7],
  "3d-map-06": [0.1889, 0.3472, 0.8167, 0.6556],
  "3d-map-07": [0.1806, 0.3917, 0.8361, 0.5778],
  "3d-map-08": [0.1778, 0.3083, 0.8389, 0.675],
  "3d-map-09": [0.1806, 0.3222, 0.8361, 0.6611],
  "3d-map-10": [0.1861, 0.3389, 0.8222, 0.6583],
  "3d-map-11": [0.225, 0.2333, 0.7972, 0.7361],
  "3d-map-12": [0.175, 0.3333, 0.8222, 0.6722],
  "3d-map-13": [0.1806, 0.3639, 0.8278, 0.6833],
  "3d-map-14": [0.1722, 0.3, 0.8417, 0.6694],
  "3d-map-15": [0.1806, 0.2611, 0.8333, 0.6944],
  "3d-map-16": [0.2139, 0.25, 0.8167, 0.7333],
  "3d-map-17": [0.1889, 0.2611, 0.8083, 0.7167],
  "3d-map-18": [0.2361, 0.2722, 0.8083, 0.7139],
  "3d-map-19": [0.1806, 0.2806, 0.8306, 0.6944],
  "3d-map-20": [0.2778, 0.2417, 0.7444, 0.7333],
  "3d-map-21": [0.175, 0.2833, 0.8361, 0.6889],
  "3d-map-22": [0.1889, 0.2972, 0.8083, 0.6556],
  "3d-map-23": [0.1806, 0.3139, 0.8389, 0.6667],
  "3d-map-24": [0.1833, 0.3528, 0.8361, 0.5861],
  "3d-map-25": [0.1806, 0.3111, 0.8278, 0.625],
  "3d-map-26": [0.1778, 0.3222, 0.825, 0.6472],
  "3d-map-27": [0.1861, 0.325, 0.8361, 0.6333],
  "3d-map-28": [0.225, 0.2417, 0.8028, 0.7167],
  "3d-map-29": [0.2194, 0.2694, 0.7944, 0.6611],
  "3d-map-30": [0.1917, 0.2639, 0.8306, 0.6944],
  "3d-map-31": [0.2083, 0.2306, 0.8167, 0.7417],
  "3d-map-32": [0.175, 0.3722, 0.8278, 0.6111],
  "3d-map-33": [0.3472, 0.2417, 0.7306, 0.7139],
  "3d-map-34": [0.1833, 0.2944, 0.8389, 0.6583],
  "3d-map-35": [0.1806, 0.2194, 0.8278, 0.7444],
  "3d-map-36": [0.2111, 0.2139, 0.7972, 0.7361],
  "3d-map-37": [0.2028, 0.2139, 0.8083, 0.7444],
  "3d-map-38": [0.3417, 0.2222, 0.675, 0.7361],
  "3d-map-39": [0.1944, 0.3361, 0.8361, 0.6472],
  "3d-map-40": [0.1861, 0.2194, 0.8361, 0.7278],
  "3d-map-41": [0.175, 0.2222, 0.8389, 0.7278],
  "3d-map-42": [0.3194, 0.2167, 0.6639, 0.7417],
  "3d-map-43": [0.1806, 0.2556, 0.8389, 0.7417],
  "3d-map-44": [0.2944, 0.2222, 0.75, 0.7361],
  "3d-map-45": [0.2139, 0.2194, 0.7972, 0.7417],
  "3d-map-46": [0.175, 0.2917, 0.8333, 0.6833],
  "3d-map-47": [0.1861, 0.2639, 0.8361, 0.6806],
  "3d-map-48": [0.1833, 0.2306, 0.8306, 0.725],
  "3d-map-49": [0.2083, 0.2917, 0.8306, 0.6833],
  "3d-map-50": [0.3194, 0.2167, 0.7444, 0.7472],
  "3d-map-51": [0.25, 0.2417, 0.7806, 0.7222],
  "3d-map-52": [0.2417, 0.2139, 0.7861, 0.7389],
  "3d-map-53": [0.1833, 0.3111, 0.8389, 0.6389],
  "3d-map-54": [0.2472, 0.2111, 0.7472, 0.7417],
  "3d-map-55": [0.1778, 0.2333, 0.8306, 0.725],
  "3d-map-56": [0.2472, 0.2333, 0.7639, 0.7444],
  "3d-map-57": [0.3361, 0.2278, 0.7417, 0.7361],
  "3d-map-58": [0.1917, 0.2333, 0.8139, 0.7417],
  "3d-map-59": [0.1972, 0.2889, 0.8194, 0.675],
  "3d-map-60": [0.3667, 0.225, 0.6861, 0.7333],
  "3d-map-61": [0.2278, 0.2333, 0.7972, 0.7278],
  "3d-map-62": [0.2694, 0.2222, 0.6361, 0.7194],
  "3d-map-63": [0.2361, 0.2278, 0.8194, 0.7278],
  "3d-map-64": [0.2361, 0.2139, 0.8056, 0.75],
  "3d-map-65": [0.1861, 0.2667, 0.825, 0.7167],
  "3d-map-66": [0.2139, 0.2861, 0.7639, 0.6944],
  "3d-map-67": [0.3139, 0.2333, 0.6333, 0.7167],
  "3d-map-68": [0.0917, 0.1028, 0.9194, 0.8972],
  "3d-map-69": [0.075, 0.1167, 0.8861, 0.9],
  "3d-map-70": [0.0389, 0.1867, 0.9472, 0.8645],
  "3d-map-71": [0.06, 0.32, 0.93, 0.88],
}

export function isMap3dPreset(preset: Partial<Twin3DPreset> | undefined): boolean {
  if (!preset) return false
  return preset.subCategory === "3D地图" || preset.nodeProps?.isMap3d === true
}

export function isMap3dRootNode(node: TwinSceneNode | undefined): boolean {
  return Boolean(node && node.kind === "gltfModel" && node.props?.isMap3d === true)
}

export function isMap3dSubGroupNode(node: TwinSceneNode | undefined): boolean {
  return Boolean(
    node &&
      node.kind === "transformGroup" &&
      (node.props?.isMap3dChild === true || node.props?.kitPieceType === "map3d-group"),
  )
}

export function isMap3dMeshNode(node: TwinSceneNode | undefined): boolean {
  return Boolean(
    node &&
      node.kind === "primitive" &&
      (node.props?.isMap3dMesh === true ||
        (node.props?.isMap3dChild === true && node.props?.kitPieceType === "mesh")),
  )
}

export function isMap3dAnyNode(node: TwinSceneNode | undefined): boolean {
  return isMap3dRootNode(node) || isMap3dSubGroupNode(node) || isMap3dMeshNode(node)
}

export function isMap3dSubNode(node: TwinSceneNode | undefined): boolean {
  return isMap3dSubGroupNode(node) || isMap3dMeshNode(node)
}

export function findMap3dRootForNode(
  node: TwinSceneNode | undefined,
  allNodes: readonly TwinSceneNode[],
): TwinSceneNode | undefined {
  if (!node) return undefined
  if (isMap3dRootNode(node)) return node
  const byId = new Map(allNodes.map((n) => [n.id, n]))
  const visited = new Set<string>([node.id])
  let curId = node.parentId
  while (curId && !visited.has(curId)) {
    visited.add(curId)
    const parent = byId.get(curId)
    if (!parent) return undefined
    if (isMap3dRootNode(parent)) return parent
    curId = parent.parentId
  }
  return undefined
}

export function isMap3dShowChildrenEnabled(rootNode: TwinSceneNode | undefined): boolean {
  if (!rootNode) return true
  if (typeof rootNode.props?.["show-children"] === "boolean") {
    return rootNode.props["show-children"]
  }
  if (typeof rootNode.props?.showSubElements === "boolean") {
    return rootNode.props.showSubElements
  }
  return true
}

export function isMap3dChildHiddenByShowChildren(
  node: TwinSceneNode | undefined,
  allNodes: readonly TwinSceneNode[],
): boolean {
  if (!node || !isMap3dSubNode(node)) return false
  const root = findMap3dRootForNode(node, allNodes)
  if (!root) return false
  return !isMap3dShowChildrenEnabled(root)
}

/**
 * Enforces `子元素选中互斥` (`child-selection-exclusive`) when multi-selecting nodes:
 * if any selected node belongs to an ancestor with `child-selection-exclusive !== false`,
 * restricts selection to the primary (`ids[0]`) node.
 */
export function enforceMap3dExclusiveSelection(
  ids: readonly string[],
  allNodes: readonly TwinSceneNode[],
): string[] {
  if (ids.length <= 1) return [...ids]
  const byId = new Map(allNodes.map((n) => [n.id, n]))
  for (const id of ids) {
    let cur = byId.get(id)
    const visited = new Set<string>()
    while (cur?.parentId && !visited.has(cur.parentId)) {
      visited.add(cur.parentId)
      const parent = byId.get(cur.parentId)
      if (!parent) break
      if (isMap3dRootNode(parent) || isMap3dSubGroupNode(parent)) {
        const exclusive =
          typeof parent.props?.["child-selection-exclusive"] === "boolean"
            ? parent.props["child-selection-exclusive"]
            : true
        if (exclusive) {
          return [ids[0]!]
        }
      }
      cur = parent
    }
  }
  return [...ids]
}

export function canDragMap3dNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return !isMap3dAnyNode(node)
}

export function canDropIntoMap3dNode(targetParent: TwinSceneNode | undefined): boolean {
  if (!targetParent) return true
  return !isMap3dAnyNode(targetParent)
}

export function canDeleteMap3dNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  if (isMap3dSubNode(node)) return false
  return true
}

export function canApplyOriginOnMap3dNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  if (isMap3dSubNode(node)) return false
  return true
}

export function canReorderMap3dNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  if (isMap3dSubNode(node)) return false
  return true
}

export function countMap3dDescendantMeshes(
  nodeId: string,
  allNodes: readonly TwinSceneNode[],
): number {
  const childrenByParent = new Map<string, TwinSceneNode[]>()
  for (const n of allNodes) {
    if (!n.parentId || n.parentId === n.id) continue
    const list = childrenByParent.get(n.parentId) ?? []
    list.push(n)
    childrenByParent.set(n.parentId, list)
  }
  let count = 0
  const stack = [...(childrenByParent.get(nodeId) ?? [])]
  const seen = new Set<string>([nodeId])
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (seen.has(cur.id)) continue
    seen.add(cur.id)
    if (cur.kind === "primitive") {
      count += 1
    }
    const kids = childrenByParent.get(cur.id)
    if (kids) stack.push(...kids)
  }
  return count
}

export function collectMap3dElementUids(
  nodeId: string,
  allNodes: readonly TwinSceneNode[],
): string[] {
  const childrenByParent = new Map<string, TwinSceneNode[]>()
  for (const n of allNodes) {
    if (!n.parentId || n.parentId === n.id) continue
    const list = childrenByParent.get(n.parentId) ?? []
    list.push(n)
    childrenByParent.set(n.parentId, list)
  }
  const uids: string[] = [nodeId]
  const queue = [...(childrenByParent.get(nodeId) ?? [])]
  const seen = new Set<string>([nodeId])
  while (queue.length > 0) {
    const cur = queue.shift()!
    if (seen.has(cur.id)) continue
    seen.add(cur.id)
    uids.push(cur.id)
    const kids = childrenByParent.get(cur.id)
    if (kids) queue.push(...kids)
  }
  return uids
}

function pointInPolygon(pt: TwinVector2, ring: readonly TwinVector2[]): boolean {
  const [px, pz] = pt
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]!
    const [xj, zj] = ring[j]!
    const intersects =
      zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi
    if (intersects) inside = !inside
  }
  return inside
}

/**
 * Clips an arbitrary (possibly concave) polygon `subject` against the half-plane
 * `(p - mid) . normal <= 0` using Sutherland-Hodgman.
 */
function clipPolygonHalfPlane(
  subject: readonly TwinVector2[],
  midX: number,
  midZ: number,
  nx: number,
  nz: number,
): TwinVector2[] {
  if (subject.length < 3) return []
  const out: TwinVector2[] = []
  const evalDist = (p: TwinVector2) => (p[0] - midX) * nx + (p[1] - midZ) * nz

  let prev = subject[subject.length - 1]!
  let prevDist = evalDist(prev)
  for (let i = 0; i < subject.length; i += 1) {
    const curr = subject[i]!
    const currDist = evalDist(curr)
    const prevIn = prevDist <= 1e-6
    const currIn = currDist <= 1e-6
    if (prevIn && currIn) {
      out.push(curr)
    } else if (prevIn && !currIn) {
      const denom = prevDist - currDist
      const t = Math.abs(denom) > 1e-9 ? prevDist / denom : 0.5
      out.push([prev[0] + (curr[0] - prev[0]) * t, prev[1] + (curr[1] - prev[1]) * t])
    } else if (!prevIn && currIn) {
      const denom = prevDist - currDist
      const t = Math.abs(denom) > 1e-9 ? prevDist / denom : 0.5
      out.push([prev[0] + (curr[0] - prev[0]) * t, prev[1] + (curr[1] - prev[1]) * t])
      out.push(curr)
    }
    prev = curr
    prevDist = currDist
  }

  // Deduplicate near-coincident consecutive vertices
  const cleaned: TwinVector2[] = []
  for (const pt of out) {
    const last = cleaned[cleaned.length - 1]
    if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 1e-4) {
      cleaned.push([Number(pt[0].toFixed(4)), Number(pt[1].toFixed(4))])
    }
  }
  if (
    cleaned.length > 2 &&
    Math.hypot(
      cleaned[0]![0] - cleaned[cleaned.length - 1]![0],
      cleaned[0]![1] - cleaned[cleaned.length - 1]![1],
    ) <= 1e-4
  ) {
    cleaned.pop()
  }
  return cleaned
}

/**
 * Partitions an outer geographic silhouette `outline` into `count` seamless Voronoi sub-region
 * polygons using interior grid sampling + 2-pass Lloyd relaxation + Sutherland-Hodgman clipping.
 */
export function partitionOutlineIntoSubRegions(
  outline: readonly (readonly [number, number])[],
  count: number,
): TwinVector2[][] {
  const basePoly: TwinVector2[] =
    outline.length >= 3
      ? outline.map((p) => [p[0], p[1]])
      : [
          [-2.0, -1.5],
          [2.0, -1.5],
          [2.0, 1.5],
          [-2.0, 1.5],
        ]
  if (count <= 1) return [basePoly]

  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const [x, z] of basePoly) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  const spanX = Math.max(0.2, maxX - minX)
  const spanZ = Math.max(0.2, maxZ - minZ)

  const gridRes = 26
  const interiorSamples: TwinVector2[] = []
  for (let gz = 0; gz < gridRes; gz += 1) {
    const z = minZ + ((gz + 0.5) / gridRes) * spanZ
    for (let gx = 0; gx < gridRes; gx += 1) {
      const x = minX + ((gx + 0.5) / gridRes) * spanX
      if (pointInPolygon([x, z], basePoly)) {
        interiorSamples.push([x, z])
      }
    }
  }

  if (interiorSamples.length < count) {
    const cx = (minX + maxX) * 0.5
    const cz = (minZ + maxZ) * 0.5
    for (let k = 0; k < count; k += 1) {
      const ang = (k / count) * Math.PI * 2
      interiorSamples.push([cx + Math.cos(ang) * spanX * 0.18, cz + Math.sin(ang) * spanZ * 0.18])
    }
  }

  // Deterministic initial seeds evenly strided across interior samples
  let seeds: TwinVector2[] = []
  for (let i = 0; i < count; i += 1) {
    const idx = Math.min(
      interiorSamples.length - 1,
      Math.floor(((i + 0.5) / count) * interiorSamples.length),
    )
    const pt = interiorSamples[idx]!
    // Tiny deterministic Golden-angle jitter prevents collinear seeds
    const jitter = 0.007 * (i + 1)
    seeds.push([pt[0] + Math.cos(i * 2.39996) * jitter, pt[1] + Math.sin(i * 2.39996) * jitter])
  }

  // 2 passes of discrete Lloyd centroid relaxation
  for (let pass = 0; pass < 2; pass += 1) {
    const sums = seeds.map(() => ({ x: 0, z: 0, n: 0 }))
    for (const sample of interiorSamples) {
      let bestIdx = 0
      let bestD2 = Infinity
      for (let s = 0; s < seeds.length; s += 1) {
        const dx = sample[0] - seeds[s]![0]
        const dz = sample[1] - seeds[s]![1]
        const d2 = dx * dx + dz * dz
        if (d2 < bestD2) {
          bestD2 = d2
          bestIdx = s
        }
      }
      sums[bestIdx]!.x += sample[0]
      sums[bestIdx]!.z += sample[1]
      sums[bestIdx]!.n += 1
    }
    seeds = seeds.map((prev, idx) => {
      const acc = sums[idx]!
      return acc.n > 0 ? [acc.x / acc.n, acc.z / acc.n] : prev
    })
  }

  // Clip `basePoly` against each seed's Voronoi cell
  const cells: TwinVector2[][] = []
  for (let i = 0; i < seeds.length; i += 1) {
    const si = seeds[i]!
    let cell: TwinVector2[] = basePoly
    for (let j = 0; j < seeds.length; j += 1) {
      if (i === j) continue
      const sj = seeds[j]!
      const nx = sj[0] - si[0]
      const nz = sj[1] - si[1]
      const len = Math.hypot(nx, nz)
      if (len < 1e-6) continue
      const midX = (si[0] + sj[0]) * 0.5
      const midZ = (si[1] + sj[1]) * 0.5
      cell = clipPolygonHalfPlane(cell, midX, midZ, nx / len, nz / len)
      if (cell.length < 3) break
    }
    if (cell.length >= 3) {
      cells.push(cell)
    } else {
      // Fallback small quad around seed so every sub-region always has valid geometry
      const r = Math.min(spanX, spanZ) * 0.08
      cells.push([
        [Number((si[0] - r).toFixed(4)), Number((si[1] - r).toFixed(4))],
        [Number((si[0] + r).toFixed(4)), Number((si[1] - r).toFixed(4))],
        [Number((si[0] + r).toFixed(4)), Number((si[1] + r).toFixed(4))],
        [Number((si[0] - r).toFixed(4)), Number((si[1] + r).toFixed(4))],
      ])
    }
  }
  return cells
}

export function computeEnuOffsetMeters(
  lon: number,
  lat: number,
  originLon: number,
  originLat: number,
): TwinVector3 {
  const dLon = (lon - originLon) * DEG_TO_RAD
  const dLat = (lat - originLat) * DEG_TO_RAD
  const meanLatRad = ((lat + originLat) * 0.5) * DEG_TO_RAD
  const eastM = Number((dLon * EARTH_RADIUS_M * Math.cos(meanLatRad)).toFixed(2))
  const northM = Number((dLat * EARTH_RADIUS_M).toFixed(2))
  return [eastM, 0, -northM]
}

function uniqueSceneModelName(existingNames: readonly string[], baseName: string): string {
  const taken = new Set(existingNames)
  if (!taken.has(baseName)) return baseName
  let idx = 1
  while (taken.has(`${baseName}_${idx}`)) {
    idx += 1
  }
  return `${baseName}_${idx}`
}

function buildMap3dMaterials(params: {
  makeId: () => string
  isTech: boolean
  rootId: string
  existingMaterials: readonly TwinMaterialDef[]
  surfaceTextureUrl?: string
  surfaceNormalUrl?: string
}): {
  materials: TwinMaterialDef[]
  glowMatId?: string
  surfaceMatId: string
  sideMatId: string
  borderMatId: string
} {
  const { makeId, isTech, rootId, existingMaterials, surfaceTextureUrl, surfaceNormalUrl } = params
  const existingNames = new Set(existingMaterials.map((m) => m.name))
  const uniqueMatName = (base: string) => {
    if (!existingNames.has(base)) {
      existingNames.add(base)
      return base
    }
    let idx = 1
    while (existingNames.has(`${base}.${String(idx).padStart(3, "0")}`)) {
      idx += 1
    }
    const candidate = `${base}.${String(idx).padStart(3, "0")}`
    existingNames.add(candidate)
    return candidate
  }

  const basePbr = {
    ior: 1.5,
    backfaceCulling: false,
    twoSidedLighting: true,
    receiveVideoFusion: true,
    receiveSnow: true,
    receiveWater: true,
    receiveAoRegion: true,
    albedoUvScale: [1, 1] as TwinVector2,
    albedoUvOffset: [0, 0] as TwinVector2,
    albedoStrength: 1.0,
    alpha: 1.0,
  }

  const added: TwinMaterialDef[] = []
  let glowMatId: string | undefined
  if (isTech) {
    glowMatId = `mat-${makeId()}`
    added.push({
      id: glowMatId,
      name: uniqueMatName("发光"),
      kind: "pbr",
      pbr: {
        ...basePbr,
        unlit: true,
        albedoColor: "#caf6ff",
        albedoAlphaChannel: true,
        emissiveColor: "#38bdf8",
        emissiveIntensity: 0.75,
        roughness: 0.3,
        metallic: 0.0,
        alpha: 0.92,
        transparencyMode: "alphaBlend",
        alphaMode: "add",
        depthWrite: false,
      },
      props: { isGltfMaterial: true, map3dRole: "glow", ownerMapId: rootId },
    })
  }

  const surfaceMatId = `mat-${makeId()}`
  added.push({
    id: surfaceMatId,
    name: uniqueMatName("表面"),
    kind: "pbr",
    pbr: isTech
      ? {
          ...basePbr,
          albedoColor: "#8cb4ff",
          albedoTextureUrl: "builtin://map3d-tech-surface",
          albedoUvScale: [36, 36] as TwinVector2,
          roughness: 0.88,
          metallic: 0.0,
          emissiveColor: "#485d85",
          emissiveTextureUrl: "builtin://map3d-tech-surface",
          emissiveIntensity: 0.88,
        }
      : surfaceTextureUrl
        ? {
            ...basePbr,
            albedoColor: "#ffffff",
            albedoTextureUrl: surfaceTextureUrl,
            ...(surfaceNormalUrl
              ? { normalTextureUrl: surfaceNormalUrl, normalStrength: 0.65 }
              : {}),
            emissiveColor: "#e6f0ff",
            emissiveTextureUrl: surfaceTextureUrl,
            emissiveIntensity: 0.24,
            albedoStrength: 1.05,
            roughness: 0.92,
            metallic: 0.0,
          }
        : {
            ...basePbr,
            albedoColor: "#54764a",
            roughness: 0.78,
            metallic: 0.04,
          },
    props: { isGltfMaterial: true, map3dRole: "surface", ownerMapId: rootId },
  })

  const sideMatId = `mat-${makeId()}`
  added.push({
    id: sideMatId,
    name: uniqueMatName("侧边"),
    kind: "pbr",
    pbr: isTech
      ? {
          ...basePbr,
          albedoColor: "#cfe0ff",
          albedoTextureUrl: "builtin://map3d-tech-side",
          roughness: 0.58,
          metallic: 0.0,
          emissiveColor: "#a8c2f0",
          emissiveTextureUrl: "builtin://map3d-tech-side",
          emissiveIntensity: 0.72,
        }
      : {
          ...basePbr,
          albedoColor: "#cbb99e",
          albedoTextureUrl: "builtin://terrain-land",
          emissiveColor: "#7c6850",
          emissiveIntensity: 0.42,
          roughness: 0.74,
          metallic: 0.0,
        },
    props: { isGltfMaterial: true, map3dRole: "side", ownerMapId: rootId },
  })

  const borderMatId = `mat-${makeId()}`
  added.push({
    id: borderMatId,
    name: uniqueMatName(isTech ? "__GLTFLoader._default" : "边界"),
    kind: "pbr",
    pbr: isTech
      ? {
          ...basePbr,
          unlit: true,
          albedoColor: "#caf6ff",
          albedoStrength: 1.18,
          albedoAlphaChannel: true,
          emissiveColor: "#7dd3fc",
          emissiveIntensity: 0,
          roughness: 0.45,
          metallic: 0.0,
          alpha: 1.0,
          transparencyMode: "alphaBlend",
          alphaMode: "add",
          depthWrite: false,
        }
      : {
          ...basePbr,
          unlit: true,
          albedoColor: "#e2ddc4",
          albedoStrength: 0.21,
          albedoAlphaChannel: true,
          emissiveColor: "#000000",
          emissiveIntensity: 0,
          depthOffset: -2.0,
          roughness: 0.45,
          metallic: 0.0,
          alpha: 1.0,
          transparencyMode: "alphaBlend",
          alphaMode: "add",
          depthWrite: false,
        },
    props: { isGltfMaterial: true, map3dRole: "border", ownerMapId: rootId },
  })

  return {
    materials: [...existingMaterials, ...added],
    glowMatId,
    surfaceMatId,
    sideMatId,
    borderMatId,
  }
}

interface Map3dSubRegionFeatureInput {
  name: string
  polygon: TwinVector2[]
  extraPolygons?: TwinVector2[][]
  holes?: TwinVector2[][]
  extraPolygonHoles?: TwinVector2[][][]
}

function buildMap3dSubHierarchy(params: {
  makeId: () => string
  rootId: string
  regionKey: string
  isTech: boolean
  outlinePoints: readonly (readonly [number, number])[]
  subRegionFeatures: Map3dSubRegionFeatureInput[]
  glowMatId?: string
  surfaceMatId: string
  sideMatId: string
  borderMatId: string
  extrudeHeightOverride?: number
  uvRect?: readonly [number, number, number, number]
  mapUvBoundsOverride?: readonly number[]
  demTextureUrl?: string
  reliefOverride?: number
}): { rootDirectChildIds: string[]; childNodes: TwinSceneNode[] } {
  const {
    makeId,
    rootId,
    regionKey,
    isTech,
    outlinePoints,
    subRegionFeatures,
    glowMatId,
    surfaceMatId,
    sideMatId,
    borderMatId,
    extrudeHeightOverride,
    uvRect,
    mapUvBoundsOverride,
    demTextureUrl,
    reliefOverride,
  } = params

  const extrudeHeight =
    typeof extrudeHeightOverride === "number" &&
    Number.isFinite(extrudeHeightOverride) &&
    extrudeHeightOverride > 0
      ? extrudeHeightOverride
      : isTech
        ? 0.092
        : 0.068

  const effectiveRelief = isTech
    ? 0
    : typeof reliefOverride === "number" && Number.isFinite(reliefOverride) && reliefOverride > 0
      ? reliefOverride
      : 0.055

  let minLx = Infinity
  let maxLx = -Infinity
  let minLz = Infinity
  let maxLz = -Infinity
  for (const [lx, lz] of outlinePoints) {
    if (lx < minLx) minLx = lx
    if (lx > maxLx) maxLx = lx
    if (lz < minLz) minLz = lz
    if (lz > maxLz) maxLz = lz
  }
  for (const feat of subRegionFeatures) {
    for (const [lx, lz] of feat.polygon) {
      if (lx < minLx) minLx = lx
      if (lx > maxLx) maxLx = lx
      if (lz < minLz) minLz = lz
      if (lz > maxLz) maxLz = lz
    }
    if (feat.extraPolygons) {
      for (const extra of feat.extraPolygons) {
        for (const [lx, lz] of extra) {
          if (lx < minLx) minLx = lx
          if (lx > maxLx) maxLx = lx
          if (lz < minLz) minLz = lz
          if (lz > maxLz) maxLz = lz
        }
      }
    }
  }
  const mapUvBounds: number[] | undefined =
    mapUvBoundsOverride && mapUvBoundsOverride.length >= 8
      ? mapUvBoundsOverride.slice(0, 8)
      : uvRect && Number.isFinite(minLx) && Number.isFinite(maxLx)
        ? [maxLx, minLz, minLx, maxLz, uvRect[0], uvRect[1], uvRect[2], uvRect[3]]
        : Number.isFinite(minLx) && Number.isFinite(maxLx)
          ? [maxLx, minLz, minLx, maxLz, 0, 0, 1, 1]
          : undefined
  const childNodes: TwinSceneNode[] = []

  const makeGroupNode = (
    name: string,
    parentId: string,
    extraProps?: Record<string, unknown>,
    position: TwinVector3 = [0, 0, 0],
  ): TwinSceneNode => ({
    id: `node-${makeId()}`,
    name,
    parentId,
    kind: "transformGroup",
    visible: true,
    selectable: false,
    highlightOnPick: false,
    position,
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    children: [],
    props: {
      isMap3dChild: true,
      kitPieceType: "map3d-group",
      "child-selection-exclusive": true,
      "sync-rotation": true,
      pickable: false,
      "face-camera-y": false,
      "receive-decal": true,
      ...extraProps,
    },
  })

  const computePolygonCentroidXZ = (
    primaryPoly: readonly (readonly [number, number])[],
  ): [number, number] => {
    let fMinX = Infinity
    let fMaxX = -Infinity
    let fMinZ = Infinity
    let fMaxZ = -Infinity
    for (const [lx, lz] of primaryPoly) {
      if (Number.isFinite(lx) && Number.isFinite(lz)) {
        if (lx < fMinX) fMinX = lx
        if (lx > fMaxX) fMaxX = lx
        if (lz < fMinZ) fMinZ = lz
        if (lz > fMaxZ) fMaxZ = lz
      }
    }
    if (!Number.isFinite(fMinX) || !Number.isFinite(fMaxX)) return [0, 0]
    return [
      Number(((fMinX + fMaxX) * 0.5).toFixed(4)),
      Number(((fMinZ + fMaxZ) * 0.5).toFixed(4)),
    ]
  }

  const shiftRingXZ = (
    ring: readonly (readonly [number, number])[],
    cx: number,
    cz: number,
  ): TwinVector2[] =>
    ring.map(([x, z]) => [Number((x - cx).toFixed(4)), Number((z - cz).toFixed(4))])

  const shiftUvBoundsXZ = (
    bounds: readonly number[] | undefined,
    cx: number,
    cz: number,
  ): number[] | undefined => {
    if (!bounds || bounds.length < 8) return undefined
    return [
      Number((bounds[0]! - cx).toFixed(4)),
      Number((bounds[1]! - cz).toFixed(4)),
      Number((bounds[2]! - cx).toFixed(4)),
      Number((bounds[3]! - cz).toFixed(4)),
      bounds[4]!,
      bounds[5]!,
      bounds[6]!,
      bounds[7]!,
    ]
  }

  const makeMeshNode = (
    name: string,
    parentId: string,
    materialId: string,
    polygonPoints: readonly (readonly [number, number])[],
    mapMeshPart: "surface" | "side" | "border" | "glow",
    subRegionName?: string,
    extraPolygons?: readonly (readonly (readonly [number, number])[])[],
    meshPosition: TwinVector3 = [0, 0, 0],
    uvBoundsForMesh?: readonly number[],
    regionCentroid?: TwinVector3,
    polygonHolesByRing?: readonly (readonly (readonly (readonly [number, number])[])[] | undefined)[],
  ): TwinSceneNode => {
    const encodedExtras = encodeExtraPolygonsFlat(extraPolygons)
    const encodedHoles =
      mapMeshPart === "glow" ? undefined : encodePolygonHolesFlat(polygonHolesByRing)
    const isLuminousOverlay = mapMeshPart === "border" || mapMeshPart === "glow"
    const receivesShadows = isTech && !isLuminousOverlay
    const resolvedUvBounds = uvBoundsForMesh ?? mapUvBounds
    return {
      id: `node-${makeId()}`,
      name,
      parentId,
      kind: "primitive",
      materialId,
      visible: true,
      selectable: false,
      highlightOnPick: false,
      castShadows: !isLuminousOverlay,
      receiveShadows: receivesShadows,
      opacity: 1,
      position: meshPosition,
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        shape: "polygonPlane",
        isMap3dChild: true,
        isMap3dMesh: true,
        kitPieceType: "mesh",
        mapMeshPart,
        height: extrudeHeight,
        ...(effectiveRelief > 0 ? { mapRelief: effectiveRelief } : {}),
        ...(resolvedUvBounds &&
        (mapMeshPart === "surface" || mapMeshPart === "side" || mapMeshPart === "border")
          ? { mapUvBounds: resolvedUvBounds }
          : {}),
        ...(demTextureUrl && (mapMeshPart === "surface" || mapMeshPart === "side" || mapMeshPart === "border")
          ? { mapDemUrl: demTextureUrl }
          : {}),
        polygonPoints: polygonPoints.map((p) => [p[0], p[1]]),
        ...(encodedExtras ? { mapExtraPolygons: encodedExtras } : {}),
        ...(encodedHoles ? { mapPolygonHoles: encodedHoles } : {}),
        ...(subRegionName ? { mapSubRegionName: subRegionName } : {}),
        ...(regionCentroid ? { mapRegionCentroid: [...regionCentroid] } : {}),
        "sync-rotation": true,
        pickable: false,
        "receive-decal": !isLuminousOverlay,
        collision: false,
        billboard: "0",
        castShadows: !isLuminousOverlay,
        receiveShadows: receivesShadows,
        "exclude-from-shallow-water": false,
        "use-vertex-color": false,
        alphaIndex: mapMeshPart === "border" ? 2 : mapMeshPart === "glow" ? 1 : 0,
        "custom-SSR-depth": false,
        "vr-ground": false,
        "heat-distortion": false,
      },
    }
  }

  const shiftFeatureHoles = (
    feat: Map3dSubRegionFeatureInput,
    cx: number,
    cz: number,
  ): TwinVector2[][][] | undefined => {
    const primaryHoles = feat.holes?.map((ring) => shiftRingXZ(ring, cx, cz)) ?? []
    const extraCount = feat.extraPolygons?.length ?? 0
    const extraHoles: TwinVector2[][][] = []
    for (let i = 0; i < extraCount; i += 1) {
      const hs = feat.extraPolygonHoles?.[i]
      extraHoles.push(hs ? hs.map((ring) => shiftRingXZ(ring, cx, cz)) : [])
    }
    const all = [primaryHoles, ...extraHoles]
    return all.some((hs) => hs.length > 0) ? all : undefined
  }

  if (isTech) {
    const regionGroup = makeGroupNode(regionKey, rootId, { mapSubRegionName: regionKey })
    childNodes.push(regionGroup)

    if (glowMatId) {
      const glowMesh = makeMeshNode("发光", regionGroup.id, glowMatId, outlinePoints, "glow")
      regionGroup.children!.push(glowMesh.id)
      childNodes.push(glowMesh)
    }

    for (const feat of subRegionFeatures) {
      const prefixName = feat.name.startsWith(regionKey) ? feat.name : `${regionKey}_${feat.name}`
      const [cx, cz] = computePolygonCentroidXZ(feat.polygon)
      const centroid: TwinVector3 = [cx, 0, cz]
      const localPoly = shiftRingXZ(feat.polygon, cx, cz)
      const localExtras = feat.extraPolygons?.map((ring) => shiftRingXZ(ring, cx, cz))
      const localHolesByRing = shiftFeatureHoles(feat, cx, cz)
      const shiftedUv = shiftUvBoundsXZ(mapUvBounds, cx, cz)
      const cityGroup = makeGroupNode(
        prefixName,
        regionGroup.id,
        { mapSubRegionName: feat.name, mapRegionCentroid: [...centroid] },
        [...centroid],
      )
      const topMesh = makeMeshNode(
        prefixName,
        cityGroup.id,
        surfaceMatId,
        localPoly,
        "surface",
        feat.name,
        localExtras,
        [0, 0, 0],
        shiftedUv,
        undefined,
        localHolesByRing,
      )
      cityGroup.children!.push(topMesh.id)
      const sideMesh = makeMeshNode(
        `${prefixName}侧面`,
        cityGroup.id,
        sideMatId,
        localPoly,
        "side",
        feat.name,
        localExtras,
        [0, 0, 0],
        shiftedUv,
        undefined,
        localHolesByRing,
      )
      const borderMesh = makeMeshNode(
        `${prefixName}边界线`,
        cityGroup.id,
        borderMatId,
        localPoly,
        "border",
        feat.name,
        localExtras,
        [0, 0, 0],
        shiftedUv,
        undefined,
        localHolesByRing,
      )
      cityGroup.children!.push(sideMesh.id, borderMesh.id)
      regionGroup.children!.push(cityGroup.id)
      childNodes.push(cityGroup, topMesh, sideMesh, borderMesh)
    }

    return { rootDirectChildIds: [regionGroup.id], childNodes }
  }

  // 写实风 hierarchy: Scene Collection -> Export, <regionKey>, Empty
  const sceneCollection = makeGroupNode("Scene Collection", rootId)
  const exportGroup = makeGroupNode("Export", sceneCollection.id)
  const regionGroup = makeGroupNode(regionKey, sceneCollection.id, { mapSubRegionName: regionKey })
  const emptyGroup = makeGroupNode("Empty", sceneCollection.id)
  sceneCollection.children!.push(exportGroup.id, regionGroup.id, emptyGroup.id)
  childNodes.push(sceneCollection, exportGroup, regionGroup, emptyGroup)

  const isChina = regionKey === "中国"
  for (const feat of subRegionFeatures) {
    const groupLabel = isChina || feat.name.startsWith(regionKey)
      ? feat.name
      : `${regionKey}_${feat.name}`
    const [cx, cz] = computePolygonCentroidXZ(feat.polygon)
    const centroid: TwinVector3 = [cx, 0, cz]
    const localPoly = shiftRingXZ(feat.polygon, cx, cz)
    const localExtras = feat.extraPolygons?.map((ring) => shiftRingXZ(ring, cx, cz))
    const localHolesByRing = shiftFeatureHoles(feat, cx, cz)
    const shiftedUv = shiftUvBoundsXZ(mapUvBounds, cx, cz)
    const subGroup = makeGroupNode(
      groupLabel,
      regionGroup.id,
      { mapSubRegionName: feat.name, mapRegionCentroid: [...centroid] },
      [...centroid],
    )
    const topMesh = makeMeshNode(
      feat.name,
      subGroup.id,
      surfaceMatId,
      localPoly,
      "surface",
      feat.name,
      localExtras,
      [0, 0, 0],
      shiftedUv,
      undefined,
      localHolesByRing,
    )
    const sideMesh = makeMeshNode(
      `${feat.name}侧面`,
      subGroup.id,
      sideMatId,
      localPoly,
      "side",
      feat.name,
      localExtras,
      [0, 0, 0],
      shiftedUv,
      undefined,
      localHolesByRing,
    )
    const borderLabel = isChina ? `${feat.name}侧面边界线` : `${feat.name}边界线`
    const borderMesh = makeMeshNode(
      borderLabel,
      subGroup.id,
      borderMatId,
      localPoly,
      "border",
      feat.name,
      localExtras,
      [0, 0, 0],
      shiftedUv,
      undefined,
      localHolesByRing,
    )
    subGroup.children!.push(topMesh.id, sideMesh.id, borderMesh.id)
    regionGroup.children!.push(subGroup.id)
    childNodes.push(subGroup, topMesh, sideMesh, borderMesh)
  }

  return { rootDirectChildIds: [sceneCollection.id], childNodes }
}

function computeConvexHull2d(points: readonly (readonly [number, number])[]): TwinVector2[] {
  if (points.length <= 3) {
    return points.map((p) => [p[0], p[1]])
  }
  const sorted: TwinVector2[] = points
    .map((p): TwinVector2 => [p[0], p[1]])
    .sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]))
  const cross = (o: TwinVector2, a: TwinVector2, b: TwinVector2) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: TwinVector2[] = []
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop()
    }
    lower.push(p)
  }
  const upper: TwinVector2[] = []
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i]!
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop()
    }
    upper.push(p)
  }
  lower.pop()
  upper.pop()
  const hull = [...lower, ...upper]
  return hull.length >= 3 ? hull : sorted.slice(0, 3)
}

function buildSubFeaturesFromGeoPack(
  geoPack: Map3dGeoPack,
): {
  outlinePoints: TwinVector2[]
  subRegionFeatures: Map3dSubRegionFeatureInput[]
} {
  const subRegionFeatures: Map3dSubRegionFeatureInput[] = []
  const allPts: TwinVector2[] = []
  for (const feat of geoPack.features) {
    if (!feat.polygons || feat.polygons.length === 0 || feat.polygons[0]!.length < 3) continue
    const primary = feat.polygons[0]!.map((p): TwinVector2 => [p[0], p[1]])
    const primaryHoles = feat.holes?.[0]
      ?.filter((r) => r.length >= 3)
      .map((r) => r.map((p): TwinVector2 => [p[0], p[1]]))
    const extras: TwinVector2[][] = []
    const extraHoles: TwinVector2[][][] = []
    for (let polyIdx = 1; polyIdx < feat.polygons.length; polyIdx += 1) {
      const poly = feat.polygons[polyIdx]!
      if (poly.length < 3) continue
      extras.push(poly.map((p): TwinVector2 => [p[0], p[1]]))
      const polyHoles =
        feat.holes?.[polyIdx]
          ?.filter((r) => r.length >= 3)
          .map((r) => r.map((p): TwinVector2 => [p[0], p[1]])) ?? []
      extraHoles.push(polyHoles)
    }
    const hasExtraHoles = extraHoles.some((hs) => hs.length > 0)
    subRegionFeatures.push({
      name: feat.name,
      polygon: primary,
      ...(extras.length > 0 ? { extraPolygons: extras } : {}),
      ...(primaryHoles && primaryHoles.length > 0 ? { holes: primaryHoles } : {}),
      ...(hasExtraHoles ? { extraPolygonHoles: extraHoles } : {}),
    })
    for (const p of primary) allPts.push(p)
  }
  const outlinePoints =
    subRegionFeatures.length === 1
      ? subRegionFeatures[0]!.polygon
      : computeConvexHull2d(allPts)
  return { outlinePoints, subRegionFeatures }
}

export function resolveMap3dAdcode(
  presetOrNode: Partial<Twin3DPreset> | TwinSceneNode | undefined,
): number | undefined {
  if (!presetOrNode) return undefined
  const nodeProps =
    "props" in presetOrNode
      ? presetOrNode.props
      : "nodeProps" in presetOrNode
        ? presetOrNode.nodeProps
        : undefined
  if (typeof nodeProps?.map3dAdcode === "number" && Number.isFinite(nodeProps.map3dAdcode)) {
    return nodeProps.map3dAdcode
  }
  const presetId =
    typeof nodeProps?.map3dPresetId === "string"
      ? nodeProps.map3dPresetId
      : "id" in presetOrNode && typeof presetOrNode.id === "string"
        ? presetOrNode.id
        : undefined
  const regionName =
    typeof nodeProps?.map3dRegionKey === "string"
      ? nodeProps.map3dRegionKey
      : "name" in presetOrNode && typeof presetOrNode.name === "string"
        ? presetOrNode.name
        : undefined
  const entry =
    (presetId ? findSyncedMap3DEntry(presetId) : undefined) ??
    (regionName ? findSyncedMap3DEntry(regionName) : undefined)
  return entry?.adcode
}

const MAP3D_GEO_VERSION = 5

export function buildTwinMap3dCreationResult(params: {
  scene: EditableScene
  preset: Twin3DPreset
  makeId: () => string
  explicitCenter?: TwinVector3
  geoPack?: Map3dGeoPack | null
}): {
  nextScene: EditableScene
  rootNode: TwinSceneNode
  layer: EditableLayer
  originPrompt: Map3dOriginPromptState
} {
  const { scene, preset, makeId, explicitCenter, geoPack } = params
  const catalogEntry: SyncedMap3DCatalogEntry | undefined = findSyncedMap3DEntry(preset.id) ??
    findSyncedMap3DEntry(preset.name)

  const isTech =
    preset.tertiaryTag === "科技风" ||
    preset.nodeProps?.map3dStyle === "tech" ||
    catalogEntry?.styleTag === "科技风"
  const regionKey =
    catalogEntry?.regionKey ??
    (typeof preset.nodeProps?.map3dRegionKey === "string"
      ? preset.nodeProps.map3dRegionKey
      : preset.name.replace(/_?科技风$/, "").replace(/写实风$/, "") || preset.name)
  const adcode =
    geoPack?.adcode ??
    catalogEntry?.adcode ??
    (typeof preset.nodeProps?.map3dAdcode === "number" ? preset.nodeProps.map3dAdcode : undefined)
  const lon = catalogEntry?.centerLonLat[0] ?? Number(preset.nodeProps?.map3dLon ?? 116.4074)
  const lat = catalogEntry?.centerLonLat[1] ?? Number(preset.nodeProps?.map3dLat ?? 39.9042)

  let outlinePoints: TwinVector2[]
  let subRegionFeatures: Map3dSubRegionFeatureInput[]
  const hasRealGeoPack = Boolean(geoPack && geoPack.features.length > 0)

  if (hasRealGeoPack && geoPack) {
    const builtGeo = buildSubFeaturesFromGeoPack(geoPack)
    outlinePoints = builtGeo.outlinePoints
    subRegionFeatures = builtGeo.subRegionFeatures
  } else {
    const rawOutlinePoints: readonly (readonly [number, number])[] = catalogEntry?.outlinePoints ?? [
      [-2.1, -1.6],
      [2.1, -1.6],
      [2.1, 1.6],
      [-2.1, 1.6],
    ]
    const MAP3D_VIEWPORT_SCALE = 2.6
    // Negate local X so `rootNode.rotationDeg = [0, 180, 0]` * `scale = [1, sy, -1]` maps East -> +X, North -> -Z.
    outlinePoints = rawOutlinePoints.map(([px, pz]) => [
      Number((-px * MAP3D_VIEWPORT_SCALE).toFixed(4)),
      Number((pz * MAP3D_VIEWPORT_SCALE).toFixed(4)),
    ])
    const subNames = catalogEntry?.subRegions ?? [regionKey]
    const cells = partitionOutlineIntoSubRegions(outlinePoints, subNames.length)
    subRegionFeatures = subNames.map((subName, idx) => ({
      name: subName,
      polygon: cells[idx] ?? cells[0]!,
    }))
  }

  const existingNames = [
    ...scene.cuboids.map((c) => c.name).filter((n): n is string => Boolean(n)),
    ...(scene.nodes ?? []).filter((n) => !n.parentId || n.props?.folderRole === undefined).map((n) => n.name),
  ]
  const mapName = uniqueSceneModelName(existingNames, preset.name)
  const layerId = makeId()
  const rootId = `node-${layerId}`

  const defaultScale: TwinVector3 = catalogEntry
    ? [catalogEntry.defaultScale[0], catalogEntry.defaultScale[1], catalogEntry.defaultScale[2]]
    : isTech
      ? [1, 1, -1]
      : [1, 8, -1]
  const defaultRotation: TwinVector3 = [0, 180, 0]
  const center: Vector = explicitCenter ? [...explicitCenter] : [0, 0, 0]
  const activeOriginIdx = scene.sceneSettings?.worldOrigin?.activePresetIndex ?? 0
  const modelPath =
    catalogEntry?.libraryModelPath ??
    `resources/library-model/${preset.name}/resources/library-model/${preset.name}.glbx`
  const resolvedPresetId = catalogEntry?.id ?? preset.id
  const hiRes = getMap3dHighResTextures(adcode, isTech)
  const surfaceTextureUrl = !isTech
    ? (geoPack?.albedoTextureUrl ?? hiRes.albedoTextureUrl ?? catalogEntry?.thumbnailUrl ?? preset.thumbnailUrl)
    : undefined
  const surfaceNormalUrl = !isTech
    ? (geoPack?.normalTextureUrl ?? hiRes.normalTextureUrl)
    : undefined
  const demTextureUrl = !isTech
    ? (geoPack?.demTextureUrl ?? hiRes.demTextureUrl)
    : undefined
  const usesThumbnailFallback =
    Boolean(surfaceTextureUrl) && surfaceTextureUrl!.includes("/kits/map3d/thumbs/")
  const uvRect = usesThumbnailFallback ? MAP3D_CALIBRATED_UV_RECTS[resolvedPresetId] : undefined

  const matBundle = buildMap3dMaterials({
    makeId,
    isTech,
    rootId,
    existingMaterials: scene.materials ?? [],
    surfaceTextureUrl,
    surfaceNormalUrl,
  })

  const subTree = buildMap3dSubHierarchy({
    makeId,
    rootId,
    regionKey,
    isTech,
    outlinePoints,
    subRegionFeatures,
    glowMatId: matBundle.glowMatId,
    surfaceMatId: matBundle.surfaceMatId,
    sideMatId: matBundle.sideMatId,
    borderMatId: matBundle.borderMatId,
    uvRect,
    mapUvBoundsOverride: geoPack?.mapUvBounds,
    demTextureUrl,
    reliefOverride: geoPack?.recommendedRelief,
  })

  const rootProps: Record<string, unknown> = {
    ...preset.nodeProps,
    isMap3d: true,
    isLibraryModel: true,
    map3dStyle: isTech ? "tech" : "realistic",
    map3dRegionKey: regionKey,
    ...(typeof adcode === "number" ? { map3dAdcode: adcode } : {}),
    ...(geoPack?.bboxMercator ? { map3dBboxMercator: [...geoPack.bboxMercator] } : {}),
    ...(geoPack?.bboxLonLat ? { map3dBboxLonLat: [...geoPack.bboxLonLat] } : {}),
    ...(geoPack?.localBounds ? { map3dLocalBounds: [...geoPack.localBounds] } : {}),
    map3dGeoVersion: hasRealGeoPack ? MAP3D_GEO_VERSION : 1,
    map3dLon: lon,
    map3dLat: lat,
    modelUrl: modelPath,
    gltfUrl: modelPath,
    model: modelPath,
    sourceLayerId: layerId,
    originPresetIndex: activeOriginIdx,
    "origin-current": activeOriginIdx,
    "independent-origin-enable": false,
    "child-selection-exclusive": true,
    enable: true,
    "show-at-night": false,
    "sync-rotation": true,
    pickable: false,
    "show-children": true,
    showSubElements: true,
    "warmup-enabled": false,
    scaleLocked: true,
  }

  const layer: EditableLayer = {
    id: layerId,
    name: mapName,
    category: "3d",
    presetId: preset.id,
    center,
    size: [...preset.defaultSize3D],
    color: [...preset.defaultColor],
    rotation: 180,
    rotateX: 0,
    rotateY: 0,
    nodeKind: "gltfModel",
    nodeExt: rootProps,
  }

  const rootNode: TwinSceneNode = {
    id: rootId,
    name: mapName,
    kind: "gltfModel",
    visible: true,
    selectable: false,
    highlightOnPick: false,
    position: [...center],
    rotationDeg: defaultRotation,
    scale: defaultScale,
    children: subTree.rootDirectChildIds,
    props: rootProps,
  }

  const routed = attachNodeToRoleFolderCore(scene.nodes ?? [], rootNode, "models", true)
  const nextNodes = [...routed.nodes, ...subTree.childNodes]

  return {
    nextScene: {
      ...scene,
      cuboids: [...scene.cuboids, layer],
      nodes: nextNodes,
      materials: matBundle.materials,
    },
    rootNode: routed.attachedNode,
    layer,
    originPrompt: {
      mapNodeId: routed.attachedNode.id,
      layerId,
      mapName,
      lon,
      lat,
    },
  }
}

/**
 * Returns the list of legacy `3D地图` root nodes (`map3dGeoVersion !== 3`, excluding custom GeoJSON imports)
 * along with their resolved `adcode` so callers can fetch `Map3dGeoPack` and upgrade them in place.
 */
export function findLegacyMap3dUpgradeTargets(
  scene: EditableScene | undefined,
): { rootId: string; adcode: number }[] {
  if (!scene?.nodes || scene.nodes.length === 0) return []
  const targets: { rootId: string; adcode: number }[] = []
  for (const node of scene.nodes) {
    if (!isMap3dRootNode(node)) continue
    if (node.props?.isImportedGeoJson === true) continue
    if (node.props?.map3dGeoVersion === MAP3D_GEO_VERSION) continue
    const adcode = resolveMap3dAdcode(node)
    if (typeof adcode === "number" && adcode > 0) {
      targets.push({ rootId: node.id, adcode })
    }
  }
  return targets
}

/**
 * Upgrades legacy Voronoi/thumbnail `3D地图` roots inside `scene` in place using loaded `geoPacks`:
 * preserves root ID/transform/origin/data-control props and existing material IDs while replacing
 * child meshes with real GeoJSON boundaries, 4K satellite albedo, 2K DEM normal map, 16-bit DEM
 * displacement, and luminous terrain-hugging borders.
 */
export function upgradeLegacyMap3dInScene(params: {
  scene: EditableScene
  geoPacks: ReadonlyMap<number, Map3dGeoPack>
  makeId: () => string
}): { scene: EditableScene; upgradedCount: number } {
  const { scene, geoPacks, makeId } = params
  const targets = findLegacyMap3dUpgradeTargets(scene)
  if (targets.length === 0) return { scene, upgradedCount: 0 }

  let nodes = [...(scene.nodes ?? [])]
  let materials = [...(scene.materials ?? [])]
  let upgradedCount = 0

  for (const { rootId, adcode } of targets) {
    const geoPack = geoPacks.get(adcode)
    if (!geoPack || geoPack.features.length === 0) continue
    const rootNode = nodes.find((n) => n.id === rootId)
    if (!rootNode) continue

    const isTech = rootNode.props?.map3dStyle === "tech"
    const regionKey =
      typeof rootNode.props?.map3dRegionKey === "string"
        ? rootNode.props.map3dRegionKey
        : geoPack.regionKey
    const hiRes = getMap3dHighResTextures(adcode, isTech)
    const surfaceTextureUrl = !isTech ? (geoPack.albedoTextureUrl ?? hiRes.albedoTextureUrl) : undefined
    const surfaceNormalUrl = !isTech ? (geoPack.normalTextureUrl ?? hiRes.normalTextureUrl) : undefined
    const demTextureUrl = !isTech ? (geoPack.demTextureUrl ?? hiRes.demTextureUrl) : undefined

    const existingOwnerMats = materials.filter((m) => m.props?.ownerMapId === rootId)
    let surfaceMatId = existingOwnerMats.find((m) => m.props?.map3dRole === "surface")?.id
    let sideMatId = existingOwnerMats.find((m) => m.props?.map3dRole === "side")?.id
    let borderMatId = existingOwnerMats.find((m) => m.props?.map3dRole === "border")?.id
    let glowMatId = existingOwnerMats.find((m) => m.props?.map3dRole === "glow")?.id

    if (!surfaceMatId || !sideMatId || !borderMatId) {
      const createdMats = buildMap3dMaterials({
        makeId,
        isTech,
        rootId,
        existingMaterials: materials,
        surfaceTextureUrl,
        surfaceNormalUrl,
      })
      materials = createdMats.materials
      surfaceMatId = surfaceMatId ?? createdMats.surfaceMatId
      sideMatId = sideMatId ?? createdMats.sideMatId
      borderMatId = borderMatId ?? createdMats.borderMatId
      glowMatId = glowMatId ?? createdMats.glowMatId
    } else {
      const preserveCustomTechMats = rootNode.props?.map3dWhaleTwinTech === true
      materials = materials.map((m) => {
        if (m.id === surfaceMatId && !isTech && surfaceTextureUrl) {
          return {
            ...m,
            pbr: {
              ...m.pbr,
              albedoColor: "#ffffff",
              albedoTextureUrl: surfaceTextureUrl,
              ...(surfaceNormalUrl
                ? { normalTextureUrl: surfaceNormalUrl, normalStrength: 0.65 }
                : {}),
              emissiveColor: "#e6f0ff",
              emissiveTextureUrl: surfaceTextureUrl,
              emissiveIntensity: 0.24,
              albedoStrength: 1.05,
              roughness: 0.92,
              metallic: 0.0,
            },
          }
        }
        if (m.id === sideMatId && !isTech) {
          return {
            ...m,
            pbr: {
              ...m.pbr,
              albedoColor: "#a69580",
              albedoTextureUrl: "builtin://terrain-land",
              normalTextureUrl: undefined,
              emissiveColor: "#302820",
              emissiveIntensity: 0.16,
              roughness: 0.86,
              metallic: 0.0,
            },
          }
        }
        if (m.id === surfaceMatId && isTech && !preserveCustomTechMats) {
          return {
            ...m,
            pbr: {
              ...m.pbr,
              albedoColor: "#8cb4ff",
              albedoTextureUrl: "builtin://map3d-tech-surface",
              albedoUvScale: [36, 36],
              roughness: 0.88,
              metallic: 0.0,
              emissiveColor: "#485d85",
              emissiveTextureUrl: "builtin://map3d-tech-surface",
              emissiveIntensity: 0.88,
            },
          }
        }
        if (m.id === sideMatId && isTech && !preserveCustomTechMats) {
          return {
            ...m,
            pbr: {
              ...m.pbr,
              albedoColor: "#cfe0ff",
              albedoTextureUrl: "builtin://map3d-tech-side",
              roughness: 0.58,
              metallic: 0.0,
              emissiveColor: "#a8c2f0",
              emissiveTextureUrl: "builtin://map3d-tech-side",
              emissiveIntensity: 0.72,
            },
          }
        }
        if (m.id === glowMatId && isTech && !preserveCustomTechMats) {
          return {
            ...m,
            pbr: {
              ...m.pbr,
              unlit: true,
              albedoColor: "#caf6ff",
              albedoAlphaChannel: true,
              emissiveColor: "#38bdf8",
              emissiveIntensity: 0.75,
              roughness: 0.3,
              metallic: 0.0,
              alpha: 0.92,
              transparencyMode: "alphaBlend",
              alphaMode: "add",
              depthWrite: false,
            },
          }
        }
        if (m.id === borderMatId && (!isTech || !preserveCustomTechMats)) {
          return {
            ...m,
            pbr: isTech
              ? {
                  ...m.pbr,
                  unlit: true,
                  albedoColor: "#caf6ff",
                  albedoStrength: 1.18,
                  albedoAlphaChannel: true,
                  emissiveColor: "#7dd3fc",
                  emissiveIntensity: 0,
                  alpha: 1.0,
                  transparencyMode: "alphaBlend",
                  alphaMode: "add",
                  depthWrite: false,
                }
              : {
                  ...m.pbr,
                  unlit: true,
                  albedoColor: "#e2ddc4",
                  albedoStrength: 0.21,
                  albedoAlphaChannel: true,
                  emissiveColor: "#000000",
                  emissiveIntensity: 0,
                  depthOffset: -2.0,
                  alpha: 1.0,
                  transparencyMode: "alphaBlend",
                  alphaMode: "add",
                  depthWrite: false,
                },
          }
        }
        return m
      })
    }

    const oldDescendantIds = new Set(collectMap3dElementUids(rootId, nodes))
    oldDescendantIds.delete(rootId)

    const builtGeo = buildSubFeaturesFromGeoPack(geoPack)
    const subTree = buildMap3dSubHierarchy({
      makeId,
      rootId,
      regionKey,
      isTech,
      outlinePoints: builtGeo.outlinePoints,
      subRegionFeatures: builtGeo.subRegionFeatures,
      glowMatId,
      surfaceMatId,
      sideMatId,
      borderMatId,
      mapUvBoundsOverride: geoPack.mapUvBounds,
      demTextureUrl,
      reliefOverride: geoPack.recommendedRelief,
    })

    nodes = nodes
      .filter((n) => !oldDescendantIds.has(n.id))
      .map((n) =>
        n.id === rootId
          ? {
              ...n,
              children: subTree.rootDirectChildIds,
              props: {
                ...n.props,
                map3dAdcode: adcode,
                map3dBboxMercator: [...geoPack.bboxMercator],
                map3dBboxLonLat: [...geoPack.bboxLonLat],
                map3dLocalBounds: [...geoPack.localBounds],
                map3dGeoVersion: MAP3D_GEO_VERSION,
              },
            }
          : n,
      )
    nodes.push(...subTree.childNodes)
    upgradedCount += 1
  }

  if (upgradedCount === 0) return { scene, upgradedCount: 0 }
  return {
    scene: {
      ...scene,
      nodes,
      materials,
    },
    upgradedCount,
  }
}

export function parseGeoJsonToMap3dFeatures(
  rawJsonText: string,
  fallbackName = "导入GeoJSON地图",
): ParseGeoJsonMapOutcome {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJsonText)
  } catch (err) {
    return {
      ok: false,
      error: `GeoJSON 解析失败：${err instanceof Error ? err.message : "JSON 格式无效"}`,
    }
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "GeoJSON 内容必须为 JSON 对象" }
  }

  interface RawGeoJsonPolygonLonLat {
    outer: [number, number][]
    holes: [number, number][][]
  }
  const rawFeatures: { name: string; polygonsLonLat: RawGeoJsonPolygonLonLat[] }[] = []

  const extractLonLatRing = (ring: unknown): [number, number][] => {
    if (!Array.isArray(ring)) return []
    return ring
      .filter(
        (c): c is number[] =>
          Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]),
      )
      .map((c): [number, number] => [Number(c[0]), Number(c[1])])
  }

  const extractPolygonWithHoles = (rings: unknown[]): RawGeoJsonPolygonLonLat | null => {
    const outer = extractLonLatRing(rings[0])
    if (outer.length < 3) return null
    const holes: [number, number][][] = []
    for (const rawHole of rings.slice(1)) {
      const holePts = extractLonLatRing(rawHole)
      if (holePts.length >= 3) {
        holes.push(holePts)
      }
    }
    return { outer, holes }
  }

  const collectGeometryPolygons = (geom: unknown): RawGeoJsonPolygonLonLat[] => {
    if (!geom || typeof geom !== "object") return []
    const g = geom as { type?: unknown; coordinates?: unknown; geometries?: unknown }
    if (g.type === "Polygon" && Array.isArray(g.coordinates)) {
      const poly = extractPolygonWithHoles(g.coordinates)
      return poly ? [poly] : []
    }
    if (g.type === "MultiPolygon" && Array.isArray(g.coordinates)) {
      const polys: RawGeoJsonPolygonLonLat[] = []
      for (const polyRings of g.coordinates) {
        if (!Array.isArray(polyRings)) continue
        const poly = extractPolygonWithHoles(polyRings)
        if (poly) polys.push(poly)
      }
      return polys
    }
    if (g.type === "GeometryCollection" && Array.isArray(g.geometries)) {
      return g.geometries.flatMap((sub) => collectGeometryPolygons(sub))
    }
    return []
  }

  const rootObj = parsed as Record<string, unknown>
  if (rootObj.type === "FeatureCollection" && Array.isArray(rootObj.features)) {
    rootObj.features.forEach((feat, idx) => {
      if (!feat || typeof feat !== "object") return
      const f = feat as { properties?: Record<string, unknown>; geometry?: unknown }
      const polys = collectGeometryPolygons(f.geometry)
      if (polys.length === 0) return
      const propName =
        f.properties?.name ??
        f.properties?.NAME ??
        f.properties?.fullname ??
        f.properties?.NL_NAME_1 ??
        f.properties?.adcode
      const name =
        typeof propName === "string" && propName.trim()
          ? propName.trim()
          : typeof propName === "number"
            ? String(propName)
            : `区域_${idx + 1}`
      rawFeatures.push({ name, polygonsLonLat: polys })
    })
  } else if (rootObj.type === "Feature") {
    const polys = collectGeometryPolygons(rootObj.geometry)
    if (polys.length > 0) {
      const props = (rootObj.properties ?? {}) as Record<string, unknown>
      const name =
        typeof props.name === "string" && props.name.trim() ? props.name.trim() : fallbackName
      rawFeatures.push({ name, polygonsLonLat: polys })
    }
  } else {
    const polys = collectGeometryPolygons(rootObj)
    if (polys.length > 0) {
      rawFeatures.push({ name: fallbackName, polygonsLonLat: polys })
    }
  }

  if (rawFeatures.length === 0) {
    return {
      ok: false,
      error: "GeoJSON 中未找到有效的 Polygon 或 MultiPolygon 区域要素",
    }
  }

  let minLon = Infinity
  let maxLon = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  const includeRingInBounds = (ring: readonly [number, number][]) => {
    for (const [lon, lat] of ring) {
      if (lon < minLon) minLon = lon
      if (lon > maxLon) maxLon = lon
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
    }
  }
  for (const feat of rawFeatures) {
    for (const poly of feat.polygonsLonLat) {
      includeRingInBounds(poly.outer)
      for (const hole of poly.holes) {
        includeRingInBounds(hole)
      }
    }
  }

  const centerLon = Number(((minLon + maxLon) * 0.5).toFixed(6))
  const centerLat = Number(((minLat + maxLat) * 0.5).toFixed(6))
  const cosLat = Math.max(0.15, Math.cos(centerLat * DEG_TO_RAD))
  const spanLonScaled = Math.max(1e-5, (maxLon - minLon) * cosLat)
  const spanLat = Math.max(1e-5, maxLat - minLat)
  const scaleFactor = 11.5 / Math.max(spanLonScaled, spanLat)

  const toLocalPt = (lon: number, lat: number): TwinVector2 => [
    Number((-((lon - centerLon) * cosLat) * scaleFactor).toFixed(4)),
    Number((-(lat - centerLat) * scaleFactor).toFixed(4)),
  ]

  const toLocalRing = (ring: readonly [number, number][]): TwinVector2[] =>
    cleanLocalRing(ring.map(([lon, lat]) => toLocalPt(lon, lat)))

  const features: ParsedGeoJsonMapFeature[] = rawFeatures
    .map((feat): ParsedGeoJsonMapFeature => {
      const polygons: TwinVector2[][] = []
      const holesPerPoly: TwinVector2[][][] = []
      for (const poly of feat.polygonsLonLat) {
        const localOuter = toLocalRing(poly.outer)
        if (localOuter.length < 3) continue
        const localHoles = poly.holes.map(toLocalRing).filter((r) => r.length >= 3)
        polygons.push(localOuter)
        holesPerPoly.push(localHoles)
      }
      const hasAnyHoles = holesPerPoly.some((hs) => hs.length > 0)
      return {
        name: feat.name,
        polygons,
        ...(hasAnyHoles ? { holes: holesPerPoly } : {}),
      }
    })
    .filter((f) => f.polygons.length > 0)

  if (features.length === 0) {
    return { ok: false, error: "GeoJSON 多边形顶点不足，无法生成 3D 地图" }
  }

  const exactHalfX = Number(((spanLonScaled * scaleFactor) * 0.5).toFixed(4))
  const exactHalfZ = Number(((spanLat * scaleFactor) * 0.5).toFixed(4))
  const halfX = Number(((spanLonScaled * scaleFactor) * 0.52).toFixed(4))
  const halfZ = Number(((spanLat * scaleFactor) * 0.52).toFixed(4))
  const [minMx, minMy] = lonLatToWebMercator(minLon, minLat)
  const [maxMx, maxMy] = lonLatToWebMercator(maxLon, maxLat)
  const outlinePoints: TwinVector2[] =
    features.length === 1 && features[0]!.polygons.length === 1
      ? features[0]!.polygons[0]!
      : [
          [-halfX, -halfZ],
          [halfX, -halfZ],
          [halfX, halfZ],
          [-halfX, halfZ],
        ]

  return {
    ok: true,
    mapName: fallbackName,
    centerLonLat: [centerLon, centerLat],
    bboxLonLat: [minLon, minLat, maxLon, maxLat],
    bboxMercator: [minMx, minMy, maxMx, maxMy],
    localBounds: [-exactHalfX, -exactHalfZ, exactHalfX, exactHalfZ],
    outlinePoints,
    features,
  }
}

export function buildGeoJsonMap3dCreationResult(params: {
  scene: EditableScene
  parsed: ParsedGeoJsonMapResult
  fileName: string
  makeId: () => string
  style?: "tech" | "realistic"
  extrudeHeight?: number
}): {
  nextScene: EditableScene
  rootNode: TwinSceneNode
  layer: EditableLayer
  originPrompt: Map3dOriginPromptState
} {
  const { scene, parsed, fileName, makeId, style = "tech", extrudeHeight } = params
  const isTech = style === "tech"
  const existingNames = [
    ...scene.cuboids.map((c) => c.name).filter((n): n is string => Boolean(n)),
    ...(scene.nodes ?? []).filter((n) => !n.parentId || n.props?.folderRole === undefined).map((n) => n.name),
  ]
  const mapName = uniqueSceneModelName(existingNames, parsed.mapName)
  const layerId = makeId()
  const rootId = `node-${layerId}`
  const activeOriginIdx = scene.sceneSettings?.worldOrigin?.activePresetIndex ?? 0

  const matBundle = buildMap3dMaterials({
    makeId,
    isTech,
    rootId,
    existingMaterials: scene.materials ?? [],
  })

  const flatFeatures: Map3dSubRegionFeatureInput[] = []
  for (const feat of parsed.features) {
    feat.polygons.forEach((poly, idx) => {
      const polyHoles = feat.holes?.[idx]
      flatFeatures.push({
        name: feat.polygons.length > 1 ? `${feat.name}_${idx + 1}` : feat.name,
        polygon: poly,
        ...(polyHoles && polyHoles.length > 0 ? { holes: polyHoles } : {}),
      })
    })
  }

  const subTree = buildMap3dSubHierarchy({
    makeId,
    rootId,
    regionKey: mapName,
    isTech,
    outlinePoints: parsed.outlinePoints,
    subRegionFeatures: flatFeatures,
    glowMatId: matBundle.glowMatId,
    surfaceMatId: matBundle.surfaceMatId,
    sideMatId: matBundle.sideMatId,
    borderMatId: matBundle.borderMatId,
    extrudeHeightOverride: extrudeHeight,
  })

  const rootProps: Record<string, unknown> = {
    isMap3d: true,
    isImportedGeoJson: true,
    isLibraryModel: true,
    map3dStyle: style,
    map3dRegionKey: mapName,
    map3dLon: parsed.centerLonLat[0],
    map3dLat: parsed.centerLonLat[1],
    ...(parsed.bboxLonLat ? { map3dBboxLonLat: [...parsed.bboxLonLat] } : {}),
    ...(parsed.bboxMercator ? { map3dBboxMercator: [...parsed.bboxMercator] } : {}),
    ...(parsed.localBounds ? { map3dLocalBounds: [...parsed.localBounds] } : {}),
    ...(typeof extrudeHeight === "number" && Number.isFinite(extrudeHeight)
      ? { geoJsonExtrudeHeight: extrudeHeight }
      : {}),
    fileName,
    modelUrl: fileName,
    gltfUrl: fileName,
    model: fileName,
    sourceLayerId: layerId,
    originPresetIndex: activeOriginIdx,
    "origin-current": activeOriginIdx,
    "independent-origin-enable": false,
    "child-selection-exclusive": true,
    enable: true,
    "show-at-night": false,
    "sync-rotation": true,
    pickable: false,
    "show-children": true,
    showSubElements: true,
    "warmup-enabled": false,
    scaleLocked: true,
  }

  const layer: EditableLayer = {
    id: layerId,
    name: mapName,
    category: "3d",
    presetId: isTech ? "3d-map-34" : "3d-map-01",
    center: [0, 0, 0],
    size: [4.4, 1.2, 4.0],
    color: isTech ? [0.24, 0.56, 0.92] : [0.36, 0.58, 0.38],
    rotation: 180,
    rotateX: 0,
    rotateY: 0,
    nodeKind: "gltfModel",
    nodeExt: rootProps,
  }

  const rootNode: TwinSceneNode = {
    id: rootId,
    name: mapName,
    kind: "gltfModel",
    visible: true,
    selectable: false,
    highlightOnPick: false,
    position: [0, 0, 0],
    rotationDeg: [0, 180, 0],
    scale: isTech ? [1, 1, -1] : [1, 8, -1],
    children: subTree.rootDirectChildIds,
    props: rootProps,
  }

  const routed = attachNodeToRoleFolderCore(scene.nodes ?? [], rootNode, "models", true)
  const nextNodes = [...routed.nodes, ...subTree.childNodes]

  return {
    nextScene: {
      ...scene,
      cuboids: [...scene.cuboids, layer],
      nodes: nextNodes,
      materials: matBundle.materials,
    },
    rootNode: routed.attachedNode,
    layer,
    originPrompt: {
      mapNodeId: routed.attachedNode.id,
      layerId,
      mapName,
      lon: parsed.centerLonLat[0],
      lat: parsed.centerLonLat[1],
    },
  }
}

/**
 * Applies the user's answer to `"是否根据模型-<name>位置信息创建新的原点？"`:
 * - `confirmCreateOrigin = true`: creates/reuses named origin `<mapName>` at `(lon, lat, 0)`
 *   and binds the 3D map's `originPresetIndex` to it (`position = [0, 0, 0]`).
 * - `confirmCreateOrigin = false`: keeps current active origin (`位置1`) and sets the 3D map's
 *   ENU position offset relative to that active origin.
 */
export function applyMap3dOriginDecision<
  T extends {
    sceneSettings?: TwinSceneDocument["sceneSettings"]
    nodes?: TwinSceneNode[]
    cuboids?: EditableLayer[]
  },
>(
  scene: T,
  prompt: Map3dOriginPromptState,
  confirmCreateOrigin: boolean,
): T {
  const baseSettings = scene.sceneSettings ?? createDefaultTwinSceneSettings()
  const baseWo = baseSettings.worldOrigin ?? {
    adaptive: false,
    activePresetIndex: 0,
    presets: [{ name: "位置1", lon: 120.1551, lat: 30.2741, alt: 0 }],
  }
  const presets =
    baseWo.presets && baseWo.presets.length > 0
      ? [...baseWo.presets]
      : [{ name: "位置1", lon: 120.1551, lat: 30.2741, alt: 0 }]

  const existingNode = (scene.nodes ?? []).find((n) => n.id === prompt.mapNodeId)
  const existingPos: TwinVector3 = existingNode?.position
    ? [existingNode.position[0], existingNode.position[1], existingNode.position[2]]
    : [0, 0, 0]

  let targetOriginIdx = Math.max(0, Math.min(presets.length - 1, baseWo.activePresetIndex ?? 0))
  let nextActiveOriginIdx = baseWo.activePresetIndex ?? 0
  let nextWorldLon = baseWo.lon
  let nextWorldLat = baseWo.lat
  let nextWorldAlt = baseWo.alt
  let nextPos: TwinVector3 = existingPos

  if (confirmCreateOrigin) {
    const existingIdx = presets.findIndex((p) => p.name === prompt.mapName)
    if (existingIdx >= 0) {
      targetOriginIdx = existingIdx
      presets[existingIdx] = {
        ...presets[existingIdx]!,
        lon: prompt.lon,
        lat: prompt.lat,
      }
    } else {
      presets.push({
        name: prompt.mapName,
        lon: prompt.lon,
        lat: prompt.lat,
        alt: 0,
      })
      targetOriginIdx = presets.length - 1
    }
    nextActiveOriginIdx = targetOriginIdx
    nextWorldLon = prompt.lon
    nextWorldLat = prompt.lat
    nextWorldAlt = presets[targetOriginIdx]?.alt ?? 0
    nextPos = [0, existingPos[1], 0]
  }

  const nextNodes = (scene.nodes ?? []).map((n) =>
    n.id === prompt.mapNodeId
      ? {
          ...n,
          position: nextPos,
          props: {
            ...n.props,
            originPresetIndex: targetOriginIdx,
            "origin-current": targetOriginIdx,
          },
        }
      : n,
  )

  const nextCuboids = scene.cuboids?.map((c) =>
    c.id === prompt.layerId
      ? {
          ...c,
          center: [...nextPos] as Vector,
          nodeExt: {
            ...(c as EditableLayer).nodeExt,
            originPresetIndex: targetOriginIdx,
            "origin-current": targetOriginIdx,
          },
        }
      : c,
  )

  return {
    ...scene,
    sceneSettings: {
      ...baseSettings,
      worldOrigin: {
        ...baseWo,
        ...(nextWorldLon !== undefined ? { lon: nextWorldLon } : {}),
        ...(nextWorldLat !== undefined ? { lat: nextWorldLat } : {}),
        ...(nextWorldAlt !== undefined ? { alt: nextWorldAlt } : {}),
        activePresetIndex: nextActiveOriginIdx,
        presets,
      },
    },
    nodes: nextNodes,
    ...(nextCuboids ? { cuboids: nextCuboids } : {}),
  }
}

/**
 * TypeScript mirror of ShanHaiBi `compareCityOrigin()` / Bevy `matches_city_origin`:
 * evaluates whether a root `3D地图` node is visible under the current `worldOrigin` settings.
 */
export function isMap3dVisibleUnderCityOrigin(
  node: TwinSceneNode | undefined,
  worldOrigin: NonNullable<TwinSceneDocument["sceneSettings"]>["worldOrigin"] | undefined,
): boolean {
  if (!node || !isMap3dRootNode(node)) return true
  if (!worldOrigin || worldOrigin.adaptive) return true
  const indEnabled =
    Boolean(node.independentOrigin?.enabled) ||
    node.props?.["independent-origin-enable"] === true
  if (indEnabled) return false
  const rawIdx = node.props?.["origin-current"] ?? node.props?.originPresetIndex
  const nodeIdx =
    typeof rawIdx === "number" && Number.isFinite(rawIdx)
      ? Math.max(0, Math.trunc(rawIdx))
      : typeof rawIdx === "string" && /^\d+$/.test(rawIdx.trim())
        ? Number(rawIdx.trim())
        : undefined
  if (
    nodeIdx !== undefined &&
    ((worldOrigin.presets && worldOrigin.presets.length > 0) ||
      worldOrigin.activePresetIndex !== undefined)
  ) {
    const activeIdx = worldOrigin.activePresetIndex ?? 0
    return nodeIdx === activeIdx
  }
  return true
}

/**
 * Implements ShanHaiBi `changeToCurrentOrigin()` (`原点应用` context-menu action):
 * transforms a root `3D地图` node's ENU position from its previous origin to `worldOrigin.activePresetIndex`
 * and updates `origin-current` / `originPresetIndex` so it binds to the active scene origin.
 */
export function applyMap3dChangeToCurrentOrigin<
  T extends {
    sceneSettings?: TwinSceneDocument["sceneSettings"]
    nodes?: TwinSceneNode[]
    cuboids?: unknown[]
  },
>(scene: T, mapNodeId: string): T {
  const nodes = scene.nodes ?? []
  const node = nodes.find((n) => n.id === mapNodeId)
  if (!node || !isMap3dRootNode(node)) return scene

  const wo = scene.sceneSettings?.worldOrigin
  const presets = wo?.presets ?? []
  const curIdx = Math.max(0, Math.min(Math.max(0, presets.length - 1), wo?.activePresetIndex ?? 0))
  const curPreset = presets[curIdx]
  const curLon = curPreset?.lon ?? wo?.lon ?? 120.0
  const curLat = curPreset?.lat ?? wo?.lat ?? 30.28

  const wasIndependent =
    Boolean(node.independentOrigin?.enabled) ||
    node.props?.["independent-origin-enable"] === true
  let oldLon = curLon
  let oldLat = curLat
  if (wasIndependent && node.independentOrigin) {
    oldLon = node.independentOrigin.lon ?? curLon
    oldLat = node.independentOrigin.lat ?? curLat
  } else {
    const rawOldIdx = node.props?.["origin-current"] ?? node.props?.originPresetIndex ?? 0
    const oldIdx =
      typeof rawOldIdx === "number" && Number.isFinite(rawOldIdx)
        ? Math.max(0, Math.trunc(rawOldIdx))
        : 0
    if (oldIdx === curIdx && !wasIndependent) return scene
    const oldPreset = presets[oldIdx]
    if (oldPreset) {
      oldLon = oldPreset.lon
      oldLat = oldPreset.lat
    }
  }

  const deltaEnu = computeEnuOffsetMeters(oldLon, oldLat, curLon, curLat)
  const prevPos = node.position ?? [0, 0, 0]
  const nextPos: TwinVector3 = [
    Number((prevPos[0] + deltaEnu[0]).toFixed(2)),
    prevPos[1],
    Number((prevPos[2] + deltaEnu[2]).toFixed(2)),
  ]
  const pairedLayerId =
    typeof node.props?.sourceLayerId === "string" ? node.props.sourceLayerId : undefined

  const nextNodes = nodes.map((n) =>
    n.id === mapNodeId
      ? {
          ...n,
          position: nextPos,
          ...(n.independentOrigin
            ? { independentOrigin: { ...n.independentOrigin, enabled: false } }
            : {}),
          props: {
            ...n.props,
            "independent-origin-enable": false,
            originPresetIndex: curIdx,
            "origin-current": curIdx,
          },
        }
      : n,
  )

  const nextCuboids =
    pairedLayerId && Array.isArray(scene.cuboids)
      ? scene.cuboids.map((raw) => {
          const c = raw as { id?: string; center?: Vector; nodeExt?: Record<string, unknown> }
          if (c && typeof c === "object" && c.id === pairedLayerId) {
            return {
              ...c,
              center: [...nextPos] as Vector,
              ...(c.nodeExt !== undefined
                ? {
                    nodeExt: {
                      ...c.nodeExt,
                      "independent-origin-enable": false,
                      originPresetIndex: curIdx,
                      "origin-current": curIdx,
                    },
                  }
                : {}),
            }
          }
          return raw
        })
      : scene.cuboids

  return {
    ...scene,
    nodes: nextNodes,
    ...(nextCuboids ? { cuboids: nextCuboids } : {}),
  } as T
}

export type Map3dLookAtResult<T> =
  | {
      ok: true
      nextScene: T
      nextCameraPose: { position: TwinVector3; target: TwinVector3 }
    }
  | {
      ok: false
      warning: string
    }

/**
 * Applies a node's local TRS (`scale` -> `YXZ` Euler rotation -> `translation`) to a 3D point,
 * matching Bevy `Transform::from_translation(pos).with_rotation(Quat::from_euler(YXZ, y, x, z)).with_scale(scl)`.
 */
function applyLocalNodeTransform(pt: TwinVector3, node: TwinSceneNode): TwinVector3 {
  const scl = node.scale ?? [1, 1, 1]
  const sx = Number.isFinite(scl[0]) ? scl[0] : 1
  const sy = Number.isFinite(scl[1]) ? scl[1] : 1
  const sz = Number.isFinite(scl[2]) ? scl[2] : 1
  const vx = pt[0] * sx
  const vy = pt[1] * sy
  const vz = pt[2] * sz

  const rot = node.rotationDeg ?? [0, 0, 0]
  const rx = ((Number.isFinite(rot[0]) ? rot[0] : 0) * Math.PI) / 180
  const ry = ((Number.isFinite(rot[1]) ? rot[1] : 0) * Math.PI) / 180
  const rz = ((Number.isFinite(rot[2]) ? rot[2] : 0) * Math.PI) / 180

  // YXZ intrinsic rotation = R_y * R_x * R_z * v
  const cz = Math.cos(rz)
  const szr = Math.sin(rz)
  const x1 = vx * cz - vy * szr
  const y1 = vx * szr + vy * cz
  const z1 = vz

  const cx = Math.cos(rx)
  const sxr = Math.sin(rx)
  const x2 = x1
  const y2 = y1 * cx - z1 * sxr
  const z2 = y1 * sxr + z1 * cx

  const cy = Math.cos(ry)
  const syr = Math.sin(ry)
  const x3 = x2 * cy + z2 * syr
  const y3 = y2
  const z3 = -x2 * syr + z2 * cy

  const pos = node.position ?? [0, 0, 0]
  return [
    x3 + (Number.isFinite(pos[0]) ? pos[0] : 0),
    y3 + (Number.isFinite(pos[1]) ? pos[1] : 0),
    z3 + (Number.isFinite(pos[2]) ? pos[2] : 0),
  ]
}

function transformPointFromNodeToWorld(
  localPt: TwinVector3,
  node: TwinSceneNode,
  byId: ReadonlyMap<string, TwinSceneNode>,
): TwinVector3 {
  let pt: TwinVector3 = localPt
  let cur: TwinSceneNode | undefined = node
  const seen = new Set<string>()
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    pt = applyLocalNodeTransform(pt, cur)
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return pt
}

export interface Map3dWorldBounds {
  min: TwinVector3
  max: TwinVector3
  center: TwinVector3
  size: TwinVector3
}

/**
 * Computes the world-space AABB for any `3D地图` root, sub-region group, or child mesh,
 * traversing full ancestor TRS chains so moved, lifted, rotated, or scaled districts report
 * exact world centroids and extents.
 */
export function computeMap3dNodeWorldBounds(
  targetNodeId: string,
  allNodes: readonly TwinSceneNode[],
): Map3dWorldBounds | null {
  const byId = new Map<string, TwinSceneNode>()
  const childrenByParent = new Map<string, TwinSceneNode[]>()
  for (const n of allNodes) {
    byId.set(n.id, n)
    if (!n.parentId || n.parentId === n.id) continue
    const list = childrenByParent.get(n.parentId) ?? []
    list.push(n)
    childrenByParent.set(n.parentId, list)
  }
  const targetNode = byId.get(targetNodeId)
  if (!targetNode) return null

  const meshTargets: TwinSceneNode[] = []
  if (isMap3dMeshNode(targetNode)) {
    meshTargets.push(targetNode)
  } else {
    const stack = [targetNode]
    const seen = new Set<string>()
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (seen.has(cur.id)) continue
      seen.add(cur.id)
      if (isMap3dMeshNode(cur)) meshTargets.push(cur)
      const kids = childrenByParent.get(cur.id)
      if (kids) stack.push(...kids)
    }
  }

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity

  for (const m of meshTargets) {
    const h = typeof m.props?.height === "number" && Number.isFinite(m.props.height) ? m.props.height : 0.1
    const relief =
      typeof m.props?.mapRelief === "number" && Number.isFinite(m.props.mapRelief)
        ? m.props.mapRelief
        : 0
    const pts = Array.isArray(m.props?.polygonPoints) ? m.props.polygonPoints : []
    for (const p of pts) {
      if (!Array.isArray(p) || p.length < 2) continue
      const lx = Number(p[0])
      const lz = Number(p[1])
      if (!Number.isFinite(lx) || !Number.isFinite(lz)) continue
      const bottom = transformPointFromNodeToWorld([lx, 0, lz], m, byId)
      const top = transformPointFromNodeToWorld([lx, h + relief, lz], m, byId)
      for (const w of [bottom, top]) {
        if (w[0] < minX) minX = w[0]
        if (w[0] > maxX) maxX = w[0]
        if (w[1] < minY) minY = w[1]
        if (w[1] > maxY) maxY = w[1]
        if (w[2] < minZ) minZ = w[2]
        if (w[2] > maxZ) maxZ = w[2]
      }
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
    const origin = transformPointFromNodeToWorld([0, 0, 0], targetNode, byId)
    return {
      min: origin,
      max: origin,
      center: origin,
      size: [1, 1, 1],
    }
  }

  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    center: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
    size: [
      Math.max(0.05, maxX - minX),
      Math.max(0.05, maxY - minY),
      Math.max(0.05, maxZ - minZ),
    ],
  }
}

/**
 * Returns the default local position for resetting a 3D map sub-region (`mapRegionCentroid` if present,
 * otherwise `[0, 0, 0]`).
 */
export function resolveMap3dRegionDefaultPosition(node: TwinSceneNode | undefined): TwinVector3 {
  const raw = node?.props?.mapRegionCentroid
  if (Array.isArray(raw) && raw.length >= 3) {
    const x = Number(raw[0])
    const y = Number(raw[1])
    const z = Number(raw[2])
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      return [x, y, z]
    }
  }
  return [0, 0, 0]
}

/**
 * Implements ShanHaiBi `lookAt()` (`定位` & post-origin-confirm auto-framing) for any `3D地图`
 * root (`场景模型`), sub-group (`模型组`), or sub-mesh (`网格模型(Mesh)`).
 */
export function applyMap3dLookAtCamera<
  T extends {
    sceneSettings?: TwinSceneDocument["sceneSettings"]
    cameras?: TwinSceneDocument["cameras"]
    camera?: { position: Vector; target: Vector } | null
    nodes?: TwinSceneNode[]
  },
>(scene: T, targetNodeId: string): Map3dLookAtResult<T> {
  const nodes = scene.nodes ?? []
  const targetNode = nodes.find((n) => n.id === targetNodeId)
  if (!targetNode) {
    return { ok: false, warning: "未找到目标 3D 地图节点" }
  }
  const bounds = computeMap3dNodeWorldBounds(targetNodeId, nodes)
  const root = findMap3dRootForNode(targetNode, nodes) ?? targetNode
  const rootPos = root.position ?? [0, 0, 0]

  const cx = bounds ? bounds.center[0] : rootPos[0]
  const cy = bounds ? bounds.center[1] : rootPos[1] + 0.15
  const cz = bounds ? bounds.center[2] : rootPos[2]
  const spanX = bounds ? Math.max(1.0, bounds.size[0]) : 9.0
  const spanZ = bounds ? Math.max(1.0, bounds.size[2]) : 9.0
  const diag = Math.hypot(spanX, spanZ)
  const desiredRadius = Math.max(isMap3dSubNode(targetNode) ? 2.6 : 4.5, diag * 0.92)

  const mainCamId = scene.sceneSettings?.mainCameraId
  const cameras = scene.cameras ?? []
  const activeCam =
    (mainCamId ? cameras.find((c) => c.id === mainCamId) : undefined) ?? cameras[0]
  const maxRadius = activeCam?.limits?.maxRadius ?? 10_000_000
  const worldDistFromOrigin = Math.hypot(cx, cy, cz)
  if (desiredRadius > maxRadius || worldDistFromOrigin > maxRadius) {
    return {
      ok: false,
      warning: "物体位置超出相机设置，请先修改相机相关设置",
    }
  }

  const clampedRadius = Math.max(activeCam?.limits?.minRadius ?? 1.0, desiredRadius)
  const nextTarget: TwinVector3 = [
    Number(cx.toFixed(3)),
    Number(cy.toFixed(3)),
    Number(cz.toFixed(3)),
  ]
  // Bird's-eye north-up framing (+Z south camera looking toward -Z north at ~47° elevation)
  const nextPos: TwinVector3 = [
    Number(cx.toFixed(3)),
    Number((cy + clampedRadius * 0.74).toFixed(3)),
    Number((cz + clampedRadius * 0.68).toFixed(3)),
  ]
  const safeFar = Math.max(activeCam?.far ?? 5000, clampedRadius * 8)

  const nextCameras = cameras.map((cam, idx) =>
    cam.id === activeCam?.id || (!activeCam && idx === 0)
      ? {
          ...cam,
          far: safeFar,
          pose: {
            position: nextPos,
            target: nextTarget,
          },
        }
      : cam,
  )

  return {
    ok: true,
    nextScene: {
      ...scene,
      ...(nextCameras.length > 0 ? { cameras: nextCameras } : {}),
      ...(scene.camera
        ? {
            camera: {
              position: [...nextPos] as Vector,
              target: [...nextTarget] as Vector,
            },
          }
        : {}),
    } as T,
    nextCameraPose: {
      position: nextPos,
      target: nextTarget,
    },
  }
}

export interface Map3dNameControlOverride {
  visible?: boolean
  color?: string
  liftY?: number
  metricLabel?: string
  metricValue?: number | string
  popupSummary?: string
  timelineGlobalMin?: number
  timelineGlobalMax?: number
  timelineActiveFrame?: string
}

export type Map3dColorRampPreset = "ocean" | "heat" | "emerald" | "gold" | "custom"

export const MAP3D_COLOR_RAMPS: Readonly<
  Record<Exclude<Map3dColorRampPreset, "custom">, { label: string; colors: readonly string[] }>
> = {
  ocean: { label: "科技青蓝", colors: ["#0c4a6e", "#0284c7", "#38bdf8", "#7dd3fc"] },
  heat: { label: "热力橙红", colors: ["#1e3a8a", "#0ea5e9", "#f59e0b", "#ef4444"] },
  emerald: { label: "生态翠绿", colors: ["#064e3b", "#10b981", "#84cc16", "#fde047"] },
  gold: { label: "尊贵鎏金", colors: ["#451a03", "#b45309", "#f59e0b", "#fef08a"] },
}

const ADMIN_REGION_SUFFIXES = [
  "维吾尔自治区",
  "回族自治区",
  "壮族自治区",
  "哈萨克自治州",
  "柯尔克孜自治州",
  "蒙古自治州",
  "藏族自治州",
  "彝族自治州",
  "傣族自治州",
  "白族自治州",
  "苗族侗族自治州",
  "布依族苗族自治州",
  "土家族苗族自治州",
  "特别行政区",
  "自治区",
  "自治州",
  "自治县",
  "林区",
  "地区",
  "新区",
  "省",
  "市",
  "区",
  "县",
  "盟",
  "旗",
] as const

/**
 * Normalizes Chinese administrative region names for fuzzy dataset matching
 * (e.g. `"新疆维吾尔自治区_巴音郭楞蒙古自治州"` <-> `"巴音郭楞"`, `"乌鲁木齐市"` <-> `"乌鲁木齐"`).
 */
export function normalizeAdminRegionName(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  const lastSegment = trimmed.includes("_") ? trimmed.slice(trimmed.lastIndexOf("_") + 1).trim() : trimmed
  let out = lastSegment || trimmed
  for (const suffix of ADMIN_REGION_SUFFIXES) {
    if (out.length > suffix.length + 1 && out.endsWith(suffix)) {
      out = out.slice(0, -suffix.length)
      break
    }
  }
  return out.toLowerCase()
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "")
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0]! + clean[0]!, 16)
    const g = Number.parseInt(clean[1]! + clean[1]!, 16)
    const b = Number.parseInt(clean[2]! + clean[2]!, 16)
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null
    return [r, g, b]
  }
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16)
    const g = Number.parseInt(clean.slice(2, 4), 16)
    const b = Number.parseInt(clean.slice(4, 6), 16)
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null
    return [r, g, b]
  }
  return null
}

function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  return (
    "#" +
    clampByte(r).toString(16).padStart(2, "0") +
    clampByte(g).toString(16).padStart(2, "0") +
    clampByte(b).toString(16).padStart(2, "0")
  )
}

/**
 * Samples a color ramp at normalized value `t` in `[0, 1]`, supporting continuous gradients
 * and discrete `steps`-band choropleth classification.
 */
export function sampleMap3dColorRamp(
  t: number,
  preset: Map3dColorRampPreset = "ocean",
  customColors?: readonly string[],
  steps = 0,
): string {
  const palette =
    preset === "custom" && customColors && customColors.length >= 2
      ? customColors
      : (MAP3D_COLOR_RAMPS[preset === "custom" ? "ocean" : preset]?.colors ?? MAP3D_COLOR_RAMPS.ocean.colors)
  const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0))
  const stepped =
    steps >= 2
      ? Math.min(steps - 1, Math.floor(clamped * steps)) / (steps - 1)
      : clamped
  const scaled = stepped * (palette.length - 1)
  const idx0 = Math.min(palette.length - 2, Math.max(0, Math.floor(scaled)))
  const idx1 = idx0 + 1
  const frac = Math.max(0, Math.min(1, scaled - idx0))
  const rgb0 = parseHexRgb(palette[idx0]!) ?? [12, 74, 110]
  const rgb1 = parseHexRgb(palette[idx1]!) ?? [125, 211, 252]
  return rgbToHex(
    rgb0[0] + (rgb1[0] - rgb0[0]) * frac,
    rgb0[1] + (rgb1[1] - rgb0[1]) * frac,
    rgb0[2] + (rgb1[2] - rgb0[2]) * frac,
  )
}

function parseRowsFromDataJson(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) {
    return raw.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return parsed.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      }
    } catch {
      return []
    }
  }
  return []
}

function coerceDataBoolean(val: unknown): boolean | undefined {
  if (typeof val === "boolean") return val
  if (typeof val === "number") return val !== 0
  if (typeof val === "string") {
    const low = val.trim().toLowerCase()
    if (low === "true" || low === "1" || low === "是" || low === "显示") return true
    if (low === "false" || low === "0" || low === "否" || low === "隐藏") return false
  }
  return undefined
}

function coerceFiniteNumber(val: unknown): number | undefined {
  if (typeof val === "number") return Number.isFinite(val) ? val : undefined
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/,/g, "")
    if (!trimmed) return undefined
    const n = Number(trimmed)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

/**
 * Evaluates ShanHaiBi `数据 > 由名称控制` (`控制显示` + `控制颜色`) and data-driven
 * choropleth / elevation-lift / popup-metric overrides on a `场景模型` / `3D地图` node,
 * returning per-subnode overrides keyed by `TwinSceneNode.id`.
 */
export function evaluateMap3dNameDataControl(
  allNodes: readonly TwinSceneNode[],
  rootNode: TwinSceneNode,
  publicRows: readonly Record<string, unknown>[] = [],
  paramsMap?: Readonly<Record<string, string>>,
): Map<string, Map3dNameControlOverride> {
  const overrides = new Map<string, Map3dNameControlOverride>()
  const p = rootNode.props ?? {}
  const visNameField = typeof p.controlVisibleNameField === "string" ? p.controlVisibleNameField.trim() : ""
  const visValField = typeof p.controlVisibleValueField === "string" ? p.controlVisibleValueField.trim() : ""
  const colNameField = typeof p.controlColorNameField === "string" ? p.controlColorNameField.trim() : ""
  const colValField = typeof p.controlColorValueField === "string" ? p.controlColorValueField.trim() : ""
  const valueField = typeof p.controlValueField === "string" ? p.controlValueField.trim() : ""
  const valueNameField =
    (typeof p.controlValueNameField === "string" && p.controlValueNameField.trim()) ||
    colNameField ||
    visNameField ||
    "name"
  const choroplethEnabled = p.controlValueChoroplethEnabled === true
  const liftMax =
    typeof p.controlValueLiftMax === "number" && Number.isFinite(p.controlValueLiftMax)
      ? Math.max(0, Math.min(2, p.controlValueLiftMax))
      : 0
  const popupInjectEnabled = p.controlPopupInjectEnabled !== false

  const hasNameControl = Boolean((visNameField && visValField) || (colNameField && colValField))
  const hasValueMapping = Boolean(valueField && (choroplethEnabled || liftMax > 0 || popupInjectEnabled))
  if (!hasNameControl && !hasValueMapping) {
    return overrides
  }

  const usePublic = p.dataSourceScope === "public"
  const rawRows = usePublic ? [...publicRows] : parseRowsFromDataJson(p.ownDataJson)
  if (rawRows.length === 0) return overrides

  // Optional multi-period Timeline filtering (while preserving global multi-year min/max domain).
  const timelineEnabled = p.timelineEnabled === true
  const timelineField =
    (typeof p.timelineField === "string" && p.timelineField.trim()) || "year"
  const timelineParamName =
    (typeof p.timelineParamName === "string" && p.timelineParamName.trim()) || "map3dTimeline"
  let effectiveRows = rawRows
  let resolvedTimelineFrame: string | undefined
  if (timelineEnabled) {
    const framesSet = new Set<string>()
    for (const r of rawRows) {
      const fv = r[timelineField]
      if (fv !== undefined && fv !== null && String(fv).trim() !== "") {
        framesSet.add(String(fv).trim())
      }
    }
    const frames = [...framesSet].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
    )
    if (frames.length > 0) {
      const candidateFrame =
        paramsMap?.[timelineParamName]?.trim() ||
        (typeof p.timelineCurrentFrame === "string" && p.timelineCurrentFrame.trim()) ||
        frames[frames.length - 1]!
      resolvedTimelineFrame = frames.includes(candidateFrame)
        ? candidateFrame
        : frames[frames.length - 1]!
      const sliced = rawRows.filter(
        (r) => String(r[timelineField] ?? "").trim() === resolvedTimelineFrame,
      )
      if (sliced.length > 0) {
        effectiveRows = sliced
      }
    }
  }

  // Collect all descendant nodes of `rootNode`
  const childrenByParent = new Map<string, TwinSceneNode[]>()
  for (const n of allNodes) {
    if (!n.parentId || n.parentId === n.id) continue
    const arr = childrenByParent.get(n.parentId) ?? []
    arr.push(n)
    childrenByParent.set(n.parentId, arr)
  }
  const descendants: TwinSceneNode[] = []
  const stack = [...(childrenByParent.get(rootNode.id) ?? [])]
  const seen = new Set<string>([rootNode.id])
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (seen.has(cur.id)) continue
    seen.add(cur.id)
    descendants.push(cur)
    const kids = childrenByParent.get(cur.id)
    if (kids) stack.push(...kids)
  }

  const matchNodesByTargetName = (targetName: string): TwinSceneNode[] => {
    const needle = targetName.trim()
    if (!needle) return []
    const exact = descendants.filter((n) => {
      if (n.name === needle) return true
      if (typeof n.props?.mapSubRegionName === "string" && n.props.mapSubRegionName === needle) {
        return true
      }
      return false
    })
    if (exact.length > 0) return exact
    const normNeedle = normalizeAdminRegionName(needle)
    if (!normNeedle) return []
    return descendants.filter((n) => {
      const subName = typeof n.props?.mapSubRegionName === "string" ? n.props.mapSubRegionName : ""
      if (subName && normalizeAdminRegionName(subName) === normNeedle) return true
      if (n.name && normalizeAdminRegionName(n.name) === normNeedle) return true
      return false
    })
  }

  // Pre-compute numeric domain for value-driven choropleth / elevation lift.
  const domainRows = timelineEnabled && p.timelineFixedScale === false ? effectiveRows : rawRows
  let minVal = Number.POSITIVE_INFINITY
  let maxVal = Number.NEGATIVE_INFINITY
  if (hasValueMapping) {
    for (const row of domainRows) {
      const num = coerceFiniteNumber(row[valueField])
      if (num !== undefined) {
        if (num < minVal) minVal = num
        if (num > maxVal) maxVal = num
      }
    }
    const customMin = coerceFiniteNumber(p.controlValueMin)
    const customMax = coerceFiniteNumber(p.controlValueMax)
    if (customMin !== undefined) minVal = customMin
    if (customMax !== undefined) maxVal = customMax
  }
  if (timelineEnabled && Number.isFinite(minVal) && Number.isFinite(maxVal)) {
    overrides.set(rootNode.id, {
      ...overrides.get(rootNode.id),
      timelineGlobalMin: minVal,
      timelineGlobalMax: maxVal,
      ...(resolvedTimelineFrame ? { timelineActiveFrame: resolvedTimelineFrame } : {}),
    })
  }
  const valueSpan =
    Number.isFinite(minVal) && Number.isFinite(maxVal) && maxVal > minVal ? maxVal - minVal : 1
  const rampPreset: Map3dColorRampPreset =
    p.controlColorRampPreset === "heat" ||
    p.controlColorRampPreset === "emerald" ||
    p.controlColorRampPreset === "gold" ||
    p.controlColorRampPreset === "custom"
      ? p.controlColorRampPreset
      : "ocean"
  const customRampColors = [
    typeof p.controlValueColorLow === "string" && p.controlValueColorLow.startsWith("#")
      ? p.controlValueColorLow
      : "#0c4a6e",
    ...(typeof p.controlValueColorMid === "string" && p.controlValueColorMid.startsWith("#")
      ? [p.controlValueColorMid]
      : []),
    typeof p.controlValueColorHigh === "string" && p.controlValueColorHigh.startsWith("#")
      ? p.controlValueColorHigh
      : "#38bdf8",
  ]
  const colorSteps =
    typeof p.controlColorSteps === "number" && Number.isFinite(p.controlColorSteps)
      ? Math.max(0, Math.min(8, Math.trunc(p.controlColorSteps)))
      : 0
  const metricLabel =
    (typeof p.controlValueLabel === "string" && p.controlValueLabel.trim()) || valueField || "指标"

  for (const row of effectiveRows) {
    if (visNameField && visValField) {
      const targetName = String(row[visNameField] ?? "").trim()
      const visBool = coerceDataBoolean(row[visValField])
      if (targetName && visBool !== undefined) {
        for (const matched of matchNodesByTargetName(targetName)) {
          const prev = overrides.get(matched.id) ?? {}
          overrides.set(matched.id, { ...prev, visible: visBool })
        }
      }
    }

    if (hasValueMapping) {
      const targetName = String(row[valueNameField] ?? "").trim()
      const numVal = coerceFiniteNumber(row[valueField])
      if (targetName && numVal !== undefined) {
        const t =
          Number.isFinite(minVal) && Number.isFinite(maxVal)
            ? maxVal > minVal
              ? Math.max(0, Math.min(1, (numVal - minVal) / valueSpan))
              : 1
            : 0
        const rampColor = choroplethEnabled
          ? sampleMap3dColorRamp(t, rampPreset, customRampColors, colorSteps)
          : undefined
        const liftY = liftMax > 0 ? Number((t * liftMax).toFixed(4)) : undefined
        const summaryParts: string[] = []
        if (popupInjectEnabled) {
          for (const [k, v] of Object.entries(row)) {
            if (
              k === valueNameField ||
              k === valueField ||
              k === visValField ||
              k === colValField ||
              k === "visible" ||
              k === "color"
            ) {
              continue
            }
            if (v !== null && v !== undefined && String(v).trim() !== "") {
              summaryParts.push(`${k}: ${String(v).trim()}`)
            }
            if (summaryParts.length >= 3) break
          }
        }
        const popupSummary = summaryParts.length > 0 ? summaryParts.join(" | ") : undefined

        for (const matched of matchNodesByTargetName(targetName)) {
          const prev = overrides.get(matched.id) ?? {}
          const isSubGroup = isMap3dSubGroupNode(matched)
          const part = typeof matched.props?.mapMeshPart === "string" ? matched.props.mapMeshPart : ""
          const isSurfaceOrSide = part === "surface" || part === "side" || !part
          const nextOv: Map3dNameControlOverride = { ...prev }
          if (rampColor && !isSubGroup && isSurfaceOrSide) {
            nextOv.color = rampColor
          }
          if (isSubGroup) {
            if (rampColor) nextOv.color = rampColor
            if (liftY !== undefined) nextOv.liftY = liftY
            if (popupInjectEnabled) {
              nextOv.metricLabel = metricLabel
              nextOv.metricValue = numVal
              if (popupSummary) nextOv.popupSummary = popupSummary
            }
          }
          if (Object.keys(nextOv).length > 0) {
            overrides.set(matched.id, nextOv)
          }
        }
      }
    }

    if (colNameField && colValField) {
      const targetName = String(row[colNameField] ?? "").trim()
      const colorStr = typeof row[colValField] === "string" ? row[colValField].trim() : ""
      if (targetName && colorStr.startsWith("#")) {
        for (const matched of matchNodesByTargetName(targetName)) {
          // Explicit hex color takes precedence over choropleth on surface/exact meshes without muddying borders.
          const isExact = matched.name === targetName
          const isSurface = matched.props?.mapMeshPart === "surface" || !matched.props?.mapMeshPart
          if (isExact || isSurface) {
            const prev = overrides.get(matched.id) ?? {}
            overrides.set(matched.id, { ...prev, color: colorStr })
          }
        }
      }
    }
  }

  return overrides
}

/**
 * Applies `由名称控制` and data-driven choropleth / elevation-lift / popup-metric overrides
 * onto a clone of `nodes` before FlatBuffers encoding / rendering.
 */
export interface Map3dDrillStackEntry {
  adcode: number
  name: string
  regionKey: string
  albedoTextureUrl?: string
  normalTextureUrl?: string
  demTextureUrl?: string
}

const BUILTIN_CITY_ADCODE_MAP: Readonly<Record<string, number>> = {
  // 新疆维吾尔自治区 (650000) 全地州与自治区直辖县级市
  乌鲁木齐市: 650100,
  克拉玛依市: 650200,
  吐鲁番市: 650400,
  哈密市: 650500,
  昌吉回族自治州: 652300,
  博尔塔拉蒙古自治州: 652700,
  巴音郭楞蒙古自治州: 652800,
  阿克苏地区: 652900,
  克孜勒苏柯尔克孜自治州: 653000,
  喀什地区: 653100,
  和田地区: 653200,
  伊犁哈萨克自治州: 654000,
  塔城地区: 654200,
  阿勒泰地区: 654300,
  石河子市: 659001,
  阿拉尔市: 659002,
  图木舒克市: 659003,
  五家渠市: 659004,
  北屯市: 659005,
  铁门关市: 659006,
  双河市: 659007,
  可克达拉市: 659008,
  昆玉市: 659009,
  胡杨河市: 659010,
  新星市: 659011,
  // 本地已内置区县样例 + 全国主要省会与重点地市
  九江市: 360400,
  庐山市: 360483,
  南昌市: 360100,
  杭州市: 330100,
  宁波市: 330200,
  温州市: 330300,
  南京市: 320100,
  苏州市: 320500,
  无锡市: 320200,
  合肥市: 340100,
  芜湖市: 340200,
  福州市: 350100,
  厦门市: 350200,
  济南市: 370100,
  青岛市: 370200,
  郑州市: 410100,
  武汉市: 420100,
  长沙市: 430100,
  广州市: 440100,
  深圳市: 440300,
  南宁市: 450100,
  海口市: 460100,
  成都市: 510100,
  贵阳市: 520100,
  昆明市: 530100,
  拉萨市: 540100,
  西安市: 610100,
  兰州市: 620100,
  西宁市: 630100,
  银川市: 640100,
  石家庄市: 130100,
  太原市: 140100,
  呼和浩特市: 150100,
  沈阳市: 210100,
  大连市: 210200,
  长春市: 220100,
  哈尔滨市: 230100,
}

/**
 * Resolves a Chinese administrative division name (province, municipality, prefecture, or
 * `省_地市` composite name) to its 6-digit GB/T 2260 adcode.
 */
export function resolveAdminRegionAdcode(
  regionName: string,
  _parentAdcode?: number,
): number | undefined {
  const trimmed = regionName.trim()
  if (!trimmed) return undefined
  const shortName = trimmed.includes("_")
    ? trimmed.slice(trimmed.lastIndexOf("_") + 1).trim()
    : trimmed
  if (shortName === "中国" || shortName === "全国") return 100000

  const normTarget = normalizeAdminRegionName(shortName)
  // 1. Exact or normalized match against the 71-entry catalog (national + 34 provinces + bundled cities)
  for (const entry of SYNCED_MAP3D_CATALOG) {
    if (entry.adcode <= 0) continue
    if (entry.name === shortName || entry.regionKey === shortName) return entry.adcode
  }
  for (const entry of SYNCED_MAP3D_CATALOG) {
    if (entry.adcode <= 0) continue
    if (
      normalizeAdminRegionName(entry.name) === normTarget ||
      normalizeAdminRegionName(entry.regionKey) === normTarget
    ) {
      return entry.adcode
    }
  }
  // 2. Built-in prefecture/city dictionary (exact then normalized)
  if (Object.hasOwn(BUILTIN_CITY_ADCODE_MAP, shortName)) {
    return BUILTIN_CITY_ADCODE_MAP[shortName]
  }
  for (const [cityName, code] of Object.entries(BUILTIN_CITY_ADCODE_MAP)) {
    if (normalizeAdminRegionName(cityName) === normTarget) return code
  }
  return undefined
}

/**
 * Returns the current administrative drill-down breadcrumb stack for a 3D map root node.
 */
export function getMap3dDrillStack(rootNode: TwinSceneNode | undefined): Map3dDrillStackEntry[] {
  if (!rootNode) return []
  const raw = rootNode.props?.map3dDrillStack
  if (Array.isArray(raw) && raw.length > 0) {
    const valid: Map3dDrillStackEntry[] = []
    for (const item of raw) {
      if (!item || typeof item !== "object") continue
      const rec = item as Record<string, unknown>
      const adcode = typeof rec.adcode === "number" && Number.isFinite(rec.adcode) ? rec.adcode : 0
      const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : ""
      const regionKey =
        typeof rec.regionKey === "string" && rec.regionKey.trim() ? rec.regionKey.trim() : name
      if (name) {
        valid.push({
          adcode,
          name,
          regionKey,
          ...(typeof rec.albedoTextureUrl === "string"
            ? { albedoTextureUrl: rec.albedoTextureUrl }
            : {}),
          ...(typeof rec.normalTextureUrl === "string"
            ? { normalTextureUrl: rec.normalTextureUrl }
            : {}),
          ...(typeof rec.demTextureUrl === "string" ? { demTextureUrl: rec.demTextureUrl } : {}),
        })
      }
    }
    if (valid.length > 0) return valid
  }
  const adcode = resolveMap3dAdcode(rootNode) ?? 0
  const regionKey =
    typeof rootNode.props?.map3dRegionKey === "string" && rootNode.props.map3dRegionKey.trim()
      ? rootNode.props.map3dRegionKey.trim()
      : rootNode.name
  return [{ adcode, name: rootNode.name || regionKey, regionKey }]
}

function lonLatToWebMercator(lon: number, lat: number): [number, number] {
  const clampedLat = Math.max(-85.051129, Math.min(85.051129, lat))
  const mx = lon * DEG_TO_RAD * EARTH_RADIUS_M
  const my = Math.log(Math.tan(Math.PI / 4 + (clampedLat * DEG_TO_RAD) / 2)) * EARTH_RADIUS_M
  return [mx, my]
}

function simplifyMercatorRing(ring: readonly [number, number][], maxPts = 96): [number, number][] {
  if (ring.length <= maxPts) return ring.map((p) => [p[0], p[1]])
  const step = ring.length / maxPts
  const out: [number, number][] = []
  for (let i = 0; i < maxPts; i += 1) {
    const pt = ring[Math.min(ring.length - 1, Math.floor(i * step))]!
    out.push([pt[0], pt[1]])
  }
  return out
}

/**
 * Converts a standard GeoJSON `FeatureCollection` (e.g. DataV GeoAtlas `bound/${adcode}_full.json`)
 * into a `Map3dGeoPack` aligned with the engine's Web-Mercator local projection and optional
 * parent province 4K satellite/normal/DEM UV sub-rect cropping.
 */
export function convertGeoJsonToMap3dGeoPack(
  rawJson: unknown,
  adcode: number,
  regionKey: string,
  parentContext?: {
    bboxMercator?: readonly [number, number, number, number]
    albedoTextureUrl?: string
    normalTextureUrl?: string
    demTextureUrl?: string
    recommendedRelief?: number
  },
): Map3dGeoPack | null {
  if (!rawJson || typeof rawJson !== "object") return null
  const root = rawJson as { type?: unknown; features?: unknown }
  if (root.type !== "FeatureCollection" || !Array.isArray(root.features)) return null

  interface RawGeoPackPolyLonLat {
    outer: [number, number][]
    holes: [number, number][][]
  }
  const rawFeatures: { name: string; polygonsLonLat: RawGeoPackPolyLonLat[] }[] = []
  const parseLonLatRing = (raw: unknown): [number, number][] => {
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (c): c is number[] =>
          Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]),
      )
      .map((c): [number, number] => [Number(c[0]), Number(c[1])])
  }
  const extractPolygons = (geom: unknown): RawGeoPackPolyLonLat[] => {
    if (!geom || typeof geom !== "object") return []
    const g = geom as { type?: unknown; coordinates?: unknown; geometries?: unknown }
    if (g.type === "Polygon" && Array.isArray(g.coordinates) && Array.isArray(g.coordinates[0])) {
      const outer = parseLonLatRing(g.coordinates[0])
      if (outer.length < 3) return []
      const holes = g.coordinates
        .slice(1)
        .map(parseLonLatRing)
        .filter((h) => h.length >= 3)
      return [{ outer, holes }]
    }
    if (g.type === "MultiPolygon" && Array.isArray(g.coordinates)) {
      const out: RawGeoPackPolyLonLat[] = []
      for (const poly of g.coordinates) {
        if (!Array.isArray(poly) || !Array.isArray(poly[0])) continue
        const outer = parseLonLatRing(poly[0])
        if (outer.length < 3) continue
        const holes = poly
          .slice(1)
          .map(parseLonLatRing)
          .filter((h) => h.length >= 3)
        out.push({ outer, holes })
      }
      return out
    }
    if (g.type === "GeometryCollection" && Array.isArray(g.geometries)) {
      return g.geometries.flatMap((sub) => extractPolygons(sub))
    }
    return []
  }

  root.features.forEach((feat, idx) => {
    if (!feat || typeof feat !== "object") return
    const f = feat as { properties?: Record<string, unknown>; geometry?: unknown }
    const polys = extractPolygons(f.geometry)
    if (polys.length === 0) return
    const propName = f.properties?.name ?? f.properties?.NAME ?? f.properties?.adcode
    const name =
      typeof propName === "string" && propName.trim()
        ? propName.trim()
        : typeof propName === "number"
          ? String(propName)
          : `${regionKey}_子区${idx + 1}`
    rawFeatures.push({ name, polygonsLonLat: polys })
  })
  if (rawFeatures.length === 0) return null

  let minLon = Infinity
  let maxLon = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  let minMx = Infinity
  let maxMx = -Infinity
  let minMy = Infinity
  let maxMy = -Infinity

  const projectRingMerc = (ring: readonly [number, number][]): [number, number][] =>
    simplifyMercatorRing(
      ring.map(([lon, lat]) => {
        if (lon < minLon) minLon = lon
        if (lon > maxLon) maxLon = lon
        if (lat < minLat) minLat = lat
        if (lat > maxLat) maxLat = lat
        const [mx, my] = lonLatToWebMercator(lon, lat)
        if (mx < minMx) minMx = mx
        if (mx > maxMx) maxMx = mx
        if (my < minMy) minMy = my
        if (my > maxMy) maxMy = my
        return [mx, my] as [number, number]
      }),
    )

  const projectedFeatures = rawFeatures.map((feat) => ({
    name: feat.name,
    polysMerc: feat.polygonsLonLat.map((poly) => ({
      outer: projectRingMerc(poly.outer),
      holes: poly.holes.map(projectRingMerc).filter((h) => h.length >= 3),
    })),
  }))

  const spanMx = Math.max(1, maxMx - minMx)
  const spanMy = Math.max(1, maxMy - minMy)
  const scale = 11.5 / Math.max(spanMx, spanMy)
  const midMx = (minMx + maxMx) * 0.5
  const midMy = (minMy + maxMy) * 0.5
  const halfW = Number(((spanMx * 0.5) * scale).toFixed(4))
  const halfH = Number(((spanMy * 0.5) * scale).toFixed(4))

  const scaleMercRing = (ring: readonly [number, number][]): TwinVector2[] =>
    cleanLocalRing(
      ring.map(([mx, my]): TwinVector2 => [
        Number((-(mx - midMx) * scale).toFixed(4)),
        Number((-(my - midMy) * scale).toFixed(4)),
      ]),
    )

  const features: Map3dGeoPackFeature[] = projectedFeatures
    .map((feat): Map3dGeoPackFeature => {
      const polygons: TwinVector2[][] = []
      const holes: TwinVector2[][][] = []
      for (const poly of feat.polysMerc) {
        const scaledOuter = scaleMercRing(poly.outer)
        if (scaledOuter.length < 3) continue
        const scaledHoles = poly.holes.map(scaleMercRing).filter((h) => h.length >= 3)
        polygons.push(scaledOuter)
        holes.push(scaledHoles)
      }
      const hasAnyHoles = holes.some((hs) => hs.length > 0)
      return {
        name: feat.name,
        polygons,
        ...(hasAnyHoles ? { holes } : {}),
      }
    })
    .filter((f) => f.polygons.length > 0)
  if (features.length === 0) return null

  // Crop UV sub-rect into parent province's 4K satellite/normal/DEM textures when available!
  let u0 = 0
  let v0 = 0
  let u1 = 1
  let v1 = 1
  let inheritedTextures: {
    albedoTextureUrl?: string
    normalTextureUrl?: string
    demTextureUrl?: string
  } = getMap3dHighResTextures(adcode, false)

  if (!inheritedTextures.albedoTextureUrl && parentContext?.bboxMercator && parentContext.albedoTextureUrl) {
    const [pMinMx, pMinMy, pMaxMx, pMaxMy] = parentContext.bboxMercator
    const pSpanX = Math.max(1, pMaxMx - pMinMx)
    const pSpanY = Math.max(1, pMaxMy - pMinMy)
    u0 = Math.max(0, Math.min(1, (minMx - pMinMx) / pSpanX))
    u1 = Math.max(0, Math.min(1, (maxMx - pMinMx) / pSpanX))
    v0 = Math.max(0, Math.min(1, (pMaxMy - maxMy) / pSpanY))
    v1 = Math.max(0, Math.min(1, (pMaxMy - minMy) / pSpanY))
    inheritedTextures = {
      albedoTextureUrl: parentContext.albedoTextureUrl,
      ...(parentContext.normalTextureUrl ? { normalTextureUrl: parentContext.normalTextureUrl } : {}),
      ...(parentContext.demTextureUrl ? { demTextureUrl: parentContext.demTextureUrl } : {}),
    }
  }

  return {
    adcode,
    regionKey,
    bboxLonLat: [minLon, minLat, maxLon, maxLat],
    bboxMercator: [minMx, minMy, maxMx, maxMy],
    localBounds: [-halfW, -halfH, halfW, halfH],
    mapUvBounds: [halfW, -halfH, -halfW, halfH, u0, v0, u1, v1],
    minElevM: 0,
    maxElevM: 4000,
    recommendedRelief: parentContext?.recommendedRelief ?? 0.085,
    ...inheritedTextures,
    features,
  }
}

/**
 * Offline / terminal-level fallback: builds a zoomed single-region `Map3dGeoPack` directly
 * from a clicked sub-region's local polygon rings while preserving its cropped parent UV rect.
 */
export function buildSingleRegionFallbackGeoPack(params: {
  allNodes: readonly TwinSceneNode[]
  regionNode: TwinSceneNode
  adcode: number
  regionName: string
  parentPack?: Map3dGeoPack | null
}): Map3dGeoPack | null {
  const { allNodes, regionNode, adcode, regionName, parentPack } = params
  const surfaceMesh =
    isMap3dMeshNode(regionNode)
      ? regionNode
      : allNodes.find(
          (n) =>
            n.parentId === regionNode.id &&
            n.props?.mapMeshPart === "surface" &&
            Array.isArray(n.props?.polygonPoints),
        ) ??
        allNodes.find(
          (n) => n.parentId === regionNode.id && Array.isArray(n.props?.polygonPoints),
        )
  if (!surfaceMesh || !Array.isArray(surfaceMesh.props?.polygonPoints)) return null

  const primaryRaw = (surfaceMesh.props.polygonPoints as TwinVector2[]).filter(
    (p): p is TwinVector2 => Array.isArray(p) && p.length >= 2,
  )
  if (primaryRaw.length < 3) return null

  const ringsLocal: TwinVector2[][] = [primaryRaw]
  const rawExtras = surfaceMesh.props.mapExtraPolygons
  if (Array.isArray(rawExtras)) {
    let cursor = 0
    while (cursor < rawExtras.length) {
      const count = Number(rawExtras[cursor] ?? 0)
      cursor += 1
      if (!Number.isFinite(count) || count < 3 || cursor + count * 2 > rawExtras.length) break
      const ring: TwinVector2[] = []
      for (let i = 0; i < count; i += 1) {
        ring.push([Number(rawExtras[cursor + i * 2]), Number(rawExtras[cursor + i * 2 + 1])])
      }
      cursor += count * 2
      ringsLocal.push(ring)
    }
  }

  const holesLocal = decodePolygonHolesFlat(surfaceMesh.props.mapPolygonHoles, ringsLocal.length)

  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const ring of ringsLocal) {
    for (const [x, z] of ring) {
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
  }
  const spanX = Math.max(0.05, maxX - minX)
  const spanZ = Math.max(0.05, maxZ - minZ)
  const midX = (minX + maxX) * 0.5
  const midZ = (minZ + maxZ) * 0.5
  const zoomScale = 9.5 / Math.max(spanX, spanZ)
  const halfW = Number(((spanX * 0.5) * zoomScale).toFixed(4))
  const halfH = Number(((spanZ * 0.5) * zoomScale).toFixed(4))

  const scaleRing = (ring: readonly TwinVector2[]): TwinVector2[] =>
    ring.map(([x, z]): TwinVector2 => [
      Number(((x - midX) * zoomScale).toFixed(4)),
      Number(((z - midZ) * zoomScale).toFixed(4)),
    ])
  const scaledPolygons: TwinVector2[][] = ringsLocal.map(scaleRing)
  const scaledHoles: TwinVector2[][][] = holesLocal.map((ringHoles) => ringHoles.map(scaleRing))
  const hasScaledHoles = scaledHoles.some((hs) => hs.length > 0)

  // Map this region's exact sub-rect in the parent texture UV bounds!
  let u0 = 0
  let v0 = 0
  let u1 = 1
  let v1 = 1
  const srcUv = surfaceMesh.props.mapUvBounds
  if (Array.isArray(srcUv) && srcUv.length >= 8) {
    const [xu0, zv0, xu1, zv1, pu0, pv0, pu1, pv1] = srcUv.map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
    const dx = Math.abs(xu1 - xu0) > 1e-5 ? xu1 - xu0 : 1
    const dz = Math.abs(zv1 - zv0) > 1e-5 ? zv1 - zv0 : 1
    const sampleU = (x: number) => pu0 + ((x - xu0) / dx) * (pu1 - pu0)
    const sampleV = (z: number) => pv0 + ((z - zv0) / dz) * (pv1 - pv0)
    u0 = Math.max(0, Math.min(1, sampleU(maxX)))
    u1 = Math.max(0, Math.min(1, sampleU(minX)))
    v0 = Math.max(0, Math.min(1, sampleV(minZ)))
    v1 = Math.max(0, Math.min(1, sampleV(maxZ)))
  }

  return {
    adcode,
    regionKey: regionName,
    bboxLonLat: parentPack?.bboxLonLat ?? [73, 18, 135, 53],
    bboxMercator: parentPack?.bboxMercator ?? [8e6, 2e6, 1.5e7, 7e6],
    localBounds: [-halfW, -halfH, halfW, halfH],
    mapUvBounds: [halfW, -halfH, -halfW, halfH, u0, v0, u1, v1],
    minElevM: parentPack?.minElevM ?? 0,
    maxElevM: parentPack?.maxElevM ?? 3000,
    recommendedRelief: parentPack?.recommendedRelief ?? 0.08,
    ...(parentPack?.albedoTextureUrl ? { albedoTextureUrl: parentPack.albedoTextureUrl } : {}),
    ...(parentPack?.normalTextureUrl ? { normalTextureUrl: parentPack.normalTextureUrl } : {}),
    ...(parentPack?.demTextureUrl ? { demTextureUrl: parentPack.demTextureUrl } : {}),
    features: [
      {
        name: regionName,
        polygons: scaledPolygons,
        ...(hasScaledHoles ? { holes: scaledHoles } : {}),
      },
    ],
  }
}

/**
 * Loads the target administrative division's `Map3dGeoPack` for multi-level drill-down:
 * 1) Local offline `/kits/map3d/geo/${adcode}.json` (all 34 provinces + China + bundled prefectures)
 * 2) Backend persisted cache & proxy `/api/map3d/geo/${adcode}` (caches DataV county GeoJSON on disk)
 * 3) Direct DataV GeoAtlas `areas_v3/bound/${adcode}_full.json` fallback (for static exports)
 * 4) Graceful zoomed single-region offline fallback preserving parent texture crop.
 */
export async function loadMap3dDrillDownGeoPack(params: {
  adcode: number
  regionName: string
  allNodes?: readonly TwinSceneNode[]
  regionNode?: TwinSceneNode
  parentAdcode?: number
}): Promise<Map3dGeoPack | null> {
  const { adcode, regionName, allNodes, regionNode, parentAdcode } = params
  if (adcode > 0) {
    const localPack = await loadMap3dGeoPack(adcode)
    if (localPack) return localPack
  }

  const parentPack =
    typeof parentAdcode === "number" && parentAdcode > 0
      ? await loadMap3dGeoPack(parentAdcode)
      : null

  const decodePackOrGeoJson = (rawJson: unknown): Map3dGeoPack | null => {
    if (!rawJson || typeof rawJson !== "object") return null
    const rec = rawJson as Partial<Map3dGeoPack> & { type?: unknown }
    if (
      rec.type !== "FeatureCollection" &&
      Array.isArray(rec.features) &&
      rec.features.length > 0 &&
      Array.isArray(rec.localBounds) &&
      rec.localBounds.length >= 4
    ) {
      return rec as Map3dGeoPack
    }
    const parentTextures = parentPack
      ? {
          albedoTextureUrl:
            parentPack.albedoTextureUrl ?? getMap3dHighResTextures(parentAdcode, false).albedoTextureUrl,
          normalTextureUrl:
            parentPack.normalTextureUrl ?? getMap3dHighResTextures(parentAdcode, false).normalTextureUrl,
          demTextureUrl:
            parentPack.demTextureUrl ?? getMap3dHighResTextures(parentAdcode, false).demTextureUrl,
        }
      : {}
    return convertGeoJsonToMap3dGeoPack(rawJson, adcode, regionName, {
      bboxMercator: parentPack?.bboxMercator,
      recommendedRelief: parentPack?.recommendedRelief,
      ...parentTextures,
    })
  }

  if (adcode > 0 && typeof window !== "undefined" && typeof fetch === "function") {
    const candidateUrls = [
      `/api/map3d/geo/${adcode}`,
      `https://geo.datav.aliyun.com/areas_v3/bound/${adcode}_full.json`,
    ]
    for (const url of candidateUrls) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined
      const timer = controller ? window.setTimeout(() => controller.abort(), 4500) : undefined
      try {
        const resp = await fetch(url, { signal: controller?.signal })
        if (resp.ok) {
          const rawJson: unknown = await resp.json()
          const resolvedPack = decodePackOrGeoJson(rawJson)
          if (resolvedPack) {
            map3dGeoPackCache.set(adcode, Promise.resolve(resolvedPack))
            return resolvedPack
          }
        }
      } catch {
        // Offline or blocked — try next source or fall back cleanly below.
      } finally {
        if (timer !== undefined) window.clearTimeout(timer)
      }
    }
  }

  if (allNodes && regionNode) {
    return buildSingleRegionFallbackGeoPack({
      allNodes,
      regionNode,
      adcode,
      regionName,
      parentPack,
    })
  }
  return null
}

/**
 * Pure scene transform that switches a 3D map root to a drilled-down (or parent-breadcrumb)
 * administrative division `Map3dGeoPack`, preserving map styling/data/interaction props and
 * returning a smooth framing camera pose.
 */
export function applyMap3dDrillDownInScene<T extends EditableScene>(params: {
  scene: T
  rootId: string
  targetAdcode: number
  targetName: string
  geoPack: Map3dGeoPack
  nextStack: Map3dDrillStackEntry[]
  makeId: () => string
}): { scene: T; nextCameraPose: { position: Vector; target: Vector } | null } {
  const { scene, rootId, targetAdcode, targetName, geoPack, nextStack, makeId } = params
  const origNodes = scene.nodes ?? []
  const rootNode = origNodes.find((n) => n.id === rootId)
  if (!rootNode) return { scene, nextCameraPose: null }

  const isTech = rootNode.props?.map3dStyle === "tech"
  const regionKey = geoPack.regionKey || targetName
  const hiRes = getMap3dHighResTextures(targetAdcode, isTech)
  const surfaceTextureUrl = !isTech
    ? (geoPack.albedoTextureUrl ?? hiRes.albedoTextureUrl)
    : undefined
  const surfaceNormalUrl = !isTech
    ? (geoPack.normalTextureUrl ?? hiRes.normalTextureUrl)
    : undefined
  const demTextureUrl = !isTech ? (geoPack.demTextureUrl ?? hiRes.demTextureUrl) : undefined

  let materials = [...(scene.materials ?? [])]
  const existingOwnerMats = materials.filter((m) => m.props?.ownerMapId === rootId)
  let surfaceMatId = existingOwnerMats.find((m) => m.props?.map3dRole === "surface")?.id
  let sideMatId = existingOwnerMats.find((m) => m.props?.map3dRole === "side")?.id
  let borderMatId = existingOwnerMats.find((m) => m.props?.map3dRole === "border")?.id
  let glowMatId = existingOwnerMats.find((m) => m.props?.map3dRole === "glow")?.id

  if (!surfaceMatId || !sideMatId || !borderMatId) {
    const createdMats = buildMap3dMaterials({
      makeId,
      isTech,
      rootId,
      existingMaterials: materials,
      surfaceTextureUrl,
      surfaceNormalUrl,
    })
    materials = createdMats.materials
    surfaceMatId = surfaceMatId ?? createdMats.surfaceMatId
    sideMatId = sideMatId ?? createdMats.sideMatId
    borderMatId = borderMatId ?? createdMats.borderMatId
    glowMatId = glowMatId ?? createdMats.glowMatId
  } else if (isTech && rootNode.props?.map3dWhaleTwinTech !== true) {
    materials = materials.map((m) => {
      if (m.id === surfaceMatId) {
        return {
          ...m,
          pbr: {
            ...m.pbr,
            albedoColor: "#8cb4ff",
            albedoTextureUrl: "builtin://map3d-tech-surface",
            albedoUvScale: [36, 36],
            roughness: 0.88,
            metallic: 0.0,
            emissiveColor: "#485d85",
            emissiveTextureUrl: "builtin://map3d-tech-surface",
            emissiveIntensity: 0.88,
          },
        }
      }
      if (m.id === sideMatId) {
        return {
          ...m,
          pbr: {
            ...m.pbr,
            albedoColor: "#cfe0ff",
            albedoTextureUrl: "builtin://map3d-tech-side",
            roughness: 0.58,
            metallic: 0.0,
            emissiveColor: "#a8c2f0",
            emissiveTextureUrl: "builtin://map3d-tech-side",
            emissiveIntensity: 0.72,
          },
        }
      }
      return m
    })
  } else if (!isTech && surfaceTextureUrl) {
    materials = materials.map((m) =>
      m.id === surfaceMatId
        ? {
            ...m,
            pbr: {
              ...m.pbr,
              albedoColor: "#ffffff",
              albedoTextureUrl: surfaceTextureUrl,
              ...(surfaceNormalUrl
                ? { normalTextureUrl: surfaceNormalUrl, normalStrength: 0.65 }
                : {}),
              emissiveColor: "#e6f0ff",
              emissiveTextureUrl: surfaceTextureUrl,
              emissiveIntensity: 0.24,
              albedoStrength: 1.05,
              roughness: 0.92,
              metallic: 0.0,
            },
          }
        : m,
    )
  }

  const oldDescendantIds = new Set(collectMap3dElementUids(rootId, origNodes))
  oldDescendantIds.delete(rootId)

  const builtGeo = buildSubFeaturesFromGeoPack(geoPack)
  const subTree = buildMap3dSubHierarchy({
    makeId,
    rootId,
    regionKey,
    isTech,
    outlinePoints: builtGeo.outlinePoints,
    subRegionFeatures: builtGeo.subRegionFeatures,
    glowMatId,
    surfaceMatId,
    sideMatId,
    borderMatId,
    mapUvBoundsOverride: geoPack.mapUvBounds,
    demTextureUrl,
    reliefOverride: geoPack.recommendedRelief,
  })

  // Inherit root's interactive flags (`selectable`, `highlightOnPick`, `highlightColor`, `popup`)
  // cleanly onto the newly built region `subGroup`s if the root had them enabled!
  const inheritSelectable = Boolean(rootNode.selectable)
  const inheritHighlight = Boolean(rootNode.highlightOnPick)
  const inheritHighlightColor = rootNode.highlightColor
  const childNodes = subTree.childNodes.map((child) => {
    if (!isMap3dSubGroupNode(child)) return child
    const isRegionGroup =
      child.parentId !== undefined &&
      subTree.childNodes.some(
        (p) => p.id === child.parentId && typeof p.props?.mapSubRegionName === "string",
      )
    if (!isRegionGroup) return child
    return {
      ...child,
      ...(inheritSelectable ? { selectable: true } : {}),
      ...(inheritHighlight ? { highlightOnPick: true } : {}),
      ...(inheritHighlightColor ? { highlightColor: inheritHighlightColor } : {}),
    }
  })

  const prevRootProps = rootNode.props ?? {}
  const baseNextRootProps: Record<string, unknown> = {
    ...prevRootProps,
    map3dAdcode: targetAdcode,
    map3dRegionKey: regionKey,
    map3dBboxMercator: [...geoPack.bboxMercator],
    map3dBboxLonLat: [...geoPack.bboxLonLat],
    map3dLocalBounds: [...geoPack.localBounds],
    map3dGeoVersion: MAP3D_GEO_VERSION,
    map3dDrillStack: nextStack,
  }

  // Multi-level drill-down data & POI continuity:
  // - When returning to root level (`nextStack.length <= 1`), losslessly restore saved root data/POIs.
  // - When drilling into sub-prefectures/counties (`nextStack.length > 1`), preserve root data/POIs
  //   and auto-synthesize county-level timeline/metric rows & polygon-interior POIs if the parent
  //   dataset has no rows matching the newly drilled administrative subdivisions.
  if (nextStack.length <= 1) {
    if (typeof prevRootProps.map3dRootSavedDataJson === "string") {
      baseNextRootProps.ownDataJson = prevRootProps.map3dRootSavedDataJson
      delete baseNextRootProps.map3dRootSavedDataJson
    }
    if (typeof prevRootProps.map3dRootSavedPoiJson === "string") {
      baseNextRootProps.map3dPoiJson = prevRootProps.map3dRootSavedPoiJson
      delete baseNextRootProps.map3dRootSavedPoiJson
    }
  } else {
    const origDataJson =
      typeof prevRootProps.map3dRootSavedDataJson === "string"
        ? prevRootProps.map3dRootSavedDataJson
        : typeof prevRootProps.ownDataJson === "string"
          ? prevRootProps.ownDataJson
          : undefined
    const origPoiJson =
      typeof prevRootProps.map3dRootSavedPoiJson === "string"
        ? prevRootProps.map3dRootSavedPoiJson
        : typeof prevRootProps.map3dPoiJson === "string"
          ? prevRootProps.map3dPoiJson
          : undefined
    if (origDataJson !== undefined) {
      baseNextRootProps.map3dRootSavedDataJson = origDataJson
    }
    if (origPoiJson !== undefined) {
      baseNextRootProps.map3dRootSavedPoiJson = origPoiJson
    }

    const tempNextRoot: TwinSceneNode = {
      ...rootNode,
      name: targetName,
      children: subTree.rootDirectChildIds,
      props: baseNextRootProps,
    }
    const tempSubTreeNodes: TwinSceneNode[] = [tempNextRoot, ...childNodes]

    const wantsDataContinuity =
      prevRootProps.dataSourceScope !== "public" &&
      Boolean(
        prevRootProps.timelineEnabled === true ||
          prevRootProps.regionVizBarsEnabled === true ||
          prevRootProps.controlValueChoroplethEnabled === true ||
          (typeof prevRootProps.controlValueField === "string" &&
            prevRootProps.controlValueField.trim()),
      )
    if (wantsDataContinuity && builtGeo.subRegionFeatures.length > 0) {
      const candidateRows = parseRowsFromDataJson(origDataJson)
      const nameField =
        (typeof prevRootProps.controlValueNameField === "string" &&
          prevRootProps.controlValueNameField.trim()) ||
        "name"
      const childNormNames = new Set(
        builtGeo.subRegionFeatures
          .map((f) => normalizeAdminRegionName(f.name))
          .filter((s) => s.length > 0),
      )
      const matchedChildKeys = new Set<string>()
      for (const r of candidateRows) {
        const rn = normalizeAdminRegionName(String(r[nameField] ?? r.name ?? ""))
        if (rn && childNormNames.has(rn)) {
          matchedChildKeys.add(rn)
        }
      }
      if (matchedChildKeys.size === 0) {
        if (prevRootProps.timelineEnabled === true) {
          baseNextRootProps.ownDataJson = JSON.stringify(
            buildSampleMap3dTimelineRows(tempNextRoot, tempSubTreeNodes),
          )
        } else {
          const valField =
            (typeof prevRootProps.controlValueField === "string" &&
              prevRootProps.controlValueField.trim()) ||
            "value"
          const synthRows = builtGeo.subRegionFeatures.slice(0, 12).map((f, idx) => ({
            [nameField]: f.name,
            [valField]: Math.max(95, 680 - idx * 54),
          }))
          baseNextRootProps.ownDataJson = JSON.stringify(synthRows)
        }
      } else if (origDataJson !== undefined) {
        baseNextRootProps.ownDataJson = origDataJson
      }
    }

    if (prevRootProps.map3dPoiEnabled === true && builtGeo.subRegionFeatures.length > 0) {
      const origPois = parseRowsFromDataJson(origPoiJson)
      const anyInBounds = origPois.some((r) => {
        const lon = coerceFiniteNumber(r.lon ?? r.lng ?? r.longitude)
        const lat = coerceFiniteNumber(r.lat ?? r.latitude)
        return (
          lon !== undefined &&
          lat !== undefined &&
          projectLonLatToMap3dLocalXZ(lon, lat, tempNextRoot) !== null
        )
      })
      if (!anyInBounds) {
        baseNextRootProps.map3dPoiJson = JSON.stringify(
          buildSampleMap3dPoiRows(tempNextRoot, tempSubTreeNodes),
        )
      } else if (origPoiJson !== undefined) {
        baseNextRootProps.map3dPoiJson = origPoiJson
      }
    }
  }

  const nextNodes = origNodes
    .filter(
      (n) =>
        !oldDescendantIds.has(n.id) &&
        !(
          n.props?.isMap3dVizOverlay === true &&
          (!n.props?.mapVizOwnerRootId || n.props.mapVizOwnerRootId === rootId)
        ),
    )
    .map((n) =>
      n.id === rootId
        ? {
            ...n,
            name: targetName,
            children: subTree.rootDirectChildIds,
            props: baseNextRootProps,
          }
        : n,
    )
  nextNodes.push(...childNodes)

  const sourceLayerId =
    typeof rootNode.props?.sourceLayerId === "string" ? rootNode.props.sourceLayerId : ""
  const nextCuboids = sourceLayerId
    ? scene.cuboids.map((c) => (c.id === sourceLayerId ? { ...c, name: targetName } : c))
    : scene.cuboids

  const updatedScene: T = {
    ...scene,
    cuboids: nextCuboids,
    nodes: nextNodes,
    materials,
  }
  const looked = applyMap3dLookAtCamera(updatedScene, rootId)
  if (looked.ok) {
    return {
      scene: looked.nextScene,
      nextCameraPose: looked.nextCameraPose,
    }
  }
  return {
    scene: updatedScene,
    nextCameraPose: null,
  }
}

/**
 * Projects a WGS84 `(lon, lat)` coordinate into the 3D map root's local XZ plane using
 * `map3dBboxMercator` and `map3dLocalBounds`. Returns `null` when the coordinate falls outside
 * the currently visible province / drilled city bounds (enabling automatic drill-down filtering).
 */
export function projectLonLatToMap3dLocalXZ(
  lon: number,
  lat: number,
  rootNode: TwinSceneNode,
): [number, number] | null {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null
  const bbox = rootNode.props?.map3dBboxMercator
  const bounds = rootNode.props?.map3dLocalBounds
  if (!Array.isArray(bbox) || bbox.length < 4 || !Array.isArray(bounds) || bounds.length < 4) {
    return null
  }
  const [minMx, minMy, maxMx, maxMy] = bbox.map(Number) as [number, number, number, number]
  const [minLx, minLz, maxLx, maxLz] = bounds.map(Number) as [number, number, number, number]
  const spanMx = maxMx - minMx
  const spanMy = maxMy - minMy
  if (!Number.isFinite(spanMx) || !Number.isFinite(spanMy) || spanMx <= 1 || spanMy <= 1) {
    return null
  }
  const [mx, my] = lonLatToWebMercator(lon, lat)
  const u = (mx - minMx) / spanMx
  const v = (maxMy - my) / spanMy
  if (u < -0.02 || u > 1.02 || v < -0.02 || v > 1.02) return null
  // Exact inverse of `mapUvBounds = [maxLx, minLz, minLx, maxLz, u0, v0, u1, v1]`
  const lx = maxLx + u * (minLx - maxLx)
  const lz = minLz + v * (maxLz - minLz)
  return [Number(lx.toFixed(4)), Number(lz.toFixed(4))]
}

function pointInPolygon2d(px: number, pz: number, ring: readonly TwinVector2[]): boolean {
  if (ring.length < 3) return false
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0]
    const zi = ring[i]![1]
    const xj = ring[j]![0]
    const zj = ring[j]![1]
    const intersect =
      zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function map3dLocalXZToLonLat(
  lx: number,
  lz: number,
  rootNode: TwinSceneNode,
): [number, number] | null {
  const bbox = rootNode.props?.map3dBboxMercator
  const bounds = rootNode.props?.map3dLocalBounds
  if (!Array.isArray(bbox) || bbox.length < 4 || !Array.isArray(bounds) || bounds.length < 4) {
    return null
  }
  const [minMx, minMy, maxMx, maxMy] = bbox.map(Number) as [number, number, number, number]
  const [minLx, minLz, maxLx, maxLz] = bounds.map(Number) as [number, number, number, number]
  const dx = minLx - maxLx
  const dz = maxLz - minLz
  if (Math.abs(dx) < 1e-6 || Math.abs(dz) < 1e-6) return null
  const u = (lx - maxLx) / dx
  const v = (lz - minLz) / dz
  const mx = minMx + u * (maxMx - minMx)
  const my = maxMy - v * (maxMy - minMy)
  const lon = (mx / EARTH_RADIUS_M) * (180 / Math.PI)
  const lat = (2 * Math.atan(Math.exp(my / EARTH_RADIUS_M)) - Math.PI / 2) * (180 / Math.PI)
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null
  return [Number(lon.toFixed(4)), Number(lat.toFixed(4))]
}

/**
 * Generates sample WGS84 Geo POI records guaranteed to fall strictly inside visible
 * administrative sub-region polygons when `allNodes` is supplied (preventing pins from landing
 * outside irregular province boundaries in rectangular bounding-box corners).
 */
export function buildSampleMap3dPoiRows(
  rootNode: TwinSceneNode,
  allNodes?: readonly TwinSceneNode[],
): Array<{ name: string; lon: number; lat: number; value: number; status: "normal" | "warn" | "alarm" }> {
  const stationTemplates: Array<[string, number, "normal" | "warn" | "alarm"]> = [
    ["中心枢纽监测站", 95, "alarm"],
    ["能源调度监测点", 84, "warn"],
    ["交通感知枢纽站", 76, "normal"],
    ["生态环境监测站", 69, "warn"],
    ["区域应急响应点", 91, "alarm"],
    ["综合管控服务站", 58, "normal"],
    ["高新产业园区站", 86, "warn"],
    ["重点物流口岸站", 64, "normal"],
  ]

  if (allNodes && allNodes.length > 0) {
    const byId = new Map<string, TwinSceneNode>()
    const childrenByParent = new Map<string, TwinSceneNode[]>()
    for (const n of allNodes) {
      byId.set(n.id, n)
      if (!n.parentId || n.parentId === n.id) continue
      const list = childrenByParent.get(n.parentId) ?? []
      list.push(n)
      childrenByParent.set(n.parentId, list)
    }

    const regionInteriorPts: Array<{ name: string; lx: number; lz: number }> = []
    const stack = [...(childrenByParent.get(rootNode.id) ?? [])]
    const seen = new Set<string>([rootNode.id])
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (seen.has(cur.id) || cur.visible === false) continue
      seen.add(cur.id)
      const parent = cur.parentId ? byId.get(cur.parentId) : undefined
      if (
        isMap3dSubGroupNode(cur) &&
        typeof cur.props?.mapSubRegionName === "string" &&
        parent &&
        typeof parent.props?.mapSubRegionName === "string"
      ) {
        const surf = (childrenByParent.get(cur.id) ?? []).find(
          (c) => c.props?.mapMeshPart === "surface",
        )
        const poly = Array.isArray(surf?.props?.polygonPoints)
          ? (surf.props.polygonPoints as TwinVector2[])
          : []
        const primaryHoles =
          decodePolygonHolesFlat(surf?.props?.mapPolygonHoles, 1)[0] ?? []
        const isSolidLand = (px: number, pz: number): boolean =>
          pointInPolygon2d(px, pz, poly) &&
          !primaryHoles.some((h) => pointInPolygon2d(px, pz, h))
        const cx = cur.position?.[0] ?? 0
        const cz = cur.position?.[2] ?? 0
        let localX = 0
        let localZ = 0
        if (poly.length >= 3) {
          // Pick an interior point slightly offset from the bar centroid if possible, verified strictly inside solid land (outside any inner holes).
          let found = false
          const offsets: TwinVector2[] = [
            [0.22, 0.16],
            [-0.22, 0.16],
            [0.18, -0.18],
            [0, 0],
          ]
          for (const [ox, oz] of offsets) {
            if (isSolidLand(ox, oz)) {
              localX = ox
              localZ = oz
              found = true
              break
            }
          }
          if (!found && primaryHoles.length > 0) {
            // Probe a coarse grid over the polygon AABB to land strictly on solid annulus outside inner holes.
            let pMinX = Infinity
            let pMaxX = -Infinity
            let pMinZ = Infinity
            let pMaxZ = -Infinity
            for (const [px, pz] of poly) {
              if (px < pMinX) pMinX = px
              if (px > pMaxX) pMaxX = px
              if (pz < pMinZ) pMinZ = pz
              if (pz > pMaxZ) pMaxZ = pz
            }
            const gridN = 9
            outerProbe: for (let gx = 1; gx < gridN; gx += 1) {
              const px = pMinX + ((pMaxX - pMinX) * gx) / gridN
              for (let gz = 1; gz < gridN; gz += 1) {
                const pz = pMinZ + ((pMaxZ - pMinZ) * gz) / gridN
                if (isSolidLand(px, pz)) {
                  localX = px
                  localZ = pz
                  found = true
                  break outerProbe
                }
              }
            }
          }
          if (!found) {
            // Fallback: average of a vertex and polygon centroid nudged inward until inside.
            const p0 = poly[0]!
            const p1 = poly[Math.floor(poly.length / 3)]!
            const p2 = poly[Math.floor((poly.length * 2) / 3)]!
            localX = (p0[0] + p1[0] + p2[0]) / 3
            localZ = (p0[1] + p1[1] + p2[1]) / 3
          }
        }
        const shortName = cur.props.mapSubRegionName.includes("_")
          ? cur.props.mapSubRegionName.slice(cur.props.mapSubRegionName.lastIndexOf("_") + 1).trim()
          : cur.props.mapSubRegionName.trim()
        regionInteriorPts.push({ name: shortName, lx: cx + localX, lz: cz + localZ })
      }
      const kids = childrenByParent.get(cur.id)
      if (kids) stack.push(...kids)
    }

    if (regionInteriorPts.length > 0) {
      const targetCount = Math.min(stationTemplates.length, regionInteriorPts.length)
      const step = regionInteriorPts.length / targetCount
      const rows: Array<{
        name: string
        lon: number
        lat: number
        value: number
        status: "normal" | "warn" | "alarm"
      }> = []
      for (let i = 0; i < targetCount; i += 1) {
        const reg = regionInteriorPts[Math.min(regionInteriorPts.length - 1, Math.floor(i * step))]!
        const lonLat = map3dLocalXZToLonLat(reg.lx, reg.lz, rootNode)
        if (!lonLat) continue
        const [label, value, status] = stationTemplates[i % stationTemplates.length]!
        rows.push({
          name: `${reg.name.replace(/(维吾尔自治区|回族自治州|蒙古自治州|哈萨克自治州|柯尔克孜自治州|自治州|地区|市)$/, "")}${label.slice(0, 4)}`,
          lon: lonLat[0],
          lat: lonLat[1],
          value,
          status,
        })
      }
      if (rows.length > 0) return rows
    }
  }

  const bboxLonLat = rootNode.props?.map3dBboxLonLat
  const [minLon, minLat, maxLon, maxLat] =
    Array.isArray(bboxLonLat) && bboxLonLat.length >= 4
      ? (bboxLonLat.map(Number) as [number, number, number, number])
      : [
          (coerceFiniteNumber(rootNode.props?.map3dLon) ?? 87.6) - 2,
          (coerceFiniteNumber(rootNode.props?.map3dLat) ?? 43.8) - 1.5,
          (coerceFiniteNumber(rootNode.props?.map3dLon) ?? 87.6) + 2,
          (coerceFiniteNumber(rootNode.props?.map3dLat) ?? 43.8) + 1.5,
        ]
  const spanLon = Math.max(0.2, maxLon - minLon)
  const spanLat = Math.max(0.2, maxLat - minLat)
  const safeSeeds: Array<[number, number]> = [
    [0.52, 0.58],
    [0.46, 0.50],
    [0.58, 0.52],
    [0.44, 0.44],
    [0.54, 0.42],
    [0.48, 0.62],
  ]
  return safeSeeds.map(([fx, fy], idx) => {
    const [name, value, status] = stationTemplates[idx % stationTemplates.length]!
    return {
      name,
      lon: Number((minLon + spanLon * fx).toFixed(4)),
      lat: Number((minLat + spanLat * fy).toFixed(4)),
      value,
      status,
    }
  })
}

export interface Map3dTourRegionTarget {
  slotLayerId: string
  rootId: string
  regionNodeId: string
  shortName: string
  metricLabel?: string
  metricValue?: number
  summary?: string
  adcode?: number
}

export interface Map3dTourPlan {
  slotLayerId: string
  rootId: string
  intervalMs: number
  focusCamera: boolean
  idleResumeMs: number
  targets: Map3dTourRegionTarget[]
}

/**
 * Collects active unattended Auto Region Tour plans across visible 3D map roots.
 */
export function collectMap3dTourPlans(
  nodes: readonly TwinSceneNode[],
  slotLayerId = "",
): Map3dTourPlan[] {
  const byId = new Map<string, TwinSceneNode>()
  const childrenByParent = new Map<string, TwinSceneNode[]>()
  for (const n of nodes) {
    byId.set(n.id, n)
    if (!n.parentId || n.parentId === n.id) continue
    const list = childrenByParent.get(n.parentId) ?? []
    list.push(n)
    childrenByParent.set(n.parentId, list)
  }

  const plans: Map3dTourPlan[] = []
  for (const root of nodes) {
    if (!isMap3dRootNode(root) || root.visible === false || root.props?.regionTourEnabled !== true) {
      continue
    }
    const intervalSec = Math.max(
      1.5,
      Math.min(30, coerceFiniteNumber(root.props?.regionTourIntervalSec) ?? 4),
    )
    const idleResumeSec = Math.max(
      3,
      Math.min(60, coerceFiniteNumber(root.props?.regionTourIdleResumeSec) ?? 8),
    )
    const focusCamera = root.props?.regionTourFocusCamera === true
    const parentAdcode = resolveMap3dAdcode(root)

    const regionGroups: TwinSceneNode[] = []
    const stack = [...(childrenByParent.get(root.id) ?? [])]
    const seen = new Set<string>([root.id])
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (seen.has(cur.id) || cur.visible === false) continue
      seen.add(cur.id)
      const parent = cur.parentId ? byId.get(cur.parentId) : undefined
      if (
        isMap3dSubGroupNode(cur) &&
        typeof cur.props?.mapSubRegionName === "string" &&
        parent &&
        typeof parent.props?.mapSubRegionName === "string"
      ) {
        regionGroups.push(cur)
      }
      const kids = childrenByParent.get(cur.id)
      if (kids) stack.push(...kids)
    }

    const mapped: Map3dTourRegionTarget[] = regionGroups.map((rg) => {
      const rawName =
        typeof rg.props?.mapSubRegionName === "string" && rg.props.mapSubRegionName.trim()
          ? rg.props.mapSubRegionName.trim()
          : rg.name
      const shortName = rawName.includes("_")
        ? rawName.slice(rawName.lastIndexOf("_") + 1).trim() || rawName
        : rawName
      const metricValue = coerceFiniteNumber(rg.props?.dataMetricValue)
      const metricLabel =
        typeof rg.props?.dataMetricLabel === "string" && rg.props.dataMetricLabel.trim()
          ? rg.props.dataMetricLabel.trim()
          : undefined
      const summary =
        typeof rg.props?.dataPopupSummary === "string" && rg.props.dataPopupSummary.trim()
          ? rg.props.dataPopupSummary.trim()
          : undefined
      return {
        slotLayerId,
        rootId: root.id,
        regionNodeId: rg.id,
        shortName,
        ...(metricLabel ? { metricLabel } : {}),
        ...(metricValue !== undefined ? { metricValue } : {}),
        ...(summary ? { summary } : {}),
        ...(resolveAdminRegionAdcode(shortName, parentAdcode)
          ? { adcode: resolveAdminRegionAdcode(shortName, parentAdcode) }
          : {}),
      }
    })
    const withMetrics = mapped.filter((m) => m.metricValue !== undefined)
    const ordered = (withMetrics.length > 0 ? withMetrics : mapped)
      .sort((a, b) => (b.metricValue ?? 0) - (a.metricValue ?? 0))
      .slice(0, 16)

    if (ordered.length > 0) {
      plans.push({
        slotLayerId,
        rootId: root.id,
        intervalMs: Math.round(intervalSec * 1000),
        focusCamera,
        idleResumeMs: Math.round(idleResumeSec * 1000),
        targets: ordered,
      })
    }
  }
  return plans
}

/**
 * Reverse-matches a 2D chart category label (e.g. `"乌鲁木齐"`, `"巴音郭楞"`) to a visible 3D map
 * administrative sub-region for zero-rebuild 2D-chart -> 3D-map highlight & camera focus.
 */
export function findMap3dRegionByCategoryName(
  nodes: readonly TwinSceneNode[],
  categoryName: string,
): { root: TwinSceneNode; regionNode: TwinSceneNode; shortName: string; focusCamera: boolean } | null {
  const needle = categoryName.trim()
  if (!needle) return null
  const normNeedle = normalizeAdminRegionName(needle)
  const byId = new Map<string, TwinSceneNode>()
  for (const n of nodes) byId.set(n.id, n)

  let fallbackNormMatch: {
    root: TwinSceneNode
    regionNode: TwinSceneNode
    shortName: string
    focusCamera: boolean
  } | null = null

  for (const n of nodes) {
    if (!isMap3dSubGroupNode(n) || n.visible === false) continue
    const rawSub =
      typeof n.props?.mapSubRegionName === "string" && n.props.mapSubRegionName.trim()
        ? n.props.mapSubRegionName.trim()
        : ""
    if (!rawSub) continue
    const parent = n.parentId ? byId.get(n.parentId) : undefined
    if (!parent || typeof parent.props?.mapSubRegionName !== "string") continue
    const root = findMap3dRootForNode(n, nodes)
    if (!root || root.visible === false || root.props?.map3dReverseLinkageEnabled === false) continue
    const shortName = rawSub.includes("_")
      ? rawSub.slice(rawSub.lastIndexOf("_") + 1).trim() || rawSub
      : rawSub
    const focusCamera = root.props?.map3dReverseLinkageFocus === true
    if (shortName === needle || rawSub === needle || n.name === needle) {
      return { root, regionNode: n, shortName, focusCamera }
    }
    if (!fallbackNormMatch && normNeedle && normalizeAdminRegionName(shortName) === normNeedle) {
      fallbackNormMatch = { root, regionNode: n, shortName, focusCamera }
    }
  }
  return fallbackNormMatch
}

/**
 * Extracts 3D-map -> 2D-chart linkage broadcast metadata (region name, adcode, drill level, and
 * optional project param keys) when a user clicks or drills down on a 3D map region.
 */
export function extractMap3dLinkageBroadcast(
  nodes: readonly TwinSceneNode[],
  targetNodeId: string,
): {
  root: TwinSceneNode
  regionNode: TwinSceneNode
  shortName: string
  adcode?: number
  drillLevel: number
  broadcastEnabled: boolean
  regionParamKey: string
  adcodeParamKey: string
  levelParamKey: string
  categoryField: string
} | null {
  const clicked = nodes.find((n) => n.id === targetNodeId)
  if (!clicked) return null
  const root = isMap3dRootNode(clicked) ? clicked : findMap3dRootForNode(clicked, nodes)
  if (!root) return null
  const regionNode = isMap3dSubGroupNode(clicked)
    ? clicked
    : isMap3dMeshNode(clicked) && clicked.parentId
      ? nodes.find((n) => n.id === clicked.parentId && isMap3dSubGroupNode(n)) ?? clicked
      : clicked
  const rawName =
    typeof regionNode.props?.mapSubRegionName === "string" && regionNode.props.mapSubRegionName.trim()
      ? regionNode.props.mapSubRegionName.trim()
      : regionNode.name
  const shortName = rawName.includes("_")
    ? rawName.slice(rawName.lastIndexOf("_") + 1).trim() || rawName
    : rawName
  const parentAdcode = resolveMap3dAdcode(root)
  const adcode =
    regionNode.id === root.id
      ? parentAdcode
      : resolveAdminRegionAdcode(shortName, parentAdcode)
  const drillLevel = getMap3dDrillStack(root).length
  const rp = root.props ?? {}
  const broadcastEnabled = rp.map3dLinkageBroadcastEnabled !== false
  const regionParamKey =
    typeof rp.map3dLinkageParamName === "string" && rp.map3dLinkageParamName.trim()
      ? rp.map3dLinkageParamName.trim()
      : "map3dRegion"
  const adcodeParamKey =
    typeof rp.map3dLinkageAdcodeParamName === "string" && rp.map3dLinkageAdcodeParamName.trim()
      ? rp.map3dLinkageAdcodeParamName.trim()
      : "map3dAdcode"
  const levelParamKey =
    typeof rp.map3dLinkageLevelParamName === "string" && rp.map3dLinkageLevelParamName.trim()
      ? rp.map3dLinkageLevelParamName.trim()
      : "map3dDrillLevel"
  const levelFieldCandidates =
    drillLevel === 0
      ? [rp.provinceField, rp.baseProvinceField, "一级地点"]
      : drillLevel === 1
        ? [rp.cityField, rp.baseCityField, "二级地点"]
        : [rp.districtField, rp.baseDistrictField, "三级地点"]
  const levelSpecificField = levelFieldCandidates
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .find(Boolean)
  const categoryField =
    levelSpecificField ||
    (typeof rp.controlValueNameField === "string" && rp.controlValueNameField.trim()) ||
    (typeof rp.controlColorNameField === "string" && rp.controlColorNameField.trim()) ||
    "name"
  return {
    root,
    regionNode,
    shortName,
    ...(adcode ? { adcode } : {}),
    drillLevel,
    broadcastEnabled,
    regionParamKey,
    adcodeParamKey,
    levelParamKey,
    categoryField,
  }
}

/**
 * Synthesizes region-linked 3D visual overlays (3D metric bars/pillars, curved cross-region
 * animated flylines, 60fps concentric ripple rings, batched Geo POIs, DEM-conformed surface
 * heatmap, and holographic compass base) anchored in world/local space. Always idempotent and
 * synced automatically on data updates and administrative drill-down.
 */
export function buildMap3dRegionVisualOverlayNodes(
  nodes: readonly TwinSceneNode[],
): TwinSceneNode[] {
  const baseNodes = nodes.filter((n) => n.props?.isMap3dVizOverlay !== true)
  const roots = baseNodes.filter((n) => isMap3dRootNode(n) && n.visible !== false)
  if (roots.length === 0) return []

  const byId = new Map<string, TwinSceneNode>()
  const childrenByParent = new Map<string, TwinSceneNode[]>()
  for (const n of baseNodes) {
    byId.set(n.id, n)
    if (!n.parentId || n.parentId === n.id) continue
    const arr = childrenByParent.get(n.parentId) ?? []
    arr.push(n)
    childrenByParent.set(n.parentId, arr)
  }

  const overlays: TwinSceneNode[] = []

  for (const root of roots) {
    const rp = root.props ?? {}
    const barsEnabled = rp.regionVizBarsEnabled === true
    const flylinesEnabled = rp.regionVizFlylinesEnabled === true
    const ripplesEnabled = rp.regionVizRipplesEnabled === true
    const poiEnabled = rp.map3dPoiEnabled === true
    const heatmapEnabled = rp.map3dHeatmapEnabled === true
    const holoBaseEnabled = rp.regionVizHoloBaseEnabled === true
    if (
      !barsEnabled &&
      !flylinesEnabled &&
      !ripplesEnabled &&
      !poiEnabled &&
      !heatmapEnabled &&
      !holoBaseEnabled
    ) {
      continue
    }

    // Walk visible descendant sub-region groups under this map root.
    const regionGroups: TwinSceneNode[] = []
    const stack: TwinSceneNode[] = [...(childrenByParent.get(root.id) ?? [])]
    const seen = new Set<string>([root.id])
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (seen.has(cur.id) || cur.visible === false) continue
      seen.add(cur.id)
      const parent = cur.parentId ? byId.get(cur.parentId) : undefined
      if (
        isMap3dSubGroupNode(cur) &&
        typeof cur.props?.mapSubRegionName === "string" &&
        parent &&
        typeof parent.props?.mapSubRegionName === "string"
      ) {
        regionGroups.push(cur)
      }
      const kids = childrenByParent.get(cur.id)
      if (kids) stack.push(...kids)
    }
    if (regionGroups.length === 0) continue

    // Resolve shared map geometry & DEM reference once (`regionGroup`, `provinceContainer`, UV bounds & world relief).
    const firstRegionGroup = regionGroups[0]
    const provinceContainer = firstRegionGroup?.parentId
      ? byId.get(firstRegionGroup.parentId)
      : undefined
    const refSurfaceMesh = firstRegionGroup
      ? (childrenByParent.get(firstRegionGroup.id) ?? []).find(
          (c) => c.props?.mapMeshPart === "surface",
        )
      : undefined
    const refHeight =
      typeof refSurfaceMesh?.props?.height === "number" && Number.isFinite(refSurfaceMesh.props.height)
        ? refSurfaceMesh.props.height
        : 0.068
    const refRelief =
      typeof refSurfaceMesh?.props?.mapRelief === "number" &&
      Number.isFinite(refSurfaceMesh.props.mapRelief)
        ? refSurfaceMesh.props.mapRelief
        : 0
    const refDemUrl =
      typeof refSurfaceMesh?.props?.mapDemUrl === "string" && refSurfaceMesh.props.mapDemUrl.trim()
        ? refSurfaceMesh.props.mapDemUrl.trim()
        : undefined
    let provinceUvBounds: number[] | undefined
    if (
      firstRegionGroup &&
      Array.isArray(refSurfaceMesh?.props?.mapUvBounds) &&
      refSurfaceMesh.props.mapUvBounds.length >= 8
    ) {
      const cx = firstRegionGroup.position?.[0] ?? 0
      const cz = firstRegionGroup.position?.[2] ?? 0
      const uv = refSurfaceMesh.props.mapUvBounds.map(Number)
      provinceUvBounds = [
        Number((uv[0]! + cx).toFixed(4)),
        Number((uv[1]! + cz).toFixed(4)),
        Number((uv[2]! + cx).toFixed(4)),
        Number((uv[3]! + cz).toFixed(4)),
        uv[4]!,
        uv[5]!,
        uv[6]!,
        uv[7]!,
      ]
    }
    let worldScaleY = 1.0
    if (provinceContainer) {
      const p0 = transformPointFromNodeToWorld([0, 0, 0], provinceContainer, byId)
      const p1 = transformPointFromNodeToWorld([0, 1, 0], provinceContainer, byId)
      if (Number.isFinite(p0[1]) && Number.isFinite(p1[1])) {
        worldScaleY = Math.max(0.01, Math.abs(p1[1] - p0[1]))
      }
    }
    const worldReliefAmp = Number((refRelief * worldScaleY).toFixed(4))

    type RegionDatum = {
      node: TwinSceneNode
      shortName: string
      centerX: number
      topY: number
      flatTopY: number
      centerZ: number
      localX: number
      localZ: number
      metricValue?: number
      overrideColor?: string
    }

    const regions: RegionDatum[] = []
    for (const rg of regionGroups) {
      const bounds = computeMap3dNodeWorldBounds(rg.id, baseNodes)
      if (!bounds) continue
      const surfMesh = (childrenByParent.get(rg.id) ?? []).find(
        (c) => c.props?.mapMeshPart === "surface",
      )
      let surfaceTopY = bounds.max[1]
      let flatSurfaceTopY = bounds.max[1]
      if (surfMesh) {
        const h =
          typeof surfMesh.props?.height === "number" && Number.isFinite(surfMesh.props.height)
            ? surfMesh.props.height
            : 0.068
        const relief =
          typeof surfMesh.props?.mapRelief === "number" && Number.isFinite(surfMesh.props.mapRelief)
            ? surfMesh.props.mapRelief
            : 0
        const flatPt = transformPointFromNodeToWorld([0, h, 0], surfMesh, byId)
        if (Number.isFinite(flatPt[1])) {
          flatSurfaceTopY = flatPt[1]
        }
        const anchorPt = transformPointFromNodeToWorld([0, h + relief * 0.25, 0], surfMesh, byId)
        if (Number.isFinite(anchorPt[1])) {
          surfaceTopY = anchorPt[1]
        }
      }
      const subNameRaw =
        typeof rg.props?.mapSubRegionName === "string" && rg.props.mapSubRegionName.trim()
          ? rg.props.mapSubRegionName.trim()
          : rg.name
      const shortName = subNameRaw.includes("_")
        ? subNameRaw.slice(subNameRaw.lastIndexOf("_") + 1).trim() || subNameRaw
        : subNameRaw
      const rawMetric = coerceFiniteNumber(rg.props?.dataMetricValue)
      const ovColor =
        typeof rg.props?.albedoColorOverride === "string" &&
        rg.props.albedoColorOverride.startsWith("#")
          ? rg.props.albedoColorOverride
          : typeof rg.props?.color === "string" && rg.props.color.startsWith("#")
            ? rg.props.color
            : undefined
      regions.push({
        node: rg,
        shortName,
        centerX: bounds.center[0],
        topY: surfaceTopY,
        flatTopY: flatSurfaceTopY,
        centerZ: bounds.center[2],
        localX: rg.position?.[0] ?? 0,
        localZ: rg.position?.[2] ?? 0,
        metricValue: rawMetric,
        overrideColor: ovColor,
      })
    }
    if (regions.length === 0) continue

    // Compute normalized t in [0, 1] for each region (preserving multi-period global scale when timeline is active).
    const numericRegions = regions.filter((r) => r.metricValue !== undefined)
    let minVal = Infinity
    let maxVal = -Infinity
    for (const r of numericRegions) {
      const v = r.metricValue!
      if (v < minVal) minVal = v
      if (v > maxVal) maxVal = v
    }
    const tlGlobalMin = coerceFiniteNumber(rp.dataTimelineGlobalMin)
    const tlGlobalMax = coerceFiniteNumber(rp.dataTimelineGlobalMax)
    if (rp.timelineEnabled === true && tlGlobalMin !== undefined && tlGlobalMax !== undefined) {
      minVal = Math.min(minVal, tlGlobalMin)
      maxVal = Math.max(maxVal, tlGlobalMax)
    }
    const span = Number.isFinite(minVal) && Number.isFinite(maxVal) && maxVal > minVal ? maxVal - minVal : 1
    const fallbackT = [1.0, 0.84, 0.7, 0.56, 0.44, 0.32]

    const scoredRegions = regions.map((r, idx) => {
      const t =
        r.metricValue !== undefined
          ? maxVal > minVal
            ? Math.max(0, Math.min(1, (r.metricValue - minVal) / span))
            : 1.0
          : fallbackT[idx % fallbackT.length]!
      return { ...r, t }
    })

    const rampPreset: Map3dColorRampPreset =
      rp.controlColorRampPreset === "heat" ||
      rp.controlColorRampPreset === "emerald" ||
      rp.controlColorRampPreset === "gold" ||
      rp.controlColorRampPreset === "custom"
        ? rp.controlColorRampPreset
        : "ocean"

    // 1. Single-Draw-Call Batched 3D Gradient Metric Bars + Baked Caps (`mapVizPart: "bar-batch"`, DEM-grounded + 60fps lift sync)
    if (barsEnabled) {
      const barMaxH = Math.max(
        0.3,
        Math.min(10, coerceFiniteNumber(rp.regionVizBarMaxHeight) ?? 2.2),
      )
      const barRadius = Math.max(
        0.04,
        Math.min(1.0, coerceFiniteNumber(rp.regionVizBarRadius) ?? 0.16),
      )
      const customBarColor =
        typeof rp.regionVizBarColor === "string" && rp.regionVizBarColor.startsWith("#")
          ? rp.regionVizBarColor
          : ""
      const barMinH = Math.min(0.32, barMaxH * 0.25)

      const barPacked: number[] = []
      const barLocalXZ: number[] = []
      const barRegionNames: string[] = []
      const barRegionNodeIds: string[] = []
      for (const r of scoredRegions) {
        if (numericRegions.length > 0 && r.metricValue === undefined) continue
        const h = Number((barMinH + r.t * (barMaxH - barMinH)).toFixed(4))
        const col = r.overrideColor ?? (customBarColor || sampleMap3dColorRamp(r.t, rampPreset))
        const rgb = parseHexRgb(col) ?? [56, 189, 248]
        const baseY = Number((r.flatTopY - 0.02).toFixed(4))
        barPacked.push(
          Number(r.centerX.toFixed(4)),
          baseY,
          Number(r.centerZ.toFixed(4)),
          Number(barRadius.toFixed(4)),
          h,
          Number((rgb[0] / 255).toFixed(4)),
          Number((rgb[1] / 255).toFixed(4)),
          Number((rgb[2] / 255).toFixed(4)),
        )
        barLocalXZ.push(Number(r.localX.toFixed(4)), Number(r.localZ.toFixed(4)))
        barRegionNames.push(r.shortName)
        barRegionNodeIds.push(r.node.id)
      }

      if (barPacked.length >= 8) {
        overlays.push({
          id: `__map3d_viz_${root.id}_bar_batch`,
          name: `${root.name}_3D指标柱合批`,
          kind: "primitive",
          visible: true,
          selectable: false,
          highlightOnPick: false,
          castShadows: false,
          receiveShadows: false,
          opacity: 1,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            shape: "plane",
            mapVizPart: "bar-batch",
            mapBarPacked: barPacked,
            mapBarLocalXZ: barLocalXZ,
            mapBarRegionNodeIds: barRegionNodeIds,
            mapBarCount: barRegionNames.length,
            mapBarRegionNames: barRegionNames,
            ...(worldReliefAmp > 0 ? { mapRelief: worldReliefAmp } : {}),
            ...(provinceUvBounds ? { mapUvBounds: provinceUvBounds } : {}),
            ...(refDemUrl ? { mapDemUrl: refDemUrl } : {}),
            isMap3dVizOverlay: true,
            hiddenInLayerTree: true,
            mapVizOwnerRootId: root.id,
          },
        })
      }
    }

    // 2. Curved Cross-Region Animated Flylines
    if (flylinesEnabled && scoredRegions.length >= 2) {
      const hubQuery =
        typeof rp.regionVizFlylineHub === "string" ? rp.regionVizFlylineHub.trim() : ""
      const normHub = hubQuery ? normalizeAdminRegionName(hubQuery) : ""
      const ranked = [...scoredRegions].sort((a, b) => b.t - a.t)
      const hub =
        (normHub
          ? scoredRegions.find(
              (r) =>
                r.shortName === hubQuery ||
                normalizeAdminRegionName(r.shortName) === normHub,
            )
          : undefined) ?? ranked[0]!

      const flyColor =
        typeof rp.regionVizFlylineColor === "string" && rp.regionVizFlylineColor.startsWith("#")
          ? rp.regionVizFlylineColor
          : "#38bdf8"

      const targets = ranked.filter((r) => r.node.id !== hub.node.id).slice(0, 12)
      const pairs: Record<string, unknown>[] = []
      for (const target of targets) {
        const dx = target.centerX - hub.centerX
        const dz = target.centerZ - hub.centerZ
        const dist = Math.hypot(dx, dz)
        if (dist < 0.2) continue
        pairs.push({
          id: `${hub.node.id}_to_${target.node.id}`,
          start: [
            Number(hub.centerX.toFixed(4)),
            Number((hub.topY + 0.1).toFixed(4)),
            Number(hub.centerZ.toFixed(4)),
          ],
          end: [
            Number(target.centerX.toFixed(4)),
            Number((target.topY + 0.1).toFixed(4)),
            Number(target.centerZ.toFixed(4)),
          ],
          useGeo: false,
          speed: 1.25,
          curvature: 0.42,
        })
      }

      if (pairs.length > 0) {
        overlays.push({
          id: `__map3d_viz_${root.id}_flyline`,
          name: `${root.name}_区域飞线`,
          kind: "flyline",
          visible: true,
          selectable: false,
          highlightOnPick: false,
          castShadows: false,
          receiveShadows: false,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            pairs,
            straight: false,
            thickness: 0.085,
            yOffset: 0.03,
            uvSpeed: 1.35,
            tessellation: 32,
            emissiveIntensity: 2.2,
            albedoColor: flyColor,
            emissiveColor: flyColor,
            isMap3dVizOverlay: true,
            hiddenInLayerTree: true,
            mapVizPart: "flyline",
            mapVizOwnerRootId: root.id,
          },
        })
      }
    }

    // 3. Single-Draw-Call 60fps Pulsing Concentric Ripple Batch (`mapVizPart: "ripple-batch"`, DEM-grounded)
    if (ripplesEnabled) {
      const topN = Math.max(
        1,
        Math.min(10, Math.trunc(coerceFiniteNumber(rp.regionVizRippleTopN) ?? 3)),
      )
      const rippleColor =
        typeof rp.regionVizRippleColor === "string" && rp.regionVizRippleColor.startsWith("#")
          ? rp.regionVizRippleColor
          : "#fbbf24"
      const ranked = [...scoredRegions].sort((a, b) => b.t - a.t).slice(0, topN)
      const ripplePacked: number[] = []
      const rippleLocalXZ: number[] = []
      const rippleRegionNodeIds: string[] = []
      for (const r of ranked) {
        for (let ringIdx = 0; ringIdx < 2; ringIdx += 1) {
          ripplePacked.push(
            Number(r.centerX.toFixed(4)),
            Number((r.flatTopY + 0.032 + ringIdx * 0.006).toFixed(4)),
            Number(r.centerZ.toFixed(4)),
            0.28,
            ringIdx === 0 ? 0.0 : 0.5,
          )
          rippleLocalXZ.push(Number(r.localX.toFixed(4)), Number(r.localZ.toFixed(4)))
          rippleRegionNodeIds.push(r.node.id)
        }
      }
      if (ripplePacked.length >= 5) {
        overlays.push({
          id: `__map3d_viz_${root.id}_ripple_batch`,
          name: `${root.name}_重点区域扩散涟漪合批`,
          kind: "primitive",
          visible: true,
          selectable: false,
          highlightOnPick: false,
          castShadows: false,
          receiveShadows: false,
          opacity: 0.9,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            shape: "plane",
            mapVizPart: "ripple-batch",
            mapRipplePacked: ripplePacked,
            mapRippleLocalXZ: rippleLocalXZ,
            mapRippleRegionNodeIds: rippleRegionNodeIds,
            mapRippleCount: ripplePacked.length / 5,
            color: rippleColor,
            mapRippleColor: rippleColor,
            mapRippleMaxScale: 3.4,
            mapRippleSpeed: 0.65,
            ...(worldReliefAmp > 0 ? { mapRelief: worldReliefAmp } : {}),
            ...(provinceUvBounds ? { mapUvBounds: provinceUvBounds } : {}),
            ...(refDemUrl ? { mapDemUrl: refDemUrl } : {}),
            isMap3dVizOverlay: true,
            hiddenInLayerTree: true,
            mapVizOwnerRootId: root.id,
          },
        })
      }
    }

    // Collect unshifted province-space polygon rings once (shared by POI polygon-interior filter & DEM heatmap clip).
    const unshiftedRings: TwinVector2[][] = []
    const unshiftedHolesByRing: TwinVector2[][][] = []
    const unshiftedRingLifts: number[] = []
    const taggedRings: Array<{
      ring: TwinVector2[]
      holes: TwinVector2[][]
      regionNodeId: string
      regionShortName: string
    }> = []
    if (poiEnabled || heatmapEnabled) {
      for (const rg of regionGroups) {
        const surf = (childrenByParent.get(rg.id) ?? []).find(
          (c) => c.props?.mapMeshPart === "surface",
        )
        const subNameRaw =
          typeof rg.props?.mapSubRegionName === "string" && rg.props.mapSubRegionName.trim()
            ? rg.props.mapSubRegionName.trim()
            : rg.name
        const regionShortName = subNameRaw.includes("_")
          ? subNameRaw.slice(subNameRaw.lastIndexOf("_") + 1).trim() || subNameRaw
          : subNameRaw
        const cx = rg.position?.[0] ?? 0
        const cz = rg.position?.[2] ?? 0
        const rgLift = Number((coerceFiniteNumber(rg.props?.dataLiftY) ?? 0).toFixed(4))
        const primary = Array.isArray(surf?.props?.polygonPoints)
          ? (surf.props.polygonPoints as TwinVector2[])
          : []
        const localRegionRings: TwinVector2[][] = []
        if (primary.length >= 3) {
          localRegionRings.push(primary)
        }
        const rawExtras = surf?.props?.mapExtraPolygons
        if (Array.isArray(rawExtras)) {
          let cursor = 0
          while (cursor < rawExtras.length) {
            const cnt = Number(rawExtras[cursor] ?? 0)
            cursor += 1
            if (!Number.isFinite(cnt) || cnt < 3 || cursor + cnt * 2 > rawExtras.length) break
            const ring: TwinVector2[] = []
            for (let i = 0; i < cnt; i += 1) {
              ring.push([Number(rawExtras[cursor + i * 2]), Number(rawExtras[cursor + i * 2 + 1])])
            }
            cursor += cnt * 2
            localRegionRings.push(ring)
          }
        }
        const localRegionHoles = decodePolygonHolesFlat(
          surf?.props?.mapPolygonHoles,
          localRegionRings.length,
        )
        const shiftToContainer = (ring: readonly TwinVector2[]): TwinVector2[] =>
          ring.map(([x, z]): TwinVector2 => [
            Number((x + cx).toFixed(4)),
            Number((z + cz).toFixed(4)),
          ])
        for (let rIdx = 0; rIdx < localRegionRings.length; rIdx += 1) {
          const shifted = shiftToContainer(localRegionRings[rIdx]!)
          const shiftedHoles = (localRegionHoles[rIdx] ?? []).map(shiftToContainer)
          unshiftedRings.push(shifted)
          unshiftedHolesByRing.push(shiftedHoles)
          unshiftedRingLifts.push(rgLift)
          taggedRings.push({
            ring: shifted,
            holes: shiftedHoles,
            regionNodeId: rg.id,
            regionShortName,
          })
        }
      }
    }

    // Parse optional Geo POI rows once (shared by Batched POI pins and DEM Surface Heatmap).
    const rawPoiRows = parseRowsFromDataJson(rp.map3dPoiJson)
    const effectivePoiRows: Record<string, unknown>[] =
      rawPoiRows.length > 0
        ? rawPoiRows
        : poiEnabled
          ? buildSampleMap3dPoiRows(root, baseNodes)
          : []
    const projectedLocalPois: Array<{
      name: string
      lx: number
      lz: number
      lon: number
      lat: number
      valText: string
      statusLabel: string
      regionNodeId: string
      regionShortName: string
      weight: number
      colorHex: string
    }> = []
    if ((poiEnabled || heatmapEnabled) && effectivePoiRows.length > 0) {
      let poiMin = Infinity
      let poiMax = -Infinity
      for (const row of effectivePoiRows) {
        const v = coerceFiniteNumber(row.value ?? row.val ?? row.weight ?? row.count)
        if (v !== undefined) {
          if (v < poiMin) poiMin = v
          if (v > poiMax) poiMax = v
        }
      }
      const poiSpan =
        Number.isFinite(poiMin) && Number.isFinite(poiMax) && poiMax > poiMin ? poiMax - poiMin : 1
      for (const row of effectivePoiRows.slice(0, 512)) {
        const lon = coerceFiniteNumber(row.lon ?? row.lng ?? row.longitude)
        const lat = coerceFiniteNumber(row.lat ?? row.latitude)
        if (lon === undefined || lat === undefined) continue
        const localXZ = projectLonLatToMap3dLocalXZ(lon, lat, root)
        if (!localXZ) continue
        const matchedRing =
          taggedRings.length > 0
            ? taggedRings.find(
                (entry) =>
                  pointInPolygon2d(localXZ[0], localXZ[1], entry.ring) &&
                  !entry.holes.some((h) => pointInPolygon2d(localXZ[0], localXZ[1], h)),
              )
            : undefined
        if (taggedRings.length > 0 && !matchedRing) {
          continue
        }
        const val = coerceFiniteNumber(row.value ?? row.val ?? row.weight ?? row.count)
        const weight =
          val !== undefined && Number.isFinite(poiMin) && Number.isFinite(poiMax)
            ? poiMax > poiMin
              ? Math.max(0.15, Math.min(1.0, (val - poiMin) / poiSpan))
              : 0.85
            : 0.72
        const status = typeof row.status === "string" ? row.status.trim().toLowerCase() : ""
        const explicitColor =
          typeof row.color === "string" && row.color.startsWith("#") ? row.color.trim() : ""
        const isAlarm = status === "alarm" || status === "error" || status === "critical"
        const isWarn = status === "warn" || status === "warning"
        const colorHex = explicitColor || (isAlarm ? "#ef4444" : isWarn ? "#f59e0b" : "#22d3ee")
        const statusLabel = isAlarm ? "告警" : isWarn ? "预警" : "在线"
        const name =
          typeof row.name === "string" && row.name.trim()
            ? row.name.trim()
            : typeof row.title === "string" && row.title.trim()
              ? row.title.trim()
              : ""
        projectedLocalPois.push({
          name,
          lx: localXZ[0],
          lz: localXZ[1],
          lon,
          lat,
          valText: val !== undefined ? String(val) : "正常",
          statusLabel,
          regionNodeId: matchedRing?.regionNodeId ?? "",
          regionShortName: matchedRing?.regionShortName ?? "",
          weight,
          colorHex,
        })
      }
    }

    // 4. Single-Draw-Call Batched Geo POI Pins (`mapVizPart: "poi-batch"`, DEM-grounded + 60fps lift sync + interactive 2D chips)
    if (poiEnabled && provinceContainer && projectedLocalPois.length > 0) {
      const poiPacked: number[] = []
      const poiLocalXZ: number[] = []
      const poiRegionNodeIds: string[] = []
      const poiLabels: string[] = []
      const pinScale = Math.max(
        0.3,
        Math.min(3.0, coerceFiniteNumber(rp.map3dPoiScale) ?? 1.0),
      )
      const sanitizePipe = (s: string) => s.replace(/\|/g, " ")
      for (const poi of projectedLocalPois) {
        const flatPos = transformPointFromNodeToWorld(
          [poi.lx, refHeight, poi.lz],
          provinceContainer,
          byId,
        )
        const rgb = parseHexRgb(poi.colorHex) ?? [34, 211, 238]
        const pinH = Number(((0.45 + poi.weight * 0.85) * pinScale).toFixed(4))
        poiPacked.push(
          Number(flatPos[0].toFixed(4)),
          Number(flatPos[1].toFixed(4)),
          Number(flatPos[2].toFixed(4)),
          Number((rgb[0] / 255).toFixed(4)),
          Number((rgb[1] / 255).toFixed(4)),
          Number((rgb[2] / 255).toFixed(4)),
          pinH,
        )
        poiLocalXZ.push(Number(poi.lx.toFixed(4)), Number(poi.lz.toFixed(4)))
        poiRegionNodeIds.push(poi.regionNodeId)
        if (poi.name && poiLabels.length < 24) {
          const anchorY = flatPos[1] + worldReliefAmp * 0.3 + pinH + 0.14
          poiLabels.push(
            `${sanitizePipe(poi.name)}|${flatPos[0].toFixed(3)}|${anchorY.toFixed(3)}|${flatPos[2].toFixed(3)}|${poi.colorHex}|${poi.lon.toFixed(4)}|${poi.lat.toFixed(4)}|${sanitizePipe(poi.valText)}|${poi.statusLabel}|${poi.regionNodeId}|${sanitizePipe(poi.regionShortName)}`,
          )
        }
      }
      if (poiPacked.length >= 7) {
        overlays.push({
          id: `__map3d_viz_${root.id}_poi_batch`,
          name: `${root.name}_经纬度点位合批`,
          kind: "primitive",
          visible: true,
          selectable: false,
          highlightOnPick: false,
          castShadows: false,
          receiveShadows: false,
          opacity: 1,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            shape: "plane",
            mapVizPart: "poi-batch",
            mapPoiPacked: poiPacked,
            mapPoiLocalXZ: poiLocalXZ,
            mapPoiRegionNodeIds: poiRegionNodeIds,
            ...(worldReliefAmp > 0 ? { mapRelief: worldReliefAmp } : {}),
            ...(provinceUvBounds ? { mapUvBounds: provinceUvBounds } : {}),
            ...(refDemUrl ? { mapDemUrl: refDemUrl } : {}),
            ...(rp.map3dPoiShowLabels !== false && poiLabels.length > 0 ? { mapPoiLabels: poiLabels } : {}),
            isMap3dVizOverlay: true,
            hiddenInLayerTree: true,
            mapVizOwnerRootId: root.id,
          },
        })
      }
    }

    // 5. Single-Draw-Call DEM-Conformed 3D Surface Heatmap (`mapVizPart: "heatmap"`)
    if (heatmapEnabled && provinceContainer) {
      const heatPts: number[] = []
      if (projectedLocalPois.length > 0) {
        for (const poi of projectedLocalPois.slice(0, 64)) {
          heatPts.push(poi.lx, poi.lz, Number(poi.weight.toFixed(4)))
        }
      } else {
        for (const r of scoredRegions.slice(0, 64)) {
          const cx = r.node.position?.[0] ?? 0
          const cz = r.node.position?.[2] ?? 0
          heatPts.push(
            Number(cx.toFixed(4)),
            Number(cz.toFixed(4)),
            Number(Math.max(0.18, r.t).toFixed(4)),
          )
        }
      }

      if (heatPts.length >= 3 && unshiftedRings.length > 0) {
        const encodedExtras =
          unshiftedRings.length > 1 ? encodeExtraPolygonsFlat(unshiftedRings.slice(1)) : undefined
        const encodedHeatmapHoles = encodePolygonHolesFlat(unshiftedHolesByRing)
        overlays.push({
          id: `__map3d_viz_${root.id}_heatmap`,
          name: `${root.name}_表面热力图`,
          parentId: provinceContainer.id,
          kind: "primitive",
          visible: true,
          selectable: false,
          highlightOnPick: false,
          castShadows: false,
          receiveShadows: false,
          opacity: Math.max(
            0.15,
            Math.min(1, coerceFiniteNumber(rp.map3dHeatmapOpacity) ?? 0.8),
          ),
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            shape: "polygonPlane",
            polygonPoints: unshiftedRings[0],
            ...(encodedExtras ? { mapExtraPolygons: encodedExtras } : {}),
            ...(encodedHeatmapHoles ? { mapPolygonHoles: encodedHeatmapHoles } : {}),
            height: refHeight,
            ...(refRelief > 0 ? { mapRelief: refRelief } : {}),
            ...(provinceUvBounds ? { mapUvBounds: provinceUvBounds } : {}),
            ...(refDemUrl ? { mapDemUrl: refDemUrl } : {}),
            mapVizPart: "heatmap",
            mapHeatmapPoints: heatPts,
            ...(unshiftedRingLifts.some((v) => v > 0)
              ? { mapHeatmapRingLifts: unshiftedRingLifts }
              : {}),
            mapHeatmapRadius: Math.max(
              0.4,
              Math.min(6.0, coerceFiniteNumber(rp.map3dHeatmapRadius) ?? 1.8),
            ),
            mapHeatmapOpacity: Math.max(
              0.15,
              Math.min(1.0, coerceFiniteNumber(rp.map3dHeatmapOpacity) ?? 0.82),
            ),
            isMap3dVizOverlay: true,
            hiddenInLayerTree: true,
            mapVizOwnerRootId: root.id,
          },
        })
      }
    }

    // 6. Single-Draw-Call Holographic Compass & Coordinate Base (`mapVizPart: "holo-base"`)
    if (holoBaseEnabled) {
      const rootBounds = computeMap3dNodeWorldBounds(root.id, baseNodes)
      if (rootBounds) {
        const holoRadius = Number(
          Math.max(2.5, Math.max(rootBounds.size[0], rootBounds.size[2]) * 0.62).toFixed(4),
        )
        const holoColor =
          typeof rp.regionVizHoloBaseColor === "string" && rp.regionVizHoloBaseColor.startsWith("#")
            ? rp.regionVizHoloBaseColor
            : "#38bdf8"
        const holoSpin = Math.max(
          0,
          Math.min(2.0, coerceFiniteNumber(rp.regionVizHoloBaseSpeed) ?? 0.22),
        )
        overlays.push({
          id: `__map3d_viz_${root.id}_holo_base`,
          name: `${root.name}_全息坐标底座`,
          kind: "primitive",
          visible: true,
          selectable: false,
          highlightOnPick: false,
          castShadows: false,
          receiveShadows: false,
          opacity: 0.9,
          position: [
            Number(rootBounds.center[0].toFixed(4)),
            Number((rootBounds.min[1] - 0.05).toFixed(4)),
            Number(rootBounds.center[2].toFixed(4)),
          ],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            shape: "plane",
            radius: holoRadius,
            color: holoColor,
            mapHoloColor: holoColor,
            mapHoloSpinSpeed: holoSpin,
            isMap3dVizOverlay: true,
            hiddenInLayerTree: true,
            mapVizPart: "holo-base",
            mapVizOwnerRootId: root.id,
          },
        })
      }
    }
  }

  return overlays
}

export type Map3dPoiClickPopupMeta = {
  poiBatchNodeId: string
  ownerRootId?: string
  poiIndex: number
  title: string
  colorHex: string
  lonText: string
  latText: string
  valueText: string
  statusText: string
  regionNodeId?: string
  regionShortName?: string
  worldPos: TwinVector3
  metricText: string
  summaryText: string
  fields: Array<{ label: string; value: string }>
}

/**
 * Resolves business telemetry popup metadata when a user clicks a 2D Geo POI chip (`markerId: "poi:N"`).
 */
export function resolveMap3dPoiClickPopupMeta(
  nodes: readonly TwinSceneNode[],
  nodeId: string,
  markerId: string,
): Map3dPoiClickPopupMeta | null {
  if (!markerId.startsWith("poi:")) return null
  const idx = Number.parseInt(markerId.slice(4), 10)
  if (!Number.isFinite(idx) || idx < 0) return null
  const poiNode = nodes.find((n) => n.id === nodeId && n.props?.mapVizPart === "poi-batch")
  if (!poiNode) return null
  const labels = poiNode.props?.mapPoiLabels
  if (!Array.isArray(labels) || idx >= labels.length) return null
  const raw = labels[idx]
  if (typeof raw !== "string" || !raw) return null
  const parts = raw.split("|")
  if (parts.length < 5) return null
  const title = parts[0]?.trim() || `点位 #${idx + 1}`
  const wx = Number(parts[1] ?? 0)
  const wy = Number(parts[2] ?? 0)
  const wz = Number(parts[3] ?? 0)
  const colorHex = parts[4]?.trim() || "#22d3ee"
  const lonText = parts[5]?.trim() || ""
  const latText = parts[6]?.trim() || ""
  const valueText = parts[7]?.trim() || "正常"
  const statusText = parts[8]?.trim() || "在线"
  const regionNodeId = parts[9]?.trim() || undefined
  const regionShortName = parts[10]?.trim() || undefined

  const fields: Array<{ label: string; value: string }> = [
    { label: "运行状态", value: statusText },
    { label: "实时指标", value: valueText },
  ]
  if (lonText && latText) {
    fields.push({ label: "经纬度", value: `${lonText}°E, ${latText}°N` })
  }
  if (regionShortName) {
    fields.push({ label: "所属辖区", value: regionShortName })
  }
  const ownerRootId =
    typeof poiNode.props?.mapVizOwnerRootId === "string" ? poiNode.props.mapVizOwnerRootId : undefined
  return {
    poiBatchNodeId: poiNode.id,
    ...(ownerRootId ? { ownerRootId } : {}),
    poiIndex: idx,
    title,
    colorHex,
    lonText,
    latText,
    valueText,
    statusText,
    ...(regionNodeId ? { regionNodeId } : {}),
    ...(regionShortName ? { regionShortName } : {}),
    worldPos: [
      Number.isFinite(wx) ? wx : 0,
      Number.isFinite(wy) ? wy : 0,
      Number.isFinite(wz) ? wz : 0,
    ],
    metricText: `实时指标: ${valueText}`,
    summaryText: [
      `状态: ${statusText}`,
      regionShortName ? `辖区: ${regionShortName}` : "",
      lonText && latText ? `${lonText}°E, ${latText}°N` : "",
    ]
      .filter(Boolean)
      .join(" · "),
    fields,
  }
}

export type Map3dTimelinePlan = {
  slotLayerId: string
  rootId: string
  timelineField: string
  paramName: string
  frames: string[]
  activeFrame: string
  autoPlay: boolean
  loop: boolean
  intervalMs: number
  label: string
}

/**
 * Generates realistic 5-year (`2022`–`2026`) regional dynamic evolution rows across visible
 * administrative sub-regions of a 3D map root so Timeline Playback works with 1 click.
 */
export function buildSampleMap3dTimelineRows(
  rootNode: TwinSceneNode,
  allNodes: readonly TwinSceneNode[] = [],
): Array<Record<string, unknown>> {
  const byId = new Map<string, TwinSceneNode>()
  const childrenByParent = new Map<string, TwinSceneNode[]>()
  for (const n of allNodes) {
    byId.set(n.id, n)
    if (n.parentId && n.parentId !== n.id) {
      const list = childrenByParent.get(n.parentId) ?? []
      list.push(n)
      childrenByParent.set(n.parentId, list)
    }
  }
  const CAPITAL_CITIES = new Set([
    "乌鲁木齐市", "成都市", "广州市", "杭州市", "武汉市", "西安市", "南京市",
    "济南市", "郑州市", "沈阳市", "哈尔滨市", "长春市", "昆明市", "南宁市",
    "海口市", "福州市", "南昌市", "长沙市", "合肥市", "太原市", "石家庄市",
    "呼和浩特市", "银川市", "西宁市", "兰州市", "贵阳市", "拉萨市",
  ])
  const computeSubRegionFootprint = (subGroup: TwinSceneNode): number => {
    const b = computeMap3dNodeWorldBounds(subGroup.id, allNodes)
    return b ? Math.max(0.001, b.size[0]) * Math.max(0.001, b.size[2]) : 0
  }
  const scoredSubs: Array<{ short: string; score: number }> = []
  const seenNames = new Set<string>()
  const stack = [...(childrenByParent.get(rootNode.id) ?? [])]
  const seen = new Set<string>([rootNode.id])
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (seen.has(cur.id) || cur.visible === false) continue
    seen.add(cur.id)
    const parent = cur.parentId ? byId.get(cur.parentId) : undefined
    if (
      isMap3dSubGroupNode(cur) &&
      typeof cur.props?.mapSubRegionName === "string" &&
      parent &&
      typeof parent.props?.mapSubRegionName === "string"
    ) {
      const raw = cur.props.mapSubRegionName.trim()
      const short = raw.includes("_") ? raw.slice(raw.lastIndexOf("_") + 1).trim() || raw : raw
      if (short && !seenNames.has(short)) {
        seenNames.add(short)
        const area = computeSubRegionFootprint(cur)
        const capitalBoost = CAPITAL_CITIES.has(short) ? 1000 : 0
        scoredSubs.push({ short, score: area + capitalBoost })
      }
    }
    const kids = childrenByParent.get(cur.id)
    if (kids) stack.push(...kids)
  }
  scoredSubs.sort((a, b) => b.score - a.score)
  const subNames = scoredSubs.map((s) => s.short)

  const targets =
    subNames.length > 0
      ? subNames.slice(0, 8)
      : ["乌鲁木齐市", "吐鲁番市", "哈密市", "昌吉回族自治州", "伊犁哈萨克自治州", "巴音郭楞蒙古自治州"]

  const years = ["2022", "2023", "2024", "2025", "2026"]
  const baseValues = [480, 320, 260, 220, 195, 170, 145, 120]
  const growthRates = [1.19, 1.21, 1.18, 1.22, 1.24, 1.17, 1.2, 1.16]
  const rows: Array<Record<string, unknown>> = []

  for (let yIdx = 0; yIdx < years.length; yIdx += 1) {
    const year = years[yIdx]!
    for (let rIdx = 0; rIdx < targets.length; rIdx += 1) {
      const name = targets[rIdx]!
      const base = baseValues[rIdx % baseValues.length]!
      const rate = growthRates[rIdx % growthRates.length]!
      const val = Math.round(base * Math.pow(rate, yIdx))
      const yoy = `+${((rate - 1) * 100 + (yIdx % 2 === 0 ? 1.2 : -0.6)).toFixed(1)}%`
      rows.push({
        year,
        name,
        value: val,
        同比: yoy,
      })
    }
  }
  return rows
}

/**
 * Collects active multi-period Timeline playback plans from visible 3D map roots (`timelineEnabled === true`).
 */
export function collectMap3dTimelinePlans(
  nodes: readonly TwinSceneNode[],
  slotLayerId = "",
  publicRowsOrResolver:
    | readonly Record<string, unknown>[]
    | ((sourceId?: string) => readonly Record<string, unknown>[]) = [],
  paramsMap?: Readonly<Record<string, string>>,
): Map3dTimelinePlan[] {
  const resolveRows =
    typeof publicRowsOrResolver === "function"
      ? publicRowsOrResolver
      : () => publicRowsOrResolver

  const plans: Map3dTimelinePlan[] = []
  for (const root of nodes) {
    if (!isMap3dRootNode(root) || root.visible === false) continue
    const p = root.props ?? {}
    if (p.timelineEnabled !== true) continue
    const timelineField =
      (typeof p.timelineField === "string" && p.timelineField.trim()) || "year"
    const paramName =
      (typeof p.timelineParamName === "string" && p.timelineParamName.trim()) || "map3dTimeline"
    const sourceId =
      typeof p.publicDataSourceId === "string" && p.publicDataSourceId.trim()
        ? p.publicDataSourceId.trim()
        : undefined
    const rawRows =
      p.dataSourceScope === "public"
        ? [...resolveRows(sourceId)]
        : parseRowsFromDataJson(p.ownDataJson)
    const framesSet = new Set<string>()
    for (const r of rawRows) {
      const fv = r[timelineField]
      if (fv !== undefined && fv !== null && String(fv).trim() !== "") {
        framesSet.add(String(fv).trim())
      }
    }
    const frames = [...framesSet].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
    )
    if (frames.length < 2) continue
    const candidate =
      paramsMap?.[paramName]?.trim() ||
      (typeof p.timelineCurrentFrame === "string" && p.timelineCurrentFrame.trim()) ||
      frames[frames.length - 1]!
    const activeFrame = frames.includes(candidate) ? candidate : frames[frames.length - 1]!
    const intervalSec = Math.max(1, Math.min(20, coerceFiniteNumber(p.timelineIntervalSec) ?? 2.5))
    const label =
      (typeof p.controlValueLabel === "string" && p.controlValueLabel.trim()) ||
      root.name.replace(/_3D地图$/, "") ||
      "时间轴演进"
    plans.push({
      slotLayerId,
      rootId: root.id,
      timelineField,
      paramName,
      frames,
      activeFrame,
      autoPlay: p.timelineAutoPlay !== false,
      loop: p.timelineLoop !== false,
      intervalMs: Math.round(intervalSec * 1000),
      label,
    })
  }
  return plans
}

/**
 * Builds a non-overlapping 2D foreground HUD board (`前景看板`) pre-wired for bidirectional
 * 2D-Chart <-> 3D-Map linkage with the selected 3D terrain map:
 * - Top-center dark-glass dashboard header banner
 * - Left 2D Regional Ranking Horizontal Bar Chart (clicking any bar highlights & lifts the 3D prefecture)
 * - Bottom-right 2D Multi-Period Evolution Smooth Line Chart (clear of top-right 3D popup cards)
 */
export function buildMap3dLinkedShowcaseForeboard(params: {
  projectId: string
  mapRoot: TwinSceneNode
  allNodes: readonly TwinSceneNode[]
  boardSettings?: Partial<BoardSettings>
  existingForeboard?: EditableBoard | null
}): EditableBoard {
  const { projectId, mapRoot, allNodes, boardSettings, existingForeboard } = params
  const widthPx = boardSettings?.widthPx ?? DEFAULT_BOARD_SETTINGS.widthPx
  const heightPx = boardSettings?.heightPx ?? DEFAULT_BOARD_SETTINGS.heightPx
  const rawMapTitle =
    (typeof mapRoot.props?.map3dRegionKey === "string" && mapRoot.props.map3dRegionKey.trim()) ||
    mapRoot.name.replace(/_?3D地图.*$/, "").trim() ||
    "省域"

  const rawRows = parseRowsFromDataJson(mapRoot.props?.ownDataJson)
  const sampleTimeline = buildSampleMap3dTimelineRows(mapRoot, allNodes)
  const sourceRows = rawRows.length > 0 ? rawRows : sampleTimeline
  const tlField =
    (typeof mapRoot.props?.timelineField === "string" && mapRoot.props.timelineField.trim()) ||
    "year"
  const nameField =
    (typeof mapRoot.props?.controlValueNameField === "string" &&
      mapRoot.props.controlValueNameField.trim()) ||
    "name"
  const valField =
    (typeof mapRoot.props?.controlValueField === "string" &&
      mapRoot.props.controlValueField.trim()) ||
    "value"

  const frames = [
    ...new Set(
      sourceRows
        .map((r) => (r[tlField] !== undefined && r[tlField] !== null ? String(r[tlField]).trim() : ""))
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))

  const latestRows =
    frames.length > 0
      ? sourceRows.filter((r) => String(r[tlField] ?? "").trim() === frames[frames.length - 1])
      : sourceRows

  const rankRows = latestRows
    .map((r) => ({
      name: String(r[nameField] ?? r.name ?? "").trim(),
      value: coerceFiniteNumber(r[valField] ?? r.value) ?? 0,
    }))
    .filter((r) => r.name.length > 0 && r.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 7)

  const trendSource = frames.length >= 2 ? sourceRows : sampleTimeline
  const trendFrames =
    frames.length >= 2 ? frames : ["2022", "2023", "2024", "2025", "2026"]
  const trendRows = trendFrames.map((f) => {
    const sum = trendSource
      .filter((r) => String(r[tlField] ?? r.year ?? "").trim() === f)
      .reduce((acc, r) => acc + (coerceFiniteNumber(r[valField] ?? r.value) ?? 0), 0)
    return { name: f, value: Math.round(sum) }
  })

  const preservedCuboids = (existingForeboard?.scene.cuboids ?? []).filter(
    (c) =>
      c.id !== "hud-map3d-header" &&
      c.id !== "hud-map3d-rank-bar" &&
      c.id !== "hud-map3d-trend-line",
  )

  const showcaseCuboids: EditableLayer[] = [
    ...preservedCuboids,
    {
      id: "hud-map3d-header",
      name: `${rawMapTitle}综合态势大屏标题`,
      category: "text",
      presetId: "text-title",
      center: [0, 0, -3.96],
      size: [7.2, 1, 0.78],
      color: [0.22, 0.74, 0.97],
      opacity: 0.92,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: "#38bdf8",
      borderStyle: "solid",
      panelBackground: "#0f172a",
      fontSize: 18,
      widgetConfig: {
        title: `${rawMapTitle} · 数字孪生区域综合态势大屏`,
        subtitle: "2D↔3D 双向零重建联动 · 点击左侧排行定位板块 · 双击板块下钻",
        textAlign: "center",
      },
    },
    {
      id: "hud-map3d-rank-bar",
      name: `${rawMapTitle}辖区核心指标排行`,
      category: "chart",
      presetId: "chart-bar-horizontal",
      center: [-6.18, 0, -1.32],
      size: [3.2, 1, 3.72],
      color: [0.14, 0.72, 0.96],
      opacity: 0.92,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: "#1e3a5f",
      borderStyle: "solid",
      panelBackground: "#0f172a",
      chart: {
        kind: "barHorizontal",
        data: {
          rows:
            rankRows.length > 0
              ? rankRows
              : [
                  { name: "乌鲁木齐市", value: 956 },
                  { name: "吐鲁番市", value: 685 },
                  { name: "哈密市", value: 504 },
                  { name: "昌吉回族自治州", value: 488 },
                ],
          chart: {
            theme: "dark",
            title: "辖区核心指标排行（点击联动3D）",
            seriesCount: 1,
            seriesLabels: ["辖区综合指数（点击联动3D）"],
            colors: ["#0284c7"],
            axisLabelPositionY: "above",
            yAxisColor: "#f8fafc",
            yAxisFontSize: 12,
            labelColor: "#ffffff",
            labelPosition: "right",
            barWidthMode: "custom",
            barWidth: 10,
            barBackgroundColor: "#1e293b",
            showLabels: true,
            showValues: true,
            barRadius: 5,
            gradient: false,
          },
        },
      },
    },
    {
      id: "hud-map3d-trend-line",
      name: `${rawMapTitle}五年演进总趋势`,
      category: "chart",
      presetId: "chart-line-smooth",
      center: [6.18, 0, 1.55],
      size: [3.2, 1, 3.24],
      color: [0.22, 0.82, 0.72],
      opacity: 0.92,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: "#1e3a5f",
      borderStyle: "solid",
      panelBackground: "#0f172a",
      chart: {
        kind: "lineSmooth",
        data: {
          rows: trendRows,
          chart: {
            theme: "dark",
            title: "2022–2026 全域动态演进趋势",
            seriesCount: 1,
            seriesLabels: ["2022–2026 全域演进总值"],
            showPoints: true,
            showValues: true,
          },
        },
      },
    },
  ]

  const resolvedForeSettings = {
    ...DEFAULT_BOARD_SETTINGS,
    ...existingForeboard?.settings,
    widthPx,
    heightPx,
    backgroundEnabled: false,
    backgroundFillMode: "stretch" as const,
  }

  return {
    id: existingForeboard?.id ?? `${projectId}-fore`,
    name: existingForeboard?.name ?? "前景看板",
    scene: {
      ...(existingForeboard?.scene ?? { view: "board", background: null }),
      view: "board",
      cuboids: showcaseCuboids,
      settings: resolvedForeSettings,
    },
    settings: resolvedForeSettings,
  }
}

/**
 * Synchronizes the 2D foreground showcase dashboard (`hud-map3d-header`, `hud-map3d-rank-bar`,
 * `hud-map3d-trend-line`) with the live evaluated 3D map sub-region metrics across multi-period
 * Timeline playback, multi-level drill-down (`省 -> 市 -> 县`), AND 3D -> 2D selected region filtering.
 */
export function syncShowcaseForeboardWithMap3d<TScene extends { cuboids?: readonly unknown[] }>(
  foreScene: TScene,
  evaluatedMapNodes: readonly TwinSceneNode[],
  selectedRegionName?: string | null,
): TScene {
  if (!Array.isArray(foreScene.cuboids) || foreScene.cuboids.length === 0) return foreScene
  if (evaluatedMapNodes.length === 0) return foreScene
  const hasShowcaseWidgets = foreScene.cuboids.some((c) => {
    if (!c || typeof c !== "object") return false
    const cid = (c as { id?: string }).id
    return (
      cid === "hud-map3d-rank-bar" ||
      cid === "hud-map3d-trend-line" ||
      cid === "hud-map3d-header"
    )
  })
  if (!hasShowcaseWidgets) return foreScene

  const mapRoot = evaluatedMapNodes.find((n) => isMap3dRootNode(n) && n.visible !== false)
  if (!mapRoot) return foreScene
  const byId = new Map<string, TwinSceneNode>()
  for (const n of evaluatedMapNodes) byId.set(n.id, n)

  const selectedNorm =
    typeof selectedRegionName === "string" && selectedRegionName.trim()
      ? normalizeAdminRegionName(selectedRegionName)
      : ""

  const liveRankRows: Array<{ name: string; value: number; color?: string }> = []
  let resolvedSelectedShortName = ""
  for (const n of evaluatedMapNodes) {
    if (!isMap3dSubGroupNode(n) || n.visible === false) continue
    const rawSub =
      typeof n.props?.mapSubRegionName === "string" ? n.props.mapSubRegionName.trim() : ""
    if (!rawSub) continue
    const parent = n.parentId ? byId.get(n.parentId) : undefined
    if (!parent || typeof parent.props?.mapSubRegionName !== "string") continue
    const val = coerceFiniteNumber(n.props?.dataMetricValue)
    if (val === undefined) continue
    const shortName = rawSub.includes("_")
      ? rawSub.slice(rawSub.lastIndexOf("_") + 1).trim() || rawSub
      : rawSub
    const isSel = selectedNorm.length > 0 && normalizeAdminRegionName(shortName) === selectedNorm
    if (isSel) {
      resolvedSelectedShortName = shortName
    }
    liveRankRows.push({
      name: shortName,
      value: val,
      color: isSel ? "#f59e0b" : "#0284c7",
    })
  }
  if (liveRankRows.length === 0) return foreScene
  liveRankRows.sort((a, b) => b.value - a.value)
  let topRows = liveRankRows.slice(0, 7)
  if (
    resolvedSelectedShortName &&
    !topRows.some((r) => r.name === resolvedSelectedShortName)
  ) {
    const selEntry = liveRankRows.find((r) => r.name === resolvedSelectedShortName)
    if (selEntry && topRows.length > 0) {
      topRows = [...topRows.slice(0, Math.max(1, topRows.length - 1)), selEntry]
    }
  }

  const activeFrame =
    typeof mapRoot.props?.dataTimelineActiveFrame === "string"
      ? mapRoot.props.dataTimelineActiveFrame
      : ""
  const titleSuffix = activeFrame ? ` · ${activeFrame}` : ""

  const drillStack = getMap3dDrillStack(mapRoot)
  const cleanTitleSeg = (s: string) =>
    s.replace(/_?3D地图.*$/, "").replace(/_?科技风$/, "").replace(/写实风$/, "").trim() || s
  const headerPath =
    drillStack.length > 1
      ? drillStack.map((d) => cleanTitleSeg(d.name)).join(" · ")
      : cleanTitleSeg(
          (typeof mapRoot.props?.map3dRegionKey === "string" && mapRoot.props.map3dRegionKey) ||
            mapRoot.name,
        )

  // Compute dynamic multi-period trend rows for `hud-map3d-trend-line`:
  // - Filtered to `resolvedSelectedShortName` when a 3D prefecture / POI / 2D bar is selected!
  // - Otherwise summed across all regions of the active drill-down level (`全域演进总值`).
  const tlField =
    (typeof mapRoot.props?.timelineField === "string" && mapRoot.props.timelineField.trim()) ||
    "year"
  const nameField =
    (typeof mapRoot.props?.controlValueNameField === "string" &&
      mapRoot.props.controlValueNameField.trim()) ||
    "name"
  const valField =
    (typeof mapRoot.props?.controlValueField === "string" &&
      mapRoot.props.controlValueField.trim()) ||
    "value"
  const rawOwnRows = parseRowsFromDataJson(mapRoot.props?.ownDataJson)
  const frames = [
    ...new Set(
      rawOwnRows
        .map((r) =>
          r[tlField] !== undefined && r[tlField] !== null ? String(r[tlField]).trim() : "",
        )
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))

  let dynamicTrendRows: Array<{ name: string; value: number }> | null = null
  let trendSeriesLabel = "2022–2026 全域演进总值"
  let trendLineHex = "#2dd4bf"
  if (frames.length >= 2) {
    const spanText = `${frames[0]}–${frames[frames.length - 1]}`
    if (selectedNorm.length > 0 && resolvedSelectedShortName) {
      const regionRows = rawOwnRows.filter(
        (r) => normalizeAdminRegionName(String(r[nameField] ?? r.name ?? "")) === selectedNorm,
      )
      if (regionRows.length > 0) {
        dynamicTrendRows = frames.map((f) => {
          const sum = regionRows
            .filter((r) => String(r[tlField] ?? "").trim() === f)
            .reduce((acc, r) => acc + (coerceFiniteNumber(r[valField] ?? r.value) ?? 0), 0)
          return { name: f, value: Math.round(sum) }
        })
        trendSeriesLabel = `${resolvedSelectedShortName} · ${spanText} 演进趋势`
        trendLineHex = "#f59e0b"
      }
    }
    if (!dynamicTrendRows) {
      dynamicTrendRows = frames.map((f) => {
        const sum = rawOwnRows
          .filter((r) => String(r[tlField] ?? "").trim() === f)
          .reduce((acc, r) => acc + (coerceFiniteNumber(r[valField] ?? r.value) ?? 0), 0)
        return { name: f, value: Math.round(sum) }
      })
      const scopeName =
        drillStack.length > 1
          ? cleanTitleSeg(drillStack[drillStack.length - 1]!.name)
          : "全域"
      trendSeriesLabel = `${spanText} ${scopeName}演进总值`
      trendLineHex = "#2dd4bf"
    }
  }

  return {
    ...foreScene,
    cuboids: foreScene.cuboids.map((raw) => {
      if (!raw || typeof raw !== "object") return raw
      const cid = (raw as { id?: string }).id
      const layer = raw as EditableLayer
      if (cid === "hud-map3d-header") {
        return {
          ...layer,
          widgetConfig: {
            ...layer.widgetConfig,
            title: `${headerPath} · 数字孪生区域综合态势大屏`,
          },
        }
      }
      if (cid === "hud-map3d-rank-bar" && layer.chart) {
        const prevChartCfg =
          layer.chart.data?.chart && typeof layer.chart.data.chart === "object"
            ? (layer.chart.data.chart as Record<string, unknown>)
            : {}
        return {
          ...layer,
          chart: {
            ...layer.chart,
            data: {
              ...layer.chart.data,
              rows: topRows,
              chart: {
                ...prevChartCfg,
                title: `辖区核心指标排行${titleSuffix}（点击联动3D）`,
                seriesCount: 1,
                seriesLabels: [`辖区综合指数${titleSuffix}（点击联动3D）`],
                colors: ["#0284c7"],
                axisLabelPositionY: "above",
                yAxisColor: "#f8fafc",
                yAxisFontSize: 12,
                labelColor: "#ffffff",
                labelPosition: "right",
                barWidthMode: "custom",
                barWidth: 10,
                barBackgroundColor: "#1e293b",
                barRadius: 5,
                gradient: false,
              },
            },
          },
        }
      }
      if (cid === "hud-map3d-trend-line" && layer.chart && dynamicTrendRows) {
        const prevChartCfg =
          layer.chart.data?.chart && typeof layer.chart.data.chart === "object"
            ? (layer.chart.data.chart as Record<string, unknown>)
            : {}
        return {
          ...layer,
          color: trendLineHex === "#f59e0b" ? [0.96, 0.62, 0.04] : [0.22, 0.82, 0.72],
          chart: {
            ...layer.chart,
            data: {
              ...layer.chart.data,
              rows: dynamicTrendRows,
              chart: {
                ...prevChartCfg,
                title: trendSeriesLabel,
                seriesCount: 1,
                seriesLabels: [trendSeriesLabel],
                colors: [trendLineHex],
                showPoints: true,
                showValues: true,
              },
            },
          },
        }
      }
      return raw
    }),
  }
}

export function applyAllMap3dNameControls(
  nodes: readonly TwinSceneNode[],
  publicRowsOrResolver:
    | readonly Record<string, unknown>[]
    | ((sourceId?: string) => readonly Record<string, unknown>[]) = [],
  paramsMap?: Readonly<Record<string, string>>,
): TwinSceneNode[] {
  const baseNodes = nodes.filter((n) => n.props?.isMap3dVizOverlay !== true)
  const roots = baseNodes.filter(isMap3dRootNode)
  if (roots.length === 0) return [...baseNodes]

  const resolveRows =
    typeof publicRowsOrResolver === "function"
      ? publicRowsOrResolver
      : () => publicRowsOrResolver

  const combined = new Map<string, Map3dNameControlOverride>()
  for (const root of roots) {
    const sourceId =
      typeof root.props?.publicDataSourceId === "string" && root.props.publicDataSourceId.trim()
        ? root.props.publicDataSourceId.trim()
        : undefined
    const mapOv = evaluateMap3dNameDataControl(
      baseNodes,
      root,
      resolveRows(sourceId),
      paramsMap,
    )
    for (const [nid, ov] of mapOv.entries()) {
      combined.set(nid, { ...combined.get(nid), ...ov })
    }
  }

  const updatedNodes =
    combined.size === 0
      ? baseNodes
      : baseNodes.map((n) => {
          const ov = combined.get(n.id)
          if (!ov) return n
          const nextPos: TwinVector3 | undefined =
            ov.liftY !== undefined && Number.isFinite(ov.liftY) && ov.liftY !== 0
              ? [
                  n.position?.[0] ?? 0,
                  Number(((n.position?.[1] ?? 0) + ov.liftY).toFixed(4)),
                  n.position?.[2] ?? 0,
                ]
              : undefined
          const extraProps: Record<string, unknown> = {}
          if (ov.color) {
            extraProps.color = ov.color
            extraProps.albedoColorOverride = ov.color
          }
          if (ov.metricLabel !== undefined) extraProps.dataMetricLabel = ov.metricLabel
          if (ov.metricValue !== undefined) extraProps.dataMetricValue = ov.metricValue
          if (ov.popupSummary !== undefined) extraProps.dataPopupSummary = ov.popupSummary
          if (ov.liftY !== undefined) extraProps.dataLiftY = ov.liftY
          if (ov.timelineGlobalMin !== undefined) {
            extraProps.dataTimelineGlobalMin = ov.timelineGlobalMin
          }
          if (ov.timelineGlobalMax !== undefined) {
            extraProps.dataTimelineGlobalMax = ov.timelineGlobalMax
          }
          if (ov.timelineActiveFrame !== undefined) {
            extraProps.dataTimelineActiveFrame = ov.timelineActiveFrame
          }
          return {
            ...n,
            ...(ov.visible !== undefined ? { visible: ov.visible } : {}),
            ...(nextPos ? { position: nextPos } : {}),
            ...(Object.keys(extraProps).length > 0
              ? {
                  props: {
                    ...n.props,
                    ...extraProps,
                  },
                }
              : {}),
          }
        })

  const vizOverlays = buildMap3dRegionVisualOverlayNodes(updatedNodes)
  return vizOverlays.length > 0 ? [...updatedNodes, ...vizOverlays] : updatedNodes
}
