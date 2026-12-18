import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"
import { ChartSnapshot, ChartTheme } from "@/charts/protocol/chart"
import { encodeChartSnapshot } from "@/charts/wire"
import {
  ComponentRail,
  computeCategoryCounts,
  filterComponentPresets,
} from "@/components/ComponentRail"
import { scanProjectAssets } from "@/components/modals/AssetCheckModal"
import { EDITOR_SHORTCUT_GROUPS, EDITOR_SHORTCUTS } from "@/components/modals/ShortcutsModal"
import { computeSnap } from "@/lib/canvasGuides"
import { matchEditorShortcut } from "@/lib/editorShortcuts"
import {
  cloneLayersForPaste,
  computeSelectAllIds,
  groupSelectedLayers,
  readPersistedClipboard,
  resolveCanvasGroupSelection,
  ungroupSelectedLayers,
  writePersistedClipboard,
} from "@/lib/layerGroups"
import {
  CHART_PRESETS,
  COMPONENT_PRESETS,
  DEFAULT_BOARD_SETTINGS,
  LIGHT_CHART_SUBCATEGORIES,
  computeAlignedCenters,
  computeDistributedCenters,
  type EditableBoard,
} from "@/lib/editorTypes"
import {
  DARK_ONLY_CHART_LABELS,
  applyThemeToChartConfig,
  chartCatalog,
  chartCategoriesForTheme,
  chartPaletteNode,
} from "@/vendor/data-wind/data/chartCatalog"

const EXPECTED_CATEGORY_COUNTS: Record<string, { dark: number; light: number }> = {
  "柱状图": { dark: 17, light: 10 },
  "条形图": { dark: 9, light: 5 },
  "折线图": { dark: 6, light: 6 },
  "面积图": { dark: 9, light: 9 },
  "双轴图": { dark: 3, light: 3 },
  "百分比图": { dark: 1, light: 1 },
  "雷达图": { dark: 1, light: 1 },
  "饼图": { dark: 4, light: 4 },
  "散点图": { dark: 4, light: 4 },
  "仪表盘": { dark: 1, light: 1 },
  "水球图": { dark: 1, light: 1 },
  "漏斗图": { dark: 3, light: 2 },
  "热力图": { dark: 2, light: 1 },
  "色块图": { dark: 4, light: 3 },
  "3D图表": { dark: 6, light: 6 },
  "其他": { dark: 14, light: 7 },
}

describe("M3 Chart Catalog 16 Categories & Dark/Light Parity", () => {
  it("contains exactly 85 Dark charts and 64 Light charts across 16 categories", () => {
    assert.equal(chartCatalog.length, 85)
    const lightEntries = chartCatalog.filter((entry) => !entry.darkOnly)
    const darkOnlyEntries = chartCatalog.filter((entry) => entry.darkOnly === true)
    assert.equal(lightEntries.length, 64)
    assert.equal(darkOnlyEntries.length, 21)
    assert.equal(DARK_ONLY_CHART_LABELS.size, 21)

    for (const [category, expected] of Object.entries(EXPECTED_CATEGORY_COUNTS)) {
      const darkCount = chartCatalog.filter((entry) => entry.category === category).length
      const lightCount = lightEntries.filter((entry) => entry.category === category).length
      assert.equal(darkCount, expected.dark, `Dark count mismatch for ${category}`)
      assert.equal(lightCount, expected.light, `Light count mismatch for ${category}`)
    }
  })

  it("places 条形图 before 柱状图 in Light mode sub-categories", () => {
    const darkOrder = chartCategoriesForTheme("dark")
    const lightOrder = chartCategoriesForTheme("light")
    assert.equal(darkOrder[1], "柱状图")
    assert.equal(darkOrder[2], "条形图")
    assert.equal(lightOrder[1], "条形图")
    assert.equal(lightOrder[2], "柱状图")
    assert.equal(LIGHT_CHART_SUBCATEGORIES[0], "条形图")
    assert.equal(LIGHT_CHART_SUBCATEGORIES[1], "柱状图")
  })

  it("exposes all 85 Dark / 64 Light CHART_PRESETS with zero plan locks", () => {
    assert.equal(CHART_PRESETS.length, 85)
    const lightCharts = CHART_PRESETS.filter((p) => p.themes?.includes("light"))
    const darkCharts = CHART_PRESETS.filter((p) => p.themes?.includes("dark"))
    assert.equal(darkCharts.length, 85)
    assert.equal(lightCharts.length, 64)
    for (const preset of CHART_PRESETS) {
      assert.ok(preset.themes?.includes("asset"))
      assert.ok(preset.chartEntry)
    }
    const threeDCharts = CHART_PRESETS.filter((p) => p.subCategory === "3D图表")
    assert.equal(threeDCharts.length, 6)
    assert.ok(threeDCharts.every((p) => p.themes?.includes("light") && p.themes?.includes("dark")))
  })
})

describe("M3 Chart Theme Overrides & Wire Encoding", () => {
  it("applies light theme overrides in chartPaletteNode and encodes DTCH bytes", () => {
    const darkNode = chartPaletteNode(chartCatalog[0])
    assert.equal(darkNode.data?.theme, "dark")
    assert.equal((darkNode.data?.chart as Record<string, unknown>)?.theme, "dark")

    const lightEntries = chartCatalog.filter((entry) => !entry.darkOnly)
    for (const entry of lightEntries) {
      const node = chartPaletteNode(entry, "light")
      const chart = node.data?.chart as Record<string, unknown>
      assert.equal(node.data?.theme, "light", `Missing node.data.theme=light for ${entry.label}`)
      assert.equal(chart?.theme, "light", `Missing chart.theme=light for ${entry.label}`)
      assert.equal(chart.tooltipBackground, "#fffffff5")
      assert.equal(chart.tooltipTextColor, "#1f2937")
      assert.equal(chart.gridColorY, "#e2e8f0")

      const bytes = encodeChartSnapshot({
        id: `test-${entry.thumbnail ?? entry.kind}`,
        name: entry.label,
        color: node.color ?? "#1087e4",
        chart: { kind: entry.kind, data: node.data ?? {} },
      })
      assert.ok(bytes instanceof Uint8Array && bytes.length > 16, `Empty DTCH bytes for ${entry.label}`)
    }
  })

  it("preserves inside label contrast while updating outside label ink in applyThemeToChartConfig", () => {
    const inside = applyThemeToChartConfig(
      { labelPosition: "inside", labelColor: "#ffffff", axisColor: "#a9b1c9" },
      "light",
    )
    assert.equal(inside.labelColor, "#ffffff")
    assert.equal(inside.axisColor, "#4b5563")

    const outside = applyThemeToChartConfig(
      { labelPosition: "top", labelColor: "#a9b1c9", pieBorderColor: "#1c3046" },
      "light",
    )
    assert.equal(outside.labelColor, "#374151")
    assert.equal(outside.pieBorderColor, "#ffffff")
  })

  it("prevents dark/pale color leaks across all 64 Light charts in unpacked DTCH snapshots", () => {
    const forbiddenPackedColors = new Set([
      0xa9b1c9ff, // #a9b1c9
      0xbec5daff, // #bec5da
      0x444854ff, // #444854
      0x16181ccd, // #16181ccd
      0xe7f7ffff, // #e7f7ff
    ])
    const lightEntries = chartCatalog.filter((entry) => !entry.darkOnly)
    assert.equal(lightEntries.length, 64)

    for (const entry of lightEntries) {
      const node = chartPaletteNode(entry, "light")
      const bytes = encodeChartSnapshot({
        id: `light-leak-${entry.thumbnail ?? entry.kind}`,
        name: entry.label,
        color: node.color ?? "#1087e4",
        chart: { kind: entry.kind, data: node.data ?? {} },
      })
      const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).unpack()
      assert.equal(snap.style?.theme, ChartTheme.Light, `Expected Light theme for ${entry.label}`)

      const serialized = JSON.stringify(snap, (_k, v) =>
        typeof v === "number" && v > 0xffffff ? `0x${(v >>> 0).toString(16).padStart(8, "0")}` : v,
      )
      for (const forbidden of forbiddenPackedColors) {
        const hex = `0x${(forbidden >>> 0).toString(16).padStart(8, "0")}`
        assert.ok(
          !serialized.toLowerCase().includes(hex),
          `Leaked dark/pale color ${hex} in unpacked DTCH for ${entry.label}`,
        )
      }
    }

    const inspectLightChart = (label: string) => {
      const entry = lightEntries.find((e) => e.label === label)
      assert.ok(entry, `Missing Light chart entry: ${label}`)
      const node = chartPaletteNode(entry, "light")
      const chart = node.data?.chart as Record<string, unknown>
      const bytes = encodeChartSnapshot({
        id: `inspect-${label}`,
        name: label,
        color: node.color ?? "#1087e4",
        chart: { kind: entry.kind, data: node.data ?? {} },
      })
      const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes)).unpack()
      return { chart, snap }
    }

    const compareFunnel = inspectLightChart("基础对比漏斗图")
    assert.equal(compareFunnel.chart.funnelLabelPosition, "inside")
    assert.equal(compareFunnel.chart.funnelLabelColor, "#ffffff")
    assert.equal(compareFunnel.chart.funnelLabelUnitColor, "#ffffff")
    assert.equal(compareFunnel.snap.style?.labelColor, 0xffffffff)

    const percentBar = inspectLightChart("基础百分比堆叠条形图")
    assert.equal(percentBar.chart.labelPosition, "inside")
    assert.equal(percentBar.chart.labelColor, "#ffffff")
    assert.equal(percentBar.chart.labelUnitColor, "#ffffff")
    assert.equal(percentBar.snap.style?.labelColor, 0xffffffff)
    assert.equal(percentBar.snap.style?.labelUnitColor, 0xffffffff)

    const pathAnim = inspectLightChart("路径动画")
    assert.equal(pathAnim.chart.pathMarkerColor, "#0369a1")
    assert.equal(pathAnim.snap.style?.pathMarkerColor, 0x0369a1ff)

    const gantt = inspectLightChart("基础甘特图")
    assert.ok(
      Array.isArray(gantt.chart.ganttStyles) &&
        gantt.chart.ganttStyles.every((s) => (s as Record<string, unknown>).planColor === "#cbd5e1"),
    )
    assert.ok(gantt.snap.rows.every((r) => r.planColor === 0xcbd5e1ff))

    const timeBubble = inspectLightChart("基础时间序列气泡图")
    assert.equal(timeBubble.chart.bubbleStrokeColor, "#64748b")
    assert.equal(timeBubble.snap.style?.pointStrokeColor, 0x64748bff)

    const lineBubble = inspectLightChart("带线气泡图")
    assert.equal(lineBubble.chart.stemLineColor, "#64748b")
    assert.equal(lineBubble.snap.style?.stemLineColor, 0x64748bff)
  })
})

describe("M3 ComponentRail Filtering & Live Category Counts", () => {
  it("updates category counts dynamically when searching", () => {
    assert.equal(typeof ComponentRail, "function")
    const darkCounts = computeCategoryCounts(COMPONENT_PRESETS, "dark", "")
    const lightCounts = computeCategoryCounts(COMPONENT_PRESETS, "light", "")
    assert.equal(darkCounts.get("chart"), 85)
    assert.equal(lightCounts.get("chart"), 64)

    const waterfallCounts = computeCategoryCounts(COMPONENT_PRESETS, "dark", "瀑布")
    assert.equal(waterfallCounts.get("chart"), 1)
    assert.equal(waterfallCounts.get("all"), 1)
    assert.equal(waterfallCounts.get("text") ?? 0, 0)

    const filteredLight = filterComponentPresets({
      is3DMode: false,
      themeTab: "light",
      activeCategory: "chart",
      subCategory: "全部",
      normalizedQuery: "",
    })
    assert.equal(filteredLight.length, 64)
  })
})

describe("M3 AssetCheckModal Scanner, Shortcuts, & Align/Distribute", () => {
  it("scans boards for structural, media, chart dataset, and 3D twin issues", () => {
    const cleanBoard: EditableBoard = {
      id: "board-1",
      name: "看板 1",
      settings: { ...DEFAULT_BOARD_SETTINGS },
      scene: {
        view: "board",
        cuboids: [
          {
            id: "chart-1",
            name: "柱状图",
            category: "chart",
            center: [0, 0, 0],
            size: [4, 1, 2],
            color: [0.2, 0.5, 0.9],
            chart: { kind: "barGrouped", data: { rows: [{ name: "A", value: 10 }] } },
          },
        ],
      },
    }
    assert.equal(scanProjectAssets([cleanBoard]).length, 0)

    const brokenBoard: EditableBoard = {
      id: "board-1",
      name: "看板 1",
      settings: { ...DEFAULT_BOARD_SETTINGS },
      scene: {
        view: "board",
        cuboids: [
          {
            id: "dup-1",
            name: "图片1",
            category: "media",
            center: [0, 0, 0],
            size: [4, 1, 2],
            color: [1, 1, 1],
            media: { kind: "image", srcs: [] },
          },
          {
            id: "dup-1",
            name: "鲸孪生1",
            category: "3d",
            presetId: "3d-whaletwin",
            center: [0, 0, 0],
            size: [4, 1, 2],
            color: [1, 1, 1],
            twinScene: null,
          },
        ],
      },
    }
    const issues = scanProjectAssets([brokenBoard])
    assert.ok(issues.some((i) => i.severity === "error" && i.category === "图层结构"))
    assert.ok(issues.some((i) => i.severity === "error" && i.category === "媒体资源"))
    assert.ok(issues.some((i) => i.severity === "error" && i.category === "3D场景"))
  })

  it("flags dangling publicSourceId even when dataSources is empty and detects case-insensitive DATA: URLs", () => {
    const oversizedPayload = "A".repeat(510 * 1024)
    const oversizedUpperDataUrl = `DATA:image/png;base64,${oversizedPayload}`

    const boardWithDanglingPublicAndDataUrls: EditableBoard = {
      id: "board-dangling",
      name: "看板 D",
      settings: {
        ...DEFAULT_BOARD_SETTINGS,
        backgroundMediaUrl: oversizedUpperDataUrl,
        coverDataUrl: oversizedUpperDataUrl,
      },
      scene: {
        view: "board",
        cuboids: [
          {
            id: "chart-public-missing",
            name: "公共数据图表",
            category: "chart",
            center: [0, 0, 0],
            size: [4, 1, 2],
            color: [0.2, 0.5, 0.9],
            chart: {
              kind: "barGrouped",
              data: {
                sourceMode: "public",
                publicSourceId: "ds-nonexistent",
                rows: [{ name: "A", value: 10 }],
              },
            },
          },
          {
            id: "media-upper-data",
            name: "大图媒体",
            category: "media",
            center: [0, 0, 0],
            size: [4, 1, 2],
            color: [1, 1, 1],
            media: { kind: "image", srcs: [oversizedUpperDataUrl] },
          },
        ],
      },
    }

    const issuesEmptySources = scanProjectAssets([boardWithDanglingPublicAndDataUrls], null, null, [])
    assert.ok(
      issuesEmptySources.some(
        (i) => i.severity === "error" && i.category === "图表数据" && i.layerId === "chart-public-missing",
      ),
      "Expected dangling publicSourceId error even when dataSources is []",
    )

    const sizeWarnings = issuesEmptySources.filter(
      (i) => i.severity === "warn" && i.category === "资源体积",
    )
    assert.ok(
      sizeWarnings.some((i) => i.message.includes("看板背景内联 dataURL 过大")),
      "Expected uppercase DATA: backgroundMediaUrl warning",
    )
    assert.ok(
      sizeWarnings.some((i) => i.message.includes("看板封面截图过大")),
      "Expected uppercase DATA: coverDataUrl warning",
    )
    assert.ok(
      sizeWarnings.some((i) => i.message.includes("内联媒体数据过大")),
      "Expected uppercase DATA: media src warning",
    )
  })

  it("syncs all 23 ShanHaiBi editor shortcuts in exact order and matches keyboard events", () => {
    const totalShortcuts = EDITOR_SHORTCUT_GROUPS.reduce((sum, g) => sum + g.items.length, 0)
    assert.equal(totalShortcuts, 23)
    assert.equal(EDITOR_SHORTCUTS.length, 23)

    const expectedLabels = [
      "新建子看板",
      "保存项目(S)",
      "另存为(Shift + S)",
      "项目重命名(R)",
      "项目设置(P)",
      "编辑数据(D)",
      "刷新数据",
      "搜索并添加组件(F)",
      "撤销(Z)",
      "恢复(Y)",
      "复制(C)",
      "粘贴(V)",
      "删除",
      "全选(A)",
      "放大缩小",
      "左右滚动",
      "组件隐藏/组件显示",
      "创建分组",
      "取消分组",
      "隐藏/显示辅助线",
      "锁定/解锁辅助线",
      "显示/隐藏选中项",
      "锁定/解除锁定图层",
    ]
    assert.deepEqual(
      EDITOR_SHORTCUTS.map((item) => item.label),
      expectedLabels,
    )

    // Positive matches (Windows Ctrl & macOS Meta)
    assert.equal(matchEditorShortcut({ key: "n", ctrlKey: true }), "new-board")
    assert.equal(matchEditorShortcut({ key: "s", metaKey: true }), "save")
    assert.equal(matchEditorShortcut({ key: "S", ctrlKey: true, shiftKey: true }), "save-as")
    assert.equal(matchEditorShortcut({ key: "r", ctrlKey: true }), "rename")
    assert.equal(matchEditorShortcut({ key: "p", ctrlKey: true }), "settings")
    assert.equal(matchEditorShortcut({ key: "d", ctrlKey: true }), "edit-data")
    assert.equal(matchEditorShortcut({ key: "F5", ctrlKey: true }), "refresh-data")
    assert.equal(matchEditorShortcut({ key: "f", metaKey: true }), "search-components")
    assert.equal(matchEditorShortcut({ key: "z", ctrlKey: true }), "undo")
    assert.equal(matchEditorShortcut({ key: "y", ctrlKey: true }), "redo")
    assert.equal(matchEditorShortcut({ key: "Z", metaKey: true, shiftKey: true }), "redo")
    assert.equal(matchEditorShortcut({ key: "c", ctrlKey: true }), "copy")
    assert.equal(matchEditorShortcut({ key: "v", ctrlKey: true }), "paste")
    assert.equal(matchEditorShortcut({ key: "Delete" }), "delete")
    assert.equal(matchEditorShortcut({ key: "Backspace" }), "delete")
    assert.equal(matchEditorShortcut({ key: "Backspace", metaKey: true }), "delete")
    assert.equal(matchEditorShortcut({ key: "a", ctrlKey: true }), "select-all")
    assert.equal(matchEditorShortcut({ key: "F1" }), "toggle-widget-visibility")
    assert.equal(matchEditorShortcut({ key: "g", ctrlKey: true }), "group")
    assert.equal(matchEditorShortcut({ key: "G", ctrlKey: true, shiftKey: true }), "ungroup")
    assert.equal(matchEditorShortcut({ key: ";", ctrlKey: true }), "toggle-guides")
    // macOS Option+; produces key="…" with code="Semicolon"
    assert.equal(
      matchEditorShortcut({ key: "…", code: "Semicolon", metaKey: true, altKey: true }),
      "toggle-guides-lock",
    )
    assert.equal(
      matchEditorShortcut({ key: ";", code: "Semicolon", ctrlKey: true, altKey: true }),
      "toggle-guides-lock",
    )
    assert.equal(matchEditorShortcut({ key: "H", ctrlKey: true, shiftKey: true }), "toggle-selected-visibility")
    assert.equal(matchEditorShortcut({ key: "L", ctrlKey: true, shiftKey: true }), "toggle-selected-lock")

    // Negative modifier & IME guards
    assert.equal(matchEditorShortcut({ key: "n", ctrlKey: true, shiftKey: true }), null)
    assert.equal(matchEditorShortcut({ key: "s", ctrlKey: true, isComposing: true }), null)
    assert.equal(matchEditorShortcut({ key: "Backspace", altKey: true }), null)
    assert.equal(matchEditorShortcut({ key: "F1", ctrlKey: true }), null)

    // Custom ruler guides snap cleanly in board pixel space (0..1920 / 0..1080)
    assert.equal(DEFAULT_BOARD_SETTINGS.guidesVisible, true)
    assert.equal(DEFAULT_BOARD_SETTINGS.guidesLocked, false)
    const snap = computeSnap([0, 0, 0], [2, 1, 2], [], 8, { vertical: [962], horizontal: [537] })
    assert.equal(snap.snappedX, true)
    assert.equal(snap.snappedY, true)
    assert.deepEqual(snap.guides.vertical, [962])
    assert.deepEqual(snap.guides.horizontal, [537])
  })

  it("supports nested grouping/ungrouping, locked filtering, canvas group drill-down, two-stage Ctrl+A, and group-remapped cross-tab paste", () => {
    let seq = 0
    const nextId = () => `id-${++seq}`

    const baseLayers = [
      { id: "l1", name: "图1", center: [-2, 0, 0] as [number, number, number], size: [2, 1, 2] as [number, number, number], color: [1, 1, 1] as [number, number, number] },
      { id: "l2", name: "图2", center: [0, 0, 0] as [number, number, number], size: [2, 1, 2] as [number, number, number], color: [1, 1, 1] as [number, number, number] },
      { id: "l3", name: "图3", center: [2, 0, 0] as [number, number, number], size: [2, 1, 2] as [number, number, number], color: [1, 1, 1] as [number, number, number] },
      { id: "locked-1", name: "底图", locked: true, center: [4, 0, 0] as [number, number, number], size: [2, 1, 2] as [number, number, number], color: [1, 1, 1] as [number, number, number] },
      { id: "hidden-1", name: "隐藏图", hidden: true, center: [6, 0, 0] as [number, number, number], size: [2, 1, 2] as [number, number, number], color: [1, 1, 1] as [number, number, number] },
    ]

    // 1. Locked layers are excluded from grouping; 1 unlocked + 1 locked (< 2 unlocked) returns null
    assert.equal(groupSelectedLayers(baseLayers, ["l1", "locked-1"], nextId), null)

    // Group l1 + l2 -> 分组 1
    const g1 = groupSelectedLayers(baseLayers, ["l1", "l2", "locked-1"], nextId)
    assert.ok(g1)
    assert.equal(g1.groupName, "分组 1")
    assert.deepEqual(g1.memberIds, ["l1", "l2"])
    assert.equal(g1.layers.find((l) => l.id === "locked-1")?.groupId, undefined)

    // 2. Nested group: group (l1 in 分组 1) + l3 -> expands full 分组 1 + l3 into outer 分组 2, preserving 分组 1 in groupStack
    const g2 = groupSelectedLayers(g1.layers, ["l1", "l3"], nextId)
    assert.ok(g2)
    assert.equal(g2.groupName, "分组 2")
    assert.deepEqual(g2.memberIds, ["l1", "l2", "l3"])
    assert.equal(g2.layers.find((l) => l.id === "l1")?.groupStack?.[0]?.name, "分组 1")

    // Step-by-step ungroup: first Ctrl+Shift+G restores inner 分组 1 on l1/l2 and ungroups l3
    const u1 = ungroupSelectedLayers(g2.layers, ["l1"])
    assert.ok(u1)
    assert.equal(u1.layers.find((l) => l.id === "l1")?.groupName, "分组 1")
    assert.equal(u1.layers.find((l) => l.id === "l2")?.groupName, "分组 1")
    assert.equal(u1.layers.find((l) => l.id === "l3")?.groupId, undefined)

    // Second Ctrl+Shift+G ungroups 分组 1 completely
    const u2 = ungroupSelectedLayers(u1.layers, ["l1"])
    assert.ok(u2)
    assert.equal(u2.layers.find((l) => l.id === "l1")?.groupId, undefined)

    // 3. Canvas click selects whole group first, then drills down to single member on second click
    const firstClick = resolveCanvasGroupSelection(g1.layers, [], ["l1"])
    assert.deepEqual(firstClick, ["l1", "l2"])
    const drillDownClick = resolveCanvasGroupSelection(g1.layers, firstClick, ["l2"])
    assert.deepEqual(drillDownClick, ["l2"])

    // 4. Two-stage Ctrl+A: inside group -> group members; again -> all unlocked visible board layers (excluding locked & hidden)
    const selectGroupAll = computeSelectAllIds(g1.layers, ["l1"])
    assert.equal(selectGroupAll.scope, "group")
    assert.deepEqual(selectGroupAll.ids, ["l1", "l2"])
    const selectBoardAll = computeSelectAllIds(g1.layers, selectGroupAll.ids)
    assert.equal(selectBoardAll.scope, "board")
    assert.deepEqual(selectBoardAll.ids, ["l1", "l2", "l3"])

    // 5. Cross-tab clipboard storage & group-remapped paste
    const memStore = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => memStore.get(k) ?? null,
      setItem: (k: string, v: string) => { memStore.set(k, v) },
    }
    const groupedClip = g2.layers.filter((l) => l.id === "l1" || l.id === "l2" || l.id === "l3")
    writePersistedClipboard({ mode: "2d", layers: groupedClip }, fakeStorage)
    const restoredClip = readPersistedClipboard(fakeStorage)
    assert.ok(restoredClip)
    assert.equal(restoredClip.layers.length, 3)

    const pasted = cloneLayersForPaste(restoredClip.layers, g2.layers, {
      isBoard: true,
      boardWidth: 16,
      boardHeight: 9,
      maxLayers: 512,
      defaultLabel: "组件",
      generateId: nextId,
      uniqueName: (existing, base) => `${base}-copy-${existing.length}`,
      cloneInteractions: (rules) => rules,
    })
    assert.equal(pasted.length, 3)
    assert.notEqual(pasted[0].groupId, groupedClip[0].groupId)
    assert.equal(pasted[0].groupId, pasted[1].groupId)
    assert.equal(pasted[0].groupStack?.[0]?.name, "分组 3")
    assert.equal(pasted[0].groupName, "分组 4")
    assert.notEqual(pasted[0].groupStack?.[0]?.id, groupedClip[0].groupStack?.[0]?.id)
  })

  it("aligns and distributes multi-selected layers cleanly", () => {
    const layers = [
      { id: "a", center: [-4, 0, -2] as [number, number, number], size: [2, 1, 2] as [number, number, number], locked: false, hidden: false },
      { id: "b", center: [0, 0, 0] as [number, number, number], size: [4, 1, 2] as [number, number, number], locked: false, hidden: false },
      { id: "c", center: [6, 0, 4] as [number, number, number], size: [2, 1, 2] as [number, number, number], locked: false, hidden: false },
    ]
    const leftAligned = computeAlignedCenters(layers, "left", true, 16, 9)
    // minLeft = -4 - 1 = -5; each layer's left edge should equal -5
    assert.equal(leftAligned.get("a")?.[0], -4)
    assert.equal(leftAligned.get("b")?.[0], -3)
    assert.equal(leftAligned.get("c")?.[0], -4)

    const distributed = computeDistributedCenters(layers, "left")
    // left edges: a=-5, c=5 -> mid left edge = 0 -> b center = 0 + 4/2 = 2
    assert.equal(distributed.get("a")?.[0], -4)
    assert.equal(distributed.get("b")?.[0], 2)
    assert.equal(distributed.get("c")?.[0], 6)
  })
})
