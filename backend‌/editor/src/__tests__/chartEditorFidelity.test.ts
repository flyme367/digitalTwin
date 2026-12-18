import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { LayerList } from "@/components/LayerList"
import { InspectorPanel } from "@/components/InspectorPanel"
import { collectPreviewScriptsForScene } from "@/components/ProjectPreview"
import { attachChartScriptFile, ChartScriptFilePicker } from "@/components/inspector/ChartScriptFilePicker"
import { ChartConfigPanel } from "@/components/inspector/ChartConfigPanel"
import { applyKitOptionPatch, applyKitRuntimeToLayers } from "@/kits/runtime"
import { getChartKitInfo } from "@/components/inspector/chartKitMeta"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DEFAULT_BOARD_SETTINGS, type EditableLayer } from "@/lib/editorTypes"
import { layerDeletionTargets } from "@/lib/layerDeletion"
import { expandLayerSelection, isBoardGroupPanel, resolveLayerEffectiveStates, resolveLayerParents, splitLayersForBoardMove } from "@/lib/layerHierarchy"
import { cloneLayersForPaste } from "@/lib/layerGroups"
import { boardPanelContentTranslation, moveLayersIntoBoardPanel, resizeBoardPanel, ungroupBoardPanels, wrapLayersInBoardPanel } from "@/lib/boardGroupPanels"
import { applyFluidGroupLayouts, layerToPixelRect, pixelRectToLayerGeometry, resolveLayerParentLayoutMode } from "@/lib/boardResponsiveLayout"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import { compilePublishedProjectBytes, decodePublishedProject } from "@/lib/publishedProject"
import { chartCatalog, chartPaletteNode } from "@/vendor/data-wind/data/chartCatalog"

const noop = () => {}

test("chart grouping creates a persistent panel, supports nested moves and lifts children on ungroup", () => {
  const chart: EditableLayer = {
    id: "chart", name: "T型分组柱状图", center: [1, 0, 2], size: [4, 1, 2], color: [0, 0, 0],
    chart: { kind: "bar", data: { chart: {}, rows: [{ value: 42 }] } },
  }
  const other: EditableLayer = { ...chart, id: "other", name: "基础折线图", center: [-2, 0, 1] }
  const wrapped = wrapLayersInBoardPanel([chart, other], [chart.id], "panel")
  assert.ok(wrapped)
  const panel = wrapped.layers.find((layer) => layer.id === "panel")!
  const child = wrapped.layers.find((layer) => layer.id === chart.id)!
  assert.ok(isBoardGroupPanel(panel))
  assert.deepEqual(panel.center, chart.center)
  assert.deepEqual(panel.size, chart.size)
  assert.equal(child.parentId, panel.id)
  assert.equal(child.chart, chart.chart)
  assert.equal(wrapped.layers.length, 3)
  assert.equal(resolveLayerParents(wrapped.layers).get(child.id), panel.id)

  const moved = moveLayersIntoBoardPanel(wrapped.layers, [other.id], panel.id)
  assert.equal(resolveLayerParents(moved).get(other.id), panel.id)
  const nested = wrapLayersInBoardPanel(moved, [child.id], "inner")
  assert.ok(nested)
  assert.equal(resolveLayerParents(nested.layers).get("inner"), panel.id)
  assert.equal(resolveLayerParents(nested.layers).get(child.id), "inner")
  const inner = nested.layers.find((layer) => layer.id === "inner")!
  assert.ok(isBoardGroupPanel(applyKitOptionPatch(inner, { "aspect-locked": false })))
  const runtime = applyKitRuntimeToLayers(nested.layers, { optionsByLayerId: { inner: { "no-events": false } } })
  assert.ok(isBoardGroupPanel(runtime.find((layer) => layer.id === "inner")))
  assert.equal(resolveLayerParents(runtime).get("inner"), panel.id)
  assert.equal(moveLayersIntoBoardPanel(nested.layers, [panel.id], "inner"), nested.layers)

  const ungroupedInner = ungroupBoardPanels(nested.layers, ["inner"])
  assert.ok(ungroupedInner)
  assert.equal(resolveLayerParents(ungroupedInner.layers).get(child.id), panel.id)
  const ungrouped = ungroupBoardPanels(ungroupedInner.layers, [panel.id])
  assert.ok(ungrouped)
  assert.deepEqual(ungrouped.layers.map((layer) => layer.id), [chart.id, other.id])
  assert.equal(resolveLayerParents(ungrouped.layers).size, 0)
  assert.equal(ungroupBoardPanels([{ ...panel, locked: true }], [panel.id]), null)
  assert.equal(wrapLayersInBoardPanel([{ ...chart, locked: true }], [chart.id], "new"), null)

  const lockedChild = moved.map((layer) => layer.id === child.id ? { ...layer, locked: true } : layer)
  assert.deepEqual(layerDeletionTargets(lockedChild, [panel.id], false).map((layer) => layer.id), [panel.id, chart.id, other.id])
  assert.deepEqual(layerDeletionTargets(lockedChild, [other.id], false).map((layer) => layer.id), [other.id])
})

test("nested group panels survive canvas and published FlatBuffers serialization", () => {
  const chart: EditableLayer = {
    id: "chart", name: "基础路径图", center: [0, 0, 0], size: [2, 1, 2], color: [0, 0, 0],
    chart: { kind: "line", data: { chart: { variant: "path" }, rows: [] } },
  }
  const inner = wrapLayersInBoardPanel([chart], [chart.id], "inner")!
  const outer = wrapLayersInBoardPanel(inner.layers, ["inner"], "outer")!
  const scene = { view: "board" as const, cuboids: outer.layers }
  const snapshot = serializeCanvasDocument({
    mode: "published", activeRole: "board", activeBoard: { id: "board", name: "子看板1", scene },
    showGrid: false, showRulers: false, zoom: "fit",
  })
  const packed = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot.snapshot)).unpack()
  assert.equal(packed.activeBoard?.layers.find((layer) => layer.id === "inner")?.parentId, "outer")
  assert.equal(packed.activeBoard?.layers.find((layer) => layer.id === chart.id)?.parentId, "inner")

  const bytes = compilePublishedProjectBytes({
    id: "project", name: "测试", kind: "project", folderId: null, tags: [], templateId: null,
    scene, boards: [{ id: "board", name: "子看板1", scene }], draftRevision: null,
    publishedHash: null, createdAt: "", updatedAt: "", publishedSlug: null,
  })
  const decoded = decodePublishedProject(bytes.slice().buffer)
  const saved = decoded.boards?.[0]?.scene.cuboids as EditableLayer[]
  assert.ok(isBoardGroupPanel(saved.find((layer) => layer.id === "inner")))
  assert.equal(resolveLayerParents(saved).get("inner"), "outer")
  assert.equal(resolveLayerParents(saved).get(chart.id), "inner")
})

test("moving a chart group to another board keeps nested and locked children, while a single chart becomes a root", () => {
  const chart: EditableLayer = {
    id: "chart", name: "基础折线图", center: [0, 0, 0], size: [2, 1, 2], color: [0, 0, 0],
    chart: { kind: "line", data: { chart: {}, rows: [] } },
  }
  const inner = wrapLayersInBoardPanel([chart], [chart.id], "inner")!
  const other = { ...chart, id: "locked-chart", locked: true }
  const outer = wrapLayersInBoardPanel([...inner.layers, { ...other, locked: false }], ["inner", other.id], "outer")!
  const layers = outer.layers.map((layer) => layer.id === other.id ? { ...layer, locked: true } : layer)

  const groupMove = splitLayersForBoardMove(layers, ["outer", "inner", "locked-chart"])
  assert.deepEqual(groupMove.moving.map((layer) => layer.id), layers.map((layer) => layer.id))
  assert.deepEqual(groupMove.remaining, [])
  const parents = resolveLayerParents(groupMove.moving)
  assert.equal(parents.get("inner"), "outer")
  assert.equal(parents.get("chart"), "inner")
  assert.equal(parents.get("locked-chart"), "outer")
  assert.equal(groupMove.moving.find((layer) => layer.id === "locked-chart")?.locked, true)

  const separate = { ...chart, id: "separate" }
  const multiMove = splitLayersForBoardMove([...layers, separate], ["outer", separate.id])
  assert.deepEqual(multiMove.moving.map((layer) => layer.id), [...layers.map((layer) => layer.id), separate.id])
  assert.deepEqual(multiMove.remaining, [])

  const chartMove = splitLayersForBoardMove(layers, ["chart", "locked-chart"])
  assert.deepEqual(chartMove.moving.map((layer) => layer.id), ["chart"])
  assert.equal(chartMove.moving[0]?.parentId, undefined)
  assert.equal(resolveLayerParents(chartMove.moving).size, 0)
  assert.ok(chartMove.remaining.some((layer) => layer.id === "locked-chart"))
  const lockedParent = layers.map((layer) => layer.id === "outer" ? { ...layer, locked: true } : layer)
  assert.deepEqual(splitLayersForBoardMove(lockedParent, ["outer", "chart"]).moving, [])

  const scene = { view: "board" as const, cuboids: groupMove.moving }
  const bytes = compilePublishedProjectBytes({
    id: "project", name: "测试", kind: "project", folderId: null, tags: [], templateId: null,
    scene, boards: [{ id: "target", name: "子看板2", scene }], draftRevision: null,
    publishedHash: null, createdAt: "", updatedAt: "", publishedSlug: null,
  })
  const saved = decodePublishedProject(bytes.slice().buffer).boards?.[0]?.scene.cuboids as EditableLayer[]
  assert.equal(resolveLayerParents(saved).get("chart"), "inner")
  assert.equal(saved.find((layer) => layer.id === "locked-chart")?.locked, true)
})

test("group visibility and locking inherit without overwriting each chart's own state", () => {
  const chart: EditableLayer = {
    id: "chart", name: "基础折线图", center: [0, 0, 0], size: [2, 1, 2], color: [0, 0, 0],
    chart: { kind: "line", data: { chart: {}, rows: [] } },
  }
  const other = { ...chart, id: "other" }
  const inner = wrapLayersInBoardPanel([chart, other], [chart.id, other.id], "inner")!
  const outer = wrapLayersInBoardPanel(inner.layers, ["inner"], "outer")!
  const locked = outer.layers.map((layer) => layer.id === "outer" || layer.id === other.id
    ? { ...layer, locked: true, hidden: true }
    : layer)
  const effective = resolveLayerEffectiveStates(locked)
  assert.deepEqual(effective.get(chart.id), { locked: true, hidden: true })
  assert.deepEqual(effective.get(other.id), { locked: true, hidden: true })
  assert.equal(locked.find((layer) => layer.id === chart.id)?.locked, undefined)
  assert.equal(locked.find((layer) => layer.id === other.id)?.locked, true)
  assert.deepEqual(layerDeletionTargets(locked, [chart.id], false), [])

  const restored = locked.map((layer) => layer.id === "outer" ? { ...layer, locked: false, hidden: false } : layer)
  const restoredState = resolveLayerEffectiveStates(restored)
  assert.deepEqual(restoredState.get(chart.id), { locked: false, hidden: false })
  assert.deepEqual(restoredState.get(other.id), { locked: true, hidden: true })

  const scene = { view: "board" as const, cuboids: locked }
  const snapshot = serializeCanvasDocument({
    mode: "editor", activeRole: "board", activeBoard: { id: "board", name: "子看板1", scene },
    showGrid: false, showRulers: false, zoom: "fit",
  })
  const packed = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot.snapshot)).unpack()
  assert.equal(packed.activeBoard?.layers.find((layer) => layer.id === chart.id)?.locked, true)
  assert.equal(packed.activeBoard?.layers.find((layer) => layer.id === chart.id)?.hidden, false)

  const bytes = compilePublishedProjectBytes({
    id: "project", name: "测试", kind: "project", folderId: null, tags: [], templateId: null,
    scene, boards: [{ id: "board", name: "子看板1", scene }], draftRevision: null,
    publishedHash: null, createdAt: "", updatedAt: "", publishedSlug: null,
  })
  const saved = decodePublishedProject(bytes.slice().buffer).boards?.[0]?.scene.cuboids as EditableLayer[]
  assert.notEqual(saved.find((layer) => layer.id === chart.id)?.locked, true)
  assert.equal(saved.find((layer) => layer.id === other.id)?.locked, true)
})

test("chart position fields use the containing panel's origin and current board dimensions", () => {
  const chart: EditableLayer = {
    id: "chart", name: "基础路径图", center: [1, 0, 0], size: [2, 1, 2], color: [0, 0, 0],
    chart: { kind: "line", data: { chart: { variant: "path" }, rows: [] } },
  }
  const wrapped = wrapLayersInBoardPanel([chart], [chart.id], "panel")!
  const panel = wrapped.layers.find((layer) => layer.id === "panel")!
  const child = wrapped.layers.find((layer) => layer.id === chart.id)!
  const render = (layer: EditableLayer, width: number) => renderToStaticMarkup(React.createElement(
    TooltipProvider, null,
    React.createElement(ChartConfigPanel, {
      layer, parentPanel: panel, boardPixelSize: [width, 1080], disabled: false,
      onUpdateLayer: noop, defaultOpenSections: { "size-position": true },
    }),
  ))
  assert.match(render(child, 1920), /id="chart-layer-pos-0"[^>]*value="0"/)
  const moved = { ...child, center: [child.center[0] + 2.5, child.center[1], child.center[2]] as EditableLayer["center"] }
  assert.match(render(moved, 1920), /id="chart-layer-pos-0"[^>]*value="300"/)
  assert.match(render(moved, 960), /id="chart-layer-pos-0"[^>]*value="150"/)
})

test("a chart follows its physical panel's layout mode, independently of the board mode", () => {
  const chart: EditableLayer = { id: "chart", center: [0, 0, 0], size: [1, 1, 1], color: [0, 0, 0] }
  const wrapped = wrapLayersInBoardPanel([chart], [chart.id], "panel")!
  const panel = wrapped.layers.find((layer) => layer.id === "panel")!
  const child = wrapped.layers.find((layer) => layer.id === chart.id)!
  const layout = (value: string) => ({
    ...panel,
    kit: { ...panel.kit!, source: { ...panel.kit!.source, options: { "container-layout": value } } },
  })
  assert.equal(resolveLayerParentLayoutMode("static", child, [layout("fluid"), child]), "fluid")
  assert.equal(resolveLayerParentLayoutMode("fluid", child, [layout("static"), child]), "static")
  assert.equal(resolveLayerParentLayoutMode("fluid", child, [panel, child]), "static")
})

test("physical flow groups arrange charts in tree order and honor sizing and spacing", () => {
  const base: EditableLayer = { id: "one", center: [0, 0, 0], size: [2, 1, 2], color: [0, 0, 0] }
  const wrapped = wrapLayersInBoardPanel([base, { ...base, id: "two" }], ["one", "two"], "panel")!
  const layers = wrapped.layers.map((layer) => layer.id === "panel"
    ? applyKitOptionPatch({ ...layer, ...pixelRectToLayerGeometry({ leftPx: 100, topPx: 200, widthPx: 700, heightPx: 440 }, layer, 1920, 1080) }, { "container-layout": "fluid" })
    : layer)
  const get = (items: EditableLayer[], id: string) => layerToPixelRect(items.find((layer) => layer.id === id)!, 1920, 1080)
  const flowed = applyFluidGroupLayouts(layers, 1920, 1080)
  assert.deepEqual(get(flowed, "two"), { leftPx: 100, topPx: 200, widthPx: 345, heightPx: 100 })
  assert.deepEqual(get(flowed, "one"), { leftPx: 455, topPx: 200, widthPx: 345, heightPx: 100 })
  const capped = layers.map((layer) => layer.id === "two" ? { ...layer, widgetConfig: { groupFlowMaxWidth: 100 } } : layer)
  assert.deepEqual(get(applyFluidGroupLayouts(capped, 1920, 1080), "two"), { leftPx: 100, topPx: 200, widthPx: 100, heightPx: 100 })
  assert.deepEqual(get(applyFluidGroupLayouts(capped, 1920, 1080), "one"), { leftPx: 210, topPx: 200, widthPx: 590, heightPx: 100 })
  const spaced = layers.map((layer) => layer.id === "panel"
    ? applyKitOptionPatch(layer, { "flow-gap-mode": "auto" })
    : { ...layer, widgetConfig: { groupFlowWidthMode: "fixed" as const, groupFlowWidth: 100 } })
  const autoGap = applyFluidGroupLayouts(spaced, 1920, 1080)
  assert.deepEqual(get(autoGap, "two"), { leftPx: 100, topPx: 200, widthPx: 100, heightPx: 100 })
  assert.deepEqual(get(autoGap, "one"), { leftPx: 700, topPx: 200, widthPx: 100, heightPx: 100 })
  const padded = spaced.map((layer) => layer.id === "panel" ? applyKitOptionPatch(layer, {
    "flow-align-y": "bottom", "flow-padding-bottom": 20, "flow-padding-left": 30, "flow-padding-right": 40,
  }) : layer)
  const aligned = applyFluidGroupLayouts(padded, 1920, 1080)
  assert.deepEqual(get(aligned, "two"), { leftPx: 130, topPx: 520, widthPx: 100, heightPx: 100 })
  assert.deepEqual(get(aligned, "one"), { leftPx: 660, topPx: 520, widthPx: 100, heightPx: 100 })
  const configured = layers.map((layer) => layer.id === "panel"
    ? applyKitOptionPatch(layer, { "flow-direction": "vertical", "flow-gap": 20, "flow-padding-top": 10 })
    : layer.id === "two" ? { ...layer, widgetConfig: { groupFlowHeight: 80 } } : layer)
  const vertical = applyFluidGroupLayouts(configured, 1920, 1080)
  assert.deepEqual(get(vertical, "two"), { leftPx: 100, topPx: 210, widthPx: 700, heightPx: 80 })
  assert.deepEqual(get(vertical, "one"), { leftPx: 100, topPx: 310, widthPx: 700, heightPx: 100 })
  assert.equal(layers.find((layer) => layer.id === "one")?.widgetConfig, undefined)
  const scene = { view: "board" as const, cuboids: configured }
  const bytes = compilePublishedProjectBytes({
    id: "project", name: "测试", kind: "project", folderId: null, tags: [], templateId: null,
    scene, boards: [{ id: "board", name: "子看板1", scene }], draftRevision: null,
    publishedHash: null, createdAt: "", updatedAt: "", publishedSlug: null,
  })
  const saved = decodePublishedProject(bytes.slice().buffer).boards?.[0]?.scene.cuboids as EditableLayer[]
  assert.deepEqual(get(applyFluidGroupLayouts(saved, 1920, 1080), "two"), get(vertical, "two"))
})

test("resizing a group preserves its top-left anchor and child positions", () => {
  const panel: EditableLayer = { id: "panel", center: [1, 0, 2], size: [4, 1, 2], color: [0, 0, 0] }
  const resized = resizeBoardPanel(panel.center, panel.size, 0, 8, true)
  assert.deepEqual(resized, { center: [3, 0, 3], size: [8, 1, 4] })
  assert.deepEqual(boardPanelContentTranslation(panel, resized), [0, 0])
  assert.deepEqual(boardPanelContentTranslation(panel, { center: [4, 0, 1] }), [3, -1])
  assert.deepEqual(boardPanelContentTranslation(panel, { center: [0, 0, 2], size: [6, 1, 2] }), [-2, 0])
  assert.deepEqual(resizeBoardPanel(panel.center, panel.size, 0, 8, false).size, [8, 1, 2])
})

test("chart code panel shows the component names and versions observed in the reference editor", () => {
  const cases = [
    ["基础路径图", "路径图", "0.0.2"],
    ["基础折线图", "折线图", "0.0.2"],
    ["基础矩形图", "矩形图", "0.1.1"],
    ["T型分组柱状图", "分组柱状图", "0.1.1"],
    ["Echarts二开基础示例", "ECharts二开", "0.0.1"],
  ] as const

  for (const [label, title, version] of cases) {
    const entry = chartCatalog.find((item) => item.label === label)
    assert.ok(entry, `missing preset: ${label}`)
    const node = chartPaletteNode(entry)
    const info = getChartKitInfo(entry.kind, node.data ?? {}, label)
    assert.equal(info.title, title, label)
    assert.equal(info.version, version, label)
  }
})

test("chart layers with a stored parent appear beneath it in the layer tree", () => {
  const group: EditableLayer = {
    id: "group-panel", name: "分组面板", center: [0, 0, 0], size: [1, 1, 1], color: [0, 0, 0],
  }
  const chart: EditableLayer = {
    id: "child-chart", name: "基础路径图", parentId: group.id,
    center: [0, 0, 0], size: [1, 1, 1], color: [0, 0, 0],
    chart: { kind: "line", data: { chart: { variant: "path" }, rows: [] } },
  }
  const html = renderToStaticMarkup(React.createElement(
    TooltipProvider,
    null,
    React.createElement(LayerList, {
      layers: [group, chart], selectedId: chart.id, board: true, boardName: "子看板1",
      onSelect: noop, onUpdate: noop, onDuplicate: noop, onRemove: noop, onMove: noop,
    }),
  ))

  assert.match(html, /aria-level="2"[^>]*aria-expanded="true"/)
  assert.match(html, /aria-level="3"[^>]*aria-selected="true"/)
  assert.ok(html.indexOf("分组面板") < html.indexOf("基础路径图"))

  const snapshot = serializeCanvasDocument({
    mode: "published", activeRole: "board",
    activeBoard: { id: "board", name: "子看板1", scene: { view: "board", cuboids: [group, chart] } },
    showGrid: false, showRulers: false, zoom: "fit",
  })
  const packed = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot.snapshot)).unpack()
  assert.equal(packed.activeBoard?.layers.find((layer) => layer.id === chart.id)?.parentId, group.id)

  const inspector = renderToStaticMarkup(React.createElement(
    TooltipProvider,
    null,
    React.createElement(InspectorPanel, {
      boardId: "board", boardName: "子看板1", scene: { view: "board", cuboids: [group, chart] },
      settings: DEFAULT_BOARD_SETTINGS, selectedLayer: chart, activeTab: "code", onTabChange: noop,
      stateMode: "default", onStateModeChange: noop, grid: false, onGridChange: noop,
      rulers: false, onRulersChange: noop, onSelectBoard: noop, onSelectLayer: noop,
      onUpdateSettings: noop, onBackgroundChange: noop, onUpdateLayer: noop,
    }),
  ))
  assert.ok(inspector.indexOf('title="子看板1"') < inspector.indexOf('title="分组面板"'))
  assert.ok(inspector.indexOf('title="分组面板"') < inspector.indexOf('title="基础路径图"'))
  assert.ok(inspector.includes('[&quot;board&quot;, &quot;child-chart&quot;]'))
})

test("deleting a physical group removes its locked descendants, while a locked root stays protected", () => {
  const base: EditableLayer = { id: "group", center: [0, 0, 0], size: [1, 1, 1], color: [0, 0, 0] }
  const child: EditableLayer = { ...base, id: "chart", parentId: "group", locked: true }
  const nested: EditableLayer = { ...base, id: "nested", parentId: "chart" }
  const other: EditableLayer = { ...base, id: "other" }
  const layers = [base, child, nested, other]

  assert.deepEqual(layerDeletionTargets(layers, ["group"], false).map((layer) => layer.id), ["group", "chart", "nested"])
  assert.deepEqual(layerDeletionTargets(layers, ["chart"], false), [])
  assert.deepEqual(layerDeletionTargets([{ ...base, locked: true }, child], ["group"], false), [])
  assert.deepEqual(layerDeletionTargets([base, { ...child, locked: false }], ["chart"], false).map((layer) => layer.id), ["chart"])
  assert.deepEqual(layerDeletionTargets(layers, ["group"], true).map((layer) => layer.id), ["group"])

  const kit = { templateId: "kit", widgetType: "widget.group.panel", source: {} }
  const kitRoot: EditableLayer = { ...base, id: "kit-root", groupId: "legacy", kit: { ...kit, sourceUid: "root" } }
  const kitChild: EditableLayer = { ...child, id: "kit-child", groupId: "legacy", kit: { ...kit, parentUid: "root" } }
  assert.deepEqual(layerDeletionTargets([kitRoot, kitChild], [kitRoot.id], false).map((layer) => layer.id), [kitRoot.id])
  const chartInPanel: EditableLayer = { ...child, id: "panel-chart", parentId: kitRoot.id }
  assert.deepEqual(
    layerDeletionTargets([kitRoot, kitChild, chartInPanel], [kitRoot.id], false).map((layer) => layer.id),
    [kitRoot.id, chartInPanel.id],
  )
})

test("layer parents remain scoped for kits and cyclic or missing links do not hide the tree", () => {
  const base: EditableLayer = { id: "a", center: [0, 0, 0], size: [1, 1, 1], color: [0, 0, 0] }
  const kit = { templateId: "kit", widgetType: "widget.group.panel", source: {} }
  const layers: EditableLayer[] = [
    { ...base, id: "one", groupId: "g1", kit: { ...kit, sourceUid: "parent" } },
    { ...base, id: "two", groupId: "g2", kit: { ...kit, sourceUid: "parent" } },
    { ...base, id: "kit-child", groupId: "g2", kit: { ...kit, parentUid: "parent" } },
    { ...base, id: "cycle-a", parentId: "cycle-b" },
    { ...base, id: "cycle-b", parentId: "cycle-a" },
    { ...base, id: "orphan", parentId: "missing" },
  ]
  const parents = resolveLayerParents(layers)
  assert.equal(parents.get("kit-child"), "two")
  assert.equal(parents.has("orphan"), false)
  assert.equal(parents.has("cycle-a") && parents.has("cycle-b"), false)
})

test("pasting a group keeps each copied chart attached to the copied parent", () => {
  const group: EditableLayer = { id: "group", name: "分组面板", center: [0, 0, 0], size: [1, 1, 1], color: [0, 0, 0] }
  const chart: EditableLayer = { ...group, id: "chart", name: "基础路径图", parentId: group.id, locked: true }
  const unrelated: EditableLayer = { ...group, id: "other", name: "其他图表" }
  assert.deepEqual(expandLayerSelection([group, chart, unrelated], [group.id]).map((layer) => layer.id), [group.id, chart.id])
  assert.deepEqual(expandLayerSelection([group, chart, unrelated], [group.id, chart.id]).map((layer) => layer.id), [group.id, chart.id])
  let sequence = 0
  const options = {
    isBoard: true, boardWidth: 16, boardHeight: 9, maxLayers: 512, defaultLabel: "组件",
    generateId: () => `copy-${++sequence}`,
    uniqueName: (_existing: EditableLayer[], name: string) => name,
    cloneInteractions: (rules: EditableLayer["interactions"]) => rules,
  }
  const pasted = cloneLayersForPaste([group, chart], [], options)
  assert.equal(pasted.length, 2)
  assert.notEqual(pasted[0]!.id, group.id)
  assert.equal(pasted[1]!.parentId, pasted[0]!.id)
  assert.notEqual(pasted[1]!.parentId, group.id)
  assert.equal(pasted[1]!.locked, false)

  const childOnly = cloneLayersForPaste([chart], [group], options)
  assert.equal(childOnly[0]!.parentId, group.id)
})

test("selected chart code files keep their contents for preview and published project roundtrips", () => {
  const original = { id: "script", name: "配置1", enabled: true, hook: "mounted" as const, code: "" }
  const selected = attachChartScriptFile(original, {
    relativePath: "code/chart.js", content: "setOption({ title: 'from file' });", updatedAtMs: 1,
  })
  const layer: EditableLayer = {
    id: "chart", name: "基础路径图", center: [0, 0, 0], size: [1, 1, 1], color: [0, 0, 0],
    chart: { kind: "line", data: { chart: { variant: "path" }, rows: [], tBarScripts: [selected] } },
  }
  const scene = { view: "board" as const, cuboids: [layer] }
  const bytes = compilePublishedProjectBytes({
    id: "project", name: "测试", kind: "project", folderId: null, tags: [], templateId: null,
    scene, boards: [{ id: "board", name: "子看板1", scene }], draftRevision: null,
    publishedHash: null, createdAt: "", updatedAt: "", publishedSlug: null,
  })
  const decoded = decodePublishedProject(bytes.slice().buffer)
  const savedLayer = decoded.boards?.[0]?.scene.cuboids?.[0] as EditableLayer
  const savedScripts = savedLayer.chart?.data.tBarScripts as typeof selected[]
  assert.equal(savedScripts[0]?.fileName, "code/chart.js")
  assert.equal(savedScripts[0]?.code, selected.code)
  assert.equal(collectPreviewScriptsForScene("board", decoded.boards![0]!.scene)[0]?.script.code, selected.code)

  const html = renderToStaticMarkup(React.createElement(ChartScriptFilePicker, {
    projectId: "project", script: selected, disabled: false, onChange: noop,
  }))
  assert.match(html, /代码文件/)
  assert.match(html, /选择图表代码文件/)
  assert.match(html, /刷新代码文件列表/)
})
