/**
 * Topology Port Snapping, Connector Auto-Reattachment & Dynamic Flow Data Binding (`DEF-TOPO-01`).
 *
 * ZERO React/DOM dependencies (publish-safe & SSR-safe).
 */

import type { EditableLayer } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"

export type TopologyPortSide = "top" | "right" | "bottom" | "left" | "center"
export type TopologyFlowDirection = "forward" | "reverse" | "stopped"

export interface TopologyConnectorBinding {
  startNodeId?: string
  startPort?: TopologyPortSide
  endNodeId?: string
  endPort?: TopologyPortSide
  flowEnabled?: boolean
  flowDirection?: TopologyFlowDirection
  flowSpeed?: number
}

export interface TopologyPortAnchor {
  side: TopologyPortSide
  position: Vector
}

export const TOPOLOGY_PORT_SIDES: readonly TopologyPortSide[] = [
  "top",
  "right",
  "bottom",
  "left",
  "center",
]

export function isTopologyConnectorLayer(layer: Pick<EditableLayer, "presetId" | "widgetConfig" | "kit">): boolean {
  if (layer.widgetConfig?.topologyConnector) return true
  const kitOpts = layer.kit?.source?.options as Record<string, unknown> | undefined
  if (kitOpts?.__dt_topo_conn) return true
  const pid = layer.presetId ?? ""
  return (
    pid.startsWith("topo-") &&
    (pid.includes("line") || pid.includes("arrow") || pid.includes("conn") || pid.includes("pipe"))
  )
}

export function readTopologyConnectorBinding(
  layer: Pick<EditableLayer, "widgetConfig" | "kit">,
): TopologyConnectorBinding | undefined {
  const wc = (layer.widgetConfig as (Record<string, unknown> | undefined))?.topologyConnector
  if (wc && typeof wc === "object") {
    return wc as TopologyConnectorBinding
  }
  const rawKit = (layer.kit?.source?.options as Record<string, unknown> | undefined)?.__dt_topo_conn
  if (typeof rawKit === "string" && rawKit.trim()) {
    try {
      const parsed = JSON.parse(rawKit) as unknown
      if (parsed && typeof parsed === "object") return parsed as TopologyConnectorBinding
    } catch {
      return undefined
    }
  }
  if (rawKit && typeof rawKit === "object") {
    return rawKit as TopologyConnectorBinding
  }
  return undefined
}

export function writeTopologyConnectorBinding(
  layer: EditableLayer,
  binding: TopologyConnectorBinding,
): EditableLayer {
  const nextWc = {
    ...layer.widgetConfig,
    topologyConnector: binding,
  } as EditableLayer["widgetConfig"]
  const nextKit = layer.kit
    ? {
        ...layer.kit,
        source: {
          ...layer.kit.source,
          options: {
            ...layer.kit.source.options,
            __dt_topo_conn: JSON.stringify(binding),
          },
        },
      }
    : undefined
  return {
    ...layer,
    widgetConfig: nextWc,
    ...(nextKit ? { kit: nextKit } : {}),
  }
}

/**
 * Compute world coordinates for the 5 cardinal anchor ports of a node layer on the XZ board plane.
 */
export function getTopologyNodePorts(layer: Pick<EditableLayer, "center" | "size">): TopologyPortAnchor[] {
  const [cx, cy, cz] = layer.center
  const hx = Math.max(0.01, Math.abs(layer.size[0]) / 2)
  const hz = Math.max(0.01, Math.abs(layer.size[2]) / 2)
  return [
    { side: "top", position: [cx, cy, cz - hz] },
    { side: "right", position: [cx + hx, cy, cz] },
    { side: "bottom", position: [cx, cy, cz + hz] },
    { side: "left", position: [cx - hx, cy, cz] },
    { side: "center", position: [cx, cy, cz] },
  ]
}

function getConnectorEndpoints(layer: Pick<EditableLayer, "center" | "size" | "rotation">): {
  start: Vector
  end: Vector
} {
  const halfLen = Math.max(0.05, Math.abs(layer.size[0]) / 2)
  const rad = ((layer.rotation ?? 0) * Math.PI) / 180
  const dx = Math.cos(rad) * halfLen
  const dz = Math.sin(rad) * halfLen
  return {
    start: [layer.center[0] - dx, layer.center[1], layer.center[2] - dz],
    end: [layer.center[0] + dx, layer.center[1], layer.center[2] + dz],
  }
}

function geometryFromEndpoints(
  start: Vector,
  end: Vector,
  thickness: number,
  heightY: number,
): { center: Vector; size: Vector; rotation: number } {
  const dx = end[0] - start[0]
  const dz = end[2] - start[2]
  const length = Math.max(0.1, Math.hypot(dx, dz))
  const rotation = (Math.atan2(dz, dx) * 180) / Math.PI
  return {
    center: [
      Number(((start[0] + end[0]) / 2).toFixed(4)),
      start[1],
      Number(((start[2] + end[2]) / 2).toFixed(4)),
    ],
    size: [Number(length.toFixed(4)), heightY, thickness],
    rotation: Number(rotation.toFixed(2)),
  }
}

/**
 * Snap a topology connector's start and end endpoints to the nearest ports on other node layers.
 */
export function snapConnectorEndpointsToPorts(
  connector: EditableLayer,
  allLayers: readonly EditableLayer[],
  snapRadiusWorld = 0.65,
): EditableLayer {
  const existing = readTopologyConnectorBinding(connector) ?? {}
  const { start, end } = getConnectorEndpoints(connector)
  const candidates = allLayers.filter(
    (item) => item.id !== connector.id && !isTopologyConnectorLayer(item),
  )

  let bestStart: { nodeId: string; port: TopologyPortSide; pos: Vector; dist: number } | null = null
  let bestEnd: { nodeId: string; port: TopologyPortSide; pos: Vector; dist: number } | null = null

  for (const node of candidates) {
    for (const anchor of getTopologyNodePorts(node)) {
      const ds = Math.hypot(anchor.position[0] - start[0], anchor.position[2] - start[2])
      if (ds <= snapRadiusWorld && (!bestStart || ds < bestStart.dist)) {
        bestStart = { nodeId: node.id, port: anchor.side, pos: anchor.position, dist: ds }
      }
      const de = Math.hypot(anchor.position[0] - end[0], anchor.position[2] - end[2])
      if (de <= snapRadiusWorld && (!bestEnd || de < bestEnd.dist)) {
        bestEnd = { nodeId: node.id, port: anchor.side, pos: anchor.position, dist: de }
      }
    }
  }

  if (!bestStart && !bestEnd) return connector

  const finalStart = bestStart?.pos ?? start
  const finalEnd = bestEnd?.pos ?? end
  const geom = geometryFromEndpoints(
    finalStart,
    finalEnd,
    Math.max(0.05, connector.size[2]),
    connector.size[1],
  )
  const nextBinding: TopologyConnectorBinding = {
    ...existing,
    ...(bestStart ? { startNodeId: bestStart.nodeId, startPort: bestStart.port } : {}),
    ...(bestEnd ? { endNodeId: bestEnd.nodeId, endPort: bestEnd.port } : {}),
  }
  return writeTopologyConnectorBinding(
    {
      ...connector,
      center: geom.center,
      size: geom.size,
      rotation: geom.rotation,
    },
    nextBinding,
  )
}

/**
 * Re-attach all bound topology connectors after one or more node layers move or resize.
 */
export function reattachTopologyConnectors(
  layers: readonly EditableLayer[],
  movedLayerIds: readonly string[],
): EditableLayer[] {
  if (movedLayerIds.length === 0) return layers as EditableLayer[]
  const movedSet = new Set(movedLayerIds)
  const byId = new Map<string, EditableLayer>(layers.map((l) => [l.id, l]))
  let changed = false

  const next = layers.map((layer) => {
    const binding = readTopologyConnectorBinding(layer)
    if (!binding) return layer
    const touchesStart = Boolean(binding.startNodeId && movedSet.has(binding.startNodeId))
    const touchesEnd = Boolean(binding.endNodeId && movedSet.has(binding.endNodeId))
    if (!touchesStart && !touchesEnd) return layer

    const endpoints = getConnectorEndpoints(layer)
    let startPos = endpoints.start
    let endPos = endpoints.end

    if (binding.startNodeId && binding.startPort) {
      const startNode = byId.get(binding.startNodeId)
      const anchor = startNode
        ? getTopologyNodePorts(startNode).find((p) => p.side === binding.startPort)
        : undefined
      if (anchor) startPos = anchor.position
    }
    if (binding.endNodeId && binding.endPort) {
      const endNode = byId.get(binding.endNodeId)
      const anchor = endNode
        ? getTopologyNodePorts(endNode).find((p) => p.side === binding.endPort)
        : undefined
      if (anchor) endPos = anchor.position
    }

    const geom = geometryFromEndpoints(
      startPos,
      endPos,
      Math.max(0.05, layer.size[2]),
      layer.size[1],
    )
    changed = true
    return {
      ...layer,
      center: geom.center,
      size: geom.size,
      rotation: geom.rotation,
    }
  })

  return changed ? next : (layers as EditableLayer[])
}

/**
 * Resolve effective topology pipe/connector flow animation state from static config + bound telemetry values.
 */
export function resolveTopologyFlowBinding(
  layer: Pick<EditableLayer, "widgetConfig" | "kit">,
  boundSpeed?: unknown,
  boundDirection?: unknown,
): { flowEnabled: boolean; flowDirection: TopologyFlowDirection; flowSpeed: number; signedSpeed: number } {
  const binding = readTopologyConnectorBinding(layer)
  let flowEnabled = binding?.flowEnabled ?? false
  let flowDirection: TopologyFlowDirection = binding?.flowDirection ?? "forward"
  let flowSpeed = Number.isFinite(binding?.flowSpeed) ? Math.max(0, Number(binding?.flowSpeed)) : 1.0

  if (boundSpeed !== undefined && boundSpeed !== null && String(boundSpeed).trim() !== "") {
    const num = Number(boundSpeed)
    if (Number.isFinite(num)) {
      flowEnabled = true
      if (num < 0) {
        flowDirection = "reverse"
        flowSpeed = Math.abs(num)
      } else if (num === 0) {
        flowDirection = "stopped"
        flowSpeed = 0
      } else {
        flowDirection = "forward"
        flowSpeed = num
      }
    }
  }

  if (boundDirection !== undefined && boundDirection !== null) {
    const dir = String(boundDirection).trim().toLowerCase()
    if (dir === "reverse" || dir === "backward" || dir === "-1" || dir === "反向") {
      flowEnabled = true
      flowDirection = "reverse"
    } else if (dir === "stopped" || dir === "stop" || dir === "0" || dir === "停止") {
      flowDirection = "stopped"
    } else if (dir === "forward" || dir === "1" || dir === "正向") {
      flowEnabled = true
      flowDirection = "forward"
    }
  }

  const signedSpeed =
    !flowEnabled || flowDirection === "stopped"
      ? 0
      : flowDirection === "reverse"
        ? -Math.abs(flowSpeed)
        : Math.abs(flowSpeed)

  return { flowEnabled, flowDirection, flowSpeed, signedSpeed }
}
