import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { Builder, ByteBuffer } from "flatbuffers"
import { decodeDataProxyRequest, encodeDataProxyResponse } from "@/lib/dataFeedWire"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  CONNECTOR_CATALOG,
  CONNECTOR_CATEGORIES,
  REFRESH_FREQUENCY_OPTIONS,
  applyStateAwareLayerPatch,
  buildChartBindingsPatch,
  buildChartSortPatch,
  buildConditionContext,
  buildVariablesMap,
  coerceCellByType,
  deleteChartColumnData,
  evaluateDataCondition,
  evaluateJsonPath,
  evaluateLinkage,
  evaluateStateConditions,
  executeDataSource,
  extractJsonTreeNodes,
  getChartFieldSchema,
  getConnectorMeta,
  inferColumnType,
  inferColumnsMeta,
  interpolateVariables,
  normalizeConditionToBoard,
  parseCsvTextLocal,
  parsePayloadToTables,
  renameChartColumnData,
  resolveLayerChartState,
  resolveRefreshIntervalSec,
  resolveStateLayer,
} from "../lib/dataEngine"
import { deleteChartKeys, getChartKitInfo, mergeChartPatch } from "../components/inspector/chartKitMeta"
import { chartSections } from "../components/inspector/chartSections"
import { kitSections } from "../components/inspector/chartKitSections"
import { ConditionStyleModal } from "../components/modals/ConditionStyleModal"
import { DataConditionsModal, resolveDataSourceFieldsMap } from "../components/modals/DataConditionsModal"
import { PropertyAnimModal } from "../components/modals/PropertyAnimModal"
import { ChartSnapshot } from "../charts/protocol/chart"
import { encodeChartSnapshot, type ChartState } from "../charts/wire"
import {
  TwinCanvasHost,
  encodeBoardStackWire,
  executeChartInteractionAction,
  executeInteractionRulesWithOrder,
  matchChartElementRules,
} from "../lib/twinRenderer"
import { CanvasDocumentSnapshot, WidgetBorderStyle } from "../lib/generated/canvas-document/canvas_document"
import { CanvasEventSnapshot, EventKind } from "../lib/generated/canvas-event/canvas_event"
import type { DataSourceDef, ProjectParamItem } from "../lib/api"
import type { EditableLayer, InteractionRule } from "../lib/editorTypes"

function makeChartLayer(
  id: string,
  kind: NonNullable<EditableLayer["chart"]>["kind"],
  rows: Record<string, unknown>[],
  chartOpts: Record<string, unknown> = {},
  extraData: Record<string, unknown> = {},
): EditableLayer {
  const chartState: ChartState = {
    kind,
    data: {
      rows,
      chart: chartOpts,
      ...extraData,
    },
  }
  return {
    id,
    name: `图层-${id}`,
    center: [0, 0, 0],
    size: [400, 1, 240],
    color: [0.06, 0.53, 0.89],
    category: "chart",
    chart: chartState,
  }
}

test("dataEngine.ts is pure TypeScript with zero React/DOM imports", () => {
  const filePath = path.resolve(process.cwd(), "backend\u200c/editor/src/lib/dataEngine.ts")
  const source = fs.readFileSync(filePath, "utf8")
  assert.equal(/from\s+["']react(-dom)?["']/.test(source), false)
  // Every window reference must be guarded with typeof window !== "undefined"
  assert.equal(/\bdocument\./.test(source), false)
  assert.ok(source.includes('typeof window !== "undefined"'))
})

test("dataEngine exports 28 connectors across 4 categories and refresh presets", () => {
  assert.equal(CONNECTOR_CATEGORIES.length, 4)
  assert.ok(CONNECTOR_CATALOG.length >= 28, `Expected >=28 connectors, got ${CONNECTOR_CATALOG.length}`)
  assert.ok(!CONNECTOR_CATALOG.some((c) => c.type === "washi-iot" || c.type === "banban-lowcode"))
  const apiCount = CONNECTOR_CATALOG.filter((c) => c.category === "api").length
  const fileCount = CONNECTOR_CATALOG.filter((c) => c.category === "file").length
  const dbCount = CONNECTOR_CATALOG.filter((c) => c.category === "database").length
  const otherCount = CONNECTOR_CATALOG.filter((c) => c.category === "other").length
  assert.ok(apiCount >= 4)
  assert.ok(fileCount >= 3)
  assert.ok(dbCount >= 20)
  assert.ok(otherCount >= 1)
  assert.equal(getConnectorMeta("mysql").category, "database")
  assert.equal(getConnectorMeta("api").label, "API")
  assert.equal(REFRESH_FREQUENCY_OPTIONS.length, 8)
  assert.equal(resolveRefreshIntervalSec({ refreshSec: 15 }), 15)
  assert.equal(resolveRefreshIntervalSec({ refreshSec: 15, refreshPolicy: { enabled: false } }), 0)
})

test("variable interpolation, JsonPath multi-table extraction, CSV parsing, and type inference", () => {
  const params: ProjectParamItem[] = [{ key: "env", value: "prod" }]
  const vars = buildVariablesMap({ token: "abc123", env: "staging" }, params)
  assert.equal(vars.env, "staging")
  assert.equal(
    interpolateVariables("https://api.test/{{env}}/items?t={{token}}", vars),
    "https://api.test/staging/items?t=abc123",
  )

  const payload = {
    meta: { total: 2 },
    data: {
      seriesA: [
        { name: "Q1", value: "100", active: true },
        { name: "Q2", value: "200", active: false },
      ],
      seriesB: [{ name: "X", value: 42 }],
    },
  }
  const tree = extractJsonTreeNodes(payload)
  assert.equal(tree.path, "$")
  assert.ok((tree.children ?? []).some((n) => n.path === "$.data"))
  assert.deepEqual(evaluateJsonPath(payload, "$.data.seriesA[*].name"), ["Q1", "Q2"])

  const tables = parsePayloadToTables(payload, {
    id: "ds1",
    name: "Multi",
    parseMode: "jsonPath",
    tables: [
      { id: "t1", name: "表1", jsonPath: "$.data.seriesA" },
      { id: "t2", name: "表2", jsonPath: "$.data.seriesB" },
    ],
  })
  assert.equal(tables.length, 2)
  assert.equal(tables[0]!.rows.length, 2)
  assert.equal(tables[1]!.rows[0]!.value, 42)

  const csv = parseCsvTextLocal("name,val,flag\n一月,120,true\n二月,240,false")
  assert.deepEqual(csv.columns, ["name", "val", "flag"])
  assert.equal(csv.rows[0]!.val, 120)
  assert.equal(inferColumnType(["10", "20.5"]), "number")
  assert.equal(inferColumnType(["2026-01-01", "2026-02-01"]), "date")
  const meta = inferColumnsMeta([{ a: 1, b: "hi", c: "true" }])
  assert.deepEqual(meta.columns, ["a", "b", "c"])
  assert.equal(meta.columnTypes.a, "number")
  assert.equal(coerceCellByType("42.5", "number"), 42.5)
  assert.equal(coerceCellByType("是", "boolean"), true)
})

test("executeDataSource handles HTTP API 3-step pm.* pipeline cleanly", async () => {
  const originalFetch = globalThis.fetch
  let capturedUrl = ""
  let capturedProxyTargetUrl = ""
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input)
    if (init?.body instanceof ArrayBuffer || init?.body instanceof Uint8Array) {
      const bytes = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body)
      const parsed = decodeDataProxyRequest(bytes)
      if (parsed.url) capturedProxyTargetUrl = parsed.url
    }
    const respBytes = encodeDataProxyResponse({
      status: 200,
      headers: { "content-type": "application/json" },
      bodyJson: {
        payload: {
          rows: [
            { name: "Alpha", value: 10 },
            { name: "Beta", value: 25 },
          ],
        },
      },
      elapsedMs: 5,
    })
    return new Response(respBytes.slice().buffer, {
      status: 200,
      headers: { "Content-Type": "application/x-flatbuffers" },
    })
  }) as typeof fetch

  try {
    const source: DataSourceDef = {
      id: "ds-api",
      name: "API Pipeline",
      type: "api",
      connectorType: "api",
      endpoint: "/mock-api/{{region}}",
      method: "GET",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      variables: { region: "cn-east" },
      preScript: `pm.variables.set("region", "us-west");`,
      postScript: `return { items: pm.response.data.payload.rows.map(r => ({ ...r, value: r.value * 2 })) };`,
      parseMode: "jsonPath",
      jsonPath: "$.items",
    }
    const res = await executeDataSource(source)
    assert.equal(capturedUrl, "/api/data-proxy")
    assert.ok(capturedProxyTargetUrl.includes("/mock-api/us-west"), `Expected substituted url, got ${capturedProxyTargetUrl}`)
    assert.equal(res.error, undefined)
    assert.equal(res.tables[0]!.rows.length, 2)
    assert.equal(res.tables[0]!.rows[1]!.value, 50)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("OR-of-AND DataConditionDef evaluation & state auto-switch", () => {
  const ds: DataSourceDef = {
    id: "ds-metrics",
    name: "Metrics",
    type: "json",
    endpoint: "",
    refreshSec: 0,
    sampleJson: JSON.stringify([
      { metric: "temp", value: 82 },
      { metric: "humidity", value: 45 },
    ]),
    updatedAt: "",
  }
  const cond = {
    id: "cond-alarm",
    name: "高温告警",
    field: "value",
    operator: "gt" as const,
    value: "80",
    groups: [
      {
        id: "g1",
        rules: [
          { sourceId: "ds-metrics", selector: "first" as const, index: 1, field: "value", operator: "gt", value: "999" },
        ],
      },
      {
        id: "g2",
        rules: [
          { sourceId: "ds-metrics", selector: "first" as const, index: 1, field: "value", operator: "gt", value: "80" },
          { sourceId: "builtin:project-params", selector: "first" as const, index: 1, field: "mode", operator: "eq", value: "prod" },
        ],
      },
    ],
  }
  const boardCond = normalizeConditionToBoard(cond)
  assert.equal(boardCond.groups.length, 2)

  const ctx = buildConditionContext({
    dataSources: [ds],
    dataConditions: [cond],
    projectParams: [{ key: "mode", value: "prod" }],
  })
  assert.equal(evaluateDataCondition(cond, [], ctx).matched, true)
  const matchedState = evaluateStateConditions(
    [{ stateId: "state-alarm", autoSwitchMode: "condition", conditionId: "cond-alarm" }],
    [],
    ctx,
  )
  assert.equal(matchedState, "state-alarm")
})

test("16-category schemas, aggregations, filters, linkage, and missing required slots", () => {
  const barSchema = getChartFieldSchema(makeChartLayer("b1", "bar", []))
  assert.equal(barSchema.supportsSeries, true)
  assert.equal(barSchema.slots.some((s) => s.key === "name" && s.required), true)
  assert.equal(barSchema.slots.some((s) => s.key === "value" && s.required), true)

  const dualSchema = getChartFieldSchema(makeChartLayer("d1", "dualAxis", []))
  assert.equal(dualSchema.supportsRightAxis, true)

  const sunburstSchema = getChartFieldSchema(makeChartLayer("s1", "pie", [], { variant: "sunburst" }))
  assert.ok(sunburstSchema.slots.length >= 2)

  // Missing required slot -> empty resolvedRows & missingRequiredSlots: true
  const missingLayer = makeChartLayer(
    "m1",
    "pie",
    [{ name: "A", value: 10 }],
    {},
    { chartInput: { columns: { name: "", value: "value" } } },
  )
  const missingRes = resolveLayerChartState(missingLayer)
  assert.equal(missingRes.missingRequiredSlots, true)
  assert.deepEqual(missingRes.resolvedRows, [])

  // Numeric aggregation (avg) + limit filter
  const aggLayer = makeChartLayer(
    "a1",
    "pie",
    [
      { cat: "East", val: 10 },
      { cat: "East", val: 30 },
      { cat: "West", val: 50 },
    ],
    {},
    { chartInput: { columns: { name: "cat", value: "val" }, summaries: { value: "avg" } } },
  )
  const aggRes = resolveLayerChartState(aggLayer)
  assert.equal(aggRes.missingRequiredSlots, false)
  assert.equal(aggRes.resolvedRows[0]!.val, 20)

  const limitLayer = makeChartLayer(
    "f1",
    "bar",
    [{ name: "A", value: 1 }, { name: "B", value: 2 }, { name: "C", value: 3 }],
    {},
    { dataFilter: { enabled: true, mode: "limit", startRow: 2, limitCount: 1 } },
  )
  assert.deepEqual(resolveLayerChartState(limitLayer).resolvedRows, [{ name: "B", value: 2 }])

  // Linkage (cross-source / target category filter)
  const srcLayer = makeChartLayer("src", "bar", [{ name: "A", value: 10 }], {}, { linkage: { broadcastEnabled: true } })
  const dstLayer = makeChartLayer(
    "dst",
    "line",
    [{ name: "A", value: 100 }, { name: "B", value: 200 }],
    {},
    { linkage: { receiveEnabled: true, receiveMode: "all" } },
  )
  const linked = evaluateLinkage(
    dstLayer.chart!.data.rows as Record<string, unknown>[],
    dstLayer,
    [{ sourceLayerId: "src", sourceMode: "local", categoryField: "name", categoryValue: "B" }],
    [srcLayer, dstLayer],
  )
  assert.deepEqual(linked.rows, [{ name: "B", value: 200 }])
  assert.deepEqual(linked.linkedIndices, [1])
})

test("chartKitSections, chartSections, and chartKitMeta parity across all 16 categories", () => {
  // isPie tail sections
  const pieKit = kitSections("pie", "")
  assert.ok(pieKit)
  const pieIds = pieKit.map((s) => s.id)
  assert.ok(pieIds.includes("size-position"))
  assert.ok(pieIds.includes("border"))
  assert.ok(pieIds.includes("background"))
  assert.ok(pieIds.includes("cover"))

  // Gauge vs Progress split + toggleKeys
  const gaugeKit = kitSections("gauge", "")!
  assert.ok(gaugeKit.some((s) => s.custom === "gaugeColors"))
  assert.ok(gaugeKit.find((s) => s.id === "gauge-ticks")?.toggleKey)
  assert.ok(gaugeKit.find((s) => s.id === "gauge-name")?.toggleKey)
  assert.ok(gaugeKit.find((s) => s.id === "gauge-value")?.toggleKey)
  assert.ok(gaugeKit.find((s) => s.id === "gauge-percent")?.toggleKey)
  const progressKit = kitSections("gauge", "progress")!
  assert.ok(progressKit.some((s) => s.id === "shape"))
  assert.ok(kitSections("gauge", "progress", { kitType: "widget.echarts.progress" })!.some((s) => s.id === "progress-colors"))

  // 16-category variants all return kitSections
  for (const [kind, variant] of [
    ["scatter", "bubble"],
    ["funnel", "compareFunnel"],
    ["heatmap", "calendarHeatmap"],
    ["heatmap", "waffle"],
    ["heatmap", "treemap"],
    ["bar3dGrouped", ""],
    ["pie3d", ""],
    ["bar", "boxplot"],
    ["bar", "gantt"],
    ["bar", "bullet"],
    ["pie", "sankey"],
    ["pie", "jade"],
    ["pie", "stream"],
    ["pie", "path"],
    ["pie", "pizza"],
    ["pie", "sunburst"],
    ["pie", "echarts"],
  ] as const) {
    assert.ok(kitSections(kind, variant), `Missing kitSections for ${kind}/${variant}`)
  }

  // Schema & section fixes tested via chartSections
  const lineSections = chartSections("line", {
    showYAxis: true,
    showTooltip: true,
    tooltipShowVerticalPointer: true,
    axisRangeModeY: "adaptive",
    tooltipPointerLabelBackground: "#111111",
    flowEnabled: true,
    flowColor: "#00ffff",
    flowSpeed: 2,
  })
  const axisSec = lineSections.find((s) => s.id === "axes")
  const yFields = axisSec?.tabs?.flatMap((t) => t.groups.flatMap((g) => g.fields)) ?? []
  const rangeField = yFields.find((f) => f.key === "axisRangeModeY")
  assert.equal(rangeField?.control.kind, "radio")

  const lineSec = lineSections.find((s) => s.id === "shape")
  const lineFields = lineSec?.groups?.flatMap((g) => g.fields) ?? lineSec?.tabs?.flatMap((t) => t.groups.flatMap((g) => g.fields)) ?? []
  assert.ok(lineFields.some((f) => f.key === "flowColor"))

  const scatterSections = chartSections("scatter", { showLabels: true, showTooltip: true })
  const labelSec = scatterSections.find((s) => s.id === "labels")
  assert.equal(labelSec?.tabs?.[0]?.title, "图形文本")

  const tooltipSec = lineSections.find((s) => s.id === "tooltip")
  assert.equal(tooltipSec?.tabs?.at(-1)?.title, "辅助线设置")
  const tooltipFields = tooltipSec?.tabs?.flatMap((t) => t.groups.flatMap((g) => g.fields)) ?? []
  const bgField = tooltipFields.find((f) => f.key === "tooltipPointerLabelBackground")
  assert.equal(bgField?.control.kind, "color")

  // Reset key deletion without resurrection
  const deleted = deleteChartKeys({ showLegend: false, title: "A" }, ["showLegend"])
  assert.equal(Object.hasOwn(deleted, "showLegend"), false)
  const merged = mergeChartPatch(deleted, { showLegend: undefined, subtitle: "B" })
  assert.equal(Object.hasOwn(merged, "showLegend"), false)
  assert.equal(merged.subtitle, "B")

  // Kit metadata
  const info = getChartKitInfo("pie", { chart: { variant: "sunburst" } }, "旭日图")
  assert.equal(info.title, "旭日图")
  assert.ok(info.version)
})

test("wire.ts funnelLabelUnitColor and twinRenderer.ts FlatBuffer WidgetStyle packing", () => {
  const funnelLayer = makeChartLayer("fn1", "funnel", [{ name: "阶段", value: 10 }], {
    funnelLabelUnitColor: "#ff5500",
  })
  const bytes = encodeChartSnapshot({
    id: funnelLayer.id,
    name: funnelLayer.name ?? "",
    color: "#1087e4",
    chart: funnelLayer.chart!,
  })
  const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).unpack()
  assert.equal(snap.style?.labelUnitColor, 0xff5500ff)

  const styledLayer = makeChartLayer(
    "st1",
    "bar",
    [{ name: "A", value: 10 }],
    {
      showBorder: true,
      borderStyle: "dashed",
      showBackground: true,
      panelBackgroundImage: "data:image/png;base64,AAA=",
      panelBackgroundFillMode: "stretch",
      panelBackgroundNinePatch: true,
      panelBackgroundNinePatchInsets: [12, 16, 14, 18],
      panelBackgroundBlur: 12,
    },
  )
  styledLayer.borderColor = "#ff0000"
  styledLayer.borderWidth = 2

  const disabledBorderLayer = makeChartLayer("st2", "bar", [{ name: "A", value: 10 }], {
    showBorder: false,
    showBackground: false,
  })
  disabledBorderLayer.borderWidth = 5

  const { snapshot, mediaUrls } = encodeBoardStackWire({
    id: "b1",
    name: "Board",
    scene: { view: "board", cuboids: [styledLayer, disabledBorderLayer] },
  })
  assert.ok(mediaUrls.has("data:image/png;base64,AAA="))
  const doc = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
  const board = doc.activeBoard()!
  const layer0Style = board.layers(0)!.style()!
  assert.equal(layer0Style.borderStyle(), WidgetBorderStyle.Dashed)
  assert.equal(layer0Style.panelBackgroundBlurPx(), 12)
  assert.equal(layer0Style.panelBackgroundNinePatchEnabled(), true)
  assert.equal(layer0Style.panelBackgroundNinePatchTop(), 12)
  assert.equal(layer0Style.panelBackgroundNinePatchRight(), 16)
  assert.equal(layer0Style.panelBackgroundNinePatchBottom(), 14)
  assert.equal(layer0Style.panelBackgroundNinePatchLeft(), 18)
  assert.ok(layer0Style.panelBackgroundMediaKey())

  const layer1Style = board.layers(1)!.style()!
  assert.equal(layer1Style.borderWidth(), 0)
  assert.equal(layer1Style.borderStyle(), WidgetBorderStyle.None)

  // Cache-buster checks (standalone digitaltwin_charts WASM was removed)
  const rendererSrc = fs.readFileSync(path.resolve(process.cwd(), "backend\u200c/editor/src/charts/renderer.ts"), "utf8")
  assert.equal(rendererSrc.includes("digitaltwin_charts"), false)
  const canvasSrc = fs.readFileSync(path.resolve(process.cwd(), "backend\u200c/editor/src/components/SceneCanvas.tsx"), "utf8")
  assert.ok(canvasSrc.includes("?wire=3"))
  const twinSrc = fs.readFileSync(path.resolve(process.cwd(), "backend\u200c/editor/src/lib/twinRenderer.ts"), "utf8")
  assert.ok(twinSrc.includes("?twin=33"))
})

test("M4 R2 Fix 1-3 & 9: bar3dFaceColors/Highlights, colorConditions, Echarts kitSections, and boxFills", () => {
  // Fix 1: 3D bar face & highlight colors pack into ChartSnapshot
  const bar3dLayer = makeChartLayer(
    "b3d1",
    "bar3dGrouped",
    [{ name: "A", value: 42 }],
    {
      bar3dFaceColors: [{ front: "#112233", side: "#445566", top: "#778899", border: "#aabbcc" }],
      bar3dHighlights: [{ front: "#ff1122", side: "#ff3344", top: "#ff5566", borderColor: "#ffffff", borderWidth: 2, borderConfigured: true }],
    },
  )
  const bar3dBytes = encodeChartSnapshot({
    id: bar3dLayer.id,
    name: bar3dLayer.name ?? "",
    color: "#1087e4",
    chart: bar3dLayer.chart!,
  })
  const bar3dSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bar3dBytes)).unpack()
  assert.equal(bar3dSnap.series[0]?.bar3dFrontColor, 0x112233ff)
  assert.equal(bar3dSnap.series[0]?.sideColor, 0x445566ff)
  assert.equal(bar3dSnap.series[0]?.topColor, 0x778899ff)
  assert.equal(bar3dSnap.series[0]?.borderColor, 0xaabbccff)
  assert.equal(bar3dSnap.series[0]?.bar3dHighlight?.front, 0xff1122ff)
  assert.equal(bar3dSnap.series[0]?.bar3dHighlight?.borderWidth, 2)

  // Fix 2: ConditionStyleModal colorConditions pack into DTCH
  const condLayer = makeChartLayer(
    "cc1",
    "barGrouped",
    [{ name: "A", value: 900 }],
    {
      colorConditionsEnabled: true,
      colorConditions: [{ mode: "value", op: ">=", value: 800, series: -1, color: "#ea8146", borderColor: "#ffffff" }],
    },
  )
  const condBytes = encodeChartSnapshot({
    id: condLayer.id,
    name: condLayer.name ?? "",
    color: "#1087e4",
    chart: condLayer.chart!,
  })
  const condSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(condBytes)).unpack()
  assert.equal(condSnap.style?.colorConditions.length, 1)
  assert.equal(condSnap.style?.colorConditions[0]?.color, 0xea8146ff)

  // Fix 3: Echarts二开基础示例 resolves 6 minimal sections when chart is passed
  const echartsKit = kitSections("areaStacked", "stream", { variant: "stream", streamMode: "stacked" })
  assert.ok(echartsKit)
  assert.deepEqual(
    echartsKit.map((s) => s.id),
    ["basic-settings", "size-position", "responsive", "border", "background", "cover"],
  )
  const configPanelSrc = fs.readFileSync(
    path.resolve(process.cwd(), "backend\u200c/editor/src/components/inspector/ChartConfigPanel.tsx"),
    "utf8",
  )
  assert.ok(configPanelSrc.includes('kitSections(kind, String(chart.variant ?? ""), chart)'))
  assert.ok(configPanelSrc.includes("bar3dFaceColors") && configPanelSrc.includes("bar3dHighlights"))
  assert.ok(configPanelSrc.includes("colorConditions: nextRules"))
  assert.ok(configPanelSrc.includes("boxFills"))

  // Fix 9: Boxplot boxFills packs into ChartSnapshot row planColor
  const boxLayer = makeChartLayer(
    "bx1",
    "bar",
    [
      { name: "组1", min: 10, q1: 20, median: 30, q3: 40, max: 50 },
      { name: "组2", min: 15, q1: 25, median: 35, q3: 45, max: 55 },
    ],
    { variant: "boxplot", boxFills: ["#ff00ff", "#00ffff"] },
  )
  const boxBytes = encodeChartSnapshot({
    id: boxLayer.id,
    name: boxLayer.name ?? "",
    color: "#1087e4",
    chart: boxLayer.chart!,
  })
  const boxSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(boxBytes)).unpack()
  assert.equal(boxSnap.rows[0]?.planColor, 0xff00ffff)
  assert.equal(boxSnap.rows[1]?.planColor, 0x00ffffff)
})

test("M4 R2 Fix 4-5: barGrouped summaries (sum/avg/count/none), data.sort asc/desc, and column rename/delete sync", () => {
  const baseRows = [
    { cat: "B", val: 20 },
    { cat: "B", val: 40 },
    { cat: "A", val: 50 },
    { cat: "C", val: 10 },
  ]
  const barLayer = makeChartLayer("bg1", "barGrouped", baseRows)
  const schema = getChartFieldSchema(barLayer)

  // Sync sum aggregation via buildChartBindingsPatch
  const sumPatch = buildChartBindingsPatch(barLayer.chart!.data, schema, {
    name: [{ field: "cat", aggregation: "none" }],
    value: [{ field: "val", aggregation: "sum" }],
    series: [],
  })
  assert.equal((sumPatch.chartInput as { summaries: Record<string, string> }).summaries.value, "sum")
  assert.deepEqual((sumPatch.chartFields as { summaries: string[] }).summaries, ["sum"])

  const sumLayer = makeChartLayer("bg1", "barGrouped", baseRows, {}, sumPatch)
  const sumResolved = resolveLayerChartState(sumLayer)
  assert.equal(sumResolved.resolvedRows.length, 3)
  assert.equal(sumResolved.resolvedRows.find((r) => r.cat === "B")?.val, 60)
  const sumSnap = ChartSnapshot.getRootAsChartSnapshot(
    new ByteBuffer(encodeChartSnapshot({ id: "bg1", name: "bar", color: "#1087e4", chart: sumResolved.chartState })),
  ).unpack()
  assert.equal(sumSnap.rows.length, 3)
  assert.equal(sumSnap.rows[0]?.values[0], 60)

  // Avg + asc sort via data.sort
  const avgPatch = buildChartBindingsPatch(barLayer.chart!.data, schema, {
    name: [{ field: "cat", aggregation: "none" }],
    value: [{ field: "val", aggregation: "avg" }],
    series: [],
  })
  const ascSortPatch = buildChartSortPatch(
    { name: [{ field: "cat" }], value: [{ field: "val" }] },
    "val",
    "asc",
  )
  const avgSortedLayer = makeChartLayer("bg1", "barGrouped", baseRows, {}, { ...avgPatch, ...ascSortPatch })
  const avgSortedResolved = resolveLayerChartState(avgSortedLayer)
  assert.deepEqual(
    avgSortedResolved.resolvedRows.map((r) => [r.cat, r.val]),
    [
      ["C", 10],
      ["B", 30],
      ["A", 50],
    ],
  )
  const avgSortedSnap = ChartSnapshot.getRootAsChartSnapshot(
    new ByteBuffer(encodeChartSnapshot({ id: "bg1", name: "bar", color: "#1087e4", chart: avgSortedResolved.chartState })),
  ).unpack()
  assert.deepEqual(
    avgSortedSnap.rows.map((r) => r.label),
    ["C", "B", "A"],
  )

  // Desc sort
  const descSortPatch = buildChartSortPatch(
    { name: [{ field: "cat" }], value: [{ field: "val" }] },
    "val",
    "desc",
  )
  const descResolved = resolveLayerChartState(makeChartLayer("bg1", "barGrouped", baseRows, {}, { ...avgPatch, ...descSortPatch }))
  assert.deepEqual(
    descResolved.resolvedRows.map((r) => r.cat),
    ["A", "B", "C"],
  )

  // Count aggregation preserved through encodeChartSnapshot (not double-counted to 1)
  const countPatch = buildChartBindingsPatch(barLayer.chart!.data, schema, {
    name: [{ field: "cat", aggregation: "none" }],
    value: [{ field: "val", aggregation: "count" }],
    series: [],
  })
  const countResolved = resolveLayerChartState(makeChartLayer("bg1", "barGrouped", baseRows, {}, countPatch))
  const countSnap = ChartSnapshot.getRootAsChartSnapshot(
    new ByteBuffer(encodeChartSnapshot({ id: "bg1", name: "bar", color: "#1087e4", chart: countResolved.chartState })),
  ).unpack()
  assert.equal(countSnap.rows.find((r) => r.label === "B")?.values[0], 2)

  // Switching back to "none" clears summaries[slot.key] and returns all 4 raw rows
  const nonePatch = buildChartBindingsPatch({ ...barLayer.chart!.data, ...sumPatch }, schema, {
    name: [{ field: "cat", aggregation: "none" }],
    value: [{ field: "val", aggregation: "none" }],
    series: [],
  })
  assert.equal(Object.hasOwn((nonePatch.chartInput as { summaries: Record<string, string> }).summaries, "value"), false)
  assert.deepEqual((nonePatch.chartFields as { summaries: string[] }).summaries, ["none"])
  const noneResolved = resolveLayerChartState(makeChartLayer("bg1", "barGrouped", baseRows, {}, nonePatch))
  assert.equal(noneResolved.resolvedRows.length, 4)

  // Fix 5: Column rename & delete sync
  const renamedPatch = renameChartColumnData(
    { ...barLayer.chart!.data, ...avgPatch, ...ascSortPatch },
    schema,
    { name: [{ field: "cat" }], value: [{ field: "val", aggregation: "avg" }], series: [] },
    "val",
    "score",
  )
  assert.equal((renamedPatch.chartInput as { columns: Record<string, string> }).columns.value, "score")
  assert.deepEqual((renamedPatch.chartFields as { values: string[] }).values, ["score"])
  assert.equal((renamedPatch.sort as { field: string }).field, "score")

  const deletedPatch = deleteChartColumnData(
    { ...barLayer.chart!.data, ...renamedPatch },
    schema,
    { name: [{ field: "cat" }], value: [{ field: "score", aggregation: "avg" }], series: [] },
    "cat",
  )
  assert.equal((deletedPatch.chartInput as { columns: Record<string, string> }).columns.name, "")
  assert.equal((deletedPatch.chartFields as { category: string }).category, "")
  const deletedRes = resolveLayerChartState(makeChartLayer("bg1", "barGrouped", deletedPatch.rows as Record<string, unknown>[], {}, deletedPatch))
  assert.equal(deletedRes.missingRequiredSlots, true)
  assert.deepEqual(deletedRes.resolvedRows, [])
})

test("M4 R2 Fix 6: element-click trigger matching, allItems, cancelTrigger, order, and 20 actions", async () => {
  const rules: InteractionRule[] = [
    { id: "r1", enabled: true, trigger: "element-click", allItems: "all", cancelTrigger: false, action: "switch-state", target: "__self__", targetStateId: "s1", order: "parallel", delayMs: 0 },
    { id: "r2", enabled: true, trigger: "element-click", allItems: "East", cancelTrigger: true, action: "update-param", target: "__self__", actionPayload: "region=East", order: "sequential", delayMs: 0 },
    { id: "r3", enabled: true, trigger: "chartElementClick", allItems: "West", cancelTrigger: false, action: "refresh-data", target: "__self__", order: "parallel", delayMs: 0 },
  ]
  const eastMatched = matchChartElementRules(rules, "East", false)
  assert.deepEqual(eastMatched.map((r) => r.id), ["r1", "r2"])
  const eastCancelled = matchChartElementRules(rules, "East", true)
  assert.deepEqual(eastCancelled.map((r) => r.id), ["r2"])

  // Series/category compatibility
  const compatRules: InteractionRule[] = [
    { id: "rc1", enabled: true, trigger: "element-click", allItems: "series", action: "noop", target: "__self__", delayMs: 0 },
    { id: "rc2", enabled: true, trigger: "element-click", allItems: "category", action: "noop", target: "__self__", delayMs: 0 },
  ]
  assert.equal(matchChartElementRules(compatRules, "Anything", false).length, 2)

  // Order + all 20 action types execution
  const execOrder: string[] = []
  await executeInteractionRulesWithOrder(eastMatched, (rule) => {
    execOrder.push(rule.id)
  })
  assert.deepEqual(execOrder, ["r1", "r2"])

  const all20Actions = [
    "switch-state", "update-setting", "show-layer", "hide-layer", "toggle-layer",
    "control-popup", "widget-custom", "control-carousel", "refresh-data", "fullscreen-control",
    "update-param", "guest-logout", "payload-write", "clear-payload", "navigate-board",
    "open-url", "emit-event", "trigger-dev-event", "run-script", "noop",
  ]
  const handledLog: string[] = []
  for (const action of all20Actions) {
    const res = executeChartInteractionAction(
      { id: `act-${action}`, enabled: true, trigger: "element-click", action, target: "__self__", targetStateId: "s1", settingField: "title", delayMs: 0, actionPayload: action === "run-script" ? "return 1;" : action === "open-url" ? "https://example.com" : "val" },
      { layerId: "l1", seriesIndex: 0, dataIndex: 0, category: "East", numericValue: 10 },
      {
        switchState: () => handledLog.push("switch-state"),
        getLayer: () => makeChartLayer("l1", "bar", [{ name: "East", value: 10 }]),
        updateLayer: () => handledLog.push(action),
        navigateBoard: () => handledLog.push("navigate-board"),
        refreshData: () => handledLog.push("refresh-data"),
        updateParam: () => handledLog.push("update-param"),
        payloadWrite: () => handledLog.push("payload-write"),
        clearPayload: () => handledLog.push("clear-payload"),
        openUrl: () => handledLog.push("open-url"),
        controlPopup: () => handledLog.push("control-popup"),
        controlCarousel: () => handledLog.push("control-carousel"),
        widgetCustom: () => handledLog.push("widget-custom"),
        fullscreenControl: () => handledLog.push("fullscreen-control"),
        guestLogout: () => handledLog.push("guest-logout"),
        emitEvent: () => handledLog.push("emit-event"),
        triggerDevEvent: () => handledLog.push("trigger-dev-event"),
      },
    )
    assert.equal(res.handled, true, `Action ${action} should be handled`)
  }
  assert.ok(handledLog.includes("switch-state") && handledLog.includes("payload-write") && handledLog.includes("clear-payload"))
})

test("M4 R2 Fix 7-8 & 10: stateOverrides border*/panelBackground + deleteChartKeys, dataField dataSourceId, DB bridgeUrl/CSV sampleJson, and modal hydration", async () => {
  // Fix 7a: Per-state borderColor/borderWidth/borderRadius/panelBackground & deleteChartKeys reset
  const baseLayer = makeChartLayer("st-layer", "bar", [{ name: "A", value: 10 }], { title: "BaseTitle", showLegend: true })
  baseLayer.borderColor = "#111111"
  baseLayer.borderWidth = 1
  baseLayer.borderRadius = 2
  baseLayer.panelBackground = "#222222"

  const patch1 = applyStateAwareLayerPatch(baseLayer, "state-1", {
    borderColor: "#ff0000",
    borderWidth: 4,
    borderRadius: 12,
    panelBackground: "#003344",
  })
  const layerAfterBorder = { ...baseLayer, ...patch1 }
  assert.equal(layerAfterBorder.borderColor, "#111111")
  const resolvedS1 = resolveStateLayer(layerAfterBorder, "state-1")
  assert.equal(resolvedS1.borderColor, "#ff0000")
  assert.equal(resolvedS1.borderWidth, 4)
  assert.equal(resolvedS1.borderRadius, 12)
  assert.equal(resolvedS1.panelBackground, "#003344")
  assert.equal(resolveStateLayer(layerAfterBorder, "default").borderColor, "#111111")

  const patch2 = applyStateAwareLayerPatch(layerAfterBorder, "state-1", {
    chart: {
      ...layerAfterBorder.chart!,
      data: { ...layerAfterBorder.chart!.data, chart: { ...(resolvedS1.chart!.data.chart as Record<string, unknown>), title: "OverrideTitle" } },
    },
  })
  const layerWithTitleOv = { ...layerAfterBorder, ...patch2 }
  assert.equal((resolveStateLayer(layerWithTitleOv, "state-1").chart!.data.chart as Record<string, unknown>).title, "OverrideTitle")

  // Reset title via deleteChartKeys in state-1
  const resetOpts = deleteChartKeys(resolveStateLayer(layerWithTitleOv, "state-1").chart!.data.chart as Record<string, unknown>, ["title"])
  const patch3 = applyStateAwareLayerPatch(layerWithTitleOv, "state-1", {
    chart: { ...layerWithTitleOv.chart!, data: { ...layerWithTitleOv.chart!.data, chart: resetOpts } },
  })
  const layerAfterReset = { ...layerWithTitleOv, ...patch3 }
  const ovChart = ((layerAfterReset.chart!.data as Record<string, unknown>).stateOverrides as Record<string, Record<string, unknown>>)["state-1"]!.chart as Record<string, unknown>
  assert.equal(Object.hasOwn(ovChart, "title"), false)
  assert.equal((resolveStateLayer(layerAfterReset, "state-1").chart!.data.chart as Record<string, unknown>).title, "BaseTitle")

  // Fix 7b: evaluateStateConditions dataField with dataSourceId + fallback
  const dsState: DataSourceDef = {
    id: "ds-state",
    name: "StateSource",
    type: "json",
    endpoint: "",
    refreshSec: 0,
    sampleJson: JSON.stringify([{ alertLevel: "critical" }]),
    updatedAt: "",
  }
  const stateCtx = buildConditionContext({ dataSources: [dsState] })
  assert.equal(
    evaluateStateConditions(
      [{ stateId: "state-alert", autoSwitchMode: "dataField", dataSourceId: "ds-state", dataField: "alertLevel", expectedValue: "critical" }],
      [],
      stateCtx,
    ),
    "state-alert",
  )
  assert.equal(
    evaluateStateConditions(
      [{ stateId: "state-local", autoSwitchMode: "dataField", dataField: "mode", expectedValue: "hot" }],
      [{ mode: "hot" }],
      stateCtx,
    ),
    "state-local",
  )

  // Fix 8: DB endpoint fallback when bridgeUrl is empty & CSV raw sampleJson
  const csvRes = await executeDataSource({
    id: "ds-csv",
    name: "CSV",
    type: "csv",
    connectorType: "csv",
    endpoint: "",
    refreshSec: 0,
    sampleJson: "name,value\n一月,120\n二月,240",
    updatedAt: "",
  })
  assert.equal(csvRes.tables[0]?.rows.length, 2)
  assert.equal(csvRes.tables[0]?.rows[1]?.value, 240)

  const originalFetch = globalThis.fetch
  let capturedDbTarget = ""
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.body instanceof ArrayBuffer || init?.body instanceof Uint8Array) {
      const bytes = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body)
      const parsed = decodeDataProxyRequest(bytes)
      capturedDbTarget = parsed.url ?? ""
    }
    const respBytes = encodeDataProxyResponse({
      status: 200,
      headers: {},
      bodyJson: [{ name: "Row1", value: 99 }],
      elapsedMs: 3,
    })
    return new Response(respBytes.slice().buffer, {
      status: 200,
      headers: { "Content-Type": "application/x-flatbuffers" },
    })
  }) as typeof fetch
  try {
    const dbRes = await executeDataSource({
      id: "ds-db",
      name: "Oracle",
      type: "oracle",
      connectorType: "oracle",
      endpoint: "https://db-gateway.test/query",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      config: { host: "127.0.0.1", port: "1521", sql: "SELECT 1" },
    })
    assert.equal(capturedDbTarget, "https://db-gateway.test/query")
    assert.equal(dbRes.tables[0]?.rows[0]?.value, 99)
  } finally {
    globalThis.fetch = originalFetch
  }

  // Fix 10: Controlled modals hydrate fresh draft when open transitions false -> true
  for (const modalPath of [
    "backend\u200c/editor/src/components/modals/ConditionStyleModal.tsx",
    "backend\u200c/editor/src/components/modals/PropertyAnimModal.tsx",
    "backend\u200c/editor/src/components/modals/DataConditionsModal.tsx",
  ]) {
    const src = fs.readFileSync(path.resolve(process.cwd(), modalPath), "utf8")
    assert.ok(src.includes("props.open ?"), `${modalPath} should conditionally mount Body on open`)
  }
  const closedHtml = renderToStaticMarkup(
    React.createElement(ConditionStyleModal, {
      open: false,
      onOpenChange: () => {},
      enabled: false,
      rules: [],
      dataConditions: [],
      seriesCount: 1,
      initialField: "colors",
      onSave: () => {},
    }),
  )
  assert.equal(closedHtml, "")
  const closedAnimHtml = renderToStaticMarkup(
    React.createElement(PropertyAnimModal, {
      open: false,
      onOpenChange: () => {},
      fieldKey: "labelSize",
      fieldLabel: "字号",
      onSave: () => {},
    }),
  )
  assert.equal(closedAnimHtml, "")
  const closedCondHtml = renderToStaticMarkup(
    React.createElement(DataConditionsModal, {
      open: false,
      onOpenChange: () => {},
      dataConditions: [],
      dataSources: [],
      onSave: () => {},
    }),
  )
  assert.equal(closedCondHtml, "")
})

test("M4 R3 Fix 1 & 3b: rangeBar & horizontalRange value2 bindings, missingRequiredSlots, and deleteChartColumnData clears sort", () => {
  const rows = [
    { cat: "阶段1", s: 10, e: 25 },
    { cat: "阶段2", s: 30, e: 55 },
  ]
  for (const [kind, variant] of [
    ["bar", "rangeBar"],
    ["barHorizontal", "horizontalRange"],
  ] as const) {
    const baseLayer = makeChartLayer(`rb-${variant}`, kind, rows, { variant })
    const schema = getChartFieldSchema(baseLayer)
    assert.equal(schema.storageMode, "chartFields")

    const boundPatch = buildChartBindingsPatch(baseLayer.chart!.data, schema, {
      name: [{ field: "cat" }],
      value: [{ field: "s" }],
      value2: [{ field: "e" }],
    })
    assert.deepEqual((boundPatch.chartFields as { values: string[] }).values, ["s", "e"])
    assert.equal((boundPatch.chartInput as { columns: Record<string, string> }).columns.value, "s")
    assert.equal((boundPatch.chartInput as { columns: Record<string, string> }).columns.value2, "e")

    const boundLayer = makeChartLayer(`rb-${variant}`, kind, rows, { variant }, boundPatch)
    const resolved = resolveLayerChartState(boundLayer)
    assert.equal(resolved.missingRequiredSlots, false)
    assert.equal(resolved.resolvedRows.length, 2)

    const bytes = encodeChartSnapshot({
      id: boundLayer.id,
      name: boundLayer.name ?? "",
      color: "#1087e4",
      chart: resolved.chartState,
    })
    const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).unpack()
    assert.equal(snap.rows.length, 2)
    assert.deepEqual(snap.rows[0]?.values, [10, 25])
    assert.deepEqual(snap.rows[1]?.values, [30, 55])

    // Deleting required value2 column ("e") detects missingRequiredSlots and clears sort when sorting on "e"
    const sortPatch = buildChartSortPatch(
      { name: [{ field: "cat" }], value: [{ field: "s" }], value2: [{ field: "e" }] },
      "e",
      "desc",
    )
    const deletedPatch = deleteChartColumnData(
      { ...boundLayer.chart!.data, ...sortPatch },
      schema,
      { name: [{ field: "cat" }], value: [{ field: "s" }], value2: [{ field: "e" }] },
      "e",
    )
    assert.equal(deletedPatch.sort, undefined)
    assert.equal(deletedPatch.chartInputSort, "none")
    assert.equal(deletedPatch.tBarSort, "none")
    assert.equal(deletedPatch.chartInputSortBy, undefined)
    assert.equal(deletedPatch.tBarSortBy, undefined)

    const afterDeleteLayer = makeChartLayer(
      `rb-${variant}`,
      kind,
      deletedPatch.rows as Record<string, unknown>[],
      { variant },
      deletedPatch,
    )
    const afterDeleteRes = resolveLayerChartState(afterDeleteLayer)
    assert.equal(afterDeleteRes.missingRequiredSlots, true)
    assert.deepEqual(afterDeleteRes.resolvedRows, [])
  }
})

test("M4 R3 Fix 2: TwinCanvasHost.handleRawEvent update-setting JSON payload updates chart title and re-packs DTCD", () => {
  const prevDocument = (globalThis as { document?: unknown }).document
  const stubEl = () => ({
    style: {},
    append() {},
    replaceChildren() {},
    addEventListener() {},
    removeEventListener() {},
    remove() {},
  })
  ;(globalThis as { document?: unknown }).document = { createElement: stubEl }

  const canvasStub = {
    after() {},
    getContext() { return null },
    toDataURL() { return "data:image/png;base64," },
    addEventListener() {},
    removeEventListener() {},
  } as unknown as HTMLCanvasElement

  const chartLayer = makeChartLayer(
    "chart-target",
    "bar",
    [{ name: "A", value: 12 }],
    { title: "Before", legendFontSize: 12 },
  )
  chartLayer.interactions = [
    {
      id: "rule-upd",
      enabled: true,
      trigger: "element-click",
      allItems: "all",
      action: "update-setting",
      target: "__self__",
      actionPayload: '{"title":"After","legendFontSize":18}',
      delayMs: 0,
    },
  ]

  const host = new TwinCanvasHost(
    canvasStub,
    {
      mode: "preview",
      activeBoard: {
        id: "b1",
        name: "主看板",
        scene: { view: "board", background: "#000000", cuboids: [chartLayer] },
      },
    },
    () => {},
  )

  try {
    let packedSnapshot: Uint8Array | undefined
    ;(host as unknown as { instance?: { update_document(s: Uint8Array): void; free(): void } }).instance = {
      update_document(s: Uint8Array) {
        packedSnapshot = s
      },
      free() {},
    }

    const builder = new Builder(256)
    const layerIdOff = builder.createString("chart-target")
    const catOff = builder.createString("A")
    CanvasEventSnapshot.startCanvasEventSnapshot(builder)
    CanvasEventSnapshot.addKind(builder, EventKind.ChartElementClicked)
    CanvasEventSnapshot.addLayerId(builder, layerIdOff)
    CanvasEventSnapshot.addSeriesIndex(builder, 0)
    CanvasEventSnapshot.addDataIndex(builder, 0)
    CanvasEventSnapshot.addCategory(builder, catOff)
    const evOff = CanvasEventSnapshot.endCanvasEventSnapshot(builder)
    CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(builder, evOff)
    const eventBytes = builder.asUint8Array()

    ;(host as unknown as { handleRawEvent: (b: Uint8Array) => void }).handleRawEvent(eventBytes)

    const updatedLayer = host.getDocumentInput()?.activeBoard.scene.cuboids?.find((c) => c.id === "chart-target")
    assert.equal((updatedLayer?.chart?.data.chart as Record<string, unknown> | undefined)?.title, "After")
    assert.ok(packedSnapshot && packedSnapshot.byteLength > 0, "Expected update_document to receive re-packed DTCD snapshot")

    const docSnap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(packedSnapshot)).unpack()
    const dtchBytes = docSnap.activeBoard?.layers[0]?.chartSnapshot
    assert.ok(dtchBytes && dtchBytes.length > 0, "Expected DTCH bytes in re-packed layer")
    const chartSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(Uint8Array.from(dtchBytes))).unpack()
    assert.equal(chartSnap.style?.legendFontSize, 18)
  } finally {
    host.dispose()
    if (prevDocument === undefined) {
      delete (globalThis as { document?: unknown }).document
    } else {
      ;(globalThis as { document?: unknown }).document = prevDocument
    }
  }
})

test("M4 R3 Fix 3a: DataConditionsModal parses CSV sampleJson without cachedData", () => {
  const csvSource: DataSourceDef = {
    id: "ds-csv-modal",
    name: "CSVModal",
    type: "csv",
    connectorType: "csv",
    endpoint: "",
    refreshSec: 0,
    sampleJson: "region,sales\n华东,320\n华北,180",
    updatedAt: "",
  }
  const fieldsMap = resolveDataSourceFieldsMap([csvSource], [{ key: "city", value: "杭州", type: "string" }])
  assert.deepEqual(fieldsMap.get("ds-csv-modal"), ["region", "sales"])
  assert.deepEqual(fieldsMap.get("builtin:project-params"), ["city"])
})

test("M4 R4 Fix: sunburst flat id+parent preserves children & normalizes child name/value, and sankey schema is kind-independent", () => {
  const flatRows = [
    { title: "Root", total: 100, nodeId: "r1", parentId: "" },
    { title: "Child", total: 40, nodeId: "c1", parentId: "r1" },
  ]
  const baseLayer = makeChartLayer("sb-flat", "pieBasic", flatRows, { variant: "sunburst" })
  const schema = getChartFieldSchema(baseLayer)
  const patch = buildChartBindingsPatch(baseLayer.chart!.data, schema, {
    name: [{ field: "title" }],
    value: [{ field: "total" }],
    children: [],
    id: [{ field: "nodeId" }],
    parent: [{ field: "parentId" }],
  })

  const boundLayer = makeChartLayer("sb-flat", "pieBasic", flatRows, { variant: "sunburst" }, patch)
  const resolved = resolveLayerChartState(boundLayer)
  assert.equal(resolved.missingRequiredSlots, false)
  assert.equal(resolved.resolvedRows.length, 1)
  assert.equal(
    ((resolved.chartState.data.chartInput as { columns?: Record<string, string> })?.columns?.children),
    "children",
  )

  const bytes = encodeChartSnapshot({
    id: boundLayer.id,
    name: boundLayer.name ?? "",
    color: "#1087e4",
    chart: resolved.chartState,
  })
  const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).unpack()
  assert.equal(snap.rows.length, 1)
  assert.equal(snap.rows[0]?.label, "Root")
  assert.deepEqual(snap.rows[0]?.values, [100])
  assert.equal(snap.rows[0]?.children.length, 1)
  assert.equal(snap.rows[0]?.children[0]?.label, "Child")
  assert.deepEqual(snap.rows[0]?.children[0]?.values, [40])

  // Multi-level flat sunburst (grandchild normalization)
  const deepRows = [
    ...flatRows,
    { title: "Grandchild", total: 15, nodeId: "g1", parentId: "c1" },
  ]
  const deepBound = makeChartLayer("sb-deep", "pieBasic", deepRows, { variant: "sunburst" }, patch)
  const deepResolved = resolveLayerChartState(deepBound)
  const deepBytes = encodeChartSnapshot({
    id: deepBound.id,
    name: deepBound.name ?? "",
    color: "#1087e4",
    chart: deepResolved.chartState,
  })
  const deepSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(deepBytes)).unpack()
  assert.equal(deepSnap.rows[0]?.children[0]?.children.length, 1)
  assert.equal(deepSnap.rows[0]?.children[0]?.children[0]?.label, "Grandchild")
  assert.deepEqual(deepSnap.rows[0]?.children[0]?.children[0]?.values, [15])

  // Sankey schema resolution is independent of kind order (even with kind: "funnel")
  const sankeyOnFunnel = getChartFieldSchema(makeChartLayer("sk-funnel", "funnel", [], { variant: "sankey" }))
  assert.deepEqual(
    sankeyOnFunnel.slots.map((s) => s.key),
    ["source", "target", "value"],
  )
})

test("M4 R5 Fix 1-4: nested sunburst children binding, kind-independent sankey/sunburst schema, nested data.chart update-setting, and dualAxis 1-left+1-right", () => {
  // 1. Nested sunburst with custom name/value/children ("subitems") and default "children"
  const nestedRows = [
    {
      title: "Root",
      total: 100,
      subitems: [
        {
          title: "Child",
          total: 40,
          subitems: [{ title: "Grandchild", total: 15 }],
        },
      ],
    },
  ]
  const sbLayer = makeChartLayer("sb-nested", "pieBasic", nestedRows, { variant: "sunburst" })
  const sbSchema = getChartFieldSchema(sbLayer)
  const sbPatch = buildChartBindingsPatch(sbLayer.chart!.data, sbSchema, {
    name: [{ field: "title" }],
    value: [{ field: "total" }],
    children: [{ field: "subitems" }],
  })
  const sbBound = makeChartLayer("sb-nested", "pieBasic", nestedRows, { variant: "sunburst" }, sbPatch)
  const sbResolved = resolveLayerChartState(sbBound)
  assert.equal(sbResolved.missingRequiredSlots, false)
  assert.equal(
    ((sbResolved.chartState.data.chartInput as { columns?: Record<string, string> })?.columns?.children),
    "children",
  )
  const sbSnap = ChartSnapshot.getRootAsChartSnapshot(
    new ByteBuffer(
      encodeChartSnapshot({
        id: sbBound.id,
        name: sbBound.name ?? "",
        color: "#1087e4",
        chart: sbResolved.chartState,
      }),
    ),
  ).unpack()
  assert.equal(sbSnap.rows[0]?.label, "Root")
  assert.deepEqual(sbSnap.rows[0]?.values, [100])
  assert.equal(sbSnap.rows[0]?.children[0]?.label, "Child")
  assert.deepEqual(sbSnap.rows[0]?.children[0]?.values, [40])
  assert.equal(sbSnap.rows[0]?.children[0]?.children[0]?.label, "Grandchild")
  assert.deepEqual(sbSnap.rows[0]?.children[0]?.children[0]?.values, [15])

  // Nested sunburst with default "children" key + custom name/value
  const defaultChildRows = [
    {
      title: "Root",
      total: 100,
      children: [{ title: "Child", total: 40, children: [{ title: "Grandchild", total: 15 }] }],
    },
  ]
  const sbDefaultLayer = makeChartLayer("sb-nested-def", "pieBasic", defaultChildRows, { variant: "sunburst" })
  const sbDefaultPatch = buildChartBindingsPatch(sbDefaultLayer.chart!.data, sbSchema, {
    name: [{ field: "title" }],
    value: [{ field: "total" }],
    children: [{ field: "children" }],
  })
  const sbDefaultResolved = resolveLayerChartState(
    makeChartLayer("sb-nested-def", "pieBasic", defaultChildRows, { variant: "sunburst" }, sbDefaultPatch),
  )
  const sbDefaultSnap = ChartSnapshot.getRootAsChartSnapshot(
    new ByteBuffer(
      encodeChartSnapshot({
        id: "sb-nested-def",
        name: "sb",
        color: "#1087e4",
        chart: sbDefaultResolved.chartState,
      }),
    ),
  ).unpack()
  assert.equal(sbDefaultSnap.rows[0]?.children[0]?.label, "Child")
  assert.deepEqual(sbDefaultSnap.rows[0]?.children[0]?.values, [40])
  assert.equal(sbDefaultSnap.rows[0]?.children[0]?.children[0]?.label, "Grandchild")
  assert.deepEqual(sbDefaultSnap.rows[0]?.children[0]?.children[0]?.values, [15])

  // 2. getChartFieldSchema for variant "sankey" and "sunburst" across all kind values
  const allKinds: NonNullable<EditableLayer["chart"]>["kind"][] = [
    "dualAxis",
    "gauge",
    "waterball",
    "radar",
    "radarFilled",
    "bubble",
    "scatter",
    "funnel",
    "bar",
    "pie",
  ]
  for (const kind of allKinds) {
    const sankeySchema = getChartFieldSchema(makeChartLayer(`sk-${kind}`, kind, [], { variant: "sankey" }))
    assert.deepEqual(
      sankeySchema.slots.map((s) => s.key),
      ["source", "target", "value"],
      `Expected sankey slots on kind=${kind}`,
    )
    const sunburstKindSchema = getChartFieldSchema(makeChartLayer(`sb-${kind}`, kind, [], { variant: "sunburst" }))
    assert.deepEqual(
      sunburstKindSchema.slots.map((s) => s.key),
      ["name", "value", "children", "id", "parent"],
      `Expected sunburst slots on kind=${kind}`,
    )
  }

  // 3. TwinCanvasHost.handleRawEvent "update-setting" with '{"data":{"chart":{"legendFontSize":22}}}'
  const prevDocument = (globalThis as { document?: unknown }).document
  const stubEl = () => ({
    style: {},
    append() {},
    replaceChildren() {},
    addEventListener() {},
    removeEventListener() {},
    remove() {},
  })
  ;(globalThis as { document?: unknown }).document = { createElement: stubEl }
  const canvasStub = {
    after() {},
    getContext() { return null },
    toDataURL() { return "data:image/png;base64," },
    addEventListener() {},
    removeEventListener() {},
  } as unknown as HTMLCanvasElement
  const chartTarget = makeChartLayer(
    "chart-nested-upd",
    "bar",
    [{ name: "A", value: 12 }],
    { title: "KeepTitle", legendFontSize: 10 },
  )
  chartTarget.interactions = [
    {
      id: "rule-nested",
      enabled: true,
      trigger: "element-click",
      allItems: "all",
      action: "update-setting",
      target: "__self__",
      actionPayload: '{"data":{"chart":{"legendFontSize":22}}}',
      delayMs: 0,
    },
  ]
  const host = new TwinCanvasHost(
    canvasStub,
    {
      mode: "preview",
      activeBoard: {
        id: "b1",
        name: "主看板",
        scene: { view: "board", background: "#000000", cuboids: [chartTarget] },
      },
    },
    () => {},
  )
  try {
    let packedSnapshot: Uint8Array | undefined
    ;(host as unknown as { instance?: { update_document(s: Uint8Array): void; free(): void } }).instance = {
      update_document(s: Uint8Array) {
        packedSnapshot = s
      },
      free() {},
    }
    const builder = new Builder(256)
    const layerIdOff = builder.createString("chart-nested-upd")
    const catOff = builder.createString("A")
    CanvasEventSnapshot.startCanvasEventSnapshot(builder)
    CanvasEventSnapshot.addKind(builder, EventKind.ChartElementClicked)
    CanvasEventSnapshot.addLayerId(builder, layerIdOff)
    CanvasEventSnapshot.addSeriesIndex(builder, 0)
    CanvasEventSnapshot.addDataIndex(builder, 0)
    CanvasEventSnapshot.addCategory(builder, catOff)
    const evOff = CanvasEventSnapshot.endCanvasEventSnapshot(builder)
    CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(builder, evOff)
    ;(host as unknown as { handleRawEvent: (b: Uint8Array) => void }).handleRawEvent(builder.asUint8Array())

    const updatedLayer = host.getDocumentInput()?.activeBoard.scene.cuboids?.find((c) => c.id === "chart-nested-upd")
    const updatedChartOpts = updatedLayer?.chart?.data.chart as Record<string, unknown> | undefined
    assert.equal(updatedChartOpts?.legendFontSize, 22)
    assert.equal(updatedChartOpts?.title, "KeepTitle")
    assert.ok(packedSnapshot && packedSnapshot.byteLength > 0)
    const docSnap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(packedSnapshot)).unpack()
    const dtchBytes = docSnap.activeBoard?.layers[0]?.chartSnapshot
    assert.ok(dtchBytes && dtchBytes.length > 0)
    const chartSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(Uint8Array.from(dtchBytes))).unpack()
    assert.equal(chartSnap.style?.legendFontSize, 22)
  } finally {
    host.dispose()
    if (prevDocument === undefined) {
      delete (globalThis as { document?: unknown }).document
    } else {
      ;(globalThis as { document?: unknown }).document = prevDocument
    }
  }

  // 4. dualAxis bound to { name: "d", value: ["l1"], value3: ["r1"] } unpacks [10, 50] without NaN
  const dualRows = [
    { d: "D1", l1: 10, r1: 50 },
    { d: "D2", l1: 20, r1: 30 },
  ]
  const dualLayer = makeChartLayer("da-1l-1r", "dualAxis", dualRows)
  const dualSchema = getChartFieldSchema(dualLayer)
  const dualPatch = buildChartBindingsPatch(dualLayer.chart!.data, dualSchema, {
    name: [{ field: "d" }],
    value: [{ field: "l1" }],
    value3: [{ field: "r1" }],
  })
  assert.equal((dualPatch.chartInput as { columns: Record<string, string> }).columns.value2, "")
  const dualResolved = resolveLayerChartState(makeChartLayer("da-1l-1r", "dualAxis", dualRows, {}, dualPatch))
  const dualSnap = ChartSnapshot.getRootAsChartSnapshot(
    new ByteBuffer(
      encodeChartSnapshot({
        id: "da-1l-1r",
        name: "dual",
        color: "#1087e4",
        chart: dualResolved.chartState,
      }),
    ),
  ).unpack()
  assert.deepEqual(dualSnap.rows[0]?.values, [10, 50])
  assert.deepEqual(dualSnap.rows[1]?.values, [20, 30])

  // dualAxis with count aggregation + value3 sort
  const dualCountPatch = buildChartBindingsPatch(dualLayer.chart!.data, dualSchema, {
    name: [{ field: "d" }],
    value: [{ field: "l1", aggregation: "count" }],
    value3: [{ field: "r1" }],
  })
  const dualSortPatch = buildChartSortPatch(
    { name: [{ field: "d" }], value: [{ field: "l1" }], value3: [{ field: "r1" }] },
    "r1",
    "asc",
  )
  const dualCountResolved = resolveLayerChartState(
    makeChartLayer("da-cnt", "dualAxis", dualRows, {}, { ...dualCountPatch, ...dualSortPatch }),
  )
  const dualCountSnap = ChartSnapshot.getRootAsChartSnapshot(
    new ByteBuffer(
      encodeChartSnapshot({
        id: "da-cnt",
        name: "dual",
        color: "#1087e4",
        chart: dualCountResolved.chartState,
      }),
    ),
  ).unpack()
  assert.equal(dualCountSnap.rows[0]?.label, "D2")
  assert.deepEqual(dualCountSnap.rows[0]?.values, [1, 30])
  assert.equal(dualCountSnap.rows[1]?.label, "D1")
  assert.deepEqual(dualCountSnap.rows[1]?.values, [1, 50])
})

test("M4 R6: CSV multiline quoted cells, HTTP >= 400 errors, WS {{var}}/onclose, and publicSourceId fallback parity", async () => {
  // 1. Multiline quoted CSV cells + BOM
  const csv = parseCsvTextLocal('\uFEFFname,value\n"line1\nline2",42\n"ok",10')
  assert.deepEqual(csv.columns, ["name", "value"])
  assert.equal(csv.rows.length, 2)
  assert.deepEqual(csv.rows[0], { name: "line1\nline2", value: 42 })
  assert.deepEqual(csv.rows[1], { name: "ok", value: 10 })

  // 2. executeDataSource fails explicitly on HTTP >= 400
  const prevFetch = globalThis.fetch
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.body instanceof ArrayBuffer || init?.body instanceof Uint8Array) {
      const bytes = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body)
      decodeDataProxyRequest(bytes)
    }
    const respBytes = encodeDataProxyResponse({
      status: 404,
      headers: {},
      bodyText: "404 Not Found",
      elapsedMs: 1,
    })
    return new Response(respBytes.slice().buffer, {
      status: 200,
      headers: { "Content-Type": "application/x-flatbuffers" },
    })
  }) as typeof fetch
  try {
    const csv404 = await executeDataSource({
      id: "ds-404",
      name: "CSV404",
      type: "csv",
      connectorType: "csv",
      endpoint: "http://127.0.0.1:9999/missing.csv",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
    })
    assert.ok(csv404.error && csv404.error.includes("404"))
    assert.equal(csv404.status, 404)
  } finally {
    globalThis.fetch = prevFetch
  }

  // 3. WebSocket {{var}} interpolation & fast close rejection
  const prevWs = (globalThis as { WebSocket?: unknown }).WebSocket
  let openedUrl = ""
  ;(globalThis as { WebSocket?: unknown }).WebSocket = class FakeWs {
    onclose?: (ev: { code?: number }) => void
    constructor(url: string) {
      openedUrl = url
      queueMicrotask(() => {
        this.onclose?.({ code: 1006 })
      })
    }
    close() {}
  }
  try {
    const wsRes = await executeDataSource({
      id: "ds-ws",
      name: "WS",
      type: "websocket",
      connectorType: "websocket",
      endpoint: "ws://127.0.0.1:8123/stream?token={{tok}}",
      variables: { tok: "secret123" },
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
    })
    assert.equal(openedUrl, "ws://127.0.0.1:8123/stream?token=secret123")
    assert.ok(wsRes.error && wsRes.error.includes("关闭"))
  } finally {
    if (prevWs === undefined) delete (globalThis as { WebSocket?: unknown }).WebSocket
    else (globalThis as { WebSocket?: unknown }).WebSocket = prevWs
  }

  // 4. sourceMode === "public" with unset publicSourceId falls back to dataSources[0]
  const dsRemote: DataSourceDef = {
    id: "ds-remote",
    name: "RemoteDS",
    type: "json",
    endpoint: "",
    refreshSec: 0,
    sampleJson: JSON.stringify([{ name: "RemoteRow", value: 99 }]),
    updatedAt: "",
  }
  const pubUnsetLayer = makeChartLayer(
    "pub-unset",
    "bar",
    [{ name: "StaleLocal", value: 1 }],
    {},
    { sourceMode: "public" },
  )
  const resolved = resolveLayerChartState(pubUnsetLayer, { dataSources: [dsRemote] })
  assert.deepEqual(resolved.resolvedRows, [{ name: "RemoteRow", value: 99 }])
})

test("M4 R7: coerceCellByType coerces NaN/Infinity to null and dataFilter limitCount=0 yields empty rows", () => {
  assert.equal(coerceCellByType("NaN", "number"), null)
  assert.equal(coerceCellByType("Infinity", "number"), null)
  assert.equal(coerceCellByType("-Infinity", "number"), null)
  assert.equal(coerceCellByType("  ", "number"), null)
  assert.equal(coerceCellByType("0", "number"), 0)

  const rows = [
    { name: "A", value: 10 },
    { name: "B", value: 20 },
  ]
  const layer = makeChartLayer(
    "limit-zero",
    "bar",
    rows,
    {},
    { dataFilter: { enabled: true, mode: "limit", startRow: 1, limitCount: 0 } },
  )
  const resolved = resolveLayerChartState(layer)
  assert.deepEqual(resolved.resolvedRows, [])
})

test("M4 R8: executeDataSource reports JSON parse error on HTTP 200 application/json malformed body", async () => {
  const prevFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    const respBytes = encodeDataProxyResponse({
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
      bodyText: "{bad",
      elapsedMs: 2,
    })
    return new Response(respBytes.slice().buffer, {
      status: 200,
      headers: { "Content-Type": "application/x-flatbuffers" },
    })
  }) as typeof fetch

  try {
    const apiBad = await executeDataSource({
      id: "ds-api-bad-json",
      name: "BadApiJson",
      type: "api",
      connectorType: "api",
      endpoint: "http://127.0.0.1:9999/bad-json",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
    })
    assert.ok(apiBad.error && apiBad.error.includes("JSON"), `expected JSON parse error, got ${apiBad.error}`)
    assert.deepEqual(apiBad.tables, [])

    const jsonBad = await executeDataSource({
      id: "ds-json-bad-json",
      name: "BadJsonFile",
      type: "json",
      connectorType: "json",
      endpoint: "http://127.0.0.1:9999/bad.json",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
    })
    assert.ok(jsonBad.error && jsonBad.error.includes("JSON"), `expected JSON parse error, got ${jsonBad.error}`)
    assert.deepEqual(jsonBad.tables, [])
  } finally {
    globalThis.fetch = prevFetch
  }
})
