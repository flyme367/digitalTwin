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
  const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(dataUri)
  if (!match) return null
  const mime = match[1] || "application/octet-stream"
  const isBase64 = Boolean(match[2])
  const body = match[3] ?? ""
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
      if (!u || u.startsWith("data:")) return ""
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
      if (u.startsWith("data:")) {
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
      if (u.startsWith("data:")) {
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
  readData: (
    callback: (values: unknown[]) => void,
    options?: ReadDataOptions,
  ) => () => void
  readDataAsync: (options?: ReadDataOptions) => Promise<unknown[]>
}

export function createShanhaibiFieldHandle(
  initialColumn: string,
  hostElementGetter: () => ShanhaibiElementHandle | null,
): ShanhaibiFieldHandle {
  const extractCol = (rows: Record<string, unknown>[], colName: string): unknown[] => {
    if (rows.length === 0) return []
    const effectiveCol = colName || Object.keys(rows[0] ?? {})[0] || ""
    if (!effectiveCol) return []
    return rows.map((r) => r[effectiveCol])
  }
  const handle: ShanhaibiFieldHandle = {
    __isShanhaibiFieldHandle: true,
    column: initialColumn,
    readData(callback, options) {
      const el = hostElementGetter()
      if (!el) {
        callback([])
        return () => {}
      }
      return el.readData(
        [],
        (raw) => {
          const rows = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : []
          callback(extractCol(rows, handle.column))
        },
        { ...options, dataFormat: "object" },
      )
    },
    async readDataAsync(): Promise<unknown[]> {
      const el = hostElementGetter()
      if (!el) return []
      const raw = await el.readDataAsync([], { dataFormat: "object" })
      const rows = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : []
      return extractCol(rows, handle.column)
    },
  }
  return handle
}

const decimalFn = (
  value = 0,
  options?: { min?: number; max?: number; step?: number; slider?: boolean; label?: string },
) => makeDescriptor("decimal", Number.isFinite(value) ? value : 0, options)
export const Decimal = Object.assign(decimalFn, { default: decimalFn })

const vectorFn = (
  value: number[] = [0, 0, 0],
  options?: { min?: number; max?: number; step?: number; labels?: string[]; label?: string },
) => {
  const clean = Array.isArray(value) ? value.map((n) => (Number.isFinite(n) ? Number(n) : 0)) : [0, 0, 0]
  return makeDescriptor("vector", clean, options)
}
export const Vector = Object.assign(vectorFn, { default: vectorFn })

const selectFn = (
  value: string | number = "",
  options?: {
    items?: Array<{ label: string; value: string | number } | string | number>
    options?: Array<{ label: string; value: string | number } | string | number>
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
    | { family?: string; size?: number; color?: string; bold?: boolean; italic?: boolean }
    | string = { family: "sans-serif", size: 14, color: "#ffffff" },
  options?: { label?: string },
) => makeDescriptor("font", value, options)
export const Font = Object.assign(fontFn, { default: fontFn })

const fileFn = (value = "", options?: { accept?: string; label?: string }) =>
  makeDescriptor("file", typeof value === "string" ? value : "", options)
export const File = Object.assign(fileFn, { default: fileFn })

const fieldFn = (options?: { column?: string; label?: string }) =>
  makeDescriptor("field", options?.column ?? "", options)
export const Field = Object.assign(fieldFn, {
  default: fieldFn,
  readData(
    field: ShanhaibiFieldHandle | null | undefined,
    callback: (values: unknown[]) => void,
    options?: ReadDataOptions,
  ) {
    if (field && typeof field.readData === "function") {
      return field.readData(callback, options)
    }
    callback([])
    return () => {}
  },
  async readDataAsync(
    field: ShanhaibiFieldHandle | null | undefined,
    options?: ReadDataOptions,
  ): Promise<unknown[]> {
    if (field && typeof field.readDataAsync === "function") {
      return await field.readDataAsync(options)
    }
    return []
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
])

/**
 * Statically extracts custom properties (`Element.empty()`, `ElementArray.empty()`,
 * `Decimal.default(...)`, `Vector.default(...)`, `Select.default(...)`, `Color.default(...)`,
 * `Paragraph.default(...)`, `Font.default(...)`, `File.default(...)`, `Field.default(...)`,
 * and primitive public class fields) from an Extension script for auto-generating the
 * Inspector Custom Property Panel (`自定义属性面板`).
 */
export function extractExtensionCustomPropertyDefs(
  rawCode: string | undefined | null,
): ExtractedCustomPropDef[] {
  if (typeof rawCode !== "string" || !rawCode.trim()) return []
  const defs: ExtractedCustomPropDef[] = []
  const seen = new Set<string>()
  const addDef = (def: ExtractedCustomPropDef) => {
    if (!def.name || RESERVED_METHOD_NAMES.has(def.name) || def.name.startsWith("_")) return
    if (seen.has(def.name)) return
    seen.add(def.name)
    defs.push(def)
  }

  const lines = rawCode.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith("//") || line.startsWith("*") || line.startsWith("/*")) continue
    if (/^(?:const|let|var|function|async|export|import|return|if|for|while)\b/.test(line)) continue

    const fieldMatch = /^(?:public\s+)?([A-Za-z_$\u4e00-\u9fa5][A-Za-z0-9_$\u4e00-\u9fa5]*)\s*(?::[^=]+)?=\s*(.+?);?\s*$/.exec(
      line,
    )
    if (!fieldMatch) continue
    const name = fieldMatch[1]!.trim()
    const rhs = fieldMatch[2]!.trim()

    const elemEmptyMatch = /^Element\.empty\s*\((.*)\)$/.exec(rhs)
    if (elemEmptyMatch) {
      const lbl = /\blabel\s*:\s*["']([^"']+)["']/.exec(elemEmptyMatch[1] ?? "")?.[1]?.trim() || name
      addDef({ name, label: lbl, kind: "element", defaultValue: "" })
      continue
    }
    const elemArrMatch = /^ElementArray\.empty\s*\((.*)\)$/.exec(rhs)
    if (elemArrMatch) {
      const lbl = /\blabel\s*:\s*["']([^"']+)["']/.exec(elemArrMatch[1] ?? "")?.[1]?.trim() || name
      addDef({ name, label: lbl, kind: "elementArray", defaultValue: [] })
      continue
    }
    const descMatch =
      /^(?:new\s+)?(Decimal|Vector|Select|Color|Paragraph|Font|File|Field)(?:\.default)?\s*\((.*)\)$/.exec(
        rhs,
      )
    if (descMatch) {
      const ctorName = descMatch[1]!
      const argsSrc = descMatch[2]!.trim()
      const parseNumOption = (optKey: string): number | undefined => {
        const m = new RegExp(`\\b${optKey}\\s*:\\s*([+-]?\\d+(?:\\.\\d+)?)`).exec(argsSrc)
        return m ? Number(m[1]) : undefined
      }
      const labelMatch = /\blabel\s*:\s*["']([^"']+)["']/.exec(argsSrc)
      const label = labelMatch?.[1]?.trim() || name

      switch (ctorName) {
        case "Decimal": {
          const valMatch = /^([+-]?\d+(?:\.\d+)?)/.exec(argsSrc)
          addDef({
            name,
            label,
            kind: "decimal",
            defaultValue: valMatch ? Number(valMatch[1]) : 0,
            min: parseNumOption("min"),
            max: parseNumOption("max"),
            step: parseNumOption("step"),
          })
          break
        }
        case "Vector": {
          const vecMatch = /^\[([^\]]*)\]/.exec(argsSrc)
          const vec = vecMatch
            ? vecMatch[1]!
                .split(",")
                .map((s) => Number(s.trim()))
                .filter((n) => Number.isFinite(n))
            : [0, 0, 0]
          addDef({
            name,
            label,
            kind: "vector",
            defaultValue: vec.length > 0 ? vec : [0, 0, 0],
            min: parseNumOption("min"),
            max: parseNumOption("max"),
            step: parseNumOption("step"),
          })
          break
        }
        case "Select": {
          const strMatch = /^["']([^"']*)["']/.exec(argsSrc)
          const numMatch = !strMatch ? /^([+-]?\d+(?:\.\d+)?)/.exec(argsSrc) : null
          const defaultVal = strMatch ? strMatch[1]! : numMatch ? Number(numMatch[1]) : ""
          const options: Array<{ label: string; value: string | number }> = []
          const optPairRe = /\{\s*label\s*:\s*["']([^"']+)["']\s*,\s*value\s*:\s*(?:["']([^"']*)["']|([+-]?\d+(?:\.\d+)?))\s*\}/g
          let pm: RegExpExecArray | null
          while ((pm = optPairRe.exec(argsSrc)) !== null) {
            options.push({
              label: pm[1]!,
              value: pm[2] !== undefined ? pm[2] : Number(pm[3]),
            })
          }
          addDef({
            name,
            label,
            kind: "select",
            defaultValue: defaultVal,
            ...(options.length > 0 ? { options } : {}),
          })
          break
        }
        case "Color": {
          const cMatch = /^["']([^"']+)["']/.exec(argsSrc)
          addDef({
            name,
            label,
            kind: "color",
            defaultValue: cMatch?.[1] || "#38bdf8",
          })
          break
        }
        case "Paragraph": {
          const pMatch = /^["']([^"']*)["']/.exec(argsSrc)
          addDef({
            name,
            label,
            kind: "paragraph",
            defaultValue: pMatch?.[1] ?? "",
          })
          break
        }
        case "Font":
          addDef({
            name,
            label,
            kind: "font",
            defaultValue: "14px sans-serif",
          })
          break
        case "File": {
          const fMatch = /^["']([^"']*)["']/.exec(argsSrc)
          const acceptMatch = /\baccept\s*:\s*["']([^"']+)["']/.exec(argsSrc)
          addDef({
            name,
            label,
            kind: "file",
            defaultValue: fMatch?.[1] ?? "",
            ...(acceptMatch?.[1] ? { accept: acceptMatch[1] } : {}),
          })
          break
        }
        case "Field": {
          const colMatch = /\bcolumn\s*:\s*["']([^"']+)["']/.exec(argsSrc)
          addDef({
            name,
            label,
            kind: "field",
            defaultValue: colMatch?.[1] ?? "",
          })
          break
        }
      }
      continue
    }

    if (rhs === "true" || rhs === "false") {
      addDef({ name, label: name, kind: "boolean", defaultValue: rhs === "true" })
    } else if (/^[+-]?\d+(?:\.\d+)?$/.test(rhs)) {
      addDef({ name, label: name, kind: "number", defaultValue: Number(rhs) })
    } else if (/^(?:"[^"]*"|'[^']*')$/.test(rhs)) {
      addDef({ name, label: name, kind: "string", defaultValue: rhs.slice(1, -1) })
    }
  }

  return defs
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
  applyLinkage: (filter: Record<string, unknown>) => void
  withdrawLinkage: () => void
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
    filter: Record<string, unknown>,
    sourceLayerId: string,
  ) => void
  onWithdrawLinkage?: (targetLayerId: string | undefined, sourceLayerId: string) => void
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
        const deliver = () => {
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
      applyLinkage(filter: Record<string, unknown>) {
        if (!filter || typeof filter !== "object") return
        const ref = getRef()
        const targetId = ref.kind === "layer" ? ref.layerId : undefined
        adapter.onApplyLinkage?.(targetId, filter, sourceLayerId)
      },
      withdrawLinkage() {
        const ref = getRef()
        const targetId = ref.kind === "layer" ? ref.layerId : undefined
        adapter.onWithdrawLinkage?.(targetId, sourceLayerId)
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

/**
 * Hydrates an instantiated `Extension` class object with `this.element`, `this.project`,
 * `this.iframe`, `this.enabled` (with `onEnable` / `onDisable` transitions), and unwraps
 * any `ShanhaibiCustomDescriptor` fields (`Decimal`, `Vector`, `Select`, `Color`, `Paragraph`,
 * `Font`, `File`, `Field`, `Element.empty()`, `ElementArray.empty()`) against `scriptSettings`.
 */
export function hydrateExtensionClassInstance(
  inst: Record<string, unknown>,
  options: {
    element: ShanhaibiElementHandle
    project: ShanhaibiProjectHandle
    settings?: Record<string, unknown>
    iframe?: HTMLIFrameElement | ShanhaibiIframeHandle | null
  },
): void {
  const { element, project, settings = {}, iframe = null } = options
  if (!inst.element) inst.element = element
  if (!inst.project) inst.project = project
  if (!inst.iframe || !isShanhaibiIframeHandle(inst.iframe)) {
    inst.iframe = ensureShanhaibiIframeHandle(iframe)
  }

  let internalEnabled = typeof inst.enabled === "boolean" ? inst.enabled : true
  delete inst.enabled
  Object.defineProperty(inst, "enabled", {
    configurable: true,
    enumerable: true,
    get() {
      return internalEnabled
    },
    set(nextVal: unknown) {
      const nextBool = Boolean(nextVal)
      if (nextBool === internalEnabled) return
      internalEnabled = nextBool
      if (nextBool) {
        if (typeof inst.onEnable === "function") {
          ;(inst.onEnable as () => void).call(inst)
        }
      } else if (typeof inst.onDisable === "function") {
        ;(inst.onDisable as () => void).call(inst)
      }
    },
  })

  for (const key of Object.keys(inst)) {
    if (RESERVED_METHOD_NAMES.has(key)) continue
    const rawVal = inst[key]
    const hasSetting = Object.prototype.hasOwnProperty.call(settings, key)
    const settingVal = settings[key]

    if (
      rawVal &&
      typeof rawVal === "object" &&
      (rawVal as { __isElementEmptyHandle?: unknown }).__isElementEmptyHandle === true
    ) {
      if (typeof settingVal === "string" && settingVal.trim()) {
        ;(rawVal as ShanhaibiElementHandle).bindTarget(settingVal.trim())
      }
      continue
    }

    if (
      rawVal &&
      typeof rawVal === "object" &&
      (rawVal as { __isElementArrayHandle?: unknown }).__isElementArrayHandle === true
    ) {
      const targetIds = Array.isArray(settingVal)
        ? settingVal.map((x) => String(x))
        : typeof settingVal === "string" && settingVal.trim()
          ? settingVal.split(",").map((s) => s.trim())
          : []
      if (targetIds.length > 0) {
        ;(rawVal as ShanhaibiElementArrayHandle).bindTargets(targetIds)
      }
      continue
    }

    if (isShanhaibiCustomDescriptor(rawVal)) {
      switch (rawVal.descriptorKind) {
        case "file": {
          const url =
            typeof settingVal === "string" && settingVal
              ? settingVal
              : typeof rawVal.defaultValue === "string"
                ? rawVal.defaultValue
                : ""
          inst[key] = createShanhaibiFileHandle(url)
          break
        }
        case "field": {
          const col =
            typeof settingVal === "string" && settingVal
              ? settingVal
              : typeof rawVal.defaultValue === "string"
                ? rawVal.defaultValue
                : ""
          inst[key] = createShanhaibiFieldHandle(col, () => element)
          break
        }
        case "decimal":
          inst[key] =
            hasSetting && Number.isFinite(Number(settingVal))
              ? Number(settingVal)
              : rawVal.defaultValue
          break
        case "vector":
          inst[key] = Array.isArray(settingVal)
            ? settingVal.map((n) => (Number.isFinite(Number(n)) ? Number(n) : 0))
            : structuredClone(rawVal.defaultValue)
          break
        default:
          inst[key] = hasSetting && settingVal !== undefined ? settingVal : rawVal.defaultValue
          break
      }
      continue
    }

    if (hasSetting && settingVal !== undefined) {
      if (typeof rawVal === "number" && Number.isFinite(Number(settingVal))) {
        inst[key] = Number(settingVal)
      } else if (typeof rawVal === "boolean") {
        inst[key] = Boolean(settingVal)
      } else if (typeof rawVal === "string" && typeof settingVal === "string") {
        inst[key] = settingVal
      }
    }
  }
}

/**
 * Applies a live custom property update to an active `Extension` instance and fires `onPropertyChanged(key)`.
 */
export function applyExtensionPropertyChange(
  inst: unknown,
  property: string,
  nextValue: unknown,
): void {
  if (!inst || typeof inst !== "object") return
  const rec = inst as Record<string, unknown>
  const cur = rec[property]
  if (
    cur &&
    typeof cur === "object" &&
    (cur as { __isElementEmptyHandle?: unknown }).__isElementEmptyHandle === true
  ) {
    ;(cur as ShanhaibiElementHandle).bindTarget(
      typeof nextValue === "string" ? nextValue : undefined,
    )
  } else if (
    cur &&
    typeof cur === "object" &&
    (cur as { __isElementArrayHandle?: unknown }).__isElementArrayHandle === true
  ) {
    const ids = Array.isArray(nextValue)
      ? nextValue.map(String)
      : typeof nextValue === "string"
        ? nextValue.split(",").map((s) => s.trim())
        : []
    ;(cur as ShanhaibiElementArrayHandle).bindTargets(ids)
  } else if (
    cur &&
    typeof cur === "object" &&
    (cur as { __isShanhaibiFileHandle?: unknown }).__isShanhaibiFileHandle === true
  ) {
    ;(cur as ShanhaibiFileHandle).value = typeof nextValue === "string" ? nextValue : ""
  } else if (
    cur &&
    typeof cur === "object" &&
    (cur as { __isShanhaibiFieldHandle?: unknown }).__isShanhaibiFieldHandle === true
  ) {
    ;(cur as ShanhaibiFieldHandle).column = typeof nextValue === "string" ? nextValue : ""
  } else {
    rec[property] = nextValue
  }
  if (typeof rec.onPropertyChanged === "function") {
    ;(rec.onPropertyChanged as (prop: string, val?: unknown) => void).call(
      rec,
      property,
      nextValue,
    )
  }
}

/**
 * Creates a dual-purpose `Extension` constructor + static namespace object supporting BOTH:
 * - `export default class MyScript extends Extension { ... }`
 * - `Extension.emit(...)`, `Extension.on(...)`, `Extension.getParams()`, etc.
 */
export function createDualExtensionClass<TStatic extends Record<string, unknown>>(
  staticApi: TStatic,
  defaults: {
    element: ShanhaibiElementHandle
    project: ShanhaibiProjectHandle
    iframe?: HTMLIFrameElement | ShanhaibiIframeHandle | null
  },
): TStatic & (new () => Record<string, unknown>) {
  const defaultIframe = ensureShanhaibiIframeHandle(defaults.iframe ?? null)
  class ShanhaibiExtensionBase {
    element: ShanhaibiElementHandle = defaults.element
    project: ShanhaibiProjectHandle = defaults.project
    iframe: ShanhaibiIframeHandle = defaultIframe
    enabled = true
  }
  return Object.assign(ShanhaibiExtensionBase, staticApi) as unknown as TStatic &
    (new () => Record<string, unknown>)
}
