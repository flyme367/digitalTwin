import initWasm, { toWebpDetailed } from "@/vendor/wasm-pic/wasm_utils.js"
import wasmUrl from "@/vendor/wasm-pic/wasm_utils_bg.wasm?url"

export const DEFAULT_WEBP_QUALITY = 80

export interface WasmPicResult {
  bytes: Uint8Array<ArrayBuffer>
  width: number
  height: number
  quality: number
  lossless: boolean
  originalSize: number
  size: number
  reduction: number
}

let initPromise: Promise<void> | undefined

/** Initialize the wasm-pic module once and allow retry if loading fails. */
export function ensureWasmPicReady(): Promise<void> {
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

/** Convert raw image bytes to the smallest WebP output using wasm-pic. */
export async function convertBytesToWebp(
  input: Uint8Array,
  quality = DEFAULT_WEBP_QUALITY,
  maxDim?: number,
): Promise<WasmPicResult> {
  await ensureWasmPicReady()
  const out = toWebpDetailed(input, quality, maxDim)
  try {
    const bytes = new Uint8Array(out.data)
    return {
      bytes,
      width: out.width,
      height: out.height,
      quality: out.quality,
      lossless: out.lossless,
      originalSize: out.originalSize,
      size: out.size,
      reduction: out.reduction,
    }
  } finally {
    out.free()
  }
}
