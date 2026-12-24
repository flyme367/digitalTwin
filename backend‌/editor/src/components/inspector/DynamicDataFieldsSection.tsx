import { useState } from "react"
import { ExternalLink, X } from "lucide-react"
import { InspectorSection } from "@/components/inspector/primitives"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { DataSourceDef } from "@/lib/api"
import type { OptionRoleMetaMap } from "@/lib/editorTypes"

export type DataSourceFieldOption = {
  token: string
  sourceId: string
  sourceName: string
  tableId?: string
  tableName?: string
  fieldName: string
  sampleVal: unknown
}

/** 扫描所有数据源的全部数据表/Sheet 以及全部行的并集字段（解决仅扫描 tables[0].rows[0] 遗漏多 Sheet/多表问题） */
export function collectAllDataSourceFields(
  dataSources: readonly DataSourceDef[],
): DataSourceFieldOption[] {
  const out: DataSourceFieldOption[] = []
  for (const ds of dataSources) {
    const tables = Array.isArray(ds.tables) ? ds.tables : []
    const multiTable = tables.length > 1
    if (tables.length > 0) {
      for (const tbl of tables) {
        const tblName = tbl.name || tbl.id || "表1"
        const seenCols = new Map<string, unknown>()
        if (Array.isArray(tbl.columns)) {
          for (const col of tbl.columns) {
            const colName = typeof col === "string" ? col : (col as { name?: string })?.name
            if (colName && !seenCols.has(colName)) {
              seenCols.set(colName, "")
            }
          }
        }
        if (Array.isArray(tbl.columnSchemas)) {
          for (const schema of tbl.columnSchemas) {
            const colName = schema?.originalName || schema?.name
            if (colName && !seenCols.has(colName)) {
              seenCols.set(colName, "")
            }
          }
        }
        const rows = Array.isArray(tbl.rows) ? tbl.rows : []
        for (const row of rows) {
          if (!row || typeof row !== "object" || Array.isArray(row)) continue
          for (const [col, val] of Object.entries(row as Record<string, unknown>)) {
            const existing = seenCols.get(col)
            if (
              !seenCols.has(col) ||
              ((existing === "" || existing === null || existing === undefined) &&
                val !== "" &&
                val !== null &&
                val !== undefined)
            ) {
              seenCols.set(col, val)
            }
          }
        }
        for (const [col, val] of seenCols.entries()) {
          out.push({
            token: multiTable ? `${ds.name}.${tblName}.${col}` : `${ds.name}.${col}`,
            sourceId: ds.id,
            sourceName: ds.name,
            tableId: tbl.id,
            tableName: tblName,
            fieldName: col,
            sampleVal: val,
          })
        }
      }
    } else if (ds.sampleJson) {
      try {
        const parsed: unknown = JSON.parse(ds.sampleJson)
        if (Array.isArray(parsed)) {
          const seenCols = new Map<string, unknown>()
          for (const item of parsed) {
            if (!item || typeof item !== "object" || Array.isArray(item)) continue
            for (const [col, val] of Object.entries(item as Record<string, unknown>)) {
              if (!seenCols.has(col) || (seenCols.get(col) == null && val != null)) {
                seenCols.set(col, val)
              }
            }
          }
          for (const [col, val] of seenCols.entries()) {
            out.push({
              token: `${ds.name}.${col}`,
              sourceId: ds.id,
              sourceName: ds.name,
              fieldName: col,
              sampleVal: val,
            })
          }
        }
      } catch {
        // ignore invalid sampleJson
      }
    }
  }
  return out
}

/** 右侧「数据」面板中的 `动态数据字段` 一级配置区，使用统一 InspectorSection */
export function DynamicDataFieldsSection({
  meta,
  dataSources,
  disabled = false,
  title = "动态数据字段",
  onUpdateMeta,
  onApplyBoundFieldValue,
}: {
  meta?: OptionRoleMetaMap
  dataSources: readonly DataSourceDef[]
  disabled?: boolean
  title?: string
  onUpdateMeta: (updater: (prev: OptionRoleMetaMap) => OptionRoleMetaMap) => void
  onApplyBoundFieldValue?: (optionKey: string, value: unknown) => void
}) {
  const [sectionOpen, setSectionOpen] = useState(true)
  const [sectionLocked, setSectionLocked] = useState(false)
  const entries = Object.values(meta?.relatedFields ?? {})
  if (entries.length === 0) return null

  const effectiveDisabled = disabled || sectionLocked
  const availableFields = collectAllDataSourceFields(dataSources)

  return (
    <InspectorSection
      title={title}
      open={sectionOpen}
      onOpenChange={setSectionOpen}
      locked={sectionLocked}
      onToggleLock={() => setSectionLocked((v) => !v)}
      menuDisabled={disabled}
      onReset={() => {
        if (effectiveDisabled) return
        onUpdateMeta((prev) => ({
          ...prev,
          relatedFields: Object.fromEntries(
            Object.entries(prev.relatedFields ?? {}).map(([key, item]) => [
              key,
              {
                ...item,
                boundField: "",
                boundSourceId: undefined,
                boundTableId: undefined,
                boundTableName: undefined,
              },
            ]),
          ),
        }))
      }}
    >
      <div className="flex flex-col gap-2 px-2.5 py-2">
        {entries.map((entry) => {
          const matchedOption = entry.boundField
            ? availableFields.find(
                (f) =>
                  (entry.boundSourceId ? f.sourceId === entry.boundSourceId : true) &&
                  (entry.boundTableId ? f.tableId === entry.boundTableId : true) &&
                  (f.token === entry.boundField || f.fieldName === entry.boundField),
              )
            : undefined
          const previewSample = matchedOption?.sampleVal
          const previewText =
            previewSample !== undefined && previewSample !== null && String(previewSample).trim() !== ""
              ? String(previewSample).trim()
              : null
          const isColorPreview =
            Boolean(previewText) &&
            (/^#[\da-fA-F]{3,8}$/.test(previewText!) ||
              /^rgba?\(/i.test(previewText!) ||
              /^(linear|radial)-gradient\(/i.test(previewText!))
          return (
          <div key={entry.key} className="panel-subgroup">
            <div className="panel-subgroup-header justify-between gap-1.5">
              <span className="truncate text-xs">▾ 字段设置 - {entry.label}</span>
              <div className="flex shrink-0 items-center gap-1">
                {previewText ? (
                  <span
                    title={`首行实时值: ${previewText}`}
                    className="inline-flex max-w-[96px] items-center gap-1 rounded-[2px] border border-border/70 bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-foreground/85"
                  >
                    {isColorPreview ? (
                      <span
                        className="size-2.5 shrink-0 rounded-[1px] border border-white/25"
                        style={{ background: previewText }}
                        aria-hidden="true"
                      />
                    ) : null}
                    <span className="truncate">{previewText}</span>
                  </span>
                ) : null}
                <button
                  type="button"
                  title="移除数据字段"
                  aria-label={`移除数据字段 ${entry.label}`}
                  disabled={effectiveDisabled}
                  onClick={() => {
                    if (entry.originalStaticValue !== undefined) {
                      onApplyBoundFieldValue?.(entry.key, entry.originalStaticValue)
                    }
                    onUpdateMeta((prev) => {
                      const next = { ...prev.relatedFields }
                      delete next[entry.key]
                      return { ...prev, relatedFields: next }
                    })
                  }}
                  className="flex size-4 items-center justify-center text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2 px-2.5 pb-2.5">
              <span className="w-[64px] shrink-0 text-xs text-[var(--editor-text-regular)]">
                数据字段
              </span>
              <div className="relative flex min-w-0 flex-1 items-center gap-1">
                <Input
                  value={entry.boundField ?? ""}
                  disabled={effectiveDisabled}
                  placeholder="拖入数据字段"
                  aria-label={`${entry.label}数据字段`}
                  onDragOver={(event) => {
                    if (effectiveDisabled) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = "copy"
                  }}
                  onDrop={(event) => {
                    if (effectiveDisabled) return
                    event.preventDefault()
                    const rawField =
                      event.dataTransfer.getData("application/x-dt-data-field") ||
                      event.dataTransfer.getData("text/plain")
                    const nextField = rawField.trim()
                    if (!nextField) return
                    const matched = availableFields.find(
                      (f) => f.token === nextField || f.fieldName === nextField,
                    )
                    onUpdateMeta((prev) => ({
                      ...prev,
                      relatedFields: {
                        ...prev.relatedFields,
                        [entry.key]: {
                          ...entry,
                          boundField: matched ? matched.token : nextField,
                          boundSourceId: matched?.sourceId,
                          boundTableId: matched?.tableId,
                          boundTableName: matched?.tableName,
                        },
                      },
                    }))
                    if (matched && onApplyBoundFieldValue) {
                      onApplyBoundFieldValue(entry.key, matched.sampleVal)
                    }
                  }}
                  onChange={(event) => {
                    const nextField = event.target.value
                    const matched = availableFields.find(
                      (f) => f.token === nextField || f.fieldName === nextField,
                    )
                    onUpdateMeta((prev) => ({
                      ...prev,
                      relatedFields: {
                        ...prev.relatedFields,
                        [entry.key]: {
                          ...entry,
                          boundField: nextField,
                          boundSourceId: matched?.sourceId,
                          boundTableId: matched?.tableId,
                          boundTableName: matched?.tableName,
                        },
                      },
                    }))
                    if (matched && onApplyBoundFieldValue) {
                      onApplyBoundFieldValue(entry.key, matched.sampleVal)
                    }
                  }}
                  className="h-6 min-w-0 flex-1 rounded-[2px] border-[#545556] bg-[#161719] px-2 text-xs"
                />
                {availableFields.length > 0 && (
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-xs"
                        disabled={effectiveDisabled}
                        title="选择已有数据源字段"
                        aria-label={`选择${entry.label}数据源字段`}
                        className="size-6 shrink-0 rounded-[2px]"
                      >
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-52 p-1">
                      <div className="flex max-h-48 flex-col overflow-y-auto">
                        {availableFields.map((f) => (
                          <button
                            key={`${f.sourceId}:${f.tableId ?? f.tableName ?? ""}:${f.fieldName}`}
                            type="button"
                            onClick={() => {
                              onUpdateMeta((prev) => ({
                                ...prev,
                                relatedFields: {
                                  ...prev.relatedFields,
                                  [entry.key]: {
                                    ...entry,
                                    boundField: f.token,
                                    boundSourceId: f.sourceId,
                                    boundTableId: f.tableId,
                                    boundTableName: f.tableName,
                                  },
                                },
                              }))
                              onApplyBoundFieldValue?.(entry.key, f.sampleVal)
                            }}
                            className="flex items-center justify-between rounded-[2px] px-2 py-1 text-left text-xs hover:bg-secondary"
                          >
                            <span className="truncate">{f.token}</span>
                            <span className="ml-2 shrink-0 font-mono text-[10px] text-muted-foreground">
                              {String(f.sampleVal)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </PopoverContent>
                  </Popover>
                )}
              </div>
            </div>
          </div>
          )
        })}
      </div>
    </InspectorSection>
  )
}
