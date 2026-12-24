import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import { parseCameraActionTarget, twinInteractionRuleToLayerRule } from "@/lib/layerInteractions"
import { createTargetCatalog } from "@/lib/twinTargets"
import type { SceneView, ViewNode } from "@/lib/twinSceneViews"

/** Normalize the supported node click aliases only after filtering to a single source node. */
export function nodeClickRules(slot: EditableLayer, nodeId: string, rules: readonly InteractionRule[]) {
  const clickAliases = ["objectClick", "object-click", "objectClicked", "click"]
  return rules.filter(rule => clickAliases.includes(rule.trigger)).map(rule =>
    twinInteractionRuleToLayerRule(
      { ...rule, targetNodeId: nodeId, trigger: "click" }, slot.id, slot.twinScene?.nodes, slot.twinScene?.cameras,
    ))
}

/** Limit conversion to deterministic simultaneous component clicks on this board. */
export function viewFromClickRules(
  layers: readonly EditableLayer[], slot: EditableLayer, rules: readonly InteractionRule[],
  name: string, id: string,
) {
  const catalog = createTargetCatalog(layers)
  const nodes = new Map<string, ViewNode>()
  const panels = new Map<string, boolean>()
  const ruleIds: string[] = []
  const eligible = rules.filter(rule => rule.enabled && rule.trigger === "click" &&
    !rule.dataConditionId && rule.order !== "sequential" && !rule.delayMs &&
    rule.chartClickObject !== "element" && !rule.cancelTrigger)
  const cameraRules = rules.filter(r => r.enabled && r.trigger === "click" &&
    ["switch-camera", "camera-preset-flyto", "fly-to"].includes(r.action))
  let camera: SceneView["camera"]
  for (const rule of eligible) {
    if (rule.action === "camera-preset-flyto" && cameraRules.length === 1) {
      const cam = parseCameraActionTarget(rule)
      if (cam.presetId && slot.twinScene?.cameras?.some(c =>
          c.id === cam.cameraId && c.presets?.some(p => p.id === cam.presetId))) {
        camera = { ...cam, presetId: cam.presetId, durationSec: cam.durationSec ?? 1.2 }
        ruleIds.push(rule.id)
      }
      continue
    }
    const target = catalog.resolve(rule.target)
    if (!target || (target.node && target.slot !== slot.id)) continue
    const nodeId = target.node?.id
    if (rule.action === "show-layer" || rule.action === "hide-layer") {
      const visible = rule.action === "show-layer"
      if (nodeId) nodes.set(nodeId, { id: nodeId, ...nodes.get(nodeId), visible })
      else panels.set(target.value, visible)
    } else if (nodeId && rule.action === "set-node-opacity" && rule.actionPayload?.trim()) {
      const opacity = Number(rule.actionPayload)
      if (!Number.isFinite(opacity) || opacity < 0 || opacity > 100) continue
      nodes.set(nodeId, { id: nodeId, ...nodes.get(nodeId), opacity: opacity < 1 ? opacity * 100 : opacity })
    } else continue
    ruleIds.push(rule.id)
  }
  const view: SceneView = {
    id, name, nodes: [...nodes.values()], panels: [...panels].map(([id, visible]) => ({ id, visible })),
    ...(camera ? { camera } : {}),
  }
  return { view, ruleIds }
}
