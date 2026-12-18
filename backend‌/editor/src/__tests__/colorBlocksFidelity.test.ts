import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { AxisValueFormat, ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("color block tooltip number options survive FlatBuffers encoding", () => {
  for (const [name, layout] of [
    ["基础环状色块图", ChartLayout.RadialHeat],
    ["基础矩形色块图", ChartLayout.ColorBlocks],
  ] as const) {
    const entry = chartCatalog.find(item => item.label === name)!
    const node = chartPaletteNode(entry)
    const options = node.data!.chart as Record<string, unknown>
    const bytes = encodeChartSnapshot({
      id: name, name, color: node.color!,
      chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options,
        tooltipFormat: "percent", tooltipDecimals: 2, tooltipPadZeros: true, tooltipComma: true,
      } } },
      designSize: [node.boxSize!.x, node.boxSize!.y],
    })
    const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
    const tooltip = snapshot.style()!.categoryOptions()!
    assert.equal(snapshot.layout(), layout)
    assert.equal(tooltip.tooltipLeftFormat(), AxisValueFormat.Percent)
    assert.equal(tooltip.tooltipDecimals(), 2)
    assert.equal(tooltip.tooltipPadZeros(), true)
    assert.equal(tooltip.tooltipComma(), true)
  }
})
