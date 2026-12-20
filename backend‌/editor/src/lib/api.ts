import { normalizeSceneCharts } from "@/lib/chartDocuments"
import type { EditorStateItem, InteractionRule } from "@/lib/editorTypes"
import {
  downloadProject,
  editorUrl,
  errorText,
  folderTrail,
  folderUrl,
  projectsApi as baseProjectsApi,
  publishedUrl,
  type Cuboid,
  type Project,
  type ProjectBoard,
  type ProjectTemplate,
  type Scene,
  type Vector,
} from "@/lib/projects"
import {
  DTDF_CONTENT_TYPE,
  clampDbPort,
  decodeDataParseResponse,
  decodeDataProxyResponse,
  decodeDbConnectResponse,
  decodeDbQueryResponse,
  decodeWebhookPollResponse,
  encodeDataParseRequest,
  encodeDataProxyRequest,
  encodeDbConnectRequest,
  encodeDbQueryRequest,
  encodeWebhookPollRequest,
  mapConnectorToDbKind,
  validateWebhookIdentifiers,
  type DataParseRequest,
  type DataParseResponse,
  type DataProxyAuth,
  type DataProxyRequest,
  type DataProxyResponse,
  type DbAuthModeType,
  type DbConnectRequestPayload,
  type DbConnectResponsePayload,
  type DbKindType,
  type DbQueryModeType,
  type DbQueryRequestPayload,
  type DbQueryResponsePayload,
  type DbTableInfoItem,
  type ParsedTable,
  type ParseFormat,
  type WebhookPollRequestPayload,
  type WebhookPollResponsePayload,
} from "@/lib/dataFeedWire"
import {
  DTPC_CONTENT_TYPE,
  decodeAssetFolderDetail,
  decodeAssetFolderList,
  decodeAssetGcResp,
  decodeAssetTemplateDetail,
  decodeAssetTemplateList,
  decodeAssetTrashList,
  decodeDtpcErrorMessage,
  decodeAssetReferencesResp,
  decodeAssetVersionList,
  decodeAuthSessionResp,
  decodeDtpcOk,
  decodeMultipartUploadStatusResp,
  decodeProjectDetail,
  decodeProjectExportResp,
  decodeProjectHistoryList,
  decodeProjectList,
  encodeAssetFolderUpsert,
  encodeAssetGcReq,
  encodeAssetTemplateUpsert,
  encodeAssetTrashActionReq,
  encodeAuthLoginReq,
  encodeAuthRegisterReq,
  encodeProjectExportReq,
  encodeProjectImportReq,
  encodeProjectTrashActionReq,
  encodeProjectUpsert,
  type AssetGcWireResult,
  type AssetProjectReference,
  type AssetReferencesWireResult,
  type AssetTrashListWireResult,
  type AssetVersionWireItem,
  type AuthSessionWireResult,
  type MultipartUploadStatusWireResult,
  type ProjectHistoryVersionItem,
} from "@/lib/projectCatalogWire"
export type { ProjectHistoryVersionItem }
import { authHeaders, clearAuthToken, loadAuthToken } from "@/lib/authSession"
import { loadAssetScope } from "@/lib/workspaceSettings"
import {
  FLATBUFFERS_CONTENT_TYPE,
  compilePublishedProject,
  compilePublishedProjectBytes,
  decodePublishedProject,
  type DeploymentSettingsConfig,
} from "@/lib/publishedProject"

export {
  downloadProject,
  editorUrl,
  errorText,
  folderTrail,
  folderUrl,
  publishedUrl,
  clampDbPort,
  mapConnectorToDbKind,
  validateWebhookIdentifiers,
  type Cuboid,
  type Project,
  type ProjectBoard,
  type ProjectTemplate,
  type Scene,
  type Vector,
  type DataProxyAuth,
  type ParseFormat,
  type DataProxyRequest,
  type ParsedTable,
  type DataProxyResponse,
  type DataParseRequest,
  type DataParseResponse,
  type DbAuthModeType,
  type DbConnectRequestPayload,
  type DbConnectResponsePayload,
  type DbKindType,
  type DbQueryModeType,
  type DbQueryRequestPayload,
  type DbQueryResponsePayload,
  type DbTableInfoItem,
  type WebhookPollRequestPayload,
  type WebhookPollResponsePayload,
  type DeploymentSettingsConfig,
}

export type ProjectVisitorConfig = {
  requirePassword?: boolean
  password?: string
  allowedIps?: string[]
  watermark?: string
  userList?: unknown[]
  roles?: unknown[]
  permissions?: Record<string, unknown>
  sso?: Record<string, unknown>
  [key: string]: unknown
}

export type ProjectParamItem = {
  key: string
  value: string
  type?: string
  description?: string
  [key: string]: unknown
}

export type ProjectDemoOrderConfig = {
  mode?: "manual" | "auto" | "sequence" | string
  boardIds?: string[]
  intervalSec?: number
  loop?: boolean
  [key: string]: unknown
}

export type ProjectOtherSettings = {
  title?: string
  favicon?: string
  theme?: "dark" | "light"
  resolution?: { width?: number; height?: number }
  autoSaveProject?: boolean
  autoSaveInterval?: number
  requestConcurrency?: number
  [key: string]: unknown
}

export type ConnectionHistoryEntry = {
  id: string
  connectorType: DataConnectorType
  alias?: string
  host: string
  port: number
  username: string
  password?: string
  database?: string
  schema?: string
  charset?: string
  ssl?: boolean
  trustServerCertificate?: boolean
  serverVersion?: string
  deployment?: string
  influxVersion?: string
  org?: string
  token?: string
  endpoint?: string
  bridgeUrl?: string
  updatedAt: string
}

export type ProjectPlanTier = "free" | "basic" | "pro" | "enterprise"

export type ProjectSettings = {
  visitorConfig?: ProjectVisitorConfig
  params?: ProjectParamItem[]
  projectParams?: Record<string, string>
  requestConcurrency?: number
  planTier?: ProjectPlanTier
  connectionHistory?: ConnectionHistoryEntry[]
  demoOrder?: ProjectDemoOrderConfig
  otherSettings?: ProjectOtherSettings
  dataSources?: DataSourceDef[]
  dataConditions?: DataConditionDef[]
  dataConditionFolders?: string[]
  interactions?: InteractionRule[]
  states?: EditorStateItem[]
  activeBoardId?: string
  deployment?: DeploymentSettingsConfig
  [key: string]: unknown
}

export type DataConnectorType =
  | "json"
  | "api"
  | "csv"
  | "excel"
  | "static"
  | "websocket"
  | "webhook"
  | "postmessage"
  | "mysql"
  | "postgresql"
  | "sqlserver"
  | "oracle"
  | "clickhouse"
  | "sqlite"
  | "mongodb"
  | "redis"
  | "elasticsearch"
  | "influxdb"
  | "tdengine"
  | "mqtt"
  | "kafka"
  | "graphql"
  | "odata"
  | "s3"
  | "oss"
  | "ftp"
  | "kingbase"
  | "dm"
  | "oceanbase"
  | (string & {})

export type DataColumnType = "string" | "number" | "date" | "array" | "boolean"

export type DataColumnSchema = {
  name: string
  originalName: string
  type: DataColumnType
  alias?: string
}

export type DataRefreshPolicy = {
  enabled?: boolean
  intervalSec?: number
  refreshOnMount?: boolean
  mode?: "follow_source" | "none" | "preset" | "custom"
  presetId?: string
  customSec?: number
}

export type DataTableFieldMapping = {
  name: string
  type: DataColumnType | (string & {})
  dataField: string
}

export type DataTableDef = {
  id: string
  name: string
  jsonPath?: string
  columns?: string[]
  rows?: Record<string, unknown>[]
  columnSchemas?: DataColumnSchema[]
  columnTypes?: Record<string, DataColumnType>
  refreshPolicy?: DataRefreshPolicy
  rowCarousel?: boolean
  sql?: string
  eventName?: string
  eventParams?: string
  maxRows?: number
  fieldMappings?: DataTableFieldMapping[]
  used?: boolean
}

export type DataJwtBearerAuth = {
  type: "jwt"
  addTo?: "header" | "query"
  queryParamName?: string
  headerPrefix?: string
  algorithm:
    | "HS256"
    | "HS384"
    | "HS512"
    | "RS256"
    | "RS384"
    | "RS512"
    | "PS256"
    | "PS384"
    | "PS512"
    | "ES256"
    | "ES384"
    | "ES512"
  secret: string
  secretBase64Encoded?: boolean
  payloadJson?: string
  headersJson?: string
}

export type DataOAuth1Auth = {
  type: "oauth1"
  addTo?: "header" | "query_or_body"
  signatureMethod:
    | "PLAINTEXT"
    | "HMAC-SHA1"
    | "HMAC-SHA256"
    | "HMAC-SHA512"
    | "RSA-SHA1"
    | "RSA-SHA256"
    | "RSA-SHA512"
  consumerKey: string
  consumerSecret: string
  accessToken?: string
  tokenSecret?: string
  realm?: string
  nonce?: string
  timestamp?: string
  version?: string
  callback?: string
  verifier?: string
  includeBodyHash?: boolean
}

export type DataSourceAuth = DataProxyAuth | DataJwtBearerAuth | DataOAuth1Auth

export type DataSourceDef = {
  id: string
  name: string
  type: "json" | "api" | "csv" | DataConnectorType
  connectorType?: DataConnectorType
  dataCategory?: "static" | "dynamic"
  planTier?: "free" | "basic"
  copyToProjectRoot?: boolean
  connectionHistoryId?: string
  lastImportedAt?: string
  filePath?: string
  unsaved?: boolean
  columnSchemas?: DataColumnSchema[]
  signingKey?: string
  bodyMode?: "none" | "form-data" | "x-www-form-urlencoded" | "raw"
  rawBodyFormat?: "Text" | "JSON" | "HTML" | "XML" | "JavaScript"
  endpoint: string
  refreshSec: number
  sampleJson: string
  updatedAt: string
  method?: string
  headers?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  auth?: DataSourceAuth
  preScript?: string
  postScript?: string
  variables?: Record<string, string>
  parseMode?: "auto" | "jsonPath"
  jsonPath?: string
  tables?: DataTableDef[]
  refreshPolicy?: DataRefreshPolicy
  config?: Record<string, unknown>
  _needsCredentials?: boolean
}

export type DataConditionRule = {
  id?: string
  sourceId?: string
  selector?: string
  index?: number
  field: string
  operator: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" | (string & {})
  value: string
}

export type DataConditionGroup = {
  id: string
  rules: DataConditionRule[]
}

export type DataConditionDef = {
  id: string
  name: string
  folder?: string
  field: string
  operator: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains"
  value: string
  groups?: DataConditionGroup[]
}

export type ProjectSaveExtras = {
  activeBoardId?: string
  dataSources?: DataSourceDef[]
  dataConditions?: DataConditionDef[]
  dataConditionFolders?: string[]
  interactions?: InteractionRule[]
  states?: EditorStateItem[]
  projectSettings?: ProjectSettings
  historySnapshotUrl?: string | null
  coverUrl?: string | null
}

export type ProjectWithExtras = Project & ProjectSaveExtras & {
  settings?: ProjectSettings | null
  deployment?: DeploymentSettingsConfig
}

export type ProjectCreateInput =
  | { kind: "folder"; name: string; folderId: string | null }
  | {
      kind: "project"
      name: string
      folderId: string | null
      templateId?: string
      scene?: Scene | null
      boards?: ProjectBoard[]
      settings?: ProjectSettings
    }

export type ProjectPatchInput = {
  name?: string
  folderId?: string | null
  tags?: string[]
  scene?: Scene | null
  boards?: ProjectBoard[]
  expectedRevision?: string | null
  settings?: ProjectSettings | null
  historySnapshotUrl?: string | null
  pinned?: boolean
  coverUrl?: string | null
}

export type SaveAsInput = {
  name: string
  folderId?: string | null
  boards?: ProjectBoard[]
  settings?: ProjectSettings | null
}

export type DeploymentManifest = {
  version: number
  projectId: string
  name: string
  exportedAt: string
  publishedSlug: string | null
  publishedRevision: string | null
  draftRevision: string | null
  settings: ProjectSettings | null
  boards: ProjectBoard[]
  deployment?: DeploymentSettingsConfig
}

export type ExportDeploymentInput = {
  name?: string
  boards?: ProjectBoard[]
  settings?: ProjectSettings
  deployment?: DeploymentSettingsConfig
}

export type AssetCategory =
  | "chart"
  | "text"
  | "media"
  | "control"
  | "map"
  | "3d"
  | "topology"
  | "suite"
  | "shape"

export type AssetFolder = {
  id: string
  name: string
  parentId: string | null
  createdAt: string
  updatedAt: string
  deletedAt?: string | null
  ownerScope?: string
}

export type CreateAssetFolderInput = {
  name: string
  parentId?: string | null
}

export type UpdateAssetFolderInput = {
  name?: string
  parentId?: string | null
}

export type AssetTemplate = {
  id: string
  folderId: string | null
  name: string
  category: AssetCategory
  subCategory: string | null
  presetId: string | null
  description: string | null
  thumbnailUrl: string | null
  payload: Record<string, unknown>
  createdAt: string
  updatedAt: string
  deletedAt?: string | null
  ownerScope?: string
}

export type CreateAssetTemplateInput = {
  name: string
  folderId?: string | null
  category: AssetCategory
  subCategory?: string
  presetId?: string
  description?: string
  thumbnailDataUrl?: string
  thumbnailUrl?: string
  payload: Record<string, unknown>
  changeNote?: string
}

export type UpdateAssetTemplateInput = {
  name?: string
  folderId?: string | null
  category?: AssetCategory
  subCategory?: string | null
  presetId?: string | null
  description?: string | null
  thumbnailDataUrl?: string
  thumbnailUrl?: string | null
  payload?: Record<string, unknown>
  changeNote?: string
}

function projectEndpoint(id: string) {
  return `/api/projects/${encodeURIComponent(id)}`
}

function extractSceneExtras(scene?: Scene | null): ProjectSaveExtras {
  if (!scene || typeof scene !== "object") return {}
  const record = scene as Record<string, unknown>
  return {
    ...(typeof record.activeBoardId === "string" && { activeBoardId: record.activeBoardId }),
    ...(Array.isArray(record.dataSources) && { dataSources: record.dataSources as DataSourceDef[] }),
    ...(Array.isArray(record.dataConditions) && {
      dataConditions: record.dataConditions as DataConditionDef[],
    }),
    ...(Array.isArray(record.interactions) && {
      interactions: record.interactions as InteractionRule[],
    }),
    ...(Array.isArray(record.states) && { states: record.states as EditorStateItem[] }),
    ...(record.projectSettings &&
    typeof record.projectSettings === "object" &&
    !Array.isArray(record.projectSettings)
      ? { projectSettings: record.projectSettings as ProjectSettings }
      : {}),
  }
}

export function normalizeProjectWithExtras(raw: ProjectWithExtras): ProjectWithExtras {
  const normalizedScene = raw.scene ? normalizeSceneCharts(raw.scene) : null
  const normalizedBoards = raw.boards?.map((board) => ({
    ...board,
    scene: normalizeSceneCharts(board.scene),
  }))
  const sceneExtras = extractSceneExtras(normalizedBoards?.[0]?.scene ?? normalizedScene)
  const baseSettings = raw.settings ?? raw.projectSettings ?? sceneExtras.projectSettings ?? null
  const deployment = raw.deployment ?? baseSettings?.deployment
  const settings: ProjectSettings | null = baseSettings
    ? deployment && !baseSettings.deployment
      ? { ...baseSettings, deployment }
      : baseSettings
    : deployment
      ? { deployment }
      : null
  return {
    ...raw,
    scene: normalizedScene,
    boards: normalizedBoards,
    settings,
    ...(deployment ? { deployment } : {}),
    activeBoardId: raw.activeBoardId ?? settings?.activeBoardId ?? sceneExtras.activeBoardId,
    dataSources: raw.dataSources ?? settings?.dataSources ?? sceneExtras.dataSources,
    dataConditions: raw.dataConditions ?? settings?.dataConditions ?? sceneExtras.dataConditions,
    interactions: raw.interactions ?? settings?.interactions ?? sceneExtras.interactions,
    states: raw.states ?? settings?.states ?? sceneExtras.states,
    projectSettings:
      raw.projectSettings
        ? deployment && !raw.projectSettings.deployment
          ? { ...raw.projectSettings, deployment }
          : raw.projectSettings
        : settings ?? undefined,
  }
}

class FbHttpError extends Error {
  status: number
  isProxyApiError: boolean

  constructor(message: string, status: number, isProxyApiError = false) {
    super(message)
    this.name = "FbHttpError"
    this.status = status
    this.isProxyApiError = isProxyApiError
  }
}

async function fbRequest(
  path: string,
  method = "GET",
  body?: Uint8Array | Blob,
  signal?: AbortSignal,
  extraHeaders?: HeadersInit,
  contentType = FLATBUFFERS_CONTENT_TYPE,
): Promise<ArrayBuffer> {
  const headers = new Headers(extraHeaders)
  if (body instanceof Blob) {
    headers.set("Content-Type", body.type || contentType)
  } else if (body !== undefined) {
    headers.set("Content-Type", contentType)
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
      throw new FbHttpError("提交的数据超过服务器限制。", response.status, true)
    }
    const respType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim()
    if (respType === DTPC_CONTENT_TYPE) {
      const msg = decodeDtpcErrorMessage(await response.arrayBuffer())
      throw new FbHttpError(msg ?? `请求失败（${response.status}）`, response.status, true)
    }
    const text = await response.text().catch(() => "")
    throw new FbHttpError(text.trim() || `请求失败（${response.status}）`, response.status, false)
  }

  return response.status === 204 ? new ArrayBuffer(0) : response.arrayBuffer()
}

function buildDtpjDraftBytes(
  id: string,
  name: string,
  input: {
    scene?: Scene | null
    boards?: ProjectBoard[]
    settings?: ProjectSettings | null
    expectedRevision?: string | null
    deployment?: DeploymentSettingsConfig
  },
): Uint8Array | undefined {
  const effectiveDeployment = input.deployment ?? input.settings?.deployment
  if (!input.boards?.length && !input.scene && !input.settings && !effectiveDeployment) {
    return undefined
  }
  return compilePublishedProjectBytes({
    id,
    name: name.trim() || "未命名项目",
    kind: "project",
    folderId: null,
    tags: [],
    templateId: null,
    scene: input.scene ?? null,
    boards: input.boards,
    draftRevision: input.expectedRevision ?? null,
    publishedHash: null,
    createdAt: "",
    updatedAt: "",
    publishedSlug: null,
    settings: input.settings ?? undefined,
    projectSettings: input.settings ?? undefined,
    ...(input.settings?.activeBoardId ? { activeBoardId: input.settings.activeBoardId } : {}),
    ...(input.settings?.dataSources ? { dataSources: input.settings.dataSources } : {}),
    ...(input.settings?.dataConditions ? { dataConditions: input.settings.dataConditions } : {}),
    ...(input.settings?.interactions ? { interactions: input.settings.interactions } : {}),
    ...(input.settings?.states ? { states: input.settings.states } : {}),
    ...(effectiveDeployment ? { deployment: effectiveDeployment } : {}),
    mode: "editor",
  })
}

function decodedDtpjToDeploymentManifest(id: string, buf: ArrayBuffer): DeploymentManifest {
  const decoded = decodePublishedProject(buf)
  return {
    version: 1,
    projectId: decoded.projectId || id,
    name: decoded.name,
    exportedAt: decoded.exportedAtMs
      ? new Date(decoded.exportedAtMs).toISOString()
      : new Date().toISOString(),
    publishedSlug: decoded.publishedSlug ?? null,
    publishedRevision: decoded.publishedRevision ?? null,
    draftRevision: null,
    settings: decoded.projectSettings ?? null,
    boards: decoded.boards ?? [],
    ...(decoded.deployment ? { deployment: decoded.deployment } : {}),
  }
}

export function downloadDtpjBytes(bytes: Uint8Array, filename = "project.dtpj") {
  const safeName = filename.trim().replace(/[\\/:*?"<>|]/g, "-") || "project.dtpj"
  const finalName = safeName.toLowerCase().endsWith(".dtpj") ? safeName : `${safeName}.dtpj`
  const payload =
    bytes.buffer instanceof ArrayBuffer
      ? (bytes as Uint8Array<ArrayBuffer>)
      : new Uint8Array(bytes)
  const file = new Blob([payload], { type: FLATBUFFERS_CONTENT_TYPE })
  const url = URL.createObjectURL(file)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = finalName
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const projectsApi = {
  templates: (signal?: AbortSignal) => baseProjectsApi.templates(signal),
  list: (signal?: AbortSignal) =>
    fbRequest("/api/projects", "GET", undefined, signal).then((buf) =>
      decodeProjectList(buf).map(normalizeProjectWithExtras),
    ),
  trash: (signal?: AbortSignal) =>
    fbRequest("/api/projects/trash", "GET", undefined, signal).then((buf) =>
      decodeProjectList(buf).map(normalizeProjectWithExtras),
    ),
  restore: (id: string) =>
    fbRequest(`${projectEndpoint(id)}/restore`, "POST").then((buf) =>
      normalizeProjectWithExtras(decodeProjectDetail(buf)),
    ),
  purge: (id: string) =>
    fbRequest(`${projectEndpoint(id)}/purge`, "DELETE").then(() => undefined),
  emptyTrash: () =>
    fbRequest(
      "/api/projects/trash/empty",
      "POST",
      encodeProjectTrashActionReq({ action: "empty_trash" }),
      undefined,
      undefined,
      DTPC_CONTENT_TYPE,
    ).then((buf) => decodeDtpcOk(buf)),
  exportDtpj: async (
    id: string,
    options?: {
      convertDynamicToStatic?: boolean
      filename?: string
      dtpjSnapshot?: Uint8Array
    },
  ) => {
    const buf = await fbRequest(
      `${projectEndpoint(id)}/export-dtpj`,
      "POST",
      encodeProjectExportReq({
        projectId: id,
        convertDynamicToStatic: Boolean(options?.convertDynamicToStatic),
        ...(options?.dtpjSnapshot ? { dtpjSnapshot: options.dtpjSnapshot } : {}),
      }),
      undefined,
      undefined,
      DTPC_CONTENT_TYPE,
    )
    const { dtpjBytes, filename } = decodeProjectExportResp(buf)
    const chosenName = options?.filename?.trim() ? options.filename.trim() : filename
    downloadDtpjBytes(dtpjBytes, chosenName)
    return { dtpjBytes, filename: chosenName }
  },
  importDtpj: (
    dtpjBytes: Uint8Array,
    options?: { restoreDynamicSources?: boolean; name?: string; folderId?: string | null },
  ) =>
    fbRequest(
      "/api/projects/import-dtpj",
      "POST",
      encodeProjectImportReq({
        dtpjBytes,
        restoreDynamicSources: options?.restoreDynamicSources ?? true,
        name: options?.name,
        ...(options?.folderId ? { folderId: options.folderId } : {}),
      }),
      undefined,
      undefined,
      DTPC_CONTENT_TYPE,
    ).then((buf) => normalizeProjectWithExtras(decodeProjectDetail(buf))),
  get: (id: string, signal?: AbortSignal) =>
    fbRequest(projectEndpoint(id), "GET", undefined, signal).then((buf) =>
      normalizeProjectWithExtras(decodeProjectDetail(buf)),
    ),
  create: (input: ProjectCreateInput) => {
    const dtpjSnapshot =
      input.kind === "project"
        ? buildDtpjDraftBytes("00000000-0000-4000-8000-000000000000", input.name, {
            scene: input.scene,
            boards: input.boards,
            settings: input.settings,
            deployment: input.settings?.deployment,
          })
        : undefined
    return fbRequest(
      "/api/projects",
      "POST",
      encodeProjectUpsert({
        name: input.name,
        kind: input.kind,
        folderId: input.folderId,
        ...(input.kind === "project" && input.templateId ? { templateId: input.templateId } : {}),
        ...(dtpjSnapshot ? { dtpjSnapshot } : {}),
      }),
      undefined,
      undefined,
      DTPC_CONTENT_TYPE,
    ).then((buf) => normalizeProjectWithExtras(decodeProjectDetail(buf)))
  },
  update: (id: string, input: ProjectPatchInput) => {
    const dtpjSnapshot = buildDtpjDraftBytes(id, input.name ?? "未命名项目", {
      scene: input.scene,
      boards: input.boards,
      settings: input.settings,
      expectedRevision: input.expectedRevision,
      deployment: input.settings?.deployment,
    })
    return fbRequest(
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
      undefined,
      undefined,
      DTPC_CONTENT_TYPE,
    ).then((buf) => normalizeProjectWithExtras(decodeProjectDetail(buf)))
  },
  rename: (id: string, name: string) =>
    fbRequest(
      projectEndpoint(id),
      "PATCH",
      encodeProjectUpsert({ name: name.trim() }),
      undefined,
      undefined,
      DTPC_CONTENT_TYPE,
    ).then((buf) => normalizeProjectWithExtras(decodeProjectDetail(buf))),
  updateSettings: async (id: string, settings: ProjectSettings) => {
    const current = await projectsApi.get(id)
    return projectsApi.update(id, {
      name: current.name,
      boards: current.boards,
      scene: current.scene,
      settings,
      expectedRevision: current.draftRevision,
    })
  },
  uploadAsset: (
    blob: Blob,
    filename?: string,
    options?: import("@/lib/projects").AssetUploadOptions,
  ) => baseProjectsApi.uploadAsset(blob, filename, options),
  listHistory: (id: string, signal?: AbortSignal): Promise<ProjectHistoryVersionItem[]> =>
    fbRequest(`${projectEndpoint(id)}/history`, "GET", undefined, signal).then((buf) =>
      decodeProjectHistoryList(buf),
    ),
  getHistoryVersion: (id: string, versionId: string, signal?: AbortSignal) =>
    fbRequest(
      `${projectEndpoint(id)}/history/${encodeURIComponent(versionId)}`,
      "GET",
      undefined,
      signal,
    ).then((buf) => normalizeProjectWithExtras(decodeProjectDetail(buf))),
  restoreHistoryVersion: (id: string, versionId: string) =>
    fbRequest(
      `${projectEndpoint(id)}/history/${encodeURIComponent(versionId)}/restore`,
      "POST",
    ).then((buf) => normalizeProjectWithExtras(decodeProjectDetail(buf))),
  remove: (id: string) => baseProjectsApi.remove(id),
  duplicate: (id: string) =>
    fbRequest(`${projectEndpoint(id)}/duplicate`, "POST").then((buf) =>
      normalizeProjectWithExtras(decodeProjectDetail(buf)),
    ),
  saveAs: (id: string, input: SaveAsInput) => {
    const dtpjSnapshot = buildDtpjDraftBytes(id, input.name, {
      boards: input.boards,
      settings: input.settings,
      deployment: input.settings?.deployment,
    })
    return fbRequest(
      `${projectEndpoint(id)}/save-as`,
      "POST",
      encodeProjectUpsert({
        name: input.name,
        ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
        ...(dtpjSnapshot ? { dtpjSnapshot } : {}),
      }),
      undefined,
      undefined,
      DTPC_CONTENT_TYPE,
    ).then((buf) => normalizeProjectWithExtras(decodeProjectDetail(buf)))
  },
  publish: (id: string, snapshot: Blob, expectedHash: string | null) =>
    fbRequest(`${projectEndpoint(id)}/publish`, "POST", snapshot, undefined, {
      "X-Expected-Published-Hash": expectedHash ?? "none",
    }).then((buf) => normalizeProjectWithExtras(decodeProjectDetail(buf))),
  getDeployment: (id: string, signal?: AbortSignal) =>
    fbRequest(`${projectEndpoint(id)}/deployment`, "GET", undefined, signal).then((buf) =>
      decodedDtpjToDeploymentManifest(id, buf),
    ),
  exportDeployment: (id: string, input?: ExportDeploymentInput) => {
    const payloadBytes =
      input?.boards?.length || input?.settings || input?.deployment
        ? compilePublishedProjectBytes({
            id,
            name: input.name ?? "未命名项目",
            kind: "project",
            folderId: null,
            tags: [],
            templateId: null,
            scene: null,
            boards: input.boards,
            draftRevision: null,
            publishedHash: null,
            createdAt: "",
            updatedAt: "",
            publishedSlug: null,
            settings: input.settings,
            projectSettings: input.settings,
            ...(input.deployment ? { deployment: input.deployment } : {}),
            mode: "published",
            exportedAtMs: Date.now(),
          })
        : undefined
    return fbRequest(`${projectEndpoint(id)}/deployment`, "POST", payloadBytes).then((buf) =>
      decodedDtpjToDeploymentManifest(id, buf),
    )
  },
  downloadDeploymentFile: async (id: string, input?: ExportDeploymentInput) => {
    const effectiveDeployment =
      input?.deployment ?? input?.settings?.deployment
    const payloadBytes =
      input?.boards?.length || input?.settings || effectiveDeployment
        ? compilePublishedProjectBytes({
            id,
            name: input?.name ?? "未命名项目",
            kind: "project",
            folderId: null,
            tags: [],
            templateId: null,
            scene: null,
            boards: input?.boards,
            draftRevision: null,
            publishedHash: null,
            createdAt: "",
            updatedAt: "",
            publishedSlug: null,
            settings: input?.settings,
            projectSettings: input?.settings,
            ...(effectiveDeployment ? { deployment: effectiveDeployment } : {}),
            mode: "published",
            exportedAtMs: Date.now(),
          })
        : undefined
    const buf = await fbRequest(`${projectEndpoint(id)}/deployment`, "POST", payloadBytes)
    const manifest = decodedDtpjToDeploymentManifest(id, buf)
    const file = new Blob([buf], { type: FLATBUFFERS_CONTENT_TYPE })
    const url = URL.createObjectURL(file)
    const anchor = document.createElement("a")
    anchor.href = url
    const safeName = (manifest.name || "project").replace(/[\\/:*?"<>|]/g, "-")
    anchor.download = `${safeName}-deploy.dtpj`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    return manifest
  },
  publishWebLink: async (
    id: string,
    project: ProjectWithExtras,
    expectedHash: string | null,
  ) => {
    const deployment =
      project.deployment ?? project.projectSettings?.deployment ?? project.settings?.deployment
    const snapshot = compilePublishedProject({
      ...project,
      ...(deployment ? { deployment } : {}),
    })
    const buf = await fbRequest(`${projectEndpoint(id)}/publish`, "POST", snapshot, undefined, {
      "X-Expected-Published-Hash": expectedHash ?? "none",
    })
    const published = normalizeProjectWithExtras(decodeProjectDetail(buf))
    return {
      project: published,
      url: published.publishedSlug ? publishedUrl(published.publishedSlug) : "",
    }
  },
}

export const projectSettingsApi = {
  update: (id: string, settings: ProjectSettings) => projectsApi.updateSettings(id, settings),
}

export const deploymentApi = {
  get: (id: string, signal?: AbortSignal) => projectsApi.getDeployment(id, signal),
  export: (id: string, input?: ExportDeploymentInput) => projectsApi.exportDeployment(id, input),
  download: (id: string, input?: ExportDeploymentInput) =>
    projectsApi.downloadDeploymentFile(id, input),
}

export const dataProxyApi = {
  execute: (input: DataProxyRequest, signal?: AbortSignal) =>
    fbRequest(
      "/api/data-proxy",
      "POST",
      encodeDataProxyRequest(input),
      signal,
      undefined,
      DTDF_CONTENT_TYPE,
    ).then((buf) => decodeDataProxyResponse(new Uint8Array(buf))),
}

export const dataParseApi = {
  parse: (input: DataParseRequest, signal?: AbortSignal) =>
    fbRequest(
      "/api/data-parse",
      "POST",
      encodeDataParseRequest(input),
      signal,
      undefined,
      DTDF_CONTENT_TYPE,
    ).then((buf) => decodeDataParseResponse(new Uint8Array(buf))),
}

export const dataDbApi = {
  connect: (input: DbConnectRequestPayload, signal?: AbortSignal) =>
    fbRequest(
      "/api/data-db/connect",
      "POST",
      encodeDbConnectRequest(input),
      signal,
      undefined,
      DTDF_CONTENT_TYPE,
    ).then((buf) => decodeDbConnectResponse(new Uint8Array(buf))),
  query: (input: DbQueryRequestPayload, signal?: AbortSignal) =>
    fbRequest(
      "/api/data-db/query",
      "POST",
      encodeDbQueryRequest(input),
      signal,
      undefined,
      DTDF_CONTENT_TYPE,
    ).then((buf) => decodeDbQueryResponse(new Uint8Array(buf))),
}

export const dataWebhookApi = {
  poll: (input: WebhookPollRequestPayload, signal?: AbortSignal) => {
    const check = validateWebhookIdentifiers(input.projectId, input.channel)
    if (!check.ok) return Promise.reject(new Error(check.error))
    return fbRequest(
      "/api/data-webhook/poll",
      "POST",
      encodeWebhookPollRequest({
        ...input,
        projectId: check.projectId,
        channel: check.channel,
      }),
      signal,
      undefined,
      DTDF_CONTENT_TYPE,
    ).then((buf) => decodeWebhookPollResponse(new Uint8Array(buf)))
  },
  getData: (
    projectId: string,
    channel: string,
    options?: { clear?: boolean; maxRows?: number },
    signal?: AbortSignal,
  ) => {
    const check = validateWebhookIdentifiers(projectId, channel)
    if (!check.ok) return Promise.reject(new Error(check.error))
    const params = new URLSearchParams()
    if (options?.clear !== undefined) params.set("clear", String(options.clear))
    if (options?.maxRows !== undefined) {
      params.set("max_rows", String(Math.max(1, Math.trunc(options.maxRows))))
    }
    const qs = params.toString()
    return fbRequest(
      `/api/webhooks/${encodeURIComponent(check.projectId)}/${encodeURIComponent(check.channel)}/data${qs ? `?${qs}` : ""}`,
      "GET",
      undefined,
      signal,
    ).then((buf) => decodeWebhookPollResponse(new Uint8Array(buf)))
  },
  buildIngestUrl: (projectId: string, channel: string, origin?: string) => {
    const trimmedOrigin = origin?.trim().replace(/\/+$/, "") ?? ""
    const path = `/api/webhooks/${encodeURIComponent(projectId.trim())}/${encodeURIComponent(channel.trim())}`
    return trimmedOrigin ? `${trimmedOrigin}${path}` : path
  },
}

function assetScopeHeaders(): HeadersInit {
  if (loadAuthToken()) {
    return authHeaders()
  }
  return { "X-Workspace-Scope": loadAssetScope() }
}

export type {
  AssetProjectReference,
  AssetReferencesWireResult,
  AssetVersionWireItem,
  AuthSessionWireResult,
  MultipartUploadStatusWireResult,
}

export const authApi = {
  session: (signal?: AbortSignal): Promise<AuthSessionWireResult> =>
    fbRequest("/api/auth/session", "GET", undefined, signal, assetScopeHeaders()).then(
      decodeAuthSessionResp,
    ),
  register: (input: {
    username: string
    password: string
    displayName?: string
    tenantId?: string
  }): Promise<AuthSessionWireResult> =>
    fbRequest(
      "/api/auth/register",
      "POST",
      encodeAuthRegisterReq(input),
      undefined,
      undefined,
      DTPC_CONTENT_TYPE,
    ).then(decodeAuthSessionResp),
  login: (input: { username: string; password: string }): Promise<AuthSessionWireResult> =>
    fbRequest(
      "/api/auth/login",
      "POST",
      encodeAuthLoginReq(input),
      undefined,
      undefined,
      DTPC_CONTENT_TYPE,
    ).then(decodeAuthSessionResp),
  logout: async (): Promise<void> => {
    try {
      await fbRequest("/api/auth/logout", "POST")
    } finally {
      clearAuthToken()
    }
  },
}

export const assetVersionsApi = {
  list: (templateId: string, signal?: AbortSignal): Promise<AssetVersionWireItem[]> =>
    fbRequest(
      `/api/assets/templates/${encodeURIComponent(templateId)}/versions`,
      "GET",
      undefined,
      signal,
      assetScopeHeaders(),
    ).then(decodeAssetVersionList),
  restore: (templateId: string, versionId: string): Promise<AssetTemplate> =>
    fbRequest(
      `/api/assets/templates/${encodeURIComponent(templateId)}/versions/${encodeURIComponent(versionId)}/restore`,
      "POST",
      undefined,
      undefined,
      assetScopeHeaders(),
    ).then(decodeAssetTemplateDetail),
}

export const assetReferencesApi = {
  template: (templateId: string, signal?: AbortSignal): Promise<AssetReferencesWireResult> =>
    fbRequest(
      `/api/assets/templates/${encodeURIComponent(templateId)}/references`,
      "GET",
      undefined,
      signal,
      assetScopeHeaders(),
    ).then(decodeAssetReferencesResp),
  folder: (folderId: string, signal?: AbortSignal): Promise<AssetReferencesWireResult> =>
    fbRequest(
      `/api/assets/folders/${encodeURIComponent(folderId)}/references`,
      "GET",
      undefined,
      signal,
      assetScopeHeaders(),
    ).then(decodeAssetReferencesResp),
}

export const multipartUploadsApi = {
  status: (uploadId: string, signal?: AbortSignal): Promise<MultipartUploadStatusWireResult> =>
    fbRequest(
      `/api/project-assets/uploads/${encodeURIComponent(uploadId)}`,
      "GET",
      undefined,
      signal,
    ).then(decodeMultipartUploadStatusResp),
  abort: (uploadId: string): Promise<void> =>
    fbRequest(
      `/api/project-assets/uploads/${encodeURIComponent(uploadId)}`,
      "DELETE",
    ).then(() => undefined),
}

export const assetTemplatesApi = {
  list: (query?: { folderId?: string; category?: string; q?: string }, signal?: AbortSignal) => {
    const params = new URLSearchParams()
    if (query?.folderId) params.set("folderId", query.folderId)
    if (query?.category) params.set("category", query.category)
    if (query?.q) params.set("q", query.q)
    const qs = params.toString()
    return fbRequest(
      `/api/assets/templates${qs ? `?${qs}` : ""}`,
      "GET",
      undefined,
      signal,
      assetScopeHeaders(),
    ).then(decodeAssetTemplateList)
  },
  create: (input: CreateAssetTemplateInput) =>
    fbRequest(
      "/api/assets/templates",
      "POST",
      encodeAssetTemplateUpsert(input),
      undefined,
      assetScopeHeaders(),
      DTPC_CONTENT_TYPE,
    ).then(decodeAssetTemplateDetail),
  update: (id: string, input: UpdateAssetTemplateInput) =>
    fbRequest(
      `/api/assets/templates/${encodeURIComponent(id)}`,
      "PATCH",
      encodeAssetTemplateUpsert(input),
      undefined,
      assetScopeHeaders(),
      DTPC_CONTENT_TYPE,
    ).then(decodeAssetTemplateDetail),
  remove: (id: string) =>
    fbRequest(
      `/api/assets/templates/${encodeURIComponent(id)}`,
      "DELETE",
      undefined,
      undefined,
      assetScopeHeaders(),
    ).then(() => undefined),
}

export const assetFoldersApi = {
  list: (signal?: AbortSignal) =>
    fbRequest("/api/assets/folders", "GET", undefined, signal, assetScopeHeaders()).then(
      decodeAssetFolderList,
    ),
  create: (input: CreateAssetFolderInput) =>
    fbRequest(
      "/api/assets/folders",
      "POST",
      encodeAssetFolderUpsert(input),
      undefined,
      assetScopeHeaders(),
      DTPC_CONTENT_TYPE,
    ).then(decodeAssetFolderDetail),
  update: (id: string, input: UpdateAssetFolderInput) =>
    fbRequest(
      `/api/assets/folders/${encodeURIComponent(id)}`,
      "PATCH",
      encodeAssetFolderUpsert(input),
      undefined,
      assetScopeHeaders(),
      DTPC_CONTENT_TYPE,
    ).then(decodeAssetFolderDetail),
  remove: (id: string) =>
    fbRequest(
      `/api/assets/folders/${encodeURIComponent(id)}`,
      "DELETE",
      undefined,
      undefined,
      assetScopeHeaders(),
    ).then(() => undefined),
}

export const assetTrashApi = {
  list: (signal?: AbortSignal): Promise<AssetTrashListWireResult> =>
    fbRequest("/api/assets/trash", "GET", undefined, signal, assetScopeHeaders()).then(
      decodeAssetTrashList,
    ),
  restoreTemplate: (id: string) =>
    fbRequest(
      `/api/assets/templates/${encodeURIComponent(id)}/restore`,
      "POST",
      undefined,
      undefined,
      assetScopeHeaders(),
    ).then(decodeAssetTemplateDetail),
  purgeTemplate: (id: string) =>
    fbRequest(
      `/api/assets/templates/${encodeURIComponent(id)}/purge`,
      "DELETE",
      undefined,
      undefined,
      assetScopeHeaders(),
    ).then(() => undefined),
  restoreFolder: (id: string) =>
    fbRequest(
      `/api/assets/folders/${encodeURIComponent(id)}/restore`,
      "POST",
      undefined,
      undefined,
      assetScopeHeaders(),
    ).then(decodeAssetFolderDetail),
  purgeFolder: (id: string) =>
    fbRequest(
      `/api/assets/folders/${encodeURIComponent(id)}/purge`,
      "DELETE",
      undefined,
      undefined,
      assetScopeHeaders(),
    ).then(() => undefined),
  emptyTrash: () =>
    fbRequest(
      "/api/assets/trash/empty",
      "POST",
      encodeAssetTrashActionReq({ action: "empty_trash" }),
      undefined,
      assetScopeHeaders(),
      DTPC_CONTENT_TYPE,
    ).then((buf) => decodeDtpcOk(buf)),
}

export const assetGcApi = {
  run: (input: { dryRun: boolean; minAgeSeconds?: number }): Promise<AssetGcWireResult> =>
    fbRequest(
      "/api/assets/gc",
      "POST",
      encodeAssetGcReq(input),
      undefined,
      undefined,
      DTPC_CONTENT_TYPE,
    ).then(decodeAssetGcResp),
}

// ---------------------------------------------------------------------------
// Data Conditions (`数据条件`), Condition Folders (`条件分组`) & States (`看板/组件状态`) APIs
// ---------------------------------------------------------------------------

export type ShanhaibiConditionGroupItem = {
  uid: string
  name: string
}

export type ShanhaibiConditionRuleView = {
  sourceId?: string
  field?: string
  selector?: string
  index?: number
  func?: string
  args?: string
}

export type ShanhaibiConditionView = {
  uid: string
  name: string
  groupId?: string
  rules: ShanhaibiConditionRuleView[][]
}

export type DataSourceTableSummary = {
  sourceId: string
  sourceName: string
  tableId: string
  tableName: string
  columns: string[]
  rowCount: number
}

export type ProjectDataConditionsResponse = {
  ok: boolean
  message?: string
  projectId: string
  draftRevision?: string | null
  dataConditionFolders: string[]
  dataConditionGroups: ShanhaibiConditionGroupItem[]
  dataConditions: DataConditionDef[]
  shanhaibiConditions: ShanhaibiConditionView[]
  projectParams: ProjectParamItem[]
  dataSourceTables: DataSourceTableSummary[]
}

export type ProjectConditionMutationResponse = {
  ok: boolean
  message: string
  projectId: string
  draftRevision: string
  condition?: DataConditionDef
  folder?: string
  dataConditionFolders: string[]
  dataConditionGroups: ShanhaibiConditionGroupItem[]
  dataConditions: DataConditionDef[]
}

export type EvaluateConditionResponse = {
  ok: boolean
  conditionId: string
  matched: boolean
  matchedRowIndices: number[]
  groupResults: Array<{
    groupId: string
    matched: boolean
    ruleResults: Array<{ ruleId: string; matched: boolean }>
  }>
}

export type ProjectStateConfigDto = {
  showAdvanced?: boolean
  followBoardStateId?: string
  autoSwitchMode?: string
  conditionId?: string
  useCurrentConditionField?: boolean
  fieldName?: string
  conditionOperator?: string
  fieldValue?: string
  locked?: boolean
}

export type ShanhaibiStateView = {
  uid: string
  name: string
  followBoardStates: string[]
  followDataConditionStates: string[]
  useCurrentDataConditionField: boolean
  dataConditionFunc: string
  dataConditionValue?: string
}

export type LayerStatesSummary = {
  boardId: string
  layerId: string
  layerName: string
  activeStateId: string
  states: EditorStateItem[]
  stateConfigs: Record<string, ProjectStateConfigDto>
  shanhaibiStates: ShanhaibiStateView[]
}

export type ProjectStatesResponse = {
  ok: boolean
  projectId: string
  draftRevision?: string | null
  boardStates: EditorStateItem[]
  boardStateConfigs: Record<string, ProjectStateConfigDto>
  boardStateOverrides: Record<string, unknown>
  shanhaibiBoardStates: ShanhaibiStateView[]
  componentStates: LayerStatesSummary[]
}

export type CommitStatesResponse = {
  ok: boolean
  message: string
  projectId: string
  draftRevision: string
  scope: "board" | "component"
  activeStateId: string
  states: EditorStateItem[]
  stateConfigs: Record<string, ProjectStateConfigDto>
  shanhaibiStates: ShanhaibiStateView[]
}

export type ResolveStatesResponse = {
  ok: boolean
  boardStateId: string
  effectiveStateId: string
  matchedBy: string
  matchedConditionId?: string
}

async function jsonApiRequest<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const headers = new Headers()
  headers.set("Accept", "application/json")
  if (body !== undefined) {
    headers.set("Content-Type", "application/json")
  }
  const response = await fetch(path, {
    method,
    signal,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    const respType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim()
    if (respType === DTPC_CONTENT_TYPE) {
      const msg = decodeDtpcErrorMessage(await response.arrayBuffer())
      throw new FbHttpError(msg ?? `请求失败（${response.status}）`, response.status, true)
    }
    const text = await response.text().catch(() => "")
    throw new FbHttpError(text.trim() || `请求失败（${response.status}）`, response.status, false)
  }
  return (await response.json()) as T
}

export const dataConditionsApi = {
  list: (
    projectId: string,
    query?: { keyword?: string; folder?: string },
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams()
    if (query?.keyword) params.set("keyword", query.keyword)
    if (query?.folder) params.set("folder", query.folder)
    const qs = params.toString()
    return jsonApiRequest<ProjectDataConditionsResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-conditions${qs ? `?${qs}` : ""}`,
      "GET",
      undefined,
      signal,
    )
  },
  replace: (
    projectId: string,
    payload: {
      expectedRevision?: string | null
      dataConditions: DataConditionDef[]
      dataConditionFolders?: string[]
      dataConditionGroups?: ShanhaibiConditionGroupItem[]
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<ProjectDataConditionsResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-conditions`,
      "PUT",
      {
        ...(payload.expectedRevision ? { expectedRevision: payload.expectedRevision } : {}),
        dataConditions: payload.dataConditions,
        ...(payload.dataConditionFolders !== undefined
          ? { dataConditionFolders: payload.dataConditionFolders }
          : {}),
        ...(payload.dataConditionGroups !== undefined
          ? { dataConditionGroups: payload.dataConditionGroups }
          : {}),
      },
      signal,
    ),
  create: (
    projectId: string,
    payload: {
      expectedRevision?: string | null
      id?: string
      name?: string
      folder?: string
      groupId?: string
      groups?: DataConditionDef["groups"]
    } = {},
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<ProjectConditionMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-conditions`,
      "POST",
      payload,
      signal,
    ),
  update: (
    projectId: string,
    conditionId: string,
    payload: {
      expectedRevision?: string | null
      name?: string
      folder?: string
      groups?: DataConditionDef["groups"]
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<ProjectConditionMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-conditions/${encodeURIComponent(conditionId)}`,
      "PATCH",
      payload,
      signal,
    ),
  remove: (
    projectId: string,
    conditionId: string,
    expectedRevision?: string | null,
    signal?: AbortSignal,
  ) => {
    const qs = expectedRevision
      ? `?expectedRevision=${encodeURIComponent(expectedRevision)}`
      : ""
    return jsonApiRequest<ProjectConditionMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-conditions/${encodeURIComponent(conditionId)}${qs}`,
      "DELETE",
      undefined,
      signal,
    )
  },
  duplicate: (
    projectId: string,
    conditionId: string,
    expectedRevision?: string | null,
    signal?: AbortSignal,
  ) => {
    const qs = expectedRevision
      ? `?expectedRevision=${encodeURIComponent(expectedRevision)}`
      : ""
    return jsonApiRequest<ProjectConditionMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-conditions/${encodeURIComponent(conditionId)}/duplicate${qs}`,
      "POST",
      undefined,
      signal,
    )
  },
  createFolder: (
    projectId: string,
    payload: { name?: string; expectedRevision?: string | null } = {},
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<ProjectConditionMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-condition-folders`,
      "POST",
      payload,
      signal,
    ),
  renameFolder: (
    projectId: string,
    oldFolderName: string,
    payload: { name: string; expectedRevision?: string | null },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<ProjectConditionMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-condition-folders/${encodeURIComponent(oldFolderName)}`,
      "PATCH",
      payload,
      signal,
    ),
  deleteFolder: (
    projectId: string,
    folderName: string,
    expectedRevision?: string | null,
    signal?: AbortSignal,
  ) => {
    const qs = expectedRevision
      ? `?expectedRevision=${encodeURIComponent(expectedRevision)}`
      : ""
    return jsonApiRequest<ProjectConditionMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-condition-folders/${encodeURIComponent(folderName)}${qs}`,
      "DELETE",
      undefined,
      signal,
    )
  },
  evaluate: (
    projectId: string,
    payload: {
      conditionId?: string
      condition?: DataConditionDef
      rows?: Record<string, unknown>[]
      currentSourceId?: string
      paramOverrides?: Record<string, unknown>
      sourceTables?: Record<string, Record<string, unknown>[]>
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<EvaluateConditionResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-conditions/evaluate`,
      "POST",
      payload,
      signal,
    ),
}

export const projectStatesApi = {
  get: (
    projectId: string,
    query?: { boardId?: string; layerId?: string },
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams()
    if (query?.boardId) params.set("boardId", query.boardId)
    if (query?.layerId) params.set("layerId", query.layerId)
    const qs = params.toString()
    return jsonApiRequest<ProjectStatesResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/states${qs ? `?${qs}` : ""}`,
      "GET",
      undefined,
      signal,
    )
  },
  commit: (
    projectId: string,
    payload: {
      scope: "board" | "component"
      boardId?: string
      layerId?: string
      expectedRevision?: string | null
      states: EditorStateItem[]
      activeStateId?: string
      stateConfigs: Record<string, ProjectStateConfigDto>
      boardStateOverrides?: Record<string, unknown>
      copiedFromByNewId?: Record<string, string>
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<CommitStatesResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/states`,
      "PUT",
      {
        ...payload,
        ...(payload.expectedRevision ? { expectedRevision: payload.expectedRevision } : {}),
      },
      signal,
    ),
  resolve: (
    projectId: string,
    payload: {
      boardId?: string
      layerId?: string
      boardStateId?: string
      manualLayerStateId?: string
      rows?: Record<string, unknown>[]
      paramOverrides?: Record<string, unknown>
      sourceTables?: Record<string, Record<string, unknown>[]>
    } = {},
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<ResolveStatesResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/states/resolve`,
      "POST",
      payload,
      signal,
    ),
}

export type ProjectParamsResponse = {
  ok: boolean
  message?: string
  projectId: string
  draftRevision?: string | null
  params: ProjectParamItem[]
}

export const projectParamsApi = {
  get: (projectId: string, signal?: AbortSignal) =>
    jsonApiRequest<ProjectParamsResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/params`,
      "GET",
      undefined,
      signal,
    ),
  replace: (
    projectId: string,
    payload: { expectedRevision?: string | null; params: ProjectParamItem[] },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<ProjectParamsResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/params`,
      "PUT",
      {
        ...(payload.expectedRevision ? { expectedRevision: payload.expectedRevision } : {}),
        params: payload.params,
      },
      signal,
    ),
}

export type LayerInteractionsSummary = {
  boardId: string
  layerId: string
  layerName: string
  interactions: InteractionRule[]
}

export type ProjectInteractionsResponse = {
  ok: boolean
  message?: string
  projectId: string
  draftRevision?: string | null
  boardInteractions: InteractionRule[]
  componentInteractions: LayerInteractionsSummary[]
}

export type CommitInteractionsResponse = {
  ok: boolean
  message: string
  projectId: string
  draftRevision: string
  scope: "board" | "component"
  layerId?: string
  interactions: InteractionRule[]
}

export const projectInteractionsApi = {
  get: (
    projectId: string,
    query?: { boardId?: string; layerId?: string },
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams()
    if (query?.boardId) params.set("boardId", query.boardId)
    if (query?.layerId) params.set("layerId", query.layerId)
    const qs = params.toString()
    return jsonApiRequest<ProjectInteractionsResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/interactions${qs ? `?${qs}` : ""}`,
      "GET",
      undefined,
      signal,
    )
  },
  commit: (
    projectId: string,
    payload: {
      scope: "board" | "component"
      boardId?: string
      layerId?: string
      expectedRevision?: string | null
      interactions: InteractionRule[]
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<CommitInteractionsResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/interactions`,
      "PUT",
      {
        ...payload,
        ...(payload.expectedRevision ? { expectedRevision: payload.expectedRevision } : {}),
      },
      signal,
    ),
}

export type BehaviorFileItem = {
  relativePath: string
  content: string
  updatedAtMs: number
}

export type BehaviorFilesListResponse = {
  ok: boolean
  projectId: string
  draftRevision?: string | null
  files: BehaviorFileItem[]
}

export type BehaviorFileResponse = {
  ok: boolean
  message?: string
  projectId: string
  draftRevision?: string | null
  file: BehaviorFileItem
}

export const behaviorFilesApi = {
  list: (projectId: string, signal?: AbortSignal) =>
    jsonApiRequest<BehaviorFilesListResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/behavior-files`,
      "GET",
      undefined,
      signal,
    ),
  create: (
    projectId: string,
    payload: { relativePath?: string; content?: string; expectedRevision?: string | null } = {},
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<BehaviorFileResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/behavior-files`,
      "POST",
      payload,
      signal,
    ),
  read: (projectId: string, relativePath: string, signal?: AbortSignal) => {
    const encodedPath = relativePath
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/")
    return jsonApiRequest<BehaviorFileResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/behavior-files/${encodedPath}`,
      "GET",
      undefined,
      signal,
    )
  },
  upsert: (
    projectId: string,
    relativePath: string,
    payload: { content: string; expectedRevision?: string | null },
    signal?: AbortSignal,
  ) => {
    const encodedPath = relativePath
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/")
    return jsonApiRequest<BehaviorFileResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/behavior-files/${encodedPath}`,
      "PUT",
      payload,
      signal,
    )
  },
  remove: (
    projectId: string,
    relativePath: string,
    expectedRevision?: string | null,
    signal?: AbortSignal,
  ) => {
    const encodedPath = relativePath
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/")
    const qs = expectedRevision
      ? `?expectedRevision=${encodeURIComponent(expectedRevision)}`
      : ""
    return jsonApiRequest<{
      ok: boolean
      message: string
      projectId: string
      draftRevision: string
      relativePath: string
    }>(
      `/api/projects/${encodeURIComponent(projectId)}/behavior-files/${encodedPath}${qs}`,
      "DELETE",
      undefined,
      signal,
    )
  },
}

export type ProjectDataSourcesResponse = {
  ok: boolean
  projectId: string
  draftRevision?: string | null
  dataSources: DataSourceDef[]
  usedSourceTableKeys: string[]
  connectionHistory: ConnectionHistoryEntry[]
}

export type DataSourceMutationResponse = {
  ok: boolean
  message: string
  projectId: string
  draftRevision: string
  source?: DataSourceDef
  table?: DataTableDef
  deletedId?: string
  dataSources: DataSourceDef[]
}

export type ReplaceTableMappingPlanDto = {
  oldSourceId: string
  oldTableId: string
  oldTableName: string
  newSourceId: string
  newTableId: string
  newTableName: string
  fieldMappings: Array<{ oldField: string; newField: string }>
}

export type ReplaceProjectBindingsResponse = {
  ok: boolean
  message: string
  projectId: string
  draftRevision: string
  replacedLayerCount: number
  replacedConditionCount: number
  dataConditions: DataConditionDef[]
}

export type ReplaceApiDomainResponse = {
  ok: boolean
  message: string
  projectId: string
  draftRevision: string
  replacedCount: number
  matchedSourceIds: string[]
  dataSources: DataSourceDef[]
}

export const projectDataSourcesApi = {
  list: (projectId: string, signal?: AbortSignal) =>
    jsonApiRequest<ProjectDataSourcesResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-sources`,
      "GET",
      undefined,
      signal,
    ),
  replaceAll: (
    projectId: string,
    payload: {
      expectedRevision?: string | null
      dataSources: DataSourceDef[]
      connectionHistory?: ConnectionHistoryEntry[]
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<DataSourceMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-sources`,
      "PUT",
      {
        ...(payload.expectedRevision ? { expectedRevision: payload.expectedRevision } : {}),
        dataSources: payload.dataSources,
        ...(payload.connectionHistory !== undefined
          ? { connectionHistory: payload.connectionHistory }
          : {}),
      },
      signal,
    ),
  create: (
    projectId: string,
    payload: {
      expectedRevision?: string | null
      source: DataSourceDef
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<DataSourceMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-sources`,
      "POST",
      {
        ...(payload.expectedRevision ? { expectedRevision: payload.expectedRevision } : {}),
        source: payload.source,
      },
      signal,
    ),
  update: (
    projectId: string,
    sourceId: string,
    payload: {
      expectedRevision?: string | null
      patch: Partial<DataSourceDef>
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<DataSourceMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-sources/${encodeURIComponent(sourceId)}`,
      "PATCH",
      {
        ...(payload.expectedRevision ? { expectedRevision: payload.expectedRevision } : {}),
        patch: payload.patch,
      },
      signal,
    ),
  remove: (
    projectId: string,
    sourceId: string,
    expectedRevision?: string | null,
    signal?: AbortSignal,
  ) => {
    const qs = expectedRevision
      ? `?expectedRevision=${encodeURIComponent(expectedRevision)}`
      : ""
    return jsonApiRequest<DataSourceMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-sources/${encodeURIComponent(sourceId)}${qs}`,
      "DELETE",
      undefined,
      signal,
    )
  },
  updateTableSchema: (
    projectId: string,
    sourceId: string,
    tableId: string,
    payload: {
      expectedRevision?: string | null
      name?: string
      rowCarousel?: boolean
      refreshPolicy?: DataRefreshPolicy
      columnSchemas?: DataColumnSchema[]
      columnTypes?: Record<string, DataColumnType>
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<DataSourceMutationResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-sources/${encodeURIComponent(sourceId)}/tables/${encodeURIComponent(tableId)}/schema`,
      "PATCH",
      {
        ...(payload.expectedRevision ? { expectedRevision: payload.expectedRevision } : {}),
        ...(payload.name !== undefined ? { name: payload.name } : {}),
        ...(payload.rowCarousel !== undefined ? { rowCarousel: payload.rowCarousel } : {}),
        ...(payload.refreshPolicy !== undefined ? { refreshPolicy: payload.refreshPolicy } : {}),
        ...(payload.columnSchemas !== undefined ? { columnSchemas: payload.columnSchemas } : {}),
        ...(payload.columnTypes !== undefined ? { columnTypes: payload.columnTypes } : {}),
      },
      signal,
    ),
  applyReplacement: (
    projectId: string,
    payload: {
      expectedRevision?: string | null
      plan: ReplaceTableMappingPlanDto[]
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<ReplaceProjectBindingsResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-sources/replace`,
      "POST",
      {
        ...(payload.expectedRevision ? { expectedRevision: payload.expectedRevision } : {}),
        plan: payload.plan,
      },
      signal,
    ),
  replaceApiDomain: (
    projectId: string,
    payload: {
      expectedRevision?: string | null
      oldDomain: string
      newDomain: string
    },
    signal?: AbortSignal,
  ) =>
    jsonApiRequest<ReplaceApiDomainResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/data-sources/replace-api-domain`,
      "POST",
      {
        ...(payload.expectedRevision ? { expectedRevision: payload.expectedRevision } : {}),
        oldDomain: payload.oldDomain,
        newDomain: payload.newDomain,
      },
      signal,
    ),
  buildDownloadUrl: (projectId: string, sourceId: string) =>
    `/api/projects/${encodeURIComponent(projectId)}/data-sources/${encodeURIComponent(sourceId)}/download`,
}
