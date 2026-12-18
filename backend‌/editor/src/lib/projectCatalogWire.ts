import { Builder, ByteBuffer } from "flatbuffers"
import {
  AssetFolderUpsertMsg,
  AssetTemplateUpsertMsg,
  CatalogField,
  CatalogMessageKind,
  CatalogValue,
  CatalogValueKind,
  ProjectCatalogEnvelope,
  ProjectEntryKind,
  ProjectExportReqMsg,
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
import { decodePublishedProject } from "@/lib/publishedProject"

export const DTPC_CONTENT_TYPE = "application/x-flatbuffers"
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
  const upsertOff = ProjectUpsertMsg.endProjectUpsertMsg(builder)

  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.ProjectUpsert)
  ProjectCatalogEnvelope.addProjectUpsert(builder, upsertOff)
  const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function decodeDtpcErrorMessage(bytes: ArrayBuffer): string | null {
  if (bytes.byteLength < 8) return null
  try {
    const bb = new ByteBuffer(new Uint8Array(bytes))
    if (!ProjectCatalogEnvelope.bufferHasIdentifier(bb)) return null
    const env = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(bb)
    if (env.kind() === CatalogMessageKind.Error) {
      return env.errorMessage() ?? null
    }
    return null
  } catch {
    return null
  }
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

function decodeWithEnvelope<T>(bytes: ArrayBuffer, fn: (env: ProjectCatalogEnvelope) => T): T {
  const env = readEnvelope(bytes)
  try {
    return fn(env)
  } catch (err) {
    if (err instanceof RangeError) {
      throw new Error("DTPC FlatBuffers 数据已截断或损坏。")
    }
    throw err
  }
}

export function decodeProjectList(bytes: ArrayBuffer): ProjectWithExtras[] {
  return decodeWithEnvelope(bytes, (env) => {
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
        const decoded = decodePublishedProject(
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
  })
}

export function decodeProjectDetail(bytes: ArrayBuffer): ProjectWithExtras {
  return decodeWithEnvelope(bytes, (env) => {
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
    const decoded = decodePublishedProject(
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
  })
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

export function decodeTemplateCatalog(bytes: ArrayBuffer): ProjectTemplate[] {
  return decodeWithEnvelope(bytes, (env) => {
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
        const decoded = decodePublishedProject(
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
  })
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
}): Uint8Array {
  const builder = new Builder(Math.max(512, input.dtpjBytes.byteLength + 128))
  const bytesOff = ProjectImportReqMsg.createDtpjBytesVector(builder, input.dtpjBytes)
  const nameOff = input.name?.trim() ? builder.createString(input.name.trim()) : 0

  ProjectImportReqMsg.startProjectImportReqMsg(builder)
  ProjectImportReqMsg.addDtpjBytes(builder, bytesOff)
  ProjectImportReqMsg.addRestoreDynamicSources(builder, input.restoreDynamicSources)
  if (nameOff) ProjectImportReqMsg.addName(builder, nameOff)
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
}): Uint8Array {
  const builder = new Builder(128)
  const projectIdOff = input.projectId ? builder.createString(input.projectId) : 0

  ProjectExportReqMsg.startProjectExportReqMsg(builder)
  if (projectIdOff) ProjectExportReqMsg.addProjectId(builder, projectIdOff)
  ProjectExportReqMsg.addConvertDynamicToStatic(builder, input.convertDynamicToStatic)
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
  return {
    id: item.id() ?? "",
    name: item.name() ?? "",
    parentId: item.parentId() ?? null,
    createdAt: isoFromMs(item.createdAtMs()),
    updatedAt: isoFromMs(item.updatedAtMs()),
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
