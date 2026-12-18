import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  BoardTabs,
  DELETE_REMIND_STORAGE_KEY,
  SKIP_DELETE_CONFIRM_STORAGE_KEY,
  SOLE_SUB_BOARD_DELETE_WARNING,
  computeBoardDragReorderTarget,
  disableBoardDeleteRemind,
  shouldRemindBoardDelete,
} from "@/components/BoardTabs"
import { InspectorPanel } from "@/components/InspectorPanel"
import { LayerList } from "@/components/LayerList"
import {
  createBackboardWithSubBoardsUpdate,
  createForeboardFromActive,
  nextSubBoardName,
} from "@/components/SceneEditor"
import {
  DEFAULT_BOARD_SETTINGS,
  type BoardSettings,
  type EditableBoard,
  type EditableScene,
  type InspectorTab,
} from "@/lib/editorTypes"
import type { ProjectBoard } from "@/lib/projects"

const noop = () => {}

function makeBoardScene(): EditableScene {
  return {
    view: "board",
    background: "#1c222a",
    cuboids: [],
  }
}

function renderInspectorForRole(params: {
  boardRole: "board" | "fore" | "back"
  boardName: string
  boards?: { id: string; name: string }[]
  activeTab?: InspectorTab
  settings?: Partial<BoardSettings>
}): string {
  return renderToStaticMarkup(
    React.createElement(InspectorPanel, {
      boardId: `id-${params.boardRole}`,
      boardRole: params.boardRole,
      boardName: params.boardName,
      boards: params.boards,
      scene: makeBoardScene(),
      settings: { ...DEFAULT_BOARD_SETTINGS, ...params.settings },
      selectedLayer: null,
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

describe("Shanhaibi 1:1 Bottom Board Bar & Board Configuration Menu Parity", () => {
  it("renders 1:1 uncreated 前景(+)/背景(+) and created 前景看板/子看板1/+/背景看板 visuals matching Figure 1", () => {
    const subBoards: ProjectBoard[] = [
      { id: "sub-1", name: "子看板1", scene: { view: "board", cuboids: [] } },
    ]

    // 1. Initial uncreated 前景 (+) and 背景 (+) state
    const initialHtml = renderToStaticMarkup(
      React.createElement(BoardTabs, {
        boards: subBoards,
        activeId: "sub-1",
        activeRole: "board",
        foreboard: null,
        backboard: null,
        disabled: false,
        zoom: "fit",
        fitPercent: 21.2,
        onAdd: noop,
        onRename: noop,
        onDelete: noop,
        onMove: noop,
        onZoom: noop,
      }),
    )

    assert.ok(initialHtml.includes("bottom-container"))
    assert.ok(initialHtml.includes(">前景<"))
    assert.ok(initialHtml.includes(">背景<"))
    // Official ep-circle-plus path on uncreated 前景/背景
    assert.ok(initialHtml.includes("M352 480h320a32 32 0 1 1 0 64H352a32 32 0 0 1 0-64z"))
    // Official ep-data-board easel path on 子看板1
    assert.ok(initialHtml.includes("M322.176 960H248.32l144.64-250.56l55.424 32L322.176 960z"))
    // Exact title="子看板1" without extra "（首页）" suffix
    assert.ok(initialHtml.includes('title="子看板1"'))
    assert.equal(initialHtml.includes("（首页）"), false)
    assert.ok(initialHtml.includes('value="21.20%"'))

    // 2. Created 前景看板 + 子看板1 + + + active 背景看板 (exact Figure 1 state)
    const foreboard: ProjectBoard = {
      id: "fore",
      name: "前景看板",
      scene: { view: "board", cuboids: [], background: null },
    }
    const backboard: ProjectBoard = {
      id: "back",
      name: "背景看板",
      scene: { view: "board", cuboids: [] },
    }
    const fig1Html = renderToStaticMarkup(
      React.createElement(BoardTabs, {
        boards: subBoards,
        activeId: "sub-1",
        activeRole: "back",
        foreboard,
        backboard,
        disabled: false,
        zoom: "fit",
        fitPercent: 21.2,
        onAdd: noop,
        onRename: noop,
        onDelete: noop,
        onMove: noop,
        onZoom: noop,
      }),
    )

    assert.ok(fig1Html.includes(">前景看板<"))
    assert.ok(fig1Html.includes(">子看板1<"))
    assert.ok(fig1Html.includes(">背景看板<"))
    // Both 前景看板 and 背景看板 render the #917157 hatched square icon
    assert.ok(fig1Html.includes("text-[#917157]"))
    assert.ok(fig1Html.includes("M2.15 8.85L8.85 2.15M2.25 13.75L13.75 2.25"))
    // Active 背景看板 has 1px primary top border & primary text, and hover-only close buttons (`hidden ... group-hover/tab:flex`)
    assert.ok(fig1Html.includes("back-board have-back"))
    assert.ok(fig1Html.includes("active border-t-primary bg-popover text-primary"))
    assert.ok(fig1Html.includes("btn-remove"))
    assert.ok(fig1Html.includes("hidden"))
  })

  it("enforces 2-item sub-board context menu (重命名, 删除), sole-board warning, 426px 删除提醒 modal, and no fore/back context menu", () => {
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, "../components/BoardTabs.tsx"),
      "utf8",
    )
    assert.equal(SOLE_SUB_BOARD_DELETE_WARNING, "最少保留一个子看板")
    // Context menu is strictly 130px wide with 25px items: 重命名 & 删除
    assert.ok(src.includes("w-[130px]"))
    assert.ok(src.includes("h-[25px]"))
    assert.ok(src.includes("<span>重命名</span>"))
    assert.ok(src.includes("<span>删除</span>"))
    // Removed non-Shanhaibi invented context menu actions
    for (const removed of ["复制看板", "设为首页", "左移", "右移", "删除看板"]) {
      assert.equal(src.includes(removed), false, `BoardTabs must not include legacy item ${removed}`)
    }
    // Sole board check occurs BEFORE shouldRemindBoardDelete()
    const soleIdx = src.indexOf("if (boards.length <= 1)")
    const remindIdx = src.indexOf("if (!shouldRemindBoardDelete())")
    assert.ok(soleIdx > 0 && remindIdx > soleIdx)
    // 426px 删除提醒 dialog with 是否删除...？ + 不再提示 + 确定
    assert.ok(src.includes("w-[426px]"))
    assert.ok(src.includes("删除提醒"))
    assert.ok(src.includes("`是否删除${deleteTargetName}？`"))
    assert.ok(src.includes("不再提示"))
  })

  it("persists DELETE_REMIND in localStorage and computes drag-reorder target indices accurately", () => {
    const store = new Map<string, string>()
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v)
        },
        removeItem: (k: string) => {
          store.delete(k)
        },
      },
    }
    try {
      assert.equal(shouldRemindBoardDelete(), true)
      disableBoardDeleteRemind()
      assert.equal(store.get(DELETE_REMIND_STORAGE_KEY), "false")
      assert.equal(store.get(SKIP_DELETE_CONFIRM_STORAGE_KEY), "1")
      assert.equal(shouldRemindBoardDelete(), false)
    } finally {
      ;(globalThis as { window?: unknown }).window = prevWindow
    }

    // Drag tab 0 past tab 2 (insertIndex = 3 in 3-board list) -> target index 2
    assert.equal(computeBoardDragReorderTarget(0, 3, 3), 2)
    // Drag tab 0 onto right half of tab 1 (insertIndex = 2) -> target index 1
    assert.equal(computeBoardDragReorderTarget(0, 2, 3), 1)
    // Drag tab 2 onto left half of tab 0 (insertIndex = 0) -> target index 0
    assert.equal(computeBoardDragReorderTarget(2, 0, 3), 0)
    // Drag tab 1 onto its own left/right boundary -> stays 1
    assert.equal(computeBoardDragReorderTarget(1, 1, 3), 1)
    assert.equal(computeBoardDragReorderTarget(1, 2, 3), 1)
  })

  it("inherits active dimensions on foreboard/backboard creation and turns off sub-board background when backboard is created", () => {
    const fore = createForeboardFromActive("proj-1", { widthPx: 3840, heightPx: 2160 })
    assert.equal(fore.name, "前景看板")
    assert.equal(fore.settings?.widthPx, 3840)
    assert.equal(fore.settings?.heightPx, 2160)
    assert.equal(fore.settings?.backgroundEnabled, false)
    assert.equal(fore.settings?.backgroundFillMode, "stretch")
    assert.equal(fore.scene.background, null)

    const existingBoards: EditableBoard[] = [
      {
        id: "b1",
        name: "子看板1",
        scene: makeBoardScene(),
        settings: { ...DEFAULT_BOARD_SETTINGS, widthPx: 2560, heightPx: 1440, backgroundEnabled: true },
      },
      {
        id: "b2",
        name: "子看板2",
        scene: makeBoardScene(),
        settings: { ...DEFAULT_BOARD_SETTINGS, backgroundEnabled: true },
      },
    ]
    const { backboard, updatedBoards } = createBackboardWithSubBoardsUpdate(
      "proj-1",
      existingBoards,
      existingBoards[0].settings,
    )
    assert.equal(backboard.name, "背景看板")
    assert.equal(backboard.settings?.widthPx, 2560)
    assert.equal(backboard.settings?.heightPx, 1440)
    assert.equal(backboard.settings?.backgroundEnabled, true)
    assert.equal(backboard.settings?.backgroundFillMode, "stretch")
    assert.equal(updatedBoards[0].settings?.backgroundEnabled, false)
    assert.equal(updatedBoards[1].settings?.backgroundEnabled, false)

    assert.equal(nextSubBoardName([{ name: "子看板1" }, { name: "子看板2" }]), "子看板3")
    assert.equal(nextSubBoardName([{ name: "看板 1" }]), "看板 2")
  })

  it("differentiates InspectorPanel board settings across 子看板, 前景看板, and 背景看板 and renders easel icon in LayerList", () => {
    // 1. Sub-board with 1 board: has 填充颜色 & 子看板轮播 (disabled when only 1 sub-board)
    const subSingleHtml = renderInspectorForRole({
      boardRole: "board",
      boardName: "子看板1",
      boards: [{ id: "b1", name: "子看板1" }],
    })
    assert.ok(subSingleHtml.includes("子看板尺寸"))
    assert.ok(subSingleHtml.includes("全屏显示模式"))
    assert.ok(subSingleHtml.includes("填充颜色"))
    assert.ok(subSingleHtml.includes("尺寸未占满时填充的颜色"))
    assert.ok(subSingleHtml.includes("内部组件布局"))
    assert.ok(subSingleHtml.includes("子看板轮播"))
    assert.ok(subSingleHtml.includes("背景设置"))
    assert.ok(subSingleHtml.includes("封面设置"))
    const singleCarouselBtn = subSingleHtml.match(/<button[^>]*aria-label="启用子看板轮播"[^>]*>/)?.[0] ?? ""
    const singleCarouselMenuBtn = subSingleHtml.match(/<button[^>]*aria-label="子看板轮播菜单"[^>]*>/)?.[0] ?? ""
    assert.ok(/\sdisabled(?:=""|(?=\s|>))/.test(singleCarouselBtn), "子看板轮播 switch must be disabled when sub-board count is 1")
    assert.ok(/\sdisabled(?:=""|(?=\s|>))/.test(singleCarouselMenuBtn), "子看板轮播 ⋮ menu must be disabled when sub-board count is 1")

    // 2. Sub-board with 2 boards: 子看板轮播 switch & ⋮ menu become enabled
    const subMultiHtml = renderInspectorForRole({
      boardRole: "board",
      boardName: "子看板1",
      boards: [
        { id: "b1", name: "子看板1" },
        { id: "b2", name: "子看板2" },
      ],
    })
    const multiCarouselBtn = subMultiHtml.match(/<button[^>]*aria-label="启用子看板轮播"[^>]*>/)?.[0] ?? ""
    const multiCarouselMenuBtn = subMultiHtml.match(/<button[^>]*aria-label="子看板轮播菜单"[^>]*>/)?.[0] ?? ""
    assert.ok(multiCarouselBtn.length > 0)
    assert.equal(
      /\sdisabled(?:=""|(?=\s|>))/.test(multiCarouselBtn),
      false,
      "子看板轮播 switch must be enabled when sub-board count >= 2",
    )
    assert.equal(
      /\sdisabled(?:=""|(?=\s|>))/.test(multiCarouselMenuBtn),
      false,
      "子看板轮播 ⋮ menu must be enabled when sub-board count >= 2",
    )

    // 3. 前景看板 & 背景看板 omit 填充颜色 and 子看板轮播
    for (const [role, label] of [
      ["fore", "前景看板"],
      ["back", "背景看板"],
    ] as const) {
      const roleHtml = renderInspectorForRole({
        boardRole: role,
        boardName: label,
        boards: [
          { id: "b1", name: "子看板1" },
          { id: "b2", name: "子看板2" },
        ],
      })
      assert.ok(roleHtml.includes("子看板尺寸"))
      assert.ok(roleHtml.includes("全屏显示模式"))
      assert.ok(roleHtml.includes("内部组件布局"))
      assert.ok(roleHtml.includes("背景设置"))
      assert.ok(roleHtml.includes("封面设置"))
      assert.equal(roleHtml.includes("填充颜色"), false, `${label} must omit 填充颜色`)
      assert.equal(roleHtml.includes("子看板轮播"), false, `${label} must omit 子看板轮播`)
    }

    // 4. Code tab -> 更多 renders 名称: 看板 & 版本: 0.0.1
    const codeHtml = renderInspectorForRole({
      boardRole: "board",
      boardName: "子看板1",
      activeTab: "code",
    })
    assert.ok(codeHtml.includes("二次开发"))
    assert.ok(codeHtml.includes("未设置，请点击右上角加号添加"))
    assert.ok(codeHtml.includes(">看板<"))
    assert.ok(codeHtml.includes(">0.0.1<"))
    assert.ok(codeHtml.includes("elementUID"))

    // 5. LayerList renders ShanhaibiSubBoardIcon on board root row
    const treeHtml = renderToStaticMarkup(
      React.createElement(LayerList, {
        layers: [],
        board: true,
        boardName: "子看板1",
        onSelect: noop,
        onUpdate: noop,
        onDuplicate: noop,
        onRemove: noop,
        onMove: noop,
      }),
    )
    assert.ok(treeHtml.includes("M322.176 960H248.32l144.64-250.56"))
    assert.ok(treeHtml.includes(">子看板1<"))
  })
})
