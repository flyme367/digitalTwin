import { Builder, ByteBuffer } from "flatbuffers"
import {
  AssetFolderUpsertMsg,
  AssetGcReqMsg,
  AssetTemplateUpsertMsg,
  AssetTrashAction,
  AssetTrashActionReqMsg,
  AuthLoginReqMsg,
  AuthRegisterReqMsg,
  CatalogField,
  CatalogMessageKind,
  CatalogValue,
  CatalogValueKind,
  MultipartUploadCompleteReqMsg,
  MultipartUploadInitReqMsg,
  ProjectCatalogEnvelope,
  ProjectEntryKind,
  ProjectExportReqMsg,
  ProjectHistoryAction,
  ProjectImportReqMsg,
  ProjectTrashAction,
  ProjectTrashActionReqMsg,
  ProjectUpsertMsg,
  TemplateCategoryKind,
  type AssetFolderItem,
  type AssetTemplateItem,
  type ProjectRecordMeta,
} from "@/lib/generated/project-catalog/project_catalog"
import type { Project, ProjectTemplate, ProjectTemplateCategory } from "@/lib/projects"
import type {
  AssetCategory,
  AssetFolder,
  AssetTemplate,
  ProjectWithExtras,
} from "@/lib/api"
import { DTPC_CONTENT_TYPE, decodeDtpcErrorMessage } from "@/lib/dtpcError"
import { getPublishedProjectDecoder } from "@/lib/publishedProjectRegistry"

export { DTPC_CONTENT_TYPE, decodeDtpcErrorMessage }

function decodeEmbeddedDtpj(bytes: ArrayBuffer) {
  const decoder = getPublishedProjectDecoder()
  if (!decoder) {
    throw new Error("发布快照解码器尚未加载，请使用异步解码接口。")
  }
  return decoder(bytes)
}

async function ensurePublishedProjectDecoder(): Promise<void> {
  if (!getPublishedProjectDecoder()) {
    await import("@/lib/publishedProjectDecoder")
  }
}

const MAX_CATALOG_DEPTH = 64
const MAX_CATALOG_NODES = 250_000

export type ProjectUpsertWireInput = {
  name?: string
  kind?: "project" | "folder"
  folderId?: string | null
  tags?: string[]
  templateId?: string
  expectedRevision?: string | null
  dtpjSnapshot?: Uint8Array
  clearScene?: boolean
  historySnapshotUrl?: string | null
  pinned?: boolean
  coverUrl?: string | null
}

export type ProjectHistoryVersionItem = {
  id: string
  projectId: string
  revision: string
  snapshotUrl: string | null
  action: "save" | "restore"
  restoreTargetTimestampMs: number | null
  createdAtMs: number
  isCurrent: boolean
}

export type AssetUploadWireResult = {
  url: string
  key?: string
  sha256?: string
  byteLen: number
  mimeType?: string
}

export type AssetFolderUpsertWireInput = {
  name?: string
  parentId?: string | null
}

export type AssetTemplateUpsertWireInput = {
  name?: string
  folderId?: string | null
  category?: AssetCategory
  subCategory?: string | null
  presetId?: string | null
  description?: string | null
  thumbnailDataUrl?: string
  thumbnailBytes?: Uint8Array
  thumbnailMime?: string
  thumbnailUrl?: string | null
  payload?: Record<string, unknown>
  changeNote?: string
}

function isoFromMs(ms: bigint): string {
  const n = Number(ms)
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : new Date(0).toISOString()
}

function decodeMeta(meta: ProjectRecordMeta): Project {
  const tags: string[] = []
  for (let i = 0; i < meta.tagsLength(); i += 1) {
    const t = meta.tags(i)
    if (t !== null) tags.push(t)
  }
  const deletedMs = meta.deletedAtMs()
  const pinnedMs = meta.pinnedAtMs()
  return {
    id: meta.id() ?? "",
    name: meta.name() ?? "",
    kind: meta.kind() === ProjectEntryKind.Folder ? "folder" : "project",
    folderId: meta.folderId() ?? null,
    tags,
    templateId: meta.templateId() ?? null,
    scene: null,
    draftRevision: meta.draftRevision() ?? null,
    publishedHash: meta.publishedHash() ?? null,
    createdAt: isoFromMs(meta.createdAtMs()),
    updatedAt: isoFromMs(meta.updatedAtMs()),
    deletedAt: deletedMs > 0n ? isoFromMs(deletedMs) : null,
    pinnedAt: pinnedMs > 0n ? isoFromMs(pinnedMs) : null,
    coverUrl: meta.coverUrl() ?? null,
    publishedSlug: meta.publishedSlug() ?? null,
  }
}

export function encodeProjectUpsert(input: ProjectUpsertWireInput): Uint8Array {
  const builder = new Builder(512)
  const nameOff = input.name !== undefined ? builder.createString(input.name) : 0
  const hasKind = input.kind !== undefined
  const kind = input.kind === "folder" ? ProjectEntryKind.Folder : ProjectEntryKind.Project

  const clearFolderId = input.folderId === null
  const folderIdOff =
    typeof input.folderId === "string" && input.folderId.length > 0
      ? builder.createString(input.folderId)
      : 0

  const hasTags = input.tags !== undefined
  const tagsOff = input.tags
    ? ProjectUpsertMsg.createTagsVector(
        builder,
        input.tags.map((t) => builder.createString(t)),
      )
    : 0

  const templateIdOff = input.templateId ? builder.createString(input.templateId) : 0
  const clearExpectedRevision = input.expectedRevision === null
  const expectedRevisionOff =
    typeof input.expectedRevision === "string" && input.expectedRevision.length > 0
      ? builder.createString(input.expectedRevision)
      : 0

  const dtpjOff = input.dtpjSnapshot?.length
    ? ProjectUpsertMsg.createDtpjSnapshotVector(builder, input.dtpjSnapshot)
    : 0
  const historySnapshotUrlOff =
    typeof input.historySnapshotUrl === "string" && input.historySnapshotUrl.trim().length > 0
      ? builder.createString(input.historySnapshotUrl.trim())
      : 0
  const hasPinned = input.pinned !== undefined
  const clearCoverUrl = input.coverUrl === null
  const coverUrlOff =
    typeof input.coverUrl === "string" && input.coverUrl.trim().length > 0
      ? builder.createString(input.coverUrl.trim())
      : 0

  ProjectUpsertMsg.startProjectUpsertMsg(builder)
  if (nameOff) ProjectUpsertMsg.addName(builder, nameOff)
  if (hasKind) {
    ProjectUpsertMsg.addKind(builder, kind)
    ProjectUpsertMsg.addHasKind(builder, true)
  }
  if (folderIdOff) ProjectUpsertMsg.addFolderId(builder, folderIdOff)
  if (clearFolderId) ProjectUpsertMsg.addClearFolderId(builder, true)
  if (tagsOff) ProjectUpsertMsg.addTags(builder, tagsOff)
  if (hasTags) ProjectUpsertMsg.addHasTags(builder, true)
  if (templateIdOff) ProjectUpsertMsg.addTemplateId(builder, templateIdOff)
  if (expectedRevisionOff) ProjectUpsertMsg.addExpectedRevision(builder, expectedRevisionOff)
  if (clearExpectedRevision) ProjectUpsertMsg.addClearExpectedRevision(builder, true)
  if (dtpjOff) ProjectUpsertMsg.addDtpjSnapshot(builder, dtpjOff)
  if (input.clearScene) ProjectUpsertMsg.addClearScene(builder, true)
  if (historySnapshotUrlOff) ProjectUpsertMsg.addHistorySnapshotUrl(builder, historySnapshotUrlOff)
  if (hasPinned) {
    ProjectUpsertMsg.addHasPinned(builder, true)
    ProjectUpsertMsg.addPinned(builder, Boolean(input.pinned))
  }
  if (coverUrlOff) ProjectUpsertMsg.addCoverUrl(builder, coverUrlOff)
  if (clearCoverUrl) ProjectUpsertMsg.addClearCoverUrl(builder, true)
  const upsertOff = ProjectUpsertMsg.endProjectUpsertMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.ProjectUpsert)
  ProjectCatalogEnvelope.addProjectUpsert(builder, upsertOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

function assertDtpcFraming(bytes: Uint8Array): ByteBuffer {
  if (bytes.byteLength < 12) {
    throw new Error("响应不是有效的 DTPC FlatBuffers。")
  }
  const bb = new ByteBuffer(bytes)
  if (!ProjectCatalogEnvelope.bufferHasIdentifier(bb)) {
    throw new Error("响应不是有效的 DTPC FlatBuffers。")
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const rootOffset = view.getUint32(0, true)
  if (rootOffset < 8 || rootOffset + 4 > bytes.byteLength) {
    throw new Error("DTPC FlatBuffers 数据已截断或损坏。")
  }
  const vtableRel = view.getInt32(rootOffset, true)
  const vtablePos = rootOffset - vtableRel
  if (vtablePos < 8 || vtablePos + 4 > bytes.byteLength) {
    throw new Error("DTPC FlatBuffers 数据已截断或损坏。")
  }
  const vtableByteLen = view.getUint16(vtablePos, true)
  const tableByteLen = view.getUint16(vtablePos + 2, true)
  if (
    vtableByteLen < 4 ||
    vtableByteLen % 2 !== 0 ||
    vtablePos + vtableByteLen > bytes.byteLength ||
    tableByteLen < 4 ||
    rootOffset + tableByteLen > bytes.byteLength
  ) {
    throw new Error("DTPC FlatBuffers 数据已截断或损坏。")
  }
  return bb
}

function readEnvelope(bytes: ArrayBuffer): ProjectCatalogEnvelope {
  const bb = assertDtpcFraming(new Uint8Array(bytes))
  try {
    const env = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(bb)
    if (env.kind() === CatalogMessageKind.Error) {
      throw new Error(env.errorMessage() ?? "工作台请求失败。")
    }
    return env
  } catch (err) {
    if (err instanceof RangeError) {
      throw new Error("DTPC FlatBuffers 数据已截断或损坏。")
    }
    throw err
  }
}

function runEnvelopeDecoder<T>(env: ProjectCatalogEnvelope, fn: (e: ProjectCatalogEnvelope) => T): T {
  try {
    return fn(env)
  } catch (err) {
    if (err instanceof RangeError) {
      throw new Error("DTPC FlatBuffers 数据已截断或损坏。")
    }
    throw err
  }
}

function decodeWithEnvelope<T>(bytes: ArrayBuffer, fn: (env: ProjectCatalogEnvelope) => T): T {
  return runEnvelopeDecoder(readEnvelope(bytes), fn)
}

function projectListHasEmbeddedDtpj(env: ProjectCatalogEnvelope): boolean {
  const listMsg = env.projectList()
  if (!listMsg) return false
  for (let i = 0; i < listMsg.itemsLength(); i += 1) {
    const summary = listMsg.items(i)?.dtpjSummaryArray()
    if (summary && summary.byteLength >= 8) return true
  }
  return false
}

function decodeProjectListFromEnvelope(env: ProjectCatalogEnvelope): ProjectWithExtras[] {
  if (env.kind() !== CatalogMessageKind.ProjectList) {
    throw new Error("DTPC 响应类型不是 ProjectList。")
  }
  const listMsg = env.projectList()
  if (!listMsg) return []
  const items: ProjectWithExtras[] = []
  for (let i = 0; i < listMsg.itemsLength(); i += 1) {
    const meta = listMsg.items(i)
    if (!meta) continue
    const base = decodeMeta(meta)
    const summaryBytes = meta.dtpjSummaryArray()
    if (summaryBytes && summaryBytes.byteLength >= 8) {
      const decoded = decodeEmbeddedDtpj(
        summaryBytes.buffer.slice(
          summaryBytes.byteOffset,
          summaryBytes.byteOffset + summaryBytes.byteLength,
        ) as ArrayBuffer,
      )
      items.push({
        ...base,
        boards: decoded.boards,
        scene: decoded.boards?.[0]?.scene ?? null,
      })
    } else {
      items.push(base)
    }
  }
  return items
}

export function decodeProjectList(bytes: ArrayBuffer): ProjectWithExtras[] {
  return decodeWithEnvelope(bytes, decodeProjectListFromEnvelope)
}

export async function decodeProjectListAsync(bytes: ArrayBuffer): Promise<ProjectWithExtras[]> {
  const env = readEnvelope(bytes)
  if (env.kind() === CatalogMessageKind.ProjectList && runEnvelopeDecoder(env, projectListHasEmbeddedDtpj)) {
    await ensurePublishedProjectDecoder()
  }
  return runEnvelopeDecoder(env, decodeProjectListFromEnvelope)
}

function projectDetailHasEmbeddedDtpj(env: ProjectCatalogEnvelope): boolean {
  const snap = env.projectDetail()?.dtpjSnapshotArray()
  return Boolean(snap && snap.byteLength >= 8)
}

function decodeProjectDetailFromEnvelope(env: ProjectCatalogEnvelope): ProjectWithExtras {
  if (env.kind() !== CatalogMessageKind.ProjectDetail) {
    throw new Error("DTPC 响应类型不是 ProjectDetail。")
  }
  const detail = env.projectDetail()
  const meta = detail?.meta()
  if (!detail || !meta) {
    throw new Error("DTPC 响应缺少项目详情。")
  }
  const base = decodeMeta(meta)
  const snapBytes = detail.dtpjSnapshotArray()
  if (!snapBytes || snapBytes.byteLength < 8) {
    return base
  }
  const decoded = decodeEmbeddedDtpj(
    snapBytes.buffer.slice(snapBytes.byteOffset, snapBytes.byteOffset + snapBytes.byteLength) as ArrayBuffer,
  )
  const resolvedSettings = decoded.projectSettings ?? (decoded.deployment ? {} : undefined)
  const mergedSettings =
    resolvedSettings && decoded.deployment && !resolvedSettings.deployment
      ? { ...resolvedSettings, deployment: decoded.deployment }
      : resolvedSettings
  return {
    ...base,
    boards: decoded.boards,
    scene: decoded.boards?.[0]?.scene ?? null,
    ...(decoded.activeBoardId ? { activeBoardId: decoded.activeBoardId } : {}),
    ...(decoded.dataSources ? { dataSources: decoded.dataSources } : {}),
    ...(decoded.dataConditions ? { dataConditions: decoded.dataConditions } : {}),
    ...(decoded.interactions ? { interactions: decoded.interactions } : {}),
    ...(decoded.states ? { states: decoded.states } : {}),
    ...(decoded.deployment ? { deployment: decoded.deployment } : {}),
    ...(mergedSettings
      ? { projectSettings: mergedSettings, settings: mergedSettings }
      : {}),
  }
}

export function decodeProjectDetail(bytes: ArrayBuffer): ProjectWithExtras {
  return decodeWithEnvelope(bytes, decodeProjectDetailFromEnvelope)
}

function decodeTemplateCategory(kind: TemplateCategoryKind): ProjectTemplateCategory {
  switch (kind) {
    case TemplateCategoryKind.Twin:
      return "twin"
    case TemplateCategoryKind.Physics:
      return "physics"
    case TemplateCategoryKind.GisMap:
      return "gis_map"
    case TemplateCategoryKind.BiReport:
      return "bi_report"
    default:
      return "visualization"
  }
}

function templateCatalogHasEmbeddedDtpj(env: ProjectCatalogEnvelope): boolean {
  const catalog = env.templateCatalog()
  if (!catalog) return false
  for (let i = 0; i < catalog.templatesLength(); i += 1) {
    const snap = catalog.templates(i)?.dtpjSnapshotArray()
    if (snap && snap.byteLength >= 8) return true
  }
  return false
}

function decodeTemplateCatalogFromEnvelope(env: ProjectCatalogEnvelope): ProjectTemplate[] {
  if (env.kind() !== CatalogMessageKind.TemplateCatalog) {
    throw new Error("DTPC 响应类型不是 TemplateCatalog。")
  }
  const catalog = env.templateCatalog()
  if (!catalog) return []
  const out: ProjectTemplate[] = []
  for (let i = 0; i < catalog.templatesLength(); i += 1) {
    const item = catalog.templates(i)
    if (!item) continue
    const snap = item.dtpjSnapshotArray()
    let scene = { view: "board" as const, cuboids: [] as ProjectTemplate["scene"]["cuboids"] }
    if (snap && snap.byteLength >= 8) {
      const decoded = decodeEmbeddedDtpj(
        snap.buffer.slice(snap.byteOffset, snap.byteOffset + snap.byteLength) as ArrayBuffer,
      )
      if (decoded.boards?.[0]?.scene) {
        scene = decoded.boards[0].scene as typeof scene
      }
    }
    out.push({
      id: item.id() ?? "",
      category: decodeTemplateCategory(item.category()),
      name: item.name() ?? "",
      description: item.description() ?? "",
      suggestedName: item.suggestedName() ?? "",
      scene,
      dtpjByteLength: snap ? snap.byteLength : 0,
    })
  }
  return out
}

export function decodeTemplateCatalog(bytes: ArrayBuffer): ProjectTemplate[] {
  return decodeWithEnvelope(bytes, decodeTemplateCatalogFromEnvelope)
}

export async function decodeProjectDetailAsync(bytes: ArrayBuffer): Promise<ProjectWithExtras> {
  const env = readEnvelope(bytes)
  if (env.kind() === CatalogMessageKind.ProjectDetail && runEnvelopeDecoder(env, projectDetailHasEmbeddedDtpj)) {
    await ensurePublishedProjectDecoder()
  }
  return runEnvelopeDecoder(env, decodeProjectDetailFromEnvelope)
}

export async function decodeTemplateCatalogAsync(bytes: ArrayBuffer): Promise<ProjectTemplate[]> {
  const env = readEnvelope(bytes)
  if (env.kind() === CatalogMessageKind.TemplateCatalog && runEnvelopeDecoder(env, templateCatalogHasEmbeddedDtpj)) {
    await ensurePublishedProjectDecoder()
  }
  return runEnvelopeDecoder(env, decodeTemplateCatalogFromEnvelope)
}

export function encodeProjectTrashActionReq(input: {
  action: "restore" | "purge" | "empty_trash"
  projectId?: string
}): Uint8Array {
  const builder = new Builder(128)
  const projectIdOff = input.projectId ? builder.createString(input.projectId) : 0
  const action =
    input.action === "purge"
      ? ProjectTrashAction.Purge
      : input.action === "empty_trash"
        ? ProjectTrashAction.EmptyTrash
        : ProjectTrashAction.Restore

  ProjectTrashActionReqMsg.startProjectTrashActionReqMsg(builder)
  ProjectTrashActionReqMsg.addAction(builder, action)
  if (projectIdOff) ProjectTrashActionReqMsg.addProjectId(builder, projectIdOff)
  const reqOff = ProjectTrashActionReqMsg.endProjectTrashActionReqMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.ProjectTrashActionReq)
  ProjectCatalogEnvelope.addProjectTrashActionReq(builder, reqOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function encodeProjectImportReq(input: {
  dtpjBytes: Uint8Array
  restoreDynamicSources: boolean
  name?: string
  folderId?: string | null
}): Uint8Array {
  const builder = new Builder(Math.max(512, input.dtpjBytes.byteLength + 192))
  const bytesOff = ProjectImportReqMsg.createDtpjBytesVector(builder, input.dtpjBytes)
  const nameOff = input.name?.trim() ? builder.createString(input.name.trim()) : 0
  const folderIdOff = input.folderId?.trim() ? builder.createString(input.folderId.trim()) : 0

  ProjectImportReqMsg.startProjectImportReqMsg(builder)
  ProjectImportReqMsg.addDtpjBytes(builder, bytesOff)
  ProjectImportReqMsg.addRestoreDynamicSources(builder, input.restoreDynamicSources)
  if (nameOff) ProjectImportReqMsg.addName(builder, nameOff)
  if (folderIdOff) ProjectImportReqMsg.addFolderId(builder, folderIdOff)
  const reqOff = ProjectImportReqMsg.endProjectImportReqMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.ProjectImportReq)
  ProjectCatalogEnvelope.addProjectImportReq(builder, reqOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function encodeProjectExportReq(input: {
  projectId?: string
  convertDynamicToStatic: boolean
  dtpjSnapshot?: Uint8Array
}): Uint8Array {
  const builder = new Builder(Math.max(256, (input.dtpjSnapshot?.byteLength ?? 0) + 256))
  const projectIdOff = input.projectId ? builder.createString(input.projectId) : 0
  const snapOff = input.dtpjSnapshot?.byteLength
    ? ProjectExportReqMsg.createDtpjSnapshotVector(builder, input.dtpjSnapshot)
    : 0

  ProjectExportReqMsg.startProjectExportReqMsg(builder)
  if (projectIdOff) ProjectExportReqMsg.addProjectId(builder, projectIdOff)
  ProjectExportReqMsg.addConvertDynamicToStatic(builder, input.convertDynamicToStatic)
  if (snapOff) ProjectExportReqMsg.addDtpjSnapshot(builder, snapOff)
  const reqOff = ProjectExportReqMsg.endProjectExportReqMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.ProjectExportReq)
  ProjectCatalogEnvelope.addProjectExportReq(builder, reqOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function decodeProjectExportResp(bytes: ArrayBuffer): {
  dtpjBytes: Uint8Array
  filename: string
} {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.ProjectExportResp) {
      throw new Error("DTPC 响应类型不是 ProjectExportResp。")
    }
    const resp = env.projectExportResp()
    const raw = resp?.dtpjBytesArray()
    if (!resp || !raw || raw.byteLength < 8) {
      throw new Error("DTPC 响应缺少导出项目文件内容。")
    }
    return {
      dtpjBytes: raw.slice(),
      filename: resp.filename() || "project.dtpj",
    }
  })
}

export function decodeDtpcOk(bytes: ArrayBuffer): void {
  if (bytes.byteLength === 0) return
  decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.Ok) {
      throw new Error("DTPC 响应类型不是 Ok。")
    }
  })
}

export function decodeAssetUpload(bytes: ArrayBuffer): AssetUploadWireResult {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.AssetUpload) {
      throw new Error("DTPC 响应类型不是 AssetUpload。")
    }
    const msg = env.assetUpload()
    if (!msg || !msg.url()) {
      throw new Error("DTPC 响应缺少上传文件 URL。")
    }
    return {
      url: msg.url()!,
      ...(msg.key() ? { key: msg.key()! } : {}),
      ...(msg.sha256() ? { sha256: msg.sha256()! } : {}),
      byteLen: Number(msg.byteLen()),
      ...(msg.mimeType() ? { mimeType: msg.mimeType()! } : {}),
    }
  })
}

function buildCatalogValue(builder: Builder, val: unknown): number {
  if (val === null || val === undefined) {
    CatalogValue.startCatalogValue(builder)
    CatalogValue.addKind(builder, CatalogValueKind.Null)
    return CatalogValue.endCatalogValue(builder)
  }
  if (typeof val === "boolean") {
    CatalogValue.startCatalogValue(builder)
    CatalogValue.addKind(builder, CatalogValueKind.Bool)
    CatalogValue.addBoolVal(builder, val)
    return CatalogValue.endCatalogValue(builder)
  }
  if (typeof val === "number") {
    CatalogValue.startCatalogValue(builder)
    CatalogValue.addKind(builder, CatalogValueKind.Number)
    CatalogValue.addNumVal(builder, Number.isFinite(val) ? val : 0)
    return CatalogValue.endCatalogValue(builder)
  }
  if (typeof val === "string") {
    const strOff = builder.createString(val)
    CatalogValue.startCatalogValue(builder)
    CatalogValue.addKind(builder, CatalogValueKind.Text)
    CatalogValue.addTextVal(builder, strOff)
    return CatalogValue.endCatalogValue(builder)
  }
  if (Array.isArray(val)) {
    const itemOffsets = val.map((item) => buildCatalogValue(builder, item))
    const itemsVec = CatalogValue.createItemsVector(builder, itemOffsets)
    CatalogValue.startCatalogValue(builder)
    CatalogValue.addKind(builder, CatalogValueKind.List)
    CatalogValue.addItems(builder, itemsVec)
    return CatalogValue.endCatalogValue(builder)
  }
  if (typeof val === "object") {
    const fieldsVec = buildCatalogFields(builder, val as Record<string, unknown>)
    CatalogValue.startCatalogValue(builder)
    CatalogValue.addKind(builder, CatalogValueKind.Fields)
    CatalogValue.addFields(builder, fieldsVec)
    return CatalogValue.endCatalogValue(builder)
  }
  const fallbackStr = builder.createString(String(val))
  CatalogValue.startCatalogValue(builder)
  CatalogValue.addKind(builder, CatalogValueKind.Text)
  CatalogValue.addTextVal(builder, fallbackStr)
  return CatalogValue.endCatalogValue(builder)
}

function buildCatalogFields(builder: Builder, record: Record<string, unknown>): number {
  const fieldOffsets: number[] = []
  for (const [key, val] of Object.entries(record)) {
    if (val === undefined) continue
    const keyOff = builder.createString(key)
    const valOff = buildCatalogValue(builder, val)
    CatalogField.startCatalogField(builder)
    CatalogField.addKey(builder, keyOff)
    CatalogField.addValue(builder, valOff)
    fieldOffsets.push(CatalogField.endCatalogField(builder))
  }
  return AssetTemplateUpsertMsg.createPayloadFieldsVector(builder, fieldOffsets)
}

function readCatalogValue(
  val: CatalogValue | null,
  depth = 0,
  budget: { nodes: number } = { nodes: 0 },
): unknown {
  if (depth > MAX_CATALOG_DEPTH) {
    throw new Error(`DTPC CatalogValue 嵌套深度超过上限 (${MAX_CATALOG_DEPTH})。`)
  }
  budget.nodes += 1
  if (budget.nodes > MAX_CATALOG_NODES) {
    throw new Error(`DTPC CatalogValue 节点数量超过上限 (${MAX_CATALOG_NODES})。`)
  }
  if (!val) return null
  switch (val.kind()) {
    case CatalogValueKind.Null:
      return null
    case CatalogValueKind.Bool:
      return val.boolVal()
    case CatalogValueKind.Number:
      return val.numVal()
    case CatalogValueKind.Text:
      return val.textVal() ?? ""
    case CatalogValueKind.List: {
      const out: unknown[] = []
      for (let i = 0; i < val.itemsLength(); i += 1) {
        out.push(readCatalogValue(val.items(i), depth + 1, budget))
      }
      return out
    }
    case CatalogValueKind.Fields: {
      const out: Record<string, unknown> = {}
      for (let i = 0; i < val.fieldsLength(); i += 1) {
        const f = val.fields(i)
        const k = f?.key()
        if (k) out[k] = readCatalogValue(f?.value() ?? null, depth + 1, budget)
      }
      return out
    }
    default:
      return null
  }
}

function decodeAssetFolderItem(item: AssetFolderItem): AssetFolder {
  const deletedMs = item.deletedAtMs()
  return {
    id: item.id() ?? "",
    name: item.name() ?? "",
    parentId: item.parentId() ?? null,
    createdAt: isoFromMs(item.createdAtMs()),
    updatedAt: isoFromMs(item.updatedAtMs()),
    deletedAt: deletedMs > 0n ? isoFromMs(deletedMs) : null,
    ownerScope: item.ownerScope() ?? "default",
  }
}

function decodeAssetTemplateItem(item: AssetTemplateItem): AssetTemplate {
  const payload: Record<string, unknown> = {}
  const budget = { nodes: 0 }
  for (let i = 0; i < item.payloadFieldsLength(); i += 1) {
    const f = item.payloadFields(i)
    const k = f?.key()
    if (k) {
      payload[k] = readCatalogValue(f?.value() ?? null, 0, budget)
    }
  }
  const deletedMs = item.deletedAtMs()
  return {
    id: item.id() ?? "",
    folderId: item.folderId() ?? null,
    name: item.name() ?? "",
    category: (item.category() ?? "chart") as AssetCategory,
    subCategory: item.subCategory() ?? null,
    presetId: item.presetId() ?? null,
    description: item.description() ?? null,
    thumbnailUrl: item.thumbnailUrl() ?? null,
    payload,
    createdAt: isoFromMs(item.createdAtMs()),
    updatedAt: isoFromMs(item.updatedAtMs()),
    deletedAt: deletedMs > 0n ? isoFromMs(deletedMs) : null,
    ownerScope: item.ownerScope() ?? "default",
  }
}

function parseDataUrlBytes(dataUrl: string): { bytes: Uint8Array; mime: string } | null {
  const match = /^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i.exec(dataUrl.trim())
  if (!match) return null
  const mime = match[1].toLowerCase()
  const b64 = match[2]
  if (typeof atob === "function") {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i)
    }
    return { bytes, mime }
  }
  return null
}

export function encodeAssetFolderUpsert(input: AssetFolderUpsertWireInput): Uint8Array {
  const builder = new Builder(256)
  const nameOff = input.name !== undefined ? builder.createString(input.name) : 0
  const clearParentId = input.parentId === null
  const parentIdOff =
    typeof input.parentId === "string" && input.parentId.length > 0
      ? builder.createString(input.parentId)
      : 0

  AssetFolderUpsertMsg.startAssetFolderUpsertMsg(builder)
  if (nameOff) AssetFolderUpsertMsg.addName(builder, nameOff)
  if (parentIdOff) AssetFolderUpsertMsg.addParentId(builder, parentIdOff)
  if (clearParentId) AssetFolderUpsertMsg.addClearParentId(builder, true)
  const upsertOff = AssetFolderUpsertMsg.endAssetFolderUpsertMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.AssetFolderUpsert)
  ProjectCatalogEnvelope.addAssetFolderUpsert(builder, upsertOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function decodeAssetFolderList(bytes: ArrayBuffer): AssetFolder[] {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.AssetFolderList) {
      throw new Error("DTPC 响应类型不是 AssetFolderList。")
    }
    const msg = env.assetFolderList()
    if (!msg) return []
    const out: AssetFolder[] = []
    for (let i = 0; i < msg.itemsLength(); i += 1) {
      const item = msg.items(i)
      if (item) out.push(decodeAssetFolderItem(item))
    }
    return out
  })
}

export function decodeAssetFolderDetail(bytes: ArrayBuffer): AssetFolder {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.AssetFolderDetail) {
      throw new Error("DTPC 响应类型不是 AssetFolderDetail。")
    }
    const item = env.assetFolderDetail()?.item()
    if (!item) {
      throw new Error("DTPC 响应缺少资产目录详情。")
    }
    return decodeAssetFolderItem(item)
  })
}

export function encodeAssetTemplateUpsert(input: AssetTemplateUpsertWireInput): Uint8Array {
  const builder = new Builder(1024)
  const nameOff = input.name !== undefined ? builder.createString(input.name) : 0
  const clearFolderId = input.folderId === null
  const folderIdOff =
    typeof input.folderId === "string" && input.folderId.length > 0
      ? builder.createString(input.folderId)
      : 0
  const categoryOff = input.category !== undefined ? builder.createString(input.category) : 0
  const clearSubCategory = input.subCategory === null
  const subCategoryOff =
    typeof input.subCategory === "string" && input.subCategory.length > 0
      ? builder.createString(input.subCategory)
      : 0
  const clearPresetId = input.presetId === null
  const presetIdOff =
    typeof input.presetId === "string" && input.presetId.length > 0
      ? builder.createString(input.presetId)
      : 0
  const clearDescription = input.description === null
  const descriptionOff =
    typeof input.description === "string" && input.description.length > 0
      ? builder.createString(input.description)
      : 0

  let thumbBytes = input.thumbnailBytes
  let thumbMime = input.thumbnailMime
  if (!thumbBytes && input.thumbnailDataUrl) {
    const parsed = parseDataUrlBytes(input.thumbnailDataUrl)
    if (parsed) {
      thumbBytes = parsed.bytes
      thumbMime = parsed.mime
    }
  }
  const thumbBytesOff = thumbBytes?.length
    ? AssetTemplateUpsertMsg.createThumbnailBytesVector(builder, thumbBytes)
    : 0
  const thumbMimeOff = thumbMime ? builder.createString(thumbMime) : 0

  const clearThumbnailUrl = input.thumbnailUrl === null
  const thumbnailUrlOff =
    typeof input.thumbnailUrl === "string" && input.thumbnailUrl.length > 0
      ? builder.createString(input.thumbnailUrl)
      : 0

  const hasPayload = input.payload !== undefined
  const payloadFieldsOff = input.payload ? buildCatalogFields(builder, input.payload) : 0
  const changeNoteOff =
    typeof input.changeNote === "string" && input.changeNote.trim().length > 0
      ? builder.createString(input.changeNote.trim())
      : 0

  AssetTemplateUpsertMsg.startAssetTemplateUpsertMsg(builder)
  if (nameOff) AssetTemplateUpsertMsg.addName(builder, nameOff)
  if (folderIdOff) AssetTemplateUpsertMsg.addFolderId(builder, folderIdOff)
  if (clearFolderId) AssetTemplateUpsertMsg.addClearFolderId(builder, true)
  if (categoryOff) AssetTemplateUpsertMsg.addCategory(builder, categoryOff)
  if (subCategoryOff) AssetTemplateUpsertMsg.addSubCategory(builder, subCategoryOff)
  if (clearSubCategory) AssetTemplateUpsertMsg.addClearSubCategory(builder, true)
  if (presetIdOff) AssetTemplateUpsertMsg.addPresetId(builder, presetIdOff)
  if (clearPresetId) AssetTemplateUpsertMsg.addClearPresetId(builder, true)
  if (descriptionOff) AssetTemplateUpsertMsg.addDescription(builder, descriptionOff)
  if (clearDescription) AssetTemplateUpsertMsg.addClearDescription(builder, true)
  if (thumbBytesOff) AssetTemplateUpsertMsg.addThumbnailBytes(builder, thumbBytesOff)
  if (thumbMimeOff) AssetTemplateUpsertMsg.addThumbnailMime(builder, thumbMimeOff)
  if (thumbnailUrlOff) AssetTemplateUpsertMsg.addThumbnailUrl(builder, thumbnailUrlOff)
  if (clearThumbnailUrl) AssetTemplateUpsertMsg.addClearThumbnailUrl(builder, true)
  if (payloadFieldsOff) AssetTemplateUpsertMsg.addPayloadFields(builder, payloadFieldsOff)
  if (hasPayload) AssetTemplateUpsertMsg.addHasPayload(builder, true)
  if (changeNoteOff) AssetTemplateUpsertMsg.addChangeNote(builder, changeNoteOff)
  const upsertOff = AssetTemplateUpsertMsg.endAssetTemplateUpsertMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.AssetTemplateUpsert)
  ProjectCatalogEnvelope.addAssetTemplateUpsert(builder, upsertOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function decodeAssetTemplateList(bytes: ArrayBuffer): AssetTemplate[] {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.AssetTemplateList) {
      throw new Error("DTPC 响应类型不是 AssetTemplateList。")
    }
    const msg = env.assetTemplateList()
    if (!msg) return []
    const out: AssetTemplate[] = []
    for (let i = 0; i < msg.itemsLength(); i += 1) {
      const item = msg.items(i)
      if (item) out.push(decodeAssetTemplateItem(item))
    }
    return out
  })
}

export function decodeAssetTemplateDetail(bytes: ArrayBuffer): AssetTemplate {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.AssetTemplateDetail) {
      throw new Error("DTPC 响应类型不是 AssetTemplateDetail。")
    }
    const item = env.assetTemplateDetail()?.item()
    if (!item) {
      throw new Error("DTPC 响应缺少资产模板详情。")
    }
    return decodeAssetTemplateItem(item)
  })
}

export type AssetTrashListWireResult = {
  folders: AssetFolder[]
  templates: AssetTemplate[]
}

export type MultipartUploadInitWireResult = {
  uploadId: string
  chunkBytes: number
  maxFileBytes: number
}

export type MultipartUploadPartWireResult = {
  partNumber: number
  byteLen: number
  sha256?: string
}

export type AssetGcWireResult = {
  dryRun: boolean
  scannedObjects: number
  referencedObjects: number
  orphanObjects: number
  deletedObjects: number
  skippedRecentObjects: number
  reclaimedBytes: number
  sampleOrphanKeys: string[]
}

export function decodeAssetTrashList(bytes: ArrayBuffer): AssetTrashListWireResult {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.AssetTrashList) {
      throw new Error("DTPC 响应类型不是 AssetTrashList。")
    }
    const msg = env.assetTrashList()
    if (!msg) return { folders: [], templates: [] }
    const folders: AssetFolder[] = []
    for (let i = 0; i < msg.foldersLength(); i += 1) {
      const f = msg.folders(i)
      if (f) folders.push(decodeAssetFolderItem(f))
    }
    const templates: AssetTemplate[] = []
    for (let i = 0; i < msg.templatesLength(); i += 1) {
      const t = msg.templates(i)
      if (t) templates.push(decodeAssetTemplateItem(t))
    }
    return { folders, templates }
  })
}

export function encodeAssetTrashActionReq(input: {
  action: "restore" | "purge" | "empty_trash"
  targetId?: string
}): Uint8Array {
  const builder = new Builder(128)
  const targetOff = input.targetId ? builder.createString(input.targetId) : 0
  const action =
    input.action === "purge"
      ? AssetTrashAction.Purge
      : input.action === "empty_trash"
        ? AssetTrashAction.EmptyTrash
        : AssetTrashAction.Restore

  AssetTrashActionReqMsg.startAssetTrashActionReqMsg(builder)
  AssetTrashActionReqMsg.addAction(builder, action)
  if (targetOff) AssetTrashActionReqMsg.addTargetId(builder, targetOff)
  const reqOff = AssetTrashActionReqMsg.endAssetTrashActionReqMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.AssetTrashActionReq)
  ProjectCatalogEnvelope.addAssetTrashActionReq(builder, reqOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function encodeMultipartUploadInitReq(input: {
  filename?: string
  mimeType?: string
  totalBytes: number
  chunkBytes?: number
}): Uint8Array {
  const builder = new Builder(256)
  const filenameOff = input.filename ? builder.createString(input.filename) : 0
  const mimeOff = input.mimeType ? builder.createString(input.mimeType) : 0

  MultipartUploadInitReqMsg.startMultipartUploadInitReqMsg(builder)
  if (filenameOff) MultipartUploadInitReqMsg.addFilename(builder, filenameOff)
  if (mimeOff) MultipartUploadInitReqMsg.addMimeType(builder, mimeOff)
  MultipartUploadInitReqMsg.addTotalBytes(builder, BigInt(Math.max(0, Math.trunc(input.totalBytes))))
  if (input.chunkBytes && input.chunkBytes > 0) {
    MultipartUploadInitReqMsg.addChunkBytes(builder, Math.trunc(input.chunkBytes))
  }
  const reqOff = MultipartUploadInitReqMsg.endMultipartUploadInitReqMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.MultipartUploadInitReq)
  ProjectCatalogEnvelope.addMultipartUploadInitReq(builder, reqOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function decodeMultipartUploadInitResp(bytes: ArrayBuffer): MultipartUploadInitWireResult {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.MultipartUploadInitResp) {
      throw new Error("DTPC 响应类型不是 MultipartUploadInitResp。")
    }
    const resp = env.multipartUploadInitResp()
    const uploadId = resp?.uploadId() ?? ""
    if (!resp || !uploadId) {
      throw new Error("DTPC 分片上传初始化响应缺少 uploadId。")
    }
    return {
      uploadId,
      chunkBytes: resp.chunkBytes(),
      maxFileBytes: Number(resp.maxFileBytes()),
    }
  })
}

export function decodeMultipartUploadPartResp(bytes: ArrayBuffer): MultipartUploadPartWireResult {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.MultipartUploadPartResp) {
      throw new Error("DTPC 响应类型不是 MultipartUploadPartResp。")
    }
    const resp = env.multipartUploadPartResp()
    if (!resp) {
      throw new Error("DTPC 分片上传响应缺少载荷。")
    }
    return {
      partNumber: resp.partNumber(),
      byteLen: Number(resp.byteLen()),
      ...(resp.sha256() ? { sha256: resp.sha256() ?? undefined } : {}),
    }
  })
}

export function encodeMultipartUploadCompleteReq(input: {
  expectedSha256?: string
  partCount: number
}): Uint8Array {
  const builder = new Builder(256)
  const shaOff = input.expectedSha256 ? builder.createString(input.expectedSha256) : 0

  MultipartUploadCompleteReqMsg.startMultipartUploadCompleteReqMsg(builder)
  if (shaOff) MultipartUploadCompleteReqMsg.addExpectedSha256(builder, shaOff)
  MultipartUploadCompleteReqMsg.addPartCount(builder, Math.max(0, Math.trunc(input.partCount)))
  const reqOff = MultipartUploadCompleteReqMsg.endMultipartUploadCompleteReqMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.MultipartUploadCompleteReq)
  ProjectCatalogEnvelope.addMultipartUploadCompleteReq(builder, reqOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function encodeAssetGcReq(input: {
  dryRun: boolean
  minAgeSeconds?: number
}): Uint8Array {
  const builder = new Builder(128)
  AssetGcReqMsg.startAssetGcReqMsg(builder)
  AssetGcReqMsg.addDryRun(builder, input.dryRun)
  AssetGcReqMsg.addMinAgeSeconds(
    builder,
    BigInt(Math.max(0, Math.trunc(input.minAgeSeconds ?? 3600))),
  )
  const reqOff = AssetGcReqMsg.endAssetGcReqMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.AssetGcReq)
  ProjectCatalogEnvelope.addAssetGcReq(builder, reqOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function decodeAssetGcResp(bytes: ArrayBuffer): AssetGcWireResult {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.AssetGcResp) {
      throw new Error("DTPC 响应类型不是 AssetGcResp。")
    }
    const resp = env.assetGcResp()
    if (!resp) {
      throw new Error("DTPC 资产 GC 响应缺少载荷。")
    }
    const sampleOrphanKeys: string[] = []
    for (let i = 0; i < resp.sampleOrphanKeysLength(); i += 1) {
      const k = resp.sampleOrphanKeys(i)
      if (k) sampleOrphanKeys.push(k)
    }
    return {
      dryRun: resp.dryRun(),
      scannedObjects: Number(resp.scannedObjects()),
      referencedObjects: Number(resp.referencedObjects()),
      orphanObjects: Number(resp.orphanObjects()),
      deletedObjects: Number(resp.deletedObjects()),
      skippedRecentObjects: Number(resp.skippedRecentObjects()),
      reclaimedBytes: Number(resp.reclaimedBytes()),
      sampleOrphanKeys,
    }
  })
}

export type AuthSessionWireResult = {
  authenticated: boolean
  authRequired: boolean
  userId?: string
  username?: string
  displayName?: string
  tenantId?: string
  role?: string
  effectiveOwnerScope: string
  boundByAuth: boolean
  expiresAt?: string
  accessToken?: string
}

export type AssetProjectReference = {
  projectId: string
  projectName: string
  inTrash: boolean
  inDraft: boolean
  inPublished: boolean
  matchedHashes: string[]
}

export type AssetReferencesWireResult = {
  targetId: string
  assetHashes: string[]
  references: AssetProjectReference[]
}

export type MultipartUploadStatusWireResult = {
  uploadId: string
  filename?: string
  mimeType?: string
  totalBytes: number
  chunkBytes: number
  uploadedPartNumbers: number[]
  uploadedBytes: number
  expiresAt?: string
}

export type AssetVersionWireItem = {
  id: string
  templateId: string
  versionNumber: number
  name: string
  category: AssetCategory
  subCategory?: string
  description?: string
  thumbnailUrl?: string
  changeNote?: string
  createdBy?: string
  createdAt: string
  payloadByteLen: number
}

export function encodeAuthRegisterReq(input: {
  username: string
  password: string
  displayName?: string
  tenantId?: string
}): Uint8Array {
  const builder = new Builder(256)
  const userOff = builder.createString(input.username)
  const passOff = builder.createString(input.password)
  const displayOff = input.displayName?.trim() ? builder.createString(input.displayName.trim()) : 0
  const tenantOff = input.tenantId?.trim() ? builder.createString(input.tenantId.trim()) : 0

  AuthRegisterReqMsg.startAuthRegisterReqMsg(builder)
  AuthRegisterReqMsg.addUsername(builder, userOff)
  AuthRegisterReqMsg.addPassword(builder, passOff)
  if (displayOff) AuthRegisterReqMsg.addDisplayName(builder, displayOff)
  if (tenantOff) AuthRegisterReqMsg.addTenantId(builder, tenantOff)
  const reqOff = AuthRegisterReqMsg.endAuthRegisterReqMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.AuthRegisterReq)
  ProjectCatalogEnvelope.addAuthRegisterReq(builder, reqOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function encodeAuthLoginReq(input: {
  username: string
  password: string
}): Uint8Array {
  const builder = new Builder(256)
  const userOff = builder.createString(input.username)
  const passOff = builder.createString(input.password)

  AuthLoginReqMsg.startAuthLoginReqMsg(builder)
  AuthLoginReqMsg.addUsername(builder, userOff)
  AuthLoginReqMsg.addPassword(builder, passOff)
  const reqOff = AuthLoginReqMsg.endAuthLoginReqMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.AuthLoginReq)
  ProjectCatalogEnvelope.addAuthLoginReq(builder, reqOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function decodeAuthSessionResp(bytes: ArrayBuffer): AuthSessionWireResult {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.AuthSessionResp) {
      throw new Error("DTPC 响应类型不是 AuthSessionResp。")
    }
    const resp = env.authSessionResp()
    if (!resp) {
      throw new Error("DTPC 会话响应缺少载荷。")
    }
    const expMs = resp.expiresAtMs()
    return {
      authenticated: resp.authenticated(),
      authRequired: resp.authRequired(),
      ...(resp.userId() ? { userId: resp.userId() ?? undefined } : {}),
      ...(resp.username() ? { username: resp.username() ?? undefined } : {}),
      ...(resp.displayName() ? { displayName: resp.displayName() ?? undefined } : {}),
      ...(resp.tenantId() ? { tenantId: resp.tenantId() ?? undefined } : {}),
      ...(resp.role() ? { role: resp.role() ?? undefined } : {}),
      effectiveOwnerScope: resp.effectiveOwnerScope() ?? "default",
      boundByAuth: resp.boundByAuth(),
      ...(expMs > 0n ? { expiresAt: isoFromMs(expMs) } : {}),
      ...(resp.accessToken() ? { accessToken: resp.accessToken() ?? undefined } : {}),
    }
  })
}

export function decodeAssetReferencesResp(bytes: ArrayBuffer): AssetReferencesWireResult {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.AssetReferencesResp) {
      throw new Error("DTPC 响应类型不是 AssetReferencesResp。")
    }
    const resp = env.assetReferencesResp()
    if (!resp) {
      throw new Error("DTPC 引用反查响应缺少载荷。")
    }
    const assetHashes: string[] = []
    for (let i = 0; i < resp.assetHashesLength(); i += 1) {
      const h = resp.assetHashes(i)
      if (h) assetHashes.push(h)
    }
    const references: AssetProjectReference[] = []
    for (let i = 0; i < resp.referencesLength(); i += 1) {
      const item = resp.references(i)
      if (!item) continue
      const matchedHashes: string[] = []
      for (let j = 0; j < item.matchedHashesLength(); j += 1) {
        const h = item.matchedHashes(j)
        if (h) matchedHashes.push(h)
      }
      references.push({
        projectId: item.projectId() ?? "",
        projectName: item.projectName() ?? "",
        inTrash: item.inTrash(),
        inDraft: item.inDraft(),
        inPublished: item.inPublished(),
        matchedHashes,
      })
    }
    return {
      targetId: resp.targetId() ?? "",
      assetHashes,
      references,
    }
  })
}

export function decodeMultipartUploadStatusResp(
  bytes: ArrayBuffer,
): MultipartUploadStatusWireResult {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.MultipartUploadStatusResp) {
      throw new Error("DTPC 响应类型不是 MultipartUploadStatusResp。")
    }
    const resp = env.multipartUploadStatusResp()
    if (!resp) {
      throw new Error("DTPC 分片上传状态响应缺少载荷。")
    }
    const uploadedPartNumbers: number[] = []
    for (let i = 0; i < resp.uploadedPartNumbersLength(); i += 1) {
      const n = resp.uploadedPartNumbers(i)
      if (typeof n === "number") uploadedPartNumbers.push(n)
    }
    const expMs = resp.expiresAtMs()
    return {
      uploadId: resp.uploadId() ?? "",
      ...(resp.filename() ? { filename: resp.filename() ?? undefined } : {}),
      ...(resp.mimeType() ? { mimeType: resp.mimeType() ?? undefined } : {}),
      totalBytes: Number(resp.totalBytes()),
      chunkBytes: resp.chunkBytes(),
      uploadedPartNumbers,
      uploadedBytes: Number(resp.uploadedBytes()),
      ...(expMs > 0n ? { expiresAt: isoFromMs(expMs) } : {}),
    }
  })
}

export function decodeAssetVersionList(bytes: ArrayBuffer): AssetVersionWireItem[] {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.AssetVersionList) {
      throw new Error("DTPC 响应类型不是 AssetVersionList。")
    }
    const list = env.assetVersionList()
    if (!list) return []
    const items: AssetVersionWireItem[] = []
    for (let i = 0; i < list.itemsLength(); i += 1) {
      const row = list.items(i)
      if (!row) continue
      items.push({
        id: row.id() ?? "",
        templateId: row.templateId() ?? "",
        versionNumber: row.versionNumber(),
        name: row.name() ?? "",
        category: (row.category() ?? "3d") as AssetCategory,
        ...(row.subCategory() ? { subCategory: row.subCategory() ?? undefined } : {}),
        ...(row.description() ? { description: row.description() ?? undefined } : {}),
        ...(row.thumbnailUrl() ? { thumbnailUrl: row.thumbnailUrl() ?? undefined } : {}),
        ...(row.changeNote() ? { changeNote: row.changeNote() ?? undefined } : {}),
        ...(row.createdBy() ? { createdBy: row.createdBy() ?? undefined } : {}),
        createdAt: isoFromMs(row.createdAtMs()),
        payloadByteLen: row.payloadByteLen(),
      })
    }
    return items
  })
}

export function decodeProjectHistoryList(bytes: ArrayBuffer): ProjectHistoryVersionItem[] {
  return decodeWithEnvelope(bytes, (env) => {
    if (env.kind() !== CatalogMessageKind.ProjectHistoryList) {
      throw new Error("DTPC 响应类型不是 ProjectHistoryList。")
    }
    const list = env.projectHistoryList()
    if (!list) return []
    const items: ProjectHistoryVersionItem[] = []
    for (let i = 0; i < list.itemsLength(); i += 1) {
      const row = list.items(i)
      if (!row) continue
      const restoreMs = Number(row.restoreTargetTimestampMs())
      const snapshotRaw = row.snapshotUrl()
      items.push({
        id: row.id() ?? "",
        projectId: row.projectId() ?? "",
        revision: row.revision() ?? "",
        snapshotUrl: snapshotRaw && snapshotRaw.trim().length > 0 ? snapshotRaw : null,
        action: row.action() === ProjectHistoryAction.Restore ? "restore" : "save",
        restoreTargetTimestampMs: Number.isFinite(restoreMs) && restoreMs > 0 ? restoreMs : null,
        createdAtMs: Number(row.createdAtMs()),
        isCurrent: row.isCurrent(),
      })
    }
    return items
  })
}
