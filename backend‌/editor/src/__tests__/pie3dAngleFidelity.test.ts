import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { kitSections } from "../components/inspector/chartKitSections"
import { chartCatalog, chartPaletteNode, chartSettingKeys } from "../vendor/data-wind/data/chartCatalog"

test("3D pie variants expose the reference end-angle setting", () => {
  for (const kind of ["pie3d", "donut3d", "rose3d", "roseRing3d"] as const) {
    const fields = kitSections(kind, kind, {})!
      .find(section => section.id === "shape")!.groups!.flatMap(group => group.fields)
    const endAngle = fields.find(field => field.key === "pie3dEndAngle")
    assert.equal(endAngle?.label, "结束角度", kind)
    assert.equal(endAngle?.fallback, 630, kind)
    assert.equal(fields.some(field => field.key === "pie3dStartAngle"), false, kind)
    assert.ok(chartSettingKeys(kind, {}).has("pie3dEndAngle"), kind)
  }
})

test("3D pie preserves the start angle from existing projects", () => {
  const entry = chartCatalog.find(item => item.label === "基础3D饼状图")!
  const node = chartPaletteNode(entry)
  const options = node.data!.chart as Record<string, unknown>
  const bytes = encodeChartSnapshot({
    id: "legacy-angle",
    name: entry.label,
    color: node.color!,
    chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options, pie3dStartAngle: 180 } } },
  })
  assert.equal(ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!.startAngle(), 180)
})

test("3D pie variants keep a complete sector for the reference end-angle settings", () => {
  for (const name of ["基础3D饼状图", "基础3D环形图", "基础3D玫瑰图", "基础3D玫瑰环图"]) {
    const entry = chartCatalog.find(item => item.label === name)!
    const node = chartPaletteNode(entry)
    const options = node.data!.chart as Record<string, unknown>
    for (const angle of [0, 270, 450, 630]) {
      const bytes = encodeChartSnapshot({
        id: "angle",
        name: entry.label,
        color: node.color!,
        chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options, pie3dEndAngle: angle } } },
      })
      const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
      assert.equal(style.startAngle(), 270, name)
      assert.ok(Number.isNaN(style.endAngle()), `${name} end angle ${angle} must preserve the full circle`)
    }
  }
})

test("2D pie retains its end-angle configuration", () => {
  const entry = chartCatalog.find(item => item.label === "基础饼状图")!
  const node = chartPaletteNode(entry)
  const options = node.data!.chart as Record<string, unknown>
  const bytes = encodeChartSnapshot({
    id: "rose-angle",
    name: entry.label,
    color: node.color!,
    chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options, pieEndAngle: 180 } } },
  })
  assert.equal(ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!.endAngle(), 180)
})

test("3D pie shape controls follow the reference order and control types", () => {
  const common = ["内部描边宽度", "内部描边颜色", "结束角度", "抬起角度", "厚度", "抬起高度"]
  for (const [kind, extra] of [
    ["pie3d", []],
    ["donut3d", ["圆环占比"]],
    ["rose3d", []],
    ["roseRing3d", ["图形倍数", "环形比例"]],
  ] as const) {
    const sections = kitSections(kind, kind, {})!
    const fields = sections.find(section => section.id === "shape")!.groups!.flatMap(group => group.fields)
    assert.deepEqual(fields.map(field => field.label), [...common, ...extra], kind)
    assert.deepEqual(fields.find(field => field.key === "pie3dUpliftAngle")?.control,
      { kind: "slider", min: 10, max: 90, unit: "°", integer: true }, kind)
    const optimization = sections.find(section => section.id === "basic-settings")!.groups![0]!.fields[0]!
    assert.equal(optimization.label, "webGL优化", kind)
    assert.equal(optimization.key, "webglOptimize", kind)
    assert.equal(optimization.fallback, true, kind)
    assert.ok(chartSettingKeys(kind, {}).has("webglOptimize"), kind)
  }
})

test("3D pie legacy projects use the reference default border color", () => {
  const entry = chartCatalog.find(item => item.label === "基础3D饼状图")!
  const node = chartPaletteNode(entry)
  const { pie3dBorderColor: _color, ...legacy } = node.data!.chart as Record<string, unknown>
  const bytes = encodeChartSnapshot({
    id: "legacy-border", name: entry.label, color: node.color!,
    chart: { kind: entry.kind, data: { ...node.data!, chart: legacy } },
  })
  assert.equal(ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!.pieBorderColors(0), 0x5b8ff9ff)
})
