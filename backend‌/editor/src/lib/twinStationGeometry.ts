import type { TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"

export const add3 = (a: TwinVector3, b: TwinVector3): TwinVector3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub3 = (a: TwinVector3, b: TwinVector3): TwinVector3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const mul3 = ([x, y, z]: TwinVector3, f: number): TwinVector3 => [x * f, y * f, z * f]
export const dot3 = (a: TwinVector3, b: TwinVector3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const norm3 = (a: TwinVector3) => Math.hypot(...a)
export const unit3 = (a: TwinVector3): TwinVector3 => mul3(a, 1 / (norm3(a) || 1))
export const mix3 = (a: TwinVector3, b: TwinVector3, t: number) => add3(a, mul3(sub3(b, a), t))

export function isStationPoint(value: unknown): value is TwinVector3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((x) => typeof x === "number" && Number.isFinite(x))
  )
}

export function snapMetres(value: number, step: number) {
  return Number((Math.round(value / step) * step).toFixed(6))
}

const origin: TwinVector3 = [0, 0, 0]
const identity: TwinVector3 = [1, 1, 1]
const radians = Math.PI / 180
const aroundX = ([x, y, z]: TwinVector3, t: number): TwinVector3 => [
  x,
  y * Math.cos(t) - z * Math.sin(t),
  y * Math.sin(t) + z * Math.cos(t),
]
const aroundY = ([x, y, z]: TwinVector3, t: number): TwinVector3 => [
  x * Math.cos(t) + z * Math.sin(t),
  y,
  z * Math.cos(t) - x * Math.sin(t),
]
const aroundZ = ([x, y, z]: TwinVector3, t: number): TwinVector3 => [
  x * Math.cos(t) - y * Math.sin(t),
  x * Math.sin(t) + y * Math.cos(t),
  z,
]

/** Model coordinates use metres, Y up, and the same Y-X-Z Euler order as the renderer. */
export function nodeSpace(nodes: readonly TwinSceneNode[], nodeId?: string) {
  const chain: TwinSceneNode[] = []
  const visited = new Set<string>()
  let node = nodes.find((n) => n.id === nodeId)
  while (node && !visited.has(node.id)) {
    chain.push(node)
    visited.add(node.id)
    const parentId = node.parentId ?? nodes.find((n) => n.children?.includes(node!.id))?.id
    node = nodes.find((n) => n.id === parentId)
  }
  return {
    toWorld(point: TwinVector3) {
      return chain.reduce((p, n) => {
        const [x, y, z] = mul3(n.rotationDeg ?? origin, radians)
        const [sx, sy, sz] = n.scale ?? identity
        return add3(
          aroundY(aroundX(aroundZ([p[0] * sx, p[1] * sy, p[2] * sz], z), x), y),
          n.position ?? origin,
        )
      }, point)
    },
    toLocal(point: TwinVector3) {
      return chain.reduceRight((p, n) => {
        const [x, y, z] = mul3(n.rotationDeg ?? origin, radians)
        const [sx, sy, sz] = n.scale ?? identity
        const q = aroundZ(aroundX(aroundY(sub3(p, n.position ?? origin), -y), -x), -z)
        return [q[0] / (sx || 1), q[1] / (sy || 1), q[2] / (sz || 1)] as TwinVector3
      }, point)
    },
  }
}

export type StationPort = { name: string; point: TwinVector3 }

export function stationPorts(node?: TwinSceneNode): StationPort[] {
  const props = node?.props
  const names = props?.stationPortNames
  const positions = props?.stationPortPositions
  if (!Array.isArray(names) || !Array.isArray(positions) || names.length * 3 !== positions.length) return []
  return names.flatMap((name, i) => {
    const point = positions.slice(i * 3, i * 3 + 3)
    return typeof name === "string" && isStationPoint(point) ? [{ name, point }] : []
  })
}

export function stationPortProps(ports: readonly StationPort[]) {
  return {
    stationPortNames: ports.map((port) => port.name),
    stationPortPositions: ports.flatMap((port) => port.point),
  }
}

/** Generated connections precede user-added ports, which survive model replacement. */
export function withoutEquipment(props?: Record<string, unknown>) {
  if (!props || !("stationEquipment" in props)) return props
  const { stationEquipment: _config, stationGeneratedPortCount: count, ...rest } = props
  if (
    typeof count === "number" &&
    Number.isInteger(count) &&
    count > 0 &&
    Array.isArray(rest.stationPortNames) &&
    Array.isArray(rest.stationPortPositions)
  ) {
    rest.stationPortNames = rest.stationPortNames.slice(count)
    rest.stationPortPositions = rest.stationPortPositions.slice(count * 3)
  }
  return rest
}
