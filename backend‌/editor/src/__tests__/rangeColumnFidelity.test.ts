import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { CategoryPlaybackMode, ChartLayout, ChartSnapshot, LineStyle } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("range columns retain reference values, colors, and scrolling in FlatBuffers", () => {
  const entry = chartCatalog.find(item => item.label === "基础区间柱状图")!
  const node = chartPaletteNode(entry)
  assert.deepEqual([node.boxSize?.x, node.boxSize?.y], [466, 290])
  const bytes = encodeChartSnapshot({ id: "range", name: entry.label, color: "#1087e4",
    chart: { kind: entry.kind, data: node.data! }, designSize: [466, 290] })
  const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  assert.equal(snapshot.layout(), ChartLayout.RangeColumns)
  assert.equal(snapshot.rowsLength(), 7)
  assert.deepEqual(Array.from({ length: 7 }, (_, index) => [
    snapshot.rows(index)?.values(0), snapshot.rows(index)?.values(1),
  ]), [[76, 100], [56, 108], [38, 129], [58, 155], [45, 120], [23, 99], [18, 56]])
  assert.deepEqual(Array.from({ length: 7 }, (_, index) => snapshot.rows(index)?.color()),
    [0xbbf483ff, 0xea8146ff, 0x47c5eeff, 0x1087e4ff, 0x3369d2ff, 0xb4cbebff, 0xebc697ff])
  const style = snapshot.style()!
  assert.equal(style.barWidthPx(), 10)
  assert.equal(style.showXLine(), false)
  assert.equal(style.showYLine(), false)
  assert.equal(style.showYLabel(), false)
  assert.equal(style.gridX(), true)
  assert.equal(style.gridY(), true)
  assert.equal(style.gridStyleX(), LineStyle.Dashed)
  assert.equal(style.gridStyleY(), LineStyle.Dashed)
  assert.equal(style.gridDashX(), 3)
  assert.equal(style.gridDashY(), 3)
  assert.equal(style.gridBoundaryX(), true)
  assert.equal(snapshot.series(0)?.barEmphasisColor(), 0xd87e55ff)
  assert.equal(style.animate(), true)
  const categoryOptions = style.categoryOptions()
  assert.ok(categoryOptions)
  assert.equal(categoryOptions.playback(), CategoryPlaybackMode.Scroll)
  assert.equal(categoryOptions.delay(), 1)
  assert.equal(categoryOptions.scrollDuration(), 0.5)
  assert.equal(categoryOptions.scrollHold(), 2)
  assert.equal(categoryOptions.shadowColor(), 0x4047527e)
})
