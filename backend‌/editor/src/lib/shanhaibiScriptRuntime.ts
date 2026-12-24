/**
 * Pure-TypeScript ShanHaiBi WhaleTwin Secondary Development (`二次开发`) Script Runtime.
 *
 * ZERO React, shadcn, or static kit JSON imports (100% publish-bundle & SSR safe).
 * Implements official ShanHaiBi `v4.7.14` WhaleTwin script APIs:
 * - `Extension` base class & lifecycle (`created`, `mounted`, `ready`, `update`, `destroy`,
 *   `enabled`, `onEnable`, `onDisable`, `onPropertyChanged`, `element`, `project`, `iframe`)
 * - `Project` class (`name`, `getVariable`, `setVariable`)
 * - `Element` class (`name`, `getOption`, `setOption` + `"option-changed"`, `readData`,
 *   `readDataAsync` [`"row" | "column" | "object"` + `callbackOnDataChanged`], `applySelection`,
 *   `withdrawSelection`, `applyLinkage`, `withdrawLinkage`, `addEventListener`,
 *   `removeEventListener`, `emit`, `isEmpty`, `whenMounted`, `getMountedInstance`,
 *   `getExtensionInstances`, `getExtensionInstance`, `getChildren`, `getParent`,
 *   3D dynamic `clone(name)` & safe `remove()`)
 * - `Paths.equals` & Custom Property Descriptors (`Element.empty`, `ElementArray.empty`,
 *   `Decimal`, `Vector`, `Select`, `Color`, `Paragraph`, `Font`, `File`, `Field`)
 */

import {
  isInternalTwinMetaNodeId,
  type TwinSceneDocumentFields,
  type TwinSceneNode,
  type TwinVector3,
} from "@/lib/twinSceneTypes"

export type ScriptOptionPath = string | readonly (string | number)[]
export type ScriptDataFormat = "row" | "column" | "object"

export interface ReadDataOptions {
  dataFormat?: ScriptDataFormat
  callbackOnDataChanged?: boolean
}

export function normalizeOptionPath(path?: ScriptOptionPath): string[] {
  if (path === undefined || path === null) return []
  if (typeof path === "string") {
    const trimmed = path.trim()
    return trimmed ? trimmed.split(".").filter(Boolean) : []
  }
  return path.map((seg) => String(seg)).filter((seg) => seg.length > 0)
}

export const Paths = {
  equals(a?: ScriptOptionPath | null, b?: ScriptOptionPath | null): boolean {
    if (!a || !b) return false
    const pa = normalizeOptionPath(a)
    const pb = normalizeOptionPath(b)
    if (pa.length !== pb.length) return false
    for (let i = 0; i < pa.length; i += 1) {
      if (pa[i] !== pb[i]) return false
    }
    return true
  },
  overlaps(watched: readonly string[], changed: readonly string[]): boolean {
    if (watched.length === 0 || changed.length === 0) return true
    const minLen = Math.min(watched.length, changed.length)
    for (let i = 0; i < minLen; i += 1) {
      if (watched[i] !== changed[i]) return false
    }
    return true
  },
}

/* ============================================================================
 * Custom Property Descriptors & Static Inspector Extraction
 * ========================================================================== */

export type CustomPropDescriptorKind =
  | "element"
  | "elementArray"
  | "decimal"
  | "vector"
  | "select"
  | "color"
  | "paragraph"
  | "font"
  | "file"
  | "field"
  | "number"
  | "string"
  | "boolean"

export interface ExtractedCustomPropDef {
  name: string
  label: string
  kind: CustomPropDescriptorKind
  defaultValue: unknown
  min?: number
  max?: number
  step?: number
  options?: Array<{ label: string; value: string | number }>
  accept?: string
  unit?: string
  valueType?: "int" | "float"
  showInput?: boolean
  inputWidth?: number
  generics?: Array<{ key: string; label?: string; type?: string }>
  hideGeneric?: boolean
  isMultiple?: boolean
  rows?: number
  format?: string
  minFields?: number
  maxFields?: number
  readonly?: boolean
}

export type BoundFieldRef =
  | string
  | {
      field: string
      sourceId?: string
      tableId?: string
      label?: string
    }

export function normalizeBoundFieldList(
  raw: unknown,
): Array<{ field: string; sourceId?: string; tableId?: string }> {
  const out: Array<{ field: string; sourceId?: string; tableId?: string }> = []
  const seen = new Set<string>()
  const pushItem = (fieldRaw: string, sourceId?: string, tableId?: string) => {
    const field = fieldRaw.trim()
    if (!field) return
    const key = `${sourceId ?? ""}\0${tableId ?? ""}\0${field}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      field,
      ...(sourceId ? { sourceId } : {}),
      ...(tableId ? { tableId } : {}),
    })
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") {
        pushItem(item)
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>
        const f =
          typeof rec.field === "string"
            ? rec.field
            : typeof rec.token === "string"
              ? rec.token
              : typeof rec.name === "string"
                ? rec.name
                : ""
        const sourceId = typeof rec.sourceId === "string" && rec.sourceId ? rec.sourceId : undefined
        const tableId = typeof rec.tableId === "string" && rec.tableId ? rec.tableId : undefined
        if (f) pushItem(f, sourceId, tableId)
      }
    }
    return out
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (!trimmed) return out
    if (trimmed.includes(",")) {
      for (const seg of trimmed.split(",")) pushItem(seg)
    } else {
      pushItem(trimmed)
    }
    return out
  }
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>
    const f =
      typeof rec.field === "string"
        ? rec.field
        : typeof rec.token === "string"
          ? rec.token
          : typeof rec.name === "string"
            ? rec.name
            : ""
    if (f) {
      pushItem(
        f,
        typeof rec.sourceId === "string" ? rec.sourceId : undefined,
        typeof rec.tableId === "string" ? rec.tableId : undefined,
      )
    }
  }
  return out
}

export interface LinkageConditionItem {
  name: string
  value: unknown
}

export function normalizeLinkageConditions(input: unknown): LinkageConditionItem[] {
  if (!input) return []
  if (Array.isArray(input)) {
    const out: LinkageConditionItem[] = []
    for (const item of input) {
      if (!item || typeof item !== "object") continue
      const rec = item as Record<string, unknown>
      if (typeof rec.name === "string" && rec.name.trim()) {
        out.push({ name: rec.name.trim(), value: rec.value })
      } else {
        for (const [k, v] of Object.entries(rec)) {
          if (k.trim()) out.push({ name: k.trim(), value: v })
        }
      }
    }
    return out
  }
  if (typeof input === "object") {
    const rec = input as Record<string, unknown>
    if (typeof rec.name === "string" && rec.name.trim() && "value" in rec) {
      return [{ name: rec.name.trim(), value: rec.value }]
    }
    return Object.entries(rec)
      .filter(([k]) => k.trim().length > 0)
      .map(([k, v]) => ({ name: k.trim(), value: v }))
  }
  return []
}

export interface ShanhaibiCustomDescriptor<T = unknown> {
  readonly __isShanhaibiDescriptor: true
  readonly descriptorKind: CustomPropDescriptorKind
  readonly defaultValue: T
  readonly options?: Record<string, unknown>
}

function makeDescriptor<T>(
  descriptorKind: CustomPropDescriptorKind,
  defaultValue: T,
  options?: Record<string, unknown>,
): ShanhaibiCustomDescriptor<T> {
  return {
    __isShanhaibiDescriptor: true,
    descriptorKind,
    defaultValue,
    ...(options ? { options } : {}),
  }
}

export function isShanhaibiCustomDescriptor(val: unknown): val is ShanhaibiCustomDescriptor {
  return Boolean(
    val &&
      typeof val === "object" &&
      (val as { __isShanhaibiDescriptor?: unknown }).__isShanhaibiDescriptor === true,
  )
}

export interface ShanhaibiFileHandle {
  readonly __isShanhaibiFileHandle: true
  value: string
  readonly relativePath: string
  readAsText: () => Promise<string>
  readAsJson: <T = unknown>() => Promise<T>
  readAsArrayBuffer: () => Promise<ArrayBuffer>
  readAsBlob: () => Promise<Blob>
}

function decodeDataUriBytes(dataUri: string): { mime: string; bytes: Uint8Array } | null {
  const match = /^data:([^,]*),(.*)$/is.exec(dataUri)
  if (!match) return null
  const header = match[1] ?? ""
  const body = match[2] ?? ""
  const isBase64 = /;base64$/i.test(header)
  const mime = header.split(";")[0]?.trim() || "application/octet-stream"
  if (isBase64) {
    if (typeof atob === "function") {
      const bin = atob(body)
      const out = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i)
      }
      return { mime, bytes: out }
    }
  }
  const decoded = decodeURIComponent(body)
  return { mime, bytes: new TextEncoder().encode(decoded) }
}

export function createShanhaibiFileHandle(rawUrl = ""): ShanhaibiFileHandle {
  const getCleanUrl = () => (typeof handle.value === "string" ? handle.value.trim() : "")
  const handle: ShanhaibiFileHandle = {
    __isShanhaibiFileHandle: true,
    value: rawUrl,
    get relativePath() {
      const u = getCleanUrl()
      if (!u || /^data:/i.test(u)) return ""
      try {
        if (/^https?:\/\//i.test(u)) {
          return new URL(u).pathname
        }
      } catch {
        // ignore invalid url
      }
      return u.split(/[?#]/)[0] ?? u
    },
    async readAsArrayBuffer(): Promise<ArrayBuffer> {
      const u = getCleanUrl()
      if (!u) return new ArrayBuffer(0)
      if (/^data:/i.test(u)) {
        const parsed = decodeDataUriBytes(u)
        if (!parsed) return new ArrayBuffer(0)
        return parsed.bytes.buffer.slice(
          parsed.bytes.byteOffset,
          parsed.bytes.byteOffset + parsed.bytes.byteLength,
        ) as ArrayBuffer
      }
      if (typeof fetch === "function") {
        const res = await fetch(u)
        if (!res.ok) {
          throw new Error(`Failed to read file '${u}' (HTTP ${res.status})`)
        }
        return await res.arrayBuffer()
      }
      return new ArrayBuffer(0)
    },
    async readAsText(): Promise<string> {
      const buf = await handle.readAsArrayBuffer()
      return new TextDecoder().decode(buf)
    },
    async readAsJson<T = unknown>(): Promise<T> {
      const text = await handle.readAsText()
      return JSON.parse(text) as T
    },
    async readAsBlob(): Promise<Blob> {
      const u = getCleanUrl()
      if (/^data:/i.test(u)) {
        const parsed = decodeDataUriBytes(u)
        const bytes = parsed?.bytes ?? new Uint8Array(0)
        const slice = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer
        return new Blob([slice], {
          type: parsed?.mime ?? "application/octet-stream",
        })
      }
      const buf = await handle.readAsArrayBuffer()
      return new Blob([buf])
    },
  }
  return handle
}

export interface ShanhaibiIframeMessageEvent {
  data: unknown
  origin: string
  source: { postMessage: (message: unknown, targetOrigin?: string) => void } | null
}

export interface ShanhaibiIframeHandle {
  readonly __isShanhaibiIframeHandle: true
  readonly element: HTMLIFrameElement | null
  onMessage: (listener: (ev: ShanhaibiIframeMessageEvent) => void) => () => void
  offMessage: (listener?: (ev: ShanhaibiIframeMessageEvent) => void) => void
  postMessage: (data: unknown, targetOrigin?: string) => void
  dispatchMessage: (ev: ShanhaibiIframeMessageEvent) => number
}

export function isShanhaibiIframeHandle(val: unknown): val is ShanhaibiIframeHandle {
  return Boolean(
    val &&
      typeof val === "object" &&
      (val as { __isShanhaibiIframeHandle?: unknown }).__isShanhaibiIframeHandle === true,
  )
}

export function createShanhaibiIframeHandle(
  iframeOrGetter?: HTMLIFrameElement | (() => HTMLIFrameElement | null) | null,
  options?: {
    onOutboundPostMessage?: (data: unknown, targetOrigin: string) => void
  },
): ShanhaibiIframeHandle {
  const listeners = new Set<(ev: ShanhaibiIframeMessageEvent) => void>()
  let domListenerAttached = false

  const getIframeElement = (): HTMLIFrameElement | null => {
    if (typeof iframeOrGetter === "function") return iframeOrGetter() ?? null
    return iframeOrGetter ?? null
  }

  const onWindowMessage = (rawEv: MessageEvent) => {
    const el = getIframeElement()
    if (!el || !el.contentWindow || rawEv.source !== el.contentWindow) return
    const safeOrigin = rawEv.origin && rawEv.origin !== "null" ? rawEv.origin : "*"
    const wrappedSource = rawEv.source
      ? {
          postMessage(msg: unknown, targetOrigin = safeOrigin) {
            ;(rawEv.source as WindowProxy).postMessage(msg, targetOrigin)
          },
        }
      : null
    handle.dispatchMessage({
      data: rawEv.data,
      origin: rawEv.origin ?? "",
      source: wrappedSource,
    })
  }

  const syncDomListener = () => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return
    if (listeners.size > 0 && !domListenerAttached) {
      window.addEventListener("message", onWindowMessage)
      domListenerAttached = true
    } else if (listeners.size === 0 && domListenerAttached) {
      window.removeEventListener("message", onWindowMessage)
      domListenerAttached = false
    }
  }

  const handle: ShanhaibiIframeHandle = {
    __isShanhaibiIframeHandle: true,
    get element() {
      return getIframeElement()
    },
    onMessage(listener) {
      if (typeof listener !== "function") return () => {}
      listeners.add(listener)
      syncDomListener()
      return () => {
        listeners.delete(listener)
        syncDomListener()
      }
    },
    offMessage(listener) {
      if (listener) listeners.delete(listener)
      else listeners.clear()
      syncDomListener()
    },
    postMessage(data, targetOrigin = "*") {
      const el = getIframeElement()
      if (el?.contentWindow && typeof el.contentWindow.postMessage === "function") {
        el.contentWindow.postMessage(data, targetOrigin)
      }
      options?.onOutboundPostMessage?.(data, targetOrigin)
    },
    dispatchMessage(ev) {
      let count = 0
      for (const fn of Array.from(listeners)) {
        try {
          fn(ev)
          count += 1
        } catch {
          // isolate user script listener errors
        }
      }
      return count
    },
  }
  return handle
}

export function ensureShanhaibiIframeHandle(
  raw?: HTMLIFrameElement | ShanhaibiIframeHandle | (() => HTMLIFrameElement | null) | null,
): ShanhaibiIframeHandle {
  if (isShanhaibiIframeHandle(raw)) return raw
  return createShanhaibiIframeHandle(raw ?? null)
}

export interface ShanhaibiFieldHandle {
  readonly __isShanhaibiFieldHandle: true
  column: string
  columns: string[]
  readData: (
    callback: (data: unknown) => void,
    options?: ReadDataOptions,
  ) => () => void
  readDataAsync: (options?: ReadDataOptions) => Promise<unknown[]>
}

export function createShanhaibiFieldHandle(
  initialColumn: string | readonly string[],
  hostElementGetter: () => ShanhaibiElementHandle | null,
  rowsResolver?: (cols: readonly string[]) => Record<string, unknown>[],
): ShanhaibiFieldHandle {
  let boundColumns: string[] = Array.isArray(initialColumn)
    ? initialColumn.map((c) => String(c).trim()).filter(Boolean)
    : typeof initialColumn === "string" && initialColumn.trim()
      ? [initialColumn.trim()]
      : []

  const resolveFormatted = (options?: ReadDataOptions): unknown[] => {
    const el = hostElementGetter()
    const rawRows = rowsResolver
      ? rowsResolver(boundColumns)
      : el
        ? el.getFullData()
        : []
    const cols =
      boundColumns.length > 0
        ? boundColumns
        : rawRows.length > 0
          ? Object.keys(rawRows[0] ?? {}).slice(0, 1)
          : []
    if (cols.length === 0) return []
    const formatted = formatDatasetRows(rawRows, options?.dataFormat ?? "row", cols)
    return Array.isArray(formatted) ? formatted : []
  }

  const handle: ShanhaibiFieldHandle = {
    __isShanhaibiFieldHandle: true,
    get column() {
      return boundColumns[0] ?? ""
    },
    set column(val: string) {
      const clean = typeof val === "string" ? val.trim() : ""
      boundColumns = clean ? [clean] : []
    },
    get columns() {
      return [...boundColumns]
    },
    set columns(cols: string[]) {
      boundColumns = Array.isArray(cols)
        ? cols.map((c) => String(c).trim()).filter(Boolean)
        : []
    },
    readData(callback, options) {
      const deliver = () => callback(resolveFormatted(options))
      deliver()
      const el = hostElementGetter()
      if (el && options?.callbackOnDataChanged) {
        const onChanged = () => deliver()
        el.addEventListener("data-changed", onChanged)
        return () => el.removeEventListener("data-changed", onChanged)
      }
      return () => {}
    },
    async readDataAsync(options?: ReadDataOptions): Promise<unknown[]> {
      return resolveFormatted(options)
    },
  }
  Object.defineProperty(handle, "__hostElementGetter", {
    value: hostElementGetter,
    enumerable: false,
  })
  Object.defineProperty(handle, "__rowsResolver", {
    value: rowsResolver,
    enumerable: false,
  })
  return handle
}

const decimalFn = (
  value = 0,
  options?: {
    min?: number
    max?: number
    step?: number
    slider?: boolean
    label?: string
    unit?: string
    type?: "int" | "float"
    showInput?: boolean
    inputWidth?: number
  },
) => makeDescriptor("decimal", Number.isFinite(value) ? value : 0, options)
export const Decimal = Object.assign(decimalFn, { default: decimalFn })

const vectorFn = (
  value: number[] = [0, 0, 0],
  options?: {
    min?: number
    max?: number
    step?: number
    labels?: string[]
    label?: string
    generics?: Array<{ key: string; label?: string; type?: string }>
    unit?: string
    hideGeneric?: boolean
  },
) => {
  const clean = Array.isArray(value) ? value.map((n) => (Number.isFinite(n) ? Number(n) : 0)) : [0, 0, 0]
  return makeDescriptor("vector", clean, options)
}
export const Vector = Object.assign(vectorFn, { default: vectorFn })

const selectFn = (
  value: string | number | Array<string | number> = "",
  options?: {
    items?: Array<{ label: string; value: string | number } | string | number>
    options?: Array<{ label: string; value: string | number } | string | number>
    selectChoices?: Array<{ label: string; value: string | number } | string | number>
    isMultiple?: boolean
    label?: string
  },
) => makeDescriptor("select", value, options as Record<string, unknown> | undefined)
export const Select = Object.assign(selectFn, { default: selectFn })

const colorFn = (value = "#38bdf8", options?: { label?: string }) =>
  makeDescriptor("color", typeof value === "string" ? value : "#38bdf8", options)
export const Color = Object.assign(colorFn, { default: colorFn })

const paragraphFn = (
  value = "",
  options?: { rows?: number; placeholder?: string; label?: string },
) => makeDescriptor("paragraph", typeof value === "string" ? value : "", options)
export const Paragraph = Object.assign(paragraphFn, { default: paragraphFn })

const fontFn = (
  value:
    | {
        family?: string
        size?: number
        color?: string
        bold?: boolean
        italic?: boolean
        underline?: boolean
        "line-through"?: boolean
      }
    | string = { family: "", size: 12, color: "#fff", bold: false, italic: false },
  options?: { label?: string; bold?: boolean; italic?: boolean; underline?: boolean; "line-through"?: boolean },
) => makeDescriptor("font", value, options)
export const Font = Object.assign(fontFn, { default: fontFn })

const fileFn = (
  value: string | string[] = "",
  options?: { accept?: string; format?: string; isMultiple?: boolean; label?: string },
) => makeDescriptor("file", Array.isArray(value) ? value : typeof value === "string" ? value : "", options)
export const File = Object.assign(fileFn, { default: fileFn })

const fieldFn = (options?: { column?: string; minFields?: number; maxFields?: number; label?: string }) =>
  makeDescriptor("field", options?.column ?? "", options)

function readMergedFieldsSync(
  fieldOrFields: ShanhaibiFieldHandle | readonly ShanhaibiFieldHandle[] | null | undefined,
  options?: ReadDataOptions,
): unknown[] {
  const fields = Array.isArray(fieldOrFields)
    ? fieldOrFields.filter((f): f is ShanhaibiFieldHandle => Boolean(f && typeof f === "object"))
    : fieldOrFields
      ? [fieldOrFields as ShanhaibiFieldHandle]
      : []
  if (fields.length === 0) return []
  if (fields.length === 1) {
    let result: unknown[] = []
    fields[0]!.readData((d) => {
      result = Array.isArray(d) ? d : []
    }, { ...options, callbackOnDataChanged: false })
    return result
  }
  const mergedCols: string[] = []
  let rows: Record<string, unknown>[] = []
  for (const f of fields) {
    const fCols = Array.isArray(f.columns) && f.columns.length > 0 ? f.columns : f.column ? [f.column] : []
    for (const col of fCols) {
      if (!mergedCols.includes(col)) mergedCols.push(col)
    }
    if (rows.length === 0) {
      const resolver = (f as unknown as { __rowsResolver?: (c: readonly string[]) => Record<string, unknown>[] })
        .__rowsResolver
      const hostGetter = (f as unknown as { __hostElementGetter?: () => ShanhaibiElementHandle | null })
        .__hostElementGetter
      if (typeof resolver === "function") {
        rows = resolver(mergedCols)
      } else {
        rows = hostGetter?.()?.getFullData() ?? []
      }
    }
  }
  if (mergedCols.length === 0) return []
  const formatted = formatDatasetRows(rows, options?.dataFormat ?? "row", mergedCols)
  return Array.isArray(formatted) ? formatted : []
}

export const Field = Object.assign(fieldFn, {
  default: fieldFn,
  readData(
    field: ShanhaibiFieldHandle | readonly ShanhaibiFieldHandle[] | null | undefined,
    callback: (values: unknown[]) => void,
    options?: ReadDataOptions,
  ) {
    const fields = Array.isArray(field)
      ? field.filter((f): f is ShanhaibiFieldHandle => Boolean(f && typeof f === "object"))
      : field
        ? [field as ShanhaibiFieldHandle]
        : []
    if (fields.length === 0) {
      callback([])
      return () => {}
    }
    if (fields.length === 1) {
      return fields[0]!.readData((data) => callback(Array.isArray(data) ? data : []), options)
    }
    const deliver = () => callback(readMergedFieldsSync(fields, options))
    deliver()
    if (options?.callbackOnDataChanged) {
      const unsubs: Array<() => void> = []
      const seenHosts = new Set<ShanhaibiElementHandle>()
      for (const f of fields) {
        const hostGetter = (f as unknown as { __hostElementGetter?: () => ShanhaibiElementHandle | null })
          .__hostElementGetter
        const el = hostGetter?.() ?? null
        if (el && !seenHosts.has(el)) {
          seenHosts.add(el)
          const onChanged = () => deliver()
          el.addEventListener("data-changed", onChanged)
          unsubs.push(() => el.removeEventListener("data-changed", onChanged))
        }
      }
      return () => {
        for (const fn of unsubs) fn()
      }
    }
    return () => {}
  },
  async readDataAsync(
    field: ShanhaibiFieldHandle | readonly ShanhaibiFieldHandle[] | null | undefined,
    options?: ReadDataOptions,
  ): Promise<unknown[]> {
    return readMergedFieldsSync(field, options)
  },
})

export interface ShanhaibiElementArrayHandle extends Array<ShanhaibiElementHandle> {
  readonly __isElementArrayHandle: true
  bindTargets: (targetIds: readonly string[]) => void
}

export function createElementArrayConstructor(
  resolveElementByTarget: (targetId: string) => ShanhaibiElementHandle,
) {
  return {
    empty(initialTargetIds?: readonly string[]): ShanhaibiElementArrayHandle {
      const arr = [] as unknown as ShanhaibiElementArrayHandle
      Object.defineProperty(arr, "__isElementArrayHandle", {
        value: true,
        enumerable: false,
      })
      Object.defineProperty(arr, "bindTargets", {
        value(targetIds: readonly string[]) {
          arr.splice(0, arr.length)
          for (const rawId of targetIds) {
            const trimmed = typeof rawId === "string" ? rawId.trim() : ""
            if (!trimmed) continue
            arr.push(resolveElementByTarget(trimmed))
          }
        },
        enumerable: false,
      })
      if (Array.isArray(initialTargetIds) && initialTargetIds.length > 0) {
        arr.bindTargets(initialTargetIds)
      }
      return arr
    },
  }
}

export const SCRIPT_DESCRIPTOR_GLOBALS = {
  Paths,
  Decimal,
  Vector,
  Select,
  Color,
  Paragraph,
  Font,
  File,
  Field,
} as const

const RESERVED_METHOD_NAMES = new Set([
  "constructor",
  "created",
  "mounted",
  "ready",
  "update",
  "destroy",
  "onEnable",
  "onDisable",
  "onPropertyChanged",
  "on_enable",
  "on_disable",
  "on_property_changed",
  "on_init",
  "on_tick",
  "on_telemetry",
  "on_event",
  "on_destroy",
  "init",
  "onMount",
  "onReady",
  "onUpdate",
  "onDestroy",
  "onUnmount",
  "onEvent",
  "element",
  "project",
  "iframe",
  "enabled",
  "props",
])

function stripQuotedString(raw: string): string | null {
  const s = raw.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1)
  }
  return null
}

function splitTopLevelComma(src: string): string[] {
  const parts: string[] = []
  let depthParen = 0
  let depthBrace = 0
  let depthBracket = 0
  let inQuote: string | null = null
  let start = 0
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!
    if (inQuote) {
      if (ch === "\\") {
        i += 1
        continue
      }
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch
      continue
    }
    if (ch === "(") depthParen += 1
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1)
    else if (ch === "{") depthBrace += 1
    else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1)
    else if (ch === "[") depthBracket += 1
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1)
    else if (ch === "," && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      parts.push(src.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = src.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

function findMatchingDelimiter(src: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 0
  let inQuote: string | null = null
  for (let i = openIdx; i < src.length; i += 1) {
    const ch = src[i]!
    if (inQuote) {
      if (ch === "\\") {
        i += 1
        continue
      }
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch
      continue
    }
    if (ch === openCh) depth += 1
    else if (ch === closeCh) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function parseDescriptorFromCall(
  name: string,
  ctorName: string,
  argsSrc: string,
  readonly?: boolean,
): ExtractedCustomPropDef | null {
  const args = splitTopLevelComma(argsSrc)
  const sep = "="
  const braceArgs = args.filter((a) => a.startsWith("{") && a.endsWith("}"))
  const optsBlock =
    braceArgs.length >= 2
      ? braceArgs[braceArgs.length - 1]!
      : (braceArgs[0] ?? argsSrc)

  const parseNumOpt = (optKey: string): number | undefined => {
    const m = new RegExp(`\\b${optKey}\\s*${sep}\\s*([+-]?\\d+(?:\\.\\d+)?)`).exec(optsBlock)
    return m ? Number(m[1]) : undefined
  }
  const parseStrOpt = (optKey: string): string | undefined => {
    const m = new RegExp(`\\b${optKey}\\s*${sep}\\s*(?:"([^"]*)"|'([^']*)')`).exec(optsBlock)
    return m ? (m[1] ?? m[2] ?? "") : undefined
  }
  const parseBoolOpt = (optKey: string): boolean | undefined => {
    const m = new RegExp(`\\b${optKey}\\s*${sep}\\s*(true|false)\\b`).exec(optsBlock)
    return m ? m[1] === "true" : undefined
  }

  const label = parseStrOpt("label") || name
  const roFlag = readonly ? { readonly: true } : {}

  switch (ctorName) {
    case "Element":
      return { name, label, kind: "element", defaultValue: "", ...roFlag }
    case "ElementArray":
      return { name, label, kind: "elementArray", defaultValue: [], ...roFlag }
    case "Decimal": {
      const firstNum = args[0] && /^[+-]?\d+(?:\.\d+)?$/.test(args[0]) ? Number(args[0]) : 0
      const unit = parseStrOpt("unit")
      const rawType = parseStrOpt("valueType") ?? parseStrOpt("type")
      const valueType = rawType === "int" || rawType === "float" ? rawType : undefined
      const showInput = parseBoolOpt("showInput")
      const inputWidth = parseNumOpt("inputWidth")
      return {
        name,
        label,
        kind: "decimal",
        defaultValue: firstNum,
        min: parseNumOpt("min"),
        max: parseNumOpt("max"),
        step: parseNumOpt("step"),
        ...(unit ? { unit } : {}),
        ...(valueType ? { valueType } : {}),
        ...(showInput !== undefined ? { showInput } : {}),
        ...(inputWidth !== undefined ? { inputWidth } : {}),
        ...roFlag,
      }
    }
    case "Vector": {
      const firstArg = args[0] ?? ""
      const innerMatch = /^\{([\s\S]*)\}$/.exec(firstArg)
      const vec = innerMatch
        ? innerMatch[1]!
            .split(",")
            .map((s) => Number(s.trim()))
            .filter((n) => Number.isFinite(n))
        : [0, 0, 0]
      const generics: Array<{ key: string; label?: string; type?: string }> = []
      const genMatch = new RegExp(
        `\\bgenerics\\s*${sep}\\s*(?:\\[|\\{)([\\s\\S]*?)(?:\\]|\\})`,
      ).exec(optsBlock)
      if (genMatch) {
        const entryRe = /\{([^}]*)\}/g
        let gm: RegExpExecArray | null
        while ((gm = entryRe.exec(genMatch[1]!)) !== null) {
          const body = gm[1]!
          const km = new RegExp(`\\bkey\\s*${sep}\\s*["']([^"']+)["']`).exec(body)
          const lm = new RegExp(`\\blabel\\s*${sep}\\s*["']([^"']+)["']`).exec(body)
          const tm = new RegExp(`\\btype\\s*${sep}\\s*["']([^"']+)["']`).exec(body)
          if (km?.[1]) {
            generics.push({
              key: km[1],
              ...(lm?.[1] ? { label: lm[1] } : {}),
              ...(tm?.[1] ? { type: tm[1] } : {}),
            })
          }
        }
      }
      const unit = parseStrOpt("unit")
      const hideGeneric = parseBoolOpt("hideGeneric")
      return {
        name,
        label,
        kind: "vector",
        defaultValue: vec.length > 0 ? vec : [0, 0, 0],
        min: parseNumOpt("min"),
        max: parseNumOpt("max"),
        step: parseNumOpt("step"),
        ...(generics.length > 0 ? { generics } : {}),
        ...(unit ? { unit } : {}),
        ...(hideGeneric !== undefined ? { hideGeneric } : {}),
        ...roFlag,
      }
    }
    case "Select": {
      const firstArg = args[0] ?? ""
      let defaultVal: string | number | Array<string | number> = ""
      const strVal = stripQuotedString(firstArg)
      if (strVal !== null) defaultVal = strVal
      else if (/^[+-]?\d+(?:\.\d+)?$/.test(firstArg)) defaultVal = Number(firstArg)
      else if (firstArg.startsWith("{") && !firstArg.includes("=")) {
        const inner = firstArg.slice(1, -1)
        defaultVal = splitTopLevelComma(inner)
          .map((item) => {
            const q = stripQuotedString(item)
            if (q !== null) return q
            const n = Number(item)
            return Number.isFinite(n) ? n : item
          })
          .filter((x) => x !== "")
      }
      const options: Array<{ label: string; value: string | number }> = []
      const optPairRe =
        /\{\s*(?:label\s*=\s*["']([^"']+)["']\s*,\s*value\s*=\s*(?:["']([^"']*)["']|([+-]?\d+(?:\.\d+)?))|value\s*=\s*(?:["']([^"']*)["']|([+-]?\d+(?:\.\d+)?))\s*,\s*label\s*=\s*["']([^"']+)["'])\s*,?\s*\}/g
      let pm: RegExpExecArray | null
      while ((pm = optPairRe.exec(optsBlock)) !== null) {
        const optLabel = pm[1] ?? pm[6] ?? ""
        const optValStr = pm[2] ?? pm[4]
        const optValNum = pm[3] ?? pm[5]
        if (optLabel) {
          options.push({
            label: optLabel,
            value: optValStr !== undefined ? optValStr : Number(optValNum),
          })
        }
      }
      if (options.length === 0) {
        const listKeyMatch = /\b(?:selectChoices|options|items)\s*=\s*\{/.exec(optsBlock)
        if (listKeyMatch) {
          const openIdx = optsBlock.indexOf("{", listKeyMatch.index)
          const closeIdx = findMatchingDelimiter(optsBlock, openIdx, "{", "}")
          if (closeIdx > openIdx) {
            const inner = optsBlock.slice(openIdx + 1, closeIdx)
            for (const rawItem of splitTopLevelComma(inner)) {
              const q = stripQuotedString(rawItem)
              if (q !== null && q.length > 0) {
                options.push({ label: q, value: q })
              } else if (/^[+-]?\d+(?:\.\d+)?$/.test(rawItem)) {
                const n = Number(rawItem)
                options.push({ label: String(n), value: n })
              }
            }
          }
        }
      }
      const isMultiple = parseBoolOpt("isMultiple") ?? Array.isArray(defaultVal)
      return {
        name,
        label,
        kind: "select",
        defaultValue: defaultVal,
        ...(options.length > 0 ? { options } : {}),
        ...(isMultiple ? { isMultiple: true } : {}),
        ...roFlag,
      }
    }
    case "Color": {
      const cVal = stripQuotedString(args[0] ?? "") || "#38bdf8"
      return { name, label, kind: "color", defaultValue: cVal, ...roFlag }
    }
    case "Paragraph": {
      const pVal = stripQuotedString(args[0] ?? "") ?? ""
      const rows = parseNumOpt("rows")
      return {
        name,
        label,
        kind: "paragraph",
        defaultValue: pVal,
        ...(rows !== undefined ? { rows } : {}),
        ...roFlag,
      }
    }
    case "Font": {
      const firstArg = args[0] ?? ""
      const fontDefault: Record<string, unknown> = {
        family: "",
        size: 12,
        color: "#ffffff",
        bold: false,
        italic: false,
        underline: false,
        "line-through": false,
      }
      if (firstArg.startsWith("{") && firstArg.endsWith("}")) {
        const famM = new RegExp(`\\bfamily\\s*${sep}\\s*["']([^"']*)["']`).exec(firstArg)
        const szM = new RegExp(`\\bsize\\s*${sep}\\s*(\\d+(?:\\.\\d+)?)`).exec(firstArg)
        const colM = new RegExp(`\\bcolor\\s*${sep}\\s*["']([^"']+)["']`).exec(firstArg)
        const boldM = new RegExp(`\\bbold\\s*${sep}\\s*(true|false)`).exec(firstArg)
        const italicM = new RegExp(`\\bitalic\\s*${sep}\\s*(true|false)`).exec(firstArg)
        const underM = new RegExp(`\\bunderline\\s*${sep}\\s*(true|false)`).exec(firstArg)
        const strikeM = new RegExp(`["']line-through["']\\s*${sep}\\s*(true|false)`).exec(firstArg)
        if (famM) fontDefault.family = famM[1]
        if (szM) fontDefault.size = Number(szM[1])
        if (colM) fontDefault.color = colM[1]
        if (boldM) fontDefault.bold = boldM[1] === "true"
        if (italicM) fontDefault.italic = italicM[1] === "true"
        if (underM) fontDefault.underline = underM[1] === "true"
        if (strikeM) fontDefault["line-through"] = strikeM[1] === "true"
      }
      return {
        name,
        label,
        kind: "font",
        defaultValue: fontDefault,
        ...roFlag,
      }
    }
    case "File": {
      const firstArg = args[0] ?? ""
      const strVal = stripQuotedString(firstArg)
      const arrMatch = /^\{([\s\S]*)\}$/.exec(firstArg)
      const isArr = Boolean(arrMatch && !firstArg.includes("="))
      const defaultVal = isArr
        ? splitTopLevelComma(arrMatch![1]!)
            .map((s) => stripQuotedString(s) ?? "")
            .filter(Boolean)
        : (strVal ?? "")
      const format = parseStrOpt("format") ?? parseStrOpt("accept")
      const isMultiple = isArr || parseBoolOpt("isMultiple") === true
      return {
        name,
        label,
        kind: "file",
        defaultValue: defaultVal,
        ...(format ? { accept: format, format } : {}),
        ...(isMultiple ? { isMultiple: true } : {}),
        ...roFlag,
      }
    }
    case "Field": {
      const column = parseStrOpt("column") ?? ""
      const minFields = parseNumOpt("minFields")
      const maxFields = parseNumOpt("maxFields")
      return {
        name,
        label,
        kind: "field",
        defaultValue: column,
        ...(minFields !== undefined ? { minFields } : {}),
        ...(maxFields !== undefined ? { maxFields } : {}),
        ...roFlag,
      }
    }
  }
  return null
}

function stripLuaCommentsAndTrackReadonly(rawCode: string): {
  code: string
  readonlyHints: Set<string>
} {
  // Strip `--[[ ... ]]` block comments while preserving newlines, and `-- ...` line comments.
  // Record `-- @readonly` hints attached to the line immediately preceding a declaration.
  const withoutBlocks = rawCode.replace(/--\[\[[\s\S]*?\]\]/g, (m) => m.replace(/[^\n]/g, " "))
  const readonlyHints = new Set<string>()
  const lines = withoutBlocks.split(/\r?\n/)
  const outLines: string[] = []
  let pendingReadonly = false
  for (const rawLine of lines) {
    let inQuote: string | null = null
    let commentStart = -1
    for (let i = 0; i < rawLine.length; i += 1) {
      const ch = rawLine[i]!
      if (inQuote) {
        if (ch === "\\") {
          i += 1
          continue
        }
        if (ch === inQuote) inQuote = null
        continue
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch
        continue
      }
      if (ch === "-" && rawLine[i + 1] === "-") {
        commentStart = i
        break
      }
    }
    const codePart = commentStart >= 0 ? rawLine.slice(0, commentStart) : rawLine
    const commentPart = commentStart >= 0 ? rawLine.slice(commentStart + 2).trim() : ""
    const trimmedCode = codePart.trim()
    if (!trimmedCode) {
      if (commentPart.includes("@readonly")) {
        pendingReadonly = true
      }
      outLines.push("")
      continue
    }
    if (pendingReadonly || commentPart.includes("@readonly")) {
      const keyMatch = /^(?:[A-Za-z_][A-Za-z0-9_]*\.)?([A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*)\s*=/.exec(
        trimmedCode,
      )
      if (keyMatch?.[1]) readonlyHints.add(keyMatch[1])
    }
    pendingReadonly = false
    outLines.push(codePart)
  }
  return { code: outLines.join("\n"), readonlyHints }
}

function extractLuaCustomPropertyDefs(rawCode: string): ExtractedCustomPropDef[] {
  const defs: ExtractedCustomPropDef[] = []
  const seen = new Set<string>()
  const { code, readonlyHints } = stripLuaCommentsAndTrackReadonly(rawCode)

  const addDef = (def: ExtractedCustomPropDef) => {
    if (!def.name || RESERVED_METHOD_NAMES.has(def.name) || def.name.startsWith("_")) return
    if (seen.has(def.name)) return
    seen.add(def.name)
    defs.push(def)
  }

  // Detect getters `function M:get_foo()` / `function M.get_foo()` and setters `set_foo`
  const getterNames = new Set<string>()
  const setterNames = new Set<string>()
  const methodRe = /\bfunction\s+[A-Za-z_][A-Za-z0-9_]*[:.](get|set)_([A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*)\s*\(/g
  let mm: RegExpExecArray | null
  while ((mm = methodRe.exec(code)) !== null) {
    if (mm[1] === "get") getterNames.add(mm[2]!)
    else setterNames.add(mm[2]!)
  }
  const inlineGetterRe = /\b(get|set)_([A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*)\s*=\s*function\s*\(/g
  while ((mm = inlineGetterRe.exec(code)) !== null) {
    if (mm[1] === "get") getterNames.add(mm[2]!)
    else setterNames.add(mm[2]!)
  }

  // Determine returned table block(s): `Extension.extend({ ... })`, `return { ... }` or `local M = { ... } ... return M`
  const tableBodies: string[] = []
  const returnNameMatch =
    /\breturn\s+(?:Extension\.(?:extend|define|create)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)|([A-Za-z_][A-Za-z0-9_]*))\s*;?\s*$/.exec(
      code.trim(),
    )
  const moduleVar = returnNameMatch?.[1] ?? returnNameMatch?.[2]

  const extCallRe = /\bExtension\.(?:extend|define|create)\s*(?:\(\s*)?\{/g
  let extMatch: RegExpExecArray | null
  while ((extMatch = extCallRe.exec(code)) !== null) {
    const openIdx = code.indexOf("{", extMatch.index)
    const closeIdx = findMatchingDelimiter(code, openIdx, "{", "}")
    if (closeIdx > openIdx) {
      tableBodies.push(code.slice(openIdx + 1, closeIdx))
      extCallRe.lastIndex = closeIdx + 1
    }
  }

  const returnBraceMatch = /\breturn\s*\{/.exec(code)
  if (returnBraceMatch) {
    const openIdx = code.indexOf("{", returnBraceMatch.index)
    const closeIdx = findMatchingDelimiter(code, openIdx, "{", "}")
    if (closeIdx > openIdx) {
      tableBodies.push(code.slice(openIdx + 1, closeIdx))
    }
  }
  if (moduleVar) {
    const declRe = new RegExp(`\\blocal\\s+${moduleVar}\\s*=\\s*\\{`)
    const declMatch = declRe.exec(code)
    if (declMatch) {
      const openIdx = code.indexOf("{", declMatch.index)
      const closeIdx = findMatchingDelimiter(code, openIdx, "{", "}")
      if (closeIdx > openIdx) {
        tableBodies.push(code.slice(openIdx + 1, closeIdx))
      }
    }
  }

  const processAssignment = (name: string, rawRhs: string) => {
    const rhs = rawRhs.trim().replace(/[,;]\s*$/, "").trim()
    if (!rhs || /^function\s*\(/.test(rhs)) return
    const isReadonly = readonlyHints.has(name)
    if (/^Element\.empty\s*\(/.test(rhs)) {
      const openIdx = rhs.indexOf("(")
      const closeIdx = findMatchingDelimiter(rhs, openIdx, "(", ")")
      const argsSrc = closeIdx > openIdx ? rhs.slice(openIdx + 1, closeIdx) : ""
      const def = parseDescriptorFromCall(name, "Element", argsSrc, isReadonly)
      if (def) addDef(def)
      return
    }
    if (/^ElementArray\.empty\s*\(/.test(rhs)) {
      const openIdx = rhs.indexOf("(")
      const closeIdx = findMatchingDelimiter(rhs, openIdx, "(", ")")
      const argsSrc = closeIdx > openIdx ? rhs.slice(openIdx + 1, closeIdx) : ""
      const def = parseDescriptorFromCall(name, "ElementArray", argsSrc, isReadonly)
      if (def) addDef(def)
      return
    }
    const descMatch = /^(Decimal|Vector|Select|Color|Paragraph|Font|File|Field)(?:\.default)?\s*\(/.exec(
      rhs,
    )
    if (descMatch) {
      const openIdx = rhs.indexOf("(")
      const closeIdx = findMatchingDelimiter(rhs, openIdx, "(", ")")
      const argsSrc = closeIdx > openIdx ? rhs.slice(openIdx + 1, closeIdx) : ""
      const def = parseDescriptorFromCall(name, descMatch[1]!, argsSrc, isReadonly)
      if (def) addDef(def)
      return
    }
    if (rhs === "true" || rhs === "false") {
      addDef({
        name,
        label: name,
        kind: "boolean",
        defaultValue: rhs === "true",
        ...(isReadonly ? { readonly: true } : {}),
      })
    } else if (/^[+-]?\d+(?:\.\d+)?$/.test(rhs)) {
      addDef({
        name,
        label: name,
        kind: "number",
        defaultValue: Number(rhs),
        ...(isReadonly ? { readonly: true } : {}),
      })
    } else {
      const strVal = stripQuotedString(rhs)
      if (strVal !== null) {
        addDef({
          name,
          label: name,
          kind: "string",
          defaultValue: strVal,
          ...(isReadonly ? { readonly: true } : {}),
        })
      }
    }
  }

  for (const body of tableBodies) {
    for (const entry of splitTopLevelComma(body)) {
      const m = /^(?:\[\s*["']([^"']+)["']\s*\]|([A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*))\s*=\s*([\s\S]+)$/.exec(
        entry.trim(),
      )
      if (!m) continue
      const key = (m[1] ?? m[2] ?? "").trim()
      processAssignment(key, m[3]!)
    }
  }

  // Also parse `Module.prop = ...` dotted assignments at top level
  if (moduleVar) {
    const dottedRe = new RegExp(
      `(?:^|\\n)\\s*${moduleVar}\\.([A-Za-z_\\u4e00-\\u9fa5][A-Za-z0-9_\\u4e00-\\u9fa5]*)\\s*=\\s*`,
      "g",
    )
    let dm: RegExpExecArray | null
    while ((dm = dottedRe.exec(code)) !== null) {
      const key = dm[1]!.trim()
      let cursor = dm.index + dm[0].length
      while (cursor < code.length && /\s/.test(code[cursor]!)) cursor += 1
      let rhs = ""
      const rest = code.slice(cursor)
      const callPrefix = /^(?:Element\.empty|ElementArray\.empty|(?:Decimal|Vector|Select|Color|Paragraph|Font|File|Field)(?:\.default)?)\s*\(/.exec(
        rest,
      )
      if (callPrefix) {
        const openIdx = rest.indexOf("(")
        const closeIdx = findMatchingDelimiter(rest, openIdx, "(", ")")
        rhs = closeIdx > openIdx ? rest.slice(0, closeIdx + 1) : rest.split(/\r?\n/)[0] ?? ""
      } else {
        rhs = (rest.split(/\r?\n/)[0] ?? "").trim()
      }
      processAssignment(key, rhs)
    }
  }

  for (const gName of getterNames) {
    if (!seen.has(gName)) {
      addDef({
        name: gName,
        label: gName,
        kind: "string",
        defaultValue: "",
        readonly: !setterNames.has(gName),
      })
    }
  }

  return defs
}

/**
 * Statically extracts custom properties (`Element.empty()`, `ElementArray.empty()`,
 * `Decimal.default(...)`, `Vector.default(...)`, `Select.default(...)`, `Color.default(...)`,
 * `Paragraph.default(...)`, `Font.default(...)`, `File.default(...)`, `Field.default(...)`,
 * Lua `get_<name>` / `-- @readonly`, and primitive public fields) from a Lua 5.4 Extension
 * script for auto-generating the Inspector Custom Property Panel (`自定义属性面板`).
 */
import { extractJsExtensionCustomPropertyDefs, detectScriptLanguage } from "@/lib/jsExtensionRuntime"

export function extractExtensionCustomPropertyDefs(
  rawCode: string | undefined | null,
): ExtractedCustomPropDef[] {
  if (typeof rawCode !== "string" || !rawCode.trim()) return []
  return detectScriptLanguage(rawCode) === "js"
    ? extractJsExtensionCustomPropertyDefs(rawCode)
    : extractLuaCustomPropertyDefs(rawCode)
}

/* ============================================================================
 * Project, Element & Extension Runtime
 * ========================================================================== */

export interface ShanhaibiProjectHandle {
  readonly name: string
  getVariable: (key: string) => string
  setVariable: (key: string, val: string) => void
}

export function createShanhaibiProjectHandle(options: {
  getName: () => string
  getVariable: (key: string) => string
  setVariable: (key: string, val: string) => void
}): ShanhaibiProjectHandle {
  return {
    get name() {
      return options.getName()
    },
    getVariable(key: string): string {
      if (typeof key !== "string" || !key) return ""
      return options.getVariable(key) ?? ""
    },
    setVariable(key: string, val: string): void {
      if (typeof key !== "string" || !key) return
      options.setVariable(key, val === undefined || val === null ? "" : String(val))
    },
  }
}

export function formatDatasetRows(
  rows: readonly Record<string, unknown>[],
  dataFormat: ScriptDataFormat = "row",
  paths?: ScriptOptionPath,
): unknown {
  const safeRows = Array.isArray(rows) ? rows : []
  const filterCols = normalizeOptionPath(paths)
  const columns =
    filterCols.length > 0
      ? filterCols
      : safeRows.length > 0
        ? Object.keys(safeRows[0] ?? {})
        : []

  if (dataFormat === "object") {
    if (filterCols.length === 0) {
      return safeRows.map((r) => ({ ...r }))
    }
    return safeRows.map((r) => {
      const obj: Record<string, unknown> = {}
      for (const col of columns) {
        obj[col] = r[col]
      }
      return obj
    })
  }
  if (dataFormat === "column") {
    return columns.map((col) => safeRows.map((r) => r[col]))
  }
  // Default: "row" -> Array of row value arrays
  return safeRows.map((r) => columns.map((col) => r[col]))
}

export type ElementTargetRef =
  | { kind: "empty" }
  | { kind: "layer"; layerId: string }
  | { kind: "scene3d"; slotId: string }
  | { kind: "node3d"; slotId: string; nodeId: string }

export interface ShanhaibiElementHandle {
  readonly __isElementEmptyHandle?: true
  readonly __isShanhaibiElement: true
  targetLayerId?: string
  readonly id: string
  readonly name: string
  bindTarget: (targetId: string | undefined) => void
  isEmpty: () => boolean
  whenMounted: () => Promise<void>
  getMountedInstance: () => unknown
  getExtensionInstances: () => unknown[]
  getExtensionInstance: (indexOrName?: number | string) => unknown
  getOption: (paths?: ScriptOptionPath) => unknown
  setOption: (
    pathsOrPatch: ScriptOptionPath | Record<string, unknown>,
    value?: unknown,
  ) => void
  readData: (
    pathsOrCb?: ScriptOptionPath | ((data: unknown) => void),
    cbOrOpts?: ((data: unknown) => void) | ReadDataOptions,
    maybeOpts?: ReadDataOptions,
  ) => () => void
  readDataAsync: (
    pathsOrOpts?: ScriptOptionPath | ReadDataOptions,
    maybeOpts?: ReadDataOptions,
  ) => Promise<unknown>
  getFullData: () => Record<string, unknown>[]
  applySelection: (selection: Record<string, unknown>) => void
  withdrawSelection: () => void
  applyLinkage: (
    filter: Record<string, unknown> | ReadonlyArray<LinkageConditionItem>,
  ) => void
  withdrawLinkage: (names?: readonly string[]) => void
  addEventListener: (eventName: string, listener: (payload?: unknown) => void) => void
  removeEventListener: (eventName: string, listener?: (payload?: unknown) => void) => void
  emit: (eventName: string, payload?: unknown) => number
  dispatchEvent: (eventName: string, payload?: unknown) => number
  getChildren: () => ShanhaibiElementHandle[]
  getParent: () => ShanhaibiElementHandle
  clone: (name?: string) => Promise<ShanhaibiElementHandle>
  remove: () => void
  setBasicProp?: (key: string, value: unknown) => void
  getProp?: (path: string) => unknown
  setProp?: (path: string, value: unknown) => void
  show?: () => void
  hide?: () => void
  toggle?: () => void
  switchState?: (stateId: string) => void
  animate?: (enabled: boolean) => void
  empty?: (explicitTargetId?: string) => ShanhaibiElementHandle
}

export interface ShanhaibiBoardEnvironmentAdapter {
  getProjectName: () => string
  getProjectVariable: (key: string) => string
  setProjectVariable: (key: string, value: string) => void
  listLayers: () => Array<{
    id: string
    name?: string
    groupId?: string | null
    twinScene?: TwinSceneDocumentFields | null
  }>
  getStandaloneTwinScene: () => TwinSceneDocumentFields | null
  updateTwinScene: (
    slotId: string,
    updater: (prev: TwinSceneDocumentFields) => TwinSceneDocumentFields,
  ) => void
  readLayerOption: (layerId: string, path?: ScriptOptionPath) => unknown
  writeLayerOption: (
    layerId: string,
    pathOrPatch: ScriptOptionPath | Record<string, unknown>,
    value?: unknown,
  ) => void
  readLayerRows: (layerId: string) => Record<string, unknown>[]
  resolveDataSlotRows?: (
    layerId: string,
    paths: readonly string[],
  ) => { rows: Record<string, unknown>[]; columns?: string[] } | null
  getMountedInstanceForLayer: (layerId: string) => unknown
  getExtensionInstancesForTarget: (targetKey: string) => unknown[]
  onApplySelection: (
    targetLayerId: string | undefined,
    selection: Record<string, unknown>,
    sourceLayerId: string,
  ) => void
  onWithdrawSelection: (targetLayerId: string | undefined, sourceLayerId: string) => void
  onApplyLinkage?: (
    targetLayerId: string | undefined,
    filter: Record<string, unknown> | ReadonlyArray<LinkageConditionItem>,
    sourceLayerId: string,
  ) => void
  onWithdrawLinkage?: (
    targetLayerId: string | undefined,
    sourceLayerId: string,
    names?: readonly string[],
  ) => void
  onEmitCustomEvent?: (
    eventName: string,
    payload: unknown,
    sourceKey: string,
    targetRef: ElementTargetRef,
  ) => void
  onTrigger3dNodeClick?: (slotId: string, nodeId: string) => void
}

function asVec3OrFallback(val: unknown, fallback: TwinVector3): TwinVector3 {
  if (Array.isArray(val) && val.length >= 3) {
    return [
      Number.isFinite(Number(val[0])) ? Number(val[0]) : fallback[0],
      Number.isFinite(Number(val[1])) ? Number(val[1]) : fallback[1],
      Number.isFinite(Number(val[2])) ? Number(val[2]) : fallback[2],
    ]
  }
  if (val && typeof val === "object") {
    const rec = val as Record<string, unknown>
    if ("x" in rec || "y" in rec || "z" in rec) {
      return [
        Number.isFinite(Number(rec.x)) ? Number(rec.x) : fallback[0],
        Number.isFinite(Number(rec.y)) ? Number(rec.y) : fallback[1],
        Number.isFinite(Number(rec.z)) ? Number(rec.z) : fallback[2],
      ]
    }
  }
  return fallback
}

function read3dNodeOption(node: TwinSceneNode, path?: ScriptOptionPath): unknown {
  const pos: TwinVector3 = node.position ?? [0, 0, 0]
  const rot: TwinVector3 = node.rotationDeg ?? [0, 0, 0]
  const scl: TwinVector3 = node.scale ?? [1, 1, 1]
  const parts = normalizeOptionPath(path)
  if (parts.length === 0) {
    return structuredClone({
      id: node.id,
      name: node.name,
      kind: node.kind,
      position: pos,
      rotationDeg: rot,
      scale: scl,
      visible: node.visible !== false,
      ...node.props,
    })
  }
  const head = parts[0]!
  if (head === "id") return node.id
  if (head === "name") return node.name
  if (head === "kind") return node.kind
  if (head === "position") {
    return parts.length > 1 ? pos[Number(parts[1])] : [pos[0], pos[1], pos[2]]
  }
  if (head === "rotation" || head === "rotationDeg") {
    return parts.length > 1 ? rot[Number(parts[1])] : [rot[0], rot[1], rot[2]]
  }
  if (head === "scale") {
    return parts.length > 1 ? scl[Number(parts[1])] : [scl[0], scl[1], scl[2]]
  }
  if (head === "visible" || head === "show") return node.visible !== false
  if (head === "hidden") return node.visible === false

  let cur: unknown = node.props ?? {}
  const subParts = head === "props" ? parts.slice(1) : parts
  for (const seg of subParts) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur !== undefined ? structuredClone(cur) : undefined
}

function write3dNodeOption(
  node: TwinSceneNode,
  pathOrPatch: ScriptOptionPath | Record<string, unknown>,
  value?: unknown,
): TwinSceneNode {
  if (!Array.isArray(pathOrPatch) && typeof pathOrPatch === "object" && pathOrPatch !== null) {
    let next: TwinSceneNode = { ...node, props: { ...node.props } }
    for (const [k, v] of Object.entries(pathOrPatch)) {
      next = write3dNodeOption(next, [k], v)
    }
    return next
  }
  const parts = normalizeOptionPath(pathOrPatch)
  if (parts.length === 0) return node
  const head = parts[0]!
  const pos: TwinVector3 = node.position ?? [0, 0, 0]
  const rot: TwinVector3 = node.rotationDeg ?? [0, 0, 0]
  const scl: TwinVector3 = node.scale ?? [1, 1, 1]
  if (head === "name" && typeof value === "string") {
    return { ...node, name: value }
  }
  if (head === "position") {
    if (parts.length === 1) {
      return { ...node, position: asVec3OrFallback(value, pos) }
    }
    const idx = Number(parts[1])
    if (idx >= 0 && idx <= 2 && Number.isFinite(Number(value))) {
      const nextPos: TwinVector3 = [pos[0], pos[1], pos[2]]
      nextPos[idx] = Number(value)
      return { ...node, position: nextPos }
    }
    return node
  }
  if (head === "rotation" || head === "rotationDeg") {
    if (parts.length === 1) {
      return { ...node, rotationDeg: asVec3OrFallback(value, rot) }
    }
    const idx = Number(parts[1])
    if (idx >= 0 && idx <= 2 && Number.isFinite(Number(value))) {
      const nextRot: TwinVector3 = [rot[0], rot[1], rot[2]]
      nextRot[idx] = Number(value)
      return { ...node, rotationDeg: nextRot }
    }
    return node
  }
  if (head === "scale") {
    if (parts.length === 1) {
      return {
        ...node,
        scale:
          typeof value === "number" && Number.isFinite(value)
            ? [value, value, value]
            : asVec3OrFallback(value, scl),
      }
    }
    const idx = Number(parts[1])
    if (idx >= 0 && idx <= 2 && Number.isFinite(Number(value))) {
      const nextScale: TwinVector3 = [scl[0], scl[1], scl[2]]
      nextScale[idx] = Number(value)
      return { ...node, scale: nextScale }
    }
    return node
  }
  if (head === "visible" || head === "show") {
    return { ...node, visible: Boolean(value) }
  }
  if (head === "hidden") {
    return { ...node, visible: !value }
  }

  const subParts = head === "props" ? parts.slice(1) : parts
  if (subParts.length === 0) return node
  const nextProps: Record<string, unknown> = structuredClone(node.props ?? {})
  let cursor: Record<string, unknown> = nextProps
  for (let i = 0; i < subParts.length - 1; i += 1) {
    const key = subParts[i]!
    const existing = cursor[key]
    if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
      cursor[key] = {}
    }
    cursor = cursor[key] as Record<string, unknown>
  }
  cursor[subParts[subParts.length - 1]!] = value
  return { ...node, props: nextProps }
}

function tryReadTwinSceneOption(
  twin: TwinSceneDocumentFields,
  parts: readonly string[],
): { matched: boolean; value: unknown } {
  if (parts.length === 0) return { matched: false, value: undefined }
  const head = parts[0]!
  if (head === "worldOrigin" || head === "origin") {
    const wo = twin.sceneSettings?.worldOrigin
    if (parts.length === 1) return { matched: true, value: structuredClone(wo) }
    const field = parts[1]!
    if (field === "longitude" || field === "lon" || field === "0") {
      return { matched: true, value: wo?.lon }
    }
    if (field === "latitude" || field === "lat" || field === "1") {
      return { matched: true, value: wo?.lat }
    }
    if (field === "altitude" || field === "alt" || field === "height" || field === "2") {
      return { matched: true, value: wo?.alt ?? 0 }
    }
    return {
      matched: true,
      value: wo ? structuredClone((wo as unknown as Record<string, unknown>)[field]) : undefined,
    }
  }
  if (head === "dayNight" || head === "daytime") {
    const dn = twin.sceneSettings?.dayNight
    if (head === "daytime" && parts.length === 1) {
      return { matched: true, value: dn?.hour ?? 12 }
    }
    if (parts.length === 1) return { matched: true, value: structuredClone(dn) }
    return {
      matched: true,
      value: dn ? structuredClone((dn as unknown as Record<string, unknown>)[parts[1]!]) : undefined,
    }
  }
  if (head === "sceneSettings" || head === "sky") {
    let cur: unknown = head === "sky" ? twin.sky : twin.sceneSettings
    for (let i = 1; i < parts.length; i += 1) {
      if (!cur || typeof cur !== "object") return { matched: true, value: undefined }
      cur = (cur as Record<string, unknown>)[parts[i]!]
    }
    return { matched: true, value: structuredClone(cur) }
  }
  return { matched: false, value: undefined }
}

function tryWriteTwinSceneOption(
  twin: TwinSceneDocumentFields,
  parts: readonly string[],
  value: unknown,
): TwinSceneDocumentFields | null {
  if (parts.length === 0) return null
  const head = parts[0]!
  if (head === "worldOrigin" || head === "origin") {
    const prevSettings = twin.sceneSettings ?? {}
    const prevWo = prevSettings.worldOrigin ?? {
      adaptive: false,
      lon: 120.1551,
      lat: 30.2741,
      alt: 0,
      activePresetIndex: 0,
      presets: [{ name: "位置1", lon: 120.1551, lat: 30.2741, alt: 0 }],
    }
    const nextWo = { ...prevWo }
    if (parts.length === 1 && Array.isArray(value) && value.length >= 2) {
      if (Number.isFinite(Number(value[0]))) nextWo.lon = Number(value[0])
      if (Number.isFinite(Number(value[1]))) nextWo.lat = Number(value[1])
      if (value.length >= 3 && Number.isFinite(Number(value[2]))) nextWo.alt = Number(value[2])
    } else if (parts.length === 1 && value && typeof value === "object" && !Array.isArray(value)) {
      const rec = value as Record<string, unknown>
      if (typeof rec.lon === "number") nextWo.lon = rec.lon
      else if (typeof rec.longitude === "number") nextWo.lon = rec.longitude
      if (typeof rec.lat === "number") nextWo.lat = rec.lat
      else if (typeof rec.latitude === "number") nextWo.lat = rec.latitude
      if (typeof rec.alt === "number") nextWo.alt = rec.alt
      else if (typeof rec.altitude === "number") nextWo.alt = rec.altitude
    } else if (parts.length >= 2) {
      const f = parts[1]!
      if ((f === "longitude" || f === "lon" || f === "0") && Number.isFinite(Number(value))) {
        nextWo.lon = Number(value)
      } else if ((f === "latitude" || f === "lat" || f === "1") && Number.isFinite(Number(value))) {
        nextWo.lat = Number(value)
      } else if (
        (f === "altitude" || f === "alt" || f === "height" || f === "2") &&
        Number.isFinite(Number(value))
      ) {
        nextWo.alt = Number(value)
      }
    }
    return {
      ...twin,
      sceneSettings: {
        ...prevSettings,
        worldOrigin: nextWo,
      },
    }
  }
  if (head === "daytime" && parts.length === 1 && Number.isFinite(Number(value))) {
    const prevSettings = twin.sceneSettings ?? {}
    return {
      ...twin,
      sceneSettings: {
        ...prevSettings,
        dayNight: {
          ...prevSettings.dayNight,
          mode: prevSettings.dayNight?.mode ?? "manual",
          hour: ((Number(value) % 24) + 24) % 24,
        },
      },
    }
  }
  if (head === "dayNight" && parts.length >= 2 && parts[1] === "hour" && Number.isFinite(Number(value))) {
    const prevSettings = twin.sceneSettings ?? {}
    return {
      ...twin,
      sceneSettings: {
        ...prevSettings,
        dayNight: {
          ...prevSettings.dayNight,
          mode: prevSettings.dayNight?.mode ?? "manual",
          hour: ((Number(value) % 24) + 24) % 24,
        },
      },
    }
  }
  return null
}

/**
 * Shared per-board registry managing `Element` handles, watched `option-changed` paths,
 * `data-changed` broadcasts, 3D scene-tree traversal (`getParent`/`getChildren`),
 * and dynamic 3D `clone()` / `remove()`.
 */
export function createShanhaibiBoardScriptRegistry(adapter: ShanhaibiBoardEnvironmentAdapter) {
  const canonicalElements = new Map<string, ShanhaibiElementHandle>()
  const listenersByKey = new Map<string, Map<string, Set<(payload?: unknown) => void>>>()
  const watchedPathsByKey = new Map<string, string[][]>()
  const latestTwinBySlot = new Map<string, TwinSceneDocumentFields>()
  const lastObservedAdapterTwinBySlot = new Map<string, TwinSceneDocumentFields | null>()
  let cloneSeq = 1

  const projectHandle = createShanhaibiProjectHandle({
    getName: adapter.getProjectName,
    getVariable: adapter.getProjectVariable,
    setVariable: adapter.setProjectVariable,
  })

  function slotCacheKey(slotId: string): string {
    return slotId || "__standalone__"
  }

  function readRawAdapterTwinForSlot(slotId: string): TwinSceneDocumentFields | null {
    if (!slotId) {
      const standalone = adapter.getStandaloneTwinScene()
      if (standalone) return standalone
    }
    const layer = adapter.listLayers().find((l) => l.id === slotId)
    return layer?.twinScene ?? null
  }

  function findTwinDocForSlot(slotId: string): TwinSceneDocumentFields | null {
    const sk = slotCacheKey(slotId)
    const raw = readRawAdapterTwinForSlot(slotId)
    const prevObserved = lastObservedAdapterTwinBySlot.get(sk)
    if (raw !== prevObserved) {
      lastObservedAdapterTwinBySlot.set(sk, raw)
      if (raw) {
        latestTwinBySlot.set(sk, raw)
      } else {
        latestTwinBySlot.delete(sk)
      }
    }
    return latestTwinBySlot.get(sk) ?? raw
  }

  function commitTwinSceneUpdate(
    slotId: string,
    updater: (prev: TwinSceneDocumentFields) => TwinSceneDocumentFields,
  ): void {
    const sk = slotCacheKey(slotId)
    const base = findTwinDocForSlot(slotId) ?? { nodes: [] }
    const prevObserved = lastObservedAdapterTwinBySlot.get(sk)
    const optimistic = updater(base)
    latestTwinBySlot.set(sk, optimistic)
    adapter.updateTwinScene(slotId, (adapterPrev) => {
      const effectivePrev = adapterPrev === prevObserved ? base : adapterPrev
      const next = effectivePrev === base ? optimistic : updater(effectivePrev)
      latestTwinBySlot.set(sk, next)
      return next
    })
    const afterRaw = readRawAdapterTwinForSlot(slotId)
    if (afterRaw !== prevObserved) {
      lastObservedAdapterTwinBySlot.set(sk, afterRaw)
      if (afterRaw) {
        latestTwinBySlot.set(sk, afterRaw)
      }
    }
  }

  function keyForRef(ref: ElementTargetRef): string {
    switch (ref.kind) {
      case "empty":
        return "__empty__"
      case "layer":
        return `layer:${ref.layerId}`
      case "scene3d":
        return `scene3d:${ref.slotId || "__root__"}`
      case "node3d":
        return `node3d:${ref.slotId}::${ref.nodeId}`
    }
  }

  function resolveTargetStringToRef(rawTarget: string | undefined): ElementTargetRef {
    const trimmed = typeof rawTarget === "string" ? rawTarget.trim() : ""
    if (!trimmed || trimmed === "__none__") return { kind: "empty" }
    if (trimmed === "__scene__") return { kind: "scene3d", slotId: "" }
    if (trimmed.includes("::")) {
      const sep = trimmed.indexOf("::")
      const slotId = trimmed.slice(0, sep).trim()
      const nodeId = trimmed.slice(sep + 2).trim()
      if (!nodeId) return slotId ? { kind: "layer", layerId: slotId } : { kind: "empty" }
      return {
        kind: "node3d",
        slotId: slotId === "__scene__" || slotId === "__board__" ? "" : slotId,
        nodeId,
      }
    }
    const layers = adapter.listLayers()
    if (layers.some((l) => l.id === trimmed)) {
      return { kind: "layer", layerId: trimmed }
    }
    const standalone = adapter.getStandaloneTwinScene()
    if (standalone?.nodes?.some((n) => n.id === trimmed || n.name === trimmed)) {
      const hit = standalone.nodes.find((n) => n.id === trimmed || n.name === trimmed)!
      return { kind: "node3d", slotId: "", nodeId: hit.id }
    }
    for (const l of layers) {
      const hit = l.twinScene?.nodes?.find((n) => n.id === trimmed || n.name === trimmed)
      if (hit) {
        return { kind: "node3d", slotId: l.id, nodeId: hit.id }
      }
    }
    return { kind: "layer", layerId: trimmed }
  }

  function dispatchOnKey(key: string, eventName: string, payload?: unknown): number {
    const map = listenersByKey.get(key)
    const set = map?.get(eventName)
    if (!set || set.size === 0) return 0
    let count = 0
    for (const fn of Array.from(set)) {
      try {
        fn(payload)
        count += 1
      } catch {
        // isolate user listener errors
      }
    }
    return count
  }

  function notifyOptionChanged(key: string, changedParts: string[], value: unknown) {
    const watched = watchedPathsByKey.get(key) ?? []
    const map = listenersByKey.get(key)
    if (!map?.get("option-changed")?.size) return
    if (watched.length === 0 || watched.some((w) => Paths.overlaps(w, changedParts))) {
      dispatchOnKey(key, "option-changed", { paths: [...changedParts], value })
    }
  }

  function buildElementForRef(
    initialRef: ElementTargetRef,
    mutableBinding: boolean,
    sourceLayerId: string,
  ): ShanhaibiElementHandle {
    let currentRef: ElementTargetRef = initialRef

    const getRef = (): ElementTargetRef => currentRef
    const getKey = (): string => keyForRef(currentRef)

    const find3dNode = (slotId: string, nodeId: string): TwinSceneNode | undefined => {
      return findTwinDocForSlot(slotId)?.nodes?.find((n) => n.id === nodeId)
    }

    const handle: ShanhaibiElementHandle = {
      __isShanhaibiElement: true,
      ...(mutableBinding ? { __isElementEmptyHandle: true as const } : {}),
      get targetLayerId() {
        const ref = getRef()
        if (ref.kind === "layer") return ref.layerId
        if (ref.kind === "node3d") return ref.slotId ? `${ref.slotId}::${ref.nodeId}` : ref.nodeId
        if (ref.kind === "scene3d") return ref.slotId || "__scene__"
        return undefined
      },
      set targetLayerId(val: string | undefined) {
        if (mutableBinding) {
          currentRef = resolveTargetStringToRef(val)
        }
      },
      get id() {
        const ref = getRef()
        if (ref.kind === "layer") return ref.layerId
        if (ref.kind === "node3d") return ref.nodeId
        if (ref.kind === "scene3d") return ref.slotId || "__scene__"
        return ""
      },
      get name() {
        const ref = getRef()
        if (ref.kind === "layer") {
          return adapter.listLayers().find((l) => l.id === ref.layerId)?.name ?? ""
        }
        if (ref.kind === "node3d") {
          return find3dNode(ref.slotId, ref.nodeId)?.name ?? ""
        }
        if (ref.kind === "scene3d") {
          if (ref.slotId) {
            return adapter.listLayers().find((l) => l.id === ref.slotId)?.name ?? "鲸孪生"
          }
          return "3D场景"
        }
        return ""
      },
      bindTarget(targetId: string | undefined) {
        currentRef = resolveTargetStringToRef(targetId)
      },
      isEmpty(): boolean {
        const ref = getRef()
        if (ref.kind === "empty") return true
        if (ref.kind === "node3d") {
          return !find3dNode(ref.slotId, ref.nodeId)
        }
        return false
      },
      whenMounted(): Promise<void> {
        return Promise.resolve()
      },
      getMountedInstance(): unknown {
        const ref = getRef()
        if (ref.kind === "layer") return adapter.getMountedInstanceForLayer(ref.layerId)
        if (ref.kind === "scene3d") {
          return adapter.getMountedInstanceForLayer(ref.slotId || "__scene__")
        }
        if (ref.kind === "node3d") {
          const node = find3dNode(ref.slotId, ref.nodeId) ?? null
          const hostBridge = adapter.getMountedInstanceForLayer(ref.slotId || "__scene__")
          if (
            hostBridge &&
            typeof hostBridge === "object" &&
            "Cesium" in hostBridge &&
            "viewer" in hostBridge
          ) {
            return {
              ...(hostBridge as Record<string, unknown>),
              node,
            }
          }
          return node
        }
        return null
      },
      getExtensionInstances(): unknown[] {
        const ref = getRef()
        if (ref.kind === "empty") return []
        return adapter.getExtensionInstancesForTarget(getKey())
      },
      getExtensionInstance(indexOrName?: number | string): unknown {
        const list = handle.getExtensionInstances()
        if (typeof indexOrName === "number") return list[indexOrName] ?? null
        if (typeof indexOrName === "string" && indexOrName.trim()) {
          return (
            list.find(
              (inst) =>
                Boolean(inst) &&
                typeof inst === "object" &&
                ((inst as { constructor?: { name?: string } }).constructor?.name === indexOrName ||
                  (inst as { name?: string }).name === indexOrName),
            ) ?? null
          )
        }
        return list[0] ?? null
      },
      getOption(paths?: ScriptOptionPath): unknown {
        const ref = getRef()
        if (ref.kind === "empty") return undefined
        const norm = normalizeOptionPath(paths)
        if (norm.length > 0) {
          const k = getKey()
          const list = watchedPathsByKey.get(k) ?? []
          if (!list.some((existing) => Paths.equals(existing, norm))) {
            list.push(norm)
            watchedPathsByKey.set(k, list)
          }
        }
        if (ref.kind === "node3d") {
          const node = find3dNode(ref.slotId, ref.nodeId)
          return node ? read3dNodeOption(node, paths) : undefined
        }
        if (ref.kind === "scene3d") {
          const twin = findTwinDocForSlot(ref.slotId)
          if (twin) {
            const hit = tryReadTwinSceneOption(twin, norm)
            if (hit.matched) return hit.value
            if (norm.length === 0) return structuredClone(twin.sceneSettings ?? {})
          }
          return ref.slotId ? adapter.readLayerOption(ref.slotId, paths) : undefined
        }
        // ref.kind === "layer": also support 3D sceneSettings options on WhaleTwin layers!
        const layerObj = adapter.listLayers().find((l) => l.id === ref.layerId)
        if (layerObj?.twinScene && norm.length > 0) {
          const hit = tryReadTwinSceneOption(layerObj.twinScene, norm)
          if (hit.matched) return hit.value
        }
        return adapter.readLayerOption(ref.layerId, paths)
      },
      setOption(
        pathsOrPatch: ScriptOptionPath | Record<string, unknown>,
        value?: unknown,
      ): void {
        const ref = getRef()
        if (ref.kind === "empty") return
        const k = getKey()
        if (ref.kind === "node3d") {
          const norm =
            Array.isArray(pathsOrPatch) || typeof pathsOrPatch === "string"
              ? normalizeOptionPath(pathsOrPatch)
              : Object.keys(pathsOrPatch)
          commitTwinSceneUpdate(ref.slotId, (prev) => ({
            ...prev,
            nodes: (prev.nodes ?? []).map((n) =>
              n.id === ref.nodeId ? write3dNodeOption(n, pathsOrPatch, value) : n,
            ),
          }))
          notifyOptionChanged(k, norm, value ?? pathsOrPatch)
          return
        }
        if (ref.kind === "scene3d") {
          const norm =
            Array.isArray(pathsOrPatch) || typeof pathsOrPatch === "string"
              ? normalizeOptionPath(pathsOrPatch)
              : []
          if (norm.length > 0) {
            const twin = findTwinDocForSlot(ref.slotId)
            const patchedTwin = twin ? tryWriteTwinSceneOption(twin, norm, value) : null
            if (patchedTwin) {
              commitTwinSceneUpdate(ref.slotId, () => patchedTwin)
              notifyOptionChanged(k, norm, value)
              return
            }
          }
          if (ref.slotId) {
            adapter.writeLayerOption(ref.slotId, pathsOrPatch, value)
            notifyOptionChanged(k, norm, value ?? pathsOrPatch)
          }
          return
        }
        // ref.kind === "layer"
        const norm =
          Array.isArray(pathsOrPatch) || typeof pathsOrPatch === "string"
            ? normalizeOptionPath(pathsOrPatch)
            : Object.keys(pathsOrPatch)
        const layerObj = adapter.listLayers().find((l) => l.id === ref.layerId)
        if (layerObj?.twinScene && (Array.isArray(pathsOrPatch) || typeof pathsOrPatch === "string")) {
          const curTwin = findTwinDocForSlot(ref.layerId) ?? layerObj.twinScene
          const patchedTwin = tryWriteTwinSceneOption(curTwin, norm, value)
          if (patchedTwin) {
            commitTwinSceneUpdate(ref.layerId, () => patchedTwin)
            notifyOptionChanged(k, norm, value)
            return
          }
        }
        adapter.writeLayerOption(ref.layerId, pathsOrPatch, value)
        notifyOptionChanged(k, norm, value ?? pathsOrPatch)
      },
      getFullData(): Record<string, unknown>[] {
        const ref = getRef()
        if (ref.kind === "layer") return adapter.readLayerRows(ref.layerId)
        if (ref.kind === "scene3d" && ref.slotId) return adapter.readLayerRows(ref.slotId)
        if (ref.kind === "node3d" && ref.slotId) return adapter.readLayerRows(ref.slotId)
        return []
      },
      readData(pathsOrCb, cbOrOpts, maybeOpts): () => void {
        let paths: ScriptOptionPath | undefined
        let cb: ((data: unknown) => void) | undefined
        let opts: ReadDataOptions | undefined
        if (typeof pathsOrCb === "function") {
          cb = pathsOrCb
          opts = cbOrOpts as ReadDataOptions | undefined
        } else {
          paths = pathsOrCb
          if (typeof cbOrOpts === "function") {
            cb = cbOrOpts
            opts = maybeOpts
          } else {
            opts = cbOrOpts
          }
        }
        if (typeof cb !== "function") return () => {}
        const format = opts?.dataFormat ?? "row"
        const normPaths = normalizeOptionPath(paths)
        const deliver = () => {
          const ref = getRef()
          const targetSlotLayer =
            ref.kind === "layer"
              ? ref.layerId
              : (ref.kind === "scene3d" || ref.kind === "node3d") && ref.slotId
                ? ref.slotId
                : ""
          const slotResolved =
            targetSlotLayer && normPaths.length > 0 && adapter.resolveDataSlotRows
              ? adapter.resolveDataSlotRows(targetSlotLayer, normPaths)
              : null
          if (slotResolved) {
            cb!(formatDatasetRows(slotResolved.rows, format, slotResolved.columns))
            return
          }
          const rows = handle.getFullData()
          cb!(formatDatasetRows(rows, format, paths))
        }
        deliver()
        if (opts?.callbackOnDataChanged) {
          const onDataChanged = () => deliver()
          handle.addEventListener("data-changed", onDataChanged)
          return () => handle.removeEventListener("data-changed", onDataChanged)
        }
        return () => {}
      },
      readDataAsync(pathsOrOpts, maybeOpts): Promise<unknown> {
        let paths: ScriptOptionPath | undefined
        let opts: ReadDataOptions | undefined
        if (
          pathsOrOpts &&
          typeof pathsOrOpts === "object" &&
          !Array.isArray(pathsOrOpts)
        ) {
          opts = pathsOrOpts as ReadDataOptions
        } else {
          paths = pathsOrOpts as ScriptOptionPath | undefined
          opts = maybeOpts
        }
        const format = opts?.dataFormat ?? "row"
        const normPaths = normalizeOptionPath(paths)
        const ref = getRef()
        const targetSlotLayer =
          ref.kind === "layer"
            ? ref.layerId
            : (ref.kind === "scene3d" || ref.kind === "node3d") && ref.slotId
              ? ref.slotId
              : ""
        const slotResolved =
          targetSlotLayer && normPaths.length > 0 && adapter.resolveDataSlotRows
            ? adapter.resolveDataSlotRows(targetSlotLayer, normPaths)
            : null
        if (slotResolved) {
          return Promise.resolve(formatDatasetRows(slotResolved.rows, format, slotResolved.columns))
        }
        return Promise.resolve(formatDatasetRows(handle.getFullData(), format, paths))
      },
      applySelection(selection: Record<string, unknown>) {
        if (!selection || typeof selection !== "object") return
        const ref = getRef()
        const targetId =
          ref.kind === "layer"
            ? ref.layerId
            : ref.kind === "scene3d"
              ? ref.slotId || undefined
              : ref.kind === "node3d"
                ? ref.slotId || ref.nodeId
                : undefined
        adapter.onApplySelection(targetId, selection, sourceLayerId)
      },
      withdrawSelection() {
        const ref = getRef()
        const targetId =
          ref.kind === "layer"
            ? ref.layerId
            : ref.kind === "scene3d"
              ? ref.slotId || undefined
              : ref.kind === "node3d"
                ? ref.slotId || ref.nodeId
                : undefined
        adapter.onWithdrawSelection(targetId, sourceLayerId)
      },
      applyLinkage(filter: Record<string, unknown> | ReadonlyArray<LinkageConditionItem>) {
        if (!filter || typeof filter !== "object") return
        const ref = getRef()
        const targetId = ref.kind === "layer" ? ref.layerId : undefined
        adapter.onApplyLinkage?.(targetId, filter, sourceLayerId)
      },
      withdrawLinkage(names?: readonly string[]) {
        const ref = getRef()
        const targetId = ref.kind === "layer" ? ref.layerId : undefined
        adapter.onWithdrawLinkage?.(targetId, sourceLayerId, names)
      },
      addEventListener(eventName: string, listener: (payload?: unknown) => void) {
        if (!eventName || typeof listener !== "function") return
        const k = getKey()
        let map = listenersByKey.get(k)
        if (!map) {
          map = new Map()
          listenersByKey.set(k, map)
        }
        let set = map.get(eventName)
        if (!set) {
          set = new Set()
          map.set(eventName, set)
        }
        set.add(listener)
      },
      removeEventListener(eventName: string, listener?: (payload?: unknown) => void) {
        if (!eventName) return
        const map = listenersByKey.get(getKey())
        if (!map) return
        if (!listener) {
          map.delete(eventName)
        } else {
          map.get(eventName)?.delete(listener)
        }
      },
      emit(eventName: string, payload?: unknown): number {
        if (!eventName) return 0
        const ref = getRef()
        const count = dispatchOnKey(getKey(), eventName, payload)
        if (eventName === "click" && ref.kind === "node3d") {
          adapter.onTrigger3dNodeClick?.(ref.slotId, ref.nodeId)
        }
        if (
          eventName !== "option-changed" &&
          eventName !== "data-changed"
        ) {
          adapter.onEmitCustomEvent?.(eventName, payload, sourceLayerId, ref)
        }
        return count
      },
      dispatchEvent(eventName: string, payload?: unknown): number {
        if (!eventName) return 0
        return dispatchOnKey(getKey(), eventName, payload)
      },
      getChildren(): ShanhaibiElementHandle[] {
        const ref = getRef()
        if (ref.kind === "empty") return []
        if (ref.kind === "scene3d") {
          const twin = findTwinDocForSlot(ref.slotId)
          const nodes = (twin?.nodes ?? []).filter(
            (n) => !n.parentId && !isInternalTwinMetaNodeId(n.id),
          )
          return nodes.map((n) => getCanonicalElement({ kind: "node3d", slotId: ref.slotId, nodeId: n.id }))
        }
        if (ref.kind === "layer") {
          const layerObj = adapter.listLayers().find((l) => l.id === ref.layerId)
          if (layerObj?.twinScene) {
            const topNodes = (layerObj.twinScene.nodes ?? []).filter(
              (n) => !n.parentId && !isInternalTwinMetaNodeId(n.id),
            )
            return topNodes.map((n) =>
              getCanonicalElement({ kind: "node3d", slotId: ref.layerId, nodeId: n.id }),
            )
          }
          const groupChildren = adapter
            .listLayers()
            .filter((l) => l.groupId === ref.layerId)
          return groupChildren.map((l) => getCanonicalElement({ kind: "layer", layerId: l.id }))
        }
        // ref.kind === "node3d"
        const twin = findTwinDocForSlot(ref.slotId)
        const children = (twin?.nodes ?? []).filter(
          (n) => n.parentId === ref.nodeId && !isInternalTwinMetaNodeId(n.id),
        )
        return children.map((n) =>
          getCanonicalElement({ kind: "node3d", slotId: ref.slotId, nodeId: n.id }),
        )
      },
      getParent(): ShanhaibiElementHandle {
        const ref = getRef()
        if (ref.kind === "node3d") {
          const node = find3dNode(ref.slotId, ref.nodeId)
          if (node?.parentId) {
            return getCanonicalElement({
              kind: "node3d",
              slotId: ref.slotId,
              nodeId: node.parentId,
            })
          }
          if (ref.slotId) {
            return getCanonicalElement({ kind: "layer", layerId: ref.slotId })
          }
          return getCanonicalElement({ kind: "scene3d", slotId: "" })
        }
        if (ref.kind === "layer") {
          const layerObj = adapter.listLayers().find((l) => l.id === ref.layerId)
          if (layerObj?.groupId) {
            return getCanonicalElement({ kind: "layer", layerId: layerObj.groupId })
          }
        }
        return createEmptyElementHandle(sourceLayerId)
      },
      async clone(name?: string): Promise<ShanhaibiElementHandle> {
        const ref = getRef()
        if (ref.kind !== "node3d") {
          return createEmptyElementHandle(sourceLayerId)
        }
        const twin = findTwinDocForSlot(ref.slotId)
        const srcNode = twin?.nodes?.find((n) => n.id === ref.nodeId)
        if (!twin || !srcNode) {
          return createEmptyElementHandle(sourceLayerId)
        }
        const allNodes = twin.nodes ?? []
        const clonedNodes: TwinSceneNode[] = []
        const idMap = new Map<string, string>()

        const cloneSubtree = (target: TwinSceneNode, newParentId: string | undefined, isRoot: boolean) => {
          const newId = `${target.id}__clone_${cloneSeq++}`
          idMap.set(target.id, newId)
          const nextProps: Record<string, unknown> = structuredClone(target.props ?? {})
          delete nextProps.sourceLayerId
          nextProps.__clonedByScript = true
          const cloned: TwinSceneNode = {
            ...structuredClone(target),
            id: newId,
            name: isRoot && typeof name === "string" && name.trim() ? name.trim() : `${target.name || target.id}_copy`,
            ...(newParentId ? { parentId: newParentId } : { parentId: undefined }),
            props: nextProps,
          }
          clonedNodes.push(cloned)
          for (const child of allNodes) {
            if (child.parentId === target.id) {
              cloneSubtree(child, newId, false)
            }
          }
        }

        cloneSubtree(srcNode, srcNode.parentId, true)
        const rootCloneId = idMap.get(srcNode.id)!
        commitTwinSceneUpdate(ref.slotId, (prev) => ({
          ...prev,
          nodes: [...(prev.nodes ?? []), ...clonedNodes],
        }))
        return getCanonicalElement({
          kind: "node3d",
          slotId: ref.slotId,
          nodeId: rootCloneId,
        })
      },
      remove(): void {
        const ref = getRef()
        if (ref.kind !== "node3d") return
        const twin = findTwinDocForSlot(ref.slotId)
        const target = twin?.nodes?.find((n) => n.id === ref.nodeId)
        // Official ShanHaiBi contract (`igk5ukpe3um5gax1`): ONLY elements dynamically created
        // via `clone()` can be deleted by `remove()`; authored static elements are untouched.
        if (!target || target.props?.__clonedByScript !== true) {
          return
        }
        const toDelete = new Set<string>([ref.nodeId])
        let added = true
        while (added) {
          added = false
          for (const n of twin?.nodes ?? []) {
            if (n.parentId && toDelete.has(n.parentId) && !toDelete.has(n.id)) {
              toDelete.add(n.id)
              added = true
            }
          }
        }
        commitTwinSceneUpdate(ref.slotId, (prev) => ({
          ...prev,
          nodes: (prev.nodes ?? []).filter((n) => !toDelete.has(n.id)),
        }))
        for (const deletedId of toDelete) {
          const delKey = keyForRef({ kind: "node3d", slotId: ref.slotId, nodeId: deletedId })
          listenersByKey.delete(delKey)
          watchedPathsByKey.delete(delKey)
        }
      },
      empty(explicitTargetId?: string) {
        return createEmptyElementHandle(sourceLayerId, explicitTargetId)
      },
    }

    return handle
  }

  function getCanonicalElement(ref: ElementTargetRef, sourceLayerId = ""): ShanhaibiElementHandle {
    if (ref.kind === "empty") return createEmptyElementHandle(sourceLayerId)
    const key = keyForRef(ref)
    let existing = canonicalElements.get(key)
    if (!existing) {
      existing = buildElementForRef(ref, false, sourceLayerId || (ref.kind === "layer" ? ref.layerId : ""))
      canonicalElements.set(key, existing)
    }
    return existing
  }

  function createEmptyElementHandle(
    sourceLayerId = "",
    explicitTargetId?: string,
  ): ShanhaibiElementHandle {
    const initialRef = explicitTargetId
      ? resolveTargetStringToRef(explicitTargetId)
      : ({ kind: "empty" } as const)
    return buildElementForRef(initialRef, true, sourceLayerId)
  }

  function getElementForLayer(layerId: string): ShanhaibiElementHandle {
    if (!layerId || layerId === "__scene__") {
      return getCanonicalElement({ kind: "scene3d", slotId: "" }, "__scene__")
    }
    return getCanonicalElement({ kind: "layer", layerId }, layerId)
  }

  function resolveElementByTarget(targetId: string, sourceLayerId = ""): ShanhaibiElementHandle {
    const ref = resolveTargetStringToRef(targetId)
    if (ref.kind === "empty") return createEmptyElementHandle(sourceLayerId)
    return getCanonicalElement(ref, sourceLayerId)
  }

  function dispatchEventToTarget(
    targetIdOrKey: string,
    eventName: string,
    payload?: unknown,
  ): number {
    if (listenersByKey.has(targetIdOrKey)) {
      return dispatchOnKey(targetIdOrKey, eventName, payload)
    }
    const ref = resolveTargetStringToRef(targetIdOrKey)
    return dispatchOnKey(keyForRef(ref), eventName, payload)
  }

  function broadcastDataChanged(layerId?: string, excludeKeys?: ReadonlySet<string>) {
    if (layerId) {
      const k = `layer:${layerId}`
      if (!excludeKeys?.has(k)) {
        dispatchOnKey(k, "data-changed", {})
      }
      return
    }
    for (const key of listenersByKey.keys()) {
      if (!excludeKeys?.has(key)) {
        dispatchOnKey(key, "data-changed", {})
      }
    }
  }

  function resolveElementByUidPath(
    elementUid: string | readonly string[] | undefined,
    sourceLayerId = "",
  ): ShanhaibiElementHandle {
    const segs = (Array.isArray(elementUid) ? elementUid : typeof elementUid === "string" ? [elementUid] : [])
      .map((s) => String(s).trim())
      .filter((s) => s.length > 0)
    if (segs.length === 0) return createEmptyElementHandle(sourceLayerId)

    const layers = adapter.listLayers()
    const last = segs[segs.length - 1]!
    if (last === "scene" || last === "__scene__") {
      for (let i = segs.length - 2; i >= 0; i -= 1) {
        const hitLayer = layers.find((l) => l.id === segs[i] && l.twinScene)
        if (hitLayer) {
          return getCanonicalElement({ kind: "scene3d", slotId: hitLayer.id }, hitLayer.id)
        }
      }
      if (adapter.getStandaloneTwinScene()) {
        return getCanonicalElement({ kind: "scene3d", slotId: "" }, "__scene__")
      }
      const firstTwinLayer = layers.find((l) => Boolean(l.twinScene))
      return getCanonicalElement(
        { kind: "scene3d", slotId: firstTwinLayer?.id ?? "" },
        firstTwinLayer?.id ?? "__scene__",
      )
    }

    if (segs.length >= 2) {
      for (let i = segs.length - 2; i >= 0; i -= 1) {
        const twinLayer = layers.find((l) => l.id === segs[i] && l.twinScene)
        if (twinLayer?.twinScene) {
          const hitNode = (twinLayer.twinScene.nodes ?? []).find(
            (n) => n.id === last || n.name === last,
          )
          if (hitNode) {
            return getCanonicalElement(
              { kind: "node3d", slotId: twinLayer.id, nodeId: hitNode.id },
              twinLayer.id,
            )
          }
        }
      }
    }

    for (let i = segs.length - 1; i >= 0; i -= 1) {
      const cand = segs[i]!
      if (layers.some((l) => l.id === cand)) {
        return getCanonicalElement({ kind: "layer", layerId: cand }, cand)
      }
      const standalone = adapter.getStandaloneTwinScene()
      const hitStandalone = standalone?.nodes?.find((n) => n.id === cand || n.name === cand)
      if (hitStandalone) {
        return getCanonicalElement({ kind: "node3d", slotId: "", nodeId: hitStandalone.id })
      }
      for (const l of layers) {
        const hitNode = l.twinScene?.nodes?.find((n) => n.id === cand || n.name === cand)
        if (hitNode) {
          return getCanonicalElement({ kind: "node3d", slotId: l.id, nodeId: hitNode.id }, l.id)
        }
      }
    }

    return resolveElementByTarget(last, sourceLayerId)
  }

  function broadcastExternalMessage(ev: ShanhaibiIframeMessageEvent): number {
    let total = 0
    for (const key of Array.from(listenersByKey.keys())) {
      total += dispatchOnKey(key, "message", ev)
    }
    return total
  }

  function clear() {
    canonicalElements.clear()
    listenersByKey.clear()
    watchedPathsByKey.clear()
  }

  return {
    adapter,
    project: projectHandle,
    getElementForLayer,
    getCanonicalElement,
    createEmptyElementHandle,
    resolveElementByTarget,
    resolveElementByUidPath,
    createElementArrayCtor: (sourceLayerId = "") =>
      createElementArrayConstructor((t) => resolveElementByTarget(t, sourceLayerId)),
    dispatchEventToTarget,
    broadcastDataChanged,
    broadcastExternalMessage,
    keyForRef,
    clear,
  }
}
