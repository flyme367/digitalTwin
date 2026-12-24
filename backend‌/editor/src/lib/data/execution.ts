import {
  decodeDataFeedPayload,
  isDataFeedBuffer,
  mapConnectorToDbKind,
  validateWebhookIdentifiers,
  type DbAuthModeType,
  type DbConnectResponsePayload,
  type DbKindType,
  type DbQueryModeType,
} from "@/lib/dataFeedWire"
import { dataDbApi, dataParseApi, dataWebhookApi } from "@/lib/dataFeedApi"
import type {
  ConnectionHistoryEntry,
  DataProxyRequest,
  DataSourceDef,
  DataTableDef,
  ProjectParamItem,
} from "@/lib/api"
import {
  applyApiSigning,
  buildVariablesMap,
  createPmContext,
  executeHttpTransport,
  interpolateDoubleBracesOnly,
  interpolateVariables,
  prepareApiRequestBody,
  resolveAuthForRequest,
  runPmScript,
  tryParseJson,
  type PmScriptContext,
} from "@/lib/data/authCrypto"
import { findNonAsciiHeaderWarnings } from "@/lib/data/pmCryptoShim"
import {
  getConnectorMeta,
  isHttpSqlConnectorType,
  isPlatformConnectorType,
  isProprietaryDbConnectorType,
  resolveRefreshIntervalSec,
  resolveTableRefreshIntervalSec,
} from "@/lib/data/connectors"
import {
  applyColumnSchemasToTable,
  evaluateJsonPath,
  inferColumnsMeta,
  isUnmentionedSiblingTable,
  markUnmentionedSiblingTable,
  normalizePayloadRows,
  parseCsvTextLocal,
  parsePayloadToTables,
  resolveStaticSourceTables,
  type ResolvedTable,
  type Row,
} from "@/lib/data/tableParser"
import {
  AsyncSemaphore,
  applyStreamRowsMode,
  decodeCsvBytesWithEncoding,
  detectExcelFormat,
  normalizeRequestConcurrency,
  resolveStreamMaxRows,
  shouldAutoRefreshRun,
  validateCsvUtf8Bytes,
  validateWebSocketConfig,
} from "@/lib/data/usageConditions"

function isPlainRecord(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function asRecord(value: unknown): Row {
  return isPlainRecord(value) ? value : {}
}

class HttpStatusError extends Error {
  status: number
  rawText?: string
  rawPayload?: unknown
  constructor(status: number, message?: string, rawText?: string, rawPayload?: unknown) {
    super(message ?? `HTTP ${status} 请求失败`)
    this.name = "HttpStatusError"
    this.status = status
    this.rawText = rawText
    this.rawPayload = rawPayload
  }
}

function buildHttpStatusError(status: number, rawText?: string, rawPayload?: unknown): HttpStatusError {
  let detail = ""
  if (isPlainRecord(rawPayload)) {
    const errField = rawPayload.error ?? rawPayload.message ?? rawPayload.msg ?? rawPayload.detail
    if (typeof errField === "string" && errField.trim()) {
      detail = errField.trim()
    }
  }
  if (!detail && typeof rawText === "string" && rawText.trim()) {
    detail = rawText.trim().slice(0, 240)
  }
  const message = detail ? `HTTP ${status} 请求失败: ${detail}` : `HTTP ${status} 请求失败`
  return new HttpStatusError(status, message, rawText, rawPayload)
}

export type DataSourceExecutionResult = {
  sourceId: string
  tables: ResolvedTable[]
  rawPayload: unknown
  rawText: string
  status?: number
  elapsedMs: number
  logs: string[]
  warnings?: string[]
  error?: string
  updatedAt: string
}

function hasJsonContentType(headers: Record<string, string>): boolean {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "content-type") {
      const lower = value.toLowerCase()
      return lower.includes("application/json") || lower.includes("+json")
    }
  }
  return false
}

function parseStrictJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = text.trim()
  if (!trimmed) {
    return { ok: false, error: "JSON 解析失败: 响应内容为空" }
  }
  try {
    return { ok: true, value: JSON.parse(trimmed) }
  } catch (err) {
    return {
      ok: false,
      error: `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

export function decodeWsBinaryBytes(bytes: Uint8Array): { payload: unknown; rawText: string } {
  if (isDataFeedBuffer(bytes)) {
    const decoded = decodeDataFeedPayload(bytes)
    return { payload: decoded.data, rawText: decoded.rawText }
  }
  const text = new TextDecoder().decode(bytes)
  return { payload: tryParseJson(text), rawText: text }
}

function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.trim()
  if (!cleaned) return new Uint8Array(0)
  if (typeof atob === "function") {
    const bin = atob(cleaned)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i)
    }
    return out
  }
  return new Uint8Array(Buffer.from(cleaned, "base64"))
}

function extractBinaryBytesFromConfig(
  cfg: Row,
  keys: readonly string[],
  base64Keys: readonly string[],
): Uint8Array | undefined {
  for (const key of keys) {
    const val = cfg[key]
    if (val instanceof Uint8Array) return val
    if (val instanceof ArrayBuffer) return new Uint8Array(val)
    if (ArrayBuffer.isView(val)) {
      return new Uint8Array(val.buffer, val.byteOffset, val.byteLength)
    }
    if (Array.isArray(val) && val.every((n) => typeof n === "number")) {
      return new Uint8Array(val)
    }
  }
  for (const b64Key of base64Keys) {
    const b64Val = cfg[b64Key]
    if (typeof b64Val === "string" && b64Val.trim()) {
      return base64ToBytes(b64Val)
    }
  }
  return undefined
}

export function parseEventParamsString(raw: string | undefined): Record<string, string> {
  const trimmed = String(raw ?? "").trim()
  if (!trimmed) return {}
  if (trimmed.startsWith("{")) {
    const parsed = tryParseJson(trimmed)
    if (isPlainRecord(parsed)) {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed)) {
        out[k] = String(v ?? "")
      }
      return out
    }
  }
  const out: Record<string, string> = {}
  const sp = new URLSearchParams(trimmed)
  for (const [k, v] of sp.entries()) {
    out[k] = v
  }
  return out
}

export function buildSocketIoUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ""
  const wsUrl = trimmed
    .replace(/^https:\/\//i, "wss://")
    .replace(/^http:\/\//i, "ws://")
  if (wsUrl.includes("EIO=")) return wsUrl
  const base = wsUrl.replace(/\/+$/, "")
  if (base.endsWith("/socket.io")) {
    return `${base}/?EIO=4&transport=websocket`
  }
  return `${base}/socket.io/?EIO=4&transport=websocket`
}

export type SocketIoFrame =
  | { type: "open"; data?: unknown }
  | { type: "ping" }
  | { type: "pong" }
  | { type: "connect"; namespace?: string }
  | { type: "event"; eventName: string; payload: unknown }
  | { type: "raw"; payload: unknown; rawText: string }

export function parseSocketIoFrame(rawText: string): SocketIoFrame {
  if (rawText === "2") return { type: "ping" }
  if (rawText === "3") return { type: "pong" }
  if (rawText.startsWith("0")) {
    return { type: "open", data: tryParseJson(rawText.slice(1)) }
  }
  if (rawText === "40" || rawText.startsWith("40{") || rawText.startsWith("40/")) {
    return { type: "connect" }
  }
  if (rawText.startsWith("42")) {
    const body = rawText.slice(2)
    const parsed = tryParseJson(body)
    if (Array.isArray(parsed) && parsed.length >= 1) {
      const eventName = String(parsed[0] ?? "")
      const payload = parsed.length === 2 ? parsed[1] : parsed.slice(1)
      return { type: "event", eventName, payload }
    }
  }
  return { type: "raw", payload: tryParseJson(rawText), rawText }
}

function extractWebhookTarget(
  source: Pick<DataSourceDef, "endpoint" | "config">,
): { projectId: string; channel: string } | null {
  const cfg = asRecord(source.config)
  const ep = String(source.endpoint || cfg.endpoint || "").trim()
  if (/\/api\/webhooks\//i.test(ep)) {
    const m = /\/api\/webhooks\/([^/?#]+)\/([^/?#]+)/i.exec(ep)
    if (m) {
      try {
        const check = validateWebhookIdentifiers(decodeURIComponent(m[1]!), decodeURIComponent(m[2]!))
        if (check.ok) return { projectId: check.projectId, channel: check.channel }
      } catch {
        return null
      }
    }
    return null
  }
  if (typeof cfg.projectId === "string" && typeof cfg.channel === "string") {
    const check = validateWebhookIdentifiers(cfg.projectId, cfg.channel)
    if (check.ok) return { projectId: check.projectId, channel: check.channel }
  }
  return null
}

function hasConfiguredJsonPath(source: DataSourceDef): boolean {
  const definedTables = source.tables ?? []
  const sourceHasJp =
    source.parseMode === "jsonPath" && Boolean(source.jsonPath?.trim())
  return sourceHasJp || definedTables.some((t) => Boolean(t.jsonPath?.trim()))
}

function isConfiguredExtraFieldEntry(entry: unknown): boolean {
  if (!isPlainRecord(entry)) return false
  return typeof entry.jsonPath === "string" && Boolean(entry.jsonPath.trim())
}

function hasConfiguredExtraFields(source: DataSourceDef): boolean {
  const cfg = asRecord(source.config)
  if (Array.isArray(cfg.extraFields) && cfg.extraFields.some(isConfiguredExtraFieldEntry)) {
    return true
  }
  const extraByTable = asRecord(cfg.tableExtraFields)
  return Object.values(extraByTable).some(
    (entries) => Array.isArray(entries) && entries.some(isConfiguredExtraFieldEntry),
  )
}

function getEffectiveTableJsonPathsAndPlainTables(source: DataSourceDef): {
  effectivePaths: string[]
  plainTables: DataTableDef[]
} {
  const definedTables = source.tables ?? []
  const mode = source.parseMode ?? "auto"
  const sourceJp = mode === "jsonPath" ? source.jsonPath?.trim() || "" : ""
  if (definedTables.length === 0) {
    return { effectivePaths: sourceJp ? [sourceJp] : [], plainTables: [] }
  }
  const effectivePaths: string[] = []
  const plainTables: DataTableDef[] = []
  for (const t of definedTables) {
    const jp = (t.jsonPath ?? (mode === "jsonPath" ? source.jsonPath : undefined))?.trim()
    if (jp) {
      effectivePaths.push(jp)
    } else {
      plainTables.push(t)
    }
  }
  return { effectivePaths, plainTables }
}

function getWebhookNamedTableKeys(ev: Row): string[] {
  const evKeys = Object.keys(ev)
  const arrayKeys = evKeys.filter((k) => Array.isArray(ev[k]))
  if (arrayKeys.length === 0) return []
  const allArraysOfObjects = arrayKeys.every((k) =>
    (ev[k] as unknown[]).every(isPlainRecord),
  )
  if (!allArraysOfObjects) return []
  const isNamed =
    arrayKeys.length === evKeys.length ||
    arrayKeys.some((k) => (ev[k] as unknown[]).length > 0)
  return isNamed ? arrayKeys : []
}

function filterSelectedWebhookEvents(
  events: unknown[],
  respTables: readonly { tableName?: string; activeSheet?: string }[],
  source: DataSourceDef,
): unknown[] {
  const definedTables = source.tables ?? []
  if (respTables.length === 0 || definedTables.length === 0) {
    return events
  }
  const { effectivePaths, plainTables } = getEffectiveTableJsonPathsAndPlainTables(source)
  const plainDefinedKeys = new Set(
    plainTables.flatMap((t) =>
      [t.name, t.id, t.eventName].filter((v): v is string => Boolean(v && v.trim())),
    ),
  )
  const respTableNames = new Set(
    respTables
      .map((t) => t.tableName || t.activeSheet)
      .filter((v): v is string => Boolean(v && v.trim())),
  )
  return events.filter((ev) => {
    if (!isPlainRecord(ev)) return true
    const namedKeys = getWebhookNamedTableKeys(ev)
    if (namedKeys.length === 0) return true
    const hasRespTableKey = namedKeys.some((k) => respTableNames.has(k))
    const hasPlainMatch = namedKeys.some((k) => plainDefinedKeys.has(k))
    if (hasRespTableKey && !hasPlainMatch) {
      if (effectivePaths.length === 0) return false
      const hasJsonPathMatch = effectivePaths.some((jp) => {
        const res = evaluateJsonPath(ev, jp)
        return res !== undefined && (!Array.isArray(res) || res.length > 0)
      })
      if (!hasJsonPathMatch) return false
    }
    return true
  })
}

function parseWebhookEventsToTables(
  events: unknown[],
  source: DataSourceDef,
  respTables: readonly { tableName?: string; activeSheet?: string }[] = [],
): ResolvedTable[] {
  if (events.length === 0) return []
  const respTableNames = new Set(
    respTables
      .map((t) => t.tableName || t.activeSheet)
      .filter((v): v is string => Boolean(v && v.trim())),
  )
  const merged = new Map<string, ResolvedTable>()
  const mentionedTableIds = new Set<string>()
  for (const ev of events) {
    const namedKeys = isPlainRecord(ev) ? getWebhookNamedTableKeys(ev) : []
    const isNamedEvent =
      namedKeys.length > 0 &&
      (respTableNames.size === 0 || namedKeys.some((k) => respTableNames.has(k)))
    const tables = parsePayloadToTables(
      ev,
      source,
      isNamedEvent
        ? { isolateUnmatchedNamedKeys: namedKeys, allowedPlainKeys: namedKeys }
        : isPlainRecord(ev)
          ? { allowedPlainKeys: [], preservePlainRecordRow: true }
          : undefined,
    )
    for (const tbl of tables) {
      if (!isUnmentionedSiblingTable(tbl)) {
        mentionedTableIds.add(tbl.id)
      }
      const existing = merged.get(tbl.id)
      if (!existing) {
        merged.set(tbl.id, {
          ...tbl,
          columns: [...tbl.columns],
          columnTypes: { ...tbl.columnTypes },
          rows: [...tbl.rows],
        })
      } else {
        existing.rows.push(...tbl.rows)
        for (const col of tbl.columns) {
          if (!existing.columns.includes(col)) {
            existing.columns.push(col)
          }
        }
        existing.columnTypes = { ...existing.columnTypes, ...tbl.columnTypes }
        if (!existing.columnSchemas && tbl.columnSchemas) {
          existing.columnSchemas = tbl.columnSchemas
        }
      }
    }
  }
  const result = Array.from(merged.values())
  for (const tbl of result) {
    if (!mentionedTableIds.has(tbl.id)) {
      markUnmentionedSiblingTable(tbl)
    }
  }
  return result
}

/* -------------------------------------------------------------------------- */
/* Database Connection Testing & Connection History Helpers                   */
/* -------------------------------------------------------------------------- */

export function validateInfluxFluxQuery(sql: string | undefined): { ok: true } | { ok: false; error: string } {
  const trimmed = String(sql ?? "").trim()
  if (!trimmed) return { ok: false, error: "请输入 Flux 查询语句" }
  if (!/\brange\s*\(/i.test(trimmed)) {
    return { ok: false, error: "InfluxDB 2 Flux 查询必须包含 range() 时间范围函数" }
  }
  return { ok: true }
}

function buildDbConnectPayload(
  source: DataSourceDef,
  kind: DbKindType,
  vars: Record<string, string>,
) {
  const cfg = asRecord(source.config)
  const connector = String(source.connectorType ?? source.type ?? "")
    .trim()
    .toLowerCase()
    .replace(/^connectors_/, "")
  const meta = getConnectorMeta(source.connectorType ?? source.type)
  const rawPort = typeof cfg.port === "string" ? cfg.port.trim() : cfg.port
  const portNum =
    rawPort === "" || rawPort === undefined || rawPort === null ? NaN : Number(rawPort)
  const port =
    Number.isFinite(portNum) && portNum > 0 ? Math.trunc(portNum) : (meta.defaultPort ?? 0)
  const sqliteBytes =
    kind === "sqlite"
      ? extractBinaryBytesFromConfig(cfg, ["sqliteBytes", "contentBytes"], ["sqliteBase64", "contentBase64"])
      : undefined
  const token = typeof cfg.token === "string" ? interpolateVariables(cfg.token, vars) : undefined
  const influxVersion = typeof cfg.influxVersion === "string" ? cfg.influxVersion.trim() : undefined
  const isInfluxV1 = kind === "influxdb" && influxVersion === "InfluxDB 1"
  const authMode: DbAuthModeType =
    kind === "sqlite"
      ? "none"
      : isInfluxV1
        ? cfg.username || cfg.password
          ? "password"
          : token
            ? "token"
            : "none"
        : kind === "influxdb" || token
          ? "token"
          : kind === "mongodb" && !cfg.username && !cfg.password
            ? "none"
            : "password"
  const explicitServerVersion =
    typeof cfg.serverVersion === "string" && cfg.serverVersion.trim()
      ? cfg.serverVersion.trim()
      : undefined
  const wireFlavor =
    !explicitServerVersion &&
    (kind === "mysql" || kind === "postgres") &&
    connector !== "mysql" &&
    connector !== "postgresql" &&
    connector !== "postgres" &&
    connector !== "pgsql"
      ? connector
      : explicitServerVersion
  const rawSchema = typeof cfg.schema === "string" ? interpolateVariables(cfg.schema, vars).trim() : ""
  const mongoAuthSource =
    kind === "mongodb" && typeof cfg.authSource === "string"
      ? interpolateVariables(cfg.authSource, vars).trim()
      : ""
  const influxRangeStart =
    kind === "influxdb" && typeof cfg.rangeStart === "string"
      ? interpolateVariables(cfg.rangeStart, vars).trim()
      : ""
  const schema =
    kind === "mongodb"
      ? mongoAuthSource || rawSchema
      : kind === "influxdb"
        ? influxRangeStart || rawSchema
        : rawSchema || (kind === "postgres" && cfg.schema === undefined ? "public" : "")

  return {
    kind,
    host: typeof cfg.host === "string" ? interpolateVariables(cfg.host, vars).trim() : "",
    port,
    username: typeof cfg.username === "string" ? interpolateVariables(cfg.username, vars) : "",
    password: typeof cfg.password === "string" ? interpolateVariables(cfg.password, vars) : "",
    database:
      typeof cfg.database === "string" && cfg.database.trim()
        ? interpolateVariables(cfg.database, vars).trim()
        : typeof cfg.defaultDatabase === "string"
          ? interpolateVariables(cfg.defaultDatabase, vars).trim()
          : "",
    schema,
    charset: typeof cfg.charset === "string" ? cfg.charset : "utf8",
    ssl: Boolean(cfg.ssl),
    trustServerCertificate: Boolean(cfg.trustServerCertificate),
    serverVersion: wireFlavor,
    deployment: typeof cfg.deployment === "string" ? cfg.deployment : undefined,
    influxVersion,
    org: typeof cfg.org === "string" ? interpolateVariables(cfg.org, vars) : undefined,
    token,
    authMode,
    ...(sqliteBytes && sqliteBytes.byteLength > 0 ? { sqliteBytes } : {}),
  }
}

function buildHttpSqlBaseUrl(
  source: DataSourceDef,
  cfg: Row,
  defaultPort: number,
  defaultPath: string,
  vars: Record<string, string>,
  projectParamMap: Record<string, string>,
): string {
  const rawEp =
    typeof cfg.endpoint === "string" && cfg.endpoint.trim()
      ? cfg.endpoint.trim()
      : typeof source.endpoint === "string" && source.endpoint.trim()
        ? source.endpoint.trim()
        : ""
  if (rawEp) {
    const interpolated = interpolateVariables(rawEp, vars, projectParamMap).trim()
    if (/^https?:\/\//i.test(interpolated) || interpolated.startsWith("/")) {
      return interpolated
    }
  }
  const rawHost =
    typeof cfg.host === "string" && cfg.host.trim()
      ? interpolateVariables(cfg.host, vars, projectParamMap).trim()
      : "localhost"
  const rawPort = typeof cfg.port === "string" ? cfg.port.trim() : cfg.port
  const parsedPort =
    rawPort === "" || rawPort === undefined || rawPort === null ? NaN : Number(rawPort)
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? Math.trunc(parsedPort) : defaultPort
  const scheme = cfg.ssl ? "https" : "http"
  if (/^https?:\/\//i.test(rawHost)) {
    const cleanHost = rawHost.replace(/\/+$/, "")
    return defaultPath === "/" ? `${cleanHost}/` : `${cleanHost}${defaultPath}`
  }
  const hostAuthority = rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost
  return `${scheme}://${hostAuthority}:${port}${defaultPath}`
}

const WHOLE_TEMPLATE_PLACEHOLDER_RE = /^(\{:[^}]+\}|\{[^}:]+:[^}]+\}|\{\{[^}]+\}\})$/
const HTTP_BRIDGE_URL_RE = /^https?:\/\/[^\s/$.?#][^\s]*$/i
const RELATIVE_BRIDGE_PATH_RE = /^\/(?!\/)[^\s]*$/

export function validateBridgeUrlFormat(
  rawBridge: unknown,
  label = "代理网关地址 (bridgeUrl)",
): string | null {
  const trimmed = String(rawBridge ?? "").trim()
  if (!trimmed) return null
  if (WHOLE_TEMPLATE_PLACEHOLDER_RE.test(trimmed)) return null
  if (HTTP_BRIDGE_URL_RE.test(trimmed)) return null
  return `${label} 必须以 http:// 或 https:// 开头`
}

function isSafeBridgeExecutionUrl(url: string): boolean {
  const trimmed = url.trim()
  if (!trimmed) return false
  return HTTP_BRIDGE_URL_RE.test(trimmed) || RELATIVE_BRIDGE_PATH_RE.test(trimmed)
}

export function assertReadOnlyHttpSql(rawSql: string): void {
  const tokens: Array<{ kind: "word" | "quoted" | "semi" | "lparen" | "other"; value: string }> = []
  const len = rawSql.length
  let i = 0

  while (i < len) {
    const ch = rawSql[i]!
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if ((ch === "-" && rawSql[i + 1] === "-") || ch === "#") {
      i += ch === "#" ? 1 : 2
      while (i < len && rawSql[i] !== "\n") i += 1
      if (i < len && rawSql[i] === "\n") i += 1
      continue
    }
    if (ch === "/" && rawSql[i + 1] === "*") {
      if (rawSql[i + 2] === "!") {
        throw new Error("安全策略拒绝执行条件注释 SQL")
      }
      i += 2
      let closed = false
      while (i + 1 < len) {
        if (rawSql[i] === "*" && rawSql[i + 1] === "/") {
          i += 2
          closed = true
          break
        }
        i += 1
      }
      if (!closed) {
        throw new Error("SQL 块注释未闭合")
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch
      const isQuotedIdent = quote === "`" || quote === '"'
      i += 1
      let buf = ""
      let closed = false
      while (i < len) {
        const cur = rawSql[i]!
        if (isQuotedIdent && cur === "\\" && i + 1 < len) {
          buf += rawSql[i + 1]!
          i += 2
          continue
        }
        if (cur === quote) {
          if (rawSql[i + 1] === quote) {
            if (isQuotedIdent) buf += quote
            i += 2
            continue
          }
          i += 1
          closed = true
          break
        }
        if (isQuotedIdent) buf += cur
        i += 1
      }
      if (!closed) {
        throw new Error("SQL 引号未闭合")
      }
      tokens.push({ kind: isQuotedIdent ? "quoted" : "other", value: buf.toUpperCase() })
      continue
    }
    if (ch === ";") {
      tokens.push({ kind: "semi", value: ";" })
      i += 1
      continue
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", value: "(" })
      i += 1
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i
      i += 1
      while (i < len && /[A-Za-z0-9_]/.test(rawSql[i]!)) i += 1
      tokens.push({ kind: "word", value: rawSql.slice(start, i).toUpperCase() })
      continue
    }
    tokens.push({ kind: "other", value: ch })
    i += 1
  }

  if (tokens.length > 0 && tokens[tokens.length - 1]!.kind === "semi") {
    tokens.pop()
  }
  if (tokens.length === 0) {
    throw new Error("请输入有效的只读 SQL 查询语句")
  }
  if (tokens.some((t) => t.kind === "semi")) {
    throw new Error("仅允许执行单条只读 SQL 查询，禁止多语句执行")
  }

  const first = tokens[0]!
  if (
    first.kind !== "word" ||
    !["SELECT", "WITH", "SHOW", "DESCRIBE", "DESC"].includes(first.value)
  ) {
    throw new Error("仅支持只读查询语句（SELECT / WITH / SHOW / DESCRIBE / DESC）")
  }

  const forbiddenKeywords = new Set([
    "DROP",
    "DELETE",
    "INSERT",
    "UPDATE",
    "ALTER",
    "CREATE",
    "TRUNCATE",
    "ATTACH",
    "DETACH",
    "SYSTEM",
    "KILL",
    "RENAME",
    "EXPLAIN",
    "REPLACE",
    "GRANT",
    "REVOKE",
    "DENY",
    "CALL",
    "EXEC",
    "EXECUTE",
    "MERGE",
    "UPSERT",
    "COPY",
    "VACUUM",
    "REINDEX",
    "CHECKPOINT",
    "LOAD",
    "OUTFILE",
    "DUMPFILE",
    "INTO",
    "SET",
    "USE",
    "LOCK",
    "UNLOCK",
    "SHUTDOWN",
    "PREPARE",
    "DEALLOCATE",
    "DO",
    "PRAGMA",
    "OPTIMIZE",
    "EXCHANGE",
    "WAITFOR",
  ])

  const forbiddenFunctions = new Set([
    "SLEEP",
    "BENCHMARK",
    "PG_SLEEP",
    "WAITFOR",
    "URL",
    "URLCLUSTER",
    "REMOTE",
    "REMOTE_SECURE",
    "REMOTESECURE",
    "CLUSTER",
    "CLUSTERALLREPLICAS",
    "FILE",
    "FILECLUSTER",
    "HDFS",
    "HDFSCLUSTER",
    "S3",
    "S3CLUSTER",
    "GCS",
    "JDBC",
    "ODBC",
    "MYSQL",
    "POSTGRESQL",
    "AZUREBLOBSTORAGE",
    "AZUREBLOBSTORAGECLUSTER",
    "INPUT",
    "EXECUTABLE",
    "EXECUTABLEPOOL",
    "DICTIONARY",
    "COSN",
    "OSS",
    "HIVE",
    "ICEBERG",
    "ICEBERGS3",
    "ICEBERGAZURE",
    "ICEBERGHDFS",
    "DELTALAKE",
    "DELTALAKES3",
    "HUDI",
    "PAIMON",
    "MONGODB",
    "REDIS",
    "SQLITE",
  ])

  for (let idx = 0; idx < tokens.length; idx += 1) {
    const tok = tokens[idx]!
    if (tok.kind !== "word") continue
    if (tokens[idx + 1]?.kind === "lparen" && forbiddenFunctions.has(tok.value)) {
      throw new Error(`安全策略拒绝执行危险 SQL 函数: ${tok.value}()`)
    }
    if (tok.value === "REPLACE" && tokens[idx + 1]?.kind === "lparen") {
      continue
    }
    if (tok.value === "SYSTEM" && tokens[idx + 1]?.value === ".") {
      continue
    }
    if (forbiddenKeywords.has(tok.value)) {
      throw new Error(`安全策略拒绝执行非只读 SQL 关键字: ${tok.value}`)
    }
  }
}

export function appendClickHouseFormat(rawSql: string): string {
  const len = rawSql.length
  let i = 0
  let lastSemiIdx = -1
  let onlyWsOrCommentsAfterLastSemi = false
  const nonCommentWords: string[] = []

  while (i < len) {
    const ch = rawSql[i]!
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if ((ch === "-" && rawSql[i + 1] === "-") || ch === "#") {
      i += ch === "#" ? 1 : 2
      while (i < len && rawSql[i] !== "\n") i += 1
      continue
    }
    if (ch === "/" && rawSql[i + 1] === "*") {
      i += 2
      while (i + 1 < len && !(rawSql[i] === "*" && rawSql[i + 1] === "/")) i += 1
      if (i + 1 < len) i += 2
      else i = len
      continue
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch
      i += 1
      while (i < len) {
        if (rawSql[i] === "\\" && i + 1 < len) {
          i += 2
          continue
        }
        if (rawSql[i] === quote) {
          if (rawSql[i + 1] === quote) {
            i += 2
            continue
          }
          i += 1
          break
        }
        i += 1
      }
      nonCommentWords.push("__LIT__")
      onlyWsOrCommentsAfterLastSemi = false
      continue
    }
    if (ch === ";") {
      lastSemiIdx = i
      onlyWsOrCommentsAfterLastSemi = true
      i += 1
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i
      i += 1
      while (i < len && /[A-Za-z0-9_]/.test(rawSql[i]!)) i += 1
      nonCommentWords.push(rawSql.slice(start, i).toUpperCase())
      onlyWsOrCommentsAfterLastSemi = false
      continue
    }
    nonCommentWords.push(ch)
    onlyWsOrCommentsAfterLastSemi = false
    i += 1
  }

  let cleaned = rawSql.trim()
  if (lastSemiIdx !== -1 && onlyWsOrCommentsAfterLastSemi) {
    cleaned = `${rawSql.slice(0, lastSemiIdx)}${rawSql.slice(lastSemiIdx + 1)}`.trim()
  }
  if (!cleaned) return ""
  const n = nonCommentWords.length
  if (n >= 2 && nonCommentWords[n - 2] === "FORMAT" && /^[A-Z_][A-Z0-9_]*$/.test(nonCommentWords[n - 1]!)) {
    return cleaned
  }
  return `${cleaned}\nFORMAT JSONCompact`
}

function escapeSqlStringLiteral(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/'/g, "\\'")
}

function escapeBacktickSqlIdent(ident: string): string {
  return ident.replace(/\\/g, "\\\\").replace(/`/g, "``")
}

export function parseClickHouseResponse(
  rawData: unknown,
  rawText: string,
  tableName = "sql_result",
): ResolvedTable {
  const trimmedText = rawText.trim()
  let effectiveData: unknown = rawData
  if (
    (effectiveData === undefined || effectiveData === null || typeof effectiveData === "string") &&
    trimmedText
  ) {
    const parsedWhole = tryParseJson(trimmedText)
    if (typeof parsedWhole === "object" && parsedWhole !== null) {
      effectiveData = parsedWhole
    }
  }

  if (isPlainRecord(effectiveData) && typeof effectiveData.exception === "string" && effectiveData.exception.trim()) {
    throw new Error(effectiveData.exception.trim())
  }
  if (isPlainRecord(effectiveData) && Array.isArray(effectiveData.data)) {
    const metaCols = Array.isArray(effectiveData.meta)
      ? effectiveData.meta
          .map((m) => (isPlainRecord(m) && typeof m.name === "string" ? m.name : ""))
          .filter(Boolean)
      : []
    const rawRows = effectiveData.data as unknown[]
    let rows: Row[]
    if (rawRows.length > 0 && Array.isArray(rawRows[0])) {
      rows = rawRows.map((arr) => {
        const values = Array.isArray(arr) ? arr : []
        const obj: Row = {}
        const colCount = Math.max(metaCols.length, values.length)
        for (let i = 0; i < colCount; i += 1) {
          const colName = metaCols[i] ?? `col_${i + 1}`
          obj[colName] = values[i] ?? null
        }
        return obj
      })
    } else {
      rows = rawRows.filter(isPlainRecord)
    }
    const inferred = inferColumnsMeta(rows)
    const columns = metaCols.length > 0 ? metaCols : inferred.columns
    const columnTypes: Record<string, "string" | "number" | "date" | "array" | "boolean"> = {}
    for (const col of columns) {
      columnTypes[col] = inferred.columnTypes[col] ?? "string"
    }
    return {
      id: tableName,
      name: tableName,
      columns,
      columnTypes,
      rows,
    }
  }
  if (trimmedText) {
    const lines = trimmedText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    if (lines.length > 0 && lines.every((l) => l.startsWith("{"))) {
      const ndRows: Row[] = []
      for (const line of lines) {
        const parsed = tryParseJson(line)
        if (isPlainRecord(parsed)) ndRows.push(parsed)
      }
      if (ndRows.length > 0) {
        const inferred = inferColumnsMeta(ndRows)
        return {
          id: tableName,
          name: tableName,
          columns: inferred.columns,
          columnTypes: inferred.columnTypes,
          rows: ndRows,
        }
      }
    }
    if (/\bDB::Exception:/i.test(trimmedText) || /^Code:\s*\d+\./m.test(trimmedText)) {
      throw new Error(trimmedText)
    }
  }
  const fallback = parsePayloadToTables(effectiveData, {
    id: tableName,
    name: tableName,
    type: "clickhouse",
  })
  if (fallback.length > 0) {
    return { ...fallback[0]!, id: tableName, name: tableName }
  }
  return { id: tableName, name: tableName, columns: [], columnTypes: {}, rows: [] }
}

export function parseTdengineResponse(
  rawData: unknown,
  rawText: string,
  tableName = "sql_result",
): ResolvedTable {
  const payload = isPlainRecord(rawData)
    ? rawData
    : isPlainRecord(tryParseJson(rawText))
      ? (tryParseJson(rawText) as Row)
      : null
  if (payload) {
    if (
      (typeof payload.code === "number" && payload.code !== 0) ||
      payload.status === "error"
    ) {
      const desc =
        typeof payload.desc === "string" && payload.desc.trim()
          ? payload.desc.trim()
          : typeof payload.message === "string" && payload.message.trim()
            ? payload.message.trim()
            : `TDengine 查询失败 (code=${String(payload.code ?? "error")})`
      throw new Error(desc)
    }
    const metaCols: string[] = Array.isArray(payload.column_meta)
      ? payload.column_meta
          .map((m) => (Array.isArray(m) && m[0] !== undefined ? String(m[0]) : ""))
          .filter(Boolean)
      : Array.isArray(payload.head)
        ? payload.head.map((h) => String(h))
        : []
    const rawRows = Array.isArray(payload.data) ? (payload.data as unknown[]) : []
    const rows: Row[] = rawRows.map((entry) => {
      if (isPlainRecord(entry)) return entry
      const values = Array.isArray(entry) ? entry : []
      const obj: Row = {}
      const colCount = Math.max(metaCols.length, values.length)
      for (let i = 0; i < colCount; i += 1) {
        const colName = metaCols[i] ?? `col_${i + 1}`
        obj[colName] = values[i] ?? null
      }
      return obj
    })
    const inferred = inferColumnsMeta(rows)
    const columns = metaCols.length > 0 ? metaCols : inferred.columns
    const columnTypes: Record<string, "string" | "number" | "date" | "array" | "boolean"> = {}
    for (const col of columns) {
      columnTypes[col] = inferred.columnTypes[col] ?? "string"
    }
    return {
      id: tableName,
      name: tableName,
      columns,
      columnTypes,
      rows,
    }
  }
  return { id: tableName, name: tableName, columns: [], columnTypes: {}, rows: [] }
}

async function runClickHouseHttpSql(
  source: DataSourceDef,
  sql: string,
  vars: Record<string, string>,
  projectParamMap: Record<string, string>,
  signal?: AbortSignal,
  includeDbQuery = true,
  tableName = "sql_result",
): Promise<{ table: ResolvedTable; rawPayload: unknown; rawText: string; status: number }> {
  assertReadOnlyHttpSql(sql)
  const cfg = asRecord(source.config)
  const url = buildHttpSqlBaseUrl(source, cfg, 8123, "/", vars, projectParamMap)
  const database =
    typeof cfg.database === "string" ? interpolateVariables(cfg.database, vars, projectParamMap).trim() : ""
  const username =
    typeof cfg.username === "string" ? interpolateVariables(cfg.username, vars, projectParamMap) : ""
  const password =
    typeof cfg.password === "string" ? interpolateVariables(cfg.password, vars, projectParamMap) : ""
  const formattedSql = appendClickHouseFormat(sql)
  const res = await executeHttpTransport(
    {
      url,
      method: "POST",
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      ...(includeDbQuery && database ? { query: { database } } : {}),
      ...(username || password
        ? { auth: { type: "basic" as const, username: username || "default", password } }
        : {}),
      body: formattedSql,
      timeoutMs: 15_000,
    },
    signal,
  )
  if (res.status >= 400) {
    const errDetail =
      isPlainRecord(res.data) && typeof res.data.exception === "string"
        ? res.data.exception
        : res.rawText.trim() || `ClickHouse HTTP ${res.status} 请求失败`
    throw new HttpStatusError(res.status, errDetail, res.rawText, res.data)
  }
  const table = parseClickHouseResponse(res.data, res.rawText, tableName)
  return { table, rawPayload: res.data, rawText: res.rawText, status: res.status }
}

async function runTdengineRestSql(
  source: DataSourceDef,
  sql: string,
  vars: Record<string, string>,
  projectParamMap: Record<string, string>,
  signal?: AbortSignal,
  useDatabase = true,
  tableName = "sql_result",
): Promise<{ table: ResolvedTable; rawPayload: unknown; rawText: string; status: number }> {
  assertReadOnlyHttpSql(sql)
  const cfg = asRecord(source.config)
  const database =
    useDatabase && typeof cfg.database === "string"
      ? interpolateVariables(cfg.database, vars, projectParamMap).trim()
      : ""
  let url = buildHttpSqlBaseUrl(source, cfg, 6041, "/rest/sql", vars, projectParamMap)
  if (database && /\/rest\/sql\/?$/i.test(url)) {
    url = `${url.replace(/\/+$/, "")}/${encodeURIComponent(database)}`
  }
  const username =
    typeof cfg.username === "string" ? interpolateVariables(cfg.username, vars, projectParamMap) : ""
  const password =
    typeof cfg.password === "string" ? interpolateVariables(cfg.password, vars, projectParamMap) : ""
  const token =
    typeof cfg.token === "string" ? interpolateVariables(cfg.token, vars, projectParamMap).trim() : ""
  const cleanSql = sql.trim().replace(/;+\s*$/, "")
  const headers: Record<string, string> = { "Content-Type": "text/plain; charset=utf-8" }
  if (token) {
    headers["Authorization"] = `Taosd ${token}`
  }
  const res = await executeHttpTransport(
    {
      url,
      method: "POST",
      headers,
      ...(!token && (username || password)
        ? { auth: { type: "basic" as const, username: username || "root", password } }
        : !token
          ? { auth: { type: "basic" as const, username: "root", password: "" } }
          : {}),
      body: cleanSql,
      timeoutMs: 15_000,
    },
    signal,
  )
  if (res.status >= 400) {
    const errDetail =
      isPlainRecord(res.data) && typeof res.data.desc === "string"
        ? res.data.desc
        : res.rawText.trim() || `TDengine HTTP ${res.status} 请求失败`
    throw new HttpStatusError(res.status, errDetail, res.rawText, res.data)
  }
  const table = parseTdengineResponse(res.data, res.rawText, tableName)
  return { table, rawPayload: res.data, rawText: res.rawText, status: res.status }
}

function joinPlatformUrl(baseUrl: string, apiPath: string): string {
  const base = baseUrl.trim()
  const path = apiPath.trim()
  if (!path) return base
  if (/^https?:\/\//i.test(path)) return path
  const normPath = path.startsWith("/") ? path : `/${path}`
  if (base.replace(/\/+$/, "").endsWith(normPath)) return base
  return `${base.replace(/\/+$/, "")}${normPath}`
}

function buildPlatformHttpRequest(
  source: DataSourceDef,
  connector: string,
  vars: Record<string, string>,
  projectParamMap: Record<string, string>,
): { request: DataProxyRequest | null; error?: string } {
  const cfg = asRecord(source.config)
  const rawEndpoint =
    typeof source.endpoint === "string" && source.endpoint.trim()
      ? source.endpoint
      : typeof cfg.endpoint === "string"
        ? cfg.endpoint
        : ""
  const baseUrl = interpolateVariables(rawEndpoint, vars, projectParamMap).trim()
  if (!baseUrl) {
    return { request: null, error: "请输入平台接口地址" }
  }
  const apiPath =
    typeof cfg.apiPath === "string" ? interpolateVariables(cfg.apiPath, vars, projectParamMap).trim() : ""
  const url = joinPlatformUrl(baseUrl, apiPath)
  const method = (
    (typeof cfg.method === "string" && cfg.method.trim()) ||
    source.method ||
    "GET"
  ).toUpperCase() as DataProxyRequest["method"]

  const headers: Record<string, string> = {
    ...interpolateVariables(source.headers ?? {}, vars, projectParamMap),
  }
  const query: Record<string, string> = {
    ...interpolateVariables(source.query ?? {}, vars, projectParamMap),
  }

  const appKey =
    typeof cfg.appKey === "string" ? interpolateVariables(cfg.appKey, vars, projectParamMap).trim() : ""
  const token =
    typeof cfg.token === "string" ? interpolateVariables(cfg.token, vars, projectParamMap).trim() : ""
  const authMethod = typeof cfg.authMethod === "string" ? cfg.authMethod : "bearer"
  const customHeader =
    typeof cfg.authHeaderName === "string" && cfg.authHeaderName.trim()
      ? cfg.authHeaderName.trim()
      : ""

  let wireAuth: DataProxyRequest["auth"]
  let tokenHeaderName: string | undefined
  if (token) {
    if (authMethod === "apiKey") {
      tokenHeaderName = customHeader || "X-Access-Token"
      wireAuth = { type: "apiKey", header: tokenHeaderName, value: token }
    } else if (authMethod === "appKeyToken") {
      wireAuth = { type: "bearer", token }
      headers["X-Access-Token"] = token
    } else {
      wireAuth = { type: "bearer", token }
    }
  }

  const appKeyHeaderName =
    authMethod === "apiKey"
      ? tokenHeaderName?.toLowerCase() === "x-app-key"
        ? "X-App-Id"
        : "X-App-Key"
      : customHeader || "X-App-Key"
  if (appKey && !Object.keys(headers).some((k) => k.toLowerCase() === appKeyHeaderName.toLowerCase())) {
    headers[appKeyHeaderName] = appKey
  }

  const payloadFields: Record<string, string> = {}
  const bare = connector.replace(/^connectors_/, "")
  if (bare === "shanhaibi-manager" || bare === "shb-data-manager" || bare === "radium-data") {
    const datasetId =
      typeof cfg.datasetId === "string" ? interpolateVariables(cfg.datasetId, vars, projectParamMap).trim() : ""
    if (datasetId) payloadFields.datasetId = datasetId
  }

  let body: unknown = undefined
  if (method === "GET" || method === "HEAD") {
    Object.assign(query, payloadFields)
  } else {
    if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/json"
    }
    body = { ...payloadFields }
  }

  const timeoutNum = Number(cfg.timeoutMs)
  const timeoutMs = Number.isFinite(timeoutNum) && timeoutNum >= 500 ? Math.trunc(timeoutNum) : 15_000

  return {
    request: {
      url,
      method,
      headers,
      query,
      ...(body !== undefined ? { body } : {}),
      ...(wireAuth ? { auth: wireAuth } : {}),
      timeoutMs,
      parseFormat: "json",
    },
  }
}

async function testBridgeDbConnection(
  bridgeUrl: string,
  connector: string,
  metaLabel: string,
  cfg: Row,
  vars: Record<string, string>,
  projectParamMap: Record<string, string>,
  signal?: AbortSignal,
): Promise<DbConnectResponsePayload> {
  try {
    const res = await executeHttpTransport(
      {
        url: bridgeUrl,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: {
          action: "connect",
          connectorType: connector,
          config: interpolateVariables(cfg, vars, projectParamMap),
        },
        timeoutMs: 15_000,
        parseFormat: "json",
      },
      signal,
    )
    if (res.status >= 400) {
      return {
        ok: false,
        databases: [],
        schemas: [],
        tables: [],
        message: `HTTP ${res.status} 代理网关连接失败`,
      }
    }
    const body = isPlainRecord(res.data) ? res.data : {}
    const databases = Array.isArray(body.databases) ? body.databases.map(String) : []
    const schemas = Array.isArray(body.schemas) ? body.schemas.map(String) : []
    const tables = Array.isArray(body.tables)
      ? body.tables
          .map((t) =>
            isPlainRecord(t)
              ? { name: String(t.name ?? ""), kind: String(t.kind ?? "table") }
              : { name: String(t), kind: "table" },
          )
          .filter((t) => Boolean(t.name))
      : []
    const ok = typeof body.ok === "boolean" ? body.ok : true
    const message =
      typeof body.message === "string" && body.message.trim()
        ? body.message
        : ok
          ? `${metaLabel} 代理连接成功`
          : `${metaLabel} 代理连接失败`
    return { ok, databases, schemas, tables, message }
  } catch (err) {
    return {
      ok: false,
      databases: [],
      schemas: [],
      tables: [],
      message: err instanceof Error ? err.message : `${metaLabel} 代理连接失败`,
    }
  }
}

function normalizeExecutionConnector(raw: unknown, fallback = ""): string {
  const trimmed = String(raw ?? "").trim().toLowerCase()
  const bare = (trimmed || fallback).replace(/^connectors_/, "")
  if (bare === "apiv2") return "api"
  if (bare === "post-message") return "postmessage"
  if (bare === "static") return "json"
  if (bare === "dm8") return "dm"
  if (bare === "sap-hana") return "hana"
  if (bare === "shentongdb" || bare === "oscar") return "shentong"
  return bare
}

export async function testDbConnection(
  source: DataSourceDef,
  projectParams?: readonly ProjectParamItem[],
  signal?: AbortSignal,
): Promise<DbConnectResponsePayload> {
  const connector = normalizeExecutionConnector(source.connectorType || source.type)
  const vars = buildVariablesMap(source.variables, projectParams)
  const projectParamMap = buildVariablesMap(undefined, projectParams)
  const cfg = asRecord(source.config)
  const meta = getConnectorMeta(connector)

  if (isPlatformConnectorType(connector)) {
    const { request, error } = buildPlatformHttpRequest(source, connector, vars, projectParamMap)
    if (!request) {
      return { ok: false, databases: [], schemas: [], tables: [], message: error ?? "请输入平台接口地址" }
    }
    try {
      const res = await executeHttpTransport(request, signal)
      if (res.status >= 400) {
        return {
          ok: false,
          databases: [],
          schemas: [],
          tables: [],
          message: `HTTP ${res.status} 平台连接失败`,
        }
      }
      const tables = parsePayloadToTables(res.data, source).map((t) => ({ name: t.name, kind: "table" }))
      return {
        ok: true,
        databases: [],
        schemas: [],
        tables,
        message: `${meta.label} 连接成功`,
      }
    } catch (err) {
      return {
        ok: false,
        databases: [],
        schemas: [],
        tables: [],
        message: err instanceof Error ? err.message : `${meta.label} 连接失败`,
      }
    }
  }

  const explicitBridgeUrl =
    typeof cfg.bridgeUrl === "string" && cfg.bridgeUrl.trim()
      ? interpolateVariables(cfg.bridgeUrl, vars, projectParamMap).trim()
      : ""
  if (explicitBridgeUrl) {
    if (!isSafeBridgeExecutionUrl(explicitBridgeUrl)) {
      return {
        ok: false,
        databases: [],
        schemas: [],
        tables: [],
        message: "代理网关地址 (bridgeUrl) 必须以 http://、https:// 或 / 开头",
      }
    }
    return testBridgeDbConnection(
      explicitBridgeUrl,
      connector,
      meta.label,
      cfg,
      vars,
      projectParamMap,
      signal,
    )
  }

  if (connector === "clickhouse") {
    try {
      const dbRes = await runClickHouseHttpSql(
        source,
        "SHOW DATABASES",
        vars,
        projectParamMap,
        signal,
        false,
        "databases",
      )
      const databases = dbRes.table.rows
        .map((r) => {
          const val = r.name ?? Object.values(r)[0]
          return val !== undefined && val !== null ? String(val) : ""
        })
        .filter(Boolean)
      const selectedDb =
        typeof cfg.database === "string"
          ? interpolateVariables(cfg.database, vars, projectParamMap).trim()
          : ""
      let tables: { name: string; kind: string }[] = []
      if (selectedDb) {
        const tblRes = await runClickHouseHttpSql(
          source,
          `SELECT name, engine FROM system.tables WHERE database = '${escapeSqlStringLiteral(selectedDb)}' ORDER BY name`,
          vars,
          projectParamMap,
          signal,
          true,
          "tables",
        )
        tables = tblRes.table.rows
          .map((r) => ({
            name: String(r.name ?? Object.values(r)[0] ?? ""),
            kind: String(r.engine ?? "").toLowerCase().includes("view") ? "view" : "table",
          }))
          .filter((t) => Boolean(t.name))
      }
      return {
        ok: true,
        databases,
        schemas: [],
        tables,
        message: "ClickHouse 连接成功",
      }
    } catch (err) {
      return {
        ok: false,
        databases: [],
        schemas: [],
        tables: [],
        message: err instanceof Error ? err.message : "ClickHouse 连接失败",
      }
    }
  }

  if (connector === "tdengine") {
    try {
      const dbRes = await runTdengineRestSql(
        source,
        "SHOW DATABASES",
        vars,
        projectParamMap,
        signal,
        false,
        "databases",
      )
      const databases = dbRes.table.rows
        .map((r) => {
          const val = r.name ?? Object.values(r)[0]
          return val !== undefined && val !== null ? String(val) : ""
        })
        .filter(Boolean)
      const selectedDb =
        typeof cfg.database === "string"
          ? interpolateVariables(cfg.database, vars, projectParamMap).trim()
          : ""
      let tables: { name: string; kind: string }[] = []
      if (selectedDb) {
        const tblRes = await runTdengineRestSql(
          source,
          "SHOW TABLES",
          vars,
          projectParamMap,
          signal,
          true,
          "tables",
        )
        tables = tblRes.table.rows
          .map((r) => ({
            name: String(r.table_name ?? r.name ?? Object.values(r)[0] ?? ""),
            kind: "table",
          }))
          .filter((t) => Boolean(t.name))
      }
      return {
        ok: true,
        databases,
        schemas: [],
        tables,
        message: "TDengine 连接成功",
      }
    } catch (err) {
      return {
        ok: false,
        databases: [],
        schemas: [],
        tables: [],
        message: err instanceof Error ? err.message : "TDengine 连接失败",
      }
    }
  }

  const kind = mapConnectorToDbKind(connector)
  if (!kind) {
    const rawBridge =
      typeof cfg.bridgeUrl === "string" && cfg.bridgeUrl.trim()
        ? cfg.bridgeUrl
        : typeof source.endpoint === "string" && source.endpoint.trim()
          ? source.endpoint
          : ""
    const bridgeUrl = rawBridge ? interpolateVariables(rawBridge, vars, projectParamMap).trim() : ""
    if (!bridgeUrl) {
      return {
        ok: false,
        databases: [],
        schemas: [],
        tables: [],
        message: isProprietaryDbConnectorType(connector)
          ? `${meta.label} 需要配置 HTTP SQL 代理网关地址 (bridgeUrl)`
          : `不支持的数据源类型: ${connector}`,
      }
    }
    if (!isSafeBridgeExecutionUrl(bridgeUrl)) {
      return {
        ok: false,
        databases: [],
        schemas: [],
        tables: [],
        message: "代理网关地址 (bridgeUrl) 必须以 http://、https:// 或 / 开头",
      }
    }
    return testBridgeDbConnection(
      bridgeUrl,
      connector,
      meta.label,
      cfg,
      vars,
      projectParamMap,
      signal,
    )
  }

  const payload = buildDbConnectPayload(source, kind, vars)

  if (kind === "mysql" && (!payload.password || payload.password.length === 0)) {
    return {
      ok: false,
      databases: [],
      schemas: [],
      tables: [],
      message: "请输入密码",
    }
  }
  if (kind === "sqlite" && (!payload.sqliteBytes || payload.sqliteBytes.byteLength === 0) && !payload.database) {
    return {
      ok: false,
      databases: [],
      schemas: [],
      tables: [],
      message: "请先选择文件",
    }
  }
  return dataDbApi.connect(payload, signal)
}

export function formatConnectionHistoryLabel(
  entry: Pick<ConnectionHistoryEntry, "host" | "port" | "username" | "alias">,
): string {
  const base = `${entry.host}----${entry.port}----${entry.username || ""}`
  return entry.alias?.trim() ? `${entry.alias.trim()} (${base})` : base
}

export function upsertConnectionHistory(
  history: readonly ConnectionHistoryEntry[],
  input: Omit<ConnectionHistoryEntry, "id" | "updatedAt"> & { id?: string },
): ConnectionHistoryEntry[] {
  const now = new Date().toISOString()
  const existingIdx = history.findIndex(
    (item) =>
      (input.id && item.id === input.id) ||
      (item.connectorType === input.connectorType &&
        item.host === input.host &&
        item.port === input.port &&
        item.username === input.username),
  )
  const nextEntry: ConnectionHistoryEntry = {
    ...input,
    id: input.id ?? (existingIdx >= 0 ? history[existingIdx]!.id : `conn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
    updatedAt: now,
  }
  if (existingIdx >= 0) {
    const copy = [...history]
    copy[existingIdx] = { ...copy[existingIdx], ...nextEntry }
    return copy
  }
  return [nextEntry, ...history].slice(0, 50)
}

export function renameConnectionHistory(
  history: readonly ConnectionHistoryEntry[],
  id: string,
  alias: string,
): ConnectionHistoryEntry[] {
  return history.map((item) =>
    item.id === id ? { ...item, alias: alias.trim(), updatedAt: new Date().toISOString() } : item,
  )
}

export function removeConnectionHistory(
  history: readonly ConnectionHistoryEntry[],
  id: string,
): ConnectionHistoryEntry[] {
  return history.filter((item) => item.id !== id)
}

/* -------------------------------------------------------------------------- */
/* Data Source Execution Pipeline                                             */
/* -------------------------------------------------------------------------- */

export async function executeDataSource(
  source: DataSourceDef,
  context: {
    projectParams?: readonly ProjectParamItem[]
    signal?: AbortSignal
  } = {},
): Promise<DataSourceExecutionResult> {
  const started = Date.now()
  const logs: string[] = []
  const connector = normalizeExecutionConnector(source.connectorType || source.type, "json")
  const vars = buildVariablesMap(source.variables, context.projectParams)
  const projectParamMap = buildVariablesMap(undefined, context.projectParams)

  try {
    if (connector === "api") {
      const rawUrl = source.endpoint ?? ""
      const reqState: NonNullable<PmScriptContext["request"]> = {
        url: rawUrl,
        method: (source.method || "GET").toUpperCase(),
        headers: { ...source.headers },
        query: { ...source.query },
        body: source.body,
      }
      const prePm = createPmContext(vars, reqState, undefined, context.signal)
      await runPmScript(source.preScript, prePm, logs)

      const interpolatedUrl = interpolateVariables(reqState.url, vars, projectParamMap)
      const interpolatedHeaders = interpolateVariables(reqState.headers, vars, projectParamMap)
      const baseQuery = interpolateVariables(reqState.query, vars, projectParamMap)
      const rawBody = interpolateVariables(reqState.body, vars, projectParamMap)
      const preparedBody = prepareApiRequestBody(
        source.bodyMode,
        rawBody,
        source.rawBodyFormat,
        interpolatedHeaders,
      )
      const cfg = asRecord(source.config)
      const signingKey =
        typeof source.signingKey === "string"
          ? source.signingKey
          : typeof cfg.signingKey === "string"
            ? cfg.signingKey
            : undefined
      const signedQuery = applyApiSigning(baseQuery, signingKey)
      const interpolatedAuth = source.auth
        ? interpolateVariables(source.auth, vars, projectParamMap)
        : undefined
      const resolvedAuth = await resolveAuthForRequest(interpolatedAuth, {
        method: reqState.method,
        url: interpolatedUrl,
        headers: preparedBody.headers,
        query: signedQuery,
        body: preparedBody.body,
      })
      const headerWarnings = findNonAsciiHeaderWarnings(resolvedAuth.headers)
      for (const w of headerWarnings) {
        logs.push(`[warn] ${w}`)
      }

      let payload: unknown
      let rawText = ""
      let status = 200
      let resHeaders: Record<string, string> = {}

      if (interpolatedUrl.trim()) {
        const res = await executeHttpTransport(
          {
            url: interpolatedUrl,
            method: reqState.method as DataProxyRequest["method"],
            headers: resolvedAuth.headers,
            query: resolvedAuth.query,
            body: resolvedAuth.body,
            auth: resolvedAuth.wireAuth,
            timeoutMs: 15_000,
          },
          context.signal,
        )
        if (res.status >= 400) {
          throw buildHttpStatusError(res.status, res.rawText, res.data)
        }
        payload = res.data
        rawText = res.rawText
        status = res.status
        resHeaders = res.headers
        const hasDecodedObjectPayload =
          payload !== undefined && payload !== null && typeof payload === "object"
        if (
          (hasJsonContentType(resHeaders) || source.parseMode === "jsonPath") &&
          status !== 204 &&
          !hasDecodedObjectPayload
        ) {
          const parsedJson = parseStrictJson(rawText)
          if (!parsedJson.ok) {
            return {
              sourceId: source.id,
              tables: [],
              rawPayload: rawText,
              rawText,
              status,
              elapsedMs: Date.now() - started,
              logs,
              error: parsedJson.error,
              updatedAt: new Date().toISOString(),
            }
          }
          payload = parsedJson.value
        }
      } else {
        rawText = source.sampleJson || "[]"
        const parsedJson = parseStrictJson(rawText)
        if (!parsedJson.ok) {
          return {
            sourceId: source.id,
            tables: [],
            rawPayload: rawText,
            rawText,
            elapsedMs: Date.now() - started,
            logs,
            error: parsedJson.error,
            updatedAt: new Date().toISOString(),
          }
        }
        payload = parsedJson.value
      }

      const postResState: NonNullable<PmScriptContext["response"]> = {
        code: status,
        status,
        headers: resHeaders,
        data: payload,
        json: () => payload,
        text: () => rawText,
      }
      const postPm = createPmContext(vars, reqState, postResState, context.signal)
      const postResult = await runPmScript(source.postScript, postPm, logs)
      const finalPayload = postResult !== undefined ? postResult : postResState.data

      const tables = parsePayloadToTables(finalPayload, source)
      return {
        sourceId: source.id,
        tables,
        rawPayload: finalPayload,
        rawText,
        status,
        elapsedMs: Date.now() - started,
        logs,
        ...(headerWarnings.length > 0 ? { warnings: headerWarnings } : {}),
        updatedAt: new Date().toISOString(),
      }
    }

    if (connector === "csv" || connector === "excel") {
      const cfg = asRecord(source.config)
      const contentBytes = extractBinaryBytesFromConfig(cfg, ["contentBytes"], [])
      const contentText = typeof cfg.contentText === "string" ? cfg.contentText : ""
      const contentBase64 = typeof cfg.contentBase64 === "string" ? cfg.contentBase64 : ""
      const delimiter = typeof cfg.delimiter === "string" && cfg.delimiter ? cfg.delimiter : ","
      const sheetName = typeof cfg.sheetName === "string" && cfg.sheetName ? cfg.sheetName : undefined
      const headerRow = cfg.headerRow !== false
      const csvEncoding =
        typeof cfg.encoding === "string" && cfg.encoding.trim()
          ? cfg.encoding.trim().toLowerCase()
          : "utf-8"
      const isGbkCsv =
        connector === "csv" &&
        (csvEncoding === "gbk" ||
          csvEncoding === "gb18030" ||
          csvEncoding === "gb2312" ||
          csvEncoding === "cp936")
      const filename = typeof cfg.filename === "string" ? cfg.filename : undefined
      const rawEndpoint =
        typeof source.endpoint === "string"
          ? interpolateVariables(source.endpoint, vars, projectParamMap).trim()
          : ""

      let payload: unknown = null
      let rawTextOut = ""

      if (contentBytes && (contentBytes.byteLength > 0 || connector === "csv")) {
        let csvValidatedText: string | undefined
        if (connector === "csv") {
          const decodedCheck = isGbkCsv
            ? decodeCsvBytesWithEncoding(contentBytes, csvEncoding)
            : validateCsvUtf8Bytes(contentBytes)
          if (!decodedCheck.ok) {
            return {
              sourceId: source.id,
              tables: [],
              rawPayload: null,
              rawText: "",
              elapsedMs: Date.now() - started,
              logs,
              error: decodedCheck.error,
              updatedAt: new Date().toISOString(),
            }
          }
          csvValidatedText = decodedCheck.text
        }
        const excelFormat = connector === "excel" ? detectExcelFormat(filename, contentBytes) : "csv"
        try {
          const parsed = await dataParseApi.parse(
            {
              format: excelFormat,
              filename,
              ...(isGbkCsv && csvValidatedText !== undefined
                ? { contentText: csvValidatedText }
                : { contentBytes }),
              delimiter,
              sheetName,
              headerRow,
            },
            context.signal,
          )
          payload = parsed
          rawTextOut = csvValidatedText ?? JSON.stringify(parsed)
        } catch (err) {
          if (connector === "csv" && csvValidatedText !== undefined) {
            const localParsed = parseCsvTextLocal(csvValidatedText, delimiter, headerRow)
            payload = { ...localParsed, tables: [localParsed] }
            rawTextOut = csvValidatedText
          } else {
            throw err
          }
        }
      } else if (
        contentText ||
        contentBase64 ||
        (connector === "csv" &&
          !rawEndpoint &&
          (typeof cfg.contentText === "string" || typeof cfg.contentBase64 === "string"))
      ) {
        const decodedBytes = !contentText && contentBase64 ? base64ToBytes(contentBase64) : undefined
        let csvValidatedText = contentText
        if (connector === "csv" && decodedBytes && decodedBytes.byteLength > 0) {
          const decodedCheck = isGbkCsv
            ? decodeCsvBytesWithEncoding(decodedBytes, csvEncoding)
            : validateCsvUtf8Bytes(decodedBytes)
          if (!decodedCheck.ok) {
            return {
              sourceId: source.id,
              tables: [],
              rawPayload: null,
              rawText: "",
              elapsedMs: Date.now() - started,
              logs,
              error: decodedCheck.error,
              updatedAt: new Date().toISOString(),
            }
          }
          csvValidatedText = decodedCheck.text
        }
        const excelFormat =
          connector === "excel" ? detectExcelFormat(filename, decodedBytes) : "csv"
        try {
          const parsed = await dataParseApi.parse(
            {
              format: excelFormat,
              filename,
              ...(isGbkCsv && csvValidatedText
                ? { contentText: csvValidatedText }
                : {
                    ...(contentText ? { contentText } : {}),
                    ...(contentBase64 ? { contentBase64 } : {}),
                  }),
              delimiter,
              sheetName,
              headerRow,
            },
            context.signal,
          )
          payload = parsed
          rawTextOut = csvValidatedText || JSON.stringify(parsed)
        } catch (err) {
          if (connector === "csv" && csvValidatedText !== undefined) {
            const localParsed = parseCsvTextLocal(csvValidatedText, delimiter, headerRow)
            payload = { ...localParsed, tables: [localParsed] }
            rawTextOut = csvValidatedText
          } else {
            throw err
          }
        }
      } else if (rawEndpoint) {
        const res = await executeHttpTransport(
          {
            url: rawEndpoint,
            method: "GET",
            headers: interpolateVariables(source.headers ?? {}, vars, projectParamMap),
            query: interpolateVariables(source.query ?? {}, vars, projectParamMap),
            auth: source.auth
              ? ((await resolveAuthForRequest(
                  interpolateVariables(source.auth, vars, projectParamMap),
                  {
                    method: "GET",
                    url: rawEndpoint,
                    headers: {},
                    query: {},
                  },
                )).wireAuth)
              : undefined,
            timeoutMs: 15_000,
            parseFormat:
              connector === "csv"
                ? "csv"
                : connector === "excel"
                  ? /\.xls(?:$|[?#])/i.test(rawEndpoint)
                    ? "xls"
                    : "xlsx"
                  : "json",
          },
          context.signal,
        )
        if (res.status >= 400) {
          throw buildHttpStatusError(res.status, res.rawText, res.data)
        }
        rawTextOut = res.rawText
        if (connector === "csv") {
          const trimmedText = res.rawText.trim()
          if (trimmedText && !trimmedText.startsWith("[") && !trimmedText.startsWith("{")) {
            const localParsed = parseCsvTextLocal(res.rawText, delimiter, headerRow)
            payload = { ...localParsed, tables: [localParsed] }
          } else {
            payload = res.data
          }
        } else {
          payload = res.data
        }
      } else {
        const hasPopulatedInlineTables = Boolean(
          source.tables?.some((t) => Array.isArray(t.rows) && t.rows.length > 0),
        )
        if (hasPopulatedInlineTables) {
          const inlineTables = resolveStaticSourceTables(source)
          const rawJson = source.sampleJson || JSON.stringify(inlineTables[0]?.rows ?? [])
          return {
            sourceId: source.id,
            tables: inlineTables,
            rawPayload: inlineTables.length === 1 ? inlineTables[0]!.rows : { tables: inlineTables },
            rawText: rawJson,
            elapsedMs: Date.now() - started,
            logs,
            updatedAt: new Date().toISOString(),
          }
        }
        const sample = source.sampleJson || "[]"
        const trimmed = sample.trim()
        rawTextOut = sample
        if (connector === "csv" && trimmed && !trimmed.startsWith("[") && !trimmed.startsWith("{")) {
          const localParsed = parseCsvTextLocal(sample, delimiter, headerRow)
          payload = { ...localParsed, tables: [localParsed] }
        } else {
          payload = tryParseJson(sample)
        }
      }
      const tables = parsePayloadToTables(payload, source)
      return {
        sourceId: source.id,
        tables,
        rawPayload: payload,
        rawText: rawTextOut || (typeof payload === "string" ? payload : JSON.stringify(payload)),
        elapsedMs: Date.now() - started,
        logs,
        updatedAt: new Date().toISOString(),
      }
    }

    if (connector === "json") {
      const cfg = asRecord(source.config)
      const contentBytes = extractBinaryBytesFromConfig(cfg, ["contentBytes"], [])
      const contentBase64 = typeof cfg.contentBase64 === "string" ? cfg.contentBase64 : ""
      const filename = typeof cfg.filename === "string" ? cfg.filename : undefined
      const rawEndpoint =
        typeof source.endpoint === "string"
          ? interpolateVariables(source.endpoint, vars, projectParamMap).trim()
          : ""

      if ((contentBytes && contentBytes.byteLength > 0) || contentBase64) {
        const effectiveBytes = contentBytes ?? base64ToBytes(contentBase64)
        const utf8 = validateCsvUtf8Bytes(effectiveBytes)
        const decodedText = utf8.ok ? utf8.text : new TextDecoder().decode(effectiveBytes)
        try {
          const parsed = await dataParseApi.parse(
            {
              format: "json",
              filename,
              contentBytes: effectiveBytes,
            },
            context.signal,
          )
          const tables = parsePayloadToTables(parsed, source)
          return {
            sourceId: source.id,
            tables,
            rawPayload: parsed,
            rawText: decodedText || JSON.stringify(parsed),
            elapsedMs: Date.now() - started,
            logs,
            updatedAt: new Date().toISOString(),
          }
        } catch (err) {
          const parsedJson = parseStrictJson(decodedText)
          if (!parsedJson.ok) {
            return {
              sourceId: source.id,
              tables: [],
              rawPayload: decodedText,
              rawText: decodedText,
              elapsedMs: Date.now() - started,
              logs,
              error: err instanceof Error ? err.message : parsedJson.error,
              updatedAt: new Date().toISOString(),
            }
          }
          const tables = parsePayloadToTables(parsedJson.value, source)
          return {
            sourceId: source.id,
            tables,
            rawPayload: parsedJson.value,
            rawText: decodedText,
            elapsedMs: Date.now() - started,
            logs,
            updatedAt: new Date().toISOString(),
          }
        }
      }

      if (rawEndpoint) {
        const res = await executeHttpTransport(
          {
            url: rawEndpoint,
            method: "GET",
            headers: interpolateVariables(source.headers ?? {}, vars, projectParamMap),
            query: interpolateVariables(source.query ?? {}, vars, projectParamMap),
            auth: undefined,
            timeoutMs: 15_000,
          },
          context.signal,
        )
        if (res.status >= 400) {
          throw buildHttpStatusError(res.status, res.rawText, res.data)
        }
        if (res.data !== undefined && res.data !== null && typeof res.data === "object") {
          const tables = parsePayloadToTables(res.data, source)
          return {
            sourceId: source.id,
            tables,
            rawPayload: res.data,
            rawText: res.rawText || JSON.stringify(res.data),
            status: res.status,
            elapsedMs: Date.now() - started,
            logs,
            updatedAt: new Date().toISOString(),
          }
        }
        const parsedJson = parseStrictJson(res.rawText)
        if (!parsedJson.ok) {
          return {
            sourceId: source.id,
            tables: [],
            rawPayload: res.rawText,
            rawText: res.rawText,
            status: res.status,
            elapsedMs: Date.now() - started,
            logs,
            error: parsedJson.error,
            updatedAt: new Date().toISOString(),
          }
        }
        const tables = parsePayloadToTables(parsedJson.value, source)
        return {
          sourceId: source.id,
          tables,
          rawPayload: parsedJson.value,
          rawText: res.rawText || JSON.stringify(parsedJson.value),
          status: res.status,
          elapsedMs: Date.now() - started,
          logs,
          updatedAt: new Date().toISOString(),
        }
      }

      if (
        !(typeof cfg.rawText === "string" && cfg.rawText.trim()) &&
        source.tables &&
        (source.tables.length > 1 || !(typeof source.sampleJson === "string" && source.sampleJson.trim())) &&
        source.tables.some((t) => Array.isArray(t.rows) && t.rows.length > 0)
      ) {
        const inlineTables = resolveStaticSourceTables(source)
        return {
          sourceId: source.id,
          tables: inlineTables,
          rawPayload: inlineTables.length === 1 ? inlineTables[0]!.rows : { tables: inlineTables },
          rawText: source.sampleJson || JSON.stringify(inlineTables[0]?.rows ?? []),
          elapsedMs: Date.now() - started,
          logs,
          updatedAt: new Date().toISOString(),
        }
      }
      const rawText =
        typeof cfg.rawText === "string" && cfg.rawText.trim()
          ? cfg.rawText
          : source.sampleJson || "[]"
      const parsedJson = parseStrictJson(rawText)
      if (!parsedJson.ok) {
        return {
          sourceId: source.id,
          tables: [],
          rawPayload: rawText,
          rawText,
          elapsedMs: Date.now() - started,
          logs,
          error: parsedJson.error,
          updatedAt: new Date().toISOString(),
        }
      }
      const tables = parsePayloadToTables(parsedJson.value, source)
      return {
        sourceId: source.id,
        tables,
        rawPayload: parsedJson.value,
        rawText,
        elapsedMs: Date.now() - started,
        logs,
        updatedAt: new Date().toISOString(),
      }
    }

    if (connector === "websocket") {
      const cfg = asRecord(source.config)
      const rawEndpoint = (source.endpoint || String(cfg.endpoint ?? "")).trim()
      if (rawEndpoint) {
        const wsCheck = validateWebSocketConfig(source, context.projectParams)
        if (!wsCheck.ok) {
          return {
            sourceId: source.id,
            tables: [],
            rawPayload: null,
            rawText: "",
            elapsedMs: Date.now() - started,
            logs,
            error: wsCheck.errors[0] ?? "WebSocket 配置无效",
            updatedAt: new Date().toISOString(),
          }
        }
        if (typeof WebSocket === "undefined") {
          return {
            sourceId: source.id,
            tables: [],
            rawPayload: null,
            rawText: "",
            elapsedMs: Date.now() - started,
            logs,
            error: "当前运行环境不支持 WebSocket 连接",
            updatedAt: new Date().toISOString(),
          }
        }
        const isSocketIo = cfg.protocol === "Socket.io"
        const wsMode = cfg.wsMode === "push" ? "push" : "pull"
        const interpolatedEndpoint = interpolateVariables(rawEndpoint, vars, projectParamMap).trim()
        const endpoint = isSocketIo ? buildSocketIoUrl(interpolatedEndpoint) : interpolatedEndpoint
        const protocols =
          !isSocketIo && typeof cfg.protocols === "string" && cfg.protocols.trim()
            ? cfg.protocols.split(",").map((s) => s.trim()).filter(Boolean)
            : undefined

        const wsFrame = await new Promise<{ payload: unknown; rawText: string }>((resolve, reject) => {
          let settled = false
          let ws: WebSocket | null = null
          const timer = setTimeout(() => {
            if (settled) return
            settled = true
            try { ws?.close() } catch { /* ignore */ }
            reject(new Error(`WebSocket 连接超时 (${endpoint})`))
          }, 5000)
          const onAbort = () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            try { ws?.close() } catch { /* ignore */ }
            reject(new Error("WebSocket 请求已取消"))
          }
          context.signal?.addEventListener("abort", onAbort, { once: true })

          const finish = (payload: unknown, rawText: string) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            context.signal?.removeEventListener("abort", onAbort)
            try { ws?.close() } catch { /* ignore */ }
            resolve({ payload, rawText })
          }

          const emitPullRequests = () => {
            if (wsMode !== "pull" || typeof ws?.send !== "function") return
            const tables = source.tables ?? []
            if (isSocketIo) {
              if (tables.length > 0) {
                for (const tbl of tables) {
                  const evName = interpolateVariables(tbl.eventName || tbl.name || "table", vars, projectParamMap)
                  const paramsStr = interpolateVariables(
                    tbl.eventParams ?? (typeof cfg.eventParams === "string" ? cfg.eventParams : ""),
                    vars,
                    projectParamMap,
                  )
                  const paramsObj = parseEventParamsString(paramsStr)
                  ws.send(`42${JSON.stringify([evName, paramsObj])}`)
                }
              } else {
                const evName = interpolateVariables(
                  typeof cfg.eventName === "string" && cfg.eventName ? cfg.eventName : "table",
                  vars,
                  projectParamMap,
                )
                const paramsStr = interpolateVariables(
                  typeof cfg.eventParams === "string" ? cfg.eventParams : "",
                  vars,
                  projectParamMap,
                )
                ws.send(`42${JSON.stringify([evName, parseEventParamsString(paramsStr)])}`)
              }
            } else {
              if (tables.length > 0) {
                for (const tbl of tables) {
                  const eventName = interpolateVariables(
                    tbl.eventName ||
                      (tables.length > 1 ? tbl.name : "") ||
                      (typeof cfg.eventName === "string" ? cfg.eventName : ""),
                    vars,
                    projectParamMap,
                  )
                  const rawParams =
                    tbl.eventParams ??
                    (typeof cfg.eventParams === "string" ? cfg.eventParams : "")
                  if (eventName || rawParams) {
                    const interpolatedParams = interpolateVariables(rawParams, vars, projectParamMap)
                    ws.send(
                      JSON.stringify({
                        ...(eventName ? { event: eventName } : {}),
                        params: parseEventParamsString(interpolatedParams),
                      }),
                    )
                  }
                }
              } else {
                const eventName = interpolateVariables(
                  typeof cfg.eventName === "string" ? cfg.eventName : "",
                  vars,
                  projectParamMap,
                )
                const rawParams = typeof cfg.eventParams === "string" ? cfg.eventParams : ""
                if (eventName || rawParams) {
                  const interpolatedParams = interpolateVariables(rawParams, vars, projectParamMap)
                  ws.send(
                    JSON.stringify({
                      ...(eventName ? { event: eventName } : {}),
                      params: parseEventParamsString(interpolatedParams),
                    }),
                  )
                }
              }
            }
          }

          try {
            ws = new WebSocket(endpoint, protocols)
            ws.binaryType = "arraybuffer"
            if (!isSocketIo) {
              ws.onopen = () => {
                emitPullRequests()
              }
            }
            ws.onmessage = (event) => {
              if (typeof event.data === "string") {
                if (isSocketIo) {
                  const frame = parseSocketIoFrame(event.data)
                  if (frame.type === "open") {
                    if (typeof ws?.send === "function") ws.send("40")
                    return
                  }
                  if (frame.type === "ping") {
                    if (typeof ws?.send === "function") ws.send("3")
                    return
                  }
                  if (frame.type === "connect") {
                    emitPullRequests()
                    return
                  }
                  if (frame.type === "event") {
                    const wrapped = { [frame.eventName]: frame.payload }
                    finish(wrapped, event.data)
                    return
                  }
                }
                finish(tryParseJson(event.data), event.data)
                return
              }
              if (event.data instanceof ArrayBuffer) {
                const decoded = decodeWsBinaryBytes(new Uint8Array(event.data))
                finish(decoded.payload, decoded.rawText)
                return
              }
              if (ArrayBuffer.isView(event.data)) {
                const decoded = decodeWsBinaryBytes(
                  new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength),
                )
                finish(decoded.payload, decoded.rawText)
                return
              }
              if (typeof Blob !== "undefined" && event.data instanceof Blob) {
                void event.data.arrayBuffer().then(
                  (buf) => {
                    const decoded = decodeWsBinaryBytes(new Uint8Array(buf))
                    finish(decoded.payload, decoded.rawText)
                  },
                  (err) => {
                    if (settled) return
                    settled = true
                    clearTimeout(timer)
                    context.signal?.removeEventListener("abort", onAbort)
                    try { ws?.close() } catch { /* ignore */ }
                    reject(err instanceof Error ? err : new Error(String(err)))
                  },
                )
                return
              }
              finish(event.data, JSON.stringify(event.data))
            }
            ws.onerror = () => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              context.signal?.removeEventListener("abort", onAbort)
              try { ws?.close() } catch { /* ignore */ }
              reject(new Error(`WebSocket 连接错误 (${endpoint})`))
            }
            ws.onclose = (ev) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              context.signal?.removeEventListener("abort", onAbort)
              reject(new Error(`WebSocket 连接已关闭 (${endpoint}${ev?.code ? `, code=${ev.code}` : ""})`))
            }
          } catch (err) {
            settled = true
            clearTimeout(timer)
            context.signal?.removeEventListener("abort", onAbort)
            reject(err instanceof Error ? err : new Error(String(err)))
          }
        })
        const tables = parsePayloadToTables(wsFrame.payload, source)
        return {
          sourceId: source.id,
          tables,
          rawPayload: wsFrame.payload,
          rawText: wsFrame.rawText,
          elapsedMs: Date.now() - started,
          logs,
          updatedAt: new Date().toISOString(),
        }
      }
      if (
        !(typeof cfg.rawText === "string" && cfg.rawText.trim()) &&
        source.tables &&
        (source.tables.length > 1 || !(typeof source.sampleJson === "string" && source.sampleJson.trim())) &&
        source.tables.some((t) => Array.isArray(t.rows) && t.rows.length > 0)
      ) {
        const inlineTables = resolveStaticSourceTables(source)
        return {
          sourceId: source.id,
          tables: inlineTables,
          rawPayload: inlineTables.length === 1 ? inlineTables[0]!.rows : { tables: inlineTables },
          rawText: source.sampleJson || JSON.stringify(inlineTables[0]?.rows ?? []),
          elapsedMs: Date.now() - started,
          logs,
          updatedAt: new Date().toISOString(),
        }
      }
      const rawText =
        typeof cfg.rawText === "string" && cfg.rawText.trim()
          ? cfg.rawText
          : source.sampleJson || "[]"
      const payload = tryParseJson(rawText)
      const tables = parsePayloadToTables(payload, source)
      return {
        sourceId: source.id,
        tables,
        rawPayload: payload,
        rawText,
        elapsedMs: Date.now() - started,
        logs,
        updatedAt: new Date().toISOString(),
      }
    }

    if (connector === "webhook") {
      const cfg = asRecord(source.config)
      const rawEndpoint = String(source.endpoint || cfg.endpoint || "").trim()
      const hasConfiguredTarget = Boolean(
        rawEndpoint ||
          (typeof cfg.projectId === "string" && cfg.projectId.trim()) ||
          (typeof cfg.channel === "string" && cfg.channel.trim()),
      )
      const target = extractWebhookTarget(source)
      if (target) {
        const streamMode = cfg.streamMode === "append" ? "append" : "replace"
        const maxRows = resolveStreamMaxRows("webhook", cfg.maxRows)
        const resp = await dataWebhookApi.poll(
          {
            projectId: target.projectId,
            channel: target.channel,
            clear: streamMode !== "append",
            maxRows,
          },
          context.signal,
        )
        const definedTables = source.tables ?? []
        const hasMultiTables = definedTables.length > 1
        const hasCustomEventName = definedTables.some((t) =>
          Boolean(t.eventName && t.eventName !== t.name),
        )
        const hasJsonPath = hasConfiguredJsonPath(source)
        const hasExtraFields = definedTables.length > 0 && hasConfiguredExtraFields(source)
        const filteredEvents =
          resp.events.length > 0
            ? filterSelectedWebhookEvents(resp.events, resp.tables, source)
            : resp.events
        const hasFilteredOutEvents = filteredEvents.length !== resp.events.length
        const useEvents =
          resp.events.length > 0 &&
          (resp.tables.length === 0 ||
            hasJsonPath ||
            hasExtraFields ||
            hasMultiTables ||
            hasCustomEventName ||
            hasFilteredOutEvents)
        const isEmptyPoll = resp.events.length === 0 && resp.tables.length === 0
        const hasSourceRows = Boolean(source.tables?.some((t) => (t.rows?.length ?? 0) > 0))
        let tables: ResolvedTable[]
        if (isEmptyPoll && hasSourceRows) {
          tables = (source.tables ?? []).map((t) => {
            const rows = Array.isArray(t.rows) ? t.rows : []
            const inferred = inferColumnsMeta(rows, t.columnTypes)
            return {
              id: t.id,
              name: t.name,
              jsonPath: t.jsonPath,
              columns: t.columns && t.columns.length > 0 ? t.columns : inferred.columns,
              columnTypes: t.columnTypes ?? inferred.columnTypes,
              columnSchemas: t.columnSchemas,
              rows,
            }
          })
        } else {
          const allEventsFilteredOut = useEvents && filteredEvents.length === 0
          const rawTables = useEvents
            ? filteredEvents.length > 0
              ? parseWebhookEventsToTables(filteredEvents, source, resp.tables)
              : parsePayloadToTables([], source)
            : resp.tables.length > 0
              ? parsePayloadToTables({ tables: resp.tables }, source)
              : parsePayloadToTables([], source)
          if (streamMode === "replace" && allEventsFilteredOut) {
            for (const tbl of rawTables) {
              markUnmentionedSiblingTable(tbl)
            }
          }
          if (streamMode === "replace" && rawTables.some(isUnmentionedSiblingTable)) {
            tables = rawTables.map((tbl) => {
              if (!isUnmentionedSiblingTable(tbl)) return tbl
              const prevDef = source.tables?.find(
                (t) => t.id === tbl.id || t.name === tbl.name,
              )
              if (
                prevDef &&
                ((prevDef.rows?.length ?? 0) > 0 || (prevDef.columns?.length ?? 0) > 0)
              ) {
                const rows = Array.isArray(prevDef.rows) ? prevDef.rows : []
                const inferred = inferColumnsMeta(rows, prevDef.columnTypes)
                const preserved: ResolvedTable = {
                  ...tbl,
                  columns:
                    prevDef.columns && prevDef.columns.length > 0
                      ? prevDef.columns
                      : tbl.columns.length > 0
                        ? tbl.columns
                        : inferred.columns,
                  columnTypes:
                    prevDef.columnTypes ??
                    (Object.keys(tbl.columnTypes).length > 0
                      ? tbl.columnTypes
                      : inferred.columnTypes),
                  columnSchemas: prevDef.columnSchemas ?? tbl.columnSchemas,
                  rows,
                }
                markUnmentionedSiblingTable(preserved)
                return preserved
              }
              return tbl
            })
          } else {
            tables = rawTables
          }
        }
        return {
          sourceId: source.id,
          tables,
          rawPayload: resp,
          rawText: JSON.stringify(resp),
          elapsedMs: Date.now() - started,
          logs,
          updatedAt: new Date().toISOString(),
        }
      }
      if (hasConfiguredTarget) {
        return {
          sourceId: source.id,
          tables: [],
          rawPayload: null,
          rawText: "",
          elapsedMs: Date.now() - started,
          logs,
          error: "Webhook 地址或通道配置无效，需要有效的 /api/webhooks/{projectId}/{channel}",
          updatedAt: new Date().toISOString(),
        }
      }
      if (
        !(typeof cfg.rawText === "string" && cfg.rawText.trim()) &&
        source.tables &&
        (source.tables.length > 1 || !(typeof source.sampleJson === "string" && source.sampleJson.trim())) &&
        source.tables.some((t) => Array.isArray(t.rows) && t.rows.length > 0)
      ) {
        const inlineTables = resolveStaticSourceTables(source)
        return {
          sourceId: source.id,
          tables: inlineTables,
          rawPayload: inlineTables.length === 1 ? inlineTables[0]!.rows : { tables: inlineTables },
          rawText: source.sampleJson || JSON.stringify(inlineTables[0]?.rows ?? []),
          elapsedMs: Date.now() - started,
          logs,
          updatedAt: new Date().toISOString(),
        }
      }
      const rawText =
        typeof cfg.rawText === "string" && cfg.rawText.trim()
          ? cfg.rawText
          : source.sampleJson || "[]"
      const payload = tryParseJson(rawText)
      const tables = parsePayloadToTables(payload, source)
      return {
        sourceId: source.id,
        tables,
        rawPayload: payload,
        rawText,
        elapsedMs: Date.now() - started,
        logs,
        updatedAt: new Date().toISOString(),
      }
    }

    if (connector === "postmessage") {
      const cfg = asRecord(source.config)
      if (
        !(typeof cfg.rawText === "string" && cfg.rawText.trim()) &&
        source.tables &&
        (source.tables.length > 1 || !(typeof source.sampleJson === "string" && source.sampleJson.trim())) &&
        source.tables.some((t) => Array.isArray(t.rows) && t.rows.length > 0)
      ) {
        const inlineTables = resolveStaticSourceTables(source)
        return {
          sourceId: source.id,
          tables: inlineTables,
          rawPayload: inlineTables.length === 1 ? inlineTables[0]!.rows : { tables: inlineTables },
          rawText: source.sampleJson || JSON.stringify(inlineTables[0]?.rows ?? []),
          elapsedMs: Date.now() - started,
          logs,
          updatedAt: new Date().toISOString(),
        }
      }
      const rawText =
        typeof cfg.rawText === "string" && cfg.rawText.trim()
          ? cfg.rawText
          : source.sampleJson || "[]"
      const payload = tryParseJson(rawText)
      const tables = parsePayloadToTables(payload, source)
      return {
        sourceId: source.id,
        tables,
        rawPayload: payload,
        rawText,
        elapsedMs: Date.now() - started,
        logs,
        updatedAt: new Date().toISOString(),
      }
    }

    // Platform connector (shb-data-manager / shanhaibi-manager)
    const cfg = asRecord(source.config)
    if (isPlatformConnectorType(connector)) {
      const { request, error } = buildPlatformHttpRequest(source, connector, vars, projectParamMap)
      if (request) {
        const res = await executeHttpTransport(request, context.signal)
        if (res.status >= 400) {
          throw buildHttpStatusError(res.status, res.rawText, res.data)
        }
        const tables = parsePayloadToTables(res.data, source)
        return {
          sourceId: source.id,
          tables,
          rawPayload: res.data,
          rawText: res.rawText,
          status: res.status,
          elapsedMs: Date.now() - started,
          logs,
          updatedAt: new Date().toISOString(),
        }
      }
      const hasFallbackSample = Boolean(
        cfg.cachedData !== undefined ||
          (typeof cfg.rawText === "string" && cfg.rawText.trim()) ||
          (source.sampleJson && source.sampleJson.trim() !== "" && source.sampleJson.trim() !== "[]"),
      )
      if (!hasFallbackSample) {
        return {
          sourceId: source.id,
          tables: [],
          rawPayload: null,
          rawText: "",
          elapsedMs: Date.now() - started,
          logs,
          error: error ?? "请输入平台接口地址",
          updatedAt: new Date().toISOString(),
        }
      }
    }

    // HTTP-SQL DB Execution (ClickHouse :8123, TDengine :6041 REST /rest/sql) via /api/data-proxy
    // Checked BEFORE bridgeUrl fallback so source.endpoint / cfg.endpoint is never hijacked by bridgeUrl
    const dbKind = mapConnectorToDbKind(connector)
    const explicitBridgeUrl =
      typeof cfg.bridgeUrl === "string" && cfg.bridgeUrl.trim()
        ? interpolateVariables(cfg.bridgeUrl, vars, projectParamMap).trim()
        : ""
    if (isHttpSqlConnectorType(connector) && !explicitBridgeUrl) {
      const bare = connector.replace(/^connectors_/, "")
      const tableSql = source.tables?.find((t) => typeof t.sql === "string" && t.sql.trim().length > 0)?.sql
      const effectiveSqlRaw = typeof cfg.sql === "string" && cfg.sql.trim() ? cfg.sql : tableSql
      const selectedTables = Array.isArray(cfg.selectedTables)
        ? cfg.selectedTables.map(String).filter(Boolean)
        : []
      const rawMode =
        typeof cfg.mode === "string"
          ? cfg.mode.toLowerCase()
          : effectiveSqlRaw && selectedTables.length === 0
            ? "sql"
            : "tables"
      const maxRowsNum = Number(cfg.maxRows)
      const maxRows = Number.isFinite(maxRowsNum) && maxRowsNum > 0 ? Math.trunc(maxRowsNum) : 1000
      const database =
        typeof cfg.database === "string"
          ? interpolateVariables(cfg.database, vars, projectParamMap).trim()
          : ""

      if (rawMode === "sql" && typeof effectiveSqlRaw === "string" && effectiveSqlRaw.trim()) {
        const sqlText = interpolateVariables(effectiveSqlRaw, vars, projectParamMap)
        const res =
          bare === "clickhouse"
            ? await runClickHouseHttpSql(source, sqlText, vars, projectParamMap, context.signal, true, "sql_result")
            : await runTdengineRestSql(source, sqlText, vars, projectParamMap, context.signal, true, "sql_result")
        const singleExisting = source.tables?.length === 1 ? source.tables[0] : undefined
        const resolved = applyColumnSchemasToTable(
          {
            ...res.table,
            id: singleExisting?.id ?? res.table.id,
            name: singleExisting?.name ?? res.table.name,
          },
          singleExisting?.columnSchemas ?? source.columnSchemas,
          singleExisting?.transforms,
        )
        return {
          sourceId: source.id,
          tables: [resolved],
          rawPayload: res.rawPayload,
          rawText: res.rawText,
          status: res.status,
          elapsedMs: Date.now() - started,
          logs,
          updatedAt: new Date().toISOString(),
        }
      }

      if (selectedTables.length > 0) {
        // Validate selectedTables against SHOW TABLES / system.tables when available
        try {
          const listRes =
            bare === "clickhouse"
              ? await runClickHouseHttpSql(
                  source,
                  database
                    ? `SELECT name FROM system.tables WHERE database = '${escapeSqlStringLiteral(database)}'`
                    : "SHOW TABLES",
                  vars,
                  projectParamMap,
                  context.signal,
                  Boolean(database),
                  "tables",
                )
              : await runTdengineRestSql(
                  source,
                  "SHOW TABLES",
                  vars,
                  projectParamMap,
                  context.signal,
                  true,
                  "tables",
                )
          const hasTableListShape = listRes.table.columns.some((col) =>
            /^(name|table_name|stable_name|tables_in_)/i.test(col),
          )
          if (hasTableListShape) {
            const available = new Set(
              listRes.table.rows
                .map((r) => String(r.table_name ?? r.name ?? r.stable_name ?? Object.values(r)[0] ?? ""))
                .filter(Boolean),
            )
            for (const tblName of selectedTables) {
              if (!available.has(tblName)) {
                throw new Error(
                  `${bare === "clickhouse" ? "ClickHouse" : "TDengine"} 数据表或视图不存在: ${tblName}`,
                )
              }
            }
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes("数据表或视图不存在")) {
            throw err
          }
          // Non-fatal if preflight SHOW TABLES is unsupported or mocked per-query
        }

        const resolvedTables: ResolvedTable[] = []
        const rawPayloads: unknown[] = []
        let lastStatus = 200
        for (const tblName of selectedTables) {
          const safeTbl = escapeBacktickSqlIdent(tblName)
          const tblSql =
            bare === "clickhouse" && database
              ? `SELECT * FROM \`${escapeBacktickSqlIdent(database)}\`.\`${safeTbl}\` LIMIT ${maxRows}`
              : `SELECT * FROM \`${safeTbl}\` LIMIT ${maxRows}`
          const res =
            bare === "clickhouse"
              ? await runClickHouseHttpSql(source, tblSql, vars, projectParamMap, context.signal, true, tblName)
              : await runTdengineRestSql(source, tblSql, vars, projectParamMap, context.signal, true, tblName)
          lastStatus = res.status
          rawPayloads.push(res.rawPayload)
          const matchingDef = source.tables?.find((t) => t.name === tblName || t.id === tblName)
          resolvedTables.push(
            applyColumnSchemasToTable(
              {
                ...res.table,
                id: matchingDef?.id ?? tblName,
                name: matchingDef?.name ?? tblName,
              },
              matchingDef?.columnSchemas ?? source.columnSchemas,
              matchingDef?.transforms,
            ),
          )
        }
        const combinedPayload = resolvedTables.length === 1 ? rawPayloads[0] : rawPayloads
        return {
          sourceId: source.id,
          tables: resolvedTables,
          rawPayload: combinedPayload,
          rawText: JSON.stringify(combinedPayload),
          status: lastStatus,
          elapsedMs: Date.now() - started,
          logs,
          updatedAt: new Date().toISOString(),
        }
      }
    }

    // Databases: route to HTTP bridge only when bridgeUrl is explicitly configured,
    // or for bridge-only dialects without a native driver (never let source.endpoint hijack native DBs).
    const rawEndpoint = typeof source.endpoint === "string" ? source.endpoint.trim() : ""
    const interpolatedEndpoint = rawEndpoint
      ? interpolateVariables(rawEndpoint, vars, projectParamMap).trim()
      : ""
    const allowEndpointBridge = !dbKind && !isHttpSqlConnectorType(connector)
    const bridgeUrl = explicitBridgeUrl || (allowEndpointBridge ? interpolatedEndpoint : "")
    if (bridgeUrl) {
      if (!isSafeBridgeExecutionUrl(bridgeUrl)) {
        throw new Error("代理网关地址 (bridgeUrl) 必须以 http://、https:// 或 / 开头")
      }
      const interpolatedSql =
        typeof cfg.sql === "string" ? interpolateVariables(cfg.sql, vars, projectParamMap) : ""
      if (interpolatedSql.trim()) {
        assertReadOnlyHttpSql(interpolatedSql)
      }
      // Also enforce readonly SQL guard on every per-table custom SQL (`DEF-DATA-04`)
      for (const tbl of source.tables ?? []) {
        if (typeof tbl.sql === "string" && tbl.sql.trim()) {
          assertReadOnlyHttpSql(interpolateVariables(tbl.sql, vars, projectParamMap))
        }
      }
      const res = await executeHttpTransport(
        {
          url: bridgeUrl,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: {
            connectorType: connector,
            config: interpolateVariables(cfg, vars, projectParamMap),
            sql: interpolatedSql,
          },
          timeoutMs: 15_000,
          parseFormat: "json",
        },
        context.signal,
      )
      if (res.status >= 400) {
        throw buildHttpStatusError(res.status, res.rawText, res.data)
      }
      if (isPlainRecord(res.data)) {
        if (res.data.ok === false) {
          const errMsg =
            typeof res.data.message === "string" && res.data.message.trim()
              ? res.data.message.trim()
              : typeof res.data.error === "string" && res.data.error.trim()
                ? res.data.error.trim()
                : "HTTP SQL 代理网关返回失败"
          throw new Error(errMsg)
        }
        if (typeof res.data.error === "string" && res.data.error.trim()) {
          throw new Error(res.data.error.trim())
        }
      }
      const tables = parsePayloadToTables(res.data, source)
      return {
        sourceId: source.id,
        tables,
        rawPayload: res.data,
        rawText: res.rawText,
        status: res.status,
        elapsedMs: Date.now() - started,
        logs,
        updatedAt: new Date().toISOString(),
      }
    }

    // Proprietary DBs without bridgeUrl: fail clearly when query/tables are configured
    if (!dbKind && isProprietaryDbConnectorType(connector)) {
      const tableSql = source.tables?.find((t) => typeof t.sql === "string" && t.sql.trim().length > 0)?.sql
      const effectiveSqlRaw = typeof cfg.sql === "string" && cfg.sql.trim() ? cfg.sql : tableSql
      const hasSelectedTables = Array.isArray(cfg.selectedTables) && cfg.selectedTables.length > 0
      if ((typeof effectiveSqlRaw === "string" && effectiveSqlRaw.trim()) || hasSelectedTables) {
        const meta = getConnectorMeta(connector)
        return {
          sourceId: source.id,
          tables: [],
          rawPayload: null,
          rawText: "",
          elapsedMs: Date.now() - started,
          logs,
          error: `${meta.label} 需要配置 HTTP SQL 代理网关地址 (bridgeUrl)`,
          updatedAt: new Date().toISOString(),
        }
      }
    }

    // Native DTDF DB Execution (6 Red-Boxed DBs)
    if (dbKind) {
      const connectPayload = buildDbConnectPayload(source, dbKind, vars)
      const tableSql = source.tables?.find((t) => typeof t.sql === "string" && t.sql.trim().length > 0)?.sql
      const effectiveSqlRaw = typeof cfg.sql === "string" && cfg.sql.trim() ? cfg.sql : tableSql
      const hasNativeDbConfig = Boolean(
        connectPayload.host ||
          connectPayload.database ||
          connectPayload.token ||
          (connectPayload.sqliteBytes && connectPayload.sqliteBytes.byteLength > 0) ||
          (typeof effectiveSqlRaw === "string" && effectiveSqlRaw.trim()) ||
          (Array.isArray(cfg.selectedTables) && cfg.selectedTables.length > 0),
      )

      if (hasNativeDbConfig) {
        if (dbKind === "sqlite" && (!connectPayload.sqliteBytes || connectPayload.sqliteBytes.byteLength === 0) && !connectPayload.database) {
          return {
            sourceId: source.id,
            tables: [],
            rawPayload: null,
            rawText: "",
            elapsedMs: Date.now() - started,
            logs,
            error: "请先选择文件",
            updatedAt: new Date().toISOString(),
          }
        }
        const hasSelectedTables = Array.isArray(cfg.selectedTables) && cfg.selectedTables.length > 0
        const rawMode =
          typeof cfg.mode === "string"
            ? cfg.mode.toLowerCase()
            : effectiveSqlRaw && !hasSelectedTables
              ? "sql"
              : "tables"
        const mode: DbQueryModeType =
          dbKind === "mongodb"
            ? "collection"
            : dbKind === "influxdb" &&
                connectPayload.influxVersion === "InfluxDB 2" &&
                (rawMode === "sql" || rawMode === "flux")
              ? "flux"
              : rawMode === "sql"
                ? "sql"
                : "tables"

        // For MongoDB, pass raw filter JSON template so Rust `parse_safe_mongo_filter`
        // performs AST-level parameter substitution (preventing NoSQL filter injection).
        const rawSql =
          typeof effectiveSqlRaw === "string"
            ? dbKind === "mongodb"
              ? effectiveSqlRaw
              : interpolateDoubleBracesOnly(effectiveSqlRaw, vars)
            : undefined
        if (mode === "flux") {
          const fluxCheck = validateInfluxFluxQuery(rawSql)
          if (!fluxCheck.ok) {
            return {
              sourceId: source.id,
              tables: [],
              rawPayload: null,
              rawText: "",
              elapsedMs: Date.now() - started,
              logs,
              error: fluxCheck.error,
              updatedAt: new Date().toISOString(),
            }
          }
        }

        const selectedTables = Array.isArray(cfg.selectedTables)
          ? cfg.selectedTables.map(String).filter(Boolean)
          : typeof cfg.collection === "string" && cfg.collection.trim()
            ? [cfg.collection.trim()]
            : (source.tables ?? []).map((t) => t.name).filter(Boolean)

        const queryParams: Record<string, string> = {
          ...vars,
          ...(dbKind === "influxdb" && typeof cfg.rangeStart === "string" && cfg.rangeStart.trim()
            ? { __influxRangeStart: interpolateVariables(cfg.rangeStart, vars, projectParamMap).trim() }
            : {}),
        }
        const queryRes = await dataDbApi.query(
          {
            ...connectPayload,
            mode,
            selectedTables,
            ...(rawSql ? { sql: rawSql } : {}),
            params: queryParams,
            ...(typeof cfg.maxRows === "number" && Number.isFinite(cfg.maxRows)
              ? { maxRows: Math.max(1, Math.trunc(cfg.maxRows)) }
              : {}),
          },
          context.signal,
        )

        const tables: ResolvedTable[] = queryRes.tables.map((tbl, idx) => {
          const name = tbl.tableName || tbl.activeSheet || selectedTables[idx] || `table_${idx + 1}`
          const rows = normalizePayloadRows(tbl)
          const { columns, columnTypes } = inferColumnsMeta(rows)
          const singleExisting =
            queryRes.tables.length === 1 && source.tables?.length === 1
              ? source.tables[0]
              : undefined
          const canFallbackSingle =
            mode === "sql" ||
            mode === "flux" ||
            (singleExisting !== undefined &&
              (selectedTables.length === 0 ||
                selectedTables.includes(singleExisting.name) ||
                selectedTables.includes(singleExisting.id) ||
                name === "sql_result"))
          const matchingDef =
            source.tables?.find((t) => t.name === name || t.id === name) ??
            (canFallbackSingle ? singleExisting : undefined)
          const resolved: ResolvedTable = {
            id: matchingDef?.id ?? name,
            name: matchingDef?.name ?? name,
            columns: tbl.columns.length > 0 ? tbl.columns : columns,
            columnTypes,
            rows,
          }
          return applyColumnSchemasToTable(
            resolved,
            matchingDef?.columnSchemas ?? source.columnSchemas,
            matchingDef?.transforms,
          )
        })

        return {
          sourceId: source.id,
          tables,
          rawPayload: queryRes,
          rawText: JSON.stringify(queryRes),
          elapsedMs: queryRes.elapsedMs ?? Date.now() - started,
          logs,
          ...(queryRes.warnings.length > 0 ? { warnings: queryRes.warnings } : {}),
          updatedAt: new Date().toISOString(),
        }
      }
    }

    // Static / JSON / Sample fallback for unconfigured Streams & DBs
    if (
      !(typeof cfg.rawText === "string" && cfg.rawText.trim()) &&
      source.tables?.some((t) => Array.isArray(t.rows) && t.rows.length > 0)
    ) {
      const inlineTables = resolveStaticSourceTables(source)
      return {
        sourceId: source.id,
        tables: inlineTables,
        rawPayload: inlineTables.length === 1 ? inlineTables[0]!.rows : { tables: inlineTables },
        rawText: source.sampleJson || JSON.stringify(inlineTables[0]?.rows ?? []),
        elapsedMs: Date.now() - started,
        logs,
        updatedAt: new Date().toISOString(),
      }
    }
    const rawText =
      typeof cfg.rawText === "string" && cfg.rawText.trim()
        ? cfg.rawText
        : source.sampleJson || "[]"
    const payload = tryParseJson(rawText)
    const tables = parsePayloadToTables(payload, source)
    return {
      sourceId: source.id,
      tables,
      rawPayload: payload,
      rawText,
      elapsedMs: Date.now() - started,
      logs,
      updatedAt: new Date().toISOString(),
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const fallbackPayload = tryParseJson(source.sampleJson || "[]")
    const tables = parsePayloadToTables(fallbackPayload, source)
    const errRec = err && typeof err === "object" ? (err as Record<string, unknown>) : undefined
    const statusFromErr =
      err instanceof HttpStatusError
        ? err.status
        : typeof errRec?.status === "number" && Number.isFinite(errRec.status)
          ? errRec.status
          : undefined
    const rawTextFromErr =
      err instanceof HttpStatusError
        ? err.rawText
        : typeof errRec?.rawText === "string"
          ? errRec.rawText
          : undefined
    const hasErrRawText = typeof rawTextFromErr === "string" && rawTextFromErr.trim().length > 0
    const isHttpOrProxyError =
      statusFromErr !== undefined || errRec?.isProxyApiError === true
    const effectiveRawText = hasErrRawText
      ? rawTextFromErr!
      : isHttpOrProxyError
        ? message
        : source.sampleJson && source.sampleJson.trim() !== "" && source.sampleJson.trim() !== "[]"
          ? source.sampleJson
          : ""
    const effectiveRawPayload =
      err instanceof HttpStatusError && err.rawPayload !== undefined
        ? err.rawPayload
        : hasErrRawText
          ? tryParseJson(rawTextFromErr!)
          : isHttpOrProxyError
            ? null
            : fallbackPayload
    return {
      sourceId: source.id,
      tables,
      rawPayload: effectiveRawPayload,
      rawText: effectiveRawText,
      ...(statusFromErr !== undefined ? { status: statusFromErr } : {}),
      elapsedMs: Date.now() - started,
      logs,
      error: message,
      updatedAt: new Date().toISOString(),
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Stream Subscriptions (WebSocket / Webhook / PostMessage)                   */
/* -------------------------------------------------------------------------- */

function valuesDeepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b)) {
    return true
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false
  }
  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    if (!(a instanceof Uint8Array && b instanceof Uint8Array) || a.byteLength !== b.byteLength) {
      return false
    }
    for (let i = 0; i < a.byteLength; i += 1) {
      if (a[i] !== b[i]) return false
    }
    return true
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const arrB = b as unknown[]
    if (a.length !== arrB.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!valuesDeepEqual(a[i], arrB[i])) return false
    }
    return true
  }
  const recA = a as Record<string, unknown>
  const recB = b as Record<string, unknown>
  const keysA = Object.keys(recA)
  const keysB = Object.keys(recB)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.hasOwn(recB, key) || !valuesDeepEqual(recA[key], recB[key])) {
      return false
    }
  }
  return true
}

function rowSlicesEqual(a: readonly Row[], b: readonly Row[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (!valuesDeepEqual(a[i], b[i])) return false
  }
  return true
}

type TableDeltaClassification =
  | { kind: "empty" | "new_table" | "prefix_extended" | "fifo_wrapped" | "disjoint"; delta: Row[] }
  | { kind: "identical"; rows: Row[] }

function extractWebhookTableDeltas(
  parsedTables: ResolvedTable[],
  lastPolledTablesByTable: ReadonlyMap<string, Row[]>,
  lastPollTableTotalRows: number,
  hasRawExternalGrowth = false,
): { deltaTables: ResolvedTable[]; currentPollTableTotalRows: number } {
  const currentPollTableTotalRows = parsedTables.reduce((sum, tbl) => sum + tbl.rows.length, 0)

  const classified = parsedTables.map((tbl): TableDeltaClassification => {
    const curr = tbl.rows
    const prevRaw = lastPolledTablesByTable.get(tbl.id) ?? []

    if (curr.length === 0) {
      return { kind: "empty", delta: [] }
    }
    if (prevRaw.length === 0) {
      return { kind: "new_table", delta: curr }
    }
    if (curr.length === prevRaw.length && rowSlicesEqual(curr, prevRaw)) {
      return { kind: "identical", rows: curr }
    }
    if (curr.length > prevRaw.length && rowSlicesEqual(curr.slice(0, prevRaw.length), prevRaw)) {
      return { kind: "prefix_extended", delta: curr.slice(prevRaw.length) }
    }
    const minShift = Math.max(1, prevRaw.length - curr.length)
    for (let k = minShift; k < prevRaw.length; k += 1) {
      const overlapLen = prevRaw.length - k
      if (rowSlicesEqual(prevRaw.slice(k), curr.slice(0, overlapLen))) {
        return { kind: "fifo_wrapped", delta: curr.slice(overlapLen) }
      }
    }
    return { kind: "disjoint", delta: curr }
  })

  const hasCumulativeGrowthOrWrap =
    hasRawExternalGrowth ||
    currentPollTableTotalRows > lastPollTableTotalRows ||
    classified.some(
      (entry) => entry.kind === "prefix_extended" || entry.kind === "fifo_wrapped",
    ) ||
    (parsedTables.length > 1 &&
      classified.some((entry) => entry.kind === "disjoint" || entry.kind === "new_table"))

  const deltaTables = parsedTables.map((tbl, idx) => {
    const entry = classified[idx]
    if (!entry) {
      return { ...tbl, rows: tbl.rows }
    }
    const delta =
      entry.kind === "identical"
        ? hasCumulativeGrowthOrWrap
          ? []
          : entry.rows
        : entry.delta
    return {
      ...tbl,
      rows: delta,
    }
  })

  return { deltaTables, currentPollTableTotalRows }
}

export interface PostMessageFilterConfig {
  origin?: string
  linkId?: string
  messageType?: string
}

/**
 * Shared PostMessage event matcher used by BOTH runtime stream subscriptions AND the
 * StreamConnectorForm test listener (`DEF-DATA-15`).
 * Strictly enforces `origin`, `linkId`, and `messageType` (rejecting non-object/bare-array
 * payloads whenever `linkId` or `messageType` is configured).
 */
export function matchPostMessageEvent(
  event: Pick<MessageEvent, "origin" | "data">,
  config: PostMessageFilterConfig,
): { matched: true; payload: unknown } | { matched: false } {
  const expectedOrigin = typeof config.origin === "string" && config.origin.trim() ? config.origin.trim() : "*"
  const expectedLinkId = typeof config.linkId === "string" ? config.linkId.trim() : ""
  const expectedType = typeof config.messageType === "string" ? config.messageType.trim() : ""

  if (expectedOrigin !== "*" && event.origin !== expectedOrigin) {
    return { matched: false }
  }
  const payload = typeof event.data === "string" ? tryParseJson(event.data) : event.data
  if (expectedLinkId) {
    if (
      !isPlainRecord(payload) ||
      !("linkId" in payload) ||
      String(payload.linkId ?? "") !== expectedLinkId
    ) {
      return { matched: false }
    }
  }
  if (expectedType) {
    if (
      !isPlainRecord(payload) ||
      !("type" in payload) ||
      String(payload.type ?? "") !== expectedType
    ) {
      return { matched: false }
    }
  }
  const inner = isPlainRecord(payload) && "data" in payload ? payload.data : payload
  return { matched: true, payload: inner }
}

export function createStreamSubscription(
  source: DataSourceDef,
  onTables: (tables: ResolvedTable[]) => void,
  onError?: (err: string) => void,
  projectParams?: readonly ProjectParamItem[],
): { close: () => void } {
  const connector = normalizeExecutionConnector(source.connectorType || source.type)
  const cfg = asRecord(source.config)
  const vars = buildVariablesMap(source.variables, projectParams)
  const projectParamMap = buildVariablesMap(undefined, projectParams)
  const streamMode = cfg.streamMode === "append" ? "append" : "replace"
  const bufferedByTable = new Map<string, Row[]>()
  const lastCommittedTablesById = new Map<string, ResolvedTable>()
  const initialSample = tryParseJson(source.sampleJson || "[]")
  const hasNonEmptySample =
    (Array.isArray(initialSample) && initialSample.length > 0) ||
    (isPlainRecord(initialSample) && Object.keys(initialSample).length > 0)
  if (hasNonEmptySample) {
    for (const tbl of parsePayloadToTables(initialSample, source)) {
      if (tbl.rows.length > 0) {
        const tblDef = source.tables?.find((t) => t.id === tbl.id)
        const tblMax = resolveStreamMaxRows(connector, tblDef?.maxRows ?? cfg.maxRows)
        const slicedRows = tbl.rows.slice(-tblMax)
        bufferedByTable.set(tbl.id, slicedRows)
        lastCommittedTablesById.set(tbl.id, { ...tbl, rows: slicedRows })
      }
    }
  }
  for (const tblDef of source.tables ?? []) {
    if (Array.isArray(tblDef.rows) && tblDef.rows.length > 0 && !bufferedByTable.has(tblDef.id)) {
      const tblMax = resolveStreamMaxRows(connector, tblDef.maxRows ?? cfg.maxRows)
      const slicedRows = tblDef.rows.slice(-tblMax)
      const inferred = inferColumnsMeta(slicedRows, tblDef.columnTypes)
      const columns =
        tblDef.columns && tblDef.columns.length > 0 ? tblDef.columns : inferred.columns
      bufferedByTable.set(tblDef.id, slicedRows)
      lastCommittedTablesById.set(tblDef.id, {
        id: tblDef.id,
        name: tblDef.name,
        jsonPath: tblDef.jsonPath,
        columns,
        columnTypes: tblDef.columnTypes ?? inferred.columnTypes,
        columnSchemas: tblDef.columnSchemas,
        rows: slicedRows,
      })
    }
  }
  const maxRows = resolveStreamMaxRows(connector, cfg.maxRows)

  const commitParsedTables = (parsedTables: ResolvedTable[]) => {
    const hasMatchedSibling =
      parsedTables.length > 1 && parsedTables.some((tbl) => !isUnmentionedSiblingTable(tbl))
    const activeTables =
      streamMode === "replace" && hasMatchedSibling
        ? parsedTables.filter((tbl) => !isUnmentionedSiblingTable(tbl))
        : parsedTables
    const updatedById = new Map<string, ResolvedTable>()
    const updatedTables: ResolvedTable[] = activeTables.map((parsedTable) => {
      const tableDef = source.tables?.find((t) => t.id === parsedTable.id)
      const tableMaxRows = resolveStreamMaxRows(connector, tableDef?.maxRows ?? cfg.maxRows)
      const prevRows = bufferedByTable.get(parsedTable.id) ?? []
      const nextRows = applyStreamRowsMode(prevRows, parsedTable.rows, streamMode, tableMaxRows)
      bufferedByTable.set(parsedTable.id, nextRows)
      const inferred = inferColumnsMeta(nextRows, parsedTable.columnTypes)
      const hasExplicitColumns = Boolean(tableDef?.columns && tableDef.columns.length > 0)
      const columns = hasExplicitColumns
        ? parsedTable.columns
        : parsedTable.columns.length > 0
          ? [
              ...parsedTable.columns,
              ...inferred.columns.filter((col) => !parsedTable.columns.includes(col)),
            ]
          : inferred.columns
      const resolved: ResolvedTable = {
        ...parsedTable,
        columns,
        columnTypes: inferred.columnTypes,
        rows: nextRows,
      }
      lastCommittedTablesById.set(parsedTable.id, resolved)
      updatedById.set(parsedTable.id, resolved)
      return resolved
    })
    if (streamMode === "replace" && hasMatchedSibling) {
      const preservedTables = parsedTables.map(
        (tbl) => updatedById.get(tbl.id) ?? lastCommittedTablesById.get(tbl.id) ?? tbl,
      )
      onTables(preservedTables)
      return
    }
    onTables(updatedTables)
  }

  const pushPayload = (payload: unknown) => {
    commitParsedTables(parsePayloadToTables(payload, source))
  }

  if (connector === "websocket") {
    const rawEndpoint = (source.endpoint || String(cfg.endpoint ?? "")).trim()
    if (!rawEndpoint) return { close: () => {} }
    const wsCheck = validateWebSocketConfig(source, projectParams)
    if (!wsCheck.ok) {
      onError?.(wsCheck.errors[0] ?? "WebSocket 配置无效")
      return { close: () => {} }
    }
    if (typeof WebSocket === "undefined") {
      onError?.("当前运行环境不支持 WebSocket 连接")
      return { close: () => {} }
    }
    const isSocketIo = cfg.protocol === "Socket.io"
    const wsMode = cfg.wsMode === "push" ? "push" : "pull"
    const interpolatedEndpoint = interpolateVariables(rawEndpoint, vars, projectParamMap).trim()
    const endpoint = isSocketIo ? buildSocketIoUrl(interpolatedEndpoint) : interpolatedEndpoint
    if (!endpoint) return { close: () => {} }
    let closed = false
    let ws: WebSocket | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    const protocols =
      !isSocketIo && typeof cfg.protocols === "string" && cfg.protocols.trim()
        ? cfg.protocols.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined

    const emitPullRequests = () => {
      if (wsMode !== "pull" || typeof ws?.send !== "function") return
      const tables = source.tables ?? []
      if (isSocketIo) {
        if (tables.length > 0) {
          for (const tbl of tables) {
            const evName = tbl.eventName || tbl.name || "table"
            const paramsStr = interpolateVariables(
              tbl.eventParams ?? (typeof cfg.eventParams === "string" ? cfg.eventParams : ""),
              vars,
              projectParamMap,
            )
            ws.send(`42${JSON.stringify([evName, parseEventParamsString(paramsStr)])}`)
          }
        } else if (typeof cfg.eventName === "string" && cfg.eventName) {
          const paramsStr = interpolateVariables(
            typeof cfg.eventParams === "string" ? cfg.eventParams : "",
            vars,
            projectParamMap,
          )
          ws.send(`42${JSON.stringify([cfg.eventName, parseEventParamsString(paramsStr)])}`)
        }
      } else {
        if (tables.length > 0) {
          for (const tbl of tables) {
            const eventName = interpolateVariables(
              tbl.eventName ||
                (tables.length > 1 ? tbl.name : "") ||
                (typeof cfg.eventName === "string" ? cfg.eventName : ""),
              vars,
              projectParamMap,
            )
            const rawParams =
              tbl.eventParams ??
              (typeof cfg.eventParams === "string" ? cfg.eventParams : "")
            if (eventName || rawParams) {
              ws.send(
                JSON.stringify({
                  ...(eventName ? { event: eventName } : {}),
                  params: parseEventParamsString(interpolateVariables(rawParams, vars, projectParamMap)),
                }),
              )
            }
          }
        } else {
          const eventName = interpolateVariables(
            typeof cfg.eventName === "string" ? cfg.eventName : "",
            vars,
            projectParamMap,
          )
          const rawParams = typeof cfg.eventParams === "string" ? cfg.eventParams : ""
          if (eventName || rawParams) {
            ws.send(
              JSON.stringify({
                ...(eventName ? { event: eventName } : {}),
                params: parseEventParamsString(interpolateVariables(rawParams, vars, projectParamMap)),
              }),
            )
          }
        }
      }
    }

    const connect = () => {
      if (closed) return
      try {
        ws = new WebSocket(endpoint, protocols)
        ws.binaryType = "arraybuffer"
        if (!isSocketIo) {
          ws.onopen = () => {
            emitPullRequests()
          }
        }
        ws.onmessage = (event) => {
          if (typeof event.data === "string") {
            if (isSocketIo) {
              const frame = parseSocketIoFrame(event.data)
              if (frame.type === "open") {
                if (typeof ws?.send === "function") ws.send("40")
                return
              }
              if (frame.type === "ping") {
                if (typeof ws?.send === "function") ws.send("3")
                return
              }
              if (frame.type === "connect") {
                emitPullRequests()
                return
              }
              if (frame.type === "event") {
                pushPayload({ [frame.eventName]: frame.payload })
                return
              }
            }
            pushPayload(tryParseJson(event.data))
            return
          }
          if (event.data instanceof ArrayBuffer) {
            pushPayload(decodeWsBinaryBytes(new Uint8Array(event.data)).payload)
            return
          }
          if (ArrayBuffer.isView(event.data)) {
            pushPayload(
              decodeWsBinaryBytes(
                new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength),
              ).payload,
            )
            return
          }
          if (typeof Blob !== "undefined" && event.data instanceof Blob) {
            void event.data.arrayBuffer().then(
              (buf) => {
                if (!closed) pushPayload(decodeWsBinaryBytes(new Uint8Array(buf)).payload)
              },
              (err) => {
                onError?.(err instanceof Error ? err.message : "WebSocket 二进制帧解码失败")
              },
            )
            return
          }
          pushPayload(event.data)
        }
        ws.onerror = () => {
          onError?.(`WebSocket 连接错误 (${endpoint})`)
        }
        ws.onclose = () => {
          if (!closed) {
            reconnectTimer = setTimeout(connect, 5000)
          }
        }
      } catch (err) {
        onError?.(err instanceof Error ? err.message : "WebSocket 初始化失败")
      }
    }
    connect()
    return {
      close: () => {
        closed = true
        if (reconnectTimer) clearTimeout(reconnectTimer)
        ws?.close()
      },
    }
  }

  if (connector === "postmessage" && typeof window !== "undefined") {
    const pmFilterConfig = {
      origin: typeof cfg.origin === "string" ? cfg.origin : "*",
      messageType: typeof cfg.messageType === "string" ? cfg.messageType : "",
      linkId: typeof cfg.linkId === "string" ? cfg.linkId : "",
    }
    const handler = (event: MessageEvent) => {
      const matched = matchPostMessageEvent(event, pmFilterConfig)
      if (!matched.matched) return
      pushPayload(matched.payload)
    }
    window.addEventListener("message", handler)
    return {
      close: () => window.removeEventListener("message", handler),
    }
  }

  if (connector === "webhook") {
    const target = extractWebhookTarget(source)
    let closed = false
    let pollTimer: ReturnType<typeof setInterval> | undefined
    const pollIntervalMs =
      typeof cfg.pollIntervalMs === "number" && Number.isFinite(cfg.pollIntervalMs)
        ? Math.max(0, Math.trunc(cfg.pollIntervalMs))
        : 0

    if (target && pollIntervalMs > 0) {
      let inFlight = false
      let lastPolledTotalReceived: number | null = null
      let lastPollSignature = ""
      const lastPolledTablesByTable = new Map<string, Row[]>()
      let lastPollTableTotalRows = 0
      const lastRawRespTablesByKey = new Map<string, Row[]>()
      let lastRawRespTableCount = 0
      let lastRawRespTableTotalRows = 0
      const pollMaxRows = Math.max(
        maxRows,
        ...(source.tables ?? []).map((t) => resolveStreamMaxRows(connector, t.maxRows ?? cfg.maxRows)),
      )
      const pollOnce = () => {
        if (closed || inFlight) return
        inFlight = true
        void dataWebhookApi
          .poll({
            projectId: target.projectId,
            channel: target.channel,
            clear: streamMode !== "append",
            maxRows: pollMaxRows,
          })
          .then((resp) => {
            if (closed) return
            if (resp.events.length === 0 && resp.tables.length === 0) return

            let eventsToProcess = resp.events
            const prevTotalReceived = lastPolledTotalReceived
            if (streamMode === "append") {
              const pollSignature = JSON.stringify({ events: resp.events, tables: resp.tables })
              if (lastPolledTotalReceived !== null && resp.totalReceived > 0) {
                if (resp.totalReceived === lastPolledTotalReceived && pollSignature === lastPollSignature) {
                  return
                }
                if (resp.totalReceived > lastPolledTotalReceived) {
                  const delta = Math.trunc(resp.totalReceived - lastPolledTotalReceived)
                  if (resp.events.length > 0 && delta > 0 && delta < resp.events.length) {
                    eventsToProcess = resp.events.slice(-delta)
                  }
                }
              }
              if (
                resp.totalReceived === 0 ||
                (prevTotalReceived !== null && resp.totalReceived < prevTotalReceived)
              ) {
                lastPolledTablesByTable.clear()
                lastPollTableTotalRows = 0
                lastRawRespTablesByKey.clear()
                lastRawRespTableCount = 0
                lastRawRespTableTotalRows = 0
              }
              lastPolledTotalReceived = resp.totalReceived
              lastPollSignature = pollSignature
            }

            const definedTables = source.tables ?? []
            const hasMultiTables = definedTables.length > 1
            const hasCustomEventName = definedTables.some((t) =>
              Boolean(t.eventName && t.eventName !== t.name),
            )
            const hasJsonPath = hasConfiguredJsonPath(source)
            const hasExtraFields = definedTables.length > 0 && hasConfiguredExtraFields(source)
            const isAutoDiscover =
              definedTables.length === 0 && !hasJsonPath && resp.tables.length > 0
            const filteredEvents =
              eventsToProcess.length > 0
                ? filterSelectedWebhookEvents(eventsToProcess, resp.tables, source)
                : eventsToProcess
            const hasFilteredOutEvents = filteredEvents.length !== eventsToProcess.length
            const useEvents =
              !isAutoDiscover &&
              eventsToProcess.length > 0 &&
              (resp.tables.length === 0 ||
                hasJsonPath ||
                hasExtraFields ||
                hasMultiTables ||
                hasCustomEventName ||
                eventsToProcess.length !== resp.events.length ||
                hasFilteredOutEvents)
            const rawRespTableTotalRows = resp.tables.reduce(
              (sum, tbl) => sum + tbl.rows.length,
              0,
            )
            const hasRawExternalGrowth =
              rawRespTableTotalRows > lastRawRespTableTotalRows ||
              resp.tables.length > lastRawRespTableCount ||
              resp.tables.some((tbl, idx) => {
                const rawKey = tbl.tableName || tbl.activeSheet || String(idx)
                const prevRaw = lastRawRespTablesByKey.get(rawKey)
                return !prevRaw || !rowSlicesEqual(tbl.rows, prevRaw)
              })
            const allRespEventsFilteredOut =
              useEvents &&
              filteredEvents.length === 0 &&
              eventsToProcess.length === resp.events.length
            const rawParsedTables =
              resp.tables.length > 0
                ? allRespEventsFilteredOut
                  ? parsePayloadToTables([], source)
                  : parsePayloadToTables({ tables: resp.tables }, source)
                : []
            const parsedTables = useEvents
              ? filteredEvents.length > 0
                ? parseWebhookEventsToTables(filteredEvents, source, resp.tables)
                : streamMode === "append"
                  ? []
                  : rawParsedTables
              : rawParsedTables

            let tablesToCommit = parsedTables
            if (
              streamMode === "append" &&
              !useEvents &&
              resp.tables.length > 0 &&
              prevTotalReceived !== null &&
              resp.totalReceived > prevTotalReceived
            ) {
              const { deltaTables } = extractWebhookTableDeltas(
                rawParsedTables,
                lastPolledTablesByTable,
                lastPollTableTotalRows,
                hasRawExternalGrowth,
              )
              tablesToCommit = deltaTables
            }

            if (streamMode === "append" && resp.totalReceived > 0) {
              lastPolledTablesByTable.clear()
              for (const tbl of rawParsedTables) {
                lastPolledTablesByTable.set(tbl.id, tbl.rows)
              }
              lastPollTableTotalRows = rawParsedTables.reduce(
                (sum, tbl) => sum + tbl.rows.length,
                0,
              )
              lastRawRespTablesByKey.clear()
              for (let idx = 0; idx < resp.tables.length; idx += 1) {
                const tbl = resp.tables[idx]
                if (!tbl) continue
                const rawKey = tbl.tableName || tbl.activeSheet || String(idx)
                lastRawRespTablesByKey.set(rawKey, tbl.rows)
              }
              lastRawRespTableCount = resp.tables.length
              lastRawRespTableTotalRows = rawRespTableTotalRows
            }

            const shouldCommit =
              tablesToCommit.length > 0 &&
              !(
                useEvents &&
                streamMode === "append" &&
                tablesToCommit.every((t) => t.rows.length === 0)
              )
            if (shouldCommit) {
              commitParsedTables(tablesToCommit)
            }
          })
          .catch((err) => {
            if (closed) return
            onError?.(err instanceof Error ? err.message : String(err))
          })
          .finally(() => {
            inFlight = false
          })
      }
      pollTimer = setInterval(pollOnce, pollIntervalMs)
    }

    if (typeof window !== "undefined") {
      const handler = (event: Event) => {
        if (closed) return
        const detail = (event as CustomEvent<{ sourceId?: string; payload?: unknown } | undefined>).detail
        if (!detail || (detail.sourceId && detail.sourceId !== source.id)) return
        pushPayload(detail.payload)
      }
      window.addEventListener("dt:webhook-payload", handler)
      return {
        close: () => {
          closed = true
          if (pollTimer) clearInterval(pollTimer)
          window.removeEventListener("dt:webhook-payload", handler)
        },
      }
    }

    return {
      close: () => {
        closed = true
        if (pollTimer) clearInterval(pollTimer)
      },
    }
  }

  return { close: () => {} }
}

/* -------------------------------------------------------------------------- */
/* DataRefreshManager (with Concurrency Limit, Table Timers & Playback Flag)  */
/* -------------------------------------------------------------------------- */

export type DataRefreshManagerOptions = {
  projectParams?: readonly ProjectParamItem[]
  autoRefresh?: boolean
  runInitial?: boolean
  concurrencyLimit?: number
  requestConcurrency?: number
  playbackOnly?: boolean
  isPlayback?: boolean
}

export function isEmptyWebhookPollPayload(payload: unknown): boolean {
  return (
    isPlainRecord(payload) &&
    Array.isArray(payload.events) &&
    Array.isArray(payload.tables) &&
    payload.events.length === 0 &&
    payload.tables.length === 0
  )
}

export function mergeStreamLiveTables(
  prevTables: readonly ResolvedTable[],
  nextTables: readonly ResolvedTable[],
  definedTables?: readonly DataTableDef[],
): ResolvedTable[] {
  const basePrev =
    definedTables && definedTables.length > 0
      ? prevTables.filter((pt) =>
          definedTables.some((dt) => dt.id === pt.id || dt.name === pt.name),
        )
      : [...prevTables]
  const merged = basePrev.map((t) => ({ ...t }))
  const singleTableMatch = merged.length === 1 && nextTables.length === 1
  for (const rt of nextTables) {
    let idx = merged.findIndex((t) => t.id === rt.id || t.name === rt.name)
    if (idx < 0 && singleTableMatch) {
      idx = 0
    }
    if (idx >= 0) {
      const prevTbl = merged[idx]!
      if (isUnmentionedSiblingTable(rt)) {
        merged[idx] = {
          ...prevTbl,
          columns: prevTbl.columns.length > 0 ? prevTbl.columns : rt.columns,
          columnTypes:
            Object.keys(prevTbl.columnTypes).length > 0 ? prevTbl.columnTypes : rt.columnTypes,
          columnSchemas: prevTbl.columnSchemas ?? rt.columnSchemas,
        }
        continue
      }
      merged[idx] = {
        ...prevTbl,
        ...rt,
        id: prevTbl.id ?? rt.id,
        name: prevTbl.name ?? rt.name,
        jsonPath: prevTbl.jsonPath ?? rt.jsonPath,
        columns: rt.columns.length > 0 ? rt.columns : prevTbl.columns,
        columnTypes:
          Object.keys(rt.columnTypes).length > 0 ? rt.columnTypes : prevTbl.columnTypes,
        columnSchemas: prevTbl.columnSchemas ?? rt.columnSchemas,
      }
    } else {
      merged.push(rt)
    }
  }
  return merged
}

function hasInternalStreamPoller(source: DataSourceDef): boolean {
  const connector = normalizeExecutionConnector(source.connectorType || source.type)
  if (connector !== "webhook") return false
  const cfg = asRecord(source.config)
  const pollIntervalMs =
    typeof cfg.pollIntervalMs === "number" && Number.isFinite(cfg.pollIntervalMs)
      ? Math.max(0, Math.trunc(cfg.pollIntervalMs))
      : 0
  return pollIntervalMs > 0 && extractWebhookTarget(source) !== null
}

export function isPassiveStreamSource(source: DataSourceDef): boolean {
  const connector = normalizeExecutionConnector(source.connectorType || source.type)
  const cfg = asRecord(source.config)
  if (connector === "postmessage") return true
  if (connector === "websocket") {
    return cfg.wsMode === "push"
  }
  if (connector === "webhook") {
    const pollIntervalMs =
      typeof cfg.pollIntervalMs === "number" && Number.isFinite(cfg.pollIntervalMs)
        ? Math.max(0, Math.trunc(cfg.pollIntervalMs))
        : 0
    return pollIntervalMs <= 0
  }
  return false
}

export class DataRefreshManager {
  private timers = new Map<string, ReturnType<typeof setInterval>>()
  private streams = new Map<string, { close: () => void }>()
  private lastLiveTablesBySourceId = new Map<string, ResolvedTable[]>()
  private sources: DataSourceDef[] = []
  private projectParams: readonly ProjectParamItem[] = []
  private onResult: (result: DataSourceExecutionResult) => void
  private activeAutoRefresh = false
  private playbackOnly = false
  private isPlayback = true
  private getActiveSourceIds?: () => ReadonlySet<string> | null
  private semaphore: AsyncSemaphore

  constructor(
    onResult: (result: DataSourceExecutionResult) => void,
    options?: {
      concurrencyLimit?: number
      playbackOnly?: boolean
      isPlayback?: boolean
      getActiveSourceIds?: () => ReadonlySet<string> | null
    },
  ) {
    this.onResult = onResult
    this.semaphore = new AsyncSemaphore(normalizeRequestConcurrency(options?.concurrencyLimit ?? 0), {
      maxQueueSize: 256,
      acquireTimeoutMs: 60_000,
    })
    this.playbackOnly = Boolean(options?.playbackOnly)
    this.isPlayback = options?.isPlayback ?? true
    this.getActiveSourceIds = options?.getActiveSourceIds
  }

  setActiveSourceIdsFilter(fn?: () => ReadonlySet<string> | null): void {
    this.getActiveSourceIds = fn
  }

  private isSourceActiveForPolling(sourceId: string): boolean {
    if (!this.getActiveSourceIds) return true
    const allowed = this.getActiveSourceIds()
    return allowed === null || allowed.has(sourceId)
  }

  setConcurrencyLimit(limit: number): void {
    this.semaphore.setLimit(limit)
  }

  getConcurrencyLimit(): number {
    return this.semaphore.getLimit()
  }

  setPlaybackState(isPlayback: boolean): void {
    this.isPlayback = isPlayback
  }

  syncSources(sources: DataSourceDef[], options: DataRefreshManagerOptions = {}) {
    this.clearTimersAndStreams()
    this.sources = sources
    this.projectParams = options.projectParams ?? []
    this.activeAutoRefresh = Boolean(options.autoRefresh)
    if (options.playbackOnly !== undefined) {
      this.playbackOnly = Boolean(options.playbackOnly)
    }
    if (options.isPlayback !== undefined) {
      this.isPlayback = Boolean(options.isPlayback)
    }
    const configuredConcurrency = options.requestConcurrency ?? options.concurrencyLimit
    if (configuredConcurrency !== undefined) {
      this.semaphore.setLimit(configuredConcurrency)
    }

    const canAutoSchedule = shouldAutoRefreshRun({
      autoRefresh: this.activeAutoRefresh,
      playbackOnly: this.playbackOnly,
      isPlayback: this.isPlayback,
    })

    for (const source of sources) {
      const connector = normalizeExecutionConnector(source.connectorType || source.type)
      if (connector === "websocket" || connector === "postmessage" || connector === "webhook") {
        const sub = createStreamSubscription(
          source,
          (tables) => {
            if (tables.some((t) => t.rows.length > 0)) {
              const prevTables = this.lastLiveTablesBySourceId.get(source.id)
              this.lastLiveTablesBySourceId.set(
                source.id,
                prevTables ? mergeStreamLiveTables(prevTables, tables, source.tables) : tables,
              )
            }
            this.onResult({
              sourceId: source.id,
              tables,
              rawPayload: tables[0]?.rows ?? [],
              rawText: JSON.stringify(tables[0]?.rows ?? []),
              elapsedMs: 0,
              logs: [],
              updatedAt: new Date().toISOString(),
            })
          },
          undefined,
          this.projectParams,
        )
        this.streams.set(source.id, sub)
      }

      if (canAutoSchedule && !isPassiveStreamSource(source) && !hasInternalStreamPoller(source)) {
        const sourceSec = resolveRefreshIntervalSec(source)
        if (sourceSec > 0) {
          const timer = setInterval(() => {
            if (!this.isSourceActiveForPolling(source.id)) return
            void this.refreshSource(source.id, { respectTableNone: true })
          }, sourceSec * 1000)
          this.timers.set(source.id, timer)
        }
        // Group table-level override timers by interval so each cadence updates ONLY its target tables (`DEF-DATA-18`)
        const tableSecGroups = new Map<number, Set<string>>()
        for (const table of source.tables ?? []) {
          if (table.refreshPolicy && table.refreshPolicy.mode !== "follow_source") {
            const tableSec = resolveTableRefreshIntervalSec(source, table)
            if (tableSec > 0 && tableSec !== sourceSec) {
              let group = tableSecGroups.get(tableSec)
              if (!group) {
                group = new Set<string>()
                tableSecGroups.set(tableSec, group)
              }
              group.add(table.id)
              if (table.name) group.add(table.name)
            }
          }
        }
        for (const [tableSec, targetTableIds] of tableSecGroups.entries()) {
          const tableTimer = setInterval(() => {
            if (!this.isSourceActiveForPolling(source.id)) return
            void this.refreshSource(source.id, { targetTableIds })
          }, tableSec * 1000)
          this.timers.set(`${source.id}::tableSec::${tableSec}`, tableTimer)
        }
      }
    }

    if (options.runInitial) {
      void this.refreshAll()
    }
  }

  private finalizeExecutedResult(
    source: DataSourceDef,
    result: DataSourceExecutionResult,
    options?: { targetTableIds?: ReadonlySet<string>; respectTableNone?: boolean },
  ): { result: DataSourceExecutionResult; shouldEmit: boolean } {
    const connector = normalizeExecutionConnector(source.connectorType || source.type)
    const isStream = connector === "webhook" || connector === "websocket" || connector === "postmessage"
    if (
      connector === "webhook" &&
      !result.error &&
      extractWebhookTarget(source) !== null &&
      (isEmptyWebhookPollPayload(result.rawPayload) ||
        (result.tables.length > 0 &&
          result.tables.every((t) => t.rows.length === 0 && isUnmentionedSiblingTable(t))))
    ) {
      const prevTables = this.lastLiveTablesBySourceId.get(source.id)
      if (prevTables && prevTables.some((t) => t.rows.length > 0)) {
        return {
          result: { ...result, tables: prevTables },
          shouldEmit: false,
        }
      }
      return {
        result,
        shouldEmit: false,
      }
    }
    if (!result.error) {
      const prevTables = this.lastLiveTablesBySourceId.get(source.id)
      let nextTables =
        isStream && prevTables && result.tables.some((t) => t.rows.length > 0)
          ? mergeStreamLiveTables(prevTables, result.tables, source.tables)
          : result.tables

      // Preserve non-target sibling tables on per-table override ticks (`DEF-DATA-18`)
      if (options?.targetTableIds && options.targetTableIds.size > 0 && prevTables && prevTables.length > 0) {
        const targets = options.targetTableIds
        nextTables = nextTables.map((tbl) => {
          if (targets.has(tbl.id) || targets.has(tbl.name)) return tbl
          const cached = prevTables.find((p) => p.id === tbl.id || p.name === tbl.name)
          return cached ?? tbl
        })
      }

      // Preserve tables whose table-level refresh policy is disabled ("none") on source-level periodic ticks (`DEF-DATA-18`)
      if (options?.respectTableNone && prevTables && prevTables.length > 0 && source.tables?.length) {
        const disabledTableKeys = new Set<string>()
        for (const t of source.tables) {
          if (t.refreshPolicy && resolveTableRefreshIntervalSec(source, t) === 0) {
            disabledTableKeys.add(t.id)
            if (t.name) disabledTableKeys.add(t.name)
          }
        }
        if (disabledTableKeys.size > 0) {
          nextTables = nextTables.map((tbl) => {
            if (!disabledTableKeys.has(tbl.id) && !disabledTableKeys.has(tbl.name)) return tbl
            const cached = prevTables.find((p) => p.id === tbl.id || p.name === tbl.name)
            return cached ?? tbl
          })
        }
      }

      if (nextTables.some((t) => t.rows.length > 0) || !prevTables) {
        this.lastLiveTablesBySourceId.set(source.id, nextTables)
      }
      return {
        result: nextTables === result.tables ? result : { ...result, tables: nextTables },
        shouldEmit: true,
      }
    }
    return { result, shouldEmit: true }
  }

  async refreshSource(
    sourceId: string,
    options?: { targetTableIds?: ReadonlySet<string>; respectTableNone?: boolean },
  ): Promise<DataSourceExecutionResult | null> {
    const source = this.sources.find((s) => s.id === sourceId)
    if (!source || isPassiveStreamSource(source)) return null
    const run = () => executeDataSource(source, { projectParams: this.projectParams })
    const rawResult = await (this.semaphore.getLimit() === 0 ? run() : this.semaphore.run(run))
    const finalized = this.finalizeExecutedResult(source, rawResult, options)
    if (finalized.shouldEmit) {
      this.onResult(finalized.result)
    }
    return finalized.result
  }

  async refreshAll(): Promise<DataSourceExecutionResult[]> {
    const limit = this.semaphore.getLimit()
    const runnableSources = this.sources.filter(
      (source) => !isPassiveStreamSource(source) && this.isSourceActiveForPolling(source.id),
    )
    const rawResults = await Promise.all(
      runnableSources.map((source) => {
        const run = () => executeDataSource(source, { projectParams: this.projectParams })
        return limit === 0 ? run() : this.semaphore.run(run)
      }),
    )
    const finalizedResults = runnableSources.map((source, idx) =>
      this.finalizeExecutedResult(source, rawResults[idx]!),
    )
    for (const item of finalizedResults) {
      if (item.shouldEmit) {
        this.onResult(item.result)
      }
    }
    return finalizedResults.map((item) => item.result)
  }

  private clearTimersAndStreams() {
    for (const timer of this.timers.values()) clearInterval(timer)
    this.timers.clear()
    for (const stream of this.streams.values()) stream.close()
    this.streams.clear()
    this.lastLiveTablesBySourceId.clear()
  }

  dispose() {
    this.clearTimersAndStreams()
  }
}
