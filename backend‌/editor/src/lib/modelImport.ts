import type {
  ModelImportWorkerRequest,
  ModelImportWorkerResponse,
  ModelImportWorkerSidecar,
} from "@/lib/modelImport.worker"
import {
  DEFAULT_MODEL_IMPORT_OPTIONS,
  optimizeModelBytes,
  type ModelImportOptions,
  type ModelManifest,
  type ModelSidecarInput,
  type OptimizedModelOutput,
} from "@/lib/modelImportCore"

export {
  DEFAULT_MODEL_IMPORT_OPTIONS,
  type ManifestInstanceGroup,
  type ManifestMaterial,
  type ManifestNode,
  type ManifestNodeKind,
  type ModelImportOptions,
  type ModelImportStats,
  type ModelManifest,
  type ModelOutputFormat,
  type OptimizedModelOutput,
} from "@/lib/modelImportCore"

/** Accept filter matching Shanhaibi `导入模型` modal + glTF/OBJ sidecars (`.bin`, `.mtl`, textures). */
export const MODEL_IMPORT_ACCEPT =
  ".glb,.gltf,.obj3,.obj,.stl,.ply,.splat,.fbx,.bin,.mtl,.png,.jpg,.jpeg,.webp,.bmp"

const PRIMARY_MODEL_PRIORITY: readonly string[] = [
  ".glb",
  ".gltf",
  ".obj3",
  ".obj",
  ".fbx",
  ".stl",
  ".splat",
  ".ply",
]

const UNSUPPORTED_DCC_EXTENSIONS = new Set([
  ".rvt",
  ".osgb",
  ".glbx",
  ".gltfx",
  ".dta",
  ".udatasmith",
])

export interface SplitModelFilesResult {
  primaryFile: File | null
  sidecarFiles: File[]
  error?: string
}

function getLowerExtension(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot >= 0 ? name.slice(dot).toLowerCase() : ""
}

/**
 * Splits a multi-file user selection into the primary 3D model file and companion sidecars
 * (e.g. `.gltf` + `.bin` + textures, or `.obj` + `.mtl` + textures).
 */
export function splitPrimaryModelAndSidecars(files: readonly File[]): SplitModelFilesResult {
  if (files.length === 0) {
    return { primaryFile: null, sidecarFiles: [], error: "请选择需要导入的 3D 模型文件" }
  }

  for (const priorityExt of PRIMARY_MODEL_PRIORITY) {
    const match = files.find((f) => getLowerExtension(f.name) === priorityExt)
    if (match) {
      return {
        primaryFile: match,
        sidecarFiles: files.filter((f) => f !== match),
      }
    }
  }

  const unsupported = files.find((f) => UNSUPPORTED_DCC_EXTENSIONS.has(getLowerExtension(f.name)))
  if (unsupported) {
    const ext = getLowerExtension(unsupported.name)
    return {
      primaryFile: null,
      sidecarFiles: [],
      error: `当前 Web 端暂不支持直接解析 ${ext.toUpperCase()} 格式，请在 Blender / 建模软件中导出为 .glb 后再导入。`,
    }
  }

  return {
    primaryFile: null,
    sidecarFiles: [],
    error: "未检测到受支持的 3D 模型主文件（支持 GLB / GLTF / FBX / OBJ / STL / PLY / SPLAT / OBJ3）。",
  }
}

let workerInstance: Worker | null = null
let workerDisabled = false
let nextRequestId = 1

const pendingRequests = new Map<
  number,
  { resolve: (result: OptimizedModelOutput) => void; reject: (error: Error) => void }
>()

function rejectAllPending(reason: string) {
  for (const [, pending] of pendingRequests) {
    pending.reject(new Error(reason))
  }
  pendingRequests.clear()
}

function getModelImportWorker(): Worker | null {
  if (workerDisabled || typeof Worker === "undefined") {
    return null
  }
  if (!workerInstance) {
    try {
      const worker = new Worker(new URL("./modelImport.worker.ts", import.meta.url), {
        type: "module",
      })
      worker.onmessage = (event: MessageEvent<ModelImportWorkerResponse>) => {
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
        rejectAllPending("模型优化 Worker 运行失败")
      }
      workerInstance = worker
    } catch {
      workerDisabled = true
      return null
    }
  }
  return workerInstance
}

/**
 * Optimizes a primary 3D model file (+ optional sidecars) off the main UI thread via the standalone
 * `model-import-wasm` Web Worker, with automatic main-thread fallback if Workers are unavailable.
 */
export async function optimizeModelFilesInWorker(
  primaryFile: File,
  sidecarFiles: readonly File[] = [],
  options: Partial<ModelImportOptions> = DEFAULT_MODEL_IMPORT_OPTIONS,
): Promise<OptimizedModelOutput> {
  const primaryBuffer = await primaryFile.arrayBuffer()
  const sidecarPairs = await Promise.all(
    sidecarFiles.map(async (file) => ({
      name: file.name,
      buffer: await file.arrayBuffer(),
    })),
  )

  const runOnMainThread = async (): Promise<OptimizedModelOutput> => {
    const primaryBytes = new Uint8Array(primaryBuffer.slice(0))
    const sidecars: ModelSidecarInput[] = sidecarPairs.map((item) => ({
      name: item.name,
      bytes: new Uint8Array(item.buffer.slice(0)),
    }))
    return optimizeModelBytes(primaryFile.name, primaryBytes, sidecars, options)
  }

  const worker = getModelImportWorker()
  if (!worker) {
    return runOnMainThread()
  }

  // Keep cloned fallback copies only if the worker itself crashes before producing a result.
  const workerPrimaryBuffer = primaryBuffer.slice(0)
  const workerSidecars: ModelImportWorkerSidecar[] = sidecarPairs.map((s) => ({
    name: s.name,
    buffer: s.buffer.slice(0),
  }))
  const transfers: Transferable[] = [
    workerPrimaryBuffer,
    ...workerSidecars.map((s) => s.buffer),
  ]

  try {
    return await new Promise<OptimizedModelOutput>((resolve, reject) => {
      const id = nextRequestId++
      pendingRequests.set(id, { resolve, reject })
      const request: ModelImportWorkerRequest = {
        id,
        filename: primaryFile.name,
        buffer: workerPrimaryBuffer,
        sidecars: workerSidecars,
        options,
      }
      worker.postMessage(request, transfers)
    })
  } catch (error) {
    if (workerDisabled) {
      return runOnMainThread()
    }
    throw error
  }
}

const ENCRYPTED_B8_GLB_HEX_PREFIX = "7368616e68616962692e636f6d"

/**
 * Detects whether the first >= 46 bytes of a `.glb` belong to an encrypted ShanHaiBi (`B8`)
 * asset (`"glTF"` magic + `"7368616e68616962692e636f6d"` JSON chunk prefix).
 */
export function isEncryptedShanhaibiGlbHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 46) return false
  if (
    bytes[0] !== 0x67 ||
    bytes[1] !== 0x6c ||
    bytes[2] !== 0x54 ||
    bytes[3] !== 0x46
  ) {
    return false
  }
  for (let i = 0; i < ENCRYPTED_B8_GLB_HEX_PREFIX.length; i += 1) {
    if (bytes[20 + i] !== ENCRYPTED_B8_GLB_HEX_PREFIX.charCodeAt(i)) {
      return false
    }
  }
  return true
}

export type InspectModelUrlOutcome =
  | { kind: "ok"; manifest: ModelManifest }
  | { kind: "encrypted-b8" }

/**
 * Fetches an already-hosted `.glb` / `.obj` / `.stl` / `.ply` / `.splat` URL and inspects its
 * sub-mesh / material / instance hierarchy off the main thread via the standalone WASM worker.
 * Streams the first chunk and immediately cancels (`reader.cancel()`) if the header is an
 * encrypted `B8` `.glb`, avoiding 100MB+ downloads even on servers without `206 Range` support.
 */
export async function inspectModelManifestFromUrl(
  assetUrl: string,
  fileNameHint?: string,
): Promise<InspectModelUrlOutcome> {
  const response = await fetch(assetUrl)
  if (!response.ok) {
    throw new Error(`加载模型文件失败 (HTTP ${response.status})`)
  }

  let fullBytes: Uint8Array
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let totalLen = 0
    let checkedHeader = false
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        chunks.push(value)
        totalLen += value.byteLength
        if (!checkedHeader && totalLen >= 46) {
          checkedHeader = true
          const headerProbe =
            chunks.length === 1
              ? chunks[0]!
              : (() => {
                  const merged = new Uint8Array(totalLen)
                  let off = 0
                  for (const c of chunks) {
                    merged.set(c, off)
                    off += c.byteLength
                  }
                  return merged
                })()
          if (isEncryptedShanhaibiGlbHeader(headerProbe)) {
            await reader.cancel().catch(() => {})
            return { kind: "encrypted-b8" }
          }
        }
      }
    }
    fullBytes = new Uint8Array(totalLen)
    let offset = 0
    for (const c of chunks) {
      fullBytes.set(c, offset)
      offset += c.byteLength
    }
  } else {
    fullBytes = new Uint8Array(await response.arrayBuffer())
    if (isEncryptedShanhaibiGlbHeader(fullBytes)) {
      return { kind: "encrypted-b8" }
    }
  }

  const rawBase =
    fileNameHint?.trim() ||
    assetUrl.split("?")[0]?.split("#")[0]?.split("/").pop()?.trim() ||
    "scene.glb"
  const fileName = getLowerExtension(rawBase) ? rawBase : `${rawBase}.glb`
  const exactBuffer = fullBytes.buffer.slice(
    fullBytes.byteOffset,
    fullBytes.byteOffset + fullBytes.byteLength,
  ) as ArrayBuffer
  const file = new File([exactBuffer], fileName)
  const result = await optimizeModelFilesInWorker(file, [], {
    weldVertices: false,
    removeDegenerate: false,
    generateNormals: false,
    optimizeVertexCache: false,
    detectInstances: true,
    optimizeTextures: false,
    simplifyRatio: 1,
  })
  return { kind: "ok", manifest: result.manifest }
}

/** Human-readable byte formatter for the import stats banner. */
export function formatModelBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B"
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
