import { useEffect, useMemo, useState } from "react"
import { Check, Copy, Loader2, Play, Plus, Radio, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DataTableSkeleton } from "@/components/EditorSkeletons"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type {
  DataColumnType,
  DataSourceDef,
  DataTableDef,
  DataTableFieldMapping,
} from "@/lib/api"
import {
  computeDataSourceConfigFingerprint,
  executeDataSource,
  isEmptyWebhookPollPayload,
  isUnmentionedSiblingTable,
  matchPostMessageEvent,
  validateWebSocketConfig,
  type ResolvedTable,
} from "@/lib/dataEngine"
import { cn } from "@/lib/utils"
import {
  createDefaultSourceForConnector,
  extractTablePreviewRows,
  generateAlphanumericId,
  generateId,
  normalizeDataSourceForCommit,
  reconcileColumnSchemas,
  reconcileColumnTypes,
  resolveSourcePreviewTables,
  STREAM_FIELD_TYPE_OPTIONS,
  type ConnectorFormProps,
} from "./types"

function normalizeStreamModeUi(raw: unknown): "realtime" | "append" {
  return raw === "append" ? "append" : "realtime"
}

export function syncStreamDraftTablesFromResolved(
  baseTables: readonly DataTableDef[],
  resolvedTables: readonly ResolvedTable[],
  opts: {
    configChangedFromInitial?: boolean
    isEmptyWebhookPoll?: boolean
    shouldPreserveEmptyWebhookRows?: boolean
  } = {},
): DataTableDef[] {
  const {
    configChangedFromInitial = false,
    isEmptyWebhookPoll = false,
    shouldPreserveEmptyWebhookRows = false,
  } = opts
  return baseTables.map((tbl, idx) => {
    if (shouldPreserveEmptyWebhookRows) {
      return tbl
    }
    if (isEmptyWebhookPoll) {
      return { ...tbl, rows: [] }
    }
    const matched =
      resolvedTables.find(
        (r) =>
          (tbl.id && r.id === tbl.id) ||
          r.name === tbl.name ||
          (tbl.eventName && r.name === tbl.eventName),
      ) ??
      (baseTables.length === 1 && resolvedTables.length === 1
        ? resolvedTables[0]
        : resolvedTables[idx])
    const validMappings = (tbl.fieldMappings ?? []).filter(
      (f) => f.name.trim().length > 0,
    )
    if (!matched) {
      return {
        ...tbl,
        rows: [],
        ...(validMappings.length === 0
          ? { columns: [], columnTypes: {}, columnSchemas: undefined }
          : {}),
      }
    }
    if (
      isUnmentionedSiblingTable(matched) &&
      !configChangedFromInitial &&
      (tbl.rows?.length ?? 0) > 0
    ) {
      return tbl
    }
    if (matched.rows.length === 0) {
      return {
        ...tbl,
        rows: [],
        ...(validMappings.length === 0
          ? {
              columns: matched.columns,
              columnTypes: matched.columnTypes,
              columnSchemas: matched.columnSchemas,
            }
          : {}),
      }
    }
    const reconciledSchemas = reconcileColumnSchemas(
      matched.columns,
      matched.columnTypes,
      tbl.columnSchemas,
      matched.columnSchemas,
    )
    return {
      ...tbl,
      columns: validMappings.length > 0 ? tbl.columns : matched.columns,
      columnTypes:
        validMappings.length > 0
          ? tbl.columnTypes
          : reconcileColumnTypes(
              matched.columns,
              matched.columnTypes,
              tbl.columnTypes,
              reconciledSchemas,
            ),
      columnSchemas:
        validMappings.length > 0 ? tbl.columnSchemas : reconciledSchemas,
      rows: matched.rows,
    }
  })
}

export function applyPostMessageTestPayload(
  sourceDraft: DataSourceDef,
  sourceTables: readonly DataTableDef[],
  innerPayload: unknown,
  opts: {
    streamMode: "realtime" | "append"
    pollIntervalMs: number
    linkId: string
    hasInitialSource?: boolean
    initialFingerprint?: string
    nowIso?: string
  },
): {
  resolved: ResolvedTable[]
  nextDraft: DataSourceDef
  testedFingerprint: string
} {
  const candidate = buildStreamCandidateSource(sourceDraft, sourceTables, {
    kind: "postmessage",
    streamMode: opts.streamMode,
    pollIntervalMs: opts.pollIntervalMs,
    linkId: opts.linkId,
  })
  const resolved = resolveSourcePreviewTables(candidate, innerPayload)
  const currentFingerprint = computeDataSourceConfigFingerprint(candidate)
  const configChangedFromInitial =
    Boolean(opts.hasInitialSource) && currentFingerprint !== (opts.initialFingerprint ?? "")
  const serializedPayload = (() => {
    if (innerPayload === undefined) return "[]"
    try {
      return JSON.stringify(innerPayload, null, 2)
    } catch {
      return "[]"
    }
  })()
  const nowIso = opts.nowIso ?? new Date().toISOString()
  const baseTables =
    candidate.tables && candidate.tables.length > 0
      ? candidate.tables
      : sourceDraft.tables && sourceDraft.tables.length > 0
        ? sourceDraft.tables
        : sourceTables
  const nextTables = syncStreamDraftTablesFromResolved(baseTables, resolved, {
    configChangedFromInitial,
  })
  const nextDraft: DataSourceDef = {
    ...sourceDraft,
    sampleJson: serializedPayload,
    tables: nextTables,
    config: {
      ...sourceDraft.config,
      cachedData: innerPayload,
      lastFetchedAt: nowIso,
    },
  }
  const testedFingerprint = computeDataSourceConfigFingerprint(
    buildStreamCandidateSource(nextDraft, nextTables, {
      kind: "postmessage",
      streamMode: opts.streamMode,
      pollIntervalMs: opts.pollIntervalMs,
      linkId: opts.linkId,
    }),
  )
  return { resolved, nextDraft, testedFingerprint }
}

function buildStreamCandidateSource(
  sourceDraft: DataSourceDef,
  sourceTables: readonly DataTableDef[],
  opts: {
    kind: "websocket" | "webhook" | "postmessage"
    streamMode: "realtime" | "append"
    pollIntervalMs: number
    linkId: string
  },
): DataSourceDef {
  const cleanedTables = sourceTables.map((t) => {
    const validMappings = (t.fieldMappings ?? []).filter((f) => f.name.trim().length > 0)
    if (validMappings.length === 0) {
      return t
    }
    const prevSchemasByKey = new Map(
      (t.columnSchemas ?? []).map((s) => [s.originalName || s.name, s]),
    )
    const nextColumns = validMappings.map((f) => f.name.trim())
    const nextColumnTypes: Record<string, DataColumnType> = {}
    const nextColumnSchemas = validMappings.map((f) => {
      const name = f.name.trim()
      const existingSchema = prevSchemasByKey.get(name)
      const nextType = (f.type || existingSchema?.type || "string") as DataColumnType
      nextColumnTypes[name] = nextType
      return {
        name: existingSchema?.alias?.trim() || name,
        originalName: name,
        type: nextType,
        ...(existingSchema?.alias ? { alias: existingSchema.alias } : {}),
      }
    })
    return {
      ...t,
      columns: nextColumns,
      columnTypes: nextColumnTypes,
      columnSchemas: nextColumnSchemas,
    }
  })
  return {
    ...sourceDraft,
    tables: cleanedTables,
    config: {
      ...sourceDraft.config,
      streamMode: opts.streamMode,
      ...(opts.kind === "webhook" ? { pollIntervalMs: opts.pollIntervalMs || 1000 } : {}),
      ...(opts.kind === "postmessage" ? { linkId: opts.linkId } : {}),
    },
  }
}

export function StreamConnectorForm({
  connectorType,
  initialSource,
  projectId,
  projectParams,
  onConfirm,
  onCancel,
  onToast,
}: ConnectorFormProps) {
  const kind = String(connectorType).toLowerCase() as "websocket" | "webhook" | "postmessage"
  const [draft, setDraft] = useState<DataSourceDef>(() =>
    initialSource ? structuredClone(initialSource) : createDefaultSourceForConnector(kind, projectId),
  )

  const tables: DataTableDef[] = useMemo(() => {
    if (draft.tables && draft.tables.length > 0) return draft.tables
    return [
      {
        id: generateId("tbl"),
        name: "table",
        ...(kind === "websocket" ? { eventName: "table", eventParams: "" } : {}),
        maxRows: kind === "postmessage" ? 50 : 100,
        fieldMappings: [],
      },
    ]
  }, [draft.tables, kind])

  const [activeTableId, setActiveTableId] = useState<string>(() => tables[0]!.id)
  const [urlError, setUrlError] = useState("")
  const [wsParamError, setWsParamError] = useState("")
  const [copied, setCopied] = useState(false)
  const [testing, setTesting] = useState(false)
  const [listeningPostMessage, setListeningPostMessage] = useState(false)
  const [previewTables, setPreviewTables] = useState<ResolvedTable[]>(() => {
    if (!initialSource) return []
    const resolved = resolveSourcePreviewTables(draft)
    return resolved.some((t) => t.rows.length > 0 || t.columns.length > 0) ? resolved : []
  })

  const activeTable = tables.find((t) => t.id === activeTableId) ?? tables[0]!
  const cfg = (draft.config ?? {}) as Record<string, unknown>
  const protocol = String(cfg.protocol ?? "Socket.io")
  const wsMode = cfg.wsMode === "push" ? "push" : "pull"
  const streamMode = normalizeStreamModeUi(cfg.streamMode)
  const defaultMaxRows = kind === "postmessage" ? 50 : 100
  const maxRowsValue = Number(activeTable.maxRows ?? cfg.maxRows ?? defaultMaxRows) || defaultMaxRows
  const [generatedLinkId] = useState(() => generateAlphanumericId(12))
  const linkId = String(cfg.linkId ?? "") || generatedLinkId

  const [initialFingerprint] = useState<string>(() => {
    if (!initialSource) return ""
    const initCfg = (initialSource.config ?? {}) as Record<string, unknown>
    const initTables = initialSource.tables && initialSource.tables.length > 0 ? initialSource.tables : tables
    return computeDataSourceConfigFingerprint(
      buildStreamCandidateSource(initialSource, initTables, {
        kind,
        streamMode: normalizeStreamModeUi(initCfg.streamMode),
        pollIntervalMs: Number(initCfg.pollIntervalMs) || 1000,
        linkId: String(initCfg.linkId ?? "") || generatedLinkId,
      }),
    )
  })
  const [testedFingerprint, setTestedFingerprint] = useState<string | null>(null)

  useEffect(() => {
    if (kind !== "postmessage" || !listeningPostMessage || typeof window === "undefined") {
      return undefined
    }
    const pmFilterConfig = {
      origin: typeof cfg.origin === "string" ? cfg.origin : "*",
      linkId,
      messageType: typeof cfg.messageType === "string" ? cfg.messageType : "",
    }
    const handler = (event: MessageEvent) => {
      const matched = matchPostMessageEvent(event, pmFilterConfig)
      if (!matched.matched) return
      const inner = matched.payload
      const { resolved, nextDraft, testedFingerprint: nextTestedFp } = applyPostMessageTestPayload(
        draft,
        tables,
        inner,
        {
          streamMode,
          pollIntervalMs: Number(cfg.pollIntervalMs) || 1000,
          linkId,
          hasInitialSource: Boolean(initialSource),
          initialFingerprint,
        },
      )
      setPreviewTables(resolved)
      setDraft(nextDraft)
      setTestedFingerprint(nextTestedFp)
      onToast("已收到 PostMessage 测试消息", "success")
    }
    window.addEventListener("message", handler)
    return () => window.removeEventListener("message", handler)
  }, [
    kind,
    listeningPostMessage,
    linkId,
    cfg.origin,
    cfg.messageType,
    draft,
    tables,
    streamMode,
    cfg.pollIntervalMs,
    initialSource,
    initialFingerprint,
    onToast,
  ])

  const updateConfig = (patch: Record<string, unknown>) => {
    setDraft((prev) => ({
      ...prev,
      config: {
        ...prev.config,
        ...patch,
      },
    }))
  }

  const updateTables = (updater: (prev: DataTableDef[]) => DataTableDef[]) => {
    setDraft((prev) => {
      const base = prev.tables && prev.tables.length > 0 ? prev.tables : tables
      return { ...prev, tables: updater(base) }
    })
  }

  const updateActiveTable = (patch: Partial<DataTableDef>) => {
    updateTables((prev) =>
      prev.map((t) => (t.id === activeTable.id ? { ...t, ...patch } : t)),
    )
  }

  const handleCopy = async (text: string) => {
    if (!text) return
    try {
      await navigator.clipboard?.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
      onToast("已复制到剪贴板", "success")
    } catch {
      onToast("复制失败，请手动复制", "info")
    }
  }

  const handleAddTable = () => {
    const newId = generateId("tbl")
    const nextName = `table${tables.length + 1}`
    updateTables((prev) => [
      ...prev,
      {
        id: newId,
        name: nextName,
        ...(kind === "websocket" ? { eventName: nextName, eventParams: "" } : {}),
        maxRows: defaultMaxRows,
        fieldMappings: [],
      },
    ])
    setActiveTableId(newId)
  }

  const handleDeleteTable = (id: string) => {
    if (tables.length <= 1) return
    const nextTables = tables.filter((t) => t.id !== id)
    updateTables(() => nextTables)
    if (activeTable.id === id) {
      setActiveTableId(nextTables[0]!.id)
    }
  }

  const activeFields: DataTableFieldMapping[] = activeTable.fieldMappings ?? []

  const handleAddField = () => {
    updateActiveTable({
      fieldMappings: [...activeFields, { name: "", type: "string", dataField: "" }],
    })
  }

  const handleUpdateField = (idx: number, patch: Partial<DataTableFieldMapping>) => {
    updateActiveTable({
      fieldMappings: activeFields.map((f, i) => (i === idx ? { ...f, ...patch } : f)),
    })
  }

  const handleDeleteField = (idx: number) => {
    updateActiveTable({
      fieldMappings: activeFields.filter((_, i) => i !== idx),
    })
  }

  const buildCandidateSource = (sourceDraft: DataSourceDef = draft, sourceTables: DataTableDef[] = tables): DataSourceDef =>
    buildStreamCandidateSource(sourceDraft, sourceTables, {
      kind,
      streamMode,
      pollIntervalMs: Number(cfg.pollIntervalMs) || 1000,
      linkId,
    })

  const handleTestPreview = async () => {
    setUrlError("")
    setWsParamError("")
    const candidate = buildCandidateSource()
    if (kind === "websocket") {
      const wsCheck = validateWebSocketConfig(candidate, projectParams)
      if (!wsCheck.ok) {
        for (const errMsg of wsCheck.errors) {
          if (errMsg.includes("URL")) setUrlError(errMsg)
          else setWsParamError(errMsg)
        }
        onToast(wsCheck.errors[0] ?? "请输入正确的URL", "error")
        return
      }
    }
    if (kind === "postmessage") {
      setListeningPostMessage((prev) => !prev)
      return
    }
    setTesting(true)
    try {
      const res = await executeDataSource(candidate, { projectParams })
      if (res.error) {
        onToast(res.error, "error")
        return
      }
      const currentFingerprint = computeDataSourceConfigFingerprint(candidate)
      const configChangedFromInitial =
        Boolean(initialSource) && currentFingerprint !== initialFingerprint
      const isEmptyWebhookPoll =
        kind === "webhook" && isEmptyWebhookPollPayload(res.rawPayload)
      const hasExistingRows = Boolean(
        candidate.tables?.some((t) => (t.rows?.length ?? 0) > 0),
      )
      const shouldPreserveEmptyWebhookRows =
        isEmptyWebhookPoll && hasExistingRows && !configChangedFromInitial

      const serializedPayload = (() => {
        if (isEmptyWebhookPoll) return "[]"
        try {
          return JSON.stringify(res.rawPayload ?? [], null, 2)
        } catch {
          return "[]"
        }
      })()

      setPreviewTables(res.tables)
      setDraft((prev) => {
        const baseTables =
          candidate.tables && candidate.tables.length > 0
            ? candidate.tables
            : prev.tables && prev.tables.length > 0
              ? prev.tables
              : tables
        const nextTables = syncStreamDraftTablesFromResolved(baseTables, res.tables, {
          configChangedFromInitial,
          isEmptyWebhookPoll,
          shouldPreserveEmptyWebhookRows,
        })

        return {
          ...prev,
          ...(shouldPreserveEmptyWebhookRows ? {} : { sampleJson: serializedPayload }),
          tables: nextTables,
          config: {
            ...prev.config,
            ...(shouldPreserveEmptyWebhookRows
              ? {}
              : isEmptyWebhookPoll
                ? { cachedData: [] }
                : { cachedData: res.rawPayload }),
            lastFetchedAt: res.updatedAt,
          },
        }
      })
      const totalRows = res.tables.reduce((acc, t) => acc + t.rows.length, 0)
      setTestedFingerprint(currentFingerprint)
      onToast(`连接测试完成，共获取 ${totalRows} 条数据`, "success")
    } catch (err) {
      onToast(err instanceof Error ? err.message : "连接测试失败", "error")
    } finally {
      setTesting(false)
    }
  }

  const handleConfirm = () => {
    setUrlError("")
    setWsParamError("")
    const candidate = buildCandidateSource()

    if (kind === "websocket") {
      const wsCheck = validateWebSocketConfig(candidate, projectParams)
      if (!wsCheck.ok) {
        for (const errMsg of wsCheck.errors) {
          if (errMsg.includes("URL")) setUrlError(errMsg)
          else setWsParamError(errMsg)
        }
        onToast(wsCheck.errors[0] ?? "请输入正确的URL", "error")
        return
      }
    }

    for (const tbl of candidate.tables ?? []) {
      const tableIdentifier =
        kind === "websocket" && wsMode === "pull"
          ? (tbl.eventName ?? tbl.name).trim()
          : tbl.name.trim()
      if (!tableIdentifier) {
        onToast("表名不能为空", "error")
        return
      }
    }

    const hasDefinedFields = (candidate.tables ?? []).some((tbl) =>
      (tbl.fieldMappings ?? []).some((f) => f.name.trim().length > 0),
    )
    if (!hasDefinedFields) {
      onToast("请先定义表格字段", "error")
      return
    }

    const currentFingerprint = computeDataSourceConfigFingerprint(candidate)
    const editedSinceInitialOrTest =
      Boolean(initialSource) &&
      currentFingerprint !== initialFingerprint &&
      currentFingerprint !== testedFingerprint
    const finalCandidate: DataSourceDef = editedSinceInitialOrTest
      ? (() => {
          const nextCfg = { ...candidate.config }
          delete nextCfg.cachedData
          delete nextCfg.lastFetchedAt
          delete nextCfg.lastError
          return {
            ...candidate,
            sampleJson: "[]",
            tables: (candidate.tables ?? []).map((t) => ({ ...t, rows: [] })),
            config: nextCfg,
          }
        })()
      : candidate

    onConfirm(
      normalizeDataSourceForCommit({
        ...finalCandidate,
        lastImportedAt: new Date().toISOString(),
      }),
    )
  }

  const activePreviewTable =
    previewTables.find((t) => t.id === activeTable.id) ?? previewTables[0]
  const previewRows = extractTablePreviewRows(activePreviewTable, 50)

  return (
    <div className="flex flex-col gap-3" data-testid={`stream-connector-form-${kind}`}>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="stream-conn-name" className="text-xs">
            连接名称
          </Label>
          <Input
            id="stream-conn-name"
            value={draft.name}
            placeholder={kind === "postmessage" ? "请输入名称" : undefined}
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
            className="h-8 rounded-[2px] text-xs"
          />
        </div>

        {kind === "websocket" ? (
          <>
            <div className="flex flex-col gap-1">
              <Label htmlFor="ws-protocol" className="text-xs">
                协议
              </Label>
              <select
                id="ws-protocol"
                aria-label="协议"
                value={protocol}
                onChange={(e) => updateConfig({ protocol: e.target.value })}
                className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs outline-none focus:border-ring"
              >
                <option value="Socket.io">Socket.io</option>
                <option value="Ws">Ws</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="ws-mode" className="text-xs">
                模式
              </Label>
              <select
                id="ws-mode"
                aria-label="模式"
                value={wsMode}
                onChange={(e) => {
                  setWsParamError("")
                  updateConfig({ wsMode: e.target.value })
                }}
                className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs outline-none focus:border-ring"
              >
                <option value="pull">主动拉取数据</option>
                <option value="push">等待推送数据</option>
              </select>
            </div>
          </>
        ) : null}

        {kind !== "websocket" || wsMode === "push" ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="stream-data-response" className="text-xs">
              数据响应
            </Label>
            <select
              id="stream-data-response"
              aria-label="数据响应"
              value={streamMode}
              onChange={(e) => updateConfig({ streamMode: e.target.value })}
              className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs outline-none focus:border-ring"
            >
              <option value="realtime">实时更新</option>
              <option value="append">累积更新</option>
            </select>
          </div>
        ) : null}
      </div>

      {kind === "websocket" ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor="ws-url-input" className="text-xs">
            url
          </Label>
          <Input
            id="ws-url-input"
            value={draft.endpoint}
            onChange={(e) => {
              setDraft((prev) => ({ ...prev, endpoint: e.target.value }))
              if (urlError && e.target.value.trim()) setUrlError("")
            }}
            placeholder={protocol === "Socket.io" ? "https://" : "ws://"}
            aria-invalid={Boolean(urlError)}
            className="h-8 rounded-[2px] font-mono text-xs"
          />
          {urlError ? (
            <p role="alert" className="text-xs text-destructive">
              {urlError}
            </p>
          ) : null}
          {wsParamError ? (
            <p role="alert" className="text-xs text-destructive">
              {wsParamError}
            </p>
          ) : null}
        </div>
      ) : null}

      {kind === "webhook" ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="webhook-url-input" className="text-xs">
              url
            </Label>
            <div className="flex items-center">
              <span className="flex h-8 items-center rounded-l-[2px] border border-r-0 border-input bg-muted px-2.5 font-mono text-[11px] font-semibold text-primary">
                POST
              </span>
              <Input
                id="webhook-url-input"
                value={draft.endpoint}
                readOnly
                className="h-8 flex-1 rounded-none font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="复制URL"
                onClick={() => void handleCopy(draft.endpoint)}
                className="h-8 rounded-l-none rounded-r-[2px] border-l-0 px-2.5 text-xs"
              >
                {copied ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
              </Button>
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="webhook-secret-input" className="text-xs">
              鉴权密钥（可选，配置后推送需带 X-Webhook-Secret 或 X-Webhook-Signature-256）
            </Label>
            <Input
              id="webhook-secret-input"
              type="password"
              value={String(cfg.secret ?? "")}
              onChange={(e) => updateConfig({ secret: e.target.value })}
              placeholder="留空则不强制密钥校验；建议生产环境配置密钥"
              className="h-8 rounded-[2px] font-mono text-xs"
            />
          </div>
          <div className="flex items-center justify-between gap-2 rounded-[2px] border border-border bg-muted/15 px-2.5 py-1.5 text-[11px] text-muted-foreground">
            <code className="min-w-0 flex-1 truncate font-mono">
              {`curl -X POST "${draft.endpoint}" -H "Content-Type: application/json"${cfg.secret ? ' -H "X-Webhook-Secret: <secret>"' : ""} -d '[{"name":"示例","value":100}]'`}
            </code>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() =>
                void handleCopy(
                  `curl -X POST "${draft.endpoint}" -H "Content-Type: application/json"${cfg.secret ? ' -H "X-Webhook-Secret: <secret>"' : ""} -d '[{"name":"示例","value":100}]'`,
                )
              }
              className="h-6 shrink-0 px-2 text-[11px]"
            >
              复制 curl
            </Button>
          </div>
        </div>
      ) : null}

      {kind === "postmessage" ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="pm-link-id" className="text-xs">
              linkId
            </Label>
            <div className="flex items-center gap-1.5">
              <Input
                id="pm-link-id"
                value={linkId}
                readOnly
                className="h-8 flex-1 rounded-[2px] font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="复制linkId"
                onClick={() => void handleCopy(linkId)}
                className="h-8 rounded-[2px] px-2.5 text-xs"
              >
                {copied ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="pm-origin-input" className="text-xs">
                允许来源 Origin（安全白名单）
              </Label>
              <Input
                id="pm-origin-input"
                aria-label="允许来源 Origin"
                value={String(cfg.origin ?? "*")}
                onChange={(e) => updateConfig({ origin: e.target.value })}
                placeholder="*（生产建议填写如 https://parent.example.com）"
                className="h-8 rounded-[2px] font-mono text-xs"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="pm-message-type-input" className="text-xs">
                消息 type 过滤（可选）
              </Label>
              <Input
                id="pm-message-type-input"
                aria-label="消息 type 过滤"
                value={String(cfg.messageType ?? "")}
                onChange={(e) => updateConfig({ messageType: e.target.value })}
                placeholder="例如：sensor_update（留空则仅校验 linkId）"
                className="h-8 rounded-[2px] font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1 rounded-[2px] border border-border bg-muted/15 px-2.5 py-2 text-[11px] text-muted-foreground">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">宿主页面调用示例（iframe 嵌入大屏通信）</span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  const typePart = String(cfg.messageType ?? "").trim()
                    ? ` type: ${JSON.stringify(String(cfg.messageType).trim())},`
                    : ""
                  void handleCopy(
                    `iframe.contentWindow.postMessage({ linkId: ${JSON.stringify(linkId)},${typePart} data: [{ name: "设备A", value: 42 }] }, new URL(iframe.src).origin);`,
                  )
                }}
                className="h-6 shrink-0 px-2 text-[11px]"
              >
                复制示例代码
              </Button>
            </div>
            <code className="block overflow-x-auto font-mono text-[10px] text-foreground/85">
              {`iframe.contentWindow.postMessage({ linkId: "${linkId}"${String(cfg.messageType ?? "").trim() ? `, type: "${String(cfg.messageType).trim()}"` : ""}, data: [{ name: "设备A", value: 42 }] }, new URL(iframe.src).origin)`}
            </code>
          </div>
        </div>
      ) : null}

      <div
        className="grid grid-cols-1 gap-2.5 rounded-[2px] border border-border bg-muted/10 p-2.5 sm:grid-cols-[150px_1fr]"
        data-testid="define-tables"
      >
        <div className="flex flex-col gap-1.5 border-b border-border pb-2 sm:border-r sm:border-b-0 sm:pr-2.5 sm:pb-0">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={handleAddTable}
            className="h-7 justify-start rounded-[2px] text-xs"
          >
            <Plus className="mr-1 size-3" />
            添加数据表
          </Button>
          <div className="flex flex-col gap-1">
            {tables.map((tbl) => {
              const displayLabel =
                kind === "websocket" && wsMode === "pull"
                  ? tbl.eventName || tbl.name
                  : tbl.name
              const isActive = tbl.id === activeTable.id
              return (
                <div
                  key={tbl.id}
                  className={cn(
                    "flex items-center justify-between gap-1 rounded-[2px] border px-2 py-1 text-xs",
                    isActive
                      ? "border-primary bg-primary/15 text-primary"
                      : "border-transparent hover:bg-muted/40",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setActiveTableId(tbl.id)}
                    className="min-w-0 flex-1 truncate text-left"
                  >
                    {displayLabel || "未命名表"}
                  </button>
                  <button
                    type="button"
                    aria-label={`删除数据表 ${displayLabel}`}
                    disabled={tables.length <= 1}
                    onClick={() => handleDeleteTable(tbl.id)}
                    className="rounded p-0.5 text-muted-foreground hover:text-destructive disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              )
            })}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-2">
          {kind === "websocket" && wsMode === "pull" ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="stream-event-name" className="text-xs">
                  事件名
                </Label>
                <Input
                  id="stream-event-name"
                  value={activeTable.eventName ?? activeTable.name}
                  placeholder="请输入事件名"
                  onChange={(e) =>
                    updateActiveTable({ eventName: e.target.value, name: e.target.value })
                  }
                  className="h-7 rounded-[2px] text-xs"
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="stream-event-params" className="text-xs">
                  事件参数
                </Label>
                <Input
                  id="stream-event-params"
                  value={activeTable.eventParams ?? ""}
                  placeholder="参数格式：key1=value1&key2=value2"
                  onChange={(e) => {
                    setWsParamError("")
                    updateActiveTable({ eventParams: e.target.value })
                  }}
                  className="h-7 rounded-[2px] font-mono text-xs"
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="stream-table-name" className="text-xs">
                  表名
                </Label>
                <Input
                  id="stream-table-name"
                  value={activeTable.name}
                  placeholder="请输入表名"
                  onChange={(e) => updateActiveTable({ name: e.target.value })}
                  className="h-7 rounded-[2px] text-xs"
                />
              </div>
              {streamMode === "append" ? (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="stream-max-rows" className="text-xs">
                    最大数据量
                  </Label>
                  <Input
                    id="stream-max-rows"
                    type="number"
                    min={1}
                    value={maxRowsValue}
                    placeholder="请输入最大数据量"
                    onChange={(e) => {
                      const val = Math.max(1, Math.trunc(Number(e.target.value) || defaultMaxRows))
                      updateActiveTable({ maxRows: val })
                      updateConfig({ maxRows: val })
                    }}
                    className="h-7 rounded-[2px] text-xs"
                  />
                </div>
              ) : null}
            </div>
          )}

          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">字段定义</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={handleAddField}
              className="h-6 rounded-[2px] text-[11px]"
            >
              <Plus className="mr-1 size-3" />
              添加字段
            </Button>
          </div>

          <div className="overflow-x-auto rounded-[2px] border border-border">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-muted/50 text-[11px] text-muted-foreground">
                <tr>
                  <th className="border-b border-border px-2 py-1 font-medium">字段名</th>
                  <th className="w-24 border-b border-border px-2 py-1 font-medium">字段类型</th>
                  <th className="border-b border-border px-2 py-1 font-medium">数据字段名</th>
                  <th className="w-12 border-b border-border px-2 py-1 text-center font-medium">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {activeFields.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-2 py-3 text-center text-[11px] text-muted-foreground">
                      暂无字段，请点击「添加字段」定义表结构
                    </td>
                  </tr>
                ) : (
                  activeFields.map((field, idx) => (
                    <tr key={`stream_field_${idx}`} className="border-b border-border/50">
                      <td className="px-1 py-1">
                        <Input
                          value={field.name}
                          aria-label={`字段名 ${idx + 1}`}
                          placeholder="请输入..."
                          onChange={(e) => handleUpdateField(idx, { name: e.target.value })}
                          className="h-6 rounded-[2px] text-xs"
                        />
                      </td>
                      <td className="px-1 py-1">
                        <select
                          value={String(field.type || "string")}
                          aria-label={`字段类型 ${idx + 1}`}
                          onChange={(e) =>
                            handleUpdateField(idx, { type: e.target.value as DataColumnType })
                          }
                          className="h-6 w-full rounded-[2px] border border-input bg-background px-1 text-xs"
                        >
                          {STREAM_FIELD_TYPE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-1 py-1">
                        <Input
                          value={field.dataField}
                          aria-label={`数据字段名 ${idx + 1}`}
                          placeholder="请输入..."
                          onChange={(e) => handleUpdateField(idx, { dataField: e.target.value })}
                          className="h-6 rounded-[2px] font-mono text-xs"
                        />
                      </td>
                      <td className="px-1 py-1 text-center">
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          aria-label={`删除字段 ${field.name || idx + 1}`}
                          onClick={() => handleDeleteField(idx)}
                        >
                          <Trash2 className="size-3 text-muted-foreground hover:text-destructive" />
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={testing}
          onClick={() => void handleTestPreview()}
          className="h-7 rounded-[2px] text-xs"
        >
          {testing ? (
            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
          ) : kind === "postmessage" ? (
            <Radio className={cn("mr-1.5 size-3.5", listeningPostMessage && "text-emerald-400")} />
          ) : (
            <Play className="mr-1.5 size-3.5" />
          )}
          {kind === "postmessage"
            ? listeningPostMessage
              ? "停止监听测试"
              : "监听测试消息"
            : "测试连接/预览"}
        </Button>
        {kind === "postmessage" && listeningPostMessage ? (
          <span className="text-[11px] text-emerald-400">正在监听 window.postMessage...</span>
        ) : null}
      </div>

      {testing ? (
        <DataTableSkeleton rows={3} label="正在测试数据流预览…" />
      ) : previewRows.length > 0 && activePreviewTable ? (
        <div className="max-h-32 overflow-auto rounded-[2px] border border-border">
          <table className="w-full border-collapse text-left text-[11px]">
            <thead className="sticky top-0 bg-muted">
              <tr>
                {activePreviewTable.columns.map((c) => (
                  <th key={c} className="border-b border-r border-border px-2 py-1 font-medium">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {previewRows.map((row, idx) => (
                <tr key={`stream_preview_${idx}`} className="border-b border-border/50">
                  {activePreviewTable.columns.map((c) => (
                    <td key={c} className="max-w-[140px] truncate border-r border-border/50 px-2 py-1">
                      {row[c] === undefined || row[c] === null ? "" : String(row[c])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button type="button" size="sm" onClick={handleConfirm}>
          {kind === "webhook" ? "确认" : "确定"}
        </Button>
      </div>
    </div>
  )
}
