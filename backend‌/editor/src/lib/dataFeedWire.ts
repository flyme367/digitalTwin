import { Builder, ByteBuffer } from "flatbuffers"
import {
  DataFeedEnvelope,
  DataFeedEnvelopeT,
  DataFeedKind,
  DataHeaderT,
  DataKvEntryT,
  DataParsedTableT,
  DataParseFormat,
  DataParseRequestMsgT,
  DataProxyAuthKind,
  DataProxyAuthT,
  DataProxyRequestMsgT,
  DataProxyResponseMsgT,
  DataRowT,
  DataStreamFrameT,
  DataStreamMode,
  DataValueKind,
  DataValueT,
  DbAuthMode,
  DbConnectRequestT,
  DbKind,
  DbParamEntryT,
  DbQueryMode,
  DbQueryRequestT,
  WebhookPollRequestT,
  type DataParsedTable,
  type DataProxyAuth as FbsDataProxyAuth,
  type DataValue,
} from "@/lib/generated/data-feed/data_feed"

export const DTDF_CONTENT_TYPE = "application/x-flatbuffers"

export type DataProxyAuth =
  | { type: "none" }
  | { type: "basic"; username: string; password: string }
  | { type: "bearer"; token: string }
  | { type: "apiKey"; header: string; value: string }

export type ParseFormat = "json" | "csv" | "xlsx" | "xls" | "text" | "geojson"

export type DataProxyRequest = {
  url: string
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
  headers?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  auth?: DataProxyAuth
  timeoutMs?: number
  parseFormat?: ParseFormat
}

export type ParsedTable = {
  sheets?: string[]
  activeSheet?: string
  tableName?: string
  columns: string[]
  rows: Record<string, unknown>[]
}

export type DataProxyResponse = {
  status: number
  headers: Record<string, string>
  bodyJson?: unknown
  bodyText?: string
  bodyBytes?: Uint8Array
  parsedTable?: ParsedTable
  parsedTables?: ParsedTable[]
  elapsedMs: number
}

export type DataParseRequest = {
  format: ParseFormat
  filename?: string
  contentText?: string
  contentBase64?: string
  contentBytes?: Uint8Array
  delimiter?: string
  sheetName?: string
  headerRow?: boolean
}

export type DataParseResponse = ParsedTable & {
  tables?: ParsedTable[]
}

export type DbKindType = "mysql" | "mssql" | "postgres" | "mongodb" | "influxdb" | "sqlite"
export type DbQueryModeType = "tables" | "sql" | "flux" | "collection"
export type DbAuthModeType = "password" | "token" | "none"

export type DbConnectRequestPayload = {
  kind: DbKindType
  host?: string
  port?: number
  username?: string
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
  authMode?: DbAuthModeType
  sqliteBytes?: Uint8Array
}

export type DbTableInfoItem = {
  name: string
  kind: string
}

export type DbConnectResponsePayload = {
  ok: boolean
  databases: string[]
  schemas: string[]
  tables: DbTableInfoItem[]
  message: string
}

export type DbQueryRequestPayload = DbConnectRequestPayload & {
  mode?: DbQueryModeType
  selectedTables?: string[]
  sql?: string
  params?: Record<string, string>
  maxRows?: number
}

export type DbQueryResponsePayload = {
  tables: ParsedTable[]
  elapsedMs: number
  warnings: string[]
}

export type WebhookPollRequestPayload = {
  projectId: string
  channel: string
  clear?: boolean
  maxRows?: number
}

export type WebhookPollResponsePayload = {
  events: unknown[]
  tables: ParsedTable[]
  totalReceived: number
}

export type DataStreamFramePayload = {
  sourceId: string
  sequence: number
  timestampMs: number
  mode: "replace" | "append"
  table?: ParsedTable
  payload?: unknown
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

function mapParseFormat(fmt: ParseFormat | undefined): DataParseFormat {
  switch (fmt) {
    case "csv":
      return DataParseFormat.Csv
    case "xlsx":
      return DataParseFormat.Xlsx
    case "xls":
      return DataParseFormat.Xls
    case "text":
      return DataParseFormat.Text
    case "geojson":
      return DataParseFormat.GeoJson
    default:
      return DataParseFormat.Json
  }
}

function unmapParseFormat(fmt: DataParseFormat): ParseFormat {
  switch (fmt) {
    case DataParseFormat.Csv:
      return "csv"
    case DataParseFormat.Xlsx:
      return "xlsx"
    case DataParseFormat.Xls:
      return "xls"
    case DataParseFormat.Text:
      return "text"
    case DataParseFormat.GeoJson:
      return "geojson"
    default:
      return "json"
  }
}

function decodeDataProxyAuth(raw: FbsDataProxyAuth | null): DataProxyAuth | undefined {
  if (!raw) return undefined
  switch (raw.kind()) {
    case DataProxyAuthKind.Basic:
      return {
        type: "basic",
        username: raw.username() ?? "",
        password: raw.password() ?? "",
      }
    case DataProxyAuthKind.Bearer:
      return {
        type: "bearer",
        token: raw.token() ?? "",
      }
    case DataProxyAuthKind.ApiKey:
      return {
        type: "apiKey",
        header: raw.headerName() ?? "",
        value: raw.headerValue() ?? "",
      }
    default:
      return { type: "none" }
  }
}

export function encodeDataValueT(value: unknown, depth = 0): DataValueT {
  if (depth > 32 || value === null || value === undefined) {
    return new DataValueT(DataValueKind.Null)
  }
  if (typeof value === "boolean") {
    return new DataValueT(DataValueKind.Boolean, value)
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return new DataValueT(DataValueKind.Null)
    if (Number.isSafeInteger(value)) {
      return new DataValueT(DataValueKind.Int, false, BigInt(value))
    }
    return new DataValueT(DataValueKind.Float, false, 0n, value)
  }
  if (typeof value === "string") {
    return new DataValueT(DataValueKind.Text, false, 0n, 0, value)
  }
  if (value instanceof Uint8Array) {
    return new DataValueT(DataValueKind.Bytes, false, 0n, 0, null, Array.from(value))
  }
  if (Array.isArray(value)) {
    return new DataValueT(
      DataValueKind.List,
      false,
      0n,
      0,
      null,
      [],
      value.map((item) => encodeDataValueT(item, depth + 1)),
    )
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && typeof v !== "function" && typeof v !== "symbol")
      .map(([k, v]) => new DataKvEntryT(k, encodeDataValueT(v, depth + 1)))
    return new DataValueT(DataValueKind.Map, false, 0n, 0, null, [], [], entries)
  }
  return new DataValueT(DataValueKind.Null)
}

function decodeDataValueInner(raw: DataValue | null, depth: number, budget: DecodeBudget): unknown {
  if (!raw) return null
  if (depth > MAX_FLATBUFFERS_DEPTH) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  consumeDecodeBudget(budget)
  switch (raw.kind()) {
    case DataValueKind.Null:
      return null
    case DataValueKind.Boolean:
      return raw.boolVal()
    case DataValueKind.Int:
      return Number(raw.intVal())
    case DataValueKind.Float:
      return raw.floatVal()
    case DataValueKind.Text:
      return raw.textVal() ?? ""
    case DataValueKind.Bytes:
      return raw.bytesValArray() ?? new Uint8Array(0)
    case DataValueKind.List: {
      const len = raw.listValLength()
      const out: unknown[] = []
      for (let i = 0; i < len; i += 1) {
        const item = raw.listVal(i)
        out.push(item ? decodeDataValueInner(item, depth + 1, budget) : (consumeDecodeBudget(budget), null))
      }
      return out
    }
    case DataValueKind.Map: {
      const out: Record<string, unknown> = {}
      for (let i = 0; i < raw.mapValLength(); i += 1) {
        consumeDecodeBudget(budget)
        const entry = raw.mapVal(i)
        const key = entry?.key()
        if (key !== null && key !== undefined) {
          out[key] = decodeDataValueInner(entry?.value() ?? null, depth + 1, budget)
        }
      }
      return out
    }
    default:
      return null
  }
}

export function decodeDataValue(
  raw: DataValue | null,
  depth = 0,
  budget: DecodeBudget = { count: 0 },
): unknown {
  if (!raw) return null
  if (depth > MAX_FLATBUFFERS_DEPTH) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  if (depth === 0 && raw.bb) {
    const bytes = raw.bb.bytes()
    const state = createValidationState()
    if (
      !isValidFlatBufferTableAt(bytes, raw.bb, raw.bb_pos) ||
      validateDataValueAt(bytes, raw.bb, raw.bb_pos, 0, state) === null
    ) {
      throw new Error(DTDF_CORRUPT_PARSE_ERROR)
    }
  }
  return decodeDataValueInner(raw, depth, budget)
}

function encodeParsedTableT(table: ParsedTable): DataParsedTableT {
  const cols = table.columns ?? []
  const rows = (table.rows ?? []).map(
    (row) => new DataRowT(cols.map((col) => encodeDataValueT(row[col]))),
  )
  return new DataParsedTableT(
    table.sheets ?? [],
    table.activeSheet ?? null,
    cols,
    rows,
    table.tableName ?? null,
  )
}

function decodeParsedTable(
  raw: DataParsedTable | null,
  depth = 0,
  budget: DecodeBudget = { count: 0 },
): ParsedTable | undefined {
  if (!raw) return undefined
  if (depth > MAX_FLATBUFFERS_DEPTH) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  consumeDecodeBudget(budget)
  const sheets: string[] = []
  for (let i = 0; i < raw.sheetsLength(); i += 1) {
    const item = raw.sheets(i)
    if (item !== null) sheets.push(item)
  }
  const columns: string[] = []
  for (let i = 0; i < raw.columnsLength(); i += 1) {
    const col = raw.columns(i)
    if (col !== null) columns.push(col)
  }
  const rows: Record<string, unknown>[] = []
  for (let r = 0; r < raw.rowsLength(); r += 1) {
    consumeDecodeBudget(budget)
    const row = raw.rows(r)
    if (!row) continue
    const cellCount = row.cellsLength()
    const obj: Record<string, unknown> = {}
    for (let c = 0; c < columns.length; c += 1) {
      if (c < cellCount) {
        const cell = row.cells(c)
        obj[columns[c]!] = cell
          ? decodeDataValueInner(cell, depth, budget)
          : (consumeDecodeBudget(budget), null)
      } else {
        consumeDecodeBudget(budget)
        obj[columns[c]!] = null
      }
    }
    rows.push(obj)
  }
  const activeSheet = raw.activeSheet()
  const tableName = raw.tableName()
  return {
    ...(sheets.length > 0 ? { sheets } : {}),
    ...(activeSheet ? { activeSheet } : {}),
    ...(tableName ? { tableName } : {}),
    columns,
    rows,
  }
}

export function encodeDataProxyRequest(req: DataProxyRequest): Uint8Array {
  const headers = Object.entries(req.headers ?? {}).map(([k, v]) => new DataHeaderT(k, v))
  const query = Object.entries(req.query ?? {}).map(([k, v]) => new DataHeaderT(k, v))

  let bodyBytes: number[] = []
  let bodyContentType: string | null = null
  if (req.body instanceof Uint8Array) {
    bodyBytes = Array.from(req.body)
  } else if (typeof req.body === "string" && req.body.length > 0) {
    bodyBytes = Array.from(new TextEncoder().encode(req.body))
  } else if (req.body !== undefined && req.body !== null) {
    bodyBytes = Array.from(new TextEncoder().encode(JSON.stringify(req.body)))
    bodyContentType = "application/json"
  }

  let auth: DataProxyAuthT | null = null
  if (req.auth) {
    switch (req.auth.type) {
      case "basic":
        auth = new DataProxyAuthT(DataProxyAuthKind.Basic, req.auth.username, req.auth.password)
        break
      case "bearer":
        auth = new DataProxyAuthT(DataProxyAuthKind.Bearer, null, null, req.auth.token)
        break
      case "apiKey":
        auth = new DataProxyAuthT(
          DataProxyAuthKind.ApiKey,
          null,
          null,
          null,
          req.auth.header,
          req.auth.value,
        )
        break
      default:
        auth = new DataProxyAuthT(DataProxyAuthKind.None)
        break
    }
  }

  const msg = new DataProxyRequestMsgT(
    req.url,
    req.method ?? "GET",
    headers,
    query,
    bodyBytes,
    bodyContentType,
    auth,
    Math.max(0, Math.trunc(req.timeoutMs ?? 10_000)),
    mapParseFormat(req.parseFormat),
    req.parseFormat !== undefined,
  )
  const env = new DataFeedEnvelopeT(DataFeedKind.ProxyRequest, msg)
  const builder = new Builder(512)
  const root = env.pack(builder)
  DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export const DTDF_CORRUPT_PARSE_ERROR = "FlatBuffers 响应解析失败：无效或已损坏的二进制数据"
const MAX_FLATBUFFERS_DEPTH = 64
export const MAX_DECODED_DATA_NODES = 250_000

type DecodeBudget = { count: number }

function consumeDecodeBudget(budget: DecodeBudget): void {
  budget.count += 1
  if (budget.count > MAX_DECODED_DATA_NODES) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
}

type ValidationState = {
  activeAncestors: Set<number>
  validatedDataValueDepth: Map<number, number>
  validatedKvEntryDepth: Map<number, number>
  validatedRowDepth: Map<number, number>
  validatedParsedTableDepth: Map<number, number>
  validatedFlatTables: Set<number>
}

function createValidationState(): ValidationState {
  return {
    activeAncestors: new Set<number>(),
    validatedDataValueDepth: new Map<number, number>(),
    validatedKvEntryDepth: new Map<number, number>(),
    validatedRowDepth: new Map<number, number>(),
    validatedParsedTableDepth: new Map<number, number>(),
    validatedFlatTables: new Set<number>(),
  }
}

function isValidFlatBufferTableAt(bytes: Uint8Array, bb: ByteBuffer, tablePos: number): boolean {
  if (!Number.isInteger(tablePos) || tablePos < 8 || tablePos + 4 > bytes.byteLength) {
    return false
  }
  const vtableSoffset = bb.readInt32(tablePos)
  const vtablePos = tablePos - vtableSoffset
  if (!Number.isInteger(vtablePos) || vtablePos < 8 || vtablePos + 4 > bytes.byteLength) {
    return false
  }
  const vtableSize = bb.readUint16(vtablePos)
  const tableSize = bb.readUint16(vtablePos + 2)
  if (
    vtableSize < 4 ||
    vtableSize % 2 !== 0 ||
    vtablePos + vtableSize > bytes.byteLength ||
    tableSize < 4 ||
    tablePos + tableSize > bytes.byteLength
  ) {
    return false
  }
  for (let off = 4; off < vtableSize; off += 2) {
    const fieldOffset = bb.readUint16(vtablePos + off)
    if (fieldOffset !== 0 && (fieldOffset < 4 || fieldOffset >= tableSize)) {
      return false
    }
  }
  return true
}

function hasValidFieldSpanAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  vtableOffset: number,
  byteWidth: number,
): boolean {
  const off = bb.__offset(tablePos, vtableOffset)
  if (!off) return true
  const vtablePos = tablePos - bb.readInt32(tablePos)
  const tableSize = bb.readUint16(vtablePos + 2)
  const fieldPos = tablePos + off
  return (
    off + byteWidth <= tableSize &&
    fieldPos >= 8 &&
    fieldPos + byteWidth <= bytes.byteLength
  )
}

function isValidStringAt(bytes: Uint8Array, bb: ByteBuffer, offsetPos: number): boolean {
  if (!Number.isInteger(offsetPos) || offsetPos < 8 || offsetPos + 4 > bytes.byteLength) {
    return false
  }
  const strPos = offsetPos + bb.readInt32(offsetPos)
  if (!Number.isInteger(strPos) || strPos < 8 || strPos + 4 > bytes.byteLength) {
    return false
  }
  const strLen = bb.readInt32(strPos)
  return strLen >= 0 && strPos + 4 + strLen <= bytes.byteLength
}

function hasValidStringFieldAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  vtableOffset: number,
): boolean {
  const off = bb.__offset(tablePos, vtableOffset)
  if (!off) return true
  if (!hasValidFieldSpanAt(bytes, bb, tablePos, vtableOffset, 4)) {
    return false
  }
  return isValidStringAt(bytes, bb, tablePos + off)
}

function getValidatedVectorBounds(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  vtableOffset: number,
  elemSize: number,
): { present: false } | { present: true; vecPos: number; vecLen: number } | null {
  const off = bb.__offset(tablePos, vtableOffset)
  if (!off) return { present: false }
  if (!hasValidFieldSpanAt(bytes, bb, tablePos, vtableOffset, 4)) {
    return null
  }
  const fieldPos = tablePos + off
  const vecPos = fieldPos + bb.readInt32(fieldPos)
  if (!Number.isInteger(vecPos) || vecPos < 8 || vecPos + 4 > bytes.byteLength) {
    return null
  }
  const vecLen = bb.readInt32(vecPos)
  if (vecLen < 0 || vecPos + 4 + vecLen * elemSize > bytes.byteLength) {
    return null
  }
  return { present: true, vecPos, vecLen }
}

function hasValidVectorFieldAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  vtableOffset: number,
  elemSize: number,
): boolean {
  return getValidatedVectorBounds(bytes, bb, tablePos, vtableOffset, elemSize) !== null
}

function hasValidStringVectorFieldAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  vtableOffset: number,
): boolean {
  const vec = getValidatedVectorBounds(bytes, bb, tablePos, vtableOffset, 4)
  if (!vec) return false
  if (!vec.present) return true
  for (let i = 0; i < vec.vecLen; i += 1) {
    if (!isValidStringAt(bytes, bb, vec.vecPos + 4 + i * 4)) {
      return false
    }
  }
  return true
}

function getValidatedSubtablePos(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  vtableOffset: number,
): { present: false } | { present: true; subPos: number } | null {
  const off = bb.__offset(tablePos, vtableOffset)
  if (!off) return { present: false }
  if (!hasValidFieldSpanAt(bytes, bb, tablePos, vtableOffset, 4)) {
    return null
  }
  const fieldPos = tablePos + off
  const subPos = fieldPos + bb.readInt32(fieldPos)
  if (!isValidFlatBufferTableAt(bytes, bb, subPos)) {
    return null
  }
  return { present: true, subPos }
}

function hasValidFlatTableVectorFieldAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  vtableOffset: number,
  state: ValidationState,
  validateElem: (bytes: Uint8Array, bb: ByteBuffer, elemPos: number) => boolean,
): boolean {
  const vec = getValidatedVectorBounds(bytes, bb, tablePos, vtableOffset, 4)
  if (!vec) return false
  if (!vec.present) return true
  for (let i = 0; i < vec.vecLen; i += 1) {
    const elemPtrPos = vec.vecPos + 4 + i * 4
    const elemPos = elemPtrPos + bb.readInt32(elemPtrPos)
    if (state.validatedFlatTables.has(elemPos)) {
      continue
    }
    if (!isValidFlatBufferTableAt(bytes, bb, elemPos)) {
      return false
    }
    if (!validateElem(bytes, bb, elemPos)) {
      return false
    }
    state.validatedFlatTables.add(elemPos)
  }
  return true
}

function validateTableVectorDepthAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  vtableOffset: number,
  depth: number,
  depthDelta: number,
  state: ValidationState,
  validateElem: (
    bytes: Uint8Array,
    bb: ByteBuffer,
    elemPos: number,
    depth: number,
    state: ValidationState,
  ) => number | null,
): number | null {
  const vec = getValidatedVectorBounds(bytes, bb, tablePos, vtableOffset, 4)
  if (!vec) return null
  if (!vec.present || vec.vecLen === 0) return 0
  const elemDepth = depth + depthDelta
  if (elemDepth > MAX_FLATBUFFERS_DEPTH) return null
  let maxSubtreeDepth = 0
  for (let i = 0; i < vec.vecLen; i += 1) {
    const elemPtrPos = vec.vecPos + 4 + i * 4
    const elemPos = elemPtrPos + bb.readInt32(elemPtrPos)
    if (!isValidFlatBufferTableAt(bytes, bb, elemPos)) {
      return null
    }
    const subDepth = validateElem(bytes, bb, elemPos, elemDepth, state)
    if (subDepth === null) {
      return null
    }
    const candidate = depthDelta + subDepth
    if (candidate > maxSubtreeDepth) {
      maxSubtreeDepth = candidate
    }
  }
  return maxSubtreeDepth
}

function isValidDataHeaderAt(bytes: Uint8Array, bb: ByteBuffer, tablePos: number): boolean {
  return (
    hasValidStringFieldAt(bytes, bb, tablePos, 4) &&
    hasValidStringFieldAt(bytes, bb, tablePos, 6)
  )
}

function isValidDataProxyAuthAt(bytes: Uint8Array, bb: ByteBuffer, tablePos: number): boolean {
  return (
    hasValidStringFieldAt(bytes, bb, tablePos, 6) &&
    hasValidStringFieldAt(bytes, bb, tablePos, 8) &&
    hasValidStringFieldAt(bytes, bb, tablePos, 10) &&
    hasValidStringFieldAt(bytes, bb, tablePos, 12) &&
    hasValidStringFieldAt(bytes, bb, tablePos, 14)
  )
}

function isValidDbTableInfoAt(bytes: Uint8Array, bb: ByteBuffer, tablePos: number): boolean {
  return (
    hasValidStringFieldAt(bytes, bb, tablePos, 4) &&
    hasValidStringFieldAt(bytes, bb, tablePos, 6)
  )
}

function validateDataKvEntryAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  depth: number,
  state: ValidationState,
): number | null {
  if (depth > MAX_FLATBUFFERS_DEPTH) return null
  if (state.activeAncestors.has(tablePos)) return null
  const cached = state.validatedKvEntryDepth.get(tablePos)
  if (cached !== undefined) {
    return depth + cached > MAX_FLATBUFFERS_DEPTH ? null : cached
  }
  if (!hasValidStringFieldAt(bytes, bb, tablePos, 4)) {
    return null
  }
  const valueSub = getValidatedSubtablePos(bytes, bb, tablePos, 6)
  if (!valueSub) return null
  if (!valueSub.present) {
    state.validatedKvEntryDepth.set(tablePos, 0)
    return 0
  }
  state.activeAncestors.add(tablePos)
  const valueDepth = validateDataValueAt(bytes, bb, valueSub.subPos, depth + 1, state)
  state.activeAncestors.delete(tablePos)
  if (valueDepth === null) return null
  const subtreeDepth = 1 + valueDepth
  state.validatedKvEntryDepth.set(tablePos, subtreeDepth)
  return subtreeDepth
}

function validateDataValueAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  depth: number,
  state: ValidationState,
): number | null {
  if (depth > MAX_FLATBUFFERS_DEPTH) return null
  if (state.activeAncestors.has(tablePos)) return null
  const cached = state.validatedDataValueDepth.get(tablePos)
  if (cached !== undefined) {
    return depth + cached > MAX_FLATBUFFERS_DEPTH ? null : cached
  }
  if (
    !hasValidFieldSpanAt(bytes, bb, tablePos, 8, 8) ||
    !hasValidFieldSpanAt(bytes, bb, tablePos, 10, 8) ||
    !hasValidStringFieldAt(bytes, bb, tablePos, 12) ||
    !hasValidVectorFieldAt(bytes, bb, tablePos, 14, 1)
  ) {
    return null
  }
  state.activeAncestors.add(tablePos)
  const listSubDepth = validateTableVectorDepthAt(
    bytes,
    bb,
    tablePos,
    16,
    depth,
    1,
    state,
    validateDataValueAt,
  )
  if (listSubDepth === null) {
    state.activeAncestors.delete(tablePos)
    return null
  }
  const mapSubDepth = validateTableVectorDepthAt(
    bytes,
    bb,
    tablePos,
    18,
    depth,
    0,
    state,
    validateDataKvEntryAt,
  )
  state.activeAncestors.delete(tablePos)
  if (mapSubDepth === null) {
    return null
  }
  const maxSubtreeDepth = Math.max(listSubDepth, mapSubDepth)
  state.validatedDataValueDepth.set(tablePos, maxSubtreeDepth)
  return maxSubtreeDepth
}

function validateDataRowAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  depth: number,
  state: ValidationState,
): number | null {
  if (depth > MAX_FLATBUFFERS_DEPTH) return null
  if (state.activeAncestors.has(tablePos)) return null
  const cached = state.validatedRowDepth.get(tablePos)
  if (cached !== undefined) {
    return depth + cached > MAX_FLATBUFFERS_DEPTH ? null : cached
  }
  state.activeAncestors.add(tablePos)
  const cellsDepth = validateTableVectorDepthAt(
    bytes,
    bb,
    tablePos,
    4,
    depth,
    0,
    state,
    validateDataValueAt,
  )
  state.activeAncestors.delete(tablePos)
  if (cellsDepth === null) return null
  state.validatedRowDepth.set(tablePos, cellsDepth)
  return cellsDepth
}

function validateParsedTableAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  depth: number,
  state: ValidationState,
): number | null {
  if (depth > MAX_FLATBUFFERS_DEPTH) return null
  if (state.activeAncestors.has(tablePos)) return null
  const cached = state.validatedParsedTableDepth.get(tablePos)
  if (cached !== undefined) {
    return depth + cached > MAX_FLATBUFFERS_DEPTH ? null : cached
  }
  if (
    !hasValidStringVectorFieldAt(bytes, bb, tablePos, 4) ||
    !hasValidStringFieldAt(bytes, bb, tablePos, 6) ||
    !hasValidStringVectorFieldAt(bytes, bb, tablePos, 8) ||
    !hasValidStringFieldAt(bytes, bb, tablePos, 12)
  ) {
    return null
  }
  state.activeAncestors.add(tablePos)
  const rowsDepth = validateTableVectorDepthAt(
    bytes,
    bb,
    tablePos,
    10,
    depth,
    0,
    state,
    validateDataRowAt,
  )
  state.activeAncestors.delete(tablePos)
  if (rowsDepth === null) return null
  state.validatedParsedTableDepth.set(tablePos, rowsDepth)
  return rowsDepth
}

function isValidDataProxyRequestAt(bytes: Uint8Array, bb: ByteBuffer, tablePos: number): boolean {
  const state = createValidationState()
  if (
    !hasValidStringFieldAt(bytes, bb, tablePos, 4) ||
    !hasValidStringFieldAt(bytes, bb, tablePos, 6) ||
    !hasValidFlatTableVectorFieldAt(bytes, bb, tablePos, 8, state, isValidDataHeaderAt) ||
    !hasValidFlatTableVectorFieldAt(bytes, bb, tablePos, 10, state, isValidDataHeaderAt) ||
    !hasValidVectorFieldAt(bytes, bb, tablePos, 12, 1) ||
    !hasValidStringFieldAt(bytes, bb, tablePos, 14) ||
    !hasValidFieldSpanAt(bytes, bb, tablePos, 18, 4)
  ) {
    return false
  }
  const authSub = getValidatedSubtablePos(bytes, bb, tablePos, 16)
  if (!authSub) return false
  if (authSub.present && !isValidDataProxyAuthAt(bytes, bb, authSub.subPos)) {
    return false
  }
  return true
}

function isValidDataProxyResponseAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  depth: number,
): boolean {
  if (depth > MAX_FLATBUFFERS_DEPTH) return false
  const state = createValidationState()
  if (
    !hasValidFieldSpanAt(bytes, bb, tablePos, 4, 2) ||
    !hasValidFlatTableVectorFieldAt(bytes, bb, tablePos, 6, state, isValidDataHeaderAt) ||
    !hasValidVectorFieldAt(bytes, bb, tablePos, 8, 1) ||
    !hasValidStringFieldAt(bytes, bb, tablePos, 10) ||
    !hasValidFieldSpanAt(bytes, bb, tablePos, 14, 8)
  ) {
    return false
  }
  const parsedTableSub = getValidatedSubtablePos(bytes, bb, tablePos, 12)
  if (!parsedTableSub) return false
  if (parsedTableSub.present && validateParsedTableAt(bytes, bb, parsedTableSub.subPos, depth, state) === null) {
    return false
  }
  const bodyValueSub = getValidatedSubtablePos(bytes, bb, tablePos, 16)
  if (!bodyValueSub) return false
  if (bodyValueSub.present && validateDataValueAt(bytes, bb, bodyValueSub.subPos, depth, state) === null) {
    return false
  }
  return (
    validateTableVectorDepthAt(bytes, bb, tablePos, 18, depth, 0, state, validateParsedTableAt) !==
    null
  )
}

function isValidDataParseResponseAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  depth: number,
): boolean {
  if (depth > MAX_FLATBUFFERS_DEPTH) return false
  const state = createValidationState()
  const tableSub = getValidatedSubtablePos(bytes, bb, tablePos, 4)
  if (!tableSub) return false
  if (tableSub.present && validateParsedTableAt(bytes, bb, tableSub.subPos, depth, state) === null) {
    return false
  }
  return validateTableVectorDepthAt(bytes, bb, tablePos, 6, depth, 0, state, validateParsedTableAt) !== null
}

function isValidDataStreamFrameAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  depth: number,
): boolean {
  if (depth > MAX_FLATBUFFERS_DEPTH) return false
  if (
    !hasValidStringFieldAt(bytes, bb, tablePos, 4) ||
    !hasValidFieldSpanAt(bytes, bb, tablePos, 6, 8) ||
    !hasValidFieldSpanAt(bytes, bb, tablePos, 8, 8)
  ) {
    return false
  }
  const state = createValidationState()
  const tableSub = getValidatedSubtablePos(bytes, bb, tablePos, 12)
  if (!tableSub) return false
  if (tableSub.present && validateParsedTableAt(bytes, bb, tableSub.subPos, depth, state) === null) {
    return false
  }
  const payloadSub = getValidatedSubtablePos(bytes, bb, tablePos, 14)
  if (!payloadSub) return false
  if (payloadSub.present && validateDataValueAt(bytes, bb, payloadSub.subPos, depth, state) === null) {
    return false
  }
  return true
}

function isValidDbConnectResponseAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  depth: number,
): boolean {
  if (depth > MAX_FLATBUFFERS_DEPTH) return false
  const state = createValidationState()
  return (
    hasValidStringVectorFieldAt(bytes, bb, tablePos, 6) &&
    hasValidStringVectorFieldAt(bytes, bb, tablePos, 8) &&
    hasValidFlatTableVectorFieldAt(bytes, bb, tablePos, 10, state, isValidDbTableInfoAt) &&
    hasValidStringFieldAt(bytes, bb, tablePos, 12)
  )
}

function isValidDbQueryResponseAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  depth: number,
): boolean {
  if (depth > MAX_FLATBUFFERS_DEPTH) return false
  const state = createValidationState()
  return (
    validateTableVectorDepthAt(bytes, bb, tablePos, 4, depth, 0, state, validateParsedTableAt) !== null &&
    hasValidFieldSpanAt(bytes, bb, tablePos, 6, 8) &&
    hasValidStringVectorFieldAt(bytes, bb, tablePos, 8)
  )
}

function isValidWebhookPollResponseAt(
  bytes: Uint8Array,
  bb: ByteBuffer,
  tablePos: number,
  depth: number,
): boolean {
  if (depth > MAX_FLATBUFFERS_DEPTH) return false
  const state = createValidationState()
  return (
    validateTableVectorDepthAt(bytes, bb, tablePos, 4, depth, 0, state, validateDataValueAt) !== null &&
    validateTableVectorDepthAt(bytes, bb, tablePos, 6, depth, 0, state, validateParsedTableAt) !== null &&
    hasValidFieldSpanAt(bytes, bb, tablePos, 8, 8)
  )
}

function readAndValidateDtdfEnvelope(
  bytes: Uint8Array,
  invalidMsg: string,
): { bb: ByteBuffer; env: DataFeedEnvelope } {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12) {
    throw new Error(invalidMsg)
  }
  const bb = new ByteBuffer(bytes)
  if (!DataFeedEnvelope.bufferHasIdentifier(bb)) {
    throw new Error(invalidMsg)
  }
  const rootPos = bb.readUint32(0)
  if (!isValidFlatBufferTableAt(bytes, bb, rootPos)) {
    throw new Error(invalidMsg)
  }
  return { bb, env: DataFeedEnvelope.getRootAsDataFeedEnvelope(bb) }
}

function hasFlatbuffersContentType(headers: Record<string, string>): boolean {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "content-type" && value.toLowerCase().includes("flatbuffers")) {
      return true
    }
  }
  return false
}

export function decodeDataProxyRequest(bytes: Uint8Array): DataProxyRequest {
  const { bb, env } = readAndValidateDtdfEnvelope(bytes, "代理请求不是有效的 DTDF FlatBuffers。")
  if (env.kind() !== DataFeedKind.ProxyRequest) {
    throw new Error("DTDF 消息类型不是 ProxyRequest。")
  }
  if (!bb.__offset(env.bb_pos, 6)) {
    throw new Error("DTDF 请求缺少 proxyRequest。")
  }
  if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 6, 4)) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const req = env.proxyRequest()
  if (!req || !isValidFlatBufferTableAt(bytes, bb, req.bb_pos) || !isValidDataProxyRequestAt(bytes, bb, req.bb_pos)) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const headers: Record<string, string> = {}
  for (let i = 0; i < req.headersLength(); i += 1) {
    const h = req.headers(i)
    const name = h?.name()
    if (h && name) headers[name] = h.value() ?? ""
  }
  const query: Record<string, string> = {}
  for (let i = 0; i < req.queryLength(); i += 1) {
    const q = req.query(i)
    const name = q?.name()
    if (q && name) query[name] = q.value() ?? ""
  }
  const rawBody = req.bodyBytesArray()
  const auth = decodeDataProxyAuth(req.auth())
  return {
    url: req.url() ?? "",
    method: (req.method() ?? "GET") as DataProxyRequest["method"],
    headers,
    query,
    ...(rawBody && rawBody.byteLength > 0 ? { body: new TextDecoder().decode(rawBody) } : {}),
    ...(auth ? { auth } : {}),
    timeoutMs: req.timeoutMs(),
    ...(req.hasParseFormat() ? { parseFormat: unmapParseFormat(req.parseFormat()) } : {}),
  }
}

export function encodeDataProxyResponse(resp: DataProxyResponse): Uint8Array {
  const headers = Object.entries(resp.headers ?? {}).map(([k, v]) => new DataHeaderT(k, v))
  const bodyBytes = resp.bodyBytes ? Array.from(resp.bodyBytes) : []
  const bodyValue = resp.bodyJson !== undefined ? encodeDataValueT(resp.bodyJson) : null
  const table = resp.parsedTable ? encodeParsedTableT(resp.parsedTable) : null
  const tables =
    resp.parsedTables && resp.parsedTables.length > 0
      ? resp.parsedTables.map((t) => encodeParsedTableT(t))
      : []
  const msg = new DataProxyResponseMsgT(
    resp.status,
    headers,
    bodyBytes,
    resp.bodyText ?? null,
    table,
    BigInt(Math.max(0, Math.trunc(resp.elapsedMs ?? 0))),
    bodyValue,
    tables,
  )
  const env = new DataFeedEnvelopeT(DataFeedKind.ProxyResponse, null, msg)
  const builder = new Builder(512)
  const root = env.pack(builder)
  DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

function decodeDataProxyResponseWithContext(
  bytes: Uint8Array,
  depth: number,
  budget: DecodeBudget,
): DataProxyResponse {
  const { bb, env } = readAndValidateDtdfEnvelope(bytes, "代理响应不是有效的 DTDF FlatBuffers。")
  if (env.kind() === DataFeedKind.Error) {
    if (!hasValidStringFieldAt(bytes, bb, env.bb_pos, 16)) {
      throw new Error(DTDF_CORRUPT_PARSE_ERROR)
    }
    throw new Error(env.errorMessage() ?? "代理请求失败。")
  }
  if (env.kind() !== DataFeedKind.ProxyResponse) {
    throw new Error("DTDF 响应消息类型无效。")
  }
  if (!bb.__offset(env.bb_pos, 8)) {
    throw new Error("DTDF 响应缺少 proxyResponse。")
  }
  if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 8, 4)) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const msg = env.proxyResponse()
  if (
    !msg ||
    !isValidFlatBufferTableAt(bytes, bb, msg.bb_pos) ||
    !isValidDataProxyResponseAt(bytes, bb, msg.bb_pos, depth)
  ) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }

  const headers: Record<string, string> = {}
  for (let i = 0; i < msg.headersLength(); i += 1) {
    const h = msg.headers(i)
    const k = h?.name()
    if (h && k) headers[k] = h.value() ?? ""
  }
  const bodyBytes = msg.bodyBytesArray() ?? undefined
  const bodyText = msg.bodyText() ?? undefined
  const rawBodyVal = msg.bodyValue()
  const bodyJson = rawBodyVal ? decodeDataValueInner(rawBodyVal, depth, budget) : undefined
  const parsedTable = decodeParsedTable(msg.parsedTable(), depth, budget)
  const parsedTables: ParsedTable[] = []
  for (let i = 0; i < msg.parsedTablesLength(); i += 1) {
    const tbl = decodeParsedTable(msg.parsedTables(i), depth, budget)
    if (tbl) parsedTables.push(tbl)
  }
  return {
    status: msg.status(),
    headers,
    ...(bodyBytes && bodyBytes.byteLength > 0 ? { bodyBytes } : {}),
    ...(bodyText !== undefined ? { bodyText } : {}),
    ...(bodyJson !== undefined ? { bodyJson } : {}),
    ...(parsedTable ? { parsedTable } : {}),
    ...(parsedTables.length > 0 ? { parsedTables } : {}),
    elapsedMs: Number(msg.elapsedMs()),
  }
}

export function decodeDataProxyResponse(bytes: Uint8Array): DataProxyResponse {
  return decodeDataProxyResponseWithContext(bytes, 0, { count: 0 })
}

export function encodeDataParseRequest(req: DataParseRequest): Uint8Array {
  let contentBytes: Uint8Array
  if (req.contentBytes && req.contentBytes.byteLength > 0) {
    contentBytes = req.contentBytes
  } else if (req.contentBase64) {
    contentBytes = base64ToBytes(req.contentBase64)
  } else if (req.contentText) {
    contentBytes = new TextEncoder().encode(req.contentText)
  } else {
    contentBytes = new Uint8Array(0)
  }
  const msg = new DataParseRequestMsgT(
    mapParseFormat(req.format),
    req.filename ?? null,
    Array.from(contentBytes),
    req.delimiter ?? null,
    req.sheetName ?? null,
    req.headerRow !== false,
  )
  const env = new DataFeedEnvelopeT(DataFeedKind.ParseRequest, null, null, msg)
  const builder = new Builder(512)
  const root = env.pack(builder)
  DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

function decodeDataParseResponseWithContext(bytes: Uint8Array, budget: DecodeBudget): DataParseResponse {
  const { bb, env } = readAndValidateDtdfEnvelope(bytes, "解析响应不是有效的 DTDF FlatBuffers。")
  if (env.kind() === DataFeedKind.Error) {
    if (!hasValidStringFieldAt(bytes, bb, env.bb_pos, 16)) {
      throw new Error(DTDF_CORRUPT_PARSE_ERROR)
    }
    throw new Error(env.errorMessage() ?? "文件解析失败。")
  }
  if (env.kind() !== DataFeedKind.ParseResponse) {
    throw new Error("DTDF 解析响应类型无效。")
  }
  if (!bb.__offset(env.bb_pos, 12)) {
    throw new Error("DTDF 解析响应缺少 table。")
  }
  if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 12, 4)) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const msg = env.parseResponse()
  if (
    !msg ||
    !isValidFlatBufferTableAt(bytes, bb, msg.bb_pos) ||
    !isValidDataParseResponseAt(bytes, bb, msg.bb_pos, 0)
  ) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const rawTable = msg.table()
  const table = decodeParsedTable(rawTable, 0, budget)
  if (!table) throw new Error("DTDF 解析响应缺少 table。")
  const tables: ParsedTable[] = []
  for (let i = 0; i < msg.tablesLength(); i += 1) {
    const decoded = decodeParsedTable(msg.tables(i), 0, budget)
    if (decoded) tables.push(decoded)
  }
  return {
    ...table,
    ...(tables.length > 0 ? { tables } : {}),
  }
}

export function decodeDataParseResponse(bytes: Uint8Array): DataParseResponse {
  return decodeDataParseResponseWithContext(bytes, { count: 0 })
}

export function encodeDataStreamFrame(frame: DataStreamFramePayload): Uint8Array {
  const msg = new DataStreamFrameT(
    frame.sourceId,
    BigInt(Math.max(0, Math.trunc(frame.sequence))),
    BigInt(Math.max(0, Math.trunc(frame.timestampMs))),
    frame.mode === "append" ? DataStreamMode.Append : DataStreamMode.Replace,
    frame.table ? encodeParsedTableT(frame.table) : null,
    frame.payload !== undefined ? encodeDataValueT(frame.payload) : null,
  )
  const env = new DataFeedEnvelopeT(DataFeedKind.StreamFrame, null, null, null, null, msg)
  const builder = new Builder(256)
  const root = env.pack(builder)
  DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

function decodeDataStreamFrameWithContext(bytes: Uint8Array, budget: DecodeBudget): DataStreamFramePayload {
  const { bb, env } = readAndValidateDtdfEnvelope(bytes, "流帧不是有效的 DTDF FlatBuffers。")
  if (env.kind() !== DataFeedKind.StreamFrame) {
    throw new Error("DTDF 消息类型不是 StreamFrame。")
  }
  if (!bb.__offset(env.bb_pos, 14)) {
    throw new Error("DTDF 缺少 streamFrame。")
  }
  if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 14, 4)) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const frame = env.streamFrame()
  if (
    !frame ||
    !isValidFlatBufferTableAt(bytes, bb, frame.bb_pos) ||
    !isValidDataStreamFrameAt(bytes, bb, frame.bb_pos, 0)
  ) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const table = decodeParsedTable(frame.table(), 0, budget)
  const rawPayload = frame.payload()
  return {
    sourceId: frame.sourceId() ?? "",
    sequence: Number(frame.sequence()),
    timestampMs: Number(frame.timestampMs()),
    mode: frame.mode() === DataStreamMode.Append ? "append" : "replace",
    ...(table ? { table } : {}),
    ...(rawPayload ? { payload: decodeDataValueInner(rawPayload, 0, budget) } : {}),
  }
}

export function decodeDataStreamFrame(bytes: Uint8Array): DataStreamFramePayload {
  return decodeDataStreamFrameWithContext(bytes, { count: 0 })
}

export function isDataFeedBuffer(bytes: Uint8Array): boolean {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8) return false
  return DataFeedEnvelope.bufferHasIdentifier(new ByteBuffer(bytes))
}

export function decodeDataFeedPayload(
  bytes: Uint8Array,
  depth = 0,
  budget: DecodeBudget = { count: 0 },
): {
  data: unknown
  rawText: string
  isError?: boolean
} {
  if (depth > MAX_FLATBUFFERS_DEPTH) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const { bb, env } = readAndValidateDtdfEnvelope(bytes, DTDF_CORRUPT_PARSE_ERROR)
  if (!bb.__offset(env.bb_pos, 4)) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  switch (env.kind()) {
    case DataFeedKind.Error: {
      if (!hasValidStringFieldAt(bytes, bb, env.bb_pos, 16)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const msg = env.errorMessage() ?? "DTDF 错误响应"
      return { data: { error: msg }, rawText: msg, isError: true }
    }
    case DataFeedKind.ProxyResponse: {
      if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 8, 4)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const proxyMsg = env.proxyResponse()
      if (!proxyMsg || !isValidFlatBufferTableAt(bytes, bb, proxyMsg.bb_pos)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const resp = decodeDataProxyResponseWithContext(bytes, depth, budget)
      let data: unknown
      if (resp.bodyJson !== undefined) {
        data = resp.bodyJson
      } else if (resp.parsedTables && resp.parsedTables.length > 0) {
        const primary = resp.parsedTable ?? resp.parsedTables[0]
        data = { ...primary, tables: resp.parsedTables }
      } else if (resp.parsedTable !== undefined) {
        data = resp.parsedTable
      } else if (resp.bodyText !== undefined) {
        data = resp.bodyText
      } else if (resp.bodyBytes && isDataFeedBuffer(resp.bodyBytes)) {
        const inner = decodeDataFeedPayload(resp.bodyBytes, depth + 1, budget)
        data = inner.data
      } else if (resp.bodyBytes && resp.bodyBytes.byteLength > 0 && hasFlatbuffersContentType(resp.headers)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const rawText =
        resp.bodyText ??
        (data !== undefined ? (typeof data === "string" ? data : JSON.stringify(data)) : "")
      return { data, rawText }
    }
    case DataFeedKind.StreamFrame: {
      if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 14, 4)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const frameMsg = env.streamFrame()
      if (!frameMsg || !isValidFlatBufferTableAt(bytes, bb, frameMsg.bb_pos)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const frame = decodeDataStreamFrameWithContext(bytes, budget)
      const data = frame.payload !== undefined ? frame.payload : (frame.table ?? {})
      const rawText = typeof data === "string" ? data : JSON.stringify(data)
      return { data, rawText }
    }
    case DataFeedKind.ParseResponse: {
      if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 12, 4)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const parseMsg = env.parseResponse()
      if (!parseMsg || !isValidFlatBufferTableAt(bytes, bb, parseMsg.bb_pos)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const table = decodeDataParseResponseWithContext(bytes, budget)
      return { data: table, rawText: JSON.stringify(table) }
    }
    case DataFeedKind.DbConnectResponse: {
      if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 20, 4)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const connMsg = env.dbConnectResponse()
      if (!connMsg || !isValidFlatBufferTableAt(bytes, bb, connMsg.bb_pos)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const resp = decodeDbConnectResponse(bytes)
      return { data: resp, rawText: JSON.stringify(resp) }
    }
    case DataFeedKind.DbQueryResponse: {
      if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 24, 4)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const queryMsg = env.dbQueryResponse()
      if (!queryMsg || !isValidFlatBufferTableAt(bytes, bb, queryMsg.bb_pos)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const resp = decodeDbQueryResponseWithContext(bytes, budget)
      return { data: resp, rawText: JSON.stringify(resp) }
    }
    case DataFeedKind.WebhookPollResponse: {
      if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 28, 4)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const whMsg = env.webhookPollResponse()
      if (!whMsg || !isValidFlatBufferTableAt(bytes, bb, whMsg.bb_pos)) {
        throw new Error(DTDF_CORRUPT_PARSE_ERROR)
      }
      const resp = decodeWebhookPollResponseWithContext(bytes, budget)
      return { data: resp, rawText: JSON.stringify(resp) }
    }
    default:
      throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
}

const DB_PORT_MAX = 65535
const WEBHOOK_PROJECT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WEBHOOK_CHANNEL_RE = /^[A-Za-z0-9_-]{1,64}$/

export function clampDbPort(port: number | undefined): number {
  if (typeof port !== "number" || !Number.isFinite(port)) return 0
  return Math.min(DB_PORT_MAX, Math.max(0, Math.trunc(port)))
}

export function mapConnectorToDbKind(connectorType: string | undefined): DbKindType | null {
  const normalized = String(connectorType ?? "")
    .trim()
    .toLowerCase()
    .replace(/^connectors_/, "")
  switch (normalized) {
    case "mysql":
    case "mariadb":
    case "tidb":
    case "oceanbase":
    case "starrocks":
    case "doris":
    case "polardb":
      return "mysql"
    case "sqlserver":
    case "mssql":
      return "mssql"
    case "postgresql":
    case "pgsql":
    case "postgres":
    case "kingbase":
    case "gaussdb":
    case "highgo":
      return "postgres"
    case "mongodb":
      return "mongodb"
    case "influxdb":
      return "influxdb"
    case "sqlite":
      return "sqlite"
    default:
      return null
  }
}

export function validateWebhookIdentifiers(
  projectId: string,
  channel: string,
): { ok: true; projectId: string; channel: string } | { ok: false; error: string } {
  const pid = String(projectId ?? "").trim()
  if (!WEBHOOK_PROJECT_UUID_RE.test(pid)) {
    return { ok: false, error: "无效的项目 ID" }
  }
  const ch = String(channel ?? "").trim()
  if (!WEBHOOK_CHANNEL_RE.test(ch)) {
    return { ok: false, error: "Webhook 通道名称仅支持 1-64 位字母、数字、下划线或连字符" }
  }
  return { ok: true, projectId: pid.toLowerCase(), channel: ch }
}

function mapDbKind(kind: DbKindType): DbKind {
  switch (kind) {
    case "mssql":
      return DbKind.Mssql
    case "postgres":
      return DbKind.Postgres
    case "mongodb":
      return DbKind.Mongodb
    case "influxdb":
      return DbKind.Influxdb
    case "sqlite":
      return DbKind.Sqlite
    default:
      return DbKind.Mysql
  }
}

function mapDbQueryMode(mode: DbQueryModeType | undefined): DbQueryMode {
  switch (mode) {
    case "sql":
      return DbQueryMode.Sql
    case "flux":
      return DbQueryMode.Flux
    case "collection":
      return DbQueryMode.Collection
    default:
      return DbQueryMode.Tables
  }
}

function mapDbAuthMode(mode: DbAuthModeType | undefined): DbAuthMode {
  switch (mode) {
    case "token":
      return DbAuthMode.Token
    case "none":
      return DbAuthMode.None
    default:
      return DbAuthMode.Password
  }
}

export function encodeDbConnectRequest(req: DbConnectRequestPayload): Uint8Array {
  const msg = new DbConnectRequestT(
    mapDbKind(req.kind),
    req.host ?? null,
    clampDbPort(req.port),
    req.username ?? null,
    req.password ?? null,
    req.database ?? null,
    req.schema ?? null,
    req.charset ?? null,
    Boolean(req.ssl),
    Boolean(req.trustServerCertificate),
    req.serverVersion ?? null,
    req.deployment ?? null,
    req.influxVersion ?? null,
    req.org ?? null,
    req.token ?? null,
    mapDbAuthMode(req.authMode),
    req.sqliteBytes ? Array.from(req.sqliteBytes) : [],
  )
  const env = new DataFeedEnvelopeT(
    DataFeedKind.DbConnectRequest,
    null,
    null,
    null,
    null,
    null,
    null,
    msg,
  )
  const builder = new Builder(512)
  const root = env.pack(builder)
  DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

export function decodeDbConnectResponse(bytes: Uint8Array): DbConnectResponsePayload {
  const { bb, env } = readAndValidateDtdfEnvelope(bytes, "数据库连接响应不是有效的 DTDF FlatBuffers。")
  if (env.kind() === DataFeedKind.Error) {
    if (!hasValidStringFieldAt(bytes, bb, env.bb_pos, 16)) {
      throw new Error(DTDF_CORRUPT_PARSE_ERROR)
    }
    throw new Error(env.errorMessage() ?? "数据库连接失败。")
  }
  if (env.kind() !== DataFeedKind.DbConnectResponse) {
    throw new Error("DTDF 数据库连接响应类型无效。")
  }
  if (!bb.__offset(env.bb_pos, 20)) {
    throw new Error("DTDF 响应缺少 dbConnectResponse。")
  }
  if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 20, 4)) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const msg = env.dbConnectResponse()
  if (
    !msg ||
    !isValidFlatBufferTableAt(bytes, bb, msg.bb_pos) ||
    !isValidDbConnectResponseAt(bytes, bb, msg.bb_pos, 0)
  ) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const databases: string[] = []
  for (let i = 0; i < msg.databasesLength(); i += 1) {
    const item = msg.databases(i)
    if (item !== null) databases.push(item)
  }
  const schemas: string[] = []
  for (let i = 0; i < msg.schemasLength(); i += 1) {
    const item = msg.schemas(i)
    if (item !== null) schemas.push(item)
  }
  const tables: DbTableInfoItem[] = []
  for (let i = 0; i < msg.tablesLength(); i += 1) {
    const item = msg.tables(i)
    const name = item?.name()
    if (name) {
      tables.push({ name, kind: item?.kind() ?? "table" })
    }
  }
  return {
    ok: msg.ok(),
    databases,
    schemas,
    tables,
    message: msg.message() ?? "",
  }
}

export function encodeDbQueryRequest(req: DbQueryRequestPayload): Uint8Array {
  const paramEntries = Object.entries(req.params ?? {}).map(([k, v]) => new DbParamEntryT(k, v))
  const msg = new DbQueryRequestT(
    mapDbKind(req.kind),
    req.host ?? null,
    clampDbPort(req.port),
    req.username ?? null,
    req.password ?? null,
    req.database ?? null,
    req.schema ?? null,
    req.charset ?? null,
    Boolean(req.ssl),
    Boolean(req.trustServerCertificate),
    req.serverVersion ?? null,
    req.deployment ?? null,
    req.influxVersion ?? null,
    req.org ?? null,
    req.token ?? null,
    mapDbAuthMode(req.authMode),
    mapDbQueryMode(req.mode),
    req.selectedTables ?? [],
    req.sql ?? null,
    paramEntries,
    Math.max(1, Math.trunc(req.maxRows ?? 1000)),
    req.sqliteBytes ? Array.from(req.sqliteBytes) : [],
  )
  const env = new DataFeedEnvelopeT(
    DataFeedKind.DbQueryRequest,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    msg,
  )
  const builder = new Builder(512)
  const root = env.pack(builder)
  DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

function decodeDbQueryResponseWithContext(bytes: Uint8Array, budget: DecodeBudget): DbQueryResponsePayload {
  const { bb, env } = readAndValidateDtdfEnvelope(bytes, "数据库查询响应不是有效的 DTDF FlatBuffers。")
  if (env.kind() === DataFeedKind.Error) {
    if (!hasValidStringFieldAt(bytes, bb, env.bb_pos, 16)) {
      throw new Error(DTDF_CORRUPT_PARSE_ERROR)
    }
    throw new Error(env.errorMessage() ?? "数据库查询失败。")
  }
  if (env.kind() !== DataFeedKind.DbQueryResponse) {
    throw new Error("DTDF 数据库查询响应类型无效。")
  }
  if (!bb.__offset(env.bb_pos, 24)) {
    throw new Error("DTDF 响应缺少 dbQueryResponse。")
  }
  if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 24, 4)) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const msg = env.dbQueryResponse()
  if (
    !msg ||
    !isValidFlatBufferTableAt(bytes, bb, msg.bb_pos) ||
    !isValidDbQueryResponseAt(bytes, bb, msg.bb_pos, 0)
  ) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const tables: ParsedTable[] = []
  for (let i = 0; i < msg.tablesLength(); i += 1) {
    const tbl = decodeParsedTable(msg.tables(i), 0, budget)
    if (tbl) tables.push(tbl)
  }
  const warnings: string[] = []
  for (let i = 0; i < msg.warningsLength(); i += 1) {
    const w = msg.warnings(i)
    if (w !== null) warnings.push(w)
  }
  return {
    tables,
    elapsedMs: Number(msg.elapsedMs()),
    warnings,
  }
}

export function decodeDbQueryResponse(bytes: Uint8Array): DbQueryResponsePayload {
  return decodeDbQueryResponseWithContext(bytes, { count: 0 })
}

export function encodeWebhookPollRequest(req: WebhookPollRequestPayload): Uint8Array {
  const msg = new WebhookPollRequestT(
    req.projectId,
    req.channel,
    Boolean(req.clear),
    Math.max(1, Math.trunc(req.maxRows ?? 100)),
  )
  const env = new DataFeedEnvelopeT(
    DataFeedKind.WebhookPollRequest,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    msg,
  )
  const builder = new Builder(256)
  const root = env.pack(builder)
  DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

function decodeWebhookPollResponseWithContext(
  bytes: Uint8Array,
  budget: DecodeBudget,
): WebhookPollResponsePayload {
  const { bb, env } = readAndValidateDtdfEnvelope(bytes, "Webhook 响应不是有效的 DTDF FlatBuffers。")
  if (env.kind() === DataFeedKind.Error) {
    if (!hasValidStringFieldAt(bytes, bb, env.bb_pos, 16)) {
      throw new Error(DTDF_CORRUPT_PARSE_ERROR)
    }
    throw new Error(env.errorMessage() ?? "Webhook 轮询失败。")
  }
  if (env.kind() !== DataFeedKind.WebhookPollResponse) {
    throw new Error("DTDF Webhook 响应类型无效。")
  }
  if (!bb.__offset(env.bb_pos, 28)) {
    throw new Error("DTDF 响应缺少 webhookPollResponse。")
  }
  if (!hasValidFieldSpanAt(bytes, bb, env.bb_pos, 28, 4)) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const msg = env.webhookPollResponse()
  if (
    !msg ||
    !isValidFlatBufferTableAt(bytes, bb, msg.bb_pos) ||
    !isValidWebhookPollResponseAt(bytes, bb, msg.bb_pos, 0)
  ) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  }
  const events: unknown[] = []
  for (let i = 0; i < msg.eventsLength(); i += 1) {
    const ev = msg.events(i)
    events.push(ev ? decodeDataValueInner(ev, 0, budget) : (consumeDecodeBudget(budget), null))
  }
  const tables: ParsedTable[] = []
  for (let i = 0; i < msg.tablesLength(); i += 1) {
    const tbl = decodeParsedTable(msg.tables(i), 0, budget)
    if (tbl) tables.push(tbl)
  }
  return {
    events,
    tables,
    totalReceived: Number(msg.totalReceived()),
  }
}

export function decodeWebhookPollResponse(bytes: Uint8Array): WebhookPollResponsePayload {
  return decodeWebhookPollResponseWithContext(bytes, { count: 0 })
}
