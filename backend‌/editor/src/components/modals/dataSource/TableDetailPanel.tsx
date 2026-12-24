import { useEffect, useId, useMemo, useRef, useState } from "react"
import { ArrowLeft, Pencil, Plus, Table2, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type {
  DataColumnSchema,
  DataColumnType,
  DataRefreshPolicy,
  DataSourceDef,
  DataTableDef,
  DataTableTransformStep,
} from "@/lib/api"
import {
  READ_ONLY_DATA_NOTICE,
  applyColumnSchemasToTable,
  inferColumnsMeta,
  type ColumnDataType,
  type ResolvedTable,
} from "@/lib/dataEngine"
import { cn } from "@/lib/utils"
import {
  ALL_COLUMN_TYPE_OPTIONS,
  TEXT_SOURCE_MIN_REFRESH_NOTICE,
  UI_REFRESH_OPTIONS,
  UI_TABLE_REFRESH_OPTIONS,
  clampRefreshSecondsForSource,
  columnTypeToShortBadge,
  extractTablePreviewRows,
  formatPreviewCellWithFallback,
  handleInlineRenameEscape,
  isStaticTextRefreshSource,
  reconcileColumnSchemas,
  resolveRawTableRows,
  resolveSourcePreviewTables,
  toTableColumnSchemas,
  type ModalToastVariant,
  type UiTableRefreshPresetId,
} from "./types"

export interface TableDetailPanelProps {
  source: DataSourceDef
  table: DataTableDef
  initialSubTab?: "data" | "schema" | "transforms"
  onBack: () => void
  onRenameTable: (sourceId: string, tableId: string, nextName: string) => void
  onUpdateTableRefreshPolicy: (
    sourceId: string,
    tableId: string,
    policy: DataRefreshPolicy,
  ) => void
  onUpdateTableSchema: (
    sourceId: string,
    tableId: string,
    columnSchemas: DataColumnSchema[],
    columnTypes: Record<string, DataColumnType>,
  ) => void
  onUpdateTableTransforms?: (
    sourceId: string,
    tableId: string,
    transforms: DataTableTransformStep[],
  ) => void
  onToggleTableRowCarousel?: (sourceId: string, tableId: string, enabled: boolean) => void
  onToast?: (message: string, variant?: ModalToastVariant) => void
}

function resolveTablePresetId(policy?: DataRefreshPolicy): UiTableRefreshPresetId {
  if (!policy || policy.mode === "follow_source") return "follow_source"
  if (policy.mode === "none" || policy.enabled === false) return "none"
  if (policy.mode === "custom" || policy.presetId === "custom") return "custom"
  const byId = UI_REFRESH_OPTIONS.find((opt) => opt.id === policy.presetId)
  if (byId) return byId.id
  const sec = Number(policy.intervalSec ?? 0)
  if (sec <= 0) return "none"
  const bySec = UI_REFRESH_OPTIONS.find((opt) => opt.id !== "custom" && opt.intervalSec === sec)
  return bySec ? bySec.id : "custom"
}

export function TableDetailPanel({
  source,
  table,
  initialSubTab = "data",
  onBack,
  onRenameTable,
  onUpdateTableRefreshPolicy,
  onUpdateTableSchema,
  onUpdateTableTransforms,
  onToggleTableRowCarousel,
  onToast,
}: TableDetailPanelProps) {
  const refreshId = useId()
  const customInputId = useId()
  const [subTab, setSubTab] = useState<"data" | "schema" | "transforms">(initialSubTab)
  const [renaming, setRenaming] = useState(false)
  const [tableNameDraft, setTableNameDraft] = useState(table.name)
  const [aliasDrafts, setAliasDrafts] = useState<Record<string, string>>({})
  const [colTypeMenu, setColTypeMenu] = useState<{
    colName: string
    colIndex: number
    originalName: string
    x: number
    y: number
  } | null>(null)
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const skipRenameBlurCommitRef = useRef(false)

  useEffect(() => {
    if (!colTypeMenu || typeof window === "undefined") return
    const closeMenu = () => setColTypeMenu(null)
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        closeMenu()
      }
    }
    window.addEventListener("click", closeMenu)
    window.addEventListener("keydown", onKeyDown, true)
    return () => {
      window.removeEventListener("click", closeMenu)
      window.removeEventListener("keydown", onKeyDown, true)
    }
  }, [colTypeMenu])

  const isStaticFile = isStaticTextRefreshSource(source)
  const currentPreset = isStaticFile ? "follow_source" : resolveTablePresetId(table.refreshPolicy)
  const currentCustomSec = Math.max(
    1,
    Math.trunc(Number(table.refreshPolicy?.customSec ?? table.refreshPolicy?.intervalSec) || 10),
  )
  const [customSecDraft, setCustomSecDraft] = useState<string | null>(null)

  useEffect(() => {
    if (!renaming) return
    skipRenameBlurCommitRef.current = false
    renameInputRef.current?.focus()
    renameInputRef.current?.select()
    if (typeof window === "undefined") return
    const onWindowKeyDown = (e: KeyboardEvent) => {
      handleInlineRenameEscape({
        key: e.key,
        isRenaming: true,
        preventDefault: () => e.preventDefault(),
        stopPropagation: () => e.stopPropagation(),
        stopImmediatePropagation: () => e.stopImmediatePropagation(),
        cancelRename: () => {
          skipRenameBlurCommitRef.current = true
          setTableNameDraft(table.name)
          setRenaming(false)
        },
      })
    }
    window.addEventListener("keydown", onWindowKeyDown, true)
    return () => window.removeEventListener("keydown", onWindowKeyDown, true)
  }, [renaming, table.name])

  const { resolvedTable, schemas, rawRows } = useMemo(() => {
    const allResolved = resolveSourcePreviewTables(source)
    const matched =
      allResolved.find((t) => t.id === table.id) ??
      allResolved.find((t) => t.name === table.name) ??
      allResolved[0]

    const fallbackRows = table.rows ?? []
    const inferred = inferColumnsMeta(fallbackRows, table.columnTypes)
    const baseResolved: ResolvedTable =
      matched && (matched.rows.length > 0 || fallbackRows.length === 0)
        ? matched
        : {
            id: table.id,
            name: table.name,
            jsonPath: table.jsonPath,
            columns: table.columns?.length
              ? table.columns
              : matched?.columns.length
                ? matched.columns
                : inferred.columns,
            columnTypes: table.columnTypes ?? matched?.columnTypes ?? inferred.columnTypes,
            columnSchemas: table.columnSchemas ?? matched?.columnSchemas,
            rows: fallbackRows,
          }

    const activeSchemasSource =
      baseResolved.columns.length > 0
        ? reconcileColumnSchemas(
            baseResolved.columns,
            baseResolved.columnTypes,
            table.columnSchemas ?? source.columnSchemas,
            baseResolved.columnSchemas,
          )
        : (table.columnSchemas ?? source.columnSchemas)
    const coerced = applyColumnSchemasToTable(baseResolved, activeSchemasSource, table.transforms)

    let mergedSchemas: DataColumnSchema[]
    if (coerced.columnSchemas && coerced.columnSchemas.length > 0) {
      mergedSchemas = coerced.columnSchemas
    } else if (activeSchemasSource && activeSchemasSource.length > 0) {
      mergedSchemas = [...activeSchemasSource]
    } else {
      mergedSchemas = toTableColumnSchemas(coerced.columns, coerced.columnTypes)
    }

    const uncoercedRows = resolveRawTableRows(source, table)
    return {
      resolvedTable: coerced,
      schemas: mergedSchemas,
      rawRows: uncoercedRows.length > 0 ? uncoercedRows : baseResolved.rows,
    }
  }, [source, table])

  const totalRows = resolvedTable.rows.length
  const previewRows = useMemo(
    () => extractTablePreviewRows(resolvedTable, 100),
    [resolvedTable],
  )

  const commitTableRename = () => {
    if (skipRenameBlurCommitRef.current) {
      skipRenameBlurCommitRef.current = false
      return
    }
    const trimmed = tableNameDraft.trim()
    if (trimmed && trimmed !== table.name) {
      onRenameTable(source.id, table.id, trimmed)
    } else {
      setTableNameDraft(table.name)
    }
    setRenaming(false)
  }

  const handleRefreshPresetChange = (nextPreset: UiTableRefreshPresetId) => {
    if (nextPreset === "follow_source") {
      onUpdateTableRefreshPolicy(source.id, table.id, {
        enabled: false,
        intervalSec: 0,
        mode: "follow_source",
        presetId: "follow_source",
      })
      return
    }
    if (nextPreset === "none") {
      onUpdateTableRefreshPolicy(source.id, table.id, {
        enabled: false,
        intervalSec: 0,
        mode: "none",
        presetId: "none",
      })
      return
    }
    if (nextPreset === "custom") {
      const parsed = Number(customSecDraft ?? currentCustomSec)
      const rawSec = Number.isFinite(parsed) && parsed >= 1 ? Math.trunc(parsed) : 10
      const { seconds: sec, clamped } = clampRefreshSecondsForSource(source, rawSec)
      if (clamped && isStaticFile) {
        onToast?.(TEXT_SOURCE_MIN_REFRESH_NOTICE, "error")
      }
      setCustomSecDraft(null)
      onUpdateTableRefreshPolicy(source.id, table.id, {
        enabled: true,
        intervalSec: sec,
        customSec: sec,
        mode: "custom",
        presetId: "custom",
      })
      return
    }
    setCustomSecDraft(null)
    const opt = UI_REFRESH_OPTIONS.find((item) => item.id === nextPreset)
    const { seconds: sec, clamped } = clampRefreshSecondsForSource(source, opt?.intervalSec ?? 10)
    if (clamped && isStaticFile) {
      onToast?.(TEXT_SOURCE_MIN_REFRESH_NOTICE, "error")
    }
    onUpdateTableRefreshPolicy(source.id, table.id, {
      enabled: sec > 0,
      intervalSec: sec,
      mode: "preset",
      presetId: clamped && isStaticFile ? "10s" : nextPreset,
    })
  }

  const commitCustomSeconds = (raw: string) => {
    const parsed = Number(raw)
    const rawSec = Number.isFinite(parsed) && parsed >= 1 ? Math.trunc(parsed) : 1
    const { seconds: clamped, clamped: wasClamped } = clampRefreshSecondsForSource(source, rawSec)
    if (wasClamped && isStaticFile) {
      onToast?.(TEXT_SOURCE_MIN_REFRESH_NOTICE, "error")
    }
    setCustomSecDraft(null)
    onUpdateTableRefreshPolicy(source.id, table.id, {
      enabled: true,
      intervalSec: clamped,
      customSec: clamped,
      mode: "custom",
      presetId: "custom",
    })
  }

  const commitFieldAlias = (schema: DataColumnSchema) => {
    const orig = schema.originalName || schema.name
    const rawDraft = aliasDrafts[orig]
    const currentLabel = schema.alias?.trim() || schema.name || orig
    if (rawDraft === undefined) return
    const trimmed = rawDraft.trim()
    setAliasDrafts((prev) => {
      const next = { ...prev }
      delete next[orig]
      return next
    })
    if (!trimmed || trimmed === currentLabel) return

    const nextSchemas: DataColumnSchema[] = schemas.map((item) => {
      const itemOrig = item.originalName || item.name
      if (itemOrig !== orig) return item
      return {
        ...item,
        name: trimmed,
        originalName: itemOrig,
        ...(trimmed === itemOrig ? { alias: undefined } : { alias: trimmed }),
      }
    })
    const nextTypes: Record<string, DataColumnType> = {}
    for (const s of nextSchemas) {
      nextTypes[s.originalName || s.name] = s.type
    }
    onUpdateTableSchema(source.id, table.id, nextSchemas, nextTypes)
  }

  const handleFieldTypeChange = (
    schema: DataColumnSchema,
    nextType: ColumnDataType,
    colIndex?: number,
  ) => {
    const orig = schema.originalName || schema.name
    const canMatchIndex =
      typeof colIndex === "number" &&
      colIndex >= 0 &&
      colIndex < schemas.length &&
      (schemas[colIndex]!.originalName || schemas[colIndex]!.name) === orig
    const nextSchemas: DataColumnSchema[] = schemas.map((item, idx) => {
      if (canMatchIndex) {
        return idx === colIndex ? { ...item, type: nextType } : item
      }
      const itemOrig = item.originalName || item.name
      return itemOrig === orig ? { ...item, type: nextType } : item
    })
    const nextTypes: Record<string, DataColumnType> = {}
    for (const s of nextSchemas) {
      nextTypes[s.originalName || s.name] = s.type
    }
    onUpdateTableSchema(source.id, table.id, nextSchemas, nextTypes)
  }

  const displayColumns = resolvedTable.columns

  return (
    <div
      data-testid="ds-table-detail"
      className="structure-layer flex h-full min-h-0 flex-col gap-3 overflow-hidden p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label="返回数据源详情"
            onClick={onBack}
            className="h-7 px-2 text-xs"
          >
            <ArrowLeft className="mr-1 size-3.5" aria-hidden="true" />
            返回
          </Button>
          <span className="h-4 w-px bg-border" aria-hidden="true" />
          <Table2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
          {renaming ? (
            <Input
              ref={renameInputRef}
              value={tableNameDraft}
              aria-label="编辑数据表名称"
              data-inline-rename-input="true"
              onChange={(e) => setTableNameDraft(e.target.value)}
              onBlur={commitTableRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  commitTableRename()
                } else if (e.key === "Escape") {
                  e.preventDefault()
                  e.stopPropagation()
                  skipRenameBlurCommitRef.current = true
                  setTableNameDraft(table.name)
                  setRenaming(false)
                }
              }}
              className="h-7 w-48 text-xs font-semibold"
            />
          ) : (
            <div className="flex items-center gap-1.5">
              <h3 className="truncate text-sm font-semibold text-foreground">{table.name}</h3>
              <button
                type="button"
                aria-label="重命名数据表"
                title="重命名数据表"
                onClick={() => {
                  setTableNameDraft(table.name)
                  setRenaming(true)
                }}
                className="edit-alias-icon flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <Pencil className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
          <Badge variant="outline" className="text-[11px]">
            {source.name}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-foreground select-none">
            <input
              type="checkbox"
              checked={Boolean(table.rowCarousel)}
              aria-label="开启数据逐条轮播"
              onChange={(e) => onToggleTableRowCarousel?.(source.id, table.id, e.target.checked)}
              className="size-3.5 accent-[#1677ff]"
            />
            <span>开启数据逐条轮播</span>
          </label>
          <span className="h-4 w-px bg-border" aria-hidden="true" />
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor={refreshId} className="text-xs text-muted-foreground">
              数据刷新频率
            </Label>
            <select
              id={refreshId}
              aria-label="数据刷新频率"
              disabled={isStaticFile}
              title={isStaticFile ? "静态文件数据源按数据源统一设置刷新频率" : undefined}
              value={currentPreset}
              onChange={(e) => handleRefreshPresetChange(e.target.value as UiTableRefreshPresetId)}
              className="h-7 rounded-lg border border-input bg-input/30 px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {UI_TABLE_REFRESH_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id} className="bg-popover text-popover-foreground">
                  {opt.label}
                </option>
              ))}
            </select>

            {currentPreset === "custom" ? (
            <div className="flex items-center gap-1">
              <Label htmlFor={customInputId} className="sr-only">
                自定义表刷新间隔秒数
              </Label>
              <Input
                id={customInputId}
                type="number"
                min={1}
                aria-label="自定义表刷新频率（秒）"
                value={customSecDraft ?? String(currentCustomSec)}
                onChange={(e) => setCustomSecDraft(e.target.value)}
                onBlur={() => commitCustomSeconds(customSecDraft ?? String(currentCustomSec))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    commitCustomSeconds(customSecDraft ?? String(currentCustomSec))
                  }
                }}
                className="h-7 w-20 text-xs"
              />
              <span className="text-xs text-muted-foreground">秒</span>
            </div>
          ) : null}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="数据表视图切换" className="inline-flex rounded-lg bg-muted p-0.5">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "data"}
            onClick={() => setSubTab("data")}
            className={cn(
              "rounded-md px-3 py-1 text-xs font-medium transition-colors",
              subTab === "data"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            数据明细
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "schema"}
            onClick={() => setSubTab("schema")}
            className={cn(
              "rounded-md px-3 py-1 text-xs font-medium transition-colors",
              subTab === "schema"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            数据结构
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "transforms"}
            onClick={() => setSubTab("transforms")}
            className={cn(
              "rounded-md px-3 py-1 text-xs font-medium transition-colors",
              subTab === "transforms"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            数据整理{(table.transforms?.length ?? 0) > 0 ? ` (${table.transforms!.length})` : ""}
          </button>
        </div>

        <span
          data-testid="table-row-count-banner"
          className="rounded border border-border bg-secondary/40 px-2.5 py-1 text-xs text-muted-foreground"
        >
          {`全部${totalRows}条，预览${previewRows.length}条`}
        </span>
      </div>

      {subTab === "data" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <p className="text-[11px] text-muted-foreground">{READ_ONLY_DATA_NOTICE}</p>
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border">
            {displayColumns.length === 0 && previewRows.length === 0 ? (
              <div className="flex h-full min-h-32 items-center justify-center p-6 text-xs text-muted-foreground">
                暂无预览数据，请先在数据源配置中发送请求或导入文件。
              </div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-secondary/90 text-foreground backdrop-blur-xs">
                  <tr>
                    <th className="w-12 border-b border-r border-border px-2.5 py-1.5 text-center font-medium text-muted-foreground">
                      #
                    </th>
                    {displayColumns.map((col, colIdx) => {
                      const matchedSchema =
                        schemas[colIdx] ??
                        schemas.find(
                          (s) =>
                            (s.alias?.trim() || s.name || s.originalName) === col ||
                            s.originalName === col,
                        )
                      const targetOriginalName =
                        matchedSchema?.originalName || matchedSchema?.name || col
                      return (
                        <th
                          key={`${col}-${colIdx}`}
                          aria-label={col}
                          title="右键修改字段数据类型"
                          onContextMenu={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            setColTypeMenu({
                              colName: col,
                              colIndex: colIdx,
                              originalName: targetOriginalName,
                              x: e.clientX,
                              y: e.clientY,
                            })
                          }}
                          className="cursor-context-menu border-b border-r border-border px-2.5 py-1.5 font-medium whitespace-nowrap last:border-r-0 hover:bg-secondary"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span>{col}</span>
                            <span className="font-mono text-[10px] font-normal text-muted-foreground">
                              {columnTypeToShortBadge(resolvedTable.columnTypes[col])}
                            </span>
                          </div>
                        </th>
                      )
                    })}
                  </tr>
                </thead>
                <tbody>
                  {previewRows.map((row, rowIdx) => (
                    <tr
                      key={`row-${rowIdx}`}
                      className="border-b border-border/60 odd:bg-card/40 hover:bg-secondary/30"
                    >
                      <td className="border-r border-border/60 px-2.5 py-1.5 text-center text-muted-foreground">
                        {rowIdx + 1}
                      </td>
                      {displayColumns.map((col, colIdx) => {
                        const { text: displayText, title: titleText } =
                          formatPreviewCellWithFallback(
                            row[col],
                            col,
                            resolvedTable.columnTypes[col],
                            rawRows[rowIdx],
                            schemas,
                          )
                        return (
                          <td
                            key={`${rowIdx}-${col}-${colIdx}`}
                            className="max-w-xs truncate border-r border-border/60 px-2.5 py-1.5 text-foreground/90 last:border-r-0"
                            title={titleText}
                          >
                            {displayText}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : subTab === "transforms" ? (
        <div
          data-testid="table-transforms-panel"
          className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto rounded-lg border border-border p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              数据整理步骤按顺序作用于编辑、预览和发布实时帧（不修改原始数据源）
            </span>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["filter", "+ 筛选行"],
                  ["sort", "+ 排序"],
                  ["deduplicate", "+ 去重"],
                  ["fillNull", "+ 填充空值"],
                  ["replaceText", "+ 文本替换"],
                  ["computedColumn", "+ 计算列"],
                ] as const
              ).map(([stepType, label]) => (
                <Button
                  key={stepType}
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const firstCol = displayColumns[0] ?? ""
                    const id = `tf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
                    const nextStep: DataTableTransformStep =
                      stepType === "filter"
                        ? { id, type: "filter", field: firstCol, operator: "notEmpty", value: "" }
                        : stepType === "sort"
                          ? { id, type: "sort", field: firstCol, direction: "desc" }
                          : stepType === "deduplicate"
                            ? { id, type: "deduplicate", fields: firstCol ? [firstCol] : [] }
                            : stepType === "fillNull"
                              ? { id, type: "fillNull", field: firstCol, value: "0" }
                              : stepType === "replaceText"
                                ? { id, type: "replaceText", field: firstCol, search: "", replace: "" }
                                : { id, type: "computedColumn", targetField: "computed_1", expression: firstCol ? `{${firstCol}} * 1` : "" }
                    onUpdateTableTransforms?.(source.id, table.id, [
                      ...(table.transforms ?? []),
                      nextStep,
                    ])
                  }}
                  className="h-7 text-xs"
                >
                  <Plus className="mr-1 size-3" />
                  {label.replace(/^\+\s*/, "")}
                </Button>
              ))}
            </div>
          </div>

          {(table.transforms ?? []).length === 0 ? (
            <div className="flex min-h-28 items-center justify-center rounded border border-dashed border-border p-4 text-xs text-muted-foreground">
              暂无数据整理步骤，点击上方按钮添加筛选、排序、去重、空值填充、文本替换或计算列。
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {(table.transforms ?? []).map((step, idx) => {
                const updateStep = (updated: DataTableTransformStep) => {
                  const next = (table.transforms ?? []).map((s, i) => (i === idx ? updated : s))
                  onUpdateTableTransforms?.(source.id, table.id, next)
                }
                const removeStep = () => {
                  const next = (table.transforms ?? []).filter((_, i) => i !== idx)
                  onUpdateTableTransforms?.(source.id, table.id, next)
                }
                return (
                  <div
                    key={step.id ?? `${step.type}_${idx}`}
                    className="flex flex-wrap items-center gap-2 rounded border border-border bg-secondary/20 px-2.5 py-2 text-xs"
                  >
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      {idx + 1}.{" "}
                      {step.type === "filter"
                        ? "筛选"
                        : step.type === "sort"
                          ? "排序"
                          : step.type === "deduplicate"
                            ? "去重"
                            : step.type === "fillNull"
                              ? "空值填充"
                              : step.type === "replaceText"
                                ? "文本替换"
                                : "计算列"}
                    </Badge>
                    {step.type === "filter" ? (
                      <>
                        <select
                          aria-label="筛选字段"
                          value={step.field}
                          onChange={(e) => updateStep({ ...step, field: e.target.value })}
                          className="h-7 rounded border border-input bg-background px-2 text-xs"
                        >
                          {displayColumns.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                        <select
                          aria-label="筛选条件"
                          value={step.operator}
                          onChange={(e) =>
                            updateStep({ ...step, operator: e.target.value as typeof step.operator })
                          }
                          className="h-7 rounded border border-input bg-background px-2 text-xs"
                        >
                          <option value="eq">等于</option>
                          <option value="neq">不等于</option>
                          <option value="contains">包含</option>
                          <option value="notContains">不包含</option>
                          <option value="gt">大于</option>
                          <option value="gte">大于等于</option>
                          <option value="lt">小于</option>
                          <option value="lte">小于等于</option>
                          <option value="notEmpty">不为空</option>
                          <option value="empty">为空</option>
                        </select>
                        {step.operator !== "empty" && step.operator !== "notEmpty" ? (
                          <Input
                            value={step.value ?? ""}
                            onChange={(e) => updateStep({ ...step, value: e.target.value })}
                            placeholder="比较值"
                            className="h-7 w-32 text-xs"
                          />
                        ) : null}
                      </>
                    ) : step.type === "sort" ? (
                      <>
                        <select
                          aria-label="排序字段"
                          value={step.field}
                          onChange={(e) => updateStep({ ...step, field: e.target.value })}
                          className="h-7 rounded border border-input bg-background px-2 text-xs"
                        >
                          {displayColumns.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                        <select
                          aria-label="排序方向"
                          value={step.direction}
                          onChange={(e) =>
                            updateStep({ ...step, direction: e.target.value === "asc" ? "asc" : "desc" })
                          }
                          className="h-7 rounded border border-input bg-background px-2 text-xs"
                        >
                          <option value="asc">升序</option>
                          <option value="desc">降序</option>
                        </select>
                      </>
                    ) : step.type === "deduplicate" ? (
                      <Input
                        aria-label="去重字段"
                        value={(step.fields ?? []).join(",")}
                        onChange={(e) =>
                          updateStep({
                            ...step,
                            fields: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                          })
                        }
                        placeholder="按字段去重（逗号分隔，留空全行去重）"
                        className="h-7 min-w-52 flex-1 text-xs"
                      />
                    ) : step.type === "fillNull" ? (
                      <>
                        <select
                          aria-label="填充字段"
                          value={step.field}
                          onChange={(e) => updateStep({ ...step, field: e.target.value })}
                          className="h-7 rounded border border-input bg-background px-2 text-xs"
                        >
                          {displayColumns.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                        <Input
                          value={String(step.value ?? "")}
                          onChange={(e) => updateStep({ ...step, value: e.target.value })}
                          placeholder="空值替换为"
                          className="h-7 w-36 text-xs"
                        />
                      </>
                    ) : step.type === "replaceText" ? (
                      <>
                        <select
                          aria-label="替换字段"
                          value={step.field}
                          onChange={(e) => updateStep({ ...step, field: e.target.value })}
                          className="h-7 rounded border border-input bg-background px-2 text-xs"
                        >
                          {displayColumns.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                        <Input
                          value={step.search}
                          onChange={(e) => updateStep({ ...step, search: e.target.value })}
                          placeholder="查找文本"
                          className="h-7 w-28 text-xs"
                        />
                        <span className="text-muted-foreground">→</span>
                        <Input
                          value={step.replace}
                          onChange={(e) => updateStep({ ...step, replace: e.target.value })}
                          placeholder="替换为"
                          className="h-7 w-28 text-xs"
                        />
                      </>
                    ) : (
                      <>
                        <Input
                          aria-label="新列名"
                          value={step.targetField}
                          onChange={(e) => updateStep({ ...step, targetField: e.target.value })}
                          placeholder="目标列名"
                          className="h-7 w-32 text-xs"
                        />
                        <Input
                          aria-label="计算表达式"
                          value={step.expression}
                          onChange={(e) => updateStep({ ...step, expression: e.target.value })}
                          placeholder="例如：{price} * {qty} 或 {city}-{name}"
                          className="h-7 min-w-48 flex-1 font-mono text-xs"
                        />
                      </>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={`删除第 ${idx + 1} 步整理`}
                      onClick={removeStep}
                      className="ml-auto h-7 px-1.5 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border">
          {schemas.length === 0 ? (
            <div className="flex h-full min-h-32 items-center justify-center p-6 text-xs text-muted-foreground">
              暂无可识别的字段结构，请先获取或导入数据。
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-secondary/90 text-foreground">
                <tr>
                  <th className="border-b border-r border-border px-3 py-2 font-medium">字段名</th>
                  <th className="border-b border-r border-border px-3 py-2 font-medium">原始字段名</th>
                  <th className="border-b border-border px-3 py-2 font-medium">字段类型</th>
                </tr>
              </thead>
              <tbody>
                {schemas.map((col, colIdx) => {
                  const orig = col.originalName || col.name
                  const displayAlias =
                    aliasDrafts[orig] !== undefined
                      ? aliasDrafts[orig]
                      : (col.alias?.trim() || col.name || orig)
                  return (
                    <tr key={`${orig}-${colIdx}`} className="border-b border-border/60 hover:bg-secondary/20">
                      <td className="border-r border-border/60 px-3 py-1.5">
                        <Input
                          value={displayAlias}
                          aria-label={`字段名 ${orig}`}
                          onChange={(e) =>
                            setAliasDrafts((prev) => ({ ...prev, [orig]: e.target.value }))
                          }
                          onBlur={() => commitFieldAlias(col)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault()
                              commitFieldAlias(col)
                            }
                          }}
                          className="h-7 text-xs"
                        />
                      </td>
                      <td className="border-r border-border/60 px-3 py-1.5 font-mono text-muted-foreground">
                        {orig}
                      </td>
                      <td className="px-3 py-1.5">
                        <select
                          aria-label={`字段类型 ${orig}`}
                          value={col.type}
                          onChange={(e) =>
                            handleFieldTypeChange(col, e.target.value as ColumnDataType)
                          }
                          className="h-7 w-36 rounded-lg border border-input bg-input/30 px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                        >
                          {ALL_COLUMN_TYPE_OPTIONS.map((opt) => (
                            <option
                              key={opt.value}
                              value={opt.value}
                              className="bg-popover text-popover-foreground"
                            >
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {colTypeMenu ? (
        <div
          role="menu"
          tabIndex={-1}
          aria-label={`修改字段 ${colTypeMenu.colName} 数据类型`}
          style={{ left: colTypeMenu.x, top: colTypeMenu.y }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation()
              setColTypeMenu(null)
            }
          }}
          className="fixed z-[90] min-w-[144px] rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg"
        >
          <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
            修改字段类型：{colTypeMenu.colName}
          </div>
          {ALL_COLUMN_TYPE_OPTIONS.map((opt) => {
            const indexedSchema =
              colTypeMenu.colIndex >= 0 && colTypeMenu.colIndex < schemas.length
                ? schemas[colTypeMenu.colIndex]
                : undefined
            const targetSchema =
              (indexedSchema &&
              (indexedSchema.originalName || indexedSchema.name) === colTypeMenu.originalName
                ? indexedSchema
                : undefined) ??
              schemas.find(
                (s) =>
                  (s.originalName || s.name) === colTypeMenu.originalName ||
                  (s.alias?.trim() || s.name || s.originalName) === colTypeMenu.colName,
              ) ?? {
                name: colTypeMenu.colName,
                originalName: colTypeMenu.originalName,
                type: resolvedTable.columnTypes[colTypeMenu.colName] ?? "string",
              }
            const active = targetSchema.type === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  handleFieldTypeChange(targetSchema, opt.value, colTypeMenu.colIndex)
                  setColTypeMenu(null)
                  onToast?.(`字段「${colTypeMenu.colName}」已修改为${opt.label}`, "success")
                }}
                className={cn(
                  "flex w-full items-center justify-between rounded px-2 py-1.5 text-left transition-colors hover:bg-accent hover:text-accent-foreground",
                  active && "bg-primary/15 font-medium text-primary",
                )}
              >
                <span>{opt.label}</span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {columnTypeToShortBadge(opt.value)}
                </span>
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
