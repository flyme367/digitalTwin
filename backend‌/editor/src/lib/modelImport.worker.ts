import {
  optimizeModelBytes,
  type ModelImportOptions,
  type OptimizedModelOutput,
} from "@/lib/modelImportCore"

export interface ModelImportWorkerSidecar {
  name: string
  buffer: ArrayBuffer
}

export interface ModelImportWorkerRequest {
  id: number
  filename: string
  buffer: ArrayBuffer
  sidecars: ModelImportWorkerSidecar[]
  options?: Partial<ModelImportOptions>
}

export type ModelImportWorkerResponse =
  | { id: number; ok: true; result: OptimizedModelOutput }
  | { id: number; ok: false; error: string }

interface WorkerScope {
  onmessage: ((event: MessageEvent<ModelImportWorkerRequest>) => void) | null
  postMessage(message: ModelImportWorkerResponse, transfer?: Transferable[]): void
}

const scope = globalThis as unknown as WorkerScope

scope.onmessage = async (event: MessageEvent<ModelImportWorkerRequest>) => {
  const { id, filename, buffer, sidecars, options } = event.data
  try {
    const result = await optimizeModelBytes(
      filename,
      new Uint8Array(buffer),
      sidecars.map((s) => ({
        name: s.name,
        bytes: new Uint8Array(s.buffer),
      })),
      options,
    )
    scope.postMessage({ id, ok: true, result }, [result.bytes.buffer])
  } catch (error) {
    scope.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
