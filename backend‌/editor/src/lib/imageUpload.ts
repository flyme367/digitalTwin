import type { WorkerRequest, WorkerResponse } from "@/lib/imageUpload.worker"
import { convertBytesToWebp, DEFAULT_WEBP_QUALITY, type WasmPicResult } from "@/lib/wasmPicCore"

export const IMAGE_UPLOAD_ACCEPT = "image/*,.qoi,.tga,.pnm,.hdr,.ff"
export const MEDIA_UPLOAD_ACCEPT = `${IMAGE_UPLOAD_ACCEPT},video/*`

export interface ImageUploadOptions {
  quality?: number
  maxDim?: number
}

export interface UploadedImage extends WasmPicResult {
  filename: string
}

const VIDEO_EXTENSION_RE = /\.(mp4|webm|mov|m4v|avi|mkv|ogv)$/i
const BROWSER_IMAGE_EXTENSION_RE = /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif|heic|heif|tiff?)$/i

let workerInstance: Worker | null = null
let workerDisabled = false
let nextRequestId = 1

const pendingRequests = new Map<
  number,
  { resolve: (result: WasmPicResult) => void; reject: (error: Error) => void }
>()

function rejectAllPending(reason: string) {
  for (const [, pending] of pendingRequests) {
    pending.reject(new Error(reason))
  }
  pendingRequests.clear()
}

function getWorker(): Worker | null {
  if (workerDisabled || typeof Worker === "undefined") {
    return null
  }
  if (!workerInstance) {
    try {
      const worker = new Worker(new URL("./imageUpload.worker.ts", import.meta.url), {
        type: "module",
      })
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const message = event.data
        const pending = pendingRequests.get(message.id)
        if (!pending) return
        pendingRequests.delete(message.id)
        if (message.ok) {
          pending.resolve(message.result)
        } else {
          pending.reject(new Error(message.error))
        }
      }
      worker.onerror = () => {
        workerDisabled = true
        workerInstance = null
        worker.terminate()
        rejectAllPending("图片压缩 Worker 运行失败")
      }
      workerInstance = worker
    } catch {
      workerDisabled = true
      return null
    }
  }
  return workerInstance
}

async function runWasmPic(
  bytes: Uint8Array<ArrayBuffer>,
  quality: number,
  maxDim?: number,
): Promise<WasmPicResult> {
  const worker = getWorker()
  if (!worker) {
    return convertBytesToWebp(bytes, quality, maxDim)
  }

  try {
    return await new Promise<WasmPicResult>((resolve, reject) => {
      const id = nextRequestId++
      pendingRequests.set(id, { resolve, reject })
      const request: WorkerRequest = {
        id,
        buffer: bytes.buffer,
        quality,
        maxDim,
      }
      worker.postMessage(request, [bytes.buffer])
    })
  } catch (error) {
    if (workerDisabled) {
      return convertBytesToWebp(bytes, quality, maxDim)
    }
    throw error
  }
}

function isBrowserRasterizableImage(file: File): boolean {
  return file.type.startsWith("image/") || BROWSER_IMAGE_EXTENSION_RE.test(file.name)
}

async function rasterizeImageToPngBytes(
  file: File,
  maxDim?: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof document === "undefined") {
    throw new Error("当前环境不支持浏览器图片解码")
  }
  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new Error("无法解码图片文件"))
      element.src = objectUrl
    })

    let width = img.naturalWidth || img.width || 1920
    let height = img.naturalHeight || img.height || 1080
    if (maxDim && maxDim > 0 && Math.max(width, height) > maxDim) {
      const scale = maxDim / Math.max(width, height)
      width = Math.max(1, Math.round(width * scale))
      height = Math.max(1, Math.round(height * scale))
    }

    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext("2d")
    if (!context) {
      throw new Error("无法创建画布上下文")
    }
    context.drawImage(img, 0, 0, width, height)

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (out) => (out ? resolve(out) : reject(new Error("图片栅格化失败"))),
        "image/png",
      )
    })
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message
  }
  return typeof error === "string" && error.trim() ? error : "图片转换失败"
}

/** Determine whether a picked media file is a video rather than an image. */
export function isVideoFile(file: File): boolean {
  if (file.type) {
    return file.type.startsWith("video/")
  }
  return VIDEO_EXTENSION_RE.test(file.name)
}

/** Normalize an uploaded image filename to carry a `.webp` extension. */
export function toWebpFilename(filename: string): string {
  const trimmed = filename.trim()
  if (!trimmed) return "image.webp"
  return /\.[^./\\]+$/.test(trimmed)
    ? trimmed.replace(/\.[^./\\]+$/, ".webp")
    : `${trimmed}.webp`
}

/** Format a byte length into a concise human-readable label. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/** Encode WebP bytes into a `data:image/webp;base64,...` URL without stack overflow on large buffers. */
export function bytesToWebpDataUrl(bytes: Uint8Array): string {
  const chunkSize = 0x2000
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)))
  }
  return `data:image/webp;base64,${btoa(chunks.join(""))}`
}

/** Create a `blob:` URL backed by a `image/webp` Blob. */
export function bytesToWebpObjectUrl(bytes: Uint8Array<ArrayBuffer>): string {
  return URL.createObjectURL(new Blob([bytes], { type: "image/webp" }))
}

/**
 * Process any uploaded image file through `wasm-pic` to produce minimal-size WebP bytes.
 * Falls back to browser rasterization + `wasm-pic` only for image formats not natively decoded
 * by Rust `image` (such as SVG or AVIF) so every image upload still passes through `wasm-pic`.
 */
export async function processImageUpload(
  file: File,
  options: ImageUploadOptions = {},
): Promise<UploadedImage> {
  if (file.size === 0) {
    throw new Error("图片文件为空")
  }
  const quality = options.quality ?? DEFAULT_WEBP_QUALITY
  const maxDim = options.maxDim
  const rawBuffer = await file.arrayBuffer()
  const rawBytes = new Uint8Array(rawBuffer)

  let result: WasmPicResult
  try {
    result = await runWasmPic(rawBytes, quality, maxDim)
  } catch (primaryError) {
    if (!isBrowserRasterizableImage(file)) {
      throw new Error(`图片处理失败：${toErrorMessage(primaryError)}`)
    }
    try {
      const pngBytes = await rasterizeImageToPngBytes(file, maxDim)
      result = await runWasmPic(pngBytes, quality, maxDim)
      result = {
        ...result,
        originalSize: file.size,
        reduction: file.size > 0 ? 100 * (1 - result.size / file.size) : 0,
      }
    } catch {
      throw new Error(`图片处理失败：${toErrorMessage(primaryError)}`)
    }
  }

  return {
    ...result,
    filename: toWebpFilename(file.name),
  }
}

/** Convert an uploaded image via `wasm-pic` and return a WebP Data URL. */
export async function uploadImageAsDataUrl(
  file: File,
  options?: ImageUploadOptions,
): Promise<UploadedImage & { dataUrl: string }> {
  const result = await processImageUpload(file, options)
  return {
    ...result,
    dataUrl: bytesToWebpDataUrl(result.bytes),
  }
}

/** Convert an uploaded image via `wasm-pic` and return a WebP Object URL. */
export async function uploadImageAsObjectUrl(
  file: File,
  options?: ImageUploadOptions,
): Promise<UploadedImage & { objectUrl: string }> {
  const result = await processImageUpload(file, options)
  return {
    ...result,
    objectUrl: bytesToWebpObjectUrl(result.bytes),
  }
}
