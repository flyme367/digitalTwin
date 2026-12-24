import type { InteractionRule } from "@/lib/editorTypes"
import type { Cuboid, Scene } from "@/lib/projects"
import type { PublishedProjectPayload } from "@/lib/publishedProject"
import { projectResources } from "@/lib/portableProject"
import { readStationRules } from "@/lib/twinStationRules"
import { missingViewTargets, sceneViews, VIEW_ACTION } from "@/lib/twinSceneViews"
import { findInteractionNode, isObjectEffect, isVisibilityAction } from "@/lib/twinTargets"
import { readingEnabled } from "@/lib/twinMeasurements"

export type InspectProject = () => PublishedProjectPayload | Promise<PublishedProjectPayload>
export type ProjectInspection = {
  assets: { url: string; bytes?: number; status: "found" | "missing" | "unknown" }[]
  remoteCount: number
  issues: string[]
}

/** Report stale links before export. Leave the document alone and never block a draft export. */
export function projectReferenceIssues(project: PublishedProjectPayload) {
  const issues = new Set<string>()
  const sources = project.dataSources ?? project.projectSettings?.dataSources
  const sourceIds = new Set(sources?.flatMap(s => [s.id, s.name]))
  function checkBoard(name: string, scene: Scene) {
    const layers = scene.cuboids ?? []
    const byId = new Map(layers.map(l => [l.id, l]))
    const issue = (owner: string, description: string) => issues.add(name + " / " + owner + " · " + description)
    function checkAction(owner: string, rule: Pick<InteractionRule, "action" | "target" | "targetStateId">, slot?: Cuboid) {
      if (rule.action === VIEW_ACTION) {
        if (!sceneViews(slot ?? byId.get(rule.target)).some(v => v.id === rule.targetStateId)) {
          issue(owner, "缺少场景视图 " + (rule.targetStateId || "（未指定）"))
        }
        return
      }
      if (!isVisibilityAction(rule.action) && !isObjectEffect(rule.action)) return
      const id = rule.target
      if (!id || id.startsWith("__") || id === "*" || id.includes("{:")) return
      if (isVisibilityAction(rule.action) && byId.has(id)) return
      if (slot?.twinScene?.nodes?.some(n => n.id === id)) return
      const found = findInteractionNode(layers, id, scene.nodes)
      if (!found) issue(owner, (found === null ? "目标不唯一 " : "缺少目标 ") + id)
    }
    for (const layer of layers) {
      const owner = layer.name || layer.id || "未命名组件"
      for (const rule of layer.interactions ?? []) checkAction(owner, rule)
      for (const rules of Object.values(layer.kit?.interactionsByState ?? {})) {
        for (const rule of rules) checkAction(owner, rule)
      }
      const doc = layer.twinScene
      if (!doc || !layer.id) continue
      for (const view of sceneViews(layer)) {
        for (const missing of missingViewTargets(layers, layer.id, view)) {
          issue(owner + " / " + view.name, "缺少" + missing)
        }
      }
      const nodes = new Map(doc.nodes?.map(n => [n.id, n.name || n.id]))
      for (const rule of doc.interactions ?? []) {
        const node = rule.targetNodeId
        if (node && !node.startsWith("__") && node !== "*" && !nodes.has(node)) issue(owner, "缺少触发物体 " + node)
        checkAction(nodes.get(node ?? "") ?? owner, rule, layer)
      }
      for (const b of doc.dataBindings ?? []) {
        const fm = b.fieldMap ?? {}
        const node = nodes.get(b.targetNodeId)
        if (!node) issue(owner, "绑定物体已移除 " + b.targetNodeId)
        if (!readingEnabled(fm)) continue
        if (fm.readingMode === "source" && sources && !sourceIds.has(b.sourceId ?? "")) {
          issue(node || owner, "缺少读数数据源 " + (b.sourceId || "（未指定）"))
        }
        if (fm.alarmTargetId && !nodes.has(fm.alarmTargetId)) issue(node || owner, "缺少报警物体 " + fm.alarmTargetId)
        for (const rule of readStationRules(fm)) {
          if (!nodes.has(rule.targetId)) issue(node || owner, "缺少联动物体 " + rule.targetId)
        }
        for (const id of [fm.alarmAckId, fm.alarmPanelId, fm.alarmLogId, fm.valueLayerId, fm.tableLayerId]) {
          if (id && !byId.has(id)) issue(node || owner, "缺少联动组件 " + id)
        }
      }
    }
  }
  const boards = project.boards?.length ? project.boards :
    project.scene ? [{ name: project.name, scene: project.scene }] : []
  for (const b of boards) {
    checkBoard(b.name, b.scene)
    if (b.scene.foreboard) checkBoard(b.name + " / 前景", b.scene.foreboard)
    if (b.scene.backboard) checkBoard(b.name + " / 背景", b.scene.backboard)
  }
  return [...issues]
}

export async function inspectProject(
  project: PublishedProjectPayload, signal?: AbortSignal,
): Promise<ProjectInspection> {
  const { resources, remoteCount } = projectResources(project)
  const assets: ProjectInspection["assets"] = resources.map(({ url }) => ({ url, status: "unknown" }))
  const issues = projectReferenceIssues(project)
  let cursor = 0
  async function checkNext() {
    while (cursor < assets.length && !signal?.aborted) {
      const item = assets[cursor++]!
      const timeout = AbortSignal.timeout(8000)
      try {
        const response = await fetch(item.url, {
          method: "HEAD", mode: "same-origin", redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        if (response.status === 404 || response.status === 410 || response.headers.get("content-type")?.includes("text/html")) {
          item.status = "missing"
        } else if (response.ok) {
          const length = response.headers.get("content-length")
          if (length !== null && Number.isFinite(Number(length))) item.bytes = Number(length)
          item.status = item.bytes === 0 ? "missing" : "found"
        }
      } catch {
        // Some stores do not implement HEAD. Export still performs a full read.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, assets.length) }, checkNext))
  return { assets, remoteCount, issues }
}
