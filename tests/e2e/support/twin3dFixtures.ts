import fs from "node:fs";
import path from "node:path";
import {
  decodeDtkt,
  encodeDtpjFb,
  encodeKitScene3DFb,
  encodeTwinSceneDocumentFb,
  encodeTwinSceneProjectPatchDtpcFb,
  type DecodedDtktSnapshot,
  type DeploymentSettingsData,
  type KitScene3dInput,
  type TwinSceneEncodeOptions,
} from "./flatbuffersWire";

export { createTruncatedCorruptDtpjBuffer } from "./flatbuffersWire";

const E2E_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(E2E_ROOT, "..", "..");
export const BACKEND_ROOT = path.join(REPO_ROOT, "backend\u200c");
export const KITS_ASSETS_DIR = path.join(BACKEND_ROOT, "kits", "assets");
export const KITS_TEMPLATES_DIR = path.join(BACKEND_ROOT, "kits", "templates");

export interface VerifiedKitAsset {
  filename: string;
  filePath: string;
  publicUrl: string;
  sizeBytes: number;
  ext: string;
}

function verifyKitAsset(filename: string): VerifiedKitAsset {
  const filePath = path.join(KITS_ASSETS_DIR, filename);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Required E2E kit asset not found on disk: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  return {
    filename,
    filePath,
    publicUrl: `/kits/assets/${filename}`,
    sizeBytes: stat.size,
    ext: path.extname(filename).toLowerCase(),
  };
}

function findSmallestAssetByExt(extensions: readonly string[]): VerifiedKitAsset | null {
  if (!fs.existsSync(KITS_ASSETS_DIR)) {
    return null;
  }
  const normalizedExts = new Set(extensions.map((e) => e.toLowerCase()));
  let best: VerifiedKitAsset | null = null;

  for (const entry of fs.readdirSync(KITS_ASSETS_DIR)) {
    const ext = path.extname(entry).toLowerCase();
    if (!normalizedExts.has(ext)) continue;
    const filePath = path.join(KITS_ASSETS_DIR, entry);
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) continue;
    if (!best || stat.size < best.sizeBytes) {
      best = {
        filename: entry,
        filePath,
        publicUrl: `/kits/assets/${entry}`,
        sizeBytes: stat.size,
        ext,
      };
    }
  }
  return best;
}

export const KIT_GLB_ASSETS = {
  small11k: verifyKitAsset("238e34b77b6781b897c95bc16d40c9e2d0049312a5766d44c72b576f53a8a268.glb"),
  small11kAlt: verifyKitAsset("8622ddc99ccc043a84bde3d25c9032e213bf4b6c70c6baf86d928df2621a13fe.glb"),
  small15k: verifyKitAsset("18543120ed07cec129e548b99b1bcb85ee1c094e5483a997692cc968f9b10877.glb"),
  small25k: verifyKitAsset("eae2c636e37682f6795af4c82f5a98e86f76e56fa1cbdb6b003a90e87943bd82.glb"),
  medium55k: verifyKitAsset("9691844f52b0d435eb21dccfbe2818b3ecba2d058f44abb678bd0d8752da46dd.glb"),
  medium176k: verifyKitAsset("ae1d8be70572ee23749e27d630d909d89b57b5358619a290968e8b215b4cfad1.glb"),
} as const;

export const KIT_HDR_ASSETS = {
  small7k: verifyKitAsset("a14ad2f165d005e5b1dc5da8e3ba005897cb3e279b7eefb8bff491c768798f77.hdr"),
  medium65k: verifyKitAsset("2fc7dbdfaba04183b2f84cbe9cf09b1a61bb00230827f688ec9c68893b88d43f.hdr"),
} as const;

export const KIT_KTX2_ASSETS = {
  small65k: verifyKitAsset("eee9ef2b9fbd55489a5ceee2311f66bb80b2031f9d1bf677682ade94bdb6ce96.ktx2"),
  medium79k: verifyKitAsset("d9127036d8cab9f0f9c500a7d7895049c8b71f5487f257c81888a31cc51162fe.ktx2"),
} as const;

export const KIT_VIDEO_ASSETS = {
  smallestMp4: findSmallestAssetByExt([".mp4"]),
  smallestWebm: findSmallestAssetByExt([".webm"]),
  smallestAny: findSmallestAssetByExt([".mp4", ".webm"]),
} as const;

export function getVerifiedKitAssetPath(filename: string): string {
  return verifyKitAsset(filename).filePath;
}

export function createMinimalObjBuffer(): Buffer {
  const obj = [
    "# Minimal E2E Wavefront OBJ cube wedge",
    "o E2EBox",
    "v 0.0 0.0 0.0",
    "v 1.0 0.0 0.0",
    "v 1.0 1.0 0.0",
    "v 0.0 1.0 0.0",
    "v 0.0 0.0 1.0",
    "v 1.0 0.0 1.0",
    "v 1.0 1.0 1.0",
    "v 0.0 1.0 1.0",
    "vn 0.0 0.0 1.0",
    "vn 0.0 0.0 -1.0",
    "vt 0.0 0.0",
    "vt 1.0 0.0",
    "vt 1.0 1.0",
    "f 1/1/2 2/2/2 3/3/2",
    "f 1/1/2 3/3/2 4/3/2",
    "f 5/1/1 6/2/1 7/3/1",
    "f 5/1/1 7/3/1 8/3/1",
    "",
  ].join("\n");
  return Buffer.from(obj, "utf8");
}

export function createMinimalStlBuffer(): Buffer {
  // Binary STL: 80-byte header + uint32 triangle count (1) + 50-byte triangle record = 134 bytes
  const buf = Buffer.alloc(134, 0);
  buf.write("DigitalTwin E2E Minimal Binary STL", 0, "ascii");
  buf.writeUInt32LE(1, 80);
  // Normal (0, 0, 1)
  buf.writeFloatLE(0, 84);
  buf.writeFloatLE(0, 88);
  buf.writeFloatLE(1, 92);
  // Vertex 1 (0, 0, 0)
  buf.writeFloatLE(0, 96);
  buf.writeFloatLE(0, 100);
  buf.writeFloatLE(0, 104);
  // Vertex 2 (1, 0, 0)
  buf.writeFloatLE(1, 108);
  buf.writeFloatLE(0, 112);
  buf.writeFloatLE(0, 116);
  // Vertex 3 (0, 1, 0)
  buf.writeFloatLE(0, 120);
  buf.writeFloatLE(1, 124);
  buf.writeFloatLE(0, 128);
  // Attribute byte count = 0
  buf.writeUInt16LE(0, 132);
  return buf;
}

export function createMinimalPlyBuffer(): Buffer {
  const ply = [
    "ply",
    "format ascii 1.0",
    "element vertex 3",
    "property float x",
    "property float y",
    "property float z",
    "element face 1",
    "property list uchar int vertex_indices",
    "end_header",
    "0.0 0.0 0.0",
    "1.0 0.0 0.0",
    "0.0 1.0 0.0",
    "3 0 1 2",
    "",
  ].join("\n");
  return Buffer.from(ply, "utf8");
}

export function createMinimalSplatBuffer(): Buffer {
  // Standard antimatter15 .splat format: 32 bytes per Gaussian splat
  // [pos: float32x3 (12B), scale: float32x3 (12B), color: uint8x4 (4B), rot: uint8x4 (4B)]
  const splatCount = 4;
  const buf = Buffer.alloc(splatCount * 32, 0);
  const positions: ReadonlyArray<readonly [number, number, number]> = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let i = 0; i < splatCount; i += 1) {
    const off = i * 32;
    const pos = positions[i] ?? [0, 0, 0];
    buf.writeFloatLE(pos[0], off);
    buf.writeFloatLE(pos[1], off + 4);
    buf.writeFloatLE(pos[2], off + 8);
    buf.writeFloatLE(0.25, off + 12);
    buf.writeFloatLE(0.25, off + 16);
    buf.writeFloatLE(0.25, off + 20);
    buf.writeUInt8(64 + i * 40, off + 24);
    buf.writeUInt8(180, off + 25);
    buf.writeUInt8(240, off + 26);
    buf.writeUInt8(255, off + 27);
    buf.writeUInt8(255, off + 28);
    buf.writeUInt8(128, off + 29);
    buf.writeUInt8(128, off + 30);
    buf.writeUInt8(128, off + 31);
  }
  return buf;
}

export function createMinimalGltfJsonBuffer(): Buffer {
  // 3 float32 positions (36 bytes) + 3 uint16 indices (6 bytes) + 2 bytes padding = 44 bytes
  const bin = Buffer.alloc(44, 0);
  bin.writeFloatLE(0, 0);
  bin.writeFloatLE(0, 4);
  bin.writeFloatLE(0, 8);
  bin.writeFloatLE(1, 12);
  bin.writeFloatLE(0, 16);
  bin.writeFloatLE(0, 20);
  bin.writeFloatLE(0, 24);
  bin.writeFloatLE(1, 28);
  bin.writeFloatLE(0, 32);
  bin.writeUInt16LE(0, 36);
  bin.writeUInt16LE(1, 38);
  bin.writeUInt16LE(2, 40);

  const gltf = {
    asset: { version: "2.0", generator: "DigitalTwin-E2E-Fixture" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "E2ETriangle" }],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0 },
            indices: 1,
          },
        ],
      },
    ],
    buffers: [
      {
        uri: `data:application/octet-stream;base64,${bin.toString("base64")}`,
        byteLength: bin.length,
      },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 },
    ],
    accessors: [
      {
        bufferView: 0,
        byteOffset: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
      {
        bufferView: 1,
        byteOffset: 0,
        componentType: 5123,
        count: 3,
        type: "SCALAR",
      },
    ],
  };
  return Buffer.from(JSON.stringify(gltf, null, 2), "utf8");
}

export function createMultiPartAssemblyGlbBuffer(): Buffer {
  const h = 0.4;
  const faces: ReadonlyArray<{
    n: readonly [number, number, number];
    verts: ReadonlyArray<readonly [number, number, number]>;
  }> = [
    { n: [0, 0, 1], verts: [[-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]] },
    { n: [0, 0, -1], verts: [[h, -h, -h], [-h, -h, -h], [-h, h, -h], [h, h, -h]] },
    { n: [1, 0, 0], verts: [[h, -h, h], [h, -h, -h], [h, h, -h], [h, h, h]] },
    { n: [-1, 0, 0], verts: [[-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h]] },
    { n: [0, 1, 0], verts: [[-h, h, h], [h, h, h], [h, h, -h], [-h, h, -h]] },
    { n: [0, -1, 0], verts: [[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]] },
  ];

  const posBytes = 24 * 3 * 4;
  const normBytes = 24 * 3 * 4;
  const idxBytes = 36 * 2;
  const binLen = posBytes + normBytes + idxBytes; // 648 bytes (4-byte aligned)
  const binBuf = Buffer.alloc(binLen, 0);

  let posOff = 0;
  let normOff = posBytes;
  let idxOff = posBytes + normBytes;
  for (let f = 0; f < faces.length; f += 1) {
    const face = faces[f]!;
    const base = f * 4;
    for (let v = 0; v < 4; v += 1) {
      const p = face.verts[v]!;
      binBuf.writeFloatLE(p[0], posOff);
      binBuf.writeFloatLE(p[1], posOff + 4);
      binBuf.writeFloatLE(p[2], posOff + 8);
      posOff += 12;

      binBuf.writeFloatLE(face.n[0], normOff);
      binBuf.writeFloatLE(face.n[1], normOff + 4);
      binBuf.writeFloatLE(face.n[2], normOff + 8);
      normOff += 12;
    }
    const tri = [base, base + 1, base + 2, base, base + 2, base + 3];
    for (const idx of tri) {
      binBuf.writeUInt16LE(idx, idxOff);
      idxOff += 2;
    }
  }

  const gltf = {
    asset: { version: "2.0", generator: "DigitalTwin-E2E-MultiPart-Assembly" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "AssemblyRoot", children: [1, 2, 3, 4] },
      { name: "PartCore", mesh: 0, translation: [0.0, -0.25, 0.0] },
      { name: "PartLeft", mesh: 0, translation: [-0.9, 0.0, 0.0] },
      { name: "PartRight", mesh: 0, translation: [0.9, 0.0, 0.0] },
      { name: "PartTop", mesh: 0, translation: [0.0, 1.1, 0.0] },
    ],
    materials: [
      {
        name: "AssemblyBlue",
        pbrMetallicRoughness: {
          baseColorFactor: [0.25, 0.72, 0.96, 1.0],
          metallicFactor: 0.2,
          roughnessFactor: 0.45,
        },
      },
    ],
    meshes: [
      {
        name: "UnitCubePart",
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1 },
            indices: 2,
            material: 0,
          },
        ],
      },
    ],
    buffers: [{ byteLength: binLen }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes, byteLength: normBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes + normBytes, byteLength: idxBytes, target: 34963 },
    ],
    accessors: [
      {
        bufferView: 0,
        byteOffset: 0,
        componentType: 5126,
        count: 24,
        type: "VEC3",
        min: [-h, -h, -h],
        max: [h, h, h],
      },
      {
        bufferView: 1,
        byteOffset: 0,
        componentType: 5126,
        count: 24,
        type: "VEC3",
      },
      {
        bufferView: 2,
        byteOffset: 0,
        componentType: 5123,
        count: 36,
        type: "SCALAR",
      },
    ],
  };

  const jsonRaw = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPadLen = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunkLen = jsonRaw.length + jsonPadLen;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binLen;

  const glb = Buffer.alloc(totalLen, 0);
  glb.writeUInt32LE(0x46546c67, 0); // "glTF"
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(totalLen, 8);

  glb.writeUInt32LE(jsonChunkLen, 12);
  glb.writeUInt32LE(0x4e4f534a, 16); // "JSON"
  jsonRaw.copy(glb, 20);
  if (jsonPadLen > 0) {
    glb.fill(0x20, 20 + jsonRaw.length, 20 + jsonChunkLen);
  }

  const binHeaderOff = 20 + jsonChunkLen;
  glb.writeUInt32LE(binLen, binHeaderOff);
  glb.writeUInt32LE(0x004e4942, binHeaderOff + 4); // "BIN\0"
  binBuf.copy(glb, binHeaderOff + 8);
  return glb;
}

export function createZeroPivotMultiPartGlbBuffer(): Buffer {
  // Distinct non-identical part dimensions (so model-import-wasm's shared-instance deduplicator
  // does not recenter clones) while all sub-meshes share (0, 0, 0) node pivots (`E6`).
  const parts: ReadonlyArray<{
    offset: readonly [number, number, number];
    half: readonly [number, number, number];
  }> = [
    { offset: [-1.2, 0.0, 0.0], half: [0.35, 0.35, 0.35] },
    { offset: [0.0, 1.2, 0.0], half: [0.45, 0.55, 0.45] },
    { offset: [1.2, 0.0, 0.0], half: [0.5, 0.3, 0.4] },
  ];
  const makeFaces = (hx: number, hy: number, hz: number): ReadonlyArray<{
    n: readonly [number, number, number];
    verts: ReadonlyArray<readonly [number, number, number]>;
  }> => [
    { n: [0, 0, 1], verts: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], verts: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [1, 0, 0], verts: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], verts: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], verts: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], verts: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
  ];
  const unitFaces = makeFaces(0.4, 0.4, 0.4);

  const posBytesPerPart = 24 * 3 * 4;
  const normBytesPerPart = 24 * 3 * 4;
  const idxBytes = 36 * 2;
  const totalPosBytes = posBytesPerPart * parts.length;
  const totalNormBytes = normBytesPerPart;
  const binLen = totalPosBytes + totalNormBytes + idxBytes;
  const binBuf = Buffer.alloc(binLen, 0);

  for (let pIdx = 0; pIdx < parts.length; pIdx += 1) {
    const part = parts[pIdx]!;
    const offVec = part.offset;
    const faces = makeFaces(part.half[0], part.half[1], part.half[2]);
    let posOff = pIdx * posBytesPerPart;
    for (let f = 0; f < faces.length; f += 1) {
      const face = faces[f]!;
      for (let v = 0; v < 4; v += 1) {
        const pt = face.verts[v]!;
        binBuf.writeFloatLE(pt[0] + offVec[0], posOff);
        binBuf.writeFloatLE(pt[1] + offVec[1], posOff + 4);
        binBuf.writeFloatLE(pt[2] + offVec[2], posOff + 8);
        posOff += 12;
      }
    }
  }

  let normOff = totalPosBytes;
  let idxOff = totalPosBytes + totalNormBytes;
  for (let f = 0; f < unitFaces.length; f += 1) {
    const face = unitFaces[f]!;
    const base = f * 4;
    for (let v = 0; v < 4; v += 1) {
      binBuf.writeFloatLE(face.n[0], normOff);
      binBuf.writeFloatLE(face.n[1], normOff + 4);
      binBuf.writeFloatLE(face.n[2], normOff + 8);
      normOff += 12;
    }
    const tri = [base, base + 1, base + 2, base, base + 2, base + 3];
    for (const idx of tri) {
      binBuf.writeUInt16LE(idx, idxOff);
      idxOff += 2;
    }
  }

  const bufferViews = [
    ...parts.map((_, pIdx) => ({
      buffer: 0,
      byteOffset: pIdx * posBytesPerPart,
      byteLength: posBytesPerPart,
      target: 34962,
    })),
    { buffer: 0, byteOffset: totalPosBytes, byteLength: totalNormBytes, target: 34962 },
    { buffer: 0, byteOffset: totalPosBytes + totalNormBytes, byteLength: idxBytes, target: 34963 },
  ];
  const accessors = [
    ...parts.map((part, pIdx) => ({
      bufferView: pIdx,
      byteOffset: 0,
      componentType: 5126,
      count: 24,
      type: "VEC3",
      min: [
        part.offset[0] - part.half[0],
        part.offset[1] - part.half[1],
        part.offset[2] - part.half[2],
      ],
      max: [
        part.offset[0] + part.half[0],
        part.offset[1] + part.half[1],
        part.offset[2] + part.half[2],
      ],
    })),
    { bufferView: parts.length, byteOffset: 0, componentType: 5126, count: 24, type: "VEC3" },
    { bufferView: parts.length + 1, byteOffset: 0, componentType: 5123, count: 36, type: "SCALAR" },
  ];

  const gltf = {
    asset: { version: "2.0", generator: "DigitalTwin-E2E-ZeroPivot-Assembly" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "ZeroPivotRoot", children: [1, 2, 3] },
      { name: "ZeroPartLeft", mesh: 0 },
      { name: "ZeroPartCenter", mesh: 1 },
      { name: "ZeroPartRight", mesh: 2 },
    ],
    materials: [
      {
        name: "ZeroPivotBlue",
        pbrMetallicRoughness: {
          baseColorFactor: [0.3, 0.65, 0.95, 1.0],
          metallicFactor: 0.2,
          roughnessFactor: 0.45,
        },
      },
    ],
    meshes: parts.map((_, idx) => ({
      name: `ZeroPartMesh${idx}`,
      primitives: [
        {
          attributes: { POSITION: idx, NORMAL: parts.length },
          indices: parts.length + 1,
          material: 0,
        },
      ],
    })),
    buffers: [{ byteLength: binLen }],
    bufferViews,
    accessors,
  };

  const jsonRaw = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPadLen = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunkLen = jsonRaw.length + jsonPadLen;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binLen;

  const glb = Buffer.alloc(totalLen, 0);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(totalLen, 8);
  glb.writeUInt32LE(jsonChunkLen, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  jsonRaw.copy(glb, 20);
  if (jsonPadLen > 0) {
    glb.fill(0x20, 20 + jsonRaw.length, 20 + jsonChunkLen);
  }
  const binHeaderOff = 20 + jsonChunkLen;
  glb.writeUInt32LE(binLen, binHeaderOff);
  glb.writeUInt32LE(0x004e4942, binHeaderOff + 4);
  binBuf.copy(glb, binHeaderOff + 8);
  return glb;
}

export function createMultiFloorBuildingGlbBuffer(): Buffer {
  // Multi-floor building GLB (`BuildingRoot` -> `Floor1`, `Floor2`, `Floor3`) with distinct
  // per-floor dimensions and Y translations so ModelImportDialog expands `gltfSubGroup` ->
  // `gltfSubMesh` metadata proxies for `分层动画` live verification.
  const floors: ReadonlyArray<{
    name: string;
    translation: readonly [number, number, number];
    half: readonly [number, number, number];
    color: readonly [number, number, number, number];
  }> = [
    { name: "Floor1", translation: [0, 0.5, 0], half: [1.6, 0.45, 1.6], color: [0.22, 0.48, 0.78, 1.0] },
    { name: "Floor2", translation: [0, 1.5, 0], half: [1.45, 0.45, 1.45], color: [0.28, 0.68, 0.58, 1.0] },
    { name: "Floor3", translation: [0, 2.5, 0], half: [1.3, 0.45, 1.3], color: [0.85, 0.58, 0.24, 1.0] },
  ];
  const makeFaces = (hx: number, hy: number, hz: number): ReadonlyArray<{
    n: readonly [number, number, number];
    verts: ReadonlyArray<readonly [number, number, number]>;
  }> => [
    { n: [0, 0, 1], verts: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], verts: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [1, 0, 0], verts: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], verts: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], verts: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], verts: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
  ];
  const unitFaces = makeFaces(1.0, 0.45, 1.0);
  const posBytesPerFloor = 24 * 3 * 4;
  const normBytes = 24 * 3 * 4;
  const idxBytes = 36 * 2;
  const totalPosBytes = posBytesPerFloor * floors.length;
  const binLen = totalPosBytes + normBytes + idxBytes;
  const binBuf = Buffer.alloc(binLen, 0);

  for (let pIdx = 0; pIdx < floors.length; pIdx += 1) {
    const fl = floors[pIdx]!;
    const faces = makeFaces(fl.half[0], fl.half[1], fl.half[2]);
    let posOff = pIdx * posBytesPerFloor;
    for (const face of faces) {
      for (const pt of face.verts) {
        binBuf.writeFloatLE(pt[0], posOff);
        binBuf.writeFloatLE(pt[1], posOff + 4);
        binBuf.writeFloatLE(pt[2], posOff + 8);
        posOff += 12;
      }
    }
  }
  let normOff = totalPosBytes;
  let idxOff = totalPosBytes + normBytes;
  for (let f = 0; f < unitFaces.length; f += 1) {
    const face = unitFaces[f]!;
    const base = f * 4;
    for (let v = 0; v < 4; v += 1) {
      binBuf.writeFloatLE(face.n[0], normOff);
      binBuf.writeFloatLE(face.n[1], normOff + 4);
      binBuf.writeFloatLE(face.n[2], normOff + 8);
      normOff += 12;
    }
    for (const idx of [base, base + 1, base + 2, base, base + 2, base + 3]) {
      binBuf.writeUInt16LE(idx, idxOff);
      idxOff += 2;
    }
  }

  const bufferViews = [
    ...floors.map((_, idx) => ({
      buffer: 0,
      byteOffset: idx * posBytesPerFloor,
      byteLength: posBytesPerFloor,
      target: 34962,
    })),
    { buffer: 0, byteOffset: totalPosBytes, byteLength: normBytes, target: 34962 },
    { buffer: 0, byteOffset: totalPosBytes + normBytes, byteLength: idxBytes, target: 34963 },
  ];
  const accessors = [
    ...floors.map((fl, idx) => ({
      bufferView: idx,
      byteOffset: 0,
      componentType: 5126,
      count: 24,
      type: "VEC3",
      min: [-fl.half[0], -fl.half[1], -fl.half[2]],
      max: [fl.half[0], fl.half[1], fl.half[2]],
    })),
    { bufferView: floors.length, byteOffset: 0, componentType: 5126, count: 24, type: "VEC3" },
    { bufferView: floors.length + 1, byteOffset: 0, componentType: 5123, count: 36, type: "SCALAR" },
  ];

  const gltf = {
    asset: { version: "2.0", generator: "DigitalTwin-E2E-MultiFloor-Building" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "BuildingRoot", children: [1, 2, 3] },
      ...floors.map((fl, idx) => ({
        name: fl.name,
        mesh: idx,
        translation: [...fl.translation],
      })),
    ],
    materials: floors.map((fl) => ({
      name: `${fl.name}Mat`,
      pbrMetallicRoughness: {
        baseColorFactor: [...fl.color],
        metallicFactor: 0.15,
        roughnessFactor: 0.55,
      },
    })),
    meshes: floors.map((fl, idx) => ({
      name: fl.name,
      primitives: [
        {
          attributes: { POSITION: idx, NORMAL: floors.length },
          indices: floors.length + 1,
          material: idx,
        },
      ],
    })),
    buffers: [{ byteLength: binLen }],
    bufferViews,
    accessors,
  };

  const jsonRaw = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPadLen = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunkLen = jsonRaw.length + jsonPadLen;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binLen;

  const glb = Buffer.alloc(totalLen, 0);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(totalLen, 8);
  glb.writeUInt32LE(jsonChunkLen, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  jsonRaw.copy(glb, 20);
  if (jsonPadLen > 0) {
    glb.fill(0x20, 20 + jsonRaw.length, 20 + jsonChunkLen);
  }
  const binHeaderOff = 20 + jsonChunkLen;
  glb.writeUInt32LE(binLen, binHeaderOff);
  glb.writeUInt32LE(0x004e4942, binHeaderOff + 4);
  binBuf.copy(glb, binHeaderOff + 8);
  return glb;
}

export function createTruncatedCorruptGlbBuffer(): Buffer {
  // Valid GLB magic ("glTF"), version 2, bogus declared total length 2048, truncated after 24 bytes
  const buf = Buffer.alloc(24, 0);
  buf.writeUInt32LE(0x46546c67, 0); // "glTF"
  buf.writeUInt32LE(2, 4); // version 2
  buf.writeUInt32LE(2048, 8); // declared length > actual length
  buf.writeUInt32LE(512, 12); // JSON chunk length > remaining bytes
  buf.writeUInt32LE(0x4e4f534a, 16); // "JSON"
  buf.write("{\"as", 20, "ascii");
  return buf;
}

export function createFakeExeBuffer(): Buffer {
  const buf = Buffer.alloc(64, 0);
  buf.write("MZ", 0, "ascii"); // PE/DOS executable header
  buf.writeUInt32LE(0x40, 60);
  buf.write("This program cannot be run in DOS mode", 4, "ascii");
  return buf;
}

export function createFakeOsgbBuffer(): Buffer {
  // OpenSceneGraph binary (.osgb) header magic
  const buf = Buffer.alloc(64, 0);
  buf.writeUInt32LE(0x1505916c, 0);
  buf.writeUInt32LE(0x00000001, 4);
  buf.write("osg::Group", 8, "ascii");
  return buf;
}

export interface MarkerCoordinateRecord {
  id: string;
  name: string;
  lon: number;
  lat: number;
  alt: number;
  value: number;
  status: "normal" | "warning" | "alarm";
}

export const VALID_MARKERS: readonly MarkerCoordinateRecord[] = [
  { id: "mk-101", name: "北门哨口", lon: 120.15, lat: 30.28, alt: 10, value: 78, status: "normal" },
  { id: "mk-102", name: "配电房", lon: 120.152, lat: 30.281, alt: 16.5, value: 92, status: "warning" },
  { id: "mk-103", name: "冷却塔", lon: 120.148, lat: 30.279, alt: 22, value: 98, status: "alarm" },
  { id: "mk-104", name: "物流通道", lon: 120.151, lat: 30.2785, alt: 5.5, value: 64, status: "normal" },
];

export const VALID_MARKER_CSV = [
  "id,name,lon,lat,alt,value,status",
  ...VALID_MARKERS.map((m) => `${m.id},${m.name},${m.lon},${m.lat},${m.alt},${m.value},${m.status}`),
].join("\n");

export const VALID_MARKER_TOP3_CSV = [
  "id,name,lon,lat,alt,value,status",
  ...VALID_MARKERS.slice(0, 3).map(
    (m) => `${m.id},${m.name},${m.lon},${m.lat},${m.alt},${m.value},${m.status}`,
  ),
].join("\n");

export const MALFORMED_CHINESE_COMMA_MARKERS = [
  { id: "mk-bad-1", name: "错误坐标点A", coords: "120.15，30.28，10" },
  { id: "mk-bad-2", name: "错误坐标点B", coords: "120.16，30.29，15" },
] as const;

export const MALFORMED_CHINESE_COMMA_MARKER_CSV = [
  "id,name,coord",
  "mk-bad-1,错误坐标点A,120.15，30.28，10",
  "mk-bad-2,错误坐标点B,120.16，30.29，15",
].join("\n");

export const DUPLICATE_KEY_MARKERS: readonly MarkerCoordinateRecord[] = [
  { id: "dup-key-1", name: "节点甲-首次", lon: 120.15, lat: 30.28, alt: 10, value: 50, status: "normal" },
  { id: "dup-key-1", name: "节点甲-重复", lon: 120.151, lat: 30.281, alt: 12, value: 88, status: "warning" },
  { id: "dup-key-2", name: "节点乙", lon: 120.152, lat: 30.282, alt: 8, value: 30, status: "normal" },
];

export const DUPLICATE_KEY_MARKERS_CSV = [
  "key,name,lon,lat,alt",
  "M-001,点A,120.15,30.28,10",
  "M-001,点B重复,120.152,30.281,12",
].join("\n");

export const MALFORMED_FENCE_COORDS_CSV = [
  "x,y,z",
  "120.15,30.28",
  "120.16,abc,10",
].join("\n");

export interface HeatmapPoint {
  lon: number;
  lat: number;
  alt: number;
  value: number;
}

export const HEATMAP_POINTS_20: readonly HeatmapPoint[] = Array.from({ length: 20 }, (_, idx) => {
  const col = idx % 5;
  const row = Math.floor(idx / 5);
  return {
    lon: Number((120.148 + col * 0.0012).toFixed(6)),
    lat: Number((30.278 + row * 0.0011).toFixed(6)),
    alt: row * 2,
    value: 20 + ((idx * 17) % 80),
  };
});

export const HEATMAP_POINTS_20_CSV = [
  "lon,lat,alt,value",
  ...HEATMAP_POINTS_20.map((p) => `${p.lon},${p.lat},${p.alt},${p.value}`),
].join("\n");

export const HEATMAP_EXTREME_CSV = [
  "lon,lat,value",
  "120.15,30.28,0",
  "120.151,30.281,-10",
].join("\n");

export const WALK_WAYPOINTS_CSV = [
  "x,y,z",
  "-8,3,8",
  "0,4,0",
  "8,3,-6",
].join("\n");

export const PATH_WAYPOINTS_CSV = [
  "x,y,z",
  "-4,0.5,3",
  "0,0.5,3",
  "3,0.5,0",
  "4,0.5,-3",
].join("\n");

export const INSTANCE_MATRICES_CSV = [
  "m0,m1,m2,m3,m4,m5,m6,m7,m8,m9,m10,m11,m12,m13,m14,m15",
  ...Array.from({ length: 50 }, (_, idx) => {
    const x = ((idx % 10) * 1.4 - 6).toFixed(2);
    const z = (Math.floor(idx / 10) * 1.4 - 3).toFixed(2);
    return `1,0,0,0,0,1,0,0,0,0,1,0,${x},0.5,${z},1`;
  }),
].join("\n");

export const GEOJSON_SAMPLES = {
  buildings: {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: "e2e-bldg-1",
        properties: { name: "一号研发楼", zone: "A区", height: 45 },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [120.1495, 30.2795],
              [120.1502, 30.2795],
              [120.1502, 30.2801],
              [120.1495, 30.2801],
              [120.1495, 30.2795],
            ],
          ],
        },
      },
      {
        type: "Feature",
        id: "e2e-bldg-2",
        properties: { name: "二号数据中心", zone: "B区", height: 80 },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [120.1505, 30.2796],
              [120.1513, 30.2796],
              [120.1513, 30.2803],
              [120.1505, 30.2803],
              [120.1505, 30.2796],
            ],
          ],
        },
      },
    ],
  },
  empty: {
    type: "FeatureCollection",
    features: [],
  },
  missingHeight: {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: "e2e-bldg-no-height",
        properties: { name: "无高度建筑", zone: "C区" },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [120.1515, 30.2795],
              [120.1521, 30.2795],
              [120.1521, 30.2801],
              [120.1515, 30.2801],
              [120.1515, 30.2795],
            ],
          ],
        },
      },
    ],
  },
} as const;

export const VALID_LUA_EXTENSION_SCRIPT = `
-- @lang: lua54
local E2eExtension = {}
function E2eExtension:mounted()
  local inst = self.element:get_mounted_instance()
  if inst ~= nil and type(inst.set_state) == "function" then
    inst.set_state({ e2eMounted = true })
  end
  return { mounted = true, hasInstance = inst ~= nil }
end
function E2eExtension:update(dt)
  return { updated = true, dt = dt }
end
function E2eExtension:destroy() end
return E2eExtension
`.trim();

export const THROWING_LUA_EXTENSION_SCRIPT = `
-- @lang: lua54
local ThrowingExtension = {}
function ThrowingExtension:mounted()
  error("E2E controlled extension failure")
end
function ThrowingExtension:update()
  error("E2E controlled extension update failure")
end
return ThrowingExtension
`.trim();

/**
 * Structural TypeScript descriptor for a v2 3D TwinScene fixture.
 * Compile to pure FlatBuffers `DTCD` / `DTPJ` / `DTPC` binaries via
 * `encodeTwinSceneDocumentFb`, `createMinimalTwinSceneDtcd`,
 * `createMinimalTwinSceneDtpj`, or `createMinimalTwinSceneDtpcPatch`.
 */
export interface TwinSceneV2Document {
  schemaVersion: 2;
  view: "scene";
  background: string;
  camera: {
    position: [number, number, number];
    target: [number, number, number];
  };
  sceneSettings: {
    worldOrigin: {
      adaptive: boolean;
      lon: number;
      lat: number;
      alt: number;
      activePresetIndex?: number;
      presets?: Array<{ name: string; lon: number; lat: number; alt: number }>;
    };
    dayNight: {
      mode: "manual" | "custom" | "elapsed" | "pass" | "system";
      hour: number;
      cycleMinutes: number;
      timezone?: number;
    };
    mainCameraId: string;
    useCesiumCamera?: boolean;
    viewportShading?: "wireframe" | "solid" | "rendered";
    sceneMode?: "only3d" | "hybrid25d";
    light3d: {
      mode: "off" | "on" | "mobileOnly" | "promptBeforeLoad" | "autoByPerformance";
      minGpuScore: number;
      cacheBytes?: number;
    };
    quality: {
      aa: "none" | "msaa" | "taa";
      msaaSamples: 1 | 2 | 4 | 8;
      resolutionMode?: "component" | "screen";
      resolutionScale: number;
      highPosPrecision?: boolean;
      highColorPrecision?: boolean;
      disablePrepass: boolean;
      preloadSsr?: boolean;
      preloadVolumetricLight?: boolean;
      preloadAo?: boolean;
      preloadContactShadow?: boolean;
      warmupFile?: string;
    };
    postProcess: {
      contrast?: number;
      saturation?: number;
      hue?: number;
      hueIntensity?: number;
      brightness?: number;
      toneMapping: "aces" | "none";
      vignette?: { enabled: boolean; weight: number; color: string };
      dithering?: { enabled: boolean; intensity: number };
      colorGrading?: { enabled: boolean; lutUrl?: string; intensity: number };
      exposure: {
        mode: "manual" | "basicAuto" | "histogramAuto";
        value: number;
        compensation?: number;
        speedUp?: number;
        speedDown?: number;
        lowPercent?: number;
        highPercent?: number;
      };
      bloom: { enabled: boolean; weight?: number; textureRatio?: number; kernel?: number; tint?: string };
      glow?: { enabled: boolean; intensity: number; mainTextureRatio: number };
      ssr: { enabled: boolean; strength?: number; attenuation?: number; blurStrength?: number; highPrecisionEdge?: boolean };
      ao: {
        enabled: boolean;
        mode: "off" | "ssao" | "gtao";
        ssaoStrength?: number;
        ssaoRadius?: number;
        gtaoMaxDistance?: number;
        gtaoMaxPixel?: number;
        gtaoDarkFactor?: number;
        gtaoSteps?: number;
      };
      motionBlur?: { enabled: boolean; strength: number; samples: number; perObject: boolean };
      dof?: { enabled: boolean; factor: number; focusDistance: number; blurLevel: "low" | "medium" | "high" };
      heatDistortion?: { enabled: boolean; strength: number; density: number; frequency: number };
    };
    axisHelper?: boolean;
    plotScale?: number;
    grid: {
      enabled: boolean;
      size: number;
      step: number;
    };
    background?: string;
  };
  sky: {
    type: "dynamic" | "static";
    hdriUrl?: string;
    skyColor: string;
    skyAlpha?: number;
    skyMapIntensity?: number;
    lensFlareIntensity?: number;
    sun: {
      intensity: number;
      color?: string;
      azimuthDeg: number;
      affectSky?: boolean;
      atmosphereTint?: boolean;
      shadowsEnabled: boolean;
      shadowType?: "standard" | "cascaded";
      cascades: number;
    };
    ibl?: {
      source: "sky" | "file" | "url" | "texture";
      url?: string;
      reflectionIntensity?: number;
      diffuseIntensity?: number;
      rotationDeg?: number;
    };
    clouds?: {
      enabled: boolean;
      quality?: "low" | "medium" | "high";
      cloudType?: string;
      density?: number;
      coverage?: number;
      windSpeedKmh?: number;
      windDirDeg?: number;
      castShadows?: boolean;
    };
    fog: {
      enabled: boolean;
      density: number;
    };
    weather?: {
      windSpeed?: number;
      windDirDeg?: number;
      weatherType?: "none" | "rain" | "snow";
      rainIntensity?: number;
      puddleIntensity?: number;
      lightningFrequency?: number;
      snowIntensity?: number;
      snowAccumulation?: number;
    };
  };
  cameras: Array<{
    id: string;
    name: string;
    kind: "arcRotate" | "follow" | "walk" | "fps" | "thirdPerson" | "cesium";
    pose: {
      position: [number, number, number];
      target: [number, number, number];
    };
    fov: number;
    near: number;
    far: number;
    presets?: Array<{
      id: string;
      name: string;
      position: [number, number, number];
      target: [number, number, number];
      durationSec?: number;
    }>;
    walkPath?: Array<[number, number, number]>;
    collision?: {
      enabled: boolean;
      size?: [number, number, number];
      gravity?: boolean;
      jump?: boolean;
      lockPointer?: boolean;
    };
    followTargetId?: string;
    presetAvatar?: string;
    followDistance?: number;
    followHeightOffset?: number;
    followRotationDeg?: number;
    angularSpeed?: number;
    cameraDistanceCheck?: boolean;
  }>;
  materials: Array<{
    id: string;
    name: string;
    kind: "pbr" | "water" | "aoRegion";
    pbr?: {
      albedoColor?: string;
      metallic?: number;
      roughness?: number;
      ior?: number;
      alpha?: number;
      ssrEnabled?: boolean;
      emissiveColor?: string;
      emissiveNightOnly?: boolean;
      emissiveIntensity?: number;
      receiveVideoFusion?: boolean;
      receiveSnow?: boolean;
      receiveWater?: boolean;
      receiveAoRegion?: boolean;
    };
    water?: {
      foamWidth?: number;
      animSpeed?: number;
      refractionColor?: string;
      scatterColor?: string;
    };
  }>;
  nodes: Array<{
    id: string;
    name: string;
    parentId?: string;
    kind:
      | "transformGroup"
      | "gltfModel"
      | "primitive"
      | "instancedMesh"
      | "parametricLine"
      | "gisImagery"
      | "gisTerrain"
      | "tiles3d"
      | "gisVector"
      | "water"
      | "shallowWater"
      | "terrain"
      | "vegetationBrush"
      | "materialBrush"
      | "marker"
      | "flyline"
      | "fence"
      | "pipeline"
      | "streamer"
      | "polygon"
      | "heatmap"
      | "videoFusion"
      | "militaryPlot"
      | "pathAnimation"
      | "layerAnimation"
      | "explodeAnimation"
      | "carouselAnimation"
      | "particleSystem"
      | "spotLight"
      | "pointLight";
    visible?: boolean;
    nightOnly?: boolean;
    selectable?: boolean;
    highlightOnPick?: boolean;
    highlightColor?: string;
    position?: [number, number, number];
    rotationDeg?: [number, number, number];
    scale?: [number, number, number];
    independentOrigin?: { enabled: boolean; lon: number; lat: number; alt: number };
    materialId?: string;
    castShadows?: boolean;
    receiveShadows?: boolean;
    opacity?: number;
    collision?: boolean;
    popup?: {
      enabled: boolean;
      panelUid?: string;
      mode?: string;
      size?: [number, number];
      offset?: [number, number, number];
      showMode?: string;
    };
    distanceCheck?: {
      enabled: boolean;
      nearM: number;
      farM: number;
      cameraId?: string;
    };
    frustumCheck?: boolean;
    physics?: {
      enabled: boolean;
      dynamic?: boolean;
      disableSync?: boolean;
      mass?: number;
      shape?: string;
    };
    children?: string[];
    props?: Record<string, unknown>;
  }>;
  cuboids: Array<{
    id: string;
    name: string;
    category: "3d";
    presetId: string;
    center: [number, number, number];
    size: [number, number, number];
    color: [number, number, number];
  }>;
  interactions: Array<{
    id: string;
    name?: string;
    enabled: boolean;
    trigger: string;
    targetNodeId?: string;
    action: string;
    target: string;
    eventName?: string;
    actionPayload?: string;
    delayMs: number;
    triggerThreshold?: number;
    order?: string;
    dataConditionId?: string;
    targetStateId?: string;
  }>;
  dataBindings: Array<{
    id: string;
    targetNodeId: string;
    mode: "space" | "lonLatAlt";
    sourceId?: string;
    fieldMap?: Record<string, string>;
    tweenMs?: number;
    microScript?: string;
  }>;
  extensions: Array<{
    id: string;
    targetNodeId?: string;
    name: string;
    enabled: boolean;
    code: string;
  }>;
  [key: string]: unknown;
}

/**
 * Builds a typed `TwinSceneV2Document` fixture structure (pure TS object, zero JSON).
 */
export function createMinimalTwinSceneV2Document(
  overrides: Partial<TwinSceneV2Document> = {},
): TwinSceneV2Document {
  const base: TwinSceneV2Document = {
    schemaVersion: 2,
    view: "scene",
    background: "#131820",
    camera: {
      position: [12, 9, 14],
      target: [0, 0.5, 0],
    },
    sceneSettings: {
      worldOrigin: {
        adaptive: false,
        lon: 120.15,
        lat: 30.28,
        alt: 0,
      },
      dayNight: {
        mode: "manual",
        hour: 10,
        cycleMinutes: 24,
        timezone: 8,
      },
      mainCameraId: "cam-main",
      viewportShading: "rendered",
      sceneMode: "only3d",
      light3d: {
        mode: "off",
        minGpuScore: 30,
        cacheBytes: 0,
      },
      quality: {
        aa: "msaa",
        msaaSamples: 4,
        resolutionMode: "component",
        resolutionScale: 1,
        disablePrepass: false,
      },
      postProcess: {
        contrast: 1.0,
        saturation: 0,
        hue: 0,
        hueIntensity: 0,
        brightness: 0,
        toneMapping: "aces",
        exposure: {
          mode: "manual",
          value: 1.0,
        },
        bloom: {
          enabled: false,
          weight: 0.25,
          textureRatio: 0.5,
          kernel: 64,
        },
        ssr: {
          enabled: false,
          strength: 1.0,
          attenuation: 0.2,
          blurStrength: 0.02,
          highPrecisionEdge: false,
        },
        ao: {
          enabled: false,
          mode: "off",
        },
      },
      axisHelper: true,
      plotScale: 1.0,
      grid: {
        enabled: true,
        size: 100,
        step: 1,
      },
    },
    sky: {
      type: "dynamic",
      skyColor: "#87ceeb",
      sun: {
        intensity: 1.0,
        color: "#ffffff",
        azimuthDeg: 135,
        shadowsEnabled: true,
        shadowType: "cascaded",
        cascades: 3,
      },
      fog: {
        enabled: false,
        density: 0.002,
      },
    },
    cameras: [
      {
        id: "cam-main",
        name: "鸟瞰相机",
        kind: "arcRotate",
        pose: {
          position: [12, 9, 14],
          target: [0, 0.5, 0],
        },
        fov: 45,
        near: 0.1,
        far: 5000,
      },
    ],
    materials: [
      {
        id: "mat-default",
        name: "标准PBR材质",
        kind: "pbr",
        pbr: {
          albedoColor: "#3b82f6",
          metallic: 0.1,
          roughness: 0.6,
          ior: 1.5,
          alpha: 1.0,
        },
      },
    ],
    nodes: [
      {
        id: "node-bldg-1",
        name: "主楼体",
        kind: "primitive",
        materialId: "mat-default",
        position: [0, 1.5, 0],
        scale: [2, 3, 2],
        props: { shape: "box" },
      },
    ],
    cuboids: [
      {
        id: "cuboid-bldg-1",
        name: "主楼体",
        category: "3d",
        presetId: "3d-building",
        center: [0, 1.5, 0],
        size: [2, 3, 2],
        color: [0.23, 0.51, 0.96],
      },
    ],
    interactions: [],
    dataBindings: [],
    extensions: [],
  };

  const mainCamId = overrides.sceneSettings?.mainCameraId ?? base.sceneSettings.mainCameraId;
  const derivedCamera =
    overrides.camera ??
    (overrides.cameras?.length
      ? (overrides.cameras.find((c) => c.id === mainCamId)?.pose ?? overrides.cameras[0]?.pose)
      : undefined);

  return {
    ...base,
    ...overrides,
    ...(overrides.nodes !== undefined && overrides.cuboids === undefined ? { cuboids: [] } : {}),
    ...(derivedCamera ? { camera: derivedCamera } : {}),
  };
}

/**
 * Compiles a minimal (or overridden) 3D TwinScene directly into a pure native
 * FlatBuffers `DTCD` (`CanvasDocumentSnapshot`) binary with zero JSON.
 */
export function createMinimalTwinSceneDtcd(
  overrides: Partial<TwinSceneV2Document> = {},
  options: TwinSceneEncodeOptions = {},
): Uint8Array {
  const doc = createMinimalTwinSceneV2Document(overrides);
  return encodeTwinSceneDocumentFb(doc, options);
}

/**
 * Compiles a minimal (or overridden) 3D TwinScene into a pure FlatBuffers `DTPJ`
 * (`PublishedProject`) binary wrapping its `DTCD` board snapshot.
 */
export function createMinimalTwinSceneDtpj(
  overrides: Partial<TwinSceneV2Document> = {},
  options: TwinSceneEncodeOptions & {
    projectName?: string;
    deployment?: DeploymentSettingsData | null;
  } = {},
): Uint8Array {
  const doc = createMinimalTwinSceneV2Document(overrides);
  const dtcdBytes = encodeTwinSceneDocumentFb(doc, {
    ...options,
    wrapInBoardLayer: options.wrapInBoardLayer ?? true,
  });
  return encodeDtpjFb({
    name: options.projectName ?? "3D场景项目",
    boards: [
      {
        id: options.boardId ?? "board-1",
        name: options.boardName ?? "看板 1",
        canvasSnapshot: dtcdBytes,
      },
    ],
    deployment: options.deployment ?? null,
  });
}

/**
 * Compiles a minimal (or overridden) 3D TwinScene into a pure FlatBuffers `DTPC`
 * (`ProjectCatalogEnvelope` `ProjectUpsert`) binary ready for `PATCH /api/projects/:id`.
 */
export function createMinimalTwinSceneDtpcPatch(
  overrides: Partial<TwinSceneV2Document> = {},
  options: TwinSceneEncodeOptions & {
    projectName?: string;
    expectedRevision?: string | null;
    deployment?: DeploymentSettingsData | null;
  } = {},
): Uint8Array {
  const doc = createMinimalTwinSceneV2Document(overrides);
  return encodeTwinSceneProjectPatchDtpcFb(doc, options);
}

/**
 * RFC-8259 recursive-descent reader used exclusively to ingest synced upstream
 * disk template assets from `backend‌/kits/templates/*.json` and compile them
 * into native `DTKT` FlatBuffers binaries.
 */
function parseUpstreamKitTemplateFile(raw: string): KitScene3dInput {
  let pos = 0;
  const len = raw.length;

  const skipWs = (): void => {
    while (pos < len) {
      const ch = raw.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1;
      } else {
        break;
      }
    }
  };

  const parseString = (): string => {
    if (raw.charCodeAt(pos) !== 0x22) {
      throw new Error(`Expected '"' at offset ${pos}`);
    }
    pos += 1;
    let out = "";
    let chunkStart = pos;
    while (pos < len) {
      const ch = raw.charCodeAt(pos);
      if (ch === 0x22) {
        out += raw.slice(chunkStart, pos);
        pos += 1;
        return out;
      }
      if (ch === 0x5c) {
        out += raw.slice(chunkStart, pos);
        pos += 1;
        const esc = raw.charCodeAt(pos);
        pos += 1;
        switch (esc) {
          case 0x22: out += '"'; break;
          case 0x5c: out += "\\"; break;
          case 0x2f: out += "/"; break;
          case 0x62: out += "\b"; break;
          case 0x66: out += "\f"; break;
          case 0x6e: out += "\n"; break;
          case 0x72: out += "\r"; break;
          case 0x74: out += "\t"; break;
          case 0x75: {
            const hex = raw.slice(pos, pos + 4);
            const code = Number.parseInt(hex, 16);
            if (!Number.isFinite(code) || hex.length !== 4) {
              throw new Error(`Invalid unicode escape at offset ${pos}`);
            }
            out += String.fromCharCode(code);
            pos += 4;
            break;
          }
          default:
            throw new Error(`Invalid escape sequence at offset ${pos - 1}`);
        }
        chunkStart = pos;
      } else {
        pos += 1;
      }
    }
    throw new Error("Unterminated string in kit template asset");
  };

  const parseNumber = (): number => {
    const start = pos;
    if (raw.charCodeAt(pos) === 0x2d) pos += 1;
    while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    if (pos < len && raw.charCodeAt(pos) === 0x2e) {
      pos += 1;
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    }
    if (pos < len && (raw.charCodeAt(pos) === 0x65 || raw.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (raw.charCodeAt(pos) === 0x2b || raw.charCodeAt(pos) === 0x2d)) pos += 1;
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    }
    const num = Number(raw.slice(start, pos));
    if (Number.isNaN(num)) {
      throw new Error(`Invalid number at offset ${start}`);
    }
    return num;
  };

  const parseValue = (): unknown => {
    skipWs();
    if (pos >= len) {
      throw new Error("Unexpected end of kit template asset");
    }
    const ch = raw.charCodeAt(pos);
    if (ch === 0x7b) {
      pos += 1;
      const obj: Record<string, unknown> = {};
      skipWs();
      if (raw.charCodeAt(pos) === 0x7d) {
        pos += 1;
        return obj;
      }
      while (pos < len) {
        skipWs();
        const key = parseString();
        skipWs();
        if (raw.charCodeAt(pos) !== 0x3a) {
          throw new Error(`Expected ':' at offset ${pos}`);
        }
        pos += 1;
        obj[key] = parseValue();
        skipWs();
        const sep = raw.charCodeAt(pos);
        if (sep === 0x2c) {
          pos += 1;
        } else if (sep === 0x7d) {
          pos += 1;
          return obj;
        } else {
          throw new Error(`Expected ',' or '}' at offset ${pos}`);
        }
      }
      throw new Error("Unterminated object in kit template asset");
    }
    if (ch === 0x5b) {
      pos += 1;
      const arr: unknown[] = [];
      skipWs();
      if (raw.charCodeAt(pos) === 0x5d) {
        pos += 1;
        return arr;
      }
      while (pos < len) {
        arr.push(parseValue());
        skipWs();
        const sep = raw.charCodeAt(pos);
        if (sep === 0x2c) {
          pos += 1;
        } else if (sep === 0x5d) {
          pos += 1;
          return arr;
        } else {
          throw new Error(`Expected ',' or ']' at offset ${pos}`);
        }
      }
      throw new Error("Unterminated array in kit template asset");
    }
    if (ch === 0x22) return parseString();
    if (ch === 0x74 && raw.startsWith("true", pos)) {
      pos += 4;
      return true;
    }
    if (ch === 0x66 && raw.startsWith("false", pos)) {
      pos += 5;
      return false;
    }
    if (ch === 0x6e && raw.startsWith("null", pos)) {
      pos += 4;
      return null;
    }
    return parseNumber();
  };

  const parsed = parseValue();
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Kit template root must be an object");
  }
  return parsed as KitScene3dInput;
}

/**
 * Reads an upstream kit template file from disk and compiles it strictly into
 * a native `DTKT` (`KitSnapshot` with `KitKind.Scene3D` / `KitScene3d`) FlatBuffers binary.
 */
export function loadKitTemplateAsDtkt(kitTemplatePath: string): Uint8Array {
  if (!fs.existsSync(kitTemplatePath)) {
    throw new Error(`Kit template asset not found: ${kitTemplatePath}`);
  }
  const raw = fs.readFileSync(kitTemplatePath, "utf8");
  const templateObj = parseUpstreamKitTemplateFile(raw);
  return encodeKitScene3DFb(templateObj);
}

/**
 * Loads a disk kit template via `loadKitTemplateAsDtkt` and returns both the
 * pure `DTKT` binary and its decoded `KitScene3d` tree.
 */
export function loadKitTemplateDecodedDtkt(kitTemplatePath: string): {
  dtktBytes: Uint8Array;
  decoded: DecodedDtktSnapshot;
} {
  const dtktBytes = loadKitTemplateAsDtkt(kitTemplatePath);
  return {
    dtktBytes,
    decoded: decodeDtkt(dtktBytes),
  };
}
