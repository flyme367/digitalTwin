import { Builder } from "flatbuffers"
import { ControlItemT, ControlKind as K, ControlSnapshot, ControlSnapshotT, ControlStyleT } from "./protocol/control"
import { controlCatalog, type ControlKind, type ControlState } from "./catalog"

export type ControlInput = { id: string; name: string; color: string; control: ControlState }
const kinds: Record<ControlKind, K> = {
  dropdown: K.Dropdown, groupPanel: K.GroupPanel, list: K.List, button: K.Button, dialog: K.Dialog,
  tabs: K.Tabs, menuVertical: K.MenuVertical, menuHorizontal: K.MenuHorizontal, search: K.Search,
  progress: K.Progress, iframe: K.Iframe, weather: K.Weather, clock: K.Clock, calendar: K.Calendar,
  timer: K.Timer, timeline: K.Timeline, shape: K.Shape, timePicker: K.TimePicker, timeRange: K.TimeRange,
  aiChat: K.AiChat, twin2d: K.Twin2d, checkbox: K.Checkbox, input: K.Input, switch: K.Switch, slider: K.Slider,
  timeProgress: K.TimeProgress, colorPicker: K.ColorPicker, upload: K.Upload, tree: K.Tree,
}
const num = (value: unknown, fallback: number) => typeof value === "number" && Number.isFinite(value) ? value : fallback
function rgba(value: unknown, fallback: number) {
  if (typeof value !== "string") return fallback
  const hex = /^#([\da-f]{6}|[\da-f]{8})$/i.exec(value)?.[1]
  return hex ? Number.parseInt(hex.length === 6 ? `${hex}ff` : hex, 16) : fallback
}
function duration(seconds: number, includeSeconds = true) {
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60), s = Math.floor(seconds % 60)
  return [h, m, ...(includeSeconds ? [s] : [])].map((n) => String(n).padStart(2, "0")).join(":")
}

/** Only typed values cross the Wasm boundary; project storage is independent. */
export function encodeControlSnapshot(input: ControlInput, now = new Date()): Uint8Array {
  const c = input.control
  const entry = controlCatalog.find((item) => item.kind === c.kind)
  const min = Math.min(1e12, Math.max(-1e12, num(c.min, 0)))
  const max = Math.max(min, Math.min(1e12, num(c.max, 100)))
  const number = Math.max(min, Math.min(max, num(c.number, min)))
  let value = String(c.value ?? "")
  if (c.kind === "clock") value = now.toLocaleTimeString("zh-CN", { hour12: false })
  if (c.kind === "timer") value = duration(Math.max(0, Math.floor((now.getTime() - num(c.startAt, now.getTime())) / 1000)))
  if (c.kind === "timeProgress") value = duration(number, false)
  if (c.kind === "slider") value = String(Number(number.toFixed(6)))
  const list = Array.isArray(c.items) ? c.items.slice(0, 128) : []
  const rows = list.map((item) => new ControlItemT(String(item.label ?? "").slice(0, 4096), Math.max(0, Math.min(8, num(item.depth, 0))),
    num(item.x, 0), num(item.y, 0), num(item.width, 0), num(item.height, 0), rgba(item.color, 0)))
  const snapshot = new ControlSnapshotT()
  snapshot.kind = kinds[c.kind]
  snapshot.label = String(c.label ?? input.name).slice(0, 4096)
  snapshot.value = value.slice(0, 4096)
  snapshot.unit = String(c.unit ?? "").slice(0, 256)
  snapshot.items = rows
  snapshot.active = Math.max(0, Math.min(Math.max(0, rows.length - 1), Math.trunc(num(c.active, 0))))
  snapshot.checked = c.checked === true
  snapshot.min = min
  snapshot.max = max
  snapshot.number = number
  snapshot.background = rgba(c.background, 0x14283de6)
  snapshot.accent = rgba(c.kind === "colorPicker" ? c.value : input.color, 0x4b9effff)
  snapshot.designWidth = entry?.size[0] ?? 240
  snapshot.designHeight = entry?.size[1] ?? 48
  snapshot.year = now.getFullYear()
  snapshot.month = now.getMonth() + 1
  snapshot.firstWeekday = new Date(now.getFullYear(), now.getMonth(), 1).getDay()
  snapshot.daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  snapshot.today = now.getDate()
  snapshot.visible = c.visible !== false
  // 山海鲸样式字段：下拉菜单用 selectStyle/dropdownStyle，按钮/开关/滑动条用 boxStyle
  const styleSet =
    c.kind === "dropdown" ? c.selectStyle : ["button", "switch", "slider"].includes(c.kind) ? c.boxStyle : undefined
  if (styleSet) {
    const style = new ControlStyleT()
    style.fontSize = num(styleSet.fontSize, 12)
    style.textColor = rgba(typeof styleSet.textColor === "string" ? styleSet.textColor : "", 0xccccccff)
    style.align = styleSet.align === "center" ? 1 : styleSet.align === "right" ? 2 : 0
    style.lineColor = rgba(typeof styleSet.lineColor === "string" ? styleSet.lineColor : "", 0x545556ff)
    style.lineWidth = num(styleSet.lineWidth, 1)
    style.radius = num(styleSet.radius, 0)
    style.bgColor = rgba(typeof styleSet.bgColor === "string" ? styleSet.bgColor : "", 0)
    style.padding = num(styleSet.padding, 0)
    style.glowColor = rgba(typeof styleSet.glowColor === "string" ? styleSet.glowColor : "", 0)
    style.glowBlur = num(styleSet.glowBlur, 0)
    style.glowOffsetX = num(styleSet.glowOffsetX, 0)
    style.glowOffsetY = num(styleSet.glowOffsetY, 0)
    snapshot.style = style
  }
  const builder = new Builder(512)
  ControlSnapshot.finishControlSnapshotBuffer(builder, snapshot.pack(builder))
  return builder.asUint8Array()
}
