import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type {
  ConnectionHistoryEntry,
  DataColumnSchema,
  DataColumnType,
  DataConditionDef,
  DataConnectorType,
  DataRefreshPolicy,
  DataSourceDef,
  DataTableDef,
  ProjectParamItem,
  ProjectSettings,
} from "@/lib/api"
import {
  executeDataSource,
  isEmptyWebhookPollPayload,
  isUnmentionedSiblingTable,
  resolveRefreshIntervalSec,
  type DataSourceExecutionResult,
  type ReplaceTableMappingPlan,
  type ResolvedTable,
} from "@/lib/dataEngine"
import type { EditableLayer } from "@/lib/editorTypes"
import { ConnectionDetailPanel } from "./dataSource/ConnectionDetailPanel"
import { ConnectorCatalogGrid } from "./dataSource/ConnectorCatalogGrid"
import { ConnectorFormModal } from "./dataSource/ConnectorFormModal"
import {
  DataSourceSidebar,
  type DataSourceMainView,
} from "./dataSource/DataSourceSidebar"
import { ModalToastBanner } from "./dataSource/ModalToastBanner"
import { ReplaceDataSourceView } from "./dataSource/ReplaceDataSourceView"
import { TableDetailPanel } from "./dataSource/TableDetailPanel"
import {
  TEXT_SOURCE_MIN_REFRESH_NOTICE,
  UI_REFRESH_OPTIONS,
  clampRefreshSecondsForSource,
  downloadDataSourceFile,
  isStaticTextRefreshSource,
  normalizeDataSourceForCommit,
  reconcileColumnSchemas,
  reconcileColumnTypes,
  type ModalToastState,
  type ModalToastVariant,
  type UiRefreshPresetId,
} from "./dataSource/types"

export { reconcileColumnSchemas }

export type SceneLayer = EditableLayer

export interface DataSourceModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: "add" | "edit"
  initialSourceId?: string
  initialTab?: "add" | "replace"
  dataSources: DataSourceDef[]
  projectParams: ProjectParamItem[]
  projectId?: string
  projectSettings?: ProjectSettings
  onUpdateProjectSettings?: (next: ProjectSettings) => void | Promise<void>
  layers?: SceneLayer[]
  dataConditions?: DataConditionDef[]
  usedSourceTableKeys?: ReadonlySet<string>
  onSave: (nextSources: DataSourceDef[]) => void
  onCommitAll?: (payload: {
    dataSources: DataSourceDef[]
    layers?: SceneLayer[]
    dataConditions?: DataConditionDef[]
    connectionHistory?: ConnectionHistoryEntry[]
    replacementPlan?: ReplaceTableMappingPlan[]
  }) => void
  onNotify?: (message: string, variant?: "info" | "error") => void
  onOpenPlanSettings?: () => void
}

export interface DataSourceModalBodyProps extends Omit<DataSourceModalProps, "open"> {
  initialView?: DataSourceMainView
  initialTableId?: string
  requestCloseRef?: { current: (() => void) | null }
}

export function mergeExecutedSourceResult(
  item: DataSourceDef,
  result: Pick<DataSourceExecutionResult, "tables" | "rawPayload" | "rawText" | "updatedAt">,
  silent = false,
): DataSourceDef {
  const effectiveType = String(item.connectorType ?? item.type).toLowerCase()
  const isStreamSource =
    effectiveType === "webhook" ||
    effectiveType === "websocket" ||
    effectiveType === "postmessage"
  const resultHasRows = result.tables.some((t) => t.rows.length > 0)
  const itemHasRows = Boolean(item.tables?.some((t) => (t.rows?.length ?? 0) > 0))
  const isEmptyWebhookPoll =
    effectiveType === "webhook" && isEmptyWebhookPollPayload(result.rawPayload)
  if (
    silent &&
    effectiveType === "webhook" &&
    (isEmptyWebhookPoll || (!resultHasRows && itemHasRows))
  ) {
    return item
  }
  if (isEmptyWebhookPoll && itemHasRows) {
    return {
      ...item,
      config: {
        ...item.config,
        lastFetchedAt: result.updatedAt,
        lastError: null,
      },
    }
  }

  let mergedTables: DataTableDef[] | undefined
  if (result.tables.length > 0) {
    if (isStreamSource && item.tables && item.tables.length > 0) {
      const nextTables: DataTableDef[] = item.tables.map((t) => ({ ...t }))
      const singleTableMatch = item.tables.length === 1 && result.tables.length === 1
      for (const rt of result.tables) {
        let matchIdx = nextTables.findIndex((t) => t.id === rt.id || t.name === rt.name)
        if (matchIdx < 0 && singleTableMatch) {
          matchIdx = 0
        }
        if (matchIdx >= 0) {
          if (isUnmentionedSiblingTable(rt)) {
            continue
          }
          nextTables[matchIdx] = buildMergedLiveTable(rt, nextTables[matchIdx])
        } else {
          nextTables.push(buildMergedLiveTable(rt))
        }
      }
      mergedTables = nextTables
    } else {
      mergedTables = result.tables.map((rt) => {
        const existingTbl = item.tables?.find(
          (t) => t.id === rt.id || t.name === rt.name,
        )
        return buildMergedLiveTable(rt, existingTbl)
      })
    }
  } else if (!silent && item.tables && item.tables.length > 0) {
    mergedTables = item.tables.map((t) => ({ ...t, rows: [] }))
  } else {
    mergedTables = item.tables
  }

  const persistedRawPayload = isEmptyWebhookPoll
    ? []
    : isStreamSource
      ? buildMergedMultiTablePayload(item, mergedTables, result.tables, result.rawPayload)
      : result.rawPayload
  const persistedSampleJson = isEmptyWebhookPoll
    ? "[]"
    : persistedRawPayload !== result.rawPayload
      ? JSON.stringify(persistedRawPayload, null, 2)
      : result.rawText && result.rawText !== "[]"
        ? result.rawText
        : JSON.stringify(result.rawPayload ?? [], null, 2)

  return {
    ...item,
    updatedAt: result.updatedAt,
    sampleJson: persistedSampleJson,
    tables: mergedTables,
    config: {
      ...item.config,
      cachedData: persistedRawPayload,
      lastFetchedAt: result.updatedAt,
      lastError: null,
    },
  }
}

function buildMergedMultiTablePayload(
  source: DataSourceDef,
  mergedTables: DataTableDef[] | undefined,
  incomingTables: readonly ResolvedTable[],
  fallbackPayload: unknown,
): unknown {
  if (!mergedTables || mergedTables.length <= 1) return fallbackPayload
  if (source.parseMode === "jsonPath" || mergedTables.some((t) => Boolean(t.jsonPath?.trim()))) {
    return fallbackPayload
  }
  const hasPartialPreservation =
    incomingTables.some(isUnmentionedSiblingTable) || mergedTables.length > incomingTables.length
  if (!hasPartialPreservation) return fallbackPayload
  if (!mergedTables.some((t) => (t.rows?.length ?? 0) > 0)) return fallbackPayload
  const keys = mergedTables.map((t) => t.name || t.id)
  if (new Set(keys).size !== keys.length) return fallbackPayload
  return Object.fromEntries(mergedTables.map((t, idx) => [keys[idx]!, t.rows ?? []]))
}

export function buildMergedLiveTable(
  rt: ResolvedTable,
  existingTbl?: DataTableDef,
): DataTableDef {
  const reconciledSchemas = reconcileColumnSchemas(
    rt.columns,
    rt.columnTypes,
    existingTbl?.columnSchemas,
    rt.columnSchemas,
  )
  const reconciledTypes = reconcileColumnTypes(
    rt.columns,
    rt.columnTypes,
    existingTbl?.columnTypes,
    reconciledSchemas,
  )
  return {
    ...existingTbl,
    id: existingTbl?.id ?? rt.id,
    name: existingTbl?.name ?? rt.name,
    jsonPath: existingTbl?.jsonPath ?? rt.jsonPath,
    columns: rt.columns.length > 0 ? rt.columns : (existingTbl?.columns ?? []),
    columnTypes: reconciledTypes,
    columnSchemas: reconciledSchemas,
    rows: rt.rows,
  }
}

export function mergeLiveCacheIntoDataSource(
  ds: DataSourceDef,
  live: {
    rawPayload: unknown
    tables: readonly ResolvedTable[]
    updatedAt: string
    error?: string | null
  },
): DataSourceDef {
  if (live.error) {
    return {
      ...ds,
      config: {
        ...ds.config,
        lastFetchedAt: live.updatedAt,
        lastError: live.error,
      },
    }
  }
  const effectiveType = String(ds.connectorType ?? ds.type).toLowerCase()
  const isStreamSource =
    effectiveType === "webhook" ||
    effectiveType === "websocket" ||
    effectiveType === "postmessage"
  const liveHasRows = live.tables.some((t) => t.rows.length > 0)
  const dsHasRows = Boolean(ds.tables?.some((t) => (t.rows?.length ?? 0) > 0))
  const isEmptyWebhookPoll =
    effectiveType === "webhook" && isEmptyWebhookPollPayload(live.rawPayload)
  if ((isStreamSource && !liveHasRows && dsHasRows) || (isEmptyWebhookPoll && dsHasRows)) {
    return {
      ...ds,
      config: {
        ...ds.config,
        lastFetchedAt: live.updatedAt,
        lastError: null,
      },
    }
  }
  let mergedTables: DataTableDef[] | undefined
  if (live.tables.length > 0) {
    if (isStreamSource && ds.tables && ds.tables.length > 0) {
      const nextTables: DataTableDef[] = ds.tables.map((t) => ({ ...t }))
      const singleTableMatch = ds.tables.length === 1 && live.tables.length === 1
      for (const rt of live.tables) {
        let matchIdx = nextTables.findIndex((t) => t.id === rt.id || t.name === rt.name)
        if (matchIdx < 0 && singleTableMatch) {
          matchIdx = 0
        }
        if (matchIdx >= 0) {
          if (isUnmentionedSiblingTable(rt)) {
            continue
          }
          nextTables[matchIdx] = buildMergedLiveTable(rt, nextTables[matchIdx])
        } else {
          nextTables.push(buildMergedLiveTable(rt))
        }
      }
      mergedTables = nextTables
    } else {
      mergedTables = live.tables.map((rt, idx) => {
        const existingTbl =
          ds.tables?.find((t) => t.id === rt.id || t.name === rt.name) ??
          (ds.tables?.length === 1 && live.tables.length === 1 ? ds.tables[0] : undefined) ??
          (ds.tables?.[idx]?.id === rt.id ? ds.tables[idx] : undefined)
        return buildMergedLiveTable(rt, existingTbl)
      })
    }
  } else if (!isStreamSource && ds.tables) {
    mergedTables = ds.tables.map((t) => ({ ...t, rows: [] }))
  } else {
    mergedTables = ds.tables
  }
  const persistedCachedData = isEmptyWebhookPoll
    ? []
    : isStreamSource
      ? buildMergedMultiTablePayload(ds, mergedTables, live.tables, live.rawPayload)
      : live.rawPayload
  return {
    ...ds,
    ...(mergedTables !== undefined ? { tables: mergedTables } : {}),
    config: {
      ...ds.config,
      cachedData: persistedCachedData,
      lastFetchedAt: live.updatedAt,
      lastError: null,
    },
  }
}

export function collectUsedSourceTableKeys(
  layers: readonly SceneLayer[] = [],
  dataSources: readonly DataSourceDef[] = [],
  dataConditions: readonly DataConditionDef[] = [],
): Set<string> {
  const keys = new Set<string>()
  const firstTableIdBySourceId = new Map<string, string>()
  for (const ds of dataSources) {
    const firstId = ds.tables?.[0]?.id
    if (firstId) firstTableIdBySourceId.set(ds.id, firstId)
  }

  const recordBinding = (sourceId: unknown, tableId: unknown) => {
    if (typeof sourceId !== "string" || !sourceId) return
    const resolvedTid =
      typeof tableId === "string" && tableId
        ? tableId
        : (firstTableIdBySourceId.get(sourceId) ?? "default")
    keys.add(`${sourceId}:${resolvedTid}`)
  }

  for (const layer of layers) {
    const chartData = layer.chart?.data as Record<string, unknown> | undefined
    if (chartData && typeof chartData === "object" && chartData.sourceMode === "public") {
      recordBinding(chartData.publicSourceId, chartData.publicTableId)
    }

    const kitObj = layer.kit as unknown as
      | (Record<string, unknown> & {
          options?: Record<string, unknown>
          source?: { options?: Record<string, unknown> }
        })
      | undefined
    if (kitObj && typeof kitObj === "object") {
      if (kitObj.sourceMode === "public") {
        recordBinding(kitObj.publicSourceId, kitObj.publicTableId)
      }
      const opts = kitObj.options
      if (opts && typeof opts === "object" && opts.__dt_source_mode === "public") {
        recordBinding(opts.__dt_public_source_id, opts.__dt_public_table_id)
      }
      const sourceOpts = kitObj.source?.options
      if (
        sourceOpts &&
        typeof sourceOpts === "object" &&
        sourceOpts.__dt_source_mode === "public"
      ) {
        recordBinding(sourceOpts.__dt_public_source_id, sourceOpts.__dt_public_table_id)
      }
    }
  }

  for (const cond of dataConditions) {
    const rules = cond.groups?.flatMap((g) => g.rules ?? []) ?? []
    for (const rule of rules) {
      const src = rule.sourceId
      if (
        typeof src !== "string" ||
        !src ||
        src === "$current" ||
        src === "builtin:project-params"
      ) {
        continue
      }
      if (src.includes(":")) {
        keys.add(src)
      } else {
        const firstTid = firstTableIdBySourceId.get(src) ?? "default"
        keys.add(`${src}:${firstTid}`)
        keys.add(src)
      }
    }
  }

  return keys
}

export function DataSourceModal(props: DataSourceModalProps) {
  const modalKey = `${props.mode}:${props.initialTab ?? "auto"}:${props.initialSourceId ?? "none"}`
  const requestCloseRef = useRef<(() => void) | null>(null)
  return (
    <Dialog
      open={props.open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && requestCloseRef.current) {
          requestCloseRef.current()
          return
        }
        props.onOpenChange(nextOpen)
      }}
    >
      {props.open ? (
        <DialogContent
          className="data-source-dialog flex h-[86vh] max-h-[840px] w-[92vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1380px]"
          showCloseButton
          onEscapeKeyDown={(e) => {
            if (
              typeof document !== "undefined" &&
              document.activeElement instanceof HTMLElement &&
              document.activeElement.dataset.inlineRenameInput === "true"
            ) {
              e.preventDefault()
            }
          }}
        >
          <DialogHeader className="shrink-0 border-b border-border px-4 py-3">
            <DialogTitle className="text-sm font-semibold">连接数据</DialogTitle>
            <DialogDescription className="text-xs">
              添加、管理、预览项目数据源或配置跨数据源替换映射
            </DialogDescription>
          </DialogHeader>
          <DataSourceModalBody key={modalKey} {...props} requestCloseRef={requestCloseRef} />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}

export function DataSourceModalBody({
  onOpenChange,
  mode,
  initialSourceId,
  initialTab,
  initialView,
  initialTableId,
  requestCloseRef,
  dataSources,
  projectParams = [],
  projectId = "default",
  projectSettings,
  onUpdateProjectSettings,
  layers,
  dataConditions,
  usedSourceTableKeys: initialUsedSourceTableKeys,
  onSave,
  onCommitAll,
  onNotify,
  onOpenPlanSettings,
}: DataSourceModalBodyProps) {
  const [draftSources, setDraftSources] = useState<DataSourceDef[]>(() =>
    structuredClone(dataSources),
  )
  const [draftLayers, setDraftLayers] = useState<SceneLayer[] | undefined>(() =>
    layers ? structuredClone(layers) : undefined,
  )
  const [draftConditions, setDraftConditions] = useState<DataConditionDef[] | undefined>(() =>
    dataConditions ? structuredClone(dataConditions) : undefined,
  )
  const [hasAppliedReplacement, setHasAppliedReplacement] = useState(false)
  const [lastReplacementPlan, setLastReplacementPlan] = useState<ReplaceTableMappingPlan[] | undefined>(undefined)
  const [unsavedConfirmOpen, setUnsavedConfirmOpen] = useState(false)
  const [draftHistory, setDraftHistory] = useState<ConnectionHistoryEntry[]>(() =>
    projectSettings?.connectionHistory ? structuredClone(projectSettings.connectionHistory) : [],
  )

  const initialResolvedSourceId = useMemo(() => {
    if (initialSourceId && dataSources.some((s) => s.id === initialSourceId)) {
      return initialSourceId
    }
    return dataSources[0]?.id
  }, [dataSources, initialSourceId])

  const [activeView, setActiveView] = useState<DataSourceMainView>(() => {
    if (initialView) return initialView
    if (initialTab === "replace") return "replace"
    if (initialTab === "add") return "add"
    if (mode === "edit" && initialResolvedSourceId) return "connection"
    return "add"
  })
  const [selectedSourceId, setSelectedSourceId] = useState<string | undefined>(
    initialResolvedSourceId,
  )
  const [selectedTableId, setSelectedTableId] = useState<string | undefined>(initialTableId)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)

  const [connectorModalState, setConnectorModalState] = useState<{
    open: boolean
    connectorType: DataConnectorType
    editingSource: DataSourceDef | null
  }>({
    open: false,
    connectorType: "api",
    editingSource: null,
  })

  const [toast, setToast] = useState<ModalToastState | null>(null)
  const [refreshingSourceId, setRefreshingSourceId] = useState<string | null>(null)
  const toastIdRef = useRef(0)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const polledWebhookIdsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    }
  }, [])

  const liveSyncedDraftSources = useMemo(() => {
    return draftSources.map((draft) => {
      if (draft.unsaved) return draft
      const incoming = dataSources.find((s) => s.id === draft.id)
      if (!incoming) return draft
      const incomingFetched =
        typeof incoming.config?.lastFetchedAt === "string" ? incoming.config.lastFetchedAt : ""
      const draftFetched =
        typeof draft.config?.lastFetchedAt === "string" ? draft.config.lastFetchedAt : ""
      if (!incomingFetched || incomingFetched === draftFetched) return draft
      const incomingMs = Date.parse(incomingFetched)
      const draftMs = draftFetched ? Date.parse(draftFetched) : Number.NEGATIVE_INFINITY
      if (Number.isFinite(incomingMs) && Number.isFinite(draftMs) && incomingMs <= draftMs) {
        return draft
      }
      return {
        ...draft,
        updatedAt: incoming.updatedAt,
        sampleJson: incoming.sampleJson,
        tables: incoming.tables ?? draft.tables,
        config: {
          ...draft.config,
          cachedData: incoming.config?.cachedData,
          lastFetchedAt: incomingFetched,
          lastError: incoming.config?.lastError ?? null,
        },
      }
    })
  }, [draftSources, dataSources])

  const showModalToast = useCallback(
    (message: string, variant: ModalToastVariant = "info") => {
      toastIdRef.current += 1
      const id = toastIdRef.current
      setToast({ id, message, variant })
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
      toastTimerRef.current = setTimeout(() => {
        setToast((prev) => (prev?.id === id ? null : prev))
      }, 3500)
      if (variant === "error") {
        onNotify?.(message, "error")
      } else if (variant === "success" || variant === "info") {
        onNotify?.(message, "info")
      }
    },
    [onNotify],
  )

  const usedSourceTableKeys = useMemo(() => {
    if (!hasAppliedReplacement && initialUsedSourceTableKeys && !draftLayers) {
      return initialUsedSourceTableKeys
    }
    const computed = collectUsedSourceTableKeys(
      draftLayers,
      liveSyncedDraftSources,
      draftConditions,
    )
    if (!hasAppliedReplacement && initialUsedSourceTableKeys) {
      for (const k of initialUsedSourceTableKeys) computed.add(k)
    }
    return computed
  }, [
    hasAppliedReplacement,
    initialUsedSourceTableKeys,
    draftLayers,
    liveSyncedDraftSources,
    draftConditions,
  ])

  const selectedSource = useMemo(
    () => liveSyncedDraftSources.find((s) => s.id === selectedSourceId),
    [liveSyncedDraftSources, selectedSourceId],
  )

  const selectedTable = useMemo(() => {
    if (!selectedSource) return undefined
    const tables = selectedSource.tables ?? []
    return tables.find((t) => t.id === selectedTableId) ?? tables[0]
  }, [selectedSource, selectedTableId])

  const executeAndMergeSource = useCallback(
    async (target: DataSourceDef, silent = false) => {
      setRefreshingSourceId(target.id)
      try {
        const result = await executeDataSource(target, { projectParams })
        if (result.error) {
          if (!silent) showModalToast(result.error, "error")
          return
        }
        setDraftSources((prev) =>
          prev.map((item) =>
            item.id === target.id ? mergeExecutedSourceResult(item, result, silent) : item,
          ),
        )
        if (!silent) {
          showModalToast(`「${target.name}」数据已更新`, "success")
        }
      } catch (err) {
        if (!silent) {
          showModalToast(err instanceof Error ? err.message : "刷新数据源失败", "error")
        }
      } finally {
        setRefreshingSourceId((cur) => (cur === target.id ? null : cur))
      }
    },
    [projectParams, showModalToast],
  )

  useEffect(() => {
    if (!selectedSource) return
    if (activeView !== "connection" && activeView !== "table") return
    const effectiveType = String(selectedSource.connectorType ?? selectedSource.type).toLowerCase()
    if (effectiveType !== "webhook") return
    if (polledWebhookIdsRef.current.has(selectedSource.id)) return
    polledWebhookIdsRef.current.add(selectedSource.id)
    void executeAndMergeSource(selectedSource, true)
  }, [activeView, selectedSource, executeAndMergeSource])

  const handleRenameSource = (sourceId: string, nextName: string) => {
    const trimmed = nextName.trim()
    if (!trimmed) return
    setDraftSources((prev) =>
      prev.map((ds) =>
        ds.id === sourceId ? { ...ds, name: trimmed, unsaved: true } : ds,
      ),
    )
  }

  const handleRenameTable = (sourceId: string, tableId: string, nextName: string) => {
    const trimmed = nextName.trim()
    if (!trimmed) return
    setDraftSources((prev) =>
      prev.map((ds) => {
        if (ds.id !== sourceId) return ds
        const baseTables =
          ds.tables && ds.tables.length > 0
            ? ds.tables
            : [{ id: tableId, name: trimmed }]
        return {
          ...ds,
          unsaved: true,
          tables: baseTables.map((t) => (t.id === tableId ? { ...t, name: trimmed } : t)),
        }
      }),
    )
  }

  const handleUpdateSourceRefreshPolicy = (
    sourceId: string,
    presetId: UiRefreshPresetId,
    customSec?: number,
  ) => {
    let wasClampedNotice = false
    setDraftSources((prev) =>
      prev.map((ds) => {
        if (ds.id !== sourceId) return ds
        const opt = UI_REFRESH_OPTIONS.find((item) => item.id === presetId)
        const rawSec =
          presetId === "custom"
            ? Math.max(1, Math.trunc(customSec ?? resolveRefreshIntervalSec(ds)) || 10)
            : (opt?.intervalSec ?? 0)
        const { seconds: nextSec, clamped } = clampRefreshSecondsForSource(ds, rawSec)
        if (clamped && isStaticTextRefreshSource(ds)) {
          wasClampedNotice = true
        }
        const effectivePresetId: UiRefreshPresetId =
          presetId === "1s" && clamped && isStaticTextRefreshSource(ds) ? "10s" : presetId
        return {
          ...ds,
          unsaved: true,
          refreshSec: nextSec,
          refreshPolicy: {
            ...ds.refreshPolicy,
            enabled: nextSec > 0,
            intervalSec: nextSec,
            mode:
              effectivePresetId === "none"
                ? "none"
                : effectivePresetId === "custom"
                  ? "custom"
                  : "preset",
            presetId: effectivePresetId,
            ...(effectivePresetId === "custom" ? { customSec: nextSec } : {}),
          },
          config: {
            ...ds.config,
            refreshPreset: effectivePresetId,
          },
        }
      }),
    )
    if (wasClampedNotice) {
      showModalToast(TEXT_SOURCE_MIN_REFRESH_NOTICE, "error")
    }
  }

  const handleToggleTableRowCarousel = (
    sourceId: string,
    tableId: string,
    enabled: boolean,
  ) => {
    setDraftSources((prev) =>
      prev.map((ds) => {
        if (ds.id !== sourceId) return ds
        const baseTables =
          ds.tables && ds.tables.length > 0
            ? ds.tables
            : [{ id: tableId, name: ds.name || "table" }]
        return {
          ...ds,
          unsaved: true,
          tables: baseTables.map((t) =>
            t.id === tableId ? { ...t, rowCarousel: enabled } : t,
          ),
        }
      }),
    )
  }

  const handleResetSource = async (target: DataSourceDef) => {
    const strippedSource: DataSourceDef = {
      ...target,
      columnSchemas: undefined,
      tables: target.tables?.map((t) => ({
        ...t,
        columnSchemas: undefined,
        columnTypes: undefined,
      })),
    }
    try {
      const res = await executeDataSource(strippedSource, { projectParams })
      setDraftSources((prev) =>
        prev.map((ds) =>
          ds.id === target.id
            ? {
                ...mergeExecutedSourceResult(strippedSource, res, false),
                unsaved: true,
              }
            : ds,
        ),
      )
      showModalToast(`已初始化数据源「${target.name}」`, "success")
    } catch {
      setDraftSources((prev) =>
        prev.map((ds) =>
          ds.id === target.id ? { ...strippedSource, unsaved: true } : ds,
        ),
      )
      showModalToast(`已初始化数据源「${target.name}」`, "info")
    }
  }

  const handleUpdateTableRefreshPolicy = (
    sourceId: string,
    tableId: string,
    policy: DataRefreshPolicy,
  ) => {
    setDraftSources((prev) =>
      prev.map((ds) => {
        if (ds.id !== sourceId) return ds
        const baseTables =
          ds.tables && ds.tables.length > 0
            ? ds.tables
            : [{ id: tableId, name: ds.name || "table" }]
        return {
          ...ds,
          unsaved: true,
          tables: baseTables.map((t) =>
            t.id === tableId ? { ...t, refreshPolicy: policy } : t,
          ),
        }
      }),
    )
  }

  const handleUpdateTableSchema = (
    sourceId: string,
    tableId: string,
    columnSchemas: DataColumnSchema[],
    columnTypes: Record<string, DataColumnType>,
  ) => {
    setDraftSources((prev) =>
      prev.map((ds) => {
        if (ds.id !== sourceId) return ds
        const baseTables =
          ds.tables && ds.tables.length > 0
            ? ds.tables
            : [{ id: tableId, name: ds.name || "table" }]
        return {
          ...ds,
          unsaved: true,
          tables: baseTables.map((t) =>
            t.id === tableId
              ? {
                  ...t,
                  columnSchemas,
                  columnTypes,
                }
              : t,
          ),
        }
      }),
    )
  }

  const handleDeleteSource = (sourceId: string) => {
    setDraftSources((prev) => {
      const next = prev.filter((ds) => ds.id !== sourceId)
      if (selectedSourceId === sourceId) {
        if (next.length > 0) {
          setSelectedSourceId(next[0]!.id)
          setSelectedTableId(undefined)
          setActiveView("connection")
        } else {
          setSelectedSourceId(undefined)
          setSelectedTableId(undefined)
          setActiveView("add")
        }
      }
      return next
    })
    showModalToast("已移除数据源，点击「确定」后保存生效", "info")
  }

  const handleConnectorConfirm = (savedSource: DataSourceDef) => {
    polledWebhookIdsRef.current.delete(savedSource.id)
    const staged: DataSourceDef = {
      ...savedSource,
      unsaved: true,
      lastImportedAt: savedSource.lastImportedAt ?? new Date().toISOString(),
    }
    setDraftSources((prev) => {
      const exists = prev.some((s) => s.id === staged.id)
      return exists
        ? prev.map((s) => (s.id === staged.id ? staged : s))
        : [...prev, staged]
    })
    setSelectedSourceId(staged.id)
    setSelectedTableId(undefined)
    setActiveView("connection")
  }

  const handleCommitAll = () => {
    const committedSources = liveSyncedDraftSources.map((s) => {
      const normalized = normalizeDataSourceForCommit(s)
      return { ...normalized, unsaved: false }
    })

    if (projectSettings && onUpdateProjectSettings) {
      const prevHistJson = JSON.stringify(projectSettings.connectionHistory ?? [])
      const nextHistJson = JSON.stringify(draftHistory)
      if (prevHistJson !== nextHistJson) {
        void onUpdateProjectSettings({
          ...projectSettings,
          connectionHistory: draftHistory,
        })
      }
    }

    onSave(committedSources)
    onCommitAll?.({
      dataSources: committedSources,
      ...(hasAppliedReplacement && draftLayers ? { layers: draftLayers } : {}),
      ...(hasAppliedReplacement && draftConditions ? { dataConditions: draftConditions } : {}),
      ...(hasAppliedReplacement && lastReplacementPlan ? { replacementPlan: lastReplacementPlan } : {}),
      connectionHistory: draftHistory,
    })
    onNotify?.("数据源配置已保存", "info")
    setUnsavedConfirmOpen(false)
    onOpenChange(false)
  }

  const hasPendingChanges = useMemo(
    () =>
      liveSyncedDraftSources.some((s) => s.unsaved) ||
      hasAppliedReplacement ||
      liveSyncedDraftSources.length !== dataSources.length,
    [liveSyncedDraftSources, hasAppliedReplacement, dataSources.length],
  )

  const handleRequestClose = useCallback(() => {
    if (hasPendingChanges) {
      setUnsavedConfirmOpen(true)
      return
    }
    onOpenChange(false)
  }, [hasPendingChanges, onOpenChange])

  useEffect(() => {
    if (!requestCloseRef) return
    requestCloseRef.current = handleRequestClose
    return () => {
      requestCloseRef.current = null
    }
  }, [requestCloseRef, handleRequestClose])

  const planTier = projectSettings?.planTier ?? "basic"

  return (
    <div data-testid="ds-modal-body" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {toast ? (
        <div className="shrink-0 border-b border-border px-4 py-2">
          <ModalToastBanner toast={toast} onDismiss={() => setToast(null)} />
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <DataSourceSidebar
          dataSources={liveSyncedDraftSources}
          activeView={activeView}
          selectedSourceId={selectedSourceId}
          selectedTableId={selectedTableId}
          collapsed={sidebarCollapsed}
          usedSourceTableKeys={usedSourceTableKeys}
          onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
          onSelectAdd={() => {
            setActiveView("add")
            setSelectedTableId(undefined)
          }}
          onSelectReplace={() => {
            setActiveView("replace")
            setSelectedTableId(undefined)
          }}
          onSelectSource={(sourceId) => {
            setSelectedSourceId(sourceId)
            setSelectedTableId(undefined)
            setActiveView("connection")
          }}
          onSelectTable={(sourceId, tableId) => {
            setSelectedSourceId(sourceId)
            setSelectedTableId(tableId)
            setActiveView("table")
          }}
          onRenameSource={handleRenameSource}
          onRenameTable={handleRenameTable}
          onRefreshSource={(src) => {
            void executeAndMergeSource(src, false)
          }}
          onResetSource={(src) => {
            void handleResetSource(src)
          }}
        />

        <div className="min-h-0 min-w-0 flex-1 overflow-hidden bg-background/40">
          {activeView === "add" ? (
            <ConnectorCatalogGrid
              planTier={planTier}
              onSelectConnector={(connectorType) =>
                setConnectorModalState({
                  open: true,
                  connectorType,
                  editingSource: null,
                })
              }
              onOpenPlanSettings={onOpenPlanSettings}
            />
          ) : activeView === "replace" ? (
            <ReplaceDataSourceView
              dataSources={liveSyncedDraftSources}
              layers={draftLayers}
              dataConditions={draftConditions}
              usedSourceTableKeys={usedSourceTableKeys}
              onApplyReplacement={({
                layers: nextLayers,
                dataConditions: nextConditions,
                plan,
              }) => {
                setDraftLayers(nextLayers)
                setDraftConditions(nextConditions)
                setLastReplacementPlan(plan)
                setHasAppliedReplacement(true)
              }}
              onToast={showModalToast}
            />
          ) : activeView === "table" && selectedSource && selectedTable ? (
            <TableDetailPanel
              key={`${selectedSource.id}:${selectedTable.id}`}
              source={selectedSource}
              table={selectedTable}
              onBack={() => {
                setSelectedTableId(undefined)
                setActiveView("connection")
              }}
              onRenameTable={handleRenameTable}
              onUpdateTableRefreshPolicy={handleUpdateTableRefreshPolicy}
              onUpdateTableSchema={handleUpdateTableSchema}
              onToggleTableRowCarousel={handleToggleTableRowCarousel}
              onToast={showModalToast}
            />
          ) : activeView === "connection" && selectedSource ? (
            <ConnectionDetailPanel
              key={selectedSource.id}
              source={selectedSource}
              runtimeMode="bs"
              refreshing={refreshingSourceId === selectedSource.id}
              usedSourceTableKeys={usedSourceTableKeys}
              onRenameSource={handleRenameSource}
              onUpdateRefreshPolicy={handleUpdateSourceRefreshPolicy}
              onEditSource={(src) =>
                setConnectorModalState({
                  open: true,
                  connectorType: src.connectorType ?? src.type,
                  editingSource: src,
                })
              }
              onDeleteSource={handleDeleteSource}
              onRefreshSource={(src) => {
                void executeAndMergeSource(src, false)
              }}
              onDownloadFile={(src) => {
                const res = downloadDataSourceFile(src)
                if (res.ok && res.filename) {
                  showModalToast(`已开始下载「${res.filename}」`, "success")
                } else if (res.error) {
                  showModalToast(res.error, "error")
                }
              }}
              onToast={showModalToast}
              onSelectTable={(sourceId, tableId) => {
                setSelectedSourceId(sourceId)
                setSelectedTableId(tableId)
                setActiveView("table")
              }}
            />
          ) : (
            <ConnectorCatalogGrid
              planTier={planTier}
              onSelectConnector={(connectorType) =>
                setConnectorModalState({
                  open: true,
                  connectorType,
                  editingSource: null,
                })
              }
              onOpenPlanSettings={onOpenPlanSettings}
            />
          )}
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-between border-t border-border bg-card/80 px-4 py-3">
        <span className="text-xs text-muted-foreground">
          {draftSources.some((s) => s.unsaved)
            ? "存在未提交的数据源更改，点击「确定」后保存。"
            : `共 ${draftSources.length} 个数据源`}
        </span>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRequestClose}
          >
            取消
          </Button>
          <Button type="button" size="sm" onClick={handleCommitAll}>
            确定
          </Button>
        </div>
      </footer>

      <AlertDialog open={unsavedConfirmOpen} onOpenChange={setUnsavedConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>提示</AlertDialogTitle>
            <AlertDialogDescription>是否保存数据源的修改？</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                setUnsavedConfirmOpen(false)
                onOpenChange(false)
              }}
            >
              取消
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleCommitAll}>确定</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ConnectorFormModal
        open={connectorModalState.open}
        onOpenChange={(open) =>
          setConnectorModalState((prev) => ({ ...prev, open }))
        }
        connectorType={connectorModalState.connectorType}
        initialSource={connectorModalState.editingSource}
        projectId={projectId}
        projectParams={projectParams}
        connectionHistory={draftHistory}
        onUpdateConnectionHistory={setDraftHistory}
        onConfirm={handleConnectorConfirm}
        onCancel={() => undefined}
        onToast={showModalToast}
      />
    </div>
  )
}
