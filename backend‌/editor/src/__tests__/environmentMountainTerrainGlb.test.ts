import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"

import { type EditableScene } from "@/lib/editorTypes"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import { extractGlbPbrMaterials } from "@/lib/glbMaterialExtractor"
import { getLoadedModelLibManifest } from "@/lib/twin3dModelLibCatalog"
import {
  applyMacroLibraryCameraFraming,
  createLibraryModelFromPreset,
  resolveModelInspectorRole,
} from "@/lib/twinModelAuthoring"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"

const editorRoot = path.resolve(import.meta.dirname, "../..")
const kitsRoot = path.resolve(editorRoot, "../kits/modellib")

function makeBlankScene(): EditableScene & TwinSceneDocument {
  return {
    view: "scene",
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [createDefaultTwinCamera()],
    materials: [],
    nodes: [],
    interactions: [],
    dataBindings: [],
    extensions: [],
    cuboids: [],
  }
}

interface GltfDoc {
  asset: { generator?: string }
  nodes: Array<{ name?: string; children?: number[]; mesh?: number }>
  meshes: Array<{
    name?: string
    primitives: Array<{ attributes: Record<string, number>; indices?: number; material?: number; mode?: number }>
  }>
  materials: Array<{
    name?: string
    pbrMetallicRoughness?: {
      baseColorFactor?: number[]
      baseColorTexture?: { index: number }
      metallicFactor?: number
      roughnessFactor?: number
    }
    normalTexture?: { index: number }
    alphaMode?: string
  }>
  textures: Array<{ source: number; sampler?: number }>
  samplers: Array<{ minFilter?: number; magFilter?: number }>
  images: Array<{ bufferView?: number; mimeType?: string; uri?: string }>
  accessors: Array<{
    bufferView: number
    byteOffset?: number
    componentType: number
    count: number
    type: string
    min?: number[]
    max?: number[]
  }>
  bufferViews: Array<{ byteOffset?: number; byteLength: number }>
}

function readGlb(file: string): { doc: GltfDoc; bin: Buffer; bytes: Buffer } {
  const bytes = fs.readFileSync(file)
  assert.equal(bytes.readUInt32LE(0), 0x46546c67, `${file} must be binary glTF`)
  assert.equal(bytes.readUInt32LE(4), 2)
  assert.equal(bytes.readUInt32LE(8), bytes.length, "GLB header length must match file size")
  const jsonLen = bytes.readUInt32LE(12)
  assert.equal(bytes.readUInt32LE(16), 0x4e4f534a)
  const doc = JSON.parse(bytes.subarray(20, 20 + jsonLen).toString("utf8")) as GltfDoc
  const binHeader = 20 + jsonLen
  const binLen = bytes.readUInt32LE(binHeader)
  assert.equal(bytes.readUInt32LE(binHeader + 4), 0x004e4942)
  const bin = bytes.subarray(binHeader + 8, binHeader + 8 + binLen)
  return { doc, bin, bytes }
}

function accessorFloats(doc: GltfDoc, bin: Buffer, index: number): Float32Array {
  const acc = doc.accessors[index]!
  assert.equal(acc.componentType, 5126)
  const view = doc.bufferViews[acc.bufferView]!
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type] ?? 1
  const start = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const copy = Buffer.from(bin.subarray(start, start + acc.count * comps * 4))
  return new Float32Array(copy.buffer, copy.byteOffset, acc.count * comps)
}

function accessorIndices(doc: GltfDoc, bin: Buffer, index: number): Uint32Array {
  const acc = doc.accessors[index]!
  assert.equal(acc.componentType, 5125, "terrain indices must be UNSIGNED_INT")
  const view = doc.bufferViews[acc.bufferView]!
  const start = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const copy = Buffer.from(bin.subarray(start, start + acc.count * 4))
  return new Uint32Array(copy.buffer, copy.byteOffset, acc.count)
}

function imageSize(bytes: Buffer, mimeType: string): { width: number; height: number } {
  if (mimeType === "image/png") {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  assert.equal(mimeType, "image/jpeg")
  assert.equal(bytes.readUInt16BE(0), 0xffd8)
  let off = 2
  while (off < bytes.length) {
    const marker = bytes.readUInt16BE(off)
    const len = bytes.readUInt16BE(off + 2)
    if (marker >= 0xffc0 && marker <= 0xffc2) {
      return { height: bytes.readUInt16BE(off + 5), width: bytes.readUInt16BE(off + 7) }
    }
    off += 2 + len
  }
  throw new Error("JPEG SOF marker not found")
}

const isPow2 = (n: number) => n > 0 && (n & (n - 1)) === 0

const MOUNTAIN_CASES = [
  {
    id: "mountain-a",
    presetId: "3d-modellib-environment-mountain-a",
    root: "山",
    prims: ["山_primitive0", "山_primitive1"],
    mats: ["shore_sand", "forest_ridge"],
    minMeters: [4500, 420, 4800] as const,
  },
  {
    id: "mountain-b",
    presetId: "3d-modellib-environment-mountain-b",
    root: "Rectangle_#1_高程_Level.001",
    prims: [] as string[],
    mats: ["mountain_terrain"],
    minMeters: [3200, 410, 6100] as const,
  },
] as const

describe("环境 > 地形 山体A / 山体B rebuilt terrain GLBs", () => {
  const manifest = getLoadedModelLibManifest("environment")
  assert.ok(manifest, "environment manifest.json must be loaded")

  for (const tc of MOUNTAIN_CASES) {
    const item = manifest.items.find((it) => it.id === tc.id)
    const expectedMeshes = tc.prims.length > 0 ? [...tc.prims] : [tc.root]

    it(`${tc.id}: manifest layerTree, white-albedo textured materials and km-scale size match the GLB`, () => {
      assert.ok(item, `${tc.id} manifest item`)
      assert.equal(item.tertiaryTag, "地形")
      assert.equal(item.premium, true)
      assert.equal(item.configSchema, "environment-terrain")
      assert.deepEqual(
        item.layerTree.map((n) => [n.name, (n.children ?? []).map((c) => c.name)]),
        [[tc.root, [...tc.prims]]],
      )
      assert.deepEqual(
        (item.materials ?? []).map((m) => [m.name, m.albedoColor, m.meshNames]),
        tc.mats.map((name, idx) => [name, "#ffffff", [expectedMeshes[idx]]]),
        "library materials must keep white albedo so the baked terrain texture is not tinted",
      )

      const { doc, bin, bytes } = readGlb(path.join(kitsRoot, "glb", "environment", `${tc.id}.glb`))
      assert.equal(/sculta/i.test(doc.asset.generator ?? ""), false, "legacy sculta mountain must be gone")
      assert.equal(doc.asset.generator?.includes("blender"), true, "GLB must come from Blender 5.3 Cycles 4K pipeline")
      assert.equal(doc.nodes[0]?.name, tc.root)
      assert.deepEqual(
        (doc.nodes[0]?.children ?? []).map((c) => doc.nodes[c]?.name),
        [...tc.prims],
      )
      assert.deepEqual(
        doc.materials.map((m) => m.name),
        [...tc.mats],
      )

      // Embedded power-of-two textures (engine builds a mip chain + anisotropy -> no shimmer).
      assert.equal(doc.images.length, 2)
      for (const img of doc.images) {
        assert.equal(img.uri, undefined, "textures must be embedded in the GLB")
        assert.ok(typeof img.bufferView === "number")
        const view = doc.bufferViews[img.bufferView]!
        const imgBytes = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength)
        const { width, height } = imageSize(imgBytes, img.mimeType ?? "")
        assert.ok(isPow2(width) && isPow2(height), `texture ${width}x${height} must be power-of-two`)
        assert.equal(width, 4096, "Cycles baked terrain texture width must be 4096")
        assert.equal(height, 4096, "Cycles baked terrain texture height must be 4096")
      }
      assert.equal(doc.samplers[0]?.minFilter, 9987, "trilinear minification")
      for (const mat of doc.materials) {
        assert.deepEqual(mat.pbrMetallicRoughness?.baseColorFactor, [1, 1, 1, 1])
        assert.equal(mat.pbrMetallicRoughness?.metallicFactor, 0)
        assert.ok(typeof mat.pbrMetallicRoughness?.baseColorTexture?.index === "number")
        assert.ok(typeof mat.normalTexture?.index === "number")
        assert.equal(mat.alphaMode, undefined, "terrain stays opaque (no sorting artefacts)")
      }

      // Geometry: seated on y=0.05m, upward heightfield, km-scale real-world size matching ShanHaiBi 3d-2.
      const min = [Infinity, Infinity, Infinity]
      const max = [-Infinity, -Infinity, -Infinity]
      const allXZ: Array<[number, number]> = []
      doc.meshes.forEach((mesh, meshIdx) => {
        assert.equal(mesh.name, expectedMeshes[meshIdx])
        assert.equal(mesh.primitives.length, 1)
        const prim = mesh.primitives[0]!
        assert.equal(prim.material, meshIdx)
        assert.equal(prim.mode, 4)
        for (const attr of ["POSITION", "NORMAL", "TANGENT", "TEXCOORD_0"]) {
          assert.ok(typeof prim.attributes[attr] === "number", `${mesh.name} missing ${attr}`)
        }
        const posAcc = doc.accessors[prim.attributes.POSITION!]!
        assert.ok(posAcc.count > 10_000, `${mesh.name} must be a dense heightfield (got ${posAcc.count})`)
        for (let a = 0; a < 3; a += 1) {
          min[a] = Math.min(min[a]!, posAcc.min![a]!)
          max[a] = Math.max(max[a]!, posAcc.max![a]!)
        }
        const normals = accessorFloats(doc, bin, prim.attributes.NORMAL!)
        const positions = accessorFloats(doc, bin, prim.attributes.POSITION!)
        for (let v = 0; v < posAcc.count; v += 1) allXZ.push([positions[v * 3]!, positions[v * 3 + 2]!])
        const tangents = accessorFloats(doc, bin, prim.attributes.TANGENT!)
        const uvs = accessorFloats(doc, bin, prim.attributes.TEXCOORD_0!)
        for (let v = 0; v < posAcc.count; v += 97) {
          const n = [normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!]
          const t = [tangents[v * 4]!, tangents[v * 4 + 1]!, tangents[v * 4 + 2]!]
          assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-3)
          assert.ok(n[1]! > 0, "terrain normals face up")
          assert.ok(Math.abs(Math.hypot(...t) - 1) < 1e-3)
          assert.ok(Math.abs(n[0]! * t[0]! + n[1]! * t[1]! + n[2]! * t[2]!) < 1e-3)
          assert.equal(Math.abs(tangents[v * 4 + 3]!), 1)
          assert.ok(uvs[v * 2]! >= 0 && uvs[v * 2]! <= 1 && uvs[v * 2 + 1]! >= 0 && uvs[v * 2 + 1]! <= 1)
        }
        const indices = accessorIndices(doc, bin, prim.indices!)
        assert.equal(indices.length % 3, 0)
        let maxIndex = 0
        for (const i of indices) maxIndex = Math.max(maxIndex, i)
        assert.ok(maxIndex < posAcc.count)
      })
      assert.ok(min[1]! >= 0.04 && min[1]! < 0.08, `terrain must sit just above y=0 (min y ${min[1]})`)
      const size = [max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!]
      for (let a = 0; a < 3; a += 1) {
        assert.ok(size[a]! >= tc.minMeters[a]!, `axis ${a}: GLB size ${size[a]!.toFixed(1)} too small`)
        assert.ok(
          Math.abs(size[a]! - item.approxSizeMeters[a]!) < 0.25,
          `axis ${a}: GLB size ${size[a]!.toFixed(2)} vs manifest ${item.approxSizeMeters[a]}`,
        )
      }

      // Organic shoreline: no dead-straight bbox-aligned cut where coast hit generator bounds.
      const sideSpan = (axis: 0 | 1, extreme: number) => {
        const along = allXZ.filter((p) => Math.abs(p[axis] - extreme) < 1.0).map((p) => p[1 - axis]!)
        return along.length ? Math.max(...along) - Math.min(...along) : 0
      }
      for (const [axis, extreme, label] of [
        [0, min[0]!, "west"],
        [0, max[0]!, "east"],
        [1, min[2]!, "north"],
        [1, max[2]!, "south"],
      ] as const) {
        const span = sideSpan(axis, extreme)
        assert.ok(span < 120, `${label} shoreline has a ${span.toFixed(1)} m straight edge on the bounding box`)
      }

      // Editor-side GLB PBR hydration sees the same white textured materials + mesh bindings.
      const extracted = extractGlbPbrMaterials(new Uint8Array(bytes))
      assert.ok(extracted)
      assert.deepEqual(
        extracted.materials.map((m) => [m.name, m.albedoColor, m.transparencyMode]),
        tc.mats.map((name) => [name, "#ffffff", "opaque"]),
      )
      expectedMeshes.forEach((meshName, idx) => {
        assert.ok(extracted.materials[idx]?.meshNames?.includes(meshName))
      })
    })

    it(`${tc.id}: placing the library preset creates live-exact hierarchy & camera far framing`, () => {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === tc.presetId)
      assert.ok(preset)
      assert.equal(preset.nodeProps?.gltfUrl, `/kits/modellib/glb/environment/${tc.id}.glb`)
      let seq = 0
      const placed = createLibraryModelFromPreset({
        scene: makeBlankScene(),
        preset,
        center: [0, 0, 0],
        size: preset.defaultSize3D,
        makeId: () => `${tc.id}-${++seq}`,
        attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
      })
      const nodes = placed.nextScene.nodes ?? []
      const mats = placed.nextScene.materials ?? []
      if (tc.prims.length > 0) {
        tc.prims.forEach((primName, idx) => {
          const prim = nodes.find((n) => n.name === primName)
          assert.ok(prim, `${primName} node`)
          assert.equal(prim.props?.locked, true)
          const mat = mats.find((m) => m.id === prim.materialId)
          assert.ok(mat, `${primName} bound material`)
          assert.equal(mat.name, tc.mats[idx])
          assert.equal(mat.pbr?.albedoColor, "#ffffff")
          assert.equal(mat.pbr?.metallic, 0)
        })
      } else {
        const leaf = nodes.find((n) => n.name === tc.root)
        assert.ok(leaf, `${tc.root} leaf node`)
        assert.equal(resolveModelInspectorRole(leaf), "library-inline-mesh")
        assert.equal(leaf.props?.inlineMeshKind, "inline-library-highperf")
        const mat = mats.find((m) => m.id === leaf.materialId)
        assert.ok(mat, `${tc.root} bound material`)
        assert.equal(mat.name, tc.mats[0])
      }
      assert.equal(placed.pieceNode.scale?.join(","), "1,1,1", "GLB renders at native metric size")

      // Macro camera framing expands far clip & room camera distance safely for km-scale terrain.
      const framed = applyMacroLibraryCameraFraming({
        scene: placed.nextScene,
        center: [0, 0, 0],
        size: preset.defaultSize3D,
      })
      const cam = framed.cameras?.[0]
      assert.ok(cam?.pose)
      assert.ok((cam.far ?? 0) >= 25_000)
      assert.ok((cam.zDistance?.[1] ?? 0) >= 25_000)
      const camDist = Math.hypot(
        cam.pose.position[0] - cam.pose.target[0],
        cam.pose.position[1] - cam.pose.target[1],
        cam.pose.position[2] - cam.pose.target[2],
      )
      assert.ok(camDist >= 3000, `room camera reframes to aerial distance (got ${camDist.toFixed(1)})`)
    })
  }
})
