import { normalizeSceneCharts } from "@/lib/chartDocuments"
import type { ChartState } from "@/charts/wire"
import type { ControlState } from "@/controls/catalog"
import type { BoardSettings, InteractionRule, WidgetConfig } from "@/lib/editorTypes"
import {
  DTPC_CONTENT_TYPE,
  decodeAssetUpload,
  decodeDtpcErrorMessage,
  decodeProjectDetail,
  decodeProjectList,
  decodeTemplateCatalog,
  encodeProjectUpsert,
} from "@/lib/projectCatalogWire"
import { compilePublishedProject, compilePublishedProjectBytes } from "@/lib/publishedProject"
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

type ProjectEdit = Partial<Pick<Project, "name" | "folderId" | "tags">>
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
    if (response.status === 413) throw new Error("提交的数据超过服务器限制。")
    const respType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim()
    if (respType === DTPC_CONTENT_TYPE) {
      const msg = decodeDtpcErrorMessage(await response.arrayBuffer())
      throw new Error(msg ?? `请求失败（${response.status}）`)
    }
    const text = await response.text().catch(() => "")
    throw new Error(text.trim() || `请求失败（${response.status}）`)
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
    requestBinary("/api/project-templates", "GET", undefined, signal).then((buf) =>
      decodeTemplateCatalog(buf).map((template) => ({
        ...template,
        scene: normalizeSceneCharts(template.scene),
      })),
    ),
  list: (signal?: AbortSignal) =>
    requestBinary("/api/projects", "GET", undefined, signal).then((buf) =>
      decodeProjectList(buf).map(normalizeProject),
    ),
  get: (id: string, signal?: AbortSignal) =>
    requestBinary(projectEndpoint(id), "GET", undefined, signal).then((buf) =>
      normalizeProject(decodeProjectDetail(buf)),
    ),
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
    ).then((buf) => normalizeProject(decodeProjectDetail(buf))),
  update: (
    id: string,
    input: ProjectEdit & {
      scene?: Scene | null
      boards?: ProjectBoard[]
      expectedRevision?: string | null
    },
  ) => {
    const dtpjSnapshot =
      input.boards?.length || input.scene
        ? compilePublishedProjectBytes({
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
        : undefined
    return requestBinary(
      projectEndpoint(id),
      "PATCH",
      encodeProjectUpsert({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
        ...(dtpjSnapshot ? { dtpjSnapshot } : {}),
        ...(input.scene === null ? { clearScene: true } : {}),
      }),
    ).then((buf) => normalizeProject(decodeProjectDetail(buf)))
  },
  uploadAsset: (blob: Blob, filename?: string) =>
    requestBinary(
      "/api/project-assets",
      "POST",
      blob,
      undefined,
      filename ? { "X-Asset-Filename": filename } : undefined,
    ).then((buf) => {
      const uploaded = decodeAssetUpload(buf)
      return { url: uploaded.url }
    }),
  remove: (id: string) =>
    requestBinary(projectEndpoint(id), "DELETE").then(() => undefined),
  duplicate: (id: string) =>
    requestBinary(`${projectEndpoint(id)}/duplicate`, "POST").then((buf) =>
      normalizeProject(decodeProjectDetail(buf)),
    ),
  publish: (id: string, snapshot: Blob, expectedHash: string | null) =>
    requestBinary(`${projectEndpoint(id)}/publish`, "POST", snapshot, undefined, {
      "X-Expected-Published-Hash": expectedHash ?? "none",
    }).then((buf) => normalizeProject(decodeProjectDetail(buf))),
}

export function publishedUrl(slug: string) {
  return new URL(`/publish/?project=${encodeURIComponent(slug)}`, window.location.origin).toString()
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

export function downloadProject(project: Project) {
  const safeName = project.name.replace(/[\\/:*?"<>|]/g, "-") || "project"
  const file = compilePublishedProject({ ...project, mode: "published" })
  const url = URL.createObjectURL(file)
  const link = document.createElement("a")
  link.href = url
  link.download = `${safeName}.dtpj`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
