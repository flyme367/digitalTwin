import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartLayout, ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import { chartCatalog, chartPaletteNode } from "../vendor/data-wind/data/chartCatalog"

test("the default heatmap sends all 900 original cells through FlatBuffers", () => {
  const entry = chartCatalog.find(item => item.label === "基础热力图")!
  const node = chartPaletteNode(entry)
  const bytes = encodeChartSnapshot({
    id: "heatmap", name: entry.label, color: node.color!, chart: { kind: entry.kind, data: node.data! },
    designSize: [node.boxSize!.x, node.boxSize!.y],
  })
  const snapshot = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
  assert.equal(snapshot.layout(), ChartLayout.Heat)
  assert.equal(snapshot.style()?.heatmapSmooth(), true)
  assert.equal(snapshot.rowsLength(), 900)
  const hash = createHash("sha256")
  for (let index = 0; index < snapshot.rowsLength(); index++) {
    const row = snapshot.rows(index)!
    hash.update([row.column(), row.label(), row.values(0)].join("\t") + "\n")
  }
  assert.equal(hash.digest("hex"), "1bcf437089d7d86bceec20caad090496c26d1cf9bc7be1f032e98afd342e5444")
})
