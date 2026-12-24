import type { EditableScene } from "@/lib/editorTypes"
import { measurementAppearance, type ReadingSample } from "@/lib/twinMeasurements"
import { nodeSpace, stationPorts, sub3, add3 } from "@/lib/twinStationGeometry"
import {
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneNode,
  type TwinVector3,
} from "@/lib/twinSceneTypes"

const flat: TwinVector3 = [0, 0, 0]
const worldOriginNode = (n: TwinSceneNode) =>
  n.independentOrigin?.enabled || n.props?.useIndependentOrigin === true

function underSceneFolder(nodes: readonly TwinSceneNode[], node: TwinSceneNode) {
  const parent = nodes.find((n) => n.id === node.parentId || n.children?.includes(node.id))
  if (!parent) return !node.parentId
  return (
    parent.props?.isBuiltinGroup === true &&
    (parent.position ?? flat).every((v) => v === 0) &&
    (parent.rotationDeg ?? flat).every((v) => v === 0) &&
    (parent.scale ?? [1, 1, 1]).every((v) => v === 1)
  )
}

export function deviceModels(nodes: readonly TwinSceneNode[]) {
  return nodes.filter(
    (n) =>
      (n.kind === "gltfModel" || n.kind === "primitive") &&
      !n.props?.gltfSubMesh &&
      !n.props?.isBuiltinGroup &&
      !n.props?.stationPipePart &&
      !n.props?.stationEnvironmentPart &&
      !n.props?.stationUnderlay &&
      !n.props?.locked &&
      n.id !== "node-ground-default" &&
      n.props?.shape !== "ground" &&
      !worldOriginNode(n) &&
      underSceneFolder(nodes, n),
  )
}

export function deviceMarkers(scene: EditableScene) {
  const nodes = scene.nodes ?? []
  return nodes.filter(
    (n) =>
      n.kind === "marker" &&
      !n.props?.locked &&
      !worldOriginNode(n) &&
      underSceneFolder(nodes, n) &&
      !(scene.dataBindings ?? []).some(
        (binding) => binding.targetNodeId === n.id && binding.mode === "lonLatAlt",
      ) &&
      (!Array.isArray(n.props?.items) || n.props.items.every((item) => !item?.useGeo)),
  )
}

export type DevicePackage = {
  id: string
  modelId: string
  markerId: string
  bindingId: string
  existingMarker: boolean
  name: string
  code: string
  offset: TwinVector3
  reading: string
  unit: string
  upperLimit: string
}

export function packageDevice(scene: EditableScene, input: DevicePackage): EditableScene {
  const current = scene.nodes ?? []
  const model = deviceModels(current).find((node) => node.id === input.modelId)
  if (!model) throw Error("请选择场景中的独立设备模型。")
  const name = input.name.trim()
  const code = input.code.trim()
  if (!name || (!input.existingMarker && !code)) throw Error("请填写设备名称和测点编号。")
  const origin = model.position ?? flat
  let marker: TwinSceneNode | undefined
  const dataBindings = [...(scene.dataBindings ?? [])]

  if (input.existingMarker) {
    const old = deviceMarkers(scene).find((node) => node.id === input.markerId)
    if (!old) throw Error("请选择独立的本地坐标标牌。")
    marker = { ...old, parentId: input.id, position: sub3(old.position ?? flat, origin) }
  } else {
    const measurement: ReadingSample = {
      name: code,
      key: code,
      position: input.offset.join(","),
      reading: input.reading,
      timestamp: "",
    }
    const fields = {
      readingMode: "sample",
      precision: "2",
      unit: input.unit,
      upperLimit: input.upperLimit,
      readingTextSize: "16",
      alarmMode: "highlight",
      alarmTargetId: model.id,
      key: "key",
      readingField: "reading",
      stationAnchor: measurement.position,
    }
    marker = {
      id: input.markerId,
      name: name + " · 测点",
      kind: "marker",
      parentId: input.id,
      position: flat,
      selectable: true,
      props: {
        ...measurementAppearance(fields),
        markerKey: input.markerId,
        items: [{ key: code, name: code, position: input.offset, stateId: "normal" }],
        measurementSamples: [measurement],
      },
    }
    dataBindings.push({
      id: input.bindingId,
      mode: "space",
      targetNodeId: marker.id,
      fieldMap: fields,
      tweenMs: 0,
    })
  }
  const group: TwinSceneNode = {
    id: input.id,
    name,
    kind: "transformGroup",
    position: origin,
    selectable: true,
    children: [model.id, marker.id],
    props: { stationDevice: true },
  }
  const owned = new Set(group.children)
  const devices = current.map((node) => {
    if (node.id === model.id) return { ...node, position: flat, parentId: group.id }
    if (node.id === marker.id) return marker
    if (node.children?.some((child) => owned.has(child)))
      return { ...node, children: node.children.filter((child) => !owned.has(child)) }
    return node
  })
  const cuboids = scene.cuboids.map((layer) =>
    layer.id === model.props?.sourceLayerId || layer.id === marker.props?.sourceLayerId
      ? { ...layer, center: layer.id === model.props?.sourceLayerId ? flat : (marker.position ?? flat) }
      : layer,
  )
  return {
    ...scene,
    cuboids,
    dataBindings,
    nodes: [...devices, ...(!input.existingMarker ? [marker] : []), group],
  }
}

export function repositionPort(
  nodes: readonly TwinSceneNode[],
  sourceId: string,
  sourcePort: number,
  targetId: string,
  targetPort: number,
) {
  const source = nodes.find((n) => n.id === sourceId)
  const target = nodes.find((n) => n.id === targetId)
  const from = stationPorts(source)[sourcePort]
  const to = stationPorts(target)[targetPort]
  if (!source || !target || !from || !to) throw Error("请选择两个有效的接口。")
  const anchor = nodes.find((n) => n.id === source.parentId && n.props?.stationDevice === true) ?? source
  let ancestor: TwinSceneNode | undefined = target
  const visited = new Set<string>()
  while (ancestor && !visited.has(ancestor.id)) {
    if (ancestor.id === anchor.id) throw Error("请选择另一台设备或一端独立的管线。")
    visited.add(ancestor.id)
    ancestor = nodes.find((n) => n.id === ancestor!.parentId)
  }
  const fromWorld = nodeSpace(nodes, sourceId).toWorld(from.point)
  const toWorld = nodeSpace(nodes, targetId).toWorld(to.point)
  const parentSpace = nodeSpace(nodes, anchor.parentId)
  const correction = sub3(parentSpace.toLocal(toWorld), parentSpace.toLocal(fromWorld))
  return { id: anchor.id, position: add3(anchor.position ?? flat, correction) }
}

const sceneryRoot = "station-environment"
const streetTree = "/kits/station-authoring/linden.glb"
const land = "/kits/modellib/glb/environment/"
const grassTexture = "/kits/materials/textures/3d-mat-224_albedo.webp"

export const STATION_ENVIRONMENTS = {
  clear: {
    name: "晴天下午",
    hour: 13.7,
    sun: 4.6,
    ambient: 1.1,
    hue: "#fff4e4",
    sky: "#b5d3e9",
    fog: "#b5cbd8",
    azimuth: -23,
  },
  overcast: {
    name: "阴天巡检",
    hour: 10.4,
    sun: 1.25,
    ambient: 1.25,
    hue: "#f0f3f5",
    sky: "#aebac3",
    fog: "#b9c6cc",
    azimuth: -20,
  },
  evening: {
    name: "黄昏暖光",
    hour: 17.6,
    sun: 3.9,
    ambient: 0.72,
    hue: "#ffd2a0",
    sky: "#b9b8da",
    fog: "#cbb6ab",
    azimuth: 31,
  },
  night: {
    name: "夜间值守",
    hour: 22.0,
    sun: 0.27,
    ambient: 0.32,
    hue: "#baccff",
    sky: "#20354f",
    fog: "#394b66",
    azimuth: 16,
  },
} as const

export type EnvironmentChoice = keyof typeof STATION_ENVIRONMENTS
export type EnvironmentEdit = {
  mode: EnvironmentChoice
  landscape: "keep" | "replace" | "remove"
  width: number
  depth: number
  height: number
}

export function applyStationEnvironment(
  scene: EditableScene,
  edit: EnvironmentEdit,
  makeId = () => sceneryRoot,
): EditableScene {
  const look = STATION_ENVIRONMENTS[edit.mode]
  const previousSettings = scene.sceneSettings ?? createDefaultTwinSceneSettings()
  const defaults = createDefaultTwinSkySettings()
  const sky = scene.sky ?? defaults
  const fogDistance = Math.max(80, edit.width, edit.depth)
  const result: EditableScene = {
    ...scene,
    sceneSettings: {
      ...previousSettings,
      viewportShading: "rendered",
      dayNight: { ...previousSettings.dayNight, mode: "manual", hour: look.hour },
    },
    sky: {
      ...sky,
      type: "dynamic",
      skyAlpha: 1,
      skyColor: look.sky,
      skyTexturesCluster: undefined,
      hdriUrl: undefined,
      ibl: { ...sky.ibl, source: "sky", url: undefined, reflectionIntensity: 0.85, diffuseIntensity: 0.4 },
      sun: {
        ...defaults.sun,
        ...sky.sun,
        intensity: look.sun,
        azimuthDeg: look.azimuth,
        color: look.hue,
        affectSky: true,
        shadowsEnabled: true,
        shadowStrength: edit.mode === "overcast" ? 0.38 : 0.8,
      },
      ambient: { intensity: look.ambient, topColor: look.sky, bottomColor: "#9d9b84" },
      fog: {
        ...sky.fog,
        enabled: true,
        volumetricEnabled: false,
        color: look.fog,
        density: 0,
        startDistance: fogDistance * 1.15,
        endDistance: fogDistance * 5,
      },
      weather: { ...sky.weather, weatherType: "none" },
    },
  }
  if (edit.landscape === "keep") return result
  const previousNodes = scene.nodes ?? []
  const old = previousNodes.find((n) => n.props?.stationEnvironment === true)
  const clear = (node: TwinSceneNode) =>
    node.id !== old?.id && !(node.parentId === old?.id && node.props?.stationEnvironmentPart)
  const nodes = previousNodes.filter(clear)
  if (edit.landscape === "remove") return { ...result, nodes }
  const rootId = old?.id ?? makeId()
  const w = edit.width,
    d = edit.depth,
    base = edit.height
  const patchMaterial = (id: string) => ({
    id,
    name: "场站草地",
    kind: "pbr" as const,
    pbr: {
      albedoColor: "#c7c9ad",
      albedoTextureUrl: grassTexture,
      albedoUvScale: [w / 12, d / 12] as [number, number],
      roughness: 0.81,
      metallic: 0,
    },
  })
  const grassId = rootId + "-grass-material"
  const replaceMaterial = patchMaterial(grassId)
  const materials = [...(scene.materials ?? []).filter((mat) => mat.id !== grassId), replaceMaterial]
  const children: TwinSceneNode[] = [
    {
      id: rootId + "-terrain",
      name: "草地地坪",
      kind: "primitive",
      position: [0, -0.16, 0],
      materialId: grassId,
      selectable: false,
      receiveShadows: true,
      castShadows: false,
      props: { shape: "box", width: w, height: 0.24, depth: d },
    },
  ]
  function model(
    key: string,
    name: string,
    modelUrl: string,
    position: TwinVector3,
    scale: TwinVector3,
    yaw: number,
  ) {
    children.push({
      id: rootId + "-" + key,
      name,
      kind: "gltfModel",
      position,
      scale,
      rotationDeg: [0, yaw, 0],
      selectable: false,
      castShadows: key.startsWith("tree"),
      receiveShadows: true,
      props: { kitPieceType: "gltf", modelUrl },
    })
  }
  for (let i = 0; i < 9; i++) {
    const x = (i / 8 - 0.5) * w * 0.92
    const s = 1 + (((i * 11) % 7) - 3) * 0.065
    for (const side of [-1, 1]) {
      model(
        `tree-${i}-${side}`,
        "周界行道树",
        streetTree,
        [x, -0.05, side * d * 0.46],
        [s, s, s],
        i * 71 + side * 15,
      )
    }
  }
  for (const side of [-1, 1]) {
    const distance = Math.max(w, d)
    model(
      "hills-" + side,
      "远景山地",
      land + (side < 0 ? "mountain-a.glb" : "mountain-b.glb"),
      [w * 0.43 * side, -1, -d * 1.7],
      [distance / 14, distance / 22, distance / 14],
      side * 31,
    )
    for (let i = 0; i < 4; i++) {
      model(
        `tree-side-${side}-${i}`,
        "周界行道树",
        streetTree,
        [side * w * 0.46, -0.05, (i / 3 - 0.5) * d * 0.63],
        [1, 1.06, 1],
        i * 54 + side * 30,
      )
    }
  }
  return {
    ...result,
    materials,
    nodes: [
      ...nodes.map((node) => (node.id === "node-ground-default" ? { ...node, visible: false } : node)),
      {
        id: rootId,
        name: "场站环境",
        kind: "transformGroup",
        position: [0, base, 0],
        selectable: true,
        children: children.map((node) => node.id),
        props: { stationEnvironment: true, stationTerrainWidth: w, stationTerrainDepth: d },
      },
      ...children.map((node) => ({
        ...node,
        parentId: rootId,
        props: { ...node.props, stationEnvironmentPart: true },
      })),
    ],
  }
}
