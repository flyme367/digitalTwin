import type { EditableLayer } from "@/lib/editorTypes"

export const BOARD_GROUP_PANEL_PRESET_ID = "board-group-panel"

/** A panel created by the board editor to contain real child layers. */
export function isBoardGroupPanel(layer: EditableLayer | undefined): boolean {
  return layer?.presetId === BOARD_GROUP_PANEL_PRESET_ID && layer.kit?.widgetType === "widget.group.panel"
}

/** Resolve the same parent links used by the canvas, while rejecting invalid cycles. */
export function resolveLayerParents(layers: readonly EditableLayer[]): Map<string, string> {
  const ids = new Set(layers.map((layer) => layer.id))
  const byId = new Map(layers.map((layer) => [layer.id, layer]))
  const kitIds = new Map<string, string>()
  for (const layer of layers) {
    const sourceUid = layer.kit?.sourceUid
    if (!sourceUid) continue
    const key = `${layer.groupId ?? ""}::${sourceUid}`
    if (!kitIds.has(key)) kitIds.set(key, layer.id)
  }

  const parents = new Map<string, string>()
  for (const layer of layers) {
    const parentUid = layer.kit?.parentUid
    const explicitPanel = layer.parentId && (isBoardGroupPanel(layer) || isBoardGroupPanel(byId.get(layer.parentId)))
    const parent = explicitPanel ? layer.parentId : layer.kit
      ? (parentUid ? kitIds.get(`${layer.groupId ?? ""}::${parentUid}`) : undefined)
      : layer.parentId
    if (parent && parent !== layer.id && ids.has(parent)) parents.set(layer.id, parent)
  }

  for (const layer of layers) {
    const seen = new Set([layer.id])
    let cursor = parents.get(layer.id)
    while (cursor) {
      if (seen.has(cursor)) {
        parents.delete(layer.id)
        break
      }
      seen.add(cursor)
      cursor = parents.get(cursor)
    }
  }
  return parents
}

/** Effective board state is inherited without changing a child's own settings. */
export function resolveLayerEffectiveStates(
  layers: readonly EditableLayer[],
): Map<string, { hidden: boolean; locked: boolean }> {
  const parents = resolveLayerParents(layers)
  const byId = new Map(layers.map((layer) => [layer.id, layer]))
  const result = new Map<string, { hidden: boolean; locked: boolean }>()
  for (const layer of layers) {
    let hidden = Boolean(layer.hidden)
    let locked = Boolean(layer.locked)
    let parentId = parents.get(layer.id)
    while (parentId) {
      const parent = byId.get(parentId)
      if (!parent) break
      if (isBoardGroupPanel(parent)) {
        hidden ||= Boolean(parent.hidden)
        locked ||= Boolean(parent.locked)
      }
      parentId = parents.get(parentId)
    }
    result.set(layer.id, { hidden, locked })
  }
  return result
}

/** Ancestors in display order, from the outermost parent to the direct parent. */
export function collectLayerAncestors(layers: readonly EditableLayer[], layerId: string): EditableLayer[] {
  const parents = resolveLayerParents(layers)
  const byId = new Map(layers.map((layer) => [layer.id, layer]))
  const ancestors: EditableLayer[] = []
  let parent = parents.get(layerId)
  while (parent) {
    const layer = byId.get(parent)
    if (!layer) break
    ancestors.push(layer)
    parent = parents.get(parent)
  }
  return ancestors.reverse()
}

/** A physical group owns its descendants, including descendants locked individually. */
export function collectLayerDescendants(
  layers: readonly EditableLayer[],
  rootId: string,
): string[] {
  const parents = resolveLayerParents(layers)
  const children = new Map<string, string[]>()
  for (const [id, parent] of parents) {
    const siblings = children.get(parent) ?? []
    siblings.push(id)
    children.set(parent, siblings)
  }

  const seen = new Set([rootId])
  const queue = [rootId]
  const descendants: string[] = []
  for (let index = 0; index < queue.length; index += 1) {
    for (const child of children.get(queue[index]!) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      descendants.push(child)
      queue.push(child)
    }
  }
  return descendants
}

/** Include every descendant when copying a selected container, preserving layer order. */
export function expandLayerSelection(layers: readonly EditableLayer[], ids: readonly string[]): EditableLayer[] {
  const parents = resolveLayerParents(layers)
  const children = new Map<string, string[]>()
  for (const [id, parent] of parents) {
    const siblings = children.get(parent) ?? []
    siblings.push(id)
    children.set(parent, siblings)
  }
  const selected = new Set(ids)
  const queue = [...selected]
  for (let index = 0; index < queue.length; index += 1) {
    for (const child of children.get(queue[index]!) ?? []) {
      if (selected.has(child)) continue
      selected.add(child)
      queue.push(child)
    }
  }
  return layers.filter((layer) => selected.has(layer.id))
}

/** Move physical groups as subtrees and detach roots from parents left on the source board. */
export function splitLayersForBoardMove(
  layers: readonly EditableLayer[],
  ids: readonly string[],
): { moving: EditableLayer[]; remaining: EditableLayer[] } {
  const effectiveStates = resolveLayerEffectiveStates(layers)
  const parents = resolveLayerParents(layers)
  const selected = new Set(ids)
  const movingIds = new Set<string>()
  for (const layer of layers) {
    if (!selected.has(layer.id) || effectiveStates.get(layer.id)?.locked) continue
    movingIds.add(layer.id)
    if (isBoardGroupPanel(layer)) {
      for (const descendant of collectLayerDescendants(layers, layer.id)) movingIds.add(descendant)
    }
  }

  const moving: EditableLayer[] = []
  const remaining: EditableLayer[] = []
  for (const layer of layers) {
    if (!movingIds.has(layer.id)) {
      remaining.push(layer)
      continue
    }
    const parent = parents.get(layer.id)
    const detach = (parent && !movingIds.has(parent)) || (layer.parentId && !movingIds.has(layer.parentId))
    if (!detach) {
      moving.push(layer)
      continue
    }
    moving.push({
      ...layer,
      parentId: undefined,
      ...(layer.kit?.parentUid ? { kit: { ...layer.kit, parentUid: undefined } } : {}),
    })
  }
  return { moving, remaining }
}
