import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { ByteBuffer } from "flatbuffers"
import {
  DEFAULT_BOARD_SETTINGS,
  type EditableLayer,
  type InteractionRule,
} from "@/lib/editorTypes"
import {
  executeChartInteractionAction,
  executeInteractionRulesWithOrder,
  serializeCanvasDocument,
} from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import { encodeChartSnapshot } from "@/charts/wire"
import { ChartSnapshot } from "@/charts/protocol/chart"
import {
  filterNonChartRowsByLinkage,
  propagateSelectionTransfer,
  resolveLinkedTableLayer,
} from "@/lib/linkageSelectionRuntime"
import { resolveLayerChartState } from "@/lib/dataEngine"
import { applyKitRuntimeToLayers } from "@/kits/runtime"
import {
  collectBoardLeaveRules,
  collectComponentLeaveRules,
  resolveMap2dLinkageBindingForDrill,
  resolveMap2dLinkageBindingForRegion,
} from "@/lib/boardLifecycleTriggers"
import {
  createDefaultWhaleMap2dConfig,
  hydrateWhaleMap2dLayerData,
} from "@/lib/whaleMap2dRuntime"
import {
  collectClipboardDataDependencies,
  prepareCrossProjectPasteResult,
  writePersistedClipboard,
  type EditorClipboardPayload,
} from "@/lib/layerGroups"
import { LuaExtensionBridge } from "@/lib/luaExtensionBridge"
import { LayerInteractions } from "@/lib/layerInteractions"
import type { DataSourceDef } from "@/lib/api"

function makeLayer(id: string, patch: Partial<EditableLayer> = {}): EditableLayer {
  return {
    id,
    name: id,
    center: [0, 0, 0],
    size: [2, 1, 1],
    color: [0.22, 0.74, 0.97],
    ...patch,
  }
}

function makeDataSource(
  id: string,
  name: string,
  rows: Record<string, unknown>[],
  tables?: DataSourceDef["tables"],
): DataSourceDef {
  return {
    id,
    name,
    type: "json",
    endpoint: "",
    refreshSec: 0,
    updatedAt: "2026-01-01T00:00:00Z",
    sampleJson: JSON.stringify(rows),
    tables,
  }
}

describe("Review pass regression tests for 编辑大屏看板", () => {
  test("DEF-BOARD-24: DTCD WidgetStyle round-trips panelBackground CSS gradients & charts/wire encodes CSS gradient series", () => {
    const grad = "linear-gradient(135deg, #ff0000cc 0%, #0089ffff 100%)"
    const layer = makeLayer("grad-panel", {
      category: "text",
      presetId: "text-single",
      panelBackground: grad,
      widgetConfig: { title: "渐变标题" },
    })
    const wire = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "b1",
        name: "看板1",
        scene: { view: "board", cuboids: [layer], settings: DEFAULT_BOARD_SETTINGS },
        settings: DEFAULT_BOARD_SETTINGS,
      },
      selectedIds: [],
      showGrid: false,
      showRulers: false,
      zoom: "fit",
      panOffset: [0, 0],
    })
    const decoded = decodeCanvasDocumentToBoard(wire.snapshot)
    assert.ok(decoded)
    assert.equal(decoded.scene.cuboids?.[0]?.panelBackground, grad)

    // Chart series CSS gradient string populates ChartSeriesT gradient fields instead of failing cssColor.
    const chartBytes = encodeChartSnapshot({
      id: "c-grad",
      name: "渐变柱状图",
      color: "#38bdf8",
      chart: {
        kind: "bar",
        data: {
          rows: [
            { 类别: "A", 数值: 10 },
            { 类别: "B", 数值: 25 },
          ],
          bindings: { dimension: "类别", metrics: ["数值"] },
          chart: {
            colors: ["linear-gradient(180deg, #ff0000ff 0%, #0000ffff 100%)"],
          },
        },
      },
    })
    const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(chartBytes)).unpack()
    assert.ok(snap.series.length >= 1)
    assert.equal(snap.series[0]?.gradientStart, 0xff0000ff)
    assert.equal(snap.series[0]?.gradientEnd, 0x0000ffff)
    assert.equal(snap.series[0]?.gradientAngle, 180)
  })

  test("DEF-BOARD-16: non-chart text-table & text-metric layers filter rows by active linkage selection", () => {
    const rows = [
      { 地区: "华东", 销售额: 120 },
      { 地区: "华北", 销售额: 80 },
      { 地区: "华东", 销售额: 200 },
    ]
    const barSrc = makeLayer("bar-1", {
      category: "chart",
      chart: { kind: "bar", data: { linkage: { enabled: true, broadcastEnabled: true } } },
    })
    const boundMetricLayer = makeLayer("metric-1", {
      category: "text",
      presetId: "text-metric",
      widgetConfig: {
        linkageIn: true,
        linkageField: "地区",
        dataBinding: { sourceId: "ds-1", tableId: "t1" },
      },
    })
    const staticTableLayer = makeLayer("tbl-1", {
      category: "text",
      presetId: "text-table",
      widgetConfig: {
        linkageIn: true,
        textColumns: ["地区", "销售额"],
        textRows: [
          ["华东", "120"],
          ["华北", "80"],
          ["华东", "200"],
        ],
      },
    })
    const linkage = [
      {
        sourceLayerId: "bar-1",
        categoryField: "地区",
        categoryValue: "华东",
        publicSourceId: "ds-1",
        publicTableId: "t1",
        sourceMode: "public" as const,
      },
    ]
    const allLayers = [barSrc, boundMetricLayer, staticTableLayer]
    const filtered = filterNonChartRowsByLinkage(boundMetricLayer, rows, linkage, allLayers)
    assert.equal(filtered.applied, true)
    assert.equal(filtered.rows.length, 2)
    assert.deepEqual(
      filtered.rows.map((r) => r["销售额"]),
      [120, 200],
    )

    const resolvedTable = resolveLinkedTableLayer(staticTableLayer, linkage, allLayers)
    assert.equal(resolvedTable.widgetConfig?.textRows?.length, 2)
    assert.deepEqual(resolvedTable.widgetConfig?.textRows?.[1], ["华东", "200"])
  })

  test("DEF-BOARD-17 / DEF-BOARD-18 / DEF-LINK-01: selection transfer highlights chart rows without dropping rows, clears tab on withdraw, and falls back buttons-v2 activeKey", () => {
    const sourceChart = makeLayer("bar-src", {
      category: "chart",
      chart: {
        kind: "bar",
        data: {
          selectionPass: { enabled: true, selectionOut: true, mode: "all" },
          rows: [
            { 城市: "北京", 值: 10 },
            { 城市: "上海", 值: 20 },
          ],
          bindings: { dimension: "城市", metrics: ["值"] },
        },
      },
    })
    const targetChart = makeLayer("bar-dst", {
      category: "chart",
      chart: {
        kind: "bar",
        data: {
          selectionPass: { enabled: true, selectionIn: true, mode: "all" },
          rows: [
            { 城市: "北京", 值: 100 },
            { 城市: "上海", 值: 200 },
          ],
          bindings: { dimension: "城市", metrics: ["值"] },
        },
      },
    })
    const targetTabs = makeLayer("tab-dst", {
      category: "control",
      presetId: "control-tabs",
      widgetConfig: {
        selectionIn: true,
        options: ["北京", "上海"],
      },
    })

    const applied = propagateSelectionTransfer({
      sourceLayer: sourceChart,
      selection: { 城市: "上海" },
      allLayers: [sourceChart, targetChart, targetTabs],
    })
    assert.deepEqual(applied.chartHighlightIndicesByLayerId.get("bar-dst"), [1])
    assert.equal(applied.tabIndexByLayerId.get("tab-dst"), 1)

    // Receiving chart gets transient highlight colorCondition without removing any rows.
    const transfer = applied.selectionTransferByLayerId.get("bar-dst")
    assert.ok(transfer)
    const dstWithTransfer: EditableLayer = {
      ...targetChart,
      widgetConfig: { ...targetChart.widgetConfig, activeSelectionTransfer: transfer },
    }
    const resolvedChart = resolveLayerChartState(dstWithTransfer, { dataSources: [] })
    assert.ok(resolvedChart)
    assert.equal((resolvedChart.chartState.data.rows as unknown[]).length, 2)
    const chartStyle = (resolvedChart.chartState.data.chart ?? {}) as Record<string, unknown>
    const colorConds = chartStyle.colorConditions as Array<Record<string, unknown>> | undefined
    assert.ok(Array.isArray(colorConds) && colorConds.length >= 1)
    assert.deepEqual(colorConds[0]?.matchedRows, [1])

    // Withdrawal explicitly emits `null` for tabIndexByLayerId so target resets cleanly.
    const withdrawn = propagateSelectionTransfer({
      sourceLayer: sourceChart,
      selection: null,
      allLayers: [sourceChart, targetChart, targetTabs],
    })
    assert.equal(withdrawn.tabIndexByLayerId.get("tab-dst"), null)

    // buttons-v2 falls back to activeIndexByLayerId when activeKeyByLayerId text doesn't match label.
    const btnKit = makeLayer("btn-kit", {
      category: "suite",
      control: {
        kind: "tabs",
        items: [{ label: "北京" }, { label: "上海" }],
        active: 0,
        value: "北京",
      } as EditableLayer["control"],
      kit: {
        templateId: "buttons-v2",
        widgetType: "widget.group.buttons-v2",
        source: {
          type: "widget.group.buttons-v2",
          uid: "u-btn",
          options: {
            "buttons-data": [
              { name: "北京", value: "bj" },
              { name: "上海", value: "sh" },
            ],
          },
        },
      },
    })
    const appliedKit = applyKitRuntimeToLayers([btnKit], {
      activeKeyByLayerId: { "btn-kit": "sh" },
      activeIndexByLayerId: { "btn-kit": 1 },
    })
    assert.equal(appliedKit[0]?.kit?.activeItemIndex, 1)
    assert.equal(appliedKit[0]?.control?.active, 1)
  })

  test("DEF-BOARD-20: trigger-dev-event targets rule.target (not clicked sourceId), marks implicitSelf, and dispatchElementEvent reports subscriber match", () => {
    const emitted: Array<{ eventName: string; payload: unknown; targetId?: string; implicitSelf?: boolean }> = []
    const rule: InteractionRule = {
      id: "r-dev-1",
      enabled: true,
      trigger: "click",
      action: "trigger-dev-event",
      target: "target-comp-2",
      delayMs: 0,
      eventName: "customPing",
      actionPayload: '{"v":42}',
    }
    executeChartInteractionAction(
      rule,
      { layerId: "btn-src-1", seriesIndex: 0, dataIndex: 0, category: "A" },
      {
        triggerDevEvent: (eventName, payload, targetId, implicitSelf) => {
          emitted.push({ eventName, payload, targetId, implicitSelf })
        },
      },
    )
    assert.equal(emitted.length, 1)
    assert.equal(emitted[0]?.eventName, "customPing")
    assert.equal(emitted[0]?.targetId, "target-comp-2")
    assert.equal(emitted[0]?.payload, '{"v":42}')
    assert.equal(emitted[0]?.implicitSelf, false)

    // Empty / __self__ target marks implicitSelf = true in LayerInteractions.run.
    const selfBtn = makeLayer("btn-src-1", {
      interactions: [
        {
          id: "r-dev-self",
          enabled: true,
          trigger: "click",
          action: "trigger-dev-event",
          target: "__self__",
          delayMs: 0,
          eventName: "pingSelf",
        },
      ],
    })
    const interactionState = new LayerInteractions()
    const selfRes = interactionState.run(
      {
        mode: "preview",
        activeRole: "board",
        activeBoard: {
          id: "b1",
          name: "看板1",
          scene: { view: "board", cuboids: [selfBtn], settings: DEFAULT_BOARD_SETTINGS },
          settings: DEFAULT_BOARD_SETTINGS,
        },
      },
      "btn-src-1",
      "click",
    )
    assert.equal(selfRes.effects.length, 1)
    assert.equal(selfRes.effects[0]?.type, "emitEvent")
    if (selfRes.effects[0]?.type === "emitEvent") {
      assert.equal(selfRes.effects[0].implicitSelf, true)
    }

    // LuaExtensionBridge.dispatchElementEvent returns false when no subscriber matches.
    const bridge = new LuaExtensionBridge(
      {
        startScript: () => {},
        stopScript: () => {},
        dispatchEvent: () => {},
        postMessage: () => {},
        onReply: () => () => {},
      } as unknown as ConstructorParameters<typeof LuaExtensionBridge>[0],
      {
        getProjectSnapshot: () => ({ id: "p1", name: "P1", boards: [], activeBoardId: "b1", layers: [], params: {} }),
        getSceneNodesSnapshot: () => ({}),
        writeLayerOption: () => {},
        applyLinkage: () => {},
        withdrawLinkage: () => {},
        readData: () => null,
      },
    )
    try {
      assert.equal(bridge.hasElementListener("target-comp-2", "customPing"), false)
      assert.equal(bridge.dispatchElementEvent("target-comp-2", "customPing", { v: 1 }), false)
    } finally {
      bridge.dispose()
    }
  })

  test("DEF-BOARD-27: Map2D linkage binding extracts clean column name + publicSourceId/publicTableId", () => {
    const drillBinding = resolveMap2dLinkageBindingForDrill(1, {
      baseProvinceField: "ds-map:sheet-cn::省份",
    })
    assert.ok(drillBinding)
    assert.equal(drillBinding.field, "省份")
    assert.equal(drillBinding.publicSourceId, "ds-map")
    assert.equal(drillBinding.publicTableId, "sheet-cn")

    const regionBinding = resolveMap2dLinkageBindingForRegion("310000", {
      baseCityField: "ds-sales|tbl-area::城市",
    })
    assert.equal(regionBinding.field, "城市")
    assert.equal(regionBinding.publicSourceId, "ds-sales")
    assert.equal(regionBinding.publicTableId, "tbl-area")
  })

  test("DEF-BOARD-28 / DEF-CHART-05: Map2D cross-source direct-judge filter evaluates external source table", () => {
    const cfg = createDefaultWhaleMap2dConfig()
    cfg.dataBindings = {
      markerLocationField: "ds-pts::city",
      markerNameField: "ds-pts::name",
    }
    const mapLayer = makeLayer("map-1", {
      category: "map",
      presetId: "map-whale-2d",
      widgetConfig: {
        content: JSON.stringify({ __whaleMap2d: cfg }),
        dataFilterMode: "direct-judge",
        dataFilterSourceId: "ds-gate:tbl-flag",
        dataFilterField: "status",
        dataFilterOperator: "eq",
        dataFilterValue: "ON",
      },
    })
    const ptSource = {
      id: "ds-pts",
      name: "点位表",
      tables: [{ id: "t1", name: "点位", rows: [{ name: "站点A", city: "121.5,31.2" }] }],
    }
    const gatePass = {
      id: "ds-gate",
      name: "状态表",
      tables: [{ id: "tbl-flag", name: "开关", rows: [{ status: "ON" }] }],
    }
    const gateBlock = {
      id: "ds-gate",
      name: "状态表",
      tables: [{ id: "tbl-flag", name: "开关", rows: [{ status: "OFF" }] }],
    }

    const hydratedPass = hydrateWhaleMap2dLayerData(mapLayer, { dataSources: [ptSource, gatePass] })
    const passMarkers = JSON.parse(hydratedPass.widgetConfig?.content ?? "{}").__whaleMap2d.markers as Array<{
      name?: string
    }>
    assert.equal(passMarkers.length, 1)
    assert.equal(passMarkers[0]?.name, "站点A")

    const hydratedBlock = hydrateWhaleMap2dLayerData(mapLayer, { dataSources: [ptSource, gateBlock] })
    const blockMarkers = JSON.parse(hydratedBlock.widgetConfig?.content ?? "{}").__whaleMap2d.markers as unknown[]
    assert.equal(blockMarkers.length, 0)
  })

  test("DEF-BOARD-32: collectBoardLeaveRules / collectComponentLeaveRules & AbortSignal cancels delayed interaction rules", async () => {
    const boardRules: InteractionRule[] = [
      { id: "r1", enabled: true, trigger: "board-enter", action: "toggle-visible", target: "l1", delayMs: 0 },
      { id: "r2", enabled: true, trigger: "board-leave", action: "toggle-visible", target: "l1", delayMs: 0 },
    ]
    assert.deepEqual(
      collectBoardLeaveRules(boardRules).map((r) => r.id),
      ["r2"],
    )

    const compLayer = makeLayer("c1", {
      interactions: [
        { id: "c-enter", enabled: true, trigger: "componentEnter", action: "toggle-visible", target: "c1", delayMs: 0 },
        { id: "c-leave", enabled: true, trigger: "componentLeave", action: "toggle-visible", target: "c1", delayMs: 0 },
      ],
    })
    assert.deepEqual(
      collectComponentLeaveRules(compLayer).map((r) => r.id),
      ["c-leave"],
    )

    const ac = new AbortController()
    const fired: string[] = []
    const delayedRule: InteractionRule = {
      id: "r-delay",
      enabled: true,
      trigger: "click",
      action: "update-param",
      target: "__board__",
      delayMs: 80,
      actionPayload: JSON.stringify({ key: "k", value: "v" }),
    }
    const p = executeInteractionRulesWithOrder(
      [delayedRule],
      (rule) => {
        fired.push(rule.id)
      },
      { honorDelayMs: true, signal: ac.signal },
    )
    ac.abort()
    await p
    assert.equal(fired.length, 0, "aborted delayed interaction must not execute after board switch")
  })

  test("DEF-BOARD-37 / DEF-BOARD-38: cross-project clipboard scans all 6 binding paths, strips stateConfigs/dangling sources, remaps colliding ds.id, and flags QuotaExceededError", () => {
    const ds1 = makeDataSource("ds-shared", "业务表", [{ k: "A", v: 1 }], [
      { id: "tbl-sheet2", name: "Sheet2", rows: [{ k: "A", v: 1 }], columns: ["k", "v"] },
    ])
    const ds2 = makeDataSource("ds-map", "地图源", [{ name: "北京", lat: 39.9, lng: 116.4 }])
    const ds3 = makeDataSource("ds-state", "状态源", [{ flag: 1 }])

    const complexLayer = makeLayer("l-complex", {
      category: "chart",
      chart: {
        kind: "bar",
        data: {
          publicSourceId: "ds-shared",
          sourceMode: "public",
          rows: [{ k: "A", v: 1 }],
        },
      },
      widgetConfig: {
        content: JSON.stringify({
          __whaleMap2d: {
            dataBindings: { markers: { nameField: "ds-map::name" } },
          },
        }),
        dataFilterTableId: "tbl-sheet2",
        stateConfigs: {
          s1: {
            conditionId: "cond-proj-a",
            autoSwitchMode: "condition",
            conditionField: "ds-state::flag",
          },
        },
        optionRoleMeta: {
          relatedFields: {
            title: { key: "title", label: "标题", boundField: "ds-shared|tbl-sheet2::k" },
          },
          conditionStyles: {
            color: {
              key: "color",
              label: "颜色",
              branches: [
                { id: "b-cond", conditionId: "cond-proj-a", value: "#ff0000" },
                { id: "b-direct", conditionId: "__direct__", value: "#00ff00" },
              ],
            },
          },
        },
      } as EditableLayer["widgetConfig"],
      interactions: [
        { id: "i-nav", enabled: true, trigger: "click", action: "navigate-board", target: "b-other", delayMs: 0 },
        { id: "i-self", enabled: true, trigger: "click", action: "toggle-visible", target: "__self__", delayMs: 0 },
      ],
    })

    const deps = collectClipboardDataDependencies([complexLayer], [ds1, ds2, ds3])
    const foundIds = new Set(deps.referencedDataSources.map((d) => d.id))
    assert.ok(foundIds.has("ds-shared"), "must detect chart + optionRoleMeta + tableId source")
    assert.ok(foundIds.has("ds-map"), "must detect __whaleMap2d.dataBindings source")
    assert.ok(foundIds.has("ds-state"), "must detect stateConfigs conditionField source")

    const payload: EditorClipboardPayload = {
      mode: "2d",
      layers: [complexLayer],
      sourceProjectId: "proj-a",
      copiedAt: Date.now(),
      referencedDataSources: deps.referencedDataSources,
      hasDataFieldOrConditionRefs: deps.hasDataFieldOrConditionRefs,
    }

    // 1) Choosing "确认" (includeDataSources: true) remaps colliding `ds-shared` id in Project B
    //    and preserves `__direct__` conditionStyle while stripping project-A condition refs.
    const projBExisting = [makeDataSource("ds-shared", "项目B同名ID表", [{ x: 99 }])]
    const resKeep = prepareCrossProjectPasteResult({
      pastedLayers: [structuredClone(complexLayer)],
      payload,
      includeDataSources: true,
      existingDataSources: projBExisting,
    })
    assert.equal(resKeep.renamedSources.length, 1)
    const remappedId = resKeep.renamedSources[0]!.newId
    assert.notEqual(remappedId, "ds-shared")
    const keptChartData = resKeep.layers[0]?.chart?.data as Record<string, unknown> | undefined
    assert.equal(keptChartData?.publicSourceId, remappedId)
    const keptBranches = resKeep.layers[0]!.widgetConfig?.optionRoleMeta?.conditionStyles?.color?.branches ?? []
    assert.deepEqual(
      keptBranches.map((b) => b.id),
      ["b-direct"],
      "direct judge branch must be preserved while project-local condition branch is stripped",
    )
    const keptStateCfg = (resKeep.layers[0]!.widgetConfig as Record<string, unknown>).stateConfigs as Record<
      string,
      Record<string, unknown>
    >
    assert.equal(keptStateCfg.s1?.conditionId, undefined)
    assert.deepEqual(
      resKeep.layers[0]!.interactions?.map((i) => i.id),
      ["i-self"],
    )

    // 2) Choosing "否" (includeDataSources: false) strips dangling external publicSourceId.
    const resDrop = prepareCrossProjectPasteResult({
      pastedLayers: [structuredClone(complexLayer)],
      payload,
      includeDataSources: false,
      existingDataSources: projBExisting,
    })
    const droppedChartData = resDrop.layers[0]?.chart?.data as Record<string, unknown> | undefined
    assert.equal(droppedChartData?.publicSourceId, undefined)
    assert.equal(droppedChartData?.sourceMode, "local")

    // 3) writePersistedClipboard reports quotaExceeded when localStorage throws QuotaExceededError.
    const throwingStorage = {
      setItem: () => {
        const err = new Error("Storage quota exceeded")
        err.name = "QuotaExceededError"
        throw err
      },
    }
    const writeRes = writePersistedClipboard(payload, throwingStorage)
    assert.equal(writeRes.ok, false)
    assert.equal(writeRes.quotaExceeded, true)
  })
})
