import {
  add3,
  dot3,
  isStationPoint,
  mix3,
  mul3,
  nodeSpace,
  norm3,
  stationPortProps,
  stationPorts,
  sub3,
  unit3,
  type StationPort,
} from "@/lib/twinStationGeometry"
import type { EditableScene } from "@/lib/editorTypes"
import type { TwinMaterialDef, TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"

export type PipeJunction = { routeId: string; segment: number; fraction: number }
export type PipePort = { nodeId: string; name: string; index: number }
export type PipeRun = {
  id: string
  name: string
  points: TwinVector3[]
  diameter: number
  bend: number
  color: string
  flanges: boolean
  junction?: PipeJunction
  startPort?: PipePort
  endPort?: PipePort
  orthogonal?: "X" | "Y" | "Z"
}
export type PipeNetwork = { name: string; runs: PipeRun[] }
export type PipeDraft = {
  networkId: string
  network: PipeNetwork
  runId: string
  planeY: number
  gridStep: number
  snap: boolean
  picking: boolean
  attachTo?: string
  error?: string
}

const pipeProperty = "stationPipeNetwork"
const tubeFinish = "/kits/station-authoring/pipe-finish.png"
export const STATION_PIPE_STEEL: TwinMaterialDef = {
  id: "station-pipe-steel",
  kind: "pbr",
  name: "管件 · 拉丝钢",
  pbr: { albedoColor: "#8798a6", metallic: 0.55, roughness: 0.4 },
}
export const PIPE_MAX_POINTS = 96

export function newPipeRun(id: string, name: string, source?: PipeRun): PipeRun {
  return {
    id,
    name,
    points: [],
    diameter: source?.diameter ?? 0.3,
    bend: source?.bend ?? 0.45,
    color: source?.color ?? "#d9a02e",
    flanges: source?.flanges ?? true,
  }
}

function validPipePort(port?: PipePort) {
  return (
    port === undefined ||
    (port &&
      typeof port.nodeId === "string" &&
      typeof port.name === "string" &&
      Number.isInteger(port.index) &&
      port.index >= 0)
  )
}

export function readPipeNetwork(node?: TwinSceneNode): PipeNetwork | undefined {
  const stored = node?.props?.[pipeProperty]
  if (typeof stored !== "string") return
  try {
    const definition = JSON.parse(stored) as PipeNetwork
    if (typeof definition.name !== "string" || !Array.isArray(definition.runs) || !definition.runs.length)
      return
    if (
      definition.runs.every(
        (run) =>
          typeof run.id === "string" &&
          typeof run.name === "string" &&
          validPipePort(run.startPort) &&
          validPipePort(run.endPort) &&
          (!run.orthogonal || ["X", "Y", "Z"].includes(run.orthogonal)) &&
          Array.isArray(run.points) &&
          run.points.length >= 2 &&
          run.points.every(isStationPoint),
      )
    )
      return definition
  } catch {
    // The underlying pipeline nodes still render if an older project lacks valid authoring data.
  }
}

export function activePipeRun(draft: PipeDraft) {
  return draft.network.runs.find((run) => run.id === draft.runId)
}

export function isPipePortSource(node: TwinSceneNode) {
  return (node.kind === "gltfModel" || node.kind === "primitive") && !node.props?.stationPipePart
}

/** Resolve by stable node ID and port name. A user port can move past newly generated ports. */
function portIndex(node: TwinSceneNode, port: PipePort) {
  const ports = stationPorts(node)
  if (ports[port.index]?.name === port.name) return port.index
  const matches = ports.flatMap((p, i) => (p.name === port.name ? [i] : []))
  return matches.length === 1 ? matches[0] : -1
}

export function pipePortChoices(nodes: readonly TwinSceneNode[], networkId: string) {
  const network = nodeSpace(nodes, networkId)
  return nodes.flatMap((node) => {
    if (!isPipePortSource(node)) return []
    const ports = stationPorts(node)
    if (!ports.length) return []
    const space = nodeSpace(nodes, node.id)
    return ports.map(({ name, point }, index) => ({
      id: JSON.stringify([node.id, index]),
      label: node.name + " · " + name,
      port: { nodeId: node.id, name, index },
      local: network.toLocal(space.toWorld(point)),
    }))
  })
}

export function setPipePort(
  run: PipeRun,
  end: "startPort" | "endPort",
  choice?: { port: PipePort; local: TwinVector3 },
): Partial<PipeRun> {
  if (!choice) return { [end]: undefined }
  if ((end === "startPort" && run.junction) || (end === "endPort" && !run.points.length)) return {}
  const points = run.points.slice()
  points[end === "startPort" ? 0 : Math.max(1, points.length - 1)] = choice.local
  return { points, [end]: choice.port }
}

/** Bake resolved positions back to ordinary pipeline geometry for previews and offline publication. */
function resolvePipePorts(nodes: readonly TwinSceneNode[], id: string, network: PipeNetwork) {
  if (!network.runs.some((r) => r.startPort || r.endPort)) return network
  const space = nodeSpace(nodes, id)
  const runs = network.runs.map((run) => {
    let next = run
    for (const key of ["startPort", "endPort"] as const) {
      const port = run[key]
      if (!port) continue
      const node = nodes.find((n) => n.id === port.nodeId && isPipePortSource(n))
      const index = node ? portIndex(node, port) : -1
      const source = node && stationPorts(node)[index]
      if (!node || !source)
        throw Error(
          run.name + "的" + (key === "startPort" ? "起点" : "终点") + "接口已失效，请重新选择或解除连接。",
        )
      if (key === "startPort" && run.junction) throw Error("支线起点已经连接主管。")
      const local = space.toLocal(nodeSpace(nodes, node.id).toWorld(source.point))
      const at = next.points[key === "startPort" ? 0 : next.points.length - 1]
      if (index === port.index && at && norm3(sub3(at, local)) < 1e-7) continue
      next = { ...next, ...setPipePort(next, key, { port: { ...port, index }, local }) }
    }
    return next
  })
  return runs.some((r, i) => r !== network.runs[i]) ? { ...network, runs } : network
}

/** Recalculate only linked networks during edits. If a move makes a tee invalid,
 * keep its last good geometry and expose the repair message instead of losing the run. */
export function syncPipePorts(
  before: EditableScene,
  scene: EditableScene,
  makeId: () => string,
): EditableScene {
  if (!scene.nodes || scene.nodes === before.nodes) return scene
  let nodes = scene.nodes
  for (const node of scene.nodes) {
    if (!node.props?.stationLinkedPipe) continue
    const network = readPipeNetwork(node)
    if (!network) continue
    try {
      const next = resolvePipePorts(nodes, node.id, network)
      if (next !== network || node.props.stationPipeIssue)
        nodes = withPipeNetwork(nodes, node.id, next, makeId)
    } catch (cause) {
      const issue = cause instanceof Error ? cause.message : "请检查管网接口。"
      if (node.props.stationPipeIssue !== issue)
        nodes = nodes.map((n) =>
          n.id === node.id ? { ...n, props: { ...n.props, stationPipeIssue: issue } } : n,
        )
    }
  }
  return nodes === scene.nodes ? scene : { ...scene, nodes }
}

/** A bundle carries only links whose equipment travels with it. */
export function remapPipePorts(node: TwinSceneNode, ids: ReadonlyMap<string, string>) {
  if (!node.props?.stationLinkedPipe) return
  const network = readPipeNetwork(node)
  if (!network) return
  for (const run of network.runs) {
    for (const key of ["startPort", "endPort"] as const) {
      const port = run[key]
      if (!port) continue
      const nodeId = ids.get(port.nodeId)
      if (nodeId) port.nodeId = nodeId
      else delete run[key]
    }
  }
  node.props[pipeProperty] = JSON.stringify(network)
  node.props.stationLinkedPipe = network.runs.some((r) => !!(r.startPort || r.endPort))
  delete node.props.stationPipeIssue
}

export function updatePipeRun(draft: PipeDraft, patch: Partial<PipeRun>): PipeDraft {
  if (patch.points && patch.points.length !== 2) patch = { ...patch, orthogonal: undefined }
  return {
    ...draft,
    error: undefined,
    network: {
      ...draft.network,
      runs: draft.network.runs.map((run) =>
        run.id === draft.runId ? { ...run, ...patch, id: run.id } : run,
      ),
    },
  }
}

export function pipeOwner(nodes: readonly TwinSceneNode[], selectedId?: string) {
  const selected = nodes.find((n) => n.id === selectedId)
  return readPipeNetwork(selected)
    ? selected
    : nodes.find((n) => n.id === selected?.parentId && readPipeNetwork(n))
}

/** Keep only the two editable endpoints. Recompute the bend points on every change. */
function routePipe(run: PipeRun, points: TwinVector3[]) {
  if (!run.orthogonal || points.length !== 2) return points
  const [a, b] = points
  const axis = ["X", "Y", "Z"].indexOf(run.orthogonal)
  if (axis === -1 || norm3(sub3(b, a)) < 0.02) return points
  const line = [a]
  const gap = b[axis] - a[axis]
  const mid =
    Math.abs(gap) >= 0.04
      ? (a[axis] + b[axis]) / 2
      : Math.max(a[axis], b[axis]) + Math.max(run.bend * 2, run.diameter * 3)
  function step(i: number, value: number) {
    const last = line[line.length - 1]
    // Tiny height differences must not create an invalid sub-2 cm segment.
    if (Math.abs(last[i] - value) < 0.02) return
    const point: TwinVector3 = [...last]
    point[i] = value
    line.push(point)
  }
  step(axis, mid)
  for (const i of [0, 2, 1]) if (i !== axis) step(i, b[i])
  if (line.length === 2) return points
  line.push(b)
  return line
}

export function pipeNetworkPoints(network: PipeNetwork) {
  const points = new Map<string, TwinVector3[]>()
  // A branch can only attach to a previously created run, which also prevents cycles.
  for (const run of network.runs) {
    if (points.has(run.id)) throw Error("管线编号重复。")
    if (!run.junction) {
      points.set(run.id, routePipe(run, run.points))
      continue
    }
    const upstream = points.get(run.junction.routeId)
    const { segment, fraction } = run.junction
    const a = upstream?.[segment],
      b = upstream?.[segment + 1]
    if (!a || !b || !(fraction > 0 && fraction < 1)) throw Error("支线接点已失效，请重新选取主管。")
    points.set(run.id, routePipe(run, [mix3(a, b, fraction), ...run.points.slice(1)]))
  }
  return points
}

type Bend = { trim: number; from: TwinVector3; to: TwinVector3; center: TwinVector3; angle: number }
function pipeBend(points: TwinVector3[], i: number, radius: number): Bend | undefined {
  const prev = points[i - 1],
    at = points[i],
    next = points[i + 1]
  if (!prev || !at || !next || radius <= 0) return
  const back = sub3(prev, at),
    forward = sub3(next, at)
  const a = unit3(back),
    b = unit3(forward)
  const half = Math.acos(Math.max(-1, Math.min(1, dot3(a, b)))) / 2
  if (half < 0.045 || Math.PI / 2 - half < 0.025) return
  const trim = Math.min(radius / Math.tan(half), norm3(back) * 0.44, norm3(forward) * 0.44)
  const center = add3(at, mul3(unit3(add3(a, b)), trim / Math.cos(half)))
  return {
    trim,
    from: add3(at, mul3(a, trim)),
    to: add3(at, mul3(b, trim)),
    center,
    angle: Math.PI - 2 * half,
  }
}

export function roundedPipe(points: TwinVector3[], radius: number) {
  const smooth: TwinVector3[] = []
  for (const [i, at] of points.entries()) {
    const bend = pipeBend(points, i, radius)
    if (!bend || bend.trim < 0.006) {
      smooth.push(at)
      continue
    }
    const from = sub3(bend.from, bend.center),
      to = sub3(bend.to, bend.center)
    const segments = Math.ceil(bend.angle / (Math.PI / 12))
    const denominator = Math.sin(bend.angle)
    for (let j = 0; j <= segments; j++) {
      const t = j / segments
      const offset = add3(
        mul3(from, Math.sin((1 - t) * bend.angle) / denominator),
        mul3(to, Math.sin(t * bend.angle) / denominator),
      )
      smooth.push(add3(bend.center, offset))
    }
  }
  return smooth
}

function junctionRange(points: TwinVector3[], segment: number, run: PipeRun) {
  const length = norm3(sub3(points[segment + 1], points[segment]))
  if (!length) return [1, 0]
  const start = pipeBend(points, segment, run.bend)?.trim ?? 0
  const end = pipeBend(points, segment + 1, run.bend)?.trim ?? 0
  return [(start + run.diameter * 0.6) / length, 1 - (end + run.diameter * 0.6) / length]
}

export function closestPipeJunction(points: TwinVector3[], run: PipeRun, at: TwinVector3) {
  let winner: { point: TwinVector3; distance: number; junction: PipeJunction } | undefined
  for (let segment = 0; segment < points.length - 1; segment++) {
    const a = points[segment],
      b = points[segment + 1]
    const vector = sub3(b, a)
    const [first, last] = junctionRange(points, segment, run)
    if (first > last) continue
    const fraction = Math.min(last, Math.max(first, dot3(sub3(at, a), vector) / dot3(vector, vector)))
    const point = mix3(a, b, fraction)
    const distance = norm3(sub3(at, point))
    if (!winner || distance < winner.distance)
      winner = { point, distance, junction: { routeId: run.id, segment, fraction } }
  }
  return winner
}

function cylinderRotation([x, y, z]: TwinVector3): TwinVector3 {
  return [(Math.atan2(Math.hypot(x, z), y) * 180) / Math.PI, (Math.atan2(x, z) * 180) / Math.PI, 0]
}

export function withPipeNetwork(
  nodes: TwinSceneNode[],
  id: string,
  network: PipeNetwork,
  makeId: () => string,
) {
  if (!network.name.trim() || !network.runs.length) throw Error("请填写管网名称并绘制至少一条管线。")
  network = resolvePipePorts(nodes, id, network)
  const points = pipeNetworkPoints(network)
  const old = nodes.find((n) => n.id === id)
  const previousParts = new Map(
    nodes
      .filter((n) => n.parentId === id && typeof n.props?.stationPipePart === "string")
      .map((n) => [n.props!.stationPipePart, n]),
  )
  const generated: TwinSceneNode[] = []
  const ports: StationPort[] = []
  const fitting = (
    key: string,
    name: string,
    at: TwinVector3,
    along: TwinVector3,
    radius: number,
    length: number,
  ) =>
    addPart(key, {
      kind: "primitive",
      name,
      position: at,
      rotationDeg: cylinderRotation(along),
      materialId: STATION_PIPE_STEEL.id,
      props: { shape: "cylinder", height: length, radius, subdivisions: 24 },
    })
  function addPart(key: string, body: Omit<TwinSceneNode, "id">) {
    // Keep role IDs when updating pipe dimensions and when editing an inserted asset copy.
    const previous = previousParts.get(key)
    generated.push({
      selectable: true,
      castShadows: true,
      receiveShadows: true,
      ...previous,
      ...body,
      id: previous?.id ?? makeId(),
      parentId: id,
      props: { ...body.props, stationPipePart: key },
    })
  }
  for (const run of network.runs) {
    const line = points.get(run.id)!
    if (line.length < 2 || line.length > PIPE_MAX_POINTS || !line.every(isStationPoint)) {
      throw Error(`${run.name}需要 2 至 ${PIPE_MAX_POINTS} 个坐标完整的路径点。`)
    }
    if (
      !(run.diameter >= 0.04 && run.diameter <= 40) ||
      !(run.bend >= 0 && run.bend <= 40) ||
      !/^#[0-9a-f]{6}$/i.test(run.color)
    ) {
      throw Error(`${run.name}的管径或弯头半径超出显示范围。`)
    }
    for (let i = 1; i < line.length; i++) {
      const distance = norm3(sub3(line[i], line[i - 1]))
      if (distance < 0.02) throw Error(`${run.name}的第 ${i}、${i + 1} 点太近。`)
      if (i > 1 && dot3(unit3(sub3(line[i - 1], line[i - 2])), unit3(sub3(line[i], line[i - 1]))) < -0.996) {
        throw Error(`${run.name}的第 ${i} 点近似折返，请增加一个转弯点。`)
      }
    }
    addPart(run.id, {
      name: run.name,
      kind: "pipeline",
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        points: roundedPipe(line, run.bend),
        radius: run.diameter / 2,
        connectSegments: true,
        uvSpeed: 0,
        baseTextureUrl: tubeFinish,
        albedoColor: run.color,
        metallic: 0.26,
        emissiveIntensity: 0,
      },
    })
    if (run.junction) {
      const upstream = network.runs.find((r) => r.id === run.junction!.routeId)!
      const existing = points.get(upstream.id)!
      const { segment, fraction } = run.junction
      const [first, last] = junctionRange(existing, segment, upstream)
      if (fraction < first - 0.00001 || fraction > last + 0.00001) {
        throw Error(`${run.name}的接点太靠近主管弯头或端口，请重选直管段。`)
      }
      const direction = unit3(sub3(existing[segment + 1], existing[segment]))
      const branch = unit3(sub3(line[1], line[0]))
      if (Math.abs(dot3(direction, branch)) > 0.92) throw Error(`${run.name}应从主管侧面引出。`)
      const sleeve = Math.max(upstream.diameter, run.diameter)
      fitting(
        run.id + "/tee-run",
        run.name + " · 三通主管套筒",
        line[0],
        direction,
        upstream.diameter * 0.57,
        sleeve * 0.96,
      )
      fitting(
        run.id + "/tee-branch",
        run.name + " · 三通分支套筒",
        add3(line[0], mul3(branch, upstream.diameter * 0.31)),
        branch,
        run.diameter * 0.58,
        upstream.diameter * 0.73,
      )
    }
    for (const [end, point, next] of [
      ["start", line[0], line[1]],
      ["end", line.at(-1)!, line.at(-2)!],
    ] as const) {
      if (end === "start" && run.junction) continue
      const inside = unit3(sub3(next, point))
      const thickness = Math.min(run.diameter * 0.22, norm3(sub3(next, point)) * 0.55)
      const name = run.name + (end === "start" ? "起点" : "终点")
      if (run.flanges) {
        fitting(
          run.id + "/" + end,
          name + " · 法兰",
          add3(point, mul3(inside, thickness / 2)),
          inside,
          run.diameter * 0.73,
          thickness,
        )
      }
      ports.push({ name, point })
    }
  }
  const remove = new Set([...previousParts.values()].map((part) => part.id))
  const children = [
    ...(old?.children?.filter((child) => !remove.has(child)) ?? []),
    ...generated.map((part) => part.id),
  ]
  const props: Record<string, unknown> = {
    ...old?.props,
    [pipeProperty]: JSON.stringify(network),
    ...stationPortProps(ports),
  }
  delete props.stationPipeIssue
  if (network.runs.some((run) => run.startPort || run.endPort)) props.stationLinkedPipe = true
  else delete props.stationLinkedPipe
  const group: TwinSceneNode = {
    kind: "transformGroup",
    id,
    position: [0, 0, 0],
    selectable: true,
    ...old,
    name: network.name.trim(),
    children,
    props,
  }
  return [...nodes.filter((n) => n.id !== id && !remove.has(n.id)), group, ...generated]
}

export function pipeDraftScenePoints(draft: PipeDraft, nodes: readonly TwinSceneNode[]) {
  const space = nodeSpace(nodes, draft.networkId)
  try {
    return [...pipeNetworkPoints(draft.network)].map(([id, points]) => ({
      id,
      points: points.map(space.toWorld),
    }))
  } catch {
    return []
  }
}
