import type { EditableLayer } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"
import {
  BOARD_GROUP_PANEL_PRESET_ID,
  collectLayerDescendants,
  isBoardGroupPanel,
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
  const selected = new Set(layers.filter((layer) => selectedIds.includes(layer.id) && !layer.locked).map((layer) => layer.id))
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

/** Move whole subtrees into an existing panel without creating parent cycles. */
export function moveLayersIntoBoardPanel(
  layers: EditableLayer[],
  selectedIds: readonly string[],
  panelId: string,
): EditableLayer[] {
  const panel = layers.find((layer) => layer.id === panelId)
  if (!isBoardGroupPanel(panel) || panel?.locked) return layers
  const selected = new Set(selectedIds)
  const parents = resolveLayerParents(layers)
  const movable = new Set<string>()
  for (const layer of layers) {
    if (!selected.has(layer.id) || layer.locked || layer.id === panelId || parents.get(layer.id) === panelId) continue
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
  return layers.map((layer) => movable.has(layer.id) ? { ...layer, parentId: panelId } : layer)
}

/** Remove selected panels and lift their direct children to the former parent. */
export function ungroupBoardPanels(
  layers: EditableLayer[],
  selectedIds: readonly string[],
): { layers: EditableLayer[]; removedIds: string[] } | null {
  const selected = new Set(selectedIds)
  const removed = new Set(layers.filter((layer) => selected.has(layer.id) && !layer.locked && isBoardGroupPanel(layer)).map((layer) => layer.id))
  if (removed.size === 0) return null
  const parents = resolveLayerParents(layers)
  const nextLayers = layers.flatMap((layer) => {
    if (removed.has(layer.id)) return []
    let parent = parents.get(layer.id)
    if (!parent || !removed.has(parent)) return [layer]
    while (parent && removed.has(parent)) parent = parents.get(parent)
    return [{ ...layer, parentId: parent }]
  })
  return { layers: nextLayers, removedIds: [...removed] }
}
