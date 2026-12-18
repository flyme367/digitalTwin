import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot, type ChartState } from "../charts/wire"
import { buildChartBindingsPatch, getChartFieldSchema } from "../lib/dataEngine"
import type { EditableLayer } from "../lib/editorTypes"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"
import { boxPlotRows } from "../vendor/data-wind/data/chartDataTransforms"

function fixture() {
  const preset = chartCatalog.find(entry => entry.label === "基础箱型图")!
  const node = chartPaletteNode(preset)
  const chart: ChartState = { kind: preset.kind, data: node.data! }
  const layer: EditableLayer = {
    id: "box", name: preset.label, center: [0, 0, 0], size: [466, 1, 284],
    color: [0.06, 0.53, 0.89], category: "chart", chart,
  }
  return { node, chart, layer }
}

function snapshot(chart: ChartState) {
  const bytes = encodeChartSnapshot({ id: "box", name: "基础箱型图", color: "#1087e4", chart })
  return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
}

test("reference box plot converts five sample columns into its five statistics", () => {
  const { node, chart, layer } = fixture()
  assert.deepEqual([node.boxSize?.x, node.boxSize?.y], [466, 284])
  assert.deepEqual(getChartFieldSchema(layer).slots.map(slot => [slot.key, slot.multi]), [["value", true]])
  const result = snapshot(chart)
  assert.equal(result.rowsLength(), 5)
  assert.equal(result.rows(0)?.label(), "value1")
  assert.deepEqual(Array.from({ length: 5 }, (_, index) => result.rows(0)?.values(index)),
    [740, 760, 850, 940, 980])
  assert.equal(result.style()?.animate(), true)
  assert.ok(result.style()?.categoryOptions())
})

test("box plot uses the medians of each half for odd and even sample counts", () => {
  const rows = [850, 740, 900, 980, 780, 1000].map(value => ({ samples: value }))
  const summaries = (count: number) => boxPlotRows(rows.slice(0, count), [{ uid: "samples" }], new Map())[0]!
  assert.deepEqual([summaries(5).q1, summaries(5).median, summaries(5).q3], [760, 850, 940])
  assert.deepEqual([summaries(6).q1, summaries(6).median, summaries(6).q3], [780, 875, 980])
})

test("removing a sample column removes it from the rendered box plot", () => {
  const { chart, layer } = fixture()
  const patch = buildChartBindingsPatch(chart.data, getChartFieldSchema(layer), {
    value: [{ field: "value1", aggregation: "none" }, { field: "value5", aggregation: "none" }],
  })
  const result = snapshot({ ...chart, data: { ...chart.data, ...patch } })
  assert.equal(result.rowsLength(), 2)
  assert.equal(result.rows(1)?.label(), "value5")
})
