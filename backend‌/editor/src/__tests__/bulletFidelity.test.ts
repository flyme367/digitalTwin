import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot, type ChartState } from "../charts/wire"
import { getChartFieldSchema } from "../lib/dataEngine"
import type { EditableLayer } from "../lib/editorTypes"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("reference bullet chart binds titles, comma-separated ranges, actual and target", () => {
  const preset = chartCatalog.find(entry => entry.label === "基础子弹图")!
  const node = chartPaletteNode(preset)
  const chart: ChartState = { kind: preset.kind, data: node.data! }
  const layer: EditableLayer = {
    id: "bullet", name: preset.label, center: [0, 0, 0], size: [466, 1, 290],
    color: [0.06, 0.53, 0.89], category: "chart", chart,
  }
  assert.deepEqual([node.boxSize?.x, node.boxSize?.y], [466, 290])
  assert.deepEqual(getChartFieldSchema(layer).slots.map(slot => slot.key), ["name", "ranges", "value", "value2"])
  const bytes = encodeChartSnapshot({ id: layer.id, name: layer.name ?? "", color: "#1087e4", chart })
  const result = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  assert.equal(result.rowsLength(), 5)
  assert.equal(result.rows(0)?.label(), "财政收入")
  assert.deepEqual(Array.from({ length: 5 }, (_, index) => result.rows(0)?.values(index)),
    [270, 250, 150, 225, 300])
  assert.deepEqual(Array.from({ length: 5 }, (_, index) => result.rows(4)?.values(index)),
    [3.2, 4.4, 3.5, 4.25, 5])
})
