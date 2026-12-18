import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { kitSections } from "../components/inspector/chartKitSections"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

const entry = chartCatalog.find(item => item.label === "基础日历热力图")!
const node = chartPaletteNode(entry)
const defaults = node.data!.chart as Record<string, unknown>

function snapshotFor(overrides: Record<string, unknown>) {
  const bytes = encodeChartSnapshot({
    id: "calendar", name: entry.label, color: node.color!,
    chart: { kind: entry.kind, data: { ...node.data!, chart: { ...defaults, ...overrides } } },
  })
  return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
}

const styleFor = (overrides: Record<string, unknown>) => snapshotFor(overrides).style()!

test("calendar ranges and month separators pass through DTCH", () => {
  const initial = styleFor({})
  assert.equal(initial.calendarStart(), "")
  assert.equal(initial.calendarEnd(), "")
  assert.equal(initial.calendarShowYear(), true)
  assert.equal(initial.calendarSeparatorColor(), 0x444854ff)
  assert.equal(initial.calendarSeparatorWidth(), 1)

  const custom = styleFor({
    calendarCustomRange: true, calendarStart: "2022-04-01", calendarEnd: "2022-06-30",
    calendarSeparatorColor: "#ff0000", calendarSeparatorWidth: 5,
  })
  assert.equal(custom.calendarStart(), "2022-04-01")
  assert.equal(custom.calendarEnd(), "2022-06-30")
  assert.equal(custom.calendarSeparatorColor(), 0xff0000ff)
  assert.equal(custom.calendarSeparatorWidth(), 5)

  const dataRange = styleFor({ calendarCustomRange: false, calendarShowYear: false })
  assert.equal(dataRange.calendarStart(), "")
  assert.equal(dataRange.calendarEnd(), "")
  assert.equal(dataRange.calendarShowYear(), false)
})

test("calendar cell borders and month separators are independent", () => {
  const style = styleFor({ polarHeatmapBorderColor: "#ff0000", polarHeatmapBorderWidth: 3 })
  assert.equal(style.cellBorderColor(), 0xff0000ff)
  assert.equal(style.cellBorderWidth(), 3)
  assert.equal(style.calendarSeparatorColor(), 0x444854ff)
  assert.equal(style.calendarSeparatorWidth(), 1)
})

test("calendar color scale uses the edited heatmap stops", () => {
  const snapshot = snapshotFor({ heatmapColors: ["#ff0000", "#00ff00"], polarHeatmapPalette: ["#0000ff"] })
  assert.equal(snapshot.paletteLength(), 2)
  assert.equal(snapshot.palette(0), 0xff0000ff)
  assert.equal(snapshot.palette(1), 0x00ff00ff)
})

test("calendar controls expose the reference range and separator settings", () => {
  const sections = kitSections("heatmap", "calendarHeatmap")!
  const basic = sections.find(section => section.id === "basic-settings")!.groups!.flatMap(group => group.fields)
  assert.deepEqual(basic.map(field => field.label), ["自定义时间范围", "开始时间", "结束时间", "显示整年"])
  assert.equal(basic.find(field => field.key === "calendarStart")!.when!({ calendarCustomRange: false }), false)
  assert.equal(basic.find(field => field.key === "calendarStart")!.when!({ calendarCustomRange: true }), true)
  const separator = sections.find(section => section.id === "calendar-separator")!.groups!.flatMap(group => group.fields)
  assert.deepEqual(separator.map(field => field.label), ["分隔线颜色", "分割线宽度"])
})
