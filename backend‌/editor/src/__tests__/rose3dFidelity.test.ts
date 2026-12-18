import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartFont, ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { kitWidgetToChartState } from "../kits/chartAdapter"
import { chartCatalog, chartPaletteNode, chartSettingKeys } from "../vendor/data-wind/data/chartCatalog"

test("3D rose keeps the reference name, value and leader styles independent through FlatBuffers", () => {
  const entry = chartCatalog.find(item => item.label === "基础3D玫瑰图")!
  const node = chartPaletteNode(entry)
  const options = node.data!.chart as Record<string, unknown>
  const settings = chartSettingKeys(entry.kind, options)
  assert.ok(settings.has("pie3dLabelNameFontSize"))
  assert.ok(settings.has("pie3dLabelNameFontFamily"))
  assert.ok(settings.has("pie3dLabelNameColor"))
  const encode = (overrides: Record<string, unknown>) => {
    const bytes = encodeChartSnapshot({
      id: "rose3d", name: entry.label, color: node.color!,
      chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options, ...overrides } } },
      designSize: [node.boxSize!.x, node.boxSize!.y],
    })
    return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  }
  const chart = encode({})
  const style = chart.style()!
  assert.equal(chart.layout(), ChartLayout.Rose3d)
  assert.equal(style.pie3dLabelNameSize(), 12)
  assert.equal(style.labelFontSize(), 16)
  assert.equal(style.labelColor(), 0xa9b1c9ff)
  assert.equal(style.pie3dLabelLineWidth(), 2)
  assert.equal(style.pie3dLabelLine2(), 50)
  assert.equal(style.labelOffsetY(), 10)

  const configured = encode({
    pie3dLabelNameFontSize: 23, pie3dLabelNameColor: "#ff0000", pie3dLabelNameFontFamily: "monospace",
    pie3dLabelFontSize: 18, pie3dLabelColor: "#abcdef",
  }).style()!
  assert.equal(configured.pie3dLabelNameSize(), 23)
  assert.equal(configured.pie3dLabelNameColor(), 0xff0000ff)
  assert.equal(configured.pie3dLabelNameFont(), ChartFont.Monospace)
  assert.equal(configured.labelFontSize(), 18)
  assert.equal(configured.labelColor(), 0xabcdefff)
})

test("3D pie, donut and rose ring retain their reference leader defaults", () => {
  for (const [name, first, second] of [
    ["基础3D饼状图", 10, 50],
    ["基础3D环形图", 10, 50],
    ["基础3D玫瑰环图", 45, 90],
  ] as const) {
    const entry = chartCatalog.find(item => item.label === name)!
    const node = chartPaletteNode(entry)
    const bytes = encodeChartSnapshot({
      id: name, name, color: node.color!,
      chart: { kind: entry.kind, data: node.data! },
      designSize: [node.boxSize!.x, node.boxSize!.y],
    })
    const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
    assert.equal(style.pie3dLabelNameSize(), 12)
    if (name === "基础3D饼状图") {
      assert.equal(style.pie3dLabelNameColor(), 0xa9b1c9ff)
    }
    if (name === "基础3D饼状图" || name === "基础3D环形图") {
      assert.equal(style.labelSpacing(), 10)
      assert.ok(chartSettingKeys(entry.kind, node.data!.chart as Record<string, unknown>).has("labelSpacing"))
    }
    assert.equal(style.pie3dLabelLineWidth(), 2)
    assert.equal(style.pie3dLabelLine1(), first)
    assert.equal(style.pie3dLabelLine2(), second)
    assert.equal(style.labelOffsetY(), 10)
  }
})

test("kit 3D donut preserves zero center distance and label-to-shape spacing", () => {
  const chart = kitWidgetToChartState({
    type: "widget.echarts.donut3",
    options: { "label-center-distance": 0, "label-shape-spacing": 23 },
  })
  assert.ok(chart)
  const bytes = encodeChartSnapshot({ id: "kit-donut3", name: "Donut", color: "#1087e4", chart })
  const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
  assert.equal(style.pie3dCenterDist(), 0)
  assert.equal(style.labelSpacing(), 23)
})

test("kit 3D pie retains the reference label-to-shape spacing", () => {
  const chart = kitWidgetToChartState({
    type: "widget.echarts.pie3",
    options: { "label-shape-spacing": 23 },
  })
  assert.ok(chart)
  const bytes = encodeChartSnapshot({ id: "kit-pie3", name: "Pie", color: "#1087e4", chart })
  const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
  assert.equal(style.labelSpacing(), 23)
})

test("kit 3D labels preserve separate name/value fonts and reference alignment keys", () => {
  const chart = kitWidgetToChartState({
    type: "widget.echarts.rose3",
    options: {
      label: true,
      "label-font": { size: 12, color: "#ff0000", family: "monospace" },
      "label-value-font": { size: 16, color: "#a9b1c9" },
      "label-algin-auto": true,
      "label-algin-auto-apply-line": true,
      "label-algin-auto-vertical-distance": 7,
      "label-algin-auto-horizontal-distance": 9,
    },
  })
  assert.ok(chart)
  const bytes = encodeChartSnapshot({ id: "kit-rose3", name: "Rose", color: "#1087e4", chart })
  const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
  assert.equal(style.pie3dLabelNameSize(), 12)
  assert.equal(style.pie3dLabelNameColor(), 0xff0000ff)
  assert.equal(style.pie3dLabelNameFont(), ChartFont.Monospace)
  assert.equal(style.labelFont(), ChartFont.Proportional)
  assert.equal(style.labelFontSize(), 16)
  assert.equal(style.labelColor(), 0xa9b1c9ff)
  assert.equal(style.pie3dLabelAutoAlign(), true)
  assert.equal(style.pie3dLabelAutoLine(), true)
  assert.equal(style.pie3dLabelAutoVerticalDistance(), 7)
  assert.equal(style.pie3dLabelAutoHorizontalDistance(), 9)
})
