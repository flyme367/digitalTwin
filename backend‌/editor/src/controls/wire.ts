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
function rgba(value: unknown, fallback: number): number {
  if (typeof value !== "string") return fallback
  const trimmed = value.trim()
  if (!trimmed) return fallback
  if (trimmed.toLowerCase() === "transparent") return 0
  const hex3 = /^#([\da-f]{3,4})$/i.exec(trimmed)?.[1]
  if (hex3) {
    const r = hex3[0]! + hex3[0]!
    const g = hex3[1]! + hex3[1]!
    const b = hex3[2]! + hex3[2]!
    const a = hex3.length === 4 ? hex3[3]! + hex3[3]! : "ff"
    return Number.parseInt(`${r}${g}${b}${a}`, 16) >>> 0
  }
  const hex6 = /^#([\da-f]{6}|[\da-f]{8})$/i.exec(trimmed)?.[1]
  if (hex6) {
    return Number.parseInt(hex6.length === 6 ? `${hex6}ff` : hex6, 16) >>> 0
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(trimmed)
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1]))))
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2]))))
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3]))))
    const alphaRaw = rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1
    const a = Math.max(0, Math.min(255, Math.round((Number.isFinite(alphaRaw) ? alphaRaw : 1) * 255)))
    return (((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)) >>> 0
  }
  return fallback
}
function duration(seconds: number, includeSeconds = true, unit: "hms" | "minutes" | "seconds" = "hms") {
  const safe = Math.max(0, Math.floor(seconds))
  if (unit === "seconds") return String(safe)
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  const s = Math.floor(safe % 60)
  if (unit === "minutes") return [m, s].map((n) => String(n).padStart(2, "0")).join(":")
  return [h, m, ...(includeSeconds ? [s] : [])].map((n) => String(n).padStart(2, "0")).join(":")
}
function formatClockValue(now: Date, format?: string, timezone?: string): string {
  let target = now
  if (timezone && timezone.trim()) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone.trim(),
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).formatToParts(now)
      const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
      target = new Date(pick("year"), Math.max(0, pick("month") - 1), pick("day") || 1, pick("hour") % 24, pick("minute"), pick("second"))
    } catch {
      // Invalid IANA timezone string falls back to local system clock.
    }
  }
  const pad2 = (n: number) => String(n).padStart(2, "0")
  const fmt = format?.trim() || "HH:mm:ss"
  const h24 = target.getHours()
  const h12 = h24 % 12 || 12
  return fmt
    .replace(/YYYY/g, String(target.getFullYear()))
    .replace(/MM/g, pad2(target.getMonth() + 1))
    .replace(/DD/g, pad2(target.getDate()))
    .replace(/HH/g, pad2(h24))
    .replace(/hh/g, pad2(h12))
    .replace(/mm/g, pad2(target.getMinutes()))
    .replace(/ss/g, pad2(target.getSeconds()))
}

/** Only typed values cross the Wasm boundary; project storage is independent. */
export function encodeControlSnapshot(input: ControlInput, now = new Date()): Uint8Array {
  const c = input.control
  const entry = controlCatalog.find((item) => item.kind === c.kind)
  const min = Math.min(1e12, Math.max(-1e12, num(c.min, 0)))
  const max = Math.max(min, Math.min(1e12, num(c.max, 100)))
  const number = Math.max(min, Math.min(max, num(c.number, min)))
  let value = String(c.value ?? "")
  if (c.kind === "clock") value = formatClockValue(now, c.timeFormat, c.timezone)
  if (c.kind === "timer") {
    const elapsed = Math.max(0, Math.floor((now.getTime() - num(c.startAt, now.getTime())) / 1000))
    const secs = c.countdown ? Math.max(0, Math.round(num(c.durationSec, 60)) - elapsed) : elapsed
    value = duration(secs, true, c.timerUnit ?? "hms")
  }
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
  const calYear =
    typeof c.calendarYear === "number" && Number.isFinite(c.calendarYear) && c.calendarYear >= 1900 && c.calendarYear <= 2200
      ? Math.trunc(c.calendarYear)
      : now.getFullYear()
  const calMonth =
    typeof c.calendarMonth === "number" && Number.isFinite(c.calendarMonth) && c.calendarMonth >= 1 && c.calendarMonth <= 12
      ? Math.trunc(c.calendarMonth)
      : now.getMonth() + 1
  const daysInMonth = new Date(calYear, calMonth, 0).getDate()
  let selectedDay = calYear === now.getFullYear() && calMonth === now.getMonth() + 1 ? now.getDate() : 1
  if (typeof c.selectedDate === "string") {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(c.selectedDate.trim())
    if (m && Number(m[1]) === calYear && Number(m[2]) === calMonth) {
      selectedDay = Math.max(1, Math.min(daysInMonth, Number(m[3])))
    }
  }
  snapshot.year = calYear
  snapshot.month = calMonth
  snapshot.firstWeekday = new Date(calYear, calMonth - 1, 1).getDay()
  snapshot.daysInMonth = daysInMonth
  snapshot.today = selectedDay
  snapshot.visible = c.visible !== false
  // 统一透传所有控件类型的样式字段，避免非下拉/按钮/开关/滑动条控件丢弃 ControlStyle
  const styleSet = c.kind === "dropdown" ? (c.selectStyle ?? c.boxStyle) : (c.boxStyle ?? c.selectStyle)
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
