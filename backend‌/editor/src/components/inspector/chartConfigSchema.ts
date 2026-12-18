import type { WidgetKind } from "@/vendor/data-wind/data/editor"
import { DEFAULT_WATER_SHAPE_PATH } from "@/vendor/data-wind/data/waterballShape"

/**
 * 山海鲸式图表配置面板 schema：顶层分组 → 子标签页 → 子分组 → 字段。
 * 字段可见性由 chartSettingKeys(kind, chart) 计算的键集合驱动，
 * 因此每个图表族只会显示渲染端真正支持的配置项。
 */

export type LineStyleValue = "solid" | "dashed" | "dotted" | "dashedLine" | "dottedLine" | "dash"

export type ChartControl =
  | { kind: "toggle" }
  | { kind: "slider"; min: number; max: number; unit?: string; integer?: boolean }
  | { kind: "number"; min?: number; max?: number; step?: number | "any"; unit?: string; integer?: boolean }
  | { kind: "text"; placeholder?: string }
  | { kind: "textarea"; placeholder?: string }
  | { kind: "select"; options: readonly (readonly [string, string])[] }
  | { kind: "radio"; options: readonly (readonly [string, string])[] }
  | { kind: "color"; fallback?: string }
  | { kind: "font"; sizeKeys?: readonly string[]; colorKey?: string }
  | { kind: "fontPlain"; sizeKeys?: readonly string[] }
  | { kind: "xy"; xKey: string; yKey: string; unit?: string }
  | { kind: "image" }
  | { kind: "seriesPalette" }
  | { kind: "borderColor" }
  | { kind: "lineSeriesStyles" }

export type ChartField = {
  key: string
  label: string
  control: ChartControl
  /** 额外参与可见性判断的键（例如组合控件）。 */
  extraKeys?: readonly string[]
  /** 键不在图表配置里时的显示默认值。 */
  fallback?: number | string | boolean
  tooltip?: string
  /** 额外显示条件。 */
  when?: (chart: Record<string, unknown>) => boolean
  /** 仅在指定图表族显示。 */
  family?: (kind: WidgetKind) => boolean
}

export type ChartFieldGroup = {
  title?: string
  /** 固定标题分组不提供折叠交互。 */
  collapsible?: boolean
  fields: readonly ChartField[]
  /** 分组内至少一个字段可见才显示分组；默认按字段键判断。 */
  alwaysShow?: boolean
  openByDefault?: boolean
  /** 仅在指定图表族显示（防止共享键跨族泄漏）。 */
  family?: (kind: WidgetKind) => boolean
}

export type ChartTab = {
  title: string
  groups: readonly ChartFieldGroup[]
}

export type CustomEditorId =
  | "seriesColors"
  | "referenceLines"
  | "padding"
  | "rankingText"
  | "zoomTabs"

export type ChartSection = {
  id: string
  title: string
  tooltip?: string
  /** 分组标题行的开关（如 辅助线/缩略轴/图例/提示信息/背景设置）。 */
  toggleKey?: string
  tabs?: readonly ChartTab[]
  groups?: readonly ChartFieldGroup[]
  /** 特殊编辑器（颜色/辅助线/内边距等）。 */
  custom?: CustomEditorId
  /** 分组显示条件（缺省 = 任一字段键存在于 settingKeys）。 */
  visible?: (kind: WidgetKind, chart: Record<string, unknown>) => boolean
}

const LINE_STYLE_OPTIONS = [
  ["solid", "实线"],
  ["dashed", "虚线"],
  ["dotted", "点线"],
] as const
const GRID_STYLE_OPTIONS = [
  ["solid", "直线"],
  ["dashed", "虚线"],
] as const
const NUMBER_FORMAT_OPTIONS = [
  ["normal", "数值"],
  ["percent", "百分比"],
] as const
const FONT_OVERFLOW_OPTIONS = [
  ["truncate", "截断"],
  ["break", "换行"],
  ["ellipsis", "省略号"],
] as const
export const LABEL_ROTATE_OPTIONS = [
  ["0", "不旋转"],
  ["90", "90°"],
  ["45", "45°"],
  ["-45", "-45°"],
  ["-90", "-90°"],
] as const
export const AXIS_COUNT_UNIT_OPTIONS = [
  ["1", "不设置"],
  ["1000", "K"],
  ["10000", "万"],
  ["100000", "十万"],
  ["1000000", "百万"],
  ["10000000", "千万"],
  ["100000000", "亿"],
] as const

export const LEGEND_POSITION_OPTIONS = [
  ["left-top", "左侧偏上"],
  ["left-center", "左侧居中"],
  ["left-bottom", "左侧偏下"],
  ["right-top", "右侧偏上"],
  ["right-center", "右侧居中"],
  ["right-bottom", "右侧偏下"],
  ["top-left", "顶部偏左"],
  ["top-center", "顶部居中"],
  ["top-right", "顶部偏右"],
  ["bottom-left", "底部偏左"],
  ["bottom-center", "底部居中"],
  ["bottom-right", "底部偏右"],
] as const

export const LEGEND_MARKER_OPTIONS = [
  ["default", "默认"],
  ["circle", "圆点"],
  ["roundSquare", "圆角方形"],
  ["triangle", "三角形"],
  ["diamond", "菱形"],
  ["rect", "正方形"],
] as const

/* ------------------------------------------------------------------ */
/* 轴字段模板：X / Y / 右轴共用一套分组，键名按轴替换                      */
/* ------------------------------------------------------------------ */

export type AxisKeyMap = {
  enable: string
  axisType?: string
  line: string
  lineStyle: string
  lineColor: string
  lineWidth: string
  ticks: string
  tickColor: string
  tickWidth: string
  tickLength: string
  labels: string
  allLabels?: string
  labelOffset: string
  labelFontFamily: string
  labelFontSize: string
  labelFontSizeAlt?: string
  labelColor: string
  labelColorAlt?: string
  labelBold: string
  labelItalic: string
  labelUnderline: string
  labelStrike: string
  labelOverflow?: string
  labelMaxWidth?: string
  labelShadowColor?: string
  labelShadowBlur?: string
  labelShadowOffsetX?: string
  labelShadowOffsetY?: string
  labelRotate?: string
  name: string
  nameText: string
  nameFontFamily: string
  nameFontSize: string
  nameBold: string
  nameItalic: string
  nameUnderline: string
  nameStrike: string
  nameColor: string
  nameGap: string
  nameOffset?: string
  grid: string
  gridStyle: string
  gridDash: string
  gridColor: string
  gridWidth: string
  valueFormat?: string
  valueScale?: string
  decimals?: string
  padZeros?: string
  rangeMode?: string
  min?: string
  max?: string
  intervalMode?: string
  interval?: string
  logBase?: string
}

export const AXIS_KEY_MAPS: Record<"X" | "Y" | "Right", AxisKeyMap> = {
  X: {
    enable: "showXAxis", axisType: "xAxisType",
    line: "showAxisLineX", lineStyle: "axisLineStyleX", lineColor: "axisLineColorX", lineWidth: "axisLineWidthX",
    ticks: "showAxisTicksX", tickColor: "axisTickColorX", tickWidth: "axisTickWidthX", tickLength: "axisTickLengthX",
    labels: "showAxisLabelX", allLabels: "axisShowAllLabelsX", labelOffset: "xLabelOffset",
    labelFontFamily: "axisFontFamilyX", labelFontSize: "axisFontSizeX", labelFontSizeAlt: "xAxisFontSize",
    labelColor: "axisColorX", labelColorAlt: "xAxisColor",
    labelBold: "axisBoldX", labelItalic: "axisItalicX", labelUnderline: "axisUnderlineX", labelStrike: "axisStrikeX",
    labelOverflow: "axisLabelOverflowX", labelMaxWidth: "axisLabelMaxWidthX",
    labelShadowColor: "axisLabelShadowColorX", labelShadowBlur: "axisLabelShadowBlurX",
    labelShadowOffsetX: "axisLabelShadowOffsetX", labelShadowOffsetY: "axisLabelShadowOffsetY",
    labelRotate: "axisLabelRotateX",
    name: "showAxisNameX", nameText: "axisNameX",
    nameFontFamily: "axisNameFontFamilyX", nameFontSize: "axisNameFontSizeX",
    nameBold: "axisNameBoldX", nameItalic: "axisNameItalicX", nameUnderline: "axisNameUnderlineX", nameStrike: "axisNameStrikeX",
    nameColor: "axisNameColorX", nameGap: "axisNameGapX",
    grid: "showGridX", gridStyle: "gridStyleX", gridDash: "gridDashX", gridColor: "gridColorX", gridWidth: "gridWidthX",
    valueFormat: "axisValueFormatX", valueScale: "axisValueScaleX", decimals: "axisDecimalsX", padZeros: "axisPadZerosX",
    rangeMode: "axisRangeModeX", min: "axisMinX", max: "axisMaxX",
    intervalMode: "axisIntervalModeX", interval: "axisIntervalX", logBase: "axisLogBaseX",
  },
  Y: {
    enable: "showYAxis", axisType: "yAxisType",
    line: "showAxisLineY", lineStyle: "axisLineStyleY", lineColor: "axisLineColorY", lineWidth: "axisLineWidthY",
    ticks: "showAxisTicksY", tickColor: "axisTickColorY", tickWidth: "axisTickWidthY", tickLength: "axisTickLengthY",
    labels: "showAxisLabelY", allLabels: "axisShowAllLabelsY", labelOffset: "yLabelOffset",
    labelFontFamily: "axisFontFamilyY", labelFontSize: "axisFontSizeY", labelFontSizeAlt: "yAxisFontSize",
    labelColor: "axisColorY", labelColorAlt: "yAxisColor",
    labelBold: "axisBoldY", labelItalic: "axisItalicY", labelUnderline: "axisUnderlineY", labelStrike: "axisStrikeY",
    labelOverflow: "axisLabelOverflowY", labelMaxWidth: "axisLabelMaxWidthY",
    labelShadowColor: "axisLabelShadowColorY", labelShadowBlur: "axisLabelShadowBlurY",
    labelShadowOffsetX: "axisLabelShadowOffsetX", labelShadowOffsetY: "axisLabelShadowOffsetY",
    labelRotate: "axisLabelRotateY",
    name: "showAxisNameY", nameText: "axisNameY",
    nameFontFamily: "axisNameFontFamilyY", nameFontSize: "axisNameFontSizeY",
    nameBold: "axisNameBoldY", nameItalic: "axisNameItalicY", nameUnderline: "axisNameUnderlineY", nameStrike: "axisNameStrikeY",
    nameColor: "axisNameColorY", nameGap: "axisNameGapY", nameOffset: "axisNameOffsetY",
    grid: "showGridY", gridStyle: "gridStyleY", gridDash: "gridDashY", gridColor: "gridColorY", gridWidth: "gridWidthY",
    valueFormat: "axisValueFormatY", valueScale: "axisValueScaleY", decimals: "axisDecimalsY", padZeros: "axisPadZerosY",
    rangeMode: "axisRangeModeY", min: "axisMinY", max: "axisMaxY",
    intervalMode: "axisIntervalModeY", interval: "axisIntervalY", logBase: "axisLogBaseY",
  },
  Right: {
    enable: "showRightAxis",
    line: "showRightAxisLine", lineStyle: "rightAxisLineStyle", lineColor: "rightAxisLineColor", lineWidth: "rightAxisLineWidth",
    ticks: "showRightAxisTicks", tickColor: "rightAxisTickColor", tickWidth: "rightAxisTickWidth", tickLength: "rightAxisTickLength",
    labels: "showRightAxisLabel", labelOffset: "rightLabelOffset",
    labelFontFamily: "axisFontFamilyRight", labelFontSize: "rightAxisFontSize",
    labelColor: "rightAxisColor",
    labelBold: "axisBoldRight", labelItalic: "axisItalicRight", labelUnderline: "axisUnderlineRight", labelStrike: "axisStrikeRight",
    labelOverflow: "axisLabelOverflowRight", labelMaxWidth: "axisLabelMaxWidthRight",
    labelShadowColor: "axisLabelShadowColorRight", labelShadowBlur: "axisLabelShadowBlurRight",
    labelRotate: "rightAxisRotate",
    name: "showRightAxisName", nameText: "rightAxisName",
    nameFontFamily: "rightAxisNameFontFamily", nameFontSize: "rightAxisNameFontSize",
    nameBold: "rightAxisNameBold", nameItalic: "rightAxisNameItalic", nameUnderline: "rightAxisNameUnderline", nameStrike: "rightAxisNameStrike",
    nameColor: "rightAxisNameColor", nameGap: "rightAxisNameGap", nameOffset: "rightAxisNameOffset",
    grid: "showRightGrid", gridStyle: "rightGridStyle", gridDash: "rightGridDash", gridColor: "rightGridColor", gridWidth: "rightGridWidth",
    valueFormat: "rightAxisValueFormat", valueScale: "rightAxisValueScale", decimals: "rightAxisDecimals", padZeros: "rightAxisPadZeros",
    rangeMode: "rightAxisRangeMode", min: "rightAxisMin", max: "rightAxisMax",
    intervalMode: "rightAxisIntervalMode", interval: "rightAxisInterval", logBase: "axisLogBaseRight",
  },
}

/** 轴标签页内的一整套子分组。 */
export function axisGroups(keys: AxisKeyMap): readonly ChartFieldGroup[] {
  const isXAxis = keys.enable === "showXAxis"
  const isYAxis = keys.enable === "showYAxis"
  const axisLabel =
    isXAxis ? "X轴"
      : isYAxis ? "Y轴"
      : keys.enable === "showRightAxis" ? "右侧Y轴"
      : ""
  const enableDefault = keys.enable !== "showRightAxis"
  const lineDefault = isXAxis
  const gridDefault = isYAxis
  const isLineOn = (chart: Record<string, unknown>) =>
    lineDefault ? chart[keys.line] !== false : chart[keys.line] === true
  const isLabelsOn = (chart: Record<string, unknown>) => chart[keys.labels] !== false
  const isGridOn = (chart: Record<string, unknown>) =>
    gridDefault ? chart[keys.grid] !== false : chart[keys.grid] === true
  const isRangeCustom = (chart: Record<string, unknown>) =>
    !keys.rangeMode || chart[keys.rangeMode] === "custom"
  const valueKeys = [keys.valueFormat, keys.valueScale, keys.decimals, keys.padZeros, keys.rangeMode, keys.min, keys.max, keys.intervalMode, keys.interval, keys.logBase]
    .filter((key): key is string => Boolean(key))
  return [
    {
      fields: [
        { key: keys.enable, label: `启用${axisLabel}`, control: { kind: "toggle" }, fallback: enableDefault },
        ...(keys.axisType ? [{
          key: keys.axisType, label: "数据类型",
          control: {
            kind: "radio",
            options: isYAxis
              ? ([["category", "分类"], ["value", "数值"], ["log", "对数"]] as const)
              : ([["category", "分类"], ["value", "数值"], ["time", "时间"], ["log", "对数"]] as const),
          },
        } satisfies ChartField] : []),
      ],
    },
    {
      title: "轴线",
      fields: [
        { key: keys.line, label: "轴线", control: { kind: "toggle" }, fallback: lineDefault },
        { key: keys.lineStyle, label: "轴线类型", control: { kind: "radio", options: LINE_STYLE_OPTIONS }, fallback: "solid", when: isLineOn },
        { key: keys.lineColor, label: "轴线颜色", control: { kind: "color", fallback: "#cccccc" }, when: isLineOn },
        { key: keys.lineWidth, label: "轴线宽度", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1, when: isLineOn },
      ],
    },
    {
      title: "刻度线",
      fields: [
        { key: keys.ticks, label: "轴刻度线", control: { kind: "toggle" } },
        { key: keys.tickColor, label: "轴刻度线颜色", control: { kind: "color", fallback: "#cccccc" }, when: (chart) => chart[keys.ticks] === true },
        { key: keys.tickWidth, label: "轴刻度线宽度", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 2, when: (chart) => chart[keys.ticks] === true },
        { key: keys.tickLength, label: "轴刻度线长度", control: { kind: "number", min: 0, max: 50, step: 1, unit: "px" }, fallback: 5, when: (chart) => chart[keys.ticks] === true },
      ],
    },
    {
      title: "刻度值",
      fields: [
        { key: keys.labels, label: "轴刻度值", control: { kind: "toggle" }, fallback: true },
        ...(keys.allLabels ? [{ key: keys.allLabels, label: "显示全部刻度", control: { kind: "toggle" }, when: isLabelsOn } satisfies ChartField] : []),
        { key: keys.labelOffset, label: "距轴线位置", control: { kind: "number", min: -100, max: 200, step: 1, unit: "px" }, fallback: 10, when: isLabelsOn },
        {
          key: keys.labelFontFamily, label: "轴刻度值字体", control: { kind: "font", sizeKeys: [keys.labelFontSize, ...(keys.labelFontSizeAlt ? [keys.labelFontSizeAlt] : [])] },
          extraKeys: [keys.labelBold, keys.labelItalic, keys.labelUnderline, keys.labelStrike],
          when: isLabelsOn,
        },
        { key: keys.labelColor, label: "刻度值颜色", control: { kind: "color", fallback: "#a9b1c9" }, extraKeys: keys.labelColorAlt ? [keys.labelColorAlt] : [], when: isLabelsOn },
        ...(keys.labelOverflow ? [{ key: keys.labelOverflow, label: "字体过长策略", control: { kind: "select", options: FONT_OVERFLOW_OPTIONS }, fallback: "truncate", when: isLabelsOn } satisfies ChartField] : []),
        ...(keys.labelShadowColor ? [{
          key: keys.labelShadowColor, label: "外发光颜色", control: { kind: "color", fallback: "#ffffff" }, when: isLabelsOn,
        } satisfies ChartField] : []),
        ...(keys.labelShadowBlur ? [{ key: keys.labelShadowBlur, label: "外发光程度", control: { kind: "number", min: 0, max: 50, step: 1, unit: "px" }, fallback: 0, when: isLabelsOn } satisfies ChartField] : []),
        ...(keys.labelShadowOffsetX ? [{
          key: keys.labelShadowOffsetX, label: "外发光偏移",
          control: { kind: "xy", xKey: keys.labelShadowOffsetX, yKey: keys.labelShadowOffsetY ?? keys.labelShadowOffsetX, unit: "px" },
          extraKeys: keys.labelShadowOffsetY ? [keys.labelShadowOffsetY] : [],
          when: isLabelsOn,
        } satisfies ChartField] : []),
        ...(keys.labelRotate ? [{ key: keys.labelRotate, label: "轴刻度值旋转", control: { kind: "select", options: LABEL_ROTATE_OPTIONS }, fallback: "0", when: isLabelsOn } satisfies ChartField] : []),
        ...valueKeys.map((key) => ({
          key,
          label: key === keys.valueFormat ? "显示格式"
            : key === keys.valueScale ? "计数单位"
            : key === keys.decimals ? "小数位数"
            : key === keys.padZeros ? "小数补零"
            : key === keys.rangeMode ? "刻度值"
            : key === keys.min ? "最小刻度值"
            : key === keys.max ? "最大刻度值"
            : key === keys.intervalMode ? "间隔方式"
            : key === keys.logBase ? "对数底数"
            : "轴刻度间隔",
          control: (key === keys.valueFormat
            ? { kind: "radio", options: NUMBER_FORMAT_OPTIONS }
            : key === keys.valueScale
            ? { kind: "select", options: AXIS_COUNT_UNIT_OPTIONS }
            : key === keys.rangeMode
            ? { kind: "radio", options: [["adaptive", "自适应"], ["custom", "自定义"]] as const }
            : key === keys.intervalMode
            ? { kind: "radio", options: [["value", "数值"], ["count", "数量"]] as const }
            : key === keys.padZeros
            ? { kind: "toggle" }
            : { kind: "number", min: -100000, max: 100000, step: "any" }),
          fallback: key === keys.valueFormat ? "normal"
            : key === keys.valueScale ? "1"
            : key === keys.decimals ? 0
            : key === keys.rangeMode ? "adaptive"
            : key === keys.intervalMode ? "value"
            : 0,
          when:
            key === keys.min || key === keys.max || key === keys.intervalMode || key === keys.interval
              ? (chart: Record<string, unknown>) => isLabelsOn(chart) && isRangeCustom(chart)
              : key === keys.logBase
                ? (chart: Record<string, unknown>) =>
                    isLabelsOn(chart) && (!keys.axisType || chart[keys.axisType] === "log")
                : isLabelsOn,
        } satisfies ChartField)),
      ],
    },
    {
      title: "轴名称",
      fields: [
        { key: keys.name, label: "显示轴名称", control: { kind: "toggle" } },
        { key: keys.nameText, label: "轴名称", control: { kind: "text" }, when: (chart) => chart[keys.name] === true },
        {
          key: keys.nameFontFamily, label: "单位字体", control: { kind: "font", sizeKeys: [keys.nameFontSize] },
          extraKeys: [keys.nameFontSize, keys.nameBold, keys.nameItalic, keys.nameUnderline, keys.nameStrike],
          when: (chart) => chart[keys.name] === true,
        },
        { key: keys.nameColor, label: "轴名称颜色", control: { kind: "color", fallback: "#a9b1c9" }, when: (chart) => chart[keys.name] === true },
        { key: keys.nameGap, label: "距轴线位置", control: { kind: "number", min: -100, max: 200, step: 1, unit: "px" }, fallback: 0, when: (chart) => chart[keys.name] === true },
        ...(keys.nameOffset ? [{ key: keys.nameOffset, label: "名称偏移", control: { kind: "number", min: -100, max: 200, step: 1, unit: "px" }, fallback: 0, when: (chart: Record<string, unknown>) => chart[keys.name] === true } satisfies ChartField] : []),
      ],
    },
    {
      title: "网格线",
      fields: [
        { key: keys.grid, label: "启用网格线", control: { kind: "toggle" }, fallback: gridDefault },
        { key: keys.gridStyle, label: "线条类型", control: { kind: "radio", options: GRID_STYLE_OPTIONS }, fallback: "solid", when: isGridOn },
        { key: keys.gridDash, label: "虚线宽度", control: { kind: "number", min: 0, max: 40, step: 1, unit: "px" }, fallback: 4, when: (chart) => isGridOn(chart) && chart[keys.gridStyle] === "dashed" },
        { key: keys.gridColor, label: "线条颜色", control: { kind: "color", fallback: "#444854" }, when: isGridOn },
        { key: keys.gridWidth, label: "线条宽度", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1, when: isGridOn },
      ],
    },
  ]
}

/** 极坐标 / 雷达图轴字段组：去除直角坐标系专属的「数据类型」与「轴名称」。 */
export function polarAxisGroups(
  axis: "angle" | "radius",
  opts?: { defaultEnable?: boolean },
): readonly ChartFieldGroup[] {
  const keys = axis === "angle" ? AXIS_KEY_MAPS.X : AXIS_KEY_MAPS.Y
  const axisLabel = axis === "angle" ? "角度轴" : "径向轴"
  return axisGroups(keys)
    .filter((group) => group.title !== "轴名称" && (axis !== "angle" || (group.title !== "轴线" && group.title !== "刻度线")))
    .map((group) => ({
      ...group,
      fields: group.fields
        .filter((field) => field.key !== keys.axisType)
        .map((field) =>
          field.key === keys.enable
            ? {
                ...field,
                label: `启用${axisLabel}`,
                ...(opts?.defaultEnable !== undefined ? { fallback: opts.defaultEnable } : {}),
              }
            : field,
        ),
    }))
    .filter((group) => group.fields.length > 0)
}
/* ------------------------------------------------------------------ */

function barShapeGroups(): readonly ChartFieldGroup[] {
  const barFamily = (kind: WidgetKind) => kind.startsWith("bar") || kind === "dualAxis"
  const bar3dFamily = (kind: WidgetKind) => kind === "bar3dGrouped" || kind === "bar3dStacked"
  return [
    {
      family: barFamily,
      fields: [
        { key: "categoryVisibilityMode", label: "显示样式", control: { kind: "radio", options: [["all", "显示全部"], ["custom", "自定义"]] as const }, fallback: "all" },
        { key: "visibleCategoryCount", label: "图形数量", control: { kind: "number", min: 0, max: 9999, step: 1, unit: "个", integer: true }, fallback: 5, when: (chart) => chart.categoryVisibilityMode === "custom" },
        { key: "barWidthMode", label: "柱形宽度设置", control: { kind: "radio", options: [["auto", "自适应"], ["custom", "自定义"]] as const }, fallback: "auto" },
        { key: "barWidth", label: "柱形宽度", control: { kind: "number", min: 0, max: 400, step: 1, unit: "px" }, fallback: 8, when: (chart) => chart.barWidthMode === "custom" || (chart.barWidthMode === undefined && typeof chart.barWidth === "number" && chart.barWidth > 1) },
        { key: "zeroRemoval", label: "去除零值", control: { kind: "toggle" } },
        { key: "barShape", label: "填充形状", control: { kind: "select", options: [["bar", "普通"], ["burst", "分片"], ["triangle", "三角形"], ["invertedTriangle", "倒三角形"]] as const }, fallback: "bar" },
        { key: "barSegmentCount", label: "分段数量", control: { kind: "number", min: 2, max: 100, step: 1, unit: "个", integer: true }, fallback: 20, when: (chart) => chart.barShape === "rect" || chart.barShape === "burst" },
        { key: "barRadius", label: "图形圆角半径", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 0 },
        { key: "barBackgroundRadius", label: "底图圆角半径", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 0 },
        { key: "barBackgroundColor", label: "图形底色", control: { kind: "color", fallback: "transparent" } },
        { key: "barBackgroundFromZero", label: "底色从0开始", control: { kind: "toggle" } },
        { key: "barGroupGap", label: "柱间距离偏移量", control: { kind: "number", min: 0, max: 100, step: 1, unit: "%" }, fallback: 10 },
        { key: "barBorderWidth", label: "图形边框宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 0 },
        { key: "barBorderColorFollowShape", label: "颜色跟随图形", control: { kind: "toggle" } },
        { key: "barBackgroundBorderWidth", label: "底图边框宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 0 },
        { key: "barBorderColor", label: "边框颜色", control: { kind: "color", fallback: "#cccccc" }, when: (chart) => chart.barBorderColorFollowShape !== true },
        { key: "barBackgroundBorderColor", label: "底图边框颜色", control: { kind: "color", fallback: "#cccccc" } },
        { key: "barStackGap", label: "图形间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 0 },
        { key: "barDivider", label: "分割线", control: { kind: "toggle" } },
        { key: "barDividerColor", label: "分割线颜色", control: { kind: "color", fallback: "#444854" }, when: (chart) => chart.barDivider === true },
        { key: "barDividerWidth", label: "分割线宽度", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1, when: (chart) => chart.barDivider === true },
        { key: "barDividerPosition", label: "分割线位置", control: { kind: "radio", options: [["top", "顶部"], ["bottom", "底部"]] as const }, fallback: "top", when: (chart) => chart.barDivider === true },
      ],
    },
    {
      title: "3D 形状",
      family: bar3dFamily,
      fields: [
        { key: "bar3dShape", label: "柱体形状", control: { kind: "radio", options: [["cuboid", "立方体"], ["cylinder", "圆柱体"]] as const }, fallback: "cuboid" },
        { key: "bar3dSpacing", label: "图形间隔", control: { kind: "number", min: 0, max: 100, step: 1, unit: "%" }, fallback: 30 },
        { key: "bar3dBarGap", label: "同组柱间距", control: { kind: "number", min: 0, max: 80, step: 1, unit: "%" }, fallback: 10 },
        { key: "bar3dBaseZero", label: "基线归零", control: { kind: "toggle" }, fallback: true },
        { key: "bar3dBorderWidth", label: "边框宽度", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 0 },
        { key: "bar3dColorFollowShape", label: "颜色跟随图形", control: { kind: "toggle" } },
        { key: "bar3dUnselectedOpacity", label: "未选中透明度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "%" }, fallback: 30 },
        { key: "bar3dBackgroundFront", label: "背景正面颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "bar3dBackgroundSide", label: "背景侧面颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "bar3dBackgroundTop", label: "背景顶面颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "bar3dHighlightEnabled", label: "高亮", control: { kind: "toggle" } },
      ],
    },
  ]
}

function lineShapeGroups(): readonly ChartFieldGroup[] {
  const lineFamily = (kind: WidgetKind) =>
    ["line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked", "dualAxis", "scatter", "bubble"].includes(kind)
  const nonDual = (kind: WidgetKind) => kind !== "dualAxis"
  return [
    {
      family: lineFamily,
      fields: [
        { key: "categoryVisibilityMode", label: "显示样式", control: { kind: "radio", options: [["all", "显示全部"], ["custom", "自定义"]] as const }, fallback: "all", family: nonDual },
        { key: "visibleCategoryCount", label: "图形数量", control: { kind: "number", min: 0, max: 9999, step: 1, unit: "个", integer: true }, fallback: 5, when: (chart) => chart.categoryVisibilityMode === "custom", family: nonDual },
        { key: "zeroRemoval", label: "去除零值", control: { kind: "toggle" }, family: nonDual },
        { key: "boundaryGap", label: "两侧留白", control: { kind: "toggle" }, family: nonDual },
        { key: "lineStyle", label: "统一折线形状", control: { kind: "radio", options: LINE_STYLE_OPTIONS }, fallback: "solid" },
        { key: "smooth", label: "统一平滑线", control: { kind: "toggle" } },
        { key: "pointShape", label: "统一点形状", control: { kind: "select", options: [["circle", "圆点"], ["emptyCircle", "空心圆"], ["squareEmpty", "空心方块"], ["gradientCircle", "渐变圆"], ["diamond", "菱形"], ["none", "无"]] as const }, fallback: "circle" },
        { key: "linePointDiameter", label: "统一点大小", control: { kind: "number", min: 0, max: 120, step: 0.5, unit: "px" }, fallback: 6 },
        { key: "pointShadowBlur", label: "统一点阴影程度", control: { kind: "number", min: 0, max: 60, step: 1, unit: "px" }, fallback: 0 },
        { key: "pointShadowColor", label: "统一点阴影颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "lineWidth", label: "统一折线粗细", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 2 },
        { key: "lineShadowColor", label: "阴影颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "lineShadowBlur", label: "阴影模糊程度", control: { kind: "number", min: 0, max: 60, step: 1, unit: "px" }, fallback: 0 },
        { key: "fillOpacity", label: "填充透明度", control: { kind: "slider", min: 0, max: 100, unit: "%", integer: true }, fallback: 80, family: (kind) => kind.startsWith("area") },
        { key: "intervalColor", label: "区间带颜色", control: { kind: "color", fallback: "#b4cbeb20" }, family: nonDual },
        { key: "rangeAreaCenterValue", label: "区间中心数值", control: { kind: "toggle" }, family: nonDual },
        { key: "flowEnabled", label: "每条流光独立设置", control: { kind: "toggle" }, family: nonDual },
        { key: "flowColor", label: "流光颜色", control: { kind: "color", fallback: "#67e0ff" }, when: (chart) => chart.flowEnabled === true, family: nonDual },
        { key: "flowSpeed", label: "流光速度", control: { kind: "number", min: 0.1, max: 20, step: 0.1 }, fallback: 1, when: (chart) => chart.flowEnabled === true, family: nonDual },
        { key: "seriesStyleEnabled", label: "每条折线独立设置", control: { kind: "toggle" }, family: nonDual },
        { key: "seriesStyles", label: "系列样式", control: { kind: "lineSeriesStyles" }, when: (chart) => chart.seriesStyleEnabled === true, family: nonDual },
      ],
    },
    {
      title: "河流图",
      family: lineFamily,
      fields: [
        { key: "riverTopDown", label: "自上而下", control: { kind: "toggle" } },
        { key: "riverTop", label: "图形上方留白", control: { kind: "number", min: 0, max: 100, step: 1, unit: "%" }, fallback: 10 },
        { key: "riverBottom", label: "图形下方留白", control: { kind: "number", min: 0, max: 100, step: 1, unit: "%" }, fallback: 10 },
        { key: "riverBorder", label: "描边宽度", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 0 },
        { key: "riverBorderColor", label: "描边颜色", control: { kind: "color", fallback: "#ffffff" } },
      ],
    },
    {
      title: "连线气泡",
      family: lineFamily,
      fields: [
        { key: "showStemLines", label: "显示连线", control: { kind: "toggle" } },
        { key: "stemLineColor", label: "连线颜色", control: { kind: "color", fallback: "#b4cbeb" } },
      ],
    },
    {
      title: "散点",
      family: lineFamily,
      fields: [
        { key: "scatterShowPoints", label: "显示散点", control: { kind: "toggle" } },
        { key: "scatterStrokeWidth", label: "描边宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 2 },
        { key: "scatterStrokeColor", label: "描边颜色", control: { kind: "color", fallback: "#1890ff" } },
      ],
    },
    {
      title: "气泡",
      family: lineFamily,
      fields: [
        { key: "bubbleSizeData", label: "按数据映射大小", control: { kind: "toggle" } },
        { key: "bubbleScale", label: "气泡缩放", control: { kind: "number", min: 0, max: 200, step: 1, unit: "%" }, fallback: 100, when: (chart) => chart.bubbleSizeData !== true },
        { key: "bubbleMin", label: "最小半径", control: { kind: "number", min: 0, max: 100, step: 0.5, unit: "px" }, fallback: 4, when: (chart) => chart.bubbleSizeData === true },
        { key: "bubbleMax", label: "最大半径", control: { kind: "number", min: 0, max: 100, step: 0.5, unit: "px" }, fallback: 18, when: (chart) => chart.bubbleSizeData === true },
        { key: "bubbleStrokeWidth", label: "描边宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 2 },
        { key: "bubbleStrokeColor", label: "描边颜色", control: { kind: "color", fallback: "#1087e4" } },
      ],
    },
  ]
}

function circularShapeGroups(): readonly ChartFieldGroup[] {
  const pieFamily = (kind: WidgetKind) =>
    ["pie", "pieBasic", "pieRose", "pie3d", "donut3d", "rose3d", "roseRing3d"].includes(kind)
  return [
    {
      family: pieFamily,
      fields: [
        { key: "pieSize", label: "饼图大小", control: { kind: "slider", min: 10, max: 200, unit: "%", integer: true }, fallback: 100 },
        { key: "pie3dSize", label: "饼图大小", control: { kind: "slider", min: 10, max: 200, unit: "%", integer: true }, fallback: 75 },
        { key: "startAngle", label: "起始角度", control: { kind: "number", min: -720, max: 720, step: 1, unit: "°" }, fallback: 90 },
        { key: "endAngle", label: "结束角度", control: { kind: "number", min: -720, max: 720, step: 1, unit: "°" }, fallback: 360 },
        { key: "pie3dStartAngle", label: "起始角度", control: { kind: "number", min: -720, max: 720, step: 1, unit: "°" }, fallback: 270 },
        { key: "segmentGap", label: "扇形间距", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 0 },
        { key: "pieBorderWidth", label: "扇形边框宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 0 },
        { key: "pieBorderColor", label: "扇形边框颜色", control: { kind: "color", fallback: "#ffffff" } },
        { key: "pie3dDepth", label: "饼图厚度", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 10 },
        { key: "pie3dUpliftAngle", label: "抬起角度", control: { kind: "number", min: 10, max: 90, step: 1, unit: "°" }, fallback: 45 },
        { key: "pie3dUpliftHeight", label: "抬起高度", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 20 },
        { key: "pie3dInnerRatio", label: "圆环占比", control: { kind: "slider", min: 0, max: 90, unit: "%", integer: true }, fallback: 30 },
        { key: "pie3dBackgroundColor", label: "背景颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "pie3dBorderWidth", label: "边框宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 0 },
        { key: "pie3dBorderColor", label: "边框颜色", control: { kind: "color", fallback: "#ffffff" } },
        { key: "pie3dOptimizeMesh", label: "优化网格", control: { kind: "toggle" } },
        { key: "pie3dShowCenterSum", label: "中心显示总和", control: { kind: "toggle" } },
        { key: "pieShowCenterSum", label: "中心显示总和", control: { kind: "toggle" } },
        { key: "pieCenterSumLabel", label: "中心文本", control: { kind: "text" } },
        { key: "innerRadius", label: "内径", control: { kind: "slider", min: 0, max: 95, unit: "%", integer: true }, fallback: 52 },
        { key: "pieRingRatio", label: "环形比例", control: { kind: "slider", min: 0, max: 100, unit: "%", integer: true }, fallback: 100 },
        { key: "pieRingType", label: "环形类型", control: { kind: "select", options: [["butt", "平齐"], ["round", "圆角"]] as const }, fallback: "butt" },
        { key: "pieRingBackgroundSize", label: "背景环大小", control: { kind: "slider", min: 0, max: 100, unit: "%", integer: true }, fallback: 30 },
        { key: "pieRingBackgroundColor", label: "背景环颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "pieDecorationShow", label: "中心装饰", control: { kind: "toggle" } },
        { key: "pieDecorationType", label: "装饰类型", control: { kind: "select", options: [["image", "图片"], ["text", "文本"]] as const }, fallback: "image" },
        { key: "pieDecorationImageUrl", label: "装饰图片", control: { kind: "image" } },
        { key: "pieDecorationImageWidth", label: "装饰宽度", control: { kind: "number", min: 0, max: 500, step: 1, unit: "px" }, fallback: 60 },
        { key: "pieDecorationImageHeight", label: "装饰高度", control: { kind: "number", min: 0, max: 500, step: 1, unit: "px" }, fallback: 60 },
        { key: "pieDecorationInnerRadius", label: "装饰内径", control: { kind: "slider", min: 0, max: 95, unit: "%", integer: true }, fallback: 30 },
        { key: "pieDecorationOuterRadius", label: "装饰外径", control: { kind: "slider", min: 0, max: 95, unit: "%", integer: true }, fallback: 60 },
        { key: "pieDecorationOpacity", label: "装饰透明度", control: { kind: "slider", min: 0, max: 100, unit: "%", integer: true }, fallback: 100 },
        { key: "pieDecorationRotationDirection", label: "旋转方向", control: { kind: "select", options: [["cw", "顺时针"], ["ccw", "逆时针"]] as const }, fallback: "cw" },
        { key: "pieDecorationRotationSpeed", label: "旋转速度", control: { kind: "number", min: 0, max: 60, step: 1, unit: "秒/圈" }, fallback: 10 },
        { key: "pieHighlightEnabled", label: "高亮", control: { kind: "toggle" } },
        { key: "pieHighlightColorCustom", label: "自定义高亮", control: { kind: "toggle" } },
        { key: "pieHighlightColor", label: "高亮颜色", control: { kind: "color", fallback: "#ffffff" } },
        { key: "pieHighlightFollowColor", label: "高亮跟随图形", control: { kind: "toggle" } },
        { key: "pieHighlightWidthType", label: "高亮宽度类型", control: { kind: "select", options: [["inner", "内侧"], ["outer", "外侧"]] as const }, fallback: "inner" },
        { key: "pieHighlightWidth", label: "高亮宽度", control: { kind: "number", min: 0, max: 60, step: 1, unit: "px" }, fallback: 8 },
        { key: "pieGlowColorCustom", label: "自定义发光", control: { kind: "toggle" } },
        { key: "pieGlowColor", label: "发光颜色", control: { kind: "color", fallback: "#ffffff" } },
        { key: "pieGlowBlur", label: "发光模糊", control: { kind: "number", min: 0, max: 60, step: 1, unit: "px" }, fallback: 0 },
        { key: "pieRoseBackgroundColor", label: "玫瑰图背景色", control: { kind: "color", fallback: "transparent" } },
      ],
    },
  ]
}

function radarShapeGroups(): readonly ChartFieldGroup[] {
  const radarOnly = (kind: WidgetKind) => kind === "radar" || kind === "radarFilled"
  return [
    {
      family: radarOnly,
      fields: [
        { key: "radarShape", label: "雷达形状", control: { kind: "radio", options: [["polygon", "多边形"], ["circle", "圆形"]] as const }, fallback: "polygon" },
        { key: "radarLevels", label: "雷达层数", control: { kind: "number", min: 1, max: 12, step: 1, unit: "层", integer: true }, fallback: 5 },
        { key: "radarDirection", label: "轴方向", control: { kind: "radio", options: [["clockwise", "顺时针"], ["counterClockwise", "逆时针"]] as const }, fallback: "clockwise" },
        { key: "radarStartAngle", label: "起始角度", control: { kind: "number", min: -360, max: 360, step: 1, unit: "°" }, fallback: 90 },
        { key: "radarOuterRadius", label: "外半径", control: { kind: "slider", min: 10, max: 100, unit: "%", integer: true }, fallback: 70 },
        { key: "radarInnerRadius", label: "内半径", control: { kind: "slider", min: 0, max: 90, unit: "%", integer: true }, fallback: 0 },
        { key: "radarBackgroundColor", label: "背景颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "radarLineStyle", label: "线型", control: { kind: "radio", options: LINE_STYLE_OPTIONS }, fallback: "solid" },
        { key: "radarLineWidth", label: "线宽", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1 },
        { key: "radarSymbol", label: "标记形状", control: { kind: "select", options: [["circle", "圆点"], ["emptyCircle", "空心圆"], ["squareEmpty", "空心方块"], ["diamond", "菱形"], ["none", "无"]] as const }, fallback: "emptyCircle" },
        { key: "radarSymbolSize", label: "标记大小", control: { kind: "number", min: 0, max: 60, step: 1, unit: "px" }, fallback: 6 },
        { key: "radarAreaColors", label: "填充颜色", control: { kind: "seriesPalette" } },
        { key: "radarAngleDisplay", label: "显示角度轴", control: { kind: "toggle" } },
        { key: "radarAngleLabel", label: "角度轴标签", control: { kind: "toggle" } },
        { key: "radarAngleLabelOffset", label: "标签偏移", control: { kind: "number", min: -100, max: 200, step: 1, unit: "px" }, fallback: 10 },
        { key: "axisLabelSizeX", label: "标签字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "axisLabelColorX", label: "标签颜色", control: { kind: "color", fallback: "#a9b1c9" } },
        { key: "axisLabelShadowColorX", label: "标签发光颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "axisLabelShadowBlurX", label: "标签发光程度", control: { kind: "number", min: 0, max: 50, step: 1, unit: "px" }, fallback: 0 },
        { key: "radarRadiusDisplay", label: "显示半径轴", control: { kind: "toggle" } },
        { key: "radarRadiusLine", label: "半径轴线", control: { kind: "toggle" } },
        { key: "radarRadiusLineStyle", label: "半径轴线型", control: { kind: "radio", options: LINE_STYLE_OPTIONS }, fallback: "solid" },
        { key: "radarRadiusLineColor", label: "半径轴颜色", control: { kind: "color", fallback: "#444854" } },
        { key: "radarRadiusLineWidth", label: "半径轴线宽", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1 },
        { key: "radarRadiusTicks", label: "半径刻度", control: { kind: "toggle" } },
        { key: "radarRadiusTickColor", label: "刻度颜色", control: { kind: "color", fallback: "#444854" } },
        { key: "radarRadiusTickWidth", label: "刻度宽度", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1 },
        { key: "radarRadiusTickLength", label: "刻度长度", control: { kind: "number", min: 0, max: 50, step: 1, unit: "px" }, fallback: 5 },
        { key: "radarRadiusLabel", label: "半径标签", control: { kind: "toggle" } },
        { key: "radarRadiusLabelPosition", label: "标签位置", control: { kind: "select", options: [["outside", "外侧"], ["inside", "内侧"]] as const }, fallback: "outside" },
        { key: "radarRadiusLabelOffset", label: "标签偏移", control: { kind: "number", min: -100, max: 200, step: 1, unit: "px" }, fallback: 10 },
        { key: "axisLabelSizeY", label: "半径标签字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "axisLabelColorY", label: "半径标签颜色", control: { kind: "color", fallback: "#a9b1c9" } },
        { key: "axisLabelRotateY", label: "半径标签旋转", control: { kind: "select", options: LABEL_ROTATE_OPTIONS }, fallback: "0" },
        { key: "axisLabelShadowColorY", label: "标签发光颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "axisLabelShadowBlurY", label: "标签发光程度", control: { kind: "number", min: 0, max: 50, step: 1, unit: "px" }, fallback: 0 },
        { key: "radarRangeMode", label: "量程模式", control: { kind: "radio", options: [["adaptive", "自适应"], ["custom", "自定义"]] as const }, fallback: "adaptive" },
        { key: "radarRangeMin", label: "最小值", control: { kind: "number", min: -100000, max: 100000, step: "any" }, fallback: 0 },
        { key: "radarRangeMax", label: "最大值", control: { kind: "number", min: -100000, max: 100000, step: "any" }, fallback: 100 },
        { key: "radarRangeInterval", label: "间隔", control: { kind: "number", min: 0, max: 100000, step: "any" }, fallback: 20 },
        { key: "showGrid", label: "显示网格", control: { kind: "toggle" } },
        { key: "radarGridStyle", label: "网格线型", control: { kind: "radio", options: GRID_STYLE_OPTIONS }, fallback: "dotted" },
        { key: "radarGridDash", label: "虚线宽度", control: { kind: "number", min: 0, max: 40, step: 1, unit: "px" }, fallback: 4 },
        { key: "radarGridWidth", label: "网格线宽", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1 },
        { key: "radarGridColors", label: "网格颜色", control: { kind: "seriesPalette" } },
        { key: "radarGridFills", label: "网格填充", control: { kind: "seriesPalette" } },
        { key: "axisValueFormatY", label: "数据显示格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
        { key: "axisValueScaleY", label: "数值倍数", control: { kind: "number", min: 0.001, max: 10000, step: "any" }, fallback: 1 },
        { key: "axisDecimalsY", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0 },
        { key: "axisPadZerosY", label: "小数补零", control: { kind: "toggle" } },
        { key: "pizzaSliceMode", label: "披萨切片", control: { kind: "toggle" } },
        { key: "pizzaAxisLabel", label: "披萨轴标签", control: { kind: "toggle" } },
        { key: "pizzaAxisOffset", label: "披萨轴偏移", control: { kind: "number", min: 0, max: 100, step: 1, unit: "%" }, fallback: 10 },
        { key: "pizzaAxisLineColor", label: "披萨轴线颜色", control: { kind: "color", fallback: "#444854" } },
        { key: "pizzaAxisLineWidth", label: "披萨轴线宽", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1 },
        { key: "pizzaAxisLabelSize", label: "披萨轴字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "pizzaAxisLabelColor", label: "披萨轴颜色", control: { kind: "color", fallback: "#a9b1c9" } },
        { key: "pizzaAxisLabelFamily", label: "披萨轴字体", control: { kind: "text" } },
      ],
    },
  ]
}

function gaugeShapeGroups(): readonly ChartFieldGroup[] {
  return [
    {
      fields: [
        { key: "startAngle", label: "起始角度", control: { kind: "number", min: -720, max: 720, step: 1, unit: "°" }, fallback: 90 },
        { key: "endAngle", label: "结束角度", control: { kind: "number", min: -720, max: 720, step: 1, unit: "°" }, fallback: 360 },
        { key: "gaugeMin", label: "最小值", control: { kind: "number", min: -100000, max: 100000, step: "any" }, fallback: 0 },
        { key: "gaugeMax", label: "最大值", control: { kind: "number", min: -100000, max: 100000, step: "any" }, fallback: 100 },
        { key: "gaugeWidth", label: "仪表宽度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 8 },
        { key: "gaugeSize", label: "仪表大小", control: { kind: "slider", min: 10, max: 200, unit: "%", integer: true }, fallback: 82 },
        { key: "gaugeStyle", label: "仪表样式", control: { kind: "select", options: [["normal", "标准"], ["gradual", "渐变"]] as const }, fallback: "normal" },
        { key: "gaugeAxisShape", label: "轴形状", control: { kind: "select", options: [["normal", "标准"], ["jade", "玉环"]] as const }, fallback: "normal" },
        { key: "gaugeTickCount", label: "显示刻度数量", control: { kind: "number", min: 1, max: 100, step: 1, integer: true }, fallback: 10 },
        { key: "gaugeFillByValue", label: "按数值填充", control: { kind: "toggle" } },
        { key: "gaugeBurstWidth", label: "分段宽度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 2 },
        { key: "gaugeBurstLength", label: "分段长度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 10 },
        { key: "gaugeShowScale", label: "显示刻度", control: { kind: "toggle" } },
        { key: "gaugeScalePercent", label: "刻度百分比", control: { kind: "toggle" } },
        { key: "gaugeScaleColorFollow", label: "刻度跟随颜色", control: { kind: "toggle" } },
        { key: "gaugeScaleFontSize", label: "刻度字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "gaugeScaleFontColor", label: "刻度颜色", control: { kind: "color", fallback: "#a9b1c9" } },
        { key: "gaugeScaleTextOffset", label: "刻度偏移", control: { kind: "number", min: -100, max: 200, step: 1, unit: "px" }, fallback: 15 },
        { key: "gaugeScaleDecimals", label: "刻度小数位", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0 },
        { key: "gaugeScalePadZeros", label: "刻度补零", control: { kind: "toggle" } },
        { key: "gaugeShowTicks", label: "显示刻度线", control: { kind: "toggle" } },
        { key: "gaugeTickColor", label: "刻度线颜色", control: { kind: "color", fallback: "#707687" } },
        { key: "gaugeTickWidth", label: "刻度线宽度", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1 },
        { key: "gaugeTickLength", label: "刻度线长度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 20 },
        { key: "gaugeShowPointer", label: "显示指针", control: { kind: "toggle" } },
        { key: "gaugePointerColorType", label: "指针颜色类型", control: { kind: "radio", options: [["follow", "跟随"], ["customize", "自定义"]] as const }, fallback: "follow" },
        { key: "gaugePointerColor", label: "指针颜色", control: { kind: "color", fallback: "#1084df" } },
        { key: "gaugePointerCapColor", label: "指针端帽颜色", control: { kind: "color", fallback: "#ffffff" } },
        { key: "gaugePointerType", label: "指针类型", control: { kind: "select", options: [["normal", "标准"], ["line", "细线"], ["image", "图片"]] as const }, fallback: "normal" },
        { key: "gaugePointerImageUrl", label: "指针图片", control: { kind: "image" } },
        { key: "gaugePointerLength", label: "指针长度", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 40 },
        { key: "gaugePointerLineWidth", label: "指针线宽", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 3 },
        { key: "gaugePointerWidth", label: "指针宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 1 },
        { key: "gaugePointerRadius", label: "指针圆角", control: { kind: "number", min: 0, max: 60, step: 1, unit: "px" }, fallback: 10 },
        { key: "gaugePointerTop", label: "指针端点", control: { kind: "toggle" } },
        { key: "gaugeShowName", label: "显示名称", control: { kind: "toggle" } },
        { key: "gaugeNameCustom", label: "自定义名称", control: { kind: "toggle" } },
        { key: "gaugeName", label: "名称文本", control: { kind: "text" } },
        { key: "gaugeNameFontSize", label: "名称字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "gaugeNameColor", label: "名称颜色", control: { kind: "color", fallback: "#a9b1c9" } },
        { key: "gaugeNameOffset", label: "名称偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
        { key: "gaugeNameAboveValue", label: "名称在数值上方", control: { kind: "toggle" } },
        { key: "gaugeShowValue", label: "显示数值", control: { kind: "toggle" } },
        { key: "gaugeSummary", label: "数值汇总", control: { kind: "select", options: [["sum", "总和"], ["avg", "平均"], ["max", "最大"], ["min", "最小"], ["first", "首值"]] as const }, fallback: "sum" },
        { key: "gaugeValueFontSize", label: "数值字号", control: { kind: "number", min: 6, max: 120, step: 1, unit: "px" }, fallback: 30 },
        { key: "gaugeValueColor", label: "数值颜色", control: { kind: "color", fallback: "#ffffff" } },
        { key: "gaugeValueBold", label: "数值加粗", control: { kind: "toggle" } },
        { key: "gaugeValueOffset", label: "数值偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
        { key: "gaugeDecimals", label: "数值小数位", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 2 },
        { key: "gaugePadZeros", label: "数值补零", control: { kind: "toggle" } },
        { key: "gaugeShowPercent", label: "显示百分比", control: { kind: "toggle" } },
        { key: "gaugePercentFontSize", label: "百分比字号", control: { kind: "number", min: 6, max: 120, step: 1, unit: "px" }, fallback: 18 },
        { key: "gaugePercentColor", label: "百分比颜色", control: { kind: "color", fallback: "#ffffff" } },
        { key: "gaugePercentDecimals", label: "百分比小数位", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 2 },
        { key: "gaugePercentPadZeros", label: "百分比补零", control: { kind: "toggle" } },
        { key: "gaugeShowValuePrefix", label: "显示数值前缀", control: { kind: "toggle" } },
        { key: "gaugeValuePrefix", label: "数值前缀", control: { kind: "text" } },
        { key: "gaugeShowUnit", label: "显示单位", control: { kind: "toggle" } },
        { key: "gaugeUnit", label: "单位", control: { kind: "text" } },
      ],
    },
    {
      title: "进度环",
      fields: [
        { key: "progressShape", label: "进度形状", control: { kind: "select", options: [["line", "条形"], ["column", "柱形"], ["ring", "圆环"]] as const }, fallback: "ring" },
        { key: "progressFillShape", label: "填充形状", control: { kind: "select", options: [["normal", "普通"], ["burst", "分片"], ["bold", "加粗"]] as const }, fallback: "bold" },
        { key: "progressValue", label: "进度数值", control: { kind: "number", min: 0, max: 100000, step: "any" }, fallback: 50 },
        { key: "progressDataType", label: "数据类型", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "percent" },
        { key: "progressCategorySpotlight", label: "分类聚焦", control: { kind: "radio", options: [["default", "默认"], ["custom", "自定义"]] as const }, fallback: "default" },
        { key: "progressBackground", label: "背景颜色", control: { kind: "color", fallback: "#444854" } },
        { key: "progressRadius", label: "填充圆角半径", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 0 },
        { key: "progressRingWidth", label: "环宽度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "%" }, fallback: 6 },
        { key: "progressRingType", label: "环端点类型", control: { kind: "select", options: [["butt", "平齐"], ["round", "圆角"]] as const }, fallback: "butt" },
        { key: "progressRingSpacing", label: "环间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 0 },
        { key: "progressBurstCount", label: "分段数量", control: { kind: "number", min: 1, max: 360, step: 1, unit: "段", integer: true }, fallback: 20 },
        { key: "progressBurstGap", label: "分段间隔", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 10 },
        { key: "progressBurstBackground", label: "分段背景", control: { kind: "toggle" } },
        { key: "progressEndPointImage", label: "结束点图片", control: { kind: "image" } },
        { key: "progressEndPointImageWidth", label: "图片宽度", control: { kind: "number", min: 0, max: 300, step: 1, unit: "px" }, fallback: 16, when: (chart) => typeof chart.progressEndPointImage === "string" && chart.progressEndPointImage !== "" },
        { key: "progressEndPointImageHeight", label: "图片高度", control: { kind: "number", min: 0, max: 300, step: 1, unit: "px" }, fallback: 16, when: (chart) => typeof chart.progressEndPointImage === "string" && chart.progressEndPointImage !== "" },
        { key: "progressLabelFormat", label: "数值格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "percent" },
        { key: "progressLabelPosition", label: "文本位置", control: { kind: "select", options: [["center", "居中"], ["follow", "跟随图形"], ["top", "顶部"]] as const }, fallback: "follow" },
        { key: "progressLabelColorMode", label: "标签颜色模式", control: { kind: "toggle" } },
        { key: "progressLabelShadowColor", label: "标签阴影颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "progressLabelShadowBlur", label: "标签阴影模糊", control: { kind: "number", min: 0, max: 60, step: 1, unit: "px" }, fallback: 0 },
      ],
    },
  ]
}

function waterballShapeGroups(): readonly ChartFieldGroup[] {
  return [
    {
      fields: [
        { key: "waterValue", label: "水球数值", control: { kind: "number", min: 0, max: 100000, step: "any" }, fallback: 50 },
        { key: "waterDataType", label: "数据类型", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "percent" },
        { key: "waterCategorySpotlight", label: "分类聚焦", control: { kind: "radio", options: [["default", "默认"], ["custom", "自定义"]] as const }, fallback: "default" },
        { key: "waterColor", label: "水球颜色", control: { kind: "color", fallback: "#1087e4" } },
        { key: "waterGradient", label: "使用渐变", control: { kind: "toggle" } },
        { key: "waterGradientTop", label: "渐变顶部颜色", control: { kind: "color", fallback: "#47c5ee" } },
        { key: "waterGradientBottom", label: "渐变底部颜色", control: { kind: "color", fallback: "#1087e4" } },
        { key: "waterColorGradientMode", label: "渐变模式", control: { kind: "select", options: [["current", "跟随"], ["customize", "自定义"]] as const }, fallback: "current" },
        { key: "waterShowName", label: "显示名称", control: { kind: "toggle" } },
        { key: "waterLabelFormat", label: "数值格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "percent" },
        { key: "waterLabelDecimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 2 },
        { key: "waterLabelPadZeros", label: "小数补零", control: { kind: "toggle" } },
        { key: "waterLabelFontSize", label: "数值字号", control: { kind: "number", min: 6, max: 120, step: 1, unit: "px" }, fallback: 30 },
        { key: "waterLabelFontFamily", label: "数值字体", control: { kind: "text" } },
        { key: "waterLabelColor", label: "数值颜色", control: { kind: "color", fallback: "#ccd3e8" } },
        { key: "waterLabelInsideColor", label: "内部数值颜色", control: { kind: "color", fallback: "#13456b" } },
        { key: "waterLabelBold", label: "数值加粗", control: { kind: "toggle" } },
        { key: "waterLabelItalic", label: "数值倾斜", control: { kind: "toggle" } },
        { key: "waterLabelUnderline", label: "数值下划线", control: { kind: "toggle" } },
        { key: "waterLabelStrike", label: "数值删除线", control: { kind: "toggle" } },
        { key: "waterOutlineColor", label: "外框颜色", control: { kind: "color", fallback: "#707687ad" } },
        { key: "waterOutlineWidth", label: "外框宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 2 },
        { key: "waterOutlineDistance", label: "外框间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 8 },
        { key: "waterBackgroundColor", label: "背景颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "waterBorderColor", label: "边框颜色", control: { kind: "color", fallback: "transparent" } },
        { key: "waterBorderWidth", label: "边框宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 2 },
        { key: "waterBorder", label: "外框", control: { kind: "toggle" } },
        { key: "waterAmplitude", label: "波纹振幅", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 10 },
        { key: "waterWaveLength", label: "波纹波长", control: { kind: "number", min: 10, max: 400, step: 1, unit: "%" }, fallback: 80 },
        { key: "waterDirection", label: "流动方向", control: { kind: "select", options: [["right", "向右"], ["left", "向左"], ["none", "静止"]] as const }, fallback: "right" },
        { key: "waterShape", label: "水球形状", control: { kind: "select", options: [["circle", "圆形"], ["rect", "矩形"], ["roundRect", "圆角矩形"], ["triangle", "三角形"], ["diamond", "菱形"], ["pin", "徽章"], ["arrow", "箭头"], ["container", "无"], ["custom", "自定义"]] as const }, fallback: "circle" },
        { key: "waterShapeCustom", label: "自定义形状", control: { kind: "text", placeholder: "path://..." }, when: (c) => c.waterShape === "custom", fallback: DEFAULT_WATER_SHAPE_PATH },
      ],
    },
  ]
}

function funnelShapeGroups(): readonly ChartFieldGroup[] {
  return [
    {
      fields: [
        { key: "funnelGap", label: "漏斗间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 0 },
        { key: "funnelMargin", label: "对称边距", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 15 },
        { key: "funnelShape", label: "漏斗形状", control: { kind: "radio", options: [["funnel", "漏斗"], ["pyramid", "金字塔"]] as const }, fallback: "funnel" },
        { key: "funnelDirection", label: "方向", control: { kind: "select", options: [["bottom", "向下"], ["top", "向上"]] as const }, fallback: "bottom" },
        { key: "funnelBorderRadius", label: "边框圆角", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 10 },
        { key: "funnelBorderWidth", label: "边框宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 2 },
        { key: "funnelBorderColor", label: "边框颜色", control: { kind: "color", fallback: "#ffffff" } },
        { key: "funnelShowName", label: "显示名称", control: { kind: "toggle" } },
        { key: "funnelLabelPosition", label: "标签位置", control: { kind: "select", options: [["inside", "内部"], ["right", "右侧"]] as const }, fallback: "right" },
        { key: "funnelLabelTextRow", label: "文本行数", control: { kind: "radio", options: [["1", "单行"], ["2", "双行"]] as const }, fallback: "1" },
        { key: "funnelShowValue", label: "显示数值", control: { kind: "toggle" } },
        { key: "funnelLabelFormat", label: "数值格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
        { key: "funnelLabelDecimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 2 },
        { key: "funnelLabelPadZeros", label: "小数补零", control: { kind: "toggle" } },
        { key: "funnelLabelSize", label: "标签字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "funnelLabelColor", label: "标签颜色", control: { kind: "color", fallback: "#a9b1c9" } },
        { key: "funnelLabelUnit", label: "标签单位", control: { kind: "text" } },
        { key: "funnelLabelUnitSize", label: "单位字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "funnelLabelUnitColor", label: "单位颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      ],
    },
  ]
}

function heatShapeGroups(): readonly ChartFieldGroup[] {
  return [
    {
      fields: [
        { key: "heatmapSmooth", label: "平滑热力", control: { kind: "toggle" } },
        { key: "heatColumns", label: "列数", control: { kind: "number", min: 1, max: 256, step: 1, unit: "列", integer: true }, fallback: 10 },
        { key: "heatRows", label: "行数", control: { kind: "number", min: 1, max: 256, step: 1, unit: "行", integer: true }, fallback: 5 },
        { key: "cellGap", label: "单元格间距", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 2 },
        { key: "heatmapMin", label: "最小值", control: { kind: "number", min: -100000, max: 100000, step: "any" }, fallback: 0 },
        { key: "heatmapMax", label: "最大值", control: { kind: "number", min: -100000, max: 100000, step: "any" }, fallback: 100 },
        { key: "heatmapColors", label: "热力色带", control: { kind: "seriesPalette" } },
        { key: "polarHeatmapPalette", label: "色带", control: { kind: "seriesPalette" } },
        { key: "calendarAxes", label: "日历坐标轴", control: { kind: "toggle" } },
        { key: "polarHeatmapInnerRadius", label: "内径", control: { kind: "slider", min: 0, max: 90, unit: "%", integer: true }, fallback: 35 },
        { key: "polarHeatmapBorderColor", label: "边框颜色", control: { kind: "color", fallback: "#444854" } },
        { key: "polarHeatmapBorderWidth", label: "边框宽度", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1 },
        { key: "polarHeatmapShowAngleAxis", label: "显示角度轴", control: { kind: "toggle" } },
        { key: "polarHeatmapShowRadiusAxis", label: "显示半径轴", control: { kind: "toggle" } },
        { key: "polarHeatmapAngleOffset", label: "角度轴偏移", control: { kind: "number", min: -100, max: 200, step: 1, unit: "px" }, fallback: 5 },
        { key: "polarHeatmapRadiusOffset", label: "半径轴偏移", control: { kind: "number", min: -100, max: 200, step: 1, unit: "px" }, fallback: 1 },
        { key: "polarHeatmapAngleFontSize", label: "角度轴字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "polarHeatmapAngleFontColor", label: "角度轴颜色", control: { kind: "color", fallback: "#a9b1c9" } },
        { key: "polarHeatmapRadiusFontSize", label: "半径轴字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "polarHeatmapRadiusFontColor", label: "半径轴颜色", control: { kind: "color", fallback: "#a9b1c9" } },
        { key: "colorLumpUnit", label: "数值单位", control: { kind: "text" } },
        { key: "colorLumpUnitFontSize", label: "单位字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "colorLumpUnitColor", label: "单位颜色", control: { kind: "color", fallback: "#ffffff" } },
        { key: "heatmapLegendOrient", label: "图例方向", control: { kind: "radio", options: [["horizontal", "横向"], ["vertical", "纵向"]] as const }, fallback: "horizontal" },
        { key: "heatmapLegendOffset", label: "图例偏移", control: { kind: "xy", xKey: "heatmapLegendOffset.0", yKey: "heatmapLegendOffset.1", unit: "px" } },
        { key: "heatmapLegendFontSize", label: "图例字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
        { key: "heatmapLegendColor", label: "图例颜色", control: { kind: "color", fallback: "#a9b1c9" } },
        { key: "heatmapLegendItemGap", label: "图例间隔", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 8 },
        { key: "heatmapLegendWidth", label: "图例宽度", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 12 },
        { key: "heatmapLegendHeight", label: "图例高度", control: { kind: "number", min: 0, max: 500, step: 1, unit: "px" }, fallback: 100 },
        { key: "heatmapLegendHandleSize", label: "手柄大小", control: { kind: "number", min: 0, max: 300, step: 1, unit: "%" }, fallback: 105 },
        { key: "waffleSize", label: "格子大小", control: { kind: "number", min: 2, max: 100, step: 1, unit: "px" }, fallback: 13 },
        { key: "waffleItemGap", label: "格子间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 20 },
        { key: "waffleAutoGrid", label: "自动计算行列", control: { kind: "toggle" }, fallback: true },
        { key: "waffleSquare", label: "正方格", control: { kind: "toggle" } },
        { key: "waffleColumnMajor", label: "列优先排列", control: { kind: "toggle" } },
        { key: "waffleCornerRadius", label: "格子圆角", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 0 },
        { key: "treemapSpacing", label: "间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 0 },
        { key: "treemapBorderWidth", label: "边框宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 0 },
        { key: "treemapBorderRadius", label: "边框圆角", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 0 },
        { key: "treemapBorderFollows", label: "边框跟随颜色", control: { kind: "toggle" } },
        { key: "treemapBorderColors", label: "边框颜色", control: { kind: "seriesPalette" } },
        { key: "treemapShadowBlur", label: "阴影模糊", control: { kind: "number", min: 0, max: 60, step: 1, unit: "px" }, fallback: 0 },
        { key: "treemapShadowFollows", label: "阴影跟随颜色", control: { kind: "toggle" } },
        { key: "treemapShadowColors", label: "阴影颜色", control: { kind: "seriesPalette" } },
        { key: "treemapShadowOffset", label: "阴影偏移", control: { kind: "xy", xKey: "treemapShadowOffset.0", yKey: "treemapShadowOffset.1", unit: "px" } },
        { key: "treemapShowValue", label: "显示数值", control: { kind: "toggle" } },
      ],
    },
  ]
}

function specialShapeGroups(): readonly ChartFieldGroup[] {
  return [
    {
      fields: [
        { key: "nodeWidth", label: "节点宽度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 12 },
        { key: "nodeGap", label: "节点间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 8 },
        { key: "linkOpacity", label: "连线透明度", control: { kind: "slider", min: 0, max: 100, unit: "%", integer: true }, fallback: 50 },
        { key: "sankeyGradientLinks", label: "连线渐变", control: { kind: "toggle" } },
        { key: "boxWidth", label: "箱体宽度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "%" }, fallback: 60 },
        { key: "boxBorder", label: "箱体边框", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1.4 },
        { key: "ganttHeight", label: "行高", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 0 },
        { key: "ganttPeriod", label: "时间粒度", control: { kind: "select", options: [["hour", "小时"], ["day", "天"], ["week", "周"], ["month", "月"]] as const }, fallback: "day" },
        { key: "ganttVisiblePeriods", label: "可见周期数", control: { kind: "number", min: 1, max: 100, step: 1, unit: "个", integer: true }, fallback: 5 },
        { key: "ganttVisibleRows", label: "可见行数", control: { kind: "number", min: 1, max: 100, step: 1, unit: "行", integer: true }, fallback: 3 },
        { key: "ganttShowXScroll", label: "X向滚动条", control: { kind: "toggle" } },
        { key: "ganttShowYScroll", label: "Y向滚动条", control: { kind: "toggle" } },
        { key: "ganttXAxisPosition", label: "X轴位置", control: { kind: "radio", options: [["top", "顶部"], ["bottom", "底部"]] as const }, fallback: "top" },
        { key: "ganttWindowRoll", label: "窗口滚动", control: { kind: "toggle" } },
        { key: "ganttYTickInterval", label: "Y轴刻度间隔", control: { kind: "number", min: 1, max: 100, step: 1, unit: "个", integer: true }, fallback: 1 },
        { key: "ganttYLabelInterval", label: "Y轴标签间隔", control: { kind: "number", min: 1, max: 100, step: 1, unit: "个", integer: true }, fallback: 1 },
        { key: "pathFit", label: "路径适配", control: { kind: "select", options: [["square", "等比"], ["stretch", "拉伸"]] as const }, fallback: "square" },
        { key: "pathClosed", label: "闭合路径", control: { kind: "toggle" } },
        { key: "pathLoop", label: "循环播放", control: { kind: "toggle" } },
        { key: "pathMarker", label: "路径标记", control: { kind: "select", options: [["trail", "尾迹"], ["marker", "标记"], ["none", "无"]] as const }, fallback: "trail" },
        { key: "pathMarkerColor", label: "标记颜色", control: { kind: "color", fallback: "#e7f7ff" } },
        { key: "pathTrailLength", label: "尾迹长度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "%" }, fallback: 18 },
        { key: "pathTrailWidth", label: "尾迹宽度", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 4 },
        { key: "sunburstDepth", label: "显示层级", control: { kind: "number", min: 1, max: 8, step: 1, unit: "层", integer: true }, fallback: 6 },
        { key: "sunburstLabelRotate", label: "标签方向", control: { kind: "radio", options: [["tangential", "切向"], ["radial", "径向"]] as const }, fallback: "tangential" },
        { key: "symbolCount", label: "符号数量", control: { kind: "number", min: 1, max: 100, step: 1, unit: "个", integer: true }, fallback: 20 },
        { key: "symbolShape", label: "符号形状", control: { kind: "select", options: [["person", "人形"], ["slant", "斜四边形"], ["rect", "矩形"], ["circle", "圆形"]] as const }, fallback: "person" },
        { key: "symbolGap", label: "符号间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "%" }, fallback: 0 },
        { key: "maxItems", label: "显示条数", control: { kind: "number", min: 1, max: 100, step: 1, unit: "条", integer: true }, fallback: 5 },
        { key: "dynamicBarColorMode", label: "颜色模式", control: { kind: "radio", options: [["uniform", "统一"], ["gradient", "渐变"]] as const }, fallback: "uniform" },
        { key: "dynamicBarTopImageEnabled", label: "顶部图片", control: { kind: "toggle" } },
        { key: "dynamicBarTopImageMode", label: "图片模式", control: { kind: "radio", options: [["uniform", "统一"], ["follow", "跟随"]] as const }, fallback: "uniform" },
        { key: "dynamicBarTopImageUrl", label: "顶部图片", control: { kind: "image" } },
        { key: "dynamicBarTopImageOffsetX", label: "图片偏移 X", control: { kind: "number", min: -100, max: 100, step: 1, unit: "px" }, fallback: 0 },
        { key: "dynamicBarTopImageOffsetY", label: "图片偏移 Y", control: { kind: "number", min: -100, max: 100, step: 1, unit: "px" }, fallback: 0 },
        { key: "dynamicBarTopImageWidth", label: "图片宽度", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 16 },
        { key: "dynamicBarTopImageHeight", label: "图片高度", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 16 },
        { key: "rainBarGap", label: "雨柱间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 8 },
        { key: "waterfallTotalColor", label: "总计颜色", control: { kind: "color", fallback: "#47c5ee" } },
        { key: "waterfallWidth", label: "图形宽度", control: { kind: "number", min: 0, max: 2000, step: 1, unit: "px" }, fallback: 100 },
        { key: "waterfallCustomWidth", label: "自定义宽度", control: { kind: "toggle" } },
        { key: "histogramBinMethod", label: "分箱方式", control: { kind: "select", options: [["squareRoot", "平方根"], ["sturges", "Sturges"], ["rice", "Rice"]] as const }, fallback: "squareRoot" },
        { key: "percentDenominatorMode", label: "分母模式", control: { kind: "select", options: [["sum", "总和"], ["custom", "自定义"]] as const }, fallback: "sum" },
        { key: "percentDenominatorCustom", label: "自定义分母", control: { kind: "number", min: 0, max: 1000000, step: "any" }, fallback: 100 },
        { key: "polarInnerRadius", label: "内径", control: { kind: "slider", min: 0, max: 90, unit: "%", integer: true }, fallback: 30 },
        { key: "polarOuterRadius", label: "外径", control: { kind: "slider", min: 10, max: 100, unit: "%", integer: true }, fallback: 80 },
        { key: "roadmapXDataType", label: "X轴数据类型", control: { kind: "radio", options: [["category", "分类"], ["value", "数值"]] as const }, fallback: "value" },
        { key: "pathLabelMode", label: "标签模式", control: { kind: "radio", options: [["name", "名称"], ["value", "数值"]] as const }, fallback: "value" },
        { key: "pathNiceAxes", label: "优化坐标轴", control: { kind: "toggle" } },
        { key: "bulletAxisInterval", label: "标尺间隔", control: { kind: "number", min: 0, max: 1000, step: "any" }, fallback: 6 },
        { key: "bulletShowRangeLabels", label: "显示区间标签", control: { kind: "toggle" } },
        { key: "bulletActualColor", label: "实际值颜色", control: { kind: "color", fallback: "#276fb9" } },
        { key: "bulletTargetColor", label: "目标值颜色", control: { kind: "color", fallback: "#2598ea" } },
        { key: "bulletActualWidth", label: "实际值宽度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 4 },
        { key: "bulletTargetWidth", label: "目标值宽度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 26 },
        { key: "bulletTargetStroke", label: "目标值描边", control: { kind: "number", min: 0, max: 40, step: 0.5, unit: "px" }, fallback: 3 },
        { key: "bulletActualOrderWidth", label: "实际值排序宽度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 12 },
        { key: "bulletCalibrationSpace", label: "标尺间距", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 0 },
        { key: "bulletActualTextVisible", label: "实际值文本", control: { kind: "toggle" } },
        { key: "bulletActualFontSize", label: "实际值字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 14 },
        { key: "bulletActualFontColor", label: "实际值颜色", control: { kind: "color", fallback: "#cccccc" } },
        { key: "bulletActualUnit", label: "实际值单位", control: { kind: "text" } },
        { key: "bulletTargetTextVisible", label: "目标值文本", control: { kind: "toggle" } },
        { key: "bulletTargetFontSize", label: "目标值字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 14 },
        { key: "bulletTargetFontColor", label: "目标值颜色", control: { kind: "color", fallback: "#cccccc" } },
        { key: "bulletTargetUnit", label: "目标值单位", control: { kind: "text" } },
        { key: "bulletRangeColors", label: "区间颜色", control: { kind: "seriesPalette" } },
        { key: "bulletRangeLabels", label: "区间标签", control: { kind: "seriesPalette" } },
        { key: "intervalCapSize", label: "区间帽大小", control: { kind: "xy", xKey: "intervalCapSize.0", yKey: "intervalCapSize.1", unit: "px" } },
        { key: "intervalCapRadius", label: "区间帽圆角", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 5 },
        { key: "intervalTopColor", label: "区间帽顶部颜色", control: { kind: "color", fallback: "#ffffff" } },
        { key: "intervalBottomColor", label: "区间帽底部颜色", control: { kind: "color", fallback: "#676b70" } },
        { key: "intervalEmphasisColor", label: "区间强调颜色", control: { kind: "color", fallback: "#d87e55" } },
        { key: "intervalShowCaps", label: "显示区间帽", control: { kind: "toggle" } },
      ],
    },
  ]
}

/** 图形形状（基本形状标签页）字段：按图表族全部列出，可见性由 settingKeys 过滤。 */
export const SHAPE_GROUPS: readonly ChartFieldGroup[] = [
  ...barShapeGroups(),
  ...lineShapeGroups(),
  ...circularShapeGroups(),
  ...radarShapeGroups(),
  ...gaugeShapeGroups(),
  ...waterballShapeGroups(),
  ...funnelShapeGroups(),
  ...heatShapeGroups(),
  ...specialShapeGroups(),
]

/* ------------------------------------------------------------------ */
/* 顶部图形 / 图形纹理                                                  */
/* ------------------------------------------------------------------ */

export const BAR_TOP_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "barTopShape", label: "顶部图形", control: { kind: "toggle" } },
      { key: "barTopShapePosition", label: "开启顶部位置", control: { kind: "toggle" }, fallback: true, when: (c) => c.barTopShape === true },
      { key: "barTopShapeType", label: "图形类型", control: { kind: "radio", options: [["polygon", "多边形"], ["circle", "圆"], ["image", "图片"]] as const }, fallback: "polygon", when: (c) => c.barTopShape === true },
      { key: "barTopShapeHeight", label: "图形高度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 2, when: (c) => c.barTopShape === true && (c.barTopShapeType ?? "polygon") === "polygon" },
      { key: "barTopShapeTopWidth", label: "图形顶部宽度", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 15, when: (c) => c.barTopShape === true && (c.barTopShapeType ?? "polygon") === "polygon" },
      { key: "barTopShapeBottomWidth", label: "图形底部宽度", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 15, when: (c) => c.barTopShape === true && (c.barTopShapeType ?? "polygon") === "polygon" },
      { key: "barTopShapeRadius", label: "图形半径", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 6, when: (c) => c.barTopShape === true && c.barTopShapeType === "circle" },
      { key: "barTopShapeDistance", label: "图形间距离", control: { kind: "number", min: -50, max: 50, step: 1, unit: "px" }, fallback: 2, when: (c) => c.barTopShape === true },
      { key: "barTopShapeColorMode", label: "顶部图形颜色", control: { kind: "radio", options: [["follow", "跟随图形"], ["customize", "自定义"]] as const }, fallback: "follow", when: (c) => c.barTopShape === true && c.barTopShapeType !== "image" },
      { key: "barTopShapeColor", label: "自定义颜色", control: { kind: "color", fallback: "#ffffff" }, when: (c) => c.barTopShape === true && c.barTopShapeType !== "image" && (c.barTopShapeColorMode === "customize" || c.barTopShapeColorMode === "custom") },
      { key: "barTopShapeImageUrl", label: "选择图片", control: { kind: "image" }, when: (c) => c.barTopShape === true && c.barTopShapeType === "image" },
      { key: "barTopShapeHighlightImageUrl", label: "高亮图片", control: { kind: "image" }, when: (c) => c.barTopShape === true && c.barTopShapeType === "image" },
      { key: "barTopShapeImageWidth", label: "图片宽度", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 20, when: (c) => c.barTopShape === true && c.barTopShapeType === "image" },
      { key: "barTopShapeImageHeight", label: "图片高度", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 20, when: (c) => c.barTopShape === true && c.barTopShapeType === "image" },
      { key: "barTopShapeImageOpacity", label: "图片不透明度", control: { kind: "slider", min: 0, max: 100, unit: "%", integer: true }, fallback: 100, when: (c) => c.barTopShape === true && c.barTopShapeType === "image" },
      { key: "barTopShapeImageCommon", label: "图形设置", control: { kind: "radio", options: [["common", "共同设置"], ["single", "单独设置"]] as const }, fallback: "common", when: (c) => c.barTopShape === true && c.barTopShapeType === "image" },
    ],
  },
]

export const BAR_TEXTURE_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "barTextureImageUrl", label: "纹理图片", control: { kind: "image" } },
      { key: "barTextureImageAnimation", label: "动态纹理", control: { kind: "toggle" } },
      { key: "barTextureImageAnimationDuration", label: "动态纹理时长", control: { kind: "number", min: 0, max: 60, step: 0.5, unit: "秒" }, fallback: 5, when: (c) => c.barTextureImageAnimation === true },
    ],
  },
]

/* ------------------------------------------------------------------ */
/* 图形文本                                                             */
/* ------------------------------------------------------------------ */

export const LABEL_FORMAT_GROUPS: readonly ChartFieldGroup[] = [
  {
    title: "数据格式",
    openByDefault: true,
    fields: [
      { key: "labelFormat", label: "文本显示格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "decimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 2 },
      { key: "labelPadZeros", label: "小数补零", control: { kind: "toggle" } },
      { key: "pieLabelOutsideFormat", label: "外侧文本格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "pieLabelOutsideDecimals", label: "外侧小数位", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0 },
      { key: "pieLabelOutsidePadZeros", label: "外侧小数补零", control: { kind: "toggle" } },
      { key: "pieLabelInsideFormat", label: "内侧文本格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "pieLabelInsideDecimals", label: "内侧小数位", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0 },
      { key: "pieLabelInsidePadZeros", label: "内侧小数补零", control: { kind: "toggle" } },
      { key: "pie3dLabelFormat", label: "文本格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "pie3dLabelDecimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0 },
      { key: "pie3dLabelPadZeros", label: "小数补零", control: { kind: "toggle" } },
      { key: "pie3dLabelUnit", label: "单位", control: { kind: "text" } },
      { key: "funnelLabelFormat", label: "文本显示格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "waterLabelFormat", label: "文本显示格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "percent" },
      { key: "waterLabelDecimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 2 },
      { key: "waterLabelPadZeros", label: "小数补零", control: { kind: "toggle" } },
      { key: "gaugeDecimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 2 },
      { key: "gaugePadZeros", label: "小数补零", control: { kind: "toggle" } },
    ],
  },
]

export const LABEL_TEXT_GROUPS: readonly ChartFieldGroup[] = [
  {
    title: "文字样式",
    openByDefault: true,
    fields: [
      { key: "labelPosition", label: "文本位置", control: { kind: "radio", options: [["inside", "内部"], ["outside", "外部"], ["top-align", "顶部"]] as const }, fallback: "outside" },
      { key: "pieLabelPosition", label: "文本位置", control: { kind: "radio", options: [["inside", "内部"], ["outside", "外部"], ["top-align", "顶部"]] as const }, fallback: "outside" },
      { key: "pie3dLabelPosition", label: "文本位置", control: { kind: "radio", options: [["inside", "内部"], ["outside", "外部"]] as const }, fallback: "outside" },
      { key: "pieLabelNameOutside", label: "外侧显示名称", control: { kind: "toggle" } },
      { key: "pieLabelValueOutside", label: "外侧显示数值", control: { kind: "toggle" } },
      { key: "pieLabelNameInside", label: "内侧显示名称", control: { kind: "toggle" } },
      { key: "pieLabelValueInside", label: "内侧显示数值", control: { kind: "toggle" } },
      { key: "pie3dLabelEnabled", label: "启用标签", control: { kind: "toggle" } },
      { key: "pie3dLabelNameOutside", label: "外侧显示名称", control: { kind: "toggle" } },
      { key: "pie3dLabelValueOutside", label: "外侧显示数值", control: { kind: "toggle" } },
      { key: "pie3dLabelNameInside", label: "内侧显示名称", control: { kind: "toggle" } },
      { key: "pie3dLabelValueInside", label: "内侧显示数值", control: { kind: "toggle" } },
      { key: "pie3dLabelNewline", label: "名称数值换行", control: { kind: "toggle" } },
      { key: "pie3dLabelNameTruncate", label: "名称截断", control: { kind: "toggle" } },
      { key: "pie3dLabelNameMaxLength", label: "名称最大长度", control: { kind: "number", min: 1, max: 100, step: 1, unit: "字", integer: true }, fallback: 10 },
      { key: "pie3dLabelAutoAlign", label: "自动对齐", control: { kind: "toggle" } },
      { key: "pie3dLabelAutoLine", label: "自动换行", control: { kind: "toggle" } },
      { key: "pie3dLabelAutoVerticalDistance", label: "自动纵向间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 0 },
      { key: "pie3dLabelAutoHorizontalDistance", label: "自动横向间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 0 },
      {
        key: "labelFontFamily", label: "字体", control: { kind: "font" },
        extraKeys: ["labelSize", "labelBold", "labelItalic", "labelUnderline", "labelStrike"],
      },
      { key: "labelColorMode", label: "文字颜色", control: { kind: "radio", options: [["default", "默认"], ["follow", "跟随图形"]] as const }, fallback: "default" },
      { key: "labelColor", label: "默认颜色", control: { kind: "color", fallback: "#b7c6dc" }, extraKeys: ["labelColorMode"], when: (c) => c.labelColorMode !== true && c.labelColorMode !== "follow" },
      { key: "labelOffsetX", label: "横向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
      { key: "labelVerticalOffset", label: "纵向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0, family: (kind) => kind.startsWith("bar") || kind === "dualAxis" },
      { key: "labelOffsetY", label: "纵向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0, family: (kind) => !kind.startsWith("bar") && kind !== "dualAxis" },
      { key: "unit", label: "单位", control: { kind: "text" } },
      { key: "labelSpacing", label: "文本与图形的间距", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 10, when: (c) => c.labelPosition !== "inside" },
      { key: "hideZeroLabels", label: "隐藏零值", control: { kind: "toggle" } },
      { key: "labelAlign", label: "文本对齐", control: { kind: "radio", options: [["left", "左对齐"], ["center", "水平居中"], ["right", "右对齐"]] as const }, fallback: "left" },
      { key: "labelShowCategory", label: "显示X轴名称", control: { kind: "toggle" } },
      { key: "labelMultiline", label: "名称数值换行", control: { kind: "toggle" } },
      { key: "labelTilt", label: "倾斜角度", control: { kind: "number", min: -90, max: 90, step: 1, unit: "°" }, fallback: 0 },
      { key: "labelUnitSize", label: "单位字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "labelUnitColor", label: "单位颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      {
        key: "labelUnitFontFamily", label: "单位字体", control: { kind: "font" },
        extraKeys: ["labelUnitBold", "labelUnitItalic", "labelUnitUnderline", "labelUnitStrike"],
      },
      { key: "labelFollowDataColor", label: "颜色跟随数据", control: { kind: "toggle" } },
      { key: "pieLabelSpacing", label: "文本与图形的间距", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 10 },
      { key: "pieLabelNameSizeOutside", label: "名称字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "pieLabelNameColorOutside", label: "名称颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "pieLabelValueSizeOutside", label: "数值字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "pieLabelValueColorOutside", label: "数值颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "pieLabelUnitSizeOutside", label: "单位字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "pieLabelUnitColorOutside", label: "单位颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "pieLabelNameSizeInside", label: "名称字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "pieLabelNameColorInside", label: "名称颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "pieLabelValueSizeInside", label: "数值字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "pieLabelValueColorInside", label: "数值颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "pieLabelUnitSizeInside", label: "单位字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "pieLabelUnitColorInside", label: "单位颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "pie3dLabelFontSize", label: "数值字体大小", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 16 },
      { key: "pie3dLabelFontFamily", label: "数值字体", control: { kind: "font" } },
      { key: "pie3dLabelColor", label: "数值文字颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "pie3dLabelNameFontSize", label: "名称字体大小", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "pie3dLabelNameFontFamily", label: "名称字体", control: { kind: "font" } },
      { key: "pie3dLabelNameColor", label: "名称文字颜色", control: { kind: "color", fallback: "transparent" } },
      { key: "pie3dLabelOffsetY", label: "纵向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 10 },
      { key: "pie3dLabelCenterDistance", label: "引导线距离", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 73 },
      { key: "pie3dLabelLineWidth", label: "引导线宽度", control: { kind: "number", min: 0, max: 10, step: 0.5, unit: "px" }, fallback: 2 },
      { key: "pie3dLabelLineFirstLength", label: "引导线第一段", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 10 },
      { key: "pie3dLabelLineSecondLength", label: "引导线第二段", control: { kind: "number", min: 0, max: 300, step: 1, unit: "px" }, fallback: 50 },
      { key: "pie3dLabelLineColor", label: "引导线颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "pie3dLabelLineColors", label: "引导线跟随颜色", control: { kind: "seriesPalette" } },
      { key: "funnelLabelSize", label: "字体大小", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "funnelLabelColor", label: "文字颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "funnelLabelUnitSize", label: "单位字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "funnelLabelUnitColor", label: "单位颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "funnelLabelTextRow", label: "文本行数", control: { kind: "radio", options: [["1", "单行"], ["2", "双行"]] as const }, fallback: "1" },
      { key: "waterLabelFontSize", label: "字体大小", control: { kind: "number", min: 6, max: 120, step: 1, unit: "px" }, fallback: 30 },
      { key: "waterLabelFontFamily", label: "字体", control: { kind: "font" } },
      { key: "waterLabelColor", label: "文字颜色", control: { kind: "color", fallback: "#ccd3e8" } },
      { key: "waterLabelInsideColor", label: "内部文字颜色", control: { kind: "color", fallback: "#13456b" } },
      { key: "waterLabelBold", label: "加粗", control: { kind: "toggle" } },
      { key: "waterLabelItalic", label: "倾斜", control: { kind: "toggle" } },
      { key: "waterLabelUnderline", label: "下划线", control: { kind: "toggle" } },
      { key: "waterLabelStrike", label: "删除线", control: { kind: "toggle" } },
      { key: "gaugeValueFontSize", label: "数值字号", control: { kind: "number", min: 6, max: 120, step: 1, unit: "px" }, fallback: 30 },
      { key: "gaugeValueColor", label: "数值颜色", control: { kind: "color", fallback: "#ffffff" } },
      { key: "gaugeValueBold", label: "数值加粗", control: { kind: "toggle" } },
      { key: "gaugeValueOffset", label: "数值偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
      { key: "gaugeShowValue", label: "显示数值", control: { kind: "toggle" } },
      { key: "gaugeShowName", label: "显示名称", control: { kind: "toggle" } },
      { key: "gaugeName", label: "名称文本", control: { kind: "text" } },
      { key: "gaugeNameFontSize", label: "名称字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "gaugeNameColor", label: "名称颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "gaugeNameOffset", label: "名称偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
      { key: "showLineLabels", label: "显示折线标签", control: { kind: "toggle" } },
      { key: "lineLabelPosition", label: "文本位置", control: { kind: "radio", options: [["inside", "内部"], ["outside", "外部"], ["top-align", "顶部"]] as const }, fallback: "outside" },
      {
        key: "lineLabelFontFamily", label: "字体", control: { kind: "font" },
        extraKeys: ["lineLabelSize", "lineLabelBold", "lineLabelItalic", "lineLabelUnderline", "lineLabelStrike"],
      },
      { key: "lineLabelColorMode", label: "文字颜色", control: { kind: "radio", options: [["default", "默认"], ["follow", "跟随图形"]] as const }, fallback: "default" },
      { key: "lineLabelColor", label: "默认颜色", control: { kind: "color", fallback: "#b7c6dc" }, extraKeys: ["lineLabelColorMode", "lineLabelFollowDataColor"], when: (c) => c.lineLabelColorMode !== true && c.lineLabelColorMode !== "follow" },
      { key: "lineLabelOffsetX", label: "横向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
      { key: "lineLabelOffsetY", label: "纵向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
      { key: "lineLabelTilt", label: "倾斜角度", control: { kind: "number", min: -90, max: 90, step: 1, unit: "°" }, fallback: 0 },
      { key: "lineLabelUnit", label: "单位", control: { kind: "text" } },
      { key: "lineLabelUnitSize", label: "单位字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12 },
      { key: "lineLabelUnitColor", label: "单位颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      {
        key: "lineLabelUnitFontFamily", label: "单位字体", control: { kind: "font" },
        extraKeys: ["lineLabelUnitBold", "lineLabelUnitItalic", "lineLabelUnitUnderline", "lineLabelUnitStrike"],
      },
      { key: "lineLabelFormat", label: "文本显示格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "lineLabelDecimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0 },
      { key: "lineLabelPadZeros", label: "小数补零", control: { kind: "toggle" } },
    ],
  },
]

export const RANKING_GROUPS: readonly ChartFieldGroup[] = [
  {
    title: "排名文本",
    openByDefault: true,
    fields: [
      { key: "showRanking", label: "排名文本", control: { kind: "toggle" } },
      {
        key: "rankingFontFamily", label: "字体", control: { kind: "font" },
        extraKeys: ["rankingFontSize", "rankingBold", "rankingItalic", "rankingUnderline", "rankingStrike"],
        when: (chart) => chart.showRanking === true,
      },
      { key: "rankingDistance", label: "距图形距离", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 0, when: (chart) => chart.showRanking === true },
      { key: "rankingTemplate", label: "文本模板", control: { kind: "text", placeholder: "NO.{}" }, fallback: "NO.{}", when: (chart) => chart.showRanking === true },
      { key: "rankingDisplay", label: "显示文本", control: { kind: "select", options: [["all", "全部"], ["top", "仅前N"]] as const }, fallback: "all", when: (chart) => chart.showRanking === true },
      { key: "rankingCount", label: "排名数量", control: { kind: "number", min: 1, max: 100, step: 1, unit: "个", integer: true }, fallback: 3, when: (chart) => chart.showRanking === true && chart.rankingDisplay === "top" },
      { key: "rankingBackground", label: "文字背景", control: { kind: "radio", options: [["pattern", "图案"], ["image", "图片"]] as const }, fallback: "pattern", when: (chart) => chart.showRanking === true },
      { key: "rankingBackgroundShape", label: "背景图案类型", control: { kind: "radio", options: [["rect", "矩形"], ["arrowRect", "带箭头矩形"]] as const }, fallback: "rect", when: (chart) => chart.showRanking === true && chart.rankingBackground !== "image" },
      { key: "rankingBackgroundImage", label: "背景图片", control: { kind: "image" }, when: (chart) => chart.showRanking === true && chart.rankingBackground === "image" },
      { key: "rankingBackgroundColor", label: "文字背景颜色", control: { kind: "color", fallback: "transparent" }, when: (chart) => chart.showRanking === true },
      { key: "rankingBackgroundWidth", label: "文字背景宽度", control: { kind: "number", min: 0, max: 300, step: 1, unit: "px" }, fallback: 50, when: (chart) => chart.showRanking === true },
      { key: "rankingBackgroundHeight", label: "文字背景高度", control: { kind: "number", min: 0, max: 300, step: 1, unit: "px" }, fallback: 30, when: (chart) => chart.showRanking === true },
      { key: "rankingFormat", label: "文本格式", control: { kind: "select", options: [["template", "文本模板"], ["number", "数值"]] as const }, fallback: "template", when: (chart) => chart.showRanking === true },
      { key: "rankingOffset", label: "文本偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0, when: (chart) => chart.showRanking === true },
    ],
  },
]

/* ------------------------------------------------------------------ */
/* 缩略轴 / 图例 / 提示信息 / 展示设置                                     */
/* ------------------------------------------------------------------ */

export const ZOOM_BASIC_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "zoomHeight", label: "缩略轴高度", control: { kind: "number", min: 4, max: 100, step: 1, unit: "px" }, fallback: 16 },
      { key: "zoomBottom", label: "距底部位置", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 10 },
      { key: "zoomForeground", label: "缩略轴前景颜色", control: { kind: "color", fallback: "#2a3a4d" } },
      { key: "zoomBackground", label: "缩略轴背景颜色", control: { kind: "color", fallback: "#141923" } },
      { key: "zoomBorderColor", label: "边框颜色", control: { kind: "color", fallback: "#2e3a4b" } },
      { key: "zoomSliderHeight", label: "顶部滑块高度", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 5 },
      { key: "zoomSliderColor", label: "顶部滑块颜色", control: { kind: "color", fallback: "#3d5a80" } },
      { key: "zoomHandleSize", label: "两侧滑块大小", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 28 },
      { key: "zoomHandleColor", label: "两侧滑块颜色", control: { kind: "color", fallback: "#5b9fe9" } },
    ],
  },
]

/** 箱型图缩略轴：缩略轴样式|缩略轴滑块 两页签（缩略轴文字颜色为存储字段）。 */
export const ZOOM_BOX_STYLE_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "zoomHeight", label: "缩略轴高度", control: { kind: "number", min: 4, max: 100, step: 1, unit: "px" }, fallback: 16 },
      { key: "zoomTextColor", label: "缩略轴文字颜色", control: { kind: "color", fallback: "#a9b1c9" } },
      { key: "zoomForeground", label: "缩略轴前景颜色", control: { kind: "color", fallback: "#2a3a4d" } },
      { key: "zoomBackground", label: "缩略轴背景颜色", control: { kind: "color", fallback: "#141923" } },
    ],
  },
]

export const ZOOM_BOX_SLIDER_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "zoomHandleSize", label: "滑块大小", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 28 },
      { key: "zoomHandleColor", label: "滑块颜色", control: { kind: "color", fallback: "#5b9fe9" } },
    ],
  },
]

export const ZOOM_DATA_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "zoomDataLineWidth", label: "数据线宽", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1 },
      { key: "zoomDataLineColor", label: "数据线颜色", control: { kind: "color", fallback: "#5b9fe9" } },
      { key: "zoomDataAreaColor", label: "数据区域颜色", control: { kind: "color", fallback: "#5b9fe933" } },
      { key: "zoomSelectedLineColor", label: "选中线颜色", control: { kind: "color", fallback: "#ffd87b" } },
      { key: "zoomSelectedAreaColor", label: "选中区域颜色", control: { kind: "color", fallback: "#ffd87b33" } },
    ],
  },
]

export const BASE_LEGEND_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "legendType", label: "图例类型", control: { kind: "radio", options: [["plain", "普通"], ["page", "翻页"]] as const }, fallback: "plain" },
      {
        key: "legendPosition", label: "图例位置",
        control: { kind: "select", options: LEGEND_POSITION_OPTIONS },
        fallback: "top-right",
      },
      { key: "legendGap", label: "图例项间隔", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 20 },
      { key: "legendMaxChars", label: "最长文字数量", control: { kind: "number", min: 1, max: 500, step: 1, unit: "个", integer: true }, fallback: 100 },
      {
        key: "legendFontFamily", label: "图例文本样式", control: { kind: "font" },
        extraKeys: ["legendFontSize", "legendBold", "legendItalic", "legendUnderline", "legendStrike"],
      },
      { key: "legendColor", label: "图例颜色", control: { kind: "color", fallback: "#ffffff" } },
      { key: "legendTextMode", label: "图例文本", control: { kind: "radio", options: [["auto", "自适应"], ["custom", "自定义"]] as const }, fallback: "auto" },
      { key: "legendTextWidth", label: "文本宽度", control: { kind: "number", min: 0, max: 300, step: 1, unit: "px" }, fallback: 30, when: (c) => c.legendTextMode === "custom" },
      { key: "legendTextSpacing", label: "图例文字间距", control: { kind: "number", min: 0, max: 40, step: 1, unit: "px" }, fallback: 0 },
      { key: "legendInteractive", label: "点击图例切换", control: { kind: "toggle" } },
      { key: "legendMarker", label: "图例图形", control: { kind: "select", options: LEGEND_MARKER_OPTIONS }, fallback: "default" },
      { key: "legendMarkerSize", label: "图例图形大小", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 20 },
      { key: "legendShadowColor", label: "图例发光颜色", control: { kind: "color", fallback: "transparent" } },
      { key: "legendShadowBlur", label: "图例发光程度", control: { kind: "number", min: 0, max: 50, step: 1, unit: "px" }, fallback: 0 },
      { key: "legendShadowOffset", label: "图例发光偏移", control: { kind: "xy", xKey: "legendShadowOffset.0", yKey: "legendShadowOffset.1", unit: "px" } },
      {
        key: "legendPageFontFamily", label: "按钮文字样式", control: { kind: "font", sizeKeys: ["legendPageTextSize"] },
        extraKeys: ["legendPageTextSize", "legendPageBold", "legendPageItalic", "legendPageUnderline", "legendPageStrike"],
        when: (c) => c.legendType === "page",
      },
      { key: "legendPageTextColor", label: "按钮文字颜色", control: { kind: "color", fallback: "#a9b1c9" }, when: (c) => c.legendType === "page" },
      { key: "legendPageIconSize", label: "按钮大小", control: { kind: "number", min: 0, max: 60, step: 1, unit: "px" }, fallback: 12, when: (c) => c.legendType === "page" },
      { key: "legendPageItemGap", label: "按钮和文字间隔", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 12, when: (c) => c.legendType === "page" },
      { key: "legendPageGap", label: "图例和按钮间隔", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 12, when: (c) => c.legendType === "page" },
      { key: "legendPageIconColor", label: "翻页颜色", control: { kind: "color", fallback: "#5b9fe9" }, when: (c) => c.legendType === "page" },
      { key: "legendPageInactiveColor", label: "禁止翻页颜色", control: { kind: "color", fallback: "#444854" }, when: (c) => c.legendType === "page" },
      { key: "legendPageLeftImage", label: "左侧背景图片", control: { kind: "image" }, when: (c) => c.legendType === "page" },
      { key: "legendPageRightImage", label: "右侧背景图片", control: { kind: "image" }, when: (c) => c.legendType === "page" },
    ],
  },
]

export const LEGEND_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      ...BASE_LEGEND_GROUPS[0]!.fields,
      { key: "pieLegendValueVisible", label: "显示数值", control: { kind: "toggle" } },
      { key: "pieLegendValueFormat", label: "数值格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal", when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValueDecimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValuePadZeros", label: "小数补零", control: { kind: "toggle" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValueUnit", label: "数值单位", control: { kind: "text" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValuePadding", label: "数值间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 4, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendUnitPadding", label: "单位间距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 2, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValueFontSize", label: "数值字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValueFontColor", label: "数值颜色", control: { kind: "color", fallback: "#a9b1c9" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValueFontFamily", label: "数值字体", control: { kind: "font" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValueBold", label: "数值加粗", control: { kind: "toggle" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValueItalic", label: "数值倾斜", control: { kind: "toggle" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValueUnderline", label: "数值下划线", control: { kind: "toggle" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendValueStrike", label: "数值删除线", control: { kind: "toggle" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendUnitFontSize", label: "单位字号", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 12, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendUnitFontColor", label: "单位颜色", control: { kind: "color", fallback: "#a9b1c9" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendUnitFontFamily", label: "单位字体", control: { kind: "font" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendUnitBold", label: "单位加粗", control: { kind: "toggle" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendUnitItalic", label: "单位倾斜", control: { kind: "toggle" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendUnitUnderline", label: "单位下划线", control: { kind: "toggle" }, when: (c) => c.pieLegendValueVisible === true },
      { key: "pieLegendUnitStrike", label: "单位删除线", control: { kind: "toggle" }, when: (c) => c.pieLegendValueVisible === true },
    ],
  },
]

export const TOOLTIP_BASIC_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "tooltipBackground", label: "提示信息背景颜色", control: { kind: "color", fallback: "#4d4d4dfc" } },
      { key: "tooltipBackgroundImage", label: "提示信息背景图片", control: { kind: "image" } },
      { key: "tooltipBackgroundBlur", label: "提示信息背景模糊", control: { kind: "number", min: 0, max: 60, step: 1, unit: "px" }, fallback: 0 },
      { key: "tooltipPaddingX", label: "提示信息左右内边距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 10 },
      { key: "tooltipPaddingY", label: "提示信息上下内边距", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 5 },
      { key: "tooltipRadius", label: "提示信息圆角", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 5 },
      { key: "tooltipShowIcon", label: "显示图标", control: { kind: "toggle" } },
      { key: "tooltipPosition", label: "提示框位置", control: { kind: "radio", options: [["auto", "自动"], ["center", "居中"]] as const }, fallback: "auto" },
      { key: "tooltipAxisTrigger", label: "轴线触发", control: { kind: "toggle" } },
    ],
  },
]

export const TOOLTIP_FORMAT_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "tooltipFormat", label: "数据显示格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "tooltipComma", label: "逗号分隔", control: { kind: "toggle" } },
      { key: "tooltipDecimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0 },
      { key: "tooltipPadZeros", label: "小数补零", control: { kind: "toggle" } },
      { key: "tooltipRightFormat", label: "右轴数据显示格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "tooltipRightDecimals", label: "右轴小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0 },
    ],
  },
]

export const TOOLTIP_TEXT_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "tooltipNameColor", label: "名称颜色", control: { kind: "color", fallback: "#cccccc" } },
      { key: "tooltipNameSize", label: "名称字体大小", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 14 },
      { key: "tooltipTextColor", label: "数值颜色", control: { kind: "color", fallback: "#ffffff" } },
      { key: "tooltipFontSize", label: "数值字体大小", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 14 },
      { key: "tooltipShowTitle", label: "显示标题", control: { kind: "toggle" } },
      { key: "tooltipTitleColor", label: "标题颜色", control: { kind: "color", fallback: "#ffffff" }, when: (c) => c.tooltipShowTitle === true },
      { key: "tooltipTitleSize", label: "标题字体大小", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 16, when: (c) => c.tooltipShowTitle === true },
    ],
  },
]

export const TOOLTIP_UNIT_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "tooltipShowUnitName", label: "显示单位名称", control: { kind: "toggle" } },
      { key: "tooltipUnit", label: "y轴单位", control: { kind: "text" }, when: (c) => c.tooltipShowUnitName === true },
      { key: "tooltipRightUnit", label: "右轴单位", control: { kind: "text" }, when: (c) => c.tooltipShowUnitName === true },
      { key: "tooltipUnitColor", label: "单位颜色", control: { kind: "color", fallback: "#ffffff" }, when: (c) => c.tooltipShowUnitName === true },
      { key: "tooltipUnitSize", label: "单位大小", control: { kind: "number", min: 6, max: 72, step: 1, unit: "px" }, fallback: 16, when: (c) => c.tooltipShowUnitName === true },
    ],
  },
]

/** 折线/面积/路径图「辅助线设置」页签 */
export const TOOLTIP_GUIDE_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "tooltipShowVerticalPointer", label: "显示竖向指示器", control: { kind: "toggle" } },
      { key: "tooltipShowHorizontalPointer", label: "显示横向指示器", control: { kind: "toggle" } },
      { key: "tooltipPointerStyle", label: "指示器样式", control: { kind: "radio", options: [["dashed", "虚线"], ["solid", "实线"]] as const }, fallback: "dashed" },
      { key: "tooltipPointerColor", label: "颜色", control: { kind: "color", fallback: "#999999" } },
      { key: "tooltipPointerWidth", label: "指示器宽度", control: { kind: "number", min: 0, max: 20, step: 0.5, unit: "px" }, fallback: 1 },
      { key: "tooltipPointerLabel", label: "显示指示器数值", control: { kind: "toggle" } },
      {
        key: "tooltipPointerLabelFontFamily", label: "指示器字体", control: { kind: "font" },
        extraKeys: ["tooltipPointerLabelSize", "tooltipPointerLabelBold", "tooltipPointerLabelItalic", "tooltipPointerLabelUnderline", "tooltipPointerLabelStrike"],
      },
      { key: "tooltipPointerLabelColor", label: "指示器数值颜色", control: { kind: "color", fallback: "#ffffff" } },
      { key: "tooltipPointerLabelBackground", label: "指示器数值背景", control: { kind: "color", fallback: "#16181c" } },
    ],
  },
]

/** 柱状图/条形图/双轴图/3D柱状图「阴影指示器样式」页签 */
export const TOOLTIP_SHADOW_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "tooltipShadowColor", label: "颜色", control: { kind: "color", fallback: "#4047527e" } },
      { key: "tooltipPointerShadowBlur", label: "阴影模糊程度", control: { kind: "number", min: 0, max: 60, step: 1 }, fallback: 0 },
      { key: "tooltipPointerShadowColor", label: "阴影颜色", control: { kind: "color", fallback: "#ffffff" } },
      { key: "tooltipPointerShadowOffset", label: "阴影偏移", control: { kind: "xy", xKey: "tooltipPointerShadowOffset.0", yKey: "tooltipPointerShadowOffset.1", unit: "px" } },
    ],
  },
]

export const TOOLTIP_POINTER_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      ...TOOLTIP_GUIDE_GROUPS[0]!.fields,
      ...TOOLTIP_SHADOW_GROUPS[0]!.fields,
    ],
  },
]

/** 折线族的 折线文本 页签（lineLabel* 键，渲染端消费）。 */
export const LINE_TEXT_LINE_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "showLineLabels", label: "图形文本", control: { kind: "toggle" } },
      { key: "lineLabelFormat", label: "文本显示格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "lineLabelDecimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0 },
      { key: "lineLabelPadZeros", label: "小数补零", control: { kind: "toggle" } },
      { key: "lineLabelPosition", label: "文本位置", control: { kind: "radio", options: [["inside", "内部"], ["outside", "外部"], ["top-align", "顶部"]] as const }, fallback: "outside" },
      {
        key: "lineLabelFontFamily", label: "字体", control: { kind: "font" },
        extraKeys: ["lineLabelSize", "lineLabelBold", "lineLabelItalic", "lineLabelUnderline", "lineLabelStrike"],
      },
      { key: "lineLabelColorMode", label: "文字颜色", control: { kind: "radio", options: [["default", "默认"], ["follow", "跟随图形"]] as const }, fallback: "default" },
      { key: "lineLabelColor", label: "默认颜色", control: { kind: "color", fallback: "#b7c6dc" }, extraKeys: ["lineLabelColorMode", "lineLabelFollowDataColor"], when: (c) => c.lineLabelColorMode !== true && c.lineLabelColorMode !== "follow" },
      { key: "lineLabelFollowDataColor", label: "颜色跟随数据", control: { kind: "toggle" } },
      { key: "lineLabelTilt", label: "倾斜角度", control: { kind: "number", min: -90, max: 90, step: 1, unit: "°" }, fallback: 0 },
      { key: "lineLabelUnit", label: "单位", control: { kind: "text" } },
      {
        key: "lineLabelUnitFontFamily", label: "单位字体", control: { kind: "font" },
        extraKeys: ["lineLabelUnitSize", "lineLabelUnitBold", "lineLabelUnitItalic", "lineLabelUnitUnderline", "lineLabelUnitStrike"],
      },
      { key: "lineLabelOffsetX", label: "横向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
      { key: "lineLabelOffsetY", label: "纵向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
    ],
  },
]

/** 双轴族的 柱形文本 页签（label* 键）。 */
export const BAR_TEXT_TAB_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "showLabels", label: "图形文本", control: { kind: "toggle" } },
      { key: "labelFormat", label: "文本显示格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "decimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 2 },
      { key: "labelPadZeros", label: "小数补零", control: { kind: "toggle" } },
      { key: "labelPosition", label: "文本位置", control: { kind: "radio", options: [["inside", "内部"], ["outside", "外部"], ["top-align", "顶部"]] as const }, fallback: "outside" },
      { key: "labelSpacing", label: "文本与图形的间距", control: { kind: "number", min: 0, max: 200, step: 1, unit: "px" }, fallback: 10, when: (c) => c.labelPosition !== "inside" },
      { key: "labelVerticalOffset", label: "纵向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
      { key: "hideZeroLabels", label: "隐藏零值", control: { kind: "toggle" } },
      { key: "labelShowCategory", label: "显示X轴名称", control: { kind: "toggle" } },
      { key: "labelAlign", label: "文本对齐", control: { kind: "radio", options: [["left", "左对齐"], ["center", "水平居中"], ["right", "右对齐"]] as const }, fallback: "left" },
      {
        key: "labelFontFamily", label: "字体", control: { kind: "font" },
        extraKeys: ["labelSize", "labelBold", "labelItalic", "labelUnderline", "labelStrike"],
      },
      { key: "labelColorMode", label: "文字颜色", control: { kind: "radio", options: [["default", "默认"], ["follow", "跟随图形"]] as const }, fallback: "default" },
      { key: "labelColor", label: "默认颜色", control: { kind: "color", fallback: "#b7c6dc" }, extraKeys: ["labelColorMode"], when: (c) => c.labelColorMode !== true && c.labelColorMode !== "follow" },
      { key: "labelTilt", label: "倾斜角度", control: { kind: "number", min: -90, max: 90, step: 1, unit: "°" }, fallback: 0 },
      { key: "unit", label: "单位", control: { kind: "text" } },
      {
        key: "labelUnitFontFamily", label: "单位字体", control: { kind: "font", sizeKeys: ["labelUnitSize"] },
        extraKeys: ["labelUnitSize", "labelUnitBold", "labelUnitItalic", "labelUnitUnderline", "labelUnitStrike"],
      },
      { key: "labelUnitColor", label: "单位颜色", control: { kind: "color", fallback: "#a9b1c9" } },
    ],
  },
]

/** 折线族的 右轴折线文本 页签（存储字段，渲染端暂未消费）。 */
export const LINE_TEXT_RIGHT_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "lineLabelRightFormat", label: "文本显示格式", control: { kind: "radio", options: NUMBER_FORMAT_OPTIONS }, fallback: "normal" },
      { key: "lineLabelRightDecimals", label: "小数位数", control: { kind: "number", min: 0, max: 6, step: 1, unit: "位", integer: true }, fallback: 0 },
      { key: "lineLabelRightPadZeros", label: "小数补零", control: { kind: "toggle" } },
      { key: "lineLabelRightPosition", label: "文本位置", control: { kind: "radio", options: [["inside", "内部"], ["outside", "外部"], ["top-align", "顶部"]] as const }, fallback: "outside" },
      {
        key: "lineLabelRightFontFamily", label: "字体", control: { kind: "font" },
        extraKeys: ["lineLabelRightSize", "lineLabelRightBold", "lineLabelRightItalic", "lineLabelRightUnderline", "lineLabelRightStrike"],
      },
      { key: "lineLabelRightColorMode", label: "文字颜色", control: { kind: "radio", options: [["default", "默认"], ["follow", "跟随图形"]] as const }, fallback: "default" },
      { key: "lineLabelRightColor", label: "默认颜色", control: { kind: "color", fallback: "#b7c6dc" }, extraKeys: ["lineLabelRightColorMode"], when: (c) => c.lineLabelRightColorMode !== true && c.lineLabelRightColorMode !== "follow" },
      { key: "lineLabelRightTilt", label: "倾斜角度", control: { kind: "number", min: -90, max: 90, step: 1, unit: "°" }, fallback: 0 },
      { key: "lineLabelRightUnit", label: "单位", control: { kind: "text" } },
      {
        key: "lineLabelRightUnitFontFamily", label: "单位字体", control: { kind: "font" },
        extraKeys: ["lineLabelRightUnitSize", "lineLabelRightUnitBold", "lineLabelRightUnitItalic", "lineLabelRightUnitUnderline", "lineLabelRightUnitStrike"],
      },
      { key: "lineLabelRightOffsetX", label: "横向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
      { key: "lineLabelRightOffsetY", label: "纵向偏移", control: { kind: "number", min: -200, max: 200, step: 1, unit: "px" }, fallback: 0 },
    ],
  },
]

export const ANIMATION_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "playAnimation", label: "播放动画", control: { kind: "toggle" } },
      { key: "triggerDataLinkage", label: "触发数据联动", control: { kind: "toggle" } },
      { key: "animationType", label: "动画类型", control: { kind: "radio", options: [["scroll", "滚动"], ["carousel", "轮播"]] as const }, fallback: "carousel" },
      { key: "animationCarouselType", label: "轮播类型", control: { kind: "radio", options: [["current", "当前页"], ["all", "全部"]] as const }, fallback: "current", when: (c) => c.animationType !== "scroll" },
      { key: "animationDelay", label: "动画延迟时长", control: { kind: "number", min: 0, max: 60, step: 0.5, unit: "秒" }, fallback: 1 },
      { key: "animationRowHold", label: "单行轮播后停留", control: { kind: "number", min: 0, max: 60, step: 0.5, unit: "秒" }, fallback: 2, when: (c) => c.animationType !== "scroll" },
      { key: "animationScrollDuration", label: "单个滚动持续时长", control: { kind: "number", min: 0, max: 60, step: 0.5, unit: "秒" }, fallback: 0.5, when: (c) => c.animationType === "scroll" },
      { key: "animationScrollHold", label: "单个滚动后停留时长", control: { kind: "number", min: 0, max: 60, step: 0.5, unit: "秒" }, fallback: 2, when: (c) => c.animationType === "scroll" },
      { key: "animationLoop", label: "循环播放动画", control: { kind: "toggle" } },
      { key: "animationInterval", label: "循环间隔", control: { kind: "number", min: 0, max: 60, step: 0.5, unit: "秒" }, fallback: 0, when: (c) => c.animationLoop === true },
      { key: "duration", label: "动画时长", control: { kind: "number", min: 0, max: 120, step: 1, unit: "秒" }, fallback: 3 },
      { key: "barBubbleAnimation", label: "气泡动画", control: { kind: "toggle" } },
      { key: "barBubblePeriod", label: "气泡周期", control: { kind: "number", min: 0.5, max: 60, step: 0.5, unit: "秒" }, fallback: 5, when: (c) => c.barBubbleAnimation === true },
    ],
  },
]
