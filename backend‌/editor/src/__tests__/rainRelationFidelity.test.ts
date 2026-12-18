import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("rain relation preserves the reference samples and categorical timestamps", () => {
  const entry = chartCatalog.find(item => item.label === "雨量关系图")!
  const node = chartPaletteNode(entry)
  const chart = { kind: entry.kind, data: node.data! }
  assert.deepEqual([node.boxSize?.x, node.boxSize?.y], [458, 288])
  const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
    id: "rain", name: entry.label, color: "#1087e4", chart, designSize: [458, 288],
  })))
  assert.equal(snapshot.layout(), ChartLayout.Rain)
  assert.equal(snapshot.rowsLength(), 21)
  assert.deepEqual([snapshot.rows(0)?.label(), snapshot.rows(0)?.values(0), snapshot.rows(0)?.values(1)],
    ["2009/6/12 1:00", 0.69, 0.1])
  assert.deepEqual([snapshot.rows(16)?.label(), snapshot.rows(16)?.values(0)],
    ["2009/6/12 18:00", 124.8])
  assert.deepEqual([snapshot.rows(20)?.label(), snapshot.rows(20)?.values(0)],
    ["2009/6/12 22:00", 300])
  assert.ok(Number.isNaN(snapshot.rows(16)?.x()))
  assert.ok(Number.isNaN(snapshot.style()?.minimum()))
  assert.ok(Number.isNaN(snapshot.style()?.rightMinimum()))
  assert.equal(snapshot.style()?.showDataZoom(), true)
  assert.equal(snapshot.style()?.zoomBottom(), 10)
  assert.equal(snapshot.style()?.categoryOptions()?.axisTrigger(), true)
  assert.equal(snapshot.style()?.categoryOptions()?.tooltipRightDecimals(), 2)
  assert.equal(snapshot.series(0)?.gradientStart(), 0x1087e4ff)
  assert.equal(snapshot.series(0)?.gradientEnd(), 0x47c5eeff)
  assert.equal(snapshot.series(1)?.areaTopColor(), 0xb4cbeb80)
})
