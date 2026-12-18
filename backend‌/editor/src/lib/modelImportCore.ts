import initWasm, { optimizeModel } from "@/vendor/wasm-model/model_import_wasm.js"
import wasmUrl from "@/vendor/wasm-model/model_import_wasm_bg.wasm?url"

export type ModelOutputFormat = "glb" | "ply" | "splat"

export type ManifestNodeKind = "transformGroup" | "mesh" | "meshInstance"

export interface ModelImportOptions {
  weldVertices: boolean
  removeDegenerate: boolean
  generateNormals: boolean
  optimizeVertexCache: boolean
  detectInstances: boolean
  optimizeTextures: boolean
  maxTextureDim: number
  jpegQuality: number
  weldEpsilon: number
  /** Optional QEM mesh simplification target ratio (`0.1..=1.0`, `1.0` = keep 100%). */
  simplifyRatio: number
  /** Preserve static `.glb` bytes verbatim (keeping `TEXCOORD_1`, `texCoord`, and `KHR_materials_*`). */
  preserveOriginalGlb: boolean
}

export const DEFAULT_MODEL_IMPORT_OPTIONS: ModelImportOptions = {
  weldVertices: true,
  removeDegenerate: true,
  generateNormals: true,
  optimizeVertexCache: true,
  detectInstances: true,
  optimizeTextures: true,
  maxTextureDim: 1024,
  jpegQuality: 82,
  weldEpsilon: 1e-5,
  simplifyRatio: 1.0,
  preserveOriginalGlb: false,
}

export interface ManifestNode {
  index: number
  parentIndex: number | null
  name: string
  kind: ManifestNodeKind
  position: [number, number, number]
  rotationDeg: [number, number, number]
  scale: [number, number, number]
  meshIndex: number | null
  materialIndex: number | null
  vertexCount: number
  triangleCount: number
  boundsMin: [number, number, number] | null
  boundsMax: [number, number, number] | null
}

export interface ManifestMaterial {
  index: number
  name: string
  baseColorHex: string
  alpha: number
  metallic: number
  roughness: number
  emissiveHex: string
  doubleSided: boolean
  alphaMode: "opaque" | "mask" | "blend" | string
}

export interface ManifestInstanceGroup {
  meshIndex: number
  sourceName: string
  materialIndex: number | null
  nodeIndices: number[]
}

export interface ModelImportStats {
  originalBytes: number
  optimizedBytes: number
  byteReductionPct: number
  originalVertices: number
  optimizedVertices: number
  originalTriangles: number
  optimizedTriangles: number
  degenerateRemoved: number
  originalMeshCount: number
  uniqueMeshCount: number
  estimatedDrawCalls: number
  originalMaxTexturePx: number
  optimizedMaxTexturePx: number
  texturesOptimized: number
  preservedAnimations: boolean
  pointSplatCount: number
}

export interface ModelManifest {
  sourceFormat: string
  outputFormat: ModelOutputFormat
  nodes: ManifestNode[]
  materials: ManifestMaterial[]
  instanceGroups: ManifestInstanceGroup[]
  animationClips: string[]
  boundsMin: [number, number, number]
  boundsMax: [number, number, number]
  stats: ModelImportStats
  warnings: string[]
}

export interface ModelSidecarInput {
  name: string
  bytes: Uint8Array<ArrayBuffer>
}

export interface OptimizedModelOutput {
  bytes: Uint8Array<ArrayBuffer>
  filename: string
  format: ModelOutputFormat
  mimeType: string
  manifest: ModelManifest
}

let initPromise: Promise<void> | undefined

/** Initialize the standalone model-import WASM module once and allow retry on failure. */
export function ensureModelImportWasmReady(): Promise<void> {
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

/**
 * Parse, validate, optimize, and repack a 3D model into self-contained `.glb` (or `.ply`/`.splat`
 * passthrough) using the standalone `model-import-wasm` module.
 */
export async function optimizeModelBytes(
  filename: string,
  bytes: Uint8Array,
  sidecars: readonly ModelSidecarInput[] = [],
  options: Partial<ModelImportOptions> = {},
): Promise<OptimizedModelOutput> {
  await ensureModelImportWasmReady()
  const mergedOptions: ModelImportOptions = {
    ...DEFAULT_MODEL_IMPORT_OPTIONS,
    ...options,
  }
  const sidecarNames = sidecars.map((s) => s.name)
  const sidecarBlobs = sidecars.map((s) => s.bytes)
  const out = optimizeModel(
    filename,
    bytes,
    JSON.stringify(sidecarNames),
    sidecarBlobs,
    JSON.stringify(mergedOptions),
  )
  try {
    const rawOutputBytes = out.outputBytes
    const outputBytes: Uint8Array<ArrayBuffer> =
      rawOutputBytes.buffer instanceof ArrayBuffer &&
      rawOutputBytes.byteOffset === 0 &&
      rawOutputBytes.byteLength === rawOutputBytes.buffer.byteLength
        ? (rawOutputBytes as Uint8Array<ArrayBuffer>)
        : new Uint8Array(rawOutputBytes)
    const manifest = JSON.parse(out.manifestJson) as ModelManifest
    const rawFormat = out.outputFormat
    const format: ModelOutputFormat =
      rawFormat === "ply" || rawFormat === "splat" ? rawFormat : "glb"
    return {
      bytes: outputBytes,
      filename: out.outputFilename,
      format,
      mimeType: out.outputMime,
      manifest,
    }
  } finally {
    out.free()
  }
}
