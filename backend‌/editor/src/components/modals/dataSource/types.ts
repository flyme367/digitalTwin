import {
  dataWebhookApi,
  type ConnectionHistoryEntry,
  type DataColumnSchema,
  type DataColumnType,
  type DataConnectorType,
  type DataSourceDef,
  type DataTableDef,
  type ProjectParamItem,
} from "@/lib/api"
import {
  applyColumnSchemasToTable,
  getConnectorMeta,
  inferColumnsMeta,
  isEmptyWebhookPollPayload,
  isUnmentionedSiblingTable,
  parseCsvTextLocal,
  parsePayloadToTables,
  resolveRefreshIntervalSec,
  type ColumnDataType,
  type ResolvedTable,
  type Row,
} from "@/lib/dataEngine"

export type ModalToastVariant = "error" | "info" | "success"

export type ModalToastState = {
  id: number
  message: string
  variant: ModalToastVariant
}

export interface ConnectorFormProps {
  connectorType: DataConnectorType
  initialSource?: DataSourceDef | null
  projectId: string
  projectParams: ProjectParamItem[]
  connectionHistory: ConnectionHistoryEntry[]
  onUpdateConnectionHistory: (next: ConnectionHistoryEntry[]) => void
  onConfirm: (source: DataSourceDef) => void
  onCancel: () => void
  onToast: (message: string, variant?: ModalToastVariant) => void
}

export type UiRefreshPresetId =
  | "none"
  | "1d"
  | "3h"
  | "1h"
  | "1m"
  | "10s"
  | "1s"
  | "custom"

export type UiTableRefreshPresetId = "follow_source" | UiRefreshPresetId

export type UiRefreshLabel =
  | "不刷新"
  | "每天"
  | "每3小时"
  | "每小时"
  | "每分钟"
  | "每10秒"
  | "每秒"
  | "自定义"
  | "根据数据源统一设置"

export type UiRefreshOption<TId extends string = UiRefreshPresetId> = {
  id: TId
  label: UiRefreshLabel
  intervalSec: number
}

export const UI_REFRESH_OPTIONS: readonly UiRefreshOption<UiRefreshPresetId>[] = [
  { id: "none", label: "不刷新", intervalSec: 0 },
  { id: "1d", label: "每天", intervalSec: 86_400 },
  { id: "3h", label: "每3小时", intervalSec: 10_800 },
  { id: "1h", label: "每小时", intervalSec: 3_600 },
  { id: "1m", label: "每分钟", intervalSec: 60 },
  { id: "10s", label: "每10秒", intervalSec: 10 },
  { id: "1s", label: "每秒", intervalSec: 1 },
  { id: "custom", label: "自定义", intervalSec: 10 },
]

export const UI_TABLE_REFRESH_OPTIONS: readonly UiRefreshOption<UiTableRefreshPresetId>[] = [
  { id: "follow_source", label: "根据数据源统一设置", intervalSec: 0 },
  ...UI_REFRESH_OPTIONS,
]

export type KeyValueRow = {
  key: string
  value: string
  description: string
}

export type VariableRow = {
  name: string
  initialValue: string
  currentValue: string
}

const ALPHANUMERIC_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

export function generateId(prefix: string): string {
  const randomPart =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `${prefix}_${Date.now().toString(36)}_${randomPart}`
}

export function generateAlphanumericId(length = 12): string {
  let out = ""
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    const arr = new Uint8Array(length)
    globalThis.crypto.getRandomValues(arr)
    for (let i = 0; i < length; i += 1) {
      out += ALPHANUMERIC_CHARS[arr[i]! % ALPHANUMERIC_CHARS.length]!
    }
    return out
  }
  for (let i = 0; i < length; i += 1) {
    out += ALPHANUMERIC_CHARS[Math.floor(Math.random() * ALPHANUMERIC_CHARS.length)]!
  }
  return out
}

export function normalizeConnectorTypeAlias(connectorType: DataConnectorType | string): DataConnectorType {
  const lower = String(connectorType || "").trim().toLowerCase()
  if (lower === "mssql") return "sqlserver"
  if (lower === "pgsql") return "postgresql"
  return (lower || "api") as DataConnectorType
}

export function createDefaultSourceForConnector(
  connectorType: DataConnectorType | string,
  projectId = "default",
): DataSourceDef {
  const normalizedType = normalizeConnectorTypeAlias(connectorType)
  const meta = getConnectorMeta(normalizedType)
  const now = new Date().toISOString()
  const safeProjectId = projectId.trim() || "default"
  const tableId = generateId("tbl")

  const base: DataSourceDef = {
    id: generateId("ds"),
    name: meta.defaultName,
    type: normalizedType,
    connectorType: normalizedType,
    dataCategory: meta.dataCategory,
    planTier: meta.planTier,
    endpoint: "",
    method: "GET",
    refreshSec: 0,
    sampleJson: "[]",
    updatedAt: now,
    headers: {},
    query: {},
    variables: {},
    auth: { type: "none" },
    parseMode: "auto",
    jsonPath: "$",
    tables: [{ id: tableId, name: "table" }],
    refreshPolicy: {
      enabled: false,
      intervalSec: 0,
      refreshOnMount: true,
      mode: "none",
      presetId: "none",
    },
    config: {
      refreshPreset: "none",
    },
  }

  switch (normalizedType) {
    case "api":
      return {
        ...base,
        name: "apiv2",
        method: "GET",
        parseMode: "auto",
        bodyMode: "none",
        rawBodyFormat: "JSON",
        signingKey: "",
        auth: { type: "none" },
        tables: [{ id: tableId, name: "table", jsonPath: "$" }],
      }

    case "websocket":
      return {
        ...base,
        name: "新的Websocket数据",
        tables: [
          {
            id: tableId,
            name: "table",
            eventName: "table",
            eventParams: "",
            maxRows: 100,
            fieldMappings: [],
          },
        ],
        config: {
          ...base.config,
          protocol: "Socket.io",
          wsMode: "pull",
          streamMode: "realtime",
          maxRows: 100,
          protocols: "",
        },
      }

    case "webhook": {
      const channel = `wh_${generateAlphanumericId(10)}`
      const origin =
        typeof window !== "undefined" && window.location?.origin ? window.location.origin : ""
      const endpoint = dataWebhookApi.buildIngestUrl(safeProjectId, channel, origin)
      return {
        ...base,
        name: "新的Webhook数据",
        endpoint,
        tables: [
          {
            id: tableId,
            name: "table",
            maxRows: 100,
            fieldMappings: [],
          },
        ],
        config: {
          ...base.config,
          streamMode: "realtime",
          pollIntervalMs: 1000,
          maxRows: 100,
          projectId: safeProjectId,
          channel,
        },
      }
    }

    case "postmessage": {
      const linkId = generateAlphanumericId(12)
      return {
        ...base,
        name: "PostMessage消息",
        tables: [
          {
            id: tableId,
            name: "table",
            maxRows: 50,
            fieldMappings: [],
          },
        ],
        config: {
          ...base.config,
          streamMode: "realtime",
          maxRows: 50,
          linkId,
          origin: "*",
          messageType: "",
        },
      }
    }

    case "excel":
      return {
        ...base,
        name: "新的Excel数据",
        copyToProjectRoot: true,
        config: {
          ...base.config,
          copyToProjectRoot: true,
          headerRow: true,
        },
      }

    case "csv":
      return {
        ...base,
        name: "新的CSV数据",
        copyToProjectRoot: true,
        config: {
          ...base.config,
          copyToProjectRoot: true,
          headerRow: true,
          delimiter: ",",
        },
      }

    case "json":
      return {
        ...base,
        name: "新的JSON数据",
        copyToProjectRoot: true,
        config: {
          ...base.config,
          copyToProjectRoot: true,
        },
      }

    case "mysql":
      return {
        ...base,
        name: "新的Mysql",
        config: {
          ...base.config,
          host: "localhost",
          port: "3306",
          username: "root",
          password: "",
          charset: "utf8",
          ssl: false,
          database: "",
          mode: "tables",
          selectedTables: [],
          sql: "",
        },
      }

    case "sqlserver":
      return {
        ...base,
        name: "新的SQL Server",
        config: {
          ...base.config,
          host: "localhost",
          port: "1433",
          username: "sa",
          password: "",
          serverVersion: "SQL Server 2012/2014/2016/2017",
          ssl: false,
          trustServerCertificate: false,
          database: "",
          mode: "tables",
          selectedTables: [],
          sql: "",
        },
      }

    case "postgresql":
      return {
        ...base,
        name: "新的Pgsql",
        config: {
          ...base.config,
          host: "localhost",
          port: "5432",
          username: "postgres",
          password: "",
          charset: "utf8",
          ssl: false,
          defaultDatabase: "",
          database: "",
          schema: "public",
          mode: "tables",
          selectedTables: [],
          sql: "",
        },
      }

    case "mongodb":
      return {
        ...base,
        name: "新的MongoDB",
        config: {
          ...base.config,
          host: "localhost",
          port: "27017",
          username: "",
          password: "",
          database: "",
          mode: "tables",
          selectedTables: [],
        },
      }

    case "influxdb":
      return {
        ...base,
        name: "新的InfluxDB",
        config: {
          ...base.config,
          host: "localhost",
          port: "8086",
          deployment: "Cloud",
          influxVersion: "InfluxDB 3",
          org: "",
          token: "",
          database: "",
          mode: "tables",
          selectedTables: [],
          sql: "",
        },
      }

    case "sqlite":
      return {
        ...base,
        name: "新的sqlite数据",
        config: {
          ...base.config,
          filename: "",
          database: "",
        },
      }

    default:
      return {
        ...base,
        config: {
          ...base.config,
          host: "localhost",
          port: meta.defaultPort ? String(meta.defaultPort) : "",
          username: "",
          password: "",
          database: "",
          mode: "tables",
          selectedTables: [],
          sql: "",
        },
      }
  }
}

export function normalizeDataSourceForCommit(source: DataSourceDef): DataSourceDef {
  const normalizedType = normalizeConnectorTypeAlias(source.connectorType ?? source.type)
  const meta = getConnectorMeta(normalizedType)
  let presetId = String(source.refreshPolicy?.presetId ?? source.config?.refreshPreset ?? "none")
  const matchedOption = UI_REFRESH_OPTIONS.find((opt) => opt.id === presetId)
  const rawRefreshSec =
    presetId === "custom"
      ? Math.max(1, Math.trunc(Number(source.refreshPolicy?.customSec ?? source.refreshSec) || 10))
      : matchedOption
        ? matchedOption.intervalSec
        : resolveRefreshIntervalSec(source)
  const { seconds: refreshSec, clamped } = clampRefreshSecondsForSource(
    { ...source, type: normalizedType, connectorType: normalizedType, dataCategory: source.dataCategory ?? meta.dataCategory },
    rawRefreshSec,
  )
  if (clamped && presetId === "1s") {
    presetId = "10s"
  }

  const tables: DataTableDef[] =
    source.tables && source.tables.length > 0
      ? source.tables.map((t) => ({
          ...t,
          id: t.id || generateId("tbl"),
          name: t.name || "table",
        }))
      : [{ id: generateId("tbl"), name: "table" }]

  return {
    ...source,
    type: normalizedType,
    connectorType: normalizedType,
    dataCategory: source.dataCategory ?? meta.dataCategory,
    planTier: source.planTier ?? meta.planTier,
    name: source.name.trim() || meta.defaultName,
    updatedAt: new Date().toISOString(),
    refreshSec,
    tables,
    refreshPolicy: {
      ...source.refreshPolicy,
      enabled: refreshSec > 0,
      intervalSec: refreshSec,
      mode: presetId === "none" ? "none" : presetId === "custom" ? "custom" : "preset",
      presetId,
      ...(presetId === "custom" ? { customSec: refreshSec } : {}),
    },
    config: {
      ...source.config,
      refreshPreset: presetId,
    },
  }
}

export function extractRawPayload(source?: DataSourceDef | null): unknown {
  if (!source) return null
  if (source.config?.cachedData !== undefined) return source.config.cachedData
  if (source.sampleJson) {
    const conn = String(source.connectorType ?? source.type).toLowerCase()
    const trimmed = source.sampleJson.trim()
    if (conn === "csv" && trimmed && !trimmed.startsWith("[") && !trimmed.startsWith("{")) {
      return parseCsvTextLocal(
        source.sampleJson,
        typeof source.config?.delimiter === "string" && source.config.delimiter
          ? source.config.delimiter
          : ",",
        source.config?.headerRow !== false,
      )
    }
    try {
      return JSON.parse(source.sampleJson) as unknown
    } catch {
      return null
    }
  }
  return null
}

function resolveTablesFromSourceDefs(source: DataSourceDef): ResolvedTable[] {
  if (!source.tables || source.tables.length === 0) return []
  return source.tables.map((t) => {
    const rows = Array.isArray(t.rows) ? t.rows : []
    const inferred = inferColumnsMeta(rows, t.columnTypes)
    const base: ResolvedTable = {
      id: t.id,
      name: t.name,
      jsonPath: t.jsonPath,
      columns: t.columns && t.columns.length > 0 ? t.columns : inferred.columns,
      columnTypes: t.columnTypes ?? inferred.columnTypes,
      columnSchemas: t.columnSchemas,
      rows,
    }
    return applyColumnSchemasToTable(base, t.columnSchemas ?? source.columnSchemas, t.transforms)
  })
}

function isWebhookPollEnvelope(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return Array.isArray(rec.events) && Array.isArray(rec.tables) && typeof rec.totalReceived === "number"
}

export function resolveSourcePreviewTables(
  source: DataSourceDef,
  rawPayload?: unknown,
): ResolvedTable[] {
  const hasPopulatedSourceTables = Boolean(
    source.tables?.some((t) => Array.isArray(t.rows) && t.rows.length > 0),
  )
  const trimmedSample = source.sampleJson?.trim() ?? ""
  if (
    rawPayload === undefined &&
    source.config?.cachedData === undefined &&
    hasPopulatedSourceTables &&
    (!trimmedSample || trimmedSample === "[]")
  ) {
    return resolveTablesFromSourceDefs(source)
  }

  const effectivePayload = rawPayload !== undefined ? rawPayload : extractRawPayload(source)

  const isWebhookEmptyPoll =
    String(source.connectorType ?? source.type).toLowerCase() === "webhook" &&
    isEmptyWebhookPollPayload(effectivePayload)
  if (isWebhookEmptyPoll) {
    if (rawPayload === undefined && hasPopulatedSourceTables) {
      return resolveTablesFromSourceDefs(source)
    }
    return parsePayloadToTables([], source)
  }

  if (
    rawPayload === undefined &&
    source.tables &&
    source.tables.length > 1 &&
    Array.isArray(effectivePayload) &&
    hasPopulatedSourceTables &&
    source.tables.every((t) => !t.jsonPath)
  ) {
    return resolveTablesFromSourceDefs(source)
  }

  if (effectivePayload !== null && effectivePayload !== undefined) {
    const parsed = parsePayloadToTables(effectivePayload, source)
    const parsedHasRows = parsed.some((t) => t.rows.length > 0)
    if (
      !parsedHasRows &&
      rawPayload === undefined &&
      (source.config?.cachedData === undefined || isWebhookPollEnvelope(effectivePayload)) &&
      hasPopulatedSourceTables
    ) {
      return resolveTablesFromSourceDefs(source)
    }
    if (
      rawPayload === undefined &&
      hasPopulatedSourceTables &&
      parsed.some(isUnmentionedSiblingTable)
    ) {
      const defTables = resolveTablesFromSourceDefs(source)
      return parsed.map((tbl) => {
        if (!isUnmentionedSiblingTable(tbl)) return tbl
        const defMatch =
          defTables.find((d) => d.id === tbl.id) ??
          defTables.find((d) => d.name === tbl.name)
        return defMatch && (defMatch.rows.length > 0 || defMatch.columns.length > 0)
          ? defMatch
          : tbl
      })
    }
    return parsed
  }

  if (hasPopulatedSourceTables) {
    return resolveTablesFromSourceDefs(source)
  }
  return []
}

export function extractTablePreviewRows(
  table: ResolvedTable | DataTableDef | undefined,
  maxPreviewRows = 100,
): Row[] {
  if (!table || !Array.isArray(table.rows)) return []
  return table.rows.slice(0, Math.max(1, maxPreviewRows))
}

export function recordToKeyValueRows(
  rec?: Record<string, string>,
  descriptions?: Record<string, string>,
): KeyValueRow[] {
  const entries = Object.entries(rec ?? {}).map(([key, value]) => ({
    key,
    value: String(value ?? ""),
    description: String(descriptions?.[key] ?? ""),
  }))
  return [...entries, { key: "", value: "", description: "" }]
}

export function keyValueRowsToRecord(rows: readonly KeyValueRow[]): {
  values: Record<string, string>
  descriptions: Record<string, string>
} {
  const values: Record<string, string> = {}
  const descriptions: Record<string, string> = {}
  for (const row of rows) {
    const k = row.key.trim()
    if (!k) continue
    values[k] = row.value
    if (row.description.trim()) {
      descriptions[k] = row.description.trim()
    }
  }
  return { values, descriptions }
}

export function variablesRecordToRows(
  variables?: Record<string, string>,
  initialValues?: Record<string, string>,
): VariableRow[] {
  const entries = Object.entries(variables ?? {}).map(([name, currentValue]) => ({
    name,
    initialValue: String(initialValues?.[name] ?? currentValue ?? ""),
    currentValue: String(currentValue ?? ""),
  }))
  return [...entries, { name: "", initialValue: "", currentValue: "" }]
}

export function variableRowsToRecords(rows: readonly VariableRow[]): {
  variables: Record<string, string>
  initialValues: Record<string, string>
} {
  const variables: Record<string, string> = {}
  const initialValues: Record<string, string> = {}
  for (const row of rows) {
    const k = row.name.trim()
    if (!k) continue
    variables[k] = row.currentValue || row.initialValue
    initialValues[k] = row.initialValue
  }
  return { variables, initialValues }
}

export function ensureTrailingEmptyKeyValueRow(rows: KeyValueRow[]): KeyValueRow[] {
  if (rows.length === 0) return [{ key: "", value: "", description: "" }]
  const last = rows[rows.length - 1]!
  if (last.key !== "" || last.value !== "" || last.description !== "") {
    return [...rows, { key: "", value: "", description: "" }]
  }
  return rows
}

export function ensureTrailingEmptyVariableRow(rows: VariableRow[]): VariableRow[] {
  if (rows.length === 0) return [{ name: "", initialValue: "", currentValue: "" }]
  const last = rows[rows.length - 1]!
  if (last.name !== "" || last.initialValue !== "" || last.currentValue !== "") {
    return [...rows, { name: "", initialValue: "", currentValue: "" }]
  }
  return rows
}

export const STREAM_FIELD_TYPE_OPTIONS: readonly { value: DataColumnType; label: string }[] = [
  { value: "string", label: "字符串" },
  { value: "number", label: "数字" },
  { value: "date", label: "日期/时间" },
  { value: "boolean", label: "布尔" },
  { value: "array", label: "数组" },
]

export const ALL_COLUMN_TYPE_OPTIONS: readonly { value: ColumnDataType; label: string }[] = [
  { value: "string", label: "字符串" },
  { value: "number", label: "数字" },
  { value: "date", label: "日期/时间" },
  { value: "array", label: "数组" },
  { value: "boolean", label: "布尔" },
]

export function columnTypeToUiLabel(type: ColumnDataType | string | undefined): string {
  switch (String(type ?? "string").toLowerCase()) {
    case "number":
    case "数字":
      return "数字"
    case "date":
    case "datetime":
    case "日期":
    case "日期/时间":
      return "日期/时间"
    case "array":
    case "数组":
      return "数组"
    case "boolean":
    case "bool":
    case "布尔":
      return "布尔"
    default:
      return "字符串"
  }
}

export function columnTypeToShortBadge(type: ColumnDataType | string | undefined): string {
  switch (String(type ?? "string").toLowerCase()) {
    case "number":
    case "int":
    case "float":
    case "数字":
      return "123"
    case "array":
    case "数组":
      return "[]"
    case "date":
    case "datetime":
    case "日期":
    case "日期/时间":
      return "Date"
    case "boolean":
    case "bool":
    case "布尔":
      return "Bool"
    default:
      return "Str."
  }
}

export const TEXT_SOURCE_MIN_REFRESH_SEC = 10
export const TEXT_SOURCE_MIN_REFRESH_NOTICE = "文本类数据源最低刷新时间为10秒"

export function isStaticTextRefreshSource(
  source?: Pick<DataSourceDef, "type" | "connectorType" | "dataCategory"> | null,
): boolean {
  if (!source) return false
  const conn = String(source.connectorType ?? source.type ?? "").toLowerCase()
  if (conn === "json" || conn === "csv" || conn === "excel") return true
  return source.dataCategory === "static"
}

export function clampRefreshSecondsForSource(
  source: Pick<DataSourceDef, "type" | "connectorType" | "dataCategory"> | null | undefined,
  seconds: number,
): { seconds: number; clamped: boolean } {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return { seconds: 0, clamped: false }
  }
  const intSec = Math.trunc(seconds)
  if (isStaticTextRefreshSource(source)) {
    if (intSec < TEXT_SOURCE_MIN_REFRESH_SEC) {
      return { seconds: TEXT_SOURCE_MIN_REFRESH_SEC, clamped: true }
    }
    return { seconds: intSec, clamped: false }
  }
  if (intSec < 1) {
    return { seconds: 1, clamped: true }
  }
  return { seconds: intSec, clamped: false }
}

function base64ToUint8Array(rawBase64: string): Uint8Array {
  const clean = rawBase64.replace(/^data:[^;]+;base64,/, "").trim()
  if (!clean) return new Uint8Array(0)
  if (typeof atob === "function") {
    const bin = atob(clean)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i)
    }
    return out
  }
  return Uint8Array.from(Buffer.from(clean, "base64"))
}

export function downloadDataSourceFile(source: DataSourceDef): {
  ok: boolean
  filename?: string
  error?: string
} {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return { ok: false, error: "当前环境不支持文件下载" }
  }
  const conn = String(source.connectorType ?? source.type ?? "json").toLowerCase()
  const ext = conn === "csv" ? "csv" : conn === "excel" ? "xlsx" : "json"
  const rawName = String(
    source.config?.filename ?? source.filePath ?? source.name ?? "data",
  )
    .replace(/[/\\"\r\n\0]+/g, "_")
    .trim()
  const filename = rawName
    ? rawName.includes(".")
      ? rawName
      : `${rawName}.${ext}`
    : `data.${ext}`

  const mimeType =
    conn === "csv" || filename.toLowerCase().endsWith(".csv")
      ? "text/csv;charset=utf-8"
      : filename.toLowerCase().endsWith(".xls")
        ? "application/vnd.ms-excel"
        : conn === "excel" || filename.toLowerCase().endsWith(".xlsx")
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "application/json;charset=utf-8"

  let blobPart: BlobPart
  if (typeof source.config?.contentBase64 === "string" && source.config.contentBase64.trim()) {
    const bytes = base64ToUint8Array(source.config.contentBase64)
    blobPart = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  } else if (source.sampleJson && source.sampleJson.trim() && source.sampleJson.trim() !== "[]") {
    blobPart = source.sampleJson
  } else if (source.config?.cachedData !== undefined) {
    blobPart = JSON.stringify(source.config.cachedData, null, 2)
  } else {
    blobPart = JSON.stringify(source.tables?.[0]?.rows ?? [], null, 2)
  }

  const blob = new Blob([blobPart], { type: mimeType })
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement("a")
    a.href = url
    a.download = filename
    a.rel = "noopener"
    a.style.display = "none"
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    return { ok: true, filename }
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

export function formatDateTimeLabel(iso?: string): string {
  if (!iso) return "-"
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return ""
  const chunkSize = 0x8000
  let binary = ""
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  if (typeof btoa === "function") return btoa(binary)
  return Buffer.from(bytes).toString("base64")
}

export function toTableColumnSchemas(
  columns: readonly string[],
  columnTypes: Record<string, ColumnDataType>,
  existingSchemas?: readonly DataColumnSchema[],
): DataColumnSchema[] {
  const byOrig = new Map((existingSchemas ?? []).map((s) => [s.originalName || s.name, s]))
  return columns.map((col) => {
    const existing = byOrig.get(col)
    return {
      name: existing?.alias?.trim() || existing?.name || col,
      originalName: col,
      type: existing?.type ?? columnTypes[col] ?? "string",
      ...(existing?.alias ? { alias: existing.alias } : {}),
    }
  })
}

export function reconcileColumnSchemas(
  liveColumns: readonly string[],
  liveColumnTypes: Record<string, ColumnDataType>,
  existingSchemas?: readonly DataColumnSchema[],
  liveSchemas?: readonly DataColumnSchema[],
): DataColumnSchema[] | undefined {
  if (liveColumns.length === 0) {
    const fallback = existingSchemas ?? liveSchemas
    return fallback ? [...fallback] : undefined
  }
  const existingByOrig = new Map<string, DataColumnSchema>()
  const existingByDisplay = new Map<string, DataColumnSchema>()
  for (const schema of existingSchemas ?? []) {
    const orig = schema.originalName || schema.name
    const display = schema.alias?.trim() || schema.name || orig
    if (orig) existingByOrig.set(orig, schema)
    if (display) existingByDisplay.set(display, schema)
  }
  const liveByKey = new Map<string, DataColumnSchema>()
  for (const schema of liveSchemas ?? []) {
    const orig = schema.originalName || schema.name
    const display = schema.alias?.trim() || schema.name || orig
    if (orig) liveByKey.set(orig, schema)
    if (display) liveByKey.set(display, schema)
  }

  const seen = new Set<string>()
  const reconciled: DataColumnSchema[] = []
  for (const col of liveColumns) {
    const existing = existingByOrig.get(col) ?? existingByDisplay.get(col)
    if (existing) {
      const orig = existing.originalName || existing.name || col
      const display = existing.alias?.trim() || existing.name || orig
      if (!seen.has(display)) {
        seen.add(display)
        reconciled.push({
          name: display,
          originalName: orig,
          type: existing.type,
          ...(existing.alias ? { alias: existing.alias } : {}),
        })
      }
      continue
    }
    const liveMatch = liveByKey.get(col)
    const fallbackType = liveMatch?.type ?? liveColumnTypes[col] ?? "string"
    if (!seen.has(col)) {
      seen.add(col)
      reconciled.push({
        name: liveMatch?.alias?.trim() || liveMatch?.name || col,
        originalName: liveMatch?.originalName || col,
        type: fallbackType,
        ...(liveMatch?.alias ? { alias: liveMatch.alias } : {}),
      })
    }
  }
  return reconciled
}

export function reconcileColumnTypes(
  liveColumns: readonly string[],
  liveColumnTypes: Record<string, ColumnDataType>,
  existingColumnTypes?: Record<string, ColumnDataType>,
  reconciledSchemas?: readonly DataColumnSchema[],
): Record<string, ColumnDataType> {
  if (liveColumns.length === 0) {
    return existingColumnTypes ?? liveColumnTypes
  }
  const next: Record<string, ColumnDataType> = {}
  const schemaByCol = new Map<string, DataColumnSchema>()
  for (const s of reconciledSchemas ?? []) {
    const orig = s.originalName || s.name
    const display = s.alias?.trim() || s.name || orig
    if (orig) schemaByCol.set(orig, s)
    if (display) schemaByCol.set(display, s)
  }
  for (const col of liveColumns) {
    const schema = schemaByCol.get(col)
    next[col] = schema?.type ?? existingColumnTypes?.[col] ?? liveColumnTypes[col] ?? "string"
  }
  return next
}

export function resolveRawTableRows(
  source: DataSourceDef | undefined,
  table?: Pick<DataTableDef, "id" | "name" | "rows">,
): Row[] {
  if (!source) return table?.rows ?? []
  const uncoercedSource: DataSourceDef = {
    ...source,
    columnSchemas: undefined,
    tables: source.tables?.map((t) => ({
      ...t,
      columnSchemas: undefined,
      columnTypes: undefined,
    })),
  }
  const rawTables = resolveSourcePreviewTables(uncoercedSource)
  const matched = table
    ? (rawTables.find((t) => t.id === table.id) ??
      rawTables.find((t) => t.name === table.name) ??
      rawTables[0])
    : rawTables[0]
  if (matched && matched.rows.length > 0) return matched.rows
  return table?.rows ?? []
}

export function formatPreviewCellWithFallback(
  value: unknown,
  colName: string,
  colType: ColumnDataType | string | undefined,
  rawRow: Row | undefined,
  schemas?: readonly DataColumnSchema[],
): { text: string; title: string } {
  const formatScalar = (v: unknown): string => {
    if (v === null || v === undefined) return ""
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : ""
    if (typeof v === "boolean") return v ? "true" : "false"
    if (typeof v === "object") {
      try {
        return JSON.stringify(v)
      } catch {
        return ""
      }
    }
    return String(v)
  }

  const normalizedType = String(colType ?? "string").toLowerCase()
  if (value === null && normalizedType === "number" && rawRow) {
    const matchedSchema = schemas?.find(
      (s) => (s.alias?.trim() || s.name || s.originalName) === colName,
    )
    const origKey = matchedSchema?.originalName || colName
    const rawVal = rawRow[origKey] ?? rawRow[colName]
    const rawText = formatScalar(rawVal)
    if (rawText !== "") {
      return { text: rawText, title: `${rawText}（非数字文本，已保留原值预览）` }
    }
  }
  const text = formatScalar(value)
  return { text, title: text }
}

export function handleInlineRenameEscape(params: {
  key: string
  isRenaming: boolean
  preventDefault: () => void
  stopPropagation: () => void
  stopImmediatePropagation?: () => void
  cancelRename: () => void
}): boolean {
  if (params.key !== "Escape" || !params.isRenaming) {
    return false
  }
  params.preventDefault()
  params.stopPropagation()
  params.stopImmediatePropagation?.()
  params.cancelRename()
  return true
}
