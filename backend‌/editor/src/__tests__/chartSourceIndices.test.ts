import assert from "node:assert/strict"
import test from "node:test"
import { Builder, ByteBuffer } from "flatbuffers"

import { ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot, type ChartState } from "../charts/wire"
import { resolveLayerChartState } from "../lib/dataEngine"
import type { EditableLayer } from "../lib/editorTypes"
import { CanvasEventSnapshot, EventKind } from "../lib/generated/canvas-event/canvas_event"
import { TwinCanvasHost } from "../lib/twinRenderer"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

function snapshot(chart: ChartState, name: string, linked?: number[]) {
  const bytes = encodeChartSnapshot({ id: name, name, color: "#1087e4", chart, linked })
  return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).unpack()
}

function resolve(chart: ChartState, name: string, options?: Parameters<typeof resolveLayerChartState>[1]) {
  const layer: EditableLayer = { id: name, name, center: [0, 0, 0], size: [400, 1, 240],
    color: [0.06, 0.53, 0.89], category: "chart", chart }
  return resolveLayerChartState(layer, options)
}

test("sorted grouped columns retain the original row for each series", () => {
  const entry = chartCatalog.find(item => item.label === "基础分组柱状图2")!
  const node = chartPaletteNode(entry)
  const chart: ChartState = { kind: entry.kind, data: {
    ...node.data,
    chartFields: { category: "city", values: ["amount"], series: "kind" },
    chartInputSort: "desc",
    rows: [
      { city: "A", kind: "one", amount: 5 },
      { city: "B", kind: "two", amount: 30 },
      { city: "B", kind: "one", amount: 20 },
      { city: "A", kind: "two", amount: 8 },
    ],
  } }
  const rows = snapshot(chart, entry.label).rows
  assert.deepEqual(rows.map(row => [row.label, row.sourceIndices]), [["B", [2, 1]], ["A", [0, 3]]])
})

test("column sorting honors the configured chart input field and legacy sort settings", () => {
  for (const name of [
    "基础分组柱状图2", "基础堆叠柱状图2", "基础百分比堆叠柱状图",
    "基础区间柱状图", "基础堆叠条形图3", "基础百分比堆叠条形图",
  ]) {
    const entry = chartCatalog.find(item => item.label === name)!
    const node = chartPaletteNode(entry)
    const data = {
      ...node.data,
      chartFields: { category: "city", values: ["first", "second"], series: "" },
      chartInputSort: "desc",
      chartInputSortBy: "value2",
      tBarSort: undefined,
      tBarSortBy: undefined,
      rows: [
        { city: "A", first: 100, second: 5 },
        { city: "B", first: 20, second: 30 },
        { city: "C", first: 50, second: 15 },
      ],
    }
    const sorted = snapshot({ kind: entry.kind, data }, entry.label).rows
    assert.deepEqual(sorted.map(row => [row.label, row.sourceIndices[0]]), [["B", 1], ["C", 2], ["A", 0]], name)

    const emptyLegacy = snapshot({ kind: entry.kind, data: { ...data, tBarSortBy: "" } }, entry.label).rows
    assert.deepEqual(emptyLegacy.map(row => row.label), ["B", "C", "A"], name)

    const legacy = snapshot({ kind: entry.kind, data: { ...data, tBarSort: "asc", tBarSortBy: "name" } }, entry.label).rows
    assert.deepEqual(legacy.map(row => row.label), ["A", "B", "C"], name)
  }
})

test("flat sunburst trees retain each node's original row index", () => {
  const chart: ChartState = { kind: "pieBasic", data: {
    chart: { variant: "sunburst" },
    chartInput: { columns: { id: "key", parent: "up", name: "title", value: "amount", children: "" } },
    rows: [
      { key: "b", up: "", title: "B" },
      { key: "ac", up: "a", title: "A child", amount: 2 },
      { key: "a", up: "", title: "A" },
      { key: "bc", up: "b", title: "B child", amount: 3 },
    ],
  } }
  const rows = snapshot(chart, "sunburst").rows
  assert.deepEqual(rows.map(row => [row.label, row.sourceIndices[0]]), [["B", 0], ["A", 2]])
  assert.deepEqual(rows.map(row => [row.children[0]?.label, row.children[0]?.sourceIndices[0]]),
    [["B child", 3], ["A child", 1]])
})

test("chart resolution keeps source indices aligned through filtering and sorting", () => {
  const chart: ChartState = { kind: "barGrouped", data: {
    chart: { seriesCount: 2 }, chartFields: { category: "name", values: ["value", "value2"] },
    chartInputSort: "desc", chartInputSortBy: "value2",
    dataFilter: { enabled: true, mode: "limit", startRow: 2, limitCount: 3 },
    rows: [
      { name: "A", value: 100, value2: 5 }, { name: "B", value: 20, value2: 30 },
      { name: "C", value: 50, value2: 15 }, { name: "D", value: 70, value2: 40 },
    ],
  } }
  const result = resolve(chart, "grouped")
  assert.deepEqual(result.linked, [3, 1, 2])
  assert.deepEqual(snapshot(result.chartState, "grouped", result.linked).rows
    .map(row => [row.label, row.sourceIndices[0], row.sourceIndices[1]]),
  [["D", 3, 3], ["B", 1, 1], ["C", 2, 2]])
})

test("chart resolution preserves indices through aggregation and row carousel", () => {
  const rows = [{ name: "A", value: 5 }, { name: "B", value: 30 }, { name: "A", value: 15 }]
  const aggregated: ChartState = { kind: "barGrouped", data: {
    rows, chart: {}, chartFields: { category: "name", values: ["value"], summaries: ["sum"] },
    chartInputSort: "desc", chartInputSortBy: "value",
  } }
  const grouped = resolve(aggregated, "aggregate")
  assert.deepEqual(grouped.linked, [1, 0])
  assert.deepEqual(snapshot(grouped.chartState, "aggregate", grouped.linked).rows
    .map(row => [row.label, row.sourceIndices[0]]), [["B", 1], ["A", 0]])

  const carousel = resolve({ kind: "line", data: { rows, chart: {}, tBarRowCarousel: true } }, "carousel", { rowCarouselTick: 2 })
  assert.deepEqual(carousel.linked, [2])
  assert.deepEqual(snapshot(carousel.chartState, "carousel", carousel.linked).rows
    .map(row => [row.label, row.sourceIndices[0]]), [["A", 2]])
})

test("gradient grouped bars sum duplicate categories by default and honor explicit no aggregation", () => {
  const entry = chartCatalog.find(item => item.label === "渐变分组条形图")!
  const node = chartPaletteNode(entry)
  const configured: ChartState = { kind: entry.kind, data: { ...node.data } }
  const legacy: ChartState = { kind: entry.kind, data: { ...node.data, chartFields: undefined } }
  const unaggregated: ChartState = { kind: entry.kind, data: {
    ...node.data, chartFields: { category: "name", values: ["value"], summaries: ["none"] },
  } }
  const legacyNoAggregation: ChartState = { kind: entry.kind, data: {
    ...node.data, chartFields: undefined, chartInput: { summaries: {} },
  } }
  for (const chart of [configured, legacy]) {
    const direct = snapshot(chart, entry.label).rows
    assert.equal(direct.length, 6)
    assert.deepEqual([direct[0]?.label, direct[0]?.values[0], direct[0]?.sourceIndices[0]], ["示例1", 1948, 0])

    const result = resolve(chart, entry.label)
    const published = snapshot(result.chartState, entry.label, result.linked).rows
    assert.equal(published.length, 6)
    assert.deepEqual([published[0]?.label, published[0]?.values[0], published[0]?.sourceIndices[0]], ["示例1", 1948, 0])
  }
  for (const chart of [unaggregated, legacyNoAggregation]) {
    const result = resolve(chart, entry.label)
    const rows = snapshot(result.chartState, entry.label, result.linked).rows
    assert.equal(rows.length, 7)
    assert.deepEqual(rows.filter(row => row.label === "示例1").map(row => [row.values[0], row.sourceIndices[0]]),
      [[1048, 0], [900, 6]])
  }

  const customLegacy: ChartState = { kind: entry.kind, data: {
    ...node.data, chartFields: undefined,
    chartInput: { columns: { name: "city", value: "amount" } },
    rows: [{ city: "A", amount: 5 }, { city: "B", amount: 8 }, { city: "A", amount: 15 }],
    chartInputSort: "desc", chartInputSortBy: "value",
  } }
  const customResult = resolve(customLegacy, entry.label)
  const customRows = snapshot(customResult.chartState, entry.label, customResult.linked).rows
  assert.deepEqual(customRows.map(row => [row.label, row.values[0], row.sourceIndices[0]]),
    [["A", 20, 0], ["B", 8, 1]])
})

test("unmapped filtered charts still encode original source indices", () => {
  const chart: ChartState = { kind: "line", data: {
    chart: {}, dataFilter: { enabled: true, mode: "rowIndex", rowIndex: 3 },
    rows: [{ name: "A", value: 10 }, { name: "B", value: 20 }, { name: "C", value: 30 }],
  } }
  const result = resolve(chart, "line")
  assert.deepEqual(result.linked, [2])
  assert.deepEqual(snapshot(result.chartState, "line", result.linked).rows
    .map(row => [row.label, row.sourceIndices[0]]), [["C", 2]])
})

test("linkage and direct filtering preserve positions from the original source", () => {
  const chart: ChartState = { kind: "line", data: {
    chart: {}, linkage: { receiveEnabled: true },
    dataFilter: { enabled: true, mode: "direct", directField: "value", directOperator: "gte", directValue: "10" },
    rows: [{ name: "A", region: "east", value: 3 }, { name: "B", region: "west", value: 7 },
      { name: "C", region: "east", value: 12 }, { name: "D", region: "east", value: 20 }],
  } }
  const result = resolve(chart, "line", { linkageSelections: [
    { sourceLayerId: "other", sourceMode: "local", categoryField: "region", categoryValue: "east" },
  ] })
  assert.deepEqual(result.linked, [2, 3])
  assert.deepEqual(snapshot(result.chartState, "line", result.linked).rows
    .map(row => [row.label, row.sourceIndices[0]]), [["C", 2], ["D", 3]])
})

test("resolved flat sunburst nodes retain their own original source indices", () => {
  const chart: ChartState = { kind: "pieBasic", data: {
    chart: { variant: "sunburst" },
    chartInput: { columns: { id: "key", parent: "up", name: "title", value: "amount", children: "" } },
    rows: [
      { key: "b", up: "", title: "B" }, { key: "ac", up: "a", title: "A child", amount: 2 },
      { key: "a", up: "", title: "A" }, { key: "bc", up: "b", title: "B child", amount: 3 },
    ],
  } }
  const result = resolve(chart, "sunburst")
  assert.deepEqual(result.linked, [0, 2])
  const rows = snapshot(result.chartState, "sunburst", result.linked).rows
  assert.deepEqual(rows.map(row => [row.label, row.sourceIndices[0]]), [["B", 0], ["A", 2]])
  assert.deepEqual(rows.map(row => [row.children[0]?.label, row.children[0]?.sourceIndices[0]]),
    [["B child", 3], ["A child", 1]])
})

test("canvas host resolves click payload rows from original indices after filtering and nesting", () => {
  const chart: ChartState = { kind: "line", data: {
    chart: {}, dataFilter: { enabled: true, mode: "rowIndex", rowIndex: 3 },
    rows: [{ name: "A", value: 10 }, { name: "B", value: 20 }, { name: "C", value: 30 }],
  } }
  const result = resolve(chart, "line")
  const layer: EditableLayer = { id: "line", name: "line", center: [0, 0, 0], size: [400, 1, 240],
    color: [0.06, 0.53, 0.89], category: "chart", chart: result.chartState }
  const sunburst: ChartState = { kind: "pieBasic", data: {
    chart: { variant: "sunburst" },
    chartInput: { columns: { id: "key", parent: "up", name: "title", value: "amount", children: "" } },
    rows: [{ key: "b", up: "", title: "B" }, { key: "ac", up: "a", title: "A child", amount: 2 },
      { key: "a", up: "", title: "A" }, { key: "bc", up: "b", title: "B child", amount: 3 }],
  } }
  const sunburstResult = resolve(sunburst, "sunburst")
  const sunburstLayer: EditableLayer = { ...layer, id: "sunburst", name: "sunburst", chart: sunburstResult.chartState }
  const previousDocument = (globalThis as { document?: unknown }).document
  const stubElement = () => ({ style: {}, append() {}, replaceChildren() {}, addEventListener() {}, removeEventListener() {}, remove() {} })
  ;(globalThis as { document?: unknown }).document = { createElement: stubElement }
  const canvas = { after() {}, getContext() { return null }, toDataURL() { return "data:image/png;base64," },
    addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement
  const host = new TwinCanvasHost(canvas, { mode: "preview",
    linkedByLayer: new Map([[layer.id, result.linked], [sunburstLayer.id, sunburstResult.linked]]),
    activeBoard: { id: "b1", name: "board", scene: { view: "board", background: "#000000", cuboids: [layer, sunburstLayer] } } }, () => {})
  try {
    let clickedRow: unknown
    const internals = host as unknown as {
      runChartElementHostActions: (event: { row?: unknown }) => void
      handleRawEvent: (bytes: Uint8Array) => void
    }
    internals.runChartElementHostActions = event => { clickedRow = event.row }
    const click = (id: string, index: number, label: string) => {
      const builder = new Builder(256)
      const layerId = builder.createString(id), category = builder.createString(label)
      CanvasEventSnapshot.startCanvasEventSnapshot(builder)
      CanvasEventSnapshot.addKind(builder, EventKind.ChartElementClicked)
      CanvasEventSnapshot.addLayerId(builder, layerId)
      CanvasEventSnapshot.addDataIndex(builder, index)
      CanvasEventSnapshot.addCategory(builder, category)
      CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(builder, CanvasEventSnapshot.endCanvasEventSnapshot(builder))
      internals.handleRawEvent(builder.asUint8Array())
    }
    click("line", 2, "C")
    assert.deepEqual(clickedRow, { name: "C", value: 30 })
    click("sunburst", 3, "B child")
    assert.equal((clickedRow as { title?: string } | undefined)?.title, "B child")
  } finally {
    host.dispose()
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = previousDocument
  }
})
