import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { FILTER_MODE_LABELS } from "@/components/ChartDataEditor"
import { FILTER_CONDITION_OPTIONS } from "@/components/KitDataEditor"
import {
  InspectorPanel,
  MAP_2D_LAYER_TRIGGER_OPTIONS,
} from "@/components/InspectorPanel"
import {
  ColorPickerPopover,
  GRADIENT_DIRECTIONS_3X3,
  SHANHAIBI_PRESET_ROW_1,
  buildGradientCss,
} from "@/components/inspector/ColorPickerPopover"
import { DataConditionsBody } from "@/components/modals/DataConditionsModal"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  BoardLayoutModeProvider,
  SHANHAIBI_RESPONSIVE_X_OPTIONS,
  SHANHAIBI_RESPONSIVE_Y_OPTIONS,
  applyFluidBoardLayout,
  applyResponsiveBoardLayout,
  layerToPixelRect,
  pixelRectToLayerGeometry,
} from "@/lib/boardResponsiveLayout"
import { extractExtensionCustomPropertyDefs } from "@/lib/cesiumCompatBridge"
import { LuaExtensionBridge, wrapLuaWorkerHostDispatch } from "@/lib/luaExtensionBridge"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import { LUA_INTERNAL_RPC_EVENT } from "@/lib/luaScriptHost"
import type { LuaScriptCommand } from "@/lib/luaScriptWire"
import { evaluateDirectJudgeRowFilter } from "@/lib/dataEngine"
import {
  DEFAULT_BOARD_SETTINGS,
  DEFAULT_EDITOR_STATES,
  type EditableLayer,
} from "@/lib/editorTypes"
import {
  collectClipboardDataDependencies,
  listBoardLayerGroups,
  moveLayersIntoGroup,
  prepareCrossProjectPasteResult,
  renameLayerGroup,
  shouldPromptCrossProjectDataSourcePaste,
  wrapLayersInGroup,
} from "@/lib/layerGroups"
import {
  evaluateSafeArithmeticExpression,
  executeChartInteractionAction,
  interpolateParamTemplate,
} from "@/lib/twinRenderer"

const noop = () => {}

function makeLayer(
  id: string,
  rect: { leftPx: number; topPx: number; widthPx: number; heightPx: number },
  boardW = 1920,
  boardH = 1080,
  extra?: Partial<EditableLayer>,
): EditableLayer {
  const base: EditableLayer = {
    id,
    name: id,
    center: [0, 0, 0],
    size: [2, 1, 2],
    color: [0.2, 0.5, 0.9],
    ...extra,
  }
  const geom = pixelRectToLayerGeometry(rect, base, boardW, boardH)
  return { ...base, ...geom }
}

describe("Shanhaibi v4.7.14 18-Feature Board Editing Full Parity", () => {
  it("Item 9 (设置颜色): renders 3x3 9-direction gradient selector, dual vertical sliders, 12 presets & builds 9-way CSS gradients", () => {
    assert.equal(GRADIENT_DIRECTIONS_3X3.length, 9)
    assert.equal(GRADIENT_DIRECTIONS_3X3[7]?.label, "向下渐变")
    assert.equal(GRADIENT_DIRECTIONS_3X3[4]?.key, "radial")
    assert.equal(SHANHAIBI_PRESET_ROW_1.length, 12)

    const html = renderToStaticMarkup(
      React.createElement(ColorPickerPopover, {
        value: "linear-gradient(180deg, #409EFFFF 0%, #7339ABFF 100%)",
        onChange: noop,
      }),
    )

    assert.ok(html.includes("HEXA"))
    assert.ok(html.includes('aria-label="渐变方向"'))
    for (const dir of GRADIENT_DIRECTIONS_3X3) {
      assert.ok(html.includes(`aria-label="${dir.label}"`), `missing direction ${dir.label}`)
    }
    assert.ok(html.includes("确定"))
    // Must not contain old non-Shanhaibi Reset button or gray ramp
    assert.equal(html.includes("重置颜色"), false)

    const stops = [
      { id: "s0", pos: 0, hexa: "#409EFFFF" },
      { id: "s1", pos: 100, hexa: "#7339ABFF" },
    ]
    assert.equal(
      buildGradientCss(stops, "to bottom"),
      "linear-gradient(180deg, #409EFFFF 0%, #7339ABFF 100%)",
    )
    assert.equal(
      buildGradientCss(stops, "radial"),
      "radial-gradient(circle, #409EFFFF 0%, #7339ABFF 100%)",
    )
  })

  it("Items 2/3/4/18 (子看板/前景/背景流式布局与五态响应式布局): reflows fluid boards, hides child 大小&位置/响应式布局, and computes all 5 responsive X/Y modes", () => {
    assert.deepEqual(
      SHANHAIBI_RESPONSIVE_X_OPTIONS.map(([, label]) => label),
      ["左间距固定", "右间距固定", "水平居中", "左右间距固定", "水平缩放"],
    )
    assert.deepEqual(
      SHANHAIBI_RESPONSIVE_Y_OPTIONS.map(([, label]) => label),
      ["上间距固定", "下间距固定", "垂直居中", "上下间距固定", "垂直缩放"],
    )

    // Fluid layout geometry verification (horizontal, fixed gap 20px, padding [10, 10, 30, 30])
    const a = makeLayer("a", { leftPx: 500, topPx: 400, widthPx: 200, heightPx: 100 })
    const b = makeLayer("b", { leftPx: 900, topPx: 500, widthPx: 300, heightPx: 120 })
    const flowed = applyFluidBoardLayout([a, b], {
      ...DEFAULT_BOARD_SETTINGS,
      widthPx: 1920,
      heightPx: 1080,
      layoutMode: "fluid",
      fluidDirection: "horizontal",
      fluidGapMode: "fixed",
      fluidGapPx: 20,
      fluidAlignX: "left",
      fluidAlignY: "top",
      fluidPadding: [10, 10, 30, 30],
    })
    const rectA = layerToPixelRect(flowed[0]!, 1920, 1080)
    const rectB = layerToPixelRect(flowed[1]!, 1920, 1080)
    assert.ok(Math.abs(rectA.leftPx - 30) < 0.01)
    assert.ok(Math.abs(rectA.topPx - 10) < 0.01)
    assert.ok(Math.abs(rectB.leftPx - (30 + 200 + 20)) < 0.01)
    assert.ok(Math.abs(rectB.topPx - 10) < 0.01)

    // 5-mode responsive layout verification from 1920x1080 -> 3840x2160
    const rightBottom = makeLayer(
      "rb",
      { leftPx: 1620, topPx: 880, widthPx: 200, heightPx: 100 },
      1920,
      1080,
      {
        widgetConfig: {
          fluidWidthType: "right",
          fluidHeightType: "bottom",
        },
      },
    )
    const bothStretch = makeLayer(
      "both",
      { leftPx: 100, topPx: 50, widthPx: 1720, heightPx: 980 },
      1920,
      1080,
      {
        widgetConfig: {
          fluidWidthType: "both",
          fluidHeightType: "both",
        },
      },
    )
    const scaled = applyResponsiveBoardLayout([rightBottom, bothStretch], 1920, 1080, 3840, 2160)
    const rbNext = layerToPixelRect(scaled[0]!, 3840, 2160)
    // Right margin was 100px, bottom margin was 100px
    assert.ok(Math.abs(rbNext.leftPx - (3840 - 100 - 200)) < 0.01)
    assert.ok(Math.abs(rbNext.topPx - (2160 - 100 - 100)) < 0.01)
    const bothNext = layerToPixelRect(scaled[1]!, 3840, 2160)
    assert.ok(Math.abs(bothNext.widthPx - (3840 - 100 - 100)) < 0.01)
    assert.ok(Math.abs(bothNext.heightPx - (2160 - 50 - 50)) < 0.01)

    // Board fluid layout SubGroup + hiding child 大小&位置 / 响应式布局 in fluid board
    const boardFluidHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardRole: "board",
          boardId: "sub-1",
          boardName: "子看板1",
          boards: [{ id: "sub-1", name: "子看板1" }],
          scene: { view: "board", background: "#1c222a", cuboids: [a] },
          selectedLayer: null,
          settings: { ...DEFAULT_BOARD_SETTINGS, layoutMode: "fluid" },
          grid: false,
          onGridChange: noop,
          rulers: true,
          onRulersChange: noop,
          disabled: false,
          activeTab: "style",
          onTabChange: noop,
          stateMode: "default",
          onStateModeChange: noop,
          states: DEFAULT_EDITOR_STATES,
          onStatesChange: noop,
          onSelectBoard: noop,
          onUpdateSettings: noop,
          onBackgroundChange: noop,
          onUpdateLayer: noop,
        }),
      ),
    )
    for (const label of ["排列方向", "间隔", "内部组件对齐", "内边距"]) {
      assert.ok(boardFluidHtml.includes(label), `fluid board inspector must render ${label}`)
    }

    const childInFluidHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(
          BoardLayoutModeProvider,
          { layoutMode: "fluid" },
          React.createElement(InspectorPanel, {
            boardRole: "board",
            boardId: "sub-1",
            boardName: "子看板1",
            boards: [{ id: "sub-1", name: "子看板1" }],
            scene: { view: "board", background: "#1c222a", cuboids: [a] },
            selectedLayer: a,
            settings: { ...DEFAULT_BOARD_SETTINGS, layoutMode: "fluid" },
            grid: false,
            onGridChange: noop,
            rulers: true,
            onRulersChange: noop,
            disabled: false,
            activeTab: "style",
            onTabChange: noop,
            stateMode: "default",
            onStateModeChange: noop,
            states: DEFAULT_EDITOR_STATES,
            onStatesChange: noop,
            onSelectBoard: noop,
            onUpdateSettings: noop,
            onBackgroundChange: noop,
            onUpdateLayer: noop,
          }),
        ),
      ),
    )
    assert.equal(childInFluidHtml.includes("大小&amp;位置"), false)
    assert.equal(childInFluidHtml.includes("响应式布局"), false)
  })

  it("Items 1/5/14 (编辑子看板图层与跨大屏复制组件): supports single-layer 成组, 移入到分组, 重命名分组, and cross-project datasource paste stripping conditions", () => {
    const l1 = makeLayer("l1", { leftPx: 10, topPx: 10, widthPx: 100, heightPx: 80 })
    const l2 = makeLayer("l2", { leftPx: 150, topPx: 10, widthPx: 100, heightPx: 80 })

    // Single-component 成组 (wrapLayersInGroup works with 1 item!)
    let idSeq = 0
    const singleGroup = wrapLayersInGroup([l1, l2], ["l1"], () => `grp-${++idSeq}`)
    assert.ok(singleGroup)
    assert.equal(singleGroup.memberIds.length, 1)
    assert.equal(singleGroup.layers[0]?.groupId, "grp-1")
    assert.equal(singleGroup.layers[1]?.groupId, undefined)

    // 移入到分组 & 重命名分组
    const groups = listBoardLayerGroups(singleGroup.layers)
    assert.deepEqual(groups, [{ id: "grp-1", name: "分组 1" }])
    const moved = moveLayersIntoGroup(singleGroup.layers, ["l2"], "grp-1", "分组 1")
    assert.equal(moved[1]?.groupId, "grp-1")
    const renamed = renameLayerGroup(moved, "grp-1", "核心指标组")
    assert.equal(renamed[0]?.groupName, "核心指标组")
    assert.equal(renamed[1]?.groupName, "核心指标组")

    // Cross-project copy/paste (Item 14)
    const boundLayer: EditableLayer = {
      ...l1,
      chart: {
        kind: "bar",
        data: {
          dataSourceId: "ds-sales",
          rows: [],
          dataFilter: { mode: "condition", conditionId: "cond-local-1" },
        },
      } as unknown as EditableLayer["chart"],
      interactions: [
        {
          id: "ir-1",
          name: "条件触发",
          enabled: true,
          trigger: "data-condition",
          dataConditionId: "cond-local-1",
          action: "switch-state",
          target: "__self__",
          delayMs: 0,
        },
      ],
    }
    const dsSales = {
      id: "ds-sales",
      name: "销售数据源",
      type: "json" as const,
      endpoint: "",
      refreshSec: 0,
      sampleJson: '[{"city":"上海","sales":120}]',
      updatedAt: "now",
    }
    const deps = collectClipboardDataDependencies([boundLayer], [dsSales])
    assert.equal(deps.hasDataFieldOrConditionRefs, true)
    assert.equal(deps.referencedDataSources.length, 1)

    const payload = {
      mode: "2d" as const,
      layers: [boundLayer],
      sourceProjectId: "proj-A",
      ...deps,
    }
    assert.equal(shouldPromptCrossProjectDataSourcePaste(payload, "proj-A"), false)
    assert.equal(shouldPromptCrossProjectDataSourcePaste(payload, "proj-B"), true)

    // Confirm ("确认"): merges datasource AND strips local data conditions
    const confirmed = prepareCrossProjectPasteResult({
      pastedLayers: [boundLayer],
      payload,
      existingDataSources: [],
      includeDataSources: true,
    })
    assert.equal(confirmed.nextDataSources.length, 1)
    assert.equal(confirmed.nextDataSources[0]?.id, "ds-sales")
    const confirmedFilter = (confirmed.layers[0]?.chart?.data as Record<string, unknown> | undefined)
      ?.dataFilter as Record<string, unknown> | undefined
    assert.equal(confirmedFilter?.conditionId, undefined)
    assert.equal(confirmed.layers[0]?.interactions?.length, 0)

    // Decline ("否"): does NOT merge datasource, strips local data conditions AND clears dangling source refs (DEF-BOARD-38)
    const declined = prepareCrossProjectPasteResult({
      pastedLayers: [boundLayer],
      payload,
      existingDataSources: [],
      includeDataSources: false,
    })
    assert.equal(declined.nextDataSources.length, 0)
    assert.equal(
      (declined.layers[0]?.chart?.data as Record<string, unknown> | undefined)?.dataSourceId,
      undefined,
    )
    assert.equal(
      (declined.layers[0]?.chart?.data as Record<string, unknown> | undefined)?.publicSourceId,
      undefined,
    )
  })

  it("Item 13 (设置条件样式 / 数据条件 8 列弹窗): renders 1:1 8-column rule table in DataConditionsBody", () => {
    const html = renderToStaticMarkup(
      React.createElement(DataConditionsBody, {
        onOpenChange: noop,
        dataSources: [],
        dataConditions: [
          {
            id: "c1",
            name: "条件1",
            field: "value",
            operator: "gt",
            value: "100",
            groups: [
              {
                id: "g1",
                rules: [
                  { id: "r1", sourceId: "$current", selector: "any", field: "value", operator: "gt", value: "100" },
                  { id: "r2", sourceId: "$current", selector: "any", field: "value", operator: "lt", value: "500" },
                ],
              },
              {
                id: "g2",
                rules: [
                  { id: "r3", sourceId: "$current", selector: "any", field: "value", operator: "eq", value: "999" },
                ],
              },
            ],
          },
        ],
        onSave: noop,
      }),
    )

    for (const colHeader of [
      "组间关系",
      "组内关系",
      "数据表/项目参数",
      "字段/参数",
      "判断方式",
      "条件",
      "值",
      "操作",
    ]) {
      assert.ok(html.includes(colHeader), `expected 8-column header to contain ${colHeader}`)
    }
    assert.ok(html.includes("并且"))
    assert.ok(html.includes("或者"))
    assert.ok(html.includes("新建条件"))
    assert.ok(html.includes("新建分组"))
    assert.ok(html.includes("如何设置数据条件"))
  })

  it("Items 6/7/15/16 (数据联动、选中传递、动态数据项、五模式数据筛选): exposes exact 5 filter modes and evaluates 直接判断 across operators", () => {
    const expected5FilterLabels = [
      "不筛选",
      "筛选数据源指定行",
      "筛选数据源指定条数",
      "选择数据条件",
      "直接判断",
    ]
    assert.deepEqual(
      FILTER_MODE_LABELS.map((m) => m.label),
      expected5FilterLabels,
    )
    assert.deepEqual(
      FILTER_CONDITION_OPTIONS.map((m) => m.label),
      expected5FilterLabels,
    )

    const sampleRows = [
      { city: "北京", revenue: 320, tag: "核心" },
      { city: "上海", revenue: 450, tag: "核心华东" },
      { city: "深圳", revenue: 180, tag: "" },
    ]
    assert.equal(
      evaluateDirectJudgeRowFilter(sampleRows, { field: "revenue", operator: "gte", value: "320" }).length,
      2,
    )
    assert.equal(
      evaluateDirectJudgeRowFilter(sampleRows, { field: "tag", operator: "contains", value: "华东" })[0]?.city,
      "上海",
    )
    assert.equal(
      evaluateDirectJudgeRowFilter(sampleRows, { field: "tag", operator: "empty", value: "" })[0]?.city,
      "深圳",
    )
  })

  it("Items 8/10/12/17 (二次开发触发选中传递、地图下钻触发器、交互与动态值传递公式计算): executes Lua 5.4 Element.empty() selection transfer and evaluates {:payload.*} + {:param} arithmetic", async () => {
    // Item 10: 2D Map triggers
    const mapTriggerLabels: string[] = MAP_2D_LAYER_TRIGGER_OPTIONS.map((t) => t.label)
    for (const expected of [
      "选中区域",
      "取消选中区域",
      "点击标记",
      "点击地图区域时",
      "地图下钻",
      "返回上一级",
      "层级切换",
    ]) {
      assert.ok(mapTriggerLabels.includes(expected), `missing map trigger ${expected}`)
    }

    // Item 8: Official Shanhaibi Lua 5.4 Extension selection transfer
    const officialLuaCode = `
local Button = {
  selectedTarget = Element.empty({ label = "选中传递组件" }),
}
function Button:mounted()
  self.element:add_event_listener("触发选中", function()
    self.selectedTarget:apply_selection({ ["姓名"] = "小张" })
  end)
  self.element:add_event_listener("取消选中", function()
    self.selectedTarget:withdraw_selection()
  end)
end
return Button
`.trim()

    const propDefs = extractExtensionCustomPropertyDefs(officialLuaCode)
    assert.deepEqual(
      propDefs.map((p) => p.name),
      ["selectedTarget"],
    )

    const appliedLog: Array<{ targetId?: string; selection: unknown }> = []
    const withdrawnLog: Array<{ targetId?: string }> = []
    const engine = await LuaScriptSandboxEngine.create()
    try {
      let bridge: LuaExtensionBridge
      const pendingEvents: Array<{ targetNodeId?: string; eventName: string; payloadJson: string }> = []
      let draining = false
      const drainCmds = (cmds: LuaScriptCommand[]) => {
        for (const cmd of cmds) {
          if (cmd.kind === "emitEvent" && cmd.eventName === LUA_INTERNAL_RPC_EVENT) {
            bridge.handleRpc({
              scriptId: cmd.scriptId,
              targetNodeId: cmd.targetNodeId ?? "",
              payloadJson: cmd.payloadJson,
            })
          }
        }
      }
      bridge = new LuaExtensionBridge(
        wrapLuaWorkerHostDispatch({
          dispatchEvent(ev) {
            pendingEvents.push({
              ...(ev.targetNodeId !== undefined ? { targetNodeId: ev.targetNodeId } : {}),
              eventName: ev.eventName,
              payloadJson: ev.payloadJson ?? "{}",
            })
            if (draining) return
            draining = true
            try {
              while (pendingEvents.length > 0) {
                drainCmds(engine.handleInput({ kind: "dispatchEvent", event: pendingEvents.shift()! }))
              }
            } finally {
              draining = false
            }
          },
        }),
        {
          getProjectSnapshot: () => ({ id: "b1", name: "Proj", title: "Proj", currentBoardId: "b1", variables: {} }),
          getSceneNodesSnapshot: () => ({
            "btn-1": { id: "btn-1", key: "btn-1", name: "Btn", type: "control", visible: true, childIds: [], options: {} },
            "dropdown-target-1": { id: "dropdown-target-1", key: "dropdown-target-1", name: "Dropdown", type: "control", visible: true, childIds: [], options: {} },
          }),
          readLayerOption: () => undefined,
          writeLayerOption: () => {},
          applyLinkage: () => {},
          withdrawLinkage: () => {},
          readData: () => [],
          applySelection: (targetId, selection) => {
            appliedLog.push({ targetId, selection })
          },
          withdrawSelection: (targetId) => {
            withdrawnLog.push({ targetId })
          },
        },
      )

      const settingsJson = JSON.stringify({ selectedTarget: "dropdown-target-1" })
      engine.handleInput({
        kind: "loadScripts",
        scripts: [{ id: "btn-ext", name: "Button", targetNodeId: "btn-1", enabled: true, code: officialLuaCode }],
      })
      bridge.syncAll({
        "btn-ext": {
          scriptId: "btn-ext",
          name: "Button",
          isExtension: true,
          enabled: true,
          elementId: "btn-1",
          layerId: "btn-1",
          settingsJson,
        },
      })
      bridge.startLifecycle(["btn-ext"])

      bridge.dispatchElementEvent("btn-1", "触发选中", { eventName: "触发选中" })
      assert.equal(appliedLog.length, 1)
      assert.equal(appliedLog[0]?.targetId, "dropdown-target-1")
      assert.deepEqual(appliedLog[0]?.selection, { 姓名: "小张" })

      bridge.dispatchElementEvent("btn-1", "取消选中", { eventName: "取消选中" })
      assert.equal(withdrawnLog.length, 1)
      assert.equal(withdrawnLog[0]?.targetId, "dropdown-target-1")
    } finally {
      engine.close()
    }

    // Items 12 & 17: Dynamic value passing {:payload.*}, {:<param>}, arithmetic & noop payload logging
    assert.equal(evaluateSafeArithmeticExpression("(10 + 5) * 2 - 4 / 2"), 28)
    const clickEvent = {
      layerId: "chart-1",
      seriesIndex: 1,
      dataIndex: 3,
      category: "华东",
      numericValue: 250,
      row: { name: "上海", count: 12 },
    }
    assert.equal(
      interpolateParamTemplate("{:count} + {:payload.row.count} * 2", clickEvent, { count: "100" }),
      "124",
    )
    assert.equal(
      interpolateParamTemplate("region={:payload.category}&city={:payload.row.name}", clickEvent, {}),
      "region=华东&city=上海",
    )

    let loggedPayload: unknown = null
    executeChartInteractionAction(
      {
        id: "r-noop",
        name: "空动作调试",
        enabled: true,
        trigger: "click",
        action: "noop",
        target: "__self__",
        delayMs: 0,
      },
      clickEvent,
      {
        logNoopPayload: (ev) => {
          loggedPayload = ev
        },
      },
    )
    assert.deepEqual(loggedPayload, clickEvent)
  })
})
