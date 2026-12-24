import { offlineAssetUrl } from "@/lib/canvasImages"
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate"
import {
  compilePublishedProjectBytes,
  decodePublishedProject,
  type PublishedProjectPayload,
} from "@/lib/publishedProject"

const LIMIT = 256 * 1024 * 1024
const MAX_ASSETS = 2000
const MANIFEST = "manifest.json"
const PROJECT = "project.dtpj"
const FORMAT = "digitaltwin-project-assets"
const MAX_MANIFEST = 2 * 1024 * 1024
const extensions = new Map(Object.entries({
  glb: "model/gltf-binary", gltf: "model/gltf+json", obj: "model/obj", stl: "model/stl",
  obj3: "model/gltf-binary", ply: "model/ply", splat: "model/splat", hdr: "image/vnd.radiance",
  ktx2: "image/ktx2", dds: "image/vnd-ms.dds", geojson: "application/geo+json", json: "application/json",
  "3dl": "application/octet-stream", cube: "application/octet-stream",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  bmp: "image/bmp", avif: "image/avif", svg: "image/svg+xml", mp4: "video/mp4", webm: "video/webm",
  mov: "video/quicktime", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac",
  pdf: "application/pdf",
}))

type LocalAsset = { url: string; ext: string }
type Entry = LocalAsset & { file: string; bytes: number; checksum: number }
export type PackageProgress = (status: string) => void
export type PortableOptions = {
  replacements?: ReadonlyMap<string, File>
  onMissing?: (urls: string[]) => void
  onProgress?: PackageProgress
}
export type ProjectPackage = {
  name: string
  snapshot: Uint8Array
  entries: Entry[]
  files: Record<string, Uint8Array>
  mode: "published" | "editor"
  remoteCount: number
}

export function isProjectPackage(bytes: Uint8Array) {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4
}

function checkSize(size: number) {
  if (size > LIMIT) throw new Error("含素材工程包上限为 256 MB。请精简素材，或单独导出 .dtpj 文件。")
}

// Read direct project resource references only. A data source, embedded script, external
// link or arbitrary path must never cause a request to another application or origin.
function localResource(value: string): LocalAsset | undefined {
  if (value.length > 2048 || /[\\\s]/.test(value)) return
  if (!/^(?:(?:\.?\/)?kits\/|\/api\/project-assets\/)/.test(value)) return
  for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) < 32) return
  const url = value.replace(/^(?:\.\/)?kits\//, "/kits/")
  const path = url.split(/[?#]/)[0]!
  if (/(?:^|\/)\.{1,2}(?:\/|$)|%(?:2e|2f|5c|25)/i.test(path)) return
  if (path.startsWith("/kits/")) {
    const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()
    if (ext && extensions.has(ext)) return { url, ext }
  }
  const api = /^\/api\/project-assets\/[a-f0-9]{64}\/([\w.+-]+\/[\w.+-]+)$/i.exec(path)
  if (api) {
    const ext = [...extensions].find(([, mime]) => mime === api[1])?.[0]
    if (ext) return { url, ext }
  }
}

function walkStrings(input: unknown, visit: (value: string) => string, depth = 0) {
  if (!input || typeof input !== "object" || ArrayBuffer.isView(input)) return
  if (depth > 128) throw new Error("工程结构层级过多，无法打包。")
  const target = input as Record<string, unknown>
  for (const key of Object.keys(target)) {
    const value = target[key]
    if (typeof value === "string") {
      const next = visit(value)
      if (next !== value) target[key] = next
    } else walkStrings(value, visit, depth + 1)
  }
}

export function projectResources(project: PublishedProjectPayload) {
  const resources = new Map<string, LocalAsset>()
  const remote = new Set<string>()
  walkStrings(project, (value) => {
    const ref = localResource(value)
    if (ref) resources.set(ref.url, ref)
    else if (/^(?:https?|wss?|rtsp):\/\//i.test(value) || /^\/?(?:kits|api\/project-assets)\//.test(value)) {
      remote.add(value)
    }
    return value
  })
  if (resources.size > MAX_ASSETS) throw new Error("素材超过 2000 项，请拆分项目后再打包。")
  return { resources: [...resources.values()].sort((a, b) => a.url.localeCompare(b.url)), remoteCount: remote.size }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i
  for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

// unzipSync supplies the stored bytes but does not verify their CRC. Validate every
// resource before creating the first upload to avoid partially importing damaged files.
function checksum(bytes: Uint8Array) {
  let c = -1
  for (const b of bytes) c = crcTable[(c ^ b) & 255]! ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function decodeSnapshot(bytes: Uint8Array) {
  return decodePublishedProject(bytes.slice().buffer)
}

function filename(index: number, ext: string) {
  return "assets/" + String(index + 1).padStart(4, "0") + "." + ext
}

async function readAsset(ref: LocalAsset, remaining: number, file?: File) {
  if (file && !file.name.toLowerCase().endsWith("." + ref.ext)) throw new Error("文件格式不匹配")
  const response = file ? new Response(file) : await fetch(ref.url, {
    mode: "same-origin", redirect: "error", signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok || !response.body || response.headers.get("content-type")?.includes("text/html")) {
    throw new Error("素材不可用")
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > remaining) {
      await reader.cancel()
      throw new RangeError("素材超出打包上限")
    }
    chunks.push(value)
  }
  if (!length) throw new Error("空文件")
  const data = new Uint8Array(length)
  let pos = 0
  for (const part of chunks) {
    data.set(part, pos)
    pos += part.byteLength
  }
  return data
}

export async function createProjectPackage(
  snapshot: Uint8Array,
  mode: ProjectPackage["mode"],
  options: PortableOptions = {},
) {
  checkSize(snapshot.length)
  const project = decodeSnapshot(snapshot)
  const { resources, remoteCount } = projectResources(project)
  const entries: Entry[] = []
  const files: Record<string, Uint8Array> = { [PROJECT]: snapshot }
  const missing: string[] = []
  let total = snapshot.length
  for (const [index, ref] of resources.entries()) {
    options.onProgress?.("检查素材 " + (index + 1) + " / " + resources.length)
    let bytes
    try {
      bytes = await readAsset(ref, LIMIT - total, options.replacements?.get(ref.url))
    } catch (err) {
      if (err instanceof RangeError) throw new Error("素材总量超过 256 MB，无法完整打包。")
      missing.push(ref.url)
      continue
    }
    total += bytes.length
    // The server uses the same MIME for binary glTF and OBJ3.
    const ext = ref.ext === "glb" && strFromU8(bytes.subarray(0, 4)).toLowerCase() === "obj3" ? "obj3" : ref.ext
    const file = filename(index, ext)
    files[file] = bytes
    entries.push({ ...ref, ext, file, bytes: bytes.length, checksum: checksum(bytes) })
  }
  options.onMissing?.(missing)
  if (missing.length) throw new Error(missing.length + " 项素材读取失败。请重新选择文件或修复原路径后再导出。")
  files[MANIFEST] = strToU8(JSON.stringify({
    format: FORMAT, version: 1, mode, snapshotChecksum: checksum(snapshot),
    remoteCount, entries,
  }, null, 2))
  if (files[MANIFEST]!.length > MAX_MANIFEST) throw new Error("素材清单过大，请拆分项目。")
  files["README.txt"] = strToU8([
    "数字孪生工程包 · 版本 1", project.name,
    "请在支持工程包的同版本工作台中选择「导入」，直接选择整个 ZIP。单独打开 project.dtpj 仍需原素材路径。",
    "只需播放时，可在同版本 /publish/ 页面直接拖入整个 ZIP。本地素材在浏览器中读取。",
    "本地素材 " + entries.length + " 项。外部或未打包的链接 " + remoteCount + " 项。",
    "仍需工作台服务、渲染引擎和浏览器图形支持。请检查外部资源、实时视频、数据源、访问权限和凭据。",
    "需要离线数据时，请在导出项目文件时勾选动态数据转静态快照。",
    "具体路径、文件大小和 CRC32 校验值见 manifest.json。",
  ].join("\n"))
  const result = zipSync(files, { level: 0 })
  checkSize(result.length)
  options.onProgress?.("已打包 " + entries.length + " 项素材，保留 " + remoteCount + " 个其他链接")
  return result
}

export function readProjectPackage(bytes: Uint8Array): ProjectPackage {
  checkSize(bytes.length)
  const seen = new Set<string>()
  let total = 0
  const files = unzipSync(bytes, { filter(entry) {
    const { name, size, originalSize, compression } = entry
    total += originalSize
    if (compression !== 0 || originalSize !== size || total > bytes.length || seen.has(name) ||
      ![PROJECT, MANIFEST, "README.txt"].includes(name) && !/^assets\/\d{4}\.[a-z0-9]+$/.test(name) ||
      seen.size >= MAX_ASSETS + 3 || (name === MANIFEST && size > MAX_MANIFEST)) {
      throw new Error("工程包目录或大小不符合要求，请使用工作台导出的原始 ZIP。")
    }
    seen.add(name)
    return true
  } })
  const snapshot = files[PROJECT]
  if (!files[MANIFEST] || !snapshot) throw new Error("ZIP 中缺少工程文件或素材清单。")
  const manifest = JSON.parse(strFromU8(files[MANIFEST]))
  const { entries, mode } = manifest ?? {}
  if (manifest?.format !== FORMAT || manifest.version !== 1 || !Array.isArray(entries) ||
      entries.length > MAX_ASSETS || (mode !== "editor" && mode !== "published") ||
      manifest.snapshotChecksum !== checksum(snapshot)) throw new Error("工程包版本不支持或工程文件已损坏。")
  const project = decodeSnapshot(snapshot)
  const { resources, remoteCount } = projectResources(project)
  const expected = new Map(resources.map(({ url, ext }) => [url, ext]))
  if (expected.size !== entries.length || seen.size !== expected.size + (files["README.txt"] ? 3 : 2)) {
    throw new Error("工程引用与素材清单数量不一致。")
  }
  for (const [index, entry] of entries.entries()) {
    const ext = expected.get(entry?.url)
    if (!ext || (entry.ext !== ext && !(ext === "glb" && entry.ext === "obj3")) ||
        entry.file !== filename(index, entry.ext) || !files[entry.file]?.length ||
        files[entry.file]!.length !== entry.bytes || checksum(files[entry.file]!) !== entry.checksum) {
      throw new Error("第 " + (index + 1) + " 项素材缺失、损坏或与工程引用不符。")
    }
    expected.delete(entry.url)
  }
  return { name: project.name, snapshot, entries, mode, files, remoteCount }
}

export async function restoreProjectPackage(
  archive: ProjectPackage,
  upload: (blob: Blob, filename: string) => Promise<{ url: string }>,
  progress?: PackageProgress,
) {
  if (!archive.entries.length) return archive.snapshot
  const project = decodeSnapshot(archive.snapshot)
  const replacements = new Map<string, string>()
  for (const [index, entry] of archive.entries.entries()) {
    progress?.("导入素材 " + (index + 1) + " / " + archive.entries.length)
    const blob = new Blob([archive.files[entry.file]!.slice()], { type: extensions.get(entry.ext) })
    const result = await upload(blob, entry.file.split("/")[1]!)
    replacements.set(entry.url, result.url)
  }
  walkStrings(project, value => {
    const url = localResource(value)?.url
    return url ? replacements.get(url) ?? value : value
  })
  progress?.("写入工程")
  return compilePublishedProjectBytes({
    ...project, id: project.projectId ?? "", kind: "project", name: project.name,
    scene: project.boards?.[0]?.scene ?? null, folderId: null, tags: [], templateId: null,
    draftRevision: null, publishedHash: null, createdAt: "", updatedAt: "",
    publishedSlug: project.publishedSlug ?? null, settings: project.projectSettings, mode: archive.mode,
  })
}

/** Launch from an in-memory package without uploading the files to the workspace. */
export async function openOfflineProject(file: File) {
  const resources: ReturnType<typeof offlineAssetUrl>[] = []
  const dispose = () => {
    for (const entry of resources.splice(0)) entry.dispose()
  }
  try {
    if (/\.zip$/i.test(file.name)) checkSize(file.size)
    const buffer = await file.arrayBuffer()
    const bytes = new Uint8Array(buffer)
    if (!isProjectPackage(bytes)) return { project: decodePublishedProject(buffer), dispose }
    const archive = readProjectPackage(bytes)
    const snapshot = await restoreProjectPackage({ ...archive, mode: "published" }, async blob => {
      const asset = offlineAssetUrl(blob)
      resources.push(asset)
      return asset
    })
    return { project: decodeSnapshot(snapshot), dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
