import type { EditableLayer, EditableScene, InteractionRule } from "@/lib/editorTypes"
import { boardPixelsPerUnit } from "@/lib/boardGeometry"
import { VIEW_ACTION, missingViewTargets, sceneViews, type SceneView } from "@/lib/twinSceneViews"
import type { TwinCameraPresetView } from "@/lib/twinSceneTypes"

export type TourStep = {
  id: string
  target: string
  travel: number
  hold: number
  /** Retained when an existing sequence starts the next transition before this one ends. */
  legacyGap?: number
}
export type StationTour = {
  sourceId: string
  slotId: string
  title: string
  startDelay: number
  steps: TourStep[]
  captures: { cameraId: string; pose: TwinCameraPresetView }[]
}

const key = (camera: string, preset: string) => "camera:" + JSON.stringify([camera, preset])
const tourRule = (rule: InteractionRule, slot: string) =>
  rule.enabled &&
  rule.trigger === "click" &&
  rule.target === slot &&
  rule.action === VIEW_ACTION &&
  rule.order === "sequential" &&
  !rule.dataConditionId

export function hasStationTour(layer: EditableLayer, slot: string) {
  return !!layer.interactions?.some(rule => tourRule(rule, slot))
}

function findRoute(layer: EditableLayer | undefined, slot: string) {
  const rules = layer?.interactions ?? []
  const start = rules.findIndex((r) => tourRule(r, slot))
  if (start === -1) return { start: rules.length, rules: [] as InteractionRule[] }
  let end = start
  while (end < rules.length && tourRule(rules[end], slot)) end++
  return { start, rules: rules.slice(start, end) }
}

export function tourChoices(slot?: EditableLayer, captures: StationTour["captures"] = []) {
  if (!slot?.twinScene) return []
  return [
    ...sceneViews(slot).map((view) => ({
      id: "view:" + view.id,
      label: view.name,
      travel: view.camera ? (view.camera.durationSec ?? 1.5) : 0,
      camera: Boolean(view.camera),
      view,
    })),
    ...(slot.twinScene.cameras ?? []).flatMap((camera) =>
      [
        ...(camera.presets ?? []),
        ...captures.filter((entry) => entry.cameraId === camera.id).map((entry) => entry.pose),
      ].map((preset) => ({
        id: key(camera.id, preset.id),
        label: camera.name + " / " + preset.name,
        travel: preset.durationSec ?? 1.5,
        camera: true,
        view: {
          id: "tour-camera-" + camera.id + "-" + preset.id,
          name: preset.name,
          panels: [],
          nodes: [],
          camera: { cameraId: camera.id, presetId: preset.id },
        } satisfies SceneView,
      })),
    ),
  ]
}

function savedStep(rule: InteractionRule): { travel?: number; hold?: number } {
  try {
    return JSON.parse(rule.actionPayload ?? "")?.stationTour ?? {}
  } catch {
    return {}
  }
}

export function readStationTour(
  layers: readonly EditableLayer[],
  slotId: string,
  sourceId: string,
): StationTour {
  const source = layers.find((layer) => layer.id === sourceId)
  const slot = layers.find((layer) => layer.id === slotId)
  const choices = tourChoices(slot)
  const route = findRoute(source, slotId).rules
  return {
    sourceId,
    slotId,
    title: source?.name ?? "播放巡航",
    startDelay: (route[0]?.delayMs ?? 0) / 1000,
    captures: [],
    steps: route.map((rule, index) => {
      const option = choices.find(
        (item) => item.view.id === rule.targetStateId && item.id.startsWith("view:"),
      )
      const metadata = savedStep(rule)
      const travel = option?.camera ? (metadata.travel ?? option.travel) : 0
      const gap = (route[index + 1]?.delayMs ?? 0) / 1000
      const hasFollowing = index < route.length - 1
      return {
        id: rule.id,
        target: option?.id ?? "view:" + rule.targetStateId,
        travel,
        hold: metadata.hold ?? Math.max(0, gap - travel),
        ...(hasFollowing && gap < travel ? { legacyGap: gap } : {}),
      }
    }),
  }
}

export function tourTiming(tour: StationTour) {
  let start = tour.startDelay || 0
  return tour.steps.map((step, index) => {
    const entry = { start, finish: start + (step.travel || 0), id: step.id }
    const gap = step.legacyGap ?? (step.travel || 0) + (step.hold || 0)
    start += index < tour.steps.length - 1 ? Math.max(0.001, gap) : gap
    return { ...entry, next: start }
  })
}

export function commitStationTour(
  scene: EditableScene,
  tour: StationTour,
  makeId: () => string,
): EditableScene {
  const slot = scene.cuboids.find((l) => l.id === tour.slotId)
  if (!slot?.twinScene || slot.locked) throw Error("请先选择未锁定的三维场景。")
  const source = scene.cuboids.find((l) => l.id === tour.sourceId)
  if (tour.sourceId && (!source || source.locked || source.twinScene || source.widgetConfig?.mouseThrough)) {
    throw Error("请选择可点击且未锁定的看板组件。")
  }
  const timing = tourTiming(tour)
  const validSeconds = (n: number) => Number.isFinite(n) && n >= 0 && n <= 600
  if (
    !tour.title.trim() ||
    !tour.steps.length ||
    !validSeconds(tour.startDelay) ||
    tour.steps.some((step) => !validSeconds(step.travel) || !validSeconds(step.hold))
  ) {
    throw Error("请填写巡航名称和有效的镜头时间。")
  }
  const choices = tourChoices(slot, tour.captures)
  const newScenes = [...sceneViews(slot)]
  const neededPresets = new Set<string>()
  const rules: InteractionRule[] = tour.steps.map((step, index) => {
    const target = choices.find((choice) => choice.id === step.target)
    if (!target) throw Error(`第 ${index + 1} 步的机位或视图已不存在。`)
    const view = target.view
    if (!newScenes.some((item) => item.id === view.id)) newScenes.push(view)
    if (view.camera) neededPresets.add(key(view.camera.cameraId, view.camera.presetId))
    const delayMs = index
      ? Math.max(1, Math.round((timing[index].start - timing[index - 1].start) * 1000))
      : Math.round(tour.startDelay * 1000)
    return {
      id: step.id,
      name: view.name,
      trigger: "click",
      enabled: true,
      order: "sequential",
      action: VIEW_ACTION,
      target: slot.id,
      targetStateId: view.id,
      delayMs,
      actionPayload: JSON.stringify({
        stationTour: { travel: target.camera ? step.travel : 0, hold: step.hold },
      }),
    }
  })
  const cameras = slot.twinScene.cameras?.map((camera) => ({
    ...camera,
    presets: [
      ...(camera.presets ?? []),
      ...tour.captures
        .filter((c) => c.cameraId === camera.id && neededPresets.has(key(camera.id, c.pose.id)))
        .map((c) => c.pose),
    ],
  }))
  const nextSlot: EditableLayer = {
    ...slot,
    twinScene: { ...slot.twinScene, cameras },
    widgetConfig: { ...slot.widgetConfig, sceneViews: newScenes },
  }
  const nextLayers = scene.cuboids.map((layer) => (layer.id === slot.id ? nextSlot : layer))
  const byId = new Map(newScenes.map((view) => [view.id, view]))
  for (const rule of rules) {
    if (missingViewTargets(nextLayers, slot.id, byId.get(rule.targetStateId!)!).length) {
      throw Error(`视图「${rule.name}」中有失效的相机、物体或组件。`)
    }
  }
  if (source) {
    const previous = source.interactions ?? []
    const block = findRoute(source, slot.id)
    const interactions = [
      ...previous.slice(0, block.start),
      ...rules,
      ...previous.slice(block.start + block.rules.length),
    ]
    return {
      ...scene,
      cuboids: nextLayers.map((layer) => (layer.id === source.id ? { ...layer, interactions } : layer)),
    }
  }
  const w = 160 / boardPixelsPerUnit,
    h = 42 / boardPixelsPerUnit
  const [sceneX, , sceneZ] = slot.center
  // Place inside the scene's visible board rectangle. The resulting button is a normal text layer.
  const button: EditableLayer = {
    id: makeId(),
    name: tour.title.trim(),
    category: "text",
    presetId: "text-single",
    center: [
      sceneX - Math.max(0, (slot.size[0] - w) / 2 - 0.24),
      0,
      sceneZ - Math.max(0, (slot.size[2] - h) / 2 - 0.25),
    ],
    size: [Math.min(slot.size[0], w), 0.1, Math.min(slot.size[2], h)],
    color: [0.91, 0.99, 0.98],
    fontSize: 16,
    panelBackground: "#164a56",
    widgetConfig: { content: tour.title.trim(), textAlign: "center", mouseThrough: false },
    interactions: rules,
  }
  return { ...scene, cuboids: [...nextLayers, button] }
}
