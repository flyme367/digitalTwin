import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  AxisValueFormat,
  BarShape,
  ChartFont,
  ChartSnapshot,
  LegendMarker,
  LegendPosition,
  LineStyle,
  PercentDenominatorMode,
  PointShape,
  TopShapeType,
} from "@/charts/protocol/chart"
import { encodeChartSnapshot, type ChartState } from "@/charts/wire"
import { ChartDataEditor } from "@/components/ChartDataEditor"
import {
  CHART_INTERACTION_ACTION_VALUES,
  CHART_LAYER_TRIGGER_OPTIONS,
  InspectorPanel,
} from "@/components/InspectorPanel"
import { LayerList, resolveBoardLayerGroupMenuState } from "@/components/LayerList"
import { matchChartComponentClickRules } from "@/components/SceneEditor"
import {
  ChartConfigPanel,
  extractSvgPathFromMarkup,
  resolveChartSeriesFieldName,
} from "@/components/inspector/ChartConfigPanel"
import {
  ANIMATION_GROUPS,
  AXIS_COUNT_UNIT_OPTIONS,
  AXIS_KEY_MAPS,
  BAR_TEXTURE_GROUPS,
  BAR_TEXT_TAB_GROUPS,
  BAR_TOP_GROUPS,
  LABEL_ROTATE_OPTIONS,
  LEGEND_GROUPS,
  LEGEND_MARKER_OPTIONS,
  LEGEND_POSITION_OPTIONS,
  ZOOM_BASIC_GROUPS,
  axisGroups,
} from "@/components/inspector/chartConfigSchema"
import { kitSections } from "@/components/inspector/chartKitSections"
import { chartSections } from "@/components/inspector/chartSections"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  buildChartSortPatch,
  deleteChartColumnData,
  getChartFieldSchema,
  renameChartColumnData,
  resolveLayerChartState,
} from "@/lib/dataEngine"
import {
  DEFAULT_BOARD_SETTINGS,
  type EditableLayer,
  type EditableScene,
  type InteractionRule,
} from "@/lib/editorTypes"
import { layerDeletionTargets } from "@/lib/layerDeletion"
import { BOARD_GROUP_PANEL_PRESET_ID } from "@/lib/layerHierarchy"
import { LayerInteractions } from "@/lib/layerInteractions"
import { matchChartElementRules, resolveChartBackdropIsLight } from "@/lib/twinRenderer"
import { chartCatalog, chartPaletteNode, chartSupportsRanking } from "@/vendor/data-wind/data/chartCatalog"
import { bindChartInput } from "@/vendor/data-wind/data/chartInput"
import { bindColumnChart, columnTextFontFamilies, columnTextFontFamilyOption } from "@/vendor/data-wind/data/columnChart"
import type { KitConditionContext } from "@/vendor/data-wind/data/dataConditions"
import { tGroupedBarOptions } from "@/vendor/data-wind/data/tGroupedBar"

const noop = () => {}

function makeBoardScene(cuboids: EditableLayer[]): EditableScene {
  return {
    view: "board",
    background: "#11161f",
    cuboids,
  }
}

function makeChartLayer(
  id: string,
  kind: NonNullable<EditableLayer["chart"]>["kind"],
  chartOpts: Record<string, unknown> = {},
  extraData: Record<string, unknown> = {},
  layerOverrides: Partial<EditableLayer> = {},
): EditableLayer {
  return {
    id,
    name: `图表-${id}`,
    center: [0, 0, 0],
    size: [4, 1, 2.5],
    color: [0.06, 0.53, 0.89],
    category: "chart",
    chart: {
      kind,
      data: {
        rows: [
          { name: "示例1", value: 100, value2: 40 },
          { name: "示例2", value: 300, value2: 80 },
          { name: "示例3", value: 200, value2: 60 },
          { name: "示例4", value: 50, value2: 20 },
        ],
        chartColumnNames: { name: "分类", value: "值1", value2: "值2" },
        chart: chartOpts,
        ...extraData,
      },
    },
    ...layerOverrides,
  }
}

function renderChartPanel(
  layer: EditableLayer,
  defaultOpenSections: Record<string, boolean>,
): string {
  return renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(ChartConfigPanel, {
        layer,
        disabled: false,
        onUpdateLayer: noop,
        defaultOpenSections,
      }),
    ),
  )
}

function renderInspector(opts: {
  scene: EditableScene
  selectedLayer: EditableLayer | null
  activeTab: "style" | "interaction" | "data" | "code"
}): string {
  return renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(InspectorPanel, {
        boardId: "board-1",
        boards: [{ id: "board-1", name: "子看板1" }],
        boardName: "子看板1",
        scene: opts.scene,
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: opts.selectedLayer,
        activeTab: opts.activeTab,
        onTabChange: noop,
        stateMode: "default",
        onStateModeChange: noop,
        grid: true,
        onGridChange: noop,
        rulers: true,
        onRulersChange: noop,
        onSelectBoard: noop,
        onUpdateSettings: noop,
        onBackgroundChange: noop,
        onUpdateLayer: noop,
      }),
    ),
  )
}

describe("Shanhaibi v4.7.14 Chart Editor 1:1 Parity", () => {
  describe("Left Panel (LayerList): filter cleanup & Lock-before-Eye hover icon order", () => {
    it("removes non-conforming 全部/已隐藏/已锁定 filter bar and places Lock strictly before Eye on 2D layers and groups", () => {
      const groupedChild = makeChartLayer("c-child", "barGrouped", {}, {}, {
        name: "分组柱状图1",
        groupId: "grp-1",
        groupName: "图表组",
      })
      const lockedLayer = makeChartLayer("c-locked", "line", {}, {}, {
        name: "锁定折线图",
        locked: true,
      })
      const html = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(LayerList, {
            layers: [groupedChild, lockedLayer],
            selectedId: groupedChild.id,
            board: true,
            boardName: "子看板1",
            onSelect: noop,
            onUpdate: noop,
            onDuplicate: noop,
            onRemove: noop,
            onMove: noop,
          }),
        ),
      )

      // Status filter ToggleGroup must not exist
      assert.equal(html.includes("按图层状态筛选"), false)
      assert.equal(html.includes(">已隐藏<"), false)
      assert.equal(html.includes(">已锁定<"), false)

      // Group header hover icons: 锁定分组 strictly before 隐藏分组
      const groupLockIdx = html.indexOf('aria-label="锁定分组"')
      const groupEyeIdx = html.indexOf('aria-label="隐藏分组"')
      assert.ok(groupLockIdx > 0, "Expected 锁定分组 button")
      assert.ok(groupEyeIdx > 0, "Expected 隐藏分组 button")
      assert.ok(groupLockIdx < groupEyeIdx, "锁定分组 must appear before 隐藏分组")

      // Normal 2D layer hover icons: 锁定 strictly before 隐藏
      const layerLockIdx = html.indexOf('aria-label="锁定 分组柱状图1"')
      const layerEyeIdx = html.indexOf('aria-label="隐藏 分组柱状图1"')
      assert.ok(layerLockIdx > 0, "Expected 锁定 分组柱状图1 button")
      assert.ok(layerEyeIdx > 0, "Expected 隐藏 分组柱状图1 button")
      assert.ok(layerLockIdx < layerEyeIdx, "锁定 must appear before 隐藏 on 2D layer row")

      // Locked 2D layer hover icons: 解除锁定 strictly before its 隐藏
      const unlockIdx = html.indexOf('aria-label="解锁 锁定折线图"') !== -1
        ? html.indexOf('aria-label="解锁 锁定折线图"')
        : html.indexOf('aria-label="解除锁定 锁定折线图"')
      const eyeAfterUnlockIdx = html.indexOf('aria-label="隐藏 锁定折线图"')
      assert.ok(unlockIdx > 0, "Expected unlock button for locked layer")
      assert.ok(eyeAfterUnlockIdx > unlockIdx, "unlock button must appear before 隐藏 on locked layer row")
    })

    it("handles empty 2D board layer list without throwing", () => {
      const html = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(LayerList, {
            layers: [],
            selectedId: undefined,
            board: true,
            boardName: "子看板1",
            onSelect: noop,
            onUpdate: noop,
            onDuplicate: noop,
            onRemove: noop,
            onMove: noop,
          }),
        ),
      )
      assert.ok(html.includes("看板图层"))
      assert.ok(html.includes("子看板1"))
    })
  })

  describe("Right Panel — 样式 (ChartConfigPanel, chartSections, chartConfigSchema, chartCatalog)", () => {
    it("excludes 排名文本 from percent stacked bars and isolates barStackGap vs barGroupGap", () => {
      assert.equal(chartSupportsRanking("barPercent", {}), false)
      assert.equal(chartSupportsRanking("barHorizontalStacked", { variant: "horizontalPercent" }), false)
      assert.equal(chartSupportsRanking("barGrouped", {}), true)
      assert.equal(chartSupportsRanking("barStacked", {}), true)

      const groupedSections = chartSections("barGrouped", {})
      const groupedKeys = groupedSections.flatMap((s) => [
        ...(s.groups ?? []).flatMap((g) => g.fields.map((f) => f.key)),
        ...(s.tabs ?? []).flatMap((t) => t.groups.flatMap((g) => g.fields.map((f) => f.key))),
      ])
      assert.equal(groupedKeys.includes("barStackGap"), false, "barGrouped must not expose barStackGap")
      assert.ok(groupedKeys.includes("barGroupGap"), "barGrouped must expose barGroupGap")

      const stackedSections = chartSections("barStacked", {})
      const stackedKeys = stackedSections.flatMap((s) => [
        ...(s.groups ?? []).flatMap((g) => g.fields.map((f) => f.key)),
        ...(s.tabs ?? []).flatMap((t) => t.groups.flatMap((g) => g.fields.map((f) => f.key))),
      ])
      assert.ok(stackedKeys.includes("barStackGap"), "barStacked must expose barStackGap")
      assert.equal(stackedKeys.includes("barGroupGap"), false, "barStacked must not expose barGroupGap")

      // Legend and Animation sections have direct groups (no redundant single-tab wrappers)
      const legendSec = groupedSections.find((s) => s.id === "legend")
      const animSec = groupedSections.find((s) => s.id === "animation")
      assert.equal(legendSec?.tabs, undefined)
      assert.ok((legendSec?.groups?.length ?? 0) > 0)
      assert.equal(animSec?.tabs, undefined)
      assert.ok((animSec?.groups?.length ?? 0) > 0)
    })

    it("enforces exact 5 label rotation angles, 7 axis count units, and X/Y axis data type parity", () => {
      assert.deepEqual(
        LABEL_ROTATE_OPTIONS.map(([val]) => val),
        ["0", "90", "45", "-45", "-90"],
      )
      assert.deepEqual(
        AXIS_COUNT_UNIT_OPTIONS.map(([val]) => val),
        ["1", "1000", "10000", "100000", "1000000", "10000000", "100000000"],
      )

      const xGroups = axisGroups(AXIS_KEY_MAPS.X)
      const yGroups = axisGroups(AXIS_KEY_MAPS.Y)
      assert.equal(xGroups[0]!.fields[0]!.label, "启用X轴")
      assert.equal(yGroups[0]!.fields[0]!.label, "启用Y轴")

      const xFields = xGroups.flatMap((g) => g.fields)
      const yFields = yGroups.flatMap((g) => g.fields)
      const xTypeField = xFields.find((f) => f.key === "xAxisType")
      const yTypeField = yFields.find((f) => f.key === "yAxisType")
      assert.equal(xTypeField?.control.kind, "radio")
      assert.equal(yTypeField?.control.kind, "radio")
      if (xTypeField?.control.kind === "radio" && yTypeField?.control.kind === "radio") {
        assert.deepEqual(xTypeField.control.options.map(([v]) => v), ["category", "value", "time", "log"])
        assert.deepEqual(yTypeField.control.options.map(([v]) => v), ["category", "value", "log"])
      }
      assert.ok(xFields.some((f) => f.key === "axisValueScaleX" && f.label === "计数单位"))
      assert.ok(yFields.some((f) => f.key === "axisValueScaleY" && f.label === "计数单位"))
    })

    it("renders 6-icon 默认颜色 toolbar, removes 填充渐变/渐变色标/设置规则, inlines 条件样式, and defaults 高亮设置 OFF", () => {
      const offLayer = makeChartLayer("c-col-off", "barGrouped", {
        colors: ["#1087e4", "#22d3ee"],
      })
      const offHtml = renderChartPanel(offLayer, { colors: true })
      assert.ok(offHtml.includes('aria-label="选项卡布局"'))
      assert.ok(offHtml.includes('aria-label="列表布局"'))
      assert.ok(offHtml.includes('aria-label="清理默认颜色"'))
      assert.ok(offHtml.includes('aria-label="添加系列"'))
      assert.ok(offHtml.includes('aria-label="复制系列"'))
      assert.ok(offHtml.includes('aria-label="删除系列"'))
      assert.equal(offHtml.includes("填充渐变"), false)
      assert.equal(offHtml.includes("渐变色标"), false)
      assert.equal(offHtml.includes(">设置规则<"), false)
      // Inline 条件样式 & 高亮设置 both default OFF
      assert.equal(offHtml.includes("判断方式"), false)
      assert.ok(offHtml.includes("高亮设置"))
      assert.equal(offHtml.includes('aria-label="高亮选项卡布局"'), false)

      // When 条件样式 & 高亮设置 are ON, both inline editors render
      const onLayer = makeChartLayer("c-col-on", "barGrouped", {
        colors: ["#1087e4"],
        colorConditionsEnabled: true,
        chartHighlightEnabled: true,
      })
      const onHtml = renderChartPanel(onLayer, { colors: true })
      assert.ok(onHtml.includes("数据条件"))
      assert.ok(onHtml.includes("判断方式"))
      assert.ok(onHtml.includes("条件字段"))
      assert.ok(onHtml.includes('aria-label="高亮选项卡布局"'))
      assert.ok(onHtml.includes('aria-label="清理高亮"'))
      assert.ok(onHtml.includes("高亮边框宽度"))
      assert.ok(onHtml.includes("值1"))

      // DataColorsEditor (pie) also removes 设置规则 and inlines 条件样式
      const pieLayer = makeChartLayer("c-pie", "pie", {
        colors: ["#1087e4", "#22d3ee"],
        colorConditionsEnabled: true,
      })
      const pieHtml = renderChartPanel(pieLayer, { "pie-colors": true })
      assert.equal(pieHtml.includes(">设置规则<"), false)
      assert.ok(pieHtml.includes("判断方式"))

      // 3D bar highlights include 高亮文字颜色 and 高亮字体大小
      const bar3dLayer = makeChartLayer("c-b3d", "bar3dGrouped", {
        bar3dHighlightEnabled: true,
      })
      const bar3dHtml = renderChartPanel(bar3dLayer, { colors: true })
      assert.ok(bar3dHtml.includes("正面高亮颜色"))
      assert.ok(bar3dHtml.includes("高亮文字颜色"))
      assert.ok(bar3dHtml.includes("高亮字体大小"))
    })

    it("adds showLabels toggle and 显示X轴名称 in 柱形文本, gates labelSpacing/labelColor, and hides duplicate single-tab bars", () => {
      const insideLayer = makeChartLayer("c-lbl-in", "barGrouped", {
        showLabels: true,
        labelPosition: "inside",
        labelColorMode: "follow",
      })
      const insideHtml = renderChartPanel(insideLayer, { labels: true })
      assert.ok(insideHtml.includes('aria-label="图形文本"'))
      assert.ok(insideHtml.includes("显示X轴名称"))
      assert.equal(insideHtml.includes("文本与图形的间距"), false, "labelSpacing hidden when labelPosition=inside")
      assert.equal(insideHtml.includes('id="chart-labels-0-labelColor"'), false, "labelColor picker hidden when labelColorMode=follow")

      const outsideLayer = makeChartLayer("c-lbl-out", "barGrouped", {
        showLabels: true,
        labelPosition: "outside",
        labelColorMode: "default",
      })
      const outsideHtml = renderChartPanel(outsideLayer, { labels: true })
      assert.ok(outsideHtml.includes("文本与图形的间距"), "labelSpacing visible when labelPosition=outside")
      assert.ok(outsideHtml.includes('id="chart-labels-0-labelColor"'), "labelColor picker visible when labelColorMode=default")

      // Waterball single self-titled tab must not render redundant tab button
      const waterballLayer = makeChartLayer("c-wb", "waterball", {})
      const wbHtml = renderChartPanel(waterballLayer, { shape: true })
      assert.equal(wbHtml.includes('role="tablist"'), false)
    })

    it("renders 3-axis 组件旋转 (X/Y/Z), defaults 边框设置/背景设置 OFF, orders 圆角半径 before 边框样式, and adds nine-patch under 拉伸", () => {
      const defaultLayer = makeChartLayer("c-common", "barGrouped", {})
      const defaultHtml = renderChartPanel(defaultLayer, {
        "size-position": true,
        border: true,
        background: true,
      })

      // 3-axis rotation
      assert.ok(defaultHtml.includes('id="chart-layer-rotate-x"'))
      assert.ok(defaultHtml.includes('id="chart-layer-rotate-y"'))
      assert.ok(defaultHtml.includes('id="chart-layer-rotation"'))

      // Border & background default OFF
      assert.ok(defaultHtml.includes('aria-label="边框设置开关"'))
      assert.ok(defaultHtml.includes('aria-label="背景设置开关"'))
      assert.ok(
        defaultHtml.includes('aria-checked="false"') &&
          defaultHtml.indexOf('aria-label="边框设置开关"') > 0,
      )

      // Field order in 边框设置: 圆角半径 strictly before 边框样式
      const radiusIdx = defaultHtml.indexOf("圆角半径")
      const borderStyleIdx = defaultHtml.indexOf("边框样式")
      assert.ok(radiusIdx > 0 && borderStyleIdx > 0 && radiusIdx < borderStyleIdx)

      // Background nine-patch only appears under stretch mode
      assert.equal(defaultHtml.includes("是否使用点九"), false)
      const stretchLayer = makeChartLayer("c-bg-stretch", "barGrouped", {
        showBackground: true,
        panelBackgroundFillMode: "stretch",
        panelBackgroundNinePatch: true,
        panelBackgroundNinePatchInsets: [10, 12, 10, 12],
      })
      const stretchHtml = renderChartPanel(stretchLayer, { background: true })
      assert.ok(stretchHtml.includes("是否使用点九"))
      assert.ok(stretchHtml.includes("点九编辑"))
      assert.ok(stretchHtml.includes('id="chart-layer-bg-ninepatch-0"'))
      assert.ok(stretchHtml.includes('id="chart-layer-bg-ninepatch-3"'))
    })
  })

  describe("Right Panel — 交互 & 代码 (InspectorPanel)", () => {
    it("matches exact 7 chart interaction triggers and 15 chart interaction actions", () => {
      assert.deepEqual(
        CHART_LAYER_TRIGGER_OPTIONS.map((o) => [o.value, o.label]),
        [
          ["click", "点击"],
          ["mouseenter", "鼠标移入时"],
          ["mouseleave", "鼠标移出时"],
          ["componentEnter", "入场"],
          ["componentLeave", "离场"],
          ["element-click", "点击元素"],
          ["custom-event", "接收到二次开发中的事件"],
        ],
      )
      assert.equal(CHART_INTERACTION_ACTION_VALUES.length, 15)
      assert.equal(CHART_INTERACTION_ACTION_VALUES.includes("show-layer" as never), false)
      assert.equal(CHART_INTERACTION_ACTION_VALUES.includes("hide-layer" as never), false)
      assert.equal(CHART_INTERACTION_ACTION_VALUES.includes("control-carousel" as never), false)
      assert.equal(CHART_INTERACTION_ACTION_VALUES.includes("clear-payload" as never), false)
    })

    it("renders all 6 Code tab toolbar icons in order on charts, hides 时机 on chart scripts, and preserves 时机 on non-chart scripts", () => {
      const chartLayer = makeChartLayer(
        "c-code-6",
        "barGrouped",
        {},
        {
          tBarScripts: [
            {
              id: "scr-1",
              name: "配置1",
              hook: "mounted",
              enabled: true,
              fileName: "code/sample_1.lua",
              code: "",
            },
          ],
        },
      )
      const chartHtml = renderInspector({
        scene: makeBoardScene([chartLayer]),
        selectedLayer: chartLayer,
        activeTab: "code",
      })

      const orderLabels = [
        'aria-label="选项卡布局"',
        'aria-label="列表布局"',
        'aria-label="清理脚本"',
        'aria-label="添加脚本"',
        'aria-label="复制脚本配置"',
        'aria-label="删除当前脚本配置"',
      ]
      let prevIdx = -1
      for (const token of orderLabels) {
        const idx = chartHtml.indexOf(token)
        assert.ok(idx > prevIdx, `Expected ${token} after index ${prevIdx}, found ${idx}`)
        prevIdx = idx
      }
      assert.equal(chartHtml.includes('aria-label="脚本生命周期时机"'), false, "Chart code scripts must not show 时机 selector")
      assert.ok(chartHtml.includes("自定义设置项(code/sample_1.lua)"))

      // Non-chart text layer keeps 时机 selector
      const textLayer: EditableLayer = {
        id: "txt-code",
        name: "单行文本",
        center: [0, 0, 0],
        size: [2, 1, 0.5],
        color: [1, 1, 1],
        category: "text",
        presetId: "text-single",
        widgetConfig: {
          content: "A",
          tBarScripts: [
            { id: "ts-1", name: "脚本 1", hook: "mounted", enabled: true, code: "" },
          ],
        } as EditableLayer["widgetConfig"],
      }
      const textHtml = renderInspector({
        scene: makeBoardScene([textLayer]),
        selectedLayer: textLayer,
        activeTab: "code",
      })
      assert.ok(textHtml.includes('aria-label="脚本生命周期时机"'))
    })
  })

  describe("Right Panel — 数据 (ChartDataEditor & dataEngine runtime)", () => {
    it("executes 排序后数据筛选 (limit, rowIndex, direct, disabled edge cases) in resolveLayerChartState and preserves on column rename", () => {
      // 1. Sort desc + limit top 2
      const top2Layer = makeChartLayer(
        "c-sort-top2",
        "barGrouped",
        {},
        {
          sort: {
            field: "value",
            order: "desc",
            postFilterEnabled: true,
            postFilter: { enabled: true, mode: "limit", startRow: 1, limitCount: 2 },
          },
        },
      )
      const top2Res = resolveLayerChartState(top2Layer, {})
      assert.deepEqual(
        top2Res.resolvedRows.map((r) => [r.name, r.value]),
        [
          ["示例2", 300],
          ["示例3", 200],
        ],
      )

      // 2. Sort asc + rowIndex 2 (2nd smallest)
      const secondMinLayer = makeChartLayer(
        "c-sort-row2",
        "barGrouped",
        {},
        {
          sort: {
            field: "value",
            order: "asc",
            postFilterEnabled: true,
            postFilter: { enabled: true, mode: "rowIndex", rowIndex: 2 },
          },
        },
      )
      const secondMinRes = resolveLayerChartState(secondMinLayer, {})
      assert.deepEqual(
        secondMinRes.resolvedRows.map((r) => [r.name, r.value]),
        [["示例1", 100]],
      )

      // 3. Out-of-bounds rowIndex edge case returns empty array
      const oobLayer = makeChartLayer(
        "c-sort-oob",
        "barGrouped",
        {},
        {
          sort: {
            field: "value",
            order: "asc",
            postFilterEnabled: true,
            postFilter: { enabled: true, mode: "rowIndex", rowIndex: 99 },
          },
        },
      )
      assert.deepEqual(resolveLayerChartState(oobLayer, {}).resolvedRows, [])

      // 4. Sort desc + direct judge (> 150)
      const directLayer = makeChartLayer(
        "c-sort-direct",
        "barGrouped",
        {},
        {
          sort: {
            field: "value",
            order: "desc",
            postFilterEnabled: true,
            postFilter: {
              enabled: true,
              mode: "direct",
              directField: "value",
              directOperator: "gt",
              directValue: "150",
            },
          },
        },
      )
      assert.deepEqual(
        resolveLayerChartState(directLayer, {}).resolvedRows.map((r) => r.name),
        ["示例2", "示例3"],
      )

      // 5. postFilterEnabled: false ignores postFilter
      const disabledPostLayer = makeChartLayer(
        "c-sort-disabled",
        "barGrouped",
        {},
        {
          sort: {
            field: "value",
            order: "desc",
            postFilterEnabled: false,
            postFilter: { enabled: true, mode: "limit", startRow: 1, limitCount: 1 },
          },
        },
      )
      assert.equal(resolveLayerChartState(disabledPostLayer, {}).resolvedRows.length, 4)

      // 6. buildChartSortPatch & renameChartColumnData preserve postFilter and rename directField
      const sortPatch = buildChartSortPatch(
        { name: [{ field: "name" }], value: [{ field: "value" }] },
        "value",
        "desc",
        {
          postFilterEnabled: true,
          postFilter: {
            enabled: true,
            mode: "direct",
            directField: "value",
            directOperator: "gt",
            directValue: "100",
          },
        },
      )
      const schema = getChartFieldSchema(top2Layer)
      const renamedPatch = renameChartColumnData(
        { ...top2Layer.chart!.data, ...sortPatch },
        schema,
        { name: [{ field: "name" }], value: [{ field: "value" }] },
        "value",
        "销售额",
      )
      const renamedSort = renamedPatch.sort as {
        field?: string
        postFilterEnabled?: boolean
        postFilter?: { directField?: string }
      }
      assert.equal(renamedSort.field, "销售额")
      assert.equal(renamedSort.postFilterEnabled, true)
      assert.equal(renamedSort.postFilter?.directField, "销售额")
    })

    it("renders 排序对象 + 排序后数据筛选, conditionally shows 数据联动 高级设置 with direction tabs, and restricts column header menu", () => {
      const layerNoLink = makeChartLayer(
        "c-data-1",
        "barGrouped",
        {},
        {
          sort: {
            field: "value",
            order: "desc",
            postFilterEnabled: true,
            postFilter: { enabled: true, mode: "limit", startRow: 1, limitCount: 3 },
          },
          linkage: { broadcastEnabled: false, receiveEnabled: false },
        },
      )
      const otherLayer = makeChartLayer("c-data-2", "line", {})

      const htmlNoLink = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(ChartDataEditor, {
            layer: layerNoLink,
            disabled: false,
            onUpdateLayer: noop,
            allLayers: [layerNoLink, otherLayer],
            defaultOpenSections: { sort: true, linkage: true },
          }),
        ),
      )
      assert.ok(htmlNoLink.includes("排序对象"))
      assert.equal(htmlNoLink.includes("排序字段"), false)
      assert.ok(htmlNoLink.includes("排序后数据筛选"))
      assert.ok(htmlNoLink.includes('id="sort-post-filter-start-row"'))
      assert.ok(htmlNoLink.includes('id="sort-post-filter-limit-count"'))
      assert.ok(htmlNoLink.includes("联动其他组件"))
      assert.ok(htmlNoLink.includes("受其他组件联动"))
      assert.equal(htmlNoLink.includes("数据联动高级设置"), false, "高级设置 hidden when both linkage switches are OFF")

      // When both linkage directions & advancedEnabled are ON, render 联动组件选择 with independent direction tabs
      const layerBothLink = makeChartLayer(
        "c-data-link-both",
        "barGrouped",
        {},
        {
          linkage: {
            broadcastEnabled: true,
            receiveEnabled: true,
            advancedEnabled: true,
            broadcastMode: "exclude",
            broadcastTargetIds: [otherLayer.id],
            receiveMode: "include",
            receiveSourceIds: [],
          },
        },
      )
      const htmlBothLink = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(ChartDataEditor, {
            layer: layerBothLink,
            disabled: false,
            onUpdateLayer: noop,
            allLayers: [layerBothLink, otherLayer],
            defaultOpenSections: { linkage: true },
          }),
        ),
      )
      assert.ok(htmlBothLink.includes("数据联动高级设置"))
      assert.ok(htmlBothLink.includes("联动组件选择"))
      assert.equal(htmlBothLink.includes("联动组件选择 - 联动其他组件"), false)
      assert.ok(htmlBothLink.includes("黑名单模式"))
      assert.ok(htmlBothLink.includes("白名单模式"))
      assert.ok(htmlBothLink.includes("已选 1 个组件"))

      // Verify ChartDataEditor source removes non-conforming column header menu items (Radix ContextMenu portals don't render in SSR closed state)
      const srcPath = path.resolve(import.meta.dirname, "../components/ChartDataEditor.tsx")
      const src = fs.readFileSync(srcPath, "utf8")
      assert.equal(src.includes("在左侧插入列"), false)
      assert.equal(src.includes("在右侧插入列"), false)
      assert.equal(src.includes('"date", "boolean"'), false)
    })

    it("executes 排序后数据筛选 on 1-row charts and syncs dataFilter/postFilter directField on column rename & delete", () => {
      const singleRowLayer = makeChartLayer(
        "c-one-row",
        "barGrouped",
        {},
        {
          rows: [{ name: "唯一项", value: 42 }],
          sort: {
            field: "value",
            order: "desc",
            postFilterEnabled: true,
            postFilter: {
              enabled: true,
              mode: "direct",
              directField: "value",
              directOperator: ">",
              directValue: "100",
            },
          },
        },
      )
      const res = resolveLayerChartState(singleRowLayer)
      assert.deepEqual(res.chartState.data.rows, [], "1-row chart must still apply postFilter after sort")

      const schema = getChartFieldSchema(singleRowLayer)
      const bindings = { name: [{ field: "name" }], value: [{ field: "value" }, { field: "value2" }] }
      const chartDataWithFilters: Record<string, unknown> = {
        rows: [{ name: "A", value: 10, value2: 20 }],
        dataFilter: { enabled: true, mode: "direct", directField: "value2", directOperator: ">", directValue: "5" },
        sort: {
          field: "value",
          order: "desc",
          postFilterEnabled: true,
          postFilter: { enabled: true, mode: "direct", directField: "value2", directOperator: ">=", directValue: "10" },
        },
      }
      const renamed = renameChartColumnData(chartDataWithFilters, schema, bindings, "value2", "利润")
      assert.equal((renamed.dataFilter as { directField?: string }).directField, "利润")
      assert.equal(
        (renamed.sort as { postFilter?: { directField?: string } }).postFilter?.directField,
        "利润",
      )

      const deleted = deleteChartColumnData(chartDataWithFilters, schema, bindings, "value2")
      assert.equal((deleted.dataFilter as { directField?: string }).directField, undefined)
      assert.equal(
        (deleted.sort as { postFilter?: { directField?: string } }).postFilter?.directField,
        undefined,
      )
    })
  })

  describe("Review Remediation: Runtime Color Conditions, chartClickObject, Axis/Shape Guards & Per-Tab Highlight Fields", () => {
    it("evaluates inline 条件样式 (project/condition & all 10 direct operators) into DTCH and never matches 0 on empty field", () => {
      const conditionContext: KitConditionContext = {
        conditions: [
          {
            id: "cond-alarm",
            name: "告警",
            groups: [[{ sourceId: "$current", field: "status", operator: "=", value: "alarm", selector: "each", index: 1 }]],
          },
        ],
        sources: {},
      }
      const rows = [
        { name: "北京", value: 0, value2: 10, status: "normal", note: "" },
        { name: "上海", value: 120, value2: 50, status: "alarm", note: "重点城市" },
        { name: "深圳", value: 80, value2: 90, status: "normal", note: "沿海" },
      ]

      const encode = (
        kind: "barGrouped" | "line" | "pie" | "pie3d",
        rules: Record<string, unknown>[],
        variant?: string,
      ) => {
        const bytes = encodeChartSnapshot({
          id: `cond-${kind}`,
          name: `cond-${kind}`,
          color: "#1087e4",
          chart: {
            kind,
            data: {
              rows,
              tBarFields: { category: "name", values: ["value", "value2"] },
              chart: {
                ...(variant ? { variant } : {}),
                seriesCount: kind === "pie" || kind === "pie3d" ? 1 : 2,
                colorConditionsEnabled: true,
                colorConditions: rules,
              },
            },
          },
          conditionContext,
        })
        return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).style()!
      }

      // 1. Both mode: "project" and legacy mode: "condition" resolve identically across barGrouped, tBar, line, pie
      for (const [kind, variant] of [
        ["barGrouped", undefined],
        ["barGrouped", "tBar"],
        ["line", undefined],
        ["pie", undefined],
      ] as const) {
        for (const mode of ["project", "condition"] as const) {
          const style = encode(kind, [{ mode, conditionId: "cond-alarm", series: 0, color: "#ef4444" }], variant)
          assert.equal(style.colorConditionsLength(), 1, `${kind}/${variant ?? "std"}/${mode}`)
          assert.deepEqual(
            Array.from(style.colorConditions(0)!.matchedRowsArray()!),
            [1],
            `${kind}/${variant ?? "std"}/${mode} matched rows`,
          )
        }
      }

      // 2. Direct mode with all 10 operators evaluates accurately on string & numeric columns
      const directCases: Array<{ field: string; op: string; value: string; expected: number[] }> = [
        { field: "name", op: "=", value: "上海", expected: [1] },
        { field: "name", op: "!=", value: "上海", expected: [0, 2] },
        { field: "value", op: ">", value: "80", expected: [1] },
        { field: "value", op: ">=", value: "80", expected: [1, 2] },
        { field: "value", op: "<", value: "80", expected: [0] },
        { field: "value", op: "<=", value: "80", expected: [0, 2] },
        { field: "note", op: "contains", value: "重点", expected: [1] },
        { field: "note", op: "notContains", value: "重点", expected: [2] },
        { field: "note", op: "empty", value: "", expected: [0] },
        { field: "note", op: "notEmpty", value: "", expected: [1, 2] },
      ]
      for (const tc of directCases) {
        const style = encode("barGrouped", [
          { mode: "direct", series: 0, field: tc.field, op: tc.op, value: tc.value, color: "#22c55e" },
        ])
        assert.equal(style.colorConditionsLength(), 1, `direct ${tc.op}`)
        assert.deepEqual(
          Array.from(style.colorConditions(0)!.matchedRowsArray()!),
          tc.expected,
          `direct ${tc.field} ${tc.op} ${tc.value}`,
        )
      }

      // 3. Direct mode on pie & pie3d (non-column / wireColorConditions fallback) & empty-field / missing-conditionId guard (must NOT match row 0 with value: 0)
      for (const pieKind of ["pie", "pie3d"] as const) {
        const pieDirect = encode(pieKind, [
          { mode: "direct", series: -1, field: "name", op: "contains", value: "深", color: "#f59e0b" },
        ])
        assert.equal(pieDirect.colorConditionsLength(), 1, pieKind)
        assert.deepEqual(Array.from(pieDirect.colorConditions(0)!.matchedRowsArray()!), [2], pieKind)
      }

      const unconfigured = encode("barGrouped", [
        { mode: "direct", series: 0, field: "", op: "empty", value: "", color: "#ea8146" },
        { mode: "project", series: 0, conditionId: "", color: "#ea8146" },
      ])
      assert.equal(unconfigured.colorConditionsLength(), 0, "unconfigured direct/project rules must not fall through to value === 0")

      // 4. Pie DataColorsEditor displays series: -1 rules (not filtered out by seriesIndex=0)
      const pieLayer = makeChartLayer("c-pie-cond", "pie", {
        colorConditionsEnabled: true,
        colorConditions: [
          { mode: "direct", series: -1, field: "name", op: "=", value: "示例1", color: "#ff5500" },
        ],
      })
      const pieHtml = renderChartPanel(pieLayer, { "pie-colors": true })
      assert.ok(pieHtml.includes("示例1"), "DataColorsEditor must display series: -1 condition rules")
    })

    it("enforces chartClickObject ('component' vs 'element') in matchChartElementRules, LayerInteractions, and InspectorPanel labels", () => {
      const compRule: InteractionRule = {
        id: "r-comp",
        enabled: true,
        trigger: "click",
        chartClickObject: "component",
        action: "hide-layer",
        target: "target-a",
        delayMs: 0,
      }
      const elemRule: InteractionRule = {
        id: "r-elem",
        enabled: true,
        trigger: "click",
        chartClickObject: "element",
        allItems: "示例2",
        cancelTrigger: true,
        action: "hide-layer",
        target: "target-b",
        delayMs: 0,
      }

      // matchChartElementRules: excludes "component", filters "element" by allItems & cancelTrigger
      assert.deepEqual(matchChartElementRules([compRule, elemRule], "示例1", false), [])
      assert.deepEqual(
        matchChartElementRules([compRule, elemRule], "示例2", false).map((r) => r.id),
        ["r-elem"],
      )
      assert.deepEqual(
        matchChartElementRules([compRule, elemRule], "示例2", true).map((r) => r.id),
        ["r-elem"],
      )

      // LayerInteractions.run on chart layer: runs "component" ONLY, skips "element" unless passed as testRule
      const chartLayer = makeChartLayer("c-int", "barGrouped", {}, {}, { interactions: [compRule, elemRule] })
      const targetA: EditableLayer = {
        id: "target-a",
        name: "目标A",
        center: [0, 0, 0],
        size: [1, 1, 1],
        color: [1, 1, 1],
        category: "text",
      }
      const targetB: EditableLayer = {
        id: "target-b",
        name: "目标B",
        center: [0, 0, 0],
        size: [1, 1, 1],
        color: [1, 1, 1],
        category: "text",
      }
      const boardInput = {
        mode: "preview" as const,
        activeBoard: {
          id: "b1",
          name: "B1",
          scene: makeBoardScene([chartLayer, targetA, targetB]),
          settings: DEFAULT_BOARD_SETTINGS,
        },
        selectedId: null,
        selectedIds: [],
        grid: false,
        rulers: false,
        showFrames: false,
        viewportKey: "v1",
      }
      const li = new LayerInteractions()
      const res = li.run(boardInput, "c-int", "click")
      assert.equal(res.changed, true)
      const applied = li.apply(boardInput)
      assert.equal(applied.activeBoard.scene.cuboids?.find((l) => l.id === "target-a")?.hidden, true)
      assert.equal(applied.activeBoard.scene.cuboids?.find((l) => l.id === "target-b")?.hidden, undefined)

      // Explicit testRule still runs element rule
      const testRes = li.run(boardInput, "c-int", "click", elemRule)
      assert.equal(testRes.changed, true)
      assert.equal(li.apply(boardInput).activeBoard.scene.cuboids?.find((l) => l.id === "target-b")?.hidden, true)

      // InspectorPanel renders "点击" group header and click-object subtitle for chart click rules
      const intHtml = renderInspector({
        scene: makeBoardScene([chartLayer, targetA, targetB]),
        selectedLayer: chartLayer,
        activeTab: "interaction",
      })
      assert.ok(intHtml.includes(">点击<"))
      assert.ok(intHtml.includes("组件 ·"))
      assert.ok(intHtml.includes("组件内元素 ·"))
    })

    it("fixes axis defaults/intervalMode/when guards, barWidth/animationLoop/barShape/barStackGap, kitType ranking, and nine-patch defaults", () => {
      // Axis fallbacks & intervalMode parity
      const xGroups = axisGroups(AXIS_KEY_MAPS.X)
      const yGroups = axisGroups(AXIS_KEY_MAPS.Y)
      const rGroups = axisGroups(AXIS_KEY_MAPS.Right)
      const byKey = (groups: ReturnType<typeof axisGroups>, key: string) =>
        groups.flatMap((g) => g.fields).find((f) => f.key === key)

      assert.equal(byKey(xGroups, "showXAxis")?.fallback, true)
      assert.equal(byKey(yGroups, "showYAxis")?.fallback, true)
      assert.equal(byKey(rGroups, "showRightAxis")?.fallback, false)
      assert.equal(byKey(xGroups, "showAxisLineX")?.fallback, true)
      assert.equal(byKey(yGroups, "showAxisLineY")?.fallback, false)
      assert.equal(byKey(xGroups, "showGridX")?.fallback, false)
      assert.equal(byKey(yGroups, "showGridY")?.fallback, true)
      assert.equal(byKey(yGroups, "showAxisLabelY")?.fallback, true)

      // Y axis line subfields hidden by default (showAxisLineY defaults false), visible when true
      assert.equal(byKey(yGroups, "axisLineColorY")?.when?.({}), false)
      assert.equal(byKey(yGroups, "axisLineColorY")?.when?.({ showAxisLineY: true }), true)
      // Y axis grid subfields visible by default (showGridY defaults true), hidden when false
      assert.equal(byKey(yGroups, "gridStyleY")?.when?.({}), true)
      assert.equal(byKey(yGroups, "gridStyleY")?.when?.({ showGridY: false }), false)
      // Grid style has exact 2 options: 直线 / 虚线 (no 点线)
      const gridStyleField = byKey(yGroups, "gridStyleY")
      assert.equal(gridStyleField?.control.kind, "radio")
      if (gridStyleField?.control.kind === "radio") {
        assert.deepEqual(gridStyleField.control.options.map(([v]) => v), ["solid", "dashed"])
      }
      // 间隔方式 has 数值 / 数量 and is gated by rangeMode === "custom" + showAxisLabel !== false
      const intervalModeField = byKey(yGroups, "axisIntervalModeY")
      assert.equal(intervalModeField?.control.kind, "radio")
      if (intervalModeField?.control.kind === "radio") {
        assert.deepEqual(intervalModeField.control.options, [["value", "数值"], ["count", "数量"]])
      }
      assert.equal(intervalModeField?.when?.({}), false)
      assert.equal(intervalModeField?.when?.({ axisRangeModeY: "custom" }), true)
      assert.equal(intervalModeField?.when?.({ axisRangeModeY: "custom", showAxisLabelY: false }), false)
      assert.equal(byKey(yGroups, "yLabelOffset")?.when?.({ showAxisLabelY: false }), false)

      // barWidthMode auto hides barWidth on fresh {}, shows when barWidthMode="custom" or legacy barWidth > 1
      const barFields = chartSections("barGrouped", {})
        .find((s) => s.id === "shape")!
        .tabs!.flatMap((t) => t.groups.flatMap((g) => g.fields))
      const barWidthField = barFields.find((f) => f.key === "barWidth")
      assert.equal(barWidthField?.when?.({}), false)
      assert.equal(barWidthField?.when?.({ barWidthMode: "custom" }), true)
      assert.equal(barWidthField?.when?.({ barWidth: 24 }), true)
      const barShapeField = barFields.find((f) => f.key === "barShape")
      if (barShapeField?.control.kind === "select") {
        const labels = barShapeField.control.options.map(([, l]) => l)
        assert.equal(new Set(labels).size, labels.length, "barShape option labels must be unique")
      }

      // barStackGap label is 图形间距
      const stackedShapeFields = chartSections("barStacked", {})
        .find((s) => s.id === "shape")!
        .tabs!.flatMap((t) => t.groups.flatMap((g) => g.fields))
      assert.equal(stackedShapeFields.find((f) => f.key === "barStackGap")?.label, "图形间距")

      // animationInterval hidden when animationLoop is unset/false, visible only when true
      const animFields = ANIMATION_GROUPS.flatMap((g) => g.fields)
      const animInterval = animFields.find((f) => f.key === "animationInterval")
      assert.equal(animInterval?.when?.({}), false)
      assert.equal(animInterval?.when?.({ animationLoop: true }), true)

      // BAR_TEXT_TAB_GROUPS (dualAxis) uses labelColorMode radio & 显示X轴名称 & gates labelSpacing
      const dualBarFields = BAR_TEXT_TAB_GROUPS.flatMap((g) => g.fields)
      assert.equal(dualBarFields.find((f) => f.key === "labelColorMode")?.control.kind, "radio")
      assert.equal(dualBarFields.find((f) => f.key === "labelColor")?.when?.({ labelColorMode: "follow" }), false)
      assert.equal(dualBarFields.find((f) => f.key === "labelSpacing")?.when?.({ labelPosition: "inside" }), false)
      assert.equal(dualBarFields.find((f) => f.key === "labelShowCategory")?.label, "显示X轴名称")

      // Ranking preserved when kitType is widget.echarts.column, excluded for histogram/percent/waterfall
      assert.equal(chartSupportsRanking("barGrouped", { kitType: "widget.echarts.column" }), true)
      assert.equal(chartSupportsRanking("bar", { variant: "histogram" }), false)
      assert.equal(chartSupportsRanking("bar", { kitType: "widget.echarts.histogram" }), false)
      assert.equal(chartSupportsRanking("barStacked", { kitType: "widget.echarts.column-percent" }), false)
      const columnKitSections = chartSections("barGrouped", { kitType: "widget.echarts.column" })
      const labelTabTitles = columnKitSections.find((s) => s.id === "labels")?.tabs?.map((t) => t.title) ?? []
      assert.ok(labelTabTitles.includes("排名文本"), "barGrouped with widget.echarts.column kitType must keep 排名文本")

      // Nine-patch default insets are 10 (not 0)
      const npLayer = makeChartLayer("c-np", "barGrouped", {
        showBackground: true,
        panelBackgroundFillMode: "stretch",
        panelBackgroundNinePatch: true,
      })
      const npHtml = renderChartPanel(npLayer, { background: true })
      assert.ok(npHtml.includes('id="chart-layer-bg-ninepatch-0"'))
      assert.ok(npHtml.includes('value="10"'), "nine-patch default inset should be 10px")

      // Per-tab HighlightSeriesEditor / SeriesColorsEditor 数据字段 resolution (returns "无" for spare tabs)
      const twoSeriesLayer = makeChartLayer("c-2s", "barGrouped", {})
      assert.equal(resolveChartSeriesFieldName(twoSeriesLayer, {}, 0), "值1")
      assert.equal(resolveChartSeriesFieldName(twoSeriesLayer, {}, 1), "值2")
      assert.equal(resolveChartSeriesFieldName(twoSeriesLayer, {}, 2), "无")
    })
  })

  describe("Round 2: Left Panel, Shared Chart Controls, 16-Category Parity & Preview Component Click", () => {
    it("enforces Left Panel 1:1 parity: 2D header filter-only, persistent Lock-before-Eye, locked 2-item & sub-board 4-item menus, 426px delete modal, and group-delete semantics", () => {
      const lockedHiddenLayer: EditableLayer = {
        ...makeChartLayer("lh-1", "barGrouped", {}),
        name: "锁定隐藏图表",
        locked: true,
        hidden: true,
      }
      const boardHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(LayerList, {
            board: true,
            boardName: "子看板1",
            layers: [lockedHiddenLayer],
            selectedIds: [],
            disabled: false,
            atCapacity: false,
            onToggleCollapse: noop,
            onSelect: noop,
            onUpdate: noop,
            onRemove: noop,
            onDuplicate: noop,
            onMove: noop,
          }),
        ),
      )
      // 2D 看板图层 header ONLY has filter icon, NO collapse icon
      assert.ok(boardHtml.includes('aria-label="筛选/搜索图层"'))
      assert.equal(boardHtml.includes('aria-label="收起看板图层"'), false, "2D 看板图层 header must not render collapse icon")

      // Persistent non-hover status icons render Lock strictly before Eye
      const lockBtnIdx = boardHtml.indexOf('aria-label="解锁 锁定隐藏图表"')
      const eyeBtnIdx = boardHtml.indexOf('aria-label="显示 锁定隐藏图表"')
      assert.ok(lockBtnIdx > 0 && eyeBtnIdx > 0 && lockBtnIdx < eyeBtnIdx, "Persistent Lock icon must precede Eye icon")

      // 3D 模型图层 (!board) retains collapse button
      const twinHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(LayerList, {
            board: false,
            boardName: "场景",
            layers: [lockedHiddenLayer],
            selectedIds: [],
            disabled: false,
            atCapacity: false,
            onToggleCollapse: noop,
            onSelect: noop,
            onUpdate: noop,
            onRemove: noop,
            onDuplicate: noop,
            onMove: noop,
          }),
        ),
      )
      assert.ok(twinHtml.includes('aria-label="收起看板图层"'))

      // Verify context-menu rules in LayerList source (locked 2-item menus + no paste items on 2D boards)
      const layerListSrc = fs.readFileSync(
        path.resolve(import.meta.dirname, "../components/LayerList.tsx"),
        "utf8",
      )
      assert.ok(layerListSrc.includes("{board && allGroupLocked ? ("), "Locked 2D group menu must collapse to 2 items")
      assert.ok(layerListSrc.includes("{board && effectiveLocked ? ("), "Locked 2D layer menu must collapse to 2 items")
      assert.ok(layerListSrc.includes("{!board && canPasteLayer && onPasteLayer && ("), "2D board must hide 粘贴组件")
      assert.ok(layerListSrc.includes("{!board && canPasteBoardInteraction && onPasteBoardInteraction && ("), "2D 子看板 must hide 粘贴交互")
      assert.ok(layerListSrc.includes("{!board && canPasteBoardStyle && onPasteBoardStyle && ("), "2D 子看板 must hide 粘贴样式")
      assert.ok(layerListSrc.includes("{!board && canPasteLayerInteraction && onPasteLayerInteraction && ("), "2D layer must hide 粘贴交互")
      assert.ok(layerListSrc.includes("{!board && canPasteStyle && ("), "2D layer must hide 粘贴样式")

      // SceneEditor 1:1 426px 删除提醒 modal
      const sceneEditorSrc = fs.readFileSync(
        path.resolve(import.meta.dirname, "../components/SceneEditor.tsx"),
        "utf8",
      )
      assert.ok(sceneEditorSrc.includes("w-[426px]"))
      assert.ok(sceneEditorSrc.includes("<ShanhaibiWarningTriangleIcon />"))
      assert.ok(sceneEditorSrc.includes("是否删除${deleteConfirmTargetNames[0]}？"))

      // Group deletion semantics: unlocked parent 分组面板 deletes locked child; direct delete on locked child or child of locked parent is a no-op
      const unlockedGroup: EditableLayer = {
        id: "grp-1",
        name: "分组面板1",
        center: [0, 0, 0],
        size: [2, 1, 2],
        color: [1, 1, 1],
        presetId: BOARD_GROUP_PANEL_PRESET_ID,
        kit: {
          templateId: BOARD_GROUP_PANEL_PRESET_ID,
          widgetType: "widget.group.panel",
          source: { type: "widget.group.panel" },
        },
      }
      const lockedChild: EditableLayer = {
        ...makeChartLayer("child-locked", "barGrouped", {}),
        parentId: "grp-1",
        locked: true,
      }
      const unlockedChild: EditableLayer = {
        ...makeChartLayer("child-unlocked", "barGrouped", {}),
        parentId: "grp-locked",
      }
      const lockedGroup: EditableLayer = {
        ...unlockedGroup,
        id: "grp-locked",
        name: "锁定分组",
        locked: true,
      }
      const allLayers = [unlockedGroup, lockedChild, lockedGroup, unlockedChild]

      const groupDeleteTargets = layerDeletionTargets(allLayers, ["grp-1"], false).map((l) => l.id)
      assert.deepEqual(groupDeleteTargets, ["grp-1", "child-locked"], "Deleting unlocked 分组面板 must delete its locked children")
      assert.deepEqual(layerDeletionTargets(allLayers, ["child-locked"], false), [], "Direct Delete on locked layer must no-op")
      assert.deepEqual(layerDeletionTargets(allLayers, ["grp-locked"], false), [], "Direct Delete on locked group must no-op")
      assert.deepEqual(layerDeletionTargets(allLayers, ["child-unlocked"], false), [], "Direct Delete on child of locked group must no-op")
    })

    it("matches non-LayerInteractions chartClickObject='component' click rules for preview-mode parity", () => {
      const targetText: EditableLayer = {
        id: "txt-1",
        name: "文本1",
        category: "text",
        center: [0, 0, 0],
        size: [1, 1, 1],
        color: [1, 1, 1],
      }
      const targetChart = makeChartLayer("chart-2", "line", {})
      const rules: InteractionRule[] = [
        { id: "r-state", name: "切状态", enabled: true, trigger: "click", chartClickObject: "component", action: "switch-state", target: "chart-2", delayMs: 0, actionPayload: "state-b" },
        { id: "r-emit", name: "派发事件", enabled: true, trigger: "click", chartClickObject: "component", action: "emit-event", target: "__self__", delayMs: 0, actionPayload: "evt-a" },
        { id: "r-payload", name: "写入数据", enabled: true, trigger: "click", chartClickObject: "component", action: "payload-write", target: "ds-1", delayMs: 0, actionPayload: "x" },
        { id: "r-opt-chart", name: "改图表", enabled: true, trigger: "click", chartClickObject: "component", action: "update-setting", target: "chart-2", delayMs: 0, actionPayload: "{}" },
        { id: "r-opt-text", name: "改文本", enabled: true, trigger: "click", chartClickObject: "component", action: "update-setting", target: "txt-1", delayMs: 0, actionPayload: "hi" },
        { id: "r-toggle", name: "切换显隐", enabled: true, trigger: "click", chartClickObject: "component", action: "toggle-layer", target: "txt-1", delayMs: 0 },
        { id: "r-elem", name: "点击元素", enabled: true, trigger: "click", chartClickObject: "element", action: "switch-state", target: "chart-2", delayMs: 0, actionPayload: "state-c" },
        { id: "r-off", name: "禁用", enabled: false, trigger: "click", chartClickObject: "component", action: "emit-event", target: "__self__", delayMs: 0 },
      ]
      const srcChart = { ...makeChartLayer("chart-1", "barGrouped", {}), interactions: rules }
      const lookup = new Map<string, EditableLayer>([
        [targetText.id, targetText],
        [targetChart.id, targetChart],
        [srcChart.id, srcChart],
      ])
      const matched = matchChartComponentClickRules(srcChart, (id) => lookup.get(id)).map((r) => r.id)
      assert.deepEqual(matched, ["r-state", "r-emit", "r-payload", "r-opt-chart"])
    })

    it("enforces 32-font Select + disabled U/S, 12 legend positions & 6 markers, barTopShape 3 types, 动态纹理, tooltip split, and zoomBottom=10", () => {
      // 32 fonts + backwards-compatible font option resolution
      assert.equal(columnTextFontFamilies.length, 32, "Shanhaibi chart font picker must have 32 fonts")
      assert.equal(columnTextFontFamilyOption("Noto Sans CJK SC"), "board-cjk")
      assert.equal(columnTextFontFamilyOption("Courier New"), "monospace")
      assert.equal(columnTextFontFamilyOption("微软雅黑"), "Microsoft YaHei")

      // Zero fontPlain field definitions left in chartConfigSchema / chartKitSections
      const schemaSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../components/inspector/chartConfigSchema.ts"), "utf8")
      const kitSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../components/inspector/chartKitSections.ts"), "utf8")
      assert.equal(/control:\s*\{\s*kind:\s*"fontPlain"/.test(schemaSrc), false, "chartConfigSchema fields must not use fontPlain")
      assert.equal(kitSrc.includes('kind: "fontPlain"'), false, "chartKitSections must not use fontPlain")
      assert.equal(
        axisGroups(AXIS_KEY_MAPS.X).flatMap((g) => g.fields).find((f) => f.key === "axisNameFontFamilyX")?.control.kind,
        "font",
      )
      assert.equal(
        LEGEND_GROUPS.flatMap((g) => g.fields).find((f) => f.key === "legendFontFamily")?.control.kind,
        "font",
      )
      assert.equal(
        BAR_TEXT_TAB_GROUPS.flatMap((g) => g.fields).find((f) => f.key === "labelFontFamily")?.control.kind,
        "font",
      )

      // SSR ChartConfigPanel renders <Select> font picker (no 系统默认字体 input) and disables U/S buttons
      const fontLayer = makeChartLayer("c-font", "barGrouped", { showLabels: true })
      const fontHtml = renderChartPanel(fontLayer, { labels: true, axes: true })
      assert.equal(fontHtml.includes('placeholder="系统默认字体"'), false)
      assert.ok(fontHtml.includes('aria-label="字体下划线"'))
      // DEF-CHART-06: Rust `decorated_text_format` supports underline/strikethrough, so U/S buttons are enabled.
      assert.equal(fontHtml.includes('aria-label="字体下划线" disabled=""'), false, "U chart font decoration button must be enabled")
      assert.equal(fontHtml.includes('aria-label="字体删除线" disabled=""'), false, "S chart font decoration button must be enabled")

      // 12 legend positions & 6 legend markers + 翻页 labels + wire backwards compatibility
      assert.equal(LEGEND_POSITION_OPTIONS.length, 12)
      assert.equal(LEGEND_MARKER_OPTIONS.length, 6)
      assert.deepEqual(LEGEND_MARKER_OPTIONS.map(([, l]) => l), ["默认", "圆点", "圆角方形", "三角形", "菱形", "正方形"])
      const legendFields = LEGEND_GROUPS.flatMap((g) => g.fields)
      for (const expectedLabel of ["按钮文字样式", "按钮大小", "按钮和文字间隔", "图例和按钮间隔", "翻页颜色", "禁止翻页颜色"]) {
        assert.ok(legendFields.some((f) => f.label === expectedLabel), `LEGEND_GROUPS missing ${expectedLabel}`)
      }
      // Wire encodes all 12 positions natively & preserves legacy keys
      for (const [pos, expected] of [
        ["left-top", LegendPosition.LeftTop],
        ["left-center", LegendPosition.Left],
        ["left-bottom", LegendPosition.LeftBottom],
        ["right-top", LegendPosition.RightTop],
        ["right-center", LegendPosition.Right],
        ["right-bottom", LegendPosition.RightBottom],
        ["top-left", LegendPosition.TopLeft],
        ["top-center", LegendPosition.TopCenter],
        ["top-right", LegendPosition.TopRight],
        ["bottom-left", LegendPosition.BottomLeft],
        ["bottom-center", LegendPosition.BottomCenter],
        ["bottom-right", LegendPosition.BottomRight],
      ] as const) {
        const bytes = encodeChartSnapshot({
          id: "lp", name: "lp", color: "#1087e4",
          chart: { kind: "barGrouped", data: { rows: [{ name: "A", value: 10 }], chart: { legendPosition: pos } } },
        })
        const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
        assert.equal(snap.style()?.legendPosition(), expected)
      }
      // Triangle / Diamond markers encode natively and legacy lineCircle still decodes as LineCircle
      for (const [marker, expected] of [
        ["triangle", LegendMarker.Triangle],
        ["diamond", LegendMarker.Diamond],
        ["lineCircle", LegendMarker.LineCircle],
      ] as const) {
        const markerBytes = encodeChartSnapshot({
          id: "lm", name: "lm", color: "#1087e4",
          chart: { kind: "line", data: { rows: [{ name: "A", value: 10 }], chart: { legendMarker: marker } } },
        })
        assert.equal(ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(markerBytes)).style()?.legendMarker(), expected)
      }

      // BAR_TOP_GROUPS exact 3 types (多边形 / 圆 / 图片) + 开启顶部位置 + 图形设置
      const topFields = BAR_TOP_GROUPS.flatMap((g) => g.fields)
      assert.equal(topFields.find((f) => f.key === "barTopShapePosition")?.label, "开启顶部位置")
      assert.equal(topFields.find((f) => f.key === "barTopShapePosition")?.control.kind, "toggle")
      const topType = topFields.find((f) => f.key === "barTopShapeType")
      assert.equal(topType?.control.kind, "radio")
      if (topType?.control.kind === "radio") {
        assert.deepEqual(topType.control.options, [["polygon", "多边形"], ["circle", "圆"], ["image", "图片"]])
      }
      assert.equal(topFields.find((f) => f.key === "barTopShapeRadius")?.when?.({ barTopShape: true, barTopShapeType: "circle" }), true)
      assert.equal(topFields.find((f) => f.key === "barTopShapeRadius")?.when?.({ barTopShape: true, barTopShapeType: "polygon" }), false)
      assert.equal(topFields.find((f) => f.key === "barTopShapeHeight")?.when?.({ barTopShape: true, barTopShapeType: "circle" }), false)
      assert.equal(topFields.find((f) => f.key === "barTopShapeImageCommon")?.label, "图形设置")
      // Wire native TopShapeType.Circle + barTopRadius + BarShape + PercentDenominatorMode + per-series line overrides
      const circleTopBytes = encodeChartSnapshot({
        id: "ct", name: "ct", color: "#1087e4",
        chart: {
          kind: "barPercent",
          data: {
            rows: [{ name: "A", value: 10 }],
            chart: {
              barTopShape: true,
              barTopShapePosition: false,
              barTopShapeType: "circle",
              barTopShapeRadius: 8,
              barShape: "invertedTriangle",
              percentDenominatorMode: "custom",
              percentDenominatorCustom: 250,
            },
          },
        },
      })
      const circleTopSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(circleTopBytes))
      assert.equal(circleTopSnap.style()?.barTopAtBottom(), true)
      assert.equal(circleTopSnap.style()?.barTopShapeType(), TopShapeType.Circle)
      assert.equal(circleTopSnap.style()?.barTopRadius(), 8)
      assert.equal(circleTopSnap.style()?.barShape(), BarShape.InvertedTriangle)
      assert.equal(circleTopSnap.style()?.percentDenominatorMode(), PercentDenominatorMode.Custom)
      assert.equal(circleTopSnap.style()?.percentDenominatorCustom(), 250)

      const lineOverrideBytes = encodeChartSnapshot({
        id: "lo", name: "lo", color: "#1087e4",
        chart: {
          kind: "line",
          data: {
            rows: [{ name: "A", value: 10, value2: 20 }],
            chart: {
              seriesStyleEnabled: true,
              seriesStyles: [
                { lineStyle: "dashed", smooth: true, pointShape: "triangle", pointSize: 10, lineWidth: 4 },
                { lineStyle: "dotted", smooth: false, pointShape: "arrow", pointSize: 6, lineWidth: 1.5 },
              ],
            },
          },
        },
      })
      const lineOverrideSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(lineOverrideBytes))
      assert.equal(lineOverrideSnap.series(0)?.smoothOverride(), 1)
      assert.equal(lineOverrideSnap.series(0)?.pointShapeOverride(), PointShape.Triangle)
      assert.equal(lineOverrideSnap.series(0)?.pointSizeOverride(), 10)
      assert.equal(lineOverrideSnap.series(0)?.lineWidthOverride(), 4)
      assert.equal(lineOverrideSnap.series(1)?.smoothOverride(), 0)
      assert.equal(lineOverrideSnap.series(1)?.pointShapeOverride(), PointShape.Arrow)
      assert.equal(lineOverrideSnap.series(1)?.pointSizeOverride(), 6)
      assert.equal(lineOverrideSnap.series(1)?.lineWidthOverride(), 1.5)

      // BAR_TEXTURE_GROUPS labels: 动态纹理 / 动态纹理时长
      const texFields = BAR_TEXTURE_GROUPS.flatMap((g) => g.fields)
      assert.equal(texFields.find((f) => f.key === "barTextureImageAnimation")?.label, "动态纹理")
      assert.equal(texFields.find((f) => f.key === "barTextureImageAnimationDuration")?.label, "动态纹理时长")

      // 缩略轴 zoomBottom default 10px (schema + wire)
      assert.equal(ZOOM_BASIC_GROUPS.flatMap((g) => g.fields).find((f) => f.key === "zoomBottom")?.fallback, 10)
      const zoomBytes = encodeChartSnapshot({
        id: "zb", name: "zb", color: "#1087e4",
        chart: { kind: "barGrouped", data: { rows: [{ name: "A", value: 10 }], chart: { showDataZoom: true } } },
      })
      assert.equal(ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(zoomBytes)).style()?.zoomBottom(), 10)
    })

    it("enforces Cat 1-5 live-verified variant section counts, tabs, labels, shapes, and data slots", () => {
      // 1. 分组柱状图 vs 分组条形图: 分割线 ONLY on horizontal bar, NOT vertical column; 阴影指示器样式 5th tooltip tab; axes strictly X轴/Y轴
      const groupedColSecs = chartSections("barGrouped", {})
      const groupedColShapeKeys = groupedColSecs.find((s) => s.id === "shape")!.tabs!.flatMap((t) => t.groups.flatMap((g) => g.fields.map((f) => f.key)))
      assert.equal(groupedColShapeKeys.includes("barDivider"), false, "分组柱状图 must NOT have 分割线")
      assert.deepEqual(groupedColSecs.find((s) => s.id === "axes")?.tabs?.map((t) => t.title), ["X轴", "Y轴"])
      assert.deepEqual(
        groupedColSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title),
        ["基本样式", "数据格式", "文字样式", "单位名称", "阴影指示器样式"],
      )
      const groupedBarSecs = chartSections("barHorizontal", {})
      const groupedBarShapeKeys = groupedBarSecs.find((s) => s.id === "shape")!.tabs!.flatMap((t) => t.groups.flatMap((g) => g.fields.map((f) => f.key)))
      assert.ok(groupedBarShapeKeys.includes("barDivider"), "分组条形图 must have 分割线")
      const groupedBarLabelTab = groupedBarSecs.find((s) => s.id === "labels")!.tabs![0]!
      assert.equal(groupedBarLabelTab.title, "条形文本")
      const groupedBarLabelFields = groupedBarLabelTab.groups.flatMap((g) => g.fields)
      assert.equal(groupedBarLabelFields.find((f) => f.key === "labelShowCategory")?.label, "显示Y轴名称")
      assert.equal(groupedBarLabelFields.find((f) => f.key === "labelVerticalOffset")?.label, "图形文本垂直偏移")

      // 2. 基础百分比堆叠柱状图: only 基本形状 tab (2 barShape options), no 系列字段, has 百分比参考
      const pctSecs = chartSections("barPercent", { kitType: "widget.echarts.column-percent" })
      assert.deepEqual(pctSecs.find((s) => s.id === "shape")?.tabs?.map((t) => t.title), ["基本形状"])
      const pctShapeField = pctSecs.find((s) => s.id === "shape")!.tabs![0]!.groups.flatMap((g) => g.fields).find((f) => f.key === "barShape")
      assert.equal(pctShapeField?.control.kind, "select")
      if (pctShapeField?.control.kind === "select") {
        assert.deepEqual(pctShapeField.control.options, [["bar", "普通"], ["burst", "分片"]])
      }
      const pctSchema = getChartFieldSchema(makeChartLayer("c-pct", "barPercent", { kitType: "widget.echarts.column-percent" }))
      assert.equal(pctSchema.supportsSeries, false)
      assert.equal(pctSchema.slots.some((s) => s.key === "series"), false)
      const pctHtml = renderChartPanel(makeChartLayer("c-pct2", "barPercent", { kitType: "widget.echarts.column-percent" }), { "basic-settings": true })
      assert.ok(pctHtml.includes("百分比参考"))

      // 3. 基础区间柱状图 & 基础区间条形图: exact 13 sections (1 basic + 7 chartSections + 5 tail), 数据颜色, no 图形文本/辅助线/图例, 4 tooltip tabs, no 排序
      for (const [kind, variant] of [["bar", "rangeBar"], ["barHorizontal", "horizontalRange"]] as const) {
        const rangeSecs = chartSections(kind, { variant })
        assert.equal(1 + rangeSecs.length + 5, 13, `${kind}/${variant} must have exact 13 total sections`)
        assert.equal(rangeSecs[0]?.id, "dataColors")
        assert.equal(rangeSecs.some((s) => s.id === "labels"), false)
        assert.equal(rangeSecs.some((s) => s.id === "referenceLines"), false)
        assert.equal(rangeSecs.some((s) => s.id === "legend"), false)
        const rangeShape = rangeSecs.find((s) => s.id === "shape")!
        assert.equal(rangeShape.tabs, undefined, "Interval bar shape must be flat (no tabs)")
        const rangeShapeLabels = rangeShape.groups!.flatMap((g) => g.fields.map((f) => f.label))
        assert.ok(rangeShapeLabels.includes("柱子宽度") && rangeShapeLabels.includes("背景颜色") && rangeShapeLabels.includes("高亮颜色") && rangeShapeLabels.includes("显示顶部和底部"))
        assert.deepEqual(
          rangeSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title),
          ["基本样式", "数据格式", "文字样式", "阴影指示器样式"],
        )
        assert.equal(getChartFieldSchema(makeChartLayer("c-rng", kind, { variant })).supportsSort, false)
      }

      // 4. 基础瀑布图: shape ONLY 顶部图形 & 图形纹理 (no 基本形状), labels only 柱形文本, 总计颜色 & 图形宽度
      const wfSecs = chartSections("bar", { variant: "waterfall" })
      assert.deepEqual(wfSecs.find((s) => s.id === "shape")?.tabs?.map((t) => t.title), ["顶部图形", "图形纹理"])
      assert.deepEqual(wfSecs.find((s) => s.id === "labels")?.tabs?.map((t) => t.title), ["柱形文本"])
      const wfHtml = renderChartPanel(makeChartLayer("c-wf", "bar", { variant: "waterfall" }), { "basic-settings": true, colors: true })
      assert.ok(wfHtml.includes("总计颜色"))
      assert.ok(wfHtml.includes("自定义图形宽度"))

      // 5. 基础渐变直方图: exact 13 sections, no 图形形状/图例/展示设置, 3 tooltip tabs, 数据字段 + 排序 enabled
      const histSecs = chartSections("barGradient", { variant: "histogram", kitType: "widget.echarts.histogram" })
      assert.equal(1 + histSecs.length + 5, 13, "基础渐变直方图 must have exact 13 total sections")
      assert.equal(histSecs.some((s) => s.id === "shape"), false)
      assert.equal(histSecs.some((s) => s.id === "legend"), false)
      assert.equal(histSecs.some((s) => s.id === "animation"), false)
      assert.deepEqual(histSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title), ["基本样式", "数据格式", "文字样式"])
      const histSchema = getChartFieldSchema(makeChartLayer("c-hist", "barGradient", { variant: "histogram", kitType: "widget.echarts.histogram" }))
      assert.deepEqual(histSchema.slots.map((s) => s.label), ["数据字段"])
      assert.equal(histSchema.supportsSort, true, "基础渐变直方图 must support 排序")

      // 6. 基础极坐标柱状图: exact 10 sections, no 图形形状/辅助线/缩略轴/图例/展示设置/内边距, 角度轴/径向轴, 3 tooltip tabs
      const polarSecs = chartSections("bar", { variant: "polarBar" })
      assert.equal(1 + polarSecs.length + 5, 10, "基础极坐标柱状图 must have exact 10 total sections")
      for (const removedId of ["shape", "referenceLines", "zoom", "legend", "animation", "padding"]) {
        assert.equal(polarSecs.some((s) => s.id === removedId), false, `polarBar must omit ${removedId}`)
      }
      assert.deepEqual(polarSecs.find((s) => s.id === "axes")?.tabs?.map((t) => t.title), ["角度轴", "径向轴"])
      assert.deepEqual(polarSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title), ["基本样式", "数据格式", "文字样式"])

      // 7. 动态条形图: kitSections flat 图形文本/图形形状, 4 tooltip tabs (no 阴影指示器样式), 颜色设置方式, 动态值字段 + 排序
      const dynSecs = kitSections("barHorizontal", "dynamicBar", { variant: "dynamicBar" })!
      assert.ok(dynSecs)
      assert.equal(dynSecs.find((s) => s.id === "labels")?.tabs, undefined)
      assert.equal(dynSecs.find((s) => s.id === "shape")?.tabs, undefined)
      assert.deepEqual(
        dynSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title),
        ["基本样式", "数据格式", "文字样式", "单位名称"],
      )
      const dynHtml = renderChartPanel(makeChartLayer("c-dyn", "barHorizontal", { variant: "dynamicBar" }), { "dynamic-colors": true })
      assert.ok(dynHtml.includes("颜色设置方式") && dynHtml.includes("统一设置") && dynHtml.includes("逐项设置"))
      const dynSchema = getChartFieldSchema(makeChartLayer("c-dyn2", "barHorizontal", { variant: "dynamicBar" }))
      assert.ok(dynSchema.slots.some((s) => s.label === "动态值字段"))
      assert.equal(dynSchema.supportsSort, true)

      // 8. 折线图 / 面积图 / 区间面积图 / 双轴图
      const lineSecs = chartSections("line", {})
      assert.deepEqual(lineSecs.find((s) => s.id === "axes")?.tabs?.map((t) => t.title), ["X轴", "Y轴", "右侧Y轴"])
      assert.deepEqual(lineSecs.find((s) => s.id === "labels")?.tabs?.map((t) => t.title), ["折线文本", "右轴折线文本", "排名文本"])
      assert.deepEqual(lineSecs.find((s) => s.id === "shape")?.tabs?.map((t) => t.title), ["基本形状"])
      const lineShapeKeys = lineSecs.find((s) => s.id === "shape")!.tabs![0]!.groups.flatMap((g) => g.fields.map((f) => f.key))
      assert.ok(lineShapeKeys.includes("seriesStyleEnabled") && lineShapeKeys.includes("seriesStyles") && lineShapeKeys.includes("flowEnabled"))
      assert.equal(lineSecs.find((s) => s.id === "tooltip")?.tabs?.at(-1)?.title, "辅助线设置")

      // 面积图 面积颜色 UI + wire encoding
      const areaLayer = makeChartLayer("c-area", "area", { colors: ["#1087e4"], areaColors: ["#22d3ee"] })
      const areaHtml = renderChartPanel(areaLayer, { colors: true })
      assert.ok(areaHtml.includes("面积颜色"))
      const areaSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
        id: "a1", name: "a1", color: "#1087e4",
        chart: { kind: "area", data: { rows: [{ name: "A", value: 10 }], chart: { colors: ["#1087e4"], areaColors: ["#22d3ee"] } } },
      })))
      assert.equal(areaSnap.series(0)?.areaTopColor(), 0x22d3eeff)

      // 基础区间面积图: 3 slots (X轴字段, Y轴字段, 区间字段), no 排序, wire supports both new interval string and legacy 3-value rows
      const raSchema = getChartFieldSchema(makeChartLayer("c-ra", "area", { variant: "rangeArea" }))
      assert.deepEqual(raSchema.slots.map((s) => s.label), ["X轴字段", "Y轴字段", "区间字段"])
      assert.equal(raSchema.supportsSort, false)
      const raNewSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
        id: "ra-new", name: "ra", color: "#1087e4",
        chart: { kind: "area", data: { rows: [{ name: "示例1", value: 10, interval: "0,30" }], chart: { variant: "rangeArea" } } },
      })))
      const raLegacySnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
        id: "ra-old", name: "ra", color: "#1087e4",
        chart: { kind: "area", data: { rows: [{ name: "示例1", value: 0, value2: 30, value3: 10 }], chart: { variant: "rangeArea" } } },
      })))
      assert.deepEqual(
        [raNewSnap.rows(0)?.values(0), raNewSnap.rows(0)?.values(1), raNewSnap.rows(0)?.values(2)],
        [0, 30, 10],
      )
      assert.deepEqual(
        [raLegacySnap.rows(0)?.values(0), raLegacySnap.rows(0)?.values(1), raLegacySnap.rows(0)?.values(2)],
        [0, 30, 10],
      )

      // 双轴图: line shape controls present, barDivider absent, 右侧Y轴, 4 tooltip tabs (live v4.7.14); dualReverse axis order X轴/右侧Y轴/Y轴 & no 图形纹理
      const dualSecs = chartSections("dualAxis", {})
      const dualShapeKeys = dualSecs.find((s) => s.id === "shape")!.tabs![0]!.groups.flatMap((g) => g.fields.map((f) => f.key))
      assert.ok(dualShapeKeys.includes("lineStyle") && dualShapeKeys.includes("smooth") && dualShapeKeys.includes("lineWidth"))
      assert.equal(dualShapeKeys.includes("barDivider"), false)
      assert.deepEqual(dualSecs.find((s) => s.id === "axes")?.tabs?.map((t) => t.title), ["X轴", "Y轴", "右侧Y轴"])
      assert.deepEqual(dualSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title), ["基本样式", "数据格式", "文字样式", "单位名称"])
      const dualRevSecs = chartSections("dualAxis", { variant: "dualReverse" })
      assert.deepEqual(dualRevSecs.find((s) => s.id === "axes")?.tabs?.map((t) => t.title), ["X轴", "右侧Y轴", "Y轴"])
      assert.deepEqual(dualRevSecs.find((s) => s.id === "shape")?.tabs?.map((t) => t.title), ["基本形状"])
    })

    it("enforces Cat 6-16 kit parity and removes excess tabs/sections/right-axis leaks", () => {
      // Radar: polar axes (no 数据类型/轴名称), 线条颜色 + 面积颜色, 3 tooltip tabs
      const radarSecs = kitSections("radar", "", {})!
      assert.deepEqual(radarSecs.find((s) => s.id === "axes")?.tabs?.map((t) => t.title), ["角度轴", "径向轴"])
      const radarAxisKeys = radarSecs.find((s) => s.id === "axes")!.tabs!.flatMap((t) => t.groups.flatMap((g) => g.fields.map((f) => f.key)))
      assert.equal(radarAxisKeys.includes("xAxisType"), false)
      assert.equal(radarAxisKeys.includes("showAxisNameX"), false)
      assert.deepEqual(radarSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title), ["基本样式", "数据格式", "文字样式"])
      const radarHtml = renderChartPanel(makeChartLayer("c-radar", "radar", {}), { "radar-colors": true })
      assert.ok(radarHtml.includes("线条颜色") && radarHtml.includes("面积颜色"))

      // Pie family (live v4.7.14): 环形图 高亮设置 + 外部/内部, 玫瑰环图 外部/内部, 饼图/玫瑰图 flat 图形文本
      const donutSecs = kitSections("pie", "", {})!
      assert.equal(donutSecs.find((s) => s.id === "highlight")?.title, "高亮设置")
      assert.deepEqual(donutSecs.find((s) => s.id === "labels")?.tabs?.map((t) => t.title), ["外部", "内部"])
      const roseRingSecs = kitSections("pieRose", "roseRing", {})!
      assert.deepEqual(roseRingSecs.find((s) => s.id === "labels")?.tabs?.map((t) => t.title), ["外部", "内部"])
      const pieBasicSecs = kitSections("pieBasic", "", {})!
      assert.equal(pieBasicSecs.find((s) => s.id === "labels")?.tabs, undefined)
      const roseTooltipKeys = roseRingSecs.find((s) => s.id === "tooltip")!.tabs!.flatMap((t) => t.groups.flatMap((g) => g.fields.map((f) => f.key)))
      assert.equal(roseTooltipKeys.includes("tooltipRightFormat"), false)

      // Progress (live v4.7.14): no separate 数据颜色 section (color inside shape), startAngle/endAngle gated to ring
      const progSecs = kitSections("gauge", "progress", {})!
      assert.equal(progSecs.some((s) => s.id === "progress-colors"), false)
      const progShape = progSecs.find((s) => s.id === "shape")!.groups![0]!.fields
      assert.ok(progShape.some((f) => f.key === "color" && f.label === "图形颜色"))
      assert.equal(progShape.find((f) => f.key === "startAngle")?.when?.({ progressShape: "line" }), false)
      assert.equal(progShape.find((f) => f.key === "startAngle")?.when?.({ progressShape: "ring" }), true)
      assert.equal(progShape.find((f) => f.key === "progressBackground")?.label, "图形底色")

      // Gauge (live v4.7.14): 百分比数值 2 tabs (数据格式 / 显示样式)
      const gaugeSecs = kitSections("gauge", "", {})!
      assert.deepEqual(gaugeSecs.find((s) => s.id === "gauge-percent")?.tabs?.map((t) => t.title), ["数据格式", "显示样式"])

      // Scatter / Bubble (live v4.7.14): 颜色 section + 4 tooltip tabs (with 单位名称); TimeBubble keeps 数据颜色 + 3 tabs
      const scatterSecs = kitSections("scatter", "", {})!
      assert.equal(scatterSecs.find((s) => s.id === "scatter-colors")?.title, "颜色")
      assert.deepEqual(scatterSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title), ["基本样式", "数据格式", "文字样式", "单位名称"])
      const timeBubbleSecs = kitSections("bubble", "timeBubble", {})!
      assert.equal(timeBubbleSecs.find((s) => s.id === "scatter-colors")?.title, "数据颜色")
      assert.deepEqual(timeBubbleSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title), ["基本样式", "数据格式", "文字样式"])

      // Symmetric funnel keeps both funnelGap & funnelMargin; compareFunnel omits padding
      const symFunnelShapeKeys = kitSections("funnel", "symmetricFunnel", {})!.find((s) => s.id === "shape")!.groups![0]!.fields.map((f) => f.key)
      assert.ok(symFunnelShapeKeys.includes("funnelGap") && symFunnelShapeKeys.includes("funnelMargin"))
      assert.equal(kitSections("funnel", "compareFunnel", {})!.some((s) => s.id === "padding"), false)

      // ColorRing omits excess 图形文本, ColorBlocks keeps 图形文本, Heatmap legend has 12 positions
      assert.equal(kitSections("heatmap", "colorRing", {})!.some((s) => s.id === "labels"), false)
      assert.equal(kitSections("heatmap", "colorBlocks", {})!.some((s) => s.id === "labels"), true)
      const heatLegendPos = kitSections("heatmap", "", {})!.find((s) => s.id === "legend")!.groups![0]!.fields.find((f) => f.key === "legendPosition")
      assert.equal(heatLegendPos?.control.kind, "select")
      if (heatLegendPos?.control.kind === "select") {
        assert.equal(heatLegendPos.control.options.length, 12)
      }

      // 3D Bar: 阴影指示器样式 tooltip & 正面填充/侧面填充/顶面填充
      const bar3dSecs = kitSections("bar3dGrouped", "", {})!
      assert.equal(bar3dSecs.find((s) => s.id === "tooltip")?.tabs?.at(-1)?.title, "阴影指示器样式")
      const bar3dHtml = renderChartPanel(makeChartLayer("c-b3d", "bar3dGrouped", {}), { colors: true })
      assert.ok(bar3dHtml.includes("正面填充") && bar3dHtml.includes("侧面填充") && bar3dHtml.includes("顶面填充"))

      // Cat 16 (live v4.7.14): stream keeps 展示设置; jade no labels; gantt 4 tooltip tabs; path 折线文本/右轴折线文本 + 辅助线设置; sunburst 内容模板; boxplot 图形底色; rainBars X轴/右侧Y轴/Y轴
      const streamSecs = kitSections("area", "stream", {})!
      assert.deepEqual(streamSecs.find((s) => s.id === "zoom")?.tabs?.map((t) => t.title), ["缩略轴样式", "缩略轴滑块"])
      assert.equal(streamSecs.some((s) => s.id === "animation"), true)
      assert.equal(kitSections("pie", "jade", {})!.some((s) => s.id === "labels"), false)
      const ganttSecs = kitSections("bar", "gantt", {})!
      assert.deepEqual(ganttSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title), ["基本样式", "数据格式", "文字样式", "单位名称"])
      const pathSecs = kitSections("line", "path", {})!
      assert.deepEqual(pathSecs.find((s) => s.id === "labels")?.tabs?.map((t) => t.title), ["折线文本", "右轴折线文本"])
      assert.deepEqual(pathSecs.find((s) => s.id === "axes")?.tabs?.map((t) => t.title), ["X轴", "Y轴", "右侧Y轴"])
      assert.equal(pathSecs.find((s) => s.id === "tooltip")?.tabs?.at(-1)?.title, "辅助线设置")
      const sunburstSecs = kitSections("pieBasic", "sunburst", {})!
      assert.deepEqual(sunburstSecs.find((s) => s.id === "tooltip")?.tabs?.map((t) => t.title), ["基本样式", "数据格式", "文字样式", "内容模板"])
      const boxShapeKeys = kitSections("bar", "boxplot", {})!.find((s) => s.id === "shape")!.groups![0]!.fields.map((f) => f.key)
      assert.ok(boxShapeKeys.includes("barBackgroundColor"))
      const rainBarSecs = chartSections("dualAxis", { variant: "rainBars" })
      assert.deepEqual(rainBarSecs.find((s) => s.id === "axes")?.tabs?.map((t) => t.title), ["X轴", "右侧Y轴", "Y轴"])

      // Single-axis Cat 6-16 kits must NEVER leak right-axis tooltip fields
      for (const [k, v] of [
        ["pie", ""], ["pieBasic", ""], ["radar", ""], ["scatter", ""], ["bubble", ""], ["funnel", ""],
        ["heatmap", ""], ["heatmap", "calendarHeatmap"], ["heatmap", "waffle"], ["heatmap", "treemap"],
        ["heatmap", "colorRing"], ["heatmap", "colorBlocks"], ["pie3d", ""], ["donut3d", ""],
        ["area", "stream"], ["pie", "sankey"], ["pie", "jade"], ["bar", "gantt"], ["bar", "boxplot"], ["bar", "bullet"], ["pieBasic", "sunburst"],
      ] as const) {
        const tt = kitSections(k, v, {})?.find((s) => s.id === "tooltip")
        assert.ok(tt, `${k}/${v} must have tooltip`)
        const ttKeys = tt.tabs!.flatMap((t) => t.groups.flatMap((g) => g.fields.map((f) => f.key)))
        assert.equal(ttKeys.includes("tooltipRightFormat"), false, `${k}/${v} must not leak tooltipRightFormat`)
        assert.equal(ttKeys.includes("tooltipRightUnit"), false, `${k}/${v} must not leak tooltipRightUnit`)
      }
    })

    it("enforces full-catalog structural integrity and Round 2 review runtime fixes", () => {
      // 1. Full 85-entry catalog sweep: 0 duplicate keys per section/tab, 0 pieLegend leaks on non-pie kits, clean DTCH encode
      for (const entry of chartCatalog) {
        const node = chartPaletteNode(entry, "dark")
        const chart = (node.data?.chart ?? {}) as Record<string, unknown>
        const variant = String(chart.variant ?? "")
        const kitType = typeof chart.kitType === "string" ? chart.kitType : undefined
        const sections = kitSections(entry.kind, variant, chart, kitType) ?? chartSections(entry.kind, chart)
        const isPieOrBasicFunnel =
          ["pie", "pieBasic", "pieRose", "pie3d", "donut3d", "rose3d", "roseRing3d"].includes(entry.kind) ||
          (entry.kind === "funnel" && variant !== "compareFunnel" && variant !== "symmetricFunnel")
        for (const section of sections) {
          const scopes = section.tabs
            ? section.tabs.map((tab) => ({ name: `${section.id}/${tab.title}`, groups: tab.groups }))
            : [{ name: section.id, groups: section.groups ?? [] }]
          for (const scope of scopes) {
            const seen = new Set<string>()
            for (const group of scope.groups) {
              for (const field of group.fields) {
                assert.equal(
                  seen.has(field.key),
                  false,
                  `${entry.label} has duplicate field ${field.key} in ${scope.name}`,
                )
                seen.add(field.key)
                if (!isPieOrBasicFunnel) {
                  assert.equal(
                    field.key.startsWith("pieLegend"),
                    false,
                    `${entry.label} leaked pie legend field ${field.key}`,
                  )
                }
              }
            }
          }
        }
        const bytes = encodeChartSnapshot({
          id: `sweep-${entry.label}`,
          name: entry.label,
          color: node.color ?? "#1087e4",
          chart: { kind: entry.kind, data: node.data ?? {} },
        })
        assert.ok(bytes instanceof Uint8Array && bytes.length > 16, `${entry.label} must encode cleanly`)
      }

      // 2. 基础瀑布图 retains full X/Y axes and full 柱形文本 controls + labelUnitFontFamily
      const wfSecs = chartSections("bar", { variant: "waterfall" })
      const wfXKeys = wfSecs.find((s) => s.id === "axes")!.tabs![0]!.groups.flatMap((g) => g.fields.map((f) => f.key))
      const wfYKeys = wfSecs.find((s) => s.id === "axes")!.tabs![1]!.groups.flatMap((g) => g.fields.map((f) => f.key))
      const wfLblKeys = wfSecs.find((s) => s.id === "labels")!.tabs![0]!.groups.flatMap((g) => g.fields.map((f) => f.key))
      assert.ok(wfXKeys.includes("axisLineColorX") && wfXKeys.length >= 20, "waterfall X axis must expose full controls")
      assert.ok(wfYKeys.includes("axisRangeModeY") && wfYKeys.length >= 25, "waterfall Y axis must expose full controls")
      assert.ok(
        wfLblKeys.includes("labelFormat") && wfLblKeys.includes("labelPosition") && wfLblKeys.includes("labelUnitFontFamily"),
        "waterfall 柱形文本 must expose full label + unit font controls",
      )

      // 3. 基础雷达图: polarAxisGroups keys encode into ChartSnapshot AND legacy radar* keys still work
      const radarPolarBytes = encodeChartSnapshot({
        id: "r-polar",
        name: "radar",
        color: "#1087e4",
        chart: {
          kind: "radar",
          data: {
            rows: [{ name: "A", value: 40 }, { name: "B", value: 70 }, { name: "C", value: 55 }],
            chart: {
              radarAngleDisplay: true,
              radarRadiusDisplay: false,
              showXAxis: false,
              showYAxis: true,
              showAxisLineY: true,
              axisColorX: "#ffaa00",
              axisRangeModeY: "custom",
              axisMinY: 10,
              axisMaxY: 120,
              gridStyleX: "dotted",
              gridColorX: "#22d3ee",
            },
          },
        },
      })
      const radarPolarSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(radarPolarBytes)).unpack()
      assert.equal(radarPolarSnap.style?.showX, false)
      assert.equal(radarPolarSnap.style?.showY, true)
      assert.equal(radarPolarSnap.style?.showYLine, true)
      assert.equal(radarPolarSnap.style?.xLabelColor, 0xffaa00ff)
      assert.equal(radarPolarSnap.style?.minimum, 10)
      assert.equal(radarPolarSnap.style?.maximum, 120)
      assert.equal(radarPolarSnap.style?.radarGridStyle, LineStyle.Dotted)
      assert.equal(radarPolarSnap.style?.radarGridColor, 0x22d3eeff)

      // Legacy radar* preset still encodes identically when polarAxisGroups keys are omitted
      const radarLegacyBytes = encodeChartSnapshot({
        id: "r-legacy",
        name: "radar",
        color: "#1087e4",
        chart: {
          kind: "radar",
          data: {
            rows: [{ name: "A", value: 40 }, { name: "B", value: 70 }, { name: "C", value: 55 }],
            chart: {
              radarAngleDisplay: true,
              radarRadiusDisplay: false,
              radarRangeMode: "custom",
              radarRangeMin: 5,
              radarRangeMax: 95,
              radarGridStyle: "dashed",
              radarGridColors: ["#444854"],
            },
          },
        },
      })
      const radarLegacySnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(radarLegacyBytes)).unpack()
      assert.equal(radarLegacySnap.style?.showX, true)
      assert.equal(radarLegacySnap.style?.showY, false)
      assert.equal(radarLegacySnap.style?.minimum, 5)
      assert.equal(radarLegacySnap.style?.maximum, 95)
      assert.equal(radarLegacySnap.style?.radarGridStyle, LineStyle.Dashed)
      assert.equal(radarLegacySnap.style?.radarGridColor, 0x444854ff)

      // 4. 动态条形图: individual color mode assigns stable distinct per-category colors & categoryVisibilityMode="all" encodes 0
      const dynSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
        id: "dyn-ind",
        name: "dyn",
        color: "#1890ff",
        chart: {
          kind: "barHorizontal",
          data: {
            rows: [
              { name: "甲", value: 10, period: "1月" },
              { name: "乙", value: 20, period: "1月" },
              { name: "甲", value: 30, period: "2月" },
              { name: "乙", value: 15, period: "2月" },
            ],
            chart: {
              variant: "dynamicBar",
              dynamicBarColorMode: "individual",
              colors: ["#ff0000", "#00ff00"],
              categoryVisibilityMode: "all",
              maxItems: 5,
            },
          },
        },
      }))).unpack()
      assert.equal(dynSnap.rows[0]?.color, 0xff0000ff)
      assert.equal(dynSnap.rows[1]?.color, 0x00ff00ff)
      assert.equal(dynSnap.rows[2]?.color, 0xff0000ff, "same category must keep stable color across periods")
      assert.equal(dynSnap.rows[3]?.color, 0x00ff00ff)
      assert.equal(dynSnap.style?.visibleCategories, 0, "categoryVisibilityMode='all' must encode visibleCategories=0")
      const dynShapeFields = kitSections("barHorizontal", "dynamicBar", { variant: "dynamicBar" })!
        .find((s) => s.id === "shape")!.groups![0]!.fields
      const maxItemsField = dynShapeFields.find((f) => f.key === "maxItems")!
      assert.equal(maxItemsField.when?.({ categoryVisibilityMode: "all" }), false)
      assert.equal(maxItemsField.when?.({ categoryVisibilityMode: "custom" }), true)
      assert.equal(maxItemsField.when?.({}), true)

      // 5. T型分组柱状图 barShape="burst" preserved through tGroupedBarOptions and encodes barSegments > 0
      const tBarOpts = tGroupedBarOptions({ barShape: "burst", barSegmentCount: 15 })
      assert.equal(tBarOpts.barShape, "burst")
      const tBarSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
        id: "tbar-burst",
        name: "tbar",
        color: "#1087e4",
        chart: {
          kind: "barGrouped",
          data: { rows: [{ name: "A", value: 10 }], chart: tBarOpts },
        },
      }))).unpack()
      assert.equal(tBarSnap.style?.barSegments, 15)

      // 6. 基础渐变直方图 bindColumnChart sorts histogram bins when tBarSort="desc" / "asc"
      const histNodeBase = {
        id: "hist-sort",
        name: "hist",
        widget: { kind: "barGradient" as const },
        data: {
          rows: [
            { value: 1 }, { value: 2 },
            { value: 11 }, { value: 12 }, { value: 13 }, { value: 14 }, { value: 15 },
            { value: 21 },
          ],
          chart: { variant: "histogram", kitType: "widget.echarts.histogram" },
          tBarSort: "desc",
          tBarSortBy: "value",
        },
      }
      const histDesc = bindColumnChart(histNodeBase as never, "histogram")
      const histDescVals = ((histDesc.rows ?? []) as Array<{ value?: number }>).map((r) => Number(r.value))
      assert.ok(histDescVals.length >= 2)
      for (let i = 1; i < histDescVals.length; i++) {
        assert.ok(histDescVals[i - 1]! >= histDescVals[i]!, `histogram desc sort expected non-increasing counts: ${histDescVals}`)
      }
      const histAsc = bindColumnChart({ ...histNodeBase, data: { ...histNodeBase.data, tBarSort: "asc" } } as never, "histogram")
      const histAscVals = ((histAsc.rows ?? []) as Array<{ value?: number }>).map((r) => Number(r.value))
      for (let i = 1; i < histAscVals.length; i++) {
        assert.ok(histAscVals[i - 1]! <= histAscVals[i]!, `histogram asc sort expected non-decreasing counts: ${histAscVals}`)
      }

      // 7. 顶部图形 default barTopFollowColor=true & barTopDistance=2 when mode/distance omitted
      const topDefaultSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
        id: "top-def",
        name: "top",
        color: "#1087e4",
        chart: { kind: "bar", data: { rows: [{ name: "A", value: 10 }], chart: { barTopShape: true } } },
      }))).unpack()
      assert.equal(topDefaultSnap.style?.barTopFollowColor, true)
      assert.equal(topDefaultSnap.style?.barTopDistance, 2)

      // 8. 基础区间面积图 has showLabels toggle and parses interval even if source row has an unrelated value2 column
      const raLabelKeys = chartSections("area", { variant: "rangeArea" })
        .find((s) => s.id === "labels")!.tabs![0]!.groups.flatMap((g) => g.fields.map((f) => f.key))
      assert.ok(raLabelKeys.includes("showLabels"))
      const raBound = bindChartInput({
        id: "ra-v2",
        name: "ra",
        widget: { kind: "area" },
        data: {
          rows: [{ name: "1月", value: 15, value2: 999, interval: "5,25" }],
          chartInput: { columns: { name: "name", value: "value", interval: "interval" }, series: "" },
          chart: { variant: "rangeArea" },
        },
      } as never)
      const raBoundRow = (raBound.rows as Array<Record<string, unknown>>)[0]!
      assert.deepEqual([raBoundRow.value, raBoundRow.value2, raBoundRow.value3], [5, 25, 15])
      const raWireWithV2 = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
        id: "ra-wire-v2",
        name: "ra",
        color: "#1087e4",
        chart: {
          kind: "area",
          data: { rows: [{ name: "1月", value: 15, value2: 999, interval: "5,25" }], chart: { variant: "rangeArea" } },
        },
      }))).unpack()
      assert.deepEqual(raWireWithV2.rows[0]?.values, [5, 25, 15])

      // 9. Cat 6-15 cleanup: progressRingWidth default visible, waterball & 3D pie omit excess padding, bar3d omits duplicate bar3d-hi, LineSeriesStylesEditor parity
      const progRingWidth = kitSections("gauge", "progress", {})!
        .find((s) => s.id === "shape")!.groups![0]!.fields.find((f) => f.key === "progressRingWidth")!
      assert.equal(progRingWidth.when?.({}), true)
      assert.equal(progRingWidth.when?.({ progressShape: "line" }), false)
      assert.equal(kitSections("waterball", "", {})!.some((s) => s.id === "padding"), false)
      for (const pie3dKind of ["pie3d", "donut3d", "rose3d", "roseRing3d"] as const) {
        assert.equal(kitSections(pie3dKind, "", {})!.some((s) => s.id === "padding"), true, `${pie3dKind} keeps 内边距 per live v4.7.14`)
      }
      assert.equal(kitSections("bar3dStacked", "", {})!.find((s) => s.id === "shape")!.tabs![0]!.groups[0]!.fields.some((f) => f.key === "bar3dSpacing"), false)
      assert.equal(kitSections("funnel", "compareFunnel", {})!.find((s) => s.id === "labels")?.tabs, undefined)
      assert.equal(kitSections("funnel", "symmetricFunnel", {})!.find((s) => s.id === "labels")?.tabs, undefined)
      const funnelShapeField = kitSections("funnel", "", {})!.find((s) => s.id === "shape")!.groups![0]!.fields.find((f) => f.key === "funnelShape")!
      assert.equal(funnelShapeField.control.kind, "radio")
      if (funnelShapeField.control.kind === "radio") {
        assert.deepEqual(funnelShapeField.control.options, [["funnel", "漏斗"], ["pyramid", "金字塔"], ["rectangle", "矩形"]])
      }
      const bar3dHtmlClean = renderChartPanel(makeChartLayer("c-b3d-clean", "bar3dGrouped", {}), { colors: true })
      assert.equal(bar3dHtmlClean.includes("bar3d-hi-0"), false, "bar3d 默认颜色 must not render duplicate 高亮颜色 picker")
      const lineSeriesStyleHtml = renderChartPanel(
        makeChartLayer("c-line-ss", "line", { seriesStyleEnabled: true }),
        { shape: true },
      )
      assert.ok(lineSeriesStyleHtml.includes("折线形状") && lineSeriesStyleHtml.includes("平滑线") && lineSeriesStyleHtml.includes("点形状") && lineSeriesStyleHtml.includes("点大小") && lineSeriesStyleHtml.includes("折线粗细"))

      // 10. Preview matchChartComponentClickRules must exclude all LayerInteractions host-handled actions to prevent double-execution
      const hostDupLayer = makeChartLayer("c-host-dup", "bar", {})
      hostDupLayer.interactions = [
        { id: "h-url", enabled: true, trigger: "click", chartClickObject: "component", action: "open-url", target: "", actionPayload: "https://example.com", delayMs: 0 },
        { id: "h-nav", enabled: true, trigger: "click", chartClickObject: "component", action: "navigate-board", target: "b2", delayMs: 0 },
        { id: "h-pop", enabled: true, trigger: "click", chartClickObject: "component", action: "control-popup", target: "p1", delayMs: 0 },
        { id: "h-cam", enabled: true, trigger: "click", chartClickObject: "component", action: "switch-camera", target: "cam1", delayMs: 0 },
        { id: "h-fly", enabled: true, trigger: "click", chartClickObject: "component", action: "fly-to", target: "cam1", delayMs: 0 },
        { id: "h-fx", enabled: true, trigger: "click", chartClickObject: "component", action: "animation-play", target: "slot::node", delayMs: 0 },
        { id: "h-med", enabled: true, trigger: "click", chartClickObject: "component", action: "playMedia", target: "m1", delayMs: 0 },
        { id: "k-st", enabled: true, trigger: "click", chartClickObject: "component", action: "switch-state", target: "__self__", targetStateId: "s2", delayMs: 0 },
        { id: "k-ev", enabled: true, trigger: "click", chartClickObject: "component", action: "emit-event", target: "__self__", eventName: "ping", delayMs: 0 },
        { id: "k-pw", enabled: true, trigger: "click", chartClickObject: "component", action: "payload-write", target: "__self__", actionPayload: "x=1", delayMs: 0 },
        { id: "k-up", enabled: true, trigger: "click", chartClickObject: "component", action: "update-param", target: "__self__", actionPayload: "k=v", delayMs: 0 },
      ]
      assert.deepEqual(
        matchChartComponentClickRules(hostDupLayer).map((r) => r.id),
        ["k-st", "k-ev", "k-pw", "k-up"],
      )

      // 11. Legend pagination & text outer glow wire encoding roundtrip
      const pagedGlowSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
        id: "paged-glow",
        name: "paged-glow",
        color: "#1087e4",
        chart: {
          kind: "bar",
          data: {
            rows: [{ name: "A", value: 10, value2: 20 }],
            chart: {
              legendType: "page",
              legendPageIconSize: 16,
              legendPageIconColor: "#112233",
              legendPageInactiveColor: "#445566",
              legendPageTextSize: 14,
              legendPageTextColor: "#abcdef",
              legendPageItemGap: 8,
              legendPageGap: 18,
              legendShadowColor: "#00ffff",
              legendShadowBlur: 10,
              legendShadowOffset: [2, 3],
              labelShadowColor: "#ffff00",
              labelShadowBlur: 6,
              labelShadowOffset: [1, -2],
              axisLabelShadowColorX: "#ff00ff",
              axisLabelShadowBlurX: 8,
              axisLabelShadowColorY: "#00ff00",
              axisLabelShadowBlurY: 5,
              axisLabelShadowOffsetX: 3,
              axisLabelShadowOffsetY: 4,
            },
          },
        },
      }))).unpack()
      assert.equal(pagedGlowSnap.style?.legendPaginated, true)
      assert.equal(pagedGlowSnap.style?.legendPageIconSize, 16)
      assert.equal(pagedGlowSnap.style?.legendPageIconColor, 0x112233ff)
      assert.equal(pagedGlowSnap.style?.legendPageInactiveColor, 0x445566ff)
      assert.equal(pagedGlowSnap.style?.legendPageTextSize, 14)
      assert.equal(pagedGlowSnap.style?.legendPageTextColor, 0xabcdefff)
      assert.equal(pagedGlowSnap.style?.legendPageItemGap, 8)
      assert.equal(pagedGlowSnap.style?.legendPageGap, 18)
      assert.equal(pagedGlowSnap.style?.legendShadowColor, 0x00ffffff)
      assert.equal(pagedGlowSnap.style?.legendShadowBlur, 10)
      assert.equal(pagedGlowSnap.style?.legendShadowOffsetX, 2)
      assert.equal(pagedGlowSnap.style?.legendShadowOffsetY, 3)
      assert.equal(pagedGlowSnap.style?.labelShadowColor, 0xffff00ff)
      assert.equal(pagedGlowSnap.style?.labelShadowBlur, 6)
      assert.equal(pagedGlowSnap.style?.labelShadowOffsetX, 1)
      assert.equal(pagedGlowSnap.style?.labelShadowOffsetY, -2)
      assert.equal(pagedGlowSnap.style?.xLabelShadowColor, 0xff00ffff)
      assert.equal(pagedGlowSnap.style?.xLabelShadowBlur, 8)
      assert.equal(pagedGlowSnap.style?.xLabelShadowOffsetX, 3)
      assert.equal(pagedGlowSnap.style?.xLabelShadowOffsetY, 4)
      assert.equal(pagedGlowSnap.style?.yLabelShadowColor, 0x00ff00ff)
      assert.equal(pagedGlowSnap.style?.yLabelShadowBlur, 5)
      assert.equal(pagedGlowSnap.style?.yLabelShadowOffsetX, 3)
      assert.equal(pagedGlowSnap.style?.yLabelShadowOffsetY, 4)

      // 12. Secondary chart style wire roundtrip and 3D pie translucent presets
      const secImages = new Map<string, string>()
      const secSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
        id: "sec-parity",
        name: "sec-parity",
        color: "#1087e4",
        chart: {
          kind: "dualAxis",
          data: {
            rows: [{ name: "A", value: 10, value2: 20 }],
            chart: {
              legendPageLeftImage: "https://example.com/left.png",
              legendPageRightImage: "https://example.com/right.png",
              legendMaxChars: 8,
              labelTilt: 25,
              lineLabelTilt: -15,
              axisLabelShadowColorRight: "#00aaff",
              axisLabelShadowBlurRight: 7,
              axisLabelShadowOffsetX: 3,
              axisLabelShadowOffsetY: -4,
              tooltipShadowColor: "#22334488",
              tooltipBackgroundBlur: 18,
              tooltipPointerShadowOffset: [4, -3],
            },
          },
        },
      }, secImages))).unpack()
      assert.equal(secSnap.style?.legendPageLeftImageKey, "https://example.com/left.png")
      assert.equal(secSnap.style?.legendPageRightImageKey, "https://example.com/right.png")
      assert.ok(secImages.has("https://example.com/left.png"))
      assert.ok(secImages.has("https://example.com/right.png"))
      assert.equal(secSnap.style?.legendMaxChars, 8)
      assert.equal(secSnap.style?.labelTilt, 25)
      assert.equal(secSnap.style?.lineLabelTilt, -15)
      assert.equal(secSnap.style?.rightLabelShadowColor, 0x00aaffff)
      assert.equal(secSnap.style?.rightLabelShadowBlur, 7)
      assert.equal(secSnap.style?.rightLabelShadowOffsetX, 3)
      assert.equal(secSnap.style?.rightLabelShadowOffsetY, -4)
      assert.equal(secSnap.style?.tooltipShadowColor, 0x22334488)
      assert.equal(secSnap.style?.tooltipBackgroundBlur, 18)
      assert.equal(secSnap.style?.tooltipPointerShadowOffsetX, 4)
      assert.equal(secSnap.style?.tooltipPointerShadowOffsetY, -3)

      const pie3dEntries = chartCatalog.filter((entry) =>
        ["pie3d", "donut3d", "rose3d", "roseRing3d"].includes(entry.kind),
      )
      assert.equal(pie3dEntries.length, 4)
      for (const entry of pie3dEntries) {
        for (const theme of ["dark", "light"] as const) {
          const node = chartPaletteNode(entry, theme)
          const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(encodeChartSnapshot({
            id: `p3d-${entry.kind}-${theme}`,
            name: entry.label,
            color: node.color ?? "#1087e4",
            chart: { kind: entry.kind, data: node.data ?? {} },
          }))).unpack()
          assert.ok(snap.palette.length >= 3, `${entry.kind}/${theme} expected 3D pie palette`)
          for (const packed of snap.palette) {
            assert.equal((packed >>> 0) & 0xff, 0x80, `${entry.kind}/${theme} expected 50% alpha 0x80`)
          }
        }
      }
    })
  })

  describe("13. Extended style wire roundtrip, EchartsDemo1 default script & LayerList guards", () => {
    it("roundtrips common, radial & special ChartExtendedStyle fields and direct overrides through FlatBuffers", () => {
      const unpack = (kind: ChartState["kind"], options: Record<string, unknown>) =>
        ChartSnapshot.getRootAsChartSnapshot(
          new ByteBuffer(
            encodeChartSnapshot({
              id: `ext-${kind}`,
              name: kind,
              color: "#1087e4",
              chart: {
                kind,
                data: {
                  chart: options,
                  rows: [
                    { label: "A", value: 120, target: 100, start: 10, end: 30 },
                    { label: "B", value: 80, target: 90, start: 20, end: 50 },
                  ],
                  series: [
                    { name: "S1", color: "#1087e4" },
                    { name: "S2", color: "#33dd88" },
                  ],
                },
              },
            }),
          ),
        ).unpack()

      const dual = unpack("dualAxis", {
        legendInteractive: false,
        legendTextMode: "custom",
        legendTextWidth: 72,
        legendTextSpacing: 9,
        axisValueScaleY: 0.01,
        axisLabelRotateY: 35,
        axisPadZerosY: true,
        showRanking: true,
        rankingTemplate: "TOP{}",
        rankingBackgroundShape: "arrowRect",
        rankingBackgroundColor: "#1087e4",
        lineLabelFormat: "percent",
        lineLabelUnit: "pt",
        lineLabelRightFormat: "percent",
        lineLabelRightDecimals: 1,
        lineLabelRightPadZeros: true,
        lineLabelRightUnit: "pt",
        lineLabelRightColorMode: "follow",
        lineLabelRightTilt: 15,
      })
      const dualExt = dual.style?.extended
      assert.ok(dualExt, "expected dualAxis extended style table")
      assert.equal(dualExt.legendInteractive, false)
      assert.equal(dualExt.legendTextCustomWidth, 72)
      assert.equal(dualExt.legendTextSpacing, 9)
      assert.ok(Math.abs(dualExt.yValueScale - 0.01) < 1e-4)
      assert.equal(dualExt.yLabelRotate, 35)
      assert.equal(dualExt.yPadZeros, true)
      assert.equal(dualExt.showRanking, true)
      assert.equal(dualExt.rankingTemplate, "TOP{}")
      assert.equal(dualExt.rankingBgArrow, true)
      assert.equal(dualExt.hasLineLabelRight, true)
      assert.equal(dualExt.lineLabelRightPercent, true)
      assert.equal(dualExt.lineLabelRightUnit, "pt")
      assert.equal(dualExt.lineLabelRightFollowColor, true)
      assert.equal(dualExt.lineLabelRightTilt, 15)

      const pie3d = unpack("pie3d", {
        pie3dOptimizeMesh: true,
        pieLegendValueVisible: true,
        pieLegendValueFormat: "percent",
        pieLegendValueUnit: "万",
      })
      assert.equal(pie3d.style?.extended?.pie3dOptimizeMesh, true)
      assert.equal(pie3d.style?.extended?.pieLegendValueVisible, true)
      assert.equal(pie3d.style?.extended?.pieLegendValuePercent, true)
      assert.equal(pie3d.style?.extended?.pieLegendValueUnit, "万")

      const rose = unpack("pie", {
        variant: "rose",
        pieRoseBackgroundColor: "#224466ff",
        pieHighlightWidthType: "outer",
        pieLabelInsideFormat: "percent",
        pieLabelInsideDecimals: 1,
        pieLabelInsidePadZeros: true,
        pieLabelValueSizeOutside: 19,
      })
      assert.equal(rose.style?.extended?.pieRoseBgColor, 0x2244_66ff)
      assert.equal(rose.style?.extended?.pieHighlightOuter, true)
      assert.equal(rose.style?.extended?.pieLabelInsidePercent, true)
      assert.equal(rose.style?.extended?.pieLabelInsideDecimals, 1)
      assert.equal(rose.style?.extended?.pieLabelValueSizeOutside, 19)

      const radar = unpack("radar", {
        radarBackgroundColor: "#11223388",
        radarInnerRadius: 25,
        radarGridFills: ["#11335522", "#22446633"],
        radarRangeMode: "custom",
        radarRangeInterval: 250,
        radarRadiusLabelPosition: "inside",
      })
      assert.equal(radar.style?.extended?.radarBgColor, 0x1122_3388)
      assert.equal(radar.style?.extended?.radarInnerRadius, 25)
      assert.equal(radar.style?.extended?.radarGridFills.length, 2)
      assert.equal(radar.style?.extended?.radarRangeInterval, 250)
      assert.equal(radar.style?.extended?.radarRadiusLabelInside, true)

      const gauge = unpack("gauge", {
        gaugeBurstWidth: 2.5,
        gaugeBurstLength: 12,
        gaugeScaleColorFollow: true,
        gaugePercentColor: "#33dd88ff",
        gaugeValuePrefix: "¥",
        gaugeNameCustom: true,
        gaugeName: "核心负载",
      })
      assert.equal(gauge.style?.extended?.gaugeBurstWidth, 2.5)
      assert.equal(gauge.style?.extended?.gaugeBurstLength, 12)
      assert.equal(gauge.style?.extended?.gaugeScaleColorFollow, true)
      assert.equal(gauge.style?.extended?.gaugePercentColor, 0x33dd_88ff)
      assert.equal(gauge.style?.extended?.gaugeValuePrefix, "¥")
      assert.equal(gauge.style?.extended?.gaugeCustomName, "核心负载")

      const water = unpack("waterball", { waterShowName: true, waterLabelBold: true })
      assert.equal(water.style?.extended?.waterShowName, true)
      assert.equal(water.style?.extended?.waterLabelDecorations, 1)

      const treemap = unpack("heatmap", { variant: "treemap", treemapShadowBlur: 8, treemapBorderFollows: true })
      assert.equal(treemap.style?.extended?.treemapShadowBlur, 8)
      assert.equal(treemap.style?.extended?.treemapBorderFollows, true)

      const bullet = unpack("bar", {
        variant: "bullet",
        bulletActualTextVisible: true,
        bulletActualUnit: "件",
        bulletTargetTextVisible: true,
        bulletTargetUnit: "件",
      })
      assert.equal(bullet.style?.extended?.bulletActualTextVisible, true)
      assert.equal(bullet.style?.extended?.bulletActualUnit, "件")
      assert.equal(bullet.style?.extended?.bulletTargetTextVisible, true)
      assert.equal(bullet.style?.extended?.bulletTargetUnit, "件")

      const gantt = unpack("bar", { variant: "gantt", ganttYTickInterval: 2, ganttYLabelInterval: 2 })
      assert.equal(gantt.style?.extended?.ganttYTickInterval, 2)
      assert.equal(gantt.style?.extended?.ganttYLabelInterval, 2)

      const progress = unpack("bar", {
        variant: "progress",
        progressRingType: "round",
        progressRingSpacing: 6,
        progressLabelColorMode: true,
      })
      assert.equal(progress.style?.extended?.progressRingRound, true)
      assert.equal(progress.style?.extended?.progressRingSpacing, 6)
      assert.equal(progress.style?.extended?.progressLabelFollowColor, true)

      const waffle = unpack("heatmap", { variant: "waffle", waffleSquare: false })
      assert.equal(waffle.style?.extended?.waffleNonSquare, true)

      const funnel = unpack("funnel", {
        labelFollowDataColor: true,
        funnelLabelFormat: "percent",
        funnelLabelUnitSize: 15,
      })
      assert.equal(funnel.style?.labelColorMode, true)
      assert.equal(funnel.style?.labelFormat, AxisValueFormat.Percent)
      assert.equal(funnel.style?.extended?.labelUnitSize, 15)

      const colorBlocks = unpack("heatmap", {
        variant: "colorBlocks",
        colorLumpUnit: "个",
        colorLumpUnitColor: "#ff8800ff",
      })
      assert.equal(colorBlocks.style?.unit, "个")
      assert.equal(colorBlocks.style?.labelUnitColor, 0xff88_00ff)
    })

    it("associates ECharts二开基础示例 with code/EchartsDemo1.lua by default", () => {
      const entry = chartCatalog.find((item) => item.label === "ECharts二开基础示例")
      assert.ok(entry, "expected ECharts二开基础示例 in chartCatalog")
      const node = chartPaletteNode(entry, "dark")
      const scripts = (node.data as { tBarScripts?: Array<{ fileName?: string }> })?.tBarScripts
      assert.equal(scripts?.[0]?.fileName, "code/EchartsDemo1.lua")
    })

    it("guards LayerList board move and multi-select merge actions against empty targets, locked groups & same-parent selections", () => {
      const groupA: EditableLayer = {
        id: "group-a",
        name: "分组A",
        center: [0, 0, 0],
        size: [100, 100, 1],
        color: [0, 0, 0],
        presetId: BOARD_GROUP_PANEL_PRESET_ID,
      }
      const lockedGroup: EditableLayer = {
        id: "group-locked",
        name: "锁定分组",
        locked: true,
        center: [0, 0, 0],
        size: [100, 100, 1],
        color: [0, 0, 0],
        presetId: BOARD_GROUP_PANEL_PRESET_ID,
      }
      const childA1: EditableLayer = {
        id: "child-a1",
        name: "子图1",
        parentId: groupA.id,
        center: [0, 0, 0],
        size: [50, 50, 1],
        color: [0, 0, 0],
      }
      const childA2: EditableLayer = {
        id: "child-a2",
        name: "子图2",
        parentId: groupA.id,
        center: [0, 0, 0],
        size: [50, 50, 1],
        color: [0, 0, 0],
      }
      const rootChart: EditableLayer = {
        id: "root-chart",
        name: "根图表",
        center: [0, 0, 0],
        size: [50, 50, 1],
        color: [0, 0, 0],
      }
      const layers = [groupA, lockedGroup, childA1, childA2, rootChart]
      const existingBoardGroups = [
        { id: groupA.id, name: groupA.name! },
        { id: lockedGroup.id, name: lockedGroup.name! },
      ]
      const nodeById = new Map(layers.map((item) => [item.id, { layer: item, descendants: [] as EditableLayer[] }]))
      const effectiveStates = new Map(layers.map((item) => [item.id, { hidden: false, locked: Boolean(item.locked) }]))

      const emptyBoardState = resolveBoardLayerGroupMenuState({
        layer: rootChart,
        selectedSet: new Set([rootChart.id]),
        existingBoardGroups,
        nodeById,
        effectiveStates,
        board: true,
        moveTargetBoards: [],
        canGroup: true,
        hasGroupSelection: true,
        hasMoveToGroup: true,
        hasMoveLayersToBoard: true,
      })
      assert.equal(emptyBoardState.canMoveToBoard, false)
      assert.equal(emptyBoardState.canMoveToGroup, true)
      assert.deepEqual(emptyBoardState.candidateGroups.map((g) => g.id), [groupA.id])

      const withTargetBoardState = resolveBoardLayerGroupMenuState({
        layer: rootChart,
        selectedSet: new Set([rootChart.id]),
        existingBoardGroups,
        nodeById,
        effectiveStates,
        board: true,
        moveTargetBoards: [{ id: "board-2", name: "子看板2" }],
        canGroup: true,
        hasGroupSelection: true,
        hasMoveToGroup: true,
        hasMoveLayersToBoard: true,
      })
      assert.equal(withTargetBoardState.canMoveToBoard, true)

      const mixedParentState = resolveBoardLayerGroupMenuState({
        layer: childA1,
        selectedSet: new Set([childA1.id, rootChart.id]),
        existingBoardGroups,
        nodeById,
        effectiveStates,
        board: true,
        moveTargetBoards: [{ id: "board-2", name: "子看板2" }],
        canGroup: true,
        hasGroupSelection: true,
        hasMoveToGroup: true,
        hasMoveLayersToBoard: true,
      })
      assert.equal(mixedParentState.canMoveToGroup, true)
      assert.equal(mixedParentState.canMergeToGroup, true)
      assert.deepEqual(mixedParentState.candidateGroups.map((g) => g.id), [groupA.id])

      const sameGroupOnlyState = resolveBoardLayerGroupMenuState({
        layer: childA1,
        selectedSet: new Set([childA1.id, childA2.id]),
        existingBoardGroups,
        nodeById,
        effectiveStates,
        board: true,
        moveTargetBoards: [{ id: "board-2", name: "子看板2" }],
        canGroup: true,
        hasGroupSelection: true,
        hasMoveToGroup: true,
        hasMoveLayersToBoard: true,
      })
      assert.equal(sameGroupOnlyState.canMoveToGroup, false)
      assert.equal(sameGroupOnlyState.canMergeToGroup, false)
    })
  })

  describe("14. 100% static schema field wiring gate (716/716), backdrop luminance & SVG path import", () => {
    it("wires 100% of static field keys declared across chartConfigSchema, chartSections, and chartKitSections (716/716, 0 missing)", () => {
      const editorSrcRoot = path.resolve(import.meta.dirname, "..")
      const schemaFiles = [
        "components/inspector/chartConfigSchema.ts",
        "components/inspector/chartSections.ts",
        "components/inspector/chartKitSections.ts",
      ]
      const declaredKeys = new Set<string>()
      for (const rel of schemaFiles) {
        const txt = fs.readFileSync(path.join(editorSrcRoot, rel), "utf8")
        for (const m of txt.matchAll(/\{\s*key:\s*"([A-Za-z0-9_.-]+)"/g)) declaredKeys.add(m[1]!)
        for (const m of txt.matchAll(/\bf\(\s*"([A-Za-z0-9_.-]+)"/g)) declaredKeys.add(m[1]!)
        for (const m of txt.matchAll(/\b(?:num|color|tog|pct|deg|ms|sec|px|rot|toggle)\(\s*"([A-Za-z0-9_.-]+)"/g)) {
          declaredKeys.add(m[1]!)
        }
      }
      assert.ok(declaredKeys.size >= 716, `expected >= 716 declared schema keys, got ${declaredKeys.size}`)

      const consumerFiles = [
        "charts/wire.ts",
        "components/inspector/ChartConfigPanel.tsx",
        "lib/twinRenderer.ts",
        "lib/dataEngine.ts",
        "components/InspectorPanel.tsx",
        "components/SceneEditor.tsx",
      ]
      const combinedConsumers = consumerFiles
        .map((rel) => fs.readFileSync(path.join(editorSrcRoot, rel), "utf8"))
        .join("\n")

      const missing = [...declaredKeys].filter((k) => {
        const base = k.split(".")[0]!
        const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        return !new RegExp(`(?:\\.${escaped}|"${escaped}"|\\["${escaped}"\\]|\\b${escaped}\\b)`).test(combinedConsumers)
      })
      assert.deepEqual(missing, [], `expected 0 unwired static schema keys, found: ${missing.join(", ")}`)

      // Dynamic walk across every chartCatalog entry, chartSections & kitSections (including toggleKey, extraKeys, sizeKeys, xy)
      const emittedKeys = new Set<string>()
      const collectGroup = (g: { fields: readonly { key?: string; extraKeys?: readonly string[]; control?: unknown }[] }) => {
        for (const f of g.fields) {
          if (f.key) emittedKeys.add(f.key)
          for (const ek of f.extraKeys ?? []) emittedKeys.add(ek)
          const ctrl = f.control as Record<string, unknown> | undefined
          if (ctrl && Array.isArray(ctrl.sizeKeys)) {
            for (const sk of ctrl.sizeKeys) {
              if (typeof sk === "string") emittedKeys.add(sk)
            }
          }
          if (ctrl && typeof ctrl.xKey === "string") emittedKeys.add(ctrl.xKey)
          if (ctrl && typeof ctrl.yKey === "string") emittedKeys.add(ctrl.yKey)
        }
      }
      const collectSection = (sec: { toggleKey?: string; groups?: readonly { fields: readonly { key?: string; extraKeys?: readonly string[]; control?: unknown }[] }[]; tabs?: readonly { groups: readonly { fields: readonly { key?: string; extraKeys?: readonly string[]; control?: unknown }[] }[] }[] }) => {
        if (sec.toggleKey) emittedKeys.add(sec.toggleKey)
        for (const g of sec.groups ?? []) collectGroup(g)
        for (const t of sec.tabs ?? []) {
          for (const g of t.groups ?? []) collectGroup(g)
        }
      }
      for (const entry of chartCatalog) {
        const node = chartPaletteNode(entry, "dark")
        const chartOpts = (node.data?.chart ?? {}) as Record<string, unknown>
        const variant = String(chartOpts.variant ?? "")
        const kitType = typeof chartOpts.kitType === "string" ? chartOpts.kitType : undefined
        for (const sec of chartSections(entry.kind, chartOpts)) collectSection(sec)
        for (const sec of kitSections(entry.kind, variant, chartOpts, kitType) ?? []) collectSection(sec)
      }
      assert.ok(emittedKeys.size >= 732, `expected >= 732 dynamically emitted schema keys, got ${emittedKeys.size}`)
      const missingEmitted = [...emittedKeys].filter((k) => {
        const base = k.split(".")[0]!
        const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        return !new RegExp(`(?:\\.${escaped}|"${escaped}"|\\["${escaped}"\\]|\\b${escaped}\\b)`).test(combinedConsumers)
      })
      assert.deepEqual(missingEmitted, [], `expected 0 unwired dynamic/decoration schema keys, found: ${missingEmitted.join(", ")}`)

      for (const requiredKey of [
        "barBorderColorFollowShape",
        "barTopShapeImageCommon",
        "dynamicBarTopImageMode",
        "intervalTopColor",
        "intervalBottomColor",
        "tooltipPosition",
        "tooltipUnitColor",
        "tooltipUnitSize",
        "progressCategorySpotlight",
        "progressValue",
        "progressDataType",
        "waterDataType",
        "webglOptimize",
        "pieInsideTextType",
        "sunburstTooltipTemplate",
        "gaugePointerOffset",
        "timeBubbleYear",
        "labelAlign",
      ]) {
        assert.ok(declaredKeys.has(requiredKey), `expected schema key ${requiredKey}`)
      }
    })

    it("roundtrips all newly wired extended keys, backdropIsLight, and the 6 static parity keys through FlatBuffers", () => {
      const decode = (
        kind: NonNullable<EditableLayer["chart"]>["kind"],
        opts: Record<string, unknown>,
        rows: Array<Record<string, unknown>> = [{ name: "示例1", value: 42, value2: 18 }],
        backdropIsLight?: boolean,
      ) => {
        const media = new Map<string, string>()
        const bytes = encodeChartSnapshot(
          {
            id: "gate-roundtrip",
            name: "Gate",
            color: "#38a2f4",
            chart: { kind, data: { rows, chart: opts } },
            ...(typeof backdropIsLight === "boolean" ? { backdropIsLight } : {}),
          },
          media,
        )
        return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
      }

      const barSnap = decode(
        "barGrouped",
        {
          barBorderColorFollowShape: true,
          barTopShape: true,
          barTopShapeType: "image",
          barTopShapeImageCommon: "single",
          barTopShapeSeriesImages: [{ topShapeImageUrl: "/img/cap-a.png" }, { topShapeImageUrl: "/img/cap-b.png" }],
          dynamicBarTopImageEnabled: true,
          dynamicBarTopImageMode: "follow",
          intervalTopColor: "#ff4455",
          intervalBottomColor: "#22cc88",
          intervalCapSize: [14, 6],
          intervalCapRadius: 3,
          tooltipPosition: "center",
          tooltipShowUnitName: true,
          tooltipUnit: "°C",
          tooltipRightUnit: "%",
          tooltipUnitColor: "#ffaa00",
          tooltipUnitSize: 18,
          labelAlign: "right",
        },
        undefined,
        true,
      )
      const ext = barSnap.style()?.extended()
      assert.ok(ext)
      assert.equal(ext.barBorderFollowColor(), true)
      assert.equal(ext.barTopImageSingle(), true)
      assert.equal(ext.barTopSeriesImageKeysLength(), 2)
      assert.equal(ext.barTopSeriesImageKeys(0), "/img/cap-a.png")
      assert.equal(ext.barTopSeriesImageKeys(1), "/img/cap-b.png")
      assert.equal(ext.dynamicBarTopImageFollow(), true)
      assert.equal(ext.intervalTopColor(), 0xff44_55ff)
      assert.equal(ext.intervalBottomColor(), 0x22cc_88ff)
      assert.equal(ext.intervalCapWidth(), 14)
      assert.equal(ext.intervalCapHeight(), 6)
      assert.equal(ext.intervalCapRadius(), 3)
      assert.equal(ext.tooltipPositionCenter(), true)
      assert.equal(ext.tooltipShowUnit(), true)
      assert.equal(ext.tooltipUnit(), "°C")
      assert.equal(ext.tooltipRightUnit(), "%")
      assert.equal(ext.tooltipUnitColor(), 0xffaa_00ff)
      assert.equal(ext.tooltipUnitSize(), 18)
      assert.equal(ext.hasBackdropIsLight(), true)
      assert.equal(ext.backdropIsLight(), true)
      assert.equal(barSnap.style()?.labelOffsetX(), 8)

      const progDefault = decode("pie", {
        variant: "progress",
        progressCategorySpotlight: "default",
        progressValue: 72,
      })
      assert.equal(progDefault.style()?.extended()?.progressValue(), 72)
      assert.equal(progDefault.style()?.extended()?.progressDataPercent(), false)

      const progCustom = decode("pie", {
        variant: "progress",
        progressCategorySpotlight: "custom",
        progressValue: 72,
        progressDataType: "percent",
      })
      assert.ok(Number.isNaN(progCustom.style()!.extended()!.progressValue()))
      assert.equal(progCustom.style()?.extended()?.progressDataPercent(), true)

      const waterNum = decode("waterball", {
        waterCategorySpotlight: "custom",
        waterDataType: "number",
      })
      assert.equal(waterNum.style()?.extended()?.waterDataNumber(), true)

      const pieOpt = decode("pie", { pie3d: true, webglOptimize: true })
      assert.equal(pieOpt.style()?.extended()?.pie3dOptimizeMesh(), true)

      const donutMax = decode("pie", { variant: "donut", pieInsideTextType: "max" })
      assert.equal(donutMax.style()?.pieShowCenterSum(), false)
      assert.equal(donutMax.style()?.pieCenterSumLabel(), "__inside_max__")

      const donutTotal = decode("pie", { variant: "donut", pieInsideTextType: "total" })
      assert.equal(donutTotal.style()?.pieShowCenterSum(), true)

      const gaugeOffset = decode("gauge", { gaugePointerLength: 40, gaugePointerOffset: [2, 12] })
      assert.equal(gaugeOffset.style()?.gaugePointerLength(), 52)

      const timeBubble = decode(
        "bubble",
        { variant: "timeBubble", timeBubbleYear: 2026 },
        [{ name: "2019-06-15", value: 15 }],
      )
      const parsedX = timeBubble.rows(0)?.x() ?? 0
      assert.equal(new Date(parsedX).getUTCFullYear(), 2026)

      const sunburstSnap = decode(
        "pie",
        { variant: "sunburst", sunburstTooltipTemplate: "{:name}->{:value}" },
        [{ name: "Root", value: 88 }],
      )
      assert.equal(sunburstSnap.rows(0)?.period(), "Root->88")
    })

    it("computes resolveChartBackdropIsLight accurately from board fill, scene background, and opaque panel cards", () => {
      const darkChart = makeChartLayer("pie-1", "pie", { pie3d: true, theme: "dark" })
      assert.equal(
        resolveChartBackdropIsLight(darkChart, { ...DEFAULT_BOARD_SETTINGS, fillColor: "#FFFFFF", backgroundEnabled: false }),
        true,
      )
      assert.equal(
        resolveChartBackdropIsLight(darkChart, { ...DEFAULT_BOARD_SETTINGS, backgroundEnabled: true }, "#FFFFFF"),
        true,
      )
      assert.equal(
        resolveChartBackdropIsLight(
          { ...darkChart, panelBackground: "#F8FAFC" },
          { ...DEFAULT_BOARD_SETTINGS, fillColor: "#0F172A", backgroundEnabled: true },
          "#1C222A",
        ),
        true,
      )
      assert.equal(
        resolveChartBackdropIsLight(
          { ...darkChart, panelBackground: "rgba(255, 255, 255, 0.9)" },
          { ...DEFAULT_BOARD_SETTINGS, fillColor: "#0F172A", backgroundEnabled: false },
        ),
        true,
      )
      assert.equal(
        resolveChartBackdropIsLight(
          { ...darkChart, panelBackground: "#10151d" },
          { ...DEFAULT_BOARD_SETTINGS, fillColor: "#0F172A", backgroundEnabled: true },
          "#1C222A",
        ),
        false,
      )
    })

    it("normalizes reversed Gantt (start > end) rows and extracts SVG primitives/paths cleanly", () => {
      const ganttBytes = encodeChartSnapshot(
        {
          id: "gantt-rev",
          name: "Gantt",
          color: "#38a2f4",
          chart: {
            kind: "bar",
            data: {
              chart: { variant: "gantt" },
              rows: [{ name: "逆序任务", start: "2025-05-10", end: "2025-05-01", value: 0.5 }],
            },
          },
        },
        new Map(),
      )
      const ganttSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(ganttBytes))
      assert.equal(ganttSnap.rowsLength(), 1)
      assert.ok(ganttSnap.ticksLength() >= 2, "reversed Gantt range must still emit ordered axis ticks")
      assert.ok((ganttSnap.ticks(0)?.position() ?? 0) <= (ganttSnap.ticks(1)?.position() ?? 0))

      const complexSvg = `
        <svg viewBox="0 0 100 100">
          <defs><rect x="0" y="0" width="99" height="99" /></defs>
          <clipPath id="c"><circle cx="10" cy="10" r="5" /></clipPath>
          <path d="M0 0 L10 10" />
          <polygon points="10,90 50,10 90,90" />
          <polyline points="1 2 3 4" />
          <line x1="5" y1="6" x2="7" y2="8" />
          <rect x="2" y="3" width="10" height="20" />
          <circle cx="50" cy="50" r="15" />
          <ellipse cx="40" cy="30" rx="12" ry="6" />
        </svg>
      `
      const extracted = extractSvgPathFromMarkup(complexSvg)
      assert.ok(!extracted.includes("99"), "defs geometry must be ignored")
      assert.ok(!extracted.includes("M5 10"), "clipPath geometry must be ignored")
      assert.ok(extracted.includes("M0 0 L10 10"))
      assert.ok(extracted.includes("M10 90 L50 10 L90 90 Z"))
      assert.ok(extracted.includes("M1 2 L3 4"))
      assert.ok(extracted.includes("M5 6 L7 8"))
      assert.ok(extracted.includes("M2 3 L12 3 L12 23 L2 23 Z"))
      assert.ok(extracted.includes("M35 50 A15 15 0 1 0 65 50 A15 15 0 1 0 35 50 Z"))
      assert.ok(extracted.includes("M28 30 A12 6 0 1 0 52 30 A12 6 0 1 0 28 30 Z"))
    })

    it("roundtrips all dynamic axis fields, decorations bitmasks, referenceLinesEnabled, and rightAxisRangeMode", () => {
      const decodeDynamic = (kind: NonNullable<EditableLayer["chart"]>["kind"], opts: Record<string, unknown>) =>
        ChartSnapshot.getRootAsChartSnapshot(
          new ByteBuffer(
            encodeChartSnapshot(
              {
                id: "dyn-732",
                name: "Dynamic732",
                color: "#1087e4",
                chart: { kind, data: { rows: [{ name: "R1", value: 42, value2: 12 }], chart: opts } },
              },
              new Map(),
            ),
          ),
        )

      const dualSnap = decodeDynamic("dualAxis", {
        referenceLinesEnabled: false,
        referenceLines: [{ value: 25, color: "#ff0000", name: "基准线" }],
        labelBold: true,
        labelItalic: true,
        labelUnitUnderline: true,
        labelUnitStrike: true,
        legendBold: true,
        legendStrike: true,
        legendPageItalic: true,
        lineLabelBold: true,
        lineLabelUnitUnderline: true,
        lineLabelRightItalic: true,
        lineLabelRightUnitStrike: true,
        tooltipPointerLabelUnderline: true,
        axisBoldX: true,
        axisItalicY: true,
        axisStrikeRight: true,
        axisFontFamilyX: "monospace",
        axisFontFamilyY: "思源黑体",
        axisFontFamilyRight: "monospace",
        axisLabelOverflowX: "break",
        axisLabelOverflowY: "ellipsis",
        axisLabelOverflowRight: "break",
        axisShowAllLabelsX: true,
        axisShowAllLabelsY: true,
        axisValueScaleX: 0.1,
        axisPadZerosX: true,
        rightAxisValueScale: 0.01,
        rightAxisPadZeros: true,
        xAxisType: "log",
        yAxisType: "log",
        axisLogRight: true,
        axisLogBaseX: 2,
        axisLogBaseY: 10,
        axisLogBaseRight: 5,
        rightAxisLineStyle: "dashed",
        rightAxisRotate: 45,
        rightAxisRangeMode: "adaptive",
        rightAxisMin: 99,
        rightAxisMax: 999,
        rightGridWidth: 2.5,
        rightGridDash: 6,
        showAxisNameX: true,
        axisNameX: "时间(月)",
        axisNameFontFamilyX: "monospace",
        axisNameFontSizeX: 14,
        axisNameBoldX: true,
        axisNameColorX: "#aabbcc",
        axisNameGapX: 12,
        showAxisNameY: true,
        axisNameY: "产量",
        axisNameFontSizeY: 15,
        axisNameItalicY: true,
        axisNameColorY: "#112233",
        axisNameGapY: 18,
        axisNameOffsetY: -6,
        showRightAxisName: true,
        rightAxisName: "增长率",
        rightAxisNameFontSize: 13,
        rightAxisNameUnderline: true,
        rightAxisNameColor: "#445566",
        rightAxisNameGap: 14,
        rightAxisNameOffset: 8,
      })

      const st = dualSnap.style()!
      assert.equal(st.referenceValuesLength(), 0, "disabled referenceLinesEnabled must suppress reference lines")
      assert.ok(Number.isNaN(st.rightMinimum()), "adaptive rightAxisRangeMode must not pin rightMinimum")
      assert.ok(Number.isNaN(st.rightMaximum()), "adaptive rightAxisRangeMode must not pin rightMaximum")

      const ext = st.extended()!
      assert.equal(ext.labelDecorations(), 1 | 2)
      assert.equal(ext.labelUnitDecorations(), 4 | 8)
      assert.equal(ext.legendDecorations(), 1 | 8)
      assert.equal(ext.legendPageDecorations(), 2)
      assert.equal(ext.lineLabelDecorations(), 1)
      assert.equal(ext.lineLabelUnitDecorations(), 4)
      assert.equal(ext.hasLineLabelRight(), true)
      assert.equal(ext.lineLabelRightDecorations(), 2)
      assert.equal(ext.lineLabelRightUnitDecorations(), 8)
      assert.equal(ext.tooltipPointerLabelDecorations(), 4)
      assert.equal(ext.xLabelDecorations(), 1)
      assert.equal(ext.yLabelDecorations(), 2)
      assert.equal(ext.rightLabelDecorations(), 8)
      assert.equal(ext.xLabelFont(), ChartFont.Monospace)
      assert.equal(ext.yLabelFont(), ChartFont.Cjk)
      assert.equal(ext.rightLabelFont(), ChartFont.Monospace)
      assert.equal(ext.xLabelOverflow(), 1)
      assert.equal(ext.yLabelOverflow(), 2)
      assert.equal(ext.rightLabelOverflow(), 1)
      assert.equal(ext.xShowAllLabels(), true)
      assert.equal(ext.yShowAllLabels(), true)
      assert.ok(Math.abs(ext.xValueScale() - 0.1) < 1e-4)
      assert.equal(ext.xPadZeros(), true)
      assert.ok(Math.abs(ext.rightValueScale() - 0.01) < 1e-4)
      assert.equal(ext.rightPadZeros(), true)
      assert.equal(ext.xLogBase(), 2)
      assert.equal(ext.yLogBase(), 10)
      assert.equal(ext.rightLogBase(), 5)
      assert.equal(ext.rightLineStyle(), LineStyle.Dashed)
      assert.equal(ext.rightLabelRotate(), 45)
      assert.equal(ext.rightGridWidth(), 2.5)
      assert.equal(ext.rightGridDash(), 6)
      assert.equal(ext.xAxisName(), "时间(月)")
      assert.equal(ext.xAxisNameFont(), ChartFont.Monospace)
      assert.equal(ext.xAxisNameSize(), 14)
      assert.equal(ext.xAxisNameDecorations(), 1)
      assert.equal(ext.xAxisNameColor(), 0xaabb_ccff)
      assert.equal(ext.xAxisNameGap(), 12)
      assert.equal(ext.yAxisName(), "产量")
      assert.equal(ext.yAxisNameSize(), 15)
      assert.equal(ext.yAxisNameDecorations(), 2)
      assert.equal(ext.yAxisNameColor(), 0x1122_33ff)
      assert.equal(ext.yAxisNameGap(), 18)
      assert.equal(ext.yAxisNameShift(), -6)
      assert.equal(ext.rightAxisName(), "增长率")
      assert.equal(ext.rightAxisNameSize(), 13)
      assert.equal(ext.rightAxisNameDecorations(), 4)
      assert.equal(ext.rightAxisNameColor(), 0x4455_66ff)
      assert.equal(ext.rightAxisNameGap(), 14)
      assert.equal(ext.rightAxisNameShift(), 8)
    })
  })
})
