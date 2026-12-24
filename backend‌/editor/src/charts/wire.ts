import { Builder } from "flatbuffers"
import { bubbleCaseSize, starBlueBubbleOptions, starBlueBubblePreset } from "@/vendor/data-wind/data/bubbleBars"
import { chartHasLegend, chartPaddingOrder } from "@/vendor/data-wind/data/chartLayoutMeta"
import { bindChartInput } from "@/vendor/data-wind/data/chartInput"
import { chartDate } from "@/vendor/data-wind/data/chartDataTransforms"
import { bindColumnChart, columnChartType } from "@/vendor/data-wind/data/columnChart"
import { widgetNode, type WidgetKind } from "@/vendor/data-wind/data/editor"
import { bindTGroupedBar, isTGroupedBar } from "@/vendor/data-wind/data/tGroupedBar"
import { DEFAULT_WATER_SHAPE_PATH } from "@/vendor/data-wind/data/waterballShape"
import {
  isEvaluatedColorConditionMode,
  matchColorConditionRuleRows,
  type KitConditionContext,
} from "@/vendor/data-wind/data/dataConditions"
import type { SceneNode } from "@/vendor/data-wind/types"
import { isTrailingSlashDirectoryUrl } from "@/lib/canvasImages"
import { parseCssPaint, rgbaToBytes } from "@/lib/cssPaint"
import { bubbleTextureKey } from "./bubbleAssets"
import {
  AxisLabelPos, AxisValueFormat, Bar3dHighlightT, Bar3dOptionsT, Bar3dShape, BarShape, CalendarPeriod, CategoryOptionsT, CategoryPlaybackMode, ChartLayout as L,
  ChartExtendedStyleT, ChartFont, ChartRowT, ChartSeriesT, ChartSnapshot, ChartSnapshotT, ChartStyleT, ChartTheme, ChartTickT,
  ColorConditionOp, ColorConditionRuleT, GaugeAxisShape, GaugePointerType, GaugeScaleSectionT,
  LabelPosition, LegendMarker, LegendPosition, LineStyle, PercentDenominatorMode, PieDecorationType, PointShape, RotationDirection, SymbolShape, TopShapeType, WaterShape, XAxisPosition,
} from "./protocol/chart"

export type ChartState = { kind: WidgetKind; data: Record<string, unknown> }
export type ChartInput = {
  id: string; name: string; color: string; chart: ChartState
  designSize?: readonly [number, number]; animationEnabled?: boolean
  theme?: "dark" | "light"
  backdropIsLight?: boolean
  conditionContext?: KitConditionContext
  linked?: unknown
}

type RecordValue = Record<string, unknown>
const record = (input: unknown): RecordValue => input !== null && typeof input === "object" && !Array.isArray(input)
  ? input as RecordValue : {}
const array = (input: unknown): unknown[] => Array.isArray(input) ? input : []
const label = (input: unknown) => (typeof input === "string" || typeof input === "number" ? String(input) : "").slice(0, 192)
function numeric(input: unknown, fallback = NaN) {
  if (typeof input !== "number" && (typeof input !== "string" || !input.trim())) return fallback
  const value = Number(input)
  return Number.isFinite(value) ? value : fallback
}

function shadowOffset(
  options: RecordValue,
  tupleKey: string,
  xKey: string,
  yKey: string,
): [number, number] {
  const raw = options[tupleKey]
  if (Array.isArray(raw)) {
    return [numeric(raw[0], 0), numeric(raw[1], 0)]
  }
  if (raw !== null && typeof raw === "object") {
    const obj = raw as RecordValue
    return [numeric(obj["0"], 0), numeric(obj["1"], 0)]
  }
  if (options[`${tupleKey}.0`] !== undefined || options[`${tupleKey}.1`] !== undefined) {
    return [numeric(options[`${tupleKey}.0`], 0), numeric(options[`${tupleKey}.1`], 0)]
  }
  return [numeric(options[xKey], 0), numeric(options[yKey], 0)]
}

function chartFont(input: unknown) {
  const font = label(input).toLowerCase()
  return /思源黑体|source han sans|noto sans (?:cjk )?sc|board-cjk/.test(font) ? ChartFont.Cjk
    : /monospace|courier/.test(font) ? ChartFont.Monospace : ChartFont.Proportional
}

function cssColor(input: unknown, fallback = 0) {
  const transparent = 0xffffff00
  if (typeof input !== "string") return fallback
  const text = input.trim()
  if (text.toLowerCase() === "transparent") return transparent
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(text)?.[1]
  if (hex) {
    const expanded = hex.length <= 4 ? [...hex].map((part) => part.repeat(2)).join("") : hex
    return Number.parseInt(expanded.length === 6 ? expanded + "ff" : expanded, 16) || transparent
  }
  const rgba = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(text)
  if (rgba) {
    const [r, g, b] = rgba.slice(1, 4).map((part) => Math.round(Math.min(255, Number(part))))
    const a = Math.round(Math.min(1, numeric(rgba[4], 1)) * 255)
    return (((r! << 24) | (g! << 16) | (b! << 8) | a) >>> 0) || transparent
  }
  const paint = parseCssPaint(text)
  if (paint && paint.kind !== "solid" && paint.stops.length > 0) {
    const [r, g, b, a] = rgbaToBytes(paint.stops[0]!.rgba)
    return (((r << 24) | (g << 16) | (b << 8) | a) >>> 0) || transparent
  }
  return fallback
}

const variants = new Map<string, L>([
  ["rangeBar", L.RangeColumns], ["waterfall", L.Waterfall], ["histogram", L.Histogram],
  ["polarBar", L.RadialBars], ["bubbleBars", L.BarBubbles], ["horizontalGrouped", L.Bars],
  ["horizontalRange", L.RangeBars], ["horizontalPercent", L.PercentBars], ["dynamicBar", L.RacingBars],
  ["horizontalBubble", L.HorizontalBubbles], ["rangeArea", L.RangeArea], ["dualStacked", L.DualStacked],
  ["dualGrouped", L.DualColumns], ["dualReverse", L.DualColumns], ["progress", L.Progress],
  ["roseRing", L.RoseDonut], ["timeBubble", L.Bubbles], ["lineBubble", L.ConnectedBubbles],
  ["compareFunnel", L.CompareFunnel], ["symmetricFunnel", L.SymmetricFunnel], ["heatmap", L.Heat],
  ["calendarHeatmap", L.Calendar], ["waffle", L.Waffle], ["treemap", L.Treemap],
  ["colorRing", L.RadialHeat], ["polarHeatmap", L.RadialHeat], ["colorBlocks", L.ColorBlocks],
  ["stream", L.Stream], ["sankey", L.Sankey], ["jade", L.Jade], ["gantt", L.Gantt], ["path", L.Path],
  ["pizza", L.Pizza], ["boxplot", L.BoxPlot], ["bullet", L.Bullet], ["pathAnimation", L.PathAnimation],
  ["rainRelation", L.Rain], ["rainBars", L.Rain], ["pictorial", L.Pictorial], ["sunburst", L.Sunburst],
])

const layouts: Partial<Record<WidgetKind, L>> = {
  bar: L.Columns, barGradient: L.Columns, barGrouped: L.Columns, barStacked: L.StackedColumns,
  barPercent: L.PercentColumns, barHorizontal: L.Bars, barHorizontalStacked: L.StackedBars,
  line: L.Line, lineSmooth: L.Line, lineMulti: L.Line,
  area: L.Area, areaGradient: L.Area, areaStacked: L.StackedArea,
  dualAxis: L.DualColumns, scatter: L.Scatter, bubble: L.Bubbles,
  pie: L.Donut, pieBasic: L.Pie, pieRose: L.Rose,
  radar: L.Radar, radarFilled: L.Radar, gauge: L.Gauge, waterball: L.Waterball,
  funnel: L.Funnel, heatmap: L.Heat, bar3dGrouped: L.Columns3d, bar3dStacked: L.StackedColumns3d,
  pie3d: L.Pie3d, donut3d: L.Donut3d, rose3d: L.Rose3d, roseRing3d: L.RoseDonut3d,
}

function chartLayout(kind: WidgetKind, options: RecordValue) {
  if (options.variant === "stream" && options.streamMode === "stacked") return L.StackedArea
  return variants.get(label(options.variant)) ?? layouts[kind] ?? L.Columns
}

function colorPalette(options: RecordValue, layerColor: string, layout: L) {
  const heat = [L.Heat, L.Calendar, L.RadialHeat, L.ColorBlocks].includes(layout)
  const heatColors = layout === L.Heat || layout === L.Calendar
    ? options.heatmapColors ?? options.polarHeatmapPalette
    : options.polarHeatmapPalette ?? options.heatmapColors
  const echartsColor = Array.isArray(options.color)
    ? options.color
    : typeof options.color === "string" && options.color.trim()
      ? [options.color]
      : []
  const baseColors = array(options.colors).length ? options.colors : echartsColor
  const source = heat && array(heatColors).length ? heatColors : baseColors
  const first = cssColor(layerColor, 0x38a2f4ff)
  const defaultPalette = layout === L.BoxPlot
    ? [first, 0x3ddbb5ff, 0xe8b04bff, 0xa78bfaff, 0xf472b6ff, 0x67e0ffff, 0xfb923cff]
    : [first, 0x42d3c1ff, 0xffb653ff, 0x9b79f2ff, 0xf180a7ff, 0x71b65cff, 0x417bddff, 0xe4815cff]
  const rawSource = array(source).slice(0, 64)
  if (rawSource.length) {
    let hasValidColor = false
    const resolved = rawSource.map((value, index) => {
      const color = cssColor(typeof value === "string" ? value : record(value).color, -1)
      if (color >= 0) {
        hasValidColor = true
        return color
      }
      const fallbackEcharts = index < echartsColor.length
        ? cssColor(typeof echartsColor[index] === "string" ? echartsColor[index] : record(echartsColor[index]).color, -1)
        : -1
      if (fallbackEcharts >= 0) {
        hasValidColor = true
        return fallbackEcharts
      }
      return defaultPalette[index % defaultPalette.length]!
    })
    if (hasValidColor) return resolved
  }
  return defaultPalette
}

function rowValue(row: RecordValue, index: number) {
  return numeric(row[index === 0 ? "value" : `value${index + 1}`])
}

function wireRows(
  source: RecordValue[], layout: L, count: number, options: RecordValue, palette: number[], images?: Map<string, string>,
) {
  let remaining = 9810
  const sunburstTotals = new WeakMap<ChartRowT, number>()
  const racingPerItem = layout === L.RacingBars
    && (options.dynamicBarColorMode === "category"
      || options.dynamicBarColorMode === "individual"
      || options.dynamicBarColorMode === "gradient")
  const racingColors = new Map((racingPerItem
    ? array(options.dynamicBarColors) : []).map(value => {
    const entry = record(value)
    return [label(entry.category), cssColor(entry.color)]
  }))
  const racingCategoryOrder = new Map<string, number>()
  const convert = (row: RecordValue, index: number, depth: number): ChartRowT => {
    remaining--
    const entry = new ChartRowT()
    entry.label = label(row.name ?? row.label ?? (layout === L.Histogram ? String(index + 1) : ""))
    entry.column = label(row.xLabel ?? row.x ?? (layout === L.Heat ? Math.floor(index / 7) + 1 : ""))
    const rawTimeName = typeof row.name === "string" ? row.name.trim() : ""
    const customYear = numeric(options.timeBubbleYear, NaN)
    const timeNameForParse =
      options.variant === "timeBubble" && Number.isFinite(customYear) && rawTimeName
        ? /^\d{4}-\d{1,2}-\d{1,2}/.test(rawTimeName)
          ? `${Math.trunc(customYear)}${rawTimeName.slice(4)}`
          : /^\d{1,2}-\d{1,2}/.test(rawTimeName)
            ? `${Math.trunc(customYear)}-${rawTimeName}`
            : rawTimeName
        : row.name
    entry.x = numeric(row.x, options.variant === "timeBubble" ? chartDate(timeNameForParse) : NaN)
    if (layout === L.Rain && options.xAxisType === "time") {
      const time = chartDate(row.name)
      if (time !== undefined) {
        entry.x = time
        const iso = new Date(time).toISOString()
        const format = options.xAxisDateFormat
        entry.column = iso.slice(0, format === "year" ? 4 : format === "month" ? 7 : format === "day" ? 10 : 16).replace("T", " ")
      }
    }
    entry.start = chartDate(row.start) ?? numeric(row.start)
    entry.end = chartDate(row.end) ?? numeric(row.end)
    if (layout === L.Histogram) {
      entry.start = numeric(row.min, entry.start)
      entry.end = numeric(row.max, entry.end)
    }
    entry.from = label(row.source)
    entry.to = label(row.target)
    entry.period = label(row.period)
    entry.sourceIndices = array(row.__chartSourceIndices).slice(0, 32).map(index =>
      typeof index === "number" && Number.isSafeInteger(index) && index >= 0 && index <= 0x7fffffff ? index : -1)
    const paletteIndex = layout === L.Sunburst && depth === 0 ? index + 1 : index
    entry.color = cssColor(row.color ?? row.fill, options.paletteCycle === true ? palette[paletteIndex % palette.length] : 0)
    if (layout === L.RacingBars && !entry.color) {
      const cat = entry.label ?? ""
      const explicit = racingColors.get(cat)
      if (explicit) {
        entry.color = explicit
      } else if (racingPerItem && palette.length > 0) {
        let catIndex = racingCategoryOrder.get(cat)
        if (catIndex === undefined) {
          catIndex = racingCategoryOrder.size
          racingCategoryOrder.set(cat, catIndex)
        }
        entry.color = palette[catIndex % palette.length]
      }
    }
    entry.isTotal = row.isTotal === true
    entry.waterfallStart = numeric(row.waterfallStart)
    entry.waterfallEnd = numeric(row.waterfallEnd)
    entry.planColor = cssColor(row.planColor)
    entry.gradientEnd = cssColor(row.gradientEnd ?? row.colorEnd)
    entry.borderColor = cssColor(row.borderColor)
    entry.imageKey = chartImageKey(row.imgUrl ?? row.imageUrl ?? row.image, images)
    if (layout === L.Gantt) {
      const gantt = record(array(options.ganttStyles)[index])
      const stops = gradientStops(gantt.finishGradient).stops
      entry.color = cssColor(row.color ?? row.fill, stops.at(0)?.color ?? cssColor(gantt.finishColor, entry.color))
      entry.planColor = cssColor(row.planColor ?? gantt.planColor, entry.planColor)
      entry.gradientEnd = stops.at(-1)?.color ?? entry.gradientEnd
    }
    switch (layout) {
      case L.BoxPlot:
        entry.values = ["min", "q1", "median", "q3", "max"].map((key) => numeric(row[key]))
        entry.planColor = cssColor(array(options.boxFills)[index % Math.max(1, array(options.boxFills).length)], entry.planColor)
        break
      case L.Bullet:
        entry.values = [rowValue(row, 0), rowValue(row, 1), ...(typeof row.ranges === "string"
          ? row.ranges.trim().replace(/^\[|\]$/g, "").split(/[\s,;，]+/) : array(row.ranges)).slice(0, 12).map((v) => numeric(v))]
        break
      case L.RangeArea: {
        if (row.interval !== undefined && row.value3 === undefined) {
          const parts = Array.isArray(row.interval)
            ? row.interval
            : String(row.interval ?? "").trim().replace(/^\[|\]$/g, "").split(/[\s,;，]+/)
          const lo = numeric(parts[0])
          const hi = numeric(parts[1])
          entry.values = [lo, hi, rowValue(row, 0)]
        } else {
          entry.values = [rowValue(row, 0), rowValue(row, 1), rowValue(row, 2)]
        }
        break
      }
      case L.RangeBars: case L.RangeColumns: case L.Bubbles: case L.ConnectedBubbles:
      case L.CompareFunnel: case L.SymmetricFunnel:
        entry.values = [rowValue(row, 0), rowValue(row, 1)]
        break
      case L.PathAnimation:
        entry.values = [numeric(row.y, rowValue(row, 0))]
        break
      default:
        entry.values = Array.isArray(row.streamValues)
          ? row.streamValues.slice(0, count).map((v) => numeric(v))
          : Array.from({ length: count }, (_, i) => rowValue(row, i))
    }
    if (layout === L.Sunburst && depth < 8) {
      for (const child of array(row.children)) {
        if (remaining <= 0) break
        if (child && typeof child === "object" && !Array.isArray(child)) {
          entry.children.push(convert(record(child), entry.children.length, depth + 1))
        }
      }
    }
    if (layout === L.Sunburst) {
      const first = entry.values[0]
      const total = typeof first === "number" && Number.isFinite(first) && Math.abs(first) < 1e100
        ? Math.max(0, first)
        : Math.max(0, entry.children.reduce((sum, child) => sum + (sunburstTotals.get(child) ?? 0), 0))
      sunburstTotals.set(entry, total)
      if (typeof options.sunburstLabelTemplate === "string") {
        entry.renderLabel = label(options.sunburstLabelTemplate.replace(/\{:\s*([^{}]*?)\s*\}/g, (_, key: string) => {
          if (key === "name") return label(entry.label)
          if (key === "value") return String(total)
          return Object.hasOwn(row, key) ? label(row[key]) : ""
        }))
      }
      if (typeof options.sunburstTooltipTemplate === "string" && options.sunburstTooltipTemplate.trim()) {
        entry.period = label(options.sunburstTooltipTemplate.replace(/\{:\s*([^{}]*?)\s*\}/g, (_, key: string) => {
          if (key === "name") return label(entry.label)
          if (key === "value") return String(total)
          return Object.hasOwn(row, key) ? label(row[key]) : ""
        }))
      }
    }
    return entry
  }

  const rows: ChartRowT[] = []
  for (const row of source) {
    if (remaining <= 0) break
    rows.push(convert(row, rows.length, 0))
  }
  return rows
}

function lineStyle(value: unknown) {
  if (value === "dotted" || value === "dottedLine") return LineStyle.Dotted
  if (value === "dashed" || value === "dashedLine" || value === "dash") return LineStyle.Dashed
  return LineStyle.Solid
}

function pointShape(value: unknown, fallback = PointShape.Circle) {
  if (value === "circle") return PointShape.Circle
  if (value === "emptyCircle" || value === "circleEmpty") return PointShape.EmptyCircle
  if (value === "squareEmpty" || value === "rectEmpty") return PointShape.SquareEmpty
  if (value === "gradientCircle") return PointShape.GradientCircle
  if (value === "diamond") return PointShape.Diamond
  if (value === "rect" || value === "square") return PointShape.Rect
  if (value === "triangle") return PointShape.Triangle
  if (value === "pin") return PointShape.Pin
  if (value === "arrow") return PointShape.Arrow
  if (value === "none") return PointShape.None
  return fallback
}

function isDualAxis(layout: L) {
  return layout === L.DualColumns || layout === L.DualStacked
}

const lineLayouts = [L.Line, L.Area, L.StackedArea, L.RangeArea]
const barCategoryLayouts = [
  L.Columns, L.StackedColumns, L.PercentColumns, L.RangeColumns, L.Waterfall, L.BarBubbles, L.Pictorial,
  L.Bars, L.StackedBars, L.PercentBars, L.RangeBars, L.HorizontalBubbles, L.Columns3d, L.StackedColumns3d,
]
const pointCategoryLayouts = [L.Scatter, L.Bubbles, L.ConnectedBubbles, L.Rain]
const pieLayouts = [L.Pie, L.Donut, L.Rose, L.RoseDonut]
const pie3dLayouts = [L.Pie3d, L.Donut3d, L.Rose3d, L.RoseDonut3d]

function chartImageKey(source: unknown, images: Map<string, string> | undefined): string | null {
  if (typeof source !== "string") return null
  const trimmed = source.trim()
  if (!trimmed || isTrailingSlashDirectoryUrl(trimmed)) return null
  const mapped = bubbleTextureKey(trimmed, undefined, images)
  if (mapped && mapped !== "chart-texture:clear") return mapped
  images?.set(trimmed, trimmed)
  return trimmed.slice(0, 512)
}

function colorConditionOp(op: unknown): ColorConditionOp {
  switch (op) {
    case "!=": case "ne": case "neq": return ColorConditionOp.Ne
    case ">": case "gt": return ColorConditionOp.Gt
    case ">=": case "gte": return ColorConditionOp.Gte
    case "<": case "lt": return ColorConditionOp.Lt
    case "<=": case "lte": return ColorConditionOp.Lte
    case "between": case "range": return ColorConditionOp.Between
    default: return ColorConditionOp.Eq
  }
}

function wireColorConditions(
  options: RecordValue,
  rows?: readonly RecordValue[],
  conditionContext?: KitConditionContext,
): ColorConditionRuleT[] {
  if (options.colorConditionsEnabled === false) return []
  const rawRules = array(options.colorConditions).slice(0, 64).map(record)
  const out: ColorConditionRuleT[] = []
  for (const rule of rawRules) {
    const fill = cssColor(rule.color ?? rule.fillColor ?? rule.seriesColor)
    const border = cssColor(rule.borderColor)
    if (!fill && !border) continue
    const selectedSeries = Number.isFinite(numeric(rule.series ?? rule.seriesIndex))
      ? Math.trunc(numeric(rule.series ?? rule.seriesIndex))
      : -1
    if (Array.isArray(rule.matchedRowsBySeries)) {
      rule.matchedRowsBySeries.forEach((rowsForSeries, seriesIdx) => {
        if (seriesIdx !== selectedSeries && selectedSeries >= 0) return
        const matched = array(rowsForSeries).map((v) => Math.trunc(numeric(v, -1))).filter((v) => v >= 0)
        if (matched.length) {
          out.push(new ColorConditionRuleT(seriesIdx, ColorConditionOp.Eq, 0, 0, fill, border, matched))
        }
      })
      continue
    }
    const matchedRows = Array.isArray(rule.matchedRows)
      ? rule.matchedRows.map((v) => Math.trunc(numeric(v, -1))).filter((v) => v >= 0)
      : []
    // An explicit row list is already evaluated; an empty list means no match.
    if (Array.isArray(rule.matchedRows)) {
      if (matchedRows.length) {
        out.push(new ColorConditionRuleT(selectedSeries, ColorConditionOp.Eq, 0, 0, fill, border, matchedRows))
      }
      continue
    }
    // Evaluate inline "direct" / "project" / "condition" rules for charts that bypass bindColumnChart/bindChartInput.
    if (isEvaluatedColorConditionMode(rule.mode)) {
      const evaluated = rows?.length
        ? matchColorConditionRuleRows(rows as Record<string, unknown>[], rule, conditionContext)
        : []
      if (evaluated.length) {
        out.push(new ColorConditionRuleT(selectedSeries, ColorConditionOp.Eq, 0, 0, fill, border, evaluated))
      }
      continue
    }
    out.push(new ColorConditionRuleT(
      selectedSeries,
      colorConditionOp(rule.op ?? rule.operator),
      numeric(rule.value ?? rule.min, 0),
      numeric(rule.maxValue ?? rule.max, 0),
      fill,
      border,
      matchedRows,
    ))
  }
  return out
}

function categoryOptions(options: RecordValue, style: ChartStyleT, layout: L, images?: Map<string, string>): CategoryOptionsT {
  const category = new CategoryOptionsT()
  const isLight = style.theme === ChartTheme.Light
  if (!pieLayouts.includes(layout)) {
    if (options.animationType === "scroll") category.playback = CategoryPlaybackMode.Scroll
    else if (options.animationCarouselType === "all") category.playback = CategoryPlaybackMode.CarouselAll
  }
  category.delay = numeric(options.animationDelay, category.delay)
  category.rowHold = numeric(options.animationRowHold, category.rowHold)
  category.scrollDuration = numeric(options.animationScrollDuration, category.scrollDuration)
  category.scrollHold = numeric(options.animationScrollHold, category.scrollHold)
  category.loop = options.animationLoop === true
  category.loopInterval = numeric(options.animationInterval, category.loopInterval)
  category.axisTrigger = options.tooltipAxisTrigger !== false
  category.shadowColor = cssColor(
    options.tooltipShadowColor,
    lineLayouts.includes(layout) || layout === L.Stream ? 0 : isLight ? 0x0f172a1a : category.shadowColor,
  )
  category.verticalPointer = options.tooltipShowVerticalPointer === true
  category.horizontalPointer = options.tooltipShowHorizontalPointer === true
  category.pointerColor = cssColor(options.tooltipPointerColor, isLight ? 0x94a3b8ff : category.pointerColor)
  category.pointerStyle = lineStyle(options.tooltipPointerStyle ?? "dashed")
  category.pointerWidth = numeric(options.tooltipPointerWidth, category.pointerWidth)
  category.tooltipTitle = options.tooltipShowTitle === true
  category.tooltipTitleColor = cssColor(options.tooltipTitleColor, category.tooltipTitleColor)
  category.tooltipTitleSize = numeric(options.tooltipTitleSize, category.tooltipTitleSize)
  if (layout === L.Pizza) category.tooltipBackgroundImageKey = chartImageKey(options.tooltipBackgroundImage, images)
  category.tooltipIcon = options.tooltipShowIcon !== false
  category.tooltipNameColor = cssColor(options.tooltipNameColor, isLight ? 0 : category.tooltipNameColor)
  category.tooltipFontSize = numeric(options.tooltipFontSize, category.tooltipFontSize)
  category.tooltipPaddingX = numeric(options.tooltipPaddingX, category.tooltipPaddingX)
  category.tooltipPaddingY = numeric(options.tooltipPaddingY, category.tooltipPaddingY)
  category.tooltipRadius = numeric(options.tooltipRadius, category.tooltipRadius)
  const tooltipFormat = (value: unknown, fallback: AxisValueFormat) =>
    value === undefined ? fallback : value === "percent" ? AxisValueFormat.Percent : AxisValueFormat.Normal
  category.tooltipLeftFormat = tooltipFormat(options.tooltipFormat, style.formatY)
  category.tooltipRightFormat = tooltipFormat(options.tooltipRightFormat, style.formatRight)
  category.tooltipRightDecimals = integer(options.tooltipRightDecimals, style.precision, 6)
  category.tooltipDecimals = integer(options.tooltipDecimals, 255, 6)
  category.tooltipPadZeros = options.tooltipPadZeros === true
  category.tooltipComma = options.tooltipComma === true
  return category
}

function labelPosition(value: unknown) {
  if (value === "inside") return LabelPosition.Inside
  if (value === "top-align" || value === "topAlign") return LabelPosition.TopAlign
  if (value === "right") return LabelPosition.Right
  if (value === "center") return LabelPosition.Center
  return LabelPosition.Outside
}

const legendPositions: Record<string, LegendPosition> = {
  "left-top": LegendPosition.LeftTop,
  "left-center": LegendPosition.Left,
  "left-bottom": LegendPosition.LeftBottom,
  "right-top": LegendPosition.RightTop,
  "right-center": LegendPosition.Right,
  "right-bottom": LegendPosition.RightBottom,
  "top-left": LegendPosition.TopLeft,
  "top-center": LegendPosition.TopCenter,
  "top-right": LegendPosition.TopRight,
  "bottom-left": LegendPosition.BottomLeft,
  "bottom-center": LegendPosition.BottomCenter,
  "bottom-right": LegendPosition.BottomRight,
  top: LegendPosition.TopCenter,
  right: LegendPosition.Right,
  bottom: LegendPosition.BottomCenter,
  left: LegendPosition.Left,
}
const legendMarkers: Record<string, LegendMarker> = {
  default: LegendMarker.Circle,
  circle: LegendMarker.Circle,
  circleEmpty: LegendMarker.CircleEmpty,
  rect: LegendMarker.Rect,
  square: LegendMarker.Rect,
  roundSquare: LegendMarker.RoundSquare,
  triangle: LegendMarker.Triangle,
  diamond: LegendMarker.Diamond,
  lineCircle: LegendMarker.LineCircle,
  lineSquareEmpty: LegendMarker.LineSquareEmpty,
}

function styleOf(
  kind: WidgetKind,
  options: RecordValue,
  layout: L,
  size: readonly [number, number],
  theme: "dark" | "light",
  images?: Map<string, string>,
  rows?: readonly RecordValue[],
  conditionContext?: KitConditionContext,
  backdropIsLight?: boolean,
) {
  const variant = label(options.variant)
  const isLight = theme === "light"
  const style = new ChartStyleT()
  style.theme = isLight ? ChartTheme.Light : ChartTheme.Dark
  style.foreground = cssColor(
    options.axisColor ?? options.axisColorY ?? options.labelColor,
    isLight ? 0x374151ff : 0xabb9caff,
  )
  style.background = cssColor(options.backgroundColor ?? options.chartBackgroundColor)
  style.grid = cssColor(
    options.gridColorY ?? options.gridColorX ?? options.gridColor,
    isLight ? 0x0f172a22 : 0x9fb1c63b,
  )
  style.showX = options.showAxisX !== false && options.showXAxis !== false
  style.showY = options.showAxisY !== false && options.showYAxis !== false
  style.gridX = options.showGridX === true
  style.gridY = options.showGridY !== false && options.showGrid !== false
  style.legend = typeof options.showLegend === "boolean" ? options.showLegend : chartHasLegend(kind, variant)
  style.labels = options.showLabels === true || options.labelShow === true || (options.showLabels !== false && styleDefaultLabels(layout))
  // The reference gauge exposes click events without a hover tooltip.
  style.tooltip = layout !== L.Gauge && options.showTooltip !== false
  style.tooltipForeground = cssColor(options.tooltipTextColor)
  style.tooltipBackground = cssColor(options.tooltipBackground)
  style.tooltipFieldNameColor = cssColor(options.tooltipNameColor, style.tooltipFieldNameColor)
  style.tooltipFieldNameSize = numeric(options.tooltipNameSize, style.tooltipFieldNameSize)
  style.tooltipFieldValueSize = numeric(options.tooltipFontSize, style.tooltipFieldValueSize)
  style.tooltipBoxPaddingX = numeric(options.tooltipPaddingX, style.tooltipBoxPaddingX)
  style.tooltipBoxPaddingY = numeric(options.tooltipPaddingY, style.tooltipBoxPaddingY)
  style.tooltipBoxRadius = numeric(options.tooltipRadius, style.tooltipBoxRadius)
  style.smooth = options.smooth === true || kind === "lineSmooth"
  style.points = options.showPoints === true
    || options.showPoints !== false && (/^(line|area)/.test(kind) || isDualAxis(layout))
  style.gradient = options.gradient === true || kind === "barGradient" || kind === "areaGradient"
    || variant === "histogram" || options.horizontalPreset === "gradientGroupedBar" || options.streamMode === "stacked"
  style.inverted = kind.startsWith("barHorizontal") ? options.axisInverseX === true : options.axisInverseY === true
  style.rightAxis = options.showRightAxis === true || options.rightAxisEnabled === true
    || Number.isFinite(numeric(options.rightAxisStartSeries ?? options.rightAxisStart))
  style.reverseDual = options.dualBarsOnRight === true || variant === "dualReverse"
  style.animate = layout === L.Waterball ? options.waterDirection !== "none"
    : options.playAnimation === true || ([L.PathAnimation, L.Sankey].includes(layout) && options.playAnimation !== false)
  const defaultAxisSize = [L.Rain, L.Pictorial, L.BoxPlot, L.Bullet].includes(layout) || options.streamMode === "stacked" ? 10 : 12
  style.fontSize = numeric(options.axisFontSize ?? options.axisFontSizeX ?? options.xAxisFontSize ?? options.labelSize, defaultAxisSize)
  style.lineWidth = numeric(options.lineWidth, 2)
  style.pointRadius = numeric(options.pointRadius, 3)
  style.bubbleTimeCalendar = layout === L.Bubbles && options.variant === "timeBubble"
  if (layout === L.Scatter && typeof options.scatterPointDiameter === "number") {
    style.pointRadius = options.scatterPointDiameter / 2
  }
  if ((lineLayouts.includes(layout) || layout === L.Path) && typeof options.linePointDiameter === "number") {
    style.pointRadius = options.linePointDiameter / 2
  }
  const columns3d = layout === L.Columns3d || layout === L.StackedColumns3d
  const width = numeric(options.barWidth, columns3d ? 10 : 0.72)
  style.barWidth = width <= 1 ? width : 0.72
  style.barWidthPx = options.barWidthMode !== "auto" && width > (columns3d ? 0 : 1) ? width : 0
  if (layout === L.Waterfall && typeof options.waterfallCustomWidth === "boolean") {
    style.barWidthPx = options.waterfallCustomWidth ? numeric(options.waterfallWidth, 100) : 0
  }
  style.corner = numeric(options.barRadius, 0)
  const defaultFill = [L.Area, L.StackedArea].includes(layout) ? 0.8 : 0.32
  const fill = numeric(options.fillOpacity ?? options.radarFillOpacity, defaultFill)
  style.opacity = fill > 1 ? fill / 100 : fill
  const inner = numeric(options.pie3dInnerRatio ?? options.innerRadius, layout === L.Sunburst ? 0 : 0.52)
  style.innerRadius = inner > 1 ? inner / 100 : inner
  const horizontal = kind.startsWith("barHorizontal")
  const rangeMode = horizontal ? options.axisRangeModeX : options.axisRangeModeY
  if (rangeMode !== "adaptive") {
    style.minimum = numeric(horizontal ? options.axisMinX : options.axisMinY)
    style.maximum = numeric(horizontal ? options.axisMaxX : options.axisMaxY)
  }
  if (layout === L.Gauge || layout === L.Waterball || layout === L.Progress) {
    style.minimum = numeric(options.min ?? options.gaugeMin, style.minimum)
    style.maximum = numeric(options.max ?? options.gaugeMax, style.maximum)
  }
  if ([L.Heat, L.Calendar, L.RadialHeat, L.ColorBlocks].includes(layout)) {
    style.minimum = numeric(options.heatmapMin, style.minimum)
    style.maximum = numeric(options.heatmapMax, style.maximum)
  }
  if (options.rightAxisRangeMode !== "adaptive") {
    style.rightMinimum = numeric(options.rightAxisMin)
    style.rightMaximum = numeric(options.rightAxisMax)
  }
  style.duration = numeric(layout === L.PathAnimation || layout === L.RacingBars ? options.duration
    : options.animationInterval || options.animationRowHold || options.duration, 3)
  style.precision = Math.round(Math.max(0, Math.min(6, numeric(options.decimals ?? options.tooltipDecimals, 1))))
  style.unit = [L.PercentColumns, L.PercentBars].includes(layout) ? "%" : label(options.labelUnit ?? options.unit)

  style.refWidth = numeric(size[0], 420)
  style.refHeight = numeric(size[1], 260)
  const kitPadding = array(options.kitPadding)
  const padding = array(options.tBarPaddingValues)
  const modes = array(options.tBarPaddingModes)
  style.padding = chartPaddingOrder(kind, options).map(index =>
    modes[index] === "auto" ? NaN : numeric(modes[index] === "custom" ? padding[index] ?? kitPadding[index] : kitPadding[index] ?? padding[index]))
  style.visibleCategories = layout === L.RacingBars
    ? (options.categoryVisibilityMode === "all" ? 0 : integer(options.maxItems, 12, 9810))
    : options.categoryVisibilityMode === "custom" ? integer(options.visibleCategoryCount, 0, 9810) : 0
  style.paletteCycle = options.paletteCycle === true

  style.legendPosition = legendPositions[label(options.legendPosition)] ?? LegendPosition.TopRight
  const rainOrPictorial = layout === L.Rain || layout === L.Pictorial
  const other = rainOrPictorial || [L.Stream, L.Sankey, L.Jade, L.Gantt, L.Path, L.PathAnimation,
    L.Pizza, L.BoxPlot, L.Bullet, L.Sunburst].includes(layout) || options.streamMode === "stacked"
  style.legendMarker = legendMarkers[label(options.legendMarker)] ?? LegendMarker.Circle
  style.legendFontSize = numeric(options.legendFontSize, style.fontSize)
  style.legendColor = cssColor(options.legendColor)
  style.legendMarkerSize = numeric(options.legendMarkerSize, other ? 6 : 10)
  style.legendGap = numeric(options.legendGap, 10)
  style.legendPaginated = options.legendType === "page"
  style.legendPageIconSize = numeric(options.legendPageIconSize, 12)
  style.legendPageIconColor = cssColor(options.legendPageIconColor, 0x5b9fe9ff)
  style.legendPageInactiveColor = cssColor(options.legendPageInactiveColor, isLight ? 0x94a3b8ff : 0x444854ff)
  style.legendPageTextSize = numeric(options.legendPageTextSize, 12)
  style.legendPageTextColor = cssColor(options.legendPageTextColor, isLight ? 0x374151ff : 0xa9b1c9ff)
  style.legendPageItemGap = numeric(options.legendPageItemGap, 12)
  style.legendPageGap = numeric(options.legendPageGap, 12)
  const [legShX, legShY] = shadowOffset(options, "legendShadowOffset", "legendShadowOffsetX", "legendShadowOffsetY")
  style.legendShadowColor = cssColor(options.legendShadowColor)
  style.legendShadowBlur = numeric(options.legendShadowBlur, 0)
  style.legendShadowOffsetX = legShX
  style.legendShadowOffsetY = legShY
  style.legendPageLeftImageKey = chartImageKey(options.legendPageLeftImage, images)
  style.legendPageRightImageKey = chartImageKey(options.legendPageRightImage, images)
  style.legendMaxChars = integer(options.legendMaxChars, 0, 500)

  style.showXLine = options.showAxisLineX !== false
  style.xLineColor = cssColor(options.axisLineColorX)
  style.xLineWidth = numeric(options.axisLineWidthX, 1)
  style.xLineStyle = lineStyle(options.axisLineStyleX)
  style.showXTicks = options.showAxisTicksX === true
  style.xTickColor = cssColor(options.axisTickColorX)
  style.xTickWidth = numeric(options.axisTickWidthX, 1)
  style.xTickLength = numeric(options.axisTickLengthX, 5)
  style.showXLabel = options.showAxisLabelX !== false
  style.xLabelColor = cssColor(options.xAxisColor ?? options.axisColorX)
  style.xLabelSize = numeric(options.xAxisFontSize ?? options.axisFontSizeX, style.fontSize)
  style.xLabelOffset = numeric(options.xLabelOffset ?? options.axisLabelOffsetX, 6)
  style.xLabelRotate = numeric(options.axisLabelRotateX ?? options.xLabelRotate, 0)
  style.xPosition = options.xAxisPosition === "top" || options.axisPositionX === "top" ? XAxisPosition.Top : XAxisPosition.Bottom
  const [xLblShX, xLblShY] = shadowOffset(options, "axisLabelShadowOffset", "axisLabelShadowOffsetX", "axisLabelShadowOffsetY")
  style.xLabelShadowColor = cssColor(options.axisLabelShadowColorX)
  style.xLabelShadowBlur = numeric(options.axisLabelShadowBlurX, 0)
  style.xLabelShadowOffsetX = xLblShX
  style.xLabelShadowOffsetY = xLblShY

  style.showYLine = options.showAxisLineY === true
  style.yLineColor = cssColor(options.axisLineColorY)
  style.yLineWidth = numeric(options.axisLineWidthY, 1)
  style.yLineStyle = lineStyle(options.axisLineStyleY)
  style.showYTicks = options.showAxisTicksY === true
  style.yTickColor = cssColor(options.axisTickColorY)
  style.yTickWidth = numeric(options.axisTickWidthY, 1)
  style.yTickLength = numeric(options.axisTickLengthY, 5)
  style.showYLabel = options.showAxisLabelY !== false
  style.yLabelColor = cssColor(options.yAxisColor ?? options.axisColorY)
  style.yLabelSize = numeric(options.yAxisFontSize ?? options.axisFontSizeY, style.fontSize)
  style.yLabelOffset = numeric(options.yLabelOffset ?? options.axisLabelOffsetY, 6)
  style.yLabelPos = options.axisLabelPositionY === "above" ? AxisLabelPos.Above : AxisLabelPos.Axis
  style.yLabelShadowColor = cssColor(options.axisLabelShadowColorY)
  style.yLabelShadowBlur = numeric(options.axisLabelShadowBlurY, 0)
  style.yLabelShadowOffsetX = xLblShX
  style.yLabelShadowOffsetY = xLblShY
  const roundAxis = horizontal ? options.axisRoundX : options.axisRoundY
  style.axisRoundY = roundAxis !== false && (roundAxis === true
    || ![L.Scatter, L.Bubbles, L.ConnectedBubbles, L.Columns3d, L.StackedColumns3d].includes(layout))
  style.axisIntervalY = numeric(horizontal ? options.axisIntervalX : options.axisIntervalY)
  style.formatY = (horizontal ? options.axisValueFormatX : options.axisValueFormatY) === "percent"
    || [L.PercentColumns, L.PercentBars].includes(layout) ? AxisValueFormat.Percent : AxisValueFormat.Normal
  style.yDecimals = integer(horizontal ? options.axisDecimalsX : options.axisDecimalsY, 255, 6)

  style.showRightLine = options.showRightAxisLine === true
  style.rightLineColor = cssColor(options.rightAxisLineColor)
  style.rightLineWidth = numeric(options.rightAxisLineWidth, 1)
  style.showRightTicks = options.showRightAxisTicks === true
  style.rightTickColor = cssColor(options.rightAxisTickColor)
  style.rightTickWidth = numeric(options.rightAxisTickWidth, 1)
  style.rightTickLength = numeric(options.rightAxisTickLength, 5)
  style.showRightLabel = options.showRightAxisLabel !== false
  style.rightLabelColor = cssColor(options.rightAxisColor)
  style.rightLabelSize = numeric(options.rightAxisFontSize, style.fontSize)
  style.rightLabelOffset = numeric(options.rightAxisLabelOffset ?? options.rightLabelOffset, 6)
  style.rightInverse = options.rightAxisInverse === true
  style.formatRight = options.rightAxisValueFormat === "percent" ? AxisValueFormat.Percent : AxisValueFormat.Normal
  style.rightDecimals = integer(options.rightAxisDecimals, 255, 6)
  style.rightInterval = numeric(options.rightAxisInterval)
  style.rightAxisStart = integer(options.rightAxisStartSeries ?? options.rightAxisStart, 0, 32)
  style.rightLabelShadowColor = cssColor(options.axisLabelShadowColorRight)
  style.rightLabelShadowBlur = numeric(options.axisLabelShadowBlurRight, 0)
  style.rightLabelShadowOffsetX = xLblShX
  style.rightLabelShadowOffsetY = xLblShY
  if (isDualAxis(layout) || barCategoryLayouts.includes(layout) || pointCategoryLayouts.includes(layout)
    || [L.Histogram, L.RadialBars].includes(layout)
    || pieLayouts.includes(layout) || pie3dLayouts.includes(layout)
    || [L.Stream, L.Jade, L.Gantt, L.Path, L.Pizza, L.BoxPlot, L.Radar, L.Funnel, L.CompareFunnel, L.SymmetricFunnel, L.Waffle, L.Treemap, L.RadialHeat, L.ColorBlocks].includes(layout)
    || layout === L.Heat && options.heatmapSmooth === true
    || lineLayouts.includes(layout) && options.streamMode !== "stacked") {
    style.categoryOptions = categoryOptions(options, style, layout, images)
  }

  style.gridStyleX = lineStyle(options.gridStyleX)
  style.gridStyleY = lineStyle(options.gridStyleY)
  style.gridDashX = numeric(options.gridDashX, 4)
  style.gridDashY = numeric(options.gridDashY, 4)
  style.gridColorX = cssColor(options.gridColorX)
  style.gridColorY = cssColor(options.gridColorY)
  style.gridWidthX = numeric(options.gridWidthX, 1)
  style.gridWidthY = numeric(options.gridWidthY, 1)
  style.gridBoundaryX = horizontal ? options.gridCategoryBoundariesY === true
    : options.gridCategoryBoundariesX === true
      || (layout === L.StackedColumns3d && options.gridCategoryBoundariesX !== false)
  style.showRightGrid = options.showRightGrid === true
  style.rightGridStyle = lineStyle(options.rightGridStyle)
  style.rightGridColor = cssColor(options.rightGridColor)

  style.barGroupGap = numeric(options.barGroupGap ?? options.barGap, 10)
  style.barStackGap = numeric(options.barStackGap, 0)
  style.barBgColor = cssColor(options.barBackgroundColor)
  style.barBgFromZero = options.barBackgroundFromZero === true
  style.barBgBorderColor = cssColor(options.barBackgroundBorderColor)
  style.barBgBorderWidth = numeric(options.barBackgroundBorderWidth, 0)
  style.barBgRadius = numeric(options.barBackgroundRadius, 0)
  style.barBorderColor = cssColor(options.barBorderColor)
  style.barBorderWidth = numeric(options.barBorderWidth, 0)
  style.barTopShape = options.barTopShape === true
  style.barTopShapeType = options.barTopShapeType === "image"
    ? TopShapeType.Image
    : options.barTopShapeType === "circle"
      ? TopShapeType.Circle
      : TopShapeType.Polygon
  style.barTopShapeImageKey = chartImageKey(options.barTopShapeImageUrl, images)
  style.barTopShapeHighlightImageKey = chartImageKey(options.barTopShapeHighlightImageUrl, images)
  style.barTopShapeImageWidth = numeric(options.barTopShapeImageWidth, 20)
  style.barTopShapeImageHeight = numeric(options.barTopShapeImageHeight, 20)
  style.barTopShapeImageOpacity = numeric(options.barTopShapeImageOpacity, 100)
  style.barTopRadius = numeric(options.barTopShapeRadius, 6)
  style.barTopHeight = numeric(options.barTopShapeHeight, 2)
  style.barTopWidth = numeric(options.barTopShapeTopWidth, 15)
  style.barTopBottomWidth = numeric(options.barTopShapeBottomWidth, 15)
  style.barTopDistance = numeric(options.barTopShapeDistance, 2)
  style.barTopColor = cssColor(options.barTopShapeColor ?? array(options.barTopShapeColors)[0])
  style.barTopFollowColor = options.barTopShapeColorMode === "follow"
    || (options.barTopShapeColorMode === undefined
      && !options.barTopShapeColor
      && array(options.barTopShapeColors).length === 0)
  style.barTopAtBottom = options.barTopShapePosition === "bottom" || options.barTopShapePosition === false
  style.barDivider = options.barDivider === true
  style.barDividerColor = cssColor(options.barDividerColor)
  style.barDividerWidth = numeric(options.barDividerWidth, 1)
  style.barDividerAtBottom = options.barDividerPosition === "bottom"
  style.barShape = options.barShape === "triangle"
    ? BarShape.Triangle
    : options.barShape === "invertedTriangle"
      ? BarShape.InvertedTriangle
      : BarShape.Bar
  style.percentDenominatorMode = options.percentDenominatorMode === "max"
    ? PercentDenominatorMode.Max
    : options.percentDenominatorMode === "custom"
      ? PercentDenominatorMode.Custom
      : PercentDenominatorMode.Sum
  style.percentDenominatorCustom = numeric(options.percentDenominatorCustom, 100)
  const segmented = options.barShape === "burst" || options.barShape === "segment"
    || ((layout === L.BarBubbles || layout === L.HorizontalBubbles) && options.barShape === "rect")
  style.barSegments = segmented ? integer(options.barSegmentCount, 20, 100) : 0
  style.barBubblePreset = label(options.barBubblePreset)
  style.barBubblePeriod = numeric(options.barTextureImageAnimationDuration ?? options.barBubblePeriod, 5)
  style.barTextureKey = chartImageKey(options.barTextureImageUrl ?? options.barTextureKey, images)
  style.barTextureAnimation = options.barTextureImageAnimation === true || options.barTextureAnimation === true
  style.dynamicBarTopImageEnabled = options.dynamicBarTopImageEnabled === true
  style.dynamicBarTopImageKey = chartImageKey(options.dynamicBarTopImageUrl, images)
  style.dynamicBarTopImageWidth = numeric(options.dynamicBarTopImageWidth, 16)
  style.dynamicBarTopImageHeight = numeric(options.dynamicBarTopImageHeight, 16)
  style.dynamicBarTopImageOffsetX = numeric(options.dynamicBarTopImageOffsetX, 0)
  style.dynamicBarTopImageOffsetY = numeric(options.dynamicBarTopImageOffsetY, 0)
  style.waterfallTotalColor = cssColor(options.waterfallTotalColor)
  const symbol = options.symbolShape ?? options.symbol
  style.symbolShape = symbol === "rect" ? SymbolShape.Rect : symbol === "circle" ? SymbolShape.Circle
    : symbol === "slant" ? SymbolShape.Slant : SymbolShape.Person
  style.symbolCount = integer(options.symbolCount, 20, 100)
  style.symbolGap = numeric(options.symbolGap, 0)
  style.dynamicTopDot = options.dynamicTopDot === true || options.dynamicBarTopImageEnabled === true
  style.bar3dShape = options.bar3dShape === "cylinder" ? Bar3dShape.Cylinder : Bar3dShape.Cuboid
  style.bar3dSpacing = numeric(options.bar3dSpacing, 30)
  style.bar3dGap = numeric(options.bar3dBarGap, 10)
  if (columns3d) {
    const shapeMode = options.bar3dShapeMode === "segment" ? 1 : options.bar3dShapeMode === "taper" ? 2 : 0
    style.bar3dOptions = new Bar3dOptionsT(
      options.bar3dBaseZero !== false,
      options.bar3dColorFollowShape === true,
      cssColor(options.bar3dBackgroundFront),
      cssColor(options.bar3dBackgroundSide),
      cssColor(options.bar3dBackgroundTop),
      numeric(options.bar3dBorderWidth, 0),
      options.bar3dHighlightEnabled === true,
      numeric(options.bar3dUnselectedOpacity, 30),
      numeric(options.bar3dRadius, 0),
      shapeMode,
      options.bar3dZeroRemoval === true || options.zeroRemoval === true,
    )
  }
  style.rainBarGap = numeric(options.rainBarGap, 8)
  style.rainBarsMode = variant === "rainBars"

  style.lineStyle = lineStyle(options.lineStyle ?? (layout === L.ConnectedBubbles ? "dotted" : undefined))
  style.lineShadowColor = cssColor(options.lineShadowColor)
  style.lineShadowBlur = numeric(options.lineShadowBlur, 0)
  style.flowEnabled = options.flowEnabled === true
  style.flowColor = cssColor(options.flowColor)
  style.flowSpeed = numeric(options.flowSpeed, 1)
  style.tooltipPointerLabel = options.tooltipPointerLabel === true
  style.tooltipPointerLabelColor = cssColor(options.tooltipPointerLabelColor)
  style.tooltipPointerLabelSize = numeric(options.tooltipPointerLabelSize, 12)
  style.tooltipPointerLabelBg = cssColor(options.tooltipPointerLabelBackground)
  style.tooltipPointerShadowColor = cssColor(options.tooltipPointerShadowColor)
  style.tooltipPointerShadowBlur = numeric(options.tooltipPointerShadowBlur, 0)
  style.tooltipShadowColor = cssColor(options.tooltipShadowColor)
  style.tooltipBackgroundBlur = numeric(options.tooltipBackgroundBlur, 0)
  const [tpShX, tpShY] = shadowOffset(options, "tooltipPointerShadowOffset", "tooltipPointerShadowOffsetX", "tooltipPointerShadowOffsetY")
  style.tooltipPointerShadowOffsetX = tpShX
  style.tooltipPointerShadowOffsetY = tpShY
  style.zoomTextColor = cssColor(options.zoomTextColor)
  const pathShape = layout === L.PathAnimation ? options.pathShape : undefined
  style.pathSvgViewbox = pathShape === "square" || pathShape === "circle" || pathShape === "custom"
  style.pathMarkerSquare = style.pathSvgViewbox && options.pathMarker === "square"
  const pathData = layout === L.Waterball && options.waterShape === "custom"
    ? options.waterShapeCustom ?? DEFAULT_WATER_SHAPE_PATH
    : pathShape === "square" ? "M125,125 L375,125 L375,375 L125,375 Z"
    : pathShape === "circle" ? "M125 250 A125 125 0 1 1 375 250 A125 125 0 1 1 125 250 Z"
      : options.svgPathD
  style.svgPathD = typeof pathData === "string" ? pathData.slice(0, 8192) : null
  style.pathLineColor = cssColor(options.pathLineColor)
  style.pathLineWidth = numeric(options.pathLineWidth, 2)
  style.graphFill = cssColor(options.graphFill)
  style.graphAutoRotation = options.graphAutoRotation === true
  style.pointShape = pointShape(options.pointShape ?? options.scatterPointShape)
  style.pointStrokeWidth = numeric(options.scatterStrokeWidth ?? options.bubbleStrokeWidth ?? options.pointStrokeWidth, 0)
  style.pointStrokeColor = cssColor(options.scatterStrokeColor ?? options.bubbleStrokeColor ?? options.pointStrokeColor)
  style.pointGlowColor = cssColor(options.pointShadowColor)
  style.pointGlowBlur = numeric(options.pointShadowBlur, 0)
  style.intervalColor = cssColor(options.intervalColor ?? options.intervalEmphasisColor)
  style.intervalShowCaps = options.intervalShowCaps === true
  style.rangeAreaCenterValue = options.rangeAreaCenterValue === true
  style.boundaryGap = options.boundaryGap !== false
  style.showStemLines = options.showStemLines === true || (layout === L.ConnectedBubbles && options.showStemLines !== false)
  style.stemLineColor = cssColor(options.stemLineColor)
  style.bubbleMin = numeric(options.bubbleMin ?? options.bubbleMinRadius, 4)
  if (typeof options.bubbleMinDiameter === "number") style.bubbleMin = options.bubbleMinDiameter / 2
  style.bubbleSizeData = options.bubbleSizeData !== false
  style.bubbleScale = numeric(options.bubbleScale, 1)
  style.bubbleMax = numeric(options.bubbleMax ?? options.bubbleMaxRadius, 18)
  if (typeof options.bubbleMaxDiameter === "number") style.bubbleMax = options.bubbleMaxDiameter / 2
  style.pathClosed = options.pathClosed === true || style.pathSvgViewbox && pathShape !== "custom"
  style.pathTrailLength = numeric(options.pathTrailLength, 18)
  style.pathMarkerColor = cssColor(options.pathMarkerColor)
  style.pathFitSquare = options.pathFit === "square"
  style.pathLoop = options.pathLoop !== false
  style.pathShowMarker = options.showPoints !== false && options.pathMarker !== "none"
  style.pathTrail = options.pathMarker === "trail"
  style.pathTrailWidth = numeric(options.pathTrailWidth, 3)
  style.pathCategoryX = options.roadmapXDataType === "category"
  style.pathNiceAxes = options.pathNiceAxes !== false
  style.pathLabelName = options.pathLabelMode === "name"
  style.pathAnimationDelay = numeric(options.animationDelay, 0)
  style.riverTopDown = options.riverTopDown === true
  style.streamGradientDemo = options.variant === "stream" && options.streamMode === "stacked"
  if (style.streamGradientDemo) {
    style.streamTooltipAxisTrigger = options.tooltipAxisTrigger !== false
    style.streamTooltipShowTitle = options.tooltipShowTitle !== false
  }
  style.showDataZoom = options.showDataZoom === true
  style.zoomHeight = numeric(options.zoomHeight, 16)
  style.zoomBottom = numeric(options.zoomBottom, 10)
  style.zoomStart = numeric(options.zoomStart, 0) / 100
  style.zoomEnd = numeric(options.zoomEnd, 100) / 100
  style.zoomHandleSize = numeric(options.zoomHandleSize, 28)
  style.zoomHandleColor = cssColor(options.zoomHandleColor)
  style.zoomBackground = cssColor(options.zoomBackground)
  style.zoomForeground = cssColor(options.zoomForeground)
  style.zoomBorderColor = cssColor(options.zoomBorderColor)
  style.zoomSliderHeight = numeric(options.zoomSliderHeight, 5)
  style.zoomSliderColor = cssColor(options.zoomSliderColor)
  style.zoomDataLineWidth = numeric(options.zoomDataLineWidth, 1)
  style.zoomDataLineColor = cssColor(options.zoomDataLineColor)
  style.zoomDataAreaColor = cssColor(options.zoomDataAreaColor)
  style.zoomSelectedAreaColor = cssColor(options.zoomSelectedAreaColor)
  style.zoomSelectedLineColor = cssColor(options.zoomSelectedLineColor)
  style.riverTop = numeric(options.riverTop, 28)
  style.riverBottom = numeric(options.riverBottom, 18)
  style.riverBorder = numeric(options.riverBorder, 0)
  style.riverBorderColor = cssColor(options.riverBorderColor)

  const threeDimensionalPie = [L.Pie3d, L.Donut3d, L.Rose3d, L.RoseDonut3d].includes(layout)
  const pie = threeDimensionalPie || [L.Pie, L.Donut, L.Rose, L.RoseDonut].includes(layout)
  style.labelPosition = labelPosition(threeDimensionalPie ? options.pie3dLabelPosition : pie ? options.pieLabelPosition : options.labelPosition)
  style.labelFontSize = numeric(threeDimensionalPie ? options.pie3dLabelFontSize : pie ? options.pieLabelNameSizeOutside ?? options.labelSize : options.labelSize, 12)
  style.labelFont = chartFont(
    threeDimensionalPie
      ? (options.pie3dLabelFontFamily ?? options.labelFontFamily)
      : options.labelFontFamily,
  )
  style.labelColor = cssColor(threeDimensionalPie ? options.pie3dLabelColor : pie ? options.pieLabelNameColorOutside ?? options.labelColor : options.labelColor)
  style.labelColorMode = options.labelColorMode === true || options.labelColorMode === "follow" || options.labelFollowDataColor === true
  style.pieLabelNameFollowColor = options.pieLabelNameFollowColor === true
  style.pieLabelValueColor = cssColor(options.pieLabelValueColorOutside)
  style.pieInnerRadiusPx = layout === L.RoseDonut && numeric(options.innerRadius) > 1
    ? numeric(options.innerRadius) : 0
  style.groupedColumnLayout = (kind === "barGrouped" || kind === "barStacked" || kind === "barPercent")
    && (!options.variant || options.variant === "tBar")
  style.labelSpacing = numeric(options.labelSpacing ?? options.pieLabelSpacing,
    [L.Pie3d, L.Donut3d].includes(layout) ? 10 : 6)
  const alignOffsetX =
    layout !== L.Progress && options.labelOffsetX === undefined && options.labelAlign === "right" ? 8 : 0
  style.labelOffsetX = numeric(
    layout === L.Progress ? options.labelOffsetX ?? array(options.progressLabelOffset)[0] : options.labelOffsetX,
    alignOffsetX,
  )
  style.labelOffsetY = numeric(layout === L.Progress ? options.labelOffsetY ?? array(options.progressLabelOffset)[1] : options.labelVerticalOffset ?? options.labelOffsetY, 0)
  style.labelPadZeros = options.labelPadZeros === true
  style.labelShowName = options.labelShowName === true || options.labelShowCategory === true
    || pie && options.pieLabelNameOutside !== false
  style.labelShowValue = options.labelShowValue !== false && (!pie || options.pieLabelValueOutside !== false)
  style.labelMultiline = options.labelMultiline === true
  style.labelUnitColor = cssColor(options.labelUnitColor)
  const [lblShX, lblShY] = shadowOffset(options, "labelShadowOffset", "labelShadowOffsetX", "labelShadowOffsetY")
  style.labelShadowColor = cssColor(options.labelShadowColor ?? options.progressLabelShadowColor)
  style.labelShadowBlur = numeric(options.labelShadowBlur ?? options.progressLabelShadowBlur, 0)
  style.labelShadowOffsetX = lblShX
  style.labelShadowOffsetY = lblShY
  style.labelTilt = numeric(options.labelTilt, 0)
  style.hideZeroLabels = options.hideZeroLabels === true
  style.labelFormat = options.labelFormat === "percent" ? AxisValueFormat.Percent : AxisValueFormat.Normal
  style.showLineLabels = options.showLineLabels === true
  style.lineLabelPosition = labelPosition(options.lineLabelPosition)
  style.lineLabelSize = numeric(options.lineLabelSize, style.labelFontSize)
  style.lineLabelColor = cssColor(options.lineLabelColor)
  style.lineLabelDecimals = integer(options.lineLabelDecimals, 255, 6)
  style.lineLabelTilt = numeric(options.lineLabelTilt, 0)

  if (layout === L.Scatter) style.points = options.scatterShowPoints !== false
  if (layout === L.Bubbles || layout === L.ConnectedBubbles) style.points = options.showPoints !== false
  if (layout === L.Radar) {
    style.showX = (options.showXAxis ?? options.radarAngleDisplay) !== false
    style.showXLabel = style.showX && (options.showAxisLabelX ?? options.radarAngleLabel) !== false
    style.xLabelSize = numeric(options.xAxisFontSize ?? options.axisFontSizeX ?? options.axisLabelSizeX, style.xLabelSize)
    style.xLabelColor = cssColor(options.xAxisColor ?? options.axisColorX ?? options.axisLabelColorX, style.xLabelColor)
    style.xLabelOffset = numeric(options.xLabelOffset ?? options.axisLabelOffsetX ?? options.radarAngleLabelOffset, 10)
    style.showY = options.showYAxis !== undefined ? options.showYAxis === true : options.radarRadiusDisplay === true
    style.showYLine = options.showAxisLineY !== undefined ? options.showAxisLineY === true : options.radarRadiusLine === true
    style.yLineColor = cssColor(options.axisLineColorY ?? options.radarRadiusLineColor)
    style.yLineWidth = numeric(options.axisLineWidthY ?? options.radarRadiusLineWidth, 1)
    style.yLineStyle = lineStyle(options.axisLineStyleY ?? options.radarRadiusLineStyle)
    style.showYTicks = options.showAxisTicksY !== undefined ? options.showAxisTicksY === true : options.radarRadiusTicks === true
    style.yTickColor = cssColor(options.axisTickColorY ?? options.radarRadiusTickColor)
    style.yTickWidth = numeric(options.axisTickWidthY ?? options.radarRadiusTickWidth, 1)
    style.yTickLength = numeric(options.axisTickLengthY ?? options.radarRadiusTickLength, 5)
    style.showYLabel = options.showAxisLabelY !== undefined ? options.showAxisLabelY === true : options.radarRadiusLabel === true
    style.yLabelColor = cssColor(options.yAxisColor ?? options.axisColorY ?? options.axisLabelColorY)
    style.yLabelSize = numeric(options.yAxisFontSize ?? options.axisFontSizeY ?? options.axisLabelSizeY, style.yLabelSize)
    style.yLabelOffset = numeric(options.yLabelOffset ?? options.axisLabelOffsetY ?? options.radarRadiusLabelOffset, 10)
    style.lineStyle = lineStyle(options.radarLineStyle ?? options.lineStyle)
    style.lineWidth = numeric(options.radarLineWidth, style.lineWidth)
    const radarRangeMode = options.axisRangeModeY ?? options.radarRangeMode
    if (radarRangeMode === "custom") {
      style.minimum = numeric(options.axisMinY ?? options.radarRangeMin)
      style.maximum = numeric(options.axisMaxY ?? options.radarRangeMax)
    }
  }
  if (layout === L.Gauge) {
    style.precision = integer(options.gaugeDecimals, style.precision, 6)
    style.labelPadZeros = options.gaugePadZeros === true
    if (options.gaugeShowUnit === true) style.unit = label(options.gaugeUnit)
  }
  if (layout === L.Waterball) {
    style.precision = integer(options.waterLabelDecimals, style.precision, 6)
    style.labelPadZeros = options.waterLabelPadZeros === true
    if (options.waterLabelFormat === "percent") style.unit = "%"
  }
  if (layout === L.Treemap) {
    style.labelShowName = true
    style.labelShowValue = options.treemapShowValue === true
  }
  if ([L.Heat, L.Calendar, L.RadialHeat, L.ColorBlocks].includes(layout)) {
    style.legendFontSize = numeric(options.heatmapLegendFontSize, style.legendFontSize)
    style.legendColor = cssColor(options.heatmapLegendColor, style.legendColor)
    style.legendGap = numeric(options.heatmapLegendItemGap, style.legendGap)
    style.legendMarkerSize = numeric(options.heatmapLegendWidth, style.legendMarkerSize)
    style.heatmapLegendHandleSize = numeric(options.heatmapLegendHandleSize, 110)
    const legendOffset = array(options.heatmapLegendOffset)
    style.heatmapLegendOffsetX = numeric(legendOffset[0] ?? options["heatmapLegendOffset.0"], 0)
    style.heatmapLegendOffsetY = numeric(legendOffset[1] ?? options["heatmapLegendOffset.1"], 0)
    if (layout === L.RadialHeat) {
      style.xLabelColor = cssColor(options.polarHeatmapAngleFontColor, style.xLabelColor)
      style.xLabelSize = numeric(options.polarHeatmapAngleFontSize, style.xLabelSize)
      style.yLabelColor = cssColor(options.polarHeatmapRadiusFontColor, style.yLabelColor)
      style.yLabelSize = numeric(options.polarHeatmapRadiusFontSize, style.yLabelSize)
    }
    if (layout !== L.Calendar) {
      style.unit = label(options.colorLumpUnit ?? style.unit)
      style.labelUnitColor = cssColor(options.colorLumpUnitColor, style.labelUnitColor)
    }
  }
  if ([L.Funnel, L.CompareFunnel, L.SymmetricFunnel].includes(layout)) {
    style.labelPosition = labelPosition(options.funnelLabelPosition)
    style.labelFontSize = numeric(options.funnelLabelSize, 12)
    style.labelColor = cssColor(options.funnelLabelColor)
    style.labelUnitColor = cssColor(options.funnelLabelUnitColor, style.labelUnitColor)
    style.labelShowName = layout === L.Funnel || options.funnelShowName === true
    style.labelShowValue = options.funnelShowValue === true
    style.labelMultiline = String(options.funnelLabelTextRow) === "2"
    style.precision = integer(options.funnelLabelDecimals, style.precision, 6)
    style.labelPadZeros = options.funnelLabelPadZeros === true
    style.unit = label(options.funnelLabelUnit ?? style.unit)
    if ((options.funnelLabelFormat ?? options.labelFormat) === "percent") {
      style.labelFormat = AxisValueFormat.Percent
    }
  }
  if (threeDimensionalPie) {
    style.labels = options.pie3dLabelEnabled !== false
    style.pie3dLabelNameSize = numeric(options.pie3dLabelNameFontSize, 12)
    style.pie3dLabelNameColor = cssColor(options.pie3dLabelNameColor)
    style.pie3dLabelNameFont = chartFont(options.pie3dLabelNameFontFamily ?? options.pie3dLabelFontFamily ?? options.labelFontFamily)
    style.labelShowName = (style.labelPosition === LabelPosition.Inside ? options.pie3dLabelNameInside : options.pie3dLabelNameOutside) !== false
    style.labelShowValue = (style.labelPosition === LabelPosition.Inside ? options.pie3dLabelValueInside : options.pie3dLabelValueOutside) !== false
    style.precision = integer(options.pie3dLabelDecimals, style.precision, 6)
    style.labelPadZeros = options.pie3dLabelPadZeros === true
    style.labelOffsetY = numeric(options.pie3dLabelOffsetY, 10)
    style.labelMultiline = options.pie3dLabelNewline !== false
    style.unit = label(options.pie3dLabelUnit ?? style.unit)
    style.pie3dLabelAutoAlign = options.pie3dLabelAutoAlign === true
    style.pie3dLabelAutoLine = options.pie3dLabelAutoLine === true
    style.pie3dLabelAutoVerticalDistance = numeric(options.pie3dLabelAutoVerticalDistance, 0)
    style.pie3dLabelAutoHorizontalDistance = numeric(options.pie3dLabelAutoHorizontalDistance, 0)
    style.pie3dLabelFormat = options.pie3dLabelFormat === "percent" ? AxisValueFormat.Percent : AxisValueFormat.Normal
  } else if (pie) {
    style.labels = options.showLabels !== false
    if ((options.pieLabelOutsideFormat ?? options.labelFormat) === "percent") {
      style.labelFormat = AxisValueFormat.Percent
    }
    if (style.labelPosition === LabelPosition.Inside) {
      style.labelShowName = options.pieLabelNameInside !== false
      style.labelShowValue = options.pieLabelValueInside !== false
      style.labelFontSize = numeric(options.pieLabelNameSizeInside, style.labelFontSize)
      style.labelColor = cssColor(options.pieLabelNameColorInside, style.labelColor)
      style.labelUnitColor = cssColor(options.pieLabelUnitColorInside, style.labelUnitColor)
      if (!style.unit && typeof options.pieLabelInsideUnit === "string") style.unit = label(options.pieLabelInsideUnit)
    } else {
      style.precision = integer(options.pieLabelOutsideDecimals ?? options.decimals, style.precision, 6)
      style.labelPadZeros = options.pieLabelOutsidePadZeros === undefined
        ? options.labelPadZeros === true : options.pieLabelOutsidePadZeros === true
      style.labelUnitColor = cssColor(options.pieLabelUnitColorOutside, style.labelUnitColor)
      if (!style.unit && typeof options.pieLabelOutsideUnit === "string") style.unit = label(options.pieLabelOutsideUnit)
    }
  }

  // 山海鲸高亮颜色：每系列的高亮色/边框/文字（图例悬停时换色）。
  const highlights = (options.chartHighlightEnabled === false ? [] : array(options.kitSeriesHighlights))
    .slice(0, 32)
    .map(record)
  if (highlights.length) {
    style.highlightSeriesColors = highlights.map((item) =>
      cssColor(typeof item.seriesColor === "string" ? item.seriesColor : "", 0),
    )
    style.highlightBorderColors = highlights.map((item) =>
      cssColor(typeof item.borderColor === "string" ? item.borderColor : "", 0),
    )
    style.highlightBorderWidths = highlights.map((item) => numeric(item.borderWidth, 0))
    style.highlightTextColors = highlights.map((item) =>
      cssColor(typeof item.textColor === "string" ? item.textColor : "", 0),
    )
    style.highlightTextSizes = highlights.map((item) => numeric(item.textSize, 0))
    style.highlightUnitColors = highlights.map((item) =>
      cssColor(typeof item.unitColor === "string" ? item.unitColor : "", 0),
    )
    style.highlightUnitSizes = highlights.map((item) => numeric(item.unitSize, 0))
  }
  // 山海鲸辅助线：值轴参考线（值/颜色/线型/名称/线宽）。
  const references = options.referenceLinesEnabled === false
    ? []
    : array(options.referenceLines)
      .slice(0, 32)
      .map(record)
      .filter((line) => Number.isFinite(numeric(line.value)))
  if (references.length) {
    style.referenceValues = references.map((line) => numeric(line.value))
    style.referenceColors = references.map((line) =>
      cssColor(typeof line.color === "string" ? line.color : "", 0xea8146ff),
    )
    style.referenceStyles = references.map((line) =>
      line.lineStyle === "dashed" || line.lineStyle === "dashedLine" ? 1
      : line.lineStyle === "dotted" || line.lineStyle === "dottedLine" ? 2
      : 0,
    )
    style.referenceLineNames = references.map((line) => label(line.name))
    style.referenceLineWidths = references.map((line) => numeric(line.width ?? line.lineWidth, 1))
  }
  style.colorConditions = wireColorConditions(options, rows, conditionContext)
  style.rowCarousel = options.rowCarousel === true || options.tBarRowCarousel === true
  Object.assign(style, circularStyle(options, layout, threeDimensionalPie, isLight, images), specialStyle(options, layout, isLight))
  style.extended = extendedStyleOf(options, style, layout, threeDimensionalPie, pie, horizontal, images, backdropIsLight)
  return style
}

function labelOverflow(value: unknown): number {
  return value === "break" ? 1 : value === "ellipsis" ? 2 : 0
}

function textDecorations(
  options: RecordValue,
  boldKey: string,
  italicKey: string,
  underlineKey: string,
  strikeKey: string,
): number {
  return (options[boldKey] === true ? 1 : 0)
    | (options[italicKey] === true ? 2 : 0)
    | (options[underlineKey] === true ? 4 : 0)
    | (options[strikeKey] === true ? 8 : 0)
}

function extendedStyleOf(
  options: RecordValue,
  style: ChartStyleT,
  layout: L,
  threeDimensionalPie: boolean,
  pie: boolean,
  horizontal: boolean,
  images?: Map<string, string>,
  backdropIsLight?: boolean,
): ChartExtendedStyleT {
  const ext = new ChartExtendedStyleT()
  ext.legendInteractive = options.legendInteractive !== false
  ext.legendFont = chartFont(options.legendFontFamily)
  ext.legendPageFont = chartFont(options.legendPageFontFamily)
  ext.legendTextCustomWidth = options.legendTextMode === "custom" ? numeric(options.legendTextWidth, 30) : 0
  ext.legendTextSpacing = numeric(options.legendTextSpacing, 0)
  ext.pieLegendValueVisible = options.pieLegendValueVisible === true
  ext.pieLegendValuePercent = options.pieLegendValueFormat === "percent"
  ext.pieLegendValueDecimals = integer(options.pieLegendValueDecimals, 0, 6)
  ext.pieLegendValuePadZeros = options.pieLegendValuePadZeros === true
  ext.pieLegendValueUnit = label(options.pieLegendValueUnit)
  ext.pieLegendValuePadding = numeric(options.pieLegendValuePadding, 4)
  ext.pieLegendUnitPadding = numeric(options.pieLegendUnitPadding, 2)
  ext.pieLegendValueSize = numeric(options.pieLegendValueFontSize, 12)
  ext.pieLegendValueColor = cssColor(options.pieLegendValueFontColor)
  ext.pieLegendValueFont = chartFont(options.pieLegendValueFontFamily)
  ext.pieLegendValueDecorations = textDecorations(options, "pieLegendValueBold", "pieLegendValueItalic", "pieLegendValueUnderline", "pieLegendValueStrike")
  ext.pieLegendUnitSize = numeric(options.pieLegendUnitFontSize, 12)
  ext.pieLegendUnitColor = cssColor(options.pieLegendUnitFontColor)
  ext.pieLegendUnitFont = chartFont(options.pieLegendUnitFontFamily)
  ext.pieLegendUnitDecorations = textDecorations(options, "pieLegendUnitBold", "pieLegendUnitItalic", "pieLegendUnitUnderline", "pieLegendUnitStrike")

  ext.yLabelRotate = numeric(options.axisLabelRotateY, 0)
  ext.yPadZeros = (horizontal ? options.axisPadZerosX : options.axisPadZerosY) === true
  ext.yValueScale = numeric(horizontal ? options.axisValueScaleX : options.axisValueScaleY, 1)
  ext.labelUnitSize = numeric(
    pie && !threeDimensionalPie ? options.pieLabelUnitSizeOutside ?? options.labelUnitSize
    : [L.Funnel, L.CompareFunnel, L.SymmetricFunnel].includes(layout) ? options.funnelLabelUnitSize ?? options.labelUnitSize
    : [L.ColorBlocks, L.Heat, L.RadialHeat].includes(layout) ? options.colorLumpUnitFontSize ?? options.labelUnitSize
    : options.labelUnitSize,
    0,
  )
  ext.labelUnitFont = chartFont(options.labelUnitFontFamily)
  ext.tooltipPointerLabelFont = chartFont(options.tooltipPointerLabelFontFamily)

  ext.lineLabelFont = chartFont(options.lineLabelFontFamily)
  ext.lineLabelFollowColor = options.lineLabelColorMode === true || options.lineLabelColorMode === "follow" || options.lineLabelFollowDataColor === true
  ext.lineLabelOffsetX = numeric(options.lineLabelOffsetX, 0)
  ext.lineLabelOffsetY = numeric(options.lineLabelOffsetY, 0)
  ext.lineLabelPercent = options.lineLabelFormat === "percent"
  ext.lineLabelPadZeros = options.lineLabelPadZeros === true
  ext.lineLabelUnit = label(options.lineLabelUnit)
  ext.lineLabelUnitSize = numeric(options.lineLabelUnitSize, 0)
  ext.lineLabelUnitColor = cssColor(options.lineLabelUnitColor)
  ext.lineLabelUnitFont = chartFont(options.lineLabelUnitFontFamily)
  ext.hasLineLabelRight = isDualAxis(layout) && [
    options.lineLabelRightFormat, options.lineLabelRightDecimals, options.lineLabelRightPadZeros,
    options.lineLabelRightPosition, options.lineLabelRightFontFamily, options.lineLabelRightSize,
    options.lineLabelRightColorMode, options.lineLabelRightColor, options.lineLabelRightTilt,
    options.lineLabelRightUnit, options.lineLabelRightUnitFontFamily, options.lineLabelRightUnitSize,
    options.lineLabelRightOffsetX, options.lineLabelRightOffsetY,
    options.lineLabelRightBold, options.lineLabelRightItalic, options.lineLabelRightUnderline, options.lineLabelRightStrike,
    options.lineLabelRightUnitBold, options.lineLabelRightUnitItalic, options.lineLabelRightUnitUnderline, options.lineLabelRightUnitStrike,
  ].some((v) => v !== undefined)
  ext.lineLabelRightPosition = labelPosition(options.lineLabelRightPosition ?? options.lineLabelPosition)
  ext.lineLabelRightSize = numeric(options.lineLabelRightSize, style.lineLabelSize)
  ext.lineLabelRightFont = chartFont(options.lineLabelRightFontFamily ?? options.lineLabelFontFamily)
  ext.lineLabelRightColor = cssColor(options.lineLabelRightColor ?? options.lineLabelColor)
  ext.lineLabelRightFollowColor = options.lineLabelRightColorMode === true || options.lineLabelRightColorMode === "follow"
  ext.lineLabelRightOffsetX = numeric(options.lineLabelRightOffsetX, 0)
  ext.lineLabelRightOffsetY = numeric(options.lineLabelRightOffsetY, 0)
  ext.lineLabelRightTilt = numeric(options.lineLabelRightTilt, style.lineLabelTilt)
  ext.lineLabelRightPercent = options.lineLabelRightFormat === "percent"
  ext.lineLabelRightDecimals = integer(options.lineLabelRightDecimals, 255, 6)
  ext.lineLabelRightPadZeros = options.lineLabelRightPadZeros === true
  ext.lineLabelRightUnit = label(options.lineLabelRightUnit)
  ext.lineLabelRightUnitSize = numeric(options.lineLabelRightUnitSize, 0)
  ext.lineLabelRightUnitFont = chartFont(options.lineLabelRightUnitFontFamily)

  ext.showRanking = options.showRanking === true
  ext.rankingTopOnly = options.rankingDisplay === "top"
  ext.rankingCount = integer(options.rankingCount, 3, 1000)
  ext.rankingNumberOnly = options.rankingFormat === "number"
  ext.rankingTemplate = label(options.rankingTemplate) || "NO.{}"
  ext.rankingFont = chartFont(options.rankingFontFamily)
  ext.rankingFontSize = numeric(options.rankingFontSize, 12)
  ext.rankingColor = cssColor(options.rankingColor)
  ext.rankingDecorations = textDecorations(options, "rankingBold", "rankingItalic", "rankingUnderline", "rankingStrike")
  ext.rankingDistance = numeric(options.rankingDistance, 0)
  ext.rankingOffset = numeric(options.rankingOffset, 0)
  ext.rankingBgImageKey = options.rankingBackground === "image" ? chartImageKey(options.rankingBackgroundImage, images) : null
  ext.rankingBgArrow = options.rankingBackground !== "image" && options.rankingBackgroundShape === "arrowRect"
  ext.rankingBgColor = cssColor(options.rankingBackgroundColor)
  ext.rankingBgWidth = numeric(options.rankingBackgroundWidth, 50)
  ext.rankingBgHeight = numeric(options.rankingBackgroundHeight, 30)

  ext.pie3dOptimizeMesh = options.pie3dOptimizeMesh === true || options.webglOptimize === true
  ext.pieHighlightOuter = options.pieHighlightWidthType === "outer"
  ext.pieRoseBgColor = cssColor(options.pieRoseBackgroundColor)
  ext.pieLabelInsidePercent = options.pieLabelInsideFormat === "percent"
  ext.pieLabelInsideDecimals = integer(options.pieLabelInsideDecimals, 255, 6)
  ext.pieLabelInsidePadZeros = options.pieLabelInsidePadZeros === true
  ext.pieLabelInsideUnitSize = numeric(options.pieLabelUnitSizeInside, 0)
  ext.pieLabelValueSizeOutside = numeric(options.pieLabelValueSizeOutside, 0)

  ext.radarBgColor = cssColor(options.radarBackgroundColor)
  ext.radarInnerRadius = numeric(options.radarInnerRadius, 0)
  ext.radarGridWidth = numeric(options.radarGridWidth, 1)
  ext.radarGridDash = numeric(options.radarGridDash, 4)
  ext.radarGridColors = colorStops(options.radarGridColors)
  ext.radarGridFills = colorStops(options.radarGridFills)
  ext.radarRadiusLabelInside = options.radarRadiusLabelPosition === "inside"
  const radarRangeMode = options.axisRangeModeY ?? options.radarRangeMode
  ext.radarRangeInterval = radarRangeMode === "custom" ? numeric(options.radarRangeInterval ?? options.axisIntervalY, 0) : 0

  ext.gaugeBurstWidth = numeric(options.gaugeBurstWidth, 0)
  ext.gaugeBurstLength = numeric(options.gaugeBurstLength, 0)
  ext.gaugeScaleColorFollow = options.gaugeScaleColorFollow === true
  ext.gaugeScalePadZeros = options.gaugeScalePadZeros === true
  ext.gaugePercentColor = cssColor(options.gaugePercentColor)
  ext.gaugePercentDecimals = integer(options.gaugePercentDecimals, 255, 6)
  ext.gaugePercentPadZeros = options.gaugePercentPadZeros === true
  ext.gaugeValuePrefix = options.gaugeShowValuePrefix === false ? "" : label(options.gaugeValuePrefix)
  ext.gaugeCustomName = options.gaugeNameCustom === false ? "" : label(options.gaugeName)
  ext.waterShowName = options.waterShowName === true
  ext.waterLabelFont = chartFont(options.waterLabelFontFamily)
  ext.waterLabelDecorations = textDecorations(options, "waterLabelBold", "waterLabelItalic", "waterLabelUnderline", "waterLabelStrike")

  ext.treemapBorderFollows = options.treemapBorderFollows === true
  ext.treemapBorderColors = colorStops(options.treemapBorderColors)
  ext.treemapShadowBlur = numeric(options.treemapShadowBlur, 0)
  ext.treemapShadowFollows = options.treemapShadowFollows === true
  ext.treemapShadowColors = colorStops(options.treemapShadowColors)
  const [tmShX, tmShY] = shadowOffset(options, "treemapShadowOffset", "treemapShadowOffsetX", "treemapShadowOffsetY")
  ext.treemapShadowOffsetX = tmShX
  ext.treemapShadowOffsetY = tmShY
  ext.bulletActualTextVisible = options.bulletActualTextVisible === true
  ext.bulletActualFontSize = numeric(options.bulletActualFontSize, 14)
  ext.bulletActualFontColor = cssColor(options.bulletActualFontColor)
  ext.bulletActualUnit = label(options.bulletActualUnit)
  ext.bulletTargetTextVisible = options.bulletTargetTextVisible === true
  ext.bulletTargetFontSize = numeric(options.bulletTargetFontSize, 14)
  ext.bulletTargetFontColor = cssColor(options.bulletTargetFontColor)
  ext.bulletTargetUnit = label(options.bulletTargetUnit)
  ext.ganttYTickInterval = integer(options.ganttYTickInterval, 1, 100)
  ext.ganttYLabelInterval = integer(options.ganttYLabelInterval, 1, 100)
  ext.progressRingRound = options.progressRingType === "round"
  ext.progressRingButt = options.progressRingType === "butt"
  ext.progressRingSpacing = numeric(options.progressRingSpacing, 0)
  ext.progressLabelFollowColor = options.progressLabelColorMode === true
  ext.waffleNonSquare = options.waffleSquare === false

  ext.barBorderFollowColor = options.barBorderColorFollowShape === true
  ext.barTopImageSingle = options.barTopShapeImageCommon === "single" || options.barTopShapeImageCommon === false
  ext.barTopSeriesImageKeys = array(options.barTopShapeSeriesImages ?? options.seriesStyles)
    .slice(0, 32)
    .map((item) => {
      const url = typeof item === "string" ? item : record(item).topShapeImageUrl ?? record(item).imageUrl
      return chartImageKey(url, images) ?? ""
    })
  ext.dynamicBarTopImageFollow = options.dynamicBarTopImageMode === "follow"
  ext.intervalTopColor = cssColor(options.intervalTopColor)
  ext.intervalBottomColor = cssColor(options.intervalBottomColor)
  const intervalCapSize = array(options.intervalCapSize)
  ext.intervalCapWidth = numeric(intervalCapSize[0] ?? options["intervalCapSize.0"], 0)
  ext.intervalCapHeight = numeric(intervalCapSize[1] ?? options["intervalCapSize.1"], 0)
  ext.intervalCapRadius = numeric(options.intervalCapRadius, 0)
  ext.tooltipPositionCenter = options.tooltipPosition === "center"
  ext.tooltipShowUnit = options.tooltipShowUnitName === true
  ext.tooltipUnit = label(options.tooltipUnit)
  ext.tooltipRightUnit = label(options.tooltipRightUnit)
  ext.tooltipUnitColor = cssColor(options.tooltipUnitColor)
  ext.tooltipUnitSize = numeric(options.tooltipUnitSize, style.tooltipFieldValueSize || 14)
  ext.progressValue = (options.progressCategorySpotlight ?? "default") === "default" ? numeric(options.progressValue) : NaN
  ext.progressDataPercent = (options.progressCategorySpotlight ?? "default") !== "default" && options.progressDataType === "percent"
  ext.waterDataNumber = (options.waterCategorySpotlight ?? "default") !== "default" && options.waterDataType === "number"
  ext.hasBackdropIsLight = typeof backdropIsLight === "boolean"
  ext.backdropIsLight = backdropIsLight === true

  ext.labelDecorations = textDecorations(options, "labelBold", "labelItalic", "labelUnderline", "labelStrike")
  ext.labelUnitDecorations = textDecorations(options, "labelUnitBold", "labelUnitItalic", "labelUnitUnderline", "labelUnitStrike")
  ext.legendDecorations = textDecorations(options, "legendBold", "legendItalic", "legendUnderline", "legendStrike")
  ext.legendPageDecorations = textDecorations(options, "legendPageBold", "legendPageItalic", "legendPageUnderline", "legendPageStrike")
  ext.lineLabelDecorations = textDecorations(options, "lineLabelBold", "lineLabelItalic", "lineLabelUnderline", "lineLabelStrike")
  ext.lineLabelUnitDecorations = textDecorations(options, "lineLabelUnitBold", "lineLabelUnitItalic", "lineLabelUnitUnderline", "lineLabelUnitStrike")
  ext.lineLabelRightDecorations = textDecorations(options, "lineLabelRightBold", "lineLabelRightItalic", "lineLabelRightUnderline", "lineLabelRightStrike")
  ext.lineLabelRightUnitDecorations = textDecorations(options, "lineLabelRightUnitBold", "lineLabelRightUnitItalic", "lineLabelRightUnitUnderline", "lineLabelRightUnitStrike")
  ext.tooltipPointerLabelDecorations = textDecorations(options, "tooltipPointerLabelBold", "tooltipPointerLabelItalic", "tooltipPointerLabelUnderline", "tooltipPointerLabelStrike")
  ext.xLabelDecorations = textDecorations(options, "axisBoldX", "axisItalicX", "axisUnderlineX", "axisStrikeX")
  ext.yLabelDecorations = textDecorations(options, "axisBoldY", "axisItalicY", "axisUnderlineY", "axisStrikeY")
  ext.rightLabelDecorations = textDecorations(options, "axisBoldRight", "axisItalicRight", "axisUnderlineRight", "axisStrikeRight")

  ext.xLabelFont = chartFont(options.axisFontFamilyX)
  ext.yLabelFont = chartFont(options.axisFontFamilyY)
  ext.rightLabelFont = chartFont(options.axisFontFamilyRight)
  ext.xLabelOverflow = labelOverflow(options.axisLabelOverflowX)
  ext.yLabelOverflow = labelOverflow(options.axisLabelOverflowY)
  ext.rightLabelOverflow = labelOverflow(options.axisLabelOverflowRight)
  ext.xShowAllLabels = options.axisShowAllLabelsX === true
  ext.yShowAllLabels = options.axisShowAllLabelsY === true
  ext.xValueScale = numeric(options.axisValueScaleX, 1)
  ext.xPadZeros = options.axisPadZerosX === true
  ext.rightValueScale = numeric(options.rightAxisValueScale, 1)
  ext.rightPadZeros = options.rightAxisPadZeros === true
  const xLog = options.xAxisType === "log" || options.axisLogX === true
  const yLog = options.yAxisType === "log" || options.axisLogY === true
  const rightLog = options.axisLogRight === true
  ext.xLogBase = xLog ? Math.max(2, numeric(options.axisLogBaseX, 10)) : 0
  ext.yLogBase = (horizontal ? xLog : yLog) ? Math.max(2, numeric(horizontal ? options.axisLogBaseX : options.axisLogBaseY, 10)) : 0
  ext.rightLogBase = rightLog ? Math.max(2, numeric(options.axisLogBaseRight, 10)) : 0
  ext.rightLineStyle = lineStyle(options.rightAxisLineStyle)
  ext.rightLabelRotate = numeric(options.rightAxisRotate, 0)
  ext.rightGridWidth = numeric(options.rightGridWidth, 0)
  ext.rightGridDash = numeric(options.rightGridDash, 0)

  ext.xAxisName = options.showAxisNameX === true ? label(options.axisNameX) : ""
  ext.xAxisNameFont = chartFont(options.axisNameFontFamilyX)
  ext.xAxisNameSize = numeric(options.axisNameFontSizeX, 12)
  ext.xAxisNameDecorations = textDecorations(options, "axisNameBoldX", "axisNameItalicX", "axisNameUnderlineX", "axisNameStrikeX")
  ext.xAxisNameColor = cssColor(options.axisNameColorX)
  ext.xAxisNameGap = numeric(options.axisNameGapX, 0)
  ext.yAxisName = options.showAxisNameY === true ? label(options.axisNameY) : ""
  ext.yAxisNameFont = chartFont(options.axisNameFontFamilyY)
  ext.yAxisNameSize = numeric(options.axisNameFontSizeY, 12)
  ext.yAxisNameDecorations = textDecorations(options, "axisNameBoldY", "axisNameItalicY", "axisNameUnderlineY", "axisNameStrikeY")
  ext.yAxisNameColor = cssColor(options.axisNameColorY)
  ext.yAxisNameGap = numeric(options.axisNameGapY, 0)
  ext.yAxisNameShift = numeric(options.axisNameOffsetY, 0)
  ext.rightAxisName = options.showRightAxisName === true ? label(options.rightAxisName) : ""
  ext.rightAxisNameFont = chartFont(options.rightAxisNameFontFamily)
  ext.rightAxisNameSize = numeric(options.rightAxisNameFontSize, 12)
  ext.rightAxisNameDecorations = textDecorations(options, "rightAxisNameBold", "rightAxisNameItalic", "rightAxisNameUnderline", "rightAxisNameStrike")
  ext.rightAxisNameColor = cssColor(options.rightAxisNameColor)
  ext.rightAxisNameGap = numeric(options.rightAxisNameGap, 0)
  ext.rightAxisNameShift = numeric(options.rightAxisNameOffset, 0)
  return ext
}

function integer(value: unknown, fallback: number, limit: number) {
  const number = numeric(value)
  return Number.isFinite(number) ? Math.max(0, Math.min(limit, Math.round(number))) : fallback
}

function colorStops(value: unknown) {
  return array(value).slice(0, 64).map((item) => cssColor(typeof item === "string" ? item : record(item).color))
}

function circularStyle(
  options: RecordValue,
  layout: L,
  dimensional: boolean,
  isLight: boolean,
  images?: Map<string, string>,
) {
  const gauge = layout === L.Gauge
  const gaugeMin = numeric(options.min ?? options.gaugeMin, 0)
  const gaugeMax = numeric(options.max ?? options.gaugeMax, 10)
  const oldTickCount = typeof options.gaugeScaleSections === "number" ? options.gaugeScaleSections : undefined
  const requestedTickCount = numeric(options.gaugeTickCount ?? oldTickCount)
  const tickCount = Math.max(1, Math.min(100, Math.round(Number.isFinite(requestedTickCount) ? requestedTickCount : 10)))
  const legacyStep = numeric(options.gaugeScaleStep, 1)
  const useLegacyStep = !Number.isFinite(requestedTickCount) && legacyStep > 0 && legacyStep !== 1
  const tickStep = useLegacyStep || gaugeMax <= gaugeMin ? legacyStep : (gaugeMax - gaugeMin) / tickCount
  const rawGaugeColors = array(options.gaugeColors).slice(0, 32)
  const gaugeSections: GaugeScaleSectionT[] = rawGaugeColors.map((item, idx) => {
    if (Array.isArray(item)) {
      return new GaugeScaleSectionT(cssColor(item[1]), numeric(item[0], (idx + 1) / Math.max(1, rawGaugeColors.length)))
    }
    const obj = record(item)
    return new GaugeScaleSectionT(
      cssColor(obj.color ?? item),
      numeric(obj.stop ?? obj.offset ?? obj.value, (idx + 1) / Math.max(1, rawGaugeColors.length)),
    )
  }).filter((sec) => sec.color !== 0)
  const pie3dLineColors = colorStops(options.pie3dLabelLineColors)
  const fallbackPie3dLineColor = cssColor(options.pie3dLabelLineColor)
  const pieInsideTotal = options.pieInsideTextType === "total"
  const pieInsideModeSentinel =
    options.pieInsideTextType === "max"
      ? "__inside_max__"
      : options.pieInsideTextType === "min"
        ? "__inside_min__"
        : undefined
  return {
    startAngle: gauge && options.gaugeStartAngle !== undefined
      ? 360 - numeric(options.gaugeStartAngle)
      : numeric((dimensional ? options.pie3dStartAngle : options.pieStartAngle) ?? options.startAngle),
    // The reference 3D pie variants keep a full circle when their end-angle field changes.
    endAngle: pie3dLayouts.includes(layout) ? NaN : gauge && options.gaugeEndAngle !== undefined
      ? 360 - numeric(options.gaugeEndAngle)
      : numeric((dimensional ? options.pie3dEndAngle : options.pieEndAngle) ?? options.endAngle),
    segmentGap: numeric(options.pieGap ?? options.pieSegmentGap ?? options.segmentGap, 0),
    pieSize: numeric(dimensional ? options.pie3dSize : options.pieSize, 100),
    pieBorderWidth: numeric(dimensional ? options.pie3dBorderWidth : options.pieBorderWidth, 0),
    pieBorderColors: colorStops((dimensional ? options.pie3dBorderColors : options.pieBorderColors)
      ?? [dimensional ? options.pie3dBorderColor ?? "#5b8ff9" : options.pieBorderColor]),
    pieShowCenterSum:
      options.pieShowCenterSum === true
      || options.pieShowCenter === true
      || options.pie3dShowCenterSum === true
      || pieInsideTotal,
    pieCenterSumLabel: label(
      options.pieCenterSumLabel
      ?? (!pieInsideTotal && pieInsideModeSentinel ? pieInsideModeSentinel : layout === L.Donut ? "总数" : ""),
    ),
    pieHighlightWidth: options.pieHighlightEnabled === false ? 0 : numeric(options.pieHighlightWidth, 0),
    pieHighlightColor: options.pieHighlightColorCustom === true ? cssColor(options.pieHighlightColor) : 0,
    pieHighlightFollowColor: options.pieHighlightFollowColor !== false,
    pieGlowColor: options.pieGlowColorCustom === true ? cssColor(options.pieGlowColor) : 0,
    pieGlowBlur: numeric(options.pieGlowBlur, 0),
    pieRingRatio: numeric(options.pieRingRatio, 100),
    pieRingRound: options.pieRingType === "round",
    pieRingBgSize: numeric(options.pieRingBackgroundSize, 30),
    pieRingBgColor: cssColor(options.pieRingBackgroundColor),
    pieDecorationShow: options.pieDecorationShow === true,
    pieDecorationType: options.pieDecorationType === "text" ? PieDecorationType.Text : PieDecorationType.Image,
    pieDecorationImageKey: chartImageKey(options.pieDecorationImageUrl, images),
    pieDecorationText: label(options.pieDecorationText),
    pieDecorationWidth: numeric(options.pieDecorationImageWidth, 60),
    pieDecorationHeight: numeric(options.pieDecorationImageHeight, 60),
    pieDecorationInnerRadius: numeric(options.pieDecorationInnerRadius, 30),
    pieDecorationOuterRadius: numeric(options.pieDecorationOuterRadius, 60),
    pieDecorationOpacity: numeric(options.pieDecorationOpacity, 100),
    pieDecorationDirection: options.pieDecorationRotationDirection === "ccw" ? RotationDirection.Ccw : RotationDirection.Cw,
    pieDecorationSpeed: numeric(options.pieDecorationRotationSpeed, 10),
    pieLabelInsideName: options.pieLabelNameInside === true,
    pieLabelInsideValue: options.pieLabelValueInside === true,
    pieLabelInsideSize: numeric(options.pieLabelNameSizeInside ?? options.pieLabelValueSizeInside, 12),
    pieLabelInsideColor: cssColor(options.pieLabelNameColorInside ?? options.pieLabelValueColorInside),
    pie3dDepth: numeric(options.pie3dDepth, 10),
    pie3dUpliftAngle: numeric(options.pie3dUpliftAngle, 45),
    pie3dUpliftHeight: numeric(options.pie3dUpliftHeight, 20),
    pie3dTilt: numeric(options.pie3dTiltAngle ?? options.pie3dUpliftAngle,
      [L.Pie3d, L.Donut3d, L.Rose3d].includes(layout) ? 45 : 26),
    pie3dInnerMultiple: numeric(options.pie3dInnerMultiple, 2),
    pie3dBackgroundColor: cssColor(options.pie3dBackgroundColor),
    pie3dLabelLineColor: fallbackPie3dLineColor,
    pie3dLabelNameMaxLen: options.pie3dLabelNameTruncate === true
      ? integer(options.pie3dLabelNameMaxLength, 10, 200)
      : 0,
    pie3dLabelLine1: numeric(options.pie3dLabelLineFirstLength, layout === L.RoseDonut3d ? 45 : 10),
    pie3dLabelLine2: numeric(options.pie3dLabelLineSecondLength, layout === L.RoseDonut3d ? 90 : 50),
    pie3dCenterDist: numeric(options.pie3dLabelCenterDistance, layout === L.Pie3d ? 73 : 50),
    pie3dLabelLineWidth: numeric(options.pie3dLabelLineWidth, 2),
    pie3dLabelLineColors: pie3dLineColors.length ? pie3dLineColors
      : fallbackPie3dLineColor ? [fallbackPie3dLineColor] : [],
    radialSelectedColor: cssColor(options.radialSelectedColor),
    radialPointEnabled: options.radialPointEnabled === true,
    radialPointRadius: numeric(options.radialPointRadius, 4),
    radarCircle: options.radarShape === "circle" || options.radarCircle === true,
    radarLevels: integer(options.radarLevels, 5, 12),
    radarCcw: options.radarClockwise === false || options.radarDirection === "ccw" || options.radarDirection === "counterClockwise",
    radarStartAngle: numeric(options.radarStartAngle, 90),
    radarOuterRadius: numeric(options.radarOuterRadius, 70),
    radarGridStyle: lineStyle(options.gridStyleX ?? options.gridStyleY ?? options.radarGridStyle ?? "dashed"),
    radarGridColor: cssColor(options.gridColorX ?? options.gridColorY ?? options.radarGridColor ?? array(options.radarGridColors)[0]),
    radarAreaColors: colorStops(options.radarAreaColors),
    radarSymbol: options.showPoints === false ? PointShape.None
      : pointShape(options.radarSymbol ?? options.radarPointShape, PointShape.EmptyCircle),
    radarSymbolSize: numeric(options.radarSymbolSize ?? options.radarPointSize, 6),
    pizzaAxisLabel: options.pizzaAxisLabel !== false,
    pizzaAxisColor: cssColor(options.pizzaAxisLineColor),
    pizzaSliceMode: options.pizzaSliceMode === true,
    pizzaAxisWidth: numeric(options.pizzaAxisLineWidth, 1),
    pizzaLabelColor: cssColor(options.pizzaAxisLabelColor),
    pizzaLabelSize: numeric(options.pizzaAxisLabelSize, 12),
    pizzaLabelOffset: numeric(options.pizzaAxisOffset, 1),
    pizzaLabelFont: chartFont(options.pizzaAxisLabelFamily),
    pizzaLabelBold: options.pizzaAxisLabelBold === true,
    pizzaLabelItalic: options.pizzaAxisLabelItalic === true,
    progressRing: options.progressShape === "ring" || options.progressRing === true,
    progressRingWidth: numeric(options.progressRingWidth, 6),
    progressBg: cssColor(options.progressBackgroundColor ?? options.progressBackground ?? options.progressBg),
    progressVertical: options.progressShape === "column",
    progressFillMode: options.progressFillShape === "bold" ? 2 : options.progressFillShape === "burst" ? 1 : 0,
    progressBurstCount: integer(options.progressBurstCount, 20, 360),
    progressBurstGap: numeric(options.progressBurstGap, 10),
    progressBurstBackground: options.progressBurstBackground === true,
    progressCorner: numeric(options.progressRadius, 0),
    progressEndImageKey: options.progressEndPointEnabled === false ? null : chartImageKey(options.progressEndPointImage, images),
    progressEndImageWidth: numeric(options.progressEndPointImageWidth, 30),
    progressEndImageHeight: numeric(options.progressEndPointImageHeight, 30),
    progressLabelPosition: options.progressLabelPosition === "follow" || options.progressLabelPosition === "outside" ? 1 : options.progressLabelPosition === "top" ? 2 : 0,
    progressLabelNumber: options.progressLabelFormat === "normal",
    gaugeSize: numeric(options.gaugeSize, 82),
    gaugeWidth: numeric(options.gaugeWidth, 8),
    gaugeFillByValue: options.gaugeFillByValue !== false,
    gaugeTicks: options.gaugeShowTicks !== false,
    gaugeTickColor: cssColor(options.gaugeTickColor),
    gaugeTickWidth: numeric(options.gaugeTickWidth, 1),
    gaugeTickLength: numeric(options.gaugeTickLength, 20),
    gaugeScaleStep: tickStep,
    gaugeShowScale: options.gaugeShowScale !== false,
    gaugeScaleFontSize: numeric(options.gaugeScaleFontSize, 12),
    gaugeScaleFontColor: cssColor(options.gaugeScaleFontColor),
    gaugeScaleOffset: numeric(options.gaugeScaleTextOffset, 15),
    gaugeScaleDecimals: integer(options.gaugeScaleDecimals, 0, 6),
    gaugeScalePercent: options.gaugeScalePercent === true,
    gaugeShowPointer: options.gaugeShowPointer !== false,
    gaugePointerLength: Math.max(
      0,
      numeric(options.gaugePointerLength, 40) +
        (Array.isArray(options.gaugePointerOffset)
          ? numeric(options.gaugePointerOffset[1] ?? options.gaugePointerOffset[0], 0)
          : numeric(options.gaugePointerOffset, 0)),
    ),
    gaugePointerWidth: numeric(options.gaugePointerLineWidth ?? options.gaugePointerWidth, 3),
    gaugePointerColor: options.gaugePointerColorType === "follow" ? 0 : cssColor(options.gaugePointerColor),
    gaugePointerRadius: numeric(options.gaugePointerRadius, 5),
    gaugePointerCapColor: options.gaugePointerColorType === "follow" ? 0
      : cssColor(options.gaugePointerCapColor, isLight ? 0x475569ff : 0xffffffff),
    gaugePointerCap: options.gaugePointerTop !== false,
    gaugeSummary: label(options.gaugeSummary),
    gaugeShowName: options.gaugeShowName !== false,
    gaugeNameColor: cssColor(options.gaugeNameColor),
    gaugeNameSize: numeric(options.gaugeNameFontSize, 12),
    gaugeNameAbove: options.gaugeNameAboveValue === true,
    gaugeNameOffset: numeric(options.gaugeNameOffset, 0),
    gaugeShowValue: options.gaugeShowValue !== false,
    gaugeValueFontSize: numeric(options.gaugeValueFontSize, 30),
    gaugeValueColor: cssColor(options.gaugeValueColor),
    gaugeValueOffset: numeric(options.gaugeValueOffset),
    gaugeValueBold: options.gaugeValueBold === true,
    gaugeSections,
    gaugeAxisShape: options.gaugeAxisShape === "round" || options.gaugeAxisShape === "jade"
      ? GaugeAxisShape.Round : GaugeAxisShape.Butt,
    gaugeGradual: options.gaugeStyle === "gradual",
    gaugePointerType: options.gaugePointerType === "image" ? GaugePointerType.Image
      : options.gaugePointerType === "line" ? GaugePointerType.Line : GaugePointerType.Normal,
    gaugePointerImageKey: chartImageKey(options.gaugePointerImageUrl, images),
    gaugeShowPercent: options.gaugeShowPercent === true,
    gaugePercentFontSize: numeric(options.gaugePercentFontSize, 18),
    waterValue: options.waterCategorySpotlight === "default" ? numeric(options.waterValue) : NaN,
    waterOutlineColor: cssColor(options.waterOutlineColor),
    waterOutlineWidth: numeric(options.waterOutlineWidth, 2),
    waterOutlineDistance: numeric(options.waterOutlineDistance, 8),
    waterGradientTop: options.waterGradient === false ? cssColor(options.waterColor, 0x1087e4ff)
      : options.waterColorGradientMode === "current" ? 0
      : cssColor(options.waterGradientTop),
    waterGradientBottom: options.waterGradient === false || options.waterColorGradientMode === "current"
      ? cssColor(options.waterColor, cssColor(options.waterGradientBottom, 0x1087e4ff))
      : cssColor(options.waterGradientBottom ?? options.waterColor),
    waterLabelColor: cssColor(options.waterLabelColor),
    waterLabelInsideColor: cssColor(options.waterLabelInsideColor),
    waterLabelFontSize: numeric(options.waterLabelFontSize, 30),
    waterAmplitude: numeric(options.waterAmplitude, 10),
    waterWavelength: numeric(options.waterWaveLength, 80),
    waterMovesLeft: options.waterDirection === "left",
    waterRect: options.waterShape === "rect",
    waterShape: options.waterShape === "rect" ? WaterShape.Rectangle
      : options.waterShape === "roundRect" ? WaterShape.RoundRect
        : options.waterShape === "triangle" ? WaterShape.Triangle
          : options.waterShape === "diamond" ? WaterShape.Diamond
            : options.waterShape === "container" ? WaterShape.Container
              : options.waterShape === "pin" ? WaterShape.Pin
                : options.waterShape === "arrow" ? WaterShape.Arrow
                  : options.waterShape === "custom" ? WaterShape.Custom : WaterShape.Circle,
    waterLabelNumber: options.waterLabelFormat === "normal",
    waterBackgroundColor: cssColor(options.waterBackgroundColor),
    waterBorderColor: cssColor(options.waterBorderColor),
    waterBorderWidth: numeric(options.waterBorderWidth ?? options.waterBorder, 2),
  } satisfies Partial<ChartStyleT>
}

function specialStyle(options: RecordValue, layout: L, isLight: boolean) {
  const polarColumns = options.variant === "polarBar"
  return {
    funnelPyramid: options.funnelShape === "pyramid",
    funnelRectangle: options.funnelShape === "rectangle",
    funnelReverse: options.funnelDirection === "top",
    funnelGap: numeric(options.funnelGap, 0),
    funnelBorderWidth: numeric(options.funnelBorderWidth, 0),
    funnelBorderColor: cssColor(options.funnelBorderColor),
    funnelBorderRadius: numeric(options.funnelBorderRadius, 0),
    funnelMargin: numeric(options.funnelMargin, 15),
    heatmapSmooth: options.heatmapSmooth === true,
    calendarAxes: options.calendarAxes === true,
    calendarStart: options.calendarCustomRange === true ? label(options.calendarStart ?? "2023-01-01") : "",
    calendarEnd: options.calendarCustomRange === true ? label(options.calendarEnd ?? "2023-12-01") : "",
    calendarShowYear: options.calendarShowYear !== false,
    calendarSeparatorColor: cssColor(options.calendarSeparatorColor, isLight ? 0xd1d5dbff : 0x444854ff),
    calendarSeparatorWidth: numeric(options.calendarSeparatorWidth, 1),
    heatLegendLength: numeric(options.heatmapLegendHeight, 100),
    heatLegendHorizontal: options.heatmapLegendOrient === "horizontal",
    heatmapCols: integer(options.heatmapCols ?? options.heatmapColumns ?? options.heatColumns, 0, 256),
    heatmapRows: integer(options.heatmapRows ?? options.heatRows, 0, 256),
    cellGap: numeric(options.cellGap ?? options.heatmapGap ?? options.colorBlockGap, 2),
    cellBorderColor: cssColor(options.cellBorderColor ?? options.heatmapBorderColor ?? options.polarHeatmapBorderColor,
      layout === L.Calendar ? 0xffffffff : 0),
    cellBorderWidth: numeric(options.cellBorderWidth ?? options.heatmapBorderWidth ?? options.polarHeatmapBorderWidth, 0),
    polarInnerRadius: numeric(options.polarInnerRadius ?? options.polarHeatmapInnerRadius, 30),
    polarOuterRadius: numeric(options.polarOuterRadius ?? options.polarHeatmapOuterRadius, 76),
    polarAngleOffset: numeric(options.polarHeatmapAngleOffset, 5),
    polarRadiusOffset: numeric(options.polarHeatmapRadiusOffset, 1),
    polarShowAngleAxis: ((polarColumns ? options.showXAxis : undefined)
      ?? options.showPolarAngleAxis ?? options.polarShowAngleAxis ?? options.polarHeatmapShowAngleAxis) !== false,
    polarShowRadiusAxis: ((polarColumns ? options.showYAxis : undefined)
      ?? options.showPolarRadiusAxis ?? options.polarShowRadiusAxis ?? options.polarHeatmapShowRadiusAxis) === true,
    waffleColumnMajor: options.waffleDirection === "column" || options.waffleColumnMajor === true,
    waffleAutoGrid: layout === L.Waffle && options.waffleAutoGrid !== false,
    waffleCornerRadius: numeric(options.waffleCornerRadius ?? options.waffleRadius, 0),
    waffleSize: numeric(options.waffleSize ?? options.waffleCellSize, 13),
    waffleItemGap: numeric(options.waffleItemGap, 20),
    treemapSpacing: numeric(options.treemapSpacing ?? options.treemapGap, 0),
    treemapBorderRadius: numeric(options.treemapBorderRadius, 0),
    treemapBorderWidth: numeric(options.treemapBorderWidth, 0),
    sankeyNodeWidth: numeric(options.nodeWidth ?? options.sankeyNodeWidth, 6),
    sankeyNodeGap: numeric(options.nodeGap ?? options.sankeyNodeGap, 8),
    sankeyLinkOpacity: numeric(options.linkOpacity, numeric(options.sankeyLinkOpacity, 0.5) * 100) / 100,
    sankeyGradient: (options.sankeyGradient ?? options.sankeyGradientLinks) === true,
    jadeInnerToOuter: (options.radialInnerToOuter ?? options.jadeInnerToOuter) !== false,
    jadeShowTrack: (options.radialShowTrack ?? options.jadeShowTrack) === true,
    jadeMaxValue: numeric(options.radialMaxValue ?? options.jadeMaxValue),
    jadeColumnWidth: numeric(options.radialColumnWidth ?? options.jadeColumnWidth, 6),
    jadeInnerRadius: numeric(options.radialInnerRadius ?? options.jadeInnerRadius ?? options.innerRadius, 19),
    jadeOuterRadius: numeric(options.radialOuterRadius ?? options.jadeOuterRadius ?? options.outerRadius, 90),
    bulletRangeColors: colorStops(options.bulletRangeColors),
    bulletActualColor: cssColor(options.bulletActualColor),
    bulletTargetColor: cssColor(options.bulletTargetColor),
    bulletActualWidth: numeric(options.bulletActualWidth, 12),
    bulletTargetWidth: numeric(options.bulletTargetWidth, 12),
    bulletTargetStroke: numeric(options.bulletTargetStroke, 2),
    bulletRangeLabels: array(options.bulletRangeLabels).slice(0, 12).map(label),
    bulletShowRangeLabels: options.bulletShowRangeLabels === true,
    bulletAxisDivisions: numeric(options.bulletAxisInterval, 0),
    bulletBandHeight: numeric(options.bulletActualOrderWidth, 80),
    bulletCalibrationSpace: numeric(options.bulletCalibrationSpace, 50),
    bulletCategoryColor: cssColor(options.bulletCategoryFontColor),
    bulletCategorySize: numeric(options.bulletCategoryFontSize, 12),
    ganttXTop: options.ganttXAxisPosition === "top",
    ganttVisibleRows: options.ganttWindowRoll === true || options.ganttShowYScroll === true
      ? Math.max(1, integer(options.ganttVisibleRows, 3, 30)) : 0,
    ganttHeight: options.ganttWidthMode === "auto" ? 0 : numeric(options.ganttHeight, 0),
    ganttCustomHeight: options.ganttWidthMode === "custom",
    ganttWindowRoll: options.ganttWindowRoll === true,
    ganttScrollX: options.ganttShowXScroll === true,
    ganttScrollY: options.ganttShowYScroll === true,
    ganttVisiblePeriods: Math.max(1, integer(options.ganttVisiblePeriods, 5, 30)),
    ganttTickOffset: numeric(options.ganttTickOffset, 0),
    sunburstRadialLabels: options.sunburstLabelRotate === "radial",
    sunburstDepth: integer(options.sunburstDepth, 6, 8),
    sunburstTangentLabels: options.sunburstLabelRotate === "tangent" || options.sunburstLabelRotate === "tangential",
    sunburstMinLabelAngle: numeric(options.sunburstMinLabelAngle, 0),
    boxWidth: numeric(options.boxWidth ?? options.barWidth, 0),
    boxBorder: numeric(options.boxBorder ?? options.boxBorderWidth, 1.5),
  } satisfies Partial<ChartStyleT>
}

function gradientStops(value: unknown): { stops: Array<{ position: number; color: number }>; angle?: number } {
  if (typeof value === "string") {
    const paint = parseCssPaint(value)
    if (paint && paint.kind !== "solid" && paint.stops.length >= 2) {
      return {
        angle: paint.kind === "linear" ? paint.angleDeg : 180,
        stops: paint.stops
          .map((s) => {
            const [r, g, b, a] = rgbaToBytes(s.rgba)
            return { position: s.position, color: (((r << 24) | (g << 16) | (b << 8) | a) >>> 0) || 0xffffff00 }
          })
          .sort((a, b) => a.position - b.position),
      }
    }
    return { stops: [] }
  }
  const gradient = record(value)
  return {
    angle: Number.isFinite(numeric(gradient.angle)) ? numeric(gradient.angle) : undefined,
    stops: array(gradient.stops ?? gradient.colors).map((item) => {
      const stop = record(item)
      return { position: numeric(stop.position), color: cssColor(stop.color, -1) }
    }).filter((item) => Number.isFinite(item.position) && item.color >= 0)
      .sort((a, b) => a.position - b.position),
  }
}

function wireSeries(options: RecordValue, names: unknown[], palette: number[], count: number, layout: L) {
  const styles = array(options.seriesStyles).map(record)
  const rawPaletteEntries = array(options.colors).length
    ? array(options.colors)
    : Array.isArray(options.color)
      ? options.color
      : typeof options.color === "string" && options.color.trim()
        ? [options.color]
        : []
  const gradients = array(options.kitBarGradients).length && ![L.Line, L.Area, L.StackedArea, L.RangeArea, L.Stream].includes(layout)
    ? array(options.kitBarGradients) : array(options.kitLineGradients)
  const area = array(options.kitAreaGradients)
  const borders = array(options.kitBarBorderColors ?? options.barBorderColors)
  const highlights = options.chartHighlightEnabled === true ? array(options.kitSeriesHighlights) : []
  const columns3d = layout === L.Columns3d || layout === L.StackedColumns3d
  const faces = array(options.bar3dFaceColors)
  const highlights3d = array(options.bar3dHighlights)
  return Array.from({ length: count }, (_, index) => {
    const authored = styles[index] ?? {}
    const defaultName = layout === L.Rain || layout === L.Pictorial || isDualAxis(layout) || pie3dLayouts.includes(layout)
      ? `值${index + 1}` : count > 1 ? `系列 ${index + 1}` : "数值"
    const series = new ChartSeriesT(label(names[index]) || defaultName,
      cssColor(authored.color, palette[index % palette.length]))
    const rawColorGrad =
      typeof authored.color === "string" && parseCssPaint(authored.color)?.kind !== "solid"
        ? authored.color
        : typeof rawPaletteEntries[index] === "string" && parseCssPaint(rawPaletteEntries[index])?.kind !== "solid"
          ? rawPaletteEntries[index]
          : undefined
    const gradient = authored.gradient ?? rawColorGrad ?? gradients[index]
    const parsedGrad = gradientStops(gradient)
    const stops = parsedGrad.stops
    if (stops.length >= 2) {
      const first = stops[0]!
      const last = stops[stops.length - 1]!
      const middle = stops.length > 2 ? stops[Math.floor(stops.length / 2)] : undefined
      series.gradientStart = first.color
      series.gradientEnd = last.color
      series.gradientAngle = parsedGrad.angle ?? numeric(record(gradient).angle, 180)
      if (middle && last.position > first.position) {
        series.gradientMid = middle.color
        series.gradientMidPos = (middle.position - first.position) / (last.position - first.position)
      }
    }
    const areaColors = array(options.areaColors)
    const customAreaEntry = areaColors[index]
    const areaStops = gradientStops(authored.areaGradient ?? customAreaEntry ?? area[index]).stops
    if (areaStops.length >= 2) {
      series.areaTopColor = areaStops[0]!.color
      series.areaBottomColor = areaStops[areaStops.length - 1]!.color
    }
    if (typeof customAreaEntry === "string" && customAreaEntry.trim()) {
      const solid = cssColor(customAreaEntry, -1)
      if (solid >= 0) {
        series.areaTopColor = solid
        series.areaBottomColor = solid
      } else {
        const matches = customAreaEntry.match(/#[\da-f]{3,8}|rgba?\([^)]*\)/gi)
        if (matches && matches.length >= 2) {
          const top = cssColor(matches[0], -1)
          const bot = cssColor(matches[matches.length - 1], -1)
          if (top >= 0) series.areaTopColor = top
          if (bot >= 0) series.areaBottomColor = bot
        }
      }
    }
    if (options.variant === "stream" && options.streamMode === "stacked") {
      series.areaTopColor = series.color
      series.areaBottomColor = cssColor(array(options.streamBottomColors)[index], series.color)
    }
    series.lineStyle = lineStyle(authored.lineStyle ?? options.lineStyle)
    if (options.seriesStyleEnabled !== false) {
      if (typeof authored.smooth === "boolean") {
        series.smoothOverride = authored.smooth ? 1 : 0
      }
      if (typeof authored.pointShape === "string" && authored.pointShape.trim()) {
        series.pointShapeOverride = pointShape(authored.pointShape)
      }
      if (Number.isFinite(numeric(authored.pointSize))) {
        series.pointSizeOverride = numeric(authored.pointSize)
      }
      if (Number.isFinite(numeric(authored.lineWidth))) {
        series.lineWidthOverride = numeric(authored.lineWidth)
      }
    }
    series.borderColor = cssColor(authored.borderColor ?? borders[index])
    if ([
      L.Columns, L.StackedColumns, L.PercentColumns, L.RangeColumns, L.Waterfall, L.DualColumns, L.DualStacked,
      L.Bars, L.StackedBars, L.PercentBars, L.RangeBars,
    ].includes(layout) && options.chartHighlightEnabled === true) {
      series.barEmphasisColor = cssColor(
        layout === L.RangeBars || layout === L.RangeColumns
          ? options.intervalEmphasisColor
          : record(highlights[index]).seriesColor,
      )
    }
    const face = record(faces[index])
    series.topColor = cssColor(authored.topColor ?? face.top)
    series.sideColor = cssColor(authored.sideColor ?? face.side)
    if (columns3d) {
      series.bar3dFrontColor = cssColor(face.front)
      series.borderColor = cssColor(face.border, series.borderColor)
      if (highlights3d[index]) {
        const highlight = record(highlights3d[index])
        series.bar3dHighlight = new Bar3dHighlightT(
          cssColor(highlight.front), cssColor(highlight.side), cssColor(highlight.top),
          cssColor(highlight.borderColor),
          highlight.borderConfigured === true ? numeric(highlight.borderWidth, 0) : NaN,
        )
      }
    }
    return series
  })
}

function styleDefaultLabels(layout: L) {
  return [L.Funnel, L.CompareFunnel, L.SymmetricFunnel, L.Pizza, L.Sunburst].includes(layout)
}

function ganttDomain(rows: ChartRowT[], options: RecordValue, style: ChartStyleT) {
  const tasks = rows.slice(0, 30).filter((row) => Number.isFinite(row.start) && Number.isFinite(row.end))
  if (!tasks.length) return []
  const first = Math.min(...tasks.map((row) => Math.min(row.start, row.end)))
  const last = Math.max(...tasks.map((row) => Math.max(row.start, row.end)))
  style.minimum = first
  style.maximum = last > first ? last : first + 1
  if (style.ganttWindowRoll || style.ganttScrollX || options.ganttPeriod !== undefined || options.ganttVisiblePeriods !== undefined) {
    const periods = new Map([
      ["hour", CalendarPeriod.Hour], ["day", CalendarPeriod.Day], ["week", CalendarPeriod.Week],
      ["month", CalendarPeriod.Month],
    ])
    style.ganttCalendarPeriod = periods.get(label(options.ganttPeriod)) ?? CalendarPeriod.Day
    return []
  }
  return array(options.ganttTicks).slice(0, 32).map(record).flatMap(tick => {
    const time = numeric(tick.time)
    return Number.isFinite(time) ? [new ChartTickT(label(tick.label), time)] : []
  })
}

function rainTimeTicks(rows: ChartRowT[], options: RecordValue) {
  const times = rows.map(row => row.x).filter(Number.isFinite)
  if (options.xAxisType !== "time" || times.length < 2) return []
  const start = Math.min(...times)
  const end = Math.max(...times)
  const span = end - start
  if (span <= 0) return []
  const minute = 60_000, hour = 60 * minute, day = 24 * hour
  const units: Record<string, number> = { minute, hour, day }
  const unit = units[String(options.xAxisTimeInterval)]
    ?? (span >= 3 * day ? day : span >= 3 * hour ? hour : minute)
  const stride = Math.max(1, Math.ceil(Math.floor(span / unit) / 18)) * unit
  const format = options.xAxisDateFormat
  const ticks: ChartTickT[] = []
  for (let time = Math.ceil(start / stride) * stride; time <= end && ticks.length < 20; time += stride) {
    const iso = new Date(time).toISOString()
    const display = format === "hour" ? iso.slice(0, 13).replace("T", " ") + ":00"
      : iso.slice(0, format === "year" ? 4 : format === "month" ? 7 : format === "day" ? 10 : 16).replace("T", " ")
    ticks.push(new ChartTickT(display, time))
  }
  return ticks
}

function bubbleTimeTicks(rows: ChartRowT[], options: RecordValue) {
  if (options.xAxisTimeInterval !== "month" && options.xAxisTimeInterval !== "year") {
    return rainTimeTicks(rows, options)
  }
  const times = rows.map(row => row.x).filter(Number.isFinite)
  if (!times.length) return []
  const first = Math.min(...times)
  const last = Math.max(...times)
  const tick = new Date(first)
  const end = new Date(last)
  tick.setUTCDate(1)
  tick.setUTCHours(0, 0, 0, 0)
  const years = options.xAxisTimeInterval === "year"
  if (years) tick.setUTCMonth(0)
  const months = (end.getUTCFullYear() - tick.getUTCFullYear()) * 12 + end.getUTCMonth() - tick.getUTCMonth()
  const step = years ? Math.max(1, Math.ceil(months / 144)) * 12 : Math.max(1, Math.ceil(months / 12))
  if (tick.getTime() < first) tick.setUTCMonth(tick.getUTCMonth() + step)
  const ticks: ChartTickT[] = []
  while (tick.getTime() <= last && ticks.length < 16) {
    ticks.push(new ChartTickT(tick.toISOString().slice(0, years ? 4 : 7), tick.getTime()))
    tick.setUTCMonth(tick.getUTCMonth() + step)
  }
  return ticks
}

/** Adapt project authoring fields to the renderer's typed binary snapshot. */
export function encodeChartSnapshot(input: ChartInput, images?: Map<string, string>): Uint8Array {
  const template = widgetNode(input.chart.kind)
  const node: SceneNode = {
    id: input.id, name: input.name, type: "widget", color: input.color,
    widget: { ...template.widget!, kind: input.chart.kind }, data: input.chart.data,
  }
  const column = columnChartType(node)
  const data = isTGroupedBar(node)
    ? bindTGroupedBar(node.data!, input.conditionContext, input.linked)
    : column
      ? bindColumnChart(node, column, input.conditionContext, input.linked)
      : bindChartInput(node, input.conditionContext, input.linked)
  const authoredOptions = record(data.chart)
  if (authoredOptions.__echartsOverlayActive === true || record(input.chart.data).__echartsOverlayActive === true) {
    const emptyStyle = new ChartStyleT()
    emptyStyle.theme = (input.theme ?? (authoredOptions.theme === "light" || record(input.chart.data).theme === "light" ? "light" : "dark")) === "light"
      ? ChartTheme.Light
      : ChartTheme.Dark
    emptyStyle.background = 0x00000000
    emptyStyle.foreground = 0x00000000
    emptyStyle.grid = 0x00000000
    emptyStyle.showX = false
    emptyStyle.showY = false
    emptyStyle.gridX = false
    emptyStyle.gridY = false
    emptyStyle.legend = false
    emptyStyle.labels = false
    emptyStyle.tooltip = false
    const emptySnapshot = new ChartSnapshotT(chartLayout(input.chart.kind, authoredOptions), [], [], [], emptyStyle, [])
    const builder = new Builder(128)
    ChartSnapshot.finishChartSnapshotBuffer(builder, emptySnapshot.pack(builder))
    return builder.asUint8Array()
  }
  const theme = input.theme ?? (authoredOptions.theme === "light" || record(input.chart.data).theme === "light" ? "light" : "dark")
  const layout = chartLayout(input.chart.kind, authoredOptions)
  const bubbleBar = layout === L.BarBubbles || layout === L.HorizontalBubbles
  const bubblePreset = bubbleBar ? starBlueBubblePreset(input.name, authoredOptions) : undefined
  const options = bubblePreset
    ? { ...starBlueBubbleOptions(authoredOptions, input.name), barBubblePreset: bubblePreset }
    : authoredOptions
  const rows = array(data.rows).filter((row) => row !== null && typeof row === "object" && !Array.isArray(row)).map(record)
  const namedSeries = array(options.seriesLabels)
  const echartsSeriesNames = array(options.series).map((item) => {
    const entry = record(item)
    return typeof entry.name === "string" && entry.name.trim() ? entry.name : undefined
  })
  const effectiveSeriesLabels = Array.from(
    { length: Math.max(namedSeries.length, echartsSeriesNames.length) },
    (_, index) => namedSeries[index] ?? echartsSeriesNames[index],
  )
  const columnNames = record(input.chart.data.chartColumnNames ?? input.chart.data.tBarColumnNames)
  const names = pie3dLayouts.includes(layout) ? effectiveSeriesLabels
    : layout === L.RangeArea ? [columnNames.value3 ?? columnNames.value ?? "实际值"]
    : Array.from(
        { length: Math.max(5, effectiveSeriesLabels.length) },
        (_, index) => {
          const override = effectiveSeriesLabels[index]
          const overrideText = typeof override === "string" ? override : typeof override === "number" ? String(override) : ""
          return overrideText.trim() ? overrideText : columnNames[index ? `value${index + 1}` : "value"]
        },
      )
  const observed = rows.slice(0, 9810).reduce((max, row) => {
    const values = array(row.streamValues)
    if (values.length) return Math.max(max, values.length)
    for (const key of Object.keys(row)) {
      if (/^value[1-9]\d*$/.test(key)) max = Math.max(max, Number(key.slice(5)))
    }
    return max
  }, 1)
  const count = layout === L.RangeArea ? 1
    : Math.round(Math.min(32, Math.max(1, numeric(options.seriesCount, Math.max(effectiveSeriesLabels.length, observed)))))
  const palette = colorPalette(options, input.color, layout)
  const series = wireSeries(options, names, palette, count, layout)
  const size = input.designSize ?? (bubblePreset
    ? bubbleCaseSize(bubblePreset)
    : [template.boxSize?.x ?? 420, template.boxSize?.y ?? 260])
  const style = styleOf(input.chart.kind, options, layout, size, theme, images, rows, input.conditionContext, input.backdropIsLight)
  // Only new presets opt in; existing projects stored already-expanded padding.
  style.horizontalContainLabels = (layout === L.StackedBars || layout === L.Bars)
    && record(input.chart.data.chart).horizontalContainLabels === true
  style.horizontalNearestTicks = layout === L.Bars && options.horizontalPreset === "gradientGroupedBar"
  style.tooltipFieldX = label(layout === L.Gantt ? columnNames.start : columnNames.x)
  style.tooltipFieldCategory = label(columnNames.name)
  style.tooltipFieldValue = label(columnNames.value)
  if (layout === L.Gantt) style.tooltipFieldEnd = label(columnNames.end)
  if (record(data).tBarRowCarousel === true) style.rowCarousel = true
  if (layout === L.RacingBars) {
    style.racingPlayRevision = integer(options.racingPlayRevision, 0, 0xffffffff)
    style.racingDelay = numeric(options.animationDelay, 1)
    style.racingShowPeriod = options.dynamicBarShowPeriod === true
  }
  // Some native charts need no field binding, but filtered rows still need their original index.
  const sourceIndices = data === node.data && Array.isArray(input.linked) ? input.linked : undefined
  const rowsForWire = sourceIndices ? rows.map((row, index) => Array.isArray(row.__chartSourceIndices) ? row
    : { ...row, __chartSourceIndices: Array(count).fill(sourceIndices[index]) }) : rows
  const encodedRows = wireRows(rowsForWire, layout, count, options, palette, images)
  const ticks = layout === L.Gantt ? ganttDomain(encodedRows, options, style)
    : layout === L.Rain ? rainTimeTicks(encodedRows, options)
    : layout === L.Bubbles && options.variant === "timeBubble" ? bubbleTimeTicks(encodedRows, options) : []
  if (input.animationEnabled === false && (layout === L.PathAnimation || layout === L.Sunburst || layout === L.Waterball
    || layout === L.RacingBars || style.categoryOptions)) {
    style.animate = false
  }
  if (bubbleBar) {
    const animated = input.animationEnabled !== false && options.animate !== false
    style.animate = animated && style.animate
    style.barBubbleAnimation = animated && options.barTextureImageUrl !== ""
      && options.barBubbleAnimation !== false && options.barTextureImageAnimation !== false
    style.barTextureAnimation = style.barBubbleAnimation && style.barTextureAnimation
    style.barTextureKey = bubbleTextureKey(options.barTextureImageUrl, bubblePreset, images) ?? style.barTextureKey
    if (bubblePreset === "violet1" || bubblePreset === "violet2") {
      style.barPanelTitle = bubblePreset === "violet1" ? "柱状图-样式4" : "柱状图-样式5"
    }
  } else if (options.showYAxisUnit === true && typeof options.yAxisUnitText === "string" && options.yAxisUnitText.trim()) {
    style.barPanelTitle = options.yAxisUnitText.trim().slice(0, 64)
  }
  const snapshot = new ChartSnapshotT(layout, encodedRows, series, palette, style, ticks)
  const builder = new Builder(1024)
  ChartSnapshot.finishChartSnapshotBuffer(builder, snapshot.pack(builder))
  return builder.asUint8Array()
}
