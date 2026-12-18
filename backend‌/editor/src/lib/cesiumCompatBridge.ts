/**
 * Pure-TypeScript Cesium Local Compatibility Bridge & Extension Hook Utilities.
 *
 * ZERO React, DOM, or external CesiumJS CDN dependencies (publish-safe & SSR-safe).
 * Implements:
 * - E4 anti-pattern detection (`new Cesium.Viewer(`)
 * - `TwinExtensionScript` `// @hook: <hook>` pragma encode/decode (`DTCD`/`DTPJ` lossless roundtrip)
 * - `Element.getMountedInstance()` -> `{ Cesium, viewer }` mapped onto `TwinCanvasHost` & ENU
 */

import { lonLatAltToEnu } from "@/lib/twinDataBinding"
export {
  Color,
  Decimal,
  Field,
  File,
  Font,
  Paragraph,
  Paths,
  SCRIPT_DESCRIPTOR_GLOBALS,
  Select,
  Vector,
  applyExtensionPropertyChange,
  createDualExtensionClass,
  createElementArrayConstructor,
  createShanhaibiBoardScriptRegistry,
  createShanhaibiFieldHandle,
  createShanhaibiFileHandle,
  createShanhaibiIframeHandle,
  createShanhaibiProjectHandle,
  ensureShanhaibiIframeHandle,
  extractExtensionCustomPropertyDefs,
  formatDatasetRows,
  hydrateExtensionClassInstance,
  isShanhaibiCustomDescriptor,
  isShanhaibiIframeHandle,
  normalizeOptionPath,
  type CustomPropDescriptorKind,
  type ElementTargetRef,
  type ExtractedCustomPropDef,
  type ReadDataOptions,
  type ScriptDataFormat,
  type ScriptOptionPath,
  type ShanhaibiBoardEnvironmentAdapter,
  type ShanhaibiElementArrayHandle,
  type ShanhaibiElementHandle,
  type ShanhaibiFieldHandle,
  type ShanhaibiFileHandle,
  type ShanhaibiIframeHandle,
  type ShanhaibiIframeMessageEvent,
  type ShanhaibiProjectHandle,
} from "@/lib/shanhaibiScriptRuntime"
import type {
  DevScriptHook,
  DevScriptLanguage,
  TwinCameraDef,
  TwinExtensionScript,
  TwinSceneDocumentFields,
  TwinSceneNode,
  TwinSceneSettings,
  TwinVector3,
} from "@/lib/twinSceneTypes"

export const CESIUM_VIEWER_ANTI_PATTERN_WARNING =
  "禁止直接调用 new Cesium.Viewer(...)，请使用 this.element.getMountedInstance() 获取内置 { Cesium, viewer } 实例"

export const CESIUM_CAMERA_MAIN_GUARD_WARNING =
  "当前主相机不是 Cesium相机（请在「场景」设置中将主相机切换为「Cesium相机」后再调用 Cesium 相机 API）"

const VALID_DEV_SCRIPT_HOOKS = new Set<DevScriptHook>([
  "mounted",
  "ready",
  "update",
  "destroy",
  "dataChange",
  "click",
  "custom",
])

const HOOK_PRAGMA_LINE_RE =
  /^\s*(?:\/\/|--)\s*@hook:\s*(mounted|ready|update|destroy|dataChange|click|custom)\s*(?:\r?\n|$)/i
const HOOK_PRAGMA_GLOBAL_RE =
  /^[ \t]*(?:\/\/|--)[ \t]*@hook:[ \t]*(mounted|ready|update|destroy|dataChange|click|custom)[ \t]*(?:\r?\n)?/gim
const LANG_PRAGMA_GLOBAL_RE =
  /^[ \t]*(?:\/\/|--)[ \t]*@lang:[ \t]*(javascript|js|lua5\.4|lua54|lua)[ \t]*(?:\r?\n)?/gim
const SETTINGS_PRAGMA_GLOBAL_RE =
  /^[ \t]*(?:\/\/|--)[ \t]*@settings:[ \t]*(\{[^\r\n]*\})[ \t]*(?:\r?\n)?/gim
const SETTINGS_PRAGMA_FIND_RE =
  /^[ \t]*(?:\/\/|--)[ \t]*@settings:[ \t]*(\{[^\r\n]*\})[ \t]*$/im
const CESIUM_VIEWER_NEW_RE = /\bnew\s+(?:(?:window|globalThis|self)\s*\.\s*)?Cesium\s*\.\s*Viewer\s*\(/
const CESIUM_CAMERA_API_RE =
  /\b(?:cesiumCamera|Cesium\s*\.\s*Camera|(?:viewer|scene)(?:\s*\?\.\s*|\s*\.\s*)(?:scene(?:\s*\?\.\s*|\s*\.\s*))?camera(?:\s*\?\.\s*|\s*\.\s*)(?:flyTo|setView|lookAt|move|zoom|twist|rotate)|viewer(?:\s*\?\.\s*|\s*\.\s*)flyTo)\b/

/**
 * E4: Detect disallowed `new Cesium.Viewer(...)` instantiation in user extension scripts.
 */
export function detectCesiumViewerAntiPattern(code: string | undefined | null): boolean {
  if (typeof code !== "string" || !code) return false
  return CESIUM_VIEWER_NEW_RE.test(code)
}

/**
 * Detect Cesium camera API usage (`cesiumCamera`, `viewer.camera.flyTo`, etc.) in extension scripts.
 */
export function detectCesiumCameraApiCall(code: string | undefined | null): boolean {
  if (typeof code !== "string" || !code) return false
  return CESIUM_CAMERA_API_RE.test(code)
}

/**
 * Return true when the scene's active main camera is configured as Cesium camera (`useCesiumCamera` or cesium kind).
 */
export function isSceneMainCameraCesium(
  sceneSettings?: TwinSceneSettings | null,
  cameras?: readonly TwinCameraDef[] | null,
): boolean {
  if (!sceneSettings) return false
  if (sceneSettings.useCesiumCamera === true) return true
  const mainId = sceneSettings.mainCameraId
  if (!mainId) return false
  if (mainId === "__cesium__") return true
  const mainCam = cameras?.find((c) => c.id === mainId)
  return mainCam?.kind === "cesium"
}

/**
 * Resolve the script language (`"js" | "lua54"`) from explicit `script.language`, leading
 * `-- @lang: lua54` / `// @lang: lua54` header pragma (matching Rust
 * `detect_extension_script_language`), or `.lua` `fileName`.
 */
export function parseTwinExtensionLanguage(
  script:
    | Pick<TwinExtensionScript, "language" | "code">
    | { language?: string; code?: string; fileName?: string },
): DevScriptLanguage {
  if (script.language === "lua54") return "lua54"
  if (script.language === "js") return "js"
  const rawCode = typeof script.code === "string" ? script.code.replace(/^\uFEFF/, "") : ""
  const lines = rawCode.split(/\r?\n/, 12)
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (!trimmed) continue
    let rest: string
    if (trimmed.startsWith("--")) {
      rest = trimmed.slice(2).trim()
    } else if (trimmed.startsWith("//")) {
      rest = trimmed.slice(2).trim()
    } else {
      break
    }
    if (rest.slice(0, 6).toLowerCase() === "@lang:") {
      const token = rest.slice(6).trim().toLowerCase()
      if (token === "lua" || token === "lua54" || token === "lua5.4") {
        return "lua54"
      }
      if (token === "js" || token === "javascript") {
        return "js"
      }
    }
  }
  if (
    "fileName" in script &&
    typeof script.fileName === "string" &&
    /\.lua$/i.test(script.fileName.trim())
  ) {
    return "lua54"
  }
  return "js"
}

/**
 * Remove leading `@lang:`, `@hook:`, and `@settings:` pragma comments (`//` or `--`) from
 * extension script code.
 */
export function stripTwinExtensionHookPragma(code: string): string {
  if (!code) return ""
  return code
    .replace(/^\uFEFF/, "")
    .replace(LANG_PRAGMA_GLOBAL_RE, "")
    .replace(HOOK_PRAGMA_GLOBAL_RE, "")
    .replace(SETTINGS_PRAGMA_GLOBAL_RE, "")
    .replace(/^\s*\r?\n/, "")
}

/**
 * Extract `settingsJson` from an extension script object or its `// @settings: {...}` pragma.
 */
export function parseTwinExtensionSettingsJson(script: {
  settingsJson?: string
  code?: string
}): string | undefined {
  if (typeof script.settingsJson === "string" && script.settingsJson.trim()) {
    return script.settingsJson.trim()
  }
  const code = typeof script.code === "string" ? script.code : ""
  const match = SETTINGS_PRAGMA_FIND_RE.exec(code)
  return match?.[1]?.trim() || undefined
}

/**
 * Resolve the effective `DevScriptHook` for a `TwinExtensionScript` from explicit `script.hook`
 * or `// @hook: <hook>` pragma in `script.code`, defaulting to `"mounted"`.
 */
export function parseTwinExtensionHook(
  script: Pick<TwinExtensionScript, "hook" | "code"> | { hook?: string; code?: string },
): DevScriptHook {
  if (script.hook && VALID_DEV_SCRIPT_HOOKS.has(script.hook as DevScriptHook)) {
    return script.hook as DevScriptHook
  }
  const code = typeof script.code === "string" ? script.code : ""
  const firstMatch = HOOK_PRAGMA_LINE_RE.exec(code)
  if (firstMatch?.[1] && VALID_DEV_SCRIPT_HOOKS.has(firstMatch[1] as DevScriptHook)) {
    return firstMatch[1] as DevScriptHook
  }
  const anyMatch =
    /^[ \t]*(?:\/\/|--)[ \t]*@hook:[ \t]*(mounted|ready|update|destroy|dataChange|click|custom)\b/im.exec(
      code,
    )
  if (anyMatch?.[1] && VALID_DEV_SCRIPT_HOOKS.has(anyMatch[1] as DevScriptHook)) {
    return anyMatch[1] as DevScriptHook
  }
  return "mounted"
}

/**
 * Persist a `DevScriptHook`, optional `language`, and optional `settingsJson` onto a
 * `TwinExtensionScript` using pragmas so it roundtrips losslessly through `DTCD` & `DTPJ`.
 *
 * - JavaScript scripts keep `// @hook: <hook>` + `// @settings: {...}`.
 * - Lua 5.4 scripts use valid Lua comments `-- @lang: lua54`, `-- @hook: <hook>`, and
 *   `-- @settings: {...}` so the persisted code is valid Lua 5.4 on both Web (Wasmoon) and
 *   Native (`mlua`).
 */
export function applyTwinExtensionHook<
  T extends {
    language?: DevScriptLanguage
    hook?: DevScriptHook
    code: string
    settingsJson?: string
  },
>(script: T, hook: DevScriptHook): T {
  const effectiveLang = parseTwinExtensionLanguage(script)
  const effectiveSettings = parseTwinExtensionSettingsJson(script)
  const cleanCode = stripTwinExtensionHookPragma(script.code)
  const prefix = effectiveLang === "lua54" ? "--" : "//"
  let settingsHeader = ""
  if (effectiveSettings) {
    try {
      const compact = JSON.stringify(JSON.parse(effectiveSettings))
      if (compact && compact !== "{}") {
        settingsHeader = `${prefix} @settings: ${compact}\n`
      }
    } catch {
      // ignore malformed settingsJson
    }
  }
  const langHeader = effectiveLang === "lua54" ? `-- @lang: lua54\n` : ""
  return {
    ...script,
    ...(effectiveLang === "lua54" ? { language: "lua54" as const } : {}),
    hook,
    code: `${langHeader}${prefix} @hook: ${hook}\n${settingsHeader}${cleanCode}`,
  }
}

export type MountedCesiumHostLike = {
  setActiveCamera?: (cameraId: string) => void
  flyToCameraPreset?: (cameraId: string, presetId: string, durationSec: number) => void
  setCesiumCameraPose?: (
    posX: number,
    posY: number,
    posZ: number,
    targetX: number,
    targetY: number,
    targetZ: number,
  ) => void
}

export type MountedCesiumBridgeOptions = {
  host?: MountedCesiumHostLike | null
  twinScene?: TwinSceneDocumentFields | null
  onUpdateTwinScene?: (patch: Partial<TwinSceneDocumentFields>) => void
}

export type CesiumCartesian3Like = {
  x: number
  y: number
  z: number
}

export type CesiumSetViewOptions = {
  destination?: CesiumCartesian3Like | CesiumCartographic | TwinVector3
  orientation?: {
    heading?: number
    pitch?: number
    roll?: number
    direction?: CesiumCartesian3Like
    up?: CesiumCartesian3Like
  }
}

export type CesiumFlyToOptions = CesiumSetViewOptions & {
  duration?: number
  cameraId?: string
  presetId?: string
}

export class CesiumCartesian3 {
  x: number
  y: number
  z: number

  constructor(x = 0, y = 0, z = 0) {
    this.x = x
    this.y = y
    this.z = z
  }

  static readonly ZERO = new CesiumCartesian3(0, 0, 0)
  static readonly UNIT_X = new CesiumCartesian3(1, 0, 0)
  static readonly UNIT_Y = new CesiumCartesian3(0, 1, 0)
  static readonly UNIT_Z = new CesiumCartesian3(0, 0, 1)

  static fromElements(x: number, y: number, z: number, result?: CesiumCartesian3): CesiumCartesian3 {
    if (result) {
      result.x = x
      result.y = y
      result.z = z
      return result
    }
    return new CesiumCartesian3(x, y, z)
  }

  static distance(left: CesiumCartesian3Like, right: CesiumCartesian3Like): number {
    return Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z)
  }

  static subtract(
    left: CesiumCartesian3Like,
    right: CesiumCartesian3Like,
    result?: CesiumCartesian3,
  ): CesiumCartesian3 {
    return CesiumCartesian3.fromElements(
      left.x - right.x,
      left.y - right.y,
      left.z - right.z,
      result,
    )
  }

  static add(
    left: CesiumCartesian3Like,
    right: CesiumCartesian3Like,
    result?: CesiumCartesian3,
  ): CesiumCartesian3 {
    return CesiumCartesian3.fromElements(
      left.x + right.x,
      left.y + right.y,
      left.z + right.z,
      result,
    )
  }

  static normalize(cartesian: CesiumCartesian3Like, result?: CesiumCartesian3): CesiumCartesian3 {
    const mag = Math.hypot(cartesian.x, cartesian.y, cartesian.z) || 1
    return CesiumCartesian3.fromElements(
      cartesian.x / mag,
      cartesian.y / mag,
      cartesian.z / mag,
      result,
    )
  }
}

export class CesiumCartographic {
  longitude: number
  latitude: number
  height: number

  constructor(longitude = 0, latitude = 0, height = 0) {
    this.longitude = longitude
    this.latitude = latitude
    this.height = height
  }

  static fromDegrees(longitudeDeg: number, latitudeDeg: number, height = 0): CesiumCartographic {
    return new CesiumCartographic(
      longitudeDeg * (Math.PI / 180),
      latitudeDeg * (Math.PI / 180),
      height,
    )
  }
}

export class CesiumHeadingPitchRange {
  heading: number
  pitch: number
  range: number

  constructor(heading = 0, pitch = 0, range = 0) {
    this.heading = heading
    this.pitch = pitch
    this.range = range
  }
}

export class CesiumHeadingPitchRoll {
  heading: number
  pitch: number
  roll: number

  constructor(heading = 0, pitch = 0, roll = 0) {
    this.heading = heading
    this.pitch = pitch
    this.roll = roll
  }

  static fromDegrees(headingDeg: number, pitchDeg: number, rollDeg = 0): CesiumHeadingPitchRoll {
    const d2r = Math.PI / 180
    return new CesiumHeadingPitchRoll(headingDeg * d2r, pitchDeg * d2r, rollDeg * d2r)
  }
}

export type Cesium3DTilesetPrimitive = {
  readonly __isCesium3DTileset: true
  id: string
  ionAssetId?: number
  url: string
  show: boolean
  maximumScreenSpaceError: number
}

/**
 * Return true when `(x, y, z)` has Earth-centered ECEF magnitude (`|r| > 5,000,000 m`),
 * distinguishing WGS84 ECEF `new Cesium.Cartesian3(4401744.6, 225051.4, 4595420.3)`
 * (`373_cesium_migration`) from local ENU meter coordinates.
 */
export function isEcefCartesian3(pt: CesiumCartesian3Like): boolean {
  return (
    Number.isFinite(pt.x) &&
    Number.isFinite(pt.y) &&
    Number.isFinite(pt.z) &&
    Math.hypot(pt.x, pt.y, pt.z) > 5_000_000
  )
}

/**
 * Convert WGS84 ECEF Cartesian meters `(x, y, z)` to Geodetic `{ lon, lat, alt }` (degrees, meters)
 * using Bowring's closed-form formula.
 */
export function ecefToLonLatAlt(
  x: number,
  y: number,
  z: number,
): { lon: number; lat: number; alt: number } {
  const a = 6_378_137.0
  const f = 1 / 298.257223563
  const b = a * (1 - f)
  const e2 = 2 * f - f * f
  const ep2 = (a * a - b * b) / (b * b)
  const p = Math.hypot(x, y)
  if (p < 1e-6) {
    const latSign = z >= 0 ? 90 : -90
    return { lon: 0, lat: latSign, alt: Math.abs(z) - b }
  }
  const lonRad = Math.atan2(y, x)
  const theta = Math.atan2(z * a, p * b)
  const sinT = Math.sin(theta)
  const cosT = Math.cos(theta)
  const latRad = Math.atan2(
    z + ep2 * b * sinT * sinT * sinT,
    p - e2 * a * cosT * cosT * cosT,
  )
  const sinLat = Math.sin(latRad)
  const N = a / Math.sqrt(1 - e2 * sinLat * sinLat)
  const cosLat = Math.cos(latRad)
  const alt =
    Math.abs(cosLat) > 1e-6 ? p / cosLat - N : z / sinLat - N * (1 - e2)
  return {
    lon: Number(((lonRad * 180) / Math.PI).toFixed(6)),
    lat: Number(((latRad * 180) / Math.PI).toFixed(6)),
    alt: Number(alt.toFixed(2)),
  }
}

export class CesiumColor {
  red: number
  green: number
  blue: number
  alpha: number

  constructor(red = 1, green = 1, blue = 1, alpha = 1) {
    this.red = red
    this.green = green
    this.blue = blue
    this.alpha = alpha
  }

  static readonly WHITE = new CesiumColor(1, 1, 1, 1)
  static readonly RED = new CesiumColor(1, 0, 0, 1)
  static readonly GREEN = new CesiumColor(0, 1, 0, 1)
  static readonly BLUE = new CesiumColor(0, 0, 1, 1)
  static readonly YELLOW = new CesiumColor(1, 1, 0, 1)
  static readonly CYAN = new CesiumColor(0, 1, 1, 1)
  static readonly TRANSPARENT = new CesiumColor(0, 0, 0, 0)

  static fromCssColorString(color: string): CesiumColor {
    const trimmed = color.trim().toLowerCase()
    const hexMatch = /^#([0-9a-f]{6}|[0-9a-f]{8})$/.exec(trimmed)
    if (hexMatch) {
      const hex = hexMatch[1]!
      const r = Number.parseInt(hex.slice(0, 2), 16) / 255
      const g = Number.parseInt(hex.slice(2, 4), 16) / 255
      const b = Number.parseInt(hex.slice(4, 6), 16) / 255
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1
      return new CesiumColor(r, g, b, a)
    }
    return new CesiumColor(1, 1, 1, 1)
  }
}

export type MountedCesiumBridge = ReturnType<typeof createMountedCesiumBridge>

/**
 * Create a local Shanhaibi-compatible `{ Cesium, viewer }` bridge mapped onto `TwinCanvasHost`
 * and ENU world coordinates (`quality.rs:257-287`).
 */
export function createMountedCesiumBridge(options: MountedCesiumBridgeOptions) {
  const { host, twinScene, onUpdateTwinScene } = options
  const worldOrigin = twinScene?.sceneSettings?.worldOrigin
  const cameras: TwinCameraDef[] = twinScene?.cameras ?? []
  const mainCamId = twinScene?.sceneSettings?.mainCameraId || cameras[0]?.id || "cam-main"
  const activeCam = cameras.find((c) => c.id === mainCamId) ?? cameras[0]
  let currentPos: TwinVector3 = activeCam?.pose?.position
    ? [...activeCam.pose.position]
    : [11, 8.5, 13]
  let currentTarget: TwinVector3 = activeCam?.pose?.target
    ? [...activeCam.pose.target]
    : [0, 0.7, 0]

  const fromDegrees = (lon: number, lat: number, height = 0): CesiumCartesian3 => {
    const [x, y, z] = lonLatAltToEnu(lon, lat, height, worldOrigin)
    return new CesiumCartesian3(x, y, z)
  }

  const fromRadians = (lonRad: number, latRad: number, height = 0): CesiumCartesian3 => {
    return fromDegrees(lonRad * (180 / Math.PI), latRad * (180 / Math.PI), height)
  }

  const Cesium = {
    VERSION: "1.114.0",
    Cartesian3: Object.assign(
      class BoundCartesian3 extends CesiumCartesian3 {
        static fromDegrees = fromDegrees
        static fromRadians = fromRadians
      },
      {
        fromDegrees,
        fromRadians,
        fromElements: CesiumCartesian3.fromElements,
        distance: CesiumCartesian3.distance,
        subtract: CesiumCartesian3.subtract,
        add: CesiumCartesian3.add,
        normalize: CesiumCartesian3.normalize,
        ZERO: CesiumCartesian3.ZERO,
        UNIT_X: CesiumCartesian3.UNIT_X,
        UNIT_Y: CesiumCartesian3.UNIT_Y,
        UNIT_Z: CesiumCartesian3.UNIT_Z,
      },
    ),
    Cartographic: CesiumCartographic,
    HeadingPitchRange: CesiumHeadingPitchRange,
    HeadingPitchRoll: CesiumHeadingPitchRoll,
    Color: CesiumColor,
    Terrain: {
      fromWorldTerrain: () => ({ kind: "world-terrain" as const }),
    },
    Cesium3DTileset: {
      async fromIonAssetId(
        assetId: number,
        tilesOpts?: { maximumScreenSpaceError?: number },
      ): Promise<Cesium3DTilesetPrimitive> {
        return {
          __isCesium3DTileset: true,
          id: `cesium-ion-tileset-${assetId}`,
          ionAssetId: assetId,
          url: `ion://${assetId}`,
          show: true,
          maximumScreenSpaceError: tilesOpts?.maximumScreenSpaceError ?? 16,
        }
      },
      async fromUrl(
        url: string,
        tilesOpts?: { maximumScreenSpaceError?: number },
      ): Promise<Cesium3DTilesetPrimitive> {
        return {
          __isCesium3DTileset: true,
          id: `cesium-url-tileset-${Math.abs(url.length)}`,
          url,
          show: true,
          maximumScreenSpaceError: tilesOpts?.maximumScreenSpaceError ?? 16,
        }
      },
    },
    Math: {
      PI: Math.PI,
      TWO_PI: Math.PI * 2,
      toRadians: (deg: number) => deg * (Math.PI / 180),
      toDegrees: (rad: number) => rad * (180 / Math.PI),
      clamp: (val: number, min: number, max: number) => Math.max(min, Math.min(max, val)),
      equalsEpsilon: (left: number, right: number, relTol = 0, absTol = relTol) =>
        Math.abs(left - right) <= Math.max(absTol, relTol * Math.max(Math.abs(left), Math.abs(right))),
    },
  }

  const resolveCartesian = (
    dest: CesiumCartesian3Like | CesiumCartographic | TwinVector3 | undefined,
  ): TwinVector3 => {
    if (!dest) return [...currentPos]
    if (Array.isArray(dest)) {
      return [Number(dest[0]) || 0, Number(dest[1]) || 0, Number(dest[2]) || 0]
    }
    if (dest instanceof CesiumCartographic || ("longitude" in dest && "latitude" in dest)) {
      const c = dest as CesiumCartographic
      return lonLatAltToEnu(
        c.longitude * (180 / Math.PI),
        c.latitude * (180 / Math.PI),
        c.height ?? 0,
        worldOrigin,
      )
    }
    const xyz = dest as CesiumCartesian3Like
    if (isEcefCartesian3(xyz)) {
      const geodetic = ecefToLonLatAlt(xyz.x, xyz.y, xyz.z)
      return lonLatAltToEnu(geodetic.lon, geodetic.lat, geodetic.alt, worldOrigin)
    }
    return [Number(xyz.x) || 0, Number(xyz.y) || 0, Number(xyz.z) || 0]
  }

  const resolveTargetFromOrientation = (
    pos: TwinVector3,
    orientation?: CesiumSetViewOptions["orientation"],
  ): TwinVector3 => {
    if (!orientation) return [...currentTarget]
    if (orientation.direction) {
      const d = orientation.direction
      const mag = Math.hypot(d.x, d.y, d.z) || 1
      return [
        pos[0] + (d.x / mag) * 20,
        pos[1] + (d.y / mag) * 20,
        pos[2] + (d.z / mag) * 20,
      ]
    }
    const heading = Number.isFinite(orientation.heading) ? Number(orientation.heading) : 0
    const pitch = Number.isFinite(orientation.pitch) ? Number(orientation.pitch) : -Math.PI / 6
    const cosPitch = Math.cos(pitch)
    const dirX = Math.sin(heading) * cosPitch
    const dirY = Math.sin(pitch)
    const dirZ = -Math.cos(heading) * cosPitch
    const range = Math.max(10, Math.hypot(pos[0] - currentTarget[0], pos[1] - currentTarget[1], pos[2] - currentTarget[2]) || 20)
    return [pos[0] + dirX * range, pos[1] + dirY * range, pos[2] + dirZ * range]
  }

  const applyCameraPose = (pos: TwinVector3, target: TwinVector3) => {
    currentPos = pos
    currentTarget = target
    host?.setCesiumCameraPose?.(pos[0], pos[1], pos[2], target[0], target[1], target[2])
    if (onUpdateTwinScene && twinScene) {
      const nextCams = (twinScene.cameras ?? []).map((c) =>
        c.id === mainCamId ? { ...c, pose: { position: pos, target } } : c,
      )
      if (nextCams.length > 0) {
        onUpdateTwinScene({ cameras: nextCams })
      }
    }
  }

  const camera = {
    get position() {
      return new CesiumCartesian3(currentPos[0], currentPos[1], currentPos[2])
    },
    setView(viewOpts: CesiumSetViewOptions) {
      const pos = resolveCartesian(viewOpts?.destination)
      const target = resolveTargetFromOrientation(pos, viewOpts?.orientation)
      applyCameraPose(pos, target)
    },
    flyTo(flyOpts: CesiumFlyToOptions): Promise<boolean> {
      if (flyOpts?.presetId) {
        host?.flyToCameraPreset?.(
          flyOpts.cameraId || mainCamId,
          flyOpts.presetId,
          flyOpts.duration ?? 1.2,
        )
        return Promise.resolve(true)
      }
      const pos = resolveCartesian(flyOpts?.destination)
      const target = resolveTargetFromOrientation(pos, flyOpts?.orientation)
      applyCameraPose(pos, target)
      return Promise.resolve(true)
    },
    lookAt(
      targetInput: CesiumCartesian3Like | TwinVector3,
      offset?: CesiumHeadingPitchRange | CesiumCartesian3Like | TwinVector3,
    ) {
      const target = resolveCartesian(targetInput)
      let pos: TwinVector3
      if (!offset) {
        pos = [target[0] + 10, target[1] + 8, target[2] + 10]
      } else if (offset instanceof CesiumHeadingPitchRange || "range" in offset) {
        const hpr = offset as CesiumHeadingPitchRange
        const r = Number.isFinite(hpr.range) && hpr.range > 0 ? hpr.range : 20
        const cosP = Math.cos(hpr.pitch)
        pos = [
          target[0] - Math.sin(hpr.heading) * cosP * r,
          target[1] - Math.sin(hpr.pitch) * r,
          target[2] + Math.cos(hpr.heading) * cosP * r,
        ]
      } else {
        const off = resolveCartesian(offset as CesiumCartesian3Like | TwinVector3)
        pos = [target[0] + off[0], target[1] + off[1], target[2] + off[2]]
      }
      applyCameraPose(pos, target)
    },
  }

  const clockState = {
    hour: twinScene?.sceneSettings?.dayNight?.hour ?? 12.0,
    multiplier: 1,
    shouldAnimate: false,
  }

  let liveNodes: TwinSceneNode[] = [...(twinScene?.nodes ?? [])]
  let entitySeq = 1
  const primitiveList: unknown[] = []

  const commitNodesPatch = (nextNodes: TwinSceneNode[]) => {
    liveNodes = nextNodes
    onUpdateTwinScene?.({ nodes: nextNodes })
  }

  const primitivesCollection = {
    values: primitiveList,
    get length() {
      return primitiveList.length
    },
    get(index: number) {
      return primitiveList[index]
    },
    contains(prim: unknown) {
      return primitiveList.includes(prim)
    },
    add<T>(prim: T): T {
      primitiveList.push(prim)
      if (
        prim &&
        typeof prim === "object" &&
        "__isCesium3DTileset" in (prim as Record<string, unknown>)
      ) {
        const ts = prim as unknown as Cesium3DTilesetPrimitive
        const nodeId = ts.id || `cesium-tileset-${entitySeq++}`
        if (!liveNodes.some((n) => n.id === nodeId)) {
          const tilesNode: TwinSceneNode = {
            id: nodeId,
            name: ts.ionAssetId ? `Cesium Ion 3D Tiles (${ts.ionAssetId})` : "Cesium 3D Tiles",
            kind: "tiles3d",
            visible: ts.show !== false,
            selectable: true,
            position: [0, 0, 0],
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            props: {
              tilesetUrl: ts.url,
              ionAssetId: ts.ionAssetId,
              maxScreenSpaceError: ts.maximumScreenSpaceError,
              __cesiumPrimitive: true,
            },
          }
          commitNodesPatch([...liveNodes, tilesNode])
        }
      }
      return prim
    },
    remove(prim: unknown): boolean {
      const idx = primitiveList.indexOf(prim)
      if (idx < 0) return false
      primitiveList.splice(idx, 1)
      if (
        prim &&
        typeof prim === "object" &&
        "id" in (prim as Record<string, unknown>)
      ) {
        const pid = String((prim as { id?: unknown }).id ?? "")
        if (pid && liveNodes.some((n) => n.id === pid)) {
          commitNodesPatch(liveNodes.filter((n) => n.id !== pid))
        }
      }
      return true
    },
    removeAll() {
      primitiveList.length = 0
      if (liveNodes.some((n) => n.props?.__cesiumPrimitive === true)) {
        commitNodesPatch(liveNodes.filter((n) => n.props?.__cesiumPrimitive !== true))
      }
    },
  }

  type AddedCesiumEntity = {
    id: string
    name: string
    position: TwinVector3
    point?: Record<string, unknown>
    label?: Record<string, unknown>
    model?: Record<string, unknown>
  }
  const addedEntities = new Map<string, AddedCesiumEntity>()

  const entitiesCollection = {
    get values(): TwinSceneNode[] {
      return liveNodes
    },
    getById: (id: string) => addedEntities.get(id) ?? liveNodes.find((n) => n.id === id),
    add(entityDef: {
      id?: string
      name?: string
      position?: CesiumCartesian3Like | CesiumCartographic | TwinVector3
      point?: { color?: CesiumColor | string; pixelSize?: number }
      label?: { text?: string }
      model?: { uri?: string }
    }): AddedCesiumEntity {
      const id =
        typeof entityDef?.id === "string" && entityDef.id.trim()
          ? entityDef.id.trim()
          : `cesium-entity-${entitySeq++}`
      const pos = entityDef?.position ? resolveCartesian(entityDef.position) : ([0, 0, 0] as TwinVector3)
      const name =
        entityDef?.name ||
        entityDef?.label?.text ||
        `Cesium实体_${addedEntities.size + 1}`
      const colorVal = entityDef?.point?.color
      let hexColor = "#facc15"
      if (typeof colorVal === "string" && colorVal.trim()) {
        hexColor = colorVal.trim()
      } else if (colorVal && typeof colorVal === "object" && "red" in colorVal) {
        const c = colorVal as CesiumColor
        const toHex = (v: number) =>
          Math.round(Math.max(0, Math.min(1, v)) * 255)
            .toString(16)
            .padStart(2, "0")
        hexColor = `#${toHex(c.red)}${toHex(c.green)}${toHex(c.blue)}`
      }
      const ent: AddedCesiumEntity = {
        id,
        name,
        position: pos,
        ...(entityDef?.point ? { point: entityDef.point as Record<string, unknown> } : {}),
        ...(entityDef?.label ? { label: entityDef.label as Record<string, unknown> } : {}),
        ...(entityDef?.model ? { model: entityDef.model as Record<string, unknown> } : {}),
      }
      addedEntities.set(id, ent)

      const nodeKind = entityDef?.model?.uri ? ("gltfModel" as const) : ("marker" as const)
      const entityNode: TwinSceneNode = {
        id,
        name,
        kind: nodeKind,
        visible: true,
        selectable: true,
        position: pos,
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        props: {
          __cesiumEntity: true,
          label: entityDef?.label?.text ?? name,
          color: hexColor,
          pixelSize: entityDef?.point?.pixelSize ?? 10,
          ...(entityDef?.model?.uri
            ? { gltfUrl: entityDef.model.uri, modelUrl: entityDef.model.uri }
            : {}),
        },
      }
      const withoutExisting = liveNodes.filter((n) => n.id !== id)
      commitNodesPatch([...withoutExisting, entityNode])
      return ent
    },
    remove(entityOrId: { id?: string } | string): boolean {
      const id = typeof entityOrId === "string" ? entityOrId : entityOrId?.id
      if (!id) return false
      const existed = addedEntities.delete(id) || liveNodes.some((n) => n.id === id && n.props?.__cesiumEntity === true)
      if (existed) {
        commitNodesPatch(liveNodes.filter((n) => n.id !== id))
      }
      return existed
    },
    removeById(id: string): boolean {
      return entitiesCollection.remove(id)
    },
    removeAll() {
      addedEntities.clear()
      if (liveNodes.some((n) => n.props?.__cesiumEntity === true)) {
        commitNodesPatch(liveNodes.filter((n) => n.props?.__cesiumEntity !== true))
      }
    },
  }

  const resolveZoomOrFlyTarget = (
    target:
      | string
      | CesiumCartesian3Like
      | TwinVector3
      | { id?: string; position?: TwinVector3 | CesiumCartesian3Like },
  ): TwinVector3 | null => {
    if (typeof target === "string") {
      const ent = addedEntities.get(target)
      if (ent) return [...ent.position]
      const node = liveNodes.find((n) => n.id === target || n.name === target)
      return node?.position ? [...node.position] : null
    }
    if (target && typeof target === "object" && !Array.isArray(target)) {
      if ("position" in target && target.position) {
        return resolveCartesian(target.position as CesiumCartesian3Like | TwinVector3)
      }
      if ("id" in target && typeof target.id === "string") {
        const ent = addedEntities.get(target.id)
        if (ent) return [...ent.position]
        const node = liveNodes.find((n) => n.id === target.id)
        if (node?.position) return [...node.position]
      }
    }
    return resolveCartesian(target as CesiumCartesian3Like | TwinVector3)
  }

  const viewer = {
    camera,
    scene: {
      camera,
      globe: { show: true },
      primitives: primitivesCollection,
      screenSpaceCameraController: {
        enableInputs: true,
        enableRotate: true,
        enableTranslate: true,
        enableZoom: true,
        enableTilt: true,
        enableLook: true,
      },
      requestRender: () => {},
    },
    clock: {
      get currentTime() {
        return clockState.hour
      },
      get hour() {
        return clockState.hour
      },
      set hour(val: number) {
        if (!Number.isFinite(val)) return
        clockState.hour = ((val % 24) + 24) % 24
        if (onUpdateTwinScene && twinScene?.sceneSettings) {
          onUpdateTwinScene({
            sceneSettings: {
              ...twinScene.sceneSettings,
              dayNight: {
                ...twinScene.sceneSettings.dayNight,
                hour: clockState.hour,
              },
            },
          })
        }
      },
      get multiplier() {
        return clockState.multiplier
      },
      set multiplier(val: number) {
        if (Number.isFinite(val)) clockState.multiplier = val
      },
      get shouldAnimate() {
        return clockState.shouldAnimate
      },
      set shouldAnimate(val: boolean) {
        clockState.shouldAnimate = Boolean(val)
      },
    },
    entities: entitiesCollection,
    zoomTo: (
      target:
        | string
        | CesiumCartesian3Like
        | TwinVector3
        | { id?: string; position?: TwinVector3 | CesiumCartesian3Like },
      offset?: CesiumHeadingPitchRange | CesiumCartesian3Like | TwinVector3,
    ): Promise<boolean> => {
      const resolved = resolveZoomOrFlyTarget(target)
      if (!resolved) return Promise.resolve(false)
      camera.lookAt(resolved, offset)
      return Promise.resolve(true)
    },
    flyTo: (
      target:
        | string
        | CesiumCartesian3Like
        | TwinVector3
        | { id?: string; position?: TwinVector3 | CesiumCartesian3Like },
      flyOptions?: { duration?: number; offset?: CesiumHeadingPitchRange },
    ): Promise<boolean> => {
      if (typeof target === "string") {
        const resolved = resolveZoomOrFlyTarget(target)
        if (resolved) {
          if (flyOptions?.offset) {
            camera.lookAt(resolved, flyOptions.offset)
          } else {
            applyCameraPose([resolved[0] + 10, resolved[1] + 8, resolved[2] + 10], resolved)
          }
          return Promise.resolve(true)
        }
        host?.flyToCameraPreset?.(mainCamId, target, flyOptions?.duration ?? 1.2)
        return Promise.resolve(true)
      }
      const resolved = resolveZoomOrFlyTarget(target)
      if (resolved) {
        if (flyOptions?.offset) {
          camera.lookAt(resolved, flyOptions.offset)
        } else {
          applyCameraPose([resolved[0] + 10, resolved[1] + 8, resolved[2] + 10], resolved)
        }
        return Promise.resolve(true)
      }
      return Promise.resolve(false)
    },
    setActiveCamera: (cameraId: string) => host?.setActiveCamera?.(cameraId),
    destroy: () => {},
    isDestroyed: () => false,
  }

  const cesiumCamera = {
    get position() {
      return camera.position
    },
    flyTo(flyOpts: CesiumFlyToOptions & { lon?: number; lat?: number; alt?: number }) {
      if (flyOpts && typeof flyOpts.lon === "number" && typeof flyOpts.lat === "number") {
        const dest = fromDegrees(
          flyOpts.lon,
          flyOpts.lat,
          typeof flyOpts.alt === "number" ? flyOpts.alt : 0,
        )
        return camera.flyTo({ ...flyOpts, destination: dest })
      }
      return camera.flyTo(flyOpts)
    },
    setView(viewOpts: CesiumSetViewOptions & { lon?: number; lat?: number; alt?: number }) {
      if (viewOpts && typeof viewOpts.lon === "number" && typeof viewOpts.lat === "number") {
        const dest = fromDegrees(
          viewOpts.lon,
          viewOpts.lat,
          typeof viewOpts.alt === "number" ? viewOpts.alt : 0,
        )
        camera.setView({ ...viewOpts, destination: dest })
        return
      }
      camera.setView(viewOpts)
    },
    lookAt: camera.lookAt,
  }

  const flyTo = (
    targetOrOpts:
      | string
      | CesiumCartesian3Like
      | TwinVector3
      | { id?: string; position?: TwinVector3 }
      | (CesiumFlyToOptions & { lon?: number; lat?: number; alt?: number }),
    flyOptions?: { duration?: number },
  ): Promise<boolean> => {
    if (
      targetOrOpts &&
      typeof targetOrOpts === "object" &&
      !Array.isArray(targetOrOpts) &&
      ("lon" in targetOrOpts || "lat" in targetOrOpts) &&
      typeof (targetOrOpts as { lon?: unknown }).lon === "number" &&
      typeof (targetOrOpts as { lat?: unknown }).lat === "number"
    ) {
      return cesiumCamera.flyTo(
        targetOrOpts as CesiumFlyToOptions & { lon?: number; lat?: number; alt?: number },
      )
    }
    if (
      targetOrOpts &&
      typeof targetOrOpts === "object" &&
      !Array.isArray(targetOrOpts) &&
      ("destination" in targetOrOpts || "presetId" in targetOrOpts)
    ) {
      return cesiumCamera.flyTo(
        targetOrOpts as CesiumFlyToOptions & { lon?: number; lat?: number; alt?: number },
      )
    }
    return viewer.flyTo(
      targetOrOpts as string | CesiumCartesian3Like | TwinVector3 | { id?: string; position?: TwinVector3 },
      flyOptions,
    )
  }

  return { Cesium, viewer, cesiumCamera, flyTo }
}

export type ExtensionExecutionEnvelope = {
  __dtExtEnv: true
  defaultExport: unknown
  result: unknown
}

function isIdentChar(ch: string): boolean {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    (ch >= "0" && ch <= "9") ||
    ch === "_" ||
    ch === "$"
  )
}

function skipWsAndComments(src: string, start: number): number {
  let i = start
  while (i < src.length) {
    const ch = src[i]!
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1
      continue
    }
    if (ch === "/" && src[i + 1] === "/") {
      i += 2
      while (i < src.length && src[i] !== "\n") i += 1
      continue
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1
      i += 2
      continue
    }
    break
  }
  return i
}

/**
 * Transform ES module `export default` / `export <decl>` statements at top-level
 * so user extension scripts execute cleanly inside `new Function(...)`.
 */
export function transformExtensionScriptCode(rawCode: string): {
  code: string
  hasDefaultExport: boolean
  exportedClassNames?: string[]
} {
  if (typeof rawCode !== "string" || !rawCode) {
    return { code: "", hasDefaultExport: false, exportedClassNames: [] }
  }
  let out = ""
  let i = 0
  let braceDepth = 0
  let hasDefaultExport = false
  const exportedClassNames: string[] = []
  const tplBraceStack: number[] = []

  while (i < rawCode.length) {
    const ch = rawCode[i]!
    const next = rawCode[i + 1]

    // Single-line comment
    if (ch === "/" && next === "/") {
      const start = i
      i += 2
      while (i < rawCode.length && rawCode[i] !== "\n") i += 1
      out += rawCode.slice(start, i)
      continue
    }
    // Block comment
    if (ch === "/" && next === "*") {
      const start = i
      i += 2
      while (i < rawCode.length && !(rawCode[i] === "*" && rawCode[i + 1] === "/")) i += 1
      if (i < rawCode.length) i += 2
      out += rawCode.slice(start, i)
      continue
    }
    // String literals
    if (ch === "'" || ch === '"') {
      const quote = ch
      const start = i
      i += 1
      while (i < rawCode.length) {
        const c = rawCode[i]!
        if (c === "\\") {
          i += 2
          continue
        }
        i += 1
        if (c === quote) break
      }
      out += rawCode.slice(start, i)
      continue
    }
    // Template literal (tracks ${...} interpolation depth)
    if (ch === "`") {
      const start = i
      i += 1
      while (i < rawCode.length) {
        const c = rawCode[i]!
        if (c === "\\") {
          i += 2
          continue
        }
        if (c === "$" && rawCode[i + 1] === "{") {
          i += 2
          tplBraceStack.push(braceDepth)
          braceDepth += 1
          break
        }
        i += 1
        if (c === "`") break
      }
      out += rawCode.slice(start, i)
      continue
    }

    if (ch === "{") {
      braceDepth += 1
      out += ch
      i += 1
      continue
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1)
      out += ch
      i += 1
      if (tplBraceStack.length > 0 && tplBraceStack[tplBraceStack.length - 1] === braceDepth) {
        tplBraceStack.pop()
        const tplStart = i
        while (i < rawCode.length) {
          const c = rawCode[i]!
          if (c === "\\") {
            i += 2
            continue
          }
          if (c === "$" && rawCode[i + 1] === "{") {
            i += 2
            tplBraceStack.push(braceDepth)
            braceDepth += 1
            break
          }
          i += 1
          if (c === "`") break
        }
        out += rawCode.slice(tplStart, i)
      }
      continue
    }

    if (braceDepth === 0 && isIdentChar(ch)) {
      const prevChar = i > 0 ? rawCode[i - 1]! : ""
      if (!isIdentChar(prevChar) && prevChar !== ".") {
        let end = i + 1
        while (end < rawCode.length && isIdentChar(rawCode[end]!)) end += 1
        const ident = rawCode.slice(i, end)
        if (ident === "export") {
          const afterWs = skipWsAndComments(rawCode, end)
          if (rawCode.startsWith("default", afterWs) && !isIdentChar(rawCode[afterWs + 7] ?? "")) {
            out += "var __defaultExport ="
            i = afterWs + 7
            hasDefaultExport = true
            continue
          }
          const declMatch = /^(const|let|var|function|async|class)\b/.exec(rawCode.slice(afterWs))
          if (declMatch) {
            if (declMatch[1] === "class") {
              const clsNameMatch = /^class\s+([A-Za-z0-9_$\u4e00-\u9fa5]+)/.exec(
                rawCode.slice(afterWs),
              )
              if (clsNameMatch?.[1]) {
                exportedClassNames.push(clsNameMatch[1])
              }
            }
            i = afterWs
            continue
          }
        }
        out += ident
        i = end
        continue
      }
    }

    out += ch
    i += 1
  }

  return { code: out, hasDefaultExport, exportedClassNames }
}

/**
 * 提取山海鲸二次开发脚本中通过 `属性名 = Element.empty()` 声明的组件引用字段名（如 `选中传递组件`）。
 */
export function extractElementEmptyFieldNames(rawCode: string | undefined | null): string[] {
  if (typeof rawCode !== "string" || !rawCode.trim()) return []
  const names: string[] = []
  const seen = new Set<string>()
  const regex = /([A-Za-z0-9_$\u4e00-\u9fa5]+)\s*=\s*Element\.empty\s*\(\s*\)/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(rawCode)) !== null) {
    const fieldName = match[1]?.trim()
    if (fieldName && !seen.has(fieldName)) {
      seen.add(fieldName)
      names.push(fieldName)
    }
  }
  return names
}

export interface ShanhaibiElementEmptyHandle {
  readonly __isElementEmptyHandle: true
  targetLayerId?: string
  bindTarget: (targetId: string | undefined) => void
  applySelection: (selection: Record<string, unknown>) => void
  withdrawSelection: () => void
}

export interface ShanhaibiElementRuntime {
  empty: (explicitTargetId?: string) => ShanhaibiElementEmptyHandle
  addEventListener: (eventName: string, listener: (payload?: unknown) => void) => void
  removeEventListener: (eventName: string, listener: (payload?: unknown) => void) => void
  dispatchEvent: (eventName: string, payload?: unknown) => number
}

/**
 * 创建山海鲸 1:1 二次开发 `Element` / `this.element` 运行时（支持 `Element.empty()`、`applySelection`、`withdrawSelection`、`addEventListener`）。
 */
export function createShanhaibiElementRuntime(options: {
  selfLayerId: string
  defaultSelectionTargetId?: string
  onApplySelection?: (
    targetLayerId: string | undefined,
    selection: Record<string, unknown>,
    sourceLayerId: string,
  ) => void
  onWithdrawSelection?: (targetLayerId: string | undefined, sourceLayerId: string) => void
}): ShanhaibiElementRuntime {
  const listeners = new Map<string, Set<(payload?: unknown) => void>>()

  return {
    empty(explicitTargetId?: string): ShanhaibiElementEmptyHandle {
      const handle: ShanhaibiElementEmptyHandle = {
        __isElementEmptyHandle: true,
        targetLayerId: explicitTargetId ?? options.defaultSelectionTargetId,
        bindTarget(targetId: string | undefined) {
          handle.targetLayerId = targetId ?? options.defaultSelectionTargetId
        },
        applySelection(selection: Record<string, unknown>) {
          if (!selection || typeof selection !== "object") return
          options.onApplySelection?.(handle.targetLayerId, selection, options.selfLayerId)
        },
        withdrawSelection() {
          options.onWithdrawSelection?.(handle.targetLayerId, options.selfLayerId)
        },
      }
      return handle
    },
    addEventListener(eventName: string, listener: (payload?: unknown) => void) {
      if (!eventName || typeof listener !== "function") return
      let set = listeners.get(eventName)
      if (!set) {
        set = new Set()
        listeners.set(eventName, set)
      }
      set.add(listener)
    },
    removeEventListener(eventName: string, listener: (payload?: unknown) => void) {
      listeners.get(eventName)?.delete(listener)
    },
    dispatchEvent(eventName: string, payload?: unknown): number {
      const set = listeners.get(eventName)
      if (!set || set.size === 0) return 0
      let count = 0
      for (const listener of Array.from(set)) {
        listener(payload)
        count += 1
      }
      return count
    },
  }
}

/**
 * Invoke the matching lifecycle method (`created`, `mounted`/`onMount`/`init`,
 * `ready`/`onReady`, `update`/`onUpdate`, `destroy`/`onDestroy`/`onUnmount`, `onEvent`)
 * on an exported extension object, class instance, or function.
 */
export function invokeExtensionDefaultLifecycle(
  exported: unknown,
  hook: DevScriptHook,
  args: {
    ctx: unknown
    payload?: unknown
    event?: unknown
    dw?: unknown
    dtSec?: number
    skipElementDispatch?: boolean
  },
): unknown {
  if (typeof exported === "function") {
    return (exported as (...a: unknown[]) => unknown)(args.ctx, args.payload, args.event, args.dw)
  }
  if (!exported || typeof exported !== "object") return undefined
  const obj = exported as Record<string, unknown>

  if (hook === "mounted") {
    if (typeof obj.mounted === "function") {
      return (obj.mounted as (...a: unknown[]) => unknown).call(
        obj,
        args.ctx,
        args.payload,
        args.event,
        args.dw,
      )
    }
    if (typeof obj.onMount === "function") {
      return (obj.onMount as (...a: unknown[]) => unknown).call(
        obj,
        args.ctx,
        args.payload,
        args.event,
        args.dw,
      )
    }
    if (typeof obj.init === "function") {
      return (obj.init as () => unknown).call(obj)
    }
  }
  if (hook === "ready") {
    if (typeof obj.ready === "function") {
      return (obj.ready as (...a: unknown[]) => unknown).call(
        obj,
        args.ctx,
        args.payload,
        args.event,
        args.dw,
      )
    }
    if (typeof obj.onReady === "function") {
      return (obj.onReady as (...a: unknown[]) => unknown).call(
        obj,
        args.ctx,
        args.payload,
        args.event,
        args.dw,
      )
    }
  }
  if (hook === "update") {
    if (obj.enabled === false) return undefined
    if (typeof obj.update === "function") {
      return (obj.update as (...a: unknown[]) => unknown).call(
        obj,
        args.dtSec ?? 0.016,
        args.ctx,
        args.payload,
        args.event,
        args.dw,
      )
    }
    if (typeof obj.onUpdate === "function") {
      return (obj.onUpdate as (...a: unknown[]) => unknown).call(
        obj,
        args.ctx,
        args.payload,
        args.event,
        args.dw,
      )
    }
  }
  if (hook === "dataChange") {
    if (
      !args.skipElementDispatch &&
      obj.element &&
      typeof (obj.element as { dispatchEvent?: unknown }).dispatchEvent === "function"
    ) {
      ;(obj.element as { dispatchEvent: (n: string, p?: unknown) => number }).dispatchEvent(
        "data-changed",
        args.payload ?? args.event,
      )
    }
    if (typeof obj.onUpdate === "function") {
      return (obj.onUpdate as (...a: unknown[]) => unknown).call(
        obj,
        args.ctx,
        args.payload,
        args.event,
        args.dw,
      )
    }
  }
  if (hook === "destroy") {
    if (typeof obj.destroy === "function") {
      return (obj.destroy as (...a: unknown[]) => unknown).call(
        obj,
        args.ctx,
        args.payload,
        args.event,
        args.dw,
      )
    }
    if (typeof obj.onDestroy === "function") {
      return (obj.onDestroy as (...a: unknown[]) => unknown).call(
        obj,
        args.ctx,
        args.payload,
        args.event,
        args.dw,
      )
    }
    if (typeof obj.onUnmount === "function") {
      return (obj.onUnmount as (...a: unknown[]) => unknown).call(
        obj,
        args.ctx,
        args.payload,
        args.event,
        args.dw,
      )
    }
  }
  if (hook === "click") {
    if (
      !args.skipElementDispatch &&
      obj.element &&
      typeof (obj.element as { dispatchEvent?: unknown }).dispatchEvent === "function"
    ) {
      ;(obj.element as { dispatchEvent: (n: string, p?: unknown) => number }).dispatchEvent(
        "click",
        args.payload ?? args.event,
      )
    }
  }
  if (
    hook === "custom" &&
    !args.skipElementDispatch &&
    obj.element &&
    typeof (obj.element as Record<string, unknown>).dispatchEvent === "function"
  ) {
    const evtRec =
      args.event && typeof args.event === "object"
        ? (args.event as Record<string, unknown>)
        : args.payload && typeof args.payload === "object"
          ? (args.payload as Record<string, unknown>)
          : undefined
    const eventName =
      typeof evtRec?.eventName === "string"
        ? evtRec.eventName
        : typeof evtRec?.type === "string"
          ? evtRec.type
          : ""
    if (eventName) {
      ;(obj.element as { dispatchEvent: (n: string, p?: unknown) => number }).dispatchEvent(
        eventName,
        args.payload ?? args.event,
      )
    }
  }
  if (typeof obj.onEvent === "function") {
    return (obj.onEvent as (...a: unknown[]) => unknown).call(
      obj,
      args.payload,
      args.event,
      args.dw,
    )
  }
  return undefined
}

/**
 * Build a `new Function(...)` body that supports ES module `export default class extends Extension`,
 * `export default { ... }`, Shanhaibi ES `export class <Name>`, custom property descriptors
 * (`Decimal`, `Vector`, `Select`, `Color`, `Paragraph`, `Font`, `File`, `Field`, `ElementArray`,
 * `Paths`), and legacy `onEvent(...)` scripts.
 */
export function buildExtensionFunctionBody(rawCode: string): {
  body: string
  hasDefaultExport: boolean
} {
  const { code, hasDefaultExport, exportedClassNames = [] } = transformExtensionScriptCode(rawCode)
  const firstExportedClass = exportedClassNames[0]
  const globalsHeader = `var __sg = (__dw && __dw.__scriptGlobals) || {};
var Paths = __sg.Paths;
var ElementArray = __sg.ElementArray;
var Decimal = __sg.Decimal;
var Vector = __sg.Vector;
var Select = __sg.Select;
var Color = __sg.Color;
var Paragraph = __sg.Paragraph;
var Font = __sg.Font;
var File = __sg.File;
var Field = __sg.Field;
var project = __sg.project;
var __defaultExport;`
  const namedClassFallback = firstExportedClass
    ? `if (__defaultExport === undefined && typeof ${firstExportedClass} === "function") { __defaultExport = ${firstExportedClass}; }`
    : ""
  const classInstantiation = `
var __isExtClassCtor = function(fn) {
  if (typeof fn !== "function") return false;
  var p = fn.prototype;
  if (p && (
    (typeof Extension === "function" && p instanceof Extension) ||
    typeof p.created === "function" ||
    typeof p.mounted === "function" ||
    typeof p.ready === "function" ||
    typeof p.update === "function" ||
    typeof p.destroy === "function" ||
    typeof p.init === "function" ||
    typeof p.onMount === "function" ||
    typeof p.onEnable === "function" ||
    typeof p.onDisable === "function" ||
    typeof p.onPropertyChanged === "function"
  )) return true;
  return /^class\\b/.test(Function.prototype.toString.call(fn));
};
var __instantiatedClass = false;
if (__isExtClassCtor(__defaultExport)) {
  var __Ctor = __defaultExport;
  var __clsInst = new __Ctor();
  if (__clsInst && typeof __clsInst === "object") {
    __instantiatedClass = true;
    if (__dw && typeof __dw.__hydrateExtensionInstance === "function") {
      __dw.__hydrateExtensionInstance(__clsInst);
    } else {
      if (!__clsInst.element) __clsInst.element = element;
      if (!__clsInst.project && project) __clsInst.project = project;
      var __scriptSettings = (dw && dw.settings && typeof dw.settings === "object") ? dw.settings : {};
      var __instKeys = Object.keys(__clsInst);
      for (var __ki = 0; __ki < __instKeys.length; __ki++) {
        var __k = __instKeys[__ki];
        var __v = __clsInst[__k];
        if (__v && typeof __v === "object" && __v.__isElementEmptyHandle === true && typeof __scriptSettings[__k] === "string" && __scriptSettings[__k]) {
          __v.bindTarget(__scriptSettings[__k]);
        }
      }
    }
    if (__hookName === "mounted" || !__hookName) {
      if (typeof __clsInst.created === "function") __clsInst.created();
      if (__clsInst.enabled !== false && typeof __clsInst.onEnable === "function") __clsInst.onEnable();
      if (typeof __clsInst.mounted === "function") {
        __clsInst.mounted(ctx, __payload, __event, __dw);
      } else if (typeof __clsInst.onMount === "function") {
        __clsInst.onMount(ctx, __payload, __event, __dw);
      } else if (typeof __clsInst.init === "function") {
        __clsInst.init();
      }
    }
    __defaultExport = __clsInst;
  }
}`
  const body = `${globalsHeader}\n${code}\n;${namedClassFallback}${classInstantiation}
var __extResult;
if (typeof __defaultExport === "function") {
  __extResult = __defaultExport(ctx, __payload, __event, __dw);
} else if (__defaultExport && typeof __defaultExport === "object") {
  if (!__instantiatedClass && __hookName === "mounted") {
    if (typeof __defaultExport.created === "function") __defaultExport.created();
    if (typeof __defaultExport.mounted === "function") {
      __extResult = __defaultExport.mounted(ctx, __payload, __event, __dw);
    } else if (typeof __defaultExport.onMount === "function") {
      __extResult = __defaultExport.onMount(ctx, __payload, __event, __dw);
    } else if (typeof __defaultExport.init === "function") {
      __extResult = __defaultExport.init();
    }
  } else if (__hookName === "ready") {
    if (typeof __defaultExport.ready === "function") {
      __extResult = __defaultExport.ready(ctx, __payload, __event, __dw);
    } else if (typeof __defaultExport.onReady === "function") {
      __extResult = __defaultExport.onReady(ctx, __payload, __event, __dw);
    }
  } else if (__hookName === "update") {
    if (__defaultExport.enabled !== false) {
      if (typeof __defaultExport.update === "function") {
        __extResult = __defaultExport.update(0.016, ctx, __payload, __event, __dw);
      } else if (typeof __defaultExport.onUpdate === "function") {
        __extResult = __defaultExport.onUpdate(ctx, __payload, __event, __dw);
      }
    }
  } else if (__hookName === "dataChange") {
    if (__defaultExport.element && typeof __defaultExport.element.dispatchEvent === "function") {
      __defaultExport.element.dispatchEvent("data-changed", __payload || __event);
    }
    if (typeof __defaultExport.onUpdate === "function") {
      __extResult = __defaultExport.onUpdate(ctx, __payload, __event, __dw);
    }
  } else if (__hookName === "destroy") {
    if (typeof __defaultExport.destroy === "function") {
      __extResult = __defaultExport.destroy(ctx, __payload, __event, __dw);
    } else if (typeof __defaultExport.onDestroy === "function") {
      __extResult = __defaultExport.onDestroy(ctx, __payload, __event, __dw);
    } else if (typeof __defaultExport.onUnmount === "function") {
      __extResult = __defaultExport.onUnmount(ctx, __payload, __event, __dw);
    }
  } else if (__hookName === "click") {
    if (__defaultExport.element && typeof __defaultExport.element.dispatchEvent === "function") {
      __defaultExport.element.dispatchEvent("click", __payload || __event);
    }
    if (typeof __defaultExport.onEvent === "function") {
      __extResult = __defaultExport.onEvent(__payload, __event, __dw);
    }
  } else if (__hookName === "custom" && __defaultExport.element && typeof __defaultExport.element.dispatchEvent === "function") {
    var __evName = (__event && typeof __event === "object" && typeof __event.eventName === "string") ? __event.eventName : ((__payload && typeof __payload === "object" && typeof __payload.eventName === "string") ? __payload.eventName : "");
    if (__evName) __extResult = __defaultExport.element.dispatchEvent(__evName, __payload);
    if (typeof __defaultExport.onEvent === "function") {
      __extResult = __defaultExport.onEvent(__payload, __event, __dw);
    }
  } else if (!__instantiatedClass && typeof __defaultExport.onEvent === "function") {
    __extResult = __defaultExport.onEvent(__payload, __event, __dw);
  }
} else if (typeof onEvent === "function") {
  __extResult = onEvent(__payload, __event, __dw);
}
return { __dtExtEnv: true, defaultExport: __defaultExport, result: __extResult };`
  return { body, hasDefaultExport: hasDefaultExport || Boolean(firstExportedClass) }
}

/**
 * Validate user extension script syntax synchronously.
 * - JavaScript scripts are validated via `buildExtensionFunctionBody` + `new Function(...)`.
 * - Lua 5.4 scripts skip JS parsing and apply fast structural checks (full Lua 5.4 compiler
 *   validation runs asynchronously inside the Wasmoon Worker via `validateLua54SyntaxAsync`).
 */
export function validateExtensionScriptSyntax(
  rawCode: string | undefined | null,
  language?: DevScriptLanguage,
): string | null {
  if (typeof rawCode !== "string" || !rawCode.trim()) return null
  const effectiveLang = language ?? parseTwinExtensionLanguage({ code: rawCode })
  if (effectiveLang === "lua54") {
    if (rawCode.charCodeAt(0) === 0x1b) {
      return "sandbox: binary Lua bytecode is not permitted"
    }
    return null
  }
  try {
    const { body } = buildExtensionFunctionBody(rawCode)
    new Function(
      "getOption",
      "setOption",
      "getFullData",
      "setBasicProp",
      "Extension",
      "Element",
      "element",
      "dw",
      "ctx",
      "__payload",
      "__event",
      "__dw",
      "__hookName",
      body,
    )
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

export type ScriptOriginSuggestion = {
  lon: number
  lat: number
  alt: number
  source: "fromDegrees" | "ecef"
}

/**
 * Official manual chapter `374_origin_lonlat` (`原点经纬度调整`):
 * Detects target geodetic coordinates referenced in a CesiumJS script via either
 * `Cesium.Cartesian3.fromDegrees(lon, lat[, alt])` or WGS84 ECEF `new Cesium.Cartesian3(x, y, z)`
 * (`|r| > 5,000,000 m`) so the Inspector can offer 1-click alignment of `sceneSettings.worldOrigin`.
 */
export function extractScriptOriginSuggestion(
  rawCode: string | undefined | null,
): ScriptOriginSuggestion | null {
  if (typeof rawCode !== "string" || !rawCode.trim()) return null
  const degRe =
    /fromDegrees\s*\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)(?:\s*,\s*([+-]?\d+(?:\.\d+)?))?\s*\)/
  const degMatch = degRe.exec(rawCode)
  if (degMatch) {
    const lon = Number(degMatch[1])
    const lat = Number(degMatch[2])
    const alt = degMatch[3] !== undefined ? Number(degMatch[3]) : 0
    if (
      Number.isFinite(lon) &&
      Number.isFinite(lat) &&
      lon >= -180 &&
      lon <= 180 &&
      lat >= -90 &&
      lat <= 90
    ) {
      return { lon, lat, alt: Number.isFinite(alt) ? alt : 0, source: "fromDegrees" }
    }
  }
  const cartRe =
    /Cartesian3\s*\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*\)/
  const cartMatch = cartRe.exec(rawCode)
  if (cartMatch) {
    const x = Number(cartMatch[1])
    const y = Number(cartMatch[2])
    const z = Number(cartMatch[3])
    if (isEcefCartesian3({ x, y, z })) {
      const geodetic = ecefToLonLatAlt(x, y, z)
      return {
        lon: geodetic.lon,
        lat: geodetic.lat,
        alt: 0,
        source: "ecef",
      }
    }
  }
  return null
}

export type OfficialDevScriptTemplate = {
  id: string
  name: string
  language?: DevScriptLanguage
  hook: DevScriptHook
  code: string
}

export const DEFAULT_LUA54_SCRIPT_TEMPLATE = `-- 标准 Lua 5.4 跨端沙箱脚本（Web: Wasmoon Web Worker | Native: mlua Lua 5.4）
-- 安全沙箱：仅通过 twin.* Command Pattern 异步回写 Bevy 场景，禁止阻塞主渲染线程
function on_init(ctx)
  twin.state.angle = 0
  twin.log("Lua 5.4 脚本已初始化: " .. tostring(ctx.script_id), "info")
end

function on_tick(snapshot, ctx)
  local target = ctx.target_node_id
  if not target then return end
  local temp = snapshot.telemetry[target]["temperature"]
  if type(temp) == "number" and temp > 80 then
    twin.switch_state(target, "alarm")
    twin.raise_alarm("TEMP_HIGH", "设备温度超限: " .. tostring(temp) .. "°C", "critical")
  end
end`

export const OFFICIAL_LUA54_SCRIPT_TEMPLATES: readonly OfficialDevScriptTemplate[] = [
  {
    id: "lua54-iot-alarm-linkage",
    name: "[Lua 5.4] IoT 温度阈值告警与状态联动",
    language: "lua54",
    hook: "update",
    code: `-- 标准 Lua 5.4：高频 IoT 数据降频批处理 + 阈值告警 + 状态切换
local THRESHOLD <const> = 85.0

function on_init(ctx)
  twin.state.alarmed = false
end

function on_tick(snapshot, ctx)
  local id = ctx.target_node_id or "pump_01"
  local temp = snapshot.telemetry[id]["temperature"]
  if not temp then return end

  if temp >= THRESHOLD and not twin.state.alarmed then
    twin.state.alarmed = true
    twin.switch_state(id, "alarm")
    twin.select_nodes({ id })
    twin.raise_alarm("OVERHEAT", "设备 " .. id .. " 温度过高: " .. tostring(temp) .. "°C", "critical", id)
    twin.emit_event("iot_alarm", { nodeId = id, temperature = temp })
  elseif temp < THRESHOLD - 5 and twin.state.alarmed then
    twin.state.alarmed = false
    twin.switch_state(id, "default")
  end
end`,
  },
  {
    id: "lua54-batch-device-rotation",
    name: "[Lua 5.4] 批量设备旋转/位移巡检动画",
    language: "lua54",
    hook: "update",
    code: `-- 标准 Lua 5.4：通过 patch_node 合并更新并走 Bevy O(K) 零重建快路径
local SPEED_DEG_PER_SEC <const> = 45.0

function on_init(ctx)
  twin.state.yaw = 0.0
end

function on_tick(snapshot, ctx)
  local id = ctx.target_node_id or "fan_01"
  local node = snapshot.nodes[id]
  if not node then return end

  twin.state.yaw = (twin.state.yaw + snapshot.dt * SPEED_DEG_PER_SEC) % 360.0
  local bob_y = node.position.y + math.sin(snapshot.elapsed * 2.0) * 0.02
  twin.patch_node(id, {
    position = { node.position.x, bob_y, node.position.z },
    rotation = { node.rotation.x, twin.state.yaw, node.rotation.z },
  })
end`,
  },
  {
    id: "lua54-click-event-handler",
    name: "[Lua 5.4] 3D 节点点击事件与相机聚焦",
    language: "lua54",
    hook: "click",
    code: `-- 标准 Lua 5.4：响应 3D 点击/自定义事件并异步发送视角切换指令
function on_event(ev, ctx)
  if ev.name == "click" then
    local target = ev.target_node_id or ctx.target_node_id
    if target then
      twin.select_nodes({ target })
      twin.log("选中 3D 节点: " .. target, "info")
    end
    twin.fly_to_preset("cam-main", "preset-focus", 0.8)
  end
end`,
  },
]

export const OFFICIAL_DEV_SCRIPT_TEMPLATES: readonly OfficialDevScriptTemplate[] = [
  {
    id: "cesium-migration-3dtiles",
    name: "CesiumJS迁移(ECEF+3DTiles)",
    hook: "mounted",
    code: `export class CesiumDemo {
  async mounted() {
    const { Cesium, viewer } = this.element.getMountedInstance();
    viewer.scene.camera.setView({
      destination: new Cesium.Cartesian3(
        4401744.644145314,
        225051.41078911052,
        4595420.374784433
      ),
      orientation: new Cesium.HeadingPitchRoll(
        5.646733805039757,
        -0.276607153839886,
        6.281110875400085
      ),
    });
    const tileset = await Cesium.Cesium3DTileset.fromIonAssetId(16421);
    viewer.scene.primitives.add(tileset);
  }
  ready() {}
  update() {}
  destroy() {}
}`,
  },
  {
    id: "cesium-origin-orbit",
    name: "CesiumJS原点实体环绕",
    hook: "mounted",
    code: `export default class CesiumOrbitDemo {
  async mounted() {
    const { Cesium, viewer } = this.element.getMountedInstance();
    const entity = viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(116.391935, 39.907123),
      point: {
        color: Cesium.Color.YELLOW,
        pixelSize: 10,
      },
    });
    this.heading = 0;
    const offset = new Cesium.HeadingPitchRange(
      Cesium.Math.toRadians(this.heading),
      -Cesium.Math.toRadians(45),
      500
    );
    viewer.zoomTo(entity, offset);
    this.viewer = viewer;
    this.Cesium = Cesium;
    this.entity = entity;
  }
  update() {
    if (!this.viewer || !this.Cesium || !this.entity) return;
    this.heading += 0.03;
    const offset = new this.Cesium.HeadingPitchRange(
      this.Cesium.Math.toRadians(this.heading),
      -this.Cesium.Math.toRadians(15),
      500
    );
    this.viewer.zoomTo(this.entity, offset);
  }
}`,
  },
  {
    id: "twin3d-clone-remove",
    name: "3D元素动态克隆与销毁",
    hook: "mounted",
    code: `export class DynamicCloneDemo {
  模板模型 = Element.empty({ label: "克隆源3D元素" });
  克隆数量 = Decimal.default(3, { label: "克隆数量", min: 1, max: 20, step: 1 });
  间距米 = Decimal.default(2.5, { label: "间距(m)", min: 0.5, max: 20, step: 0.5 });

  async mounted() {
    this._clones = [];
    if (this.模板模型.isEmpty()) return;
    const basePos = this.模板模型.getOption(["position"]) || [0, 0, 0];
    for (let i = 0; i < this.克隆数量; i++) {
      const cloned = await this.模板模型.clone(\`动态实例_\${i + 1}\`);
      cloned.setOption(["position"], [
        basePos[0] + (i + 1) * this.间距米,
        basePos[1],
        basePos[2],
      ]);
      this._clones.push(cloned);
    }
  }

  destroy() {
    for (const item of this._clones || []) {
      item.remove();
    }
    this._clones = [];
  }
}`,
  },
  {
    id: "iframe-postmessage-bridge",
    name: "内外网页postMessage通信",
    hook: "mounted",
    code: `export class ExternalMessageBridge {
  mounted() {
    this.element.addEventListener("message", (ev) => {
      const { data, source } = ev;
      if (source) {
        source.postMessage("Got it");
      }
      if (data && typeof data === "object" && typeof data.daytime === "number") {
        this.element.setOption(["daytime"], data.daytime);
      }
    });
  }
}`,
  },
]
