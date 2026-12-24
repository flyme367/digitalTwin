import { useMemo, useState } from "react"
import { ChevronDown, ChevronRight, Loader2, Send, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { DataTableSkeleton, ResponsePreviewSkeleton } from "@/components/EditorSkeletons"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import type {
  DataJwtBearerAuth,
  DataOAuth1Auth,
  DataSourceAuth,
  DataSourceDef,
  DataTableDef,
} from "@/lib/api"
import { executeDataSource } from "@/lib/dataEngine"
import { cn } from "@/lib/utils"
import { ApiJsonPathEditor } from "./ApiJsonPathModal"
import {
  createDefaultSourceForConnector,
  ensureTrailingEmptyKeyValueRow,
  ensureTrailingEmptyVariableRow,
  extractRawPayload,
  extractTablePreviewRows,
  generateId,
  keyValueRowsToRecord,
  normalizeDataSourceForCommit,
  reconcileColumnSchemas,
  reconcileColumnTypes,
  recordToKeyValueRows,
  resolveSourcePreviewTables,
  variableRowsToRecords,
  variablesRecordToRows,
  type ConnectorFormProps,
  type KeyValueRow,
  type VariableRow,
} from "./types"

const API_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const

const JWT_ALGORITHMS = [
  "HS256",
  "HS384",
  "HS512",
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
] as const

const OAUTH1_SIGNATURE_METHODS = [
  "PLAINTEXT",
  "HMAC-SHA1",
  "HMAC-SHA256",
  "HMAC-SHA512",
  "RSA-SHA1",
  "RSA-SHA256",
  "RSA-SHA512",
] as const

const RAW_BODY_FORMATS = ["Text", "JSON", "HTML", "XML", "JavaScript"] as const

type ApiBodyMode = "none" | "form-data" | "x-www-form-urlencoded" | "raw"

function initialBodyRows(
  body: unknown,
  mode: ApiBodyMode,
): KeyValueRow[] {
  if ((mode === "form-data" || mode === "x-www-form-urlencoded") && Array.isArray(body)) {
    const rows: KeyValueRow[] = body
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => ({
        key: String(item.key ?? ""),
        value: String(item.value ?? ""),
        description: String(item.description ?? ""),
      }))
    return ensureTrailingEmptyKeyValueRow(rows)
  }
  if (
    (mode === "form-data" || mode === "x-www-form-urlencoded") &&
    body &&
    typeof body === "object" &&
    !Array.isArray(body)
  ) {
    const rows = Object.entries(body as Record<string, unknown>).map(([k, v]) => ({
      key: k,
      value: String(v ?? ""),
      description: "",
    }))
    return ensureTrailingEmptyKeyValueRow(rows)
  }
  return [{ key: "", value: "", description: "" }]
}

function initialRawBodyText(body: unknown, mode: ApiBodyMode): string {
  if (mode !== "raw" && mode !== "none") return ""
  if (body === undefined || body === null) return ""
  if (typeof body === "string") return body
  if (typeof body === "object") {
    try {
      return JSON.stringify(body, null, 2)
    } catch {
      return ""
    }
  }
  return String(body)
}

function defaultJwtAuth(): DataJwtBearerAuth {
  return {
    type: "jwt",
    addTo: "header",
    algorithm: "HS256",
    secret: "",
    secretBase64Encoded: true,
    payloadJson: "{}",
    headerPrefix: "Bearer",
    queryParamName: "token",
    headersJson: "{}",
  }
}

function defaultOAuth1Auth(): DataOAuth1Auth {
  return {
    type: "oauth1",
    addTo: "header",
    signatureMethod: "PLAINTEXT",
    consumerKey: "",
    consumerSecret: "",
    accessToken: "",
    tokenSecret: "",
    version: "1.0",
  }
}

function extractInitialApiRawPayload(source?: DataSourceDef | null): unknown {
  if (!source) return null
  if (source.config?.cachedData !== undefined) return source.config.cachedData
  const trimmed = source.sampleJson?.trim() ?? ""
  if (
    (!trimmed || trimmed === "[]") &&
    source.tables?.some((t) => Array.isArray(t.rows) && t.rows.length > 0)
  ) {
    return undefined
  }
  return extractRawPayload(source)
}

function stableSignatureValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableSignatureValue)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    const rec = value as Record<string, unknown>
    for (const key of Object.keys(rec).sort()) {
      const v = stableSignatureValue(rec[key])
      if (v !== undefined) out[key] = v
    }
    return out
  }
  return value
}

export function buildApiRequestConfigSignature(
  source: Pick<
    DataSourceDef,
    | "method"
    | "endpoint"
    | "query"
    | "headers"
    | "variables"
    | "auth"
    | "bodyMode"
    | "rawBodyFormat"
    | "body"
    | "signingKey"
    | "preScript"
    | "postScript"
    | "config"
  >,
): string {
  return JSON.stringify(
    stableSignatureValue({
      method: String(source.method || "GET").toUpperCase(),
      endpoint: String(source.endpoint ?? "").trim(),
      query: source.query ?? {},
      headers: source.headers ?? {},
      variables: source.variables ?? {},
      auth: source.auth ?? { type: "none" },
      bodyMode: source.bodyMode ?? "none",
      rawBodyFormat: source.rawBodyFormat ?? "JSON",
      body: source.body ?? null,
      signingKey: String(source.signingKey ?? source.config?.signingKey ?? ""),
      preScript: String(source.preScript ?? ""),
      postScript: String(source.postScript ?? ""),
    }),
  )
}

export function stripApiJsonPathForAutoMode(
  source: DataSourceDef,
  rawPayload?: unknown,
): DataSourceDef {
  const nextConfig: Record<string, unknown> = { ...source.config }
  delete nextConfig.extraFields
  delete nextConfig.tableExtraFields

  const baseTable = source.tables?.[0]
  const strippedFirstTable: DataTableDef | undefined = baseTable
    ? (() => {
        const { jsonPath: _jp, ...rest } = baseTable
        return rest
      })()
    : undefined

  const { jsonPath: _rootJp, ...restSource } = source
  const cleanSource: DataSourceDef = {
    ...restSource,
    parseMode: "auto",
    tables: strippedFirstTable ? [strippedFirstTable] : undefined,
    config: nextConfig,
  }

  if (rawPayload === null || rawPayload === undefined) {
    return cleanSource
  }

  const autoTables = resolveSourcePreviewTables(cleanSource, rawPayload)
  if (autoTables.length === 0) {
    return cleanSource
  }

  return {
    ...cleanSource,
    tables: autoTables.map((rt, idx) => {
      const prevTbl =
        source.tables?.find((t) => t.id === rt.id || t.name === rt.name) ??
        (idx === 0 ? baseTable : undefined)
      const reconciledSchemas = reconcileColumnSchemas(
        rt.columns,
        rt.columnTypes,
        prevTbl?.columnSchemas,
        rt.columnSchemas,
      )
      const cleanPrevTbl = prevTbl
        ? (() => {
            const { jsonPath: _jp, ...rest } = prevTbl
            return rest
          })()
        : undefined
      return {
        ...cleanPrevTbl,
        id: prevTbl?.id ?? rt.id,
        name: prevTbl?.name ?? rt.name,
        columns: rt.columns,
        columnTypes: reconcileColumnTypes(
          rt.columns,
          rt.columnTypes,
          prevTbl?.columnTypes,
          reconciledSchemas,
        ),
        columnSchemas: reconciledSchemas,
        rows: rt.rows,
      }
    }),
  }
}

function buildApiCandidateFromParts(
  draft: DataSourceDef,
  parts: {
    queryRows: readonly KeyValueRow[]
    headerRows: readonly KeyValueRow[]
    variableRows: readonly VariableRow[]
    bodyMode: ApiBodyMode
    rawBodyFormat: "Text" | "JSON" | "HTML" | "XML" | "JavaScript"
    formDataRows: readonly KeyValueRow[]
    urlencodedRows: readonly KeyValueRow[]
    rawBodyText: string
    rawPayload: unknown
  },
): DataSourceDef {
  const queryRec = keyValueRowsToRecord(parts.queryRows)
  const headerRec = keyValueRowsToRecord(parts.headerRows)
  const varRec = variableRowsToRecords(parts.variableRows)

  let bodyValue: unknown = undefined
  if (parts.bodyMode === "form-data") {
    bodyValue = parts.formDataRows.filter((r) => r.key.trim() || r.value.trim())
  } else if (parts.bodyMode === "x-www-form-urlencoded") {
    bodyValue = parts.urlencodedRows.filter((r) => r.key.trim() || r.value.trim())
  } else if (parts.bodyMode === "raw") {
    if (parts.rawBodyFormat === "JSON" && parts.rawBodyText.trim()) {
      try {
        bodyValue = JSON.parse(parts.rawBodyText) as unknown
      } catch {
        bodyValue = parts.rawBodyText
      }
    } else {
      bodyValue = parts.rawBodyText
    }
  }

  const nextSampleJson =
    parts.rawPayload !== null && parts.rawPayload !== undefined
      ? (() => {
          try {
            return JSON.stringify(parts.rawPayload, null, 2)
          } catch {
            return draft.sampleJson
          }
        })()
      : draft.sampleJson

  const baseCandidate: DataSourceDef = {
    ...draft,
    query: queryRec.values,
    headers: headerRec.values,
    variables: varRec.variables,
    bodyMode: parts.bodyMode,
    rawBodyFormat: parts.rawBodyFormat,
    body: bodyValue,
    sampleJson: nextSampleJson,
    config: {
      ...draft.config,
      queryDescriptions: queryRec.descriptions,
      headerDescriptions: headerRec.descriptions,
      variableInitials: varRec.initialValues,
      ...(parts.rawPayload !== null && parts.rawPayload !== undefined
        ? { cachedData: parts.rawPayload }
        : {}),
    },
  }

  if (baseCandidate.parseMode !== "jsonPath") {
    return stripApiJsonPathForAutoMode(baseCandidate, parts.rawPayload)
  }

  return baseCandidate
}

export function ApiConnectorForm({
  connectorType,
  initialSource,
  projectId,
  projectParams,
  onConfirm,
  onCancel,
  onToast,
  initialRequestTab = "params",
}: ConnectorFormProps & { initialRequestTab?: string }) {
  const [draft, setDraft] = useState<DataSourceDef>(() =>
    initialSource ? structuredClone(initialSource) : createDefaultSourceForConnector(connectorType, projectId),
  )
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [activeRequestTab, setActiveRequestTab] = useState<string>(initialRequestTab)
  const [activeScriptTab, setActiveScriptTab] = useState<"pre" | "post">("pre")
  const [urlError, setUrlError] = useState("")
  const [sending, setSending] = useState(false)
  const [responseOpen, setResponseOpen] = useState(true)
  const [jwtAdvancedOpen, setJwtAdvancedOpen] = useState(false)
  const [oauthAdvancedOpen, setOauthAdvancedOpen] = useState(false)

  const [queryRows, setQueryRows] = useState<KeyValueRow[]>(() =>
    recordToKeyValueRows(
      draft.query,
      draft.config?.queryDescriptions as Record<string, string> | undefined,
    ),
  )
  const [headerRows, setHeaderRows] = useState<KeyValueRow[]>(() =>
    recordToKeyValueRows(
      draft.headers,
      draft.config?.headerDescriptions as Record<string, string> | undefined,
    ),
  )
  const [variableRows, setVariableRows] = useState<VariableRow[]>(() =>
    variablesRecordToRows(
      draft.variables,
      draft.config?.variableInitials as Record<string, string> | undefined,
    ),
  )
  const initialMode: ApiBodyMode = draft.bodyMode ?? "none"
  const [bodyMode, setBodyMode] = useState<ApiBodyMode>(initialMode)
  const [rawBodyFormat, setRawBodyFormat] = useState<
    "Text" | "JSON" | "HTML" | "XML" | "JavaScript"
  >(draft.rawBodyFormat ?? "JSON")
  const [formDataRows, setFormDataRows] = useState<KeyValueRow[]>(() =>
    initialBodyRows(draft.body, initialMode === "form-data" ? "form-data" : "none"),
  )
  const [urlencodedRows, setUrlencodedRows] = useState<KeyValueRow[]>(() =>
    initialBodyRows(
      draft.body,
      initialMode === "x-www-form-urlencoded" ? "x-www-form-urlencoded" : "none",
    ),
  )
  const [rawBodyText, setRawBodyText] = useState<string>(() =>
    initialRawBodyText(draft.body, initialMode),
  )

  const [rawPayload, setRawPayload] = useState<unknown>(() => extractInitialApiRawPayload(initialSource))
  const [lastFetchedSignature, setLastFetchedSignature] = useState<string | null>(() => {
    const initial = extractInitialApiRawPayload(initialSource)
    if (initial === null || initial === undefined) return null
    const initialCandidate = buildApiCandidateFromParts(draft, {
      queryRows,
      headerRows,
      variableRows,
      bodyMode,
      rawBodyFormat,
      formDataRows,
      urlencodedRows,
      rawBodyText,
      rawPayload: initial,
    })
    return buildApiRequestConfigSignature(initialCandidate)
  })
  const [responseText, setResponseText] = useState<string>(() => {
    const initial = extractInitialApiRawPayload(initialSource)
    if (initial === null || initial === undefined) return ""
    try {
      return JSON.stringify(initial, null, 2)
    } catch {
      return String(initial)
    }
  })
  const [responseMeta, setResponseMeta] = useState<{
    status?: number
    elapsedMs?: number
    error?: string
  }>({})
  const [activePreviewTableIdx, setActivePreviewTableIdx] = useState(0)

  const buildCandidateSource = (): DataSourceDef =>
    buildApiCandidateFromParts(draft, {
      queryRows,
      headerRows,
      variableRows,
      bodyMode,
      rawBodyFormat,
      formDataRows,
      urlencodedRows,
      rawBodyText,
      rawPayload,
    })

  const candidateForParsing = useMemo(
    () => buildCandidateSource(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft, queryRows, headerRows, variableRows, bodyMode, rawBodyFormat, formDataRows, urlencodedRows, rawBodyText, rawPayload],
  )

  const previewTables = useMemo(
    () => resolveSourcePreviewTables(candidateForParsing, rawPayload),
    [candidateForParsing, rawPayload],
  )

  const activePreviewTable = previewTables[activePreviewTableIdx] ?? previewTables[0]
  const activePreviewRows = extractTablePreviewRows(activePreviewTable, 100)

  const handleSendRequest = async (): Promise<boolean> => {
    const trimmedUrl = draft.endpoint.trim()
    if (!trimmedUrl) {
      setUrlError("请输入API地址")
      onToast("请输入API地址", "error")
      return false
    }
    setUrlError("")
    setSending(true)
    setResponseOpen(true)
    try {
      const candidate = buildCandidateSource()
      const requestSig = buildApiRequestConfigSignature(candidate)
      const res = await executeDataSource(candidate, { projectParams })
      if (res.error) {
        setRawPayload(null)
        setLastFetchedSignature(null)
        setResponseMeta({
          status: res.status,
          elapsedMs: res.elapsedMs,
          error: res.error,
        })
        const trimmedRaw = typeof res.rawText === "string" ? res.rawText.trim() : ""
        let errorDisplay = trimmedRaw || res.error
        if (trimmedRaw) {
          try {
            errorDisplay = JSON.stringify(JSON.parse(trimmedRaw), null, 2)
          } catch {
            errorDisplay = trimmedRaw
          }
        }
        setResponseText(errorDisplay)
        onToast(res.error, "error")
        return false
      }
      setRawPayload(res.rawPayload)
      setLastFetchedSignature(requestSig)
      let pretty = res.rawText
      if (res.rawPayload !== null && res.rawPayload !== undefined) {
        try {
          pretty = JSON.stringify(res.rawPayload, null, 2)
        } catch {
          pretty = res.rawText
        }
      }
      setResponseText(pretty)
      setResponseMeta({
        status: res.status ?? 200,
        elapsedMs: res.elapsedMs,
      })
      setDraft((prev) => {
        const nextTables =
          prev.parseMode === "jsonPath" && prev.tables?.length
            ? prev.tables.map((tblDef, idx) => {
                const matched =
                  res.tables.find((r) => r.id === tblDef.id || r.name === tblDef.name) ??
                  res.tables[idx]
                if (!matched) return tblDef
                const reconciledSchemas = reconcileColumnSchemas(
                  matched.columns,
                  matched.columnTypes,
                  tblDef.columnSchemas,
                  matched.columnSchemas,
                )
                return {
                  ...tblDef,
                  columns: matched.columns,
                  columnTypes: reconcileColumnTypes(
                    matched.columns,
                    matched.columnTypes,
                    tblDef.columnTypes,
                    reconciledSchemas,
                  ),
                  columnSchemas: reconciledSchemas,
                  rows: matched.rows,
                }
              })
            : res.tables.length > 0
              ? res.tables.map((rt, idx) => {
                  const prevTbl =
                    prev.tables?.find((t) => t.id === rt.id || t.name === rt.name) ??
                    (prev.tables?.length === 1 && res.tables.length === 1
                      ? prev.tables[0]
                      : prev.tables?.[idx])
                  const reconciledSchemas = reconcileColumnSchemas(
                    rt.columns,
                    rt.columnTypes,
                    prevTbl?.columnSchemas,
                    rt.columnSchemas,
                  )
                  const cleanPrevTbl =
                    prevTbl && prev.parseMode !== "jsonPath"
                      ? (() => {
                          const { jsonPath: _jp, ...rest } = prevTbl
                          return rest
                        })()
                      : prevTbl
                  return {
                    ...cleanPrevTbl,
                    id: prevTbl?.id ?? rt.id,
                    name: prevTbl?.name ?? rt.name,
                    ...(prev.parseMode === "jsonPath" && (rt.jsonPath ?? prevTbl?.jsonPath)
                      ? { jsonPath: rt.jsonPath ?? prevTbl?.jsonPath }
                      : {}),
                    columns: rt.columns,
                    columnTypes: reconcileColumnTypes(
                      rt.columns,
                      rt.columnTypes,
                      prevTbl?.columnTypes,
                      reconciledSchemas,
                    ),
                    columnSchemas: reconciledSchemas,
                    rows: rt.rows,
                  }
                })
              : prev.tables
        return {
          ...prev,
          sampleJson: pretty || prev.sampleJson,
          tables: nextTables,
          config: {
            ...prev.config,
            cachedData: res.rawPayload,
            lastFetchedAt: res.updatedAt,
            lastError: null,
          },
        }
      })
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : "请求发送失败"
      setRawPayload(null)
      setLastFetchedSignature(null)
      setResponseMeta({ error: message })
      setResponseText(message)
      onToast(message, "error")
      return false
    } finally {
      setSending(false)
    }
  }

  const ensureFreshFetchIfNeeded = async (): Promise<boolean> => {
    if (!draft.endpoint.trim()) {
      setUrlError("请输入API地址")
      onToast("请输入API地址", "error")
      return false
    }
    setUrlError("")
    const currentSignature = buildApiRequestConfigSignature(buildCandidateSource())
    const configChanged =
      lastFetchedSignature === null || currentSignature !== lastFetchedSignature
    if (rawPayload === null || rawPayload === undefined || configChanged) {
      if (configChanged) {
        setRawPayload(null)
        setResponseText("")
        setResponseMeta({})
        setLastFetchedSignature(null)
      }
      const ok = await handleSendRequest()
      if (!ok) return false
    }
    return true
  }

  const handleStep1Next = async () => {
    const ok = await ensureFreshFetchIfNeeded()
    if (!ok) return
    setStep(2)
  }

  const handleConfirmFinal = () => {
    const finalCandidate = buildCandidateSource()
    const resolvedTables = resolveSourcePreviewTables(finalCandidate, rawPayload)
    const mergedTables =
      finalCandidate.parseMode === "jsonPath" && finalCandidate.tables?.length
        ? finalCandidate.tables.map((tblDef, idx) => {
            const matched = resolvedTables.find((r) => r.id === tblDef.id) ?? resolvedTables[idx]
            if (!matched) return tblDef
            const reconciledSchemas = reconcileColumnSchemas(
              matched.columns,
              matched.columnTypes,
              tblDef.columnSchemas,
              matched.columnSchemas,
            )
            return {
              ...tblDef,
              columns: matched.columns,
              columnTypes: reconcileColumnTypes(
                matched.columns,
                matched.columnTypes,
                tblDef.columnTypes,
                reconciledSchemas,
              ),
              columnSchemas: reconciledSchemas,
              rows: matched.rows,
            }
          })
        : resolvedTables.length > 0
          ? resolvedTables.map((rt, idx) => {
              const prevTbl =
                finalCandidate.tables?.find((t) => t.id === rt.id || t.name === rt.name) ??
                (finalCandidate.tables?.length === 1 && resolvedTables.length === 1
                  ? finalCandidate.tables[0]
                  : finalCandidate.tables?.[idx])
              const reconciledSchemas = reconcileColumnSchemas(
                rt.columns,
                rt.columnTypes,
                prevTbl?.columnSchemas,
                rt.columnSchemas,
              )
              const cleanPrevTbl =
                prevTbl && finalCandidate.parseMode !== "jsonPath"
                  ? (() => {
                      const { jsonPath: _jp, ...rest } = prevTbl
                      return rest
                    })()
                  : prevTbl
              return {
                ...cleanPrevTbl,
                id: prevTbl?.id ?? rt.id,
                name: prevTbl?.name ?? rt.name,
                ...(finalCandidate.parseMode === "jsonPath" && rt.jsonPath
                  ? { jsonPath: rt.jsonPath }
                  : {}),
                columns: rt.columns,
                columnTypes: reconcileColumnTypes(
                  rt.columns,
                  rt.columnTypes,
                  prevTbl?.columnTypes,
                  reconciledSchemas,
                ),
                columnSchemas: reconciledSchemas,
                rows: rt.rows,
              }
            })
          : finalCandidate.tables

    onConfirm(
      normalizeDataSourceForCommit({
        ...finalCandidate,
        tables: mergedTables,
        lastImportedAt: new Date().toISOString(),
      }),
    )
  }

  const authType = draft.auth?.type ?? "none"

  const renderFourColumnTable = (
    rows: KeyValueRow[],
    setRows: (next: KeyValueRow[]) => void,
    idPrefix: string,
  ) => (
    <div className="overflow-x-auto rounded-[2px] border border-border">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="bg-muted/50 text-[11px] text-muted-foreground">
          <tr>
            <th className="border-b border-border px-2 py-1.5 font-medium">Key</th>
            <th className="border-b border-border px-2 py-1.5 font-medium">Value</th>
            <th className="border-b border-border px-2 py-1.5 font-medium">Description</th>
            <th className="w-14 border-b border-border px-2 py-1.5 text-center font-medium">
              操作
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, idx) => (
            <tr key={`${idPrefix}_${idx}`} className="border-b border-border/50">
              <td className="px-1.5 py-1">
                <Input
                  value={row.key}
                  aria-label={`${idPrefix} Key ${idx + 1}`}
                  placeholder="请输入..."
                  onChange={(e) =>
                    setRows(
                      ensureTrailingEmptyKeyValueRow(
                        rows.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                      ),
                    )
                  }
                  className="h-7 rounded-[2px] text-xs"
                />
              </td>
              <td className="px-1.5 py-1">
                <Input
                  value={row.value}
                  aria-label={`${idPrefix} Value ${idx + 1}`}
                  placeholder="请输入..."
                  onChange={(e) =>
                    setRows(
                      ensureTrailingEmptyKeyValueRow(
                        rows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                      ),
                    )
                  }
                  className="h-7 rounded-[2px] text-xs"
                />
              </td>
              <td className="px-1.5 py-1">
                <Input
                  value={row.description}
                  aria-label={`${idPrefix} Description ${idx + 1}`}
                  placeholder="请输入..."
                  onChange={(e) =>
                    setRows(
                      ensureTrailingEmptyKeyValueRow(
                        rows.map((r, i) =>
                          i === idx ? { ...r, description: e.target.value } : r,
                        ),
                      ),
                    )
                  }
                  className="h-7 rounded-[2px] text-xs"
                />
              </td>
              <td className="px-1.5 py-1 text-center">
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`删除第 ${idx + 1} 行`}
                  disabled={rows.length <= 1}
                  onClick={() =>
                    setRows(
                      ensureTrailingEmptyKeyValueRow(rows.filter((_, i) => i !== idx)),
                    )
                  }
                >
                  <Trash2 className="size-3 text-muted-foreground hover:text-destructive" />
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  return (
    <div className="flex flex-col gap-3" data-testid="api-connector-form">
      <div className="grid grid-cols-3 gap-2 rounded-[2px] border border-border bg-muted/20 p-1">
        {[
          { id: 1 as const, label: "1 步骤一：发送请求" },
          { id: 2 as const, label: "2 步骤二：数据解析" },
          { id: 3 as const, label: "3 步骤三：数据预览" },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              if (item.id === 1) {
                setStep(1)
              } else if (item.id === 2) {
                void handleStep1Next()
              } else if (step === 1) {
                if (draft.endpoint.trim()) {
                  void ensureFreshFetchIfNeeded()
                  setStep(3)
                } else {
                  setUrlError("请输入API地址")
                  onToast("请输入API地址", "error")
                }
              } else if (draft.endpoint.trim()) {
                setStep(3)
              } else {
                setUrlError("请输入API地址")
                onToast("请输入API地址", "error")
              }
            }}
            className={cn(
              "rounded-[2px] px-2 py-1.5 text-center text-xs font-medium transition-colors",
              step === item.id
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {step === 1 ? (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="api-conn-name" className="text-xs">
                连接名称
              </Label>
              <Input
                id="api-conn-name"
                value={draft.name}
                onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                placeholder="apiv2"
                className="h-8 rounded-[2px] text-xs"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="api-signing-key" className="text-xs">
                签名密钥
              </Label>
              <Input
                id="api-signing-key"
                value={draft.signingKey ?? ""}
                onChange={(e) => setDraft((prev) => ({ ...prev, signingKey: e.target.value }))}
                placeholder="可选，自动追加 ts 与 sign=md5(ts+key)"
                className="h-8 rounded-[2px] font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <select
                id="api-method-select"
                aria-label="请求方式"
                value={draft.method ?? "GET"}
                onChange={(e) => setDraft((prev) => ({ ...prev, method: e.target.value }))}
                className="h-8 w-24 shrink-0 rounded-[2px] border border-input bg-background px-2 text-xs font-medium outline-none focus:border-ring"
              >
                {API_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
              <Input
                id="api-url-input"
                aria-label="API地址"
                value={draft.endpoint}
                onChange={(e) => {
                  setDraft((prev) => ({ ...prev, endpoint: e.target.value }))
                  if (urlError && e.target.value.trim()) setUrlError("")
                }}
                placeholder="https:// or http://"
                aria-invalid={Boolean(urlError)}
                className="h-8 flex-1 rounded-[2px] font-mono text-xs"
              />
              <Button
                type="button"
                size="sm"
                onClick={() => void handleSendRequest()}
                disabled={sending}
                className="h-8 shrink-0 rounded-[2px] px-4 text-xs"
              >
                {sending ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <Send className="mr-1.5 size-3.5" />
                )}
                发送
              </Button>
            </div>
            {urlError ? (
              <p role="alert" className="text-xs text-destructive">
                {urlError}
              </p>
            ) : null}
          </div>

          <Tabs value={activeRequestTab} onValueChange={setActiveRequestTab}>
            <TabsList className="w-full justify-start rounded-[2px]">
              <TabsTrigger value="params" className="text-xs">
                请求参数
              </TabsTrigger>
              <TabsTrigger value="auth" className="text-xs">
                认证
              </TabsTrigger>
              <TabsTrigger value="headers" className="text-xs">
                请求头
              </TabsTrigger>
              <TabsTrigger value="body" className="text-xs">
                请求体
              </TabsTrigger>
              <TabsTrigger value="scripts" className="text-xs">
                脚本
              </TabsTrigger>
              <TabsTrigger value="variables" className="text-xs">
                变量
              </TabsTrigger>
            </TabsList>

            <TabsContent value="params" className="pt-2">
              {renderFourColumnTable(queryRows, setQueryRows, "api-query")}
            </TabsContent>

            <TabsContent value="auth" className="flex flex-col gap-3 pt-2">
              <div className="flex items-center gap-3">
                <Label htmlFor="api-auth-type" className="w-24 shrink-0 text-xs">
                  认证类型
                </Label>
                <select
                  id="api-auth-type"
                  aria-label="认证"
                  value={authType}
                  onChange={(e) => {
                    const nextType = e.target.value
                    let nextAuth: DataSourceAuth = { type: "none" }
                    if (nextType === "basic") nextAuth = { type: "basic", username: "", password: "" }
                    else if (nextType === "bearer") nextAuth = { type: "bearer", token: "" }
                    else if (nextType === "apiKey") nextAuth = { type: "apiKey", header: "X-API-Key", value: "" }
                    else if (nextType === "jwt") nextAuth = defaultJwtAuth()
                    else if (nextType === "oauth1") nextAuth = defaultOAuth1Auth()
                    setDraft((prev) => ({ ...prev, auth: nextAuth }))
                  }}
                  className="h-8 w-56 rounded-[2px] border border-input bg-background px-2 text-xs outline-none focus:border-ring"
                >
                  <option value="none">No Auth</option>
                  <option value="basic">Basic Auth</option>
                  <option value="bearer">Bearer Token</option>
                  <option value="apiKey">API Key (自定义请求头)</option>
                  <option value="jwt">JWT Bearer</option>
                  <option value="oauth1">OAuth 1.0</option>
                </select>
              </div>

              {authType === "none" ? (
                <p className="rounded-[2px] border border-border bg-muted/20 p-3 text-xs text-muted-foreground">
                  当前请求不使用认证 (No Auth)
                </p>
              ) : null}

              {draft.auth?.type === "basic" ? (
                <div className="grid grid-cols-1 gap-2 rounded-[2px] border border-border p-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="api-basic-user" className="text-xs">
                      Username
                    </Label>
                    <Input
                      id="api-basic-user"
                      value={draft.auth.username}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          auth: {
                            type: "basic",
                            username: e.target.value,
                            password: prev.auth?.type === "basic" ? prev.auth.password : "",
                          },
                        }))
                      }
                      className="h-7 rounded-[2px] text-xs"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="api-basic-pass" className="text-xs">
                      Password
                    </Label>
                    <Input
                      id="api-basic-pass"
                      type="password"
                      value={draft.auth.password}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          auth: {
                            type: "basic",
                            username: prev.auth?.type === "basic" ? prev.auth.username : "",
                            password: e.target.value,
                          },
                        }))
                      }
                      className="h-7 rounded-[2px] text-xs"
                    />
                  </div>
                </div>
              ) : null}

              {draft.auth?.type === "bearer" ? (
                <div className="flex flex-col gap-1 rounded-[2px] border border-border p-3">
                  <Label htmlFor="api-bearer-token" className="text-xs">
                    Token
                  </Label>
                  <Input
                    id="api-bearer-token"
                    value={draft.auth.token}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        auth: { type: "bearer", token: e.target.value },
                      }))
                    }
                    placeholder="Bearer Token 或 {{token}}"
                    className="h-7 rounded-[2px] font-mono text-xs"
                  />
                </div>
              ) : null}

              {draft.auth?.type === "apiKey" ? (
                <div className="grid grid-cols-1 gap-2 rounded-[2px] border border-border p-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="api-key-header" className="text-xs">
                      Header Name
                    </Label>
                    <Input
                      id="api-key-header"
                      value={draft.auth.header}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          auth: {
                            type: "apiKey",
                            header: e.target.value,
                            value: prev.auth?.type === "apiKey" ? prev.auth.value : "",
                          },
                        }))
                      }
                      placeholder="X-API-Key"
                      className="h-7 rounded-[2px] font-mono text-xs"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="api-key-value" className="text-xs">
                      API Key Value
                    </Label>
                    <Input
                      id="api-key-value"
                      type="password"
                      value={draft.auth.value}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          auth: {
                            type: "apiKey",
                            header: prev.auth?.type === "apiKey" ? prev.auth.header : "X-API-Key",
                            value: e.target.value,
                          },
                        }))
                      }
                      placeholder="输入密钥或 {{apiKey}}"
                      className="h-7 rounded-[2px] font-mono text-xs"
                    />
                  </div>
                </div>
              ) : null}

              {draft.auth?.type === "jwt" ? (
                <div className="flex flex-col gap-2.5 rounded-[2px] border border-border p-3">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="api-jwt-addto" className="text-xs">
                        Add JWT token to
                      </Label>
                      <select
                        id="api-jwt-addto"
                        value={draft.auth.addTo ?? "header"}
                        onChange={(e) => {
                          const addTo = e.target.value === "query" ? "query" : "header"
                          setDraft((prev) =>
                            prev.auth?.type === "jwt"
                              ? { ...prev, auth: { ...prev.auth, addTo } }
                              : prev,
                          )
                        }}
                        className="h-7 rounded-[2px] border border-input bg-background px-2 text-xs"
                      >
                        <option value="header">Request Header</option>
                        <option value="query">Query Param</option>
                      </select>
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="api-jwt-alg" className="text-xs">
                        Algorithm
                      </Label>
                      <select
                        id="api-jwt-alg"
                        value={draft.auth.algorithm}
                        onChange={(e) => {
                          const algorithm = e.target.value as DataJwtBearerAuth["algorithm"]
                          setDraft((prev) =>
                            prev.auth?.type === "jwt"
                              ? { ...prev, auth: { ...prev.auth, algorithm } }
                              : prev,
                          )
                        }}
                        className="h-7 rounded-[2px] border border-input bg-background px-2 text-xs"
                      >
                        {JWT_ALGORITHMS.map((alg) => (
                          <option key={alg} value={alg}>
                            {alg}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <Label htmlFor="api-jwt-secret" className="text-xs">
                      Secret
                    </Label>
                    <Input
                      id="api-jwt-secret"
                      value={draft.auth.secret}
                      onChange={(e) =>
                        setDraft((prev) =>
                          prev.auth?.type === "jwt"
                            ? { ...prev, auth: { ...prev.auth, secret: e.target.value } }
                            : prev,
                        )
                      }
                      placeholder="HMAC Secret 或 PKCS8 PEM 私钥"
                      className="h-7 rounded-[2px] font-mono text-xs"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      id="api-jwt-base64"
                      type="checkbox"
                      checked={draft.auth.secretBase64Encoded !== false}
                      onChange={(e) =>
                        setDraft((prev) =>
                          prev.auth?.type === "jwt"
                            ? {
                                ...prev,
                                auth: { ...prev.auth, secretBase64Encoded: e.target.checked },
                              }
                            : prev,
                        )
                      }
                    />
                    <Label htmlFor="api-jwt-base64" className="text-xs">
                      Secret Base64 encoded
                    </Label>
                  </div>

                  <div className="flex flex-col gap-1">
                    <Label htmlFor="api-jwt-payload" className="text-xs">
                      Payload
                    </Label>
                    <Textarea
                      id="api-jwt-payload"
                      value={draft.auth.payloadJson ?? "{}"}
                      onChange={(e) =>
                        setDraft((prev) =>
                          prev.auth?.type === "jwt"
                            ? { ...prev, auth: { ...prev.auth, payloadJson: e.target.value } }
                            : prev,
                        )
                      }
                      className="min-h-16 rounded-[2px] font-mono text-xs"
                    />
                  </div>

                  <Collapsible open={jwtAdvancedOpen} onOpenChange={setJwtAdvancedOpen}>
                    <CollapsibleTrigger asChild>
                      <Button type="button" variant="ghost" size="xs" className="px-1 text-xs">
                        {jwtAdvancedOpen ? (
                          <ChevronDown className="mr-1 size-3.5" />
                        ) : (
                          <ChevronRight className="mr-1 size-3.5" />
                        )}
                        Advanced configuration
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-2">
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="api-jwt-prefix" className="text-xs">
                          Request Header Prefix
                        </Label>
                        <Input
                          id="api-jwt-prefix"
                          value={draft.auth.headerPrefix ?? "Bearer"}
                          onChange={(e) =>
                            setDraft((prev) =>
                              prev.auth?.type === "jwt"
                                ? { ...prev, auth: { ...prev.auth, headerPrefix: e.target.value } }
                                : prev,
                            )
                          }
                          className="h-7 rounded-[2px] text-xs"
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="api-jwt-qparam" className="text-xs">
                          Query Param Name
                        </Label>
                        <Input
                          id="api-jwt-qparam"
                          value={draft.auth.queryParamName ?? "token"}
                          onChange={(e) =>
                            setDraft((prev) =>
                              prev.auth?.type === "jwt"
                                ? {
                                    ...prev,
                                    auth: { ...prev.auth, queryParamName: e.target.value },
                                  }
                                : prev,
                            )
                          }
                          className="h-7 rounded-[2px] text-xs"
                        />
                      </div>
                      <div className="col-span-full flex flex-col gap-1">
                        <Label htmlFor="api-jwt-headers" className="text-xs">
                          JWT Headers (JSON)
                        </Label>
                        <Input
                          id="api-jwt-headers"
                          value={draft.auth.headersJson ?? "{}"}
                          onChange={(e) =>
                            setDraft((prev) =>
                              prev.auth?.type === "jwt"
                                ? { ...prev, auth: { ...prev.auth, headersJson: e.target.value } }
                                : prev,
                            )
                          }
                          className="h-7 rounded-[2px] font-mono text-xs"
                        />
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                </div>
              ) : null}

              {draft.auth?.type === "oauth1" ? (
                <div className="flex flex-col gap-2.5 rounded-[2px] border border-border p-3">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="api-oauth-addto" className="text-xs">
                        Add authoriaztion data to
                      </Label>
                      <select
                        id="api-oauth-addto"
                        value={draft.auth.addTo ?? "header"}
                        onChange={(e) => {
                          const addTo = e.target.value === "query_or_body" ? "query_or_body" : "header"
                          setDraft((prev) =>
                            prev.auth?.type === "oauth1"
                              ? { ...prev, auth: { ...prev.auth, addTo } }
                              : prev,
                          )
                        }}
                        className="h-7 rounded-[2px] border border-input bg-background px-2 text-xs"
                      >
                        <option value="header">Request Header</option>
                        <option value="query_or_body">Request Body/Request URL</option>
                      </select>
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="api-oauth-sig" className="text-xs">
                        Signature Method
                      </Label>
                      <select
                        id="api-oauth-sig"
                        value={draft.auth.signatureMethod}
                        onChange={(e) => {
                          const signatureMethod = e.target.value as DataOAuth1Auth["signatureMethod"]
                          setDraft((prev) =>
                            prev.auth?.type === "oauth1"
                              ? { ...prev, auth: { ...prev.auth, signatureMethod } }
                              : prev,
                          )
                        }}
                        className="h-7 rounded-[2px] border border-input bg-background px-2 text-xs"
                      >
                        {OAUTH1_SIGNATURE_METHODS.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="api-oauth-ck" className="text-xs">
                        Consumer Key
                      </Label>
                      <Input
                        id="api-oauth-ck"
                        value={draft.auth.consumerKey}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev.auth?.type === "oauth1"
                              ? { ...prev, auth: { ...prev.auth, consumerKey: e.target.value } }
                              : prev,
                          )
                        }
                        className="h-7 rounded-[2px] text-xs"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="api-oauth-cs" className="text-xs">
                        Consumer Secret
                      </Label>
                      <Input
                        id="api-oauth-cs"
                        value={draft.auth.consumerSecret}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev.auth?.type === "oauth1"
                              ? { ...prev, auth: { ...prev.auth, consumerSecret: e.target.value } }
                              : prev,
                          )
                        }
                        className="h-7 rounded-[2px] text-xs"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="api-oauth-at" className="text-xs">
                        Access Token
                      </Label>
                      <Input
                        id="api-oauth-at"
                        value={draft.auth.accessToken ?? ""}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev.auth?.type === "oauth1"
                              ? { ...prev, auth: { ...prev.auth, accessToken: e.target.value } }
                              : prev,
                          )
                        }
                        className="h-7 rounded-[2px] text-xs"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="api-oauth-ts" className="text-xs">
                        Token Secret
                      </Label>
                      <Input
                        id="api-oauth-ts"
                        value={draft.auth.tokenSecret ?? ""}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev.auth?.type === "oauth1"
                              ? { ...prev, auth: { ...prev.auth, tokenSecret: e.target.value } }
                              : prev,
                          )
                        }
                        className="h-7 rounded-[2px] text-xs"
                      />
                    </div>
                  </div>

                  <Collapsible open={oauthAdvancedOpen} onOpenChange={setOauthAdvancedOpen}>
                    <CollapsibleTrigger asChild>
                      <Button type="button" variant="ghost" size="xs" className="px-1 text-xs">
                        {oauthAdvancedOpen ? (
                          <ChevronDown className="mr-1 size-3.5" />
                        ) : (
                          <ChevronRight className="mr-1 size-3.5" />
                        )}
                        Advanced configuration
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-3">
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="api-oauth-realm" className="text-xs">
                          Realm
                        </Label>
                        <Input
                          id="api-oauth-realm"
                          value={draft.auth.realm ?? ""}
                          onChange={(e) =>
                            setDraft((prev) =>
                              prev.auth?.type === "oauth1"
                                ? { ...prev, auth: { ...prev.auth, realm: e.target.value } }
                                : prev,
                            )
                          }
                          className="h-7 rounded-[2px] text-xs"
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="api-oauth-nonce" className="text-xs">
                          Nonce
                        </Label>
                        <Input
                          id="api-oauth-nonce"
                          value={draft.auth.nonce ?? ""}
                          onChange={(e) =>
                            setDraft((prev) =>
                              prev.auth?.type === "oauth1"
                                ? { ...prev, auth: { ...prev.auth, nonce: e.target.value } }
                                : prev,
                            )
                          }
                          className="h-7 rounded-[2px] text-xs"
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="api-oauth-version" className="text-xs">
                          Version
                        </Label>
                        <Input
                          id="api-oauth-version"
                          value={draft.auth.version ?? "1.0"}
                          onChange={(e) =>
                            setDraft((prev) =>
                              prev.auth?.type === "oauth1"
                                ? { ...prev, auth: { ...prev.auth, version: e.target.value } }
                                : prev,
                            )
                          }
                          className="h-7 rounded-[2px] text-xs"
                        />
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                </div>
              ) : null}
            </TabsContent>

            <TabsContent value="headers" className="pt-2">
              {renderFourColumnTable(headerRows, setHeaderRows, "api-header")}
            </TabsContent>

            <TabsContent value="body" className="flex flex-col gap-2.5 pt-2">
              <div className="flex flex-wrap items-center gap-4 text-xs">
                {(["none", "form-data", "x-www-form-urlencoded", "raw"] as const).map((mode) => (
                  <label key={mode} className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="api-body-mode"
                      checked={bodyMode === mode}
                      onChange={() => setBodyMode(mode)}
                    />
                    {mode}
                  </label>
                ))}

                {bodyMode === "raw" ? (
                  <select
                    aria-label="Raw请求体格式"
                    value={rawBodyFormat}
                    onChange={(e) =>
                      setRawBodyFormat(
                        e.target.value as "Text" | "JSON" | "HTML" | "XML" | "JavaScript",
                      )
                    }
                    className="h-7 rounded-[2px] border border-input bg-background px-2 text-xs"
                  >
                    {RAW_BODY_FORMATS.map((fmt) => (
                      <option key={fmt} value={fmt}>
                        {fmt}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>

              {bodyMode === "none" ? (
                <div className="rounded-[2px] border border-border bg-muted/20 p-4 text-center text-xs text-muted-foreground">
                  该请求没有请求体
                </div>
              ) : null}

              {bodyMode === "form-data"
                ? renderFourColumnTable(formDataRows, setFormDataRows, "api-form-data")
                : null}

              {bodyMode === "x-www-form-urlencoded"
                ? renderFourColumnTable(urlencodedRows, setUrlencodedRows, "api-urlencoded")
                : null}

              {bodyMode === "raw" ? (
                <Textarea
                  aria-label="Raw 请求体内容"
                  value={rawBodyText}
                  onChange={(e) => setRawBodyText(e.target.value)}
                  placeholder='{"key": "value"}'
                  className="min-h-28 rounded-[2px] font-mono text-xs"
                />
              ) : null}
            </TabsContent>

            <TabsContent value="scripts" className="flex flex-col gap-2 pt-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant={activeScriptTab === "pre" ? "default" : "outline"}
                    onClick={() => setActiveScriptTab("pre")}
                  >
                    Pre-request
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={activeScriptTab === "post" ? "default" : "outline"}
                    onClick={() => setActiveScriptTab("post")}
                  >
                    Post-response
                  </Button>
                </div>
                <span className="text-[11px] text-muted-foreground">
                  支持 pm.variables.get/set、await pm.sendRequest、pm.response.data
                </span>
              </div>

              {activeScriptTab === "pre" ? (
                <Textarea
                  aria-label="Pre-request 脚本"
                  value={draft.preScript ?? ""}
                  onChange={(e) => setDraft((prev) => ({ ...prev, preScript: e.target.value }))}
                  placeholder="// pm.variables.set('token', 'abc');"
                  className="min-h-28 rounded-[2px] font-mono text-xs"
                />
              ) : (
                <Textarea
                  aria-label="Post-response 脚本"
                  value={draft.postScript ?? ""}
                  onChange={(e) => setDraft((prev) => ({ ...prev, postScript: e.target.value }))}
                  placeholder="// pm.response.data = pm.response.data.list;"
                  className="min-h-28 rounded-[2px] font-mono text-xs"
                />
              )}
            </TabsContent>

            <TabsContent value="variables" className="pt-2">
              <div className="overflow-x-auto rounded-[2px] border border-border">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="bg-muted/50 text-[11px] text-muted-foreground">
                    <tr>
                      <th className="border-b border-border px-2 py-1.5 font-medium">变量名</th>
                      <th className="border-b border-border px-2 py-1.5 font-medium">初始值</th>
                      <th className="border-b border-border px-2 py-1.5 font-medium">当前值</th>
                      <th className="w-14 border-b border-border px-2 py-1.5 text-center font-medium">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {variableRows.map((row, idx) => (
                      <tr key={`api_var_${idx}`} className="border-b border-border/50">
                        <td className="px-1.5 py-1">
                          <Input
                            value={row.name}
                            aria-label={`变量名 ${idx + 1}`}
                            placeholder="请输入..."
                            onChange={(e) =>
                              setVariableRows(
                                ensureTrailingEmptyVariableRow(
                                  variableRows.map((r, i) =>
                                    i === idx ? { ...r, name: e.target.value } : r,
                                  ),
                                ),
                              )
                            }
                            className="h-7 rounded-[2px] text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-1">
                          <Input
                            value={row.initialValue}
                            aria-label={`初始值 ${idx + 1}`}
                            placeholder="请输入..."
                            onChange={(e) =>
                              setVariableRows(
                                ensureTrailingEmptyVariableRow(
                                  variableRows.map((r, i) =>
                                    i === idx ? { ...r, initialValue: e.target.value } : r,
                                  ),
                                ),
                              )
                            }
                            className="h-7 rounded-[2px] text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-1">
                          <Input
                            value={row.currentValue}
                            aria-label={`当前值 ${idx + 1}`}
                            placeholder="请输入..."
                            onChange={(e) =>
                              setVariableRows(
                                ensureTrailingEmptyVariableRow(
                                  variableRows.map((r, i) =>
                                    i === idx ? { ...r, currentValue: e.target.value } : r,
                                  ),
                                ),
                              )
                            }
                            className="h-7 rounded-[2px] text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-1 text-center">
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={`删除变量 ${idx + 1}`}
                            disabled={variableRows.length <= 1}
                            onClick={() =>
                              setVariableRows(
                                ensureTrailingEmptyVariableRow(
                                  variableRows.filter((_, i) => i !== idx),
                                ),
                              )
                            }
                          >
                            <Trash2 className="size-3 text-muted-foreground hover:text-destructive" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </TabsContent>
          </Tabs>

          <Collapsible open={responseOpen} onOpenChange={setResponseOpen} className="rounded-[2px] border border-border">
            <div className="flex items-center justify-between border-b border-border bg-muted/20 px-3 py-1.5">
              <div className="flex items-center gap-2 text-xs font-medium">
                <span>响应</span>
                {responseMeta.status !== undefined ? (
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
                    {responseMeta.status}
                  </span>
                ) : null}
                {responseMeta.elapsedMs !== undefined ? (
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {responseMeta.elapsedMs} ms
                  </span>
                ) : null}
              </div>
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost" size="xs" className="text-xs">
                  {responseOpen ? "收起" : "展开"}
                </Button>
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent>
              {sending ? (
                <ResponsePreviewSkeleton />
              ) : (
                <pre className="max-h-40 overflow-auto p-2.5 font-mono text-[11px] text-foreground">
                  {responseText || "点击「发送」获取接口响应数据"}
                </pre>
              )}
            </CollapsibleContent>
          </Collapsible>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-foreground">响应结果</span>
            {sending ? (
              <ResponsePreviewSkeleton className="rounded-[2px] border border-border bg-background" />
            ) : (
              <pre className="max-h-36 overflow-auto rounded-[2px] border border-border bg-background p-2.5 font-mono text-[11px] text-foreground">
                {responseText || "暂无响应数据"}
              </pre>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-foreground">数据解析</span>
              <label className="flex cursor-pointer items-center gap-2 text-xs">
                <input
                  id="api-use-jsonpath"
                  type="checkbox"
                  checked={draft.parseMode === "jsonPath"}
                  onChange={(e) => {
                    const checked = e.target.checked
                    setDraft((prev) => {
                      if (checked) {
                        return {
                          ...prev,
                          parseMode: "jsonPath",
                          tables:
                            prev.tables && prev.tables.length > 0
                              ? prev.tables.map((t, idx) =>
                                  idx === 0 && !t.jsonPath
                                    ? { ...t, jsonPath: prev.jsonPath || "$" }
                                    : t,
                                )
                              : [
                                  {
                                    id: generateId("tbl"),
                                    name: "table",
                                    jsonPath: prev.jsonPath || "$",
                                  },
                                ],
                        }
                      }
                      return stripApiJsonPathForAutoMode(prev, rawPayload)
                    })
                    if (!checked) {
                      setActivePreviewTableIdx(0)
                    }
                  }}
                />
                使用JSONPath解析
              </label>
            </div>

            {draft.parseMode === "jsonPath" ? (
              <ApiJsonPathEditor
                source={draft}
                rawPayload={rawPayload}
                onChange={setDraft}
                onRefetchData={async () => {
                  await handleSendRequest()
                }}
                refetching={sending}
              />
            ) : (
              <div className="rounded-[2px] border border-border bg-muted/15 p-3 text-xs text-muted-foreground">
                当前使用自动解析模式：对象数组将自动识别为数据表，嵌套对象将序列化为字符串（如需拆分多表或提取嵌套节点，请勾选「使用JSONPath解析」）。
              </div>
            )}
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between rounded-[2px] border border-border p-2.5 text-xs">
            <span>打开看板时自动拉取最新数据 (refreshOnMount)</span>
            <Switch
              size="sm"
              checked={draft.refreshPolicy?.refreshOnMount !== false}
              onCheckedChange={(refreshOnMount) =>
                setDraft((prev) => ({
                  ...prev,
                  refreshPolicy: { ...prev.refreshPolicy, refreshOnMount },
                }))
              }
            />
          </div>

          {sending ? (
            <DataTableSkeleton />
          ) : previewTables.length > 0 ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {previewTables.map((tbl, idx) => (
                  <Button
                    key={tbl.id}
                    type="button"
                    size="xs"
                    variant={activePreviewTableIdx === idx ? "default" : "outline"}
                    onClick={() => setActivePreviewTableIdx(idx)}
                  >
                    {tbl.name} ({tbl.rows.length})
                  </Button>
                ))}
              </div>
              {activePreviewTable ? (
                <div className="max-h-60 overflow-auto rounded-[2px] border border-border">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className="sticky top-0 bg-muted">
                      <tr>
                        <th className="w-10 border-b border-r border-border px-2 py-1 text-center font-medium">
                          #
                        </th>
                        {activePreviewTable.columns.map((col) => (
                          <th key={col} className="border-b border-r border-border px-2 py-1 font-medium">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {activePreviewRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={activePreviewTable.columns.length + 1}
                            className="px-3 py-4 text-center text-muted-foreground"
                          >
                            暂无数据行
                          </td>
                        </tr>
                      ) : (
                        activePreviewRows.map((row, rowIdx) => (
                          <tr key={`preview_row_${rowIdx}`} className="border-b border-border/50">
                            <td className="border-r border-border/50 px-2 py-1 text-center text-muted-foreground">
                              {rowIdx + 1}
                            </td>
                            {activePreviewTable.columns.map((col) => (
                              <td
                                key={col}
                                className="max-w-[160px] truncate border-r border-border/50 px-2 py-1"
                              >
                                {row[col] === undefined || row[col] === null
                                  ? ""
                                  : Array.isArray(row[col])
                                    ? JSON.stringify(row[col])
                                    : String(row[col])}
                              </td>
                            ))}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="rounded-[2px] border border-border p-6 text-center text-xs text-muted-foreground">
              暂无可预览的解析数据，请返回上一步发送请求或检查 JSONPath 配置
            </div>
          )}
        </div>
      ) : null}

      <div className="flex items-center justify-between border-t border-border pt-3">
        <div>
          {step > 1 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setStep((prev) => (prev === 3 ? 2 : 1))}
            >
              上一步
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            取消
          </Button>
          {step === 1 ? (
            <Button type="button" size="sm" onClick={() => void handleStep1Next()} disabled={sending}>
              下一步
            </Button>
          ) : step === 2 ? (
            <Button type="button" size="sm" onClick={() => setStep(3)}>
              下一步
            </Button>
          ) : (
            <Button type="button" size="sm" onClick={handleConfirmFinal}>
              确定
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
