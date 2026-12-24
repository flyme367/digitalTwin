import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { BoardTabs } from "@/components/BoardTabs"
import { computeCategoryCounts, filterComponentPresets } from "@/components/ComponentRail"
import { InspectorPanel } from "@/components/InspectorPanel"
import { ChartConfigPanel } from "@/components/inspector/ChartConfigPanel"
import { ControlConfigPanel } from "@/components/inspector/ControlConfigPanel"
import { MediaConfigPanel } from "@/components/inspector/MediaConfigPanel"
import { TextConfigPanel } from "@/components/inspector/TextConfigPanel"
import { kitSections } from "@/components/inspector/chartKitSections"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  COMPONENT_PRESETS,
  DEFAULT_BOARD_SETTINGS,
  type EditableLayer,
  type EditableScene,
} from "@/lib/editorTypes"
import type { ProjectBoard } from "@/lib/projects"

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
          { name: "A", value: 10 },
          { name: "B", value: 20 },
        ],
        chart: chartOpts,
      },
    },
  }
}

function makeControlLayer(id = "ctl-btn"): EditableLayer {
  return {
    id,
    name: "按钮控件",
    center: [2, 0, -1],
    size: [1.5, 1, 0.5],
    color: [0.2, 0.5, 0.9],
    category: "control",
    presetId: "control-button",
    control: {
      kind: "button",
      label: "确认",
      value: "",
      unit: "",
      placeholder: "",
      emptyTip: "",
      active: 0,
      checked: false,
      min: 0,
      max: 100,
      step: 1,
      number: 50,
      startAt: 0,
      url: "",
      accept: "",
      multiple: false,
      background: "#1e293b",
      items: [],
      visible: true,
    },
  }
}

function makeTextLayer(id = "txt-1"): EditableLayer {
  return {
    id,
    name: "单行文本",
    center: [2, 0, -1],
    size: [2, 1, 0.5],
    color: [1, 1, 1],
    category: "text",
    presetId: "text-single",
    widgetConfig: { content: "运行正常" },
  }
}

function makeMediaLayer(id = "med-1"): EditableLayer {
  return {
    id,
    name: "监控图片",
    center: [0, 0, 0],
    size: [4, 1, 2.25],
    color: [0.4, 0.5, 0.7],
    category: "media",
    presetId: "media-image",
    media: {
      kind: "image",
      srcs: [],
    },
  }
}

function makeKitLayer(id = "kit-1"): EditableLayer {
  return {
    id,
    name: "指标卡套件",
    center: [0, 0, 0],
    size: [3, 1, 1.5],
    color: [0.2, 0.5, 0.8],
    category: "suite",
    kit: {
      templateId: "free-000",
      widgetType: "widget.basic.card-v2",
      source: {
        widgetType: "widget.basic.card-v2",
        options: {},
        privateData: {
          fields: [
            { uid: "f1", alias: "名称", type: "string" },
            { uid: "f2", alias: "数值", type: "number" },
          ],
          rows: [["指标A", 42]],
        },
      },
    },
  }
}

const ALL_CHART_OPEN = {
  "basic-settings": true,
  "size-position": true,
  colors: true,
  "heat-colors": true,
  "calendar-separator": true,
  "colorblocks-colors": true,
  "sankey-colors": true,
}

function renderChartPanel(layer: EditableLayer) {
  return renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(ChartConfigPanel, {
        layer,
        disabled: false,
        onUpdateLayer: noop,
        defaultOpenSections: ALL_CHART_OPEN,
      }),
    ),
  )
}

function renderInspector(opts: {
  scene: EditableScene
  selectedLayer: EditableLayer | null
  activeTab: "style" | "interaction" | "data" | "code"
}) {
  return renderToStaticMarkup(
    React.createElement(InspectorPanel, {
      boardId: "board-1",
      boards: [{ id: "board-1", name: "主看板" }],
      boardName: "主看板",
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
  )
}

describe("M6 Phase A 1:1 Cleanup & Inspector Integration Parity", () => {
  it("Item #1 & #2: removes JsonPreviewSection, script.hook, inline 运行 button, and scriptRunStatus while preserving Code tab structure", () => {
    const chartLayer = makeChartLayer("c-code", "barGrouped")
    chartLayer.chart!.data.tBarScripts = [
      {
        id: "scr-1",
        name: "配置1",
        hook: "mounted",
        enabled: true,
        code: "return getOption();",
      },
    ]
    const html = renderInspector({
      scene: makeBoardScene([chartLayer]),
      selectedLayer: chartLayer,
      activeTab: "code",
    })

    // Removed non-ShanhaiBI items
    assert.equal(html.includes("实时 JSON 预览"), false)
    assert.equal(html.includes("实时结构预览"), false)
    assert.equal(html.includes("复制 JSON"), false)
    assert.equal(html.includes("组件挂载 (mounted)"), false)
    assert.equal(html.includes("数据更新 (dataChange)"), false)
    assert.equal(html.includes(">运行<"), false)

    // Preserved ShanhaiBI Code tab items
    assert.ok(html.includes("二次开发"))
    assert.ok(html.includes("选项卡布局"))
    assert.ok(html.includes("列表布局"))
    assert.ok(html.includes("清理脚本"))
    assert.ok(html.includes("添加脚本"))
    assert.ok(html.includes("复制"))
    assert.ok(html.includes("删除"))
    assert.ok(html.includes("更多"))
    assert.ok(html.includes("elementUID"))
  })

  it("Item #3: removes duplicate telemetry in BoardTabs while preserving TelemetryFooter with 4.7.14 in InspectorPanel", () => {
    const boards: ProjectBoard[] = [{ id: "b1", name: "主看板", scene: makeBoardScene([]) }]
    const tabsHtml = renderToStaticMarkup(
      React.createElement(BoardTabs, {
        boards,
        activeId: "b1",
        disabled: false,
        zoom: 1,
        fitPercent: 100,
        onAdd: noop,
        onRename: noop,
        onDuplicate: noop,
        onDelete: noop,
        onMove: noop,
        onZoom: noop,
      }),
    )
    assert.equal(tabsHtml.includes("运行状态遥测"), false)

    const inspectorHtml = renderInspector({
      scene: makeBoardScene([]),
      selectedLayer: null,
      activeTab: "style",
    })
    assert.ok(inspectorHtml.includes('<footer aria-label="运行状态遥测"'))
    assert.ok(inspectorHtml.includes("内存："))
    assert.ok(inspectorHtml.includes("FPS："))
    assert.ok(inspectorHtml.includes("组件数: 0 / 0"))
    assert.ok(inspectorHtml.includes(">4.7.14<"))
  })

  it("Item #4 & #5 & KEEP: ChartConfigPanel places ration-icon inline, removes webgl, suppresses 渲染模式 on custom/path/3d-pie, and preserves SeriesColorsEditor & PropertyRowMenu", () => {
    const groupedHtml = renderChartPanel(makeChartLayer("c-grouped", "barGrouped", { renderMode: "webgl" }))
    assert.ok(groupedHtml.includes("ration-icon"))
    assert.ok(groupedHtml.includes('title="已锁定比例"'))
    assert.equal(groupedHtml.includes('aria-label="已锁定比例" role="switch"'), false)
    assert.ok(groupedHtml.includes("渲染模式"))
    assert.equal(groupedHtml.includes("webgl"), false)
    // KEEP anchors
    assert.ok(groupedHtml.includes("默认颜色"))
    assert.ok(groupedHtml.includes("数据颜色"))
    assert.ok(groupedHtml.includes("高亮颜色"))
    assert.ok(groupedHtml.includes("不透明度扩展设置"))

    for (const [label, layer] of [
      ["echarts-custom", makeChartLayer("c-ec", "areaStacked", { variant: "stream", streamMode: "stacked" })],
      ["pathAnimation", makeChartLayer("c-pa", "areaStacked", { variant: "pathAnimation" })],
      ["pie3d", makeChartLayer("c-p3d", "pie3d", {})],
      ["donut3d", makeChartLayer("c-d3d", "donut3d", {})],
      ["rose3d", makeChartLayer("c-r3d", "rose3d", {})],
      ["roseRing3d", makeChartLayer("c-rr3d", "roseRing3d", {})],
    ] as const) {
      const html = renderChartPanel(layer)
      assert.equal(html.includes("渲染模式"), false, `${label} must not render 渲染模式`)
    }
  })

  it("Item #6, #7, #8 & #15: cleans Data/Style fallback metadata & legacy DataEditors while preserving KitDataEditor", () => {
    const boardDataHtml = renderInspector({
      scene: makeBoardScene([]),
      selectedLayer: null,
      activeTab: "data",
    })
    assert.ok(boardDataHtml.includes("看板公共数据"))
    assert.ok(boardDataHtml.includes("连接数据"))
    assert.equal(boardDataHtml.includes("画布类型"), false)
    assert.equal(boardDataHtml.includes("组件数量"), false)
    assert.equal(boardDataHtml.includes("数据源 / 条件"), false)
    assert.equal(boardDataHtml.includes("上次刷新"), false)

    const mediaLayer = makeMediaLayer()
    const mediaDataHtml = renderInspector({
      scene: makeBoardScene([mediaLayer]),
      selectedLayer: mediaLayer,
      activeTab: "data",
    })
    assert.ok(mediaDataHtml.includes("动态数据字段"))
    assert.equal(mediaDataHtml.includes("组件 ID"), false)
    assert.equal(mediaDataHtml.includes("预设模板"), false)
    assert.equal(mediaDataHtml.includes("空间维度"), false)
    assert.equal(mediaDataHtml.includes("可见性"), false)
    assert.equal(mediaDataHtml.includes("锁定状态"), false)

    const genericLayer: EditableLayer = {
      id: "box-1",
      name: "通用图层",
      center: [0, 0, 0],
      size: [2, 1, 2],
      color: [0.5, 0.5, 0.5],
      category: "map",
    }
    const genericStyleHtml = renderInspector({
      scene: makeBoardScene([genericLayer]),
      selectedLayer: genericLayer,
      activeTab: "style",
    })
    assert.equal(genericStyleHtml.includes("动态实时动效"), false)
    assert.equal(genericStyleHtml.includes("显示图例"), false)
    assert.equal(genericStyleHtml.includes("显示数据标签"), false)

    const ctlLayer = makeControlLayer()
    const ctlDataHtml = renderInspector({
      scene: makeBoardScene([ctlLayer]),
      selectedLayer: ctlLayer,
      activeTab: "data",
    })
    assert.equal(ctlDataHtml.includes("应用控件配置"), false)

    const txtLayer = makeTextLayer()
    const txtDataHtml = renderInspector({
      scene: makeBoardScene([txtLayer]),
      selectedLayer: txtLayer,
      activeTab: "data",
    })
    assert.equal(txtDataHtml.includes("应用文本配置"), false)

    const kitLayer = makeKitLayer()
    const kitDataHtml = renderInspector({
      scene: makeBoardScene([kitLayer]),
      selectedLayer: kitLayer,
      activeTab: "data",
    })
    assert.ok(kitDataHtml.includes("看板公共数据"))
    assert.ok(kitDataHtml.includes("组件自有数据"))
  })

  it("Item #9: COMPONENT_PRESETS excludes legacy text-*/suite-* so Dark 文本 count is exactly 11", () => {
    const legacyIds = [
      "text-title",
      "text-kpi",
      "text-marquee",
      "text-clock",
      "suite-kpi-panel",
      "suite-alarm-list",
      "suite-device-card",
    ]
    for (const id of legacyIds) {
      assert.equal(
        COMPONENT_PRESETS.some((p) => p.id === id),
        false,
        `Legacy preset ${id} must not exist in COMPONENT_PRESETS`,
      )
    }
    const darkCounts = computeCategoryCounts(COMPONENT_PRESETS, "dark", "")
    assert.equal(darkCounts.get("text"), 11)
    assert.equal(darkCounts.get("suite") ?? 0, 0)

    const lightCounts = computeCategoryCounts(COMPONENT_PRESETS, "light", "")
    assert.equal(lightCounts.get("text"), 8)
    assert.equal(lightCounts.get("media") ?? 0, 0)
    assert.equal(lightCounts.get("3d") ?? 0, 0)
    assert.equal(lightCounts.get("topology") ?? 0, 0)
    assert.equal(lightCounts.get("suite") ?? 0, 0)

    const lightTexts = filterComponentPresets({
      is3DMode: false,
      themeTab: "light",
      activeCategory: "text",
      subCategory: "全部",
      normalizedQuery: "",
    })
    assert.deepEqual(
      lightTexts.map((p) => p.name),
      [
        "基础普通指标卡",
        "基础数据表格",
        "基础表格（含序号列）",
        "数据变化-保持不变",
        "数据变化-上升",
        "数据变化-下降",
        "基础单行文本",
        "基础词云",
      ],
    )

    const lightChartsAll = filterComponentPresets({
      is3DMode: false,
      themeTab: "light",
      activeCategory: "chart",
      subCategory: "全部",
      normalizedQuery: "",
    })
    assert.equal(lightChartsAll.length, 64)
    assert.equal(lightChartsAll[0]?.subCategory, "条形图")
    assert.equal(lightChartsAll[0]?.name, "T型分组条形图")
    assert.equal(lightChartsAll[5]?.subCategory, "柱状图")
    assert.equal(lightChartsAll[5]?.name, "T型分组柱状图")

    const sceneEditorSrc = fs.readFileSync(
      path.resolve(process.cwd(), "backend\u200c/editor/src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.equal(sceneEditorSrc.includes('"text-title"'), false)
    assert.ok(sceneEditorSrc.includes('"text-single"'))
  })

  it("Items #10–13: keeps category-specific heatmap and color-block settings", () => {
    const heat = kitSections("heatmap", "")!
    assert.equal(heat.some((s) => s.id === "shape"), false)

    const cal = kitSections("heatmap", "calendarHeatmap")!
    assert.equal(cal.some((s) => s.id === "shape"), false)
    assert.ok(cal.find((s) => s.id === "basic-settings")?.groups)
    const calHtml = renderChartPanel(makeChartLayer("c-cal", "heatmap", { variant: "calendarHeatmap" }))
    assert.ok(calHtml.includes("自定义时间范围"))
    assert.ok(calHtml.includes("显示整年"))
    assert.ok(calHtml.includes("分割线宽度"))
    assert.ok(calHtml.includes("分隔线颜色"))
    assert.ok(calHtml.includes("边框大小"))
    assert.ok(calHtml.includes("边框颜色"))
    assert.ok(calHtml.includes("设置颜色"))
    assert.equal(calHtml.includes("热力色阶"), false)
    assert.equal(calHtml.includes("条件样式"), false)

    for (const v of ["colorRing", "polarHeatmap", "colorBlocks"] as const) {
      const cb = kitSections("heatmap", v)!
      assert.equal(cb.some((s) => s.id === "shape"), false)
      assert.equal(cb.find((s) => s.id === "basic-settings")?.groups, undefined)
    }
    const ringHtml = renderChartPanel(makeChartLayer("c-ring", "heatmap", { variant: "colorRing" }))
    assert.ok(ringHtml.includes("内圆半径占比"))
    assert.ok(ringHtml.includes("边框宽度"))
    assert.ok(ringHtml.includes("边框颜色"))

    const rectBlocksHtml = renderChartPanel(makeChartLayer("c-rect", "heatmap", { variant: "colorBlocks" }))
    assert.equal(rectBlocksHtml.includes("内圆半径占比"), false)
    assert.ok(rectBlocksHtml.includes("边框宽度"))
    assert.ok(rectBlocksHtml.includes("边框颜色"))

    const sankey = kitSections("pie", "sankey", { variant: "sankey" })!
    assert.equal(sankey.some((s) => s.id === "shape"), false)
    const sankeyHtml = renderChartPanel(makeChartLayer("c-sk", "pie", { variant: "sankey" }))
    assert.ok(sankeyHtml.includes("连线透明度"))
  })

  it("Item #14 & Integration Fixes #1–3: bypasses duplicate generic sections, retains Media controls, uses stable layer.id keys, and fixes center-origin position math", () => {
    const ctlLayer = makeControlLayer()
    const ctlHtml = renderInspector({
      scene: makeBoardScene([ctlLayer]),
      selectedLayer: ctlLayer,
      activeTab: "style",
    })
    assert.equal(ctlHtml.includes("基本属性"), false)
    assert.equal(ctlHtml.includes("位置与尺寸"), false)
    assert.equal(ctlHtml.includes("外观样式"), false)
    assert.equal(ctlHtml.includes("应用控件配置"), false)
    assert.ok(ctlHtml.includes("X 240 · Y -120 px"))

    const txtLayer = makeTextLayer()
    const txtHtml = renderInspector({
      scene: makeBoardScene([txtLayer]),
      selectedLayer: txtLayer,
      activeTab: "style",
    })
    assert.equal(txtHtml.includes("基本属性"), false)
    assert.equal(txtHtml.includes("位置与尺寸"), false)
    assert.equal(txtHtml.includes("外观样式"), false)
    assert.ok(txtHtml.includes("文本组件"))

    const medLayer = makeMediaLayer()
    const medHtml = renderInspector({
      scene: makeBoardScene([medLayer]),
      selectedLayer: medLayer,
      activeTab: "style",
    })
    assert.equal(medHtml.includes("基本属性"), false)
    assert.equal(medHtml.includes("位置与尺寸"), false)
    assert.equal(medHtml.includes("外观样式"), false)
    // Media retains genuine shared controls (default folded tail sections verified via MediaConfigPanel prop)
    assert.ok(medHtml.includes("不透明度"))
    assert.ok(medHtml.includes("大小&amp;位置") || medHtml.includes("大小&位置"))
    assert.ok(medHtml.includes("边框设置"))
    assert.ok(medHtml.includes("背景设置"))

    // Direct MediaConfigPanel, ControlConfigPanel, TextConfigPanel SSR smoke checks
    const mediaStandalone = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(MediaConfigPanel, {
          layer: medLayer,
          disabled: false,
          onUpdateLayer: noop,
          defaultOpenSections: { basic: true, border: true, background: true },
        }),
      ),
    )
    assert.ok(mediaStandalone.includes('id="media-layer-opacity"'))
    assert.ok(mediaStandalone.includes("边框颜色"))
    assert.ok(mediaStandalone.includes("边框宽度"))
    assert.ok(mediaStandalone.includes("圆角半径"))
    assert.ok(mediaStandalone.includes("背景颜色"))
    const ctlStandalone = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ControlConfigPanel, {
          layer: { ...ctlLayer, center: [0, 0, 0] },
          disabled: false,
          onUpdateLayer: noop,
        }),
      ),
    )
    assert.ok(ctlStandalone.includes("X 0 · Y 0 px"))
    const txtStandalone = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TextConfigPanel, {
          layer: { ...txtLayer, center: [0, 0, 0] },
          disabled: false,
          onUpdateLayer: noop,
          defaultOpenSections: { basic: true, "size-position": true },
        }),
      ),
    )
    assert.ok(txtStandalone.includes("X 0 · Y 0 px"))
    const txtOffset = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TextConfigPanel, {
          layer: txtLayer,
          disabled: false,
          onUpdateLayer: noop,
          defaultOpenSections: { basic: true, "size-position": true },
        }),
      ),
    )
    assert.ok(txtOffset.includes("X 240 · Y -120 px"))

    // Integration Fix #2: no JSON.stringify remount keys in InspectorPanel.tsx
    const inspectorSrc = fs.readFileSync(
      path.resolve(process.cwd(), "backend\u200c/editor/src/components/InspectorPanel.tsx"),
      "utf8",
    )
    assert.equal(inspectorSrc.includes("${layer.id}:${JSON.stringify"), false)
  })
})
