import { useState } from "react"
import { ExternalLink, X } from "lucide-react"
import { InspectorSection } from "@/components/inspector/primitives"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { DataSourceDef } from "@/lib/api"
import {
  extractExtensionCustomPropertyDefs,
  normalizeBoundFieldList,
} from "@/lib/cesiumCompatBridge"
import type { DevScriptEntry } from "@/lib/editorTypes"
import type { BoundFieldRef, ExtractedCustomPropDef } from "@/lib/shanhaibiScriptRuntime"

export interface ExtensionDataFieldsSectionProps {
  scripts: readonly DevScriptEntry[]
  dataSources: readonly DataSourceDef[]
  disabled?: boolean
  onUpdateFieldBinding: (
    scriptId: string,
    propName: string,
    nextFields: BoundFieldRef[],
  ) => void
}

interface AvailableDataField {
  token: string
  sourceId: string
  tableId?: string
  fieldName: string
  sampleVal: unknown
}

function fieldRefKey(ref: BoundFieldRef): string {
  if (typeof ref === "string") return `::${ref}`
  return `${ref.sourceId ?? ""}::${ref.field}`
}

function fieldRefLabel(
  ref: BoundFieldRef,
  availableFields?: readonly AvailableDataField[],
): string {
  if (typeof ref === "string") return ref
  if (availableFields && availableFields.length > 0) {
    const matched = availableFields.find(
      (f) => f.fieldName === ref.field && (!ref.sourceId || f.sourceId === ref.sourceId),
    )
    if (matched) return matched.token
  }
  return ref.label || ref.field
}

function collectAvailableDataFields(dataSources: readonly DataSourceDef[]): AvailableDataField[] {
  const out: AvailableDataField[] = []
  const seen = new Set<string>()
  for (const ds of dataSources) {
    const tables = ds.tables ?? []
    if (tables.length > 0) {
      for (const table of tables) {
        const rows = table.rows ?? []
        const firstRow = rows[0]
        const cols =
          table.columns && table.columns.length > 0
            ? table.columns
            : firstRow && typeof firstRow === "object"
              ? Object.keys(firstRow)
              : []
        for (const col of cols) {
          const key = `${ds.id}::${table.id}::${col}`
          if (seen.has(key)) continue
          seen.add(key)
          out.push({
            token: `${ds.name}.${col}`,
            sourceId: ds.id,
            tableId: table.id,
            fieldName: col,
            sampleVal:
              firstRow && typeof firstRow === "object"
                ? (firstRow as Record<string, unknown>)[col]
                : undefined,
          })
        }
      }
      continue
    }
    if (ds.sampleJson) {
      try {
        const parsed: unknown = JSON.parse(ds.sampleJson)
        if (Array.isArray(parsed) && parsed[0] && typeof parsed[0] === "object") {
          for (const [col, val] of Object.entries(parsed[0] as Record<string, unknown>)) {
            const key = `${ds.id}::::${col}`
            if (seen.has(key)) continue
            seen.add(key)
            out.push({
              token: `${ds.name}.${col}`,
              sourceId: ds.id,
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

function formatFieldCountConstraint(def: ExtractedCustomPropDef): string | null {
  if (def.minFields !== undefined && def.maxFields !== undefined) {
    return def.minFields === def.maxFields
      ? `${def.minFields} 个字段`
      : `${def.minFields}~${def.maxFields} 个字段`
  }
  if (def.minFields !== undefined) return `至少 ${def.minFields} 个`
  if (def.maxFields !== undefined) return `最多 ${def.maxFields} 个`
  return null
}

function parseScriptSettings(settingsJson: string | undefined): Record<string, unknown> {
  if (!settingsJson) return {}
  try {
    const parsed: unknown = JSON.parse(settingsJson)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // ignore malformed JSON
  }
  return {}
}

/**
 * 右侧「数据」面板中的 `二次开发数据字段` 一级配置区，收集当前组件所有脚本声明的 `Field` 属性
 * 并支持拖入数据字段或弹窗挑选数据源列，同时实时同步至 `settingsJson` 与 Extension 运行时。
 */
export function ExtensionDataFieldsSection({
  scripts,
  dataSources,
  disabled = false,
  onUpdateFieldBinding,
}: ExtensionDataFieldsSectionProps) {
  const [sectionOpen, setSectionOpen] = useState(true)
  const [sectionLocked, setSectionLocked] = useState(false)

  const fieldSlots: Array<{
    script: DevScriptEntry
    def: ExtractedCustomPropDef
    bound: BoundFieldRef[]
  }> = []

  for (const script of scripts) {
    const defs = extractExtensionCustomPropertyDefs(script.code)
    const settings = parseScriptSettings(script.settingsJson)
    for (const def of defs) {
      if (def.kind !== "field") continue
      const rawVal = settings[def.name] !== undefined ? settings[def.name] : def.defaultValue
      fieldSlots.push({
        script,
        def,
        bound: normalizeBoundFieldList(rawVal),
      })
    }
  }

  if (fieldSlots.length === 0) return null

  const effectiveDisabled = disabled || sectionLocked
  const availableFields = collectAvailableDataFields(dataSources)
  const multiScript = scripts.length > 1

  const appendField = (
    slot: (typeof fieldSlots)[number],
    candidate: AvailableDataField | string,
  ) => {
    if (effectiveDisabled) return
    const nextRef: BoundFieldRef =
      typeof candidate === "string"
        ? { field: candidate }
        : {
            field: candidate.fieldName,
            sourceId: candidate.sourceId,
            ...(candidate.tableId ? { tableId: candidate.tableId } : {}),
            label: candidate.token,
          }
    const nextKey = fieldRefKey(nextRef)
    const cur = slot.bound
    if (cur.some((item) => fieldRefKey(item) === nextKey)) return

    const maxFields = slot.def.maxFields
    if (maxFields === 1) {
      onUpdateFieldBinding(slot.script.id, slot.def.name, [nextRef])
      return
    }
    if (maxFields !== undefined && cur.length >= maxFields) return
    onUpdateFieldBinding(slot.script.id, slot.def.name, [...cur, nextRef])
  }

  return (
    <InspectorSection
      title="二次开发数据字段"
      open={sectionOpen}
      onOpenChange={setSectionOpen}
      locked={sectionLocked}
      onToggleLock={() => setSectionLocked((v) => !v)}
      menuDisabled={disabled}
      onReset={() => {
        if (effectiveDisabled) return
        for (const slot of fieldSlots) {
          onUpdateFieldBinding(slot.script.id, slot.def.name, [])
        }
      }}
    >
      <div className="flex flex-col gap-2 px-2.5 py-2">
        {fieldSlots.map((slot) => {
          const { script, def, bound } = slot
          const displayLabel = def.label || def.name
          const constraintHint = formatFieldCountConstraint(def)
          const minMissing = def.minFields !== undefined && bound.length < def.minFields
          const atMax =
            def.maxFields !== undefined && def.maxFields > 1 && bound.length >= def.maxFields

          return (
            <div key={`${script.id}:${def.name}`} className="panel-subgroup">
              <div className="panel-subgroup-header justify-between gap-1.5">
                <span className="truncate text-xs" title={`${displayLabel} (${def.name})`}>
                  {`▾ ${displayLabel}`}
                  {multiScript ? ` · ${script.name}` : ""}
                </span>
                {constraintHint ? (
                  <span
                    className={
                      minMissing
                        ? "shrink-0 text-[10px] text-amber-400"
                        : "shrink-0 text-[10px] text-muted-foreground"
                    }
                  >
                    {constraintHint}
                  </span>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5 px-2.5 pb-2.5">
                {bound.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {bound.map((ref, idx) => {
                      const label = fieldRefLabel(ref, availableFields)
                      return (
                        <Badge
                          key={`${fieldRefKey(ref)}:${idx}`}
                          variant="secondary"
                          className="gap-1 rounded-[2px] px-1.5 py-0 text-[11px]"
                        >
                          <span className="max-w-36 truncate" title={label}>
                            {label}
                          </span>
                          <button
                            type="button"
                            disabled={effectiveDisabled}
                            aria-label={`移除绑定字段 ${label}`}
                            onClick={() =>
                              onUpdateFieldBinding(
                                script.id,
                                def.name,
                                bound.filter((_, i) => i !== idx),
                              )
                            }
                            className="text-muted-foreground hover:text-foreground disabled:pointer-events-none"
                          >
                            <X className="size-3" aria-hidden="true" />
                          </button>
                        </Badge>
                      )
                    })}
                  </div>
                ) : null}

                <div className="flex items-center gap-1">
                  <Input
                    readOnly
                    value={atMax ? "已达字段数量上限" : ""}
                    placeholder="拖入数据字段"
                    disabled={effectiveDisabled || atMax}
                    aria-label={`${displayLabel}字段拖入区`}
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
                      const nextToken = rawField.trim()
                      if (!nextToken) return
                      const matched = availableFields.find(
                        (f) => f.token === nextToken || f.fieldName === nextToken,
                      )
                      appendField(slot, matched ?? nextToken)
                    }}
                    className="h-6 min-w-0 flex-1 cursor-copy rounded-[2px] border-dashed border-[#545556] bg-[#161719] px-2 text-[11px]"
                  />

                  {availableFields.length > 0 ? (
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-xs"
                          disabled={effectiveDisabled || atMax}
                          title="选择已有数据源字段"
                          aria-label={`选择${displayLabel}数据源字段`}
                          className="size-6 shrink-0 rounded-[2px]"
                        >
                          <ExternalLink className="size-3" aria-hidden="true" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-56 p-1">
                        <div className="flex max-h-48 flex-col overflow-y-auto">
                          {availableFields.map((f) => (
                            <button
                              key={`${f.sourceId}:${f.tableId ?? ""}:${f.fieldName}`}
                              type="button"
                              onClick={() => appendField(slot, f)}
                              className="flex items-center justify-between rounded-[2px] px-2 py-1 text-left text-xs hover:bg-secondary"
                            >
                              <span className="truncate">{f.token}</span>
                              {f.sampleVal !== undefined ? (
                                <span className="ml-2 shrink-0 font-mono text-[10px] text-muted-foreground">
                                  {String(f.sampleVal)}
                                </span>
                              ) : null}
                            </button>
                          ))}
                        </div>
                      </PopoverContent>
                    </Popover>
                  ) : null}
                </div>

                {minMissing ? (
                  <p className="text-[10px] text-amber-400">
                    {`请至少绑定 ${def.minFields} 个数据字段（当前 ${bound.length} 个）`}
                  </p>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
    </InspectorSection>
  )
}
