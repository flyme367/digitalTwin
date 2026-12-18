/**
 * Publish-safe bridge converting `widget.3d.city-builder` (`KitKind.Scene3D`) piece trees
 * (`kitPieceOptionDefinitions.json` schemas) into `TwinSceneDocument` (encoded as pure FlatBuffers `DTCD`).
 *
 * Publish-safe: NEVER imports React, shadcn, or `src/kits/data/*.json`.
 */

import type { ReferenceKitPiece } from "@/kits/types"
import { kitFileUrl } from "@/kits/runtime"
import {
  hasUnsafeUriScheme,
  isBuiltinSchemeUri,
  isKitScene3dUrlKey,
  isSafeDataImageUri,
  isSafeMediaStreamUrl,
  isSafeWireUrl,
  optSafeMediaStreamUrl,
  optSafeWireUrl,
} from "@/lib/urlSafety"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  normalizeRgbTintToHex,
  type TwinCameraDef,
  type TwinDataBinding,
  type TwinDistanceCheck,
  type TwinExtensionScript,
  type TwinIndependentOrigin,
  type TwinInteractionRule,
  type TwinMaterialDef,
  type TwinNodeKind,
  type TwinNodePopup,
  type TwinPbrMaterialConfig,
  type TwinSceneDocument,
  type TwinSceneNode,
  type TwinVector3,
  type TwinWaterMaterialConfig,
} from "@/lib/twinSceneTypes"

const PIECE_TYPE_TO_NODE_KIND: Record<string, TwinNodeKind> = {
  "transform-node": "transformGroup",
  model: "transformGroup",
  "piece-group": "transformGroup",
  "model-layer": "transformGroup",
  "source-mesh-group": "transformGroup",
  "model-manager-v2": "transformGroup",
  "marker-manager": "marker",
  "marker-manager-v2": "marker",
  "fence-manager": "transformGroup",
  "flyline-manager": "flyline",
  "particle-system-set": "transformGroup",
  gltf: "gltfModel",
  "model-piece-v2": "gltfModel",
  mesh: "primitive",
  box: "primitive",
  ground: "primitive",
  "thin-instance": "instancedMesh",
  "parametric-line": "parametricLine",
  parametricLine: "parametricLine",
  "gis-imagery": "gisImagery",
  gisImagery: "gisImagery",
  "gis-terrain": "gisTerrain",
  gisTerrain: "gisTerrain",
  tiles3d: "tiles3d",
  "3d-tiles": "tiles3d",
  "gis-vector": "gisVector",
  gisVector: "gisVector",
  water: "water",
  "shallow-water": "shallowWater",
  shallowWater: "shallowWater",
  terrain: "terrain",
  "material-brush": "materialBrush",
  materialBrush: "materialBrush",
  marker: "marker",
  "data-marker-v2": "marker",
  fence: "fence",
  flyline: "flyline",
  pipeline: "pipeline",
  streamer: "streamer",
  polygon: "polygon",
  heatmap: "heatmap",
  "video-fusion": "videoFusion",
  videoFusion: "videoFusion",
  "military-plot": "militaryPlot",
  militaryPlot: "militaryPlot",
  animation: "transformGroup",
  "path-animation": "pathAnimation",
  pathAnimation: "pathAnimation",
  "layer-animation": "layerAnimation",
  layerAnimation: "layerAnimation",
  "explode-animation": "explodeAnimation",
  explodeAnimation: "explodeAnimation",
  "carousel-animation": "carouselAnimation",
  carouselAnimation: "carouselAnimation",
  "particle-system": "particleSystem",
  particleSystem: "particleSystem",
  "volumetric-layer": "transformGroup",
  "volumetric-spot-light": "spotLight",
  "point-light": "pointLight",
  pointLight: "pointLight",
  "volumetric-cloud": "volumetricCloud",
  panorama: "panorama",
  "photo-dome": "panorama",
  skybox: "panorama",
  "tree-manager": "vegetationBrush",
  map: "gisImagery",
  bottomImaLayer: "gisImagery",
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback
}

function isHighPrecisionOption(value: unknown): boolean {
  if (typeof value === "boolean") return value
  if (typeof value !== "string") return false
  const v = value.trim().toLowerCase()
  return v === "high" || v === "float32" || v === "f32" || v === "float" || v === "32"
}

function normalizeKitFovDeg(raw: unknown, fallback = 45): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return fallback
  const deg = n <= 3.2 ? (n * 180) / Math.PI : n
  return Math.max(1, Math.min(179, deg))
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asVec2(value: unknown, fallback: [number, number]): [number, number] {
  if (Array.isArray(value) && value.length >= 2) {
    const x = Number(value[0])
    const y = Number(value[1])
    if (Number.isFinite(x) && Number.isFinite(y)) {
      return [x, y]
    }
  }
  return fallback
}

function asVec3(value: unknown, fallback: TwinVector3): TwinVector3 {
  if (Array.isArray(value) && value.length >= 3) {
    const x = Number(value[0])
    const y = Number(value[1])
    const z = Number(value[2])
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      return [x, y, z]
    }
  }
  return fallback
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function asFlexibleVec3(value: unknown, fallback: TwinVector3): TwinVector3 {
  if (Array.isArray(value) && value.length >= 3) {
    return asVec3(value, fallback)
  }
  if (Array.isArray(value) && value.length === 2) {
    return [asNumber(value[0], fallback[0]), asNumber(value[1], fallback[1]), fallback[2]]
  }
  if (value && typeof value === "object") {
    const r = value as Record<string, unknown>
    if (r.x !== undefined || r.lon !== undefined || r.lng !== undefined) {
      return [
        asNumber(r.x ?? r.lon ?? r.lng, fallback[0]),
        asNumber(r.y ?? r.lat, fallback[1]),
        asNumber(r.z ?? r.alt ?? r.height, fallback[2]),
      ]
    }
  }
  if (typeof value === "string") {
    const parts = value
      .replace(/\uFF0C/g, ",")
      .split(/[,;\s]+/)
      .filter(Boolean)
      .map(Number)
    if (parts.length >= 2 && parts.every(Number.isFinite)) {
      return [parts[0]!, parts[1]!, parts[2] ?? fallback[2]]
    }
  }
  return fallback
}

function asFlexibleVec3List(raw: unknown): TwinVector3[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((pt) => asFlexibleVec3(pt, [NaN, NaN, NaN]))
    .filter((v) => Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]))
}

function asTargetIdsList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => extractElementUid(item) ?? asString(item))
      .filter((s): s is string => Boolean(s))
  }
  const single = extractElementUid(raw) ?? asString(raw)
  return single ? [single] : []
}

function asNumber(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function clampFinite(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

function arcRotateSphericalToPose(
  alphaRad: number,
  betaRad: number,
  radius: number,
  target: TwinVector3,
): { position: TwinVector3; target: TwinVector3 } {
  const safeTarget: TwinVector3 = [
    clampFinite(target[0], -900_000, 900_000),
    clampFinite(target[1], -900_000, 900_000),
    clampFinite(target[2], -900_000, 900_000),
  ]
  const r = Number.isFinite(radius) ? Math.max(0.05, Math.min(radius, 900_000)) : 18
  const beta = Number.isFinite(betaRad) ? Math.max(0.01, Math.min(Math.PI - 0.01, betaRad)) : 1.0
  const alpha = Number.isFinite(alphaRad) ? alphaRad : 0.78
  const sinB = Math.sin(beta)
  const cosB = Math.cos(beta)
  const px = clampFinite(safeTarget[0] + r * sinB * Math.cos(alpha), -950_000, 950_000)
  const py = clampFinite(safeTarget[1] + r * cosB, -950_000, 950_000)
  const pz = clampFinite(safeTarget[2] + r * sinB * Math.sin(alpha), -950_000, 950_000)
  if (
    Math.abs(px - safeTarget[0]) < 1e-4 &&
    Math.abs(py - safeTarget[1]) < 1e-4 &&
    Math.abs(pz - safeTarget[2]) < 1e-4
  ) {
    return {
      position: [safeTarget[0] + 11, safeTarget[1] + 8.5, safeTarget[2] + 13],
      target: safeTarget,
    }
  }
  return { position: [px, py, pz], target: safeTarget }
}

function targetFromPositionAndRotation(position: TwinVector3, rotationDeg: TwinVector3): TwinVector3 {
  const pitchRad = clampFinite(rotationDeg[0], -89, 89) * (Math.PI / 180)
  const yawRad = (Number.isFinite(rotationDeg[1]) ? rotationDeg[1] : 0) * (Math.PI / 180)
  const cosP = Math.cos(pitchRad)
  const fx = cosP * Math.sin(yawRad)
  const fy = -Math.sin(pitchRad)
  const fz = cosP * Math.cos(yawRad)
  const len = Math.hypot(fx, fy, fz)
  if (!Number.isFinite(len) || len < 1e-5) {
    return [position[0], position[1], position[2] - 10]
  }
  return [
    clampFinite(position[0] + (fx / len) * 10, -950_000, 950_000),
    clampFinite(position[1] + (fy / len) * 10, -950_000, 950_000),
    clampFinite(position[2] + (fz / len) * 10, -950_000, 950_000),
  ]
}

function normalizeAngularDamping(raw: unknown, fallback = 0.9): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return fallback
  if (n <= 1) return clampFinite(n, 0, 0.99)
  return clampFinite(1 - 100 / n, 0.1, 0.98)
}

function parseCameraModeOrtho(opts: Record<string, unknown>): boolean | undefined {
  if (typeof opts.ortho === "boolean") return opts.ortho
  const mode = asString(opts["camera-mode"])?.toLowerCase()
  if (!mode) return undefined
  if (mode === "正交" || mode === "ortho" || mode === "orthographic") return true
  if (mode === "透视" || mode === "perspective" || mode === "persp") return false
  return undefined
}

function normalizeAssetUrl(raw: unknown): string | undefined {
  let candidate: unknown = raw
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    candidate = rec.relativePath ?? rec.url ?? rec.path
  }
  if (typeof candidate !== "string" || candidate.length === 0) return undefined
  if (!isSafeWireUrl(candidate)) return undefined
  if (isBuiltinSchemeUri(candidate)) return candidate
  const normalized = kitFileUrl(candidate)
  return normalized && isSafeWireUrl(normalized) ? normalized : undefined
}

export function normalizeKitPieceAssetUrls(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeKitPieceAssetUrls)
  }
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>
    const isFileObj =
      rec.__opt_type === "file" ||
      rec.optType === "file" ||
      typeof rec.relativePath === "string" ||
      typeof rec.relativeDir === "string"
    const next: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(rec)) {
      if (typeof entry === "string") {
        if (isFileObj && (key === "relativePath" || key === "elementPath" || key === "relativeDir")) {
          if (key === "relativePath") {
            const safeRaw = optSafeMediaStreamUrl(entry)
            const normalized = safeRaw
              ? isBuiltinSchemeUri(safeRaw)
                ? safeRaw
                : kitFileUrl(safeRaw)
              : ""
            next[key] = normalized && isSafeMediaStreamUrl(normalized) ? normalized : ""
          } else {
            next[key] = optSafeMediaStreamUrl(entry) ?? ""
          }
        } else if (entry.startsWith("./kits/") || entry.startsWith("kits/")) {
          const safeRaw = optSafeMediaStreamUrl(entry)
          const normalized = safeRaw ? kitFileUrl(safeRaw) : ""
          next[key] = normalized && isSafeMediaStreamUrl(normalized) ? normalized : ""
        } else if (isKitScene3dUrlKey(key)) {
          next[key] = optSafeMediaStreamUrl(entry) ?? ""
        } else if (
          hasUnsafeUriScheme(entry) ||
          (/^data:image\//i.test(entry.trim()) && !isSafeDataImageUri(entry))
        ) {
          next[key] = ""
        } else {
          next[key] = entry
        }
      } else {
        next[key] = normalizeKitPieceAssetUrls(entry)
      }
    }
    return next
  }
  return value
}

function extractElementUid(raw: unknown): string | undefined {
  if (typeof raw === "string" && raw.trim()) return raw.trim()
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    if (Array.isArray(rec.elementPath)) {
      for (let i = rec.elementPath.length - 1; i >= 0; i -= 1) {
        const seg = rec.elementPath[i]
        if (typeof seg === "string" && seg.trim()) return seg.trim()
      }
    }
    if (typeof rec.uid === "string" && rec.uid.trim()) return rec.uid.trim()
  }
  return undefined
}

function asVec3Unwrapped(value: unknown, fallback: TwinVector3): TwinVector3 {
  if (Array.isArray(value) && value.length >= 1 && Array.isArray(value[0])) {
    return asVec3(value[0], fallback)
  }
  return asVec3(value, fallback)
}

function extractPopup(opts: Record<string, unknown>, isMarkerManager: boolean): TwinNodePopup | undefined {
  const toggleKey = isMarkerManager ? "markPanel" : "panel"
  const prefix = isMarkerManager ? "mark-panel" : "panel"
  const panelUid = extractElementUid(opts[`${prefix}-uid`])
  if (!panelUid && opts[toggleKey] !== true) return undefined

  const enabled = opts[toggleKey] !== undefined ? Boolean(opts[toggleKey]) : Boolean(panelUid)
  const rawWay = asString(opts[`${prefix}-way`])
  const mode =
    rawWay === "3D"
      ? "3dFollow"
      : rawWay === "2D_static"
        ? "2dFixed"
        : rawWay === "2D"
          ? "2dFollow"
          : "3dFollow"

  const size = asVec2(
    opts[`${prefix}-size-3D`] ?? opts[`${prefix}-size-2D`] ?? opts[`${prefix}-size`],
    [280, 160],
  )
  const offset = asVec3Unwrapped(
    opts[`${prefix}-offset-3D`] ?? opts[`${prefix}-offset`] ?? opts[`${prefix}-offset-2D`],
    [0, 1.5, 0],
  )

  const rawFace = asString(opts[`${prefix}-face-mode`])
  const faceMode =
    rawFace === "all"
      ? "always"
      : rawFace === "y"
        ? "verticalOnly"
        : rawFace === "normal" || rawFace === "face-sky"
          ? "none"
          : "verticalOnly"

  const rawShow = asString(opts[`${prefix}-show-mode`])
  const showMode =
    rawShow === "hover-show" || rawShow === "hover"
      ? "hover"
      : rawShow === "default-show" || rawShow === "all-show" || rawShow === "all"
        ? "all"
        : rawShow === "carousel"
          ? "carousel"
          : "click"

  const syncHoverClick = Boolean(
    opts["panel-select-state"] ||
      opts["panel-hover-state"] ||
      opts["marker-panel-select-state"] ||
      opts["marker-panel-hover-state"],
  )

  return {
    enabled,
    ...(panelUid ? { panelUid } : {}),
    mode,
    size,
    offset,
    faceMode,
    showMode,
    syncHoverClick,
  }
}

function extractIndependentOrigin(opts: Record<string, unknown>): TwinIndependentOrigin | undefined {
  if (
    opts["independent-origin-enable"] === undefined &&
    opts["independent-origin-point"] === undefined
  ) {
    return undefined
  }
  const pt = asVec3(opts["independent-origin-point"], [120, 30.28, 0])
  return {
    enabled: Boolean(opts["independent-origin-enable"]),
    lon: pt[0],
    lat: pt[1],
    alt: pt[2],
  }
}

function extractDistanceCheck(opts: Record<string, unknown>): TwinDistanceCheck | undefined {
  if (
    opts["camera-distance-check"] === undefined &&
    opts["display-distance-range"] === undefined &&
    opts["check-camera"] === undefined
  ) {
    return undefined
  }
  const range = Array.isArray(opts["display-distance-range"])
    ? (opts["display-distance-range"] as unknown[])
    : undefined
  const nearM = range ? asNumber(range[0], 50) : 50
  const farM = range ? asNumber(range[1], 200) : 200
  const cameraId = extractElementUid(opts["check-camera"])
  return {
    enabled: Boolean(opts["camera-distance-check"] ?? range),
    nearM,
    farM,
    ...(cameraId ? { cameraId } : {}),
  }
}

function mapAlphaMode(raw: unknown): string | undefined {
  const v = asString(raw)
  if (!v) return undefined
  switch (v) {
    case "0":
    case "disable":
      return "disable"
    case "1":
    case "add":
      return "add"
    case "2":
    case "combine":
      return "combine"
    case "3":
    case "subtract":
      return "subtract"
    case "4":
    case "multiply":
      return "multiply"
    case "5":
    case "maximized":
      return "maximized"
    case "6":
    case "oneOne":
      return "oneOne"
    case "7":
    case "8":
    case "preMultiplied":
      return "preMultiplied"
    case "9":
    case "interpolate":
      return "interpolate"
    case "10":
    case "screenMode":
      return "screenMode"
    default:
      return undefined
  }
}

function mapTransparencyMode(
  raw: unknown,
  hasAlphaTex: boolean,
  albedoAlphaChannel: boolean,
  alpha: number,
): string {
  const v = asString(raw)
  switch (v) {
    case "0":
    case "opaque":
      return "opaque"
    case "1":
    case "alphaTest":
      return "alphaTest"
    case "2":
    case "alphaBlend":
      return "alphaBlend"
    case "3":
    case "alphaTestAndBlend":
      return "alphaTestAndBlend"
    case "adaptive":
    default:
      return hasAlphaTex || albedoAlphaChannel || alpha < 1 ? "alphaBlend" : "opaque"
  }
}

function extractGradientColorList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
  }
  const rec = asRecord(raw)
  if (!Array.isArray(rec.colors)) return []
  const out: string[] = []
  for (const item of rec.colors) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim())
    } else if (item && typeof item === "object") {
      const c = asString((item as Record<string, unknown>).color)
      if (c) out.push(c)
    }
  }
  return out
}

function extractWaterGradientColors(raw: unknown): {
  refractionColor?: string
  scatterColor?: string
} {
  if (typeof raw === "string" && raw.trim()) {
    return { refractionColor: raw.trim() }
  }
  const colors = extractGradientColorList(raw)
  return {
    ...(colors[0] ? { refractionColor: colors[0] } : {}),
    ...(colors[1] ? { scatterColor: colors[1] } : {}),
  }
}

function extractThinInstanceMatricesUrl(raw: unknown): string | undefined {
  const direct = normalizeAssetUrl(raw)
  if (direct) return direct
  const rec = asRecord(raw)
  for (const val of Object.values(rec)) {
    const nested = normalizeAssetUrl(val)
    if (nested) return nested
  }
  return undefined
}

function spotDirectionFromRotation(rotationDeg: TwinVector3): TwinVector3 {
  const rx = (rotationDeg[0] * Math.PI) / 180
  const ry = (rotationDeg[1] * Math.PI) / 180
  const dx = -Math.sin(rx) * Math.sin(ry)
  const dy = -Math.cos(rx)
  const dz = -Math.sin(rx) * Math.cos(ry)
  const len = Math.hypot(dx, dy, dz)
  if (!Number.isFinite(len) || len < 1e-5) return [0, -1, 0]
  const nz = (v: number) => (Math.abs(v) < 1e-12 ? 0 : v)
  return [nz(dx / len), nz(dy / len), nz(dz / len)]
}

function buildPbrConfigFromOpts(opts: Record<string, unknown>): TwinPbrMaterialConfig {
  const albedoTextureUrl = normalizeAssetUrl(opts["albedo-texture"] ?? opts.albedoTexture)
  const roughnessMetallicTextureUrl = normalizeAssetUrl(
    opts["metallic-texture"] ?? opts.roughnessMetallicTextureUrl,
  )
  const normalTextureUrl = normalizeAssetUrl(opts["bump-texture"] ?? opts.normalTextureUrl)
  const emissiveColor = asString(opts["emissive-color"] ?? opts.emissiveColor)
  const emissiveNightOnly =
    opts["emissive-at-night"] !== undefined
      ? Boolean(opts["emissive-at-night"])
      : opts.emissiveNightOnly !== undefined
        ? Boolean(opts.emissiveNightOnly)
        : undefined
  const emissiveIntensityRaw =
    opts["emissive-intensity"] ?? opts["emissive-texture-level"] ?? opts.emissiveIntensity
  const emissiveTextureUrl = normalizeAssetUrl(opts["emissive-texture"] ?? opts.emissiveTexture)
  const lightmapTextureUrl = normalizeAssetUrl(opts["lightmap-texture"] ?? opts.lightmapTextureUrl)
  const alphaTextureUrl = normalizeAssetUrl(opts["opacity-texture"] ?? opts.alphaTextureUrl)
  const aoTextureUrl = normalizeAssetUrl(opts["ao-texture"] ?? opts.aoTextureUrl)
  const ssrEnabledRaw = opts["ssr-enabled"] ?? opts.ssrEnabled
  const albedoAlphaChannel = Boolean(opts["albedo-texture-has-alpha"] ?? opts.albedoAlphaChannel)
  const alpha = clampFinite(asNumber(opts["material-alpha"] ?? opts.alpha, 1), 0, 1)
  const transparencyMode = mapTransparencyMode(
    opts["opacity-texture-transparency-mode"] ?? opts.transparencyMode,
    Boolean(alphaTextureUrl),
    albedoAlphaChannel,
    alpha,
  )
  const alphaMode = mapAlphaMode(opts["opacity-texture-alpha-mode"] ?? opts.alphaMode)
  const reflectivityColor = asString(
    opts["reflectance-color"] ?? opts["reflection-color"] ?? opts.reflectivityColor,
  )
  const sssColor = asString(opts["tint-color"] ?? opts.sssColor)
  const normalSpaceRaw = asString(opts["bump-texture-space"] ?? opts.normalSpace)
  const depthWrite =
    opts["depth-write"] !== undefined
      ? opts["depth-write"] !== "disable-depth-write" && opts["depth-write"] !== false
      : opts.depthWrite !== undefined
        ? Boolean(opts.depthWrite)
        : true

  return {
    lit: !opts.unlit && !opts.disableLighting,
    ...(opts.ior !== undefined ? { ior: asNumber(opts.ior, 1.5) } : {}),
    ...(opts.unlit !== undefined ? { unlit: Boolean(opts.unlit) } : {}),
    ...(opts.disableLighting !== undefined
      ? { disableLighting: Boolean(opts.disableLighting) }
      : {}),
    ...(opts.backFaceCulling !== undefined
      ? { backfaceCulling: Boolean(opts.backFaceCulling) }
      : {}),
    ...(opts["separate-culling-pass"] !== undefined
      ? { twoSidedLighting: Boolean(opts["separate-culling-pass"]) }
      : {}),
    ...(opts["receive-video-fusion"] !== undefined
      ? { receiveVideoFusion: Boolean(opts["receive-video-fusion"]) }
      : {}),
    ...(opts["plugin-snow-cover"] !== undefined
      ? { receiveSnow: Boolean(opts["plugin-snow-cover"]) }
      : {}),
    ...(opts["plugin-ponding"] !== undefined
      ? { receiveWater: Boolean(opts["plugin-ponding"]) }
      : {}),
    ...(opts["receive-ao-area"] !== undefined
      ? { receiveAoRegion: Boolean(opts["receive-ao-area"]) }
      : {}),
    albedoColor: asString(opts["albedo-color"] ?? opts.albedoColor) ?? "#ffffff",
    ...(albedoTextureUrl ? { albedoTextureUrl } : {}),
    ...(opts["albedo-texture-uvScale"] !== undefined
      ? { albedoUvScale: asVec2(opts["albedo-texture-uvScale"], [1, 1]) }
      : {}),
    ...(opts["albedo-texture-uvOffset"] !== undefined
      ? { albedoUvOffset: asVec2(opts["albedo-texture-uvOffset"], [0, 0]) }
      : {}),
    ...(opts["albedo-texture-uvSet"] !== undefined
      ? { albedoUvSet: Math.trunc(asNumber(opts["albedo-texture-uvSet"], 0)) }
      : {}),
    ...(opts["albedo-strength"] !== undefined || opts["albedo-texture-level"] !== undefined
      ? {
          albedoStrength: asNumber(
            opts["albedo-strength"] ?? opts["albedo-texture-level"],
            1,
          ),
        }
      : {}),
    ...(opts["albedo-texture-has-alpha"] !== undefined ? { albedoAlphaChannel } : {}),
    roughness: clampFinite(asNumber(opts.roughness, 0.5), 0, 1),
    metallic: clampFinite(asNumber(opts.metallic, 0), 0, 1),
    ...(roughnessMetallicTextureUrl ? { roughnessMetallicTextureUrl } : {}),
    ...(opts["metallic-texture-uvSet"] !== undefined
      ? { roughnessMetallicUvSet: Math.trunc(asNumber(opts["metallic-texture-uvSet"], 0)) }
      : {}),
    ...(normalTextureUrl ? { normalTextureUrl } : {}),
    ...(opts["bump-texture-uvSet"] !== undefined
      ? { normalUvSet: Math.trunc(asNumber(opts["bump-texture-uvSet"], 0)) }
      : {}),
    ...(opts["bump-texture-level"] !== undefined
      ? { normalStrength: asNumber(opts["bump-texture-level"], 1) }
      : {}),
    ...(normalSpaceRaw ? { normalSpace: normalSpaceRaw === "object" ? "object" : "tangent" } : {}),
    ...(emissiveColor ? { emissiveColor } : {}),
    ...(emissiveNightOnly !== undefined ? { emissiveNightOnly } : {}),
    ...(emissiveIntensityRaw !== undefined
      ? { emissiveIntensity: asNumber(emissiveIntensityRaw, 1) }
      : {}),
    ...(emissiveTextureUrl ? { emissiveTextureUrl } : {}),
    ...(lightmapTextureUrl ? { lightmapTextureUrl } : {}),
    ...(opts["lightmap-at-night"] !== undefined
      ? { lightmapNightOnly: Boolean(opts["lightmap-at-night"]) }
      : {}),
    alpha,
    transparencyMode,
    ...(alphaMode ? { alphaMode } : {}),
    ...(alphaTextureUrl ? { alphaTextureUrl } : {}),
    ...(ssrEnabledRaw !== undefined ? { ssrEnabled: Boolean(ssrEnabledRaw) } : {}),
    ...(reflectivityColor ? { reflectivityColor } : {}),
    ...(opts["f0-factor"] !== undefined ? { f0Coeff: asNumber(opts["f0-factor"], 0.04) } : {}),
    ...(aoTextureUrl ? { aoTextureUrl } : {}),
    ...(sssColor ? { sssColor } : {}),
    ...(opts["zOffset-factor"] !== undefined
      ? { depthOffset: asNumber(opts["zOffset-factor"], 0) }
      : {}),
    depthWrite,
  }
}

function buildWaterConfigFromOpts(opts: Record<string, unknown>): TwinWaterMaterialConfig {
  const flowMapUrl = normalizeAssetUrl(opts.flowmap ?? opts.flowMapUrl)
  const { refractionColor, scatterColor } = extractWaterGradientColors(
    opts["albedo-color-for-water"],
  )
  const rotDeg = asNumber(opts["bump-texture-rotation"], 0)
  const rawFlowDir = opts["flow-dir"] ?? opts.flowDir ?? opts["bump-texture-rotation"]
  const flowDir: [number, number] = Array.isArray(rawFlowDir)
    ? asVec2(rawFlowDir, [1, 0])
    : opts["bump-texture-rotation"] !== undefined
      ? [Math.cos((rotDeg * Math.PI) / 180), Math.sin((rotDeg * Math.PI) / 180)]
      : [1, 0]

  return {
    ...(opts.wireframe !== undefined ? { wireframe: Boolean(opts.wireframe) } : {}),
    foamWidth: asNumber(opts["foam-width"] ?? opts.foamWidth, 0.6),
    animSpeed: asNumber(
      opts["bump-texture-animation-speed"] ?? opts["water-speed"] ?? opts.animSpeed,
      1,
    ),
    flowDir,
    useFlowMap: Boolean(opts["use-flowmap"] ?? flowMapUrl),
    ...(flowMapUrl ? { flowMapUrl } : {}),
    ...(opts["flowmap-uvScale"] !== undefined
      ? { flowUvScale: asVec2(opts["flowmap-uvScale"], [1, 1]) }
      : {}),
    ...(opts["flowmap-uvOffset"] !== undefined
      ? { flowUvOffset: asVec2(opts["flowmap-uvOffset"], [0, 0]) }
      : {}),
    ...(opts["bump-texture-mix-level"] !== undefined
      ? { mainDirRatio: asNumber(opts["bump-texture-mix-level"], 0.7) }
      : {}),
    ...(opts["glow-auto-adapt"] !== undefined
      ? { adaptiveBloom: Boolean(opts["glow-auto-adapt"]) }
      : {}),
    ...(opts["depth-effect-factor"] !== undefined
      ? { depthAlphaFactor: asNumber(opts["depth-effect-factor"], 0.5) }
      : {}),
    ...(refractionColor ? { refractionColor } : {}),
    ...(scatterColor ? { scatterColor } : {}),
    ...(opts["material-alpha-for-water"] !== undefined
      ? { maxTransparentDepth: asNumber(opts["material-alpha-for-water"], 12) }
      : {}),
  }
}

export type KitScene3dPayload = {
  widgetType: string
  options: Record<string, unknown>
  pieces: ReferenceKitPiece[]
  baseAssetsUrl: string
}

export function kitPiecesToTwinSceneDocument(
  payload: Pick<KitScene3dPayload, "options" | "pieces">,
): TwinSceneDocument {
  const sceneSettings = createDefaultTwinSceneSettings()
  const sky = createDefaultTwinSkySettings()
  const cameras: TwinCameraDef[] = []
  const materials: TwinMaterialDef[] = []
  const nodes: TwinSceneNode[] = []
  const interactions: TwinInteractionRule[] = []
  const dataBindings: TwinDataBinding[] = []
  const extensions: TwinExtensionScript[] = []
  let activeCameraRef: string | undefined

  const rootOpts = asRecord(payload.options)
  if (Array.isArray(rootOpts.interactions)) {
    for (const item of rootOpts.interactions) {
      if (item && typeof item === "object") interactions.push(item as TwinInteractionRule)
    }
  }
  if (Array.isArray(rootOpts.dataBindings)) {
    for (const item of rootOpts.dataBindings) {
      if (item && typeof item === "object") dataBindings.push(item as TwinDataBinding)
    }
  }
  if (Array.isArray(rootOpts.extensions)) {
    for (const item of rootOpts.extensions) {
      if (item && typeof item === "object") extensions.push(item as TwinExtensionScript)
    }
  }
  if (typeof rootOpts.daytime === "number" && Number.isFinite(rootOpts.daytime)) {
    sceneSettings.dayNight = { ...sceneSettings.dayNight, hour: rootOpts.daytime }
  }

  let autoIdx = 0
  const nextId = (prefix: string) => {
    autoIdx += 1
    return `${prefix}-${autoIdx}`
  }

  const materialIds = new Set<string>()
  const pushMaterial = (mat: TwinMaterialDef) => {
    if (!materialIds.has(mat.id)) {
      materialIds.add(mat.id)
      materials.push(mat)
    }
  }

  const collectTemplateSoul = (rawSoul: unknown): { modelUrl?: string } => {
    let foundModelUrl: string | undefined
    const walkSoul = (node: unknown) => {
      if (!node || typeof node !== "object") return
      if (Array.isArray(node)) {
        for (const item of node) walkSoul(item)
        return
      }
      const rec = node as Record<string, unknown>
      const t = asString(rec.type)
      const o = asRecord(rec.options)
      if (t === "pbr-material" || t === "water-material") {
        const soulId = asString(rec.uid) ?? nextId(t)
        const soulName = asString(rec.name) ?? soulId
        if (t === "pbr-material") {
          pushMaterial({
            id: soulId,
            name: soulName,
            kind: "pbr",
            pbr: buildPbrConfigFromOpts(o),
          })
        } else {
          const hasWaterPbr =
            o["albedo-texture"] !== undefined ||
            o["bump-texture"] !== undefined ||
            o["ssr-enabled"] !== undefined ||
            o.roughness !== undefined ||
            o.metallic !== undefined
          pushMaterial({
            id: soulId,
            name: soulName,
            kind: "water",
            water: buildWaterConfigFromOpts(o),
            ...(hasWaterPbr ? { pbr: buildPbrConfigFromOpts(o) } : {}),
          })
        }
      } else if (!foundModelUrl) {
        const candidate = normalizeAssetUrl(
          o.model ?? o["model-url"] ?? o["mark-gltf-template"] ?? o.url ?? o.path ?? o.src,
        )
        if (candidate) foundModelUrl = candidate
      }
      if (Array.isArray(rec.pieces)) walkSoul(rec.pieces)
      if (Array.isArray(rec.pieceData)) walkSoul(rec.pieceData)
      if (Array.isArray(rec.children)) walkSoul(rec.children)
    }
    walkSoul(rawSoul)
    return foundModelUrl ? { modelUrl: foundModelUrl } : {}
  }

  const visitPiece = (
    piece: ReferenceKitPiece,
    parentId?: string,
    inheritedFenceOpts?: Record<string, unknown>,
  ): void => {
    const type = asString(piece.type) ?? "transform-node"
    const uid = asString(piece.uid) ?? nextId(type)
    const name = asString(piece.name) ?? uid
    const opts = asRecord(piece.options)
    const pieceRec = piece as unknown as Record<string, unknown>
    const children: ReferenceKitPiece[] = Array.isArray(piece.pieces)
      ? piece.pieces
      : Array.isArray(pieceRec.pieceData)
        ? (pieceRec.pieceData as ReferenceKitPiece[])
        : []

    if (type === "scene") {
      const cluster = asRecord(opts["preset-origin-cluster"])
      const clusterIndexes = Array.isArray(cluster.indexes)
        ? cluster.indexes.filter((v): v is string => typeof v === "string")
        : []
      const originPresets = clusterIndexes.map((key, idx) => {
        const entry = asRecord(cluster[key])
        const pt = asVec3(entry["preset-origin-point"], [120, 30.28, 0])
        return {
          name: asString(entry["preset-origin-name"]) ?? `原点 ${idx + 1}`,
          lon: pt[0],
          lat: pt[1],
          alt: pt[2],
        }
      })
      const rawOriginIdx =
        opts["origin-point-index"] !== undefined
          ? Math.max(0, Math.round(asNumber(opts["origin-point-index"], 0)))
          : undefined
      const activePresetIndex =
        rawOriginIdx !== undefined && originPresets.length > 0
          ? Math.min(rawOriginIdx, originPresets.length - 1)
          : undefined
      const fallbackOrigin =
        activePresetIndex !== undefined && originPresets[activePresetIndex]
          ? ([
              originPresets[activePresetIndex].lon,
              originPresets[activePresetIndex].lat,
              originPresets[activePresetIndex].alt,
            ] as TwinVector3)
          : originPresets[0]
            ? ([originPresets[0].lon, originPresets[0].lat, originPresets[0].alt] as TwinVector3)
            : ([120, 30.28, 0] as TwinVector3)
      const originPoint = asVec3(
        opts["independent-origin-point"] ?? opts["adaptive-origin-point"],
        fallbackOrigin,
      )
      sceneSettings.worldOrigin = {
        adaptive: Boolean(opts["origin-adaptive-enable"] ?? opts["independent-origin-enable"]),
        lon: originPoint[0],
        lat: originPoint[1],
        alt: opts["adaptive-origin-altitude"] !== undefined
          ? asNumber(opts["adaptive-origin-altitude"], originPoint[2])
          : originPoint[2],
        ...(activePresetIndex !== undefined ? { activePresetIndex } : {}),
        ...(originPresets.length > 0 ? { presets: originPresets } : {}),
      }

      const dnMode = asString(opts["day-night-switching-mode"])?.toLowerCase()
      sceneSettings.dayNight = {
        mode: dnMode === "pass" || dnMode === "elapsed"
          ? "elapsed"
          : dnMode === "system"
            ? "system"
            : "manual",
        hour: asNumber(opts.daytime, sceneSettings.dayNight?.hour ?? 12),
        cycleMinutes: asNumber(opts["time-scale"], sceneSettings.dayNight?.cycleMinutes ?? 10),
        ...(opts["time-zone"] !== undefined
          ? { timezone: Math.round(asNumber(opts["time-zone"], 8)) }
          : {}),
      }
      if (typeof opts["use-cesium-camera"] === "boolean") {
        sceneSettings.useCesiumCamera = opts["use-cesium-camera"]
      }
      const rawActiveCam = asString(opts["active-camera"])
      if (rawActiveCam) {
        activeCameraRef = rawActiveCam
      }
      const shading = asString(opts["viewport-shading"])?.toLowerCase()
      if (shading === "wireframe" || shading === "solid" || shading === "rendered") {
        sceneSettings.viewportShading = shading
      }
      if (typeof opts["mini-axis"] === "boolean") {
        sceneSettings.axisHelper = opts["mini-axis"]
      }
      if (typeof opts["marker-scale-custom"] === "number") {
        sceneSettings.plotScale = asNumber(opts["marker-scale-custom"], 1)
      }

      if (
        opts["show-compass"] !== undefined ||
        opts["compass-offset"] !== undefined ||
        opts["compass-size"] !== undefined ||
        opts["compass-background-image"] !== undefined ||
        opts["compass-needle-image"] !== undefined ||
        opts["compass-scale-compensation"] !== undefined
      ) {
        sceneSettings.compass = {
          ...sceneSettings.compass,
          visible: asBool(opts["show-compass"], sceneSettings.compass?.visible ?? false),
          offset: asVec2(opts["compass-offset"], sceneSettings.compass?.offset ?? [20, 20]),
          size: asVec2(opts["compass-size"], sceneSettings.compass?.size ?? [48, 48]),
          ...(opts["compass-background-image"] !== undefined
            ? { backgroundImage: normalizeAssetUrl(opts["compass-background-image"]) }
            : {}),
          ...(opts["compass-needle-image"] !== undefined
            ? { needleImage: normalizeAssetUrl(opts["compass-needle-image"]) }
            : {}),
          scaleCompensation: asBool(
            opts["compass-scale-compensation"],
            sceneSettings.compass?.scaleCompensation ?? true,
          ),
        }
      }

      if (
        opts["fast3d-mode"] !== undefined ||
        opts["gpu-scores"] !== undefined ||
        opts["fast3d-cache-bytes"] !== undefined
      ) {
        const rawL3d = asString(opts["fast3d-mode"])?.toLowerCase()
        const l3dMode =
          rawL3d === "always" || rawL3d === "on" || rawL3d === "true"
            ? "on"
            : rawL3d === "mobileonly" || rawL3d === "mobile-only" || rawL3d === "mobile"
              ? "mobileOnly"
              : rawL3d === "choose" ||
                  rawL3d === "promptbeforeload" ||
                  rawL3d === "prompt-before-load" ||
                  rawL3d === "prompt"
                ? "promptBeforeLoad"
                : rawL3d === "performance" ||
                    rawL3d === "autobyperformance" ||
                    rawL3d === "auto-by-performance" ||
                    rawL3d === "auto"
                  ? "autoByPerformance"
                  : "off"
        sceneSettings.light3d = {
          ...sceneSettings.light3d,
          mode: l3dMode,
          minGpuScore: Math.max(0, Math.round(asNumber(opts["gpu-scores"], sceneSettings.light3d?.minGpuScore ?? 50))),
          cacheBytes: Math.max(0, Math.round(asNumber(opts["fast3d-cache-bytes"], sceneSettings.light3d?.cacheBytes ?? 0))),
        }
      }

      const aa = asString(opts["anti-aliasing"])?.toLowerCase()
      const resMode = asString(opts["output-reference"])?.toLowerCase()
      const warmupUrl = normalizeAssetUrl(opts["shader-warmup-file"])
      sceneSettings.quality = {
        ...sceneSettings.quality,
        aa: aa === "taa" ? "taa" : aa === "none" ? "none" : "msaa",
        msaaSamples: Math.max(1, Math.min(8, Math.round(asNumber(opts.samples, 4)))),
        resolutionMode: resMode === "screen" ? "screen" : "component",
        resolutionScale: asNumber(opts["output-ratio"], 1),
        highPosPrecision:
          opts["PrePass-position-type"] !== undefined
            ? isHighPrecisionOption(opts["PrePass-position-type"])
            : sceneSettings.quality?.highPosPrecision,
        highColorPrecision:
          opts["PrePass-color-type"] !== undefined
            ? isHighPrecisionOption(opts["PrePass-color-type"])
            : sceneSettings.quality?.highColorPrecision,
        highDepthPrecision:
          opts["PrePass-depth-type"] !== undefined
            ? isHighPrecisionOption(opts["PrePass-depth-type"])
            : sceneSettings.quality?.highDepthPrecision,
        ...(opts["disable-pre-pass-renderer"] !== undefined
          ? { disablePrepass: Boolean(opts["disable-pre-pass-renderer"]) }
          : {}),
        ...(opts["preset-ssr"] !== undefined
          ? { preloadSsr: Boolean(opts["preset-ssr"]) }
          : {}),
        ...(opts["preset-volumetric-system"] !== undefined
          ? { preloadVolumetricLight: Boolean(opts["preset-volumetric-system"]) }
          : {}),
        ...(opts["preset-gtao"] !== undefined
          ? { preloadAo: Boolean(opts["preset-gtao"]) }
          : {}),
        ...(opts["preset-contact-shadow"] !== undefined
          ? { preloadContactShadow: Boolean(opts["preset-contact-shadow"]) }
          : {}),
        ...(warmupUrl ? { warmupFile: warmupUrl } : {}),
      }
      if (typeof opts["child-selection-exclusive"] === "boolean") {
        sceneSettings.childSelectionExclusive = opts["child-selection-exclusive"]
      }

      const toneRaw = typeof opts["tone-mapping-type"] === "string"
        ? opts["tone-mapping-type"].trim().toLowerCase()
        : undefined
      const expModeRaw = asString(opts["exposure-mode"])?.toLowerCase()
      const aoModeRaw = asString(opts["ao-mode"])?.toLowerCase()
      const dofLevelRaw = asString(opts["depth-of-field-blur-level"])?.toLowerCase()
      const lutUrl = normalizeAssetUrl(opts["grading-texture"])

      const bloomCluster = asRecord(opts["bloom-level"])
      const bloomIndexes = Array.isArray(bloomCluster.indexes)
        ? bloomCluster.indexes.filter((v): v is string => typeof v === "string")
        : []
      let bloomClusterEntry: Record<string, unknown> | undefined
      for (const idxKey of bloomIndexes) {
        const candidate = asRecord(bloomCluster[idxKey])
        if (
          candidate["bloom-level-kernel"] !== undefined ||
          candidate["bloom-level-tint"] !== undefined ||
          candidate.kernel !== undefined ||
          candidate.tint !== undefined
        ) {
          bloomClusterEntry = candidate
          break
        }
      }
      const bloomKernelRaw =
        bloomClusterEntry?.["bloom-level-kernel"] ??
        bloomClusterEntry?.kernel ??
        opts["bloom-level-kernel"] ??
        opts["bloom-kernel"]
      const bloomTintRaw =
        bloomClusterEntry?.["bloom-level-tint"] ??
        bloomClusterEntry?.tint ??
        opts["bloom-level-tint"]

      sceneSettings.postProcess = {
        ...sceneSettings.postProcess,
        ...(opts.contrast !== undefined ? { contrast: asNumber(opts.contrast, 1) } : {}),
        ...(opts.saturation !== undefined ? { saturation: asNumber(opts.saturation, 0) } : {}),
        ...(opts.hue !== undefined ? { hue: asNumber(opts.hue, 0) } : {}),
        ...(opts.density !== undefined || opts["hue-intensity"] !== undefined
          ? { hueIntensity: asNumber(opts.density ?? opts["hue-intensity"], 0) }
          : {}),
        ...(opts.brightness !== undefined ? { brightness: asNumber(opts.brightness, 0) } : {}),
        ...(toneRaw !== undefined
          ? { toneMapping: toneRaw === "none" || toneRaw === "" ? "none" : "aces" }
          : {}),
        ...(opts.vignette !== undefined || opts["vignette-weight"] !== undefined || opts["vignette-color"] !== undefined
          ? {
              vignette: {
                ...sceneSettings.postProcess?.vignette,
                enabled: asBool(opts.vignette, sceneSettings.postProcess?.vignette?.enabled ?? false),
                weight: asNumber(opts["vignette-weight"], sceneSettings.postProcess?.vignette?.weight ?? 0.35),
                color: asString(opts["vignette-color"]) ?? sceneSettings.postProcess?.vignette?.color ?? "#000000",
              },
            }
          : {}),
        ...(opts.dithering !== undefined || opts["dithering-intensity"] !== undefined
          ? {
              dithering: {
                ...sceneSettings.postProcess?.dithering,
                enabled: asBool(opts.dithering, sceneSettings.postProcess?.dithering?.enabled ?? false),
                intensity: asNumber(opts["dithering-intensity"], sceneSettings.postProcess?.dithering?.intensity ?? 0.5),
              },
            }
          : {}),
        ...(opts["color-grading"] !== undefined || lutUrl !== undefined || opts["grading-texture-level"] !== undefined
          ? {
              colorGrading: {
                ...sceneSettings.postProcess?.colorGrading,
                enabled: asBool(opts["color-grading"], sceneSettings.postProcess?.colorGrading?.enabled ?? false),
                ...(lutUrl ? { lutUrl } : {}),
                intensity: asNumber(opts["grading-texture-level"], sceneSettings.postProcess?.colorGrading?.intensity ?? 1),
              },
            }
          : {}),
        ...(expModeRaw !== undefined ||
        opts.exposure !== undefined ||
        opts["exposure-compensation"] !== undefined ||
        opts["exposure-speedUp"] !== undefined ||
        opts["exposure-speedDown"] !== undefined ||
        opts["exposure-lowPercent"] !== undefined ||
        opts["exposure-highPercent"] !== undefined
          ? {
              exposure: {
                ...sceneSettings.postProcess?.exposure,
                ...(expModeRaw !== undefined
                  ? {
                      mode: expModeRaw.includes("histogram")
                        ? "histogramAuto"
                        : expModeRaw.includes("basic")
                          ? "basicAuto"
                          : "manual",
                    }
                  : {}),
                ...(opts.exposure !== undefined ? { value: asNumber(opts.exposure, 1) } : {}),
                ...(opts["exposure-compensation"] !== undefined
                  ? { compensation: asNumber(opts["exposure-compensation"], 0) }
                  : {}),
                ...(opts["exposure-speedUp"] !== undefined
                  ? { speedUp: asNumber(opts["exposure-speedUp"], 3) }
                  : {}),
                ...(opts["exposure-speedDown"] !== undefined
                  ? { speedDown: asNumber(opts["exposure-speedDown"], 1) }
                  : {}),
                ...(opts["exposure-lowPercent"] !== undefined
                  ? { lowPercent: asNumber(opts["exposure-lowPercent"], 10) }
                  : {}),
                ...(opts["exposure-highPercent"] !== undefined
                  ? { highPercent: asNumber(opts["exposure-highPercent"], 90) }
                  : {}),
              },
            }
          : {}),
        ...(opts.bloom !== undefined ||
        opts["bloom-enable"] !== undefined ||
        opts["bloom-weight"] !== undefined ||
        opts["bloom-intensity"] !== undefined ||
        opts["bloom-texture-ratio"] !== undefined ||
        opts["bloom-level"] !== undefined ||
        opts["bloom-level-kernel"] !== undefined ||
        opts["bloom-level-tint"] !== undefined ||
        opts["bloom-kernel"] !== undefined
          ? {
              bloom: {
                ...sceneSettings.postProcess?.bloom,
                enabled: asBool(
                  opts.bloom ?? opts["bloom-enable"],
                  sceneSettings.postProcess?.bloom?.enabled ?? false,
                ),
                weight: asNumber(
                  opts["bloom-weight"] ?? opts["bloom-intensity"],
                  sceneSettings.postProcess?.bloom?.weight ?? 0.25,
                ),
                textureRatio: asNumber(
                  opts["bloom-texture-ratio"],
                  sceneSettings.postProcess?.bloom?.textureRatio ?? 0.5,
                ),
                kernel: asNumber(
                  bloomKernelRaw,
                  sceneSettings.postProcess?.bloom?.kernel ?? 64,
                ),
                ...(() => {
                  const tintHex = normalizeRgbTintToHex(bloomTintRaw, "")
                  return tintHex ? { tint: tintHex } : {}
                })(),
              },
            }
          : {}),
        ...(opts.glow !== undefined || opts["glow-intensity"] !== undefined || opts["glow-main-texture-ratio"] !== undefined
          ? {
              glow: {
                ...sceneSettings.postProcess?.glow,
                enabled: asBool(opts.glow, sceneSettings.postProcess?.glow?.enabled ?? false),
                intensity: asNumber(opts["glow-intensity"], sceneSettings.postProcess?.glow?.intensity ?? 0.5),
                mainTextureRatio: asNumber(
                  opts["glow-main-texture-ratio"],
                  sceneSettings.postProcess?.glow?.mainTextureRatio ?? 0.5,
                ),
              },
            }
          : {}),
        ...(opts.SSR !== undefined ||
        opts["SSR-strength"] !== undefined ||
        opts["SSR-reflection-energy-attenuation"] !== undefined ||
        opts["SSR-blur-strength"] !== undefined ||
        opts["SSR-high-precision-edge"] !== undefined
          ? {
              ssr: {
                ...sceneSettings.postProcess?.ssr,
                enabled: asBool(opts.SSR, sceneSettings.postProcess?.ssr?.enabled ?? false),
                strength: asNumber(opts["SSR-strength"], sceneSettings.postProcess?.ssr?.strength ?? 1),
                attenuation: asNumber(
                  opts["SSR-reflection-energy-attenuation"],
                  sceneSettings.postProcess?.ssr?.attenuation ?? 0.2,
                ),
                blurStrength: asNumber(
                  opts["SSR-blur-strength"],
                  sceneSettings.postProcess?.ssr?.blurStrength ?? 0.02,
                ),
                highPrecisionEdge: asBool(
                  opts["SSR-high-precision-edge"],
                  sceneSettings.postProcess?.ssr?.highPrecisionEdge ?? false,
                ),
              },
            }
          : {}),
        ...(opts.ao !== undefined ||
        opts.ssao !== undefined ||
        aoModeRaw !== undefined ||
        opts["ssao-strength"] !== undefined ||
        opts["ssao-radius"] !== undefined ||
        opts["gtao-maxDistance"] !== undefined ||
        opts["gtao-maxPixel"] !== undefined ||
        opts["gtao-darkFactor"] !== undefined ||
        opts["gtao-rayMarchSegment"] !== undefined
          ? {
              ao: {
                ...sceneSettings.postProcess?.ao,
                enabled: asBool(opts.ao ?? opts.ssao, sceneSettings.postProcess?.ao?.enabled ?? false),
                ...(aoModeRaw !== undefined
                  ? {
                      mode: aoModeRaw === "gtao"
                        ? "gtao"
                        : aoModeRaw === "ssao"
                          ? "ssao"
                          : "off",
                    }
                  : {}),
                ssaoStrength: asNumber(opts["ssao-strength"], sceneSettings.postProcess?.ao?.ssaoStrength ?? 1),
                ssaoRadius: asNumber(opts["ssao-radius"], sceneSettings.postProcess?.ao?.ssaoRadius ?? 1.5),
                gtaoMaxDistance: asNumber(opts["gtao-maxDistance"], sceneSettings.postProcess?.ao?.gtaoMaxDistance ?? 2),
                gtaoMaxPixel: asNumber(opts["gtao-maxPixel"], sceneSettings.postProcess?.ao?.gtaoMaxPixel ?? 50),
                gtaoDarkFactor: asNumber(opts["gtao-darkFactor"], sceneSettings.postProcess?.ao?.gtaoDarkFactor ?? 0.35),
                gtaoSteps: Math.max(
                  1,
                  Math.round(asNumber(opts["gtao-rayMarchSegment"], sceneSettings.postProcess?.ao?.gtaoSteps ?? 16)),
                ),
              },
            }
          : {}),
        ...(opts.motionBlur !== undefined ||
        opts["motion-blur-strength"] !== undefined ||
        opts["motion-blur-samples"] !== undefined ||
        opts["motion-blur-object"] !== undefined
          ? {
              motionBlur: {
                ...sceneSettings.postProcess?.motionBlur,
                enabled: asBool(opts.motionBlur, sceneSettings.postProcess?.motionBlur?.enabled ?? false),
                strength: asNumber(
                  opts["motion-blur-strength"],
                  sceneSettings.postProcess?.motionBlur?.strength ?? 0.5,
                ),
                samples: Math.max(
                  1,
                  Math.round(asNumber(opts["motion-blur-samples"], sceneSettings.postProcess?.motionBlur?.samples ?? 16)),
                ),
                perObject: asBool(
                  opts["motion-blur-object"],
                  sceneSettings.postProcess?.motionBlur?.perObject ?? false,
                ),
              },
            }
          : {}),
        ...(opts.depthOfField !== undefined ||
        opts["depth-of-field-factor"] !== undefined ||
        opts["depth-of-field-focus-distance"] !== undefined ||
        dofLevelRaw !== undefined
          ? {
              dof: {
                ...sceneSettings.postProcess?.dof,
                enabled: asBool(opts.depthOfField, sceneSettings.postProcess?.dof?.enabled ?? false),
                factor: asNumber(opts["depth-of-field-factor"], sceneSettings.postProcess?.dof?.factor ?? 1.4),
                focusDistance: asNumber(
                  opts["depth-of-field-focus-distance"],
                  sceneSettings.postProcess?.dof?.focusDistance ?? 25,
                ),
                ...(dofLevelRaw !== undefined
                  ? {
                      blurLevel: dofLevelRaw === "low"
                        ? "low"
                        : dofLevelRaw === "high"
                          ? "high"
                          : "medium",
                    }
                  : {}),
              },
            }
          : {}),
        ...(opts.heatDistortion !== undefined ||
        opts["heat-distortion-strength"] !== undefined ||
        opts["heat-distortion-density"] !== undefined ||
        opts["heat-distortion-frequency"] !== undefined
          ? {
              heatDistortion: {
                ...sceneSettings.postProcess?.heatDistortion,
                enabled: asBool(opts.heatDistortion, sceneSettings.postProcess?.heatDistortion?.enabled ?? false),
                strength: asNumber(
                  opts["heat-distortion-strength"],
                  sceneSettings.postProcess?.heatDistortion?.strength ?? 0.25,
                ),
                density: asNumber(
                  opts["heat-distortion-density"],
                  sceneSettings.postProcess?.heatDistortion?.density ?? 1,
                ),
                frequency: asNumber(
                  opts["heat-distortion-frequency"],
                  sceneSettings.postProcess?.heatDistortion?.frequency ?? 2,
                ),
              },
            }
          : {}),
      }
      for (const child of children) visitPiece(child, undefined)
      return
    }

    if (type === "sky") {
      const skyType = asString(opts["sky-type"])?.toLowerCase()
      sky.type = skyType === "static" ? "static" : "dynamic"
      sky.skyColor = asString(opts["sky-color"]) ?? sky.skyColor
      if (opts["sky-alpha"] !== undefined) {
        sky.skyAlpha = asNumber(opts["sky-alpha"], sky.skyAlpha ?? 1)
      }
      if (opts["sky-texture-type"] !== undefined) {
        sky.skyTextureType = asString(opts["sky-texture-type"]) ?? sky.skyTextureType
      }
      sky.hdriUrl = normalizeAssetUrl(opts["sky-texture"]) ?? sky.hdriUrl
      if (opts["sky-textures-cluster"] !== undefined) {
        const rawCluster = opts["sky-textures-cluster"]
        const urls: string[] = []
        if (Array.isArray(rawCluster)) {
          for (const entry of rawCluster) {
            const u = normalizeAssetUrl(entry)
            if (u) urls.push(u)
          }
        } else {
          const clusterRec = asRecord(rawCluster)
          const idxs = Array.isArray(clusterRec.indexes) ? clusterRec.indexes : Object.keys(clusterRec)
          for (const key of idxs) {
            if (typeof key !== "string" || key === "indexes") continue
            const item = asRecord(clusterRec[key])
            const u = normalizeAssetUrl(item["sky-texture-multi"] ?? item.url ?? clusterRec[key])
            if (u) urls.push(u)
          }
        }
        if (urls.length > 0) sky.skyTexturesCluster = urls
      }
      if (opts["sky-texture-intensity"] !== undefined) {
        sky.skyMapIntensity = asNumber(opts["sky-texture-intensity"], sky.skyMapIntensity ?? 1)
      }
      if (opts["lensflare-intensity"] !== undefined) {
        sky.lensFlareIntensity = asNumber(opts["lensflare-intensity"], sky.lensFlareIntensity ?? 0)
      }
      if (opts["allow-pick"] !== undefined) {
        sky.allowPick = Boolean(opts["allow-pick"])
      }
      if (opts["pick-distance"] !== undefined) {
        sky.pickDistance = asNumber(opts["pick-distance"], sky.pickDistance ?? 200)
      }

      if (
        opts["ambient-intensity"] !== undefined ||
        opts["ambient-diffuseColor"] !== undefined ||
        opts["ambient-groundColor"] !== undefined
      ) {
        sky.ambient = {
          ...sky.ambient,
          ...(opts["ambient-intensity"] !== undefined
            ? { intensity: asNumber(opts["ambient-intensity"], sky.ambient?.intensity ?? 0.5) }
            : {}),
          ...(opts["ambient-diffuseColor"] !== undefined
            ? { topColor: asString(opts["ambient-diffuseColor"]) ?? "#ffffff" }
            : {}),
          ...(opts["ambient-groundColor"] !== undefined
            ? { bottomColor: asString(opts["ambient-groundColor"]) ?? "#222222" }
            : {}),
        }
      }

      const rawEnvTex = opts["enviroment-texture"]
      const envTexStr = asString(rawEnvTex)
      const envTexIsSky = envTexStr?.toLowerCase() === "sky"
      const resolvedEnvUrl = envTexIsSky ? undefined : normalizeAssetUrl(rawEnvTex)
      if (
        rawEnvTex !== undefined ||
        opts["enviroment-reflection-intensity"] !== undefined ||
        opts["enviroment-diffuse-intensity"] !== undefined ||
        opts["enviroment-texture-rotationY"] !== undefined ||
        opts["enviroment-intensity"] !== undefined
      ) {
        sky.ibl = {
          ...sky.ibl,
          ...(envTexIsSky
            ? { source: "sky", url: undefined }
            : resolvedEnvUrl
              ? { source: "url", url: resolvedEnvUrl }
              : {}),
          ...(opts["enviroment-reflection-intensity"] !== undefined ||
          opts["enviroment-intensity"] !== undefined
            ? {
                reflectionIntensity: asNumber(
                  opts["enviroment-reflection-intensity"] ?? opts["enviroment-intensity"],
                  sky.ibl?.reflectionIntensity ?? 1,
                ),
              }
            : {}),
          ...(opts["enviroment-diffuse-intensity"] !== undefined
            ? {
                diffuseIntensity: asNumber(
                  opts["enviroment-diffuse-intensity"],
                  sky.ibl?.diffuseIntensity ?? 1,
                ),
              }
            : {}),
          ...(opts["enviroment-texture-rotationY"] !== undefined
            ? {
                rotationDeg: asNumber(
                  opts["enviroment-texture-rotationY"],
                  sky.ibl?.rotationDeg ?? 0,
                ),
              }
            : {}),
        }
      }

      const hasSunOpts = [
        "sun-enable",
        "sun-intensity",
        "sun-diffuse",
        "sun-color",
        "sun-azimuth",
        "sun-affect-sky",
        "auto-sun-diffuse",
        "sun-shadowEnabled",
        "shadow-enable",
        "sun-shadowGenerator-type",
        "sun-shadowGenerator-numCascades",
        "sun-shadowMapSize",
        "sun-shadow-darkness",
        "sun-shadow-bias",
        "sun-shadow-bias2",
        "sun-shadow-normal-bias",
        "sun-shadow-normal-bias2",
        "sun-cascadedShadow-rangeMode",
        "sun-shadow-rangeMode",
        "sun-shadow-autoCalcShadowZBounds",
        "sun-shadow-areaCenter",
        "sun-shadow-areaSize",
        "sun-shadow-frustumSize",
        "shadow-distance",
        "sun-shadow-refresh-rate",
        "sun-shadow-lambda",
        "sun-shadow-mesh-culling",
        "sun-shadow-active-meshes-only",
        "sun-shadow-max-building-height",
        "sun-shadow-fill-light-color",
        "light-shaft-bloom-enable",
        "light-shaft-bloom-scale",
        "light-shaft-max-brightness",
        "light-shaft-bloom-tint",
        "contact-shadow-enable",
        "contact-shadow-darkness",
        "contact-shadow-step-count",
        "contact-shadow-ray-length",
      ].some((k) => opts[k] !== undefined)

      if (hasSunOpts) {
        const sunEnabled = asBool(opts["sun-enable"], true)
        const shadowGenType = asString(opts["sun-shadowGenerator-type"])
        const rawRangeMode = asString(
          opts["sun-cascadedShadow-rangeMode"] ?? opts["sun-shadow-rangeMode"],
        )
        const mappedRangeMode =
          rawRangeMode === "manual-frustum"
            ? "manualFrustum"
            : rawRangeMode === "auto-update" || opts["sun-shadow-autoUpdateExtends"] === true
              ? "autoUpdate"
              : rawRangeMode === "area-box"
                ? "areaBox"
                : rawRangeMode === "default"
                  ? "default"
                  : undefined
        const shadowColor = asString(opts["sun-diffuse"] ?? opts["sun-color"])
        const fillColor = asString(opts["sun-shadow-fill-light-color"])
        sky.sun = {
          ...sky.sun,
          ...(shadowColor ? { color: shadowColor } : {}),
          ...(opts["sun-intensity"] !== undefined || opts["sun-enable"] !== undefined
            ? { intensity: sunEnabled ? asNumber(opts["sun-intensity"], sky.sun?.intensity ?? 3) : 0 }
            : {}),
          ...(opts["sun-azimuth"] !== undefined
            ? { azimuthDeg: asNumber(opts["sun-azimuth"], sky.sun?.azimuthDeg ?? 45) }
            : {}),
          ...(opts["sun-affect-sky"] !== undefined
            ? { affectSky: Boolean(opts["sun-affect-sky"]) }
            : {}),
          ...(opts["auto-sun-diffuse"] !== undefined
            ? { atmosphereTint: Boolean(opts["auto-sun-diffuse"]) }
            : {}),
          ...(opts["sun-shadowEnabled"] !== undefined || opts["shadow-enable"] !== undefined
            ? {
                shadowsEnabled: asBool(
                  opts["sun-shadowEnabled"] ?? opts["shadow-enable"],
                  sky.sun?.shadowsEnabled ?? true,
                ),
              }
            : {}),
          ...(shadowGenType
            ? {
                shadowType: shadowGenType === "ShadowGenerator" ? "standard" : "cascaded",
              }
            : {}),
          ...(opts["sun-shadowGenerator-numCascades"] !== undefined
            ? {
                cascades: Math.round(
                  asNumber(opts["sun-shadowGenerator-numCascades"], sky.sun?.cascades ?? 3),
                ),
              }
            : {}),
          ...(opts["sun-shadowMapSize"] !== undefined
            ? {
                shadowResolution: Math.round(
                  asNumber(opts["sun-shadowMapSize"], sky.sun?.shadowResolution ?? 2048),
                ),
              }
            : {}),
          ...(opts["sun-shadow-darkness"] !== undefined
            ? { shadowStrength: asNumber(opts["sun-shadow-darkness"], sky.sun?.shadowStrength ?? 1) }
            : {}),
          ...(opts["sun-shadow-bias"] !== undefined
            ? { shadowBias: asNumber(opts["sun-shadow-bias"], sky.sun?.shadowBias ?? 0.005) }
            : {}),
          ...(opts["sun-shadow-bias2"] !== undefined
            ? { shadowBias2: asNumber(opts["sun-shadow-bias2"], sky.sun?.shadowBias2 ?? 0.00005) }
            : {}),
          ...(opts["sun-shadow-normal-bias"] !== undefined
            ? {
                shadowNormalBias: asNumber(
                  opts["sun-shadow-normal-bias"],
                  sky.sun?.shadowNormalBias ?? 0.0001,
                ),
              }
            : {}),
          ...(opts["sun-shadow-normal-bias2"] !== undefined
            ? {
                shadowNormalBias2: asNumber(
                  opts["sun-shadow-normal-bias2"],
                  sky.sun?.shadowNormalBias2 ?? 0.0001,
                ),
              }
            : {}),
          ...(mappedRangeMode ? { shadowRangeMode: mappedRangeMode } : {}),
          ...(opts["sun-shadow-autoCalcShadowZBounds"] !== undefined
            ? { autoCalcShadowZBounds: Boolean(opts["sun-shadow-autoCalcShadowZBounds"]) }
            : {}),
          ...(Array.isArray(opts["sun-shadow-areaCenter"])
            ? { shadowAreaCenter: asVec3(opts["sun-shadow-areaCenter"], [0, 0, 0]) }
            : {}),
          ...(Array.isArray(opts["sun-shadow-areaSize"])
            ? { shadowAreaSize: asVec3(opts["sun-shadow-areaSize"], [200, 200, 200]) }
            : {}),
          ...(opts["sun-shadow-frustumSize"] !== undefined
            ? { shadowFrustumSize: asNumber(opts["sun-shadow-frustumSize"], 1024) }
            : {}),
          ...(opts["shadow-distance"] !== undefined
            ? { spatialSizeM: asNumber(opts["shadow-distance"], 200) }
            : {}),
          ...(opts["sun-shadow-refresh-rate"] !== undefined
            ? { refreshInterval: Math.round(asNumber(opts["sun-shadow-refresh-rate"], 1)) }
            : {}),
          ...(opts["sun-shadow-lambda"] !== undefined
            ? { shadowLambda: asNumber(opts["sun-shadow-lambda"], 1) }
            : {}),
          ...(opts["sun-shadow-mesh-culling"] !== undefined ||
          opts["sun-shadow-active-meshes-only"] !== undefined
            ? {
                cullOutsideFrustum: Boolean(
                  opts["sun-shadow-mesh-culling"] ?? opts["sun-shadow-active-meshes-only"],
                ),
              }
            : {}),
          ...(opts["sun-shadow-max-building-height"] !== undefined
            ? { maxBuildingHeight: asNumber(opts["sun-shadow-max-building-height"], 100) }
            : {}),
          ...(fillColor ? { sunShadowFillLightColor: fillColor } : {}),
          ...(opts["light-shaft-bloom-enable"] !== undefined ||
          opts["light-shaft-bloom-scale"] !== undefined ||
          opts["light-shaft-max-brightness"] !== undefined ||
          opts["light-shaft-bloom-tint"] !== undefined
            ? {
                godRays: {
                  ...sky.sun?.godRays,
                  ...(opts["light-shaft-bloom-enable"] !== undefined
                    ? { enabled: Boolean(opts["light-shaft-bloom-enable"]) }
                    : {}),
                  ...(opts["light-shaft-bloom-scale"] !== undefined
                    ? { intensity: asNumber(opts["light-shaft-bloom-scale"], 0.5) }
                    : {}),
                  ...(opts["light-shaft-max-brightness"] !== undefined
                    ? { maxBrightness: asNumber(opts["light-shaft-max-brightness"], 2) }
                    : {}),
                  ...(opts["light-shaft-bloom-tint"] !== undefined
                    ? { color: asString(opts["light-shaft-bloom-tint"]) ?? "#ffffffff" }
                    : {}),
                },
              }
            : {}),
          ...(opts["contact-shadow-enable"] !== undefined ||
          opts["contact-shadow-darkness"] !== undefined ||
          opts["contact-shadow-step-count"] !== undefined ||
          opts["contact-shadow-ray-length"] !== undefined
            ? {
                contactShadows: {
                  ...sky.sun?.contactShadows,
                  ...(opts["contact-shadow-enable"] !== undefined
                    ? { enabled: Boolean(opts["contact-shadow-enable"]) }
                    : {}),
                  ...(opts["contact-shadow-darkness"] !== undefined
                    ? { intensity: asNumber(opts["contact-shadow-darkness"], 0.2) }
                    : {}),
                  ...(opts["contact-shadow-step-count"] !== undefined
                    ? { stepCount: Math.round(asNumber(opts["contact-shadow-step-count"], 8)) }
                    : {}),
                  ...(opts["contact-shadow-ray-length"] !== undefined
                    ? { rayLength: asNumber(opts["contact-shadow-ray-length"], 500) }
                    : {}),
                },
              }
            : {}),
        }
      }

      const hasCloudOpts = [
        "cloud",
        "cloud-enable",
        "cloud-quality",
        "num-primary-steps",
        "num-light-steps",
        "cloud-type",
        "cloud-control",
        "use-density-map",
        "density-map",
        "cloud-density-map",
        "density-multiplier",
        "cloud-density",
        "shape-coverage",
        "cloud-coverage",
        "sky-cloudy",
        "shape-factor",
        "shape-scale",
        "erosion-factor",
        "erosion-scale",
        "lowest-cloud-altitude",
        "cloud-thickness",
        "scattering-tint",
        "cirrus-cloudy",
        "cirrus-type",
        "cirrus-rain",
        "cloud-standalone-wind-control",
        "cloud-wind-speed",
        "cloud-wind-direction",
        "cloud-shadow",
      ].some((k) => opts[k] !== undefined)

      if (hasCloudOpts) {
        const rawQuality = asString(opts["cloud-quality"])?.toLowerCase()
        const mappedQuality =
          rawQuality === "2" || rawQuality === "high"
            ? "high"
            : rawQuality === "1" || rawQuality === "medium"
              ? "medium"
              : rawQuality === "0" || rawQuality === "low"
                ? "low"
                : undefined
        const densityMapUrl = normalizeAssetUrl(opts["density-map"] ?? opts["cloud-density-map"])
        sky.clouds = {
          ...sky.clouds,
          enabled: asBool(opts.cloud ?? opts["cloud-enable"], sky.clouds?.enabled ?? true),
          ...(mappedQuality ? { quality: mappedQuality } : {}),
          ...(opts["num-primary-steps"] !== undefined
            ? { primarySteps: Math.round(asNumber(opts["num-primary-steps"], 48)) }
            : {}),
          ...(opts["num-light-steps"] !== undefined
            ? { lightSteps: Math.round(asNumber(opts["num-light-steps"], 8)) }
            : {}),
          ...(opts["cloud-type"] !== undefined ? { cloudType: asString(opts["cloud-type"]) } : {}),
          ...(opts["cloud-control"] !== undefined
            ? { controlMode: asString(opts["cloud-control"]) }
            : {}),
          ...(opts["use-density-map"] !== undefined
            ? { useCloudMap: Boolean(opts["use-density-map"]) }
            : {}),
          ...(densityMapUrl ? { densityMapUrl } : {}),
          ...(opts["density-multiplier"] !== undefined || opts["cloud-density"] !== undefined
            ? {
                density: asNumber(
                  opts["density-multiplier"] ?? opts["cloud-density"],
                  sky.clouds?.density ?? 0.35,
                ),
              }
            : {}),
          ...(opts["shape-coverage"] !== undefined ||
          opts["cloud-coverage"] !== undefined ||
          opts["sky-cloudy"] !== undefined ||
          opts["shape-factor"] !== undefined
            ? {
                coverage: asNumber(
                  opts["shape-coverage"] ??
                    opts["cloud-coverage"] ??
                    opts["sky-cloudy"] ??
                    opts["shape-factor"],
                  sky.clouds?.coverage ?? 0.5,
                ),
              }
            : {}),
          ...(opts["shape-scale"] !== undefined
            ? { repeat: asNumber(opts["shape-scale"], 3.5) }
            : {}),
          ...(opts["erosion-factor"] !== undefined
            ? { erosionStrength: asNumber(opts["erosion-factor"], 0.35) }
            : {}),
          ...(opts["erosion-scale"] !== undefined
            ? { erosionRepeat: asNumber(opts["erosion-scale"], 80) }
            : {}),
          ...(opts["lowest-cloud-altitude"] !== undefined
            ? { altitudeM: asNumber(opts["lowest-cloud-altitude"], 1500) }
            : {}),
          ...(opts["cloud-thickness"] !== undefined
            ? { thicknessM: asNumber(opts["cloud-thickness"], 4000) }
            : {}),
          ...(opts["scattering-tint"] !== undefined
            ? { scatterColor: asString(opts["scattering-tint"]) ?? "#c8d8f0" }
            : {}),
          ...(opts["cirrus-cloudy"] !== undefined
            ? { cirrusRatio: asNumber(opts["cirrus-cloudy"], 0.2) }
            : {}),
          ...(opts["cirrus-type"] !== undefined
            ? { cirrusType: asString(opts["cirrus-type"]) }
            : {}),
          ...(opts["cirrus-rain"] !== undefined
            ? { cirrusDensity: asNumber(opts["cirrus-rain"], 0.2) }
            : {}),
          ...(opts["cloud-standalone-wind-control"] !== undefined
            ? { independentWind: Boolean(opts["cloud-standalone-wind-control"]) }
            : {}),
          ...(opts["cloud-wind-speed"] !== undefined
            ? { windSpeedKmh: asNumber(opts["cloud-wind-speed"], 50) }
            : {}),
          ...(opts["cloud-wind-direction"] !== undefined
            ? { windDirDeg: asNumber(opts["cloud-wind-direction"], 0) }
            : {}),
          ...(opts["cloud-shadow"] !== undefined
            ? { castShadows: Boolean(opts["cloud-shadow"]) }
            : {}),
        }
      }

      const hasFogOpts = [
        "fog-enable",
        "fog",
        "fog-density",
        "fogDensity",
        "fog-height-falloff",
        "fog-height-offset",
        "fog-max-opacity",
        "fog-start-distance",
        "fog-cutoff-distance",
        "fogHeightEnd",
        "fog-max-observer-height",
        "fog-color",
        "fogColor",
        "auto-fog-color",
        "autoFogColor",
        "sun-affects-fog-color",
        "fog-directional-inscattering-exponent",
        "fog-directional-inscattering-start-distance",
        "fog2-density",
        "fog2-height-falloff",
        "fog2-height-offset",
        "volumetric-fog-enable",
        "volumetric-fog-extinction-scale",
        "volumetric-fog-color",
      ].some((k) => opts[k] !== undefined)

      if (hasFogOpts) {
        const densityVal =
          opts["fog-density"] !== undefined || opts.fogDensity !== undefined
            ? asNumber(opts["fog-density"] ?? opts.fogDensity, 0.02)
            : sky.fog?.density
        const explicitFogBool =
          opts["fog-enable"] !== undefined
            ? Boolean(opts["fog-enable"])
            : opts.fog !== undefined
              ? Boolean(opts.fog)
              : undefined
        const inferredEnabled =
          explicitFogBool ??
          ((densityVal !== undefined && densityVal > 0) ||
            Boolean(opts["volumetric-fog-enable"]) ||
            (sky.fog?.enabled ?? false))
        const fogColor = asString(opts["fog-color"] ?? opts.fogColor)
        sky.fog = {
          ...sky.fog,
          enabled: inferredEnabled,
          ...(fogColor ? { color: fogColor } : {}),
          ...(densityVal !== undefined ? { density: densityVal } : {}),
          ...(opts["fog-height-falloff"] !== undefined
            ? { heightFalloff: asNumber(opts["fog-height-falloff"], 0.2) }
            : {}),
          ...(opts["fog-height-offset"] !== undefined
            ? { heightOffset: asNumber(opts["fog-height-offset"], 0) }
            : {}),
          ...(opts["fog-max-opacity"] !== undefined
            ? { maxOpacity: asNumber(opts["fog-max-opacity"], 1) }
            : {}),
          ...(opts["fog-start-distance"] !== undefined
            ? { startDistance: asNumber(opts["fog-start-distance"], 0) }
            : {}),
          ...(opts["fog-cutoff-distance"] !== undefined || opts.fogHeightEnd !== undefined
            ? {
                endDistance: asNumber(
                  opts["fog-cutoff-distance"] ?? opts.fogHeightEnd,
                  sky.fog?.endDistance ?? 2000,
                ),
              }
            : {}),
          ...(opts["fog-max-observer-height"] !== undefined
            ? { maxViewAltitudeM: asNumber(opts["fog-max-observer-height"], 65536) }
            : {}),
          ...(opts["auto-fog-color"] !== undefined || opts.autoFogColor !== undefined
            ? { affectByAtmosphere: Boolean(opts["auto-fog-color"] ?? opts.autoFogColor) }
            : {}),
          ...(opts["sun-affects-fog-color"] !== undefined
            ? { affectBySun: Boolean(opts["sun-affects-fog-color"]) }
            : {}),
          ...(opts["fog-directional-inscattering-exponent"] !== undefined
            ? {
                sunScatterExponent: asNumber(opts["fog-directional-inscattering-exponent"], 2),
              }
            : {}),
          ...(opts["fog-directional-inscattering-start-distance"] !== undefined
            ? {
                sunScatterStart: asNumber(opts["fog-directional-inscattering-start-distance"], 0),
              }
            : {}),
          ...(opts["fog2-density"] !== undefined
            ? { secondaryDensity: asNumber(opts["fog2-density"], 0) }
            : {}),
          ...(opts["fog2-height-falloff"] !== undefined
            ? { secondaryFalloff: asNumber(opts["fog2-height-falloff"], 0.2) }
            : {}),
          ...(opts["fog2-height-offset"] !== undefined
            ? { secondaryOffset: asNumber(opts["fog2-height-offset"], 0) }
            : {}),
          ...(opts["volumetric-fog-enable"] !== undefined
            ? { volumetricEnabled: Boolean(opts["volumetric-fog-enable"]) }
            : {}),
          ...(opts["volumetric-fog-extinction-scale"] !== undefined
            ? { volumetricExtinctionRange: asNumber(opts["volumetric-fog-extinction-scale"], 1) * 500 }
            : {}),
          ...(opts["volumetric-fog-color"] !== undefined
            ? { volumetricColor: asString(opts["volumetric-fog-color"]) ?? "#ffffff" }
            : {}),
        }
      }

      if (
        opts["ground-tint"] !== undefined ||
        opts["aerial-perspective"] !== undefined ||
        opts.atmosphereScattering !== undefined ||
        opts["multi-scattering-factor"] !== undefined ||
        opts["rayleigh-exponential-distribution"] !== undefined ||
        opts["rayleigh-scattering-scale"] !== undefined ||
        opts["mie-exponential-distribution"] !== undefined ||
        opts["mie-scattering-scale"] !== undefined ||
        opts["mie-absorption-scale"] !== undefined ||
        opts["mie-anisotropy"] !== undefined
      ) {
        sky.atmosphere = {
          ...sky.atmosphere,
          ...(opts["ground-tint"] !== undefined
            ? { groundColor: asString(opts["ground-tint"]) ?? "#2a303a" }
            : {}),
          ...(opts["aerial-perspective"] !== undefined || opts.atmosphereScattering !== undefined
            ? {
                aerialPerspective: Boolean(
                  opts["aerial-perspective"] ?? opts.atmosphereScattering,
                ),
              }
            : {}),
          ...(opts["multi-scattering-factor"] !== undefined
            ? { multiScattering: asNumber(opts["multi-scattering-factor"], 1) }
            : {}),
          ...(opts["rayleigh-exponential-distribution"] !== undefined
            ? { rayleighExponent: asNumber(opts["rayleigh-exponential-distribution"], 8) }
            : {}),
          ...(opts["rayleigh-scattering-scale"] !== undefined
            ? { rayleighScale: asNumber(opts["rayleigh-scattering-scale"], 0.0331) }
            : {}),
          ...(opts["mie-exponential-distribution"] !== undefined
            ? { mieExponent: asNumber(opts["mie-exponential-distribution"], 1.2) }
            : {}),
          ...(opts["mie-scattering-scale"] !== undefined
            ? { mieScale: asNumber(opts["mie-scattering-scale"], 0.003996) }
            : {}),
          ...(opts["mie-absorption-scale"] !== undefined
            ? { mieAbsorptionScale: asNumber(opts["mie-absorption-scale"], 0.00444) }
            : {}),
          ...(opts["mie-anisotropy"] !== undefined
            ? { anisotropy: asNumber(opts["mie-anisotropy"], 0.8) }
            : {}),
        }
      }

      if (
        opts["global-wind-speed"] !== undefined ||
        opts["global-wind-direction"] !== undefined ||
        opts["select-weather"] !== undefined ||
        opts["rainfall-strength"] !== undefined ||
        opts["ponding-strength"] !== undefined ||
        opts["lightning-frequency"] !== undefined ||
        opts["snowfall-strength"] !== undefined ||
        opts["snow-cover-strength"] !== undefined
      ) {
        const rawWeather = asString(opts["select-weather"])?.toLowerCase()
        const weatherType =
          rawWeather === "rain" ? "rain" : rawWeather === "snow" ? "snow" : rawWeather === "none" ? "none" : undefined
        sky.weather = {
          ...sky.weather,
          ...(opts["global-wind-speed"] !== undefined
            ? { windSpeed: asNumber(opts["global-wind-speed"], 25) }
            : {}),
          ...(opts["global-wind-direction"] !== undefined
            ? { windDirDeg: asNumber(opts["global-wind-direction"], 0) }
            : {}),
          ...(weatherType ? { weatherType } : {}),
          ...(opts["rainfall-strength"] !== undefined
            ? { rainIntensity: asNumber(opts["rainfall-strength"], 1) }
            : {}),
          ...(opts["ponding-strength"] !== undefined
            ? { puddleIntensity: asNumber(opts["ponding-strength"], 0) }
            : {}),
          ...(opts["lightning-frequency"] !== undefined
            ? { lightningFrequency: asNumber(opts["lightning-frequency"], 1) }
            : {}),
          ...(opts["snowfall-strength"] !== undefined
            ? { snowIntensity: asNumber(opts["snowfall-strength"], 1) }
            : {}),
          ...(opts["snow-cover-strength"] !== undefined
            ? { snowAccumulation: asNumber(opts["snow-cover-strength"], 0) }
            : {}),
        }
      }

      if (
        opts.birds !== undefined ||
        opts["birds-position"] !== undefined ||
        opts["birds-position-range"] !== undefined ||
        opts["birds-number"] !== undefined
      ) {
        sky.birds = {
          ...sky.birds,
          ...(opts.birds !== undefined ? { enabled: Boolean(opts.birds) } : {}),
          ...(Array.isArray(opts["birds-position"])
            ? { position: asVec3(opts["birds-position"], [0, 150, 0]) }
            : {}),
          ...(Array.isArray(opts["birds-position-range"])
            ? { positionRange: asVec3(opts["birds-position-range"], [500, 50, 500]) }
            : {}),
          ...(opts["birds-number"] !== undefined
            ? { count: Math.max(0, Math.round(asNumber(opts["birds-number"], 30))) }
            : {}),
        }
      }

      if (
        opts["night-sky-enable"] !== undefined ||
        opts["night-star-density"] !== undefined ||
        opts.starry !== undefined ||
        opts["lunar-phase"] !== undefined ||
        opts["moon-scale"] !== undefined
      ) {
        const enabled = asBool(opts["night-sky-enable"], true)
        sky.nightSky = {
          ...sky.nightSky,
          ...(opts["night-sky-enable"] !== undefined ||
          opts["night-star-density"] !== undefined ||
          opts.starry !== undefined
            ? {
                starry: enabled
                  ? asNumber(opts["night-star-density"] ?? opts.starry, sky.nightSky?.starry ?? 0.7)
                  : 0,
              }
            : {}),
          ...(opts["lunar-phase"] !== undefined
            ? { lunarPhase: asNumber(opts["lunar-phase"], 0) }
            : {}),
          ...(opts["moon-scale"] !== undefined
            ? { moonScale: asNumber(opts["moon-scale"], 1) }
            : {}),
        }
      }
      for (const child of children) visitPiece(child, undefined)
      return
    }

    if (
      type === "arc-rotate-camera" ||
      type === "walk-camera" ||
      type === "follow-camera" ||
      type === "fps-camera" ||
      type === "third-person-camera" ||
      type === "cesium-camera"
    ) {
      const cam = createDefaultTwinCamera()
      cam.id = uid
      cam.name = name
      cam.kind =
        type === "walk-camera"
          ? "walk"
          : type === "follow-camera"
            ? "follow"
            : type === "fps-camera"
              ? "fps"
              : type === "third-person-camera"
                ? "thirdPerson"
                : type === "cesium-camera"
                  ? "cesium"
                  : "arcRotate"

      const rawPv = Array.isArray(opts["perspective-vector"])
        ? opts["perspective-vector"].map((v) => asNumber(v, 0))
        : undefined
      if (rawPv && rawPv.length > 0) {
        cam.perspectiveVector = rawPv
      }

      if (Array.isArray(opts.rotation)) {
        cam.rotationDeg = asVec3(opts.rotation, [0, 0, 0])
      }

      const explicitTarget =
        Array.isArray(opts["camera-target"]) || Array.isArray(opts.target)
          ? asVec3(opts["camera-target"] ?? opts.target, [0, 0.7, 0])
          : undefined

      if (
        cam.kind === "arcRotate" &&
        (opts["camera-radius"] !== undefined ||
          (opts["camera-alpha"] !== undefined && opts["camera-beta"] !== undefined))
      ) {
        const alphaDeg = asNumber(opts["camera-alpha"], 45)
        const betaDeg = asNumber(opts["camera-beta"], 55)
        const radius = asNumber(opts["camera-radius"], 18)
        cam.pose = arcRotateSphericalToPose(
          alphaDeg * (Math.PI / 180),
          betaDeg * (Math.PI / 180),
          radius,
          explicitTarget ?? [0, 0.7, 0],
        )
      } else if (cam.kind === "arcRotate" && rawPv && rawPv.length >= 6) {
        cam.pose = arcRotateSphericalToPose(
          rawPv[0] ?? 0.78,
          rawPv[1] ?? 1.0,
          rawPv[2] ?? 18,
          [rawPv[3] ?? 0, rawPv[4] ?? 0.7, rawPv[5] ?? 0],
        )
      } else if (cam.kind === "arcRotate" && rawPv && rawPv.length === 4) {
        cam.pose = arcRotateSphericalToPose(
          rawPv[1] || 0.78,
          rawPv[2] || 0.95,
          rawPv[0] || 18,
          explicitTarget ?? [0, 0.7, 0],
        )
      } else {
        const pos = asVec3(opts.position ?? opts["perspective-vector"], [11, 8.5, 13])
        const target =
          explicitTarget ??
          (cam.rotationDeg
            ? targetFromPositionAndRotation(pos, cam.rotationDeg)
            : [0, 0.7, 0])
        cam.pose = { position: pos, target }
      }

      if (opts.fov !== undefined) {
        cam.fov = normalizeKitFovDeg(opts.fov, cam.fov ?? 45)
      }
      if (Array.isArray(opts["z-distance"]) && opts["z-distance"].length >= 2) {
        const near = Math.max(0.01, asNumber(opts["z-distance"][0], 0.5))
        const far = Math.max(near + 1, asNumber(opts["z-distance"][1], 5000))
        cam.near = near
        cam.far = far
        cam.zDistance = [near, far]
      }
      const orthoFlag = parseCameraModeOrtho(opts)
      if (orthoFlag !== undefined) cam.ortho = orthoFlag
      if (opts["ortho-width"] !== undefined) {
        cam.orthoWidth = Math.max(0.01, asNumber(opts["ortho-width"], 40))
      }
      if (Array.isArray(opts["screen-offset"]) && opts["screen-offset"].length >= 2) {
        cam.screenOffset = asVec2(opts["screen-offset"], [0, 0])
      }
      if (typeof opts["preheat-on-init"] === "boolean") {
        cam.preheatOnInit = opts["preheat-on-init"]
      }
      if (typeof opts["earth-perspective"] === "boolean") {
        cam.earthPerspective = opts["earth-perspective"]
      }

      const lim = { ...cam.limits }
      let hasLimits = false
      if (Array.isArray(opts["perspective-radius"]) && opts["perspective-radius"].length >= 2) {
        lim.minRadius = Math.max(0.05, asNumber(opts["perspective-radius"][0], 1))
        lim.maxRadius = Math.max(lim.minRadius, asNumber(opts["perspective-radius"][1], 5000))
        hasLimits = true
      }
      if (Array.isArray(opts["perspective-beta"]) && opts["perspective-beta"].length >= 2) {
        lim.minBetaDeg = clampFinite(asNumber(opts["perspective-beta"][0], 2), 0.5, 179.5)
        lim.maxBetaDeg = clampFinite(
          asNumber(opts["perspective-beta"][1], 89),
          lim.minBetaDeg,
          179.5,
        )
        hasLimits = true
      }
      if (Array.isArray(opts["perspective-alpha"]) && opts["perspective-alpha"].length >= 2) {
        lim.minAlphaDeg = asNumber(opts["perspective-alpha"][0], -360)
        lim.maxAlphaDeg = Math.max(lim.minAlphaDeg, asNumber(opts["perspective-alpha"][1], 360))
        hasLimits = true
      }
      if (hasLimits) cam.limits = lim

      const autoRotateEnabled =
        opts["perspective-alpha-rotation"] !== undefined
          ? Boolean(opts["perspective-alpha-rotation"])
          : opts.autoRotate !== undefined
            ? Boolean(opts.autoRotate)
            : undefined
      if (autoRotateEnabled !== undefined || opts["perspective-alpha-rotation-speed"] !== undefined) {
        cam.autoRotate = {
          enabled: autoRotateEnabled ?? cam.autoRotate?.enabled ?? false,
          speed: asNumber(
            opts["perspective-alpha-rotation-speed"],
            cam.autoRotate?.speed ?? 0.2,
          ),
        }
      }

      if (
        opts["operation-setting"] !== undefined ||
        opts["wheel-delta-percentage"] !== undefined ||
        opts.inertia !== undefined ||
        opts["base-panning-sensibility"] !== undefined ||
        opts["panning-inertia"] !== undefined ||
        opts["angular-sensibility"] !== undefined
      ) {
        const angArr = Array.isArray(opts["angular-sensibility"])
          ? opts["angular-sensibility"]
          : undefined
        cam.inertia = {
          customControls:
            asString(opts["operation-setting"])?.toLowerCase() === "custom" ||
            Boolean(cam.inertia?.customControls),
          wheelSensitivity:
            opts["wheel-delta-percentage"] !== undefined
              ? clampFinite(asNumber(opts["wheel-delta-percentage"], 0.02) * 50, 0.05, 20)
              : (cam.inertia?.wheelSensitivity ?? 1),
          zoomInertia:
            opts.inertia !== undefined
              ? clampFinite(asNumber(opts.inertia, 0.9), 0, 0.99)
              : (cam.inertia?.zoomInertia ?? 0.9),
          panSensitivity:
            opts["base-panning-sensibility"] !== undefined
              ? clampFinite(asNumber(opts["base-panning-sensibility"], 1), 0.05, 20)
              : (cam.inertia?.panSensitivity ?? 1),
          panInertia:
            opts["panning-inertia"] !== undefined
              ? clampFinite(asNumber(opts["panning-inertia"], 0.9), 0, 0.99)
              : (cam.inertia?.panInertia ?? 0.9),
          rotationDampingX: angArr
            ? normalizeAngularDamping(angArr[0], 0.9)
            : (cam.inertia?.rotationDampingX ?? 0.9),
          rotationDampingY: angArr
            ? normalizeAngularDamping(angArr[1] ?? angArr[0], 0.9)
            : (cam.inertia?.rotationDampingY ?? 0.9),
        }
      }

      const rawPresets = opts["preset-perspectives"]
      const parsedPresets: NonNullable<TwinCameraDef["presets"]> = []
      const parsePresetVector = (
        vecRaw: unknown,
      ): {
        position: TwinVector3
        target: TwinVector3
        fov?: number
        rotationDeg?: TwinVector3
      } | null => {
        if (!Array.isArray(vecRaw) || vecRaw.length < 3) return null
        const nums = vecRaw.map((v) => asNumber(v, 0))
        if (nums.length >= 7) {
          const pos: TwinVector3 = [nums[0]!, nums[1]!, nums[2]!]
          const rot: TwinVector3 = [nums[3]!, nums[4]!, nums[5]!]
          return {
            position: pos,
            target: targetFromPositionAndRotation(pos, rot),
            rotationDeg: rot,
            fov: normalizeKitFovDeg(nums[6], cam.fov ?? 45),
          }
        }
        if (nums.length >= 6) {
          const posed = arcRotateSphericalToPose(nums[0]!, nums[1]!, nums[2]!, [
            nums[3]!,
            nums[4]!,
            nums[5]!,
          ])
          return { position: posed.position, target: posed.target }
        }
        if (nums.length === 4) {
          const posed = arcRotateSphericalToPose(
            nums[1] || 0.78,
            nums[2] || 0.95,
            nums[0] || 18,
            cam.pose?.target ?? [0, 0.7, 0],
          )
          return { position: posed.position, target: posed.target }
        }
        return null
      }

      if (Array.isArray(rawPresets)) {
        for (let i = 0; i < rawPresets.length; i += 1) {
          const item = asRecord(rawPresets[i])
          const pv = parsePresetVector(item["preset-perspective"] ?? item.vector ?? rawPresets[i])
          if (!pv) continue
          parsedPresets.push({
            id: asString(item.id) ?? `preset-${i + 1}`,
            name: asString(item["preset-perspective-name"] ?? item.name) ?? `视角 ${i + 1}`,
            position: pv.position,
            target: pv.target,
            durationSec: Math.max(0, asNumber(item.duration ?? item.durationSec, 1.2)),
            ...(pv.fov !== undefined ? { fov: pv.fov } : {}),
            ...(pv.rotationDeg ? { rotationDeg: pv.rotationDeg } : {}),
          })
        }
      } else if (rawPresets && typeof rawPresets === "object") {
        const rec = asRecord(rawPresets)
        const idxs = Array.isArray(rec.indexes)
          ? rec.indexes.filter((v): v is string => typeof v === "string")
          : Object.keys(rec).filter((k) => k !== "indexes")
        for (let i = 0; i < idxs.length; i += 1) {
          const key = idxs[i]!
          const item = asRecord(rec[key])
          const pv = parsePresetVector(item["preset-perspective"] ?? item.vector)
          if (!pv) continue
          parsedPresets.push({
            id: key,
            name: asString(item["preset-perspective-name"] ?? item.name) ?? `视角 ${i + 1}`,
            position: pv.position,
            target: pv.target,
            durationSec: Math.max(0, asNumber(item.duration ?? item.durationSec, 1.2)),
            ...(pv.fov !== undefined ? { fov: pv.fov } : {}),
            ...(pv.rotationDeg ? { rotationDeg: pv.rotationDeg } : {}),
          })
        }
      }
      if (parsedPresets.length > 0) {
        cam.presets = parsedPresets
      }

      const rawInitPreset = asString(opts["perspective-init"])
      if (rawInitPreset) {
        if (/^\d+$/.test(rawInitPreset) && parsedPresets[Number(rawInitPreset)]) {
          cam.initialPresetId = parsedPresets[Number(rawInitPreset)]!.id
        } else {
          const matched = parsedPresets.find(
            (p) => p.id === rawInitPreset || p.name === rawInitPreset,
          )
          cam.initialPresetId = matched?.id ?? rawInitPreset
        }
      }

      if (opts["fast3d-index"] !== undefined) {
        const idxNum = Number(opts["fast3d-index"])
        if (Number.isFinite(idxNum)) {
          cam.fast3dIndex = Math.trunc(idxNum)
        }
      }
      const rawFastSnaps = opts["fast3d-snapshots"]
      if (rawFastSnaps && typeof rawFastSnaps === "object") {
        const snapList: NonNullable<TwinCameraDef["fast3dSnapshots"]> = []
        const pushSnap = (entry: Record<string, unknown>, fallbackName: string) => {
          const imgsRaw = entry["snapshot-images"] ?? entry.images
          const imgs = Array.isArray(imgsRaw)
            ? imgsRaw.map((u) => normalizeAssetUrl(u)).filter((u): u is string => Boolean(u))
            : []
          const viewpoint = asString(entry["snapshot-viewpoint"] ?? entry.viewpoint)
          snapList.push({
            name: asString(entry["snapshot-name"] ?? entry.name) ?? fallbackName,
            images: imgs,
            ...(viewpoint ? { viewpoint } : {}),
          })
        }
        if (Array.isArray(rawFastSnaps)) {
          rawFastSnaps.forEach((entry, idx) => pushSnap(asRecord(entry), `snapshot-${idx + 1}`))
        } else {
          const rec = asRecord(rawFastSnaps)
          const idxs = Array.isArray(rec.indexes)
            ? rec.indexes.filter((v): v is string => typeof v === "string")
            : Object.keys(rec).filter((k) => k !== "indexes")
          idxs.forEach((k, idx) => pushSnap(asRecord(rec[k]), `snapshot-${idx + 1}`))
        }
        if (snapList.length > 0) cam.fast3dSnapshots = snapList
      }

      if (opts.speed !== undefined) cam.speed = asNumber(opts.speed, 5)
      else if (opts["patrol-speed"] !== undefined) cam.speed = asNumber(opts["patrol-speed"], 5)
      if (!cam.walkPath && Array.isArray(opts["walk-path"])) {
        cam.walkPath = asFlexibleVec3List(opts["walk-path"])
      }
      if (opts["angular-speed"] !== undefined) cam.angularSpeed = asNumber(opts["angular-speed"], 1)
      if (opts["panning-speed"] !== undefined) cam.panningSpeed = asNumber(opts["panning-speed"], 1)
      const rawWheelPrecision = opts.wheelPrecision ?? opts["wheel-precision"]
      if (rawWheelPrecision !== undefined) cam.wheelPrecision = asNumber(rawWheelPrecision, 3)
      if (typeof opts["wheel-fov"] === "boolean") cam.wheelFov = opts["wheel-fov"]
      if (typeof opts["limit-up-move"] === "boolean") cam.limitUpMove = opts["limit-up-move"]
      if (typeof opts["arrow-key-control"] === "boolean") cam.arrowKeyControl = opts["arrow-key-control"]
      if (typeof opts["spatial-detection"] === "boolean") cam.spatialDetection = opts["spatial-detection"]
      if (typeof opts["camera-distance-check"] === "boolean") cam.cameraDistanceCheck = opts["camera-distance-check"]
      if (asString(opts["check-camera"])) cam.checkCamera = asString(opts["check-camera"])
      if (asString(opts["follow-target"])) cam.followTargetId = asString(opts["follow-target"])
      if (opts["follow-distance"] !== undefined) cam.followDistance = asNumber(opts["follow-distance"], 10)
      if (Array.isArray(opts["follow-distance-limits"]) && opts["follow-distance-limits"].length >= 2) {
        cam.followDistanceLimits = asVec2(opts["follow-distance-limits"], [1, 100])
      }
      if (opts["follow-height-offset"] !== undefined) {
        cam.followHeightOffset = asNumber(opts["follow-height-offset"], 3)
      }
      if (
        Array.isArray(opts["follow-height-offset-limits"]) &&
        opts["follow-height-offset-limits"].length >= 2
      ) {
        cam.followHeightOffsetLimits = asVec2(opts["follow-height-offset-limits"], [0, 50])
      }
      if (opts["follow-rotation"] !== undefined) {
        cam.followRotationDeg = asNumber(opts["follow-rotation"], 0)
      }
      if (Array.isArray(opts["follow-rotation-limits"]) && opts["follow-rotation-limits"].length >= 2) {
        cam.followRotationLimits = asVec2(opts["follow-rotation-limits"], [-180, 180])
      }
      if (opts["view-size"] !== undefined) {
        cam.viewSize = clampFinite(asNumber(opts["view-size"], 0.8), 0.01, 1)
      }
      const rawPresetAvatar = opts["preset-avatar"] ?? opts.presetAvatar
      const presetAvatar =
        (typeof rawPresetAvatar === "string" ? optSafeWireUrl(rawPresetAvatar) : null) ??
        normalizeAssetUrl(rawPresetAvatar)
      if (presetAvatar) cam.presetAvatar = presetAvatar
      const light3dPrerender = normalizeAssetUrl(opts["light3d-prerender-url"])
      if (light3dPrerender) cam.light3dPrerenderUrl = light3dPrerender

      const rawWalkPath = opts["walk-path"] ?? opts.walkPath ?? opts.waypoints
      if (Array.isArray(rawWalkPath)) {
        const pts: TwinVector3[] = []
        for (const pt of rawWalkPath) {
          if (Array.isArray(pt) && pt.length >= 3) {
            pts.push(asVec3(pt, [0, 0, 0]))
          }
        }
        if (pts.length > 0) cam.walkPath = pts
      }

      if (
        opts.collision !== undefined ||
        opts.gravity !== undefined ||
        opts["pointer-lock"] !== undefined ||
        opts["enable-jumping"] !== undefined ||
        opts["collision-ellipsoid-size"] !== undefined
      ) {
        cam.collision = {
          enabled: asBool(opts.collision, false),
          size: asVec3(opts["collision-ellipsoid-size"], [0.8, 1.8, 0.8]),
          gravity: asBool(opts.gravity, true),
          jump: asBool(opts["enable-jumping"], true),
          lockPointer: asBool(opts["pointer-lock"], false),
        }
      }

      cameras.push(cam)
      for (const child of children) visitPiece(child, undefined)
      return
    }

    if (type === "material-group") {
      for (const child of children) visitPiece(child, undefined)
      return
    }

    if (type === "pbr-material" || type === "water-material") {
      if (type === "pbr-material") {
        pushMaterial({
          id: uid,
          name,
          kind: "pbr",
          pbr: buildPbrConfigFromOpts(opts),
        })
      } else {
        const hasWaterPbr =
          opts["albedo-texture"] !== undefined ||
          opts["bump-texture"] !== undefined ||
          opts["ssr-enabled"] !== undefined ||
          opts.roughness !== undefined ||
          opts.metallic !== undefined
        pushMaterial({
          id: uid,
          name,
          kind: "water",
          water: buildWaterConfigFromOpts(opts),
          ...(hasWaterPbr ? { pbr: buildPbrConfigFromOpts(opts) } : {}),
        })
      }
      return
    }

    if (type === "material-ref") {
      // Material reference metadata is preserved in parent node props or matched materialId.
      return
    }

    const kind: TwinNodeKind = PIECE_TYPE_TO_NODE_KIND[type] ?? "transformGroup"
    const props: Record<string, unknown> = {
      ...(normalizeKitPieceAssetUrls(opts) as Record<string, unknown>),
      kitPieceType: type,
    }
    const gltfUrl = normalizeAssetUrl(
      opts.model ?? opts["model-url"] ?? opts["mark-gltf-template"] ?? opts.url ?? opts.path ?? opts.src,
    )
    if (gltfUrl && (kind === "gltfModel" || type === "gltf" || type === "model-piece-v2")) {
      props.gltfUrl = gltfUrl
      props.modelUrl = gltfUrl
      if (opts["show-children"] !== undefined) {
        props.showSubElements = Boolean(opts["show-children"])
      }
      if (!Array.isArray(props.animationClips)) {
        props.animationClips = []
      }
    }
    const cloudDensityMapUrl = normalizeAssetUrl(
      opts["density-map"] ?? opts.densityMapUrl ?? opts.density_map_url,
    )
    if (cloudDensityMapUrl && kind === "volumetricCloud") {
      props.densityMapUrl = cloudDensityMapUrl
    }

    if (kind === "primitive") {
      if (type === "ground") {
        props.shape = "plane"
        const [groundW, groundD] = asVec2(opts["ground-size"], [1000, 1000])
        props.width = groundW
        props.depth = groundD
        props.clippingEnabled = Boolean(opts.clip)
        const rawTargets = Array.isArray(opts["affect-targets"])
          ? opts["affect-targets"][0]
          : opts["affect-targets"]
        const clippingTargetId = extractElementUid(rawTargets)
        if (clippingTargetId) props.clippingTargetId = clippingTargetId
      } else {
        props.shape = type === "box" ? "box" : (asString(opts.shape) ?? "box")
        if (Array.isArray(opts["box-size"]) && opts["box-size"].length >= 3) {
          const [bw, bh, bd] = asVec3(opts["box-size"], [1, 1, 1])
          props.width = bw
          props.height = bh
          props.depth = bd
        }
      }
      if (opts.alphaIndex !== undefined) {
        props.alphaIndex = Math.trunc(asNumber(opts.alphaIndex, 0))
      }
      props.isRoom = Boolean(opts.room)
      props.heatDistortion = Boolean(opts["heat-distortion"])
      props.skipShallowWater = Boolean(opts["exclude-from-shallow-water"])
      props.useVertexColors = Boolean(opts["use-vertex-color"])
      props.receiveDecals = Boolean(opts["receive-decal"])
      props.reflectionThickness = asNumber(opts["SSR-depth"], 10)
    }

    if (type === "animation") {
      props.clipName = name
      props.playAnimation = asBool(opts["play-animation"], true)
      props.animationLoop = asBool(opts["animation-loop"], true)
      props.animationSpeed = asNumber(opts["animation-speed"], 1)
      if (parentId) {
        const visited = new Set<string>([uid])
        let cursorId: string | undefined = parentId
        let targetGltf: TwinSceneNode | undefined
        while (cursorId && !visited.has(cursorId)) {
          visited.add(cursorId)
          const candidate = nodes.find((n) => n.id === cursorId)
          if (!candidate) break
          if (candidate.kind === "gltfModel") {
            targetGltf = candidate
            break
          }
          cursorId = candidate.parentId
        }
        props.targetNodeId = targetGltf ? targetGltf.id : parentId
        if (targetGltf) {
          const parentProps = targetGltf.props ?? (targetGltf.props = {})
          const clips = Array.isArray(parentProps.animationClips)
            ? (parentProps.animationClips as string[])
            : []
          if (!clips.includes(name)) clips.push(name)
          parentProps.animationClips = clips
          if (props.playAnimation !== false && !parentProps.activeClip) {
            parentProps.activeClip = name
          }
        }
      }
    }

    if (type === "tree-manager") {
      const soulResult = opts["template-soul"]
        ? collectTemplateSoul(opts["template-soul"])
        : {}
      let treeModelUrl = soulResult.modelUrl
      if (!treeModelUrl) {
        const brushPath = asRecord(opts["brush-path"])
        const dirFiles = asRecord(brushPath.__kitDirectoryFiles)
        for (const [fileKey, fileVal] of Object.entries(dirFiles)) {
          const normalized = normalizeAssetUrl(fileVal)
          if (
            normalized &&
            (/\.(glb|gltf|obj3)(\?.*)?$/i.test(normalized) ||
              /\.(glb|gltf|obj3)(\?.*)?$/i.test(fileKey))
          ) {
            treeModelUrl = normalized
            break
          }
        }
      }
      if (treeModelUrl) {
        props.modelUrl = treeModelUrl
        props.gltfUrl = treeModelUrl
      }
      const matricesJsonUrl = extractThinInstanceMatricesUrl(opts["thinInstance-matrices-json"])
      if (matricesJsonUrl) {
        props.matricesJsonUrl = matricesJsonUrl
      }
      props.brushRadius = asNumber(opts["brush-radius"], 5)
      props.density = asNumber(opts["paint-density"], 1)
      const baseSize = asNumber(opts["paint-base-size"], 1)
      const sizeBias = asNumber(opts["paint-size-bias"], 0.2)
      props.sizeMin = Math.max(0.01, baseSize - sizeBias)
      props.sizeMax = Math.max(0.01, baseSize + sizeBias)
      const rotBase = asNumber(opts["paint-rotation"], 0)
      props.rotMinDeg = opts["enable-random-paint-rotation"] ? 0 : rotBase
      props.rotMaxDeg = opts["enable-random-paint-rotation"] ? 360 : rotBase
      props.lodDistance = asNumber(opts["lod-radius"], 200)
      if (opts["tree-sway-frequency"] !== undefined) {
        props.swayFrequency = asNumber(opts["tree-sway-frequency"], 1)
      }
      if (opts["tree-wind-speed"] !== undefined) {
        props.windSpeed = asNumber(opts["tree-wind-speed"], 1)
      }
      if (opts["tree-wind-direction"] !== undefined) {
        props.windDirection = opts["tree-wind-direction"]
      }
    }

    if (type === "thin-instance") {
      const sourceModelUrl = normalizeAssetUrl(
        opts["source-model-url"] ?? opts.sourceModelUrl ?? opts.modelUrl ?? opts.model,
      )
      if (sourceModelUrl) {
        props.sourceModelUrl = sourceModelUrl
        props.modelUrl = sourceModelUrl
      }
      const matricesJsonUrl = extractThinInstanceMatricesUrl(
        opts["thinInstance-matrices-json"] ?? opts.matricesJsonUrl,
      )
      if (matricesJsonUrl) {
        props.matricesJsonUrl = matricesJsonUrl
      }
      props.lodDistance = asNumber(opts["lod-distance"] ?? opts.lodDistance, 500)
      if (Array.isArray(opts.instances)) {
        props.instances = opts.instances
      }
    }

    if (type === "water") {
      const rawWave = asString(opts.waveKind ?? opts["wave-kind"] ?? opts.waveType)?.toLowerCase()
      props.waveKind = rawWave === "fft" ? "fft" : "gerstner"
      if (Array.isArray(opts["water-size"]) && opts["water-size"].length >= 2) {
        const [wx, wz] = asVec2(opts["water-size"], [50, 50])
        props.sizeX = wx
        props.sizeZ = wz
      } else {
        props.sizeX = asNumber(opts.sizeX ?? (Array.isArray(opts.size) ? opts.size[0] : undefined), 50)
        props.sizeZ = asNumber(opts.sizeZ ?? (Array.isArray(opts.size) ? opts.size[1] : undefined), 50)
      }
      if (opts["foam-width"] !== undefined || opts.foamWidth !== undefined) {
        props.foamWidth = asNumber(opts.foamWidth ?? opts["foam-width"], 0.6)
      }
      if (opts["flow-dir"] !== undefined || opts.flowDir !== undefined) {
        props.flowDir = asVec2(opts.flowDir ?? opts["flow-dir"], [1, 0])
      }
    }

    if (type === "shallow-water" || type === "shallowWater") {
      props.simWidth = asNumber(opts.simWidth ?? opts["sim-width"] ?? opts.width, 64)
      props.simLength = asNumber(opts.simLength ?? opts["sim-length"] ?? opts.length, 64)
      props.precision = asNumber(opts.precision, 1)
      props.updateSpeed = asNumber(opts.updateSpeed ?? opts["update-speed"] ?? opts.speed, 5)
      props.running = asBool(opts.running, true)
      props.refractionColor = asString(opts.refractionColor ?? opts["refraction-color"]) ?? "#1e88e5"
      props.scatterColor = asString(opts.scatterColor ?? opts["scatter-color"]) ?? "#4fc3f7"
      props.maxTransparentDepth = asNumber(
        opts.maxTransparentDepth ?? opts["max-transparent-depth"],
        12,
      )
      props.foamEnabled = asBool(opts.foamEnabled ?? opts["foam-enabled"], true)
      if (Array.isArray(opts.outflowPoints ?? opts["outflow-points"])) {
        props.outflowPoints = opts.outflowPoints ?? opts["outflow-points"]
      }
    }

    if (type === "gis-terrain" || type === "gisTerrain") {
      const terrainUrl = normalizeAssetUrl(opts.url ?? opts["terrain-url"])
      if (terrainUrl) props.url = terrainUrl
      if (Array.isArray(opts.flattenZones ?? opts["flatten-zones"])) {
        props.flattenZones = opts.flattenZones ?? opts["flatten-zones"]
      }
    }

    if (type === "tiles3d" || type === "3d-tiles") {
      const tilesUrl = normalizeAssetUrl(opts.url ?? opts["tileset-url"])
      if (tilesUrl) props.url = tilesUrl
      props.independentLighting = asBool(opts.independentLighting ?? opts["independent-lighting"], false)
      props.skipLevels = asBool(opts.skipLevels ?? opts["skip-levels"], true)
      if (Array.isArray(opts.monomers)) {
        props.monomers = opts.monomers
      }
    }

    const foldedChildTypes = new Set<string>()
    if (type === "marker-manager" || type === "marker-manager-v2") {
      foldedChildTypes.add("marker")
      foldedChildTypes.add("data-marker-v2")
      props.markerKey = asString(opts["mark-key"]) ?? uid
      props.simultaneousSelect = asBool(opts["coexist-active"], false)
      props.clickToDeselect = asBool(opts["cancel-click-enable"], true)
      props.hideUnselectedOnSelect = asBool(opts["hide-others-when-select"], false)
      props.positionTween = asBool(opts["position-tween"], true)
      props.autoSelect = opts["marker-panel-highlight-carousel"]
        ? "carousel"
        : opts["display-distance-range"] !== undefined || opts["mark-lod-check"]
          ? "distance"
          : "none"
      props.carouselIntervalSec = asNumber(opts["mark-panel-carousel-time"], 5)
      props.disableLighting = asBool(opts["mark-material-disableLighting"], false)
      props.selfLit = asBool(opts["mark-material-unlit"], false)
      const distRange = opts["display-distance-range"]
      props.lodDistance = Array.isArray(distRange)
        ? asNumber(distRange[1], 5000)
        : asNumber(distRange, 5000)

      const cluster = asRecord(opts["mark-style-cluster"])
      const clusterKeys = Array.isArray(cluster.indexes)
        ? cluster.indexes.filter((k): k is string => typeof k === "string")
        : []
      const stateIds = clusterKeys.length > 0 ? clusterKeys : ["idx-default"]
      const states: Array<Record<string, unknown>> = []
      for (const sid of stateIds) {
        const st = asRecord(cluster[sid])
        const bodyGltf = normalizeAssetUrl(
          st["mark-gltf-template"] ?? opts["mark-gltf-template"],
        )
        const bodyTex = normalizeAssetUrl(st["mark-texture"] ?? opts["mark-texture"])
        const bodyUrl = bodyGltf ?? bodyTex
        if (Object.keys(st).length === 0 && !bodyUrl) continue
        states.push({
          stateId: sid === "idx-default" ? "default" : sid,
          label: asString(st["mark-text"] ?? opts.markText) ?? sid,
          bodyKind: bodyGltf ? 1 : 0,
          ...(bodyUrl ? { bodyUrl } : {}),
          textColor: asString(st["mark-text-color"] ?? opts["mark-text-color"]) ?? "#ffffff",
          textSize: asNumber(
            st["mark-text-font-size"] ??
              st["mark-text-font-size-v1"] ??
              opts["mark-text-font-size"] ??
              opts["mark-text-font-size-v1"],
            14,
          ),
        })
      }
      props.states = states

      const items: Array<Record<string, unknown>> = []
      for (let i = 0; i < children.length; i += 1) {
        const c = children[i]!
        const cType = asString(c.type)
        if (cType !== "marker" && cType !== "data-marker-v2") continue
        const cOpts = asRecord(c.options)
        const cUid = asString(c.uid) ?? `${uid}-item-${i + 1}`
        const cName = asString(c.name) ?? cUid
        const coord = Array.isArray(cOpts["coordinate-data"])
          ? (cOpts["coordinate-data"] as unknown[])
          : undefined
        const useGeo = Boolean(coord && coord.length >= 2)
        const lonLatAlt: TwinVector3 = useGeo
          ? [asNumber(coord![0], 0), asNumber(coord![1], 0), asNumber(coord![2], 0)]
          : [0, 0, 0]
        const itemPopupUid = extractElementUid(cOpts["panel-uid"] ?? cOpts["mark-panel-uid"])
        items.push({
          key: asString(cOpts.key) ?? cUid,
          name: asString(cOpts["mark-text"]) ?? cName,
          position: asVec3(cOpts.position, [0, 0, 0]),
          lonLatAlt,
          useGeo,
          stateId: asString(cOpts["style-state"] ?? cOpts["mark-style"]) ?? "default",
          ...(itemPopupUid ? { popupPanelUid: itemPopupUid } : {}),
        })
      }
      props.items = items
    }

    if (type === "flyline-manager") {
      foldedChildTypes.add("flyline")
      props.straight = asBool(opts["straight-flyline"], false)
      props.thickness = asNumber(opts["flyline-size"], 0.1)
      props.yOffset = asNumber(opts["flyline-y"], 0)
      const baseTex = normalizeAssetUrl(opts["albedo-texture"])
      const emissiveTex = normalizeAssetUrl(opts["emissive-texture"])
      if (baseTex) props.baseTextureUrl = baseTex
      if (emissiveTex) props.emissiveTextureUrl = emissiveTex
      props.uvSpeed = asNumber(opts["animation-speed"], 1)
      if (opts.tessellation !== undefined || opts["curve-segments"] !== undefined) {
        props.tessellation = Math.max(
          2,
          Math.trunc(asNumber(opts.tessellation ?? opts["curve-segments"], 24)),
        )
      }
      const pairs: Array<Record<string, unknown>> = []
      for (let i = 0; i < children.length; i += 1) {
        const c = children[i]!
        if (asString(c.type) !== "flyline") continue
        const cOpts = asRecord(c.options)
        const cUid = asString(c.uid) ?? `${uid}-pair-${i + 1}`
        const rawStartGeo = cOpts["start-coordinate-data"] ?? cOpts.startGeo
        const rawEndGeo = cOpts["end-coordinate-data"] ?? cOpts.endGeo
        const hasGeo =
          asBool(cOpts.useGeo, false) ||
          rawStartGeo !== undefined ||
          rawEndGeo !== undefined
        pairs.push({
          id: asString(cOpts.key) ?? cUid,
          start: asFlexibleVec3(cOpts["start-position"] ?? cOpts.start, [0, 0, 0]),
          end: asFlexibleVec3(cOpts["end-position"] ?? cOpts.end, [0, 0, 0]),
          startGeo: hasGeo ? asFlexibleVec3(rawStartGeo, [0, 0, 0]) : [0, 0, 0],
          endGeo: hasGeo ? asFlexibleVec3(rawEndGeo, [0, 0, 0]) : [0, 0, 0],
          useGeo: hasGeo,
          speed: asNumber(cOpts["animation-speed"] ?? opts["animation-speed"], 1),
          curvature: asNumber(
            cOpts.curvature ?? opts.curvature ?? cOpts["flyine-curvature"] ?? cOpts["flyline-curvature"],
            0.35,
          ),
        })
      }
      props.pairs = pairs
    }

    if (type === "fence") {
      const merged = inheritedFenceOpts ? { ...inheritedFenceOpts, ...opts } : opts
      const rawPoints = Array.isArray(merged.points)
        ? merged.points
        : Array.isArray(merged["fence-points"])
          ? merged["fence-points"]
          : Array.isArray(merged["coordinate-data"])
            ? merged["coordinate-data"]
            : []
      const parsedPoints = asFlexibleVec3List(rawPoints)
      const isClosed = asBool(merged.close ?? merged["fence-close"] ?? merged.closed, false)
      if (isClosed && parsedPoints.length >= 3) {
        const first = parsedPoints[0]!
        const last = parsedPoints[parsedPoints.length - 1]!
        if (first[0] !== last[0] || first[1] !== last[1] || first[2] !== last[2]) {
          parsedPoints.push([...first])
        }
      }
      props.points = parsedPoints
      props.straight = asBool(merged["straight-fence"], false)
      props.height = asNumber(merged["fence-height"], 4)
      props.yOffset = asNumber(merged["fence-y"] ?? merged["fence-offset"], 0)
      const baseTex = normalizeAssetUrl(merged["albedo-texture"])
      const emissiveTex = normalizeAssetUrl(merged["emissive-texture"])
      if (baseTex) props.baseTextureUrl = baseTex
      if (emissiveTex) props.emissiveTextureUrl = emissiveTex
      props.uvSpeed = asNumber(merged["animation-emissiveTexture-speed"], 1)
      props.hasPipe = asBool(merged.fenceTube, false)
      props.pipeRadius = asNumber(merged["tube-size"], 0.15)
    }

    if (type === "heatmap") {
      props.mode = asString(opts["render-mode"]) === "bar" ? "bar3d" : "heatmap"
      props.radius = asNumber(opts["heatmap-circle-size"], 10)
      props.intensity = asNumber(opts["heatmap-level"], 1)
      props.precision = asNumber(opts["heatmap-divisions"], 1)
      props.gradientColors = extractGradientColorList(opts["heatmap-circle-color"])
      props.maxThreshold = asNumber(opts["max-value-multiplier"], 100)
      props.maxHeight = asNumber(opts["heatmap-max-height"] ?? opts["heatmap-bar-max-height"], 10)
      props.wireframe = asBool(opts["heatmap-wireframe"], false)
      props.alphaIndex = Math.trunc(asNumber(opts.alphaIndex, 0))
      const hmAlphaMode = mapAlphaMode(opts["opacity-texture-alpha-mode"])
      if (hmAlphaMode) props.alphaMode = hmAlphaMode
      if (Array.isArray(opts.points)) {
        props.points = opts.points
      }
    }

    if (type === "particle-system") {
      props.useGpu = asBool(opts["use-gpu"], true)
      props.capacity = Math.max(1, Math.trunc(asNumber(opts.capacity, 1000)))
      const particleTex = normalizeAssetUrl(opts["particle-texture"])
      if (particleTex) props.textureUrl = particleTex
      props.updateSpeed = asNumber(opts["update-speed"], 0.01)
      props.gravity = asVec3(opts.gravity, [0, -9.8, 0])
      const blendMode = mapAlphaMode(opts["blend-mode"])
      if (blendMode) props.blendMode = blendMode
      const rawEmitter = asString(opts["emitter-type"])?.toLowerCase()
      props.emitterShape =
        rawEmitter === "hemispheric" || rawEmitter === "hemisphere"
          ? "hemisphere"
          : rawEmitter === "box" ||
              rawEmitter === "cone" ||
              rawEmitter === "cylinder" ||
              rawEmitter === "sphere" ||
              rawEmitter === "point"
            ? rawEmitter
            : "point"
      props.emitRate = Math.max(0, Math.trunc(asNumber(opts["emit-rate"], 50)))
      props.minPower = asNumber(opts["min-emit-power"], 1)
      props.maxPower = asNumber(opts["max-emit-power"], 3)
      props.minSize = asNumber(opts["min-size"], 0.1)
      props.maxSize = asNumber(opts["max-size"], 0.5)
      props.minLife = asNumber(opts["min-life-time"], 0.5)
      props.maxLife = asNumber(opts["max-life-time"], 2)
      props.colorStart = asString(opts.color1) ?? "#ffab40"
      props.colorEnd = asString(opts.color2) ?? "#ff3d00"
      props.fluidRender = asBool(opts["enable-fluid-renderer"], false)
    }

    if (type === "volumetric-spot-light") {
      props.enabled = asBool(opts.enable, true)
      props.nightOnly = asBool(opts["show-at-night"], false)
      props.intensity = asNumber(opts.intensity, 10)
      props.volumetricGodRay = asNumber(opts.tyndallIntensity, 0) > 0
      props.color = asString(opts.diffuseColor) ?? "#ffffff"
      props.rangeM = asNumber(opts.range, 50)
      props.lightRadius = asNumber(opts["origin-radius"], 0.5)
      props.coneRadius = asNumber(opts["target-radius"], 10)
      const rot = asVec3(opts.rotation, [0, 0, 0])
      props.direction = opts.direction !== undefined
        ? asVec3(opts.direction, [0, -1, 0])
        : spotDirectionFromRotation(rot)
    }

    if (type === "point-light" || type === "pointLight") {
      props.enabled = asBool(opts.enable ?? opts.enabled, true)
      props.nightOnly = asBool(opts["show-at-night"] ?? opts.nightOnly, false)
      props.intensity = asNumber(opts.intensity, 10)
      props.volumetricGodRay =
        asBool(opts.volumetricGodRay ?? opts["volumetric-god-ray"], false) ||
        asNumber(opts.tyndallIntensity ?? opts["tyndall-intensity"], 0) > 0
      props.shadowStrength = asNumber(opts["shadow-strength"] ?? opts.shadowStrength, 1)
      props.color = asString(opts.diffuseColor ?? opts.color) ?? "#ffffff"
      props.rangeM = asNumber(opts.range ?? opts.rangeM, 30)
    }

    if (type === "map" || type === "bottomImaLayer" || type === "gis-imagery" || type === "gisImagery") {
      const urlTemplate = normalizeAssetUrl(
        opts.urlTemplate ??
          opts["url-template"] ??
          opts["base-image-url"] ??
          opts.url ??
          opts["layer-url"],
      )
      const presetId = asString(opts.presetId ?? opts.preset ?? opts["map-type"] ?? opts.typeName)
      const rawProv = asString(opts.provider)?.toLowerCase()
      props.provider =
        rawProv === "wmts" || rawProv === "arcgis" || rawProv === "supermap" || rawProv === "cesiumion" || rawProv === "preset" || rawProv === "urltemplate"
          ? rawProv === "cesiumion"
            ? "cesiumIon"
            : rawProv === "urltemplate"
              ? "urlTemplate"
              : rawProv
          : urlTemplate
            ? "urlTemplate"
            : "preset"
      if (presetId) props.presetId = presetId
      if (urlTemplate) props.urlTemplate = urlTemplate
      const proj = asString(opts.projection)?.toLowerCase()
      props.projection =
        proj === "platecarree" || proj === "wgs84"
          ? "plateCarree"
          : proj === "customlocal"
            ? "customLocal"
            : "webMercator"
      props.opacity = clampFinite(asNumber(opts.opacity, 1), 0, 1)
      if (opts.maxLod !== undefined || opts.maxZoom !== undefined) {
        props.maxLod = Math.max(0, Math.trunc(asNumber(opts.maxLod ?? opts.maxZoom, 18)))
      }
      props.brightness = asNumber(opts.brightness, 1)
      props.contrast = asNumber(opts.contrast, 1)
      props.hue = asNumber(opts.hue, 0)
      props.saturation = asNumber(opts.saturation, 1)
      props.gamma = asNumber(opts.gamma, 1)
    }

    if (type === "pipeline") {
      props.points = asFlexibleVec3List(opts.points ?? opts["pipeline-points"])
      props.radius = asNumber(opts.radius ?? opts["pipe-radius"] ?? opts.size, 1.5)
      props.offset = asFlexibleVec3(opts.offset, [0, 0, 0])
      props.lodDistance = asNumber(opts.lodDistance ?? opts["lod-distance"], 10000)
      props.connectSegments = asBool(opts.connectSegments ?? opts["connect-segments"], true)
      const baseTex = normalizeAssetUrl(opts.baseTextureUrl ?? opts["albedo-texture"])
      const alphaTex = normalizeAssetUrl(opts.alphaTextureUrl ?? opts["alpha-texture"])
      const emTex = normalizeAssetUrl(opts.emissiveTextureUrl ?? opts["emissive-texture"])
      const rmTex = normalizeAssetUrl(opts.roughMetalTextureUrl ?? opts["rough-metal-texture"])
      if (baseTex) props.baseTextureUrl = baseTex
      if (alphaTex) props.alphaTextureUrl = alphaTex
      if (emTex) props.emissiveTextureUrl = emTex
      if (rmTex) props.roughMetalTextureUrl = rmTex
      props.uvSpeed = asNumber(opts.uvSpeed ?? opts["animation-speed"], 1)
    }

    if (type === "streamer") {
      props.points = asFlexibleVec3List(opts.points ?? opts["streamer-points"])
      props.width = asNumber(opts.width ?? opts["streamer-width"], 2)
      props.offset = asFlexibleVec3(opts.offset, [0, 0, 0])
      props.smoothness = asNumber(opts.smoothness, 1)
      props.speed = asNumber(opts.speed ?? opts["animation-speed"], 100)
      props.direction = asString(opts.direction) === "reverse" ? "reverse" : "forward"
      const tex = normalizeAssetUrl(opts.textureUrl ?? opts["albedo-texture"] ?? opts.texture)
      if (tex) props.textureUrl = tex
      props.gradientColors = extractGradientColorList(opts.gradientColors ?? opts["gradient-colors"])
      props.emissiveIntensity = asNumber(opts.emissiveIntensity ?? opts["emissive-intensity"], 1)
    }

    if (type === "polygon") {
      props.points = asFlexibleVec3List(opts.points ?? opts["polygon-points"])
      props.curved = asBool(opts.curved, false)
      props.thickness = asNumber(opts.thickness, 0.2)
      props.color = asString(opts.color ?? opts.diffuseColor) ?? "#38bdf8"
      const tex = normalizeAssetUrl(opts.textureUrl ?? opts["albedo-texture"])
      if (tex) props.textureUrl = tex
    }

    if (type === "video-fusion" || type === "videoFusion") {
      props.kind = asString(opts.kind ?? opts["fusion-kind"]) === "plane" ? "plane" : "projection"
      props.targetNodeIds = asTargetIdsList(opts.targetNodeIds ?? opts["affect-targets"])
      props.fov = normalizeKitFovDeg(opts.fov, 45)
      props.size = asVec2(opts.size ?? opts["video-size"], [16, 9])
      props.near = asNumber(opts.near, 0.5)
      props.far = asNumber(opts.far, 200)
      props.depthBias = asNumber(opts.depthBias ?? opts["depth-bias"], 0.001)
      const videoUrl = normalizeAssetUrl(opts.videoUrl ?? opts["video-url"] ?? opts.video ?? opts.url)
      if (videoUrl) props.videoUrl = videoUrl
      props.alpha = clampFinite(asNumber(opts.alpha ?? opts.opacity, 1), 0, 1)
      const alphaMapUrl = normalizeAssetUrl(opts.alphaMapUrl ?? opts["alpha-map"] ?? opts["alpha-texture"])
      if (alphaMapUrl) props.alphaMapUrl = alphaMapUrl
      if (opts.cameraPose && typeof opts.cameraPose === "object") {
        const cp = asRecord(opts.cameraPose)
        props.cameraPose = {
          position: asFlexibleVec3(cp.position, [11, 8.5, 13]),
          target: asFlexibleVec3(cp.target, [0, 0, 0]),
        }
      }
    }

    if (type === "military-plot" || type === "militaryPlot") {
      props.symbolKind = asString(opts.symbolKind ?? opts["symbol-kind"] ?? opts["plot-type"]) ?? "arrow"
      props.points = asFlexibleVec3List(opts.points ?? opts["plot-points"])
      props.color = asString(opts.color) ?? "#38bdf8"
      props.fillColor = asString(opts.fillColor ?? opts["fill-color"]) ?? "#38bdf844"
      props.strokeWidth = asNumber(opts.strokeWidth ?? opts["stroke-width"], 2)
      props.animated = asBool(opts.animated, false)
    }

    if (type === "path-animation" || type === "pathAnimation") {
      props.targetNodeId =
        extractElementUid(
          opts.targetNodeId ??
            opts.target ??
            opts["target-id"] ??
            opts["target-uid"] ??
            opts["bind-object"],
        ) ??
        asString(opts.targetNodeId ?? opts["target-id"] ?? opts.target) ??
        ""
      props.waypoints = asFlexibleVec3List(opts.waypoints ?? opts.points ?? opts.path)
      props.trailKind = asString(opts.trailKind ?? opts["trail-kind"]) === "plane" ? "plane" : "pipe"
      props.trailSize = asNumber(opts.trailSize ?? opts["trail-size"], 0.5)
      const passedTex = normalizeAssetUrl(opts.passedTextureUrl ?? opts["passed-texture"])
      const unpassedTex = normalizeAssetUrl(opts.unpassedTextureUrl ?? opts["unpassed-texture"])
      if (passedTex) props.passedTextureUrl = passedTex
      if (unpassedTex) props.unpassedTextureUrl = unpassedTex
      props.playing = asBool(opts.playing ?? opts["play-animation"], true)
      props.loopAnim = asBool(opts.loopAnim ?? opts["animation-loop"] ?? opts.loop, true)
      props.speed = asNumber(opts.speed ?? opts["animation-speed"], 1)
      props.startFrame = asNumber(opts.startFrame ?? opts["start-frame"] ?? opts["animation-from"], 0)
      props.endFrame = asNumber(opts.endFrame ?? opts["end-frame"] ?? opts["animation-to"], 100)
    }

    if (type === "layer-animation" || type === "layerAnimation") {
      props.targetBuildingId =
        extractElementUid(
          opts.targetBuildingId ?? opts.target ?? opts["target-building"] ?? opts["building-uid"],
        ) ??
        asString(opts.targetBuildingId ?? opts.target ?? opts["target-building"]) ??
        ""
      props.expandSpeed = asNumber(opts.expandSpeed ?? opts["expand-speed"], 5)
      props.collapseSpeed = asNumber(opts.collapseSpeed ?? opts["collapse-speed"], 5)
      props.expandDistance = asNumber(opts.expandDistance ?? opts["expand-distance"], 2)
      props.selectMode =
        asString(opts.selectMode ?? opts["select-mode"]) === "drawerPull"
          ? "drawerPull"
          : "verticalLift"
      props.selectSpeed = asNumber(opts.selectSpeed ?? opts["select-speed"], 5)
      props.resetSpeed = asNumber(opts.resetSpeed ?? opts["reset-speed"], 5)
      const rawEasing = asString(opts.easing ?? opts["easing-kind"])?.toLowerCase()
      props.easing =
        rawEasing === "none"
          ? "none"
          : rawEasing === "expin"
            ? "expIn"
            : rawEasing === "expinout"
              ? "expInOut"
              : "expOut"
      props.selectDistance = asNumber(opts.selectDistance ?? opts["select-distance"], 5)
      props.initialExpand = asBool(opts.initialExpand ?? opts["initial-expand"], false)
    }

    if (type === "explode-animation" || type === "explodeAnimation") {
      props.targetGroupId =
        extractElementUid(opts.targetGroupId ?? opts.target ?? opts["target-group"] ?? opts["group-uid"]) ??
        asString(opts.targetGroupId ?? opts.target ?? opts["target-group"]) ??
        ""
      props.explodeSpeed = asNumber(opts.explodeSpeed ?? opts["explode-speed"], 5)
      props.gatherSpeed = asNumber(opts.gatherSpeed ?? opts["gather-speed"], 5)
      props.distanceFactor = asNumber(opts.distanceFactor ?? opts["distance-factor"], 1)
    }

    if (type === "carousel-animation" || type === "carouselAnimation") {
      props.targetNodeIds = asTargetIdsList(
        opts.targetNodeIds ?? opts.targets ?? opts["target-uids"] ?? opts.nodes,
      )
      props.intervalSec = asNumber(opts.intervalSec ?? opts["interval-sec"] ?? opts.interval, 3)
      props.durationSec = asNumber(opts.durationSec ?? opts["duration-sec"] ?? opts.duration, 1)
      props.loopAnim = asBool(opts.loopAnim ?? opts["animation-loop"] ?? opts.loop, true)
      props.playing = asBool(opts.playing ?? opts["play-animation"], true)
    }

    const matRefChild = children.find((c) => c.type === "material-ref")
    const materialId =
      asString(
        matRefChild?.options?.["target-uid"] ??
          matRefChild?.options?.targetUid ??
          matRefChild?.options?.material,
      ) ?? asString(opts.materialId)
    const nightOnlyRaw = opts["show-at-night"] ?? opts.nightOnly
    const castShadows =
      opts.castShadows !== undefined
        ? Boolean(opts.castShadows)
        : type === "ground" || kind === "volumetricCloud"
          ? false
          : undefined
    const receiveShadows =
      opts.receiveShadows !== undefined ? Boolean(opts.receiveShadows) : undefined
    let opacity: number | undefined
    if ((type === "mesh" || type === "box" || type === "ground") && opts.opacity !== undefined) {
      const rawOp = asNumber(opts.opacity, 100)
      opacity = clampFinite(rawOp > 1 ? rawOp / 100 : rawOp, 0, 1)
    }
    const isMarkerManager =
      type === "marker-manager" ||
      type === "marker-manager-v2" ||
      type === "fence-manager" ||
      type === "flyline-manager"
    const popup = extractPopup(opts, isMarkerManager)
    const independentOrigin = extractIndependentOrigin(opts)
    const distanceCheck = extractDistanceCheck(opts)
    const selectable =
      opts.pickable !== undefined
        ? Boolean(opts.pickable)
        : opts["is-pickable"] !== undefined
          ? Boolean(opts["is-pickable"])
          : undefined
    const highlightOnPick =
      opts["highlight-on-pick"] !== undefined ? Boolean(opts["highlight-on-pick"]) : undefined
    const highlightColor = asString(opts["highlight-color"])
    const collision = opts.collision !== undefined ? Boolean(opts.collision) : undefined
    const frustumCheck =
      opts["camera-frustum-check"] !== undefined
        ? Boolean(opts["camera-frustum-check"])
        : undefined
    if (opts["receive-ao-area"] !== undefined || opts.receiveAoRegion !== undefined) {
      props.receiveAoRegion = Boolean(opts.receiveAoRegion ?? opts["receive-ao-area"])
    }
    if (opts["receive-video-fusion"] !== undefined || opts.receiveVideoFusion !== undefined) {
      props.receiveVideoFusion = Boolean(opts.receiveVideoFusion ?? opts["receive-video-fusion"])
    }

    const activeChildren = children.filter((c) => {
      const ct = asString(c.type) ?? ""
      return ct !== "material-ref" && !foldedChildTypes.has(ct)
    })

    const node: TwinSceneNode = {
      id: uid,
      name,
      ...(parentId ? { parentId } : {}),
      kind,
      visible: opts.visible !== false && opts.enable !== false,
      ...(nightOnlyRaw !== undefined ? { nightOnly: Boolean(nightOnlyRaw) } : {}),
      ...(selectable !== undefined ? { selectable } : {}),
      ...(highlightOnPick !== undefined ? { highlightOnPick } : {}),
      ...(highlightColor ? { highlightColor } : {}),
      ...(castShadows !== undefined ? { castShadows } : {}),
      ...(receiveShadows !== undefined ? { receiveShadows } : {}),
      ...(opacity !== undefined ? { opacity } : {}),
      ...(collision !== undefined ? { collision } : {}),
      ...(popup ? { popup } : {}),
      ...(distanceCheck ? { distanceCheck } : {}),
      ...(frustumCheck !== undefined ? { frustumCheck } : {}),
      ...(independentOrigin ? { independentOrigin } : {}),
      position: asVec3(opts.position, [0, 0, 0]),
      rotationDeg: asVec3(opts.rotation, [0, 0, 0]),
      scale: asVec3(opts.scaling ?? opts.scale, [1, 1, 1]),
      ...(materialId ? { materialId } : {}),
      children: activeChildren.map((c, idx) => asString(c.uid) ?? `${uid}-child-${idx + 1}`),
      props,
    }
    nodes.push(node)

    if (Array.isArray(pieceRec.interactions)) {
      for (const item of pieceRec.interactions) {
        if (item && typeof item === "object") {
          interactions.push({
            ...(item as TwinInteractionRule),
            targetNodeId: (item as TwinInteractionRule).targetNodeId ?? uid,
          })
        }
      }
    }
    if (Array.isArray(pieceRec.extensions)) {
      for (const item of pieceRec.extensions) {
        if (item && typeof item === "object") {
          extensions.push({
            ...(item as TwinExtensionScript),
            targetNodeId: (item as TwinExtensionScript).targetNodeId ?? uid,
          })
        }
      }
    }
    if (Array.isArray(pieceRec.dataBindings)) {
      for (const item of pieceRec.dataBindings) {
        if (item && typeof item === "object") {
          dataBindings.push({
            ...(item as TwinDataBinding),
            targetNodeId: (item as TwinDataBinding).targetNodeId || uid,
          })
        }
      }
    } else {
      const sourceId = asString(opts.sourceId ?? opts.dataSourceId ?? opts["data-source-id"])
      const locType = asString(opts["mark-location-type"] ?? opts["location-type"])
      const markKey = asString(opts["mark-key"])
      const markName = asString(opts["mark-name"])
      const markLocData = asString(opts["mark-location-data"])
      const markRot = asString(opts["mark-location-rotation"])
      const markScale = asString(opts["mark-location-scaling"])
      const visMeshName = asString(opts["visible-mesh-name"])
      const visMeshVal = opts["visible-mesh-value"]
      const colMeshName = asString(opts["color-mesh-name"])
      const colMeshVal = opts["color-mesh-value"]
      const hasMarkerBinding =
        type === "marker-manager" || type === "marker-manager-v2"
          ? Boolean(sourceId || markLocData || markKey || markName)
          : Boolean(sourceId)
      const hasGltfMeshBinding = Boolean(visMeshName || colMeshName)
      if (hasMarkerBinding || hasGltfMeshBinding) {
        const fieldMap: Record<string, string> = {}
        if (markKey) {
          fieldMap["mark-key"] = markKey
          fieldMap.key = markKey
        }
        if (markName) {
          fieldMap["mark-name"] = markName
          fieldMap.name = markName
        }
        if (markLocData) {
          fieldMap["mark-location-data"] = markLocData
          fieldMap.coord = markLocData
        }
        if (markRot) fieldMap["mark-location-rotation"] = markRot
        if (markScale) fieldMap["mark-location-scaling"] = markScale
        if (visMeshName) fieldMap["visible-mesh-name"] = visMeshName
        if (visMeshVal !== undefined) fieldMap["visible-mesh-value"] = String(visMeshVal)
        if (colMeshName) fieldMap["color-mesh-name"] = colMeshName
        if (colMeshVal !== undefined) fieldMap["color-mesh-value"] = String(colMeshVal)
        const microScript = asString(opts.microScript ?? opts["micro-script"])
        dataBindings.push({
          id: `db-${uid}`,
          targetNodeId: uid,
          mode: locType === "geo" ? "lonLatAlt" : "space",
          ...(sourceId ? { sourceId } : {}),
          fieldMap,
          tweenMs:
            opts["position-tween"] === false
              ? 0
              : Math.max(0, Math.trunc(asNumber(opts.tweenMs ?? opts["tween-ms"], 300))),
          ...(microScript ? { microScript } : {}),
        })
      }
    }

    const nextFenceOpts = type === "fence-manager" ? opts : inheritedFenceOpts
    for (const child of activeChildren) {
      visitPiece(child, uid, nextFenceOpts)
    }
  }

  for (const piece of payload.pieces) {
    visitPiece(piece, undefined)
  }

  if (cameras.length > 0) {
    const matched =
      activeCameraRef &&
      cameras.find((c) => c.id === activeCameraRef || c.name === activeCameraRef)
    if (matched) {
      sceneSettings.mainCameraId = matched.id
    } else if (
      !sceneSettings.mainCameraId ||
      (sceneSettings.mainCameraId === "cam-main" && !cameras.some((c) => c.id === "cam-main"))
    ) {
      sceneSettings.mainCameraId = cameras[0]!.id
    }
  }

  return {
    schemaVersion: 2,
    sceneSettings,
    sky,
    cameras: cameras.length > 0 ? cameras : [createDefaultTwinCamera()],
    materials,
    nodes,
    interactions,
    dataBindings,
    extensions,
  }
}
