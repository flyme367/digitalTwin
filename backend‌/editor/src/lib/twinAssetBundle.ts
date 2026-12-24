import { VIEW_ACTION, sceneViews } from "@/lib/twinSceneViews"
import { remapPipePorts } from "@/lib/twinStationPipes"
import { readStationRules, setStationRules } from "@/lib/twinStationRules"
import type { EditableLayer, EditableScene } from "@/lib/editorTypes"
import { acceptsReadingLayer, readingLayerFields } from "@/lib/twinMeasurements"
import { boardLayerLabels, createTargetCatalog, isObjectEffect, isVisibilityAction } from "@/lib/twinTargets"
import type { TwinDataBinding, TwinInteractionRule, TwinMaterialDef, TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"

type Named = { id: string; name: string }
type LinkKind = "source" | "condition" | "object" | "view" | "layer" | "sceneView"
export type AssetDependency = Named & { kind: LinkKind }
export type AssetContext = {
  scene: EditableScene
  hostLayers: readonly EditableLayer[]
  slotId?: string
  sources: readonly Named[]
  conditions: readonly Named[]
}

export type TwinAssetBundle = {
  version: 1
  rootId: string
  nodes: TwinSceneNode[]
  cuboids: EditableLayer[]
  materials: TwinMaterialDef[]
  dataBindings: TwinDataBinding[]
  interactions: TwinInteractionRule[]
  references: AssetDependency[]
}

export const dependencyKey = (kind: LinkKind, id: string) => `${kind}:${id}`

type AssetChoice = Named & { isNode?: boolean; layer?: EditableLayer }

export function assetCandidates(ctx: AssetContext): Record<LinkKind, AssetChoice[]> {
  const { scene, hostLayers, conditions, sources } = ctx
  const object = createTargetCatalog(hostLayers, scene.nodes ?? []).items
    .map(item => ({ id: item.value, name: item.label, isNode: Boolean(item.node) }))
  const boardNames = boardLayerLabels(hostLayers)
  const view = (scene.cameras ?? []).flatMap(camera => [
    { id: camera.id, name: camera.name || camera.id },
    ...(camera.presets ?? []).map(preset => ({
      id: `${camera.id}::${preset.id}`,
      name: `${camera.name || camera.id} / ${preset.name || preset.id}`,
    })),
  ])
  const named = ({ id, name }: Named) => ({ id, name })
  return { source: sources.map(named), condition: conditions.map(named), object, view,
    sceneView: sceneViews(hostLayers.find(l => l.id === ctx.slotId)).map(named),
    layer: hostLayers.map(layer => ({ id: layer.id, name: boardNames.get(layer.id)!, layer })) }
}

export function assetReferenceOptions(bundle: TwinAssetBundle, choices: ReturnType<typeof assetCandidates>, ref: AssetDependency) {
  const options = choices[ref.kind]
  if (ref.kind === "object" && bundle.dataBindings.some(b => b.fieldMap?.alarmTargetId === ref.id ||
    readStationRules(b.fieldMap).some(rule => rule.targetId === ref.id))) {
    return options.filter(item => item.isNode)
  }
  if (ref.kind === "layer") {
    const fields = readingLayerFields.filter(field => bundle.dataBindings.some(b => b.fieldMap?.[field] === ref.id))
    if (fields.length) return options.filter(item => item.layer && fields.every(f => acceptsReadingLayer(f, item.layer!)))
  }
  return options
}

export function matchAssetReferences(bundle: TwinAssetBundle, choices: ReturnType<typeof assetCandidates>) {
  const mapped = new Map<string, string>()
  for (const ref of bundle.references) {
    const options = assetReferenceOptions(bundle, choices, ref)
    const exact = options.find(item => item.id === ref.id)
    const sameName = options.filter(item => item.name === ref.name)
    const match = exact ?? (sameName.length === 1 ? sameName[0] : undefined)
    if (match) mapped.set(dependencyKey(ref.kind, ref.id), match.id)
  }
  return mapped
}

function ruleKind(action: string): LinkKind | null {
  if (action === "camera-preset-flyto" || action === "switch-camera") return "view"
  if (isVisibilityAction(action) || isObjectEffect(action) || action === "focus-object-view" ||
      action === "switch-state" || action === "switch-marker-view" || action === "select-marker" ||
      action === "deselect-marker") return "object"
  if (action === "control-popup" || action === "update-setting") return "layer"
  return null
}

// One panel can serve as both an alarm output and the target of a click.
// Recompute dependencies when detaching readings so independent actions still work.
function visitAssetReferences(
  { dataBindings, interactions, nodes }: Pick<TwinAssetBundle, "dataBindings" | "interactions" | "nodes">,
  remember: (kind: LinkKind, id: unknown) => void,
) {
  for (const binding of dataBindings) {
    const fm = binding.fieldMap
    remember("source", binding.sourceId)
    remember("condition", fm?.styleConditionId)
    remember("condition", fm?.filterConditionId)
    remember("object", fm?.alarmTargetId)
    for (const rule of readStationRules(fm)) remember("object", rule.targetId)
    for (const field of readingLayerFields) remember("layer", fm?.[field])
  }
  for (const rule of interactions) {
    const kind = ruleKind(rule.action)
    if (kind) remember(kind, rule.target)
    if (rule.action === VIEW_ACTION) remember("sceneView", rule.targetStateId)
    remember("condition", rule.dataConditionId)
  }
  for (const n of nodes) {
    remember("layer", n.popup?.panelUid)
    remember("layer", n.props?.["mark-panel-uid"])
    remember("layer", n.props?.["panel-uid"])
  }
}

export function detachReadingOutputs(bundle: TwinAssetBundle) {
  const internal = new Set(bundle.nodes.flatMap(n => [n.id, n.props?.sourceLayerId]))
  let detached = false
  const dataBindings = bundle.dataBindings.map(binding => {
    const fm = { ...binding.fieldMap }
    if (fm.alarmTargetId && !internal.has(fm.alarmTargetId)) {
      delete fm.alarmTargetId
      delete fm.alarmMesh
      detached = true
    }
    const rules = readStationRules(fm)
    const localRules = rules.filter(rule => internal.has(rule.targetId))
    if (rules.length !== localRules.length) {
      setStationRules(fm, localRules)
      detached = true
    }
    for (const field of readingLayerFields) {
      if (!fm[field]) continue
      delete fm[field]
      detached = true
    }
    return binding.fieldMap ? { ...binding, fieldMap: fm } : binding
  })
  if (!detached) return bundle
  const needed = new Set<string>()
  visitAssetReferences({ ...bundle, dataBindings }, (kind, id) => {
    if (typeof id === "string") needed.add(dependencyKey(kind, id))
  })
  return { ...bundle, dataBindings, references: bundle.references.filter(ref => needed.has(dependencyKey(ref.kind, ref.id))) }
}

// Asset payloads carry IDs and labels, never the data-source definition or live records.
export function collectTwinAsset(rootId: string, context: AssetContext): TwinAssetBundle {
  const { scene, slotId } = context
  const all = scene.nodes ?? []
  const root = all.find(n => n.id === rootId)
  if (!root) throw new Error("所选三维物体已不存在")
  const children = new Map<string, string[]>()
  for (const node of all) {
    if (!node.parentId) continue
    const bucket = children.get(node.parentId) ?? []
    bucket.push(node.id)
    children.set(node.parentId, bucket)
  }
  const nodeLookup = new Map(all.map(n => [n.id, n]))
  for (const node of all) {
    const explicit = node.children?.filter(id => nodeLookup.has(id) && !nodeLookup.get(id)?.parentId)
    if (explicit?.length) children.set(node.id, [...(children.get(node.id) ?? []), ...explicit])
  }
  const included = new Set([rootId])
  for (const id of included) for (const child of children.get(id) ?? []) included.add(child)
  const nodes = structuredClone([root, ...all.filter(n => n.id !== rootId && included.has(n.id))])
  const copiedNodes = new Map(nodes.map(n => [n.id, n]))
  for (const node of nodes) {
    node.children = (children.get(node.id) ?? []).filter(id => id !== rootId && included.has(id))
    for (const id of node.children) {
      const child = copiedNodes.get(id)
      if (child && !child.parentId) child.parentId = node.id
    }
  }
  delete nodes[0].parentId
  const materialIds = new Set(nodes.map(n => n.materialId))
  const layerIds = new Set(nodes.map(n => n.props?.sourceLayerId))
  const cuboids = structuredClone(scene.cuboids.filter(l => layerIds.has(l.id) || included.has(l.id)))
  const materials = structuredClone((scene.materials ?? []).filter(m => materialIds.has(m.id)))
  const dataBindings = structuredClone((scene.dataBindings ?? []).filter(b => included.has(b.targetNodeId)))
  const interactions = structuredClone((scene.interactions ?? [])
    .filter(r => r.targetNodeId && included.has(r.targetNodeId)))
  const choices = assetCandidates(context)
  const refs = new Map<string, AssetDependency>()
  function remember(kind: LinkKind, id: unknown) {
    if (typeof id !== "string" || !id || id.startsWith("__")) return
    if (kind === "object" && (included.has(id) || layerIds.has(id))) return
    const name = choices[kind].find(item => item.id === id)?.name ?? id
    refs.set(dependencyKey(kind, id), { kind, id, name })
  }
  for (const rule of interactions) {
    if (slotId && ruleKind(rule.action) === "object" && rule.target.startsWith(slotId + "::")) {
      rule.target = rule.target.slice(slotId.length + 2)
    }
  }
  visitAssetReferences({ nodes, interactions, dataBindings }, remember)
  return { version: 1, rootId, nodes, materials, cuboids, dataBindings, interactions, references: [...refs.values()] }
}

export function isTwinAssetBundle(value: unknown): value is TwinAssetBundle {
  if (typeof value !== "object" || !value) return false
  const b = value as Partial<TwinAssetBundle>
  return b.version === 1 && Array.isArray(b.nodes) && Boolean(b.rootId) &&
    b.nodes.some(n => n?.id === b.rootId) &&
    [b.nodes, b.materials, b.cuboids, b.dataBindings, b.interactions].every(list =>
      Array.isArray(list) && list.every(entry => typeof entry?.id === "string" && entry.id)) &&
    Array.isArray(b.references) && b.references.every(ref => typeof ref?.id === "string" &&
      ["source","condition","object","layer","view","sceneView"].includes(ref.kind))
}

export type MarkerFields = Pick<Record<string, string>,
  "alarmMesh" | "key" | "coord" | "readingField" | "timestampField" | "markerKeyFilter" | `detailField${1 | 2 | 3}`>

/** Work on the pending instance. Neither the library copy nor its originating scene is mutated. */
export function withMarkerFields(bundle: TwinAssetBundle, changes: ReadonlyMap<string, Partial<MarkerFields>>) {
  if (!changes.size) return bundle
  const dataBindings = bundle.dataBindings.map(binding => {
    const patch = changes.get(binding.id)
    if (!patch) return binding
    const fields: Record<string, string> = { ...binding.fieldMap, ...patch }
    if (patch.markerKeyFilter !== undefined) {
      fields.markerKeyFilter = patch.markerKeyFilter.trim()
      if (fields.monitorKey || fields.readingMode === "source" || fields.readingMode === "sample") {
        fields.monitorKey = fields.markerKeyFilter
      }
    }
    return { ...binding, fieldMap: fields }
  })
  return { ...bundle, dataBindings }
}

type InsertOptions = {
  name: string
  nextId: () => string
  center?: TwinVector3
  links: Map<string, string>
  includeLogic: boolean
}

/** Re-key the complete subtree as one undoable operation, preserving labels, mesh names and field names. */
export function instantiateTwinAsset(bundle: TwinAssetBundle, opts: InsertOptions) {
  const { links, includeLogic, nextId } = opts
  if (includeLogic && bundle.references.some(r => !links.get(dependencyKey(r.kind, r.id)))) {
    throw new Error("请先绑定缺失的外部引用，或选择仅复制外观")
  }
  const { nodes, materials, cuboids, dataBindings, interactions } = structuredClone(bundle)
  const ids = new Map<string, string>()
  for (const node of nodes) ids.set(node.id, "node-" + nextId())
  for (const layer of cuboids) if (!ids.has(layer.id)) ids.set(layer.id, nextId())
  for (const m of materials) ids.set(m.id, "mat-" + nextId())
  const local = (s: string) => ids.get(s) ?? s
  const resolve = (kind: LinkKind, id: string) => links.get(dependencyKey(kind, id)) ?? id
  const root = nodes.find(n => n.id === bundle.rootId)!
  function remapFields(value: unknown, key = ""): unknown {
    if (typeof value === "string") {
      if (/^(?:sourceLayerId|target-id|targetId|materialId|nodeIds?|.*NodeIds?|.*GroupId|.*ParentId|generatedByPathId|managerId|parentId|children|followTarget|target-ids)$/.test(key)) return local(value)
      if (key === "panelUid" || key === "mark-panel-uid" || key === "panel-uid") {
        return includeLogic ? resolve("layer", value) : ""
      }
    }
    if (Array.isArray(value)) return value.map(v => remapFields(v, key))
    if (value && typeof value === "object") return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, remapFields(v, k)]))
    return value
  }
  for (const n of nodes) {
    const oldId = n.id
    n.id = local(n.id)
    if (n.parentId) n.parentId = ids.get(n.parentId)
    if (n.materialId) n.materialId = local(n.materialId)
    if (n.children) n.children = n.children.filter(id => ids.has(id)).map(local)
    if (n.props) n.props = remapFields(n.props) as Record<string, unknown>
    remapPipePorts(n, ids)
    if (n.props?.markerKey === oldId) n.props.markerKey = n.id
    if (!includeLogic && n.props) delete n.props.measurementSamples
    if (n.constraint) n.constraint = remapFields(n.constraint) as typeof n.constraint
    if (n.popup) n.popup = includeLogic ? remapFields(n.popup) as typeof n.popup : undefined
  }
  for (const mat of materials) mat.id = local(mat.id)
  root.name = opts.name
  root.visible = true
  if (opts.center) root.position = [...opts.center]
  for (const layer of cuboids) {
    layer.id = local(layer.id)
    if (layer.nodeExt) layer.nodeExt = remapFields(layer.nodeExt) as typeof layer.nodeExt
    if (layer.id === root.props?.sourceLayerId || layer.id === root.id) {
      layer.name = root.name
      if (opts.center) layer.center = [...opts.center]
    }
  }
  for (const b of dataBindings) {
    b.id = "binding-" + nextId()
    b.targetNodeId = local(b.targetNodeId)
    if (b.sourceId) {
      const mapped = resolve("source", b.sourceId)
      if (mapped !== b.sourceId && b.fieldMap) delete b.fieldMap.tableId
      b.sourceId = mapped
    }
    const fm = b.fieldMap
    if (fm?.styleConditionId) fm.styleConditionId = resolve("condition", fm.styleConditionId)
    if (fm?.filterConditionId) fm.filterConditionId = resolve("condition", fm.filterConditionId)
    if (fm?.alarmTargetId) fm.alarmTargetId = local(resolve("object", fm.alarmTargetId))
    if (fm?.stationRules) setStationRules(fm, readStationRules(fm).map(rule => ({
      ...rule, targetId: local(resolve("object", rule.targetId)),
    })))
    if (fm?.alarmPanelId) fm.alarmPanelId = resolve("layer", fm.alarmPanelId)
    if (fm?.alarmAckId) fm.alarmAckId = resolve("layer", fm.alarmAckId)
    if (fm?.alarmLogId) fm.alarmLogId = resolve("layer", fm.alarmLogId)
    if (fm?.tableLayerId) fm.tableLayerId = resolve("layer", fm.tableLayerId)
    if (fm?.valueLayerId) fm.valueLayerId = resolve("layer", fm.valueLayerId)
  }
  for (const r of interactions) {
    r.id = "rule-" + nextId()
    if (r.targetNodeId) r.targetNodeId = local(r.targetNodeId)
    const kind = ruleKind(r.action)
    if (kind) r.target = kind === "object" && ids.has(r.target) ? local(r.target) : resolve(kind, r.target)
    if (r.action === VIEW_ACTION && r.targetStateId) r.targetStateId = resolve("sceneView", r.targetStateId)
    if (r.dataConditionId) r.dataConditionId = resolve("condition", r.dataConditionId)
    if (r.actionPayload?.trim().startsWith("{") && kind) {
      try {
        const payload = JSON.parse(r.actionPayload)
        if (payload && typeof payload === "object") {
          if (kind === "view") {
            const [cameraId, presetId] = r.target.split("::")
            if (payload.cameraId) payload.cameraId = cameraId
            if (presetId) payload.presetId = presetId
          }
          r.actionPayload = JSON.stringify(remapFields(payload))
        }
      } catch { /* An expression may begin with a brace. Keep it intact. */ }
    }
  }
  return {
    root,
    append(current: EditableScene): EditableScene {
      return {
        ...current, nodes: [...(current.nodes ?? []), ...nodes],
        cuboids: [...current.cuboids, ...cuboids],
        materials: [...(current.materials ?? []), ...materials],
        ...(includeLogic && dataBindings.length && { dataBindings: [...(current.dataBindings ?? []), ...dataBindings] }),
        ...(includeLogic && interactions.length && { interactions: [...(current.interactions ?? []), ...interactions] }),
      }
    },
  }
}
