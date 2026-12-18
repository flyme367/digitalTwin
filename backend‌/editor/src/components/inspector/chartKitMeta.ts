import { resolveDocUrl } from "@/lib/docsConfig"
import { chartCatalog } from "@/vendor/data-wind/data/chartCatalog"
import { columnChartInfo, columnChartType } from "@/vendor/data-wind/data/columnChart"
import type { WidgetConfig, WidgetKind } from "@/vendor/data-wind/data/editor"

export type ChartKitInfo = {
  title: string
  version: string | null
  manual: string | null
}

type ChartKitEntry = {
  title: string
  version: string | null
  docSlug: string
}

function toChartKitInfo(entry: ChartKitEntry): ChartKitInfo {
  const manual = resolveDocUrl(entry.docSlug) || null
  return {
    title: entry.title,
    version: entry.version,
    manual,
  }
}

const KIT_TYPE_INFO: Record<string, ChartKitEntry> = {
  "widget.echarts.area": { title: "面积图", version: "0.0.2", docSlug: "charts/area" },
  "widget.echarts.area-interval": { title: "区间面积图", version: "0.1.0", docSlug: "charts/area-interval" },
  "widget.echarts.area-stack": { title: "堆叠面积图", version: "0.0.2", docSlug: "charts/area-stack" },
  "widget.echarts.bar": { title: "分组条形图", version: "0.1.0", docSlug: "charts/bar" },
  "widget.echarts.bar-percent": { title: "百分比堆叠条形图", version: "0.1.0", docSlug: "charts/bar-percent" },
  "widget.echarts.bar-stack": { title: "堆叠条形图", version: "0.1.0", docSlug: "charts/bar-stack" },
  "widget.echarts.biaxial": { title: "分组双轴图", version: "0.1.0", docSlug: "charts/biaxial" },
  "widget.echarts.biaxial-reverse": { title: "柱形雨量图", version: "0.1.0", docSlug: "charts/biaxial-reverse" },
  "widget.echarts.biaxial-stack": { title: "堆叠双轴图", version: "0.1.0", docSlug: "charts/biaxial-stack" },
  "widget.echarts.box-diagram": { title: "箱型图", version: "0.1.0", docSlug: "charts/boxplot" },
  "widget.echarts.bubble": { title: "气泡图", version: "0.0.2", docSlug: "charts/bubble" },
  "widget.echarts.bullet": { title: "子弹图", version: "0.1.0", docSlug: "charts/bullet" },
  "widget.echarts.color-lump": { title: "色块图1", version: "0.1.0", docSlug: "charts/color-blocks" },
  "widget.echarts.column": { title: "分组柱状图", version: "0.1.1", docSlug: "charts/column" },
  "widget.echarts.column-percent": { title: "百分比堆叠柱状图", version: "0.1.0", docSlug: "charts/column-percent" },
  "widget.echarts.column-stack": { title: "堆叠柱状图", version: "0.1.0", docSlug: "charts/column-stack" },
  "widget.echarts.column-stack3": { title: "3D堆叠柱状图", version: "0.1.1", docSlug: "charts/column-3d-stack" },
  "widget.echarts.column3": { title: "3D柱状图", version: "0.1.1", docSlug: "charts/column-3d" },
  "widget.echarts.donut": { title: "环形图", version: "0.0.2", docSlug: "charts/donut" },
  "widget.echarts.donut3": { title: "3D环形图", version: "0.1.0", docSlug: "charts/donut-3d" },
  "widget.echarts.funnel": { title: "漏斗图", version: "0.1.0", docSlug: "charts/funnel" },
  "widget.echarts.funnel-contrast": { title: "对比漏斗图", version: "0.1.0", docSlug: "charts/funnel-contrast" },
  "widget.echarts.funnel-symmetric": { title: "对称漏斗图", version: "0.1.0", docSlug: "charts/funnel-symmetric" },
  "widget.echarts.gantt": { title: "甘特图", version: "0.1.0", docSlug: "charts/gantt" },
  "widget.echarts.gauge": { title: "仪表盘", version: "0.1.0", docSlug: "charts/gauge" },
  "widget.echarts.heatmap": { title: "热力图", version: "0.1.0", docSlug: "charts/heatmap" },
  "widget.echarts.histogram": { title: "直方图", version: "0.1.0", docSlug: "charts/histogram" },
  "widget.echarts.interval-graph": { title: "基础区间条形图", version: null, docSlug: "charts/bar-range" },
  "widget.echarts.interval-histogram": { title: "区间柱状图", version: "0.1.0", docSlug: "charts/column-range" },
  "widget.echarts.line": { title: "折线图", version: "0.0.2", docSlug: "charts/line" },
  "widget.echarts.liquid": { title: "水球图", version: "0.1.0", docSlug: "charts/liquid" },
  "widget.echarts.pie": { title: "饼状图", version: "0.0.2", docSlug: "charts/pie" },
  "widget.echarts.pie3": { title: "3D饼状图", version: "0.1.0", docSlug: "charts/pie-3d" },
  "widget.echarts.pizza": { title: "披萨图", version: "0.1.0", docSlug: "charts/pizza" },
  "widget.echarts.polar-heatmap": { title: "色块图2", version: "0.1.0", docSlug: "charts/polar-heatmap" },
  "widget.echarts.progress": { title: "百分比图", version: "0.1.0", docSlug: "charts/progress" },
  "widget.echarts.progress-v2": { title: "百分比图", version: "0.1.0", docSlug: "charts/progress" },
  "widget.echarts.punch": { title: "时间序列气泡图", version: "0.1.0", docSlug: "charts/punch" },
  "widget.echarts.radar": { title: "雷达图", version: "0.1.0", docSlug: "charts/radar" },
  "widget.echarts.radial": { title: "玉珏图", version: "0.1.1", docSlug: "charts/radial" },
  "widget.echarts.river": { title: "河流图", version: "0.1.0", docSlug: "charts/river" },
  "widget.echarts.roadmap": { title: "路径图", version: "0.0.2", docSlug: "charts/roadmap" },
  "widget.echarts.rose": { title: "玫瑰图", version: "0.1.0", docSlug: "charts/rose" },
  "widget.echarts.rose-donut": { title: "玫瑰环图", version: "0.1.0", docSlug: "charts/rose-donut" },
  "widget.echarts.rose3": { title: "3D玫瑰图", version: "0.1.0", docSlug: "charts/rose-3d" },
  "widget.echarts.rose3-donut": { title: "3D玫瑰环图", version: "0.1.0", docSlug: "charts/rose-3d-donut" },
  "widget.echarts.sankey-v2": { title: "桑基图", version: "0.1.0", docSlug: "charts/sankey" },
  "widget.echarts.scatter": { title: "散点图", version: "0.0.2", docSlug: "charts/scatter" },
  "widget.echarts.treemap": { title: "矩形图", version: "0.1.1", docSlug: "charts/treemap" },
  "widget.echarts.waffle": { title: "华夫图", version: "0.1.0", docSlug: "charts/waffle" },
  "widget.echarts.waterfall": { title: "瀑布图", version: "0.1.0", docSlug: "charts/waterfall" },
}

const VARIANT_KIT_INFO: Record<string, ChartKitEntry> = {
  tBar: { title: "分组柱状图", version: "0.1.1", docSlug: "charts/column" },
  bubbleBars: { title: "柱状气泡图", version: "0.1.0", docSlug: "charts/column" },
  horizontalBubble: { title: "条形气泡图", version: "0.1.0", docSlug: "charts/bar" },
  horizontalPercent: { title: "百分比堆叠条形图", version: "0.1.0", docSlug: "charts/bar-percent" },
  horizontalRange: { title: "基础区间条形图", version: null, docSlug: "charts/bar-range" },
  histogram: { title: "直方图", version: "0.1.0", docSlug: "charts/histogram" },
  rangeBar: { title: "区间柱状图", version: "0.1.0", docSlug: "charts/column-range" },
  waterfall: { title: "瀑布图", version: "0.1.0", docSlug: "charts/waterfall" },
  dynamicBar: { title: "动态条形图", version: "0.1.0", docSlug: "charts/bar" },
  rangeArea: { title: "区间面积图", version: "0.1.0", docSlug: "charts/area-interval" },
  dualGrouped: { title: "分组双轴图", version: "0.1.0", docSlug: "charts/biaxial" },
  dualStacked: { title: "堆叠双轴图", version: "0.1.0", docSlug: "charts/biaxial-stack" },
  dualReverse: { title: "柱形雨量图", version: "0.1.0", docSlug: "charts/biaxial-reverse" },
  progress: { title: "百分比图", version: "0.1.0", docSlug: "charts/progress" },
  roseRing: { title: "玫瑰环图", version: "0.1.0", docSlug: "charts/rose-donut" },
  timeBubble: { title: "时间序列气泡图", version: "0.1.0", docSlug: "charts/punch" },
  lineBubble: { title: "气泡图2", version: "0.1.0", docSlug: "charts/bubble" },
  compareFunnel: { title: "对比漏斗图", version: "0.1.0", docSlug: "charts/funnel-contrast" },
  symmetricFunnel: { title: "对称漏斗图", version: "0.1.0", docSlug: "charts/funnel-symmetric" },
  heatmap: { title: "基础热力图", version: "0.1.0", docSlug: "charts/heatmap" },
  calendarHeatmap: { title: "日历热力图", version: "0.1.0", docSlug: "charts/heatmap" },
  waffle: { title: "华夫图", version: "0.1.0", docSlug: "charts/waffle" },
  treemap: { title: "矩形图", version: "0.1.1", docSlug: "charts/treemap" },
  colorRing: { title: "色块图2", version: "0.1.0", docSlug: "charts/polar-heatmap" },
  polarHeatmap: { title: "色块图2", version: "0.1.0", docSlug: "charts/polar-heatmap" },
  colorBlocks: { title: "色块图1", version: "0.1.0", docSlug: "charts/color-blocks" },
  stream: { title: "河流图", version: "0.1.0", docSlug: "charts/river" },
  sankey: { title: "桑基图", version: "0.1.0", docSlug: "charts/sankey" },
  jade: { title: "玉珏图", version: "0.1.0", docSlug: "charts/radial" },
  gantt: { title: "甘特图", version: "0.1.0", docSlug: "charts/gantt" },
  path: { title: "路径图", version: "0.0.2", docSlug: "charts/roadmap" },
  pizza: { title: "披萨图", version: "0.1.0", docSlug: "charts/pizza" },
  boxplot: { title: "箱型图", version: "0.1.0", docSlug: "charts/boxplot" },
  bullet: { title: "子弹图", version: "0.1.0", docSlug: "charts/bullet" },
  pathAnimation: { title: "SVG路径动画", version: "0.1.0", docSlug: "charts/roadmap" },
  rainRelation: { title: "雨量关系图", version: "0.1.0", docSlug: "charts/biaxial-reverse" },
  rainBars: { title: "柱形雨量图", version: "0.1.0", docSlug: "charts/biaxial-reverse" },
  pictorial: { title: "图形柱状图", version: "0.1.0", docSlug: "charts/column" },
  sunburst: { title: "旭日图", version: "0.1.0", docSlug: "charts/sunburst" },
}

const KIND_KIT_INFO: Partial<Record<WidgetKind, ChartKitEntry>> = {
  bar: { title: "基础柱状图", version: "0.1.0", docSlug: "charts/column" },
  barGradient: { title: "渐变柱状图", version: "0.1.0", docSlug: "charts/column" },
  barGrouped: { title: "分组柱状图", version: "0.1.1", docSlug: "charts/column" },
  barStacked: { title: "堆叠柱状图", version: "0.1.0", docSlug: "charts/column-stack" },
  barPercent: { title: "百分比堆叠柱状图", version: "0.1.0", docSlug: "charts/column-percent" },
  barHorizontal: { title: "分组条形图", version: "0.1.0", docSlug: "charts/bar" },
  barHorizontalStacked: { title: "堆叠条形图", version: "0.1.0", docSlug: "charts/bar-stack" },
  line: { title: "折线图", version: "0.0.2", docSlug: "charts/line" },
  lineSmooth: { title: "折线图", version: "0.0.2", docSlug: "charts/line" },
  lineMulti: { title: "折线图", version: "0.0.2", docSlug: "charts/line" },
  area: { title: "基础面积图", version: "0.1.0", docSlug: "charts/area" },
  areaGradient: { title: "渐变面积图", version: "0.1.0", docSlug: "charts/area" },
  areaStacked: { title: "堆叠面积图", version: "0.1.0", docSlug: "charts/area-stack" },
  dualAxis: { title: "双轴图", version: "0.1.0", docSlug: "charts/biaxial" },
  radar: { title: "基础雷达图", version: "0.1.0", docSlug: "charts/radar" },
  radarFilled: { title: "填充雷达图", version: "0.1.0", docSlug: "charts/radar" },
  pie: { title: "环形图", version: "0.0.2", docSlug: "charts/donut" },
  pieBasic: { title: "基础饼状图", version: "0.1.0", docSlug: "charts/pie" },
  pieRose: { title: "基础玫瑰图", version: "0.1.0", docSlug: "charts/rose" },
  scatter: { title: "基础散点图", version: "0.1.0", docSlug: "charts/scatter" },
  bubble: { title: "基础气泡图", version: "0.1.0", docSlug: "charts/bubble" },
  gauge: { title: "基础仪表盘", version: "0.1.0", docSlug: "charts/gauge" },
  waterball: { title: "基础水球图", version: "0.1.0", docSlug: "charts/liquid" },
  funnel: { title: "基础漏斗图", version: "0.1.0", docSlug: "charts/funnel" },
  heatmap: { title: "基础热力图", version: "0.1.0", docSlug: "charts/heatmap" },
  bar3dGrouped: { title: "3D分组柱状图", version: "0.1.0", docSlug: "charts/column-3d" },
  bar3dStacked: { title: "3D堆叠柱状图", version: "0.1.0", docSlug: "charts/column-3d-stack" },
  pie3d: { title: "3D饼状图", version: "0.1.0", docSlug: "charts/pie-3d" },
  donut3d: { title: "3D环形图", version: "0.1.0", docSlug: "charts/donut-3d" },
  rose3d: { title: "3D玫瑰图", version: "0.1.0", docSlug: "charts/rose-3d" },
  roseRing3d: { title: "3D玫瑰环图", version: "0.1.0", docSlug: "charts/rose-3d-donut" },
}

export function getChartKitInfo(
  kind: WidgetKind,
  data: Record<string, unknown>,
  layerName = "",
): ChartKitInfo {
  const kitType = typeof data.kitType === "string" ? data.kitType : ""
  if (kitType && Object.hasOwn(KIT_TYPE_INFO, kitType)) {
    return toChartKitInfo(KIT_TYPE_INFO[kitType]!)
  }

  const chart =
    data.chart && typeof data.chart === "object" && !Array.isArray(data.chart)
      ? (data.chart as Record<string, unknown>)
      : {}
  const chartKitType = typeof chart.kitType === "string" ? chart.kitType : ""
  if (chartKitType && Object.hasOwn(KIT_TYPE_INFO, chartKitType)) {
    return toChartKitInfo(KIT_TYPE_INFO[chartKitType]!)
  }
  const variant = String(chart.variant ?? "")

  if (variant === "stream" && chart.streamMode === "stacked") {
    return toChartKitInfo({ title: "ECharts二开", version: "0.0.1", docSlug: "charts/echarts-custom" })
  }
  if (variant === "tBar" && kind === "barHorizontal") {
    return toChartKitInfo({ title: "T型分组条形图", version: "0.1.0", docSlug: "charts/bar" })
  }
  if (variant && Object.hasOwn(VARIANT_KIT_INFO, variant)) {
    return toChartKitInfo(VARIANT_KIT_INFO[variant]!)
  }

  const node = { widget: { kind } as WidgetConfig, data, name: layerName }
  const colType = columnChartType(node)
  if (colType) {
    const info = columnChartInfo[colType]
    return toChartKitInfo({
      title: info.title,
      version: info.version,
      docSlug: `charts/${colType}`,
    })
  }

  if (KIND_KIT_INFO[kind]) {
    return toChartKitInfo(KIND_KIT_INFO[kind]!)
  }

  const entry = chartCatalog.find((item) => item.kind === kind)
  return toChartKitInfo({
    title: entry?.category ?? "图表组件",
    version: "0.1.0",
    docSlug: "charts",
  })
}

export function mergeChartPatch(
  chart: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...chart }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      delete next[key]
    } else {
      next[key] = value
    }
  }
  return next
}

export function deleteChartKeys(
  chart: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...chart }
  for (const key of keys) {
    const top = key.split(".")[0]
    if (top) delete next[top]
  }
  return next
}

