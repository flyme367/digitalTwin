import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("funnel tooltip controls are preserved in FlatBuffers for every variant", () => {
  for (const [name, layout] of [
    ["基础漏斗图", ChartLayout.Funnel],
    ["基础对比漏斗图", ChartLayout.CompareFunnel],
    ["基础对称漏斗图", ChartLayout.SymmetricFunnel],
  ] as const) {
    const entry = chartCatalog.find(item => item.label === name)!
    const node = chartPaletteNode(entry)
    const options = node.data!.chart as Record<string, unknown>
    const bytes = encodeChartSnapshot({
      id: name, name, color: node.color!,
      chart: {
        kind: entry.kind,
        data: { ...node.data!, chart: { ...options, tooltipShowIcon: false, tooltipPaddingX: 17, tooltipPaddingY: 9, tooltipDecimals: 3, tooltipPadZeros: true, tooltipComma: true } },
      },
      designSize: [node.boxSize!.x, node.boxSize!.y],
    })
    const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
    const tooltip = snapshot.style()!.categoryOptions()!
    assert.equal(snapshot.layout(), layout)
    assert.equal(tooltip.tooltipIcon(), false)
    assert.equal(tooltip.tooltipPaddingX(), 17)
    assert.equal(tooltip.tooltipPaddingY(), 9)
    assert.equal(tooltip.tooltipDecimals(), 3)
    assert.equal(tooltip.tooltipPadZeros(), true)
    assert.equal(tooltip.tooltipComma(), true)
  }
})
