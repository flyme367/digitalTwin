const valueKeys = ["value", "value2", "value3"];

export const columnSortModes = [
  { value: "none", label: "不排序" },
  { value: "asc", label: "从小到大" },
  { value: "desc", label: "从大到小" },
] as const;

export function columnSortOptions(series: readonly string[]) {
  return [
    { value: "name", label: "分类" },
    ...series.slice(0, valueKeys.length).map((label, index) => ({
      value: valueKeys[index]!, label: label || `值${index + 1}`,
    })),
    { value: "sum", label: "数值总和" },
  ];
}

export function sortColumnRows(rows: Record<string, unknown>[], mode: unknown, key: unknown): void {
  if (mode !== "asc" && mode !== "desc") return;
  const direction = mode === "asc" ? 1 : -1;
  if (key === "name") {
    rows.sort((a, b) => direction * String(a.name ?? "").localeCompare(String(b.name ?? ""), "zh-CN", { numeric: true }));
    return;
  }
  const field = valueKeys.find(item => item === key) ?? "value";
  const numeric = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;
  const value = (row: Record<string, unknown>) => key === "sum"
    ? valueKeys.reduce((total, item) => total + numeric(row[item]), 0)
    : numeric(row[field]);
  rows.sort((a, b) => direction * (value(a) - value(b)));
}
