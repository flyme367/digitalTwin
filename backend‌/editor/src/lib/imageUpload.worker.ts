import { convertBytesToWebp, type WasmPicResult } from "@/lib/wasmPicCore"

export interface WorkerRequest {
  id: number
  buffer: ArrayBuffer
  quality: number
  maxDim?: number
}

export type WorkerResponse =
  | { id: number; ok: true; result: WasmPicResult }
  | { id: number; ok: false; error: string }

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void
}

const scope = globalThis as unknown as WorkerScope

scope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { id, buffer, quality, maxDim } = event.data
  try {
    const result = await convertBytesToWebp(new Uint8Array(buffer), quality, maxDim)
    scope.postMessage({ id, ok: true, result }, [result.bytes.buffer])
  } catch (error) {
    scope.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
