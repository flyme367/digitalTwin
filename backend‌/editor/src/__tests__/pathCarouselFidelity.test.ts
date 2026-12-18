import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { CategoryPlaybackMode, ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("path playback and pointer settings reach the FlatBuffers renderer", () => {
  const entry = chartCatalog.find(item => item.label === "基础路径图")!
  const node = chartPaletteNode(entry)
  const options = node.data!.chart as Record<string, unknown>
  for (const [chart, playback, vertical] of [
    [options, CategoryPlaybackMode.Scroll, true],
    [{ ...options, animationType: "carousel", animationCarouselType: "current" }, CategoryPlaybackMode.CarouselCurrent, true],
    [{ ...options, animationType: "carousel", animationCarouselType: "all", tooltipShowVerticalPointer: false }, CategoryPlaybackMode.CarouselAll, false],
  ] as const) {
    const bytes = encodeChartSnapshot({
      id: entry.label, name: entry.label, color: node.color!,
      chart: { kind: entry.kind, data: { ...node.data!, chart } },
      designSize: [node.boxSize!.x, node.boxSize!.y],
    })
    const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
    const category = snapshot.style()?.categoryOptions()
    assert.equal(snapshot.layout(), ChartLayout.Path)
    assert.equal(category?.playback(), playback)
    assert.equal(category?.verticalPointer(), vertical)
    assert.equal(category?.delay(), 1)
    assert.equal(category?.rowHold(), 2)
  }
})
