import { controlForLayer } from "./catalog"
import { ControlRenderer } from "./renderer"
import { EChartsOverlayRuntime } from "@/charts/echartsOverlayRuntime"
import { encodeKitSnapshot } from "@/kits/wire"
import { isWhaleTwinLayer } from "@/lib/boardRuntimeDefaults"
import type { EditableLayer } from "@/lib/editorTypes"
import type { TwinBoardInput, TwinDocumentInput, ViewportMetrics } from "@/lib/twinRenderer"
import type { Cuboid } from "@/lib/projects"

const BOARD_WIDTH = 16
const BOARD_HEIGHT = 9

type Bridge = {
  updateControl(id: string, snapshot: Uint8Array): void
  updateKit?(id: string, snapshot: Uint8Array): void
  controlChanged(id: string, kind: string, value: string | number | boolean | string[]): void
  pointerDown(x: number, y: number, button: number, shift: boolean, ctrl: boolean, space: boolean): void
  pointerMove(x: number, y: number, shift: boolean, space: boolean): void
  pointerMoveDelta?(dx: number, dy: number): void
  pointerUp(x: number, y: number, commit?: boolean): void
  pointerLeave(): void
  wheel(x: number, y: number, dx: number, dy: number, ctrl: boolean, shift: boolean): void
  chartElementClicked?(event: {
    layerId: string
    seriesIndex: number
    dataIndex: number
    category: string
    numericValue?: number
  }): void
}
type LayerEntry = {
  element: HTMLDivElement
  layer: Cuboid
  board: TwinBoardInput
  renderer?: ControlRenderer
  isEchartsOverlay?: boolean
}

function resolveMimeTypeForAsset(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith(".css")) return "text/css;charset=utf-8"
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript;charset=utf-8"
  if (lower.endsWith(".svg")) return "image/svg+xml;charset=utf-8"
  if (lower.endsWith(".json")) return "application/json;charset=utf-8"
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html;charset=utf-8"
  return "text/plain;charset=utf-8"
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function withKitRuntimeValue(
  layer: Cuboid,
  patch: { value?: string; number?: number; optionKey?: string; optionValue?: unknown },
): Cuboid {
  const prevKit = layer.kit
  const prevSource = prevKit?.source
  const prevOpts =
    prevSource && typeof prevSource.options === "object" && prevSource.options
      ? (prevSource.options as Record<string, unknown>)
      : {}
  const nextOpts =
    patch.optionKey !== undefined
      ? { ...prevOpts, [patch.optionKey]: patch.optionValue }
      : prevOpts
  return {
    ...layer,
    control: layer.control
      ? {
          ...layer.control,
          ...(patch.value !== undefined ? { value: patch.value } : {}),
          ...(patch.number !== undefined ? { number: patch.number } : {}),
        }
      : layer.control,
    kit: prevKit
      ? {
          ...prevKit,
          source: { ...prevKit.source, options: nextOpts },
        }
      : prevKit,
  }
}

function colorHex(color: Cuboid["color"]) {
  return `#${color.map((value) => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, "0")).join("")}`
}
function dimensions(board: TwinBoardInput) {
  const settings = board.settings ?? board.scene.settings
  return { width: Math.max(1, settings?.widthPx ?? 1920), height: Math.max(1, settings?.heightPx ?? 1080) }
}

function sameBoardLayers(previous: TwinBoardInput | undefined, next: TwinBoardInput) {
  if (!previous || previous.id !== next.id || previous.scene.view !== next.scene.view ||
      previous.scene.background !== next.scene.background) return false
  const before = previous.scene.cuboids ?? [], after = next.scene.cuboids ?? []
  if (before.length !== after.length) return false
  return before.every((a, index) => {
    const b = after[index]
    return a.id === b.id && a.name === b.name && a.presetId === b.presetId &&
      a.control === b.control && a.kit === b.kit && Boolean(a.chart) === Boolean(b.chart) &&
      Boolean(a.hidden) === Boolean(b.hidden) && (a.opacity ?? 1) === (b.opacity ?? 1) &&
      ((a.chart?.data as Record<string, unknown> | undefined)?.chart as Record<string, unknown> | undefined)?.__echartsOverlayActive ===
        ((b.chart?.data as Record<string, unknown> | undefined)?.chart as Record<string, unknown> | undefined)?.__echartsOverlayActive &&
      (a.rotation ?? 0) === (b.rotation ?? 0) &&
      (a.rotateX ?? 0) === (b.rotateX ?? 0) &&
      (a.rotateY ?? 0) === (b.rotateY ?? 0) &&
      (a.widgetConfig?.shouldLoad !== false) === (b.widgetConfig?.shouldLoad !== false) &&
      (a.widgetConfig?.mouseThrough === true) === (b.widgetConfig?.mouseThrough === true) &&
      (a.widgetConfig?.coverDataUrl ?? a.coverDataUrl) === (b.widgetConfig?.coverDataUrl ?? b.coverDataUrl) &&
      a.center.every((value, i) => value === b.center[i]) &&
      a.size.every((value, i) => value === b.size[i]) &&
      a.color.every((value, i) => value === b.color[i])
  })
}

/** HTML input targets on top of the single Bevy canvas. The Bevy surface paints all content. */
export class UnifiedControlOverlay {
  private canvas: HTMLCanvasElement
  private readonly bridge: Bridge
  private readonly root: HTMLDivElement
  private readonly boardClip: HTMLDivElement
  private entries: LayerEntry[] = []
  private kitTimers: number[] = []
  private blobUrls: string[] = []
  private readonly iframeElements = new Map<string, HTMLIFrameElement>()
  private readonly latestLayersById = new Map<string, Cuboid>()
  private readonly echartsRuntime = new EChartsOverlayRuntime({
    onChartClick: (ev) => this.bridge.chartElementClicked?.(ev),
  })
  private boards: TwinBoardInput[] = []
  private input?: TwinDocumentInput
  private viewport?: ViewportMetrics
  private interactive = false

  constructor(canvas: HTMLCanvasElement, bridge: Bridge) {
    this.canvas = canvas
    this.bridge = bridge
    this.root = document.createElement("div")
    this.boardClip = document.createElement("div")
    Object.assign(this.root.style, { position: "absolute", inset: "0", overflow: "hidden", pointerEvents: "none" })
    Object.assign(this.boardClip.style, { position: "absolute", overflow: "hidden", pointerEvents: "none" })
    this.root.append(this.boardClip)
    canvas.after(this.root)
  }

  setCanvas(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    if (typeof canvas.after === "function" && this.root.previousElementSibling !== canvas) {
      canvas.after(this.root)
    }
  }

  update(input: TwinDocumentInput): { ids: Set<string>; reset: boolean } {
    const boards = input.activeBoard.scene.view === "scene" ? [] :
      [input.backboard, input.activeBoard, input.foreboard].filter((board): board is TwinBoardInput => Boolean(board))
    const interactive = input.mode !== "editor"
    const changed = interactive !== this.interactive || boards.length !== this.boards.length ||
      boards.some((board, index) => {
        const previous = this.boards[index]
        const settings = board.settings ?? board.scene.settings
        const previousSettings = previous?.settings ?? previous?.scene.settings
        return !sameBoardLayers(previous, board) ||
          settings?.backgroundEnabled !== previousSettings?.backgroundEnabled ||
          settings?.backgroundMediaUrl !== previousSettings?.backgroundMediaUrl
      })
    this.input = input
    this.boards = boards
    this.interactive = interactive
    this.latestLayersById.clear()
    for (const board of boards) {
      ;(board.scene.cuboids ?? []).forEach((layer, index) => {
        const layerId = layer.id ?? `layer-${index}`
        this.latestLayersById.set(layerId, { ...layer, id: layerId })
      })
    }
    if (changed) this.rebuild()
    else {
      for (const entry of this.entries) {
        entry.board = boards.find((board) => board.id === entry.board.id) ?? entry.board
        const updatedLayer = entry.layer.id ? this.latestLayersById.get(entry.layer.id) : undefined
        if (updatedLayer) entry.layer = updatedLayer
      }
    }
    this.layout()
    return { ids: new Set(this.entries.filter((entry) => entry.renderer).map((entry) => entry.layer.id).filter((id): id is string => Boolean(id))), reset: changed }
  }

  setViewport(viewport: ViewportMetrics) { this.viewport = viewport; this.layout() }

  getIframeElement(layerId: string): HTMLIFrameElement | null {
    return this.iframeElements.get(layerId) ?? null
  }

  callLayerEcharts(layerId: string, method: string, args: unknown[]): void {
    this.echartsRuntime.call(layerId, method, args)
  }

  disposeLayerEcharts(layerId: string): void {
    this.echartsRuntime.resetLayer(layerId)
  }

  clearLayerEcharts(): void {
    this.echartsRuntime.clearAll()
  }

  private clearBlobUrls() {
    for (const url of this.blobUrls) {
      try {
        URL.revokeObjectURL(url)
      } catch {
        // ignore revoke failure
      }
    }
    this.blobUrls = []
  }

  private clearKitTimers() {
    for (const timer of this.kitTimers) window.clearInterval(timer)
    this.kitTimers = []
  }

  private mountKitNativeTarget(
    element: HTMLDivElement,
    layer: Cuboid,
    layerId: string,
    board: TwinBoardInput,
  ): boolean {
    const wt = layer.kit?.widgetType
    if (!wt) return false
    const opts =
      layer.kit?.source && typeof layer.kit.source.options === "object" && layer.kit.source.options
        ? (layer.kit.source.options as Record<string, unknown>)
        : {}

    const pushKit = (nextLayer: Cuboid) => {
      const encoded = encodeKitSnapshot({ ...nextLayer, id: layerId } as EditableLayer)
      if (encoded) this.bridge.updateKit?.(layerId, encoded.snapshot)
    }

    if (wt === "widget.basic.iframe") {
      const selectMode = opts["data-select"] === "folder" ? "folder" : "iframe"
      const frame = document.createElement("iframe")
      frame.title = layer.name ?? "iframe"
      if (frame.dataset) frame.dataset.iframeLayerId = layerId
      const allowParts: string[] = []
      if (opts.microphone === true) allowParts.push("microphone")
      if (opts.camera === true) allowParts.push("camera")
      if (allowParts.length > 0) {
        frame.allow = allowParts.join("; ")
      }
      frame.referrerPolicy = "no-referrer"

      const zoomNum = Number(opts.zoom)
      const zoom = Number.isFinite(zoomNum) && zoomNum > 0 ? zoomNum : 1
      Object.assign(frame.style, {
        position: "absolute",
        inset: "0",
        border: "0",
        background: "transparent",
        pointerEvents:
          this.interactive && !(layer.widgetConfig?.mouseThrough === true || opts["no-events"] === true)
            ? "auto"
            : "none",
        ...(Math.abs(zoom - 1) > 0.001
          ? {
              width: `${100 / zoom}%`,
              height: `${100 / zoom}%`,
              transform: `scale(${zoom})`,
              transformOrigin: "0 0",
            }
          : {
              width: "100%",
              height: "100%",
            }),
      })

      if (selectMode === "folder") {
        // Avoid allow-scripts + allow-same-origin together on srcdoc to prevent sandbox escape.
        if (opts.sandbox !== false) {
          frame.setAttribute("sandbox", "allow-scripts allow-forms allow-popups")
        }
        const folderRaw = opts["iframe-folder"]
        const folder =
          folderRaw && typeof folderRaw === "object" && !Array.isArray(folderRaw)
            ? (folderRaw as Record<string, unknown>)
            : {}
        const filesMap =
          folder.files && typeof folder.files === "object" && !Array.isArray(folder.files)
            ? (folder.files as Record<string, unknown>)
            : {}
        const relPath = typeof folder.relativePath === "string" ? folder.relativePath : "index.html"
        let html =
          typeof folder.html === "string"
            ? folder.html
            : typeof filesMap[relPath] === "string"
              ? (filesMap[relPath] as string)
              : typeof filesMap["index.html"] === "string"
                ? (filesMap["index.html"] as string)
                : ""
        if (!html) {
          for (const [k, v] of Object.entries(filesMap)) {
            if (typeof v === "string" && /\.html?$/i.test(k)) {
              html = v
              break
            }
          }
        }
        if (html && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
          const blobByAsset = new Map<string, string>()
          const rawAssetEntries: [string, string][] = []
          for (const [assetPath, assetContent] of Object.entries(filesMap)) {
            if (typeof assetContent !== "string" || /\.html?$/i.test(assetPath)) continue
            rawAssetEntries.push([assetPath, assetContent])
          }
          // First pass: create blobs for non-CSS/JS binary/static assets, then rewrite CSS url(...) & JS imports.
          for (const [assetPath, assetContent] of rawAssetEntries) {
            if (/\.(css|m?js)$/i.test(assetPath)) continue
            const blobUrl = URL.createObjectURL(
              new Blob([assetContent], { type: resolveMimeTypeForAsset(assetPath) }),
            )
            this.blobUrls.push(blobUrl)
            blobByAsset.set(assetPath.replace(/^\.?\//, ""), blobUrl)
          }
          const rewriteAssetRefs = (text: string) => {
            let out = text
            for (const [normPath, blobUrl] of blobByAsset.entries()) {
              const escaped = escapeRegExp(normPath)
              out = out.replace(
                new RegExp(`((?:src|href)\\s*=\\s*["'])(?:\\.?/)?${escaped}(["'])`, "gi"),
                `$1${blobUrl}$2`,
              )
              out = out.replace(
                new RegExp(`(url\\(\\s*["']?)(?:\\.?/)?${escaped}(["']?\\s*\\))`, "gi"),
                `$1${blobUrl}$2`,
              )
              out = out.replace(
                new RegExp(`((?:import\\s*\\(|from)\\s*["'])(?:\\.?/)?${escaped}(["'])`, "gi"),
                `$1${blobUrl}$2`,
              )
            }
            return out
          }
          for (const [assetPath, assetContent] of rawAssetEntries) {
            if (!/\.(css|m?js)$/i.test(assetPath)) continue
            const rewritten = rewriteAssetRefs(assetContent)
            const blobUrl = URL.createObjectURL(
              new Blob([rewritten], { type: resolveMimeTypeForAsset(assetPath) }),
            )
            this.blobUrls.push(blobUrl)
            blobByAsset.set(assetPath.replace(/^\.?\//, ""), blobUrl)
          }
          html = rewriteAssetRefs(html)
        }
        if (!html) {
          frame.setAttribute("sandbox", "")
          frame.srcdoc =
            "<!doctype html><html><body style=\"margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#94a3b8;font:12px/1.5 sans-serif;text-align:center;padding:12px;box-sizing:border-box\">请上传包含 index.html 的本地页面文件夹</body></html>"
        } else {
          frame.srcdoc = html
        }
        element.append(frame)
        this.iframeElements.set(layerId, frame)
        return true
      }

      const rawLink =
        opts["iframe-link"] !== undefined
          ? opts["iframe-link"]
          : (typeof opts.url === "string" && opts.url.trim() ? opts.url : undefined) ??
            (typeof layer.control?.url === "string" && layer.control.url.trim()
              ? layer.control.url
              : undefined) ??
            ""
      const rawUrl = typeof rawLink === "string" ? rawLink.trim() : ""
      if (!rawUrl) {
        frame.setAttribute("sandbox", "")
        frame.srcdoc =
          "<!doctype html><html><body style=\"margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,0.72);color:#94a3b8;font:12px/1.5 sans-serif;text-align:center;padding:12px;box-sizing:border-box\">请在右侧配置面板输入 http(s):// 网页链接或切换本地文件夹</body></html>"
        element.append(frame)
        this.iframeElements.set(layerId, frame)
        return true
      }
      try {
        const parsed = new URL(rawUrl, location.href)
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return false
        if (opts.sandbox !== false) {
          const isSameOrigin = typeof location !== "undefined" && parsed.origin === location.origin
          frame.setAttribute(
            "sandbox",
            isSameOrigin
              ? "allow-scripts allow-forms allow-popups"
              : "allow-scripts allow-forms allow-same-origin allow-popups",
          )
        }
        const hint = document.createElement("div")
        hint.textContent = "若页面无法显示，目标站点可能开启了 X-Frame-Options 或 CSP frame-ancestors 限制"
        Object.assign(hint.style, {
          position: "absolute",
          left: "8px",
          right: "8px",
          bottom: "8px",
          padding: "4px 8px",
          borderRadius: "4px",
          background: "rgba(15, 23, 42, 0.85)",
          color: "#cbd5e1",
          fontSize: "11px",
          pointerEvents: "none",
          display: "none",
        })
        frame.addEventListener("error", () => {
          hint.style.display = "block"
        })
        frame.src = parsed.href
        element.append(frame, hint)
        this.iframeElements.set(layerId, frame)
        return true
      } catch {
        return false
      }
    }

    if (wt === "widget.basic.input" || wt === "widget.basic.search") {
      const input = document.createElement("input")
      input.type = "text"
      input.autocomplete = "off"
      input.setAttribute("aria-label", layer.name ?? (wt === "widget.basic.search" ? "搜索框" : "输入框"))
      input.value = String(layer.control?.value ?? opts["current-value"] ?? "")
      const layerWidthPx = Math.max(1, layer.size[0] * (dimensions(board).width / BOARD_WIDTH))
      const showBtn = wt === "widget.basic.search" && opts["button-show"] !== false
      const btnSize0 = Array.isArray(opts["button-size"]) ? Number(opts["button-size"][0]) : NaN
      const rawBtnW = Number(opts["button-width"])
      const btnWidthPx = showBtn
        ? Math.min(
            layerWidthPx * 0.4,
            Math.max(
              24,
              Number.isFinite(rawBtnW) && rawBtnW > 0
                ? rawBtnW
                : Number.isFinite(btnSize0) && btnSize0 > 0
                  ? btnSize0
                  : 36,
            ),
          )
        : 0
      const showClear = wt === "widget.basic.search" && opts["show-clear"] !== false
      const clearBtnW = showClear ? Math.min(26, Math.max(18, Number(opts["clear-size"]) || 18)) : 0
      const rightReservePx = btnWidthPx + clearBtnW
      if (rightReservePx > 0) {
        Object.assign(input.style, {
          position: "absolute", left: "0", top: "0", bottom: "0",
          width: `${Math.max(10, 100 - (rightReservePx / layerWidthPx) * 100)}%`,
          height: "100%", margin: "0", padding: "0 6px", opacity: "0.001", border: "0", cursor: "text",
        })
        element.style.cursor = "pointer"
      } else {
        Object.assign(input.style, {
          position: "absolute", inset: "0", width: "100%", height: "100%",
          margin: "0", padding: "0 6px", opacity: "0.001", border: "0", cursor: "text",
        })
      }
      const kind = wt === "widget.basic.search" ? "search" : "input"
      let current = layer
      let isComposing = false
      const commitInputValue = (val: string, emitEvent = true) => {
        const latest = this.latestLayersById.get(layerId) ?? current
        current = withKitRuntimeValue(latest, {
          value: val,
          optionKey: "current-value",
          optionValue: val,
        })
        this.latestLayersById.set(layerId, current)
        pushKit(current)
        if (emitEvent) this.bridge.controlChanged(layerId, kind, val)
      }
      input.addEventListener("compositionstart", () => {
        isComposing = true
      })
      input.addEventListener("compositionend", () => {
        isComposing = false
        commitInputValue(input.value, true)
      })
      input.addEventListener("input", () => {
        if (isComposing) return
        commitInputValue(input.value, true)
      })
      const canvasCoords = (event: PointerEvent) => {
        const rect = this.canvas.getBoundingClientRect()
        return [event.clientX - rect.left, event.clientY - rect.top] as const
      }
      element.addEventListener("pointermove", (event) => {
        const [x, y] = canvasCoords(event)
        this.bridge.pointerMove(x, y, event.shiftKey, false)
      })
      element.addEventListener("pointerleave", () => this.bridge.pointerLeave())
      if (wt === "widget.basic.search") {
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && !isComposing) this.bridge.controlChanged(layerId, kind, input.value)
        })
        if (showClear) {
          const clearBtn = document.createElement("button")
          clearBtn.type = "button"
          clearBtn.setAttribute("aria-label", "清空搜索")
          clearBtn.title = "清空"
          Object.assign(clearBtn.style, {
            position: "absolute",
            top: "0",
            bottom: "0",
            right: `${btnWidthPx}px`,
            width: `${clearBtnW}px`,
            margin: "0",
            padding: "0",
            border: "0",
            background: "transparent",
            opacity: "0.001",
            cursor: "pointer",
          })
          clearBtn.addEventListener("click", (event) => {
            event.stopPropagation()
            input.value = ""
            commitInputValue("", true)
          })
          element.append(clearBtn)
        }
        if (showBtn) {
          element.addEventListener("pointerdown", (event) => {
            if (event.target !== element) return
            const [x, y] = canvasCoords(event)
            this.bridge.pointerDown(x, y, event.button, event.shiftKey, event.ctrlKey || event.metaKey, false)
          })
          element.addEventListener("pointerup", (event) => {
            if (event.target !== element) return
            const [x, y] = canvasCoords(event)
            this.bridge.pointerUp(x, y, true)
          })
          element.addEventListener("click", (event) => {
            if (event.target !== element) return
            this.bridge.controlChanged(layerId, "search", input.value)
          })
        }
      }
      element.append(input)
      return true
    }

    if (wt === "widget.basic.color") {
      const input = document.createElement("input")
      input.type = "color"
      input.setAttribute("aria-label", layer.name ?? "颜色")
      const rawColor = String(opts["current-value"] ?? layer.control?.value ?? "#498dffff").trim()
      const preservedAlpha =
        /^#[\da-f]{8}$/i.test(rawColor) ? rawColor.slice(7, 9).toUpperCase() : "FF"
      let alphaHex = preservedAlpha
      input.value = /^#[\da-f]{6}/i.test(rawColor) ? rawColor.slice(0, 7) : "#498dff"
      const allowAlpha = opts["allow-alpha"] !== false
      Object.assign(input.style, {
        position: "absolute", left: "0", top: "0", bottom: allowAlpha ? "20%" : "0",
        width: "100%", height: allowAlpha ? "80%" : "100%",
        margin: "0", padding: "0", opacity: "0.001", border: "0", cursor: "pointer",
      })
      let current = layer
      const emitColor = () => {
        const latest = this.latestLayersById.get(layerId) ?? current
        const hex8 = `${input.value.toUpperCase()}${alphaHex}`
        current = withKitRuntimeValue(latest, {
          value: hex8,
          optionKey: "current-value",
          optionValue: hex8,
        })
        this.latestLayersById.set(layerId, current)
        pushKit(current)
        this.bridge.controlChanged(layerId, "colorPicker", hex8)
      }
      input.addEventListener("input", emitColor)
      element.append(input)
      if (allowAlpha) {
        const alphaSlider = document.createElement("input")
        alphaSlider.type = "range"
        alphaSlider.min = "0"
        alphaSlider.max = "255"
        alphaSlider.step = "1"
        alphaSlider.value = String(Number.parseInt(alphaHex, 16) || 255)
        alphaSlider.setAttribute("aria-label", `${layer.name ?? "颜色"}透明度`)
        Object.assign(alphaSlider.style, {
          position: "absolute", left: "0", right: "0", bottom: "0", height: "20%",
          margin: "0", padding: "0", opacity: "0.001", border: "0", cursor: "ew-resize",
        })
        alphaSlider.addEventListener("input", () => {
          const v = Math.max(0, Math.min(255, Math.round(Number(alphaSlider.value) || 0)))
          alphaHex = v.toString(16).padStart(2, "0").toUpperCase()
          emitColor()
        })
        element.append(alphaSlider)
      }
      return true
    }

    if (wt === "widget.basic.upload") {
      const input = document.createElement("input")
      input.type = "file"
      input.setAttribute("aria-label", layer.name ?? "上传")
      if (typeof opts.accept === "string" && opts.accept.trim()) input.accept = opts.accept
      if (opts.multiple === true) input.multiple = true
      Object.assign(input.style, {
        position: "absolute", inset: "0", width: "100%", height: "100%",
        margin: "0", padding: "0", opacity: "0.001", border: "0", cursor: "pointer",
      })
      let current = layer
      input.addEventListener("change", () => {
        const names = Array.from(input.files ?? []).map((f) => f.name)
        const joined = names.join("、")
        current = withKitRuntimeValue(current, { value: joined })
        pushKit(current)
        this.bridge.controlChanged(layerId, "upload", names)
      })
      element.append(input)
      return true
    }

    if (wt === "widget.basic.number-slider") {
      const input = document.createElement("input")
      input.type = "range"
      input.setAttribute("aria-label", layer.name ?? "数值滑动条")
      const min = Number.isFinite(Number(opts.min)) ? Number(opts.min) : 0
      const max = Number.isFinite(Number(opts.max)) ? Math.max(min + 0.0001, Number(opts.max)) : 1
      const step = Number.isFinite(Number(opts.step)) && Number(opts.step) > 0 ? Number(opts.step) : (max - min) / 100
      const val = Number.isFinite(Number(opts["current-value"])) ? Number(opts["current-value"]) : min
      input.min = String(min)
      input.max = String(max)
      input.step = String(step)
      input.value = String(val)
      Object.assign(input.style, {
        position: "absolute", inset: "0", width: "100%", height: "100%",
        margin: "0", padding: "0", opacity: "0.001", border: "0", cursor: "pointer",
      })
      let current = layer
      input.addEventListener("input", () => {
        const nextNum = Number(input.value)
        current = withKitRuntimeValue(current, {
          number: nextNum,
          optionKey: "current-value",
          optionValue: nextNum,
        })
        pushKit(current)
        this.bridge.controlChanged(layerId, "slider", nextNum)
      })
      element.append(input)
      return true
    }

    return false
  }

  private rebuild() {
    this.clearKitTimers()
    this.clearBlobUrls()
    this.iframeElements.clear()
    this.entries.forEach((entry) => entry.renderer?.dispose())
    this.entries = []
    this.boardClip.replaceChildren()
    const activeChartIds = new Set<string>()
    for (const board of this.boards) {
      const settings = board.settings ?? board.scene.settings
      if (this.interactive && settings?.backgroundEnabled !== false &&
        (board.scene.background !== null || settings?.backgroundMediaUrl)) {
        const blocker = document.createElement("div")
        Object.assign(blocker.style, { position: "absolute", inset: "0", pointerEvents: "auto", background: "transparent" })
        this.forwardPointer(blocker)
        this.boardClip.append(blocker)
      }
      ;(board.scene.cuboids ?? []).slice(0, 512).forEach((layer, index) => {
        if (layer.hidden || layer.opacity !== undefined && layer.opacity <= 0.005) return
        const layerId = layer.id ?? `layer-${index}`
        const isTwin = isWhaleTwinLayer(layer as EditableLayer)
        const kitOpts = layer.kit?.source?.options as Record<string, unknown> | undefined
        const shouldLoad = layer.widgetConfig?.shouldLoad !== false && kitOpts?.shouldLoad !== false
        const mouseThrough = layer.widgetConfig?.mouseThrough === true || kitOpts?.["no-events"] === true
        const coverUrl = (layer.widgetConfig?.coverDataUrl ?? layer.coverDataUrl ?? "").trim()
        if (isTwin && !shouldLoad) {
          const element = document.createElement("div")
          if (element.dataset) {
            element.dataset.twinMounted = "false"
            element.dataset.twinLazyPlaceholder = "true"
            element.dataset.layerId = layerId
          }
          Object.assign(element.style, {
            position: "absolute",
            overflow: "hidden",
            pointerEvents: mouseThrough ? "none" : (this.interactive ? "auto" : "none"),
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(18, 24, 34, 0.84)",
            border: "1px dashed rgba(148, 163, 184, 0.45)",
            color: "#cbd5e1",
            fontSize: "12px",
            boxSizing: "border-box",
          })
          if (coverUrl) {
            const img = document.createElement("img")
            img.src = coverUrl
            img.alt = layer.name ?? "3D组件封面"
            Object.assign(img.style, {
              width: "100%",
              height: "100%",
              objectFit: "cover",
              display: "block",
            })
            element.append(img)
          } else {
            const label = document.createElement("span")
            label.textContent = "3D 场景未加载"
            Object.assign(label.style, {
              padding: "4px 10px",
              borderRadius: "4px",
              background: "rgba(15, 23, 42, 0.72)",
              border: "1px solid rgba(148, 163, 184, 0.3)",
            })
            element.append(label)
          }
          if (this.interactive && !mouseThrough) {
            this.forwardPointer(element)
          }
          this.boardClip.append(element)
          this.entries.push({ element, layer: { ...layer, id: layerId }, board })
          return
        }
        if (isTwin && shouldLoad) {
          if (this.interactive) {
            const marker = document.createElement("div")
            if (marker.dataset) {
              marker.dataset.twinMounted = "true"
              marker.dataset.layerId = layerId
            }
            Object.assign(marker.style, {
              position: "absolute",
              overflow: "hidden",
              pointerEvents: "none",
            })
            this.boardClip.append(marker)
            this.entries.push({ element: marker, layer: { ...layer, id: layerId }, board })
          }
          return
        }
        if (layer.kit) {
          if (
            layer.kit.widgetType === "widget.basic.timer" ||
            layer.kit.widgetType === "widget.basic.timer-v2"
          ) {
            const timerId = window.setInterval(() => {
              const latest = this.latestLayersById.get(layerId) ?? layer
              const encoded = encodeKitSnapshot({ ...latest, id: layerId } as EditableLayer)
              if (encoded) this.bridge.updateKit?.(layerId, encoded.snapshot)
            }, 1000)
            this.kitTimers.push(timerId)
          }
          if (!this.interactive && layer.kit.widgetType !== "widget.basic.iframe") return
          const element = document.createElement("div")
          if (element.dataset) element.dataset.layerId = layerId
          Object.assign(element.style, {
            position: "absolute",
            overflow: "hidden",
            pointerEvents: !this.interactive || mouseThrough ? "none" : "auto",
          })
          this.boardClip.append(element)
          if ((!mouseThrough || layer.kit.widgetType === "widget.basic.iframe") &&
              !this.mountKitNativeTarget(element, layer, layerId, board) &&
              this.interactive && !mouseThrough) {
            this.forwardPointer(element)
          }
          this.entries.push({ element, layer: { ...layer, id: layerId }, board })
          return
        }
        if (layer.chart) {
          const element = document.createElement("div")
          const allowPointer = this.interactive && !mouseThrough
          if (element.dataset) {
            element.dataset.layerId = layerId
            element.dataset.echartsOverlay = "true"
            element.dataset.interactive = String(allowPointer)
          }
          Object.assign(element.style, {
            position: "absolute",
            overflow: "hidden",
            pointerEvents: allowPointer && this.echartsRuntime.hasActiveChart(layerId) ? "auto" : "none",
          })
          this.boardClip.append(element)
          this.echartsRuntime.mountContainer(layerId, element)
          activeChartIds.add(layerId)
          this.entries.push({ element, layer: { ...layer, id: layerId }, board, isEchartsOverlay: true })
          return
        }
        const control = controlForLayer(layer)
        const clock = control && ["clock", "calendar", "timer"].includes(control.kind)
        if (!this.interactive && !clock) return
        const element = document.createElement("div")
        if (element.dataset) element.dataset.layerId = layerId
        Object.assign(element.style, {
          position: "absolute",
          overflow: "hidden",
          pointerEvents: this.interactive && !mouseThrough ? "auto" : "none",
        })
        this.boardClip.append(element)
        let renderer: ControlRenderer | undefined
        if (control) {
          const target = document.createElement("canvas")
          target.setAttribute("aria-hidden", "true")
          Object.assign(target.style, { display: "block", width: "100%", height: "100%" })
          element.append(target)
          renderer = new ControlRenderer(target, {
            id: layerId, name: layer.name ?? "控件", color: colorHex(layer.color), control,
          }, this.interactive && !mouseThrough, (error) => console.error("控件交互失败", error), {
            nativeTargetsOnly: true,
            onRuntimeSnapshot: (id, snapshot) => this.bridge.updateControl(id, snapshot),
            onChange: (id, kind, value) => this.bridge.controlChanged(id, kind, value),
          })
        } else if (this.interactive && !mouseThrough) this.forwardPointer(element)
        this.entries.push({ element, layer: { ...layer, id: layerId }, board, renderer })
      })
    }
    this.echartsRuntime.prune(activeChartIds)
  }

  private layout() {
    if (!this.viewport || !this.input) { this.root.style.visibility = "hidden"; return }
    const { originX, originY, scaleX, scaleY } = this.viewport
    const active = dimensions(this.input.activeBoard)
    Object.assign(this.boardClip.style, { left: `${originX}px`, top: `${originY}px`,
      width: `${active.width * scaleX}px`, height: `${active.height * scaleY}px` })
    this.root.style.visibility = "visible"
    for (const { element, layer, board, isEchartsOverlay } of this.entries) {
      const size = dimensions(board)
      const sx = size.width / BOARD_WIDTH, sy = size.height / BOARD_HEIGHT
      const transforms: string[] = []
      if (layer.rotation) transforms.push(`rotate(${layer.rotation}deg)`)
      if (layer.rotateX || layer.rotateY) {
        transforms.push(
          `perspective(800px) rotateX(${layer.rotateX ?? 0}deg) rotateY(${layer.rotateY ?? 0}deg)`,
        )
      }
      Object.assign(element.style, {
        left: `${(layer.center[0] - layer.size[0] / 2 + BOARD_WIDTH / 2) * sx * scaleX}px`,
        top: `${(layer.center[2] - layer.size[2] / 2 + BOARD_HEIGHT / 2) * sy * scaleY}px`,
        width: `${Math.max(1, layer.size[0] * sx) * scaleX}px`,
        height: `${Math.max(1, layer.size[2] * sy) * scaleY}px`,
        transform: transforms.join(" "),
      })
      if (isEchartsOverlay && layer.id) {
        this.echartsRuntime.resizeLayer(layer.id)
      }
    }
  }

  private forwardPointer(element: HTMLElement) {
    const position = (event: PointerEvent | WheelEvent) => {
      const rect = this.canvas.getBoundingClientRect()
      return [event.clientX - rect.left, event.clientY - rect.top] as const
    }
    element.addEventListener("pointerdown", (event) => {
      const [x, y] = position(event)
      element.setPointerCapture(event.pointerId)
      this.bridge.pointerDown(x, y, event.button, event.shiftKey, event.ctrlKey || event.metaKey, false)
    })
    element.addEventListener("pointermove", (event) => {
      if (typeof document !== "undefined" && document.pointerLockElement === this.canvas) {
        if (event.movementX !== 0 || event.movementY !== 0) {
          this.bridge.pointerMoveDelta?.(event.movementX, event.movementY)
        }
        return
      }
      const [x, y] = position(event)
      this.bridge.pointerMove(x, y, event.shiftKey, false)
    })
    for (const type of ["pointerup", "pointercancel"] as const) element.addEventListener(type, (event) => {
      const [x, y] = position(event)
      if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId)
      this.bridge.pointerUp(x, y, type === "pointerup")
    })
    element.addEventListener("pointerleave", () => this.bridge.pointerLeave())
    element.addEventListener("contextmenu", (event) => {
      event.preventDefault()
    })
    element.addEventListener("wheel", (event) => {
      event.preventDefault()
      event.stopPropagation()
      const [x, y] = position(event)
      this.bridge.wheel(x, y, event.deltaX, event.deltaY, event.ctrlKey || event.metaKey, event.shiftKey)
    }, { passive: false })
  }

  dispose() {
    this.clearKitTimers()
    this.clearBlobUrls()
    this.iframeElements.clear()
    this.echartsRuntime.dispose()
    this.entries.forEach((entry) => entry.renderer?.dispose())
    this.entries = []
    this.root.remove()
  }
}
