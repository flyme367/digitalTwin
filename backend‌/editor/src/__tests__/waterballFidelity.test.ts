import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot, WaterShape } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { kitWidgetToChartState } from "../kits/chartAdapter"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"
import { DEFAULT_WATER_SHAPE_PATH } from "../vendor/data-wind/data/waterballShape"
import { kitSections } from "../components/inspector/chartKitSections"
import { SHAPE_GROUPS } from "../components/inspector/chartConfigSchema"

test("waterball rectangle reaches the renderer through FlatBuffers", () => {
  const entry = chartCatalog.find(item => item.label === "基础水球图")!
  const node = chartPaletteNode(entry)
  const options = node.data!.chart as Record<string, unknown>
  const encode = (shape: string) => {
    const bytes = encodeChartSnapshot({
      id: "waterball", name: entry.label, color: node.color!,
      chart: { kind: entry.kind, data: { ...node.data!, chart: { ...options, waterShape: shape } } },
      designSize: [node.boxSize!.x, node.boxSize!.y],
    })
    return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  }
  assert.equal(encode("circle").style()!.waterRect(), false)
  const rectangular = encode("rect")
  assert.equal(rectangular.layout(), ChartLayout.Waterball)
  assert.equal(rectangular.style()!.waterRect(), true)
})

test("kit waterball forwards its rectangle selection", () => {
  const chart = kitWidgetToChartState({
    type: "widget.echarts.liquid",
    options: { "liquid-shape": "rect" },
  })
  assert.ok(chart)
  const bytes = encodeChartSnapshot({ id: "kit-water", name: "Water", color: "#1087e4", chart })
  assert.equal(ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!.waterRect(), true)
})

test("kit waterball forwards numeric labels and decimal padding", () => {
  const chart = kitWidgetToChartState({
    type: "widget.echarts.liquid",
    options: { "label-data-type": "normal", "label-decimal-places": 2, "label-complete-zero": true },
  })
  assert.ok(chart)
  const bytes = encodeChartSnapshot({ id: "kit-water", name: "Water", color: "#1087e4", chart })
  const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
  assert.equal(style.waterLabelNumber(), true)
  assert.equal(style.precision(), 2)
  assert.equal(style.labelPadZeros(), true)
})

test("kit waterball forwards its background and border", () => {
  const chart = kitWidgetToChartState({
    type: "widget.echarts.liquid",
    options: {
      "liquid-background-color": "#ff0000", "liquid-border-color": "#00ff00",
      "liquid-border-width": 10,
    },
  })
  assert.ok(chart)
  const bytes = encodeChartSnapshot({ id: "kit-water", name: "Water", color: "#1087e4", chart })
  const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
  assert.equal(style.waterBackgroundColor(), 0xff0000ff)
  assert.equal(style.waterBorderColor(), 0x00ff00ff)
  assert.equal(style.waterBorderWidth(), 10)
})

test("waterball built-in shapes survive kit mapping and FlatBuffers", () => {
  for (const [shape, expected] of [
    ["circle", WaterShape.Circle], ["rect", WaterShape.Rectangle],
    ["roundRect", WaterShape.RoundRect], ["triangle", WaterShape.Triangle],
    ["diamond", WaterShape.Diamond], ["container", WaterShape.Container],
    ["pin", WaterShape.Pin], ["arrow", WaterShape.Arrow], ["custom", WaterShape.Custom],
  ] as const) {
    const chart = kitWidgetToChartState({ type: "widget.echarts.liquid", options: { "liquid-shape": shape } })
    assert.ok(chart)
    const bytes = encodeChartSnapshot({ id: shape, name: "Water", color: "#1087e4", chart })
    assert.equal(ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!.waterShape(), expected)
  }
})

test("waterball custom SVG path survives kit mapping and FlatBuffers", () => {
  for (const path of ["path://M0 0 L10 0 L10 10 Z", undefined]) {
    const chart = kitWidgetToChartState({
      type: "widget.echarts.liquid",
      options: { "liquid-shape": "custom", ...(path === undefined ? {} : { "liquid-shape-custom": path }) },
    })
    assert.ok(chart)
    const bytes = encodeChartSnapshot({ id: "custom-water", name: "Water", color: "#1087e4", chart })
    const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
    assert.equal(style.waterShape(), WaterShape.Custom)
    assert.equal(style.svgPathD(), path ?? DEFAULT_WATER_SHAPE_PATH)
  }
})

test("both waterball inspectors expose custom paths as text only for the custom shape", () => {
  const kit = kitSections("waterball", "")!.find(section => section.id === "shape")!
  const kitField = kit.tabs!.flatMap(tab => tab.groups.flatMap(group => group.fields))
    .find(field => field.key === "waterShapeCustom")!
  const genericField = SHAPE_GROUPS.flatMap(group => group.fields)
    .find(field => field.key === "waterShapeCustom")!
  for (const field of [kitField, genericField]) {
    assert.equal(field.control.kind, "text")
    assert.equal(field.fallback, DEFAULT_WATER_SHAPE_PATH)
    assert.equal(field.when!({ waterShape: "custom" }), true)
    assert.equal(field.when!({ waterShape: "circle" }), false)
  }
})
