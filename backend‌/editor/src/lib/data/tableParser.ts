import type {
  DataColumnSchema,
  DataSourceDef,
  DataTableDef,
  DataTableFieldMapping,
  ParsedTable,
} from "@/lib/api"
import type { ColumnDataType } from "@/lib/data/connectors"
import { chartDate } from "@/vendor/data-wind/data/chartDataTransforms"

export type Row = Record<string, unknown>

const UNMENTIONED_SIBLING_TABLES = new WeakSet<ResolvedTable>()

export function isUnmentionedSiblingTable(table: ResolvedTable): boolean {
  return UNMENTIONED_SIBLING_TABLES.has(table)
}

export function markUnmentionedSiblingTable(table: ResolvedTable): void {
  UNMENTIONED_SIBLING_TABLES.add(table)
}

function isPlainRecord(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function asRecord(value: unknown): Row {
  return isPlainRecord(value) ? value : {}
}

export function inferColumnType(values: unknown[]): ColumnDataType {
  const nonEmpty = values.filter((v) => v !== null && v !== undefined && v !== "")
  if (nonEmpty.length === 0) return "string"
  if (nonEmpty.every((v) => Array.isArray(v))) return "array"
  if (nonEmpty.every((v) => typeof v === "boolean")) return "boolean"
  if (
    nonEmpty.every(
      (v) =>
        typeof v === "number"
        || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))),
    )
  ) {
    return "number"
  }
  if (nonEmpty.every((v) => typeof v === "string" && chartDate(v) !== undefined)) {
    return "date"
  }
  return "string"
}

export function inferColumnsMeta(
  rows: readonly Row[],
  existingMeta?: Record<string, ColumnDataType>,
): { columns: string[]; columnTypes: Record<string, ColumnDataType> } {
  const seen = new Set<string>()
  const columns: string[] = []
  for (const col of Object.keys(existingMeta ?? {})) {
    if (!seen.has(col)) {
      seen.add(col)
      columns.push(col)
    }
  }
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (key.startsWith("__")) continue
      if (!seen.has(key)) {
        seen.add(key)
        columns.push(key)
      }
    }
  }
  const columnTypes: Record<string, ColumnDataType> = {}
  for (const col of columns) {
    if (existingMeta && existingMeta[col]) {
      columnTypes[col] = existingMeta[col]!
    } else {
      columnTypes[col] = inferColumnType(rows.map((r) => r[col]))
    }
  }
  return { columns, columnTypes }
}

export function coerceCellByType(raw: unknown, type: ColumnDataType): unknown {
  if (raw === null || raw === undefined) {
    switch (type) {
      case "number":
        return null
      case "boolean":
        return false
      case "array":
        return []
      case "date":
      case "string":
      default:
        return ""
    }
  }
  switch (type) {
    case "number": {
      if (typeof raw === "number") return Number.isFinite(raw) ? raw : null
      const text = String(raw).trim()
      if (!text) return null
      const num = Number(text)
      return Number.isFinite(num) ? num : null
    }
    case "boolean": {
      if (typeof raw === "boolean") return raw
      const text = String(raw).trim().toLowerCase()
      return text === "true" || text === "1" || text === "是"
    }
    case "array": {
      if (Array.isArray(raw)) return raw
      const text = String(raw).trim()
      if (!text) return []
      try {
        const parsed = JSON.parse(text)
        if (Array.isArray(parsed)) return parsed
      } catch {
        // Fallback comma-separated
      }
      return text.split(/[,，]/).map((s) => {
        const t = s.trim()
        const n = Number(t)
        return t !== "" && Number.isFinite(n) ? n : t
      })
    }
    case "date":
    case "string":
    default:
      return typeof raw === "string" ? raw : String(raw)
  }
}

export function normalizeColumnTypeLabel(rawType: string | undefined): ColumnDataType {
  switch (String(rawType ?? "").trim().toLowerCase()) {
    case "number":
    case "数字":
      return "number"
    case "date":
    case "datetime":
    case "日期":
    case "日期/时间":
      return "date"
    case "array":
    case "数组":
      return "array"
    case "boolean":
    case "bool":
    case "布尔":
      return "boolean"
    default:
      return "string"
  }
}

export function applyColumnSchemasToTable(
  table: ResolvedTable,
  schemas?: readonly DataColumnSchema[],
): ResolvedTable {
  const activeSchemas: DataColumnSchema[] = schemas && schemas.length > 0
    ? schemas.map((s) => ({
        name: s.alias?.trim() || s.name || s.originalName,
        originalName: s.originalName || s.name,
        type: normalizeColumnTypeLabel(s.type),
        ...(s.alias ? { alias: s.alias } : {}),
      }))
    : table.columns.map((col) => ({
        name: col,
        originalName: col,
        type: table.columnTypes[col] ?? "string",
      }))

  if (!schemas || schemas.length === 0) {
    return {
      ...table,
      columnSchemas: activeSchemas,
    }
  }

  const byOriginal = new Map<string, DataColumnSchema>()
  for (const s of activeSchemas) {
    byOriginal.set(s.originalName, s)
    if (s.name !== s.originalName) byOriginal.set(s.name, s)
  }

  const nextRows: Row[] = table.rows.map((row) => {
    const out: Row = {}
    for (const col of table.columns) {
      const schema = byOriginal.get(col)
      if (schema) {
        const targetKey = schema.alias?.trim() || schema.name
        const rawVal = Object.hasOwn(row, col)
          ? row[col]
          : Object.hasOwn(row, schema.originalName)
            ? row[schema.originalName]
            : row[schema.name]
        out[targetKey] = coerceCellByType(rawVal, schema.type)
      } else {
        out[col] = row[col]
      }
    }
    for (const schema of activeSchemas) {
      const targetKey = schema.alias?.trim() || schema.name
      if (!Object.hasOwn(out, targetKey)) {
        const rawVal = Object.hasOwn(row, schema.originalName)
          ? row[schema.originalName]
          : row[schema.name]
        if (rawVal !== undefined) {
          out[targetKey] = coerceCellByType(rawVal, schema.type)
        }
      }
    }
    return out
  })

  const nextColumns: string[] = []
  const nextColumnTypes: Record<string, ColumnDataType> = {}
  const reconciledSchemas: DataColumnSchema[] = []
  const seen = new Set<string>()
  for (const col of table.columns) {
    const schema = byOriginal.get(col)
    const targetKey = schema ? schema.alias?.trim() || schema.name : col
    const targetType = schema ? schema.type : (table.columnTypes[col] ?? "string")
    if (!seen.has(targetKey)) {
      seen.add(targetKey)
      nextColumns.push(targetKey)
      nextColumnTypes[targetKey] = targetType
      reconciledSchemas.push(
        schema
          ? {
              name: targetKey,
              originalName: schema.originalName,
              type: schema.type,
              ...(schema.alias ? { alias: schema.alias } : {}),
            }
          : {
              name: col,
              originalName: col,
              type: targetType,
            },
      )
    }
  }
  if (table.columns.length === 0) {
    for (const schema of activeSchemas) {
      const targetKey = schema.alias?.trim() || schema.name
      if (!seen.has(targetKey)) {
        seen.add(targetKey)
        nextColumns.push(targetKey)
        nextColumnTypes[targetKey] = schema.type
        reconciledSchemas.push(schema)
      }
    }
  }

  return {
    ...table,
    columns: nextColumns,
    columnTypes: nextColumnTypes,
    columnSchemas: reconciledSchemas,
    rows: nextRows,
  }
}

/* -------------------------------------------------------------------------- */
/* JsonPath Evaluator & Interactive JSON Tree                                 */
/* -------------------------------------------------------------------------- */

export interface JsonTreeNode {
  path: string
  key: string
  kind: "object" | "array" | "primitive"
  preview: string
  children?: JsonTreeNode[]
}

export function extractJsonTreeNodes(value: unknown, path = "$", key = "$", depth = 0): JsonTreeNode {
  if (depth >= 6) {
    return {
      path,
      key,
      kind: Array.isArray(value) ? "array" : isPlainRecord(value) ? "object" : "primitive",
      preview: Array.isArray(value) ? `[${value.length}]` : isPlainRecord(value) ? "{...}" : String(value ?? "null"),
    }
  }
  if (Array.isArray(value)) {
    const children: JsonTreeNode[] = []
    if (value.length > 0) {
      const sample = value[0]
      if (isPlainRecord(sample) || Array.isArray(sample)) {
        children.push(extractJsonTreeNodes(sample, `${path}[*]`, "[*]", depth + 1))
      }
      for (let i = 0; i < Math.min(3, value.length); i += 1) {
        children.push(extractJsonTreeNodes(value[i], `${path}[${i}]`, `[${i}]`, depth + 1))
      }
    }
    return {
      path,
      key,
      kind: "array",
      preview: `Array(${value.length})`,
      children,
    }
  }
  if (isPlainRecord(value)) {
    const entries = Object.entries(value).slice(0, 40)
    const children = entries.map(([k, v]) => {
      const childPath = /^[A-Za-z_$][\w$]*$/.test(k) ? `${path}.${k}` : `${path}['${k.replace(/'/g, "\\'")}']`
      return extractJsonTreeNodes(v, childPath, k, depth + 1)
    })
    return {
      path,
      key,
      kind: "object",
      preview: `{${entries.length} keys}`,
      children,
    }
  }
  return {
    path,
    key,
    kind: "primitive",
    preview: typeof value === "string" ? `"${value.slice(0, 40)}"` : String(value ?? "null"),
  }
}

export function selectNextLayerNodes(node: JsonTreeNode): ExtraJsonFieldDef[] {
  let target = node
  if (node.kind === "array" && node.children?.length) {
    const wildcardChild = node.children.find((c) => c.key === "[*]")
    if (wildcardChild) target = wildcardChild
  }
  const out: ExtraJsonFieldDef[] = []
  for (const child of target.children ?? []) {
    if (child.key.startsWith("[") && child.key !== "[*]") continue
    const inferredType: ColumnDataType =
      child.kind === "array"
        ? "array"
        : /^(\d+(\.\d+)?|-?\d+(\.\d+)?)$/.test(child.preview)
          ? "number"
          : "string"
    out.push({
      name: child.key,
      type: inferredType,
      jsonPath: child.path,
    })
  }
  return out
}

type JsonPathToken =
  | { type: "prop"; key: string }
  | { type: "recursive"; key: string }
  | { type: "wildcard" }
  | { type: "index"; index: number }
  | { type: "slice"; start?: number; end?: number }
  | { type: "indices"; indices: number[] }
  | { type: "filter"; field: string; op: string; expected: string }

function tokenizeJsonPath(expr: string): JsonPathToken[] {
  const tokens: JsonPathToken[] = []
  let i = 0
  const s = expr.trim()
  if (s.startsWith("$")) i = 1
  while (i < s.length) {
    if (s[i] === ".") {
      if (s[i + 1] === ".") {
        i += 2
        if (s[i] === "*") {
          tokens.push({ type: "wildcard" })
          i += 1
        } else {
          const match = /^([^.[\s]+)/.exec(s.slice(i))
          if (match) {
            tokens.push({ type: "recursive", key: match[1]! })
            i += match[1]!.length
          }
        }
        continue
      }
      i += 1
      if (s[i] === "*") {
        tokens.push({ type: "wildcard" })
        i += 1
      } else {
        const match = /^([^.[\s]+)/.exec(s.slice(i))
        if (match) {
          tokens.push({ type: "prop", key: match[1]! })
          i += match[1]!.length
        }
      }
      continue
    }
    if (s[i] === "[") {
      const end = findMatchingBracket(s, i)
      const inner = s.slice(i + 1, end).trim()
      i = end + 1
      if (inner === "*") {
        tokens.push({ type: "wildcard" })
      } else if (/^\?\(@\.([\w$.-]+)\s*(==|!=|>=|<=|>|<)\s*(.+)\)$/.test(inner)) {
        const m = /^\?\(@\.([\w$.-]+)\s*(==|!=|>=|<=|>|<)\s*(.+)\)$/.exec(inner)!
        const rawExpected = m[3]!.trim().replace(/^['"]|['"]$/g, "")
        tokens.push({ type: "filter", field: m[1]!, op: m[2]!, expected: rawExpected })
      } else if (/^['"].*['"]$/.test(inner)) {
        tokens.push({ type: "prop", key: inner.slice(1, -1) })
      } else if (/^-?\d+$/.test(inner)) {
        tokens.push({ type: "index", index: Number(inner) })
      } else if (/^-?\d*:-?\d*$/.test(inner)) {
        const [a, b] = inner.split(":")
        tokens.push({
          type: "slice",
          start: a ? Number(a) : undefined,
          end: b ? Number(b) : undefined,
        })
      } else if (/^\d+(,\s*\d+)+$/.test(inner)) {
        tokens.push({ type: "indices", indices: inner.split(",").map((p) => Number(p.trim())) })
      } else {
        tokens.push({ type: "prop", key: inner })
      }
      continue
    }
    const bare = /^([^.[\s]+)/.exec(s.slice(i))
    if (bare) {
      tokens.push({ type: "prop", key: bare[1]! })
      i += bare[1]!.length
    } else {
      i += 1
    }
  }
  return tokens
}

function findMatchingBracket(s: string, openIndex: number): number {
  let depth = 0
  let quote: string | null = null
  for (let i = openIndex; i < s.length; i += 1) {
    const ch = s[i]!
    if (quote) {
      if (ch === quote && s[i - 1] !== "\\") quote = null
      continue
    }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === "[") depth += 1
    else if (ch === "]") {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return s.length - 1
}

function collectRecursive(value: unknown, key: string, out: unknown[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectRecursive(item, key, out)
  } else if (isPlainRecord(value)) {
    if (Object.hasOwn(value, key)) out.push(value[key])
    for (const v of Object.values(value)) collectRecursive(v, key, out)
  }
}

function matchesFilterExpr(item: unknown, field: string, op: string, expected: string): boolean {
  if (!isPlainRecord(item)) return false
  const actual = field
    .split(".")
    .reduce<unknown>((acc, part) => (isPlainRecord(acc) ? acc[part] : undefined), item)
  if (actual === undefined || actual === null) return false
  const actualNonEmpty =
    typeof actual === "number" || (typeof actual === "string" && actual.trim() !== "")
  const numA = actualNonEmpty ? Number(actual) : Number.NaN
  const numB = Number(expected)
  const numericExpected = expected.trim() !== "" && Number.isFinite(numB)
  const numericBoth = actualNonEmpty && Number.isFinite(numA) && numericExpected
  switch (op) {
    case "==":
      return String(actual) === expected
    case "!=":
      return String(actual) !== expected
    case ">":
      if (numericExpected && !numericBoth) return false
      return numericBoth ? numA > numB : String(actual) > expected
    case ">=":
      if (numericExpected && !numericBoth) return false
      return numericBoth ? numA >= numB : String(actual) >= expected
    case "<":
      if (numericExpected && !numericBoth) return false
      return numericBoth ? numA < numB : String(actual) < expected
    case "<=":
      if (numericExpected && !numericBoth) return false
      return numericBoth ? numA <= numB : String(actual) <= expected
    default:
      return false
  }
}

export function evaluateJsonPath(root: unknown, expr: string): unknown {
  const trimmed = expr.trim()
  if (!trimmed || trimmed === "$") return root
  const tokens = tokenizeJsonPath(trimmed)
  let current: unknown[] = [root]
  let isPlural = false

  for (const token of tokens) {
    const next: unknown[] = []
    if (
      token.type === "wildcard" ||
      token.type === "slice" ||
      token.type === "indices" ||
      token.type === "filter" ||
      token.type === "recursive"
    ) {
      isPlural = true
    }
    for (const item of current) {
      if (token.type === "prop") {
        if (isPlainRecord(item) && Object.hasOwn(item, token.key)) next.push(item[token.key])
      } else if (token.type === "recursive") {
        collectRecursive(item, token.key, next)
      } else if (token.type === "wildcard") {
        if (Array.isArray(item)) next.push(...item)
        else if (isPlainRecord(item)) next.push(...Object.values(item))
      } else if (token.type === "index") {
        if (Array.isArray(item)) {
          const idx = token.index < 0 ? item.length + token.index : token.index
          if (idx >= 0 && idx < item.length) next.push(item[idx])
        }
      } else if (token.type === "slice") {
        if (Array.isArray(item)) next.push(...item.slice(token.start, token.end))
      } else if (token.type === "indices") {
        if (Array.isArray(item)) {
          for (const idx of token.indices) {
            if (idx >= 0 && idx < item.length) next.push(item[idx])
          }
        }
      } else if (token.type === "filter") {
        if (Array.isArray(item)) {
          for (const el of item) {
            if (matchesFilterExpr(el, token.field, token.op, token.expected)) next.push(el)
          }
        }
      }
    }
    current = next
  }

  if (current.length === 0) return isPlural ? [] : undefined
  if (!isPlural && current.length === 1) return current[0]
  return current
}

/* -------------------------------------------------------------------------- */
/* Payload -> Tables Normalization                                            */
/* -------------------------------------------------------------------------- */

export type ExtraJsonFieldDef = {
  name: string
  type: ColumnDataType
  jsonPath: string
}

export type ResolvedTable = {
  id: string
  name: string
  jsonPath?: string
  columns: string[]
  columnTypes: Record<string, ColumnDataType>
  columnSchemas?: DataColumnSchema[]
  rows: Row[]
}

function isParsedTable(value: unknown): value is ParsedTable {
  return isPlainRecord(value) && Array.isArray(value.columns) && Array.isArray(value.rows)
}

function isParsedTableEnvelope(value: unknown): value is { tables: ParsedTable[] } {
  return (
    isPlainRecord(value) &&
    Array.isArray(value.tables) &&
    value.tables.length > 0 &&
    value.tables.every(isParsedTable)
  )
}

function stringifyNestedPlainObjects(rows: Row[]): Row[] {
  return rows.map((row) => {
    const out: Row = {}
    for (const [k, v] of Object.entries(row)) {
      out[k] = isPlainRecord(v) ? "[object Object]" : v
    }
    return out
  })
}

export function applyFieldMappingsToRows(
  rows: Row[],
  mappings?: readonly DataTableFieldMapping[],
): Row[] {
  if (!mappings || mappings.length === 0) return rows
  return rows.map((row) => {
    const mapped: Row = {}
    for (const m of mappings) {
      if (!m.name) continue
      const sourcePath = m.dataField?.trim() || m.name
      const rawVal = Object.hasOwn(row, sourcePath)
        ? row[sourcePath]
        : evaluateJsonPath(row, sourcePath.startsWith("$") ? sourcePath : `$.${sourcePath}`)
      mapped[m.name] = coerceCellByType(rawVal, normalizeColumnTypeLabel(String(m.type ?? "string")))
    }
    return mapped
  })
}

export function normalizePayloadRows(payload: unknown): Row[] {
  if (Array.isArray(payload)) {
    return payload.map((item, idx) =>
      isPlainRecord(item) ? item : { index: idx + 1, value: item },
    )
  }
  if (isPlainRecord(payload)) {
    if (Array.isArray(payload.columns) && Array.isArray(payload.rows)) {
      const cols = payload.columns.map(String)
      return payload.rows.map((r) =>
        Array.isArray(r) ? Object.fromEntries(cols.map((c, i) => [c, r[i]])) : asRecord(r),
      )
    }
    for (const candidateKey of ["data", "rows", "list", "items", "records", "result"]) {
      const candidate = payload[candidateKey]
      if (Array.isArray(candidate)) {
        return normalizePayloadRows(candidate)
      }
      if (isPlainRecord(candidate)) {
        for (const nestedKey of ["list", "rows", "items", "records", "data"]) {
          if (Array.isArray(candidate[nestedKey])) {
            return normalizePayloadRows(candidate[nestedKey])
          }
        }
      }
    }
    return [payload]
  }
  if (payload === null || payload === undefined || payload === "") return []
  return [{ value: payload }]
}

export type ParsePayloadOptions = {
  isolateUnmatchedNamedKeys?: readonly string[]
  allowedPlainKeys?: readonly string[]
  preservePlainRecordRow?: boolean
}

function isUnwrappableTableContainer(value: unknown): boolean {
  return Array.isArray(value) || isPlainRecord(value)
}

export function parsePayloadToTables(
  payload: unknown,
  source: Pick<DataSourceDef, "id" | "name" | "parseMode" | "jsonPath" | "tables" | "config"> & {
    type?: string
    connectorType?: string
    columnSchemas?: DataColumnSchema[]
  },
  options?: ParsePayloadOptions,
): ResolvedTable[] {
  const mode = source.parseMode ?? "auto"
  const extraByTable = asRecord(source.config?.tableExtraFields)
  const connector = String(source.connectorType || source.type || "").toLowerCase()
  const shouldStringifyNested =
    mode === "auto" &&
    (source.config?.stringifyNestedObjects === true || connector === "api")

  const hasDefinedTables = Array.isArray(source.tables) && source.tables.length > 0
  if (!hasDefinedTables && options?.allowedPlainKeys === undefined && isParsedTableEnvelope(payload)) {
    return payload.tables.map((tbl, idx) => {
      const rawName = tbl.tableName || tbl.activeSheet || `table_${idx + 1}`
      let rows = normalizePayloadRows(tbl)
      if (shouldStringifyNested) {
        rows = stringifyNestedPlainObjects(rows)
      }
      const inferred = inferColumnsMeta(rows)
      const cols = tbl.columns.length > 0 ? tbl.columns.map(String) : inferred.columns
      const resolved: ResolvedTable = {
        id: rawName,
        name: rawName,
        columns: cols,
        columnTypes: inferred.columnTypes,
        rows,
      }
      return applyColumnSchemasToTable(resolved, source.columnSchemas)
    })
  }

  const definedTables: DataTableDef[] = hasDefinedTables
    ? source.tables!
    : [{ id: "default", name: source.name || "默认数据表", jsonPath: source.jsonPath }]

  const isEnvelope = options?.allowedPlainKeys === undefined && isParsedTableEnvelope(payload)
  const explicitMatches: Array<ParsedTable | undefined> = isEnvelope
    ? definedTables.map((def) => {
        if (def.eventName) {
          const byEventName = payload.tables.find(
            (t) => Boolean(t.tableName) && t.tableName === def.eventName,
          )
          if (byEventName) return byEventName
        }
        if (def.name) {
          const byName = payload.tables.find(
            (t) =>
              (t.tableName === def.name || t.activeSheet === def.name) &&
              !definedTables.some(
                (other) => Boolean(other.eventName) && Boolean(t.tableName) && t.tableName === other.eventName,
              ),
          )
          if (byName) return byName
        }
        if (def.id) {
          const byId = payload.tables.find(
            (t) =>
              (t.tableName === def.id || t.activeSheet === def.id) &&
              !definedTables.some(
                (other) =>
                  (Boolean(other.eventName) && Boolean(t.tableName) && t.tableName === other.eventName) ||
                  (Boolean(other.name) &&
                    (t.tableName === other.name || t.activeSheet === other.name)),
              ),
          )
          if (byId) return byId
        }
        return undefined
      })
    : []
  const claimedTables = new Set<ParsedTable>(
    explicitMatches.filter((t): t is ParsedTable => Boolean(t)),
  )

  const allowedPlainKeySet =
    options?.allowedPlainKeys !== undefined ? new Set(options.allowedPlainKeys) : undefined
  const plainKeyOwners = new Map<string, Set<DataTableDef>>()
  if (isPlainRecord(payload)) {
    for (const [key, val] of Object.entries(payload)) {
      if (allowedPlainKeySet && !allowedPlainKeySet.has(key)) continue
      if (!isUnwrappableTableContainer(val)) continue
      const eventNameOwners = definedTables.filter(
        (d) => Boolean(d.eventName) && d.eventName === key,
      )
      if (eventNameOwners.length > 0) {
        plainKeyOwners.set(key, new Set(eventNameOwners))
        continue
      }
      if (hasDefinedTables) {
        const nameOwners = definedTables.filter((d) => Boolean(d.name) && d.name === key)
        if (nameOwners.length > 0) {
          plainKeyOwners.set(key, new Set(nameOwners))
          continue
        }
        const idOwners = definedTables.filter((d) => Boolean(d.id) && d.id === key)
        if (idOwners.length > 0) {
          plainKeyOwners.set(key, new Set(idOwners))
        }
      }
    }
  }
  const hasSiblingPlainKeyOwner = (def: DataTableDef): boolean => {
    for (const owners of plainKeyOwners.values()) {
      for (const owner of owners) {
        if (owner !== def) return true
      }
    }
    return false
  }

  return definedTables.map((tableDef, idx) => {
    const jp = (tableDef.jsonPath ?? (mode === "jsonPath" ? source.jsonPath : undefined))?.trim()
    let extracted: unknown = payload
    let matchedTable: ParsedTable | undefined
    let isolatedToSibling = false
    let unwrappedByKey = false
    const hasActiveJsonPath = Boolean(
      (mode === "jsonPath" || tableDef.jsonPath) && jp && jp !== "$",
    )
    if (isEnvelope) {
      const directMatch = explicitMatches[idx]
      const positionalCandidate = payload.tables[idx]
      const claimedBySibling = Boolean(positionalCandidate && claimedTables.has(positionalCandidate))
      matchedTable =
        directMatch ??
        (definedTables.length === 1 && !claimedBySibling ? positionalCandidate : undefined)
      if (matchedTable) {
        extracted = matchedTable
      } else {
        extracted = []
        isolatedToSibling = true
      }
    }
    if ((mode === "jsonPath" || tableDef.jsonPath) && jp) {
      extracted = evaluateJsonPath(payload, jp)
      if (Array.isArray(extracted) && extracted.length === 1 && Array.isArray(extracted[0])) {
        extracted = extracted[0]
      }
      if (
        hasDefinedTables &&
        (extracted === undefined || (Array.isArray(extracted) && extracted.length === 0)) &&
        (hasSiblingPlainKeyOwner(tableDef) ||
          definedTables.some((other) => {
            if (other === tableDef) return false
            const otherJp = (other.jsonPath ?? (mode === "jsonPath" ? source.jsonPath : undefined))?.trim()
            if (otherJp) {
              const otherRes = evaluateJsonPath(payload, otherJp)
              if (otherRes !== undefined && (!Array.isArray(otherRes) || otherRes.length > 0)) {
                return true
              }
            }
            return false
          }))
      ) {
        isolatedToSibling = true
      }
    } else if (
      isPlainRecord(extracted) &&
      !matchedTable &&
      tableDef.eventName &&
      Object.hasOwn(extracted, tableDef.eventName) &&
      plainKeyOwners.get(tableDef.eventName)?.has(tableDef)
    ) {
      extracted = extracted[tableDef.eventName]
      unwrappedByKey = true
    } else if (
      isPlainRecord(extracted) &&
      !matchedTable &&
      hasDefinedTables &&
      tableDef.name &&
      Object.hasOwn(extracted, tableDef.name) &&
      plainKeyOwners.get(tableDef.name)?.has(tableDef)
    ) {
      extracted = extracted[tableDef.name]
      unwrappedByKey = true
    } else if (
      isPlainRecord(extracted) &&
      !matchedTable &&
      hasDefinedTables &&
      tableDef.id &&
      Object.hasOwn(extracted, tableDef.id) &&
      plainKeyOwners.get(tableDef.id)?.has(tableDef)
    ) {
      extracted = extracted[tableDef.id]
      unwrappedByKey = true
    } else if (
      isPlainRecord(extracted) &&
      !matchedTable &&
      hasDefinedTables &&
      (hasSiblingPlainKeyOwner(tableDef) ||
        Boolean(options?.isolateUnmatchedNamedKeys && options.isolateUnmatchedNamedKeys.length > 0))
    ) {
      extracted = []
      isolatedToSibling = true
    }

    let rows =
      options?.preservePlainRecordRow &&
      !hasActiveJsonPath &&
      !matchedTable &&
      !unwrappedByKey &&
      isPlainRecord(extracted)
        ? [extracted]
        : normalizePayloadRows(extracted)
    if (tableDef.fieldMappings && tableDef.fieldMappings.length > 0) {
      rows = applyFieldMappingsToRows(rows, tableDef.fieldMappings)
    }

    const extraFields = Array.isArray(extraByTable[tableDef.id])
      ? (extraByTable[tableDef.id] as ExtraJsonFieldDef[])
      : Array.isArray(source.config?.extraFields)
        ? (source.config?.extraFields as ExtraJsonFieldDef[])
        : []

    if (extraFields.length > 0 && !isolatedToSibling) {
      if (rows.length === 0 && !hasActiveJsonPath && !matchedTable && !unwrappedByKey) {
        const hasPayloadContent =
          (isPlainRecord(payload) && Object.keys(payload).length > 0) ||
          (Array.isArray(payload) && payload.length > 0)
        const hasNamedExtraMatch =
          hasPayloadContent &&
          extraFields.some((extra) => {
            if (!extra.name || !extra.name.trim()) return false
            const fieldPath = extra.jsonPath?.trim()
            if (!fieldPath) return true
            const evaluated = evaluateJsonPath(payload, fieldPath)
            return (
              evaluated !== undefined && (!Array.isArray(evaluated) || evaluated.length > 0)
            )
          })
        if (hasNamedExtraMatch) rows = [{}]
      }
      if (rows.length > 0) {
        rows = rows.map((row, rowIndex) => {
          const next: Row = { ...row }
          for (const extra of extraFields) {
            if (!extra.name || !extra.name.trim()) continue
            const fieldPath = extra.jsonPath?.trim()
            let val: unknown = null
            if (fieldPath) {
              const evaluated = evaluateJsonPath(payload, fieldPath)
              const isPluralPath =
                fieldPath.includes("[*]") ||
                fieldPath.includes("..") ||
                fieldPath.includes("[?(") ||
                /\[[^\]]*:[^\]]*\]/.test(fieldPath)
              if (extra.type === "array" && Array.isArray(evaluated) && !isPluralPath) {
                val = evaluated
              } else {
                val = Array.isArray(evaluated)
                  ? (evaluated[rowIndex] ?? evaluated[0] ?? null)
                  : (evaluated ?? null)
              }
            }
            next[extra.name] = coerceCellByType(val, extra.type ?? "string")
          }
          return next
        })
      }
    }

    if (shouldStringifyNested && !jp) {
      rows = stringifyNestedPlainObjects(rows)
    }

    const existingTypes = tableDef.columnTypes
    const isStreamConnector =
      connector === "websocket" || connector === "webhook" || connector === "postmessage"
    const hasExplicitFieldMappings = Boolean(
      tableDef.fieldMappings && tableDef.fieldMappings.length > 0,
    )
    const preferLiveRowColumns =
      rows.length > 0 && !isStreamConnector && !hasExplicitFieldMappings && !matchedTable

    let columns: string[]
    let columnTypes: Record<string, ColumnDataType>
    if (preferLiveRowColumns) {
      const rowMeta = inferColumnsMeta(rows)
      columns = rowMeta.columns
      columnTypes = {}
      for (const col of columns) {
        columnTypes[col] = existingTypes?.[col] ?? rowMeta.columnTypes[col] ?? "string"
      }
    } else {
      const meta = inferColumnsMeta(rows, existingTypes)
      columns = meta.columns
      columnTypes = meta.columnTypes
    }

    const effectiveCols = preferLiveRowColumns
      ? columns
      : tableDef.columns && tableDef.columns.length > 0
        ? tableDef.columns
        : matchedTable && matchedTable.columns.length > 0
          ? matchedTable.columns.map(String)
          : columns

    const resolved: ResolvedTable = {
      id: tableDef.id,
      name: tableDef.name,
      jsonPath: jp,
      columns: effectiveCols,
      columnTypes,
      rows,
    }
    const schemas = tableDef.columnSchemas ?? source.columnSchemas
    const finalTable = applyColumnSchemasToTable(resolved, schemas)
    if (isolatedToSibling) {
      UNMENTIONED_SIBLING_TABLES.add(finalTable)
    }
    return finalTable
  })
}

export function parseCsvTextLocal(
  text: string,
  delimiter = ",",
  hasHeader = true,
): { columns: string[]; rows: Row[] } {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  if (!normalized.trim()) return { columns: [], rows: [] }

  const parsedRows: string[][] = []
  let currentRow: string[] = []
  let cur = ""
  let inQuotes = false

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!
    if (ch === '"') {
      if (inQuotes && normalized[i + 1] === '"') {
        cur += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === delimiter && !inQuotes) {
      currentRow.push(cur.trim())
      cur = ""
    } else if (ch === "\n" && !inQuotes) {
      currentRow.push(cur.trim())
      cur = ""
      if (currentRow.some((cell) => cell !== "")) {
        parsedRows.push(currentRow)
      }
      currentRow = []
    } else {
      cur += ch
    }
  }
  if (cur !== "" || currentRow.length > 0) {
    currentRow.push(cur.trim())
    if (currentRow.some((cell) => cell !== "")) {
      parsedRows.push(currentRow)
    }
  }
  if (parsedRows.length === 0) return { columns: [], rows: [] }

  const columns = hasHeader
    ? parsedRows[0]!.map((c, idx) => c || `col_${idx + 1}`)
    : parsedRows[0]!.map((_, idx) => `col_${idx + 1}`)
  const dataLines = hasHeader ? parsedRows.slice(1) : parsedRows
  const rows: Row[] = dataLines.map((cells) => {
    const row: Row = {}
    columns.forEach((col, idx) => {
      const raw = cells[idx] ?? ""
      const num = Number(raw)
      row[col] = raw !== "" && Number.isFinite(num) ? num : raw
    })
    return row
  })
  return { columns, rows }
}
