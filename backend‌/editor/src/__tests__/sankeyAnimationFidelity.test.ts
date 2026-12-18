import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("Sankey snapshots enable the reference entrance by default and honor an explicit opt-out", () => {
  const entry = chartCatalog.find(item => item.label === "基础桑基图")!
  const node = chartPaletteNode(entry)
  const options = node.data!.chart as Record<string, unknown>
  for (const [setting, expected] of [[undefined, true], [false, false], [true, true]] as const) {
    const bytes = encodeChartSnapshot({
      id: "sankey", name: entry.label, color: node.color!,
      chart: { kind: entry.kind, data: {
        ...node.data!, chart: { ...options, playAnimation: setting },
      } },
    })
    assert.equal(ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!.animate(), expected)
  }
})
