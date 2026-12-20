import { loadRenderer, requireWebGpu, withStartupTimeout, type ChartSurface } from "@/charts/renderer"
import { type ControlState } from "./catalog"
import { encodeControlSnapshot, type ControlInput } from "./wire"

export type ControlRendererOptions = {
  /** The enclosing Bevy canvas paints the control; this instance only provides native inputs. */
  nativeTargetsOnly?: boolean
  /** Delivers the updated DTCT packet to the enclosing Bevy canvas. */
  onRuntimeSnapshot?: (id: string, bytes: Uint8Array) => void
  /** Forwards user interactions to the enclosing canvas host. */
  onChange?: (id: string, kind: ControlState["kind"], value: string | number | boolean | string[]) => void
}

/** Bevy paints the control. Native hit targets provide keyboard, text and file input. */
export class ControlRenderer {
  private input: ControlInput
  private state: ControlState
  private surface?: ChartSurface
  private gpu?: HTMLCanvasElement
  private overlay?: HTMLDivElement
  private timer?: number
  private disposed = false
  private readonly collapsed = new Set<number>()
  private readonly target: HTMLCanvasElement
  private readonly interactive: boolean
  private readonly onError?: (error: unknown) => void
  private readonly options: ControlRendererOptions

  constructor(target: HTMLCanvasElement, input: ControlInput, interactive = false, onError?: (error: unknown) => void,
    options: ControlRendererOptions = {}) {
    this.target = target
    this.input = input
    this.state = structuredClone(input.control)
    this.interactive = interactive
    this.onError = onError
    this.options = options
    void this.start()
  }

  private async start() {
    try {
      if (this.options.nativeTargetsOnly) {
        this.target.dataset.controlRenderer = "native-input"
        if (this.interactive) this.mountTargets()
        this.startClock()
        return
      }
      await requireWebGpu()
      if (this.disposed) return
      const module = await loadRenderer()
      if (this.disposed) return
      const canvas = document.createElement("canvas")
      canvas.setAttribute("aria-hidden", "true")
      canvas.tabIndex = -1
      Object.assign(canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none" })
      this.target.after(canvas)
      this.gpu = canvas
      const surface = await withStartupTimeout(module.create_control(canvas, this.snapshot()))
      if (this.disposed) { surface.free(); return }
      this.surface = surface
      this.target.dataset.controlRenderer = "bevy-webgpu"
      this.paint()
      if (this.interactive) this.mountTargets()
      this.startClock()
    } catch (error) {
      this.gpu?.remove()
      if (!this.disposed) this.onError?.(error)
    }
  }

  private startClock() {
    if (["clock", "calendar", "timer"].includes(this.state.kind)) {
      this.timer = window.setInterval(() => this.paint(), 1000)
    }
  }

  update(input: ControlInput) {
    this.input = input
    this.state = structuredClone(input.control)
    this.collapsed.clear()
    this.paint()
    if ((this.surface || this.options.nativeTargetsOnly) && this.interactive) this.mountTargets()
  }

  private treeRows() {
    let hiddenDepth: number | undefined
    return (Array.isArray(this.state.items) ? this.state.items : []).flatMap((item, index, all) => {
      const depth = item.depth ?? 0
      if (hiddenDepth !== undefined && depth > hiddenDepth) return []
      hiddenDepth = this.collapsed.has(index) ? depth : undefined
      const hasChildren = index + 1 < all.length && (all[index + 1].depth ?? 0) > depth
      return [{ item, index, hasChildren }]
    }).slice(0, 128)
  }
  private snapshot() {
    if (this.state.kind !== "tree") return encodeControlSnapshot({ ...this.input, control: this.state })
    const rows = this.treeRows()
    return encodeControlSnapshot({ ...this.input, control: { ...this.state,
      items: rows.map(({ item, index, hasChildren }) => ({ ...item,
        label: hasChildren ? `${this.collapsed.has(index) ? "+" : "-"} ${item.label}` : item.label })),
      active: Math.max(0, rows.findIndex(({ index }) => index === this.state.active)),
    } })
  }
  private paint() {
    if (this.disposed) return
    try {
      if (this.options.nativeTargetsOnly) this.options.onRuntimeSnapshot?.(this.input.id, this.snapshot())
      else this.surface?.update_control(this.snapshot())
    } catch (error) { this.onError?.(error) }
  }
  private change(value: string | number | boolean | string[]) {
    this.paint()
    this.options.onChange?.(this.input.id, this.state.kind, value)
    this.target.dispatchEvent(new CustomEvent("digitaltwin:control-change", {
      bubbles: true, detail: { id: this.input.id, kind: this.state.kind, value },
    }))
  }

  private mountTargets() {
    this.overlay?.remove()
    const overlay = document.createElement("div")
    Object.assign(overlay.style, { position: "absolute", inset: "0", overflow: "hidden" })
    ;(this.gpu ?? this.target).after(overlay)
    this.overlay = overlay
    overlay.addEventListener("focusin", () => { overlay.style.outline = "2px solid #fff"; overlay.style.outlineOffset = "-2px" })
    overlay.addEventListener("focusout", () => { overlay.style.outline = "" })
    const c = this.state
    const treeRows = c.kind === "tree" ? this.treeRows() : []
    const list = c.kind === "tree" ? treeRows.map(({ item }) => item) : Array.isArray(c.items) ? c.items.slice(0, 128) : []
    const target = <T extends HTMLElement>(element: T, label: string, left = 0, top = 0, width = 100, height = 100): T => {
      element.setAttribute("aria-label", label)
      Object.assign(element.style, {
        position: "absolute", left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%`,
        margin: "0", padding: "0", opacity: "0.001", cursor: "pointer", border: "0",
      })
      overlay.append(element)
      return element
    }
    const button = (label: string, left: number, top: number, width: number, height: number, action: () => void) => {
      const el = target(document.createElement("button"), label, left, top, width, height)
      el.type = "button"
      el.addEventListener("click", action)
    }
    const choose = (index: number) => {
      c.active = index
      this.change(list[index]?.label ?? "")
    }
    const horizontal = (top: number, height: number) => list.forEach((item, i) =>
      button(item.label, i * 100 / list.length, top, 100 / list.length, height, () => choose(i)))
    const vertical = (top: number) => list.forEach((item, i) =>
      button(item.label, 0, top + i * (100 - top) / list.length, 100, (100 - top) / list.length, () => choose(i)))
    const input = (type: string, label: string, left = 0, top = 0, width = 100, height = 100) => {
      const el = document.createElement("input")
      el.type = type
      return target(el, label, left, top, width, height)
    }

    switch (c.kind) {
      case "dropdown": case "timePicker": {
        const select = target(document.createElement("select"), c.label)
        list.forEach((item, index) => select.add(new Option(item.label, String(index))))
        select.value = String(Math.min(c.active, Math.max(0, list.length - 1)))
        select.addEventListener("change", () => choose(Number(select.value)))
        break
      }
      case "timeRange":
        for (let i = 0; i < 2; i++) {
          const el = input("time", i ? "结束时间" : "开始时间", i * 50, 0, 50, 100)
          el.value = list[i]?.label ?? (i ? "20:00" : "08:00")
          el.addEventListener("change", () => {
            c.items[i] = { ...c.items[i], label: el.value }
            this.change(c.items.slice(0, 2).map((item) => item.label).join(" ~ "))
          })
        }
        break
      case "button": button(c.label, 0, 0, 100, 100, () => this.change(c.label)); break
      case "dialog": button("确定", 72, 80, 26, 20, () => {
        c.visible = false
        this.change("confirm")
        const host = this.target.parentElement
        if (host) host.style.visibility = "hidden"
      }); break
      case "tabs": horizontal(0, Math.min(30, 40 / 260 * 100)); break
      case "menuHorizontal": horizontal(0, 100); break
      case "menuVertical": vertical(0); break
      case "list": vertical(Math.min(30, 36 / 230 * 100)); break
      case "tree": {
        const top = Math.min(30, 36 / 220 * 100)
        treeRows.forEach(({ item, index, hasChildren }, row) => {
          const el = target(document.createElement("button"), item.label, 0, top + row * (100 - top) / treeRows.length, 100, (100 - top) / treeRows.length)
          el.type = "button"
          if (hasChildren) el.setAttribute("aria-expanded", String(!this.collapsed.has(index)))
          el.addEventListener("click", () => {
            c.active = index
            if (hasChildren) {
              if (this.collapsed.has(index)) this.collapsed.delete(index)
              else this.collapsed.add(index)
              this.mountTargets()
            }
            this.change(item.label)
          })
        })
        break
      }
      case "timeline": horizontal(36 / 110 * 100, 100 - 36 / 110 * 100); break
      case "search": case "input": {
        const el = input("text", c.label)
        el.value = c.value
        el.autocomplete = "off"
        el.addEventListener("input", () => { c.value = el.value; this.change(el.value) })
        if (c.kind === "search") el.addEventListener("keydown", (event) => {
          if (event.key === "Enter") this.change(el.value)
        })
        break
      }
      case "checkbox": case "switch": {
        const el = input("checkbox", c.label)
        if (c.kind === "switch") el.setAttribute("role", "switch")
        el.checked = c.checked
        el.addEventListener("change", () => { c.checked = el.checked; this.change(el.checked) })
        break
      }
      case "slider": case "timeProgress": {
        const el = input("range", c.label, 2, 0, 73, 100)
        const min = Number.isFinite(c.min) ? c.min : 0
        const max = Number.isFinite(c.max) ? Math.max(min, c.max) : 100
        el.min = String(min); el.max = String(max); el.step = String(Math.max(0.001, c.step || 1)); el.value = String(c.number)
        el.addEventListener("input", () => { c.number = Number(el.value); this.change(c.number) })
        break
      }
      case "colorPicker": {
        const el = input("color", c.label)
        el.value = /^#[\da-f]{6}$/i.test(c.value) ? c.value : "#4b9eff"
        el.addEventListener("input", () => { c.value = el.value; this.change(c.value) })
        break
      }
      case "upload": {
        const el = input("file", c.label)
        el.accept = c.accept
        el.multiple = c.multiple
        el.addEventListener("change", () => {
          const files = Array.from(el.files ?? [])
          const names = files.map((file) => file.name)
          c.value = names.join("、")
          this.change(names)
          if (files.length && c.url) void this.upload(files, c.url)
        })
        break
      }
      case "twin2d":
        list.forEach((item, index) => button(item.label, (item.x ?? 0) / 6, (item.y ?? 0) / 3.6,
          (item.width ?? 0) / 6, (item.height ?? 0) / 3.6, () => choose(index)))
        break
      case "iframe": {
        try {
          const extra = c as unknown as Record<string, unknown>
          const frame = document.createElement("iframe")
          frame.title = c.label
          frame.dataset.iframeLayerId = this.input.id
          if (extra.sandbox !== false) {
            frame.setAttribute("sandbox", "allow-scripts allow-forms allow-same-origin allow-popups")
          }
          if (typeof extra.srcdoc === "string" && extra.srcdoc.trim()) {
            frame.srcdoc = extra.srcdoc
          } else {
            const url = new URL(c.url, location.href)
            if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) break
            frame.src = url.href
          }
          Object.assign(frame.style, { position: "absolute", inset: "0", width: "100%", height: "100%", border: "0" })
          overlay.append(frame)
        } catch { /* Invalid URLs leave the Bevy placeholder visible. */ }
        break
      }
      default: break
    }
  }

  private async upload(files: File[], address: string) {
    try {
      const url = new URL(address, location.href)
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("上传地址无效")
      const body = new FormData()
      files.forEach((file) => body.append("files", file))
      this.state.value = "正在上传…"; this.paint()
      const response = await fetch(url, { method: "POST", body, credentials: "omit" })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      if (!this.disposed) { this.state.value = "上传成功"; this.paint() }
    } catch {
      if (!this.disposed) { this.state.value = "上传失败"; this.paint() }
    }
  }

  dispose() {
    this.disposed = true
    if (this.timer) window.clearInterval(this.timer)
    this.overlay?.remove()
    this.gpu?.remove()
    this.surface?.free()
    this.surface = undefined
    delete this.target.dataset.controlRenderer
  }
}
