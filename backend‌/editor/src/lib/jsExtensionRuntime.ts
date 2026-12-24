/**
 * Pure-TypeScript ES6 JavaScript `Extension` Class Sandbox Runtime (`DEF-SCRIPT-01`).
 *
 * ZERO React/DOM dependencies (publish-safe & SSR-safe).
 * Supports ShanHaiBi official ES6 JavaScript `Extension` scripts alongside Lua 5.4:
 * - Language detection (`// @lang: js` / `// @lang: es6` / ES6 class markers)
 * - Safe syntax validation without executing user code
 * - Custom property descriptor extraction (`Decimal`, `Color`, `Field`, `Select`, `Font`, `Paragraph`, `Vector`, `File`)
 * - Sandboxed `JsExtensionHost` lifecycle (`init`, `onMount`/`mounted`, `onUpdate`, `onDataChange`, `onClick`, `onDestroy`/`destroy`)
 *   with dangerous globals shadowed (`window`, `document`, `globalThis`, `localStorage`, `eval`, `Function`)
 *   and tracked timers disposed cleanly on `dispose()`.
 */

import {
  Color,
  Decimal,
  Field,
  File,
  Font,
  Paragraph,
  Paths,
  Select,
  Vector,
  createElementArrayConstructor,
  type ExtractedCustomPropDef,
  type ShanhaibiElementHandle,
} from "@/lib/shanhaibiScriptRuntime"

export type ScriptLanguage = "lua" | "js"

export const DEFAULT_JS_EXTENSION_TEMPLATE = `// @lang: js
// 标准 ES6 JavaScript Extension 二次开发模板（兼容山海鲸官方 Extension 生命周期）
export default class CustomExtension extends Extension {
  label = Decimal("告警阈值", 80)
  accent = Color("强调色", "#38bdf8")

  onMount() {
    console.log("JS Extension mounted:", this.element?.name ?? "root")
  }

  onDataChange(rows) {
    if (Array.isArray(rows) && rows.length > 0) {
      console.log("JS Extension rows:", rows.length)
    }
  }

  onDestroy() {
    console.log("JS Extension destroyed")
  }
}
`

export const JS_SELECTION_TRANSFER_TEMPLATE = `// @lang: js
// 选中传递 ES6 JavaScript Extension 模板
export default class SelectionTransferExtension extends Extension {
  onClick(payload) {
    const val = payload?.category ?? payload?.value ?? ""
    if (val) {
      this.applySelection(this.element?.id ?? "", [{ name: "category", value: val }])
    } else {
      this.withdrawSelection(this.element?.id ?? "")
    }
  }
}
`

export const OFFICIAL_JS_SCRIPT_TEMPLATES = [
  {
    id: "js-ext-lifecycle",
    name: "JS Extension 生命周期",
    category: "入门基础" as const,
    code: DEFAULT_JS_EXTENSION_TEMPLATE,
  },
  {
    id: "js-ext-selection",
    name: "JS 选中传递扩展",
    category: "交互与网络" as const,
    code: JS_SELECTION_TRANSFER_TEMPLATE,
  },
] as const

const JS_LANG_PRAGMA_RE = /^\s*\/\/\s*@lang:\s*(?:js|javascript|es6)\b/im
const LUA_LANG_PRAGMA_RE = /^\s*--\s*@lang:\s*(?:lua5\.4|lua54|lua)\b/im
const JS_EXT_CLASS_RE = /\bclass\s+[A-Za-z_$][\w$]*\s+extends\s+Extension\b/
const JS_EXPORT_DEFAULT_RE = /\bexport\s+default\b/
const JS_IMPORT_RE = /^\s*import\s+[\s\S]*?\s+from\s+["'][^"']+["'];?\s*$/gm

/**
 * Determine whether a script should execute under Lua 5.4 or ES6 JavaScript `Extension`.
 */
export function detectScriptLanguage(code: string | undefined | null): ScriptLanguage {
  if (typeof code !== "string" || !code.trim()) return "lua"
  if (JS_LANG_PRAGMA_RE.test(code)) return "js"
  if (LUA_LANG_PRAGMA_RE.test(code)) return "lua"
  const trimmed = code.trim()
  if (
    JS_EXT_CLASS_RE.test(trimmed) ||
    JS_EXPORT_DEFAULT_RE.test(trimmed) ||
    /\bfunction\s+[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{/.test(trimmed) ||
    (/^\s*\/\//.test(trimmed) && /\b(?:const|let)\s+[A-Za-z_$][\w$]*\s*=/.test(trimmed))
  ) {
    return "js"
  }
  return "lua"
}

/**
 * Rewrite ES module syntax into a function body that returns the exported `Extension` class/object.
 */
function transformJsModuleToBody(rawCode: string): string {
  const withoutImports = rawCode
    .replace(/^\uFEFF/, "")
    .replace(JS_IMPORT_RE, "")
  if (/\bexport\s+default\s+class\b/.test(withoutImports)) {
    return withoutImports.replace(/\bexport\s+default\s+class\b/, "return class")
  }
  if (/\bexport\s+default\s+function\b/.test(withoutImports)) {
    return withoutImports.replace(/\bexport\s+default\s+function\b/, "return function")
  }
  if (/\bexport\s+default\s+/.test(withoutImports)) {
    return withoutImports.replace(/\bexport\s+default\s+/, "return ")
  }
  const classMatch = /\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+Extension\b/.exec(withoutImports)
  if (classMatch?.[1]) {
    return `${withoutImports}\nreturn ${classMatch[1]};`
  }
  return withoutImports
}

/**
 * Syntax-check an ES6 JavaScript `Extension` script without executing user code.
 */
export function validateJsExtensionSyntax(rawCode: string | undefined | null): string | null {
  if (typeof rawCode !== "string" || !rawCode.trim()) return null
  try {
    const body = transformJsModuleToBody(rawCode)
    // Syntax validation only — the constructed Function is never invoked here.
    new Function(
      "Extension",
      "Decimal",
      "Color",
      "Field",
      "Select",
      "Font",
      "Paragraph",
      "Vector",
      "File",
      "Paths",
      "ElementArray",
      body,
    )
    return null
  } catch (err) {
    return err instanceof Error ? `JS 语法错误: ${err.message}` : "JS 语法错误"
  }
}

const JS_PROP_DECL_RE =
  /(?:^|[\r\n;])\s*(?:this\.)?([A-Za-z_$][\w$]*)\s*=\s*(Decimal|Color|Field|Select|Font|Paragraph|Vector|File)\s*\(\s*(?:(["'])([^"']*)\3)?(?:\s*,\s*([^)\r\n]+))?\s*\)/g

/**
 * Extract ShanHaiBi custom inspector property descriptors declared on ES6 `Extension` classes.
 */
export function extractJsExtensionCustomPropertyDefs(
  rawCode: string | undefined | null,
): ExtractedCustomPropDef[] {
  if (typeof rawCode !== "string" || !rawCode.trim()) return []
  const results: ExtractedCustomPropDef[] = []
  const seen = new Set<string>()
  JS_PROP_DECL_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = JS_PROP_DECL_RE.exec(rawCode)) !== null) {
    const key = match[1]?.trim()
    const rawKind = match[2]?.trim().toLowerCase()
    if (!key || !rawKind || seen.has(key)) continue
    seen.add(key)
    const label = match[4]?.trim() || key
    const rawDefault = match[5]?.trim()
    let defaultValue: unknown = undefined
    if (rawDefault !== undefined && rawDefault !== "") {
      if ((rawDefault.startsWith('"') && rawDefault.endsWith('"')) || (rawDefault.startsWith("'") && rawDefault.endsWith("'"))) {
        defaultValue = rawDefault.slice(1, -1)
      } else if (rawDefault === "true" || rawDefault === "false") {
        defaultValue = rawDefault === "true"
      } else if (Number.isFinite(Number(rawDefault))) {
        defaultValue = Number(rawDefault)
      } else {
        defaultValue = rawDefault
      }
    }
    results.push({
      name: key,
      label,
      kind: rawKind as ExtractedCustomPropDef["kind"],
      defaultValue,
    })
  }
  return results
}

function createEmptyFallbackElementHandle(targetId: string): ShanhaibiElementHandle {
  const handle: ShanhaibiElementHandle = {
    __isShanhaibiElement: true,
    __isElementEmptyHandle: true,
    id: targetId,
    name: targetId,
    bindTarget: () => {},
    isEmpty: () => true,
    whenMounted: () => Promise.resolve(),
    getMountedInstance: () => null,
    getExtensionInstances: () => [],
    getExtensionInstance: () => null,
    getOption: () => undefined,
    setOption: () => {},
    readData: () => () => {},
    readDataAsync: () => Promise.resolve([]),
    getFullData: () => [],
    applySelection: () => {},
    withdrawSelection: () => {},
    applyLinkage: () => {},
    withdrawLinkage: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    emit: () => 0,
    dispatchEvent: () => 0,
    getChildren: () => [],
    getParent: () => handle,
    clone: () => Promise.resolve(handle),
    remove: () => {},
  }
  return handle
}

export interface JsExtensionLogEntry {
  scriptId: string
  level: "info" | "warn" | "error"
  message: string
}

export interface JsExtensionHostAdapter {
  getElement?: (targetId: string) => ShanhaibiElementHandle | null
  project?: unknown
  applyLinkageSelection?: (
    targetId: string,
    conditions: Array<{ name: string; value: unknown }>,
    sourceScriptId: string,
  ) => void
  withdrawLinkageSelection?: (
    targetId: string,
    sourceScriptId: string,
    names?: readonly string[],
  ) => void
  setProjectParam?: (key: string, value: string) => void
  getProjectParam?: (key: string) => string | undefined
}

export interface JsExtensionHostOptions {
  adapter: JsExtensionHostAdapter
  onLog?: (entry: JsExtensionLogEntry) => void
  onError?: (entry: JsExtensionLogEntry) => void
  onTwinCommand?: (cmd: Record<string, unknown>) => void
  onEmitEvent?: (eventName: string, payload: unknown) => void
}

interface JsExtensionInstance {
  onMount?: () => void
  mounted?: () => void
  init?: () => void
  onUpdate?: (dt?: number) => void
  onDataChange?: (rows: unknown[], prevRows?: unknown[]) => void
  onClick?: (payload: unknown) => void
  onDestroy?: () => void
  destroy?: () => void
  [key: string]: unknown
}

/**
 * Sandboxed base class exposed as `Extension` inside ES6 JS extension scripts.
 */
export class ShanhaibiJsExtensionBase {
  element: ShanhaibiElementHandle | null = null
  project: unknown = null
  twin: {
    setVisible: (nodeId: string, visible: boolean) => void
    setPosition: (nodeId: string, pos: [number, number, number]) => void
    setColor: (nodeId: string, color: string) => void
    flyTo: (nodeId: string, durationSec?: number) => void
    switchState: (nodeId: string, stateName: string) => void
  }
  applySelection: (targetId: string, conditions: Array<{ name: string; value: unknown }>) => void
  withdrawSelection: (targetId: string, names?: readonly string[]) => void
  setParam: (key: string, value: string) => void
  getParam: (key: string) => string | undefined
  emit: (eventName: string, payload?: unknown) => void

  constructor(deps: {
    element: ShanhaibiElementHandle | null
    project: unknown
    twin: ShanhaibiJsExtensionBase["twin"]
    applySelection: ShanhaibiJsExtensionBase["applySelection"]
    withdrawSelection: ShanhaibiJsExtensionBase["withdrawSelection"]
    setParam: ShanhaibiJsExtensionBase["setParam"]
    getParam: ShanhaibiJsExtensionBase["getParam"]
    emit: ShanhaibiJsExtensionBase["emit"]
  }) {
    this.element = deps.element
    this.project = deps.project
    this.twin = deps.twin
    this.applySelection = deps.applySelection
    this.withdrawSelection = deps.withdrawSelection
    this.setParam = deps.setParam
    this.getParam = deps.getParam
    this.emit = deps.emit
  }
}

interface MountedJsScript {
  scriptId: string
  targetNodeId?: string
  instance: JsExtensionInstance
  timers: Set<ReturnType<typeof setTimeout>>
  intervals: Set<ReturnType<typeof setInterval>>
}

/**
 * Manages compilation, lifecycle execution, messaging, and cleanup of ES6 JS `Extension` scripts.
 */
export class JsExtensionHost {
  private readonly mounted = new Map<string, MountedJsScript>()
  private readonly options: JsExtensionHostOptions
  private disposed = false

  constructor(options: JsExtensionHostOptions) {
    this.options = options
  }

  private reportLog(scriptId: string, level: "info" | "warn" | "error", args: unknown[]): void {
    const message = args
      .map((a) => {
        if (typeof a === "string") return a
        try {
          return JSON.stringify(a)
        } catch {
          return String(a)
        }
      })
      .join(" ")
    this.options.onLog?.({ scriptId, level, message })
  }

  loadScript(scriptId: string, code: string, targetNodeId?: string): boolean {
    if (this.disposed) return false
    this.unloadScript(scriptId)
    const syntaxErr = validateJsExtensionSyntax(code)
    if (syntaxErr) {
      this.options.onError?.({ scriptId, level: "error", message: syntaxErr })
      return false
    }

    const timers = new Set<ReturnType<typeof setTimeout>>()
    const intervals = new Set<ReturnType<typeof setInterval>>()

    const safeSetTimeout = (fn: () => void, ms = 0) => {
      if (this.disposed || typeof fn !== "function") return null
      const id = setTimeout(() => {
        timers.delete(id)
        if (!this.disposed) {
          try {
            fn()
          } catch (err) {
            this.options.onError?.({
              scriptId,
              level: "error",
              message: err instanceof Error ? err.message : String(err),
            })
          }
        }
      }, Math.max(0, Number(ms) || 0))
      timers.add(id)
      return id
    }
    const safeClearTimeout = (id: ReturnType<typeof setTimeout> | null) => {
      if (id === null) return
      timers.delete(id)
      clearTimeout(id)
    }
    const safeSetInterval = (fn: () => void, ms = 1000) => {
      if (this.disposed || typeof fn !== "function") return null
      const id = setInterval(() => {
        if (this.disposed) {
          clearInterval(id)
          intervals.delete(id)
          return
        }
        try {
          fn()
        } catch (err) {
          this.options.onError?.({
            scriptId,
            level: "error",
            message: err instanceof Error ? err.message : String(err),
          })
        }
      }, Math.max(50, Number(ms) || 1000))
      intervals.add(id)
      return id
    }
    const safeClearInterval = (id: ReturnType<typeof setInterval> | null) => {
      if (id === null) return
      intervals.delete(id)
      clearInterval(id)
    }

    const safeConsole = {
      log: (...args: unknown[]) => this.reportLog(scriptId, "info", args),
      info: (...args: unknown[]) => this.reportLog(scriptId, "info", args),
      warn: (...args: unknown[]) => this.reportLog(scriptId, "warn", args),
      error: (...args: unknown[]) => this.reportLog(scriptId, "error", args),
    }

    const emitCmd = (cmd: Record<string, unknown>) => this.options.onTwinCommand?.(cmd)
    const twinApi: ShanhaibiJsExtensionBase["twin"] = {
      setVisible: (nodeId, visible) => emitCmd({ op: "set_visible", nodeId, visible }),
      setPosition: (nodeId, pos) => emitCmd({ op: "set_position", nodeId, position: pos }),
      setColor: (nodeId, color) => emitCmd({ op: "set_color", nodeId, color }),
      flyTo: (nodeId, durationSec = 1) => emitCmd({ op: "fly_to", nodeId, durationSec }),
      switchState: (nodeId, stateName) => emitCmd({ op: "switch_state", nodeId, stateName }),
    }

    const element = targetNodeId ? (this.options.adapter.getElement?.(targetNodeId) ?? null) : null
    const deps = {
      element,
      project: this.options.adapter.project ?? null,
      twin: twinApi,
      applySelection: (targetId: string, conditions: Array<{ name: string; value: unknown }>) => {
        this.options.adapter.applyLinkageSelection?.(targetId, conditions, scriptId)
      },
      withdrawSelection: (targetId: string, names?: readonly string[]) => {
        this.options.adapter.withdrawLinkageSelection?.(targetId, scriptId, names)
      },
      setParam: (key: string, value: string) => {
        this.options.adapter.setProjectParam?.(key, value)
      },
      getParam: (key: string) => this.options.adapter.getProjectParam?.(key),
      emit: (eventName: string, payload?: unknown) => {
        this.options.onEmitEvent?.(eventName, payload)
      },
    }

    class BoundExtension extends ShanhaibiJsExtensionBase {
      constructor() {
        super(deps)
      }
    }

    const ElementArray = createElementArrayConstructor(
      (targetId) =>
        this.options.adapter.getElement?.(targetId) ?? createEmptyFallbackElementHandle(targetId),
    )

    try {
      const body = transformJsModuleToBody(code)
      const factory = new Function(
        "Extension",
        "Decimal",
        "Color",
        "Field",
        "Select",
        "Font",
        "Paragraph",
        "Vector",
        "File",
        "Paths",
        "ElementArray",
        "console",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "window",
        "document",
        "globalThis",
        "localStorage",
        "sessionStorage",
        "eval",
        "Function",
        body,
      )
      const Exported = factory(
        BoundExtension,
        Decimal,
        Color,
        Field,
        Select,
        Font,
        Paragraph,
        Vector,
        File,
        Paths,
        ElementArray,
        safeConsole,
        safeSetTimeout,
        safeClearTimeout,
        safeSetInterval,
        safeClearInterval,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ) as unknown

      let instance: JsExtensionInstance | null = null
      if (typeof Exported === "function") {
        instance = new (Exported as new () => JsExtensionInstance)()
      } else if (Exported && typeof Exported === "object") {
        instance = Object.assign(new BoundExtension(), Exported) as unknown as JsExtensionInstance
      }
      if (!instance) return false

      this.mounted.set(scriptId, { scriptId, targetNodeId, instance, timers, intervals })
      instance.init?.()
      instance.onMount?.()
      instance.mounted?.()
      return true
    } catch (err) {
      for (const t of timers) clearTimeout(t)
      for (const i of intervals) clearInterval(i)
      this.options.onError?.({
        scriptId,
        level: "error",
        message: err instanceof Error ? err.message : String(err),
      })
      return false
    }
  }

  notifyDataChanged(targetNodeId: string, rows: unknown[], prevRows?: unknown[]): void {
    for (const entry of this.mounted.values()) {
      if (!entry.targetNodeId || entry.targetNodeId === targetNodeId) {
        try {
          entry.instance.onDataChange?.(rows, prevRows)
        } catch (err) {
          this.options.onError?.({
            scriptId: entry.scriptId,
            level: "error",
            message: err instanceof Error ? err.message : String(err),
          })
        }
      }
    }
  }

  dispatchClick(targetNodeId: string, payload: unknown): void {
    for (const entry of this.mounted.values()) {
      if (!entry.targetNodeId || entry.targetNodeId === targetNodeId) {
        try {
          entry.instance.onClick?.(payload)
        } catch (err) {
          this.options.onError?.({
            scriptId: entry.scriptId,
            level: "error",
            message: err instanceof Error ? err.message : String(err),
          })
        }
      }
    }
  }

  unloadScript(scriptId: string): void {
    const entry = this.mounted.get(scriptId)
    if (!entry) return
    this.mounted.delete(scriptId)
    for (const t of entry.timers) clearTimeout(t)
    for (const i of entry.intervals) clearInterval(i)
    try {
      entry.instance.onDestroy?.()
      entry.instance.destroy?.()
    } catch (err) {
      this.options.onError?.({
        scriptId,
        level: "error",
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  dispose(): void {
    this.disposed = true
    for (const id of this.mounted.keys()) {
      this.unloadScript(id)
    }
  }
}
