type ChartRow = Record<string, unknown>;

/** Normalize the bound fields of a nested sunburst without mutating its source rows. */
export function normalizeSunburstNode(
  row: ChartRow, childrenCol = "children", nameCol = "", valueCol = "", depth = 0,
): ChartRow & { children: ChartRow[] } {
  const nested = (childrenCol && row[childrenCol] !== undefined ? row[childrenCol] : undefined) ?? row.children;
  const children = depth < 8 && Array.isArray(nested) ? nested.flatMap(child =>
    child && typeof child === "object" && !Array.isArray(child)
      ? [normalizeSunburstNode(child as ChartRow, childrenCol, nameCol, valueCol, depth + 1)] : []) : [];
  return {
    ...row,
    ...(nameCol && row[nameCol] !== undefined ? { name: row[nameCol] } : {}),
    ...(valueCol && row[valueCol] !== undefined ? { value: row[valueCol] } : {}),
    children,
  };
}

/** Convert flat ID/parent rows to the same tree consumed by the FlatBuffers encoder. */
export function buildSunburstTreeFromFlat(
  rows: ChartRow[], idField: string, parentField: string, nameCol = "", valueCol = "",
): ChartRow[] {
  type Node = { id: string; parent: string; row: ChartRow & { children: ChartRow[] } };
  const nodes = new Map<string, Node>();
  const anonymous: ChartRow[] = [];
  for (const row of rows) {
    const id = String(row[idField] ?? "");
    const normalized = normalizeSunburstNode(row, "children", nameCol, valueCol);
    if (!id) anonymous.push(normalized);
    else nodes.set(id, { id, parent: String(row[parentField] ?? ""), row: normalized });
  }
  // Treat cyclic chains as roots so malformed bindings cannot create recursive objects.
  const cyclic = new Map<string, boolean>();
  const reachesCycle = (id: string) => {
    const path: string[] = [];
    const seen = new Set<string>();
    let cursor = id;
    let result = false;
    while (nodes.has(cursor)) {
      const known = cyclic.get(cursor);
      if (known !== undefined) { result = known; break; }
      if (seen.has(cursor)) { result = true; break; }
      seen.add(cursor);
      path.push(cursor);
      const parent = nodes.get(cursor)?.parent;
      if (!parent) break;
      cursor = parent;
    }
    for (const visited of path) cyclic.set(visited, result);
    return result;
  };
  const roots: ChartRow[] = [];
  for (const node of nodes.values()) {
    const parent = node.parent ? nodes.get(node.parent) : undefined;
    if (parent && !reachesCycle(node.id)) parent.row.children.push(node.row);
    else roots.push(node.row);
  }
  return roots.concat(anonymous);
}

export function boxPlotRows(rows: ChartRow[], bindings: { uid: string }[], aliases: Map<string, string>): ChartRow[] {
  return bindings.flatMap(({ uid }) => {
    const samples = rows.flatMap(row => {
      const value = row[uid];
      const number = typeof value === "number" || typeof value === "string" && value.trim() ? Number(value) : NaN;
      return Number.isFinite(number) ? [number] : [];
    }).sort((a, b) => a - b);
    if (!samples.length) return [];
    const median = (values: number[]) => {
      const middle = Math.floor(values.length / 2);
      return values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
    };
    const middle = Math.floor(samples.length / 2);
    const lower = samples.slice(0, middle), upper = samples.slice(Math.ceil(samples.length / 2));
    const center = median(samples);
    return [{ name: aliases.get(uid) ?? uid, field: uid, min: samples[0], q1: lower.length ? median(lower) : center,
      median: center, value: center, q3: upper.length ? median(upper) : center, max: samples.at(-1) }];
  });
}

export function chartDate(value: unknown): number | undefined {
  if (typeof value !== "string") return;
  const parts = value.trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (!parts) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) return;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  const [, yyyy, mm, dd, hh = "0", min = "0", ss = "0"] = parts;
  const year = Number(yyyy), month = Number(mm) - 1, day = Number(dd);
  const hour = Number(hh), minute = Number(min), second = Number(ss);
  if (year < 100 || hour > 23 || minute > 59 || second > 59) return;
  const time = Date.UTC(year, month, day, hour, minute, second);
  const date = new Date(time);
  if (date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day) return time;
}

/** Generate calendar ticks before sending coordinates to the painter. */
export function ganttTicks(rows: ChartRow[], options: ChartRow = {}) {
  rows = rows.slice(0, 30);
  if (!rows.length) return [];
  const toTimestamp = (value: unknown) => {
    if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
    if (typeof value === "string" && value.trim()) {
      const numeric = Number(value);
      return Number.isFinite(numeric) ? numeric : (chartDate(value) ?? NaN);
    }
    return NaN;
  };
  let start = Infinity, end = -Infinity;
  for (const row of rows) {
    const rowStart = toTimestamp(row.start);
    const rowEnd = toTimestamp(row.end);
    if (Number.isFinite(rowStart) && Number.isFinite(rowEnd)) {
      start = Math.min(start, rowStart);
      end = Math.max(end, rowEnd);
    }
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || Math.abs(start) > 8.64e15 || Math.abs(end) > 8.64e15) {
    return [];
  }
  const day = 86_400_000, calendarMonth = String(options["x-data-interval"]) === "30";
  const period = String(options["x-data-interval"]) === "8" ? 7 * day : day;
  const current = new Date(start);
  const requested = options["x-start"];
  const count = Math.max(2, Math.min(30, requested != null && requested !== "" && Number.isFinite(Number(requested))
    ? Math.floor(Number(requested)) : 5));
  const monthSpan = (new Date(end).getUTCFullYear() - current.getUTCFullYear()) * 12
    + new Date(end).getUTCMonth() - current.getUTCMonth() + 1;
  const monthStep = Math.max(1, Math.ceil(monthSpan / (count - 1)));
  const step = period * Math.max(1, Math.ceil((end - start) / (count - 1) / period));
  const label = (time: number) => new Date(time).toISOString().slice(0, options["x-has-time"] === true ? 16 : 10).replace("T", " ");
  const ticks = [{ time: start, label: label(start) }];
  let next = calendarMonth ? Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + monthStep, 1)
    : Math.floor(start / period) * period + step;
  for (let i = 1; i < count - 1 && next < end; i++) {
    ticks.push({ time: next, label: label(next) });
    const date = new Date(next);
    next = calendarMonth ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + monthStep, 1) : next + step;
  }
  if (end > start) ticks.push({ time: end, label: label(end) });
  return ticks;
}
