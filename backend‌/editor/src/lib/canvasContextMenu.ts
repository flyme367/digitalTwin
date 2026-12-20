import { boardHeight, boardWidth } from "@/lib/boardGeometry"
import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import { cloneLayersForPaste } from "@/lib/layerGroups"
import {
  expandLayerSelection,
  isBoardGroupPanel,
  resolveLayerEffectiveStates,
  resolveLayerParents,
} from "@/lib/layerHierarchy"

export type BoardContextRole = "fore" | "board" | "back"

export type BoardLayerGroupMenuState = {
  targetIds: string[]
  candidateGroups: Array<{ id: string; name: string }>
  canMoveToBoard: boolean
  canMoveToGroup: boolean
  canMergeToGroup: boolean
}

export type CanvasViewportMetrics = {
  originX: number
  originY: number
  scaleX: number
  scaleY: number
}

export type CanvasSelectLayerBoard = {
  role: BoardContextRole
  id: string
  name: string
  layers: readonly EditableLayer[]
}

export type CanvasSelectLayerNode = {
  layer: EditableLayer
  name: string
  children: CanvasSelectLayerNode[]
}

export type CanvasSelectLayerGroup = {
  role: BoardContextRole
  boardId: string
  crumbs: string[]
  children: CanvasSelectLayerNode[]
}

/** Resolve target layer IDs for a context menu action, keeping multi-selection when clicked inside it. */
export function resolveBoardContextMenuTargets(
  layerId: string,
  selectedSet: ReadonlySet<string>,
): { targetIds: string[]; isMulti: boolean } {
  const targetIds = selectedSet.has(layerId) ? [...selectedSet] : [layerId]
  return { targetIds, isMulti: targetIds.length > 1 }
}

/** Whether a layer's locked/hidden state is enforced by a `分组面板` ancestor outside `targetIdSet`. */
export function isBlockedByExternalAncestor(
  layerId: string,
  flag: "locked" | "hidden",
  parents: ReadonlyMap<string, string>,
  layerById: ReadonlyMap<string, EditableLayer>,
  targetIdSet: ReadonlySet<string>,
): boolean {
  let cursor = parents.get(layerId)
  const seen = new Set<string>([layerId])
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const ancestor = layerById.get(cursor)
    if (isBoardGroupPanel(ancestor) && ancestor?.[flag] && !targetIdSet.has(cursor)) {
      return true
    }
    cursor = parents.get(cursor)
  }
  return false
}

/** Whether every target layer currently in `flag` state is blocked by a `分组面板` ancestor outside `targetIds`. */
export function isToggleBlockedByExternalAncestor(
  targetIds: readonly string[],
  flag: "locked" | "hidden",
  effectiveStates: ReadonlyMap<string, { hidden: boolean; locked: boolean }>,
  parents: ReadonlyMap<string, string>,
  layerById: ReadonlyMap<string, EditableLayer>,
): boolean {
  const activeIds = targetIds.filter(
    (id) => effectiveStates.get(id)?.[flag] ?? Boolean(layerById.get(id)?.[flag]),
  )
  if (activeIds.length === 0) return false
  const targetIdSet = new Set(targetIds)
  return activeIds.every((id) =>
    isBlockedByExternalAncestor(id, flag, parents, layerById, targetIdSet),
  )
}

/** Resolve enabled state and valid target groups for board move/merge actions. */
export function resolveBoardLayerGroupMenuState(opts: {
  layer: EditableLayer
  selectedSet: ReadonlySet<string>
  existingBoardGroups: ReadonlyArray<{ id: string; name: string }>
  nodeById: ReadonlyMap<string, { layer: EditableLayer; descendants: EditableLayer[] }>
  effectiveStates: ReadonlyMap<string, { hidden: boolean; locked: boolean }>
  board: boolean
  moveTargetBoards: ReadonlyArray<{ id: string; name: string }>
  canGroup: boolean
  hasGroupSelection: boolean
  hasMoveToGroup: boolean
  hasMoveLayersToBoard: boolean
}): BoardLayerGroupMenuState {
  const {
    layer,
    selectedSet,
    existingBoardGroups,
    nodeById,
    effectiveStates,
    board,
    moveTargetBoards,
    canGroup,
    hasGroupSelection,
    hasMoveToGroup,
    hasMoveLayersToBoard,
  } = opts
  const { targetIds } = resolveBoardContextMenuTargets(layer.id, selectedSet)
  const forbidden = new Set(targetIds)
  for (const id of targetIds) {
    for (const descendant of nodeById.get(id)?.descendants ?? []) forbidden.add(descendant.id)
  }
  const candidateGroups = existingBoardGroups.filter((group) => {
    if (forbidden.has(group.id) || effectiveStates.get(group.id)?.locked) return false
    return !targetIds.every((id) => {
      const item = nodeById.get(id)?.layer
      return item?.parentId === group.id || item?.groupId === group.id
    })
  })
  const effectiveLocked = effectiveStates.get(layer.id)?.locked ?? Boolean(layer.locked)
  const allTargetsLocked = targetIds.every(
    (id) => effectiveStates.get(id)?.locked ?? Boolean(nodeById.get(id)?.layer.locked),
  )
  const canMoveToBoard =
    hasMoveLayersToBoard && moveTargetBoards.length > 0 && !effectiveLocked
  const canMoveToGroup =
    !effectiveLocked && hasMoveToGroup && candidateGroups.length > 0 && !allTargetsLocked
  const canMergeToGroup = board
    ? !effectiveLocked && hasMoveToGroup && candidateGroups.length > 0 && !allTargetsLocked
    : canGroup && hasGroupSelection
  return { targetIds, candidateGroups, canMoveToBoard, canMoveToGroup, canMergeToGroup }
}

/** Whether any selected layer is a container with visible children (matches ShanHaiBi fold/expand guard). */
export function canCollapseOrExpandSelection(
  targetIds: readonly string[],
  nodeById: ReadonlyMap<string, { children: ReadonlyArray<unknown> }>,
): boolean {
  return targetIds.some((id) => (nodeById.get(id)?.children.length ?? 0) > 0)
}

/** Expand visibility/lock toggle targets to descendants for non-panel containers (board `分组面板` inherits via effective state). */
export function expandBoardContextToggleIds(
  targetIds: readonly string[],
  nodeById: ReadonlyMap<string, { layer: EditableLayer; descendants: ReadonlyArray<EditableLayer> }>,
  board: boolean,
): string[] {
  const ids = new Set<string>()
  for (const id of targetIds) {
    ids.add(id)
    const entry = nodeById.get(id)
    if (entry && entry.descendants.length > 0 && !(board && isBoardGroupPanel(entry.layer))) {
      for (const desc of entry.descendants) ids.add(desc.id)
    }
  }
  return [...ids]
}

/** Update a layer's display name together with its mirrored `kit.label` and `kit.source.name` metadata. */
export function applyBoardLayerDisplayName(layer: EditableLayer, nextName: string): EditableLayer {
  if (!layer.kit) {
    return { ...layer, name: nextName }
  }
  return {
    ...layer,
    name: nextName,
    kit: {
      ...layer.kit,
      label: nextName,
      ...(layer.kit.source
        ? {
            source: {
              ...layer.kit.source,
              name: nextName,
            },
          }
        : {}),
    },
  }
}

/** Format display text for the source widget(s) in copy/move/group dialogs. */
export function formatWidgetBatchLabel(
  layers: readonly EditableLayer[],
  targetIds: readonly string[],
  fallbackName: string,
  resolveName: (layer: EditableLayer, index: number) => string,
): string {
  if (targetIds.length <= 1) return fallbackName
  const firstId = targetIds[0]
  const firstIndex = layers.findIndex((item) => item.id === firstId)
  const firstName =
    firstIndex >= 0 ? resolveName(layers[firstIndex]!, firstIndex) : fallbackName
  return `${firstName} 等${targetIds.length}个组件`
}

/** Default copied widget name used by ShanHaiBi's `复制组件` dialog (`副本` -> `副本1` -> `副本2`). */
export function defaultCopyWidgetName(name: string): string {
  const base = name.trim() || "组件"
  const match = base.match(/副本(\d+)?$/)
  if (match) {
    const next = match[1] ? Number.parseInt(match[1], 10) + 1 : 1
    const suffix = `副本${next}`
    const stem = base.slice(0, base.length - match[0].length)
    const maxStem = Math.max(0, 120 - Array.from(suffix).length)
    return `${Array.from(stem).slice(0, maxStem).join("")}${suffix}`
  }
  return `${Array.from(base).slice(0, 118).join("")}副本`
}

/** Build cloned layers for the `复制组件` dialog (supports same-board, cross-board, groups, and custom name). */
export function buildCopiedBoardLayers(opts: {
  sourceLayers: readonly EditableLayer[]
  targetBoardLayers: EditableLayer[]
  targetIds: readonly string[]
  isSameBoard: boolean
  customName?: string
  maxLayers: number
  defaultLabel: string
  generateId: () => string
  uniqueName: (existing: EditableLayer[], base: string) => string
  cloneInteractions: (
    rules: InteractionRule[] | undefined,
    idMap: Map<string, string>,
  ) => InteractionRule[] | undefined
}): { cloned: EditableLayer[]; clonedRootIds: string[] } | null {
  const {
    sourceLayers,
    targetBoardLayers,
    targetIds,
    isSameBoard,
    customName,
    maxLayers,
    defaultLabel,
    generateId,
    uniqueName,
    cloneInteractions,
  } = opts
  const mutableSource = [...sourceLayers]
  const expanded = expandLayerSelection(mutableSource, targetIds)
  if (expanded.length === 0) return null
  if (targetBoardLayers.length + expanded.length > maxLayers) return null

  const cloned = cloneLayersForPaste(expanded, targetBoardLayers, {
    isBoard: true,
    boardWidth,
    boardHeight,
    maxLayers,
    offset: 0,
    clampToBoard: false,
    defaultLabel,
    generateId,
    uniqueName,
    cloneInteractions,
  })
  if (cloned.length !== expanded.length) return null

  const parents = resolveLayerParents(mutableSource)
  const expandedIdSet = new Set(expanded.map((layer) => layer.id))
  const kitUidMap = new Map<string, string>()
  for (const src of expanded) {
    if (src.kit?.sourceUid && !kitUidMap.has(src.kit.sourceUid)) {
      kitUidMap.set(src.kit.sourceUid, generateId())
    }
  }

  const trimmedCustom = targetIds.length === 1 ? customName?.trim() : undefined
  const clonedRootIds: string[] = []

  const finalized = cloned.map((layer, idx) => {
    const src = expanded[idx]!
    const resolvedParent = parents.get(src.id)
    const isRoot =
      (!resolvedParent || !expandedIdSet.has(resolvedParent)) &&
      (!src.parentId || !expandedIdSet.has(src.parentId))
    if (isRoot) {
      clonedRootIds.push(layer.id)
    }
    const isCustomRenamed = Boolean(trimmedCustom && src.id === targetIds[0])
    const nextName = isCustomRenamed ? trimmedCustom! : layer.name
    const nextParentId = isSameBoard
      ? layer.parentId
      : isRoot
        ? undefined
        : layer.parentId

    let nextKit = layer.kit
    if (nextKit) {
      const remappedSourceUid = nextKit.sourceUid
        ? (kitUidMap.get(nextKit.sourceUid) ?? nextKit.sourceUid)
        : undefined
      const remappedParentUid = nextKit.parentUid
        ? kitUidMap.get(nextKit.parentUid) ?? (isSameBoard ? nextKit.parentUid : undefined)
        : undefined
      nextKit = {
        ...nextKit,
        ...(remappedSourceUid ? { sourceUid: remappedSourceUid } : {}),
        parentUid: remappedParentUid,
        ...(nextKit.source
          ? {
              source: {
                ...nextKit.source,
                ...(remappedSourceUid ? { uid: remappedSourceUid } : {}),
              },
            }
          : {}),
      }
    }

    const updated: EditableLayer = {
      ...layer,
      parentId: nextParentId,
      ...(!isSameBoard ? { groupId: undefined, groupName: undefined, groupStack: undefined } : {}),
      ...(nextKit ? { kit: nextKit } : {}),
    }
    return nextName !== undefined &&
      (isCustomRenamed || (Boolean(src.name?.trim()) && nextName !== src.name))
      ? applyBoardLayerDisplayName(updated, nextName)
      : { ...updated, name: nextName }
  })

  return { cloned: finalized, clonedRootIds }
}

function rotatePointAround(
  px: number,
  py: number,
  cx: number,
  cy: number,
  angleRad: number,
): [number, number] {
  if (!angleRad) return [px, py]
  const dx = px - cx
  const dy = py - cy
  const sin = Math.sin(angleRad)
  const cos = Math.cos(angleRad)
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos]
}

export function computeBoardLayerViewportRect(
  layer: EditableLayer,
  widthPx: number,
  heightPx: number,
  vp: CanvasViewportMetrics,
): { vpX: number; vpY: number; vpW: number; vpH: number } {
  const sx = Math.max(1e-4, widthPx / boardWidth)
  const sy = Math.max(1e-4, heightPx / boardHeight)
  const rectX = (layer.center[0] - layer.size[0] / 2 + boardWidth / 2) * sx
  const rectY = (layer.center[2] - layer.size[2] / 2 + boardHeight / 2) * sy
  const rectW = Math.max(1, layer.size[0] * sx)
  const rectH = Math.max(1, layer.size[2] * sy)
  return {
    vpX: vp.originX + rectX * vp.scaleX,
    vpY: vp.originY + rectY * vp.scaleY,
    vpW: rectW * vp.scaleX,
    vpH: rectH * vp.scaleY,
  }
}

export function isPointInsideRotatedBoardLayer(
  layer: EditableLayer,
  localX: number,
  localY: number,
  widthPx: number,
  heightPx: number,
  vp: CanvasViewportMetrics,
): boolean {
  const { vpX, vpY, vpW, vpH } = computeBoardLayerViewportRect(layer, widthPx, heightPx, vp)
  const [lx, ly] = rotatePointAround(
    localX,
    localY,
    vpX + vpW / 2,
    vpY + vpH / 2,
    -((layer.rotation ?? 0) * Math.PI) / 180,
  )
  return lx >= vpX && lx <= vpX + vpW && ly >= vpY && ly <= vpY + vpH
}

function isPointInsideBoardDragBar(
  layer: EditableLayer,
  localX: number,
  localY: number,
  widthPx: number,
  heightPx: number,
  vp: CanvasViewportMetrics,
): boolean {
  const { vpX, vpY, vpW, vpH } = computeBoardLayerViewportRect(layer, widthPx, heightPx, vp)
  const barH = Math.min(30, Math.max(16, 30 * vp.scaleY))
  const [lx, ly] = rotatePointAround(
    localX,
    localY,
    vpX + vpW / 2,
    vpY + vpH / 2,
    -((layer.rotation ?? 0) * Math.PI) / 180,
  )
  return lx >= vpX && lx <= vpX + vpW && ly >= vpY - barH && ly <= vpY
}

function isPointInsideBoardBounds(
  localX: number,
  localY: number,
  widthPx: number,
  heightPx: number,
  vp: CanvasViewportMetrics,
): boolean {
  const boardX = (localX - vp.originX) / Math.max(1e-4, vp.scaleX)
  const boardY = (localY - vp.originY) / Math.max(1e-4, vp.scaleY)
  return boardX >= 0 && boardY >= 0 && boardX <= widthPx && boardY <= heightPx
}

function resolveTopmostAncestor(parents: ReadonlyMap<string, string>, layerId: string): string {
  let cursor = layerId
  const seen = new Set<string>([layerId])
  while (true) {
    const parent = parents.get(cursor)
    if (!parent || seen.has(parent)) return cursor
    seen.add(parent)
    cursor = parent
  }
}

/** Hit-test the canvas layer targeted by a 2D right-click. Prefers unlocked body hits, then active WhaleTwin drag bar, then locked fallback. */
export function hitTestCanvasContextLayer(params: {
  layers: readonly EditableLayer[]
  selectedIds: readonly string[]
  hoveredLayerId?: string | null
  localX: number
  localY: number
  widthPx: number
  heightPx: number
  viewportMetrics: CanvasViewportMetrics
  stageWidth?: number
  stageHeight?: number
  isWhaleTwin?: (layer: EditableLayer) => boolean
}): string | null {
  const {
    layers,
    selectedIds,
    hoveredLayerId = null,
    localX,
    localY,
    widthPx,
    heightPx,
    viewportMetrics,
    stageWidth,
    stageHeight,
    isWhaleTwin,
  } = params
  const effectiveStates = resolveLayerEffectiveStates(layers)
  const parents = resolveLayerParents(layers)
  const insideBoard = isPointInsideBoardBounds(
    localX,
    localY,
    widthPx,
    heightPx,
    viewportMetrics,
  )

  let unlockedHit: string | null = null
  let lockedHit: string | null = null
  if (insideBoard) {
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      const layer = layers[i]!
      const state = effectiveStates.get(layer.id)
      if (state?.hidden || layer.widgetConfig?.mouseThrough) continue
      if (!isPointInsideRotatedBoardLayer(layer, localX, localY, widthPx, heightPx, viewportMetrics)) {
        continue
      }
      if (!state?.locked) {
        unlockedHit = layer.id
        break
      }
      if (lockedHit === null) {
        lockedHit = layer.id
      }
    }
  }

  // Match engine-rs `surface.rs`: only check top drag bars on selected/hovered unlocked WhaleTwin layers
  // after unlocked body hit-testing (drag bars may protrude above the artboard edge).
  let dragBarHit: string | null = null
  const insideStage =
    (stageWidth === undefined || (localX >= 0 && localX <= stageWidth)) &&
    (stageHeight === undefined || (localY >= 0 && localY <= stageHeight))
  if (!unlockedHit && isWhaleTwin && insideStage) {
    const selectedSet = new Set(selectedIds)
    const matchesDragBar = (layer: EditableLayer): boolean => {
      const state = effectiveStates.get(layer.id)
      if (state?.hidden || state?.locked || layer.widgetConfig?.mouseThrough || !isWhaleTwin(layer)) {
        return false
      }
      return isPointInsideBoardDragBar(layer, localX, localY, widthPx, heightPx, viewportMetrics)
    }
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      const layer = layers[i]!
      if (selectedSet.has(layer.id) && matchesDragBar(layer)) {
        dragBarHit = layer.id
        break
      }
    }
    if (!dragBarHit && hoveredLayerId) {
      const hovered = layers.find((layer) => layer.id === hoveredLayerId)
      if (hovered && matchesDragBar(hovered)) {
        dragBarHit = hovered.id
      }
    }
  }

  const rawHit = unlockedHit ?? dragBarHit ?? lockedHit
  if (!rawHit) return null

  if (selectedIds.includes(rawHit)) return rawHit
  let cursor = parents.get(rawHit)
  const seen = new Set<string>([rawHit])
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    if (selectedIds.includes(cursor)) return cursor
    cursor = parents.get(cursor)
  }
  return resolveTopmostAncestor(parents, rawHit)
}

function collapseSingleBranch(
  nodes: CanvasSelectLayerNode[],
  activeLayerId: string | undefined,
): { crumbs: string[]; children: CanvasSelectLayerNode[] } {
  if (
    nodes.length !== 1 ||
    nodes[0]!.layer.id === activeLayerId ||
    nodes[0]!.children.length === 0
  ) {
    return { crumbs: [], children: nodes }
  }
  const nested = collapseSingleBranch(nodes[0]!.children, activeLayerId)
  return { crumbs: [nodes[0]!.name, ...nested.crumbs], children: nested.children }
}

/** Collect visible layers under the cursor across fore/active/back boards for `选择图层`. */
export function collectCanvasHitLayerGroups(params: {
  boards: readonly CanvasSelectLayerBoard[]
  activeRole: BoardContextRole
  activeBoardId: string
  activeLayerId?: string
  localX: number
  localY: number
  widthPx: number
  heightPx: number
  viewportMetrics: CanvasViewportMetrics
  resolveName: (layer: EditableLayer, index: number) => string
}): CanvasSelectLayerGroup[] {
  const {
    boards,
    activeRole,
    activeBoardId,
    activeLayerId,
    localX,
    localY,
    widthPx,
    heightPx,
    viewportMetrics,
    resolveName,
  } = params
  const groups: CanvasSelectLayerGroup[] = []
  if (!isPointInsideBoardBounds(localX, localY, widthPx, heightPx, viewportMetrics)) {
    return groups
  }

  for (const boardEntry of boards) {
    const { layers } = boardEntry
    if (layers.length === 0) continue
    const effectiveStates = resolveLayerEffectiveStates(layers)
    const parents = resolveLayerParents(layers)
    const childrenByParent = new Map<string, number[]>()
    const rootIndices: number[] = []
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      const layer = layers[i]!
      const parentId = parents.get(layer.id)
      if (parentId) {
        const list = childrenByParent.get(parentId) ?? []
        list.push(i)
        childrenByParent.set(parentId, list)
      } else {
        rootIndices.push(i)
      }
    }

    const buildHitNodes = (indices: readonly number[]): CanvasSelectLayerNode[] => {
      const out: CanvasSelectLayerNode[] = []
      for (const idx of indices) {
        const layer = layers[idx]!
        if (effectiveStates.get(layer.id)?.hidden) continue
        const childHits = buildHitNodes(childrenByParent.get(layer.id) ?? [])
        const selfHit = isPointInsideRotatedBoardLayer(
          layer,
          localX,
          localY,
          widthPx,
          heightPx,
          viewportMetrics,
        )
        if (selfHit || childHits.length > 0) {
          out.push({
            layer,
            name: resolveName(layer, idx),
            children: childHits,
          })
        }
      }
      return out
    }

    const hits = buildHitNodes(rootIndices)
    if (hits.length === 0) continue

    const crumbs = [boardEntry.name]
    let children = hits
    if (boardEntry.role === activeRole && boardEntry.id === activeBoardId) {
      const collapsed = collapseSingleBranch(hits, activeLayerId)
      crumbs.push(...collapsed.crumbs)
      children = collapsed.children
    }
    groups.push({
      role: boardEntry.role,
      boardId: boardEntry.id,
      crumbs,
      children,
    })
  }

  return groups
}
