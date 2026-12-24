import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { CategoryPlaybackMode, ChartLayout, ChartSnapshot, LineStyle } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

function presetSnapshot(label: string, overrides: Record<string, unknown> = {}, animationEnabled = true) {
  const entry = chartCatalog.find(item => item.label === label)!
  const node = chartPaletteNode(entry)
  const chart = { ...node.data!.chart as Record<string, unknown>, ...overrides }
  const images = new Map<string, string>()
  const bytes = encodeChartSnapshot({ id: entry.thumbnail!, name: entry.label, color: node.color ?? "#1087e4",
    chart: { kind: entry.kind, data: { ...node.data, chart } }, animationEnabled,
    designSize: [node.boxSize!.x, node.boxSize!.y] }, images)
  return { snapshot: ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)), images }
}

test("horizontal bubble presets bind the original values, spacing and textures", () => {
  for (const name of ["琉璃金-条形气泡图1", "春江蓝-条形气泡图1"]) {
    const { snapshot, images } = presetSnapshot(name)
    assert.equal(snapshot.layout(), ChartLayout.HorizontalBubbles)
    assert.deepEqual(Array.from({ length: snapshot.rowsLength() }, (_, index) => snapshot.rows(index)?.values(0)),
      [1048, 735, 580, 1005, 700])
    const style = snapshot.style()!
    assert.equal(style.tooltip(), false)
    assert.equal(style.labelSpacing(), 13)
    assert.equal(style.yLabelOffset(), 10)
    assert.ok(images.has(String(style.barTextureKey())))
    assert.equal(style.barBubblePeriod(), 10)
    const spring = name.startsWith("春江蓝")
    assert.equal(style.gridBoundaryX(), spring)
    assert.equal(style.gridY(), spring)
    if (spring) assert.equal(style.gridStyleY(), LineStyle.Dashed)
  }
})

test("a paused or disabled bubble texture cannot keep animating through the legacy flag", () => {
  const name = "琉璃金-柱状气泡图1"
  const snapshots = [
    presetSnapshot(name, { barTextureImageAnimation: true }, false),
    presetSnapshot(name, { barBubbleAnimation: false, barTextureImageAnimation: true }),
    presetSnapshot(name, { barTextureImageAnimation: false }),
  ]
  for (const { snapshot } of snapshots) {
    assert.equal(snapshot.style()?.barBubbleAnimation(), false)
    assert.equal(snapshot.style()?.barTextureAnimation(), false)
  }
})

test("standard horizontal charts keep their respective carousel and scroll options", () => {
  const { snapshot: grouped } = presetSnapshot("T型分组条形图")
  assert.equal(grouped.style()?.categoryOptions()?.playback(), CategoryPlaybackMode.CarouselCurrent)
  assert.equal(grouped.series(0)?.barEmphasisColor(), 0xebc697ff)

  const { snapshot: stacked } = presetSnapshot("基础堆叠条形图2")
  assert.equal(stacked.style()?.categoryOptions()?.playback(), CategoryPlaybackMode.Scroll)
  assert.equal(stacked.style()?.visibleCategories(), 6)
  assert.equal(stacked.rows(5)?.values(0), 800)
  assert.equal(stacked.rows(5)?.values(1), 700)
  assert.deepEqual([stacked.rows(6)?.values(0), stacked.rows(6)?.values(1)], [900, 650])
  assert.deepEqual([stacked.rows(7)?.values(0), stacked.rows(7)?.values(1)], [680, 456])
})

test("stacked bar padding retains reference settings and preserves legacy snapshots", () => {
  const { snapshot } = presetSnapshot("基础堆叠条形图2")
  const style = snapshot.style()!
  assert.equal(style.horizontalContainLabels(), true)
  assert.deepEqual(Array.from({ length: 4 }, (_, index) => style.padding(index)), [NaN, 20, NaN, 40])

  const { snapshot: legacy } = presetSnapshot("基础堆叠条形图2", {
    horizontalContainLabels: undefined,
    tBarPaddingModes: ["custom", "custom", "custom", "custom"],
    tBarPaddingValues: [97, 59, 67, 23],
  })
  assert.equal(legacy.style()?.horizontalContainLabels(), false)
  assert.deepEqual(Array.from({ length: 4 }, (_, index) => legacy.style()?.padding(index)), [59, 67, 23, 97])

  const { snapshot: threeSeries } = presetSnapshot("基础堆叠条形图3")
  assert.equal(threeSeries.style()?.horizontalContainLabels(), true)
  assert.deepEqual(Array.from({ length: 4 }, (_, index) => threeSeries.style()?.padding(index)), [NaN, 30, NaN, 30])
  assert.deepEqual(Array.from({ length: threeSeries.rowsLength() }, (_, row) =>
    Array.from({ length: 3 }, (_, column) => threeSeries.rows(row)?.values(column))), [
    [1048, 650, 621], [735, 650, 565], [580, 650, 565], [1005, 650, 564], [700, 650, 652],
    [665, 587, 621], [800, 700, 500], [700, 800, 650], [900, 600, 550],
  ])
})

test("gradient grouped bars encode the reference margins and automatic tick behavior", () => {
  const { snapshot } = presetSnapshot("渐变分组条形图")
  assert.equal(snapshot.style()?.horizontalContainLabels(), true)
  assert.equal(snapshot.style()?.horizontalNearestTicks(), true)
  assert.equal(snapshot.series(0)?.gradientStart(), 0x47c5ee00)
  assert.equal(snapshot.series(0)?.gradientEnd(), 0x1890ffff)
  assert.equal(snapshot.series(0)?.gradientMid(), 0)
  assert.deepEqual(Array.from({ length: 4 }, (_, index) => snapshot.style()?.padding(index)), [NaN, 40, NaN, 50])

  const { snapshot: legacy } = presetSnapshot("渐变分组条形图", {
    horizontalContainLabels: undefined,
    tBarPaddingModes: ["custom", "custom", "custom", "custom"],
    tBarPaddingValues: [76, 72, 86, 20],
  })
  assert.equal(legacy.style()?.horizontalContainLabels(), false)
  assert.equal(legacy.style()?.horizontalNearestTicks(), true)
  assert.deepEqual(Array.from({ length: 4 }, (_, index) => legacy.style()?.padding(index)), [72, 86, 20, 76])

  const { snapshot: custom } = presetSnapshot("渐变分组条形图", {
    kitBarGradients: [{ angle: 90, stops: [
      { position: 0, color: "#ff000080" }, { position: 100, color: "#00ff00ff" },
    ] }],
  })
  assert.equal(custom.series(0)?.gradientStart(), 0xff000080)
  assert.equal(custom.series(0)?.gradientEnd(), 0x00ff00ff)
})
