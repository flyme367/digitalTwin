import { useMemo, useRef, useState, type DragEvent } from "react"
import {
  Check,
  ChevronDown,
  Database,
  FunnelPlus,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { SubGroup } from "@/components/inspector/ChartConfigPanel"
import { ColorPickerRow, InspectorSection, PropertyRow, ValidatedNumberInput } from "@/components/inspector/primitives"
import { buildSelectionHighlightColorPatch } from "@/components/inspector/SelectionTransferStyleSection"
import { DEFAULT_SELECTION_HIGHLIGHT_COLOR } from "@/lib/editorTypes"
import { normalizeChartDocument } from "@/lib/chartDocuments"
import type {
  DataColumnSchema,
  DataColumnType,
  DataConditionDef,
  DataSourceDef,
} from "@/lib/api"
import {
  CONDITION_OPERATORS,
  buildChartBindingsPatch,
  buildChartSortPatch,
  coerceCellByType,
  deleteChartColumnData,
  getChartFieldSchema,
  inferColumnsMeta,
  renameChartColumnData,
  type ChartSlotBindingItem,
  type ColumnDataType,
  type DataFilterConfig,
  type LinkageConfig,
} from "@/lib/dataEngine"
import {
  formatPreviewCellWithFallback,
  resolveRawTableRows,
  resolveSourcePreviewTables,
  toTableColumnSchemas,
} from "@/components/modals/dataSource/types"
import type { EditableLayer } from "@/lib/editorTypes"
import { cn } from "@/lib/utils"

type Props = {
  layer: EditableLayer
  disabled: boolean
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  dataSources?: DataSourceDef[]
  dataConditions?: DataConditionDef[]
  allLayers?: EditableLayer[]
  onOpenDataSourceModal?: (mode: "add" | "edit", sourceId?: string) => void
  onOpenDataConditionsModal?: () => void
  onUpdatePublicTableSchema?: (
    sourceId: string,
    tableId: string,
    columnSchemas: DataColumnSchema[],
    columnTypes: Record<string, DataColumnType>,
  ) => void
  defaultOpenSections?: Record<string, boolean>
}

type AggregationMode = "sum" | "none" | "avg" | "max" | "min" | "count"
type SlotBindingItem = {
  field: string
  alias?: string
  aggregation?: AggregationMode
}
type ConditionFieldItem = {
  id: string
  name: string
  conditionId?: string
}

const AGGREGATION_LABELS: { value: AggregationMode; label: string }[] = [
  { value: "sum", label: "总和" },
  { value: "none", label: "不聚合" },
  { value: "max", label: "最大值" },
  { value: "min", label: "最小值" },
  { value: "avg", label: "平均值" },
  { value: "count", label: "数量" },
]

const COLUMN_TYPE_META: Record<ColumnDataType, { code: string; label: string }> = {
  string: { code: "Str.", label: "字符串" },
  number: { code: "123", label: "数字" },
  date: { code: "Date", label: "日期/时间" },
  array: { code: "[]", label: "数组" },
  boolean: { code: "Bool", label: "布尔" },
}

export const FILTER_MODE_LABELS: { value: NonNullable<DataFilterConfig["mode"]>; label: string }[] = [
  { value: "none", label: "不筛选" },
  { value: "rowIndex", label: "筛选数据源指定行" },
  { value: "limit", label: "筛选数据源指定条数" },
  { value: "condition", label: "选择数据条件" },
  { value: "direct", label: "直接判断" },
]

const MIN_DISPLAY_ROWS = 10

function asRecord(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {}
}

function asRows(input: unknown): Record<string, unknown>[] {
  if (!Array.isArray(input)) return []
  return input.filter(
    (r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && !Array.isArray(r),
  )
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return ""
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}

export function ChartDataEditor({
  layer,
  disabled,
  onUpdateLayer,
  dataSources = [],
  dataConditions = [],
  allLayers = [],
  onOpenDataSourceModal,
  onOpenDataConditionsModal,
  onUpdatePublicTableSchema,
  defaultOpenSections,
}: Props) {
  const chart = layer.chart
  const chartData = asRecord(chart?.data)
  const schema = useMemo(() => getChartFieldSchema(layer), [layer])

  const sourceMode: "local" | "public" =
    chartData.sourceMode === "public" || chartData.dataSourceMode === "public"
      ? "public"
      : "local"
  const selectedSource = useMemo(
    () => dataSources.find((s) => s.id === chartData.publicSourceId) ?? dataSources[0],
    [dataSources, chartData.publicSourceId],
  )
  const publicTables = useMemo(
    () => (selectedSource ? resolveSourcePreviewTables(selectedSource) : []),
    [selectedSource],
  )
  const selectedTableId =
    (typeof chartData.publicTableId === "string" && chartData.publicTableId) ||
    publicTables[0]?.id ||
    "default"
  const selectedPublicTable = useMemo(
    () => publicTables.find((t) => t.id === selectedTableId) ?? publicTables[0],
    [publicTables, selectedTableId],
  )
  const selectedPublicTableDef = useMemo(
    () =>
      selectedSource?.tables?.find((t) => t.id === selectedTableId) ??
      selectedSource?.tables?.[0],
    [selectedSource, selectedTableId],
  )
  const publicRows = useMemo(
    () => selectedPublicTable?.rows ?? [],
    [selectedPublicTable],
  )
  const rawPublicRows = useMemo(
    () =>
      resolveRawTableRows(
        selectedSource,
        selectedPublicTableDef ?? (selectedPublicTable ? { id: selectedPublicTable.id, name: selectedPublicTable.name } : undefined),
      ),
    [selectedSource, selectedPublicTableDef, selectedPublicTable],
  )

  const localRows = useMemo(() => asRows(chartData.rows), [chartData.rows])
  const activeRows = sourceMode === "public" ? publicRows : localRows

  // Derive Shanhaibi real display aliases from columnAliases / kit privateData / seriesLabels
  const columnAliasesMap = useMemo(() => {
    const map: Record<string, string> = {}
    const stored = asRecord(chartData.columnAliases)
    for (const [k, v] of Object.entries(stored)) {
      if (typeof v === "string" && v.trim()) map[k] = v.trim()
    }
    const seriesLabels = Array.isArray(chartData.seriesLabels) ? chartData.seriesLabels : []
    const valCols = ["value", "value2", "value3"] as const
    valCols.forEach((colKey, idx) => {
      if (!map[colKey] && typeof seriesLabels[idx] === "string" && seriesLabels[idx].trim()) {
        map[colKey] = seriesLabels[idx].trim()
      }
    })
    const kitPd = asRecord(layer.kit?.source?.privateData)
    if (Array.isArray(kitPd.fields)) {
      const fields = kitPd.fields
        .map((f) => asRecord(f))
        .filter((f) => typeof f.alias === "string" && f.alias.trim())
      if (!map.name) {
        const catField = fields.find(
          (f) => f.type === "string" || f.type === "date" || f.uid === "f_name",
        )
        if (catField && typeof catField.alias === "string") {
          map.name = catField.alias.trim()
        }
      }
      const numFields = fields.filter(
        (f) => f.type === "number" || f.type === "int" || f.type === "float",
      )
      valCols.forEach((colKey, idx) => {
        if (!map[colKey] && numFields[idx] && typeof numFields[idx]!.alias === "string") {
          map[colKey] = String(numFields[idx]!.alias).trim()
        }
      })
    }
    return map
  }, [chartData.columnAliases, chartData.seriesLabels, layer.kit?.source?.privateData])

  const displayColumnName = (colName: string): string => columnAliasesMap[colName] || colName

  const columnTypesMap = useMemo(() => {
    const base = { ...(asRecord(chartData.columnTypes) as Record<string, ColumnDataType>) }
    if (!base.name) {
      const kitPd = asRecord(layer.kit?.source?.privateData)
      if (Array.isArray(kitPd.fields)) {
        const catField = kitPd.fields
          .map((f) => asRecord(f))
          .find((f) => f.uid === "f_name" || f.type === "string" || f.type === "date")
        if (catField?.type === "date") base.name = "date"
        else if (catField?.type === "string") base.name = "string"
      }
    }
    return base
  }, [chartData.columnTypes, layer.kit?.source?.privateData])

  const columnsMeta = useMemo(() => {
    if (sourceMode === "public" && selectedPublicTable) {
      const meta = inferColumnsMeta(activeRows, selectedPublicTable.columnTypes)
      const cols =
        selectedPublicTable.columns.length > 0 ? selectedPublicTable.columns : meta.columns
      return cols.map((name) => ({
        name,
        type: selectedPublicTable.columnTypes[name] ?? meta.columnTypes[name] ?? "string",
      }))
    }
    const meta = inferColumnsMeta(activeRows, columnTypesMap)
    return meta.columns.map((name) => ({ name, type: meta.columnTypes[name] ?? "string" }))
  }, [sourceMode, selectedPublicTable, activeRows, columnTypesMap])
  const columnNames = useMemo(() => columnsMeta.map((c) => c.name), [columnsMeta])

  // Derive current slot bindings from explicit fieldBindings or legacy chartFields/tBarFields/chartInput
  const slotBindings = useMemo(() => {
    const explicit = asRecord(chartData.fieldBindings) as Record<string, SlotBindingItem[]>
    const colNames = asRecord(chartData.chartColumnNames)
    const chartInput = asRecord(chartData.chartInput)
    const chartInputCols = asRecord(chartInput.columns)
    const chartInputSummaries = asRecord(chartInput.summaries)
    const tBarFields = asRecord(chartData.tBarFields ?? chartData.chartFields)
    const tBarSummaries = Array.isArray(tBarFields.summaries) ? tBarFields.summaries : []
    const out: Record<string, SlotBindingItem[]> = {}
    for (const slot of schema.slots) {
      const bound = explicit[slot.key]
      if (Array.isArray(bound)) {
        out[slot.key] = bound
          .filter((b): b is SlotBindingItem => Boolean(b && typeof b.field === "string"))
          .map((b) => ({ ...b }))
      } else {
        const fromInput =
          typeof chartInputCols[slot.key] === "string"
            ? (chartInputCols[slot.key] as string)
            : undefined
        const fromFields =
          slot.key === "name" && typeof tBarFields.category === "string"
            ? tBarFields.category
            : slot.key === "value" &&
                Array.isArray(tBarFields.values) &&
                typeof tBarFields.values[0] === "string"
              ? String(tBarFields.values[0])
              : undefined
        const legacyName =
          fromInput ??
          fromFields ??
          (typeof colNames[slot.key] === "string" ? (colNames[slot.key] as string) : undefined)
        const storedSummary =
          (typeof chartInputSummaries[slot.key] === "string"
            ? chartInputSummaries[slot.key]
            : undefined) ??
          (slot.key === "value" && typeof tBarSummaries[0] === "string"
            ? tBarSummaries[0]
            : undefined)
        const agg = (storedSummary as AggregationMode | undefined) ?? (slot.numeric ? "sum" : "none")
        if (legacyName && columnNames.includes(legacyName)) {
          out[slot.key] = [{ field: legacyName, aggregation: agg }]
        } else if (slot.multi && slot.key === "nodes") {
          const nodeCols = ["source", "target"].filter((c) => columnNames.includes(c))
          out[slot.key] =
            nodeCols.length > 0
              ? nodeCols.map((f) => ({ field: f, aggregation: "none" as AggregationMode }))
              : slot.defaultColumn && columnNames.includes(slot.defaultColumn)
                ? [{ field: slot.defaultColumn, aggregation: "none" as AggregationMode }]
                : []
        } else if (slot.multi && slot.key === "value") {
          const valCols = ["value", "value2", "value3"].filter((c) => columnNames.includes(c))
          const fallbackNumCols =
            valCols.length > 0
              ? valCols
              : columnsMeta.filter((c) => c.type === "number").map((c) => c.name)
          out[slot.key] =
            fallbackNumCols.length > 0
              ? fallbackNumCols.map((f) => ({ field: f, aggregation: agg }))
              : slot.defaultColumn && columnNames.includes(slot.defaultColumn)
                ? [{ field: slot.defaultColumn, aggregation: agg }]
                : []
        } else if (slot.defaultColumn && columnNames.includes(slot.defaultColumn)) {
          out[slot.key] = [{ field: slot.defaultColumn, aggregation: agg }]
        } else {
          out[slot.key] = []
        }
      }
    }
    return out
  }, [
    chartData.fieldBindings,
    chartData.chartColumnNames,
    chartData.chartInput,
    chartData.tBarFields,
    chartData.chartFields,
    columnNames,
    columnsMeta,
    schema.slots,
  ])

  const boundFieldSet = useMemo(() => {
    const set = new Set<string>()
    for (const arr of Object.values(slotBindings)) {
      for (const item of arr) set.add(item.field)
    }
    return set
  }, [slotBindings])

  const [openSections, setOpenSections] = useState<Record<string, boolean>>(() => ({
    fields: true,
    sort: false,
    linkage: false,
    filter: false,
    conditionFields: false,
    ...defaultOpenSections,
  }))
  const toggleSection = (id: string, open: boolean) =>
    setOpenSections((prev) => ({ ...prev, [id]: open }))

  const [linkageLocked, setLinkageLocked] = useState(false)
  const [conditionLocked, setConditionLocked] = useState(false)
  const [dragOverSlotKey, setDragOverSlotKey] = useState<string | null>(null)
  const [editingCell, setEditingCell] = useState<{
    row: number
    col: string
    draft: string
  } | null>(null)
  const [renamingCol, setRenamingCol] = useState<{ oldName: string; draft: string } | null>(null)
  const [renamingPublicCol, setRenamingPublicCol] = useState<{ oldName: string; draft: string } | null>(null)
  const [publicSearchKeyword, setPublicSearchKeyword] = useState("")
  const [linkageTargetTab, setLinkageTargetTab] = useState<"broadcast" | "receive">("broadcast")
  const cellInputRef = useRef<HTMLInputElement | null>(null)
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const publicRenameInputRef = useRef<HTMLInputElement | null>(null)

  if (!chart) {
    return (
      <div className="px-3 py-4 text-xs text-muted-foreground">
        当前组件暂不支持图表数据配置。
      </div>
    )
  }

  const patchChartData = (patch: Record<string, unknown>) => {
    const nextChart = normalizeChartDocument({
      ...chart,
      data: {
        ...chart.data,
        ...patch,
      },
    })
    onUpdateLayer(layer.id, { chart: nextChart })
  }

  const commitSlotBindings = (
    nextBindings: Record<string, SlotBindingItem[]>,
    reorderedValueIndices?: number[],
  ) => {
    patchChartData(
      buildChartBindingsPatch(
        chartData,
        schema,
        nextBindings as Record<string, ChartSlotBindingItem[]>,
        reorderedValueIndices,
      ),
    )
  }

  const assignFieldToSlot = (slotKey: string, fieldName: string) => {
    if (disabled || !fieldName) return
    const slot = schema.slots.find((s) => s.key === slotKey)
    if (!slot) return
    const current = [...(slotBindings[slotKey] ?? [])]
    if (!slot.multi) {
      const next: SlotBindingItem = {
        field: fieldName,
        aggregation: slot.numeric ? "sum" : "none",
      }
      commitSlotBindings({ ...slotBindings, [slotKey]: [next] })
      return
    }
    if (current.some((item) => item.field === fieldName)) return
    current.push({
      field: fieldName,
      aggregation: slot.numeric ? "sum" : "none",
    })
    commitSlotBindings({ ...slotBindings, [slotKey]: current })
  }

  const removeFieldFromSlot = (slotKey: string, index: number) => {
    if (disabled) return
    const current = [...(slotBindings[slotKey] ?? [])]
    current.splice(index, 1)
    commitSlotBindings({ ...slotBindings, [slotKey]: current })
  }

  const toggleColumnBinding = (colName: string, colType: ColumnDataType) => {
    if (disabled) return
    if (boundFieldSet.has(colName)) {
      const nextBindings: Record<string, SlotBindingItem[]> = {}
      for (const [k, list] of Object.entries(slotBindings)) {
        nextBindings[k] = list.filter((item) => item.field !== colName)
      }
      commitSlotBindings(nextBindings)
      return
    }
    const targetSlot =
      schema.slots.find((s) => Boolean(s.numeric) === (colType === "number") && (s.multi || (slotBindings[s.key]?.length ?? 0) === 0)) ??
      schema.slots.find((s) => Boolean(s.numeric) === (colType === "number")) ??
      schema.slots[0]
    if (targetSlot) {
      assignFieldToSlot(targetSlot.key, colName)
    }
  }

  const updateSlotBinding = (
    slotKey: string,
    index: number,
    patch: Partial<SlotBindingItem>,
  ) => {
    const current = [...(slotBindings[slotKey] ?? [])]
    if (!current[index]) return
    current[index] = { ...current[index]!, ...patch }
    commitSlotBindings({ ...slotBindings, [slotKey]: current })
  }

  const updateLocalRows = (
    nextRows: Record<string, unknown>[],
    extraPatch?: Record<string, unknown>,
  ) => {
    patchChartData({ rows: nextRows, ...extraPatch })
  }

  const commitCellEdit = () => {
    if (!editingCell || sourceMode !== "local") {
      setEditingCell(null)
      return
    }
    const { row, col, draft } = editingCell
    const meta = columnsMeta.find((c) => c.name === col)
    const coerced = coerceCellByType(draft, meta?.type ?? "string")
    if (row < localRows.length) {
      const nextRows = localRows.map((r, i) => (i === row ? { ...r, [col]: coerced } : r))
      updateLocalRows(nextRows)
    } else if (draft.trim() !== "") {
      const nextRows = [...localRows]
      while (nextRows.length <= row) {
        const blank: Record<string, unknown> = {}
        for (const c of columnsMeta) {
          blank[c.name] = c.type === "number" ? 0 : ""
        }
        nextRows.push(blank)
      }
      nextRows[row] = { ...nextRows[row]!, [col]: coerced }
      updateLocalRows(nextRows)
    }
    setEditingCell(null)
  }

  const handleRenameColumn = (oldName: string, nextNameRaw: string) => {
    const nextName = nextNameRaw.trim()
    setRenamingCol(null)
    if (!nextName || sourceMode !== "local") return
    const currentDisplay = displayColumnName(oldName)
    if (nextName === currentDisplay) return
    if (columnAliasesMap[oldName]) {
      const nextAliases = { ...columnAliasesMap, [oldName]: nextName }
      const valCols = ["value", "value2", "value3"]
      const vIdx = valCols.indexOf(oldName)
      const prevSeriesLabels = Array.isArray(chartData.seriesLabels)
        ? [...(chartData.seriesLabels as string[])]
        : []
      if (vIdx >= 0) prevSeriesLabels[vIdx] = nextName
      patchChartData({
        columnAliases: nextAliases,
        ...(vIdx >= 0 ? { seriesLabels: prevSeriesLabels } : {}),
      })
      return
    }
    if (columnNames.includes(nextName)) return
    const patch = renameChartColumnData(
      chartData,
      schema,
      slotBindings as Record<string, ChartSlotBindingItem[]>,
      oldName,
      nextName,
    )
    patchChartData(patch)
  }

  const handleChangeColumnType = (colName: string, nextType: ColumnDataType) => {
    if (sourceMode !== "local") return
    const nextTypes = { ...columnTypesMap, [colName]: nextType }
    const nextRows = localRows.map((r) => ({
      ...r,
      [colName]: coerceCellByType(r[colName], nextType),
    }))
    updateLocalRows(nextRows, { columnTypes: nextTypes })
  }

  const handleUpdatePublicColumn = (
    colDisplayName: string,
    update: { alias?: string; type?: ColumnDataType },
  ) => {
    if (
      sourceMode !== "public" ||
      disabled ||
      !selectedSource ||
      !selectedPublicTable ||
      !onUpdatePublicTableSchema
    ) {
      return
    }
    const baseSchemas =
      selectedPublicTable.columnSchemas && selectedPublicTable.columnSchemas.length > 0
        ? selectedPublicTable.columnSchemas
        : toTableColumnSchemas(
            selectedPublicTable.columns,
            selectedPublicTable.columnTypes,
            selectedPublicTableDef?.columnSchemas ?? selectedSource.columnSchemas,
          )
    const nextSchemas: DataColumnSchema[] = baseSchemas.map((item) => {
      const orig = item.originalName || item.name
      const currentLabel = item.alias?.trim() || item.name || orig
      if (currentLabel !== colDisplayName && orig !== colDisplayName) return item
      const nextAlias = update.alias?.trim()
      if (nextAlias !== undefined && nextAlias) {
        return {
          ...item,
          name: nextAlias,
          originalName: orig,
          type: update.type ?? item.type,
          ...(nextAlias === orig ? { alias: undefined } : { alias: nextAlias }),
        }
      }
      return {
        ...item,
        type: update.type ?? item.type,
      }
    })
    const nextTypes: Record<string, DataColumnType> = {}
    for (const s of nextSchemas) {
      nextTypes[s.originalName || s.name] = s.type
    }
    onUpdatePublicTableSchema(selectedSource.id, selectedPublicTable.id, nextSchemas, nextTypes)
  }

  const handleDeleteColumn = (colName: string) => {
    if (sourceMode !== "local" || disabled || columnNames.length <= 1) return
    const patch = deleteChartColumnData(
      chartData,
      schema,
      slotBindings as Record<string, ChartSlotBindingItem[]>,
      colName,
    )
    patchChartData(patch)
  }

  const sortCfg = asRecord(chartData.sort) as {
    field?: string
    order?: "none" | "asc" | "desc"
    postFilterEnabled?: boolean
    postFilter?: DataFilterConfig
  }
  const sortPostFilterCfg = asRecord(sortCfg.postFilter) as DataFilterConfig
  const linkageCfg = asRecord(chartData.linkage) as LinkageConfig
  const filterCfg = asRecord(chartData.dataFilter) as DataFilterConfig
  const filterEnabled = Boolean(filterCfg.enabled)
  const carouselEnabled = chartData.tBarRowCarousel === true
  const conditionFields = (
    Array.isArray(chartData.conditionFields) ? chartData.conditionFields : []
  ) as ConditionFieldItem[]

  const otherChartLayers = allLayers.filter((item) => item.id !== layer.id)

  const renderFilterControls = (
    cfg: DataFilterConfig,
    onCommit: (next: DataFilterConfig) => void,
    idPrefix: string,
  ) => (
    <>
      <PropertyRow label="筛选条件" disabled={disabled}>
        <Select
          value={cfg.mode ?? "none"}
          disabled={disabled}
          onValueChange={(mode) =>
            onCommit({
              ...cfg,
              enabled: mode !== "none",
              mode: mode as DataFilterConfig["mode"],
            })
          }
        >
          <SelectTrigger
            size="sm"
            aria-label={idPrefix === "filter" ? "筛选条件" : "排序后筛选条件"}
            className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            <SelectGroup>
              {FILTER_MODE_LABELS.map((m) => (
                <SelectItem key={m.value} value={m.value} className="text-xs">
                  {m.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </PropertyRow>

      {cfg.mode === "rowIndex" ? (
        <PropertyRow label="筛选行号" disabled={disabled}>
          <ValidatedNumberInput
            id={`${idPrefix}-row-index`}
            value={cfg.rowIndex ?? 1}
            min={1}
            max={10000}
            step={1}
            integer
            disabled={disabled}
            ariaLabel="筛选行号"
            onCommit={(rowIndex) => onCommit({ ...cfg, rowIndex })}
          />
        </PropertyRow>
      ) : null}

      {cfg.mode === "limit" ? (
        <>
          <PropertyRow label="筛选起始行号" disabled={disabled}>
            <ValidatedNumberInput
              id={`${idPrefix}-start-row`}
              value={cfg.startRow ?? 1}
              min={1}
              max={10000}
              step={1}
              integer
              disabled={disabled}
              ariaLabel="筛选起始行号"
              onCommit={(startRow) => onCommit({ ...cfg, startRow })}
            />
          </PropertyRow>
          <PropertyRow label="筛选条数" disabled={disabled}>
            <ValidatedNumberInput
              id={`${idPrefix}-limit-count`}
              value={cfg.limitCount ?? 10}
              min={0}
              max={10000}
              step={1}
              integer
              disabled={disabled}
              ariaLabel="筛选条数"
              onCommit={(limitCount) => onCommit({ ...cfg, limitCount })}
            />
          </PropertyRow>
        </>
      ) : null}

      {cfg.mode === "condition" ? (
        <PropertyRow label="数据条件" disabled={disabled}>
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <Select
              value={cfg.conditionId ?? ""}
              disabled={disabled}
              onValueChange={(conditionId) => onCommit({ ...cfg, conditionId })}
            >
              <SelectTrigger
                size="sm"
                className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
              >
                <SelectValue placeholder="请选择..." />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  {dataConditions.map((cond) => (
                    <SelectItem key={cond.id} value={cond.id} className="text-xs">
                      {cond.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {onOpenDataConditionsModal ? (
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                disabled={disabled}
                title="数据条件"
                aria-label="打开数据条件管理"
                onClick={onOpenDataConditionsModal}
                className="size-6 shrink-0 rounded-[2px]"
              >
                <FunnelPlus className="size-3" aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </PropertyRow>
      ) : null}

      {cfg.mode === "direct" ? (
        <>
          <PropertyRow label="数据表" disabled={disabled}>
            <Select
              value={
                cfg.directSourceId
                  ? cfg.directTableId
                    ? `${cfg.directSourceId}:${cfg.directTableId}`
                    : cfg.directSourceId
                  : "$current"
              }
              disabled={disabled}
              onValueChange={(rawVal) => {
                if (rawVal === "$current") {
                  onCommit({ ...cfg, directSourceId: "", directTableId: "" })
                  return
                }
                const colonIdx = rawVal.indexOf(":")
                if (colonIdx > 0) {
                  onCommit({
                    ...cfg,
                    directSourceId: rawVal.slice(0, colonIdx),
                    directTableId: rawVal.slice(colonIdx + 1),
                  })
                } else {
                  onCommit({ ...cfg, directSourceId: rawVal, directTableId: "" })
                }
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label="筛选数据表"
                className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
              >
                <SelectValue placeholder="请选择..." />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  <SelectItem value="$current" className="text-xs">
                    当前组件数据
                  </SelectItem>
                  {dataSources.flatMap((ds) => {
                    const tables = Array.isArray(ds.tables) ? ds.tables : []
                    if (tables.length > 1) {
                      return tables.map((tbl) => (
                        <SelectItem
                          key={`${ds.id}:${tbl.id}`}
                          value={`${ds.id}:${tbl.id}`}
                          className="text-xs"
                        >
                          {ds.name} / {tbl.name}
                        </SelectItem>
                      ))
                    }
                    return [
                      <SelectItem key={ds.id} value={ds.id} className="text-xs">
                        {ds.name}
                      </SelectItem>,
                    ]
                  })}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          <PropertyRow label="字段" disabled={disabled}>
            <Select
              value={cfg.directField || "__none__"}
              disabled={disabled}
              onValueChange={(val) =>
                onCommit({
                  ...cfg,
                  directField: val === "__none__" ? "" : val,
                })
              }
            >
              <SelectTrigger
                size="sm"
                aria-label="直接判断字段"
                className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
              >
                <SelectValue placeholder="请选择..." />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  <SelectItem value="__none__" className="text-xs">
                    请选择...
                  </SelectItem>
                  {(cfg.directSourceId
                    ? inferColumnsMeta(getRowsForSource(cfg.directSourceId, cfg.directTableId || undefined)).columns
                    : columnNames
                  ).map((col) => (
                    <SelectItem key={col} value={col} className="text-xs">
                      {col}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          <PropertyRow label="条件" disabled={disabled}>
            <Select
              value={cfg.directOperator ?? "eq"}
              disabled={disabled}
              onValueChange={(directOperator) => onCommit({ ...cfg, directOperator })}
            >
              <SelectTrigger
                size="sm"
                aria-label="直接判断条件"
                className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  {CONDITION_OPERATORS.map((op) => (
                    <SelectItem key={op.value} value={op.value} className="text-xs">
                      {op.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          {cfg.directOperator !== "empty" && cfg.directOperator !== "notEmpty" ? (
            <PropertyRow label="值" disabled={disabled}>
              <Input
                value={cfg.directValue ?? ""}
                disabled={disabled}
                placeholder="请输入..."
                aria-label="直接判断值"
                onChange={(e) => onCommit({ ...cfg, directValue: e.target.value })}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              />
            </PropertyRow>
          ) : null}
        </>
      ) : null}
    </>
  )

  const handleDragStartField = (event: DragEvent, fieldName: string) => {
    event.dataTransfer.setData("application/x-dt-data-field", fieldName)
    event.dataTransfer.setData("text/plain", fieldName)
    event.dataTransfer.effectAllowed = "copyMove"
  }

  const getRowsForSource = (srcId: string, tblId?: string): Record<string, unknown>[] => {
    const ds = dataSources.find((s) => s.id === srcId)
    if (!ds) return []
    const tables = resolveSourcePreviewTables(ds)
    const table = (tblId ? tables.find((t) => t.id === tblId) : undefined) ?? tables[0]
    return table?.rows ?? []
  }

  const visiblePublicColumns = publicSearchKeyword
    ? columnsMeta.filter((col) => col.name.includes(publicSearchKeyword))
    : columnsMeta

  const computeAutoMappedBindingsPatch = (
    targetRows: Record<string, unknown>[],
  ): Record<string, unknown> => {
    if (targetRows.length === 0 || schema.isBehaviorRaw || schema.slots.length === 0) return {}
    const meta = inferColumnsMeta(targetRows)
    const cols = meta.columns
    if (cols.length === 0) return {}
    const nonNumCols = cols.filter((c) => meta.columnTypes[c] !== "number")
    const numColsRaw = cols.filter((c) => meta.columnTypes[c] === "number")
    const nonPkNumCols = numColsRaw.filter((c) => !/^_?id$/i.test(c))
    const numCols = nonPkNumCols.length > 0 ? nonPkNumCols : numColsRaw
    let needsRemap = false
    const nextBindings: Record<string, SlotBindingItem[]> = {}
    let usedNum = 0
    let usedNonNum = 0
    for (const slot of schema.slots) {
      const cur = slotBindings[slot.key] ?? []
      const validCur = cur.filter((b) => cols.includes(b.field))
      if (validCur.length > 0) {
        nextBindings[slot.key] = validCur
        continue
      }
      if (cur.length === 0 && !slot.required) {
        nextBindings[slot.key] = []
        continue
      }
      needsRemap = true
      if (!slot.numeric) {
        const pool = nonNumCols.length > 0 ? nonNumCols : cols
        const preferred =
          usedNonNum === 0
            ? ["name", "category", "分类", "label", "title"].find((k) => cols.includes(k))
            : undefined
        const picked = preferred ?? pool[usedNonNum] ?? pool[usedNonNum % pool.length]
        usedNonNum += 1
        nextBindings[slot.key] = picked ? [{ field: picked, aggregation: "none" }] : []
      } else if (slot.key === "value" && slot.multi) {
        const pool =
          numCols.length > 0 ? numCols : cols.filter((c) => c !== nextBindings.name?.[0]?.field)
        const picks = pool.slice(0, 2)
        nextBindings[slot.key] = picks.map((f) => ({ field: f, aggregation: "sum" }))
      } else {
        const pool =
          numCols.length > 0 ? numCols : cols.filter((c) => c !== nextBindings.name?.[0]?.field)
        const picked = pool[usedNum] ?? pool[0]
        usedNum += 1
        nextBindings[slot.key] = picked ? [{ field: picked, aggregation: "sum" }] : []
      }
    }
    return needsRemap
      ? buildChartBindingsPatch(
          chartData,
          schema,
          nextBindings as Record<string, ChartSlotBindingItem[]>,
        )
      : {}
  }

  const switchSourceMode = (nextMode: "public" | "local") => {
    if (disabled || nextMode === sourceMode) return
    if (nextMode === "public") {
      const firstId =
        (typeof chartData.publicSourceId === "string" && chartData.publicSourceId) ||
        dataSources[0]?.id ||
        ""
      const preservedTableId =
        firstId && firstId === chartData.publicSourceId && typeof chartData.publicTableId === "string"
          ? chartData.publicTableId
          : ""
      const autoPatch = firstId ? computeAutoMappedBindingsPatch(getRowsForSource(firstId)) : {}
      patchChartData({
        sourceMode: "public",
        dataSourceMode: "public",
        ...(firstId ? { publicSourceId: firstId } : {}),
        ...(preservedTableId ? { publicTableId: preservedTableId } : {}),
        ...autoPatch,
      })
    } else {
      const autoPatch = computeAutoMappedBindingsPatch(localRows)
      patchChartData({ sourceMode: "local", dataSourceMode: "local", ...autoPatch })
    }
  }

  const displayRowCount = Math.max(MIN_DISPLAY_ROWS, activeRows.length)
  const fieldSectionTitle = schema.sectionTitle ?? "字段设置"
  const supportsSort = schema.supportsSort !== false
  const axisValueField =
    typeof chartData.axisValueField === "string" && chartData.axisValueField
      ? chartData.axisValueField
      : "__auto__"
  const linkageDisabled = disabled || linkageLocked
  const conditionDisabled = disabled || conditionLocked

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background text-xs">
      {/* 上半区：严格 1:1 山海鲸数据配置（字段设置/基本设置/数据字段、按组件类型控制排序、数据联动、数据筛选、数据条件字段） */}
      <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto overflow-x-hidden bg-background">
        {/* 1. 字段设置 / 基本设置 / 数据字段 */}
        <InspectorSection
          title={fieldSectionTitle}
          open={openSections.fields ?? true}
          onOpenChange={(open) => toggleSection("fields", open)}
          onReset={() => {
            const resetPatch = computeAutoMappedBindingsPatch(activeRows)
            if (Object.keys(resetPatch).length > 0) {
              patchChartData({ ...resetPatch, axisValueField: undefined })
            } else {
              const cleared: Record<string, SlotBindingItem[]> = {}
              for (const s of schema.slots) {
                cleared[s.key] =
                  s.defaultColumn && columnNames.includes(s.defaultColumn)
                    ? [{ field: s.defaultColumn, aggregation: s.numeric ? "sum" : "none" }]
                    : []
              }
              commitSlotBindings(cleared)
            }
          }}
        >
          <div className="panel-body">
            {schema.slots.map((slot) => {
              const bindings = slotBindings[slot.key] ?? []
              const isDragOver = dragOverSlotKey === slot.key
              const isMissing = slot.required && bindings.length === 0
              const unboundCols = columnNames.filter(
                (col) => !bindings.some((b) => b.field === col),
              )
              return (
                <div
                  key={slot.key}
                  aria-label={`${slot.label}字段槽位`}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDragOverSlotKey(slot.key)
                  }}
                  onDragLeave={() => setDragOverSlotKey(null)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setDragOverSlotKey(null)
                    const droppedField = e.dataTransfer.getData("text/plain")
                    if (droppedField) assignFieldToSlot(slot.key, droppedField)
                  }}
                  className="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-x-2 py-0.5"
                >
                  <span className="truncate pt-1.5 text-[11px] text-muted-foreground">
                    {slot.label}
                  </span>
                  <div
                    className={cn(
                      "flex min-w-0 flex-col gap-1 rounded-[2px] transition-colors",
                      isDragOver && "ring-1 ring-primary",
                    )}
                  >
                    {bindings.map((binding, idx) => {
                      const label = binding.alias || displayColumnName(binding.field)
                      const aggValue = binding.aggregation ?? "sum"
                      const aggLabel =
                        AGGREGATION_LABELS.find((a) => a.value === aggValue)?.label ?? "总和"
                      return (
                        <div
                          key={`${slot.key}-${binding.field}-${idx}`}
                          className="flex h-7 items-center gap-1 rounded-[2px] border border-input bg-background px-2 text-[11px] text-foreground"
                        >
                          <span className="min-w-0 flex-1 truncate" title={label}>
                            {label}
                          </span>
                          {slot.numeric ? (
                            <Select
                              value={aggValue}
                              disabled={disabled}
                              onValueChange={(agg) =>
                                updateSlotBinding(slot.key, idx, {
                                  aggregation: agg as AggregationMode,
                                })
                              }
                            >
                              <SelectTrigger
                                size="sm"
                                aria-label={`${label}聚合方式`}
                                title={aggLabel}
                                className="h-5 w-auto gap-0 border-0 bg-transparent px-0.5 text-[10px] text-muted-foreground shadow-none hover:text-foreground focus-visible:ring-0 data-[size=sm]:h-5"
                              >
                                <span className="sr-only">{aggLabel}</span>
                              </SelectTrigger>
                              <SelectContent position="popper" align="end">
                                <SelectGroup>
                                  {AGGREGATION_LABELS.map((opt) => (
                                    <SelectItem
                                      key={opt.value}
                                      value={opt.value}
                                      className="text-xs"
                                    >
                                      {opt.label}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                          ) : null}
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`移除${label}`}
                            onClick={() => removeFieldFromSlot(slot.key, idx)}
                            className="inline-flex size-4 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground hover:text-foreground"
                          >
                            <X className="size-3" aria-hidden="true" />
                          </button>
                        </div>
                      )
                    })}

                    {bindings.length === 0 || (slot.multi && unboundCols.length > 0) ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            disabled={disabled || columnNames.length === 0}
                            className={cn(
                              "flex h-7 w-full items-center justify-between rounded-[2px] border px-2 text-left text-[11px] transition-colors",
                              isMissing
                                ? "border-amber-500/70 bg-amber-500/5 text-amber-400"
                                : "border-input bg-background text-muted-foreground hover:border-ring",
                            )}
                          >
                            <span className="truncate">拖入数据字段</span>
                          </button>
                        </DropdownMenuTrigger>
                        {unboundCols.length > 0 ? (
                          <DropdownMenuContent align="end" className="w-40">
                            <DropdownMenuGroup>
                              {unboundCols.map((col) => (
                                <DropdownMenuItem
                                  key={col}
                                  onSelect={() => assignFieldToSlot(slot.key, col)}
                                  className="text-xs"
                                >
                                  {displayColumnName(col)}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuGroup>
                          </DropdownMenuContent>
                        ) : null}
                      </DropdownMenu>
                    ) : null}
                  </div>
                </div>
              )
            })}
            {schema.supportsValueFieldSelect ? (
              <PropertyRow label="字段值" disabled={disabled}>
                <Select
                  value={axisValueField}
                  disabled={disabled}
                  onValueChange={(val) => {
                    const nextVal = val === "__auto__" ? undefined : val
                    const prevChart = asRecord(chartData.chart)
                    const isSummary =
                      val === "sum" || val === "avg" || val === "max" || val === "min" || val === "first"
                    patchChartData({
                      axisValueField: nextVal,
                      ...(chart.kind === "gauge" && isSummary
                        ? { chart: { ...prevChart, gaugeSummary: val } }
                        : {}),
                    })
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="字段值"
                    className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="end">
                    <SelectGroup>
                      <SelectItem value="__auto__" className="text-xs">
                        自动 (首行)
                      </SelectItem>
                      <SelectItem value="sum" className="text-xs">
                        总和
                      </SelectItem>
                      <SelectItem value="avg" className="text-xs">
                        平均值
                      </SelectItem>
                      <SelectItem value="max" className="text-xs">
                        最大值
                      </SelectItem>
                      <SelectItem value="min" className="text-xs">
                        最小值
                      </SelectItem>
                      {activeRows
                        .map((r, idx) => {
                          const rowLabel = formatCellValue(r.name ?? r.f_1 ?? "").trim()
                          return rowLabel ? { value: `row:${idx}`, label: rowLabel } : null
                        })
                        .filter((item): item is { value: string; label: string } => item !== null)
                        .slice(0, 20)
                        .map((item) => (
                          <SelectItem key={item.value} value={item.value} className="text-xs">
                            {item.label}
                          </SelectItem>
                        ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </PropertyRow>
            ) : null}
          </div>
        </InspectorSection>

        {/* 2. 排序（严格按山海鲸组件定义展示/隐藏） */}
        {supportsSort ? (
        <InspectorSection
          title="排序"
          open={openSections.sort ?? false}
          onOpenChange={(open) => toggleSection("sort", open)}
          onReset={() =>
            patchChartData(
              buildChartSortPatch(
                slotBindings as Record<string, ChartSlotBindingItem[]>,
                columnNames[0],
                "none",
                { postFilterEnabled: false, postFilter: { enabled: false, mode: "none" } },
              ),
            )
          }
        >
          <div className="panel-body">
            <PropertyRow label="排序方式" disabled={disabled}>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={sortCfg.order ?? "none"}
                disabled={disabled}
                className="flex-1"
                onValueChange={(value) => {
                  if (!value) return
                  const nextOrder = value as "none" | "asc" | "desc"
                  patchChartData(
                    buildChartSortPatch(
                      slotBindings as Record<string, ChartSlotBindingItem[]>,
                      sortCfg.field ?? columnNames[0],
                      nextOrder,
                      nextOrder === "none"
                        ? { postFilterEnabled: false, postFilter: { enabled: false, mode: "none" } }
                        : {
                            postFilterEnabled: sortCfg.postFilterEnabled,
                            postFilter: sortCfg.postFilter,
                          },
                    ),
                  )
                }}
              >
                <ToggleGroupItem value="none" className="h-6 flex-1 px-1 text-[11px]">
                  不排序
                </ToggleGroupItem>
                <ToggleGroupItem value="asc" className="h-6 flex-1 px-1 text-[11px]">
                  从小到大
                </ToggleGroupItem>
                <ToggleGroupItem value="desc" className="h-6 flex-1 px-1 text-[11px]">
                  从大到小
                </ToggleGroupItem>
              </ToggleGroup>
            </PropertyRow>
            {sortCfg.order && sortCfg.order !== "none" ? (
              <>
                <PropertyRow label="排序对象" disabled={disabled}>
                  <Select
                    value={sortCfg.field ?? columnNames[0] ?? ""}
                    disabled={disabled || columnNames.length === 0}
                    onValueChange={(field) =>
                      patchChartData(
                        buildChartSortPatch(
                          slotBindings as Record<string, ChartSlotBindingItem[]>,
                          field,
                          sortCfg.order ?? "none",
                          {
                            postFilterEnabled: sortCfg.postFilterEnabled,
                            postFilter: sortCfg.postFilter,
                          },
                        ),
                      )
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="排序对象"
                      className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue placeholder="请选择..." />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        {columnNames.map((col) => (
                          <SelectItem key={col} value={col} className="text-xs">
                            {displayColumnName(col)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </PropertyRow>
                <PropertyRow label="排序后数据筛选" switchRow disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={sortCfg.postFilterEnabled === true}
                    disabled={disabled}
                    aria-label="排序后数据筛选"
                    onCheckedChange={(checked) =>
                      patchChartData(
                        buildChartSortPatch(
                          slotBindings as Record<string, ChartSlotBindingItem[]>,
                          sortCfg.field ?? columnNames[0],
                          sortCfg.order ?? "asc",
                          {
                            postFilterEnabled: checked,
                            postFilter: checked
                              ? { ...sortPostFilterCfg, enabled: true, mode: sortPostFilterCfg.mode ?? "none" }
                              : { ...sortPostFilterCfg, enabled: false },
                          },
                        ),
                      )
                    }
                  />
                </PropertyRow>
                {sortCfg.postFilterEnabled === true ? (
                  <SubGroup title="数据筛选" defaultOpen>
                    {renderFilterControls(
                      sortPostFilterCfg,
                      (nextPostFilter) =>
                        patchChartData(
                          buildChartSortPatch(
                            slotBindings as Record<string, ChartSlotBindingItem[]>,
                            sortCfg.field ?? columnNames[0],
                            sortCfg.order ?? "asc",
                            {
                              postFilterEnabled: true,
                              postFilter: nextPostFilter,
                            },
                          ),
                        ),
                      "sort-post-filter",
                    )}
                  </SubGroup>
                ) : null}
              </>
            ) : null}
          </div>
        </InspectorSection>
        ) : null}

        {/* 3. 数据联动 */}
        <InspectorSection
          title="数据联动"
          open={openSections.linkage ?? false}
          onOpenChange={(open) => toggleSection("linkage", open)}
          locked={linkageLocked}
          onToggleLock={() => setLinkageLocked((v) => !v)}
          onReset={() => patchChartData({ linkage: {} })}
        >
          <div className={cn("panel-body", linkageDisabled && "pointer-events-none opacity-60")}>
            <PropertyRow label="联动其他组件" switchRow disabled={linkageDisabled}>
              <Switch
                size="sm"
                checked={Boolean(linkageCfg.broadcastEnabled)}
                disabled={linkageDisabled}
                aria-label="联动其他组件"
                onCheckedChange={(broadcastEnabled) =>
                  patchChartData({ linkage: { ...linkageCfg, broadcastEnabled } })
                }
              />
            </PropertyRow>
            <PropertyRow label="受其他组件联动" switchRow disabled={linkageDisabled}>
              <Switch
                size="sm"
                checked={Boolean(linkageCfg.receiveEnabled)}
                disabled={linkageDisabled}
                aria-label="受其他组件联动"
                onCheckedChange={(receiveEnabled) =>
                  patchChartData({ linkage: { ...linkageCfg, receiveEnabled } })
                }
              />
            </PropertyRow>
            {(() => {
              const hasAnyLinkage = Boolean(linkageCfg.broadcastEnabled || linkageCfg.receiveEnabled)
              if (!hasAnyLinkage) return null
              const linkageAdvanced = Boolean(
                linkageCfg.advancedEnabled ??
                  ((linkageCfg.broadcastMode && linkageCfg.broadcastMode !== "all") ||
                    (linkageCfg.receiveMode && linkageCfg.receiveMode !== "all") ||
                    (linkageCfg.broadcastTargetIds?.length ?? 0) > 0 ||
                    (linkageCfg.receiveSourceIds?.length ?? 0) > 0),
              )
              const availableDirs: ("broadcast" | "receive")[] = [
                ...(linkageCfg.broadcastEnabled ? (["broadcast"] as const) : []),
                ...(linkageCfg.receiveEnabled ? (["receive"] as const) : []),
              ]
              const activeDir: "broadcast" | "receive" = availableDirs.includes(linkageTargetTab)
                ? linkageTargetTab
                : (availableDirs[0] ?? "broadcast")
              const activeMode: "exclude" | "include" =
                activeDir === "broadcast"
                  ? (linkageCfg.broadcastMode === "include" ? "include" : "exclude")
                  : (linkageCfg.receiveMode === "include" ? "include" : "exclude")
              const activeIds =
                activeDir === "broadcast"
                  ? (linkageCfg.broadcastTargetIds ?? [])
                  : (linkageCfg.receiveSourceIds ?? [])
              return (
                <>
                  <PropertyRow label="高级设置" switchRow disabled={linkageDisabled}>
                    <div className="ml-auto">
                      <Switch
                        size="sm"
                        checked={linkageAdvanced}
                        disabled={linkageDisabled}
                        aria-label="数据联动高级设置"
                        onCheckedChange={(checked) => {
                          if (checked) {
                            patchChartData({
                              linkage: {
                                ...linkageCfg,
                                advancedEnabled: true,
                                ...(linkageCfg.broadcastEnabled && (!linkageCfg.broadcastMode || linkageCfg.broadcastMode === "all")
                                  ? { broadcastMode: "exclude" }
                                  : {}),
                                ...(linkageCfg.receiveEnabled && (!linkageCfg.receiveMode || linkageCfg.receiveMode === "all")
                                  ? { receiveMode: "exclude" }
                                  : {}),
                              },
                            })
                          } else {
                            patchChartData({
                              linkage: {
                                ...linkageCfg,
                                advancedEnabled: false,
                                broadcastMode: "all",
                                broadcastTargetIds: [],
                                receiveMode: "all",
                                receiveSourceIds: [],
                              },
                            })
                          }
                        }}
                      />
                    </div>
                  </PropertyRow>
                  {linkageAdvanced ? (
                    <SubGroup title="联动组件选择" defaultOpen>
                      <div className="mb-1 flex items-center gap-1 border-b border-border pb-1">
                        {availableDirs.map((dir) => {
                          const isActive = activeDir === dir
                          return (
                            <button
                              key={dir}
                              type="button"
                              disabled={linkageDisabled}
                              aria-pressed={isActive}
                              onClick={() => setLinkageTargetTab(dir)}
                              className={cn(
                                "rounded-[2px] px-1.5 py-0.5 text-[11px] transition-colors",
                                isActive
                                  ? "bg-primary/15 font-medium text-primary"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {dir === "broadcast" ? "联动其他组件" : "受其他组件联动"}
                            </button>
                          )
                        })}
                      </div>
                      <PropertyRow label="选择模式" disabled={linkageDisabled}>
                        <fieldset
                          aria-label="联动选择模式"
                          className="m-0 grid h-6 min-w-0 flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-[#383b42] bg-[#161719] p-0"
                        >
                          {(
                            [
                              ["exclude", "黑名单模式"],
                              ["include", "白名单模式"],
                            ] as const
                          ).map(([modeVal, modeLabel]) => {
                            const active = activeMode === modeVal
                            return (
                              <button
                                key={modeVal}
                                type="button"
                                disabled={linkageDisabled}
                                aria-pressed={active}
                                onClick={() =>
                                  patchChartData({
                                    linkage: {
                                      ...linkageCfg,
                                      advancedEnabled: true,
                                      ...(activeDir === "broadcast"
                                        ? { broadcastMode: modeVal, broadcastTargetIds: activeIds }
                                        : { receiveMode: modeVal, receiveSourceIds: activeIds }),
                                    },
                                  })
                                }
                                className={cn(
                                  "flex items-center justify-center text-[11px] transition-colors",
                                  active
                                    ? "bg-[#0e88ff] font-medium text-white"
                                    : "text-[#c7cbd1] hover:bg-[#26282e]",
                                )}
                              >
                                {modeLabel}
                              </button>
                            )
                          })}
                        </fieldset>
                      </PropertyRow>
                      <PropertyRow label="组件名单" disabled={linkageDisabled}>
                        <Popover>
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              disabled={linkageDisabled}
                              aria-label="联动组件名单"
                              className="flex h-6 min-w-0 flex-1 items-center justify-between rounded-[2px] border border-[#383b42] bg-[#161719] px-2 text-xs text-foreground"
                            >
                              <span className="truncate">
                                {activeIds.length > 0
                                  ? `已选 ${activeIds.length} 个组件`
                                  : "请选择..."}
                              </span>
                              <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                            </button>
                          </PopoverTrigger>
                          <PopoverContent align="end" className="w-52 p-1.5">
                            {otherChartLayers.length === 0 ? (
                              <p className="px-2 py-2 text-center text-[11px] text-muted-foreground">
                                当前看板暂无其他组件
                              </p>
                            ) : (
                              <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                                {otherChartLayers.map((target) => {
                                  const selected = activeIds.includes(target.id)
                                  return (
                                    <label
                                      key={target.id}
                                      className="flex cursor-pointer items-center gap-1.5 rounded-[2px] px-1.5 py-1 text-xs text-foreground hover:bg-secondary"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={selected}
                                        disabled={linkageDisabled}
                                        onChange={(e) => {
                                          const nextIds = e.target.checked
                                            ? [...activeIds, target.id]
                                            : activeIds.filter((id) => id !== target.id)
                                          patchChartData({
                                            linkage: {
                                              ...linkageCfg,
                                              advancedEnabled: true,
                                              ...(activeDir === "broadcast"
                                                ? { broadcastMode: activeMode, broadcastTargetIds: nextIds }
                                                : { receiveMode: activeMode, receiveSourceIds: nextIds }),
                                            },
                                          })
                                        }}
                                      />
                                      <span className="truncate">{target.name ?? target.id}</span>
                                    </label>
                                  )
                                })}
                              </div>
                            )}
                          </PopoverContent>
                        </Popover>
                      </PropertyRow>
                      <PropertyRow label="字段匹配" disabled={linkageDisabled}>
                        <Select
                          value={
                            linkageCfg.matchMode === "auto" ||
                            linkageCfg.matchMode === "sameSource" ||
                            linkageCfg.matchMode === "crossSource"
                              ? linkageCfg.matchMode
                              : "auto"
                          }
                          disabled={linkageDisabled}
                          onValueChange={(v) =>
                            patchChartData({
                              linkage: {
                                ...linkageCfg,
                                advancedEnabled: true,
                                matchMode: v as "auto" | "sameSource" | "crossSource",
                              },
                            })
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label="联动字段匹配模式"
                            className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              <SelectItem value="auto" className="text-xs">自动（优先同源）</SelectItem>
                              <SelectItem value="sameSource" className="text-xs">仅同数据源匹配</SelectItem>
                              <SelectItem value="crossSource" className="text-xs">跨源同名字段匹配</SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </PropertyRow>
                    </SubGroup>
                  ) : null}
                  <p className="px-0.5 text-[10px] leading-snug text-muted-foreground">
                    数据联动会按点击项筛选目标组件的数据行；若仅需同步高亮选中态请使用下方「选中传递」。
                  </p>
                </>
              )
            })()}
          </div>
        </InspectorSection>

        {/* 3b. 选中传递 (DEF-LINK-01) */}
        <InspectorSection
          title="选中传递"
          open={openSections.selectionPass ?? false}
          onOpenChange={(open) => toggleSection("selectionPass", open)}
          onReset={() => patchChartData({ selectionPass: {} })}
        >
          {(() => {
            const rawSelPass = chartData.selectionPass
            const selPass = (
              rawSelPass && typeof rawSelPass === "object" && !Array.isArray(rawSelPass)
                ? rawSelPass
                : {}
            ) as Record<string, unknown>
            const selOut = Boolean(selPass.selectionOut ?? selPass.enabled)
            const selIn = Boolean(selPass.selectionIn ?? selPass.enabled)
            const selMode = (typeof selPass.mode === "string" ? selPass.mode : "all") as "all" | "include" | "exclude"
            const selElements = Array.isArray(selPass.elements)
              ? selPass.elements.filter((id): id is string => typeof id === "string")
              : []
            const selParam = typeof selPass.paramName === "string" ? selPass.paramName : ""
            const selField = typeof selPass.field === "string" ? selPass.field : ""
            const selHighlight =
              (typeof layer.widgetConfig?.selectionHighlightColor === "string" &&
                layer.widgetConfig.selectionHighlightColor.trim()) ||
              (typeof selPass.highlightColor === "string" && selPass.highlightColor.trim()) ||
              ""
            const patchSelPass = (patch: Record<string, unknown>) =>
              patchChartData({
                selectionPass: {
                  ...selPass,
                  ...patch,
                },
              })
            return (
              <div className="panel-body">
                <p className="px-0.5 text-[10px] leading-snug text-muted-foreground">
                  仅同步目标组件的高亮/激活态（不删减数据行），点击已选中项可撤回。
                </p>
                <PropertyRow label="传递选中给其他组件" switchRow disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={selOut}
                    disabled={disabled}
                    aria-label="传递选中给其他组件"
                    onCheckedChange={(checked) => patchSelPass({ selectionOut: checked, enabled: checked || selIn })}
                  />
                </PropertyRow>
                <PropertyRow label="接收其他组件选中" switchRow disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={selIn}
                    disabled={disabled}
                    aria-label="接收其他组件选中"
                    onCheckedChange={(checked) => patchSelPass({ selectionIn: checked, enabled: selOut || checked })}
                  />
                </PropertyRow>
                {(selOut || selIn) && (
                  <>
                    <PropertyRow label="传递模式" disabled={disabled}>
                      <Select
                        value={selMode}
                        disabled={disabled}
                        onValueChange={(v) => patchSelPass({ mode: v })}
                      >
                        <SelectTrigger size="sm" aria-label="选中传递模式" className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="all" className="text-xs">全部组件</SelectItem>
                            <SelectItem value="include" className="text-xs">白名单模式</SelectItem>
                            <SelectItem value="exclude" className="text-xs">黑名单模式</SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </PropertyRow>
                    {selMode !== "all" && (
                      <PropertyRow label="组件名单" disabled={disabled}>
                        <Popover>
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              disabled={disabled}
                              aria-label="选中传递组件名单"
                              className="flex h-6 min-w-0 flex-1 items-center justify-between rounded-[2px] border border-[#383b42] bg-[#161719] px-2 text-xs text-foreground"
                            >
                              <span className="truncate">
                                {selElements.length > 0 ? `已选 ${selElements.length} 个组件` : "请选择..."}
                              </span>
                              <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                            </button>
                          </PopoverTrigger>
                          <PopoverContent align="end" className="w-52 p-1.5">
                            <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                              {otherChartLayers.map((target) => {
                                const checked = selElements.includes(target.id)
                                return (
                                  <label key={target.id} className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-xs hover:bg-muted">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={(e) => {
                                        const next = e.target.checked
                                          ? [...selElements, target.id]
                                          : selElements.filter((id) => id !== target.id)
                                        patchSelPass({ elements: next })
                                      }}
                                    />
                                    <span className="truncate">{target.name ?? target.id}</span>
                                  </label>
                                )
                              })}
                            </div>
                          </PopoverContent>
                        </Popover>
                      </PropertyRow>
                    )}
                    <PropertyRow label="选中字段" disabled={disabled}>
                      <Input
                        value={selField}
                        disabled={disabled}
                        aria-label="选中传递字段"
                        placeholder="如 name"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                        onChange={(e) => patchSelPass({ field: e.target.value })}
                      />
                    </PropertyRow>
                    <PropertyRow label="写入参数" disabled={disabled}>
                      <Input
                        value={selParam}
                        disabled={disabled}
                        aria-label="选中传递参数名"
                        placeholder="可选项目参数名"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                        onChange={(e) => patchSelPass({ paramName: e.target.value })}
                      />
                    </PropertyRow>
                    {selIn && (
                      <ColorPickerRow
                        id={`chart-sel-highlight-${layer.id}`}
                        label="高亮颜色"
                        value={selHighlight || DEFAULT_SELECTION_HIGHLIGHT_COLOR}
                        fallbackHex={DEFAULT_SELECTION_HIGHLIGHT_COLOR}
                        disabled={disabled}
                        canReset={Boolean(selHighlight)}
                        onChange={(hex) =>
                          onUpdateLayer(layer.id, buildSelectionHighlightColorPatch(layer, hex))
                        }
                        onReset={() =>
                          onUpdateLayer(layer.id, buildSelectionHighlightColorPatch(layer, undefined))
                        }
                      />
                    )}
                  </>
                )}
              </div>
            )
          })()}
        </InspectorSection>

        {/* 4. 数据筛选 */}
        <InspectorSection
          title="数据筛选"
          open={openSections.filter ?? false}
          onOpenChange={(open) => toggleSection("filter", open)}
          dimmed={!filterEnabled}
          switchControl={{
            checked: filterEnabled,
            disabled,
            ariaLabel: "数据筛选开关",
            onCheckedChange: (enabled) => {
              patchChartData({
                dataFilter: {
                  ...filterCfg,
                  enabled,
                  mode: enabled ? (filterCfg.mode && filterCfg.mode !== "none" ? filterCfg.mode : "limit") : "none",
                },
              })
              if (enabled) toggleSection("filter", true)
            },
          }}
          onReset={() =>
            patchChartData({
              dataFilter: { enabled: false, mode: "none" },
            })
          }
        >
          <div className="panel-body">
            {renderFilterControls(
              filterCfg,
              (nextFilter) => patchChartData({ dataFilter: nextFilter }),
              "filter",
            )}
          </div>
        </InspectorSection>

        {/* 5. 数据条件字段 */}
        <InspectorSection
          title="数据条件字段"
          open={openSections.conditionFields ?? false}
          onOpenChange={(open) => toggleSection("conditionFields", open)}
          locked={conditionLocked}
          onToggleLock={() => setConditionLocked((v) => !v)}
          onReset={() => patchChartData({ conditionFields: [] })}
        >
          <div className={cn("panel-body", conditionDisabled && "pointer-events-none opacity-60")}>
            <div
              onDragOver={(e) => {
                if (conditionDisabled) return
                e.preventDefault()
                setDragOverSlotKey("__condition__")
              }}
              onDragLeave={() => setDragOverSlotKey(null)}
              onDrop={(e) => {
                e.preventDefault()
                setDragOverSlotKey(null)
                const droppedField = e.dataTransfer.getData("text/plain")
                if (!droppedField || conditionDisabled) return
                // DEF-CHART-04: preserve raw column name so condition evaluation resolves it reliably.
                const rawName = droppedField.trim()
                const name = columnsMeta.some((c) => c.name === rawName)
                  ? rawName
                  : displayColumnName(rawName)
                if (conditionFields.some((cf) => cf.name === name)) return
                patchChartData({
                  conditionFields: [
                    ...conditionFields,
                    {
                      id: `cf_${Date.now()}`,
                      name,
                      conditionId: dataConditions[0]?.id ?? "",
                    },
                  ],
                })
              }}
              className="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-x-2 py-0.5"
            >
              <span className="truncate pt-1.5 text-[11px] text-muted-foreground">
                数据条件字段
              </span>
              <div
                className={cn(
                  "flex min-w-0 flex-col gap-1 rounded-[2px]",
                  dragOverSlotKey === "__condition__" && "ring-1 ring-primary",
                )}
              >
                {conditionFields.map((cf, idx) => (
                  <div
                    key={cf.id}
                    className="flex h-7 items-center gap-1 rounded-[2px] border border-input bg-background px-2 text-[11px] text-foreground"
                  >
                    <span className="min-w-0 flex-1 truncate">{cf.name}</span>
                    {dataConditions.length > 0 ? (
                      <Select
                        value={cf.conditionId ?? ""}
                        disabled={conditionDisabled}
                        onValueChange={(conditionId) =>
                          patchChartData({
                            conditionFields: conditionFields.map((item, i) =>
                              i === idx ? { ...item, conditionId } : item,
                            ),
                          })
                        }
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={`选择${cf.name}的数据条件`}
                          className="h-5 w-auto gap-0 border-0 bg-transparent px-0.5 text-[10px] text-muted-foreground shadow-none data-[size=sm]:h-5"
                        >
                          <ChevronDown className="size-3" aria-hidden="true" />
                        </SelectTrigger>
                        <SelectContent position="popper" align="end">
                          <SelectGroup>
                            {dataConditions.map((cond) => (
                              <SelectItem key={cond.id} value={cond.id} className="text-xs">
                                {cond.name}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    ) : null}
                    <button
                      type="button"
                      disabled={conditionDisabled}
                      aria-label={`移除条件字段${cf.name}`}
                      onClick={() =>
                        patchChartData({
                          conditionFields: conditionFields.filter((_, i) => i !== idx),
                        })
                      }
                      className="inline-flex size-4 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                ))}

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      disabled={conditionDisabled}
                      className="flex h-7 w-full items-center justify-between rounded-[2px] border border-input bg-background px-2 text-left text-[11px] text-muted-foreground hover:border-ring"
                    >
                      <span className="truncate">拖入数据字段</span>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    <DropdownMenuGroup>
                      {columnNames.map((col) => (
                        <DropdownMenuItem
                          key={col}
                          className="text-xs"
                          onSelect={() => {
                            const name = displayColumnName(col)
                            if (conditionFields.some((cf) => cf.name === name)) return
                            patchChartData({
                              conditionFields: [
                                ...conditionFields,
                                {
                                  id: `cf_${Date.now()}`,
                                  name,
                                  conditionId: dataConditions[0]?.id ?? "",
                                },
                              ],
                            })
                          }}
                        >
                          {displayColumnName(col)}
                        </DropdownMenuItem>
                      ))}
                      {onOpenDataConditionsModal ? (
                        <DropdownMenuItem
                          className="text-xs text-primary"
                          onSelect={onOpenDataConditionsModal}
                        >
                          <SlidersHorizontal className="mr-1.5 size-3" aria-hidden="true" />
                          管理数据条件…
                        </DropdownMenuItem>
                      ) : null}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </div>
        </InspectorSection>
      </div>

      {/* 下半区固定分栏：1:1 山海鲸「看板公共数据 | 组件自有数据」+ 逐条轮播 + 表格 */}
      <div className="flex h-[46%] min-h-[216px] shrink-0 flex-col border-t border-border bg-card">
        <div
          role="tablist"
          aria-label="数据来源切换"
          className="flex h-8 shrink-0 items-stretch gap-4 border-b border-border px-2.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sourceMode === "public"}
            disabled={disabled}
            onClick={() => switchSourceMode("public")}
            className={cn(
              "relative flex items-center text-[11px] transition-colors focus-visible:outline-none",
              sourceMode === "public"
                ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#1677ff]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            看板公共数据
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sourceMode === "local"}
            disabled={disabled}
            onClick={() => switchSourceMode("local")}
            className={cn(
              "relative flex items-center text-[11px] transition-colors focus-visible:outline-none",
              sourceMode === "local"
                ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#1677ff]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            组件自有数据
          </button>
        </div>

        {sourceMode === "public" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            {dataSources.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => onOpenDataSourceModal?.("add")}
                  className="h-7 gap-1 rounded-[2px] text-xs text-muted-foreground hover:text-foreground"
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  添加数据
                </Button>
              </div>
            ) : (
              <>
                <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-2 py-1.5">
                  <Select
                    value={selectedSource?.id ?? "__none__"}
                    disabled={disabled}
                    onValueChange={(value) => {
                      if (value !== "__none__") {
                        const autoPatch = computeAutoMappedBindingsPatch(getRowsForSource(value))
                        patchChartData({
                          sourceMode: "public",
                          dataSourceMode: "public",
                          publicSourceId: value,
                          publicTableId: undefined,
                          ...autoPatch,
                        })
                      }
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="选择公共数据源"
                      className="h-6 min-w-0 flex-1 rounded-[2px] text-[11px] data-[size=sm]:h-6"
                    >
                      <SelectValue placeholder="选择数据源" />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        {dataSources.map((ds) => (
                          <SelectItem key={ds.id} value={ds.id} className="text-xs">
                            {ds.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  {publicTables.length > 1 ? (
                    <Select
                      value={selectedTableId}
                      disabled={disabled}
                      onValueChange={(value) => {
                        const targetSrcId = selectedSource?.id ?? ""
                        const autoPatch = targetSrcId
                          ? computeAutoMappedBindingsPatch(getRowsForSource(targetSrcId, value))
                          : {}
                        patchChartData({ publicTableId: value, ...autoPatch })
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        className="h-6 w-24 rounded-[2px] text-[11px] data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          {publicTables.map((t) => (
                            <SelectItem key={t.id} value={t.id} className="text-xs">
                              {t.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label="添加公共数据源"
                    title="添加数据"
                    onClick={() => onOpenDataSourceModal?.("add")}
                  >
                    <Plus className="size-3" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label="编辑数据源"
                    title="添加/编辑数据"
                    onClick={() =>
                      onOpenDataSourceModal?.(selectedSource ? "edit" : "add", selectedSource?.id)
                    }
                  >
                    <Database className="size-3" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label="刷新数据"
                    title="刷新数据"
                    onClick={() => window.dispatchEvent(new CustomEvent("dt:refresh-data"))}
                  >
                    <RefreshCw className="size-3" aria-hidden="true" />
                  </Button>
                </div>

                <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border/60 px-2">
                  <Search className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <input
                    type="text"
                    value={publicSearchKeyword}
                    onChange={(e) => setPublicSearchKeyword(e.target.value)}
                    placeholder="搜索... (区分大小写)"
                    aria-label="搜索公共数据字段"
                    className="h-5 min-w-0 flex-1 bg-transparent text-[11px] text-foreground placeholder:text-muted-foreground outline-none"
                  />
                </div>

                {/* 单行复选框：开启数据逐条轮播 */}
                <label className="flex h-7 shrink-0 cursor-pointer items-center gap-2 border-b border-border/60 px-2.5 text-[11px] text-foreground select-none">
                  <input
                    type="checkbox"
                    checked={carouselEnabled}
                    disabled={disabled}
                    aria-label="开启数据逐条轮播"
                    onChange={(e) => patchChartData({ tBarRowCarousel: e.target.checked })}
                    className="size-3.5 accent-[#1677ff]"
                  />
                  <span>开启数据逐条轮播</span>
                </label>

                <div className="min-h-0 flex-1 overflow-auto bg-background">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th
                          aria-label="行号"
                          className="sticky left-0 z-20 w-7 border-b border-r border-border bg-card px-1 py-1 text-center font-normal text-muted-foreground"
                        />
                        {visiblePublicColumns.map((col) => {
                          const meta = COLUMN_TYPE_META[col.type] ?? COLUMN_TYPE_META.string
                          const isBound = boundFieldSet.has(col.name)
                          const label = col.name
                          return (
                            <ContextMenu key={col.name}>
                              <ContextMenuTrigger asChild>
                                <th
                                  draggable={!disabled}
                                  onDragStart={(e) => handleDragStartField(e, col.name)}
                                  className={cn(
                                    "min-w-[82px] cursor-grab select-none border-b border-r border-border px-1.5 py-1 font-normal transition-colors",
                                    isBound
                                      ? "bg-[#1677ff] text-white"
                                      : "bg-card text-foreground hover:bg-accent/50",
                                  )}
                                  title="拖拽列头到上方字段设置，右键可重命名或修改类型"
                                >
                                  {renamingPublicCol?.oldName === col.name ? (
                                    <input
                                      ref={publicRenameInputRef}
                                      value={renamingPublicCol.draft}
                                      aria-label="重命名公共字段"
                                      onChange={(e) =>
                                        setRenamingPublicCol({
                                          oldName: col.name,
                                          draft: e.target.value,
                                        })
                                      }
                                      onBlur={() => {
                                        handleUpdatePublicColumn(col.name, {
                                          alias: renamingPublicCol.draft,
                                        })
                                        setRenamingPublicCol(null)
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault()
                                          handleUpdatePublicColumn(col.name, {
                                            alias: renamingPublicCol.draft,
                                          })
                                          setRenamingPublicCol(null)
                                        } else if (e.key === "Escape") {
                                          setRenamingPublicCol(null)
                                        }
                                      }}
                                      className="h-5 w-full rounded-[1px] border border-white/80 bg-background px-1 text-[11px] text-foreground outline-none"
                                    />
                                  ) : (
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        disabled={disabled}
                                        aria-label={`切换绑定${label}`}
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          toggleColumnBinding(col.name, col.type)
                                        }}
                                        className={cn(
                                          "inline-flex size-3.5 shrink-0 items-center justify-center rounded-[2px] border",
                                          isBound
                                            ? "border-white/90 bg-white text-[#1677ff]"
                                            : "border-muted-foreground/60 bg-transparent",
                                        )}
                                      >
                                        {isBound ? <Check className="size-2.5 stroke-[3]" /> : null}
                                      </button>
                                      <span className="min-w-0 flex-1 truncate">{label}</span>
                                      <span
                                        className={cn(
                                          "shrink-0 self-end text-[9px] leading-none",
                                          isBound ? "text-white/80" : "text-muted-foreground",
                                        )}
                                      >
                                        {meta.code}
                                      </span>
                                    </div>
                                  )}
                                </th>
                              </ContextMenuTrigger>
                              <ContextMenuContent className="w-36">
                                <ContextMenuItem
                                  disabled={disabled || !onUpdatePublicTableSchema}
                                  onSelect={() => {
                                    setRenamingPublicCol({ oldName: col.name, draft: label })
                                    window.setTimeout(() => publicRenameInputRef.current?.focus(), 0)
                                  }}
                                >
                                  重命名
                                </ContextMenuItem>
                                <ContextMenuSub>
                                  <ContextMenuSubTrigger
                                    disabled={disabled || !onUpdatePublicTableSchema}
                                  >
                                    修改类型
                                  </ContextMenuSubTrigger>
                                  <ContextMenuSubContent className="w-28">
                                    {(
                                      ["string", "number", "array"] as ColumnDataType[]
                                    ).map((t) => (
                                      <ContextMenuItem
                                        key={t}
                                        onSelect={() =>
                                          handleUpdatePublicColumn(col.name, { type: t })
                                        }
                                      >
                                        {`${COLUMN_TYPE_META[t].label} (${COLUMN_TYPE_META[t].code})`}
                                      </ContextMenuItem>
                                    ))}
                                  </ContextMenuSubContent>
                                </ContextMenuSub>
                              </ContextMenuContent>
                            </ContextMenu>
                          )
                        })}
                        <th
                          aria-label="空白列"
                          className="min-w-[44px] border-b border-border bg-card"
                        />
                      </tr>
                    </thead>
                    <tbody>
                      {Array.from({ length: displayRowCount }).map((_, rowIdx) => {
                        const row = activeRows[rowIdx]
                        return (
                          <tr key={rowIdx} className="h-6 border-b border-border/50">
                            <td className="sticky left-0 z-[5] border-r border-border/60 bg-card px-1 text-center text-[10px] text-muted-foreground">
                              {rowIdx + 1}
                            </td>
                            {visiblePublicColumns.map((col) => {
                              const cell = row
                                ? formatPreviewCellWithFallback(
                                    row[col.name],
                                    col.name,
                                    col.type,
                                    rawPublicRows[rowIdx],
                                    selectedPublicTable?.columnSchemas,
                                  )
                                : { text: "", title: "" }
                              return (
                                <td
                                  key={col.name}
                                  title={cell.title || undefined}
                                  className="max-w-[120px] truncate border-r border-border/50 px-1.5 text-foreground"
                                >
                                  {cell.text}
                                </td>
                              )
                            })}
                            <td aria-label="空白单元格" />
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* 单行复选框：开启数据逐条轮播 */}
            <label className="flex h-7 shrink-0 cursor-pointer items-center gap-2 border-b border-border/60 px-2.5 text-[11px] text-foreground select-none">
              <input
                type="checkbox"
                checked={carouselEnabled}
                disabled={disabled}
                aria-label="开启数据逐条轮播"
                onChange={(e) => patchChartData({ tBarRowCarousel: e.target.checked })}
                className="size-3.5 accent-[#1677ff]"
              />
              <span>开启数据逐条轮播</span>
            </label>

            {/* 1:1 山海鲸自有数据电子表格 */}
            <div className="min-h-0 flex-1 overflow-auto bg-background">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <th
                      aria-label="行号"
                      className="sticky left-0 z-20 w-7 border-b border-r border-border bg-card px-1 py-1 text-center font-normal text-muted-foreground"
                    />
                    {columnsMeta.map((col) => {
                      const meta = COLUMN_TYPE_META[col.type] ?? COLUMN_TYPE_META.string
                      const isBound = boundFieldSet.has(col.name)
                      const label = displayColumnName(col.name)
                      return (
                        <ContextMenu key={col.name}>
                          <ContextMenuTrigger asChild>
                            <th
                              draggable={!disabled}
                              onDragStart={(e) => handleDragStartField(e, col.name)}
                              className={cn(
                                "min-w-[82px] cursor-grab select-none border-b border-r border-border px-1.5 py-1 font-normal transition-colors",
                                isBound
                                  ? "bg-[#1677ff] text-white"
                                  : "bg-card text-foreground hover:bg-accent/50",
                              )}
                              title="拖拽列头到上方字段设置，右键可修改列名/类型/插入列"
                            >
                              {renamingCol?.oldName === col.name ? (
                                <input
                                  ref={renameInputRef}
                                  value={renamingCol.draft}
                                  onChange={(e) =>
                                    setRenamingCol({ oldName: col.name, draft: e.target.value })
                                  }
                                  onBlur={() => handleRenameColumn(col.name, renamingCol.draft)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      handleRenameColumn(col.name, renamingCol.draft)
                                    }
                                    if (e.key === "Escape") setRenamingCol(null)
                                  }}
                                  className="h-5 w-full rounded-[1px] border border-white/80 bg-background px-1 text-[11px] text-foreground outline-none"
                                />
                              ) : (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={disabled}
                                    aria-label={`切换绑定${label}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      toggleColumnBinding(col.name, col.type)
                                    }}
                                    className={cn(
                                      "inline-flex size-3.5 shrink-0 items-center justify-center rounded-[2px] border",
                                      isBound
                                        ? "border-white/90 bg-white text-[#1677ff]"
                                        : "border-muted-foreground/60 bg-transparent",
                                    )}
                                  >
                                    {isBound ? <Check className="size-2.5 stroke-[3]" /> : null}
                                  </button>
                                  <span className="min-w-0 flex-1 truncate">{label}</span>
                                  <span
                                    className={cn(
                                      "shrink-0 self-end text-[9px] leading-none",
                                      isBound ? "text-white/80" : "text-muted-foreground",
                                    )}
                                  >
                                    {meta.code}
                                  </span>
                                </div>
                              )}
                            </th>
                          </ContextMenuTrigger>
                          <ContextMenuContent className="w-40">
                            <ContextMenuItem
                              disabled={disabled}
                              onSelect={() => {
                                setRenamingCol({ oldName: col.name, draft: label })
                                window.setTimeout(() => renameInputRef.current?.focus(), 0)
                              }}
                            >
                              重命名
                            </ContextMenuItem>
                            <ContextMenuSub>
                              <ContextMenuSubTrigger disabled={disabled}>
                                修改类型 ({meta.label})
                              </ContextMenuSubTrigger>
                              <ContextMenuSubContent className="w-28">
                                {(
                                  ["string", "number", "array"] as ColumnDataType[]
                                ).map((t) => (
                                  <ContextMenuItem
                                    key={t}
                                    onSelect={() => handleChangeColumnType(col.name, t)}
                                  >
                                    {COLUMN_TYPE_META[t].label} ({COLUMN_TYPE_META[t].code})
                                  </ContextMenuItem>
                                ))}
                              </ContextMenuSubContent>
                            </ContextMenuSub>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                              variant="destructive"
                              disabled={disabled || columnNames.length <= 1}
                              onSelect={() => handleDeleteColumn(col.name)}
                            >
                              删除
                            </ContextMenuItem>
                          </ContextMenuContent>
                        </ContextMenu>
                      )
                    })}
                    <th
                      aria-label="空白列"
                      className="min-w-[44px] border-b border-border bg-card"
                    />
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: displayRowCount }).map((_, rowIdx) => {
                    const row = localRows[rowIdx]
                    return (
                      <ContextMenu key={rowIdx}>
                        <ContextMenuTrigger asChild>
                          <tr className="h-6 border-b border-border/50 hover:bg-muted/20">
                            <td className="sticky left-0 z-[5] border-r border-border/60 bg-card px-1 text-center text-[10px] text-muted-foreground">
                              {rowIdx + 1}
                            </td>
                            {columnsMeta.map((col) => {
                              const isEditing =
                                editingCell?.row === rowIdx && editingCell?.col === col.name
                              const rawVal = row ? row[col.name] : undefined
                              return (
                                <td
                                  key={col.name}
                                  className="max-w-[120px] truncate border-r border-border/50 px-1.5 text-foreground"
                                >
                                  {isEditing ? (
                                    <input
                                      ref={cellInputRef}
                                      value={editingCell.draft}
                                      onChange={(e) =>
                                        setEditingCell({
                                          row: rowIdx,
                                          col: col.name,
                                          draft: e.target.value,
                                        })
                                      }
                                      onBlur={commitCellEdit}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault()
                                          commitCellEdit()
                                        } else if (e.key === "Escape") {
                                          setEditingCell(null)
                                        }
                                      }}
                                      className="h-5 w-full rounded-[1px] border border-primary bg-background px-1 text-[11px] outline-none"
                                    />
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={disabled}
                                      onClick={() => {
                                        if (disabled) return
                                        setEditingCell({
                                          row: rowIdx,
                                          col: col.name,
                                          draft: formatCellValue(rawVal),
                                        })
                                        window.setTimeout(() => cellInputRef.current?.focus(), 0)
                                      }}
                                      className="block h-5 w-full truncate text-left"
                                    >
                                      {formatCellValue(rawVal) || "\u00A0"}
                                    </button>
                                  )}
                                </td>
                              )
                            })}
                            <td aria-label="空白单元格" />
                          </tr>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="w-36">
                          <ContextMenuItem
                            disabled={disabled}
                            onSelect={() => {
                              const emptyRow: Record<string, unknown> = {}
                              for (const c of columnsMeta) {
                                emptyRow[c.name] = c.type === "number" ? 0 : ""
                              }
                              const insertAt = Math.min(rowIdx + 1, localRows.length)
                              const next = [...localRows]
                              next.splice(insertAt, 0, emptyRow)
                              updateLocalRows(next)
                            }}
                          >
                            在下方插入行
                          </ContextMenuItem>
                          <ContextMenuItem
                            variant="destructive"
                            disabled={disabled || rowIdx >= localRows.length}
                            onSelect={() =>
                              updateLocalRows(localRows.filter((_, i) => i !== rowIdx))
                            }
                          >
                            删除第 {rowIdx + 1} 行
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
