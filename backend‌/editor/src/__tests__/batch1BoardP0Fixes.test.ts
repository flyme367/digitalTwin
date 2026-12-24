import assert from "node:assert/strict"
import test from "node:test"
import {
  extractStyleControlStyles,
  extractStyleKitOptions,
  extractStyleWidgetConfig,
} from "@/lib/layerStyleCopy"
import { readLayerLinkagePolicy } from "@/lib/linkageSelectionRuntime"
import { parseCssPaint, sanitizeCssColorOrGradient } from "@/lib/cssPaint"
import {
  collectBoardEnterRules,
  collectComponentEnterRules,
  evaluateBoardDataConditionRules,
  resolveMap2dInteractionTriggers,
  resolveMap2dLinkageFieldForDrill,
  resolveMap2dLinkageFieldForRegion,
} from "@/lib/boardLifecycleTriggers"
import { hydrateWhaleMap2dLayerData, readWhaleMap2dConfig } from "@/lib/whaleMap2dRuntime"
import { cloneLayersForPaste } from "@/lib/layerGroups"
import { applyUniversalRowFilter } from "@/lib/dataEngine"
import { resolveLayerWithStateAndHydration } from "@/lib/componentStates"
import { applyWidgetConfigRowFilter } from "@/lib/optionRoleRuntime"
import type { DataSourceDef } from "@/lib/api"
import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import type { KitConditionContext } from "@/vendor/data-wind/data/dataConditions"

function makeDs(overrides: Partial<DataSourceDef> & Pick<DataSourceDef, "id" | "name">): DataSourceDef {
  return {
    type: "json",
    endpoint: "",
    refreshSec: 0,
    sampleJson: "[]",
    updatedAt: "2026-12-23T00:00:00Z",
    ...overrides,
  }
}

function makeTextLayer(overrides?: Partial<EditableLayer>): EditableLayer {
  return {
    id: "layer-text-1",
    name: "文本1",
    kind: "box",
    category: "text",
    presetId: "text-single-line",
    center: [100, 0, 100],
    size: [200, 1, 48],
    color: [1, 1, 1],
    opacity: 1,
    hidden: false,
    locked: false,
    widgetConfig: {},
    ...overrides,
  } as EditableLayer
}

test("DEF-BOARD-01: copies only whitelisted style fields and strips content/bindings/meta", () => {
  const wcStyle = extractStyleWidgetConfig({
    textColor: "#00ffcc",
    fontFamily: "Inter",
    borderColor: "#334455",
    content: "DO NOT COPY",
    title: "SECRET TITLE",
    textRows: [["row1"]],
    dataBinding: { sourceId: "ds-1", tableId: "t-1" },
    dataFilterField: "status",
    whaleMap2d: { activeAdcode: "330000" },
  } as EditableLayer["widgetConfig"])
  assert.equal(wcStyle?.textColor, "#00ffcc")
  assert.equal(wcStyle?.fontFamily, "Inter")
  assert.equal("content" in (wcStyle ?? {}), false)
  assert.equal("title" in (wcStyle ?? {}), false)
  assert.equal("textRows" in (wcStyle ?? {}), false)
  assert.equal("dataBinding" in (wcStyle ?? {}), false)
  assert.equal("dataFilterField" in (wcStyle ?? {}), false)

  const kitStyle = extractStyleKitOptions({
    "background-color": "#112233",
    "border-style": "dashed",
    __dt_public_source_id: "ds-secret",
    data: [{ x: 1 }],
    "text-content": "PRIVATE",
    "dropdown-item-fields": ["a"],
  })
  assert.deepEqual(kitStyle, {
    "background-color": "#112233",
    "border-style": "dashed",
  })

  const ctrlStyle = extractStyleControlStyles({
    kind: "button",
    boxStyle: { fill: "#123456" },
    selectStyle: { fill: "#654321" },
    text: "Click me",
  } as unknown as EditableLayer["control"])
  assert.deepEqual(ctrlStyle, {
    boxStyle: { fill: "#123456" },
    selectStyle: { fill: "#654321" },
  })
})

test("DEF-BOARD-15: aligns chart.data.linkage.receiveEnabled default to false", () => {
  const implicitLayer = makeTextLayer({
    category: "chart",
    chart: {
      kind: "bar",
      data: { linkage: { broadcastEnabled: true } },
    } as EditableLayer["chart"],
  })
  assert.equal(readLayerLinkagePolicy(implicitLayer).receiveEnabled, false)

  const explicitLayer = makeTextLayer({
    category: "chart",
    chart: {
      kind: "bar",
      data: { linkage: { broadcastEnabled: true, receiveEnabled: true } },
    } as EditableLayer["chart"],
  })
  assert.equal(readLayerLinkagePolicy(explicitLayer).receiveEnabled, true)
})

test("DEF-BOARD-22/23: preserves alpha channel and gradient angle", () => {
  assert.equal(sanitizeCssColorOrGradient("#11223380"), "#11223380")
  assert.equal(sanitizeCssColorOrGradient("rgba(17, 34, 51, 0.5)"), "#11223380")
  const parsed = parseCssPaint("linear-gradient(135deg, #ff0000 0%, #0000ff 100%)")
  assert.equal(parsed?.kind, "linear")
  if (parsed?.kind === "linear") {
    assert.equal(parsed.angleDeg, 135)
  }
  assert.equal(
    sanitizeCssColorOrGradient("linear-gradient(135deg, #ff0000 0%, #0000ff 100%)"),
    "linear-gradient(135deg, #FF0000FF 0%, #0000FFFF 100%)",
  )
})

test("DEF-BOARD-26/27/31: resolves map2d triggers, drill fields, and edge-triggered conditions", () => {
  assert.deepEqual(resolveMap2dInteractionTriggers({ event: "regionSelected", name: "浙江省" }), [
    "mapRegionSelect",
  ])
  assert.deepEqual(resolveMap2dInteractionTriggers({ event: "regionSelected", name: "" }), [
    "mapRegionUnselect",
  ])
  assert.deepEqual(resolveMap2dInteractionTriggers({ event: "markerClicked" }), [
    "mapMarkerClick",
  ])
  assert.deepEqual(resolveMap2dInteractionTriggers({ event: "elementClicked", kind: "flyline" }), [
    "mapFlylineClick",
  ])
  assert.deepEqual(
    resolveMap2dInteractionTriggers({ event: "drillChanged" }, "map-drill-down"),
    ["mapDrillDown", "mapLevelChange"],
  )
  assert.equal(resolveMap2dLinkageFieldForDrill(0), null)
  assert.equal(resolveMap2dLinkageFieldForDrill(1, { baseProvinceField: "省" }), "省")
  assert.equal(resolveMap2dLinkageFieldForDrill(2, { baseCityField: "市" }), "市")
  assert.equal(resolveMap2dLinkageFieldForRegion("100000", { baseProvinceField: "省" }), "省")
  assert.equal(resolveMap2dLinkageFieldForRegion("330000", { baseCityField: "市" }), "市")
  assert.equal(resolveMap2dLinkageFieldForRegion("330100", { baseDistrictField: "区" }), "区")

  const boardRules: InteractionRule[] = [
    { id: "r-enter", enabled: true, trigger: "board-enter", action: "switch-state", target: "", delayMs: 0 },
    {
      id: "r-cond",
      enabled: true,
      trigger: "data-condition",
      dataConditionId: "c-high",
      action: "switch-state",
      target: "alarm",
      delayMs: 0,
    },
  ]
  assert.deepEqual(collectBoardEnterRules(boardRules).map((r) => r.id), ["r-enter"])
  assert.deepEqual(
    collectComponentEnterRules(
      makeTextLayer({
        interactions: [
          { id: "r-ce", enabled: true, trigger: "componentEnter", action: "show-layer", target: "x", delayMs: 0 },
        ],
      }),
    ).map((r) => r.id),
    ["r-ce"],
  )

  let fired = 0
  const stateMap = new Map<string, boolean>()
  const cc: KitConditionContext = {
    sources: {},
    conditions: [
      {
        id: "c-high",
        name: "高温告警",
        groups: [[{ sourceId: "$current", field: "temp", operator: ">", value: "80", selector: "any", index: 0 }]],
      },
    ],
  }
  evaluateBoardDataConditionRules({
    boardId: "b-1",
    projectInteractions: boardRules,
    layers: [],
    conditionContext: cc,
    defaultRows: [{ temp: 90 }],
    stateMap,
    getLayerRows: (_l, d) => d,
    runRule: () => {
      fired += 1
    },
  })
  assert.equal(fired, 1)
  // Edge-triggered: staying matched does not re-fire.
  evaluateBoardDataConditionRules({
    boardId: "b-1",
    projectInteractions: boardRules,
    layers: [],
    conditionContext: cc,
    defaultRows: [{ temp: 95 }],
    stateMap,
    getLayerRows: (_l, d) => d,
    runRule: () => {
      fired += 1
    },
  })
  assert.equal(fired, 1)
})

test("DEF-BOARD-28 / DEF-MAP2D-06: ignores self-linkage, respects whitelist, clears on 0 rows", () => {
  const mapLayer = makeTextLayer({
    id: "map-1",
    category: "map",
    presetId: "whale-map-2d",
    widgetConfig: {
      linkageIn: true,
      linkageAdvanced: true,
      linkageMode: "whitelist",
      linkageElements: ["chart-allowed"],
      linkageField: "city",
      dataFilterEnabled: true,
      dataFilterMode: "direct-judge",
      dataFilterField: "city",
      dataFilterOperator: "eq",
      dataFilterDirectValue: "不存在的城市",
      content: JSON.stringify({
        __whaleMap2d: {
          markers: [{ id: "stale", name: "旧点", lon: 120, lat: 30 }],
          dataBindings: {
            markerLonLatField: "ds1::tbl1::lonlat",
            markerNameField: "ds1::tbl1::city",
          },
        },
      }),
    },
  })
  const ds1 = makeDs({
    id: "ds1",
    name: "地图源",
    tables: [
      {
        id: "tbl1",
        name: "tbl1",
        columns: ["city", "lonlat"],
        rows: [
          { city: "杭州", lonlat: "120.15,30.28" },
          { city: "宁波", lonlat: "121.55,29.87" },
        ],
      },
    ],
  })
  const cleared = hydrateWhaleMap2dLayerData(mapLayer, {
    dataSources: [ds1],
    resolvedTablesBySourceId: new Map(),
    linkageSelections: [{ sourceLayerId: "map-1", categoryField: "city", categoryValue: "杭州" }],
  })
  assert.deepEqual(readWhaleMap2dConfig(cleared).markers, [])

  const whitelistFiltered = hydrateWhaleMap2dLayerData(
    {
      ...mapLayer,
      widgetConfig: {
        ...mapLayer.widgetConfig,
        dataFilterEnabled: false,
        dataFilterMode: "no-condition",
      },
    },
    {
      dataSources: [ds1],
      resolvedTablesBySourceId: new Map(),
      linkageSelections: [
        { sourceLayerId: "chart-other", categoryField: "city", categoryValue: "宁波" },
        { sourceLayerId: "chart-allowed", categoryField: "city", categoryValue: "杭州" },
      ],
    },
  )
  assert.deepEqual(
    readWhaleMap2dConfig(whitelistFiltered).markers?.map((m) => m.name),
    ["杭州"],
  )
})

test("DEF-BOARD-36: remaps kit sourceUid/parentUid and clears dangling external parent on paste", () => {
  let seq = 0
  const parent = makeTextLayer({
    id: "orig-parent",
    kit: {
      widgetType: "widget.group.panel",
      sourceUid: "uid-parent",
      source: { uid: "uid-parent", widgetType: "widget.group.panel", options: {} },
    } as unknown as EditableLayer["kit"],
  })
  const child = makeTextLayer({
    id: "orig-child",
    parentId: "orig-parent",
    kit: {
      widgetType: "widget.basic.text",
      sourceUid: "uid-child",
      parentUid: "uid-parent",
      source: { uid: "uid-child", widgetType: "widget.basic.text", options: {} },
    } as unknown as EditableLayer["kit"],
  })
  const orphan = makeTextLayer({
    id: "orig-orphan",
    parentId: "external-parent-not-copied",
    kit: {
      widgetType: "widget.basic.text",
      sourceUid: "uid-orphan",
      parentUid: "external-uid-not-copied",
      source: { uid: "uid-orphan", widgetType: "widget.basic.text", options: {} },
    } as unknown as EditableLayer["kit"],
  })
  const pasted = cloneLayersForPaste([parent, child, orphan], [], {
    isBoard: true,
    boardWidth: 1920,
    boardHeight: 1080,
    maxLayers: 100,
    defaultLabel: "图层",
    generateId: () => `new-${++seq}`,
    uniqueName: (_e, base) => `${base}-copy`,
    cloneInteractions: (r) => r,
  })
  const newParent = pasted.find((l) => l.id === "new-1")!
  const newChild = pasted.find((l) => l.id === "new-2")!
  const newOrphan = pasted.find((l) => l.id === "new-3")!
  assert.notEqual(newParent.kit?.sourceUid, "uid-parent")
  assert.equal(newChild.kit?.parentUid, newParent.kit?.sourceUid)
  assert.equal(newChild.kit?.source?.uid, newChild.kit?.sourceUid)
  assert.equal(newOrphan.parentId, undefined)
  assert.equal(newOrphan.kit?.parentUid, undefined)
})

test("DEF-CHART-05: supports cross-source direct filtering by directSourceId and directTableId", () => {
  const primaryRows = [{ name: "A", val: 10 }]
  const dsGate = makeDs({
    id: "ds-gate",
    name: "闸门源",
    tables: [
      { id: "tbl-a", name: "表A", columns: ["flag"], rows: [{ flag: "off" }] },
      { id: "tbl-b", name: "表B", columns: ["flag"], rows: [{ flag: "on" }] },
    ],
  })
  const filteredPass = applyUniversalRowFilter(
    primaryRows,
    {
      enabled: true,
      mode: "direct",
      directSourceId: "ds-gate",
      directTableId: "tbl-b",
      directField: "flag",
      directOperator: "eq",
      directValue: "on",
    },
    undefined,
    undefined,
    { dataSources: [dsGate] },
  )
  assert.deepEqual(filteredPass, primaryRows)

  const filteredBlock = applyUniversalRowFilter(
    primaryRows,
    {
      enabled: true,
      mode: "direct",
      directSourceId: "ds-gate",
      directTableId: "tbl-a",
      directField: "flag",
      directOperator: "eq",
      directValue: "on",
    },
    undefined,
    undefined,
    { dataSources: [dsGate] },
  )
  assert.deepEqual(filteredBlock, [])
})

test("DEF-STATE-03 residual: text layer bound via fieldMappings evaluates stateConfigs on post-filter rows", () => {
  const rows = [
    { status: "alarm", label: "告警" },
    { status: "normal", label: "正常" },
  ]
  const ds = makeDs({
    id: "ds-status",
    name: "状态源",
    tables: [
      {
        id: "t1",
        name: "状态表",
        columns: ["status", "label"],
        rows,
      },
    ],
  })
  const layer = makeTextLayer({
    widgetConfig: {
      fieldMappings: [
        { id: "fm-1", sourceId: "ds-status", tableId: "t1", sourceField: "label", targetProp: "content" },
      ],
      dataFilterEnabled: true,
      dataFilterMode: "direct-judge",
      dataFilterField: "status",
      dataFilterOperator: "eq",
      dataFilterDirectValue: "normal",
      componentStates: [
        { id: "default", name: "默认" },
        { id: "st-alarm", name: "告警态" },
      ],
      stateConfigs: {
        "st-alarm": {
          stateId: "st-alarm",
          autoSwitchMode: "condition",
          conditionId: "cond-alarm",
        },
      },
    } as unknown as EditableLayer["widgetConfig"],
  })
  const conditionContext: KitConditionContext = {
    sources: {
      "ds-status": { columns: ["status", "label"], rows },
      "ds-status:t1": { columns: ["status", "label"], rows },
    },
    conditions: [
      {
        id: "cond-alarm",
        name: "包含告警",
        groups: [[{ sourceId: "ds-status:t1", field: "status", operator: "=", value: "alarm", selector: "any", index: 0 }]],
      },
    ],
  }
  const resolved = resolveLayerWithStateAndHydration({
    layer,
    boardStateId: "default",
    defaultStateRows: rows,
    dataSources: [ds],
    conditionContext,
    hydrateLayer: (stateLayer) => {
      const filtered = applyWidgetConfigRowFilter(stateLayer, rows, {
        dataSources: [ds],
        dataConditions: [],
        conditionContext,
      })
      return { layer: stateLayer, effectiveRows: [...filtered], alreadyFiltered: true }
    },
    evaluateOptionRoles: (l) => l,
  })
  assert.deepEqual(resolved.effectiveRows, [{ status: "normal", label: "正常" }])
  assert.equal(resolved.effectiveStateId, "default")
})
