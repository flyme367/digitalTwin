import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot, LineStyle } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("dual-axis presets encode the reference four-pixel dashed grid", () => {
  for (const name of ["基础堆叠双轴图", "基础分组双轴图", "反转分组双轴图"]) {
    const entry = chartCatalog.find(item => item.label === name)!
    const node = chartPaletteNode(entry)
    const bytes = encodeChartSnapshot({
      id: name,
      name,
      color: node.color ?? "#1087e4",
      chart: { kind: entry.kind, data: node.data! },
      designSize: [node.boxSize?.x ?? 466, node.boxSize?.y ?? 290],
    })
    const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
    assert.equal(style.gridStyleY(), LineStyle.Dashed, name)
    assert.equal(style.gridDashY(), 4, name)
  }
})
