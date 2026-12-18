import type { Scene } from "@/lib/projects"
import type { ChartState } from "@/charts/wire"

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** Read legacy Sunburst child rows when loading or applying authoring data. */
export function normalizeChartDocument(chart: ChartState): ChartState {
  const { data } = chart
  if (record(data.chart)?.variant !== "sunburst" || !Array.isArray(data.rows)) return chart

  const mappedChildren = record(record(data.chartInput)?.columns)?.children
  const field = typeof mappedChildren === "string" && mappedChildren ? mappedChildren : "children"
  let changed = false
  const rows = data.rows.map((value: unknown) => {
    const row = record(value)
    if (!row || !Object.hasOwn(row, field)) return value
    const text = row[field]
    if (typeof text !== "string") return value
    try {
      const children: unknown = JSON.parse(text)
      if (!Array.isArray(children)) return value
      changed = true
      return { ...row, [field]: children }
    } catch {
      return value
    }
  })
  return changed ? { ...chart, data: { ...data, rows } } : chart
}

export function normalizeSceneCharts(scene: Scene): Scene {
  if (!Array.isArray(scene.cuboids)) {
    return { ...scene, cuboids: [] }
  }
  let changed = false
  const cuboids = scene.cuboids.map((layer) => {
    if (!layer.chart) return layer
    const chart = normalizeChartDocument(layer.chart)
    if (chart === layer.chart) return layer
    changed = true
    return { ...layer, chart }
  })
  return changed ? { ...scene, cuboids } : scene
}
