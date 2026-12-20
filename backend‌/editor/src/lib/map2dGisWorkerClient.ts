/**
 * Lazy on-demand Web Worker client for the standalone Bevy-free `map2d_gis_worker.wasm`.
 *
 * CRITICAL: Zero static imports of `map2dGisCore` or `map2d_gis_worker.js` — the Worker and its
 * ~223 KB WASM are NEVER fetched or instantiated unless a canvas actually mounts a 2D map layer
 * and drains a GeoJSON / basemap / raster-tile compute task.
 */

import type {
  Map2dGisWorkerRequest,
  Map2dGisWorkerResponse,
} from "@/lib/map2dGis.worker"

type PendingTask = {
  resolve: (bytes: Uint8Array<ArrayBuffer>) => void
  reject: (error: Error) => void
}

let workerInstance: Worker | null = null
let workerDisabled = false
let nextRequestId = 1
const pendingTasks = new Map<number, PendingTask>()

function rejectAllPending(reason: string): void {
  for (const [, task] of pendingTasks) {
    task.reject(new Error(reason))
  }
  pendingTasks.clear()
}

function disableWorker(reason: string): void {
  workerDisabled = true
  if (workerInstance) {
    workerInstance.terminate()
    workerInstance = null
  }
  rejectAllPending(reason)
}

function getOrSpawnGisWorker(): Worker | null {
  if (workerDisabled || typeof Worker === "undefined") {
    return null
  }
  if (!workerInstance) {
    try {
      const worker = new Worker(new URL("./map2dGis.worker.ts", import.meta.url), {
        type: "module",
      })
      worker.onmessage = (event: MessageEvent<Map2dGisWorkerResponse>) => {
        const msg = event.data
        if (!msg || typeof msg.id !== "number") return
        if (!msg.ok && msg.fatal) {
          disableWorker(msg.error || "2D GIS Worker WASM 初始化失败")
          return
        }
        const pending = pendingTasks.get(msg.id)
        if (!pending) return
        pendingTasks.delete(msg.id)
        if (msg.ok) {
          pending.resolve(new Uint8Array(msg.buffer))
        } else {
          pending.reject(new Error(msg.error))
        }
      }
      worker.onerror = () => {
        disableWorker("2D GIS Worker 运行失败")
      }
      worker.onmessageerror = () => {
        disableWorker("2D GIS Worker 消息解码失败")
      }
      workerInstance = worker
    } catch {
      workerDisabled = true
      return null
    }
  }
  return workerInstance
}

function hasActiveFilterTag(filterTag: string): boolean {
  if (!filterTag.startsWith("f") || filterTag === "f0") {
    return false
  }
  const vals = filterTag.slice(1).split("_")
  if (vals.length !== 7) {
    return false
  }
  return vals.every((v) => v.length > 0 && Number.isFinite(Number(v)))
}

/**
 * Returns whether a canonical `map2d:*` tile cache key requires non-identity 7-theme or 8-field
 * pixel grading. Icons (`map2d:icon:*`) and neutral satellite tiles (`map2d:satellite:f0:*`) skip
 * grading completely. Mirrors Rust `tile_grade::tile_key_needs_grading` exactly.
 */
export function tileKeyNeedsWorkerGrading(cacheKey: string): boolean {
  if (cacheKey.startsWith("map2d:icon:")) {
    return false
  }
  const parts = cacheKey.split(":")
  const isExt = parts[1] === "ext"
  const theme = (parts[isExt ? 2 : 1] ?? "").trim().toLowerCase()
  const filterTag = parts[isExt ? 3 : 2] ?? "f0"
  if ((theme === "satellite" || theme === "map-gis-satellite") && !hasActiveFilterTag(filterTag)) {
    return false
  }
  return true
}

/**
 * Offloads GeoJSON / `basemap-vectors` / `basemap-labels` parsing, Web Mercator projection,
 * `earcutr` triangulation, and border dissolution to the standalone `map2d_gis_worker.wasm`
 * Web Worker. Returns `null` when Workers are unavailable so callers fall back cleanly.
 */
export async function decodeGeoAssetInWorker(
  scope: string,
  json: string,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const worker = getOrSpawnGisWorker()
  if (!worker) return null
  try {
    return await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
      const id = nextRequestId++
      pendingTasks.set(id, { resolve, reject })
      const request: Map2dGisWorkerRequest = {
        id,
        kind: "decode-geo",
        scope,
        json,
      }
      worker.postMessage(request)
    })
  } catch {
    return null
  }
}

/**
 * Offloads 7-theme semantic color grading & 8-field filter RGBA processing to the standalone
 * `map2d_gis_worker.wasm` Web Worker using transferable `ArrayBuffer` zero-copy messaging.
 * Returns `null` when Workers are unavailable or fail so callers fall back cleanly.
 */
export async function gradeTileRgbaInWorker(
  cacheKey: string,
  rgba: Uint8Array,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const worker = getOrSpawnGisWorker()
  if (!worker) return null
  // Clone a tightly-sized transferable buffer so the caller retains `rgba` if fallback is needed.
  const copy = new Uint8Array(rgba.byteLength)
  copy.set(rgba)
  const transferBuf = copy.buffer
  try {
    return await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
      const id = nextRequestId++
      pendingTasks.set(id, { resolve, reject })
      const request: Map2dGisWorkerRequest = {
        id,
        kind: "grade-tile",
        cacheKey,
        buffer: transferBuf,
      }
      worker.postMessage(request, [transferBuf])
    })
  } catch {
    return null
  }
}

/** Reports whether the lazy GIS Worker has been spawned (useful for tests & diagnostics). */
export function isMap2dGisWorkerActive(): boolean {
  return workerInstance !== null
}

/** Terminates any running GIS Worker and resets state (mainly for cleanup/tests). */
export function resetMap2dGisWorkerForTests(): void {
  if (workerInstance) {
    workerInstance.terminate()
    workerInstance = null
  }
  workerDisabled = false
  rejectAllPending("GIS Worker reset")
}
