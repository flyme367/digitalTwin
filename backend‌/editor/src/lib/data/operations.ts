import type {
  DataColumnSchema,
  DataConditionDef,
  DataConditionGroup,
  DataConditionRule,
  DataSourceDef,
  DataTableDef,
  ProjectParamItem,
} from "@/lib/api"
import type { EditableLayer } from "@/lib/editorTypes"
import { tryParseJson } from "@/lib/data/authCrypto"
import { parsePayloadToTables, type ResolvedTable, type Row } from "@/lib/data/tableParser"
import {
  filterConditionRows,
  hasMatchingCondition,
  type BoardDataCondition,
  type ConditionOperator,
  type ConditionSelector,
  type DataConditionRule as KitConditionRule,
  type KitConditionContext,
} from "@/vendor/data-wind/data/dataConditions"

/* -------------------------------------------------------------------------- */
/* Replace Data Source (替换数据源)                                           */
/* -------------------------------------------------------------------------- */

export const REPLACE_NO_OP_FIELD = "__none__"
export const REPLACE_NO_OP_LABEL = "不替换"

export type ReplaceFieldMapping = {
  oldField: string
  newField: string
}

export type ReplaceTableMappingPlan = {
  oldSourceId: string
  oldTableId: string
  oldTableName: string
  newSourceId: string
  newTableId: string
  newTableName: string
  fieldMappings: ReplaceFieldMapping[]
}

export type ReplaceCompatibilityReport = {
  compatible: boolean
  issues: string[]
  oldTableCount: number
  newTableCount: number
  unmatchedFields: string[]
}

function extractTableColumns(table: {
  columns?: readonly string[]
  columnSchemas?: readonly DataColumnSchema[]
  rows?: readonly Row[]
}): string[] {
  if (table.columnSchemas && table.columnSchemas.length > 0) {
    return table.columnSchemas.map((s) => s.alias?.trim() || s.name || s.originalName).filter(Boolean)
  }
  if (table.columns && table.columns.length > 0) {
    return table.columns.filter(Boolean)
  }
  const first = table.rows?.[0]
  return first ? Object.keys(first).filter((k) => !k.startsWith("__")) : []
}

export function suggestReplaceFieldMappings(
  oldTable: {
    columns?: readonly string[]
    columnSchemas?: readonly DataColumnSchema[]
    rows?: readonly Row[]
  },
  newTable: {
    columns?: readonly string[]
    columnSchemas?: readonly DataColumnSchema[]
    rows?: readonly Row[]
  },
): ReplaceFieldMapping[] {
  const oldCols = extractTableColumns(oldTable)
  const newCols = extractTableColumns(newTable)
  const newColSet = new Set(newCols)
  const newOriginalMap = new Map<string, string>()
  for (const s of newTable.columnSchemas ?? []) {
    const target = s.alias?.trim() || s.name
    if (s.originalName && target) newOriginalMap.set(s.originalName, target)
  }

  return oldCols.map((oldField) => {
    if (newColSet.has(oldField)) {
      return { oldField, newField: oldField }
    }
    const oldSchema = oldTable.columnSchemas?.find(
      (s) => (s.alias?.trim() || s.name) === oldField,
    )
    if (oldSchema?.originalName && newColSet.has(oldSchema.originalName)) {
      return { oldField, newField: oldSchema.originalName }
    }
    if (oldSchema?.originalName && newOriginalMap.has(oldSchema.originalName)) {
      return { oldField, newField: newOriginalMap.get(oldSchema.originalName)! }
    }
    return { oldField, newField: REPLACE_NO_OP_FIELD }
  })
}

export function checkReplaceStructureCompatibility(
  oldTables: readonly DataTableDef[],
  newTables: readonly DataTableDef[],
): ReplaceCompatibilityReport {
  const issues: string[] = []
  const unmatchedFields: string[] = []
  if (oldTables.length === 0) {
    issues.push("原数据源缺少可替换的数据表")
  }
  if (newTables.length === 0) {
    issues.push("目标数据源缺少可用数据表")
  }
  if (oldTables.length > 0 && newTables.length > 0 && newTables.length < oldTables.length) {
    issues.push(`目标数据源表数量(${newTables.length})少于原数据源(${oldTables.length})`)
  }
  const pairCount = Math.min(oldTables.length, newTables.length)
  for (let i = 0; i < pairCount; i += 1) {
    const mappings = suggestReplaceFieldMappings(oldTables[i]!, newTables[i]!)
    for (const m of mappings) {
      if (m.newField === REPLACE_NO_OP_FIELD) {
        unmatchedFields.push(`${oldTables[i]!.name}.${m.oldField}`)
      }
    }
  }
  if (unmatchedFields.length > 0) {
    issues.push(`存在未自动匹配的字段，需在字段映射中手动选择: ${unmatchedFields.join(", ")}`)
  }
  return {
    compatible: issues.length === 0,
    issues,
    oldTableCount: oldTables.length,
    newTableCount: newTables.length,
    unmatchedFields,
  }
}

function mapFieldName(
  field: string,
  fieldMap: ReadonlyMap<string, string>,
): string {
  const mapped = fieldMap.get(field)
  if (!mapped || mapped === REPLACE_NO_OP_FIELD) return field
  return mapped
}

function remapChartDataObject(
  dataObj: Record<string, unknown>,
  planItem: ReplaceTableMappingPlan,
  fieldMap: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...dataObj,
    publicSourceId: planItem.newSourceId,
    publicTableId: planItem.newTableId,
  }

  if (dataObj.chartInput && typeof dataObj.chartInput === "object" && !Array.isArray(dataObj.chartInput)) {
    const ci = dataObj.chartInput as Record<string, unknown>
    const nextCi = { ...ci }
    if (ci.columns && typeof ci.columns === "object" && !Array.isArray(ci.columns)) {
      const nextCols: Record<string, unknown> = {}
      for (const [slotKey, colVal] of Object.entries(ci.columns as Record<string, unknown>)) {
        nextCols[slotKey] = typeof colVal === "string" && colVal
          ? mapFieldName(colVal, fieldMap)
          : colVal
      }
      nextCi.columns = nextCols
    }
    next.chartInput = nextCi
  }

  for (const fieldsKey of ["tBarFields", "chartFields"] as const) {
    const rawFields = dataObj[fieldsKey]
    if (rawFields && typeof rawFields === "object" && !Array.isArray(rawFields)) {
      const fields = rawFields as Record<string, unknown>
      const updated = { ...fields }
      if (typeof fields.category === "string" && fields.category) {
        updated.category = mapFieldName(fields.category, fieldMap)
      }
      if (typeof fields.series === "string" && fields.series) {
        updated.series = mapFieldName(fields.series, fieldMap)
      }
      if (Array.isArray(fields.values)) {
        updated.values = fields.values.map((v) =>
          typeof v === "string" ? mapFieldName(v, fieldMap) : v,
        )
      }
      next[fieldsKey] = updated
    }
  }

  if (dataObj.fieldBindings && typeof dataObj.fieldBindings === "object" && !Array.isArray(dataObj.fieldBindings)) {
    const fb = dataObj.fieldBindings as Record<string, unknown>
    const nextFb: Record<string, unknown> = {}
    for (const [slotKey, arr] of Object.entries(fb)) {
      if (Array.isArray(arr)) {
        nextFb[slotKey] = arr.map((item) => {
          if (item && typeof item === "object" && !Array.isArray(item)) {
            const rec = item as Record<string, unknown>
            return typeof rec.field === "string" && rec.field
              ? { ...rec, field: mapFieldName(rec.field, fieldMap) }
              : rec
          }
          return item
        })
      } else {
        nextFb[slotKey] = arr
      }
    }
    next.fieldBindings = nextFb
  }

  return next
}

export function applyDataSourceReplacement(input: {
  layers: readonly EditableLayer[]
  dataConditions?: readonly DataConditionDef[]
  plan: readonly ReplaceTableMappingPlan[]
  sources?: readonly DataSourceDef[]
  firstTableIdBySourceId?: ReadonlyMap<string, string> | Readonly<Record<string, string>>
}): {
  layers: EditableLayer[]
  dataConditions: DataConditionDef[]
  replacedLayerCount: number
  replacedConditionCount: number
} {
  let replacedLayerCount = 0
  let replacedConditionCount = 0

  const hasFirstTableContext = Boolean(input.sources || input.firstTableIdBySourceId)
  const firstTableMap = new Map<string, string>()
  if (input.sources) {
    for (const ds of input.sources) {
      firstTableMap.set(ds.id, ds.tables?.[0]?.id || "default")
    }
  }
  if (input.firstTableIdBySourceId) {
    if (input.firstTableIdBySourceId instanceof Map) {
      for (const [sid, tid] of input.firstTableIdBySourceId.entries()) {
        if (tid) firstTableMap.set(sid, tid)
      }
    } else {
      for (const [sid, tid] of Object.entries(input.firstTableIdBySourceId)) {
        if (typeof tid === "string" && tid) firstTableMap.set(sid, tid)
      }
    }
  }

  const matchPlan = (sourceId: unknown, tableId: unknown): ReplaceTableMappingPlan | undefined => {
    if (typeof sourceId !== "string" || !sourceId) return undefined
    const rawTid = typeof tableId === "string" ? tableId : ""
    if (rawTid !== "") {
      return input.plan.find((p) => p.oldSourceId === sourceId && p.oldTableId === rawTid)
    }
    if (hasFirstTableContext) {
      const resolvedTid = firstTableMap.get(sourceId) ?? ""
      if (!resolvedTid) return undefined
      return input.plan.find((p) => p.oldSourceId === sourceId && p.oldTableId === resolvedTid)
    }
    return input.plan.find((p) => p.oldSourceId === sourceId)
  }

  const layers = input.layers.map((layer) => {
    let changed = false
    let nextLayer = layer

    if (layer.chart?.data && typeof layer.chart.data === "object") {
      const dataObj = layer.chart.data as Record<string, unknown>
      if (dataObj.sourceMode === "public") {
        const matched = matchPlan(dataObj.publicSourceId, dataObj.publicTableId)
        if (matched) {
          const fieldMap = new Map(matched.fieldMappings.map((m) => [m.oldField, m.newField]))
          nextLayer = {
            ...nextLayer,
            chart: {
              ...layer.chart,
              data: remapChartDataObject(dataObj, matched, fieldMap) as typeof layer.chart.data,
            },
          }
          changed = true
        }
      }
    }

    const kitObj = (layer as Record<string, unknown>).kit
    if (kitObj && typeof kitObj === "object" && !Array.isArray(kitObj)) {
      const kitRec = kitObj as Record<string, unknown>
      if (kitRec.sourceMode === "public") {
        const matched = matchPlan(kitRec.publicSourceId, kitRec.publicTableId)
        if (matched) {
          const fieldMap = new Map(matched.fieldMappings.map((m) => [m.oldField, m.newField]))
          nextLayer = {
            ...nextLayer,
            kit: remapChartDataObject(kitRec, matched, fieldMap) as unknown as EditableLayer["kit"],
          }
          changed = true
        }
      }
    }

    if (changed) replacedLayerCount += 1
    return nextLayer
  })

  const dataConditions = (input.dataConditions ?? []).map((cond) => {
    let condChanged = false
    const nextGroups = cond.groups?.map((grp) => ({
      ...grp,
      rules: grp.rules.map((rule) => {
        const ruleSource = rule.sourceId ?? ""
        const [sid, tid] = ruleSource.includes(":") ? ruleSource.split(":", 2) : [ruleSource, ""]
        const matched = matchPlan(sid, tid)
        if (!matched) return rule
        const fieldMap = new Map(matched.fieldMappings.map((m) => [m.oldField, m.newField]))
        condChanged = true
        const nextSourceId = ruleSource.includes(":")
          ? `${matched.newSourceId}:${matched.newTableId}`
          : matched.newSourceId
        return {
          ...rule,
          sourceId: nextSourceId,
          field: mapFieldName(rule.field, fieldMap),
        }
      }),
    }))
    if (condChanged) replacedConditionCount += 1
    return nextGroups ? { ...cond, groups: nextGroups } : cond
  })

  return {
    layers,
    dataConditions,
    replacedLayerCount,
    replacedConditionCount,
  }
}

/* -------------------------------------------------------------------------- */
/* Unified DataConditionDef Normalization & Evaluation (OR-of-AND)            */
/* -------------------------------------------------------------------------- */

export const CONDITION_SELECTORS: readonly { value: ConditionSelector; label: string }[] = [
  { value: "first", label: "第一条数据" },
  { value: "last", label: "最后一条数据" },
  { value: "any", label: "任一条数据" },
  { value: "all", label: "每一条数据" },
  { value: "index", label: "自定义第几条数据" },
  { value: "each", label: "逐行匹配" },
]

export const CONDITION_OPERATORS: readonly { value: string; symbol: ConditionOperator; label: string }[] = [
  { value: "eq", symbol: "=", label: "等于" },
  { value: "gt", symbol: ">", label: "大于" },
  { value: "lt", symbol: "<", label: "小于" },
  { value: "neq", symbol: "!=", label: "不等于" },
  { value: "gte", symbol: ">=", label: "大于等于" },
  { value: "lte", symbol: "<=", label: "小于等于" },
  { value: "contains", symbol: "⊃", label: "包含" },
  { value: "notContains", symbol: "!⊃", label: "不包含" },
  { value: "empty", symbol: "∅", label: "为空" },
  { value: "notEmpty", symbol: "!∅", label: "不为空" },
]

export const CONDITION_SPECIAL_FIELDS: readonly { value: string; label: string }[] = [
  { value: "$row", label: "<行号>" },
  { value: "$reverse-row", label: "<倒数行号>" },
  { value: "$count", label: "<数据条数>" },
]

export type ExtendedDataConditionRule = DataConditionRule & {
  sourceId?: string
  selector?: ConditionSelector | "every" | (string & {})
  index?: number
}

export type ExtendedDataConditionGroup = Omit<DataConditionGroup, "rules"> & {
  rules: ExtendedDataConditionRule[]
}

export type ExtendedDataConditionDef = Omit<DataConditionDef, "groups"> & {
  folder?: string
  groups?: ExtendedDataConditionGroup[]
}

export function normalizeConditionFieldToken(field: string | undefined): string {
  const raw = String(field ?? "").trim()
  switch (raw) {
    case "<行号>":
      return "$row"
    case "<倒数行号>":
      return "$reverse-row"
    case "<数据条数>":
      return "$count"
    default:
      return raw
  }
}

export function mapConditionSelector(sel: string | undefined): ConditionSelector {
  switch (String(sel ?? "").trim().toLowerCase()) {
    case "first":
      return "first"
    case "last":
      return "last"
    case "any":
      return "any"
    case "all":
    case "every":
      return "all"
    case "index":
      return "index"
    case "each":
    default:
      return "each"
  }
}

export function mapConditionOperator(op: string | undefined): ConditionOperator {
  switch (op) {
    case "!=":
    case "neq":
    case "ne":
      return "!="
    case ">":
    case "gt":
      return ">"
    case ">=":
    case "gte":
      return ">="
    case "<":
    case "lt":
      return "<"
    case "<=":
    case "lte":
      return "<="
    case "⊃":
    case "contains":
      return "⊃"
    case "!⊃":
    case "notContains":
    case "not_contains":
      return "!⊃"
    case "∅":
    case "empty":
      return "∅"
    case "!∅":
    case "notEmpty":
    case "not_empty":
      return "!∅"
    case "=":
    case "eq":
    default:
      return "="
  }
}

export function normalizeConditionToBoard(cond: ExtendedDataConditionDef): BoardDataCondition {
  const rawGroups = Array.isArray(cond.groups) && cond.groups.length > 0
    ? cond.groups
    : cond.field
      ? [{ id: `${cond.id}-g0`, rules: [{ id: `${cond.id}-r0`, field: cond.field, operator: cond.operator, value: cond.value }] }]
      : []

  const groups: KitConditionRule[][] = rawGroups.map((group) =>
    (Array.isArray(group) ? group : (group.rules ?? [])).map((rule) => {
      const selector = mapConditionSelector(rule.selector)
      const rawIdx =
        rule.index === undefined || rule.index === null ? 1 : Number(rule.index)
      const index =
        selector === "index"
          ? (Number.isFinite(rawIdx) ? rawIdx : Number.NaN)
          : (Number.isFinite(rawIdx) ? Math.trunc(rawIdx) : 1)
      return {
        sourceId: typeof rule.sourceId === "string" && rule.sourceId ? rule.sourceId : "$current",
        field: normalizeConditionFieldToken(rule.field),
        operator: mapConditionOperator(rule.operator),
        value: String(rule.value ?? ""),
        selector,
        index,
      }
    }),
  )

  return {
    id: cond.id,
    name: cond.name,
    groups,
  }
}

export function filterDataConditions<T extends Pick<ExtendedDataConditionDef, "name" | "folder">>(
  conditions: readonly T[],
  query: { keyword?: string; folder?: string } = {},
): T[] {
  const kw = query.keyword?.trim().toLowerCase() ?? ""
  const targetFolder = query.folder?.trim()
  return conditions.filter((item) => {
    if (targetFolder !== undefined && targetFolder !== "" && (item.folder?.trim() || "默认分组") !== targetFolder) {
      return false
    }
    if (!kw) return true
    return (
      item.name.toLowerCase().includes(kw) ||
      (item.folder ?? "").toLowerCase().includes(kw)
    )
  })
}

export function groupDataConditionsByFolder<T extends Pick<ExtendedDataConditionDef, "name" | "folder">>(
  conditions: readonly T[],
): { folder: string; items: T[] }[] {
  const map = new Map<string, T[]>()
  for (const cond of conditions) {
    const folder = cond.folder?.trim() || "默认分组"
    const list = map.get(folder) ?? []
    list.push(cond)
    map.set(folder, list)
  }
  return Array.from(map.entries()).map(([folder, items]) => ({ folder, items }))
}

export function validateDataConditionDef(
  cond: Pick<ExtendedDataConditionDef, "name" | "field" | "groups">,
): { ok: true } | { ok: false; error: string } {
  if (!cond.name || !cond.name.trim()) {
    return { ok: false, error: "请输入条件名称" }
  }
  const hasExplicitGroups = Array.isArray(cond.groups) && cond.groups.length > 0
  const allGroupsValid =
    hasExplicitGroups &&
    cond.groups!.every(
      (g) =>
        Array.isArray(g.rules) &&
        g.rules.length > 0 &&
        g.rules.every((r) => Boolean(r.field?.trim())),
    )
  if (hasExplicitGroups ? !allGroupsValid : !cond.field?.trim()) {
    return { ok: false, error: "请先添加条件" }
  }
  return { ok: true }
}

export function buildConditionContext(input: {
  dataSources?: readonly DataSourceDef[]
  resolvedTablesBySourceId?: ReadonlyMap<string, ResolvedTable[]>
  dataConditions?: readonly ExtendedDataConditionDef[]
  projectParams?: readonly ProjectParamItem[]
  currentSourceId?: string
}): KitConditionContext {
  const sources: Record<string, Record<string, unknown>> = {}

  const paramsObj: Record<string, unknown> = {}
  for (const param of input.projectParams ?? []) {
    if (param.key) paramsObj[param.key] = param.value ?? ""
  }
  sources["builtin:project-params"] = paramsObj

  for (const ds of input.dataSources ?? []) {
    const resolvedTables = input.resolvedTablesBySourceId?.get(ds.id)
    const tables = resolvedTables && resolvedTables.length > 0
      ? resolvedTables
      : parsePayloadToTables(tryParseJson(ds.sampleJson || "[]"), ds)
    const primary = tables[0]
    if (primary) {
      sources[ds.id] = { columns: primary.columns, rows: primary.rows }
    }
    for (const table of tables) {
      sources[`${ds.id}:${table.id}`] = { columns: table.columns, rows: table.rows }
    }
  }

  const conditions = (input.dataConditions ?? []).map((cond) =>
    sanitizeOutOfBoundsIndexForVendor(normalizeConditionToBoard(cond)),
  )
  return {
    conditions,
    sources,
    currentSourceId: input.currentSourceId,
  }
}

export function sanitizeOutOfBoundsIndexForVendor(cond: BoardDataCondition): BoardDataCondition {
  return {
    ...cond,
    groups: Array.isArray(cond.groups)
      ? cond.groups.map((group) =>
          Array.isArray(group)
            ? group.map((rule) =>
                rule?.selector === "index" && (!Number.isInteger(rule.index) || rule.index < 1)
                  ? { ...rule, field: "" }
                  : rule,
              )
            : [],
        )
      : [],
  }
}

export function sanitizeConditionContextForVendor(
  context: KitConditionContext,
): KitConditionContext {
  return {
    ...context,
    conditions: Array.isArray(context.conditions)
      ? context.conditions.map(sanitizeOutOfBoundsIndexForVendor)
      : [],
  }
}

export function evaluateDataCondition(
  condition: ExtendedDataConditionDef | BoardDataCondition,
  rows: Row[],
  context: KitConditionContext,
): { matched: boolean; matchedRowIndices: number[]; filteredRows: Row[] } {
  const boardCond: BoardDataCondition =
    "groups" in condition && Array.isArray(condition.groups) && Array.isArray(condition.groups[0])
      ? (condition as BoardDataCondition)
      : normalizeConditionToBoard(condition as ExtendedDataConditionDef)
  const evalCond = sanitizeOutOfBoundsIndexForVendor(boardCond)

  const filteredRows = filterConditionRows(rows, evalCond, context)
  const matchedSet = new Set(filteredRows)
  const matchedRowIndices = rows.flatMap((row, idx) => (matchedSet.has(row) ? [idx] : []))
  const matched = hasMatchingCondition(rows, evalCond, context)
  return { matched, matchedRowIndices, filteredRows }
}

export type StateAutoSwitchConfig = {
  stateId: string
  locked?: boolean
  followBoardStateId?: string
  autoSwitchMode?: "board" | "condition" | "dataField"
  conditionId?: string
  conditionIds?: string[]
  dataSourceId?: string
  dataField?: string
  conditionOperator?: string
  expectedValue?: string
}

export function evaluateStateConditions(
  stateConfigs: readonly StateAutoSwitchConfig[],
  rows: Row[],
  context: KitConditionContext,
): string | null {
  for (const cfg of stateConfigs) {
    if (cfg.stateId === "default") continue
    const condIds =
      Array.isArray(cfg.conditionIds) && cfg.conditionIds.length > 0
        ? cfg.conditionIds.filter(Boolean)
        : cfg.conditionId
          ? [cfg.conditionId]
          : []
    if (cfg.autoSwitchMode === "condition" && condIds.length > 0) {
      const allMatched = condIds.every((cid) => {
        const cond = context.conditions.find((c) => c.id === cid)
        return Boolean(cond && hasMatchingCondition(rows, sanitizeOutOfBoundsIndexForVendor(cond), context))
      })
      if (allMatched) {
        return cfg.stateId
      }
    } else if (cfg.autoSwitchMode === "dataField" && cfg.dataField) {
      const targetRows =
        cfg.dataSourceId && Array.isArray(context.sources[cfg.dataSourceId]?.rows)
          ? (context.sources[cfg.dataSourceId]!.rows as Row[])
          : rows
      if (cfg.conditionOperator) {
        const inlineCond: BoardDataCondition = {
          id: `inline-state-${cfg.stateId}`,
          name: cfg.stateId,
          groups: [
            [
              {
                sourceId: cfg.dataSourceId || "$current",
                field: normalizeConditionFieldToken(cfg.dataField),
                operator: mapConditionOperator(cfg.conditionOperator),
                value: String(cfg.expectedValue ?? ""),
                selector: "any",
                index: 1,
              },
            ],
          ],
        }
        if (hasMatchingCondition(targetRows, inlineCond, context)) {
          return cfg.stateId
        }
        continue
      }
      const firstRow = targetRows[0]
      if (firstRow && Object.hasOwn(firstRow, cfg.dataField)) {
        const val = String(firstRow[cfg.dataField] ?? "")
        if (cfg.expectedValue !== undefined && cfg.expectedValue !== "") {
          if (val === cfg.expectedValue) return cfg.stateId
        } else if (val && val !== "false" && val !== "0") {
          return cfg.stateId
        }
      }
    }
  }
  return null
}
