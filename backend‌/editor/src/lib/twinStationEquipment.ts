import type { EditableScene } from "@/lib/editorTypes"
import { parseGltfJsonFromBytes } from "@/lib/glbMaterialExtractor"
import {
  add3,
  isStationPoint,
  mul3,
  nodeSpace,
  stationPortProps,
  stationPorts,
  sub3,
  unit3,
  withoutEquipment,
  type StationPort,
} from "@/lib/twinStationGeometry"
import type { TwinCameraPose, TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"

export type MeterBank = {
  type: "meter"
  variant: "east" | "west"
  runs: number
  spacing: number
  bypass: boolean
  walkway: boolean
}

export type Vessel = { type: "vessel"; diameter: number; height: number; legs: number }
export type Equipment = MeterBank | Vessel

export function defaultBank(variant: MeterBank["variant"] = "east"): MeterBank {
  return {
    type: "meter",
    variant,
    runs: 5,
    spacing: variant === "east" ? 1.8625 : 1.625,
    bypass: variant === "east",
    walkway: true,
  }
}

export const defaultVessel: Vessel = { type: "vessel", diameter: 2, height: 3.6, legs: 4 }

export function equipmentIssue(config: Equipment) {
  if (config.type === "meter") {
    if (!Number.isInteger(config.runs) || config.runs < 1 || config.runs > 24)
      return "计量路数应为 1 至 24 的整数。"
    if (!Number.isFinite(config.spacing) || config.spacing < 1 || config.spacing > 4)
      return "管线中心距应为 1 至 4 米。"
    if (
      !["east", "west"].includes(config.variant) ||
      typeof config.bypass !== "boolean" ||
      typeof config.walkway !== "boolean"
    )
      return "请选择有效的计量撬配置。"
  } else if (config.type === "vessel") {
    if (!Number.isFinite(config.diameter) || config.diameter < 0.8 || config.diameter > 5)
      return "筒体直径应为 0.8 至 5 米。"
    if (!Number.isFinite(config.height) || config.height < 1.2 || config.height > 12)
      return "直筒高度应为 1.2 至 12 米。"
    if (!Number.isInteger(config.legs) || config.legs < 3 || config.legs > 8)
      return "支腿数量应为 3 至 8 的整数。"
  } else return "设备类型无效。"
}

export function readEquipment(node?: TwinSceneNode): Equipment | undefined {
  if (node?.kind !== "gltfModel" || node.props?.gltfSubMesh) return
  const saved = node.props?.stationEquipment
  if (typeof saved === "string") {
    try {
      const parsed = JSON.parse(saved)
      if (parsed && !equipmentIssue(parsed)) return parsed
    } catch {
      // Older files can still be recognized by their original catalogue model.
    }
  }
  const url = String(node.props?.modelUrl ?? node.props?.gltfUrl ?? "").split(/[?#]/)[0]
  if (url === "/kits/gas-station-demo/v2/eastBank.glb") return defaultBank()
  if (url === "/kits/gas-station-demo/v2/westBank.glb") return defaultBank("west")
}

/** ZIP import rewrites kit URLs. Identify old banks from their mesh names, never the user's display name. */
export function identifyBank(bytes: Uint8Array): MeterBank | undefined {
  const nodes = parseGltfJsonFromBytes(bytes)?.nodes
  if (!Array.isArray(nodes)) return
  const names = new Set(nodes.map((n) => n?.name))
  for (const side of ["east", "west"] as const) {
    const expected = ["Collectors", "SteelWalk", "Meter_01", "Meter_02", "Meter_03", "Meter_04", "Meter_05"]
    if (nodes.length === expected.length && expected.every((name) => names.has("SM_" + side + "_" + name)))
      return defaultBank(side)
  }
}

/** Check only the header of a selected legacy upload. Some servers ignore Range requests. */
export async function readUploadedBank(modelUrl: string, signal: AbortSignal) {
  if (!/^\/api\/project-assets\/[a-f0-9]{64}\/model\/gltf-binary$/i.test(modelUrl)) return
  const buffer = new Uint8Array(65536)
  const response = await fetch(modelUrl, { signal, headers: { Range: "bytes=0-65535" } })
  if (!response.ok || !response.body) return
  const reader = response.body.getReader()
  try {
    let offset = 0
    while (offset < buffer.length) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = value.subarray(0, buffer.length - offset)
      buffer.set(chunk, offset)
      offset += chunk.length
    }
    return identifyBank(buffer.subarray(0, offset))
  } finally {
    await reader.cancel()
  }
}

type Part = {
  mesh: string
  name: string
  translation: TwinVector3
  scale?: TwinVector3
  rotation?: [number, number, number, number]
}

type Assembly = {
  parts: Part[]
  ports: StationPort[]
  size: TwinVector3
  center: TwinVector3
}

function meterAssembly(bank: MeterBank): Assembly {
  const parts: Part[] = []
  const ports: StationPort[] = []
  const half = ((bank.runs - 1) * bank.spacing) / 2
  // Distances from the instrument centre to the two headers of the original runs.
  const [front, back] = bank.variant === "east" ? [8.5875, -8.85] : [7.7875, -12.9375]
  const left = -half - 1.6125
  const right = half + (bank.bypass ? 2.475 : 0.975)
  const axis = 1.0375
  const prefix = "SM_" + bank.variant
  for (let i = 0; i < bank.runs; i++) {
    const x = i * bank.spacing - half
    parts.push({
      name: prefix + "_Meter_" + String(i + 1).padStart(2, "0"),
      mesh: bank.variant + "Run",
      translation: [x, 0, 0],
    })
  }
  if (bank.bypass) {
    parts.push({
      name: prefix + "_Bypass",
      mesh: bank.variant + "Bypass",
      translation: [half + 1.5125, 0, 0],
    })
  }
  for (const [start, z, label] of [
    [left, front, "进口"],
    [left + 0.2625, back, "出口"],
  ] as const) {
    const width = right - start
    const name = prefix + (z === front ? "_Collectors" : "_Return")
    parts.push({ name, mesh: "collector", translation: [(start + right) / 2, axis, z], scale: [width, 1, 1] })
    for (const x of [start, right]) {
      const side = x === start ? "左" : "右"
      parts.push({ name: name + side, mesh: "collectorEnd", translation: [x, axis, z] })
      ports.push({ name: label + "总管" + side + "端", point: [x + (x === start ? -0.095 : 0.095), axis, z] })
    }
    const intervals = Math.ceil((width - 1) / 4)
    for (let i = 0; i <= intervals; i++) {
      const x = start + 0.5 + ((width - 1) * i) / intervals
      parts.push({ name: name + "_Pier_" + i, mesh: "collectorSupport", translation: [x, 0, z] })
    }
  }
  const walkEnd = half + 0.69
  if (bank.walkway) {
    const positions = [-walkEnd]
    for (let i = 1; i < bank.runs; i++) positions.push((i - 0.5) * bank.spacing - half)
    positions.push(walkEnd)
    positions.forEach((x, i) => {
      parts.push({ name: prefix + "_Post_" + i, mesh: "post", translation: [x, 0, 0] })
      if (!i) return
      const start = positions[i - 1]
      parts.push({
        name: prefix + (i === 1 ? "_SteelWalk" : "_SteelWalk_" + i),
        mesh: "deck",
        translation: [(x + start) / 2, 0, 0],
        scale: [x - start, 1, 1],
      })
    })
    parts.push(
      { name: prefix + "_Left", mesh: "stairsLeft", translation: [-walkEnd, 0, 0] },
      { name: prefix + "_Right", mesh: "stairsRight", translation: [walkEnd, 0, 0] },
    )
  }
  const minX = Math.min(left - 0.1235, bank.walkway ? -walkEnd - 1.146 : 0)
  const maxX = Math.max(right + 0.1235, bank.walkway ? walkEnd + 1.146 : 0)
  return {
    parts,
    ports,
    size: [maxX - minX, 2.51, front - back + 0.718],
    center: [(minX + maxX) / 2, 1.255, (front + back) / 2],
  }
}

function vesselAssembly({ diameter, height, legs }: Vessel): Assembly {
  const radius = diameter / 2
  const base = 0.65 + diameter * 0.22
  const top = base + height
  const total = top + diameter * 0.22 + 0.264
  const headScale: TwinVector3 = [diameter, diameter, diameter]
  const intake = base + height * 0.22
  const discharge = base + height * 0.78
  const parts: Part[] = [
    { name: "Shell", mesh: "shell", translation: [0, base, 0], scale: [diameter, height, diameter] },
    { name: "Bottom", mesh: "lowerHead", translation: [0, base, 0], scale: headScale },
    { name: "Top", mesh: "upperHead", translation: [0, top, 0], scale: headScale },
    { name: "Vent", mesh: "vent", translation: [0, top + diameter * 0.22, 0] },
    { name: "Inlet", mesh: "nozzle", translation: [-radius, intake, 0], rotation: [0, 1, 0, 0] },
    { name: "Outlet", mesh: "nozzle", translation: [radius, discharge, 0] },
    { name: "Gauge", mesh: "instrument", translation: [0, base + height * 0.6, radius] },
  ]
  for (let i = 0; i < legs; i++) {
    const angle = ((i + 0.5) * 2 * Math.PI) / legs
    parts.push({
      name: "Leg_" + (i + 1),
      mesh: "leg",
      translation: [0.8 * radius * Math.cos(angle), 0, 0.8 * radius * Math.sin(angle)],
      scale: [1, base + 0.06, 1],
    })
  }
  const sections = Math.ceil(height / 2)
  for (let i = 1; i < sections; i++) {
    parts.push({
      name: "Hoop_" + i,
      mesh: "hoop",
      translation: [0, base + (height * i) / sections, 0],
      scale: [diameter, 1, diameter],
    })
  }
  return {
    parts,
    ports: [
      { name: "进料口", point: [-radius - 0.3818, intake, 0] },
      { name: "出料口", point: [radius + 0.3818, discharge, 0] },
    ],
    size: [diameter + 0.789, total, diameter * 1.01 + 0.242],
    center: [0, total / 2, 0.121 - diameter * 0.005],
  }
}

export function equipmentAssembly(config: Equipment) {
  const issue = equipmentIssue(config)
  if (issue) throw Error(issue)
  return config.type === "meter" ? meterAssembly(config) : vesselAssembly(config)
}

/** Fit the box to a 45° perspective by sliding both eye and target in the image plane.
 * The nearer edge of a long bank needs more room than the farther edge. */
export function equipmentCamera(type: Equipment["type"], { center, size }: Assembly): TwinCameraPose {
  const view = unit3(type === "meter" ? [0.63, 1.06, 0.88] : [0.6, 0.39, 1.42])
  const right = unit3([view[2], 0, -view[0]])
  const up: TwinVector3 = [view[1] * right[2], Math.hypot(view[0], view[2]), -view[1] * right[0]]
  const extent = (v: TwinVector3) => v.reduce((sum, n, i) => sum + (Math.abs(n) * size[i]) / 2, 0)
  function fit(axis: TwinVector3, slope: number) {
    const depth = mul3(view, slope)
    const hi = extent(add3(axis, depth))
    const lo = extent(sub3(axis, depth))
    return { distance: (hi + lo) / (2 * slope), offset: mul3(axis, (hi - lo) / 2) }
  }
  const slope = Math.tan(Math.PI / 8) * 0.87
  const h = fit(right, (slope * 16) / 9)
  const v = fit(up, slope)
  const target = add3(center, add3(h.offset, v.offset))
  return { target, position: add3(target, mul3(view, Math.max(h.distance, v.distance))) }
}

function boxCorners({ size, center }: Assembly) {
  return Array.from(
    { length: 8 },
    (_, i) => center.map((c, axis) => c + (i & (1 << axis) ? 0.5 : -0.5) * size[axis]) as TwinVector3,
  )
}

/** Find the nearest free X on the insertion row, including scaled and grouped equipment. */
export function equipmentPosition(scene: EditableScene, config: Equipment): TwinVector3 {
  const cameras = scene.cameras ?? []
  const main = cameras.find((c) => c.id === scene.sceneSettings?.mainCameraId) ?? cameras[0]
  const [x, , z] = scene.camera?.target ?? main?.pose?.target ?? [0, 0, 0]
  const { center, size } = equipmentAssembly(config)
  const nodes = scene.nodes ?? []
  const occupied = nodes.flatMap((node) => {
    const existing = readEquipment(node)
    if (!existing) return []
    const space = nodeSpace(nodes, node.id)
    const corners = boxCorners(equipmentAssembly(existing)).map(space.toWorld)
    const xs = corners.map((p) => p[0]),
      zs = corners.map((p) => p[2])
    if (z + center[2] + size[2] / 2 < Math.min(...zs) || z + center[2] - size[2] / 2 > Math.max(...zs))
      return []
    const gap = size[0] / 2 + 0.75
    return [{ min: Math.min(...xs) - gap - center[0], max: Math.max(...xs) + gap - center[0] }]
  })
  let candidate = x
  for (const { min, max } of occupied.sort((a, b) => a.min - b.min)) {
    if (candidate > min && candidate < max) candidate = max
  }
  let left = x
  for (const { min, max } of occupied.sort((a, b) => b.max - a.max)) {
    if (left > min && left < max) left = min
  }
  return [Number((candidate - x < x - left ? candidate : left).toFixed(3)), 0, Number(z.toFixed(3))]
}

/** Preserve all original vertex, normal, UV and PBR data. Only the GLB scene graph changes. */
export function assembleEquipmentGlb(template: Uint8Array, assembly: Assembly): Blob {
  const doc = parseGltfJsonFromBytes(template)
  if (!doc || !Array.isArray(doc.nodes) || !Array.isArray(doc.meshes)) throw Error("无法读取设备分件。")
  const view = new DataView(template.buffer, template.byteOffset, template.byteLength)
  const binaryOffset = 20 + view.getUint32(12, true)
  if (
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(4, true) !== 2 ||
    binaryOffset + 8 > template.length ||
    view.getUint32(binaryOffset + 4, true) !== 0x004e4942 ||
    binaryOffset + 8 + view.getUint32(binaryOffset, true) !== template.length
  )
    throw Error("设备分件文件不完整。")
  const ids = new Map(doc.nodes.map((n) => [n.name, n.mesh]))
  const count = doc.meshes.length
  const nodes = assembly.parts.map(({ mesh, ...props }) => {
    const index = ids.get(mesh)
    if (!Number.isInteger(index) || index < 0 || index >= count) throw Error("缺少设备分件 " + mesh)
    return { ...props, mesh: index }
  })
  const scenes = [{ nodes: nodes.map((_, i) => i) }]
  const json = new TextEncoder().encode(JSON.stringify({ ...doc, nodes, scenes, scene: 0 }))
  const padded = Math.ceil(json.length / 4) * 4
  const header = new Uint8Array(template.subarray(0, 20))
  const out = new DataView(header.buffer, header.byteOffset, header.length)
  out.setUint32(8, 20 + padded + template.length - binaryOffset, true)
  out.setUint32(12, padded, true)
  return new Blob(
    [header, json, " ".repeat(padded - json.length), new Uint8Array(template.subarray(binaryOffset))],
    {
      type: "model/gltf-binary",
    },
  )
}

export type EquipmentEdit = {
  target?: TwinSceneNode
  position?: TwinVector3
  name: string
  config: Equipment
  modelUrl: string
}

export function applyEquipment(scene: EditableScene, id: string, edit: EquipmentEdit): EditableScene {
  const nodes = scene.nodes ?? []
  const previous = nodes.find((node) => node.id === id)
  if (!edit.name.trim() || !edit.modelUrl.trim()) throw Error("设备名称或模型地址为空。")
  if (
    edit.target
      ? edit.target.id !== id ||
        previous?.kind !== "gltfModel" ||
        previous.props?.locked ||
        previous.props?.modelUrl !== edit.target.props?.modelUrl
      : previous
  )
    throw Error("所选设备已发生变化，请重新选择。")
  const { ports, size, center: pivot } = equipmentAssembly(edit.config)
  const custom = stationPorts(previous && { ...previous, props: withoutEquipment(previous.props) })
  const props: Record<string, unknown> = {
    ...previous?.props,
    kitPieceType: "gltf",
    modelUrl: edit.modelUrl,
    boundsMin: pivot.map((v, i) => v - size[i] / 2),
    boundsMax: pivot.map((v, i) => v + size[i] / 2),
    stationEquipment: JSON.stringify(edit.config),
    stationGeneratedPortCount: ports.length,
    ...stationPortProps([...ports, ...custom]),
  }
  for (const key of ["gltfUrl", "model", "sourceModelUrl"]) {
    if (typeof props[key] === "string" && props[key] === previous?.props?.modelUrl) props[key] = edit.modelUrl
  }
  const position = previous?.position ?? edit.position ?? equipmentPosition(scene, edit.config)
  if (!isStationPoint(position)) throw Error("放置坐标无效。")
  const model: TwinSceneNode = {
    id,
    kind: "gltfModel",
    position,
    visible: true,
    selectable: true,
    castShadows: true,
    receiveShadows: true,
    ...previous,
    name: edit.name.trim(),
    props,
  }
  return {
    ...scene,
    nodes: previous ? nodes.map((node) => (node.id === id ? model : node)) : [...nodes, model],
    cuboids: scene.cuboids.map((layer) =>
      typeof props.sourceLayerId === "string" && layer.id === props.sourceLayerId
        ? { ...layer, name: model.name, nodeExt: { ...layer.nodeExt, ...props } }
        : layer,
    ),
  }
}
