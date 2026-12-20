import type { EditableLayer, EditableScene, Twin3DPreset, TwinSelectedTarget } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"
import {
  canDeleteMap3dNode,
  canDragMap3dNode,
  canDropIntoMap3dNode,
  isMap3dAnyNode,
  isMap3dRootNode,
} from "@/lib/twinMap3dAuthoring"
import type {
  TwinCameraDef,
  TwinCameraKind,
  TwinCameraPose,
  TwinMaterialDef,
  TwinSceneDocument,
  TwinSceneNode,
  TwinVector2,
  TwinVector3,
} from "@/lib/twinSceneTypes"

export type FxSceneRoleFolder = "particles" | "animations" | "functionalAreas" | "lights"

export const DEFAULT_BALLOON_INITIAL_ALTITUDE_M = 15

export interface ThirdPersonPresetConfig {
  speed: number
  zoomInertia: number
  gravity: boolean
  focusOffset: TwinVector3
  colliderOffset: TwinVector3
  colliderSize: TwinVector3
  followDistance: number
  followHeightOffset: number
  initialElevation?: number
}

export function defaultThirdPersonColliderSize(avatar?: string): TwinVector3 {
  switch (avatar) {
    case "ambulance":
    case "avatar-3":
      return [5.495, 2.426, 5.495]
    case "sedan-black":
    case "avatar-4":
      return [4.955, 1.433, 4.955]
    case "balloon":
    case "avatar-5":
      return [17.171, 21.755, 17.171]
    case "staff":
    case "avatar-2":
      return [0.378, 1.809, 0.378]
    case "robot":
    case "avatar-1":
    default:
      return [0.4, 2.0, 0.4]
  }
}

export function defaultThirdPersonPresetConfig(avatar?: string): ThirdPersonPresetConfig {
  const colliderSize = defaultThirdPersonColliderSize(avatar)
  switch (avatar) {
    case "ambulance":
    case "avatar-3":
      return {
        speed: 10,
        zoomInertia: 0.8,
        gravity: true,
        focusOffset: [0, 1.5, 0],
        colliderOffset: [0, 1.213, 0],
        colliderSize,
        followDistance: 7.8,
        followHeightOffset: 3.1,
      }
    case "sedan-black":
    case "avatar-4":
      return {
        speed: 10,
        zoomInertia: 0.8,
        gravity: true,
        focusOffset: [0, 1.3, 0],
        colliderOffset: [0, 0.716, 0],
        colliderSize,
        followDistance: 6.8,
        followHeightOffset: 2.5,
      }
    case "balloon":
    case "avatar-5":
      return {
        speed: 6,
        zoomInertia: 0.9,
        gravity: false,
        focusOffset: [0, 2, 0],
        colliderOffset: [0, 10.877, 0],
        colliderSize,
        followDistance: 10.5,
        followHeightOffset: 4.4,
        initialElevation: DEFAULT_BALLOON_INITIAL_ALTITUDE_M,
      }
    case "staff":
    case "avatar-2":
      return {
        speed: 2.0,
        zoomInertia: 0.8,
        gravity: true,
        focusOffset: [0, 1.5, 0],
        colliderOffset: [0, 0.904, 0],
        colliderSize,
        followDistance: 4.6,
        followHeightOffset: 2.3,
      }
    case "robot":
    case "avatar-1":
    default:
      return {
        speed: 2.3,
        zoomInertia: 0.8,
        gravity: true,
        focusOffset: [0, 1.5, 0],
        colliderOffset: [0, 1.0, 0],
        colliderSize,
        followDistance: 4.8,
        followHeightOffset: 2.4,
      }
  }
}

export interface PathAuthoringState {
  kind: "node" | "walk-camera"
  id: string
  waypoints: TwinVector3[]
  closed?: boolean
  /** True when entered directly from adding a brand-new `路径动画` (Cancel deletes draft cleanly). */
  isNewDraft?: boolean
  initialWaypoints?: TwinVector3[]
  initialOffset?: TwinVector3
  initialTotalFrames?: number
  initialStartFrame?: number
  initialEndFrame?: number
}

export function capturePathAnimationFrameBaseline(
  props: Record<string, unknown> | undefined,
): Pick<PathAuthoringState, "initialTotalFrames" | "initialStartFrame" | "initialEndFrame"> {
  if (!props) return {}
  const rawTotal = props.totalFrames
  const rawStart = props.startFrame ?? props["start-frame"]
  const rawEnd = props.endFrame ?? props["end-frame"]
  const out: Pick<
    PathAuthoringState,
    "initialTotalFrames" | "initialStartFrame" | "initialEndFrame"
  > = {}
  if (typeof rawTotal === "number" && Number.isFinite(rawTotal)) {
    out.initialTotalFrames = rawTotal
  }
  if (typeof rawStart === "number" && Number.isFinite(rawStart)) {
    out.initialStartFrame = rawStart
  }
  if (typeof rawEnd === "number" && Number.isFinite(rawEnd)) {
    out.initialEndFrame = rawEnd
  }
  return out
}

export interface ParticleAuthoringState {
  managerId: string
  managerName: string
}

export interface ParticleBodyConfig {
  id: string
  name: string
  useGpu: boolean
  capacity: number
  textureUrl: string
  yInvert: boolean
  enableOrientation: boolean
  isBillboardBased?: boolean
  billboardMode: "always" | "vertical" | "stretch"
  preWarmCycles: number
  preWarmStepOffset: number
  minAngle: number
  maxAngle: number
  updateSpeed: number
  gravity: TwinVector3
  noiseStrength: number
  noiseStrengthVec3?: TwinVector3
  blendMode: "add" | "multiply" | "multiplyAdd" | "combine" | "standard"
  emitterPosition: TwinVector3
  emitterShape: "box" | "cone" | "cylinder" | "hemisphere" | "point" | "sphere"
  coneRadius: number
  coneAngle: number
  coneRadiusRange: number
  coneHeightRange: number
  emitFromSpawnPointOnly: boolean
  directionRandomizer: number
  cylinderRadius: number
  cylinderHeight: number
  cylinderRadiusRange: number
  sphereRadius: number
  sphereRadiusRange: number
  hemisphericRadius: number
  hemisphericRadiusRange: number
  minDirection: TwinVector3
  maxDirection: TwinVector3
  minEmitBox: TwinVector3
  maxEmitBox: TwinVector3
  emitMode: "continuous" | "once"
  emitRate: number
  manualEmitCount?: number
  minPower: number
  maxPower: number
  minSize: number
  maxSize: number
  minScale: number
  maxScale: number
  minScaleVec2?: TwinVector2
  maxScaleVec2?: TwinVector2
  minLife: number
  maxLife: number
  color1: string
  color2: string
  colorDead: string
  multiColor: boolean
  useColorGradient: boolean
  colorGradientSteps: string[]
  useRampGradient: boolean
  rampColor: string
  rampColorSteps?: string[]
  rampGradientSteps: string[]
  colorRemapGradients?: string[]
  speedLimitEnabled: boolean
  speedLimitDamping: number
  speedLimitSteps: string[]
  sizeGradientSteps: string[]
  useSpriteAnimation: boolean
  spriteStartCell: number
  spriteEndCell: number
  spriteCellSize: number
  spriteCell?: TwinVector2
  spriteCellSpeed: number
  spriteRandomStart: boolean
  noiseType: "none" | "procedural"
  noiseBrightness: number
  noiseOctaves: number
  noisePersistence: number
  noiseAnimationSpeed: number
  fluidRender: boolean
  fluidColor: string
  emitting?: boolean
  followMeshId?: string
}

export interface CarouselObjectGroup {
  id: string
  name: string
  targetIds: string[]
  perspectiveKind?: 0 | 1 | 2
  perspectiveValues?: number[]
}

const FX_ROLE_FOLDER_META: Record<FxSceneRoleFolder, { id: string; name: string }> = {
  particles: { id: "group-particles", name: "粒子特效" },
  animations: { id: "group-animations", name: "动画层" },
  functionalAreas: { id: "group-functional-areas", name: "功能区域" },
  lights: { id: "group-lights", name: "灯光" },
}

const BLOCKED_FX_PARENT_IDS = new Set(["group-scene", "group-sky", "sky-main", "scene-root"])

const NON_KC_KINDS = new Set([
  "panorama",
  "particleSystem",
  "carouselAnimation",
  "pathAnimation",
  "layerAnimation",
  "explodeAnimation",
  "volumetricCloud",
  "gisImagery",
  "gisTerrain",
  "tiles3d",
  "gisVector",
])

const NON_KC_PIECES = new Set([
  "panorama",
  "physics-constraint",
  "animation",
  "walk-patrol",
  "particle",
  "particle-data",
  "particle-manager",
  "plot",
  "plotting",
  "terrain-material-layer",
  "pbr-material-proxy",
  "model-manager-v2",
  "piece-group",
  "inline-library-mesh",
  "inline-primitive-leaf",
  "model-path",
])

const NON_T8_PIECES = new Set([
  "ao-region",
  "ao-area",
  "physics-constraint",
  "animation",
  "walk-patrol",
  "particle",
  "particle-data",
  "particle-manager",
  "heatmap",
  "marker",
  "water",
  "waterSurface",
  "plot",
  "plotting",
  "decal",
  "terrain-material-layer",
  "pbr-material-proxy",
])

const T8_NODE_KINDS = new Set([
  "transformGroup",
  "gltfModel",
  "primitive",
  "instancedMesh",
  "parametricLine",
])

const PHYSICS_GW_KINDS = new Set([
  "transformGroup",
  "gltfModel",
  "primitive",
  "instancedMesh",
  "parametricLine",
  "water",
  "shallowWater",
  "terrain",
  "materialBrush",
  "spotLight",
  "pointLight",
])

function asNum(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback
}

function asStr(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback
}

function asStrList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
  }
  if (typeof value === "string" && value.trim().length > 0) {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  }
  return []
}

function asVec2(value: unknown, fallback: TwinVector2): TwinVector2 {
  if (Array.isArray(value) && value.length >= 2) {
    return [asNum(value[0], fallback[0]), asNum(value[1], fallback[1])]
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return [value, value]
  }
  return [...fallback]
}

function asVec3(value: unknown, fallback: TwinVector3): TwinVector3 {
  if (Array.isArray(value) && value.length >= 3) {
    return [asNum(value[0], fallback[0]), asNum(value[1], fallback[1]), asNum(value[2], fallback[2])]
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return [value, value, value]
  }
  return [...fallback]
}

const HEX_COLOR_RE = /^#(?:[\da-fA-F]{6}|[\da-fA-F]{8})$/

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

/** Parses a canonical particle color gradient step `"<pos>|<#rrggbb or #rrggbbaa>"`. */
export function parseColorStep(s: string): { pos: number; color: string } | null {
  if (typeof s !== "string") return null
  const parts = s.split("|")
  if (parts.length !== 2) return null
  const rawPos = Number(parts[0]!.trim())
  if (!Number.isFinite(rawPos)) return null
  const color = parts[1]!.trim()
  if (!HEX_COLOR_RE.test(color)) return null
  return { pos: round3(clamp01(rawPos)), color }
}

/** Formats a particle color gradient step, clamping position to `[0, 1]` rounded to 3 decimals. */
export function formatColorStep(pos: number, color: string): string {
  const safePos = Number.isFinite(pos) ? round3(clamp01(pos)) : 0
  const trimmed = typeof color === "string" ? color.trim() : ""
  const safeColor = HEX_COLOR_RE.test(trimmed) ? trimmed : "#ffffff"
  return `${safePos}|${safeColor}`
}

/** Parses a canonical particle range gradient step `"<pos>|<min>|<max>"`. */
export function parseRangeStep(s: string): { pos: number; min: number; max: number } | null {
  if (typeof s !== "string") return null
  const parts = s.split("|")
  if (parts.length !== 3) return null
  const rawPos = Number(parts[0]!.trim())
  const min = Number(parts[1]!.trim())
  const max = Number(parts[2]!.trim())
  if (!Number.isFinite(rawPos) || !Number.isFinite(min) || !Number.isFinite(max)) return null
  return { pos: round3(clamp01(rawPos)), min: round3(min), max: round3(max) }
}

/** Formats a particle range gradient step, clamping position to `[0, 1]` rounded to 3 decimals. */
export function formatRangeStep(pos: number, min: number, max: number): string {
  const safePos = Number.isFinite(pos) ? round3(clamp01(pos)) : 0
  const safeMin = Number.isFinite(min) ? round3(min) : 0
  const safeMax = Number.isFinite(max) ? round3(max) : 0
  return `${safePos}|${safeMin}|${safeMax}`
}

export function dedupeFxSceneName(baseName: string, existingNames: Iterable<string>): string {
  const taken = new Set(existingNames)
  if (!taken.has(baseName)) return baseName
  let idx = 2
  while (taken.has(`${baseName}${idx}`) || taken.has(`${baseName} ${idx}`)) {
    idx += 1
  }
  return `${baseName}${idx}`
}

function dedupeIndexedPrefixName(basePrefix: string, existingNames: Iterable<string>): string {
  const taken = new Set(existingNames)
  let idx = 1
  while (taken.has(`${basePrefix}${idx}`)) {
    idx += 1
  }
  return `${basePrefix}${idx}`
}

export function resolveInitialCameraPoseForFx(
  basePose: TwinCameraPose,
  kind: TwinCameraKind,
  options?: {
    interactiveClick?: boolean
    dropCenter?: TwinVector3
    avatar?: string
  },
): TwinCameraPose {
  const interactiveClick = options?.interactiveClick ?? false
  const dropCenter = options?.dropCenter
  const hasExplicitDrop =
    !interactiveClick &&
    dropCenter !== undefined &&
    (Math.abs(dropCenter[0]) > 1e-4 ||
      Math.abs(dropCenter[1]) > 1e-4 ||
      Math.abs(dropCenter[2]) > 1e-4)

  if (kind === "thirdPerson") {
    const tpCfg = defaultThirdPersonPresetConfig(options?.avatar)
    const initialElevation = tpCfg.initialElevation ?? 0
    const modelPos: TwinVector3 =
      !interactiveClick && dropCenter
        ? [dropCenter[0], Math.max(0, dropCenter[1]) + initialElevation, dropCenter[2]]
        : [0, initialElevation, 0]
    const focus: TwinVector3 = [
      modelPos[0] + tpCfg.focusOffset[0],
      modelPos[1] + tpCfg.focusOffset[1],
      modelPos[2] + tpCfg.focusOffset[2],
    ]
    return {
      position: [
        focus[0],
        Math.max(0.5, modelPos[1] + tpCfg.followHeightOffset),
        focus[2] + tpCfg.followDistance,
      ],
      target: focus,
    }
  }

  if (kind === "fps" || kind === "walk") {
    const eyeHeight = kind === "fps" ? 1.7 : 2.2
    if (hasExplicitDrop && dropCenter) {
      const posY = Math.max(0, dropCenter[1]) + eyeHeight
      const dx = basePose.target[0] - dropCenter[0]
      const dz = basePose.target[2] - dropCenter[2]
      const dist = Math.hypot(dx, dz)
      const lookXZ: [number, number] =
        dist < 1.0
          ? [dropCenter[0], dropCenter[2] - 10]
          : [dropCenter[0] + (dx / dist) * 10, dropCenter[2] + (dz / dist) * 10]
      return {
        position: [dropCenter[0], posY, dropCenter[2]],
        target: [lookXZ[0], posY, lookXZ[1]],
      }
    }
    if (interactiveClick) {
      const vx = basePose.target[0] - basePose.position[0]
      const vz = basePose.target[2] - basePose.position[2]
      const horizDist = Math.hypot(vx, vz)
      const advance = horizDist > 2.0 ? 0.42 : 0.0
      const spawnX = basePose.position[0] + vx * advance
      const spawnZ = basePose.position[2] + vz * advance
      const spawnY =
        kind === "fps" ? 1.7 : Math.max(eyeHeight, basePose.target[1] + eyeHeight)
      const targetXZ: [number, number] =
        horizDist < 1e-3 ? [spawnX, spawnZ - 10] : [basePose.target[0], basePose.target[2]]
      return {
        position: [Number(spawnX.toFixed(3)), Number(spawnY.toFixed(3)), Number(spawnZ.toFixed(3))],
        target: [targetXZ[0], Number(spawnY.toFixed(3)), targetXZ[1]],
      }
    }
    if (kind === "fps") {
      const eyeY = 1.7
      const dx = basePose.target[0] - basePose.position[0]
      const dz = basePose.target[2] - basePose.position[2]
      const targetXZ: [number, number] =
        Math.hypot(dx, dz) < 1e-3
          ? [basePose.position[0], basePose.position[2] - 10]
          : [basePose.target[0], basePose.target[2]]
      return {
        position: [basePose.position[0], eyeY, basePose.position[2]],
        target: [targetXZ[0], eyeY, targetXZ[1]],
      }
    }
  }

  if (kind === "follow") {
    const anchor: TwinVector3 =
      hasExplicitDrop && dropCenter ? [...dropCenter] : [...basePose.target]
    return {
      position: [anchor[0], anchor[1] + 10, anchor[2] + 10],
      target: [anchor[0], anchor[1], anchor[2]],
    }
  }

  if (kind === "arcRotate" && hasExplicitDrop && dropCenter) {
    const ox = basePose.position[0] - basePose.target[0]
    const oy = basePose.position[1] - basePose.target[1]
    const oz = basePose.position[2] - basePose.target[2]
    return {
      position: [dropCenter[0] + ox, dropCenter[1] + oy, dropCenter[2] + oz],
      target: [dropCenter[0], dropCenter[1], dropCenter[2]],
    }
  }

  return {
    position: [...basePose.position] as TwinVector3,
    target: [...basePose.target] as TwinVector3,
  }
}

export function attachNodeToFxOrSceneFolder(
  nodes: TwinSceneNode[],
  childNode: TwinSceneNode,
  role: FxSceneRoleFolder,
  createIfMissing = true,
): { nodes: TwinSceneNode[]; attachedNode: TwinSceneNode } {
  const meta = FX_ROLE_FOLDER_META[role]
  const hasRootScene = nodes.some((n) => n.id === "group-scene")
  const existingFolder = nodes.find(
    (n) =>
      n.props?.folderRole === role ||
      n.id === meta.id ||
      ((!n.parentId || n.parentId === "group-scene") && n.name === meta.name),
  )

  if (!existingFolder && !createIfMissing) {
    return {
      nodes: [...nodes, childNode],
      attachedNode: childNode,
    }
  }

  const folderId = existingFolder?.id ?? meta.id
  const attached: TwinSceneNode = { ...childNode, parentId: folderId }

  if (existingFolder) {
    const nextChildren = existingFolder.children?.includes(attached.id)
      ? existingFolder.children
      : [...(existingFolder.children ?? []), attached.id]
    const nextNodes = nodes.map((n) =>
      n.id === existingFolder.id ? { ...n, children: nextChildren } : n,
    )
    return {
      nodes: [...nextNodes, attached],
      attachedNode: attached,
    }
  }

  const newFolder: TwinSceneNode = {
    id: folderId,
    name: meta.name,
    kind: "transformGroup",
    ...(hasRootScene ? { parentId: "group-scene" } : {}),
    visible: true,
    selectable: true,
    highlightOnPick: false,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    children: [attached.id],
    props: {
      folderRole: role,
      ...(role === "lights"
        ? {
            kitPieceType: "volumetric-layer",
            enable: true,
            enabled: true,
            "light-gizmo-scaling": 1,
            auxScale: 1,
            "affected-area": false,
            showInfluenceArea: false,
          }
        : {}),
    },
  }

  const nextNodes = nodes.map((n) => {
    if (n.id !== "group-scene") return n
    const nextChildren = n.children?.includes(newFolder.id)
      ? n.children
      : [...(n.children ?? []), newFolder.id]
    return { ...n, children: nextChildren }
  })

  return {
    nodes: [...nextNodes, newFolder, attached],
    attachedNode: attached,
  }
}

export function createDefaultParticleBody(
  index: number,
  seedProps: Record<string, unknown> = {},
): ParticleBodyConfig {
  const k = index + 1
  const shapeRaw = asStr(seedProps.emitterShape ?? seedProps["emitter-type"] ?? seedProps.emitter, "cone")
  const normalizedShape = shapeRaw === "hemi" ? "hemisphere" : shapeRaw
  const emitterShape =
    normalizedShape === "box" ||
    normalizedShape === "cone" ||
    normalizedShape === "cylinder" ||
    normalizedShape === "hemisphere" ||
    normalizedShape === "point" ||
    normalizedShape === "sphere"
      ? normalizedShape
      : "cone"
  const blendRaw = asStr(seedProps.blendMode ?? seedProps["blend-mode"], "combine")
  const blendMode =
    blendRaw === "add" ||
    blendRaw === "multiply" ||
    blendRaw === "multiplyAdd" ||
    blendRaw === "combine" ||
    blendRaw === "standard"
      ? blendRaw
      : "combine"
  const bbRaw = asStr(seedProps.billboardMode ?? seedProps["billboard-mode"], "always")
  const billboardMode = bbRaw === "stretch" || bbRaw === "vertical" ? bbRaw : "always"
  const rawEmitMode = asStr(seedProps.emitMode ?? seedProps["emit-mode"], "continuous")
  const emitMode: ParticleBodyConfig["emitMode"] =
    rawEmitMode === "once" || rawEmitMode === "only-once" ? "once" : "continuous"
  const noiseScalar = Array.isArray(seedProps.noiseStrength)
    ? asNum(seedProps.noiseStrength[0], 0)
    : asNum(seedProps.noiseStrength ?? seedProps["noise-strength"], 0)
  const noiseStrengthVec3 = asVec3(
    seedProps.noiseStrengthVec3 ?? seedProps.noiseStrength ?? seedProps["noise-strength"],
    [noiseScalar, noiseScalar, noiseScalar],
  )
  const minScaleScalar = Array.isArray(seedProps.minScale)
    ? asNum(seedProps.minScale[0], 1.0)
    : asNum(seedProps.minScale ?? seedProps["min-scale"], 1.0)
  const minScaleVec2 = asVec2(
    seedProps.minScaleVec2 ?? seedProps.minScale ?? seedProps["min-scale"],
    [minScaleScalar, minScaleScalar],
  )
  const maxScaleScalar = Array.isArray(seedProps.maxScale)
    ? asNum(seedProps.maxScale[0], 1.8)
    : asNum(seedProps.maxScale ?? seedProps["max-scale"], 1.8)
  const maxScaleVec2 = asVec2(
    seedProps.maxScaleVec2 ?? seedProps.maxScale ?? seedProps["max-scale"],
    [maxScaleScalar, maxScaleScalar],
  )
  const cellScalar = Array.isArray(seedProps.spriteCell)
    ? asNum(seedProps.spriteCell[0], 64)
    : asNum(seedProps.spriteCellSize ?? seedProps["sprite-cell-size"], 64)
  const spriteCell = asVec2(
    seedProps.spriteCell ?? seedProps.spriteCellSize ?? seedProps["sprite-cell-size"],
    [cellScalar, cellScalar],
  )

  return {
    id: `body-${k}`,
    name: asStr(seedProps.name, `主体 ${k}`),
    useGpu: asBool(seedProps.useGpu ?? seedProps["use-gpu"], true),
    capacity: Math.max(10, asNum(seedProps.capacity, 1000)),
    textureUrl: asStr(seedProps.textureUrl, "2e402660/city-builder/static/images/particles/火花.p.di"),
    yInvert: asBool(seedProps.yInvert, true),
    enableOrientation: asBool(seedProps.enableOrientation, true),
    isBillboardBased: asBool(seedProps.isBillboardBased ?? seedProps["is-billboard-based"], true),
    billboardMode,
    preWarmCycles: asNum(seedProps.preWarmCycles ?? seedProps["pre-warm-cycles"], 0),
    preWarmStepOffset: asNum(seedProps.preWarmStepOffset ?? seedProps["pre-warm-step-offset"], 1),
    minAngle: asNum(seedProps.minAngle ?? seedProps.minInitialRotation, 0),
    maxAngle: asNum(seedProps.maxAngle ?? seedProps.maxInitialRotation, 0),
    updateSpeed: asNum(seedProps.updateSpeed, 0.01),
    gravity: asVec3(seedProps.gravity, [0, 1.5, 0]),
    noiseStrength: noiseStrengthVec3[0],
    noiseStrengthVec3,
    blendMode,
    emitterPosition: asVec3(seedProps.emitterPosition, [0, 0, 0]),
    emitterShape,
    coneRadius: asNum(seedProps.coneRadius, 1),
    coneAngle: asNum(seedProps.coneAngle, 45),
    coneRadiusRange: asNum(seedProps.coneRadiusRange, 1),
    coneHeightRange: asNum(seedProps.coneHeightRange, 1),
    emitFromSpawnPointOnly: asBool(seedProps.emitFromSpawnPointOnly, false),
    directionRandomizer: asNum(seedProps.directionRandomizer, 0),
    cylinderRadius: asNum(seedProps.cylinderRadius, 1),
    cylinderHeight: asNum(seedProps.cylinderHeight, 1),
    cylinderRadiusRange: asNum(seedProps.cylinderRadiusRange, 1),
    sphereRadius: asNum(seedProps.sphereRadius, 1),
    sphereRadiusRange: asNum(seedProps.sphereRadiusRange, 1),
    hemisphericRadius: asNum(seedProps.hemisphericRadius, 1),
    hemisphericRadiusRange: asNum(seedProps.hemisphericRadiusRange, 1),
    minDirection: asVec3(seedProps.minDirection, [-0.5, 1, -0.5]),
    maxDirection: asVec3(seedProps.maxDirection, [0.5, 2, 0.5]),
    minEmitBox: asVec3(seedProps.minEmitBox, [-0.5, 0, -0.5]),
    maxEmitBox: asVec3(seedProps.maxEmitBox, [0.5, 0.2, 0.5]),
    emitMode,
    emitRate: Math.max(1, asNum(seedProps.emitRate ?? seedProps["emit-rate"], 80)),
    manualEmitCount: Math.max(0, asNum(seedProps.manualEmitCount ?? seedProps["manual-emit-count"], 100)),
    minPower: asNum(seedProps.minPower, 1.5),
    maxPower: asNum(seedProps.maxPower, 4.0),
    minSize: asNum(seedProps.minSize, 0.2),
    maxSize: asNum(seedProps.maxSize, 0.8),
    minScale: minScaleVec2[0],
    maxScale: maxScaleVec2[0],
    minScaleVec2,
    maxScaleVec2,
    minLife: asNum(seedProps.minLife, 0.5),
    maxLife: asNum(seedProps.maxLife, 1.5),
    color1: asStr(seedProps.color1 ?? seedProps.colorStart, "#fef08a"),
    color2: asStr(seedProps.color2 ?? seedProps.colorEnd, "#fb923c"),
    colorDead: asStr(seedProps.colorDead, "#450a0a00"),
    multiColor: asBool(seedProps.multiColor, false),
    useColorGradient: asBool(seedProps.useColorGradient, false),
    colorGradientSteps: asStrList(seedProps.colorGradientSteps),
    useRampGradient: asBool(seedProps.useRampGradient, false),
    rampColor: asStr(seedProps.rampColor, "#ffffff"),
    rampColorSteps: asStrList(seedProps.rampColorSteps ?? seedProps["ramp-color-steps"]),
    rampGradientSteps: asStrList(seedProps.rampGradientSteps),
    colorRemapGradients: asStrList(seedProps.colorRemapGradients ?? seedProps["color-remap-gradients"]),
    speedLimitEnabled: asBool(seedProps.speedLimitEnabled, false),
    speedLimitDamping: asNum(seedProps.speedLimitDamping, 0.5),
    speedLimitSteps: asStrList(seedProps.speedLimitSteps),
    sizeGradientSteps: asStrList(seedProps.sizeGradientSteps),
    useSpriteAnimation: asBool(seedProps.useSpriteAnimation, false),
    spriteStartCell: asNum(seedProps.spriteStartCell, 0),
    spriteEndCell: asNum(seedProps.spriteEndCell, 15),
    spriteCellSize: spriteCell[0],
    spriteCell,
    spriteCellSpeed: asNum(seedProps.spriteCellSpeed, 1),
    spriteRandomStart: asBool(seedProps.spriteRandomStart, false),
    noiseType: seedProps.noiseType === "procedural" ? "procedural" : "none",
    noiseBrightness: asNum(seedProps.noiseBrightness, 0.5),
    noiseOctaves: asNum(seedProps.noiseOctaves, 3),
    noisePersistence: asNum(seedProps.noisePersistence, 0.5),
    noiseAnimationSpeed: asNum(seedProps.noiseAnimationSpeed, 1),
    fluidRender: asBool(seedProps.fluidRender, false),
    fluidColor: asStr(seedProps.fluidColor, "#38bdf8"),
    emitting: asBool(seedProps.emitting, true),
    followMeshId: asStr(seedProps.followMeshId ?? seedProps["follow-mesh"], ""),
  }
}

export function readParticleBodiesFromProps(props: Record<string, unknown> | undefined): ParticleBodyConfig[] {
  const p = props ?? {}
  const count = Math.max(1, Math.min(16, Math.trunc(asNum(p.bodyCount, 0))))
  if (!p.bodyCount || typeof p["body:1:emitterShape"] !== "string") {
    return [createDefaultParticleBody(0, p)]
  }
  const bodies: ParticleBodyConfig[] = []
  for (let i = 0; i < count; i += 1) {
    const prefix = `body:${i + 1}:`
    const slice: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(p)) {
      if (key.startsWith(prefix)) {
        slice[key.slice(prefix.length)] = val
      }
    }
    bodies.push(createDefaultParticleBody(i, i === 0 ? { ...p, ...slice } : slice))
  }
  return bodies
}

export function writeParticleBodiesToProps(
  prevProps: Record<string, unknown> | undefined,
  bodies: ParticleBodyConfig[],
): Record<string, unknown> {
  const safeBodies = bodies.length > 0 ? bodies : [createDefaultParticleBody(0, prevProps)]
  const cleaned: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(prevProps ?? {})) {
    if (!/^body:\d+:/.test(key)) {
      cleaned[key] = val
    }
  }
  cleaned.bodyCount = safeBodies.length

  safeBodies.forEach((body, idx) => {
    const prefix = `body:${idx + 1}:`
    cleaned[`${prefix}name`] = body.name
    cleaned[`${prefix}useGpu`] = body.useGpu
    cleaned[`${prefix}capacity`] = body.capacity
    cleaned[`${prefix}textureUrl`] = body.textureUrl
    cleaned[`${prefix}yInvert`] = body.yInvert
    cleaned[`${prefix}enableOrientation`] = body.enableOrientation
    cleaned[`${prefix}isBillboardBased`] = body.isBillboardBased ?? true
    cleaned[`${prefix}billboardMode`] = body.billboardMode
    cleaned[`${prefix}preWarmCycles`] = body.preWarmCycles
    cleaned[`${prefix}preWarmStepOffset`] = body.preWarmStepOffset
    cleaned[`${prefix}minAngle`] = body.minAngle
    cleaned[`${prefix}maxAngle`] = body.maxAngle
    cleaned[`${prefix}updateSpeed`] = body.updateSpeed
    cleaned[`${prefix}gravity`] = [...body.gravity]
    cleaned[`${prefix}noiseStrength`] = body.noiseStrength
    cleaned[`${prefix}noiseStrengthVec3`] = [...(body.noiseStrengthVec3 ?? [body.noiseStrength, body.noiseStrength, body.noiseStrength])]
    cleaned[`${prefix}blendMode`] = body.blendMode
    cleaned[`${prefix}emitterPosition`] = [...body.emitterPosition]
    cleaned[`${prefix}emitterShape`] = body.emitterShape
    cleaned[`${prefix}coneRadius`] = body.coneRadius
    cleaned[`${prefix}coneAngle`] = body.coneAngle
    cleaned[`${prefix}coneRadiusRange`] = body.coneRadiusRange
    cleaned[`${prefix}coneHeightRange`] = body.coneHeightRange
    cleaned[`${prefix}emitFromSpawnPointOnly`] = body.emitFromSpawnPointOnly
    cleaned[`${prefix}directionRandomizer`] = body.directionRandomizer
    cleaned[`${prefix}cylinderRadius`] = body.cylinderRadius
    cleaned[`${prefix}cylinderHeight`] = body.cylinderHeight
    cleaned[`${prefix}cylinderRadiusRange`] = body.cylinderRadiusRange
    cleaned[`${prefix}sphereRadius`] = body.sphereRadius
    cleaned[`${prefix}sphereRadiusRange`] = body.sphereRadiusRange
    cleaned[`${prefix}hemisphericRadius`] = body.hemisphericRadius
    cleaned[`${prefix}hemisphericRadiusRange`] = body.hemisphericRadiusRange
    cleaned[`${prefix}minDirection`] = [...body.minDirection]
    cleaned[`${prefix}maxDirection`] = [...body.maxDirection]
    cleaned[`${prefix}minEmitBox`] = [...body.minEmitBox]
    cleaned[`${prefix}maxEmitBox`] = [...body.maxEmitBox]
    cleaned[`${prefix}emitMode`] = body.emitMode
    cleaned[`${prefix}emitRate`] = body.emitRate
    cleaned[`${prefix}manualEmitCount`] = body.manualEmitCount ?? 100
    cleaned[`${prefix}minPower`] = body.minPower
    cleaned[`${prefix}maxPower`] = body.maxPower
    cleaned[`${prefix}minSize`] = body.minSize
    cleaned[`${prefix}maxSize`] = body.maxSize
    cleaned[`${prefix}minScale`] = body.minScale
    cleaned[`${prefix}maxScale`] = body.maxScale
    cleaned[`${prefix}minScaleVec2`] = [...(body.minScaleVec2 ?? [body.minScale, body.minScale])]
    cleaned[`${prefix}maxScaleVec2`] = [...(body.maxScaleVec2 ?? [body.maxScale, body.maxScale])]
    cleaned[`${prefix}minLife`] = body.minLife
    cleaned[`${prefix}maxLife`] = body.maxLife
    cleaned[`${prefix}color1`] = body.color1
    cleaned[`${prefix}color2`] = body.color2
    cleaned[`${prefix}colorDead`] = body.colorDead
    cleaned[`${prefix}multiColor`] = body.multiColor
    cleaned[`${prefix}useColorGradient`] = body.useColorGradient
    cleaned[`${prefix}colorGradientSteps`] = [...body.colorGradientSteps]
    cleaned[`${prefix}useRampGradient`] = body.useRampGradient
    cleaned[`${prefix}rampColor`] = body.rampColor
    cleaned[`${prefix}rampColorSteps`] = [...(body.rampColorSteps ?? [])]
    cleaned[`${prefix}rampGradientSteps`] = [...body.rampGradientSteps]
    cleaned[`${prefix}colorRemapGradients`] = [...(body.colorRemapGradients ?? [])]
    cleaned[`${prefix}speedLimitEnabled`] = body.speedLimitEnabled
    cleaned[`${prefix}speedLimitDamping`] = body.speedLimitDamping
    cleaned[`${prefix}speedLimitSteps`] = [...body.speedLimitSteps]
    cleaned[`${prefix}sizeGradientSteps`] = [...body.sizeGradientSteps]
    cleaned[`${prefix}useSpriteAnimation`] = body.useSpriteAnimation
    cleaned[`${prefix}spriteStartCell`] = body.spriteStartCell
    cleaned[`${prefix}spriteEndCell`] = body.spriteEndCell
    cleaned[`${prefix}spriteCellSize`] = body.spriteCellSize
    cleaned[`${prefix}spriteCell`] = [...(body.spriteCell ?? [body.spriteCellSize, body.spriteCellSize])]
    cleaned[`${prefix}spriteCellSpeed`] = body.spriteCellSpeed
    cleaned[`${prefix}spriteRandomStart`] = body.spriteRandomStart
    cleaned[`${prefix}noiseType`] = body.noiseType
    cleaned[`${prefix}noiseBrightness`] = body.noiseBrightness
    cleaned[`${prefix}noiseOctaves`] = body.noiseOctaves
    cleaned[`${prefix}noisePersistence`] = body.noisePersistence
    cleaned[`${prefix}noiseAnimationSpeed`] = body.noiseAnimationSpeed
    cleaned[`${prefix}fluidRender`] = body.fluidRender
    cleaned[`${prefix}fluidColor`] = body.fluidColor
    cleaned[`${prefix}emitting`] = body.emitting ?? true
    cleaned[`${prefix}followMeshId`] = body.followMeshId ?? ""
  })

  const primary = safeBodies[0]
  cleaned.useGpu = primary.useGpu
  cleaned["use-gpu"] = primary.useGpu
  cleaned.capacity = primary.capacity
  cleaned.textureUrl = primary.textureUrl
  cleaned.yInvert = primary.yInvert
  cleaned.enableOrientation = primary.enableOrientation
  cleaned.isBillboardBased = primary.isBillboardBased ?? true
  cleaned["is-billboard-based"] = primary.isBillboardBased ?? true
  cleaned.billboardMode = primary.billboardMode
  cleaned["billboard-mode"] = primary.billboardMode
  cleaned.updateSpeed = primary.updateSpeed
  cleaned.gravity = [...primary.gravity]
  cleaned.noiseStrength = [
    ...(primary.noiseStrengthVec3 ?? [primary.noiseStrength, primary.noiseStrength, primary.noiseStrength]),
  ]
  cleaned.blendMode = primary.blendMode
  cleaned["blend-mode"] = primary.blendMode
  cleaned.emitterShape = primary.emitterShape
  cleaned["emitter-type"] = primary.emitterShape
  cleaned.emitMode = primary.emitMode === "once" ? "only-once" : "per-second"
  cleaned["emit-mode"] = cleaned.emitMode
  cleaned.emitRate = primary.emitRate
  cleaned["emit-rate"] = primary.emitRate
  cleaned.manualEmitCount = primary.manualEmitCount ?? 100
  cleaned["manual-emit-count"] = primary.manualEmitCount ?? 100
  cleaned.minPower = primary.minPower
  cleaned.maxPower = primary.maxPower
  cleaned.minSize = primary.minSize
  cleaned.maxSize = primary.maxSize
  cleaned.minScale = [...(primary.minScaleVec2 ?? [primary.minScale, primary.minScale])]
  cleaned.maxScale = [...(primary.maxScaleVec2 ?? [primary.maxScale, primary.maxScale])]
  cleaned.spriteCell = [...(primary.spriteCell ?? [primary.spriteCellSize, primary.spriteCellSize])]
  cleaned.spriteCellSize = primary.spriteCellSize
  cleaned.minLife = primary.minLife
  cleaned.maxLife = primary.maxLife
  cleaned.colorStart = primary.color1
  cleaned.colorEnd = primary.color2
  cleaned.color1 = primary.color1
  cleaned.color2 = primary.color2
  cleaned.colorDead = primary.colorDead
  cleaned.coneRadius = primary.coneRadius
  cleaned["cone-radius"] = primary.coneRadius
  cleaned.coneAngle = primary.coneAngle
  cleaned["cone-angle"] = primary.coneAngle
  cleaned.cylinderRadius = primary.cylinderRadius
  cleaned["cylinder-radius"] = primary.cylinderRadius
  cleaned.cylinderHeight = primary.cylinderHeight
  cleaned["cylinder-height"] = primary.cylinderHeight
  cleaned.sphereRadius = primary.sphereRadius
  cleaned["sphere-radius"] = primary.sphereRadius
  cleaned.hemisphericRadius = primary.hemisphericRadius
  cleaned["hemispheric-radius"] = primary.hemisphericRadius
  cleaned.speedLimitEnabled = primary.speedLimitEnabled
  cleaned["speed-limit"] = primary.speedLimitEnabled
  cleaned.speedLimitDamping = primary.speedLimitDamping
  cleaned["speed-limit-damping"] = primary.speedLimitDamping
  cleaned.multiColor = primary.multiColor
  cleaned.useColorGradient = primary.useColorGradient
  cleaned.colorGradientSteps = [...primary.colorGradientSteps]
  cleaned.useRampGradient = primary.useRampGradient
  cleaned.rampColor = primary.rampColor
  cleaned.rampColorSteps = [...(primary.rampColorSteps ?? [])]
  cleaned.rampGradientSteps = [...primary.rampGradientSteps]
  cleaned.colorRemapGradients = [...(primary.colorRemapGradients ?? [])]
  cleaned.speedLimitSteps = [...primary.speedLimitSteps]
  cleaned.sizeGradientSteps = [...primary.sizeGradientSteps]
  cleaned.preWarmCycles = primary.preWarmCycles
  cleaned.preWarmStepOffset = primary.preWarmStepOffset
  cleaned.minInitialRotation = primary.minAngle
  cleaned.maxInitialRotation = primary.maxAngle
  cleaned.emitterPosition = [...primary.emitterPosition]
  cleaned.coneRadiusRange = primary.coneRadiusRange
  cleaned.coneHeightRange = primary.coneHeightRange
  cleaned.emitFromSpawnPointOnly = primary.emitFromSpawnPointOnly
  cleaned.directionRandomizer = primary.directionRandomizer
  cleaned.cylinderRadiusRange = primary.cylinderRadiusRange
  cleaned.sphereRadiusRange = primary.sphereRadiusRange
  cleaned.hemisphericRadiusRange = primary.hemisphericRadiusRange
  cleaned.minEmitBox = [...primary.minEmitBox]
  cleaned.maxEmitBox = [...primary.maxEmitBox]
  cleaned.minDirection = [...primary.minDirection]
  cleaned.maxDirection = [...primary.maxDirection]
  cleaned.useSpriteAnimation = primary.useSpriteAnimation
  cleaned.spriteStartCell = primary.spriteStartCell
  cleaned.spriteEndCell = primary.spriteEndCell
  cleaned.spriteCellSpeed = primary.spriteCellSpeed
  cleaned.spriteRandomStart = primary.spriteRandomStart
  cleaned.noiseType = primary.noiseType
  cleaned.noiseBrightness = primary.noiseBrightness
  cleaned.noiseOctaves = primary.noiseOctaves
  cleaned.noisePersistence = primary.noisePersistence
  cleaned.noiseAnimationSpeed = primary.noiseAnimationSpeed
  cleaned.fluidRender = primary.fluidRender
  cleaned.fluidColor = primary.fluidColor
  const isChildRole =
    prevProps?.particleRole === "particle" || prevProps?.particleRole === "particle-data"
  cleaned.emitting = isChildRole
    ? (prevProps?.emitting !== undefined ? Boolean(prevProps.emitting) : true)
    : (primary.emitting ?? true)
  cleaned.followMeshId = isChildRole
    ? (typeof prevProps?.followMeshId === "string" ? prevProps.followMeshId : "")
    : (primary.followMeshId ?? "")
  return cleaned
}

export function readCarouselGroupsFromProps(
  props: Record<string, unknown> | undefined,
): CarouselObjectGroup[] {
  const p = props ?? {}
  const count = Math.trunc(asNum(p.groupCount, 0))
  if (count > 0) {
    const groups: CarouselObjectGroup[] = []
    for (let i = 0; i < count; i += 1) {
      const k = i + 1
      const rawKind = p[`group:${k}:perspectiveKind`]
      const perspectiveKind: 0 | 1 | 2 = rawKind === 1 ? 1 : rawKind === 2 ? 2 : 0
      const rawVals = p[`group:${k}:perspectiveValues`]
      const perspectiveValues = Array.isArray(rawVals)
        ? rawVals.filter((v): v is number => typeof v === "number" && Number.isFinite(v))
        : []
      groups.push({
        id: `group-${k}`,
        name: asStr(p[`group:${k}:name`], `物体组${k}`),
        targetIds: asStrList(p[`group:${k}:targets`]),
        perspectiveKind,
        perspectiveValues,
      })
    }
    return groups
  }
  return [
    {
      id: "group-1",
      name: "物体组1",
      targetIds: asStrList(p.targetNodeIds ?? p["target-uids"]),
      perspectiveKind: 0,
      perspectiveValues: [],
    },
  ]
}

export function writeCarouselGroupsToProps(
  prevProps: Record<string, unknown> | undefined,
  groups: CarouselObjectGroup[],
): Record<string, unknown> {
  const safeGroups =
    groups.length > 0
      ? groups
      : [{ id: "group-1", name: "物体组1", targetIds: [], perspectiveKind: 0 as const, perspectiveValues: [] }]
  const cleaned: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(prevProps ?? {})) {
    if (!/^group:\d+:/.test(key)) {
      cleaned[key] = val
    }
  }
  cleaned.groupCount = safeGroups.length
  const flatTargets: string[] = []
  const seen = new Set<string>()
  safeGroups.forEach((group, idx) => {
    const k = idx + 1
    cleaned[`group:${k}:name`] = group.name
    cleaned[`group:${k}:targets`] = [...group.targetIds]
    cleaned[`group:${k}:perspectiveKind`] = group.perspectiveKind ?? 0
    cleaned[`group:${k}:perspectiveValues`] = [...(group.perspectiveValues ?? [])]
    for (const id of group.targetIds) {
      if (id && !seen.has(id)) {
        seen.add(id)
        flatTargets.push(id)
      }
    }
  })
  cleaned.targetNodeIds = flatTargets
  cleaned["target-uids"] = flatTargets.join(",")
  return cleaned
}

export function createAutoClipAnimationChildNode(
  modelNode: TwinSceneNode,
  makeId: () => string,
  clipNames?: readonly string[],
): TwinSceneNode {
  const validClips = (clipNames ?? []).map((c) => c.trim()).filter(Boolean)
  const firstClip = validClips[0]
  return {
    id: `node-${makeId()}`,
    name: "GLTF 剪辑动画",
    parentId: modelNode.id,
    kind: "transformGroup",
    visible: true,
    selectable: true,
    highlightOnPick: false,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      kitPieceType: "animation",
      enable: true,
      targetNodeId: modelNode.id,
      "target-id": modelNode.id,
      clipIndex: 0,
      ...(firstClip ? { clipName: firstClip, activeClip: firstClip } : {}),
      ...(validClips.length > 0 ? { animationClips: validClips } : {}),
      "animation-from": 0,
      "animation-to": 0,
      "animation-count-frame": 30,
      playAnimation: false,
      "play-animation": false,
      animationLoop: true,
      "animation-loop": true,
      animationSpeed: 1,
      "animation-speed": 1,
      animationSubframes: false,
      "animation-subframes": false,
    },
  }
}

export function isTwinFxOrScenePreset(preset: Partial<Twin3DPreset>): boolean {
  return preset.twinCategory === "effect" || preset.twinCategory === "scene"
}

function resolveSelectedParentNode(
  scene: EditableScene,
  selectedTwinTarget: TwinSelectedTarget,
  selectedIds: string[],
): TwinSceneNode | undefined {
  const nodes = scene.nodes ?? []
  if (selectedTwinTarget?.kind === "node") {
    return nodes.find(
      (n) => n.id === selectedTwinTarget.id || n.props?.sourceLayerId === selectedTwinTarget.id,
    )
  }
  const cuboidId =
    selectedTwinTarget?.kind === "cuboid"
      ? selectedTwinTarget.id
      : selectedIds.length > 0
        ? selectedIds[0]
        : undefined
  if (!cuboidId) return undefined
  return nodes.find((n) => n.id === cuboidId || n.props?.sourceLayerId === cuboidId)
}

/**
 * Resolves library model containers (`model-manager-v2`) or internal sub-nodes (`piece-group`,
 * `inline-library-mesh`, `inline-primitive-leaf`, child `animation` clips) to their owning movable
 * `model-piece-v2` / `gltfModel` instance so vehicles and characters always bind cleanly to
 * `特效 > 路径动画` regardless of which node in the library subtree was selected or dropped onto.
 */
export function resolvePathAnimationTargetNode(
  node: TwinSceneNode | undefined,
  allNodes: readonly TwinSceneNode[],
): TwinSceneNode | undefined {
  if (!node) return undefined
  const kpt = typeof node.props?.kitPieceType === "string" ? node.props.kitPieceType : ""
  if (kpt === "model-manager-v2") {
    for (const cid of node.children ?? []) {
      const child = allNodes.find(
        (n) => n.id === cid && n.props?.kitPieceType === "model-piece-v2",
      )
      if (child) return child
    }
    const fallbackPiece = allNodes.find(
      (n) => n.parentId === node.id && n.props?.kitPieceType === "model-piece-v2",
    )
    return fallbackPiece ?? node
  }
  if (
    kpt === "piece-group" ||
    kpt === "inline-library-mesh" ||
    kpt === "inline-primitive-leaf" ||
    kpt === "animation"
  ) {
    const gltfRootId = typeof node.props?.gltfRootId === "string" ? node.props.gltfRootId : ""
    if (gltfRootId) {
      const rootNode = allNodes.find((n) => n.id === gltfRootId)
      if (rootNode) return rootNode
    }
    let cursor: TwinSceneNode | undefined = node
    for (let depth = 0; depth < 8 && cursor?.parentId; depth += 1) {
      const parent = allNodes.find((n) => n.id === cursor!.parentId)
      if (!parent || isFolderGroupNode(parent)) break
      const pkpt = typeof parent.props?.kitPieceType === "string" ? parent.props.kitPieceType : ""
      if (pkpt === "model-piece-v2" || parent.kind === "gltfModel") {
        return parent
      }
      cursor = parent
    }
  }
  return node
}

export interface DetectedWalkAnimationClips {
  isWalkCapable: boolean
  idleNode?: TwinSceneNode
  walkNode?: TwinSceneNode
  runNode?: TwinSceneNode
}

/**
 * Inspects a target 3D node's direct `animation` clip children (`idle`, `walk`, `run`) to
 * determine whether `特效 > 路径动画` should upgrade to `walk-animation` with auto-bound blending.
 */
export function detectWalkAnimationClips(
  targetNode: TwinSceneNode,
  allNodes: readonly TwinSceneNode[],
): DetectedWalkAnimationClips {
  const animChildren = allNodes.filter(
    (n) => n.parentId === targetNode.id && n.props?.kitPieceType === "animation",
  )
  const clipLabel = (n: TwinSceneNode): string => {
    const raw =
      (typeof n.props?.["animation-name"] === "string" && n.props["animation-name"]) ||
      (typeof n.props?.activeClip === "string" && n.props.activeClip) ||
      n.name
    return raw.trim().toLowerCase()
  }
  const pickClip = (token: string): TwinSceneNode | undefined =>
    animChildren.find((n) => clipLabel(n) === token) ??
    animChildren.find((n) => clipLabel(n).includes(token))

  const idleNode = pickClip("idle")
  const walkNode = pickClip("walk")
  const runNode = pickClip("run")
  const isWalkCapable =
    targetNode.props?.pathAnimationType === "walk" || Boolean(walkNode)
  return { isWalkCapable, idleNode, walkNode, runNode }
}

function isFolderGroupNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return Boolean(node.props?.isBuiltinGroup) || typeof node.props?.folderRole === "string"
}

/** ShanHaiBi `T8` (3D transform / model / mesh / primitive node). */
export function isTransformNodeT8(
  node: TwinSceneNode | undefined,
  _allNodes?: TwinSceneNode[],
): boolean {
  if (!node) return false
  if (BLOCKED_FX_PARENT_IDS.has(node.id)) return false
  if (isFolderGroupNode(node)) return false
  if (!T8_NODE_KINDS.has(node.kind)) return false
  const kitPiece = typeof node.props?.kitPieceType === "string" ? node.props.kitPieceType : ""
  if (kitPiece && NON_T8_PIECES.has(kitPiece)) return false
  return true
}

/** ShanHaiBi `Kc` base component (3D objects, lights, markers, water, terrain, `ao-region`, etc.). */
export function isNodeKc(
  node: TwinSceneNode | undefined,
  _allNodes?: TwinSceneNode[],
): boolean {
  if (!node) return false
  if (BLOCKED_FX_PARENT_IDS.has(node.id)) return false
  if (isFolderGroupNode(node)) return false
  if (NON_KC_KINDS.has(node.kind)) return false
  const kitPiece = typeof node.props?.kitPieceType === "string" ? node.props.kitPieceType : ""
  if (kitPiece && NON_KC_PIECES.has(kitPiece)) return false
  return true
}

/** ShanHaiBi `gw` physics-capable 3D component. */
export function isPhysicsCapableGw(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  if (BLOCKED_FX_PARENT_IDS.has(node.id)) return false
  if (isFolderGroupNode(node)) return false
  if (!PHYSICS_GW_KINDS.has(node.kind)) return false
  const kitPiece = typeof node.props?.kitPieceType === "string" ? node.props.kitPieceType : ""
  if (kitPiece && NON_T8_PIECES.has(kitPiece)) return false
  return true
}

/** ShanHaiBi `HJ` mesh node supporting `convex-hull` / `mesh` physics collider shapes. */
export function isMeshForPhysicsShape(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return node.kind === "primitive" || node.kind === "instancedMesh"
}

/** Mesh-tree target choice for carousel groups and particle `follow-mesh`. */
export function isMeshTreeChoice(node: TwinSceneNode | undefined): boolean {
  return isTransformNodeT8(node)
}

export function isPhysicsEnabledOnNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  if (node.physics) return Boolean(node.physics.enabled)
  return Boolean(node.props?.enablePhysics ?? node.props?.["enable-physics"])
}

function resolveConstraintBodyAId(node: TwinSceneNode): string {
  if (node.constraint?.bodyANodeId !== undefined) {
    return node.constraint.bodyANodeId
  }
  const raw = node.props?.bodyANodeId ?? node.props?.["body-a-id"]
  return typeof raw === "string" && raw !== "none" ? raw : ""
}

export function hasAncestorEnablePhysics(
  node: TwinSceneNode | undefined,
  allNodes: TwinSceneNode[],
): boolean {
  if (!node) return false
  const byId = new Map(allNodes.map((n) => [n.id, n]))
  const visited = new Set<string>([node.id])
  let curParentId = node.parentId
  while (curParentId && !visited.has(curParentId)) {
    visited.add(curParentId)
    const parent = byId.get(curParentId)
    if (!parent) break
    if (isPhysicsEnabledOnNode(parent)) return true
    curParentId = parent.parentId
  }
  return false
}

export function hasUnboundConstraintChild(
  node: TwinSceneNode | undefined,
  allNodes: TwinSceneNode[],
): boolean {
  if (!node) return false
  return allNodes.some(
    (child) =>
      child.parentId === node.id &&
      child.props?.kitPieceType === "physics-constraint" &&
      resolveConstraintBodyAId(child).trim().length === 0,
  )
}

export function getPhysicsCandidateNodes(
  allNodes: TwinSceneNode[],
  excludeNodeId?: string,
): TwinSceneNode[] {
  return allNodes.filter((n) => n.id !== excludeNodeId && isPhysicsEnabledOnNode(n))
}

function collectDescendantIds(rootId: string, allNodes: TwinSceneNode[]): Set<string> {
  const out = new Set<string>()
  const queue = [rootId]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const candidate of allNodes) {
      if (candidate.parentId === cur && !out.has(candidate.id)) {
        out.add(candidate.id)
        queue.push(candidate.id)
      }
    }
  }
  return out
}

function readNodePhysicsFields(node: TwinSceneNode) {
  const p = node.props ?? {}
  return {
    enabled: node.physics ? Boolean(node.physics.enabled) : Boolean(p.enablePhysics ?? p["enable-physics"]),
    dynamic: node.physics?.dynamic !== undefined ? Boolean(node.physics.dynamic) : Boolean(p.dynamic ?? true),
    disableSync: node.physics?.disableSync !== undefined
      ? Boolean(node.physics.disableSync)
      : Boolean(p.disableSync ?? p["disable-sync"] ?? true),
    mass: node.physics?.mass ?? asNum(p.mass, 0),
    shape:
      node.physics?.shape ??
      asStr(p.physicsShape ?? p.shape, "box"),
  }
}

export function applyNodePhysicsPatch(
  nodes: TwinSceneNode[],
  nodeId: string,
  patch: {
    enabled?: boolean
    dynamic?: boolean
    disableSync?: boolean
    mass?: number
    shape?: string
  },
): TwinSceneNode[] {
  const target = nodes.find((n) => n.id === nodeId)
  if (!target) return nodes
  const prev = readNodePhysicsFields(target)
  const ancestorLocked = hasAncestorEnablePhysics(target, nodes)
  const nextEnabled = ancestorLocked ? false : (patch.enabled ?? prev.enabled)
  const unboundLock = hasUnboundConstraintChild(target, nodes)
  const nextDynamic = unboundLock ? false : (patch.dynamic ?? prev.dynamic)
  const nextDisableSync = nextEnabled ? (patch.disableSync ?? prev.disableSync) : false
  const nextMass = patch.mass !== undefined ? Math.max(0, patch.mass) : prev.mass
  const nextShape = patch.shape ?? prev.shape

  const descendantIds = nextEnabled ? collectDescendantIds(nodeId, nodes) : new Set<string>()
  const disabledIds = new Set<string>()
  if (!nextEnabled) disabledIds.add(nodeId)
  for (const id of descendantIds) disabledIds.add(id)

  let nextNodes = nodes.map((n) => {
    if (n.id === nodeId) {
      const nextPhysics = {
        enabled: nextEnabled,
        dynamic: nextDynamic,
        disableSync: nextDisableSync,
        mass: nextMass,
        shape: nextShape,
      }
      return {
        ...n,
        physics: nextPhysics,
        props: {
          ...n.props,
          enablePhysics: nextEnabled,
          "enable-physics": nextEnabled,
          dynamic: nextDynamic,
          disableSync: nextDisableSync,
          "disable-sync": nextDisableSync,
          mass: nextMass,
          physicsShape: nextShape,
        },
      }
    }
    if (descendantIds.has(n.id) && isPhysicsEnabledOnNode(n)) {
      const dPrev = readNodePhysicsFields(n)
      const dPhysics = { ...dPrev, enabled: false }
      return {
        ...n,
        physics: dPhysics,
        props: {
          ...n.props,
          enablePhysics: false,
          "enable-physics": false,
        },
      }
    }
    if (n.props?.kitPieceType === "physics-constraint" && disabledIds.has(resolveConstraintBodyAId(n))) {
      return {
        ...n,
        constraint: n.constraint
          ? { ...n.constraint, bodyANodeId: "" }
          : {
              constraintType: asStr(n.props?.constraintType, "hinge"),
              bodyANodeId: "",
              bodyBNodeId: n.parentId ?? "",
              minAngleDeg: asNum(n.props?.minAngle, 0),
              maxAngleDeg: asNum(n.props?.maxAngle, 0),
              distance: asNum(n.props?.distance, 0),
              enabled: true,
            },
        props: {
          ...n.props,
          bodyANodeId: "",
          "body-a-id": "",
        },
      }
    }
    return n
  })

  // Any physics parent whose constraint lost its bodyA must be forced static (`dynamic = false`)
  const newlyUnboundParents = new Set<string>()
  for (const c of nextNodes) {
    if (
      c.props?.kitPieceType === "physics-constraint" &&
      c.parentId &&
      resolveConstraintBodyAId(c).length === 0
    ) {
      newlyUnboundParents.add(c.parentId)
    }
  }
  if (newlyUnboundParents.size > 0) {
    nextNodes = nextNodes.map((n) => {
      if (!newlyUnboundParents.has(n.id)) return n
      const cur = readNodePhysicsFields(n)
      if (!cur.dynamic) return n
      return {
        ...n,
        physics: { ...cur, dynamic: false },
        props: { ...n.props, dynamic: false },
      }
    })
  }
  return nextNodes
}

export function applyConstraintBodyAChange(
  nodes: TwinSceneNode[],
  constraintId: string,
  nextBodyAId: string,
): TwinSceneNode[] {
  const normalizedBodyA = nextBodyAId === "none" ? "" : nextBodyAId.trim()
  const constraintNode = nodes.find((n) => n.id === constraintId)
  if (!constraintNode) return nodes
  const parentId = constraintNode.constraint?.bodyBNodeId || constraintNode.parentId || ""

  return nodes.map((n) => {
    if (n.id === constraintId) {
      return {
        ...n,
        constraint: n.constraint
          ? { ...n.constraint, bodyANodeId: normalizedBodyA }
          : {
              constraintType: asStr(n.props?.constraintType, "hinge"),
              bodyANodeId: normalizedBodyA,
              bodyBNodeId: parentId,
              minAngleDeg: asNum(n.props?.minAngle, 0),
              maxAngleDeg: asNum(n.props?.maxAngle, 0),
              distance: asNum(n.props?.distance, 0),
              enabled: true,
            },
        props: {
          ...n.props,
          bodyANodeId: normalizedBodyA,
          "body-a-id": normalizedBodyA,
        },
      }
    }
    if (normalizedBodyA.length === 0 && n.id === parentId) {
      const cur = readNodePhysicsFields(n)
      return {
        ...n,
        physics: { ...cur, dynamic: false },
        props: { ...n.props, dynamic: false },
      }
    }
    return n
  })
}

function isInvalidEffectParentNode(
  node: TwinSceneNode | undefined,
  allNodes: TwinSceneNode[],
): boolean {
  return !isNodeKc(node, allNodes)
}

export function computePathAnimationTotalFrames(
  waypoints: readonly TwinVector3[],
  animFps = 30,
  closed = false,
): number {
  const valid = waypoints.filter(
    (p) => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]),
  )
  if (valid.length < 2) return 5305
  let totalLen = 0
  for (let i = 1; i < valid.length; i += 1) {
    const a = valid[i - 1]!
    const b = valid[i]!
    totalLen += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  }
  if (closed && valid.length >= 3) {
    const a = valid[valid.length - 1]!
    const b = valid[0]!
    totalLen += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  }
  const safeFps = Number.isFinite(animFps) && animFps > 0 ? animFps : 30
  return Math.max(2, Math.round(Math.max(0.1, totalLen) * safeFps))
}

export function syncPathAnimationFramesOnWaypointsChange(
  prevProps: Record<string, unknown> | undefined,
  nextWaypoints: TwinVector3[],
): Record<string, unknown> {
  const animFps = asNum(prevProps?.animFps, 30)
  const closed = Boolean(
    prevProps?.closed ?? prevProps?.closedLoop ?? prevProps?.["closed-loop"] ?? false,
  )
  const prevTotal = asNum(prevProps?.totalFrames, 5305)
  const prevEnd = asNum(prevProps?.endFrame ?? prevProps?.["end-frame"], prevTotal)
  const prevStart = asNum(prevProps?.startFrame ?? prevProps?.["start-frame"], 0)
  const nextTotal = computePathAnimationTotalFrames(nextWaypoints, animFps, closed)
  const wasFullEnd = Math.abs(prevEnd - prevTotal) <= 1 || prevEnd > nextTotal
  const nextEnd = wasFullEnd ? nextTotal : Math.max(Math.min(prevStart, nextTotal), prevEnd)
  const nextStart = Math.min(prevStart, nextEnd)
  return {
    waypoints: nextWaypoints,
    totalFrames: nextTotal,
    startFrame: nextStart,
    "start-frame": nextStart,
    endFrame: nextEnd,
    "end-frame": nextEnd,
  }
}

export function restorePathAuthoringBaseline(
  prev: TwinSceneDocument,
  pathAuthoring: PathAuthoringState,
): TwinSceneDocument {
  if (!pathAuthoring.initialWaypoints && !pathAuthoring.initialOffset) {
    return prev
  }
  const restorePts = pathAuthoring.initialWaypoints?.map((p) => [...p] as TwinVector3)
  const restoreOffset = pathAuthoring.initialOffset
    ? ([...pathAuthoring.initialOffset] as TwinVector3)
    : undefined
  if (pathAuthoring.kind === "walk-camera") {
    return restorePts
      ? {
          ...prev,
          cameras: (prev.cameras ?? []).map((c) =>
            c.id === pathAuthoring.id ? { ...c, walkPath: restorePts } : c,
          ),
        }
      : prev
  }
  return {
    ...prev,
    nodes: (prev.nodes ?? []).map((n) => {
      if (n.id !== pathAuthoring.id) return n
      const prevProps = n.props ?? {}
      const frameRestore =
        n.kind === "pathAnimation" && restorePts
          ? (() => {
              const synced = syncPathAnimationFramesOnWaypointsChange(prevProps, restorePts)
              const hasInitialTotal =
                typeof pathAuthoring.initialTotalFrames === "number" &&
                Number.isFinite(pathAuthoring.initialTotalFrames)
              const hasInitialEnd =
                typeof pathAuthoring.initialEndFrame === "number" &&
                Number.isFinite(pathAuthoring.initialEndFrame)
              const hasInitialStart =
                typeof pathAuthoring.initialStartFrame === "number" &&
                Number.isFinite(pathAuthoring.initialStartFrame)
              const totalFrames = hasInitialTotal
                ? Math.max(0, pathAuthoring.initialTotalFrames!)
                : (synced.totalFrames as number)
              const endFrame = hasInitialEnd
                ? Math.min(totalFrames, Math.max(0, pathAuthoring.initialEndFrame!))
                : hasInitialTotal
                  ? totalFrames
                  : Math.min(totalFrames, Math.max(0, synced.endFrame as number))
              const startFrame = hasInitialStart
                ? Math.min(endFrame, Math.max(0, pathAuthoring.initialStartFrame!))
                : Math.min(endFrame, Math.max(0, synced.startFrame as number))
              return {
                totalFrames,
                startFrame,
                "start-frame": startFrame,
                endFrame,
                "end-frame": endFrame,
              }
            })()
          : {}
      return {
        ...n,
        props: {
          ...prevProps,
          ...(restorePts ? { waypoints: restorePts } : {}),
          ...(restorePts && "points" in prevProps ? { points: restorePts } : {}),
          ...frameRestore,
          ...(restoreOffset ? { offset: restoreOffset } : {}),
        },
      }
    }),
  }
}

function resolveBindableAnimationChildren(
  parentNode: TwinSceneNode,
  currentNodes: TwinSceneNode[],
  allowUnwrapWrapper: boolean,
): string[] {
  let bindableIds = resolveDirectBindableChildIds(parentNode, currentNodes)
  if (allowUnwrapWrapper && bindableIds.length === 1) {
    let currentWrapper = currentNodes.find((n) => n.id === bindableIds[0])
    for (let depth = 0; depth < 4 && currentWrapper; depth += 1) {
      const isGltfWrapper =
        currentWrapper.props?.gltfSubGroup === true ||
        (currentWrapper.props?.kitPieceType === "source-mesh-group" &&
          typeof currentWrapper.props?.gltfRootId === "string" &&
          currentWrapper.props.gltfRootId.length > 0)
      const nestedIds = resolveDirectBindableChildIds(currentWrapper, currentNodes)
      if (nestedIds.length > 1) {
        bindableIds = nestedIds
        break
      }
      if (nestedIds.length === 1 && isGltfWrapper) {
        currentWrapper = currentNodes.find((n) => n.id === nestedIds[0])
      } else {
        break
      }
    }
  }
  return bindableIds
}

export function resolveDirectT8Children(
  parentNode: TwinSceneNode,
  allNodes: TwinSceneNode[],
): TwinSceneNode[] {
  return allNodes.filter((n) => n.parentId === parentNode.id && isTransformNodeT8(n, allNodes))
}

function resolveDirectBindableChildIds(parentNode: TwinSceneNode, allNodes: TwinSceneNode[]): string[] {
  return resolveDirectT8Children(parentNode, allNodes).map((n) => n.id)
}

export function createChildParticleNode(params: {
  parentManager: TwinSceneNode
  scene: EditableScene
  center: TwinVector3
  size: TwinVector3
  makeId: () => string
  buildLayer: (args: {
    id: string
    name: string
    center: TwinVector3
    size: TwinVector3
    materialId?: string
    nodeExt?: Record<string, unknown>
  }) => EditableLayer
}): { nextScene: EditableScene; childNode: TwinSceneNode; layer: EditableLayer } {
  const { parentManager, scene, center, size, makeId, buildLayer } = params
  const currentNodes = scene.nodes ?? []
  const siblingNames = currentNodes
    .filter((n) => n.parentId === parentManager.id)
    .map((n) => n.name)
  const childName = dedupeIndexedPrefixName("自由粒子", siblingNames)
  const layerId = makeId()
  const childId = `node-${layerId}`
  const inheritedBodies = readParticleBodiesFromProps(parentManager.props)
  const childProps = writeParticleBodiesToProps(
    {
      ...parentManager.props,
      sourceLayerId: layerId,
      kitPieceType: "particle",
      particleRole: "particle",
      emitting: true,
      enable: true,
      followMeshId: "",
      "follow-mesh": "",
    },
    inheritedBodies,
  )
  const layer = buildLayer({
    id: layerId,
    name: childName,
    center,
    size,
    nodeExt: childProps,
  })
  const childNode: TwinSceneNode = {
    id: childId,
    name: childName,
    parentId: parentManager.id,
    kind: "particleSystem",
    visible: true,
    selectable: true,
    highlightOnPick: false,
    position: [...center],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: childProps,
  }
  return {
    nextScene: {
      ...scene,
      cuboids: [...scene.cuboids, layer],
      nodes: appendChildNodeToParent(currentNodes, parentManager.id, childNode),
    },
    childNode,
    layer,
  }
}

/**
 * Propagates updated `particle-manager` body definitions (`粒子主体`) down to existing
 * `自由粒子` / `数据粒子` children while preserving each child's local transform, emitting,
 * followMeshId, role metadata, and reset revision.
 */
export function syncParticleChildrenFromManager(
  nodes: readonly TwinSceneNode[],
  managerId: string,
): TwinSceneNode[] {
  const manager = nodes.find((n) => n.id === managerId)
  if (!manager || !isParticleManagerNode(manager)) return [...nodes]
  const managerBodies = readParticleBodiesFromProps(manager.props)
  return nodes.map((n) => {
    if (
      n.parentId !== managerId ||
      n.kind !== "particleSystem" ||
      (n.props?.particleRole !== "particle" && n.props?.particleRole !== "particle-data")
    ) {
      return n
    }
    const prevProps = n.props ?? {}
    const syncedProps = writeParticleBodiesToProps(
      {
        ...manager.props,
        ...(prevProps.sourceLayerId !== undefined ? { sourceLayerId: prevProps.sourceLayerId } : {}),
        ...(prevProps.kitPieceType !== undefined ? { kitPieceType: prevProps.kitPieceType } : {}),
        particleRole: prevProps.particleRole,
        ...(prevProps.canRemove !== undefined ? { canRemove: prevProps.canRemove } : {}),
        ...(prevProps.dataParticleKey !== undefined ? { dataParticleKey: prevProps.dataParticleKey } : {}),
        ...(prevProps.fromDataLayer !== undefined ? { fromDataLayer: prevProps.fromDataLayer } : {}),
        ...(prevProps.particleManagerId !== undefined
          ? { particleManagerId: prevProps.particleManagerId }
          : {}),
        emitting: prevProps.emitting !== undefined ? prevProps.emitting : true,
        enable: prevProps.enable !== undefined ? prevProps.enable : true,
        followMeshId: prevProps.followMeshId ?? "",
        "follow-mesh": prevProps["follow-mesh"] ?? prevProps.followMeshId ?? "",
        ...(prevProps.particleResetRevision !== undefined
          ? { particleResetRevision: prevProps.particleResetRevision }
          : {}),
        ...(prevProps.fxResetRevision !== undefined
          ? { fxResetRevision: prevProps.fxResetRevision }
          : {}),
      },
      managerBodies,
    )
    return { ...n, props: syncedProps }
  })
}

export function canDragTwinNode(node: TwinSceneNode, allNodes: TwinSceneNode[]): boolean {
  if (!canDragMap3dNode(node)) return false
  if (BLOCKED_FX_PARENT_IDS.has(node.id) || isFolderGroupNode(node)) return false
  const kpt = node.props?.kitPieceType
  if (
    node.kind === "panorama" ||
    node.kind === "pathAnimation" ||
    node.kind === "layerAnimation" ||
    node.kind === "explodeAnimation" ||
    node.kind === "carouselAnimation" ||
    node.kind === "particleSystem" ||
    kpt === "physics-constraint" ||
    kpt === "animation" ||
    kpt === "model-piece-v2" ||
    kpt === "piece-group" ||
    kpt === "inline-library-mesh" ||
    kpt === "inline-primitive-leaf" ||
    kpt === "model-path" ||
    kpt === "pbr-material-proxy" ||
    kpt === "terrain-material-layer" ||
    kpt === "water-producer"
  ) {
    return false
  }
  const parent = node.parentId ? allNodes.find((n) => n.id === node.parentId) : undefined
  if (!parent) return true
  if (
    parent.props?.folderRole === "particles" ||
    parent.props?.folderRole === "animations" ||
    parent.props?.folderRole === "panorama"
  ) {
    return false
  }
  return true
}

export function canReparentTwinNode(
  sourceNode: TwinSceneNode,
  targetParentNode: TwinSceneNode | undefined,
  allNodes: TwinSceneNode[],
): boolean {
  if (!canDragTwinNode(sourceNode, allNodes)) return false
  if (!targetParentNode) return false
  if (!canDropIntoMap3dNode(targetParentNode)) return false
  if (sourceNode.id === targetParentNode.id) return false
  if (BLOCKED_FX_PARENT_IDS.has(targetParentNode.id)) {
    return targetParentNode.id === "group-scene"
  }
  const folderRole = targetParentNode.props?.folderRole
  if (
    folderRole === "particles" ||
    folderRole === "animations" ||
    folderRole === "functionalAreas" ||
    folderRole === "lights" ||
    folderRole === "panorama" ||
    folderRole === "surface"
  ) {
    return false
  }
  const targetKit = typeof targetParentNode.props?.kitPieceType === "string" ? targetParentNode.props.kitPieceType : ""
  if (
    targetParentNode.kind === "panorama" ||
    targetParentNode.kind === "water" ||
    targetParentNode.kind === "shallowWater" ||
    targetParentNode.kind === "terrain" ||
    targetParentNode.kind === "materialBrush" ||
    targetParentNode.kind === "pathAnimation" ||
    targetParentNode.kind === "layerAnimation" ||
    targetParentNode.kind === "explodeAnimation" ||
    targetParentNode.kind === "carouselAnimation" ||
    targetParentNode.kind === "particleSystem" ||
    targetKit === "model-manager-v2" ||
    targetKit === "model-piece-v2" ||
    targetKit === "piece-group" ||
    targetKit === "inline-library-mesh" ||
    targetKit === "inline-primitive-leaf" ||
    targetKit === "model-path" ||
    targetKit === "animation" ||
    targetKit === "pbr-material-proxy" ||
    targetKit === "terrain-material-layer" ||
    targetKit === "water-producer" ||
    NON_T8_PIECES.has(targetKit)
  ) {
    return false
  }
  const descendants = collectDescendantIds(sourceNode.id, allNodes)
  if (descendants.has(targetParentNode.id)) return false
  return (
    isTransformNodeT8(targetParentNode, allNodes) ||
    targetParentNode.props?.folderRole === "models" ||
    targetParentNode.props?.folderRole === "modelLayer"
  )
}

/** ShanHaiBi v4.7.14 `灯光` (`volumetricLayer`) folder node predicate. */
export function isLightsFolderNode(node: TwinSceneNode | undefined): boolean {
  if (!node || node.kind !== "transformGroup") return false
  return (
    node.props?.folderRole === "lights" ||
    node.id === "group-lights" ||
    node.props?.kitPieceType === "volumetric-layer"
  )
}

/** ShanHaiBi v4.7.14 `功能区域` (`子组件组`) folder node predicate. */
export function isFunctionalAreasFolderNode(node: TwinSceneNode | undefined): boolean {
  if (!node || node.kind !== "transformGroup") return false
  return (
    node.props?.folderRole === "functionalAreas" ||
    node.id === "group-functional-areas"
  )
}

/** ShanHaiBi v4.7.14 `动画层` (`子组件组`) folder node predicate. */
export function isAnimationsFolderNode(node: TwinSceneNode | undefined): boolean {
  if (!node || node.kind !== "transformGroup") return false
  return (
    node.props?.folderRole === "animations" ||
    node.id === "group-animations"
  )
}

/** ShanHaiBi v4.7.14 `粒子特效` (`子组件组`) folder node predicate. */
export function isParticlesFolderNode(node: TwinSceneNode | undefined): boolean {
  if (!node || node.kind !== "transformGroup") return false
  return (
    node.props?.folderRole === "particles" ||
    node.id === "group-particles"
  )
}

/** ShanHaiBi v4.7.14 physics constraint node predicate (`铰链/球和套接/距离/棱柱/滑动约束`). */
export function isPhysicsConstraintNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return node.props?.kitPieceType === "physics-constraint" || Boolean(node.constraint)
}

/** ShanHaiBi v4.7.14 `粒子组` manager node predicate (`particleSystem` parent, not child `自由粒子`/`数据粒子`). */
export function isParticleManagerNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return (
    node.kind === "particleSystem" &&
    node.props?.particleRole !== "particle" &&
    node.props?.particleRole !== "particle-data"
  )
}

/** ShanHaiBi v4.7.14 `自由粒子` child node predicate (`particleSystem` manual child emitter). */
export function isParticleChildNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return node.kind === "particleSystem" && node.props?.particleRole === "particle"
}

/** ShanHaiBi v4.7.14 `数据粒子` child node predicate (`particleSystem` data-driven child emitter). */
export function isParticleDataChildNode(node: TwinSceneNode | undefined): boolean {
  if (!node) return false
  return node.kind === "particleSystem" && node.props?.particleRole === "particle-data"
}

/**
 * ShanHaiBi v4.7.14 builtin default `鸟瞰相机` (`cam-main`) predicate.
 * Builtin default camera cannot be deleted even when another camera is set as main.
 */
export function isBuiltinDefaultCamera(
  cam: Pick<TwinCameraDef, "id" | "kind"> | undefined,
  allCameras?: readonly TwinCameraDef[],
): boolean {
  if (!cam) return true
  if (cam.id === "cam-main") return true
  if (allCameras && allCameras.length <= 1) return true
  return false
}

/**
 * ShanHaiBi v4.7.14 camera deletion rule:
 * - Default builtin `鸟瞰相机` (`cam-main`) is NEVER deletable.
 * - Any user-added camera is ALWAYS deletable (even when currently active main camera).
 */
export function canDeleteTwinCamera(
  cam: Pick<TwinCameraDef, "id" | "kind"> | undefined,
  allCameras?: readonly TwinCameraDef[],
): boolean {
  if (!cam) return false
  return !isBuiltinDefaultCamera(cam, allCameras)
}

/**
 * ShanHaiBi v4.7.14 3D gizmo mode matrix for `3d编辑 > 场景` targets.
 * - `pointLight` supports `["translate"]` (interactive 3D translate arrows stay active,
 *   while `.gizmo-control` mode switcher is hidden since there is only 1 mode).
 * - `spotLight`, `walk` & `fps` cameras support `["translate", "rotate"]`.
 * - `ao-region` supports `["translate", "scale"]`.
 * - Folders (`group-lights`, `group-functional-areas`) & `arcRotate`/`follow`/`thirdPerson` cameras return `[]`.
 * Returns `null` when the target is not a `场景` component so other toolbars/gizmos handle it.
 */
export function getSceneTargetGizmoModes(
  scene: Pick<EditableScene, "nodes" | "cameras">,
  selectedTwinTarget: TwinSelectedTarget | null | undefined,
  selectedIds: readonly string[] = [],
): readonly ("translate" | "rotate" | "scale")[] | null {
  if (selectedTwinTarget?.kind === "camera") {
    const cam = scene.cameras?.find((c) => c.id === selectedTwinTarget.id)
    if (!cam) return []
    return cam.kind === "walk" || cam.kind === "fps" ? ["translate", "rotate"] : []
  }
  const targetId =
    selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
      ? selectedTwinTarget.id
      : selectedIds[0]
  if (!targetId) return null
  const node = scene.nodes?.find(
    (n) =>
      n.id === targetId ||
      n.props?.cuboidId === targetId ||
      n.props?.sourceLayerId === targetId,
  )
  if (!node) return null
  if (
    isLightsFolderNode(node) ||
    isFunctionalAreasFolderNode(node) ||
    isAnimationsFolderNode(node) ||
    isParticlesFolderNode(node)
  ) {
    return []
  }
  if (node.kind === "spotLight") {
    return ["translate", "rotate"]
  }
  if (node.kind === "pointLight") {
    return ["translate"]
  }
  if (node.props?.kitPieceType === "ao-region") {
    return ["translate", "scale"]
  }
  if (
    node.kind === "pathAnimation" ||
    node.kind === "layerAnimation" ||
    node.kind === "explodeAnimation" ||
    node.kind === "carouselAnimation" ||
    isParticleManagerNode(node)
  ) {
    return []
  }
  if (isParticleChildNode(node)) {
    return ["translate"]
  }
  if (isParticleDataChildNode(node)) {
    return []
  }
  if (isPhysicsConstraintNode(node)) {
    return ["translate", "rotate", "scale"]
  }
  return null
}

export function canDeleteTwinNode(
  node: TwinSceneNode | undefined,
  pathAuthoring: PathAuthoringState | null | undefined,
  allNodes?: readonly TwinSceneNode[],
  surfaceAuthoring?: { nodeId?: string } | null,
): boolean {
  if (!node) return false
  if (
    node.id === "__scene_meta__" ||
    node.id === "__sky_meta__" ||
    node.id.startsWith("__cam_meta_")
  ) {
    return false
  }
  if (!canDeleteMap3dNode(node)) return false
  const isDeletableSceneFolder =
    (node.kind === "transformGroup" &&
      (node.props?.folderRole === "panorama" ||
        node.id === "group-panorama" ||
        node.name === "全景层")) ||
    isLightsFolderNode(node) ||
    isFunctionalAreasFolderNode(node) ||
    isAnimationsFolderNode(node) ||
    isParticlesFolderNode(node)
  if (!isDeletableSceneFolder && (BLOCKED_FX_PARENT_IDS.has(node.id) || isFolderGroupNode(node))) {
    return false
  }
  if (pathAuthoring && pathAuthoring.kind === "node") {
    if (pathAuthoring.id === node.id) {
      return false
    }
    if (allNodes) {
      let curPid = allNodes.find((n) => n.id === pathAuthoring.id)?.parentId
      const seen = new Set<string>([pathAuthoring.id])
      for (let depth = 0; depth < 12 && curPid && !seen.has(curPid); depth += 1) {
        if (curPid === node.id) {
          return false
        }
        seen.add(curPid)
        curPid = allNodes.find((n) => n.id === curPid)?.parentId
      }
    }
  }
  if (surfaceAuthoring?.nodeId && surfaceAuthoring.nodeId === node.id) {
    return false
  }
  if (
    (node.props?.gltfSubMesh === true && node.props?.userLinkedInstance !== true) ||
    node.props?.gltfSubGroup === true
  ) {
    return false
  }
  const kpt = node.props?.kitPieceType
  if (kpt === "source-mesh-group" && typeof node.props?.gltfRootId === "string" && node.props.gltfRootId) {
    return false
  }
  if (node.props?.canRemove === false || isParticleDataChildNode(node)) {
    return false
  }
  if (
    kpt === "animation" ||
    kpt === "piece-group" ||
    kpt === "inline-library-mesh" ||
    kpt === "inline-primitive-leaf" ||
    kpt === "pbr-material-proxy" ||
    kpt === "particle-data"
  ) {
    return false
  }
  if (allNodes && node.parentId) {
    let curPid: string | undefined = node.parentId
    let curId = node.id
    for (let depth = 0; depth < 8 && curPid && curPid !== curId; depth += 1) {
      const parent = allNodes.find((n) => n.id === curPid)
      if (!parent) break
      if (parent.props?.kitPieceType === "piece-group" || parent.props?.gltfSubGroup === true) {
        return false
      }
      curId = parent.id
      curPid = parent.parentId
    }
  }
  if (kpt === "terrain-material-layer" && allNodes && node.parentId) {
    const parent = allNodes.find((n) => n.id === node.parentId)
    if (parent?.props?.kitPieceType === "pbr-material-proxy" && parent.parentId) {
      const grandParent = allNodes.find((n) => n.id === parent.parentId)
      if (grandParent?.kind === "materialBrush" || grandParent?.kind === "terrain") {
        const siblingLayers = allNodes.filter(
          (n) =>
            n.parentId === parent.id &&
            n.props?.kitPieceType === "terrain-material-layer",
        )
        if (siblingLayers.length <= 1) {
          return false
        }
      }
    }
  }
  if (node.props?.particleRole === "particle-data" || node.props?.canRemove === false) return false
  return true
}

function appendChildNodeToParent(
  nodes: TwinSceneNode[],
  parentId: string,
  childNode: TwinSceneNode,
): TwinSceneNode[] {
  const next = nodes.map((n) => {
    if (n.id !== parentId) return n
    const children = n.children?.includes(childNode.id)
      ? n.children
      : [...(n.children ?? []), childNode.id]
    return { ...n, children }
  })
  return [...next, childNode]
}

export type TwinFxOrSceneCreationResult =
  | {
      ok: true
      nextScene: EditableScene
      selectedTwinTarget: TwinSelectedTarget
      selectedLayerIds: string[]
      pathAuthoring?: PathAuthoringState
      particleAuthoring?: ParticleAuthoringState
      message: string
    }
  | {
      ok: false
      error: string
    }

export function buildTwinFxOrSceneCreationResult(params: {
  scene: EditableScene
  preset: Twin3DPreset
  selectedTwinTarget: TwinSelectedTarget
  selectedIds: string[]
  size: Vector
  center: Vector
  interactiveClick: boolean
  defaultCameraPose: TwinCameraPose
  makeId: () => string
  buildLayer: (args: {
    id: string
    name: string
    center: Vector
    size: Vector
    materialId?: string
    nodeExt?: Record<string, unknown>
  }) => EditableLayer
}): TwinFxOrSceneCreationResult {
  const {
    scene,
    preset,
    selectedTwinTarget,
    selectedIds,
    size,
    center,
    interactiveClick,
    defaultCameraPose,
    makeId,
    buildLayer,
  } = params

  const currentNodes = scene.nodes ?? []
  const currentCameras = scene.cameras ?? []
  const currentMaterials = scene.materials ?? []

  if (preset.itemKind === "camera") {
    const camId = `cam-${makeId()}`
    const camKind = (preset.cameraPreset?.kind as TwinCameraKind) ?? "arcRotate"
    const camName = dedupeFxSceneName(
      preset.name,
      currentCameras.map((c) => c.name),
    )
    const activeTargetNode = resolveSelectedParentNode(scene, selectedTwinTarget, selectedIds)
    const validFollowId =
      activeTargetNode && !isInvalidEffectParentNode(activeTargetNode, currentNodes)
        ? activeTargetNode.id
        : undefined
    const followTargetPos =
      camKind === "follow" && validFollowId
        ? currentNodes.find((n) => n.id === validFollowId)?.position
        : undefined
    const pose = resolveInitialCameraPoseForFx(scene.camera ?? defaultCameraPose, camKind, {
      interactiveClick,
      dropCenter: followTargetPos ?? center,
      avatar: preset.cameraPreset?.presetAvatar,
    })

    const newCam: TwinCameraDef = {
      id: camId,
      name: camName,
      kind: camKind,
      pose,
      fov: 45,
      near: 1,
      far: camKind === "follow" ? 10000 : camKind === "fps" ? 1000 : 5000,
      ...(preset.cameraPreset?.presetAvatar
        ? { presetAvatar: preset.cameraPreset.presetAvatar }
        : {}),
      ...(camKind === "arcRotate"
        ? {
            viewSize: 1,
            zDistance: [1, 5000],
            screenOffset: [0, 0],
            preheatOnInit: false,
            limits: {
              minRadius: 1,
              maxRadius: 10_000_000,
              minBetaDeg: 1,
              maxBetaDeg: 85,
              minAlphaDeg: -360,
              maxAlphaDeg: 360,
            },
            inertia: {
              customControls: false,
              wheelSensitivity: 1,
              zoomInertia: 0.9,
              panSensitivity: 1,
              panInertia: 0.9,
              rotationDampingX: 0.9,
              rotationDampingY: 0.9,
            },
            autoRotate: { enabled: false, speed: 0.5 },
          }
        : {}),
      ...(camKind === "follow"
        ? {
            viewSize: 0.8,
            zDistance: [1, 10000],
            screenOffset: [0, 0],
            preheatOnInit: false,
            followTargetId: validFollowId,
            followDistance: 10,
            followHeightOffset: 10,
            followRotationDeg: 180,
            wheelPrecision: 5,
            panningSpeed: 1,
          }
        : {}),
      ...(camKind === "walk"
        ? {
            viewSize: 0.8,
            zDistance: [1, 5000],
            screenOffset: [0, 0],
            preheatOnInit: false,
            speed: 6,
            angularSpeed: 1,
            panningSpeed: 1,
            inertia: { zoomInertia: 0.9 },
            wheelPrecision: 3,
            wheelFov: false,
            limitUpMove: true,
            arrowKeyControl: true,
            collision: {
              enabled: true,
              gravity: false,
              jump: false,
              lockPointer: false,
              size: [0.5, 1.8, 0.5],
            },
          }
        : {}),
      ...(camKind === "fps"
        ? {
            viewSize: 0.8,
            zDistance: [1, 1000],
            screenOffset: [0, 0],
            preheatOnInit: false,
            speed: 6,
            angularSpeed: 1,
            panningSpeed: 1,
            inertia: { zoomInertia: 0.9 },
            wheelPrecision: 3,
            limitUpMove: true,
            arrowKeyControl: true,
            collision: {
              enabled: true,
              gravity: true,
              jump: true,
              lockPointer: true,
              size: [0.5, 1.8, 0.5],
            },
          }
        : {}),
      ...(camKind === "thirdPerson"
        ? (() => {
            const tpCfg = defaultThirdPersonPresetConfig(preset.cameraPreset?.presetAvatar)
            return {
              viewSize: 0.8,
              zDistance: [1, 5000] as [number, number],
              screenOffset: [0, 0] as [number, number],
              limits: { minRadius: 1, maxRadius: 100 },
              followDistance: tpCfg.followDistance,
              followHeightOffset: tpCfg.followHeightOffset,
              followRotationDeg: 0,
              speed: tpCfg.speed,
              angularSpeed: 1,
              inertia: { zoomInertia: tpCfg.zoomInertia },
              spatialDetection: false,
              collision: {
                enabled: true,
                gravity: tpCfg.gravity,
                jump: true,
                lockPointer: false,
                size: [...tpCfg.colliderSize] as TwinVector3,
              },
            }
          })()
        : {}),
    }

    let nextNodes = currentNodes
    if (camKind === "follow") {
      nextNodes = [
        ...currentNodes,
        {
          id: `__cam_meta_${camId}`,
          kind: "transformGroup",
          name: `__cam_meta_${camId}`,
          visible: false,
          selectable: false,
          props: { syncTargetRotation: false },
        },
      ]
    } else if (camKind === "thirdPerson") {
      const tpCfg = defaultThirdPersonPresetConfig(preset.cameraPreset?.presetAvatar)
      const initialElevation = tpCfg.initialElevation ?? 0
      const modelPosition: TwinVector3 = interactiveClick
        ? [0, initialElevation, 0]
        : [center[0], Math.max(0, center[1]) + initialElevation, center[2]]
      nextNodes = [
        ...currentNodes,
        {
          id: `__cam_meta_${camId}`,
          kind: "transformGroup",
          name: `__cam_meta_${camId}`,
          visible: false,
          selectable: false,
          props: {
            modelPosition,
            focusOffset: [...tpCfg.focusOffset],
            colliderOffset: [...tpCfg.colliderOffset],
            verticalAngularSpeed: 1,
            radialLock: false,
          },
        },
      ]
    }

    const baseCameras = scene.cameras?.length ? scene.cameras : []
    const shouldPromoteMain =
      camKind === "thirdPerson" || !scene.sceneSettings?.mainCameraId || baseCameras.length === 0
    return {
      ok: true,
      nextScene: {
        ...scene,
        cameras: [...baseCameras, newCam],
        ...(nextNodes !== currentNodes ? { nodes: nextNodes } : {}),
        ...(shouldPromoteMain
          ? {
              camera: {
                position: [...pose.position] as TwinVector3,
                target: [...pose.target] as TwinVector3,
              },
              sceneSettings: {
                ...scene.sceneSettings,
                mainCameraId: camId,
              },
            }
          : {}),
      },
      selectedTwinTarget: { kind: "camera", id: camId },
      selectedLayerIds: [],
      message: `添加相机「${camName}」`,
    }
  }

  if (preset.nodeKind === "spotLight" || preset.nodeKind === "pointLight") {
    const layerId = makeId()
    const nodeName = dedupeFxSceneName(
      preset.name,
      currentNodes.map((n) => n.name),
    )
    const lightCenter: TwinVector3 = interactiveClick
      ? preset.nodeKind === "spotLight"
        ? [0, 8, 0]
        : [0, 0, 0]
      : preset.nodeKind === "spotLight"
        ? [center[0], Math.max(8, center[1] + 6), center[2]]
        : [...center]
    const nightOnly = asBool(
      preset.nodeProps?.nightOnly ?? preset.nodeProps?.["show-at-night"],
      true,
    )
    const nodeProps = {
      ...preset.nodeProps,
      enable: true,
      enabled: true,
      nightOnly,
      "show-at-night": nightOnly,
      sourceLayerId: layerId,
    }
    const layer = buildLayer({
      id: layerId,
      name: nodeName,
      center: lightCenter,
      size,
      nodeExt: nodeProps,
    })
    const node: TwinSceneNode = {
      id: `node-${layerId}`,
      name: nodeName,
      kind: preset.nodeKind,
      visible: true,
      nightOnly,
      selectable: true,
      highlightOnPick: false,
      position: [...lightCenter],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: nodeProps,
    }
    const { nodes: routedNodes, attachedNode } = attachNodeToFxOrSceneFolder(
      currentNodes,
      node,
      "lights",
      true,
    )
    return {
      ok: true,
      nextScene: {
        ...scene,
        cuboids: [...scene.cuboids, layer],
        nodes: routedNodes,
      },
      selectedTwinTarget: { kind: "node", id: attachedNode.id },
      selectedLayerIds: [layerId],
      message: `添加光源「${nodeName}」`,
    }
  }

  if (preset.nodeProps?.kitPieceType === "ao-region") {
    const layerId = makeId()
    const matId = `mat-ao-${makeId()}`
    const nodeName = dedupeFxSceneName(
      preset.name,
      currentNodes.map((n) => n.name),
    )
    const matName = dedupeFxSceneName(
      `${nodeName}材质`,
      currentMaterials.map((m) => m.name),
    )
    const regionSize: TwinVector3 = asVec3(
      preset.nodeProps?.size,
      size[0] === 100 && size[1] === 100 && size[2] === 100 ? [100, 100, 100] : [size[0], size[1], size[2]],
    )
    const regionCenter: TwinVector3 = interactiveClick
      ? [0, 0, 0]
      : [center[0], center[1], center[2]]
    const nodeProps: Record<string, unknown> = {
      ...preset.nodeProps,
      kitPieceType: "ao-region",
      sourceLayerId: layerId,
      aoMaterialId: matId,
      enable: true,
      enabled: true,
      center: regionCenter,
      size: regionSize,
      intensity: asNum(preset.nodeProps?.intensity, 1.0),
      maxTextureLimit: asStr(preset.nodeProps?.maxTextureLimit, "4096"),
      precision: asNum(preset.nodeProps?.precision, 0.1),
      radius: asNum(preset.nodeProps?.radius, 2.0),
    }
    const aoMat: TwinMaterialDef = {
      id: matId,
      name: matName,
      kind: "aoRegion",
      aoRegion: {
        center: [...regionCenter],
        size: [...regionSize],
        intensity: asNum(nodeProps.intensity, 1.0),
        radius: asNum(nodeProps.radius, 2.0),
      },
    }
    const layer = buildLayer({
      id: layerId,
      name: nodeName,
      center: regionCenter,
      size: regionSize,
      materialId: matId,
      nodeExt: nodeProps,
    })
    const node: TwinSceneNode = {
      id: `node-${layerId}`,
      name: nodeName,
      kind: "transformGroup",
      materialId: matId,
      visible: true,
      selectable: true,
      highlightOnPick: false,
      position: [...regionCenter],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: nodeProps,
    }
    const { nodes: routedNodes, attachedNode } = attachNodeToFxOrSceneFolder(
      currentNodes,
      node,
      "functionalAreas",
      true,
    )
    return {
      ok: true,
      nextScene: {
        ...scene,
        cuboids: [...scene.cuboids, layer],
        nodes: routedNodes,
        materials: [...currentMaterials, aoMat],
      },
      selectedTwinTarget: { kind: "node", id: attachedNode.id },
      selectedLayerIds: [layerId],
      message: `添加功能区域「${nodeName}」`,
    }
  }

  if (preset.nodeKind === "particleSystem") {
    const layerId = makeId()
    const managerId = `node-${layerId}`
    const nodeName = dedupeFxSceneName(
      preset.name,
      currentNodes.map((n) => n.name),
    )
    const seededBodies = readParticleBodiesFromProps(preset.nodeProps)
    const bodies = seededBodies.map((body, idx) => ({
      ...body,
      id: `body-${idx + 1}`,
      name: body.name || `主体 ${idx + 1}`,
    }))
    const nodeProps = writeParticleBodiesToProps(
      {
        ...preset.nodeProps,
        kitPieceType: "particle-manager",
        particleRole: "manager",
        enable: true,
        sourceLayerId: layerId,
        useIndependentOrigin: false,
        originPresetName: "位置1",
      },
      bodies,
    )
    const layer = buildLayer({
      id: layerId,
      name: nodeName,
      center,
      size,
      nodeExt: nodeProps,
    })
    const node: TwinSceneNode = {
      id: managerId,
      name: nodeName,
      kind: "particleSystem",
      visible: true,
      selectable: true,
      highlightOnPick: false,
      position: [...center],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: nodeProps,
    }
    const { nodes: routedNodes, attachedNode } = attachNodeToFxOrSceneFolder(
      currentNodes,
      node,
      "particles",
      true,
    )
    const baseScene: EditableScene = {
      ...scene,
      cuboids: [...scene.cuboids, layer],
      nodes: routedNodes,
    }
    if (!interactiveClick) {
      const childRes = createChildParticleNode({
        parentManager: attachedNode,
        scene: baseScene,
        center,
        size,
        makeId,
        buildLayer,
      })
      return {
        ok: true,
        nextScene: childRes.nextScene,
        selectedTwinTarget: { kind: "node", id: attachedNode.id },
        selectedLayerIds: [layerId],
        message: `添加粒子组「${nodeName}」（已创建 ${childRes.childNode.name}）`,
      }
    }
    return {
      ok: true,
      nextScene: baseScene,
      selectedTwinTarget: { kind: "node", id: attachedNode.id },
      selectedLayerIds: [layerId],
      particleAuthoring: {
        managerId: attachedNode.id,
        managerName: attachedNode.name,
      },
      message: `已创建粒子组「${nodeName}」，左键点击场景放置自由粒子（右键结束）`,
    }
  }

  if (preset.nodeKind === "carouselAnimation") {
    const layerId = makeId()
    const nodeName = dedupeFxSceneName(
      preset.name,
      currentNodes.map((n) => n.name),
    )
    const nodeProps = writeCarouselGroupsToProps(
      {
        ...preset.nodeProps,
        enable: true,
        sourceLayerId: layerId,
      },
      [
        {
          id: "group-1",
          name: "物体组1",
          targetIds: [],
          perspectiveKind: 0,
          perspectiveValues: [],
        },
      ],
    )
    const layer = buildLayer({
      id: layerId,
      name: nodeName,
      center,
      size,
      nodeExt: nodeProps,
    })
    const node: TwinSceneNode = {
      id: `node-${layerId}`,
      name: nodeName,
      kind: "carouselAnimation",
      visible: true,
      selectable: true,
      highlightOnPick: false,
      position: [...center],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: nodeProps,
    }
    const { nodes: routedNodes, attachedNode } = attachNodeToFxOrSceneFolder(
      currentNodes,
      node,
      "animations",
      true,
    )
    return {
      ok: true,
      nextScene: {
        ...scene,
        cuboids: [...scene.cuboids, layer],
        nodes: routedNodes,
      },
      selectedTwinTarget: { kind: "node", id: attachedNode.id },
      selectedLayerIds: [layerId],
      message: `添加轮播动画「${nodeName}」`,
    }
  }

  // Parent-dependent animations & physics constraints
  const isPathAnim = preset.nodeKind === "pathAnimation"
  const isLayerAnim = preset.nodeKind === "layerAnimation"
  const isExplodeAnim = preset.nodeKind === "explodeAnimation"
  const isConstraint = preset.nodeProps?.kitPieceType === "physics-constraint"

  if (isPathAnim && selectedTwinTarget?.kind === "camera") {
    const targetCam = currentCameras.find((c) => c.id === selectedTwinTarget.id)
    if (!targetCam) {
      return { ok: false, error: "当前物体无法添加路径动画！" }
    }
    if (targetCam.kind === "walk") {
      const origin = targetCam.pose?.position ?? [0, 2, 10]
      const initialWaypoints: TwinVector3[] =
        targetCam.walkPath && targetCam.walkPath.length >= 2
          ? (targetCam.walkPath.map((pt) => [...pt]) as TwinVector3[])
          : [
              [origin[0], origin[1], origin[2]],
              [origin[0] + 4, origin[1], origin[2] - 4],
              [origin[0] + 8, origin[1], origin[2]],
            ]
      let totalLen = 0
      for (let i = 1; i < initialWaypoints.length; i += 1) {
        const a = initialWaypoints[i - 1]!
        const b = initialWaypoints[i]!
        totalLen += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
      }
      const totalFrames = Math.max(100, Math.round(totalLen * 30))
      const patrolId = `patrol-${targetCam.id}`
      const existingPatrol = currentNodes.find((n) => n.id === patrolId)
      const patrolNode: TwinSceneNode = {
        id: patrolId,
        kind: "pathAnimation",
        name: existingPatrol?.name || "巡视动画",
        visible: true,
        selectable: false,
        props: {
          ...existingPatrol?.props,
          kitPieceType: "walk-patrol",
          cameraId: targetCam.id,
          playAnimation: false,
          animationLoop: false,
          animationSpeed: targetCam.speed ?? 5,
          syncRotation: true,
          startFrame: 0,
          endFrame: totalFrames,
          totalFrames,
        },
      }
      const nextNodes = existingPatrol
        ? currentNodes.map((n) => (n.id === patrolId ? patrolNode : n))
        : [...currentNodes, patrolNode]
      const nextCams = currentCameras.map((c) =>
        c.id === targetCam.id ? { ...c, walkPath: initialWaypoints } : c,
      )
      return {
        ok: true,
        nextScene: {
          ...scene,
          cameras: nextCams,
          nodes: nextNodes,
        },
        selectedTwinTarget: { kind: "camera", id: targetCam.id },
        selectedLayerIds: [],
        ...(interactiveClick
          ? {
              pathAuthoring: {
                kind: "walk-camera",
                id: targetCam.id,
                waypoints: initialWaypoints,
                closed: false,
                initialWaypoints: initialWaypoints.map((p) => [...p] as TwinVector3),
              },
            }
          : {}),
        message: "已为漫游相机启用巡视路径（左键点击场景添加路径点，右键结束）",
      }
    }

    // All camera types support 巡视动画{N} in ShanHaiBi v4.7.14
    const childId = `node-${makeId()}`
    const origin = targetCam.pose?.position ?? center
    const camSiblingNames = currentNodes
      .filter((n) => n.props?.cameraId === targetCam.id)
      .map((n) => n.name)
    const nodeName = dedupeIndexedPrefixName("巡视动画", camSiblingNames)
    const defaultWaypoints: TwinVector3[] = interactiveClick
      ? [[origin[0], origin[1], origin[2]]]
      : [
          [origin[0], origin[1], origin[2]],
          [origin[0] + 4, origin[1], origin[2] - 4],
          [origin[0] + 8, origin[1], origin[2]],
        ]
    const camPathNode: TwinSceneNode = {
      id: childId,
      kind: "pathAnimation",
      name: nodeName,
      visible: true,
      selectable: true,
      highlightOnPick: false,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        ...preset.nodeProps,
        kitPieceType: "camera-path",
        cameraId: targetCam.id,
        targetNodeId: targetCam.id,
        "target-id": targetCam.id,
        useNodeRotation: false,
        "use-node-rotation": false,
        waypoints: defaultWaypoints,
      },
    }
    return {
      ok: true,
      nextScene: {
        ...scene,
        nodes: [...currentNodes, camPathNode],
      },
      selectedTwinTarget: { kind: "node", id: childId },
      selectedLayerIds: [],
      ...(interactiveClick
        ? {
            pathAuthoring: {
              kind: "node",
              id: childId,
              waypoints: defaultWaypoints,
              closed: false,
              isNewDraft: true,
              initialWaypoints: defaultWaypoints.map((p) => [...p] as TwinVector3),
              initialOffset: [0, 0, 0],
              ...capturePathAnimationFrameBaseline(camPathNode.props),
            },
          }
        : {}),
      message: interactiveClick
        ? `已为「${targetCam.name}」创建「${nodeName}」，左键点击场景添加路径点，右键结束绘制`
        : `已为「${targetCam.name}」添加「${nodeName}」`,
    }
  }

  const parentNode = resolveSelectedParentNode(scene, selectedTwinTarget, selectedIds)
  if (!parentNode) {
    if (isPathAnim) return { ok: false, error: "当前物体无法添加路径动画！" }
    if (isLayerAnim) return { ok: false, error: "当前组件无法添加分层动画" }
    if (isExplodeAnim) return { ok: false, error: "当前物体无法添加爆炸动画！" }
    if (isConstraint) return { ok: false, error: "当前物体无法添加约束！" }
    return { ok: false, error: `当前物体无法添加「${preset.name}」！` }
  }

  if (isConstraint) {
    const ancestorLocked = hasAncestorEnablePhysics(parentNode, currentNodes)
    if (!isPhysicsCapableGw(parentNode) || !isPhysicsEnabledOnNode(parentNode) || ancestorLocked) {
      return { ok: false, error: "当前物体无法添加约束！" }
    }
    const childId = `node-${makeId()}`
    const siblingNames = currentNodes.filter((n) => n.parentId === parentNode.id).map((n) => n.name)
    const nodeName = dedupeFxSceneName(preset.name, siblingNames)
    const constraintType = asStr(preset.nodeProps?.constraintType, "hinge")
    const childNode: TwinSceneNode = {
      id: childId,
      name: nodeName,
      parentId: parentNode.id,
      kind: "transformGroup",
      visible: true,
      selectable: true,
      highlightOnPick: false,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      constraint: {
        constraintType,
        bodyANodeId: "",
        bodyBNodeId: parentNode.id,
        minAngleDeg: 0,
        maxAngleDeg: 0,
        distance: 0,
        enabled: true,
      },
      props: {
        ...preset.nodeProps,
        kitPieceType: "physics-constraint",
        constraintType,
        bodyANodeId: "",
        "body-a-id": "",
        bodyBNodeId: parentNode.id,
        "body-b-id": parentNode.id,
        targetNodeId: "",
        minAngle: 0,
        maxAngle: 0,
        angleLimit: [0, 0],
        distance: 0,
      },
    }
    const nodesWithChild = appendChildNodeToParent(currentNodes, parentNode.id, childNode).map((n) => {
      if (n.id !== parentNode.id) return n
      const cur = readNodePhysicsFields(n)
      return {
        ...n,
        physics: { ...cur, enabled: true, dynamic: false },
        props: {
          ...n.props,
          enablePhysics: true,
          "enable-physics": true,
          dynamic: false,
        },
      }
    })
    return {
      ok: true,
      nextScene: {
        ...scene,
        nodes: nodesWithChild,
      },
      selectedTwinTarget: { kind: "node", id: childId },
      selectedLayerIds: [],
      message: `已为「${parentNode.name}」添加约束「${nodeName}」`,
    }
  }

  const childId = `node-${makeId()}`
  const existingAllNames = currentNodes.map((n) => n.name)
  const parentPos = parentNode.position ?? center

  if (isPathAnim) {
    const effectiveParent = resolvePathAnimationTargetNode(parentNode, currentNodes)
    if (!effectiveParent || !isNodeKc(effectiveParent, currentNodes)) {
      return { ok: false, error: "当前物体无法添加路径动画！" }
    }
    const effectiveParentPos = effectiveParent.position ?? parentPos
    const walkClips = detectWalkAnimationClips(effectiveParent, currentNodes)
    const isWalkCapable = walkClips.isWalkCapable
    const autoBlend =
      isWalkCapable && Boolean(walkClips.idleNode || walkClips.walkNode || walkClips.runNode)
    const idleId = walkClips.idleNode?.id ?? "none"
    const walkId = walkClips.walkNode?.id ?? "none"
    const runId = walkClips.runNode?.id ?? "none"
    const nodeName = dedupeIndexedPrefixName("路径动画", existingAllNames)
    const defaultWaypoints: TwinVector3[] = interactiveClick
      ? [[effectiveParentPos[0], effectiveParentPos[1], effectiveParentPos[2]]]
      : [
          [effectiveParentPos[0], effectiveParentPos[1], effectiveParentPos[2]],
          [effectiveParentPos[0] + 4, effectiveParentPos[1], effectiveParentPos[2] + 3],
          [effectiveParentPos[0] + 8, effectiveParentPos[1], effectiveParentPos[2]],
        ]
    const frameSync =
      defaultWaypoints.length >= 2
        ? syncPathAnimationFramesOnWaypointsChange(preset.nodeProps, defaultWaypoints)
        : {}
    const childNode: TwinSceneNode = {
      id: childId,
      name: nodeName,
      parentId: effectiveParent.id,
      kind: "pathAnimation",
      visible: true,
      selectable: true,
      highlightOnPick: false,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        ...preset.nodeProps,
        kitPieceType: isWalkCapable ? "walk-animation" : "path-animation-v2",
        isWalkAnimation: isWalkCapable,
        ...(isWalkCapable
          ? {
              enableAnimationBlending: autoBlend,
              "enable-animation-blending": autoBlend,
              idleAnimationId: idleId,
              idleAnimation: idleId,
              "idle-animation": idleId,
              walkAnimationId: walkId,
              walkAnimation: walkId,
              "walk-animation": walkId,
              runAnimationId: runId,
              runAnimation: runId,
              "run-animation": runId,
              walkSwitchSpeed: 1,
              walkSpeedThreshold: 1,
              "animation-speed-to-switch-walk": 1,
              runSwitchSpeed: 3,
              runSpeedThreshold: 3,
              "animation-speed-to-switch-run": 3,
            }
          : {}),
        useNodeRotation: false,
        "use-node-rotation": false,
        upDownAngle: preset.nodeProps?.upDownAngle ?? 0,
        "up-down-angle": preset.nodeProps?.["up-down-angle"] ?? 0,
        curveSmooth: preset.nodeProps?.curveSmooth ?? 1,
        "curve-smooth": preset.nodeProps?.["curve-smooth"] ?? 1,
        offset: preset.nodeProps?.offset ?? [0, 0, 0],
        unpassedTextureUrl:
          preset.nodeProps?.unpassedTextureUrl ?? "/kits/effects/textures/unpass-travel.webp",
        "unpassed-texture":
          preset.nodeProps?.["unpassed-texture"] ?? "/kits/effects/textures/unpass-travel.webp",
        passedTextureUrl:
          preset.nodeProps?.passedTextureUrl ?? "/kits/effects/textures/pass-travel.webp",
        "passed-texture":
          preset.nodeProps?.["passed-texture"] ?? "/kits/effects/textures/pass-travel.webp",
        targetNodeId: effectiveParent.id,
        "target-id": effectiveParent.id,
        waypoints: defaultWaypoints,
        ...frameSync,
      },
    }
    return {
      ok: true,
      nextScene: {
        ...scene,
        nodes: appendChildNodeToParent(currentNodes, effectiveParent.id, childNode),
      },
      selectedTwinTarget: { kind: "node", id: childId },
      selectedLayerIds: [],
      ...(interactiveClick
        ? {
            pathAuthoring: {
              kind: "node",
              id: childId,
              waypoints: defaultWaypoints,
              closed: false,
              isNewDraft: true,
              initialWaypoints: defaultWaypoints.map((p) => [...p] as TwinVector3),
              initialOffset: [0, 0, 0],
              ...capturePathAnimationFrameBaseline(childNode.props),
            },
          }
        : {}),
      message: interactiveClick
        ? `已创建「${nodeName}」，左键点击场景添加路径点，右键结束绘制`
        : `已添加路径动画「${nodeName}」`,
    }
  }

  if (isLayerAnim) {
    if (!isTransformNodeT8(parentNode, currentNodes) || isMap3dAnyNode(parentNode)) {
      return { ok: false, error: "当前组件无法添加分层动画" }
    }
    const siblingNames = currentNodes.filter((n) => n.parentId === parentNode.id).map((n) => n.name)
    const nodeName = dedupeFxSceneName("分层动画", siblingNames)
    const bindableIds = resolveBindableAnimationChildren(
      parentNode,
      currentNodes,
      parentNode.kind === "gltfModel",
    )
    const childNode: TwinSceneNode = {
      id: childId,
      name: nodeName,
      parentId: parentNode.id,
      kind: "layerAnimation",
      visible: true,
      selectable: true,
      highlightOnPick: false,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        ...preset.nodeProps,
        allowClick: preset.nodeProps?.allowClick ?? true,
        clickAnimEnabled: preset.nodeProps?.clickAnimEnabled ?? true,
        pullDistanceXz: preset.nodeProps?.pullDistanceXz ?? [0, 6],
        selectDistance: preset.nodeProps?.selectDistance ?? 20,
        liftEasingName: preset.nodeProps?.liftEasingName ?? "Cubic.easeIn",
        pullEasingName: preset.nodeProps?.pullEasingName ?? "Cubic.easeOut",
        pushEasingName: preset.nodeProps?.pushEasingName ?? "Cubic.easeOut",
        targetNodeId: parentNode.id,
        targetBuildingId: parentNode.id,
        floorBindings: bindableIds,
        layerBindings: bindableIds.length > 0 ? bindableIds : [""],
      },
    }
    return {
      ok: true,
      nextScene: {
        ...scene,
        nodes: appendChildNodeToParent(currentNodes, parentNode.id, childNode),
      },
      selectedTwinTarget: { kind: "node", id: childId },
      selectedLayerIds: [],
      message: `已为「${parentNode.name}」添加分层动画`,
    }
  }

  if (isExplodeAnim) {
    const directIds = resolveDirectBindableChildIds(parentNode, currentNodes)
    const allowMap3dExplode = isMap3dRootNode(parentNode) && directIds.length >= 1
    const bindableIds = resolveBindableAnimationChildren(
      parentNode,
      currentNodes,
      allowMap3dExplode || parentNode.kind === "gltfModel",
    )
    if (!isTransformNodeT8(parentNode, currentNodes) || (!allowMap3dExplode && bindableIds.length <= 1)) {
      return { ok: false, error: "当前物体无法添加爆炸动画！" }
    }
    const siblingNames = currentNodes.filter((n) => n.parentId === parentNode.id).map((n) => n.name)
    const nodeName = dedupeFxSceneName("爆炸动画", siblingNames)
    const childNode: TwinSceneNode = {
      id: childId,
      name: nodeName,
      parentId: parentNode.id,
      kind: "explodeAnimation",
      visible: true,
      selectable: true,
      highlightOnPick: false,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        ...preset.nodeProps,
        targetNodeId: parentNode.id,
        targetGroupId: parentNode.id,
        fragmentBindings: bindableIds,
      },
    }
    return {
      ok: true,
      nextScene: {
        ...scene,
        nodes: appendChildNodeToParent(currentNodes, parentNode.id, childNode),
      },
      selectedTwinTarget: { kind: "node", id: childId },
      selectedLayerIds: [],
      message: `已为「${parentNode.name}」添加爆炸动画`,
    }
  }

  return { ok: false, error: `未知动效/场景组件「${preset.name}」` }
}

export function syncAoRegionMaterialsFromNodes(
  nodes: TwinSceneNode[] | undefined,
  materials: TwinMaterialDef[] | undefined,
): TwinMaterialDef[] | undefined {
  if (!nodes || !materials || materials.length === 0) return materials
  const matPatchById = new Map<
    string,
    {
      center: TwinVector3
      size: TwinVector3
      intensity: number
      radius: number
    }
  >()
  for (const node of nodes) {
    if (node.props?.kitPieceType !== "ao-region") continue
    const matId =
      typeof node.props?.aoMaterialId === "string"
        ? node.props.aoMaterialId
        : node.materialId
    if (!matId) continue
    const propSize = asVec3(node.props?.size, [100, 100, 100])
    const sx = Math.max(0.1, propSize[0] * Math.max(0.01, Math.abs(node.scale?.[0] ?? 1)))
    const sy = Math.max(0.1, propSize[1] * Math.max(0.01, Math.abs(node.scale?.[1] ?? 1)))
    const sz = Math.max(0.1, propSize[2] * Math.max(0.01, Math.abs(node.scale?.[2] ?? 1)))
    const center = asVec3(node.position ?? node.props?.center, [0, 0, 0])
    matPatchById.set(matId, {
      center,
      size: [sx, sy, sz],
      intensity: asNum(node.props?.intensity, 1),
      radius: asNum(node.props?.radius, 2),
    })
  }
  if (matPatchById.size === 0) return materials
  let changed = false
  const nextMats = materials.map((mat) => {
    const patch = matPatchById.get(mat.id)
    if (!patch || mat.kind !== "aoRegion") return mat
    changed = true
    return {
      ...mat,
      aoRegion: {
        ...mat.aoRegion,
        center: patch.center,
        size: patch.size,
        intensity: patch.intensity,
        radius: patch.radius,
      },
    }
  })
  return changed ? nextMats : materials
}

export function cleanupOrphanedAoRegionMaterials(
  removedNodes: TwinSceneNode[],
  remainingNodes: TwinSceneNode[] | undefined,
  materials: TwinMaterialDef[] | undefined,
): TwinMaterialDef[] | undefined {
  if (!materials || materials.length === 0 || removedNodes.length === 0) return materials
  const removedMatIds = new Set<string>()
  for (const node of removedNodes) {
    const isDedicatedMatOwner =
      node.props?.kitPieceType === "ao-region" ||
      node.props?.kitPieceType === "decal" ||
      node.kind === "water" ||
      Boolean(node.props?.isMap3dMesh)
    if (!isDedicatedMatOwner) continue
    if (typeof node.props?.aoMaterialId === "string") removedMatIds.add(node.props.aoMaterialId)
    if (node.materialId) removedMatIds.add(node.materialId)
  }
  if (removedMatIds.size === 0) return materials
  const stillReferenced = new Set<string>()
  for (const node of remainingNodes ?? []) {
    if (typeof node.props?.aoMaterialId === "string") stillReferenced.add(node.props.aoMaterialId)
    if (node.materialId) stillReferenced.add(node.materialId)
  }
  return materials.filter((mat) => !(removedMatIds.has(mat.id) && !stillReferenced.has(mat.id)))
}
