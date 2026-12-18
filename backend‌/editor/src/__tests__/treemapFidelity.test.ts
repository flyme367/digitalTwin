import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("treemap tooltip controls survive FlatBuffers encoding", () => {
  const entry = chartCatalog.find(item => item.label === "基础矩形图")!
  const node = chartPaletteNode(entry)
  const options = node.data!.chart as Record<string, unknown>
  const bytes = encodeChartSnapshot({
    id: "treemap", name: entry.label, color: node.color!,
    chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options,
      tooltipShowIcon: false, tooltipDecimals: 2, tooltipPadZeros: true, tooltipComma: true,
    } } },
    designSize: [node.boxSize!.x, node.boxSize!.y],
  })
  const chart = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  const tooltip = chart.style()!.categoryOptions()!
  assert.equal(chart.layout(), ChartLayout.Treemap)
  assert.equal(tooltip.tooltipIcon(), false)
  assert.equal(tooltip.tooltipDecimals(), 2)
  assert.equal(tooltip.tooltipPadZeros(), true)
  assert.equal(tooltip.tooltipComma(), true)
})
