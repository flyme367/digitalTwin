import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot, LegendMarker, LineStyle } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("radar reference defaults and tooltip controls survive FlatBuffers encoding", () => {
  const entry = chartCatalog.find(item => item.label === "基础雷达图")!
  const node = chartPaletteNode(entry)
  const options = node.data!.chart as Record<string, unknown>
  const encode = (overrides: Record<string, unknown>) => {
    const bytes = encodeChartSnapshot({
      id: "radar", name: entry.label, color: node.color!,
      chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options, ...overrides } } },
      designSize: [node.boxSize!.x, node.boxSize!.y],
    })
    return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  }
  const chart = encode({})
  const style = chart.style()!
  assert.equal(chart.layout(), ChartLayout.Radar)
  assert.equal(style.radarGridStyle(), LineStyle.Dashed)
  assert.equal(style.legendMarker(), LegendMarker.Rect)
  assert.equal(style.showY(), false)
  assert.equal(style.categoryOptions()?.tooltipTitle(), false)
  assert.equal(style.categoryOptions()?.tooltipIcon(), true)
  assert.equal(style.radarAreaColors(0), 0x1087e44d)
  assert.equal(style.radarAreaColors(1), 0x47c5ee4d)

  const configured = encode({
    radarAngleDisplay: false, radarRadiusDisplay: true, radarRadiusLine: true,
    radarRadiusTicks: true, radarRadiusLabel: true, tooltipShowIcon: false, tooltipShowTitle: true,
  }).style()!
  assert.equal(configured.showXLabel(), false)
  assert.equal(configured.showY(), true)
  assert.equal(configured.showYLine(), true)
  assert.equal(configured.showYTicks(), true)
  assert.equal(configured.showYLabel(), true)
  assert.equal(configured.categoryOptions()?.tooltipIcon(), false)
  assert.equal(configured.categoryOptions()?.tooltipTitle(), true)
})
