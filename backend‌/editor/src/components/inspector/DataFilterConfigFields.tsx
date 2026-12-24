import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { DataConditionDef, DataSourceDef } from "@/lib/api"
import {
  CONDITION_OPERATORS,
} from "@/lib/data/operations"
import { resolveStaticSourceTables } from "@/lib/dataEngine"
import type { WidgetConfig } from "@/lib/editorTypes"

function getColumnsForCompositeSource(
  compositeId: string | undefined,
  dataSources: readonly DataSourceDef[],
): string[] {
  const raw = (compositeId ?? "").trim()
  if (!raw || raw === "$current") return []
  const colonIdx = raw.indexOf(":")
  const srcId = colonIdx > 0 ? raw.slice(0, colonIdx).trim() : raw
  const tblId = colonIdx > 0 ? raw.slice(colonIdx + 1).trim() : ""
  const ds = dataSources.find((d) => d.id === srcId || d.name === srcId)
  if (!ds) return []
  const tables = resolveStaticSourceTables(ds)
  const tbl =
    (tblId ? tables.find((t: { id?: string; name?: string }) => t.id === tblId || t.name === tblId) : undefined) ?? tables[0]
  if (!tbl) return []
  if (Array.isArray(tbl.columns) && tbl.columns.length > 0) {
    return tbl.columns.map(String)
  }
  const firstRow = tbl.rows?.[0]
  return firstRow && typeof firstRow === "object" ? Object.keys(firstRow) : []
}

/**
 * Shared 5-mode data filter parameter fields used by Media, 2D Map, and Native widget inspectors
 * (`DEF-BOARD-28` / `DEF-BOARD-41` / `DEF-CHART-05`).
 */
export function DataFilterConfigFields({
  widgetConfig,
  dataSources,
  dataConditions,
  disabled = false,
  modeAriaLabel = "筛选方式",
  onPatch,
}: {
  widgetConfig: Partial<WidgetConfig> | undefined
  dataSources: readonly DataSourceDef[]
  dataConditions: readonly DataConditionDef[]
  disabled?: boolean
  modeAriaLabel?: string
  onPatch: (patch: Partial<WidgetConfig>) => void
}) {
  const mode = widgetConfig?.dataFilterMode ?? "no-condition"
  const rawSource = widgetConfig?.dataFilterSourceId ?? ""
  const rawTable = widgetConfig?.dataFilterTableId ?? ""
  const compositeSource = rawSource
    ? rawTable
      ? `${rawSource}:${rawTable}`
      : rawSource
    : "$current"
  const directColumns = getColumnsForCompositeSource(
    compositeSource === "$current" ? widgetConfig?.dataBinding?.sourceId : compositeSource,
    dataSources,
  )

  return (
    <FieldGroup className="gap-1.5 px-2.5 py-2">
      <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
        <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
          筛选方式
        </FieldLabel>
        <Select
          value={mode}
          disabled={disabled}
          onValueChange={(val) =>
            onPatch({
              dataFilterEnabled: val !== "no-condition",
              dataFilterMode: val as NonNullable<WidgetConfig["dataFilterMode"]>,
            })
          }
        >
          <SelectTrigger
            size="sm"
            aria-label={modeAriaLabel}
            className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="no-condition" className="text-xs">不筛选</SelectItem>
              <SelectItem value="data-row" className="text-xs">筛选数据源指定行</SelectItem>
              <SelectItem value="data-rows" className="text-xs">筛选数据源指定条数</SelectItem>
              <SelectItem value="data-condition" className="text-xs">选择数据条件</SelectItem>
              <SelectItem value="direct-judge" className="text-xs">直接判断</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>

      {mode === "data-row" && (
        <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
          <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
            行号
          </FieldLabel>
          <Input
            type="number"
            min={1}
            step={1}
            disabled={disabled}
            aria-label="指定行号"
            value={widgetConfig?.dataFilterRowNum ?? widgetConfig?.dataFilterValue ?? "1"}
            className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
            onChange={(e) => {
              const num = Math.max(1, Math.trunc(Number(e.target.value) || 1))
              onPatch({ dataFilterRowNum: num, dataFilterValue: String(num) })
            }}
          />
        </Field>
      )}

      {mode === "data-rows" && (
        <>
          <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
            <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
              起始行
            </FieldLabel>
            <Input
              type="number"
              min={1}
              step={1}
              disabled={disabled}
              aria-label="起始行号"
              value={widgetConfig?.dataFilterStartRowNum ?? 1}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => {
                const num = Math.max(1, Math.trunc(Number(e.target.value) || 1))
                onPatch({ dataFilterStartRowNum: num })
              }}
            />
          </Field>
          <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
            <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
              条数
            </FieldLabel>
            <Input
              type="number"
              min={0}
              step={1}
              disabled={disabled}
              aria-label="筛选条数"
              value={widgetConfig?.dataFilterRowsCount ?? widgetConfig?.dataFilterValue ?? "10"}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => {
                const num = Math.max(0, Math.trunc(Number(e.target.value) || 0))
                onPatch({ dataFilterRowsCount: num, dataFilterValue: String(num) })
              }}
            />
          </Field>
        </>
      )}

      {mode === "data-condition" && (
        <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
          <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
            数据条件
          </FieldLabel>
          <Select
            value={widgetConfig?.dataFilterConditionId || "__none__"}
            disabled={disabled}
            onValueChange={(val) =>
              onPatch({ dataFilterConditionId: val === "__none__" ? "" : val })
            }
          >
            <SelectTrigger
              size="sm"
              aria-label="选择数据条件"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
            >
              <SelectValue placeholder="请选择数据条件..." />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="__none__" className="text-xs">请选择...</SelectItem>
                {dataConditions.map((cond) => (
                  <SelectItem key={cond.id} value={cond.id} className="text-xs">
                    {cond.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      )}

      {mode === "direct-judge" && (
        <>
          <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
            <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
              数据表
            </FieldLabel>
            <Select
              value={compositeSource}
              disabled={disabled}
              onValueChange={(val) => {
                if (val === "$current") {
                  onPatch({ dataFilterSourceId: "", dataFilterTableId: "" })
                  return
                }
                const colonIdx = val.indexOf(":")
                if (colonIdx > 0) {
                  onPatch({
                    dataFilterSourceId: val.slice(0, colonIdx),
                    dataFilterTableId: val.slice(colonIdx + 1),
                  })
                } else {
                  onPatch({ dataFilterSourceId: val, dataFilterTableId: "" })
                }
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label="筛选数据源"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue placeholder="当前组件数据" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="$current" className="text-xs">当前组件数据</SelectItem>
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
          </Field>
          <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
            <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
              字段
            </FieldLabel>
            {directColumns.length > 0 ? (
              <Select
                value={widgetConfig?.dataFilterField || "__none__"}
                disabled={disabled}
                onValueChange={(val) =>
                  onPatch({ dataFilterField: val === "__none__" ? "" : val })
                }
              >
                <SelectTrigger
                  size="sm"
                  aria-label="直接判断字段"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue placeholder="请选择字段..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="__none__" className="text-xs">请选择...</SelectItem>
                    {directColumns.map((col) => (
                      <SelectItem key={col} value={col} className="text-xs">
                        {col}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            ) : (
              <Input
                value={widgetConfig?.dataFilterField ?? ""}
                disabled={disabled}
                aria-label="直接判断字段"
                placeholder="输入字段名"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => onPatch({ dataFilterField: e.target.value })}
              />
            )}
          </Field>
          <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
            <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
              条件
            </FieldLabel>
            <Select
              value={widgetConfig?.dataFilterOperator ?? "eq"}
              disabled={disabled}
              onValueChange={(val) => onPatch({ dataFilterOperator: val })}
            >
              <SelectTrigger
                size="sm"
                aria-label="直接判断条件"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {CONDITION_OPERATORS.map((op) => (
                    <SelectItem key={op.value} value={op.value} className="text-xs">
                      {op.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
            <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
              比较值
            </FieldLabel>
            <Input
              value={widgetConfig?.dataFilterDirectValue ?? widgetConfig?.dataFilterValue ?? ""}
              disabled={disabled}
              aria-label="直接判断值"
              placeholder="输入比较值"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) =>
                onPatch({
                  dataFilterDirectValue: e.target.value,
                  dataFilterValue: e.target.value,
                })
              }
            />
          </Field>
        </>
      )}
    </FieldGroup>
  )
}
