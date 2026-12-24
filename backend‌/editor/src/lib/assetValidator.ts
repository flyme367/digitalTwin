export const MAX_ASSET_UPLOAD_BYTES = 30 * 1024 * 1024
export const MAX_MULTIPART_ASSET_UPLOAD_BYTES = 512 * 1024 * 1024
export const RECOMMENDED_MAX_TEXTURE_PX = 1024

export type AssetValidationOptions = {
  maxBytes?: number
  allowMultipart?: boolean
}

export const SUPPORTED_3D_ASSET_ACCEPT =
  ".glb,.gltf,.obj,.obj3,.stl,.ply,.splat,.hdr,.ktx2,.dds,.3dl,.cube,.geojson,.json,.shp,.mvt,.pbf,.gml,.xml,.b3dm,.pnts,.i3dm,.cmpt,.fbx,.rvt,.osgb,.glbx,.gltfx,.dta"

export type AssetValidationResult = {
  ok: boolean
  format: string
  mimeType: string
  normalizedBytes?: Uint8Array
  normalizedFileName?: string
  warnings: string[]
  error?: string
}

const textDecoder = new TextDecoder("utf-8", { fatal: false })
const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true })

const GEOJSON_TYPES = new Set([
  "FeatureCollection",
  "Feature",
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
  "GeometryCollection",
])

function decodeUtf8Strict(bytes: Uint8Array): string | null {
  try {
    return utf8FatalDecoder.decode(bytes)
  } catch {
    return null
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isValidGlbBytes(bytes: Uint8Array): boolean {
  if (
    bytes.length < 20 ||
    !startsWithAscii(bytes, "glTF") ||
    readUint32Le(bytes, 4) !== 2
  ) {
    return false
  }
  const declaredLen = readUint32Le(bytes, 8)
  if (declaredLen < 20 || declaredLen > bytes.length) {
    return false
  }
  let offset = 12
  let chunkIndex = 0
  while (offset < declaredLen) {
    if (offset + 8 > declaredLen) return false
    const chunkLen = readUint32Le(bytes, offset)
    const chunkType = readUint32Le(bytes, offset + 4)
    if (chunkIndex === 0 && chunkType !== 0x4e4f534a) {
      return false
    }
    const nextOffset = offset + 8 + chunkLen
    if (nextOffset > declaredLen) return false
    offset = nextOffset
    chunkIndex += 1
  }
  return chunkIndex > 0 && offset === declaredLen
}

function hasBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) return false
  }
  return true
}

function startsWithAscii(bytes: Uint8Array, text: string): boolean {
  if (bytes.length < text.length) return false
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[i] !== text.charCodeAt(i)) return false
  }
  return true
}

function readUint32Le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  )
}

export function normalizeObj3ToGlb(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 20 || !startsWithAscii(bytes, "obj3\x02\x00\x00\x00")) {
    return null
  }
  const copy = bytes.slice()
  copy[0] = 0x67 // g
  copy[1] = 0x6c // l
  copy[2] = 0x54 // T
  copy[3] = 0x46 // F
  return copy
}

export function checkImageDimensionsWarning(width: number, height: number): string | null {
  const maxDim = Math.max(width, height)
  if (maxDim > RECOMMENDED_MAX_TEXTURE_PX) {
    return `贴图分辨率 (${width}×${height}) 超过建议上限 ${RECOMMENDED_MAX_TEXTURE_PX}px，可能影响 WebGPU/WebGL2 显存与加载性能`
  }
  return null
}

function isExecutableOrScript(bytes: Uint8Array): boolean {
  return (
    hasBytes(bytes, [0x4d, 0x5a]) || // MZ
    hasBytes(bytes, [0x7f, 0x45, 0x4c, 0x46]) || // ELF
    hasBytes(bytes, [0xfe, 0xed, 0xfa, 0xce]) ||
    hasBytes(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
    hasBytes(bytes, [0xce, 0xfa, 0xed, 0xfe]) ||
    hasBytes(bytes, [0xcf, 0xfa, 0xed, 0xfe]) ||
    hasBytes(bytes, [0xca, 0xfe, 0xba, 0xbe]) ||
    startsWithAscii(bytes, "#!")
  )
}

export function validateAssetFileInput(
  file: { name: string; size: number },
  bytes: Uint8Array,
  options?: AssetValidationOptions,
): AssetValidationResult {
  const res = validateAssetFileInputInner(file, bytes, options)
  const byteSize = Math.max(file.size, bytes.byteLength)
  if (res.ok && options?.allowMultipart && byteSize > MAX_ASSET_UPLOAD_BYTES) {
    return {
      ...res,
      warnings: [...res.warnings, "文件超过 30 MB，将自动使用分片上传"],
    }
  }
  return res
}

function includesAsciiBytes(haystack: Uint8Array, needle: string): boolean {
  const nLen = needle.length
  if (nLen === 0 || haystack.length < nLen) return false
  const first = needle.charCodeAt(0)
  outer: for (let i = 0; i <= haystack.length - nLen; i += 1) {
    if (haystack[i] !== first) continue
    for (let j = 1; j < nLen; j += 1) {
      if (haystack[i + j] !== needle.charCodeAt(j)) continue outer
    }
    return true
  }
  return false
}

function isValidFbxBytes(bytes: Uint8Array): boolean {
  if (bytes.length >= 27 && startsWithAscii(bytes, "Kaydara FBX Binary  \0")) {
    return true
  }
  const head = bytes.subarray(0, Math.min(bytes.length, 64 * 1024))
  return (
    (includesAsciiBytes(head, "; FBX") || includesAsciiBytes(head, "FBXHeaderExtension:")) &&
    includesAsciiBytes(bytes, "Vertices:") &&
    includesAsciiBytes(bytes, "PolygonVertexIndex:")
  )
}

function validateAssetFileInputInner(
  file: { name: string; size: number },
  bytes: Uint8Array,
  options?: AssetValidationOptions,
): AssetValidationResult {
  const byteSize = Math.max(file.size, bytes.byteLength)
  if (byteSize === 0 || bytes.byteLength === 0) {
    return {
      ok: false,
      format: "unknown",
      mimeType: "application/octet-stream",
      warnings: [],
      error: "上传文件为空，请选择有效的 3D 模型或资源文件。",
    }
  }

  const effectiveLimit = options?.allowMultipart
    ? (options.maxBytes ?? MAX_MULTIPART_ASSET_UPLOAD_BYTES)
    : (options?.maxBytes ?? MAX_ASSET_UPLOAD_BYTES)

  if (byteSize > effectiveLimit) {
    const limitMb = Math.round(effectiveLimit / (1024 * 1024))
    return {
      ok: false,
      format: "oversized",
      mimeType: "application/octet-stream",
      warnings: [],
      error:
        effectiveLimit <= MAX_ASSET_UPLOAD_BYTES
          ? "文件体积超过 30 MB 限制；大型模型请放置于 /kits/assets/ 静态资源目录通过流式加载。"
          : `文件体积超过 ${limitMb} MB 分片上传上限；大型模型请放置于 /kits/assets/ 静态资源目录通过流式加载。`,
    }
  }

  if (isExecutableOrScript(bytes)) {
    return {
      ok: false,
      format: "executable",
      mimeType: "application/octet-stream",
      warnings: [],
      error: "安全策略拒绝可执行程序或脚本文件上传。",
    }
  }

  if (startsWithAscii(bytes, "Kaydara FBX Binary  \0")) {
    if (!isValidFbxBytes(bytes)) {
      return {
        ok: false,
        format: "fbx",
        mimeType: "model/fbx",
        warnings: [],
        error: "损坏的二进制 FBX 文件：缺少完整文件头；请重新导出标准 FBX 7.x 或转换为 .glb 后上传。",
      }
    }
    return {
      ok: true,
      format: "fbx",
      mimeType: "model/fbx",
      warnings: ["FBX 已启用纯 Rust 网格直读；复杂动画/骨骼/专有材质建议导出 .glb 以获最佳保真度。"],
    }
  }

  if (startsWithAscii(bytes, "OSGB")) {
    return {
      ok: false,
      format: "osgb",
      mimeType: "application/octet-stream",
      warnings: [],
      error: "原始 .osgb 倾斜摄影格式暂不支持直接上传，请先使用 GISBox 转换为 3D Tiles (tileset.json) 后再上传。",
    }
  }

  const dotIdx = file.name.lastIndexOf(".")
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx + 1).toLowerCase() : ""

  switch (ext) {
    case "osgb":
      return {
        ok: false,
        format: "osgb",
        mimeType: "application/octet-stream",
        warnings: [],
        error: "原始 .osgb 倾斜摄影格式暂不支持直接上传，请先使用 GISBox 转换为 3D Tiles (tileset.json) 后再上传。",
      }
    case "fbx":
      if (!isValidFbxBytes(bytes)) {
        return {
          ok: false,
          format: "fbx",
          mimeType: "model/fbx",
          warnings: [],
          error: "无效的 .fbx 文件：仅支持标准 Kaydara FBX 7.x 二进制或含 Vertices/PolygonVertexIndex 的 ASCII FBX。",
        }
      }
      return {
        ok: true,
        format: "fbx",
        mimeType: "model/fbx",
        warnings: ["FBX 已启用纯 Rust 网格直读；复杂动画/骨骼/专有材质建议导出 .glb 以获最佳保真度。"],
      }
    case "rvt":
    case "dta":
      return {
        ok: false,
        format: ext,
        mimeType: "application/octet-stream",
        warnings: [],
        error: "Revit (.rvt) / 造形家 (.dta) 专有格式暂不支持直接上传，请先导出为 .glb 或 .gltf 后再上传。",
      }
    case "glbx":
    case "gltfx":
      return {
        ok: false,
        format: ext,
        mimeType: "application/octet-stream",
        warnings: [],
        error: "加密模型格式 (.glbx/.gltfx) 不受支持，请导出标准未加密 .glb 或 .gltf 后再上传。",
      }
    case "glb": {
      if (!isValidGlbBytes(bytes)) {
        return {
          ok: false,
          format: "glb",
          mimeType: "model/gltf-binary",
          warnings: [],
          error: "无效的 .glb 文件：魔数必须为 glTF v2 且长度与分块结构合法。",
        }
      }
      return { ok: true, format: "glb", mimeType: "model/gltf-binary", warnings: [] }
    }
    case "obj3": {
      const normalized = normalizeObj3ToGlb(bytes)
      if (!normalized || !isValidGlbBytes(normalized)) {
        return {
          ok: false,
          format: "obj3",
          mimeType: "model/gltf-binary",
          warnings: [],
          error: "无效的 .obj3 文件：缺少 obj3 v2 文件头或分块结构损坏。",
        }
      }
      const normalizedFileName = /\.obj3$/i.test(file.name)
        ? file.name.replace(/\.obj3$/i, ".glb")
        : `${file.name}.glb`
      return {
        ok: true,
        format: "obj3",
        mimeType: "model/gltf-binary",
        normalizedBytes: normalized,
        normalizedFileName,
        warnings: [],
      }
    }
    case "gltf": {
      const rawText = decodeUtf8Strict(bytes)
      let validGltf = false
      if (rawText !== null) {
        try {
          const parsed: unknown = JSON.parse(rawText.replace(/^\uFEFF/, "").trim())
          if (isPlainRecord(parsed) && isPlainRecord(parsed.asset)) {
            validGltf = typeof parsed.asset.version === "string" && parsed.asset.version.trim().length > 0
          }
        } catch {
          validGltf = false
        }
      }
      if (!validGltf) {
        return {
          ok: false,
          format: "gltf",
          mimeType: "model/gltf+json",
          warnings: [],
          error: "无效的 .gltf 文件：必须包含合法 JSON 与 asset.version。",
        }
      }
      return { ok: true, format: "gltf", mimeType: "model/gltf+json", warnings: [] }
    }
    case "obj": {
      if (bytes.includes(0)) {
        return {
          ok: false,
          format: "obj",
          mimeType: "model/obj",
          warnings: [],
          error: "无效的 .obj 文件：包含非法二进制字节。",
        }
      }
      const text = textDecoder.decode(bytes)
      const validObj = text.split(/\r?\n/).some((line) => {
        const t = line.trimStart()
        return (
          t.startsWith("v ") ||
          t.startsWith("vn ") ||
          t.startsWith("vt ") ||
          t.startsWith("f ") ||
          t.startsWith("o ") ||
          t.startsWith("g ") ||
          t.startsWith("mtllib ") ||
          t.startsWith("usemtl ")
        )
      })
      if (!validObj) {
        return {
          ok: false,
          format: "obj",
          mimeType: "model/obj",
          warnings: [],
          error: "无效的 .obj 文件：未检测到有效的 Wavefront OBJ 几何指令。",
        }
      }
      return { ok: true, format: "obj", mimeType: "model/obj", warnings: [] }
    }
    case "stl": {
      let valid = false
      if (startsWithAscii(bytes, "solid") || startsWithAscii(bytes, "SOLID")) {
        const lower = textDecoder.decode(bytes).toLowerCase()
        valid = lower.includes("facet") && lower.includes("endsolid")
      }
      if (!valid && bytes.length >= 84) {
        const tris = readUint32Le(bytes, 80)
        valid = 84 + tris * 50 === bytes.length
      }
      if (!valid) {
        return {
          ok: false,
          format: "stl",
          mimeType: "model/stl",
          warnings: [],
          error: "无效的 .stl 文件：二进制三角面长度或 ASCII solid 头校验失败。",
        }
      }
      return { ok: true, format: "stl", mimeType: "model/stl", warnings: [] }
    }
    case "ply": {
      const head = textDecoder.decode(bytes.subarray(0, Math.min(bytes.length, 4096)))
      if (
        !(startsWithAscii(bytes, "ply\n") || startsWithAscii(bytes, "ply\r\n")) ||
        !head.includes("format ") ||
        !head.includes("end_header")
      ) {
        return {
          ok: false,
          format: "ply",
          mimeType: "application/octet-stream",
          warnings: [],
          error: "无效的 .ply 文件：缺少 ply / format / end_header 头。",
        }
      }
      return { ok: true, format: "ply", mimeType: "application/octet-stream", warnings: [] }
    }
    case "splat": {
      if (bytes.length < 32 || bytes.length % 32 !== 0) {
        return {
          ok: false,
          format: "splat",
          mimeType: "application/octet-stream",
          warnings: [],
          error: "无效的 .splat 文件：字节长度须为 32 的整数倍。",
        }
      }
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      for (let offset = 0; offset < bytes.length; offset += 32) {
        for (let i = 0; i < 6; i += 1) {
          if (!Number.isFinite(dv.getFloat32(offset + i * 4, true))) {
            return {
              ok: false,
              format: "splat",
              mimeType: "application/octet-stream",
              warnings: [],
              error: "无效的 .splat 文件：存在非有限坐标或缩放值。",
            }
          }
        }
      }
      return { ok: true, format: "splat", mimeType: "application/octet-stream", warnings: [] }
    }
    case "hdr":
      if (!startsWithAscii(bytes, "#?RADIANCE") && !startsWithAscii(bytes, "#?RGBE")) {
        return {
          ok: false,
          format: "hdr",
          mimeType: "image/vnd.radiance",
          warnings: [],
          error: "无效的 .hdr 环境贴图：缺少 #?RADIANCE 或 #?RGBE 文件头。",
        }
      }
      return { ok: true, format: "hdr", mimeType: "image/vnd.radiance", warnings: [] }
    case "ktx2":
      if (
        bytes.length < 80 ||
        !hasBytes(bytes, [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a])
      ) {
        return {
          ok: false,
          format: "ktx2",
          mimeType: "image/ktx2",
          warnings: [],
          error: "无效的 .ktx2 纹理：缺少 80 字节 KTX 20 文件头。",
        }
      }
      return { ok: true, format: "ktx2", mimeType: "image/ktx2", warnings: [] }
    case "dds": {
      if (bytes.length < 128 || !startsWithAscii(bytes, "DDS ") || readUint32Le(bytes, 4) !== 124) {
        return {
          ok: false,
          format: "dds",
          mimeType: "application/octet-stream",
          warnings: [],
          error: "无效的 .dds 纹理：缺少 DDS 头或 dwSize != 124。",
        }
      }
      return { ok: true, format: "dds", mimeType: "application/octet-stream", warnings: [] }
    }
    case "geojson":
    case "json": {
      const rawText = decodeUtf8Strict(bytes)
      let valid = false
      if (rawText !== null) {
        try {
          const parsed: unknown = JSON.parse(rawText.replace(/^\uFEFF/, "").trim())
          if (isPlainRecord(parsed)) {
            valid =
              ext === "geojson"
                ? typeof parsed.type === "string" && GEOJSON_TYPES.has(parsed.type)
                : true
          }
        } catch {
          valid = false
        }
      }
      if (!valid) {
        return {
          ok: false,
          format: ext,
          mimeType: ext === "geojson" ? "application/geo+json" : "application/json",
          warnings: [],
          error:
            ext === "geojson"
              ? "无效的 .geojson 文件：必须为包含合法 GeoJSON type 的 UTF-8 JSON 对象。"
              : "无效的 .json 文件：必须为合法 UTF-8 JSON 对象。",
        }
      }
      return {
        ok: true,
        format: ext,
        mimeType: ext === "geojson" ? "application/geo+json" : "application/json",
        warnings: [],
      }
    }
    case "shp": {
      const validShp =
        bytes.length >= 100 &&
        ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) === 9994 &&
        readUint32Le(bytes, 28) === 1000
      if (!validShp) {
        return {
          ok: false,
          format: "shp",
          mimeType: "application/x-esri-shape",
          warnings: [],
          error: "无效的 .shp Shapefile 文件：缺少 ESRI 9994 文件头或版本 1000。",
        }
      }
      return { ok: true, format: "shp", mimeType: "application/x-esri-shape", warnings: [] }
    }
    case "mvt":
    case "pbf": {
      const isGzip = bytes.length >= 10 && bytes[0] === 0x1f && bytes[1] === 0x8b && bytes[2] === 0x08
      const head = textDecoder.decode(bytes.subarray(0, Math.min(bytes.length, 64))).trimStart().toLowerCase()
      const looksHtml = head.startsWith("<html") || head.startsWith("<!doctype") || head.startsWith("<script")
      if (bytes.length === 0 || (!isGzip && looksHtml)) {
        return {
          ok: false,
          format: ext,
          mimeType: "application/vnd.mapbox-vector-tile",
          warnings: [],
          error: `无效的 .${ext} 矢量瓦片文件。`,
        }
      }
      return { ok: true, format: ext, mimeType: "application/vnd.mapbox-vector-tile", warnings: [] }
    }
    case "gml":
    case "xml": {
      const mimeType = ext === "gml" ? "application/gml+xml" : "application/xml"
      const rawText = bytes.includes(0) ? null : decodeUtf8Strict(bytes)
      const trimmed = rawText?.replace(/^\uFEFF/, "").trim() ?? ""
      const lower = trimmed.toLowerCase()
      const validXml =
        trimmed.startsWith("<") &&
        trimmed.endsWith(">") &&
        (trimmed.includes("</") || trimmed.includes("/>")) &&
        !lower.includes("<!entity") &&
        !lower.includes("<!doctype") &&
        !lower.includes("<script") &&
        !lower.includes("javascript:")
      if (!validXml) {
        return {
          ok: false,
          format: ext,
          mimeType,
          warnings: [],
          error: `无效的 .${ext} 矢量 XML/GML 文件。`,
        }
      }
      return { ok: true, format: ext, mimeType, warnings: [] }
    }
    case "b3dm":
    case "pnts":
    case "i3dm":
    case "cmpt": {
      const minHeader = ext === "i3dm" ? 32 : ext === "cmpt" ? 16 : 28
      const mimeType = `application/x-3dtiles-${ext}`
      const validTile =
        bytes.length >= minHeader &&
        startsWithAscii(bytes, ext) &&
        readUint32Le(bytes, 4) === 1 &&
        readUint32Le(bytes, 8) >= minHeader &&
        readUint32Le(bytes, 8) <= bytes.length
      if (!validTile) {
        return {
          ok: false,
          format: ext,
          mimeType,
          warnings: [],
          error: `无效的 .${ext} 3D Tiles 瓦片：缺少 ${ext} v1 文件头或长度不合法。`,
        }
      }
      return { ok: true, format: ext, mimeType, warnings: [] }
    }
    case "3dl":
    case "cube": {
      const rawText = bytes.includes(0) ? null : decodeUtf8Strict(bytes)
      const validLut =
        rawText !== null &&
        rawText.split(/\r?\n/).some((line) => {
          const t = line.trim()
          if (!t) return false
          if (t.startsWith("LUT_3D_SIZE") || t.startsWith("LUT_1D_SIZE") || t.startsWith("3DMESH")) {
            return true
          }
          const parts = t.split(/\s+/)
          return parts.length === 3 && parts.every((p) => p !== "" && Number.isFinite(Number(p)))
        })
      if (!validLut) {
        return {
          ok: false,
          format: ext,
          mimeType: "text/plain",
          warnings: [],
          error: `无效的 .${ext} 色彩查找表文件。`,
        }
      }
      return { ok: true, format: ext, mimeType: "text/plain", warnings: [] }
    }
    case "png":
      return hasBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        ? { ok: true, format: "png", mimeType: "image/png", warnings: [] }
        : { ok: false, format: "png", mimeType: "image/png", warnings: [], error: "无效的 PNG 图片文件头。" }
    case "jpg":
    case "jpeg":
      return hasBytes(bytes, [0xff, 0xd8, 0xff])
        ? { ok: true, format: "jpeg", mimeType: "image/jpeg", warnings: [] }
        : { ok: false, format: "jpeg", mimeType: "image/jpeg", warnings: [], error: "无效的 JPEG 图片文件头。" }
    case "webp":
      return bytes.length >= 12 && startsWithAscii(bytes, "RIFF") && startsWithAscii(bytes.subarray(8), "WEBP")
        ? { ok: true, format: "webp", mimeType: "image/webp", warnings: [] }
        : { ok: false, format: "webp", mimeType: "image/webp", warnings: [], error: "无效的 WebP 图片文件头。" }
    default:
      return {
        ok: false,
        format: ext || "unknown",
        mimeType: "application/octet-stream",
        warnings: [],
        error: "不支持的文件格式，请上传 .glb/.gltf/.obj/.obj3/.stl/.ply/.splat/.hdr/.ktx2/.dds/.geojson/.json/.3dl/.cube 或图片资源。",
      }
  }
}
