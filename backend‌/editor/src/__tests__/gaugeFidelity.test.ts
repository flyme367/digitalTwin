import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode, chartSettingKeys } from "../vendor/data-wind/data/chartCatalog"

test("gauge snapshots omit the reference's unsupported tooltip, including legacy settings", () => {
  const entry = chartCatalog.find(item => item.label === "基础仪表盘")!
  const node = chartPaletteNode(entry)
  const options = node.data!.chart as Record<string, unknown>
  assert.equal(options.showTooltip, false)
  assert.equal(chartSettingKeys(entry.kind, options).has("showTooltip"), false)

  for (const showTooltip of [false, true]) {
    const bytes = encodeChartSnapshot({
      id: "gauge", name: entry.label, color: node.color!,
      chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options, showTooltip } } },
      designSize: [node.boxSize!.x, node.boxSize!.y],
    })
    const chart = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
    assert.equal(chart.layout(), ChartLayout.Gauge)
    assert.equal(chart.style()?.tooltip(), false)
  }

  const progress = chartCatalog.find(item => item.label === "基础百分比图")!
  const progressOptions = chartPaletteNode(progress).data!.chart as Record<string, unknown>
  assert.equal(chartSettingKeys(progress.kind, progressOptions).has("showTooltip"), true)
})

test("gauge tick count follows the selected range without overwriting color sections", () => {
  const entry = chartCatalog.find(item => item.label === "基础仪表盘")!
  const node = chartPaletteNode(entry)
  const options = node.data!.chart as Record<string, unknown>
  assert.equal(options.gaugeTickCount, 10)

  const step = (patch: Record<string, unknown>) => {
    const bytes = encodeChartSnapshot({
      id: "gauge", name: entry.label, color: node.color!,
      chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options, ...patch } } },
      designSize: [node.boxSize!.x, node.boxSize!.y],
    })
    return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!.gaugeScaleStep()
  }
  assert.equal(step({ gaugeMax: 100 }), 10)
  assert.equal(step({ gaugeMax: 100, gaugeTickCount: 5 }), 20)
  assert.equal(step({ gaugeMin: -20, gaugeMax: 80, gaugeTickCount: 5 }), 20)
  assert.equal(step({ gaugeMax: 100, gaugeTickCount: undefined, gaugeScaleSections: 5 }), 20)
  assert.equal(step({ gaugeMax: 100, gaugeTickCount: undefined, gaugeScaleStep: 5 }), 5)
  assert.equal(step({ gaugeMax: 100, gaugeTickCount: 10, gaugeScaleSections: [{ color: "#1084df" }] }), 10)
  assert.equal(step({ gaugeMax: 1_000_000, gaugeTickCount: 5 }), 200_000)
})
