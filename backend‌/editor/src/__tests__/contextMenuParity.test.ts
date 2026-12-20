import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { WidgetActionDialogs } from "@/components/contextMenu/WidgetActionDialogs"
import { LayerList, resolveBoardLayerGroupMenuState } from "@/components/LayerList"
import {
  applyBoardLayerDisplayName,
  buildCopiedBoardLayers,
  canCollapseOrExpandSelection,
  collectCanvasHitLayerGroups,
  defaultCopyWidgetName,
  expandBoardContextToggleIds,
  formatWidgetBatchLabel,
  hitTestCanvasContextLayer,
  isBlockedByExternalAncestor,
  isToggleBlockedByExternalAncestor,
  resolveBoardContextMenuTargets,
  type CanvasViewportMetrics,
} from "@/lib/canvasContextMenu"
import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import { cloneLayersForPaste } from "@/lib/layerGroups"
import { BOARD_GROUP_PANEL_PRESET_ID } from "@/lib/layerHierarchy"

const noop = () => {}
const editorSrcRoot = path.resolve(import.meta.dirname, "..")

const identityViewport: CanvasViewportMetrics = {
  originX: 0,
  originY: 0,
  scaleX: 1,
  scaleY: 1,
}

function makeLayer(
  id: string,
  overrides: Partial<EditableLayer> = {},
): EditableLayer {
  return {
    id,
    name: id,
    center: [0, 0, 0],
    size: [4, 1, 3],
    color: [1, 1, 1],
    category: "chart",
    ...overrides,
  }
}

function makePanel(
  id: string,
  overrides: Partial<EditableLayer> = {},
): EditableLayer {
  return makeLayer(id, {
    category: "suite",
    presetId: BOARD_GROUP_PANEL_PRESET_ID,
    kit: {
      templateId: "local:board-group-panel",
      widgetType: "widget.group.panel",
      sourceUid: id,
      source: { uid: id, name: overrides.name ?? id, type: "widget.group.panel", options: {} },
    },
    ...overrides,
  })
}

describe("ShanHaiBi 4.7.14 1:1 Layer & Canvas Context Menu Parity", () => {
  it("computes target IDs, batch labels, default copy name, and fold/expand guard accurately", () => {
    const a = makeLayer("a", { name: "折线图" })
    const b = makeLayer("b", { name: "柱状图" })
    const group = makePanel("g", { name: "分组面板" })
    const layers = [a, b, group]
    const resolveName = (l: EditableLayer, i: number) => l.name?.trim() || `图层 ${i + 1}`

    assert.deepEqual(resolveBoardContextMenuTargets("a", new Set(["b"])), {
      targetIds: ["a"],
      isMulti: false,
    })
    assert.deepEqual(resolveBoardContextMenuTargets("a", new Set(["a", "b"])), {
      targetIds: ["a", "b"],
      isMulti: true,
    })

    assert.equal(formatWidgetBatchLabel(layers, ["a"], "折线图", resolveName), "折线图")
    assert.equal(formatWidgetBatchLabel(layers, ["a", "b"], "柱状图", resolveName), "折线图 等2个组件")
    assert.equal(defaultCopyWidgetName("基础时间"), "基础时间副本")
    assert.equal(defaultCopyWidgetName("基础时间副本"), "基础时间副本1")
    assert.equal(defaultCopyWidgetName("基础时间副本1"), "基础时间副本2")
    assert.equal(defaultCopyWidgetName("基础时间副本9"), "基础时间副本10")
    assert.equal(defaultCopyWidgetName("   "), "组件副本")
    assert.equal(Array.from(defaultCopyWidgetName("一".repeat(130))).length, 120)

    const nodeById = new Map<string, { children: unknown[] }>([
      ["a", { children: [] }],
      ["b", { children: [] }],
      ["g", { children: [a] }],
    ])
    assert.equal(canCollapseOrExpandSelection(["a", "b"], nodeById), false)
    assert.equal(canCollapseOrExpandSelection(["a", "g"], nodeById), true)
    assert.equal(canCollapseOrExpandSelection(["missing"], nodeById), false)
  })

  it("re-exports resolveBoardLayerGroupMenuState and guards cycles, locked groups, and empty boards", () => {
    const outer = makePanel("outer")
    const inner = makePanel("inner", { parentId: "outer" })
    const locked = makePanel("locked", { locked: true })
    const leaf = makeLayer("leaf", { parentId: "outer" })
    const other = makeLayer("other")
    const layers = [outer, inner, locked, leaf, other]
    const nodeById = new Map([
      ["outer", { layer: outer, descendants: [inner, leaf] }],
      ["inner", { layer: inner, descendants: [] as EditableLayer[] }],
      ["locked", { layer: locked, descendants: [] as EditableLayer[] }],
      ["leaf", { layer: leaf, descendants: [] as EditableLayer[] }],
      ["other", { layer: other, descendants: [] as EditableLayer[] }],
    ])
    const effectiveStates = new Map(
      layers.map((l) => [l.id, { hidden: false, locked: Boolean(l.locked) }]),
    )
    const groups = [
      { id: "outer", name: "outer" },
      { id: "inner", name: "inner" },
      { id: "locked", name: "locked" },
    ]

    // Moving `outer` cannot target itself, its descendant `inner`, or `locked`.
    const outerState = resolveBoardLayerGroupMenuState({
      layer: outer,
      selectedSet: new Set(["outer"]),
      existingBoardGroups: groups,
      nodeById,
      effectiveStates,
      board: true,
      moveTargetBoards: [],
      canGroup: true,
      hasGroupSelection: true,
      hasMoveToGroup: true,
      hasMoveLayersToBoard: true,
    })
    assert.deepEqual(outerState.candidateGroups, [])
    assert.equal(outerState.canMoveToGroup, false)
    assert.equal(outerState.canMergeToGroup, false)
    assert.equal(outerState.canMoveToBoard, false)

    // Locked layer cannot move or reparent.
    const lockedState = resolveBoardLayerGroupMenuState({
      layer: locked,
      selectedSet: new Set(["locked"]),
      existingBoardGroups: groups,
      nodeById,
      effectiveStates,
      board: true,
      moveTargetBoards: [{ id: "b2", name: "子看板2" }],
      canGroup: true,
      hasGroupSelection: true,
      hasMoveToGroup: true,
      hasMoveLayersToBoard: true,
    })
    assert.equal(lockedState.canMoveToBoard, false)
    assert.equal(lockedState.canMoveToGroup, false)
    assert.equal(lockedState.canMergeToGroup, false)

    // Effectively locked child of a locked panel is blocked from move/merge and external-ancestor unlock.
    const lockedChild = makeLayer("lockedChild", { parentId: "locked", locked: false })
    const hiddenPanel = makePanel("hiddenPanel", { hidden: true })
    const hiddenChild = makeLayer("hiddenChild", { parentId: "hiddenPanel", hidden: false })
    const lockedChildStates = new Map([
      ...effectiveStates,
      ["lockedChild", { hidden: false, locked: true }],
    ])
    const lockedChildNodes = new Map([
      ...nodeById,
      ["lockedChild", { layer: lockedChild, descendants: [] as EditableLayer[] }],
    ])
    const effLockedState = resolveBoardLayerGroupMenuState({
      layer: lockedChild,
      selectedSet: new Set(["lockedChild"]),
      existingBoardGroups: groups,
      nodeById: lockedChildNodes,
      effectiveStates: lockedChildStates,
      board: true,
      moveTargetBoards: [{ id: "b2", name: "子看板2" }],
      canGroup: true,
      hasGroupSelection: true,
      hasMoveToGroup: true,
      hasMoveLayersToBoard: true,
    })
    assert.equal(effLockedState.canMoveToBoard, false)
    assert.equal(effLockedState.canMoveToGroup, false)
    assert.equal(effLockedState.canMergeToGroup, false)

    const parents = new Map([
      ["lockedChild", "locked"],
      ["hiddenChild", "hiddenPanel"],
      ["leaf", "outer"],
    ])
    const byId = new Map(
      [outer, locked, lockedChild, hiddenPanel, hiddenChild, leaf].map((l) => [l.id, l]),
    )
    assert.equal(isBlockedByExternalAncestor("lockedChild", "locked", parents, byId, new Set(["lockedChild"])), true)
    assert.equal(isBlockedByExternalAncestor("lockedChild", "locked", parents, byId, new Set(["locked", "lockedChild"])), false)
    assert.equal(isBlockedByExternalAncestor("lockedChild", "hidden", parents, byId, new Set(["lockedChild"])), false)
    assert.equal(isBlockedByExternalAncestor("hiddenChild", "hidden", parents, byId, new Set(["hiddenChild"])), true)
    assert.equal(isBlockedByExternalAncestor("leaf", "locked", parents, byId, new Set(["leaf"])), false)

    // Multi-select with an ancestor-locked/hidden child + already-unlocked/visible sibling must remain blocked (no-op guard),
    // while including a self-locked/hidden sibling or the locking ancestor itself enables the toggle.
    const selfLocked = makeLayer("selfLocked", { locked: true })
    const selfHidden = makeLayer("selfHidden", { hidden: true })
    const extById = new Map([...byId, ["selfLocked", selfLocked], ["selfHidden", selfHidden]])
    const extStates = new Map([
      ...lockedChildStates,
      ["hiddenPanel", { hidden: true, locked: false }],
      ["hiddenChild", { hidden: true, locked: false }],
      ["selfLocked", { hidden: false, locked: true }],
      ["selfHidden", { hidden: true, locked: false }],
    ])
    assert.equal(isToggleBlockedByExternalAncestor(["lockedChild"], "locked", extStates, parents, extById), true)
    assert.equal(isToggleBlockedByExternalAncestor(["lockedChild", "leaf"], "locked", extStates, parents, extById), true)
    assert.equal(isToggleBlockedByExternalAncestor(["lockedChild", "selfLocked"], "locked", extStates, parents, extById), false)
    assert.equal(isToggleBlockedByExternalAncestor(["locked", "lockedChild"], "locked", extStates, parents, extById), false)
    assert.equal(isToggleBlockedByExternalAncestor(["leaf"], "locked", extStates, parents, extById), false)
    assert.equal(isToggleBlockedByExternalAncestor(["hiddenChild", "leaf"], "hidden", extStates, parents, extById), true)
    assert.equal(isToggleBlockedByExternalAncestor(["hiddenChild", "selfHidden"], "hidden", extStates, parents, extById), false)
    assert.equal(isToggleBlockedByExternalAncestor(["hiddenPanel", "hiddenChild"], "hidden", extStates, parents, extById), false)
  })

  it("clones single, multi, and grouped layers for 复制组件 across same-board, cross-board, and capacity limits", () => {
    let seq = 0
    const nextId = () => `copy-${++seq}`
    const uniqueName = (existing: EditableLayer[], base: string) => {
      const used = new Set(existing.map((l) => l.name))
      if (!used.has(base)) return base
      let n = 2
      while (used.has(`${base} ${n}`)) n += 1
      return `${base} ${n}`
    }
    const cloneInteractions = (
      rules: InteractionRule[] | undefined,
      _idMap: Map<string, string>,
    ) => rules?.map((r) => ({ ...r }))

    const panel = makePanel("p1", { name: "容器" })
    const child = makeLayer("c1", {
      name: "子图",
      parentId: "p1",
      center: [1, 0, -1],
      locked: true,
      kit: {
        templateId: "t",
        widgetType: "widget.chart",
        sourceUid: "uid-c1",
        parentUid: "p1",
        label: "子图",
        source: { uid: "uid-c1", name: "子图", type: "widget.chart", options: {} },
      },
    })
    const external = makeLayer("e1", { name: "独立图" })
    const source = [panel, child, external]

    // 1. Same-board copy of child preserves parentId, regenerates kit.sourceUid, keeps exact position, unlocks, applies customName.
    const sameBoardChild = buildCopiedBoardLayers({
      sourceLayers: source,
      targetBoardLayers: source,
      targetIds: ["c1"],
      isSameBoard: true,
      customName: "子图自定义副本",
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.ok(sameBoardChild)
    assert.equal(sameBoardChild.cloned.length, 1)
    assert.equal(sameBoardChild.cloned[0]!.name, "子图自定义副本")
    assert.equal(sameBoardChild.cloned[0]!.parentId, "p1")
    assert.equal(sameBoardChild.cloned[0]!.locked, false)
    assert.deepEqual(sameBoardChild.cloned[0]!.center, [1, 0, -1])
    assert.notEqual(sameBoardChild.cloned[0]!.kit?.sourceUid, "uid-c1")
    assert.equal(sameBoardChild.cloned[0]!.kit?.parentUid, "p1")
    assert.equal(sameBoardChild.cloned[0]!.kit?.label, "子图自定义副本")

    // 2. Cross-board copy of child detaches parentId and kit.parentUid.
    const crossChild = buildCopiedBoardLayers({
      sourceLayers: source,
      targetBoardLayers: [],
      targetIds: ["c1"],
      isSameBoard: false,
      customName: "跨看板副本",
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.ok(crossChild)
    assert.equal(crossChild.cloned[0]!.parentId, undefined)
    assert.equal(crossChild.cloned[0]!.kit?.parentUid, undefined)

    // 3. Cross-board copy of panel expands child subtree and remaps internal parent link.
    const crossPanel = buildCopiedBoardLayers({
      sourceLayers: source,
      targetBoardLayers: [],
      targetIds: ["p1"],
      isSameBoard: false,
      customName: "容器副本",
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.ok(crossPanel)
    assert.equal(crossPanel.cloned.length, 2)
    assert.deepEqual(crossPanel.clonedRootIds, [crossPanel.cloned[0]!.id])
    const [copiedPanel, copiedChild] = crossPanel.cloned
    assert.equal(copiedPanel!.name, "容器副本")
    assert.equal(copiedChild!.parentId, copiedPanel!.id)
    assert.equal(copiedChild!.kit?.parentUid, copiedPanel!.kit?.sourceUid)
    assert.notEqual(copiedChild!.kit?.sourceUid, "uid-c1")

    // 4. Capacity guard rejects partial copy when subtree exceeds maxLayers.
    const overflow = buildCopiedBoardLayers({
      sourceLayers: source,
      targetBoardLayers: [external],
      targetIds: ["p1"],
      isSameBoard: false,
      maxLayers: 2,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.equal(overflow, null)

    // 5. Multi-selecting both a panel and its child returns only the copied panel in clonedRootIds (no child duplicate).
    const bothSelected = buildCopiedBoardLayers({
      sourceLayers: source,
      targetBoardLayers: source,
      targetIds: ["p1", "c1"],
      isSameBoard: true,
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.ok(bothSelected)
    assert.equal(bothSelected.cloned.length, 2)
    assert.equal(bothSelected.clonedRootIds.length, 1)
    assert.equal(bothSelected.clonedRootIds[0], bothSelected.cloned[0]!.id)
    // Auto-renamed kit layers (multi-select or subtree children without customName) keep kit.label and kit.source.name synced.
    assert.equal(bothSelected.cloned[0]!.name, "容器 2")
    assert.equal(bothSelected.cloned[0]!.kit?.label, "容器 2")
    assert.equal(bothSelected.cloned[0]!.kit?.source?.name, "容器 2")
    assert.equal(bothSelected.cloned[1]!.name, "子图 2")
    assert.equal(bothSelected.cloned[1]!.kit?.label, "子图 2")
    assert.equal(bothSelected.cloned[1]!.kit?.source?.name, "子图 2")

    // 6. Kit-linked child (parentId omitted, linked via kit.parentUid) is also excluded from clonedRootIds when its parent is cloned.
    const kitParent = makeLayer("kp1", {
      name: "套件父",
      kit: {
        templateId: "k",
        widgetType: "widget.container",
        sourceUid: "ku-1",
        source: { uid: "ku-1", name: "套件父", type: "widget.container", options: {} },
      },
    })
    const kitChild = makeLayer("kc1", {
      name: "套件子",
      kit: {
        templateId: "k",
        widgetType: "widget.text",
        sourceUid: "ku-2",
        parentUid: "ku-1",
        source: { uid: "ku-2", name: "套件子", type: "widget.text", options: {} },
      },
    })
    const kitCopy = buildCopiedBoardLayers({
      sourceLayers: [kitParent, kitChild],
      targetBoardLayers: [],
      targetIds: ["kp1", "kc1"],
      isSameBoard: false,
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.ok(kitCopy)
    assert.equal(kitCopy.cloned.length, 2)
    assert.deepEqual(kitCopy.clonedRootIds, [kitCopy.cloned[0]!.id])
    assert.equal(kitCopy.cloned[1]!.kit?.parentUid, kitCopy.cloned[0]!.kit?.sourceUid)

    // 7. Empty targetIds returns null.
    const empty = buildCopiedBoardLayers({
      sourceLayers: source,
      targetBoardLayers: [],
      targetIds: [],
      isSameBoard: true,
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.equal(empty, null)

    // 8. Off-board widget center is preserved without clamping when copying (same-board and cross-board).
    const offBoard = makeLayer("off1", {
      name: "越界图",
      center: [-10.5, 0.25, 6.75],
      groupId: "legacy-g1",
      groupName: "旧分组",
      groupStack: [{ id: "legacy-outer", name: "外层旧分组" }],
    })
    const offSame = buildCopiedBoardLayers({
      sourceLayers: [offBoard],
      targetBoardLayers: [offBoard],
      targetIds: ["off1"],
      isSameBoard: true,
      customName: "越界图副本",
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.ok(offSame)
    assert.deepEqual(offSame.cloned[0]!.center, [-10.5, 0.25, 6.75])

    // 9. Cross-board copy preserves off-board center AND clears legacy groupId/groupName/groupStack.
    const offCross = buildCopiedBoardLayers({
      sourceLayers: [offBoard],
      targetBoardLayers: [],
      targetIds: ["off1"],
      isSameBoard: false,
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.ok(offCross)
    assert.deepEqual(offCross.cloned[0]!.center, [-10.5, 0.25, 6.75])
    assert.equal(offCross.cloned[0]!.groupId, undefined)
    assert.equal(offCross.cloned[0]!.groupName, undefined)
    assert.equal(offCross.cloned[0]!.groupStack, undefined)

    // Cross-board copy of a legacy-grouped kit subtree still links child -> parent via remapped kit UIDs after clearing groupId.
    const groupedKitParent = makeLayer("gkp", {
      groupId: "legacy-kit-g",
      groupName: "旧套件组",
      kit: {
        templateId: "k",
        widgetType: "widget.container",
        sourceUid: "gku-1",
        source: { uid: "gku-1", name: "父", type: "widget.container", options: {} },
      },
    })
    const groupedKitChild = makeLayer("gkc", {
      groupId: "legacy-kit-g",
      groupName: "旧套件组",
      kit: {
        templateId: "k",
        widgetType: "widget.text",
        sourceUid: "gku-2",
        parentUid: "gku-1",
        source: { uid: "gku-2", name: "子", type: "widget.text", options: {} },
      },
    })
    const groupedKitCross = buildCopiedBoardLayers({
      sourceLayers: [groupedKitParent, groupedKitChild],
      targetBoardLayers: [],
      targetIds: ["gkp"],
      isSameBoard: false,
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.ok(groupedKitCross)
    assert.equal(groupedKitCross.cloned.length, 2)
    assert.equal(groupedKitCross.cloned[0]!.groupId, undefined)
    assert.equal(groupedKitCross.cloned[1]!.groupId, undefined)
    assert.equal(groupedKitCross.cloned[1]!.kit?.parentUid, groupedKitCross.cloned[0]!.kit?.sourceUid)

    // Unnamed kit layer falling back to defaultLabel without customName keeps its distinct kit.label intact.
    const unnamedKit = makeLayer("uk1", {
      name: "",
      kit: {
        templateId: "k",
        widgetType: "widget.text",
        label: "模板默认标题",
        sourceUid: "uku-1",
        source: { uid: "uku-1", name: "模板默认标题", type: "widget.text", options: {} },
      },
    })
    const unnamedCopy = buildCopiedBoardLayers({
      sourceLayers: [unnamedKit],
      targetBoardLayers: [],
      targetIds: ["uk1"],
      isSameBoard: false,
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.ok(unnamedCopy)
    assert.equal(unnamedCopy.cloned[0]!.name, "图层")
    assert.equal(unnamedCopy.cloned[0]!.kit?.label, "模板默认标题")

    // 10. cloneLayersForPaste keeps default clamping when offset is non-zero, skips clamping when offset is 0, and honors clampToBoard: true.
    const pasteDefault = cloneLayersForPaste([offBoard], [], {
      isBoard: true,
      boardWidth: 16,
      boardHeight: 9,
      maxLayers: 10,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.deepEqual(pasteDefault[0]!.center, [-8, 0.25, 4.5])
    const pasteZero = cloneLayersForPaste([offBoard], [], {
      isBoard: true,
      boardWidth: 16,
      boardHeight: 9,
      maxLayers: 10,
      offset: 0,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.deepEqual(pasteZero[0]!.center, [-10.5, 0.25, 6.75])
    const pasteZeroClamped = cloneLayersForPaste([offBoard], [], {
      isBoard: true,
      boardWidth: 16,
      boardHeight: 9,
      maxLayers: 10,
      offset: 0,
      clampToBoard: true,
      defaultLabel: "图层",
      generateId: nextId,
      uniqueName,
      cloneInteractions,
    })
    assert.deepEqual(pasteZeroClamped[0]!.center, [-8, 0.25, 4.5])
  })

  it("syncs kit.label and kit.source.name via applyBoardLayerDisplayName and expands toggle IDs via expandBoardContextToggleIds", () => {
    const withKit = makeLayer("k1", {
      name: "原名",
      kit: {
        templateId: "tpl",
        widgetType: "widget.chart",
        label: "原名",
        sourceUid: "u1",
        source: { uid: "u1", name: "原名", type: "widget.chart", options: {} },
      },
    })
    const renamed = applyBoardLayerDisplayName(withKit, "新名")
    assert.equal(renamed.name, "新名")
    assert.equal(renamed.kit?.label, "新名")
    assert.equal(renamed.kit?.source?.name, "新名")
    assert.equal(withKit.name, "原名")
    assert.equal(withKit.kit?.label, "原名")
    assert.equal(withKit.kit?.source?.name, "原名")

    const noSourceKit = makeLayer("k2", {
      name: "A",
      kit: { templateId: "tpl", widgetType: "widget.chart", label: "A" } as unknown as EditableLayer["kit"],
    })
    const renamedNoSource = applyBoardLayerDisplayName(noSourceKit, "B")
    assert.equal(renamedNoSource.kit?.label, "B")
    assert.equal(renamedNoSource.kit?.source, undefined)

    const plain = makeLayer("p", { name: "普通" })
    assert.equal(applyBoardLayerDisplayName(plain, "改名").name, "改名")
    assert.equal(applyBoardLayerDisplayName(plain, "改名").kit, undefined)

    const panel = makePanel("panel")
    const panelChild = makeLayer("pc", { parentId: "panel" })
    const kitContainer = makeLayer("kc")
    const kitChild = makeLayer("kch")
    const nodeById = new Map([
      ["panel", { layer: panel, descendants: [panelChild] }],
      ["pc", { layer: panelChild, descendants: [] as EditableLayer[] }],
      ["kc", { layer: kitContainer, descendants: [kitChild] }],
      ["kch", { layer: kitChild, descendants: [] as EditableLayer[] }],
    ])
    assert.deepEqual(expandBoardContextToggleIds(["panel", "kc", "kch", "missing"], nodeById, true), [
      "panel",
      "kc",
      "kch",
      "missing",
    ])
    assert.deepEqual(expandBoardContextToggleIds(["panel", "kc"], nodeById, false), [
      "panel",
      "pc",
      "kc",
      "kch",
    ])
  })

  it("hit-tests canvas context targets with unlocked priority, locked fallback, rotation, mouseThrough, and group ancestry", () => {
    const widthPx = 1920
    const heightPx = 1080
    // Center of board in px is (960, 540). 1 board unit = 120 px.
    const bottom = makeLayer("bottom", { center: [0, 0, 0], size: [4, 1, 2] }) // 480x240 around (960,540)
    const lockedTop = makeLayer("lockedTop", { center: [0, 0, 0], size: [2, 1, 2], locked: true })
    const hiddenTop = makeLayer("hiddenTop", { center: [0, 0, 0], size: [6, 1, 6], hidden: true })
    const passThrough = makeLayer("pass", {
      center: [0, 0, 0],
      size: [6, 1, 6],
      widgetConfig: { mouseThrough: true },
    })

    // Empty corner -> null
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [bottom, lockedTop, hiddenTop, passThrough],
        selectedIds: [],
        localX: 20,
        localY: 20,
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
      }),
      null,
    )

    // Unlocked `bottom` beats `lockedTop` and skips `hiddenTop` + `mouseThrough`
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [bottom, lockedTop, hiddenTop, passThrough],
        selectedIds: [],
        localX: 960,
        localY: 540,
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
      }),
      "bottom",
    )

    // When only a locked layer is under cursor, falls back to it so 2-item unlock menu opens
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [lockedTop],
        selectedIds: [],
        localX: 960,
        localY: 540,
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
      }),
      "lockedTop",
    )

    // Rotated 90-degree thin bar (width 4 = 480px, height 1 = 120px -> becomes 120px wide, 480px tall)
    const rotated = makeLayer("rot", { center: [0, 0, 0], size: [4, 1, 1], rotation: 90 })
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [rotated],
        selectedIds: [],
        localX: 960,
        localY: 540 + 200,
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
      }),
      "rot",
    )
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [rotated],
        selectedIds: [],
        localX: 960 + 200,
        localY: 540,
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
      }),
      null,
    )

    // Group ancestry: unselected child resolves to panel; selected panel stays panel; selected child stays child.
    const panel = makePanel("panel", { center: [0, 0, 0], size: [4, 1, 4] })
    const child = makeLayer("child", { parentId: "panel", center: [0, 0, 0], size: [2, 1, 2] })
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [panel, child],
        selectedIds: [],
        localX: 960,
        localY: 540,
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
      }),
      "panel",
    )
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [panel, child],
        selectedIds: ["panel"],
        localX: 960,
        localY: 540,
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
      }),
      "panel",
    )
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [panel, child],
        selectedIds: ["child"],
        localX: 960,
        localY: 540,
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
      }),
      "child",
    )

    // Locked layer with mouseThrough must be skipped even in locked fallback.
    const lockedPass = makeLayer("lockedPass", {
      center: [0, 0, 0],
      size: [6, 1, 6],
      locked: true,
      widgetConfig: { mouseThrough: true },
    })
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [lockedPass],
        selectedIds: [],
        localX: 960,
        localY: 540,
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
      }),
      null,
    )

    // Clipped layer extending outside artboard bounds is not hit outside [0, widthPx] x [0, heightPx].
    const edgeLayer = makeLayer("edge", { center: [-8, 0, 0], size: [4, 1, 4] })
    const offsetVp: CanvasViewportMetrics = { originX: 100, originY: 100, scaleX: 1, scaleY: 1 }
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [edgeLayer],
        selectedIds: [],
        localX: 50,
        localY: 640,
        widthPx,
        heightPx,
        viewportMetrics: offsetVp,
      }),
      null,
    )
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [edgeLayer],
        selectedIds: [],
        localX: 150,
        localY: 640,
        widthPx,
        heightPx,
        viewportMetrics: offsetVp,
      }),
      "edge",
    )

    // WhaleTwin drag bar: unselected/unhovered never steals hits; unlocked chart above drag bar wins;
    // selected WhaleTwin drag bar protruding above artboard IS hit; locked drag bar is ignored.
    const whale = makeLayer("whale", {
      category: "3d",
      center: [0, 0, -2.5], // top edge at z = -4.5 -> boardY = 0
      size: [4, 1, 4],
    })
    const lockedWhale = makeLayer("whaleLocked", {
      category: "3d",
      center: [0, 0, -2.5],
      size: [4, 1, 4],
      locked: true,
    })
    const isWhale = (l: EditableLayer) => l.category === "3d"
    // Point at localY = 85 is 15px above board top (originY = 100), inside 30px drag bar.
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [whale],
        selectedIds: [],
        localX: 1060,
        localY: 85,
        widthPx,
        heightPx,
        viewportMetrics: offsetVp,
        stageWidth: 2200,
        stageHeight: 1400,
        isWhaleTwin: isWhale,
      }),
      null,
    )
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [whale],
        selectedIds: ["whale"],
        localX: 1060,
        localY: 85,
        widthPx,
        heightPx,
        viewportMetrics: offsetVp,
        stageWidth: 2200,
        stageHeight: 1400,
        isWhaleTwin: isWhale,
      }),
      "whale",
    )
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [whale],
        selectedIds: [],
        hoveredLayerId: "whale",
        localX: 1060,
        localY: 85,
        widthPx,
        heightPx,
        viewportMetrics: offsetVp,
        stageWidth: 2200,
        stageHeight: 1400,
        isWhaleTwin: isWhale,
      }),
      "whale",
    )
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [lockedWhale],
        selectedIds: ["whaleLocked"],
        localX: 1060,
        localY: 85,
        widthPx,
        heightPx,
        viewportMetrics: offsetVp,
        stageWidth: 2200,
        stageHeight: 1400,
        isWhaleTwin: isWhale,
      }),
      null,
    )
    // Chart directly above a selected WhaleTwin's drag bar (inside artboard) wins over the drag bar.
    const whaleMid = makeLayer("whaleMid", { category: "3d", center: [0, 0, 1], size: [4, 1, 2] }) // top at z=0 (boardY=540)
    const chartAbove = makeLayer("chartAbove", { center: [0, 0, -1], size: [4, 1, 2] }) // bottom at z=0 (boardY=540)
    assert.equal(
      hitTestCanvasContextLayer({
        layers: [chartAbove, whaleMid],
        selectedIds: ["whaleMid"],
        localX: 960,
        localY: 530, // 10px above whaleMid top, inside chartAbove
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
        isWhaleTwin: isWhale,
      }),
      "chartAbove",
    )
  })

  it("collects `选择图层` hierarchy across fore/active/back boards and collapses single active ancestor branch", () => {
    const widthPx = 1920
    const heightPx = 1080
    const foreLayer = makeLayer("f1", { name: "前景标题", center: [0, 0, 0], size: [4, 1, 4] })
    const panel = makePanel("p1", { name: "分组面板", center: [0, 0, 0], size: [2, 1, 2] })
    const child = makeLayer("c1", {
      name: "内部图表",
      parentId: "p1",
      center: [0, 0, 0],
      size: [4, 1, 4],
    })
    const hiddenChild = makeLayer("c-hidden", {
      name: "隐藏子项",
      parentId: "p1",
      hidden: true,
      center: [0, 0, 0],
      size: [4, 1, 4],
    })
    const backLayer = makeLayer("b1", { name: "背景底图", center: [0, 0, 0], size: [8, 1, 8] })
    const resolveName = (l: EditableLayer, i: number) => l.name ?? `图层 ${i + 1}`

    // When child is the active layer inside a single hit panel, collapse panel into breadcrumb `子看板1 > 分组面板`.
    const collapsed = collectCanvasHitLayerGroups({
      boards: [
        { role: "fore", id: "fore", name: "前景看板", layers: [foreLayer] },
        { role: "board", id: "b-main", name: "子看板1", layers: [panel, child, hiddenChild] },
        { role: "back", id: "back", name: "背景看板", layers: [backLayer] },
      ],
      activeRole: "board",
      activeBoardId: "b-main",
      activeLayerId: "c1",
      localX: 960,
      localY: 540,
      widthPx,
      heightPx,
      viewportMetrics: identityViewport,
      resolveName,
    })
    assert.deepEqual(
      collapsed.map((g) => g.crumbs),
      [["前景看板"], ["子看板1", "分组面板"], ["背景看板"]],
    )
    assert.deepEqual(
      collapsed[1]!.children.map((n) => n.layer.id),
      ["c1"],
    )

    // When child extends past panel bounds, clicking child area outside panel still surfaces child.
    const childOutside = collectCanvasHitLayerGroups({
      boards: [{ role: "board", id: "b-main", name: "子看板1", layers: [panel, child] }],
      activeRole: "board",
      activeBoardId: "b-main",
      activeLayerId: "p1",
      localX: 960 + 180,
      localY: 540,
      widthPx,
      heightPx,
      viewportMetrics: identityViewport,
      resolveName,
    })
    assert.equal(childOutside.length, 1)
    assert.equal(childOutside[0]!.children[0]!.layer.id, "p1")
    assert.equal(childOutside[0]!.children[0]!.children[0]!.layer.id, "c1")

    // Single leaf whose ID differs from activeLayerId is never dropped.
    const singleLeaf = collectCanvasHitLayerGroups({
      boards: [{ role: "board", id: "b-main", name: "子看板1", layers: [backLayer] }],
      activeRole: "board",
      activeBoardId: "b-main",
      activeLayerId: "other",
      localX: 960,
      localY: 540,
      widthPx,
      heightPx,
      viewportMetrics: identityViewport,
      resolveName,
    })
    assert.deepEqual(
      singleLeaf[0]!.children.map((n) => n.layer.id),
      ["b1"],
    )

    // Clicks outside artboard bounds return empty groups (e.g. protruding WhaleTwin drag bar).
    assert.deepEqual(
      collectCanvasHitLayerGroups({
        boards: [{ role: "board", id: "b-main", name: "子看板1", layers: [backLayer] }],
        activeRole: "board",
        activeBoardId: "b-main",
        activeLayerId: "b1",
        localX: -10,
        localY: 540,
        widthPx,
        heightPx,
        viewportMetrics: identityViewport,
        resolveName,
      }),
      [],
    )
  })

  it("enforces exact ShanHaiBi 4.7.14 CSS tokens, zero destructive red delete, and exact menu item parity", () => {
    const css = fs.readFileSync(path.join(editorSrcRoot, "index.css"), "utf8")
    for (const token of [
      ".shb-context-menu",
      "width: 130px;",
      "border: 1px solid #232427;",
      "border-radius: 0;",
      "background-color: #1e1e1e;",
      "height: 25px;",
      "line-height: 25px;",
      "font-size: 12px;",
      "padding: 0 10px;",
      "background-color: #1b2935;",
      "opacity: 0.25;",
      "margin: 2px 0;",
      "background-color: #545556;",
      ".shb-context-menu-sub",
      "border: 1px solid #545556;",
      "background-color: #2e2f33;",
      "max-height: 444px;",
      "max-width: min(280px, calc(100vw - 140px));",
      "padding-left: 10px;",
      "opacity: 0.35;",
    ]) {
      assert.ok(css.includes(token), `index.css missing ShanHaiBi token: ${token}`)
    }

    const layerListSrc = fs.readFileSync(path.join(editorSrcRoot, "components/LayerList.tsx"), "utf8")
    const viewportSrc = fs.readFileSync(
      path.join(editorSrcRoot, "components/EditorViewport.tsx"),
      "utf8",
    )

    // No destructive red delete styling inside LayerList or EditorViewport's context menu.
    assert.equal(layerListSrc.includes('variant="destructive"'), false)
    assert.equal(layerListSrc.includes("<ContextMenuContent>"), false, "All LayerList ContextMenuContent must use shb-context-menu")
    assert.equal(layerListSrc.includes("backdrop={!isTwinEditMode}"), false, "Root LayerList menu must use backdrop={board}")
    assert.equal(layerListSrc.includes("function expandMenuToggleIds"), false, "LayerList must share expandBoardContextToggleIds")
    assert.equal(viewportSrc.includes("const expandToggleTargetIds"), false, "EditorViewport must share expandBoardContextToggleIds")
    assert.equal(/<Sparkles[^>]*\/>\s*复制交互/.test(layerListSrc), false, "3D 复制交互 menu items must use Copy icon instead of Sparkles")
    const emptyBtnIdx = layerListSrc.indexOf('aria-label="选中当前看板"')
    assert.ok(emptyBtnIdx > 0)
    assert.equal(
      layerListSrc.slice(emptyBtnIdx - 120, emptyBtnIdx + 200).includes("ContextMenuTrigger"),
      false,
      "Empty space below LayerList must not wrap in a ContextMenu",
    )
    const captureStart = viewportSrc.indexOf("onContextMenuCapture={(event) => {")
    const captureEnd = viewportSrc.indexOf("className={cn(", captureStart)
    assert.ok(captureStart > 0 && captureEnd > captureStart)
    const captureBlock = viewportSrc.slice(captureStart, captureEnd)
    assert.ok(captureBlock.includes("isEditableTarget(event.target)"))
    assert.ok(captureBlock.includes("[data-popup-open],.twin-popup"))
    const sceneEditorSrc = fs.readFileSync(
      path.join(editorSrcRoot, "components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(sceneEditorSrc.includes("applyBoardLayerDisplayName(detached, trimmedNextName)"))
    const moveStart = sceneEditorSrc.indexOf("const handleMoveLayersToBoard =")
    const moveEnd = sceneEditorSrc.indexOf("const handleCopyLayersToBoard =", moveStart)
    assert.ok(moveStart > 0 && moveEnd > moveStart)
    assert.ok(
      sceneEditorSrc.slice(moveStart, moveEnd).includes("groupId: undefined, groupName: undefined, groupStack: undefined"),
      "handleMoveLayersToBoard must clear legacy groupId/groupName/groupStack on cross-board move",
    )
    const contextMenuUiSrc = fs.readFileSync(
      path.join(editorSrcRoot, "components/ui/context-menu.tsx"),
      "utf8",
    )
    const cmContentStart = contextMenuUiSrc.indexOf("function ContextMenuContent(")
    const cmContentEnd = contextMenuUiSrc.indexOf("function ContextMenuItem(", cmContentStart)
    assert.ok(cmContentStart > 0 && cmContentEnd > cmContentStart)
    assert.equal(
      contextMenuUiSrc.slice(cmContentStart, cmContentEnd).includes("slide-in-from-"),
      false,
      "ContextMenuContent must not slide across the cursor on open (prevents macOS right-click self-selection)",
    )
    assert.ok(
      layerListSrc.includes("disabled={disabled || camFolderLocked || !onUpdateTwinScene}"),
      "Locked non-main camera 解锁 menu item must be disabled when parent 相机 folder is locked",
    )
    assert.equal(
      layerListSrc.includes("isBlockedByExternalAncestor"),
      false,
      "LayerList must use shared isToggleBlockedByExternalAncestor",
    )
    assert.equal(
      viewportSrc.includes("isBlockedByExternalAncestor"),
      false,
      "EditorViewport must use shared isToggleBlockedByExternalAncestor",
    )
    const llSubMatches = layerListSrc.match(/<ContextMenuSubContent\b/g) ?? []
    const llPortalMatches = layerListSrc.match(/<ContextMenuPortal>\s*<ContextMenuSubContent\b/g) ?? []
    assert.equal(llSubMatches.length, llPortalMatches.length, "All LayerList ContextMenuSubContent must be wrapped in ContextMenuPortal")
    const llMenuAnchor = layerListSrc.indexOf("{board && effectiveLocked ? (")
    const llMenuStart = layerListSrc.lastIndexOf("<ContextMenuContent", llMenuAnchor)
    const llMenuEnd = layerListSrc.indexOf("</ContextMenuContent>", llMenuAnchor)
    assert.ok(llMenuStart > 0 && llMenuEnd > llMenuStart)
    const llMenuBlock = layerListSrc.slice(llMenuStart, llMenuEnd)
    assert.equal(llMenuBlock.includes("进入 3D 模型图层"), false)
    assert.equal(llMenuBlock.includes("选择图层"), false)
    let prevLlIdx = -1
    for (const label of [
      "重新加载",
      "进入编辑",
      "重命名",
      "删除",
      "移动组件",
      "复制组件",
      "复制交互",
      "复制样式",
      "添加到资产库",
      "成组",
      "移入到分组",
      "合并到分组",
      "取消分组",
      "折叠所有",
      "展开所有",
      "置于顶层",
      "置于底层",
      "上移一层",
      "下移一层",
    ]) {
      const idx = llMenuBlock.indexOf(label)
      assert.ok(idx > prevLlIdx, `LayerList 2D context menu missing or misordered item: ${label}`)
      prevLlIdx = idx
    }

    const vpMenuStart = viewportSrc.indexOf('<ContextMenuContent className="shb-context-menu"')
    const vpMenuEnd = viewportSrc.indexOf("</ContextMenuContent>", vpMenuStart)
    assert.ok(vpMenuStart > 0 && vpMenuEnd > vpMenuStart)
    const vpMenuBlock = viewportSrc.slice(vpMenuStart, vpMenuEnd)
    assert.equal(vpMenuBlock.includes('variant="destructive"'), false)

    // Required ShanHaiBi WidgetContextMenu items in exact order on canvas.
    const expectedOrder = [
      "重新加载",
      "进入编辑",
      "重命名",
      "删除",
      "隐藏",
      "锁定",
      "移动组件",
      "复制组件",
      "复制交互",
      "复制样式",
      "添加到资产库",
      "成组",
      "移入到分组",
      "合并到分组",
      "取消分组",
      "选择图层",
      "置于顶层",
      "置于底层",
      "上移一层",
      "下移一层",
    ]
    let prevIdx = -1
    for (const label of expectedOrder) {
      const idx = vpMenuBlock.indexOf(label, prevIdx + 1)
      assert.ok(idx > prevIdx, `Canvas context menu missing or misordered item: ${label}`)
      prevIdx = idx
    }

    // Canvas menu omits layer-tree-only and legacy non-ShanHaiBi items.
    for (const forbidden of [
      "折叠所有",
      "展开所有",
      "水平居中",
      "垂直居中",
      "进入3D编辑",
      "最佳显示比例",
      "显示网格",
      "背景设置",
    ]) {
      assert.equal(vpMenuBlock.includes(forbidden), false, `Canvas menu must not contain: ${forbidden}`)
    }

    // LayerList renders cleanly via SSR without throwing.
    const html = renderToStaticMarkup(
      React.createElement(LayerList, {
        layers: [makeLayer("l1", { name: "基础时间" })],
        board: true,
        boardName: "子看板1",
        projectName: "测试项目",
        currentBoardId: "b1",
        copyTargetBoards: [{ id: "b1", name: "子看板1" }],
        onSelect: noop,
        onUpdate: noop,
        onDuplicate: noop,
        onRemove: noop,
        onMove: noop,
      }),
    )
    assert.ok(html.includes("基础时间"))

    // WidgetActionDialogs renders copy dialog without throwing when closed.
    const closedDialogs = renderToStaticMarkup(
      React.createElement(WidgetActionDialogs, {
        moveTargetBoards: [],
        copyTargetBoards: [],
        transferDialog: null,
        onTransferDialogChange: noop,
        groupDialog: null,
        onGroupDialogChange: noop,
      }),
    )
    assert.equal(closedDialogs, "")
  })
})
