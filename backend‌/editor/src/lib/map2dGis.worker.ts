import {
  decodeGeoAssetBytes,
  ensureMap2dGisWasmReady,
  gradeTileRgbaBytes,
} from "@/lib/map2dGisCore"

export type Map2dGisWorkerRequest =
  | {
      id: number
      kind: "decode-geo"
      scope: string
      json: string
    }
  | {
      id: number
      kind: "grade-tile"
      cacheKey: string
      buffer: ArrayBuffer
    }

export type Map2dGisWorkerResponse =
  | {
      id: number
      ok: true
      kind: "decode-geo" | "grade-tile"
      buffer: ArrayBuffer
    }
  | {
      id: number
      ok: false
      fatal?: boolean
      error: string
    }

interface WorkerScope {
  onmessage: ((event: MessageEvent<Map2dGisWorkerRequest>) => void) | null
  postMessage(message: Map2dGisWorkerResponse, transfer?: Transferable[]): void
}

const scope = globalThis as unknown as WorkerScope

scope.onmessage = async (event: MessageEvent<Map2dGisWorkerRequest>) => {
  const req = event.data
  if (!req || typeof req.id !== "number") return

  try {
    await ensureMap2dGisWasmReady()
  } catch (error) {
    scope.postMessage({
      id: req.id,
      ok: false,
      fatal: true,
      error: error instanceof Error ? error.message : String(error),
    })
    return
  }

  try {
    if (req.kind === "decode-geo") {
      const encoded = await decodeGeoAssetBytes(req.scope, req.json)
      scope.postMessage(
        { id: req.id, ok: true, kind: "decode-geo", buffer: encoded.buffer },
        [encoded.buffer],
      )
      return
    }
    const graded = await gradeTileRgbaBytes(req.cacheKey, new Uint8Array(req.buffer))
    scope.postMessage(
      { id: req.id, ok: true, kind: "grade-tile", buffer: graded.buffer },
      [graded.buffer],
    )
  } catch (error) {
    scope.postMessage({
      id: req.id,
      ok: false,
      fatal: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
