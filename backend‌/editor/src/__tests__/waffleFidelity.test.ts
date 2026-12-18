import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { kitWidgetToChartState } from "../kits/chartAdapter"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("waffle reference square size and spacing survive FlatBuffers defaults", () => {
  const entry = chartCatalog.find(item => item.label === "基础华夫图")!
  const node = chartPaletteNode(entry)
  const bytes = encodeChartSnapshot({
    id: "waffle", name: entry.label, color: node.color!,
    chart: { kind: entry.kind, data: node.data! },
    designSize: [node.boxSize!.x, node.boxSize!.y],
  })
  const chart = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  assert.equal(chart.layout(), ChartLayout.Waffle)
  assert.equal(chart.style()?.waffleSize(), 13)
  assert.equal(chart.style()?.waffleItemGap(), 20)
  assert.equal(chart.style()?.waffleCornerRadius(), 0)
  assert.equal(chart.style()?.waffleAutoGrid(), true)
  assert.equal(chart.style()?.categoryOptions()?.tooltipIcon(), true)
  assert.deepEqual(Array.from(chart.style()?.paddingArray() ?? []), [40, 50, 40, 50])

  const options = node.data!.chart as Record<string, unknown>
  const manual = encodeChartSnapshot({
    id: "manual-waffle", name: entry.label, color: node.color!,
    chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options, waffleAutoGrid: false, heatColumns: 8, heatRows: 4, tooltipShowIcon: false, tooltipDecimals: 2, tooltipPadZeros: true, tooltipComma: true } } },
    designSize: [node.boxSize!.x, node.boxSize!.y],
  })
  const manualStyle = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(manual)).style()!
  assert.equal(manualStyle.waffleAutoGrid(), false)
  assert.equal(manualStyle.heatmapCols(), 8)
  assert.equal(manualStyle.heatmapRows(), 4)
  assert.equal(manualStyle.categoryOptions()?.tooltipIcon(), false)
  assert.equal(manualStyle.categoryOptions()?.tooltipDecimals(), 2)
  assert.equal(manualStyle.categoryOptions()?.tooltipPadZeros(), true)
  assert.equal(manualStyle.categoryOptions()?.tooltipComma(), true)
})

test("imported waffle widgets retain their shape size and gap", () => {
  const chart = kitWidgetToChartState({
    type: "widget.echarts.waffle",
    options: { "waffle-size": 30, "waffle-itemgap": 20 },
  })
  assert.ok(chart)
  const bytes = encodeChartSnapshot({ id: "kit-waffle", name: "华夫图", color: "#1087e4", chart })
  const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
  assert.equal(style.waffleSize(), 30)
  assert.equal(style.waffleItemGap(), 20)
  assert.equal(style.waffleAutoGrid(), true)
  assert.equal(style.waffleColumnMajor(), true)
})
