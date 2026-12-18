import { useMemo, useState } from "react"
import { Check, Globe, Loader2, Play, ShieldAlert } from "lucide-react"
import { DataTableSkeleton } from "@/components/EditorSkeletons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { DataSourceDef, DataTableDef } from "@/lib/api"
import { getConnectorMeta, getConnectorProtocolBadge } from "@/lib/data/connectors"
import { executeDataSource, type ResolvedTable } from "@/lib/dataEngine"
import {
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

type PlatformKind = "shanhaibi-manager" | "washi-iot" | "banban-lowcode"

function resolvePlatformKind(connectorType: string): PlatformKind {
  const bare = String(connectorType || "")
    .trim()
    .toLowerCase()
    .replace(/^connectors_/, "")
  if (bare === "washi-iot" || bare === "wakestone") return "washi-iot"
  if (bare === "banban-lowcode" || bare === "nocode-data") return "banban-lowcode"
  return "shanhaibi-manager"
}

const PLATFORM_DEFAULTS: Record<
  PlatformKind,
  {
    endpointPlaceholder: string
    defaultApiPath: string
    apiPathPresets: readonly { label: string; path: string }[]
    defaultAuthMethod: "bearer" | "apiKey" | "appKeyToken"
    defaultMethod: "GET" | "POST"
  }
> = {
  "shanhaibi-manager": {
    endpointPlaceholder: "http://127.0.0.1:8090",
    defaultApiPath: "/api/data",
    apiPathPresets: [
      { label: "数据查询 (/api/data)", path: "/api/data" },
      { label: "数据集明细 (/api/datasets/query)", path: "/api/datasets/query" },
      { label: "自定义路径", path: "" },
    ],
    defaultAuthMethod: "appKeyToken",
    defaultMethod: "POST",
  },
  "washi-iot": {
    endpointPlaceholder: "https://iot.example.com",
    defaultApiPath: "/api/points",
    apiPathPresets: [
      { label: "实时测点 (/api/points)", path: "/api/points" },
      { label: "设备状态 (/api/v1/devices/telemetry)", path: "/api/v1/devices/telemetry" },
      { label: "自定义路径", path: "" },
    ],
    defaultAuthMethod: "bearer",
    defaultMethod: "GET",
  },
  "banban-lowcode": {
    endpointPlaceholder: "https://lowcode.example.com",
    defaultApiPath: "/api/view",
    apiPathPresets: [
      { label: "视图数据 (/api/view)", path: "/api/view" },
      { label: "表单记录 (/api/v1/forms/records)", path: "/api/v1/forms/records" },
      { label: "自定义路径", path: "" },
    ],
    defaultAuthMethod: "bearer",
    defaultMethod: "POST",
  },
}

export function buildPlatformConfigSignature(source: DataSourceDef): string {
  const cfg = (source.config ?? {}) as Record<string, unknown>
  return JSON.stringify({
    connectorType: normalizeConnectorTypeAlias(source.connectorType ?? source.type),
    endpoint: String(source.endpoint ?? cfg.endpoint ?? "").trim(),
    method: String(cfg.method ?? source.method ?? "GET").toUpperCase(),
    apiPath: String(cfg.apiPath ?? "").trim(),
    authMethod: String(cfg.authMethod ?? "bearer"),
    authHeaderName: String(cfg.authHeaderName ?? "X-App-Key").trim(),
    appKey: String(cfg.appKey ?? "").trim(),
    token: String(cfg.token ?? ""),
    datasetId: String(cfg.datasetId ?? "").trim(),
    tenantId: String(cfg.tenantId ?? "").trim(),
    deviceIds: String(cfg.deviceIds ?? "").trim(),
    appId: String(cfg.appId ?? "").trim(),
    viewId: String(cfg.viewId ?? "").trim(),
    timeoutMs: String(cfg.timeoutMs ?? "15000").trim(),
  })
}

function buildCommittedPlatformTables(
  existingTables: readonly DataTableDef[] | undefined,
  previewTables: readonly ResolvedTable[],
): DataTableDef[] {
  if (previewTables.length === 0) {
    return existingTables && existingTables.length > 0
      ? [...existingTables]
      : [{ id: generateId("tbl"), name: "table" }]
  }
  return previewTables.map((t, idx) => {
    const existing =
      existingTables?.find((x) => x.id === t.id || x.name === t.name) ??
      (previewTables.length === 1 && existingTables?.length === 1 ? existingTables[0] : existingTables?.[idx])
    const reconciledSchemas = reconcileColumnSchemas(
      t.columns,
      t.columnTypes,
      existing?.columnSchemas,
      t.columnSchemas,
    )
    return {
      ...existing,
      id: existing?.id ?? t.id ?? generateId("tbl"),
      name: existing?.name || t.name || "table",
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

export function PlatformConnectorForm({
  connectorType,
  initialSource,
  projectId,
  projectParams,
  onConfirm,
  onCancel,
  onToast,
}: ConnectorFormProps) {
  const normalizedType = normalizeConnectorTypeAlias(connectorType)
  const meta = getConnectorMeta(normalizedType)
  const protocolBadge = getConnectorProtocolBadge(normalizedType)
  const platformKind = resolvePlatformKind(normalizedType)
  const defaults = PLATFORM_DEFAULTS[platformKind]

  const [draft, setDraft] = useState<DataSourceDef>(() => {
    if (initialSource) {
      return structuredClone(initialSource)
    }
    const base = createDefaultSourceForConnector(normalizedType, projectId)
    return {
      ...base,
      method: defaults.defaultMethod,
      config: {
        ...base.config,
        endpoint: "",
        apiPath: defaults.defaultApiPath,
        authMethod: defaults.defaultAuthMethod,
        authHeaderName: "X-App-Key",
        method: defaults.defaultMethod,
        timeoutMs: 15_000,
      },
    }
  })

  const cfg = (draft.config ?? {}) as Record<string, unknown>
  const [timeoutDraft, setTimeoutDraft] = useState<string>(() =>
    String(cfg.timeoutMs ?? "15000"),
  )
  const [customPathMode, setCustomPathMode] = useState<boolean>(false)
  const [testing, setTesting] = useState(false)
  const [connected, setConnected] = useState(false)
  const [fieldError, setFieldError] = useState("")
  const [previewTables, setPreviewTables] = useState<ResolvedTable[]>(() => {
    if (!initialSource) return []
    const resolved = resolveSourcePreviewTables(draft)
    return resolved.some((t) => t.rows.length > 0 || t.columns.length > 0) ? resolved : []
  })
  const [activePreviewIdx, setActivePreviewIdx] = useState(0)
  const [lastExecutedSignature, setLastExecutedSignature] = useState<string | null>(() => {
    if (!initialSource) return null
    const resolved = resolveSourcePreviewTables(draft)
    const hasExistingData = resolved.some((t) => t.rows.length > 0 || t.columns.length > 0)
    return hasExistingData ? buildPlatformConfigSignature(draft) : null
  })

  const currentEndpoint = String(draft.endpoint || cfg.endpoint || "")
  const currentApiPath = String(cfg.apiPath ?? "")
  const currentAuthMethod = String(cfg.authMethod ?? defaults.defaultAuthMethod)
  const currentMethod = String(cfg.method ?? draft.method ?? defaults.defaultMethod).toUpperCase()

  const matchedPreset = useMemo(() => {
    if (customPathMode) return ""
    return defaults.apiPathPresets.find((p) => p.path !== "" && p.path === currentApiPath)?.path ?? ""
  }, [customPathMode, defaults.apiPathPresets, currentApiPath])

  const updateConfig = (patch: Record<string, unknown>) => {
    setDraft((prev) => ({
      ...prev,
      config: {
        ...prev.config,
        ...patch,
      },
    }))
  }

  const parseTimeoutDraft = (): number | null => {
    const raw = timeoutDraft.trim()
    if (!raw) return 15_000
    const num = Number(raw)
    if (!Number.isInteger(num) || num < 500 || num > 30_000) {
      return null
    }
    return num
  }

  const buildCandidateSource = (): DataSourceDef => {
    const parsedTimeout = parseTimeoutDraft() ?? 15_000
    return {
      ...draft,
      endpoint: currentEndpoint.trim(),
      method: currentMethod,
      config: {
        ...draft.config,
        endpoint: currentEndpoint.trim(),
        method: currentMethod,
        timeoutMs: parsedTimeout,
      },
    }
  }

  const handleTestAndPreview = async () => {
    setFieldError("")
    if (!currentEndpoint.trim()) {
      const msg = "请输入平台接口地址"
      setFieldError(msg)
      onToast(msg, "error")
      return
    }
    const parsedTimeout = parseTimeoutDraft()
    if (parsedTimeout === null) {
      const msg = "超时时间必须在 500 到 30000 毫秒之间"
      setFieldError(msg)
      onToast(msg, "error")
      return
    }

    setTesting(true)
    try {
      const candidate = buildCandidateSource()
      const sig = buildPlatformConfigSignature(candidate)
      const res = await executeDataSource(candidate, { projectParams })
      if (res.error) {
        setLastExecutedSignature(null)
        setConnected(false)
        setFieldError(res.error)
        onToast(res.error, "error")
        return
      }
      setPreviewTables(res.tables)
      setActivePreviewIdx(0)
      setConnected(true)
      setLastExecutedSignature(sig)
      setDraft((prev) => ({
        ...prev,
        endpoint: candidate.endpoint,
        method: candidate.method,
        config: {
          ...prev.config,
          ...candidate.config,
          cachedData: res.rawPayload,
          lastFetchedAt: res.updatedAt,
        },
      }))
      const totalRows = res.tables.reduce((sum, tbl) => sum + tbl.rows.length, 0)
      onToast(`${meta.label} 连接预览成功（${totalRows} 行）`, "success")
    } catch (err) {
      setConnected(false)
      setLastExecutedSignature(null)
      const msg = err instanceof Error ? err.message : "平台请求失败"
      setFieldError(msg)
      onToast(msg, "error")
    } finally {
      setTesting(false)
    }
  }

  const handleConfirm = async () => {
    setFieldError("")
    if (!currentEndpoint.trim()) {
      const msg = "请输入平台接口地址"
      setFieldError(msg)
      onToast(msg, "error")
      return
    }
    const parsedTimeout = parseTimeoutDraft()
    if (parsedTimeout === null) {
      const msg = "超时时间必须在 500 到 30000 毫秒之间"
      setFieldError(msg)
      onToast(msg, "error")
      return
    }

    const candidate = buildCandidateSource()
    const currentSig = buildPlatformConfigSignature(candidate)
    let effectiveTables = previewTables
    let finalCachedData = cfg.cachedData

    if (
      lastExecutedSignature === null ||
      currentSig !== lastExecutedSignature ||
      previewTables.length === 0
    ) {
      setTesting(true)
      try {
        const res = await executeDataSource(candidate, { projectParams })
        if (res.error) {
          setLastExecutedSignature(null)
          setFieldError(res.error)
          onToast(res.error, "error")
          return
        }
        effectiveTables = res.tables
        finalCachedData = res.rawPayload
        setPreviewTables(res.tables)
        setActivePreviewIdx(0)
        setConnected(true)
        setLastExecutedSignature(currentSig)
      } catch (err) {
        setLastExecutedSignature(null)
        const msg = err instanceof Error ? err.message : "平台数据拉取失败"
        setFieldError(msg)
        onToast(msg, "error")
        return
      } finally {
        setTesting(false)
      }
    }

    const committedTables = buildCommittedPlatformTables(draft.tables, effectiveTables)
    onConfirm(
      normalizeDataSourceForCommit({
        ...candidate,
        tables: committedTables,
        lastImportedAt: new Date().toISOString(),
        config: {
          ...candidate.config,
          ...(finalCachedData !== undefined ? { cachedData: finalCachedData } : {}),
        },
      }),
    )
  }

  const activePreviewTable = previewTables[activePreviewIdx] ?? previewTables[0]
  const previewRows = extractTablePreviewRows(activePreviewTable, 30)

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        void handleConfirm()
      }}
      className="flex flex-col gap-3"
      data-testid={`platform-connector-form-${normalizedType}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-border bg-muted/20 px-3 py-2">
        <div className="flex items-center gap-2">
          <Globe className="size-4 text-primary" aria-hidden="true" />
          <span className="text-xs font-semibold text-foreground">{meta.label}</span>
          <span
            data-testid="connector-protocol-badge"
            className="rounded-[2px] border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary"
          >
            {protocolBadge.badge}
          </span>
        </div>
        <span className="font-mono text-[10px] text-muted-foreground">{normalizedType}</span>
      </div>

      <div
        role="note"
        data-testid="platform-boundary-note"
        className="flex items-start gap-2 rounded-[2px] border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-foreground"
      >
        <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
        <div className="leading-relaxed">
          <span className="font-semibold text-amber-300">BOUNDARY_LOCAL_EQUIV：</span>
          云端 SaaS 平台单点登录与租户托管凭证与本地运行环境隔离。请配置私有化/开放平台网关地址（Endpoint URL）及 AppKey / Access Token，测试连接与数据拉取均通过本地{" "}
          <code className="font-mono text-[10px]">/api/data-proxy</code>（DTDF FlatBuffers）安全代理转发。
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="platform-conn-name" className="text-xs">
            连接名称
          </Label>
          <Input
            id="platform-conn-name"
            value={draft.name}
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
            className="h-8 rounded-[2px] text-xs"
          />
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="platform-method" className="text-xs">
            请求方式
          </Label>
          <select
            id="platform-method"
            aria-label="请求方式"
            value={currentMethod}
            onChange={(e) => {
              const nextMethod = e.target.value
              setDraft((prev) => ({
                ...prev,
                method: nextMethod,
                config: { ...prev.config, method: nextMethod },
              }))
            }}
            className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs"
          >
            <option value="GET">GET</option>
            <option value="POST">POST</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 rounded-[2px] border border-border bg-muted/10 p-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1 sm:col-span-2">
          <Label htmlFor="platform-endpoint" className="text-xs">
            平台接口地址 (Endpoint URL)
          </Label>
          <Input
            id="platform-endpoint"
            value={currentEndpoint}
            onChange={(e) => {
              setFieldError("")
              const nextUrl = e.target.value
              setDraft((prev) => ({
                ...prev,
                endpoint: nextUrl,
                config: { ...prev.config, endpoint: nextUrl },
              }))
            }}
            placeholder={defaults.endpointPlaceholder}
            className="h-8 rounded-[2px] text-xs"
          />
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="platform-api-preset" className="text-xs">
            API 路径预设
          </Label>
          <select
            id="platform-api-preset"
            aria-label="API 路径预设"
            value={matchedPreset}
            onChange={(e) => {
              const nextVal = e.target.value
              if (nextVal === "") {
                setCustomPathMode(true)
                if (defaults.apiPathPresets.some((p) => p.path !== "" && p.path === currentApiPath)) {
                  updateConfig({ apiPath: "" })
                }
              } else {
                setCustomPathMode(false)
                updateConfig({ apiPath: nextVal })
              }
            }}
            className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs"
          >
            {defaults.apiPathPresets.map((item) => (
              <option key={item.label} value={item.path}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="platform-api-path" className="text-xs">
            数据集 / API 路径
          </Label>
          <Input
            id="platform-api-path"
            value={currentApiPath}
            onChange={(e) => {
              setCustomPathMode(false)
              updateConfig({ apiPath: e.target.value })
            }}
            placeholder={defaults.defaultApiPath}
            className="h-8 rounded-[2px] font-mono text-xs"
          />
        </div>

        {platformKind === "shanhaibi-manager" ? (
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Label htmlFor="platform-dataset-id" className="text-xs">
              数据集 ID
            </Label>
            <Input
              id="platform-dataset-id"
              value={String(cfg.datasetId ?? "")}
              onChange={(e) => updateConfig({ datasetId: e.target.value })}
              placeholder="请输入数据集 ID（如 ds_sales_001）"
              className="h-8 rounded-[2px] text-xs"
            />
          </div>
        ) : null}

        {platformKind === "washi-iot" ? (
          <>
            <div className="flex flex-col gap-1">
              <Label htmlFor="platform-tenant-id" className="text-xs">
                租户 ID
              </Label>
              <Input
                id="platform-tenant-id"
                value={String(cfg.tenantId ?? "")}
                onChange={(e) => updateConfig({ tenantId: e.target.value })}
                placeholder="请输入租户 ID"
                className="h-8 rounded-[2px] text-xs"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="platform-device-ids" className="text-xs">
                设备 ID (逗号分隔)
              </Label>
              <Input
                id="platform-device-ids"
                value={String(cfg.deviceIds ?? "")}
                onChange={(e) => updateConfig({ deviceIds: e.target.value })}
                placeholder="dev-01,dev-02"
                className="h-8 rounded-[2px] text-xs"
              />
            </div>
          </>
        ) : null}

        {platformKind === "banban-lowcode" ? (
          <>
            <div className="flex flex-col gap-1">
              <Label htmlFor="platform-app-id" className="text-xs">
                应用 ID
              </Label>
              <Input
                id="platform-app-id"
                value={String(cfg.appId ?? "")}
                onChange={(e) => updateConfig({ appId: e.target.value })}
                placeholder="请输入应用 ID"
                className="h-8 rounded-[2px] text-xs"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="platform-view-id" className="text-xs">
                视图 ID
              </Label>
              <Input
                id="platform-view-id"
                value={String(cfg.viewId ?? "")}
                onChange={(e) => updateConfig({ viewId: e.target.value })}
                placeholder="请输入表单/流程视图 ID"
                className="h-8 rounded-[2px] text-xs"
              />
            </div>
          </>
        ) : null}

        <div className="flex flex-col gap-1">
          <Label htmlFor="platform-auth-method" className="text-xs">
            认证方式
          </Label>
          <select
            id="platform-auth-method"
            aria-label="认证方式"
            value={currentAuthMethod}
            onChange={(e) => updateConfig({ authMethod: e.target.value })}
            className="h-8 rounded-[2px] border border-input bg-background px-2 text-xs"
          >
            <option value="bearer">Bearer Token</option>
            <option value="appKeyToken">AppKey + Token 双凭证</option>
            <option value="apiKey">自定义 Header Token</option>
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="platform-app-key" className="text-xs">
            AppKey (可选)
          </Label>
          <Input
            id="platform-app-key"
            value={String(cfg.appKey ?? "")}
            onChange={(e) => updateConfig({ appKey: e.target.value })}
            placeholder="请输入 AppKey"
            className="h-8 rounded-[2px] text-xs"
          />
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="platform-token" className="text-xs">
            访问令牌 (Token)
          </Label>
          <Input
            id="platform-token"
            type="password"
            value={String(cfg.token ?? "")}
            onChange={(e) => updateConfig({ token: e.target.value })}
            placeholder="请输入访问令牌"
            className="h-8 rounded-[2px] text-xs"
          />
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="platform-timeout-ms" className="text-xs">
            超时时间 (ms)
          </Label>
          <Input
            id="platform-timeout-ms"
            type="number"
            step={1}
            min={500}
            max={30000}
            value={timeoutDraft}
            onChange={(e) => {
              setFieldError("")
              setTimeoutDraft(e.target.value)
              updateConfig({ timeoutMs: e.target.value })
            }}
            className="h-8 rounded-[2px] text-xs"
          />
        </div>

        {currentAuthMethod === "apiKey" || currentAuthMethod === "appKeyToken" ? (
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Label htmlFor="platform-auth-header" className="text-xs">
              认证请求头名称
            </Label>
            <Input
              id="platform-auth-header"
              value={String(cfg.authHeaderName ?? "X-App-Key")}
              onChange={(e) => updateConfig({ authHeaderName: e.target.value })}
              placeholder="X-App-Key"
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
                已连接（{previewTables.length} 个数据表，
                {previewTables.reduce((sum, tbl) => sum + tbl.rows.length, 0)} 行）
              </p>
            ) : null}
          </div>
          <Button
            type="button"
            size="sm"
            disabled={testing}
            onClick={() => void handleTestAndPreview()}
            className="h-8 rounded-[2px] px-4 text-xs"
          >
            {testing ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" />
            ) : (
              <Play className="mr-1.5 size-3.5" />
            )}
            测试连接并预览
          </Button>
        </div>
      </div>

      {testing ? (
        <DataTableSkeleton label="正在请求平台数据…" />
      ) : previewTables.length > 0 && activePreviewTable ? (
        <div className="flex flex-col gap-1.5 rounded-[2px] border border-border p-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="text-[11px] font-medium">数据预览</span>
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
                  <tr key={`platform_prev_${idx}`} className="border-b border-border/50">
                    {activePreviewTable.columns.map((c) => (
                      <td
                        key={c}
                        className="max-w-[140px] truncate border-r border-border/50 px-2 py-1"
                      >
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
        <Button type="submit" size="sm" disabled={testing}>
          确定
        </Button>
      </div>
    </form>
  )
}
