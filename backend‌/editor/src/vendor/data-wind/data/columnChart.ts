import type { SceneNode } from "../types";
import {
  filterConditionRows,
  isEvaluatedColorConditionMode,
  matchColorConditionRuleRows,
  type KitConditionContext,
} from "./dataConditions";
import { histogramBins } from "./histogram";
import { sortColumnRows } from "./columnSorting";
import { isStarBlueBubble, starBlueBubbleOptions } from "./bubbleBars";
import { horizontalPresetDefaults, tGroupedBarHorizontalHighlight } from "./horizontalBars";
import { isTGroupedBar, tGroupedBarFields, tGroupedBarHighlights, tGroupedBarOptions,
  tGroupedBarSourceRows } from "./tGroupedBar";

export const columnChartInfo = {
  grouped: { title: "分组柱状图", version: "0.1.1", manual: "cpe7eftvmmp3lw8z", display: true, legend: true, ranking: true, horizontal: false },
  stacked: { title: "堆叠柱状图", version: "0.1.0", manual: "kbk0ghsy00lu8eer", display: true, legend: true, ranking: true, horizontal: false },
  percent: { title: "百分比堆叠柱状图", version: "0.1.0", manual: "irx0b0ydy6cbw9nr", display: true, legend: true, ranking: false, horizontal: false },
  range: { title: "区间柱状图", version: "0.1.0", manual: "cigabv0bz5ds51uv", display: true, legend: false, ranking: false, horizontal: false },
  waterfall: { title: "瀑布图", version: "0.1.0", manual: "hpyio8b3zhx09ogt", display: true, legend: true, ranking: false, horizontal: false },
  histogram: { title: "直方图", version: "0.1.0", manual: "qhlerw4ploy3g54o", display: false, legend: false, ranking: false, horizontal: false },
  polar: { title: "极坐标柱状图", version: "0.1.0", manual: "yvuk0n9c6nbxa2bg", display: false, legend: false, ranking: false, horizontal: false },
  bar: { title: "分组条形图", version: "0.1.0", manual: "iw7rd0bcg8z54sgk", display: true, legend: true, ranking: true, horizontal: true },
  barStacked: { title: "堆叠条形图", version: "0.1.0", manual: "kbk0ghsy00lu8eer", display: true, legend: true, ranking: true, horizontal: true },
  barPercent: { title: "百分比堆叠条形图", version: "0.1.0", manual: "mcggb2nmffti7vui", display: true, legend: true, ranking: false, horizontal: true },
  barRange: { title: "区间条形图", version: "0.1.0", manual: "rgd6qkba3c99o0i2", display: true, legend: false, ranking: false, horizontal: true },
} as const;

export type ColumnChartType = keyof typeof columnChartInfo;

export const isHorizontalColumnType = (type?: ColumnChartType) =>
  type === "bar" || type === "barStacked" || type === "barPercent" || type === "barRange";

export const isRangeColumnType = (type?: ColumnChartType) =>
  type === "range" || type === "barRange";

export const isPercentColumnType = (type?: ColumnChartType) =>
  type === "percent" || type === "barPercent";

export const isStackedColumnType = (type?: ColumnChartType) =>
  type === "stacked" || type === "percent" || type === "barStacked" || type === "barPercent";

export const columnTextFontFamilies = [
  { value: "sans-serif", label: "sans-serif" },
  { value: "board-cjk", label: "思源黑体 CN" },
  { value: "monospace", label: "monospace" },
  { value: "serif", label: "serif" },
  { value: "Microsoft YaHei", label: "微软雅黑" },
  { value: "PingFang SC", label: "苹方" },
  { value: "SimHei", label: "黑体" },
  { value: "SimSun", label: "宋体" },
  { value: "NSimSun", label: "新宋体" },
  { value: "FangSong", label: "仿宋" },
  { value: "KaiTi", label: "楷体" },
  { value: "LiSu", label: "隶书" },
  { value: "YouYuan", label: "幼圆" },
  { value: "STHeiti", label: "华文黑体" },
  { value: "STSong", label: "华文宋体" },
  { value: "STKaiti", label: "华文楷体" },
  { value: "STFangsong", label: "华文仿宋" },
  { value: "Hiragino Sans GB", label: "冬青黑体" },
  { value: "Source Han Serif CN", label: "思源宋体 CN" },
  { value: "Alibaba PuHuiTi", label: "阿里巴巴普惠体" },
  { value: "YouSheBiaoTiHei", label: "优设标题黑" },
  { value: "ZCOOL QingKe HuangYou", label: "站酷庆科黄油体" },
  { value: "ZCOOL XiaoWei", label: "站酷小薇LOGO体" },
  { value: "ZCOOL KuaiLe", label: "站酷快乐体" },
  { value: "DIN Alternate", label: "DIN Alternate" },
  { value: "DIN Condensed", label: "DIN Condensed" },
  { value: "Arial", label: "Arial" },
  { value: "Helvetica", label: "Helvetica" },
  { value: "Verdana", label: "Verdana" },
  { value: "Tahoma", label: "Tahoma" },
  { value: "Georgia", label: "Georgia" },
  { value: "Times New Roman", label: "Times New Roman" },
] as const;

export function columnTextFontFamilyOption(value: string): string {
  const cleaned = String(value ?? "").trim().replace(/^['"]|['"]$/g, "");
  if (!cleaned) return "sans-serif";
  if (/思源黑体|source han sans|noto sans (?:cjk )?sc/i.test(cleaned)) return "board-cjk";
  if (/monospace|courier/i.test(cleaned)) return "monospace";
  const matched = columnTextFontFamilies.find(
    (option) => option.value === cleaned || option.label === cleaned,
  );
  if (matched) return matched.value;
  return "sans-serif";
}
type ColumnNode = Pick<SceneNode, "widget" | "data" | "name">;
type Row = Record<string, unknown>;
type SourceRow = { row: Row; index: number };
const valueKeys = ["value", "value2", "value3"];
const record = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value)
  ? value as Row : {};

/** Older gradient bar presets displayed the default aggregation without storing it. */
export function withGradientBarDefaultAggregation(data: Row): Row {
  if (record(data.chart).horizontalPreset !== "gradientGroupedBar" || data.chartFields || data.tBarFields)
    return data;
  const input = record(data.chartInput);
  if (Object.hasOwn(input, "summaries") || Array.isArray(record(data.fieldBindings).value)) return data;
  const columns = record(input.columns);
  const values = valueKeys.map((key, index) => columns[key] ?? (index === 0 ? key : ""))
    .filter((value): value is string => typeof value === "string" && Boolean(value));
  return { ...data, chartFields: { category: columns.name ?? "name", values,
    series: input.series ?? "", summaries: values.map(() => "sum") } };
}

export function columnChartType(node: ColumnNode): ColumnChartType | undefined {
  if (node.data?.__kit) return undefined;
  const chart = record(node.data?.chart);
  const variant = chart.variant;
  if ((node.widget?.kind === "bar" || node.widget?.kind === "barGrouped") && isStarBlueBubble(node.name, chart))
    return "grouped";
  switch (node.widget?.kind) {
    case "barGrouped": return !variant ? "grouped" : undefined;
    case "barStacked": return !variant ? "stacked" : undefined;
    case "barPercent": return "percent";
    case "barGradient": return variant === "histogram" || !variant && node.name.startsWith("基础渐变直方图")
      ? "histogram" : undefined;
    case "bar":
      if (variant === "rangeBar") return "range";
      if (variant === "waterfall") return "waterfall";
      if (variant === "polarBar") return "polar";
      return undefined;
    case "barHorizontal":
      if (variant === "dynamicBar" || variant === "gantt" || variant === "bullet") return undefined;
      if (variant === "horizontalRange") return "barRange";
      return "bar";
    case "barHorizontalStacked":
      return variant === "horizontalPercent" ? "barPercent" : "barStacked";
  }
}

export const hasColumnChartInspector = (node: ColumnNode) => isTGroupedBar(node) || columnChartType(node) !== undefined;

export const columnSeriesFields = (type: ColumnChartType) =>
  type === "grouped" || type === "stacked" || type === "percent"
  || type === "bar" || type === "barStacked" || type === "barPercent";

const basicDefaults = {
  percent: { percentDenominatorMode: "sum", percentDenominatorCustom: 100 },
  barPercent: { percentDenominatorMode: "sum", percentDenominatorCustom: 100 },
  waterfall: { waterfallWidth: 100, waterfallCustomWidth: false },
  histogram: { histogramBinMethod: "squareRoot" },
  polar: { startAngle: 90, polarInnerRadius: 30, polarOuterRadius: 80 },
};

export const waterfallHighlightDefaults = {
  seriesColor: "#eeeeee00",
  borderColor: "#1087e4",
  borderWidth: 2,
  borderConfigured: true,
  textColor: "#cccccc",
  textSize: 14,
  unitColor: "#cccccc",
  unitSize: 14,
} as const;

export function columnChartHighlights(type: ColumnChartType | undefined, chart: Row, count: number, size = 12) {
  if (type === "waterfall") return tGroupedBarHighlights(chart, count, 14, waterfallHighlightDefaults);
  if (chart.horizontalPreset === "tGroupedBar") return tGroupedBarHighlights(chart, count, 14, tGroupedBarHorizontalHighlight);
  return tGroupedBarHighlights(chart, count, size);
}

export const columnChartBasicDefaults = (type: ColumnChartType) => type in basicDefaults
  ? basicDefaults[type as keyof typeof basicDefaults] : {};

export function columnChartOptions(type: ColumnChartType, chart: Row, name = ""): Row {
  const horizontal = isHorizontalColumnType(type);
  const grouped = type === "grouped" || type === "bar";
  const range = isRangeColumnType(type);
  const percent = isPercentColumnType(type);
  const starBlue = grouped && (chart.variant === "bubbleBars" || chart.variant === "horizontalBubble")
    && isStarBlueBubble(name, chart);
  if (starBlue) chart = starBlueBubbleOptions(chart, name);
  const series = columnSeriesFields(type);
  const width = percent || range ? 10 : 8;
  const autoHorizontalWidth = horizontal && !starBlue && !percent && !range
    && typeof chart.barWidth !== "number";
  return {
    decimals: percent ? 0 : 2, labelSize: 12, labelAlign: "left",
    labelPosition: "inside", labelSpacing: percent ? 5 : horizontal ? 4 : 10,
    unit: percent ? "%" : "",
    xAxisType: horizontal ? "value" : "category",
    yAxisType: horizontal ? "category" : "value",
    xAxisFontSize: 12, yAxisFontSize: 12,
    xLabelOffset: horizontal ? 5 : 10, yLabelOffset: horizontal ? 5 : 10, axisLineColorX: "#444854",
    showAxisLineX: !horizontal, showAxisLineY: horizontal,
    showGridX: horizontal, showGridY: !horizontal,
    ...(horizontal ? {} : { legendFontSize: 12, legendPosition: "top-right", legendMarkerSize: 20, legendGap: 20 }),
    showLegend: columnChartInfo[type].legend, tooltipFontSize: 12, tooltipDecimals: 2,
    chartHighlightEnabled: series || range || type === "waterfall",
    tooltipBackground: "#4d4d4dfc", tooltipShowIcon: true,
    tooltipAxisTrigger: type !== "polar" && type !== "histogram",
    referenceLinesEnabled: Array.isArray(chart.referenceLines) && chart.referenceLines.length > 0,
    colorConditionsEnabled: Array.isArray(chart.colorConditions) && chart.colorConditions.length > 0,
    barTopShape: chart.endCap === true, barTopShapeType: "polygon",
    barTopShapeHeight: chart.endCap === true ? 2 : 1,
    barTopShapeTopWidth: chart.endCap === true ? 14 : 1,
    barTopShapeBottomWidth: chart.endCap === true ? 14 : 1,
    barTopShapeDistance: 0, barTopShapeColorMode: "follow",
    categoryVisibilityMode: series ? "custom" : "all",
    visibleCategoryCount: grouped ? (horizontal ? 6 : 5) : 6, barRadius: 0,
    barWidthMode: autoHorizontalWidth ? "auto" : "custom",
    ...(autoHorizontalWidth ? {} : { barWidth: width }),
    barGroupGap: horizontal && !starBlue ? 0 : 10, playAnimation: false, animationType: "carousel",
    animationCarouselType: "current", animationLoop: true,
    ...(range ? { intervalCapSize: [25, 5], intervalCapRadius: 5 } : {}),
    ...(type === "histogram" || range || type === "polar" ? { paletteCycle: true } : {}),
    ...columnChartBasicDefaults(type),
    ...(type === "waterfall" ? { waterfallTotalColor: "#47c5ee",
      waterfallCustomWidth: typeof chart.barWidth === "number" && chart.barWidth > 1,
      waterfallWidth: typeof chart.barWidth === "number" && chart.barWidth > 1 ? chart.barWidth : 100,
      legendMarkerSize: 10,
      playAnimation: true, triggerDataLinkage: true,
      animationType: "carousel", animationCarouselType: "current", animationLoop: true,
      animationDelay: 1, animationRowHold: 2, animationScrollDuration: 0.5, animationScrollHold: 2, animationInterval: 0,
      tooltipBackground: "#16181ccd", tooltipDecimals: 0, tooltipFontSize: 14, tooltipNameSize: 14,
      tooltipNameColor: "#cccccc", tooltipTextColor: "#ffffff", tooltipShowTitle: false,
      tooltipShadowColor: "#4047527e" } : {}),
    ...(starBlue && !horizontal ? { categoryVisibilityMode: "all", animationType: "scroll", showAxisLineX: false,
      xAxisType: "category", xAxisFontSize: chart.axisFontSize ?? 10, yAxisFontSize: chart.axisFontSize ?? 10,
      xLabelOffset: 13, yLabelOffset: 7 } : {}),
    ...horizontalPresetDefaults(chart.horizontalPreset),
    ...chart,
    ...(chart.showGrid === false ? { showGridX: chart.showGridX ?? false, showGridY: chart.showGridY ?? false } : {}),
  };
}

export function editableChartOptions(node: ColumnNode, chart: Row) {
  const type = columnChartType(node);
  return type ? columnChartOptions(type, chart, node.name) : isTGroupedBar(node) ? tGroupedBarOptions(chart) : chart;
}

export function chartFields(node: ColumnNode) {
  const data = withGradientBarDefaultAggregation(node.data ?? {});
  if (isTGroupedBar(node)) return tGroupedBarFields(data);
  const type = columnChartType(node);
  const chart = record(data.chart);
  const starBlue = (type === "grouped" && chart.variant === "bubbleBars")
    || (type === "bar" && chart.variant === "horizontalBubble");
  const singleHorizontal = chart.horizontalPreset === "tGroupedBar" || chart.horizontalPreset === "gradientGroupedBar";
  const count = isRangeColumnType(type) ? 2 : type && columnSeriesFields(type) ? Number(chart.seriesCount ?? (starBlue || singleHorizontal ? 1 : 2)) : 1;
  const input = (starBlue || isHorizontalColumnType(type)) && !data.chartFields ? record(data.chartInput) : {};
  const columns = record(input.columns);
  const legacyFields = Object.keys(input).length ? {
    category: columns.name, series: input.series,
    values: valueKeys.map((key, index) => columns[key] ?? (index < count ? key : ""))
      .filter(value => typeof value === "string" && value),
  } : undefined;
  const stored: Row = legacyFields ?? record(data.chartFields);
  const values = Array.isArray(stored.values)
    ? stored.values.filter((key): key is string => typeof key === "string") : valueKeys.slice(0, count);
  return {
    category: String(stored.category ?? "name"), values: values.slice(0, 3),
    series: String(stored.series ?? ""), condition: String(stored.condition ?? ""),
    summaries: Array.isArray(stored.summaries) ? stored.summaries.map(String) : [],
  };
}

export const chartColumnNames = (node: ColumnNode) =>
  record(node.data?.[isTGroupedBar(node) ? "tBarColumnNames" : "chartColumnNames"]);

export function chartSeriesNames(node: ColumnNode) {
  const fields = chartFields(node);
  if (!fields.series) return [];
  const names = tGroupedBarSourceRows(node.data ?? {}).map(row => String(row[fields.series] ?? ""));
  return [...new Set(names.filter(Boolean))].slice(0, 3);
}

function numeric(value: unknown): number | null {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

export type FieldAggregation = "sum" | "none" | "max" | "min" | "avg" | "count";

export const FIELD_AGGREGATION_OPTIONS: readonly (readonly [FieldAggregation, string])[] = [
  ["sum", "总和"],
  ["none", "不聚合"],
  ["max", "最大值"],
  ["min", "最小值"],
  ["avg", "平均值"],
  ["count", "数量"],
];

export function aggregateNumericValues(values: number[], mode: string): number {
  if (!values.length) return 0;
  switch (mode) {
    case "none": return values[0]!;
    case "max": return Math.max(...values);
    case "min": return Math.min(...values);
    case "avg": return values.reduce((acc, item) => acc + item, 0) / values.length;
    case "count": return values.length;
    default: return values.reduce((acc, item) => acc + item, 0);
  }
}

function mapColumns(source: SourceRow[], fields: ReturnType<typeof chartFields>, useSeries: boolean, categorical: boolean) {
  const categoryValues = new Map<string, number>();
  const readValue = (value: unknown) => {
    if (!categorical || value == null || String(value).trim() === "") return numeric(value);
    const label = String(value);
    if (!categoryValues.has(label)) categoryValues.set(label, categoryValues.size + 1);
    return categoryValues.get(label)!;
  };
  if (!useSeries) {
    const summaries: string[] = "summaries" in fields && Array.isArray(fields.summaries) ? fields.summaries : [];
    const hasAggregation = !categorical && summaries.some((mode: string) => mode && mode !== "none");
    if (!hasAggregation) {
      const mapped = source.flatMap(({ row, index }) => {
        if (row[fields.category] == null) return [];
        const original = valueKeys.map((_, i) => row[fields.values[i] ?? ""] ?? null);
        const values = original.map(readValue);
        if (values.every(value => value === null)) return [];
        return [{ ...row, name: String(row[fields.category]), value: values[0], value2: values[1], value3: values[2],
          __chartSourceRows: [row, row, row], __chartSourceIndices: [index, index, index],
          ...(categorical ? { __tBarOriginalValues: original } : {}) }];
      });
      return { mapped, labels: [...categoryValues.keys()] };
    }
    const grouped = new Map<string, { rows: SourceRow[]; samples: number[][] }>();
    for (const entry of source) {
      const { row } = entry;
      if (row[fields.category] == null) continue;
      const name = String(row[fields.category]);
      let bucket = grouped.get(name);
      if (!bucket) {
        bucket = { rows: [], samples: [[], [], []] };
        grouped.set(name, bucket);
      }
      bucket.rows.push(entry);
      valueKeys.forEach((_, idx) => {
        const key = fields.values[idx] ?? "";
        if (!key) return;
        if (summaries[idx] === "count") {
          if (row[key] !== undefined && row[key] !== null && String(row[key]) !== "") bucket!.samples[idx]!.push(1);
        } else {
          const parsed = readValue(row[key]);
          if (parsed !== null) bucket!.samples[idx]!.push(parsed);
        }
      });
    }
    const mapped = [...grouped].flatMap(([name, bucket]) => {
      const values = valueKeys.map((_, idx) => {
        if (!fields.values[idx]) return null;
        const list = bucket.samples[idx]!;
        if (!list.length) return summaries[idx] === "count" ? 0 : null;
        return aggregateNumericValues(list, summaries[idx] || "none");
      });
      if (values.every(value => value === null)) return [];
      const first = bucket.rows[0]!;
      return [{ ...first.row, name, value: values[0], value2: values[1], value3: values[2],
        __chartSourceRows: [first.row, first.row, first.row],
        __chartSourceIndices: [first.index, first.index, first.index] }];
    });
    return { mapped, labels: [...categoryValues.keys()] };
  }
  return { mapped: groupChartSeriesRows(source, fields, readValue, categorical), labels: [...categoryValues.keys()] };
}

export function groupChartSeriesRows(source: SourceRow[], fields: Pick<ReturnType<typeof chartFields>, "category" | "values" | "series"> & { summaries?: string[] },
  readValue: (value: unknown) => number | null, categorical = false) {
  const clusters = new Map<string, Map<string, { values: number[]; source: SourceRow }>>();
  const series = columnSeriesNames(source, fields.series);
  const field = fields.values[0] ?? "";
  const mode = fields.summaries?.[0] || "sum";
  for (const sourceRow of source) {
    const { row } = sourceRow;
    const key = String(row[fields.series] ?? "");
    if (!series.includes(key) || row[fields.category] == null) continue;
    const value = mode === "count"
      ? (row[field] !== undefined && row[field] !== null && String(row[field]) !== "" ? 1 : null)
      : readValue(row[field]);
    if (value === null) continue;
    const name = String(row[fields.category]);
    let group = clusters.get(name);
    if (!group) {
      group = new Map();
      clusters.set(name, group);
    }
    const previous = group.get(key);
    if (!previous) group.set(key, { source: sourceRow, values: [value] });
    else if (!categorical) previous.values.push(value);
  }
  return [...clusters].map(([name, group]) => {
    const items = series.map(key => group.get(key));
    return { ...group.values().next().value?.source.row, name,
      ...Object.fromEntries(valueKeys.map((key, index) => [key, items[index]
        ? (categorical ? items[index]!.values[0]! : aggregateNumericValues(items[index]!.values, mode))
        : null])),
      __chartSourceRows: items.map(item => item?.source.row ?? null),
      __chartSourceIndices: items.map(item => item?.source.index ?? null),
      ...(categorical ? { __tBarOriginalValues: items.map(item => item?.source.row[field] ?? null) } : {}),
    };
  });
}

export function columnSeriesNames(source: SourceRow[], field: string) {
  return [...new Set(source.map(({ row }) => String(row[field] ?? "")).filter(Boolean))].slice(0, 3);
}

function waterfallRows(rows: Row[]) {
  const isTotal = (row: Row) => row.isTotal === true || row.total === true
    || /^(?:total|sum)$|(?:合计|总计|汇总)$/i.test(String(row.name)) || row.type === "total" || row.type === "sum";
  let sum = 0;
  const result = rows.map<Row>(row => {
    const value = numeric(row.value);
    const total = isTotal(row);
    const start = total ? 0 : sum;
    sum = total ? value ?? sum : sum + (value ?? 0);
    return { ...row, value: total ? sum : row.value, isTotal: total, waterfallStart: start, waterfallEnd: sum };
  });
  if (rows.length && !result.some(row => row.isTotal)) {
    result.push({ name: "总计", value: sum, isTotal: true, waterfallStart: 0, waterfallEnd: sum });
  }
  return result;
}

export function bindColumnChart(node: ColumnNode, type: ColumnChartType, context?: KitConditionContext, linked?: unknown): Row {
  const data = node.data ?? {};
  const horizontal = isHorizontalColumnType(type);
  const range = isRangeColumnType(type);
  const chart = columnChartOptions(type, record(data.chart), node.name);
  const fields = chartFields(node);
  const aliases = chartColumnNames(node);
  const rows = tGroupedBarSourceRows(data);
  const linkageIndices = Array.isArray(linked) ? linked : [];
  const filter = data.tBarFilterEnabled !== false
    ? context?.conditions.find(item => item.id === (data.tBarFilter ?? data.chartInputFilter)) : undefined;
  const filterAfterSort = data.tBarFilterAfterSort === true && type !== "histogram";
  const selected = new Set(filter && context && !filterAfterSort ? filterConditionRows(rows, filter, context) : rows);
  const source = rows.flatMap((row, index) => selected.has(row) ? [{ row, index: Number(linkageIndices[index] ?? index) }] : []);
  const useSeries = Boolean(fields.series && (type === "grouped" || type === "stacked" || type === "bar" || type === "barStacked"));
  const storedLabels = Array.isArray(chart.seriesLabels) ? chart.seriesLabels : [];
  const names = useSeries ? columnSeriesNames(source, fields.series)
    : fields.values.map((key, index) => {
      const valueIndex = valueKeys.indexOf(key);
      const fallback = (chart.variant === "bubbleBars" || chart.variant === "horizontalBubble") && valueIndex >= 0
        ? `值${valueIndex + 1}` : key;
      return String(aliases[key] ?? storedLabels[index] ?? fallback);
    });
  let mapped: Row[];
  let labels: string[] = [];
  if (type === "histogram") {
    const samples = source.flatMap(({ row }) => numeric(row[fields.values[0] ?? ""]) ?? []);
    mapped = histogramBins(samples, String(chart.histogramBinMethod));
    sortColumnRows(mapped, data.tBarSort ?? data.chartInputSort, data.tBarSortBy || data.chartInputSortBy);
  } else {
    const categorical = (horizontal ? chart.xAxisType === "category" : chart.yAxisType === "category")
      && (type === "grouped" || type === "stacked" || type === "bar" || type === "barStacked");
    ({ mapped, labels } = mapColumns(source, fields, useSeries, categorical));
    if (range) mapped = mapped.filter(row => row.value !== null && row.value2 !== null);
    sortColumnRows(mapped, data.tBarSort ?? data.chartInputSort, data.tBarSortBy || data.chartInputSortBy);
    if (filterAfterSort && filter && context) {
      const inputRows = mapped.map(row => record(Array.isArray(row.__chartSourceRows) ? row.__chartSourceRows[0] : row));
      const matches = new Set(filterConditionRows(inputRows, filter, context));
      mapped = mapped.filter((_, index) => matches.has(inputRows[index]!));
    }
    if (type === "waterfall") mapped = waterfallRows(mapped);
  }
  const seriesCount = Math.max(1, range || type === "histogram" || type === "polar" ? 1 : names.length);
  const rules = Array.isArray(chart.colorConditions) ? chart.colorConditions.slice(0, 32) : [];
  const colorConditions = rules.map(value => {
    const rule = record(value);
    if (!isEvaluatedColorConditionMode(rule.mode)) return rule;
    const matchedRowsBySeries = Array.from({ length: seriesCount }, (_, series) => {
      const inputs = mapped.map(row => (row.__chartSourceRows as (Row | null)[] | undefined)?.[series] ?? row);
      return matchColorConditionRuleRows(inputs, rule, context, mapped);
    });
    return { ...rule, matchedRowsBySeries };
  });
  const rowCarousel = data.tBarRowCarousel === true ? {
    playAnimation: true, animationType: "carousel", animationCarouselType: "all",
    categoryVisibilityMode: "custom", visibleCategoryCount: 1,
  } : {};
  return { ...data, __columnChart: type, rows: mapped, chart: { ...chart, ...rowCarousel, seriesCount,
    seriesLabels: names, ...(colorConditions.length ? { colorConditions } : {}),
    tBarYAxisLabels: labels,
    axisLogX: horizontal ? chart.xAxisType === "log" : Boolean(chart.axisLogX),
    axisLogY: horizontal ? Boolean(chart.axisLogY) : chart.yAxisType === "log",
    kitSeriesHighlights: columnChartHighlights(type, chart, seriesCount, type === "waterfall" ? 14 : 12),
  } };
}
