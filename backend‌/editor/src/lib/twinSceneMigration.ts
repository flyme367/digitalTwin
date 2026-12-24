import { colorHex } from "@/lib/boardRuntimeDefaults"
import type { ComponentCategoryId } from "@/lib/editorTypes"
import type { Cuboid, Scene } from "@/lib/projects"
import {
  createDefaultTwinCamera,
  type TwinLegacyCuboid,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"

const categoryPrefixes = ["chart", "text", "media", "control", "map", "3d", "topology", "suite"] as const

export function inferLayerCategory(layer: Cuboid): Exclude<ComponentCategoryId, "all"> | "shape" {
  if (layer.category && layer.category !== "all") return layer.category
  if (layer.twinScene) return "3d"
  if (layer.chart) return "chart"
  if (layer.control) return "control"
  return categoryPrefixes.find((category) => layer.presetId?.startsWith(`${category}-`)) ?? "shape"
}

function cuboidProps(cuboid: TwinLegacyCuboid) {
  return {
    shape: "box",
    width: cuboid.size[0],
    height: cuboid.size[1],
    depth: cuboid.size[2],
    color: colorHex(cuboid.color),
    legacyPresetId: cuboid.presetId ?? "",
    ...(cuboid.presetId !== undefined ? { presetId: cuboid.presetId } : {}),
  }
}

/** Promotes the 3D objects of a board to V2, retaining ordinary CanvasLayer metadata. */
export function upgradeTwinScene<T extends Scene>(scene: T, legacyCuboids: TwinLegacyCuboid[] = []): T {
  const viewIs3d = scene.view === "scene"
  const fromV1 = scene.schemaVersion === 1 || scene.schemaVersion === undefined
  const originalNodes = scene.nodes ?? []
  const sourceIds = new Set(originalNodes.map((node) => node.props?.sourceLayerId))
  const recordIds = new Set(legacyCuboids.map((cuboid) => cuboid.id))
  const unpairedLayers = viewIs3d
    ? (scene.cuboids ?? []).map((layer, index) => ({ layer, id: layer.id || `layer-${index}` })).filter(({ layer, id }) => {
        if (sourceIds.has(id) || layer.twinScene || layer.chart || /^3d-whaletwin(?:-|$)/.test(layer.presetId ?? "")) return false
        const category = inferLayerCategory(layer)
        return (category === "shape" || category === "3d") && (
          fromV1 || !(layer.nodeKind || layer.nodeExt || layer.materialId) || recordIds.has(id)
        )
      })
    : []
  if (scene.schemaVersion !== 1 && legacyCuboids.length === 0 && unpairedLayers.length === 0 && (
    !viewIs3d || scene.schemaVersion === 2
  )) return scene

  const nodes: TwinSceneNode[] = [...originalNodes]
  const nodeIds = new Set(nodes.map((node) => node.id))
  const reserveId = (preferred: string, explicit = true) => {
    let id = preferred
    for (let suffix = 2; nodeIds.has(id) || ((!explicit || id !== preferred) && recordIds.has(id)); suffix++) {
      id = `${preferred}-${suffix}`
    }
    nodeIds.add(id)
    return id
  }
  for (const { layer, id } of unpairedLayers) {
    sourceIds.add(id)
    const existing = nodes.findIndex((node) => node.id === id && node.props?.sourceLayerId === undefined)
    if (existing >= 0) {
      const node = nodes[existing]
      nodes[existing] = { ...node, props: { ...node.props, sourceLayerId: id } }
      continue
    }

    const typed = layer.nodeKind !== undefined
    const props: Record<string, unknown> = {
      ...cuboidProps(layer),
      ...layer.nodeExt,
      sourceLayerId: id,
      ...(layer.locked ? { locked: true } : {}),
    }
    if (typed) delete props.legacyPresetId
    if ((typed || layer.materialId) && layer.nodeExt?.color === undefined) delete props.color
    const castShadows = layer.nodeExt?.castShadows
    const explicitShadows = typeof castShadows === "boolean" ? castShadows
      : typeof castShadows === "number" ? castShadows !== 0
      : typeof castShadows === "string" ? castShadows === "true" || castShadows === "1" : undefined
    const [width, height, depth] = layer.size
    const y = layer.center[1]
    const isGround = layer.presetId === "3d-ground" || (height <= 0.6 && y <= 0.15 && width >= 4 && depth >= 4)
    nodes.push({
      id: reserveId(id),
      name: layer.name || id,
      kind: layer.nodeKind ?? "primitive",
      position: layer.center,
      rotationDeg: [layer.rotateX ?? 0, -(layer.rotation ?? 0), layer.rotateY ?? 0],
      opacity: Math.max(layer.opacity ?? 1, 0.05),
      visible: !layer.hidden,
      selectable: !layer.locked,
      castShadows: explicitShadows !== false && !(isGround && Math.abs(y) <= (explicitShadows ? 1e-4 : 0.5)),
      materialId: layer.materialId,
      props,
    })
  }
  for (const [index, cuboid] of legacyCuboids.entries()) {
    const id = cuboid.id?.trim() ? cuboid.id : undefined
    if (id && (sourceIds.has(id) || originalNodes.some((node) => node.id === id))) continue
    const nodeId = reserveId(id ?? `legacy-cuboid-${index + 1}`, id !== undefined)
    nodes.push({
      id: nodeId,
      name: cuboid.name || nodeId,
      kind: "primitive",
      position: cuboid.center,
      rotationDeg: [0, -(cuboid.rotation ?? 0), 0],
      opacity: cuboid.opacity ?? 1,
      castShadows: cuboid.presetId !== "3d-ground",
      props: { ...cuboidProps(cuboid), ...(cuboid.category ? { category: cuboid.category } : {}) },
    })
  }
  const camera = fromV1 && !scene.cameras?.length
    ? { ...createDefaultTwinCamera(scene.camera ?? undefined), id: scene.sceneSettings?.mainCameraId ?? "cam-main" }
    : undefined
  const sceneSettings = fromV1 && !scene.sceneSettings?.background
    ? { ...scene.sceneSettings, background: scene.background === null ? "#131820" : scene.background ?? "#1c222a" }
    : scene.sceneSettings
  if (nodes.length > 2048) throw new Error("迁移后的 3D 场景超过 2048 个节点")
  return {
    ...scene,
    schemaVersion: 2,
    nodes,
    ...(sceneSettings ? { sceneSettings } : {}),
    ...(camera ? { cameras: [camera] } : {}),
  }
}

/** Normalizes saved or imported scenes, including embedded and foreground/background scenes. */
export function upgradeProjectTwinScenes(scene: Scene, decoded?: Scene): Scene {
  const mergeWireNodes = (value: Scene, wire: Scene | undefined) => {
    if (!wire?.nodes?.length) return value
    const ids = new Set(value.nodes?.map((node) => node.id))
    const additions = wire.nodes.filter((node) => !ids.has(node.id))
    return additions.length ? { ...value, nodes: [...(value.nodes ?? []), ...additions] } : value
  }
  const upgraded = upgradeTwinScene(mergeWireNodes(scene, decoded))
  const layers = upgraded.cuboids?.map((layer, index) => {
    if (!layer.twinScene) return layer
    const wireLayer = decoded?.cuboids?.find((item) => item.id === (layer.id || `layer-${index}`))
    return {
      ...layer,
      twinScene: upgradeProjectTwinScenes({ ...layer.twinScene, view: "scene" }, wireLayer?.twinScene ?? undefined),
    }
  })
  return {
    ...upgraded,
    ...(layers ? { cuboids: layers } : {}),
    ...(upgraded.foreboard ? { foreboard: upgradeProjectTwinScenes(upgraded.foreboard, decoded?.foreboard ?? undefined) } : {}),
    ...(upgraded.backboard ? { backboard: upgradeProjectTwinScenes(upgraded.backboard, decoded?.backboard ?? undefined) } : {}),
  }
}
