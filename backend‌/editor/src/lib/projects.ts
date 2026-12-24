import { normalizeSceneCharts } from "@/lib/chartDocuments"
import type { ChartState } from "@/charts/wire"
import type { ControlState } from "@/controls/catalog"
import type { BoardSettings, InteractionRule, WidgetConfig } from "@/lib/editorTypes"
import {
  DTPC_CONTENT_TYPE,
  decodeAssetUpload,
  decodeDtpcErrorMessage,
  decodeMultipartUploadInitResp,
  decodeMultipartUploadPartResp,
  decodeMultipartUploadStatusResp,
  decodeProjectDetailAsync,
  decodeProjectHistoryList,
  decodeProjectListAsync,
  decodeTemplateCatalogAsync,
  encodeMultipartUploadCompleteReq,
  encodeMultipartUploadInitReq,
  encodeProjectUpsert,
  type AssetUploadWireResult,
  type ProjectHistoryVersionItem,
} from "@/lib/projectCatalogWire"

export const MULTIPART_UPLOAD_THRESHOLD_BYTES = 24 * 1024 * 1024
export const RESUMABLE_UPLOADS_STORAGE_KEY = "dt:multipart-uploads:v1"
const DEFAULT_MULTIPART_CHUNK_BYTES = 8 * 1024 * 1024
const RESUMABLE_ENTRY_MAX_AGE_MS = 3600 * 1000

export type ResumableUploadEntry = {
  fingerprint: string
  uploadId: string
  filename: string
  totalBytes: number
  chunkBytes: number
  partCount: number
  updatedAt: number
}

export type AssetUploadProgress = {
  loadedBytes: number
  totalBytes: number
  percent: number
  partNumber?: number
  partCount?: number
  multipart: boolean
  resumed?: boolean
  skippedParts?: number
}

export type AssetUploadOptions = {
  onProgress?: (progress: AssetUploadProgress) => void
  signal?: AbortSignal
  forceMultipart?: boolean
  chunkBytes?: number
  fingerprint?: string
}

class HttpRequestError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function isNonResumableError(err: unknown): boolean {
  return (
    err instanceof HttpRequestError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 408 &&
    err.status !== 429
  )
}

function safeUploadStorage(): Storage | null {
  if (typeof window === "undefined") return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function readResumableMap(): Record<string, ResumableUploadEntry> {
  const storage = safeUploadStorage()
  if (!storage) return {}
  try {
    const raw = storage.getItem(RESUMABLE_UPLOADS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const now = Date.now()
    const out: Record<string, ResumableUploadEntry> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue
      const entry = v as Partial<ResumableUploadEntry>
      if (
        typeof entry.uploadId === "string" &&
        typeof entry.fingerprint === "string" &&
        typeof entry.totalBytes === "number" &&
        typeof entry.updatedAt === "number" &&
        now - entry.updatedAt <= RESUMABLE_ENTRY_MAX_AGE_MS
      ) {
        out[k] = entry as ResumableUploadEntry
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeResumableMap(map: Record<string, ResumableUploadEntry>): void {
  const storage = safeUploadStorage()
  if (!storage) return
  try {
    if (Object.keys(map).length === 0) {
      storage.removeItem(RESUMABLE_UPLOADS_STORAGE_KEY)
    } else {
      storage.setItem(RESUMABLE_UPLOADS_STORAGE_KEY, JSON.stringify(map))
    }
  } catch {
    // Ignore storage quota failures; uploads still proceed without resume persistence.
  }
}

export function buildUploadFingerprint(
  blob: Blob,
  filename?: string,
  explicitFingerprint?: string,
): string {
  if (explicitFingerprint?.trim()) return explicitFingerprint.trim()
  const safeName = (filename || (blob as Partial<File>).name || "blob").trim()
  const lastModified = typeof (blob as Partial<File>).lastModified === "number"
    ? (blob as Partial<File>).lastModified
    : 0
  return `${safeName}::${blob.size}::${lastModified}::${blob.type || ""}`
}

export function loadResumableUploadEntry(fingerprint: string): ResumableUploadEntry | null {
  const map = readResumableMap()
  return map[fingerprint] ?? null
}

export function saveResumableUploadEntry(entry: ResumableUploadEntry): void {
  const map = readResumableMap()
  map[entry.fingerprint] = { ...entry, updatedAt: Date.now() }
  writeResumableMap(map)
}

export function clearResumableUploadEntry(fingerprint: string): void {
  const map = readResumableMap()
  if (!(fingerprint in map)) return
  delete map[fingerprint]
  writeResumableMap(map)
}

export function listResumableUploads(): ResumableUploadEntry[] {
  return Object.values(readResumableMap()).sort((a, b) => b.updatedAt - a.updatedAt)
}

export function clearAllResumableUploads(): void {
  const storage = safeUploadStorage()
  if (!storage) return
  storage.removeItem(RESUMABLE_UPLOADS_STORAGE_KEY)
}

async function computeBlobSha256Hex(blob: Blob): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle || typeof blob.arrayBuffer !== "function") return undefined
  try {
    const buf = await blob.arrayBuffer()
    const digest = await subtle.digest("SHA-256", buf)
    const bytes = new Uint8Array(digest)
    let hex = ""
    for (let i = 0; i < bytes.length; i += 1) {
      hex += bytes[i]!.toString(16).padStart(2, "0")
    }
    return hex
  } catch {
    return undefined
  }
}
import type { TwinNodeKind, TwinSceneDocumentFields } from "@/lib/twinSceneTypes"

export type Vector = [number, number, number]

export type CuboidGroupEntry = {
  id: string
  name: string
}

export type Cuboid = {
  id?: string
  name?: string
  groupId?: string | null
  groupName?: string
  groupStack?: CuboidGroupEntry[]
  center: Vector
  size: Vector
  color: Vector
  hidden?: boolean
  locked?: boolean
  category?: import("@/lib/editorTypes").ComponentCategoryId
  presetId?: string
  rotation?: number
  rotateX?: number
  rotateY?: number
  coverDataUrl?: string
  opacity?: number
  borderRadius?: number
  borderWidth?: number
  borderColor?: string | null
  borderStyle?: "solid" | "dashed" | "dotted" | "none"
  panelBackground?: string | null
  panelBackgroundImage?: string
  panelBackgroundFillMode?: import("@/lib/editorTypes").BoardBackgroundFillMode
  panelBackgroundBlur?: number
  panelBackgroundNinePatch?: boolean
  panelBackgroundNinePatchInsets?: [number, number, number, number]
  fontSize?: number
  parentId?: string
  widgetConfig?: WidgetConfig
  interactions?: InteractionRule[]
  chart?: ChartState
  control?: ControlState
  media?: import("@/media/catalog").MediaState
  twinScene?: Scene | null
  kit?: import("@/kits/types").KitLayerMeta
  nodeKind?: TwinNodeKind
  materialId?: string
  nodeExt?: Record<string, unknown>
}

export type Scene = TwinSceneDocumentFields & {
  view?: "board" | "scene"
  camera?: { position: Vector; target: Vector } | null
  background?: string | null
  settings?: BoardSettings
  foreboard?: Scene | null
  backboard?: Scene | null
  cuboids?: Cuboid[]
}

export type ProjectBoard = {
  id: string
  name: string
  scene: Scene
}

export type Project = {
  id: string
  name: string
  kind: "project" | "folder"
  folderId: string | null
  tags: string[]
  templateId: string | null
  scene: Scene | null
  boards?: ProjectBoard[]
  draftRevision: string | null
  publishedHash: string | null
  createdAt: string
  updatedAt: string
  deletedAt?: string | null
  pinnedAt?: string | null
  coverUrl?: string | null
  publishedSlug: string | null
}

export type ProjectTemplateCategory =
  | "visualization"
  | "twin"
  | "physics"
  | "gis_map"
  | "bi_report"

export type ProjectTemplate = {
  id: string
  category: ProjectTemplateCategory
  name: string
  description: string
  suggestedName: string
  scene: Scene
  dtpjByteLength?: number
}

type ProjectEdit = Partial<Pick<Project, "name" | "folderId" | "tags">> & {
  pinned?: boolean
  coverUrl?: string | null
}
type ProjectCreate = Pick<Project, "name" | "folderId"> & (
  | { kind: "folder" }
  | { kind: "project"; templateId: string }
)

async function requestBinary(
  path: string,
  method = "GET",
  body?: Uint8Array | Blob,
  signal?: AbortSignal,
  extraHeaders?: HeadersInit,
): Promise<ArrayBuffer> {
  const headers = new Headers(extraHeaders)
  if (body instanceof Blob) {
    headers.set("Content-Type", body.type || "application/octet-stream")
  } else if (body !== undefined) {
    headers.set("Content-Type", DTPC_CONTENT_TYPE)
  }
  const fetchBody: BodyInit | undefined =
    body instanceof Blob
      ? body
      : body !== undefined
        ? body.buffer instanceof ArrayBuffer
          ? (body as Uint8Array<ArrayBuffer>)
          : body.slice()
        : undefined
  const response = await fetch(path, {
    method,
    signal,
    headers,
    body: fetchBody,
  })

  if (!response.ok) {
    if (response.status === 413) {
      throw new HttpRequestError(413, "提交的数据超过服务器限制。")
    }
    const respType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim()
    if (respType === DTPC_CONTENT_TYPE) {
      const msg = decodeDtpcErrorMessage(await response.arrayBuffer())
      throw new HttpRequestError(response.status, msg ?? `请求失败（${response.status}）`)
    }
    const text = await response.text().catch(() => "")
    throw new HttpRequestError(response.status, text.trim() || `请求失败（${response.status}）`)
  }

  return response.status === 204 ? new ArrayBuffer(0) : response.arrayBuffer()
}

function projectEndpoint(id: string) {
  return `/api/projects/${encodeURIComponent(id)}`
}

function normalizeProject(project: Project): Project {
  return {
    ...project,
    scene: project.scene ? normalizeSceneCharts(project.scene) : null,
    boards: project.boards?.map((board) => ({ ...board, scene: normalizeSceneCharts(board.scene) })),
  }
}

export const projectsApi = {
  templates: (signal?: AbortSignal) =>
    requestBinary("/api/project-templates", "GET", undefined, signal)
      .then((buf) => decodeTemplateCatalogAsync(buf))
      .then((templates) =>
        templates.map((template) => ({
          ...template,
          scene: normalizeSceneCharts(template.scene),
        })),
      ),
  list: (signal?: AbortSignal) =>
    requestBinary("/api/projects", "GET", undefined, signal)
      .then((buf) => decodeProjectListAsync(buf))
      .then((items) => items.map(normalizeProject)),
  get: (id: string, signal?: AbortSignal) =>
    requestBinary(projectEndpoint(id), "GET", undefined, signal)
      .then((buf) => decodeProjectDetailAsync(buf))
      .then(normalizeProject),
  create: (input: ProjectCreate) =>
    requestBinary(
      "/api/projects",
      "POST",
      encodeProjectUpsert({
        name: input.name,
        kind: input.kind,
        folderId: input.folderId,
        ...(input.kind === "project" ? { templateId: input.templateId } : {}),
      }),
    )
      .then((buf) => decodeProjectDetailAsync(buf))
      .then(normalizeProject),
  update: async (
    id: string,
    input: ProjectEdit & {
      scene?: Scene | null
      boards?: ProjectBoard[]
      expectedRevision?: string | null
      historySnapshotUrl?: string | null
    },
  ) => {
    let dtpjSnapshot: Uint8Array | undefined
    if (input.boards?.length || input.scene) {
      const { compilePublishedProjectBytes } = await import("@/lib/publishedProject")
      dtpjSnapshot = compilePublishedProjectBytes({
        id,
        name: input.name ?? "未命名项目",
        kind: "project",
        folderId: input.folderId ?? null,
        tags: input.tags ?? [],
        templateId: null,
        scene: input.scene ?? null,
        boards: input.boards,
        draftRevision: input.expectedRevision ?? null,
        publishedHash: null,
        createdAt: "",
        updatedAt: "",
        publishedSlug: null,
        mode: "editor",
      })
    }
    const buf = await requestBinary(
      projectEndpoint(id),
      "PATCH",
      encodeProjectUpsert({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        ...(input.coverUrl !== undefined ? { coverUrl: input.coverUrl } : {}),
        ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
        ...(dtpjSnapshot ? { dtpjSnapshot } : {}),
        ...(input.scene === null ? { clearScene: true } : {}),
        ...(input.historySnapshotUrl !== undefined
          ? { historySnapshotUrl: input.historySnapshotUrl }
          : {}),
      }),
    )
    return normalizeProject(await decodeProjectDetailAsync(buf))
  },
  uploadAsset: async (
    blob: Blob,
    filename?: string,
    options?: AssetUploadOptions,
  ): Promise<AssetUploadWireResult> => {
    const totalBytes = blob.size
    if (totalBytes <= MULTIPART_UPLOAD_THRESHOLD_BYTES && !options?.forceMultipart) {
      const buf = await requestBinary(
        "/api/project-assets",
        "POST",
        blob,
        options?.signal,
        filename ? { "X-Asset-Filename": filename } : undefined,
      )
      const uploaded = decodeAssetUpload(buf)
      options?.onProgress?.({
        loadedBytes: totalBytes,
        totalBytes,
        percent: 100,
        multipart: false,
      })
      return uploaded
    }

    const fingerprint = buildUploadFingerprint(blob, filename, options?.fingerprint)
    const desiredChunkBytes = options?.chunkBytes ?? DEFAULT_MULTIPART_CHUNK_BYTES
    let uploadId = ""
    let chunkSize = desiredChunkBytes
    let uploadedPartNumbers = new Set<number>()
    let resumed = false

    const existing = loadResumableUploadEntry(fingerprint)
    if (existing) {
      try {
        const statusBuf = await requestBinary(
          `/api/project-assets/uploads/${encodeURIComponent(existing.uploadId)}`,
          "GET",
          undefined,
          options?.signal,
        )
        const status = decodeMultipartUploadStatusResp(statusBuf)
        if (status.totalBytes === totalBytes && status.uploadId) {
          uploadId = status.uploadId
          chunkSize = Math.max(256 * 1024, status.chunkBytes || existing.chunkBytes || desiredChunkBytes)
          uploadedPartNumbers = new Set(status.uploadedPartNumbers)
          resumed = uploadedPartNumbers.size > 0
        } else {
          clearResumableUploadEntry(fingerprint)
        }
      } catch {
        clearResumableUploadEntry(fingerprint)
      }
    }

    if (!uploadId) {
      const initBuf = await requestBinary(
        "/api/project-assets/uploads",
        "POST",
        encodeMultipartUploadInitReq({
          filename,
          mimeType: blob.type || undefined,
          totalBytes,
          chunkBytes: desiredChunkBytes,
        }),
        options?.signal,
      )
      const init = decodeMultipartUploadInitResp(initBuf)
      uploadId = init.uploadId
      chunkSize = Math.max(256 * 1024, init.chunkBytes || desiredChunkBytes)
      uploadedPartNumbers = new Set<number>()
    }

    const partCount = Math.max(1, Math.ceil(totalBytes / chunkSize))
    saveResumableUploadEntry({
      fingerprint,
      uploadId,
      filename: filename || (blob as Partial<File>).name || "asset",
      totalBytes,
      chunkBytes: chunkSize,
      partCount,
      updatedAt: Date.now(),
    })

    let loadedBytes = 0
    for (let p = 1; p <= partCount; p += 1) {
      if (uploadedPartNumbers.has(p)) {
        const start = (p - 1) * chunkSize
        const end = Math.min(totalBytes, start + chunkSize)
        loadedBytes += Math.max(0, end - start)
      }
    }
    const skippedParts = uploadedPartNumbers.size
    if (resumed) {
      options?.onProgress?.({
        loadedBytes,
        totalBytes,
        percent: Math.min(99, Math.round((loadedBytes / Math.max(1, totalBytes)) * 100)),
        partNumber: skippedParts,
        partCount,
        multipart: true,
        resumed: true,
        skippedParts,
      })
    }

    try {
      for (let partNumber = 1; partNumber <= partCount; partNumber += 1) {
        if (uploadedPartNumbers.has(partNumber)) {
          continue
        }
        const start = (partNumber - 1) * chunkSize
        const end = Math.min(totalBytes, start + chunkSize)
        const chunk = blob.slice(start, end, blob.type || "application/octet-stream")
        const partBuf = await requestBinary(
          `/api/project-assets/uploads/${encodeURIComponent(uploadId)}/parts/${partNumber}`,
          "PUT",
          chunk,
          options?.signal,
        )
        decodeMultipartUploadPartResp(partBuf)
        uploadedPartNumbers.add(partNumber)
        loadedBytes += Math.max(0, end - start)
        saveResumableUploadEntry({
          fingerprint,
          uploadId,
          filename: filename || (blob as Partial<File>).name || "asset",
          totalBytes,
          chunkBytes: chunkSize,
          partCount,
          updatedAt: Date.now(),
        })
        options?.onProgress?.({
          loadedBytes: Math.min(totalBytes, loadedBytes),
          totalBytes,
          percent: Math.min(99, Math.round((Math.min(totalBytes, loadedBytes) / Math.max(1, totalBytes)) * 100)),
          partNumber,
          partCount,
          multipart: true,
          resumed,
          skippedParts,
        })
      }
      const expectedSha256 =
        totalBytes <= 160 * 1024 * 1024 ? await computeBlobSha256Hex(blob) : undefined
      const completeBuf = await requestBinary(
        `/api/project-assets/uploads/${encodeURIComponent(uploadId)}/complete`,
        "POST",
        encodeMultipartUploadCompleteReq({ expectedSha256, partCount }),
        options?.signal,
      )
      const uploaded = decodeAssetUpload(completeBuf)
      clearResumableUploadEntry(fingerprint)
      options?.onProgress?.({
        loadedBytes: totalBytes,
        totalBytes,
        percent: 100,
        partNumber: partCount,
        partCount,
        multipart: true,
        resumed,
        skippedParts,
      })
      return uploaded
    } catch (err) {
      if (isNonResumableError(err)) {
        clearResumableUploadEntry(fingerprint)
        void fetch(`/api/project-assets/uploads/${encodeURIComponent(uploadId)}`, {
          method: "DELETE",
        }).catch(() => undefined)
      }
      throw err
    }
  },
  remove: (id: string) =>
    requestBinary(projectEndpoint(id), "DELETE").then(() => undefined),
  duplicate: (id: string) =>
    requestBinary(`${projectEndpoint(id)}/duplicate`, "POST")
      .then((buf) => decodeProjectDetailAsync(buf))
      .then(normalizeProject),
  publish: (id: string, snapshot: Blob, expectedHash: string | null) =>
    requestBinary(`${projectEndpoint(id)}/publish`, "POST", snapshot, undefined, {
      "X-Expected-Published-Hash": expectedHash ?? "none",
    })
      .then((buf) => decodeProjectDetailAsync(buf))
      .then(normalizeProject),
  listHistory: (id: string, signal?: AbortSignal): Promise<ProjectHistoryVersionItem[]> =>
    requestBinary(`${projectEndpoint(id)}/history`, "GET", undefined, signal).then((buf) =>
      decodeProjectHistoryList(buf),
    ),
  getHistoryVersion: (id: string, versionId: string, signal?: AbortSignal) =>
    requestBinary(
      `${projectEndpoint(id)}/history/${encodeURIComponent(versionId)}`,
      "GET",
      undefined,
      signal,
    )
      .then((buf) => decodeProjectDetailAsync(buf))
      .then(normalizeProject),
  restoreHistoryVersion: (id: string, versionId: string) =>
    requestBinary(
      `${projectEndpoint(id)}/history/${encodeURIComponent(versionId)}/restore`,
      "POST",
    )
      .then((buf) => decodeProjectDetailAsync(buf))
      .then(normalizeProject),
}

export function publishedUrl(slug: string) {
  const path = `/publish/?project=${encodeURIComponent(slug)}`
  if (typeof window === "undefined" || !window.location?.origin) return path
  return new URL(path, window.location.origin).toString()
}

export function editorUrl(id: string) {
  return `/editor/${encodeURIComponent(id)}`
}

export function folderUrl(folderId: string | null) {
  return folderId ? `/folder/${encodeURIComponent(folderId)}` : "/"
}

export function errorText(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message
  return "操作失败，请稍后重试。"
}

export function folderTrail(
  folders: ReadonlyMap<string, Project> | readonly Project[],
  folderId: string | null,
): Project[] {
  const byId = new Map<string, Project>()
  const iterable = folders instanceof Map ? folders.values() : (folders as readonly Project[])
  for (const folder of iterable) {
    if (folder.kind === "folder") byId.set(folder.id, folder)
  }
  const trail: Project[] = []
  const visited = new Set<string>()
  let cursor = folderId
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    const entry = byId.get(cursor)
    if (!entry) break
    trail.unshift(entry)
    cursor = entry.folderId
  }
  return trail
}

export async function downloadProject(project: Project) {
  const { compilePublishedProject } = await import("@/lib/publishedProject")
  const safeName = project.name.replace(/[\\/:*?"<>|]/g, "-") || "project"
  const file = compilePublishedProject({ ...project, mode: "published" })
  const url = URL.createObjectURL(file)
  const link = document.createElement("a")
  link.href = url
  link.download = `${safeName}.dtpj`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
