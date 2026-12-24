import { useMemo, useRef, useState } from "react"
import {
  Check,
  Database,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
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
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { SubGroup } from "@/components/inspector/ChartConfigPanel"
import { InspectorSection, PropertyRow, SHANHAIBI_TOOLTIPS, ValidatedNumberInput } from "@/components/inspector/primitives"
import {
  isKitOptionVisible,
  kitOptionDefinitionsFor,
  kitOptionGroupsFor,
  type KitOptionDefinition,
} from "@/kits/optionSchema"
import {
  applyKitOptionPatch,
  deriveLayerFromKitSource,
  kitRecord,
  kitString,
  kitWidgetKind,
} from "@/kits/runtime"
import type {
  DataColumnSchema,
  DataColumnType,
  DataConditionDef,
  DataSourceDef,
} from "@/lib/api"
import {
  CONDITION_OPERATORS,
  coerceCellByType,
  type ColumnDataType,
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
}

type PrivateField = {
  uid: string
  alias: string
  type: ColumnDataType
}

type FieldBindingRef = {
  uid: string
  summary: string
}

type ShanhaibiFilterCondition =
  | "no-condition"
  | "data-row"
  | "data-rows"
  | "data-condition"
  | "direct-judge"

const MIN_DISPLAY_ROWS = 10

const COLUMN_TYPE_META: Record<ColumnDataType, { code: string; label: string }> = {
  string: { code: "Str.", label: "字符串" },
  number: { code: "123", label: "数字" },
  date: { code: "Date", label: "日期/时间" },
  array: { code: "[]", label: "数组" },
  boolean: { code: "Bool", label: "布尔" },
}

const AGGREGATION_LABELS = [
  { value: "sum", label: "总和" },
  { value: "none", label: "不聚合" },
  { value: "max", label: "最大值" },
  { value: "min", label: "最小值" },
  { value: "avg", label: "平均值" },
  { value: "count", label: "数量" },
] as const

export const FILTER_CONDITION_OPTIONS: { value: ShanhaibiFilterCondition; label: string }[] = [
  { value: "no-condition", label: "不筛选" },
  { value: "data-row", label: "筛选数据源指定行" },
  { value: "data-rows", label: "筛选数据源指定条数" },
  { value: "data-condition", label: "选择数据条件" },
  { value: "direct-judge", label: "直接判断" },
]

const SELECTION_WIDGET_TYPES = new Set([
  "widget.group.panel",
  "widget.group.panel-tab",
  "widget.group.tab",
  "widget.basic.main-video1",
  "widget.basic.main-video2",
  "widget.basic.main-video3",
  "widget.basic.table-v3",
  "widget.group.list-v2",
  "widget.group.buttons",
  "widget.group.buttons-v2",
  "widget.basic.dropdown-v2",
  "widget.basic.search",
])

const COMMON_LINKAGE_KEYS = new Set([
  "linkage-out",
  "linkage-in",
  "linkage-advanced",
  "linkage-mode",
  "linkage-elements",
  "linkage-key-new",
  "linkage-key",
])

const COMMON_SELECTION_KEYS = new Set([
  "selection-out",
  "selection-in",
  "selection-advanced",
  "selection-mode",
  "selection-elements",
  "selection-fields",
])

const COMMON_FILTER_KEYS = new Set([
  "filter",
  "filter-condition",
  "filter-data-row-num",
  "filter-data-start-rows-num",
  "filter-data-rows",
  "filter-condition-select",
  "filter-table",
  "filter-table-field",
  "filter-table-field-condition",
  "filter-table-field-value",
  "data-condition-fields",
])

const LINKAGE_BINDING_KEYS = new Set([
  "linkage-field",
  "linkage-values",
  "relationship-field",
  "relationship-value",
  "relationship-values",
  "relationship-field-type",
])

const MULTI_FIELD_KEYS = new Set([
  "axis-fields",
  "axis-keys",
  "dropdown-item-fields",
  "tree-fields",
  "selection-fields",
  "axis-bottom_geo_tip",
  "axis-point_geo_tip",
  "axis-point_geo_tip_0",
  "axis-point_geo_tip_1",
  "axis-point_geo_tip_2",
  "axis-line_geo_tip",
  "axis-mark_geo_tip",
])

const AGGREGATION_FIELD_KEYS = new Set([
  "axis-value",
  "axis-freq",
  "axis-bottom_geo_value",
  "axis-point_geo_value",
  "axis-point_geo_value_0",
  "axis-point_geo_value_1",
  "axis-point_geo_value_2",
  "axis-heatmap_geo_value",
  "axis-column_geo_value",
])

const MAP_DATA_GROUP_OVERLAY_KEY: Record<string, string> = {
  呼吸点层字段: "overlay_point",
  热力层字段: "overlay_heatmap",
  柱状层字段: "overlay_column",
  路线层字段: "overlay_route",
  飞线层字段: "overlay_layLine",
  标记层字段: "overlay_mark",
}

function normalizeColType(raw: unknown): ColumnDataType {
  const t = String(raw ?? "").toLowerCase()
  if (t === "number" || t === "int" || t === "float") return "number"
  if (t === "date" || t === "time" || t === "datetime") return "date"
  if (t === "array") return "array"
  if (t === "boolean" || t === "bool") return "boolean"
  return "string"
}

function formatCell(val: unknown): string {
  if (val === null || val === undefined) return ""
  if (typeof val === "object") return JSON.stringify(val)
  return String(val)
}

function makeFieldObject(uid: string, summary = "") {
  return {
    uid: ["c_private", "t_private", uid],
    __opt_type: "field" as const,
    summary,
  }
}

function extractFieldBindings(raw: unknown): FieldBindingRef[] {
  if (typeof raw === "string" && raw.trim()) {
    return [{ uid: raw.trim(), summary: "" }]
  }
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  const out: FieldBindingRef[] = []
  for (const item of list) {
    if (typeof item === "string" && item.trim()) {
      out.push({ uid: item.trim(), summary: "" })
      continue
    }
    const rec = kitRecord(item)
    if (!rec) continue
    if (Array.isArray(rec.uid) && rec.uid.length > 0) {
      const last = kitString(rec.uid[rec.uid.length - 1]).trim()
      if (last) {
        out.push({
          uid: last,
          summary: typeof rec.summary === "string" ? rec.summary : "",
        })
      }
    } else if (typeof rec.id === "string" && rec.id.trim()) {
      out.push({
        uid: rec.id.trim(),
        summary: typeof rec.summary === "string" ? rec.summary : "",
      })
    }
  }
  return out
}

function formatRelatedPathLabel(rawKey: string): string {
  if (rawKey === '["text"]' || rawKey === "text") return "文本"
  if (rawKey === '["placeholder"]' || rawKey === "placeholder") return "默认值"
  if (rawKey === '["image"]' || rawKey === "image") return "图片"
  try {
    const parsed: unknown = JSON.parse(rawKey)
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map((part) => String(part)).join(" / ")
    }
  } catch {
    // plain key
  }
  return rawKey
}

function readRelatedFieldEntries(
  rawRelated: unknown,
  includeDefaultTextSlot: boolean,
): Array<{ storageKey: string; label: string; bindings: FieldBindingRef[] }> {
  const rec = kitRecord(rawRelated)
  const out: Array<{ storageKey: string; label: string; bindings: FieldBindingRef[] }> = []
  let hasTextEntry = false
  if (rec) {
    for (const [key, val] of Object.entries(rec)) {
      const nestedRec = kitRecord(val)
      const bindings =
        nestedRec && "related-field" in nestedRec
          ? extractFieldBindings(nestedRec["related-field"])
          : extractFieldBindings(val)
      if (key === '["text"]' || key === "text") hasTextEntry = true
      if (bindings.length > 0 || includeDefaultTextSlot || key === '["text"]' || key === "text") {
        out.push({
          storageKey: key,
          label: formatRelatedPathLabel(key),
          bindings,
        })
      }
    }
  }
  if (includeDefaultTextSlot && !hasTextEntry) {
    out.unshift({ storageKey: '["text"]', label: "文本", bindings: [] })
  }
  return out
}

function normalizeFilterCondition(
  raw: unknown,
  legacyMode?: unknown,
): ShanhaibiFilterCondition {
  const val = typeof raw === "string" ? raw : ""
  if (
    val === "no-condition" ||
    val === "data-row" ||
    val === "data-rows" ||
    val === "data-condition" ||
    val === "direct-judge"
  ) {
    return val
  }
  if (legacyMode === "rowIndex") return "data-row"
  if (legacyMode === "limit") return "data-rows"
  if (legacyMode === "condition") return "data-condition"
  if (legacyMode === "direct") return "direct-judge"
  return "no-condition"
}

function isDataOptionVisible(
  sourceType: string,
  def: KitOptionDefinition,
  effectiveOpts: Record<string, unknown>,
  defsByKey: ReadonlyMap<string, KitOptionDefinition>,
): boolean {
  if (!isKitOptionVisible(def, effectiveOpts, defsByKey)) return false
  if (
    sourceType === "widget.basic.dropdown-v2" &&
    (def.key === "json-node-linkage-fields" || def.key === "json-node-selection-fields")
  ) {
    if (!effectiveOpts["use-json-type"]) return false
  }
  return true
}

function FieldSlotRow({
  label,
  bindings,
  fields,
  multi,
  allowAggregation,
  disabled,
  onChange,
}: {
  label: string
  bindings: FieldBindingRef[]
  fields: readonly PrivateField[]
  multi: boolean
  allowAggregation: boolean
  disabled: boolean
  onChange: (next: FieldBindingRef[]) => void
}) {
  const [dragOver, setDragOver] = useState(false)
  const boundSet = new Set(bindings.map((b) => b.uid))
  const addableFields = multi ? fields.filter((f) => !boundSet.has(f.uid)) : fields
  const showAddTrigger = multi || bindings.length === 0

  function addField(field: PrivateField) {
    const defaultSummary = allowAggregation ? (field.type === "number" ? "sum" : "none") : ""
    if (multi) {
      if (boundSet.has(field.uid)) return
      onChange([...bindings, { uid: field.uid, summary: defaultSummary }])
    } else {
      onChange([{ uid: field.uid, summary: defaultSummary }])
    }
  }

  return (
    <div
      className={cn(
        "grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-2 py-0.5",
        dragOver && "rounded-[2px] bg-primary/10",
      )}
      onDragOver={(event) => {
        if (disabled) return
        event.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(event) => {
        setDragOver(false)
        if (disabled) return
        event.preventDefault()
        const draggedUid = event.dataTransfer.getData("text/plain").trim()
        const match = fields.find((f) => f.uid === draggedUid)
        if (match) addField(match)
      }}
    >
      <span className="truncate pt-1.5 text-[11px] text-muted-foreground" title={label}>
        {label}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        {bindings.map((binding, idx) => {
          const fieldMeta = fields.find((f) => f.uid === binding.uid)
          const aggValue = binding.summary || "none"
          return (
            <div
              key={`${binding.uid}-${idx}`}
              className="flex h-7 items-center gap-1 rounded-[2px] border border-input bg-background px-2 text-[11px] text-foreground"
            >
              <span className="min-w-0 flex-1 truncate">
                {fieldMeta?.alias ?? binding.uid}
              </span>
              {allowAggregation && (
                <Select
                  value={
                    AGGREGATION_LABELS.some((a) => a.value === aggValue) ? aggValue : "none"
                  }
                  disabled={disabled}
                  onValueChange={(agg) => {
                    const next = bindings.map((item, i) =>
                      i === idx ? { ...item, summary: agg } : item,
                    )
                    onChange(next)
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={`${label}聚合方式`}
                    className="h-5 w-auto gap-0 border-0 bg-transparent px-0.5 text-[10px] text-muted-foreground shadow-none hover:text-foreground focus-visible:ring-0 data-[size=sm]:h-5"
                  >
                    <span className="sr-only">{aggValue}</span>
                  </SelectTrigger>
                  <SelectContent position="popper" align="end">
                    <SelectGroup>
                      {AGGREGATION_LABELS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value} className="text-xs">
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              )}
              <button
                type="button"
                disabled={disabled}
                aria-label={`移除${label} ${fieldMeta?.alias ?? binding.uid}`}
                onClick={() => onChange(bindings.filter((_, i) => i !== idx))}
                className="inline-flex size-4 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </div>
          )
        })}

        {showAddTrigger && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={disabled || addableFields.length === 0}
                className="flex h-7 w-full items-center justify-between rounded-[2px] border border-input bg-background px-2 text-left text-[11px] text-muted-foreground transition-colors hover:border-ring disabled:opacity-50"
              >
                <span className="truncate">
                  {fields.length === 0 ? "拖入数据字段" : "拖入数据字段"}
                </span>
              </button>
            </DropdownMenuTrigger>
            {addableFields.length > 0 ? (
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuGroup>
                  {addableFields.map((f) => (
                    <DropdownMenuItem
                      key={f.uid}
                      onSelect={() => addField(f)}
                      className="text-xs"
                    >
                      {f.alias}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            ) : null}
          </DropdownMenu>
        )}
      </div>
    </div>
  )
}

function LinkageValuesMapEditor({
  idPrefix,
  value,
  disabled,
  onChange,
}: {
  idPrefix: string
  value: unknown
  disabled: boolean
  onChange: (next: Record<string, string>) => void
}) {
  const rec = kitRecord(value) ?? {}
  const entries = Object.entries(rec)

  function updateEntry(oldKey: string, nextKey: string, nextVal: string) {
    const out: Record<string, string> = {}
    for (const [k, v] of entries) {
      if (k === oldKey) {
        if (nextKey) out[nextKey] = nextVal
      } else {
        out[k] = typeof v === "string" ? v : v == null ? "" : String(v)
      }
    }
    onChange(out)
  }

  function addEntry() {
    let idx = entries.length + 1
    let key = `选项${idx}`
    while (key in rec) {
      idx += 1
      key = `选项${idx}`
    }
    const out: Record<string, string> = {}
    for (const [k, v] of entries) {
      out[k] = typeof v === "string" ? v : v == null ? "" : String(v)
    }
    out[key] = ""
    onChange(out)
  }

  return (
    <div className="flex w-full flex-col gap-1">
      {entries.map(([entryKey, entryVal], idx) => {
        const strVal =
          typeof entryVal === "string" ? entryVal : entryVal == null ? "" : String(entryVal)
        return (
          <div key={`${idPrefix}-${idx}`} className="flex items-center gap-1">
            <Input
              value={entryKey}
              disabled={disabled}
              placeholder="项名称"
              aria-label={`联动项 ${idx + 1}`}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => updateEntry(entryKey, e.target.value, strVal)}
            />
            <Input
              value={strVal}
              disabled={disabled}
              placeholder="联动值"
              aria-label={`联动值 ${idx + 1}`}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => updateEntry(entryKey, entryKey, e.target.value)}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label={`删除 ${entryKey}`}
              onClick={() => {
                const out: Record<string, string> = {}
                for (const [k, v] of entries) {
                  if (k !== entryKey) {
                    out[k] = typeof v === "string" ? v : v == null ? "" : String(v)
                  }
                }
                onChange(out)
              }}
            >
              <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
            </Button>
          </div>
        )
      })}
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={disabled}
        onClick={addEntry}
        className="h-6 w-full rounded-[2px] border-dashed text-[11px]"
      >
        <Plus className="size-3" aria-hidden="true" />
        添加联动值
      </Button>
    </div>
  )
}

function StringArrayEditor({
  items,
  disabled,
  placeholder,
  onChange,
}: {
  items: string[]
  disabled: boolean
  placeholder: string
  onChange: (next: string[]) => void
}) {
  return (
    <div className="flex w-full flex-col gap-1">
      {items.map((item, idx) => (
        <div key={idx} className="flex items-center gap-1">
          <Input
            value={item}
            disabled={disabled}
            placeholder={placeholder}
            aria-label={`${placeholder} ${idx + 1}`}
            className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
            onChange={(e) => {
              const next = [...items]
              next[idx] = e.target.value
              onChange(next)
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label={`删除第 ${idx + 1} 项`}
            onClick={() => onChange(items.filter((_, i) => i !== idx))}
          >
            <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={disabled}
        onClick={() => onChange([...items, ""])}
        className="h-6 w-full rounded-[2px] border-dashed text-[11px]"
      >
        <Plus className="size-3" aria-hidden="true" />
        添加层级
      </Button>
    </div>
  )
}

function makeDataClusterId(): string {
  return `idx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function DataClusterFieldEditor({
  def,
  rawVal,
  defsByKey,
  fields,
  disabled,
  onChange,
}: {
  def: KitOptionDefinition
  rawVal: unknown
  defsByKey: ReadonlyMap<string, KitOptionDefinition>
  fields: readonly PrivateField[]
  disabled: boolean
  onChange: (next: Record<string, unknown>) => void
}) {
  const rec = kitRecord(rawVal) ?? {}
  const indexes = Array.isArray(rec.indexes)
    ? rec.indexes.map((id) => String(id)).filter(Boolean)
    : []
  const [selectedIdx, setSelectedIdx] = useState(0)
  const safeIdx = indexes.length > 0 ? Math.min(selectedIdx, indexes.length - 1) : 0
  const activeId = indexes[safeIdx]
  const activeItem = activeId ? (kitRecord(rec[activeId]) ?? {}) : {}

  const childDefs = (def.children ?? [])
    .map((key) => defsByKey.get(key))
    .filter((d): d is KitOptionDefinition => Boolean(d))

  function addCluster() {
    const newId = makeDataClusterId()
    const nextIndexes = [...indexes, newId]
    setSelectedIdx(nextIndexes.length - 1)
    onChange({ ...rec, indexes: nextIndexes, [newId]: {} })
  }

  function removeCluster(idx: number) {
    const removeId = indexes[idx]
    if (!removeId) return
    const nextIndexes = indexes.filter((_, i) => i !== idx)
    const nextObj: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rec)) {
      if (k !== removeId) nextObj[k] = v
    }
    nextObj.indexes = nextIndexes
    if (selectedIdx >= nextIndexes.length) {
      setSelectedIdx(Math.max(0, nextIndexes.length - 1))
    }
    onChange(nextObj)
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/70 bg-card/30 p-1.5">
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-[11px] font-medium text-muted-foreground">
          {def.label}
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={disabled}
          onClick={addCluster}
          className="h-5 rounded-[2px] px-1.5 text-[10px]"
        >
          <Plus className="size-2.5" aria-hidden="true" />
          添加
        </Button>
      </div>
      {indexes.length === 0 ? (
        <span className="py-1 text-center text-[11px] text-muted-foreground">
          暂无图层数据绑定
        </span>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1 border-b border-border/60 pb-1">
            {indexes.map((id, idx) => (
              <div
                key={id}
                className={cn(
                  "inline-flex h-5 items-center gap-0.5 rounded-[2px] border px-1 text-[10px]",
                  idx === safeIdx
                    ? "border-primary bg-primary/15 font-medium text-primary"
                    : "border-border bg-background text-muted-foreground",
                )}
              >
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setSelectedIdx(idx)}
                  className="truncate"
                >
                  项 {idx + 1}
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`删除 ${def.label} 项 ${idx + 1}`}
                  onClick={() => removeCluster(idx)}
                  className="inline-flex size-3.5 items-center justify-center hover:text-destructive"
                >
                  <X className="size-2.5" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
          {activeId && (
            <div className="flex flex-col gap-1">
              {childDefs.map((childDef) => (
                <FieldSlotRow
                  key={`${activeId}-${childDef.key}`}
                  label={childDef.label}
                  bindings={extractFieldBindings(activeItem[childDef.key])}
                  fields={fields}
                  multi={MULTI_FIELD_KEYS.has(childDef.key)}
                  allowAggregation={AGGREGATION_FIELD_KEYS.has(childDef.key)}
                  disabled={disabled}
                  onChange={(nextBindings) =>
                    onChange({
                      ...rec,
                      indexes,
                      [activeId]: {
                        ...activeItem,
                        [childDef.key]: nextBindings.map((b) =>
                          makeFieldObject(b.uid, b.summary),
                        ),
                      },
                    })
                  }
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function LayerListPicker({
  selectedIds,
  otherLayers,
  disabled,
  onChange,
}: {
  selectedIds: string[]
  otherLayers: readonly EditableLayer[]
  disabled: boolean
  onChange: (next: string[]) => void
}) {
  const selectedSet = new Set(selectedIds)
  const addable = otherLayers.filter((item) => !selectedSet.has(item.id))

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      {selectedIds.map((id) => {
        const layerMeta = otherLayers.find((item) => item.id === id)
        return (
          <div
            key={id}
            className="flex h-6 items-center gap-1 rounded-[2px] border border-input bg-background px-1.5 text-[11px] text-foreground"
          >
            <span className="min-w-0 flex-1 truncate">{layerMeta?.name || id}</span>
            <button
              type="button"
              disabled={disabled}
              aria-label={`移除组件 ${layerMeta?.name || id}`}
              onClick={() => onChange(selectedIds.filter((entry) => entry !== id))}
              className="inline-flex size-4 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        )
      })}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={disabled || addable.length === 0}
            className="flex h-6 w-full items-center justify-between rounded-[2px] border border-input bg-background px-1.5 text-left text-[11px] text-muted-foreground hover:border-ring disabled:opacity-50"
          >
            <span className="truncate">
              {addable.length === 0 ? "无可添加组件" : "选择组件"}
            </span>
          </button>
        </DropdownMenuTrigger>
        {addable.length > 0 ? (
          <DropdownMenuContent align="end" className="max-h-56 w-48 overflow-y-auto">
            <DropdownMenuGroup>
              {addable.slice(0, 60).map((item) => (
                <DropdownMenuItem
                  key={item.id}
                  onSelect={() => onChange([...selectedIds, item.id])}
                  className="text-xs"
                >
                  {item.name || item.id}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        ) : null}
      </DropdownMenu>
    </div>
  )
}

/**
 * 1:1 山海鲸非图表套件组件「数据」标签页：
 * 上半区：严格由 `kitOptionDefinitions.json` 驱动全部 36 个非图表套件组件的专属数据配置
 *        （字段设置 / 数据 / 排序 / 联动字段绑定 / 地图各叠加层字段 / 动态数据字段）
 *        + 真实山海鲸 `@common` 数据区（数据联动 / 选中传递 / 数据筛选 / 数据条件字段）；
 * 下半区：底部停靠「看板公共数据 | 组件自有数据」（有数据时展示「开启数据逐条轮播」+ 蓝头可编辑数据表，空数据时展示「+ 添加数据」）。
 */
export function KitDataEditor({
  layer,
  disabled,
  onUpdateLayer,
  dataSources = [],
  dataConditions = [],
  allLayers = [],
  onOpenDataSourceModal,
  onOpenDataConditionsModal,
  onUpdatePublicTableSchema,
}: Props) {
  const kit = layer.kit
  const source = kit?.source
  const sourceType = kit?.widgetType || (source ? kitWidgetKind(source) : "widget.group.panel")
  const activeStateId = kit?.activeStateId ?? kitString(source?.state, "")
  const effectiveOpts = useMemo(() => {
    const base = kitRecord(source?.options) ?? {}
    const stateMap = kitRecord(source?.statesOptions)
    const overlay = activeStateId && stateMap ? kitRecord(stateMap[activeStateId]) : undefined
    return overlay ? { ...base, ...overlay } : base
  }, [source?.options, source?.statesOptions, activeStateId])

  const allDefs = useMemo(() => kitOptionDefinitionsFor(sourceType), [sourceType])
  const defsByKey = useMemo(() => new Map(allDefs.map((d) => [d.key, d])), [allDefs])
  const rawDataGroups = useMemo(() => kitOptionGroupsFor(sourceType, "data"), [sourceType])

  const privateRec = useMemo(() => kitRecord(source?.privateData), [source?.privateData])
  const rawFields = useMemo(
    () => (Array.isArray(privateRec?.fields) ? privateRec.fields : []),
    [privateRec],
  )
  const rawRows = useMemo(
    () =>
      Array.isArray(privateRec?.data)
        ? privateRec.data
        : Array.isArray(privateRec?.rows)
          ? privateRec.rows
          : [],
    [privateRec],
  )
  const usesArrayData = Array.isArray(privateRec?.data)

  const fields: PrivateField[] = useMemo(() => {
    if (rawFields.length > 0) {
      return rawFields.map((f, idx) => {
        const rec = kitRecord(f) ?? {}
        const uid = kitString(rec.uid ?? rec.name, `f_${idx + 1}`)
        const alias = kitString(rec.alias ?? rec.name, uid)
        return { uid, alias, type: normalizeColType(rec.type) }
      })
    }
    if (
      rawRows.length > 0 &&
      rawRows[0] &&
      typeof rawRows[0] === "object" &&
      !Array.isArray(rawRows[0])
    ) {
      return Object.entries(rawRows[0] as Record<string, unknown>)
        .filter(([, v]) => v !== null && v !== undefined)
        .map(([k, v]) => ({
          uid: k,
          alias: k,
          type: typeof v === "number" ? "number" : "string",
        }))
    }
    return []
  }, [rawFields, rawRows])

  const hasPrivateTable = fields.length > 0

  const [sourceMode, setSourceMode] = useState<"local" | "public">(
    effectiveOpts["__dt_source_mode"] === "public" ? "public" : "local",
  )
  const [publicSourceId, setPublicSourceId] = useState<string>(
    kitString(effectiveOpts["__dt_public_source_id"], dataSources[0]?.id ?? ""),
  )
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    linkage: false,
    selectionPass: false,
    filter: false,
    conditionFields: false,
    dynamicFields: true,
  })
  const toggleSection = (id: string, open: boolean) =>
    setOpenSections((prev) => ({ ...prev, [id]: open }))
  const isSectionOpen = (id: string, defaultOpen: boolean) => openSections[id] ?? defaultOpen

  const [linkageLocked, setLinkageLocked] = useState(true)
  const [conditionLocked, setConditionLocked] = useState(true)
  const [editingCell, setEditingCell] = useState<{
    row: number
    colIdx: number
    draft: string
  } | null>(null)
  const [renamingPublicCol, setRenamingPublicCol] = useState<{ oldName: string; draft: string } | null>(null)
  const [renamingPrivateCol, setRenamingPrivateCol] = useState<{ uid: string; draft: string } | null>(null)
  const [publicSearchKeyword, setPublicSearchKeyword] = useState("")
  const cellInputRef = useRef<HTMLInputElement | null>(null)
  const publicRenameInputRef = useRef<HTMLInputElement | null>(null)
  const privateRenameInputRef = useRef<HTMLInputElement | null>(null)

  const selectedSource = useMemo(
    () => dataSources.find((s) => s.id === publicSourceId) ?? dataSources[0],
    [dataSources, publicSourceId],
  )
  const publicTables = useMemo(
    () => (selectedSource ? resolveSourcePreviewTables(selectedSource) : []),
    [selectedSource],
  )
  const publicTableId =
    kitString(effectiveOpts["__dt_public_table_id"], "") ||
    publicTables[0]?.id ||
    "default"
  const selectedPublicTable = useMemo(
    () => publicTables.find((t) => t.id === publicTableId) ?? publicTables[0],
    [publicTables, publicTableId],
  )
  const selectedPublicTableDef = useMemo(
    () =>
      selectedSource?.tables?.find((t) => t.id === publicTableId) ??
      selectedSource?.tables?.[0],
    [selectedSource, publicTableId],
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

  const publicFields: PrivateField[] = useMemo(() => {
    if (selectedPublicTable && selectedPublicTable.columns.length > 0) {
      return selectedPublicTable.columns.map((col) => ({
        uid: col,
        alias: col,
        type: normalizeColType(selectedPublicTable.columnTypes[col]),
      }))
    }
    const first = publicRows[0]
    if (!first || typeof first !== "object") return []
    return Object.entries(first as Record<string, unknown>).map(([k, v]) => ({
      uid: k,
      alias: k,
      type: typeof v === "number" ? "number" : Array.isArray(v) ? "array" : "string",
    }))
  }, [selectedPublicTable, publicRows])

  const visiblePublicFields = useMemo(
    () =>
      publicSearchKeyword
        ? publicFields.filter((f) => f.alias.includes(publicSearchKeyword))
        : publicFields,
    [publicFields, publicSearchKeyword],
  )

  const activeFields = sourceMode === "public" && publicFields.length > 0 ? publicFields : fields

  const isTextWidget =
    sourceType === "widget.basic.text" || sourceType === "widget.basic.paragraph"
  const isMapWidget =
    sourceType === "widget.echarts.map-china" || sourceType === "widget.echarts.map-china-v3"
  const supportsSelection =
    SELECTION_WIDGET_TYPES.has(sourceType) ||
    /dropdown|select|table|list|buttons|menu|tab|search|radio|checkbox|tree/i.test(sourceType) ||
    Boolean(layer.control)

  // Partition schema data groups into:
  // - topSections (component-specific: 字段设置, 数据, 排序, 联动字段绑定, map layer sections, 地图下钻)
  // - linkageExtraDefs (e.g. table-v3's linkage-key-new)
  // - selectionExtraDefs (e.g. table-v3's selection-fields)
  const { topSections, linkageExtraDefs, selectionExtraDefs } = useMemo(() => {
    const sections: Array<{ id: string; title: string; options: KitOptionDefinition[] }> = []
    const linkageExtras: KitOptionDefinition[] = []
    const selectionExtras: KitOptionDefinition[] = []

    for (const group of rawDataGroups) {
      if (isMapWidget) {
        const overlayKey = MAP_DATA_GROUP_OVERLAY_KEY[group.group]
        if (overlayKey && !effectiveOpts[overlayKey]) {
          continue
        }
      }

      const visibleOpts = group.options.filter((def) =>
        isDataOptionVisible(sourceType, def, effectiveOpts, defsByKey),
      )
      if (visibleOpts.length === 0) continue

      const sectionOpts: KitOptionDefinition[] = []
      for (const def of visibleOpts) {
        if (COMMON_FILTER_KEYS.has(def.key)) continue
        if (COMMON_LINKAGE_KEYS.has(def.key)) {
          if (def.key === "linkage-key-new" || def.key === "linkage-key") {
            linkageExtras.push(def)
          }
          continue
        }
        if (COMMON_SELECTION_KEYS.has(def.key)) {
          if (def.key === "selection-fields") {
            selectionExtras.push(def)
          }
          continue
        }
        sectionOpts.push(def)
      }

      if (sectionOpts.length === 0) continue

      const isPureLinkageBinding =
        group.group === "数据联动" &&
        sectionOpts.every((def) => LINKAGE_BINDING_KEYS.has(def.key))
      const title = isPureLinkageBinding ? "联动字段绑定" : group.group
      const existing = sections.find((s) => s.title === title)
      if (existing) {
        existing.options.push(...sectionOpts)
      } else {
        sections.push({
          id: `top::${title}`,
          title,
          options: sectionOpts,
        })
      }
    }

    // Order top sections consistently: 字段设置/数据/底图层字段 -> 地图叠加层 -> 排序 -> 联动字段绑定 -> 地图下钻
    const rank = (title: string): number => {
      if (title === "字段设置" || title === "数据" || title === "底图层字段") return 0
      if (title.endsWith("层字段")) return 1
      if (title === "排序") return 2
      if (title === "联动字段绑定") return 3
      if (title === "地图下钻") return 4
      return 2
    }
    sections.sort((a, b) => rank(a.title) - rank(b.title))

    return {
      topSections: sections,
      linkageExtraDefs: linkageExtras,
      selectionExtraDefs: selectionExtras,
    }
  }, [rawDataGroups, isMapWidget, effectiveOpts, sourceType, defsByKey])

  const relatedEntries = useMemo(() => {
    const rawRelated = effectiveOpts["related-fields"]
    const hasExplicitEntries =
      Boolean(kitRecord(rawRelated) && Object.keys(kitRecord(rawRelated) ?? {}).length > 0)
    const showDefaultText = isTextWidget && (hasExplicitEntries || hasPrivateTable)
    if (!showDefaultText && !hasExplicitEntries) return []
    return readRelatedFieldEntries(rawRelated, showDefaultText).filter(
      (entry) => showDefaultText || entry.bindings.length > 0,
    )
  }, [effectiveOpts, isTextWidget, hasPrivateTable])

  // Real Shanhaibi `@common` state reads (with legacy `__dt_*` fallback)
  const legacyLinkage = kitRecord(effectiveOpts["__dt_linkage"])
  const linkageOutDefault = Boolean(defsByKey.get("linkage-out")?.defaultValue ?? false)
  const linkageOut =
    effectiveOpts["linkage-out"] !== undefined
      ? Boolean(effectiveOpts["linkage-out"])
      : legacyLinkage?.enabled !== undefined
        ? Boolean(legacyLinkage.enabled)
        : linkageOutDefault
  const linkageIn = Boolean(effectiveOpts["linkage-in"])
  const linkageAdvanced = Boolean(effectiveOpts["linkage-advanced"])
  const linkageMode =
    effectiveOpts["linkage-mode"] === "whitelist" ? "whitelist" : "blacklist"
  const linkageElements: string[] = Array.isArray(effectiveOpts["linkage-elements"])
    ? effectiveOpts["linkage-elements"].map((id) => String(id)).filter(Boolean)
    : Array.isArray(legacyLinkage?.targetIds)
      ? legacyLinkage.targetIds.map((id) => String(id)).filter(Boolean)
      : []

  const selectionOut =
    effectiveOpts["selection-out"] !== undefined
      ? Boolean(effectiveOpts["selection-out"])
      : Boolean(effectiveOpts["__dt_selection_pass"])
  const selectionIn = Boolean(effectiveOpts["selection-in"])
  const selectionAdvanced = Boolean(effectiveOpts["selection-advanced"])
  const selectionMode =
    effectiveOpts["selection-mode"] === "whitelist" ? "whitelist" : "blacklist"
  const selectionElements: string[] = Array.isArray(effectiveOpts["selection-elements"])
    ? effectiveOpts["selection-elements"].map((id) => String(id)).filter(Boolean)
    : []

  const legacyFilter = kitRecord(effectiveOpts["__dt_filter"])
  const filterEnabled =
    effectiveOpts.filter !== undefined
      ? Boolean(effectiveOpts.filter)
      : Boolean(legacyFilter?.enabled)
  const filterCondition = normalizeFilterCondition(
    effectiveOpts["filter-condition"],
    legacyFilter?.mode,
  )
  const filterRowNum =
    typeof effectiveOpts["filter-data-row-num"] === "number" &&
    Number.isFinite(effectiveOpts["filter-data-row-num"])
      ? Math.max(1, Math.round(effectiveOpts["filter-data-row-num"]))
      : 1
  const filterStartRowNum =
    typeof effectiveOpts["filter-data-start-rows-num"] === "number" &&
    Number.isFinite(effectiveOpts["filter-data-start-rows-num"])
      ? Math.max(1, Math.round(effectiveOpts["filter-data-start-rows-num"]))
      : 1
  const filterRowsCount =
    typeof effectiveOpts["filter-data-rows"] === "number" &&
    Number.isFinite(effectiveOpts["filter-data-rows"])
      ? Math.max(1, Math.round(effectiveOpts["filter-data-rows"]))
      : typeof legacyFilter?.limit === "number" && Number.isFinite(legacyFilter.limit)
        ? Math.max(1, Math.round(legacyFilter.limit))
        : 10
  const filterConditionSelect = kitString(effectiveOpts["filter-condition-select"], "")

  const conditionBindings = useMemo(() => {
    if (effectiveOpts["data-condition-fields"] !== undefined) {
      return extractFieldBindings(effectiveOpts["data-condition-fields"])
    }
    if (Array.isArray(effectiveOpts["__dt_condition_fields"])) {
      return (effectiveOpts["__dt_condition_fields"] as Array<{ id?: string; name?: string }>)
        .filter((item) => Boolean(item?.name || item?.id))
        .map((item) => ({
          uid: String(item.name || item.id),
          summary: "",
        }))
    }
    return []
  }, [effectiveOpts])

  // Compute all bound column UIDs so docked `组件自有数据` table highlights every bound column blue
  const boundUidSet = useMemo(() => {
    const set = new Set<string>()
    const collectFromRaw = (raw: unknown) => {
      for (const b of extractFieldBindings(raw)) {
        if (b.uid) set.add(b.uid)
      }
    }
    for (const sec of topSections) {
      for (const def of sec.options) {
        if (def.type === "field") {
          collectFromRaw(effectiveOpts[def.key] ?? def.defaultValue)
        } else if (def.children && def.children.length > 0) {
          const clusterRec = kitRecord(effectiveOpts[def.key])
          const indexes = Array.isArray(clusterRec?.indexes) ? clusterRec.indexes : []
          for (const idx of indexes) {
            const itemRec = kitRecord(clusterRec?.[String(idx)])
            if (!itemRec) continue
            for (const childKey of def.children) {
              collectFromRaw(itemRec[childKey])
            }
          }
        }
      }
    }
    if (linkageOut) {
      for (const def of linkageExtraDefs) collectFromRaw(effectiveOpts[def.key])
    }
    if (selectionIn) {
      for (const def of selectionExtraDefs) collectFromRaw(effectiveOpts[def.key])
    }
    for (const entry of relatedEntries) {
      for (const b of entry.bindings) set.add(b.uid)
    }
    for (const b of conditionBindings) {
      set.add(b.uid)
    }
    return set
  }, [
    topSections,
    effectiveOpts,
    linkageOut,
    linkageExtraDefs,
    selectionIn,
    selectionExtraDefs,
    relatedEntries,
    conditionBindings,
  ])

  const carouselEnabled = Boolean(effectiveOpts["__dt_row_carousel"])
  const otherLayers = allLayers.filter((item) => item.id !== layer.id)
  const displayRowCount = Math.max(MIN_DISPLAY_ROWS, rawRows.length)

  if (!kit || !source) return null

  const patchOptions = (patch: Record<string, unknown>) => {
    const nextLayer = applyKitOptionPatch(layer, patch)
    onUpdateLayer(layer.id, {
      kit: nextLayer.kit,
      widgetConfig: nextLayer.widgetConfig,
      control: nextLayer.control,
      media: nextLayer.media,
      chart: nextLayer.chart,
    })
  }

  const patchPrivateData = (nextPrivateData: Record<string, unknown>) => {
    const nextSource = { ...source, privateData: nextPrivateData }
    const derived = deriveLayerFromKitSource(layer, nextSource)
    onUpdateLayer(layer.id, {
      kit: derived.kit
        ? { ...derived.kit, source: nextSource }
        : { ...kit, source: nextSource },
      widgetConfig: derived.widgetConfig,
      control: derived.control,
      media: derived.media,
      chart: derived.chart,
    })
  }

  const readCell = (row: unknown, field: PrivateField, colIdx: number): string => {
    if (Array.isArray(row)) return formatCell(row[colIdx])
    if (row && typeof row === "object") {
      return formatCell((row as Record<string, unknown>)[field.uid])
    }
    return ""
  }

  const commitCellEdit = () => {
    if (!editingCell || sourceMode !== "local") {
      setEditingCell(null)
      return
    }
    const { row: rowIdx, colIdx, draft } = editingCell
    const field = fields[colIdx]
    if (!field) {
      setEditingCell(null)
      return
    }
    const coerced: unknown =
      field.type === "number" && draft.trim() !== "" && Number.isFinite(Number(draft))
        ? Number(draft)
        : draft
    const nextRows = [...rawRows]
    while (nextRows.length <= rowIdx) {
      if (usesArrayData) {
        nextRows.push(fields.map(() => ""))
      } else {
        nextRows.push(Object.fromEntries(fields.map((f) => [f.uid, null])))
      }
    }
    const target = nextRows[rowIdx]
    if (Array.isArray(target)) {
      const arr = [...target]
      arr[colIdx] = coerced
      nextRows[rowIdx] = arr
    } else {
      const obj =
        target && typeof target === "object"
          ? { ...(target as Record<string, unknown>) }
          : {}
      obj[field.uid] = coerced === "" ? null : coerced
      nextRows[rowIdx] = obj
    }
    patchPrivateData({
      ...privateRec,
      fields:
        rawFields.length > 0
          ? rawFields
          : fields.map((f) => ({ uid: f.uid, alias: f.alias, type: f.type })),
      ...(usesArrayData ? { data: nextRows } : { rows: nextRows }),
    })
    setEditingCell(null)
  }

  const isNumericPrimary =
    sourceType === "widget.basic.card" ||
    sourceType === "widget.basic.card-v2" ||
    sourceType === "widget.basic.trend"

  const handleCreatePrivateData = () => {
    if (disabled) return
    const defaultField = isNumericPrimary
      ? { uid: "f_1", alias: "数据", type: "number" }
      : { uid: "f_1", alias: "数据", type: "string" }
    const defaultVal = isNumericPrimary
      ? Number(layer.widgetConfig?.value ?? effectiveOpts.placeholder ?? 0) || 0
      : kitString(layer.widgetConfig?.content ?? effectiveOpts.text, "")
    patchPrivateData({
      fields: [defaultField],
      rows: [{ f_1: defaultVal }],
    })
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

  const handleRenamePrivateField = (uid: string, nextAliasRaw: string) => {
    const trimmed = nextAliasRaw.trim()
    setRenamingPrivateCol(null)
    if (!trimmed || sourceMode !== "local" || disabled) return
    const nextFields = fields.map((f) => (f.uid === uid ? { ...f, alias: trimmed } : f))
    patchPrivateData({
      ...privateRec,
      fields: nextFields,
      ...(usesArrayData ? { data: rawRows } : { rows: rawRows }),
    })
  }

  const handleChangePrivateFieldType = (uid: string, nextType: ColumnDataType) => {
    if (sourceMode !== "local" || disabled) return
    const colIdx = fields.findIndex((f) => f.uid === uid)
    if (colIdx < 0) return
    const nextFields = fields.map((f) => (f.uid === uid ? { ...f, type: nextType } : f))
    const nextRows = rawRows.map((row) => {
      if (Array.isArray(row)) {
        const arr = [...row]
        arr[colIdx] = coerceCellByType(arr[colIdx], nextType)
        return arr
      }
      if (row && typeof row === "object") {
        const rec = { ...(row as Record<string, unknown>) }
        rec[uid] = coerceCellByType(rec[uid], nextType)
        return rec
      }
      return row
    })
    patchPrivateData({
      ...privateRec,
      fields: nextFields,
      ...(usesArrayData ? { data: nextRows } : { rows: nextRows }),
    })
  }

  const handleInsertPrivateColumn = (anchorIdx: number, side: "left" | "right") => {
    if (sourceMode !== "local" || disabled) return
    let n = fields.length + 1
    const usedUids = new Set(fields.map((f) => f.uid))
    const usedAliases = new Set(fields.map((f) => f.alias))
    let uid = `f_${n}`
    while (usedUids.has(uid)) {
      n += 1
      uid = `f_${n}`
    }
    let alias = `列${n}`
    while (usedAliases.has(alias)) {
      n += 1
      alias = `列${n}`
    }
    const insertAt = side === "left" ? anchorIdx : anchorIdx + 1
    const nextFields = [...fields]
    nextFields.splice(insertAt, 0, { uid, alias, type: "string" })
    const nextRows = (rawRows.length > 0 ? rawRows : [usesArrayData ? [] : {}]).map((row) => {
      if (Array.isArray(row)) {
        const arr = [...row]
        arr.splice(insertAt, 0, "")
        return arr
      }
      if (row && typeof row === "object") {
        return { ...(row as Record<string, unknown>), [uid]: "" }
      }
      return row
    })
    patchPrivateData({
      ...privateRec,
      fields: nextFields,
      ...(usesArrayData ? { data: nextRows } : { rows: nextRows }),
    })
  }

  const handleDeletePrivateColumn = (colIdx: number) => {
    if (sourceMode !== "local" || disabled || fields.length <= 1) return
    const target = fields[colIdx]
    if (!target) return
    const nextFields = fields.filter((_, i) => i !== colIdx)
    const nextRows = rawRows.map((row) => {
      if (Array.isArray(row)) {
        return row.filter((_, i) => i !== colIdx)
      }
      if (row && typeof row === "object") {
        const rec = { ...(row as Record<string, unknown>) }
        delete rec[target.uid]
        return rec
      }
      return row
    })
    patchPrivateData({
      ...privateRec,
      fields: nextFields,
      ...(usesArrayData ? { data: nextRows } : { rows: nextRows }),
    })
  }

  const handleInsertPrivateRow = (afterRowIdx: number) => {
    if (sourceMode !== "local" || disabled) return
    const emptyRow = usesArrayData
      ? fields.map((f) => (f.type === "number" ? 0 : ""))
      : Object.fromEntries(fields.map((f) => [f.uid, f.type === "number" ? 0 : ""]))
    const nextRows = [...rawRows]
    nextRows.splice(Math.min(afterRowIdx + 1, rawRows.length), 0, emptyRow)
    patchPrivateData({
      ...privateRec,
      fields:
        rawFields.length > 0
          ? rawFields
          : fields.map((f) => ({ uid: f.uid, alias: f.alias, type: f.type })),
      ...(usesArrayData ? { data: nextRows } : { rows: nextRows }),
    })
  }

  const handleDeletePrivateRow = (rowIdx: number) => {
    if (sourceMode !== "local" || disabled || rowIdx >= rawRows.length) return
    const nextRows = rawRows.filter((_, i) => i !== rowIdx)
    patchPrivateData({
      ...privateRec,
      fields:
        rawFields.length > 0
          ? rawFields
          : fields.map((f) => ({ uid: f.uid, alias: f.alias, type: f.type })),
      ...(usesArrayData ? { data: nextRows } : { rows: nextRows }),
    })
  }

  const renderSchemaDataOption = (def: KitOptionDefinition, rowDisabled: boolean) => {
    const rawVal = effectiveOpts[def.key] !== undefined ? effectiveOpts[def.key] : def.defaultValue

    if (def.type === "field") {
      const bindings = extractFieldBindings(rawVal)
      return (
        <FieldSlotRow
          key={def.key}
          label={def.label}
          bindings={bindings}
          fields={activeFields}
          multi={MULTI_FIELD_KEYS.has(def.key)}
          allowAggregation={AGGREGATION_FIELD_KEYS.has(def.key)}
          disabled={rowDisabled}
          onChange={(nextBindings) =>
            patchOptions({
              [def.key]: nextBindings.map((b) => makeFieldObject(b.uid, b.summary)),
              ...(def.key === "dropdown-item-fields" && nextBindings.length > 0
                ? { "dropdown-option-setting": "data" }
                : {}),
              ...(sourceMode === "public" && selectedSource
                ? {
                    __dt_source_mode: "public",
                    __dt_public_source_id: selectedSource.id,
                    ...(selectedPublicTable?.id ? { __dt_public_table_id: selectedPublicTable.id } : {}),
                  }
                : {}),
            })
          }
        />
      )
    }

    if (Array.isArray(def.children) && def.children.length > 0) {
      return (
        <DataClusterFieldEditor
          key={def.key}
          def={def}
          rawVal={rawVal}
          defsByKey={defsByKey}
          fields={activeFields}
          disabled={rowDisabled}
          onChange={(nextObj) => patchOptions({ [def.key]: nextObj })}
        />
      )
    }

    if (def.type === "boolean") {
      return (
        <PropertyRow key={def.key} label={def.label} disabled={rowDisabled}>
          <div className="ml-auto">
            <Switch
              size="sm"
              checked={Boolean(rawVal)}
              disabled={rowDisabled}
              aria-label={def.label}
              onCheckedChange={(checked) => patchOptions({ [def.key]: checked })}
            />
          </div>
        </PropertyRow>
      )
    }

    if (def.type === "number") {
      const numVal =
        typeof rawVal === "number" && Number.isFinite(rawVal)
          ? rawVal
          : typeof def.defaultValue === "number"
            ? def.defaultValue
            : 1
      return (
        <PropertyRow key={def.key} label={def.label} disabled={rowDisabled}>
          <ValidatedNumberInput
            id={`kit-data-${layer.id}-${def.key}`}
            value={numVal}
            min={typeof def.min === "number" ? def.min : 0}
            max={typeof def.max === "number" ? def.max : 10_000}
            step={def.step ?? 1}
            integer
            disabled={rowDisabled}
            ariaLabel={def.label}
            onCommit={(nextNum) => patchOptions({ [def.key]: nextNum })}
          />
        </PropertyRow>
      )
    }

    if (def.type === "select") {
      const choices =
        def.key === "sort-object"
          ? [
              { label: "请选择", value: "toChoose" },
              ...activeFields.map((f) => ({ label: f.alias, value: f.uid })),
            ]
          : def.key === "new-filter-condition-select"
            ? [
                { label: "未选择", value: "" },
                ...dataConditions.map((c) => ({ label: c.name, value: c.id })),
              ]
            : (def.options ?? [])
      const strVal = rawVal === undefined || rawVal === null ? "" : String(rawVal)
      const matched = choices.find((c) => String(c.value) === strVal)
      const effectiveChoices =
        !matched && strVal
          ? [...choices, { label: strVal, value: strVal }]
          : choices
      return (
        <PropertyRow key={def.key} label={def.label} disabled={rowDisabled}>
          <Select
            value={strVal || "__empty__"}
            disabled={rowDisabled}
            onValueChange={(val) => {
              const resolved = val === "__empty__" ? "" : val
              const found = effectiveChoices.find((c) => String(c.value) === resolved)
              patchOptions({ [def.key]: found ? found.value : resolved })
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label={def.label}
              className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
            >
              <SelectValue placeholder="请选择" />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectGroup>
                {effectiveChoices.map((opt, idx) => {
                  const encoded = String(opt.value) || "__empty__"
                  return (
                    <SelectItem key={`${def.key}-${idx}`} value={encoded} className="text-xs">
                      {opt.label}
                    </SelectItem>
                  )
                })}
              </SelectGroup>
            </SelectContent>
          </Select>
        </PropertyRow>
      )
    }

    if (def.type === "json" || def.key === "linkage-values" || def.key === "relationship-values") {
      return (
        <div key={def.key} className="flex flex-col gap-1 py-0.5">
          <span className="text-[11px] text-muted-foreground">{def.label}</span>
          <LinkageValuesMapEditor
            idPrefix={`kit-data-${layer.id}-${def.key}`}
            value={rawVal}
            disabled={rowDisabled}
            onChange={(nextMap) => patchOptions({ [def.key]: nextMap })}
          />
        </div>
      )
    }

    if (Array.isArray(rawVal) || Array.isArray(def.defaultValue)) {
      const items = (Array.isArray(rawVal) ? rawVal : (def.defaultValue as unknown[])).map((x) =>
        String(x ?? ""),
      )
      return (
        <div key={def.key} className="flex flex-col gap-1 py-0.5">
          <span className="text-[11px] text-muted-foreground">{def.label}</span>
          <StringArrayEditor
            items={items}
            disabled={rowDisabled}
            placeholder={def.label}
            onChange={(next) => patchOptions({ [def.key]: next })}
          />
        </div>
      )
    }

    return (
      <PropertyRow key={def.key} label={def.label} disabled={rowDisabled}>
        <Input
          value={kitString(rawVal, "")}
          disabled={rowDisabled}
          placeholder={`请输入${def.label}`}
          className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
          onChange={(e) => patchOptions({ [def.key]: e.target.value })}
        />
      </PropertyRow>
    )
  }

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background text-xs">
      {/* 上半区：严格 1:1 匹配山海鲸该套件组件的数据配置项 */}
      <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto overflow-x-hidden bg-background">
        {/* A. 组件专属数据段（由 kitOptionDefinitions.json 精确驱动） */}
        {topSections.map((section, idx) => (
          <InspectorSection
            key={section.id}
            title={section.title}
            open={isSectionOpen(section.id, idx === 0 && section.title !== "联动字段绑定")}
            onOpenChange={(open) => toggleSection(section.id, open)}
            onReset={() => {
              const resetPatch: Record<string, unknown> = {}
              for (const def of section.options) {
                resetPatch[def.key] = def.type === "field" ? [] : def.defaultValue
              }
              patchOptions(resetPatch)
            }}
          >
            <div className="panel-body">
              {section.options.map((def) => renderSchemaDataOption(def, disabled))}
            </div>
          </InspectorSection>
        ))}

        {/* B. 动态数据字段（文本 / 多行文本 / 或已有 related-fields 绑定的组件） */}
        {relatedEntries.length > 0 && (
          <InspectorSection
            title="动态数据字段"
            open={isSectionOpen("dynamicFields", true)}
            onOpenChange={(open) => toggleSection("dynamicFields", open)}
            onReset={() => patchOptions({ "related-fields": {} })}
          >
            <div className="panel-body">
              {relatedEntries.map((entry) => (
                <div key={entry.storageKey} className="flex flex-col gap-1">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    字段设置 - {entry.label}
                  </div>
                  <FieldSlotRow
                    label="数据字段"
                    bindings={entry.bindings}
                    fields={activeFields}
                    multi={false}
                    allowAggregation={false}
                    disabled={disabled}
                    onChange={(nextBindings) => {
                      const prevRec = kitRecord(effectiveOpts["related-fields"]) ?? {}
                      patchOptions({
                        "related-fields": {
                          ...prevRec,
                          [entry.storageKey]: {
                            "related-field": nextBindings.map((b) =>
                              makeFieldObject(b.uid, b.summary),
                            ),
                          },
                        },
                      })
                    }}
                  />
                </div>
              ))}
            </div>
          </InspectorSection>
        )}

        {/* 1. 数据联动（山海鲸真实 @common 键） */}
        <InspectorSection
          title="数据联动"
          open={isSectionOpen("linkage", false)}
          onOpenChange={(open) => toggleSection("linkage", open)}
          locked={linkageLocked}
          onToggleLock={() => setLinkageLocked((v) => !v)}
          onReset={() =>
            patchOptions({
              "linkage-out": linkageOutDefault,
              "linkage-in": false,
              "linkage-advanced": false,
              "linkage-mode": "blacklist",
              "linkage-elements": [],
              ...(linkageExtraDefs.length > 0
                ? Object.fromEntries(linkageExtraDefs.map((d) => [d.key, []]))
                : {}),
            })
          }
        >
          <div
            className={cn(
              "panel-body",
              (disabled || linkageLocked) && "pointer-events-none opacity-60",
            )}
          >
            <PropertyRow label="联动其他组件" switchRow disabled={disabled || linkageLocked}>
              <Switch
                size="sm"
                checked={linkageOut}
                disabled={disabled || linkageLocked}
                aria-label="联动其他组件"
                onCheckedChange={(checked) => patchOptions({ "linkage-out": checked })}
              />
            </PropertyRow>
            {linkageOut &&
              linkageExtraDefs.map((def) =>
                renderSchemaDataOption(def, disabled || linkageLocked),
              )}
            <PropertyRow label="受其他组件联动" switchRow disabled={disabled || linkageLocked}>
              <Switch
                size="sm"
                checked={linkageIn}
                disabled={disabled || linkageLocked}
                aria-label="受其他组件联动"
                onCheckedChange={(checked) => patchOptions({ "linkage-in": checked })}
              />
            </PropertyRow>
            <PropertyRow label="高级设置" switchRow disabled={disabled || linkageLocked}>
              <Switch
                size="sm"
                checked={linkageAdvanced}
                disabled={disabled || linkageLocked}
                aria-label="数据联动高级设置"
                onCheckedChange={(checked) => patchOptions({ "linkage-advanced": checked })}
              />
            </PropertyRow>
            {linkageAdvanced && (
              <SubGroup title="联动组件选择 - 联动其他组件" defaultOpen>
                <PropertyRow label="选择模式" disabled={disabled || linkageLocked}>
                  <fieldset
                    aria-label="联动选择模式"
                    className="m-0 grid h-6 min-w-0 flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-[#383b42] bg-[#161719] p-0"
                  >
                    {(
                      [
                        ["blacklist", "黑名单模式"],
                        ["whitelist", "白名单模式"],
                      ] as const
                    ).map(([modeVal, modeLabel]) => {
                      const active = linkageMode === modeVal
                      return (
                        <button
                          key={modeVal}
                          type="button"
                          disabled={disabled || linkageLocked}
                          aria-pressed={active}
                          onClick={() => patchOptions({ "linkage-mode": modeVal })}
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
                <PropertyRow label="组件名单" disabled={disabled || linkageLocked}>
                  <LayerListPicker
                    selectedIds={linkageElements}
                    otherLayers={otherLayers}
                    disabled={disabled || linkageLocked}
                    onChange={(next) => patchOptions({ "linkage-elements": next })}
                  />
                </PropertyRow>
              </SubGroup>
            )}
          </div>
        </InspectorSection>

        {/* 2. 选中传递（仅支持选中的组件展示，山海鲸真实 @common 键） */}
        {supportsSelection && (
          <InspectorSection
            title="选中传递"
            open={isSectionOpen("selectionPass", false)}
            onOpenChange={(open) => toggleSection("selectionPass", open)}
            onReset={() =>
              patchOptions({
                "selection-out": false,
                "selection-in": false,
                "selection-advanced": false,
                "selection-mode": "blacklist",
                "selection-elements": [],
                ...(selectionExtraDefs.length > 0
                  ? Object.fromEntries(selectionExtraDefs.map((d) => [d.key, []]))
                  : {}),
              })
            }
          >
            <div className="panel-body">
              <PropertyRow
                label="传递给其他组件"
                tooltip={SHANHAIBI_TOOLTIPS.elementDataSelectionOut}
                switchRow
                disabled={disabled}
              >
                <Switch
                  size="sm"
                  checked={selectionOut}
                  disabled={disabled}
                  aria-label="传递给其他组件"
                  onCheckedChange={(checked) => patchOptions({ "selection-out": checked })}
                />
              </PropertyRow>
              <PropertyRow
                label="接收其他组件传递"
                tooltip={SHANHAIBI_TOOLTIPS.elementDataSelectionIn}
                switchRow
                disabled={disabled}
              >
                <Switch
                  size="sm"
                  checked={selectionIn}
                  disabled={disabled}
                  aria-label="接收其他组件传递"
                  onCheckedChange={(checked) => patchOptions({ "selection-in": checked })}
                />
              </PropertyRow>
              {selectionIn &&
                selectionExtraDefs.map((def) => renderSchemaDataOption(def, disabled))}
              <PropertyRow label="高级设置" disabled={disabled}>
                <div className="ml-auto">
                  <Switch
                    size="sm"
                    checked={selectionAdvanced}
                    disabled={disabled}
                    aria-label="选中传递高级设置"
                    onCheckedChange={(checked) => patchOptions({ "selection-advanced": checked })}
                  />
                </div>
              </PropertyRow>
              {selectionAdvanced && (
                <SubGroup title="传递组件选择 - 选中传递" defaultOpen>
                  <PropertyRow label="选择模式" disabled={disabled}>
                    <fieldset
                      aria-label="选中传递选择模式"
                      className="m-0 grid h-6 min-w-0 flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-[#383b42] bg-[#161719] p-0"
                    >
                      {(
                        [
                          ["blacklist", "黑名单模式"],
                          ["whitelist", "白名单模式"],
                        ] as const
                      ).map(([modeVal, modeLabel]) => {
                        const active = selectionMode === modeVal
                        return (
                          <button
                            key={modeVal}
                            type="button"
                            disabled={disabled}
                            aria-pressed={active}
                            onClick={() => patchOptions({ "selection-mode": modeVal })}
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
                  <PropertyRow label="组件名单" disabled={disabled}>
                    <LayerListPicker
                      selectedIds={selectionElements}
                      otherLayers={otherLayers}
                      disabled={disabled}
                      onChange={(next) => patchOptions({ "selection-elements": next })}
                    />
                  </PropertyRow>
                </SubGroup>
              )}
            </div>
          </InspectorSection>
        )}

        {/* 3. 数据筛选（山海鲸真实 @common 键） */}
        <InspectorSection
          title="数据筛选"
          open={isSectionOpen("filter", false)}
          onOpenChange={(open) => toggleSection("filter", open)}
          dimmed={!filterEnabled}
          switchControl={{
            checked: filterEnabled,
            disabled,
            ariaLabel: "数据筛选开关",
            onCheckedChange: (checked) => patchOptions({ filter: checked }),
          }}
          onReset={() =>
            patchOptions({
              filter: false,
              "filter-condition": "no-condition",
              "filter-data-row-num": 1,
              "filter-data-start-rows-num": 1,
              "filter-data-rows": 10,
              "filter-condition-select": "",
            })
          }
        >
          <div className={cn("panel-body", (!filterEnabled || disabled) && "pointer-events-none")}>
            <PropertyRow label="筛选条件" disabled={disabled || !filterEnabled}>
              <Select
                value={filterCondition}
                disabled={disabled || !filterEnabled}
                onValueChange={(cond) =>
                  patchOptions({
                    filter: true,
                    "filter-condition": cond,
                  })
                }
              >
                <SelectTrigger
                  size="sm"
                  aria-label="筛选条件"
                  className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectGroup>
                    {FILTER_CONDITION_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} className="text-xs">
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>

            {filterCondition === "data-row" && (
              <PropertyRow label="筛选行号" disabled={disabled || !filterEnabled}>
                <ValidatedNumberInput
                  id={`kit-filter-row-${layer.id}`}
                  value={filterRowNum}
                  min={1}
                  max={100_000}
                  step={1}
                  integer
                  disabled={disabled || !filterEnabled}
                  ariaLabel="筛选行号"
                  onCommit={(num) => patchOptions({ "filter-data-row-num": num })}
                />
              </PropertyRow>
            )}

            {filterCondition === "data-rows" && (
              <>
                <PropertyRow label="筛选起始行号" disabled={disabled || !filterEnabled}>
                  <ValidatedNumberInput
                    id={`kit-filter-start-row-${layer.id}`}
                    value={filterStartRowNum}
                    min={1}
                    max={100_000}
                    step={1}
                    integer
                    disabled={disabled || !filterEnabled}
                    ariaLabel="筛选起始行号"
                    onCommit={(num) => patchOptions({ "filter-data-start-rows-num": num })}
                  />
                </PropertyRow>
                <PropertyRow label="筛选条数" disabled={disabled || !filterEnabled}>
                  <ValidatedNumberInput
                    id={`kit-filter-rows-${layer.id}`}
                    value={filterRowsCount}
                    min={1}
                    max={100_000}
                    step={1}
                    integer
                    disabled={disabled || !filterEnabled}
                    ariaLabel="筛选条数"
                    onCommit={(num) => patchOptions({ "filter-data-rows": num })}
                  />
                </PropertyRow>
              </>
            )}

            {filterCondition === "data-condition" && (
              <PropertyRow label="数据条件" disabled={disabled || !filterEnabled}>
                <Select
                  value={filterConditionSelect || "__none__"}
                  disabled={disabled || !filterEnabled}
                  onValueChange={(val) => {
                    if (val === "__new__") {
                      onOpenDataConditionsModal?.()
                      return
                    }
                    patchOptions({
                      "filter-condition-select": val === "__none__" ? "" : val,
                    })
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="选择数据条件"
                    className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue placeholder="选择数据条件" />
                  </SelectTrigger>
                  <SelectContent position="popper" align="end">
                    <SelectGroup>
                      <SelectItem value="__none__" className="text-xs">未选择</SelectItem>
                      {dataConditions.map((cond) => (
                        <SelectItem key={cond.id} value={cond.id} className="text-xs">
                          {cond.name}
                        </SelectItem>
                      ))}
                      {onOpenDataConditionsModal && (
                        <SelectItem value="__new__" className="text-xs text-primary">
                          + 新建数据条件
                        </SelectItem>
                      )}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </PropertyRow>
            )}

            {filterCondition === "direct-judge" && (
              <>
                <PropertyRow label="数据表" disabled={disabled || !filterEnabled}>
                  <Select
                    value={kitString(effectiveOpts["filter-table"], "$current") || "$current"}
                    disabled={disabled || !filterEnabled}
                    onValueChange={(tbl) =>
                      patchOptions({ "filter-table": tbl === "$current" ? "" : tbl })
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="直接判断数据表"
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
                                key={`${ds.id}::${tbl.id}`}
                                value={`${ds.id}::${tbl.id}`}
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
                <PropertyRow label="字段" disabled={disabled || !filterEnabled}>
                  {(() => {
                    const rawFilterTable = kitString(effectiveOpts["filter-table"], "$current")
                    let judgeFields = activeFields
                    if (rawFilterTable && rawFilterTable !== "$current") {
                      const [dsId, tblId] = rawFilterTable.includes("::")
                        ? rawFilterTable.split("::")
                        : [rawFilterTable, undefined]
                      const ds = dataSources.find((d) => d.id === dsId)
                      const tbl = tblId
                        ? ds?.tables?.find((t) => t.id === tblId || t.name === tblId)
                        : ds?.tables?.[0]
                      if (tbl) {
                        const colNames = new Set<string>()
                        if (Array.isArray(tbl.columns)) {
                          for (const c of tbl.columns) {
                            const n = typeof c === "string" ? c : (c as { name?: string })?.name
                            if (n) colNames.add(n)
                          }
                        }
                        for (const r of tbl.rows ?? []) {
                          if (r && typeof r === "object") {
                            for (const k of Object.keys(r as Record<string, unknown>)) colNames.add(k)
                          }
                        }
                        if (colNames.size > 0) {
                          judgeFields = [...colNames].map((col) => ({
                            uid: col,
                            alias: col,
                            type: "string" as const,
                          }))
                        }
                      }
                    }
                    return (
                      <Select
                        value={kitString(effectiveOpts["filter-table-field"], "") || "__none__"}
                        disabled={disabled || !filterEnabled}
                        onValueChange={(f) =>
                          patchOptions({ "filter-table-field": f === "__none__" ? "" : f })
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
                            {judgeFields.map((f) => (
                              <SelectItem key={f.uid} value={f.uid} className="text-xs">
                                {f.alias || f.uid}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    )
                  })()}
                </PropertyRow>
                <PropertyRow label="条件" disabled={disabled || !filterEnabled}>
                  <Select
                    value={kitString(effectiveOpts["filter-table-field-condition"], "eq") || "eq"}
                    disabled={disabled || !filterEnabled}
                    onValueChange={(op) => patchOptions({ "filter-table-field-condition": op })}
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
                {(() => {
                  const directOp = kitString(effectiveOpts["filter-table-field-condition"], "eq")
                  if (directOp === "empty" || directOp === "notEmpty") return null
                  return (
                    <PropertyRow label="值" disabled={disabled || !filterEnabled}>
                      <Input
                        value={kitString(effectiveOpts["filter-table-field-value"], "")}
                        disabled={disabled || !filterEnabled}
                        placeholder="请输入..."
                        aria-label="直接判断值"
                        onChange={(e) =>
                          patchOptions({ "filter-table-field-value": e.target.value })
                        }
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                      />
                    </PropertyRow>
                  )
                })()}
              </>
            )}
          </div>
        </InspectorSection>

        {/* 4. 数据条件字段（山海鲸真实 `data-condition-fields`） */}
        <InspectorSection
          title="数据条件字段"
          open={isSectionOpen("conditionFields", false)}
          onOpenChange={(open) => toggleSection("conditionFields", open)}
          locked={conditionLocked}
          onToggleLock={() => setConditionLocked((v) => !v)}
          onReset={() => patchOptions({ "data-condition-fields": [] })}
        >
          <div
            className={cn(
              "panel-body",
              (disabled || conditionLocked) && "pointer-events-none opacity-60",
            )}
          >
            <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-2 py-0.5">
              <span className="truncate pt-1.5 text-[11px] text-muted-foreground">数据条件字段</span>
              <div className="flex min-w-0 flex-col gap-1">
                {conditionBindings.map((item, idx) => {
                  const fieldMeta = activeFields.find((f) => f.uid === item.uid)
                  const label = fieldMeta?.alias ?? item.uid
                  return (
                    <div
                      key={`${item.uid}-${idx}`}
                      className="flex h-7 items-center gap-1 rounded-[2px] border border-input bg-background px-2 text-[11px] text-foreground"
                    >
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                      <button
                        type="button"
                        disabled={disabled || conditionLocked}
                        aria-label={`移除条件字段 ${label}`}
                        onClick={() =>
                          patchOptions({
                            "data-condition-fields": conditionBindings
                              .filter((_, i) => i !== idx)
                              .map((b) => makeFieldObject(b.uid, b.summary)),
                          })
                        }
                        className="inline-flex size-4 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    </div>
                  )
                })}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      disabled={disabled || conditionLocked}
                      className="flex h-7 w-full items-center justify-between rounded-[2px] border border-input bg-background px-2 text-left text-[11px] text-muted-foreground hover:border-ring"
                    >
                      <span className="truncate">拖入数据字段</span>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    <DropdownMenuGroup>
                      {activeFields.map((f) => (
                        <DropdownMenuItem
                          key={f.uid}
                          onSelect={() => {
                            if (conditionBindings.some((b) => b.uid === f.uid)) return
                            patchOptions({
                              "data-condition-fields": [
                                ...conditionBindings.map((b) =>
                                  makeFieldObject(b.uid, b.summary),
                                ),
                                makeFieldObject(f.uid, ""),
                              ],
                            })
                          }}
                          className="text-xs"
                        >
                          {f.alias}
                        </DropdownMenuItem>
                      ))}
                      {onOpenDataConditionsModal ? (
                        <DropdownMenuItem
                          onSelect={onOpenDataConditionsModal}
                          className="text-xs text-primary"
                        >
                          + 新建数据条件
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

      {/* 下半区：底部停靠「看板公共数据 | 组件自有数据」 */}
      <div className="flex h-[320px] min-h-[220px] shrink-0 flex-col border-t border-border bg-background">
        <div
          role="tablist"
          aria-label="组件数据来源切换"
          className="flex h-9 shrink-0 items-center gap-4 border-b border-border bg-card px-3"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sourceMode === "public"}
            disabled={disabled}
            onClick={() => {
              setSourceMode("public")
              patchOptions({
                __dt_source_mode: "public",
                ...(selectedSource ? { __dt_public_source_id: selectedSource.id } : {}),
                ...(selectedPublicTable?.id ? { __dt_public_table_id: selectedPublicTable.id } : {}),
              })
            }}
            className={cn(
              "relative flex h-full items-center text-xs transition-colors",
              sourceMode === "public"
                ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary"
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
            onClick={() => {
              setSourceMode("local")
              patchOptions({ __dt_source_mode: "local" })
            }}
            className={cn(
              "relative flex h-full items-center text-xs transition-colors",
              sourceMode === "local"
                ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            组件自有数据
          </button>
        </div>

        {sourceMode === "public" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            {dataSources.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground">
                <span className="text-xs">暂无看板公共数据源</span>
                {onOpenDataSourceModal ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    className="h-7 rounded-[2px] border-dashed text-xs"
                    onClick={() => onOpenDataSourceModal("add")}
                  >
                    <Database data-icon="inline-start" aria-hidden="true" />
                    连接公共数据
                  </Button>
                ) : null}
              </div>
            ) : (
              <>
                <div className="flex shrink-0 items-center gap-1 border-b border-border bg-card/50 px-2 py-1.5">
                  <Select
                    value={selectedSource?.id ?? ""}
                    disabled={disabled}
                    onValueChange={(id) => {
                      setPublicSourceId(id)
                      patchOptions({
                        __dt_source_mode: "public",
                        __dt_public_source_id: id,
                        __dt_public_table_id: undefined,
                      })
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="选择公共数据源"
                      className="h-6 min-w-0 flex-1 rounded-[2px] text-[11px] data-[size=sm]:h-6"
                    >
                      <SelectValue placeholder="选择公共数据源" />
                    </SelectTrigger>
                    <SelectContent position="popper" align="start">
                      <SelectGroup>
                        {dataSources.map((s) => (
                          <SelectItem key={s.id} value={s.id} className="text-xs">
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  {publicTables.length > 1 ? (
                    <Select
                      value={publicTableId}
                      disabled={disabled}
                      onValueChange={(tid) => patchOptions({ __dt_public_table_id: tid })}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="选择公共数据表"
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

                <label className="flex h-7 shrink-0 cursor-pointer items-center gap-2 border-b border-border bg-background px-2.5 text-[11px] text-foreground select-none">
                  <input
                    type="checkbox"
                    checked={carouselEnabled}
                    disabled={disabled}
                    aria-label="开启数据逐条轮播"
                    onChange={(e) => patchOptions({ __dt_row_carousel: e.target.checked })}
                    className="size-3.5 rounded-[2px] border border-border accent-primary"
                  />
                  <span>开启数据逐条轮播</span>
                </label>

                <div className="min-h-0 flex-1 overflow-auto bg-background">
                  <table className="w-full min-w-max border-collapse text-[11px] tabular-nums">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th
                          aria-label="行号"
                          className="w-8 border-r border-b border-border bg-card px-1 py-1 text-center font-normal text-muted-foreground"
                        >
                          <span className="sr-only">行号</span>
                        </th>
                        {visiblePublicFields.map((field) => {
                          const isBound = boundUidSet.has(field.uid)
                          const typeInfo = COLUMN_TYPE_META[field.type] ?? COLUMN_TYPE_META.string
                          return (
                            <ContextMenu key={field.uid}>
                              <ContextMenuTrigger asChild>
                                <th
                                  aria-label={field.alias}
                                  draggable={!disabled}
                                  onDragStart={(event) => {
                                    event.dataTransfer.setData("text/plain", field.uid)
                                    event.dataTransfer.effectAllowed = "copy"
                                  }}
                                  title="拖拽列头到上方字段设置，右键可重命名或修改类型"
                                  className={cn(
                                    "min-w-[96px] cursor-grab border-r border-b border-border px-1.5 py-1 text-left font-medium transition-colors select-none",
                                    isBound ? "bg-[#1a73e8] text-white" : "bg-card text-foreground",
                                  )}
                                >
                                  {renamingPublicCol?.oldName === field.uid ? (
                                    <input
                                      ref={publicRenameInputRef}
                                      value={renamingPublicCol.draft}
                                      aria-label="重命名公共字段"
                                      onChange={(e) =>
                                        setRenamingPublicCol({
                                          oldName: field.uid,
                                          draft: e.target.value,
                                        })
                                      }
                                      onBlur={() => {
                                        handleUpdatePublicColumn(field.uid, {
                                          alias: renamingPublicCol.draft,
                                        })
                                        setRenamingPublicCol(null)
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault()
                                          handleUpdatePublicColumn(field.uid, {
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
                                      <span
                                        className={cn(
                                          "inline-flex size-3.5 shrink-0 items-center justify-center rounded-[2px] border",
                                          isBound
                                            ? "border-white/80 bg-white/15 text-white"
                                            : "border-muted-foreground/50 bg-transparent text-transparent",
                                        )}
                                      >
                                        <Check className="size-2.5 stroke-[3]" aria-hidden="true" />
                                      </span>
                                      <span className="min-w-0 flex-1 truncate">{field.alias}</span>
                                      <span
                                        className={cn(
                                          "shrink-0 font-mono text-[10px] font-normal",
                                          isBound ? "text-white/80" : "text-muted-foreground",
                                        )}
                                      >
                                        {typeInfo.code}
                                      </span>
                                    </div>
                                  )}
                                </th>
                              </ContextMenuTrigger>
                              <ContextMenuContent className="w-36">
                                <ContextMenuItem
                                  disabled={disabled || !onUpdatePublicTableSchema}
                                  onSelect={() => {
                                    setRenamingPublicCol({ oldName: field.uid, draft: field.alias })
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
                                      ["string", "number", "array", "date", "boolean"] as ColumnDataType[]
                                    ).map((t) => (
                                      <ContextMenuItem
                                        key={t}
                                        onSelect={() =>
                                          handleUpdatePublicColumn(field.uid, { type: t })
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
                        <th aria-label="空白列" className="w-full border-b border-border bg-card">
                          <span className="sr-only">空白列</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {Array.from(
                        { length: Math.max(MIN_DISPLAY_ROWS, publicRows.length) },
                        (_, rowIdx) => {
                          const row = publicRows[rowIdx] as Record<string, unknown> | undefined
                          return (
                            <tr key={rowIdx} className="hover:bg-muted/20">
                              <td className="w-8 border-r border-b border-border/60 bg-card/40 px-1 py-0.5 text-center text-[10px] text-muted-foreground select-none">
                                {rowIdx + 1}
                              </td>
                              {visiblePublicFields.map((field) => {
                                const cell = row
                                  ? formatPreviewCellWithFallback(
                                      row[field.uid],
                                      field.uid,
                                      field.type,
                                      rawPublicRows[rowIdx],
                                      selectedPublicTable?.columnSchemas,
                                    )
                                  : { text: "", title: "" }
                                return (
                                  <td
                                    key={field.uid}
                                    title={cell.title || undefined}
                                    className="h-6 max-w-[140px] truncate border-r border-b border-border/60 px-1.5 text-[11px] text-foreground"
                                  >
                                    {cell.text}
                                  </td>
                                )
                              })}
                              <td className="border-b border-border/40" aria-hidden="true" />
                            </tr>
                          )
                        },
                      )}
                    </tbody>
                  </table>
                </div>
                <div className="shrink-0 border-t border-border/60 px-2.5 py-1 text-[10px] text-muted-foreground">
                  {publicRows.length > 0
                    ? `已连接 ${publicRows.length} 行公共数据`
                    : "当前数据源暂无数据行"}
                </div>
              </>
            )}
          </div>
        ) : !hasPrivateTable ? (
          <div className="flex min-h-0 flex-1 items-center justify-center bg-background">
            <button
              type="button"
              disabled={disabled}
              onClick={handleCreatePrivateData}
              className="inline-flex items-center gap-1.5 rounded-[2px] px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              添加数据
            </button>
          </div>
        ) : (
          <>
            {/* 开启数据逐条轮播 */}
            <label className="flex h-8 shrink-0 cursor-pointer items-center gap-2 border-b border-border bg-background px-2.5 text-xs text-foreground select-none">
              <input
                type="checkbox"
                checked={carouselEnabled}
                disabled={disabled}
                onChange={(e) => patchOptions({ __dt_row_carousel: e.target.checked })}
                className="size-3.5 rounded-[2px] border border-border accent-primary"
              />
              <span>开启数据逐条轮播</span>
            </label>

            {/* 山海鲸风格 ag-Grid 自有数据表 */}
            <div className="min-h-0 flex-1 overflow-auto bg-background">
              <table className="w-full min-w-max border-collapse text-[11px] tabular-nums">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <th
                      aria-label="行号"
                      className="w-8 border-r border-b border-border bg-card px-1 py-1 text-center font-normal text-muted-foreground"
                    >
                      <span className="sr-only">行号</span>
                    </th>
                    {fields.map((field, colIdx) => {
                      const isBound = boundUidSet.has(field.uid)
                      const typeInfo = COLUMN_TYPE_META[field.type]
                      return (
                        <ContextMenu key={field.uid}>
                          <ContextMenuTrigger asChild>
                            <th
                              aria-label={field.alias}
                              draggable={!disabled}
                              onDragStart={(event) => {
                                event.dataTransfer.setData("text/plain", field.uid)
                                event.dataTransfer.effectAllowed = "copy"
                              }}
                              title="拖拽列头到上方字段设置，右键可重命名/修改类型/插入列"
                              className={cn(
                                "min-w-[96px] cursor-grab border-r border-b border-border px-1.5 py-1 text-left font-medium transition-colors select-none",
                                isBound
                                  ? "bg-[#1a73e8] text-white"
                                  : "bg-card text-foreground",
                              )}
                            >
                              {renamingPrivateCol?.uid === field.uid ? (
                                <input
                                  ref={privateRenameInputRef}
                                  value={renamingPrivateCol.draft}
                                  aria-label="重命名自有字段"
                                  onChange={(e) =>
                                    setRenamingPrivateCol({
                                      uid: field.uid,
                                      draft: e.target.value,
                                    })
                                  }
                                  onBlur={() =>
                                    handleRenamePrivateField(field.uid, renamingPrivateCol.draft)
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault()
                                      handleRenamePrivateField(field.uid, renamingPrivateCol.draft)
                                    } else if (e.key === "Escape") {
                                      setRenamingPrivateCol(null)
                                    }
                                  }}
                                  className="h-5 w-full rounded-[1px] border border-white/80 bg-background px-1 text-[11px] text-foreground outline-none"
                                />
                              ) : (
                                <div className="flex items-center gap-1">
                                  <span
                                    className={cn(
                                      "inline-flex size-3.5 shrink-0 items-center justify-center rounded-[2px] border",
                                      isBound
                                        ? "border-white/80 bg-white/15 text-white"
                                        : "border-muted-foreground/50 bg-transparent text-transparent",
                                    )}
                                  >
                                    <Check className="size-2.5 stroke-[3]" aria-hidden="true" />
                                  </span>
                                  <span className="min-w-0 flex-1 truncate">{field.alias}</span>
                                  <span
                                    className={cn(
                                      "shrink-0 font-mono text-[10px] font-normal",
                                      isBound ? "text-white/80" : "text-muted-foreground",
                                    )}
                                  >
                                    {typeInfo.code}
                                  </span>
                                </div>
                              )}
                            </th>
                          </ContextMenuTrigger>
                          <ContextMenuContent className="w-40">
                            <ContextMenuItem
                              disabled={disabled}
                              onSelect={() => {
                                setRenamingPrivateCol({ uid: field.uid, draft: field.alias })
                                window.setTimeout(() => privateRenameInputRef.current?.focus(), 0)
                              }}
                            >
                              重命名
                            </ContextMenuItem>
                            <ContextMenuSub>
                              <ContextMenuSubTrigger disabled={disabled}>
                                修改类型 ({typeInfo.label})
                              </ContextMenuSubTrigger>
                              <ContextMenuSubContent className="w-28">
                                {(
                                  ["string", "number", "array", "date", "boolean"] as ColumnDataType[]
                                ).map((t) => (
                                  <ContextMenuItem
                                    key={t}
                                    onSelect={() => handleChangePrivateFieldType(field.uid, t)}
                                  >
                                    {`${COLUMN_TYPE_META[t].label} (${COLUMN_TYPE_META[t].code})`}
                                  </ContextMenuItem>
                                ))}
                              </ContextMenuSubContent>
                            </ContextMenuSub>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                              disabled={disabled}
                              onSelect={() => handleInsertPrivateColumn(colIdx, "left")}
                            >
                              在左侧插入列
                            </ContextMenuItem>
                            <ContextMenuItem
                              disabled={disabled}
                              onSelect={() => handleInsertPrivateColumn(colIdx, "right")}
                            >
                              在右侧插入列
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                              variant="destructive"
                              disabled={disabled || fields.length <= 1}
                              onSelect={() => handleDeletePrivateColumn(colIdx)}
                            >
                              删除
                            </ContextMenuItem>
                          </ContextMenuContent>
                        </ContextMenu>
                      )
                    })}
                    <th aria-label="空白列" className="w-full border-b border-border bg-card">
                      <span className="sr-only">空白列</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: displayRowCount }, (_, rowIdx) => {
                    const row = rawRows[rowIdx]
                    return (
                      <ContextMenu key={rowIdx}>
                        <ContextMenuTrigger asChild>
                          <tr className="hover:bg-muted/20">
                            <td className="w-8 border-r border-b border-border/60 bg-card/40 px-1 py-0.5 text-center text-[10px] text-muted-foreground select-none">
                              {rowIdx + 1}
                            </td>
                            {fields.map((field, colIdx) => {
                              const cellText = row !== undefined ? readCell(row, field, colIdx) : ""
                              const isEditing =
                                editingCell?.row === rowIdx && editingCell?.colIdx === colIdx
                              return (
                                <td
                                  key={field.uid}
                                  className="h-6 border-r border-b border-border/60 p-0 text-foreground"
                                  onDoubleClick={() => {
                                    if (disabled) return
                                    setEditingCell({ row: rowIdx, colIdx, draft: cellText })
                                    requestAnimationFrame(() => cellInputRef.current?.select())
                                  }}
                                >
                                  {isEditing ? (
                                    <input
                                      ref={cellInputRef}
                                      type="text"
                                      value={editingCell.draft}
                                      aria-label={`编辑第 ${rowIdx + 1} 行 ${field.alias}`}
                                      onChange={(e) =>
                                        setEditingCell((prev) =>
                                          prev ? { ...prev, draft: e.target.value } : null,
                                        )
                                      }
                                      onBlur={commitCellEdit}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") commitCellEdit()
                                        if (e.key === "Escape") setEditingCell(null)
                                      }}
                                      className="h-full w-full bg-background px-1.5 text-[11px] text-foreground outline-none ring-1 ring-inset ring-primary"
                                    />
                                  ) : (
                                    <div className="flex h-6 items-center truncate px-1.5 text-[11px]">
                                      {cellText}
                                    </div>
                                  )}
                                </td>
                              )
                            })}
                            <td className="border-b border-border/40" aria-hidden="true">
                              <span className="sr-only">空</span>
                            </td>
                          </tr>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="w-36">
                          <ContextMenuItem
                            disabled={disabled}
                            onSelect={() => handleInsertPrivateRow(rowIdx)}
                          >
                            在下方插入行
                          </ContextMenuItem>
                          <ContextMenuItem
                            variant="destructive"
                            disabled={disabled || rowIdx >= rawRows.length}
                            onSelect={() => handleDeletePrivateRow(rowIdx)}
                          >
                            {`删除第 ${rowIdx + 1} 行`}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
