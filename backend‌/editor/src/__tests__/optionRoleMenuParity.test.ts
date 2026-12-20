import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { InspectorPanel } from "@/components/InspectorPanel"
import { AoRegionInspector } from "@/components/inspector/AoRegionInspector"
import { ControlConfigPanel } from "@/components/inspector/ControlConfigPanel"
import { EffectNodeInspector } from "@/components/inspector/EffectNodeInspector"
import { Map3dNodeInspector } from "@/components/inspector/Map3dNodeInspector"
import { MediaConfigPanel } from "@/components/inspector/MediaConfigPanel"
import { PanelOptionRow, SHANHAIBI_TOOLTIPS } from "@/components/inspector/primitives"
import { PanoramaSkyInspector } from "@/components/inspector/PanoramaSkyInspector"
import { TextConfigPanel } from "@/components/inspector/TextConfigPanel"
import { TwinNodeInspector } from "@/components/inspector/TwinNodeInspector"
import { ProjectSettingsBody } from "@/components/modals/ProjectSettingsModal"
import { TooltipProvider } from "@/components/ui/tooltip"
import { kitPieceOptionDefinitionsFor } from "@/kits/optionSchema"
import {
  createDefaultTwinSceneSettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import {
  ShanhaibiConditionFunnelIcon,
  ShanhaibiGenDataFieldIcon,
  ShanhaibiGenPropDataSourceIcon,
  ShanhaibiMoreVerticalDotsIcon,
  ShanhaibiPropertyAnimIcon,
  ShanhaibiRemovePropDataSourceIcon,
  ShanhaibiResetRollbackIcon,
  ShanhaibiSampleCodeIcon,
  buildLuaSampleCodeSnippets,
  buildPropertyDataSourceDef,
  interpolateOptionAnimationValue,
} from "@/components/inspector/OptionRoleMenu"
import {
  DEFAULT_BOARD_SETTINGS,
  type BoardSettings,
  type EditableLayer,
  type EditableScene,
  type InspectorTab,
} from "@/lib/editorTypes"

const noop = () => {}

function makeBoardScene(cuboids: EditableLayer[] = []): EditableScene {
  return {
    view: "board",
    background: "#1c222a",
    cuboids,
  }
}

function renderBoardInspector(params: {
  activeTab?: InspectorTab
  boardName?: string
  boards?: { id: string; name: string }[]
  settings?: Partial<BoardSettings>
  selectedLayer?: EditableLayer | null
}): string {
  return renderToStaticMarkup(
    React.createElement(InspectorPanel, {
      boardId: "sub-board-1",
      boardRole: "board",
      boardName: params.boardName ?? "子看板1",
      boards: params.boards ?? [
        { id: "sub-board-1", name: "子看板1" },
        { id: "sub-board-2", name: "子看板2" },
      ],
      scene: makeBoardScene(params.selectedLayer ? [params.selectedLayer] : []),
      settings: { ...DEFAULT_BOARD_SETTINGS, ...params.settings },
      selectedLayer: params.selectedLayer ?? null,
      activeTab: params.activeTab ?? "style",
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

describe("Shanhaibi 1:1 Inspector Option 3-Dot Menu & 6 Role Features Parity", () => {
  it("places hidden-by-default hover 3-dot trigger inside label column (before input control) across all board rows with zero duplicates and supports 是否使用点九", () => {
    const html = renderBoardInspector({
      settings: {
        carouselEnabled: true,
        backgroundEnabled: true,
        backgroundFillMode: "stretch",
        backgroundNinePatchEnabled: true,
      },
    })

    // Official Shanhaibi 3-dot vertical SVG path (`ep-more-filled` rotated 90°)
    assert.ok(
      html.includes("M176 416a112 112 0 1 1 0 224a112 112 0 0 1 0-224zm336 0"),
      "must render Shanhaibi official 3-dot vertical icon",
    )

    const expectedExpandedRowLabels = [
      "子看板尺寸",
      "全屏显示模式",
      "填充颜色",
      "内部组件布局",
      "轮播动画",
      "动画持续时间",
      "页面停留时间",
      "背景颜色",
      "背景图/视频",
      "填充方式",
      "是否使用点九",
      "点九设置",
      "背景模糊",
      "音频文件",
      "音量",
    ]

    for (const label of expectedExpandedRowLabels) {
      const ariaAttr = `aria-label="${label}扩展设置"`
      const occurrences = html.split(ariaAttr).length - 1
      assert.equal(
        occurrences,
        1,
        `Row "${label}" must render exactly 1 3-dot trigger (${ariaAttr}), found ${occurrences}`,
      )
    }

    // Verify 3-dot button on 子看板尺寸 sits BEFORE #board-width-px input (label column right edge, NOT far right)
    const sizeMenuIdx = html.indexOf('aria-label="子看板尺寸扩展设置"')
    const widthInputIdx = html.indexOf('id="board-width-px"')
    assert.ok(sizeMenuIdx > 0 && widthInputIdx > 0)
    assert.ok(
      sizeMenuIdx < widthInputIdx,
      "子看板尺寸 3-dot trigger must appear inside the label column before the width/height inputs",
    )

    // Default hidden, hover visible classes on .btn-menu
    const sizeBtnTag = html.match(/<button[^>]*aria-label="子看板尺寸扩展设置"[^>]*>/)?.[0] ?? ""
    assert.ok(sizeBtnTag.includes("btn-menu"))
    assert.ok(sizeBtnTag.includes("hidden"))
    assert.ok(sizeBtnTag.includes("group-hover/field:flex"))
    assert.ok(sizeBtnTag.includes("data-[state=open]:flex"))

    // When backgroundFillMode is "tile", 是否使用点九 & 点九设置 must not render
    const tileHtml = renderBoardInspector({
      settings: {
        backgroundEnabled: true,
        backgroundFillMode: "tile",
        backgroundNinePatchEnabled: true,
      },
    })
    assert.equal(tileHtml.includes("是否使用点九"), false)
    assert.equal(tileHtml.includes("点九设置"), false)
  })

  it("renders all 6 official Shanhaibi menu SVG icons 1:1", () => {
    const iconsHtml = renderToStaticMarkup(
      React.createElement(
        "div",
        null,
        React.createElement(ShanhaibiMoreVerticalDotsIcon),
        React.createElement(ShanhaibiConditionFunnelIcon),
        React.createElement(ShanhaibiSampleCodeIcon),
        React.createElement(ShanhaibiPropertyAnimIcon),
        React.createElement(ShanhaibiGenPropDataSourceIcon),
        React.createElement(ShanhaibiRemovePropDataSourceIcon),
        React.createElement(ShanhaibiGenDataFieldIcon),
        React.createElement(ShanhaibiResetRollbackIcon),
      ),
    )

    assert.ok(iconsHtml.includes("M14 20.5h-4a.76.76 0 0 1-.75-.75V12L3.9 4.69"))
    assert.ok(iconsHtml.includes("M9.53 6.47a.75.75 0 0 0-1.06 0l-5 5"))
    assert.ok(iconsHtml.includes("M9 22q-1.45 0-2.725-.55t-2.225-1.5"))
    assert.ok(iconsHtml.includes("M20.1015 3.62639C20.492 3.23586"))
    assert.ok(iconsHtml.includes("M7.83464 3.3335C6.54597 3.3335"))
    assert.ok(iconsHtml.includes("M19.48 4.54A19.17 19.17 0 0 0 12 2.75"))
    assert.ok(iconsHtml.includes("M793 242H366v-74c0-6.7-7.7-10.4-12.9-6.3"))
  })

  it("generates 1:1 Lua 5.4 调用代码示例 snippets for get_option, set_option, and option-changed", () => {
    const snippets = buildLuaSampleCodeSnippets(["size"], [1920, 1080], ["sub-board-1"])

    assert.equal(
      snippets.getOptionCode,
      'local value = self.element:get_option(\n    { "size" }\n)',
    )
    assert.equal(
      snippets.setOptionCode,
      'self.element:set_option(\n    { "size" },\n    { 1920, 1080 }\n)',
    )
    assert.ok(snippets.postMessageCode.includes('-- 目标组件 UID: sub-board-1'))
    assert.ok(snippets.postMessageCode.includes('self.element:get_option({ "size" })'))
    assert.ok(snippets.postMessageCode.includes('self.element:add_event_listener("option-changed"'))
    assert.ok(
      snippets.postMessageCode.indexOf('self.element:get_option({ "size" })') <
        snippets.postMessageCode.indexOf('self.element:add_event_listener("option-changed"'),
      "option-changed snippet must arm observation with get_option before registering listener",
    )
    assert.ok(snippets.postMessageCode.includes('Paths.equals(ev.path, { "size" })'))
  })

  it("builds 1:1 property DataSourceDef and renders .has-diy-connection emerald-green row highlight", () => {
    const ds = buildPropertyDataSourceDef({
      dataSourceId: "prop-ds-sub-board-1-size",
      ownerName: "子看板1",
      label: "子看板尺寸",
      currentValue: [1920, 1080],
      vectorFieldNames: ["width", "height"],
    })

    assert.equal(ds.name, "子看板1-子看板尺寸")
    assert.deepEqual(ds.tables?.[0]?.rows, [{ width: 1920, height: 1080 }])
    assert.deepEqual(ds.tables?.[0]?.columns, ["width", "height"])

    const htmlWithDiy = renderBoardInspector({
      settings: {
        optionRoleMeta: {
          diyConnections: {
            size: {
              dataSourceId: ds.id,
              name: ds.name,
              label: "子看板尺寸",
            },
          },
        },
      },
    })
    assert.ok(htmlWithDiy.includes("has-diy-connection"))
    assert.ok(htmlWithDiy.includes("#34d399"))
  })

  it("renders 请设置数据字段 blur mask on 样式 tab and 动态数据字段 -> 字段设置 section on 数据 tab", () => {
    const relatedMeta = {
      relatedFields: {
        size: {
          key: "size",
          label: "子看板尺寸",
        },
      },
    }

    const styleHtml = renderBoardInspector({
      activeTab: "style",
      settings: { optionRoleMeta: relatedMeta },
    })
    assert.ok(styleHtml.includes("menu-callback-tips"))
    assert.ok(styleHtml.includes("请设置数据字段"))
    assert.ok(styleHtml.includes("blur-[2px]"))

    const dataHtml = renderBoardInspector({
      activeTab: "data",
      settings: { optionRoleMeta: relatedMeta },
    })
    assert.ok(dataHtml.includes("动态数据字段"))
    assert.ok(dataHtml.includes("字段设置 - 子看板尺寸"))
    assert.ok(dataHtml.includes("拖入数据字段"))
    // 动态数据字段 must appear ABOVE 看板公共数据
    assert.ok(dataHtml.indexOf("动态数据字段") < dataHtml.indexOf("看板公共数据"))
  })

  it("renders 已设置条件样式 controlled mask and interpolates scalar & vector 属性动画 values", () => {
    const condHtml = renderBoardInspector({
      activeTab: "style",
      settings: {
        optionRoleMeta: {
          conditionStyles: {
            size: {
              branches: [{ id: "br-1", conditionId: "cond-1", value: [2560, 1440] }],
              fallbackValue: [1920, 1080],
            },
          },
        },
      },
    })
    assert.ok(condHtml.includes("已设置条件样式"))

    assert.equal(interpolateOptionAnimationValue(0, 100, 0.5), 50)
    assert.deepEqual(
      interpolateOptionAnimationValue([1920, 1080], [3840, 2160], 0.5),
      [2880, 1620],
    )
  })

  it("keeps fixed Shanhaibi 100px label column with non-overlapping 3-dot gutter across PropertyRow, ColorPickerRow, PanelOptionRow, and PanoramaSkyInspector", () => {
    const whaleLayer: EditableLayer = {
      id: "whale-layer-1",
      name: "鲸孪生-3D空场景",
      category: "3d",
      presetId: "3d-whaletwin",
      center: [0, 0, 0],
      size: [19.2, 0.2, 10.8],
      color: [0.11, 0.13, 0.16],
      opacity: 1,
      widgetConfig: {
        mouseThrough: false,
        shouldLoad: true,
      },
    }

    const layerHtml = renderBoardInspector({
      selectedLayer: whaleLayer,
    })

    // Every basic WhaleTwin PropertyRow label container must use fixed Shanhaibi width + flex-none + pr-5 hover gutter
    for (const label of ["不透明度", "鼠标穿透", "是否加载", "组件旋转", "边框宽度", "圆角半径"]) {
      const labelBlockMatch = layerHtml.match(
        new RegExp(`<div class="([^"]*option-group-label[^"]*)">[^]*?${label}[^]*?aria-label="${label}扩展设置"`),
      )
      assert.ok(labelBlockMatch, `Expected fixed option-group-label block for "${label}"`)
      const cls = labelBlockMatch[1] ?? ""
      assert.ok(
        cls.includes("w-[var(--panel-label-w,100px)]") && cls.includes("flex-none"),
        `Row "${label}" label container must have fixed width & flex-none to prevent control shift on hover: ${cls}`,
      )
      assert.ok(
        cls.includes("group-hover/field:pr-5"),
        `Row "${label}" must reserve pr-5 (20px > 18px trigger footprint) on hover to prevent text overlap: ${cls}`,
      )
    }

    // PanelOptionRow (including wideLabel) must keep fixed label width & never use !w-auto
    const panelRowHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(
          PanelOptionRow,
          {
            label: "鼠标穿透",
            htmlFor: "panel-mouse",
            wideLabel: true,
          } as React.ComponentProps<typeof PanelOptionRow>,
          React.createElement("input", { id: "panel-mouse" }),
        ),
      ),
    )
    assert.ok(panelRowHtml.includes("!w-[108px]"))
    assert.equal(panelRowHtml.includes("!w-auto"), false)
    assert.ok(panelRowHtml.includes("group-hover/field:pr-5"))
    assert.ok(panelRowHtml.includes("block min-w-0 truncate"))

    // PanoramaSkyInspector must render exactly 1 3-dot trigger per row (zero legacy duplicates)
    const panoHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PanoramaSkyInspector, {
          node: {
            id: "pano-1",
            name: "晴空",
            kind: "panorama",
            visible: true,
            selectable: true,
            position: [0, 0, 0],
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            props: {
              enable: true,
              "panorama-texture-type": "single",
              "panorama-type-video": "image",
              "panorama-color": "#ffffffff",
              "panorama-texture-intensity": 1,
            },
          },
          cameras: [],
          mainCameraId: "cam-main",
          defaultOtherOpen: true,
          onPatchNode: noop,
        }),
      ),
    )
    for (const label of ["是否显示", "环境贴图类型", "贴图类型", "环境贴图", "环境颜色", "环境贴图强度", "跟随相机", "允许点击"]) {
      const ariaAttr = `aria-label="${label}扩展设置"`
      const occurrences = panoHtml.split(ariaAttr).length - 1
      assert.equal(occurrences, 1, `PanoramaSkyInspector row "${label}" must have exactly 1 3-dot menu, found ${occurrences}`)
    }

    // TwinNodeInspector (scene root & mesh node) must render fixed 100px PropertyRow labels + 3-dot triggers
    const baseTwinDoc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: createDefaultTwinSceneSettings(),
      nodes: [],
      materials: [],
      cameras: [],
      cuboids: [],
    }
    const meshNode: TwinSceneNode = {
      id: "node-box-1",
      name: "测试立方体",
      kind: "primitive",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {},
    }
    const twinDocWithMesh: TwinSceneDocument = { ...baseTwinDoc, nodes: [meshNode] }

    const twinSceneHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: twinDocWithMesh,
          selectedTarget: { kind: "scene" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(twinSceneHtml.includes('aria-label="显示小坐标扩展设置"'))

    const twinMeshHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: twinDocWithMesh,
          selectedTarget: { kind: "node", id: meshNode.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    for (const label of ["组件名称", "显示组件", "锁定组件", "中心坐标（m）", "旋转角度", "绑定材质", "不透明度"]) {
      assert.ok(
        twinMeshHtml.includes(`aria-label="${label}扩展设置"`),
        `TwinNodeInspector must expose unified 3-dot trigger for "${label}"`,
      )
    }

    // Map3dNodeInspector must render fixed 100px PropertyRow labels + 3-dot triggers
    const mapRootNode: TwinSceneNode = {
      id: "map3d-root-1",
      name: "中国地图",
      kind: "gltfModel",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: { isMap3d: true, map3dRole: "root" },
    }
    const mapHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(Map3dNodeInspector, {
          scene: { ...baseTwinDoc, nodes: [mapRootNode] },
          node: mapRootNode,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    for (const label of ["使用独立原点", "是否显示", "仅在夜晚显示", "跟随路径旋转", "是否可选中", "接受贴花", "位置", "旋转", "缩放"]) {
      assert.ok(
        mapHtml.includes(`aria-label="${label}扩展设置"`),
        `Map3dNodeInspector must expose unified 3-dot trigger for "${label}"`,
      )
    }
    assert.ok(mapHtml.includes("w-[var(--panel-label-w,100px)]"))
    assert.ok(mapHtml.includes("group-hover/field:pr-5"))
  })

  it("matches Shanhaibi 1:1 question-mark (.tip-icon) SVG, official board tooltip copy/count, and section header placement", () => {
    const boardHtml = renderBoardInspector({
      settings: {
        carouselEnabled: true,
        backgroundEnabled: true,
      },
    })

    // Official Shanhaibi ant-design-question-circle-outlined SVG path
    assert.ok(
      boardHtml.includes("M512 64C264.6 64 64 264.6 64 512s200.6 448 448 448"),
      "must render Shanhaibi official question-circle SVG",
    )

    // Exactly the 3 official board tooltips on 子看板1 样式 tab
    const expectedBoardTips = [
      "尺寸未占满时填充的颜色",
      "开启后子看板自动进行循环播放，每一个参与轮播的子看板都要开启设置",
      "当切换到此看板时，会循环播放此看板设置的背景音乐",
    ]
    for (const tip of expectedBoardTips) {
      assert.ok(boardHtml.includes(`aria-label="${tip}"`), `Missing official board tooltip: ${tip}`)
    }
    const tipIconCount = boardHtml.split("tip-icon ").length - 1
    assert.equal(tipIconCount, 3, `Expected exactly 3 .tip-icon markers on expanded board style panel, got ${tipIconCount}`)

    // 子看板轮播 '?' must appear immediately after its title and BEFORE its switch control
    const carouselTitleIdx = boardHtml.indexOf(">子看板轮播<")
    const carouselTipIdx = boardHtml.indexOf('aria-label="开启后子看板自动进行循环播放，每一个参与轮播的子看板都要开启设置"')
    const carouselSwitchIdx = boardHtml.indexOf('aria-label="启用子看板轮播"')
    assert.ok(carouselTitleIdx > 0 && carouselTipIdx > carouselTitleIdx && carouselTipIdx < carouselSwitchIdx)
  })

  it("syncs verbatim official Shanhaibi tooltips across widget no-events, widget cover, and Data tab selection transfer", () => {
    assert.equal(
      SHANHAIBI_TOOLTIPS.widgetNoEvents,
      "开启后鼠标可以直接操作内部子组件或被该组件挡住的组件，但是编辑时当前组件只能通过左侧图层进行选中",
    )
    assert.equal(SHANHAIBI_TOOLTIPS.widgetCover, "打包组件时使用该图片作为封面")
    assert.equal(
      SHANHAIBI_TOOLTIPS.elementDataSelectionOut,
      "传递字段：优先传递联动字段（如有），否则传递组件使用的数据字段",
    )
    assert.equal(
      SHANHAIBI_TOOLTIPS.elementDataSelectionIn,
      "接收传递必须使用数据字段或联动字段，优先将传递字段与联动字段对比（如有），否则对比组件使用的数据字段",
    )

    // 1. WhaleTwin widget style tab: 鼠标穿透 + 组件封面
    const whaleTwinLayer: EditableLayer = {
      id: "layer-twin-tip-check",
      name: "鲸孪生-3D空场景",
      category: "3d",
      presetId: "3d-whaletwin",
      center: [0, 0, 0],
      size: [19.2, 0.2, 10.8],
      color: [0.1, 0.1, 0.1],
      opacity: 1,
      widgetConfig: {},
    }
    const twinStyleHtml = renderBoardInspector({ selectedLayer: whaleTwinLayer, activeTab: "style" })
    assert.ok(twinStyleHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.widgetNoEvents}"`))
    assert.ok(twinStyleHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.widgetCover}"`))

    // 2. 2D Control layer Data tab: 传递给其他组件 + 接收其他组件传递 (no 3-dot trigger in Data tab)
    const controlLayer: EditableLayer = {
      id: "layer-control-tip-check",
      name: "下拉菜单",
      category: "control",
      presetId: "control-dropdown",
      center: [0, 0, 0],
      size: [2, 1, 0.6],
      color: [0.2, 0.2, 0.2],
      control: {
        kind: "dropdown",
        label: "下拉菜单",
        value: "a",
        unit: "",
        placeholder: "",
        emptyTip: "",
        active: 0,
        checked: false,
        min: 0,
        max: 100,
        step: 1,
        number: 0,
        startAt: 0,
        url: "",
        accept: "",
        multiple: false,
        background: "#1e293b",
        items: [],
        visible: true,
      },
      widgetConfig: {},
    }
    const controlDataHtml = renderBoardInspector({ selectedLayer: controlLayer, activeTab: "data" })
    assert.ok(controlDataHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.elementDataSelectionOut}"`))
    assert.ok(controlDataHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.elementDataSelectionIn}"`))
    assert.equal(controlDataHtml.includes("option-role-trigger"), false)

    // 3. ControlConfigPanel, TextConfigPanel, MediaConfigPanel: official 鼠标穿透 + 组件封面 tooltips
    const controlStyleHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ControlConfigPanel, {
          layer: controlLayer,
          disabled: false,
          onUpdateLayer: noop,
        }),
      ),
    )
    assert.ok(controlStyleHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.widgetNoEvents}"`))

    const textLayer: EditableLayer = {
      id: "layer-text-tip-check",
      name: "单行文本",
      category: "text",
      presetId: "text-single",
      center: [0, 0, 0],
      size: [4, 1, 1],
      color: [1, 1, 1],
      widgetConfig: { content: "测试" },
    }
    const textStyleHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TextConfigPanel, {
          layer: textLayer,
          disabled: false,
          onUpdateLayer: noop,
          defaultOpenSections: { basic: true, cover: true },
        }),
      ),
    )
    assert.ok(textStyleHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.widgetNoEvents}"`))
    assert.ok(textStyleHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.widgetCover}"`))

    const mediaLayer: EditableLayer = {
      id: "layer-media-tip-check",
      name: "图片",
      category: "media",
      presetId: "media-image",
      center: [0, 0, 0],
      size: [4, 1, 3],
      color: [1, 1, 1],
      media: { kind: "image", srcs: [] },
    }
    const mediaStyleHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(MediaConfigPanel, {
          layer: mediaLayer,
          disabled: false,
          onUpdateLayer: noop,
        }),
      ),
    )
    assert.ok(mediaStyleHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.widgetNoEvents}"`))
    assert.ok(mediaStyleHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.widgetCover}"`))
  })

  it("syncs all official Shanhaibi 3D city-builder & ProjectSettings tooltips across piece schemas and 3D inspectors", () => {
    // 1. Verify 3D piece schemas carry verbatim official Shanhaibi tooltips
    const expectPieceTip = (pieceType: string, key: string, expected: string) => {
      const def = kitPieceOptionDefinitionsFor(pieceType).find((d) => d.key === key)
      assert.ok(def, `Missing option "${key}" in piece schema "${pieceType}"`)
      assert.equal(def.tooltip, expected, `Tooltip mismatch for ${pieceType}.${key}`)
    }
    expectPieceTip("scene", "compass-needle-image", SHANHAIBI_TOOLTIPS.sceneCompassNeedleImage)
    expectPieceTip("scene", "fast3d-cache-bytes", SHANHAIBI_TOOLTIPS.fast3dCacheBytes)
    expectPieceTip("scene", "output-reference", SHANHAIBI_TOOLTIPS.sceneOutputReference)
    expectPieceTip("scene", "output-ratio", SHANHAIBI_TOOLTIPS.sceneOutputRatio)
    expectPieceTip("scene", "PrePass-position-type", SHANHAIBI_TOOLTIPS.scenePositionPrecision)
    expectPieceTip("scene", "PrePass-color-type", SHANHAIBI_TOOLTIPS.sceneColorPrecision)
    expectPieceTip("scene", "PrePass-depth-type", SHANHAIBI_TOOLTIPS.sceneDepthPrecision)
    expectPieceTip("scene", "hue", SHANHAIBI_TOOLTIPS.sceneHue)
    expectPieceTip("scene", "bloom", SHANHAIBI_TOOLTIPS.sceneBloom)
    expectPieceTip("scene", "glow", SHANHAIBI_TOOLTIPS.sceneGlow)
    expectPieceTip("scene", "SSR-strength", SHANHAIBI_TOOLTIPS.sceneSsrStrength)
    expectPieceTip("scene", "SSR-reflection-energy-attenuation", SHANHAIBI_TOOLTIPS.sceneSsrEnergyAttenuation)
    expectPieceTip("scene", "depth-of-field-factor", SHANHAIBI_TOOLTIPS.sceneDepthOfFieldFactor)
    expectPieceTip("scene", "disable-pre-pass-renderer", SHANHAIBI_TOOLTIPS.sceneDisablePrePassRenderer)
    expectPieceTip("scene", "shader-warmup-file", SHANHAIBI_TOOLTIPS.sceneShaderWarmupFile)
    expectPieceTip("pbr-material", "separate-culling-pass", SHANHAIBI_TOOLTIPS.materialSeparateCullingPass)
    expectPieceTip("pbr-material", "force-depth-write-when-reflect", SHANHAIBI_TOOLTIPS.materialForceDepthWriteWhenReflect)
    expectPieceTip("sky", "sun-shadow-frustumSize", SHANHAIBI_TOOLTIPS.skySunShadowFrustumSize)
    expectPieceTip("sky", "sun-shadow-lambda", SHANHAIBI_TOOLTIPS.skySunShadowLambda)
    expectPieceTip("sky", "contact-shadow-enable", SHANHAIBI_TOOLTIPS.skyContactShadow)
    expectPieceTip("sky", "contact-shadow-darkness", SHANHAIBI_TOOLTIPS.skyContactShadowDarkness)
    expectPieceTip("sky", "contact-shadow-step-count", SHANHAIBI_TOOLTIPS.skyContactShadowStepCount)
    expectPieceTip("sky", "contact-shadow-ray-length", SHANHAIBI_TOOLTIPS.skyContactShadowRayLength)
    expectPieceTip("arc-rotate-camera", "z-distance", SHANHAIBI_TOOLTIPS.cameraZDistance)
    expectPieceTip("arc-rotate-camera", "perspective-radius", SHANHAIBI_TOOLTIPS.cameraPerspectiveRadius)
    expectPieceTip("mesh", "dynamic", SHANHAIBI_TOOLTIPS.physicsDynamic)
    expectPieceTip("mesh", "disable-sync", SHANHAIBI_TOOLTIPS.physicsDisableSync)
    expectPieceTip("mesh", "face-camera-y", SHANHAIBI_TOOLTIPS.transformFaceCameraY)
    expectPieceTip("flyline-manager", "albedo-texture-uv-normalize", SHANHAIBI_TOOLTIPS.materialUvNormalize)
    expectPieceTip("marker-manager-v2", "children-adaptive-scale", SHANHAIBI_TOOLTIPS.markerAdaptiveScale)
    expectPieceTip("marker-manager-v2", "position-tween", SHANHAIBI_TOOLTIPS.markerPositionTween)
    expectPieceTip("marker-manager-v2", "mark-panel-uid", SHANHAIBI_TOOLTIPS.markerMarkPanelUid)
    expectPieceTip("marker-manager-v2", "mark-key", SHANHAIBI_TOOLTIPS.markerMarkKey)
    expectPieceTip("tiles3d", "maximumScreenSpaceError", SHANHAIBI_TOOLTIPS.gis3dtilesMaxScreenSpaceError)
    expectPieceTip("tiles3d", "skipLevelOfDetail", SHANHAIBI_TOOLTIPS.gis3dtilesSkipLevelOfDetail)

    // 2. TwinNodeInspector Scene (renders bloom/glow header tips & no stray custom bg tip)
    const twinDoc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: createDefaultTwinSceneSettings(),
      cameras: [],
      materials: [],
      nodes: [],
      cuboids: [],
    }
    const sceneHtml = renderToStaticMarkup(
      React.createElement(TwinNodeInspector, {
        scene: twinDoc,
        selectedTarget: { kind: "scene" },
        selectedLayer: null,
        onSelectTarget: noop,
        onUpdateScene: noop,
      }),
    )
    assert.ok(sceneHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.sceneBloom}"`))
    assert.ok(sceneHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.sceneGlow}"`))
    assert.equal(sceneHtml.includes("设置三维空间默认背景颜色"), false)

    // 3. AoRegionInspector, EffectNodeInspector, ProjectSettingsBody (standalone SSR without outer TooltipProvider)
    const aoNode: TwinSceneNode = {
      id: "ao-1",
      name: "AO 区域",
      kind: "transformGroup",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [10, 10, 10],
      props: { kitPieceType: "ao-region", precision: 0.1 },
    }
    const aoHtml = renderToStaticMarkup(
      React.createElement(AoRegionInspector, {
        node: aoNode,
        onPatchNode: noop,
      }),
    )
    assert.ok(aoHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.aoPrecision}"`))

    const walkNode: TwinSceneNode = {
      id: "walk-1",
      name: "路径动画",
      kind: "pathAnimation",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: { kitPieceType: "walk-animation", enableAnimationBlending: true },
    }
    const walkHtml = renderToStaticMarkup(
      React.createElement(EffectNodeInspector, {
        node: walkNode,
        allNodes: [walkNode],
        onPatchNode: noop,
      }),
    )
    assert.ok(walkHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.walkAnimEnableBlending}"`))
    assert.ok(walkHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.walkAnimSwitchWalkSpeed}"`))
    assert.ok(walkHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.walkAnimSwitchRunSpeed}"`))
    assert.equal(walkHtml.includes('aria-label="历史轨迹动画"'), false)

    const boomNode: TwinSceneNode = {
      id: "boom-1",
      name: "爆炸动画",
      kind: "explodeAnimation",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {},
    }
    const boomHtml = renderToStaticMarkup(
      React.createElement(EffectNodeInspector, {
        node: boomNode,
        allNodes: [boomNode],
        onPatchNode: noop,
      }),
    )
    assert.ok(boomHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.boomDistanceFactor}"`))

    const settingsHtml = renderToStaticMarkup(
      React.createElement(ProjectSettingsBody, {
        onOpenChange: noop,
        projectName: "测试",
        boardCount: 1,
        boards: [{ id: "b1", name: "主看板" }],
        settings: {},
        defaultTab: "other",
        onSaveSettings: noop,
      }),
    )
    assert.ok(settingsHtml.includes(`aria-label="${SHANHAIBI_TOOLTIPS.projectRequestConcurrency}"`))
  })
})
