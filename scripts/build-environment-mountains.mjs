#!/usr/bin/env node
// Builds 1:1 ShanHaiBi v4.7.14 `模型 > 模型库 > 环境 > 地形 > 山体A / 山体B` GLB terrain assets
// using local Blender 5.3.1 (Geometry Nodes cliff sculpting + Decimate + Cycles 4K baking).
//
// Live ShanHaiBi v4.7.14 ground-truth specifications (measured directly in Chrome editor `3d-2`):
//   * 山体A (`mountain-a`): ~4700 m x 460 m x 5060 m at scale=[1,1,1]
//       Node tree: 山 -> [山_primitive0, 山_primitive1]
//   * 山体B (`mountain-b`): ~3395 m x 450 m x 6470 m at scale=[1,1,1]
//       Node tree: Rectangle_#1_高程_Level.001 (single contiguous terrain leaf mesh)
//
// Usage:
//   node scripts/build-environment-mountains.mjs            # writes GLBs + preview renders + updates manifest.json
//   node scripts/build-environment-mountains.mjs --only=mountain-a
//   node scripts/build-environment-mountains.mjs --png      # embed lossless PNG instead of JPEG

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const BACKEND_DIR = path.join(REPO_ROOT, "backend\u200c")
const MODELLIB_DIR = path.join(BACKEND_DIR, "kits", "modellib")
const BLENDER_BIN =
  process.env.BLENDER_BIN ?? "/Applications/Blender.app/Contents/MacOS/Blender"
const BLENDER_PY = path.join(REPO_ROOT, "scripts", "blender_bake_mountains.py")

const argv = process.argv.slice(2)
const argValue = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : undefined
}
const FORCE_PNG = argv.includes("--png") || process.platform !== "darwin"
const ONLY = argValue("only")
const OUT_DIR = argValue("out")

// ───────────────────────────── model specs (1:1 live meters) ─────────────────────────────

const MODEL_SPECS = [
  {
    id: "mountain-a",
    seed: 47141,
    bounds: { xMin: -2650, xMax: 2650, zMin: -2850, zMax: 2850 },
    targetSizeMeters: [4780, 460, 5180],
    highGridW: 481,
    decimateRatio: 0.24,
    nodeTree: {
      mode: "split-mesh",
      rootName: "山",
      primNames: ["山_primitive0", "山_primitive1"],
      materials: [
        { name: "shore_sand", roughness: 0.9 },
        { name: "forest_ridge", roughness: 0.9 },
      ],
    },
    peakHeight: 460,
    coastWarp: 85,
    coastNoise: 55,
    coastQuantStep: 42,
    reliefScaleM: 420,
    previewYaw: -18,
    previewPitch: 28,
    contourNorm: [
      [-0.46, -0.96],
      [-0.18, -0.84],
      [-0.02, -0.92],
      [0.24, -0.78],
      [0.42, -0.84],
      [0.34, -0.56],
      [0.48, -0.44],
      [0.54, -0.20],
      [0.64, -0.14],
      [0.52, -0.02],
      [0.72, 0.08],
      [0.74, 0.24],
      [0.66, 0.34],
      [0.86, 0.44],
      [0.98, 0.56],
      [0.82, 0.62],
      [0.56, 0.52],
      [0.46, 0.62],
      [0.78, 0.78],
      [0.74, 0.92],
      [0.34, 0.88],
      [0.14, 0.70],
      [0.20, 0.84],
      [0.08, 0.98],
      [-0.04, 0.96],
      [-0.22, 0.72],
      [-0.42, 0.74],
      [-0.48, 0.56],
      [-0.64, 0.40],
      [-0.86, 0.22],
      [-0.96, 0.08],
      [-0.88, -0.08],
      [-0.60, -0.12],
      [-0.22, -0.28],
      [-0.48, -0.34],
      [-0.68, -0.30],
      [-0.82, -0.44],
      [-0.78, -0.56],
      [-0.98, -0.50],
      [-0.92, -0.66],
      [-0.58, -0.78],
    ].map(([nx, nz]) => [nx * 2390, nz * 2590]),
    ridgesNorm: [
      {
        pts: [
          [-0.44, -0.82],
          [-0.22, -0.56],
          [-0.04, -0.22],
          [0.04, 0.14],
          [-0.02, 0.54],
          [0.02, 0.84],
        ],
        w: 1.0,
        r: 680,
      },
      {
        pts: [
          [-0.88, -0.56],
          [-0.56, -0.64],
          [-0.22, -0.56],
          [0.16, -0.58],
          [0.34, -0.68],
        ],
        w: 0.78,
        r: 520,
      },
      {
        pts: [
          [-0.82, 0.08],
          [-0.48, 0.02],
          [-0.04, -0.02],
          [0.42, 0.08],
          [0.64, 0.22],
        ],
        w: 0.85,
        r: 560,
      },
      {
        pts: [
          [-0.40, 0.56],
          [-0.14, 0.36],
          [0.24, 0.36],
          [0.62, 0.46],
          [0.86, 0.54],
        ],
        w: 0.72,
        r: 500,
      },
      {
        pts: [
          [0.12, 0.60],
          [0.44, 0.78],
          [0.68, 0.86],
        ],
        w: 0.48,
        r: 420,
      },
    ],
    roadsNorm: [
      [
        [-0.78, -0.48],
        [-0.48, -0.56],
        [-0.22, -0.46],
        [-0.04, -0.26],
        [0.14, -0.18],
        [0.38, -0.34],
      ],
      [
        [-0.76, 0.14],
        [-0.52, 0.16],
        [-0.30, 0.26],
        [-0.10, 0.20],
        [0.12, 0.28],
        [0.34, 0.20],
        [0.54, 0.28],
      ],
      [
        [-0.34, 0.58],
        [-0.12, 0.46],
        [0.08, 0.52],
        [0.22, 0.66],
        [0.52, 0.74],
      ],
    ],
    coastalPlainsNorm: [
      { cx: 0.64, cz: 0.54, rx: 0.26, rz: 0.18, s: 0.38 },
      { cx: -0.78, cz: 0.12, rx: 0.20, rz: 0.16, s: 0.28 },
    ],
  },
  {
    id: "mountain-b",
    seed: 14149,
    bounds: { xMin: -1950, xMax: 1950, zMin: -3550, zMax: 3550 },
    targetSizeMeters: [3535, 450, 6560],
    highGridW: 401,
    decimateRatio: 0.26,
    nodeTree: {
      mode: "single-mesh",
      rootName: "Rectangle_#1_高程_Level.001",
      materials: [{ name: "mountain_terrain", roughness: 0.9 }],
    },
    peakHeight: 450,
    coastWarp: 68,
    coastNoise: 46,
    coastQuantStep: 24,
    reliefScaleM: 460,
    previewYaw: 52,
    previewPitch: 25,
    contourNorm: [
      [-0.02, -0.99],
      [0.18, -0.91],
      [0.32, -0.80],
      [0.44, -0.62],
      [0.64, -0.52],
      [0.90, -0.44],
      [0.96, -0.32],
      [0.72, -0.22],
      [0.68, -0.06],
      [0.94, 0.12],
      [0.86, 0.34],
      [0.54, 0.56],
      [0.34, 0.72],
      [0.24, 0.88],
      [-0.08, 0.98],
      [-0.36, 0.92],
      [-0.56, 0.68],
      [-0.72, 0.42],
      [-0.84, 0.14],
      [-0.96, -0.18],
      [-0.88, -0.48],
      [-0.64, -0.78],
      [-0.38, -0.92],
    ].map(([nx, nz]) => [nx * 1768, nz * 3280]),
    ridgesNorm: [
      {
        pts: [
          [-0.08, -0.84],
          [-0.22, -0.52],
          [-0.34, -0.18],
          [-0.32, 0.18],
          [-0.26, 0.52],
          [-0.18, 0.84],
        ],
        w: 1.0,
        r: 720,
      },
      {
        pts: [
          [-0.22, -0.52],
          [0.16, -0.44],
          [0.42, -0.36],
        ],
        w: 0.68,
        r: 460,
      },
      {
        pts: [
          [-0.34, -0.12],
          [0.12, -0.02],
          [0.46, 0.08],
        ],
        w: 0.72,
        r: 500,
      },
      {
        pts: [
          [-0.28, 0.34],
          [0.10, 0.38],
          [0.36, 0.48],
        ],
        w: 0.58,
        r: 440,
      },
      {
        pts: [
          [-0.78, -0.22],
          [-0.50, -0.16],
          [-0.34, -0.18],
        ],
        w: 0.55,
        r: 420,
      },
    ],
    roadsNorm: [
      [
        [0.14, -0.76],
        [0.24, -0.54],
        [0.42, -0.40],
        [0.64, -0.36],
      ],
      [
        [-0.06, -0.32],
        [0.18, -0.22],
        [0.46, -0.12],
        [0.72, 0.12],
        [0.62, 0.34],
        [0.26, 0.54],
        [-0.04, 0.74],
      ],
      [
        [-0.54, -0.44],
        [-0.46, -0.12],
        [-0.56, 0.24],
        [-0.38, 0.56],
      ],
    ],
    coastalPlainsNorm: [
      { cx: 0.74, cz: -0.38, rx: 0.32, rz: 0.18, s: 0.92, sandy: true },
      { cx: 0.60, cz: 0.16, rx: 0.36, rz: 0.34, s: 0.78, sandy: false },
      { cx: 0.32, cz: 0.56, rx: 0.26, rz: 0.22, s: 0.65, sandy: false },
    ],
  },
]

// ───────────────────────────── texture encoding ─────────────────────────────

function encodeTextureFile(pngPath, quality) {
  if (FORCE_PNG) {
    return { bytes: fs.readFileSync(pngPath), mimeType: "image/png" }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mtn-jpg-"))
  try {
    const dst = path.join(dir, "out.jpg")
    execFileSync(
      "sips",
      ["-s", "format", "jpeg", "-s", "formatOptions", String(quality), pngPath, "--out", dst],
      { stdio: "ignore" },
    )
    return { bytes: fs.readFileSync(dst), mimeType: "image/jpeg" }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// ───────────────────────────── GLB writer ─────────────────────────────

function writeGlb(spec, meta, albedo, normalMap) {
  const chunks = []
  let offset = 0
  const bufferViews = []
  const accessors = []
  const pushView = (buf, target) => {
    const pad = (4 - (offset % 4)) % 4
    if (pad) {
      chunks.push(Buffer.alloc(pad))
      offset += pad
    }
    const view = { buffer: 0, byteOffset: offset, byteLength: buf.length }
    if (target) view.target = target
    bufferViews.push(view)
    chunks.push(buf)
    offset += buf.length
    return bufferViews.length - 1
  }
  const pushRawAccessor = (filePath, count, type, componentType, target, extra = {}) => {
    const raw = fs.readFileSync(filePath)
    const view = pushView(raw, target)
    accessors.push({ bufferView: view, componentType, count, type, ...extra })
    return accessors.length - 1
  }

  const albedoView = pushView(albedo.bytes)
  const normalView = pushView(normalMap.bytes)
  const isSplit = spec.nodeTree.mode === "split-mesh"
  const meshNames = isSplit ? spec.nodeTree.primNames : [spec.nodeTree.rootName]
  const meshes = []

  meta.primitives.forEach((p, idx) => {
    const posAcc = pushRawAccessor(`${p.prefix}.pos.bin`, p.vertexCount, "VEC3", 5126, 34962, {
      min: p.min,
      max: p.max,
    })
    const norAcc = pushRawAccessor(`${p.prefix}.nor.bin`, p.vertexCount, "VEC3", 5126, 34962)
    const tanAcc = pushRawAccessor(`${p.prefix}.tan.bin`, p.vertexCount, "VEC4", 5126, 34962)
    const uvAcc = pushRawAccessor(`${p.prefix}.uv.bin`, p.vertexCount, "VEC2", 5126, 34962)
    const idxAcc = pushRawAccessor(`${p.prefix}.idx.bin`, p.triCount * 3, "SCALAR", 5125, 34963)
    meshes.push({
      name: meshNames[idx],
      primitives: [
        {
          attributes: { POSITION: posAcc, NORMAL: norAcc, TANGENT: tanAcc, TEXCOORD_0: uvAcc },
          indices: idxAcc,
          material: idx,
          mode: 4,
        },
      ],
    })
  })

  const nodes = isSplit
    ? [
        { name: spec.nodeTree.rootName, children: [1, 2] },
        { name: spec.nodeTree.primNames[0], mesh: 0 },
        { name: spec.nodeTree.primNames[1], mesh: 1 },
      ]
    : [{ name: spec.nodeTree.rootName, mesh: 0 }]

  const bin = Buffer.concat(chunks)
  const gltf = {
    asset: {
      version: "2.0",
      generator: "digitaltwin blender-5.3-cycles-geonodes 3.0",
      extras: {
        source: "ShanHaiBi v4.7.14 模型>环境>地形 1:1 km-scale (Blender 5.3.1 Geometry Nodes + Cycles 4K)",
        modellibItemId: spec.id,
      },
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    meshes,
    materials: spec.nodeTree.materials.map((m) => ({
      name: m.name,
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: 0 },
        metallicFactor: 0,
        roughnessFactor: m.roughness,
      },
      normalTexture: { index: 1, scale: 1 },
    })),
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }],
    images: [
      { name: `${spec.id}-albedo`, bufferView: albedoView, mimeType: albedo.mimeType },
      { name: `${spec.id}-normal`, bufferView: normalView, mimeType: normalMap.mimeType },
    ],
    textures: [
      { sampler: 0, source: 0 },
      { sampler: 0, source: 1 },
    ],
    accessors,
    bufferViews,
    buffers: [{ byteLength: bin.length }],
  }
  let json = Buffer.from(JSON.stringify(gltf), "utf8")
  const jsonPad = (4 - (json.length % 4)) % 4
  json = Buffer.concat([json, Buffer.alloc(jsonPad, 0x20)])
  const binPad = (4 - (bin.length % 4)) % 4
  const binPadded = Buffer.concat([bin, Buffer.alloc(binPad)])
  const header = Buffer.alloc(12)
  header.writeUInt32LE(0x46546c67, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + json.length + 8 + binPadded.length, 8)
  const jsonHdr = Buffer.alloc(8)
  jsonHdr.writeUInt32LE(json.length, 0)
  jsonHdr.writeUInt32LE(0x4e4f534a, 4)
  const binHdr = Buffer.alloc(8)
  binHdr.writeUInt32LE(binPadded.length, 0)
  binHdr.writeUInt32LE(0x004e4942, 4)
  return Buffer.concat([header, jsonHdr, json, binHdr, binPadded])
}

// ───────────────────────────── main ─────────────────────────────

function syncManifestSizes(sizeById) {
  const manifestPath = path.join(MODELLIB_DIR, "reference", "environment", "manifest.json")
  const doc = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
  for (const [id, size] of sizeById.entries()) {
    const item = doc.items.find((it) => it.id === id)
    if (!item) continue
    item.approxSizeMeters = size.map((v) => Number(v.toFixed(1)))
    if (id === "mountain-a") {
      item.description =
        "千米级沿海多峰海岛地形（Blender 5.3 Geometry Nodes 三维岩崖雕塑 + Cycles 4K 光追 AO/林冠/分层岩壁烘焙，4.7×5.1 km 真机尺度），对应山海鲸模型库「环境 > 地形 > 山体A」。"
      item.notes =
        "Editor tree wraps as 模型层 > 山体A [N] (库模型) > 山体A1 > 内联节点 > 山 -> [山_primitive0, 山_primitive1]. Built by Blender 5.3.1 Geometry Nodes + Cycles 4K raytraced bake."
    } else if (id === "mountain-b") {
      item.description =
        "千米级南北向山脊半岛地形（Blender 5.3 Geometry Nodes 三维岩崖雕塑 + Cycles 4K 光追 AO/林冠/海湾浅滩烘焙，3.4×6.5 km 真机尺度），对应山海鲸模型库「环境 > 地形 > 山体B」。"
      item.notes =
        "Live ShanHaiBi 3d-2 verified single-mesh hierarchy Rectangle_#1_高程_Level.001. Built by Blender 5.3.1 Geometry Nodes + Cycles 4K raytraced bake."
    }
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8")
}

function main() {
  const specs = MODEL_SPECS.filter((s) => !ONLY || s.id === ONLY)
  if (specs.length === 0) throw new Error(`Unknown --only=${ONLY}`)
  if (!fs.existsSync(BLENDER_BIN)) {
    throw new Error(`Blender binary not found at ${BLENDER_BIN}`)
  }

  const glbDir = OUT_DIR ?? path.join(MODELLIB_DIR, "glb", "environment")
  const renderDir = OUT_DIR ?? path.join(MODELLIB_DIR, "renders", "environment")
  fs.mkdirSync(glbDir, { recursive: true })
  fs.mkdirSync(renderDir, { recursive: true })

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "mtn-blender-"))
  try {
    const specJsonPath = path.join(workDir, "specs.json")
    fs.writeFileSync(specJsonPath, JSON.stringify(specs), "utf8")

    const blenderArgs = [
      "--background",
      "--factory-startup",
      "--python",
      BLENDER_PY,
      "--",
      `--spec-json=${specJsonPath}`,
      `--out-dir=${workDir}`,
    ]
    if (ONLY) blenderArgs.push(`--only=${ONLY}`)
    console.log(`[mountain] Launching Blender 5.3.1 Cycles 4K pipeline...`)
    execFileSync(BLENDER_BIN, blenderArgs, { stdio: "inherit" })

    const sizeById = new Map()
    for (const spec of specs) {
      const meta = JSON.parse(fs.readFileSync(path.join(workDir, `${spec.id}-meta.json`), "utf8"))
      fs.copyFileSync(meta.previewPng, path.join(renderDir, `${spec.id}.png`))
      if (OUT_DIR) {
        fs.copyFileSync(meta.albedoPng, path.join(OUT_DIR, `${spec.id}-albedo.png`))
        fs.copyFileSync(meta.normalPng, path.join(OUT_DIR, `${spec.id}-normal.png`))
      }

      const albedo = encodeTextureFile(meta.albedoPng, 86)
      const normalMap = encodeTextureFile(meta.normalPng, 90)
      const glb = writeGlb(spec, meta, albedo, normalMap)
      fs.writeFileSync(path.join(glbDir, `${spec.id}.glb`), glb)

      const min = [0, 1, 2].map((a) => Math.min(...meta.primitives.map((p) => p.min[a])))
      const max = [0, 1, 2].map((a) => Math.max(...meta.primitives.map((p) => p.max[a])))
      const size = [0, 1, 2].map((a) => max[a] - min[a])
      sizeById.set(spec.id, size)
      const vcStr = meta.primitives.map((p) => p.vertexCount).join("+")
      const tcStr = meta.primitives.map((p) => p.triCount).join("+")
      console.log(
        `  [${spec.id}] glb ${(glb.length / 1024 / 1024).toFixed(2)} MB, verts ${vcStr}, ` +
          `tris ${tcStr}, size ${size.map((v) => v.toFixed(1)).join(" x ")} m`,
      )
    }

    if (!OUT_DIR) {
      syncManifestSizes(sizeById)
      console.log("  Updated environment/manifest.json approxSizeMeters cleanly.")
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
}

main()
