import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartFont, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot, type ChartState } from "../charts/wire"
import { kitSections } from "../components/inspector/chartKitSections"
import { resolveLayerChartState } from "../lib/dataEngine"
import type { EditableLayer } from "../lib/editorTypes"
import { chartCatalog, chartPaletteNode, chartSettingKeys } from "../vendor/data-wind/data/chartCatalog"
import { columnTextFontFamilyOption } from "../vendor/data-wind/data/columnChart"

test("sunburst editor settings and binary labels keep names, totals and source fields", () => {
  const entry = chartCatalog.find(item => item.label === "旭日图")!
  const preset = chartPaletteNode(entry)
  const presetData = preset.data
  assert.ok(presetData)
  const chart: ChartState = { kind: entry.kind, data: {
    ...presetData,
    chart: { ...presetData.chart as Record<string, unknown>, labelFontFamily: "Noto Sans CJK SC",
      sunburstLabelTemplate: "{:name}={:value} / {:owner} / {:missing}", sunburstMinLabelAngle: 90 },
    chartInput: { columns: { id: "key", parent: "up", name: "title", value: "amount", children: "" } },
    rows: [{ key: "root", up: "", title: "Root", owner: "Team" },
      { key: "first", up: "root", title: "First", amount: 2, owner: "Alice" },
      { key: "second", up: "root", title: "Second", amount: 3 }],
  } }
  const layer: EditableLayer = { id: "sunburst", name: entry.label, center: [0, 0, 0], size: [400, 1, 240],
    color: [0.06, 0.53, 0.89], category: "chart", chart }
  const resolved = resolveLayerChartState(layer)
  const bytes = encodeChartSnapshot({ id: layer.id, name: entry.label, color: "#1087e4",
    chart: resolved.chartState, linked: resolved.linked })
  const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).unpack()
  assert.equal(snapshot.style?.sunburstMinLabelAngle, 90)
  assert.equal(snapshot.style?.labelFont, ChartFont.Cjk)
  assert.equal(snapshot.rows[0]?.label, "Root")
  assert.equal(snapshot.rows[0]?.renderLabel, "Root=5 / Team / ")
  assert.deepEqual(snapshot.rows[0]?.children.map(child => [child.label, child.renderLabel, child.sourceIndices[0]]),
    [["First", "First=2 / Alice / ", 1], ["Second", "Second=3 /  / ", 2]])

  const empty = encodeChartSnapshot({ id: layer.id, name: entry.label, color: "#1087e4", chart: {
    ...resolved.chartState, data: { ...resolved.chartState.data,
      chart: { ...resolved.chartState.data.chart as Record<string, unknown>, sunburstLabelTemplate: "" } },
  }, linked: resolved.linked })
  assert.equal(ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(empty)).unpack().rows[0]?.renderLabel, "")

  const sections = kitSections(entry.kind, "sunburst", chart.data.chart as Record<string, unknown>)!
  const fields = sections.find(section => section.id === "labels")!.groups!.flatMap(group => group.fields)
  assert.deepEqual(fields.map(field => field.key), ["labelFontFamily", "labelColor", "sunburstLabelTemplate",
    "sunburstLabelRotate", "sunburstMinLabelAngle"])
  const keys = chartSettingKeys(entry.kind, chart.data.chart as Record<string, unknown>)
  for (const field of fields) assert.ok(keys.has(field.key), `${field.key} should be visible`)

  assert.equal(columnTextFontFamilyOption("Noto Sans CJK SC"), "board-cjk")
  assert.equal(columnTextFontFamilyOption("Courier New"), "monospace")
})
