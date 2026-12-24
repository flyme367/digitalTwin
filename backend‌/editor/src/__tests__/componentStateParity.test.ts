import { describe, it } from "node:test"
import assert from "node:assert/strict"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  ShanhaibiPinSidebarIcon,
  ShanhaibiStateCopyIcon,
  ShanhaibiStateEditIcon,
  ShanhaibiStateTrashIcon,
  StateMenuPopover,
} from "@/components/inspector/StateMenuPopover"
import { StateManagerModal } from "@/components/modals/StateManagerModal"
import { DataConditionsBody, DataConditionsModal } from "@/components/modals/DataConditionsModal"
import { InteractionBatchModal } from "@/components/modals/InteractionBatchModal"
import { InspectorPanel } from "@/components/InspectorPanel"
import {
  SHANHAIBI_CONDITION_FIELD_OPERATORS,
  SHANHAIBI_CURRENT_CONDITION_FIELD_TOOLTIP,
  buildAutoSwitchConfigList,
  buildLayerComponentStatesCommitPatch,
  buildLayerSectionLockPatch,
  clearLayerStateOverrideKeys,
  collectConditionFieldOptions,
  getLayerActiveComponentStateId,
  getLayerComponentStates,
  getLayerStateConfigs,
  isLayerGeometryStateSynced,
  nextCopiedStateName,
  nextUniqueStateName,
  resolveBoardStateView,
  resolveLayerEffectiveStateId,
  type StateConfigEntry,
} from "@/lib/componentStates"
import {
  applyStateAwareLayerPatch,
  buildConditionContext,
  evaluateStateConditions,
  resolveStateLayer,
} from "@/lib/dataEngine"
import { DEFAULT_BOARD_SETTINGS, type EditableLayer, type EditorStateItem } from "@/lib/editorTypes"
import {
  behaviorFilesApi,
  dataConditionsApi,
  projectInteractionsApi,
  projectParamsApi,
  projectStatesApi,
  type DataConditionDef,
  type DataSourceDef,
} from "@/lib/api"

const noop = () => {}

function withTooltip(node: React.ReactElement) {
  return React.createElement(TooltipProvider, null, node)
}

function makeTextLayer(overrides: Partial<EditableLayer> = {}): EditableLayer {
  return {
    id: "text-1",
    name: "基础单行文本",
    category: "text",
    presetId: "text-single",
    center: [0, 0, 0],
    size: [4, 0.05, 1],
    color: [0.9, 0.95, 1],
    opacity: 1,
    widgetConfig: {
      content: "双击修改文字",
      fontSize: 24,
      glowColor: "#ffffff",
      dataConditionField: "alert_status",
    },
    ...overrides,
  }
}

describe("山海鲸 1:1 右侧状态菜单与多子窗口深度复刻", () => {
  it("renders Image 1 state trigger, custom SVG icons, and StateMenuPopover markup", () => {
    const html = renderToStaticMarkup(
      withTooltip(
        React.createElement(StateMenuPopover, {
          scope: "component",
          targetLabel: "基础单行文本",
          states: [
            { id: "default", name: "默认状态", builtin: true },
            { id: "state-alarm", name: "告警状态", builtin: false },
          ],
          activeStateId: "default",
          open: false,
          onOpenChange: noop,
          pinned: false,
          onPinnedChange: noop,
          onSelectState: noop,
          onRequestCreateState: noop,
          onRequestEditState: noop,
          onDuplicateState: noop,
          onDeleteState: noop,
        }),
      ),
    )

    assert.ok(html.includes('aria-label="状态管理"'))
    assert.ok(html.includes("默认状态"))

    // Verify all 4 custom ShanHaiBi state menu SVG icons render cleanly
    assert.ok(renderToStaticMarkup(React.createElement(ShanhaibiStateEditIcon)).includes("<svg"))
    assert.ok(renderToStaticMarkup(React.createElement(ShanhaibiPinSidebarIcon)).includes("<svg"))
    assert.ok(renderToStaticMarkup(React.createElement(ShanhaibiStateCopyIcon)).includes("<svg"))
    assert.ok(renderToStaticMarkup(React.createElement(ShanhaibiStateTrashIcon)).includes("<svg"))
  })

  it("StateManagerModal unmounts cleanly when closed and defines exact ShanHaiBi labels/tooltips/operators", () => {
    const closedHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(StateManagerModal, {
          open: false,
          onOpenChange: noop,
          scope: "component",
          states: [{ id: "default", name: "默认状态", builtin: true }],
          activeStateId: "default",
          stateConfigs: {},
          boardStates: [{ id: "default", name: "默认状态", builtin: true }],
          projectDataConditions: [],
          onCommit: noop,
        }),
      ),
    )
    assert.equal(closedHtml, "")

    assert.equal(
      SHANHAIBI_CURRENT_CONDITION_FIELD_TOOLTIP,
      "当前看板/组件/模型上设置的数据条件字段",
    )
    assert.deepEqual(
      SHANHAIBI_CONDITION_FIELD_OPERATORS.map((o) => o.label),
      ["等于", "不等于", "大于", "大于等于", "小于", "小于等于", "包含", "不包含", "为空", "不为空"],
    )
  })

  it("DataConditionsModal and InteractionBatchModal cleanly guard closed rendering", () => {
    const closedDc = renderToStaticMarkup(
      React.createElement(DataConditionsModal, {
        open: false,
        onOpenChange: noop,
        dataConditions: [],
        dataSources: [],
        onSave: noop,
      }),
    )
    assert.equal(closedDc, "")

    const closedIb = renderToStaticMarkup(
      React.createElement(InteractionBatchModal, {
        open: false,
        onOpenChange: noop,
        rules: [],
        triggerOptions: [{ value: "click", label: "点击" }],
        actionGroups: [{ group: "组件控制", items: [{ value: "switch-state", label: "切换状态" }] }],
        targetLayers: [makeTextLayer()],
        currentLayer: makeTextLayer(),
        boardName: "子看板1",
        boardStates: [{ id: "default", name: "默认状态", builtin: true }],
        onCommit: noop,
      }),
    )
    assert.equal(closedIb, "")

    // 1:1 图2 空状态验证：无「暂无数据条件」/「请点击左侧」/「默认分组」，含「新建数据条件分组」与官方文档链接
    const emptyDcBody = renderToStaticMarkup(
      React.createElement(DataConditionsBody, {
        onOpenChange: noop,
        dataConditions: [],
        dataConditionFolders: [],
        dataSources: [],
        onSave: noop,
      }),
    )
    assert.ok(emptyDcBody.includes("添加条件"))
    assert.ok(emptyDcBody.includes("新建数据条件分组"))
    assert.ok(emptyDcBody.includes("输入关键词搜索"))
    assert.ok(emptyDcBody.includes("如何设置数据条件"))
    assert.ok(emptyDcBody.includes("https://www.shanhaibi.com/docs/v1/isz9fh/"))
    assert.equal(emptyDcBody.includes("暂无数据条件"), false)
    assert.equal(emptyDcBody.includes("请点击左侧"), false)
    assert.equal(emptyDcBody.includes("默认分组"), false)

    // 1:1 分组树 + 0 规则条件空态（「请先添加条件」+ 8 列表头，未分组条件直挂根节点无「默认分组」）
    const folderAndZeroRulesHtml = renderToStaticMarkup(
      React.createElement(DataConditionsBody, {
        onOpenChange: noop,
        dataConditionFolders: ["分组1"],
        dataConditions: [
          {
            id: "c-empty",
            name: "条件1",
            folder: "",
            field: "",
            operator: "eq",
            value: "",
            groups: [],
          },
        ],
        dataSources: [],
        onSave: noop,
      }),
    )
    assert.ok(folderAndZeroRulesHtml.includes("分组1"))
    assert.ok(folderAndZeroRulesHtml.includes("分组菜单 分组1"))
    assert.ok(folderAndZeroRulesHtml.includes("请先添加条件"))
    assert.ok(folderAndZeroRulesHtml.includes("新建条件"))
    assert.ok(folderAndZeroRulesHtml.includes("新建分组"))
    assert.equal(folderAndZeroRulesHtml.includes("默认分组"), false)
    assert.equal(folderAndZeroRulesHtml.includes("测试条件"), false)
  })

  it("generates ShanHaiBi naming conventions for new and copied states", () => {
    const base: EditorStateItem[] = [{ id: "default", name: "默认状态", builtin: true }]
    assert.equal(nextUniqueStateName(base), "新建状态")
    const withNew: EditorStateItem[] = [...base, { id: "s1", name: "新建状态" }]
    assert.equal(nextUniqueStateName(withNew), "新建状态1")
    assert.equal(nextCopiedStateName(withNew, "新建状态"), "新建状态副本")
    assert.equal(
      nextCopiedStateName([...withNew, { id: "s2", name: "新建状态副本" }], "新建状态"),
      "新建状态副本1",
    )
  })

  it("isolates non-chart widgetConfig content/style per state, syncs locked geometry, clones on copy, and resets cleanly", () => {
    const baseLayer = makeTextLayer()
    const states: EditorStateItem[] = [
      { id: "default", name: "默认状态", builtin: true },
      { id: "state-alarm", name: "告警状态", builtin: false },
    ]
    const configs: Record<string, StateConfigEntry> = {
      "state-alarm": {
        showAdvanced: true,
        followBoardStateId: "board-night",
      },
    }

    const commitPatch = buildLayerComponentStatesCommitPatch(baseLayer, {
      states,
      activeStateId: "state-alarm",
      stateConfigs: configs,
    })
    const layerWithStates: EditableLayer = {
      ...baseLayer,
      ...commitPatch,
    }

    assert.equal(getLayerComponentStates(layerWithStates).length, 2)
    assert.equal(getLayerActiveComponentStateId(layerWithStates), "state-alarm")
    assert.equal(getLayerStateConfigs(layerWithStates)["state-alarm"]?.followBoardStateId, "board-night")

    // Edit content & glowColor in state-alarm -> must NOT mutate default state
    const statePatch = applyStateAwareLayerPatch(layerWithStates, "state-alarm", {
      opacity: 0.75,
      widgetConfig: {
        ...layerWithStates.widgetConfig,
        content: "状态2文本",
        glowColor: "#ef4444",
      },
    })
    const layerAfterEdit: EditableLayer = { ...layerWithStates, ...statePatch }

    // Default state stays untouched
    const resolvedDefault = resolveStateLayer(layerAfterEdit, "default")
    assert.equal(resolvedDefault.widgetConfig?.content, "双击修改文字")
    assert.equal(resolvedDefault.widgetConfig?.glowColor, "#ffffff")
    assert.equal(resolvedDefault.opacity, 1)

    // Alarm state reflects overrides AND keeps componentStates intact
    const resolvedAlarm = resolveStateLayer(layerAfterEdit, "state-alarm")
    assert.equal(resolvedAlarm.widgetConfig?.content, "状态2文本")
    assert.equal(resolvedAlarm.widgetConfig?.glowColor, "#ef4444")
    assert.equal(resolvedAlarm.opacity, 0.75)
    assert.equal(getLayerComponentStates(layerAfterEdit).length, 2)

    // Locked geometry (syncGeometryAcrossStates: true) syncs size across ALL states (1:1 step_209_shot_1)
    const syncedSizePatch = applyStateAwareLayerPatch(
      layerAfterEdit,
      "state-alarm",
      { size: [6, 0.05, 1.5] },
      { syncGeometryAcrossStates: true },
    )
    const layerAfterSyncSize: EditableLayer = { ...layerAfterEdit, ...syncedSizePatch }
    assert.deepEqual(resolveStateLayer(layerAfterSyncSize, "default").size, [6, 0.05, 1.5])
    assert.deepEqual(resolveStateLayer(layerAfterSyncSize, "state-alarm").size, [6, 0.05, 1.5])

    // Duplicate state-alarm -> deep clones stateOverrides to state-alarm-copy
    const copyPatch = buildLayerComponentStatesCommitPatch(layerAfterSyncSize, {
      states: [...states, { id: "state-alarm-copy", name: "告警状态副本", builtin: false }],
      activeStateId: "state-alarm-copy",
      stateConfigs: {
        ...configs,
        "state-alarm-copy": { ...configs["state-alarm"] },
      },
      copiedFromByNewId: new Map([["state-alarm-copy", "state-alarm"]]),
    })
    const layerWithCopy: EditableLayer = { ...layerAfterSyncSize, ...copyPatch }
    assert.equal(resolveStateLayer(layerWithCopy, "state-alarm-copy").widgetConfig?.content, "状态2文本")
    assert.equal(resolveStateLayer(layerWithCopy, "state-alarm-copy").opacity, 0.75)

    // Reset basic content override on state-alarm restores default inheritance
    const resetPatch = clearLayerStateOverrideKeys(layerWithCopy, "state-alarm", {
      widgetConfig: ["content"],
    })
    assert.ok(resetPatch)
    const layerAfterReset: EditableLayer = { ...layerWithCopy, ...resetPatch }
    assert.equal(resolveStateLayer(layerAfterReset, "state-alarm").widgetConfig?.content, "双击修改文字")
    // Copy remains independent
    assert.equal(resolveStateLayer(layerAfterReset, "state-alarm-copy").widgetConfig?.content, "状态2文本")
  })

  it("evaluates full ShanHaiBi priority: manual override > data condition / condition field operators > followBoardStateId > editor initial state", () => {
    const alarmCondition: DataConditionDef = {
      id: "cond-temp-high",
      name: "温度过高",
      field: "temp",
      operator: "gt",
      value: "80",
      groups: [
        {
          id: "g1",
          rules: [{ id: "r1", sourceId: "$current", selector: "any", field: "temp", operator: "gt", value: "80" }],
        },
      ],
    }
    const ds: DataSourceDef = {
      id: "ds-iot",
      name: "传感器数据",
      type: "json",
      endpoint: "",
      refreshSec: 0,
      sampleJson: JSON.stringify([{ temp: 92, alert_status: "WARN_FIRE", code: "A1" }]),
      updatedAt: "",
    }
    const ctx = buildConditionContext({
      dataSources: [ds],
      dataConditions: [alarmCondition],
    })

    const baseLayer = makeTextLayer()
    const layerWithStates: EditableLayer = {
      ...baseLayer,
      ...buildLayerComponentStatesCommitPatch(baseLayer, {
        states: [
          { id: "default", name: "默认状态", builtin: true },
          { id: "state-night", name: "夜间样式" },
          { id: "state-temp", name: "高温告警" },
          { id: "state-field", name: "字段包含告警" },
        ],
        activeStateId: "default",
        stateConfigs: {
          "state-night": {
            showAdvanced: true,
            followBoardStateId: "board-night",
            autoSwitchMode: "follow-board",
          },
          "state-temp": {
            showAdvanced: true,
            conditionId: "cond-temp-high",
            autoSwitchMode: "data-condition",
          },
          "state-field": {
            showAdvanced: true,
            useCurrentConditionField: true,
            autoSwitchMode: "data-field",
            fieldName: "alert_status",
            conditionOperator: "contains",
            fieldValue: "FIRE",
          },
        },
      }),
    }

    // 1. Manual interaction override wins above everything
    assert.equal(
      resolveLayerEffectiveStateId({
        layer: layerWithStates,
        boardStateId: "board-night",
        manualLayerStateId: "state-night",
        conditionContext: ctx,
        rows: [{ temp: 92, alert_status: "WARN_FIRE" }],
      }),
      "state-night",
    )

    // 2. Saved DataCondition matches when temp > 80
    assert.equal(
      resolveLayerEffectiveStateId({
        layer: layerWithStates,
        boardStateId: "default",
        conditionContext: ctx,
        rows: [{ temp: 92, alert_status: "OK" }],
      }),
      "state-temp",
    )

    // 3. Current data condition field with operator "contains" matches when temp <= 80
    assert.equal(
      resolveLayerEffectiveStateId({
        layer: layerWithStates,
        boardStateId: "default",
        conditionContext: ctx,
        rows: [{ temp: 40, alert_status: "WARN_FIRE" }],
      }),
      "state-field",
    )

    // 4. followBoardStateId triggers automatically when board switches to board-night
    assert.equal(
      resolveLayerEffectiveStateId({
        layer: layerWithStates,
        boardStateId: "board-night",
        conditionContext: ctx,
        rows: [{ temp: 40, alert_status: "NORMAL" }],
      }),
      "state-night",
    )

    // 5. Fallback to default when nothing matches
    assert.equal(
      resolveLayerEffectiveStateId({
        layer: layerWithStates,
        boardStateId: "default",
        conditionContext: ctx,
        rows: [{ temp: 40, alert_status: "NORMAL" }],
      }),
      "default",
    )

    // 6. Board-level condition field evaluation with gt operator
    const boardAutoList = buildAutoSwitchConfigList(
      [
        { id: "default", name: "默认状态", builtin: true },
        { id: "board-alert", name: "看板告警态" },
      ],
      {
        "board-alert": {
          showAdvanced: true,
          useCurrentConditionField: true,
          autoSwitchMode: "data-field",
          fieldName: "temp",
          conditionOperator: "gte",
          fieldValue: "90",
        },
      },
    )
    assert.equal(evaluateStateConditions(boardAutoList, [{ temp: 90 }], ctx), "board-alert")
    assert.equal(evaluateStateConditions(boardAutoList, [{ temp: 89 }], ctx), null)
  })

  it("resolves board-level state overrides and collects deduplicated condition field options", () => {
    const viewDefault = resolveBoardStateView(DEFAULT_BOARD_SETTINGS, "#10141c", "default", {
      "board-night": { fillColor: "#020617", background: "#050814", widthPx: 2560 },
    })
    assert.equal(viewDefault.settings.widthPx, DEFAULT_BOARD_SETTINGS.widthPx)
    assert.equal(viewDefault.background, "#10141c")

    const viewNight = resolveBoardStateView(DEFAULT_BOARD_SETTINGS, "#10141c", "board-night", {
      "board-night": { fillColor: "#020617", background: "#050814", widthPx: 2560 },
    })
    assert.equal(viewNight.settings.fillColor, "#020617")
    assert.equal(viewNight.settings.widthPx, 2560)
    assert.equal(viewNight.background, "#050814")

    const layer = makeTextLayer({
      widgetConfig: {
        content: "测试",
        dataConditionField: "alert_status, level",
      },
    })
    const opts = collectConditionFieldOptions({
      layer,
      dataSources: [
        {
          id: "ds-1",
          name: "测试表",
          type: "json",
          endpoint: "",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          tables: [{ id: "t1", name: "Sheet1", columns: ["alert_status", "temp", "humidity"], rows: [] }],
        },
      ],
    })
    assert.deepEqual(opts.configuredFields, ["alert_status", "level"])
    assert.deepEqual(opts.tableFields, ["temp", "humidity"])
  })

  it("InspectorPanel renders right header tabs and component-scoped state trigger cleanly", () => {
    const layer = makeTextLayer()
    const layerWithCompState: EditableLayer = {
      ...layer,
      ...buildLayerComponentStatesCommitPatch(layer, {
        states: [
          { id: "default", name: "默认状态", builtin: true },
          { id: "s-hot", name: "高温态", builtin: false },
        ],
        activeStateId: "s-hot",
        stateConfigs: {},
      }),
    }
    const html = renderToStaticMarkup(
      React.createElement(InspectorPanel, {
        boardId: "board-1",
        boardName: "子看板1",
        scene: { view: "board", cuboids: [layerWithCompState] },
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: layerWithCompState,
        activeTab: "style",
        onTabChange: noop,
        stateMode: "default",
        onStateModeChange: noop,
        states: [{ id: "default", name: "默认状态", builtin: true }],
        grid: true,
        onGridChange: noop,
        rulers: true,
        onRulersChange: noop,
        onSelectBoard: noop,
        onUpdateSettings: noop,
        onBackgroundChange: noop,
        onUpdateLayer: noop,
      }),
    )

    assert.ok(html.includes("样式"))
    assert.ok(html.includes("交互"))
    assert.ok(html.includes("数据"))
    assert.ok(html.includes("代码"))
    assert.ok(html.includes('aria-label="状态管理"'))
    // Component's own active state name ("高温态") is shown even when board stateMode is "default"
    assert.ok(html.includes("高温态"))

    // Verify section lock helper defaults to synced (`DEF-STATE-01`) and persists explicit unlock/re-lock cleanly
    assert.equal(isLayerGeometryStateSynced(layerWithCompState), true)
    const unlockedLayer: EditableLayer = {
      ...layerWithCompState,
      ...buildLayerSectionLockPatch(layerWithCompState, "size-position", false),
    }
    assert.equal(isLayerGeometryStateSynced(unlockedLayer), false)
    const syncedLayer: EditableLayer = {
      ...unlockedLayer,
      ...buildLayerSectionLockPatch(unlockedLayer, "size-position", true),
    }
    assert.equal(isLayerGeometryStateSynced(syncedLayer), true)

    // Verify board & component Data tabs expose 数据条件字段 inputs
    const boardDataHtml = renderToStaticMarkup(
      React.createElement(InspectorPanel, {
        boardId: "board-1",
        boardName: "子看板1",
        scene: { view: "board", cuboids: [layerWithCompState] },
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: null,
        activeTab: "data",
        onTabChange: noop,
        stateMode: "default",
        onStateModeChange: noop,
        states: [{ id: "default", name: "默认状态", builtin: true }],
        grid: true,
        onGridChange: noop,
        rulers: true,
        onRulersChange: noop,
        onSelectBoard: noop,
        onUpdateSettings: noop,
        onBackgroundChange: noop,
        onUpdateLayer: noop,
      }),
    )
    assert.ok(boardDataHtml.includes('aria-label="看板数据条件字段"'))

    const compDataHtml = renderToStaticMarkup(
      React.createElement(InspectorPanel, {
        boardId: "board-1",
        boardName: "子看板1",
        scene: { view: "board", cuboids: [layerWithCompState] },
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: layerWithCompState,
        activeTab: "data",
        onTabChange: noop,
        stateMode: "default",
        onStateModeChange: noop,
        states: [{ id: "default", name: "默认状态", builtin: true }],
        grid: true,
        onGridChange: noop,
        rulers: true,
        onRulersChange: noop,
        onSelectBoard: noop,
        onUpdateSettings: noop,
        onBackgroundChange: noop,
        onUpdateLayer: noop,
      }),
    )
    assert.ok(compDataHtml.includes('aria-label="组件数据条件字段"'))
  })

  it("exposes typed dataConditionsApi and projectStatesApi client helpers matching Rust backend routes", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = []
    const prevFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      })
      return new Response(
        JSON.stringify({
          ok: true,
          projectId: "00000000-0000-0000-0000-000000000001",
          draftRevision: "rev-next",
          dataConditionFolders: ["分组1"],
          dataConditionGroups: [{ uid: "grp_1", name: "分组1" }],
          dataConditions: [],
          shanhaibiConditions: [],
          projectParams: [],
          dataSourceTables: [],
          matched: true,
          matchedRowIndices: [0],
          groupResults: [],
          boardStateId: "state-1",
          effectiveStateId: "state-1",
          matchedBy: "data-condition",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }) as typeof fetch

    try {
      const pid = "00000000-0000-0000-0000-000000000001"
      await dataConditionsApi.list(pid, { keyword: "高温", folder: "分组1" })
      await dataConditionsApi.replace(pid, {
        expectedRevision: "rev-1",
        dataConditions: [],
        dataConditionFolders: ["分组1"],
      })
      await dataConditionsApi.createFolder(pid, { name: "分组1" })
      await dataConditionsApi.renameFolder(pid, "分组1", { name: "监控分组" })
      await dataConditionsApi.deleteFolder(pid, "监控分组", "rev-next")
      await dataConditionsApi.evaluate(pid, {
        conditionId: "c1",
        rows: [{ temp: 95 }],
      })
      await projectStatesApi.get(pid, { boardId: "b1" })
      await projectStatesApi.commit(pid, {
        scope: "board",
        states: [{ id: "default", name: "默认状态", builtin: true }],
        stateConfigs: {},
      })
      await projectStatesApi.resolve(pid, { rows: [{ temp: 95 }] })
      await projectParamsApi.get(pid)
      await projectParamsApi.replace(pid, { params: [{ key: "alertLevel", value: "normal" }] })
      await projectInteractionsApi.get(pid)
      await projectInteractionsApi.commit(pid, { scope: "board", interactions: [] })
      await behaviorFilesApi.list(pid)
      await behaviorFilesApi.create(pid, { relativePath: "code/sample.lua" })
      await behaviorFilesApi.read(pid, "code/sample.lua")
      await behaviorFilesApi.upsert(pid, "code/sample.lua", { content: "local M = {}\nreturn M" })
      await behaviorFilesApi.remove(pid, "code/sample.lua", "rev-next")

      assert.equal(calls.length, 18)
      assert.ok(calls[0]!.url.includes(`/api/projects/${pid}/data-conditions?`))
      assert.equal(calls[1]!.method, "PUT")
      assert.equal(calls[1]!.url, `/api/projects/${pid}/data-conditions`)
      assert.equal(calls[2]!.url, `/api/projects/${pid}/data-condition-folders`)
      assert.equal(calls[3]!.method, "PATCH")
      assert.equal(calls[4]!.method, "DELETE")
      assert.equal(calls[5]!.url, `/api/projects/${pid}/data-conditions/evaluate`)
      assert.equal(calls[6]!.url, `/api/projects/${pid}/states?boardId=b1`)
      assert.equal(calls[7]!.method, "PUT")
      assert.equal(calls[8]!.url, `/api/projects/${pid}/states/resolve`)
      assert.equal(calls[9]!.url, `/api/projects/${pid}/params`)
      assert.equal(calls[10]!.method, "PUT")
      assert.equal(calls[11]!.url, `/api/projects/${pid}/interactions`)
      assert.equal(calls[12]!.method, "PUT")
      assert.equal(calls[13]!.url, `/api/projects/${pid}/behavior-files`)
      assert.equal(calls[14]!.method, "POST")
      assert.equal(calls[15]!.url, `/api/projects/${pid}/behavior-files/code/sample.lua`)
      assert.equal(calls[16]!.method, "PUT")
      assert.equal(calls[17]!.method, "DELETE")
    } finally {
      globalThis.fetch = prevFetch
    }
  })
})
