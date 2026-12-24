import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import type { TwinSceneNode } from "@/lib/twinSceneTypes"

export function isVisibilityAction(action: string) {
  return action === "show-layer" || action === "hide-layer" || action === "toggle-layer"
}

export function isObjectEffect(action: string) {
  return action === "select-node" || action === "unselect-node" ||
    action === "highlight-node" || action === "set-node-opacity"
}

export type SceneTarget = {
  value: string
  label: string
  group: string
  node?: TwinSceneNode
  slot?: string
}

type NodeLayer = { id?: string; twinScene?: { nodes?: readonly TwinSceneNode[] } | null }
type LocatedNode = { node: TwinSceneNode; slotId: string; target: string }

/** Resolve old IDs as well as scoped editor targets. Null means ambiguous and must never fan out. */
export function findInteractionNode(
  layers: readonly NodeLayer[], target: string, top?: readonly TwinSceneNode[], byName = false,
): LocatedNode | null | undefined {
  const sep = target.indexOf("::")
  const slot = sep < 0 ? "" : target.slice(0, sep).trim()
  const id = sep < 0 ? target : target.slice(sep + 2).trim()
  if (!id || (sep >= 0 && !slot)) return
  let found: LocatedNode | null | undefined
  function visit(nodes: readonly TwinSceneNode[] | undefined, slotId: string) {
    if (!nodes) return
    for (const node of nodes) {
      if (node.id !== id && node.props?.sourceLayerId !== id &&
          node.props?.sourceLayerId !== target && (!byName || node.name !== id)) continue
      const match = { node, slotId, target: slotId ? slotId + "::" + node.id : node.id }
      if (slot && node.id === id) return match
      found = found === undefined ? match : null
    }
  }
  if (!slot) visit(top, "")
  for (const layer of layers) {
    if (!layer.id || (slot && layer.id !== slot)) continue
    const direct = visit(layer.twinScene?.nodes, layer.id)
    if (direct) return direct
  }
  return found
}

export type TargetCatalog = ReturnType<typeof createTargetCatalog>

export function isEditableObject(n: TwinSceneNode) {
  return n.id && !n.id.startsWith("__cam_meta_") && n.id !== "__scene_meta__" &&
    n.id !== "__sky_meta__" && !n.props?.isBuiltinGroup &&
    n.props?.kitPieceType !== "pbr-material-proxy" &&
    n.props?.kitPieceType !== "terrain-material-layer"
}

/** Whitespace-only differences in text content are invisible in a picker. */
export function boardLayerLabels(layers: readonly EditableLayer[]) {
  const labels = new Map<string, string>()
  const count = new Map<string, number>()
  for (const layer of layers) {
    const title = layer.name?.trim().replace(/\s+/g, " ") || layer.id
    labels.set(layer.id, title)
    count.set(title, (count.get(title) ?? 0) + 1)
  }
  for (const layer of layers) {
    const label = labels.get(layer.id)!
    if ((count.get(label) ?? 0) < 2) continue
    const [x, , y] = layer.center ?? [0, 0, 0]
    const position = (x < -1 ? "左" : x > 1 ? "右" : "中") + (y < -1 ? "上" : y > 1 ? "下" : "中")
    labels.set(layer.id, label + " · " + position + " · " + layer.id)
  }
  return labels
}

/** Board rules use slot::node. Rules inside a 3D scene retain local IDs for reuse. */
export function createTargetCatalog(
  layers: readonly EditableLayer[],
  localNodes?: readonly TwinSceneNode[],
) {
  const items: SceneTarget[] = []
  const direct = new Map<string, SceneTarget>()
  const aliases = new Map<string, SceneTarget | null>()
  function add(item: SceneTarget) {
    if (direct.has(item.value)) return
    items.push(item)
    direct.set(item.value, item)
    if (!item.node) return
    const alias = (id: unknown) => {
      if (typeof id !== "string" || !id || id === item.value) return
      const ambiguous = aliases.has(id) && aliases.get(id) !== item
      aliases.set(id, ambiguous ? null : item)
    }
    alias(item.node.id)
    alias(item.node.props?.sourceLayerId)
    if (item.slot && typeof item.node.props?.sourceLayerId === "string" && item.node.props.sourceLayerId) {
      alias(item.slot + "::" + item.node.props.sourceLayerId)
    }
  }
  function addNodes(nodes: readonly TwinSceneNode[], group: string, slot?: string) {
    const names = new Map(nodes.map(n => [n.id, n.name?.trim() || n.id]))
    const used = new Set<string>()
    const duplicate = new Set<string>()
    const path = (node: TwinSceneNode) =>
      [node.parentId && names.get(node.parentId), names.get(node.id)].filter(Boolean).join(" / ")
    for (const node of nodes) {
      const label = path(node)
      if (used.has(label)) duplicate.add(label)
      used.add(label)
    }
    for (const node of nodes) {
      if (!isEditableObject(node)) continue
      const label = path(node)
      add({
        value: slot ? `${slot}::${node.id}` : node.id,
        label: duplicate.has(label) ? label + " · " + node.id : label,
        group, node, slot,
      })
    }
  }
  if (localNodes) addNodes(localNodes, "当前三维场景")
  const labels = boardLayerLabels(layers)
  for (const layer of layers) {
    add({ value: layer.id, label: labels.get(layer.id)!, group: "看板组件" })
  }
  if (!localNodes) {
    const slots = layers.filter(l => l.twinScene?.nodes?.length)
    for (const [i, layer] of slots.entries()) {
      const prefix = slots.length > 1 ? `场景 ${i + 1} · ` : ""
      addNodes(layer.twinScene!.nodes!, prefix + (layer.name?.trim() || "三维场景"), layer.id)
    }
  }
  function resolve(value: string) {
    return direct.get(value) ?? aliases.get(value)
  }
  function display(value: string) {
    const item = resolve(value)
    if (!item) return item === null ? "多个场景同名，请重选" : "目标已缺失，请重选"
    return item.slot ? `${item.group} · ${item.label}` : item.label
  }
  return { items, resolve, display, local: !!localNodes }
}

export function resolveInteractionTarget(
  catalog: TargetCatalog, rule: Pick<InteractionRule, "action" | "target">,
): string | undefined {
  const { target, action } = rule
  if (action === "control-popup" && !catalog.local && target !== "__self__") {
    const item = catalog.resolve(target)
    return item && !item.node ? item.value : undefined
  }
  if (!isVisibilityAction(action) && !isObjectEffect(action)) return target
  if (target === "__self__" || (isObjectEffect(action) && target === "__all__")) return target
  const obj = catalog.resolve(target)
  if (isObjectEffect(action) && (!obj?.node || obj.node.kind === "panorama")) return
  return obj?.value
}
