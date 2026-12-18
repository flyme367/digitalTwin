import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartSections } from "../components/inspector/chartSections"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"
import { histogramBins } from "../vendor/data-wind/data/histogram"

function presetSnapshot(label: string, overrides: Record<string, unknown> = {}) {
  const entry = chartCatalog.find(item => item.label === label)!
  const node = chartPaletteNode(entry)
  const options = { ...node.data!.chart as Record<string, unknown>, ...overrides }
  const bytes = encodeChartSnapshot({ id: entry.thumbnail!, name: entry.label, color: node.color ?? "#1087e4",
    chart: { kind: entry.kind, data: { ...node.data, chart: options } },
    designSize: [node.boxSize!.x, node.boxSize!.y] })
  return { snapshot: ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)), options, kind: entry.kind }
}

test("waterfall keeps running totals and encodes a custom column width in pixels", () => {
  const { snapshot } = presetSnapshot("基础瀑布图", { waterfallCustomWidth: true, waterfallWidth: 37 })
  assert.equal(snapshot.layout(), ChartLayout.Waterfall)
  assert.equal(snapshot.rowsLength(), 6)
  assert.deepEqual(Array.from({ length: 6 }, (_, index) => [
    snapshot.rows(index)?.waterfallStart(), snapshot.rows(index)?.waterfallEnd(),
  ]), [[0, 20], [20, 90], [90, 135], [135, 201], [201, 233], [0, 233]])
  assert.equal(snapshot.rows(5)?.isTotal(), true)
  assert.equal(snapshot.series(0)?.label(), "消费")
  assert.equal(snapshot.style()?.barWidthPx(), 37)
})

test("histogram carries numeric bin boundaries and accounts for every sample", () => {
  // The reference shows the same five bins for each interval option on its default data.
  for (const method of ["squareRoot", "scott", "fd", "sturges"]) {
    const { snapshot } = presetSnapshot("基础渐变直方图", { histogramBinMethod: method })
    assert.equal(snapshot.layout(), ChartLayout.Histogram)
    assert.equal(snapshot.rowsLength(), 5)
    assert.deepEqual(Array.from({ length: 5 }, (_, index) => [
      snapshot.rows(index)?.start(), snapshot.rows(index)?.end(), snapshot.rows(index)?.values(0),
    ]), [[0, 2, 1], [2, 4, 2], [4, 6, 3], [6, 8, 5], [8, 10, 2]], method)
  }
  const decimalSamples = [-0.1, 0.1, 0.3, 0.6, 0.9]
  const bins = histogramBins(decimalSamples, "squareRoot")
  assert.deepEqual(bins.flatMap(bin => bin.histogramValues), decimalSamples)
  const skewed = [0, 0, 0, 1, 2, 3, 5, 40, 41, 42, 43, 100, 101]
  assert.deepEqual(histogramBins(skewed, "fd"), histogramBins(skewed, "freedmanDiaconis"))
  assert.notDeepEqual(histogramBins(skewed, "fd"), histogramBins(skewed, "squareRoot"))
})

test("polar column axis settings affect the FlatBuffers snapshot", () => {
  const { snapshot, options, kind } = presetSnapshot("基础极坐标柱状图", { showXAxis: false, polarInnerRadius: 38 })
  assert.equal(snapshot.layout(), ChartLayout.RadialBars)
  assert.equal(snapshot.rowsLength(), 5)
  assert.deepEqual(Array.from({ length: 5 }, (_, index) => snapshot.rows(index)?.values(0)),
    [1000, 735, 580, 900, 600])
  assert.equal(snapshot.style()?.polarInnerRadius(), 38)
  assert.equal(snapshot.style()?.polarOuterRadius(), 80)
  assert.equal(snapshot.style()?.polarShowAngleAxis(), false)
  assert.equal(snapshot.style()?.polarShowRadiusAxis(), true)
  const axes = chartSections(kind, options).find(section => section.id === "axes")
  assert.deepEqual(axes?.tabs?.map(tab => tab.title), ["角度轴", "径向轴"])
})
