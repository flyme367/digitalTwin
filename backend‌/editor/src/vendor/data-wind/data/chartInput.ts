import type { SceneNode } from "../types";
import {
  filterConditionRows,
  isEvaluatedColorConditionMode,
  matchColorConditionRuleRows,
  type KitConditionContext,
} from "./dataConditions";
import { aggregateNumericValues, columnSeriesNames, groupChartSeriesRows } from "./columnChart";
import { boxPlotRows, buildSunburstTreeFromFlat, chartDate, ganttTicks, normalizeSunburstNode } from "./chartDataTransforms";
import { isNativeChart } from "./editor";
import { tGroupedBarSourceRows } from "./tGroupedBar";

type Row = Record<string, unknown>;
type Field = readonly [key: string, label: string, numeric?: boolean];
type SourceRow = { row: Row; index: number };
export type ChartInput = {
  columns: Record<string, string>;
  series: string;
  summaries?: Record<string, string>;
  condition?: string;
};
const valueKeys = ["value", "value2", "value3"];
const streamValueKeys = ["value", "value2", "value3", "value4"] as const;
const record = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};

const category: Field = ["name", "分类字段"];
const xAxis: Field = ["name", "X 轴字段"];
const amount: Field = ["value", "取值字段", true];
const range: readonly Field[] = [xAxis, ["value", "开始字段", true], ["value2", "结束字段", true]];
const boxSamples: Field[] = Array.from({ length: 5 }, (_, index) => [`sample${index + 1}`, `取值字段 ${index + 1}`, true]);
const variants: Record<string, readonly Field[]> = {
  horizontalRange: range,
  rangeArea: [xAxis, ["value", "Y 轴字段", true], ["interval", "区间字段"]],
  dynamicBar: [xAxis, ["value", "Y 轴字段", true], ["period", "动态值字段"]],
  timeBubble: [["name", "日期字段"], amount],
  gantt: [["name", "任务字段"], ["start", "开始字段"], ["end", "结束字段"], ["value", "进度字段", true]],
  sankey: [["source", "起点字段"], ["target", "终点字段"], amount],
  boxplot: [category, ["min", "最小值字段", true], ["q1", "下四分位字段", true],
    ["median", "中位数字段", true], ["q3", "上四分位字段", true], ["max", "最大值字段", true]],
  bullet: [category, ["value", "实际值字段", true], ["value2", "目标值字段", true], ["ranges", "区间上限字段"]],
  rainRelation: [["name", "时间字段"], ["value", "流量字段", true], ["value2", "降水量字段", true]],
  compareFunnel: [category, ["value", "左侧取值字段", true], ["value2", "右侧取值字段", true]],
  symmetricFunnel: [category, ["value", "取值字段 1", true], ["value2", "取值字段 2", true]],
  path: [category, ["x", "X 坐标字段", true], ["value", "Y 坐标字段", true]],
  pathAnimation: [["x", "X 坐标字段", true], ["y", "Y 坐标字段", true], ["name", "路径点名称字段"]],
  sunburst: [["name", "名称字段"], ["value", "值字段", true], ["children", "子项字段"],
    ["id", "ID 字段"], ["parent", "父级字段"]],
  heatmap: [["x", "X 轴字段"], ["name", "Y 轴字段"], amount],
  calendarHeatmap: [["name", "日期字段"], amount],
  polarHeatmap: [["x", "角度字段"], ["name", "半径字段"], amount],
  colorRing: [["x", "角度字段"], ["name", "半径字段"], amount],
  pizza: [category, amount],
};

export function chartInputSchema(node: Pick<SceneNode, "widget" | "data">) {
  const kind = node.widget?.kind ?? "";
  const chart = record(node.data?.chart);
  const variant = String(chart.variant ?? "");
  if (variant === "pathAnimation" && typeof chart.pathShape === "string") return {
    fields: [] as Field[], wide: false, supportsSeries: false, supportsRightAxis: false,
  };
  if (variant === "pizza" && chart.pizzaCategoryOnly === true) return {
    fields: [["name", "数据字段"] as Field],
    wide: false, supportsSeries: false, supportsRightAxis: false,
  };
  const axes = /^(?:bar|line|area|dualAxis|scatter)/.test(kind);
  const supportsSeries = axes && !["scatter", "dualAxis", "bar3dGrouped", "bar3dStacked"].includes(kind) && variant !== "rainBars";
  const supportsRightAxis = ["line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked"].includes(kind)
    && !["rangeArea", "stream", "path", "pathAnimation", "rainRelation"].includes(variant);
  if (variant === "stream" && chart.streamMode === "stacked") return {
    fields: [xAxis, ...[...valueKeys, "value4", "value5"].map((key, index) =>
      [key, `系列 ${index + 1} 字段`, true] as const)],
    wide: false, supportsSeries: false, supportsRightAxis: false,
  };
  if (variant === "stream") return {
    fields: [["name", "日期字段"] as Field],
    wide: true,
    supportsSeries: true,
    supportsRightAxis: false,
    valueKeys: streamValueKeys,
    valueLabels: ["取值字段 1", "取值字段 2", "取值字段 3", "取值字段 4"] as const,
  };
  if (variant === "rainBars") return {
    fields: [category, ["value", "第一柱形系列", true], ["value2", Number(chart.seriesCount) === 3
      ? "第二柱形系列" : "折线系列", true], ...(Number(chart.seriesCount) === 3
        ? [["value3", "折线系列", true] as const] : [])] satisfies Field[],
    wide: false, supportsSeries: false, supportsRightAxis: false,
  };
  if (variant === "boxplot" && node.data?.chartBoxMode === "samples")
    return { fields: boxSamples, wide: false, supportsSeries: false, supportsRightAxis: false };
  if (variant === "colorBlocks" && (node.data?.__kitChart === true || Array.isArray(chart.polarHeatmapPalette)
    || (Array.isArray(node.data?.rows) && (node.data.rows as unknown[]).some(row => row && typeof row === "object" && "x" in row)))) {
    return { fields: variants.heatmap, wide: false, supportsSeries: false, supportsRightAxis: false };
  }
  const special = Object.hasOwn(variants, variant) ? variants[variant] : undefined;
  if (special) return { fields: special, wide: false, supportsSeries: false, supportsRightAxis: false };
  if (kind === "heatmap" && !variant) return { fields: variants.heatmap, wide: false, supportsSeries: false, supportsRightAxis: false };
  if (kind === "bubble") return {
    fields: [xAxis, ["value", "Y 轴字段", true], ["value2", "气泡大小字段", true],
      ...(variant === "lineBubble" ? [["imgUrl", "图片地址字段"] as const] : [])] satisfies Field[],
    wide: false, supportsSeries: false, supportsRightAxis: false,
  };
  if (kind === "dualAxis") {
    const reversed = chart.dualBarsOnRight === true;
    return {
      fields: [xAxis],
      wide: true,
      supportsSeries: false,
      supportsRightAxis: false,
      valueLabels: reversed
        ? (["右侧 Y 轴字段 1", "右侧 Y 轴字段 2", "左侧 Y 轴字段"] as const)
        : (["左侧 Y 轴字段 1", "左侧 Y 轴字段 2", "右侧 Y 轴字段"] as const),
    };
  }
  if (kind.startsWith("radar") && variant !== "pizza") return {
    fields: [["name", "角度轴字段"] as Field],
    wide: true,
    supportsSeries: false,
    supportsRightAxis: false,
    valueLabels: ["径向轴字段 1", "径向轴字段 2", "径向轴字段 3"] as const,
  };
  if (axes || kind.startsWith("radar")) return {
    fields: [axes ? xAxis : category],
    wide: true,
    supportsSeries,
    supportsRightAxis,
    ...(supportsRightAxis ? { valueLabels: ["左侧 Y 轴字段 1", "左侧 Y 轴字段 2", "左侧 Y 轴字段 3"] as const } : {}),
  };
  return { fields: [category, amount], wide: false, supportsSeries: false, supportsRightAxis: false };
}

export function chartInput(node: Pick<SceneNode, "widget" | "data">): ChartInput {
  const schema = chartInputSchema(node);
  const configuration = record(node.data?.chartInput);
  const chart = record(node.data?.chart);
  const stored = record(configuration.columns);
  const kind = node.widget?.kind ?? "";
  const activeValueKeys: readonly string[] = "valueKeys" in schema && schema.valueKeys ? schema.valueKeys : valueKeys;
  const defaultSeriesCount = chart.variant === "stream" && chart.streamMode !== "stacked" ? 4
    : ["barHorizontalStacked", "lineMulti", "areaStacked", "dualAxis", "bar3dGrouped", "bar3dStacked"].includes(kind) ? 2 : 1;
  const inferredCount = Number(chart.seriesCount ?? defaultSeriesCount);
  const seriesCount = Math.max(1, Math.min(activeValueKeys.length, Number.isFinite(inferredCount) ? inferredCount : 1));
  const keys = [...schema.fields.map(([key]) => key), ...(schema.wide ? activeValueKeys : []),
    ...(schema.supportsRightAxis ? ["rightValue"] : [])];
  const columns = Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, string] =>
    typeof entry[1] === "string"));
  const optionalValues = [...(schema.wide ? activeValueKeys.slice(seriesCount) : []),
    ...(schema.supportsRightAxis ? ["rightValue"] : []), "imgUrl"];
  for (const key of keys) {
    if (!Object.hasOwn(columns, key)) columns[key] = key.startsWith("sample") || optionalValues.includes(key) ? "" : key;
  }
  const rawSummaries = record(configuration.summaries);
  const summaries = Object.fromEntries(Object.entries(rawSummaries).filter((entry): entry is [string, string] =>
    typeof entry[1] === "string"));
  return {
    columns,
    series: schema.supportsSeries && typeof configuration.series === "string" ? configuration.series : "",
    summaries,
    condition: typeof configuration.condition === "string" ? configuration.condition : "",
  };
}

const numeric = (value: unknown): number | null => {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
};

function groupStreamSeriesRows(
  source: SourceRow[],
  categoryField: string,
  valueField: string,
  seriesField: string,
  summaryMode: string,
): { names: string[]; rows: Row[] } {
  const names = [...new Set(source.map(({ row }) => String(row[seriesField] ?? "")).filter(Boolean))].slice(0, 30);
  const clusters = new Map<string, Map<string, { values: number[]; source: SourceRow }>>();
  for (const sourceRow of source) {
    const { row } = sourceRow;
    const key = String(row[seriesField] ?? "");
    if (!names.includes(key) || row[categoryField] == null) continue;
    const val = summaryMode === "count"
      ? (row[valueField] !== undefined && row[valueField] !== null && String(row[valueField]) !== "" ? 1 : null)
      : numeric(row[valueField]);
    if (val === null) continue;
    const name = String(row[categoryField]);
    let group = clusters.get(name);
    if (!group) {
      group = new Map();
      clusters.set(name, group);
    }
    const previous = group.get(key);
    if (!previous) group.set(key, { source: sourceRow, values: [val] });
    else previous.values.push(val);
  }
  const rows = [...clusters].map(([name, group]) => {
    const items = names.map(key => group.get(key));
    const vals = items.map(item => item ? aggregateNumericValues(item.values, summaryMode) : null);
    return {
      ...group.values().next().value?.source.row,
      name,
      ...Object.fromEntries(streamValueKeys.map((key, index) => [key, vals[index] ?? null])),
      streamValues: vals.map(v => v ?? 0),
      __chartSourceRows: items.map(item => item?.source.row ?? null),
      __chartSourceIndices: items.map(item => item?.source.index ?? null),
    };
  });
  return { names, rows };
}

function mappedRows(source: SourceRow[], input: ChartInput, fields: readonly Field[], seriesCount = 3): Row[] {
  return source.map(({ row, index }) => ({
    ...row,
    ...Object.fromEntries(fields.map(([key, , asNumber]) => {
      const field = input.columns[key];
      const value = field && Object.hasOwn(row, field) ? row[field] : null;
      return [key, asNumber ? numeric(value) : value];
    })),
    __chartSourceRows: Array.from({ length: seriesCount }, () => row),
    __chartSourceIndices: Array.from({ length: seriesCount }, () => index),
  }));
}

/** Keep chart field mappings separate from the source rows and preserve the click payload's source. */
export function bindChartInput(node: SceneNode, context?: KitConditionContext, linked?: unknown): Row {
  const data = node.data ?? {};
  if (!isNativeChart(node)) return data;
  const chart = record(data.chart);
  const gantt = chart.variant === "gantt";
  const gradientStack = chart.variant === "stream" && chart.streamMode === "stacked";
  const riverStream = chart.variant === "stream" && chart.streamMode !== "stacked";
  const sampleBox = chart.variant === "boxplot" && data.chartBoxMode === "samples";
  const sorted = data.chartInputSort === "asc" || data.chartInputSort === "desc";
  const rowCarousel = data.tBarRowCarousel === true;
  const filter = context?.conditions.find(item => item.id === data.chartInputFilter);
  const rules = Array.isArray(chart.colorConditions) ? chart.colorConditions.slice(0, 32) : [];
  const hasEvaluatedConditions = rules.some(item => isEvaluatedColorConditionMode(record(item).mode));
  if (!data.chartInput && !filter && !sorted && !gantt && !riverStream && !sampleBox && !rowCarousel
    && !hasEvaluatedConditions && chart.variant !== "sunburst") return data;
  const input = chartInput(node);
  const schema = chartInputSchema(node);
  const activeValueKeys: readonly string[] = "valueKeys" in schema && schema.valueKeys ? schema.valueKeys : valueKeys;
  const aliases = record(data.chartColumnNames);
  const rowList = tGroupedBarSourceRows(data);
  const indices = Array.isArray(linked) ? linked : [];
  const selected = filter && context ? new Set(filterConditionRows(rowList, filter, context)) : undefined;
  const source = rowList.flatMap((row, index) =>
    !selected || selected.has(row) ? [{ row, index: Number(indices[index] ?? index) }] : []);
  const fields: Field[] = chart.variant === "rangeArea"
    && Boolean(record(record(data.chartInput).columns).value2)
    && !record(record(data.chartInput).columns).interval
    ? [...range, ["value3", "实际值字段", true]]
    : [...schema.fields];
  let names: string[] = [];
  let rightAxisStartOverride: number | undefined;
  let rightSlotKey: string | undefined;
  let rows: Row[];
  if (sampleBox) {
    const sampleFields = boxSamples.map(([key]) => ({ key, uid: input.columns[key] })).filter(item => !!item.uid);
    const valueFields = Object.entries(input.columns)
      .filter(([key, uid]) => /^value(?:[2-9]|[1-9]\d+)?$/.test(key) && !!uid)
      .sort(([a], [b]) => Number(a.slice(5) || 1) - Number(b.slice(5) || 1))
      .map(([key, uid]) => ({ key, uid }));
    const selected = sampleFields.length ? sampleFields : valueFields;
    const unique = selected.filter((item, index) => selected.findIndex(other => other.uid === item.uid) === index);
    const labels = new Map(unique.map(({ key, uid }) => [uid, String(aliases[key] ?? aliases[uid] ?? uid)]));
    rows = boxPlotRows(source.map(({ row }) => row), unique, labels);
  } else if (gantt) {
    rows = mappedRows(source, input, fields).flatMap(row => {
      const start = chartDate(row.start), end = chartDate(row.end);
      return row.name == null || start === undefined || end === undefined ? []
        : [{
            ...row,
            start: Math.min(start, end),
            end: Math.max(start, end),
            value: Math.min(1, Math.max(0, Number(row.value ?? 0))),
          }];
    });
  } else if (!data.chartInput) {
    rows = mappedRows(source, input, [], gradientStack ? 5 : riverStream ? Math.max(4, Number(chart.seriesCount) || 4) : 3);
    if (riverStream) {
      rows = rows.map(row => {
        const prev = Array.isArray(row.streamValues) ? row.streamValues : [];
        const count = Math.max(Number(chart.seriesCount) || 0, prev.length, 4);
        const streamValues = Array.from({ length: count }, (_, idx) => {
          const k = idx === 0 ? "value" : `value${idx + 1}`;
          return Object.hasOwn(row, k) ? (numeric(row[k]) ?? 0) : (numeric(prev[idx]) ?? 0);
        });
        return { ...row, streamValues };
      });
    }
  } else if (input.series && input.columns.name && input.columns.value) {
    if (riverStream) {
      const grouped = groupStreamSeriesRows(
        source, input.columns.name, input.columns.value, input.series, input.summaries?.value ?? "sum",
      );
      names = grouped.names;
      rows = grouped.rows;
    } else {
      names = columnSeriesNames(source, input.series);
      rows = groupChartSeriesRows(source, { category: input.columns.name,
        values: [input.columns.value], series: input.series,
        summaries: [input.summaries?.value ?? "sum"] }, numeric);
    }
  } else {
    const summaries: Record<string, string> = { ...input.summaries };
    let packedCount = 0;
    if (schema.wide) {
      const leftRaw = activeValueKeys.map(key => ({ key, field: input.columns[key] ?? "" })).filter(item => !!item.field);
      const rightField = schema.supportsRightAxis ? (input.columns.rightValue ?? "") : "";
      const packed = rightField
        ? [...leftRaw.slice(0, 2), { key: "rightValue", field: rightField }]
        : leftRaw;
      packedCount = packed.length;
      const seriesLabels = Array.isArray(chart.seriesLabels) ? chart.seriesLabels : [];
      names = packed.map(({ field }, index) => String((Object.hasOwn(aliases, field) ? aliases[field] : undefined)
        ?? (field === activeValueKeys[index] ? seriesLabels[index] : undefined) ?? field));
      if (rightField) {
        rightAxisStartOverride = packed.length;
        rightSlotKey = activeValueKeys[packed.length - 1];
      }
      for (const [index, key] of activeValueKeys.entries()) {
        const entry = packed[index];
        input.columns[key] = entry?.field ?? "";
        if (entry && entry.key !== key) {
          const mode = input.summaries?.[entry.key];
          if (mode) summaries[key] = mode;
          else delete summaries[key];
        }
        fields.push([key, `取值字段 ${index + 1}`, true]);
      }
    }
    rows = mappedRows(source, input, fields, gradientStack ? 5 : activeValueKeys.length);
    const activeSummaries = Object.entries(summaries).filter(([k, mode]) => k !== "rightValue" && mode && mode !== "none");
    if (activeSummaries.length > 0 && input.columns.name) {
      const grouped = new Map<string, { base: Row; samples: Record<string, number[]> }>();
      for (const row of rows) {
        if (row.name == null) continue;
        const key = String(row.name);
        const bucket = grouped.get(key) ?? { base: row, samples: {} };
        for (const [fieldKey, , asNumber] of fields) {
          if (!asNumber) continue;
          const val = numeric(row[fieldKey]);
          const list = bucket.samples[fieldKey] ?? [];
          if (val !== null) list.push(val);
          else if (summaries[fieldKey] === "count" && row[fieldKey] != null) list.push(1);
          bucket.samples[fieldKey] = list;
        }
        grouped.set(key, bucket);
      }
      rows = [...grouped.values()].map(({ base, samples }) => ({
        ...base,
        ...Object.fromEntries(Object.entries(samples).map(([fieldKey, list]) => {
          const mode = summaries[fieldKey] || "none";
          return [fieldKey, list.length ? aggregateNumericValues(list, mode) : base[fieldKey]];
        })),
      }));
    }
    if (riverStream) {
      rows = rows.map(row => {
        const prev = Array.isArray(row.streamValues) ? row.streamValues : [];
        const srcRow = (row.__chartSourceRows as (Row | null)[] | undefined)?.[0];
        const count = Math.max(1, packedCount);
        const streamValues = Array.from({ length: count }, (_, idx) => {
          const k = activeValueKeys[idx]!;
          const mappedCol = input.columns[k];
          if (row[k] !== null && row[k] !== undefined) return numeric(row[k]) ?? 0;
          if (mappedCol === k && srcRow && !Object.hasOwn(srcRow, k)) return numeric(prev[idx]) ?? 0;
          return 0;
        });
        return { ...row, streamValues };
      });
    }
    if (schema.wide) rows = rows.filter(row => row.name != null && activeValueKeys.some(key => typeof row[key] === "number"));
    if (chart.variant === "timeBubble") rows = rows.flatMap(row => row.name != null && row.value != null
      ? [{ ...row, value2: row.value }] : []);
    if (chart.variant === "rangeArea") {
      rows = rows.flatMap(row => {
        if (row.interval != null && row.value3 === undefined) {
          const parts = Array.isArray(row.interval)
            ? row.interval
            : String(row.interval).trim().replace(/^\[|\]$/g, "").split(/[\s,;，]+/);
          const lo = numeric(parts[0]);
          const hi = numeric(parts[1]);
          if (lo === null || hi === null) return [];
          return [{ ...row, value: lo, value2: hi, value3: row.value }];
        }
        return row.value !== null && row.value2 !== null ? [row] : [];
      });
    } else if (chart.variant === "horizontalRange") {
      rows = rows.filter(row => row.value !== null && row.value2 !== null);
    }
  }
  if (chart.variant === "sunburst") {
    const children = input.columns.children || "children";
    const hasNested = rows.some(row => Array.isArray(row.children) || Array.isArray(row[children]));
    rows = input.columns.id && input.columns.parent && !hasNested
      ? buildSunburstTreeFromFlat(rows, "id", "parent", input.columns.name, input.columns.value)
      : rows.map(row => normalizeSunburstNode(row, children, input.columns.name, input.columns.value));
  }
  if (sorted) {
    const direction = data.chartInputSort === "asc" ? 1 : -1;
    const rawSortBy = typeof data.chartInputSortBy === "string" ? data.chartInputSortBy : "value";
    const sortBy = rawSortBy === "rightValue" && rightSlotKey ? rightSlotKey : rawSortBy;
    if (sortBy === "name") {
      rows.sort((a, b) => direction * String(a.name ?? "").localeCompare(String(b.name ?? ""), "zh-CN", { numeric: true }));
    } else if (sortBy === "sum") {
      const sum = (row: Row) => activeValueKeys.reduce((acc, k) => acc + (numeric(row[k]) ?? 0), 0);
      rows.sort((a, b) => direction * (sum(a) - sum(b)));
    } else {
      const sortField = activeValueKeys.includes(sortBy) ? sortBy : "value";
      rows.sort((a, b) => direction * ((numeric(a[sortField]) ?? 0) - (numeric(b[sortField]) ?? 0)));
    }
  }
  const resolvedSeriesCount = data.chartInput && schema.wide
    ? Math.max(1, names.length)
    : Math.max(1, Math.min(riverStream ? 30 : 5, Number(chart.seriesCount ?? (gradientStack ? 5 : 3)) || 3));
  const colorConditions = hasEvaluatedConditions ? rules.map(value => {
    const rule = record(value);
    if (!isEvaluatedColorConditionMode(rule.mode)) return rule;
    const matchedRowsBySeries = Array.from({ length: resolvedSeriesCount }, (_, series) => {
      const inputs = rows.map(row => (row.__chartSourceRows as (Row | null)[] | undefined)?.[series] ?? row);
      return matchColorConditionRuleRows(inputs, rule, context, rows);
    });
    return { ...rule, matchedRowsBySeries };
  }) : undefined;
  const carouselPatch = rowCarousel ? {
    playAnimation: true, animationType: "carousel", animationCarouselType: "all",
    categoryVisibilityMode: "custom", visibleCategoryCount: 1,
  } : {};
  const conditionPatch = colorConditions ? { colorConditions } : {};
  const rightAxisPatch = rightAxisStartOverride !== undefined
    ? { rightAxisStart: rightAxisStartOverride, showRightAxis: chart.showRightAxis ?? true } : {};
  const options = gantt ? { ...chart, ...carouselPatch, ...conditionPatch, ganttTicks: ganttTicks(rows) }
    : data.chartInput && schema.wide ? { ...chart, ...carouselPatch, ...conditionPatch, ...rightAxisPatch, seriesCount: Math.max(1, names.length), seriesLabels: names }
      : data.chartInput && chart.variant === "timeBubble" ? { ...chart, ...carouselPatch, ...conditionPatch, bubbleSizeData: true }
      : { ...chart, ...carouselPatch, ...conditionPatch };
  return { ...data, rows, chart: options };
}
