import type { EditableLayer } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"
import {
  BOARD_GROUP_PANEL_PRESET_ID,
  collectLayerDescendants,
  isBoardGroupPanel,
  resolveLayerEffectiveStates,
  resolveLayerParents,
} from "@/lib/layerHierarchy"

/** Keep the panel's top-left corner fixed while changing its dimensions. */
export function resizeBoardPanel(
  center: Vector,
  size: Vector,
  axis: 0 | 2,
  value: number,
  keepRatio: boolean,
): { center: Vector; size: Vector } {
  const nextSize: Vector = [...size]
  nextSize[axis] = value
  const otherAxis = axis === 0 ? 2 : 0
  if (keepRatio && size[axis] > 0) nextSize[otherAxis] = size[otherAxis] * value / size[axis]
  return {
    center: [center[0] + (nextSize[0] - size[0]) / 2, center[1], center[2] + (nextSize[2] - size[2]) / 2],
    size: nextSize,
  }
}

/** Children follow the panel's top-left corner rather than its changing center. */
export function boardPanelContentTranslation(
  layer: EditableLayer,
  patch: Partial<Pick<EditableLayer, "center" | "size">>,
): [number, number] {
  const center = patch.center ?? layer.center
  const size = patch.size ?? layer.size
  return [
    center[0] - layer.center[0] - (size[0] - layer.size[0]) / 2,
    center[2] - layer.center[2] - (size[2] - layer.size[2]) / 2,
  ]
}

/** Create the persistent panel used by the reference editor's “成组” command. */
export function wrapLayersInBoardPanel(
  layers: EditableLayer[],
  selectedIds: readonly string[],
  groupId: string,
): { layers: EditableLayer[]; groupId: string; memberIds: string[] } | null {
  if (!groupId || layers.some((layer) => layer.id === groupId)) return null
  const parents = resolveLayerParents(layers)
  const effectiveStates = resolveLayerEffectiveStates(layers)
  const isEffectivelyLocked = (layer: EditableLayer) =>
    Boolean(layer.locked || effectiveStates.get(layer.id)?.locked)
  const selected = new Set(
    layers.filter((layer) => selectedIds.includes(layer.id) && !isEffectivelyLocked(layer)).map((layer) => layer.id),
  )
  const roots = layers.filter((layer) => {
    if (!selected.has(layer.id)) return false
    let parent = parents.get(layer.id)
    while (parent) {
      if (selected.has(parent)) return false
      parent = parents.get(parent)
    }
    return true
  })
  if (roots.length === 0) return null

  // Find the closest shared container so grouping nested items does not detach them.
  const ancestorChains = roots.map((layer) => {
    const chain: string[] = []
    let parent = parents.get(layer.id)
    while (parent) {
      chain.push(parent)
      parent = parents.get(parent)
    }
    return chain
  })
  const parentId = ancestorChains[0]?.find((id) => ancestorChains.every((chain) => chain.includes(id)))

  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const layer of roots) {
    const angle = (layer.rotation ?? 0) * Math.PI / 180
    const cos = Math.abs(Math.cos(angle))
    const sin = Math.abs(Math.sin(angle))
    const halfWidth = (Math.abs(layer.size[0]) * cos + Math.abs(layer.size[2]) * sin) / 2
    const halfHeight = (Math.abs(layer.size[0]) * sin + Math.abs(layer.size[2]) * cos) / 2
    minX = Math.min(minX, layer.center[0] - halfWidth)
    maxX = Math.max(maxX, layer.center[0] + halfWidth)
    minZ = Math.min(minZ, layer.center[2] - halfHeight)
    maxZ = Math.max(maxZ, layer.center[2] + halfHeight)
  }
  const panel: EditableLayer = {
    id: groupId,
    name: "分组面板",
    category: "suite",
    presetId: BOARD_GROUP_PANEL_PRESET_ID,
    center: [(minX + maxX) / 2, roots[0]!.center[1], (minZ + maxZ) / 2],
    size: [Math.max(maxX - minX, 0.001), 1, Math.max(maxZ - minZ, 0.001)],
    color: [0, 0, 0],
    ...(parentId ? { parentId } : {}),
    kit: {
      templateId: "local:board-group-panel",
      widgetType: "widget.group.panel",
      sourceUid: groupId,
      source: { uid: groupId, name: "分组面板", type: "widget.group.panel", options: {} },
      transparentBg: true,
    },
  }
  const rootIds = new Set(roots.map((layer) => layer.id))
  const insertAt = layers.findIndex((layer) => rootIds.has(layer.id))
  const nextLayers = layers.map((layer) => rootIds.has(layer.id) ? { ...layer, parentId: groupId } : layer)
  nextLayers.splice(insertAt, 0, panel)
  return { layers: nextLayers, groupId, memberIds: roots.map((layer) => layer.id) }
}

/** Move whole subtrees into an existing panel without creating parent cycles (`DEF-BOARD-12` / `DEF-BOARD-13`). */
export function moveLayersIntoBoardPanel(
  layers: EditableLayer[],
  selectedIds: readonly string[],
  panelId: string,
): EditableLayer[] {
  const panel = layers.find((layer) => layer.id === panelId)
  const effectiveStates = resolveLayerEffectiveStates(layers)
  const isEffectivelyLocked = (layer: EditableLayer | undefined) =>
    Boolean(layer && (layer.locked || effectiveStates.get(layer.id)?.locked))
  if (!isBoardGroupPanel(panel) || isEffectivelyLocked(panel)) return layers
  const selected = new Set(selectedIds)
  const parents = resolveLayerParents(layers)
  const movable = new Set<string>()
  for (const layer of layers) {
    if (
      !selected.has(layer.id) ||
      isEffectivelyLocked(layer) ||
      layer.id === panelId ||
      parents.get(layer.id) === panelId
    ) {
      continue
    }
    if (collectLayerDescendants(layers, layer.id).includes(panelId)) continue
    let ancestor = parents.get(layer.id)
    let selectedAncestor = false
    while (ancestor) {
      if (selected.has(ancestor)) { selectedAncestor = true; break }
      ancestor = parents.get(ancestor)
    }
    if (!selectedAncestor) movable.add(layer.id)
  }
  if (movable.size === 0) return layers

  // Collect moved roots AND their descendants so moved items render ABOVE `panelId` (`DEF-BOARD-12`).
  const movedSubtreeIds = new Set<string>()
  for (const rootId of movable) {
    movedSubtreeIds.add(rootId)
    for (const descId of collectLayerDescendants(layers, rootId)) {
      movedSubtreeIds.add(descId)
    }
  }
  const reparented = layers.map((layer) =>
    movable.has(layer.id) ? { ...layer, parentId: panelId } : layer,
  )
  const panelIdx = reparented.findIndex((layer) => layer.id === panelId)
  if (panelIdx < 0) return reparented

  // Only relocate moved items that currently sit BEFORE `panelId` (so they won't be occluded by panel background).
  const needsRelocate = reparented.some(
    (layer, idx) => movedSubtreeIds.has(layer.id) && idx < panelIdx,
  )
  if (!needsRelocate) return reparented

  const movedItems = reparented.filter((layer) => movedSubtreeIds.has(layer.id))
  const remaining = reparented.filter((layer) => !movedSubtreeIds.has(layer.id))
  const panelDescendants = new Set(collectLayerDescendants(remaining, panelId))
  let insertAfter = remaining.findIndex((layer) => layer.id === panelId)
  for (let i = insertAfter + 1; i < remaining.length; i += 1) {
    if (panelDescendants.has(remaining[i]!.id)) {
      insertAfter = i
    }
  }
  remaining.splice(insertAfter + 1, 0, ...movedItems)
  return remaining
}

/** Remove selected panels and lift their direct children to the former parent. */
export function ungroupBoardPanels(
  layers: EditableLayer[],
  selectedIds: readonly string[],
): { layers: EditableLayer[]; removedIds: string[] } | null {
  const selected = new Set(selectedIds)
  const effectiveStates = resolveLayerEffectiveStates(layers)
  const isEffectivelyLocked = (layer: EditableLayer) =>
    Boolean(layer.locked || effectiveStates.get(layer.id)?.locked)
  const removed = new Set(
    layers
      .filter((layer) => selected.has(layer.id) && !isEffectivelyLocked(layer) && isBoardGroupPanel(layer))
      .map((layer) => layer.id),
  )
  if (removed.size === 0) return null
  const parents = resolveLayerParents(layers)
  const nextLayers = layers.flatMap((layer) => {
    if (removed.has(layer.id)) return []
    let parent = parents.get(layer.id)
    if (!parent || !removed.has(parent)) return [layer]
    while (parent && removed.has(parent)) parent = parents.get(parent)
    return [{
      ...layer,
      parentId: parent,
      ...(layer.kit?.parentUid ? { kit: { ...layer.kit, parentUid: undefined } } : {}),
    }]
  })
  return { layers: nextLayers, removedIds: [...removed] }
}

export type BoardLayerDropPosition = "before" | "inside" | "after"

/**
 * Checks whether dragging `draggedId` onto `targetId` (`null` = board root header) at `position`
 * is a valid reparent/reorder operation (rejects locked sources/parents and ancestor cycles).
 */
export function canDropBoardLayer(
  layers: readonly EditableLayer[],
  draggedId: string,
  targetId: string | null,
  position: BoardLayerDropPosition,
): boolean {
  if (!draggedId || draggedId === targetId) return false
  const byId = new Map(layers.map((layer) => [layer.id, layer]))
  const dragged = byId.get(draggedId)
  if (!dragged) return false
  const effectiveStates = resolveLayerEffectiveStates(layers)
  const isLocked = (layer: EditableLayer | undefined) =>
    Boolean(layer && (layer.locked || effectiveStates.get(layer.id)?.locked))
  if (isLocked(dragged)) return false

  const parents = resolveLayerParents(layers)
  const descendants = new Set(collectLayerDescendants(layers, draggedId))

  if (targetId === null) {
    // Dragging to root board header detaches from any parent panel or moves to top of root list.
    return true
  }

  const target = byId.get(targetId)
  if (!target || descendants.has(targetId)) return false

  let nextParentId: string | undefined
  if (position === "inside") {
    if (!isBoardGroupPanel(target) || isLocked(target)) return false
    nextParentId = target.id
  } else {
    nextParentId = parents.get(target.id)
  }

  if (nextParentId) {
    if (nextParentId === draggedId || descendants.has(nextParentId)) return false
    const nextParent = byId.get(nextParentId)
    if (isLocked(nextParent)) return false
    // Only `分组面板` containers accept foreign layers dragged in; siblings already inside a
    // non-panel kit container may still reorder among themselves.
    if (!isBoardGroupPanel(nextParent) && parents.get(draggedId) !== nextParentId) {
      return false
    }
  }
  return true
}

/**
 * Intutive drag-in / drag-out / reorder for board layers and `分组面板` containers:
 * - `targetId === null`: detaches `draggedId` to top-level (`parentId = undefined`) at top of list.
 * - `position === "inside"` on a `分组面板`: reparents `draggedId` into that panel (`parentId = targetId`)
 *   and places the dragged subtree above the panel in z-order.
 * - `position === "before"` / `"after"`: assigns `draggedId`'s `parentId` to match `targetId`'s parent
 *   (enabling both dragging into a panel alongside its children AND dragging out to top-level siblings)
 *   while placing `draggedId` visually above (`"before"`, higher array index) or below (`"after"`, lower
 *   array index) `targetId` in `LayerList` (and always keeping panel children above their parent panel).
 */
export function reparentAndReorderBoardLayer(
  layers: EditableLayer[],
  draggedId: string,
  targetId: string | null,
  position: BoardLayerDropPosition,
): EditableLayer[] {
  if (!canDropBoardLayer(layers, draggedId, targetId, position)) return layers

  const parents = resolveLayerParents(layers)
  const descendants = collectLayerDescendants(layers, draggedId)
  const movingIds = new Set<string>([draggedId, ...descendants])

  const nextParentId =
    targetId === null
      ? undefined
      : position === "inside"
        ? targetId
        : parents.get(targetId)

  const moving = layers
    .filter((layer) => movingIds.has(layer.id))
    .map((layer) => {
      if (layer.id !== draggedId) return layer
      const prevParentId = parents.get(draggedId)
      const nextKit =
        layer.kit?.parentUid && nextParentId !== prevParentId
          ? { ...layer.kit, parentUid: undefined }
          : layer.kit
      return {
        ...layer,
        parentId: nextParentId,
        ...(nextKit !== layer.kit ? { kit: nextKit } : {}),
      }
    })

  const remaining = layers.filter((layer) => !movingIds.has(layer.id))

  let insertAt: number
  if (targetId === null) {
    insertAt = remaining.length
  } else {
    const targetIdx = remaining.findIndex((layer) => layer.id === targetId)
    if (targetIdx < 0) return layers
    if (position === "inside" || position === "before") {
      const targetSubtree = new Set(collectLayerDescendants(remaining, targetId))
      let maxIdx = targetIdx
      for (let i = targetIdx + 1; i < remaining.length; i += 1) {
        if (targetSubtree.has(remaining[i]!.id)) maxIdx = i
      }
      insertAt = maxIdx + 1
    } else {
      insertAt = targetIdx
    }
  }

  // Invariant: children inside a `分组面板` must always sit at a higher z-index than their parent panel.
  if (nextParentId) {
    const parentIdx = remaining.findIndex((layer) => layer.id === nextParentId)
    if (parentIdx >= 0 && insertAt <= parentIdx) {
      insertAt = parentIdx + 1
    }
  }

  const next = remaining.slice()
  next.splice(insertAt, 0, ...moving)
  return next
}
