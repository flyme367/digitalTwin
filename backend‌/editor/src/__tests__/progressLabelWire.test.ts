import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("percentage chart label settings reach the FlatBuffers renderer", () => {
  const entry = chartCatalog.find(item => item.label === "基础百分比图")!
  const node = chartPaletteNode(entry)
  const nodeData = node.data
  const nodeBoxSize = node.boxSize
  const nodeColor = node.color
  assert.ok(nodeData)
  assert.ok(nodeBoxSize)
  assert.ok(nodeColor)
  const baseChart =
    nodeData.chart && typeof nodeData.chart === "object"
      ? (nodeData.chart as Record<string, unknown>)
      : {}
  for (const [position, expected] of [["center", 0], ["follow", 1], ["top", 2], ["outside", 1]] as const) {
    const data = { ...nodeData, chart: { ...baseChart, progressShape: "column",
      progressLabelPosition: position, progressLabelFormat: "normal", labelOffsetX: 12, labelOffsetY: -4 } }
    const bytes = encodeChartSnapshot({ id: "progress", name: entry.label, color: nodeColor,
      chart: { kind: entry.kind, data }, designSize: [nodeBoxSize.x, nodeBoxSize.y] })
    const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
    assert.equal(style.progressLabelPosition(), expected)
    assert.equal(style.progressLabelNumber(), true)
    assert.equal(style.labelOffsetX(), 12)
    assert.equal(style.labelOffsetY(), -4)
  }
})
