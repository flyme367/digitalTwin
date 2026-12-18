import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("rain bars use the reference data, reversed bar axis and carousel", () => {
  const entry = chartCatalog.find(item => item.label === "柱形雨量图")!
  const node = chartPaletteNode(entry)
  assert.deepEqual([node.boxSize?.x, node.boxSize?.y], [458, 288])
  const chart = { kind: entry.kind, data: node.data! }
  const bytes = encodeChartSnapshot({ id: "rain-bars", name: entry.label, color: "#1087e4", chart,
    designSize: [458, 288] })
  const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  assert.equal(snapshot.layout(), ChartLayout.Rain)
  assert.equal(snapshot.rowsLength(), 5)
  assert.deepEqual(Array.from({ length: 3 }, (_, index) => snapshot.rows(0)?.values(index)),
    [1048, 650, 250])
  assert.deepEqual(Array.from({ length: 3 }, (_, index) => snapshot.rows(4)?.values(index)),
    [700, 650, 360])
  const style = snapshot.style()!
  assert.equal(style.rainBarsMode(), true)
  assert.equal(style.reverseDual(), true)
  assert.equal(style.inverted(), false)
  assert.equal(style.rightInverse(), true)
  assert.equal(style.animate(), true)
  assert.equal(style.categoryOptions()?.delay(), 1)
  assert.equal(style.categoryOptions()?.rowHold(), 2)
  assert.equal(style.visibleCategories(), 5)
  assert.equal(style.barWidthPx(), 8)
  assert.equal(style.pointRadius(), 2.5)
})
