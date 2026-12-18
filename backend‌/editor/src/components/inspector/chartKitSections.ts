import type { WidgetKind } from "@/vendor/data-wind/data/editor"
import { DEFAULT_WATER_SHAPE_PATH } from "@/vendor/data-wind/data/waterballShape"
import {
  ANIMATION_GROUPS,
  AXIS_KEY_MAPS,
  BASE_LEGEND_GROUPS,
  LEGEND_GROUPS,
  LEGEND_POSITION_OPTIONS,
  LINE_TEXT_LINE_GROUPS,
  LINE_TEXT_RIGHT_GROUPS,
  TOOLTIP_BASIC_GROUPS,
  TOOLTIP_FORMAT_GROUPS,
  TOOLTIP_GUIDE_GROUPS,
  TOOLTIP_SHADOW_GROUPS,
  TOOLTIP_TEXT_GROUPS,
  TOOLTIP_UNIT_GROUPS,
  ZOOM_BASIC_GROUPS,
  ZOOM_BOX_SLIDER_GROUPS,
  ZOOM_BOX_STYLE_GROUPS,
  ZOOM_DATA_GROUPS,
  axisGroups,
  polarAxisGroups,
  type ChartField,
  type ChartFieldGroup,
} from "./chartConfigSchema"

/**
 * 按 kit 定制的分区构建层：覆盖 16 大图表分类的专属配置面板结构。
 */

export type KitGroup = {
  title?: string
  toggleKey?: string
  fields: readonly ChartField[]
}

export type KitSection = {
  id: string
  title: string
  toggleKey?: string
  tabs?: { title: string; groups: readonly ChartFieldGroup[] }[]
  groups?: readonly ChartFieldGroup[]
  custom?: "seriesColors" | "dataColors" | "referenceLines" | "padding" | "pieColors" | "gaugeColors"
}

const f = (
  key: string,
  label: string,
  control: ChartField["control"],
  extra?: Partial<Omit<ChartField, "key" | "label" | "control">>
): ChartField => ({ key, label, control, ...extra })

const num = (
  key: string,
  label: string,
  unit = "px",
  extra?: Partial<Omit<ChartField, "key" | "label" | "control">> & { integer?: boolean }
) => {
  const { integer, ...rest } = extra ?? {}
  return f(key, label, { kind: "number", min: -100000, max: 100000, unit, integer }, rest)
}

const color = (key: string, label: string, fallback?: string) =>
  f(key, label, { kind: "color", fallback })

const toggle = (
  key: string,
  label: string,
  extra?: Partial<Omit<ChartField, "key" | "label" | "control">>,
) => f(key, label, { kind: "toggle" }, extra)

const TAIL_SECTIONS: KitSection[] = [
  { id: "size-position", title: "大小&位置" },
  { id: "responsive", title: "响应式布局" },
  { id: "border", title: "边框设置" },
  { id: "background", title: "背景设置" },
  { id: "cover", title: "组件封面" },
]

const omitFieldKeys = (groups: readonly ChartFieldGroup[], omitted: readonly string[]): readonly ChartFieldGroup[] =>
  groups.map((group) => ({
    ...group,
    fields: group.fields.filter((field) => !omitted.includes(field.key)),
  }))

const SINGLE_AXIS_FORMAT_GROUPS = omitFieldKeys(TOOLTIP_FORMAT_GROUPS, ["tooltipRightFormat", "tooltipRightDecimals"])
const SINGLE_AXIS_UNIT_GROUPS = omitFieldKeys(TOOLTIP_UNIT_GROUPS, ["tooltipRightUnit"])

const BASIC_TOOLTIP: KitSection = {
  id: "tooltip",
  title: "提示信息",
  toggleKey: "showTooltip",
  tabs: [
    { title: "基本样式", groups: TOOLTIP_BASIC_GROUPS },
    { title: "数据格式", groups: SINGLE_AXIS_FORMAT_GROUPS },
    { title: "文字样式", groups: TOOLTIP_TEXT_GROUPS },
  ],
}

const UNIT_TOOLTIP: KitSection = {
  id: "tooltip",
  title: "提示信息",
  toggleKey: "showTooltip",
  tabs: [
    { title: "基本样式", groups: TOOLTIP_BASIC_GROUPS },
    { title: "数据格式", groups: SINGLE_AXIS_FORMAT_GROUPS },
    { title: "文字样式", groups: TOOLTIP_TEXT_GROUPS },
    { title: "单位名称", groups: SINGLE_AXIS_UNIT_GROUPS },
  ],
}

const PATH_TOOLTIP: KitSection = {
  id: "tooltip",
  title: "提示信息",
  toggleKey: "showTooltip",
  tabs: [
    { title: "基本样式", groups: TOOLTIP_BASIC_GROUPS },
    { title: "数据格式", groups: TOOLTIP_FORMAT_GROUPS },
    { title: "文字样式", groups: TOOLTIP_TEXT_GROUPS },
    { title: "单位名称", groups: TOOLTIP_UNIT_GROUPS },
    { title: "辅助线设置", groups: TOOLTIP_GUIDE_GROUPS },
  ],
}

const BAR3D_TOOLTIP: KitSection = {
  id: "tooltip",
  title: "提示信息",
  toggleKey: "showTooltip",
  tabs: [
    { title: "基本样式", groups: TOOLTIP_BASIC_GROUPS },
    { title: "数据格式", groups: SINGLE_AXIS_FORMAT_GROUPS },
    { title: "文字样式", groups: TOOLTIP_TEXT_GROUPS },
    { title: "单位名称", groups: SINGLE_AXIS_UNIT_GROUPS },
    { title: "阴影指示器样式", groups: TOOLTIP_SHADOW_GROUPS },
  ],
}

const pizzaTooltipGroups = (groups: readonly ChartFieldGroup[], omitted: readonly string[]) =>
  groups.map(group => ({
    ...group,
    fields: group.fields.filter(field => !omitted.includes(field.key)).map(field =>
      field.key === "tooltipTitleColor" || field.key === "tooltipTitleSize"
        ? { ...field, when: (chart: Record<string, unknown>) => chart.tooltipShowTitle === true }
        : field),
  }))

const PIZZA_TOOLTIP: KitSection = {
  id: "tooltip",
  title: "提示信息",
  toggleKey: "showTooltip",
  tabs: [
    { title: "基本样式", groups: pizzaTooltipGroups(TOOLTIP_BASIC_GROUPS, ["tooltipPosition", "tooltipAxisTrigger"]) },
    { title: "数据格式", groups: pizzaTooltipGroups(TOOLTIP_FORMAT_GROUPS, ["tooltipRightFormat", "tooltipRightDecimals"])
      .map(group => ({ ...group, title: "全局", collapsible: false })) },
    { title: "文字样式", groups: pizzaTooltipGroups(TOOLTIP_TEXT_GROUPS, ["tooltipShadowColor"]) },
  ],
}

/* ------------------------------------------------------------------ */
/* 饼图族（基础环形图/基础饼图/玫瑰图/玫瑰环图）                              */
/* ------------------------------------------------------------------ */

const PIE_SHAPE: readonly ChartField[] = [
  f("pieSize", "图形大小占比", { kind: "slider", min: 10, max: 200, unit: "%", integer: true }, { fallback: 100 }),
  num("pieBorderWidth", "外部边框宽度"),
  color("pieBorderColor", "外部边框颜色", "#ffffff"),
  num("startAngle", "开始角度", "°", { fallback: 90 }),
  num("endAngle", "结束角度", "°", { fallback: 360 }),
  num("segmentGap", "扇形间距", "px", { fallback: 0 }),
  color("backgroundColor", "图形底色", "transparent"),
]

const ROSE_SHAPE: readonly ChartField[] = [
  num("startAngle", "开始角度", "°", { fallback: 90 }),
  num("endAngle", "结束角度", "°", { fallback: 360 }),
  num("segmentGap", "扇形间距", "px", { fallback: 0 }),
]

const ROSE_RING_SHAPE: readonly ChartField[] = [
  f("innerRadius", "内圆半径", { kind: "slider", min: 0, max: 95, unit: "%", integer: true }, { fallback: 15 }),
  num("startAngle", "开始角度", "°", { fallback: 90 }),
  num("endAngle", "结束角度", "°", { fallback: 360 }),
  num("segmentGap", "扇形间距", "px", { fallback: 0 }),
  num("pieBorderWidth", "外部边框宽度"),
  color("pieBorderColor", "外部边框颜色", "#ffffff"),
  color("backgroundColor", "图形底色", "transparent"),
]

const RING_SHAPE: readonly ChartField[] = [
  f("pieSize", "图形大小占比", { kind: "slider", min: 10, max: 200, unit: "%", integer: true }, { fallback: 100 }),
  f("pieRingRatio", "环形比例", { kind: "slider", min: 0, max: 100, unit: "%", integer: true }, { fallback: 100 }),
  f("innerRadius", "内圆半径占比", { kind: "slider", min: 0, max: 95, unit: "%", integer: true }, { fallback: 92 }),
  f("pieRingType", "环形类型", { kind: "radio", options: [["butt", "直角"], ["round", "圆角"]] as const }, { fallback: "butt" }),
  num("segmentGap", "扇形间距", "px", { fallback: 2 }),
  f("pieRingBackgroundSize", "背景环大小", { kind: "slider", min: 0, max: 100, unit: "%", integer: true }, { fallback: 30 }),
  color("pieRingBackgroundColor", "背景环颜色", "transparent"),
  toggle("pieShowCenterSum", "中心显示总和"),
  f("pieCenterSumLabel", "中心文本", { kind: "text" }),
  num("startAngle", "开始角度", "°", { fallback: 0 }),
  num("endAngle", "结束角度", "°", { fallback: 360 }),
]

const RING_DECORATIONS: readonly ChartField[] = [
  toggle("pieDecorationShow", "启用装饰物"),
  f("pieDecorationType", "装饰类型", { kind: "radio", options: [["image", "图片"], ["text", "文字"]] as const }, { fallback: "image" }),
  f("pieDecorationImageUrl", "装饰图片", { kind: "image" }, { when: (c) => c.pieDecorationType !== "text" }),
  f("pieDecorationText", "装饰文本", { kind: "text" }, { when: (c) => c.pieDecorationType === "text" }),
  num("pieDecorationImageWidth", "装饰宽度", "px", { fallback: 60 }),
  num("pieDecorationImageHeight", "装饰高度", "px", { fallback: 60 }),
  f("pieDecorationInnerRadius", "装饰内径", { kind: "slider", min: 0, max: 95, unit: "%", integer: true }, { fallback: 48 }),
  f("pieDecorationOuterRadius", "装饰外径", { kind: "slider", min: 0, max: 95, unit: "%", integer: true }, { fallback: 52 }),
  f("pieDecorationOpacity", "装饰透明度", { kind: "slider", min: 0, max: 100, unit: "%", integer: true }, { fallback: 100 }),
  f("pieDecorationRotationDirection", "旋转方向", { kind: "radio", options: [["cw", "顺时针"], ["ccw", "逆时针"]] as const }, { fallback: "ccw" }),
  num("pieDecorationRotationSpeed", "旋转速度", "秒/圈", { fallback: 5 }),
]

const RING_HIGHLIGHT: readonly ChartField[] = [
  toggle("pieHighlightColorCustom", "自定义高亮颜色"),
  color("pieHighlightColor", "高亮颜色", "#ffffff"),
  toggle("pieHighlightFollowColor", "高亮跟随图形"),
  f("pieHighlightWidthType", "高亮宽度类型", { kind: "radio", options: [["inner", "朝内"], ["both", "两侧"], ["outer", "朝外"]] as const }, { fallback: "inner" }),
  num("pieHighlightWidth", "高亮宽度", "px", { fallback: 8 }),
  toggle("pieGlowColorCustom", "自定义发光颜色"),
  color("pieGlowColor", "外发光颜色", "#ffffff"),
  num("pieGlowBlur", "外发光强度", "px", { fallback: 0 }),
]

const PIE_LABEL_FORMAT: readonly ChartField[] = [
  toggle("showLabels", "图形文本"),
  toggle("pieLabelValueOutside", "显示数值"),
  f("labelFormat", "文本显示格式", { kind: "radio", options: [["normal", "数值"], ["percent", "百分比"]] as const }, { fallback: "normal" }),
  f("decimals", "小数位数", { kind: "number", min: 0, max: 6, unit: "位", integer: true }, { fallback: 2 }),
  toggle("labelPadZeros", "小数补零"),
]

const PIE_LABEL_TEXT: readonly ChartField[] = [
  f("pieLabelPosition", "文本位置", { kind: "radio", options: [["inside", "内部"], ["outside", "外部"], ["top-align", "顶部"]] as const }, { fallback: "outside" }),
  {
    key: "labelFontFamily", label: "字体", control: { kind: "font" },
    extraKeys: ["labelSize", "labelBold", "labelItalic", "labelUnderline", "labelStrike"],
  },
  color("pieLabelNameColorOutside", "名称颜色", "#a9b1c9"),
  toggle("pieLabelNameFollowColor", "名称颜色跟随图形"),
  color("pieLabelValueColorOutside", "数值颜色", "#a9b1c9"),
  toggle("pieLabelNameOutside", "显示名称"),
  toggle("pie3dLabelNameTruncate", "名称省略"),
  num("pieLabelSpacing", "与图形的间距", "px", { fallback: 10 }),
  f("pieLabelOutsideUnit", "单位", { kind: "text" }),
  color("pieLabelUnitColorOutside", "单位颜色", "#a9b1c9"),
  {
    key: "labelUnitFontFamily", label: "单位字体", control: { kind: "font" },
    extraKeys: ["labelUnitSize", "labelUnitBold", "labelUnitItalic", "labelUnitUnderline", "labelUnitStrike"],
  },
]

const PIE_LABEL_INSIDE: readonly ChartField[] = [
  toggle("pieLabelNameInside", "内部显示名称"),
  toggle("pieLabelValueInside", "内部显示数值"),
  num("pieLabelNameSizeInside", "内部字号", "px", { fallback: 12 }),
  color("pieLabelNameColorInside", "内部名称颜色", "#ffffff"),
  color("pieLabelValueColorInside", "内部数值颜色", "#ffffff"),
  f("pieLabelInsideUnit", "内部单位", { kind: "text" }),
  color("pieLabelUnitColorInside", "内部单位颜色", "#ffffff"),
]

/* ------------------------------------------------------------------ */
/* 百分比图（基础百分比图）                                                */
/* ------------------------------------------------------------------ */

const PROGRESS_LABELS: readonly ChartField[] = [
  toggle("showLabels", "图形文本"),
  f("progressLabelFormat", "显示格式", { kind: "radio", options: [["normal", "数值"], ["percent", "百分比"]] as const }, { fallback: "percent" }),
  num("decimals", "小数位数", "位", { fallback: 2, integer: true }),
  toggle("labelPadZeros", "小数补零"),
  {
    key: "labelFontFamily", label: "字体", control: { kind: "font" },
    extraKeys: ["labelSize", "labelBold", "labelItalic", "labelUnderline", "labelStrike"],
  },
  color("labelColor", "文字颜色", "#a9b1c9"),
  f("progressLabelPosition", "文本位置", { kind: "radio", options: [["center", "居中"], ["follow", "跟随图形"], ["top", "顶部"]] as const }, { fallback: "follow", when: (c) => c.progressShape !== "ring" }),
  num("labelOffsetX", "文字水平偏移", "px", { fallback: 0 }),
  num("labelOffsetY", "文字垂直偏移", "px", { fallback: 0 }),
  color("progressLabelShadowColor", "阴影颜色", "transparent"),
  num("progressLabelShadowBlur", "阴影模糊", "px", { fallback: 0 }),
]

const PROGRESS_SHAPE: readonly ChartField[] = [
  f("progressShape", "图形形状", { kind: "radio", options: [["line", "条形"], ["column", "柱形"], ["ring", "圆环"]] as const }, { fallback: "ring" }),
  color("color", "图形颜色", "#1087e4"),
  color("progressBackground", "图形底色", "#444854"),
  num("startAngle", "起始角度", "°", { fallback: -90, when: (c) => (c.progressShape ?? "ring") === "ring" }),
  num("endAngle", "结束角度", "°", { fallback: 270, when: (c) => (c.progressShape ?? "ring") === "ring" }),
  f("progressRingWidth", "圆环宽度", { kind: "slider", min: 0, max: 100, unit: "%", integer: true }, { fallback: 6, when: (c) => (c.progressShape ?? "ring") === "ring" }),
  f("progressFillShape", "填充形状", { kind: "radio", options: [["normal", "普通"], ["burst", "分片"], ["bold", "加粗"]] as const }, { fallback: "bold" }),
  f("progressBurstBackground", "背景分片", { kind: "toggle" }, { when: (c) => c.progressFillShape === "burst" }),
  num("progressBurstCount", "分片数量", "片", { fallback: 20, integer: true, when: (c) => c.progressFillShape === "burst" }),
  num("progressBurstGap", "分片间隔", "px", { fallback: 10, when: (c) => c.progressFillShape === "burst" }),
  num("progressRadius", "填充圆角半径", "px", { fallback: 0 }),
  f("progressEndPointImage", "结束点图片", { kind: "image" }),
  num("progressEndPointImageWidth", "图片宽度", "px", { fallback: 30, when: (c) => Boolean(c.progressEndPointImage) }),
  num("progressEndPointImageHeight", "图片高度", "px", { fallback: 30, when: (c) => Boolean(c.progressEndPointImage) }),
]

/* ------------------------------------------------------------------ */
/* 仪表盘                                                                */
/* ------------------------------------------------------------------ */

const GAUGE_DIAL: readonly ChartField[] = [
  f("gaugeSize", "图形大小占比", { kind: "slider", min: 10, max: 200, unit: "%", integer: true }, { fallback: 82 }),
  num("startAngle", "开始角度", "°", { fallback: 208 }),
  num("endAngle", "结束角度", "°", { fallback: -28 }),
  f("gaugeStyle", "表盘样式", { kind: "select", options: [["normal", "默认"], ["gradual", "多色分片"]] as const }, { fallback: "normal" }),
  f("gaugeAxisShape", "轴线两端形状", { kind: "select", options: [["butt", "默认"], ["round", "圆形"]] as const }, { fallback: "butt" }),
  num("gaugeWidth", "表盘宽度", "px", { fallback: 8 }),
  toggle("gaugeFillByValue", "按数值填充"),
]
const GAUGE_POINTER: readonly ChartField[] = [
  toggle("gaugeShowPointer", "显示指针"),
  f("gaugePointerColorType", "指针颜色方式", { kind: "radio", options: [["follow", "跟随"], ["customize", "自定义"]] as const }, { fallback: "follow" }),
  color("gaugePointerColor", "指针颜色", "#1084df"),
  f("gaugePointerType", "指针样式", { kind: "select", options: [["normal", "标准"], ["line", "细线"], ["image", "图片"]] as const }, { fallback: "normal" }),
  f("gaugePointerImageUrl", "指针图片", { kind: "image" }, { when: (c) => c.gaugePointerType === "image" }),
  num("gaugePointerLength", "指针长度", "px", { fallback: 40 }),
  num("gaugePointerLineWidth", "指针宽度", "px", { fallback: 3 }),
  num("gaugePointerOffset", "指针偏移", "px", { fallback: 0 }),
  num("gaugePointerRadius", "指针固定点半径", "px", { fallback: 10 }),
  num("gaugePointerWidth", "指针固定点宽度", "px", { fallback: 1 }),
  color("gaugePointerCapColor", "固定点颜色", "#ffffff"),
  toggle("gaugePointerTop", "指针固定点置顶"),
]
const GAUGE_TICKS: readonly ChartField[] = [
  toggle("gaugeShowTicks", "显示刻度线"),
  color("gaugeTickColor", "刻度线颜色", "#707687"),
  num("gaugeTickWidth", "刻度线宽度", "px", { fallback: 1 }),
  num("gaugeTickLength", "刻度线长度", "px", { fallback: 20 }),
  toggle("gaugeScalePercent", "刻度百分比"),
  num("gaugeScaleTextOffset", "刻度文本偏移", "px", { fallback: 15 }),
]
const GAUGE_TICK_TEXT: readonly ChartField[] = [
  num("gaugeScaleFontSize", "字体大小", "px", { fallback: 12 }),
  color("gaugeScaleFontColor", "字体颜色", "#a9b1c9"),
  toggle("gaugeScalePadZeros", "小数补零"),
  num("gaugeScaleDecimals", "小数位数", "位", { fallback: 0, integer: true }),
]
const GAUGE_NAME: readonly ChartField[] = [
  toggle("gaugeNameCustom", "自定义名称"),
  f("gaugeName", "名称", { kind: "text" }),
  num("gaugeNameFontSize", "字体大小", "px", { fallback: 12 }),
  color("gaugeNameColor", "字体颜色", "#a9b1c9"),
  num("gaugeNameOffset", "垂直偏移", "px", { fallback: 0 }),
  toggle("gaugeNameAboveValue", "名称在数值上方"),
]
const GAUGE_VALUE_FORMAT: readonly ChartField[] = [
  toggle("gaugePadZeros", "小数补零"),
  num("gaugeDecimals", "小数位数", "位", { fallback: 2, integer: true }),
  toggle("gaugeShowUnit", "显示单位"),
  f("gaugeUnit", "单位", { kind: "text" }),
]
const GAUGE_VALUE_STYLE: readonly ChartField[] = [
  num("gaugeValueFontSize", "字体大小", "px", { fallback: 30 }),
  color("gaugeValueColor", "字体颜色", "#ffffff"),
  toggle("gaugeValueBold", "加粗"),
  num("gaugeValueOffset", "垂直偏移", "px", { fallback: 0 }),
]
const GAUGE_PERCENT_FORMAT: readonly ChartField[] = [
  toggle("gaugePercentPadZeros", "小数补零"),
  num("gaugePercentDecimals", "小数位数", "位", { fallback: 2, integer: true }),
]
const GAUGE_PERCENT_STYLE: readonly ChartField[] = [
  toggle("gaugeShowValuePrefix", "显示前缀"),
  f("gaugeValuePrefix", "前缀文本", { kind: "text" }),
  num("gaugePercentFontSize", "字体大小", "px", { fallback: 18 }),
  color("gaugePercentColor", "字体颜色", "#ffffff"),
]

/* ------------------------------------------------------------------ */
/* 水球图                                                                */
/* ------------------------------------------------------------------ */

const WATER_TEXT: readonly ChartField[] = [
  toggle("showLabels", "图形文本"),
  toggle("waterShowName", "显示名称"),
  f("waterLabelFormat", "数据显示格式", { kind: "radio", options: [["normal", "数值"], ["percent", "百分比"]] as const }, { fallback: "percent" }),
  num("waterLabelDecimals", "小数位数", "位", { fallback: 2, integer: true }),
  toggle("waterLabelPadZeros", "小数补零"),
  {
    key: "waterLabelFontFamily",
    label: "字体",
    control: { kind: "font", sizeKeys: ["waterLabelFontSize"] },
    extraKeys: ["waterLabelFontSize", "waterLabelBold", "waterLabelItalic", "waterLabelUnderline", "waterLabelStrike"],
  },
  color("waterLabelColor", "外部字体颜色", "#ccd3e8"),
  color("waterLabelInsideColor", "内部字体颜色", "#13456b"),
]
const WATER_SHAPE: readonly ChartField[] = [
  color("waterOutlineColor", "轮廓颜色", "#707687ad"),
  num("waterOutlineWidth", "轮廓宽度", "px", { fallback: 2 }),
  num("waterOutlineDistance", "轮廓偏移", "px", { fallback: 8 }),
  color("waterBackgroundColor", "水球背景颜色", "transparent"),
  color("waterBorderColor", "水球边框颜色", "transparent"),
  num("waterBorderWidth", "水球边框大小", "px", { fallback: 2 }),
  num("waterAmplitude", "水波振幅", "px", { fallback: 10 }),
  num("waterWaveLength", "水波波长", "%", { fallback: 80 }),
  f("waterDirection", "流动方向", { kind: "select", options: [["right", "向右"], ["left", "向左"], ["none", "静止"]] as const }, { fallback: "right" }),
  f("waterShape", "形状", { kind: "select", options: [["circle", "圆形"], ["rect", "矩形"], ["roundRect", "圆角矩形"], ["triangle", "三角形"], ["diamond", "菱形"], ["pin", "徽章"], ["arrow", "箭头"], ["container", "无"], ["custom", "自定义"]] as const }, { fallback: "circle" }),
  f("waterShapeCustom", "自定义", { kind: "text", placeholder: "path://..." }, { when: (c) => c.waterShape === "custom", fallback: DEFAULT_WATER_SHAPE_PATH }),
]

/* ------------------------------------------------------------------ */
/* 雷达图                                                                */
/* ------------------------------------------------------------------ */

const RADAR_SHAPE: readonly ChartField[] = [
  f("radarShape", "形状", { kind: "radio", options: [["polygon", "多边形"], ["circle", "圆形"]] as const }, { fallback: "polygon" }),
  f("radarDirection", "方向", { kind: "radio", options: [["clockwise", "顺时针"], ["counterClockwise", "逆时针"]] as const }, { fallback: "clockwise" }),
  num("radarStartAngle", "起始角度", "°", { fallback: 90 }),
  f("radarOuterRadius", "外圆半径占比", { kind: "slider", min: 10, max: 100, unit: "%", integer: true }, { fallback: 70 }),
  num("radarLevels", "层数", "层", { fallback: 5, integer: true }),
  color("radarBackgroundColor", "背景颜色", "transparent"),
  f("radarLineStyle", "线条类型", { kind: "radio", options: [["solid", "实线"], ["dashed", "虚线"], ["dotted", "点线"]] as const }, { fallback: "solid" }),
  num("radarLineWidth", "线条宽度", "px", { fallback: 1 }),
  f("radarSymbol", "点形状", { kind: "select", options: [["circle", "圆点"], ["emptyCircle", "空心圆"], ["squareEmpty", "空心方块"], ["diamond", "菱形"], ["none", "无"]] as const }, { fallback: "emptyCircle" }),
  num("radarSymbolSize", "点大小", "px", { fallback: 6 }),
]

/* ------------------------------------------------------------------ */
/* 散点图 / 气泡图                                                       */
/* ------------------------------------------------------------------ */

const SCATTER_SHAPE: readonly ChartField[] = [
  f("categoryVisibilityMode", "显示样式", { kind: "radio", options: [["all", "显示全部"], ["custom", "自定义"]] as const }, { fallback: "all" }),
  num("visibleCategoryCount", "散点数量", "个", { fallback: 10, integer: true, when: (c) => c.categoryVisibilityMode === "custom" }),
  num("scatterPointDiameter", "散点半径", "px", { fallback: 20 }),
  num("scatterStrokeWidth", "散点描边宽度", "px", { fallback: 2 }),
  color("scatterStrokeColor", "散点描边颜色", "#1890ff"),
  color("pointShadowColor", "外发光颜色", "transparent"),
  num("pointShadowBlur", "外发光程度", "px", { fallback: 0 }),
]

const BUBBLE_SHAPE: readonly ChartField[] = [
  f("categoryVisibilityMode", "显示样式", { kind: "radio", options: [["all", "显示全部"], ["custom", "自定义"]] as const }, { fallback: "all" }),
  num("visibleCategoryCount", "气泡数量", "个", { fallback: 10, integer: true, when: (c) => c.categoryVisibilityMode === "custom" }),
  toggle("bubbleSizeData", "按数据映射大小"),
  num("bubbleMinDiameter", "气泡最小半径", "px", { fallback: 5 }),
  num("bubbleMaxDiameter", "气泡最大半径", "px", { fallback: 30 }),
  num("bubbleScale", "气泡缩放", "%", { fallback: 100, when: (c) => c.bubbleSizeData === false }),
  num("bubbleStrokeWidth", "气泡描边宽度", "px", { fallback: 2 }),
  color("bubbleStrokeColor", "气泡描边颜色", "#1087e4"),
  color("pointShadowColor", "外发光颜色", "transparent"),
  num("pointShadowBlur", "外发光程度", "px", { fallback: 0 }),
]

const TIME_BUBBLE_SHAPE: readonly ChartField[] = [
  num("bubbleMinDiameter", "气泡最小半径", "px", { fallback: 1 }),
  num("bubbleMaxDiameter", "气泡最大半径", "px", { fallback: 10 }),
  num("bubbleStrokeWidth", "气泡描边宽度", "px", { fallback: 0 }),
  color("bubbleStrokeColor", "气泡描边颜色", "#1890ff"),
  color("pointShadowColor", "外发光颜色", "transparent"),
  num("pointShadowBlur", "外发光程度", "px", { fallback: 0 }),
]

const LINE_BUBBLE_EXTRA: readonly ChartField[] = [
  toggle("showStemLines", "显示线"),
  num("lineWidth", "线条宽度", "px", { fallback: 1 }),
  color("stemLineColor", "线条颜色", "#b4cbeb"),
]

const SCATTER_TEXT: readonly ChartField[] = [
  toggle("showLabels", "图形文本"),
  f("labelFormat", "文本显示格式", { kind: "radio", options: [["normal", "数值"], ["percent", "百分比"]] as const }, { fallback: "normal" }),
  num("decimals", "小数位数", "位", { fallback: 2, integer: true }),
  toggle("labelPadZeros", "小数补零"),
  f("labelPosition", "文本位置", { kind: "radio", options: [["inside", "内部"], ["outside", "外部"], ["top-align", "顶部"]] as const }, { fallback: "outside" }),
  {
    key: "labelFontFamily", label: "字体", control: { kind: "font" },
    extraKeys: ["labelSize", "labelBold", "labelItalic", "labelUnderline", "labelStrike"],
  },
  color("labelColor", "文字颜色", "#b7c6dc"),
  num("labelTilt", "倾斜角度", "°", { fallback: 0 }),
  f("unit", "单位", { kind: "text" }),
  {
    key: "labelUnitFontFamily", label: "单位字体", control: { kind: "font" },
    extraKeys: ["labelUnitSize", "labelUnitBold", "labelUnitItalic", "labelUnitUnderline", "labelUnitStrike"],
  },
]

/* ------------------------------------------------------------------ */
/* 漏斗图                                                                */
/* ------------------------------------------------------------------ */

const FUNNEL_LABEL_FORMAT: readonly ChartField[] = [
  toggle("showLabels", "图形文本"),
  toggle("funnelShowName", "显示名称"),
  toggle("funnelShowValue", "显示数值"),
  f("funnelLabelFormat", "文本显示格式", { kind: "radio", options: [["normal", "数值"], ["percent", "百分比"]] as const }, { fallback: "normal" }),
  num("funnelLabelDecimals", "小数位数", "位", { fallback: 2, integer: true }),
  toggle("funnelLabelPadZeros", "小数补零"),
]

const FUNNEL_LABEL_STYLE: readonly ChartField[] = [
  f("funnelLabelPosition", "文本位置", { kind: "radio", options: [["inside", "内部"], ["right", "右侧"]] as const }, { fallback: "right" }),
  f("funnelLabelTextRow", "文本行数", { kind: "radio", options: [["1", "单行"], ["2", "双行"]] as const }, { fallback: "1" }),
  num("funnelLabelSize", "字体大小", "px", { fallback: 12 }),
  color("funnelLabelColor", "文字颜色", "#a9b1c9"),
  f("funnelLabelUnit", "单位", { kind: "text" }),
  num("funnelLabelUnitSize", "单位字号", "px", { fallback: 12 }),
  color("funnelLabelUnitColor", "单位颜色", "#a9b1c9"),
]

const FUNNEL_SHAPE: readonly ChartField[] = [
  f("funnelShape", "填充形状", { kind: "radio", options: [["funnel", "漏斗"], ["pyramid", "金字塔"], ["rectangle", "矩形"]] as const }, { fallback: "pyramid" }),
  f("funnelDirection", "朝向", { kind: "radio", options: [["bottom", "朝下"], ["top", "朝上"]] as const }, { fallback: "bottom" }),
  num("funnelGap", "间距", "px", { fallback: 0 }),
  num("funnelMargin", "图形间隔", "px", { fallback: 15 }),
  num("funnelBorderRadius", "圆角半径", "px", { fallback: 10 }),
  num("funnelBorderWidth", "边框宽度", "px", { fallback: 2 }),
  color("funnelBorderColor", "边框颜色", "#ffffff"),
]

/* ------------------------------------------------------------------ */
/* 热力图 / 色块图                                                        */
/* ------------------------------------------------------------------ */

const HEATMAP_LEGEND: readonly ChartField[] = [
  f("legendPosition", "图例位置", { kind: "select", options: LEGEND_POSITION_OPTIONS }, { fallback: "top-right" }),
  f("heatmapLegendOrient", "图例方向", { kind: "radio", options: [["horizontal", "横向"], ["vertical", "纵向"]] as const }, { fallback: "horizontal" }),
  num("heatmapLegendFontSize", "文字大小", "px", { fallback: 12 }),
  color("heatmapLegendColor", "文字颜色", "#a9b1c9"),
  f("heatmapLegendOffset", "图例偏移", { kind: "xy", xKey: "heatmapLegendOffset.0", yKey: "heatmapLegendOffset.1", unit: "px" }),
  num("heatmapLegendWidth", "图例宽度", "px", { fallback: 20 }),
  num("heatmapLegendHeight", "图例高度", "px", { fallback: 100 }),
  num("heatmapLegendHandleSize", "手柄大小", "%", { fallback: 105 }),
]

/* ------------------------------------------------------------------ */
/* 3D 图表（3D柱状图 / 3D饼图族）                                          */
/* ------------------------------------------------------------------ */

const BAR3D_SHAPE: readonly ChartField[] = [
  f("categoryVisibilityMode", "显示样式", { kind: "radio", options: [["all", "显示全部"], ["custom", "自定义"]] as const }, { fallback: "all" }),
  num("visibleCategoryCount", "图形数量", "个", { fallback: 10, integer: true, when: (c) => c.categoryVisibilityMode === "custom" }),
  f("barWidthMode", "柱形宽度设置", { kind: "radio", options: [["custom", "自定义"], ["auto", "自适应"]] as const }, { fallback: "custom" }),
  num("barWidth", "柱形宽度", "px", { fallback: 10, when: (c) => c.barWidthMode !== "auto" }),
  f("bar3dShape", "柱体形状", { kind: "radio", options: [["cuboid", "长方体"], ["cylinder", "圆柱"]] as const }, { fallback: "cuboid" }),
  f("bar3dShapeMode", "填充形状", { kind: "radio", options: [["normal", "普通"], ["segment", "分片"], ["taper", "三角形"]] as const }, { fallback: "normal" }),
  num("bar3dRadius", "图形圆角半径", "px", { fallback: 0 }),
  num("bar3dSpacing", "图形间隔", "%", { fallback: 30 }),
  num("bar3dBarGap", "同组柱间距", "%", { fallback: 10 }),
  toggle("bar3dBaseZero", "基线归零"),
  toggle("zeroRemoval", "去除零值"),
  num("bar3dBorderWidth", "边框宽度", "px", { fallback: 0 }),
  toggle("bar3dColorFollowShape", "颜色跟随图形"),
  num("bar3dUnselectedOpacity", "未选中时不透明度", "%", { fallback: 30 }),
  color("bar3dBackgroundFront", "背景正面", "transparent"),
  color("bar3dBackgroundSide", "背景侧面", "transparent"),
  color("bar3dBackgroundTop", "背景上表面", "transparent"),
]

const BAR3D_LABELS: readonly ChartField[] = [
  toggle("showLabels", "图形文本"),
  f("labelFormat", "文本显示格式", { kind: "radio", options: [["value", "数值"], ["percent", "百分比"]] as const }, { fallback: "value" }),
  num("decimals", "小数位数", "位", { fallback: 2, integer: true }),
  toggle("labelPadZeros", "小数补零"),
  f("labelPosition", "文本位置", { kind: "radio", options: [["inside", "内部"], ["outside", "外部"], ["top-align", "顶部"]] as const }, { fallback: "outside" }),
  {
    key: "labelFontFamily",
    label: "字体",
    control: { kind: "font", sizeKeys: ["labelSize"] },
    extraKeys: ["labelSize", "labelBold", "labelItalic", "labelUnderline", "labelStrike"],
  },
  f("labelColorMode", "文字颜色", { kind: "radio", options: [["default", "默认"], ["follow", "跟随图形"]] as const }, { fallback: "default" }),
  f("labelColor", "默认颜色", { kind: "color", fallback: "#ffffff" }, {
    extraKeys: ["labelColorMode"],
    when: (c) => c.labelColorMode !== true && c.labelColorMode !== "follow",
  }),
  num("labelOffsetX", "横向偏移", "px", { fallback: 0 }),
  num("labelVerticalOffset", "纵向偏移", "px", { fallback: 0 }),
  toggle("hideZeroLabels", "隐藏零值"),
  f("unit", "单位", { kind: "text" }),
  {
    key: "labelUnitFontFamily",
    label: "单位字体",
    control: { kind: "font", sizeKeys: ["labelUnitSize"] },
    extraKeys: ["labelUnitSize", "labelUnitBold", "labelUnitItalic", "labelUnitUnderline", "labelUnitStrike"],
  },
  color("labelUnitColor", "单位颜色", "#ffffff"),
]

const PIE3D_SHAPE: readonly ChartField[] = [
  num("pie3dBorderWidth", "内部描边宽度", "px", { fallback: 0 }),
  color("pie3dBorderColor", "内部描边颜色", "#5b8ff9"),
  f("pie3dEndAngle", "结束角度", { kind: "slider", min: -360, max: 720, unit: "°", integer: true }, { fallback: 630 }),
  f("pie3dUpliftAngle", "抬起角度", { kind: "slider", min: 10, max: 90, unit: "°", integer: true }, { fallback: 45 }),
  num("pie3dDepth", "厚度", "px", { fallback: 10 }),
  num("pie3dUpliftHeight", "抬起高度", "px", { fallback: 20 }),
]

const PIE3D_LABELS: readonly ChartField[] = [
  toggle("pie3dLabelEnabled", "图形文本"),
  f("pie3dLabelPosition", "文本位置", { kind: "radio", options: [["inside", "内部"], ["outside", "外部"]] as const }, { fallback: "outside" }),
  toggle("pie3dLabelNameOutside", "外侧显示名称"),
  toggle("pie3dLabelValueOutside", "外侧显示数值"),
  toggle("pie3dLabelNameInside", "内侧显示名称"),
  toggle("pie3dLabelValueInside", "内侧显示数值"),
  toggle("pie3dLabelNewline", "名称数值换行"),
  f("pie3dLabelFormat", "数值格式", { kind: "radio", options: [["normal", "数值"], ["percent", "百分比"]] as const }, { fallback: "normal" }),
  num("pie3dLabelDecimals", "小数位数", "位", { fallback: 2, integer: true }),
  toggle("pie3dLabelPadZeros", "小数补零"),
  f("pie3dLabelUnit", "单位", { kind: "text" }),
  f("pie3dLabelFontFamily", "数值字体", { kind: "font" }),
  num("pie3dLabelFontSize", "数值字体大小", "px", { fallback: 16 }),
  color("pie3dLabelColor", "数值文字颜色", "#a9b1c9"),
  num("pie3dLabelNameFontSize", "名称字体大小", "px", { fallback: 12 }),
  f("pie3dLabelNameFontFamily", "名称字体", { kind: "font" }),
  color("pie3dLabelNameColor", "名称文字颜色", "transparent"),
  num("labelSpacing", "与图形的间距", "px", { fallback: 10, family: (kind) => kind === "pie3d" || kind === "donut3d" }),
  num("pie3dLabelOffsetY", "文本垂直偏移", "px", { fallback: 10 }),
  num("pie3dLabelCenterDistance", "距中心位置", "%", { fallback: 50 }),
  toggle("pie3dLabelAutoAlign", "自动对齐"),
  toggle("pie3dLabelAutoLine", "应用引导线", { when: (c) => c.pie3dLabelAutoAlign === true }),
  num("pie3dLabelAutoVerticalDistance", "纵向间距", "px", { fallback: 0, when: (c) => c.pie3dLabelAutoAlign === true }),
  num("pie3dLabelAutoHorizontalDistance", "横向间距", "px", { fallback: 0, when: (c) => c.pie3dLabelAutoAlign === true }),
  num("pie3dLabelLineWidth", "引导线粗细", "px", { fallback: 2 }),
  num("pie3dLabelLineFirstLength", "引导线1长度", "px", { fallback: 10 }),
  num("pie3dLabelLineSecondLength", "引导线2长度", "px", { fallback: 50 }),
  color("pie3dLabelLineColor", "引导线颜色", "#a9b1c9"),
  toggle("pie3dLabelNameTruncate", "名称截断"),
  num("pie3dLabelNameMaxLength", "最大长度", "字", { fallback: 10, integer: true, when: (c) => c.pie3dLabelNameTruncate === true }),
]

/* ------------------------------------------------------------------ */
/* 组装：按 kit 返回分区（完整覆盖 16 大分类）                              */
/* ------------------------------------------------------------------ */

export function kitSections(
  kind: WidgetKind,
  variant: string,
  chart: Record<string, unknown> = {},
  kitTypeArg?: string,
): KitSection[] | null {
  const kitType = kitTypeArg || (typeof chart.kitType === "string" ? chart.kitType : "")
  // 0. 动态条形图（山海鲸实测：颜色设置方式+平铺图形文本+平铺图形形状+4页签提示信息）
  if (variant === "dynamicBar") {
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "dynamic-colors", title: "颜色", custom: "dataColors" },
      {
        id: "labels",
        title: "图形文本",
        groups: [{
          fields: [
            toggle("showLabels", "图形文本"),
            f("labelFormat", "文本显示格式", { kind: "radio", options: [["normal", "数值"], ["percent", "百分比"]] as const }, { fallback: "normal" }),
            num("decimals", "小数位数", "位", { fallback: 2, integer: true }),
            toggle("labelPadZeros", "小数补零"),
            f("labelPosition", "文本位置", { kind: "radio", options: [["inside", "内部"], ["outside", "外部"], ["top-align", "顶部"]] as const }, { fallback: "outside" }),
            {
              key: "labelFontFamily", label: "字体", control: { kind: "font" },
              extraKeys: ["labelSize", "labelBold", "labelItalic", "labelUnderline", "labelStrike"],
            },
            color("labelColor", "文字颜色", "#b7c6dc"),
            f("unit", "单位", { kind: "text" }),
            {
              key: "labelUnitFontFamily", label: "单位字体", control: { kind: "font" },
              extraKeys: ["labelUnitSize", "labelUnitBold", "labelUnitItalic", "labelUnitUnderline", "labelUnitStrike"],
            },
            num("labelSpacing", "文本与图形的间距", "px", { fallback: 10 }),
          ],
        }],
      },
      {
        id: "shape",
        title: "图形形状",
        groups: [{
          fields: [
            toggle("dynamicBarTopImageEnabled", "顶部图片"),
            f("dynamicBarTopImageMode", "图片设置", { kind: "radio", options: [["uniform", "统一"], ["follow", "跟随"]] as const }, { fallback: "uniform", when: (c) => c.dynamicBarTopImageEnabled === true }),
            f("dynamicBarTopImageUrl", "图片地址", { kind: "image" }, { when: (c) => c.dynamicBarTopImageEnabled === true }),
            num("dynamicBarTopImageOffsetX", "图片偏移 X", "px", { fallback: 0, when: (c) => c.dynamicBarTopImageEnabled === true }),
            num("dynamicBarTopImageOffsetY", "图片偏移 Y", "px", { fallback: 0, when: (c) => c.dynamicBarTopImageEnabled === true }),
            num("dynamicBarTopImageWidth", "图片宽度", "px", { fallback: 16, when: (c) => c.dynamicBarTopImageEnabled === true }),
            num("dynamicBarTopImageHeight", "图片高度", "px", { fallback: 16, when: (c) => c.dynamicBarTopImageEnabled === true }),
            f("categoryVisibilityMode", "显示图片数量", { kind: "radio", options: [["all", "显示全部"], ["custom", "自定义"]] as const }, { fallback: "custom" }),
            num("maxItems", "数量", "个", { fallback: 5, integer: true, when: (c) => (c.categoryVisibilityMode ?? "custom") === "custom" }),
            num("barWidth", "柱形宽度(px)", "px", { fallback: 16 }),
          ],
        }],
      },
      { id: "referenceLines", title: "辅助线", toggleKey: "referenceLinesEnabled", custom: "referenceLines" },
      {
        id: "axes",
        title: "轴",
        tabs: [
          { title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) },
          { title: "Y轴", groups: axisGroups(AXIS_KEY_MAPS.Y) },
        ],
      },
      UNIT_TOOLTIP,
      {
        id: "animation",
        title: "展示设置",
        groups: [{
          fields: [
            num("animationDelay", "动画延迟时长", "秒", { fallback: 1 }),
            num("duration", "单次持续时长", "秒", { fallback: 3 }),
          ],
        }],
      },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 1. Echarts 二开基础示例
  if (variant === "stream" && chart.streamMode === "stacked") {
    return [{ id: "basic-settings", title: "基本设置" }, ...TAIL_SECTIONS]
  }

  // 2. 路径动画 (SVG路径动画)
  if (variant === "pathAnimation") {
    if (typeof chart.pathShape === "string") return [
      { id: "basic-settings", title: "基本设置" },
      {
        id: "roadmapSetting", title: "路径设置", groups: [{ fields: [
          f("pathShape", "路径形状", { kind: "select", options: [["square", "方形"], ["circle", "圆形"], ["custom", "自定义"]] as const }, { fallback: "square" }),
          f("svgPathD", "路径数据", { kind: "text" }, { when: (c) => c.pathShape === "custom" }),
          color("pathLineColor", "路径颜色", "#00a1ff"),
          num("pathLineWidth", "路径宽度", "px", { fallback: 3 }),
        ] }],
      },
      {
        id: "graphSetting", title: "图形设置", groups: [{ fields: [
          f("pathMarker", "图形形状", { kind: "select", options: [["circle", "圆形"], ["square", "方形"], ["trail", "流光"]] as const }, { fallback: "trail" }),
          num("pointRadius", "大小", "px", { fallback: 10, when: (c) => c.pathMarker !== "trail" }),
          num("pathTrailWidth", "流光宽度", "px", { fallback: 7, when: (c) => c.pathMarker === "trail" }),
          num("pathTrailLength", "流光长度", "px", { fallback: 60, when: (c) => c.pathMarker === "trail" }),
          color("pathMarkerColor", "颜色", "#fffcd3"),
          toggle("graphAutoRotation", "自动旋转"),
        ] }],
      },
      {
        id: "animation", title: "展示设置", groups: [{ fields: [
          num("duration", "单次动画持续时长", "秒", { fallback: 5 }),
          toggle("pathLoop", "循环播放动画"),
        ] }],
      },
      ...TAIL_SECTIONS,
    ]
    return [
      { id: "basic-settings", title: "基本设置" },
      {
        id: "roadmapSetting",
        title: "路径设置",
        groups: [{
          fields: [
            f("pathFit", "路径适配", { kind: "select", options: [["square", "等比"], ["stretch", "拉伸"]] as const }, { fallback: "square" }),
            toggle("pathClosed", "闭合路径"),
            color("pathLineColor", "路径颜色", "#185685"),
            num("lineWidth", "路径宽度", "px", { fallback: 3 }),
            f("svgPathD", "SVG 路径 (d)", { kind: "text" }),
          ],
        }],
      },
      {
        id: "graphSetting",
        title: "图形设置",
        groups: [{
          fields: [
            f("pathMarker", "图形样式", { kind: "select", options: [["trail", "尾迹"], ["marker", "标记"], ["none", "无"]] as const }, { fallback: "trail" }),
            color("pathMarkerColor", "图形颜色", "#e7f7ff"),
            num("pathTrailLength", "尾迹长度", "%", { fallback: 18 }),
            num("pathTrailWidth", "尾迹宽度", "px", { fallback: 3 }),
            color("graphFill", "填充颜色", "#185685"),
            toggle("graphAutoRotation", "自动旋转"),
          ],
        }],
      },
      {
        id: "animation",
        title: "展示设置",
        groups: [{
          fields: [
            toggle("playAnimation", "播放动画"),
            num("duration", "动画时长", "秒", { fallback: 5 }),
            num("animationDelay", "延迟时长", "秒", { fallback: 0 }),
            toggle("pathLoop", "循环播放"),
          ],
        }],
      },
      ...TAIL_SECTIONS,
    ]
  }

  // 3. 旭日图
  if (variant === "sunburst") {
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "sunburst-colors", title: "数据颜色", custom: "dataColors" },
      {
        id: "labels",
        title: "图形文本",
        toggleKey: "showLabels",
        groups: [{
          fields: [
            f("labelFontFamily", "字体", { kind: "font", sizeKeys: ["labelSize"] }),
            color("labelColor", "文字颜色", "#f1f6fe"),
            f("sunburstLabelTemplate", "文本模板", { kind: "textarea" }, { fallback: "{:name}" }),
            f("sunburstLabelRotate", "文本旋转", { kind: "select", options: [["radial", "径向"], ["tangential", "切向"]] as const }, { fallback: "radial" }),
            f("sunburstMinLabelAngle", "最小显示角度", { kind: "number", min: 0, max: 360, step: 1, unit: "deg" }, { fallback: 0 }),
          ],
        }],
      },
      {
        id: "shape",
        title: "图形样式",
        groups: [{
          fields: [
            f("pieSize", "外径占比", { kind: "slider", min: 10, max: 100, unit: "%", integer: true }, { fallback: 95 }),
            f("innerRadius", "内径占比", { kind: "slider", min: 0, max: 90, unit: "%", integer: true }, { fallback: 0 }),
            num("sunburstDepth", "显示层级", "层", { fallback: 6, integer: true }),
            num("pieBorderWidth", "边框宽度", "px", { fallback: 1 }),
            color("pieBorderColor", "边框颜色", "#1c3046"),
          ],
        }],
      },
      {
        id: "tooltip",
        title: "提示信息",
        toggleKey: "showTooltip",
        tabs: [
          ...BASIC_TOOLTIP.tabs!,
          {
            title: "内容模板",
            groups: [{
              fields: [
                f("sunburstTooltipTemplate", "内容模板", { kind: "textarea" }, { fallback: "{:name}: {:value}" }),
              ],
            }],
          },
        ],
      },
      ...TAIL_SECTIONS,
    ]
  }

  // 4. 玉珏图
  if (variant === "jade") {
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "jade-colors", title: "数据颜色", custom: "dataColors" },
      {
        id: "shape",
        title: "图形形状",
        groups: [{
          fields: [
            num("startAngle", "开始角度", "°", { fallback: 180 }),
            num("endAngle", "结束角度", "°", { fallback: 540 }),
            f("radialInnerRadius", "内圆半径占比", { kind: "slider", min: 0, max: 90, unit: "%", integer: true }, { fallback: 19 }),
            f("radialOuterRadius", "外圆半径占比", { kind: "slider", min: 10, max: 100, unit: "%", integer: true }, { fallback: 90 }),
            num("radialColumnWidth", "柱形宽度", "px", { fallback: 6 }),
            toggle("radialInnerToOuter", "由内向外排列"),
            toggle("radialShowTrack", "显示背景轨道"),
            num("radialMaxValue", "最大值", "", { fallback: 90 }),
            toggle("radialPointEnabled", "显示点"),
            num("radialPointRadius", "半径", "px", { fallback: 0 }),
            color("radialSelectedColor", "选中颜色", "#47c5ee"),
          ],
        }],
      },
      {
        id: "axes",
        title: "轴",
        tabs: [
          { title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) },
          { title: "Y轴", groups: axisGroups(AXIS_KEY_MAPS.Y) },
        ],
      },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: BASE_LEGEND_GROUPS },
      BASIC_TOOLTIP,
      {
        id: "animation", title: "展示设置", groups: [{
          fields: ANIMATION_GROUPS.flatMap((group) => group.fields).filter((field) => [
            "playAnimation", "triggerDataLinkage", "animationCarouselType", "animationDelay",
            "animationRowHold", "animationLoop", "animationInterval",
          ].includes(field.key)),
        }],
      },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 5. 桑基图
  if (variant === "sankey") {
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "sankey-colors", title: "数据颜色", custom: "dataColors" },
      {
        id: "labels",
        title: "图形文本",
        groups: [{
          fields: [
            toggle("showLabels", "图形文本"),
            f("labelFontFamily", "字体", { kind: "font" }),
            num("labelSize", "字体大小", "px", { fallback: 12 }),
            color("labelColor", "文字颜色", "#a9b1c9"),
          ],
        }],
      },
      BASIC_TOOLTIP,
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 6. 河流图
  if (variant === "stream") {
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "stream-colors", title: "数据颜色", custom: "dataColors" },
      {
        id: "shape",
        title: "图形形状",
        groups: [{
          fields: [
            f("categoryVisibilityMode", "显示样式", { kind: "radio", options: [["all", "显示全部"], ["custom", "自定义"]] as const }, { fallback: "all" }),
            num("visibleCategoryCount", "图形数量", "个", { fallback: 10, integer: true, when: (c) => c.categoryVisibilityMode === "custom" }),
            toggle("riverTopDown", "自上而下"),
            num("riverTop", "图形上方留白", "%", { fallback: 10 }),
            num("riverBottom", "图形下方留白", "%", { fallback: 10 }),
            num("riverBorder", "图形边框宽度", "px", { fallback: 0 }),
            color("riverBorderColor", "图形边框颜色", "#ffffff"),
          ],
        }],
      },
      {
        id: "zoom",
        title: "缩略轴",
        toggleKey: "showDataZoom",
        tabs: [
          { title: "缩略轴样式", groups: ZOOM_BOX_STYLE_GROUPS },
          { title: "缩略轴滑块", groups: ZOOM_BOX_SLIDER_GROUPS },
        ],
      },
      {
        id: "axes",
        title: "轴",
        tabs: [{ title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) }],
      },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: BASE_LEGEND_GROUPS },
      BASIC_TOOLTIP,
      { id: "animation", title: "展示设置", groups: ANIMATION_GROUPS },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 7. 甘特图
  if (variant === "gantt") {
    return [
      {
        id: "basic-settings",
        title: "基本设置",
        groups: [{ fields: [
          f("ganttWidthMode", "图形宽度", { kind: "select", options: [["auto", "自适应"], ["custom", "自定义"]] as const }, { fallback: "auto" }),
          num("ganttHeight", "图形宽度", "px", {
            fallback: 100,
            when: (chart) => chart.ganttWidthMode === "custom"
              || (chart.ganttWidthMode === undefined && Number(chart.ganttHeight) > 0),
          }),
        ] }],
      },
      { id: "gantt-colors", title: "数据颜色", custom: "dataColors" },
      {
        id: "shape",
        title: "图形形状",
        groups: [{
          fields: [
            f("ganttPeriod", "时间间隔", { kind: "select", options: [["hour", "小时"], ["day", "天"], ["week", "周"], ["month", "月"]] as const }, { fallback: "day" }),
            num("ganttVisiblePeriods", "显示周期数", "个", { fallback: 5, integer: true }),
            num("ganttVisibleRows", "显示行数", "行", { fallback: 3, integer: true }),
            f("ganttXAxisPosition", "X轴位置", { kind: "radio", options: [["top", "顶部"], ["bottom", "底部"]] as const }, { fallback: "top" }),
            toggle("ganttShowXScroll", "显示X滚动轴"),
            toggle("ganttShowYScroll", "显示Y滚动轴"),
            toggle("ganttWindowRoll", "窗口滚动"),
          ],
        }],
      },
      {
        id: "labels",
        title: "图形文本",
        groups: [{
          fields: [
            toggle("showLabels", "图形文本"),
            f("labelFontFamily", "字体", { kind: "font" }),
            num("labelSize", "字体大小", "px", { fallback: 12 }),
            color("labelColor", "文字颜色", "#a9b1c9"),
          ],
        }],
      },
      {
        id: "zoom",
        title: "缩略轴",
        toggleKey: "showDataZoom",
        tabs: [
          { title: "基本设置", groups: ZOOM_BASIC_GROUPS },
          { title: "数据区域", groups: ZOOM_DATA_GROUPS },
        ],
      },
      {
        id: "axes",
        title: "轴",
        tabs: [
          { title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) },
          { title: "Y轴", groups: axisGroups(AXIS_KEY_MAPS.Y) },
        ],
      },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: BASE_LEGEND_GROUPS },
      UNIT_TOOLTIP,
      { id: "animation", title: "展示设置", groups: ANIMATION_GROUPS },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 8. 路径图
  if (variant === "path") {
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "colors", title: "颜色", custom: "seriesColors" },
      {
        id: "labels",
        title: "图形文本",
        tabs: [
          { title: "折线文本", groups: LINE_TEXT_LINE_GROUPS },
          { title: "右轴折线文本", groups: LINE_TEXT_RIGHT_GROUPS },
        ],
      },
      {
        id: "shape",
        title: "图形形状",
        groups: [{
          fields: [
            f("roadmapXDataType", "X轴数据类型", { kind: "radio", options: [["category", "分类"], ["value", "数值"]] as const }, { fallback: "value" }),
            f("pathLabelMode", "标签模式", { kind: "radio", options: [["name", "名称"], ["value", "数值"]] as const }, { fallback: "value" }),
            toggle("pathNiceAxes", "范围优化"),
            toggle("smooth", "平滑曲线"),
            num("lineWidth", "线条粗细", "px", { fallback: 2 }),
            toggle("showPoints", "显示数据点"),
            f("pointShape", "统一点形状", { kind: "select", options: [["circle", "圆点"], ["diamond", "菱形"], ["squareEmpty", "空心方块"], ["none", "无"]] as const }, { fallback: "diamond" }),
            num("linePointDiameter", "统一点大小", "px", { fallback: 14 }),
          ],
        }],
      },
      { id: "referenceLines", title: "辅助线", toggleKey: "referenceLinesEnabled", custom: "referenceLines" },
      {
        id: "zoom",
        title: "缩略轴",
        toggleKey: "showDataZoom",
        tabs: [
          { title: "基本设置", groups: ZOOM_BASIC_GROUPS },
          { title: "数据区域", groups: ZOOM_DATA_GROUPS },
        ],
      },
      {
        id: "axes",
        title: "轴",
        tabs: [
          { title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) },
          { title: "Y轴", groups: axisGroups(AXIS_KEY_MAPS.Y) },
          { title: "右侧Y轴", groups: axisGroups(AXIS_KEY_MAPS.Right) },
        ],
      },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: BASE_LEGEND_GROUPS },
      PATH_TOOLTIP,
      { id: "animation", title: "展示设置", groups: ANIMATION_GROUPS },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 9. 披萨图
  if (variant === "pizza") {
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "pizza-colors", title: "数据颜色", custom: "dataColors" },
      {
        id: "shape",
        title: "角度轴",
        groups: [{
          fields: [
            toggle("pizzaAxisLabel", "显示轴文本"),
            num("pizzaAxisOffset", "文本距轴线距离", "px", { fallback: 1 }),
            color("pizzaAxisLineColor", "轴线颜色", "#444854"),
            num("pizzaAxisLineWidth", "轴线宽度", "px", { fallback: 1 }),
            num("pizzaAxisLabelSize", "字体大小", "px", { fallback: 12 }),
            color("pizzaAxisLabelColor", "文字颜色", "#a9b1c9"),
            f("pizzaAxisLabelFamily", "字体", { kind: "font" }),
          ],
        }],
      },
      PIZZA_TOOLTIP,
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 10. 箱型图
  if (variant === "boxplot") {
    return [
      {
        id: "basic-settings",
        title: "基本设置",
        groups: [{ fields: [num("boxWidth", "图形宽度", "%", { fallback: 60 })] }],
      },
      { id: "box-colors", title: "数据颜色", custom: "dataColors" },
      {
        id: "shape",
        title: "图形形状",
        groups: [{
          fields: [
            f("categoryVisibilityMode", "显示样式", { kind: "radio", options: [["all", "显示全部"], ["custom", "自定义"]] as const }, { fallback: "all" }),
            num("visibleCategoryCount", "图形数量", "个", { fallback: 10, integer: true, when: (c) => c.categoryVisibilityMode === "custom" }),
            num("boxBorder", "图形边框宽度", "px", { fallback: 1 }),
            color("barBackgroundColor", "图形底色", "transparent"),
          ],
        }],
      },
      { id: "referenceLines", title: "辅助线", toggleKey: "referenceLinesEnabled", custom: "referenceLines" },
      {
        id: "zoom",
        title: "缩略轴",
        toggleKey: "showDataZoom",
        tabs: [
          { title: "缩略轴样式", groups: ZOOM_BOX_STYLE_GROUPS },
          { title: "缩略轴滑块", groups: ZOOM_BOX_SLIDER_GROUPS },
        ],
      },
      {
        id: "axes",
        title: "轴",
        tabs: [
          { title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) },
          { title: "Y轴", groups: axisGroups(AXIS_KEY_MAPS.Y) },
        ],
      },
      BASIC_TOOLTIP,
      { id: "animation", title: "展示设置", groups: ANIMATION_GROUPS },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 11. 子弹图
  if (variant === "bullet") {
    return [
      { id: "basic-settings", title: "基本设置" },
      {
        id: "scale",
        title: "刻度量表",
        tabs: [
          {
            title: "基本样式",
            groups: [{
              fields: [
                f("bulletRangeLabels", "范围标识", { kind: "seriesPalette" }),
                f("bulletRangeColors", "范围颜色", { kind: "seriesPalette" }),
                num("bulletCalibrationSpace", "刻度间距", "px", { fallback: 50 }),
              ],
            }],
          },
          {
            title: "最大范围",
            groups: [{
              fields: [
                toggle("bulletShowRangeLabels", "显示范围标识"),
                num("bulletAxisInterval", "标尺间隔", "", { fallback: 6 }),
              ],
            }],
          },
          {
            title: "主体数据条柱",
            groups: [{
              fields: [
                num("bulletActualWidth", "主体宽度", "px", { fallback: 11 }),
                color("bulletActualColor", "主体颜色", "#276fb9"),
                toggle("bulletActualTextVisible", "显示数值"),
                num("bulletActualFontSize", "字体大小", "px", { fallback: 14 }),
                color("bulletActualFontColor", "文字颜色", "#cccccc"),
                f("bulletActualUnit", "单位", { kind: "text" }),
              ],
            }],
          },
          {
            title: "副体数据条柱",
            groups: [{
              fields: [{ key: "bulletActualOrderWidth", label: "副体宽度", control: { kind: "number", min: 0, max: 200, unit: "px" }, fallback: 10 }],
            }],
          },
          {
            title: "主要标记标识",
            groups: [{
              fields: [
                num("bulletTargetWidth", "标记宽度", "px", { fallback: 34 }),
                num("bulletTargetStroke", "标记线宽", "px", { fallback: 3 }),
                color("bulletTargetColor", "标记颜色", "#2598ea"),
                toggle("bulletTargetTextVisible", "显示目标值"),
                num("bulletTargetFontSize", "字体大小", "px", { fallback: 14 }),
                color("bulletTargetFontColor", "文字颜色", "#cccccc"),
                f("bulletTargetUnit", "单位", { kind: "text" }),
              ],
            }],
          },
        ],
      },
      {
        id: "labels",
        title: "标题文字",
        groups: [{
          fields: [
            num("bulletCategoryFontSize", "字体大小", "px", { fallback: 14 }),
            color("bulletCategoryFontColor", "文字颜色", "#c4d5e7"),
          ],
        }],
      },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: BASE_LEGEND_GROUPS },
      BASIC_TOOLTIP,
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 12. 饼图族 (2D)
  if (["pie", "pieBasic", "pieRose"].includes(kind)) {
    const isDonut = kind === "pie"
    const isRoseRing = variant === "roseRing"
    const sections: KitSection[] = [
      { id: "basic-settings", title: "基本设置" },
      { id: "pie-colors", title: "数据颜色", custom: "dataColors" },
    ]
    if (isDonut) {
      sections.push({
        id: "highlight",
        title: "高亮设置",
        toggleKey: "pieHighlightEnabled",
        groups: [{ fields: RING_HIGHLIGHT }],
      })
      sections.push({
        id: "shape",
        title: "图形形状",
        tabs: [
          { title: "默认形状", groups: [{ fields: RING_SHAPE }] },
          { title: "装饰物", groups: [{ fields: RING_DECORATIONS }] },
        ],
      })
    } else if (isRoseRing) {
      sections.push({ id: "shape", title: "图形形状", groups: [{ fields: ROSE_RING_SHAPE }] })
    } else if (kind === "pieRose") {
      sections.push({ id: "shape", title: "图形形状", groups: [{ fields: ROSE_SHAPE }] })
    } else {
      sections.push({ id: "shape", title: "图形形状", groups: [{ fields: PIE_SHAPE }] })
    }
    const pieOutsideGroups = [
      { title: "数值格式", fields: PIE_LABEL_FORMAT },
      { title: "文字样式", fields: PIE_LABEL_TEXT },
    ]
    if (isDonut || isRoseRing) {
      const insideTypeOptions = isDonut
        ? ([["selected", "选中值"], ["max", "最大值"], ["min", "最小值"], ["total", "合计"]] as const)
        : ([["selected", "选中值"], ["max", "最大值"], ["min", "最小值"]] as const)
      sections.push({
        id: "labels",
        title: "图形文本",
        tabs: [
          { title: "外部", groups: pieOutsideGroups },
          {
            title: "内部",
            groups: [{
              fields: [
                f("pieInsideTextType", "文本类型", { kind: "select", options: insideTypeOptions }, { fallback: "selected" }),
                ...PIE_LABEL_INSIDE,
              ],
            }],
          },
        ],
      })
    } else {
      sections.push({
        id: "labels",
        title: "图形文本",
        groups: pieOutsideGroups,
      })
    }
    sections.push({ id: "legend", title: "图例", toggleKey: "showLegend", groups: LEGEND_GROUPS })
    sections.push(BASIC_TOOLTIP)
    sections.push({
      id: "animation",
      title: "展示设置",
      groups: [{
        fields: [
          toggle("playAnimation", "播放动画"),
          toggle("triggerDataLinkage", "触发数据联动"),
          num("animationDelay", "动画延迟时长", "秒", { fallback: 1 }),
          num("animationScrollDuration", "单个滚动持续时长", "秒", { fallback: 0.5 }),
          toggle("animationLoop", "循环播放动画"),
          num("animationInterval", "循环间隔", "秒", { fallback: 0 }),
        ],
      }],
    })
    sections.push({ id: "padding", title: "内边距", custom: "padding" })
    sections.push(...TAIL_SECTIONS)
    return sections
  }

  // 13. 百分比图
  if (variant === "progress") {
    return [
      {
        id: "basic-settings",
        title: "基本设置",
        ...(kitType === "widget.echarts.progress"
          ? {
              groups: [{
                fields: [
                  f("progressCategorySpotlight", "分类目标值", { kind: "radio", options: [["default", "默认"], ["custom", "自定义"]] as const }, { fallback: "default" }),
                  num("progressValue", "默认值", "", { fallback: 50, when: (c) => (c.progressCategorySpotlight ?? "default") === "default" }),
                  f("progressDataType", "数据类型", { kind: "radio", options: [["number", "数值"], ["percent", "占比"]] as const }, { fallback: "number", when: (c) => (c.progressCategorySpotlight ?? "default") !== "default" }),
                ],
              }],
            }
          : {}),
      },
      ...(kitType === "widget.echarts.progress" ? [{ id: "progress-colors", title: "数据颜色", custom: "dataColors" as const }] : []),
      { id: "labels", title: "图形文本", groups: [{ fields: PROGRESS_LABELS }] },
      { id: "shape", title: "图形形状", groups: [{ fields: PROGRESS_SHAPE }] },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 14. 仪表盘
  if (kind === "gauge") {
    const gaugeDial = chart.gaugeStartAngle !== undefined || chart.gaugeEndAngle !== undefined
      ? GAUGE_DIAL.map((field) => field.key === "startAngle" ? { ...field, key: "gaugeStartAngle" }
        : field.key === "endAngle" ? { ...field, key: "gaugeEndAngle" } : field)
      : GAUGE_DIAL
    return [
      {
        id: "basic-settings",
        title: "基本设置",
        groups: [{
          fields: [
            num("gaugeMax", "最大刻度", "", { fallback: 100 }),
            num("gaugeMin", "最小刻度", "", { fallback: 0 }),
            f("gaugeTickCount", "显示刻度数量", { kind: "number", min: 1, max: 100, integer: true }, { fallback: 10 }),
          ],
        }],
      },
      { id: "gauge-colors", title: "数据颜色", custom: "gaugeColors" },
      {
        id: "shape",
        title: "图形形状",
        tabs: [
          { title: "表盘设置", groups: [{ fields: gaugeDial }] },
          { title: "指针设置", groups: [{ fields: GAUGE_POINTER }] },
        ],
      },
      {
        id: "gauge-ticks",
        title: "表盘刻度",
        toggleKey: "gaugeShowScale",
        tabs: [
          { title: "显示刻度线", groups: [{ fields: GAUGE_TICKS }] },
          { title: "文字样式", groups: [{ fields: GAUGE_TICK_TEXT }] },
        ],
      },
      { id: "gauge-name", title: "名称字段", toggleKey: "gaugeShowName", groups: [{ fields: GAUGE_NAME }] },
      {
        id: "gauge-value",
        title: "数值字段",
        toggleKey: "gaugeShowValue",
        tabs: [
          { title: "数据格式", groups: [{ fields: GAUGE_VALUE_FORMAT }] },
          { title: "显示样式", groups: [{ fields: GAUGE_VALUE_STYLE }] },
        ],
      },
      {
        id: "gauge-percent",
        title: "百分比数值",
        toggleKey: "gaugeShowPercent",
        tabs: [
          { title: "数据格式", groups: [{ fields: GAUGE_PERCENT_FORMAT }] },
          { title: "显示样式", groups: [{ fields: GAUGE_PERCENT_STYLE }] },
        ],
      },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 15. 水球图
  if (kind === "waterball") {
    return [
      {
        id: "basic-settings",
        title: "基本设置",
        groups: [{
          fields: [
            f("waterCategorySpotlight", "分类目标值", { kind: "radio", options: [["default", "默认"], ["custom", "自定义"]] as const }, { fallback: "default" }),
            num("waterValue", "默认值", "", { fallback: 50, when: (c) => (c.waterCategorySpotlight ?? "default") === "default" }),
            f("waterDataType", "数据类型", { kind: "radio", options: [["number", "数值"], ["percent", "占比"]] as const }, { fallback: "percent", when: (c) => (c.waterCategorySpotlight ?? "default") !== "default" }),
          ],
        }],
      },
      { id: "water-colors", title: "数据颜色", custom: "dataColors" },
      { id: "labels", title: "图形文本", tabs: [{ title: "图形文本", groups: [{ fields: WATER_TEXT }] }] },
      { id: "shape", title: "图形形状", tabs: [{ title: "图形形状", groups: [{ fields: WATER_SHAPE }] }] },
      ...TAIL_SECTIONS,
    ]
  }

  // 16. 雷达图
  if (kind === "radar" || kind === "radarFilled") {
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "radar-colors", title: "数据颜色", custom: "dataColors" },
      { id: "shape", title: "图形形状", groups: [{ fields: RADAR_SHAPE }] },
      {
        id: "axes",
        title: "轴",
        tabs: [
          { title: "角度轴", groups: polarAxisGroups("angle") },
          { title: "径向轴", groups: polarAxisGroups("radius", { defaultEnable: false }) },
        ],
      },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: BASE_LEGEND_GROUPS },
      BASIC_TOOLTIP,
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 17a. 时间序列气泡图 (widget.echarts.punch)
  if (variant === "timeBubble") {
    const shapeFields = TIME_BUBBLE_SHAPE.map((field) => {
      const legacy = field.key === "bubbleMinDiameter" ? chart.bubbleMin : field.key === "bubbleMaxDiameter" ? chart.bubbleMax : undefined
      return typeof legacy === "number" ? { ...field, fallback: legacy * 2 } : field
    })
    return [
      {
        id: "basic-settings",
        title: "基本设置",
        groups: [{
          fields: [
            num("timeBubbleYear", "年份", "", { fallback: 2019, integer: true }),
          ],
        }],
      },
      { id: "scatter-colors", title: "数据颜色", custom: "dataColors" },
      { id: "shape", title: "图形形状", groups: [{ fields: shapeFields }] },
      {
        id: "axes",
        title: "轴",
        tabs: [
          { title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) },
          { title: "Y轴", groups: axisGroups(AXIS_KEY_MAPS.Y) },
        ],
      },
      BASIC_TOOLTIP,
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 17b. 散点图 & 气泡图
  if (kind === "scatter" || kind === "bubble") {
    const isBubble = kind === "bubble"
    const isLineBubble = variant === "lineBubble"
    const shapeFields: readonly ChartField[] = isBubble
      ? [...BUBBLE_SHAPE.map((field) => {
          const legacy = field.key === "bubbleMinDiameter" ? chart.bubbleMin : field.key === "bubbleMaxDiameter" ? chart.bubbleMax : undefined
          return typeof legacy === "number" ? { ...field, fallback: legacy * 2 } : field
        }), ...(isLineBubble ? LINE_BUBBLE_EXTRA : [])]
      : SCATTER_SHAPE.map((field) => field.key === "scatterPointDiameter" && typeof chart.pointRadius === "number"
          ? { ...field, fallback: chart.pointRadius * 2 }
          : field)
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "scatter-colors", title: "颜色", custom: "dataColors" },
      { id: "labels", title: "图形文本", tabs: [{ title: "图形文本", groups: [{ fields: SCATTER_TEXT }] }] },
      { id: "shape", title: "图形形状", groups: [{ fields: shapeFields }] },
      { id: "referenceLines", title: "辅助线", toggleKey: "referenceLinesEnabled", custom: "referenceLines" },
      {
        id: "zoom",
        title: "缩略轴",
        toggleKey: "showDataZoom",
        tabs: [
          { title: "基本设置", groups: ZOOM_BASIC_GROUPS },
          { title: "数据区域", groups: ZOOM_DATA_GROUPS },
        ],
      },
      {
        id: "axes",
        title: "轴",
        tabs: [
          { title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) },
          { title: "Y轴", groups: axisGroups(AXIS_KEY_MAPS.Y) },
        ],
      },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: BASE_LEGEND_GROUPS },
      UNIT_TOOLTIP,
      {
        id: "animation",
        title: "展示设置",
        groups: [{
          fields: [
            toggle("playAnimation", "播放动画"),
            toggle("triggerDataLinkage", "触发数据联动"),
            f("animationType", "动画类型", { kind: "radio", options: [["scroll", "滚动"], ["carousel", "轮播"]] as const }, { fallback: "carousel" }),
            num("animationDelay", "动画延迟时长", "秒", { fallback: 1 }),
            num("animationScrollDuration", "单个滚动持续时长", "秒", { fallback: 0.5 }),
            num("animationScrollHold", "单个滚动后停留时长", "秒", { fallback: 2 }),
            toggle("animationLoop", "循环播放动画"),
            num("animationInterval", "循环间隔", "秒", { fallback: 0 }),
          ],
        }],
      },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 18. 漏斗图
  if (kind === "funnel") {
    const isCompare = variant === "compareFunnel"
    const isSymmetric = variant === "symmetricFunnel"
    const funnelLabelStyle = (isCompare || isSymmetric
      ? FUNNEL_LABEL_STYLE.filter((field) => field.key !== "funnelLabelTextRow")
      : FUNNEL_LABEL_STYLE
    ).map((field) => {
      if (field.key !== "funnelLabelPosition") return field
      if (isCompare) {
        return f("funnelLabelPosition", "文本位置", { kind: "radio", options: [["left", "左侧"], ["inside", "内部"], ["right", "右侧"]] as const }, { fallback: "right" })
      }
      if (isSymmetric) {
        return f("funnelLabelPosition", "文本位置", { kind: "radio", options: [["inside", "内部"], ["outside", "外部"]] as const }, { fallback: "outside" })
      }
      return field
    })
    const funnelShape = isCompare
      ? FUNNEL_SHAPE.filter((field) => !["funnelShape", "funnelDirection", "funnelMargin"].includes(field.key))
      : isSymmetric
        ? FUNNEL_SHAPE.filter((field) => !["funnelShape", "funnelDirection"].includes(field.key))
        : FUNNEL_SHAPE.filter((field) => field.key !== "funnelMargin")
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "funnel-colors", title: "数据颜色", custom: "dataColors" },
      isCompare || isSymmetric
        ? {
            id: "labels",
            title: "图形文本",
            groups: [{ fields: [toggle("showLabels", "图形文本"), ...funnelLabelStyle] }],
          }
        : {
            id: "labels",
            title: "图形文本",
            tabs: [
              { title: "数值格式", groups: [{ fields: FUNNEL_LABEL_FORMAT }] },
              { title: "文字样式", groups: [{ fields: funnelLabelStyle }] },
            ],
          },
      { id: "shape", title: "图形形状", groups: [{ fields: funnelShape }] },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: isCompare || isSymmetric ? BASE_LEGEND_GROUPS : LEGEND_GROUPS },
      BASIC_TOOLTIP,
      ...(isCompare ? [] : [{ id: "padding", title: "内边距", custom: "padding" as const }]),
      ...TAIL_SECTIONS,
    ]
  }

  // 19. 热力图 & 色块图
  if (kind === "heatmap") {
    if (variant === "calendarHeatmap") {
      return [
        { id: "basic-settings", title: "基本设置", groups: [{ fields: [
          toggle("calendarCustomRange", "自定义时间范围"),
          f("calendarStart", "开始时间", { kind: "text", placeholder: "YYYY-MM-DD" }, { fallback: "2023-01-01", when: (c) => c.calendarCustomRange === true }),
          f("calendarEnd", "结束时间", { kind: "text", placeholder: "YYYY-MM-DD" }, { fallback: "2023-12-01", when: (c) => c.calendarCustomRange === true }),
          toggle("calendarShowYear", "显示整年", { fallback: true, when: (c) => c.calendarCustomRange !== true }),
        ] }] },
        { id: "heat-colors", title: "数据颜色", custom: "dataColors" },
        {
          id: "axes",
          title: "坐标轴文本",
          tabs: [
            { title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) },
            { title: "Y轴", groups: axisGroups(AXIS_KEY_MAPS.Y) },
          ],
        },
        { id: "calendar-separator", title: "月份分隔线", groups: [{ fields: [
          color("calendarSeparatorColor", "分隔线颜色", "#444854"),
          num("calendarSeparatorWidth", "分割线宽度", "px", { fallback: 1 }),
        ] }] },
        BASIC_TOOLTIP,
        { id: "padding", title: "内边距", custom: "padding" },
        ...TAIL_SECTIONS,
      ]
    }

    if (variant === "waffle") {
      return [
        { id: "basic-settings", title: "基本设置" },
        { id: "waffle-colors", title: "数据颜色", custom: "dataColors" },
        {
          id: "shape",
          title: "图形形状",
          groups: [{
            fields: [
              num("waffleSize", "图形大小", "px", { fallback: 13 }),
              num("waffleItemGap", "图形间隔", "px", { fallback: 20 }),
              toggle("waffleAutoGrid", "自动计算行列", { fallback: true }),
              num("heatColumns", "列数", "列", { fallback: 10, integer: true, when: (c) => c.waffleAutoGrid === false }),
              num("heatRows", "行数", "行", { fallback: 5, integer: true, when: (c) => c.waffleAutoGrid === false }),
              toggle("waffleSquare", "正方格"),
              toggle("waffleColumnMajor", "列优先"),
              num("waffleCornerRadius", "圆角半径", "px", { fallback: 0 }),
            ],
          }],
        },
        { id: "legend", title: "图例", toggleKey: "showLegend", groups: BASE_LEGEND_GROUPS },
        BASIC_TOOLTIP,
        { id: "padding", title: "内边距", custom: "padding" },
        ...TAIL_SECTIONS,
      ]
    }

    if (variant === "treemap") {
      return [
        { id: "basic-settings", title: "基本设置" },
        { id: "treemap-colors", title: "数据颜色", custom: "dataColors" },
        {
          id: "labels",
          title: "图形文本",
          groups: [{
            fields: [
              toggle("showLabels", "图形文本"),
              toggle("treemapShowValue", "显示数值"),
              {
                key: "labelFontFamily", label: "字体", control: { kind: "font" },
                extraKeys: ["labelSize", "labelBold", "labelItalic", "labelUnderline", "labelStrike"],
              },
              color("labelColor", "文字颜色", "#ffffff"),
            ],
          }],
        },
        {
          id: "shape",
          title: "矩形样式",
          groups: [{
            fields: [
              num("treemapSpacing", "矩形间距", "px", { fallback: 0 }),
              num("treemapBorderWidth", "边框宽度", "px", { fallback: 0 }),
              num("treemapBorderRadius", "边框圆角", "px", { fallback: 0 }),
              toggle("treemapBorderFollows", "边框颜色跟随图形"),
              num("treemapShadowBlur", "发光程度", "px", { fallback: 0 }),
              toggle("treemapShadowFollows", "发光颜色跟随图形"),
              f("treemapShadowOffset", "发光偏移", { kind: "xy", xKey: "treemapShadowOffset.0", yKey: "treemapShadowOffset.1", unit: "px" }),
            ],
          }],
        },
        BASIC_TOOLTIP,
        ...TAIL_SECTIONS,
      ]
    }

    if (variant === "colorRing" || variant === "polarHeatmap" || variant === "colorBlocks") {
      const isRingBlock = variant === "colorRing" || variant === "polarHeatmap"
      return [
        { id: "basic-settings", title: "基本设置" },
        { id: "colorblocks-colors", title: "数据颜色", custom: "dataColors" },
        ...(!isRingBlock
          ? [{
              id: "labels",
              title: "图形文本",
              groups: [{
                fields: [
                  toggle("showLabels", "图形文本"),
                  num("labelSize", "字体大小", "px", { fallback: 12 }),
                  color("labelColor", "文字颜色", "#ffffff"),
                  f("colorLumpUnit", "单位", { kind: "text" }),
                  num("colorLumpUnitFontSize", "单位字号", "px", { fallback: 12 }),
                  color("colorLumpUnitColor", "单位颜色", "#ffffff"),
                ],
              }],
            } satisfies KitSection]
          : []),
        {
          id: "axes",
          title: "轴",
          tabs: isRingBlock
            ? [
                {
                  title: "角度轴",
                  groups: [{
                    fields: [
                      toggle("polarHeatmapShowAngleAxis", "显示角度轴"),
                      num("polarHeatmapAngleOffset", "距轴线位置", "px", { fallback: 5 }),
                      num("polarHeatmapAngleFontSize", "字体大小", "px", { fallback: 12 }),
                      color("polarHeatmapAngleFontColor", "文字颜色", "#a9b1c9"),
                    ],
                  }],
                },
                {
                  title: "径向轴",
                  groups: [{
                    fields: [
                      toggle("polarHeatmapShowRadiusAxis", "显示径向轴"),
                      num("polarHeatmapRadiusOffset", "距轴线位置", "px", { fallback: 1 }),
                      num("polarHeatmapRadiusFontSize", "字体大小", "px", { fallback: 12 }),
                      color("polarHeatmapRadiusFontColor", "文字颜色", "#a9b1c9"),
                    ],
                  }],
                },
              ]
            : [
                { title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) },
                { title: "Y轴", groups: axisGroups(AXIS_KEY_MAPS.Y) },
              ],
        },
        BASIC_TOOLTIP,
        { id: "padding", title: "内边距", custom: "padding" },
        ...TAIL_SECTIONS,
      ]
    }

    // 基础热力图
    return [
      {
        id: "basic-settings",
        title: "基本设置",
        groups: [{
          fields: [
            num("heatmapMax", "最大值", "", { fallback: 1 }),
            num("heatmapMin", "最小值", "", { fallback: 0 }),
          ],
        }],
      },
      { id: "heat-colors", title: "数据颜色", custom: "dataColors" },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: [{ fields: HEATMAP_LEGEND }] },
      BASIC_TOOLTIP,
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 20. 3D 柱状图
  if (kind === "bar3dGrouped" || kind === "bar3dStacked") {
    const bar3dShape = kind === "bar3dStacked"
      ? BAR3D_SHAPE.filter((field) => field.key !== "bar3dSpacing")
      : BAR3D_SHAPE
    return [
      { id: "basic-settings", title: "基本设置" },
      { id: "colors", title: "颜色", custom: "seriesColors" },
      { id: "labels", title: "图形文本", tabs: [{ title: "柱形文本", groups: [{ fields: BAR3D_LABELS }] }] },
      { id: "shape", title: "图形形状", tabs: [{ title: "基本形状", groups: [{ fields: bar3dShape }] }] },
      { id: "referenceLines", title: "辅助线", toggleKey: "referenceLinesEnabled", custom: "referenceLines" },
      {
        id: "zoom",
        title: "缩略轴",
        toggleKey: "showDataZoom",
        tabs: [
          { title: "基本设置", groups: ZOOM_BASIC_GROUPS },
          { title: "数据区域", groups: ZOOM_DATA_GROUPS },
        ],
      },
      {
        id: "axes",
        title: "轴",
        tabs: [
          { title: "X轴", groups: axisGroups(AXIS_KEY_MAPS.X) },
          { title: "Y轴", groups: axisGroups(AXIS_KEY_MAPS.Y) },
        ],
      },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: BASE_LEGEND_GROUPS },
      BAR3D_TOOLTIP,
      { id: "animation", title: "展示设置", groups: ANIMATION_GROUPS },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  // 21. 3D 饼图族
  if (["pie3d", "donut3d", "rose3d", "roseRing3d"].includes(kind)) {
    const shapeFields = [
      ...PIE3D_SHAPE.map((field) =>
        field.key === "pie3dUpliftHeight" && kind !== "rose3d"
          ? { ...field, fallback: 30 }
          : field,
      ),
      ...(kind === "donut3d"
        ? [num("pie3dInnerRatio", "圆环占比", "%", { fallback: 30 })]
        : []),
      ...(kind === "roseRing3d"
        ? [
            num("pie3dInnerMultiple", "图形倍数", "倍", { fallback: 6 }),
            num("pie3dInnerRatio", "环形比例", "%", { fallback: 50 }),
          ]
        : []),
    ]
    const labelFields = PIE3D_LABELS.map((field) =>
      field.key === "pie3dLabelCenterDistance" && kind === "pie3d"
        ? { ...field, fallback: 73 }
        : field,
    )
    return [
      { id: "basic-settings", title: "基本设置", groups: [{ fields: [
        toggle("webglOptimize", "webGL优化", { fallback: true }),
      ] }] },
      { id: "pie3d-colors", title: "数据颜色", custom: "dataColors" },
      { id: "shape", title: "图形形状", groups: [{ fields: shapeFields }] },
      { id: "labels", title: "图形文本", toggleKey: "pie3dLabelEnabled", groups: [{ fields: labelFields }] },
      { id: "legend", title: "图例", toggleKey: "showLegend", groups: LEGEND_GROUPS },
      BASIC_TOOLTIP,
      { id: "animation", title: "展示设置", groups: ANIMATION_GROUPS },
      { id: "padding", title: "内边距", custom: "padding" },
      ...TAIL_SECTIONS,
    ]
  }

  return null
}
