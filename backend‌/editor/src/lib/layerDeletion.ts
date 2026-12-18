import { collectKitDescendantIds } from "@/kits/runtime"
import type { EditableLayer } from "@/lib/editorTypes"
import { collectLayerDescendants, isBoardGroupPanel, resolveLayerEffectiveStates, resolveLayerParents } from "@/lib/layerHierarchy"

/** Resolve layer deletion once for the tree, keyboard, and confirmation paths. */
export function layerDeletionTargets(
  layers: readonly EditableLayer[],
  ids: readonly string[],
  isTwinEditMode: boolean,
): EditableLayer[] {
  const expandedIds = new Set<string>()
  const physicalDescendantIds = new Set<string>()
  const parents = isTwinEditMode ? null : resolveLayerParents(layers)
  const effectiveStates = isTwinEditMode ? null : resolveLayerEffectiveStates(layers)
  for (const id of ids) {
    const root = layers.find((layer) => layer.id === id)
    if (!root || root.locked || effectiveStates?.get(id)?.locked) continue
    expandedIds.add(id)
    if (root.kit) {
      for (const descendant of collectKitDescendantIds(layers, id)) expandedIds.add(descendant)
    }
    if (parents) {
      const physicalRoots = root.kit && !isBoardGroupPanel(root)
        ? layers.filter((layer) => !layer.kit && parents.get(layer.id) === id).map((layer) => layer.id)
        : [id]
      for (const physicalRoot of physicalRoots) {
        const descendants = collectLayerDescendants(layers, physicalRoot)
        if (physicalRoot !== id) descendants.unshift(physicalRoot)
        for (const descendant of descendants) {
          expandedIds.add(descendant)
          physicalDescendantIds.add(descendant)
        }
      }
    }
  }
  return layers.filter(
    (layer) => expandedIds.has(layer.id) && (!layer.locked || physicalDescendantIds.has(layer.id)),
  )
}
