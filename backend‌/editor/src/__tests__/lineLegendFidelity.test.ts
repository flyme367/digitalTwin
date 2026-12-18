import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot, LegendMarker } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("straight line presets encode the reference legend size and preserve custom sizes", () => {
  for (const [name, marker] of [
    ["基础折线图", LegendMarker.LineSquareEmpty],
    ["基础折线图2", LegendMarker.LineSquareEmpty],
    ["基础折线图3", LegendMarker.LineCircle],
  ] as const) {
    const entry = chartCatalog.find(item => item.label === name)!
    const node = chartPaletteNode(entry)
    const options = node.data!.chart as Record<string, unknown>
    for (const size of [18, 30]) {
      const chart = size === 18 ? options : { ...options, legendMarkerSize: size }
      const bytes = encodeChartSnapshot({
        id: name, name, color: node.color!,
        chart: { kind: entry.kind, data: { ...node.data!, chart } },
        designSize: [node.boxSize!.x, node.boxSize!.y],
      })
      const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
      assert.equal(snapshot.layout(), ChartLayout.Line)
      assert.equal(snapshot.style()?.smooth(), false)
      assert.equal(snapshot.style()?.legendMarker(), marker)
      assert.equal(snapshot.style()?.legendMarkerSize(), size)
    }
  }
})

test("straight area presets encode the reference legend size and preserve custom sizes", () => {
  for (const [name, marker] of [
    ["基础折线面积图", LegendMarker.LineSquareEmpty],
    ["基础折线面积图2", LegendMarker.LineCircle],
    ["基础折线面积图3", LegendMarker.LineSquareEmpty],
  ] as const) {
    const entry = chartCatalog.find(item => item.label === name)!
    const node = chartPaletteNode(entry)
    const options = node.data!.chart as Record<string, unknown>
    for (const size of [18, 30]) {
      const chart = size === 18 ? options : { ...options, legendMarkerSize: size }
      const bytes = encodeChartSnapshot({
        id: name, name, color: node.color!,
        chart: { kind: entry.kind, data: { ...node.data!, chart } },
        designSize: [node.boxSize!.x, node.boxSize!.y],
      })
      const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
      assert.equal(snapshot.layout(), ChartLayout.Area)
      assert.equal(snapshot.style()?.smooth(), false)
      assert.equal(snapshot.style()?.legendMarker(), marker)
      assert.equal(snapshot.style()?.legendMarkerSize(), size)
    }
  }
})
