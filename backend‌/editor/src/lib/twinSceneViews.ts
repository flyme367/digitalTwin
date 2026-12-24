import type { EditableLayer, EditableScene, InteractionRule } from "@/lib/editorTypes"
import type { Cuboid } from "@/lib/projects"
import type { TwinInteractionRule, TwinSceneNode } from "@/lib/twinSceneTypes"
import { isEditableObject } from "@/lib/twinTargets"

export const VIEW_ACTION = "apply-scene-view"

export type ViewNode = {
  id: string
  visible?: boolean
  selectable?: boolean
  opacity?: number
  highlighted?: boolean
  color?: string
}

export type SceneView = {
  id: string
  name: string
  nodes: ViewNode[]
  panels: { id: string; visible: boolean }[]
  camera?: { cameraId: string; presetId: string; durationSec?: number; easing?: string }
}

export function sceneViews(slot?: Cuboid) {
  const views = slot?.widgetConfig?.sceneViews
  if (!Array.isArray(views)) return []
  return views.filter(v => v && typeof v.id === "string" && typeof v.name === "string" &&
    Array.isArray(v.nodes) && Array.isArray(v.panels) &&
    v.nodes.every(n => typeof n?.id === "string") &&
    v.panels.every(n => typeof n?.id === "string" && typeof n.visible === "boolean"))
}

export function sceneViewForRule(layers: readonly Cuboid[], rule: InteractionRule) {
  if (rule.action !== VIEW_ACTION) return
  const slot = layers.find(l => l.id === rule.target)
  const view = sceneViews(slot).find(v => v.id === rule.targetStateId)
  if (!view?.camera || !rule.actionPayload) return view
  try {
    const durationSec = JSON.parse(rule.actionPayload)?.stationTour?.travel
    if (typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec >= 0 && durationSec <= 600) {
      return { ...view, camera: { ...view.camera, durationSec } }
    }
  } catch {
    // Other uses of scene views may carry an unrelated payload.
  }
  return view
}

export function captureViewNode(node: TwinSceneNode): ViewNode {
  return {
    id: node.id, visible: node.visible !== false, selectable: node.selectable !== false,
    opacity: Math.round(100 * (node.opacity ?? Number(node.props?.opacity ?? 1))),
    highlighted: node.props?.highlighted === true,
    color: node.highlightColor || "#ffae23",
  }
}

export function captureSceneView(slot: Cuboid, name: string, id: string): SceneView {
  return {
    id, name, panels: [],
    nodes: (slot.twinScene?.nodes ?? []).filter(isEditableObject).map(captureViewNode),
  }
}

export function missingViewTargets(layers: readonly Cuboid[], slotId: string, view: SceneView) {
  const doc = layers.find(l => l.id === slotId)?.twinScene
  const nodes = new Set(doc?.nodes?.map(n => n.id))
  const panels = new Set(layers.map(l => l.id))
  const camera = view.camera
  const hasCamera = !camera || doc?.cameras?.some(c =>
    c.id === camera.cameraId && c.presets?.some(p => p.id === camera.presetId))
  return [
    ...view.nodes.filter(n => !nodes.has(n.id)).map(n => "物体 " + n.id),
    ...view.panels.filter(l => !panels.has(l.id)).map(l => "组件 " + l.id),
    ...(!hasCamera && camera ? ["视角 " + camera.presetId] : []),
  ]
}

/** Apply the complete view in a single render, retaining live data and unrelated material settings. */
export function applyViewNodes(nodes: TwinSceneNode[], view: SceneView) {
  const lookup = new Map(view.nodes.map(entry => [entry.id, entry]))
  return nodes.map(node => {
    const item = lookup.get(node.id)
    if (!item) return node
    const next = { ...node }
    if (typeof item.visible === "boolean") next.visible = item.visible
    if (typeof item.selectable === "boolean") next.selectable = item.selectable
    if (typeof item.opacity === "number" && Number.isFinite(item.opacity)) {
      next.opacity = Math.max(0, Math.min(100, item.opacity)) / 100
      next.props = { ...next.props, opacity: next.opacity }
    }
    if (typeof item.highlighted === "boolean") {
      const color = item.color || node.highlightColor || "#ffae23"
      next.highlightColor = color
      next.props = { ...next.props, highlighted: item.highlighted, highlightColor: color, "highlight-color": color }
    }
    return next
  })
}

export type SceneViewEdit = {
  sourceId: string
  fromNode?: boolean
  slotId: string
  view: SceneView
  editRuleId?: string
  replaceRuleIds: string[]
  remove?: boolean
}

export function sceneViewUsers(layers: readonly EditableLayer[], slot: EditableLayer, viewId: string) {
  const users = layers.filter(l =>
    [...(l.interactions ?? []), ...Object.values(l.kit?.interactionsByState ?? {}).flat()].some(r =>
      r.action === VIEW_ACTION && r.target === slot.id && r.targetStateId === viewId))
    .map(l => l.name || l.id)
  const nodeIds = new Set(slot.twinScene?.interactions?.filter(r =>
    r.action === VIEW_ACTION && r.targetStateId === viewId).map(r => r.targetNodeId))
  for (const id of nodeIds) {
    users.push(slot.twinScene?.nodes?.find(n => n.id === id)?.name || id || slot.name || slot.id)
  }
  return users
}

function bindView<T extends InteractionRule | TwinInteractionRule>(
  rules: readonly T[], edit: SceneViewEdit, newRule: T, inScope: (rule: T) => boolean,
): T[] {
  const replaced = new Set(edit.replaceRuleIds)
  const interactions: T[] = []
  let inserted = false
  for (const rule of rules) {
    if (!inScope(rule)) {
      interactions.push(rule)
    } else if (rule.id === edit.editRuleId && rule.action === VIEW_ACTION) {
      interactions.push({ ...rule, target: newRule.target, targetStateId: edit.view.id })
      inserted = true
    } else if (replaced.has(rule.id)) {
      if (!inserted) interactions.push(newRule)
      inserted = true
    } else interactions.push(rule)
  }
  if (!inserted && !interactions.some(rule => inScope(rule) && rule.enabled &&
    rule.trigger === newRule.trigger && rule.action === VIEW_ACTION && rule.target === newRule.target &&
    rule.targetStateId === edit.view.id)) interactions.push(newRule)
  return interactions
}

/** The view and the action referencing it are saved in one undo step on the owning board. */
export function commitSceneView(scene: EditableScene, edit: SceneViewEdit, ruleId: string): EditableScene {
  const { sourceId, slotId, view, fromNode, remove } = edit
  const slot = scene.cuboids.find(layer => layer.id === slotId)
  if (!slot?.twinScene || slot.locked) return scene
  if (remove && sceneViewUsers(scene.cuboids, slot, view.id).length) return scene
  if (!remove && (fromNode ? !slot.twinScene.nodes?.some(n => n.id === sourceId)
    : !scene.cuboids.some(l => l.id === sourceId))) return scene
  const newRule: InteractionRule = {
    id: ruleId, enabled: true, trigger: "click", action: VIEW_ACTION,
    target: slotId, targetStateId: view.id, delayMs: 0, order: "parallel",
  }
  const cuboids = scene.cuboids.map(layer => {
    let next: EditableLayer = layer
    if (layer.id === slotId) {
      const views = sceneViews(layer)
      const list = remove ? views.filter(item => item.id !== view.id)
        : views.some(item => item.id === view.id) ? views.map(item => item.id === view.id ? view : item)
        : [...views, view]
      next = { ...next, widgetConfig: { ...next.widgetConfig, sceneViews: list } }
      if (fromNode && !remove && layer.twinScene) {
        const rule: TwinInteractionRule = {
          ...newRule, trigger: "objectClick", targetNodeId: sourceId, target: "__self__",
        }
        const interactions = bindView(layer.twinScene.interactions ?? [], edit, rule, r => r.targetNodeId === sourceId)
        next.twinScene = { ...layer.twinScene, interactions }
      }
    }
    if (fromNode || layer.id !== sourceId || remove) return next
    const kit = next.kit
    const key = kit?.activeStateId ?? ""
    const rules = kit?.interactionsByState?.[key] ?? layer.interactions ?? []
    const interactions = bindView(rules, edit, newRule, () => true)
    return {
      ...next, interactions,
      ...(kit?.interactionsByState
        ? { kit: { ...kit, interactionsByState: { ...kit.interactionsByState, [key]: interactions } } } : {}),
    }
  })
  return { ...scene, cuboids }
}
