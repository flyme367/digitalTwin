import { isTrailingSlashDirectoryUrl } from "@/lib/canvasImages"
import { isBlockedTestImageryUrl } from "@/lib/testImageryPolicy"

export const MAX_RASTER_DATA_URI_BYTES = 4 * 1024 * 1024

const RASTER_DATA_IMAGE_PREFIX_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp);base64,/i

export function stripAsciiWhitespaceAndControl(raw: string): string {
  let out = ""
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) continue
    out += raw[i]
  }
  return out
}

export function hasControlCharsOrBackslash(url: string): boolean {
  for (let i = 0; i < url.length; i += 1) {
    const code = url.charCodeAt(i)
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x5c) return true
  }
  return false
}

export function hasUnsafeUriScheme(raw: string): boolean {
  const compact = stripAsciiWhitespaceAndControl(raw).toLowerCase()
  return (
    compact.startsWith("javascript:") ||
    compact.startsWith("vbscript:") ||
    compact.startsWith("file:") ||
    compact.startsWith("data:text/") ||
    compact.startsWith("data:application/javascript") ||
    compact.startsWith("data:image/svg")
  )
}

export function isBuiltinSchemeUri(url: string): boolean {
  return /^builtin:/i.test(url)
}

export function isRelativeEngineResourcePrefix(url: string): boolean {
  return /^resources\//i.test(url) || /^[0-9a-f]{8}\/city-builder\/static\//i.test(url)
}

/**
 * Validates a raster `data:image/` URI against the exact cross-stack parity spec:
 * non-empty, `<= 4 MiB`, no control chars/whitespace padding, exact `;base64,` prefix for
 * `{png,jpeg,jpg,webp,gif,avif,bmp}`, and O(N) RFC 4648 padded base64 body (`len >= 4`,
 * `len % 4 === 0`, `[A-Za-z0-9+/]` with at most 2 trailing `=`).
 */
export function isSafeDataImageUri(url: string): boolean {
  if (typeof url !== "string" || url.length === 0 || url.length > MAX_RASTER_DATA_URI_BYTES) {
    return false
  }
  if (url !== url.trim() || hasControlCharsOrBackslash(url)) {
    return false
  }
  const prefixMatch = RASTER_DATA_IMAGE_PREFIX_RE.exec(url)
  if (!prefixMatch) {
    return false
  }
  const payload = url.slice(prefixMatch[0].length)
  if (payload.length < 4 || payload.length % 4 !== 0) {
    return false
  }
  let padCount = 0
  for (let i = 0; i < payload.length; i += 1) {
    const code = payload.charCodeAt(i)
    if (code === 0x3d) {
      padCount += 1
      if (padCount > 2) return false
    } else {
      if (padCount > 0) return false
      const isB64 =
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        (code >= 0x30 && code <= 0x39) ||
        code === 0x2b ||
        code === 0x2f
      if (!isB64) return false
    }
  }
  return true
}

export function isSafeHttpAuthority(authority: string): boolean {
  if (!authority || /\s/.test(authority) || /%2f|%5c/i.test(authority)) return false
  for (let i = 0; i < authority.length; i += 1) {
    const code = authority.charCodeAt(i)
    if (
      code <= 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x5c ||
      code === 0x2f ||
      code === 0x3f ||
      code === 0x23
    ) {
      return false
    }
  }

  let hostPort = authority
  const atIdx = authority.lastIndexOf("@")
  if (atIdx >= 0) {
    const userinfo = authority.slice(0, atIdx)
    hostPort = authority.slice(atIdx + 1)
    if (!userinfo || !hostPort) return false
  }

  let host = ""
  if (hostPort.startsWith("[")) {
    const closeIdx = hostPort.indexOf("]")
    if (closeIdx <= 1) return false
    const inner = hostPort.slice(1, closeIdx)
    if (inner.includes("[")) return false
    const rest = hostPort.slice(closeIdx + 1)
    if (rest.length > 0) {
      if (!rest.startsWith(":")) return false
      if (!/^\d+$/.test(rest.slice(1))) return false
    }
    host = inner
  } else {
    if (hostPort.includes("[") || hostPort.includes("]")) return false
    const colonIdx = hostPort.indexOf(":")
    if (colonIdx >= 0) {
      host = hostPort.slice(0, colonIdx)
      if (!/^\d+$/.test(hostPort.slice(colonIdx + 1))) return false
    } else {
      host = hostPort
    }
  }

  const decodedHost = host.replace(/%2e/gi, ".")
  if (
    !decodedHost ||
    decodedHost === "." ||
    decodedHost === ".." ||
    decodedHost.startsWith(".") ||
    decodedHost.endsWith(".") ||
    decodedHost.includes("..")
  ) {
    return false
  }
  return true
}

export function hasTraversalSegments(path: string, rejectEmpty: boolean): boolean {
  if (!path) return false
  const base = path.split(/[?#]/)[0] ?? ""
  if (!base) return false
  if (base.includes("\\") || /%5c/i.test(base)) return true
  return base.split(/\/|%2f/i).some((seg) => {
    const normalized = seg.replace(/%2e/gi, ".")
    return (rejectEmpty && !normalized) || normalized === "." || normalized === ".."
  })
}

export function hasEncodedOrLiteralTraversal(url: string): boolean {
  const clean = url.split(/[?#]/)[0] ?? ""
  if (!clean) return false
  if (clean.includes("\\") || /%5c/i.test(clean)) return true
  if (/^data:/i.test(clean)) return false
  if (/^(?:https?|rtsp|rtmp):\/\//i.test(clean)) {
    const afterScheme = clean.slice(clean.indexOf("://") + 3)
    if (!afterScheme) return true
    const slashIdx = afterScheme.indexOf("/")
    if (slashIdx >= 0) {
      const authority = afterScheme.slice(0, slashIdx)
      const path = afterScheme.slice(slashIdx + 1)
      return !isSafeHttpAuthority(authority) || hasTraversalSegments(path, false)
    }
    return !isSafeHttpAuthority(afterScheme)
  }
  if (clean.startsWith("/")) {
    if (clean.startsWith("//") || /^\/%2f/i.test(clean)) return true
    return hasTraversalSegments(clean.slice(1), false)
  }
  return hasTraversalSegments(clean, false)
}

export function hasUnsafeRelativeSegments(path: string): boolean {
  const clean = path.split(/[?#]/)[0] ?? ""
  if (!clean || clean.includes("\\") || /%5c/i.test(clean)) return true
  return hasTraversalSegments(clean, true)
}

export function isValidBuiltinEngineUri(url: string): boolean {
  if (!/^builtin:\/\//i.test(url)) return false
  if (hasControlCharsOrBackslash(url) || url !== url.trim()) return false
  const slug = url.slice("builtin://".length)
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(slug)) return false
  return !slug.split("/").some((seg) => !seg || seg === "." || seg === "..")
}

export function isBuiltinEngineResourceUri(url: string): boolean {
  if (isValidBuiltinEngineUri(url)) return true
  if (hasControlCharsOrBackslash(url) || url !== url.trim()) return false
  let rest: string | null = null
  if (/^resources\//i.test(url)) {
    rest = url.slice("resources/".length)
  } else if (/^[0-9a-f]{8}\/city-builder\/static\//i.test(url)) {
    rest = url.slice("00000000/city-builder/static/".length)
  }
  if (!rest) return false
  return !hasUnsafeRelativeSegments(rest)
}

/**
 * Matches Rust `twin_v2_codec::is_safe_url` 1:1.
 * Preserves trailing `/` on valid `http(s)://` / root-relative URLs (e.g., `gisTerrain.url`)
 * and configured B7 test-imagery hostnames (e.g., `gisImagery.urlTemplate`) so `DTCD`
 * preserves them for downstream B7 production checks.
 */
export function isSafeWireUrl(raw: string): boolean {
  if (typeof raw !== "string") return false
  if (raw.length === 0) return true
  if (
    raw !== raw.trim() ||
    hasControlCharsOrBackslash(raw) ||
    hasUnsafeUriScheme(raw) ||
    raw.startsWith("//")
  ) {
    return false
  }
  const lower = raw.toLowerCase()
  if (lower.startsWith("builtin://")) {
    return isValidBuiltinEngineUri(raw)
  }
  if (lower.startsWith("https://") || lower.startsWith("http://")) {
    const schemeLen = lower.startsWith("https://") ? 8 : 7
    const afterScheme = raw.slice(schemeLen)
    const beforeQf = afterScheme.split(/[?#]/)[0] ?? ""
    if (!beforeQf) return false
    const slashIdx = beforeQf.indexOf("/")
    if (slashIdx >= 0) {
      const authority = beforeQf.slice(0, slashIdx)
      const path = beforeQf.slice(slashIdx + 1)
      return isSafeHttpAuthority(authority) && !hasTraversalSegments(path, false)
    }
    return isSafeHttpAuthority(beforeQf)
  }
  if (lower.startsWith("data:image/")) {
    return isSafeDataImageUri(raw)
  }
  if (lower.startsWith("dt-media://")) {
    const id = raw.slice(11)
    return id.length > 0 && id !== "." && id !== ".." && /^[A-Za-z0-9._-]+$/.test(id)
  }
  if (lower.startsWith("blob:") || lower.startsWith("dtmedia:")) {
    return true
  }
  if (raw.startsWith("/")) {
    const clean = raw.split(/[?#]/)[0] ?? ""
    const rest = clean.slice(1)
    return !/^%2f/i.test(rest) && !hasTraversalSegments(rest, false)
  }
  if (raw.startsWith("./")) {
    const clean = raw.split(/[?#]/)[0] ?? ""
    const rest = clean.slice(2)
    return rest.length > 0 && !hasTraversalSegments(rest, true)
  }
  if (raw.startsWith("../")) {
    return false
  }
  return !raw.includes(":") && !hasUnsafeRelativeSegments(raw)
}

export function optSafeWireUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null
  return isSafeWireUrl(raw) ? raw : null
}

/**
 * Validates URLs for media/monitor/Scene3D streams, allowing `rtsp://` and `rtmp://`
 * (including bare `"rtsp://"` / `"rtmp://"` schema default placeholders) with safe authority
 * and no traversal, in addition to everything allowed by `isSafeWireUrl`.
 */
export function isSafeMediaStreamUrl(raw: string): boolean {
  if (typeof raw !== "string") return false
  if (raw.length === 0) return true
  if (
    raw !== raw.trim() ||
    hasControlCharsOrBackslash(raw) ||
    hasUnsafeUriScheme(raw) ||
    raw.startsWith("//")
  ) {
    return false
  }
  const lower = raw.toLowerCase()
  const streamSchemeLen =
    lower.startsWith("rtsp://") || lower.startsWith("rtmp://")
      ? 7
      : lower.startsWith("wss://")
        ? 6
        : lower.startsWith("ws://")
          ? 5
          : 0
  if (streamSchemeLen > 0) {
    const afterScheme = raw.slice(streamSchemeLen)
    if (afterScheme.length === 0) return true
    const beforeQf = afterScheme.split(/[?#]/)[0] ?? ""
    if (!beforeQf) return false
    const slashIdx = beforeQf.indexOf("/")
    if (slashIdx >= 0) {
      const authority = beforeQf.slice(0, slashIdx)
      const path = beforeQf.slice(slashIdx + 1)
      return isSafeHttpAuthority(authority) && !hasTraversalSegments(path, false)
    }
    return isSafeHttpAuthority(beforeQf)
  }
  return isSafeWireUrl(raw)
}

export function optSafeMediaStreamUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null
  return isSafeMediaStreamUrl(raw) ? raw : null
}

export const URL_TEMPLATE_PLACEHOLDER_RE =
  /\{(?:z|x|y|reverseY|quadkey|bbox|s|TileMatrix|TileCol|TileRow|width|height|proj|crs|westDegrees|southDegrees|eastDegrees|northDegrees|westProjected|southProjected|eastProjected|northProjected)\}/i

export function hasUrlTemplatePlaceholders(url: string): boolean {
  return URL_TEMPLATE_PLACEHOLDER_RE.test(url)
}

/**
 * Validates URLs for asset registration (`mediaUrls`, `binaryAssetUrls`) and `sky.*` fields:
 * enforces `isSafeWireUrl` and additionally rejects trailing-slash directory URLs, URL template
 * placeholders, and blocked B7 test-imagery domains.
 */
export function optSafeAssetUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null
  if (
    !isSafeWireUrl(raw) ||
    isTrailingSlashDirectoryUrl(raw) ||
    hasUrlTemplatePlaceholders(raw) ||
    isBlockedTestImageryUrl(raw)
  ) {
    return null
  }
  return raw
}

export function isUrlPropKey(key: string): boolean {
  const k = key.toLowerCase()
  return (
    k === "url" ||
    k === "uri" ||
    k === "src" ||
    k === "href" ||
    k === "path" ||
    k === "warmupfile" ||
    k === "warmup_file" ||
    k.endsWith("url") ||
    k.endsWith("uri") ||
    k.endsWith("src") ||
    k.endsWith("href") ||
    k.endsWith("image") ||
    k.endsWith("img") ||
    k.endsWith("icon") ||
    k.endsWith("logo") ||
    k.endsWith("bg") ||
    k.endsWith("texture") ||
    k.endsWith("video") ||
    k.includes("url")
  )
}

const KIT_SCENE3D_URL_KEYS = new Set([
  "model",
  "imageaddress",
  "image-address",
  "flowmap",
  "density-map",
  "cover-path",
  "preset-avatar",
  "basemapurl",
  "tileurl",
  "mark-gltf-template",
  "shader-warmup-file",
  "grading-texture",
  "alpha-map",
  "albedo-texture",
  "metallic-texture",
  "bump-texture",
  "emissive-texture",
  "lightmap-texture",
  "opacity-texture",
  "ao-texture",
  "particle-texture",
  "passed-texture",
  "unpassed-texture",
  "rough-metal-texture",
  "mark-texture",
  "panorama-texture",
  "panorama-texture-video",
  "panorama-texture-multi",
  "sky-texture",
  "sky-texture-multi",
  "main-element-path",
])

export function isKitScene3dUrlKey(key: string): boolean {
  const k = key.toLowerCase()
  return isUrlPropKey(k) || KIT_SCENE3D_URL_KEYS.has(k)
}

const CHART_TEXTURE_ALLOWLIST_RE =
  /^(?:data-wind:[A-Za-z0-9._-]+|chart-texture:clear|chart-texture:\d+|chart-case:[\da-f]{64}\.webp|chart-case:(?:violet-background|violet-frame|violet-icon|violet-divider))$/

export function isChartTextureOrUrl(raw: string): boolean {
  if (typeof raw !== "string" || raw.length === 0) return false
  if (CHART_TEXTURE_ALLOWLIST_RE.test(raw)) return true
  return isSafeWireUrl(raw)
}
