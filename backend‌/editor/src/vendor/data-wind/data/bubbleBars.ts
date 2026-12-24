export const starBlueBubbleLabel = "星耀蓝-柱状气泡图2";
export const starBluePulseLabel = "星耀蓝-柱状气泡图1";
export const glazedGoldBubble1Label = "琉璃金-柱状气泡图1";
export const glazedGoldBubble2Label = "琉璃金-柱状气泡图2";
export const violetBubble1Label = "幻紫-柱状气泡图1";
export const violetBubble2Label = "幻紫-柱状气泡图2";
export const springBlueBubble1Label = "春江蓝-柱状气泡图1";
export const glazedGoldBarBubble1Label = "琉璃金-条形气泡图1";
export const springBlueBarBubble1Label = "春江蓝-条形气泡图1";

export const starBluePulseKitId = "star-blue-082-60b2d9942787c8a917f2cbd67f471012";
export const starBluePulseSize = [458, 288] as const;
export const horizontalBubbleSize = [469, 282] as const;
export const violetBubbleSize = [396, 248] as const;
export const starBluePulseTexture = "data-wind:blue-pulse";
const previousPulseImage = "0b72afc0b909d9901695e045b02de48b079f713fd6a6e0b14e36b7ece121b303.webp";
const columnPadding = [48, 40, 36, 60]; // top, right, bottom, left in design pixels
const fixedPadding = ["custom", "custom", "custom", "custom"];

export function bubbleCaseRows(preset: BubbleBarPreset) {
  const values = [1048, 735, 580, 1005, 700];
  const second = [1000, 500, 688, 879, 253];
  return values.map((value, index) => ({
    name: `示例${index + 1}`, value, ...(preset === "springBlue1" ? { value2: second[index] } : {}),
  }));
}

export type BubbleBarPreset =
  | "pulse"
  | "electric"
  | "glazedGold1"
  | "glazedGold2"
  | "violet1"
  | "violet2"
  | "springBlue1"
  | "glazedGoldBar1"
  | "springBlueBar1";

export function bubbleCaseSize(preset: BubbleBarPreset) {
  switch (preset) {
    case "violet1":
    case "violet2":
      return violetBubbleSize;
    case "glazedGoldBar1":
    case "springBlueBar1":
      return horizontalBubbleSize;
    default:
      return starBluePulseSize;
  }
}

export const isStarBluePulseTexture = (url: unknown): boolean =>
  typeof url === "string" && (url === starBluePulseTexture || url === `./kits/assets/${previousPulseImage}`
    || url === `/kits/assets/${previousPulseImage}`);

export const starBlueBubbleShape = {
  barBubbleGlow: true,
  barBubbleAnimation: true,
  barBubblePeriod: 5,
  barShape: "bar",
  barWidthMode: "custom",
  barWidth: 20,
  barRadius: 0,
  barTopShape: false,
  barTopShapeHeight: 2,
  barTopShapeTopWidth: 20,
  barTopShapeBottomWidth: 20,
  barTopShapeDistance: 0,
  barBackgroundRadius: 0,
  barBackgroundColor: "#04081c4b",
  barBackgroundFromZero: false,
  barBackgroundBorderWidth: 1,
  barBackgroundBorderColor: "#5e9aff",
  barBorderWidth: 0,
  barBorderColorFollowShape: false,
  barBorderColor: "#cccccc",
  barTextureImageUrl: "./kits/assets/004a0f10f5b80cc1e76523296b0666d3a8dad6ba2f4d372f941c135164ceb77e.webp",
};

export const starBlueBubbleDefaults = {
  variant: "bubbleBars", ...starBlueBubbleShape, barBubblePreset: "electric" as const, axisRoundY: true,
  showLegend: false, showTooltip: false, showLabels: false, gridColorY: "#4f9aff66",
  colors: ["#1087e499"],
  kitBarGradients: [{ angle: 180, stops: [{ position: 0, color: "#1087e499" }, { position: 100, color: "#1087e400" }] }],
  showAxisLineX: true, axisLineColorX: "#444854",
  xAxisFontSize: 14, yAxisFontSize: 14, xAxisColor: "#4f9aff", yAxisColor: "#d2edffcc",
  xLabelOffset: 10, yLabelOffset: 10,
  tBarPaddingModes: fixedPadding, tBarPaddingValues: columnPadding,
  categoryVisibilityMode: "custom", visibleCategoryCount: 5,
  renderMode: "canvas", animationType: "scroll",
};

export const starBluePulseShape = {
  ...starBlueBubbleShape,
  barBubblePreset: "pulse" as const,
  barBubblePeriod: 10,
  barWidth: 20,
  barBackgroundColor: "#00000000",
  barBackgroundBorderWidth: 0,
  barBackgroundBorderColor: "#cccccc",
  barTextureImageUrl: starBluePulseTexture,
};

export const starBluePulseDefaults = {
  ...starBlueBubbleDefaults, ...starBluePulseShape,
  colors: ["#00000000"], kitBarGradients: [], chartHighlightEnabled: false,
  showLabels: true, labelPosition: "outside", labelAlign: "center", labelColor: "#a9b1c9",
  labelSpacing: 8, decimals: 0,
  showAxisLineX: true, showGridX: true, showGridY: false, gridCategoryBoundariesX: true,
  axisLineColorX: "#444854",
  gridColorX: "#4f9aff66", gridStyleX: "solid",
};

export const glazedGoldBubble1Shape = {
  ...starBlueBubbleShape,
  barBubblePreset: "glazedGold1" as const,
  barBubblePeriod: 10,
  barWidth: 20,
  barBackgroundColor: "#00000000",
  barBackgroundBorderWidth: 1,
  barBackgroundBorderColor: "#cccccc",
  barTopShape: true,
  barTopShapeType: "polygon",
  barTopShapeHeight: 2,
  barTopShapeTopWidth: 20,
  barTopShapeBottomWidth: 20,
  barTopShapeDistance: 0,
  barTopShapeColorMode: "customize",
  barTopShapeColor: "#ffffff",
  barTopShapeColors: ["#ffffff"],
  barTextureImageUrl: "./kits/assets/e88034231516943182a4f143409a27517bb8e4b09361ec53bfafbd6c4ed54937.webp",
};

export const glazedGoldBubble1Defaults = {
  ...starBlueBubbleDefaults, ...glazedGoldBubble1Shape,
  colors: ["#feba3899"],
  kitBarGradients: [{ angle: 180, stops: [{ position: 0, color: "#feba3899" }, { position: 100, color: "#905f1529" }] }],
  chartHighlightEnabled: false,
  showAxisTicksY: true, axisTickColorY: "#69d6ff", axisTickWidthY: 3, axisTickLengthY: 6,
  xAxisFontSize: 15, yAxisFontSize: 14, xAxisColor: "#b5c3cf", yAxisColor: "#b5c3cf",
  gridColorY: "#444854", showAxisLineX: true, axisLineColorX: "#444854",
};

export const glazedGoldBubble2Shape = {
  ...starBlueBubbleShape,
  barBubblePreset: "glazedGold2" as const,
  barBubblePeriod: 5,
  barWidth: 20,
  barBackgroundColor: "#ffca6300",
  barBackgroundBorderWidth: 25,
  barBackgroundBorderColor: "#74675c38",
  barTopShape: true,
  barTopShapeType: "polygon",
  barTopShapeHeight: 1,
  barTopShapeTopWidth: 20,
  barTopShapeBottomWidth: 20,
  barTopShapeDistance: 4,
  barTopShapeColorMode: "customize",
  barTopShapeColor: "#feba38",
  barTopShapeColors: ["#feba38"],
  barTextureImageUrl: "./kits/assets/1ce7be5f67c3b7d625c38a822e009fd0de34503b86511736a25c079ef129f3aa.webp",
};

export const glazedGoldBubble2Defaults = {
  ...starBlueBubbleDefaults, ...glazedGoldBubble2Shape,
  colors: ["#ffffff00"], kitBarGradients: [], chartHighlightEnabled: false,
  showAxisTicksY: true, axisTickColorY: "#69d6ff", axisTickWidthY: 3, axisTickLengthY: 5,
  xAxisFontSize: 15, yAxisFontSize: 14, xAxisColor: "#b5c3cf", yAxisColor: "#b5c3cf",
  gridColorY: "#444854", showAxisLineX: true, axisLineColorX: "#444854",
};

export const violetBubble1Shape = {
  ...starBlueBubbleShape,
  barBubblePreset: "violet1" as const,
  barBubblePeriod: 10,
  barWidth: 20,
  barBackgroundColor: "#00000000",
  barBackgroundBorderWidth: 0,
  barBackgroundBorderColor: "#cccccc",
  barTopShape: false,
  barTopShapeHeight: 2,
  barTopShapeTopWidth: 20,
  barTopShapeBottomWidth: 20,
  barTextureImageUrl: "./kits/assets/d709305c5712275d91c22f0209523015c6834858e8136258b1ca7aba970931d2.webp",
};

export const violetBubble1Defaults = {
  ...starBlueBubbleDefaults, ...violetBubble1Shape,
  colors: ["#ffffff00"], kitBarGradients: [], chartHighlightEnabled: false,
  xAxisFontSize: 12, yAxisFontSize: 12, xAxisColor: "#7f8da7", yAxisColor: "#7f8da7",
  xLabelOffset: 15, tBarPaddingValues: [50, 20, 37, 58],
  gridColorY: "#444854", showAxisLineX: true, axisLineColorX: "#444854",
};

export const violetBubble2Shape = {
  ...starBlueBubbleShape,
  barBubblePreset: "violet2" as const,
  barBubblePeriod: 10,
  barShape: "rect",
  barSegmentCount: 20,
  barWidth: 16,
  barBackgroundColor: "#00000000",
  barBackgroundBorderWidth: 0,
  barBackgroundBorderColor: "#cccccc",
  barTopShape: true,
  barTopShapeType: "polygon",
  barTopShapeHeight: 2,
  barTopShapeTopWidth: 16,
  barTopShapeBottomWidth: 16,
  barTopShapeDistance: 0,
  barTopShapeColorMode: "customize",
  barTopShapeColor: "#ffffff",
  barTopShapeColors: ["#ffffff"],
  barTextureImageUrl: "./kits/assets/0834c68a0a21cd96516595a7340304623024d3f831614c0c28049515a5664f7a.webp",
};

export const violetBubble2Defaults = {
  ...starBlueBubbleDefaults, ...violetBubble2Shape,
  colors: ["#ffffff00"], kitBarGradients: [], chartHighlightEnabled: false,
  xAxisFontSize: 12, yAxisFontSize: 12, xAxisColor: "#7f8da7", yAxisColor: "#7f8da7",
  xLabelOffset: 15, tBarPaddingValues: [50, 30, 37, 47],
  gridColorY: "#444854", showAxisLineX: true, axisLineColorX: "#444854",
};

export const springBlueBubble1Shape = {
  ...starBlueBubbleShape,
  barBubblePreset: "springBlue1" as const,
  barBubblePeriod: 10,
  barWidth: 15,
  barGroupGap: 10,
  barBackgroundColor: "#ffffff18",
  barBackgroundBorderWidth: 0,
  barBackgroundBorderColor: "#cccccc",
  barTopShape: true,
  barTopShapeType: "polygon",
  barTopShapeHeight: 2,
  barTopShapeTopWidth: 15,
  barTopShapeBottomWidth: 15,
  barTopShapeDistance: 0,
  barTopShapeColorMode: "customize",
  barTopShapeColor: "#ffffff",
  barTopShapeColors: ["#ffffff", "#ffffff"],
  barTextureImageUrl: "./kits/assets/2c0d27da86c19547b8ebcaf36049ca500f853127c3f99b0289d510003957d4f2.webp",
};

export const springBlueBubble1Defaults = {
  ...starBlueBubbleDefaults, ...springBlueBubble1Shape,
  colors: ["#09c29f", "#ccc070"],
  kitBarGradients: [
    { angle: 0, stops: [{ position: 0, color: "#172f294b" }, { position: 100, color: "#09c29f" }] },
    { angle: 0, stops: [{ position: 0, color: "#3134334d" }, { position: 100, color: "#ccc070" }] },
  ],
  chartHighlightEnabled: false,
  xAxisFontSize: 14, yAxisFontSize: 14, xAxisColor: "#ace0e6", yAxisColor: "#ace0e6",
  gridColorY: "#444854", showAxisLineX: true, axisLineColorX: "#444854",
};

export const glazedGoldBarBubble1Shape = {
  ...starBlueBubbleShape,
  barBubblePreset: "glazedGoldBar1" as const,
  barBubblePeriod: 10,
  barWidth: 20,
  barBackgroundColor: "#ffffff00",
  barBackgroundBorderWidth: 1,
  barBackgroundBorderColor: "#6f5626",
  barTopShape: true,
  barTopShapeType: "polygon",
  barTopShapeHeight: 2,
  barTopShapeTopWidth: 20,
  barTopShapeBottomWidth: 20,
  barTopShapeDistance: 0,
  barTopShapeColorMode: "customize",
  barTopShapeColor: "#6f5626",
  barTopShapeColors: ["#6f5626"],
  barTextureImageUrl: "./kits/assets/d064285921d0275852339df3940d91e3ca74c8b978b6b86a3ff83d8e9ff27c1c.webp",
};

export const glazedGoldBarBubble1Defaults = {
  variant: "horizontalBubble", ...glazedGoldBarBubble1Shape,
  colors: ["#feba38"],
  kitBarGradients: [{ angle: 0, stops: [
    { position: 0, color: "#feba38" }, { position: 90, color: "#905f1529" }, { position: 100, color: "#905f1529" },
  ] }],
  showLegend: false, showTooltip: false, chartHighlightEnabled: false,
  showLabels: true, labelPosition: "top-align", decimals: 0, labelPadZeros: true,
  labelSize: 12, labelColor: "#bec5da", labelSpacing: 13,
  categoryVisibilityMode: "custom", visibleCategoryCount: 6,
  xAxisType: "value", yAxisType: "category",
  showXAxis: false, showAxisLineY: false, showAxisTicksY: false,
  xAxisFontSize: 12, yAxisFontSize: 15, xAxisColor: "#b5c3cf", yAxisColor: "#b5c3cf",
  yLabelOffset: 10,
  showGridX: false, showGridY: false,
  tBarPaddingModes: fixedPadding,
  tBarPaddingValues: [30, 75, 23, 82],
  renderMode: "canvas", animationType: "carousel",
};

export const springBlueBarBubble1Shape = {
  ...starBlueBubbleShape,
  barBubblePreset: "springBlueBar1" as const,
  barBubblePeriod: 10,
  barWidth: 20,
  barBackgroundColor: "#ffffff00",
  barBackgroundBorderWidth: 0,
  barBackgroundBorderColor: "#6f5626",
  barTopShape: false,
  barTopShapeType: "polygon",
  barTopShapeHeight: 2,
  barTopShapeTopWidth: 20,
  barTopShapeBottomWidth: 20,
  barTopShapeDistance: 0,
  barTopShapeColorMode: "customize",
  barTopShapeColor: "#ffffff",
  barTopShapeColors: ["#ffffff"],
  barTextureImageUrl: "./kits/assets/3aba53a9d25172460319f1e8ba3f79957f99e132d0f68e5c913220c0e45e989f.webp",
};

export const springBlueBarBubble1Defaults = {
  variant: "horizontalBubble", ...springBlueBarBubble1Shape,
  colors: ["#221e0f00"],
  showLegend: false, showTooltip: false, chartHighlightEnabled: false,
  showLabels: true, labelPosition: "top-align", decimals: 0, labelPadZeros: true,
  labelSize: 14, labelColor: "#ace0e6", labelFontFamily: "\"思源黑体 CN\"", labelSpacing: 13,
  categoryVisibilityMode: "custom", visibleCategoryCount: 6,
  xAxisType: "value", yAxisType: "category",
  showAxisLabelX: false, showAxisTicksX: false, showAxisLineX: false,
  showAxisLineY: true, showAxisTicksY: false, axisLineColorY: "#747474",
  showGridY: true, gridColorY: "#444854", gridStyleY: "dashed", gridDashY: 4, gridCategoryBoundariesY: true,
  showGridX: false,
  xAxisFontSize: 14, yAxisFontSize: 14, xAxisColor: "#607177", yAxisColor: "#ace0e6",
  yLabelOffset: 10,
  tBarPaddingModes: fixedPadding,
  tBarPaddingValues: [30, 70, 26, 85],
  renderMode: "canvas", animationType: "carousel",
};

export const starBluePulseKitOptions = {
  size: [...starBluePulseSize],
  "echarts-renderer": starBluePulseDefaults.renderMode,
  "series-color-cluster": { indexes: ["base"], base: {
    "series-color2": [{ angle: "0", colors: [{ color: "rgba(0, 0, 0, 0)", position: 0 }] }],
  } },
  label: true, "label-position": "top", "label-shape-spacing": starBluePulseDefaults.labelSpacing,
  "label-decimal-places": 0, "label-font": { family: "sans-serif", size: 12, color: starBluePulseDefaults.labelColor },
  "series-shape-number-type": "custom", "shape-column-number": 5,
  "shape-column-width-type": "custom", "shape-column-width": starBluePulseShape.barWidth,
  "shape-column-bargap": 10, "shape-border-width": 0,
  "top-shape": false, "top-shape-height": 2, "top-shape-top-width": 20, "top-shape-bottom-width": 20,
  "texture-image": { relativePath: starBluePulseTexture, __opt_type: "file" },
  "texture-image-animation": true, "texture-image-animation-duration": starBluePulseShape.barBubblePeriod,
  "x-font": { family: "sans-serif", size: 14, color: starBluePulseDefaults.xAxisColor },
  "y-font": { family: "sans-serif", size: 14, color: starBluePulseDefaults.yAxisColor },
  "x-line": true, "x-line-color": starBluePulseDefaults.axisLineColorX,
  "y-line": false, "x-tickline": false, "y-tickline": false,
  "grid-x-display": true, "grid-x-line-type": "line", "grid-x-line-color": starBluePulseDefaults.gridColorX,
  "grid-y-display": false, "grid-y-line-type": "line", "grid-y-line-color": "#444854",
  legend: false, tooltip: false, highlight: false,
  "animation-display": false, "animation-display-type": "roll",
  "padding-left": "diy", "padding-left-diy": 42, "padding-right": "diy", "padding-right-diy": 20,
};

type Options = Record<string, unknown>;

const presetByLabel: Record<string, BubbleBarPreset> = {
  [starBluePulseLabel]: "pulse",
  [starBlueBubbleLabel]: "electric",
  [glazedGoldBubble1Label]: "glazedGold1",
  [glazedGoldBubble2Label]: "glazedGold2",
  [violetBubble1Label]: "violet1",
  [violetBubble2Label]: "violet2",
  [springBlueBubble1Label]: "springBlue1",
  [glazedGoldBarBubble1Label]: "glazedGoldBar1",
  [springBlueBarBubble1Label]: "springBlueBar1",
};

const shapeByPreset: Record<BubbleBarPreset, Record<string, unknown>> = {
  pulse: starBluePulseShape,
  electric: starBlueBubbleShape,
  glazedGold1: glazedGoldBubble1Shape,
  glazedGold2: glazedGoldBubble2Shape,
  violet1: violetBubble1Shape,
  violet2: violetBubble2Shape,
  springBlue1: springBlueBubble1Shape,
  glazedGoldBar1: glazedGoldBarBubble1Shape,
  springBlueBar1: springBlueBarBubble1Shape,
};

const defaultsByPreset: Record<BubbleBarPreset, Record<string, unknown>> = {
  pulse: starBluePulseDefaults,
  electric: starBlueBubbleDefaults,
  glazedGold1: glazedGoldBubble1Defaults,
  glazedGold2: glazedGoldBubble2Defaults,
  violet1: violetBubble1Defaults,
  violet2: violetBubble2Defaults,
  springBlue1: springBlueBubble1Defaults,
  glazedGoldBar1: glazedGoldBarBubble1Defaults,
  springBlueBar1: springBlueBarBubble1Defaults,
};

const legacyStyles: Partial<Record<BubbleBarPreset, Options>> = {
  pulse: { xAxisColor: "#5b9fe9", yAxisColor: "#cce3f5cc", xLabelOffset: 8,
    gridColorX: "#5099e55c", labelColor: "#b7c6dc" },
  electric: { barWidth: 40, xAxisFontSize: 10, yAxisFontSize: 10, gridColorY: "#4f7fb655", showAxisLineX: false },
  glazedGold1: { barBackgroundBorderColor: "#cccccc33" },
  glazedGold2: { xAxisFontSize: 14 },
  violet1: { xAxisColor: "#a9b1c9", yAxisColor: "#a9b1c9" },
};

const plotStripTextures = new Set<string>([
  starBlueBubbleShape.barTextureImageUrl,
  glazedGoldBubble1Shape.barTextureImageUrl,
  glazedGoldBubble2Shape.barTextureImageUrl,
  violetBubble1Shape.barTextureImageUrl,
  violetBubble2Shape.barTextureImageUrl,
  springBlueBubble1Shape.barTextureImageUrl,
  glazedGoldBarBubble1Shape.barTextureImageUrl,
  springBlueBarBubble1Shape.barTextureImageUrl,
]);

export function bubblePresetShape(preset: BubbleBarPreset | undefined) {
  return preset ? shapeByPreset[preset] : starBlueBubbleShape;
}

export function bubblePresetDefaults(preset: BubbleBarPreset | undefined) {
  return preset ? defaultsByPreset[preset] : starBlueBubbleDefaults;
}

export function starBlueBubblePreset(name: string, chart: Options): BubbleBarPreset | undefined {
  if (chart.variant !== "bubbleBars" && chart.variant !== "horizontalBubble") return undefined;
  const storedPreset = typeof chart.barBubblePreset === "string" ? chart.barBubblePreset : "";
  if (storedPreset && Object.hasOwn(shapeByPreset, storedPreset)) return storedPreset as BubbleBarPreset;
  const original = name.replace(/(?: 副本)+$/, "");
  const matched = presetByLabel[original];
  if (matched === "pulse") return chart.barBubbleGlow !== true ? "pulse" : "electric";
  if (matched) return matched;
  if (chart.barBubbleGlow === true) return chart.variant === "horizontalBubble" ? "glazedGoldBar1" : "electric";
  return undefined;
}

export function isStarBlueBubble(name: string, chart: Options): boolean {
  return starBlueBubblePreset(name, chart) !== undefined;
}

export function starBlueBubbleOptions(chart: Options, name = ""): Options {
  const preset = starBlueBubblePreset(name, chart) ?? "electric";
  const fullDefaults = defaultsByPreset[preset];
  const padding = Array.isArray(chart.kitPadding) ? chart.kitPadding : [];
  const matches = (input: unknown, values: unknown[]) =>
    Array.isArray(input) && input.length === values.length && values.every((value, index) => input[index] === value);
  const horizontal = preset === "glazedGoldBar1" || preset === "springBlueBar1";
  const legacyPadding = horizontal
    ? matches(chart.tBarPaddingModes, ["auto", "custom", "custom", "custom"])
      && matches(chart.tBarPaddingValues, [52, 0, 60, preset === "springBlueBar1" ? 2 : 0])
    : matches(chart.tBarPaddingModes, ["auto", "auto", "auto", "auto"])
      && matches(chart.tBarPaddingValues, [20, 52, 20, 32]);
  const kitValues = (fullDefaults.tBarPaddingValues as number[])
    .map((value, index) => typeof padding[index] === "number" ? padding[index] as number : value);
  const paddingModes = legacyPadding ? fixedPadding : chart.tBarPaddingModes ?? fixedPadding;
  const paddingValues = legacyPadding ? kitValues : chart.tBarPaddingValues ?? kitValues;
  const authored = { ...chart };
  if (legacyPadding) {
    // Old palette inserts stored their fallback styles as authored values.
    const inherited = horizontal ? { labelSpacing: 4 } : { xLabelOffset: 13, yLabelOffset: 7 };
    for (const [key, value] of Object.entries({ ...inherited, ...legacyStyles[preset] })) {
      if (authored[key] === value) delete authored[key];
    }
  }
  return {
    ...fullDefaults, ...authored,
    ...(preset === "pulse" ? { barBubblePreset: "pulse", barBubbleGlow: true } : {}),
    tBarPaddingModes: paddingModes,
    tBarPaddingValues: paddingValues,
    kitPadding: undefined,
    barWidthMode: chart.barWidthMode ?? (chart.barWidth === 0 ? "auto" : "custom"),
    barBubbleAnimation: chart.barBubbleAnimation ?? chart.barTextureImageAnimation ?? fullDefaults.barBubbleAnimation,
    barBubblePeriod: chart.barBubblePeriod ?? chart.barTextureImageAnimationDuration ?? fullDefaults.barBubblePeriod,
  };
}

export function resolveBarTexture(name: string, chart: Options): Options {
  if (isStarBlueBubble(name, chart)) {
    chart = starBlueBubbleOptions(chart, name);
    chart = {
      ...chart, barWidth: chart.barWidthMode === "auto" ? 0 : chart.barWidth,
      barTextureImageAnimation: chart.barBubbleAnimation,
      barTextureImageAnimationDuration: chart.barBubblePeriod,
    };
  }
  if (isStarBluePulseTexture(chart.barTextureImageUrl)) return {
    ...chart, barTextureImageUrl: "", barTextureEffect: "bluePulse", barTextureLayout: "plotStrip",
  };
  const textureUrl = typeof chart.barTextureImageUrl === "string" ? chart.barTextureImageUrl : "";
  return plotStripTextures.has(textureUrl)
    ? { ...chart, barTextureLayout: "plotStrip" } : chart;
}
