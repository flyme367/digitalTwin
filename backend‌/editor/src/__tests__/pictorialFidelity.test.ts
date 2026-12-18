import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot, SymbolShape } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("pictorial columns retain the reference rows and carousel in FlatBuffers", () => {
  const entry = chartCatalog.find(item => item.label === "图形柱状图")!
  const node = chartPaletteNode(entry)
  assert.deepEqual([node.boxSize?.x, node.boxSize?.y], [458, 288])
  const bytes = encodeChartSnapshot({ id: "pictorial", name: entry.label, color: "#1087e4",
    chart: { kind: entry.kind, data: node.data! }, designSize: [458, 288] })
  const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  assert.equal(snapshot.layout(), ChartLayout.Pictorial)
  assert.equal(snapshot.rowsLength(), 5)
  assert.deepEqual(Array.from({ length: 5 }, (_, index) => [
    snapshot.rows(index)?.values(0), snapshot.rows(index)?.values(1),
  ]), [[1048, 650], [735, 650], [580, 650], [1005, 650], [700, 650]])
  const style = snapshot.style()!
  assert.equal(style.symbolShape(), SymbolShape.Slant)
  assert.equal(style.symbolCount(), 20)
  assert.equal(style.barWidthPx(), 12)
  assert.equal(style.barGroupGap(), 18)
  assert.equal(style.animate(), true)
  assert.equal(style.categoryOptions()?.delay(), 1)
  assert.equal(style.categoryOptions()?.rowHold(), 2)
  assert.equal(style.categoryOptions()?.shadowColor(), 0x40475230)
})
