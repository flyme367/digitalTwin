import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"
import {
  AxisValueFormat,
  ChartFont,
  ChartLayout,
  ChartSnapshot,
} from "@/charts/protocol/chart"
import { encodeChartSnapshot } from "@/charts/wire"
import { kitSections } from "@/components/inspector/chartKitSections"
import { chartCatalog, chartPaletteNode } from "@/vendor/data-wind/data/chartCatalog"

const SIX_3D_PRESETS: readonly { label: string; kind: string; layout: ChartLayout }[] = [
  { label: "基础3D分组柱状图", kind: "bar3dGrouped", layout: ChartLayout.Columns3d },
  { label: "基础3D堆叠柱状图", kind: "bar3dStacked", layout: ChartLayout.StackedColumns3d },
  { label: "基础3D饼状图", kind: "pie3d", layout: ChartLayout.Pie3d },
  { label: "基础3D环形图", kind: "donut3d", layout: ChartLayout.Donut3d },
  { label: "基础3D玫瑰图", kind: "rose3d", layout: ChartLayout.Rose3d },
  { label: "基础3D玫瑰环图", kind: "roseRing3d", layout: ChartLayout.RoseDonut3d },
]

describe("M4.1 F15.1-F15.6 Six Preset 3D Charts 1:1 Parity", () => {
  it("packs and unpacks all 6 preset 3D charts cleanly through ChartSnapshot FlatBuffers", () => {
    for (const preset of SIX_3D_PRESETS) {
      const entry = chartCatalog.find((e) => e.label === preset.label)
      assert.ok(entry, `Missing 3D chart preset in chartCatalog: ${preset.label}`)
      const node = chartPaletteNode(entry, "dark")
      const bytes = encodeChartSnapshot({
        id: `m4-1-${preset.kind}`,
        name: preset.label,
        color: node.color ?? "#1087e4",
        chart: { kind: entry.kind, data: node.data ?? {} },
      })
      assert.equal(
        String.fromCharCode(bytes[4]!, bytes[5]!, bytes[6]!, bytes[7]!),
        "DTCH",
        `Expected DTCH FlatBuffers header for ${preset.label}`,
      )
      const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).unpack()
      assert.equal(snap.layout, preset.layout, `Unexpected layout for ${preset.label}`)
      assert.ok(snap.rows.length > 0, `Expected rows for ${preset.label}`)
    }
  })

  it("round-trips pie3dLabel* alignment/leader-line/format/font and bar3d labelFormat via DTCH", () => {
    const entry = chartCatalog.find((e) => e.label === "基础3D饼状图")!
    const node = chartPaletteNode(entry, "dark")
    const chartData = structuredClone((node.data?.chart ?? {}) as Record<string, unknown>)
    chartData.pie3dLabelAutoAlign = true
    chartData.pie3dLabelAutoLine = true
    chartData.pie3dLabelAutoVerticalDistance = 14
    chartData.pie3dLabelAutoHorizontalDistance = 22
    chartData.pie3dLabelFontFamily = "monospace"
    chartData.pie3dLabelFormat = "percent"
    chartData.pie3dLabelNewline = false

    const bytes = encodeChartSnapshot({
      id: "m4-1-pie3d-labels",
      name: "pie3d-labels",
      color: "#1087e4",
      chart: { kind: "pie3d", data: { ...node.data, chart: chartData } },
    })
    const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).unpack()
    assert.equal(snap.style?.pie3dLabelAutoAlign, true)
    assert.equal(snap.style?.pie3dLabelAutoLine, true)
    assert.equal(snap.style?.pie3dLabelAutoVerticalDistance, 14)
    assert.equal(snap.style?.pie3dLabelAutoHorizontalDistance, 22)
    assert.equal(snap.style?.labelFont, ChartFont.Monospace)
    assert.equal(snap.style?.pie3dLabelFormat, AxisValueFormat.Percent)
    assert.equal(snap.style?.labelMultiline, false)

    const barEntry = chartCatalog.find((e) => e.label === "基础3D分组柱状图")!
    const barNode = chartPaletteNode(barEntry, "dark")
    const barChart = structuredClone((barNode.data?.chart ?? {}) as Record<string, unknown>)
    barChart.labelFormat = "percent"
    barChart.labelFontFamily = "思源黑体"
    barChart.labelColorMode = true
    const barBytes = encodeChartSnapshot({
      id: "m4-1-bar3d-labels",
      name: "bar3d-labels",
      color: "#1087e4",
      chart: { kind: "bar3dGrouped", data: { ...barNode.data, chart: barChart } },
    })
    const barSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(barBytes)).unpack()
    assert.equal(barSnap.style?.labelFormat, AxisValueFormat.Percent)
    assert.equal(barSnap.style?.labelFont, ChartFont.Cjk)
    assert.equal(barSnap.style?.labelColorMode, true)

    const defaultBarBytes = encodeChartSnapshot({
      id: "m4-1-bar3d-labels-default",
      name: "bar3d-labels-default",
      color: "#1087e4",
      chart: { kind: "bar3dGrouped", data: barNode.data ?? {} },
    })
    const defaultBarSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(defaultBarBytes)).unpack()
    assert.equal(defaultBarSnap.style?.labelColorMode, false)
  })

  it("exposes all pie3dLabel* and BAR3D_LABELS fields in chartKitSections", () => {
    const pieSections = kitSections("pie3d", "pie3d", { pie3dLabelAutoAlign: true })
    assert.ok(pieSections)
    const pieLabelKeys = new Set(
      pieSections
        .find((s) => s.id === "labels")
        ?.groups?.flatMap((g) => g.fields.map((fld) => fld.key)) ?? [],
    )
    for (const key of [
      "pie3dLabelNewline",
      "pie3dLabelFontFamily",
      "pie3dLabelAutoAlign",
      "pie3dLabelAutoLine",
      "pie3dLabelAutoVerticalDistance",
      "pie3dLabelAutoHorizontalDistance",
      "pie3dLabelFormat",
    ]) {
      assert.ok(pieLabelKeys.has(key), `Missing ${key} in PIE3D_LABELS kitSections`)
    }

    const barSections = kitSections("bar3dGrouped", "bar3dGrouped", {})
    assert.ok(barSections)
    const barLabelKeys = new Set(
      barSections
        .find((s) => s.id === "labels")
        ?.tabs?.flatMap((t) => t.groups.flatMap((g) => g.fields.map((fld) => fld.key))) ?? [],
    )
    for (const key of [
      "labelFontFamily",
      "labelColorMode",
      "labelOffsetX",
      "labelVerticalOffset",
      "hideZeroLabels",
      "labelFormat",
    ]) {
      assert.ok(barLabelKeys.has(key), `Missing ${key} in BAR3D_LABELS kitSections`)
    }
  })
})
