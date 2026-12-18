import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot, type ChartState } from "../charts/wire"
import { getChartFieldSchema } from "../lib/dataEngine"
import type { EditableLayer } from "../lib/editorTypes"
import { kitSections } from "../components/inspector/chartKitSections"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"
import { chartInputSchema } from "../vendor/data-wind/data/chartInput"
import { widgetNode } from "../vendor/data-wind/data/editor"

test("reference path animation uses a data-free square SVG and the observed motion settings", () => {
  const preset = chartCatalog.find(entry => entry.label === "路径动画")!
  const node = chartPaletteNode(preset)
  const chart: ChartState = { kind: preset.kind, data: node.data! }
  const options = chart.data.chart as Record<string, unknown>
  const layer: EditableLayer = {
    id: "path", name: preset.label, center: [0, 0, 0], size: [156, 1, 166],
    color: [0, 0.63, 1], category: "chart", chart,
  }
  assert.deepEqual([node.boxSize?.x, node.boxSize?.y], [156, 166])
  assert.deepEqual(getChartFieldSchema(layer).slots, [])
  assert.deepEqual(chartInputSchema({ ...widgetNode(preset.kind), data: chart.data }).fields, [])
  const bytes = encodeChartSnapshot({ id: "path", name: preset.label, color: "#00a1ff", chart,
    designSize: [156, 166] })
  const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  const style = snapshot.style()!
  assert.equal(snapshot.layout(), ChartLayout.PathAnimation)
  assert.equal(snapshot.rowsLength(), 0)
  assert.equal(style.pathSvgViewbox(), true)
  assert.equal(style.svgPathD(), "M125,125 L375,125 L375,375 L125,375 Z")
  assert.equal(style.pathLineColor(), 0x00a1ffff)
  assert.equal(style.pathLineWidth(), 3)
  assert.equal(style.pathMarkerColor(), 0xfffcd3ff)
  assert.equal(style.pathTrailWidth(), 7)
  assert.equal(style.pathTrailLength(), 60)
  assert.equal(style.duration(), 5)
  assert.equal(style.pathLoop(), true)
  const sections = kitSections(preset.kind, "pathAnimation", options)!
  assert.deepEqual(sections.map(section => section.title).slice(0, 4),
    ["基本设置", "路径设置", "图形设置", "展示设置"])
})

test("circle paths and square markers use the same binary protocol", () => {
  const preset = chartCatalog.find(entry => entry.label === "路径动画")!
  const node = chartPaletteNode(preset)
  const chart: ChartState = { kind: preset.kind, data: { ...node.data,
    chart: { ...node.data?.chart as Record<string, unknown>, pathShape: "circle", pathMarker: "square" },
  } }
  const bytes = encodeChartSnapshot({ id: "circle", name: preset.label, color: "#00a1ff", chart })
  const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
  assert.match(style.svgPathD()!, /^M125 250 A125 125/)
  assert.equal(style.pathMarkerSquare(), true)
  assert.equal(style.pathTrail(), false)
})

test("older coordinate-based path animations keep their data fields", () => {
  const chart: ChartState = { kind: "line", data: { rows: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
    chart: { variant: "pathAnimation", pathMarker: "trail" } } }
  const layer = { id: "legacy", name: "旧路径", center: [0, 0, 0], size: [156, 1, 166],
    color: [0, 0.63, 1], category: "chart", chart } as EditableLayer
  assert.deepEqual(getChartFieldSchema(layer).slots.map(slot => slot.key), ["x", "y", "name"])
  const bytes = encodeChartSnapshot({ id: "legacy", name: "旧路径", color: "#00a1ff", chart })
  const style = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
  assert.equal(style.pathSvgViewbox(), false)
})
