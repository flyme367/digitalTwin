import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"

interface RootManifestItem {
  id: string
  name: string
  slug: string
  glbUrl: string
  thumbUrl: string
}

interface RootManifest {
  version: string
  totalGlbs: number
  totalCategories: number
  categories: Array<{ slug: string; category: string; itemCount: number }>
  items: RootManifestItem[]
}

interface GltfNode {
  name?: string
  mesh?: number
  children?: number[]
  matrix?: number[]
  translation?: number[]
  rotation?: number[]
  scale?: number[]
}

interface GltfBufferView {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
}

interface GltfAccessor {
  bufferView?: number
  byteOffset?: number
  componentType?: number
  count: number
  type?: string
  min?: number[]
  max?: number[]
}

interface GltfJson {
  extensionsUsed?: string[]
  extensionsRequired?: string[]
  scene?: number
  scenes?: Array<{ nodes?: number[] }>
  nodes?: GltfNode[]
  meshes?: Array<{
    name?: string
    primitives?: Array<{
      attributes?: Record<string, number>
      indices?: number
      material?: number
    }>
  }>
  materials?: Array<{
    name?: string
    alphaMode?: string
    doubleSided?: boolean
    normalTexture?: { index: number }
    pbrMetallicRoughness?: {
      baseColorTexture?: { index: number }
      baseColorFactor?: number[]
    }
  }>
  images?: Array<{ name?: string; bufferView?: number; mimeType?: string }>
  bufferViews?: GltfBufferView[]
  accessors?: GltfAccessor[]
  animations?: Array<{ name?: string }>
}

type Mat4 = Float64Array

function mat4Identity(): Mat4 {
  const m = new Float64Array(16)
  m[0] = 1
  m[5] = 1
  m[10] = 1
  m[15] = 1
  return m
}

function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16)
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        a[0 * 4 + row]! * b[col * 4 + 0]! +
        a[1 * 4 + row]! * b[col * 4 + 1]! +
        a[2 * 4 + row]! * b[col * 4 + 2]! +
        a[3 * 4 + row]! * b[col * 4 + 3]!
    }
  }
  return out
}

function nodeLocalMatrix(node: GltfNode): Mat4 {
  if (node.matrix && node.matrix.length === 16) {
    return Float64Array.from(node.matrix)
  }
  const [tx, ty, tz] = node.translation ?? [0, 0, 0]
  const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1]
  const [sx, sy, sz] = node.scale ?? [1, 1, 1]
  const x2 = qx! + qx!
  const y2 = qy! + qy!
  const z2 = qz! + qz!
  const xx = qx! * x2
  const xy = qx! * y2
  const xz = qx! * z2
  const yy = qy! * y2
  const yz = qy! * z2
  const zz = qz! * z2
  const wx = qw! * x2
  const wy = qw! * y2
  const wz = qw! * z2
  const m = new Float64Array(16)
  m[0] = (1 - (yy + zz)) * sx!
  m[1] = (xy + wz) * sx!
  m[2] = (xz - wy) * sx!
  m[3] = 0
  m[4] = (xy - wz) * sy!
  m[5] = (1 - (xx + zz)) * sy!
  m[6] = (yz + wx) * sy!
  m[7] = 0
  m[8] = (xz + wy) * sz!
  m[9] = (yz - wx) * sz!
  m[10] = (1 - (xx + yy)) * sz!
  m[11] = 0
  m[12] = tx!
  m[13] = ty!
  m[14] = tz!
  m[15] = 1
  return m
}

interface GlbPartGeometry {
  name: string
  min: [number, number, number]
  max: [number, number, number]
  isBlend: boolean
  /** Flat world-space triangle vertices [x0,y0,z0, x1,y1,z1, x2,y2,z2, ...] */
  tris: Float32Array
  /** Deduplicated sample points (vertices + triangle centroids) for fast point-to-triangle distance */
  pts: Float32Array
}

function buildPartGeometry(name: string, tris: Float32Array, isBlend: boolean): GlbPartGeometry {
  const nTris = tris.length / 9
  let minX = Number.POSITIVE_INFINITY, minY = Number.POSITIVE_INFINITY, minZ = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY, maxY = Number.NEGATIVE_INFINITY, maxZ = Number.NEGATIVE_INFINITY
  const seen = new Set<string>()
  const sample: number[] = []
  const totalPts = nTris * 3
  const stepV = Math.max(1, Math.floor(totalPts / 200))
  for (let i = 0; i < totalPts; i += 1) {
    const x = tris[i * 3]!, y = tris[i * 3 + 1]!, z = tris[i * 3 + 2]!
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
    if (i % stepV === 0) {
      const key = `${Math.round(x * 500)},${Math.round(y * 500)},${Math.round(z * 500)}`
      if (!seen.has(key)) {
        seen.add(key)
        sample.push(x, y, z)
      }
    }
  }
  const stepT = Math.max(1, Math.floor(nTris / 80))
  for (let t = 0; t < nTris; t += stepT) {
    const o = t * 9
    sample.push(
      (tris[o]! + tris[o + 3]! + tris[o + 6]!) / 3,
      (tris[o + 1]! + tris[o + 4]! + tris[o + 7]!) / 3,
      (tris[o + 2]! + tris[o + 5]! + tris[o + 8]!) / 3,
    )
  }
  return {
    name,
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    isBlend,
    tris,
    pts: Float32Array.from(sample),
  }
}

function splitPrimitiveIntoWeldedParts(
  baseName: string,
  pos: Float32Array,
  idx: Uint32Array | null,
  nTris: number,
  isBlend: boolean,
): GlbPartGeometry[] {
  const nVerts = pos.length / 3
  // Split into spatially welded shells (0.5mm tolerance) so intra-mesh floating parts (e.g. detached beak/eyes) are caught!
  if (nTris <= 25000 && nVerts <= 40000) {
    const qMap = new Map<string, number>()
    const vertWelded = new Int32Array(nVerts)
    let nUniq = 0
    for (let i = 0; i < nVerts; i += 1) {
      const key = `${Math.round(pos[i * 3]! * 2000)},${Math.round(pos[i * 3 + 1]! * 2000)},${Math.round(pos[i * 3 + 2]! * 2000)}`
      let wid = qMap.get(key)
      if (wid === undefined) {
        wid = nUniq
        nUniq += 1
        qMap.set(key, wid)
      }
      vertWelded[i] = wid
    }
    const parent = new Int32Array(nUniq)
    for (let i = 0; i < nUniq; i += 1) parent[i] = i
    const find = (x: number): number => {
      let r = x
      while (parent[r]! !== r) r = parent[r]!
      let c = x
      while (parent[c]! !== r) {
        const nxt = parent[c]!
        parent[c] = r
        c = nxt
      }
      return r
    }
    for (let t = 0; t < nTris; t += 1) {
      const a = vertWelded[idx ? idx[t * 3]! : t * 3]!
      const b = vertWelded[idx ? idx[t * 3 + 1]! : t * 3 + 1]!
      const c = vertWelded[idx ? idx[t * 3 + 2]! : t * 3 + 2]!
      const ra = find(a), rb = find(b), rc = find(c)
      if (ra !== rb) parent[rb] = ra
      if (ra !== rc) parent[rc] = ra
    }
    const groups = new Map<number, number[]>()
    for (let t = 0; t < nTris; t += 1) {
      const root = find(vertWelded[idx ? idx[t * 3]! : t * 3]!)
      let list = groups.get(root)
      if (!list) {
        list = []
        groups.set(root, list)
      }
      list.push(t)
    }
    if (groups.size > 1) {
      const out: GlbPartGeometry[] = []
      let si = 0
      for (const triList of groups.values()) {
        const subTris = new Float32Array(triList.length * 9)
        for (let k = 0; k < triList.length; k += 1) {
          const t = triList[k]!
          const i0 = idx ? idx[t * 3]! : t * 3
          const i1 = idx ? idx[t * 3 + 1]! : t * 3 + 1
          const i2 = idx ? idx[t * 3 + 2]! : t * 3 + 2
          const dst = k * 9
          subTris[dst] = pos[i0 * 3]!; subTris[dst + 1] = pos[i0 * 3 + 1]!; subTris[dst + 2] = pos[i0 * 3 + 2]!
          subTris[dst + 3] = pos[i1 * 3]!; subTris[dst + 4] = pos[i1 * 3 + 1]!; subTris[dst + 5] = pos[i1 * 3 + 2]!
          subTris[dst + 6] = pos[i2 * 3]!; subTris[dst + 7] = pos[i2 * 3 + 1]!; subTris[dst + 8] = pos[i2 * 3 + 2]!
        }
        const part = buildPartGeometry(`${baseName}#s${si}`, subTris, isBlend)
        si += 1
        // Skip microscopic degenerate specks (< 0.5mm)
        const diag = Math.hypot(part.max[0] - part.min[0], part.max[1] - part.min[1], part.max[2] - part.min[2])
        if (diag >= 1e-4) out.push(part)
      }
      return out
    }
  }

  const tris = new Float32Array(nTris * 9)
  for (let t = 0; t < nTris; t += 1) {
    const i0 = idx ? idx[t * 3]! : t * 3
    const i1 = idx ? idx[t * 3 + 1]! : t * 3 + 1
    const i2 = idx ? idx[t * 3 + 2]! : t * 3 + 2
    const dst = t * 9
    tris[dst] = pos[i0 * 3]!; tris[dst + 1] = pos[i0 * 3 + 1]!; tris[dst + 2] = pos[i0 * 3 + 2]!
    tris[dst + 3] = pos[i1 * 3]!; tris[dst + 4] = pos[i1 * 3 + 1]!; tris[dst + 5] = pos[i1 * 3 + 2]!
    tris[dst + 6] = pos[i2 * 3]!; tris[dst + 7] = pos[i2 * 3 + 1]!; tris[dst + 8] = pos[i2 * 3 + 2]!
  }
  return [buildPartGeometry(baseName, tris, isBlend)]
}

function extractSolidPartsFromGlb(absPath: string): GlbPartGeometry[] {
  const buf = fs.readFileSync(absPath)
  const jsonLen = buf.readUInt32LE(12)
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8")) as GltfJson
  const binHeaderOffset = 20 + jsonLen
  const binStart = binHeaderOffset + 8 <= buf.byteLength && buf.readUInt32LE(binHeaderOffset + 4) === 0x004e4942 ? binHeaderOffset + 8 : -1
  const nodes = gltf.nodes ?? []
  const meshes = gltf.meshes ?? []
  const mats = gltf.materials ?? []
  const bvs = gltf.bufferViews ?? []
  const accs = gltf.accessors ?? []

  const childSet = new Set<number>()
  for (const n of nodes) {
    for (const c of n.children ?? []) childSet.add(c)
  }
  const sceneIdx = gltf.scene ?? 0
  const roots = gltf.scenes?.[sceneIdx]?.nodes ?? nodes.map((_, i) => i).filter((i) => !childSet.has(i))

  const parts: GlbPartGeometry[] = []

  const readPositions = (accIdx: number, worldM: Mat4): Float32Array | null => {
    const acc = accs[accIdx]
    if (!acc || acc.bufferView === undefined || binStart < 0) return null
    const bv = bvs[acc.bufferView]
    if (!bv) return null
    const stride = bv.byteStride ?? 12
    const base = binStart + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
    const out = new Float32Array(acc.count * 3)
    const m0 = worldM[0]!, m1 = worldM[1]!, m2 = worldM[2]!
    const m4 = worldM[4]!, m5 = worldM[5]!, m6 = worldM[6]!
    const m8 = worldM[8]!, m9 = worldM[9]!, m10 = worldM[10]!
    const m12 = worldM[12]!, m13 = worldM[13]!, m14 = worldM[14]!
    for (let i = 0; i < acc.count; i += 1) {
      const off = base + i * stride
      const x = buf.readFloatLE(off)
      const y = buf.readFloatLE(off + 4)
      const z = buf.readFloatLE(off + 8)
      out[i * 3] = m0 * x + m4 * y + m8 * z + m12
      out[i * 3 + 1] = m1 * x + m5 * y + m9 * z + m13
      out[i * 3 + 2] = m2 * x + m6 * y + m10 * z + m14
    }
    return out
  }

  const readIndices = (accIdx: number): Uint32Array | null => {
    const acc = accs[accIdx]
    if (!acc || acc.bufferView === undefined || binStart < 0) return null
    const bv = bvs[acc.bufferView]
    if (!bv) return null
    const base = binStart + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
    const ct = acc.componentType ?? 5123
    const out = new Uint32Array(acc.count)
    if (ct === 5123) {
      const stride = bv.byteStride ?? 2
      for (let i = 0; i < acc.count; i += 1) out[i] = buf.readUInt16LE(base + i * stride)
    } else if (ct === 5125) {
      const stride = bv.byteStride ?? 4
      for (let i = 0; i < acc.count; i += 1) out[i] = buf.readUInt32LE(base + i * stride)
    } else if (ct === 5121) {
      const stride = bv.byteStride ?? 1
      for (let i = 0; i < acc.count; i += 1) out[i] = buf.readUInt8(base + i * stride)
    } else {
      return null
    }
    return out
  }

  const walk = (nodeIdx: number, parentM: Mat4) => {
    const node = nodes[nodeIdx]
    if (!node) return
    const worldM = mat4Mul(parentM, nodeLocalMatrix(node))
    if (typeof node.mesh === "number" && meshes[node.mesh]) {
      const mesh = meshes[node.mesh]!
      const meshName = mesh.name || node.name || `mesh_${node.mesh}`
      for (let pi = 0; pi < (mesh.primitives ?? []).length; pi += 1) {
        const prim = mesh.primitives![pi]!
        const mat = typeof prim.material === "number" ? mats[prim.material] : undefined
        if (mat?.alphaMode === "MASK") continue
        if (typeof prim.attributes?.POSITION !== "number") continue
        const pos = readPositions(prim.attributes.POSITION, worldM)
        if (!pos || pos.length < 9) continue
        const idx = typeof prim.indices === "number" ? readIndices(prim.indices) : null
        const nTris = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9)
        if (nTris <= 0) continue
        const baseFactor = mat?.pbrMetallicRoughness?.baseColorFactor
        const isBlend = mat?.alphaMode === "BLEND" || (Array.isArray(baseFactor) && (baseFactor[3] ?? 1) < 0.99)
        const baseName = (mesh.primitives ?? []).length > 1 ? `${meshName}_p${pi}` : meshName
        parts.push(...splitPrimitiveIntoWeldedParts(baseName, pos, idx, nTris, isBlend))
      }
    }
    for (const c of node.children ?? []) walk(c, worldM)
  }

  for (const r of roots) walk(r, mat4Identity())
  return parts
}

function aabbGap(a: GlbPartGeometry, b: GlbPartGeometry): number {
  const dx = Math.max(0, a.min[0] - b.max[0], b.min[0] - a.max[0])
  const dy = Math.max(0, a.min[1] - b.max[1], b.min[1] - a.max[1])
  const dz = Math.max(0, a.min[2] - b.max[2], b.min[2] - a.max[2])
  return Math.hypot(dx, dy, dz)
}

function pointToTriangleDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az
  const acx = cx - ax, acy = cy - ay, acz = cz - az
  const apx = px - ax, apy = py - ay, apz = pz - az
  const d1 = abx * apx + aby * apy + abz * apz
  const d2 = acx * apx + acy * apy + acz * apz
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz

  const bpx = px - bx, bpy = py - by, bpz = pz - bz
  const d3 = abx * bpx + aby * bpy + abz * bpz
  const d4 = acx * bpx + acy * bpy + acz * bpz
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz

  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3)
    const qx = ax + v * abx - px, qy = ay + v * aby - py, qz = az + v * abz - pz
    return qx * qx + qy * qy + qz * qz
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz
  const d5 = abx * cpx + aby * cpy + abz * cpz
  const d6 = acx * cpx + acy * cpy + acz * cpz
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz

  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6)
    const qx = ax + w * acx - px, qy = ay + w * acy - py, qz = az + w * acz - pz
    return qx * qx + qy * qy + qz * qz
  }

  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6))
    const qx = bx + w * (cx - bx) - px, qy = by + w * (cy - by) - py, qz = bz + w * (cz - bz) - pz
    return qx * qx + qy * qy + qz * qz
  }

  const denom = 1 / (va + vb + vc)
  const v = vb * denom
  const w = vc * denom
  const qx = ax + abx * v + acx * w - px
  const qy = ay + aby * v + acy * w - py
  const qz = az + abz * v + acz * w - pz
  return qx * qx + qy * qy + qz * qz
}

function pointInsideMesh(px: number, py: number, pz: number, tris: Float32Array): boolean {
  // Raycast along +X with Möller–Trumbore parity test (detects parts embedded completely inside a closed volume)
  let hits = 0
  const nTris = tris.length / 9
  for (let t = 0; t < nTris; t += 1) {
    const o = t * 9
    const ax = tris[o]!, ay = tris[o + 1]!, az = tris[o + 2]!
    const bx = tris[o + 3]!, by = tris[o + 4]!, bz = tris[o + 5]!
    const cx = tris[o + 6]!, cy = tris[o + 7]!, cz = tris[o + 8]!
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
    // dir = (1, 0, 0) -> h = dir x e2 = (0, -e2z, e2y)
    const a = -e1y * e2z + e1z * e2y
    if (Math.abs(a) < 1e-10) continue
    const f = 1 / a
    const sx = px - ax, sy = py - ay, sz = pz - az
    const u = f * (-sy * e2z + sz * e2y)
    if (u < 0 || u > 1) continue
    const qx = sy * e1z - sz * e1y
    const qy = sz * e1x - sx * e1z
    const qz = sx * e1y - sy * e1x
    const v = f * qx
    if (v < 0 || u + v > 1) continue
    const dist = f * (e2x * qx + e2y * qy + e2z * qz)
    if (dist > 1e-6) hits += 1
  }
  return (hits & 1) === 1
}

function segmentIntersectsTriangle(
  p0x: number, p0y: number, p0z: number,
  dx: number, dy: number, dz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): boolean {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
  const hx = dy * e2z - dz * e2y
  const hy = dz * e2x - dx * e2z
  const hz = dx * e2y - dy * e2x
  const a = e1x * hx + e1y * hy + e1z * hz
  if (Math.abs(a) < 1e-10) return false
  const f = 1 / a
  const sx = p0x - ax, sy = p0y - ay, sz = p0z - az
  const u = f * (sx * hx + sy * hy + sz * hz)
  if (u < -1e-6 || u > 1 + 1e-6) return false
  const qx = sy * e1z - sz * e1y
  const qy = sz * e1x - sx * e1z
  const qz = sx * e1y - sy * e1x
  const v = f * (dx * qx + dy * qy + dz * qz)
  if (v < -1e-6 || u + v > 1 + 1e-6) return false
  const t = f * (e2x * qx + e2y * qy + e2z * qz)
  return t >= -1e-6 && t <= 1 + 1e-6
}

function meshesOverlapExact(a: GlbPartGeometry, b: GlbPartGeometry): boolean {
  // Check whether any triangle edge of A pierces any triangle of B (or vice versa)
  const checkEdges = (src: GlbPartGeometry, dst: GlbPartGeometry): boolean => {
    const sTris = src.tris
    const dTris = dst.tris
    const nS = sTris.length / 9
    const nD = dTris.length / 9
    for (let s = 0; s < nS; s += 1) {
      const so = s * 9
      const sMinX = Math.min(sTris[so]!, sTris[so + 3]!, sTris[so + 6]!)
      const sMaxX = Math.max(sTris[so]!, sTris[so + 3]!, sTris[so + 6]!)
      if (sMaxX < dst.min[0] || sMinX > dst.max[0]) continue
      const sMinY = Math.min(sTris[so + 1]!, sTris[so + 4]!, sTris[so + 7]!)
      const sMaxY = Math.max(sTris[so + 1]!, sTris[so + 4]!, sTris[so + 7]!)
      if (sMaxY < dst.min[1] || sMinY > dst.max[1]) continue
      const sMinZ = Math.min(sTris[so + 2]!, sTris[so + 5]!, sTris[so + 8]!)
      const sMaxZ = Math.max(sTris[so + 2]!, sTris[so + 5]!, sTris[so + 8]!)
      if (sMaxZ < dst.min[2] || sMinZ > dst.max[2]) continue

      const eStarts: Array<[number, number, number, number, number, number]> = [
        [sTris[so]!, sTris[so + 1]!, sTris[so + 2]!, sTris[so + 3]! - sTris[so]!, sTris[so + 4]! - sTris[so + 1]!, sTris[so + 5]! - sTris[so + 2]!],
        [sTris[so + 3]!, sTris[so + 4]!, sTris[so + 5]!, sTris[so + 6]! - sTris[so + 3]!, sTris[so + 7]! - sTris[so + 4]!, sTris[so + 8]! - sTris[so + 5]!],
        [sTris[so + 6]!, sTris[so + 7]!, sTris[so + 8]!, sTris[so]! - sTris[so + 6]!, sTris[so + 1]! - sTris[so + 7]!, sTris[so + 2]! - sTris[so + 8]!],
      ]
      for (let d = 0; d < nD; d += 1) {
        const doff = d * 9
        const ax = dTris[doff]!, ay = dTris[doff + 1]!, az = dTris[doff + 2]!
        const bx = dTris[doff + 3]!, by = dTris[doff + 4]!, bz = dTris[doff + 5]!
        const cx = dTris[doff + 6]!, cy = dTris[doff + 7]!, cz = dTris[doff + 8]!
        if (Math.max(ax, bx, cx) < sMinX || Math.min(ax, bx, cx) > sMaxX) continue
        if (Math.max(ay, by, cy) < sMinY || Math.min(ay, by, cy) > sMaxY) continue
        if (Math.max(az, bz, cz) < sMinZ || Math.min(az, bz, cz) > sMaxZ) continue
        for (const [p0x, p0y, p0z, dx, dy, dz] of eStarts) {
          if (segmentIntersectsTriangle(p0x, p0y, p0z, dx, dy, dz, ax, ay, az, bx, by, bz, cx, cy, cz)) {
            return true
          }
        }
      }
    }
    return false
  }
  return checkEdges(a, b) || checkEdges(b, a)
}

function partSurfaceGap(a: GlbPartGeometry, b: GlbPartGeometry, cutoff: number): number {
  const boxD = aabbGap(a, b)
  if (boxD >= cutoff) return boxD
  if (boxD === 0 && meshesOverlapExact(a, b)) return 0
  // Fast check: if AABBs overlap, check if any sampled point of A is inside B (or B inside A) or within cutoff of B's surface
  let bestSq = cutoff * cutoff
  const checkPtsAgainstTris = (src: GlbPartGeometry, dst: GlbPartGeometry): boolean => {
    const pts = src.pts
    const tris = dst.tris
    const nPts = pts.length / 3
    const nTris = tris.length / 9
    for (let i = 0; i < nPts; i += 1) {
      const px = pts[i * 3]!, py = pts[i * 3 + 1]!, pz = pts[i * 3 + 2]!
      // Quick point-to-dst-AABB lower bound
      const dx = Math.max(0, dst.min[0] - px, px - dst.max[0])
      const dy = Math.max(0, dst.min[1] - py, py - dst.max[1])
      const dz = Math.max(0, dst.min[2] - pz, pz - dst.max[2])
      const ptBoxSq = dx * dx + dy * dy + dz * dz
      if (ptBoxSq >= bestSq) continue
      if (ptBoxSq === 0 && !dst.isBlend && pointInsideMesh(px, py, pz, tris)) {
        bestSq = 0
        return true
      }
      for (let t = 0; t < nTris; t += 1) {
        const o = t * 9
        const dSq = pointToTriangleDistSq(
          px, py, pz,
          tris[o]!, tris[o + 1]!, tris[o + 2]!,
          tris[o + 3]!, tris[o + 4]!, tris[o + 5]!,
          tris[o + 6]!, tris[o + 7]!, tris[o + 8]!,
        )
        if (dSq < bestSq) {
          bestSq = dSq
          if (bestSq <= 1e-6) return true
        }
      }
    }
    return false
  }
  if (checkPtsAgainstTris(a, b)) return 0
  if (checkPtsAgainstTris(b, a)) return 0
  return Math.sqrt(bestSq)
}

function maxMstPartGap(
  parts: GlbPartGeometry[],
  gapLimit = 0.012,
  allowGroundedMultiIsland = false,
): { maxGap: number; worstEdge: string } {
  const n = parts.length
  if (n <= 1) return { maxGap: 0, worstEdge: "" }
  const inTree = new Uint8Array(n)
  const minDist = new Float64Array(n).fill(Number.POSITIVE_INFINITY)
  const parent = new Int32Array(n).fill(-1)
  inTree[0] = 1
  minDist[0] = 0

  let cur = 0
  const mstEdges: Array<[number, number, number]> = []
  for (let step = 1; step < n; step += 1) {
    const pCur = parts[cur]!
    let nextIdx = -1
    let nextBest = Number.POSITIVE_INFINITY
    for (let j = 0; j < n; j += 1) {
      if (inTree[j]) continue
      const pJ = parts[j]!
      const boxD = aabbGap(pCur, pJ)
      if (boxD < minDist[j]!) {
        const d = boxD <= gapLimit * 3 ? partSurfaceGap(pCur, pJ, Math.min(minDist[j]!, gapLimit * 4)) : boxD
        if (d < minDist[j]!) {
          minDist[j] = d
          parent[j] = cur
        }
      }
      if (minDist[j]! < nextBest) {
        nextBest = minDist[j]!
        nextIdx = j
      }
    }
    if (nextIdx < 0) break
    inTree[nextIdx] = 1
    mstEdges.push([parent[nextIdx]!, nextIdx, nextBest])
    cur = nextIdx
  }

  let groundY = Number.POSITIVE_INFINITY
  for (const p of parts) {
    if (p.min[1] < groundY) groundY = p.min[1]
  }
  // If multi-object grounded floor sets are allowed (e.g., dining table + chairs), compute island minY
  // so any AIRBORNE floating part still fails while separate floor-grounded pieces pass.
  const islandMinY = new Float64Array(n)
  if (allowGroundedMultiIsland) {
    const uf = new Int32Array(n)
    for (let i = 0; i < n; i += 1) uf[i] = i
    const find = (x: number): number => {
      let r = x
      while (uf[r]! !== r) r = uf[r]!
      return r
    }
    for (const [u, v, d] of mstEdges) {
      if (d <= gapLimit) {
        const ru = find(u), rv = find(v)
        if (ru !== rv) uf[rv] = ru
      }
    }
    const minByRoot = new Map<number, number>()
    for (let i = 0; i < n; i += 1) {
      const r = find(i)
      const prev = minByRoot.get(r) ?? Number.POSITIVE_INFINITY
      if (parts[i]!.min[1] < prev) minByRoot.set(r, parts[i]!.min[1])
    }
    for (let i = 0; i < n; i += 1) {
      islandMinY[i] = minByRoot.get(find(i))!
    }
  }

  let maxGap = 0
  let worstEdge = ""
  for (const [u, v, d] of mstEdges) {
    if (allowGroundedMultiIsland && d > gapLimit) {
      const uGrounded = islandMinY[u]! - groundY <= 0.035
      const vGrounded = islandMinY[v]! - groundY <= 0.035
      if (uGrounded && vGrounded) continue
    }
    if (d > maxGap) {
      maxGap = d
      worstEdge = `${parts[u]!.name} <-> ${parts[v]!.name}`
    }
  }
  return { maxGap, worstEdge }
}

const editorRoot = path.resolve(import.meta.dirname, "../..")
const modellibDir = path.resolve(editorRoot, "../kits/modellib")

function parseGlb(absPath: string): { gltf: GltfJson; byteLength: number; verts: number; tris: number; hasTangent: boolean; heightMeters: number } {
  const buf = fs.readFileSync(absPath)
  assert.equal(buf.readUInt32LE(0), 0x46546c67, `Invalid glTF magic: ${absPath}`)
  assert.equal(buf.readUInt32LE(4), 2, `Expected glTF 2.0: ${absPath}`)
  assert.equal(buf.readUInt32LE(8), buf.byteLength, `GLB byteLength mismatch: ${absPath}`)
  const jsonLen = buf.readUInt32LE(12)
  assert.equal(buf.readUInt32LE(16), 0x4e4f534a, `Invalid JSON chunk: ${absPath}`)
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8")) as GltfJson
  const accs = gltf.accessors ?? []
  let verts = 0
  let tris = 0
  let hasTangent = false
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const mesh of gltf.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.attributes && "TANGENT" in prim.attributes) {
        hasTangent = true
      }
      if (prim.attributes && typeof prim.attributes.POSITION === "number") {
        const posAcc = accs[prim.attributes.POSITION]
        if (posAcc) {
          verts += posAcc.count
        }
        if (posAcc?.min && posAcc?.max && posAcc.min.length >= 2 && posAcc.max.length >= 2) {
          minY = Math.min(minY, posAcc.min[1]!)
          maxY = Math.max(maxY, posAcc.max[1]!)
        }
      }
      if (typeof prim.indices === "number" && accs[prim.indices]) {
        tris += Math.floor(accs[prim.indices]!.count / 3)
      } else if (prim.attributes && typeof prim.attributes.POSITION === "number" && accs[prim.attributes.POSITION]) {
        tris += Math.floor(accs[prim.attributes.POSITION]!.count / 3)
      }
    }
  }
  const heightMeters = Number.isFinite(minY) && Number.isFinite(maxY) ? maxY - minY : 0
  return { gltf, byteLength: buf.byteLength, verts, tris, hasTangent, heightMeters }
}

describe("HD Realistic Blender 5.3.1 ModelLib Remaster Parity (ALL 20 Categories / 881 GLBs)", () => {
  const rootManifest = JSON.parse(
    fs.readFileSync(path.join(modellibDir, "manifest.json"), "utf8"),
  ) as RootManifest

  it("verifies all 881 GLBs are valid glTF 2.0 binaries with embedded PBR textures, normal maps, tangents & preserved animations", () => {
    assert.equal(rootManifest.totalCategories, 20)
    assert.equal(rootManifest.totalGlbs, 881)

    let texturedCount = 0
    let normalMappedCount = 0
    let tangentCount = 0
    let animatedCount = 0
    let totalGlbBytes = 0
    let preservedPhCount = 0
    let preservedTotal = 0

    for (const item of rootManifest.items) {
      const glbAbs = path.join(modellibDir, item.glbUrl.replace(/^\/kits\/modellib\//, ""))
      const thumbAbs = path.join(modellibDir, item.thumbUrl.replace(/^\/kits\/modellib\//, ""))
      assert.ok(fs.existsSync(glbAbs), `Missing GLB: ${glbAbs}`)
      assert.ok(fs.existsSync(thumbAbs) && fs.statSync(thumbAbs).size > 400, `Missing/tiny thumb: ${thumbAbs}`)

      const { gltf, byteLength, tris, hasTangent } = parseGlb(glbAbs)
      totalGlbBytes += byteLength
      assert.ok(tris >= 40, `Expected non-degenerate geometry (>=40 tris) for ${item.slug}/${item.id}, got ${tris}`)

      // ZERO GLBs may require unsupported glTF extensions (e.g. KHR_texture_transform breaks model-import-wasm!)
      const reqExts = gltf.extensionsRequired ?? []
      assert.equal(
        reqExts.length,
        0,
        `${item.slug}/${item.id} must not emit extensionsRequired (got ${JSON.stringify(reqExts)})`,
      )

      const mats = gltf.materials ?? []
      const imgs = gltf.images ?? []
      const hasImg = imgs.length > 0
      const hasNorm = mats.some((m) => Boolean(m.normalTexture))
      if (hasImg) texturedCount += 1
      if (hasNorm) normalMappedCount += 1
      if (hasTangent) tangentCount += 1
      if ((gltf.animations?.length ?? 0) > 0) animatedCount += 1
      if (item.slug === "equipment" || item.slug === "traffic" || item.slug === "industrial-kit") {
        preservedTotal += 1
        if (imgs.some((im) => typeof im.name === "string" && im.name.includes("ph_"))) {
          preservedPhCount += 1
        }
      }

      // Every remastered asset (all except untouched hatchback-white) must carry embedded PBR textures + tangents
      if (!(item.slug === "vehicles" && item.id === "hatchback-white")) {
        assert.ok(hasImg, `${item.slug}/${item.id} must embed PBR textures`)
        assert.ok(hasTangent, `${item.slug}/${item.id} must export TANGENT attributes for WebGPU/WebGL2 normal mapping`)
      }
    }

    assert.equal(texturedCount, 880, "880/881 GLBs (all except preserved hatchback-white) must embed PBR textures")
    assert.ok(normalMappedCount >= 875, `Expected >= 875 normal-mapped GLBs, got ${normalMappedCount}`)
    assert.equal(tangentCount, 880, "880/881 GLBs must export MikkTSpace tangents")
    assert.equal(animatedCount, 35, "All 35 animated GLBs (hatchback-white + 34 industrial-kit) must remain animated")
    assert.equal(
      preservedPhCount,
      preservedTotal,
      `All ${preservedTotal} preserved equipment/traffic/industrial-kit GLBs must embed Poly Haven ph_* PBR maps (got ${preservedPhCount})`,
    )
    assert.ok(
      totalGlbBytes <= 800 * 1024 * 1024,
      `Total 881-GLB library size must stay <= 800 MB (got ${(totalGlbBytes / 1024 / 1024).toFixed(1)} MB)`,
    )
  })

  it("verifies botanical alpha-cutout trees, sculpted 5k-tri rocks, and zero duplicate-placeholder geometry regressions", () => {
    // 1. Broadleaf/conifer trees use double-sided alphaMode=MASK leaf cards, true architectural heights & compact web budgets
    const treeExpectations: Array<[string, number, number]> = [
      ["ginkgo-tree", 4.5, 4.0],
      ["camphor-tree", 4.5, 4.0],
      ["plane-tree", 4.5, 4.0],
      ["jacaranda-blue", 4.0, 4.0],
      ["cherry-blossom", 3.8, 4.0],
      ["red-maple-autumn", 4.0, 4.0],
      ["poplar-tree", 5.0, 3.0],
      ["osmanthus", 2.2, 3.0],
      ["cedar-tree", 3.2, 2.5],
      ["willow", 2.5, 2.5],
      ["weeping-willow", 2.6, 2.5],
    ]
    for (const [vegId, minHeightM, maxMb] of treeExpectations) {
      const { gltf, byteLength, tris, heightMeters } = parseGlb(path.join(modellibDir, "glb/vegetation", `${vegId}.glb`))
      assert.ok(tris >= 1200 && tris <= 25000, `vegetation/${vegId} expected 1200..25000 tris, got ${tris}`)
      assert.ok(
        heightMeters >= minHeightM,
        `vegetation/${vegId} must not be dwarf-scaled (expected >= ${minHeightM}m, got ${heightMeters.toFixed(2)}m)`,
      )
      assert.ok(
        byteLength <= maxMb * 1024 * 1024,
        `vegetation/${vegId} exceeds ${maxMb} MB web budget (got ${(byteLength / 1024 / 1024).toFixed(2)} MB)`,
      )
      const hasMaskLeaf = (gltf.materials ?? []).some((m) => m.alphaMode === "MASK" && m.doubleSided === true)
      assert.ok(hasMaskLeaf, `vegetation/${vegId} must use doubleSided alphaMode=MASK botanical leaf cards`)
    }

    // 2. All 12 environment rocks are welded, watertight sculpted boulders (5,000..12,000 tris, verts <= 1.25*tris) preserving exact names
    for (let i = 1; i <= 12; i += 1) {
      const { gltf, verts, tris } = parseGlb(path.join(modellibDir, "glb/environment", `rock-${i}.glb`))
      assert.ok(tris >= 5000 && tris <= 12000, `environment/rock-${i} must be 5000..12000 tris, got ${tris}`)
      assert.ok(
        verts <= tris * 1.25,
        `environment/rock-${i} must be welded watertight (verts=${verts}, tris=${tris}; unwelded Swiss-cheese decimation regression)`,
      )
      assert.equal(gltf.nodes?.[0]?.name, `岩石${i}`)
    }

    // 2b. Welded Poly Haven furniture (`int-bar-stool`) must never shred into >1.5 verts/tri
    const barStool = parseGlb(path.join(modellibDir, "glb/interior-kit/int-bar-stool.glb"))
    assert.ok(
      barStool.verts <= barStool.tris * 1.5,
      `interior-kit/int-bar-stool must be welded cleanly before decimate (verts=${barStool.verts}, tris=${barStool.tris})`,
    )

    // 2c. Organic animals (`capybara`, `cattle`, `duck`) parent attached eyes/horns/beaks under `*_body`
    //     so procedural `down`/`idle` torso animation NEVER detaches eyes into midair!
    for (const animalId of ["capybara", "cattle", "duck"]) {
      const { gltf } = parseGlb(path.join(modellibDir, "glb/people-animals", `${animalId}.glb`))
      const nodes = (gltf.nodes ?? []) as Array<{ name?: string; children?: number[] }>
      const bodyNode = nodes.find((n) => typeof n.name === "string" && n.name.endsWith("_body"))
      assert.ok(bodyNode, `people-animals/${animalId} must contain a *_body node`)
      assert.ok(
        Array.isArray(bodyNode.children) && bodyNode.children.length > 0,
        `people-animals/${animalId} must parent attached parts (_eyes/_horns/_beak) under ${bodyNode.name} so procedural animation never detaches them`,
      )
    }

    // 3. Previously duplicated / misrouted placeholder pairs now have distinct bespoke geometry
    const distinctPairs: Array<[string, string]> = [
      ["glb/interior-kit/int-potted-ficus.glb", "glb/interior-kit/int-bookshelf-tall.glb"],
      ["glb/interior-kit/int-kitchen-island.glb", "glb/furniture/cabinet-white.glb"],
      ["glb/interior-kit/int-waiting-bench.glb", "glb/interior-kit/sofa-1.glb"],
      ["glb/crops-kit/crop-watermelon.glb", "glb/crops-kit/crop-apple-tree.glb"],
      ["glb/datacenter-kit/dc-chiller-water.glb", "glb/datacenter-kit/dc-blade-rack.glb"],
      ["glb/datacenter-kit/dc-cable-tray-3tier.glb", "glb/datacenter-kit/server-rack.glb"],
      ["glb/medical-kit/med-shadowless-lamp.glb", "glb/medical-kit/med-biosafety-cab.glb"],
      ["glb/medical-kit/med-oxygen-manifold.glb", "glb/medical-kit/med-autoclave.glb"],
      ["glb/medical-kit/med-dr-xray.glb", "glb/medical-kit/ultrasound.glb"],
      ["glb/traffic-kit/tk-bus-bay-island.glb", "glb/traffic-kit/tk-cone-orange.glb"],
      ["glb/traffic-kit/tk-anti-glare-board.glb", "glb/traffic-kit/tk-weigh-station.glb"],
      ["glb/outdoor/rooftop-helipad-mark.glb", "glb/outdoor/rooftop-hvac-unit.glb"],
      ["glb/outdoor/city-bus-shelter.glb", "glb/outdoor/pub-transformer-box.glb"],
      ["glb/outdoor/other-stone-lion.glb", "glb/outdoor/pub-transformer-box.glb"],
      ["glb/outdoor/heavy-crawler-crane.glb", "glb/outdoor/crane.glb"],
      ["glb/outdoor/park-boardwalk-seg.glb", "glb/outdoor/park-planter-stone.glb"],
      ["glb/outdoor/sec-bollard-retract.glb", "glb/outdoor/sec-ptz-pole.glb"],
      ["glb/agri-kit/agri-pump-house.glb", "glb/agri-kit/sensor-pole.glb"],
      ["glb/military-kit/mil-uav-loitering.glb", "glb/military-kit/mil-jet-stealth-j20.glb"],
      ["glb/military-kit/mil-ship-hovercraft.glb", "glb/military-kit/mil-ship-destroyer.glb"],
      ["glb/military-kit/mil-armored-ambulance.glb", "glb/military-kit/mil-mbt-main.glb"],
    ]
    for (const [relA, relB] of distinctPairs) {
      const a = parseGlb(path.join(modellibDir, relA))
      const b = parseGlb(path.join(modellibDir, relB))
      assert.notEqual(
        a.tris,
        b.tris,
        `Distinct models ${relA} (${a.tris} tris) and ${relB} (${b.tris} tris) must not share placeholder geometry`,
      )
    }

    // 3b. Soccer ball sample is a true 2-material Goldberg truncated-icosahedron mesh
    const football = parseGlb(path.join(modellibDir, "glb/samples/football.glb"))
    assert.ok((football.gltf.materials?.length ?? 0) >= 2, "samples/football must have black & white stitched panel materials")

    // 4. Every multi-material remastered category manifest (ALL 15 non-preserved slugs) binds explicit meshNames
    //    AND never writes false `metallic: 1.0` on dielectric wood/bark/concrete/fabric/roof/soil/stucco materials!
    const all15RemasteredSlugs = [
      "ai-samples",
      "vegetation",
      "buildings",
      "vehicles",
      "outdoor",
      "furniture",
      "samples",
      "sprites",
      "traffic-kit",
      "agri-kit",
      "interior-kit",
      "datacenter-kit",
      "medical-kit",
      "military-kit",
      "crops-kit",
    ]
    const dielectricSuffixPattern = /(wood|bark|leaf|soil|brick|conc|stone|fabric|roof|asph|rubber|tire|melon|fur|cloth|grass|stucco|plinth|fascia|tile|paint|plaster|leather|sand|dirt|rock|clay|terracotta|ceramic|paper|book|plastic|matte)/i
    for (const slug of all15RemasteredSlugs) {
      const refM = JSON.parse(
        fs.readFileSync(path.join(modellibDir, "reference", slug, "manifest.json"), "utf8"),
      ) as { items: Array<{ id: string; materials?: Array<{ name: string; metallic?: number; meshNames?: string[] }> }> }
      for (const it of refM.items) {
        if (slug === "vehicles" && it.id === "hatchback-white") continue
        const mats = it.materials ?? []
        for (const mat of mats) {
          if (mats.length > 1) {
            assert.ok(
              Array.isArray(mat.meshNames) && mat.meshNames.length > 0,
              `${slug}/${it.id} material "${mat.name}" must specify meshNames to prevent material[0] override`,
            )
          }
          // Check only the material suffix after `${it.id}_` so asset IDs like `truck-concrete-mixer` or `rooftop-01` don't false-match metal suffixes
          const suffix = mat.name.includes(`${it.id}_`) ? mat.name.split(`${it.id}_`).pop()! : mat.name
          if (
            dielectricSuffixPattern.test(suffix) &&
            !/(wall|curtain)/i.test(suffix) &&
            typeof mat.metallic === "number"
          ) {
            assert.ok(
              mat.metallic < 0.5,
              `${slug}/${it.id} dielectric material "${mat.name}" (suffix="${suffix}") must not report metallic=${mat.metallic}`,
            )
          }
        }
      }
    }
  })

  it("verifies excavator kinematic linkage & zero floating/severed parts across articulated vehicles, construction, agri, medical, military & architectural machinery", () => {
    // 1. Flagship Excavator (`vehicles/excavator-yellow.glb`) engineering completeness + exact kinematic connectivity
    const excPath = path.join(modellibDir, "glb/vehicles/excavator-yellow.glb")
    const excMeta = parseGlb(excPath)
    assert.ok(
      excMeta.tris >= 4000,
      `vehicles/excavator-yellow must have realistic beveled engineering geometry (>=4000 tris), got ${excMeta.tris}`,
    )
    const excParts = extractSolidPartsFromGlb(excPath)
    const excNames = excParts.map((p) => p.name)
    const requiredExcavatorParts = [
      "boom_plate",
      "stick_plate",
      "bucket_shell",
      "bkt_cut_edge",
      "tooth_0",
      "tooth_4",
      "h_link_-0.10",
      "h_link_+0.10",
      "h_link_cross",
      "idler_link_-0.17",
      "idler_link_+0.17",
      "bcyl_-0.25_brl",
      "bcyl_-0.25_rod",
      "bcyl_+0.25_brl",
      "bcyl_+0.25_rod",
      "scyl_brl",
      "scyl_rod",
      "kcyl_brl",
      "kcyl_rod",
      "pin_boom_foot",
      "pin_bcyl_top",
      "pin_boom_stick",
      "pin_idler",
      "pin_knee",
      "pin_bkt_main",
      "pin_bkt_link",
      "slew_ring",
      "carbody",
      "cab_glass",
      "cwt_rear",
    ]
    for (const token of requiredExcavatorParts) {
      assert.ok(
        excNames.some((n) => n.includes(token)),
        `vehicles/excavator-yellow must include kinematic/structural sub-part matching "${token}"`,
      )
    }
    const excMst = maxMstPartGap(excParts, 0.012)
    assert.ok(
      excMst.maxGap <= 0.012,
      `vehicles/excavator-yellow has a disconnected/floating part (max MST gap=${excMst.maxGap.toFixed(4)}m on ${excMst.worstEdge})`,
    )
    // Explicitly assert direct physical contact along the boom -> stick -> bucket -> 4-bar linkage -> cylinder chain
    const findExc = (token: string): GlbPartGeometry => {
      const hit = excParts.find((p) => p.name.includes(token))
      assert.ok(hit, `Missing excavator part ${token}`)
      return hit
    }
    const kinematicPairs: Array<[string, string]> = [
      ["boom_plate", "pin_boom_foot"],
      ["boom_plate", "pin_boom_stick"],
      ["stick_plate", "pin_boom_stick"],
      ["stick_plate", "pin_bkt_main"],
      ["bkt_ear_-0.17", "pin_bkt_main"],
      ["bkt_ear_+0.17", "pin_bkt_main"],
      ["bkt_ear_-0.17", "bucket_shell"],
      ["bkt_ear_+0.17", "bucket_shell"],
      ["h_link_-0.10", "pin_bkt_link"],
      ["h_link_-0.10", "pin_knee"],
      ["idler_link_-0.17", "pin_idler"],
      ["idler_link_-0.17", "pin_knee"],
      ["kcyl_teye", "pin_knee"],
      ["kcyl_brl", "kcyl_rod"],
      ["scyl_brl", "scyl_rod"],
      ["bcyl_-0.25_brl", "bcyl_-0.25_rod"],
      ["bcyl_+0.25_brl", "bcyl_+0.25_rod"],
    ]
    for (const [tokA, tokB] of kinematicPairs) {
      const gap = partSurfaceGap(findExc(tokA), findExc(tokB), 0.05)
      assert.ok(
        gap <= 0.008,
        `Excavator kinematic joint ${tokA} <-> ${tokB} must be physically connected (gap=${gap.toFixed(4)}m)`,
      )
    }

    // 2. Strict 1.2cm (12mm) 3D surface-connectivity regression across ALL 616 engineered, architectural,
    //    organic & procedural remastered GLBs (every category except untouched preserved ShanHaiBi v4.7.14
    //    `industrial-kit`/`equipment`/`traffic`, `environment` terrain/rocks, and Poly Haven photogrammetry trees)!
    //    Uses intra-mesh welded-shell splitting + opaque-only enclosure checks so transparent glazing NEVER
    //    masks floating cab seats/steering columns and intra-mesh severed beaks/limbs NEVER pass silently.
    const strictAuditSlugs = new Set([
      "vehicles",
      "outdoor",
      "traffic-kit",
      "military-kit",
      "buildings",
      "ai-samples",
      "medical-kit",
      "datacenter-kit",
      "agri-kit",
      "interior-kit",
      "furniture",
      "samples",
      "sprites",
      "people-animals",
      "crops-kit",
    ])
    const intentionalMultiObjectFloorSets = new Set([
      "outdoor/sec-infrared-beam",
      "outdoor/rooftop-hvac-unit",
      "outdoor/fitness-parallel-bars",
      "outdoor/other-flagpole-3",
      "interior-kit/int-dining-table",
      "interior-kit/desk-chair",
      "interior-kit/int-kitchen-island",
      "furniture/desk-set",
    ])
    const failures: string[] = []
    let auditedCount = 0
    for (const it of rootManifest.items) {
      if (!strictAuditSlugs.has(it.slug)) continue
      if (it.slug === "vehicles" && it.id === "hatchback-white") continue
      if (it.slug === "crops-kit" && it.id === "crop-apple-tree") continue
      const key = `${it.slug}/${it.id}`
      const relGlb = it.glbUrl.replace(/^\/kits\/modellib\//, "")
      const parts = extractSolidPartsFromGlb(path.join(modellibDir, relGlb))
      assert.ok(parts.length >= 1, `${key} must contain solid mesh parts`)
      const allowFloorSet = intentionalMultiObjectFloorSets.has(key)
      const { maxGap, worstEdge } = maxMstPartGap(parts, 0.012, allowFloorSet)
      auditedCount += 1
      if (maxGap > 0.012) {
        failures.push(`${key}: max MST gap=${maxGap.toFixed(4)}m on ${worstEdge}`)
      }
    }
    assert.ok(auditedCount >= 610, `Expected >= 610 strictly audited GLBs, got ${auditedCount}`)
    assert.equal(
      failures.length,
      0,
      `Found ${failures.length} GLB(s) with disconnected/floating parts (>12mm):\n  ${failures.join("\n  ")}`,
    )
  })
})
