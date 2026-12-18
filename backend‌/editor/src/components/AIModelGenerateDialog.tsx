import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react"
import { ImagePlus, Loader2, Sparkles, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import type { ModelManifest, OptimizedModelOutput } from "@/lib/modelImportCore"
import { cn } from "@/lib/utils"

export type AiModelGenerationKind = "textured" | "lowpoly" | "clay"

export const AI_MODEL_GENERATION_KINDS: readonly {
  value: AiModelGenerationKind
  label: string
}[] = [
  { value: "textured", label: "纹理模型" },
  { value: "lowpoly", label: "低面模型" },
  { value: "clay", label: "白模" },
]

export const AI_MODEL_FACE_MIN = 3000
export const AI_MODEL_FACE_MAX = 1500000
export const AI_MODEL_FACE_DEFAULT = 100000
export const AI_MODEL_MAX_IMAGE_BYTES = 6 * 1024 * 1024
export const AI_MODEL_IMAGE_ACCEPT = "image/png,image/jpeg,image/jpg,image/webp"

const ALLOWED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"])
const ALLOWED_MIMES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp"])

export interface AiModelGenerateSubmitPayload {
  modelName: string
  targetFaces: number
  generationKind: AiModelGenerationKind
  referenceImageFile: File
  thumbnailDataUrl: string
  optimized: OptimizedModelOutput
}

export interface AIModelGenerateDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialPoints?: number
  pointsRemain?: number
  onConsumePoints?: (cost: number) => void
  onGenerate: (payload: AiModelGenerateSubmitPayload) => Promise<string | null>
  onSubmittingChange?: (submitting: boolean) => void
}

export function formatDefaultAiModelName(nowMs = Date.now()): string {
  return `AI模型_${Math.floor(nowMs)}`
}

export function clampAiModelFaceCount(raw: number): number {
  if (!Number.isFinite(raw)) return AI_MODEL_FACE_DEFAULT
  return Math.max(AI_MODEL_FACE_MIN, Math.min(AI_MODEL_FACE_MAX, Math.round(raw)))
}

export function validateAiModelReferenceImage(file: {
  name: string
  size: number
  type?: string
} | null): string | null {
  if (!file) {
    return "请先选择参考图片"
  }
  const dot = file.name.lastIndexOf(".")
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : ""
  const mime = (file.type ?? "").toLowerCase()
  const extOk = ALLOWED_EXTENSIONS.has(ext)
  const mimeOk = mime.length > 0 && ALLOWED_MIMES.has(mime)
  if (!extOk && !mimeOk) {
    return "仅支持上传png/jpg/jpeg/webp格式图片"
  }
  if (file.size <= 0) {
    return "参考图片内容为空，请重新选择"
  }
  if (file.size > AI_MODEL_MAX_IMAGE_BYTES) {
    return "图片大小不能超过6M"
  }
  return null
}

function normalizeImageMimeType(fileName: string, rawMime?: string): string {
  const lowerMime = (rawMime ?? "").toLowerCase()
  if (lowerMime === "image/png") return "image/png"
  if (lowerMime === "image/webp") return "image/webp"
  if (lowerMime === "image/jpeg" || lowerMime === "image/jpg") return "image/jpeg"
  const lower = fileName.toLowerCase()
  if (lower.endsWith(".png")) return "image/png"
  if (lower.endsWith(".webp")) return "image/webp"
  return "image/jpeg"
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  const toByte = (c: number) =>
    Math.max(0, Math.min(255, Math.round(c * 255)))
      .toString(16)
      .padStart(2, "0")
  return `#${toByte(rgb[0])}${toByte(rgb[1])}${toByte(rgb[2])}`
}

function deriveDeterministicAccentFromBytes(bytes: Uint8Array): [number, number, number] {
  if (bytes.length === 0) return [0.32, 0.62, 0.92]
  let h1 = 2166136261
  const step = Math.max(1, Math.floor(bytes.length / 96))
  for (let i = 0; i < bytes.length; i += step) {
    h1 ^= bytes[i]!
    h1 = Math.imul(h1, 16777619) >>> 0
  }
  const r = 0.25 + ((h1 & 0xff) / 255) * 0.6
  const g = 0.28 + (((h1 >>> 8) & 0xff) / 255) * 0.58
  const b = 0.3 + (((h1 >>> 16) & 0xff) / 255) * 0.62
  return [Number(r.toFixed(3)), Number(g.toFixed(3)), Number(b.toFixed(3))]
}

interface MeshBuildBuffers {
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint16Array
  min: [number, number, number]
  max: [number, number, number]
}

function buildSculptedLatheMesh(params: {
  radialSegments: number
  ringSegments: number
  faceted: boolean
}): MeshBuildBuffers {
  const radial = Math.max(6, Math.min(48, Math.round(params.radialSegments)))
  const rings = Math.max(5, Math.min(32, Math.round(params.ringSegments)))
  const profile = (t: number): { y: number; r: number } => {
    // Organic sculpted figurine / vessel silhouette sitting cleanly on y = 0.14 pedestal top
    const y = 0.14 + t * 1.86
    const waist = 0.42 + 0.26 * Math.sin(t * Math.PI * 1.15) - 0.12 * Math.cos(t * Math.PI * 2.4)
    const capTaper = t > 0.88 ? Math.max(0.04, ((1 - t) / 0.12) * waist) : t < 0.06 ? (t / 0.06) * waist : waist
    return { y, r: Math.max(0.03, capTaper) }
  }

  if (params.faceted) {
    const posList: number[] = []
    const normList: number[] = []
    const uvList: number[] = []
    const idxList: number[] = []
    let vCursor = 0
    const pushTri = (
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number],
      uva: [number, number],
      uvb: [number, number],
      uvc: [number, number],
    ) => {
      const abx = b[0] - a[0]
      const aby = b[1] - a[1]
      const abz = b[2] - a[2]
      const acx = c[0] - a[0]
      const acy = c[1] - a[1]
      const acz = c[2] - a[2]
      let nx = aby * acz - abz * acy
      let ny = abz * acx - abx * acz
      let nz = abx * acy - aby * acx
      const len = Math.hypot(nx, ny, nz) || 1
      nx /= len
      ny /= len
      nz /= len
      for (const [p, uv] of [
        [a, uva],
        [b, uvb],
        [c, uvc],
      ] as const) {
        posList.push(p[0], p[1], p[2])
        normList.push(nx, ny, nz)
        uvList.push(uv[0], uv[1])
      }
      idxList.push(vCursor, vCursor + 1, vCursor + 2)
      vCursor += 3
    }

    for (let rIdx = 0; rIdx < rings; rIdx += 1) {
      const t0 = rIdx / rings
      const t1 = (rIdx + 1) / rings
      const p0 = profile(t0)
      const p1 = profile(t1)
      for (let sIdx = 0; sIdx < radial; sIdx += 1) {
        const u0 = sIdx / radial
        const u1 = (sIdx + 1) / radial
        const a0 = u0 * Math.PI * 2
        const a1 = u1 * Math.PI * 2
        const v00: [number, number, number] = [Math.cos(a0) * p0.r, p0.y, Math.sin(a0) * p0.r]
        const v10: [number, number, number] = [Math.cos(a1) * p0.r, p0.y, Math.sin(a1) * p0.r]
        const v01: [number, number, number] = [Math.cos(a0) * p1.r, p1.y, Math.sin(a0) * p1.r]
        const v11: [number, number, number] = [Math.cos(a1) * p1.r, p1.y, Math.sin(a1) * p1.r]
        pushTri(v00, v01, v11, [u0, 1 - t0], [u0, 1 - t1], [u1, 1 - t1])
        pushTri(v00, v11, v10, [u0, 1 - t0], [u1, 1 - t1], [u1, 1 - t0])
      }
    }
    return finalizeMeshBuffers(posList, normList, uvList, idxList)
  }

  const cols = radial + 1
  const rows = rings + 1
  const posList: number[] = []
  const normList: number[] = []
  const uvList: number[] = []
  const idxList: number[] = []
  for (let rIdx = 0; rIdx < rows; rIdx += 1) {
    const t = rIdx / rings
    const cur = profile(t)
    const prev = profile(Math.max(0, t - 0.02))
    const next = profile(Math.min(1, t + 0.02))
    const dr = next.r - prev.r
    const dy = next.y - prev.y
    for (let sIdx = 0; sIdx < cols; sIdx += 1) {
      const u = sIdx / radial
      const theta = u * Math.PI * 2
      const cos = Math.cos(theta)
      const sin = Math.sin(theta)
      posList.push(cos * cur.r, cur.y, sin * cur.r)
      let nx = cos * dy
      let ny = -dr
      let nz = sin * dy
      const len = Math.hypot(nx, ny, nz) || 1
      nx /= len
      ny /= len
      nz /= len
      normList.push(nx, ny, nz)
      uvList.push(u, 1 - t)
    }
  }
  for (let rIdx = 0; rIdx < rings; rIdx += 1) {
    for (let sIdx = 0; sIdx < radial; sIdx += 1) {
      const i0 = rIdx * cols + sIdx
      const i1 = i0 + 1
      const i2 = (rIdx + 1) * cols + sIdx
      const i3 = i2 + 1
      idxList.push(i0, i2, i3, i0, i3, i1)
    }
  }
  return finalizeMeshBuffers(posList, normList, uvList, idxList)
}

function buildPedestalDiscMesh(): MeshBuildBuffers {
  const segs = 24
  const r = 0.72
  const h = 0.14
  const posList: number[] = []
  const normList: number[] = []
  const uvList: number[] = []
  const idxList: number[] = []

  // Top cap center (index 0)
  posList.push(0, h, 0)
  normList.push(0, 1, 0)
  uvList.push(0.5, 0.5)
  for (let i = 0; i <= segs; i += 1) {
    const u = i / segs
    const a = u * Math.PI * 2
    const x = Math.cos(a) * r
    const z = Math.sin(a) * r
    posList.push(x, h, z)
    normList.push(0, 1, 0)
    uvList.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5)
  }
  for (let i = 0; i < segs; i += 1) {
    idxList.push(0, 1 + i + 1, 1 + i)
  }

  // Side wall
  const sideBase = posList.length / 3
  for (let i = 0; i <= segs; i += 1) {
    const u = i / segs
    const a = u * Math.PI * 2
    const cos = Math.cos(a)
    const sin = Math.sin(a)
    posList.push(cos * r, h, sin * r, cos * r, 0, sin * r)
    normList.push(cos, 0, sin, cos, 0, sin)
    uvList.push(u, 0, u, 1)
  }
  for (let i = 0; i < segs; i += 1) {
    const top0 = sideBase + i * 2
    const bot0 = top0 + 1
    const top1 = top0 + 2
    const bot1 = top0 + 3
    idxList.push(top0, bot0, bot1, top0, bot1, top1)
  }

  return finalizeMeshBuffers(posList, normList, uvList, idxList)
}

function finalizeMeshBuffers(
  posList: readonly number[],
  normList: readonly number[],
  uvList: readonly number[],
  idxList: readonly number[],
): MeshBuildBuffers {
  const positions = Float32Array.from(posList)
  const normals = Float32Array.from(normList)
  const uvs = Float32Array.from(uvList)
  const indices = Uint16Array.from(idxList)
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!
    const y = positions[i + 1]!
    const z = positions[i + 2]!
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  return {
    positions,
    normals,
    uvs,
    indices,
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  }
}

function pad4(len: number): number {
  return (4 - (len & 3)) & 3
}

/**
 * Pure TypeScript binary glTF 2.0 (`.glb`) synthesizer producing a valid two-mesh PBR model
 * (`主体` + `底座`, `originAtBase` at `y = 0`) matching the requested ShanHaiBi `AI生成模型`
 * generation mode (`纹理模型` embeds reference image texture; `低面模型` builds faceted low-poly;
 * `白模` builds matte neutral clay).
 */
export function synthesizeAiModelGlb(params: {
  modelName: string
  targetFaces: number
  generationKind: AiModelGenerationKind
  imageBytes: Uint8Array
  imageMimeType: string
  dominantColor?: readonly [number, number, number]
}): OptimizedModelOutput {
  const cleanName = params.modelName.trim() || formatDefaultAiModelName()
  const clampedFaces = clampAiModelFaceCount(params.targetFaces)
  const isLowPoly = params.generationKind === "lowpoly"
  const isClay = params.generationKind === "clay"
  const isTextured = params.generationKind === "textured"

  const densityScale = Math.min(1, Math.max(0, Math.log10(clampedFaces / 3000) / Math.log10(500)))
  const bodyMesh = buildSculptedLatheMesh({
    radialSegments: isLowPoly ? 8 : Math.round(18 + densityScale * 18),
    ringSegments: isLowPoly ? 6 : Math.round(12 + densityScale * 12),
    faceted: isLowPoly,
  })
  const baseMesh = buildPedestalDiscMesh()

  const accent = params.dominantColor ?? deriveDeterministicAccentFromBytes(params.imageBytes)
  const bodyColor: [number, number, number, number] = isClay
    ? [0.898, 0.906, 0.922, 1.0]
    : isTextured && params.imageBytes.length > 0
      ? [1.0, 1.0, 1.0, 1.0]
      : [accent[0], accent[1], accent[2], 1.0]
  const baseColor: [number, number, number, number] = isClay
    ? [0.76, 0.78, 0.81, 1.0]
    : [0.2, 0.24, 0.3, 1.0]

  const chunks: Uint8Array[] = []
  const bufferViews: Array<{ buffer: number; byteOffset: number; byteLength: number; target?: number }> = []
  const accessors: Array<Record<string, unknown>> = []
  let byteOffset = 0

  const appendTypedChunk = (raw: Uint8Array, target?: number): number => {
    const viewIndex = bufferViews.length
    const padding = pad4(raw.byteLength)
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: raw.byteLength,
      ...(target !== undefined ? { target } : {}),
    })
    chunks.push(raw)
    if (padding > 0) {
      chunks.push(new Uint8Array(padding))
    }
    byteOffset += raw.byteLength + padding
    return viewIndex
  }

  const appendMeshAccessors = (m: MeshBuildBuffers) => {
    const posView = appendTypedChunk(
      new Uint8Array(m.positions.buffer, m.positions.byteOffset, m.positions.byteLength),
      34962,
    )
    const normView = appendTypedChunk(
      new Uint8Array(m.normals.buffer, m.normals.byteOffset, m.normals.byteLength),
      34962,
    )
    const uvView = appendTypedChunk(
      new Uint8Array(m.uvs.buffer, m.uvs.byteOffset, m.uvs.byteLength),
      34962,
    )
    const idxView = appendTypedChunk(
      new Uint8Array(m.indices.buffer, m.indices.byteOffset, m.indices.byteLength),
      34963,
    )

    const posAcc = accessors.length
    accessors.push({
      bufferView: posView,
      componentType: 5126,
      count: m.positions.length / 3,
      type: "VEC3",
      min: m.min,
      max: m.max,
    })
    const normAcc = accessors.length
    accessors.push({
      bufferView: normView,
      componentType: 5126,
      count: m.normals.length / 3,
      type: "VEC3",
    })
    const uvAcc = accessors.length
    accessors.push({
      bufferView: uvView,
      componentType: 5126,
      count: m.uvs.length / 2,
      type: "VEC2",
    })
    const idxAcc = accessors.length
    accessors.push({
      bufferView: idxView,
      componentType: 5123,
      count: m.indices.length,
      type: "SCALAR",
    })
    return { posAcc, normAcc, uvAcc, idxAcc }
  }

  const bodyAcc = appendMeshAccessors(bodyMesh)
  const baseAcc = appendMeshAccessors(baseMesh)

  let embeddedImgView: number | null = null
  const mimeType = normalizeImageMimeType("ref", params.imageMimeType)
  if (isTextured && params.imageBytes.length > 0) {
    embeddedImgView = appendTypedChunk(params.imageBytes)
  }

  const bodyMatName = isClay ? "AI白模材质" : isLowPoly ? "AI低面材质" : "AI纹理材质"
  const baseMatName = "AI底座材质"
  const gltfJson: Record<string, unknown> = {
    asset: {
      version: "2.0",
      generator: "sculta-ai-model-v4714",
    },
    scene: 0,
    scenes: [{ name: cleanName, nodes: [0] }],
    nodes: [
      {
        name: cleanName,
        children: [1, 2],
      },
      {
        name: `${cleanName}_主体`,
        mesh: 0,
      },
      {
        name: `${cleanName}_底座`,
        mesh: 1,
      },
    ],
    meshes: [
      {
        name: `${cleanName}_主体`,
        primitives: [
          {
            attributes: {
              POSITION: bodyAcc.posAcc,
              NORMAL: bodyAcc.normAcc,
              TEXCOORD_0: bodyAcc.uvAcc,
            },
            indices: bodyAcc.idxAcc,
            material: 0,
          },
        ],
      },
      {
        name: `${cleanName}_底座`,
        primitives: [
          {
            attributes: {
              POSITION: baseAcc.posAcc,
              NORMAL: baseAcc.normAcc,
              TEXCOORD_0: baseAcc.uvAcc,
            },
            indices: baseAcc.idxAcc,
            material: 1,
          },
        ],
      },
    ],
    materials: [
      {
        name: bodyMatName,
        pbrMetallicRoughness: {
          baseColorFactor: bodyColor,
          metallicFactor: isClay ? 0.04 : isLowPoly ? 0.18 : 0.12,
          roughnessFactor: isClay ? 0.82 : isLowPoly ? 0.48 : 0.52,
          ...(embeddedImgView !== null ? { baseColorTexture: { index: 0 } } : {}),
        },
      },
      {
        name: baseMatName,
        pbrMetallicRoughness: {
          baseColorFactor: baseColor,
          metallicFactor: 0.25,
          roughnessFactor: 0.45,
        },
      },
    ],
    ...(embeddedImgView !== null
      ? {
          samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
          images: [{ bufferView: embeddedImgView, mimeType }],
          textures: [{ sampler: 0, source: 0 }],
        }
      : {}),
    accessors,
    bufferViews,
    buffers: [{ byteLength: byteOffset }],
  }

  const encoder = new TextEncoder()
  const jsonRaw = encoder.encode(JSON.stringify(gltfJson))
  const jsonPad = pad4(jsonRaw.byteLength)
  const jsonChunkLen = jsonRaw.byteLength + jsonPad

  const totalByteLength = 12 + 8 + jsonChunkLen + 8 + byteOffset
  const glbBuffer = new ArrayBuffer(totalByteLength)
  const glbBytes = new Uint8Array(glbBuffer)
  const dv = new DataView(glbBuffer)

  // GLB Header: magic `glTF` (0x46546C67), version 2, totalLength
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, totalByteLength, true)

  // Chunk 0: JSON (0x4E4F534A)
  dv.setUint32(12, jsonChunkLen, true)
  dv.setUint32(16, 0x4e4f534a, true)
  glbBytes.set(jsonRaw, 20)
  for (let i = 0; i < jsonPad; i += 1) {
    glbBytes[20 + jsonRaw.byteLength + i] = 0x20
  }

  // Chunk 1: BIN (0x004E4942)
  const binHeaderOffset = 20 + jsonChunkLen
  dv.setUint32(binHeaderOffset, byteOffset, true)
  dv.setUint32(binHeaderOffset + 4, 0x004e4942, true)
  let writeCursor = binHeaderOffset + 8
  for (const part of chunks) {
    glbBytes.set(part, writeCursor)
    writeCursor += part.byteLength
  }

  const bodyVerts = bodyMesh.positions.length / 3
  const bodyTris = bodyMesh.indices.length / 3
  const baseVerts = baseMesh.positions.length / 3
  const baseTris = baseMesh.indices.length / 3
  const totalVerts = bodyVerts + baseVerts
  const totalTris = bodyTris + baseTris
  const unionMin: [number, number, number] = [
    Math.min(bodyMesh.min[0], baseMesh.min[0]),
    Math.min(bodyMesh.min[1], baseMesh.min[1]),
    Math.min(bodyMesh.min[2], baseMesh.min[2]),
  ]
  const unionMax: [number, number, number] = [
    Math.max(bodyMesh.max[0], baseMesh.max[0]),
    Math.max(bodyMesh.max[1], baseMesh.max[1]),
    Math.max(bodyMesh.max[2], baseMesh.max[2]),
  ]

  const bodyHex = isClay ? "#e5e7eb" : rgbToHex(accent)
  const baseHex = isClay ? "#c2c7cf" : "#333d4d"
  const asciiStem = cleanName.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "")
  const safeFileStem = asciiStem ? `${asciiStem}_${params.generationKind}` : `ai_model_${params.generationKind}`
  const manifest: ModelManifest = {
    sourceFormat: "glb",
    outputFormat: "glb",
    nodes: [
      {
        index: 0,
        parentIndex: null,
        name: cleanName,
        kind: "transformGroup",
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        meshIndex: null,
        materialIndex: null,
        vertexCount: 0,
        triangleCount: 0,
        boundsMin: unionMin,
        boundsMax: unionMax,
      },
      {
        index: 1,
        parentIndex: 0,
        name: `${cleanName}_主体`,
        kind: "mesh",
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        meshIndex: 0,
        materialIndex: 0,
        vertexCount: bodyVerts,
        triangleCount: bodyTris,
        boundsMin: bodyMesh.min,
        boundsMax: bodyMesh.max,
      },
      {
        index: 2,
        parentIndex: 0,
        name: `${cleanName}_底座`,
        kind: "mesh",
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        meshIndex: 1,
        materialIndex: 1,
        vertexCount: baseVerts,
        triangleCount: baseTris,
        boundsMin: baseMesh.min,
        boundsMax: baseMesh.max,
      },
    ],
    materials: [
      {
        index: 0,
        name: bodyMatName,
        baseColorHex: bodyHex,
        alpha: 1,
        metallic: isClay ? 0.04 : isLowPoly ? 0.18 : 0.12,
        roughness: isClay ? 0.82 : isLowPoly ? 0.48 : 0.52,
        emissiveHex: "#000000",
        doubleSided: false,
        alphaMode: "opaque",
      },
      {
        index: 1,
        name: baseMatName,
        baseColorHex: baseHex,
        alpha: 1,
        metallic: 0.25,
        roughness: 0.45,
        emissiveHex: "#000000",
        doubleSided: false,
        alphaMode: "opaque",
      },
    ],
    instanceGroups: [],
    animationClips: [],
    boundsMin: unionMin,
    boundsMax: unionMax,
    stats: {
      originalBytes: glbBytes.byteLength,
      optimizedBytes: glbBytes.byteLength,
      byteReductionPct: 0,
      originalVertices: totalVerts,
      optimizedVertices: totalVerts,
      originalTriangles: totalTris,
      optimizedTriangles: totalTris,
      degenerateRemoved: 0,
      originalMeshCount: 2,
      uniqueMeshCount: 2,
      estimatedDrawCalls: 2,
      originalMaxTexturePx: isTextured ? 512 : 0,
      optimizedMaxTexturePx: isTextured ? 512 : 0,
      texturesOptimized: 0,
      preservedAnimations: false,
      pointSplatCount: 0,
    },
    warnings: [],
  }

  return {
    bytes: glbBytes,
    filename: `${safeFileStem}.glb`,
    format: "glb",
    mimeType: "model/gltf-binary",
    manifest,
  }
}

async function readFileAsDataUrl(file: File): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "")
    reader.onerror = () => reject(new Error("读取参考图片失败"))
    reader.readAsDataURL(file)
  })
}

async function sampleDominantColorInBrowser(dataUrl: string): Promise<[number, number, number] | undefined> {
  if (typeof Image === "undefined" || typeof document === "undefined" || !dataUrl) {
    return undefined
  }
  return await new Promise<[number, number, number] | undefined>((resolve) => {
    const img = new Image()
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas")
        canvas.width = 16
        canvas.height = 16
        const ctx = canvas.getContext("2d")
        if (!ctx) {
          resolve(undefined)
          return
        }
        ctx.drawImage(img, 0, 0, 16, 16)
        const data = ctx.getImageData(0, 0, 16, 16).data
        let r = 0
        let g = 0
        let b = 0
        let count = 0
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3]!
          if (a < 32) continue
          r += data[i]!
          g += data[i + 1]!
          b += data[i + 2]!
          count += 1
        }
        if (count === 0) {
          resolve(undefined)
          return
        }
        resolve([
          Number((r / (count * 255)).toFixed(3)),
          Number((g / (count * 255)).toFixed(3)),
          Number((b / (count * 255)).toFixed(3)),
        ])
      } catch {
        resolve(undefined)
      }
    }
    img.onerror = () => resolve(undefined)
    img.src = dataUrl
  })
}

/**
 * Inner body of ShanHaiBi v4.7.14 `AI生成模型` dialog (`600px` modal), exported separately
 * so SSR tests can render and assert exact labels, limits, and controls directly.
 */
export function AIModelGenerateDialogBody({
  onOpenChange,
  initialPoints = 100,
  pointsRemain: controlledPoints,
  onConsumePoints,
  onGenerate,
  onSubmittingChange,
}: AIModelGenerateDialogProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string>("")
  const [modelName, setModelName] = useState<string>(() => formatDefaultAiModelName())
  const [faceCount, setFaceCount] = useState<number>(AI_MODEL_FACE_DEFAULT)
  const [faceDraft, setFaceDraft] = useState<string>(String(AI_MODEL_FACE_DEFAULT))
  const [generationKind, setGenerationKind] = useState<AiModelGenerationKind>("textured")
  const [localPointsRemain, setLocalPointsRemain] = useState<number>(initialPoints)
  const pointsRemain = controlledPoints ?? localPointsRemain
  const [isDragging, setIsDragging] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  function updateSubmitting(next: boolean) {
    setSubmitting(next)
    onSubmittingChange?.(next)
  }

  function resetFormState() {
    setSelectedFile(null)
    setPreviewUrl("")
    setModelName(formatDefaultAiModelName())
    setFaceCount(AI_MODEL_FACE_DEFAULT)
    setFaceDraft(String(AI_MODEL_FACE_DEFAULT))
    setGenerationKind("textured")
    setIsDragging(false)
    updateSubmitting(false)
    setErrorMsg(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ""
    }
  }

  function handleClose() {
    resetFormState()
    onOpenChange(false)
  }

  async function acceptCandidateFile(file: File | undefined) {
    if (!file) return
    const validationErr = validateAiModelReferenceImage(file)
    if (validationErr) {
      setErrorMsg(validationErr)
      return
    }
    setSelectedFile(file)
    setErrorMsg(null)
    try {
      const dataUrl = await readFileAsDataUrl(file)
      setPreviewUrl(dataUrl)
    } catch {
      setPreviewUrl("")
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""
    void acceptCandidateFile(file)
  }

  function handleDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault()
    event.stopPropagation()
    setIsDragging(false)
    if (submitting) return
    const file = event.dataTransfer.files?.[0]
    void acceptCandidateFile(file)
  }

  function commitFaceDraft(raw: string) {
    const trimmed = raw.trim()
    const next =
      trimmed === "" ? AI_MODEL_FACE_DEFAULT : clampAiModelFaceCount(Number(trimmed))
    setFaceCount(next)
    setFaceDraft(String(next))
  }

  async function handleConfirmGenerate() {
    const validationErr = validateAiModelReferenceImage(selectedFile)
    if (validationErr || !selectedFile) {
      setErrorMsg(validationErr ?? "请先选择参考图片")
      return
    }
    if (pointsRemain <= 0) {
      setErrorMsg("积分余额不足")
      return
    }
    const trimmedName = modelName.trim() || formatDefaultAiModelName()
    const trimmedFaceDraft = faceDraft.trim()
    const targetFaces =
      trimmedFaceDraft === ""
        ? AI_MODEL_FACE_DEFAULT
        : clampAiModelFaceCount(Number(trimmedFaceDraft))
    setFaceCount(targetFaces)
    setFaceDraft(String(targetFaces))
    updateSubmitting(true)
    setErrorMsg(null)

    try {
      const buf = await selectedFile.arrayBuffer()
      const imageBytes = new Uint8Array(buf)
      const dataUrl = previewUrl || (await readFileAsDataUrl(selectedFile))
      const dominantColor = await sampleDominantColorInBrowser(dataUrl)
      const optimized = synthesizeAiModelGlb({
        modelName: trimmedName,
        targetFaces,
        generationKind,
        imageBytes,
        imageMimeType: normalizeImageMimeType(selectedFile.name, selectedFile.type),
        ...(dominantColor ? { dominantColor } : {}),
      })
      const err = await onGenerate({
        modelName: trimmedName,
        targetFaces,
        generationKind,
        referenceImageFile: selectedFile,
        thumbnailDataUrl: dataUrl,
        optimized,
      })
      if (err) {
        setErrorMsg(err)
        updateSubmitting(false)
        return
      }
      if (onConsumePoints) {
        onConsumePoints(10)
      } else {
        setLocalPointsRemain((prev) => Math.max(0, prev - 10))
      }
      resetFormState()
      onOpenChange(false)
    } catch (cause) {
      setErrorMsg(cause instanceof Error ? cause.message : "AI生成模型失败")
      updateSubmitting(false)
    }
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!submitting) {
          void handleConfirmGenerate()
        }
      }}
    >
      {/* 上传图片 */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-1 text-xs">
          <span className="font-medium text-foreground">上传图片</span>
          <span className="text-muted-foreground">（仅支持上传一张）</span>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept={AI_MODEL_IMAGE_ACCEPT}
          className="hidden"
          aria-label="上传参考图片"
          onChange={handleFileChange}
        />

        <div className="relative">
          <button
            type="button"
            disabled={submitting}
            aria-label="点击上传或拖拽图片到此区域"
            onClick={() => {
              if (!submitting) fileInputRef.current?.click()
            }}
            onDragOver={(event) => {
              event.preventDefault()
              event.stopPropagation()
              if (!submitting) setIsDragging(true)
            }}
            onDragLeave={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setIsDragging(false)
            }}
            onDrop={handleDrop}
            className={cn(
              "flex min-h-[196px] w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-[4px] border border-dashed px-4 py-5 text-center text-xs transition-colors disabled:pointer-events-none disabled:opacity-60",
              isDragging
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-muted/25 text-muted-foreground hover:border-primary/70",
            )}
          >
            {selectedFile ? (
              <div className="flex flex-col items-center gap-2">
                {previewUrl ? (
                  <img
                    src={previewUrl}
                    alt={selectedFile.name}
                    className="max-h-[128px] max-w-[220px] rounded-[3px] border border-border object-contain"
                  />
                ) : (
                  <ImagePlus className="size-8 text-primary" aria-hidden="true" />
                )}
                <div className="flex items-center gap-1.5 text-xs text-foreground">
                  <span className="max-w-[280px] truncate font-medium">{selectedFile.name}</span>
                  <span className="text-muted-foreground">
                    ({Math.max(1, Math.round(selectedFile.size / 1024))} KB)
                  </span>
                </div>
              </div>
            ) : (
              <>
                <ImagePlus className="size-8 text-muted-foreground/80" aria-hidden="true" />
                <div className="text-xs">
                  <span className="font-medium text-primary">点击上传</span>
                  <span>或拖拽图片到此区域</span>
                </div>
              </>
            )}
          </button>
          {selectedFile ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={submitting}
              aria-label="清除参考图片"
              className="absolute top-2 right-2"
              onClick={() => {
                setSelectedFile(null)
                setPreviewUrl("")
                if (fileInputRef.current) fileInputRef.current.value = ""
              }}
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
        </div>

        <div className="flex flex-col gap-0.5 text-[11px] leading-relaxed text-muted-foreground">
          <p>- 支持上传png/jpg/jpeg/webp格式，大小不超过6M</p>
          <p>- 建议背景简单（尽量纯色），不包含文字，单主体，主体不要过小</p>
        </div>
      </div>

      {/* 表单配置 */}
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-[72px_1fr] items-center gap-3">
          <label htmlFor="ai-model-name-input" className="text-xs text-muted-foreground">
            模型名称
          </label>
          <Input
            id="ai-model-name-input"
            aria-label="模型名称"
            type="text"
            value={modelName}
            disabled={submitting}
            placeholder="请输入模型名称"
            className="h-8 rounded-[3px] px-2.5 text-xs"
            onChange={(event) => setModelName(event.target.value)}
          />
        </div>

        <div className="grid grid-cols-[72px_1fr] items-center gap-3">
          <label htmlFor="ai-model-faces-input" className="text-xs text-muted-foreground">
            模型面数
          </label>
          <div className="flex items-center gap-3">
            <Slider
              aria-label="模型面数滑块"
              min={AI_MODEL_FACE_MIN}
              max={AI_MODEL_FACE_MAX}
              step={1000}
              value={[faceCount]}
              disabled={submitting}
              className="flex-1"
              onValueChange={(vals) => {
                const next = clampAiModelFaceCount(vals[0] ?? AI_MODEL_FACE_DEFAULT)
                setFaceCount(next)
                setFaceDraft(String(next))
              }}
            />
            <div className="flex items-center gap-1.5">
              <Input
                id="ai-model-faces-input"
                aria-label="模型面数"
                type="number"
                min={AI_MODEL_FACE_MIN}
                max={AI_MODEL_FACE_MAX}
                step="any"
                value={faceDraft}
                disabled={submitting}
                className="h-8 w-[112px] rounded-[3px] px-2 text-xs font-mono"
                onChange={(event) => {
                  const raw = event.target.value
                  setFaceDraft(raw)
                  const num = Number(raw)
                  if (Number.isFinite(num) && num >= AI_MODEL_FACE_MIN && num <= AI_MODEL_FACE_MAX) {
                    setFaceCount(Math.round(num))
                  }
                }}
                onBlur={() => commitFaceDraft(faceDraft)}
              />
              <span className="text-xs text-muted-foreground">面</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-[72px_1fr] items-center gap-3">
          <span className="text-xs text-muted-foreground">生成类型</span>
          <Select
            value={generationKind}
            disabled={submitting}
            onValueChange={(val) => setGenerationKind(val as AiModelGenerationKind)}
          >
            <SelectTrigger aria-label="生成类型" className="h-8 w-full rounded-[3px] px-2.5 text-xs">
              <SelectValue>
                {AI_MODEL_GENERATION_KINDS.find((opt) => opt.value === generationKind)?.label ??
                  "纹理模型"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {AI_MODEL_GENERATION_KINDS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value} className="text-xs">
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          data-testid="ai-model-generate-error"
          className="rounded-[3px] border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
        >
          {errorMsg}
        </div>
      ) : null}

      <DialogFooter className="flex items-center justify-between pt-2 sm:justify-between">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Sparkles className="size-3.5 text-amber-400" aria-hidden="true" />
          <span>积分余额: {pointsRemain}</span>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={submitting}
            className="h-8 min-w-18 rounded-[3px] text-xs"
            onClick={handleClose}
          >
            取消
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={submitting}
            className="h-8 min-w-20 rounded-[3px] text-xs"
          >
            {submitting ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                生成中
              </>
            ) : (
              <>
                <Sparkles className="size-3.5" aria-hidden="true" />
                生成
              </>
            )}
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

export function AIModelGenerateDialog(props: AIModelGenerateDialogProps) {
  const { open, onOpenChange, initialPoints = 100 } = props
  const [sessionPoints, setSessionPoints] = useState<number>(initialPoints)
  const submittingRef = useRef(false)
  useEffect(() => {
    if (!open) {
      submittingRef.current = false
    }
  }, [open])
  const effectivePoints = props.pointsRemain ?? sessionPoints
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && submittingRef.current) return
        onOpenChange(nextOpen)
      }}
    >
      <DialogContent
        data-testid="ai-model-generate-dialog"
        className="flex flex-col gap-4 p-5 sm:max-w-[600px]"
        onInteractOutside={(event) => {
          event.preventDefault()
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-sm font-medium">AI生成模型</DialogTitle>
          <DialogDescription className="sr-only">
            上传单张参考图片并配置模型名称、模型面数与生成类型以生成三维场景模型
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <AIModelGenerateDialogBody
            {...props}
            pointsRemain={effectivePoints}
            onSubmittingChange={(busy) => {
              submittingRef.current = busy
            }}
            onConsumePoints={
              props.onConsumePoints ??
              ((cost: number) => setSessionPoints((prev) => Math.max(0, prev - cost)))
            }
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
