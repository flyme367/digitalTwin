import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from "react"
import {
  Check,
  Database,
  History,
  Loader2,
  Pencil,
  Play,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { DataTableListSkeleton, DataTableSkeleton } from "@/components/EditorSkeletons"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import type { ConnectionHistoryEntry, DataSourceDef, DataTableDef, DbTableInfoItem } from "@/lib/api"
import {
  getConnectorProtocolBadge,
  isHttpSqlConnectorType,
  isProprietaryDbConnectorType,
} from "@/lib/data/connectors"
import { mapConnectorToDbKind } from "@/lib/dataFeedWire"
import { validateBridgeUrlFormat } from "@/lib/data/execution"
export { validateBridgeUrlFormat }
import {
  MAX_UPLOAD_DATA_FILE_BYTES,
  executeDataSource,
  formatConnectionHistoryLabel,
  getConnectorMeta,
  removeConnectionHistory,
  renameConnectionHistory,
  testDbConnection,
  upsertConnectionHistory,
  validateInfluxFluxQuery,
  type ResolvedTable,
} from "@/lib/dataEngine"
import { cn } from "@/lib/utils"
import {
  bytesToBase64,
  createDefaultSourceForConnector,
  extractTablePreviewRows,
  generateId,
  normalizeConnectorTypeAlias,
  normalizeDataSourceForCommit,
  reconcileColumnSchemas,
  reconcileColumnTypes,
  resolveSourcePreviewTables,
  type ConnectorFormProps,
} from "./types"

const CHARSET_OPTIONS = ["utf8", "gbk", "utf8mb4"] as const

const MSSQL_VERSIONS = [
  "SQL Server 2012/2014/2016/2017",
  "SQL Server 2008 R2",
  "SQL Server 2008",
  "SQL Server 2005",
  "SQL Server 2000",
] as const

export function buildDbQueryConfigSignature(source: DataSourceDef): string {
  const cfg = (source.config ?? {}) as Record<string, unknown>
  const normalizedType = normalizeConnectorTypeAlias(source.connectorType ?? source.type)
  const selectedTables = Array.isArray(cfg.selectedTables)
    ? cfg.selectedTables.map(String).filter(Boolean)
    : []
  return JSON.stringify({
    connectorType: normalizedType,
    host: String(cfg.host ?? "localhost").trim(),
    port: String(cfg.port ?? "").trim(),
    username: String(cfg.username ?? ""),
    password: String(cfg.password ?? ""),
    database: String(cfg.database ?? "").trim(),
    defaultDatabase: String(cfg.defaultDatabase ?? "").trim(),
    schema: String(cfg.schema ?? "").trim(),
    mode: normalizedType === "mongodb" ? "tables" : cfg.mode === "sql" ? "sql" : "tables",
    sql: String(cfg.sql ?? "").trim(),
    selectedTables,
    charset: String(cfg.charset ?? ""),
    ssl: Boolean(cfg.ssl),
    trustServerCertificate: Boolean(cfg.trustServerCertificate),
    serverVersion: String(cfg.serverVersion ?? ""),
    deployment: String(cfg.deployment ?? ""),
    influxVersion: String(cfg.influxVersion ?? ""),
    org: String(cfg.org ?? ""),
    token: String(cfg.token ?? ""),
    bridgeUrl: String(cfg.bridgeUrl ?? "").trim(),
    endpoint: String(source.endpoint ?? cfg.endpoint ?? "").trim(),
    sqliteFileName: String(cfg.filename ?? source.filePath ?? ""),
  })
}

export function buildCommittedDbTables(
  existingTables: readonly DataTableDef[] | undefined,
  fetchedTables: readonly ResolvedTable[],
  selectedTableNames: readonly string[],
  previewTables: readonly ResolvedTable[],
  useFetched: boolean,
): DataTableDef[] {
  if (useFetched && fetchedTables.length > 0) {
    return fetchedTables.map((t) => {
      const existing = existingTables?.find((x) => x.name === t.name)
      const reconciledSchemas = reconcileColumnSchemas(
        t.columns,
        t.columnTypes,
        existing?.columnSchemas,
        t.columnSchemas,
      )
      return {
        ...existing,
        id: existing?.id ?? generateId("tbl"),
        name: t.name,
        columns: t.columns,
        columnTypes: reconcileColumnTypes(
          t.columns,
          t.columnTypes,
          existing?.columnTypes,
          reconciledSchemas,
        ),
        columnSchemas: reconciledSchemas,
        rows: t.rows,
      }
    })
  }
  return selectedTableNames.map((name) => {
    const existing = existingTables?.find((x) => x.name === name)
    const matched = useFetched ? undefined : previewTables.find((p) => p.name === name)
    const reconciledSchemas = matched
      ? reconcileColumnSchemas(
          matched.columns,
          matched.columnTypes,
          existing?.columnSchemas,
          matched.columnSchemas,
        )
      : existing?.columnSchemas
    return {
      ...existing,
      id: existing?.id ?? generateId("tbl"),
      name,
      ...(matched
        ? {
            columns: matched.columns,
            columnTypes: reconcileColumnTypes(
              matched.columns,
              matched.columnTypes,
              existing?.columnTypes,
              reconciledSchemas,
            ),
            columnSchemas: reconciledSchemas,
            rows: matched.rows,
          }
        : {}),
    }
  })
}

export function buildCommittedSqlTables(
  existingTables: readonly DataTableDef[] | undefined,
  previewTables: readonly ResolvedTable[],
  sqlText: string,
): DataTableDef[] {
  if (previewTables.length > 0) {
    return previewTables.map((t) => {
      const sqlTableName = t.name || "sql_result"
      const sqlTableId = t.id
      const existing =
        existingTables?.find(
          (x) => (sqlTableId && x.id === sqlTableId) || x.name === sqlTableName,
        ) ??
        (previewTables.length === 1 && existingTables?.length === 1
          ? existingTables[0]
          : undefined)
      const reconciledSchemas = reconcileColumnSchemas(
        t.columns,
        t.columnTypes,
        existing?.columnSchemas,
        t.columnSchemas,
      )
      return {
        ...existing,
        id: existing?.id || sqlTableId || generateId("tbl"),
        name: sqlTableName,
        sql: sqlText,
        columns: t.columns,
        columnTypes: reconcileColumnTypes(
          t.columns,
          t.columnTypes,
          existing?.columnTypes,
          reconciledSchemas,
        ),
        columnSchemas: reconciledSchemas,
        rows: t.rows,
        ...(existing?.refreshPolicy ? { refreshPolicy: existing.refreshPolicy } : {}),
      }
    })
  }
  const existing = existingTables?.[0]
  return [
    {
      ...existing,
      id: existing?.id ?? generateId("tbl"),
      name: existing?.name || "sql_result",
      sql: sqlText,
      ...(existing?.refreshPolicy ? { refreshPolicy: existing.refreshPolicy } : {}),
    },
  ]
}

export function handleConnectionHistoryEscape(params: {
  key: string
  historyOpen: boolean
  isRenaming: boolean
  preventDefault: () => void
  stopPropagation: () => void
  stopImmediatePropagation?: () => void
  closeHistory: () => void
  cancelRename?: () => void
  focusTrigger?: () => void
}): boolean {
  if (params.key !== "Escape" || !params.historyOpen) {
    return false
  }
  if (params.isRenaming) {
    if (!params.cancelRename) {
      return false
    }
    params.preventDefault()
    params.stopPropagation()
    params.stopImmediatePropagation?.()
    params.cancelRename()
    return true
  }
  params.preventDefault()
  params.stopPropagation()
  params.stopImmediatePropagation?.()
  params.closeHistory()
  params.focusTrigger?.()
  return true
}

export function DatabaseConnectorForm({
  connectorType,
  initialSource,
  projectId,
  projectParams,
  connectionHistory,
  onUpdateConnectionHistory,
  onConfirm,
  onCancel,
  onToast,
  defaultHistoryOpen = false,
}: ConnectorFormProps & { defaultHistoryOpen?: boolean }) {
  const normalizedType = normalizeConnectorTypeAlias(connectorType)
  const meta = getConnectorMeta(normalizedType)
  const mappedKind = mapConnectorToDbKind(normalizedType)
  const protocolBadge = getConnectorProtocolBadge(normalizedType)
  const isSqlite = normalizedType === "sqlite"
  const isMongo = normalizedType === "mongodb"
  const isInflux = normalizedType === "influxdb"
  const isMssql = normalizedType === "sqlserver"
  const isPostgres = mappedKind === "postgres"
  const isMysql = mappedKind === "mysql"
  const isHttpSql = isHttpSqlConnectorType(normalizedType)
  const isProprietaryDb = isProprietaryDbConnectorType(normalizedType)
  const isTdengine = normalizedType === "tdengine"

  const [draft, setDraft] = useState<DataSourceDef>(() =>
    initialSource
      ? structuredClone(initialSource)
      : createDefaultSourceForConnector(normalizedType, projectId),
  )

  const cfg = (draft.config ?? {}) as Record<string, unknown>

  const [portDraft, setPortDraft] = useState<string>(() =>
    String(cfg.port ?? meta.defaultPort ?? ""),
  )

  const [sqliteFilename, setSqliteFilename] = useState<string>(() =>
    String(cfg.filename ?? draft.filePath ?? ""),
  )
  const [sqliteBytes, setSqliteBytes] = useState<Uint8Array | undefined>(undefined)
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const [connecting, setConnecting] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [connected, setConnected] = useState(false)
  const [fieldError, setFieldError] = useState("")
  const [databases, setDatabases] = useState<string[]>(() => {
    const db = String(cfg.database ?? "").trim()
    return db ? [db] : []
  })
  const [dbFilter, setDbFilter] = useState("")
  const [schemas, setSchemas] = useState<string[]>(() => {
    const sc = String(cfg.schema ?? "").trim()
    return sc ? [sc] : isPostgres ? ["public"] : []
  })
  const [availableTables, setAvailableTables] = useState<DbTableInfoItem[]>(() =>
    (draft.tables ?? [])
      .map((t) => ({ name: t.name, kind: "table" }))
      .filter((t) => t.name && t.name !== "table"),
  )
  const [tableSearch, setTableSearch] = useState("")
  const [sqlEditorVisible, setSqlEditorVisible] = useState<boolean>(() =>
    Boolean(String(cfg.sql ?? "").trim() || cfg.mode === "sql"),
  )

  const historyListboxId = useId()
  const [historyOpen, setHistoryOpen] = useState(defaultHistoryOpen)
  const [renamingHistoryId, setRenamingHistoryId] = useState<string | null>(null)
  const [historyAliasDraft, setHistoryAliasDraft] = useState("")
  const historyRenameInputRef = useRef<HTMLInputElement | null>(null)
  const historyTriggerRef = useRef<HTMLButtonElement | null>(null)
  const skipRenameBlurCommitRef = useRef(false)

  useEffect(() => {
    if (!historyOpen || typeof window === "undefined") return
    const onWindowKeyDown = (e: KeyboardEvent) => {
      handleConnectionHistoryEscape({
        key: e.key,
        historyOpen,
        isRenaming: renamingHistoryId !== null,
        preventDefault: () => e.preventDefault(),
        stopPropagation: () => e.stopPropagation(),
        stopImmediatePropagation: () => e.stopImmediatePropagation(),
        closeHistory: () => setHistoryOpen(false),
        cancelRename: () => {
          skipRenameBlurCommitRef.current = true
          setRenamingHistoryId(null)
        },
        focusTrigger: () => historyTriggerRef.current?.focus(),
      })
    }
    window.addEventListener("keydown", onWindowKeyDown, true)
    return () => window.removeEventListener("keydown", onWindowKeyDown, true)
  }, [historyOpen, renamingHistoryId])

  useEffect(() => {
    if (renamingHistoryId) {
      skipRenameBlurCommitRef.current = false
      historyRenameInputRef.current?.focus()
      historyRenameInputRef.current?.select()
    }
  }, [renamingHistoryId])

  const [previewTables, setPreviewTables] = useState<ResolvedTable[]>(() => {
    if (!initialSource) return []
    const resolved = resolveSourcePreviewTables(draft)
    return resolved.some((t) => t.rows.length > 0 || t.columns.length > 0) ? resolved : []
  })
  const [lastExecutedSignature, setLastExecutedSignature] = useState<string | null>(() => {
    if (!initialSource) return null
    const resolved = resolveSourcePreviewTables(draft)
    const hasExistingData = resolved.some((t) => t.rows.length > 0 || t.columns.length > 0)
    return hasExistingData ? buildDbQueryConfigSignature(draft) : null
  })
  const [activePreviewIdx, setActivePreviewIdx] = useState(0)

  const updateConfig = (patch: Record<string, unknown>) => {
    setDraft((prev) => ({
      ...prev,
      config: {
        ...prev.config,
        ...patch,
      },
    }))
  }

  const filteredHistory = useMemo(
    () =>
      connectionHistory.filter(
        (entry) => normalizeConnectorTypeAlias(entry.connectorType) === normalizedType,
      ),
    [connectionHistory, normalizedType],
  )

  const selectedHistoryEntry = filteredHistory.find(
    (entry) => entry.id === draft.connectionHistoryId,
  )

  const selectedTables: string[] = useMemo(() => {
    if (Array.isArray(cfg.selectedTables)) {
      return cfg.selectedTables.map(String).filter(Boolean)
    }
    return []
  }, [cfg.selectedTables])

  const filteredDatabases = useMemo(() => {
    const q = dbFilter.trim().toLowerCase()
    const list = q ? databases.filter((d) => d.toLowerCase().includes(q)) : databases
    const currentDb = String(cfg.database ?? "").trim()
    if (currentDb && !list.includes(currentDb) && !q) {
      return [currentDb, ...list]
    }
    return list
  }, [databases, dbFilter, cfg.database])

  const filteredTables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase()
    if (!q) return availableTables
    return availableTables.filter((t) => t.name.toLowerCase().includes(q))
  }, [availableTables, tableSearch])

  const buildCandidateSource = (overrides?: Record<string, unknown>): DataSourceDef => {
    const nextCfg: Record<string, unknown> = {
      ...draft.config,
      ...overrides,
      ...(sqliteBytes ? { sqliteBytes } : {}),
    }
    return {
      ...draft,
      config: nextCfg,
    }
  }

  const handleSqliteFile = async (file: File) => {
    setFieldError("")
    if (file.size > MAX_UPLOAD_DATA_FILE_BYTES) {
      const mb = (file.size / (1024 * 1024)).toFixed(2)
      const msg = `SQLite 文件超过 10MB 上传限制（当前 ${mb} MB），请压缩或使用服务端数据库`
      setFieldError(msg)
      onToast(msg, "error")
      return
    }
    setConnecting(true)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (bytes.byteLength === 0) {
        const msg = "SQLite 文件为空"
        setFieldError(msg)
        onToast(msg, "error")
        return
      }
      const sqliteBase64 = bytesToBase64(bytes)
      const candidate: DataSourceDef = {
        ...draft,
        filePath: file.name,
        config: {
          ...draft.config,
          filename: file.name,
          database: file.name,
          sqliteBytes: bytes,
          sqliteBase64,
        },
      }
      const connRes = await testDbConnection(candidate, projectParams)
      if (!connRes.ok) {
        const msg = connRes.message || "SQLite 数据库解析失败"
        setFieldError(msg)
        onToast(msg, "error")
        return
      }
      const discoveredNames = connRes.tables.map((t) => t.name).filter(Boolean)
      const queryCandidate: DataSourceDef = {
        ...candidate,
        tables: discoveredNames.map((n) => ({ id: generateId("tbl"), name: n })),
        config: {
          ...candidate.config,
          mode: "tables",
          selectedTables: discoveredNames,
        },
      }
      const execRes = await executeDataSource(queryCandidate, { projectParams })
      if (execRes.error) {
        setFieldError(execRes.error)
        onToast(execRes.error, "error")
        return
      }

      setSqliteFilename(file.name)
      setSqliteBytes(bytes)
      setAvailableTables(connRes.tables)
      setPreviewTables(execRes.tables)
      setActivePreviewIdx(0)
      setConnected(true)

      const persistedTables: DataTableDef[] = execRes.tables.map((t) => ({
        id: t.id || generateId("tbl"),
        name: t.name,
        columns: t.columns,
        columnTypes: t.columnTypes,
        columnSchemas: t.columnSchemas,
        rows: t.rows,
      }))

      setDraft((prev) => {
        const nextCfg: Record<string, unknown> = {
          ...prev.config,
          filename: file.name,
          database: file.name,
          sqliteBase64,
          mode: "tables",
          selectedTables: discoveredNames,
          cachedData: execRes.rawPayload,
          lastFetchedAt: execRes.updatedAt,
        }
        delete nextCfg.sqliteBytes
        return {
          ...prev,
          filePath: file.name,
          lastImportedAt: new Date().toISOString(),
          tables:
            persistedTables.length > 0
              ? persistedTables
              : discoveredNames.map((n) => ({ id: generateId("tbl"), name: n })),
          config: nextCfg,
        }
      })
      onToast(`已加载 SQLite（共 ${execRes.tables.length} 张表）`, "success")
    } catch (err) {
      const msg = err instanceof Error ? err.message : "SQLite 文件读取失败"
      setFieldError(msg)
      onToast(msg, "error")
    } finally {
      setConnecting(false)
    }
  }

  const handleSqliteDrop = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) void handleSqliteFile(file)
  }

  const validatePortInput = (): number | null => {
    const raw = portDraft.trim() || String(cfg.port ?? "").trim()
    if (isInflux && !raw) {
      return Number(meta.defaultPort ?? 8086)
    }
    if ((isHttpSql || isProprietaryDb) && !raw && (cfg.endpoint || cfg.bridgeUrl)) {
      return Number(meta.defaultPort ?? 80)
    }
    const num = Number(raw)
    if (!raw || !Number.isInteger(num) || num < 1 || num > 65_535) {
      return null
    }
    return num
  }

  const handleConnect = async (overrideCfg?: Record<string, unknown>) => {
    setFieldError("")
    const effectiveCfg = { ...cfg, ...overrideCfg }

    const portNum = validatePortInput()
    if (!isInflux && portNum === null) {
      const msg = "端口号必须在 1 到 65535 之间"
      setFieldError(msg)
      onToast(msg, "error")
      return
    }

    if (isProprietaryDb && !String(effectiveCfg.bridgeUrl ?? "").trim()) {
      const msg = `${meta.label} 需要配置 HTTP SQL 代理网关地址 (bridgeUrl)`
      setFieldError(msg)
      onToast(msg, "error")
      return
    }

    const bridgeFormatError = validateBridgeUrlFormat(effectiveCfg.bridgeUrl)
    if (bridgeFormatError) {
      setFieldError(bridgeFormatError)
      onToast(bridgeFormatError, "error")
      return
    }

    if (isHttpSql) {
      const endpointFormatError = validateBridgeUrlFormat(
        effectiveCfg.endpoint ?? draft.endpoint,
        "HTTP 接口地址",
      )
      if (endpointFormatError) {
        setFieldError(endpointFormatError)
        onToast(endpointFormatError, "error")
        return
      }
    }

    if (isMysql && !String(effectiveCfg.password ?? "")) {
      setFieldError("请输入密码")
      onToast("请输入密码", "error")
      return
    }

    const effectiveInfluxVer = String(effectiveCfg.influxVersion ?? "InfluxDB 3")
    if (isInflux && effectiveInfluxVer !== "InfluxDB 1" && !String(effectiveCfg.token ?? "").trim()) {
      setFieldError("请输入 token")
      onToast("请输入 token", "error")
      return
    }

    setConnecting(true)
    try {
      const candidate = buildCandidateSource(overrideCfg)
      const res = await testDbConnection(candidate, projectParams)
      if (!res.ok) {
        const msg = res.message || "数据库连接失败"
        setFieldError(msg)
        onToast(msg, "error")
        return
      }

      setConnected(true)
      setDatabases(res.databases)
      if (res.schemas.length > 0) {
        setSchemas(res.schemas)
      }
      setAvailableTables(res.tables)

      const chosenDb =
        String(effectiveCfg.database ?? "").trim() ||
        (res.databases.length > 0 ? res.databases[0]! : "")
      const chosenSchema =
        String(effectiveCfg.schema ?? "").trim() ||
        (res.schemas.length > 0 ? res.schemas[0]! : isPostgres ? "public" : "")

      const nextHistory = upsertConnectionHistory(connectionHistory, {
        id: draft.connectionHistoryId,
        connectorType: normalizedType,
        host: String(effectiveCfg.host ?? "localhost").trim(),
        port: portNum ?? meta.defaultPort ?? 0,
        username: String(effectiveCfg.username ?? ""),
        password: String(effectiveCfg.password ?? ""),
        database: chosenDb,
        schema: chosenSchema,
        charset: typeof effectiveCfg.charset === "string" ? effectiveCfg.charset : undefined,
        ssl: Boolean(effectiveCfg.ssl),
        trustServerCertificate: Boolean(effectiveCfg.trustServerCertificate),
        serverVersion:
          typeof effectiveCfg.serverVersion === "string" ? effectiveCfg.serverVersion : undefined,
        deployment:
          typeof effectiveCfg.deployment === "string" ? effectiveCfg.deployment : undefined,
        influxVersion:
          typeof effectiveCfg.influxVersion === "string" ? effectiveCfg.influxVersion : undefined,
        org: typeof effectiveCfg.org === "string" ? effectiveCfg.org : undefined,
        token: typeof effectiveCfg.token === "string" ? effectiveCfg.token : undefined,
        endpoint:
          String(effectiveCfg.endpoint ?? draft.endpoint ?? "").trim() || undefined,
        bridgeUrl: String(effectiveCfg.bridgeUrl ?? "").trim() || undefined,
      })
      onUpdateConnectionHistory(nextHistory)

      const matchedHist = nextHistory.find(
        (h) =>
          normalizeConnectorTypeAlias(h.connectorType) === normalizedType &&
          h.host === String(effectiveCfg.host ?? "localhost").trim() &&
          h.port === (portNum ?? meta.defaultPort ?? 0) &&
          h.username === String(effectiveCfg.username ?? ""),
      )

      setDraft((prev) => ({
        ...prev,
        ...(matchedHist ? { connectionHistoryId: matchedHist.id } : {}),
        config: {
          ...prev.config,
          ...overrideCfg,
          ...(chosenDb ? { database: chosenDb } : {}),
          ...(chosenSchema ? { schema: chosenSchema } : {}),
        },
      }))

      onToast(res.message || "连接成功", "success")
    } catch (err) {
      const msg = err instanceof Error ? err.message : "数据库连接异常"
      setFieldError(msg)
      onToast(msg, "error")
    } finally {
      setConnecting(false)
    }
  }

  const handleSelectHistory = (entry: ConnectionHistoryEntry) => {
    setHistoryOpen(false)
    setFieldError("")
    setPortDraft(String(entry.port))
    setDraft((prev) => ({
      ...prev,
      connectionHistoryId: entry.id,
      endpoint: entry.endpoint ?? "",
      config: {
        ...prev.config,
        host: entry.host,
        port: String(entry.port),
        username: entry.username,
        password: entry.password ?? "",
        database: entry.database ?? "",
        ...(entry.schema ? { schema: entry.schema } : {}),
        ...(entry.charset ? { charset: entry.charset } : {}),
        ...(entry.ssl !== undefined ? { ssl: entry.ssl } : {}),
        ...(entry.trustServerCertificate !== undefined
          ? { trustServerCertificate: entry.trustServerCertificate }
          : {}),
        ...(entry.serverVersion ? { serverVersion: entry.serverVersion } : {}),
        ...(entry.deployment ? { deployment: entry.deployment } : {}),
        ...(entry.influxVersion ? { influxVersion: entry.influxVersion } : {}),
        ...(entry.org !== undefined ? { org: entry.org } : {}),
        ...(entry.token !== undefined ? { token: entry.token } : {}),
        endpoint: entry.endpoint ?? "",
        bridgeUrl: entry.bridgeUrl ?? "",
      },
    }))
  }

  const handlePreviewSql = async () => {
    setFieldError("")
    const portNum = validatePortInput()
    if (!isInflux && !isSqlite && portNum === null) {
      const msg = "端口号必须在 1 到 65535 之间"
      setFieldError(msg)
      onToast(msg, "error")
      return
    }
    if (isProprietaryDb && !String(cfg.bridgeUrl ?? "").trim()) {
      const msg = `${meta.label} 需要配置 HTTP SQL 代理网关地址 (bridgeUrl)`
      setFieldError(msg)
      onToast(msg, "error")
      return
    }
    const previewBridgeErr = validateBridgeUrlFormat(cfg.bridgeUrl)
    if (previewBridgeErr) {
      setFieldError(previewBridgeErr)
      onToast(previewBridgeErr, "error")
      return
    }
    if (isHttpSql) {
      const previewEndpointErr = validateBridgeUrlFormat(
        cfg.endpoint ?? draft.endpoint,
        "HTTP 接口地址",
      )
      if (previewEndpointErr) {
        setFieldError(previewEndpointErr)
        onToast(previewEndpointErr, "error")
        return
      }
    }
    const sqlText = String(cfg.sql ?? "")
    if (isInflux && cfg.influxVersion === "InfluxDB 2") {
      const fluxCheck = validateInfluxFluxQuery(sqlText)
      if (!fluxCheck.ok) {
        setFieldError(fluxCheck.error)
        onToast(fluxCheck.error, "error")
        return
      }
    }
    if (!sqlText.trim()) {
      const msg = "请输入查询语句"
      setFieldError(msg)
      onToast(msg, "error")
      return
    }
    setPreviewing(true)
    try {
      const candidate = buildCandidateSource({ mode: "sql" })
      const querySig = buildDbQueryConfigSignature(candidate)
      const res = await executeDataSource(candidate, { projectParams })
      if (res.error) {
        setLastExecutedSignature(null)
        setFieldError(res.error)
        onToast(res.error, "error")
        return
      }
      setPreviewTables(res.tables)
      setActivePreviewIdx(0)
      setLastExecutedSignature(querySig)
      setDraft((prev) => ({
        ...prev,
        config: {
          ...prev.config,
          cachedData: res.rawPayload,
          lastFetchedAt: res.updatedAt,
        },
      }))
      onToast(
        `查询预览成功（${res.tables.reduce((s, t) => s + t.rows.length, 0)} 行）`,
        "success",
      )
    } catch (err) {
      setLastExecutedSignature(null)
      const msg = err instanceof Error ? err.message : "查询执行失败"
      setFieldError(msg)
      onToast(msg, "error")
    } finally {
      setPreviewing(false)
    }
  }

  const toggleTableSelection = (tableName: string) => {
    const next = selectedTables.includes(tableName)
      ? selectedTables.filter((t) => t !== tableName)
      : [...selectedTables, tableName]
    updateConfig({ selectedTables: next })
  }

  const handleSelectAllTables = () => {
    const filteredNames = filteredTables.map((t) => t.name)
    if (filteredNames.length === 0) return
    const allSelected = filteredNames.every((name) => selectedTables.includes(name))
    if (allSelected) {
      updateConfig({
        selectedTables: selectedTables.filter((name) => !filteredNames.includes(name)),
      })
    } else {
      const merged = new Set([...selectedTables, ...filteredNames])
      updateConfig({ selectedTables: Array.from(merged) })
    }
  }

  const handleConfirm = async () => {
    if (isSqlite) {
      const hasSqlite = Boolean(
        sqliteFilename ||
          sqliteBytes ||
          cfg.sqliteBase64 ||
          cfg.filename ||
          cfg.cachedData !== undefined,
      )
      if (!hasSqlite) {
        onToast("请先选择文件", "error")
        return
      }
      const sqliteSqlText = String(cfg.sql ?? "").trim()
      if (sqliteSqlText) {
        const candidate = buildCandidateSource({ mode: "sql", sql: sqliteSqlText })
        const currentSig = buildDbQueryConfigSignature(candidate)
        let sqlTables: DataTableDef[] = draft.tables ?? []
        let sqlCached = cfg.cachedData
        const needsExec =
          lastExecutedSignature === null ||
          currentSig !== lastExecutedSignature ||
          previewTables.length === 0
        if (needsExec) {
          try {
            setConnecting(true)
            const res = await executeDataSource(candidate, { projectParams })
            if (res.error) {
              setLastExecutedSignature(null)
              setFieldError(res.error)
              onToast(res.error, "error")
              return
            }
            setPreviewTables(res.tables)
            setLastExecutedSignature(currentSig)
            sqlCached = res.rawPayload
            sqlTables = res.tables.map((t) => ({
              id: t.id || generateId("tbl"),
              name: t.name || "sql_result",
              columns: t.columns,
              columnTypes: t.columnTypes,
              columnSchemas: t.columnSchemas,
              rows: t.rows,
            }))
          } catch (err) {
            setLastExecutedSignature(null)
            const msg = err instanceof Error ? err.message : "SQLite SQL 执行失败"
            setFieldError(msg)
            onToast(msg, "error")
            return
          } finally {
            setConnecting(false)
          }
        } else {
          sqlTables = previewTables.map((t) => ({
            id: t.id || generateId("tbl"),
            name: t.name || "sql_result",
            columns: t.columns,
            columnTypes: t.columnTypes,
            columnSchemas: t.columnSchemas,
            rows: t.rows,
          }))
        }
        onConfirm(
          normalizeDataSourceForCommit({
            ...draft,
            tables: sqlTables.length > 0 ? sqlTables : draft.tables,
            config: {
              ...draft.config,
              mode: "sql",
              sql: sqliteSqlText,
              cachedData: sqlCached,
            },
            lastImportedAt: draft.lastImportedAt ?? new Date().toISOString(),
          }),
        )
        return
      }
      onConfirm(
        normalizeDataSourceForCommit({
          ...draft,
          lastImportedAt: draft.lastImportedAt ?? new Date().toISOString(),
        }),
      )
      return
    }

    setFieldError("")
    const portNum = validatePortInput()
    if (!isInflux && portNum === null) {
      const msg = "端口号必须在 1 到 65535 之间"
      setFieldError(msg)
      onToast(msg, "error")
      return
    }
    const mode = isMongo ? "tables" : cfg.mode === "sql" ? "sql" : "tables"
    const sqlText = String(cfg.sql ?? "")

    if (isProprietaryDb && !String(cfg.bridgeUrl ?? "").trim() && (mode === "sql" || selectedTables.length > 0)) {
      const msg = `${meta.label} 需要配置 HTTP SQL 代理网关地址 (bridgeUrl)`
      setFieldError(msg)
      onToast(msg, "error")
      return
    }
    const confirmBridgeErr = validateBridgeUrlFormat(cfg.bridgeUrl)
    if (confirmBridgeErr) {
      setFieldError(confirmBridgeErr)
      onToast(confirmBridgeErr, "error")
      return
    }
    if (isHttpSql) {
      const confirmEndpointErr = validateBridgeUrlFormat(
        cfg.endpoint ?? draft.endpoint,
        "HTTP 接口地址",
      )
      if (confirmEndpointErr) {
        setFieldError(confirmEndpointErr)
        onToast(confirmEndpointErr, "error")
        return
      }
    }

    if (mode === "sql") {
      if (isInflux && cfg.influxVersion === "InfluxDB 2") {
        const fluxCheck = validateInfluxFluxQuery(sqlText)
        if (!fluxCheck.ok) {
          setFieldError(fluxCheck.error)
          onToast(fluxCheck.error, "error")
          return
        }
      }
      if (!sqlText.trim()) {
        setFieldError("请输入 SQL 语句")
        onToast("请输入 SQL 语句", "error")
        return
      }
    }

    if (mode === "tables" && selectedTables.length === 0 && (connected || availableTables.length > 0)) {
      const msg = isMongo ? "请至少选择一个集合" : "请至少选择一张数据表"
      setFieldError(msg)
      onToast(msg, "error")
      return
    }

    let finalTables: DataTableDef[] = draft.tables ?? []
    let finalCachedData = cfg.cachedData

    if (mode === "tables" && selectedTables.length > 0) {
      const candidate = buildCandidateSource({ mode: "tables" })
      const currentSig = buildDbQueryConfigSignature(candidate)
      if (
        connected ||
        previewTables.length === 0 ||
        lastExecutedSignature === null ||
        currentSig !== lastExecutedSignature
      ) {
        try {
          setConnecting(true)
          const res = await executeDataSource(candidate, {
            projectParams,
          })
          if (res.error) {
            setLastExecutedSignature(null)
            setFieldError(res.error)
            onToast(res.error, "error")
            return
          }
          if (res.tables.length > 0) {
            finalTables = buildCommittedDbTables(
              draft.tables,
              res.tables,
              selectedTables,
              previewTables,
              true,
            )
            finalCachedData = res.rawPayload
            setLastExecutedSignature(currentSig)
          } else {
            finalTables = buildCommittedDbTables(
              draft.tables,
              [],
              selectedTables,
              previewTables,
              true,
            )
            finalCachedData = res.rawPayload
            setLastExecutedSignature(currentSig)
          }
        } catch (err) {
          setLastExecutedSignature(null)
          const msg = err instanceof Error ? err.message : "查询执行失败"
          setFieldError(msg)
          onToast(msg, "error")
          return
        } finally {
          setConnecting(false)
        }
      } else {
        finalTables = buildCommittedDbTables(
          draft.tables,
          [],
          selectedTables,
          previewTables,
          false,
        )
      }
    } else if (mode === "sql") {
      const candidate = buildCandidateSource({ mode: "sql" })
      const currentSig = buildDbQueryConfigSignature(candidate)
      const needsQueryExecution =
        lastExecutedSignature === null ||
        currentSig !== lastExecutedSignature ||
        previewTables.length === 0
      let effectivePreviewTables = previewTables
      if (needsQueryExecution) {
        try {
          setConnecting(true)
          const res = await executeDataSource(candidate, { projectParams })
          if (res.error) {
            setLastExecutedSignature(null)
            setFieldError(res.error)
            onToast(res.error, "error")
            return
          }
          effectivePreviewTables = res.tables
          setPreviewTables(res.tables)
          setActivePreviewIdx(0)
          setLastExecutedSignature(currentSig)
          finalCachedData = res.rawPayload
        } catch (err) {
          setLastExecutedSignature(null)
          const msg = err instanceof Error ? err.message : "查询执行失败"
          setFieldError(msg)
          onToast(msg, "error")
          return
        } finally {
          setConnecting(false)
        }
      }
      finalTables = buildCommittedSqlTables(draft.tables, effectivePreviewTables, sqlText)
    }

    onConfirm(
      normalizeDataSourceForCommit({
        ...draft,
        tables: finalTables,
        lastImportedAt: new Date().toISOString(),
        config: {
          ...draft.config,
          mode,
          ...(finalCachedData !== undefined ? { cachedData: finalCachedData } : {}),
        },
      }),
    )
  }

  const activePreviewTable = previewTables[activePreviewIdx] ?? previewTables[0]
  const previewRows = extractTablePreviewRows(activePreviewTable, 30)

  if (isSqlite) {
    return (
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void handleConfirm()
        }}
        className="flex flex-col gap-3"
        data-testid="db-connector-form-sqlite"
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="sqlite-conn-name" className="text-xs">
            连接名称
          </Label>
          <Input
            id="sqlite-conn-name"
            value={draft.name}
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
            className="h-8 rounded-[2px] text-xs"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <input
            ref={fileInputRef}
            id="sqlite-upload-input"
            type="file"
            accept=".db"
            aria-label="点击 或拖拽添加db文件"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handleSqliteFile(file)
              e.target.value = ""
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleSqliteDrop}
            disabled={connecting}
            className={cn(
              "flex min-h-28 flex-col items-center justify-center gap-2 rounded-[2px] border border-dashed px-4 py-5 text-center transition-colors",
              dragging
                ? "border-primary bg-primary/10"
                : "border-input bg-muted/15 hover:border-primary/70 hover:bg-muted/30",
            )}
          >
            {connecting ? (
              <Loader2 className="size-6 animate-spin text-primary" />
            ) : sqliteFilename ? (
              <Database className="size-6 text-primary" />
            ) : (
              <Upload className="size-6 text-muted-foreground" />
            )}
            <div className="text-xs font-medium text-foreground">
              {sqliteFilename ? `已选择：${sqliteFilename}` : "点击 或拖拽添加db文件"}
            </div>
            <div className="text-[11px] text-muted-foreground">
              上传 .db 文件后将自动解析库内全部数据表（单文件上限 10MB）
            </div>
          </button>
          {fieldError ? (
            <p role="alert" className="text-xs text-destructive">
              {fieldError}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5 rounded-[2px] border border-border bg-muted/10 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="sqlite-sql-input" className="text-xs">
              自定义 SQL 查询（可选，留空读取全部数据表）
            </Label>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={previewing || !String(cfg.sql ?? "").trim()}
              onClick={() => {
                updateConfig({ mode: "sql" })
                void handlePreviewSql()
              }}
              className="h-6 rounded-[2px] text-[11px]"
            >
              预览 SQL
            </Button>
          </div>
          <Textarea
            id="sqlite-sql-input"
            aria-label="SQLite 自定义 SQL"
            value={String(cfg.sql ?? "")}
            onChange={(e) => {
              setFieldError("")
              const nextSql = e.target.value
              updateConfig({ sql: nextSql, mode: nextSql.trim() ? "sql" : "tables" })
            }}
            placeholder="例如：SELECT * FROM sales WHERE region = '{:region}' LIMIT 100"
            className="min-h-16 rounded-[2px] font-mono text-xs"
          />
        </div>

        {previewing ? (
          <DataTableSkeleton label="正在解析数据库表…" />
        ) : previewTables.length > 0 && activePreviewTable ? (
          <div className="flex flex-col gap-1.5 rounded-[2px] border border-border p-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-[11px] font-medium">
                已识别数据表 ({previewTables.length})
              </span>
              <div className="flex flex-wrap gap-1">
                {previewTables.map((tbl, idx) => (
                  <Button
                    key={tbl.id}
                    type="button"
                    size="xs"
                    variant={activePreviewIdx === idx ? "default" : "outline"}
                    onClick={() => setActivePreviewIdx(idx)}
                  >
                    {tbl.name} ({tbl.rows.length})
                  </Button>
                ))}
              </div>
            </div>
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
                    <tr key={`sqlite_prev_${idx}`} className="border-b border-border/50">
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
          </div>
        ) : null}

        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            取消
          </Button>
          <Button type="submit" size="sm" disabled={connecting}>
            确定
          </Button>
        </div>
      </form>
    )
  }

  const currentMode = isMongo ? "tables" : cfg.mode === "sql" ? "sql" : "tables"

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        void handleConfirm()
      }}
      className="flex flex-col gap-3"
      data-testid={`db-connector-form-${normalizedType}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-border bg-muted/20 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <Database className="size-3.5 text-primary" aria-hidden="true" />
          <span className="text-xs font-semibold text-foreground">{meta.label}</span>
          <span
            data-testid="connector-protocol-badge"
            className="rounded-[2px] border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary"
          >
            {protocolBadge.badge}
          </span>
        </div>
        <span className="font-mono text-[10px] text-muted-foreground">
          {normalizedType}
          {meta.defaultPort ? ` :${meta.defaultPort}` : ""}
        </span>
      </div>

      {isProprietaryDb ? (
        <div
          role="note"
          data-testid="db-proprietary-boundary-note"
          className="flex items-start gap-2 rounded-[2px] border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-foreground"
        >
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
          <div className="leading-relaxed">
            <span className="font-semibold text-amber-300">BOUNDARY_LOCAL_EQUIV：</span>
            {meta.label} 依赖专有商业原生驱动（ODBC/OCI/JDBC），本地精简后端不内嵌专有驱动。请配置 HTTP SQL 代理网关地址（
            <code className="font-mono text-[10px]">bridgeUrl</code>
            ），连接测试与查询将通过{" "}
            <code className="font-mono text-[10px]">/api/data-proxy</code> 安全转发执行。
          </div>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="db-conn-name" className="text-xs">
            连接名称
          </Label>
          <Input
            id="db-conn-name"
            value={draft.name}
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
            className="h-8 rounded-[2px] text-xs"
          />
        </div>

        <div className="relative flex flex-col gap-1">
          <Label htmlFor="db-history-trigger" className="text-xs">
            连接历史
          </Label>
          <button
            ref={historyTriggerRef}
            id="db-history-trigger"
            type="button"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom combobox trigger opens a listbox with inline rename/delete actions
            role="combobox"
            aria-haspopup="listbox"
            aria-controls={historyListboxId}
            aria-label="连接历史"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((prev) => !prev)}
            onKeyDown={(e) => {
              handleConnectionHistoryEscape({
                key: e.key,
                historyOpen,
                isRenaming: renamingHistoryId !== null,
                preventDefault: () => e.preventDefault(),
                stopPropagation: () => e.stopPropagation(),
                closeHistory: () => setHistoryOpen(false),
                focusTrigger: () => historyTriggerRef.current?.focus(),
              })
            }}
            className="flex h-8 w-full items-center justify-between rounded-[2px] border border-input bg-background px-2.5 text-left text-xs hover:border-ring"
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <History className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">
                {selectedHistoryEntry
                  ? formatConnectionHistoryLabel(selectedHistoryEntry)
                  : filteredHistory.length === 0
                    ? "暂无连接历史"
                    : "选择历史连接..."}
              </span>
            </span>
          </button>

          {historyOpen ? (
            <div
              id={historyListboxId}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- native <select>/<datalist> cannot host inline rename/delete buttons per option
              role="listbox"
              aria-label="连接历史列表"
              tabIndex={-1}
              onKeyDown={(e) => {
                handleConnectionHistoryEscape({
                  key: e.key,
                  historyOpen,
                  isRenaming: renamingHistoryId !== null,
                  preventDefault: () => e.preventDefault(),
                  stopPropagation: () => e.stopPropagation(),
                  closeHistory: () => setHistoryOpen(false),
                  focusTrigger: () => historyTriggerRef.current?.focus(),
                })
              }}
              className="absolute top-full left-0 z-20 mt-1 max-h-48 w-full overflow-y-auto rounded-[2px] border border-border bg-popover p-1 shadow-md"
            >
              {filteredHistory.length === 0 ? (
                <div className="px-2 py-3 text-center text-xs text-muted-foreground">
                  暂无连接历史
                </div>
              ) : (
                filteredHistory.map((entry) => (
                  <div
                    key={entry.id}
                    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- native <option> cannot contain interactive rename/delete controls
                    role="option"
                    aria-selected={draft.connectionHistoryId === entry.id}
                    tabIndex={-1}
                    onClick={() => {
                      if (renamingHistoryId !== entry.id) {
                        handleSelectHistory(entry)
                      }
                    }}
                    onKeyDown={(e) => {
                      if (renamingHistoryId !== entry.id && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault()
                        handleSelectHistory(entry)
                      }
                    }}
                    className="flex items-center justify-between gap-1 rounded-[2px] px-1.5 py-1 text-xs hover:bg-muted/60"
                  >
                    {renamingHistoryId === entry.id ? (
                      <Input
                        ref={historyRenameInputRef}
                        value={historyAliasDraft}
                        aria-label="历史连接别名"
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setHistoryAliasDraft(e.target.value)}
                        onBlur={() => {
                          if (skipRenameBlurCommitRef.current) {
                            skipRenameBlurCommitRef.current = false
                            return
                          }
                          onUpdateConnectionHistory(
                            renameConnectionHistory(connectionHistory, entry.id, historyAliasDraft),
                          )
                          setRenamingHistoryId(null)
                        }}
                        onKeyDown={(e) => {
                          e.stopPropagation()
                          if (e.key === "Enter") {
                            skipRenameBlurCommitRef.current = true
                            onUpdateConnectionHistory(
                              renameConnectionHistory(
                                connectionHistory,
                                entry.id,
                                historyAliasDraft,
                              ),
                            )
                            setRenamingHistoryId(null)
                          }
                          if (e.key === "Escape") {
                            e.preventDefault()
                            skipRenameBlurCommitRef.current = true
                            setRenamingHistoryId(null)
                          }
                        }}
                        className="h-6 flex-1 rounded-[2px] text-xs"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleSelectHistory(entry)
                        }}
                        className={cn(
                          "min-w-0 flex-1 truncate text-left font-mono text-[11px]",
                          entry.id === draft.connectionHistoryId && "font-semibold text-primary",
                        )}
                      >
                        {formatConnectionHistoryLabel(entry)}
                      </button>
                    )}
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={`重命名历史 ${formatConnectionHistoryLabel(entry)}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setRenamingHistoryId(entry.id)
                          setHistoryAliasDraft(entry.alias ?? "")
                        }}
                        className="rounded p-1 text-muted-foreground hover:text-foreground"
                      >
                        <Pencil className="size-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`删除历史 ${formatConnectionHistoryLabel(entry)}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onUpdateConnectionHistory(
                            removeConnectionHistory(connectionHistory, entry.id),
                          )
                        }}
                        className="rounded p-1 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 rounded-[2px] border border-border bg-muted/10 p-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="db-host" className="text-xs">
            主机号
          </Label>
          <Input
            id="db-host"
            value={String(cfg.host ?? "localhost")}
            onChange={(e) => updateConfig({ host: e.target.value })}
            placeholder={isInflux ? "http://localhost:8086" : "localhost"}
            className="h-8 rounded-[2px] text-xs"
          />
        </div>

        {!isInflux ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="db-port" className="text-xs">
              端口号
            </Label>
            <Input
              id="db-port"
              type="number"
              step={1}
              min={1}
              max={65535}
              value={portDraft}
              onChange={(e) => {
                setFieldError("")
                setPortDraft(e.target.value)
                updateConfig({ port: e.target.value })
              }}
              placeholder={
                normalizedType === "sap-hana" || normalizedType === "hana"
                  ? "30015（租户库）/ 30013（系统库）"
                  : normalizedType === "gaussdb"
                    ? "8000 / 5432"
                    : normalizedType === "oceanbase"
                      ? "2881（直连）/ 2883（ODP）"
                      : String(meta.defaultPort ?? "")
              }
              className="h-8 rounded-[2px] text-xs"
            />
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <Label htmlFor="influx-deployment" className="text-xs">
              部署
            </Label>
            <select
              id="influx-deployment"
              aria-label="部署"
              value={String(cfg.deployment ?? "Cloud")}
              onChange={(e) => updateConfig({ deployment: e.target.value })}
              className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs"
            >
              <option value="Cloud">Cloud</option>
              <option value="OSS">OSS</option>
            </select>
          </div>
        )}

        {!isInflux ? (
          <>
            <div className="flex flex-col gap-1">
              <Label htmlFor="db-username" className="text-xs">
                用户名
              </Label>
              <Input
                id="db-username"
                value={String(cfg.username ?? "")}
                onChange={(e) => updateConfig({ username: e.target.value })}
                className="h-8 rounded-[2px] text-xs"
              />
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="db-password" className="text-xs">
                密码
              </Label>
              <Input
                id="db-password"
                type="password"
                value={String(cfg.password ?? "")}
                onChange={(e) => {
                  setFieldError("")
                  updateConfig({ password: e.target.value })
                }}
                placeholder="请输入密码"
                className="h-8 rounded-[2px] text-xs"
              />
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <Label htmlFor="influx-version" className="text-xs">
                版本
              </Label>
              <select
                id="influx-version"
                aria-label="版本"
                value={String(cfg.influxVersion ?? "InfluxDB 3")}
                onChange={(e) => updateConfig({ influxVersion: e.target.value })}
                className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs"
              >
                <option value="InfluxDB 3">InfluxDB 3</option>
                <option value="InfluxDB 2">InfluxDB 2</option>
                <option value="InfluxDB 1">InfluxDB 1 (InfluxQL)</option>
              </select>
            </div>

            {String(cfg.influxVersion ?? "InfluxDB 3") === "InfluxDB 1" ? (
              <>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="influx-v1-user" className="text-xs">
                    用户名（可选）
                  </Label>
                  <Input
                    id="influx-v1-user"
                    value={String(cfg.username ?? "")}
                    onChange={(e) => updateConfig({ username: e.target.value })}
                    placeholder="InfluxDB 1 用户名（无认证可留空）"
                    className="h-8 rounded-[2px] text-xs"
                  />
                </div>
                <div className="flex flex-col gap-1 sm:col-span-2">
                  <Label htmlFor="influx-v1-pass" className="text-xs">
                    密码（可选）
                  </Label>
                  <Input
                    id="influx-v1-pass"
                    type="password"
                    value={String(cfg.password ?? "")}
                    onChange={(e) => updateConfig({ password: e.target.value })}
                    placeholder="InfluxDB 1 密码"
                    className="h-8 rounded-[2px] text-xs"
                  />
                </div>
              </>
            ) : (
              <div className="flex flex-col gap-1">
                <Label htmlFor="influx-token" className="text-xs">
                  token
                </Label>
                <Input
                  id="influx-token"
                  type="password"
                  value={String(cfg.token ?? "")}
                  onChange={(e) => {
                    setFieldError("")
                    updateConfig({ token: e.target.value })
                  }}
                  placeholder="请输入 token"
                  className="h-8 rounded-[2px] text-xs"
                />
              </div>
            )}

            {String(cfg.influxVersion ?? "InfluxDB 3") === "InfluxDB 2" ? (
              <div className="flex flex-col gap-1">
                <Label htmlFor="influx-range-start" className="text-xs">
                  表模式默认时间窗 (rangeStart)
                </Label>
                <select
                  id="influx-range-start"
                  aria-label="默认时间窗"
                  value={String(cfg.rangeStart ?? "-30d")}
                  onChange={(e) => updateConfig({ rangeStart: e.target.value })}
                  className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs"
                >
                  <option value="-1h">最近 1 小时 (-1h)</option>
                  <option value="-24h">最近 24 小时 (-24h)</option>
                  <option value="-7d">最近 7 天 (-7d)</option>
                  <option value="-30d">最近 30 天 (-30d)</option>
                  <option value="-90d">最近 90 天 (-90d)</option>
                  <option value="-365d">最近 1 年 (-365d)</option>
                </select>
              </div>
            ) : null}

            {String(cfg.deployment ?? "Cloud") === "OSS" &&
            String(cfg.influxVersion ?? "InfluxDB 3") !== "InfluxDB 1" ? (
              <div className="flex flex-col gap-1 sm:col-span-2">
                <Label htmlFor="influx-org" className="text-xs">
                  组织名
                </Label>
                <Input
                  id="influx-org"
                  value={String(cfg.org ?? "")}
                  onChange={(e) => updateConfig({ org: e.target.value })}
                  placeholder="请输入组织名 (Org)"
                  className="h-8 rounded-[2px] text-xs"
                />
              </div>
            ) : null}
          </>
        )}

        {isMysql || isPostgres ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="db-charset" className="text-xs">
              字符集
            </Label>
            <select
              id="db-charset"
              aria-label="字符集"
              value={String(cfg.charset ?? "utf8")}
              onChange={(e) => updateConfig({ charset: e.target.value })}
              className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs"
            >
              {CHARSET_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {isMssql ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="mssql-version" className="text-xs">
              版本
            </Label>
            <select
              id="mssql-version"
              aria-label="版本"
              value={String(cfg.serverVersion ?? MSSQL_VERSIONS[0])}
              onChange={(e) => updateConfig({ serverVersion: e.target.value })}
              className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs"
            >
              {MSSQL_VERSIONS.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {isPostgres ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="pg-default-db" className="text-xs">
              默认数据库
            </Label>
            <Input
              id="pg-default-db"
              value={String(cfg.defaultDatabase ?? "")}
              onChange={(e) => updateConfig({ defaultDatabase: e.target.value })}
              placeholder="请输入默认数据库"
              className="h-8 rounded-[2px] text-xs"
            />
          </div>
        ) : null}

        {isMongo ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="mongo-auth-source" className="text-xs">
              认证库 (authSource)
            </Label>
            <Input
              id="mongo-auth-source"
              aria-label="MongoDB authSource"
              value={String(cfg.authSource ?? "admin")}
              onChange={(e) => updateConfig({ authSource: e.target.value })}
              placeholder="admin"
              className="h-8 rounded-[2px] text-xs"
            />
          </div>
        ) : null}

        {!isInflux ? (
          <div className="flex flex-wrap items-center gap-4 pt-1 sm:col-span-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-xs">
              <input
                id="db-ssl-checkbox"
                type="checkbox"
                checked={Boolean(cfg.ssl)}
                onChange={(e) => updateConfig({ ssl: e.target.checked })}
              />
              {isMssql ? "SSL/TLS" : isMongo ? "TLS / SSL" : "SSL"}
            </label>
            {isMssql || isMongo ? (
              <label className="flex cursor-pointer items-center gap-1.5 text-xs">
                <input
                  id="mssql-trust-cert"
                  type="checkbox"
                  checked={Boolean(cfg.trustServerCertificate)}
                  onChange={(e) => updateConfig({ trustServerCertificate: e.target.checked })}
                />
                信任服务器证书
              </label>
            ) : null}
          </div>
        ) : null}

        {isHttpSql ? (
          <>
            <div className="flex flex-col gap-1 sm:col-span-2">
              <Label htmlFor="db-endpoint" className="text-xs">
                HTTP 接口地址 (可选)
              </Label>
              <Input
                id="db-endpoint"
                value={String(cfg.endpoint ?? draft.endpoint ?? "")}
                onChange={(e) => {
                  setFieldError("")
                  const nextEp = e.target.value
                  setDraft((prev) => ({
                    ...prev,
                    endpoint: nextEp,
                    config: { ...prev.config, endpoint: nextEp },
                  }))
                }}
                placeholder={isTdengine ? "http://localhost:6041/rest/sql" : "http://localhost:8123/"}
                className="h-8 rounded-[2px] font-mono text-xs"
              />
            </div>
            {isTdengine ? (
              <div className="flex flex-col gap-1 sm:col-span-2">
                <Label htmlFor="db-token" className="text-xs">
                  Token (可选)
                </Label>
                <Input
                  id="db-token"
                  type="password"
                  value={String(cfg.token ?? "")}
                  onChange={(e) => updateConfig({ token: e.target.value })}
                  placeholder="Taosd Token（留空则使用用户名/密码 Basic 认证）"
                  className="h-8 rounded-[2px] text-xs"
                />
              </div>
            ) : null}
          </>
        ) : null}

        {isProprietaryDb || isHttpSql ? (
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Label htmlFor="db-bridge-url" className="text-xs">
              {isProprietaryDb ? "HTTP SQL 代理网关地址 (bridgeUrl)" : "代理网关地址 (可选)"}
            </Label>
            <Input
              id="db-bridge-url"
              value={String(cfg.bridgeUrl ?? "")}
              onChange={(e) => {
                setFieldError("")
                updateConfig({ bridgeUrl: e.target.value })
              }}
              placeholder="https://bridge.example.com/query"
              className="h-8 rounded-[2px] font-mono text-xs"
            />
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-2 pt-1 sm:col-span-2">
          <div className="min-h-4 flex-1">
            {fieldError ? (
              <p role="alert" className="text-xs text-destructive">
                {fieldError}
              </p>
            ) : connected ? (
              <p className="flex items-center gap-1 text-xs text-emerald-400">
                <Check className="size-3.5" />
                已连接（{databases.length} 个数据库，{availableTables.length} 张表）
              </p>
            ) : null}
          </div>
          <Button
            type="button"
            size="sm"
            disabled={connecting}
            onClick={() => void handleConnect()}
            className="h-8 rounded-[2px] px-4 text-xs"
          >
            {connecting ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : null}
            连接
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="db-database-select" className="text-xs">
              数据库
            </Label>
            <Input
              value={dbFilter}
              aria-label="筛选数据库"
              onChange={(e) => setDbFilter(e.target.value)}
              placeholder="筛选..."
              className="h-6 w-28 rounded-[2px] text-[11px]"
            />
          </div>
          <select
            id="db-database-select"
            aria-label="数据库"
            value={String(cfg.database ?? "")}
            onChange={(e) => {
              const nextDb = e.target.value
              updateConfig({ database: nextDb, selectedTables: [] })
              if (connected && nextDb) {
                void handleConnect({ database: nextDb })
              }
            }}
            className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs"
          >
            <option value="">请选择数据库</option>
            {filteredDatabases.map((db) => (
              <option key={db} value={db}>
                {db}
              </option>
            ))}
          </select>
        </div>

        {isPostgres ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="pg-schema-select" className="text-xs">
              数据库模式
            </Label>
            <select
              id="pg-schema-select"
              aria-label="数据库模式"
              value={String(cfg.schema ?? "public")}
              onChange={(e) => {
                const nextSchema = e.target.value
                updateConfig({ schema: nextSchema, selectedTables: [] })
                if (connected) {
                  void handleConnect({ schema: nextSchema })
                }
              }}
              className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs"
            >
              {(schemas.length > 0 ? schemas : ["public"]).map((sc) => (
                <option key={sc} value={sc}>
                  {sc}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      {!isMongo ? (
        <div className="flex items-center gap-4 text-xs">
          <span className="font-medium text-muted-foreground">模式：</span>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="radio"
              name="db-query-mode"
              checked={currentMode === "tables"}
              onChange={() => updateConfig({ mode: "tables" })}
            />
            表/视图
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="radio"
              name="db-query-mode"
              checked={currentMode === "sql"}
              onChange={() => {
                updateConfig({ mode: "sql" })
                setSqlEditorVisible(true)
              }}
            />
            SQL
          </label>
        </div>
      ) : null}

      {currentMode === "tables" ? (
        <div className="flex flex-col gap-2 rounded-[2px] border border-border p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={handleSelectAllTables}
              className="h-7 rounded-[2px] text-xs"
            >
              全选
            </Button>
            <div className="relative flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-2 left-2 size-3.5 text-muted-foreground" />
              <Input
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder={isMongo ? "搜索集合..." : "搜索表/视图..."}
                className="h-7 rounded-[2px] pl-7 text-xs"
              />
            </div>
          </div>

          <div className="max-h-40 overflow-y-auto rounded-[2px] border border-border bg-background p-1.5">
            {connecting && filteredTables.length === 0 ? (
              <DataTableListSkeleton />
            ) : filteredTables.length === 0 ? (
              <p className="py-5 text-center text-xs text-muted-foreground">
                {connected
                  ? "当前数据库下暂无匹配的表/视图"
                  : "请先点击「连接」获取数据库及表/视图列表"}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                {filteredTables.map((tbl) => (
                  <label
                    key={tbl.name}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-[2px] px-2 py-1 text-xs hover:bg-muted/50"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selectedTables.includes(tbl.name)}
                        onChange={() => toggleTableSelection(tbl.name)}
                      />
                      <span className="truncate">{tbl.name}</span>
                    </span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">{tbl.kind}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
          {isMongo ? (
            <div className="flex flex-col gap-1 border-t border-border pt-2">
              <Label htmlFor="mongo-filter-json" className="text-xs">
                JSON Filter 过滤条件（可选，支持 {`{:param}`} 参数插值；禁止 $where/$function）
              </Label>
              <Textarea
                id="mongo-filter-json"
                aria-label="MongoDB JSON Filter"
                value={String(cfg.sql ?? "")}
                onChange={(e) => {
                  setFieldError("")
                  updateConfig({ sql: e.target.value })
                }}
                placeholder='例如：{"status": "active", "region": "{:region}"}'
                className="min-h-16 rounded-[2px] font-mono text-xs"
              />
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-2 rounded-[2px] border border-border p-2.5">
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                setSqlEditorVisible(true)
                if (!String(cfg.sql ?? "").trim()) {
                  updateConfig({
                    sql:
                      isInflux && cfg.influxVersion === "InfluxDB 2"
                        ? 'from(bucket: "bucket")\n  |> range(start: -1h)'
                        : "SELECT * FROM table_name LIMIT 100",
                  })
                }
              }}
              className="h-7 rounded-[2px] text-xs"
            >
              + 添加SQL语句
            </Button>

            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={previewing}
              onClick={() => void handlePreviewSql()}
              className="h-7 rounded-[2px] px-3 text-xs"
            >
              {previewing ? (
                <Loader2 className="mr-1 size-3 animate-spin" />
              ) : (
                <Play className="mr-1 size-3" />
              )}
              预览
            </Button>
          </div>

          {sqlEditorVisible || String(cfg.sql ?? "").trim() ? (
            <Textarea
              aria-label="SQL 语句"
              value={String(cfg.sql ?? "")}
              onChange={(e) => {
                setFieldError("")
                updateConfig({ sql: e.target.value })
              }}
              placeholder={
                isInflux && cfg.influxVersion === "InfluxDB 2"
                  ? 'from(bucket: "two") |> range(start: -1h)'
                  : "SELECT * FROM metrics WHERE env = '{:env}' LIMIT 100"
              }
              className="min-h-24 rounded-[2px] font-mono text-xs"
            />
          ) : null}

          {isInflux && cfg.influxVersion === "InfluxDB 2" ? (
            <p className="text-[11px] text-muted-foreground">
              InfluxDB 2 使用 Flux 查询语法，必须包含 range() 时间范围函数。
            </p>
          ) : null}
        </div>
      )}

      {previewing ? (
        <DataTableSkeleton label="正在执行查询预览…" />
      ) : previewTables.length > 0 && activePreviewTable ? (
        <div className="flex flex-col gap-1.5 rounded-[2px] border border-border p-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="text-[11px] font-medium">查询预览</span>
            {previewTables.length > 1 ? (
              <div className="flex flex-wrap gap-1">
                {previewTables.map((tbl, idx) => (
                  <Button
                    key={tbl.id}
                    type="button"
                    size="xs"
                    variant={activePreviewIdx === idx ? "default" : "outline"}
                    onClick={() => setActivePreviewIdx(idx)}
                  >
                    {tbl.name}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
          <div className="max-h-36 overflow-auto rounded-[2px] border border-border">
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
                  <tr key={`db_prev_${idx}`} className="border-b border-border/50">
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
        </div>
      ) : null}

      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" size="sm" disabled={connecting}>
          确定
        </Button>
      </div>
    </form>
  )
}
