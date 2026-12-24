/** Pure ECharts adapter and shared value/color/data helpers (publish-safe, zero React/JSON imports). */

import type { ChartState } from "@/charts/wire"
import { resolveBarTexture } from "@/vendor/data-wind/data/bubbleBars"
import { chartPaddingOrder } from "@/vendor/data-wind/data/chartLayoutMeta"
import { boxPlotRows, chartDate, ganttTicks } from "@/vendor/data-wind/data/chartDataTransforms"
import { filterConditionRows, type KitConditionContext } from "@/vendor/data-wind/data/dataConditions"
import { applyUniversalRowFilter, type DataFilterConfig, type Row as EngineRow } from "@/lib/dataEngine"
import type { WidgetKind } from "@/vendor/data-wind/data/editor"
import { histogramBins } from "@/vendor/data-wind/data/histogram"
import type { ReferenceKitWidget } from "./types"
import { parseCssPaint, rgbaToHexa } from "@/lib/cssPaint"

type ChartRow = Parameters<typeof boxPlotRows>[0][number]

export interface RgbaColor {
  r: number
  g: number
  b: number
  a: number
}

export interface KitGradientStop {
  color: string
  position: number
}

export interface KitGradientSpec {
  angle: number
  colors: KitGradientStop[]
  radial?: boolean
}

export interface KitTextFontSpec {
  family: string
  size: number
  color?: string
  colorAlpha: number
  bold: boolean
  italic: boolean
  underline: boolean
  lineThrough: boolean
  lineHeight?: number
  align?: "left" | "center" | "right"
  vAlign?: "top" | "middle" | "bottom"
}

const ECHARTS_KIND_MAP: Record<string, { kind: WidgetKind; variant?: string } | null> = {
  "widget.echarts.wordle": null,
  "widget.echarts.map-china": null,
  "widget.echarts.map-china-v3": null,
  "widget.echarts.map-country": null,
  "widget.echarts.map-global": null,

  "widget.echarts.column": { kind: "barGrouped" },
  "widget.echarts.column-stack": { kind: "barStacked" },
  "widget.echarts.column-percent": { kind: "barPercent" },
  "widget.echarts.histogram": { kind: "barGradient", variant: "histogram" },
  "widget.echarts.interval-histogram": { kind: "bar", variant: "rangeBar" },
  "widget.echarts.waterfall": { kind: "bar", variant: "waterfall" },
  "widget.echarts.box-diagram": { kind: "bar", variant: "boxplot" },
  "widget.echarts.sankey-v2": { kind: "bar", variant: "sankey" },

  "widget.echarts.bar": { kind: "barHorizontal", variant: "horizontalGrouped" },
  "widget.echarts.bar-stack": { kind: "barHorizontalStacked" },
  "widget.echarts.bar-percent": { kind: "barHorizontalStacked", variant: "horizontalPercent" },
  "widget.echarts.interval-graph": { kind: "barHorizontal", variant: "horizontalRange" },
  "widget.echarts.bullet": { kind: "barHorizontal", variant: "bullet" },
  "widget.echarts.gantt": { kind: "barHorizontal", variant: "gantt" },

  "widget.echarts.line": { kind: "line" },
  "widget.echarts.roadmap": { kind: "line", variant: "path" },
  "widget.echarts.area": { kind: "area" },
  "widget.echarts.area-interval": { kind: "area", variant: "rangeArea" },
  "widget.echarts.area-stack": { kind: "areaStacked" },
  "widget.echarts.river": { kind: "areaStacked", variant: "stream" },
  "widget.echarts.biaxial": { kind: "dualAxis", variant: "dualGrouped" },
  "widget.echarts.biaxial-stack": { kind: "dualAxis", variant: "dualStacked" },
  "widget.echarts.biaxial-reverse": { kind: "dualAxis", variant: "dualReverse" },

  "widget.echarts.pie": { kind: "pieBasic" },
  "widget.echarts.donut": { kind: "pie" },
  "widget.echarts.radial": { kind: "pie", variant: "jade" },
  "widget.echarts.rose": { kind: "pieRose" },
  "widget.echarts.rose-donut": { kind: "pieRose", variant: "roseRing" },
  "widget.echarts.radar": { kind: "radar" },
  "widget.echarts.pizza": { kind: "radar", variant: "pizza" },
  "widget.echarts.scatter": { kind: "scatter" },
  "widget.echarts.bubble": { kind: "bubble" },
  "widget.echarts.punch": { kind: "bubble", variant: "timeBubble" },
  "widget.echarts.gauge": { kind: "gauge" },
  "widget.echarts.progress": { kind: "gauge", variant: "progress" },
  "widget.echarts.progress-v2": { kind: "gauge", variant: "progress" },
  "widget.echarts.liquid": { kind: "waterball" },
  "widget.echarts.funnel": { kind: "funnel" },
  "widget.echarts.funnel-contrast": { kind: "funnel", variant: "compareFunnel" },
  "widget.echarts.funnel-symmetric": { kind: "funnel", variant: "symmetricFunnel" },
  "widget.echarts.heatmap": { kind: "heatmap", variant: "heatmap" },
  "widget.echarts.waffle": { kind: "heatmap", variant: "waffle" },
  "widget.echarts.treemap": { kind: "heatmap", variant: "treemap" },
  "widget.echarts.color-lump": { kind: "heatmap", variant: "colorBlocks" },
  "widget.echarts.polar-heatmap": { kind: "heatmap", variant: "polarHeatmap" },

  "widget.echarts.column3": { kind: "bar3dGrouped" },
  "widget.echarts.column-stack3": { kind: "bar3dStacked" },
  "widget.echarts.pie3": { kind: "pie3d" },
  "widget.echarts.donut3": { kind: "donut3d" },
  "widget.echarts.rose3": { kind: "rose3d" },
  "widget.echarts.rose3-donut": { kind: "roseRing3d" },
}

const DEFAULT_KIT_PALETTE = [
  "#3b82f6",
  "#22d3ee",
  "#34d399",
  "#fbbf24",
  "#f472b6",
  "#a78bfa",
  "#fb7185",
  "#60a5fa",
]

/** Safely narrow an unknown value to a plain key-value record. */
export function kitRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return undefined
}

/** Parse a finite number from a numeric value or trimmed numeric string. */
export function kitNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return fallback
    const parsed = Number(trimmed)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

export function kitBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value
  if (typeof value === "number") return value !== 0
  if (typeof value === "string") {
    const low = value.trim().toLowerCase()
    if (low === "true" || low === "1") return true
    if (low === "false" || low === "0") return false
  }
  return fallback
}

export function kitString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return fallback
}

/** Parse a 2-tuple pair (`[x, y]` or `[min, max]`) with defaults. */
export function kitPair(value: unknown, fallback: [number, number] = [0, 0]): [number, number] {
  if (Array.isArray(value) && value.length >= 2) {
    return [kitNumber(value[0], fallback[0]), kitNumber(value[1], fallback[1])]
  }
  return fallback
}

/** Normalize a kit asset/file path or file option object into a canonical root-relative URL. */
export function kitFileUrl(value: unknown): string {
  const raw =
    typeof value === "string"
      ? value
      : (() => {
          const rec = kitRecord(value)
          if (!rec) return ""
          return kitString(rec.url ?? rec.relativePath ?? rec.path ?? rec.src)
        })()
  const trimmed = raw.trim()
  if (!trimmed) return ""
  if (/^(https?:|data:|blob:|builtin:\/\/)/i.test(trimmed)) return trimmed
  if (trimmed.startsWith("/api/")) return trimmed
  if (trimmed.startsWith("./kits/")) return trimmed.slice(1)
  if (trimmed.startsWith("kits/")) return `/${trimmed}`
  if (trimmed.startsWith("/kits/")) return trimmed
  if (trimmed.startsWith("./")) return trimmed.slice(1)
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}

function byteHex(n: number): string {
  return clampByte(n).toString(16).padStart(2, "0")
}

function unwrapGradientColorInput(value: unknown): unknown {
  if (Array.isArray(value)) {
    for (const item of value) {
      const candidate = unwrapGradientColorInput(item)
      if (candidate !== undefined) return candidate
    }
    return undefined
  }
  const rec = kitRecord(value)
  if (!rec) return value
  if (Array.isArray(rec.colors) && rec.colors.length > 0) {
    const stops = rec.colors
      .map((s) => kitRecord(s))
      .filter((s): s is Record<string, unknown> => Boolean(s && s.color !== undefined))
    if (stops.length > 0) {
      const visible = stops.find((s) => (kitColorRgba(s.color)?.a ?? 0) > 0)
      return (visible ?? stops[0]).color
    }
  }
  if (rec.color !== undefined) return unwrapGradientColorInput(rec.color)
  return undefined
}

/** Parse hex/rgb/rgba/gradient color values into normalized RGBA (`0..255`, `0..1`). */
export function kitColorRgba(value: unknown): RgbaColor | undefined {
  const unwrapped = unwrapGradientColorInput(value)
  if (typeof unwrapped !== "string") return undefined
  const raw = unwrapped.trim()
  if (!raw || raw.toLowerCase() === "transparent" || raw.toLowerCase() === "none") {
    return { r: 0, g: 0, b: 0, a: 0 }
  }
  const lower = raw.toLowerCase()
  if (lower.startsWith("linear-gradient(") || lower.startsWith("radial-gradient(")) {
    const parsed = parseCssPaint(raw)
    if (parsed && (parsed.kind === "linear" || parsed.kind === "radial") && parsed.stops.length > 0) {
      const visible = parsed.stops.find((s) => s.rgba.a > 0) ?? parsed.stops[0]!
      return { r: visible.rgba.r, g: visible.rgba.g, b: visible.rgba.b, a: visible.rgba.a }
    }
    return undefined
  }
  if (raw.startsWith("#")) {
    const hex = raw.slice(1)
    if (/^[0-9a-f]{3}$/i.test(hex)) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: 1,
      }
    }
    if (/^[0-9a-f]{4}$/i.test(hex)) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: parseInt(hex[3] + hex[3], 16) / 255,
      }
    }
    if (/^[0-9a-f]{6}$/i.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: 1,
      }
    }
    if (/^[0-9a-f]{8}$/i.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: parseInt(hex.slice(6, 8), 16) / 255,
      }
    }
    return undefined
  }
  const match = raw.match(
    /^rgba?\(\s*([+-]?\d*\.?\d+)\s*,\s*([+-]?\d*\.?\d+)\s*,\s*([+-]?\d*\.?\d+)(?:\s*,\s*([+-]?\d*\.?\d+%?))?\s*\)$/i,
  )
  if (match) {
    const rawA = match[4]
    const alpha =
      rawA === undefined
        ? 1
        : rawA.endsWith("%")
          ? kitNumber(rawA.slice(0, -1), 100) / 100
          : kitNumber(rawA, 1)
    return {
      r: clampByte(kitNumber(match[1], 0)),
      g: clampByte(kitNumber(match[2], 0)),
      b: clampByte(kitNumber(match[3], 0)),
      a: Math.max(0, Math.min(1, alpha)),
    }
  }
  return undefined
}

/** Convert any supported kit color/gradient value into a strict 6-digit `#rrggbb` hex or `undefined`. */
export function kitColorHex6(value: unknown, fallback?: string): string | undefined {
  const rgba = kitColorRgba(value)
  if (!rgba) return fallback
  const raw = typeof value === "string" ? value.trim().toLowerCase() : ""
  if (raw === "transparent" || raw === "none") return fallback
  return `#${byteHex(rgba.r)}${byteHex(rgba.g)}${byteHex(rgba.b)}`
}

/** Return the alpha channel (`0..1`) of a kit color/gradient value. */
export function kitColorAlpha(value: unknown, fallback = 1): number {
  const rgba = kitColorRgba(value)
  return rgba ? rgba.a : fallback
}

/** Return unit RGB `[0..1, 0..1, 0..1]` tuple compatible with scene `Cuboid.color`. */
export function kitColorUnitRgb(
  value: unknown,
  fallback: [number, number, number] = [0.2, 0.3, 0.45],
): [number, number, number] {
  const rgba = kitColorRgba(value)
  if (!rgba) return fallback
  return [rgba.r / 255, rgba.g / 255, rgba.b / 255]
}

export function kitColorCss(value: unknown, fallback?: string): string | undefined {
  const rgba = kitColorRgba(value)
  if (!rgba) return fallback
  if (rgba.a >= 0.999) {
    return `#${byteHex(rgba.r)}${byteHex(rgba.g)}${byteHex(rgba.b)}`
  }
  return `rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, ${Number(rgba.a.toFixed(3))})`
}

/** Parse shanhaibi `{ angle, colors: [{ color, position }] }`, CSS gradient, or plain color into gradient stops. */
export function kitGradient(value: unknown): KitGradientSpec | undefined {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const parsed = kitGradient(entry)
      if (parsed) return parsed
    }
    return undefined
  }
  if (typeof value === "string") {
    const parsedCss = parseCssPaint(value)
    if (parsedCss && (parsedCss.kind === "linear" || parsedCss.kind === "radial")) {
      return {
        angle: parsedCss.kind === "linear" ? parsedCss.angleDeg : 180,
        radial: parsedCss.kind === "radial",
        colors: parsedCss.stops.map((s) => ({
          color: rgbaToHexa(s.rgba),
          position: s.position,
        })),
      }
    }
  }
  const rec = kitRecord(value)
  if (rec && Array.isArray(rec.colors) && rec.colors.length > 0) {
    const rawStops = rec.colors
      .map((item, idx) => {
        const stop = kitRecord(item)
        if (!stop) return null
        const css = kitColorCss(stop.color)
        if (!css) return null
        const pos = kitNumber(stop.position, idx === 0 ? 0 : 100)
        return {
          color: css,
          position: pos > 1 ? Math.max(0, Math.min(1, pos / 100)) : Math.max(0, Math.min(1, pos)),
        }
      })
      .filter((s): s is KitGradientStop => s !== null)
      .sort((a, b) => a.position - b.position)
    if (rawStops.length === 0) return undefined
    return {
      angle: kitNumber(rec.angle, 180),
      radial: rec.radial === true || rec.type === "radial",
      colors: rawStops,
    }
  }
  const single = kitColorCss(value)
  if (!single) return undefined
  return {
    angle: 180,
    colors: [{ color: single, position: 0 }],
  }
}

/** Extract normalized font styling from a shanhaibi font option object. */
export function kitTextFont(
  value: unknown,
  fallbackSize = 14,
  fallbackColor = "#e2e8f0",
): KitTextFontSpec {
  const rec = kitRecord(value)
  const rawFamily = kitString(rec?.family, "sans-serif").replace(/^["']|["']$/g, "").trim()
  const rawAlign = kitString(rec?.align).toLowerCase()
  const align =
    rawAlign === "left" || rawAlign === "center" || rawAlign === "right" ? rawAlign : undefined
  const rawVAlign = kitString(rec?.verticalAlign ?? rec?.vAlign).toLowerCase()
  const vAlign =
    rawVAlign === "top" || rawVAlign === "middle" || rawVAlign === "bottom"
      ? rawVAlign
      : undefined
  const color = rec?.color !== undefined ? kitColorHex6(rec.color, fallbackColor) : fallbackColor
  const colorAlpha = rec?.color !== undefined ? kitColorAlpha(rec.color, 1) : 1
  return {
    family: rawFamily || "sans-serif",
    size: Math.max(8, Math.min(240, kitNumber(rec?.size, fallbackSize))),
    color,
    colorAlpha,
    bold: kitBoolean(rec?.bold, false),
    italic: kitBoolean(rec?.italic, false),
    underline: kitBoolean(rec?.underline, false),
    lineThrough: kitBoolean(rec?.["line-through"] ?? rec?.lineThrough, false),
    lineHeight: rec?.lineHeight !== undefined ? kitNumber(rec.lineHeight) : undefined,
    align,
    vAlign,
  }
}

/** Extract normalized raw rows array from a kit source node (`privateData` or `widgetData`). */
export function kitRows(source: ReferenceKitWidget): Record<string, unknown>[] {
  const pd = kitRecord(source.privateData)
  if (pd && Array.isArray(pd.rows)) {
    return pd.rows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
  }
  const wd = kitRecord(source.widgetData)
  if (wd && Array.isArray(wd.rows)) {
    return wd.rows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
  }
  if (Array.isArray(source.options?.data)) {
    return source.options.data.filter(
      (r): r is Record<string, unknown> => Boolean(r && typeof r === "object"),
    )
  }
  return []
}

function extractAxisUids(raw: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : []
  const out: string[] = []
  for (const item of arr) {
    if (typeof item === "string") {
      const trimmed = item.trim()
      if (trimmed) out.push(trimmed)
      continue
    }
    const rec = kitRecord(item)
    if (!rec) continue
    const uidRaw = rec.uid
    if (Array.isArray(uidRaw)) {
      for (let i = uidRaw.length - 1; i >= 0; i--) {
        if (typeof uidRaw[i] === "string" && uidRaw[i].trim()) {
          out.push(uidRaw[i].trim())
          break
        }
      }
    } else if (typeof uidRaw === "string" && uidRaw.trim()) {
      out.push(uidRaw.trim())
    }
  }
  return out
}

function pushUniqueUid(target: string[], uid: string): void {
  if (uid && !target.includes(uid)) target.push(uid)
}

function getFieldKeys(source: ReferenceKitWidget): {
  categoryKeys: string[]
  valueKeys: string[]
  fieldMeta: { uid: string; alias: string; type: string }[]
} {
  const pd = kitRecord(source.privateData)
  const fieldsRaw = Array.isArray(pd?.fields) ? pd.fields : []
  const fieldMeta = fieldsRaw
    .map((f) => {
      const rec = kitRecord(f)
      if (!rec) return null
      return {
        uid: kitString(rec.uid),
        alias: kitString(rec.alias),
        type: kitString(rec.type),
      }
    })
    .filter((f): f is { uid: string; alias: string; type: string } => Boolean(f && f.uid))

  const opts = kitRecord(source.options) ?? {}
  const axisFields = kitRecord(opts["axis-fields"])
  const categoryKeys: string[] = []
  const valueKeys: string[] = []

  if (axisFields) {
    for (const uid of extractAxisUids(axisFields.x)) pushUniqueUid(categoryKeys, uid)
    for (const uid of extractAxisUids(axisFields.y)) pushUniqueUid(valueKeys, uid)
  }

  for (const key of ["axis-x", "axis-category", "axis-date"]) {
    for (const uid of extractAxisUids(opts[key])) pushUniqueUid(categoryKeys, uid)
  }
  for (const key of ["axis-y", "axis-value", "axis-value1", "axis-value2", "axis-line", "axis-size"]) {
    for (const uid of extractAxisUids(opts[key])) pushUniqueUid(valueKeys, uid)
  }

  for (const field of fieldMeta) {
    if (field.type === "string" || field.type === "date" || field.type === "time") {
      if (!valueKeys.includes(field.uid)) pushUniqueUid(categoryKeys, field.uid)
    } else if (field.type === "number" || field.type === "int" || field.type === "float") {
      if (!categoryKeys.includes(field.uid)) pushUniqueUid(valueKeys, field.uid)
    }
  }

  return { categoryKeys, valueKeys, fieldMeta }
}

function fallbackChartRows(widgetType: string): Record<string, unknown>[] {
  switch (widgetType) {
    case "widget.echarts.progress":
    case "widget.echarts.progress-v2":
      return [{ f_1: "进度", f_2: 50 }]
    case "widget.echarts.liquid":
      return [{ f_1: "进度", f_2: 68 }]
    case "widget.echarts.gauge":
      return [{ f_1: 72 }]
    case "widget.echarts.interval-histogram":
    case "widget.echarts.interval-graph":
      return [
        { f_name: "示例1", f_start: 30, f_end: 85 },
        { f_name: "示例2", f_start: 45, f_end: 95 },
        { f_name: "示例3", f_start: 20, f_end: 70 },
      ]
    case "widget.echarts.heatmap":
      return [
        { f_date: "周一", f_name: "早", f_value: 32 },
        { f_date: "周二", f_name: "早", f_value: 58 },
        { f_date: "周一", f_name: "中", f_value: 74 },
        { f_date: "周二", f_name: "中", f_value: 46 },
      ]
    default:
      return [
        { f_name: "示例1", f_value1: 1048, f_value2: 650 },
        { f_name: "示例2", f_value1: 735, f_value2: 520 },
        { f_name: "示例3", f_value1: 580, f_value2: 430 },
        { f_name: "示例4", f_value1: 484, f_value2: 390 },
      ]
  }
}

function visibleColorFromGradient(g: KitGradientSpec): string {
  const visible = g.colors.find((s) => (kitColorRgba(s.color)?.a ?? 0) > 0)
  return (visible ?? g.colors[0]).color
}

function makeTranslucentAreaGradient(
  colorCss: string,
  topAlpha = 0.35,
): KitGradientSpec | undefined {
  const rgba = kitColorRgba(colorCss)
  if (!rgba) return undefined
  return {
    angle: 180,
    colors: [
      { color: `rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, ${topAlpha})`, position: 0 },
      { color: `rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, 0)`, position: 1 },
    ],
  }
}

function extractSeriesColors(opts: Record<string, unknown>): {
  colors: string[]
  gradients: KitGradientSpec[]
  areaGradients: KitGradientSpec[]
} {
  const colors: string[] = []
  const gradients: KitGradientSpec[] = []
  const areaGradients: KitGradientSpec[] = []

  const pushColorCandidate = (raw: unknown) => {
    const g = kitGradient(raw)
    if (g && g.colors.length > 0) {
      gradients.push(g)
      colors.push(visibleColorFromGradient(g))
      return
    }
    const c = kitColorCss(raw)
    if (c) colors.push(c)
  }

  const pushAreaCandidate = (raw: unknown, fallbackColorCss?: string) => {
    const g = raw !== undefined ? kitGradient(raw) : undefined
    if (g && g.colors.length > 0) {
      areaGradients.push(g)
      return
    }
    if (fallbackColorCss) {
      const synth = makeTranslucentAreaGradient(fallbackColorCss)
      if (synth) areaGradients.push(synth)
    }
  }

  const cluster = kitRecord(opts["series-color-cluster"])
  if (cluster && Array.isArray(cluster.indexes)) {
    const usedKeys = new Set(cluster.indexes.map((k) => kitString(k)))
    const extraItems = Object.entries(cluster)
      .filter(([k, v]) => k !== "indexes" && !usedKeys.has(k) && Boolean(kitRecord(v)))
      .map(([, v]) => kitRecord(v)!)
    let extraCursor = 0

    for (const idxKey of cluster.indexes) {
      let item = kitRecord(cluster[kitString(idxKey)])
      let lineRaw = item?.["series-color2"] ?? item?.["series-color"] ?? item?.color
      let areaRaw = item?.["area-color"]
      if (!item || (lineRaw === undefined && areaRaw === undefined)) {
        while (extraCursor < extraItems.length) {
          const candidateExtra = extraItems[extraCursor++]
          const extraLine =
            candidateExtra["series-color2"] ?? candidateExtra["series-color"] ?? candidateExtra.color
          const extraArea = candidateExtra["area-color"]
          if (extraLine !== undefined || extraArea !== undefined) {
            item = candidateExtra
            lineRaw = extraLine
            areaRaw = extraArea
            break
          }
        }
      }

      const lineGrad = lineRaw !== undefined ? kitGradient(lineRaw) : undefined
      const lineCss = lineRaw !== undefined ? kitColorCss(lineRaw) : undefined
      if (lineGrad && lineGrad.colors.length > 0) {
        gradients.push(lineGrad)
        const baseCss = visibleColorFromGradient(lineGrad)
        colors.push(baseCss)
        pushAreaCandidate(areaRaw, baseCss)
      } else if (lineCss) {
        colors.push(lineCss)
        pushAreaCandidate(areaRaw, lineCss)
      } else if (areaRaw !== undefined) {
        const areaGrad = kitGradient(areaRaw)
        if (areaGrad && areaGrad.colors.length > 0) {
          const baseCss = visibleColorFromGradient(areaGrad)
          colors.push(baseCss)
          areaGradients.push(areaGrad)
        }
      } else {
        const fallbackCss =
          DEFAULT_KIT_PALETTE.find((c) => !colors.includes(c)) ??
          colors[colors.length - 1] ??
          DEFAULT_KIT_PALETTE[colors.length % DEFAULT_KIT_PALETTE.length]
        colors.push(fallbackCss)
        pushAreaCandidate(undefined, fallbackCss)
      }
    }
  }

  if (Array.isArray(opts.palette)) {
    for (const p of opts.palette) {
      pushColorCandidate(p)
    }
  }

  const singleKeys = [
    "bar-color",
    "series-color",
    "progress-color",
    "line-color",
    "liquid-color",
    "color",
  ]
  for (const key of singleKeys) {
    if (opts[key] !== undefined) pushColorCandidate(opts[key])
  }

  const resolvedColors = colors.length > 0 ? colors : DEFAULT_KIT_PALETTE
  if (areaGradients.length === 0) {
    for (const c of resolvedColors) {
      const synth = makeTranslucentAreaGradient(c)
      if (synth) areaGradients.push(synth)
    }
  }

  return {
    colors: resolvedColors,
    gradients,
    areaGradients,
  }
}

function buildGenericRows(
  rawRows: Record<string, unknown>[],
  categoryKeys: string[],
  valueKeys: string[],
  fieldMeta: { uid: string; alias: string; type: string }[],
): { rows: ChartRow[]; seriesLabels: string[] } {
  if (rawRows.length === 0) return { rows: [], seriesLabels: ["系列1"] }

  const sample = rawRows[0]
  const catKey =
    categoryKeys.find((k) => sample[k] !== undefined) ??
    Object.keys(sample).find((k) => typeof sample[k] === "string") ??
    ""

  const detectedValKeys =
    valueKeys.filter((k) => sample[k] !== undefined).length > 0
      ? valueKeys.filter((k) => sample[k] !== undefined)
      : Object.keys(sample).filter((k) => k !== catKey && typeof sample[k] === "number")

  const vKeys = detectedValKeys.length > 0 ? detectedValKeys : ["f_value", "f_value1", "f_2", "value"]

  const rows: ChartRow[] = rawRows.map((row, idx) => {
    const name = catKey ? kitString(row[catKey], `类目${idx + 1}`) : `项${idx + 1}`
    const v0 = kitNumber(row[vKeys[0]] ?? row.value, 0)
    const out: ChartRow = { name, value: v0 }
    if (vKeys[1] && row[vKeys[1]] !== undefined) out.value2 = kitNumber(row[vKeys[1]], 0)
    if (vKeys[2] && row[vKeys[2]] !== undefined) out.value3 = kitNumber(row[vKeys[2]], 0)
    return out
  })

  const seriesLabels = vKeys.map(
    (uid, idx) => fieldMeta.find((f) => f.uid === uid)?.alias || `系列${idx + 1}`,
  )
  return { rows, seriesLabels }
}

function mapSpecialRows(
  widgetType: string,
  rawRows: Record<string, unknown>[],
  opts: Record<string, unknown>,
  categoryKeys: string[],
  valueKeys: string[],
  fieldMeta: { uid: string; alias: string; type: string }[],
): { rows: ChartRow[]; seriesLabels?: string[]; extra?: Record<string, unknown> } {
  if (rawRows.length === 0) {
    return { rows: [] }
  }
  switch (widgetType) {
    case "widget.echarts.histogram": {
      const valKey = valueKeys[0] ?? Object.keys(rawRows[0] ?? {})[0] ?? "f_title"
      const values = rawRows
        .map((r) => kitNumber(r[valKey] ?? r.value, NaN))
        .filter((n) => Number.isFinite(n))
      const method = kitString(opts["class-interval"] ?? opts["histogram-type"] ?? opts.binMethod, "squareRoot")
      const rows = histogramBins(values, method)
      return { rows, extra: { histogramValues: values } }
    }

    case "widget.echarts.box-diagram": {
      const keys = valueKeys.length > 0 ? valueKeys : Object.keys(rawRows[0] ?? {})
      const bindings = keys.map((uid) => ({ uid }))
      const aliases = new Map<string, string>(
        fieldMeta.map((f) => [f.uid, f.alias || f.uid]),
      )
      const rows = boxPlotRows(rawRows as ChartRow[], bindings, aliases)
      return { rows }
    }

    case "widget.echarts.interval-histogram":
    case "widget.echarts.interval-graph": {
      const rows: ChartRow[] = rawRows.map((r, i) => {
        const name = kitString(r.f_name ?? r[categoryKeys[0]] ?? r.name, `区间${i + 1}`)
        const start = kitNumber(r.f_start ?? r.start ?? r[valueKeys[0]], 0)
        const end = kitNumber(r.f_end ?? r.end ?? r[valueKeys[1]], start + 10)
        return { name, start, end, value: Math.max(0, end - start) }
      })
      return { rows }
    }

    case "widget.echarts.area-interval": {
      const rows: ChartRow[] = rawRows.map((r, i) => {
        const name = kitString(r.f_name ?? r[categoryKeys[0]] ?? r.name, `项${i + 1}`)
        const value = kitNumber(r.f_value ?? r.value, 0)
        const pairText = kitString(r.f_interval ?? r.interval, "0,100")
        const parts = pairText.split(/[,\s]+/).map((p) => kitNumber(p, 0))
        const start = parts[0] ?? 0
        const end = parts[1] ?? value
        return { name, value, interval: pairText, start, end, value2: start, value3: end }
      })
      return { rows }
    }

    case "widget.echarts.sankey-v2": {
      const rows: ChartRow[] = rawRows.map((r) => ({
        name: `${kitString(r.f_sample_source ?? r.source, "A")} -> ${kitString(r.f_sample_target ?? r.target, "B")}`,
        source: kitString(r.f_sample_source ?? r.source, "Page"),
        target: kitString(r.f_sample_target ?? r.target, "Home"),
        value: kitNumber(r.f_sample_value ?? r.value, 10),
      }))
      return { rows }
    }

    case "widget.echarts.bullet": {
      const rows: ChartRow[] = rawRows.map((r, i) => {
        const name = kitString(r.f_title ?? r[categoryKeys[0]] ?? r.name, `指标${i + 1}`)
        const rangesStr = kitString(r.f_ranges ?? r.ranges, "150,225,300")
        const ranges = Array.isArray(r.f_ranges)
          ? r.f_ranges.map((x) => kitNumber(x, 0))
          : rangesStr.split(",").map((x) => kitNumber(x, 0))
        return {
          name,
          value: kitNumber(r.f_actual ?? r.actual ?? r.value, 0),
          target: kitNumber(r.f_target ?? r.target, 0),
          ranges,
        }
      })
      return { rows }
    }

    case "widget.echarts.gantt": {
      const parsed: ChartRow[] = rawRows.map((r, i) => {
        const name = kitString(r.sample_name ?? r.name ?? r[categoryKeys[0]], `任务${i + 1}`)
        const start =
          chartDate(kitString(r.sample_startTime ?? r.startTime ?? r.start, "2024-01-01")) ??
          Date.parse("2024-01-01")
        const end =
          chartDate(kitString(r.sample_endTime ?? r.endTime ?? r.end, "2024-01-05")) ??
          start + 86_400_000 * 4
        const value = kitNumber(r.sample_value ?? r.value, 0.5)
        return { name, start, end, value, progress: value }
      })
      return {
        rows: parsed,
        extra: { ganttTickLabels: ganttTicks(parsed) },
      }
    }

    case "widget.echarts.river": {
      const categories: string[] = []
      const byDate = new Map<string, Map<string, number>>()
      for (const r of rawRows) {
        const d = kitString(r.f_date ?? r.date ?? r[categoryKeys[0]], "2024-01-01")
        const cat = kitString(r.f_category ?? r.category ?? "系列1")
        const v = kitNumber(r.f_value ?? r.value, 0)
        if (!categories.includes(cat)) categories.push(cat)
        let bucket = byDate.get(d)
        if (!bucket) {
          bucket = new Map()
          byDate.set(d, bucket)
        }
        bucket.set(cat, (bucket.get(cat) ?? 0) + v)
      }
      const rows: ChartRow[] = [...byDate.entries()].map(([date, bucket]) => {
        const streamValues = categories.map((cat) => bucket.get(cat) ?? 0)
        return {
          name: date,
          value: streamValues[0] ?? 0,
          value2: streamValues[1],
          value3: streamValues[2],
          streamValues,
        }
      })
      return { rows, seriesLabels: categories }
    }

    case "widget.echarts.roadmap": {
      const rows: ChartRow[] = rawRows.map((r, i) => ({
        name: kitString(r.f_catalog ?? r.catalog ?? r.name, `点${i + 1}`),
        x: kitNumber(r.f_value1 ?? r.x, i),
        xLabel: String(kitNumber(r.f_value1 ?? r.x, i)),
        value: kitNumber(r.f_value2 ?? r.value, 0),
      }))
      return { rows }
    }

    case "widget.echarts.heatmap":
    case "widget.echarts.polar-heatmap":
    case "widget.echarts.color-lump": {
      const rows: ChartRow[] = rawRows.map((r, i) => {
        const xLabel = kitString(r.f_date ?? r.f_year ?? r[categoryKeys[0]], `X${i + 1}`)
        const yLabel = kitString(r.f_name ?? r[categoryKeys[1]] ?? r.name, `Y${i + 1}`)
        const value = kitNumber(r.f_value ?? r[valueKeys[0]] ?? r.value, 0)
        return { name: yLabel, xLabel, value }
      })
      return { rows }
    }

    case "widget.echarts.punch": {
      const rows: ChartRow[] = rawRows.map((r, i) => {
        const dateStr = kitString(r.f_1 ?? r[categoryKeys[0]] ?? r.name, `项${i + 1}`)
        const val = kitNumber(r.f_2 ?? r[valueKeys[0]] ?? r.value, 0)
        const period = dateStr.split("-")[0] || dateStr
        return { name: dateStr, period, value: val }
      })
      return { rows }
    }

    case "widget.echarts.pizza": {
      const counts = new Map<string, number>()
      for (const r of rawRows) {
        const k = kitString(r.f_angle ?? r[categoryKeys[0]] ?? r.name, "项")
        counts.set(k, (counts.get(k) ?? 0) + kitNumber(r.f_value ?? r.value, 1))
      }
      const rows: ChartRow[] = [...counts.entries()].map(([name, value]) => ({ name, value }))
      return { rows }
    }

    case "widget.echarts.waterfall": {
      const rows: ChartRow[] = rawRows.map((r, i) => ({
        name: kitString(r.f_name ?? r[categoryKeys[0]] ?? r.name, `项${i + 1}`),
        value: kitNumber(r.f_value ?? r[valueKeys[0]] ?? r.value, 0),
      }))
      return { rows }
    }

    case "widget.echarts.progress":
    case "widget.echarts.progress-v2":
    case "widget.echarts.gauge":
    case "widget.echarts.liquid": {
      const first = rawRows[0] ?? {}
      const label = kitString(first.f_1 ?? first[categoryKeys[0]] ?? first.name, "进度")
      const valKey = valueKeys[0] ?? (first.f_2 !== undefined ? "f_2" : "f_1")
      const hasRowVal = first[valKey] !== undefined || first.value !== undefined
      const value =
        widgetType === "widget.echarts.progress" && opts["progress-value"] !== undefined
          ? kitNumber(opts["progress-value"], 50)
          : hasRowVal
            ? kitNumber(first[valKey] ?? first.value, 50)
            : kitNumber(opts["progress-value"], widgetType.startsWith("widget.echarts.progress") ? 50 : 65)
      return { rows: [{ name: label, value }] }
    }

    default:
      return buildGenericRows(rawRows, categoryKeys, valueKeys, fieldMeta)
  }
}

function extractChartPadding(opts: Record<string, unknown>): [number, number, number, number] {
  const sides = ["top", "right", "bottom", "left"] as const
  return sides.map((side) => {
    if (opts[`padding-${side}`] !== "diy") return NaN
    const raw = opts[`padding-${side}-diy`]
    if (raw === undefined || raw === null || raw === "") return NaN
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : NaN
  }) as [number, number, number, number]
}

function mapDotShape(raw: unknown): string | undefined {
  const str = kitString(raw).trim()
  if (!str) return undefined
  if (str === "emptyRect") return "squareEmpty"
  return str
}

function buildProgressChartOptions(
  opts: Record<string, unknown>,
  colors: string[],
  gradients: KitGradientSpec[],
): Record<string, unknown> {
  const shapeRaw = kitString(opts.shape ?? opts["progress-shape"] ?? opts.progressType, "ring").toLowerCase()
  const progressShape = shapeRaw.includes("column")
    ? "column"
    : shapeRaw.includes("rect") || shapeRaw.includes("bar") || shapeRaw.includes("line")
      ? "line"
      : "ring"
  const ringBg = kitColorCss(opts["shape-background"] ?? opts["progress-bg-color"] ?? opts["bg-color"])
  const endPointImg = kitFileUrl(opts["end-point-image"] ?? opts["point-image"])
  const [epW, epH] = kitPair(opts["end-point-image-size"], [14, 14])
  const rawSpotlight = opts.category_spotlight !== undefined ? kitString(opts.category_spotlight, "default") : undefined
  const rawDataType = opts["data-type"] !== undefined ? kitString(opts["data-type"], "number") : undefined
  return {
    progressShape,
    ...(rawSpotlight !== undefined ? { progressCategorySpotlight: rawSpotlight } : {}),
    ...(opts["progress-value"] !== undefined ? { progressValue: kitNumber(opts["progress-value"], 50) } : {}),
    ...(rawDataType !== undefined ? { progressDataType: rawDataType === "percent" ? "percent" : "number" } : {}),
    progressRingWidth: kitNumber(
      opts["ring-size"] ?? opts["progress-width"] ?? opts["ring-width"],
      progressShape === "ring" ? 12 : 6,
    ),
    progressBackground: ringBg ?? "rgba(255, 255, 255, 0.14)",
    progressFillShape: kitString(opts["bar-shape"] ?? opts["fill-shape"], "normal"),
    progressBurstCount: kitNumber(opts["burst-count"], 24),
    progressBurstGap: kitNumber(opts["burst-gap"], 4),
    progressBurstBackground: kitColorCss(opts["burst-bg-color"]) ?? "rgba(255, 255, 255, 0.14)",
    progressRadius: kitNumber(opts["fill-border-radius"] ?? opts["progress-radius"], 0),
    progressEndPointEnabled: kitBoolean(opts["end-point"], false),
    progressEndPointImage: endPointImg || undefined,
    progressEndPointImageWidth: epW,
    progressEndPointImageHeight: epH,
    startAngle: opts["start-angle"] !== undefined ? -kitNumber(opts["start-angle"], 90) : -90,
    endAngle: opts["end-angle"] !== undefined ? -kitNumber(opts["end-angle"], -270) : 270,
    kitBarGradients: gradients,
    colors,
  }
}

function extractTopShapeColor(opts: Record<string, unknown>): string | undefined {
  const cluster = kitRecord(opts["top-shape-color-cluster"])
  if (cluster && Array.isArray(cluster.indexes) && cluster.indexes.length > 0) {
    const firstKey = kitString(cluster.indexes[0])
    const item = firstKey ? kitRecord(cluster[firstKey]) : undefined
    const raw = item?.["top-shape-fill"] ?? item?.["top-shape-color"] ?? item?.color
    const css = kitColorCss(raw)
    if (css) return css
  }
  return kitColorCss(opts["top-shape-fill"] ?? opts["top-shape-color"])
}

/** Return the digitalTwin `WidgetKind` + optional `variant` for an ECharts widgetType, or `null` for wordle/map. */
export function kitChartKindSpec(
  widgetType: string,
): { kind: WidgetKind; variant?: string } | null {
  if (widgetType in ECHARTS_KIND_MAP) {
    return ECHARTS_KIND_MAP[widgetType] ?? null
  }
  if (widgetType.startsWith("widget.echarts.")) {
    return { kind: "barGrouped" }
  }
  return null
}

/**
 * Applies kit-level `数据筛选` options (`filter`, `filter-condition`, `filter-data-row-num`,
 * `filter-data-start-rows-num`, `filter-data-rows`, `filter-condition-select`, `direct-judge`)
 * uniformly for ALL kit widget kinds (charts, tables, lists, text, cards, trend, wordle).
 */
export function filteredKitRows(
  source: ReferenceKitWidget,
  conditionCtx?: KitConditionContext,
  overrideRows?: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const opts = kitRecord(source.options) ?? {}
  let rawRows: Record<string, unknown>[] = overrideRows ? [...overrideRows] : kitRows(source)
  if (rawRows.length === 0) return rawRows

  const rawCondition = kitRecord(opts["filter-condition"])
  if (conditionCtx && rawCondition && Array.isArray(rawCondition.groups)) {
    return filterConditionRows(
      rawRows,
      rawCondition as unknown as Parameters<typeof filterConditionRows>[1],
      conditionCtx,
    )
  }
  if (!opts.filter || typeof opts["filter-condition"] !== "string") {
    return rawRows
  }
  const filterMode = opts["filter-condition"]
  let spec: DataFilterConfig | undefined
  if (filterMode === "data-row") {
    spec = {
      enabled: true,
      mode: "rowIndex",
      rowIndex: Number(opts["filter-data-row-num"]) || 1,
    }
  } else if (filterMode === "data-rows") {
    spec = {
      enabled: true,
      mode: "limit",
      startRow: Number(opts["filter-data-start-rows-num"]) || 1,
      limitCount:
        opts["filter-data-rows"] === undefined || opts["filter-data-rows"] === null || opts["filter-data-rows"] === ""
          ? undefined
          : Number(opts["filter-data-rows"]),
    }
  } else if (filterMode === "data-condition") {
    spec = {
      enabled: true,
      mode: "condition",
      conditionId: kitString(opts["filter-condition-select"]),
    }
  } else if (filterMode === "direct-judge") {
    const rawTbl = kitString(opts["filter-table"]).trim()
    const sep = rawTbl.includes("::") ? "::" : rawTbl.includes(":") ? ":" : ""
    const sepIdx = sep ? rawTbl.indexOf(sep) : -1
    const directSourceId =
      sepIdx > 0 ? rawTbl.slice(0, sepIdx).trim() : rawTbl && rawTbl !== "$current" ? rawTbl : undefined
    const directTableId = sepIdx > 0 ? rawTbl.slice(sepIdx + sep.length).trim() : undefined
    spec = {
      enabled: true,
      mode: "direct",
      directSourceId,
      directTableId,
      directField: kitString(opts["filter-table-field"]).trim(),
      directOperator: kitString(opts["filter-table-field-condition"], "eq"),
      directValue: kitString(opts["filter-table-field-value"]),
    }
  }
  if (!spec) return rawRows
  const extCtx = conditionCtx as (KitConditionContext & {
    dataSources?: readonly import("@/lib/api").DataSourceDef[]
    resolvedTablesBySourceId?: ReadonlyMap<string, import("@/lib/data/tableParser").ResolvedTable[]>
  }) | undefined
  return applyUniversalRowFilter(rawRows as EngineRow[], spec, conditionCtx, undefined, {
    primarySourceId: kitString(opts.__dt_public_source_id) || undefined,
    primaryTableId: kitString(opts.__dt_public_table_id) || undefined,
    dataSources: extCtx?.dataSources,
    resolvedTablesBySourceId: extCtx?.resolvedTablesBySourceId,
  }) as Record<string, unknown>[]
}

/**
 * Convert a shanhaibi `widget.echarts.*` node into a digitalTwin `ChartState`.
 * Returns `null` for `wordle` and `map-china*`/`map-country`/`map-global` widgets.
 */
export function kitWidgetToChartState(
  source: ReferenceKitWidget,
  conditionCtx?: KitConditionContext,
): ChartState | null {
  const widgetType = kitString(source.type || source.widgetType)
  const spec = kitChartKindSpec(widgetType)
  if (!spec) return null

  const opts = kitRecord(source.options) ?? {}
  const { categoryKeys, valueKeys, fieldMeta } = getFieldKeys(source)

  const unfilteredRows = kitRows(source)
  let rawRows = filteredKitRows(source, conditionCtx)
  const hasActiveFilter =
    Boolean(kitRecord(opts["filter-condition"])?.groups) ||
    (Boolean(opts.filter) &&
      typeof opts["filter-condition"] === "string" &&
      opts["filter-condition"] !== "no-condition")
  // DEF-BOARD-42: when an active filter eliminates all rows (or rows existed before filtering),
  // keep `rawRows = []` instead of reviving fake sample rows from `fallbackChartRows`.
  if (rawRows.length === 0 && !hasActiveFilter && unfilteredRows.length === 0) {
    rawRows = fallbackChartRows(widgetType)
  }

  const mapped = mapSpecialRows(widgetType, rawRows, opts, categoryKeys, valueKeys, fieldMeta)
  const { colors, gradients, areaGradients } = extractSeriesColors(opts)
  const theme = kitString(opts.theme).toLowerCase() === "light" ? "light" : "dark"

  const labelFont = kitTextFont(opts["label-font"], 12, "#dbeafe")
  const pie3dValueFont = kitTextFont(opts["label-value-font"], 16, "#a9b1c9")
  const legendFont = kitTextFont(opts["legend-font"], 12, "#94a3b8")
  const xFont = kitTextFont(opts["x-font"], 11, "#94a3b8")
  const yFont = kitTextFont(opts["y-font"], 11, "#94a3b8")

  const isBubble = widgetType === "widget.echarts.bubble"
  const isArea = spec.kind === "area" || spec.kind === "areaStacked"
  const isDualAxis = spec.kind === "dualAxis"
  const is3dPie =
    spec.kind === "pie3d" ||
    spec.kind === "donut3d" ||
    spec.kind === "rose3d" ||
    spec.kind === "roseRing3d"
  const is3dBar = spec.kind === "bar3dGrouped" || spec.kind === "bar3dStacked"
  const isPie = spec.kind === "pie" || spec.kind === "pieBasic" || spec.kind === "pieRose"

  let seriesLabels =
    mapped.seriesLabels ??
    (valueKeys.length > 0
      ? valueKeys.map((uid, i) => fieldMeta.find((f) => f.uid === uid)?.alias || `系列${i + 1}`)
      : ["系列1"])

  if (isBubble) {
    const primaryUid = valueKeys[0]
    const primaryAlias = primaryUid ? fieldMeta.find((f) => f.uid === primaryUid)?.alias : undefined
    seriesLabels = [primaryAlias || "数值"]
  }

  const labelPadZeros = kitBoolean(opts["label-complete-zero"] ?? opts["complete-zero"], false)
  const decimals = kitNumber(
    opts["label-decimal-places"] ?? opts["decimal-places"],
    labelPadZeros ? 2 : 0,
  )
  const innerWidthRaw = opts["shape-inner-width"] ?? opts["ring-size"]
  const innerRadius =
    innerWidthRaw !== undefined && kitNumber(innerWidthRaw, 999) <= 24
      ? Math.max(0.52, Math.min(0.86, 1 - kitNumber(innerWidthRaw, 16) / 80))
      : (kitNumber(opts["inner-radius"], spec.kind === "pie" ? 55 : 0) || undefined)

  const dotSizeRaw = opts["unified-dot-size"] ?? opts["series-dot-size"]
  const dotShape = mapDotShape(opts["unified-dot-shape-type"] ?? opts["series-dot-shape-type"])
  const customCategoryCount =
    opts["series-shape-number-type"] !== "all" &&
    opts["shape-column-number"] !== undefined &&
    kitNumber(opts["shape-column-number"], 0) > 0
      ? Math.max(1, Math.floor(kitNumber(opts["shape-column-number"], 5)))
      : undefined
  const barWidth =
    kitNumber(opts["shape-column-width"] ?? opts["bar-width"] ?? opts["column-width"], 0) ||
    undefined
  const barWidthMode = opts["shape-column-width-type"] === "custom" ? "custom" : undefined

  const isProgress = spec.variant === "progress"
  const topShapeEnabled = kitBoolean(opts["top-shape"], false)
  const topShapeColor = topShapeEnabled ? extractTopShapeColor(opts) : undefined
  const yUnitText = kitBoolean(opts["y-unit"], false) ? kitString(opts["y-unit-text"]).trim() : ""

  const chartOptions: Record<string, unknown> = {
    kitType: widgetType,
    theme,
    variant: spec.variant,
    ...(spec.variant === "waffle" ? {
      waffleSize: kitNumber(opts["waffle-size"], 15),
      waffleItemGap: kitNumber(opts["waffle-itemgap"], 5),
      waffleColumnMajor: true,
      waffleAutoGrid: true,
    } : {}),
    colors,
    seriesLabels,
    seriesCount: isBubble ? 1 : Math.max(1, seriesLabels.length),
    kitBarGradients: gradients,
    kitLineGradients: gradients,
    kitAreaGradients: areaGradients,
    showLabels: kitBoolean(opts.label, false),
    labelSize: labelFont.size,
    labelColor: labelFont.color,
    labelPosition:
      opts["label-position"] !== undefined
        ? kitString(opts["label-position"])
        : widgetType === "widget.echarts.bar-stack"
          ? "right"
          : undefined,
    labelSpacing:
      opts["label-shape-spacing"] !== undefined
        ? kitNumber(opts["label-shape-spacing"], 6)
        : undefined,
    showLegend: kitBoolean(opts.legend, !isProgress),
    legendSize: legendFont.size,
    legendFontSize: legendFont.size,
    legendColor: legendFont.color,
    legendPosition: kitString(opts["legend-position"], "top-right"),
    legendMarker: opts["legend-icon"] !== undefined ? kitString(opts["legend-icon"]) : undefined,
    legendMarkerSize:
      opts["legend-icon-size"] !== undefined ? kitNumber(opts["legend-icon-size"], 10) : undefined,
    legendGap:
      opts["legend-itemGap"] !== undefined ? kitNumber(opts["legend-itemGap"], 10) : undefined,
    showXAxis: kitBoolean(opts["x-display"], true),
    showAxisLineX: kitBoolean(opts["x-line"], true),
    showAxisTicksX: kitBoolean(opts["x-tickline"], false),
    showAxisLabelX: kitBoolean(opts["x-display"], true),
    axisLineColorX: kitColorCss(opts["x-line-color"]),
    ...(opts["x-line-width"] !== undefined ? { axisLineWidthX: kitNumber(opts["x-line-width"], 1) } : {}),
    axisTickColorX: kitColorCss(opts["x-tickline-color"]),
    xAxisColor: xFont.color,
    xAxisFontSize: xFont.size,
    xAxisLabelSize: xFont.size,
    xAxisLabelColor: xFont.color,
    ...(opts["x-label-offset"] !== undefined ? { xLabelOffset: kitNumber(opts["x-label-offset"], 6) } : {}),
    ...(opts.boundaryGap !== undefined ? { boundaryGap: kitBoolean(opts.boundaryGap, true) } : {}),
    showYAxis: kitBoolean(opts["y-display"], true),
    showAxisLineY: kitBoolean(opts["y-line"], false),
    showAxisTicksY: kitBoolean(opts["y-tickline"], false),
    showAxisLabelY: kitBoolean(opts["y-display"], true),
    axisLineColorY: kitColorCss(opts["y-line-color"]),
    axisTickColorY: kitColorCss(opts["y-tickline-color"]),
    yAxisColor: yFont.color,
    yAxisFontSize: yFont.size,
    yAxisLabelSize: yFont.size,
    yAxisLabelColor: yFont.color,
    ...(opts["y-label-offset"] !== undefined ? { yLabelOffset: kitNumber(opts["y-label-offset"], 6) } : {}),
    ...(opts["y-scale-range"] === "custom" ||
    opts["y-scale-min"] !== undefined ||
    opts["y-scale-max"] !== undefined
      ? {
          axisRangeModeY: "custom",
          ...(opts["y-scale-min"] !== undefined ? { axisMinY: kitNumber(opts["y-scale-min"], 0) } : {}),
          ...(opts["y-scale-max"] !== undefined ? { axisMaxY: kitNumber(opts["y-scale-max"], 100) } : {}),
        }
      : {}),
    ...(opts["y-scale-interval"] !== undefined && kitNumber(opts["y-scale-interval"], 0) > 0
      ? { axisIntervalY: kitNumber(opts["y-scale-interval"], 0) }
      : {}),
    ...(yUnitText ? { showYAxisUnit: true, yAxisUnitText: yUnitText } : {}),
    showGrid: kitBoolean(opts.grid, true),
    showGridX: kitBoolean(opts["grid-x-display"], false),
    showGridY:
      opts["grid-y-display"] !== undefined
        ? kitBoolean(opts["grid-y-display"], false)
        : opts.grid !== undefined
          ? kitBoolean(opts.grid, true)
          : !spec.kind.startsWith("barHorizontal"),
    gridStyleX:
      opts["grid-x-line-type"] !== undefined ? kitString(opts["grid-x-line-type"]) : undefined,
    gridStyleY:
      opts["grid-y-line-type"] !== undefined ? kitString(opts["grid-y-line-type"]) : undefined,
    gridColorX: kitColorCss(opts["grid-x-line-color"] ?? opts["grid-line-color"]),
    gridColorY: kitColorCss(opts["grid-y-line-color"] ?? opts["grid-line-color"]),
    ...(opts["grid-y-line-width"] !== undefined ? { gridWidthY: kitNumber(opts["grid-y-line-width"], 1) } : {}),
    ...(opts["grid-y-line-dotted-width"] !== undefined
      ? { gridDashY: kitNumber(opts["grid-y-line-dotted-width"], 4) }
      : {}),
    smooth: kitBoolean(opts.smooth ?? opts["unified-shape-smooth"], widgetType.includes("smooth")),
    ...(opts["unified-shape-size"] !== undefined ? { lineWidth: kitNumber(opts["unified-shape-size"], 2) } : {}),
    ...(isArea ? { fillOpacity: kitNumber(opts["fill-opacity"], 0.35), gradient: true } : {}),
    ...(dotShape ? { pointShape: dotShape } : {}),
    ...(dotSizeRaw !== undefined
      ? { pointRadius: Math.max(1.5, kitNumber(dotSizeRaw, 6) / 2) }
      : {}),
    ...(isBubble
      ? {
          pointShadowColor: kitColorCss(opts["point-shadow-color"]),
          pointShadowBlur: kitNumber(opts["point-shadow-blur"], 0) || undefined,
          bubbleStrokeWidth: kitNumber(opts["bubble-outline-width"], 0) || undefined,
        }
      : {}),
    barWidth,
    barWidthMode,
    barGroupGap:
      opts["shape-column-bargap"] !== undefined
        ? kitNumber(opts["shape-column-bargap"], 10)
        : undefined,
    barRadius:
      kitNumber(opts["bar-radius"] ?? opts["column-radius"] ?? opts["shape-column-radius"], 0) ||
      undefined,
    barBorderRadius:
      kitNumber(opts["bar-radius"] ?? opts["column-radius"] ?? opts["shape-column-radius"], 0) ||
      undefined,
    ...(topShapeEnabled
      ? {
          barTopShape: true,
          barTopShapePosition: kitBoolean(opts["top-shape-position"], true),
          barTopShapeType:
            kitString(opts["top-shape-type"], "polygon") === "image"
              ? "image"
              : kitString(opts["top-shape-type"], "polygon") === "circle"
                ? "circle"
                : "polygon",
          barTopShapeTopWidth: kitNumber(opts["top-shape-top-width"], 15),
          barTopShapeBottomWidth: kitNumber(opts["top-shape-bottom-width"], 15),
          barTopShapeHeight: kitNumber(opts["top-shape-height"], 2),
          barTopShapeRadius: kitNumber(opts["top-shape-radius"], 6),
          barTopShapeDistance: kitNumber(opts["top-shape-distance"], 2),
          barTopShapeColorMode:
            kitString(opts["top-shape-color-select"], "follow") === "customize" ? "customize" : "follow",
          ...(topShapeColor ? { barTopShapeColor: topShapeColor } : {}),
        }
      : {}),
    ...(customCategoryCount !== undefined
      ? { categoryVisibilityMode: "custom", visibleCategoryCount: customCategoryCount }
      : {}),
    ...(isDualAxis
      ? {
          showRightAxis: kitBoolean(opts["y-polyline-display"], true),
          showRightAxisLabel: kitBoolean(opts["y-polyline-display"], true),
          rightAxisValueFormat:
            kitString(opts["y-polyline-text-type"]) === "percent" ? "percent" : "normal",
          tooltipRightFormat:
            kitString(opts["tooltip-right-text-type"]) === "percent" ? "percent" : undefined,
          rightAxisStartSeries: Math.max(1, valueKeys.length - 1),
        }
      : {}),
    pieRadius: kitNumber(opts["pie-radius"] ?? opts["outer-radius"], 0) || undefined,
    innerRadius,
    pieInnerRadius: innerRadius,
    ...(isPie
      ? {
          pieLabelPosition: kitString(opts["label-position"], "outside"),
          pieLabelNameOutside: kitBoolean(
            opts["label-name-visible_outside"] ?? opts["label-name-visible"],
            true,
          ),
          pieLabelValueOutside: kitBoolean(
            opts["label-value-visible_outside"] ?? opts["label-value-visible"],
            true,
          ),
          pieLabelNameInside: kitBoolean(opts["label-name-visible-inside"], false),
          pieLabelValueInside: kitBoolean(opts["label-value-visible-inside"], false),
          pieLabelNameSizeInside: kitNumber(kitRecord(opts["label-font-inside"])?.size, 20),
          pieLabelNameColorInside: kitColorCss(
            kitRecord(opts["label-font-inside"])?.color,
            "#ffffff",
          ),
          pieShowCenterSum: kitBoolean(opts["show-center-sum"], false),
          pieGap: kitNumber(opts["ring-spacing"] ?? opts["pie-gap"], 0),
          pieLabelSpacing: kitNumber(opts["label-spacing"], 6),
        }
      : {}),
    ...(is3dPie
      ? {
          pie3dLabelEnabled: kitBoolean(opts.label, true),
          pie3dLabelPosition: kitString(opts["label-position"], "outside"),
          pie3dLabelFontSize: pie3dValueFont.size,
          pie3dLabelFontFamily: kitRecord(opts["label-value-font"]) !== undefined
            ? pie3dValueFont.family : labelFont.family,
          pie3dLabelColor: kitColorCss(kitRecord(opts["label-value-font"])?.color, "#a9b1c9"),
          pie3dLabelNameFontSize: labelFont.size,
          pie3dLabelNameFontFamily: labelFont.family,
          pie3dLabelNameColor: kitColorCss(kitRecord(opts["label-font"])?.color, "transparent"),
          pie3dLabelNameOutside: kitBoolean(
            opts["label-name-visible_outside"] ?? opts["label-name-visible"],
            true,
          ),
          pie3dLabelValueOutside: kitBoolean(
            opts["label-value-visible_outside"] ?? opts["label-value-visible"],
            true,
          ),
          pie3dLabelNameInside: kitBoolean(opts["label-name-visible-inside"], false),
          pie3dLabelValueInside: kitBoolean(opts["label-value-visible-inside"], false),
          pie3dLabelFormat:
            kitString(opts["label-text-type"]) === "percent" ? "percent" : "normal",
          pie3dLabelDecimals: decimals,
          pie3dLabelPadZeros: labelPadZeros,
          pie3dLabelOffsetY: kitNumber(opts["label-offset-y"], 10),
          pie3dLabelUnit: kitString(opts["label-unit-value"]),
          pie3dLabelNewline:
            opts["label-newline"] !== undefined ? kitBoolean(opts["label-newline"], true) : true,
          pie3dLabelAutoAlign: kitBoolean(
            opts["label-algin-auto"] ?? opts["label-auto-align"] ?? opts.pie3dLabelAutoAlign,
            false,
          ),
          pie3dLabelAutoLine: kitBoolean(
            opts["label-algin-auto-apply-line"] ?? opts["label-auto-line"] ?? opts.pie3dLabelAutoLine,
            false,
          ),
          pie3dLabelAutoVerticalDistance: kitNumber(
            opts["label-algin-auto-vertical-distance"] ?? opts["label-auto-vertical-distance"] ?? opts.pie3dLabelAutoVerticalDistance,
            0,
          ),
          pie3dLabelAutoHorizontalDistance: kitNumber(
            opts["label-algin-auto-horizontal-distance"] ?? opts["label-auto-horizontal-distance"] ?? opts.pie3dLabelAutoHorizontalDistance,
            0,
          ),
          pie3dLabelCenterDistance: kitNumber(opts["label-center-distance"], spec.kind === "pie3d" ? 73 : 50),
          pie3dLabelLineWidth: kitNumber(opts["label-line-width"], 2),
          pie3dLabelLineFirstLength: kitNumber(opts["label-line-first-length"], spec.kind === "roseRing3d" ? 45 : 10),
          pie3dLabelLineSecondLength: kitNumber(opts["label-line-second-length"], spec.kind === "roseRing3d" ? 90 : 50),
        }
      : {}),
    ...(is3dBar
      ? {
          labelFontFamily: labelFont.family,
          labelColorMode:
            opts["label-color-mode"] === "follow" ||
            kitBoolean(opts["label-color-mode"], false) ||
            opts["label-color-select"] === "follow",
          hideZeroLabels: kitBoolean(opts["hide-zero-labels"] ?? opts["zero-removal"], false),
          labelFormat:
            kitString(opts["label-text-type"] ?? opts["label-format"]) === "percent"
              ? "percent"
              : "normal",
          labelOffsetX: kitNumber(opts["label-offset-x"], 0),
          labelVerticalOffset: kitNumber(
            opts["label-vertical-offset"] ?? opts["label-offset-y"],
            0,
          ),
          bar3dShape:
            kitString(opts["series-shape-type-column-3d"], "cuboid") === "cylinder"
              ? "cylinder"
              : "cuboid",
          ...(kitColorCss(opts["column-faces-front-color-bg"])
            ? { bar3dBackgroundFront: kitColorCss(opts["column-faces-front-color-bg"]) }
            : {}),
          ...(kitColorCss(opts["column-faces-side-color-bg"])
            ? { bar3dBackgroundSide: kitColorCss(opts["column-faces-side-color-bg"]) }
            : {}),
          ...(kitColorCss(opts["column-faces-top-color-bg"])
            ? { bar3dBackgroundTop: kitColorCss(opts["column-faces-top-color-bg"]) }
            : {}),
        }
      : {}),
    decimals,
    labelPadZeros,
    ...(widgetType === "widget.echarts.liquid"
      ? {
          waterLabelFormat: kitString(opts["label-data-type"], "percent"),
          waterLabelDecimals: kitNumber(opts["label-decimal-places"], 2),
          waterLabelPadZeros: kitBoolean(opts["label-complete-zero"], false),
          ...(opts.category_spotlight !== undefined
            ? { waterCategorySpotlight: kitString(opts.category_spotlight, "default") }
            : {}),
          ...(opts["liquid-value"] !== undefined
            ? { waterValue: kitNumber(opts["liquid-value"], 50) }
            : {}),
          ...(opts["data-type"] !== undefined
            ? { waterDataType: kitString(opts["data-type"]) === "number" ? "number" : "percent" }
            : {}),
          ...(opts["liquid-shape"] !== undefined
            ? { waterShape: kitString(opts["liquid-shape"], "circle") }
            : {}),
          ...(opts["liquid-shape-custom"] !== undefined
            ? { waterShapeCustom: kitString(opts["liquid-shape-custom"]) }
            : {}),
          ...(opts["liquid-background-color"] !== undefined
            ? { waterBackgroundColor: kitColorCss(opts["liquid-background-color"], "transparent") }
            : {}),
          ...(opts["liquid-border-color"] !== undefined
            ? { waterBorderColor: kitColorCss(opts["liquid-border-color"], "transparent") }
            : {}),
          ...(opts["liquid-border-width"] !== undefined
            ? { waterBorderWidth: kitNumber(opts["liquid-border-width"], 2) }
            : {}),
        }
      : {}),
    ...(widgetType === "widget.echarts.bar-percent"
      ? {
          ...(opts["percent-denominator"] !== undefined
            ? {
                percentDenominatorMode:
                  kitString(opts["percent-denominator"]) === "customize"
                    ? "custom"
                    : kitString(opts["percent-denominator"]) === "max"
                      ? "max"
                      : "sum",
              }
            : {}),
          ...(opts["denominator-customize"] !== undefined
            ? { percentDenominatorCustom: kitNumber(opts["denominator-customize"], 100) }
            : {}),
        }
      : {}),
    ...(widgetType === "widget.echarts.histogram" && opts["class-interval"] !== undefined
      ? {
          histogramBinMethod:
            kitString(opts["class-interval"]) === "freedmanDiaconis"
              ? "fd"
              : kitString(opts["class-interval"], "squareRoot"),
        }
      : {}),
    ...(widgetType === "widget.echarts.waterfall"
      ? {
          ...(opts["waterfall-select-width"] !== undefined
            ? { waterfallCustomWidth: kitString(opts["waterfall-select-width"]) === "1" }
            : {}),
          ...(opts["waterfall-width"] !== undefined
            ? { waterfallWidth: kitNumber(opts["waterfall-width"], 100) }
            : {}),
          ...(kitColorCss(opts["total-color"]) ? { waterfallTotalColor: kitColorCss(opts["total-color"]) } : {}),
        }
      : {}),
    ...(widgetType === "widget.echarts.punch"
      ? {
          ...(opts.year !== undefined ? { timeBubbleYear: kitNumber(opts.year, 2019) } : {}),
          ...(opts["bubble-size-min"] !== undefined
            ? { bubbleMinDiameter: kitNumber(opts["bubble-size-min"], 5) }
            : {}),
          ...(opts["bubble-size-max"] !== undefined
            ? { bubbleMaxDiameter: kitNumber(opts["bubble-size-max"], 30) }
            : {}),
          ...(opts["bubble-outline-width"] !== undefined
            ? { bubbleStrokeWidth: kitNumber(opts["bubble-outline-width"], 0) }
            : {}),
          ...(kitColorCss(opts["bubble-outline-color"])
            ? { bubbleStrokeColor: kitColorCss(opts["bubble-outline-color"]) }
            : {}),
          ...(kitColorCss(opts["point-shadow-color"])
            ? { pointShadowColor: kitColorCss(opts["point-shadow-color"]) }
            : {}),
          ...(opts["point-shadow-blur"] !== undefined
            ? { pointShadowBlur: kitNumber(opts["point-shadow-blur"], 0) }
            : {}),
        }
      : {}),
    showBorder: kitBoolean(opts.border, false),
    showBackground: kitBoolean(opts.background, false),
    ...mapped.extra,
  }

  const rawPadding = extractChartPadding(opts)
  if (spec.kind === "barHorizontal" || spec.kind === "barHorizontalStacked") {
    if (
      chartOptions.showLabels === true &&
      chartOptions.labelPosition === "right" &&
      Number.isFinite(rawPadding[1])
    ) {
      rawPadding[1] = Math.max(34, rawPadding[1])
    }
    if (chartOptions.showYAxis === true && Number.isFinite(rawPadding[3])) {
      rawPadding[3] = Math.max(44, rawPadding[3])
    }
  } else if (
    spec.variant !== "sankey" &&
    (spec.kind === "bar" ||
      spec.kind === "barGrouped" ||
      spec.kind === "barStacked" ||
      spec.kind === "barPercent" ||
      spec.kind === "barGradient" ||
      spec.kind === "bar3dGrouped" ||
      spec.kind === "bar3dStacked" ||
      spec.kind === "line" ||
      spec.kind === "area" ||
      spec.kind === "areaStacked" ||
      spec.kind === "dualAxis" ||
      spec.kind === "scatter" ||
      spec.kind === "bubble")
  ) {
    if (chartOptions.showYAxis === true && Number.isFinite(rawPadding[3])) {
      rawPadding[3] = Math.max(40, rawPadding[3])
    }
    if (chartOptions.showXAxis === true && Number.isFinite(rawPadding[2])) {
      rawPadding[2] = Math.max(24, rawPadding[2])
    }
    if (yUnitText) {
      rawPadding[0] = Number.isFinite(rawPadding[0]) ? Math.max(26, rawPadding[0]) : 26
    }
  }
  const [topIdx, rightIdx, bottomIdx, leftIdx] = chartPaddingOrder(spec.kind, chartOptions)
  const orderedPadding: [number, number, number, number] = [NaN, NaN, NaN, NaN]
  orderedPadding[topIdx] = rawPadding[0]
  orderedPadding[rightIdx] = rawPadding[1]
  orderedPadding[bottomIdx] = rawPadding[2]
  orderedPadding[leftIdx] = rawPadding[3]
  const orderedModes: [string, string, string, string] = ["auto", "auto", "auto", "auto"]
  orderedModes[topIdx] = Number.isFinite(rawPadding[0]) ? "custom" : "auto"
  orderedModes[rightIdx] = Number.isFinite(rawPadding[1]) ? "custom" : "auto"
  orderedModes[bottomIdx] = Number.isFinite(rawPadding[2]) ? "custom" : "auto"
  orderedModes[leftIdx] = Number.isFinite(rawPadding[3]) ? "custom" : "auto"
  chartOptions.kitPadding = orderedPadding
  chartOptions.tBarPaddingModes = orderedModes

  const barBgImage = kitFileUrl(opts["bar-texture-image"] ?? opts["column-bg-image"])
  if (barBgImage) {
    chartOptions.barTextureImageUrl = barBgImage
    Object.assign(
      chartOptions,
      resolveBarTexture(barBgImage, chartOptions as Parameters<typeof resolveBarTexture>[1]),
    )
  }

  if (spec.variant === "progress") {
    const progressOpts = buildProgressChartOptions(opts, colors, gradients)
    Object.assign(chartOptions, progressOpts)
    if (progressOpts.progressShape !== "ring" && orderedModes.every((m) => m === "auto")) {
      chartOptions.kitPadding = [0, 0, 0, 0]
      chartOptions.tBarPaddingModes = ["custom", "custom", "custom", "custom"]
    }
  }

  const normalizeFieldType = (rawType: string | undefined): "string" | "number" | "date" | "array" | "boolean" => {
    const t = (rawType ?? "").toLowerCase()
    if (t === "number" || t === "int" || t === "float") return "number"
    if (t === "date" || t === "time" || t === "datetime") return "date"
    if (t === "array") return "array"
    if (t === "boolean" || t === "bool") return "boolean"
    return "string"
  }

  const columnAliases: Record<string, string> = {}
  const columnTypes: Record<string, "string" | "number" | "date" | "array" | "boolean"> = {}
  const catMeta = categoryKeys.length > 0 ? fieldMeta.find((f) => f.uid === categoryKeys[0]) : undefined
  if (catMeta) {
    if (catMeta.alias) columnAliases.name = catMeta.alias
    columnTypes.name = normalizeFieldType(catMeta.type)
  } else if (mapped.rows.length > 0 && "name" in mapped.rows[0]!) {
    columnTypes.name = "string"
  }
  const valueSlotCols = ["value", "value2", "value3"] as const
  valueKeys.slice(0, valueSlotCols.length).forEach((uid, idx) => {
    const colKey = valueSlotCols[idx]!
    const meta = fieldMeta.find((f) => f.uid === uid)
    if (meta?.alias) {
      columnAliases[colKey] = meta.alias
    } else if (seriesLabels[idx]) {
      columnAliases[colKey] = seriesLabels[idx]
    }
    columnTypes[colKey] = normalizeFieldType(meta?.type || "number")
  })
  if (widgetType === "widget.echarts.area-interval") {
    const intervalMeta = fieldMeta.find((f) => f.uid === "f_interval")
    columnAliases.interval = intervalMeta?.alias || "区间值"
    columnTypes.interval = "string"
  }
  if (widgetType === "widget.echarts.sankey-v2") {
    const srcMeta = fieldMeta.find((f) => f.uid === "f_sample_source")
    const dstMeta = fieldMeta.find((f) => f.uid === "f_sample_target")
    const valMeta = fieldMeta.find((f) => f.uid === "f_sample_value")
    if (srcMeta?.alias) columnAliases.source = srcMeta.alias
    if (dstMeta?.alias) columnAliases.target = dstMeta.alias
    if (valMeta?.alias) columnAliases.value = valMeta.alias
    columnTypes.source = "string"
    columnTypes.target = "string"
    columnTypes.value = "number"
  }
  const axisValueField =
    (widgetType === "widget.echarts.gauge" || widgetType === "widget.echarts.progress-v2") &&
    opts["axis-value-field"] !== undefined
      ? kitString(opts["axis-value-field"])
      : undefined

  return {
    kind: spec.kind,
    data: {
      __kit: true,
      kitType: widgetType,
      theme,
      variant: spec.variant,
      colors,
      seriesLabels,
      ...(axisValueField !== undefined ? { axisValueField } : {}),
      ...(Object.keys(columnAliases).length > 0 ? { columnAliases } : {}),
      ...(Object.keys(columnTypes).length > 0 ? { columnTypes } : {}),
      rows: mapped.rows,
      chart: chartOptions,
    },
  }
}
