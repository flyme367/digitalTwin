import { useMemo, useState } from "react"
import { AlertTriangle, Database, HelpCircle, Table2 } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import type { DataConditionDef, DataSourceDef, DataTableDef } from "@/lib/api"
import {
  REPLACE_EMPTY_NOTICE,
  REPLACE_NO_OP_FIELD,
  REPLACE_NO_OP_LABEL,
  applyDataSourceReplacement,
  checkReplaceStructureCompatibility,
  inspectReplacePrecondition,
  suggestReplaceFieldMappings,
  type ReplaceFieldMapping,
  type ReplaceTableMappingPlan,
} from "@/lib/dataEngine"
import type { EditableLayer } from "@/lib/editorTypes"
import { isSourceTableUsed, renderConnectorIcon } from "./DataSourceSidebar"
import {
  columnTypeToShortBadge,
  reconcileColumnSchemas,
  resolveSourcePreviewTables,
} from "./types"

export const USED_FIELDS_REPLACE_TOOLTIP =
  "标注星号的字段为项目中已经使用的字段，同一个数据表中的星号字段替换时需要全部替换"

export interface ReplaceTableEntry {
  key: string
  source: DataSourceDef
  table: DataTableDef
  resolvedTable: DataTableDef
  used: boolean
  columns: string[]
}

export interface ReplaceDataSourceViewProps {
  dataSources: readonly DataSourceDef[]
  layers?: readonly EditableLayer[]
  dataConditions?: readonly DataConditionDef[]
  usedSourceTableKeys?: ReadonlySet<string>
  onApplyReplacement: (payload: {
    layers: EditableLayer[]
    dataConditions: DataConditionDef[]
    replacedLayerCount: number
    replacedConditionCount: number
    plan: ReplaceTableMappingPlan[]
  }) => void
  onToast?: (message: string, variant?: "info" | "error" | "success") => void
}

function addUsedField(map: Map<string, Set<string>>, tableKey: string, fieldName: unknown) {
  if (typeof fieldName !== "string") return
  const clean = fieldName.trim()
  if (!clean || clean === "$row" || clean === "$reverse-row" || clean === "$count") return
  let set = map.get(tableKey)
  if (!set) {
    set = new Set<string>()
    map.set(tableKey, set)
  }
  set.add(clean)
}

function collectKitFieldNames(raw: unknown, out: Set<string>) {
  if (!raw) return
  if (Array.isArray(raw)) {
    for (const item of raw) collectKitFieldNames(item, out)
    return
  }
  if (typeof raw === "string") {
    const clean = raw.trim()
    if (clean) out.add(clean)
    return
  }
  if (typeof raw === "object") {
    const rec = raw as Record<string, unknown>
    if (Array.isArray(rec.uid) && rec.uid.length > 0) {
      const last = rec.uid[rec.uid.length - 1]
      if (typeof last === "string" && last.trim()) out.add(last.trim())
    }
    if (typeof rec.id === "string" && rec.id.trim()) out.add(rec.id.trim())
    if (typeof rec.field === "string" && rec.field.trim()) out.add(rec.field.trim())
    if (rec["related-field"] !== undefined) collectKitFieldNames(rec["related-field"], out)
  }
}

export function collectUsedFieldsBySourceTable(
  layers: readonly EditableLayer[] = [],
  dataSources: readonly DataSourceDef[] = [],
  dataConditions: readonly DataConditionDef[] = [],
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  const firstTableBySource = new Map<string, string>()
  for (const ds of dataSources) {
    firstTableBySource.set(ds.id, ds.tables?.[0]?.id || "default")
  }
  const resolveKey = (sourceId: unknown, tableId: unknown): string | null => {
    if (typeof sourceId !== "string" || !sourceId) return null
    const tid =
      typeof tableId === "string" && tableId
        ? tableId
        : (firstTableBySource.get(sourceId) ?? "default")
    return `${sourceId}:${tid}`
  }

  for (const layer of layers) {
    const chartData = layer.chart?.data as Record<string, unknown> | undefined
    if (chartData && typeof chartData === "object" && chartData.sourceMode === "public") {
      const key = resolveKey(chartData.publicSourceId, chartData.publicTableId)
      if (key) {
        const fb = chartData.fieldBindings
        if (fb && typeof fb === "object" && !Array.isArray(fb)) {
          for (const arr of Object.values(fb as Record<string, unknown>)) {
            if (Array.isArray(arr)) {
              for (const item of arr) {
                if (item && typeof item === "object") {
                  addUsedField(result, key, (item as Record<string, unknown>).field)
                }
              }
            }
          }
        }
        const ciCols = (chartData.chartInput as Record<string, unknown> | undefined)?.columns
        if (ciCols && typeof ciCols === "object") {
          for (const val of Object.values(ciCols as Record<string, unknown>)) {
            addUsedField(result, key, val)
          }
        }
        for (const fieldsKey of ["tBarFields", "chartFields"] as const) {
          const rawFields = chartData[fieldsKey] as Record<string, unknown> | undefined
          if (rawFields && typeof rawFields === "object") {
            addUsedField(result, key, rawFields.category)
            addUsedField(result, key, rawFields.series)
            if (Array.isArray(rawFields.values)) {
              for (const v of rawFields.values) addUsedField(result, key, v)
            }
          }
        }
        if (Array.isArray(chartData.conditionFields)) {
          for (const cf of chartData.conditionFields) {
            if (cf && typeof cf === "object") {
              addUsedField(result, key, (cf as Record<string, unknown>).name)
            }
          }
        }
      }
    }

    const kitObj = layer.kit as unknown as Record<string, unknown> | undefined
    if (kitObj && typeof kitObj === "object") {
      const kitSources = [
        kitObj.sourceMode === "public"
          ? { sid: kitObj.publicSourceId, tid: kitObj.publicTableId, opts: kitObj }
          : null,
        kitObj.options &&
        typeof kitObj.options === "object" &&
        (kitObj.options as Record<string, unknown>).__dt_source_mode === "public"
          ? {
              sid: (kitObj.options as Record<string, unknown>).__dt_public_source_id,
              tid: (kitObj.options as Record<string, unknown>).__dt_public_table_id,
              opts: kitObj.options as Record<string, unknown>,
            }
          : null,
        kitObj.source &&
        typeof kitObj.source === "object" &&
        (kitObj.source as Record<string, unknown>).options &&
        typeof (kitObj.source as Record<string, unknown>).options === "object" &&
        ((kitObj.source as Record<string, unknown>).options as Record<string, unknown>).__dt_source_mode ===
          "public"
          ? {
              sid: ((kitObj.source as Record<string, unknown>).options as Record<string, unknown>)
                .__dt_public_source_id,
              tid: ((kitObj.source as Record<string, unknown>).options as Record<string, unknown>)
                .__dt_public_table_id,
              opts: (kitObj.source as Record<string, unknown>).options as Record<string, unknown>,
            }
          : null,
      ]
      for (const entry of kitSources) {
        if (!entry) continue
        const key = resolveKey(entry.sid, entry.tid)
        if (!key) continue
        const found = new Set<string>()
        for (const [k, v] of Object.entries(entry.opts)) {
          if (k === "related-fields" || k === "data-condition-fields" || k.startsWith("axis-") || k.startsWith("overlay_")) {
            collectKitFieldNames(v, found)
          }
        }
        for (const f of found) addUsedField(result, key, f)
      }
    }
  }

  for (const cond of dataConditions) {
    for (const grp of cond.groups ?? []) {
      for (const rule of grp.rules ?? []) {
        const src = rule.sourceId ?? ""
        if (!src || src === "$current" || src === "builtin:project-params") continue
        const [sid, tid] = src.includes(":") ? src.split(":", 2) : [src, undefined]
        const key = resolveKey(sid, tid)
        if (key) addUsedField(result, key, rule.field)
      }
    }
  }

  return result
}

export function buildTableEntries(
  dataSources: readonly DataSourceDef[],
  usedSourceTableKeys?: ReadonlySet<string>,
): ReplaceTableEntry[] {
  const entries: ReplaceTableEntry[] = []
  for (const source of dataSources) {
    const resolvedList = resolveSourcePreviewTables(source)
    const rawTables: DataTableDef[] =
      source.tables && source.tables.length > 0
        ? source.tables
        : [{ id: "default", name: source.name || "table" }]

    for (let idx = 0; idx < rawTables.length; idx += 1) {
      const tbl = rawTables[idx]!
      const resolved =
        resolvedList.find((r) => r.id === tbl.id) ??
        resolvedList.find((r) => r.name === tbl.name) ??
        resolvedList[idx]

      const liveColumns =
        resolved && resolved.columns.length > 0
          ? resolved.columns
          : tbl.columns ?? []

      const reconciledSchemas =
        liveColumns.length > 0
          ? reconcileColumnSchemas(
              liveColumns,
              resolved?.columnTypes ?? tbl.columnTypes ?? {},
              tbl.columnSchemas ?? source.columnSchemas,
              resolved?.columnSchemas,
            )
          : (tbl.columnSchemas ?? source.columnSchemas)

      const columns =
        liveColumns.length > 0
          ? (reconciledSchemas && reconciledSchemas.length > 0
              ? reconciledSchemas
                  .map((s) => s.alias?.trim() || s.name || s.originalName)
                  .filter(Boolean)
              : liveColumns)
          : tbl.columnSchemas && tbl.columnSchemas.length > 0
            ? tbl.columnSchemas
                .map((s) => s.alias?.trim() || s.name || s.originalName)
                .filter(Boolean)
            : []

      const enrichedTable: DataTableDef = {
        ...tbl,
        columns,
        columnSchemas: reconciledSchemas,
        rows: tbl.rows ?? resolved?.rows,
      }

      entries.push({
        key: `${source.id}:${tbl.id}`,
        source,
        table: tbl,
        resolvedTable: enrichedTable,
        used: isSourceTableUsed(source.id, tbl, usedSourceTableKeys),
        columns,
      })
    }
  }
  return entries
}

export interface ReplaceFieldMappingBodyProps {
  selectedEntries: readonly ReplaceTableEntry[]
  allEntries: readonly ReplaceTableEntry[]
  targetByOldKey: Record<string, string>
  mappingsByOldKey: Record<string, ReplaceFieldMapping[]>
  usedFieldsByTable?: ReadonlyMap<string, ReadonlySet<string>>
  onChangeTarget: (oldKey: string, targetKey: string) => void
  onChangeFieldMapping: (oldKey: string, oldField: string, newField: string) => void
  onCancel: () => void
  onConfirm: () => void
}

export function ReplaceFieldMappingBody({
  selectedEntries,
  allEntries,
  targetByOldKey,
  mappingsByOldKey,
  usedFieldsByTable,
  onChangeTarget,
  onChangeFieldMapping,
  onCancel,
  onConfirm,
}: ReplaceFieldMappingBodyProps) {
  return (
    <div data-testid="replace-mapping-body" className="flex flex-col gap-4">
      <div className="flex max-h-[58vh] flex-col gap-4 overflow-y-auto pr-1">
        {selectedEntries.map((oldEntry) => {
          const candidateTargets = allEntries.filter(
            (candidate) => candidate.key !== oldEntry.key,
          )
          const hasExplicitTarget = Object.hasOwn(targetByOldKey, oldEntry.key)
          const selectedTargetKey = hasExplicitTarget
            ? targetByOldKey[oldEntry.key]!
            : REPLACE_NO_OP_FIELD
          const targetEntry =
            selectedTargetKey !== REPLACE_NO_OP_FIELD
              ? allEntries.find((e) => e.key === selectedTargetKey)
              : undefined

          const compatibility = targetEntry
            ? checkReplaceStructureCompatibility(
                [oldEntry.resolvedTable],
                [targetEntry.resolvedTable],
              )
            : null

          const activeMappings =
            mappingsByOldKey[oldEntry.key] ??
            (targetEntry
              ? suggestReplaceFieldMappings(oldEntry.resolvedTable, targetEntry.resolvedTable)
              : [])

          const usedFields = usedFieldsByTable?.get(oldEntry.key)

          return (
            <div
              key={oldEntry.key}
              className="flex flex-col gap-3 rounded-lg border border-border bg-card/60 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2.5">
                <div className="flex items-center gap-1.5 text-xs">
                  <Table2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="font-medium text-foreground">
                    {`${oldEntry.table.name}(${oldEntry.source.name})`}
                  </span>
                  <span
                    title={USED_FIELDS_REPLACE_TOOLTIP}
                    aria-label={USED_FIELDS_REPLACE_TOOLTIP}
                    className="inline-flex cursor-help items-center text-muted-foreground hover:text-foreground"
                  >
                    <HelpCircle className="size-3.5" aria-hidden="true" />
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Label
                    htmlFor={`replace-target-${oldEntry.key}`}
                    className="sr-only"
                  >
                    {`替换后数据表 ${oldEntry.table.name}(${oldEntry.source.name})`}
                  </Label>
                  <select
                    id={`replace-target-${oldEntry.key}`}
                    aria-label={`目标数据表 ${oldEntry.source.name}/${oldEntry.table.name}`}
                    value={selectedTargetKey}
                    onChange={(e) => onChangeTarget(oldEntry.key, e.target.value)}
                    className="h-8 min-w-52 rounded-lg border border-input bg-input/30 px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <option
                      value={REPLACE_NO_OP_FIELD}
                      className="bg-popover text-popover-foreground"
                    >
                      {REPLACE_NO_OP_LABEL}
                    </option>
                    {candidateTargets.map((cand) => (
                      <option
                        key={cand.key}
                        value={cand.key}
                        className="bg-popover text-popover-foreground"
                      >
                        {`${cand.source.name} / ${cand.table.name}`}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {compatibility && !compatibility.compatible ? (
                <Alert className="border-amber-500/40 bg-amber-500/10 py-2 text-foreground">
                  <AlertTriangle className="size-3.5 text-amber-400" aria-hidden="true" />
                  <AlertTitle className="text-xs font-medium text-amber-300">
                    数据结构存在差异
                  </AlertTitle>
                  <AlertDescription className="text-[11px] text-muted-foreground">
                    {compatibility.issues.join("；")}
                  </AlertDescription>
                </Alert>
              ) : null}

              {!targetEntry ? null : activeMappings.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  原数据表暂无可映射字段，将直接切换数据源引用。
                </p>
              ) : (
                <div className="overflow-hidden rounded-md border border-border">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="bg-secondary/70 text-foreground">
                      <tr>
                        <th className="border-b border-r border-border px-3 py-1.5 font-medium">
                          原始字段
                        </th>
                        <th className="border-b border-border px-3 py-1.5 font-medium">
                          替换后字段
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeMappings.map((mapping) => {
                        const isUsedField = Boolean(usedFields?.has(mapping.oldField))
                        const oldType =
                          oldEntry.resolvedTable.columnSchemas?.find(
                            (s) =>
                              (s.alias?.trim() || s.name || s.originalName) === mapping.oldField,
                          )?.type ?? oldEntry.resolvedTable.columnTypes?.[mapping.oldField]
                        return (
                          <tr
                            key={mapping.oldField}
                            className="border-b border-border/60 last:border-b-0"
                          >
                            <td
                              aria-label={mapping.oldField}
                              className="border-r border-border/60 px-3 py-1.5 text-foreground"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="flex items-center gap-1 font-mono">
                                  {isUsedField ? (
                                    <span className="font-bold text-destructive" aria-label="已使用字段">*</span>
                                  ) : null}
                                  <span>{mapping.oldField}</span>
                                </span>
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  {columnTypeToShortBadge(oldType)}
                                </span>
                              </div>
                            </td>
                            <td className="px-3 py-1.5">
                              <select
                                aria-label={`映射字段 ${mapping.oldField}`}
                                value={mapping.newField}
                                onChange={(e) =>
                                  onChangeFieldMapping(oldEntry.key, mapping.oldField, e.target.value)
                                }
                                className="h-7 w-full max-w-xs rounded border border-input bg-input/30 px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                              >
                                <option
                                  value={REPLACE_NO_OP_FIELD}
                                  className="bg-popover text-popover-foreground"
                                >
                                  {REPLACE_NO_OP_LABEL}
                                </option>
                                {(targetEntry?.columns ?? []).map((col) => (
                                  <option
                                    key={col}
                                    value={col}
                                    className="bg-popover text-popover-foreground"
                                  >
                                    {col}
                                  </option>
                                ))}
                              </select>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button type="button" size="sm" onClick={onConfirm}>
          确定
        </Button>
      </div>
    </div>
  )
}

function remapFieldRefNode(raw: unknown, fieldMap: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(raw)) {
    return raw.map((item) => remapFieldRefNode(item, fieldMap))
  }
  if (!raw || typeof raw !== "object") return raw
  const obj = raw as Record<string, unknown>
  const next: Record<string, unknown> = { ...obj }
  if (Array.isArray(obj.uid) && obj.uid.length > 0) {
    const uid = [...obj.uid]
    const last = uid[uid.length - 1]
    if (typeof last === "string" && last) {
      const mapped = fieldMap.get(last)
      if (mapped && mapped !== REPLACE_NO_OP_FIELD) {
        uid[uid.length - 1] = mapped
      }
    }
    next.uid = uid
  }
  if (typeof obj.id === "string" && obj.id) {
    const mapped = fieldMap.get(obj.id)
    if (mapped && mapped !== REPLACE_NO_OP_FIELD) {
      next.id = mapped
    }
  }
  if (obj["related-field"] !== undefined) {
    next["related-field"] = remapFieldRefNode(obj["related-field"], fieldMap)
  }
  return next
}

function remapOptionsRecord(
  opts: Record<string, unknown> | undefined,
  plan: readonly ReplaceTableMappingPlan[],
  firstTableIdBySourceId?: ReadonlyMap<string, string>,
): { updated: Record<string, unknown>; matched: boolean } | null {
  if (!opts || opts.__dt_source_mode !== "public") return null
  const sid = opts.__dt_public_source_id
  if (typeof sid !== "string" || !sid) return null
  const rawTid =
    typeof opts.__dt_public_table_id === "string" ? opts.__dt_public_table_id : ""
  const matched =
    rawTid !== ""
      ? plan.find((p) => p.oldSourceId === sid && p.oldTableId === rawTid)
      : firstTableIdBySourceId
        ? (() => {
            const resolvedTid = firstTableIdBySourceId.get(sid) ?? ""
            return resolvedTid
              ? plan.find((p) => p.oldSourceId === sid && p.oldTableId === resolvedTid)
              : undefined
          })()
        : plan.find((p) => p.oldSourceId === sid)
  if (!matched) return null
  const fieldMap = new Map(matched.fieldMappings.map((m) => [m.oldField, m.newField]))
  const updated: Record<string, unknown> = {
    ...opts,
    __dt_public_source_id: matched.newSourceId,
    ...(rawTid !== "" || matched.newTableId
      ? { __dt_public_table_id: matched.newTableId }
      : {}),
  }
  if (updated["related-fields"] && typeof updated["related-fields"] === "object") {
    const related = updated["related-fields"] as Record<string, unknown>
    updated["related-fields"] = Object.fromEntries(
      Object.entries(related).map(([k, v]) => [k, remapFieldRefNode(v, fieldMap)]),
    )
  }
  if (updated["data-condition-fields"] !== undefined) {
    updated["data-condition-fields"] = remapFieldRefNode(
      updated["data-condition-fields"],
      fieldMap,
    )
  }
  for (const k of Object.keys(updated)) {
    if (k.startsWith("axis-") || k.startsWith("overlay_")) {
      updated[k] = remapFieldRefNode(updated[k], fieldMap)
    }
  }
  return {
    matched: true,
    updated,
  }
}

function remapKitOptionsInLayers(
  layers: EditableLayer[],
  plan: readonly ReplaceTableMappingPlan[],
  baseReplacedCount: number,
  firstTableIdBySourceId?: ReadonlyMap<string, string>,
  originalLayers?: readonly EditableLayer[],
): { layers: EditableLayer[]; replacedLayerCount: number } {
  let newlyReplaced = 0
  const nextLayers = layers.map((layer, idx) => {
    const kitObj = layer.kit
    if (!kitObj || typeof kitObj !== "object") return layer
    const kitRec = kitObj as unknown as Record<string, unknown>
    const directOpts =
      kitRec.options && typeof kitRec.options === "object" && !Array.isArray(kitRec.options)
        ? (kitRec.options as Record<string, unknown>)
        : undefined
    const directRemapped = remapOptionsRecord(directOpts, plan, firstTableIdBySourceId)
    const sourceRemapped = remapOptionsRecord(kitObj.source?.options, plan, firstTableIdBySourceId)

    if (!directRemapped && !sourceRemapped) return layer
    if (!originalLayers || originalLayers[idx] === layer) {
      newlyReplaced += 1
    }

    const nextKit: Record<string, unknown> = {
      ...kitRec,
      ...(directRemapped ? { options: directRemapped.updated } : {}),
      ...(sourceRemapped && kitObj.source
        ? {
            source: {
              ...kitObj.source,
              options: sourceRemapped.updated,
            },
          }
        : {}),
    }

    return {
      ...layer,
      kit: nextKit as unknown as EditableLayer["kit"],
    }
  })

  return {
    layers: nextLayers,
    replacedLayerCount: originalLayers
      ? baseReplacedCount + newlyReplaced
      : Math.max(baseReplacedCount, newlyReplaced),
  }
}

export function executeReplacementPlan(input: {
  dataSources: readonly DataSourceDef[]
  layers: readonly EditableLayer[]
  dataConditions: readonly DataConditionDef[]
  plan: readonly ReplaceTableMappingPlan[]
}): {
  layers: EditableLayer[]
  dataConditions: DataConditionDef[]
  replacedLayerCount: number
  replacedConditionCount: number
} {
  const firstTableIdBySourceId = new Map<string, string>()
  for (const ds of input.dataSources) {
    firstTableIdBySourceId.set(ds.id, ds.tables?.[0]?.id || "default")
  }
  const baseResult = applyDataSourceReplacement({
    layers: input.layers,
    dataConditions: input.dataConditions,
    plan: input.plan,
    sources: input.dataSources,
    firstTableIdBySourceId,
  })
  const finalLayers = remapKitOptionsInLayers(
    baseResult.layers,
    input.plan,
    baseResult.replacedLayerCount,
    firstTableIdBySourceId,
    input.layers,
  )
  return {
    layers: finalLayers.layers,
    dataConditions: baseResult.dataConditions,
    replacedLayerCount: finalLayers.replacedLayerCount,
    replacedConditionCount: baseResult.replacedConditionCount,
  }
}

export function ReplaceDataSourceView({
  dataSources,
  layers = [],
  dataConditions = [],
  usedSourceTableKeys,
  onApplyReplacement,
  onToast,
}: ReplaceDataSourceViewProps) {
  const precondition = useMemo(
    () => inspectReplacePrecondition(dataSources, usedSourceTableKeys),
    [dataSources, usedSourceTableKeys],
  )

  const allEntries = useMemo(
    () => buildTableEntries(dataSources, usedSourceTableKeys),
    [dataSources, usedSourceTableKeys],
  )

  const usedFieldsByTable = useMemo(
    () => collectUsedFieldsBySourceTable(layers, dataSources, dataConditions),
    [layers, dataSources, dataConditions],
  )

  const groupedBySource = useMemo(() => {
    const groups: Array<{ source: DataSourceDef; entries: ReplaceTableEntry[] }> = []
    const byId = new Map<string, { source: DataSourceDef; entries: ReplaceTableEntry[] }>()
    for (const entry of allEntries) {
      let grp = byId.get(entry.source.id)
      if (!grp) {
        grp = { source: entry.source, entries: [] }
        byId.set(entry.source.id, grp)
        groups.push(grp)
      }
      grp.entries.push(entry)
    }
    return groups
  }, [allEntries])

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set())
  const [mappingOpen, setMappingOpen] = useState(false)
  const [targetByOldKey, setTargetByOldKey] = useState<Record<string, string>>({})
  const [mappingsByOldKey, setMappingsByOldKey] = useState<Record<string, ReplaceFieldMapping[]>>({})

  if (!precondition.canReplace) {
    return (
      <div
        data-testid="ds-replace-empty"
        className="connection-replace flex h-full min-h-0 flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <div className="flex size-14 items-center justify-center rounded-full border border-border bg-secondary/40 text-muted-foreground">
          <Database className="size-6" aria-hidden="true" />
        </div>
        <p className="text-sm font-medium text-foreground">{REPLACE_EMPTY_NOTICE}</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          替换数据源需要项目中至少存在两个数据源且有组件已绑定数据表。
        </p>
      </div>
    )
  }

  const allSelected = allEntries.length > 0 && allEntries.every((e) => selectedKeys.has(e.key))
  const selectedEntries = allEntries.filter((e) => selectedKeys.has(e.key))

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedKeys(new Set())
    } else {
      setSelectedKeys(new Set(allEntries.map((e) => e.key)))
    }
  }

  const toggleSourceAll = (entries: readonly ReplaceTableEntry[]) => {
    const allSourceSelected = entries.length > 0 && entries.every((e) => selectedKeys.has(e.key))
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      for (const e of entries) {
        if (allSourceSelected) next.delete(e.key)
        else next.add(e.key)
      }
      return next
    })
  }

  const toggleEntry = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const openStep2 = () => {
    if (selectedEntries.length === 0) {
      onToast?.("请先选择需要替换的数据表", "error")
      return
    }
    const nextTargets: Record<string, string> = {}
    const nextMappings: Record<string, ReplaceFieldMapping[]> = {}
    for (const oldEntry of selectedEntries) {
      nextTargets[oldEntry.key] = REPLACE_NO_OP_FIELD
      nextMappings[oldEntry.key] = []
    }
    setTargetByOldKey(nextTargets)
    setMappingsByOldKey(nextMappings)
    setMappingOpen(true)
  }

  const handleChangeTarget = (oldKey: string, newTargetKey: string) => {
    setTargetByOldKey((prev) => ({ ...prev, [oldKey]: newTargetKey }))
    if (newTargetKey === REPLACE_NO_OP_FIELD) {
      setMappingsByOldKey((prev) => ({ ...prev, [oldKey]: [] }))
      return
    }
    const oldEntry = allEntries.find((e) => e.key === oldKey)
    const targetEntry = allEntries.find((e) => e.key === newTargetKey)
    if (oldEntry && targetEntry) {
      setMappingsByOldKey((prev) => ({
        ...prev,
        [oldKey]: suggestReplaceFieldMappings(oldEntry.resolvedTable, targetEntry.resolvedTable),
      }))
    }
  }

  const handleChangeFieldMapping = (oldKey: string, oldField: string, newField: string) => {
    setMappingsByOldKey((prev) => {
      const list = prev[oldKey] ?? []
      return {
        ...prev,
        [oldKey]: list.map((item) =>
          item.oldField === oldField ? { ...item, newField } : item,
        ),
      }
    })
  }

  const handleConfirmReplace = () => {
    const plan: ReplaceTableMappingPlan[] = []
    for (const oldEntry of selectedEntries) {
      const targetKey = targetByOldKey[oldEntry.key]
      if (!targetKey || targetKey === REPLACE_NO_OP_FIELD) continue
      const targetEntry = allEntries.find((e) => e.key === targetKey)
      if (!targetEntry) continue
      const activeMappings =
        mappingsByOldKey[oldEntry.key] ??
        suggestReplaceFieldMappings(oldEntry.resolvedTable, targetEntry.resolvedTable)
      const usedFields = usedFieldsByTable.get(oldEntry.key)
      if (usedFields && usedFields.size > 0) {
        const missingUsed = activeMappings.some(
          (m) =>
            usedFields.has(m.oldField) &&
            (!m.newField || m.newField === REPLACE_NO_OP_FIELD),
        )
        if (missingUsed) {
          onToast?.("同一个数据表中的星号字段替换时需要全部替换", "error")
          return
        }
      }
      plan.push({
        oldSourceId: oldEntry.source.id,
        oldTableId: oldEntry.table.id,
        oldTableName: oldEntry.table.name,
        newSourceId: targetEntry.source.id,
        newTableId: targetEntry.table.id,
        newTableName: targetEntry.table.name,
        fieldMappings: activeMappings,
      })
    }
    if (plan.length === 0) {
      onToast?.("请为所选数据表指定目标数据源", "error")
      return
    }
    const result = executeReplacementPlan({
      dataSources,
      layers,
      dataConditions,
      plan,
    })
    onApplyReplacement({ ...result, plan })
    setMappingOpen(false)
    setSelectedKeys(new Set())
    onToast?.("替换成功!", "success")
  }

  return (
    <div
      data-testid="ds-replace-view"
      className="connection-replace flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">选择数据表</h3>
          <p className="text-xs text-muted-foreground">
            按数据源勾选需要替换的数据表，点击「下一步」设置替换后数据表与字段映射关系。
          </p>
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={toggleSelectAll}
            className="size-3.5 accent-primary"
          />
          <span>全选</span>
        </label>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto md:grid-cols-2">
        {groupedBySource.map(({ source, entries }) => {
          const allSourceChecked =
            entries.length > 0 && entries.every((e) => selectedKeys.has(e.key))
          const sourceSubtitle =
            source.endpoint?.trim() ||
            source.filePath?.trim() ||
            (typeof source.config?.filename === "string" ? source.config.filename : "") ||
            ""
          return (
            <div
              key={source.id}
              data-testid={`replace-source-card-${source.id}`}
              className="flex flex-col rounded-lg border border-border bg-card/60"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  {renderConnectorIcon(source.connectorType ?? source.type, "size-4 text-primary")}
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-foreground">
                      {source.name}
                    </div>
                    {sourceSubtitle ? (
                      <div className="truncate text-[10px] text-muted-foreground">
                        {sourceSubtitle}
                      </div>
                    ) : null}
                  </div>
                </div>
                <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground select-none hover:text-foreground">
                  <input
                    type="checkbox"
                    checked={allSourceChecked}
                    aria-label={`全选 ${source.name}`}
                    onChange={() => toggleSourceAll(entries)}
                    className="size-3.5 accent-primary"
                  />
                  <span>全选</span>
                </label>
              </div>
              <div className="flex flex-col gap-1 p-2.5">
                {entries.map((entry) => {
                  const checked = selectedKeys.has(entry.key)
                  return (
                    <label
                      key={entry.key}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-transparent px-2.5 py-2 text-xs transition-colors hover:border-primary/40 hover:bg-primary/5"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleEntry(entry.key)}
                          className="size-3.5 shrink-0 accent-primary"
                        />
                        <Table2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <span className="truncate text-foreground/90">{entry.table.name}</span>
                        <span
                          title={
                            entry.used
                              ? "该数据表已被组件或数据条件使用"
                              : "该数据表暂未被组件绑定"
                          }
                          className="inline-flex items-center text-muted-foreground"
                        >
                          <HelpCircle className="size-3" aria-hidden="true" />
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {!entry.used ? (
                          <Badge variant="outline" className="text-[10px] text-muted-foreground">
                            (未使用)
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px]">
                            已绑定
                          </Badge>
                        )}
                      </div>
                    </label>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      <div className="flex items-center justify-between border-t border-border pt-3">
        <span className="text-xs text-muted-foreground">
          已选择 {selectedEntries.length} 张数据表
        </span>
        <Button
          type="button"
          size="sm"
          disabled={selectedEntries.length === 0}
          onClick={openStep2}
        >
          下一步
        </Button>
      </div>

      <Dialog open={mappingOpen} onOpenChange={setMappingOpen}>
        {mappingOpen ? (
          <DialogContent className="sm:max-w-[800px]">
            <DialogHeader>
              <DialogTitle className="text-sm">设置数据字段映射</DialogTitle>
              <DialogDescription className="text-xs">
                为需要替换的数据表选择目标数据表，并为标注星号的已使用字段指定替换后字段。
              </DialogDescription>
            </DialogHeader>
            <ReplaceFieldMappingBody
              selectedEntries={selectedEntries}
              allEntries={allEntries}
              targetByOldKey={targetByOldKey}
              mappingsByOldKey={mappingsByOldKey}
              usedFieldsByTable={usedFieldsByTable}
              onChangeTarget={handleChangeTarget}
              onChangeFieldMapping={handleChangeFieldMapping}
              onCancel={() => setMappingOpen(false)}
              onConfirm={handleConfirmReplace}
            />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  )
}
