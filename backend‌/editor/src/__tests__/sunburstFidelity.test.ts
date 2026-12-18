import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { buildSunburstTreeFromFlat } from "../vendor/data-wind/data/chartDataTransforms"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("sunburst reference rows become a two-root binary tree with the observed sizing and colors", () => {
  const entry = chartCatalog.find(item => item.label === "旭日图")!
  const node = chartPaletteNode(entry)
  assert.deepEqual([node.boxSize?.x, node.boxSize?.y], [466, 290])
  const rows = node.data?.rows
  assert.ok(Array.isArray(rows))
  assert.equal(rows.length, 8)
  const bytes = encodeChartSnapshot({ id: "sunburst", name: entry.label, color: "#1087e4",
    chart: { kind: entry.kind, data: node.data! }, designSize: [466, 290] })
  const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).unpack()
  assert.equal(snapshot.layout, ChartLayout.Sunburst)
  assert.deepEqual(snapshot.rows.map(row => row.label), ["Business A", "Business B"])
  assert.deepEqual(snapshot.rows.map(row => row.color), [0x1087e4ff, 0xb4cbebff])
  assert.deepEqual(snapshot.rows[0]?.children.map(row => row.label), ["Module A", "Module B"])
  assert.deepEqual(snapshot.rows[0]?.children[0]?.children.map(row => [row.label, row.values[0]]),
    [["Node A1", 1], ["Node A2", 1]])
  assert.deepEqual(snapshot.rows[1]?.children.map(row => [row.label, row.values[0]]),
    [["Module C", 1], ["Module D", 1]])
  assert.equal(snapshot.style?.pieSize, 95)
  assert.equal(snapshot.style?.pieBorderWidth, 1)
  assert.equal(snapshot.style?.animate, true)
  assert.equal(snapshot.style?.duration, 1)
  const withoutAnimation = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
    id: "still", name: entry.label, color: "#1087e4", animationEnabled: false,
    chart: { kind: entry.kind, data: node.data! }, designSize: [466, 290],
  }))).unpack()
  assert.equal(withoutAnimation.style?.animate, false)
})

test("direct chart snapshots resolve custom flat bindings and retain nested inputs", () => {
  const chart = { kind: "pieBasic" as const, data: {
    chart: { variant: "sunburst" },
    chartInput: { columns: { id: "key", parent: "up", name: "title", value: "amount", children: "" } },
    rows: [{ key: "r", up: "", title: "Root" }, { key: "c", up: "r", title: "Child", amount: 4 }],
  } }
  const encode = (data: Record<string, unknown>) => ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(
    encodeChartSnapshot({ id: "custom", name: "custom", color: "#1087e4", chart: { ...chart, data } }),
  )).unpack()
  const flat = encode(chart.data)
  assert.equal(flat.rows.length, 1)
  assert.equal(flat.rows[0]?.children[0]?.label, "Child")
  assert.equal(flat.rows[0]?.children[0]?.values[0], 4)
  const nested = encode({ chart: { variant: "sunburst" }, chartInput: { columns: {
    id: "", parent: "", name: "name", value: "value", children: "children",
  } }, rows: [{ name: "Nested", children: [{ name: "Leaf", value: 2 }] }] })
  assert.equal(nested.rows[0]?.children[0]?.label, "Leaf")
  assert.equal(nested.rows[0]?.children[0]?.values[0], 2)
})

test("cyclic parent references cannot create recursive sunburst data", () => {
  const roots = buildSunburstTreeFromFlat([
    { id: "a", parent: "b", name: "A" }, { id: "b", parent: "a", name: "B" },
  ], "id", "parent")
  assert.deepEqual(roots.map(row => row.name), ["A", "B"])
  assert.doesNotThrow(() => JSON.stringify(roots))
})
