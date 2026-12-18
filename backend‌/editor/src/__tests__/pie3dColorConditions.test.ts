import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot, ColorConditionOp } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("3D pie variants send condition colors and row matches through FlatBuffers", () => {
  for (const [name, layout] of [
    ["基础3D饼状图", ChartLayout.Pie3d],
    ["基础3D环形图", ChartLayout.Donut3d],
    ["基础3D玫瑰图", ChartLayout.Rose3d],
    ["基础3D玫瑰环图", ChartLayout.RoseDonut3d],
  ] as const) {
    const entry = chartCatalog.find(item => item.label === name)!
    const node = chartPaletteNode(entry)
    const chartOptions = node.data!.chart as Record<string, unknown>
    const bytes = encodeChartSnapshot({
      id: name,
      name,
      color: node.color!,
      chart: {
        kind: entry.kind,
        data: { ...node.data!, chart: { ...chartOptions, colorConditions: [
          { series: 0, op: ">", value: 40, color: "#f02030" },
          { series: 0, matchedRows: [0, 2], color: "#10a0ff" },
        ] } },
      },
      designSize: [node.boxSize!.x, node.boxSize!.y],
    })
    const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
    const style = snapshot.style()!
    assert.equal(snapshot.layout(), layout)
    assert.equal(style.colorConditionsLength(), 2)
    const numericRule = style.colorConditions(0)!
    assert.equal(numericRule.op(), ColorConditionOp.Gt)
    assert.equal(numericRule.value(), 40)
    assert.equal(numericRule.color(), 0xf02030ff)
    const rowRule = style.colorConditions(1)!
    assert.equal(rowRule.color(), 0x10a0ffff)
    assert.deepEqual(Array.from(rowRule.matchedRowsArray()!), [0, 2])
  }
})
