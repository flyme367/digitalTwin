import type { Twin3DPreset } from "@/lib/editorTypes"
import type {
  TwinNodeKind,
  TwinSceneDocument,
  TwinSceneNode,
  TwinVector3,
} from "@/lib/twinSceneTypes"
import { attachNodeToRoleFolderCore, uniqueSurfaceName } from "@/lib/twinSurfaceAuthoring"

export type TwinPlottingSceneLike = Omit<TwinSceneDocument, "schemaVersion" | "cuboids"> & {
  schemaVersion?: number
  cuboids?: unknown[]
}

export type PlottingPlacementKind = "point" | "path" | "polygon" | "military"

export interface MilitaryPlotSpec {
  pieceType: string
  label: string
  minPoints: number
  maxPoints: number
  completionMode: "double-click" | "fixed-count"
}

export const MILITARY_PLOT_SPECS: Readonly<Record<string, MilitaryPlotSpec>> = {
  "military-attack-arrow": {
    pieceType: "military-attack-arrow",
    label: "攻击箭头",
    minPoints: 3,
    maxPoints: Number.MAX_SAFE_INTEGER,
    completionMode: "double-click",
  },
  "military-attack-arrow-yw": {
    pieceType: "military-attack-arrow-yw",
    label: "燕尾攻击箭头",
    minPoints: 3,
    maxPoints: Number.MAX_SAFE_INTEGER,
    completionMode: "double-click",
  },
  "military-attack-arrow-pw": {
    pieceType: "military-attack-arrow-pw",
    label: "平尾攻击箭头",
    minPoints: 2,
    maxPoints: Number.MAX_SAFE_INTEGER,
    completionMode: "double-click",
  },
  "military-fine-arrow": {
    pieceType: "military-fine-arrow",
    label: "粗直箭头",
    minPoints: 2,
    maxPoints: 2,
    completionMode: "fixed-count",
  },
  "military-fine-arrow-yw": {
    pieceType: "military-fine-arrow-yw",
    label: "燕尾直箭头",
    minPoints: 2,
    maxPoints: 2,
    completionMode: "fixed-count",
  },
  "military-straight-arrow": {
    pieceType: "military-straight-arrow",
    label: "粗单尖直箭头",
    minPoints: 2,
    maxPoints: 2,
    completionMode: "fixed-count",
  },
  "military-double-arrow": {
    pieceType: "military-double-arrow",
    label: "钳击箭头",
    minPoints: 3,
    maxPoints: 5,
    completionMode: "double-click",
  },
  "military-close-curve": {
    pieceType: "military-close-curve",
    label: "闭合曲面",
    minPoints: 3,
    maxPoints: Number.MAX_SAFE_INTEGER,
    completionMode: "double-click",
  },
  "military-gathering-place": {
    pieceType: "military-gathering-place",
    label: "集结地",
    minPoints: 3,
    maxPoints: 3,
    completionMode: "fixed-count",
  },
}

export interface PlottingManagerChildSpec {
  managerType: string
  childType: string
  dataChildType?: string
  defaultChildName: string
  placementKind: PlottingPlacementKind
  minPoints: number
  nodeKind: TwinNodeKind
}

export const PLOTTING_MANAGER_CHILD_MAP: Readonly<Record<string, PlottingManagerChildSpec>> = {
  "marker-manager-v2": {
    managerType: "marker-manager-v2",
    childType: "marker-v2",
    dataChildType: "data-marker-v2",
    defaultChildName: "标记点",
    placementKind: "point",
    minPoints: 1,
    nodeKind: "marker",
  },
  "flyline-manager": {
    managerType: "flyline-manager",
    childType: "flyline",
    defaultChildName: "飞线路径",
    placementKind: "path",
    minPoints: 2,
    nodeKind: "flyline",
  },
  "fence-manager": {
    managerType: "fence-manager",
    childType: "fence",
    defaultChildName: "电子围栏",
    placementKind: "path",
    minPoints: 2,
    nodeKind: "fence",
  },
  "electronic-fence-manager": {
    managerType: "electronic-fence-manager",
    childType: "fence",
    defaultChildName: "电子围栏",
    placementKind: "path",
    minPoints: 2,
    nodeKind: "fence",
  },
  "tube-marker-manager": {
    managerType: "tube-marker-manager",
    childType: "tube-marker",
    dataChildType: "data-tube-marker",
    defaultChildName: "管段",
    placementKind: "path",
    minPoints: 2,
    nodeKind: "pipeline",
  },
  "light-trail-manager": {
    managerType: "light-trail-manager",
    childType: "light-trail",
    defaultChildName: "流光路径",
    placementKind: "path",
    minPoints: 2,
    nodeKind: "streamer",
  },
  "polygon-manager": {
    managerType: "polygon-manager",
    childType: "polygon",
    defaultChildName: "多边形区域",
    placementKind: "polygon",
    minPoints: 3,
    nodeKind: "polygon",
  },
  "fusion-manager-v2": {
    managerType: "fusion-manager-v2",
    childType: "fusion-v2",
    dataChildType: "data-fusion-v2",
    defaultChildName: "投影视频融合",
    placementKind: "point",
    minPoints: 1,
    nodeKind: "videoFusion",
  },
}

export const PLOTTING_NODE_KINDS = new Set<TwinNodeKind>([
  "marker",
  "flyline",
  "fence",
  "pipeline",
  "streamer",
  "polygon",
  "heatmap",
  "videoFusion",
  "militaryPlot",
])

export const PLOTTING_CHILD_TYPES = new Set<string>([
  "marker-v2",
  "data-marker-v2",
  "flyline",
  "fence",
  "electronic-fence",
  "tube-marker",
  "data-tube-marker",
  "light-trail",
  "polygon",
  "fusion-v2",
  "data-fusion-v2",
  "plane-video-fusion",
])

export const PLOTTING_DATA_CHILD_TYPES = new Set<string>([
  "data-marker-v2",
  "data-tube-marker",
  "data-fusion-v2",
])

export interface PlottingAuthoringState {
  targetNodeId: string
  pieceType: string
  placementKind: PlottingPlacementKind
  minPoints: number
  maxPoints: number
  completionMode: "single-click" | "double-click" | "fixed-count"
  draftPoints: TwinVector3[]
  continuousPointMode: boolean
  presetName?: string
  replaceInitialOnFirstPick?: boolean
}

export interface PlottingControlHandle {
  index: number
  role: "vertex" | "start" | "end" | "aim"
  label: string
  worldPos: TwinVector3
}

function round3(v: number): number {
  return Number((Number.isFinite(v) ? v : 0).toFixed(3))
}

export function computePointsCentroid(points: readonly TwinVector3[]): TwinVector3 {
  if (points.length === 0) return [0, 0, 0]
  let sx = 0
  let sy = 0
  let sz = 0
  for (const p of points) {
    sx += p[0] ?? 0
    sy += p[1] ?? 0
    sz += p[2] ?? 0
  }
  const n = points.length
  return [round3(sx / n), round3(sy / n), round3(sz / n)]
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180
}

/** Transforms a local point by a node's `(position, rotationDeg [X,Y,Z] YXZ, scale)`. */
export function plottingLocalToWorld(
  local: TwinVector3,
  node: Pick<TwinSceneNode, "position" | "rotationDeg" | "scale">,
): TwinVector3 {
  const pos = node.position ?? [0, 0, 0]
  const rot = node.rotationDeg ?? [0, 0, 0]
  const scl = node.scale ?? [1, 1, 1]
  let x = (local[0] ?? 0) * (scl[0] ?? 1)
  let y = (local[1] ?? 0) * (scl[1] ?? 1)
  let z = (local[2] ?? 0) * (scl[2] ?? 1)

  // YXZ Euler intrinsic == Z -> X -> Y extrinsic on column vector
  const rz = degToRad(rot[2] ?? 0)
  if (Math.abs(rz) > 1e-6) {
    const cz = Math.cos(rz)
    const sz = Math.sin(rz)
    const nx = x * cz - y * sz
    const ny = x * sz + y * cz
    x = nx
    y = ny
  }
  const rx = degToRad(rot[0] ?? 0)
  if (Math.abs(rx) > 1e-6) {
    const cx = Math.cos(rx)
    const sx = Math.sin(rx)
    const ny = y * cx - z * sx
    const nz = y * sx + z * cx
    y = ny
    z = nz
  }
  const ry = degToRad(rot[1] ?? 0)
  if (Math.abs(ry) > 1e-6) {
    const cy = Math.cos(ry)
    const sy = Math.sin(ry)
    const nx = x * cy + z * sy
    const nz = -x * sy + z * cy
    x = nx
    z = nz
  }

  return [round3(x + (pos[0] ?? 0)), round3(y + (pos[1] ?? 0)), round3(z + (pos[2] ?? 0))]
}

/** Inverse of `plottingLocalToWorld`: maps a world point into `node`'s local space. */
export function plottingWorldToLocal(
  world: TwinVector3,
  node: Pick<TwinSceneNode, "position" | "rotationDeg" | "scale">,
): TwinVector3 {
  const pos = node.position ?? [0, 0, 0]
  const rot = node.rotationDeg ?? [0, 0, 0]
  const scl = node.scale ?? [1, 1, 1]
  let x = (world[0] ?? 0) - (pos[0] ?? 0)
  let y = (world[1] ?? 0) - (pos[1] ?? 0)
  let z = (world[2] ?? 0) - (pos[2] ?? 0)

  const ry = -degToRad(rot[1] ?? 0)
  if (Math.abs(ry) > 1e-6) {
    const cy = Math.cos(ry)
    const sy = Math.sin(ry)
    const nx = x * cy + z * sy
    const nz = -x * sy + z * cy
    x = nx
    z = nz
  }
  const rx = -degToRad(rot[0] ?? 0)
  if (Math.abs(rx) > 1e-6) {
    const cx = Math.cos(rx)
    const sx = Math.sin(rx)
    const ny = y * cx - z * sx
    const nz = y * sx + z * cx
    y = ny
    z = nz
  }
  const rz = -degToRad(rot[2] ?? 0)
  if (Math.abs(rz) > 1e-6) {
    const cz = Math.cos(rz)
    const sz = Math.sin(rz)
    const nx = x * cz - y * sz
    const ny = x * sz + y * cz
    x = nx
    y = ny
  }

  const sx = Math.abs(scl[0] ?? 1) > 1e-4 ? (scl[0] ?? 1) : 1
  const sy = Math.abs(scl[1] ?? 1) > 1e-4 ? (scl[1] ?? 1) : 1
  const sz = Math.abs(scl[2] ?? 1) > 1e-4 ? (scl[2] ?? 1) : 1
  return [round3(x / sx), round3(y / sy), round3(z / sz)]
}

export interface PlottingRestrictionCheck {
  allowed: boolean
  reason?: string
}

export function getKitPieceType(node: Pick<TwinSceneNode, "props"> | undefined): string {
  return typeof node?.props?.kitPieceType === "string" ? node.props.kitPieceType : ""
}

export function isMilitaryPlotLayerNode(
  node: Pick<TwinSceneNode, "id" | "name" | "kind" | "props"> | undefined,
): boolean {
  if (!node) return false
  return getKitPieceType(node) === "military-plot-layer" || node.id === "military-plot-layer"
}

export function isMilitaryPlotSymbolNode(
  node: Pick<TwinSceneNode, "kind" | "props"> | undefined,
): boolean {
  if (!node) return false
  const kit = getKitPieceType(node)
  return node.kind === "militaryPlot" || kit.startsWith("military-")
}

export function isPlottingManagerNode(
  node: Pick<TwinSceneNode, "kind" | "props"> | undefined,
): boolean {
  if (!node) return false
  const kit = getKitPieceType(node)
  return Boolean(kit && PLOTTING_MANAGER_CHILD_MAP[kit])
}

export function isPlottingChildNode(
  node: Pick<TwinSceneNode, "props"> | undefined,
): boolean {
  if (!node) return false
  const kit = getKitPieceType(node)
  return Boolean(kit && PLOTTING_CHILD_TYPES.has(kit))
}

export function isDataPlottingChildNode(
  node: Pick<TwinSceneNode, "props"> | undefined,
): boolean {
  if (!node) return false
  const kit = getKitPieceType(node)
  return PLOTTING_DATA_CHILD_TYPES.has(kit) || node.props?.["from-data"] === true || node.props?.fromData === true
}

export function isPlottingNode(
  node: Pick<TwinSceneNode, "id" | "name" | "kind" | "props"> | undefined,
): boolean {
  if (!node) return false
  return (
    PLOTTING_NODE_KINDS.has(node.kind) ||
    isPlottingManagerNode(node) ||
    isPlottingChildNode(node) ||
    isMilitaryPlotLayerNode(node)
  )
}

function defaultMilitaryPoints(pieceType: string, center: TwinVector3): TwinVector3[] {
  const [cx, cy, cz] = center
  const spec = MILITARY_PLOT_SPECS[pieceType]
  if (pieceType === "military-double-arrow") {
    return [
      [cx - 3.6, cy, cz + 2.4],
      [cx + 3.6, cy, cz + 2.4],
      [cx + 3.0, cy, cz - 3.2],
      [cx - 3.0, cy, cz - 3.2],
    ]
  }
  if (pieceType === "military-gathering-place" || pieceType === "military-close-curve") {
    return [
      [cx - 3.2, cy, cz + 1.8],
      [cx + 3.2, cy, cz + 1.8],
      [cx + 0.4, cy, cz - 2.8],
    ]
  }
  if (!spec || spec.minPoints <= 2) {
    return [
      [cx - 3.8, cy, cz + 1.2],
      [cx + 3.8, cy, cz - 1.2],
    ]
  }
  return [
    [cx - 3.6, cy, cz - 1.3],
    [cx - 3.6, cy, cz + 1.3],
    [cx + 0.2, cy, cz + 0.6],
    [cx + 4.0, cy, cz - 0.8],
  ]
}

function buildDefaultHeatmapCluster(center: TwinVector3, isDotOrBar: boolean) {
  const [cx, cy, cz] = center
  if (isDotOrBar) {
    const pts: Array<{
      position: TwinVector3
      lonLatAlt: TwinVector3
      useGeo: boolean
      value: number
    }> = []
    const coords = [-3.6, -1.8, 0, 1.8, 3.6]
    for (const dx of coords) {
      for (const dz of coords) {
        const d2 = dx * dx + dz * dz
        const peak1 = 96 * Math.exp(-d2 / 8.5)
        const peak2 = 64 * Math.exp(-((dx - 1.8) ** 2 + (dz + 1.5) ** 2) / 6.0)
        const val = Math.round(Math.min(100, Math.max(12, peak1 + peak2 * 0.45)))
        pts.push({
          position: [round3(cx + dx), cy, round3(cz + dz)],
          lonLatAlt: [0, 0, 0],
          useGeo: false,
          value: val,
        })
      }
    }
    return pts
  }
  return [
    { position: [cx, cy, cz] as TwinVector3, lonLatAlt: [0, 0, 0] as TwinVector3, useGeo: false, value: 96 },
    { position: [cx - 2.2, cy, cz - 1.6] as TwinVector3, lonLatAlt: [0, 0, 0] as TwinVector3, useGeo: false, value: 78 },
    { position: [cx + 2.4, cy, cz + 1.4] as TwinVector3, lonLatAlt: [0, 0, 0] as TwinVector3, useGeo: false, value: 84 },
    { position: [cx - 1.8, cy, cz + 2.2] as TwinVector3, lonLatAlt: [0, 0, 0] as TwinVector3, useGeo: false, value: 62 },
    { position: [cx + 2.0, cy, cz - 2.1] as TwinVector3, lonLatAlt: [0, 0, 0] as TwinVector3, useGeo: false, value: 58 },
    { position: [cx - 3.6, cy, cz + 0.2] as TwinVector3, lonLatAlt: [0, 0, 0] as TwinVector3, useGeo: false, value: 42 },
    { position: [cx + 3.5, cy, cz - 0.3] as TwinVector3, lonLatAlt: [0, 0, 0] as TwinVector3, useGeo: false, value: 48 },
    { position: [cx + 0.3, cy, cz - 3.2] as TwinVector3, lonLatAlt: [0, 0, 0] as TwinVector3, useGeo: false, value: 38 },
    { position: [cx - 0.4, cy, cz + 3.3] as TwinVector3, lonLatAlt: [0, 0, 0] as TwinVector3, useGeo: false, value: 44 },
  ]
}

/**
 * Normalizes raw ShanHaiBi city-unit preset options (10x city units / radian FOV / video-thumb fallbacks)
 * into clean, scene-proportioned meter/degree defaults while preserving every texture, color, and state.
 */
export function normalizePlottingPresetPropsForScene(
  nodeKind: TwinNodeKind,
  presetName: string | undefined,
  rawProps: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...rawProps }

  // If emissiveTextureUrl was a card thumbnail substitute for a video texture, bind baseTextureUrl instead.
  if (
    typeof out.emissiveTextureUrl === "string" &&
    (out.emissiveTextureUrl.includes("/kits/plotting/thumbs/") || out.emissiveTextureUrlIsVideo === true)
  ) {
    out.emissiveTextureUrl =
      typeof out.baseTextureUrl === "string" && out.baseTextureUrl
        ? out.baseTextureUrl
        : undefined
  }

  switch (nodeKind) {
    case "marker": {
      if (Array.isArray(out.markSize) && out.markSize.length >= 2) {
        const w = Number(out.markSize[0]) || 4
        const h = Number(out.markSize[1]) || 4
        // Raw ShanHaiBi 2D markers use [12, 12]..[30, 17] city units; GLB pins use [4, 4].
        const scaleFactor = Math.max(w, h) >= 8 ? 0.16 : 0.42
        const nw = Number(Math.max(0.8, Math.min(4.5, w * scaleFactor)).toFixed(2))
        const nh = Number(Math.max(0.8, Math.min(4.5, h * scaleFactor)).toFixed(2))
        out.markSize = [nw, nh]
        out["mark-size"] = [nw, nh]
      }
      if (Array.isArray(out.markOffset) && out.markOffset.length >= 3) {
        const oy = Number(out.markOffset[1]) || 0
        if (Math.abs(oy) >= 1.5) {
          const scaledOff: TwinVector3 = [
            round3((Number(out.markOffset[0]) || 0) * 0.2),
            round3(oy * 0.18),
            round3((Number(out.markOffset[2]) || 0) * 0.2),
          ]
          out.markOffset = scaledOff
          out["mark-offset"] = scaledOff
        }
      }
      break
    }
    case "flyline": {
      const thick = typeof out.thickness === "number" ? out.thickness : 0.9
      const normThick = Number(Math.max(0.75, Math.min(1.5, thick < 0.65 ? thick * 3.0 : thick)).toFixed(2))
      out.thickness = normThick
      out["flyline-size"] = normThick
      if (!out.baseTextureUrl && typeof out.emissiveTextureUrl === "string") {
        out.baseTextureUrl = out.emissiveTextureUrl
      }
      if (!out.albedoColor && !out["albedo-color"]) {
        out.albedoColor = "#ffffff"
      }
      if (typeof out.emissiveIntensity !== "number" || out.emissiveIntensity < 2.2) {
        out.emissiveIntensity = 2.2
      }
      break
    }
    case "fence": {
      const h = typeof out.height === "number" ? out.height : 2.6
      const normH = h >= 12 ? Number(Math.max(1.8, Math.min(4.5, h * 0.052)).toFixed(2)) : h
      out.height = normH
      out["fence-height"] = normH
      const rawSpd =
        typeof out.emissiveUvSpeed === "number"
          ? out.emissiveUvSpeed
          : typeof out.uvSpeed === "number"
            ? out.uvSpeed
            : 1.0
      const normSpd = rawSpd > 3 ? Number(Math.min(2.4, 0.5 + rawSpd * 0.05).toFixed(2)) : rawSpd
      out.uvSpeed = normSpd
      out["animation-speed"] = normSpd
      break
    }
    case "pipeline": {
      const r = typeof out.radius === "number" ? out.radius : 0.32
      const normR = r >= 0.8 ? Number(Math.max(0.22, r * 0.22).toFixed(2)) : r
      out.radius = normR
      out["tube-radius"] = normR
      if (typeof out.pipeYOffset === "number" && out.pipeYOffset >= 1.2) {
        out.pipeYOffset = Number((out.pipeYOffset * 0.15).toFixed(2))
      }
      const spd = typeof out.uvSpeed === "number" ? out.uvSpeed : 1.2
      const normSpd = spd > 2.5 ? Number((spd * 0.28).toFixed(2)) : spd
      out.uvSpeed = normSpd
      out["animation-speed"] = normSpd
      break
    }
    case "streamer": {
      const w = typeof out.width === "number" ? out.width : 0.95
      out.width = w >= 2.2 ? Number((w * 0.48).toFixed(2)) : Math.max(0.85, w)
      const spd = typeof out.speed === "number" ? out.speed : 1.4
      out.speed = spd > 8 ? Number(Math.max(0.8, Math.min(3.2, spd * 0.015)).toFixed(2)) : spd
      out.smoothness = typeof out.smoothness === "number" && out.smoothness < 4 ? 6 : (out.smoothness ?? 6)
      out.offset = [0, 0.08, 0]
      if (typeof out.emissiveIntensity !== "number" || out.emissiveIntensity < 2.4) {
        out.emissiveIntensity = 2.4
      }
      break
    }
    case "polygon": {
      if (!out.textureUrl && typeof out.baseTextureUrl === "string") {
        out.textureUrl = out.baseTextureUrl
      }
      const thick = typeof out.thickness === "number" ? out.thickness : 0.16
      const normThick = thick >= 2 ? Number(Math.max(0.12, thick * 0.018).toFixed(2)) : thick
      out.thickness = normThick
      out["polygon-thickness"] = normThick
      out.offset = [0, 0.03, 0]
      out["polygon-offset"] = [0, 0.03, 0]
      break
    }
    case "heatmap": {
      const isBar = out.mode === "bar3d" || presetName?.includes("立住") || presetName?.includes("立体")
      const isDot =
        out.renderMode === "dot" ||
        presetName?.includes("点阵") ||
        (!isBar && !out.wireframe && Number(out.maxHeight) === 0 && Boolean(out.alphaTextureUrl))
      const isGrid = out.wireframe === true || presetName?.includes("网格")
      if (isBar) {
        out.mode = "bar3d"
        out.renderMode = "bar3d"
        out["render-mode"] = "bar3d"
        out.radius = 3.2
        out["heatmap-circle-size"] = 3.2
        out.barSize = 0.55
        out["heatmap-bar-size"] = 0.55
        out.barMinHeight = 0.25
        out["heatmap-bar-min-height"] = 0.25
        out.maxHeight = 3.8
        out.barMaxHeight = 3.8
        out["heatmap-max-height"] = 3.8
        out["heatmap-bar-max-height"] = 3.8
        out.barBloomWeight = 1.15
      } else if (isDot) {
        out.mode = "heatmap"
        out.renderMode = "dot"
        out["render-mode"] = "dot"
        out.radius = 2.4
        out["heatmap-circle-size"] = 2.4
        out.maxHeight = 0
        if (!out.opacityTextureUrl && typeof out.alphaTextureUrl === "string") {
          out.opacityTextureUrl = out.alphaTextureUrl
        }
      } else {
        out.mode = "heatmap"
        out.renderMode = isGrid ? "grid" : "plane"
        out["render-mode"] = isGrid ? "grid" : "plane"
        out.radius = 3.2
        out["heatmap-circle-size"] = 3.2
        out.maxHeight = 2.6
        out["heatmap-max-height"] = 2.6
        out.divisions = 64
        out["heatmap-divisions"] = 64
      }
      break
    }
    case "videoFusion": {
      const rawFov = typeof out.fov === "number" ? out.fov : 38
      const degFov =
        rawFov > 0 && rawFov <= Math.PI
          ? Number(Math.min(40, (rawFov * 180) / Math.PI).toFixed(1))
          : Math.min(42, rawFov)
      out.fov = degFov
      out.size = [8, 4.5]
      out.videoSize = [8, 4.5]
      out["video-size"] = [8, 4.5]
      out.near = 0.6
      out.far = 9.5
      out.zDistance = [0.6, 9.5]
      out["z-distance"] = [0.6, 9.5]
      out.depthBias = 0.002
      out.zBias = 0.002
      out.alpha = typeof out.alpha === "number" ? Math.min(0.95, Math.max(0.2, out.alpha)) : 0.9
      break
    }
    default:
      break
  }
  return out
}

function defaultManagerGeometry(
  nodeKind: TwinNodeKind,
  localCenter: TwinVector3,
  isDotOrBarHeatmap = false,
): Record<string, unknown> {
  const [cx, cy, cz] = localCenter
  switch (nodeKind) {
    case "marker":
      return {
        items: [
          {
            key: "mark-1",
            name: "标记 1",
            position: [cx, cy, cz] as TwinVector3,
            lonLatAlt: [0, 0, 0] as TwinVector3,
            useGeo: false,
            stateId: "default",
          },
        ],
      }
    case "flyline":
      return {
        pairs: [
          {
            id: "flyline-1",
            start: [cx - 4.5, cy, cz + 1.2] as TwinVector3,
            end: [cx + 4.5, cy, cz - 1.2] as TwinVector3,
            startGeo: [0, 0, 0] as TwinVector3,
            endGeo: [0, 0, 0] as TwinVector3,
            useGeo: false,
            speed: 1,
            curvature: 0.38,
          },
        ],
      }
    case "fence":
      return {
        points: [
          [cx - 3.2, cy, cz - 2.6],
          [cx + 3.2, cy, cz - 2.6],
          [cx + 3.2, cy, cz + 2.6],
          [cx - 3.2, cy, cz + 2.6],
        ],
        closed: true,
        close: true,
      }
    case "pipeline":
      return {
        points: [
          [cx - 4.5, cy + 0.35, cz + 1.0],
          [cx - 0.5, cy + 0.35, cz + 1.0],
          [cx + 1.5, cy + 0.35, cz - 1.4],
          [cx + 4.5, cy + 0.35, cz - 1.4],
        ],
      }
    case "streamer":
      return {
        points: [
          [cx - 4.8, cy + 0.08, cz + 1.4],
          [cx - 1.4, cy + 0.08, cz - 1.2],
          [cx + 1.8, cy + 0.08, cz + 1.2],
          [cx + 4.8, cy + 0.08, cz - 1.0],
        ],
      }
    case "polygon":
      return {
        points: [
          [cx - 3.0, cy, cz - 2.4],
          [cx + 3.0, cy, cz - 2.4],
          [cx + 3.4, cy, cz + 2.2],
          [cx - 2.6, cy, cz + 2.6],
        ],
      }
    case "heatmap":
      return {
        points: buildDefaultHeatmapCluster([cx, cy, cz], isDotOrBarHeatmap),
      }
    case "videoFusion":
      return {
        kind: "projection",
        fov: 45,
        size: [8, 4.5],
        near: 0.6,
        far: 11,
        depthBias: 0.002,
        alpha: 0.9,
        targetNodeIds: [],
        aimOffset: [0, -3.2, -8] as TwinVector3,
      }
    default:
      return {}
  }
}

function attachNodeUnderMilitaryLayer(
  nodes: TwinSceneNode[],
  symbolNode: TwinSceneNode,
): { nodes: TwinSceneNode[]; attachedNode: TwinSceneNode; militaryLayerId: string } {
  let working = [...nodes]
  let gisFolder = working.find(
    (n) =>
      n.kind === "transformGroup" &&
      (n.props?.folderRole === "gis" || n.id === "group-gis" || n.name === "GIS层"),
  )
  if (!gisFolder) {
    gisFolder = {
      id: "group-gis",
      name: "GIS层",
      kind: "transformGroup",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      children: [],
      props: { folderRole: "gis", isBuiltinGroup: true },
    }
    working.push(gisFolder)
  }

  let militaryLayer = working.find((n) => isMilitaryPlotLayerNode(n))
  if (!militaryLayer) {
    militaryLayer = {
      id: "military-plot-layer",
      name: "军事标绘层",
      kind: "transformGroup",
      parentId: gisFolder.id,
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      children: [],
      props: {
        kitPieceType: "military-plot-layer",
        enable: true,
        canRename: false,
        canClone: false,
        canDrag: false,
      },
    }
    working = working.map((n) =>
      n.id === gisFolder!.id
        ? {
            ...n,
            children: n.children?.includes(militaryLayer!.id)
              ? n.children
              : [...(n.children ?? []), militaryLayer!.id],
          }
        : n,
    )
    working.push(militaryLayer)
  }

  const attachedNode: TwinSceneNode = { ...symbolNode, parentId: militaryLayer.id }
  const milId = militaryLayer.id
  working = working.map((n) =>
    n.id === milId
      ? {
          ...n,
          children: n.children?.includes(attachedNode.id)
            ? n.children
            : [...(n.children ?? []), attachedNode.id],
        }
      : n,
  )
  working.push(attachedNode)
  return { nodes: working, attachedNode, militaryLayerId: milId }
}

const INHERITED_MANAGER_STYLE_KEYS = [
  "baseTextureUrl",
  "emissiveTextureUrl",
  "alphaTextureUrl",
  "roughMetalTextureUrl",
  "textureUrl",
  "color",
  "albedoColor",
  "albedo-color",
  "emissiveColor",
  "emissive-color",
  "emissiveIntensity",
  "emissive-intensity",
  "emissiveAtNight",
  "emissive-at-night",
  "uvSpeed",
  "animation-speed",
  "speed",
  "direction",
  "width",
  "flyline-size",
  "flylineSize",
  "tube-emissive-texture",
  "tube-emissive-at-night",
  "smoothness",
  "gradientColors",
  "radius",
  "tube-radius",
  "connectSegments",
  "height",
  "fence-height",
  "straight",
  "hasPipe",
  "fenceTube",
  "pipeRadius",
  "tube-size",
  "thickness",
  "polygon-thickness",
  "curved",
  "outlineColor",
  "unlit",
  "disableLighting",
] as const

function copyManagerStyleProps(managerProps: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!managerProps) return {}
  const copied: Record<string, unknown> = {}
  for (const k of INHERITED_MANAGER_STYLE_KEYS) {
    if (managerProps[k] !== undefined) {
      copied[k] = managerProps[k]
    }
  }
  return copied
}

function buildInitialChildNode(
  managerNode: TwinSceneNode,
  spec: PlottingManagerChildSpec,
  childId: string,
  localPos: TwinVector3,
  localDraftPoints?: TwinVector3[],
): TwinSceneNode {
  const isFusion = spec.childType === "fusion-v2"
  const pts =
    localDraftPoints && localDraftPoints.length >= spec.minPoints
      ? localDraftPoints
      : (defaultManagerGeometry(spec.nodeKind, localPos).points as TwinVector3[] | undefined) ?? []
  const baseProps: Record<string, unknown> = {
    ...copyManagerStyleProps(managerNode.props),
    kitPieceType: spec.childType,
    enable: true,
    "style-state": "default",
    "from-data": false,
    ...(isFusion ? { canClone: false } : {}),
  }
  if (spec.childType === "marker-v2") {
    baseProps.key = childId
    baseProps["mark-text"] = managerNode.name || spec.defaultChildName
    baseProps["show-at-night"] = false
  } else if (spec.childType === "flyline") {
    const startPt = pts[0] ?? ([localPos[0] - 4.5, localPos[1], localPos[2] + 1.2] as TwinVector3)
    const endPt = pts[pts.length - 1] ?? ([localPos[0] + 4.5, localPos[1], localPos[2] - 1.2] as TwinVector3)
    baseProps.key = childId
    baseProps["start-position"] = startPt
    baseProps["end-position"] = endPt
    baseProps["animation-speed"] = 1
    baseProps.curvature = 0.38
  } else if (spec.childType === "fence") {
    baseProps.key = childId
    baseProps.points = pts
    baseProps.close = true
  } else if (spec.childType === "tube-marker" || spec.childType === "light-trail" || spec.childType === "polygon") {
    baseProps.key = childId
    baseProps.points = pts
    if (spec.childType === "light-trail") baseProps.close = false
  } else if (isFusion) {
    baseProps.key = childId
    baseProps.fov = typeof managerNode.props?.fov === "number" ? managerNode.props.fov : 45
    baseProps["video-size"] = Array.isArray(managerNode.props?.size) ? managerNode.props.size : [8, 4.5]
    baseProps["z-distance"] = [0.6, 11]
    baseProps.zBias = 0.002
    baseProps.alpha = 0.9
    baseProps["protocal-type"] = "local"
    if (typeof managerNode.props?.videoUrl === "string") {
      baseProps["video-address"] = managerNode.props.videoUrl
    }
  }
  return {
    id: childId,
    name: spec.defaultChildName,
    kind: spec.nodeKind,
    parentId: managerNode.id,
    visible: true,
    selectable: true,
    highlightOnPick: true,
    position: localPos,
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: baseProps,
  }
}

export function buildTwinPlottingCreationResult<T extends TwinPlottingSceneLike>(
  scene: T,
  preset: Partial<Twin3DPreset>,
  newId: () => string,
  explicitCenter?: TwinVector3,
): {
  nextScene: T
  createdNode: TwinSceneNode
  plottingAuthoring: PlottingAuthoringState | null
} {
  const baseNodes = [...(scene.nodes ?? [])]
  const originIndex = scene.sceneSettings?.worldOrigin?.activePresetIndex ?? 0
  const center: TwinVector3 = explicitCenter ?? [0, 0, 0]
  const pieceType =
    typeof preset.nodeProps?.kitPieceType === "string"
      ? preset.nodeProps.kitPieceType
      : typeof preset.nodeProps?.symbolKind === "string"
        ? preset.nodeProps.symbolKind
        : ""
  const nodeKind = (preset.nodeKind ?? "marker") as TwinNodeKind
  const name = uniqueSurfaceName(
    baseNodes.map((n) => n.name),
    preset.name ?? "标绘",
  )

  if (nodeKind === "militaryPlot" || pieceType.startsWith("military-")) {
    const symType = MILITARY_PLOT_SPECS[pieceType] ? pieceType : "military-attack-arrow"
    const spec = MILITARY_PLOT_SPECS[symType]
    // Store local control points around `node.position = center` so 3D gizmos move & rotate around the symbol center!
    const localPts = defaultMilitaryPoints(symType, [0, 0, 0])
    const rawNode: TwinSceneNode = {
      id: `mil-${newId()}`,
      name,
      kind: "militaryPlot",
      visible: true,
      selectable: true,
      highlightOnPick: true,
      position: [...center] as TwinVector3,
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        ...preset.nodeProps,
        kitPieceType: symType,
        symbolKind: symType,
        points: localPts,
        "control-points": localPts,
        clampToGround: preset.nodeProps?.clampToGround ?? true,
        "clamp-to-ground": preset.nodeProps?.clampToGround ?? true,
        solidHeight: typeof preset.nodeProps?.solidHeight === "number" ? preset.nodeProps.solidHeight : 0,
        "solid-height": typeof preset.nodeProps?.solidHeight === "number" ? preset.nodeProps.solidHeight : 0,
        color: typeof preset.nodeProps?.outlineColor === "string" ? preset.nodeProps.outlineColor : "#ef4444",
        "outline-color": typeof preset.nodeProps?.outlineColor === "string" ? preset.nodeProps.outlineColor : "#ef4444",
        fillColor: typeof preset.nodeProps?.fillColor === "string" ? preset.nodeProps.fillColor : "#ef444466",
        "fill-color": typeof preset.nodeProps?.fillColor === "string" ? preset.nodeProps.fillColor : "#ef444466",
        activeOutlineColor:
          typeof preset.nodeProps?.activeOutlineColor === "string" ? preset.nodeProps.activeOutlineColor : "#facc15",
        "active-outline-color":
          typeof preset.nodeProps?.activeOutlineColor === "string" ? preset.nodeProps.activeOutlineColor : "#facc15",
        strokeWidth: typeof preset.nodeProps?.outlineWidth === "number" ? preset.nodeProps.outlineWidth : 2,
        "outline-width": typeof preset.nodeProps?.outlineWidth === "number" ? preset.nodeProps.outlineWidth : 2,
        enable: true,
        "origin-current": originIndex,
        "independent-origin-enable": false,
      },
    }
    const routed = attachNodeUnderMilitaryLayer(baseNodes, rawNode)
    const nextScene: T = {
      ...scene,
      nodes: routed.nodes,
    }
    return {
      nextScene,
      createdNode: routed.attachedNode,
      plottingAuthoring: {
        targetNodeId: routed.attachedNode.id,
        pieceType: symType,
        placementKind: "military",
        minPoints: spec.minPoints,
        maxPoints: spec.maxPoints,
        completionMode: spec.completionMode,
        draftPoints: [],
        continuousPointMode: false,
        presetName: name,
        replaceInitialOnFirstPick: true,
      },
    }
  }

  const normalizedPresetProps = normalizePlottingPresetPropsForScene(
    nodeKind,
    preset.name,
    preset.nodeProps ?? {},
  )
  const isDotOrBarHeatmap =
    nodeKind === "heatmap" &&
    (normalizedPresetProps.mode === "bar3d" || normalizedPresetProps.renderMode === "dot")
  const defaultGeom = defaultManagerGeometry(nodeKind, [0, 0, 0], isDotOrBarHeatmap)
  const managerId = `plot-${newId()}`
  const mergedProps: Record<string, unknown> = {
    ...defaultGeom,
    ...normalizedPresetProps,
    presetId: preset.id,
    enable: true,
    "origin-current": originIndex,
    "independent-origin-enable": false,
  }
  if (nodeKind === "marker" && !Array.isArray(mergedProps.states)) {
    mergedProps.states = [{ stateId: "default", label: "默认状态", bodyKind: 0, textColor: "#ffffff" }]
  }

  const initialPos: TwinVector3 =
    nodeKind === "videoFusion"
      ? [center[0], center[1] + 3.2, center[2]]
      : ([...center] as TwinVector3)
  const initialRot: TwinVector3 =
    nodeKind === "videoFusion" ? [-22, 0, 0] : [0, 0, 0]

  const rawManager: TwinSceneNode = {
    id: managerId,
    name,
    kind: nodeKind,
    visible: true,
    selectable: true,
    highlightOnPick: true,
    position: initialPos,
    rotationDeg: initialRot,
    scale: [1, 1, 1],
    children: [],
    props: mergedProps,
  }

  const routed = attachNodeToRoleFolderCore(baseNodes, rawManager, "plotting", true)
  let nextNodes = routed.nodes
  let createdNode = routed.attachedNode

  const childSpec = PLOTTING_MANAGER_CHILD_MAP[pieceType]
  if (childSpec) {
    const firstChildId = `${childSpec.childType}-${newId()}`
    const firstChild = buildInitialChildNode(createdNode, childSpec, firstChildId, [0, 0, 0])
    nextNodes = nextNodes.map((n) =>
      n.id === createdNode.id ? { ...n, children: [...(n.children ?? []), firstChildId] } : n,
    )
    nextNodes = [...nextNodes, firstChild]
  }

  const nextScene = syncPlottingManagerPayloads<T>({
    ...scene,
    nodes: nextNodes,
  })
  createdNode = (nextScene.nodes ?? []).find((n) => n.id === managerId) ?? createdNode

  const isTwoPointFlyline = pieceType === "flyline-manager"
  const plottingAuthoring: PlottingAuthoringState | null = childSpec
    ? {
        targetNodeId: createdNode.id,
        pieceType,
        placementKind: childSpec.placementKind,
        minPoints: childSpec.minPoints,
        maxPoints: isTwoPointFlyline ? 2 : Number.MAX_SAFE_INTEGER,
        completionMode:
          childSpec.placementKind === "point"
            ? "single-click"
            : isTwoPointFlyline
              ? "fixed-count"
              : "double-click",
        draftPoints: [],
        continuousPointMode: false,
        presetName: name,
        replaceInitialOnFirstPick: true,
      }
    : nodeKind === "heatmap"
      ? {
          targetNodeId: createdNode.id,
          pieceType: pieceType || "heatmap",
          placementKind: "point",
          minPoints: 1,
          maxPoints: 1,
          completionMode: "single-click",
          draftPoints: [],
          continuousPointMode: false,
          presetName: name,
          replaceInitialOnFirstPick: true,
        }
      : null

  return {
    nextScene,
    createdNode,
    plottingAuthoring,
  }
}

export function addPlottingChildInstance<T extends TwinPlottingSceneLike>(
  scene: T,
  managerNodeId: string,
  newId: () => string,
  draftPointsOrPos?: TwinVector3[] | TwinVector3,
): { nextScene: T; childNode: TwinSceneNode | null } {
  const nodes = scene.nodes ?? []
  const manager = nodes.find((n) => n.id === managerNodeId)
  if (!manager) return { nextScene: scene, childNode: null }
  const spec = PLOTTING_MANAGER_CHILD_MAP[getKitPieceType(manager)]
  if (!spec) return { nextScene: scene, childNode: null }

  const existingChildNames = nodes.filter((n) => n.parentId === manager.id).map((n) => n.name)
  const childId = `${spec.childType}-${newId()}`
  const isPointsList =
    Array.isArray(draftPointsOrPos) && Array.isArray(draftPointsOrPos[0])
  const worldOrLocalPts = isPointsList
    ? (draftPointsOrPos as TwinVector3[]).map((pt) => plottingWorldToLocal(pt, manager))
    : undefined
  const localPos: TwinVector3 = !draftPointsOrPos
    ? [0, 0, 0]
    : isPointsList
      ? [0, 0, 0]
      : plottingWorldToLocal(draftPointsOrPos as TwinVector3, manager)

  const rawChild = buildInitialChildNode(manager, spec, childId, localPos, worldOrLocalPts)
  const namedChild: TwinSceneNode = {
    ...rawChild,
    name: uniqueSurfaceName(existingChildNames, spec.defaultChildName),
  }
  const nextNodes = nodes.map((n) =>
    n.id === manager.id ? { ...n, children: [...(n.children ?? []), namedChild.id] } : n,
  )
  const nextScene = syncPlottingManagerPayloads<T>({
    ...scene,
    nodes: [...nextNodes, namedChild],
  })
  const syncedChild = (nextScene.nodes ?? []).find((n) => n.id === childId) ?? namedChild
  return { nextScene, childNode: syncedChild }
}

/**
 * Synchronizes child plotting nodes (`marker-v2`, `flyline`, `fence`, `tube-marker`,
 * `light-trail`, `polygon`, `fusion-v2`) into parent manager payloads and propagates
 * manager style attributes onto secondary path children.
 * Preserves standalone flat single-node plotting payloads when zero child nodes exist.
 */
export function syncPlottingManagerPayloads<T extends TwinPlottingSceneLike>(scene: T): T {
  const nodes = scene.nodes
  if (!nodes || nodes.length === 0) return scene
  const childrenByParent = new Map<string, TwinSceneNode[]>()
  const nodeById = new Map<string, TwinSceneNode>()
  for (const n of nodes) {
    nodeById.set(n.id, n)
    if (!n.parentId || !isPlottingChildNode(n)) continue
    const bucket = childrenByParent.get(n.parentId) ?? []
    bucket.push(n)
    childrenByParent.set(n.parentId, bucket)
  }
  if (childrenByParent.size === 0) return scene

  let changed = false
  const nextNodes = nodes.map((node) => {
    // Propagate parent manager style props onto path/area children so multi-child managers render styled meshes
    if (node.parentId && isPlottingChildNode(node)) {
      const parentMgr = nodeById.get(node.parentId)
      const parentSpec = parentMgr ? PLOTTING_MANAGER_CHILD_MAP[getKitPieceType(parentMgr)] : undefined
      if (
        parentMgr &&
        parentSpec &&
        (parentSpec.managerType === "flyline-manager" ||
          parentSpec.managerType === "fence-manager" ||
          parentSpec.managerType === "electronic-fence-manager" ||
          parentSpec.managerType === "tube-marker-manager" ||
          parentSpec.managerType === "light-trail-manager" ||
          parentSpec.managerType === "polygon-manager")
      ) {
        const isFlylineChild = parentSpec.managerType === "flyline-manager"
        const siblings = childrenByParent.get(parentMgr.id) ?? []
        const primary = siblings.find((c) => c.visible !== false) ?? siblings[0]
        const isPrimary = isFlylineChild ? true : primary?.id === node.id
        const inherited = copyManagerStyleProps(parentMgr.props)
        const preservedChildKeys: Record<string, unknown> = {}
        for (const ck of [
          "start-position",
          "end-position",
          "curvature",
          "points",
          "close",
          "closed",
          "key",
          "kitPieceType",
          "sourceLayerId",
        ]) {
          if (node.props && ck in node.props) {
            preservedChildKeys[ck] = node.props[ck]
          }
        }
        changed = true
        return {
          ...node,
          props: {
            ...node.props,
            ...inherited,
            ...preservedChildKeys,
            __renderedByManager: isPrimary,
          },
        }
      }
    }

    const managerSpec = PLOTTING_MANAGER_CHILD_MAP[getKitPieceType(node)]
    if (!managerSpec) return node
    const children = childrenByParent.get(node.id)
    if (!children || children.length === 0) return node

    const props = { ...node.props }
    if (managerSpec.managerType === "marker-manager-v2") {
      const showTextEnabled =
        node.props?.showText === true ||
        node.props?.["show-text"] === true ||
        node.props?.["mark-show-text"] === true
      props.items = children.map((c, idx) => ({
        key:
          typeof c.props?.key === "string" && c.props.key
            ? c.props.key
            : `mark-${idx + 1}`,
        name:
          typeof c.props?.["mark-text"] === "string" && c.props["mark-text"]
            ? c.props["mark-text"]
            : showTextEnabled
              ? c.name
              : "",
        position: c.position ?? ([0, 0, 0] as TwinVector3),
        lonLatAlt: Array.isArray(c.props?.lonLatAlt)
          ? (c.props.lonLatAlt as TwinVector3)
          : ([0, 0, 0] as TwinVector3),
        useGeo: Boolean(c.props?.useGeo),
        stateId:
          typeof c.props?.["style-state"] === "string" && c.props["style-state"]
            ? c.props["style-state"]
            : "default",
      }))
    } else if (managerSpec.managerType === "flyline-manager") {
      props.pairs = children.map((c, idx) => {
        const pos = c.position ?? [0, 0, 0]
        const s = Array.isArray(c.props?.["start-position"])
          ? (c.props["start-position"] as TwinVector3)
          : ([-4.5, 0, 1.2] as TwinVector3)
        const e = Array.isArray(c.props?.["end-position"])
          ? (c.props["end-position"] as TwinVector3)
          : ([4.5, 0, -1.2] as TwinVector3)
        return {
          id: typeof c.props?.key === "string" && c.props.key ? c.props.key : `fly-${idx + 1}`,
          start: [round3(s[0] + pos[0]), round3(s[1] + pos[1]), round3(s[2] + pos[2])] as TwinVector3,
          end: [round3(e[0] + pos[0]), round3(e[1] + pos[1]), round3(e[2] + pos[2])] as TwinVector3,
          startGeo: [0, 0, 0] as TwinVector3,
          endGeo: [0, 0, 0] as TwinVector3,
          useGeo: false,
          speed:
            typeof node.props?.["animation-speed"] === "number"
              ? node.props["animation-speed"]
              : typeof c.props?.["animation-speed"] === "number"
                ? c.props["animation-speed"]
                : 1,
          curvature: typeof c.props?.curvature === "number" ? c.props.curvature : 0.38,
        }
      })
    } else if (
      managerSpec.managerType === "fence-manager" ||
      managerSpec.managerType === "electronic-fence-manager" ||
      managerSpec.managerType === "tube-marker-manager" ||
      managerSpec.managerType === "light-trail-manager" ||
      managerSpec.managerType === "polygon-manager"
    ) {
      const primary = children.find((c) => c.visible !== false) ?? children[0]
      if (Array.isArray(primary?.props?.points)) {
        const cPos = primary.position ?? [0, 0, 0]
        props.points = (primary.props.points as TwinVector3[]).map((pt) => [
          round3((pt[0] ?? 0) + cPos[0]),
          round3((pt[1] ?? 0) + cPos[1]),
          round3((pt[2] ?? 0) + cPos[2]),
        ])
      }
      if (primary && typeof primary.props?.close === "boolean") {
        props.closed = primary.props.close
      }
    } else if (managerSpec.managerType === "fusion-manager-v2") {
      const primary = children.find((c) => c.visible !== false) ?? children[0]
      if (primary) {
        for (const k of [
          "fov",
          "video-size",
          "z-distance",
          "zBias",
          "video-address",
          "protocal-type",
          "video-hls-address",
          "video-rtsp-address",
          "rtsp-transport-protocol",
          "allow-h265",
          "alpha",
          "alpha-map",
          "affect-targets",
        ]) {
          if (primary.props?.[k] !== undefined) {
            props[k] = primary.props[k]
          }
        }
        const zRange = Array.isArray(props["z-distance"]) ? props["z-distance"] : undefined
        if (zRange && zRange.length >= 2) {
          props.near = Number(zRange[0]) || 0.6
          props.far = Number(zRange[1]) || 9.5
          props.zDistance = [props.near, props.far]
        }
      }
      const aimDist =
        typeof props.far === "number" ? Math.min(12, Math.max(3, props.far * 0.72)) : 6.8
      props.target = plottingLocalToWorld([0, 0, -aimDist], node)
    }
    changed = true
    return { ...node, props }
  })

  return changed ? { ...scene, nodes: nextNodes } : scene
}

export function canRenamePlottingNode(
  node: Pick<TwinSceneNode, "id" | "name" | "kind" | "props"> | undefined,
): PlottingRestrictionCheck {
  if (!node) return { allowed: false, reason: "节点不存在" }
  if (isMilitaryPlotLayerNode(node)) {
    return { allowed: false, reason: "军事标绘层不可重命名" }
  }
  if (
    node.kind === "transformGroup" &&
    (node.props?.folderRole === "plotting" || node.id === "group-plotting")
  ) {
    return { allowed: false, reason: "标绘层根目录不可重命名" }
  }
  if (isDataPlottingChildNode(node)) {
    return { allowed: false, reason: "数据驱动子标绘项由数据源命名" }
  }
  return { allowed: true }
}

export function canClonePlottingNode(
  node: Pick<TwinSceneNode, "id" | "name" | "kind" | "props"> | undefined,
): PlottingRestrictionCheck {
  if (!node) return { allowed: false, reason: "节点不存在" }
  if (isMilitaryPlotLayerNode(node)) {
    return { allowed: false, reason: "军事标绘层不可克隆" }
  }
  const kit = getKitPieceType(node)
  if (kit === "fusion-v2" || node.props?.canClone === false) {
    return { allowed: false, reason: "当前标绘组件不支持复制克隆" }
  }
  if (isDataPlottingChildNode(node)) {
    return { allowed: false, reason: "数据驱动标绘子项不可手动克隆" }
  }
  return { allowed: true }
}

export function canRemovePlottingNode(
  node: Pick<TwinSceneNode, "id" | "name" | "kind" | "props"> | undefined,
): PlottingRestrictionCheck {
  if (!node) return { allowed: false, reason: "节点不存在" }
  if (isDataPlottingChildNode(node)) {
    const allow = node.props?.["can-remove"] === true || node.props?.canRemove === true
    if (!allow) {
      return { allowed: false, reason: "数据驱动标绘子项不可手动删除，请在数据源中移除" }
    }
  }
  if (isMilitaryPlotLayerNode(node) && node.props?.canRemove === false) {
    return { allowed: false, reason: "受保护的军事标绘层不可删除" }
  }
  return { allowed: true }
}

export function canDragPlottingNode(
  node: Pick<TwinSceneNode, "id" | "name" | "kind" | "props"> | undefined,
): PlottingRestrictionCheck {
  if (!node) return { allowed: false, reason: "节点不存在" }
  if (isMilitaryPlotLayerNode(node)) {
    return { allowed: false, reason: "军事标绘层不可拖拽移动" }
  }
  if (node.props?.canDrag === false) {
    return { allowed: false, reason: "该节点已禁止拖拽" }
  }
  if (isDataPlottingChildNode(node)) {
    return { allowed: false, reason: "数据驱动标绘子项不可拖拽调整层级" }
  }
  return { allowed: true }
}

export function canDropPlottingNode(
  nodes: readonly TwinSceneNode[],
  draggedId: string,
  targetParentId: string | undefined,
): PlottingRestrictionCheck {
  const dragged = nodes.find((n) => n.id === draggedId)
  if (!dragged) return { allowed: false, reason: "找不到被拖拽的节点" }
  const dragCheck = canDragPlottingNode(dragged)
  if (!dragCheck.allowed) return dragCheck

  const targetParent = targetParentId ? nodes.find((n) => n.id === targetParentId) : undefined

  if (isMilitaryPlotSymbolNode(dragged)) {
    if (!targetParent || !isMilitaryPlotLayerNode(targetParent)) {
      return { allowed: false, reason: "军事标绘元素只能放入「军事标绘层」" }
    }
    return { allowed: true }
  }

  if (targetParent && isMilitaryPlotLayerNode(targetParent)) {
    return { allowed: false, reason: "「军事标绘层」仅允许放置军事标绘元素" }
  }

  if (isPlottingChildNode(dragged)) {
    const draggedType = getKitPieceType(dragged)
    if (!targetParent || !isPlottingManagerNode(targetParent)) {
      return { allowed: false, reason: "标绘子元素只能放入对应的标绘管理器" }
    }
    const spec = PLOTTING_MANAGER_CHILD_MAP[getKitPieceType(targetParent)]
    if (!spec || (spec.childType !== draggedType && spec.dataChildType !== draggedType)) {
      return { allowed: false, reason: `该子项（${draggedType}）与目标管理器不匹配` }
    }
    return { allowed: true }
  }

  if (targetParent && isPlottingManagerNode(targetParent)) {
    return { allowed: false, reason: "标绘管理器下仅能放置对应类型的子标绘项" }
  }

  const targetIsPlottingFolder =
    targetParent?.kind === "transformGroup" &&
    (targetParent.props?.folderRole === "plotting" || targetParent.id === "group-plotting")
  if (targetIsPlottingFolder && !isPlottingNode(dragged)) {
    return { allowed: false, reason: "「标绘层」仅容纳标绘组件" }
  }

  return { allowed: true }
}

export function cleanupDanglingFollowMeshRefs<T extends TwinPlottingSceneLike>(
  scene: T,
  removedNodeIds: ReadonlySet<string>,
): T {
  if (!scene.nodes || removedNodeIds.size === 0) return scene
  let changed = false
  const nextNodes = scene.nodes.map((n) => {
    const fm =
      typeof n.props?.["follow-mesh"] === "string"
        ? n.props["follow-mesh"]
        : typeof n.props?.followMeshId === "string"
          ? n.props.followMeshId
          : ""
    if (!fm || !removedNodeIds.has(fm)) return n
    changed = true
    const nextProps = { ...n.props }
    nextProps["follow-mesh"] = ""
    nextProps.followMeshId = ""
    return { ...n, props: nextProps }
  })
  return changed ? { ...scene, nodes: nextNodes } : scene
}

export function getFollowMeshChoices(
  scene: TwinPlottingSceneLike,
  selfNodeId?: string,
): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = []
  for (const n of scene.nodes ?? []) {
    if (n.id === selfNodeId) continue
    if (n.kind === "transformGroup" && n.props?.isBuiltinGroup) continue
    if (
      n.kind === "gltfModel" ||
      n.kind === "primitive" ||
      n.kind === "instancedMesh" ||
      n.kind === "parametricLine" ||
      n.kind === "transformGroup"
    ) {
      if (!isMilitaryPlotLayerNode(n)) {
        out.push({ id: n.id, name: n.name })
      }
    }
  }
  return out
}

export function getVideoFusionReceiverSummary(
  scene: TwinPlottingSceneLike,
  targetNodeIds: readonly string[],
): { validIds: string[]; missingIds: string[]; nonMeshIds: string[] } {
  const nodeMap = new Map((scene.nodes ?? []).map((n) => [n.id, n]))
  const validIds: string[] = []
  const missingIds: string[] = []
  const nonMeshIds: string[] = []
  for (const id of targetNodeIds) {
    const n = nodeMap.get(id)
    if (!n) {
      missingIds.push(id)
      continue
    }
    if (n.kind === "gltfModel" || n.kind === "primitive" || n.kind === "instancedMesh" || n.kind === "terrain") {
      validIds.push(id)
    } else {
      nonMeshIds.push(id)
    }
  }
  return { validIds, missingIds, nonMeshIds }
}

export function comparePlottingOrigin(
  scene: TwinPlottingSceneLike,
  node: TwinSceneNode | undefined,
): { mismatch: boolean; nodeOrigin: number; sceneOrigin: number } {
  const sceneOrigin = scene.sceneSettings?.worldOrigin?.activePresetIndex ?? 0
  const rawNodeOrigin = node?.props?.["origin-current"]
  const nodeOrigin = typeof rawNodeOrigin === "number" && Number.isFinite(rawNodeOrigin) ? rawNodeOrigin : sceneOrigin
  return {
    mismatch: nodeOrigin !== sceneOrigin,
    nodeOrigin,
    sceneOrigin,
  }
}

export function formatPlottingTsv(scene: TwinPlottingSceneLike, managerNodeId: string): string {
  const nodes = scene.nodes ?? []
  const children = nodes.filter(
    (n) =>
      n.parentId === managerNodeId &&
      !isDataPlottingChildNode(n) &&
      getKitPieceType(n) === "marker-v2",
  )
  const manager = nodes.find((n) => n.id === managerNodeId)
  const rows: string[] = ["key\tname\tposition\trotation\tscaling\tfollowMesh"]
  if (children.length > 0) {
    for (const c of children) {
      const k = typeof c.props?.key === "string" && c.props.key ? c.props.key : c.id
      const name = typeof c.props?.["mark-text"] === "string" && c.props["mark-text"] ? c.props["mark-text"] : c.name
      const followMesh = typeof c.props?.["follow-mesh"] === "string" ? c.props["follow-mesh"] : ""
      const worldPos = manager
        ? plottingLocalToWorld((c.position ?? [0, 0, 0]) as TwinVector3, manager)
        : ((c.position ?? [0, 0, 0]) as TwinVector3)
      rows.push(
        `${k}\t${name}\t${worldPos.join(",")}\t${(c.rotationDeg ?? [0, 0, 0]).join(",")}\t${(c.scale ?? [1, 1, 1]).join(",")}\t${followMesh}`,
      )
    }
    return rows.join("\n")
  }
  const items = Array.isArray(manager?.props?.items) ? (manager.props.items as Record<string, unknown>[]) : []
  for (const it of items) {
    const k = typeof it.key === "string" ? it.key : ""
    const name = typeof it.name === "string" ? it.name : ""
    const pos = Array.isArray(it.position) ? it.position.join(",") : "0,0,0"
    rows.push(`${k}\t${name}\t${pos}\t0,0,0\t1,1,1\t`)
  }
  return rows.join("\n")
}

/** Moves an initial point-placed plotting node (`marker`, `heatmap`, `videoFusion`) directly to `worldPos`. */
export function placeInitialPointPlottingNode<T extends TwinPlottingSceneLike>(
  scene: T,
  targetNodeId: string,
  worldPos: TwinVector3,
): T {
  const nodes = scene.nodes ?? []
  const target = nodes.find((n) => n.id === targetNodeId)
  if (!target) return scene
  const isVf = target.kind === "videoFusion"
  const nextPos: TwinVector3 = isVf
    ? [round3(worldPos[0]), round3(worldPos[1] + 4.2), round3(worldPos[2])]
    : [round3(worldPos[0]), round3(worldPos[1]), round3(worldPos[2])]
  const firstChild = nodes.find((n) => n.parentId === target.id && isPlottingChildNode(n))
  const mapped = nodes.map((n) => {
    if (n.id === target.id) {
      const curRot = n.rotationDeg ?? [0, 0, 0]
      const nextRot: TwinVector3 =
        isVf && curRot[0] === 0 && curRot[1] === 0 && curRot[2] === 0
          ? [-38, 0, 0]
          : curRot
      return { ...n, position: nextPos, rotationDeg: nextRot }
    }
    if (firstChild && n.id === firstChild.id) {
      return { ...n, position: [0, 0, 0] as TwinVector3 }
    }
    return n
  })
  return syncPlottingManagerPayloads<T>({ ...scene, nodes: mapped })
}

function updateInitialChildPathPoints<T extends TwinPlottingSceneLike>(
  scene: T,
  managerNodeId: string,
  worldPoints: readonly TwinVector3[],
): T {
  const nodes = scene.nodes ?? []
  const manager = nodes.find((n) => n.id === managerNodeId)
  if (!manager || worldPoints.length === 0) return scene
  const centroid = computePointsCentroid(worldPoints)
  const localPts: TwinVector3[] = worldPoints.map((pt) => [
    round3(pt[0] - centroid[0]),
    round3(pt[1] - centroid[1]),
    round3(pt[2] - centroid[2]),
  ])
  const firstChild = nodes.find((n) => n.parentId === manager.id && isPlottingChildNode(n))
  const kit = getKitPieceType(manager)
  const mapped = nodes.map((n) => {
    if (n.id === manager.id) {
      return {
        ...n,
        position: centroid,
        rotationDeg: [0, 0, 0] as TwinVector3,
      }
    }
    if (firstChild && n.id === firstChild.id) {
      const nextProps: Record<string, unknown> = { ...n.props }
      if (kit === "flyline-manager") {
        nextProps["start-position"] = localPts[0]
        nextProps["end-position"] = localPts[localPts.length - 1]
      } else {
        nextProps.points = localPts
      }
      return {
        ...n,
        position: [0, 0, 0] as TwinVector3,
        rotationDeg: [0, 0, 0] as TwinVector3,
        props: nextProps,
      }
    }
    return n
  })
  return syncPlottingManagerPayloads<T>({ ...scene, nodes: mapped })
}

/**
 * Live-updates the draft plotting node in `scene.nodes` as the user moves the mouse cursor
 * across the 3D viewport, giving real-time 3D ghost placement & rubber-band direction control.
 */
export function applyPlottingAuthoringHoverPreview<T extends TwinPlottingSceneLike>(
  scene: T,
  authoring: PlottingAuthoringState,
  hoverWorldPos: TwinVector3,
): T {
  const pt: TwinVector3 = [
    round3(hoverWorldPos[0]),
    round3(hoverWorldPos[1]),
    round3(hoverWorldPos[2]),
  ]
  if (authoring.placementKind === "point") {
    if (authoring.replaceInitialOnFirstPick) {
      return placeInitialPointPlottingNode(scene, authoring.targetNodeId, pt)
    }
    return scene
  }

  if (authoring.draftPoints.length === 0) {
    return scene
  }

  let previewPts: TwinVector3[] = [...authoring.draftPoints, pt]
  // Synthesize an auxiliary width/area point when 1 anchor + hover exist for 3-point shapes so 3D mesh renders live
  if (previewPts.length === 2 && authoring.minPoints >= 3) {
    const a = previewPts[0]
    const b = previewPts[1]
    const dx = b[0] - a[0]
    const dz = b[2] - a[2]
    const len = Math.hypot(dx, dz)
    if (len > 0.05) {
      const px = (-dz / len) * Math.min(2.2, Math.max(0.6, len * 0.24))
      const pz = (dx / len) * Math.min(2.2, Math.max(0.6, len * 0.24))
      if (authoring.placementKind === "military") {
        previewPts = [
          [round3(a[0] - px), a[1], round3(a[2] - pz)],
          [round3(a[0] + px), a[1], round3(a[2] + pz)],
          b,
        ]
      } else {
        previewPts = [
          a,
          b,
          [round3((a[0] + b[0]) * 0.5 + px), b[1], round3((a[2] + b[2]) * 0.5 + pz)],
        ]
      }
    }
  }

  if (authoring.placementKind === "military") {
    const centroid = computePointsCentroid(previewPts)
    const localPts: TwinVector3[] = previewPts.map((p) => [
      round3(p[0] - centroid[0]),
      round3(p[1] - centroid[1]),
      round3(p[2] - centroid[2]),
    ])
    const nextNodes = (scene.nodes ?? []).map((n) =>
      n.id === authoring.targetNodeId
        ? {
            ...n,
            position: centroid,
            rotationDeg: [0, 0, 0] as TwinVector3,
            props: {
              ...n.props,
              points: localPts,
              "control-points": localPts,
            },
          }
        : n,
    )
    return { ...scene, nodes: nextNodes }
  }

  if (authoring.replaceInitialOnFirstPick) {
    return updateInitialChildPathPoints(scene, authoring.targetNodeId, previewPts)
  }
  return scene
}

export function validateAndCommitPlottingAuthoring<T extends TwinPlottingSceneLike>(
  scene: T,
  authoring: PlottingAuthoringState,
  newId: () => string,
): { ok: true; nextScene: T; message: string } | { ok: false; error: string } {
  if (authoring.draftPoints.length < authoring.minPoints) {
    return {
      ok: false,
      error: `至少需要 ${authoring.minPoints} 个绘制点（当前 ${authoring.draftPoints.length} 个）`,
    }
  }
  if (authoring.draftPoints.length > authoring.maxPoints) {
    return {
      ok: false,
      error: `最多允许 ${authoring.maxPoints} 个控制点（当前 ${authoring.draftPoints.length} 个）`,
    }
  }

  const target = (scene.nodes ?? []).find((n) => n.id === authoring.targetNodeId)
  if (!target) return { ok: false, error: "找不到正在编辑的标绘目标节点" }

  if (authoring.placementKind === "military") {
    const centroid = computePointsCentroid(authoring.draftPoints)
    const localPts: TwinVector3[] = authoring.draftPoints.map((p) => [
      round3(p[0] - centroid[0]),
      round3(p[1] - centroid[1]),
      round3(p[2] - centroid[2]),
    ])
    const nextNodes = (scene.nodes ?? []).map((n) =>
      n.id === target.id
        ? {
            ...n,
            position: centroid,
            rotationDeg: [0, 0, 0] as TwinVector3,
            props: {
              ...n.props,
              points: localPts,
              "control-points": localPts,
            },
          }
        : n,
    )
    return {
      ok: true,
      nextScene: { ...scene, nodes: nextNodes },
      message: `完成「${target.name}」${authoring.draftPoints.length}点绘制`,
    }
  }

  if (authoring.placementKind === "point") {
    if (authoring.replaceInitialOnFirstPick && authoring.draftPoints.length >= 1) {
      let nextDoc = placeInitialPointPlottingNode(scene, target.id, authoring.draftPoints[0])
      for (const pt of authoring.draftPoints.slice(1)) {
        nextDoc = addPlottingChildInstance(nextDoc, target.id, newId, pt).nextScene
      }
      return {
        ok: true,
        nextScene: nextDoc,
        message: `已在「${target.name}」放置点位`,
      }
    }
    let nextDoc = scene
    for (const pt of authoring.draftPoints) {
      nextDoc = addPlottingChildInstance(nextDoc, target.id, newId, pt).nextScene
    }
    return {
      ok: true,
      nextScene: nextDoc,
      message: `已在「${target.name}」添加 ${authoring.draftPoints.length} 个点位`,
    }
  }

  if (authoring.replaceInitialOnFirstPick) {
    const updated = updateInitialChildPathPoints(scene, target.id, authoring.draftPoints)
    return {
      ok: true,
      nextScene: updated,
      message: `已完成「${target.name}」${authoring.draftPoints.length}点方向与路径绘制`,
    }
  }

  const added = addPlottingChildInstance(scene, target.id, newId, authoring.draftPoints)
  return {
    ok: true,
    nextScene: added.nextScene,
    message: `已完成「${target.name}」${authoring.draftPoints.length}点路径创建`,
  }
}

function resolveEditablePlottingCarrier(
  nodes: readonly TwinSceneNode[],
  nodeId: string,
): { manager: TwinSceneNode; child?: TwinSceneNode } | null {
  const sel = nodes.find((n) => n.id === nodeId)
  if (!sel) return null
  if (isPlottingChildNode(sel) && sel.parentId) {
    const parent = nodes.find((n) => n.id === sel.parentId)
    if (parent) return { manager: parent, child: sel }
  }
  if (isPlottingManagerNode(sel)) {
    const children = nodes.filter((n) => n.parentId === sel.id && isPlottingChildNode(n))
    const primary = children.find((c) => c.visible !== false) ?? children[0]
    return { manager: sel, child: primary }
  }
  if (isMilitaryPlotSymbolNode(sel) || sel.kind === "videoFusion") {
    return { manager: sel }
  }
  return null
}

/**
 * Returns world-space interactive control handles (start/end direction anchors, path/polygon/military
 * vertices, or video-fusion projection aim target) for the selected plotting node.
 */
export function getPlottingControlHandles(
  scene: TwinPlottingSceneLike,
  selectedNodeId: string | undefined,
): { handles: PlottingControlHandle[]; closed: boolean; nodeId: string } | null {
  if (!selectedNodeId) return null
  const nodes = scene.nodes ?? []
  const resolved = resolveEditablePlottingCarrier(nodes, selectedNodeId)
  if (!resolved) return null
  const { manager, child } = resolved
  const kit = getKitPieceType(manager)

  if (isMilitaryPlotSymbolNode(manager)) {
    const pts = Array.isArray(manager.props?.points)
      ? (manager.props.points as TwinVector3[])
      : []
    if (pts.length < 2) return null
    const sym = getKitPieceType(manager)
    const closed = sym === "military-close-curve" || sym === "military-gathering-place"
    const handles: PlottingControlHandle[] = pts.map((localPt, idx) => {
      const isLast = idx === pts.length - 1
      const role: PlottingControlHandle["role"] =
        !closed && idx === 0 ? "start" : !closed && isLast ? "end" : "vertex"
      const label = !closed && isLast ? "方向" : `P${idx + 1}`
      return {
        index: idx,
        role,
        label,
        worldPos: plottingLocalToWorld(localPt, manager),
      }
    })
    return { handles, closed, nodeId: manager.id }
  }

  if (kit === "flyline-manager" || manager.kind === "flyline") {
    const targetChild = child
    const cPos = targetChild?.position ?? [0, 0, 0]
    let startLocal: TwinVector3 | undefined
    let endLocal: TwinVector3 | undefined
    if (targetChild) {
      const s = Array.isArray(targetChild.props?.["start-position"])
        ? (targetChild.props["start-position"] as TwinVector3)
        : undefined
      const e = Array.isArray(targetChild.props?.["end-position"])
        ? (targetChild.props["end-position"] as TwinVector3)
        : undefined
      if (s && e) {
        startLocal = [s[0] + cPos[0], s[1] + cPos[1], s[2] + cPos[2]]
        endLocal = [e[0] + cPos[0], e[1] + cPos[1], e[2] + cPos[2]]
      }
    }
    if (!startLocal || !endLocal) {
      const firstPair = Array.isArray(manager.props?.pairs)
        ? (manager.props.pairs[0] as Record<string, unknown> | undefined)
        : undefined
      if (Array.isArray(firstPair?.start) && Array.isArray(firstPair?.end)) {
        startLocal = firstPair.start as TwinVector3
        endLocal = firstPair.end as TwinVector3
      }
    }
    if (!startLocal || !endLocal) return null
    return {
      nodeId: targetChild?.id ?? manager.id,
      closed: false,
      handles: [
        { index: 0, role: "start", label: "起点", worldPos: plottingLocalToWorld(startLocal, manager) },
        { index: 1, role: "end", label: "终点", worldPos: plottingLocalToWorld(endLocal, manager) },
      ],
    }
  }

  if (
    kit === "fence-manager" ||
    kit === "electronic-fence-manager" ||
    kit === "tube-marker-manager" ||
    kit === "light-trail-manager" ||
    kit === "polygon-manager" ||
    manager.kind === "fence" ||
    manager.kind === "pipeline" ||
    manager.kind === "streamer" ||
    manager.kind === "polygon"
  ) {
    const rawPts = Array.isArray(child?.props?.points)
      ? (child!.props!.points as TwinVector3[])
      : Array.isArray(manager.props?.points)
        ? (manager.props.points as TwinVector3[])
        : []
    if (rawPts.length < 2) return null
    const cPos = child?.position ?? [0, 0, 0]
    const closed =
      manager.kind === "polygon" ||
      (manager.kind === "fence" && (child?.props?.close ?? manager.props?.closed) !== false)
    const handles: PlottingControlHandle[] = rawPts.map((pt, idx) => {
      const local: TwinVector3 = [pt[0] + cPos[0], pt[1] + cPos[1], pt[2] + cPos[2]]
      const isLast = idx === rawPts.length - 1
      const role: PlottingControlHandle["role"] =
        !closed && idx === 0 ? "start" : !closed && isLast ? "end" : "vertex"
      return {
        index: idx,
        role,
        label: !closed && idx === 0 ? "起点" : !closed && isLast ? "终点" : `P${idx + 1}`,
        worldPos: plottingLocalToWorld(local, manager),
      }
    })
    return { handles, closed, nodeId: child?.id ?? manager.id }
  }

  if (manager.kind === "videoFusion" || kit === "fusion-manager-v2") {
    const dist = typeof manager.props?.far === "number" ? Math.min(12, Math.max(3, manager.props.far * 0.72)) : 8
    const aimWorld = plottingLocalToWorld([0, 0, -dist], manager)
    return {
      nodeId: manager.id,
      closed: false,
      handles: [
        {
          index: 0,
          role: "aim",
          label: "投射方向",
          worldPos: [aimWorld[0], Math.max(0, aimWorld[1]), aimWorld[2]],
        },
      ],
    }
  }

  return null
}

/** Updates a single control-point / endpoint / aim target handle in world coordinates. */
export function updatePlottingControlHandleWorld<T extends TwinPlottingSceneLike>(
  scene: T,
  selectedNodeId: string,
  handleIndex: number,
  nextWorldPos: TwinVector3,
): T {
  const nodes = scene.nodes ?? []
  const resolved = resolveEditablePlottingCarrier(nodes, selectedNodeId)
  if (!resolved) return scene
  const { manager, child } = resolved
  const kit = getKitPieceType(manager)
  const cleanWorld: TwinVector3 = [
    round3(nextWorldPos[0]),
    round3(nextWorldPos[1]),
    round3(nextWorldPos[2]),
  ]

  if (manager.kind === "videoFusion" || kit === "fusion-manager-v2") {
    const pos = manager.position ?? [0, 3.2, 0]
    const dx = cleanWorld[0] - pos[0]
    const dy = cleanWorld[1] - pos[1]
    const dz = cleanWorld[2] - pos[2]
    const horiz = Math.hypot(dx, dz)
    if (horiz < 0.05 && Math.abs(dy) < 0.05) return scene
    // Local forward is -Z; YXZ Euler yaw = atan2(-dx, -dz), pitch = atan2(dy, horiz)
    const yawDeg = Number(((Math.atan2(-dx, -dz) * 180) / Math.PI).toFixed(1))
    const rawPitchDeg = (Math.atan2(dy, Math.max(0.1, horiz)) * 180) / Math.PI
    const pitchDeg = Number(Math.min(-18, rawPitchDeg).toFixed(1))
    const nearVal = typeof manager.props?.near === "number" ? manager.props.near : 0.6
    const nextFar = Number(Math.max(3.5, Math.min(13.5, Math.hypot(horiz, dy) * 1.25)).toFixed(2))
    const nextNodes = nodes.map((n) => {
      if (n.id === manager.id) {
        return {
          ...n,
          rotationDeg: [pitchDeg, yawDeg, 0] as TwinVector3,
          props: {
            ...n.props,
            far: nextFar,
            zDistance: [nearVal, nextFar],
            "z-distance": [nearVal, nextFar],
          },
        }
      }
      if (child && n.id === child.id) {
        return {
          ...n,
          props: {
            ...n.props,
            "z-distance": [nearVal, nextFar],
          },
        }
      }
      return n
    })
    return syncPlottingManagerPayloads<T>({ ...scene, nodes: nextNodes })
  }

  const localPt = plottingWorldToLocal(cleanWorld, manager)

  if (isMilitaryPlotSymbolNode(manager)) {
    const pts = Array.isArray(manager.props?.points)
      ? [...(manager.props.points as TwinVector3[])]
      : []
    if (handleIndex < 0 || handleIndex >= pts.length) return scene
    pts[handleIndex] = localPt
    const nextNodes = nodes.map((n) =>
      n.id === manager.id
        ? {
            ...n,
            props: {
              ...n.props,
              points: pts,
              "control-points": pts,
            },
          }
        : n,
    )
    return { ...scene, nodes: nextNodes }
  }

  if (kit === "flyline-manager" || manager.kind === "flyline") {
    if (child) {
      const cPos = child.position ?? [0, 0, 0]
      const rel: TwinVector3 = [
        round3(localPt[0] - cPos[0]),
        round3(localPt[1] - cPos[1]),
        round3(localPt[2] - cPos[2]),
      ]
      const propKey = handleIndex === 0 ? "start-position" : "end-position"
      const nextNodes = nodes.map((n) =>
        n.id === child.id ? { ...n, props: { ...n.props, [propKey]: rel } } : n,
      )
      return syncPlottingManagerPayloads<T>({ ...scene, nodes: nextNodes })
    }
    const pairs = Array.isArray(manager.props?.pairs)
      ? [...(manager.props.pairs as Record<string, unknown>[])]
      : []
    if (pairs.length === 0) return scene
    pairs[0] = {
      ...pairs[0],
      [handleIndex === 0 ? "start" : "end"]: localPt,
    }
    const nextNodes = nodes.map((n) =>
      n.id === manager.id ? { ...n, props: { ...n.props, pairs } } : n,
    )
    return { ...scene, nodes: nextNodes }
  }

  if (child && Array.isArray(child.props?.points)) {
    const pts = [...(child.props.points as TwinVector3[])]
    if (handleIndex < 0 || handleIndex >= pts.length) return scene
    const cPos = child.position ?? [0, 0, 0]
    pts[handleIndex] = [
      round3(localPt[0] - cPos[0]),
      round3(localPt[1] - cPos[1]),
      round3(localPt[2] - cPos[2]),
    ]
    const nextNodes = nodes.map((n) =>
      n.id === child.id ? { ...n, props: { ...n.props, points: pts } } : n,
    )
    return syncPlottingManagerPayloads<T>({ ...scene, nodes: nextNodes })
  }

  if (Array.isArray(manager.props?.points)) {
    const pts = [...(manager.props.points as TwinVector3[])]
    if (handleIndex < 0 || handleIndex >= pts.length) return scene
    pts[handleIndex] = localPt
    const nextNodes = nodes.map((n) =>
      n.id === manager.id ? { ...n, props: { ...n.props, points: pts } } : n,
    )
    return { ...scene, nodes: nextNodes }
  }

  return scene
}

/** Inserts a new vertex after `afterIndex` when dragging a virtual midpoint handle on paths/polygons/arrows. */
export function insertPlottingMidpointHandleWorld<T extends TwinPlottingSceneLike>(
  scene: T,
  selectedNodeId: string,
  afterIndex: number,
  worldPos: TwinVector3,
): { nextScene: T; insertedIndex: number } | null {
  const nodes = scene.nodes ?? []
  const resolved = resolveEditablePlottingCarrier(nodes, selectedNodeId)
  if (!resolved) return null
  const { manager, child } = resolved
  const kit = getKitPieceType(manager)
  if (kit === "flyline-manager" || manager.kind === "flyline" || manager.kind === "videoFusion") {
    return null
  }
  if (isMilitaryPlotSymbolNode(manager)) {
    const spec = MILITARY_PLOT_SPECS[kit]
    const pts = Array.isArray(manager.props?.points)
      ? [...(manager.props.points as TwinVector3[])]
      : []
    if (spec && pts.length >= spec.maxPoints) return null
    const localPt = plottingWorldToLocal(worldPos, manager)
    const insertAt = Math.min(pts.length, Math.max(1, afterIndex + 1))
    pts.splice(insertAt, 0, localPt)
    const nextNodes = nodes.map((n) =>
      n.id === manager.id
        ? { ...n, props: { ...n.props, points: pts, "control-points": pts } }
        : n,
    )
    return { nextScene: { ...scene, nodes: nextNodes }, insertedIndex: insertAt }
  }
  const localPt = plottingWorldToLocal(worldPos, manager)
  if (child && Array.isArray(child.props?.points)) {
    const pts = [...(child.props.points as TwinVector3[])]
    const cPos = child.position ?? [0, 0, 0]
    const rel: TwinVector3 = [
      round3(localPt[0] - cPos[0]),
      round3(localPt[1] - cPos[1]),
      round3(localPt[2] - cPos[2]),
    ]
    const insertAt = Math.min(pts.length, Math.max(1, afterIndex + 1))
    pts.splice(insertAt, 0, rel)
    const nextNodes = nodes.map((n) =>
      n.id === child.id ? { ...n, props: { ...n.props, points: pts } } : n,
    )
    return {
      nextScene: syncPlottingManagerPayloads<T>({ ...scene, nodes: nextNodes }),
      insertedIndex: insertAt,
    }
  }
  return null
}

export type PlottingGizmoMode = "translate" | "rotate" | "scale"

/**
 * Resolves allowed 3D viewport transform gizmo modes for plotting nodes so users can drag,
 * orient/rotate direction, and scale every interactive plotting element directly in the canvas:
 * - Data-locked children (`data-fusion-v2` -> `["rotate"]`, `data-marker-v2` -> `["rotate", "scale"]`,
 *   `data-tube-marker` -> `["translate", "rotate"]`) enforce data-bound coordinate locks.
 * - Non-movable layer containers (`military-plot-layer`, `group-plotting`) return `[]`.
 * - All user-editable plotting managers, child items, heatmaps, video-fusion projectors, and
 *   military symbols allow `["translate", "rotate", "scale"]`.
 * Returns `null` for non-plotting nodes.
 */
export function getAllowedPlottingGizmoModes(
  node: Pick<TwinSceneNode, "kind" | "props"> | undefined,
): readonly PlottingGizmoMode[] | null {
  if (!node || !isPlottingNode({ id: "", name: "", kind: node.kind, props: node.props })) return null
  const kit = getKitPieceType(node)
  if (
    kit === "military-plot-layer" ||
    (node.kind === "transformGroup" &&
      (node.props?.folderRole === "plotting" || node.props?.isBuiltinGroup === true))
  ) {
    return []
  }
  if (kit === "data-fusion-v2") {
    return ["rotate"]
  }
  if (kit === "data-marker-v2") {
    return ["rotate", "scale"]
  }
  if (kit === "data-tube-marker") {
    return ["translate", "rotate"]
  }
  return ["translate", "rotate", "scale"]
}
