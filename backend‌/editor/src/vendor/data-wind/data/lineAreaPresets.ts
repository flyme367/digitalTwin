import type { WidgetKind } from "./editor";

export type LineAreaSlug =
  | "line-1"
  | "line-2"
  | "line-3"
  | "line-smooth-1"
  | "line-smooth-2"
  | "line-smooth-3"
  | "area-1"
  | "area-2"
  | "area-3"
  | "area-smooth-1"
  | "area-smooth-2"
  | "area-smooth-3"
  | "range-area"
  | "area-stacked"
  | "area-smooth-stacked"
  | "dual-stacked"
  | "dual-grouped"
  | "dual-reverse";

export interface KitGradientStop {
  position: number;
  color: string;
}

export interface KitGradient {
  angle: number;
  stops: KitGradientStop[];
}

export interface LineAreaPreset {
  kind: WidgetKind;
  label: string;
  category: "折线图" | "面积图" | "双轴图";
  series?: 1 | 2 | 3;
  color: string;
  boxSize: [number, number];
  rows: Record<string, unknown>[];
  columnNames: Record<string, string>;
  chart: Record<string, unknown>;
}

const standardLineAreaSize: [number, number] = [466, 290];

const line1Grad: KitGradient = {
  angle: 90,
  stops: [
    { position: 31.5, color: "#1087e4" },
    { position: 100, color: "#47c5ee" },
  ],
};

const areaStackLine1Grad: KitGradient = {
  angle: 90,
  stops: [
    { position: 37.5, color: "#1087e4" },
    { position: 100, color: "#47c5ee" },
  ],
};

const areaBlueGrad: KitGradient = {
  angle: 180,
  stops: [
    { position: 0, color: "#1087e480" },
    { position: 100, color: "#47c5ee00" },
  ],
};

const areaStackBlueGrad: KitGradient = {
  angle: 180,
  stops: [
    { position: 0, color: "#1890ff80" },
    { position: 100, color: "#47c5ee00" },
  ],
};

const areaSlateGrad: KitGradient = {
  angle: 180,
  stops: [
    { position: 0, color: "#b4cbeb80" },
    { position: 100, color: "#b4cbeb00" },
  ],
};

const solidAreaGrad = (color: string): KitGradient => ({
  angle: 180,
  stops: [
    { position: 0, color },
    { position: 100, color },
  ],
});

const lineSeriesRows = (series: 1 | 2 | 3): Record<string, unknown>[] => {
  const s1 = [1048, 735, 580, 1005, 700];
  const s2 = [610, 285, 550, 600, 650];
  const s3 = [500, 500, 500, 500, 500];
  return s1.map((value, index) => ({
    name: `示例${index + 1}`,
    value,
    ...(series >= 2 ? { value2: s2[index] } : {}),
    ...(series >= 3 ? { value3: s3[index] } : {}),
  }));
};

const areaSmooth3Rows: Record<string, unknown>[] = [
  { name: "示例1", value: 1048, value2: 500, value3: 610 },
  { name: "示例2", value: 735, value2: 500, value3: 285 },
  { name: "示例3", value: 580, value2: 500, value3: 550 },
  { name: "示例4", value: 1005, value2: 500, value3: 600 },
  { name: "示例5", value: 700, value2: 500, value3: 650 },
];

const rangeAreaRows: Record<string, unknown>[] = [
  { name: "示例1", value: 10, interval: "0,30" },
  { name: "示例2", value: 15, interval: "3,20" },
  { name: "示例3", value: 13, interval: "10,25" },
  { name: "示例4", value: 10, interval: "3,18" },
  { name: "示例5", value: 17, interval: "10,23" },
];

const dualRows: Record<string, unknown>[] = [
  { name: "示例1", value: 1048, value2: 650, value3: 0.25 },
  { name: "示例2", value: 735, value2: 650, value3: 0.6 },
  { name: "示例3", value: 580, value2: 650, value3: 0.45 },
  { name: "示例4", value: 1005, value2: 650, value3: 0.3 },
  { name: "示例5", value: 700, value2: 650, value3: 0.36 },
];

const seriesColumnNames = (series: 1 | 2 | 3): Record<string, string> => ({
  name: "分类",
  value: "值1",
  ...(series >= 2 ? { value2: "值2" } : {}),
  ...(series >= 3 ? { value3: "值3" } : {}),
});

const cartesianCommonDefaults = {
  showXAxis: true,
  showAxisLineX: false,
  showAxisTicksX: false,
  xAxisFontSize: 12,
  xAxisColor: "#a9b1c9",
  showGridX: true,
  gridCategoryBoundariesX: true,
  gridStyleX: "dotted",
  gridColorX: "#444854",
  showYAxis: true,
  axisRoundY: true,
  showAxisLineY: false,
  showAxisTicksY: false,
  yAxisFontSize: 12,
  yAxisColor: "#a9b1c9",
  showGridY: true,
  gridStyleY: "dotted",
  gridColorY: "#444854",
  showLegend: true,
  legendPosition: "top-right",
  legendFontSize: 12,
  legendColor: "#a9b1c9",
  legendGap: 10,
  legendMarkerSize: 14,
  showTooltip: true,
  tooltipAxisTrigger: true,
  tooltipBackground: "#16181ccd",
  tooltipPaddingX: 10,
  tooltipPaddingY: 5,
  tooltipRadius: 5,
  tooltipShowIcon: true,
  tooltipDecimals: 0,
  tooltipNameColor: "#cccccc",
  tooltipNameSize: 14,
  tooltipTextColor: "#ffffff",
  tooltipFontSize: 14,
  tooltipShowTitle: false,
  tooltipShowVerticalPointer: true,
  tooltipShowHorizontalPointer: false,
  tooltipPointerStyle: "dashed",
  tooltipPointerColor: "#999999",
  playAnimation: true,
  triggerDataLinkage: true,
  animationType: "carousel",
  animationCarouselType: "current",
  animationDelay: 1,
  animationRowHold: 2,
  animationScrollDuration: 0.5,
  animationScrollHold: 2,
  animationLoop: true,
  animationInterval: 0,
} as const;

interface CartesianPresetConfig {
  kind: WidgetKind;
  label: string;
  category: "折线图" | "面积图" | "双轴图";
  series?: 1 | 2 | 3;
  rows?: Record<string, unknown>[];
  columnNames?: Record<string, string>;
  colors: string[];
  kitLineGradients?: (KitGradient | null)[];
  kitAreaGradients?: (KitGradient | null)[];
  smooth: boolean;
  pointShape?: "squareEmpty" | "gradientCircle" | "circle" | "none";
  pointRadius?: number;
  showPoints?: boolean;
  legendMarker: "lineSquareEmpty" | "lineCircle" | "circle";
  extraChart?: Record<string, unknown>;
}

function cartesianPreset(config: CartesianPresetConfig): LineAreaPreset {
  const series = config.series;
  const rows = config.rows ?? lineSeriesRows(series ?? 1);
  const columnNames = config.columnNames ?? seriesColumnNames(series ?? 1);
  const showPoints = config.showPoints ?? config.pointShape !== "none";
  return {
    kind: config.kind,
    label: config.label,
    category: config.category,
    ...(series ? { series } : {}),
    color: config.colors[0] ?? "#1087e4",
    boxSize: [...standardLineAreaSize],
    rows,
    columnNames,
    chart: {
      ...cartesianCommonDefaults,
      colors: config.colors,
      ...(config.kitLineGradients ? { kitLineGradients: config.kitLineGradients } : {}),
      ...(config.kitAreaGradients ? { kitAreaGradients: config.kitAreaGradients } : {}),
      smooth: config.smooth,
      lineWidth: 2,
      ...(showPoints
        ? {
            pointShape: config.pointShape ?? "circle",
            pointRadius: config.pointRadius ?? 2.5,
            pointShadowColor: "#1c222a",
            pointShadowBlur: 2,
          }
        : {
            showPoints: false,
            pointShape: "none",
          }),
      legendMarker: config.legendMarker,
      ...config.extraChart,
    },
  };
}

interface DualPresetConfig {
  label: string;
  variant: "dualStacked" | "dualGrouped" | "dualReverse";
  extraChart?: Record<string, unknown>;
}

function dualPreset(config: DualPresetConfig): LineAreaPreset {
  const preset = cartesianPreset({
    kind: "dualAxis",
    label: config.label,
    category: "双轴图",
    series: 3,
    rows: dualRows,
    colors: ["#1087e4", "#47c5ee", "#ea8146"],
    smooth: false,
    pointShape: "squareEmpty",
    pointRadius: 5,
    legendMarker: "circle",
    extraChart: {
      variant: config.variant,
      barWidthMode: "custom",
      barWidth: 8,
      barRadius: 0,
      categoryVisibilityMode: "custom",
      visibleCategoryCount: 10,
      showGridX: false,
      gridStyleY: "dashed",
      gridDashY: 4,
      showAxisLineY: true,
      showAxisTicksY: true,
      showRightAxis: true,
      showRightAxisLine: true,
      showRightAxisTicks: true,
      showRightAxisLabel: true,
      rightAxisFontSize: 12,
      rightAxisColor: "#a9b1c9",
      legendPosition: "top-right",
      legendMarkerSize: 8,
      legendGap: 20,
      tooltipBackground: "#16181ccc",
      tooltipShowVerticalPointer: false,
      tooltipShowUnitName: false,
      tooltipRightDecimals: 0,
      ...config.extraChart,
    },
  });
  if (config.variant === "dualReverse") preset.boxSize = [426, 280];
  return preset;
}

export const lineAreaPresets: Record<LineAreaSlug, LineAreaPreset> = {
  "line-1": cartesianPreset({
    kind: "line",
    label: "基础折线图",
    category: "折线图",
    series: 1,
    colors: ["#1087e4"],
    kitLineGradients: [line1Grad],
    smooth: false,
    pointShape: "squareEmpty",
    pointRadius: 4,
    legendMarker: "lineSquareEmpty",
    extraChart: { legendMarkerSize: 18 },
  }),
  "line-2": cartesianPreset({
    kind: "lineMulti",
    label: "基础折线图2",
    category: "折线图",
    series: 2,
    colors: ["#1087e4", "#5ad8a6"],
    kitLineGradients: [line1Grad, null],
    smooth: false,
    pointShape: "squareEmpty",
    pointRadius: 4,
    legendMarker: "lineSquareEmpty",
    extraChart: { legendMarkerSize: 18 },
  }),
  "line-3": cartesianPreset({
    kind: "lineMulti",
    label: "基础折线图3",
    category: "折线图",
    series: 3,
    colors: ["#1087e4", "#b4cbeb", "#ebc697"],
    kitLineGradients: [line1Grad, null, null],
    smooth: false,
    pointShape: "gradientCircle",
    pointRadius: 4,
    legendMarker: "lineCircle",
    extraChart: {
      legendMarkerSize: 18,
      showGridY: false,
      seriesStyleEnabled: true,
      seriesStyles: [{ lineStyle: "solid" }, { lineStyle: "solid" }, { lineStyle: "dashed" }],
    },
  }),
  "line-smooth-1": cartesianPreset({
    kind: "lineSmooth",
    label: "基础平滑折线图",
    category: "折线图",
    series: 1,
    colors: ["#1087e4"],
    kitLineGradients: [line1Grad],
    smooth: true,
    pointShape: "gradientCircle",
    pointRadius: 4,
    legendMarker: "circle",
    extraChart: { showGridX: false, gridStyleY: "solid", legendMarkerSize: 18, legendGap: 16 },
  }),
  "line-smooth-2": cartesianPreset({
    kind: "lineSmooth",
    label: "基础平滑折线图2",
    category: "折线图",
    series: 2,
    colors: ["#1087e4", "#b4cbeb"],
    kitLineGradients: [line1Grad, null],
    smooth: true,
    pointShape: "gradientCircle",
    pointRadius: 4,
    legendMarker: "circle",
    extraChart: { showGridX: false, gridStyleY: "solid", legendMarkerSize: 18, legendGap: 16 },
  }),
  "line-smooth-3": cartesianPreset({
    kind: "lineSmooth",
    label: "基础平滑折线图3",
    category: "折线图",
    series: 3,
    colors: ["#1087e4", "#b4cbeb", "#5d7092"],
    kitLineGradients: [line1Grad, null, null],
    smooth: true,
    pointShape: "gradientCircle",
    pointRadius: 4,
    legendMarker: "circle",
    extraChart: { showGridX: false, gridStyleY: "solid", legendMarkerSize: 18, legendGap: 16 },
  }),
  "area-1": cartesianPreset({
    kind: "area",
    label: "基础折线面积图",
    category: "面积图",
    series: 1,
    colors: ["#1087e4"],
    kitLineGradients: [line1Grad],
    kitAreaGradients: [areaBlueGrad],
    smooth: false,
    pointShape: "squareEmpty",
    pointRadius: 4,
    legendMarker: "lineSquareEmpty",
    extraChart: { animationType: "scroll", legendMarkerSize: 18 },
  }),
  "area-2": cartesianPreset({
    kind: "area",
    label: "基础折线面积图2",
    category: "面积图",
    series: 2,
    colors: ["#b4cbeb", "#1087e4"],
    kitLineGradients: [null, line1Grad],
    kitAreaGradients: [areaSlateGrad, areaBlueGrad],
    smooth: false,
    pointShape: "circle",
    pointRadius: 2.5,
    legendMarker: "lineCircle",
    extraChart: {
      legendMarkerSize: 18,
      showYAxis: false,
      showGridY: false,
      tooltipBackground: "#4d4d4dfc",
      animationType: "scroll",
    },
  }),
  "area-3": cartesianPreset({
    kind: "area",
    label: "基础折线面积图3",
    category: "面积图",
    series: 3,
    colors: ["#1087e4", "#5ad8a6", "#5d7092"],
    kitLineGradients: [line1Grad, null, null],
    kitAreaGradients: [areaBlueGrad, solidAreaGrad("#5ad8a633"), solidAreaGrad("#5d709233")],
    smooth: false,
    pointShape: "squareEmpty",
    pointRadius: 4,
    legendMarker: "lineSquareEmpty",
    extraChart: { animationType: "scroll", legendMarkerSize: 18 },
  }),
  "area-smooth-1": cartesianPreset({
    kind: "area",
    label: "基础平滑面积图",
    category: "面积图",
    series: 1,
    colors: ["#1087e4"],
    kitLineGradients: [line1Grad],
    kitAreaGradients: [areaBlueGrad],
    smooth: true,
    pointShape: "circle",
    pointRadius: 2.5,
    legendMarker: "lineCircle",
    extraChart: { showGridX: false, legendMarkerSize: 18, animationType: "scroll" },
  }),
  "area-smooth-2": cartesianPreset({
    kind: "area",
    label: "基础平滑面积图2",
    category: "面积图",
    series: 2,
    colors: ["#1087e4", "#b4cbeb"],
    kitLineGradients: [line1Grad, null],
    kitAreaGradients: [areaBlueGrad, areaSlateGrad],
    smooth: true,
    pointShape: "circle",
    pointRadius: 2.5,
    legendMarker: "lineCircle",
    extraChart: {
      legendMarkerSize: 18,
      showGridX: false,
      gridDashY: 3,
      animationType: "scroll",
    },
  }),
  "area-smooth-3": cartesianPreset({
    kind: "area",
    label: "基础平滑面积图3",
    category: "面积图",
    series: 3,
    rows: areaSmooth3Rows,
    columnNames: { name: "分类", value: "值1", value2: "值3", value3: "值2" },
    colors: ["#1087e4", "#b4cbeb", "#5d7092"],
    kitLineGradients: [line1Grad, null, null],
    kitAreaGradients: [areaBlueGrad, areaSlateGrad, solidAreaGrad("#5d709200")],
    smooth: true,
    pointShape: "circle",
    pointRadius: 2.5,
    legendMarker: "lineCircle",
    extraChart: {
      seriesLabels: ["值1", "值3", "值2"],
      legendMarkerSize: 18,
      showGridX: false,
      gridDashY: 3,
      animationType: "scroll",
    },
  }),
  "range-area": cartesianPreset({
    kind: "area",
    label: "基础区间面积图",
    category: "面积图",
    rows: rangeAreaRows,
    columnNames: { name: "名称", value: "Y轴值", interval: "区间" },
    colors: ["#1087e4"],
    kitLineGradients: [line1Grad],
    smooth: false,
    pointShape: "circle",
    pointRadius: 2.5,
    legendMarker: "lineCircle",
    extraChart: {
      variant: "rangeArea",
      rangeAreaCenterValue: true,
      intervalColor: "#b4cbeb20",
      showGridX: false,
      gridDashY: 3,
      animationType: "scroll",
    },
  }),
  "area-stacked": cartesianPreset({
    kind: "areaStacked",
    label: "基础折线堆叠面积图",
    category: "面积图",
    series: 2,
    colors: ["#1087e4", "#b4cbeb"],
    kitLineGradients: [areaStackLine1Grad, null],
    kitAreaGradients: [areaStackBlueGrad, areaSlateGrad],
    smooth: false,
    showPoints: false,
    pointShape: "none",
    legendMarker: "lineCircle",
    extraChart: { animationType: "scroll", tooltipBackground: "#4d4d4dfc", legendMarkerSize: 18 },
  }),
  "area-smooth-stacked": cartesianPreset({
    kind: "areaStacked",
    label: "基础平滑线堆叠面积图",
    category: "面积图",
    series: 2,
    colors: ["#1087e4", "#b4cbeb"],
    kitLineGradients: [areaStackLine1Grad, null],
    kitAreaGradients: [areaStackBlueGrad, areaSlateGrad],
    smooth: true,
    showPoints: false,
    pointShape: "none",
    legendMarker: "lineCircle",
    extraChart: { animationType: "scroll", tooltipBackground: "#4d4d4dfc", legendMarkerSize: 18 },
  }),
  "dual-stacked": dualPreset({
    label: "基础堆叠双轴图",
    variant: "dualStacked",
    extraChart: {
      kitPadding: [40, 20, 20, 20],
      axisValueFormatY: "normal",
      rightAxisValueFormat: "percent",
      rightAxisPadZeros: false,
      tooltipFormat: "normal",
      tooltipRightFormat: "percent",
    },
  }),
  "dual-grouped": dualPreset({
    label: "基础分组双轴图",
    variant: "dualGrouped",
    extraChart: {
      barGap: 10,
      kitPadding: [40, 20, 20, 20],
      axisValueFormatY: "normal",
      rightAxisValueFormat: "percent",
      rightAxisPadZeros: false,
      tooltipFormat: "normal",
      tooltipRightFormat: "percent",
    },
  }),
  "dual-reverse": dualPreset({
    label: "反转分组双轴图",
    variant: "dualReverse",
    extraChart: {
      barGap: 10,
      kitPadding: [40, 18, 20, 20],
      tBarPaddingModes: ["auto", "custom", "auto", "auto"],
      animationType: "scroll",
      dualBarsOnRight: true,
      rightAxisInverse: true,
      axisValueFormatY: "percent",
      axisPadZerosY: false,
      rightAxisValueFormat: "normal",
      tooltipFormat: "percent",
      tooltipRightFormat: "normal",
    },
  }),
};
