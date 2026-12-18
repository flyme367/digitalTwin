import type { SceneNode } from "../types";
import {
  filterConditionRows,
  isEvaluatedColorConditionMode,
  matchColorConditionRuleRows,
  type KitConditionContext,
} from "./dataConditions";
import { sortColumnRows } from "./columnSorting";

export const tGroupedBarDefaults = {
  renderMode: "canvas",
  categoryVisibilityMode: "custom", visibleCategoryCount: 5,
  barWidthMode: "custom", barWidth: 8, barGroupGap: 10, barRadius: 0,
  barTopShape: true, barTopShapeType: "polygon", barTopShapeHeight: 2,
  barTopShapeTopWidth: 15, barTopShapeBottomWidth: 15, barTopShapeDistance: 2,
  barTopShapeColorMode: "customize", barTopShapeColor: "#c8defc",
  barTextureImageAnimation: true, barTextureImageAnimationDuration: 10,
  chartHighlightEnabled: true, colorConditionsEnabled: false,
  showLabels: true, labelSize: 12, labelColor: "#a9b1c9", labelPadZeros: false,
  decimals: 2, labelSpacing: 15, labelAlign: "left", labelUnitColor: "#ffffff",
  xAxisType: "category", yAxisType: "value", xAxisFontSize: 12, yAxisFontSize: 12,
  xAxisColor: "#a9b1c9", yAxisColor: "#a9b1c9", xLabelOffset: 10, yLabelOffset: 10,
  showAxisLineX: true, showAxisLineY: false, axisLineColorX: "#444854",
  tBarPaddingModes: ["auto", "custom", "auto", "custom"],
  tBarPaddingValues: [20, 20, 20, 20],
  axisTickWidthX: 2, axisTickWidthY: 2, showGridX: false, showGridY: true,
  gridColorX: "#ffffff", gridColorY: "#444854",
  legendPosition: "top-right", legendFontSize: 12, legendColor: "#a9b1c9",
  legendGap: 20, legendMarkerSize: 20, legendMaxChars: 100,
  tooltipAxisTrigger: true, tooltipFontSize: 14, tooltipBackground: "#16181ccd", tooltipNameColor: "#cccccc",
  tooltipShowTitle: false, tooltipShowUnitName: false, tooltipUnit: "%", tooltipRightUnit: "%", tooltipDecimals: 0,
  tooltipShadowColor: "#4047527e",
  playAnimation: true, triggerDataLinkage: true,
  animationType: "carousel", animationCarouselType: "current", animationLoop: true,
  referenceLinesEnabled: false,
} satisfies Record<string, unknown>;

export const tGroupedBarColor = "#1087e4";
export const tGroupedBarData = [1048, 735, 580, 1005, 700].map((value, index) => ({
  name: `示例${index + 1}`, value,
}));
export const tGroupedBarLimit = 2000;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function isTGroupedBar(node: Pick<SceneNode, "widget" | "data">): boolean {
  return node.widget?.kind === "barGrouped" && record(node.data?.chart).variant === "tBar";
}

export function tGroupedBarOptions(chart: Record<string, unknown>): Record<string, unknown> {
  return {
    ...tGroupedBarDefaults,
    colorConditionsEnabled: Array.isArray(chart.colorConditions) && chart.colorConditions.length > 0,
    referenceLinesEnabled: Array.isArray(chart.referenceLines) && chart.referenceLines.length > 0,
    ...chart,
    ...(chart.showGrid === false ? { showGridX: chart.showGridX ?? false, showGridY: chart.showGridY ?? false } : {}),
  };
}

export function tGroupedBarHighlights(chart: Record<string, unknown>, count: number, size = tGroupedBarDefaults.labelSize,
  defaults: Record<string, unknown> = {}) {
  const styles = Array.isArray(chart.kitSeriesHighlights) ? chart.kitSeriesHighlights : [];
  return Array.from({ length: count }, (_, index) => ({
    seriesColor: index === 0 ? "#f6dab5" : "#1890ff",
    borderColor: "#00000000", borderWidth: 0, borderConfigured: true,
    textColor: "#cccccc", textSize: size,
    unitColor: "#cccccc", unitSize: size,
    ...defaults,
    ...record(styles[index]),
  }));
}

export function tGroupedBarFields(data: Record<string, unknown>) {
  const fields = record(data.tBarFields);
  const chart = record(data.chart);
  const fallback = ["value", "value2", "value3"].slice(0, Math.max(1, Number(chart.seriesCount ?? 2)));
  const values = Array.isArray(fields.values) ? fields.values.filter((item): item is string => typeof item === "string") : fallback;
  const summaries = Array.isArray(fields.summaries) ? fields.summaries.map(item => String(item ?? "")) : [];
  return { category: String(fields.category ?? "name"), values: values.slice(0, 3),
    summaries, series: String(fields.series ?? ""), condition: String(fields.condition ?? "") };
}

export function tGroupedBarSourceRows(data: Record<string, unknown>) {
  return Array.isArray(data.rows) ? data.rows.map(row =>
    Array.isArray(row) && Array.isArray(data.columns)
      ? Object.fromEntries(data.columns.map((column, index) => [String(column), row[index]]))
      : record(row)) : [];
}

/** Bind the stored or live fields before the rows are encoded into BoardSync. */
export function bindTGroupedBar(data: Record<string, unknown>, context?: KitConditionContext, linked?: unknown) {
  const options = tGroupedBarOptions(record(data.chart));
  const fields = tGroupedBarFields(data);
  const source = tGroupedBarSourceRows(data);
  const condition = data.tBarFilterEnabled !== false ? context?.conditions.find(item => item.id === data.tBarFilter) : undefined;
  const filterAfterSort = data.tBarFilterAfterSort === true;
  const rows = condition && context && !filterAfterSort ? filterConditionRows(source, condition, context) : source;
  const linkedIndices = Array.isArray(linked) ? linked : [];
  const sourceIndices = new Map(source.map((row, index) => [row, Number(linkedIndices[index] ?? index)]));
  const columnNames = record(data.tBarColumnNames);
  const label = (field: string) => String(columnNames[field] ?? field);
  const rawFields = record(data.tBarFields);
  const previousNames = Array.isArray(options.seriesLabels) ? options.seriesLabels : [];
  const keys = ["value", "value2", "value3"];
  let seriesNames = fields.values.map((field, index) => previousNames[index] ?? label(field));
  let mapped: Record<string, unknown>[];
  if (fields.series && fields.values[0]) {
    const mode = fields.summaries[0] || "sum";
    const series = [...new Set(rows.map(row => String(row[fields.series] ?? "")))].slice(0, 3);
    seriesNames = series;
    const groups = new Map<string, Record<string, unknown>>();
    const samples = new Map<string, number[][]>();
    for (const row of rows) {
      const category = String(row[fields.category] ?? "");
      const index = series.indexOf(String(row[fields.series] ?? ""));
      if (index < 0) continue;
      const group: Record<string, unknown> = groups.get(category) ?? {
        ...row, __tBarRawRow: row, name: row[fields.category], value: null, value2: null, value3: null,
      };
      const bucket = samples.get(category) ?? [[], [], []];
      const records = Array.isArray(group.__chartSourceRows) ? group.__chartSourceRows : [null, null, null];
      const indices = Array.isArray(group.__chartSourceIndices) ? group.__chartSourceIndices : [null, null, null];
      records[index] ??= row;
      indices[index] ??= sourceIndices.get(row);
      group.__chartSourceRows = records;
      group.__chartSourceIndices = indices;
      const next = row[fields.values[0]];
      if (next != null && Number.isFinite(Number(next))) {
        bucket[index]!.push(Number(next));
      } else if (mode === "count" && next != null) {
        bucket[index]!.push(1);
      }
      samples.set(category, bucket);
      const list = bucket[index]!;
      group[keys[index]!] = !list.length ? next : mode === "none" ? list[0]!
        : mode === "max" ? Math.max(...list)
        : mode === "min" ? Math.min(...list)
        : mode === "avg" ? list.reduce((a, b) => a + b, 0) / list.length
        : mode === "count" ? list.length
        : list.reduce((a, b) => a + b, 0);
      groups.set(category, group);
    }
    mapped = [...groups.values()];
  } else {
    const hasAggregation = options.yAxisType !== "category" && fields.summaries.some(m => m && m !== "none");
    if (hasAggregation) {
      const grouped = new Map<string, { row: Record<string, unknown>; samples: number[][] }>();
      for (const row of rows) {
        const category = String(row[fields.category] ?? "");
        const entry = grouped.get(category) ?? { row, samples: [[], [], []] as number[][] };
        fields.values.forEach((fieldName, idx) => {
          const val = fieldName ? row[fieldName] : undefined;
          if (val != null && Number.isFinite(Number(val))) entry.samples[idx]!.push(Number(val));
          else if (fields.summaries[idx] === "count" && val != null) entry.samples[idx]!.push(1);
        });
        grouped.set(category, entry);
      }
      mapped = [...grouped.values()].map(({ row, samples }) => ({
        ...row, __tBarRawRow: row, name: row[fields.category],
        __chartSourceIndices: keys.map(() => sourceIndices.get(row)),
        ...Object.fromEntries(keys.map((key, idx) => {
          const list = samples[idx]!;
          const mode = fields.summaries[idx] || "none";
          const val = !list.length ? (row[fields.values[idx] ?? ""] ?? null)
            : mode === "none" ? list[0]!
            : mode === "max" ? Math.max(...list)
            : mode === "min" ? Math.min(...list)
            : mode === "avg" ? list.reduce((a, b) => a + b, 0) / list.length
            : mode === "count" ? list.length
            : list.reduce((a, b) => a + b, 0);
          return [key, val];
        })),
      }));
    } else {
      mapped = rows.map(row => ({ ...row, __tBarRawRow: row, name: row[fields.category],
        __chartSourceIndices: keys.map(() => sourceIndices.get(row)),
        ...Object.fromEntries(keys.map((key, index) => [key, row[fields.values[index] ?? ""] ?? null])) }));
    }
  }
  sortColumnRows(mapped, data.tBarSort, data.tBarSortBy);
  if (filterAfterSort && condition && context) {
    const inputs = mapped.map(row => record(row.__tBarRawRow));
    const matches = new Set(filterConditionRows(inputs, condition, context));
    mapped = mapped.filter((_, index) => matches.has(inputs[index]!));
  }
  const seriesCount = Math.max(1, seriesNames.length);
  const rowCarousel = data.tBarRowCarousel === true ? {
    playAnimation: true, animationType: "carousel", animationCarouselType: "all",
    categoryVisibilityMode: "custom", visibleCategoryCount: 1,
  } : {};
  const labels = new Map<string, number>();
  if (options.yAxisType === "category") {
    mapped = mapped.map(row => {
      const values = keys.slice(0, seriesCount).map(key => row[key]);
      return { ...row, __tBarOriginalValues: values, ...Object.fromEntries(values.map((value, index) => {
        if (value == null) return [keys[index], null];
        const text = String(value);
        if (!labels.has(text)) labels.set(text, labels.size + 1);
        return [keys[index], labels.get(text)];
      })) };
    });
  }
  const colorRules = Array.isArray(options.colorConditions) ? options.colorConditions : [];
  const hasEvaluatedColorRules = options.colorConditionsEnabled !== false && colorRules.some(rule =>
    isEvaluatedColorConditionMode(record(rule).mode));
  const conditionInputs = hasEvaluatedColorRules
    ? mapped.map(row => (row.__tBarRawRow && typeof row.__tBarRawRow === "object" ? { ...record(row.__tBarRawRow) } : row))
    : [];
  const resolvedColorRules = hasEvaluatedColorRules ? colorRules.slice(0, 32).map(value => {
    const rule = record(value);
    if (!isEvaluatedColorConditionMode(rule.mode)) return rule;
    return { ...rule, matchedRows: matchColorConditionRuleRows(conditionInputs, rule, context, mapped) };
  }) : options.colorConditions;
  return { ...data, rows: mapped, chart: { ...options, ...rowCarousel, seriesCount,
    ...(resolvedColorRules ? { colorConditions: resolvedColorRules } : {}),
    seriesLabels: Object.keys(rawFields).length ? seriesNames : options.seriesLabels ?? previousNames,
    tBarYAxisLabels: [...labels.keys()], axisLogY: options.yAxisType === "log" || options.axisLogY === true && !record(data.chart).yAxisType,
    kitSeriesHighlights: tGroupedBarHighlights(options, seriesCount) } };
}
