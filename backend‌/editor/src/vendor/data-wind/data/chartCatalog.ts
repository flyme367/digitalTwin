import { widgetNode, type WidgetKind } from "./editor";
import { tGroupedBarColor, tGroupedBarData } from "./tGroupedBar";
import { columnChartOptions, columnChartType, isRangeColumnType } from "./columnChart";
import { chartExample, chartExamples, gradientStackScript } from "./chartExamples";
import {
  bubbleCaseRows, bubbleCaseSize, glazedGoldBarBubble1Defaults, glazedGoldBarBubble1Label, glazedGoldBubble1Defaults,
  glazedGoldBubble1Label, glazedGoldBubble2Defaults, glazedGoldBubble2Label, springBlueBarBubble1Defaults,
  springBlueBarBubble1Label, springBlueBubble1Defaults, springBlueBubble1Label, starBlueBubbleDefaults,
  starBlueBubbleLabel, starBlueBubblePreset, starBluePulseDefaults, starBluePulseLabel, violetBubble1Defaults,
  violetBubble1Label, violetBubble2Defaults, violetBubble2Label,
} from "./bubbleBars";
import {
  dynamicBarHorizontalDefaults, dynamicBarHorizontalRows, dynamicBarHorizontalSize,
  gradientGroupedBarHorizontalDefaults, gradientGroupedBarHorizontalRows, gradientGroupedBarHorizontalSize,
  percentStackedBarHorizontalDefaults, percentStackedBarHorizontalRows,
  rangeBarHorizontalDefaults, rangeBarHorizontalRows,
  stackedBar2HorizontalDefaults, stackedBar2HorizontalRows,
  stackedBar3HorizontalDefaults, stackedBar3HorizontalRows,
  standardHorizontalBarSize, tGroupedBarHorizontalDefaults, tGroupedBarHorizontalRows,
  tGroupedBarHorizontalSize,
} from "./horizontalBars";
import { lineAreaPresets, type LineAreaPreset, type LineAreaSlug } from "./lineAreaPresets";
import { circularFunnelPresets, type CircularFunnelPreset, type CircularFunnelSlug } from "./circularFunnelPresets";
import { heat3dPresets, type Heat3dPreset, type Heat3dSlug } from "./heat3dPresets";
import { otherSyncedCatalogOrder, otherSyncedPresets, type OtherSyncedPreset } from "./otherSyncedPresets";

export { starBlueBubbleShape } from "./bubbleBars";

export interface ChartCatalogEntry {
  kind: WidgetKind;
  label: string;
  category: string;
  /** A palette preset is saved with each node; it never changes another chart. */
  chart?: Record<string, unknown>;
  series?: 1 | 2 | 3;
  color?: string;
  thumbnail?: string;
  darkOnly?: boolean;
}

export const chartCategories = [
  "全部", "柱状图", "条形图", "折线图", "面积图", "双轴图", "百分比图", "雷达图",
  "饼图", "散点图", "仪表盘", "水球图", "漏斗图", "热力图", "色块图", "3D图表", "其他",
] as const;

export const lightChartCategories = [
  "全部", "条形图", "柱状图",
  ...chartCategories.filter((c) => c !== "全部" && c !== "柱状图" && c !== "条形图"),
] as const;

export function chartCategoriesForTheme(theme: "dark" | "light" | "asset" = "dark"): readonly string[] {
  return theme === "light" ? lightChartCategories : chartCategories;
}

export const DARK_ONLY_CHART_LABELS: ReadonlySet<string> = new Set([
  // 柱状图 (7)
  starBluePulseLabel,
  starBlueBubbleLabel,
  glazedGoldBubble1Label,
  glazedGoldBubble2Label,
  violetBubble1Label,
  violetBubble2Label,
  springBlueBubble1Label,
  // 条形图 (4)
  "基础区间条形图",
  "动态条形图",
  glazedGoldBarBubble1Label,
  springBlueBarBubble1Label,
  // 漏斗图 (1)
  "基础对称漏斗图",
  // 热力图 (1)
  "基础热力图",
  // 色块图 (1)
  "基础矩形图",
  // 其他 (7)
  "基础玉珏图",
  "基础披萨图",
  "ECharts二开基础示例",
  "雨量关系图",
  "柱形雨量图",
  "图形柱状图",
  "旭日图",
]);

const cartesianKinds = new Set<WidgetKind>([
  "bar", "barGradient", "barGrouped", "barStacked", "barPercent", "barHorizontal", "barHorizontalStacked",
  "line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked", "dualAxis", "scatter", "bubble",
  "bar3dGrouped", "bar3dStacked",
]);
const pieKinds = new Set<WidgetKind>(["pie", "pieBasic", "pieRose", "pie3d", "donut3d", "rose3d", "roseRing3d"]);

export const chartHasAxes = (kind: WidgetKind, variant: string) => cartesianKinds.has(kind)
  && !["polarBar", "colorRing", "sankey", "pathAnimation"].includes(variant);

export const chartHasLegend = (kind: WidgetKind, variant: string) =>
  (chartHasAxes(kind, variant) || pieKinds.has(kind)
    || kind === "radar" || kind === "radarFilled" || kind === "funnel" || variant === "waffle"
    || (kind === "heatmap" && (!variant || variant === "heatmap")))
  && !["boxplot", "pathAnimation", "sunburst", "dynamicBar", "pizza", "colorRing", "colorBlocks", "timeBubble"].includes(variant);

/** Indices of the top, right, bottom and left values in the saved padding arrays. */
export function chartPaddingOrder(kind: WidgetKind, options: Record<string, unknown>) {
  const leftFirst = typeof options.horizontalPreset === "string"
    || ["line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked", "dualAxis", "funnel"].includes(kind)
    || ["stream", "rainBars", "rainRelation", "jade", "sankey", "pizza", "gantt", "path"].includes(String(options.variant ?? ""));
  return leftFirst ? [1, 2, 3, 0] as const : [0, 1, 2, 3] as const;
}

/** The properties panel and interaction actions use the same chart-type capabilities. */
export function chartCapabilities(kind: WidgetKind, chart: Record<string, unknown>) {
  const variant = String(chart.variant ?? "");
  const polar = variant === "polarBar";
  const sankey = variant === "sankey";
  const animated = variant === "pathAnimation" || variant === "dynamicBar";
  const cartesian = chartHasAxes(kind, variant);
  const bars = !polar && !sankey && variant !== "gantt" && (kind.startsWith("bar") || kind === "dualAxis");
  const lines = ["line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked", "dualAxis"].includes(kind);
  const pies = pieKinds.has(kind);
  const pie2d = polar || ["pie", "pieBasic", "pieRose"].includes(kind);
  const pie3d = ["pie3d", "donut3d", "rose3d", "roseRing3d"].includes(kind);
  const ring = kind === "pie" || variant === "roseRing";
  const progress = variant === "progress";
  const gauge = kind === "gauge" && !progress;
  const heat = kind === "heatmap" && !polar && !["treemap", "colorRing"].includes(variant);
  const radar = (kind === "radar" || kind === "radarFilled") && variant !== "pizza";
  const canLabel = cartesian && variant !== "bullet" || pie2d || pie3d || progress || gauge
    || kind === "waterball" || radar || heat || kind === "funnel" || variant === "treemap"
    || polar || sankey || variant === "pizza" || variant === "colorRing";
  const hasLegend = chartHasLegend(kind, variant);
  const labelsByDefault = kind === "heatmap" || kind === "funnel" || sankey || variant === "pizza"
    || progress || kind === "waterball";
  const nameLabels = sankey || variant === "sunburst" || (variant === "path" && chart.pathLabelMode !== "value");
  return { variant, polar, sankey, animated, cartesian, bars, lines, pies, pie2d, pie3d, ring,
    progress, gauge, heat, radar, canLabel, hasLegend, labelsByDefault, nameLabels };
}

/** These widgets share the ordinary 2D Cartesian drawing path. */
export function chartRegularCartesian(kind: WidgetKind, chart: Record<string, unknown>): boolean {
  const variant = String(chart.variant ?? "");
  const timeSeriesBubble = kind === "bubble" && variant === "timeBubble";
  return chartHasAxes(kind, variant) && !kind.startsWith("bar3d")
    && (!(["scatter", "bubble"].includes(kind)) || timeSeriesBubble)
    && !["waterfall", "stream", "boxplot", "bullet", "path", "dynamicBar", "gantt"].includes(String(chart.variant));
}

/** Numeric axis that supports signed values and an explicit range. */
export function chartSignedScaleAxis(kind: WidgetKind, chart: Record<string, unknown>): "X" | "Y" | undefined {
  if (!chartRegularCartesian(kind, chart) && chart.variant !== "waterfall") return undefined;
  if (kind === "barHorizontal" || kind === "barHorizontalStacked") return "X";
  return ["line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked", "dualAxis", "bar", "barGradient", "barGrouped", "barStacked"].includes(kind)
    ? "Y" : undefined;
}

const NON_RANKING_VARIANTS = new Set([
  "rangeArea", "rangeBar", "horizontalRange", "horizontalPercent", "histogram", "waterfall",
]);

const NON_RANKING_KIT_TYPES = new Set([
  "widget.echarts.histogram",
  "widget.echarts.bar-percent",
  "widget.echarts.column-percent",
  "widget.echarts.interval-histogram",
  "widget.echarts.interval-graph",
  "widget.echarts.area-interval",
  "widget.echarts.waterfall",
]);

/** The ordinary Cartesian renderer can paint a ranking label for each category. */
export function chartSupportsRanking(kind: WidgetKind, chart: Record<string, unknown>, kitTypeArg?: string): boolean {
  const kitType = kitTypeArg || (typeof chart.kitType === "string" ? chart.kitType : "");
  return chartRegularCartesian(kind, chart) && kind !== "scatter" && kind !== "bubble" && kind !== "barPercent"
    && !NON_RANKING_VARIANTS.has(String(chart.variant ?? ""))
    && !NON_RANKING_KIT_TYPES.has(kitType);
}

/** Expose only chart settings that are rendered by the matching chart configuration. */
export function chartSettingKeys(kind: WidgetKind, chart: Record<string, unknown>): Set<string> {
  const c = chartCapabilities(kind, chart);
  const keys = new Set(["showTooltip", "tooltipBackground", "tooltipBackgroundBlur", "tooltipTextColor", "tooltipFontSize",
    "tooltipPaddingX", "tooltipPaddingY", "tooltipRadius", "tooltipShowIcon", "tooltipPosition",
    "tooltipBackgroundImage", "tooltipFormat", "tooltipComma", "tooltipDecimals", "tooltipPadZeros",
    "tooltipNameColor", "tooltipNameSize", "tooltipShowTitle", "tooltipTitleColor", "tooltipTitleSize",
    "tooltipShowUnitName", "tooltipUnit", "tooltipUnitColor", "tooltipUnitSize"]);
  if (c.gauge) keys.delete("showTooltip");
  const add = (...items: string[]) => items.forEach(item => keys.add(item));
  if (c.variant === "bullet") add("bulletAxisInterval", "bulletShowRangeLabels", "bulletActualColor",
    "bulletTargetColor", "bulletActualWidth", "bulletTargetWidth", "bulletTargetStroke",
    "bulletActualOrderWidth", "bulletCalibrationSpace", "bulletActualTextVisible",
    "bulletActualFontSize", "bulletActualFontColor", "bulletActualUnit", "bulletTargetTextVisible",
    "bulletTargetFontSize", "bulletTargetFontColor", "bulletTargetUnit");
  if (c.variant === "pathAnimation") add("pathFit", "pathClosed", "pathLoop", "pathMarker",
    "pathShape", "pathLineColor", "pathLineWidth", "svgPathD", "pointRadius", "graphAutoRotation",
    "pathMarkerColor", "pathTrailLength", "pathTrailWidth");
  if (c.variant === "rainBars") add("rainBarGap", "axisInverseY");
  if (c.variant === "rainBars" || c.variant === "rainRelation") add("rightAxisInverse");
  if (c.variant === "rainRelation") add("axisShowAllLabelsX");
  if (c.variant === "sunburst") add("sunburstDepth", "innerRadius", "sunburstLabelRotate",
    "labelFontFamily", "sunburstLabelTemplate", "sunburstMinLabelAngle");
  if (c.polar) add("showXAxis", "showYAxis", "showAxisLabelX", "showAxisLabelY",
    "axisFontFamilyX", "axisFontFamilyY", "xAxisFontSize", "yAxisFontSize", "axisColorX", "axisColorY",
    "xLabelOffset", "yLabelOffset", "axisLabelRotateX", "showGridX", "showGridY",
    "gridStyleX", "gridStyleY", "gridColorX", "gridColorY", "gridWidthX", "gridWidthY", "gridDashX", "gridDashY",
    "showAxisLineY", "axisLineStyleY", "axisLineColorY", "axisLineWidthY", "showAxisTicksY",
    "axisTickColorY", "axisTickWidthY", "axisTickLengthY", "axisValueFormatY", "axisDecimalsY",
    "axisRangeModeY", "axisMinY", "axisMaxY", "axisIntervalModeY", "axisIntervalY");
  if (c.bars && c.variant !== "bullet") {
    add("barWidth");
    if (c.variant === "bubbleBars" || c.variant === "horizontalBubble") add("barBubbleAnimation", "barBubblePeriod");
    if (kind !== "barGradient" && chart.gradient !== true
      && !["bubbleBars", "horizontalBubble", "boxplot", "bullet", "pictorial"].includes(c.variant)) add("barRadius");
    if (!["histogram", "polarBar", "boxplot", "gantt"].includes(c.variant)) {
      add("kitPadding", "playAnimation", "triggerDataLinkage", "animationType", "animationCarouselType", "animationDelay",
        "animationRowHold", "animationScrollDuration", "animationScrollHold", "animationLoop", "animationInterval");
      if (c.variant !== "dynamicBar") {
        add("tooltipShadowColor", "tooltipPointerShadowBlur", "tooltipPointerShadowColor", "tooltipPointerShadowOffset");
      }
    }
  }
  if (kind === "bar3dGrouped" || kind === "bar3dStacked") {
    add("categoryVisibilityMode", "visibleCategoryCount", "zeroRemoval", "bar3dBaseZero",
      "bar3dBorderWidth", "bar3dColorFollowShape", "bar3dUnselectedOpacity", "bar3dShape",
      "bar3dSpacing", "bar3dBarGap", "bar3dFaceColors", "bar3dBackgroundFront", "bar3dBackgroundSide",
      "bar3dBackgroundTop", "bar3dHighlightEnabled", "bar3dHighlights");
    add("referenceLines", "kitPadding", "labelPosition", "labelSpacing", "labelVerticalOffset",
      "labelOffsetX", "hideZeroLabels", "labelShowCategory", "labelUnitSize", "labelUnitColor", "labelFormat",
      "decimals", "labelPadZeros", "labelSize", "labelColor", "labelColorMode", "labelAlign",
      "labelTilt", "labelFontFamily", "labelUnitFontFamily");
    add("showDataZoom", "zoomStart", "zoomEnd", "zoomHeight", "zoomBottom", "zoomForeground",
      "zoomBackground", "zoomBorderColor", "zoomSliderHeight", "zoomSliderColor", "zoomHandleSize",
      "zoomHandleColor", "zoomDataLineWidth", "zoomDataLineColor", "zoomDataAreaColor",
      "zoomSelectedLineColor", "zoomSelectedAreaColor");
    add("playAnimation", "triggerDataLinkage", "animationType", "animationCarouselType", "animationDelay",
      "animationScrollDuration", "animationScrollHold", "animationRowHold", "animationLoop",
      "animationInterval",
      "tooltipShadowColor", "tooltipPointerShadowBlur", "tooltipPointerShadowColor", "tooltipPointerShadowOffset");
    for (const axis of ["X", "Y"]) add(...[
      "axisColor", "axisFontSize",
      "showGrid", "gridColor", "gridStyle", "gridWidth", "gridDash", "showAxisLabel", "showAxisLine",
      "axisLineStyle", "axisLineColor", "axisLineWidth", "showAxisTicks", "axisTickColor", "axisTickWidth",
      "axisTickLength", "showAxisName", "axisName", "axisNameFontSize", "axisNameColor", "axisNameGap",
      "axisLabelRotate", "axisFontFamily", "axisBold", "axisItalic", "axisUnderline", "axisStrike",
      "axisLabelOverflow", "axisLabelMaxWidth", "axisLabelShadowColor", "axisLabelShadowBlur",
      "axisLabelShadowOffset",
    ].map(key => `${key}${axis}`));
    add("axisRangeModeY", "axisMinY", "axisMaxY", "axisIntervalModeY", "axisIntervalY",
      "axisValueFormatY", "axisValueScaleY", "axisDecimalsY", "axisPadZerosY");
  }
  if (c.lines) {
    const riverStream = c.variant === "stream" && chart.streamMode !== "stacked";
    if (riverStream) {
      add("smooth", "riverTopDown", "riverTop", "riverBottom", "riverBorder", "riverBorderColor",
        "categoryVisibilityMode", "visibleCategoryCount",
        "showAxisLineX", "axisLineColorX", "axisLineWidthX", "showAxisLabelX",
        "showGridX", "gridStyleX", "gridDashX", "gridColorX", "gridWidthX");
    } else {
      add("lineWidth", "smooth", "showPoints", "pointRadius", "linePointDiameter");
    }
    if (chartRegularCartesian(kind, chart)) {
      add("lineShadowColor", "lineShadowBlur", "pointImage", "pointShadowColor", "pointShadowBlur",
        "playAnimation", "triggerDataLinkage", "animationType", "animationCarouselType",
        "animationDelay", "animationRowHold", "animationScrollDuration", "animationScrollHold",
        "animationLoop", "animationInterval");
    }
    if (chartRegularCartesian(kind, chart) && kind !== "dualAxis") {
      add("zeroRemoval", "zeroRemovalMode", "seriesStyleEnabled", "seriesStyles", "flowEnabled", "labelEmphasisShow", "boundaryGap", "kitPadding");
      if (chart.variant !== "rangeArea") add("categoryVisibilityMode", "visibleCategoryCount");
    }
    if (kind === "dualAxis" && c.variant !== "rainBars") {
      add("categoryVisibilityMode", "visibleCategoryCount", "barWidthMode", "zeroRemoval",
        "barShape", "barSegmentCount", "barBackgroundRadius", "barBackgroundColor", "barBackgroundFromZero",
        c.variant === "dualStacked" ? "barStackGap" : "barGroupGap",
        "barBorderWidth", "barBorderColorFollowShape", "barBorderColor",
        "barBackgroundBorderWidth", "barBackgroundBorderColor",
        "barTopShape", "barTopShapePosition", "barTopShapeType", "barTopShapeHeight",
        "barTopShapeTopWidth", "barTopShapeBottomWidth", "barTopShapeRadius",
        "barTopShapeImageCommon", "barTopShapeImageUrl", "barTopShapeHighlightImageUrl",
        "barTopShapeImageWidth", "barTopShapeImageHeight", "barTopShapeImageOpacity",
        "barTopShapeColorMode", "barTopShapeColor", "barTopShapeDistance",
        "barTextureImageUrl", "barTextureImageAnimation", "barTextureImageAnimationDuration",
        "chartHighlightEnabled", "labelAlign",
        "tooltipShadowColor", "tooltipPointerShadowBlur", "tooltipPointerShadowColor", "tooltipPointerShadowOffset");
    }
    if (!riverStream && c.variant !== "pathAnimation" && chart.streamMode !== "stacked") add("lineStyle", "pointShape");
    if (kind.startsWith("area") && c.variant !== "rangeArea") add("fillOpacity", "areaColors");
    if (c.variant === "rangeArea") add("intervalColor", "rangeAreaCenterValue");
  }
  if (kind === "scatter" || c.variant === "pizza") add("pointRadius");
  if (kind === "scatter") add("scatterPointDiameter", "scatterShowPoints", "scatterStrokeWidth", "scatterStrokeColor",
    "pointShadowColor", "pointShadowBlur", "categoryVisibilityMode", "visibleCategoryCount");
  if (c.variant === "pizza") add("pizzaSliceMode", "radarLevels", "pizzaAxisLabel", "pizzaAxisOffset",
    "pizzaAxisLineColor", "pizzaAxisLineWidth", "pizzaAxisLabelSize", "pizzaAxisLabelColor", "pizzaAxisLabelFamily",
    "pizzaAxisLabelBold", "pizzaAxisLabelItalic");
  if (kind === "bubble") add(...(chart.bubbleSizeData === true ? ["bubbleMin", "bubbleMax", "bubbleMinDiameter", "bubbleMaxDiameter"] : ["bubbleScale"]),
    "bubbleStrokeWidth", "bubbleStrokeColor", "pointShadowColor", "pointShadowBlur",
    "categoryVisibilityMode", "visibleCategoryCount");
  if (c.variant === "timeBubble") add("timeBubbleYear");
  if (kind === "scatter" || kind === "bubble") {
    add("showDataZoom", "zoomStart", "zoomEnd", "zoomHeight", "zoomBottom", "zoomForeground",
      "zoomBackground", "zoomBorderColor", "zoomSliderHeight", "zoomSliderColor", "zoomHandleSize",
      "zoomHandleColor", "zoomDataLineWidth", "zoomDataLineColor", "zoomDataAreaColor",
      "zoomSelectedLineColor", "zoomSelectedAreaColor",
      "labelFormat", "labelColorMode", "labelTilt", "labelOffsetX", "labelOffsetY",
      "labelUnitSize", "labelUnitColor",
      "showGridX", "showGridY", "gridColorX", "gridColorY",
      "xAxisFontSize", "yAxisFontSize", "xAxisColor", "yAxisColor", "xLabelOffset", "yLabelOffset",
      "axisValueFormatY", "axisValueScaleY", "axisDecimalsY", "axisPadZerosY",
      "axisRangeModeY", "axisMinY", "axisMaxY", "axisIntervalModeY", "axisIntervalY");
    for (const axis of ["X", "Y"]) add(...["gridStyle", "gridWidth", "gridDash", "showAxisLabel",
      "showAxisLine", "axisLineStyle", "axisLineColor", "axisLineWidth", "showAxisTicks",
      "axisTickColor", "axisTickWidth", "axisTickLength", "showAxisName", "axisName", "axisNameFontSize",
      "axisNameColor", "axisNameGap", "axisLabelRotate", "axisFontFamily", "axisBold", "axisItalic", "axisUnderline",
      "axisStrike", "axisLabelOverflow", "axisLabelMaxWidth", "axisLabelShadowColor", "axisLabelShadowBlur"].map(key => `${key}${axis}`));
  }
  if (c.variant === "lineBubble") add("lineWidth", "lineStyle", "showStemLines", "stemLineColor");
  if (c.pie2d || c.gauge || c.progress) add("startAngle", "endAngle");
  if (c.pie2d) add("segmentGap");
  if (c.variant === "jade") add("radialInnerRadius", "radialOuterRadius", "radialColumnWidth",
    "radialInnerToOuter", "radialShowTrack", "radialMaxValue",
    "radialPointEnabled", "radialPointRadius", "radialSelectedColor", "playAnimation",
    "triggerDataLinkage", "animationCarouselType", "animationDelay", "animationRowHold",
    "animationLoop", "animationInterval");
  if (["pie", "pieBasic", "pieRose"].includes(kind) && c.variant !== "jade" && c.variant !== "sunburst") {
    add("pieSize", "pieBorderWidth", "pieBorderColor", "pieBorderColors", "labelFormat", "triggerDataLinkage",
      "playAnimation", "animationDelay", "animationRowHold", "animationLoop", "animationInterval",
      "pieLabelPosition", "pieLabelNameOutside", "pieLabelValueOutside", "pieLabelNameInside",
      "pieLabelValueInside", "pieLabelOutsideFormat", "pieLabelInsideFormat", "pieLabelOutsideDecimals",
      "pieLabelInsideDecimals", "pieLabelOutsidePadZeros", "pieLabelInsidePadZeros", "pieLabelSpacing",
      "pieLabelOutsideUnit", "pieLabelInsideUnit", "pieLabelOutsideMultiline", "pieLabelInsideUnitNewline",
      "pieLabelNameSizeOutside", "pieLabelNameColorOutside", "pieLabelValueSizeOutside", "pieLabelValueColorOutside",
      "pieLabelUnitSizeOutside", "pieLabelUnitColorOutside",
      "pieLabelNameSizeInside", "pieLabelNameColorInside", "pieLabelValueSizeInside", "pieLabelValueColorInside",
      "pieLabelUnitSizeInside", "pieLabelUnitColorInside",
      "pieLegendValueVisible", "pieLegendValueFormat", "pieLegendValueDecimals", "pieLegendValuePadZeros",
      "pieLegendValueUnit", "pieLegendValuePadding", "pieLegendUnitPadding",
      "pieLegendValueFontSize", "pieLegendValueFontColor", "pieLegendValueFontFamily",
      "pieLegendValueBold", "pieLegendValueItalic", "pieLegendValueUnderline", "pieLegendValueStrike",
      "pieLegendUnitFontSize", "pieLegendUnitFontColor", "pieLegendUnitFontFamily",
      "pieLegendUnitBold", "pieLegendUnitItalic", "pieLegendUnitUnderline", "pieLegendUnitStrike");
    if (kind === "pie") add("pieShowCenterSum", "pieCenterSumLabel");
    if (kind === "pieRose") add("pieRoseBackgroundColor");
    if (c.ring) add("pieRingRatio", "pieRingType", "pieRingBackgroundSize", "pieRingBackgroundColor",
      "pieDecorationShow", "pieDecorationType", "pieDecorationImageUrl", "pieDecorationImageWidth",
      "pieDecorationImageHeight", "pieDecorationInnerRadius", "pieDecorationOuterRadius",
      "pieDecorationOpacity", "pieDecorationRotationDirection", "pieDecorationRotationSpeed",
      "pieHighlightEnabled", "pieHighlightColorCustom",
      "pieHighlightColor", "pieHighlightFollowColor", "pieHighlightWidthType", "pieHighlightWidth",
      "pieGlowColorCustom", "pieGlowColor", "pieGlowBlur");
  }
  if (c.pie3d) add("webglOptimize", "pie3dOptimizeMesh", "pie3dStartAngle", "pie3dEndAngle", "pie3dSize", "pie3dDepth", "pie3dUpliftAngle",
    "pie3dUpliftHeight", "pie3dInnerRatio", "pie3dBackgroundColor", "pie3dBorderWidth",
    "pie3dBorderColor", "pie3dBorderColors", "playAnimation", "triggerDataLinkage", "animationDelay",
    "animationScrollDuration", "animationLoop", "animationInterval",
    ...(kind === "donut3d" ? ["pie3dShowCenterSum"] : []),
    ...(kind === "roseRing3d" ? ["pie3dInnerMultiple"] : []),
    "pie3dLabelEnabled", "pie3dLabelPosition", "pie3dLabelNameInside", "pie3dLabelNameOutside",
    "pie3dLabelValueInside", "pie3dLabelValueOutside", "pie3dLabelNewline", "pie3dLabelFormat", "pie3dLabelDecimals",
    "pie3dLabelPadZeros", "pie3dLabelUnit", "pie3dLabelCenterDistance", "pie3dLabelOffsetY",
    "pie3dLabelNameTruncate", "pie3dLabelNameMaxLength", "pie3dLabelAutoAlign", "pie3dLabelAutoLine",
    "pie3dLabelAutoVerticalDistance", "pie3dLabelAutoHorizontalDistance",
    "pie3dLabelLineWidth", "pie3dLabelLineFirstLength", "pie3dLabelLineSecondLength",
    "pie3dLabelLineColor", "pie3dLabelLineColors",
    "pie3dLabelFontSize", "pie3dLabelFontFamily", "pie3dLabelColor",
    "pie3dLabelNameFontSize", "pie3dLabelNameFontFamily", "pie3dLabelNameColor");
  if (kind === "pie3d" || kind === "donut3d") add("labelSpacing");
  if (c.ring && c.variant !== "jade") add("innerRadius");
  if (c.progress) add("progressShape", "progressFillShape", "progressValue", "progressDataType",
    "progressCategorySpotlight", "progressBackground", "progressRadius", "progressRingWidth",
    "progressRingType", "progressRingSpacing", "progressBurstCount", "progressBurstGap",
    "progressBurstBackground", "progressEndPointEnabled", "progressEndPointImage", "progressEndPointImageWidth",
    "progressEndPointImageHeight", "progressLabelFormat",
    "progressLabelPosition", "progressLabelOffset", "labelOffsetX", "labelOffsetY",
    "progressLabelColorMode", "progressLabelShadowColor", "progressLabelShadowBlur",
    "gaugeWidth");
  if (c.gauge) add("gaugeMin", "gaugeMax", "gaugeWidth", "gaugeSize", "gaugeStyle", "gaugeAxisShape",
    "gaugeStartAngle", "gaugeEndAngle",
    "gaugeScaleSections", "gaugeTickCount",
    "gaugeFillByValue", "gaugeBurstWidth", "gaugeBurstLength", "gaugeShowScale", "gaugeScaleStep",
    "gaugeScalePercent", "gaugeScaleColorFollow", "gaugeScaleFontSize", "gaugeScaleFontColor",
    "gaugeScaleTextOffset", "gaugeScaleDecimals", "gaugeScalePadZeros", "gaugeShowTicks", "gaugeTickColor",
    "gaugeTickWidth", "gaugeTickLength", "gaugeShowPointer", "gaugePointerColorType", "gaugePointerColor",
    "gaugePointerCapColor", "gaugePointerType", "gaugePointerImageUrl",
    "gaugePointerLength", "gaugePointerLineWidth", "gaugePointerWidth", "gaugePointerRadius",
    "gaugePointerTop", "gaugeShowName", "gaugeName", "gaugeNameCustom", "gaugeNameFontSize",
    "gaugeNameColor", "gaugeNameOffset", "gaugeNameAboveValue", "gaugeShowValue", "gaugeSummary",
    "gaugeValueFontSize", "gaugeValueColor", "gaugeValueBold",
    "gaugeValueOffset", "gaugeDecimals", "gaugePadZeros", "gaugeShowPercent", "gaugePercentFontSize",
    "gaugePercentColor", "gaugePercentDecimals", "gaugePercentPadZeros", "gaugeShowValuePrefix",
    "gaugeValuePrefix", "gaugeShowUnit", "gaugeUnit");
  if (c.radar) add("radarLevels", "radarAreaColors", "radarShape", "radarDirection", "radarStartAngle",
    "radarOuterRadius", "radarBackgroundColor", "radarLineStyle", "radarLineWidth", "radarSymbol", "radarSymbolSize",
    "radarAngleDisplay", "radarAngleLabel", "radarAngleLabelOffset",
    "radarRadiusDisplay", "radarRadiusLine", "radarRadiusLineStyle", "radarRadiusLineColor", "radarRadiusLineWidth",
    "radarRadiusTicks", "radarRadiusTickColor", "radarRadiusTickWidth", "radarRadiusTickLength",
    "radarRadiusLabel", "radarRadiusLabelPosition", "radarRadiusLabelOffset",
    "radarRangeMode", "radarRangeMin", "radarRangeMax", "radarRangeInterval",
    "showGrid", "radarGridStyle", "radarGridDash", "radarGridWidth", "radarGridColors", "radarGridFills",
    "axisLabelSizeX", "axisLabelColorX", "axisLabelShadowColorX", "axisLabelShadowBlurX",
    "axisLabelSizeY", "axisLabelColorY", "axisLabelRotateY", "axisLabelShadowColorY", "axisLabelShadowBlurY",
    "axisValueFormatY", "axisValueScaleY", "axisDecimalsY", "axisPadZerosY");
  if (c.variant === "pictorial") add("symbolCount", "symbolShape", "symbolGap");
  if (c.animated) add("playAnimation", "duration");
  if (c.variant === "pathAnimation") add("animationDelay");
  if (c.variant === "dynamicBar") add("maxItems", "dynamicBarColorMode", "dynamicBarTopImageEnabled",
    "dynamicBarTopImageMode", "dynamicBarTopImageUrl", "dynamicBarTopImageOffsetX", "dynamicBarTopImageOffsetY",
    "dynamicBarTopImageWidth", "dynamicBarTopImageHeight");
  if (c.variant === "gantt") {
    add("ganttWidthMode", "ganttHeight", "ganttPeriod", "ganttVisiblePeriods", "ganttVisibleRows",
      "ganttShowXScroll", "ganttShowYScroll", "ganttXAxisPosition", "ganttWindowRoll",
      "ganttStyles", "ganttYTickInterval", "ganttYLabelInterval",
      "labelPosition", "labelSpacing", "hideZeroLabels",
      "xAxisFontSize", "yAxisFontSize", "xAxisColor", "yAxisColor", "xLabelOffset", "yLabelOffset");
    for (const axis of ["X", "Y"]) add(...["showAxisLine", "axisLineStyle", "axisLineColor", "axisLineWidth",
      "showAxisTicks", "axisTickColor", "axisTickWidth", "axisTickLength", "showAxisLabel",
      "axisLabelRotate", "showGrid", "gridStyle", "gridDash", "gridColor", "gridWidth"].map(key => `${key}${axis}`));
  }
  if (c.sankey) add("nodeWidth", "nodeGap", "linkOpacity", "sankeyGradientLinks");
  if (c.heat && c.variant !== "colorBlocks") add(
    ...(c.variant === "heatmap" || !c.variant
      ? ["heatmapSmooth", "heatmapLegendOrient", "heatmapLegendOffset"]
      : ["heatColumns"]),
    "cellGap", "heatmapMin", "heatmapMax", "heatmapColors",
    ...(c.variant === "calendarHeatmap" ? ["calendarAxes", "calendarCustomRange", "calendarShowYear",
      "calendarStart", "calendarEnd", "calendarSeparatorColor", "calendarSeparatorWidth"] : []),
    "heatmapLegendFontSize", "heatmapLegendColor", "heatmapLegendItemGap", "heatmapLegendWidth",
    "heatmapLegendHeight", "heatmapLegendHandleSize");
  if (c.variant === "waffle") add("waffleSize", "waffleItemGap", "heatRows", "waffleSquare", "waffleColumnMajor", "waffleCornerRadius", "waffleAutoGrid", "kitPadding");
  if (c.variant === "treemap") add("treemapSpacing", "treemapBorderWidth", "treemapBorderRadius",
    "treemapBorderFollows", "treemapBorderColors", "treemapShadowBlur", "treemapShadowFollows",
    "treemapShadowColors", "treemapShadowOffset", "treemapShowValue");
  if (c.variant === "colorRing" || c.variant === "polarHeatmap") add("polarHeatmapInnerRadius",
    "polarHeatmapPalette", "polarHeatmapBorderColor", "polarHeatmapBorderWidth", "heatmapMin", "heatmapMax",
    "polarHeatmapShowAngleAxis", "polarHeatmapShowRadiusAxis", "polarHeatmapAngleOffset", "polarHeatmapRadiusOffset",
    "polarHeatmapAngleFontSize", "polarHeatmapAngleFontColor", "polarHeatmapRadiusFontSize",
    "polarHeatmapRadiusFontColor", "colorLumpUnit", "colorLumpUnitFontSize", "colorLumpUnitColor");
  if (c.variant === "colorBlocks") add("polarHeatmapPalette", "polarHeatmapBorderColor", "polarHeatmapBorderWidth",
    "heatmapMin", "heatmapMax", "cellGap", "colorLumpUnit", "colorLumpUnitFontSize", "colorLumpUnitColor",
    "xAxisFontSize", "yAxisFontSize", "xAxisColor", "yAxisColor", "xLabelOffset", "yLabelOffset",
    "showAxisLabelX", "showAxisLabelY");
  if (c.variant === "boxplot") add("boxWidth", "boxBorder");
  if (c.variant === "path") {
    add("roadmapXDataType", "pathLabelMode", "pathNiceAxes",
      "xAxisFontSize", "yAxisFontSize", "xAxisColor", "yAxisColor", "xLabelOffset", "yLabelOffset");
    for (const axis of ["X", "Y"]) add(...["showAxisLabel", "showAxisLine", "axisLineColor", "axisLineWidth",
      "showAxisTicks", "showGrid", "gridColor", "gridWidth", "axisLabelRotate"].map(key => `${key}${axis}`));
  }
  if (kind === "funnel") add("funnelGap", ...(c.variant === "symmetricFunnel" ? ["funnelMargin"] : []),
    "funnelShape", "funnelDirection", "funnelBorderRadius",
    "funnelBorderWidth", "funnelBorderColor", "funnelShowName", "funnelLabelPosition", "funnelLabelTextRow",
    "funnelShowValue", "funnelLabelFormat", "funnelLabelDecimals", "funnelLabelPadZeros",
    "funnelLabelSize", "funnelLabelColor", "funnelLabelUnit", "funnelLabelUnitSize", "funnelLabelUnitColor",
    ...(!["compareFunnel", "symmetricFunnel"].includes(c.variant) ? [
      "pieLegendValueVisible", "pieLegendValueFormat", "pieLegendValueDecimals", "pieLegendValuePadZeros",
      "pieLegendValueUnit", "pieLegendValuePadding", "pieLegendUnitPadding",
      "pieLegendValueFontSize", "pieLegendValueFontColor", "pieLegendValueFontFamily",
      "pieLegendValueBold", "pieLegendValueItalic", "pieLegendValueUnderline", "pieLegendValueStrike",
      "pieLegendUnitFontSize", "pieLegendUnitFontColor", "pieLegendUnitFontFamily",
      "pieLegendUnitBold", "pieLegendUnitItalic", "pieLegendUnitUnderline", "pieLegendUnitStrike",
    ] : []));
  if (kind === "waterball") add("waterBorder", "waterCategorySpotlight", "waterValue", "waterDataType",
    "waterColor", "waterGradient", "waterGradientTop", "waterGradientBottom", "waterColorGradientMode",
    "waterShowName", "waterLabelFormat", "waterLabelDecimals", "waterLabelPadZeros",
    "waterLabelFontSize", "waterLabelFontFamily", "waterLabelColor", "waterLabelInsideColor",
    "waterLabelBold", "waterLabelItalic", "waterLabelUnderline", "waterLabelStrike",
    "waterOutlineColor", "waterOutlineWidth",
    "waterOutlineDistance", "waterBackgroundColor", "waterBorderColor", "waterBorderWidth",
    "waterAmplitude", "waterWaveLength", "waterDirection", "waterShape", "waterShapeCustom");
  if (c.canLabel) {
    add("showLabels", "labelSize", "labelColor");
    if (!c.nameLabels) add("decimals", "unit", "labelPadZeros");
  }
  if (chartSupportsRanking(kind, chart)) add("showRanking", "rankingFontSize", "rankingColor", "rankingFontFamily",
    "rankingBold", "rankingItalic", "rankingUnderline", "rankingStrike", "rankingDistance",
    "rankingTemplate", "rankingDisplay", "rankingCount", "rankingBackground", "rankingBackgroundShape",
    "rankingBackgroundImage", "rankingBackgroundColor", "rankingBackgroundWidth", "rankingBackgroundHeight",
    "rankingFormat", "rankingOffset");
  if (c.cartesian) add("showXAxis", "showYAxis", "showGrid", "axisFontSize", "axisColor");
  if (chart.streamMode === "stacked") add("showGridY", "gridColorY", "xAxisFontSize", "yAxisFontSize", "axisRangeModeY", "axisMinY",
    "axisMaxY", "axisIntervalModeY", "axisIntervalY", "tooltipAxisTrigger");
  if (chartRegularCartesian(kind, chart) || c.variant === "waterfall") {
    add("showGridX", "showGridY", "gridColorX", "gridColorY",
      "xAxisFontSize", "yAxisFontSize", "xAxisColor", "yAxisColor", "xLabelOffset", "yLabelOffset",
      "showDataZoom", "zoomStart", "zoomEnd", "zoomHeight", "zoomBottom", "labelFormat", "labelColorMode",
      "labelUnitSize", "labelUnitColor", "labelOffsetX", "labelOffsetY", "labelTilt");
    if (c.lines) {
      add("labelFollowDataColor");
      if (c.variant !== "rainBars" && c.variant !== "rainRelation") {
        add("labelFontFamily", "labelBold", "labelItalic", "labelUnderline", "labelStrike",
          "labelUnitFontFamily", "labelUnitBold", "labelUnitItalic", "labelUnitUnderline", "labelUnitStrike",
          "axisShowAllLabelsX", "axisLogBaseX", "axisLogBaseY", "axisAreaOriginStartY",
          "axisLabelPositionY", "axisNameOffsetY",
          "axisNameFontFamilyX", "axisNameBoldX", "axisNameItalicX", "axisNameUnderlineX", "axisNameStrikeX",
          "axisNameFontFamilyY", "axisNameBoldY", "axisNameItalicY", "axisNameUnderlineY", "axisNameStrikeY");
        if (["value", "log"].includes(String(chart.xAxisType ?? ""))) {
          add("axisValueFormatX", "axisValueScaleX", "axisDecimalsX", "axisPadZerosX",
            "axisRangeModeX", "axisMinX", "axisMaxX", "axisIntervalModeX", "axisIntervalX");
        }
        if (c.variant === "rangeArea") add("axisLogY", "axisOptimizeY");
      }
    }
    if (c.lines && (kind !== "dualAxis" || c.variant === "rainBars")) add("tooltipShowVerticalPointer",
      "tooltipShowHorizontalPointer", "tooltipPointerStyle", "tooltipPointerColor", "tooltipPointerWidth",
      "tooltipPointerLabel", "tooltipPointerLabelColor", "tooltipPointerLabelSize",
      "tooltipPointerLabelFontFamily", "tooltipPointerLabelBold", "tooltipPointerLabelItalic",
      "tooltipPointerLabelUnderline", "tooltipPointerLabelStrike", "tooltipPointerLabelBackground");
    if (c.bars) add("labelPosition", "labelSpacing", "labelVerticalOffset", "hideZeroLabels", "labelShowCategory",
      "labelFontFamily", "labelBold", "labelItalic", "labelUnderline", "labelStrike",
      "labelUnitFontFamily", "labelUnitBold", "labelUnitItalic", "labelUnitUnderline", "labelUnitStrike",
      "axisNameFontFamilyX", "axisNameBoldX", "axisNameItalicX", "axisNameUnderlineX", "axisNameStrikeX",
      "axisNameFontFamilyY", "axisNameBoldY", "axisNameItalicY", "axisNameUnderlineY", "axisNameStrikeY");
    const rightAxisChart = chart.variant !== "rangeArea"
      && ["line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked"].includes(kind);
    if (kind === "dualAxis" || rightAxisChart) add("showLineLabels", "lineLabelFormat", "lineLabelDecimals", "lineLabelPadZeros",
      "lineLabelPosition", "lineLabelSize", "lineLabelColor", "lineLabelColorMode", "lineLabelFollowDataColor",
      "lineLabelFontFamily", "lineLabelBold", "lineLabelItalic", "lineLabelUnderline", "lineLabelStrike",
      "lineLabelOffsetX", "lineLabelOffsetY", "lineLabelTilt", "lineLabelUnit", "lineLabelUnitSize", "lineLabelUnitColor",
      "lineLabelUnitFontFamily", "lineLabelUnitBold", "lineLabelUnitItalic", "lineLabelUnitUnderline", "lineLabelUnitStrike");
    const signedAxis = chartSignedScaleAxis(kind, chart);
    if (kind !== "barHorizontal" && kind !== "barHorizontalStacked") {
      add("xAxisType", "xAxisDateFormat", "xAxisTimeInterval");
    }
    if (signedAxis) add(...["axisRangeMode", "axisMin", "axisMax", "axisIntervalMode", "axisInterval"].map(key => `${key}${signedAxis}`));
    if (rightAxisChart) add("rightAxisStart");
    if (rightAxisChart || kind === "dualAxis") add("rightAxisRangeMode", "rightAxisMin", "rightAxisMax",
      "rightAxisIntervalMode", "rightAxisInterval", "rightAxisInverse", "axisLogY", "axisOptimizeY",
      "axisLogRight", "axisLogBaseRight", "axisOptimizeRight");
    if (rightAxisChart || kind === "dualAxis") add("tooltipRightFormat", "tooltipRightComma", "tooltipRightDecimals",
      "tooltipRightPadZeros", "tooltipRightUnit", "showRightAxis", "showRightAxisLine", "rightAxisLineStyle",
      "rightAxisLineDash", "rightAxisLineColor", "rightAxisLineWidth", "showRightAxisTicks", "rightAxisTickColor",
      "rightAxisTickWidth", "rightAxisTickLength", "showRightAxisLabel", "rightAxisFontSize", "rightAxisColor",
      "rightLabelOffset", "rightAxisValueFormat", "rightAxisValueScale", "rightAxisDecimals", "rightAxisPadZeros",
      "rightAxisRotate", "showRightAxisName", "rightAxisName", "rightAxisNameFontSize", "rightAxisNameColor",
      "rightAxisNameFontFamily", "rightAxisNameBold", "rightAxisNameItalic", "rightAxisNameUnderline", "rightAxisNameStrike",
      "rightAxisNameGap", "rightAxisNameOffset", "showRightGrid", "rightGridStyle", "rightGridDash",
      "rightGridColor", "rightGridWidth");
    if (rightAxisChart || kind === "dualAxis") add(...["axisFontFamily", "axisBold", "axisItalic", "axisUnderline",
      "axisStrike", "axisLabelOverflow", "axisLabelMaxWidth", "axisLabelShadowColor", "axisLabelShadowBlur"].map(key => `${key}Right`));
    for (const axis of ["X", "Y"]) add(...["gridStyle", "gridWidth", "gridDash", "showAxisLabel",
      "showAxisLine", "axisLineStyle", "axisLineColor", "axisLineWidth", "showAxisTicks",
      "axisTickColor", "axisTickWidth", "axisTickLength", "showAxisName", "axisName", "axisNameFontSize",
      "axisNameColor", "axisNameGap", "axisLabelRotate", "axisFontFamily", "axisBold", "axisItalic", "axisUnderline",
      "axisStrike", "axisLabelOverflow", "axisLabelMaxWidth", "axisLabelShadowColor", "axisLabelShadowBlur"].map(key => `${key}${axis}`));
    const numericAxis = kind === "barHorizontal" || kind === "barHorizontalStacked" ? "X" : "Y";
    add(...["axisValueFormat", "axisValueScale", "axisDecimals", "axisPadZeros"].map(key => `${key}${numericAxis}`));
  }
  if (c.hasLegend) {
    if (kind === "heatmap" && (!c.variant || c.variant === "heatmap")) {
      add("showLegend", "legendPosition");
    } else {
      add("showLegend", "legendFontSize", "legendInteractive", "legendPosition", "legendColor",
        "legendFontFamily", "legendBold", "legendItalic", "legendUnderline", "legendStrike",
        "legendTextMode", "legendTextWidth", "legendTextSpacing", "legendShadowColor", "legendShadowBlur",
        "legendMarker", "legendMarkerSize", "legendGap", "legendMaxChars", "legendType", "legendPageTextSize",
        "legendPageTextColor", "legendPageFontFamily", "legendPageBold", "legendPageItalic", "legendPageUnderline", "legendPageStrike",
        "legendPageIconSize", "legendPageItemGap", "legendPageGap", "legendPageIconColor", "legendPageInactiveColor",
        "legendPageLeftImage", "legendPageRightImage");
    }
  }
  return keys;
}

export function chartColorCount(kind: WidgetKind, chart: Record<string, unknown>): number {
  const { sankey, pies, polar, variant } = chartCapabilities(kind, chart);
  const multiSeries = Number(chart.seriesCount ?? (["barGrouped", "barStacked", "barPercent", "barHorizontalStacked",
    "lineMulti", "areaStacked", "dualAxis", "bar3dGrouped", "bar3dStacked"].includes(kind) ? 2 : 1));
  if (chart.streamMode === "stacked") return Math.min(5, multiSeries);
  if (variant === "stream") return Math.min(30, Math.max(4, Number.isFinite(multiSeries) ? multiSeries : 4));
  return sankey || pies || polar || kind === "funnel" || variant === "boxplot" || variant === "pizza"
    || ["waffle", "treemap", "colorBlocks"].includes(variant) ? 3
    : variant === "waterfall" || variant === "bullet" ? 2
    : variant === "tBar" ? Math.min(3, Math.max(multiSeries, Array.isArray(chart.colors) ? chart.colors.length : 0))
    : Math.min(3, multiSeries);
}

type SyncedCatalogPreset = LineAreaPreset | CircularFunnelPreset | Heat3dPreset | OtherSyncedPreset;

const toCatalogEntry = (thumbnail: string, preset: SyncedCatalogPreset): ChartCatalogEntry => ({
  kind: preset.kind,
  label: preset.label,
  category: preset.category,
  ...(preset.series ? { series: preset.series } : {}),
  thumbnail,
  color: preset.color,
  chart: preset.chart,
});

const circularFunnelCatalogOrder: CircularFunnelSlug[] = [
  "progress", "radar", "pie-basic", "pie-ring", "pie-rose", "pie-rose-ring",
  "scatter", "bubble", "time-bubble", "line-bubble", "gauge", "waterball",
  "funnel", "compare-funnel", "symmetric-funnel",
];

const heat3dCatalogOrder: Heat3dSlug[] = [
  "heatmap", "calendar-heatmap", "waffle", "treemap", "color-ring", "color-blocks",
  "bar-3d-grouped", "bar-3d-stacked", "pie-3d", "donut-3d", "rose-3d", "rose-ring-3d",
];

const groupedColumnReference = {
  xAxisColor: "#a9b1c9", yAxisColor: "#a9b1c9",
  gridColorY: "#444854", gridStyleY: "solid",
  tBarPaddingModes: ["auto", "custom", "auto", "custom"],
  tBarPaddingValues: [20, 20, 20, 20],
  playAnimation: true, triggerDataLinkage: true,
  animationType: "carousel", animationCarouselType: "current", animationDelay: 1,
  animationRowHold: 2, animationLoop: true, animationInterval: 0,
  chartHighlightEnabled: false,
  tooltipFontSize: 14, tooltipDecimals: 0, tooltipBackground: "#16181ccd",
  tooltipNameColor: "#cccccc", tooltipTextColor: "#ffffff", tooltipShowTitle: false,
  tooltipShadowColor: "#4047527e",
} as const;

const stackedColumnReference = {
  ...groupedColumnReference,
  colors: ["#1087e4", "#47c5ee"],
  kitBarGradients: [
    { angle: 180, stops: [{ position: 0, color: "#1087e4ff" }, { position: 100, color: "#1087e478" }] },
    { angle: 180, stops: [{ position: 0, color: "#47c5eeff" }, { position: 100, color: "#47c5ee5b" }] },
  ],
  categoryVisibilityMode: "custom", visibleCategoryCount: 6,
  barWidthMode: "custom", barWidth: 8, barStackGap: 0,
  showGridX: false, showGridY: false,
  tBarPaddingModes: ["custom", "custom", "custom", "custom"],
  tBarPaddingValues: [20, 10, 20, 25],
  animationType: "scroll", animationScrollDuration: 0.5, animationScrollHold: 2,
} as const;

/** 素材预设与底层图形分离，系列数量和专属配置随实例一起保存。 */
const rawChartCatalog: ChartCatalogEntry[] = [
  { kind: "barGrouped", label: "T型分组柱状图", category: "柱状图", series: 1, thumbnail: "t-grouped",
    color: tGroupedBarColor, chart: { variant: "tBar" } },
  { kind: "barGrouped", label: "基础分组柱状图2", category: "柱状图", series: 2, thumbnail: "grouped-2",
    color: "#1087e4", chart: { ...groupedColumnReference, colors: ["#1087e4", "#b4cbeb"] } },
  { kind: "barGrouped", label: "基础分组柱状图3", category: "柱状图", series: 3, thumbnail: "grouped-3",
    color: "#1087e4", chart: { ...groupedColumnReference, colors: ["#1087e4", "#47c5ee", "#b4cbeb"],
      categoryVisibilityMode: "custom", visibleCategoryCount: 4, barWidthMode: "custom", barWidth: 6,
      barGroupGap: 5, showGridY: false, tBarPaddingModes: ["custom", "custom", "custom", "custom"],
      tBarPaddingValues: [20, 20, 20, 35] } },
  { kind: "barStacked", label: "基础堆叠柱状图2", category: "柱状图", series: 2, thumbnail: "stacked-2",
    color: "#1087e4", chart: stackedColumnReference },
  { kind: "barStacked", label: "基础堆叠柱状图3", category: "柱状图", series: 3, thumbnail: "stacked-3",
    color: "#1087e4", chart: { ...stackedColumnReference, colors: ["#1087e4", "#47c5ee", "#b4cbeb"],
      kitBarGradients: [...stackedColumnReference.kitBarGradients,
        { angle: 180, stops: [{ position: 0, color: "#b4cbeb" }, { position: 100, color: "#a1adc5" }] }] } },
  { kind: "barPercent", label: "基础百分比堆叠柱状图", category: "柱状图", series: 2, thumbnail: "percent-stacked",
    color: "#1087e4", chart: { ...stackedColumnReference,
      kitBarGradients: [
        { angle: 180, stops: [{ position: 0, color: "#1087e4" }, { position: 100, color: "#1087e400" }] },
        { angle: 180, stops: [{ position: 0, color: "#47c5ee" }, { position: 100, color: "#47c5ee00" }] },
      ],
      barWidth: 10, showYAxis: false, showAxisLineX: false,
      showLabels: true, labelPosition: "outside", labelSpacing: 5, decimals: 0, unit: "%",
      tooltipFormat: "number",
      legendMarker: "rect", legendMarkerSize: 18, legendGap: 6,
      tBarPaddingModes: ["auto", "custom", "auto", "custom"],
      tBarPaddingValues: [20, 20, 20, 20] } },
  { kind: "bar", label: "基础区间柱状图", category: "柱状图", thumbnail: "range", chart: chartExamples.rangeBar.chart },
  { kind: "bar", label: "基础瀑布图", category: "柱状图", thumbnail: "waterfall", color: "#1087e4", chart: chartExamples.waterfall.chart },
  { kind: "barGradient", label: "基础渐变直方图", category: "柱状图", thumbnail: "histogram", chart: chartExamples.histogram.chart },
  { kind: "bar", label: "基础极坐标柱状图", category: "柱状图", thumbnail: "polar", chart: chartExamples.polarBar.chart },
  { kind: "bar", series: 1, label: starBluePulseLabel, category: "柱状图", thumbnail: "star-blue-bubble-1", color: "#2d9aff", chart: starBluePulseDefaults },
  { kind: "bar", series: 1, label: starBlueBubbleLabel, category: "柱状图", thumbnail: "star-blue-bubble-2", color: "#1087e4",
    chart: starBlueBubbleDefaults },
  { kind: "bar", series: 1, label: glazedGoldBubble1Label, category: "柱状图", thumbnail: "glazed-gold-bubble-1", color: "#e8b65a", chart: glazedGoldBubble1Defaults },
  { kind: "bar", series: 1, label: glazedGoldBubble2Label, category: "柱状图", thumbnail: "glazed-gold-bubble-2", color: "#ffd87b", chart: glazedGoldBubble2Defaults },
  { kind: "bar", series: 1, label: violetBubble1Label, category: "柱状图", thumbnail: "violet-bubble-1", color: "#ad81fa", chart: violetBubble1Defaults },
  { kind: "bar", series: 1, label: violetBubble2Label, category: "柱状图", thumbnail: "violet-bubble-2", color: "#d199ff", chart: violetBubble2Defaults },
  { kind: "bar", series: 2, label: springBlueBubble1Label, category: "柱状图", thumbnail: "spring-blue-bubble-1", color: "#55dded", chart: springBlueBubble1Defaults },
  { kind: "barHorizontal", label: "T型分组条形图", category: "条形图", series: 1, thumbnail: "t-grouped-bar", color: "#1087e4", chart: tGroupedBarHorizontalDefaults },
  { kind: "barHorizontal", label: "渐变分组条形图", category: "条形图", series: 1, thumbnail: "gradient-grouped-bar", color: "#1087e4", chart: {
    ...gradientGroupedBarHorizontalDefaults,
    kitBarGradients: [{ angle: 90, stops: [
      { position: 0, color: "#47c5ee00" }, { position: 100, color: "#1890ffff" },
    ] }],
    horizontalContainLabels: true,
    tBarPaddingModes: ["custom", "auto", "custom", "auto"],
    tBarPaddingValues: [50, 20, 40, 20],
  } },
  { kind: "barHorizontalStacked", label: "基础堆叠条形图2", category: "条形图", series: 2, thumbnail: "bar-stacked-2", color: "#1087e4", chart: {
    ...stackedBar2HorizontalDefaults,
    horizontalContainLabels: true,
    tBarPaddingModes: ["custom", "auto", "custom", "auto"],
    tBarPaddingValues: [40, 20, 20, 20],
  } },
  { kind: "barHorizontalStacked", label: "基础堆叠条形图3", category: "条形图", series: 3, thumbnail: "bar-stacked-3", color: "#1087e4", chart: {
    ...stackedBar3HorizontalDefaults,
    horizontalContainLabels: true,
    tBarPaddingModes: ["custom", "auto", "custom", "auto"],
    tBarPaddingValues: [30, 20, 30, 20],
  } },
  { kind: "barHorizontal", label: "基础区间条形图", category: "条形图", thumbnail: "bar-range", color: "#ea8146", chart: rangeBarHorizontalDefaults },
  { kind: "barHorizontalStacked", label: "基础百分比堆叠条形图", category: "条形图", series: 2, thumbnail: "bar-percent-stacked", color: "#1087e4", chart: percentStackedBarHorizontalDefaults },
  { kind: "barHorizontal", label: "动态条形图", category: "条形图", thumbnail: "dynamic-bar", color: "#1890ff", chart: dynamicBarHorizontalDefaults },
  { kind: "barHorizontal", series: 1, label: glazedGoldBarBubble1Label, category: "条形图", thumbnail: "glazed-gold-bar-bubble-1", color: "#e8b65a", chart: glazedGoldBarBubble1Defaults },
  { kind: "barHorizontal", series: 1, label: springBlueBarBubble1Label, category: "条形图", thumbnail: "spring-blue-bar-bubble-1", color: "#55dded", chart: springBlueBarBubble1Defaults },
  ...(Object.entries(lineAreaPresets) as [LineAreaSlug, LineAreaPreset][]).map(([slug, preset]) => toCatalogEntry(slug, preset)),
  ...circularFunnelCatalogOrder.map(slug => toCatalogEntry(slug, circularFunnelPresets[slug])),
  ...heat3dCatalogOrder.map(slug => toCatalogEntry(slug, heat3dPresets[slug])),
  ...otherSyncedCatalogOrder.map(slug => toCatalogEntry(slug, otherSyncedPresets[slug])),
  { kind: "bar", label: "基础箱型图", category: "其他", thumbnail: "boxplot", color: "#1087e4", chart: {
    variant: "boxplot", colors: ["#1087e4", "#47c5ee", "#b4cbeb", "#ebc697", "#ea8146"],
    paletteCycle: true, boxBorder: 1, showLegend: false, showLabels: false,
    showGridX: false, showGridY: false, xAxisFontSize: 12, yAxisFontSize: 12,
    xAxisColor: "#a9b1c9", yAxisColor: "#a9b1c9", axisLineColorX: "#444854",
    playAnimation: true, triggerDataLinkage: true, animationType: "carousel", animationCarouselType: "current",
    animationDelay: 1, animationRowHold: 2, animationLoop: true, animationInterval: 0,
    tooltipBackground: "#16181ccd", tooltipPaddingX: 10, tooltipPaddingY: 5, tooltipRadius: 5,
    tooltipShowIcon: false, tooltipShowTitle: false, tooltipFontSize: 14, tooltipDecimals: 0,
    tooltipNameColor: "#cccccc", tooltipTextColor: "#ffffff", tooltipShadowColor: "#4047527e",
  } },
  { kind: "barHorizontal", label: "基础子弹图", category: "其他", thumbnail: "bullet", chart: chartExamples.bullet.chart },
  { kind: "areaStacked", label: "ECharts二开基础示例", category: "其他", thumbnail: "gradient-area-demo", chart: chartExamples.stream.chart },
  { kind: "line", label: "路径动画", category: "其他", thumbnail: "path-animation", chart: chartExamples.pathAnimation.chart },
  { kind: "area", label: "雨量关系图", category: "其他", series: 2, thumbnail: "rain-relation", chart: chartExamples.rainRelation.chart },
  { kind: "dualAxis", label: "柱形雨量图", category: "其他", series: 3, thumbnail: "rain-bars", chart: chartExamples.rainBars.chart },
  { kind: "barGrouped", label: "图形柱状图", category: "其他", series: 2, thumbnail: "pictorial", chart: chartExamples.pictorial.chart },
  { kind: "pieBasic", label: "旭日图", category: "其他", thumbnail: "sunburst", chart: chartExamples.sunburst.chart },
];

export const chartCatalog: ChartCatalogEntry[] = rawChartCatalog.map((entry) =>
  DARK_ONLY_CHART_LABELS.has(entry.label) ? { ...entry, darkOnly: true } : entry
);

export const usedChartCategories = chartCategories.filter((category) =>
  category === "全部" || chartCatalog.some((entry) => entry.category === category));

const allSyncedPresets: Record<string, SyncedCatalogPreset> = {
  ...lineAreaPresets,
  ...circularFunnelPresets,
  ...heat3dPresets,
  ...otherSyncedPresets,
};

const allSyncedPresetList = Object.values(allSyncedPresets);
const batch3FallbackPresets: readonly SyncedCatalogPreset[] = [
  ...Object.values(heat3dPresets),
  ...Object.values(otherSyncedPresets),
];
const unique3dKinds = new Set<WidgetKind>(["bar3dGrouped", "bar3dStacked", "pie3d", "donut3d", "rose3d", "roseRing3d"]);

export function chartSyncedPreset(label: string, kind: WidgetKind, variant?: string) {
  const exact = allSyncedPresetList.find(preset => preset.label === label && preset.kind === kind);
  if (exact) return exact;
  if (variant !== undefined) {
    const normalized = kind === "heatmap" && !variant ? "heatmap" : variant;
    const matches = batch3FallbackPresets.filter(preset =>
      preset.kind === kind && String(preset.chart.variant ?? "") === normalized);
    if (matches.length === 1) return matches[0];
  }
  return unique3dKinds.has(kind) ? batch3FallbackPresets.find(preset => preset.kind === kind) : undefined;
}

const DARK_INK_VALUES = new Set([
  "#a9b1c9", "#bec5da", "#cccccc", "#ffffff", "#f1f6fe", "#ccd3e8", "#c4d5e7", "#a5b7ca", "#e7f7ff", "#fffcd3",
]);

function isTransparentCss(val: unknown): boolean {
  if (typeof val !== "string") return true;
  const s = val.trim().toLowerCase();
  return !s || s === "transparent" || s === "#00000000" || s === "#ffffff00";
}

export function applyThemeToChartConfig(
  chart: Record<string, unknown>,
  theme: "dark" | "light" = "dark",
): Record<string, unknown> {
  const cloned: Record<string, unknown> = structuredClone(chart ?? {});
  cloned.theme = theme;
  if (theme === "dark") return cloned;

  const insideLabel = cloned.labelPosition === "inside";
  const insideFunnel = cloned.funnelLabelPosition === "inside";

  Object.assign(cloned, {
    axisColor: "#4b5563",
    xAxisColor: "#4b5563",
    yAxisColor: "#4b5563",
    axisColorX: "#4b5563",
    axisColorY: "#4b5563",
    rightAxisColor: "#4b5563",
    axisLabelColorX: "#4b5563",
    axisLabelColorY: "#4b5563",
    legendColor: "#374151",
    heatmapLegendColor: "#374151",
    pieLabelNameColorOutside: "#374151",
    pieLabelValueColorOutside: "#374151",
    pie3dLabelColor: "#374151",
    pizzaAxisLabelColor: "#4b5563",
    polarHeatmapAngleFontColor: "#374151",
    polarHeatmapRadiusFontColor: "#374151",
    bulletCategoryFontColor: "#374151",
    gaugeScaleFontColor: "#4b5563",
    gaugeNameColor: "#374151",
    gaugeValueColor: "#111827",
    gaugePercentColor: "#111827",
    waterLabelColor: "#1e293b",
    axisLineColorX: "#cbd5e1",
    axisLineColorY: "#cbd5e1",
    rightAxisLineColor: "#cbd5e1",
    axisTickColorX: "#94a3b8",
    axisTickColorY: "#94a3b8",
    rightAxisTickColor: "#94a3b8",
    gaugeTickColor: "#94a3b8",
    pizzaAxisLineColor: "#cbd5e1",
    polarHeatmapBorderColor: "#cbd5e1",
    radarRadiusLineColor: "#cbd5e1",
    radarRadiusTickColor: "#94a3b8",
    gridColor: "#e2e8f0",
    gridColorX: "#e2e8f0",
    gridColorY: "#e2e8f0",
    rightGridColor: "#e2e8f0",
    tooltipBackground: "#fffffff5",
    tooltipTextColor: "#1f2937",
    tooltipTitleColor: "#111827",
    tooltipNameColor: "#4b5563",
    tooltipUnitColor: "#4b5563",
    tooltipPointerColor: "#94a3b8",
    tooltipShadowColor: "#0f172a1a",
  });

  if (cloned.tooltipPointerLabel === true || cloned.tooltipPointerLabelBackground !== undefined) {
    cloned.tooltipPointerLabelBackground = "#fffffff5";
    if (
      typeof cloned.tooltipPointerLabelColor !== "string" ||
      DARK_INK_VALUES.has(cloned.tooltipPointerLabelColor.toLowerCase())
    ) {
      cloned.tooltipPointerLabelColor = "#1f2937";
    }
  }
  if (
    typeof cloned.tooltipPointerShadowColor === "string" &&
    (cloned.tooltipPointerShadowColor.toLowerCase() === "#16181ccd" ||
      DARK_INK_VALUES.has(cloned.tooltipPointerShadowColor.toLowerCase()))
  ) {
    cloned.tooltipPointerShadowColor = "#0f172a1a";
  }

  if (!insideLabel) {
    cloned.labelColor = "#374151";
    cloned.labelUnitColor = "#4b5563";
  } else {
    if (typeof cloned.labelColor !== "string" || DARK_INK_VALUES.has(cloned.labelColor.toLowerCase())) {
      cloned.labelColor = "#ffffff";
    }
    if (typeof cloned.labelUnitColor !== "string" || DARK_INK_VALUES.has(cloned.labelUnitColor.toLowerCase())) {
      cloned.labelUnitColor = "#ffffff";
    }
  }

  if (!insideFunnel) {
    cloned.funnelLabelColor = "#374151";
    cloned.funnelLabelUnitColor = "#4b5563";
  } else {
    if (typeof cloned.funnelLabelColor !== "string" || DARK_INK_VALUES.has(cloned.funnelLabelColor.toLowerCase())) {
      cloned.funnelLabelColor = "#ffffff";
    }
    if (typeof cloned.funnelLabelUnitColor !== "string" || DARK_INK_VALUES.has(cloned.funnelLabelUnitColor.toLowerCase())) {
      cloned.funnelLabelUnitColor = "#ffffff";
    }
  }

  if (typeof cloned.pathMarkerColor === "string" && DARK_INK_VALUES.has(cloned.pathMarkerColor.toLowerCase())) {
    cloned.pathMarkerColor = "#0369a1";
  }
  if (
    typeof cloned.bubbleStrokeColor === "string" &&
    (cloned.bubbleStrokeColor.toLowerCase() === "#444854" || DARK_INK_VALUES.has(cloned.bubbleStrokeColor.toLowerCase()))
  ) {
    cloned.bubbleStrokeColor = "#64748b";
  }
  if (
    typeof cloned.stemLineColor === "string" &&
    (["#444854", "#b4cbeb"].includes(cloned.stemLineColor.toLowerCase()) ||
      DARK_INK_VALUES.has(cloned.stemLineColor.toLowerCase()))
  ) {
    cloned.stemLineColor = "#64748b";
  }
  if (
    typeof cloned.barDividerColor === "string" &&
    (cloned.barDividerColor.toLowerCase() === "#444854" || DARK_INK_VALUES.has(cloned.barDividerColor.toLowerCase()))
  ) {
    cloned.barDividerColor = "#cbd5e1";
  }
  if (typeof cloned.calendarSeparatorColor === "string" && cloned.calendarSeparatorColor.toLowerCase() === "#444854") {
    cloned.calendarSeparatorColor = "#cbd5e1";
  }
  if (Array.isArray(cloned.ganttStyles)) {
    cloned.ganttStyles = cloned.ganttStyles.map((item) => {
      if (!item || typeof item !== "object") return item;
      const obj = { ...(item as Record<string, unknown>) };
      if (
        typeof obj.planColor === "string" &&
        (obj.planColor.toLowerCase() === "#444854" || DARK_INK_VALUES.has(obj.planColor.toLowerCase()))
      ) {
        obj.planColor = "#cbd5e1";
      }
      return obj;
    });
  }

  if (typeof cloned.pie3dLabelLineColor === "string" && DARK_INK_VALUES.has(cloned.pie3dLabelLineColor.toLowerCase())) {
    cloned.pie3dLabelLineColor = "#64748b";
  }
  if (typeof cloned.pie3dLabelNameColor === "string" && DARK_INK_VALUES.has(cloned.pie3dLabelNameColor.toLowerCase())) {
    cloned.pie3dLabelNameColor = "#374151";
  }
  if (Array.isArray(cloned.pie3dLabelLineColors)) {
    cloned.pie3dLabelLineColors = cloned.pie3dLabelLineColors.map((c) =>
      typeof c === "string" && DARK_INK_VALUES.has(c.toLowerCase()) ? "#64748b" : c
    );
  }
  if (Array.isArray(cloned.radarGridColors)) {
    cloned.radarGridColors = ["#cbd5e1"];
  }
  if (cloned.radarLevels !== undefined || cloned.radarGridColor !== undefined) {
    cloned.radarGridColor = "#cbd5e1";
  }
  if (cloned.progressBackground !== undefined || cloned.variant === "progress") {
    cloned.progressBackground = "#e2e8f0";
  }
  if (cloned.waterOutlineColor !== undefined) {
    cloned.waterOutlineColor = "#94a3b8";
  }
  if (cloned.gaugePointerCapColor !== undefined) {
    cloned.gaugePointerCapColor = "#475569";
  }
  if (cloned.pointShadowColor !== undefined) {
    cloned.pointShadowColor = "#ffffff";
  }
  if (!isTransparentCss(cloned.barBackgroundColor)) {
    cloned.barBackgroundColor = "#e2e8f080";
  }
  if (cloned.pieBorderColor === "#1c3046" || cloned.pieBorderColor === "#444854") {
    cloned.pieBorderColor = "#ffffff";
  }
  if (cloned.showDataZoom === true || cloned.zoomBackground !== undefined) {
    cloned.zoomBackground = "#f1f5f9";
    cloned.zoomBorderColor = "#cbd5e1";
    cloned.zoomTextColor = "#475569";
  }
  if (Array.isArray(cloned.kitSeriesHighlights) && !insideLabel) {
    cloned.kitSeriesHighlights = cloned.kitSeriesHighlights.map((item) => {
      if (!item || typeof item !== "object") return item;
      const obj = { ...(item as Record<string, unknown>) };
      if (typeof obj.textColor === "string" && DARK_INK_VALUES.has(obj.textColor.toLowerCase())) {
        obj.textColor = "#374151";
      }
      if (typeof obj.unitColor === "string" && DARK_INK_VALUES.has(obj.unitColor.toLowerCase())) {
        obj.unitColor = "#4b5563";
      }
      return obj;
    });
  }

  return cloned;
}

/** Click and drag use the same preset, including its name and independent option object. */
export function chartPaletteNode(entry: ChartCatalogEntry, theme: "dark" | "light" = "dark") {
  const node = widgetNode(entry.kind);
  node.name = entry.label;
  node.widget = { ...node.widget!, text: "", background: "transparent", borderColor: "transparent", borderStyle: "none", radius: 0 };
  if (entry.color) node.color = entry.color;
  const syncedPreset = entry.thumbnail && Object.hasOwn(allSyncedPresets, entry.thumbnail)
    ? allSyncedPresets[entry.thumbnail] : undefined;
  const bubblePreset = starBlueBubblePreset(entry.label, entry.chart ?? {});
  const horizontalPreset = typeof entry.chart?.horizontalPreset === "string" ? entry.chart.horizontalPreset : "";
  if (syncedPreset) {
    const [x, y] = syncedPreset.boxSize;
    node.boxSize = { x, y, z: node.boxSize?.z ?? 0 };
  } else if (bubblePreset) {
    const [x, y] = bubbleCaseSize(bubblePreset);
    node.boxSize = { x, y, z: node.boxSize?.z ?? 0 };
  } else if (horizontalPreset === "tGroupedBar") {
    const [x, y] = tGroupedBarHorizontalSize;
    node.boxSize = { x, y, z: node.boxSize?.z ?? 0 };
  } else if (horizontalPreset === "gradientGroupedBar") {
    const [x, y] = gradientGroupedBarHorizontalSize;
    node.boxSize = { x, y, z: node.boxSize?.z ?? 0 };
  } else if (horizontalPreset) {
    const [x, y] = standardHorizontalBarSize;
    node.boxSize = { x, y, z: node.boxSize?.z ?? 0 };
  } else if (entry.chart?.variant === "dynamicBar") {
    const [x, y] = dynamicBarHorizontalSize;
    node.boxSize = { x, y, z: node.boxSize?.z ?? 0 };
  } else if (entry.thumbnail === "gradient-area-demo") {
    node.boxSize = { x: 751, y: 518, z: node.boxSize?.z ?? 0 };
  } else if (entry.chart?.variant === "boxplot") {
    node.boxSize = { x: 466, y: 284, z: node.boxSize?.z ?? 0 };
  } else if (entry.chart?.variant === "bullet") {
    node.boxSize = { x: 466, y: 290, z: node.boxSize?.z ?? 0 };
  } else if (entry.chart?.variant === "pathAnimation") {
    node.boxSize = { x: 156, y: 166, z: node.boxSize?.z ?? 0 };
  } else if (["rainRelation", "rainBars", "pictorial"].includes(String(entry.chart?.variant))) {
    node.boxSize = { x: 458, y: 288, z: node.boxSize?.z ?? 0 };
  } else if (["sunburst", "rangeBar", "waterfall", "histogram", "polarBar"].includes(String(entry.chart?.variant))) {
    node.boxSize = { x: 466, y: 290, z: node.boxSize?.z ?? 0 };
  }
  const chart: Record<string, unknown> = {
    ...structuredClone(entry.chart), ...(entry.series ? { seriesCount: entry.series } : {}),
  };
  const example = chartExample(chart.variant);
  const columnType = columnChartType({ name: entry.label, widget: node.widget, data: { chart } });
  if (["折线图", "面积图", "双轴图"].includes(entry.category) && entry.chart?.variant !== "rangeArea")
    Object.assign(chart, { tooltipAxisTrigger: true });
  if (entry.chart?.variant === "pathAnimation") Object.assign(chart, { playAnimation: true, startAt: Date.now() });
  const dynamicBar = entry.chart?.variant === "dynamicBar";
  if (dynamicBar) Object.assign(chart, { playAnimation: false });
  let rows: Record<string, unknown>[] = syncedPreset ? structuredClone(syncedPreset.rows)
    : bubblePreset ? bubbleCaseRows(bubblePreset)
    : example ? structuredClone(example.rows)
    : Array.isArray(node.data?.rows) ? node.data.rows as Record<string, unknown>[] : [];
  node.interactions = [
    { id: "chart-entrance", name: "入场动画", event: "componentEnter", action: "playEntrance",
      targetId: "", value: "", animation: "fade", easing: "exponentialIn", durationMs: 1000 },
    { id: "chart-exit", name: "离场动画", event: "componentLeave", action: "playExit",
      targetId: "", value: "", animation: "fade", animationStack: false, durationMs: 1000 },
  ];
  if (dynamicBar) node.interactions.push({
    id: "chart-play", name: "播放动画", event: "click", chartClickObject: "component",
    action: "componentCustom", componentCommand: "playChart", targetId: "", value: "",
  });
  if (entry.chart?.variant === "tBar") {
    node.boxSize = { x: 458, y: 288, z: node.boxSize?.z ?? 0 };
    rows = tGroupedBarData.map(row => ({ ...row }));
    node.data = { ...node.data, tBarFields: { category: "name", values: ["value"] },
      tBarColumnNames: { name: "分类", value: "值1" } };
  }
  if (entry.thumbnail === "grouped-2" || entry.thumbnail === "grouped-3") {
    node.boxSize = entry.thumbnail === "grouped-2"
      ? { x: 458, y: 288, z: node.boxSize?.z ?? 0 }
      : { x: 466, y: 290, z: node.boxSize?.z ?? 0 };
    const third = [550, 650, 600, 300, 700];
    rows = tGroupedBarData.map((row, index) => ({ ...row, value2: 650,
      ...(entry.thumbnail === "grouped-3" ? { value3: third[index] } : {}) }));
  }
  if (entry.thumbnail === "stacked-2" || entry.thumbnail === "stacked-3") {
    node.boxSize = { x: 466, y: 290, z: node.boxSize?.z ?? 0 };
    const values = [1048, 735, 580, 1005, 700, 800, 900, 700];
    const second = [650, 650, 650, 650, 650, 600, 700, 600];
    const third = [550, 550, 500, 654, 521, 355, 400, 600];
    rows = values.map((value, index) => ({ name: `示例${index + 1}`, value, value2: second[index],
      ...(entry.thumbnail === "stacked-3" ? { value3: third[index] } : {}) }));
  }
  if (entry.thumbnail === "percent-stacked") {
    node.boxSize = { x: 466, y: 290, z: node.boxSize?.z ?? 0 };
    const values = [10, 20, 30, 20, 15, 25, 35, 25];
    const second = [20, 35, 25, 15, 10, 30, 10, 15];
    rows = values.map((value, index) => ({ name: index === 7 ? "null" : `示例${index + 1}`,
      value, value2: second[index] }));
  }
  if (!syncedPreset && ["horizontalRange", "rangeArea"].includes(String(entry.chart?.variant))) {
    rows = rows.map((row, i) => {
      const end = Number(row.value) || 0;
      return { ...row, value: Math.round(end * (0.12 + (i % 3) * 0.1)), value2: end };
    });
  }
  if (!syncedPreset && ["waffle", "treemap", "colorRing"].includes(String(entry.chart?.variant))) rows = [
    { name: "类别一", value: 40 }, { name: "类别二", value: 28 },
    { name: "类别三", value: 20 }, { name: "类别四", value: 12 },
  ];
  if (!syncedPreset && entry.chart?.variant === "calendarHeatmap") rows = Array.from({ length: 371 }, (_, i) => ({
    name: `第${i + 1}天`, value: (i * 37 + (i % 11) * 13) % 101,
  }));
  if (!syncedPreset && entry.chart?.variant === "compareFunnel") rows = rows.map((row, i) => ({ ...row,
    value2: Math.round((Number(row.value) || 0) * (0.65 + (i % 3) * 0.12)),
  }));
  if (!syncedPreset && entry.chart?.variant === "sankey") rows = [
    { source: "页面", target: "首页", value: 20 }, { source: "页面", target: "管理", value: 30 },
    { source: "页面", target: "产品", value: 50 }, { source: "首页", target: "模块一", value: 12 },
    { source: "首页", target: "模块二", value: 8 }, { source: "管理", target: "模块二", value: 12 },
    { source: "管理", target: "模块三", value: 18 }, { source: "产品", target: "模块一", value: 20 },
    { source: "产品", target: "模块三", value: 30 },
  ];
  if (entry.chart?.variant === "boxplot") rows = [
    { value1: 850, value2: 960, value3: 840, value4: 890, value5: 890 },
    { value1: 740, value2: 940, value3: 880, value4: 810, value5: 840 },
    { value1: 900, value2: 960, value3: 850, value4: 810, value5: 780 },
    { value1: 980, value2: 1100, value3: 950, value4: 910, value5: 880 },
    { value1: 780, value2: 800, value3: 750, value4: 610, value5: 580 },
  ];
  if (!syncedPreset && entry.chart?.variant === "gantt") rows = [
    { name: "需求梳理", start: "2026-05-04", end: "2026-05-08", value: 1 },
    { name: "原型设计", start: "2026-05-07", end: "2026-05-15", value: 0.7 },
    { name: "系统联调", start: "2026-05-12", end: "2026-05-22", value: 0.35 },
  ];
  if (!syncedPreset && entry.chart?.variant === "timeBubble") rows = [
    { name: "2026-05-01", value: 73 }, { name: "2026-05-24", value: 86 },
    { name: "2026-06-23", value: 65 }, { name: "2026-08-11", value: 22 },
    { name: "2026-09-18", value: 44 },
  ];
  if (!syncedPreset && entry.chart?.variant === "path") rows = [
    { name: "A", x: 5, value: 48 }, { name: "B", x: 60, value: 82 },
    { name: "C", x: 28, value: 18 }, { name: "D", x: 90, value: 62 },
    { name: "E", x: 45, value: 35 },
  ];
  if (dynamicBar) rows = dynamicBarHorizontalRows.map(row => ({ ...row }));
  const series = entry.series;
  if (series && !horizontalPreset && !syncedPreset) {
    rows = rows.map((row, i) => {
      const value = Number(row.value) || 0;
      const item: Record<string, unknown> = { ...row };
      if (series >= 2) item.value2 = row.value2 ?? Math.round(value * (0.48 + (i % 3) * 0.12));
      else delete item.value2;
      if (series >= 3) item.value3 = row.value3 ?? Math.round(value * (0.32 + (i % 2) * 0.13));
      else delete item.value3;
      return item;
    });
  }
  if (horizontalPreset === "tGroupedBar") rows = tGroupedBarHorizontalRows.map(row => ({ ...row }));
  else if (horizontalPreset === "gradientGroupedBar") rows = gradientGroupedBarHorizontalRows.map(row => ({ ...row }));
  else if (horizontalPreset === "stackedBar2") rows = stackedBar2HorizontalRows.map(row => ({ ...row }));
  else if (horizontalPreset === "stackedBar3") rows = stackedBar3HorizontalRows.map(row => ({ ...row }));
  else if (horizontalPreset === "rangeBar") rows = rangeBarHorizontalRows.map(row => ({ ...row }));
  else if (horizontalPreset === "percentStackedBar") rows = percentStackedBarHorizontalRows.map(row => ({ ...row }));
  const boxSamples = entry.chart?.variant === "boxplot";
  const boxColumns = Object.fromEntries(Array.from({ length: 5 }, (_, index) => [
    index ? `value${index + 1}` : "value", `value${index + 1}`,
  ]));
  const columnNames = boxSamples ? { ...boxColumns }
    : syncedPreset ? { ...syncedPreset.columnNames }
    : columnType === "histogram" ? { value: "样本" }
    : dynamicBar ? { name: "种类", value: "销量", period: "月份" }
    : isRangeColumnType(columnType) ? { name: "分类", value: "开始", value2: "结束" }
    : columnType === "waterfall" || columnType === "polar" ? { name: "分类", value: "数值" }
    : { name: "分类", value: "值1", ...(series && series >= 2 ? { value2: "值2" } : {}),
      ...(series === 3 ? { value3: "值3" } : {}) };
  const syncedChartInput = syncedPreset && "chartInput" in syncedPreset ? syncedPreset.chartInput : undefined;
  const resolvedChart = columnType ? columnChartOptions(columnType, chart, node.name) : chart;
  const themedChart = applyThemeToChartConfig(resolvedChart, theme);
  node.data = { ...node.data, theme, rows, chart: themedChart,
    ...(horizontalPreset === "gradientGroupedBar" ? { chartFields: {
      category: "name", values: ["value"], series: "", summaries: ["sum"],
    } } : {}),
    ...(boxSamples ? { chartBoxMode: "samples", chartInput: { columns: boxColumns },
      fieldBindings: { value: Array.from({ length: 5 }, (_, index) => ({ field: `value${index + 1}`, aggregation: "none" })) } } : {}),
    ...(entry.chart?.variant === "bullet" ? { chartInput: { columns: {
      name: "title", ranges: "ranges", value: "actual", value2: "target",
    } } } : {}),
    ...(entry.chart?.variant === "sunburst" ? { chartInput: { columns: {
      id: "id", parent: "parent", name: "name", value: "value", children: "",
    } } } : {}),
    ...(chart.streamMode === "stacked" ? { tBarScripts: [{ ...gradientStackScript }] } : {}),
    ...(syncedChartInput ? { chartInput: structuredClone(syncedChartInput) }
      : entry.chart?.variant === "timeBubble" ? { chartInput: { columns: { name: "name", value: "value" } } } : {}),
    ...(columnType || example || dynamicBar || syncedPreset || boxSamples ? { chartColumnNames: { ...(syncedPreset?.columnNames ?? example?.columns ?? columnNames) } } : {}) };
  return node;
}
