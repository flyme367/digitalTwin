type DecodedRgbaImage = {
  width: number
  height: number
  rgba: Uint8Array
}

export type ImageSurface = {
  register_image(key: string, rgba: Uint8Array, width: number, height: number): void
  register_external_video?(key: string, video: HTMLVideoElement, premultipliedAlpha: boolean): void
  register_external_bitmap?(key: string, bitmap: ImageBitmap, premultipliedAlpha: boolean): void
}

const MAX_UPLOAD_EDGE = 4096
const MAX_VIDEO_TEXTURE_EDGE = 512
const VIDEO_FRAME_INTERVAL_MS = 42
const VIDEO_TEXTURE_RE = /\.(webm|mp4|mov|m4v|m3u8|flv)(\?.*)?$/i
const SVG_IMAGE_RE = /\.svg(\?.*)?$/i
const URL_TEMPLATE_PLACEHOLDER_RE = /\{(?:z|x|y|reverseY|quadkey|bbox|TileMatrix|TileCol|TileRow)\}/i

const CPU_REQUIRED_PATH_SUBSTRINGS = [
  "/kits/map3d/textures/",
  "/kits/whaletwin/assets/map-realistic-",
  "/kits/whaletwin/assets/map-tech-",
  "/kits/materials/textures/",
  "/kits/panorama/",
] as const

const CPU_REQUIRED_DEM_STEM_RE = /(?:^|[_-])dem$|heightmap/i
const CPU_REQUIRED_LINEAR_STEM_RE =
  /(?:^|[_-])(?:normal|bump|metallic|roughness|flow)$|water[_-]?(?:ripple|bump)/i
const CPU_REQUIRED_MATERIAL_SHORT_STEM_RE = /(?:[_-])(?:n|rm|ao|alpha)$/i

export const BINARY_ASSET_EXT_RE =
  /\.(glb|gltf|fbx|hdr|exr|ktx2|dds|obj|obj3|stl|ply|splat|3dl|cube|bin|geojson|json|shp|mvt|pbf|gml|xml|b3dm|pnts|i3dm|cmpt)(\?.*)?$/i

export const NON_IMAGE_MEDIA_RE =
  /\.(mp4|webm|mov|m4v|m3u8|flv|glb|gltf|fbx|hdr|exr|ktx2|obj|obj3|stl|ply|splat|dds|3dl|cube|bin|geojson|json|shp|mvt|pbf|gml|xml|b3dm|pnts|i3dm|cmpt)(\?.*)?$/i

const BINARY_ASSET_MIMES = new Set([
  "model/gltf-binary",
  "model/gltf+json",
  "model/fbx",
  "model/obj",
  "model/stl",
  "model/ply",
  "model/splat",
  "image/ktx2",
  "image/vnd-ms.dds",
  "image/x-dds",
  "image/vnd.radiance",
  "image/x-hdr",
  "image/x-exr",
  "application/geo+json",
  "application/json",
  "application/x-esri-shape",
  "application/vnd.shp",
  "application/vnd.mapbox-vector-tile",
  "application/x-protobuf",
  "application/gml+xml",
  "application/xml",
  "text/xml",
  "application/x-3dtiles-b3dm",
  "application/x-3dtiles-pnts",
  "application/x-3dtiles-i3dm",
  "application/x-3dtiles-cmpt",
])

const VIDEO_ASSET_MIMES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-flv",
  "application/vnd.apple.mpegurl",
])

const BROWSER_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
  "image/gif",
  "image/bmp",
  "image/avif",
])

const imageDecodeCache = new Map<string, Promise<DecodedRgbaImage>>()
const offlineAssetTypes = new Map<string, string>()

/** Object URLs lack file suffixes. Keep the media type for the life of the local viewer. */
export function offlineAssetUrl(asset: Blob) {
  const url = URL.createObjectURL(asset)
  offlineAssetTypes.set(url, asset.type)
  return {
    url,
    dispose() {
      offlineAssetTypes.delete(url)
      imageDecodeCache.delete(url)
      URL.revokeObjectURL(url)
    },
  }
}

export function extractProjectAssetMime(url: string): string | null {
  const trimmed = url.trim()
  if (!trimmed) return null
  if (trimmed.startsWith("blob:")) return offlineAssetTypes.get(trimmed) ?? null
  let pathname = trimmed.split(/[?#]/)[0] ?? ""
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname
    } catch {
      return null
    }
  }
  const match = /^\/api\/project-assets\/[^/]+\/([^/]+\/[^/]+)\/?$/i.exec(pathname)
  return match ? match[1]!.toLowerCase() : null
}

export function isTrailingSlashDirectoryUrl(url: string): boolean {
  const trimmed = url.trim()
  const cleanPath = trimmed.split(/[?#]/)[0] ?? ""
  return !cleanPath || (!trimmed.startsWith("data:") && cleanPath.endsWith("/"))
}

export function isBinaryAssetUrl(
  url: string,
  opts?: { allowOctetStream?: boolean; allowTextLut?: boolean },
): boolean {
  const trimmed = url.trim()
  if (isTrailingSlashDirectoryUrl(trimmed)) return false
  const cleanPath = trimmed.split(/[?#]/)[0] ?? ""
  if (BINARY_ASSET_EXT_RE.test(cleanPath)) return true
  const mime = extractProjectAssetMime(trimmed)
  if (!mime) return false
  if (BINARY_ASSET_MIMES.has(mime)) return true
  if (opts?.allowOctetStream && mime === "application/octet-stream") return true
  if (opts?.allowTextLut && mime === "text/plain") return true
  return false
}

export function isNonImageMediaUrl(url: string): boolean {
  const trimmed = url.trim()
  const cleanPath = trimmed.split(/[?#]/)[0] ?? ""
  if (NON_IMAGE_MEDIA_RE.test(cleanPath)) return true
  const mime = extractProjectAssetMime(trimmed)
  if (!mime) return false
  return (
    BINARY_ASSET_MIMES.has(mime) ||
    VIDEO_ASSET_MIMES.has(mime) ||
    mime === "application/octet-stream" ||
    mime === "text/plain"
  )
}

export function isBrowserImageProjectAssetUrl(url: string): boolean {
  const mime = extractProjectAssetMime(url)
  return mime !== null && BROWSER_IMAGE_MIMES.has(mime)
}

export function isVideoTextureUrl(url: string): boolean {
  const cleanPath = url.trim().split(/[?#]/)[0] ?? ""
  if (VIDEO_TEXTURE_RE.test(cleanPath)) return true
  const mime = extractProjectAssetMime(url)
  return mime !== null && VIDEO_ASSET_MIMES.has(mime)
}

export function buildAssetProxyFallbackUrl(url: string): string | null {
  const trimmed = url.trim()
  if (!/^https?:\/\//i.test(trimmed)) return null
  if (typeof window !== "undefined" && window.location?.origin) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.origin === window.location.origin) return null
    } catch {
      return null
    }
  }
  return `/api/asset-proxy?url=${encodeURIComponent(trimmed)}`
}

function loadRgbaFromImageSrc(src: string): Promise<DecodedRgbaImage> {
  return new Promise<DecodedRgbaImage>((resolve, reject) => {
    const img = new Image()
    if (!src.startsWith("data:") && !src.startsWith("blob:")) {
      img.crossOrigin = "anonymous"
    }
    img.onload = () => {
      try {
        const naturalW = Math.max(1, img.naturalWidth || img.width)
        const naturalH = Math.max(1, img.naturalHeight || img.height)
        const scale = Math.min(1, MAX_UPLOAD_EDGE / Math.max(naturalW, naturalH))
        const width = Math.max(1, Math.round(naturalW * scale))
        const height = Math.max(1, Math.round(naturalH * scale))
        const offscreen = document.createElement("canvas")
        offscreen.width = width
        offscreen.height = height
        const ctx = offscreen.getContext("2d")
        if (!ctx) {
          reject(new Error("无法创建 2D 纹理解码上下文"))
          return
        }
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = "high"
        ctx.drawImage(img, 0, 0, width, height)
        const data = ctx.getImageData(0, 0, width, height).data
        resolve({
          width,
          height,
          rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        })
      } catch (error) {
        reject(error)
      }
    }
    img.onerror = () => reject(new Error("纹理图片解码失败"))
    img.src = src
  })
}

export function decodeImageToRgba(url: string): Promise<DecodedRgbaImage> {
  const cached = imageDecodeCache.get(url)
  if (cached) return cached

  const pending = loadRgbaFromImageSrc(url)
    .catch((directError: unknown) => {
      const proxyUrl = buildAssetProxyFallbackUrl(url)
      if (!proxyUrl) throw directError
      return loadRgbaFromImageSrc(proxyUrl).catch(() => {
        throw directError
      })
    })
    .catch((error: unknown) => {
      imageDecodeCache.delete(url)
      throw error
    })

  imageDecodeCache.set(url, pending)
  return pending
}

function matchesCpuRequiredImageUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  const lowerRaw = trimmed.toLowerCase()
  if (lowerRaw.startsWith("data:image/svg+xml")) return true
  const clean = trimmed.split(/[?#]/)[0] ?? ""
  if (SVG_IMAGE_RE.test(clean) || extractProjectAssetMime(trimmed) === "image/svg+xml") {
    return true
  }
  const lower = clean.toLowerCase()
  for (const marker of CPU_REQUIRED_PATH_SUBSTRINGS) {
    if (lower.includes(marker)) return true
  }
  const segments = lower.split(/[/\\]/).filter(Boolean)
  if (segments.length === 0) return false
  const last = segments[segments.length - 1]!
  if (segments.slice(0, -1).some((seg) => seg === "dem" || seg === "heightmap" || seg === "heightmaps")) {
    return true
  }
  const dotIdx = last.lastIndexOf(".")
  const stem = dotIdx > 0 ? last.slice(0, dotIdx) : last
  if (CPU_REQUIRED_DEM_STEM_RE.test(stem) || CPU_REQUIRED_LINEAR_STEM_RE.test(stem)) {
    return true
  }
  const inMaterialDir = lower.includes("/materials/") || lower.includes("/textures/")
  return inMaterialDir && CPU_REQUIRED_MATERIAL_SHORT_STEM_RE.test(stem)
}

/**
 * Returns true when an image requires CPU RGBA decoding (3D DEM/heightmap, linear/normal/material
 * mipmap textures, panorama cubemap sources, SVG assets, or explicit scene CPU-readback keys).
 */
export function requiresCpuImageDecode(
  key: string,
  url: string,
  cpuRequiredKeys?: ReadonlySet<string>,
): boolean {
  if (cpuRequiredKeys && (cpuRequiredKeys.has(key) || cpuRequiredKeys.has(url))) {
    return true
  }
  return matchesCpuRequiredImageUrl(key) || (url !== key && matchesCpuRequiredImageUrl(url))
}

export type StaticImageUploadMode = "cpu" | "gpu-premul" | "gpu-straight"

export type StaticImageUploadOptions = {
  cpuRequiredKeys?: ReadonlySet<string>
  straightAlphaKeys?: ReadonlySet<string>
  uploadedCpuKeys?: Set<string>
  uploadedModes?: Map<string, StaticImageUploadMode>
}

type KeyUploadTrack = {
  /** Monotonic per-(uploadedSet, key) token; incremented on every new attempt to cancel stale async callbacks. */
  seq: number
  /** Last mode committed on the surface (retained across failed upgrades/transitions for safe rollback). */
  committedMode?: StaticImageUploadMode
  /** Source URL committed under `committedMode` (undefined for externally seeded entries). */
  committedUrl?: string
  /** Target mode currently in flight (undefined when idle). */
  inFlightMode?: StaticImageUploadMode
  /** Source URL currently in flight (undefined when idle). */
  inFlightUrl?: string
  uploadedCpuKeys?: Set<string>
  uploadedModes?: Map<string, StaticImageUploadMode>
}

const uploadTrackBySet = new WeakMap<Set<string>, Map<string, KeyUploadTrack>>()

function getOrCreateUploadTrack(uploaded: Set<string>, key: string): KeyUploadTrack {
  let map = uploadTrackBySet.get(uploaded)
  if (!map) {
    map = new Map<string, KeyUploadTrack>()
    uploadTrackBySet.set(uploaded, map)
  }
  const existing = map.get(key)
  if (existing) {
    return existing
  }
  const created: KeyUploadTrack = { seq: 0 }
  map.set(key, created)
  return created
}

/**
 * Invalidates tracked upload state for `key` and increments its monotonic attempt token so any
 * in-flight async bitmap/RGBA decode is cancelled and closed without mutating surface state.
 */
export function invalidateStaticImageUpload(
  key: string,
  uploaded: Set<string>,
  options?: Pick<StaticImageUploadOptions, "uploadedCpuKeys" | "uploadedModes">,
): void {
  const track = uploadTrackBySet.get(uploaded)?.get(key)
  if (track) {
    track.seq += 1
    track.committedMode = undefined
    track.committedUrl = undefined
    track.inFlightMode = undefined
    track.inFlightUrl = undefined
    track.uploadedCpuKeys?.delete(key)
    track.uploadedModes?.delete(key)
  }
  uploaded.delete(key)
  options?.uploadedCpuKeys?.delete(key)
  options?.uploadedModes?.delete(key)
}

function resolveDesiredStaticImageMode(
  key: string,
  url: string,
  options?: StaticImageUploadOptions,
  surface?: ImageSurface,
): StaticImageUploadMode {
  if (requiresCpuImageDecode(key, url, options?.cpuRequiredKeys)) {
    return "cpu"
  }
  const canUseZeroCopyBitmap =
    (!surface || typeof surface.register_external_bitmap === "function") &&
    typeof fetch === "function" &&
    typeof createImageBitmap === "function"
  if (!canUseZeroCopyBitmap) {
    return "cpu"
  }
  // Match `straightAlphaKeys` strictly by `key` (and `url` only for GIS URL-template alias keys)
  // so 2D widget slot keys (e.g. `layerId`, `layerId::slide:0`) never inherit `gpu-straight`
  // (`bind_egui = false`) when they happen to share an image URL with a 3D marker/decal/GIS node.
  const isStraight = Boolean(
    options?.straightAlphaKeys?.has(key) ||
      (URL_TEMPLATE_PLACEHOLDER_RE.test(key) && options?.straightAlphaKeys?.has(url)),
  )
  return isStraight ? "gpu-straight" : "gpu-premul"
}

/**
 * Returns true when `key` has not yet been uploaded (or its URL changed, or it needs a CPU
 * upgrade or GPU alpha-mode transition such as `gpu-straight` <-> `gpu-premul`) for `uploaded`.
 */
export function needsStaticImageUpload(
  key: string,
  url: string,
  uploaded: Set<string>,
  options?: StaticImageUploadOptions,
  surface?: ImageSurface,
): boolean {
  const targetMode = resolveDesiredStaticImageMode(key, url, options, surface)
  if (!uploaded.has(key)) {
    return true
  }
  const track = uploadTrackBySet.get(uploaded)?.get(key)
  const effectiveUrl = track?.inFlightMode !== undefined ? track.inFlightUrl : track?.committedUrl
  if (effectiveUrl !== undefined && effectiveUrl !== url) {
    return true
  }
  const effectiveMode =
    track?.inFlightMode ??
    track?.committedMode ??
    options?.uploadedModes?.get(key) ??
    (options?.uploadedCpuKeys?.has(key) ? "cpu" : undefined)
  if (effectiveMode === "cpu") {
    return false
  }
  if (effectiveMode !== undefined) {
    return effectiveMode !== targetMode
  }
  return targetMode === "cpu" && Boolean(options?.uploadedCpuKeys)
}

export async function decodeImageToBitmap(
  url: string,
  premultipliedAlpha = true,
): Promise<ImageBitmap> {
  if (typeof fetch !== "function" || typeof createImageBitmap !== "function") {
    throw new Error("当前环境不支持 ImageBitmap 零拷贝解码")
  }
  let response: Response
  try {
    response = await fetch(url)
  } catch (directErr) {
    const proxyUrl = buildAssetProxyFallbackUrl(url)
    if (!proxyUrl) throw directErr
    response = await fetch(proxyUrl).catch(() => {
      throw directErr
    })
  }
  if (!response.ok) {
    const proxyUrl = buildAssetProxyFallbackUrl(url)
    if (proxyUrl) {
      const proxied = await fetch(proxyUrl).catch(() => null)
      if (proxied && proxied.ok) {
        response = proxied
      }
    }
  }
  if (!response.ok) {
    throw new Error(`纹理图片请求失败 (${response.status})`)
  }
  const contentType = response.headers?.get?.("content-type")?.toLowerCase() ?? ""
  if (contentType.includes("image/svg")) {
    throw new Error("SVG 图片走 CPU 光栅化路径")
  }
  const blob = await response.blob()
  if (blob.type && blob.type.toLowerCase().includes("image/svg")) {
    throw new Error("SVG Blob 走 CPU 光栅化路径")
  }
  const premultiplyAlpha: ImageBitmapOptions["premultiplyAlpha"] = premultipliedAlpha
    ? "premultiply"
    : "none"
  let bitmap = await createImageBitmap(blob, { premultiplyAlpha })
  if (bitmap.width <= 0 || bitmap.height <= 0) {
    bitmap.close()
    throw new Error("解码得到无效尺寸的 ImageBitmap")
  }
  if (bitmap.width > MAX_UPLOAD_EDGE || bitmap.height > MAX_UPLOAD_EDGE) {
    const scale = MAX_UPLOAD_EDGE / Math.max(bitmap.width, bitmap.height)
    const resizeWidth = Math.max(1, Math.round(bitmap.width * scale))
    const resizeHeight = Math.max(1, Math.round(bitmap.height * scale))
    let resized: ImageBitmap
    try {
      resized = await createImageBitmap(bitmap, {
        resizeWidth,
        resizeHeight,
        resizeQuality: "high",
        premultiplyAlpha,
      })
    } finally {
      bitmap.close()
    }
    if (
      resized.width <= 0 ||
      resized.height <= 0 ||
      resized.width > MAX_UPLOAD_EDGE ||
      resized.height > MAX_UPLOAD_EDGE
    ) {
      resized.close()
      throw new Error("缩放后的 ImageBitmap 尺寸超出上传限制")
    }
    bitmap = resized
  }
  return bitmap
}

/**
 * Uploads a static image to `surface`, preferring zero-copy `createImageBitmap` ->
 * `register_external_bitmap` (no `getImageData`, no JS RGBA cache retention, no JS->WASM copy)
 * and falling back cleanly to CPU `decodeImageToRgba` -> `register_image` when required or unsupported.
 *
 * Tracks per-key upload mode (`cpu` | `gpu-premul` | `gpu-straight`) and monotonic async tokens per
 * `uploaded` set so:
 * - GPU-only keys automatically upgrade to CPU decode when promoted into `cpuRequiredKeys`;
 * - `gpu-straight` <-> `gpu-premul` transitions re-upload with the new alpha convention and `egui` binding;
 * - Superseded async bitmap decodes or stale rejections close their bitmaps and never clobber newer uploads.
 */
export function uploadStaticImageToSurface(
  key: string,
  url: string,
  uploaded: Set<string>,
  current: () => ImageSurface | undefined,
  options?: StaticImageUploadOptions,
): void {
  const surface = current()
  if (!surface) return

  const uploadedCpuKeys = options?.uploadedCpuKeys
  const uploadedModes = options?.uploadedModes
  const targetMode = resolveDesiredStaticImageMode(key, url, options, surface)
  const hadPriorUpload = uploaded.has(key)
  const track = getOrCreateUploadTrack(uploaded, key)

  if (!hadPriorUpload) {
    track.committedMode = undefined
    track.committedUrl = undefined
    track.inFlightMode = undefined
    track.inFlightUrl = undefined
  }

  // Respect externally seeded `uploaded` / `uploadedModes` / `uploadedCpuKeys` entries.
  const hadExternalPriorUpload =
    hadPriorUpload && track.committedMode === undefined && track.inFlightMode === undefined
  if (hadExternalPriorUpload) {
    const seededMode =
      uploadedModes?.get(key) ?? (uploadedCpuKeys?.has(key) ? "cpu" : undefined)
    if (seededMode !== undefined) {
      track.committedMode = seededMode
    } else if (targetMode !== "cpu" || !uploadedCpuKeys) {
      return
    }
  }

  const matchesUrl = (trackedUrl: string | undefined) =>
    trackedUrl === undefined || trackedUrl === url

  const syncCpuKeys = (isCpu: boolean) => {
    if (isCpu) {
      uploadedCpuKeys?.add(key)
      if (track.uploadedCpuKeys && track.uploadedCpuKeys !== uploadedCpuKeys) {
        track.uploadedCpuKeys.add(key)
      }
    } else {
      uploadedCpuKeys?.delete(key)
      if (track.uploadedCpuKeys && track.uploadedCpuKeys !== uploadedCpuKeys) {
        track.uploadedCpuKeys.delete(key)
      }
    }
  }

  const syncModes = (mode: StaticImageUploadMode | undefined) => {
    if (mode !== undefined) {
      uploadedModes?.set(key, mode)
      if (track.uploadedModes && track.uploadedModes !== uploadedModes) {
        track.uploadedModes.set(key, mode)
      }
    } else {
      uploadedModes?.delete(key)
      if (track.uploadedModes && track.uploadedModes !== uploadedModes) {
        track.uploadedModes.delete(key)
      }
    }
  }

  // Rule 1: CPU upload (committed or in-flight) for the same URL dominates both GPU modes.
  if (track.inFlightMode === "cpu" && matchesUrl(track.inFlightUrl)) {
    if (uploadedCpuKeys) track.uploadedCpuKeys = uploadedCpuKeys
    if (uploadedModes) track.uploadedModes = uploadedModes
    syncCpuKeys(true)
    syncModes("cpu")
    return
  }
  if (track.committedMode === "cpu" && matchesUrl(track.committedUrl)) {
    if (track.inFlightMode !== undefined) {
      // Reverted back to an already-committed CPU URL while another URL was in flight — cancel it.
      track.seq += 1
      track.inFlightMode = undefined
      track.inFlightUrl = undefined
    }
    if (uploadedCpuKeys) track.uploadedCpuKeys = uploadedCpuKeys
    if (uploadedModes) track.uploadedModes = uploadedModes
    syncCpuKeys(true)
    syncModes("cpu")
    return
  }

  // Rule 2: Already in-flight with the exact same GPU mode and URL.
  if (track.inFlightMode === targetMode && matchesUrl(track.inFlightUrl)) {
    if (uploadedCpuKeys) track.uploadedCpuKeys = uploadedCpuKeys
    if (uploadedModes) track.uploadedModes = uploadedModes
    syncModes(targetMode)
    return
  }

  // Rule 3: An in-flight GPU flip or URL change reverted back to the already-committed mode & URL.
  if (
    track.committedMode === targetMode &&
    matchesUrl(track.committedUrl) &&
    track.inFlightMode !== undefined
  ) {
    track.seq += 1
    track.inFlightMode = undefined
    track.inFlightUrl = undefined
    if (uploadedCpuKeys) track.uploadedCpuKeys = uploadedCpuKeys
    if (uploadedModes) track.uploadedModes = uploadedModes
    syncCpuKeys(false)
    syncModes(targetMode)
    return
  }

  // Rule 4: Already committed in the exact desired mode and URL.
  if (
    track.committedMode === targetMode &&
    matchesUrl(track.committedUrl) &&
    track.inFlightMode === undefined
  ) {
    if (uploadedCpuKeys) track.uploadedCpuKeys = uploadedCpuKeys
    if (uploadedModes) track.uploadedModes = uploadedModes
    syncCpuKeys(false)
    syncModes(targetMode)
    return
  }

  // Rule 5: Start a new upload attempt (cancelling any stale in-flight attempt via monotonic `seq`).
  if (uploadedCpuKeys) track.uploadedCpuKeys = uploadedCpuKeys
  if (uploadedModes) track.uploadedModes = uploadedModes
  const mySeq = ++track.seq
  track.inFlightMode = targetMode
  track.inFlightUrl = url
  uploaded.add(key)
  syncCpuKeys(targetMode === "cpu")
  syncModes(targetMode)

  const isCurrentAttempt = () => track.seq === mySeq

  const commit = (finalMode: StaticImageUploadMode) => {
    if (!isCurrentAttempt()) return
    track.committedMode = finalMode
    track.committedUrl = url
    track.inFlightMode = undefined
    track.inFlightUrl = undefined
    uploaded.add(key)
    syncCpuKeys(finalMode === "cpu")
    syncModes(finalMode)
  }

  const rollback = () => {
    if (!isCurrentAttempt()) return
    track.inFlightMode = undefined
    track.inFlightUrl = undefined
    if (track.committedMode !== undefined) {
      uploaded.add(key)
      syncCpuKeys(track.committedMode === "cpu")
      syncModes(track.committedMode)
    } else {
      if (!hadExternalPriorUpload) {
        uploaded.delete(key)
      }
      syncCpuKeys(false)
      syncModes(undefined)
    }
  }

  const uploadViaCpuFallback = () => {
    if (!isCurrentAttempt()) {
      return Promise.resolve()
    }
    if (current() !== surface) {
      rollback()
      return Promise.resolve()
    }
    track.inFlightMode = "cpu"
    syncCpuKeys(true)
    syncModes("cpu")
    return decodeImageToRgba(url)
      .then(({ rgba, width, height }) => {
        if (!isCurrentAttempt()) return
        if (current() !== surface) {
          rollback()
          return
        }
        surface.register_image(key, rgba, width, height)
        commit("cpu")
      })
      .catch(() => {
        rollback()
      })
  }

  if (targetMode === "cpu") {
    void uploadViaCpuFallback()
    return
  }

  const premultipliedAlpha = targetMode === "gpu-premul"

  void decodeImageToBitmap(url, premultipliedAlpha)
    .then((bitmap) => {
      if (!isCurrentAttempt()) {
        bitmap.close()
        return
      }
      if (current() !== surface) {
        bitmap.close()
        rollback()
        return
      }
      try {
        surface.register_external_bitmap!(key, bitmap, premultipliedAlpha)
      } catch {
        bitmap.close()
        return uploadViaCpuFallback()
      }
      commit(targetMode)
    })
    .catch(() => {
      if (!isCurrentAttempt()) return
      return uploadViaCpuFallback()
    })
}

/** Upload static images once per surface, preferring GPU zero-copy bitmaps when eligible. */
export function syncCanvasImages(
  urls: ReadonlyMap<string, string>,
  uploaded: Set<string>,
  current: () => ImageSurface | undefined,
  cpuRequiredKeys?: ReadonlySet<string>,
  extraOptions?: Omit<StaticImageUploadOptions, "cpuRequiredKeys">,
) {
  const surface = current()
  if (!surface) return
  const opts: StaticImageUploadOptions | undefined =
    cpuRequiredKeys || extraOptions
      ? {
          ...(cpuRequiredKeys ? { cpuRequiredKeys } : {}),
          ...extraOptions,
        }
      : undefined
  for (const [key, url] of urls) {
    if (isVideoTextureUrl(url) || URL_TEMPLATE_PLACEHOLDER_RE.test(url)) {
      continue
    }
    uploadStaticImageToSurface(key, url, uploaded, current, opts)
  }
}

type VideoTextureEntry = {
  url: string
  video: HTMLVideoElement
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D | null
  lastUploadMs: number
  lastPlayAttemptMs: number
  lastVideoTime: number
  hasPosterFallback: boolean
  active: boolean
  errorReported: boolean
  onVideoError: () => void
  onVideoLoaded: () => void
  onVideoCanPlay: () => void
  hls?: { destroy(): void }
  mpegts?: { destroy(): void; unload?(): void; detachMediaElement?(): void }
}

const TRANSPARENT_WEBM_POSTERS: Readonly<Record<string, string>> = {
  "/kits/whaletwin/assets/map-realistic-hud.webm": "/kits/whaletwin/assets/map-realistic-hud.webp",
  "/kits/whaletwin/assets/map-tech-hud.webm": "/kits/whaletwin/assets/map-tech-hud.webp",
}

function resolveTransparentWebmPoster(url: string): string | undefined {
  const clean = url.trim().split(/[?#]/)[0] ?? ""
  return TRANSPARENT_WEBM_POSTERS[clean]
}

/**
 * Reconstructs transparent alpha in-place from RGB luminance when a browser (e.g. Safari/WebKit)
 * decodes a VP9+Alpha `.webm` HUD overlay against an opaque black background (`alpha >= 200`).
 */
function reconstructLuminanceAlphaIfOpaqueBlack(data: Uint8ClampedArray): void {
  if (data.length < 4 || (data[3] ?? 0) < 200) return
  const cornerMax = Math.max(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0)
  if (cornerMax >= 24) return
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!
    const g = data[i + 1]!
    const b = data[i + 2]!
    const a = r > g ? (r > b ? r : b) : g > b ? g : b
    if (a <= 2) {
      data[i + 3] = 0
    } else {
      const inv = 255 / a
      data[i] = Math.min(255, Math.round(r * inv))
      data[i + 1] = Math.min(255, Math.round(g * inv))
      data[i + 2] = Math.min(255, Math.round(b * inv))
      data[i + 3] = a
    }
  }
}

/** Decode looping transparent `.webm`/`.mp4` kit element textures (e.g. main-video2 icons) to Bevy RGBA textures. */
export class CanvasVideoTextures {
  private readonly entries = new Map<string, VideoTextureEntry>()
  private readonly reportedUnsupportedStreams = new Set<string>()
  private raf = 0
  private currentSurface?: () => ImageSurface | undefined
  private cpuReadbackKeys?: ReadonlySet<string>

  sync(
    urls: ReadonlyMap<string, string>,
    current: () => ImageSurface | undefined,
    onError?: (url: string, message: string) => void,
    onLoaded?: (url: string) => void,
    cpuReadbackKeys?: ReadonlySet<string>,
  ) {
    this.currentSurface = current
    const prevCpuReadback = this.cpuReadbackKeys
    this.cpuReadbackKeys = cpuReadbackKeys
    if (cpuReadbackKeys) {
      for (const [key, entry] of this.entries) {
        const needsCpu = cpuReadbackKeys.has(key) || cpuReadbackKeys.has(entry.url)
        const hadCpu = Boolean(
          prevCpuReadback && (prevCpuReadback.has(key) || prevCpuReadback.has(entry.url)),
        )
        if (needsCpu && !hadCpu) {
          entry.lastUploadMs = 0
          entry.lastVideoTime = -1
        }
      }
    }
    const active = new Map<string, string>()
    const activeUnsupported = new Set<string>()
    for (const [key, url] of urls) {
      if (!url) continue
      const trimmed = url.trim()
      if (/^(?:rtsp|rtmp):\/\//i.test(trimmed)) {
        activeUnsupported.add(trimmed)
        if (!this.reportedUnsupportedStreams.has(trimmed)) {
          this.reportedUnsupportedStreams.add(trimmed)
          onError?.(
            trimmed,
            `浏览器无法直连 RTSP/RTMP 流（${trimmed}），请配置 HLS (.m3u8) / HTTP-FLV (.flv) 网关地址`,
          )
        }
        continue
      }
      if (isVideoTextureUrl(trimmed)) active.set(key, trimmed)
    }
    for (const prev of this.reportedUnsupportedStreams) {
      if (!activeUnsupported.has(prev)) {
        this.reportedUnsupportedStreams.delete(prev)
      }
    }
    let clearedError = false
    for (const [key, entry] of this.entries) {
      if (active.get(key) !== entry.url) {
        if (entry.errorReported) clearedError = true
        entry.active = false
        entry.video.removeEventListener("error", entry.onVideoError)
        entry.video.removeEventListener("loadeddata", entry.onVideoLoaded)
        entry.video.removeEventListener("canplay", entry.onVideoCanPlay)
        entry.hls?.destroy()
        entry.hls = undefined
        try {
          entry.mpegts?.unload?.()
          entry.mpegts?.detachMediaElement?.()
          entry.mpegts?.destroy()
        } catch {
          // ignore mpegts teardown errors
        }
        entry.mpegts = undefined
        entry.video.pause()
        entry.video.removeAttribute("src")
        entry.video.load()
        this.entries.delete(key)
      }
    }
    if (clearedError && active.size === 0) {
      onLoaded?.("")
    }
    for (const [key, url] of active) {
      if (this.entries.has(key)) continue
      const video = document.createElement("video")
      video.muted = true
      video.defaultMuted = true
      video.loop = true
      video.playsInline = true
      video.autoplay = true
      video.preload = "auto"
      video.setAttribute("muted", "")
      video.setAttribute("playsinline", "")
      if (!url.startsWith("data:") && !url.startsWith("blob:")) {
        video.crossOrigin = "anonymous"
      }
      const canvas = document.createElement("canvas")
      const ctx = canvas.getContext("2d", { willReadFrequently: true })
      const posterUrl = resolveTransparentWebmPoster(url)
      const entry: VideoTextureEntry = {
        url,
        video,
        canvas,
        ctx,
        lastUploadMs: 0,
        lastPlayAttemptMs: 0,
        lastVideoTime: -1,
        hasPosterFallback: Boolean(posterUrl),
        active: true,
        errorReported: false,
        onVideoError: () => {},
        onVideoLoaded: () => {},
        onVideoCanPlay: () => {},
      }
      if (posterUrl) {
        void decodeImageToRgba(posterUrl)
          .then(({ rgba, width, height }) => {
            if (!entry.active || entry.lastUploadMs > 0) return
            const surface = this.currentSurface?.()
            surface?.register_image(key, rgba, width, height)
          })
          .catch(() => {})
      }
      const reportError = (detail?: string) => {
        if (!entry.active || entry.errorReported || entry.hasPosterFallback) return
        entry.errorReported = true
        onError?.(url, detail ?? `视频加载失败（如为 H.265/HEVC 流请确认浏览器解码支持）: ${url}`)
      }
      entry.onVideoError = () => {
        reportError()
      }
      entry.onVideoLoaded = () => {
        if (!entry.active) return
        entry.errorReported = false
        onLoaded?.(url)
        if (video.paused) {
          void video.play().catch(() => {})
        }
      }
      entry.onVideoCanPlay = () => {
        if (!entry.active) return
        if (video.paused) {
          void video.play().catch(() => {})
        }
      }
      video.addEventListener("error", entry.onVideoError)
      video.addEventListener("loadeddata", entry.onVideoLoaded)
      video.addEventListener("canplay", entry.onVideoCanPlay)
      const isHlsUrl = /\.m3u8(\?.*)?$/i.test(url) || extractProjectAssetMime(url) === "application/vnd.apple.mpegurl"
      const isFlvUrl = /\.flv(\?.*)?$/i.test(url) || extractProjectAssetMime(url) === "video/x-flv"
      if (isHlsUrl && !video.canPlayType("application/vnd.apple.mpegurl")) {
        void import("hls.js")
          .then(({ default: Hls }) => {
            if (!entry.active) return
            if (!Hls.isSupported()) {
              reportError()
              return
            }
            const hls = new Hls({ enableWorker: true, lowLatencyMode: true })
            entry.hls = hls
            hls.on(Hls.Events.ERROR, (_evt, data) => {
              if (data?.fatal) reportError()
            })
            hls.loadSource(url)
            hls.attachMedia(video)
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              if (!entry.active) return
              void video.play().catch(() => {})
            })
          })
          .catch(() => reportError())
      } else if (isFlvUrl) {
        void import("mpegts.js")
          .then((mod) => {
            const mpegts = (mod.default ?? mod) as {
              isSupported?: () => boolean
              createPlayer?: (
                mediaDataSource: { type: string; url: string; isLive?: boolean; cors?: boolean },
                config?: { enableWorker?: boolean; enableStashBuffer?: boolean },
              ) => {
                attachMediaElement(el: HTMLMediaElement): void
                load(): void
                play(): Promise<void> | void
                on?(event: string, listener: () => void): void
                unload?(): void
                detachMediaElement?(): void
                destroy(): void
              }
              Events?: { ERROR?: string }
            }
            if (!entry.active) return
            if (!mpegts.isSupported?.() || !mpegts.createPlayer) {
              reportError()
              return
            }
            const isLiveFlv =
              /^https?:\/\//i.test(url) && !url.includes("/api/project-assets/")
            const player = mpegts.createPlayer(
              { type: "flv", url, isLive: isLiveFlv, cors: true },
              { enableWorker: true, enableStashBuffer: !isLiveFlv },
            )
            entry.mpegts = player
            if (mpegts.Events?.ERROR) {
              player.on?.(mpegts.Events.ERROR, () => reportError())
            }
            player.attachMediaElement(video)
            player.load()
            void Promise.resolve(player.play()).catch(() => {})
          })
          .catch(() => reportError())
      } else {
        video.src = url
        void video.play().catch((err: unknown) => {
          if (!entry.active) return
          if (video.error || (err instanceof Error && err.name === "NotSupportedError")) {
            reportError()
          }
        })
      }
      this.entries.set(key, entry)
    }
    if (this.entries.size > 0 && !this.raf) {
      this.schedule()
    } else if (this.entries.size === 0 && this.raf) {
      cancelAnimationFrame(this.raf)
      this.raf = 0
    }
  }

  private schedule() {
    this.raf = requestAnimationFrame((now) => {
      this.raf = 0
      const surface = this.currentSurface?.()
      if (!surface || this.entries.size === 0) return
      for (const [key, entry] of this.entries) {
        const { video, canvas, ctx } = entry
        if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) continue
        if (video.paused && !video.ended && now - entry.lastPlayAttemptMs > 500) {
          entry.lastPlayAttemptMs = now
          void video.play().catch(() => {})
        }
        if (now - entry.lastUploadMs < VIDEO_FRAME_INTERVAL_MS) continue
        const curVideoTime = video.currentTime
        if (curVideoTime === entry.lastVideoTime && entry.lastUploadMs > 0) continue
        const requiresCpuReadback = Boolean(
          this.cpuReadbackKeys &&
            (this.cpuReadbackKeys.has(key) || this.cpuReadbackKeys.has(entry.url)),
        )
        if (
          !requiresCpuReadback &&
          !entry.hasPosterFallback &&
          typeof surface.register_external_video === "function" &&
          video.videoWidth <= MAX_UPLOAD_EDGE &&
          video.videoHeight <= MAX_UPLOAD_EDGE
        ) {
          try {
            surface.register_external_video(key, video, true)
            entry.lastUploadMs = now
            entry.lastVideoTime = curVideoTime
            continue
          } catch {
            // Fall back to 2D canvas readback when external copy rejects this video source.
          }
        }
        if (!ctx) continue
        const scale = Math.min(1, MAX_VIDEO_TEXTURE_EDGE / Math.max(video.videoWidth, video.videoHeight))
        const w = Math.max(1, Math.round(video.videoWidth * scale))
        const h = Math.max(1, Math.round(video.videoHeight * scale))
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w
          canvas.height = h
        }
        ctx.clearRect(0, 0, w, h)
        ctx.drawImage(video, 0, 0, w, h)
        const imgData = ctx.getImageData(0, 0, w, h)
        const data = imgData.data
        if (entry.hasPosterFallback) {
          reconstructLuminanceAlphaIfOpaqueBlack(data)
        }
        surface.register_image(key, new Uint8Array(data.buffer, data.byteOffset, data.byteLength), w, h)
        entry.lastUploadMs = now
        entry.lastVideoTime = curVideoTime
      }
      if (this.entries.size > 0) this.schedule()
    })
  }

  dispose() {
    if (this.raf) {
      cancelAnimationFrame(this.raf)
      this.raf = 0
    }
    for (const entry of this.entries.values()) {
      entry.active = false
      entry.video.removeEventListener("error", entry.onVideoError)
      entry.video.removeEventListener("loadeddata", entry.onVideoLoaded)
      entry.video.removeEventListener("canplay", entry.onVideoCanPlay)
      entry.hls?.destroy()
      entry.hls = undefined
      try {
        entry.mpegts?.unload?.()
        entry.mpegts?.detachMediaElement?.()
        entry.mpegts?.destroy()
      } catch {
        // ignore mpegts teardown errors
      }
      entry.mpegts = undefined
      entry.video.pause()
      entry.video.removeAttribute("src")
      entry.video.load()
    }
    this.entries.clear()
    this.currentSurface = undefined
  }
}
