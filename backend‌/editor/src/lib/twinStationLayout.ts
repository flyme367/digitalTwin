import type { EditableScene } from "@/lib/editorTypes"
import type { TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"
import { parseGltfJsonFromBytes } from "@/lib/glbMaterialExtractor"
import { deviceModels } from "@/lib/twinStationScene"
import { STATION_ASSET_PRESETS } from "@/lib/twinStationAssets"
import { readEquipment, equipmentAssembly } from "@/lib/twinStationEquipment"
import type { Drawing, PlanPoint } from "@/lib/twinStationCad"

export type PlanSettings = {
  origin: TwinVector3
  yaw: number
  scale: number
  opacity: number
  hidden: string[]
  visible: boolean
}
export type LayoutItem = {
  id: string
  name: string
  x: number
  z: number
  yaw: number
  width: number
  depth: number
  localYaw?: number
  added?: TwinSceneNode
}
export type LayoutEdit = { items: LayoutItem[]; baseId?: string; plan?: TwinSceneNode; fit: boolean }
export const defaultPlan: PlanSettings = {
  origin: [0, -0.015, 0],
  yaw: 0,
  scale: 1,
  opacity: 0.86,
  hidden: [],
  visible: true,
}
const radians = Math.PI / 180
export function drawingPoint(drawing: Drawing, s: PlanSettings, [u, v]: PlanPoint): PlanPoint {
  const x = (u - drawing.width / 2) * s.scale,
    z = (v - drawing.height / 2) * s.scale
  const a = s.yaw * radians
  return [s.origin[0] + Math.cos(a) * x + Math.sin(a) * z, s.origin[2] - Math.sin(a) * x + Math.cos(a) * z]
}
export function planPoint(drawing: Drawing, s: PlanSettings, [x, z]: PlanPoint): PlanPoint {
  const u = (x - s.origin[0]) / s.scale,
    v = (z - s.origin[2]) / s.scale,
    a = s.yaw * radians
  return [
    drawing.width / 2 + u * Math.cos(a) - v * Math.sin(a),
    drawing.height / 2 + u * Math.sin(a) + v * Math.cos(a),
  ]
}
export function calibratePlan(
  drawing: Drawing,
  settings: PlanSettings,
  a: PlanPoint,
  b: PlanPoint,
  metres: number,
) {
  const length = Math.hypot(a[0] - b[0], a[1] - b[1])
  if (length < 1e-8 || !(Number.isFinite(metres) && metres > 0))
    throw Error("请在图上选取两个不同位置并填写实际距离。")
  const scale = metres / length
  checkPlanScale(drawing, scale)
  const before = drawingPoint(drawing, settings, a),
    after = drawingPoint(drawing, { ...settings, scale }, a)
  const [x, y, z] = settings.origin
  return {
    ...settings,
    scale,
    origin: [x + before[0] - after[0], y, z + before[1] - after[1]] as TwinVector3,
  }
}
export function checkPlanScale(drawing: Drawing, scale: number) {
  const extent = Math.max(drawing.width, drawing.height) * scale
  if (
    ![drawing.width, drawing.height, scale].every((v) => Number.isFinite(v) && v > 0) ||
    !Number.isFinite(extent) ||
    extent < 0.01 ||
    extent > 100000
  )
    throw Error("底图最长边应在 0.01 至 100000 米之间，请核对单位或重新标定。")
}

export function layoutItem(node: TwinSceneNode, source = node): LayoutItem {
  const props = source.props
  const cfg = readEquipment(source)
  const preset = STATION_ASSET_PRESETS.find((p) => p.id === props?.presetId || p.assetUrl === props?.modelUrl)
  const min = props?.boundsMin,
    max = props?.boundsMax
  const bounds =
    Array.isArray(min) && Array.isArray(max) ? max.map((v, i) => Number(v) - Number(min[i])) : undefined
  const [w, , d] = cfg ? equipmentAssembly(cfg).size : (bounds ?? preset?.defaultSize3D ?? [1, 1, 1])
  const dimensions = (value: number, i: number) =>
    Math.max(
      0.15,
      Math.abs((value || 1) * (node.scale?.[i] ?? 1) * (node === source ? 1 : (source.scale?.[i] ?? 1))),
    )
  const localYaw = node === source ? 0 : (source.rotationDeg?.[1] ?? 0)
  return {
    id: node.id,
    name: node.name,
    x: node.position?.[0] ?? 0,
    z: node.position?.[2] ?? 0,
    yaw: (node.rotationDeg?.[1] ?? 0) + localYaw,
    localYaw,
    width: dimensions(w, 0),
    depth: dimensions(d, 2),
  }
}
export function layoutItems(scene: EditableScene) {
  const nodes = scene.nodes ?? []
  const models = deviceModels(nodes)
  const result = models.map((n) => layoutItem(n))
  for (const group of nodes) {
    if (!group.props?.stationDevice || group.props.locked || group.parentId) continue
    const model = nodes.find(
      (n) => n.parentId === group.id && (n.kind === "gltfModel" || n.kind === "primitive"),
    )
    if (model) result.push(layoutItem(group, model))
  }
  return result
}

export function alignLayout(items: LayoutItem[], ids: string[], axis: "x" | "z", distribute: boolean) {
  const selected = items.filter((item) => ids.includes(item.id)).sort((a, b) => a[axis] - b[axis])
  if (selected.length < (distribute ? 3 : 2)) return items
  const first = selected[0][axis],
    step = (selected.at(-1)![axis] - first) / (selected.length - 1)
  const target = selected.find((n) => n.id === ids[0])![axis]
  return items.map((item) => {
    const i = selected.indexOf(item)
    return i < 0 ? item : { ...item, [axis]: distribute ? first + step * i : target }
  })
}

export function applyLayout(scene: EditableScene, edit: LayoutEdit): EditableScene {
  const rows = new Map(edit.items.map((item) => [item.id, item]))
  const previous = scene.nodes ?? []
  const eligible = new Set(layoutItems(scene).map((n) => n.id))
  const moved = new Map<string, TwinVector3>()
  function place(n: TwinSceneNode) {
    const item = rows.get(n.id)
    if (!item || (!item.added && !eligible.has(n.id))) return n
    const { x, z, yaw } = item
    if (![x, z, yaw].every(Number.isFinite)) throw Error(n.name + " 的坐标或角度无效。")
    const position: TwinVector3 = [x, n.position?.[1] ?? 0, z]
    const rotationDeg: TwinVector3 = [
      n.rotationDeg?.[0] ?? 0,
      yaw - (item.localYaw ?? 0),
      n.rotationDeg?.[2] ?? 0,
    ]
    if (
      (n.position?.[0] ?? 0) === x &&
      (n.position?.[2] ?? 0) === z &&
      (n.rotationDeg?.[1] ?? 0) === rotationDeg[1]
    )
      return n
    if (typeof n.props?.sourceLayerId === "string") moved.set(n.props.sourceLayerId, position)
    return { ...n, position, rotationDeg }
  }
  const nodes = previous.flatMap((n) =>
    n.id === edit.baseId && n.props?.stationUnderlay ? (edit.plan ? [edit.plan] : []) : [place(n)],
  )
  for (const item of edit.items) if (item.added) nodes.push(place(item.added))
  if (edit.plan && !nodes.some((n) => n.id === edit.plan!.id)) nodes.push(edit.plan)
  const cuboids = scene.cuboids.map((c) => (moved.has(c.id) ? { ...c, center: moved.get(c.id)! } : c))
  const result: EditableScene = { ...scene, nodes, cuboids }
  if (edit.fit && edit.plan?.position && edit.plan.props) {
    const camera =
      scene.cameras?.find((c) => c.id === scene.sceneSettings?.mainCameraId) ?? scene.cameras?.[0]
    const target = edit.plan.position
    const distance = Number(edit.plan.props.stationPlanExtent) * 1.62
    const position: TwinVector3 = [target[0], target[1] + distance, target[2] + distance * 0.22]
    result.camera = { position, target }
    if (camera)
      result.cameras = scene.cameras!.map((c) =>
        c === camera ? { ...c, pose: { position, target }, far: Math.max(c.far ?? 10000, distance * 3) } : c,
      )
  }
  return result
}

// A normal GLB contains both the rendered plan and the vector source for later re-calibration.
// Keeping the image embedded also makes offline package import independent of local file paths.
export function planModel(drawing: Drawing, settings: PlanSettings, png: Uint8Array) {
  checkPlanScale(drawing, settings.scale)
  if (
    ![...settings.origin, settings.yaw, settings.opacity].every(Number.isFinite) ||
    settings.opacity < 0 ||
    settings.opacity > 1
  )
    throw Error("请检查底图的坐标、旋转角和不透明度。")
  const x = (drawing.width * settings.scale) / 2,
    z = (drawing.height * settings.scale) / 2
  const vertices = new Float32Array([-x, 0, -z, -x, 0, z, x, 0, z, x, 0, -z])
  const normals = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0])
  const uv = new Float32Array([0, 0, 0, 1, 1, 1, 1, 0])
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3])
  const chunks = [vertices, normals, uv, indices, png]
  let offset = 0
  const bufferViews = chunks.map((chunk) => {
    const start = offset
    offset += chunk.byteLength
    return { buffer: 0, byteOffset: start, byteLength: chunk.byteLength }
  })
  const asJson = {
    asset: { version: "2.0", generator: "Station layout" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Plan", mesh: 0 }],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] },
    ],
    extensionsUsed: ["KHR_materials_unlit"],
    materials: [
      {
        doubleSided: true,
        alphaMode: "BLEND",
        extensions: { KHR_materials_unlit: {} },
        pbrMetallicRoughness: {
          baseColorFactor: [1, 1, 1, settings.opacity],
          baseColorTexture: { index: 0 },
          metallicFactor: 0,
          roughnessFactor: 1,
        },
      },
    ],
    textures: [{ source: 0 }],
    images: [{ mimeType: "image/png", bufferView: 4 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [-x, 0, -z], max: [x, 0, z] },
      { bufferView: 1, componentType: 5126, count: 4, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: 4, type: "VEC2" },
      { bufferView: 3, componentType: 5123, count: 6, type: "SCALAR" },
    ],
    bufferViews,
    buffers: [{ byteLength: offset }],
    extras: { stationPlan: { drawing, settings } },
  }
  const json = new TextEncoder().encode(JSON.stringify(asJson))
  const padded = Math.ceil(json.length / 4) * 4,
    binary = Math.ceil(offset / 4) * 4
  const bytes = new Uint8Array(28 + padded + binary)
  const view = new DataView(bytes.buffer)
  ;[0x46546c67, 2, bytes.length, padded, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true))
  bytes.fill(32, 20, 20 + padded)
  bytes.set(json, 20)
  view.setUint32(20 + padded, binary, true)
  view.setUint32(24 + padded, 0x004e4942, true)
  chunks.forEach((chunk, i) =>
    bytes.set(
      new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
      28 + padded + bufferViews[i].byteOffset,
    ),
  )
  return new Blob([bytes], { type: "model/gltf-binary" })
}

export function decodePlan(bytes: Uint8Array) {
  const doc = parseGltfJsonFromBytes(bytes)
  const plan = (doc?.extras as { stationPlan?: { drawing: Drawing; settings: PlanSettings } } | undefined)
    ?.stationPlan
  const view = Array.isArray(doc?.bufferViews) ? doc.bufferViews[4] : undefined
  if (
    !plan ||
    !Array.isArray(plan.drawing?.paths) ||
    !Array.isArray(plan.settings?.hidden) ||
    !view ||
    !Number.isInteger(view.byteOffset) ||
    view.byteOffset < 0 ||
    !Number.isInteger(view.byteLength)
  )
    throw Error("底图缺少可编辑的原始数据。")
  const { drawing, settings } = plan
  checkPlanScale(drawing, settings.scale)
  if (
    !["dxf", "image"].includes(drawing.kind) ||
    typeof drawing.name !== "string" ||
    typeof drawing.unit !== "string" ||
    drawing.paths.length > 30000 ||
    !Array.isArray(settings.origin) ||
    settings.origin.length !== 3 ||
    ![...settings.origin, settings.yaw, settings.opacity].every(Number.isFinite) ||
    settings.opacity < 0 ||
    settings.opacity > 1 ||
    typeof settings.visible !== "boolean" ||
    !settings.hidden.every((layer) => typeof layer === "string")
  )
    throw Error("底图范围或标定信息无效，请替换底图。")
  let vertices = 0
  for (const path of drawing.paths) {
    if (
      !path ||
      typeof path.layer !== "string" ||
      !Array.isArray(path.points) ||
      (vertices += path.points.length) > 250000 ||
      path.points.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) ||
      (path.text !== undefined && typeof path.text !== "string")
    )
      throw Error("底图几何信息无效，请替换底图。")
  }
  const start = 28 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true) + view.byteOffset
  if (
    start < 28 ||
    view.byteLength < 8 ||
    start + view.byteLength > bytes.length ||
    ![137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[start + i] === v)
  )
    throw Error("底图图片数据不完整。")
  return {
    ...plan,
    png: new Blob([new Uint8Array(bytes.subarray(start, start + view.byteLength))], { type: "image/png" }),
  }
}
export function planNode(
  id: string,
  url: string,
  d: Drawing,
  s: PlanSettings,
  original?: TwinSceneNode,
): TwinSceneNode {
  return {
    ...original,
    id,
    kind: "gltfModel",
    name: "底图 · " + d.name,
    position: s.origin,
    rotationDeg: [0, s.yaw, 0],
    scale: [1, 1, 1],
    selectable: false,
    visible: s.visible,
    castShadows: false,
    receiveShadows: false,
    props: {
      ...original?.props,
      modelUrl: url,
      kitPieceType: "gltf",
      stationUnderlay: true,
      stationPlanExtent: Math.hypot(d.width, d.height) * s.scale,
    },
  }
}
