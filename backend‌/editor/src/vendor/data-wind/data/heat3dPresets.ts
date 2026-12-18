import type { WidgetKind } from "./editor";

export type Heat3dSlug =
  | "heatmap"
  | "calendar-heatmap"
  | "waffle"
  | "treemap"
  | "color-ring"
  | "color-blocks"
  | "bar-3d-grouped"
  | "bar-3d-stacked"
  | "pie-3d"
  | "donut-3d"
  | "rose-3d"
  | "rose-ring-3d";

export interface Heat3dPreset {
  kind: WidgetKind;
  label: string;
  category: "热力图" | "色块图" | "3D图表";
  series?: 1 | 2 | 3;
  color: string;
  boxSize: [number, number];
  rows: Record<string, unknown>[];
  columnNames: Record<string, string>;
  chart: Record<string, unknown>;
}

const commonTooltipDefaults = {
  showTooltip: true,
  tooltipBackground: "#16181ccd",
  tooltipPaddingX: 10,
  tooltipPaddingY: 5,
  tooltipRadius: 5,
  tooltipShowIcon: true,
  tooltipPosition: "auto",
  tooltipFormat: "normal",
  tooltipComma: false,
  tooltipDecimals: 0,
  tooltipPadZeros: false,
  tooltipNameColor: "#cccccc",
  tooltipNameSize: 14,
  tooltipTextColor: "#ffffff",
  tooltipFontSize: 14,
  tooltipShowTitle: false,
  tooltipTitleColor: "#ffffff",
  tooltipTitleSize: 16,
  tooltipShowUnitName: false,
  tooltipUnit: "",
  tooltipUnitColor: "#ffffff",
  tooltipUnitSize: 16,
} as const;

const commonLegendDefaults = {
  showLegend: true,
  legendType: "plain",
  legendPosition: "top-right",
  legendFontSize: 12,
  legendColor: "#a9b1c9",
  legendGap: 10,
  legendMaxChars: 100,
  legendMarker: "circle",
  legendMarkerSize: 10,
} as const;

const commonAnimationDefaults = {
  playAnimation: false,
  triggerDataLinkage: true,
  animationType: "scroll",
  animationCarouselType: "current",
  animationDelay: 1,
  animationScrollDuration: 0.5,
  animationScrollHold: 2,
  animationRowHold: 2,
  animationLoop: true,
  animationInterval: 0,
} as const;

// Gradient lattice for the reference preset's 30 × 30 Perlin noise field.
const heatmapGradients = [
  [[-1, 0], [-1, 0]],
  [[1, 0], [0, 1]],
  [[-1, 1], [-1, 1]],
] as const;

function heatmapFade(t: number) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function heatmapMix(a: number, b: number, t: number) {
  return (1 - t) * a + t * b;
}

function heatmapDot([dx, dy]: readonly [number, number], x: number, y: number) {
  return dx * x + dy * y;
}

function defaultHeatmapRows() {
  const rows: { x: string; name: string; value: number }[] = [];
  for (let column = 1; column <= 30; column++) {
    const x = column / 40;
    const mixX = heatmapFade(x);
    for (let row = 1; row <= 30; row++) {
      const sampleY = row / 20;
      const section = sampleY < 1 ? 0 : 1;
      const y = sampleY - section;
      const [lowLeft, lowRight] = heatmapGradients[section];
      const [highLeft, highRight] = heatmapGradients[section + 1]!;
      const low = heatmapMix(heatmapDot(lowLeft, x, y), heatmapDot(lowRight, x - 1, y), mixX);
      const high = heatmapMix(heatmapDot(highLeft, x, y - 1), heatmapDot(highRight, x - 1, y - 1), mixX);
      rows.push({
        x: String(column),
        name: String(row),
        value: 0.5 + heatmapMix(low, high, heatmapFade(y)),
      });
    }
  }
  return rows;
}

const calendarHeatmapRows: Record<string, unknown>[] = [
  { name: "2022-01", value: 1000 },
  { name: "2022-02", value: 859 },
  { name: "2022-03", value: 652 },
  { name: "2022-04", value: 222 },
  { name: "2022-05", value: 435 },
  { name: "2022-06", value: 789 },
  { name: "2022-07", value: 1500 },
  { name: "2022-08", value: 1120 },
  { name: "2022-09", value: 789 },
];

const waffleRows: Record<string, unknown>[] = [
  { name: "示例1", value: 859 },
  { name: "示例2", value: 652 },
  { name: "示例3", value: 222 },
  { name: "示例4", value: 435 },
  { name: "示例5", value: 789 },
  { name: "示例6", value: 789 },
];

const treemapRows: Record<string, unknown>[] = [
  { name: "示例1", value: 1048 },
  { name: "示例2", value: 735 },
  { name: "示例3", value: 580 },
  { name: "示例4", value: 1005 },
  { name: "示例5", value: 700 },
];

const polarHeatmapRows: Record<string, unknown>[] = [
  { x: "2020", name: "折线图", value: 1000 },
  { x: "2020", name: "柱状图", value: 859 },
  { x: "2020", name: "条形图", value: 652 },
  { x: "2021", name: "折线图", value: 222 },
  { x: "2021", name: "柱状图", value: 435 },
  { x: "2021", name: "条形图", value: 789 },
  { x: "2022", name: "折线图", value: 1500 },
  { x: "2022", name: "柱状图", value: 1120 },
  { x: "2022", name: "条形图", value: 789 },
];

const bar3dRows: Record<string, unknown>[] = [
  { name: "示例1", value: 1048, value2: 650 },
  { name: "示例2", value: 735, value2: 650 },
  { name: "示例3", value: 580, value2: 650 },
  { name: "示例4", value: 1005, value2: 650 },
  { name: "示例5", value: 700, value2: 650 },
];

const pie3dRows: Record<string, unknown>[] = [
  { name: "铅", value: 130 },
  { name: "铝", value: 58 },
  { name: "金", value: 10 },
  { name: "锌", value: 25 },
  { name: "铁", value: 95 },
  { name: "银", value: 50 },
  { name: "铜", value: 60 },
];

const rose3dRows: Record<string, unknown>[] = [
  { name: "铅", value: 80 },
  { name: "铝", value: 76 },
  { name: "金", value: 45 },
  { name: "锌", value: 70 },
  { name: "铁", value: 70 },
  { name: "银", value: 55 },
  { name: "铜", value: 60 },
];

const polarHeatmapCommon = {
  heatmapMin: 222,
  heatmapMax: 1500,
  polarHeatmapBorderWidth: 1,
  polarHeatmapBorderColor: "#444854",
  axisColor: "#a9b1c9",
  axisFontSize: 12,
  ...commonLegendDefaults,
  showLegend: false,
  ...commonTooltipDefaults,
  tooltipShowIcon: false,
} as const;

const bar3dCommon = {
  seriesCount: 2,
  seriesLabels: ["值1", "值2"],
  colors: ["#1087e4", "#47c5ee"],
  paletteCycle: true,
  bar3dShape: "cuboid",
  barWidth: 10,
  bar3dSpacing: 30,
  bar3dBarGap: 10,
  bar3dBaseZero: true,
  bar3dColorFollowShape: false,
  bar3dFaceColors: [
    { front: "#1087e4", side: "#0d4e82", top: "#4aa6f0", border: "transparent" },
    { front: "#47c5ee", side: "#226379", top: "#7ed8f5", border: "transparent" },
  ],
  bar3dBackgroundFront: "transparent",
  bar3dBackgroundSide: "transparent",
  bar3dBackgroundTop: "transparent",
  bar3dBorderWidth: 0,
  bar3dUnselectedOpacity: 30,
  bar3dHighlightEnabled: false,
  categoryVisibilityMode: "all",
  visibleCategoryCount: 10,
  zeroRemoval: false,
  showXAxis: true,
  showAxisLabelX: true,
  showAxisLineX: true,
  axisLineStyleX: "solid",
  axisLineColorX: "#444854",
  axisLineWidthX: 1,
  showAxisTicksX: false,
  axisColorX: "#a9b1c9",
  axisFontSizeX: 12,
  xLabelOffset: 10,
  showYAxis: true,
  showAxisLabelY: true,
  axisLineStyleY: "solid",
  axisLineColorY: "#444854",
  axisLineWidthY: 1,
  showAxisTicksY: false,
  axisColorY: "#a9b1c9",
  axisFontSizeY: 12,
  yLabelOffset: 10,
  axisRangeModeY: "adaptive",
  showGrid: true,
  showLabels: false,
  labelFormat: "value",
  decimals: 2,
  labelPadZeros: false,
  labelPosition: "outside",
  labelSize: 12,
  labelColor: "#ffffff",
  ...commonLegendDefaults,
  ...commonTooltipDefaults,
  ...commonAnimationDefaults,
} as const;

const pie3dCommon = {
  colors: ["#1087e480", "#b4cbeb80", "#bbf48380", "#ea814680", "#47c5ee80", "#ebc69780", "#3369d280"],
  paletteCycle: true,
  pie3dStartAngle: 270,
  pie3dSize: 75,
  pie3dUpliftAngle: 45,
  pie3dUpliftHeight: 20,
  pie3dBackgroundColor: "transparent",
  pie3dBorderWidth: 0,
  pie3dBorderColor: "#5b8ff9",
  pie3dLabelEnabled: true,
  pie3dLabelPosition: "outside",
  pie3dLabelNameInside: true,
  pie3dLabelNameOutside: true,
  pie3dLabelValueInside: false,
  pie3dLabelValueOutside: true,
  pie3dLabelFormat: "normal",
  pie3dLabelDecimals: 0,
  pie3dLabelPadZeros: false,
  pie3dLabelUnit: "",
  pie3dLabelOffsetY: 10,
  pie3dLabelNameTruncate: false,
  pie3dLabelNameMaxLength: 10,
  pie3dLabelAutoAlign: false,
  pie3dLabelAutoLine: false,
  pie3dLabelAutoVerticalDistance: 0,
  pie3dLabelAutoHorizontalDistance: 0,
  pie3dLabelCenterDistance: 73,
  pie3dLabelLineWidth: 2,
  pie3dLabelLineFirstLength: 10,
  pie3dLabelLineSecondLength: 50,
  pie3dLabelFontSize: 12,
  pie3dLabelColor: "#a9b1c9",
  pie3dLabelFontFamily: "sans-serif",
  ...commonLegendDefaults,
  showLegend: false,
  ...commonTooltipDefaults,
} as const;

export const heat3dPresets: Record<Heat3dSlug, Heat3dPreset> = {
  heatmap: {
    kind: "heatmap",
    label: "基础热力图",
    category: "热力图",
    color: "#1087e4",
    boxSize: [466, 290],
    rows: defaultHeatmapRows(),
    columnNames: { x: "date", name: "category", value: "value" },
    chart: {
      variant: "heatmap",
      heatmapSmooth: true,
      heatmapMin: 0,
      heatmapMax: 1,
      heatmapColors: ["#1087e4", "#47c5ee", "#b4cbeb", "#ebc697", "#ea8146"],
      colors: ["#1087e4", "#47c5ee", "#b4cbeb", "#ebc697", "#ea8146"],
      cellGap: 0,
      showLegend: true,
      legendPosition: "top-center",
      heatmapLegendOrient: "horizontal",
      heatmapLegendType: "plain",
      heatmapLegendWidth: 20,
      heatmapLegendHeight: 100,
      heatmapLegendHandleSize: 105,
      heatmapLegendFontSize: 12,
      heatmapLegendColor: "#a9b1c9",
      heatmapLegendItemGap: 8,
      heatmapLegendOffset: [0, 0],
      kitPadding: [0, 50, 0, 50],
      tBarPaddingModes: ["auto", "custom", "auto", "custom"],
      showXAxis: false,
      showAxisLabelX: false,
      showYAxis: false,
      showAxisLabelY: false,
      showLabels: false,
      ...commonTooltipDefaults,
    },
  },
  "calendar-heatmap": {
    kind: "heatmap",
    label: "基础日历热力图",
    category: "热力图",
    color: "#1087e4",
    boxSize: [466, 290],
    rows: calendarHeatmapRows,
    columnNames: { name: "日期", value: "数量" },
    chart: {
      variant: "calendarHeatmap",
      calendarAxes: true,
      calendarCustomRange: false,
      calendarShowYear: true,
      calendarStart: "2023-01-01",
      calendarEnd: "2023-12-01",
      calendarSeparatorColor: "#444854",
      calendarSeparatorWidth: 1,
      heatColumns: 53,
      cellGap: 0,
      heatmapMin: 0,
      heatmapMax: 1500,
      heatmapColors: ["#1087e4", "#47c5ee", "#b4cbeb"],
      colors: ["#1087e4", "#47c5ee", "#b4cbeb"],
      showLegend: false,
      showLabels: false,
      showXAxis: true,
      showAxisLabelX: true,
      showYAxis: true,
      showAxisLabelY: true,
      axisColor: "#a9b1c9",
      axisFontSize: 12,
      ...commonTooltipDefaults,
    },
  },
  waffle: {
    kind: "heatmap",
    label: "基础华夫图",
    category: "色块图",
    color: "#1087e4",
    boxSize: [466, 290],
    rows: waffleRows,
    columnNames: { name: "分类", value: "值" },
    chart: {
      variant: "waffle",
      heatColumns: 10,
      heatRows: 5,
      waffleSquare: true,
      waffleColumnMajor: true,
      waffleAutoGrid: true,
      waffleSize: 13,
      waffleItemGap: 20,
      waffleCornerRadius: 0,
      kitPadding: [40, 50, 40, 50],
      tBarPaddingModes: ["custom", "custom", "custom", "custom"],
      colors: ["#1087e4", "#ebc697", "#ea8146", "#3369d2", "#47c5ee", "#b4cbeb"],
      paletteCycle: true,
      ...commonLegendDefaults,
      showLegend: true,
      legendPosition: "top-center",
      legendMarker: "rect",
      legendMarkerSize: 18,
      showLabels: false,
      ...commonTooltipDefaults,
    },
  },
  treemap: {
    kind: "heatmap",
    label: "基础矩形图",
    category: "色块图",
    color: "#1087e4",
    boxSize: [321, 200],
    rows: treemapRows,
    columnNames: { name: "key", value: "value" },
    chart: {
      variant: "treemap",
      colors: ["#1087e4e2", "#b4cbebdf", "#bbf483cc", "#47c5eedf", "#ebc697d5"],
      paletteCycle: true,
      treemapSpacing: 0,
      treemapBorderRadius: 0,
      treemapBorderWidth: 0,
      treemapBorderFollows: true,
      treemapShadowBlur: 0,
      treemapShadowFollows: true,
      treemapShadowOffset: [0, 0],
      treemapShowValue: false,
      ...commonLegendDefaults,
      showLegend: false,
      showLabels: true,
      labelSize: 12,
      labelColor: "#ffffff",
      labelFontFamily: "sans-serif",
      ...commonTooltipDefaults,
    },
  },
  "color-ring": {
    kind: "heatmap",
    label: "基础环状色块图",
    category: "色块图",
    color: "#47c5ee",
    boxSize: [466, 290],
    rows: polarHeatmapRows,
    columnNames: { x: "年份", name: "组件名称", value: "使用次数" },
    chart: {
      variant: "colorRing",
      polarHeatmapInnerRadius: 35,
      innerRadius: 35,
      polarHeatmapPalette: ["#47c5ee", "#1087e4", "#b4cbeb"],
      heatmapColors: ["#47c5ee", "#1087e4", "#b4cbeb"],
      colors: ["#47c5ee", "#1087e4", "#b4cbeb"],
      paletteCycle: true,
      polarHeatmapShowAngleAxis: true,
      polarHeatmapShowRadiusAxis: false,
      polarHeatmapAngleOffset: 5,
      polarHeatmapRadiusOffset: 1,
      polarHeatmapAngleFontSize: 12,
      polarHeatmapAngleFontColor: "#a9b1c9",
      polarHeatmapRadiusFontSize: 12,
      polarHeatmapRadiusFontColor: "#a9b1c9",
      showXAxis: true,
      showYAxis: true,
      showLabels: false,
      ...polarHeatmapCommon,
    },
  },
  "color-blocks": {
    kind: "heatmap",
    label: "基础矩形色块图",
    category: "色块图",
    color: "#1087e4",
    boxSize: [466, 286],
    rows: polarHeatmapRows,
    columnNames: { x: "年份", name: "组件名称", value: "使用次数" },
    chart: {
      variant: "colorBlocks",
      polarHeatmapPalette: ["#1087e4", "#47c5ee", "#b4cbeb"],
      heatmapColors: ["#1087e4", "#47c5ee", "#b4cbeb"],
      colors: ["#1087e4", "#47c5ee", "#b4cbeb"],
      paletteCycle: true,
      cellGap: 0,
      showLabels: false,
      labelSize: 12,
      labelColor: "#ffffff",
      colorLumpUnit: "",
      colorLumpUnitFontSize: 12,
      colorLumpUnitColor: "#ffffff",
      showXAxis: true,
      showAxisLabelX: true,
      xLabelOffset: 10,
      xAxisFontSize: 12,
      xAxisColor: "#a9b1c9",
      showYAxis: true,
      showAxisLabelY: true,
      yLabelOffset: 10,
      yAxisFontSize: 12,
      yAxisColor: "#a9b1c9",
      ...polarHeatmapCommon,
    },
  },
  "bar-3d-grouped": {
    kind: "bar3dGrouped",
    label: "基础3D分组柱状图",
    category: "3D图表",
    series: 2,
    color: "#1087e4",
    boxSize: [466, 290],
    rows: bar3dRows,
    columnNames: { name: "分类", value: "值1", value2: "值2" },
    chart: {
      ...bar3dCommon,
      playAnimation: true,
      animationType: "carousel",
      showTooltip: false,
      axisRoundY: true,
      showAxisLineY: false,
      showGridY: true,
      showGridX: false,
      gridStyleY: "solid",
      gridColorY: "#444854",
      gridWidthY: 1,
    },
  },
  "bar-3d-stacked": {
    kind: "bar3dStacked",
    label: "基础3D堆叠柱状图",
    category: "3D图表",
    series: 2,
    color: "#1087e4",
    boxSize: [466, 290],
    rows: bar3dRows,
    columnNames: { name: "分类", value: "值1", value2: "值2" },
    chart: {
      ...bar3dCommon,
      playAnimation: true,
      animationType: "carousel",
      axisRoundY: true,
      showAxisLineY: false,
      showGridY: false,
      showGridX: true,
      gridStyleX: "solid",
      gridColorX: "#444854",
      gridWidthX: 1,
    },
  },
  "pie-3d": {
    kind: "pie3d",
    label: "基础3D饼状图",
    category: "3D图表",
    color: "#1087e4",
    boxSize: [390, 288],
    rows: pie3dRows,
    columnNames: { name: "类型", value: "数量" },
    chart: {
      ...pie3dCommon,
      pie3dOptimizeMesh: true,
      pie3dEndAngle: 630,
      pie3dUpliftHeight: 30,
      pie3dLabelFontSize: 16,
      pie3dLabelNameColor: "#a9b1c9",
      pie3dLabelDecimals: 2,
      pie3dLabelCenterDistance: 73,
      pie3dDepth: 10,
      playAnimation: true,
      animationType: "scroll",
      animationDelay: 1,
      animationScrollDuration: 0.5,
      animationLoop: true,
      animationInterval: 0,
    },
  },
  "donut-3d": {
    kind: "donut3d",
    label: "基础3D环形图",
    category: "3D图表",
    color: "#1087e4",
    boxSize: [390, 288],
    rows: pie3dRows,
    columnNames: { name: "类型", value: "数量" },
    chart: {
      ...pie3dCommon,
      pie3dOptimizeMesh: false,
      pie3dEndAngle: 630,
      pie3dUpliftHeight: 30,
      pie3dLabelFontSize: 16,
      pie3dLabelDecimals: 2,
      pie3dLabelCenterDistance: 50,
      pie3dLabelOffsetY: 10,
      pie3dLabelLineWidth: 2,
      pie3dLabelLineSecondLength: 50,
      pie3dInnerRatio: 30,
      pie3dDepth: 10,
      pie3dShowCenterSum: false,
      playAnimation: true,
      animationType: "scroll",
      animationDelay: 1,
      animationScrollDuration: 0.5,
      animationLoop: true,
      animationInterval: 0,
    },
  },
  "rose-3d": {
    kind: "rose3d",
    label: "基础3D玫瑰图",
    category: "3D图表",
    color: "#1087e4",
    boxSize: [390, 288],
    rows: rose3dRows,
    columnNames: { name: "类型", value: "数量" },
    chart: {
      ...pie3dCommon,
      pie3dOptimizeMesh: false,
      pie3dEndAngle: 630,
      pie3dSize: 96,
      pie3dLabelFontSize: 16,
      pie3dLabelNameFontSize: 12,
      pie3dLabelNameColor: "transparent",
      pie3dLabelDecimals: 2,
      pie3dLabelCenterDistance: 50,
      pie3dLabelOffsetY: 10,
      pie3dLabelLineWidth: 2,
      pie3dLabelLineSecondLength: 50,
      pie3dDepth: 10,
      playAnimation: true,
      animationType: "scroll",
      animationDelay: 1,
      animationScrollDuration: 0.5,
      animationLoop: true,
      animationInterval: 0,
    },
  },
  "rose-ring-3d": {
    kind: "roseRing3d",
    label: "基础3D玫瑰环图",
    category: "3D图表",
    color: "#1087e4",
    boxSize: [427, 322],
    rows: rose3dRows,
    columnNames: { name: "类型", value: "数量" },
    chart: {
      ...pie3dCommon,
      pie3dOptimizeMesh: false,
      pie3dSize: 96,
      pie3dUpliftHeight: 30,
      pie3dEndAngle: 630,
      pie3dLabelCenterDistance: 50,
      pie3dLabelOffsetY: 10,
      pie3dLabelLineWidth: 2,
      pie3dLabelLineFirstLength: 45,
      pie3dLabelLineSecondLength: 90,
      colors: ["#1087e480", "#47c5ee80", "#ebc69780", "#b4cbeb80", "#bbf48380", "#3369d280", "#ea814680"],
      pie3dInnerRatio: 50,
      pie3dInnerMultiple: 6,
      pie3dDepth: 10,
      pie3dShowCenterSum: false,
      playAnimation: true,
      animationType: "scroll",
      animationDelay: 1,
      animationScrollDuration: 5,
      animationLoop: true,
      animationInterval: 0,
    },
  },
};

export const chart3dPresets = heat3dPresets;
