import type { WidgetKind } from "./editor";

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

export { pieKinds };
