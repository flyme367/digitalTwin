/**
 * Main-thread host RPC bridge for ShanHaiBi Extension Lua 5.4 scripts.
 *
 * Bridges sandboxed Lua Extension APIs (`Element`, `Project`, `Iframe`, `Field`, `File`,
 * `fetch`, `ECharts` overlay calls, 2D pointer/option/data events, `window.postMessage`)
 * across Preview, Publish, and Edit modes over `DTLB` `dispatchEvent` / `__shb_rpc__`.
 *
 * ZERO React / shadcn / `api.ts` imports so both Editor and Publish bundles can share it cleanly.
 */

import type { LuaExtensionRpcEvent, LuaExtensionScriptMeta } from "@/lib/luaScriptHost"
import {
  normalizeBoundFieldList,
  normalizeLinkageConditions,
  normalizeOptionPath,
  Paths,
  type BoundFieldRef,
  type LinkageConditionItem,
  type ScriptOptionPath,
} from "@/lib/shanhaibiScriptRuntime"

export interface LuaExtensionDispatchTarget {
  dispatchEvent(targetNodeId: string, eventName: string, payloadJson: string): unknown
}

export function wrapLuaWorkerHostDispatch(host: {
  dispatchEvent(event: { targetNodeId?: string; eventName: string; payloadJson?: string }): void
}): LuaExtensionDispatchTarget {
  return {
    dispatchEvent: (targetNodeId, eventName, payloadJson) => {
      host.dispatchEvent({
        ...(targetNodeId ? { targetNodeId } : {}),
        eventName,
        payloadJson,
      })
    },
  }
}

export interface LuaExtensionProjectSnapshot {
  id: string
  name: string
  title?: string
  currentBoardId?: string
  currentBoardName?: string
  variables?: Record<string, unknown>
}

export interface LuaExtensionSceneNodeSnapshot {
  id: string
  key?: string
  name: string
  type?: string
  visible?: boolean
  parentId?: string
  childIds?: string[]
  options?: Record<string, unknown>
  fullData?: unknown
}

export interface LuaExtensionProxyFetchRequest {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}

export interface LuaExtensionProxyFetchResponse {
  ok: boolean
  status: number
  statusText?: string
  url?: string
  headers?: Record<string, string>
  bodyText: string
}

export interface LuaExtensionHostAdapter {
  getProjectSnapshot(): LuaExtensionProjectSnapshot
  getSceneNodesSnapshot(): Record<string, LuaExtensionSceneNodeSnapshot>
  readLayerOption?(targetId: string, path: string[]): unknown
  writeLayerOption(targetId: string, path: string[], value: unknown): void
  setVariable?(name: string, value: unknown): void
  applyLinkage(targetId: string, conditions: LinkageConditionItem[]): void
  withdrawLinkage(targetId: string, names?: string[]): void
  applySelection?(targetId: string, selection: unknown): void
  withdrawSelection?(targetId: string): void
  emitElementEvent?(targetId: string, eventName: string, payload: unknown): void
  readData(
    targetId: string,
    path: string[],
    options?: { dataFormat?: string; callbackOnDataChanged?: boolean },
  ): unknown | Promise<unknown>
  readFieldData?(
    targetId: string,
    fields: BoundFieldRef[],
    propNames: string[],
    options?: { dataFormat?: string; callbackOnDataChanged?: boolean },
  ): unknown | Promise<unknown>
  readFile?(
    file: unknown,
    path: string,
    format: "text" | "json" | "dataUrl",
  ): Promise<unknown> | unknown
  callLayerEcharts?(targetId: string, method: string, args: unknown[], scriptId?: string): void
  getIframeElement?(targetId: string): HTMLIFrameElement | null | undefined
  cloneElement?(
    targetId: string,
    name?: string,
  ): Promise<LuaExtensionSceneNodeSnapshot | null> | LuaExtensionSceneNodeSnapshot | null
  removeElement?(targetId: string): Promise<boolean> | boolean
  setScriptEnabled?(scriptId: string, enabled: boolean): void
  switchBoard?(board: string): void
  switchState?(stateId: string, targetId?: string): void
  proxyFetch?(req: LuaExtensionProxyFetchRequest): Promise<LuaExtensionProxyFetchResponse>
  map2dDrillTo?(targetId: string, adcode: string, name?: string): void
  map2dDrillUp?(targetId: string): void
  map2dFlyTo?(targetId: string, lon: number, lat: number, zoom: number, durationMs: number): void
}

export const MAP2D_LUA_EVENTS = [
  "map-drill-down",
  "map-drill-up",
  "map-region-click",
  "map-marker-click",
] as const

export type Map2dLuaEventName = (typeof MAP2D_LUA_EVENTS)[number]

interface PendingReplySource {
  source: MessageEventSource
  origin: string
}

const MAX_CONCURRENT_FETCHES = 16
const MAX_FETCH_BODY_BYTES = 2 * 1024 * 1024
const DEFAULT_FETCH_TIMEOUT_MS = 15_000
const MIN_FETCH_TIMEOUT_MS = 100
const MAX_FETCH_TIMEOUT_MS = 60_000
const MAX_REPLY_SOURCES = 64

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val)
}

function parseSettingsJson(raw?: string): Record<string, unknown> | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    return isPlainRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function safeJsonStringify(val: unknown): string {
  try {
    return JSON.stringify(val)
  } catch {
    return "{}"
  }
}

function clampFetchTimeout(raw: unknown): number {
  const num = typeof raw === "number" && Number.isFinite(raw) ? raw : DEFAULT_FETCH_TIMEOUT_MS
  return Math.max(MIN_FETCH_TIMEOUT_MS, Math.min(MAX_FETCH_TIMEOUT_MS, Math.round(num)))
}

function formatCorsHintError(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err)
  if (/abort|timed?\s*out/i.test(detail)) {
    return `请求超时: ${detail}`
  }
  return `请求失败（若为跨域请检查目标服务端 Access-Control-Allow-Origin 响应头或启用 proxy = true）: ${detail}`
}

async function readResponseTextBounded(res: Response): Promise<string> {
  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text()
    if (text.length > MAX_FETCH_BODY_BYTES) {
      throw new Error(`响应体积超过 2 MiB 安全上限 (${text.length} chars)`)
    }
    return text
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder("utf-8")
  const chunks: string[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        totalBytes += value.byteLength
        if (totalBytes > MAX_FETCH_BODY_BYTES) {
          void reader.cancel().catch(() => undefined)
          throw new Error(`响应体积超过 2 MiB 安全上限 (${totalBytes} bytes)`)
        }
        chunks.push(decoder.decode(value, { stream: true }))
      }
    }
    chunks.push(decoder.decode())
    return chunks.join("")
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // ignore release failure
    }
  }
}

function resolveAllowedHttpUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new Error("URL 不能为空")
  }
  let parsed: URL
  if (trimmed.startsWith("/") && typeof window !== "undefined" && window.location?.href) {
    parsed = new URL(trimmed, window.location.href)
  } else {
    parsed = new URL(trimmed)
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`仅支持 http/https 协议请求，当前协议被拦截: ${parsed.protocol}`)
  }
  return parsed
}

function safeRpcOptionPath(raw: unknown): ScriptOptionPath {
  if (typeof raw === "string") return raw
  if (Array.isArray(raw)) return raw.map((seg) => String(seg))
  return []
}

function normalizeWithdrawNames(raw: unknown): string[] | undefined {
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    return trimmed ? [trimmed] : undefined
  }
  if (Array.isArray(raw)) {
    const list = raw.map((item) => String(item).trim()).filter(Boolean)
    return list.length > 0 ? list : undefined
  }
  return undefined
}

const BASIC_TOP_LEVEL_ALIASES = new Set(["opacity", "hidden", "rotation"])
const TEXT_OPTION_ALIASES = new Set(["text", "content", "text-content"])

function areOptionPathAliases(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return false
  if (Paths.equals(a, b)) return false
  if (a.length === 1 && b.length === 2 && b[0] === "basic" && BASIC_TOP_LEVEL_ALIASES.has(a[0]!)) {
    return a[0] === b[1]
  }
  if (b.length === 1 && a.length === 2 && a[0] === "basic" && BASIC_TOP_LEVEL_ALIASES.has(b[0]!)) {
    return b[0] === a[1]
  }
  if (a.length === 1 && b.length === 1 && TEXT_OPTION_ALIASES.has(a[0]!) && TEXT_OPTION_ALIASES.has(b[0]!)) {
    return true
  }
  if (a[0] === "chart" && a.length > 1 && Paths.equals(a.slice(1), b)) {
    return true
  }
  if (b[0] === "chart" && b.length > 1 && Paths.equals(b.slice(1), a)) {
    return true
  }
  return false
}

export class LuaExtensionBridge {
  private readonly host: LuaExtensionDispatchTarget
  private readonly adapter: LuaExtensionHostAdapter
  private readonly watchedPathsByTarget = new Map<string, string[][]>()
  private readonly watchedKeysByScript = new Map<string, Set<string>>()
  private readonly watchedOptionValues = new Map<string, { sig: string; value: unknown }>()
  private readonly eventSubscribers = new Map<string, Set<string>>()
  private readonly iframeSubscribers = new Set<string>()
  private readonly iframeTargetsByScript = new Map<string, string>()
  private readonly scriptMetaMap = new Map<string, LuaExtensionScriptMeta>()
  private readonly activeAbortControllers = new Set<AbortController>()
  private readonly replySources = new Map<string, PendingReplySource>()
  private replySeq = 0
  private inFlightFetches = 0
  private disposed = false
  private windowMessageListener: ((ev: MessageEvent) => void) | null = null

  constructor(host: LuaExtensionDispatchTarget, adapter: LuaExtensionHostAdapter) {
    this.host = host
    this.adapter = adapter
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      this.windowMessageListener = (ev: MessageEvent) => {
        this.handleWindowMessage(ev)
      }
      window.addEventListener("message", this.windowMessageListener)
    }
  }

  private sendInternalEvent(targetNodeId: string, eventName: string, payload: unknown): void {
    if (this.disposed) return
    this.host.dispatchEvent(targetNodeId, eventName, safeJsonStringify(payload))
  }

  private sendRpcReply(
    scriptId: string,
    rpcId: string | undefined,
    ok: boolean,
    result?: unknown,
    error?: string,
  ): void {
    if (this.disposed || !scriptId || !rpcId) return
    this.sendInternalEvent("", "__shb_rpc_reply__", {
      scriptId,
      rpcId,
      ok,
      ...(ok ? { result } : { error: error || "rpc error" }),
    })
  }

  private registerSubscriber(targetId: string, eventName: string, scriptId: string): void {
    if (!targetId || !eventName || !scriptId) return
    const key = `${targetId}::${eventName}`
    let set = this.eventSubscribers.get(key)
    if (!set) {
      set = new Set<string>()
      this.eventSubscribers.set(key, set)
    }
    set.add(scriptId)
  }

  public hasSubscriber(targetId: string, eventName: string): boolean {
    if (!targetId || !eventName) return false
    const set = this.eventSubscribers.get(`${targetId}::${eventName}`)
    return Boolean(set && set.size > 0)
  }

  public hasOptionWatcher(targetId: string, path: ScriptOptionPath): boolean {
    const segs = normalizeOptionPath(path)
    const watched = this.watchedPathsByTarget.get(targetId)
    if (!watched || watched.length === 0) return false
    return watched.some((w) => Paths.overlaps(w, segs) || areOptionPathAliases(w, segs))
  }

  private pruneWatchedOptions(activeIds: ReadonlySet<string>): void {
    if (activeIds.size === 0) {
      this.watchedKeysByScript.clear()
      this.watchedPathsByTarget.clear()
      this.watchedOptionValues.clear()
      return
    }
    let removedAny = false
    for (const sid of Array.from(this.watchedKeysByScript.keys())) {
      if (!activeIds.has(sid)) {
        this.watchedKeysByScript.delete(sid)
        removedAny = true
      }
    }
    if (!removedAny) return
    const retainedKeys = new Set<string>()
    for (const keys of this.watchedKeysByScript.values()) {
      for (const k of keys) retainedKeys.add(k)
    }
    for (const [targetId, paths] of Array.from(this.watchedPathsByTarget.entries())) {
      const nextPaths = paths.filter((p) => retainedKeys.has(this.watchedOptionKey(targetId, p)))
      if (nextPaths.length === 0) {
        this.watchedPathsByTarget.delete(targetId)
      } else {
        this.watchedPathsByTarget.set(targetId, nextPaths)
      }
    }
    for (const key of Array.from(this.watchedOptionValues.keys())) {
      if (!retainedKeys.has(key)) {
        this.watchedOptionValues.delete(key)
      }
    }
  }

  /**
   * Synchronizes project, scene nodes, per-script element bindings, saved settings, and
   * enabled flags into all loaded Extension scripts in Lua.
   */
  public syncAll(scriptMetas: Readonly<Record<string, LuaExtensionScriptMeta>>): void {
    if (this.disposed) return
    const project = this.adapter.getProjectSnapshot()
    const nodes = this.adapter.getSceneNodesSnapshot()
    const entries = Object.values(scriptMetas)
    const activeIds = new Set(entries.map((m) => m.scriptId))
    for (const [key, set] of this.eventSubscribers.entries()) {
      for (const sid of set) {
        if (!activeIds.has(sid)) set.delete(sid)
      }
      if (set.size === 0) this.eventSubscribers.delete(key)
    }
    for (const sid of Array.from(this.iframeSubscribers)) {
      if (!activeIds.has(sid)) this.iframeSubscribers.delete(sid)
    }
    for (const sid of Array.from(this.iframeTargetsByScript.keys())) {
      if (!activeIds.has(sid)) this.iframeTargetsByScript.delete(sid)
    }
    this.pruneWatchedOptions(activeIds)
    this.scriptMetaMap.clear()
    for (const meta of entries) {
      this.scriptMetaMap.set(meta.scriptId, meta)
      this.iframeTargetsByScript.set(meta.scriptId, meta.elementId)
    }

    this.sendInternalEvent("", "__shb_state_sync__", {
      replaceNodes: true,
      project,
      nodes,
    })
    for (const meta of entries) {
      const settings = meta.rawSettings ?? parseSettingsJson(meta.settingsJson)
      this.sendInternalEvent(meta.elementId || "", "__shb_state_sync__", {
        scriptId: meta.scriptId,
        elementId: meta.elementId,
        enabled: meta.enabled,
        ...(settings ? { settings } : {}),
      })
    }
  }

  public syncStatePatch(patch: {
    project?: Partial<LuaExtensionProjectSnapshot>
    nodes?: Record<string, LuaExtensionSceneNodeSnapshot>
  }): void {
    if (this.disposed) return
    this.sendInternalEvent("", "__shb_state_sync__", patch)
  }

  /**
   * Runs ShanHaiBi Extension lifecycle phases (`mounted` on every script, then `ready`).
   * Assumes `created()` ran when scripts were loaded.
   */
  public startLifecycle(scriptIds?: readonly string[]): void {
    if (this.disposed) return
    const ids =
      scriptIds && scriptIds.length > 0 ? [...scriptIds] : Array.from(this.scriptMetaMap.keys())
    if (ids.length === 0) {
      this.sendInternalEvent("", "__shb_lifecycle__", { phase: "mounted" })
      this.sendInternalEvent("", "__shb_lifecycle__", { phase: "ready" })
      return
    }
    for (const scriptId of ids) {
      this.sendInternalEvent("", "__shb_lifecycle__", { scriptId, phase: "mounted" })
    }
    for (const scriptId of ids) {
      this.sendInternalEvent("", "__shb_lifecycle__", { scriptId, phase: "ready" })
    }
  }

  public notifyLifecyclePhase(phase: "created" | "mounted" | "ready" | "destroy", scriptId?: string): void {
    if (this.disposed) return
    this.sendInternalEvent("", "__shb_lifecycle__", {
      ...(scriptId ? { scriptId } : {}),
      phase,
    })
  }

  private watchedOptionKey(targetId: string, path: readonly string[]): string {
    return `${targetId}\0${path.join("\u001f")}`
  }

  private optionValueSig(value: unknown): string {
    return value === undefined ? "__undef__" : safeJsonStringify(value)
  }

  private cloneOptionValue(value: unknown): unknown {
    if (value === null || value === undefined || typeof value !== "object") return value
    try {
      return structuredClone(value)
    } catch {
      return value
    }
  }

  public notifyOptionChanged(
    targetId: string,
    path: ScriptOptionPath,
    value: unknown,
    oldValue?: unknown,
  ): void {
    if (this.disposed || !targetId) return
    const segs = normalizeOptionPath(path)
    const watched = this.watchedPathsByTarget.get(targetId)
    if (!watched || watched.length === 0) return
    const exactMatches: string[][] = []
    const aliasMatches: string[][] = []
    for (const w of watched) {
      if (Paths.overlaps(w, segs)) {
        exactMatches.push(w)
      } else if (areOptionPathAliases(w, segs)) {
        aliasMatches.push(w)
      }
    }
    if (exactMatches.length === 0 && aliasMatches.length === 0) return

    const nextEntry = {
      sig: this.optionValueSig(value),
      value: this.cloneOptionValue(value),
    }
    for (const w of exactMatches) {
      const key = this.watchedOptionKey(targetId, w)
      if (Paths.equals(w, segs)) {
        this.watchedOptionValues.set(key, nextEntry)
      } else if (typeof this.adapter.readLayerOption === "function") {
        const refreshed = this.adapter.readLayerOption(targetId, w)
        this.watchedOptionValues.set(key, {
          sig: this.optionValueSig(refreshed),
          value: this.cloneOptionValue(refreshed),
        })
      }
    }
    for (const w of aliasMatches) {
      this.watchedOptionValues.set(this.watchedOptionKey(targetId, w), nextEntry)
    }

    this.sendInternalEvent(targetId, "__shb_option_patch__", {
      targetId,
      path: segs,
      value,
      oldValue,
    })
    for (const aliasPath of aliasMatches) {
      this.sendInternalEvent(targetId, "__shb_option_patch__", {
        targetId,
        path: aliasPath,
        value,
        oldValue,
      })
    }
  }

  /**
   * Re-reads every option path currently watched by active Lua scripts via `adapter.readLayerOption`
   * and dispatches `option-changed` whenever an external UI/inspector/scene edit mutated the value.
   */
  public syncWatchedOptionsFromAdapter(): number {
    if (
      this.disposed ||
      typeof this.adapter.readLayerOption !== "function" ||
      this.watchedPathsByTarget.size === 0
    ) {
      return 0
    }
    let notified = 0
    for (const [targetId, paths] of this.watchedPathsByTarget.entries()) {
      for (const path of paths) {
        const key = this.watchedOptionKey(targetId, path)
        const nextVal = this.adapter.readLayerOption(targetId, path)
        const nextSig = this.optionValueSig(nextVal)
        const prev = this.watchedOptionValues.get(key)
        if (!prev) {
          this.watchedOptionValues.set(key, {
            sig: nextSig,
            value: this.cloneOptionValue(nextVal),
          })
          continue
        }
        if (prev.sig !== nextSig) {
          const prevVal = prev.value
          this.watchedOptionValues.set(key, {
            sig: nextSig,
            value: this.cloneOptionValue(nextVal),
          })
          this.notifyOptionChanged(targetId, path, nextVal, prevVal)
          notified += 1
        }
      }
    }
    return notified
  }

  public notifyDataChanged(
    targetId: string,
    rows?: ReadonlyArray<Record<string, unknown>>,
    fullData?: unknown,
  ): void {
    if (this.disposed || !targetId) return
    this.sendInternalEvent(targetId, "__shb_data_patch__", {
      targetId,
      ...(rows ? { rows } : {}),
      ...(fullData !== undefined ? { fullData } : {}),
    })
  }

  public notifyVariableChanged(name: string, value: unknown): void {
    if (this.disposed || !name) return
    this.sendInternalEvent("", "__shb_var_patch__", { name, value })
  }

  public notifyPropertyChanged(scriptId: string, name: string, value: unknown): void {
    if (this.disposed || !scriptId || !name) return
    this.sendInternalEvent("", "__shb_prop_changed__", { scriptId, name, value })
  }

  public notifyEnabledChanged(scriptId: string, enabled: boolean): void {
    if (this.disposed || !scriptId) return
    const prevMeta = this.scriptMetaMap.get(scriptId)
    if (prevMeta) {
      this.scriptMetaMap.set(scriptId, { ...prevMeta, enabled })
    }
    this.sendInternalEvent("", "__shb_set_enabled__", { scriptId, enabled })
  }

  public runInlineScript(
    code: string,
    options?: {
      targetId?: string
      event?: unknown
      rule?: unknown
      name?: string
      allowExpressionFallback?: boolean
    },
  ): void {
    if (this.disposed || typeof code !== "string" || !code.trim()) return
    const project = this.adapter.getProjectSnapshot()
    const nodes = this.adapter.getSceneNodesSnapshot()
    const targetId = options?.targetId || ""
    this.sendInternalEvent(targetId, "__shb_run_inline__", {
      targetId,
      code,
      ...(options?.name ? { name: options.name } : {}),
      ...(options?.event !== undefined ? { event: options.event } : {}),
      ...(options?.rule !== undefined ? { rule: options.rule } : {}),
      ...(options?.allowExpressionFallback ? { allowExpressionFallback: true } : {}),
      project,
      nodes,
    })
  }

  public dispatchElementEvent(targetId: string, eventName: string, payload?: unknown): boolean {
    if (this.disposed || !targetId || !eventName) return false
    if (!this.hasSubscriber(targetId, eventName)) return false
    this.sendInternalEvent(targetId, "__shb_element_event__", {
      targetId,
      eventName,
      payload: payload ?? {},
    })
    return true
  }

  public hasElementListener(targetId: string, eventName: string): boolean {
    if (this.disposed || !targetId || !eventName) return false
    return this.hasSubscriber(targetId, eventName)
  }

  public dispatchExternalMessage(
    data: unknown,
    origin = "",
    source: MessageEventSource | null = null,
    targetId?: string,
  ): void {
    if (this.disposed) return
    let replyId = ""
    if (source && typeof (source as Window).postMessage === "function") {
      this.replySeq += 1
      replyId = `msg_${this.replySeq}`
      if (this.replySources.size >= MAX_REPLY_SOURCES) {
        const oldest = this.replySources.keys().next().value
        if (oldest) this.replySources.delete(oldest)
      }
      this.replySources.set(replyId, { source, origin })
    }
    this.sendInternalEvent(targetId || "", "__shb_external_msg__", {
      ...(targetId ? { targetId } : {}),
      data,
      origin,
      ...(replyId ? { replyId } : {}),
    })
  }

  public notifyIframeMessage(targetId: string, data: unknown, origin = ""): void {
    if (this.disposed || !targetId) return
    if (this.iframeSubscribers.size === 0) return
    this.sendInternalEvent(targetId, "__shb_iframe_msg__", {
      targetId,
      data,
      origin,
    })
  }

  private handleWindowMessage(ev: MessageEvent): void {
    if (this.disposed) return
    // Check registered iframe components first so `self.iframe:on_message` fires cleanly.
    const checkedFrames = new Set<HTMLIFrameElement>()
    for (const [scriptId, targetId] of this.iframeTargetsByScript.entries()) {
      if (!targetId) continue
      const iframeEl = this.adapter.getIframeElement?.(targetId)
      if (!iframeEl || checkedFrames.has(iframeEl)) continue
      checkedFrames.add(iframeEl)
      if (iframeEl.contentWindow && ev.source === iframeEl.contentWindow) {
        if (this.iframeSubscribers.has(scriptId) || this.iframeSubscribers.size > 0) {
          this.notifyIframeMessage(targetId, ev.data, ev.origin || "")
        }
        return
      }
    }

    // Forward external `window.postMessage` traffic to scripts listening on `"message"`.
    if (ev.source === window) return
    const msgListeners: string[] = []
    for (const key of this.eventSubscribers.keys()) {
      if (key.endsWith("::message")) {
        const tid = key.slice(0, key.length - "::message".length)
        if (tid) msgListeners.push(tid)
      }
    }
    if (msgListeners.length === 0) return
    for (const tid of msgListeners) {
      this.dispatchExternalMessage(ev.data, ev.origin || "", ev.source, tid)
    }
  }

  public handleRpc(rpc: LuaExtensionRpcEvent): void {
    if (this.disposed) return
    let parsed: Record<string, unknown>
    try {
      const raw = JSON.parse(rpc.payloadJson) as unknown
      if (!isPlainRecord(raw)) return
      parsed = raw
    } catch {
      return
    }

    const op = typeof parsed.op === "string" ? parsed.op : ""
    const rpcId = typeof parsed.rpcId === "string" ? parsed.rpcId : undefined
    const targetId =
      typeof parsed.targetId === "string" && parsed.targetId ? parsed.targetId : rpc.targetNodeId

    switch (op) {
      case "watchOption": {
        const path = normalizeOptionPath(safeRpcOptionPath(parsed.path))
        if (targetId && path.length > 0) {
          const list = this.watchedPathsByTarget.get(targetId) ?? []
          if (!list.some((existing) => Paths.equals(existing, path))) {
            list.push(path)
            this.watchedPathsByTarget.set(targetId, list)
          }
          const key = this.watchedOptionKey(targetId, path)
          if (rpc.scriptId) {
            let owned = this.watchedKeysByScript.get(rpc.scriptId)
            if (!owned) {
              owned = new Set<string>()
              this.watchedKeysByScript.set(rpc.scriptId, owned)
            }
            owned.add(key)
          }
          if (!this.watchedOptionValues.has(key) && typeof this.adapter.readLayerOption === "function") {
            const initVal = this.adapter.readLayerOption(targetId, path)
            this.watchedOptionValues.set(key, {
              sig: this.optionValueSig(initVal),
              value: this.cloneOptionValue(initVal),
            })
          }
        }
        break
      }
      case "setOption": {
        const path = normalizeOptionPath(safeRpcOptionPath(parsed.path))
        if (targetId && path.length > 0) {
          this.adapter.writeLayerOption(targetId, path, parsed.value)
        }
        break
      }
      case "map2dDrillTo": {
        const adcode = typeof parsed.adcode === "string" ? parsed.adcode.trim() : ""
        const name = typeof parsed.name === "string" ? parsed.name : ""
        if (targetId && adcode) {
          if (typeof this.adapter.map2dDrillTo === "function") {
            this.adapter.map2dDrillTo(targetId, adcode, name)
          } else {
            this.adapter.writeLayerOption(targetId, ["drill-path"], [adcode])
          }
        }
        break
      }
      case "map2dDrillUp": {
        if (targetId) {
          if (typeof this.adapter.map2dDrillUp === "function") {
            this.adapter.map2dDrillUp(targetId)
          } else {
            this.adapter.writeLayerOption(targetId, ["drill-path"], ["100000"])
          }
        }
        break
      }
      case "map2dFlyTo": {
        const lon = typeof parsed.lon === "number" && Number.isFinite(parsed.lon) ? parsed.lon : null
        const lat = typeof parsed.lat === "number" && Number.isFinite(parsed.lat) ? parsed.lat : null
        const zoom = typeof parsed.zoom === "number" && Number.isFinite(parsed.zoom) ? parsed.zoom : 6
        const durationMs =
          typeof parsed.durationMs === "number" && Number.isFinite(parsed.durationMs)
            ? Math.max(0, parsed.durationMs)
            : 500
        if (targetId && lon !== null && lat !== null) {
          if (typeof this.adapter.map2dFlyTo === "function") {
            this.adapter.map2dFlyTo(targetId, lon, lat, zoom, durationMs)
          } else {
            this.adapter.writeLayerOption(targetId, ["center"], [lon, lat])
            this.adapter.writeLayerOption(targetId, ["zoom"], zoom)
          }
        }
        break
      }
      case "setVariable": {
        const name = typeof parsed.name === "string" ? parsed.name : ""
        if (name) {
          this.adapter.setVariable?.(name, parsed.value)
        }
        break
      }
      case "applyLinkage": {
        const conditions = normalizeLinkageConditions(parsed.filter)
        if (conditions.length > 0) {
          this.adapter.applyLinkage(targetId || "__project__", conditions)
        }
        break
      }
      case "withdrawLinkage": {
        this.adapter.withdrawLinkage(targetId || "__project__", normalizeWithdrawNames(parsed.names))
        break
      }
      case "applySelection": {
        if (targetId) {
          this.adapter.applySelection?.(targetId, parsed.selection)
        }
        break
      }
      case "withdrawSelection": {
        if (targetId) {
          this.adapter.withdrawSelection?.(targetId)
        }
        break
      }
      case "subscribeEvent": {
        const eventName = typeof parsed.eventName === "string" ? parsed.eventName : ""
        if (targetId && eventName) {
          this.registerSubscriber(targetId, eventName, rpc.scriptId)
        }
        break
      }
      case "emitEvent": {
        const eventName = typeof parsed.eventName === "string" ? parsed.eventName : ""
        if (!eventName || eventName.startsWith("__shb_")) break
        this.adapter.emitElementEvent?.(targetId, eventName, parsed.payload)
        this.dispatchElementEvent(targetId, eventName, parsed.payload)
        if (targetId !== "__board__") {
          this.dispatchElementEvent("__board__", eventName, parsed.payload)
        }
        break
      }
      case "subscribeIframeMessage": {
        if (rpc.scriptId) {
          this.iframeSubscribers.add(rpc.scriptId)
          if (targetId) this.iframeTargetsByScript.set(rpc.scriptId, targetId)
        }
        break
      }
      case "iframePostMessage": {
        const origin = typeof parsed.targetOrigin === "string" && parsed.targetOrigin
          ? parsed.targetOrigin
          : "*"
        const iframeEl = targetId ? this.adapter.getIframeElement?.(targetId) : null
        try {
          iframeEl?.contentWindow?.postMessage(parsed.data, origin)
        } catch {
          // ignore cross-origin postMessage restrictions
        }
        break
      }
      case "replyMessage": {
        const replyId = typeof parsed.replyId === "string" ? parsed.replyId : ""
        const targetOrigin = typeof parsed.targetOrigin === "string" && parsed.targetOrigin
          ? parsed.targetOrigin
          : "*"
        const entry = replyId ? this.replySources.get(replyId) : undefined
        if (entry?.source && typeof (entry.source as Window).postMessage === "function") {
          try {
            ;(entry.source as Window).postMessage(
              parsed.data,
              targetOrigin === "*" && entry.origin ? entry.origin : targetOrigin,
            )
          } catch {
            // ignore reply failure
          }
        }
        break
      }
      case "echartsCall": {
        const method = typeof parsed.method === "string" ? parsed.method : ""
        const args = Array.isArray(parsed.args) ? parsed.args : []
        if (targetId && method) {
          this.adapter.callLayerEcharts?.(targetId, method, args, rpc.scriptId)
        }
        break
      }
      case "setEnabled": {
        const nextEnabled = parsed.enabled === true
        const meta = this.scriptMetaMap.get(rpc.scriptId)
        if (meta) {
          this.scriptMetaMap.set(rpc.scriptId, { ...meta, enabled: nextEnabled })
        }
        this.adapter.setScriptEnabled?.(rpc.scriptId, nextEnabled)
        break
      }
      case "switchBoard": {
        const board = typeof parsed.board === "string" ? parsed.board : ""
        if (board) {
          this.adapter.switchBoard?.(board)
        }
        break
      }
      case "switchState": {
        const stateId = typeof parsed.stateId === "string" ? parsed.stateId : ""
        if (stateId) {
          this.adapter.switchState?.(stateId, targetId || undefined)
        }
        break
      }
      case "readData": {
        const path = normalizeOptionPath(safeRpcOptionPath(parsed.path))
        const opts = isPlainRecord(parsed.options)
          ? {
              ...(typeof parsed.options.dataFormat === "string"
                ? { dataFormat: parsed.options.dataFormat }
                : {}),
              ...(parsed.options.callbackOnDataChanged === true
                ? { callbackOnDataChanged: true }
                : {}),
            }
          : undefined
        void Promise.resolve(this.adapter.readData(targetId, path, opts))
          .then((result) => {
            this.sendRpcReply(rpc.scriptId, rpcId, true, result ?? [])
          })
          .catch((err) => {
            this.sendRpcReply(
              rpc.scriptId,
              rpcId,
              false,
              undefined,
              err instanceof Error ? err.message : String(err),
            )
          })
        break
      }
      case "readFieldData": {
        const rawFields = Array.isArray(parsed.fields) ? parsed.fields : []
        const normalizedFields = normalizeBoundFieldList(rawFields)
        const propNames = Array.isArray(parsed.propNames)
          ? parsed.propNames.map((item) => String(item))
          : []
        const opts = isPlainRecord(parsed.options)
          ? {
              ...(typeof parsed.options.dataFormat === "string"
                ? { dataFormat: parsed.options.dataFormat }
                : {}),
              ...(parsed.options.callbackOnDataChanged === true
                ? { callbackOnDataChanged: true }
                : {}),
            }
          : undefined
        const runner = this.adapter.readFieldData
          ? this.adapter.readFieldData(targetId, normalizedFields, propNames, opts)
          : this.adapter.readData(targetId, propNames, opts)
        void Promise.resolve(runner)
          .then((result) => {
            this.sendRpcReply(rpc.scriptId, rpcId, true, result ?? [])
          })
          .catch((err) => {
            this.sendRpcReply(
              rpc.scriptId,
              rpcId,
              false,
              undefined,
              err instanceof Error ? err.message : String(err),
            )
          })
        break
      }
      case "readFile": {
        const filePath = typeof parsed.path === "string" ? parsed.path : ""
        const format =
          parsed.format === "json" || parsed.format === "dataUrl" ? parsed.format : "text"
        if (!this.adapter.readFile) {
          this.sendRpcReply(rpc.scriptId, rpcId, true, format === "json" ? {} : "")
          break
        }
        void Promise.resolve(this.adapter.readFile(parsed.file, filePath, format))
          .then((result) => {
            this.sendRpcReply(rpc.scriptId, rpcId, true, result)
          })
          .catch((err) => {
            this.sendRpcReply(
              rpc.scriptId,
              rpcId,
              false,
              undefined,
              err instanceof Error ? err.message : String(err),
            )
          })
        break
      }
      case "cloneElement": {
        if (!this.adapter.cloneElement || !targetId) {
          this.sendRpcReply(rpc.scriptId, rpcId, false, undefined, "cloneElement 不受当前宿主支持")
          break
        }
        const cloneName = typeof parsed.name === "string" ? parsed.name : undefined
        void Promise.resolve(this.adapter.cloneElement(targetId, cloneName))
          .then((clonedNode) => {
            if (!clonedNode) {
              this.sendRpcReply(rpc.scriptId, rpcId, false, undefined, "克隆目标元素失败")
              return
            }
            this.syncStatePatch({
              nodes: { [clonedNode.id]: clonedNode },
            })
            this.sendRpcReply(rpc.scriptId, rpcId, true, {
              id: clonedNode.id,
              node: clonedNode,
            })
          })
          .catch((err) => {
            this.sendRpcReply(
              rpc.scriptId,
              rpcId,
              false,
              undefined,
              err instanceof Error ? err.message : String(err),
            )
          })
        break
      }
      case "removeElement": {
        if (!this.adapter.removeElement || !targetId) {
          this.sendRpcReply(rpc.scriptId, rpcId, true, false)
          break
        }
        void Promise.resolve(this.adapter.removeElement(targetId))
          .then((removed) => {
            this.sendRpcReply(rpc.scriptId, rpcId, true, Boolean(removed))
          })
          .catch((err) => {
            this.sendRpcReply(
              rpc.scriptId,
              rpcId,
              false,
              undefined,
              err instanceof Error ? err.message : String(err),
            )
          })
        break
      }
      case "fetch": {
        void this.handleFetchRpc(rpc.scriptId, rpcId, parsed)
        break
      }
      default:
        break
    }
  }

  private async handleFetchRpc(
    scriptId: string,
    rpcId: string | undefined,
    parsed: Record<string, unknown>,
  ): Promise<void> {
    const rawUrl = typeof parsed.url === "string" ? parsed.url : ""
    const rawOpts = isPlainRecord(parsed.options) ? parsed.options : {}
    let urlObj: URL
    try {
      urlObj = resolveAllowedHttpUrl(rawUrl)
    } catch (err) {
      this.sendRpcReply(
        scriptId,
        rpcId,
        false,
        undefined,
        err instanceof Error ? err.message : String(err),
      )
      return
    }

    if (this.inFlightFetches >= MAX_CONCURRENT_FETCHES) {
      this.sendRpcReply(
        scriptId,
        rpcId,
        false,
        undefined,
        `并发 HTTP 请求过多（上限 ${MAX_CONCURRENT_FETCHES}），请稍后重试`,
      )
      return
    }

    const method =
      typeof rawOpts.method === "string" && rawOpts.method.trim()
        ? rawOpts.method.trim().toUpperCase()
        : "GET"
    const headers: Record<string, string> = {}
    if (isPlainRecord(rawOpts.headers)) {
      for (const [k, v] of Object.entries(rawOpts.headers)) {
        if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
          headers[k] = String(v)
        }
      }
    }
    let bodyStr: string | undefined
    if (rawOpts.body !== undefined && rawOpts.body !== null && method !== "GET" && method !== "HEAD") {
      if (typeof rawOpts.body === "string") {
        bodyStr = rawOpts.body
      } else {
        bodyStr = safeJsonStringify(rawOpts.body)
        if (!headers["Content-Type"] && !headers["content-type"]) {
          headers["Content-Type"] = "application/json"
        }
      }
    }

    const timeoutMs = clampFetchTimeout(rawOpts.timeoutMs ?? rawOpts.timeout)
    const useProxy = rawOpts.proxy === true

    this.inFlightFetches += 1
    try {
      if (useProxy) {
        if (!this.adapter.proxyFetch) {
          this.sendRpcReply(
            scriptId,
            rpcId,
            false,
            undefined,
            "当前运行环境未配置服务端 HTTP 代理（proxyFetch）",
          )
          return
        }
        const proxyRes = await this.adapter.proxyFetch({
          url: urlObj.toString(),
          method,
          headers,
          ...(bodyStr !== undefined ? { body: bodyStr } : {}),
          timeoutMs,
        })
        if (proxyRes.bodyText.length > MAX_FETCH_BODY_BYTES) {
          throw new Error(`响应体积超过 2 MiB 安全上限 (${proxyRes.bodyText.length} chars)`)
        }
        this.sendRpcReply(scriptId, rpcId, true, {
          ok: proxyRes.ok,
          status: proxyRes.status,
          statusText: proxyRes.statusText ?? "",
          url: proxyRes.url ?? urlObj.toString(),
          headers: proxyRes.headers ?? {},
          bodyText: proxyRes.bodyText,
        })
        return
      }

      const controller = new AbortController()
      this.activeAbortControllers.add(controller)
      const timer = setTimeout(() => {
        controller.abort(new Error(`timeout after ${timeoutMs}ms`))
      }, timeoutMs)

      try {
        const response = await fetch(urlObj.toString(), {
          method,
          headers,
          ...(bodyStr !== undefined ? { body: bodyStr } : {}),
          signal: controller.signal,
        })
        const bodyText = await readResponseTextBounded(response)
        const respHeaders: Record<string, string> = {}
        response.headers?.forEach?.((val, key) => {
          respHeaders[key] = val
        })
        this.sendRpcReply(scriptId, rpcId, true, {
          ok: response.ok,
          status: response.status,
          statusText: response.statusText ?? "",
          url: response.url || urlObj.toString(),
          headers: respHeaders,
          bodyText,
        })
      } finally {
        clearTimeout(timer)
        this.activeAbortControllers.delete(controller)
      }
    } catch (err) {
      this.sendRpcReply(scriptId, rpcId, false, undefined, formatCorsHintError(err))
    } finally {
      this.inFlightFetches = Math.max(0, this.inFlightFetches - 1)
    }
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.windowMessageListener && typeof window !== "undefined") {
      window.removeEventListener("message", this.windowMessageListener)
      this.windowMessageListener = null
    }
    for (const controller of this.activeAbortControllers) {
      try {
        controller.abort()
      } catch {
        // ignore abort error
      }
    }
    this.activeAbortControllers.clear()
    this.watchedPathsByTarget.clear()
    this.watchedKeysByScript.clear()
    this.watchedOptionValues.clear()
    this.eventSubscribers.clear()
    this.iframeSubscribers.clear()
    this.iframeTargetsByScript.clear()
    this.scriptMetaMap.clear()
    this.replySources.clear()
  }
}
