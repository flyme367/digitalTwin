import { lonLatAltToEnu } from "@/lib/twinDataBinding"
import {
  createDefaultTwinCamera,
  type TwinCameraDef,
  type TwinMaterialDef,
  type TwinPbrMaterialConfig,
  type TwinSceneDocument,
  type TwinSceneNode,
  type TwinVector3,
  type TwinWorldOriginSettings,
} from "@/lib/twinSceneTypes"

const WGS84_SEMI_MAJOR_M = 6378137.0
const WGS84_ECCENTRICITY_SQ = 6.694379990141316e-3
const RAD_TO_DEG = 180 / Math.PI
const DEG_TO_RAD = Math.PI / 180

function geodeticToEcef(lonDeg: number, latDeg: number, altM: number): TwinVector3 {
  const latRad = Math.max(-90, Math.min(90, latDeg)) * DEG_TO_RAD
  const lonRad = lonDeg * DEG_TO_RAD
  const sinLat = Math.sin(latRad)
  const cosLat = Math.cos(latRad)
  const sinLon = Math.sin(lonRad)
  const cosLon = Math.cos(lonRad)
  const n = WGS84_SEMI_MAJOR_M / Math.sqrt(1.0 - WGS84_ECCENTRICITY_SQ * sinLat * sinLat)
  return [
    (n + altM) * cosLat * cosLon,
    (n + altM) * cosLat * sinLon,
    (n * (1.0 - WGS84_ECCENTRICITY_SQ) + altM) * sinLat,
  ]
}

function ecefToGeodetic(x: number, y: number, z: number): TwinVector3 {
  const lonRad = Math.atan2(y, x)
  const p = Math.hypot(x, y)
  let latRad = Math.atan2(z, Math.max(1e-9, p * (1.0 - WGS84_ECCENTRICITY_SQ)))
  let altM = 0
  for (let i = 0; i < 6; i += 1) {
    const sinLat = Math.sin(latRad)
    const cosLat = Math.cos(latRad)
    const n = WGS84_SEMI_MAJOR_M / Math.sqrt(1.0 - WGS84_ECCENTRICITY_SQ * sinLat * sinLat)
    altM =
      Math.abs(cosLat) > 1e-6
        ? p / cosLat - n
        : z / (sinLat >= 0 ? Math.max(1e-9, sinLat) : Math.min(-1e-9, sinLat)) -
          n * (1.0 - WGS84_ECCENTRICITY_SQ)
    latRad = Math.atan2(z + WGS84_ECCENTRICITY_SQ * n * sinLat, Math.max(1e-9, p))
  }
  return [lonRad * RAD_TO_DEG, latRad * RAD_TO_DEG, altM]
}

/**
 * Exact closed-form WGS84 inverse of `lonLatAltToEnu`: converts Bevy right-handed Y-up ENU
 * coordinates `(East = +X, Up = +Y, South = +Z / North = -Z)` back into `[lonDeg, latDeg, altM]`.
 */
export function enuToLonLatAlt(
  enu: TwinVector3,
  origin?: TwinWorldOriginSettings,
): TwinVector3 {
  const originLon = origin?.lon ?? 120.0
  const originLat = origin?.lat ?? 30.28
  const originAlt = origin?.alt ?? 0.0
  if (
    !Number.isFinite(enu[0]) ||
    !Number.isFinite(enu[1]) ||
    !Number.isFinite(enu[2]) ||
    !Number.isFinite(originLon) ||
    !Number.isFinite(originLat) ||
    !Number.isFinite(originAlt)
  ) {
    return [originLon, originLat, originAlt]
  }
  const east = enu[0]
  const up = enu[1]
  const north = -enu[2]

  const latRad = Math.max(-90, Math.min(90, originLat)) * DEG_TO_RAD
  const lonRad = originLon * DEG_TO_RAD
  const sinLat = Math.sin(latRad)
  const cosLat = Math.cos(latRad)
  const sinLon = Math.sin(lonRad)
  const cosLon = Math.cos(lonRad)

  const dx = -sinLon * east - sinLat * cosLon * north + cosLat * cosLon * up
  const dy = cosLon * east - sinLat * sinLon * north + cosLat * sinLon * up
  const dz = cosLat * north + sinLat * up

  const o = geodeticToEcef(originLon, originLat, originAlt)
  return ecefToGeodetic(o[0] + dx, o[1] + dy, o[2] + dz)
}

/* ============================================================================
 * Official Manual `导入模型对齐GIS底图（3D）` (`bpzzolfv1ngn6115`)
 * ========================================================================== */

export interface GisBasemapOrthoRegistrationOptions {
  /** Orthographic viewport width in meters (`1920` = 1x 1920×1080m, `3840` = 2x 3840×2160m). */
  orthoWidthM?: number
  /** Target camera ID (defaults to `sceneSettings.mainCameraId` or first camera). */
  cameraId?: string
  /** Optional center `[X, Y, Z]` in scene ENU meters (defaults to `[0, 0, 0]`). */
  targetCenter?: TwinVector3
  /** Disable clouds & fog for crisp DCC basemap reference capture. */
  clearCloudsAndFog?: boolean
}

/**
 * Configures a camera as a top-down nadir orthographic GIS basemap registration view
 * (`正交视图`, `正交宽度 1920m / 3840m`, target `(0,0,0)`, horizontal `90°`, vertical `0°`).
 */
export function buildGisBasemapOrthoCaptureCamera(
  cam: TwinCameraDef,
  orthoWidthM = 1920,
  targetCenter: TwinVector3 = [0, 0, 0],
): TwinCameraDef {
  const safeWidth = Math.max(10, Number.isFinite(orthoWidthM) ? orthoWidthM : 1920)
  const altitude = Math.max(2000, safeWidth * 1.25)
  const farClip = Math.max(cam.far ?? 10000, altitude * 3)
  const nearClip = Math.min(cam.near ?? 1, 1)
  return {
    ...cam,
    kind: "arcRotate",
    ortho: true,
    orthoWidth: safeWidth,
    near: nearClip,
    far: farClip,
    zDistance: [nearClip, farClip],
    pose: {
      // Slight +Z epsilon (`0.01m`) keeps nadir look vector deterministic (`alpha=90°, beta≈0°`).
      position: [targetCenter[0], targetCenter[1] + altitude, targetCenter[2] + 0.01],
      target: [...targetCenter],
    },
  }
}

/**
 * Applies top-down GIS orthographic basemap registration (`1920m` or `3840m`) to `scene`.
 */
export function applyGisBasemapOrthoRegistrationScene<T extends TwinSceneDocument>(
  scene: T,
  options: GisBasemapOrthoRegistrationOptions = {},
): T {
  const cameras = scene.cameras?.length ? scene.cameras : [createDefaultTwinCamera()]
  const targetId = options.cameraId ?? scene.sceneSettings?.mainCameraId ?? cameras[0]!.id
  const widthM = options.orthoWidthM ?? 1920
  const center = options.targetCenter ?? [0, 0, 0]
  const nextCameras = cameras.map((cam) =>
    cam.id === targetId ? buildGisBasemapOrthoCaptureCamera(cam, widthM, center) : cam,
  )
  return {
    ...scene,
    cameras: nextCameras,
    ...(options.clearCloudsAndFog && scene.sky
      ? {
          sky: {
            ...scene.sky,
            ...(scene.sky.clouds ? { clouds: { ...scene.sky.clouds, enabled: false } } : {}),
            ...(scene.sky.fog ? { fog: { ...scene.sky.fog, enabled: false } } : {}),
          },
        }
      : {}),
  }
}

export interface GisModelGeodeticAlignParams {
  lon: number
  lat: number
  alt?: number
  headingDeg?: number
}

/**
 * Aligns a 3D model / group node onto the GIS basemap at WGS84 `(lon, lat, alt)` relative to
 * `worldOrigin`, updating `position`, optional Y-axis `rotationDeg[1]`, and `props.gisAlignedLonLatAlt`.
 */
export function alignModelNodeToGisLonLat(
  node: TwinSceneNode,
  params: GisModelGeodeticAlignParams,
  worldOrigin?: TwinWorldOriginSettings,
): TwinSceneNode {
  const alt = Number.isFinite(params.alt) ? (params.alt as number) : 0
  const enu = lonLatAltToEnu(params.lon, params.lat, alt, worldOrigin)
  const roundedPos: TwinVector3 = [
    Number(enu[0].toFixed(3)),
    Number(enu[1].toFixed(3)),
    Number(enu[2].toFixed(3)),
  ]
  const prevRot: TwinVector3 = node.rotationDeg ? [...node.rotationDeg] : [0, 0, 0]
  if (typeof params.headingDeg === "number" && Number.isFinite(params.headingDeg)) {
    prevRot[1] = params.headingDeg
  }
  return {
    ...node,
    position: roundedPos,
    rotationDeg: prevRot,
    props: {
      ...node.props,
      gisAlignedLonLatAlt: [params.lon, params.lat, alt],
    },
  }
}

/* ============================================================================
 * 3D Spatial Measurement Toolset (`测绘：距离 / 面积 / 坐标`)
 * Official Manual: `mtw6lqq7be0yhslz`, `qvx65w39aouq4adx`, `at80ga4x4r3chbk7`
 * ========================================================================== */

export type TwinSpatialMeasureMode = "none" | "distance" | "area" | "coordinate"

export interface DistanceVertexMetric {
  point: TwinVector3
  segmentMeters: number
  cumulativeMeters: number
  cumulativeLabel: string
}

export interface PolylineDistanceMeasurement {
  vertices: DistanceVertexMetric[]
  totalMeters: number
  totalLabel: string
}

export interface PolygonAreaMeasurement {
  points: TwinVector3[]
  planarAreaSqM: number
  surfaceAreaSqM: number
  perimeterMeters: number
  centroid: TwinVector3
  areaLabel: string
  perimeterLabel: string
}

export interface CoordinatePointMeasurement {
  enuPoint: TwinVector3
  shanhaibiSpaceXzy: TwinVector3
  lonLatAlt: TwinVector3
  enuLabel: string
  lonLatAltLabel: string
}

export function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return "0.00 m"
  if (meters >= 1000) return `${(meters / 1000).toFixed(3)} km`
  return `${meters.toFixed(2)} m`
}

export function formatAreaSqMeters(sqMeters: number): string {
  if (!Number.isFinite(sqMeters) || sqMeters <= 0) return "0.00 m²"
  if (sqMeters >= 1_000_000) return `${(sqMeters / 1_000_000).toFixed(4)} km²`
  if (sqMeters >= 10_000) return `${(sqMeters / 10_000).toFixed(2)} 公顷 (${sqMeters.toFixed(0)} m²)`
  return `${sqMeters.toFixed(2)} m²`
}

function dist3d(a: TwinVector3, b: TwinVector3): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

/**
 * Computes segment and cumulative 3D polyline distances from origin vertex (`0.00 m -> ...`),
 * matching ShanHaiBi `距离测量` (`mtw6lqq7be0yhslz`).
 */
export function computePolylineDistanceMeasurement(
  points: readonly TwinVector3[],
): PolylineDistanceMeasurement {
  let cumulative = 0
  const vertices: DistanceVertexMetric[] = points.map((pt, idx) => {
    const seg = idx === 0 ? 0 : dist3d(points[idx - 1]!, pt)
    cumulative += seg
    return {
      point: [...pt],
      segmentMeters: seg,
      cumulativeMeters: cumulative,
      cumulativeLabel: idx === 0 ? "起点 0 m" : formatDistanceMeters(cumulative),
    }
  })
  return {
    vertices,
    totalMeters: cumulative,
    totalLabel: formatDistanceMeters(cumulative),
  }
}

/**
 * Computes horizontal XZ Shoelace planar area, 3D triangulated surface area, perimeter, and
 * centroid for `>= 3` vertices, matching ShanHaiBi `面积测量` (`qvx65w39aouq4adx`).
 */
export function computePolygonAreaMeasurement(
  points: readonly TwinVector3[],
): PolygonAreaMeasurement {
  const cloned = points.map((p): TwinVector3 => [...p])
  if (cloned.length === 0) {
    return {
      points: [],
      planarAreaSqM: 0,
      surfaceAreaSqM: 0,
      perimeterMeters: 0,
      centroid: [0, 0, 0],
      areaLabel: "0.00 m²",
      perimeterLabel: "0.00 m",
    }
  }
  const sum: TwinVector3 = [0, 0, 0]
  for (const p of cloned) {
    sum[0] += p[0]
    sum[1] += p[1]
    sum[2] += p[2]
  }
  const centroid: TwinVector3 = [
    sum[0] / cloned.length,
    sum[1] / cloned.length,
    sum[2] / cloned.length,
  ]
  if (cloned.length < 3) {
    const perim = cloned.length === 2 ? dist3d(cloned[0]!, cloned[1]!) : 0
    return {
      points: cloned,
      planarAreaSqM: 0,
      surfaceAreaSqM: 0,
      perimeterMeters: perim,
      centroid,
      areaLabel: "0.00 m²",
      perimeterLabel: formatDistanceMeters(perim),
    }
  }

  let twiceShoelace = 0
  let perimeter = 0
  for (let i = 0; i < cloned.length; i += 1) {
    const cur = cloned[i]!
    const next = cloned[(i + 1) % cloned.length]!
    twiceShoelace += cur[0] * next[2] - next[0] * cur[2]
    perimeter += dist3d(cur, next)
  }
  const planarArea = Math.abs(twiceShoelace) * 0.5

  // Newell / fan 3D surface area around centroid so sloped roofs/terrains are accurately measured.
  let surfaceArea = 0
  for (let i = 0; i < cloned.length; i += 1) {
    const a = cloned[i]!
    const b = cloned[(i + 1) % cloned.length]!
    const ux = a[0] - centroid[0]
    const uy = a[1] - centroid[1]
    const uz = a[2] - centroid[2]
    const vx = b[0] - centroid[0]
    const vy = b[1] - centroid[1]
    const vz = b[2] - centroid[2]
    const cx = uy * vz - uz * vy
    const cy = uz * vx - ux * vz
    const cz = ux * vy - uy * vx
    surfaceArea += 0.5 * Math.hypot(cx, cy, cz)
  }

  const primaryArea = Math.max(planarArea, surfaceArea)
  return {
    points: cloned,
    planarAreaSqM: planarArea,
    surfaceAreaSqM: surfaceArea,
    perimeterMeters: perimeter,
    centroid,
    areaLabel: formatAreaSqMeters(primaryArea),
    perimeterLabel: formatDistanceMeters(perimeter),
  }
}

/**
 * Computes dual local-3D + WGS84 geodetic coordinates for a picked 3D world point,
 * matching ShanHaiBi `坐标测量` (`at80ga4x4r3chbk7`).
 */
export function computeCoordinateMeasurement(
  point: TwinVector3,
  worldOrigin?: TwinWorldOriginSettings,
): CoordinatePointMeasurement {
  const enuPoint: TwinVector3 = [point[0], point[1], point[2]]
  const shanhaibiSpaceXzy: TwinVector3 = [point[0], point[2], point[1]]
  const lonLatAlt = enuToLonLatAlt(enuPoint, worldOrigin)
  return {
    enuPoint,
    shanhaibiSpaceXzy,
    lonLatAlt,
    enuLabel: `X: ${enuPoint[0].toFixed(2)}m, Y: ${enuPoint[1].toFixed(2)}m, Z: ${enuPoint[2].toFixed(2)}m`,
    lonLatAltLabel: `${lonLatAlt[0].toFixed(6)}°E, ${lonLatAlt[1].toFixed(6)}°N, ${lonLatAlt[2].toFixed(2)}m`,
  }
}

/* ============================================================================
 * `MAX转材质` Standard PBR Normalizer & `网格模型实例` Duplicate Batcher
 * Official Manual: `ezo83sdzg9phrsbq`, `gcocekpizalsxg4c`, `olh4cs8s6305zf84`
 * ========================================================================== */

export interface MaxPbrConversionResult<T extends TwinSceneDocument> {
  scene: T
  normalizedMaterialCount: number
  groundDoubleSidedFixedCount: number
}

/**
 * Normalizes a legacy 3ds Max / V-Ray / FBX-exported material definition into a valid
 * metallic-roughness PBR material (`MAX转材质`):
 * - Clamps invalid/extreme IOR (`NaN`, `< 1`, `> 3`) to standard dielectric `1.5`.
 * - Converts legacy `glossiness` / `specularLevel` hints (if present) into `roughness` / `metallic`.
 * - Ensures `lit: true`, `unlit: false`, finite `[0..1]` `roughness`, `metallic`, `alpha`.
 * - When `isGroundSurface` is true, sets `backfaceCulling: false` per manual tip (`处于地面上的模型建议关闭背面剔除`).
 */
export function normalizeMaxDccMaterialDef(
  mat: TwinMaterialDef,
  isGroundSurface = false,
): { material: TwinMaterialDef; changed: boolean } {
  if (mat.kind !== "pbr") {
    return { material: mat, changed: false }
  }
  const rawPbr = (mat.pbr ?? {}) as TwinPbrMaterialConfig & {
    glossiness?: number
    vrayGlossiness?: number
    coronaGlossiness?: number
    reflectionGlossiness?: number
    specularLevel?: number
    metalness?: number
    opacity?: number
  }
  let changed = false
  const nextPbr: TwinPbrMaterialConfig = { ...mat.pbr }

  const rawIor = rawPbr.ior
  if (rawIor === undefined || !Number.isFinite(rawIor) || rawIor < 1.0 || rawIor > 3.0) {
    nextPbr.ior = 1.5
    if (rawIor !== 1.5) changed = true
  }

  const gloss =
    typeof rawPbr.glossiness === "number" && Number.isFinite(rawPbr.glossiness)
      ? rawPbr.glossiness
      : typeof rawPbr.vrayGlossiness === "number" && Number.isFinite(rawPbr.vrayGlossiness)
        ? rawPbr.vrayGlossiness
        : typeof rawPbr.coronaGlossiness === "number" && Number.isFinite(rawPbr.coronaGlossiness)
          ? rawPbr.coronaGlossiness
          : typeof rawPbr.reflectionGlossiness === "number" &&
              Number.isFinite(rawPbr.reflectionGlossiness)
            ? rawPbr.reflectionGlossiness
            : undefined
  if (gloss !== undefined) {
    const normalizedGloss = gloss > 1 ? Math.min(100, gloss) / 100 : Math.max(0, Math.min(1, gloss))
    nextPbr.roughness = Number((1 - normalizedGloss).toFixed(3))
    changed = true
  } else if (
    nextPbr.roughness === undefined ||
    !Number.isFinite(nextPbr.roughness) ||
    nextPbr.roughness < 0 ||
    nextPbr.roughness > 1
  ) {
    nextPbr.roughness = 0.55
    changed = true
  }

  if (typeof rawPbr.metalness === "number" && Number.isFinite(rawPbr.metalness)) {
    const normMetal =
      rawPbr.metalness > 1 ? Math.min(100, rawPbr.metalness) / 100 : Math.max(0, Math.min(1, rawPbr.metalness))
    nextPbr.metallic = Number(normMetal.toFixed(3))
    changed = true
  }

  if (typeof rawPbr.opacity === "number" && Number.isFinite(rawPbr.opacity)) {
    const normAlpha =
      rawPbr.opacity > 1 ? Math.min(100, rawPbr.opacity) / 100 : Math.max(0, Math.min(1, rawPbr.opacity))
    if (nextPbr.alpha !== normAlpha) {
      nextPbr.alpha = Number(normAlpha.toFixed(3))
      if (normAlpha < 0.99 && nextPbr.transparencyMode !== "alphaBlend") {
        nextPbr.transparencyMode = "alphaBlend"
      }
      changed = true
    }
  }

  if (typeof rawPbr.specularLevel === "number" && Number.isFinite(rawPbr.specularLevel)) {
    const specNorm =
      rawPbr.specularLevel > 1
        ? Math.min(100, rawPbr.specularLevel) / 100
        : Math.max(0, Math.min(1, rawPbr.specularLevel))
    nextPbr.f0Coeff = Number(Math.max(0.04, Math.min(1, specNorm)).toFixed(3))
    changed = true
  }

  if (
    nextPbr.metallic === undefined ||
    !Number.isFinite(nextPbr.metallic) ||
    nextPbr.metallic < 0 ||
    nextPbr.metallic > 1
  ) {
    nextPbr.metallic = 0.0
    changed = true
  }

  if (nextPbr.unlit || nextPbr.disableLighting || nextPbr.lit === false) {
    nextPbr.lit = true
    nextPbr.unlit = false
    nextPbr.disableLighting = false
    changed = true
  }

  if (
    nextPbr.emissiveIntensity !== undefined &&
    (!Number.isFinite(nextPbr.emissiveIntensity) ||
      nextPbr.emissiveIntensity < 0 ||
      nextPbr.emissiveIntensity > 20)
  ) {
    nextPbr.emissiveIntensity = Math.max(0, Math.min(5, Number(nextPbr.emissiveIntensity) || 1))
    changed = true
  }

  if (isGroundSurface && nextPbr.backfaceCulling !== false) {
    nextPbr.backfaceCulling = false
    changed = true
  }

  if (!changed) return { material: mat, changed: false }
  return {
    material: {
      ...mat,
      pbr: nextPbr,
    },
    changed: true,
  }
}

/**
 * Applies `MAX转材质` PBR normalization across either a specific node's material (`targetNodeId`)
 * or all PBR materials in `scene`.
 */
export function convertMaxOrDccMaterialsToStandardPbr<T extends TwinSceneDocument>(
  scene: T,
  targetNodeId?: string,
): MaxPbrConversionResult<T> {
  const nodes = scene.nodes ?? []
  const materials = scene.materials ?? []
  const groundMatIds = new Set<string>()
  for (const n of nodes) {
    if (!n.materialId) continue
    const lowerName = n.name.toLowerCase()
    const posY = n.position?.[1] ?? 0
    if (
      Math.abs(posY) <= 0.15 &&
      (lowerName.includes("ground") ||
        lowerName.includes("floor") ||
        lowerName.includes("road") ||
        lowerName.includes("地面") ||
        lowerName.includes("道路") ||
        lowerName.includes("地板") ||
        n.props?.primitive === "plane")
    ) {
      groundMatIds.add(n.materialId)
    }
  }

  const targetNode = targetNodeId ? nodes.find((n) => n.id === targetNodeId) : undefined
  let targetMatId = targetNode?.materialId
  let nextNodes = nodes
  let nextMaterials = materials
  let normalizedMaterialCount = 0
  let groundDoubleSidedFixedCount = 0

  // If a specific model node was targeted and has no explicit `materialId` yet, create & bind a clean PBR material.
  if (targetNode && !targetMatId) {
    const newMatId = `mat-pbr-${targetNode.id}`
    const isGround =
      Math.abs(targetNode.position?.[1] ?? 0) <= 0.15 &&
      (targetNode.name.includes("地面") || targetNode.name.toLowerCase().includes("ground"))
    const createdMat: TwinMaterialDef = {
      id: newMatId,
      name: `${targetNode.name} 标准PBR`,
      kind: "pbr",
      pbr: {
        lit: true,
        unlit: false,
        ior: 1.5,
        roughness: 0.55,
        metallic: 0.0,
        albedoColor: "#e2e8f0",
        backfaceCulling: !isGround,
      },
    }
    targetMatId = newMatId
    nextMaterials = [...materials, createdMat]
    nextNodes = nodes.map((n) => (n.id === targetNode.id ? { ...n, materialId: newMatId } : n))
    normalizedMaterialCount = 1
    if (isGround) groundDoubleSidedFixedCount = 1
    return {
      scene: {
        ...scene,
        nodes: nextNodes,
        materials: nextMaterials,
      },
      normalizedMaterialCount,
      groundDoubleSidedFixedCount,
    }
  }

  nextMaterials = materials.map((mat) => {
    if (targetMatId && mat.id !== targetMatId) return mat
    const isGround = groundMatIds.has(mat.id)
    const prevBackface = mat.pbr?.backfaceCulling
    const { material, changed } = normalizeMaxDccMaterialDef(mat, isGround)
    if (changed) {
      normalizedMaterialCount += 1
      if (isGround && prevBackface !== false && material.pbr?.backfaceCulling === false) {
        groundDoubleSidedFixedCount += 1
      }
    }
    return material
  })

  return {
    scene: {
      ...scene,
      materials: nextMaterials,
    },
    normalizedMaterialCount,
    groundDoubleSidedFixedCount,
  }
}

/**
 * Generates a standalone 3ds Max MaxScript (`.ms`) helper (`DEF-TWIN-13`) that converts
 * V-Ray (`VRayMtl`), Corona (`CoronaMtl` / `CoronaPhysicalMtl`), and legacy `Standardmaterial`
 * scene materials (including `Multimaterial` sub-materials) into Autodesk `PhysicalMaterial`
 * PBR materials ready for glTF/GLB export into WhaleTwin.
 */
export function generateMaxToPbrMaxScript(): string {
  return [
    "-- ============================================================================",
    "-- WhaleTwin / ShanHaiBi 3ds Max V-Ray / Corona / Standard -> PhysicalMaterial PBR",
    "-- Usage in 3ds Max: Scripting -> Run Script... -> select this .ms file,",
    "-- then export to .glb/.gltf (or .fbx) and import into WhaleTwin.",
    "-- ============================================================================",
    "(",
    "  local convertedCount = 0",
    "",
    "  fn clamp01 v = (if v < 0.0 then 0.0 else if v > 1.0 then 1.0 else v)",
    "",
    "  fn convertSingleMtl src = (",
    "    if src == undefined do return src",
    "    local cls = classOf src",
    "    if cls == PhysicalMaterial do return src",
    "    if cls == Multimaterial do (",
    "      for i = 1 to src.materialList.count do (",
    "        src.materialList[i] = convertSingleMtl src.materialList[i]",
    "      )",
    "      return src",
    "    )",
    "",
    "    local pbr = PhysicalMaterial()",
    "    pbr.name = src.name",
    "    pbr.roughness_inv = false",
    "",
    "    local clsName = (cls as string)",
    "    if clsName == \"VRayMtl\" then (",
    "      pbr.base_color = src.Diffuse",
    "      if src.texmap_diffuse != undefined do pbr.base_color_map = src.texmap_diffuse",
    "      if isProperty src #reflection_glossiness do pbr.roughness = clamp01 (1.0 - src.reflection_glossiness)",
    "      if isProperty src #reflection_metalness do pbr.metalness = clamp01 src.reflection_metalness",
    "      if isProperty src #refraction_ior do pbr.ior = amax 1.0 (amin 3.0 src.refraction_ior)",
    "      if isProperty src #texmap_bump and src.texmap_bump != undefined do pbr.bump_map = src.texmap_bump",
    "      if isProperty src #texmap_opacity and src.texmap_opacity != undefined do pbr.cutout_map = src.texmap_opacity",
    "      if isProperty src #selfIllumination do (",
    "        pbr.emit_color = src.selfIllumination",
    "        if isProperty src #selfIllumination_multiplier do pbr.emission = amax 0.0 src.selfIllumination_multiplier",
    "      )",
    "      convertedCount += 1",
    "      return pbr",
    "    ) else if (clsName == \"CoronaMtl\" or clsName == \"CoronaLegacyMtl\" or clsName == \"CoronaPhysicalMtl\") then (",
    "      if isProperty src #colorDiffuse do pbr.base_color = src.colorDiffuse",
    "      if isProperty src #baseColor do pbr.base_color = src.baseColor",
    "      if isProperty src #texmapDiffuse and src.texmapDiffuse != undefined do pbr.base_color_map = src.texmapDiffuse",
    "      if isProperty src #baseTexmap and src.baseTexmap != undefined do pbr.base_color_map = src.baseTexmap",
    "      if isProperty src #reflectGlossiness do pbr.roughness = clamp01 (1.0 - src.reflectGlossiness)",
    "      if isProperty src #baseRoughness do pbr.roughness = clamp01 src.baseRoughness",
    "      if isProperty src #metalnessMode do pbr.metalness = (if src.metalnessMode == 1 then 1.0 else 0.0)",
    "      if isProperty src #ior do pbr.ior = amax 1.0 (amin 3.0 src.ior)",
    "      if isProperty src #texmapBump and src.texmapBump != undefined do pbr.bump_map = src.texmapBump",
    "      if isProperty src #baseBumpTexmap and src.baseBumpTexmap != undefined do pbr.bump_map = src.baseBumpTexmap",
    "      if isProperty src #texmapOpacity and src.texmapOpacity != undefined do pbr.cutout_map = src.texmapOpacity",
    "      convertedCount += 1",
    "      return pbr",
    "    ) else if cls == Standardmaterial then (",
    "      pbr.base_color = src.diffuse",
    "      if src.diffuseMap != undefined do pbr.base_color_map = src.diffuseMap",
    "      pbr.roughness = clamp01 (1.0 - (src.glossiness / 100.0))",
    "      pbr.metalness = 0.0",
    "      pbr.ior = 1.5",
    "      if src.bumpMap != undefined do pbr.bump_map = src.bumpMap",
    "      if src.opacityMap != undefined do pbr.cutout_map = src.opacityMap",
    "      if src.opacity < 99.0 do pbr.transparency = clamp01 (1.0 - (src.opacity / 100.0))",
    "      convertedCount += 1",
    "      return pbr",
    "    )",
    "    src",
    "  )",
    "",
    "  for obj in objects do (",
    "    if obj.material != undefined do (",
    "      obj.material = convertSingleMtl obj.material",
    "    )",
    "  )",
    "  format \"[WhaleTwin] Converted % material(s) to PhysicalMaterial PBR.\\n\" convertedCount",
    "  messageBox (\"已完成 MAX -> PhysicalMaterial PBR 材质转换，共转换 \" + (convertedCount as string) + \" 个材质。\\n请导出为 .glb / .gltf 后导入鲸孪生。\") title:\"WhaleTwin MAX转材质\"",
    ")",
  ].join("\n")
}

export interface DuplicateInstanceBatchResult<T extends TwinSceneDocument> {
  scene: T
  mergedGroupCount: number
  collapsedNodeCount: number
}

function resolveGltfNodeUrl(node: TwinSceneNode): string {
  const p = node.props ?? {}
  const raw = p.modelUrl ?? p.gltfUrl ?? p.url ?? p.sourceModelUrl
  return typeof raw === "string" ? raw.trim() : ""
}

/**
 * Collapses duplicate static `gltfModel` nodes sharing the same `(parentId, modelUrl, materialId)`
 * (and having no children, physics, or active FX bindings) into hardware-instanced `instancedMesh`
 * (`网格模型实例`) nodes, reducing DrawCalls per official manual `olh4cs8s6305zf84` section `1.1.1`.
 */
export function convertDuplicateModelsToInstancedMesh<T extends TwinSceneDocument>(
  scene: T,
): DuplicateInstanceBatchResult<T> {
  const nodes = scene.nodes ?? []
  if (nodes.length < 2) {
    return { scene, mergedGroupCount: 0, collapsedNodeCount: 0 }
  }
  const parentSet = new Set<string>()
  for (const n of nodes) {
    if (n.parentId) parentSet.add(n.parentId)
  }

  const buckets = new Map<string, TwinSceneNode[]>()
  for (const n of nodes) {
    if (n.kind !== "gltfModel" || n.visible === false) continue
    if (parentSet.has(n.id)) continue
    if (n.props?.isMap3d || n.props?.physicsEnabled || n.distanceCheck?.enabled) continue
    const url = resolveGltfNodeUrl(n)
    if (!url) continue
    const bucketKey = `${n.parentId ?? "__root__"}||${url}||${n.materialId ?? ""}`
    const list = buckets.get(bucketKey) ?? []
    list.push(n)
    buckets.set(bucketKey, list)
  }

  const removedIds = new Set<string>()
  const replacements = new Map<string, TwinSceneNode>()
  let mergedGroupCount = 0
  let collapsedNodeCount = 0

  for (const group of buckets.values()) {
    if (group.length < 2) continue
    const primary = group[0]!
    const url = resolveGltfNodeUrl(primary)
    const instances = group.map((item) => ({
      position: item.position ? [...item.position] : ([0, 0, 0] as TwinVector3),
      rotationDeg: item.rotationDeg ? [...item.rotationDeg] : ([0, 0, 0] as TwinVector3),
      scale: item.scale ? [...item.scale] : ([1, 1, 1] as TwinVector3),
    }))
    const instancedNode: TwinSceneNode = {
      ...primary,
      kind: "instancedMesh",
      name: `${primary.name} (实例合批×${group.length})`,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        ...primary.props,
        sourceModelUrl: url,
        modelUrl: url,
        instances,
        lodDistance: Number(primary.props?.lodDistance ?? 800) || 800,
      },
    }
    replacements.set(primary.id, instancedNode)
    for (let i = 1; i < group.length; i += 1) {
      removedIds.add(group[i]!.id)
    }
    mergedGroupCount += 1
    collapsedNodeCount += group.length - 1
  }

  if (mergedGroupCount === 0) {
    return { scene, mergedGroupCount: 0, collapsedNodeCount: 0 }
  }

  const nextNodes = nodes
    .filter((n) => !removedIds.has(n.id))
    .map((n) => replacements.get(n.id) ?? n)

  return {
    scene: {
      ...scene,
      nodes: nextNodes,
    },
    mergedGroupCount,
    collapsedNodeCount,
  }
}
