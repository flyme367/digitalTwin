import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { DataConditionDef, DataSourceDef } from "@/lib/api"
import {
  buildConditionContext,
  evaluateStateConditions,
  applyUniversalRowFilter,
  applyStateAwareLayerPatch,
  resolveStateLayer,
} from "@/lib/dataEngine"
import { buildAutoSwitchConfigList, extractLayerRowsForStateEval } from "@/lib/componentStates"
import type { EditableLayer } from "@/lib/editorTypes"
import {
  collectClipboardDataDependencies,
  prepareCrossProjectPasteResult,
} from "@/lib/layerGroups"
import {
  LayerInteractions,
  interpolateParamTemplate,
} from "@/lib/layerInteractions"
import {
  evaluateUniversalLinkage,
  propagateSelectionTransfer,
  resolveLinkedImageLayer,
} from "@/lib/linkageSelectionRuntime"
import {
  applyOptionPropertyValue,
  evaluateOptionRoleOverrides,
} from "@/lib/optionRoleRuntime"
import { filteredKitRows } from "@/kits/chartAdapter"

function makeLayer(overrides: Partial<EditableLayer> = {}): EditableLayer {
  return {
    id: overrides.id ?? "layer-1",
    name: overrides.name ?? "图层1",
    center: overrides.center ?? [0, 0, 0],
    size: overrides.size ?? [200, 1, 60],
    color: overrides.color ?? [1, 1, 1],
    ...overrides,
  }
}

function makeDs(id: string, name: string, rows: Record<string, unknown>[]): DataSourceDef {
  return {
    id,
    name,
    type: "static",
    connectorType: "excel",
    endpoint: "",
    refreshSec: 0,
    sampleJson: JSON.stringify(rows),
    updatedAt: new Date().toISOString(),
    config: {},
    tables: [{ id: `${id}-t1`, name: "sheet1", columns: Object.keys(rows[0] ?? {}), rows }],
  }
}

describe("M1.1 Cross-project copy/paste data sources (bciqk8)", () => {
  it("collects real Chart publicSourceId, Kit __dt_public_source_id, and 3D twinScene dataBindings", () => {
    const dsChart = makeDs("ds-chart", "销售表", [{ city: "杭州", value: 42 }])
    const dsKit = makeDs("ds-kit", "员工表", [{ 姓名: "小张", 年龄: 28 }])
    const dsTwin = makeDs("ds-twin", "设备表", [{ id: "dev-1", status: "ok" }])

    const chartLayer = makeLayer({
      id: "c1",
      category: "chart",
      chart: {
        kind: "barGrouped",
        data: {
          sourceMode: "public",
          publicSourceId: "ds-chart",
          fieldBindings: { name: [{ field: "city" }] },
          colorConditions: [
            { id: "cc1", conditionId: "cond-named", color: "#ff0000", mode: "value", op: ">", value: 10, series: 0 },
            { id: "cc2", conditionId: "__direct__", color: "#00ff00", mode: "value", op: "<=", value: 10, series: 0 },
          ],
        },
      } as unknown as EditableLayer["chart"],
    })
    const kitLayer = makeLayer({
      id: "k1",
      category: "control",
      kit: {
        widgetType: "widget.basic.table-v3",
        source: {
          type: "widget.basic.table-v3",
          options: {
            __dt_public_source_id: "ds-kit",
            "filter-condition": "data-condition",
            "filter-condition-select": "cond-kit",
          },
        },
      } as unknown as EditableLayer["kit"],
    })
    const twinLayer = makeLayer({
      id: "t1",
      category: "3d",
      twinScene: {
        schemaVersion: 1,
        nodes: [],
        cuboids: [],
        dataBindings: [
          {
            id: "b1",
            sourceId: "ds-twin",
            targetNodeId: "n1",
            dataFilterConditionId: "cond-3d",
            fieldMappings: [{ sourceField: "status", targetProp: "color", styleConditionId: "cond-style" }],
          },
        ],
      } as unknown as EditableLayer["twinScene"],
    })

    const deps = collectClipboardDataDependencies([chartLayer, kitLayer, twinLayer], [dsChart, dsKit, dsTwin])
    assert.equal(deps.hasDataFieldOrConditionRefs, true)
    assert.deepEqual(
      deps.referencedDataSources.map((d) => d.id).sort(),
      ["ds-chart", "ds-kit", "ds-twin"],
    )

    const pasted = prepareCrossProjectPasteResult({
      pastedLayers: [chartLayer, kitLayer, twinLayer],
      payload: {
        mode: "2d",
        layers: [chartLayer, kitLayer, twinLayer],
        sourceProjectId: "proj-a",
        referencedDataSources: deps.referencedDataSources,
        hasDataFieldOrConditionRefs: true,
      },
      existingDataSources: [],
      includeDataSources: true,
    })
    assert.equal(pasted.nextDataSources.length, 3)
    const pastedChartConds = (pasted.layers[0]!.chart!.data as Record<string, unknown>).colorConditions as Array<Record<string, unknown>>
    assert.equal(pastedChartConds.length, 1, "named conditionId stripped, direct branch retained")
    assert.equal(pastedChartConds[0]!.conditionId, "__direct__")
    const pastedKitOpts = pasted.layers[1]!.kit!.source.options as Record<string, unknown>
    assert.equal(pastedKitOpts["filter-condition-select"], undefined)
    assert.equal(pastedKitOpts["filter-condition"], "no-condition")
    const pastedTwinBinding = pasted.layers[2]!.twinScene!.dataBindings![0] as unknown as Record<string, unknown>
    assert.equal(pastedTwinBinding.dataFilterConditionId, undefined)
  })
})

describe("M1.2 Option-role runtime: dynamic data items & condition styles (kz7tve / rf0br9imeidwb6b2)", () => {
  it("applies relatedFields dynamic override and conditionStyles with direct branch & fallback", () => {
    const ds = makeDs("ds-alert", "告警表", [{ status: 1, label: "设备异常" }])
    const conds: DataConditionDef[] = [
      {
        id: "cond-err",
        name: "异常",
        groups: [{ id: "g1", rules: [{ id: "r1", sourceId: "$current", field: "status", operator: "=", value: "1", selector: "any", index: 1 }] }],
      } as unknown as DataConditionDef,
    ]
    const ctx = buildConditionContext({
      dataSources: [ds],
      resolvedTablesBySourceId: new Map(),
      dataConditions: conds,
      projectParams: [],
    })
    const layer = makeLayer({
      category: "text",
      widgetConfig: {
        content: "默认文本",
        optionRoleMeta: {
          relatedFields: {
            text: { key: "text", label: "文本", boundSourceId: "ds-alert", boundField: "label" },
          },
          conditionStyles: {
            color: {
              branches: [
                { id: "br1", conditionId: "cond-err", value: "#ff0000" },
                { id: "br2", conditionId: "__direct__", directField: "status", directOperator: "eq", directValue: "0", value: "#00ff00" },
              ],
              fallbackValue: "#ffff00",
            },
          },
        },
      },
    })

    const errResolved = evaluateOptionRoleOverrides(layer, { dataSources: [ds], dataConditions: conds, conditionContext: ctx })
    assert.equal(errResolved.widgetConfig?.content, "设备异常")
    assert.equal((errResolved.widgetConfig as Record<string, unknown>)?.textColor, "#ff0000")

    const okResolved = evaluateOptionRoleOverrides(layer, {
      dataSources: [ds],
      dataConditions: conds,
      conditionContext: ctx,
      layerRows: [{ status: 0, label: "运行正常" }],
    })
    assert.equal(okResolved.widgetConfig?.content, "运行正常")
    assert.equal((okResolved.widgetConfig as Record<string, unknown>)?.textColor, "#00ff00")

    const fallbackResolved = evaluateOptionRoleOverrides(layer, {
      dataSources: [ds],
      dataConditions: conds,
      conditionContext: ctx,
      layerRows: [{ status: 2, label: "待机" }],
    })
    assert.equal((fallbackResolved.widgetConfig as Record<string, unknown>)?.textColor, "#ffff00")

    const styledPanel = applyOptionPropertyValue(makeLayer({ opacity: 1 }), "opacity", 50)
    assert.equal(styledPanel.opacity, 0.5)
  })
})

describe("M1.3 Universal data filtering (yeeirloyug4loweg)", () => {
  it("filters kit rows via data-row, data-rows (start + count), direct-judge, and data-condition", () => {
    const sampleRows = [
      { name: "A", val: 10 },
      { name: "B", val: 25 },
      { name: "C", val: 40 },
      { name: "D", val: 5 },
    ]
    const conds: DataConditionDef[] = [
      {
        id: "c-high",
        name: "大于20",
        groups: [{ id: "g1", rules: [{ id: "r1", sourceId: "$current", field: "val", operator: ">", value: "20", selector: "each", index: 1 }] }],
      } as unknown as DataConditionDef,
    ]
    const ctx = buildConditionContext({
      dataSources: [],
      resolvedTablesBySourceId: new Map(),
      dataConditions: conds,
      projectParams: [],
    })
    const makeKit = (opts: Record<string, unknown>) => ({
      type: "widget.basic.table-v3",
      privateData: { rows: sampleRows },
      options: { filter: true, ...opts },
    })

    assert.deepEqual(
      filteredKitRows(makeKit({ "filter-condition": "data-row", "filter-data-row-num": 2 }), ctx).map((r) => r.name),
      ["B"],
    )
    assert.deepEqual(
      filteredKitRows(
        makeKit({ "filter-condition": "data-rows", "filter-data-start-rows-num": 2, "filter-data-rows": 2 }),
        ctx,
      ).map((r) => r.name),
      ["B", "C"],
    )
    assert.deepEqual(
      filteredKitRows(
        makeKit({
          "filter-condition": "direct-judge",
          "filter-table-field": "val",
          "filter-table-field-condition": "gte",
          "filter-table-field-value": "25",
        }),
        ctx,
      ).map((r) => r.name),
      ["B", "C"],
    )
    assert.deepEqual(
      filteredKitRows(
        makeKit({ "filter-condition": "data-condition", "filter-condition-select": "c-high" }),
        ctx,
      ).map((r) => r.name),
      ["B", "C"],
    )
    assert.deepEqual(
      applyUniversalRowFilter(sampleRows, { enabled: true, mode: "limit", startRow: 3, limitCount: 2 }, ctx).map((r) => r.name),
      ["C", "D"],
    )
  })
})

describe("M1.4 Linkage, selection transfer & image swap (ys0ky2 / vfpdcahvrr16matg / 7fqlfz27ffu0 / qtgqtt)", () => {
  it("enforces strict cross-source matching on identical field name only", () => {
    const src = makeLayer({ id: "src-map", widgetConfig: { linkageOut: true } })
    const tgt = makeLayer({ id: "tgt-chart", widgetConfig: { linkageIn: true, linkageField: "otherCol" } })
    const mismatchRows = [{ otherCol: "浙江省", val: 1 }]
    const matchRows = [{ 一级地点: "浙江省", val: 2 }]

    assert.equal(
      evaluateUniversalLinkage(
        tgt,
        mismatchRows,
        [{ sourceLayerId: "src-map", sourceMode: "public", publicSourceId: "ds-1", categoryField: "一级地点", categoryValue: "浙江省" }],
        [src, tgt],
        { sourceMode: "public", publicSourceId: "ds-2", targetCategoryCol: "otherCol" },
      ).rows.length,
      0,
    )
    assert.equal(
      evaluateUniversalLinkage(
        tgt,
        matchRows,
        [{ sourceLayerId: "src-map", sourceMode: "public", publicSourceId: "ds-1", categoryField: "一级地点", categoryValue: "浙江省" }],
        [src, tgt],
        { sourceMode: "public", publicSourceId: "ds-2", targetCategoryCol: "otherCol" },
      ).rows.length,
      1,
    )
  })

  it("propagates Dropdown -> Switchable Group Panel & Menu applySelection/withdrawSelection -> Table", () => {
    const dropdown = makeLayer({
      id: "dd-1",
      category: "control",
      kit: {
        widgetType: "widget.basic.dropdown-v2",
        source: { type: "widget.basic.dropdown-v2", options: { "selection-out": true } },
      } as unknown as EditableLayer["kit"],
    })
    const panelTab = makeLayer({
      id: "tab-1",
      category: "control",
      kit: {
        widgetType: "widget.group.panel-tab",
        source: {
          type: "widget.group.panel-tab",
          options: {
            "selection-in": true,
            "relationship-field": "城市",
            "panel-button-name": ["北京", "上海", "杭州"],
          },
        },
      } as unknown as EditableLayer["kit"],
    })
    const menu = makeLayer({
      id: "menu-1",
      category: "control",
      kit: {
        widgetType: "widget.group.buttons-v2",
        source: { type: "widget.group.buttons-v2", options: { "selection-out": true } },
      } as unknown as EditableLayer["kit"],
    })
    const table = makeLayer({
      id: "tbl-1",
      category: "control",
      kit: {
        widgetType: "widget.basic.table-v3",
        source: {
          type: "widget.basic.table-v3",
          options: { "selection-in": true },
          privateData: { rows: [{ 姓名: "小李" }, { 姓名: "小张" }] },
        },
      } as unknown as EditableLayer["kit"],
    })

    const ddProp = propagateSelectionTransfer({
      sourceLayer: dropdown,
      selection: { 城市: "杭州" },
      allLayers: [dropdown, panelTab],
    })
    assert.equal(ddProp.tabIndexByLayerId.get("tab-1"), 2)

    const luaApply = propagateSelectionTransfer({
      sourceLayer: menu,
      selection: { 姓名: "小张" },
      allLayers: [menu, table],
      forceAllowOutgoing: true,
    })
    assert.equal(luaApply.activeRowIndexByLayerId.get("tbl-1"), 1)

    const luaWithdraw = propagateSelectionTransfer({
      sourceLayer: menu,
      selection: null,
      allLayers: [menu, table],
      forceAllowOutgoing: true,
    })
    assert.equal(luaWithdraw.activeRowIndexByLayerId.get("tbl-1"), null)
  })

  it("swaps linked image URL on map region linkage selection", () => {
    const mapLayer = makeLayer({ id: "m1", category: "map", widgetConfig: { linkageOut: true } })
    const imgLayer = makeLayer({
      id: "img1",
      category: "media",
      media: { kind: "image", srcs: ["/old.png"] } as EditableLayer["media"],
      widgetConfig: { linkageIn: true, dataFilterTableId: "ds-img" },
    })
    const dsImg = makeDs("ds-img", "地区图", [
      { 一级地点: "浙江省", 图片: "https://example.com/zj.png" },
      { 一级地点: "安徽省", 图片: "https://example.com/ah.png" },
    ])
    const swapped = resolveLinkedImageLayer(
      imgLayer,
      [{ sourceLayerId: "m1", categoryField: "一级地点", categoryValue: "浙江省" }],
      [mapLayer, imgLayer],
      [dsImg],
    )
    assert.equal(swapped.media?.srcs?.[0], "https://example.com/zj.png")
  })
})

describe("M1.5 Multi-state per-state data isolation & multi-condition (dco9tw)", () => {
  it("isolates chart data rows and kit options per state and evaluates multiple conditions", () => {
    const baseChart = makeLayer({
      id: "ch1",
      category: "chart",
      chart: { kind: "barGrouped", data: { rows: [{ name: "A", val: 1 }], chart: { title: "默认" } } } as unknown as EditableLayer["chart"],
    })
    const patched = applyStateAwareLayerPatch(baseChart, "s-alarm", {
      chart: { kind: "barGrouped", data: { rows: [{ name: "A", val: 99 }], chart: { title: "告警" } } } as unknown as EditableLayer["chart"],
    })
    const updatedBase = { ...baseChart, ...patched }
    assert.deepEqual((updatedBase.chart!.data as Record<string, unknown>).rows, [{ name: "A", val: 1 }])
    const resolvedAlarm = resolveStateLayer(updatedBase, "s-alarm")
    assert.deepEqual((resolvedAlarm.chart!.data as Record<string, unknown>).rows, [{ name: "A", val: 99 }])

    const conds: DataConditionDef[] = [
      { id: "c1", name: "c1", groups: [{ id: "g1", rules: [{ id: "r1", sourceId: "$current", field: "a", operator: ">", value: "5", selector: "any", index: 1 }] }] } as unknown as DataConditionDef,
      { id: "c2", name: "c2", groups: [{ id: "g2", rules: [{ id: "r2", sourceId: "$current", field: "b", operator: "=", value: "on", selector: "any", index: 1 }] }] } as unknown as DataConditionDef,
    ]
    const ctx = buildConditionContext({ dataSources: [], resolvedTablesBySourceId: new Map(), dataConditions: conds, projectParams: [] })
    const list = buildAutoSwitchConfigList(
      [{ id: "default", name: "默认" }, { id: "s1", name: "双条件状态" }],
      { s1: { autoSwitchMode: "data-condition", conditionIds: ["c1", "c2"] } },
    )
    assert.equal(evaluateStateConditions(list, [{ a: 10, b: "off" }], ctx), null)
    assert.equal(evaluateStateConditions(list, [{ a: 10, b: "on" }], ctx), "s1")

    const kitRowsExtracted = extractLayerRowsForStateEval(
      makeLayer({
        kit: {
          widgetType: "widget.basic.table-v3",
          source: { type: "widget.basic.table-v3", privateData: { rows: [{ x: 7 }] } },
        } as unknown as EditableLayer["kit"],
      }),
      [{ x: 0 }],
      [],
    )
    assert.deepEqual(kitRowsExtracted, [{ x: 7 }])
  })
})

describe("M1.6 Interactions, mixed arithmetic interpolation & noop logging (hv3ktg / lylefolntgva8iby)", () => {
  it("interpolates official payload tokens and mixed string + arithmetic while preserving ISO dates", () => {
    const out = interpolateParamTemplate(
      "第{:payload.rowNumber}行（索引{:payload._index}）：{:payload.a}+{:payload.b}，日期2024-12-20，行={:payload.row}",
      {
        layerId: "tbl-1",
        seriesIndex: 0,
        dataIndex: 1,
        rowIndex: 1,
        rowNumber: 2,
        category: "小张",
        row: { a: 10, b: 20 },
      },
    )
    assert.equal(out, '第2行（索引1）：30，日期2024-12-20，行={"a":10,"b":20}')
  })

  it("executes update-setting on any target, control-custom popup, emit-event, and noop in LayerInteractions.run", () => {
    const panel = makeLayer({ id: "panel-1", opacity: 1, hidden: false })
    const btn = makeLayer({
      id: "btn-1",
      interactions: [
        {
          id: "r1",
          name: "改透明度",
          enabled: true,
          trigger: "click",
          target: "panel-1",
          action: "update-setting",
          settingField: "opacity",
          actionPayload: "30",
        },
        {
          id: "r2",
          name: "空动作",
          enabled: true,
          trigger: "click",
          target: "__self__",
          action: "noop",
          actionPayload: "",
        },
        {
          id: "r3",
          name: "触发事件",
          enabled: true,
          trigger: "click",
          target: "menu-1",
          action: "trigger-dev-event",
          eventName: "触发选中",
          actionPayload: "{:payload.category}",
        },
      ] as unknown as EditableLayer["interactions"],
    })
    const runner = new LayerInteractions()
    const doc = {
      mode: "preview" as const,
      activeBoard: { id: "b1", name: "B1", scene: { view: "board" as const, cuboids: [panel, btn] } },
    }
    const res = runner.run(doc, "btn-1", "click", undefined, {
      event: { layerId: "btn-1", seriesIndex: 0, dataIndex: 0, category: "小张" },
    })
    assert.equal(res.changed, true)
    const appliedDoc = runner.apply(doc)
    const updatedPanel = appliedDoc.activeBoard.scene.cuboids!.find((l) => l.id === "panel-1")
    assert.equal(updatedPanel?.opacity, 0.3)
    assert.ok(res.effects.some((e) => e.type === "noop"))
    assert.ok(res.effects.some((e) => e.type === "emitEvent" && e.eventName === "触发选中" && e.payload === "小张"))
  })
})
