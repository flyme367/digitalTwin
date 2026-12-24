/**
 * Chinese / English copy for the canvas loading indicator, chosen by the
 * viewer's time zone (Chinese for mainland China, Hong Kong, Macau and
 * Taiwan; English everywhere else).
 *
 * Shared by the editor. The standalone publish runtime (`publish/site/main.js`)
 * keeps a plain-JS copy so it does not depend on a newer `charts.js` export;
 * `canvasLoadingUi.test.ts` checks the two stay identical.
 */

export type LoaderLocale = "zh" | "en"

export type LoaderStage = "opening" | "checking" | "downloading" | "building"

export type LoaderText = {
  /** Caption per real loading milestone. */
  stages: Record<LoaderStage, string>
  /** Caption before the first milestone is known. */
  idle: string
  /** Caption while waiting for the user to pick a 3D display mode. */
  paused: string
  /** Accessible label for the whole indicator. */
  ariaCanvas: string
  /** Accessible label while waiting for the display-mode choice. */
  ariaPaused: string
  /** Accessible label while the project itself is loading. */
  ariaProject: string
}

export const LOADER_TEXT: Readonly<Record<LoaderLocale, LoaderText>> = {
  zh: {
    stages: {
      opening: "正在打开项目",
      checking: "正在检查设备",
      downloading: "正在下载资源",
      building: "正在搭建场景",
    },
    idle: "正在加载",
    paused: "请选择显示模式",
    ariaCanvas: "正在加载数字孪生画布",
    ariaPaused: "等待选择三维渲染模式",
    ariaProject: "正在加载项目",
  },
  en: {
    stages: {
      opening: "Opening project",
      checking: "Checking your device",
      downloading: "Downloading resources",
      building: "Building the scene",
    },
    idle: "Loading",
    paused: "Choose a display mode",
    ariaCanvas: "Loading digital twin canvas",
    ariaPaused: "Waiting for display mode selection",
    ariaProject: "Loading project",
  },
}

/** IANA zones (including legacy aliases) that get Chinese copy. */
const CHINESE_TIME_ZONES: ReadonlySet<string> = new Set([
  // Mainland China
  "Asia/Shanghai",
  "Asia/Chongqing",
  "Asia/Chungking",
  "Asia/Harbin",
  "Asia/Urumqi",
  "Asia/Kashgar",
  "PRC",
  // Hong Kong
  "Asia/Hong_Kong",
  "Hongkong",
  // Macau
  "Asia/Macau",
  "Asia/Macao",
  // Taiwan
  "Asia/Taipei",
  "ROC",
])

/** Returns the viewer's IANA time zone, or `undefined` if unavailable. */
function currentTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

/**
 * Picks the loader language from a time zone. Defaults to the viewer's own
 * zone; an unknown zone falls back to English.
 */
export function resolveLoaderLocale(timeZone: string | undefined = currentTimeZone()): LoaderLocale {
  return timeZone !== undefined && CHINESE_TIME_ZONES.has(timeZone) ? "zh" : "en"
}

let cachedLocale: LoaderLocale | undefined

/** The viewer's loader language, resolved once per page load. */
export function viewerLoaderLocale(): LoaderLocale {
  cachedLocale ??= resolveLoaderLocale()
  return cachedLocale
}

const BYTES_PER_MIB = 1024 * 1024
const SMALL_BYTES_THRESHOLD = BYTES_PER_MIB * 0.05

/**
 * Formats batch byte progress consistently for editor overlays without fabricating
 * unknown or inconsistent totals (e.g. chunked transfer or compressed `Content-Length`).
 */
export function formatAssetProgressBytes(bytesLoaded: number, bytesTotal: number): string {
  if (!Number.isFinite(bytesLoaded)) return ""
  const loaded = bytesLoaded > 0 ? bytesLoaded : 0
  const total = Number.isFinite(bytesTotal) && bytesTotal > 0 ? bytesTotal : 0
  if (total > 0 && total >= loaded) {
    if (total < SMALL_BYTES_THRESHOLD) {
      return loaded > 0 ? " · <0.1 MiB" : ""
    }
    return ` · ${(loaded / BYTES_PER_MIB).toFixed(1)}/${(total / BYTES_PER_MIB).toFixed(1)} MiB`
  }
  if (loaded > 0) {
    return loaded < SMALL_BYTES_THRESHOLD
      ? " · <0.1 MiB"
      : ` · ${(loaded / BYTES_PER_MIB).toFixed(1)} MiB`
  }
  return ""
}
