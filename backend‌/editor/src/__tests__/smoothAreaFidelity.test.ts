import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot, LegendMarker } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("smooth area presets retain the reference legend size and custom size", () => {
  for (const name of ["基础平滑面积图", "基础平滑面积图2", "基础平滑面积图3"]) {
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
      assert.equal(snapshot.style()?.smooth(), true)
      assert.equal(snapshot.style()?.legendMarker(), LegendMarker.LineCircle)
      assert.equal(snapshot.style()?.legendMarkerSize(), size)
    }
  }
})
