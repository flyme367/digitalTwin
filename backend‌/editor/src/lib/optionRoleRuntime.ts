import type { DataConditionDef, DataSourceDef } from "@/lib/api"
import {
  evaluateDirectJudgeRowFilter,
  type ResolvedTable,
  type Row,
} from "@/lib/dataEngine"
import type {
  EditableLayer,
  OptionConditionStyleEntry,
  OptionRelatedFieldEntry,
} from "@/lib/editorTypes"
import {
  filterConditionRows,
  type KitConditionContext,
} from "@/vendor/data-wind/data/dataConditions"

export type OptionRoleRuntimeContext = {
  dataSources: readonly DataSourceDef[]
  resolvedTablesBySourceId?: ReadonlyMap<string, ReadonlyArray<ResolvedTable>>
  dataConditions?: readonly DataConditionDef[]
  conditionContext: KitConditionContext
  layerRows?: readonly Row[]
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim())
    if (Number.isFinite(n)) return n
  }
  return null
}

function setNestedPath(
  root: Record<string, unknown>,
  pathParts: readonly string[],
  value: unknown,
): Record<string, unknown> {
  if (pathParts.length === 0) return root
  const [head, ...rest] = pathParts
  if (!head) return root
  if (rest.length === 0) {
    return { ...root, [head]: value }
  }
  const existing = asRecord(root[head]) ?? {}
  return {
    ...root,
    [head]: setNestedPath(existing, rest, value),
  }
}

function coerceBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value
  if (typeof value === "number") return value !== 0
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase()
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") return true
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off" || lower === "") {
      return false
    }
  }
  return Boolean(value)
}

/**
 * Pure helper: applies a single option-role property key/value update onto a cloned layer snapshot.
 * Shared across Editor live preview, Inspector immediate bind preview, Standalone Preview, and Publish.
 */
export function applyOptionPropertyValue(
  layer: EditableLayer,
  optionKey: string,
  value: unknown,
): EditableLayer {
  const key = optionKey.trim()
  if (!key) return layer

  if (key === "opacity") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    const normalized = num > 1 ? num / 100 : num
    return { ...layer, opacity: Math.max(0, Math.min(1, normalized)) }
  }
  if (key === "hidden" || key === "isHidden") {
    return { ...layer, hidden: coerceBoolean(value) }
  }
  if (key === "visible") {
    return { ...layer, hidden: !coerceBoolean(value) }
  }
  if (key === "rotation" || key === "angle") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    return { ...layer, rotation: num }
  }
  if (key === "borderRadius" || key === "border-radius" || key === "radius") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    return { ...layer, borderRadius: Math.max(0, num) }
  }
  if (key === "panelBackground" || key === "panel-background" || key === "backgroundColor" || key === "background-color") {
    const str = value == null ? null : String(value)
    return {
      ...layer,
      panelBackground: str && str.trim() ? str : null,
      widgetConfig: {
        ...layer.widgetConfig,
        ...(str !== null ? { panelBackground: str } : {}),
      } as EditableLayer["widgetConfig"],
    }
  }
  if (key === "panelBorderColor" || key === "panel-border-color" || key === "borderColor" || key === "border-color") {
    const str = value == null ? null : String(value)
    return { ...layer, borderColor: str && str.trim() ? str : null }
  }
  if (key === "panelBorderWidth" || key === "panel-border-width" || key === "borderWidth" || key === "border-width") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    return { ...layer, borderWidth: Math.max(0, num) }
  }
  if (key === "text" || key === "content" || key === "title" || key === "value-text") {
    const str = value == null ? "" : String(value)
    const nextWc = { ...layer.widgetConfig, content: str, value: str, title: layer.widgetConfig?.title !== undefined ? str : layer.widgetConfig?.title }
    if (layer.kit?.source?.options) {
      return {
        ...layer,
        widgetConfig: nextWc,
        kit: {
          ...layer.kit,
          source: {
            ...layer.kit.source,
            options: {
              ...asRecord(layer.kit.source.options),
              text: str,
            },
          },
        },
      }
    }
    return { ...layer, widgetConfig: nextWc }
  }
  if (key === "color" || key === "textColor" || key === "text-color" || key === "fontColor" || key === "font-color") {
    const str = value == null ? "" : String(value)
    const nextWc: Record<string, unknown> = {
      ...layer.widgetConfig,
      textColor: str,
      color: str,
    }
    if (layer.kit?.source?.options) {
      return {
        ...layer,
        widgetConfig: nextWc as EditableLayer["widgetConfig"],
        kit: {
          ...layer.kit,
          source: {
            ...layer.kit.source,
            options: {
              ...asRecord(layer.kit.source.options),
              color: str,
              "font-color": str,
            },
          },
        },
      }
    }
    return { ...layer, widgetConfig: nextWc as EditableLayer["widgetConfig"] }
  }
  if (key === "fontSize" || key === "font-size") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    return {
      ...layer,
      fontSize: num,
      widgetConfig: {
        ...layer.widgetConfig,
        fontSize: num,
      },
    }
  }
  if (key === "fontWeight" || key === "font-weight") {
    const str = value == null ? "" : String(value)
    return {
      ...layer,
      widgetConfig: {
        ...layer.widgetConfig,
        fontWeight: str,
      } as EditableLayer["widgetConfig"],
    }
  }
  if (key === "mediaUrl" || key === "imageUrl" || key === "image-url" || key === "src") {
    const str = value == null ? "" : String(value)
    return {
      ...layer,
      ...(layer.media ? { media: { ...layer.media, srcs: [str], selectedSrc: str } } : {}),
      widgetConfig: {
        ...layer.widgetConfig,
        value: str,
        content: str,
      },
    }
  }
  if (key === "progressValue" || key === "progress-value" || key === "percent") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    return {
      ...layer,
      widgetConfig: {
        ...layer.widgetConfig,
        value: String(num),
      },
    }
  }

  // Explicit dotted paths: chart.*, kit.*, widgetConfig.*
  if (key.startsWith("chart.") && layer.chart) {
    const parts = key.slice("chart.".length).split(".").filter(Boolean)
    const baseData = asRecord(layer.chart.data) ?? {}
    const baseChart = asRecord(baseData.chart) ?? {}
    const nextChart = setNestedPath(baseChart, parts, value)
    return {
      ...layer,
      chart: {
        ...layer.chart,
        data: {
          ...baseData,
          chart: nextChart,
        },
      },
    }
  }
  if (key.startsWith("kit.") && layer.kit?.source) {
    const parts = key.slice("kit.".length).split(".").filter(Boolean)
    const baseOpts = asRecord(layer.kit.source.options) ?? {}
    const nextOpts = setNestedPath(baseOpts, parts, value)
    return {
      ...layer,
      kit: {
        ...layer.kit,
        source: {
          ...layer.kit.source,
          options: nextOpts,
        },
      },
    }
  }
  if (key.startsWith("widgetConfig.")) {
    const parts = key.slice("widgetConfig.".length).split(".").filter(Boolean)
    const baseWc = (layer.widgetConfig ?? {}) as Record<string, unknown>
    return {
      ...layer,
      widgetConfig: setNestedPath(baseWc, parts, value) as EditableLayer["widgetConfig"],
    }
  }

  // Fallback: write to chart options if layer is a chart, kit options if kit, else widgetConfig
  if (layer.chart) {
    const baseData = asRecord(layer.chart.data) ?? {}
    const baseChart = asRecord(baseData.chart) ?? {}
    return {
      ...layer,
      chart: {
        ...layer.chart,
        data: {
          ...baseData,
          chart: setNestedPath(baseChart, key.split(".").filter(Boolean), value),
        },
      },
    }
  }
  if (layer.kit?.source) {
    const baseOpts = asRecord(layer.kit.source.options) ?? {}
    return {
      ...layer,
      kit: {
        ...layer.kit,
        source: {
          ...layer.kit.source,
          options: setNestedPath(baseOpts, key.split(".").filter(Boolean), value),
        },
      },
    }
  }
  return {
    ...layer,
    widgetConfig: setNestedPath(
      (layer.widgetConfig ?? {}) as Record<string, unknown>,
      key.split(".").filter(Boolean),
      value,
    ) as EditableLayer["widgetConfig"],
  }
}

function getSourceRowsForBinding(
  sourceId: string | undefined,
  ctx: OptionRoleRuntimeContext,
): readonly Row[] {
  if (!sourceId) return ctx.layerRows ?? []
  const resolved = ctx.resolvedTablesBySourceId?.get(sourceId)
  if (resolved && resolved.length > 0 && resolved[0]?.rows) {
    return resolved[0].rows
  }
  const ds = ctx.dataSources.find((d) => d.id === sourceId || d.name === sourceId)
  const firstTableRows = ds?.tables?.[0]?.rows
  if (Array.isArray(firstTableRows)) return firstTableRows as Row[]
  if (ds?.sampleJson) {
    try {
      const parsed: unknown = JSON.parse(ds.sampleJson)
      if (Array.isArray(parsed)) return parsed as Row[]
    } catch {
      // Ignore malformed sample JSON
    }
  }
  return ctx.layerRows ?? []
}

/**
 * Resolves the latest dynamic value for a `relatedFields` entry (`生成数据字段`).
 */
export function resolveOptionRoleDynamicValue(
  entry: OptionRelatedFieldEntry,
  ctx: OptionRoleRuntimeContext,
): { found: boolean; value: unknown } {
  const field = entry.boundField?.trim()
  if (!field) return { found: false, value: undefined }

  // Prefer the layer's own filtered/linked rows when they contain the field
  if (ctx.layerRows && ctx.layerRows.length > 0) {
    const row = ctx.layerRows[0]
    if (row && Object.prototype.hasOwnProperty.call(row, field)) {
      return { found: true, value: row[field] }
    }
  }
  const rows = getSourceRowsForBinding(entry.boundSourceId, ctx)
  if (rows.length > 0) {
    const row = rows[0]
    if (row && Object.prototype.hasOwnProperty.call(row, field)) {
      return { found: true, value: row[field] }
    }
  }
  return { found: false, value: undefined }
}

/**
 * Evaluates a single `OptionConditionStyleEntry` (`扩展设置 -> 条件样式`) against rows.
 * Returns `{ matched: true, value }` when a branch or fallback applies.
 */
export function evaluateConditionStyleEntry(
  entry: OptionConditionStyleEntry,
  rows: readonly Row[],
  conditionContext: KitConditionContext,
): { matched: boolean; value: unknown } {
  const safeRows = rows.map((r) => ({ ...r }))
  for (const branch of entry.branches) {
    if (branch.conditionId === "__direct__") {
      if (!branch.directField) continue
      const hit = evaluateDirectJudgeRowFilter(safeRows, {
        field: branch.directField,
        operator: branch.directOperator ?? "eq",
        value: branch.directValue ?? "",
      })
      if (hit.length > 0) {
        return { matched: true, value: branch.value }
      }
      continue
    }
    const cond = conditionContext.conditions.find((c) => c.id === branch.conditionId)
    if (!cond) continue
    const hit = filterConditionRows(safeRows, cond, conditionContext)
    if (hit.length > 0) {
      return { matched: true, value: branch.value }
    }
  }
  if (entry.fallbackValue !== undefined) {
    return { matched: true, value: entry.fallbackValue }
  }
  return { matched: false, value: undefined }
}

function compareDraftRule(
  cellValue: unknown,
  op: string,
  target: string | number,
  maxValue?: string | number,
): boolean {
  const cNum = toFiniteNumber(cellValue)
  const tNum = toFiniteNumber(target)
  const cStr = cellValue == null ? "" : String(cellValue)
  const tStr = String(target ?? "")
  switch (op) {
    case "=":
    case "==":
    case "eq":
      return cNum !== null && tNum !== null ? cNum === tNum : cStr === tStr
    case "!=":
    case "neq":
      return cNum !== null && tNum !== null ? cNum !== tNum : cStr !== tStr
    case ">":
    case "gt":
      return cNum !== null && tNum !== null && cNum > tNum
    case ">=":
    case "gte":
      return cNum !== null && tNum !== null && cNum >= tNum
    case "<":
    case "lt":
      return cNum !== null && tNum !== null && cNum < tNum
    case "<=":
    case "lte":
      return cNum !== null && tNum !== null && cNum <= tNum
    case "between": {
      const mNum = toFiniteNumber(maxValue)
      return cNum !== null && tNum !== null && mNum !== null && cNum >= tNum && cNum <= mNum
    }
    default:
      return false
  }
}

function extractChartPropertyConditionMatch(
  rules: readonly Record<string, unknown>[],
  rows: readonly Row[],
  conditionContext: KitConditionContext,
): { matched: boolean; value: unknown } {
  for (const rule of rules) {
    const condId = typeof rule.conditionId === "string" ? rule.conditionId : ""
    const ruleValue = "color" in rule ? rule.color : rule.value
    if (condId && condId !== "__direct__") {
      const cond = conditionContext.conditions.find((c) => c.id === condId)
      if (!cond) continue
      const hit = filterConditionRows(
        rows.map((r) => ({ ...r })),
        cond,
        conditionContext,
      )
      if (hit.length > 0 && ruleValue !== undefined) {
        return { matched: true, value: ruleValue }
      }
      continue
    }
    const mode = typeof rule.mode === "string" ? rule.mode : "value"
    const op = typeof rule.op === "string" ? rule.op : "="
    const targetVal = rule.value as string | number
    const maxVal = rule.maxValue as string | number | undefined
    if (mode === "value" && rows.length > 0) {
      const hit = rows.some((row) =>
        Object.values(row).some((cell) => compareDraftRule(cell, op, targetVal, maxVal)),
      )
      if (hit && ruleValue !== undefined) return { matched: true, value: ruleValue }
    }
  }
  return { matched: false, value: undefined }
}

function resolveLayerFallbackRows(layer: EditableLayer, ctx: OptionRoleRuntimeContext): readonly Row[] {
  if (ctx.layerRows && ctx.layerRows.length > 0) return ctx.layerRows
  const chartData = asRecord(layer.chart?.data)
  if (chartData) {
    if (typeof chartData.publicSourceId === "string" && chartData.publicSourceId) {
      const rows = getSourceRowsForBinding(chartData.publicSourceId, ctx)
      if (rows.length > 0) return rows
    }
    if (Array.isArray(chartData.rows) && chartData.rows.length > 0) {
      return chartData.rows as Row[]
    }
  }
  const kitRec = asRecord(layer.kit)
  const kitSourceId =
    (typeof kitRec?.publicSourceId === "string" ? kitRec.publicSourceId : "")
    || (typeof asRecord(kitRec?.options)?.__dt_public_source_id === "string"
      ? String(asRecord(kitRec?.options)?.__dt_public_source_id)
      : "")
    || (typeof asRecord(layer.kit?.source?.options)?.__dt_public_source_id === "string"
      ? String(asRecord(layer.kit?.source?.options)?.__dt_public_source_id)
      : "")
  if (kitSourceId) {
    const rows = getSourceRowsForBinding(kitSourceId, ctx)
    if (rows.length > 0) return rows
  }
  if (layer.widgetConfig?.dataFilterTableId) {
    const rows = getSourceRowsForBinding(layer.widgetConfig.dataFilterTableId, ctx)
    if (rows.length > 0) return rows
  }
  const relatedFields = layer.widgetConfig?.optionRoleMeta?.relatedFields
  if (relatedFields) {
    for (const entry of Object.values(relatedFields)) {
      if (entry?.boundSourceId) {
        const rows = getSourceRowsForBinding(entry.boundSourceId, ctx)
        if (rows.length > 0) return rows
      }
    }
  }
  return []
}

/**
 * Evaluates all dynamic property overrides on a layer in deterministic order:
 * 1) `optionRoleMeta.relatedFields` (动态数据项)
 * 2) `optionRoleMeta.conditionStyles` (扩展设置 -> 条件样式)
 * 3) `chart.data.propertyConditionStyles` (图表属性条件样式)
 * Never mutates `layer` in place.
 */
export function evaluateOptionRoleOverrides(
  layer: EditableLayer,
  ctx: OptionRoleRuntimeContext,
): EditableLayer {
  const meta = layer.widgetConfig?.optionRoleMeta
  const chartData = asRecord(layer.chart?.data)
  const propCondStyles = asRecord(chartData?.propertyConditionStyles)
  const hasRelated = Boolean(meta?.relatedFields && Object.keys(meta.relatedFields).length > 0)
  const hasCondStyles = Boolean(meta?.conditionStyles && Object.keys(meta.conditionStyles).length > 0)
  const hasPropCondStyles = Boolean(propCondStyles && Object.keys(propCondStyles).length > 0)
  if (!hasRelated && !hasCondStyles && !hasPropCondStyles) return layer

  let nextLayer = layer
  const fallbackRows = resolveLayerFallbackRows(layer, ctx)

  // 1) Dynamic data items (`relatedFields`)
  if (hasRelated && meta?.relatedFields) {
    for (const [optKey, entry] of Object.entries(meta.relatedFields)) {
      if (!entry?.boundField) continue
      const resolved = resolveOptionRoleDynamicValue(entry, { ...ctx, layerRows: fallbackRows })
      if (resolved.found) {
        nextLayer = applyOptionPropertyValue(nextLayer, optKey, resolved.value)
      }
    }
  }

  // 2) Extension hover condition styles (`optionRoleMeta.conditionStyles`)
  if (hasCondStyles && meta?.conditionStyles) {
    for (const [optKey, entry] of Object.entries(meta.conditionStyles)) {
      if (!entry || !Array.isArray(entry.branches) || entry.branches.length === 0) continue
      const match = evaluateConditionStyleEntry(entry, fallbackRows, ctx.conditionContext)
      if (match.matched) {
        nextLayer = applyOptionPropertyValue(nextLayer, optKey, match.value)
      }
    }
  }

  // 3) Chart property condition styles (`chart.data.propertyConditionStyles`)
  if (hasPropCondStyles && propCondStyles) {
    for (const [fieldKey, rawEntry] of Object.entries(propCondStyles)) {
      if (fieldKey === "colors") continue
      if (Array.isArray(rawEntry)) {
        const hit = extractChartPropertyConditionMatch(
          rawEntry.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object")),
          fallbackRows,
          ctx.conditionContext,
        )
        if (hit.matched) {
          nextLayer = applyOptionPropertyValue(nextLayer, `chart.${fieldKey}`, hit.value)
        }
      } else if (rawEntry && typeof rawEntry === "object") {
        const entry = rawEntry as OptionConditionStyleEntry
        if (Array.isArray(entry.branches) && entry.branches.length > 0) {
          const hit = evaluateConditionStyleEntry(entry, fallbackRows, ctx.conditionContext)
          if (hit.matched) {
            nextLayer = applyOptionPropertyValue(nextLayer, `chart.${fieldKey}`, hit.value)
          }
        }
      }
    }
  }

  return nextLayer
}
