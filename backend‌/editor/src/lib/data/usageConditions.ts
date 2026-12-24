import type {
  DataConnectorType,
  DataSourceDef,
  ProjectParamItem,
  ProjectPlanTier,
} from "@/lib/api"
import { getConnectorMeta, type ConnectorPlanTier } from "@/lib/data/connectors"

export const AUTO_REFRESH_NOTICE = "* 数据自动刷新只在项目全屏播放或打开项目链接时才起作用"
export const FILE_COPY_TO_ROOT_NOTE = "*拷贝后将切换使用根目录下的数据文件，与原始文件无关"
export const READ_ONLY_DATA_NOTICE = "已连接的数据在编辑器内为只读，请在原数据源修改后刷新数据"
export const REPLACE_EMPTY_NOTICE = "暂无需要替换的数据"
export const CSV_UTF8_ERROR_MESSAGE = "CSV 文件必须为 UTF-8 编码，请另存为 CSV UTF-8 后重试"

const PLAN_TIER_RANK: Record<ProjectPlanTier, number> = {
  free: 0,
  basic: 1,
  pro: 2,
  enterprise: 3,
}

export function getConnectorPlanRequirement(type: DataConnectorType | string | undefined): ConnectorPlanTier {
  return getConnectorMeta(type).planTier
}

export function checkConnectorPlanAccess(
  type: DataConnectorType | string | undefined,
  currentPlanTier: ProjectPlanTier = "basic",
): {
  allowed: boolean
  requiredTier: ConnectorPlanTier
  badgeText: "基" | null
  promptMessage?: string
} {
  const requiredTier = getConnectorPlanRequirement(type)
  const badgeText = requiredTier === "basic" ? "基" : null
  const allowed = (PLAN_TIER_RANK[currentPlanTier] ?? 1) >= PLAN_TIER_RANK[requiredTier]
  return {
    allowed,
    requiredTier,
    badgeText,
    ...(allowed
      ? {}
      : { promptMessage: `「${getConnectorMeta(type).label}」需要基础套餐（基）及以上版本方可使用` }),
  }
}

export type RuntimeEnvironmentMode = "bs" | "cs"

export type FileCopyPolicy = {
  applicable: boolean
  checked: boolean
  disabled: boolean
  canOpenFolder: boolean
  note: string
}

export function resolveFileCopyPolicy(
  connectorType: DataConnectorType | string | undefined,
  runtimeMode: RuntimeEnvironmentMode = "bs",
  requestedCopy?: boolean,
): FileCopyPolicy {
  const key = String(connectorType ?? "").toLowerCase()
  const isFile = key === "excel" || key === "csv" || key === "json"
  if (!isFile) {
    return {
      applicable: false,
      checked: false,
      disabled: false,
      canOpenFolder: false,
      note: "",
    }
  }
  if (runtimeMode === "bs") {
    return {
      applicable: true,
      checked: true,
      disabled: true,
      canOpenFolder: false,
      note: FILE_COPY_TO_ROOT_NOTE,
    }
  }
  const checked = Boolean(requestedCopy)
  return {
    applicable: true,
    checked,
    disabled: false,
    canOpenFolder: checked,
    note: checked ? FILE_COPY_TO_ROOT_NOTE : "",
  }
}

export function enforceFileCopyPolicy(
  source: DataSourceDef,
  runtimeMode: RuntimeEnvironmentMode = "bs",
): DataSourceDef {
  const policy = resolveFileCopyPolicy(
    source.connectorType ?? source.type,
    runtimeMode,
    source.copyToProjectRoot ?? Boolean(source.config?.copyToProjectRoot),
  )
  if (!policy.applicable) return source
  return {
    ...source,
    copyToProjectRoot: policy.checked,
    config: {
      ...source.config,
      copyToProjectRoot: policy.checked,
    },
  }
}

export function shouldAutoRefreshRun(options: {
  autoRefresh?: boolean
  playbackOnly?: boolean
  isPlayback?: boolean
}): boolean {
  if (!options.autoRefresh) return false
  if (options.playbackOnly && !options.isPlayback) return false
  return true
}

export function normalizeRequestConcurrency(value: unknown): number {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return 0
  return Math.trunc(num)
}

export const MAX_UPLOAD_DATA_FILE_BYTES = 10 * 1024 * 1024

export interface AsyncSemaphoreOptions {
  /** Maximum number of waiters allowed in queue (`0` or undefined = unlimited). */
  maxQueueSize?: number
  /** Maximum milliseconds a waiter may sit in queue before rejecting (`0` or undefined = unlimited). */
  acquireTimeoutMs?: number
}

export class AsyncSemaphore {
  private limit: number
  private active = 0
  private queue: Array<{ resolve: () => void; reject: (err: Error) => void; timer?: ReturnType<typeof setTimeout> }> = []
  private maxQueueSize: number
  private acquireTimeoutMs: number

  constructor(limit: number, options?: AsyncSemaphoreOptions) {
    this.limit = normalizeRequestConcurrency(limit)
    this.maxQueueSize = Math.max(0, Math.trunc(options?.maxQueueSize ?? 0))
    this.acquireTimeoutMs = Math.max(0, Math.trunc(options?.acquireTimeoutMs ?? 0))
  }

  setLimit(limit: number): void {
    this.limit = normalizeRequestConcurrency(limit)
    this.drain()
  }

  getLimit(): number {
    return this.limit
  }

  getStats(): { active: number; queued: number; limit: number } {
    return { active: this.active, queued: this.queue.length, limit: this.limit }
  }

  private drain(): void {
    while (this.queue.length > 0 && (this.limit === 0 || this.active < this.limit)) {
      this.active += 1
      const next = this.queue.shift()
      if (next?.timer) clearTimeout(next.timer)
      next?.resolve()
    }
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    if (this.limit === 0) {
      return task()
    }
    return this.runLimited(task)
  }

  private async runLimited<T>(task: () => Promise<T>): Promise<T> {
    if (this.limit > 0 && this.active >= this.limit) {
      if (this.maxQueueSize > 0 && this.queue.length >= this.maxQueueSize) {
        throw new Error(`数据请求并发排队已达上限 (${this.maxQueueSize})`)
      }
      await new Promise<void>((resolve, reject) => {
        const entry: { resolve: () => void; reject: (err: Error) => void; timer?: ReturnType<typeof setTimeout> } = {
          resolve,
          reject,
        }
        if (this.acquireTimeoutMs > 0) {
          entry.timer = setTimeout(() => {
            const idx = this.queue.indexOf(entry)
            if (idx >= 0) this.queue.splice(idx, 1)
            reject(new Error(`数据请求并发排队超时 (${this.acquireTimeoutMs}ms)`))
          }, this.acquireTimeoutMs)
        }
        this.queue.push(entry)
      })
    } else {
      this.active += 1
    }
    try {
      return await task()
    } finally {
      this.active -= 1
      this.drain()
    }
  }
}

export function isSourceDataReadOnly(_source?: DataSourceDef | DataConnectorType | string): boolean {
  return true
}

export function validateCsvUtf8Bytes(
  bytes: Uint8Array,
): { ok: true; text: string } | { ok: false; error: string } {
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true })
    const text = decoder.decode(bytes)
    return { ok: true, text }
  } catch {
    return { ok: false, error: CSV_UTF8_ERROR_MESSAGE }
  }
}

/**
 * Decodes uploaded CSV bytes according to the user-selected encoding (`utf-8` strict by default,
 * or `gbk` / `gb18030` via `TextDecoder("gb18030")`, `DEF-DATA-13`).
 */
export function decodeCsvBytesWithEncoding(
  bytes: Uint8Array,
  encoding?: string,
): { ok: true; text: string } | { ok: false; error: string } {
  const norm = String(encoding ?? "utf-8").trim().toLowerCase()
  if (norm === "gbk" || norm === "gb18030" || norm === "gb2312" || norm === "cp936") {
    try {
      const decoder = new TextDecoder("gb18030", { fatal: true })
      return { ok: true, text: decoder.decode(bytes) }
    } catch {
      try {
        const decoder = new TextDecoder("gbk", { fatal: true })
        return { ok: true, text: decoder.decode(bytes) }
      } catch {
        return { ok: false, error: "CSV 文件无法按 GBK / GB18030 编码解码" }
      }
    }
  }
  return validateCsvUtf8Bytes(bytes)
}

/**
 * Hydrates non-locked project parameters from URL query string (`?region=华南`, `DEF-DATA-11`).
 * Shared across Editor preview, Standalone preview, and Published board so all modes stay aligned.
 */
export function hydrateParamsFromSearch<
  T extends { key: string; value?: unknown; locked?: boolean; type?: string },
>(params: readonly T[] | undefined, search: string | URLSearchParams | undefined): T[] {
  const list = Array.isArray(params) ? params : []
  if (!search) return list.map((p) => ({ ...p }))
  const sp = typeof search === "string" ? new URLSearchParams(search) : search
  const RESERVED_QUERY_KEYS = new Set(["project", "slug", "preview", "board", "boardId", "token", "mode"])
  const existingKeys = new Set<string>()
  const hydrated = list.map((p) => {
    existingKeys.add(p.key)
    if (p.locked || !p.key) return { ...p }
    if (!sp.has(p.key)) return { ...p }
    const raw = sp.get(p.key) ?? ""
    if (p.type === "number") {
      const n = Number(raw)
      return { ...p, value: Number.isFinite(n) && raw.trim() !== "" ? n : raw }
    }
    if (p.type === "boolean") {
      const low = raw.trim().toLowerCase()
      return { ...p, value: low === "true" || low === "1" || low === "yes" }
    }
    return { ...p, value: raw }
  })
  // Also append ad-hoc URL params not pre-declared in projectParams (skipping reserved router keys)
  for (const [k, v] of sp.entries()) {
    if (!k || RESERVED_QUERY_KEYS.has(k) || existingKeys.has(k)) continue
    existingKeys.add(k)
    hydrated.push({ key: k, value: v } as T)
  }
  return hydrated
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]

export function detectExcelFormat(filename?: string, bytes?: Uint8Array): "xls" | "xlsx" {
  if (bytes && bytes.byteLength >= OLE2_MAGIC.length) {
    let isOle2 = true
    for (let i = 0; i < OLE2_MAGIC.length; i += 1) {
      if (bytes[i] !== OLE2_MAGIC[i]) {
        isOle2 = false
        break
      }
    }
    if (isOle2) return "xls"
  }
  if (
    bytes &&
    bytes.byteLength >= ZIP_MAGIC.length &&
    bytes[0] === ZIP_MAGIC[0] &&
    bytes[1] === ZIP_MAGIC[1] &&
    bytes[2] === ZIP_MAGIC[2] &&
    bytes[3] === ZIP_MAGIC[3]
  ) {
    return "xlsx"
  }
  const lower = String(filename ?? "").trim().toLowerCase()
  if (lower.endsWith(".xls")) return "xls"
  return "xlsx"
}

export function extractProjectParamPlaceholders(text: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const re = /\{:([A-Za-z_][\w-]*)\}|\{([A-Za-z_][\w-]*):[^{}\r\n]*\}/g
  for (const match of text.matchAll(re)) {
    const name = match[1] ?? match[2]
    if (name && !seen.has(name)) {
      seen.add(name)
      found.push(name)
    }
  }
  return found
}

function isValidWebSocketEndpoint(endpoint: string, protocol: string): boolean {
  if (!endpoint || /\s/.test(endpoint)) return false
  if (endpoint.startsWith("/")) {
    return !endpoint.startsWith("//")
  }
  const schemeOk =
    protocol === "ws"
      ? /^wss?:\/\//i.test(endpoint)
      : /^(wss?|https?):\/\//i.test(endpoint)
  if (!schemeOk || /^[a-z]+:\/\/\//i.test(endpoint)) return false
  try {
    const normalizedForParse = endpoint.replace(/\{\{[^}]*\}\}|\{[^{}]*\}/g, "placeholder")
    const parsed = new URL(normalizedForParse)
    return Boolean(parsed.hostname)
  } catch {
    return false
  }
}

export function validateWebSocketConfig(
  source: Pick<DataSourceDef, "endpoint" | "config" | "tables">,
  _projectParams?: readonly ProjectParamItem[],
): { ok: boolean; errors: string[]; code?: string; usedProjectParams: string[] } {
  const cfg = (source.config ?? {}) as Record<string, unknown>
  const endpoint = String(source.endpoint || cfg.endpoint || "").trim()
  const errors: string[] = []
  let code: string | undefined

  const protocol = String(cfg.protocol ?? "Socket.io").trim().toLowerCase()
  const isValidScheme = isValidWebSocketEndpoint(endpoint, protocol)

  if (!endpoint || !isValidScheme) {
    errors.push("请输入正确的URL")
    code = "ws-invalid-url"
  }

  const eventParamStrings = [
    endpoint,
    typeof cfg.eventParams === "string" ? cfg.eventParams : "",
    ...(source.tables ?? []).map((t) => t.eventParams ?? ""),
  ]
  const usedProjectParams: string[] = []
  for (const text of eventParamStrings) {
    for (const p of extractProjectParamPlaceholders(text)) {
      if (!usedProjectParams.includes(p)) usedProjectParams.push(p)
    }
  }

  const wsMode = typeof cfg.wsMode === "string" ? cfg.wsMode : "pull"
  if (usedProjectParams.length > 0 && wsMode === "push") {
    errors.push("WebSocket 使用 {:param} 项目参数时必须选择「主动拉取数据」模式")
    code = code ?? "ws-param-requires-pull"
  }

  return {
    ok: errors.length === 0,
    errors,
    ...(code ? { code } : {}),
    usedProjectParams,
  }
}

export function defaultAccumulativeMaxRows(connectorType: string | undefined): number {
  return String(connectorType ?? "").toLowerCase() === "postmessage" ? 50 : 100
}

export function resolveStreamMaxRows(connectorType: string | undefined, configured?: unknown): number {
  const num = Number(configured)
  if (Number.isFinite(num) && num >= 1) {
    return Math.min(10_000, Math.trunc(num))
  }
  return defaultAccumulativeMaxRows(connectorType)
}

export function applyStreamRowsMode<T extends Record<string, unknown>>(
  existingRows: readonly T[],
  incomingRows: readonly T[],
  streamMode: "replace" | "append" | string,
  maxRows: number,
): T[] {
  if (streamMode === "append") {
    const cap = Math.max(1, Math.trunc(maxRows || 100))
    return [...existingRows, ...incomingRows].slice(-cap)
  }
  return [...incomingRows]
}

export function inspectReplacePrecondition(
  dataSources: readonly DataSourceDef[],
  usedSourceTableKeys?: ReadonlySet<string> | readonly string[],
): {
  canReplace: boolean
  emptyMessage?: string
  replaceableSources: DataSourceDef[]
  replaceableTableCount: number
} {
  if (dataSources.length < 2) {
    return {
      canReplace: false,
      emptyMessage: REPLACE_EMPTY_NOTICE,
      replaceableSources: [],
      replaceableTableCount: 0,
    }
  }
  if (!usedSourceTableKeys) {
    const tableCount = dataSources.reduce((sum, ds) => sum + Math.max(1, ds.tables?.length ?? 0), 0)
    return {
      canReplace: true,
      replaceableSources: [...dataSources],
      replaceableTableCount: tableCount,
    }
  }
  const usedSet = usedSourceTableKeys instanceof Set ? usedSourceTableKeys : new Set(usedSourceTableKeys)
  const replaceableSources: DataSourceDef[] = []
  let replaceableTableCount = 0
  for (const ds of dataSources) {
    const tables = ds.tables?.length ? ds.tables : [{ id: "default", name: ds.name }]
    const matching = tables.filter(
      (tbl) => usedSet.has(`${ds.id}:${tbl.id}`) || usedSet.has(ds.id) || tbl.used === true,
    )
    if (matching.length > 0) {
      replaceableSources.push(ds)
      replaceableTableCount += matching.length
    }
  }
  if (replaceableTableCount === 0) {
    return {
      canReplace: false,
      emptyMessage: REPLACE_EMPTY_NOTICE,
      replaceableSources: [],
      replaceableTableCount: 0,
    }
  }
  return {
    canReplace: true,
    replaceableSources,
    replaceableTableCount,
  }
}
