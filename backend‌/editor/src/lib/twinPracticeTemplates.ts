/**
 * Pure-TypeScript ShanHaiBi WhaleTwin Practice Templates & ZaoXingJia Origin Utilities.
 *
 * Implements official manual tutorials:
 * - `hfssm3voeos4euyq` (`【实战】如何设置楼层分层动画？`):
 *   `楼栋 > 楼层 > 楼层物体` hierarchy (`一幢 > 一幢 F1..Fn`), `layerAnimation` (`垂直抬起` vs `抽屉拉出`),
 *   expand/collapse distance & speed.
 * - `kaxr3tebzpomrv9n` (`【实战】如何制作2D和3D电梯动画，并设置电梯状态？`):
 *   Exact per-floor Y interpolation `(topY - bottomY) / (floorCount - 1)`, separate passenger (`#a855f7` 紫色客梯)
 *   & freight (`#22c55e` 绿色货梯) elevator cabs, 2-vertex parametric solid guide lines (`实线`) whose second
 *   vertex tracks cab Y with `{:data}` while locking X/Z with `{:value}`, and live status markers (`上行`/`下行`/`停止`).
 * - `fvyai4hvlgul` (`造形家模型导入`):
 *   `经度,纬度[,海拔]` ENU origin coordinate parser & `worldOrigin` patcher.
 *
 * ZERO React, DOM, or `src/kits/data/*.json` imports (100% publish-bundle safe).
 */

import { newControl } from "@/controls/catalog"
import type { EditableLayer } from "@/lib/editorTypes"
import {
  createDefaultTwinSceneSettings,
  type TwinMaterialDef,
  type TwinSceneDocumentFields,
  type TwinSceneNode,
  type TwinVector3,
} from "@/lib/twinSceneTypes"

export type FloorLayerAnimationStyle = "lift" | "drawer"
export type ElevatorRunStatus = "up" | "down" | "stopped"
export type ElevatorCabKind = "passenger" | "freight"

export type ElevatorFloorStop = {
  floor: number
  label: string
  y: number
}

export type ZaoXingJiaOriginCoord = {
  lon: number
  lat: number
  alt?: number
}

/**
 * Parse a coordinate string copied from ZaoXingJia (`复制原始坐标` -> `"120.1551, 30.2741"`
 * or `复制海拔偏移坐标` -> `"120.1551, 30.2741, 18.5"`).
 */
export function parseZaoXingJiaOriginCoord(raw: string | undefined | null): ZaoXingJiaOriginCoord | null {
  if (typeof raw !== "string") return null
  const cleaned = raw
    .trim()
    .replace(/^[([{]+|[)\]}]+$/g, "")
    .replace(/[，；;|\s]+/g, ",")
  if (!cleaned) return null
  const parts = cleaned
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return null
  }
  const lon = parts[0]!
  const lat = parts[1]!
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) {
    return null
  }
  const alt = parts.length >= 3 && Number.isFinite(parts[2]) ? parts[2]! : undefined
  return alt !== undefined ? { lon, lat, alt } : { lon, lat }
}

/**
 * Apply a parsed ZaoXingJia origin coordinate onto `TwinSceneDocumentFields.sceneSettings.worldOrigin`
 * and its active preset entry (`位置1`).
 */
export function applyZaoXingJiaOriginToScene<T extends TwinSceneDocumentFields>(
  scene: T,
  coord: ZaoXingJiaOriginCoord,
): T {
  const prevSettings = scene.sceneSettings ?? createDefaultTwinSceneSettings()
  const prevOrigin = prevSettings.worldOrigin ?? {
    adaptive: false,
    lon: 120.1551,
    lat: 30.2741,
    alt: 0,
    activePresetIndex: 0,
    presets: [{ name: "位置1", lon: 120.1551, lat: 30.2741, alt: 0 }],
  }
  const nextAlt = coord.alt ?? prevOrigin.alt ?? 0
  const activeIdx = Math.max(0, prevOrigin.activePresetIndex ?? 0)
  const basePresets =
    prevOrigin.presets && prevOrigin.presets.length > 0
      ? [...prevOrigin.presets]
      : [{ name: "位置1", lon: coord.lon, lat: coord.lat, alt: nextAlt }]
  if (activeIdx < basePresets.length) {
    basePresets[activeIdx] = {
      ...basePresets[activeIdx]!,
      lon: coord.lon,
      lat: coord.lat,
      alt: nextAlt,
    }
  } else {
    basePresets.push({ name: `位置${basePresets.length + 1}`, lon: coord.lon, lat: coord.lat, alt: nextAlt })
  }
  return {
    ...scene,
    sceneSettings: {
      ...prevSettings,
      worldOrigin: {
        ...prevOrigin,
        lon: coord.lon,
        lat: coord.lat,
        alt: nextAlt,
        presets: basePresets,
      },
    },
  }
}

/**
 * Compute uniform per-floor Y stops per official manual `kaxr3tebzpomrv9n` Section 1.4:
 * e.g. 2D board `bottomY = 1663` (01F), `topY = 868` (16F), `step = (868 - 1663) / 15 = -53`;
 * or 3D world `bottomY = 0.7` (01F), `topY = 10.3` (04F), `step = 3.2`.
 */
export function computeElevatorFloorStops(params: {
  bottomY: number
  topY: number
  floorCount: number
}): ElevatorFloorStop[] {
  const count = Math.max(2, Math.min(64, Math.round(params.floorCount || 4)))
  const step = (params.topY - params.bottomY) / (count - 1)
  const stops: ElevatorFloorStop[] = []
  for (let i = 0; i < count; i += 1) {
    const floor = i + 1
    const label = `${String(floor).padStart(2, "0")}F`
    const y = Number((params.bottomY + step * i).toFixed(3))
    stops.push({ floor, label, y })
  }
  return stops
}

/**
 * Resolve official ShanHaiBi elevator color & status badge metadata (`kaxr3tebzpomrv9n` Sections 1.2 & 3.2).
 * - Passenger elevator (`客梯`): Purple `#a855f7`
 * - Freight elevator (`货梯`): Green `#22c55e`
 */
export function resolveElevatorStatusMeta(
  status: ElevatorRunStatus,
  cabKind: ElevatorCabKind = "passenger",
): {
  cabLabel: string
  cabColorHex: string
  statusLabel: string
  statusSymbol: string
  statusColorHex: string
  microFormula3d: string
  microFormula2d: string
} {
  const cabLabel = cabKind === "freight" ? "货梯" : "客梯"
  const cabColorHex = cabKind === "freight" ? "#22c55e" : "#a855f7"
  const statusMap: Record<
    ElevatorRunStatus,
    { label: string; symbol: string; color: string }
  > = {
    up: { label: "上行", symbol: "▲", color: "#38bdf8" },
    down: { label: "下行", symbol: "▼", color: "#f59e0b" },
    stopped: { label: "停止", symbol: "■", color: "#94a3b8" },
  }
  const hit = statusMap[status] ?? statusMap.stopped
  return {
    cabLabel,
    cabColorHex,
    statusLabel: hit.label,
    statusSymbol: hit.symbol,
    statusColorHex: hit.color,
    microFormula3d: "[{:value}, {:data}, {:value}]",
    microFormula2d: "[{:value}, {:data}]",
  }
}

export const PRACTICE_BUILDING_ROOT_ID = "practice-bldg-1"
export const PRACTICE_LAYER_ANIM_ID = "practice-bldg-1-layer-anim"
export const PRACTICE_PASSENGER_CAB_ID = "practice-elev-passenger-cab"
export const PRACTICE_PASSENGER_LINE_ID = "practice-elev-passenger-line"
export const PRACTICE_PASSENGER_MARKER_ID = "practice-elev-passenger-status"
export const PRACTICE_FREIGHT_CAB_ID = "practice-elev-freight-cab"
export const PRACTICE_FREIGHT_LINE_ID = "practice-elev-freight-line"
export const PRACTICE_FREIGHT_MARKER_ID = "practice-elev-freight-status"

export function hasPracticeBuildingElevatorTemplate(
  nodes: readonly TwinSceneNode[] | undefined | null,
): boolean {
  if (!Array.isArray(nodes)) return false
  return nodes.some(
    (n) => n.id === PRACTICE_BUILDING_ROOT_ID || n.id === PRACTICE_PASSENGER_CAB_ID,
  )
}

/**
 * Inject or refresh the official ShanHaiBi `楼层分层动画 + 3D双电梯状态联动` practice template
 * into a 3D `TwinSceneDocumentFields`.
 */
export function injectBuildingFloorAndElevatorTemplate<T extends TwinSceneDocumentFields>(
  scene: T,
  options?: {
    floorCount?: number
    animationStyle?: FloorLayerAnimationStyle
    expanded?: boolean
    activeFloor?: number
    passengerStatus?: ElevatorRunStatus
    freightFloor?: number
    freightStatus?: ElevatorRunStatus
  },
): T {
  const floorCount = Math.max(3, Math.min(8, Math.round(options?.floorCount ?? 4)))
  const animationStyle: FloorLayerAnimationStyle = options?.animationStyle ?? "lift"
  const expanded = options?.expanded ?? false
  const floorPitch = 2.8
  const expandGap = 2.2
  const drawerOffset = 4.2

  const stops = computeElevatorFloorStops({
    bottomY: 0.9,
    topY: 0.9 + (floorCount - 1) * floorPitch,
    floorCount,
  })
  const topShaftY = Number((floorCount * floorPitch + 1.4).toFixed(2))

  const clampFloor = (f: number | undefined, fallback: number) =>
    Math.max(1, Math.min(floorCount, Math.round(f ?? fallback)))

  const pFloor = clampFloor(options?.activeFloor, 2)
  const fFloor = clampFloor(options?.freightFloor, Math.min(floorCount, 3))
  const pStop = stops[pFloor - 1]!
  const fStop = stops[fFloor - 1]!
  const pMeta = resolveElevatorStatusMeta(options?.passengerStatus ?? "up", "passenger")
  const fMeta = resolveElevatorStatusMeta(options?.freightStatus ?? "stopped", "freight")

  // Ensure PBR materials for glass floors, passenger cab (#a855f7), and freight cab (#22c55e)
  const existingMats = [...(scene.materials ?? [])]
  const ensureMat = (mat: TwinMaterialDef) => {
    const idx = existingMats.findIndex((m) => m.id === mat.id)
    if (idx >= 0) existingMats[idx] = mat
    else existingMats.push(mat)
  }
  ensureMat({
    id: "mat-practice-glass-floor",
    name: "楼层玻璃幕墙材质",
    kind: "pbr",
    pbr: {
      albedoColor: "#38bdf8",
      alpha: 0.42,
      metallic: 0.15,
      roughness: 0.14,
      backfaceCulling: false,
    },
  })
  ensureMat({
    id: "mat-practice-elev-passenger",
    name: "客梯轿厢紫色材质",
    kind: "pbr",
    pbr: {
      albedoColor: pMeta.cabColorHex,
      alpha: 0.92,
      metallic: 0.35,
      roughness: 0.25,
      emissiveColor: pMeta.cabColorHex,
      emissiveIntensity: 0.35,
    },
  })
  ensureMat({
    id: "mat-practice-elev-freight",
    name: "货梯轿厢绿色材质",
    kind: "pbr",
    pbr: {
      albedoColor: fMeta.cabColorHex,
      alpha: 0.92,
      metallic: 0.35,
      roughness: 0.28,
      emissiveColor: fMeta.cabColorHex,
      emissiveIntensity: 0.3,
    },
  })

  // Remove any older practice nodes so re-injection is idempotent
  const practicePrefixIds = new Set<string>([
    PRACTICE_BUILDING_ROOT_ID,
    PRACTICE_LAYER_ANIM_ID,
    PRACTICE_PASSENGER_CAB_ID,
    PRACTICE_PASSENGER_LINE_ID,
    PRACTICE_PASSENGER_MARKER_ID,
    PRACTICE_FREIGHT_CAB_ID,
    PRACTICE_FREIGHT_LINE_ID,
    PRACTICE_FREIGHT_MARKER_ID,
  ])
  const baseNodes = (scene.nodes ?? []).filter(
    (n) =>
      !practicePrefixIds.has(n.id) &&
      !n.id.startsWith("practice-bldg-1-f") &&
      n.parentId !== PRACTICE_BUILDING_ROOT_ID,
  )

  const buildingRoot: TwinSceneNode = {
    id: PRACTICE_BUILDING_ROOT_ID,
    name: "一幢",
    kind: "transformGroup",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      practiceTemplate: "building-floor-elevator",
      floorCount,
      animationStyle,
      expanded,
    },
  }

  const floorIds: string[] = []
  const floorNodes: TwinSceneNode[] = []
  for (let i = 0; i < floorCount; i += 1) {
    const floorNum = i + 1
    const floorId = `practice-bldg-1-f${floorNum}`
    floorIds.push(floorId)
    const baseY = Number((0.9 + i * floorPitch).toFixed(2))
    const animY =
      expanded && animationStyle === "lift"
        ? Number((baseY + i * expandGap).toFixed(2))
        : baseY
    const animZ =
      expanded && animationStyle === "drawer" && floorNum === pFloor
        ? drawerOffset
        : 0
    floorNodes.push({
      id: floorId,
      name: `一幢 F${floorNum}`,
      parentId: PRACTICE_BUILDING_ROOT_ID,
      kind: "primitive",
      visible: true,
      selectable: true,
      highlightOnPick: true,
      castShadows: true,
      receiveShadows: true,
      materialId: "mat-practice-glass-floor",
      opacity: 0.55,
      position: [0, animY, animZ],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        shape: "box",
        width: 8.4,
        height: 2.3,
        depth: 6.4,
        floorIndex: floorNum,
        basePosition: [0, baseY, 0],
      },
    })
  }

  const layerAnimNode: TwinSceneNode = {
    id: PRACTICE_LAYER_ANIM_ID,
    name: "一幢分层动画",
    parentId: PRACTICE_BUILDING_ROOT_ID,
    kind: "layerAnimation",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      enable: true,
      allowClick: true,
      "allow-click": true,
      clickTrigger: true,
      "click-trigger": true,
      clickAnimEnabled: true,
      "click-anim-enabled": true,
      targetBuildingId: PRACTICE_BUILDING_ROOT_ID,
      "target-building": PRACTICE_BUILDING_ROOT_ID,
      targetGroupId: PRACTICE_BUILDING_ROOT_ID,
      floorBindings: floorIds,
      layerBindings: floorIds,
      boundFloorIds: floorIds,
      selectMode: animationStyle === "drawer" ? "drawerPull" : "verticalLift",
      animationType: animationStyle,
      expandSpeed: 1.4,
      collapseSpeed: 1.6,
      expandDistance: expandGap,
      layerDistance: expandGap,
      selectDistance: expandGap,
      pullDistanceXz: [0, drawerOffset],
      "pull-distance-xz": [0, drawerOffset],
      drawerDistance: drawerOffset,
      initialExpand: animationStyle === "lift" ? expanded : false,
      "initial-expand": animationStyle === "lift" ? expanded : false,
      expanded: animationStyle === "lift" ? expanded : false,
      previewFloorIndex: expanded && animationStyle === "drawer" ? pFloor - 1 : -1,
    },
  }

  const passengerX = -2.4
  const freightX = 2.4
  const shaftZ = 3.35

  const passengerCab: TwinSceneNode = {
    id: PRACTICE_PASSENGER_CAB_ID,
    name: "1号客梯箱",
    kind: "primitive",
    visible: true,
    selectable: true,
    highlightOnPick: true,
    castShadows: true,
    materialId: "mat-practice-elev-passenger",
    position: [passengerX, pStop.y, shaftZ],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      shape: "box",
      width: 1.35,
      height: 1.7,
      depth: 1.25,
      elevatorKind: "passenger",
      currentFloor: pStop.floor,
      currentFloorLabel: pStop.label,
      elevatorStatus: options?.passengerStatus ?? "up",
      tweenEnabled: true,
      microFormula: pMeta.microFormula3d,
      floorStops: stops,
    },
  }

  // Official manual `kaxr3tebzpomrv9n` Section 2.3: 2-vertex solid decorative cable (`实线`)
  const passengerLine: TwinSceneNode = {
    id: PRACTICE_PASSENGER_LINE_ID,
    name: "1号客梯装饰实线",
    kind: "streamer",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      kitPieceType: "solid-line",
      color: pMeta.cabColorHex,
      width: 0.08,
      points: [
        [passengerX, topShaftY, shaftZ],
        [passengerX, Number((pStop.y + 0.85).toFixed(3)), shaftZ],
      ] as TwinVector3[],
      tweenEnabled: true,
      followCabId: PRACTICE_PASSENGER_CAB_ID,
      vertex2MicroFormula: "[{:value}, {:data}+0.85, {:value}]",
    },
  }

  const passengerMarker: TwinSceneNode = {
    id: PRACTICE_PASSENGER_MARKER_ID,
    name: `1号客梯 ${pStop.label} ${pMeta.statusSymbol}${pMeta.statusLabel}`,
    kind: "marker",
    visible: true,
    selectable: true,
    position: [passengerX, Number((pStop.y + 1.45).toFixed(3)), shaftZ],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      label: `客梯 ${pStop.label} · ${pMeta.statusSymbol}${pMeta.statusLabel}`,
      color: pMeta.statusColorHex,
      elevatorStatus: options?.passengerStatus ?? "up",
      currentFloor: pStop.floor,
    },
  }

  const freightCab: TwinSceneNode = {
    id: PRACTICE_FREIGHT_CAB_ID,
    name: "2号货梯箱",
    kind: "primitive",
    visible: true,
    selectable: true,
    highlightOnPick: true,
    castShadows: true,
    materialId: "mat-practice-elev-freight",
    position: [freightX, fStop.y, shaftZ],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      shape: "box",
      width: 1.55,
      height: 1.8,
      depth: 1.35,
      elevatorKind: "freight",
      currentFloor: fStop.floor,
      currentFloorLabel: fStop.label,
      elevatorStatus: options?.freightStatus ?? "stopped",
      tweenEnabled: true,
      microFormula: fMeta.microFormula3d,
      floorStops: stops,
    },
  }

  const freightLine: TwinSceneNode = {
    id: PRACTICE_FREIGHT_LINE_ID,
    name: "2号货梯装饰实线",
    kind: "streamer",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      kitPieceType: "solid-line",
      color: fMeta.cabColorHex,
      width: 0.08,
      points: [
        [freightX, topShaftY, shaftZ],
        [freightX, Number((fStop.y + 0.9).toFixed(3)), shaftZ],
      ] as TwinVector3[],
      tweenEnabled: true,
      followCabId: PRACTICE_FREIGHT_CAB_ID,
      vertex2MicroFormula: "[{:value}, {:data}+0.9, {:value}]",
    },
  }

  const freightMarker: TwinSceneNode = {
    id: PRACTICE_FREIGHT_MARKER_ID,
    name: `2号货梯 ${fStop.label} ${fMeta.statusSymbol}${fMeta.statusLabel}`,
    kind: "marker",
    visible: true,
    selectable: true,
    position: [freightX, Number((fStop.y + 1.5).toFixed(3)), shaftZ],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      label: `货梯 ${fStop.label} · ${fMeta.statusSymbol}${fMeta.statusLabel}`,
      color: fMeta.statusColorHex,
      elevatorStatus: options?.freightStatus ?? "stopped",
      currentFloor: fStop.floor,
    },
  }

  return {
    ...scene,
    materials: existingMats,
    nodes: [
      ...baseNodes,
      buildingRoot,
      ...floorNodes,
      layerAnimNode,
      passengerCab,
      passengerLine,
      passengerMarker,
      freightCab,
      freightLine,
      freightMarker,
    ],
  }
}

export const PRACTICE_2D_ELEV_STATUS_ID = "practice-2d-elev-status"
export const PRACTICE_2D_ELEV_MENU_ID = "practice-2d-elev-menu"

const ELEVATOR_MENU_LABELS = ["01F", "02F", "03F", "04F", "分层展开"] as const

export function isPractice2dElevatorControlLayer(
  layer: Pick<EditableLayer, "id" | "name" | "widgetConfig"> | undefined | null,
): boolean {
  if (!layer) return false
  return (
    layer.id === PRACTICE_2D_ELEV_MENU_ID ||
    Boolean(layer.name?.includes("2D电梯楼层控制")) ||
    layer.widgetConfig?.subtitle === "__practice_2d_elev_menu__"
  )
}

/**
 * Build companion 2D board layers (`2D电梯运行状态卡` + `2D电梯楼层控制菜单`) matching official
 * manual chapter 249 (`kaxr3tebzpomrv9n`) so clicking 2D floor tabs directly drives the 3D
 * elevator cab, 2-vertex solid cable, status marker, and building floor separation.
 */
export function build2dElevatorCompanionLayers(params?: {
  activeFloor?: number
  passengerStatus?: ElevatorRunStatus
  expanded?: boolean
}): [EditableLayer, EditableLayer] {
  const floor = Math.max(1, Math.min(4, Math.round(params?.activeFloor ?? 2)))
  const status = params?.passengerStatus ?? "up"
  const meta = resolveElevatorStatusMeta(status, "passenger")
  const floorLabel = `0${floor}F`
  const baseCtrl = newControl("menuHorizontal")

  const statusCard: EditableLayer = {
    id: PRACTICE_2D_ELEV_STATUS_ID,
    name: "2D电梯运行状态卡",
    category: "text",
    presetId: "text-kpi",
    center: [-6.4, 0.25, -3.7],
    size: [3.2, 0.2, 1.35],
    color: [0.66, 0.33, 0.97],
    fontSize: 18,
    widgetConfig: {
      title: "1号客梯实时状态 (2D+3D联动)",
      subtitle: "__practice_2d_elev_status__",
      value: floorLabel,
      unit: `${meta.statusSymbol}${meta.statusLabel}`,
      trend: params?.expanded ? "楼层分层: 已展开" : "楼层分层: 已收拢",
    },
  }

  const menuControl: EditableLayer = {
    id: PRACTICE_2D_ELEV_MENU_ID,
    name: "2D电梯楼层控制菜单",
    category: "control",
    presetId: "control-menuHorizontal",
    center: [-6.0, 0.25, -2.55],
    size: [4.0, 0.2, 0.55],
    color: [0.14, 0.65, 0.96],
    control: {
      ...baseCtrl,
      items: ELEVATOR_MENU_LABELS.map((label) => ({ label })),
      active: floor - 1,
    },
    widgetConfig: {
      title: "2D电梯楼层控制菜单",
      subtitle: "__practice_2d_elev_menu__",
      options: [...ELEVATOR_MENU_LABELS],
      activeOption: floor - 1,
      value: floorLabel,
    },
  }

  return [statusCard, menuControl]
}

export type Elevator2dCommandResult = {
  matched: boolean
  targetFloor: number
  nextStatus: ElevatorRunStatus
  nextExpanded: boolean
  updatedLayers: EditableLayer[]
  updatedStandaloneTwin: TwinSceneDocumentFields | null
}

/**
 * Parse a 2D `widgetInteraction` command (`"01F".."04F"`, `"item:0".."item:4"`, `"分层展开"`)
 * and synchronously update both the 2D status/menu cards and all 3D WhaleTwin scenes on the board.
 */
export function apply2dElevatorCommandToBoard(params: {
  boardLayers: readonly EditableLayer[]
  standaloneTwinScene?: TwinSceneDocumentFields | null
  rawCommand: string
}): Elevator2dCommandResult {
  const cmd = params.rawCommand.trim()
  let resolvedLabel = cmd
  if (cmd.startsWith("item:")) {
    const idx = Number(cmd.slice(5))
    if (Number.isFinite(idx) && idx >= 0 && idx < ELEVATOR_MENU_LABELS.length) {
      resolvedLabel = ELEVATOR_MENU_LABELS[Math.trunc(idx)]!
    }
  }

  // Read current state from first 3D scene containing the practice template
  let curFloor = 2
  let curExpanded = false
  let curStyle: FloorLayerAnimationStyle = "lift"
  let curFloorCount: number | undefined
  let curFreightFloor: number | undefined
  let curFreightStatus: ElevatorRunStatus | undefined
  const inspectTwin = (twin: TwinSceneDocumentFields | undefined | null) => {
    const root = twin?.nodes?.find((n) => n.id === PRACTICE_BUILDING_ROOT_ID)
    const cab = twin?.nodes?.find((n) => n.id === PRACTICE_PASSENGER_CAB_ID)
    const fCab = twin?.nodes?.find((n) => n.id === PRACTICE_FREIGHT_CAB_ID)
    if (root) {
      curExpanded = Boolean(root.props?.expanded)
      if (root.props?.animationStyle === "drawer") curStyle = "drawer"
      if (typeof root.props?.floorCount === "number" && Number.isFinite(root.props.floorCount)) {
        curFloorCount = root.props.floorCount
      }
    }
    if (cab && typeof cab.props?.currentFloor === "number") {
      curFloor = cab.props.currentFloor
    }
    if (fCab && typeof fCab.props?.currentFloor === "number") {
      curFreightFloor = fCab.props.currentFloor
    }
    if (
      fCab &&
      (fCab.props?.elevatorStatus === "up" ||
        fCab.props?.elevatorStatus === "down" ||
        fCab.props?.elevatorStatus === "stopped")
    ) {
      curFreightStatus = fCab.props.elevatorStatus
    }
  }
  if (params.standaloneTwinScene) inspectTwin(params.standaloneTwinScene)
  for (const l of params.boardLayers) {
    if (l.twinScene && hasPracticeBuildingElevatorTemplate(l.twinScene.nodes)) {
      inspectTwin(l.twinScene)
      break
    }
  }

  let targetFloor = curFloor
  let nextExpanded = curExpanded
  let matched = false

  const floorMatch = /^0?([1-8])F?$/i.exec(resolvedLabel)
  if (floorMatch) {
    targetFloor = Number(floorMatch[1])
    matched = true
  } else if (
    resolvedLabel.includes("展开") ||
    resolvedLabel.includes("收拢") ||
    resolvedLabel === "toggle-expand"
  ) {
    nextExpanded = !curExpanded
    matched = true
  }

  if (!matched) {
    return {
      matched: false,
      targetFloor: curFloor,
      nextStatus: "stopped",
      nextExpanded: curExpanded,
      updatedLayers: [...params.boardLayers],
      updatedStandaloneTwin: params.standaloneTwinScene ?? null,
    }
  }

  const nextStatus: ElevatorRunStatus =
    targetFloor > curFloor ? "up" : targetFloor < curFloor ? "down" : "stopped"
  const meta = resolveElevatorStatusMeta(nextStatus, "passenger")
  const floorLabel = `0${targetFloor}F`

  const updatedLayers = params.boardLayers.map((layer) => {
    if (
      layer.id === PRACTICE_2D_ELEV_STATUS_ID ||
      layer.widgetConfig?.subtitle === "__practice_2d_elev_status__"
    ) {
      return {
        ...layer,
        widgetConfig: {
          ...layer.widgetConfig,
          title: layer.widgetConfig?.title ?? "1号客梯实时状态 (2D+3D联动)",
          subtitle: "__practice_2d_elev_status__",
          value: floorLabel,
          unit: `${meta.statusSymbol}${meta.statusLabel}`,
          trend: nextExpanded ? "楼层分层: 已展开" : "楼层分层: 已收拢",
        },
      }
    }
    if (isPractice2dElevatorControlLayer(layer)) {
      const activeIdx = resolvedLabel === "分层展开" ? 4 : Math.max(0, targetFloor - 1)
      return {
        ...layer,
        ...(layer.control ? { control: { ...layer.control, active: activeIdx } } : {}),
        widgetConfig: {
          ...layer.widgetConfig,
          activeOption: activeIdx,
          value: resolvedLabel,
        },
      }
    }
    if (layer.twinScene && hasPracticeBuildingElevatorTemplate(layer.twinScene.nodes)) {
      const patchedTwin = injectBuildingFloorAndElevatorTemplate(layer.twinScene, {
        ...(curFloorCount !== undefined ? { floorCount: curFloorCount } : {}),
        animationStyle: curStyle,
        expanded: nextExpanded,
        activeFloor: targetFloor,
        passengerStatus: nextStatus,
        ...(curFreightFloor !== undefined ? { freightFloor: curFreightFloor } : {}),
        ...(curFreightStatus !== undefined ? { freightStatus: curFreightStatus } : {}),
      })
      return {
        ...layer,
        twinScene: patchedTwin,
      }
    }
    return layer
  })

  const updatedStandaloneTwin =
    params.standaloneTwinScene &&
    hasPracticeBuildingElevatorTemplate(params.standaloneTwinScene.nodes)
      ? injectBuildingFloorAndElevatorTemplate(params.standaloneTwinScene, {
          ...(curFloorCount !== undefined ? { floorCount: curFloorCount } : {}),
          animationStyle: curStyle,
          expanded: nextExpanded,
          activeFloor: targetFloor,
          passengerStatus: nextStatus,
          ...(curFreightFloor !== undefined ? { freightFloor: curFreightFloor } : {}),
          ...(curFreightStatus !== undefined ? { freightStatus: curFreightStatus } : {}),
        })
      : (params.standaloneTwinScene ?? null)

  return {
    matched: true,
    targetFloor,
    nextStatus,
    nextExpanded,
    updatedLayers,
    updatedStandaloneTwin,
  }
}
