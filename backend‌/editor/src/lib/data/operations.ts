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
import {
  resolveStaticSourceTables,
  type ResolvedTable,
  type Row,
} from "@/lib/data/tableParser"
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

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

function mapFieldName(
  field: string,
  fieldMap: ReadonlyMap<string, string>,
): string {
  const mapped = fieldMap.get(field)
  if (!mapped || mapped === REPLACE_NO_OP_FIELD) return field
  return mapped
}

function remapKitFieldRefValue(
  raw: unknown,
  fieldMap: ReadonlyMap<string, string>,
): { value: unknown; changed: boolean } {
  if (typeof raw === "string") {
    const next = mapFieldName(raw, fieldMap)
    return { value: next, changed: next !== raw }
  }
  if (Array.isArray(raw)) {
    let anyChanged = false
    const nextArr = raw.map((item) => {
      const r = remapKitFieldRefValue(item, fieldMap)
      if (r.changed) anyChanged = true
      return r.value
    })
    return { value: anyChanged ? nextArr : raw, changed: anyChanged }
  }
  if (isPlainObj(raw)) {
    let anyChanged = false
    const nextObj: Record<string, unknown> = { ...raw }
    let matchedDirectFieldShape = false
    if (typeof raw.field === "string" && raw.field) {
      matchedDirectFieldShape = true
      const m = mapFieldName(raw.field, fieldMap)
      if (m !== raw.field) {
        nextObj.field = m
        anyChanged = true
      }
    }
    if (typeof raw.id === "string" && raw.id) {
      matchedDirectFieldShape = true
      const m = mapFieldName(raw.id, fieldMap)
      if (m !== raw.id) {
        nextObj.id = m
        anyChanged = true
      }
    }
    if (Array.isArray(raw.uid) && raw.uid.length > 0) {
      matchedDirectFieldShape = true
      const lastIdx = raw.uid.length - 1
      const last = raw.uid[lastIdx]
      if (typeof last === "string" && last) {
        const m = mapFieldName(last, fieldMap)
        if (m !== last) {
          const nextUid = [...raw.uid]
          nextUid[lastIdx] = m
          nextObj.uid = nextUid
          anyChanged = true
        }
      }
    }
    if (raw["related-field"] !== undefined) {
      matchedDirectFieldShape = true
      const rf = remapKitFieldRefValue(raw["related-field"], fieldMap)
      if (rf.changed) {
        nextObj["related-field"] = rf.value
        anyChanged = true
      }
    }
    // Recurse into keyed maps such as `related-fields: { '["text"]': [{ uid: [...] }] }`
    if (!matchedDirectFieldShape) {
      for (const [k, v] of Object.entries(raw)) {
        if (Array.isArray(v) || isPlainObj(v)) {
          const sub = remapKitFieldRefValue(v, fieldMap)
          if (sub.changed) {
            nextObj[k] = sub.value
            anyChanged = true
          }
        }
      }
    }
    return { value: anyChanged ? nextObj : raw, changed: anyChanged }
  }
  return { value: raw, changed: false }
}

function remapDataFilterObject(
  raw: unknown,
  matchPlan: (sourceId: unknown, tableId: unknown) => ReplaceTableMappingPlan | undefined,
  fallbackPlan?: ReplaceTableMappingPlan,
  fallbackFieldMap?: ReadonlyMap<string, string>,
): { value: unknown; changed: boolean } {
  if (!isPlainObj(raw)) return { value: raw, changed: false }
  const explicitMatch = matchPlan(raw.sourceId, raw.tableId)
  const plan = explicitMatch ?? fallbackPlan
  const fieldMap = explicitMatch
    ? new Map(explicitMatch.fieldMappings.map((m) => [m.oldField, m.newField]))
    : fallbackFieldMap
  let changed = false
  const next: Record<string, unknown> = { ...raw }
  if (explicitMatch) {
    next.sourceId = explicitMatch.newSourceId
    next.tableId = explicitMatch.newTableId
    changed = true
  }
  if (fieldMap) {
    if (typeof raw.field === "string" && raw.field) {
      const m = mapFieldName(raw.field, fieldMap)
      if (m !== raw.field) {
        next.field = m
        changed = true
      }
    }
    if (Array.isArray(raw.conditions)) {
      const nextConds = raw.conditions.map((item) => {
        if (!isPlainObj(item)) return item
        const itemMatch = matchPlan(item.sourceId, item.tableId)
        const itemMap = itemMatch
          ? new Map(itemMatch.fieldMappings.map((m) => [m.oldField, m.newField]))
          : fieldMap
        let itemChanged = false
        const nextItem: Record<string, unknown> = { ...item }
        if (itemMatch) {
          nextItem.sourceId = itemMatch.newSourceId
          nextItem.tableId = itemMatch.newTableId
          itemChanged = true
        }
        if (typeof item.field === "string" && item.field) {
          const m = mapFieldName(item.field, itemMap)
          if (m !== item.field) {
            nextItem.field = m
            itemChanged = true
          }
        }
        if (itemChanged) changed = true
        return itemChanged ? nextItem : item
      })
      if (changed) next.conditions = nextConds
    }
  } else if (plan && Array.isArray(raw.conditions)) {
    // Already handled above when fieldMap exists
  }
  return { value: changed ? next : raw, changed }
}

function remapConditionStyleList(
  raw: unknown,
  matchPlan: (sourceId: unknown, tableId: unknown) => ReplaceTableMappingPlan | undefined,
  fallbackFieldMap?: ReadonlyMap<string, string>,
): { value: unknown; changed: boolean } {
  if (!Array.isArray(raw)) return { value: raw, changed: false }
  let anyChanged = false
  const nextArr = raw.map((item) => {
    if (!isPlainObj(item)) return item
    let changed = false
    const next: Record<string, unknown> = { ...item }
    const directMatch = matchPlan(item.sourceId, item.tableId)
    const fmap = directMatch
      ? new Map(directMatch.fieldMappings.map((m) => [m.oldField, m.newField]))
      : fallbackFieldMap
    if (directMatch) {
      next.sourceId = directMatch.newSourceId
      next.tableId = directMatch.newTableId
      changed = true
    }
    if (fmap && typeof item.field === "string" && item.field) {
      const m = mapFieldName(item.field, fmap)
      if (m !== item.field) {
        next.field = m
        changed = true
      }
    }
    if (Array.isArray(item.rules)) {
      const nextRules = item.rules.map((rule) => {
        if (!isPlainObj(rule)) return rule
        const rSrc = typeof rule.sourceId === "string" ? rule.sourceId : ""
        const [sid, tid] = rSrc.includes(":") ? rSrc.split(":", 2) : [rSrc, rule.tableId]
        const rm = matchPlan(sid, tid)
        const rmap = rm ? new Map(rm.fieldMappings.map((m) => [m.oldField, m.newField])) : fmap
        let rChanged = false
        const nextRule: Record<string, unknown> = { ...rule }
        if (rm) {
          nextRule.sourceId = rSrc.includes(":") ? `${rm.newSourceId}:${rm.newTableId}` : rm.newSourceId
          if ("tableId" in rule) nextRule.tableId = rm.newTableId
          rChanged = true
        }
        if (rmap && typeof rule.field === "string" && rule.field) {
          const m = mapFieldName(rule.field, rmap)
          if (m !== rule.field) {
            nextRule.field = m
            rChanged = true
          }
        }
        if (rChanged) changed = true
        return rChanged ? nextRule : rule
      })
      if (changed) next.rules = nextRules
    }
    if (changed) anyChanged = true
    return changed ? next : item
  })
  return { value: anyChanged ? nextArr : raw, changed: anyChanged }
}

function remapChartDataObject(
  dataObj: Record<string, unknown>,
  planItem: ReplaceTableMappingPlan,
  fieldMap: ReadonlyMap<string, string>,
  matchPlan?: (sourceId: unknown, tableId: unknown) => ReplaceTableMappingPlan | undefined,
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

  if (Array.isArray(dataObj.conditionFields)) {
    next.conditionFields = dataObj.conditionFields.map((cf) => {
      if (!isPlainObj(cf)) return cf
      const updated = { ...cf }
      if (typeof cf.name === "string" && cf.name) updated.name = mapFieldName(cf.name, fieldMap)
      if (typeof cf.field === "string" && cf.field) updated.field = mapFieldName(cf.field, fieldMap)
      return updated
    })
  }

  if (dataObj.dataFilter !== undefined && matchPlan) {
    const df = remapDataFilterObject(dataObj.dataFilter, matchPlan, planItem, fieldMap)
    if (df.changed) next.dataFilter = df.value
  }

  if (dataObj.propertyConditionStyles !== undefined && matchPlan) {
    const pcs = remapConditionStyleList(dataObj.propertyConditionStyles, matchPlan, fieldMap)
    if (pcs.changed) next.propertyConditionStyles = pcs.value
  }

  return next
}

function remapKitOptionsObject(
  opts: Record<string, unknown>,
  matchPlan: (sourceId: unknown, tableId: unknown) => ReplaceTableMappingPlan | undefined,
): { value: Record<string, unknown>; changed: boolean } {
  let changed = false
  const next: Record<string, unknown> = { ...opts }
  let activeFieldMap: ReadonlyMap<string, string> | undefined

  if (opts.__dt_source_mode === "public") {
    const matched = matchPlan(opts.__dt_public_source_id, opts.__dt_public_table_id)
    if (matched) {
      next.__dt_public_source_id = matched.newSourceId
      next.__dt_public_table_id = matched.newTableId
      activeFieldMap = new Map(matched.fieldMappings.map((m) => [m.oldField, m.newField]))
      changed = true
    }
  }
  if (activeFieldMap) {
    for (const [k, v] of Object.entries(opts)) {
      if (
        k === "related-fields" ||
        k === "data-condition-fields" ||
        k.startsWith("axis-") ||
        k.startsWith("overlay_")
      ) {
        const remapped = remapKitFieldRefValue(v, activeFieldMap)
        if (remapped.changed) {
          next[k] = remapped.value
          changed = true
        }
      }
    }
  }
  // Remap kit `filter-table` `{ sourceId, tableId, field, conditions }`
  if (opts["filter-table"] !== undefined) {
    const ft = remapDataFilterObject(opts["filter-table"], matchPlan, undefined, activeFieldMap)
    if (ft.changed) {
      next["filter-table"] = ft.value
      changed = true
    }
  }
  return { value: changed ? next : opts, changed }
}

function remapStateConfigEntries(
  raw: unknown,
  matchPlan: (sourceId: unknown, tableId: unknown) => ReplaceTableMappingPlan | undefined,
): { value: unknown; changed: boolean } {
  if (Array.isArray(raw)) {
    let anyChanged = false
    const nextArr = raw.map((entry) => {
      if (!isPlainObj(entry)) return entry
      let changed = false
      const next: Record<string, unknown> = { ...entry }
      if (entry.condition !== undefined && isPlainObj(entry.condition)) {
        const condRes = remapStateConfigEntries([entry.condition], matchPlan)
        if (condRes.changed && Array.isArray(condRes.value)) {
          next.condition = condRes.value[0]
          changed = true
        }
      }
      if (Array.isArray(entry.conditions)) {
        const sub = remapStateConfigEntries(entry.conditions, matchPlan)
        if (sub.changed) {
          next.conditions = sub.value
          changed = true
        }
      }
      if (Array.isArray(entry.groups)) {
        const nextGroups = entry.groups.map((grp) => {
          if (!isPlainObj(grp) || !Array.isArray(grp.rules)) return grp
          let gChanged = false
          const nextRules = grp.rules.map((rule) => {
            if (!isPlainObj(rule)) return rule
            const rSrc = typeof rule.sourceId === "string" ? rule.sourceId : ""
            const [sid, tid] = rSrc.includes(":") ? rSrc.split(":", 2) : [rSrc, rule.tableId]
            const rm = matchPlan(sid, tid)
            if (!rm) return rule
            gChanged = true
            const fmap = new Map(rm.fieldMappings.map((m) => [m.oldField, m.newField]))
            return {
              ...rule,
              sourceId: rSrc.includes(":") ? `${rm.newSourceId}:${rm.newTableId}` : rm.newSourceId,
              ...("tableId" in rule ? { tableId: rm.newTableId } : {}),
              ...(typeof rule.field === "string" && rule.field ? { field: mapFieldName(rule.field, fmap) } : {}),
            }
          })
          if (gChanged) changed = true
          return gChanged ? { ...grp, rules: nextRules } : grp
        })
        if (changed) next.groups = nextGroups
      }
      const directSrc = typeof entry.sourceId === "string" ? entry.sourceId : ""
      if (directSrc) {
        const [sid, tid] = directSrc.includes(":") ? directSrc.split(":", 2) : [directSrc, entry.tableId]
        const dm = matchPlan(sid, tid)
        if (dm) {
          const fmap = new Map(dm.fieldMappings.map((m) => [m.oldField, m.newField]))
          next.sourceId = directSrc.includes(":") ? `${dm.newSourceId}:${dm.newTableId}` : dm.newSourceId
          if ("tableId" in entry) next.tableId = dm.newTableId
          if (typeof entry.field === "string" && entry.field) {
            next.field = mapFieldName(entry.field, fmap)
          }
          changed = true
        }
      }
      if (changed) anyChanged = true
      return changed ? next : entry
    })
    return { value: anyChanged ? nextArr : raw, changed: anyChanged }
  }
  if (isPlainObj(raw)) {
    let anyChanged = false
    const nextObj: Record<string, unknown> = { ...raw }
    for (const [k, v] of Object.entries(raw)) {
      const sub = remapStateConfigEntries(v, matchPlan)
      if (sub.changed) {
        nextObj[k] = sub.value
        anyChanged = true
      }
    }
    return { value: anyChanged ? nextObj : raw, changed: anyChanged }
  }
  return { value: raw, changed: false }
}

function remapBindingEntriesList(
  raw: unknown,
  matchPlan: (sourceId: unknown, tableId: unknown) => ReplaceTableMappingPlan | undefined,
): { value: unknown; changed: boolean } {
  if (!Array.isArray(raw)) return { value: raw, changed: false }
  let anyChanged = false
  const nextArr = raw.map((item) => {
    if (!isPlainObj(item)) return item
    const matched = matchPlan(item.sourceId, item.tableId)
    if (!matched) return item
    anyChanged = true
    const fmap = new Map(matched.fieldMappings.map((m) => [m.oldField, m.newField]))
    const next: Record<string, unknown> = {
      ...item,
      sourceId: matched.newSourceId,
      tableId: matched.newTableId,
    }
    for (const fk of [
      "field",
      "sourceField",
      "valueField",
      "labelField",
      "categoryField",
      "latField",
      "lngField",
      "lonField",
      "altField",
      "xField",
      "yField",
      "zField",
      "nameField",
      "idField",
      "colorField",
      "sizeField",
      "fromLngField",
      "fromLatField",
      "toLngField",
      "toLatField",
      "targetField",
    ] as const) {
      if (typeof item[fk] === "string" && item[fk]) {
        next[fk] = mapFieldName(item[fk] as string, fmap)
      }
    }
    if (Array.isArray(item.fields)) {
      next.fields = item.fields.map((f) => (typeof f === "string" ? mapFieldName(f, fmap) : f))
    }
    if (isPlainObj(item.fieldMap)) {
      const nextFm: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(item.fieldMap)) {
        nextFm[k] = typeof v === "string" && v ? mapFieldName(v, fmap) : v
      }
      next.fieldMap = nextFm
    }
    return next
  })
  return { value: anyChanged ? nextArr : raw, changed: anyChanged }
}

export function applyDataSourceReplacement(input: {
  layers: readonly EditableLayer[]
  dataConditions?: readonly DataConditionDef[]
  plan: readonly ReplaceTableMappingPlan[]
  sources?: readonly DataSourceDef[]
  firstTableIdBySourceId?: ReadonlyMap<string, string> | Readonly<Record<string, string>>
  stateConfigs?: Record<string, unknown>
}): {
  layers: EditableLayer[]
  dataConditions: DataConditionDef[]
  replacedLayerCount: number
  replacedConditionCount: number
  stateConfigs?: Record<string, unknown>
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
    let nextLayer: EditableLayer = layer

    // 1. Native Chart (`layer.chart.data`)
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
              data: remapChartDataObject(dataObj, matched, fieldMap, matchPlan) as typeof layer.chart.data,
            },
          }
          changed = true
        }
      } else {
        // Cross-source dataFilter / propertyConditionStyles even on non-public chart
        const df = remapDataFilterObject(dataObj.dataFilter, matchPlan)
        const pcs = remapConditionStyleList(dataObj.propertyConditionStyles, matchPlan)
        if (df.changed || pcs.changed) {
          nextLayer = {
            ...nextLayer,
            chart: {
              ...layer.chart,
              data: {
                ...dataObj,
                ...(df.changed ? { dataFilter: df.value } : {}),
                ...(pcs.changed ? { propertyConditionStyles: pcs.value } : {}),
              } as typeof layer.chart.data,
            },
          }
          changed = true
        }
      }
    }

    // 2. Kit (`layer.kit`, `kit.options`, `kit.source.options`, `filter-table`)
    const kitObj = (nextLayer as Record<string, unknown>).kit
    if (isPlainObj(kitObj)) {
      let kitChanged = false
      let nextKit: Record<string, unknown> = { ...kitObj }
      if (kitObj.sourceMode === "public") {
        const matched = matchPlan(kitObj.publicSourceId, kitObj.publicTableId)
        if (matched) {
          const fieldMap = new Map(matched.fieldMappings.map((m) => [m.oldField, m.newField]))
          nextKit = remapChartDataObject(nextKit, matched, fieldMap, matchPlan)
          kitChanged = true
        }
      }
      if (isPlainObj(nextKit.options)) {
        const optRes = remapKitOptionsObject(nextKit.options, matchPlan)
        if (optRes.changed) {
          nextKit.options = optRes.value
          kitChanged = true
        }
      }
      if (isPlainObj(nextKit.source) && isPlainObj(nextKit.source.options)) {
        const srcOptRes = remapKitOptionsObject(nextKit.source.options, matchPlan)
        if (srcOptRes.changed) {
          nextKit.source = { ...nextKit.source, options: srcOptRes.value }
          kitChanged = true
        }
      }
      if (kitChanged) {
        nextLayer = {
          ...nextLayer,
          kit: nextKit as unknown as EditableLayer["kit"],
        }
        changed = true
      }
    }

    // 3-6, 8-10. `layer.widgetConfig` surfaces (Text/Media fieldMappings, dataBinding,
    // reportCellBindings, 2D Map whaleMap2d + content.__whaleMap2d + legacy,
    // optionRoleMeta.relatedFields, conditionStyles, stateConfigs/stateOverrides, dataFilter)
    const rawWc = nextLayer.widgetConfig as unknown as Record<string, unknown> | undefined
    if (isPlainObj(rawWc)) {
      let wcChanged = false
      const nextWc: Record<string, unknown> = { ...rawWc }

      // 3. `fieldMappings` (Text, Media `media.srcs`, NumberFlop, etc.)
      if (Array.isArray(rawWc.fieldMappings)) {
        const fmRes = remapBindingEntriesList(rawWc.fieldMappings, matchPlan)
        if (fmRes.changed) {
          nextWc.fieldMappings = fmRes.value
          wcChanged = true
        }
      }

      // 4. `dataBinding`
      if (isPlainObj(rawWc.dataBinding)) {
        const db: Record<string, unknown> = rawWc.dataBinding
        const matched = matchPlan(db.sourceId, db.tableId)
        if (matched) {
          const fmap = new Map(matched.fieldMappings.map((m) => [m.oldField, m.newField]))
          const nextDb: Record<string, unknown> = {
            ...db,
            sourceId: matched.newSourceId,
            tableId: matched.newTableId,
          }
          for (const fk of ["field", "valueField", "labelField", "categoryField", "urlField", "srcField"] as const) {
            if (typeof db[fk] === "string" && db[fk]) {
              nextDb[fk] = mapFieldName(db[fk] as string, fmap)
            }
          }
          nextWc.dataBinding = nextDb
          wcChanged = true
        }
      }

      // 5. `reportCellBindings` (Chinese report cells)
      if (Array.isArray(rawWc.reportCellBindings)) {
        const rcRes = remapBindingEntriesList(rawWc.reportCellBindings, matchPlan)
        if (rcRes.changed) {
          nextWc.reportCellBindings = rcRes.value
          wcChanged = true
        }
      } else if (isPlainObj(rawWc.reportCellBindings)) {
        let mapChanged = false
        const nextMap: Record<string, unknown> = { ...rawWc.reportCellBindings }
        for (const [cellKey, cellVal] of Object.entries(rawWc.reportCellBindings)) {
          if (!isPlainObj(cellVal)) continue
          const m = matchPlan(cellVal.sourceId, cellVal.tableId)
          if (!m) continue
          mapChanged = true
          const fmap = new Map(m.fieldMappings.map((fm) => [fm.oldField, fm.newField]))
          nextMap[cellKey] = {
            ...cellVal,
            sourceId: m.newSourceId,
            tableId: m.newTableId,
            ...(typeof cellVal.field === "string" && cellVal.field
              ? { field: mapFieldName(cellVal.field, fmap) }
              : {}),
          }
        }
        if (mapChanged) {
          nextWc.reportCellBindings = nextMap
          wcChanged = true
        }
      }

      // 6. 2D Map (`whaleMap2d.dataBindings` + JSON `content.__whaleMap2d.dataBindings` + legacy keys)
      if (isPlainObj(rawWc.whaleMap2d) && Array.isArray(rawWc.whaleMap2d.dataBindings)) {
        const wmRes = remapBindingEntriesList(rawWc.whaleMap2d.dataBindings, matchPlan)
        if (wmRes.changed) {
          nextWc.whaleMap2d = { ...rawWc.whaleMap2d, dataBindings: wmRes.value }
          wcChanged = true
        }
      }
      if (typeof rawWc.content === "string" && rawWc.content.includes("__whaleMap2d")) {
        try {
          const parsedContent = JSON.parse(rawWc.content) as unknown
          if (
            isPlainObj(parsedContent) &&
            isPlainObj(parsedContent.__whaleMap2d) &&
            Array.isArray(parsedContent.__whaleMap2d.dataBindings)
          ) {
            const wmRes = remapBindingEntriesList(parsedContent.__whaleMap2d.dataBindings, matchPlan)
            if (wmRes.changed) {
              nextWc.content = JSON.stringify({
                ...parsedContent,
                __whaleMap2d: { ...parsedContent.__whaleMap2d, dataBindings: wmRes.value },
              })
              wcChanged = true
            }
          }
        } catch {
          // ignore non-JSON content
        }
      }
      for (const [srcKey, tblKey, fldKeys] of [
        ["map2dSourceId", "map2dTableId", ["map2dLngField", "map2dLatField", "map2dValueField", "map2dLabelField", "map2dField"]],
        ["mediaSourceId", "mediaTableId", ["mediaField", "mediaUrlField", "mediaSrcField"]],
        ["sourceId", "tableId", ["field", "valueField", "labelField"]],
      ] as const) {
        const m = matchPlan(rawWc[srcKey], rawWc[tblKey])
        if (m) {
          const fmap = new Map(m.fieldMappings.map((fm) => [fm.oldField, fm.newField]))
          nextWc[srcKey] = m.newSourceId
          nextWc[tblKey] = m.newTableId
          for (const fk of fldKeys) {
            if (typeof rawWc[fk] === "string" && rawWc[fk]) {
              nextWc[fk] = mapFieldName(rawWc[fk] as string, fmap)
            }
          }
          wcChanged = true
        }
      }

      // 8. Dynamic Data Items & Condition Styles (`optionRoleMeta.relatedFields`, `conditionStyles`)
      if (isPlainObj(rawWc.optionRoleMeta) && Array.isArray(rawWc.optionRoleMeta.relatedFields)) {
        const rfRes = remapBindingEntriesList(rawWc.optionRoleMeta.relatedFields, matchPlan)
        if (rfRes.changed) {
          nextWc.optionRoleMeta = { ...rawWc.optionRoleMeta, relatedFields: rfRes.value }
          wcChanged = true
        }
      }
      if (rawWc.conditionStyles !== undefined) {
        const csRes = remapConditionStyleList(rawWc.conditionStyles, matchPlan)
        if (csRes.changed) {
          nextWc.conditionStyles = csRes.value
          wcChanged = true
        }
      }

      // 9. Multi-State (`stateConfigs`, `stateOverrides`)
      if (rawWc.stateConfigs !== undefined) {
        const scRes = remapStateConfigEntries(rawWc.stateConfigs, matchPlan)
        if (scRes.changed) {
          nextWc.stateConfigs = scRes.value
          wcChanged = true
        }
      }
      if (rawWc.stateOverrides !== undefined) {
        const soRes = remapStateConfigEntries(rawWc.stateOverrides, matchPlan)
        if (soRes.changed) {
          nextWc.stateOverrides = soRes.value
          wcChanged = true
        }
      }

      // 10. Cross-Source Data Filter (`dataFilterSourceId`/`dataFilterTableId`/`dataFilterField`, `dataFilter`)
      const dfDirect = matchPlan(rawWc.dataFilterSourceId, rawWc.dataFilterTableId)
      if (dfDirect) {
        const fmap = new Map(dfDirect.fieldMappings.map((fm) => [fm.oldField, fm.newField]))
        nextWc.dataFilterSourceId = dfDirect.newSourceId
        nextWc.dataFilterTableId = dfDirect.newTableId
        if (typeof rawWc.dataFilterField === "string" && rawWc.dataFilterField) {
          nextWc.dataFilterField = mapFieldName(rawWc.dataFilterField, fmap)
        }
        wcChanged = true
      }
      if (rawWc.dataFilter !== undefined) {
        const dfObj = remapDataFilterObject(rawWc.dataFilter, matchPlan)
        if (dfObj.changed) {
          nextWc.dataFilter = dfObj.value
          wcChanged = true
        }
      }

      if (wcChanged) {
        nextLayer = {
          ...nextLayer,
          widgetConfig: nextWc as EditableLayer["widgetConfig"],
        }
        changed = true
      }
    }

    // 7. 3D Twin (`layer.twinScene.dataBindings` + `twinScene.runtime.dataBindings`)
    const rawTwin = (nextLayer as Record<string, unknown>).twinScene
    if (isPlainObj(rawTwin)) {
      let twinChanged = false
      const nextTwin: Record<string, unknown> = { ...rawTwin }
      if (Array.isArray(rawTwin.dataBindings)) {
        const dbRes = remapBindingEntriesList(rawTwin.dataBindings, matchPlan)
        if (dbRes.changed) {
          nextTwin.dataBindings = dbRes.value
          twinChanged = true
        }
      }
      if (isPlainObj(rawTwin.runtime) && Array.isArray(rawTwin.runtime.dataBindings)) {
        const rtRes = remapBindingEntriesList(rawTwin.runtime.dataBindings, matchPlan)
        if (rtRes.changed) {
          nextTwin.runtime = { ...rawTwin.runtime, dataBindings: rtRes.value }
          twinChanged = true
        }
      }
      if (twinChanged) {
        nextLayer = {
          ...nextLayer,
          twinScene: nextTwin,
        } as EditableLayer
        changed = true
      }
    }

    // Layer-level `conditionStyles` / `dataFilter` if present
    const layerRec = nextLayer as Record<string, unknown>
    if (layerRec.conditionStyles !== undefined) {
      const lcs = remapConditionStyleList(layerRec.conditionStyles, matchPlan)
      if (lcs.changed) {
        nextLayer = { ...nextLayer, conditionStyles: lcs.value } as EditableLayer
        changed = true
      }
    }
    if (layerRec.dataFilter !== undefined) {
      const ldf = remapDataFilterObject(layerRec.dataFilter, matchPlan)
      if (ldf.changed) {
        nextLayer = { ...nextLayer, dataFilter: ldf.value } as EditableLayer
        changed = true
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
    // Also remap legacy flat `cond.field` when `groups` is empty/absent (`DEF-DATA-07`)
    let nextFlatField = cond.field
    if ((!cond.groups || cond.groups.length === 0) && cond.field && input.plan.length === 1) {
      const onlyPlan = input.plan[0]!
      const fmap = new Map(onlyPlan.fieldMappings.map((m) => [m.oldField, m.newField]))
      const mapped = mapFieldName(cond.field, fmap)
      if (mapped !== cond.field) {
        nextFlatField = mapped
        condChanged = true
      }
    }
    if (condChanged) replacedConditionCount += 1
    return {
      ...cond,
      ...(nextFlatField !== cond.field ? { field: nextFlatField } : {}),
      ...(nextGroups ? { groups: nextGroups } : {}),
    }
  })

  let nextStateConfigs = input.stateConfigs
  if (input.stateConfigs !== undefined) {
    const scRes = remapStateConfigEntries(input.stateConfigs, matchPlan)
    if (scRes.changed && isPlainObj(scRes.value)) {
      nextStateConfigs = scRes.value
    }
  }

  return {
    layers,
    dataConditions,
    replacedLayerCount,
    replacedConditionCount,
    ...(nextStateConfigs !== undefined ? { stateConfigs: nextStateConfigs } : {}),
  }
}

function collectKitFieldNamesInto(raw: unknown, out: Set<string>) {
  if (!raw) return
  if (Array.isArray(raw)) {
    for (const item of raw) collectKitFieldNamesInto(item, out)
    return
  }
  if (typeof raw === "string") {
    const clean = raw.trim()
    if (clean) out.add(clean)
    return
  }
  if (isPlainObj(raw)) {
    let matchedDirect = false
    if (Array.isArray(raw.uid) && raw.uid.length > 0) {
      matchedDirect = true
      const last = raw.uid[raw.uid.length - 1]
      if (typeof last === "string" && last.trim()) out.add(last.trim())
    }
    if (typeof raw.id === "string" && raw.id.trim()) {
      matchedDirect = true
      out.add(raw.id.trim())
    }
    if (typeof raw.field === "string" && raw.field.trim()) {
      matchedDirect = true
      out.add(raw.field.trim())
    }
    if (raw["related-field"] !== undefined) {
      matchedDirect = true
      collectKitFieldNamesInto(raw["related-field"], out)
    }
    if (!matchedDirect) {
      for (const v of Object.values(raw)) {
        if (Array.isArray(v) || isPlainObj(v)) collectKitFieldNamesInto(v, out)
      }
    }
  }
}

/**
 * Scans ALL 10 layer binding surfaces + `dataConditions` + optional `stateConfigs` to report
 * both used `sourceId:tableId` keys AND used field names per table (`DEF-DATA-07`).
 */
export function collectUsedBindingsAcrossLayers(
  layers: readonly EditableLayer[] = [],
  dataSources: readonly DataSourceDef[] = [],
  dataConditions: readonly DataConditionDef[] = [],
): {
  usedTableKeys: Set<string>
  usedFieldsByTableKey: Map<string, Set<string>>
} {
  const usedTableKeys = new Set<string>()
  const usedFieldsByTableKey = new Map<string, Set<string>>()
  const firstTableBySource = new Map<string, string>()
  for (const ds of dataSources) {
    firstTableBySource.set(ds.id, ds.tables?.[0]?.id || "default")
  }

  const resolveKey = (sourceId: unknown, tableId: unknown): string | null => {
    if (typeof sourceId !== "string" || !sourceId) return null
    if (sourceId === "$current" || sourceId === "builtin:project-params") return null
    const tid =
      typeof tableId === "string" && tableId
        ? tableId
        : (firstTableBySource.get(sourceId) ?? "default")
    return `${sourceId}:${tid}`
  }

  const recordTable = (sourceId: unknown, tableId: unknown): string | null => {
    const key = resolveKey(sourceId, tableId)
    if (key) usedTableKeys.add(key)
    return key
  }

  const recordField = (key: string | null, fieldName: unknown) => {
    if (!key || typeof fieldName !== "string") return
    const clean = fieldName.trim()
    if (!clean || clean === "$row" || clean === "$reverse-row" || clean === "$count") return
    let set = usedFieldsByTableKey.get(key)
    if (!set) {
      set = new Set<string>()
      usedFieldsByTableKey.set(key, set)
    }
    set.add(clean)
  }

  const scanBindingList = (raw: unknown) => {
    if (!Array.isArray(raw)) return
    for (const item of raw) {
      if (!isPlainObj(item)) continue
      const key = recordTable(item.sourceId, item.tableId)
      if (!key) continue
      for (const fk of [
        "field",
        "sourceField",
        "valueField",
        "labelField",
        "categoryField",
        "latField",
        "lngField",
        "lonField",
        "altField",
        "xField",
        "yField",
        "zField",
        "nameField",
        "idField",
        "colorField",
        "sizeField",
        "fromLngField",
        "fromLatField",
        "toLngField",
        "toLatField",
        "targetField",
      ] as const) {
        recordField(key, item[fk])
      }
      if (Array.isArray(item.fields)) {
        for (const f of item.fields) recordField(key, f)
      }
      if (isPlainObj(item.fieldMap)) {
        for (const v of Object.values(item.fieldMap)) recordField(key, v)
      }
    }
  }

  const scanDataFilter = (raw: unknown, fallbackKey: string | null) => {
    if (!isPlainObj(raw)) return
    const key = recordTable(raw.sourceId, raw.tableId) ?? fallbackKey
    recordField(key, raw.field)
    if (Array.isArray(raw.conditions)) {
      for (const c of raw.conditions) {
        if (!isPlainObj(c)) continue
        const ck = recordTable(c.sourceId, c.tableId) ?? key
        recordField(ck, c.field)
      }
    }
  }

  const scanConditionStyles = (raw: unknown, fallbackKey: string | null) => {
    if (!Array.isArray(raw)) return
    for (const item of raw) {
      if (!isPlainObj(item)) continue
      const key = recordTable(item.sourceId, item.tableId) ?? fallbackKey
      recordField(key, item.field)
      if (Array.isArray(item.rules)) {
        for (const rule of item.rules) {
          if (!isPlainObj(rule)) continue
          const src = typeof rule.sourceId === "string" ? rule.sourceId : ""
          const [sid, tid] = src.includes(":") ? src.split(":", 2) : [src, rule.tableId]
          const rk = recordTable(sid, tid) ?? key
          recordField(rk, rule.field)
        }
      }
    }
  }

  const scanStateConfigs = (raw: unknown) => {
    if (Array.isArray(raw)) {
      for (const entry of raw) scanStateConfigs(entry)
      return
    }
    if (!isPlainObj(raw)) return
    const src = typeof raw.sourceId === "string" ? raw.sourceId : ""
    if (src) {
      const [sid, tid] = src.includes(":") ? src.split(":", 2) : [src, raw.tableId]
      const k = recordTable(sid, tid)
      recordField(k, raw.field)
    }
    if (Array.isArray(raw.groups)) {
      for (const grp of raw.groups) {
        if (isPlainObj(grp) && Array.isArray(grp.rules)) {
          for (const rule of grp.rules) scanStateConfigs(rule)
        }
      }
    }
    if (raw.condition !== undefined) scanStateConfigs(raw.condition)
    if (raw.conditions !== undefined) scanStateConfigs(raw.conditions)
  }

  for (const layer of layers) {
    // 1. Chart
    const chartData = layer.chart?.data as Record<string, unknown> | undefined
    let chartKey: string | null = null
    if (isPlainObj(chartData)) {
      if (chartData.sourceMode === "public") {
        chartKey = recordTable(chartData.publicSourceId, chartData.publicTableId)
        if (chartKey) {
          const fb = chartData.fieldBindings
          if (isPlainObj(fb)) {
            for (const arr of Object.values(fb)) {
              if (Array.isArray(arr)) {
                for (const item of arr) {
                  if (isPlainObj(item)) recordField(chartKey, item.field)
                }
              }
            }
          }
          const ciCols = isPlainObj(chartData.chartInput) ? chartData.chartInput.columns : undefined
          if (isPlainObj(ciCols)) {
            for (const val of Object.values(ciCols)) recordField(chartKey, val)
          }
          for (const fieldsKey of ["tBarFields", "chartFields"] as const) {
            const rawFields = chartData[fieldsKey]
            if (isPlainObj(rawFields)) {
              recordField(chartKey, rawFields.category)
              recordField(chartKey, rawFields.series)
              if (Array.isArray(rawFields.values)) {
                for (const v of rawFields.values) recordField(chartKey, v)
              }
            }
          }
          if (Array.isArray(chartData.conditionFields)) {
            for (const cf of chartData.conditionFields) {
              if (isPlainObj(cf)) {
                recordField(chartKey, cf.name)
                recordField(chartKey, cf.field)
              }
            }
          }
        }
      }
      scanDataFilter(chartData.dataFilter, chartKey)
      scanConditionStyles(chartData.propertyConditionStyles, chartKey)
    }

    // 2. Kit
    const kitObj = (layer as Record<string, unknown>).kit
    if (isPlainObj(kitObj)) {
      const kitSources = [
        kitObj.sourceMode === "public"
          ? { sid: kitObj.publicSourceId, tid: kitObj.publicTableId, opts: kitObj }
          : null,
        isPlainObj(kitObj.options) && kitObj.options.__dt_source_mode === "public"
          ? { sid: kitObj.options.__dt_public_source_id, tid: kitObj.options.__dt_public_table_id, opts: kitObj.options }
          : null,
        isPlainObj(kitObj.source) && isPlainObj(kitObj.source.options) && kitObj.source.options.__dt_source_mode === "public"
          ? { sid: kitObj.source.options.__dt_public_source_id, tid: kitObj.source.options.__dt_public_table_id, opts: kitObj.source.options }
          : null,
      ]
      for (const entry of kitSources) {
        if (!entry) continue
        const key = recordTable(entry.sid, entry.tid)
        if (!key) continue
        const found = new Set<string>()
        for (const [k, v] of Object.entries(entry.opts)) {
          if (k === "related-fields" || k === "data-condition-fields" || k.startsWith("axis-") || k.startsWith("overlay_")) {
            collectKitFieldNamesInto(v, found)
          }
        }
        for (const f of found) recordField(key, f)
        scanDataFilter(entry.opts["filter-table"], key)
      }
      if (isPlainObj(kitObj.options)) scanDataFilter(kitObj.options["filter-table"], null)
      if (isPlainObj(kitObj.source) && isPlainObj(kitObj.source.options)) {
        scanDataFilter(kitObj.source.options["filter-table"], null)
      }
    }

    // 3-6, 8-10. `widgetConfig`
    const wc = layer.widgetConfig as unknown as Record<string, unknown> | undefined
    if (isPlainObj(wc)) {
      scanBindingList(wc.fieldMappings)
      if (isPlainObj(wc.dataBinding)) {
        const dbRec: Record<string, unknown> = wc.dataBinding
        const k = recordTable(dbRec.sourceId, dbRec.tableId)
        for (const fk of ["field", "valueField", "labelField", "categoryField", "urlField", "srcField"] as const) {
          recordField(k, dbRec[fk])
        }
      }
      if (Array.isArray(wc.reportCellBindings)) {
        scanBindingList(wc.reportCellBindings)
      } else if (isPlainObj(wc.reportCellBindings)) {
        for (const cell of Object.values(wc.reportCellBindings)) {
          if (!isPlainObj(cell)) continue
          const k = recordTable(cell.sourceId, cell.tableId)
          recordField(k, cell.field)
        }
      }
      if (isPlainObj(wc.whaleMap2d)) scanBindingList(wc.whaleMap2d.dataBindings)
      if (typeof wc.content === "string" && wc.content.includes("__whaleMap2d")) {
        try {
          const parsed = JSON.parse(wc.content) as unknown
          if (isPlainObj(parsed) && isPlainObj(parsed.__whaleMap2d)) {
            scanBindingList(parsed.__whaleMap2d.dataBindings)
          }
        } catch {
          // ignore
        }
      }
      for (const [srcKey, tblKey, fldKeys] of [
        ["map2dSourceId", "map2dTableId", ["map2dLngField", "map2dLatField", "map2dValueField", "map2dLabelField", "map2dField"]],
        ["mediaSourceId", "mediaTableId", ["mediaField", "mediaUrlField", "mediaSrcField"]],
        ["sourceId", "tableId", ["field", "valueField", "labelField"]],
        ["dataFilterSourceId", "dataFilterTableId", ["dataFilterField"]],
      ] as const) {
        const k = recordTable(wc[srcKey], wc[tblKey])
        for (const fk of fldKeys) recordField(k, wc[fk])
      }
      if (isPlainObj(wc.optionRoleMeta)) scanBindingList(wc.optionRoleMeta.relatedFields)
      scanConditionStyles(wc.conditionStyles, null)
      scanStateConfigs(wc.stateConfigs)
      scanStateConfigs(wc.stateOverrides)
      scanDataFilter(wc.dataFilter, null)
    }

    // 7. 3D Twin
    const twinScene = (layer as Record<string, unknown>).twinScene
    if (isPlainObj(twinScene)) {
      scanBindingList(twinScene.dataBindings)
      if (isPlainObj(twinScene.runtime)) scanBindingList(twinScene.runtime.dataBindings)
    }
    const layerRec = layer as Record<string, unknown>
    scanConditionStyles(layerRec.conditionStyles, null)
    scanDataFilter(layerRec.dataFilter, null)
  }

  for (const cond of dataConditions) {
    for (const grp of cond.groups ?? []) {
      for (const rule of grp.rules ?? []) {
        const src = rule.sourceId ?? ""
        if (!src || src === "$current" || src === "builtin:project-params") continue
        const [sid, tid] = src.includes(":") ? src.split(":", 2) : [src, undefined]
        const key = recordTable(sid, tid)
        if (!src.includes(":")) usedTableKeys.add(src)
        recordField(key, rule.field)
      }
    }
  }

  return { usedTableKeys, usedFieldsByTableKey }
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
  const flatCond = cond as ExtendedDataConditionDef & {
    sourceId?: string
    selector?: ExtendedDataConditionRule["selector"]
    index?: number
  }
  const rawGroups = Array.isArray(cond.groups) && cond.groups.length > 0
    ? cond.groups
    : cond.field
      ? [{
          id: `${cond.id}-g0`,
          rules: [{
            id: `${cond.id}-r0`,
            ...(flatCond.sourceId ? { sourceId: flatCond.sourceId } : {}),
            field: cond.field,
            operator: cond.operator,
            value: cond.value,
            ...(flatCond.selector ? { selector: flatCond.selector } : {}),
            ...(flatCond.index !== undefined ? { index: flatCond.index } : {}),
          }],
        }]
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
      : resolveStaticSourceTables(ds)
    const primary = tables[0]
    if (primary) {
      sources[ds.id] = { columns: primary.columns, rows: primary.rows }
    }
    for (const table of tables) {
      sources[`${ds.id}:${table.id}`] = { columns: table.columns, rows: table.rows }
      if (table.name && table.name !== table.id) {
        sources[`${ds.id}:${table.name}`] = { columns: table.columns, rows: table.rows }
      }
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
      const normField = normalizeConditionFieldToken(cfg.dataField)
      let resolvedSourceId = cfg.dataSourceId
      let targetRows: Row[] = rows
      if (cfg.dataSourceId) {
        const directSrc = context.sources[cfg.dataSourceId]
        const directCols = Array.isArray(directSrc?.columns) ? (directSrc.columns as string[]) : []
        const directRows = Array.isArray(directSrc?.rows) ? (directSrc.rows as Row[]) : []
        const hasFieldOnDirect =
          directCols.includes(normField) ||
          directCols.includes(cfg.dataField) ||
          directRows.some((r) => Object.hasOwn(r, normField) || Object.hasOwn(r, cfg.dataField!))
        if (hasFieldOnDirect) {
          targetRows = directRows
        } else if (!cfg.dataSourceId.includes(":")) {
          // Multi-table / multi-sheet source referenced by ds.id alone: find sub-table containing dataField
          const prefix = `${cfg.dataSourceId}:`
          let matchedSubKey: string | undefined
          let matchedSubRows: Row[] | undefined
          for (const [srcKey, srcVal] of Object.entries(context.sources)) {
            if (!srcKey.startsWith(prefix)) continue
            const subCols = Array.isArray(srcVal?.columns) ? (srcVal.columns as string[]) : []
            const subRows = Array.isArray(srcVal?.rows) ? (srcVal.rows as Row[]) : []
            if (
              subCols.includes(normField) ||
              subCols.includes(cfg.dataField) ||
              subRows.some((r) => Object.hasOwn(r, normField) || Object.hasOwn(r, cfg.dataField!))
            ) {
              matchedSubKey = srcKey
              matchedSubRows = subRows
              break
            }
          }
          if (matchedSubKey && matchedSubRows) {
            resolvedSourceId = matchedSubKey
            targetRows = matchedSubRows
          } else if (directSrc) {
            targetRows = directRows
          }
        } else if (directSrc) {
          targetRows = directRows
        }
      }
      if (cfg.conditionOperator) {
        const inlineCond: BoardDataCondition = {
          id: `inline-state-${cfg.stateId}`,
          name: cfg.stateId,
          groups: [
            [
              {
                sourceId: resolvedSourceId || "$current",
                field: normField,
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
      if (firstRow && (Object.hasOwn(firstRow, cfg.dataField) || Object.hasOwn(firstRow, normField))) {
        const rawCell = Object.hasOwn(firstRow, cfg.dataField)
          ? firstRow[cfg.dataField]
          : firstRow[normField]
        const val = String(rawCell ?? "")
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
