import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot } from "../charts/protocol/chart"
import { AxisValueFormat } from "../charts/protocol/axis-value-format"
import { encodeChartSnapshot, type ChartState } from "../charts/wire"
import { kitSections } from "../components/inspector/chartKitSections"
import { getChartFieldSchema } from "../lib/dataEngine"
import type { EditableLayer } from "../lib/editorTypes"
import { CanvasDocumentSnapshot } from "../lib/generated/canvas-document/canvas_document"
import { compilePublishedProjectBytes, decodePublishedProject } from "../lib/publishedProject"
import { chartInputSchema } from "../vendor/data-wind/data/chartInput"
import { widgetNode } from "../vendor/data-wind/data/editor"
import { otherSyncedPresets } from "../vendor/data-wind/data/otherSyncedPresets"

test("reference pizza binds only categories and transmits missing values", () => {
  const preset = otherSyncedPresets.pizza
  const chart: ChartState = {
    kind: preset.kind,
    data: { rows: preset.rows, chart: preset.chart, chartColumnNames: preset.columnNames },
  }
  const layer: EditableLayer = {
    id: "pizza", name: preset.label, center: [0, 0, 0], size: [466, 1, 290],
    color: [0.06, 0.53, 0.89], category: "chart", chart,
  }
  assert.deepEqual(getChartFieldSchema(layer).slots.map(slot => slot.key), ["name"])
  const node = { ...widgetNode(preset.kind), data: chart.data }
  assert.deepEqual(chartInputSchema(node).fields.map(([key]) => key), ["name"])
  const bytes = encodeChartSnapshot({ id: layer.id, name: layer.name ?? "", color: "#1087e4", chart })
  const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  assert.equal(snapshot.rowsLength(), 5)
  assert.equal(snapshot.rows(0)?.label(), "橘子")
  assert.ok(Number.isNaN(snapshot.rows(0)?.values(0)))
})

test("existing value-based pizzas retain their optional value field", () => {
  const layer = {
    id: "existing", name: "旧披萨图", center: [0, 0, 0], size: [466, 1, 290],
    color: [0.06, 0.53, 0.89], category: "chart",
    chart: { kind: "radar", data: { rows: [{ name: "A", value: 20 }], chart: { variant: "pizza" } } },
  } as EditableLayer
  assert.deepEqual(getChartFieldSchema(layer).slots.map(slot => slot.key), ["name", "value"])
})

test("pizza tooltip number settings are transmitted to the renderer", () => {
  const preset = otherSyncedPresets.pizza
  const images = new Map<string, string>()
  const bytes = encodeChartSnapshot({
    id: "pizza", name: preset.label, color: "#1087e4",
    chart: {
      kind: preset.kind,
      data: { rows: preset.rows, chart: { ...preset.chart,
        tooltipFormat: "percent", tooltipDecimals: 2, tooltipPadZeros: true, tooltipComma: true,
        tooltipShowTitle: true, tooltipTitleColor: "#123456", tooltipTitleSize: 19,
        tooltipBackgroundImage: "/resources/pizza-tooltip.png",
      } },
    },
  }, images)
  const tooltip = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!.categoryOptions()!
  assert.equal(tooltip.tooltipLeftFormat(), AxisValueFormat.Percent)
  assert.equal(tooltip.tooltipDecimals(), 2)
  assert.equal(tooltip.tooltipPadZeros(), true)
  assert.equal(tooltip.tooltipComma(), true)
  assert.equal(tooltip.tooltipTitle(), true)
  assert.equal(tooltip.tooltipTitleColor(), 0x123456ff)
  assert.equal(tooltip.tooltipTitleSize(), 19)
  assert.equal(tooltip.tooltipBackgroundImageKey(), "/resources/pizza-tooltip.png")
  assert.equal(images.get("/resources/pizza-tooltip.png"), "/resources/pizza-tooltip.png")
})

test("pizza tooltip inspector exposes the reference tabs and conditional title settings", () => {
  const tooltip = kitSections("radar", "pizza")!.find(section => section.id === "tooltip")!
  assert.deepEqual(tooltip.tabs!.map(tab => tab.title), ["基本样式", "数据格式", "文字样式"])
  assert.equal(tooltip.tabs![1].groups[0].title, "全局")
  assert.equal(tooltip.tabs![1].groups[0].collapsible, false)
  const fields = tooltip.tabs!.map(tab => tab.groups.flatMap(group => group.fields))
  assert.deepEqual(fields[0].map(field => field.key), [
    "tooltipBackground", "tooltipBackgroundImage", "tooltipBackgroundBlur", "tooltipPaddingX",
    "tooltipPaddingY", "tooltipRadius", "tooltipShowIcon",
  ])
  assert.deepEqual(fields[1].map(field => field.key), [
    "tooltipFormat", "tooltipComma", "tooltipDecimals", "tooltipPadZeros",
  ])
  assert.deepEqual(fields[2].map(field => field.key), [
    "tooltipNameColor", "tooltipNameSize", "tooltipTextColor", "tooltipFontSize",
    "tooltipShowTitle", "tooltipTitleColor", "tooltipTitleSize",
  ])
  for (const key of ["tooltipTitleColor", "tooltipTitleSize"]) {
    const field = fields[2].find(item => item.key === key)!
    assert.equal(field.when!({ tooltipShowTitle: false }), false)
    assert.equal(field.when!({ tooltipShowTitle: true }), true)
  }
})

test("uploaded pizza tooltip images use a registered short texture key", () => {
  const preset = otherSyncedPresets.pizza
  const image = `data:image/png;base64,${"a".repeat(800)}`
  const images = new Map<string, string>()
  const bytes = encodeChartSnapshot({
    id: "pizza", name: preset.label, color: "#1087e4",
    chart: { kind: preset.kind, data: { rows: preset.rows,
      chart: { ...preset.chart, tooltipBackgroundImage: image } } },
  }, images)
  const key = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
    .style()!.categoryOptions()!.tooltipBackgroundImageKey()!
  assert.match(key, /^chart-texture:\d+$/)
  assert.equal(images.get(key), image)
})

test("long pizza tooltip URLs use the same texture key for encoding and loading", () => {
  const preset = otherSyncedPresets.pizza
  const images = new Map<string, string>()
  const keys = ["first", "second"].map(suffix => {
    const image = `https://example.test/${"a".repeat(700)}-${suffix}.png`
    const bytes = encodeChartSnapshot({
      id: "pizza", name: preset.label, color: "#1087e4",
      chart: { kind: preset.kind, data: { rows: preset.rows,
        chart: { ...preset.chart, tooltipBackgroundImage: image } } },
    }, images)
    const key = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
      .style()!.categoryOptions()!.tooltipBackgroundImageKey()!
    assert.ok(key.length <= 512)
    assert.equal(images.get(key), image)
    return key
  })
  assert.notEqual(keys[0], keys[1])
})

test("published pizza keeps the tooltip image and its canvas texture reference", () => {
  const preset = otherSyncedPresets.pizza
  const image = `data:image/png;base64,${"a".repeat(800)}`
  const layer: EditableLayer = {
    id: "pizza", name: preset.label, center: [0, 0, 0], size: [4, 1, 3],
    color: [0.06, 0.53, 0.89], category: "chart",
    chart: { kind: preset.kind, data: { rows: preset.rows,
      chart: { ...preset.chart, tooltipBackgroundImage: image } } },
  }
  const scene = { view: "board" as const, cuboids: [layer] }
  const bytes = compilePublishedProjectBytes({
    id: "project", name: "测试", kind: "project", folderId: null, tags: [], templateId: null,
    scene, boards: [{ id: "board", name: "子看板1", scene }], draftRevision: null,
    publishedHash: null, createdAt: "", updatedAt: "", publishedSlug: null,
  })
  const published = decodePublishedProject(bytes.slice().buffer)
  const savedBoard = published.boards![0]
  const wire = published.wires!.get(savedBoard.id)!
  const document = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(wire.snapshot))
  const chartBytes = document.activeBoard()!.layers(0)!.chartSnapshotArray()!
  const key = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(chartBytes))
    .style()!.categoryOptions()!.tooltipBackgroundImageKey()!
  assert.match(key, /^chart-texture:\d+$/)
  assert.equal(wire.mediaUrls.get(key), image)
  const savedLayer = savedBoard.scene.cuboids![0] as EditableLayer
  const savedOptions = savedLayer.chart?.data?.chart as Record<string, unknown> | undefined
  assert.equal(savedOptions?.tooltipBackgroundImage, image)
})
