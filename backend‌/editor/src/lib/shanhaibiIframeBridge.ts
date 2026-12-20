/**
 * Pure-TypeScript ShanHaiBi `iframe` / `window.postMessage` System Integration Bridge.
 *
 * ZERO React, shadcn, or static kit JSON imports (100% publish-bundle & SSR safe).
 * Replicates official ShanHaiBi `v4.7.14` 《系统集成 / 用iframe方式集成山海鲸 / 内外网页通信》
 * (`yrv41w`, `oymtalfycysxrbdn`, `rn0kqrf90c3ll3o4`):
 * 1. Broadcasts inbound `postMessage` payloads to all mounted `Extension` scripts listening via
 *    `this.element.addEventListener("message", (ev) => { const { data, origin, source } = ev; ... })`,
 *    wrapping `source.postMessage(reply)` so single-argument `source.postMessage("Got it")` works
 *    without throwing a DOM 2-argument `TypeError`.
 * 2. Executes zero-code `{ action: "setOption", data: { elementUID, optionPath | optionPaths, optionValue } }`
 *    against 2D charts/widgets, 3D WhaleTwin scenes (`["...", "scene"]` -> `["daytime"]` / `["worldOrigin"]`),
 *    and 3D nodes.
 * 3. Supports system-integration commands: `getOption`, `setVariable` / `setParam`, `switchBoard` /
 *    `navigateBoard`, `switchCamera` / `flyToCameraPreset`, `emitEvent` / `triggerInteraction`, `refreshData`.
 * 4. Emits outbound notifications (`ready`, `boardChange`, `elementClick`, `optionValue`) to `window.parent`
 *    when embedded inside a host `<iframe>`.
 */

import type {
  ScriptOptionPath,
  createShanhaibiBoardScriptRegistry,
} from "@/lib/shanhaibiScriptRuntime"

export type ShanhaibiScriptRegistryLike = Pick<
  ReturnType<typeof createShanhaibiBoardScriptRegistry>,
  | "project"
  | "resolveElementByUidPath"
  | "broadcastExternalMessage"
  | "dispatchEventToTarget"
>

export interface InboundMessageLike {
  data: unknown
  origin?: string
  source?:
    | MessageEventSource
    | {
        postMessage?: (message: unknown, targetOrigin: string) => void
      }
    | null
}

export interface ShanhaibiIframeBridgeDeps {
  getRegistry: () => ShanhaibiScriptRegistryLike | null
  allowedOrigins?: readonly string[]
  currentWindow?: unknown
  postToParent?: (payload: unknown, targetOrigin?: string) => void
  onAfterMutation?: () => void
  onSwitchBoard?: (target: { boardId?: string; boardName?: string; index?: number }) => void
  onControlCamera?: (cmd: { cameraId: string; presetId?: string; durationSec?: number }) => void
  onTriggerInteraction?: (cmd: {
    elementUID?: string | readonly string[]
    eventName: string
    payload?: unknown
  }) => void
  onRefreshData?: (sourceId?: string) => void
}

export interface ShanhaibiPostMessageHandleResult {
  handled: boolean
  action?: string
  scriptListenersNotified: number
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === "object" && !Array.isArray(val))
}

function isOriginPermitted(origin: string, allowedOrigins?: readonly string[]): boolean {
  if (!allowedOrigins || allowedOrigins.length === 0) return true
  if (allowedOrigins.includes("*")) return true
  if (!origin) return false
  return allowedOrigins.some((allowed) => {
    const clean = allowed.trim().replace(/\/+$/, "")
    return clean === "*" || clean === origin.replace(/\/+$/, "")
  })
}

function normalizeInboundOptionPath(data: Record<string, unknown>): ScriptOptionPath | null {
  const raw = data.optionPath ?? data.optionPaths ?? data.path
  if (typeof raw === "string" && raw.trim()) return raw.trim()
  if (Array.isArray(raw) && raw.length > 0) {
    return raw.map((item) => String(item))
  }
  return null
}

function normalizeElementUid(raw: unknown): string | string[] | undefined {
  if (typeof raw === "string" && raw.trim()) return raw.trim()
  if (Array.isArray(raw)) {
    const list = raw.map((item) => String(item).trim()).filter(Boolean)
    return list.length > 0 ? list : undefined
  }
  return undefined
}

function shouldIgnoreFrameworkNoise(data: unknown): boolean {
  if (!isPlainObject(data)) return false
  if (typeof data.source === "string") {
    if (
      data.source === "shanhaibi" ||
      data.source.startsWith("react-devtools") ||
      data.source.startsWith("vite-")
    ) {
      return true
    }
  }
  if (data.type === "webpackOk" || data.type === "vite:hmr") return true
  return false
}

/**
 * Pure synchronous processor for an inbound `window.postMessage` event.
 */
export function handleShanhaibiInboundPostMessage(
  ev: InboundMessageLike,
  deps: ShanhaibiIframeBridgeDeps,
): ShanhaibiPostMessageHandleResult {
  if (deps.currentWindow && ev.source && ev.source === deps.currentWindow) {
    return { handled: false, scriptListenersNotified: 0 }
  }
  const origin = typeof ev.origin === "string" ? ev.origin : ""
  if (!isOriginPermitted(origin, deps.allowedOrigins)) {
    return { handled: false, scriptListenersNotified: 0 }
  }

  let parsedData: unknown = ev.data
  if (typeof parsedData === "string") {
    const trimmed = parsedData.trim()
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        parsedData = JSON.parse(trimmed)
      } catch {
        // Keep raw string payload if not JSON
      }
    }
  }

  if (shouldIgnoreFrameworkNoise(parsedData)) {
    return { handled: false, scriptListenersNotified: 0 }
  }

  const registry = deps.getRegistry()
  if (!registry) {
    return { handled: false, scriptListenersNotified: 0 }
  }

  const replyOrigin = origin && origin !== "null" ? origin : "*"
  const rawSource = ev.source as {
    postMessage?: (message: unknown, targetOrigin: string) => void
  } | null | undefined
  const wrappedSource =
    rawSource && typeof rawSource.postMessage === "function"
      ? {
          postMessage(msg: unknown, targetOrigin = replyOrigin) {
            rawSource.postMessage!(msg, targetOrigin)
          },
        }
      : deps.postToParent
        ? {
            postMessage(msg: unknown, targetOrigin = replyOrigin) {
              deps.postToParent!(msg, targetOrigin)
            },
          }
        : null

  // 1. Always deliver external `message` event to any mounted Extension listening via `addEventListener("message", ...)`.
  const scriptListenersNotified = registry.broadcastExternalMessage({
    data: parsedData,
    origin,
    source: wrappedSource,
  })

  if (!isPlainObject(parsedData) || typeof parsedData.action !== "string") {
    return {
      handled: scriptListenersNotified > 0,
      scriptListenersNotified,
    }
  }

  const action = parsedData.action.trim()
  const payload = isPlainObject(parsedData.data) ? parsedData.data : parsedData

  switch (action) {
    case "setOption": {
      const uid = normalizeElementUid(payload.elementUID ?? payload.elementUid ?? payload.target)
      const optPath = normalizeInboundOptionPath(payload)
      if (!uid || !optPath) {
        return { handled: scriptListenersNotified > 0, action, scriptListenersNotified }
      }
      const elem = registry.resolveElementByUidPath(uid)
      if (elem.isEmpty()) {
        return { handled: scriptListenersNotified > 0, action, scriptListenersNotified }
      }
      elem.setOption(optPath, payload.optionValue ?? payload.value)
      deps.onAfterMutation?.()
      return { handled: true, action, scriptListenersNotified }
    }

    case "getOption": {
      const uid = normalizeElementUid(payload.elementUID ?? payload.elementUid ?? payload.target)
      const optPath = normalizeInboundOptionPath(payload)
      const elem = uid ? registry.resolveElementByUidPath(uid) : null
      const value = elem && !elem.isEmpty() ? elem.getOption(optPath ?? undefined) : undefined
      wrappedSource?.postMessage({
        source: "shanhaibi",
        event: "optionValue",
        requestId: payload.requestId ?? null,
        elementUID: uid ?? null,
        optionPath: optPath,
        value,
      })
      return { handled: true, action, scriptListenersNotified }
    }

    case "setVariable":
    case "setParam": {
      const key =
        typeof payload.key === "string"
          ? payload.key.trim()
          : typeof payload.name === "string"
            ? payload.name.trim()
            : ""
      if (!key) return { handled: scriptListenersNotified > 0, action, scriptListenersNotified }
      const val = payload.value !== undefined ? String(payload.value) : ""
      registry.project.setVariable(key, val)
      deps.onAfterMutation?.()
      return { handled: true, action, scriptListenersNotified }
    }

    case "switchBoard":
    case "navigateBoard": {
      const boardId = typeof payload.boardId === "string" ? payload.boardId.trim() : undefined
      const boardName = typeof payload.boardName === "string" ? payload.boardName.trim() : undefined
      const index =
        typeof payload.index === "number" && Number.isFinite(payload.index)
          ? Math.trunc(payload.index)
          : undefined
      deps.onSwitchBoard?.({ boardId, boardName, index })
      return { handled: true, action, scriptListenersNotified }
    }

    case "switchCamera":
    case "flyToCameraPreset": {
      const cameraId = typeof payload.cameraId === "string" ? payload.cameraId.trim() : ""
      if (!cameraId) {
        return { handled: scriptListenersNotified > 0, action, scriptListenersNotified }
      }
      const presetId = typeof payload.presetId === "string" ? payload.presetId.trim() : undefined
      const durationSec =
        typeof payload.durationSec === "number" && Number.isFinite(payload.durationSec)
          ? payload.durationSec
          : undefined
      deps.onControlCamera?.({ cameraId, presetId, durationSec })
      return { handled: true, action, scriptListenersNotified }
    }

    case "emitEvent":
    case "triggerInteraction": {
      const eventName =
        typeof payload.eventName === "string"
          ? payload.eventName.trim()
          : typeof payload.event === "string"
            ? payload.event.trim()
            : ""
      if (!eventName) {
        return { handled: scriptListenersNotified > 0, action, scriptListenersNotified }
      }
      const uid = normalizeElementUid(payload.elementUID ?? payload.elementUid ?? payload.target)
      if (uid) {
        const elem = registry.resolveElementByUidPath(uid)
        if (!elem.isEmpty()) {
          elem.emit(eventName, payload.payload ?? payload.data)
        }
      }
      deps.onTriggerInteraction?.({
        elementUID: uid,
        eventName,
        payload: payload.payload ?? payload.data,
      })
      deps.onAfterMutation?.()
      return { handled: true, action, scriptListenersNotified }
    }

    case "refreshData": {
      const sourceId = typeof payload.sourceId === "string" ? payload.sourceId.trim() : undefined
      deps.onRefreshData?.(sourceId)
      return { handled: true, action, scriptListenersNotified }
    }

    default:
      return {
        handled: scriptListenersNotified > 0,
        action,
        scriptListenersNotified,
      }
  }
}

export interface InstalledShanhaibiIframeBridge {
  notifyParent: (event: string, data?: Record<string, unknown>) => void
  dispose: () => void
}

/**
 * Attaches the bidirectional `window.postMessage` integration bridge in Preview or Published runtime.
 */
export function installShanhaibiIframeBridge(
  deps: Omit<ShanhaibiIframeBridgeDeps, "currentWindow" | "postToParent">,
): InstalledShanhaibiIframeBridge {
  const win = typeof window !== "undefined" ? window : null
  const hasWindow = Boolean(win && typeof win.addEventListener === "function")
  const isEmbeddedInIframe = Boolean(hasWindow && win && win.parent && win.parent !== win)

  const postToParent = (payload: unknown, targetOrigin = "*") => {
    if (!isEmbeddedInIframe || !win) return
    try {
      win.parent.postMessage(payload, targetOrigin)
    } catch {
      // ignore cross-origin parent frame restrictions
    }
  }

  const notifyParent = (event: string, data: Record<string, unknown> = {}) => {
    postToParent({
      source: "shanhaibi",
      event,
      data,
    })
  }

  if (!hasWindow) {
    return {
      notifyParent: () => {},
      dispose: () => {},
    }
  }

  const onMessage = (ev: MessageEvent) => {
    handleShanhaibiInboundPostMessage(ev, {
      ...deps,
      currentWindow: win ?? undefined,
      postToParent,
    })
  }

  win!.addEventListener("message", onMessage)

  const reg = deps.getRegistry()
  notifyParent("ready", {
    projectName: reg?.project.name ?? "",
  })

  return {
    notifyParent,
    dispose() {
      win?.removeEventListener?.("message", onMessage)
    },
  }
}

export interface CoturnPortConfigInput {
  /** `username:password` credential pair (official default example: `"ycykj:ycykj"`). */
  userPass?: string
  /** Public server IP or hostname (`server-name` / `realm` / external TURN endpoint). */
  publicIp?: string
  /** Local interface IP (`listening-ip` / `relay-ip`, official example: `"192.168.31.132"`). */
  localIp?: string
  /** CoTURN listening UDP/TCP port (official default: `3478`). */
  port?: number
}

/**
 * Formats an official ShanHaiBi `v4.7.14` CoTURN URI per chapter `rimuty250n0sph96`
 * (`用户名:密码@turn:服务器IP:端口`, e.g. `ycykj:ycykj@turn:192.168.31.132:3478`).
 */
export function buildOfficialCoturnTurnUri(params: {
  userPass?: string
  host: string
  port?: number
}): string {
  const cleanHost = params.host.trim().replace(/^turn:/i, "") || "127.0.0.1"
  const port =
    typeof params.port === "number" && Number.isFinite(params.port) && params.port >= 1 && params.port <= 65535
      ? Math.trunc(params.port)
      : 3478
  const cred = (params.userPass ?? "").trim()
  const hostWithPort = /:\d+$/.test(cleanHost) ? cleanHost : `${cleanHost}:${port}`
  return cred ? `${cred}@turn:${hostWithPort}` : `turn:${hostWithPort}`
}

/**
 * Generates a CoTURN `turnserver.conf` matching official ShanHaiBi chapter `云渲染如何设置端口？`
 * (`rimuty250n0sph96`, default listening UDP/TCP port `3478`).
 */
export function buildCoturnServerConfText(input: CoturnPortConfigInput): string {
  const port =
    typeof input.port === "number" && Number.isFinite(input.port) && input.port >= 1 && input.port <= 65535
      ? Math.trunc(input.port)
      : 3478
  const localIp = (input.localIp ?? "").trim() || "192.168.31.132"
  const publicIp = (input.publicIp ?? "").trim() || localIp
  const userPass = (input.userPass ?? "").trim() || "ycykj:ycykj"

  const lines = [
    "# ShanHaiBi WhaleTwin CoTURN Relay Configuration (Official Manual rimuty250n0sph96)",
    `listening-port=${port}`,
    `listening-ip=${localIp}`,
    `relay-ip=${localIp}`,
    ...(publicIp !== localIp ? [`external-ip=${publicIp}/${localIp}`] : []),
    `server-name=${publicIp}`,
    `realm=${publicIp}`,
    "fingerprint",
    "lt-cred-mech",
    `user=${userPass}`,
    "min-port=49152",
    "max-port=65535",
    "no-cli",
    "",
  ]
  return lines.join("\n")
}

function escapeHtmlText(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

/**
 * Generates a standalone HTML5 host system integration testbench (`*-iframe-demo.html`)
 * per official ShanHaiBi chapters `用iframe方式集成山海鲸` (`yrv41w`) and `内外网页通信` (`oymtalfycysxrbdn`).
 */
export function buildShanhaibiIframeHostDemoHtml(params: {
  projectTitle: string
  embedUrl: string
}): string {
  const title = escapeHtmlText(params.projectTitle.trim() || "山海鲸数字孪生大屏")
  const safeUrl = escapeHtmlText(params.embedUrl.trim() || "http://127.0.0.1:8080/publish/")
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title} - iframe + postMessage 宿主集成联调台</title>
  <style>
    :root { color-scheme: dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; background: #0b0f19; color: #e2e8f0; display: grid; grid-template-columns: 1fr 340px; height: 100vh; overflow: hidden; }
    main { display: flex; flex-direction: column; min-width: 0; border-right: 1px solid #1e293b; }
    header { display: flex; align-items: center; gap: 8px; padding: 10px 14px; background: #111827; border-bottom: 1px solid #1e293b; font-size: 12px; }
    header input { flex: 1; background: #0f172a; color: #f8fafc; border: 1px solid #334155; border-radius: 4px; padding: 5px 8px; font-size: 12px; }
    iframe { flex: 1; width: 100%; border: 0; background: #000; }
    aside { display: flex; flex-direction: column; gap: 10px; padding: 12px; background: #0f172a; overflow-y: auto; font-size: 12px; }
    h2 { margin: 0; font-size: 13px; color: #38bdf8; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
    button { cursor: pointer; background: #1e293b; color: #e2e8f0; border: 1px solid #334155; border-radius: 4px; padding: 6px 8px; font-size: 11px; text-align: left; }
    button:hover { background: #334155; border-color: #38bdf8; }
    textarea { width: 100%; min-height: 76px; background: #020617; color: #a5f3fc; border: 1px solid #334155; border-radius: 4px; padding: 6px; font-family: ui-monospace, monospace; font-size: 11px; }
    pre { flex: 1; margin: 0; background: #020617; border: 1px solid #1e293b; border-radius: 4px; padding: 8px; overflow: auto; font-size: 11px; color: #94a3b8; white-space: pre-wrap; word-break: break-all; }
  </style>
</head>
<body>
  <main>
    <header>
      <strong>${title}</strong>
      <input id="embed-url" value="${safeUrl}" aria-label="嵌入地址" />
      <button type="button" id="reload-btn">加载大屏</button>
    </header>
    <iframe id="shb-frame" src="${safeUrl}" allow="fullscreen; autoplay; clipboard-read; clipboard-write"></iframe>
  </main>
  <aside>
    <h2>1. 快捷 postMessage 指令</h2>
    <div class="grid">
      <button type="button" data-cmd="hello">发送普通文本消息</button>
      <button type="button" data-cmd="noon">3D 日照: 正午 12:30</button>
      <button type="button" data-cmd="night">3D 日照: 夜景 21:00</button>
      <button type="button" data-cmd="getOpt">读取场景配置 (getOption)</button>
      <button type="button" data-cmd="board0">切换至看板 1</button>
      <button type="button" data-cmd="board1">切换至看板 2</button>
      <button type="button" data-cmd="cam">切换 3D 预设机位</button>
      <button type="button" data-cmd="var">设置全局变量 floor=03F</button>
      <button type="button" data-cmd="refresh">刷新实时数据源</button>
    </div>
    <h2>2. 自定义 JSON 指令载荷</h2>
    <textarea id="custom-json">{
  "action": "setOption",
  "data": {
    "elementUID": ["__scene__", "scene"],
    "optionPath": ["daytime"],
    "optionValue": 16.5
  }
}</textarea>
    <button type="button" id="send-custom-btn">发送自定义 JSON 到 iframe</button>
    <h2>3. 大屏回传消息日志 (ready / boardChange / elementClick)</h2>
    <pre id="msg-log">[等待 iframe ready 消息...]</pre>
  </aside>
  <script>
    const frame = document.getElementById("shb-frame");
    const urlInput = document.getElementById("embed-url");
    const logEl = document.getElementById("msg-log");
    function appendLog(tag, payload) {
      const ts = new Date().toLocaleTimeString();
      const text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
      logEl.textContent = "[" + ts + "] " + tag + ":\\n" + text + "\\n\\n" + logEl.textContent;
    }
    function sendToTwin(payload) {
      if (!frame.contentWindow) return;
      frame.contentWindow.postMessage(payload, "*");
      appendLog("OUT -> iframe", payload);
    }
    document.getElementById("reload-btn").addEventListener("click", () => {
      frame.src = urlInput.value.trim();
    });
    document.getElementById("send-custom-btn").addEventListener("click", () => {
      try {
        sendToTwin(JSON.parse(document.getElementById("custom-json").value));
      } catch (err) {
        appendLog("JSON 解析错误", String(err));
      }
    });
    const PRESETS = {
      hello: "Hello WhaleTwin Host!",
      noon: { action: "setOption", data: { elementUID: ["__scene__", "scene"], optionPath: ["daytime"], optionValue: 12.5 } },
      night: { action: "setOption", data: { elementUID: ["__scene__", "scene"], optionPath: ["daytime"], optionValue: 21.0 } },
      getOpt: { action: "getOption", data: { requestId: "req-daytime", elementUID: ["__scene__", "scene"], optionPath: ["daytime"] } },
      board0: { action: "switchBoard", data: { index: 0 } },
      board1: { action: "switchBoard", data: { index: 1 } },
      cam: { action: "switchCamera", data: { cameraId: "main-camera", durationSec: 1.0 } },
      var: { action: "setVariable", data: { key: "activeFloor", value: "03F" } },
      refresh: { action: "refreshData", data: {} }
    };
    document.querySelectorAll("[data-cmd]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-cmd");
        if (key && PRESETS[key] !== undefined) sendToTwin(PRESETS[key]);
      });
    });
    window.addEventListener("message", (ev) => {
      appendLog("IN <- " + (ev.origin || "iframe"), ev.data);
    });
  </script>
</body>
</html>
`
}
