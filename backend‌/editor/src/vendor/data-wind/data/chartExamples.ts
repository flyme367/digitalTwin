import { rangeBarHorizontalRows } from "./horizontalBars";

type Row = Record<string, unknown>;
type Example = { chart: Row; rows: Row[]; columns: Record<string, string> };

const metricRows = [
  { title: "财政收入", ranges: "150,225,300", actual: 270, target: 250 },
  { title: "盈利率", ranges: "20,25,30", actual: 23, target: 26 },
  { title: "平均成交额", ranges: "350,500,600", actual: 100, target: 550 },
  { title: "新客户数量", ranges: "1400,2000,2500", actual: 1650, target: 2100 },
  { title: "满意度", ranges: "3.5,4.25,5", actual: 3.2, target: 4.4 },
];

const areaRows = [
  ["Mon", 140, 120, 320, 220, 220], ["Tue", 232, 282, 132, 402, 302],
  ["Wed", 101, 111, 201, 231, 181], ["Thu", 264, 234, 334, 134, 234],
  ["Fri", 90, 220, 190, 190, 210], ["Sat", 340, 340, 130, 230, 290],
  ["Sun", 250, 310, 220, 120, 150],
].map(([name, value, value2, value3, value4, value5]) => ({
  name, value, value2, value3, value4, value5,
}));

const rainRows = [
  [1, 0.69, 0.1], [2, 0.5, 0.76], [3, 0.8, 1.7], [4, 1.15, 0.1], [5, 1.66, 0.3],
  [6, 8.1, 1.61], [7, 14.65, 1.68], [8, 22.3, 1.5], [9, 22.8, 1.7], [10, 30.38, 1.5],
  [11, 35.74, 2.2], [12, 42.4, 0.4], [13, 58, 0.5], [14, 120.4, 3], [15, 116.8, 2.8],
  [16, 118, 3.2], [18, 124.8, 0.7], [19, 294, 1], [20, 325, 1.8], [21, 308, 0.2],
  [22, 300, 0.1],
].map(([hour, value, value2]) => ({ name: `2009/6/12 ${hour}:00`, value, value2 }));

const categoryColumns = { name: "分类", value: "值1", value2: "值2" };
const dualScale = {
  showRightAxis: true, showRightAxisLine: false, showRightAxisTicks: false,
  rightAxisInverse: true, showGridY: true, showPoints: false, showLegend: true, lineWidth: 1.8,
  axisColor: "#a5b7ca", colors: ["#2695e6", "#b6cce6", "#6d8aab"],
};

export const chartExamples = {
  rangeBar: {
    chart: {
      variant: "rangeBar",
      colors: ["#bbf483", "#ea8146", "#47c5ee", "#1087e4", "#3369d2", "#b4cbeb", "#ebc697", "#ff9845", "#1e9493", "#ff99c3"],
      paletteCycle: true, barWidthMode: "custom", barWidth: 10, barRadius: 0,
      categoryVisibilityMode: "all", showLabels: false, showLegend: false,
      chartHighlightEnabled: true, intervalEmphasisColor: "#d87e55", intervalShowCaps: false,
      showXAxis: true, showAxisLineX: false, showAxisTicksX: false, showAxisLabelX: true,
      showYAxis: true, showAxisLineY: false, showAxisTicksY: false, showAxisLabelY: false,
      xAxisFontSize: 12, xAxisColor: "#a9b1c9", xLabelOffset: 10,
      showGridX: true, showGridY: true, gridStyleX: "dashed", gridStyleY: "dashed",
      gridDashX: 3, gridDashY: 3, gridCategoryBoundariesX: true,
      gridColorX: "#444854", gridColorY: "#444854", axisRoundY: true,
      showTooltip: true, tooltipAxisTrigger: true, tooltipShadowColor: "#4047527e",
      tooltipBackground: "#16181ccd", tooltipShowIcon: true, tooltipShowTitle: false,
      tooltipNameColor: "#cccccc", tooltipTextColor: "#ffffff", tooltipNameSize: 14,
      tooltipFontSize: 14, tooltipDecimals: 0, tooltipPadZeros: false,
      tooltipPaddingX: 10, tooltipPaddingY: 5, tooltipRadius: 5,
      playAnimation: true, triggerDataLinkage: true, animationType: "scroll",
      animationDelay: 1, animationScrollDuration: 0.5, animationScrollHold: 2,
      animationLoop: true, animationInterval: 0,
    },
    rows: [...rangeBarHorizontalRows].reverse().map(row => ({ ...row })),
    columns: { name: "分类", value: "开始", value2: "结束" },
  },
  waterfall: {
    chart: {
      variant: "waterfall", colors: ["#1087e4"],
      barWidth: 0.7, barWidthMode: "auto", waterfallCustomWidth: false,
      showLabels: false, showLegend: true, legendPosition: "top-right", legendMarker: "circle",
      legendMarkerSize: 14, legendFontSize: 12, legendGap: 16, legendColor: "#a9b1c9",
      showAxisLineX: false, showAxisLineY: false, showAxisTicksX: false, showAxisTicksY: false,
      showAxisLabelY: false, xAxisColor: "#a9b1c9", xAxisFontSize: 12, xLabelOffset: 10,
      showGridX: true, showGridY: true, gridCategoryBoundariesX: true,
      gridStyleX: "dashed", gridStyleY: "dashed", gridDashX: 3, gridDashY: 3,
      gridColorX: "#444854", gridColorY: "#444854", axisRoundY: true,
    },
    rows: [
      { name: "日用品", value: 20 }, { name: "伙食费", value: 70 }, { name: "交通费", value: 45 },
      { name: "水电费", value: 66 }, { name: "房租", value: 32 },
    ],
    columns: { name: "分类", value: "消费" },
  },
  histogram: {
    chart: {
      variant: "histogram", colors: ["#3369d2", "#b4cbeb", "#47c5ee", "#1087e4", "#ebc697"],
      barWidthMode: "auto", showLabels: true, labelPosition: "outside", labelSpacing: 3,
      labelColor: "#a9b1c9", labelSize: 12, decimals: 0, showLegend: false,
      xAxisType: "value", xAxisColor: "#a9b1c9", xAxisFontSize: 12, xLabelOffset: 7,
      showAxisLineX: false, showAxisLineY: false, showAxisTicksX: false, showAxisTicksY: false,
      showAxisLabelY: false, showGridX: true, showGridY: true,
      gridColorX: "#44485480", gridColorY: "#44485480", axisRoundY: true,
      tooltipBackground: "#16181ccd", tooltipFontSize: 14, tooltipDecimals: 0,
    },
    rows: [1.2, 3.4, 3.7, 4.3, 5.2, 5.8, 6.1, 6.5, 6.8, 7.3, 7.7, 8.5, 9.7].map(value => ({ value })),
    columns: { value: "title" },
  },
  polarBar: {
    chart: {
      variant: "polarBar", colors: ["#1087e4", "#47c5ee", "#b4cbeb", "#ebc697", "#ea8146"],
      startAngle: 90, polarInnerRadius: 30, polarOuterRadius: 80, fillOpacity: 50,
      showLegend: false, showLabels: true, labelColor: "#ffffff", labelSize: 12,
      decimals: 0, labelPadZeros: false, axisColorX: "#a9b1c9", xAxisFontSize: 12, xLabelOffset: 14,
      showXAxis: true, showYAxis: true, showAxisLineY: false,
      showAxisTicksY: false, showAxisLabelY: false,
      showGridX: false, showGridY: true, gridStyleY: "dashed", gridDashY: 3,
      gridColorY: "#44485480", axisRoundY: true,
      tooltipBackground: "#16181ccd", tooltipFontSize: 14, tooltipDecimals: 0,
    },
    rows: [1000, 735, 580, 900, 600].map((value, index) => ({ name: `示例${index + 1}`, value })),
    columns: { name: "key", value: "value" },
  },
  bullet: {
    chart: {
      variant: "bullet", seriesLabels: ["实际值", "目标值"],
      showLegend: true, legendFontSize: 12, legendMarker: "rect", legendMarkerSize: 18, legendGap: 10,
      bulletAxisInterval: 6,
      bulletRangeLabels: ["差", "良", "优"], bulletShowRangeLabels: false,
      bulletRangeColors: ["#b4cbeb", "#47c5ee", "#1087e4"],
      bulletActualColor: "#16181c40", bulletTargetColor: "#1087e4",
      bulletActualWidth: 11, bulletTargetWidth: 34, bulletTargetStroke: 3,
      bulletActualOrderWidth: 10, bulletCalibrationSpace: 50,
      bulletCategoryFontSize: 14, bulletCategoryFontColor: "#a9b1c9",
      xAxisFontSize: 12, xAxisColor: "#a9b1c9", axisColor: "#a9b1c9",
    },
    rows: metricRows,
    columns: { name: "title", value: "actual", value2: "target", ranges: "ranges" },
  },
  stream: {
    chart: {
      variant: "stream", streamMode: "stacked", seriesCount: 5,
      seriesLabels: ["Line 1", "Line 2", "Line 3", "Line 4", "Line 5"],
      colors: ["#80ffa5", "#00ddff", "#37a2ff", "#ff0087", "#ffbf00"],
      streamBottomColors: ["#01bfec", "#4d77ff", "#7415db", "#87009d", "#e03e4c"],
      showLegend: true, smooth: true, showPoints: false, showLabels: false,
      boundaryGap: false, fillOpacity: 80, lineWidth: 0, axisColor: "#6e7079",
      legendPosition: "top-center", legendFontSize: 12, legendMarkerSize: 14,
      legendColor: "#333333", gridColorY: "#aaaaaa", axisFontSize: 12,
    },
    rows: areaRows,
    columns: { name: "日期", value: "Line 1", value2: "Line 2", value3: "Line 3", value4: "Line 4", value5: "Line 5" },
  },
  pathAnimation: {
    chart: {
      variant: "pathAnimation", showLegend: false, showPoints: true,
      pathShape: "square", pathLoop: true, pathMarker: "trail",
      pathLineColor: "#00a1ff", pathLineWidth: 3,
      pathTrailLength: 60, pathTrailWidth: 7, pathMarkerColor: "#fffcd3",
      pointRadius: 10, graphAutoRotation: true, duration: 5, showTooltip: false,
    },
    rows: [],
    columns: {},
  },
  rainRelation: {
    chart: {
      ...dualScale, variant: "rainRelation", seriesLabels: ["流量", "降水量"], boundaryGap: false,
      xAxisType: "category", rightAxisStart: 2, axisRoundY: true, axisDecimalsY: 0,
      rightAxisDecimals: 2, showGridX: true, gridStyleX: "dotted", gridStyleY: "dotted",
      gridColorX: "#444854", gridColorY: "#444854", axisColor: "#a9b1c9", axisFontSize: 12, lineWidth: 2,
      colors: ["#1087e4", "#b4cbeb"],
      kitLineGradients: [{ angle: 90, stops: [
        { position: 0, color: "#1087e4" }, { position: 37.5, color: "#1087e4" },
        { position: 100, color: "#47c5ee" },
      ] }, null],
      kitAreaGradients: [{ angle: 180, stops: [
        { position: 0, color: "#1890ff80" }, { position: 100, color: "#47c5ee00" },
      ] }, { angle: 180, stops: [
        { position: 0, color: "#b4cbeb80" }, { position: 100, color: "#b4cbeb00" },
      ] }],
      fillOpacity: 100, tooltipAxisTrigger: true, tooltipShowVerticalPointer: true,
      tooltipShowTitle: false, tooltipDecimals: 0, tooltipRightDecimals: 2,
      tooltipBackground: "#16181ccd", tooltipTextColor: "#ffffff", tooltipNameColor: "#cccccc",
      showDataZoom: true, zoomHeight: 16, zoomBottom: 10,
      playAnimation: true, animationType: "scroll", animationDelay: 1, animationScrollDuration: 0.5,
      animationScrollHold: 2, animationLoop: true, animationInterval: 0,
      kitPadding: [46, 39, 53, 34],
    },
    rows: rainRows,
    columns: { name: "时间", value: "流量", value2: "降水量" },
  },
  rainBars: {
    chart: {
      ...dualScale, variant: "rainBars", dualBarsOnRight: true, axisInverseY: false, showYAxis: false,
      axisRoundY: true, showGridY: false, showRightGrid: true, axisFontSize: 12,
      colors: ["#1087e4", "#b4cbeb", "#5d7092"], seriesLabels: ["值1", "值2", "值3"],
      legendFontSize: 12, legendMarkerSize: 10, legendGap: 25, legendColor: "#a9b1c9",
      barWidth: 8, rainBarGap: 10, barRadius: 0, lineWidth: 2, showPoints: true, pointRadius: 2.5,
      categoryVisibilityMode: "custom", visibleCategoryCount: 5,
      playAnimation: true, animationType: "carousel", animationCarouselType: "current",
      animationDelay: 1, animationRowHold: 2, animationLoop: true, animationInterval: 0,
      tooltipAxisTrigger: true, tooltipShowTitle: false, tooltipDecimals: 0, tooltipRightDecimals: 0,
      tooltipBackground: "#16181ccd", tooltipTextColor: "#ffffff", tooltipNameColor: "#cccccc",
      kitPadding: [28, 39, 52, 20],
    },
    rows: [[1048, 650, 250], [735, 650, 600], [580, 650, 450],
      [1005, 650, 300], [700, 650, 360]].map(([value, value2, value3], index) => ({
      name: `示例${index + 1}`, value, value2, value3,
    })),
    columns: { ...categoryColumns, value3: "值3" },
  },
  pictorial: {
    chart: {
      variant: "pictorial", colors: ["#1087e4", "#b4cbeb"], seriesLabels: ["值1", "值2"],
      barWidth: 12, barGroupGap: 18, symbolCount: 20, symbolShape: "slant", symbolGap: 48,
      showLegend: true, legendFontSize: 12, legendMarkerSize: 10, legendGap: 25, legendColor: "#a9b1c9",
      showGridY: true, gridColorY: "#444854", axisRoundY: true, axisColor: "#a9b1c9", axisFontSize: 12,
      playAnimation: true, animationType: "carousel", animationCarouselType: "current",
      animationDelay: 1, animationRowHold: 2, animationLoop: true, animationInterval: 0,
      tooltipAxisTrigger: true, tooltipShowTitle: false, tooltipDecimals: 0, tooltipShadowColor: "#40475230",
      tooltipBackground: "#16181ccd", tooltipTextColor: "#ffffff", tooltipNameColor: "#cccccc",
      kitPadding: [39, 24, 20, 44],
    },
    rows: [1048, 735, 580, 1005, 700].map((value, index) => ({
      name: `示例${index + 1}`, value, value2: 650,
    })),
    columns: categoryColumns,
  },
  sunburst: {
    chart: {
      variant: "sunburst", pieSize: 95, innerRadius: 0, sunburstDepth: 6,
      sunburstLabelRotate: "radial", showLabels: true, labelSize: 12,
      labelColor: "#ffffff", pieGap: 1, pieBorderWidth: 1, pieBorderColor: "#0b1220",
      colors: ["#47c5ee", "#1087e4", "#b4cbeb", "#ebc697", "#ea8146"], paletteCycle: true,
      tooltipBackground: "#4d4d4dfc", tooltipTextColor: "#ffffff", tooltipDecimals: 0,
      playAnimation: true, duration: 1,
    },
    rows: [
      { id: "root-a", parent: "", name: "Business A", owner: "Team Alpha", description: "North region" },
      { id: "root-b", parent: "", name: "Business B", owner: "Team Beta", description: "South region" },
      { id: "a-1", parent: "root-a", name: "Module A", owner: "Team Alpha", description: "Platform" },
      { id: "a-2", parent: "root-a", name: "Module B", value: 1, owner: "Team Alpha", description: "Service" },
      { id: "a-1-1", parent: "a-1", name: "Node A1", value: 1, owner: "Alice", description: "Core capability" },
      { id: "a-1-2", parent: "a-1", name: "Node A2", value: 1, owner: "Bob", description: "Shared support" },
      { id: "b-1", parent: "root-b", name: "Module C", value: 1, owner: "Chris", description: "Market growth" },
      { id: "b-2", parent: "root-b", name: "Module D", value: 1, owner: "Dora", description: "Operations" },
    ],
    columns: { id: "id", parent: "parent", name: "name", value: "value", owner: "owner", description: "description" },
  },
} satisfies Record<string, Example>;

export function chartExample(variant: unknown): Example | undefined {
  return typeof variant === "string" && Object.hasOwn(chartExamples, variant)
    ? chartExamples[variant as keyof typeof chartExamples] : undefined;
}

export const gradientStackScript = {
  id: "gradient-stack-demo",
  name: "ECharts二开基础示例",
  fileName: "code/EchartsDemo1.lua",
  enabled: true,
  code: `-- @lang: lua54
-- @hook: mounted
-- @settings: {"smooth":true,"opacity":72}
local EchartsDemo1 = {
  smooth = true,
  opacity = Decimal.default(72, { min = 0, max = 100, step = 1, label = "填充透明度" }),
}

function EchartsDemo1:mounted()
  self.element:set_option("chart.smooth", self.smooth == true)
  self.element:set_option("chart.fillOpacity", self.opacity.value)
  if self.chart and self.chart.setOption then
    self.chart:setOption({
      tooltip = { trigger = "axis" },
      series = { { type = "line", smooth = self.smooth == true } },
    })
  end
end

function EchartsDemo1:on_property_changed(name)
  if name == "smooth" then
    self.element:set_option("chart.smooth", self.smooth == true)
  elseif name == "opacity" then
    self.element:set_option("chart.fillOpacity", self.opacity.value)
  end
  if self.chart and self.chart.setOption then
    self.chart:setOption({
      series = { { type = "line", smooth = self.smooth == true } },
    })
  end
end

return EchartsDemo1`,
  settingsJson: JSON.stringify({ smooth: true, opacity: 72 }, null, 2),
};
