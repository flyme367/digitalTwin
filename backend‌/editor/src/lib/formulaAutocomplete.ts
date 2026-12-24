import type { DataSourceDef, ProjectParamItem } from "@/lib/api"
import type { EditableLayer } from "@/lib/editorTypes"

export type FormulaVariableCategoryId = "payload" | "param"

export type FormulaVariableItem = {
  id: string
  category: FormulaVariableCategoryId
  token: string
  label: string
  description?: string
}

export type FormulaVariableGroup = {
  id: FormulaVariableCategoryId
  title: string
  items: FormulaVariableItem[]
}

export type ActiveFormulaToken = {
  /** Index of `{` starting `{:` */
  start: number
  /** Exclusive replacement end index (includes trailing `}` if cursor sits right before it) */
  end: number
  /** Substring after `{:` up to the caret */
  query: string
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined
}

function extractLayerRowColumnNames(
  layer: EditableLayer | null | undefined,
  dataSources?: readonly DataSourceDef[],
): string[] {
  if (!layer) return []
  const cols: string[] = []
  const seen = new Set<string>()
  const pushCol = (raw: unknown) => {
    if (typeof raw !== "string") return
    const name = raw.trim()
    if (!name || name.startsWith("__") || seen.has(name)) return
    seen.add(name)
    cols.push(name)
  }

  // 1. Native table columns
  if (Array.isArray(layer.widgetConfig?.textColumns)) {
    for (const col of layer.widgetConfig.textColumns) pushCol(col)
  }

  // 2. Chart static rows / bindings
  const chartData = asRecord(layer.chart?.data)
  if (chartData) {
    const rows = Array.isArray(chartData.rows) ? chartData.rows : []
    const firstRow = asRecord(rows[0])
    if (firstRow) {
      for (const k of Object.keys(firstRow)) pushCol(k)
    }
    const bindings = asRecord(chartData.bindings)
    if (bindings) {
      for (const v of Object.values(bindings)) {
        if (typeof v === "string") pushCol(v)
        else if (Array.isArray(v)) {
          for (const entry of v) pushCol(entry)
        }
      }
    }
  }

  // 3. Kit privateData rows
  const pd = asRecord(layer.kit?.source?.privateData)
  const pdRows = Array.isArray(pd?.rows) ? pd.rows : Array.isArray(pd?.data) ? pd.data : []
  const firstPdRow = asRecord(pdRows[0])
  if (firstPdRow) {
    for (const k of Object.keys(firstPdRow)) pushCol(k)
  }

  // 4. Bound public data source columns
  const kitOpts = asRecord(layer.kit?.source?.options)
  const sourceId =
    layer.widgetConfig?.dataBinding?.sourceId ||
    (typeof chartData?.publicSourceId === "string" ? chartData.publicSourceId : "") ||
    (typeof kitOpts?.__dt_public_source_id === "string" ? kitOpts.__dt_public_source_id : "")
  const tableId =
    layer.widgetConfig?.dataBinding?.tableId ||
    (typeof chartData?.publicTableId === "string" ? chartData.publicTableId : "") ||
    (typeof kitOpts?.__dt_public_table_id === "string" ? kitOpts.__dt_public_table_id : "")

  if (sourceId && dataSources && dataSources.length > 0) {
    const ds = dataSources.find((d) => d.id === sourceId || d.name === sourceId)
    const table =
      (tableId ? ds?.tables?.find((t) => t.id === tableId || t.name === tableId) : undefined) ??
      ds?.tables?.[0]
    if (table) {
      for (const col of table.columns ?? []) pushCol(col)
      const firstDsRow = asRecord(table.rows?.[0])
      if (firstDsRow) {
        for (const k of Object.keys(firstDsRow)) pushCol(k)
      }
    }
  }

  return cols.slice(0, 12)
}

/**
 * Collects categorized `{:` autocomplete variable groups tailored to the active component's
 * runtime Payload structure and the project's global parameters.
 */
export function collectFormulaVariableGroups(params: {
  layer?: EditableLayer | null
  projectParams?: readonly ProjectParamItem[]
  dataSources?: readonly DataSourceDef[]
}): FormulaVariableGroup[] {
  const { layer, projectParams = [], dataSources } = params
  const widgetType = layer?.kit?.widgetType ?? layer?.kit?.source?.type ?? ""
  const presetId = layer?.presetId ?? ""

  const isTable =
    widgetType.includes("table") ||
    presetId === "text-table" ||
    presetId === "text-table-index" ||
    presetId === "text-report"
  const isMap =
    layer?.category === "map" ||
    (widgetType.includes("map") && widgetType !== "widget.map.gis2d") ||
    Boolean(layer?.chart?.kind?.toLowerCase().includes("map"))
  const isChart = Boolean(layer?.chart) && !isMap
  const isMedia = layer?.category === "media" || Boolean(layer?.media)
  const isControl =
    !isTable &&
    (layer?.category === "control" ||
      Boolean(layer?.control) ||
      widgetType.includes("button") ||
      widgetType.includes("tab") ||
      widgetType.includes("dropdown") ||
      widgetType.includes("list") ||
      widgetType.includes("switch") ||
      widgetType.includes("slider"))

  const payloadItems: FormulaVariableItem[] = []
  const seenTokens = new Set<string>()
  const pushPayload = (token: string, label: string, description?: string) => {
    if (seenTokens.has(token)) return
    seenTokens.add(token)
    payloadItems.push({
      id: `payload:${token}`,
      category: "payload",
      token,
      label,
      description,
    })
  }

  if (isTable) {
    pushPayload("{:payload.rowNumber}", "行号 (1起)", "当前点击行序号（从 1 开始）")
    pushPayload("{:payload.rowIndex}", "行索引 (0起)", "当前点击行下标（从 0 开始）")
    pushPayload("{:payload._index}", "行内部索引", "表格行 _index 别名")
    pushPayload("{:payload.colIndex}", "列索引", "当前点击列下标（从 0 开始）")
    pushPayload("{:payload.value}", "单元格值", "当前点击单元格的文本/数值")
    pushPayload("{:payload.row}", "整行对象", "当前点击行的完整 JSON 数据")
  } else if (isChart) {
    pushPayload("{:payload.category}", "类目名", "当前点击图表元素的 X 轴/类目名称")
    pushPayload("{:payload.value}", "指标数值", "当前点击图表元素的数值")
    pushPayload("{:payload.seriesName}", "系列名", "所属数据系列名称")
    pushPayload("{:payload.seriesIndex}", "系列索引", "数据系列下标（从 0 开始）")
    pushPayload("{:payload.dataIndex}", "数据索引", "当前数据点下标（从 0 开始）")
    pushPayload("{:payload.rowIndex}", "行索引", "对应的源数据行下标")
    pushPayload("{:payload.row}", "整行对象", "当前数据点的完整行 JSON")
  } else if (isMap) {
    pushPayload("{:payload.name}", "区域/标点名", "当前点击行政区或标点名称")
    pushPayload("{:payload.adcode}", "行政区编码", "当前区域 adcode")
    pushPayload("{:payload.drillLevel}", "下钻层级", "当前地图下钻深度")
    pushPayload("{:payload.value}", "数据值", "当前区域/标点关联指标值")
    pushPayload("{:payload.lon}", "经度", "触发位置经度")
    pushPayload("{:payload.lat}", "纬度", "触发位置纬度")
  } else if (isMedia) {
    pushPayload("{:payload.index}", "当前索引", "轮播/媒体项当前索引（0起）")
    pushPayload("{:payload.value}", "媒体值", "当前媒体事件值或链接")
    pushPayload("{:payload.playing}", "播放状态", "是否正在播放（true/false）")
    pushPayload("{:payload.currentTime}", "当前进度", "音视频当前播放秒数")
  } else if (isControl) {
    pushPayload("{:payload.value}", "当前值", "控件选中的值或输入文本")
    pushPayload("{:payload.label}", "选项标签", "当前选中项的显示标签")
    pushPayload("{:payload.index}", "选项索引", "当前选中项下标（从 0 开始）")
    pushPayload("{:payload.key}", "选项键值", "按钮组/菜单项键值")
    pushPayload("{:payload.checked}", "开关状态", "复选框/开关布尔值")
    pushPayload("{:payload.row}", "关联行对象", "当前选中项对应的行 JSON")
  } else {
    pushPayload("{:payload.value}", "当前值", "交互事件主值")
    pushPayload("{:payload.name}", "名称", "交互目标或类目名称")
    pushPayload("{:payload.rowIndex}", "行索引", "行下标（从 0 开始）")
    pushPayload("{:payload.colIndex}", "列索引", "列下标（从 0 开始）")
    pushPayload("{:payload.row}", "整行对象", "行对象 JSON")
  }

  // Append concrete row column fields discovered from the layer's data / bound table
  const rowCols = extractLayerRowColumnNames(layer, dataSources)
  for (const col of rowCols) {
    const isSimpleIdent = /^[A-Za-z_$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*$/.test(col)
    const token = isSimpleIdent ? `{:payload.row.${col}}` : `{:payload.row["${col}"]}`
    pushPayload(token, `字段 ${col}`, `当前行字段「${col}」`)
  }

  const paramItems: FormulaVariableItem[] = []
  const seenParams = new Set<string>()
  for (const param of projectParams) {
    const key = param.key.trim()
    if (!key || seenParams.has(key)) continue
    seenParams.add(key)
    const valPreview = param.value !== undefined && param.value !== "" ? `= ${param.value}` : undefined
    paramItems.push({
      id: `param:${key}`,
      category: "param",
      token: `{:${key}}`,
      label: key,
      description: valPreview ?? "项目参数",
    })
  }

  const groups: FormulaVariableGroup[] = [
    {
      id: "payload",
      title: `当前组件 Payload 字段 (${payloadItems.length})`,
      items: payloadItems,
    },
  ]
  if (paramItems.length > 0) {
    groups.push({
      id: "param",
      title: `项目参数 (${paramItems.length})`,
      items: paramItems,
    })
  }
  return groups
}

/**
 * Detects an open `{:` variable expression immediately preceding `caretPos`.
 * Returns `null` when the caret is outside `{:...` or after a closing `}`.
 */
export function detectActiveFormulaToken(
  text: string,
  caretPos: number,
): ActiveFormulaToken | null {
  const clampedCaret = Math.max(0, Math.min(caretPos, text.length))
  const before = text.slice(0, clampedCaret)
  const openIdx = before.lastIndexOf("{:")
  if (openIdx < 0) return null
  const afterOpen = before.slice(openIdx + 2)
  // If a closing brace or unquoted whitespace/operator breaks the variable path, dismiss autocomplete.
  if (afterOpen.includes("}") || /[\r\n]/.test(afterOpen)) return null
  let inBracket = false
  let inQuote: string | null = null
  for (let i = 0; i < afterOpen.length; i += 1) {
    const ch = afterOpen[i]!
    if (inQuote) {
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch
      continue
    }
    if (ch === "[") {
      inBracket = true
      continue
    }
    if (ch === "]") {
      inBracket = false
      continue
    }
    if (!inBracket && /[\s+\-*/=<>!&|(),;]/.test(ch)) {
      return null
    }
  }
  let end = clampedCaret
  if (text[clampedCaret] === "}") {
    end = clampedCaret + 1
  }
  return {
    start: openIdx,
    end,
    query: afterOpen,
  }
}

/**
 * Filters categorized variable groups by a case-insensitive substring query against
 * token, label, or description. Empty query preserves all groups.
 */
export function filterFormulaVariableGroups(
  groups: readonly FormulaVariableGroup[],
  query: string,
): FormulaVariableGroup[] {
  const q = query.trim().toLowerCase()
  if (!q) return groups.filter((g) => g.items.length > 0)
  const filtered: FormulaVariableGroup[] = []
  for (const group of groups) {
    const items = group.items.filter(
      (item) =>
        item.token.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q) ||
        (item.description?.toLowerCase().includes(q) ?? false),
    )
    if (items.length > 0) {
      filtered.push({ ...group, items })
    }
  }
  return filtered
}

/**
 * Inserts `token` (e.g. `{:payload.row.name}` or `{:count}`) replacing the active `{:...` span
 * if present, or inserting at `caretPos` if invoked manually via the `{:}` button.
 */
export function applyFormulaAutocompleteSelection(
  text: string,
  caretPos: number,
  token: string,
): { nextValue: string; nextCaret: number } {
  const clampedCaret = Math.max(0, Math.min(caretPos, text.length))
  const active = detectActiveFormulaToken(text, clampedCaret)
  if (active) {
    const nextValue = text.slice(0, active.start) + token + text.slice(active.end)
    return {
      nextValue,
      nextCaret: active.start + token.length,
    }
  }
  const nextValue = text.slice(0, clampedCaret) + token + text.slice(clampedCaret)
  return {
    nextValue,
    nextCaret: clampedCaret + token.length,
  }
}
