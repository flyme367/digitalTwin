import { controlCatalog, type ControlState } from "./catalog"
import { encodeControlSnapshot, type ControlInput } from "./wire"

export type ControlRendererOptions = {
  /** The enclosing Bevy canvas paints the control; this instance only provides native inputs. */
  nativeTargetsOnly?: boolean
  /** Delivers the updated DTCT packet to the enclosing Bevy canvas. */
  onRuntimeSnapshot?: (id: string, bytes: Uint8Array) => void
  /** Forwards user interactions to the enclosing canvas host. */
  onChange?: (id: string, kind: ControlState["kind"], value: string | number | boolean | string[]) => void
}

/** Native hit-target overlay providing keyboard, text, and file input on top of Bevy-rendered controls. */
export class ControlRenderer {
  private input: ControlInput
  private state: ControlState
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
    this.start()
  }

  private start() {
    try {
      this.target.dataset.controlRenderer = "native-input"
      if (this.interactive) this.mountTargets()
      this.startClock()
    } catch (error) {
      if (!this.disposed) this.onError?.(error)
    }
  }

  private startClock() {
    if (["clock", "calendar", "timer", "timeProgress"].includes(this.state.kind)) {
      this.timer = window.setInterval(() => {
        if (this.state.kind === "timeProgress" && this.state.checked) {
          const min = Number.isFinite(this.state.min) ? this.state.min : 0
          const max = Number.isFinite(this.state.max) ? Math.max(min, this.state.max) : 86400
          const step = Math.max(1, Number.isFinite(this.state.step) ? this.state.step : 60)
          const next = this.state.number + step
          this.state.number = next > max ? min : next
        }
        this.paint()
      }, 1000)
    }
  }

  update(input: ControlInput) {
    const prevKind = this.state.kind
    this.input = input
    this.state = structuredClone(input.control)
    if (prevKind !== this.state.kind) {
      this.collapsed.clear()
    } else {
      const maxLen = Array.isArray(this.state.items) ? this.state.items.length : 0
      for (const idx of this.collapsed) {
        if (idx < 0 || idx >= maxLen) this.collapsed.delete(idx)
      }
    }
    this.paint()
    if (this.interactive) this.mountTargets()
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
      this.options.onRuntimeSnapshot?.(this.input.id, this.snapshot())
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
    this.target.after(overlay)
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
    const horizontal = (top: number, height: number) => {
      if (list.length === 0) return
      list.forEach((item, i) =>
        button(item.label, i * 100 / list.length, top, 100 / list.length, height, () => choose(i)))
    }
    const vertical = (top: number) => {
      if (list.length === 0) return
      list.forEach((item, i) =>
        button(item.label, 0, top + i * (100 - top) / list.length, 100, (100 - top) / list.length, () => choose(i)))
    }
    const input = (type: string, label: string, left = 0, top = 0, width = 100, height = 100) => {
      const el = document.createElement("input")
      el.type = type
      return target(el, label, left, top, width, height)
    }
    const entryMeta = controlCatalog.find((item) => item.kind === c.kind)
    const designW = Math.max(1, entryMeta?.size[0] ?? 240)
    const designH = Math.max(1, entryMeta?.size[1] ?? 48)
    const headerPct = (px: number) => Math.min(30, (px / designH) * 100)
    const resolveDateInputType = (mode?: ControlState["timePickerMode"]) => {
      if (mode === "date") return "date"
      if (mode === "datetime") return "datetime-local"
      if (mode === "month") return "month"
      return "time"
    }

    switch (c.kind) {
      case "dropdown": {
        const select = target(document.createElement("select"), c.label)
        list.forEach((item, index) => select.add(new Option(item.label, String(index))))
        select.value = String(Math.min(c.active, Math.max(0, list.length - 1)))
        select.addEventListener("change", () => choose(Number(select.value)))
        break
      }
      case "timePicker": {
        const pickerType = resolveDateInputType(c.timePickerMode)
        const el = input(pickerType, c.label)
        const currentVal = (c.value || list[c.active]?.label || "").trim()
        if (currentVal) el.value = currentVal
        el.addEventListener("change", () => {
          c.value = el.value
          const matchedIdx = c.items.findIndex((item) => item.label === el.value)
          if (matchedIdx >= 0) {
            c.active = matchedIdx
          } else if (el.value) {
            c.items = [{ label: el.value }, ...c.items.filter((item) => item.label !== el.value)].slice(0, 128)
            c.active = 0
          }
          this.change(el.value)
        })
        break
      }
      case "timeRange": {
        const rangeType = resolveDateInputType(c.timePickerMode)
        const defaultStart = rangeType === "date" ? "2026-01-01" : rangeType === "month" ? "2026-01" : "08:00"
        const defaultEnd = rangeType === "date" ? "2026-01-31" : rangeType === "month" ? "2026-12" : "20:00"
        const inputs: HTMLInputElement[] = []
        for (let i = 0; i < 2; i++) {
          const el = input(rangeType, i ? "结束时间" : "开始时间", i * 50, 0, 50, 100)
          el.value = list[i]?.label ?? (i ? defaultEnd : defaultStart)
          inputs.push(el)
          el.addEventListener("change", () => {
            let startVal = inputs[0]?.value || defaultStart
            let endVal = inputs[1]?.value || defaultEnd
            if (startVal && endVal && startVal > endVal) {
              if (i === 0) {
                endVal = startVal
                if (inputs[1]) inputs[1].value = endVal
              } else {
                startVal = endVal
                if (inputs[0]) inputs[0].value = startVal
              }
            }
            c.items[0] = { ...c.items[0], label: startVal }
            c.items[1] = { ...c.items[1], label: endVal }
            this.change(`${startVal} ~ ${endVal}`)
          })
        }
        break
      }
      case "button": button(c.label, 0, 0, 100, 100, () => this.change(c.label)); break
      case "dialog": {
        const btnW = Math.min(40, (70 / designW) * 100)
        const btnH = Math.min(28, (26 / designH) * 100)
        const btnLeft = Math.max(0, 100 - (86 / designW) * 100)
        const btnTop = Math.max(0, 100 - (38 / designH) * 100)
        button("确定", btnLeft, btnTop, btnW, btnH, () => {
          c.visible = false
          this.overlay?.replaceChildren()
          this.change("confirm")
        })
        break
      }
      case "tabs": horizontal(0, headerPct(40)); break
      case "menuHorizontal": horizontal(0, 100); break
      case "menuVertical": vertical(0); break
      case "list": vertical(headerPct(36)); break
      case "tree": {
        const top = headerPct(36)
        if (treeRows.length === 0) break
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
      case "calendar": {
        const now = new Date()
        const year =
          typeof c.calendarYear === "number" && Number.isFinite(c.calendarYear)
            ? Math.trunc(c.calendarYear)
            : now.getFullYear()
        const month =
          typeof c.calendarMonth === "number" && Number.isFinite(c.calendarMonth)
            ? Math.trunc(c.calendarMonth)
            : now.getMonth() + 1
        const top = headerPct(36)
        const rowH = (100 - top) / 7
        const colW = 100 / 7
        const firstWd = new Date(year, month - 1, 1).getDay()
        const daysInMonth = new Date(year, month, 0).getDate()
        const pad2 = (n: number) => String(n).padStart(2, "0")
        for (let day = 1; day <= daysInMonth; day++) {
          const slot = day - 1 + firstWd
          const col = slot % 7
          const row = 1 + Math.floor(slot / 7)
          const dateStr = `${year}-${pad2(month)}-${pad2(day)}`
          button(dateStr, col * colW, top + row * rowH, colW, rowH, () => {
            c.selectedDate = dateStr
            c.value = dateStr
            this.change(dateStr)
          })
        }
        break
      }
      case "timeline": {
        const top = headerPct(36)
        horizontal(top, 100 - top)
        break
      }
      case "search": case "input": {
        const el = input("text", c.label)
        el.value = c.value
        el.autocomplete = "off"
        let isComposing = false
        el.addEventListener("compositionstart", () => { isComposing = true })
        el.addEventListener("compositionend", () => {
          isComposing = false
          c.value = el.value
          this.change(el.value)
        })
        el.addEventListener("input", () => {
          if (isComposing) return
          c.value = el.value
          this.change(el.value)
        })
        if (c.kind === "search") el.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && !isComposing) this.change(el.value)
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
        const trackPadPct = Math.min(10, (12 / designW) * 100)
        const valueBoxPct = Math.min(30, (70 / designW) * 100)
        const el = input("range", c.label, trackPadPct, 0, Math.max(40, 100 - trackPadPct - valueBoxPct), 100)
        const min = Number.isFinite(c.min) ? c.min : 0
        const max = Number.isFinite(c.max) ? Math.max(min, c.max) : 100
        el.min = String(min); el.max = String(max); el.step = String(Math.max(0.001, c.step || 1)); el.value = String(c.number)
        el.addEventListener("input", () => { c.number = Number(el.value); this.change(c.number) })
        break
      }
      case "colorPicker": {
        const el = input("color", c.label)
        el.style.width = "72%"
        const rawHex = String(c.value || "#4b9eff")
        let alphaByte = /^#[\da-f]{8}$/i.test(rawHex) ? Number.parseInt(rawHex.slice(7, 9), 16) : 255
        const rgbHex = /^#[\da-f]{6}/i.test(rawHex) ? rawHex.slice(0, 7) : "#4b9eff"
        el.value = rgbHex
        const alphaSlider = input("range", `${c.label} 透明度`)
        alphaSlider.min = "0"
        alphaSlider.max = "100"
        alphaSlider.value = String(Math.round((alphaByte / 255) * 100))
        Object.assign(alphaSlider.style, { left: "74%", width: "24%", opacity: "0.85", pointerEvents: "auto" })
        const commitColor = () => {
          const base = el.value.slice(0, 7)
          const alphaHex = alphaByte < 255 ? alphaByte.toString(16).padStart(2, "0") : ""
          c.value = `${base}${alphaHex}`
          this.change(c.value)
        }
        el.addEventListener("input", commitColor)
        alphaSlider.addEventListener("input", () => {
          const pct = Math.max(0, Math.min(100, Number(alphaSlider.value) || 0))
          alphaByte = Math.round((pct / 100) * 255)
          commitColor()
        })
        break
      }
      case "upload": {
        const el = input("file", c.label)
        el.accept = c.accept
        el.multiple = c.multiple
        el.addEventListener("change", () => {
          const files = Array.from(el.files ?? [])
          const maxMb = typeof c.maxSizeMb === "number" && Number.isFinite(c.maxSizeMb) && c.maxSizeMb > 0 ? c.maxSizeMb : 0
          if (maxMb > 0) {
            const tooBig = files.find((file) => file.size > maxMb * 1024 * 1024)
            if (tooBig) {
              c.value = `文件超限(>${maxMb}MB): ${tooBig.name}`
              this.paint()
              return
            }
          }
          const names = files.map((file) => file.name)
          c.value = names.join("、")
          this.change(names)
          if (files.length && c.url) {
            void this.upload(files, c.url)
          } else if (files.length) {
            c.value = `已选 ${files.length} 个文件（未配置上传地址）`
            this.paint()
          }
        })
        break
      }
      case "twin2d": {
        const maxX = list.reduce((acc, item) => Math.max(acc, (item.x ?? 0) + (item.width ?? 0)), 0)
        const maxY = list.reduce((acc, item) => Math.max(acc, (item.y ?? 0) + (item.height ?? 0)), 0)
        const refW = maxX > 620 ? designW : Math.max(600, maxX)
        const refH = maxY > 380 ? designH : Math.max(360, maxY)
        list.forEach((item, index) => button(
          item.label,
          ((item.x ?? 0) / refW) * 100,
          ((item.y ?? 0) / refH) * 100,
          ((item.width ?? 0) / refW) * 100,
          ((item.height ?? 0) / refH) * 100,
          () => choose(index),
        ))
        break
      }
      case "iframe": {
        try {
          const extra = c as unknown as Record<string, unknown>
          const frame = document.createElement("iframe")
          frame.title = c.label
          frame.dataset.iframeLayerId = this.input.id
          if (typeof extra.srcdoc === "string" && extra.srcdoc.trim()) {
            if (extra.sandbox !== false) {
              frame.setAttribute("sandbox", "allow-scripts allow-forms allow-popups")
            }
            frame.srcdoc = extra.srcdoc
          } else {
            const rawUrl = (c.url ?? "").trim()
            if (!rawUrl) {
              frame.setAttribute("sandbox", "allow-scripts allow-forms")
              frame.srcdoc =
                `<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#94a3b8;font:13px sans-serif;">未配置 iframe 地址（离线安全占位）</body>`
              Object.assign(frame.style, { position: "absolute", inset: "0", width: "100%", height: "100%", border: "0" })
              overlay.append(frame)
              break
            }
            const url = new URL(rawUrl, location.href)
            if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) break
            if (extra.sandbox !== false) {
              const sameOrigin = typeof location !== "undefined" && url.origin === location.origin
              frame.setAttribute(
                "sandbox",
                sameOrigin
                  ? "allow-scripts allow-forms allow-popups"
                  : "allow-scripts allow-forms allow-same-origin allow-popups",
              )
            }
            frame.addEventListener("error", () => {
              const notice = document.createElement("div")
              notice.textContent = "目标页面加载失败或禁止嵌入 (X-Frame-Options/CSP)"
              Object.assign(notice.style, {
                position: "absolute",
                inset: "0",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: "rgba(15,23,42,0.88)",
                color: "#fca5a5",
                font: "12px sans-serif",
                padding: "8px",
                textAlign: "center",
              })
              overlay.append(notice)
            })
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
      const fieldName = this.state.uploadFieldName?.trim() || "files"
      files.forEach((file) => body.append(fieldName, file))
      this.state.value = "正在上传…"; this.paint()
      const credentials: RequestCredentials = this.state.uploadCredentials ?? "same-origin"
      const response = await fetch(url, { method: "POST", body, credentials })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      if (!this.disposed) { this.state.value = "上传成功"; this.paint() }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "网络错误"
      if (!this.disposed) { this.state.value = `上传失败: ${msg}`; this.paint() }
    }
  }

  dispose() {
    this.disposed = true
    if (this.timer) window.clearInterval(this.timer)
    this.overlay?.remove()
    delete this.target.dataset.controlRenderer
  }
}
