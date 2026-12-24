/**
 * Pure-TypeScript Cesium Local Compatibility Bridge & Lua 5.4 Extension Hook Utilities.
 *
 * ZERO React, DOM, or external CesiumJS CDN dependencies (publish-safe & SSR-safe).
 * Implements:
 * - `TwinExtensionScript` `-- @hook: <hook>` / `-- @settings: {...}` pragma encode/decode (`DTCD`/`DTPJ` lossless roundtrip)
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
  Select,
  Vector,
  createElementArrayConstructor,
  createShanhaibiBoardScriptRegistry,
  createShanhaibiFieldHandle,
  createShanhaibiFileHandle,
  createShanhaibiIframeHandle,
  createShanhaibiProjectHandle,
  ensureShanhaibiIframeHandle,
  extractExtensionCustomPropertyDefs,
  formatDatasetRows,
  isShanhaibiCustomDescriptor,
  isShanhaibiIframeHandle,
  normalizeBoundFieldList,
  normalizeLinkageConditions,
  normalizeOptionPath,
  type BoundFieldRef,
  type CustomPropDescriptorKind,
  type ElementTargetRef,
  type ExtractedCustomPropDef,
  type LinkageConditionItem,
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
  TwinCameraDef,
  TwinExtensionScript,
  TwinSceneDocumentFields,
  TwinSceneNode,
  TwinSceneSettings,
  TwinVector3,
} from "@/lib/twinSceneTypes"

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
  /^\s*--\s*@hook:\s*(mounted|ready|update|destroy|dataChange|click|custom)\s*(?:\r?\n|$)/i
const HOOK_PRAGMA_GLOBAL_RE =
  /^[ \t]*--[ \t]*@hook:[ \t]*(mounted|ready|update|destroy|dataChange|click|custom)[ \t]*(?:\r?\n)?/gim
const LANG_PRAGMA_GLOBAL_RE =
  /^[ \t]*--[ \t]*@lang:[ \t]*(?:lua5\.4|lua54|lua)[ \t]*(?:\r?\n)?/gim
const SETTINGS_PRAGMA_GLOBAL_RE =
  /^[ \t]*--[ \t]*@settings:[ \t]*(\{[^\r\n]*\})[ \t]*(?:\r?\n)?/gim
const SETTINGS_PRAGMA_FIND_RE =
  /^[ \t]*--[ \t]*@settings:[ \t]*(\{[^\r\n]*\})[ \t]*$/im
const CESIUM_CAMERA_API_RE =
  /\b(?:cesiumCamera|Cesium\s*\.\s*Camera|(?:viewer|scene)\s*\.\s*(?:scene\s*\.\s*)?camera\s*[:.]\s*(?:flyTo|fly_to|setView|set_view|lookAt|look_at|move|zoom|twist|rotate)|viewer\s*[:.]\s*(?:flyTo|fly_to|zoomTo|zoom_to))\b/

/**
 * Detect Cesium camera API usage (`cesiumCamera`, `viewer.camera.flyTo`, `viewer.camera:fly_to`, etc.)
 * in Lua 5.4 extension scripts.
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
 * Remove leading `-- @lang:`, `-- @hook:`, and `-- @settings:` pragma comments from
 * Lua 5.4 extension script code.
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
 * Extract `settingsJson` from an extension script object or its `-- @settings: {...}` pragma.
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
 * or `-- @hook: <hook>` pragma in `script.code`, defaulting to `"mounted"`.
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
    /^[ \t]*--[ \t]*@hook:[ \t]*(mounted|ready|update|destroy|dataChange|click|custom)\b/im.exec(
      code,
    )
  if (anyMatch?.[1] && VALID_DEV_SCRIPT_HOOKS.has(anyMatch[1] as DevScriptHook)) {
    return anyMatch[1] as DevScriptHook
  }
  return "mounted"
}

/**
 * Persist a `DevScriptHook` and optional `settingsJson` onto a Lua 5.4 `TwinExtensionScript`
 * using `-- @lang: lua54`, `-- @hook: <hook>`, and `-- @settings: {...}` comments so it
 * roundtrips losslessly through `DTCD` & `DTPJ` on both Web (Wasmoon) and Native (`mlua`).
 */
export function applyTwinExtensionHook<
  T extends {
    hook?: DevScriptHook
    code: string
    settingsJson?: string
  },
>(script: T, hook: DevScriptHook): T {
  const effectiveSettings = parseTwinExtensionSettingsJson(script)
  const cleanCode = stripTwinExtensionHookPragma(script.code)
  let settingsHeader = ""
  if (effectiveSettings) {
    try {
      const compact = JSON.stringify(JSON.parse(effectiveSettings))
      if (compact && compact !== "{}") {
        settingsHeader = `-- @settings: ${compact}\n`
      }
    } catch {
      // ignore malformed settingsJson
    }
  }
  return {
    ...script,
    hook,
    code: `-- @lang: lua54\n-- @hook: ${hook}\n${settingsHeader}${cleanCode}`,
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

  const fromDegreesArray = (coords: readonly number[]): CesiumCartesian3[] => {
    const out: CesiumCartesian3[] = []
    for (let i = 0; i + 1 < coords.length; i += 2) {
      out.push(fromDegrees(coords[i] ?? 0, coords[i + 1] ?? 0, 0))
    }
    return out
  }

  const fromDegreesArrayHeights = (coords: readonly number[]): CesiumCartesian3[] => {
    const out: CesiumCartesian3[] = []
    for (let i = 0; i + 2 < coords.length; i += 3) {
      out.push(fromDegrees(coords[i] ?? 0, coords[i + 1] ?? 0, coords[i + 2] ?? 0))
    }
    return out
  }

  const Cesium = {
    VERSION: "1.114.0",
    Cartesian3: Object.assign(
      class BoundCartesian3 extends CesiumCartesian3 {
        static fromDegrees = fromDegrees
        static fromDegreesArray = fromDegreesArray
        static fromDegreesArrayHeights = fromDegreesArrayHeights
        static fromRadians = fromRadians
      },
      {
        fromDegrees,
        fromDegreesArray,
        fromDegreesArrayHeights,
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
      PI_OVER_TWO: Math.PI / 2,
      toRadians: (deg: number) => deg * (Math.PI / 180),
      toDegrees: (rad: number) => rad * (180 / Math.PI),
      clamp: (val: number, min: number, max: number) => Math.max(min, Math.min(max, val)),
      equalsEpsilon: (left: number, right: number, relTol = 0, absTol = relTol) =>
        Math.abs(left - right) <= Math.max(absTol, relTol * Math.max(Math.abs(left), Math.abs(right))),
    },
    Rectangle: {
      fromDegrees: (west: number, south: number, east: number, north: number) => ({
        west: west * (Math.PI / 180),
        south: south * (Math.PI / 180),
        east: east * (Math.PI / 180),
        north: north * (Math.PI / 180),
      }),
    },
    BoundingSphere: class CesiumBoundingSphere {
      center: CesiumCartesian3
      radius: number
      constructor(center = new CesiumCartesian3(), radius = 0) {
        this.center = center
        this.radius = radius
      }
      static fromPoints(points: readonly CesiumCartesian3Like[]): CesiumBoundingSphere {
        if (!points.length) return new CesiumBoundingSphere()
        let sx = 0
        let sy = 0
        let sz = 0
        for (const p of points) {
          sx += p.x
          sy += p.y
          sz += p.z
        }
        const cx = sx / points.length
        const cy = sy / points.length
        const cz = sz / points.length
        let r = 0
        for (const p of points) {
          r = Math.max(r, Math.hypot(p.x - cx, p.y - cy, p.z - cz))
        }
        return new CesiumBoundingSphere(new CesiumCartesian3(cx, cy, cz), r)
      }
    },
    Matrix4: {
      IDENTITY: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as readonly number[],
      fromTranslation: (t: CesiumCartesian3Like) => [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        t.x, t.y, t.z, 1,
      ],
      multiplyByPoint: (m: readonly number[], p: CesiumCartesian3Like, res?: CesiumCartesian3) =>
        CesiumCartesian3.fromElements(
          m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
          m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
          m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
          res,
        ),
    },
    Transforms: {
      eastNorthUpToFixedFrame: (origin: CesiumCartesian3Like) => [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        origin.x, origin.y, origin.z, 1,
      ],
    },
    ScreenSpaceEventType: {
      LEFT_CLICK: 2,
      LEFT_DOUBLE_CLICK: 3,
      RIGHT_CLICK: 5,
      MOUSE_MOVE: 15,
      WHEEL: 16,
    },
    UrlTemplateImageryProvider: class UrlTemplateImageryProvider {
      kind = "wmts" as const
      url: string
      constructor(opts: { url: string }) {
        this.url = opts.url
      }
    },
    WebMapTileServiceImageryProvider: class WebMapTileServiceImageryProvider {
      kind = "wmts" as const
      url: string
      layer: string
      constructor(opts: { url: string; layer?: string }) {
        this.url = opts.url
        this.layer = opts.layer ?? ""
      }
    },
    WebMapServiceImageryProvider: class WebMapServiceImageryProvider {
      kind = "wms" as const
      url: string
      layers: string
      constructor(opts: { url: string; layers?: string }) {
        this.url = opts.url
        this.layers = opts.layers ?? ""
      }
    },
    ArcGisMapServerImageryProvider: {
      fromUrl: async (url: string) => ({ kind: "arcgis" as const, url }),
    },
    IonImageryProvider: {
      fromAssetId: async (assetId: number) => ({
        kind: "cesiumIon" as const,
        url: `ion://${assetId}`,
        assetId,
      }),
    },
    GeoJsonDataSource: {
      load: async (source: string | Record<string, unknown>, opts?: { name?: string }) => ({
        __isGeoJsonDataSource: true as const,
        name: opts?.name ?? "GeoJSON DataSource",
        source,
        entities: [] as AddedCesiumEntity[],
      }),
    },
    ScreenSpaceEventHandler: class ScreenSpaceEventHandler {
      private readonly listeners = new Map<number, Array<(ev: { position?: { x: number; y: number } }) => void>>()
      setInputAction(cb: (ev: { position?: { x: number; y: number } }) => void, type: number) {
        const list = this.listeners.get(type) ?? []
        list.push(cb)
        this.listeners.set(type, list)
      }
      removeInputAction(type: number) {
        this.listeners.delete(type)
      }
      dispatchInputAction(type: number, ev: { position?: { x: number; y: number } }) {
        for (const cb of this.listeners.get(type) ?? []) cb(ev)
      }
      destroy() {
        this.listeners.clear()
      }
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
    billboard?: Record<string, unknown>
    label?: Record<string, unknown>
    polyline?: Record<string, unknown>
    polygon?: Record<string, unknown>
    box?: Record<string, unknown>
    model?: Record<string, unknown>
  }
  const addedEntities = new Map<string, AddedCesiumEntity>()
  const imageryLayerList: Array<{ id: string; provider: Record<string, unknown> }> = []
  const dataSourceList: Array<{ id: string; name: string; source: unknown }> = []
  const screenSpaceEventHandler = new Cesium.ScreenSpaceEventHandler()

  const imageryLayersCollection = {
    get length() {
      return imageryLayerList.length
    },
    get(index: number) {
      return imageryLayerList[index]
    },
    addImageryProvider(provider: { kind?: string; url?: string; layer?: string; layers?: string; assetId?: number }) {
      const id = `cesium-imagery-${entitySeq++}`
      const entry = { id, provider: provider as Record<string, unknown> }
      imageryLayerList.push(entry)
      const imgNode: TwinSceneNode = {
        id,
        name: `Cesium Imagery (${provider.kind ?? "wmts"})`,
        kind: "gisImagery",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        props: {
          provider: provider.kind ?? "wmts",
          url: provider.url ?? "",
          ...(provider.layer ? { layer: provider.layer } : {}),
          ...(provider.layers ? { layers: provider.layers } : {}),
          ...(provider.assetId !== undefined ? { ionAssetId: provider.assetId } : {}),
          __cesiumImagery: true,
        },
      }
      commitNodesPatch([...liveNodes, imgNode])
      return entry
    },
    remove(layer: { id?: string }): boolean {
      const idx = imageryLayerList.findIndex((item) => item === layer || item.id === layer?.id)
      if (idx < 0) return false
      const [removed] = imageryLayerList.splice(idx, 1)
      if (removed) commitNodesPatch(liveNodes.filter((n) => n.id !== removed.id))
      return true
    },
    removeAll() {
      imageryLayerList.length = 0
      commitNodesPatch(liveNodes.filter((n) => n.props?.__cesiumImagery !== true))
    },
  }

  const dataSourcesCollection = {
    get length() {
      return dataSourceList.length
    },
    async add(dsOrPromise: Promise<{ name?: string; source?: unknown }> | { name?: string; source?: unknown }) {
      const ds = await dsOrPromise
      const id = `cesium-ds-${entitySeq++}`
      const name = ds.name ?? `GeoJSON ${dataSourceList.length + 1}`
      const entry = { id, name, source: ds.source }
      dataSourceList.push(entry)
      const vecNode: TwinSceneNode = {
        id,
        name,
        kind: "gisVector",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        props: {
          format: "geojson",
          ...(typeof ds.source === "string"
            ? { geojsonUrl: ds.source }
            : ds.source && typeof ds.source === "object"
              ? { geojson: ds.source }
              : {}),
          __cesiumDataSource: true,
        },
      }
      commitNodesPatch([...liveNodes, vecNode])
      return entry
    },
    remove(entry: { id?: string }): boolean {
      const idx = dataSourceList.findIndex((item) => item === entry || item.id === entry?.id)
      if (idx < 0) return false
      const [removed] = dataSourceList.splice(idx, 1)
      if (removed) commitNodesPatch(liveNodes.filter((n) => n.id !== removed.id))
      return true
    },
    removeAll() {
      dataSourceList.length = 0
      commitNodesPatch(liveNodes.filter((n) => n.props?.__cesiumDataSource !== true))
    },
  }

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
      billboard?: { image?: string; scale?: number }
      label?: { text?: string }
      polyline?: { positions?: Array<CesiumCartesian3Like | TwinVector3>; width?: number }
      polygon?: { hierarchy?: Array<CesiumCartesian3Like | TwinVector3> | { positions?: Array<CesiumCartesian3Like | TwinVector3> } }
      box?: { dimensions?: CesiumCartesian3Like | TwinVector3 }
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
        ...(entityDef?.billboard ? { billboard: entityDef.billboard as Record<string, unknown> } : {}),
        ...(entityDef?.label ? { label: entityDef.label as Record<string, unknown> } : {}),
        ...(entityDef?.polyline ? { polyline: entityDef.polyline as Record<string, unknown> } : {}),
        ...(entityDef?.polygon ? { polygon: entityDef.polygon as Record<string, unknown> } : {}),
        ...(entityDef?.box ? { box: entityDef.box as Record<string, unknown> } : {}),
        ...(entityDef?.model ? { model: entityDef.model as Record<string, unknown> } : {}),
      }
      addedEntities.set(id, ent)

      const nodeKind = entityDef?.model?.uri
        ? ("gltfModel" as const)
        : entityDef?.polyline
          ? ("pipeline" as const)
          : entityDef?.polygon
            ? ("polygon" as const)
            : entityDef?.box
              ? ("primitive" as const)
              : ("marker" as const)
      const resolvedPolyPts = entityDef?.polyline?.positions?.map((p) => resolveCartesian(p))
      const rawHierarchy = entityDef?.polygon?.hierarchy
      const resolvedPolygonPts = Array.isArray(rawHierarchy)
        ? rawHierarchy.map((p) => resolveCartesian(p))
        : rawHierarchy?.positions?.map((p) => resolveCartesian(p))
      const boxDims = entityDef?.box?.dimensions ? resolveCartesian(entityDef.box.dimensions) : undefined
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
          ...(entityDef?.billboard?.image ? { imageUrl: entityDef.billboard.image } : {}),
          ...(resolvedPolyPts ? { points: resolvedPolyPts, width: entityDef?.polyline?.width ?? 2 } : {}),
          ...(resolvedPolygonPts ? { points: resolvedPolygonPts } : {}),
          ...(boxDims ? { shape: "box", width: boxDims[0], height: boxDims[1], depth: boxDims[2] } : {}),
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
    imageryLayers: imageryLayersCollection,
    dataSources: dataSourcesCollection,
    screenSpaceEventHandler,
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

/**
 * Validate user Lua 5.4 extension script syntax synchronously (bytecode guard; full compiler
 * validation runs asynchronously inside the Wasmoon Worker via `validateLua54SyntaxAsync`).
 */
export function validateExtensionScriptSyntax(
  rawCode: string | undefined | null,
): string | null {
  if (typeof rawCode !== "string" || !rawCode.trim()) return null
  if (rawCode.charCodeAt(0) === 0x1b) {
    return "sandbox: binary Lua bytecode is not permitted"
  }
  return null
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

export type OfficialDevScriptCategory = "入门基础" | "图表与数据" | "交互与网络" | "3D 孪生"

export type OfficialDevScriptTemplate = {
  id: string
  name: string
  category?: OfficialDevScriptCategory
  description?: string
  hook: DevScriptHook
  code: string
}

export type Lua54QuickSnippet = {
  id: string
  category: "自定义属性" | "事件与交互" | "数据与图表" | "网络与通信" | "3D 孪生"
  label: string
  description: string
  code: string
}

export const LUA54_QUICK_SNIPPETS: readonly Lua54QuickSnippet[] = [
  {
    id: "prop-decimal",
    category: "自定义属性",
    label: "数值滑块 (Decimal)",
    description: "在右侧属性面板生成带范围与单位的滑块输入框",
    code: `speed = Decimal.default(10, { label = "速度", min = 0, max = 100, step = 1, unit = "%" }),`,
  },
  {
    id: "prop-color",
    category: "自定义属性",
    label: "颜色选择 (Color)",
    description: "生成调色板并在 on_property_changed 读取 self.accent.value",
    code: `accent = Color.default("#38bdf8", { label = "主题色" }),`,
  },
  {
    id: "prop-select",
    category: "自定义属性",
    label: "下拉选择 (Select)",
    description: "生成单选/多选下拉配置项",
    code: `mode = Select.default("bar", { label = "模式", options = { { label = "柱状图", value = "bar" }, { label = "折线图", value = "line" } } }),`,
  },
  {
    id: "prop-element",
    category: "自定义属性",
    label: "组件引用 (Element)",
    description: "在面板中挑选看板上的其他组件并跨组件控制",
    code: `target = Element.empty({ label = "目标组件" }),`,
  },
  {
    id: "prop-field",
    category: "自定义属性",
    label: "数据字段 (Field)",
    description: "在「数据 -> 二次开发数据字段」中拖入并读取数据列",
    code: `metric = Field.default({ label = "指标字段", minFields = 1, maxFields = 3 }),`,
  },
  {
    id: "prop-file",
    category: "自定义属性",
    label: "文件资源 (File)",
    description: "上传或填写文件 URL，支持 :read_as_text():await() / :read_as_json():await()",
    code: `configFile = File.default("", { label = "配置文件", accept = ".json,.txt" }),`,
  },
  {
    id: "event-click",
    category: "事件与交互",
    label: "监听点击事件 (click)",
    description: "响应用户鼠标点击当前组件",
    code: `self.element:add_event_listener("click", function(ev)
  console.log("组件被点击:", self.element.name, ev)
end)`,
  },
  {
    id: "event-option-changed",
    category: "事件与交互",
    label: "监听配置项变更 (option-changed)",
    description: "先 get_option 注册路径，再监听配置项实时变化",
    code: `local cur = self.element:get_option("text")
console.log("当前文本:", cur)
self.element:add_event_listener("option-changed", function(ev)
  if Paths.equals(ev.path, "text") then
    console.log("文本已变更:", ev.oldValue, "->", ev.value)
  end
end)`,
  },
  {
    id: "event-emit",
    category: "事件与交互",
    label: "派发自定义事件 (emit)",
    description: "与右侧「交互 -> 接收到二次开发中的事件」双向联动",
    code: `self.element:emit("my-custom-event", { status = "ok", ts = 1 })`,
  },
  {
    id: "chart-echarts",
    category: "数据与图表",
    label: "ECharts 渲染 (set_option)",
    description: "获取组件挂载的 ECharts 实例并设置 option",
    code: `local echarts = self.element:get_mounted_instance()
echarts:set_option({
  tooltip = { trigger = "axis" },
  xAxis = { type = "category", data = { "周一", "周二", "周三", "周四", "周五" } },
  yAxis = { type = "value" },
  series = { { name = "产量", type = "bar", data = { 120, 200, 150, 80, 170 } } },
})`,
  },
  {
    id: "data-read-field",
    category: "数据与图表",
    label: "读取数据字段 (read_data)",
    description: "首次加载与数据刷新时自动触发回调",
    code: `self.metric:read_data(function(rows)
  console.log("读取到数据行:", #rows, rows)
end, { dataFormat = "object", callbackOnDataChanged = true })`,
  },
  {
    id: "data-linkage",
    category: "数据与图表",
    label: "触发数据联动 (apply_linkage)",
    description: "按条件筛选关联图表或表格，再调用 withdraw_linkage 撤回",
    code: `self.element:apply_linkage({ name = "地区", value = "华北" })`,
  },
  {
    id: "net-fetch",
    category: "网络与通信",
    label: "请求外部接口 (fetch)",
    description: "异步 GET/POST 请求（proxy = true 可绕过浏览器 CORS 跨域限制）",
    code: `local res, err = fetch("https://httpbin.org/get", { proxy = true }):await()
if err or not res or not res.ok then
  console.error("请求失败:", err or (res and res.status))
  return
end
console.log("接口返回:", res:json())`,
  },
  {
    id: "net-iframe",
    category: "网络与通信",
    label: "iFrame 双向通信",
    description: "监听嵌入网页 postMessage 并回发指令",
    code: `self.iframe:on_message(function(ev)
  console.log("收到 iframe 消息:", ev.data)
  self.iframe:post_message({ ack = true, echo = ev.data }, "*")
end)`,
  },
  {
    id: "twin-highlight",
    category: "3D 孪生",
    label: "3D 节点高亮与标牌更新",
    description: "通过 twin.* 零重建快路径高亮 3D 模型并刷新标牌",
    code: `local nodeId = self.element.id
twin.set_highlight(nodeId, "#ff4d4f", 2.0, 2.0)
twin.set_badge_text(nodeId, "告警：温度偏高", { color = "#ff4d4f", font_size = 16 })`,
  },
]

export function maskLuaCommentsAndStrings(src: string): string {
  const out: string[] = []
  let i = 0
  const n = src.length
  const pushBlank = (idx: number) => {
    out[idx] = src[idx] === "\n" ? "\n" : " "
  }
  const matchLongBracketOpen = (pos: number): number => {
    if (src[pos] !== "[") return -1
    let eqs = 0
    let j = pos + 1
    while (j < n && src[j] === "=") {
      eqs += 1
      j += 1
    }
    return j < n && src[j] === "[" ? eqs : -1
  }
  const findLongBracketClose = (pos: number, eqs: number): number => {
    const closeToken = `]${"=".repeat(eqs)}]`
    const found = src.indexOf(closeToken, pos)
    return found >= 0 ? found + closeToken.length : n
  }

  while (i < n) {
    const ch = src[i]!
    // Comments: `--[[ ... ]]` or `-- ...`
    if (ch === "-" && src[i + 1] === "-") {
      const longEqs = matchLongBracketOpen(i + 2)
      if (longEqs >= 0) {
        const end = findLongBracketClose(i + 4 + longEqs, longEqs)
        while (i < end) {
          pushBlank(i)
          i += 1
        }
        continue
      }
      while (i < n && src[i] !== "\n") {
        pushBlank(i)
        i += 1
      }
      continue
    }
    // Quoted strings: "..." or '...'
    if (ch === '"' || ch === "'") {
      const quote = ch
      pushBlank(i)
      i += 1
      while (i < n) {
        if (src[i] === "\\") {
          pushBlank(i)
          i += 1
          if (i < n) {
            pushBlank(i)
            i += 1
          }
          continue
        }
        const cur = src[i]!
        pushBlank(i)
        i += 1
        if (cur === quote) break
      }
      continue
    }
    // Long bracket strings: [[...]] / [=[...]=]
    const longEqs = matchLongBracketOpen(i)
    if (longEqs >= 0) {
      const end = findLongBracketClose(i + 2 + longEqs, longEqs)
      while (i < end) {
        pushBlank(i)
        i += 1
      }
      continue
    }
    out[i] = ch
    i += 1
  }
  return out.join("")
}

function findMatchingBraceInMasked(masked: string, openIdx: number): number {
  let depth = 0
  for (let i = openIdx; i < masked.length; i += 1) {
    const ch = masked[i]
    if (ch === "{") depth += 1
    else if (ch === "}") {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function computeLuaBlockDepth(maskedSlice: string): number {
  const tokenRe = /\b(?:function|if|do|repeat|end|until)\b/g
  let depth = 0
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(maskedSlice)) !== null) {
    const word = m[0]
    if (word === "end" || word === "until") {
      depth -= 1
    } else {
      depth += 1
    }
  }
  return depth
}

function prevNonWhitespaceChar(src: string, idx: number): string {
  for (let i = idx - 1; i >= 0; i -= 1) {
    const ch = src[i]!
    if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "\n") {
      return ch
    }
  }
  return ""
}

function getLineLeadingIndent(src: string, idx: number): string {
  const lineStart = src.lastIndexOf("\n", Math.max(0, idx - 1)) + 1
  const match = /^[ \t]*/.exec(src.slice(lineStart, idx))
  return match?.[0] ?? ""
}

/**
 * If `pos` is followed on the same line only by horizontal whitespace and/or a comment
 * (`-- ...` or single-line `--[[ ... ]]`) right before a newline/EOF, advance past it so
 * inline header comments stay attached to the opening `{` or `function ...()` line.
 */
function advancePastTrailingLineComment(src: string, pos: number): number {
  const rest = src.slice(pos)
  const m = /^[ \t]*--(?:\[(=*)\[[^\r\n]*?\]\1\][ \t]*|(?!\[=*\[)[^\r\n]*)(?=\r?\n|$)/.exec(rest)
  return m ? pos + m[0].length : pos
}

function findLastTopLevelReturn(masked: string): {
  index: number
  endIndex: number
  kind: "ident" | "extCall" | "table" | "other"
  ident?: string
  tableOpenIdx?: number
  tableCloseIdx?: number
} | null {
  const retRe = /\breturn\b/g
  let lastIdx = -1
  let m: RegExpExecArray | null
  while ((m = retRe.exec(masked)) !== null) {
    // Skip `return` statements that appear inside `function ... end` / `if` / `do` / `repeat` blocks.
    // Note: `for ... do ... end` and `while ... do ... end` are opened by `do` and closed by a single `end`.
    if (computeLuaBlockDepth(masked.slice(0, m.index)) <= 0) {
      lastIdx = m.index
    }
  }
  if (lastIdx < 0) return null
  const tail = masked.slice(lastIdx)
  const extCallMatch = /^return\s+Extension\.(?:extend|define|create)\s*(?:\(\s*)?\{/.exec(tail)
  if (extCallMatch) {
    const openIdx = lastIdx + tail.indexOf("{")
    const closeIdx = findMatchingBraceInMasked(masked, openIdx)
    if (closeIdx > openIdx) {
      return {
        index: lastIdx,
        endIndex: closeIdx + 1,
        kind: "extCall",
        tableOpenIdx: openIdx,
        tableCloseIdx: closeIdx,
      }
    }
  }
  const tableMatch = /^return\s*\{/.exec(tail)
  if (tableMatch) {
    const openIdx = lastIdx + tail.indexOf("{")
    const closeIdx = findMatchingBraceInMasked(masked, openIdx)
    if (closeIdx > openIdx) {
      return {
        index: lastIdx,
        endIndex: closeIdx + 1,
        kind: "table",
        tableOpenIdx: openIdx,
        tableCloseIdx: closeIdx,
      }
    }
  }
  const trimmedTail = tail.trimEnd()
  const extIdentMatch =
    /^return\s+Extension\.(?:extend|define|create)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*;?\s*$/.exec(
      trimmedTail,
    )
  if (extIdentMatch?.[1]) {
    return {
      index: lastIdx,
      endIndex: lastIdx + extIdentMatch[0].length,
      kind: "ident",
      ident: extIdentMatch[1],
    }
  }
  const identMatch = /^return\s+([A-Za-z_][A-Za-z0-9_]*)\s*;?\s*$/.exec(trimmedTail)
  if (identMatch?.[1]) {
    return {
      index: lastIdx,
      endIndex: lastIdx + identMatch[0].length,
      kind: "ident",
      ident: identMatch[1],
    }
  }
  return { index: lastIdx, endIndex: masked.length, kind: "other" }
}

/**
 * Returns true when `code` contains a top-level Lua `return` statement outside comments,
 * strings, and nested `function`/`if`/`do`/`repeat` blocks.
 */
export function hasTopLevelLuaReturn(code: string): boolean {
  if (typeof code !== "string" || !code.trim()) return false
  return findLastTopLevelReturn(maskLuaCommentsAndStrings(code)) !== null
}

const LIFECYCLE_METHODS_PATTERN =
  "(?:created|mounted|ready|update|destroy|on_enable|on_disable|on_property_changed|onEnable|onDisable|onPropertyChanged)"

function inferModuleIdentWithoutReturn(masked: string): string | null {
  const re = new RegExp(
    `\\bfunction\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*[:.]\\s*${LIFECYCLE_METHODS_PATTERN}\\s*\\(|\\b([A-Za-z_][A-Za-z0-9_]*)\\s*\\.\\s*${LIFECYCLE_METHODS_PATTERN}\\s*=\\s*function\\s*\\(`,
    "g",
  )
  let m: RegExpExecArray | null
  while ((m = re.exec(masked)) !== null) {
    if (computeLuaBlockDepth(masked.slice(0, m.index)) !== 0) continue
    const prev = prevNonWhitespaceChar(masked, m.index)
    if (prev === "." || prev === ":") continue
    const ident = m[1] ?? m[2]
    if (!ident) continue
    const declRe = new RegExp(
      `\\blocal\\s+${ident}\\s*=\\s*(?:Extension\\.(?:extend|define|create)\\s*(?:\\(\\s*)?)?\\{`,
    )
    if (declRe.test(masked)) {
      return ident
    }
  }
  return null
}

function findExportedExtensionTable(
  masked: string,
  topReturn: ReturnType<typeof findLastTopLevelReturn>,
  moduleIdent: string | null,
): { openIdx: number; closeIdx: number } | null {
  if (
    topReturn &&
    (topReturn.kind === "extCall" || topReturn.kind === "table") &&
    topReturn.tableOpenIdx !== undefined &&
    topReturn.tableCloseIdx !== undefined
  ) {
    return { openIdx: topReturn.tableOpenIdx, closeIdx: topReturn.tableCloseIdx }
  }
  if (moduleIdent) {
    const declRe = new RegExp(
      `\\blocal\\s+${moduleIdent}\\s*=\\s*(?:Extension\\.(?:extend|define|create)\\s*(?:\\(\\s*)?)?\\{`,
    )
    const dm = declRe.exec(masked)
    if (dm) {
      const openIdx = masked.indexOf("{", dm.index)
      const closeIdx = findMatchingBraceInMasked(masked, openIdx)
      if (closeIdx > openIdx) return { openIdx, closeIdx }
    }
  }
  const anyExt = /\bExtension\.(?:extend|define|create)\s*(?:\(\s*)?\{/.exec(masked)
  if (anyExt) {
    const openIdx = masked.indexOf("{", anyExt.index)
    const closeIdx = findMatchingBraceInMasked(masked, openIdx)
    if (closeIdx > openIdx) return { openIdx, closeIdx }
  }
  return null
}

type ExistingLifecycleMethodMatch = {
  insertAt: number
  params: string[]
  isColon: boolean
  headerIndent: string
}

function parseLuaParamList(rawParams: string): string[] {
  return rawParams
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
}

function findExistingLifecycleMethod(
  src: string,
  masked: string,
  methodName: string,
  topReturn: ReturnType<typeof findLastTopLevelReturn>,
  moduleIdent: string | null,
  exportedTable: { openIdx: number; closeIdx: number } | null,
): ExistingLifecycleMethodMatch | null {
  if (moduleIdent) {
    const modMethodRe = new RegExp(
      `\\bfunction\\s+${moduleIdent}\\s*([:.])\\s*${methodName}\\s*\\(([^)]*)\\)|\\b${moduleIdent}\\s*\\.\\s*${methodName}\\s*=\\s*function\\s*\\(([^)]*)\\)`,
      "g",
    )
    let lastMatch: ExistingLifecycleMethodMatch | null = null
    let m: RegExpExecArray | null
    while ((m = modMethodRe.exec(masked)) !== null) {
      if (computeLuaBlockDepth(masked.slice(0, m.index)) !== 0) continue
      const prev = prevNonWhitespaceChar(masked, m.index)
      if (prev === "." || prev === ":") continue
      const isColon = m[1] === ":"
      const rawParams = m[1] ? (m[2] ?? "") : (m[3] ?? "")
      lastMatch = {
        insertAt: m.index + m[0].length,
        params: parseLuaParamList(rawParams),
        isColon,
        headerIndent: getLineLeadingIndent(src, m.index),
      }
    }
    if (lastMatch) return lastMatch
  }
  if (exportedTable) {
    const tableFieldRe = new RegExp(`\\b${methodName}\\s*=\\s*function\\s*\\(([^)]*)\\)`, "g")
    const tableSlice = masked.slice(exportedTable.openIdx, exportedTable.closeIdx)
    let lastFieldMatch: ExistingLifecycleMethodMatch | null = null
    let m: RegExpExecArray | null
    while ((m = tableFieldRe.exec(tableSlice)) !== null) {
      const prefix = tableSlice.slice(0, m.index)
      let braceDepth = 0
      for (let i = 0; i < prefix.length; i += 1) {
        const ch = prefix[i]
        if (ch === "{") braceDepth += 1
        else if (ch === "}") braceDepth -= 1
      }
      if (braceDepth !== 1) continue
      // Reject nested assignments inside another table method body (e.g. `cb.ready = function()`).
      if (computeLuaBlockDepth(prefix) !== 0) continue
      const prev = prevNonWhitespaceChar(tableSlice, m.index)
      if (prev !== "{" && prev !== "," && prev !== ";") continue
      const absIdx = exportedTable.openIdx + m.index
      lastFieldMatch = {
        insertAt: absIdx + m[0].length,
        params: parseLuaParamList(m[1] ?? ""),
        isColon: false,
        headerIndent: getLineLeadingIndent(src, absIdx),
      }
    }
    if (lastFieldMatch) return lastFieldMatch
  }
  if (!topReturn && !moduleIdent) {
    const anyRe = new RegExp(
      `\\bfunction\\s+[A-Za-z_][A-Za-z0-9_]*\\s*([:.])\\s*${methodName}\\s*\\(([^)]*)\\)|\\b${methodName}\\s*=\\s*function\\s*\\(([^)]*)\\)`,
      "g",
    )
    let lastAnyMatch: ExistingLifecycleMethodMatch | null = null
    let m: RegExpExecArray | null
    while ((m = anyRe.exec(masked)) !== null) {
      if (computeLuaBlockDepth(masked.slice(0, m.index)) !== 0) continue
      const prev = prevNonWhitespaceChar(masked, m.index)
      if (prev === "." || prev === ":") continue
      const isColon = m[1] === ":"
      const rawParams = m[1] ? (m[2] ?? "") : (m[3] ?? "")
      lastAnyMatch = {
        insertAt: m.index + m[0].length,
        params: parseLuaParamList(rawParams),
        isColon,
        headerIndent: getLineLeadingIndent(src, m.index),
      }
    }
    if (lastAnyMatch) return lastAnyMatch
  }
  return null
}

function dedentLuaBlock(rawBody: string): string {
  const lines = rawBody.replace(/^\r?\n/, "").replace(/\r?\n$/, "").split(/\r?\n/)
  while (lines.length > 0 && !lines[0]!.trim()) lines.shift()
  while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop()
  if (lines.length === 0) return ""
  let minIndent = Number.POSITIVE_INFINITY
  for (const line of lines) {
    if (!line.trim()) continue
    const indent = line.match(/^[ \t]*/)?.[0].length ?? 0
    if (indent < minIndent) minIndent = indent
  }
  if (!Number.isFinite(minIndent) || minIndent <= 0) return lines.join("\n")
  return lines.map((line) => (line.trim() ? line.slice(minIndent) : "")).join("\n")
}

function remapLifecycleBodyParams(
  body: string,
  snippetParams: readonly string[],
  targetParams: readonly string[],
  targetIsColon: boolean,
): string {
  if (!body) return body
  const isIdent = (s: string | undefined): s is string =>
    typeof s === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(s)
  const snippetHasReceiver = snippetParams[0] === "self"
  const snippetPositional = snippetHasReceiver ? snippetParams.slice(1) : [...snippetParams]
  const targetReceiver = targetIsColon ? "self" : targetParams[0]
  const targetPositional = targetIsColon ? [...targetParams] : targetParams.slice(1)

  const renameMap = new Map<string, string>()
  if (snippetHasReceiver && isIdent(targetReceiver) && targetReceiver !== "self") {
    renameMap.set("self", targetReceiver)
  }
  for (let i = 0; i < snippetPositional.length; i += 1) {
    const srcName = snippetPositional[i]
    const dstName = targetPositional[i]
    if (isIdent(srcName) && isIdent(dstName) && srcName !== dstName) {
      renameMap.set(srcName, dstName)
    }
  }
  if (renameMap.size === 0) return body

  const maskedBody = maskLuaCommentsAndStrings(body)
  const identRe = /[A-Za-z_][A-Za-z0-9_]*/g
  let out = ""
  let cursor = 0
  let m: RegExpExecArray | null
  while ((m = identRe.exec(maskedBody)) !== null) {
    const token = m[0]
    const replacement = renameMap.get(token)
    if (!replacement) continue
    const start = m.index
    const end = start + token.length
    const prev = prevNonWhitespaceChar(maskedBody, start)
    if (prev === "." || prev === ":") continue
    // Do not rename table-constructor field keys like `{ name = ... }`.
    let j = end
    while (j < maskedBody.length && (maskedBody[j] === " " || maskedBody[j] === "\t")) j += 1
    if (maskedBody[j] === "=" && maskedBody[j + 1] !== "=") continue
    out += body.slice(cursor, start) + replacement
    cursor = end
  }
  return cursor === 0 ? body : out + body.slice(cursor)
}

function parseSingleLifecycleMethodEntry(cleanSnippet: string): {
  methodName: string
  rawParams: string
  body: string
} | null {
  const m =
    /^(created|mounted|ready|update|destroy|on_enable|on_disable|on_property_changed|onEnable|onDisable|onPropertyChanged)\s*=\s*function\s*\(([^)]*)\)([\s\S]*)\bend\s*,?$/.exec(
      cleanSnippet,
    )
  if (!m?.[1]) return null
  const rawBody = m[3] ?? ""
  const maskedBody = maskLuaCommentsAndStrings(rawBody)
  const tokenRe = /\b(?:function|if|do|repeat|end|until)\b/g
  let depth = 0
  let tok: RegExpExecArray | null
  while ((tok = tokenRe.exec(maskedBody)) !== null) {
    const word = tok[0]
    if (word === "end" || word === "until") {
      depth -= 1
      if (depth < 0) return null
    } else {
      depth += 1
    }
  }
  if (depth !== 0) return null
  return {
    methodName: m[1],
    rawParams: (m[2] ?? "").trim(),
    body: dedentLuaBlock(rawBody),
  }
}

function insertIntoTableLiteral(
  src: string,
  span: { openIdx: number; closeIdx: number },
  entryText: string,
): string {
  const rawInner = src.slice(span.openIdx + 1, span.closeIdx)
  if (!rawInner.trim()) {
    return `${src.slice(0, span.openIdx + 1)}\n  ${entryText}\n${src.slice(span.closeIdx)}`
  }
  const insertPos = Math.min(span.closeIdx, advancePastTrailingLineComment(src, span.openIdx + 1))
  const afterOpen = src.slice(insertPos)
  const needsSepNewline = !/^\r?\n/.test(afterOpen)
  return `${src.slice(0, insertPos)}\n  ${entryText}${needsSepNewline ? "\n  " : ""}${afterOpen}`
}

/**
 * Inserts a Lua 5.4 property descriptor or runtime statement snippet into an Extension script
 * without corrupting `$` tokens, matching commented-out keywords, injecting into helper tables,
 * or placing code after a top-level `return`.
 */
export function insertLuaSnippetSmart(
  currentCode: string,
  snippetCode: string,
  kind: "property" | "statement",
  commentLabel?: string,
): string {
  const cleanSnippet = snippetCode.trim()
  if (!cleanSnippet) return currentCode

  const trimmed = currentCode.trim()
  if (!trimmed) {
    if (kind === "property") {
      const propLine = `${cleanSnippet.replace(/,\s*$/, "")},`.replace(/\n/g, "\n  ")
      return `local Demo = {\n  ${propLine}\n}\n\nfunction Demo:mounted()\n  console.log("脚本已加载")\nend\n\nreturn Demo`
    }
    const body = commentLabel ? `-- ${commentLabel}\n${cleanSnippet}` : cleanSnippet
    return `local Demo = {}\n\nfunction Demo:mounted()\n  ${body.replace(/\n/g, "\n  ")}\nend\n\nreturn Demo`
  }

  const masked = maskLuaCommentsAndStrings(currentCode)
  const topReturn = findLastTopLevelReturn(masked)
  const moduleIdent =
    topReturn?.kind === "ident" && topReturn.ident
      ? topReturn.ident
      : !topReturn
        ? inferModuleIdentWithoutReturn(masked)
        : null
  const exportedTable = findExportedExtensionTable(masked, topReturn, moduleIdent)

  if (kind === "property") {
    const lifecycleEntry = parseSingleLifecycleMethodEntry(cleanSnippet)
    if (lifecycleEntry) {
      const existingMethod = findExistingLifecycleMethod(
        currentCode,
        masked,
        lifecycleEntry.methodName,
        topReturn,
        moduleIdent,
        exportedTable,
      )
      if (existingMethod) {
        if (!lifecycleEntry.body) return currentCode
        const snippetParams = parseLuaParamList(lifecycleEntry.rawParams)
        const mappedBody = remapLifecycleBodyParams(
          lifecycleEntry.body,
          snippetParams,
          existingMethod.params,
          existingMethod.isColon,
        )
        const bodyIndent = `${existingMethod.headerIndent}  `
        const indentedBody = mappedBody.replace(/\n/g, `\n${bodyIndent}`)
        const insertAt = advancePastTrailingLineComment(currentCode, existingMethod.insertAt)
        const after = currentCode.slice(insertAt)
        const needsTrailingNewline = !/^\r?\n/.test(after)
        return `${currentCode.slice(0, insertAt)}\n${bodyIndent}${indentedBody}${needsTrailingNewline ? "\n" : ""}${after}`
      }
      if (moduleIdent) {
        const paramList = parseLuaParamList(lifecycleEntry.rawParams)
        const usesColon = paramList[0] === "self"
        const header = usesColon
          ? `function ${moduleIdent}:${lifecycleEntry.methodName}(${paramList.slice(1).join(", ")})`
          : `function ${moduleIdent}.${lifecycleEntry.methodName}(${paramList.join(", ")})`
        const methodBlock = lifecycleEntry.body
          ? `${header}\n  ${lifecycleEntry.body.replace(/\n/g, "\n  ")}\nend`
          : `${header}\nend`
        if (topReturn) {
          const before = currentCode.slice(0, topReturn.index)
          const sep =
            before.endsWith("\n\n") || !before.trim() ? "" : before.endsWith("\n") ? "\n" : "\n\n"
          return `${before}${sep}${methodBlock}\n\n${currentCode.slice(topReturn.index)}`
        }
        return `${currentCode.trimEnd()}\n\n${methodBlock}\n`
      }
    }

    const propLine = `${cleanSnippet.replace(/,\s*$/, "")},`.replace(/\n/g, "\n  ")
    if (exportedTable) {
      return insertIntoTableLiteral(currentCode, exportedTable, propLine)
    }
    // Fallback for scripts without an Extension table: declare a local variable without trailing comma
    const propDecl = `local ${cleanSnippet.replace(/,\s*$/, "")}`
    if (topReturn) {
      return `${currentCode.slice(0, topReturn.index)}${propDecl}\n\n${currentCode.slice(topReturn.index)}`
    }
    return `${propDecl}\n\n${currentCode}`
  }

  const stmtBlock = commentLabel ? `-- ${commentLabel}\n${cleanSnippet}` : cleanSnippet
  const indented = stmtBlock.replace(/\n/g, "\n  ")

  // 1. Insert into existing `mounted()` callback (matched on comment/string-masked source)
  const mountedMatch = findExistingLifecycleMethod(
    currentCode,
    masked,
    "mounted",
    topReturn,
    moduleIdent,
    exportedTable,
  )
  if (mountedMatch) {
    const bodyIndent = `${mountedMatch.headerIndent}  `
    const bodyText = stmtBlock.replace(/\n/g, `\n${bodyIndent}`)
    const insertAt = advancePastTrailingLineComment(currentCode, mountedMatch.insertAt)
    const after = currentCode.slice(insertAt)
    const needsTrailingNewline = !/^\r?\n/.test(after)
    return `${currentCode.slice(0, insertAt)}\n${bodyIndent}${bodyText}${needsTrailingNewline ? "\n" : ""}${after}`
  }

  // 2. Synthesize `function <Module>:mounted()` right before `return <Module>` (or at end if missing `return`)
  if (moduleIdent) {
    const methodBlock = `function ${moduleIdent}:mounted()\n  ${indented}\nend`
    if (topReturn) {
      const before = currentCode.slice(0, topReturn.index)
      const sep =
        before.endsWith("\n\n") || !before.trim() ? "" : before.endsWith("\n") ? "\n" : "\n\n"
      return `${before}${sep}${methodBlock}\n\n${currentCode.slice(topReturn.index)}`
    }
    return `${currentCode.trimEnd()}\n\n${methodBlock}\n`
  }

  // 3. Synthesize `mounted = function(self) ... end,` inside returned `Extension.define({...})` or `return {...}`
  if (exportedTable) {
    const methodBody = stmtBlock.replace(/\n/g, "\n    ")
    const entryText = `mounted = function(self)\n    ${methodBody}\n  end,`
    return insertIntoTableLiteral(currentCode, exportedTable, entryText)
  }

  // 4. Insert before any other top-level `return` (never after `return`, which is a Lua syntax error)
  if (topReturn) {
    const before = currentCode.slice(0, topReturn.index)
    const sep = before.endsWith("\n\n") || !before.trim() ? "" : before.endsWith("\n") ? "\n" : "\n\n"
    return `${before}${sep}${stmtBlock}\n\n${currentCode.slice(topReturn.index)}`
  }

  return `${currentCode.trimEnd()}\n\n${stmtBlock}\n`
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

export const DEFAULT_LUA54_EXTENSION_TEMPLATE = `-- 标准 Lua 5.4 跨端沙箱脚本（Extension 生命周期模板）
-- 组件开发教程 https://www.shanhaibi.com/docs/v1/lpm4t547so6rp0vs/
-- 更多设置项请看教程 https://www.shanhaibi.com/docs/v1/lsr5n1dmndqtxwgm/
local Demo = {}

--- 生命周期函数：组件开始载入
function Demo:mounted()
end

--- 生命周期函数：当前二开所处看板加载完成
function Demo:ready()
end

--- 生命周期函数：会在 ready() 后按帧间隔调用（启用开关开启时执行）
function Demo:update(dt)
end

--- 生命周期函数：组件销毁时调用，一般在此处清空监听事件
function Demo:destroy()
end

return Demo`

export const OFFICIAL_LUA54_SCRIPT_TEMPLATES: readonly OfficialDevScriptTemplate[] = [
  {
    id: "lua54-cesium-camera-env",
    name: "[Lua 5.4] Cesium 地理视口定位与光影桥接",
    category: "3D 孪生",
    description: "通过 get_mounted_instance() 调用 Cesium 视角飞行",
    hook: "mounted",
    code: `-- 标准 Lua 5.4：通过 get_mounted_instance() 获取 Cesium / viewer 兼容桥接（无外网 CDN 依赖）
local CesiumSample = {}

function CesiumSample:mounted()
  local inst = self.element:get_mounted_instance()
  if not inst or not inst.viewer then return end
  local dest = inst.Cesium.Cartesian3.fromDegrees(116.3974, 39.9087, 350)
  inst.viewer.camera:fly_to({
    destination = dest,
    duration = 1.2,
  })
end

return CesiumSample`,
  },
  {
    id: "lua54-iot-alarm-linkage",
    name: "[Lua 5.4] IoT 温度阈值告警与状态联动",
    category: "3D 孪生",
    description: "降频批处理 IoT 遥测并自动切换告警状态",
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
    category: "3D 孪生",
    description: "使用 twin.patch_node 驱动平滑设备旋转动画",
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
    category: "3D 孪生",
    description: "响应 3D 节点点击并飞向预设机位",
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
  {
    id: "lua54-ext-lifecycle",
    name: "[Lua 5.4] Extension 生命周期",
    category: "入门基础",
    description: "created / mounted / ready / update / destroy 完整示例",
    hook: "mounted",
    code: `-- 标准 Lua 5.4：Extension 完整生命周期（created / mounted / ready / update / destroy）
local ExtensionSample = {}

function ExtensionSample:created()
  self._ticks = 0
  console.log("created: 不依赖宿主挂载的初始化")
end

function ExtensionSample:mounted()
  console.log("mounted: 宿主组件挂载完成 ->", self.element.name)
end

function ExtensionSample:ready()
  console.log("ready: 所有组件挂载完毕，所属项目 ->", self.project.name)
end

function ExtensionSample:update(dt)
  self._ticks = (self._ticks or 0) + 1
  if self._ticks == 1 then
    console.log("update: 启用状态每帧运行 dt=" .. tostring(dt))
  end
end

function ExtensionSample:on_enable()
  console.log("on_enable: 脚本已启用")
end

function ExtensionSample:on_disable()
  console.log("on_disable: 脚本已禁用")
end

function ExtensionSample:destroy()
  self._ticks = 0
  console.log("destroy: 清理内存资源")
end

return ExtensionSample`,
  },
  {
    id: "lua54-ext-custom-props",
    name: "[Lua 5.4] 自定义属性面板与监听变动",
    category: "入门基础",
    description: "声明公开属性自动生成面板控件，并实时响应修改",
    hook: "mounted",
    code: `-- 标准 Lua 5.4：自定义属性面板（自动生成设置项）与 on_property_changed 实时监听
local PropertySample = {
  _secret = 1, -- 下划线开头为私有属性，不生成设置项
  setting = Paragraph.default("山海鲸是一站式可视化平台", { rows = 2, label = "简介" }),
  speed = Decimal.default(10, { min = -180, max = 180, type = "int", step = 1, unit = "度", label = "角度" }),
  sizeMode = Select.default(2, {
    label = "尺寸模式",
    selectChoices = { { value = 2, label = "大" }, { value = 1, label = "小" } },
  }),
  accent = Color.default("#00FF00", { label = "主题色" }),
}

function PropertySample:mounted()
  console.log("初始 setting 值:", self.setting.value)
end

function PropertySample:on_property_changed(property)
  if property == "setting" then
    console.log(self.setting.value)
  elseif property == "speed" then
    console.log("角度变更为:", self.speed.value)
  elseif property == "accent" then
    console.log("颜色变更为:", self.accent.value)
  end
end

return PropertySample`,
  },
  {
    id: "lua54-ext-events",
    name: "[Lua 5.4] 监听鼠标事件并响应",
    category: "入门基础",
    description: "监听 click / mouseenter / mouseleave 并输出调试日志",
    hook: "mounted",
    code: `-- 标准 Lua 5.4：监听 click / mouseenter / mouseleave 鼠标事件
local EventSample = {}

function EventSample:mounted()
  self.element:add_event_listener("click", function(ev)
    console.log("按钮被点击", ev)
  end)
  self.element:add_event_listener("mouseenter", function()
    console.log("鼠标移入组件")
  end)
  self.element:add_event_listener("mouseleave", function()
    console.log("鼠标移出组件")
  end)
end

return EventSample`,
  },
  {
    id: "lua54-ext-echarts",
    name: "[Lua 5.4] ECharts 组件从 0 开发",
    category: "图表与数据",
    description: "通过 get_mounted_instance():set_option 自定义 ECharts 图表",
    hook: "mounted",
    code: `-- 标准 Lua 5.4：通过 get_mounted_instance():set_option 从 0 构建 ECharts 图表
local EchartsSample = {}

function EchartsSample:mounted()
  local echarts = self.element:get_mounted_instance()
  local option = {
    xAxis = {
      type = "category",
      boundaryGap = false,
    },
    yAxis = {
      type = "value",
      boundaryGap = { 0, "30%" },
    },
    visualMap = {
      type = "piecewise",
      show = false,
      dimension = 0,
      seriesIndex = 0,
      pieces = {
        { gt = 1, lt = 3, color = "rgba(0, 0, 180, 0.4)" },
        { gt = 5, lt = 7, color = "rgba(0, 0, 180, 0.4)" },
      },
    },
    series = {
      {
        type = "line",
        smooth = 0.6,
        symbol = "none",
        lineStyle = {
          color = "#5470C6",
          width = 5,
        },
        markLine = {
          symbol = { "none", "none" },
          label = { show = false },
          data = { { xAxis = 1 }, { xAxis = 3 }, { xAxis = 5 }, { xAxis = 7 } },
        },
        areaStyle = {},
        data = {
          { "2019-10-10", 200 },
          { "2019-10-11", 560 },
          { "2019-10-12", 750 },
          { "2019-10-13", 580 },
          { "2019-10-14", 250 },
          { "2019-10-15", 300 },
          { "2019-10-16", 450 },
          { "2019-10-17", 300 },
          { "2019-10-18", 100 },
        },
      },
    },
  }
  echarts:set_option(option)
end

return EchartsSample`,
  },
  {
    id: "lua54-ext-data-linkage",
    name: "[Lua 5.4] 数据读取、监听与筛选联动",
    category: "图表与数据",
    description: "绑定 Field 字段读取数据、监听变更并触发筛选联动",
    hook: "mounted",
    code: `-- 标准 Lua 5.4：二开数据字段读取、option-changed/data-changed 监听与多条件联动
local DataSample = {
  setting = Field.default({ maxFields = 3, label = "分析字段" }),
  _linkageApplied = false,
}

function DataSample:mounted()
  self.setting:read_data(function(data)
    console.log("data", data)
  end, {
    dataFormat = "object",
    callbackOnDataChanged = true,
  })

  -- 先 get_option 注册监听路径，再监听 option-changed
  local _ = self.element:get_option({ "axis-fields" })
  self.element:add_event_listener("option-changed", function(ev)
    if Paths.equals(ev.paths, { "axis-fields" }) then
      local data = self.element:read_data_async({ "axis-fields" }, { dataFormat = "object" }):await()
      console.log("字段设置变化:", data)
    end
  end)

  self.element:add_event_listener("click", function()
    if not self._linkageApplied then
      self.element:apply_linkage({ name = "地区", value = "华北" })
    else
      self.element:withdraw_linkage()
    end
    self._linkageApplied = not self._linkageApplied
  end)
end

return DataSample`,
  },
  {
    id: "lua54-ext-fetch-url",
    name: "[Lua 5.4] 请求外部 URL (fetch)",
    category: "交互与网络",
    description: "点击组件异步请求 HTTP 接口并解析 JSON 响应",
    hook: "mounted",
    code: `-- 标准 Lua 5.4：使用 fetch 异步请求外部 URL（GET / POST，自动拦截 CORS 错误提示）
local FetchSample = {}

function FetchSample:mounted()
  self.element:add_event_listener("click", function()
    local res, err = fetch("http://www.example.com/get"):await()
    if err or not res or not res.ok then
      console.error("请求失败（若为跨域请检查 Access-Control-Allow-Origin）:", err or (res and res.status))
      return
    end
    local data = res:json()
    console.log("GET 响应:", data)
  end)
end

return FetchSample`,
  },
  {
    id: "lua54-ext-iframe-bridge",
    name: "[Lua 5.4] iFrame 嵌入双向通信",
    category: "交互与网络",
    description: "通过 self.iframe 与内嵌网页及大屏组件双向收发消息",
    hook: "mounted",
    code: `-- 标准 Lua 5.4：iFrame 组件与山海鲸按钮/多行文本双向通信
local IframeBridgeSample = {
  redButton = Element.empty({ label = "红按钮" }),
  greenButton = Element.empty({ label = "绿按钮" }),
  infoBox = Element.empty({ label = "消息输出框" }),
}

function IframeBridgeSample:mounted()
  self.iframe:on_message(function(ev)
    local msg = type(ev.data) == "table" and ev.data.msg or ev.data
    if msg then
      local line = "收到iframe发送的消息：" .. tostring(msg)
      local text = self.infoBox:get_option("text")
      self.infoBox:set_option("text", (text and text ~= "") and (text .. "\\n" .. line) or line)
    end
  end)

  self.redButton:add_event_listener("click", function()
    self.iframe:post_message({ msg = "点击了红按钮" }, "*")
  end)

  self.greenButton:add_event_listener("click", function()
    self.iframe:post_message({ msg = "点击了绿按钮" }, "*")
  end)
end

return IframeBridgeSample`,
  },
  {
    id: "lua54-ext-advanced",
    name: "[Lua 5.4] 进阶：父子节点/类间通信/3D克隆删除",
    category: "交互与网络",
    description: "父子节点遍历、跨组件脚本调用与动态 clone/remove",
    hook: "mounted",
    code: `-- 标准 Lua 5.4：进阶 API（get_children / get_parent / get_extension_instance / clone / remove）
local AdvancedSample = {
  targetEl = Element.empty({ label = "目标组件" }),
  _clones = {},
}

function AdvancedSample:ready()
  local children = self.element:get_children()
  local parent = self.element:get_parent()
  console.log("子节点数:", #children, "父组件:", parent.name)

  if not self.targetEl:is_empty() then
    local ext = self.targetEl:get_extension_instance()
    if ext and type(ext.get_value) == "function" then
      console.log("跨类调用结果:", ext.get_value())
    end
    local cloned = self.targetEl:clone("动态克隆实例"):await()
    if cloned and not cloned:is_empty() then
      table.insert(self._clones, cloned)
    end
  end
end

function AdvancedSample:destroy()
  for _, c in ipairs(self._clones or {}) do
    c:remove()
  end
  self._clones = {}
end

return AdvancedSample`,
  },
]
