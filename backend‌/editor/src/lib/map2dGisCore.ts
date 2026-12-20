import initWasm, {
  computeGeoStats,
  decodeGeoAsset,
  gradeTileRgba,
} from "@/vendor/wasm-map2d-gis/map2d_gis_worker.js"
import wasmUrl from "@/vendor/wasm-map2d-gis/map2d_gis_worker_bg.wasm?url"

export interface Map2dGeoStats {
  featureCount: number
  polygonCount: number
  vertexCount: number
  triangleCount: number
  dissolvedRingCount: number
  bounds: [number, number, number, number] | null
}

let initPromise: Promise<void> | undefined

/** Lazily initialize the standalone Bevy-free `map2d_gis_worker` WASM module once. */
export function ensureMap2dGisWasmReady(): Promise<void> {
  if (!initPromise) {
    const resolvedUrl = new URL(wasmUrl, globalThis.location.href)
    initPromise = initWasm({ module_or_path: resolvedUrl })
      .then(() => undefined)
      .catch((error: unknown) => {
        initPromise = undefined
        throw error
      })
  }
  return initPromise
}

function toOwnedUint8Array(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes as Uint8Array<ArrayBuffer>
  }
  return new Uint8Array(bytes)
}

/**
 * Parses a GeoJSON `FeatureCollection`, `basemap-vectors`, or `basemap-labels` JSON document
 * into a precomputed compact binary buffer (`DTG1` / `DTV1` / `DTL1`) using the standalone
 * Bevy-free GIS Worker WASM.
 */
export async function decodeGeoAssetBytes(
  scopeOrAdcode: string,
  json: string,
): Promise<Uint8Array<ArrayBuffer>> {
  await ensureMap2dGisWasmReady()
  return toOwnedUint8Array(decodeGeoAsset(scopeOrAdcode, json))
}

/**
 * Grades a raster tile's RGBA pixels off-thread using the 7-theme palette and 8-field `地图滤镜`
 * encoded in `cacheKey`.
 */
export async function gradeTileRgbaBytes(
  cacheKey: string,
  rgba: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  await ensureMap2dGisWasmReady()
  return toOwnedUint8Array(gradeTileRgba(cacheKey, rgba))
}

/** Computes summary feature/vertex/triangle/dissolved-ring stats for a GeoJSON payload. */
export async function computeGeoStatsInWasm(geojsonJson: string): Promise<Map2dGeoStats> {
  await ensureMap2dGisWasmReady()
  return JSON.parse(computeGeoStats(geojsonJson)) as Map2dGeoStats
}
