import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { kitSections } from "../components/inspector/chartKitSections"
import { chartCatalog, chartPaletteNode, chartSettingKeys } from "../vendor/data-wind/data/chartCatalog"

const entry = chartCatalog.find(item => item.label === "基础甘特图")!
const node = chartPaletteNode(entry)
const defaults = node.data!.chart as Record<string, unknown>

function styleFor(overrides: Record<string, unknown>) {
  const bytes = encodeChartSnapshot({
    id: "gantt", name: entry.label, color: node.color!,
    chart: { kind: entry.kind, data: { ...node.data!, chart: { ...defaults, ...overrides } } },
  })
  return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
}

test("Gantt widths distinguish automatic, custom zero, and legacy values in DTCH", () => {
  const automatic = styleFor({ ganttWidthMode: "auto", ganttHeight: 100 })
  assert.equal(automatic.ganttHeight(), 0)
  assert.equal(automatic.ganttCustomHeight(), false)
  for (const width of [0, 20, 100]) {
    const custom = styleFor({ ganttWidthMode: "custom", ganttHeight: width })
    assert.equal(custom.ganttCustomHeight(), true)
    assert.equal(custom.ganttHeight(), width)
  }
  const legacy = styleFor({ ganttHeight: 20 })
  assert.equal(legacy.ganttCustomHeight(), false)
  assert.equal(legacy.ganttHeight(), 20)
})

test("Gantt width menu offers automatic and custom modes", () => {
  const fields = kitSections(entry.kind, "gantt", defaults)!
    .find(section => section.id === "basic-settings")!.groups!.flatMap(group => group.fields)
  const mode = fields.find(field => field.key === "ganttWidthMode")!
  const width = fields.find(field => field.key === "ganttHeight")!
  assert.equal(mode.control.kind, "select")
  assert.equal(width.when!({ ganttWidthMode: "auto", ganttHeight: 100 }), false)
  assert.equal(width.when!({ ganttWidthMode: "custom", ganttHeight: 0 }), true)
  assert.equal(width.when!({ ganttHeight: 20 }), true)
  assert.ok(chartSettingKeys(entry.kind, defaults).has("ganttWidthMode"))
})
