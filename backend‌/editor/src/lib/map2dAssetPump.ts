/**
 * Browser-side tile & GeoJSON asset pump connecting `/api/map2d/*` endpoints to the
 * pure Rust/WASM `digitaltwin-map2d` engine (`TwinCanvas::map2d_*`).
 *
 * Zero JS map libraries; shared cleanly by both Editor canvas and `/publish` runtime.
 */

import {
  decodeGeoAssetInWorker,
  gradeTileRgbaInWorker,
  tileKeyNeedsWorkerGrading,
} from "@/lib/map2dGisWorkerClient"

export type Map2dWasmBridge = {
  map2d_register_geojson?(scopeOrAdcode: string, geojsonJson: string): number
  map2d_register_geo_binary?(scopeOrAdcode: string, bytes: Uint8Array): number
  map2d_mark_geo_failed?(scopeOrAdcode: string): void
  map2d_register_tile_rgba?(cacheKey: string, width: number, height: number, rgba: Uint8Array): void
  map2d_register_mvt_tile?(cacheKey: string, bytes: Uint8Array): number
  map2d_register_tile_rgba_pregraded?(
    cacheKey: string,
    width: number,
    height: number,
    rgba: Uint8Array,
  ): void
  map2d_mark_tile_failed?(cacheKey: string): void
  map2d_drain_tile_requests?(): string
  map2d_drain_geo_requests?(): string
  map2d_fly_to?(layerId: string, lon: number, lat: number, zoom: number, durationMs: number): void
  map2d_drill_to?(layerId: string, adcode: string, name: string): void
  map2d_drill_back?(layerId: string): boolean
  map2d_get_camera_json?(layerId: string): string
  map2d_pan?(layerId: string, dx: number, dy: number): void
  map2d_zoom?(layerId: string, zoomDelta: number): void
  map2d_set_editing_layer?(layerId: string): void
  map2d_unproject?(layerId: string, localX: number, localY: number, width: number, height: number): string
}

type TileRequestItem = {
  layerId: string
  key: string
  url: string
  preset: string
  z: number
  x: number
  y: number
}

const MAX_CONCURRENT_TILES = 12
const TILE_CACHE_VERSION = "v=s2"
const POLL_INTERVAL_MS = 120
const MAX_GEO_BINARY_CACHE_ENTRIES = 24
const MAX_GEO_BINARY_CACHE_BYTES = 32 * 1024 * 1024
const MAX_GEO_JSON_CACHE_ENTRIES = 16
const MAX_GEO_JSON_CACHE_BYTES = 16 * 1024 * 1024

function pathLooksLikeMvt(rawUrl: string): boolean {
  const clean = rawUrl.split(/[?#]/)[0]?.toLowerCase() ?? ""
  return clean.endsWith(".pbf") || clean.endsWith(".mvt")
}

export function isMvtTileResponse(fetchUrl: string, contentType: string): boolean {
  const ct = contentType.toLowerCase()
  if (
    ct.includes("mapbox-vector-tile") ||
    ct.includes("application/x-protobuf") ||
    ct.includes("application/protobuf")
  ) {
    return true
  }
  if (pathLooksLikeMvt(fetchUrl)) return true
  const qIdx = fetchUrl.indexOf("?")
  if (qIdx >= 0) {
    const query = fetchUrl.slice(qIdx + 1).split("#")[0] ?? ""
    const params = new URLSearchParams(query)
    const proxied = params.get("url")
    if (proxied && pathLooksLikeMvt(proxied)) {
      return true
    }
  }
  return false
}

const GEO_CACHE = new Map<string, string>()
const GEO_BINARY_CACHE = new Map<string, Uint8Array>()
let geoJsonCacheBytes = 0
let geoBinaryCacheBytes = 0

function setBoundedGeoJsonCache(scope: string, text: string): void {
  const byteSize = text.length * 2
  if (byteSize > MAX_GEO_JSON_CACHE_BYTES) return
  const prev = GEO_CACHE.get(scope)
  if (prev !== undefined) {
    geoJsonCacheBytes -= prev.length * 2
    GEO_CACHE.delete(scope)
  }
  GEO_CACHE.set(scope, text)
  geoJsonCacheBytes += byteSize
  while (
    GEO_CACHE.size > MAX_GEO_JSON_CACHE_ENTRIES ||
    geoJsonCacheBytes > MAX_GEO_JSON_CACHE_BYTES
  ) {
    const oldestKey = GEO_CACHE.keys().next().value
    if (oldestKey === undefined) break
    const oldestVal = GEO_CACHE.get(oldestKey)
    if (oldestVal !== undefined) geoJsonCacheBytes -= oldestVal.length * 2
    GEO_CACHE.delete(oldestKey)
  }
}

function getBoundedGeoJsonCache(scope: string): string | undefined {
  const val = GEO_CACHE.get(scope)
  if (val !== undefined) {
    // Refresh LRU order
    GEO_CACHE.delete(scope)
    GEO_CACHE.set(scope, val)
  }
  return val
}

function deleteBoundedGeoJsonCache(scope: string): void {
  const prev = GEO_CACHE.get(scope)
  if (prev !== undefined) {
    geoJsonCacheBytes -= prev.length * 2
    GEO_CACHE.delete(scope)
  }
}

function setBoundedGeoBinaryCache(scope: string, bytes: Uint8Array): void {
  if (bytes.byteLength > MAX_GEO_BINARY_CACHE_BYTES) return
  const prev = GEO_BINARY_CACHE.get(scope)
  if (prev !== undefined) {
    geoBinaryCacheBytes -= prev.byteLength
    GEO_BINARY_CACHE.delete(scope)
  }
  GEO_BINARY_CACHE.set(scope, bytes)
  geoBinaryCacheBytes += bytes.byteLength
  // Evict duplicate raw JSON text once binary cache holds the precomputed geometry.
  deleteBoundedGeoJsonCache(scope)
  while (
    GEO_BINARY_CACHE.size > MAX_GEO_BINARY_CACHE_ENTRIES ||
    geoBinaryCacheBytes > MAX_GEO_BINARY_CACHE_BYTES
  ) {
    const oldestKey = GEO_BINARY_CACHE.keys().next().value
    if (oldestKey === undefined) break
    const oldestVal = GEO_BINARY_CACHE.get(oldestKey)
    if (oldestVal !== undefined) geoBinaryCacheBytes -= oldestVal.byteLength
    GEO_BINARY_CACHE.delete(oldestKey)
  }
}

function getBoundedGeoBinaryCache(scope: string): Uint8Array | undefined {
  const val = GEO_BINARY_CACHE.get(scope)
  if (val !== undefined) {
    GEO_BINARY_CACHE.delete(scope)
    GEO_BINARY_CACHE.set(scope, val)
  }
  return val
}

function deleteBoundedGeoBinaryCache(scope: string): void {
  const prev = GEO_BINARY_CACHE.get(scope)
  if (prev !== undefined) {
    geoBinaryCacheBytes -= prev.byteLength
    GEO_BINARY_CACHE.delete(scope)
  }
}

/** Clears shared module-level GeoJSON/binary caches (for deterministic tests). */
export function clearMap2dGeoCachesForTests(): void {
  GEO_CACHE.clear()
  GEO_BINARY_CACHE.clear()
  geoJsonCacheBytes = 0
  geoBinaryCacheBytes = 0
}

/** Inspects current GeoJSON/binary cache entry counts (for tests & diagnostics). */
export function getMap2dGeoCacheStats(): { jsonEntries: number; binaryEntries: number } {
  return {
    jsonEntries: GEO_CACHE.size,
    binaryEntries: GEO_BINARY_CACHE.size,
  }
}

export class Map2dAssetPump {
  private timer: ReturnType<typeof setInterval> | null = null
  private disposed = false
  private activeTileFetches = 0
  private readonly tileQueue: TileRequestItem[] = []
  private readonly inFlightTiles = new Set<string>()
  private readonly inFlightGeo = new Set<string>()
  private getBridge: () => Map2dWasmBridge | undefined
  private scratchCanvas: OffscreenCanvas | HTMLCanvasElement | null = null

  constructor(getBridge: () => Map2dWasmBridge | undefined) {
    this.getBridge = getBridge
  }

  start(): void {
    if (this.timer || this.disposed || typeof window === "undefined") return
    this.timer = setInterval(() => this.poll(), POLL_INTERVAL_MS)
  }

  poll(): void {
    if (this.disposed) return
    const bridge = this.getBridge()
    if (!bridge) return

    if (
      bridge.map2d_drain_geo_requests &&
      (bridge.map2d_register_geo_binary || bridge.map2d_register_geojson)
    ) {
      try {
        const rawGeo = bridge.map2d_drain_geo_requests()
        if (rawGeo && rawGeo !== "[]") {
          const scopes = JSON.parse(rawGeo) as string[]
            for (const scope of scopes) {
              if (typeof scope === "string" && scope.trim()) {
                const trimmed = scope.trim()
                const forceRefresh = trimmed.startsWith("refresh:")
                const rawScope = forceRefresh ? trimmed.slice("refresh:".length).trim() : trimmed
                if (!rawScope) continue
                const key = rawScope.startsWith("url:") ? rawScope : rawScope.toLowerCase()
                this.ensureGeoScope(key, forceRefresh)
              }
            }
        }
      } catch {
        // ignore transient JSON parse failure
      }
    }

    if (
      bridge.map2d_drain_tile_requests &&
      (bridge.map2d_register_tile_rgba_pregraded || bridge.map2d_register_tile_rgba)
    ) {
      try {
        const rawTiles = bridge.map2d_drain_tile_requests()
        if (rawTiles && rawTiles !== "[]") {
          const reqs = JSON.parse(rawTiles) as TileRequestItem[]
          for (const req of reqs) {
            if (!req?.key || !req?.url || this.inFlightTiles.has(req.key)) continue
            this.inFlightTiles.add(req.key)
            this.tileQueue.push(req)
          }
          this.flushTileQueue()
        }
      } catch {
        // ignore transient JSON parse failure
      }
    }
  }

  private ensureGeoScope(scope: string, forceRefresh = false): void {
    if (this.inFlightGeo.has(scope)) return
    const bridge = this.getBridge()
    if (!bridge || (!bridge.map2d_register_geo_binary && !bridge.map2d_register_geojson)) return

    if (forceRefresh) {
      deleteBoundedGeoJsonCache(scope)
      deleteBoundedGeoBinaryCache(scope)
    }

    if (!forceRefresh && bridge.map2d_register_geo_binary) {
      const cachedBin = getBoundedGeoBinaryCache(scope)
      if (cachedBin) {
        try {
          bridge.map2d_register_geo_binary(scope, cachedBin)
          return
        } catch {
          deleteBoundedGeoBinaryCache(scope)
        }
      }
    }

    const cached = forceRefresh ? undefined : getBoundedGeoJsonCache(scope)
    if (cached) {
      if (bridge.map2d_register_geo_binary) {
        this.inFlightGeo.add(scope)
        void this.decodeAndRegisterGeo(scope, cached)
          .catch(() => {
            deleteBoundedGeoJsonCache(scope)
          })
          .finally(() => {
            this.inFlightGeo.delete(scope)
          })
        return
      }
      try {
        bridge.map2d_register_geojson?.(scope, cached)
      } catch {
        deleteBoundedGeoJsonCache(scope)
      }
      return
    }

    this.inFlightGeo.add(scope)
    let fetchUrl: string
    if (scope.startsWith("url:")) {
      const rawUrl = scope.slice(4).trim()
      if (!rawUrl) {
        this.inFlightGeo.delete(scope)
        return
      }
      fetchUrl =
        rawUrl.startsWith("/") && !rawUrl.startsWith("//")
          ? rawUrl
          : `/api/map2d/geo-proxy?url=${encodeURIComponent(rawUrl)}`
    } else {
      fetchUrl = `/api/map2d/geo/${encodeURIComponent(scope)}`
    }
    void fetch(fetchUrl, {
      credentials: "same-origin",
      ...(forceRefresh ? { cache: "no-store" as const } : {}),
    })
      .then(async (resp) => {
        if (this.disposed) return
        if (!resp.ok) {
          if (resp.status >= 500 || resp.status === 429) {
            this.getBridge()?.map2d_mark_geo_failed?.(scope)
          }
          return
        }
        const text = await resp.text()
        if (!text || this.disposed) return
        // Decode & register BEFORE caching so invalid/malformed HTTP 200 payloads never poison cache.
        await this.decodeAndRegisterGeo(scope, text)
      })
      .catch(() => {
        if (!this.disposed) {
          this.getBridge()?.map2d_mark_geo_failed?.(scope)
        }
      })
      .finally(() => {
        this.inFlightGeo.delete(scope)
      })
  }

  private async decodeAndRegisterGeo(scope: string, text: string): Promise<boolean> {
    if (this.disposed) return false
    const activeBefore = this.getBridge()
    if (!activeBefore) return false

    if (activeBefore.map2d_register_geo_binary) {
      const precomputed = await decodeGeoAssetInWorker(scope, text)
      if (this.disposed) return false
      const activeAfter = this.getBridge()
      if (precomputed && activeAfter?.map2d_register_geo_binary) {
        try {
          activeAfter.map2d_register_geo_binary(scope, precomputed)
          setBoundedGeoBinaryCache(scope, precomputed)
          return true
        } catch {
          deleteBoundedGeoBinaryCache(scope)
        }
      }
    }

    const fallback = this.getBridge()
    if (fallback?.map2d_register_geojson) {
      try {
        fallback.map2d_register_geojson(scope, text)
        setBoundedGeoJsonCache(scope, text)
        return true
      } catch {
        deleteBoundedGeoJsonCache(scope)
        return false
      }
    }
    return false
  }

  private flushTileQueue(): void {
    while (this.activeTileFetches < MAX_CONCURRENT_TILES && this.tileQueue.length > 0) {
      const next = this.tileQueue.shift()
      if (!next) break
      this.activeTileFetches += 1
      void this.fetchAndUploadTile(next).finally(() => {
        this.activeTileFetches -= 1
        this.inFlightTiles.delete(next.key)
        if (!this.disposed) {
          this.flushTileQueue()
        }
      })
    }
  }

  private async fetchAndUploadTile(req: TileRequestItem): Promise<void> {
    const fail = () => {
      if (!this.disposed) {
        this.getBridge()?.map2d_mark_tile_failed?.(req.key)
      }
    }
    try {
      const fetchUrl =
        req.url.startsWith("/api/map2d/tile/") && !req.url.includes("?")
          ? `${req.url}?${TILE_CACHE_VERSION}`
          : req.url
      const resp = await fetch(fetchUrl, { credentials: "same-origin" })
      if (this.disposed) return
      if (!resp.ok) {
        fail()
        return
      }
      const contentType = resp.headers.get("content-type") ?? ""
      if (isMvtTileResponse(fetchUrl, contentType)) {
        const bytes = new Uint8Array(await resp.arrayBuffer())
        if (this.disposed) return
        if (bytes.byteLength === 0) {
          fail()
          return
        }
        const bridge = this.getBridge()
        if (bridge?.map2d_register_mvt_tile) {
          bridge.map2d_register_mvt_tile(req.key, bytes)
        } else {
          fail()
        }
        return
      }
      const blob = await resp.blob()
      if (this.disposed) return
      const blobType = blob.type.toLowerCase()
      if (
        blob.size === 0 ||
        blobType.startsWith("text/") ||
        blobType === "application/json" ||
        blobType === "image/svg+xml" ||
        typeof createImageBitmap !== "function"
      ) {
        fail()
        return
      }
      const bitmap = await createImageBitmap(blob)
      try {
        if (this.disposed) return
        const w = bitmap.width
        const h = bitmap.height
        if (w <= 0 || h <= 0 || w > 1024 || h > 1024) {
          fail()
          return
        }
        const rgba = this.extractRgba(bitmap, w, h)
        if (this.disposed) return
        if (!rgba) {
          fail()
          return
        }
        const bridge = this.getBridge()
        if (!bridge) return
        if (bridge.map2d_register_tile_rgba_pregraded) {
          if (!tileKeyNeedsWorkerGrading(req.key)) {
            bridge.map2d_register_tile_rgba_pregraded(req.key, w, h, rgba)
            return
          }
          const graded = await gradeTileRgbaInWorker(req.key, rgba)
          if (this.disposed) return
          const active = this.getBridge()
          if (graded && active?.map2d_register_tile_rgba_pregraded) {
            active.map2d_register_tile_rgba_pregraded(req.key, w, h, graded)
            return
          }
        }
        this.getBridge()?.map2d_register_tile_rgba?.(req.key, w, h, rgba)
      } finally {
        bitmap.close()
      }
    } catch {
      fail()
    }
  }

  private extractRgba(bitmap: ImageBitmap, width: number, height: number): Uint8Array | null {
    if (typeof OffscreenCanvas !== "undefined") {
      if (
        !(this.scratchCanvas instanceof OffscreenCanvas) ||
        this.scratchCanvas.width !== width ||
        this.scratchCanvas.height !== height
      ) {
        this.scratchCanvas = new OffscreenCanvas(width, height)
      }
      const ctx = this.scratchCanvas.getContext("2d", { willReadFrequently: true })
      if (!ctx) return null
      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(bitmap, 0, 0, width, height)
      const img = ctx.getImageData(0, 0, width, height)
      return new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength)
    }
    if (typeof document !== "undefined") {
      if (
        !(this.scratchCanvas instanceof HTMLCanvasElement) ||
        this.scratchCanvas.width !== width ||
        this.scratchCanvas.height !== height
      ) {
        const el = document.createElement("canvas")
        el.width = width
        el.height = height
        this.scratchCanvas = el
      }
      const ctx = this.scratchCanvas.getContext("2d", { willReadFrequently: true })
      if (!ctx) return null
      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(bitmap, 0, 0, width, height)
      const img = ctx.getImageData(0, 0, width, height)
      return new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength)
    }
    return null
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.tileQueue.length = 0
    this.inFlightTiles.clear()
    this.inFlightGeo.clear()
  }
}
