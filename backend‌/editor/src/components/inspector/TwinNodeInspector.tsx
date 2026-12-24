import { useEffect, useMemo, useRef, useState } from "react"
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Palette,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import {
  KitOptionRow,
  findSectionHeaderToggle,
  isOptionVisible,
  resolveOptionRawValue,
} from "@/components/inspector/KitConfigPanel"
import {
  ColorPickerRow,
  HelpTip,
  InspectorSection,
  MAX_COORDINATE,
  PropertyRow,
  SHANHAIBI_TOOLTIPS,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import {
  PanoramaSkyInspector,
  StaticSkyCubeCluster,
} from "@/components/inspector/PanoramaSkyInspector"
import { AoRegionInspector } from "@/components/inspector/AoRegionInspector"
import { DecalInspector } from "@/components/inspector/DecalInspector"
import { EffectNodeInspector } from "@/components/inspector/EffectNodeInspector"
import { Map3dNodeInspector } from "@/components/inspector/Map3dNodeInspector"
import { ModelNodeInspector } from "@/components/inspector/ModelNodeInspector"
import { PlottingNodeInspector } from "@/components/inspector/PlottingNodeInspector"
import { ModelMaterialHeaderBar } from "@/components/model"
import { isMap3dAnyNode } from "@/lib/twinMap3dAuthoring"
import { isModelRelatedNode } from "@/lib/twinModelAuthoring"
import {
  alignModelNodeToGisLonLat,
  convertMaxOrDccMaterialsToStandardPbr,
  enuToLonLatAlt,
  generateMaxToPbrMaxScript,
  normalizeMaxDccMaterialDef,
} from "@/lib/twinSpatialMeasurement"
import type {
  ElevatorRunStatus,
  FloorLayerAnimationStyle,
} from "@/lib/twinPracticeTemplates"
import {
  addPlottingChildInstance,
  isPlottingNode,
  syncPlottingManagerPayloads,
} from "@/lib/twinPlottingAuthoring"
import {
  getTwinCameraManualUrl,
  getTwinSceneManualUrl,
  getTwinSkyManualUrl,
  kitPieceOptionDefinitionsFor,
  resolve3dNodeSchemaType,
  type KitOptionDefinition,
  type KitOptionGroup,
} from "@/kits/optionSchema"
import {
  colorHex,
  hexToRgb,
  type EditableLayer,
  type TwinSelectedTarget,
} from "@/lib/editorTypes"
import { defaultTwinLayerSize, defaultTwinPresetName } from "@/lib/presetDefaults"
import type { Vector } from "@/lib/projects"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  normalizeRgbTintToHex,
  type TwinCameraDef,
  type TwinCameraKind,
  type TwinCameraPose,
  type TwinLegacyCuboid,
  type TwinMaterialDef,
  type TwinMaterialKind,
  type TwinNodeKind,
  type TwinSceneDocument,
  type TwinSceneNode,
  type TwinVector2,
  type TwinVector3,
} from "@/lib/twinSceneTypes"
import { cn } from "@/lib/utils"
import {
  appendTerrainMaterialLayer,
  cloneIndependentMaterialForNode,
  isFrustumTriggerAllowedForNode,
  isInternalHiddenMaterial,
  isMaterialAssignableNode,
  isMaterialRemovable,
  isMaterialUnableToReplace,
  listNodesUsingMaterial,
  syncShallowWaterFromProducerNode,
  syncShallowWaterProducersFromOutflow,
} from "@/lib/twinSurfaceAuthoring"
import {
  applyNodePhysicsPatch,
  canDeleteTwinCamera,
  canDeleteTwinNode,
  defaultThirdPersonColliderSize,
  defaultThirdPersonPresetConfig,
  hasAncestorEnablePhysics,
  hasUnboundConstraintChild,
  isFunctionalAreasFolderNode,
  isLightsFolderNode,
  isMeshForPhysicsShape,
  isPhysicsCapableGw,
  isPhysicsEnabledOnNode,
} from "@/lib/twinFxSceneAuthoring"
import type { PopupBoardOptionRef } from "@/components/model"
import { formatLight3dViewpoint, parseLight3dViewpoint } from "@/lib/gpuCapabilities"

export { defaultThirdPersonColliderSize }

function resolveTwinDraftNumber(
  raw: string,
  cur: { value: number; min?: number; max?: number },
): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return null
  let next = parsed
  if (cur.min !== undefined) next = Math.max(cur.min, next)
  if (cur.max !== undefined) next = Math.min(cur.max, next)
  const normalized = next === 0 ? 0 : next
  return Object.is(normalized, cur.value) ? null : normalized
}

function TwinDraftNumberInput({
  value,
  min,
  max,
  step = "any",
  disabled,
  ariaLabel,
  className,
  onCommit,
}: {
  value: number
  min?: number
  max?: number
  step?: string | number
  disabled?: boolean
  ariaLabel?: string
  className?: string
  onCommit: (next: number) => void
}) {
  const safeValue = Number.isFinite(value) ? value : 0
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const latestRef = useRef({ value: safeValue, min, max, onCommit })
  const committedRef = useRef(false)

  useEffect(() => {
    latestRef.current = { value: safeValue, min, max, onCommit }
  })

  const commit = () => {
    if (committedRef.current) return
    const pending = draftRef.current
    if (pending === null) return
    committedRef.current = true
    draftRef.current = null
    setDraft(null)
    const next = resolveTwinDraftNumber(pending, latestRef.current)
    if (next !== null) latestRef.current.onCommit(next)
  }

  useEffect(() => {
    return () => {
      if (!committedRef.current && draftRef.current !== null) {
        const pending = draftRef.current
        draftRef.current = null
        const next = resolveTwinDraftNumber(pending, latestRef.current)
        if (next !== null) latestRef.current.onCommit(next)
      }
    }
  }, [])

  return (
    <Input
      type="number"
      step={step}
      min={min}
      max={max}
      value={draft ?? String(safeValue)}
      aria-label={ariaLabel}
      disabled={disabled}
      className={className}
      onChange={(e) => {
        const text = e.target.value
        committedRef.current = false
        draftRef.current = text
        setDraft(text)
        const trimmed = text.trim()
        if (!trimmed) return
        const parsed = Number(trimmed)
        if (!Number.isFinite(parsed)) return
        if (min !== undefined && parsed < min) return
        if (max !== undefined && parsed > max) return
        const normalized = parsed === 0 ? 0 : parsed
        if (!Object.is(normalized, safeValue)) {
          onCommit(normalized)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commit()
        } else if (e.key === "Escape") {
          committedRef.current = false
          draftRef.current = null
          setDraft(null)
        }
      }}
      onBlur={commit}
    />
  )
}

export interface TwinNodeInspectorProps {
  scene: TwinSceneDocument
  selectedTarget: TwinSelectedTarget
  selectedLayer: EditableLayer | null
  boards?: readonly PopupBoardOptionRef[]
  activeStateId?: string
  disabled?: boolean
  liveTransform?: {
    id: string
    center: Vector
    size: Vector
    rotation?: number
    rotationEuler?: Vector
  } | null
  onSelectTarget: (target: TwinSelectedTarget) => void
  onTwinSubTabChange?: (tab: "scene" | "material" | "helper") => void
  onUpdateScene: (updater: (prev: TwinSceneDocument) => TwinSceneDocument) => void
  onUpdateLayer?: (layerId: string, patch: Partial<EditableLayer>) => void
  onDeleteTarget?: (target: TwinSelectedTarget) => void
  onFlyToPreset?: (cameraId: string, presetId: string, durationSec?: number) => void
  onStartWalkPatrol?: (cameraId: string, loopPatrol: boolean) => void
  onStartSurfaceAuthoring?: (nodeId: string) => void
  surfaceAuthoring?: { nodeId?: string } | null
  onStartParticleAuthoring?: (managerId: string, managerName: string) => void
  onStartPathAuthoring?: (node: TwinSceneNode) => void
  onImportMap3dGeoJson?: (replaceNodeId?: string) => void
  onDrillDownMap3dRegion?: (regionNode: TwinSceneNode) => void
  onDrillUpMap3d?: (rootNode: TwinSceneNode, targetIndex: number) => void
  onGenerateMap3dShowcase?: (mapRoot: TwinSceneNode) => void
  onReplaceSceneModel?: (nodeId: string) => void
  onExpandSceneSubmeshes?: (nodeId: string) => void
  onCreateModelPath?: (parentId: string) => void
  onSyncModelPath?: (pathNodeId: string) => void
  onEditEnclosure?: (enclosureId: string) => void
  onSprayVegetationCluster?: (brushNodeId: string) => void
  onCaptureLight3dSnapshot?: () => string | undefined | Promise<string | undefined>
  onInject2dElevatorCompanion?: (params: {
    activeFloor: number
    passengerStatus: ElevatorRunStatus
    expanded: boolean
    animationStyle: FloorLayerAnimationStyle
  }) => void
}

export function computeE2AutoExposureWarning(scene: TwinSceneDocument): boolean {
  const mode = scene.sceneSettings?.postProcess?.exposure?.mode
  if (mode !== "basicAuto" && mode !== "histogramAuto") {
    return false
  }
  const sunIntensity = scene.sky?.sun?.intensity ?? 1
  return sunIntensity < 1000
}

export function countMaterialReferences(
  nodes: readonly TwinSceneNode[] | undefined,
  cuboids: readonly (TwinLegacyCuboid & { materialId?: string })[] | undefined,
  materialId: string,
): number {
  const safeNodes = nodes ?? []
  const safeCuboids = cuboids ?? []
  let count = 0
  for (const node of safeNodes) {
    if (
      node.materialId === materialId ||
      node.props?.proxyMaterialId === materialId ||
      (Array.isArray(node.props?.boundMaterialIds) &&
        (node.props.boundMaterialIds as unknown[]).includes(materialId))
    ) {
      count += 1
    }
  }
  for (const cuboid of safeCuboids) {
    const cuboidMaterialId = cuboid.materialId
    if (cuboidMaterialId !== materialId) continue
    const pairedNode = cuboid.id
      ? safeNodes.find((n) => n.props?.sourceLayerId === cuboid.id || n.id === cuboid.id)
      : undefined
    if (!pairedNode || pairedNode.materialId !== cuboidMaterialId) {
      count += 1
    }
  }
  return count
}

function asNum(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function asVec2(value: unknown, fallback: TwinVector2): TwinVector2 {
  if (Array.isArray(value) && value.length >= 2) {
    const x = Number(value[0])
    const y = Number(value[1])
    if (Number.isFinite(x) && Number.isFinite(y)) return [x, y]
  }
  return fallback
}

function asVec3(value: unknown, fallback: TwinVector3): TwinVector3 {
  if (Array.isArray(value) && value.length >= 3) {
    const x = Number(value[0])
    const y = Number(value[1])
    const z = Number(value[2])
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z]
  }
  return fallback
}

function asStr(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function parseMarkerLodDistance(value: unknown, fallback: number): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : fallback
  }
  if (Array.isArray(value)) {
    if (value.length >= 2) return asNum(value[1], fallback)
    if (value.length === 1) return asNum(value[0], fallback)
    return fallback
  }
  if (typeof value === "string") {
    const matches = value.match(/-?\d+(?:\.\d+)?/g)
    if (matches && matches.length >= 2) return asNum(matches[1], fallback)
    if (matches && matches.length === 1) return asNum(matches[0], fallback)
  }
  return fallback
}

function groupDefinitions(
  defs: KitOptionDefinition[],
  effectiveOptions: Record<string, unknown>,
  skipKeys?: ReadonlySet<string>,
): { groups: KitOptionGroup[]; defsMap: Map<string, KitOptionDefinition> } {
  const defsMap = new Map(defs.map((d) => [d.key, d]))
  const buckets = new Map<string, KitOptionGroup>()
  for (const def of defs) {
    if (def.nested || skipKeys?.has(def.key) || !isOptionVisible(def, effectiveOptions, defsMap)) {
      continue
    }
    const bucketKey = `${def.tab}::${def.group}`
    let bucket = buckets.get(bucketKey)
    if (!bucket) {
      bucket = { group: def.group, tab: def.tab, options: [] }
      buckets.set(bucketKey, bucket)
    }
    bucket.options.push(def)
  }
  return { groups: [...buckets.values()], defsMap }
}

function E2AutoExposureAlert({
  sunIntensity,
  disabled,
  onApplyRecommended,
}: {
  sunIntensity: number
  disabled: boolean
  onApplyRecommended: () => void
}) {
  return (
    <Alert
      data-testid="e2-auto-exposure-warning"
      className="mb-1.5 rounded-[2px] border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-amber-200"
    >
      <AlertCircle className="size-3.5 text-amber-400" aria-hidden="true" />
      <AlertTitle className="text-[11px] font-medium text-amber-300">
        自动曝光亮度偏低提示
      </AlertTitle>
      <AlertDescription className="flex flex-col gap-1.5 text-[11px] leading-snug text-amber-200/90">
        <span>
          自动曝光模式下当前太阳光强度为 {sunIntensity}（&lt; 1000），画面易偏暗；建议设置{" "}
          <code className="font-mono">sun-intensity ≈ 10000</code>、
          <code className="font-mono">sun-affect-sky = true</code>、
          <code className="font-mono">environment-texture = &quot;sky&quot;</code>。
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled}
          className="h-6 self-start rounded-[2px] border-amber-500/40 bg-amber-500/15 px-2 text-[11px] text-amber-200 hover:bg-amber-500/25"
          onClick={onApplyRecommended}
        >
          应用推荐参数 (10000)
        </Button>
      </AlertDescription>
    </Alert>
  )
}

function nextClonedMaterialId(): string {
  return `mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

const ORIGIN_SUBBOX_KEYS = new Set([
  "independent-origin-enable",
  "origin-current",
  "independent-origin-point",
])

const SCENE_DEFAULT_OPEN_GROUPS = new Set([
  "基础设置",
  "昼夜切换",
  "世界原点",
  "预设原点",
  "后期",
  "场景效果",
  "着色器预热",
])

const SKY_DEFAULT_OPEN_GROUPS = new Set([
  "基础设置",
  "全局光照",
  "云",
  "雾",
  "大气散射",
])

const SKY_SUN_SHADOW_DEPENDENT_KEYS = new Set([
  "sun-shadowGenerator-type",
  "sun-cascadedShadow-rangeMode",
  "sun-shadowGenerator-numCascades",
  "sun-shadowMapSize",
  "sun-shadow-darkness",
  "sun-shadow-bias",
  "sun-shadow-bias2",
  "sun-shadow-normal-bias",
  "sun-shadow-normal-bias2",
  "sun-shadow-rangeMode",
  "sun-shadow-autoCalcShadowZBounds",
  "sun-shadow-areaCenter",
  "sun-shadow-areaSize",
  "sun-shadow-frustumSize",
  "sun-shadow-refresh-rate",
  "sun-shadow-lambda",
  "sun-shadow-mesh-culling",
  "sun-shadow-max-building-height",
  "sun-shadow-fill-light-color",
])

type NestedSubboxSpec = {
  id: string
  title: string
  defaultOpen: boolean
  keys: ReadonlySet<string>
  nested?: ReadonlyArray<{
    id: string
    title: string
    defaultOpen: boolean
    keys: ReadonlySet<string>
  }>
}

const SKY_GI_SUBBOXES: ReadonlyArray<NestedSubboxSpec> = [
  {
    id: "sun",
    title: "太阳光",
    defaultOpen: true,
    keys: new Set([
      "sun-intensity",
      "sun-affect-sky",
      "sun-diffuse",
      "auto-sun-diffuse",
      "sun-azimuth",
    ]),
    nested: [
      {
        id: "sun-shadow",
        title: "太阳光阴影",
        defaultOpen: true,
        keys: new Set(["sun-shadowEnabled", ...SKY_SUN_SHADOW_DEPENDENT_KEYS]),
      },
      {
        id: "god-rays",
        title: "光束",
        defaultOpen: false,
        keys: new Set([
          "light-shaft-bloom-enable",
          "light-shaft-bloom-scale",
          "light-shaft-max-brightness",
          "light-shaft-bloom-tint",
        ]),
      },
      {
        id: "contact-shadow",
        title: "接触阴影",
        defaultOpen: false,
        keys: new Set([
          "contact-shadow-enable",
          "contact-shadow-darkness",
          "contact-shadow-step-count",
          "contact-shadow-ray-length",
        ]),
      },
    ],
  },
  {
    id: "ambient",
    title: "环境光",
    defaultOpen: false,
    keys: new Set(["ambient-intensity", "ambient-diffuseColor", "ambient-groundColor"]),
  },
  {
    id: "ibl",
    title: "环境贴图",
    defaultOpen: false,
    keys: new Set([
      "enviroment-texture",
      "enviroment-reflection-intensity",
      "enviroment-diffuse-intensity",
      "enviroment-texture-rotationY",
    ]),
  },
]

const SKY_CLOUD_SUBBOXES: ReadonlyArray<NestedSubboxSpec> = [
  {
    id: "cumulus",
    title: "积云(低空云层)",
    defaultOpen: true,
    keys: new Set([
      "cloud-control",
      "sky-cloudy",
      "use-density-map",
      "density-map",
      "density-multiplier",
      "shape-coverage",
      "shape-scale",
      "erosion-factor",
      "erosion-scale",
    ]),
  },
  {
    id: "cirrus",
    title: "卷云(高空云层)",
    defaultOpen: true,
    keys: new Set(["cirrus-cloudy", "cirrus-type", "cirrus-rain"]),
  },
]

const SKY_CLOUD_TRAILING_KEYS = new Set([
  "scattering-tint",
  "cloud-standalone-wind-control",
  "cloud-wind-speed",
  "cloud-wind-direction",
  "cloud-shadow",
])

const SKY_FOG_SUBBOXES: ReadonlyArray<NestedSubboxSpec> = [
  {
    id: "fog2",
    title: "次要雾",
    defaultOpen: false,
    keys: new Set(["fog2-density", "fog2-height-falloff", "fog2-height-offset"]),
  },
  {
    id: "volumetric-fog",
    title: "体积雾",
    defaultOpen: false,
    keys: new Set([
      "volumetric-fog-enable",
      "volumetric-fog-extinction-scale",
      "volumetric-fog-color",
    ]),
  },
]

const SKY_RAYLEIGH_KEYS = new Set([
  "rayleigh-exponential-distribution",
  "rayleigh-scattering-scale",
])

const SKY_MIE_KEYS = new Set([
  "mie-exponential-distribution",
  "mie-scattering-scale",
  "mie-absorption-scale",
  "mie-anisotropy",
])

const COMPASS_SUBBOX_KEYS = new Set([
  "show-compass",
  "compass-offset",
  "compass-size",
  "compass-background-image",
  "compass-needle-image",
  "compass-scale-compensation",
])

const SCENE_RENDER_SUBBOXES: ReadonlyArray<{
  id: string
  title: string
  keys: ReadonlySet<string>
}> = [
  {
    id: "render-quality",
    title: "渲染质量",
    keys: new Set(["anti-aliasing", "samples", "output-reference", "output-ratio"]),
  },
  {
    id: "gbuffer-precision",
    title: "GBuffer精度",
    keys: new Set(["PrePass-position-type", "PrePass-color-type", "PrePass-depth-type"]),
  },
]

const SCENE_POSTFX_SUBBOXES: ReadonlyArray<{
  id: string
  title: string
  keys: ReadonlySet<string>
}> = [
  {
    id: "vignette",
    title: "渐晕",
    keys: new Set(["vignette", "vignette-weight", "vignette-color"]),
  },
  {
    id: "dithering",
    title: "抖动",
    keys: new Set(["dithering", "dithering-intensity"]),
  },
  {
    id: "color-grading",
    title: "色彩分级",
    keys: new Set(["color-grading", "grading-texture", "grading-texture-level"]),
  },
]

const SPATIAL_DETECTION_SUBBOXES: ReadonlyArray<{
  id: string
  title: string
  keys: ReadonlySet<string>
}> = [
  {
    id: "distance",
    title: "距离检测",
    keys: new Set([
      "camera-distance-check",
      "check-camera",
      "camera-distance-camera",
      "camera-distance-distance",
      "distance-near",
      "distance-far",
    ]),
  },
  {
    id: "frustum",
    title: "相机视锥关系",
    keys: new Set([
      "camera-frustum-check",
      "check-frustum-camera",
      "always-select-as-active-mesh",
    ]),
  },
  {
    id: "entry",
    title: "相机位置关系",
    keys: new Set([
      "camera-enter-check",
      "hide-inside-when-outside",
      "hide-outside-when-inside",
    ]),
  },
]

function pieceSchemaCnLabel(schemaType: string): string {
  switch (schemaType) {
    case "ground":
    case "plane":
      return "平面"
    case "box":
      return "长方体"
    case "sphere":
      return "球体"
    case "cylinder":
      return "圆柱体"
    case "cone":
      return "圆锥体"
    case "polygon":
      return "多边形"
    case "pointLight":
    case "point-light":
      return "点光源"
    case "spotLight":
    case "volumetric-spot-light":
      return "聚光灯"
    case "volumetric-layer":
      return "灯光"
    case "ao-region":
      return "AO区域"
    case "directionalLight":
      return "平行光"
    case "animation":
      return "动画"
    case "path":
      return "路径"
    case "water":
      return "水体"
    case "shallowWater":
    case "shallow-water":
      return "浅水模拟"
    case "water-producer":
      return "出水点"
    case "material-brush":
      return "材质笔刷"
    case "terrain":
      return "地形"
    case "terrain-material-layer":
      return "地形材质层"
    case "gis-layer":
      return "GIS层"
    case "gis-imagery":
      return "GIS影像"
    case "gis-terrain":
      return "GIS地形"
    default:
      return schemaType
  }
}

const SCHEMA_RESET_FALLBACK_DEFAULTS: Record<string, Record<string, unknown>> = {
  scene: {
    "marker-scale-custom": 1,
  },
  sky: {
    "sky-texture": "",
    "sky-textures-cluster": [],
    "density-map": "",
    "sun-shadow-rangeMode": "auto-update",
  },
}

function SchemaGroupList({
  idPrefix,
  schemaType,
  groups,
  defsMap,
  options,
  disabled,
  openSections,
  onToggleSection,
  onPatch,
  onBatchPatch,
  isOptionDisabled,
  renderGroupBanner,
  renderGroupFooter,
  renderAfterOptionKey,
}: {
  idPrefix: string
  schemaType: string
  groups: KitOptionGroup[]
  defsMap: ReadonlyMap<string, KitOptionDefinition>
  options: Record<string, unknown>
  disabled: boolean
  openSections: Record<string, boolean>
  onToggleSection: (key: string, open: boolean) => void
  onPatch: (key: string, value: unknown) => void
  onBatchPatch?: (entries: Array<[string, unknown]>) => void
  isOptionDisabled?: (key: string) => boolean
  renderGroupBanner?: (groupName: string) => React.ReactNode
  renderGroupFooter?: (groupName: string) => React.ReactNode
  renderAfterOptionKey?: (groupName: string, optionKey: string) => React.ReactNode
}) {
  const [skyScatteringTab, setSkyScatteringTab] = useState<"rayleigh" | "mie">("rayleigh")
  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      {groups.map((group, idx) => {
        const sectionKey = `${idPrefix}::${group.tab}::${group.group}`
        const headerToggle = findSectionHeaderToggle(group)
        const toggleChecked = headerToggle
          ? Boolean(
              options[headerToggle.key] !== undefined
                ? options[headerToggle.key]
                : headerToggle.defaultValue,
            )
          : true
        const defaultOpen =
          schemaType === "scene"
            ? SCENE_DEFAULT_OPEN_GROUPS.has(group.group)
            : schemaType === "sky"
              ? SKY_DEFAULT_OPEN_GROUPS.has(group.group)
            : (schemaType === "terrain" &&
                  (group.group === "地形" ||
                    (group.group === "面板" && !toggleChecked) ||
                    (group.group === "物理仿真" && !toggleChecked) ||
                    (group.group === "空间位置检测" &&
                      !options["camera-frustum-check"] &&
                      !options["camera-distance-check"]))) ||
                (schemaType === "animation" && group.group === "基础设置") ||
                ((schemaType === "volumetric-spot-light" || schemaType === "point-light") &&
                  (group.group === "物理仿真" || group.group === "空间位置检测")) ||
                (schemaType === "ground" &&
                  (group.group === "裁切平面" ||
                    (group.group === "面板" && !toggleChecked) ||
                    group.group === "物理仿真" ||
                    group.group === "空间位置检测" ||
                    group.group === "数据关联" ||
                    group.group === "关联绑定" ||
                    group.group === "渲染"))
              ? false
              : idx < 2 ||
                group.group === "基础设置" ||
                (schemaType === "animation" && group.group === "动画") ||
                ((schemaType === "volumetric-spot-light" || schemaType === "point-light") &&
                  group.group === "变换") ||
                ((schemaType === "ground" ||
                  schemaType === "water" ||
                  schemaType === "shallow-water" ||
                  schemaType === "water-producer" ||
                  schemaType === "terrain" ||
                  schemaType === "material-brush") &&
                  (group.group === "变换" || (group.group === "面板" && toggleChecked))) ||
                (group.group === "空间位置检测" &&
                  (Boolean(options["camera-frustum-check"]) ||
                    Boolean(options["camera-distance-check"]) ||
                    Boolean(options["camera-enter-check"]))) ||
                group.group === "视角设置" ||
                group.group === "控制设置" ||
                group.group === "模型" ||
                group.group === "跟随控制" ||
                group.group === "物理仿真" ||
                group.group === "平面" ||
                group.group === "几何参数" ||
                group.group === "光源参数" ||
                group.group === "体积光源" ||
                group.group === "水体参数" ||
                group.group === "曲线面片" ||
                group.group === "地形" ||
                group.group === "地形参数" ||
                group.group === "材质笔刷" ||
                (schemaType === "water-material" &&
                  (group.group === "法线" || group.group === "反射" || group.group === "调试"))
        const isOpen = openSections[sectionKey] ?? defaultOpen
        const bodyDefs = headerToggle
          ? group.options.filter((def) => def.key !== headerToggle.key)
          : group.options
        const bodyDisabled = disabled || !toggleChecked
        const originSubDefs =
          group.group === "基础设置"
            ? bodyDefs.filter((def) => ORIGIN_SUBBOX_KEYS.has(def.key))
            : []
        const nonOriginDefs =
          originSubDefs.length > 0
            ? bodyDefs.filter((def) => !ORIGIN_SUBBOX_KEYS.has(def.key))
            : bodyDefs
        const isSceneBasic = schemaType === "scene" && group.group === "基础设置"
        const compassSubDefs = isSceneBasic
          ? nonOriginDefs.filter((def) => COMPASS_SUBBOX_KEYS.has(def.key))
          : []
        const firstCompassIdx = isSceneBasic
          ? nonOriginDefs.findIndex((def) => COMPASS_SUBBOX_KEYS.has(def.key))
          : -1
        const beforeCompassDefs =
          compassSubDefs.length > 0 && firstCompassIdx >= 0
            ? nonOriginDefs
                .slice(0, firstCompassIdx)
                .filter((def) => !COMPASS_SUBBOX_KEYS.has(def.key))
            : []
        const afterCompassDefs =
          compassSubDefs.length > 0 && firstCompassIdx >= 0
            ? nonOriginDefs
                .slice(firstCompassIdx)
                .filter((def) => !COMPASS_SUBBOX_KEYS.has(def.key))
            : []
        const sceneSubboxSpecs =
          schemaType === "scene" && group.group === "渲染"
            ? SCENE_RENDER_SUBBOXES
            : schemaType === "scene" && group.group === "后期"
              ? SCENE_POSTFX_SUBBOXES
              : group.group === "空间位置检测"
                ? SPATIAL_DETECTION_SUBBOXES
                : null
        const sceneSubboxGroups = sceneSubboxSpecs
          ? sceneSubboxSpecs
              .map((spec) => ({
                ...spec,
                defs: nonOriginDefs.filter((def) => spec.keys.has(def.key)),
              }))
              .filter((spec) => spec.defs.length > 0)
          : []
        const sceneSubboxKeySet = sceneSubboxSpecs
          ? new Set(sceneSubboxSpecs.flatMap((spec) => [...spec.keys]))
          : null
        const skyNestedSpecs: ReadonlyArray<NestedSubboxSpec> | null =
          schemaType === "sky" && group.group === "全局光照"
            ? SKY_GI_SUBBOXES
            : schemaType === "sky" && group.group === "云"
              ? SKY_CLOUD_SUBBOXES
              : schemaType === "sky" && group.group === "雾"
                ? SKY_FOG_SUBBOXES
                : null
        const skyNestedGroups = skyNestedSpecs
          ? skyNestedSpecs
              .map((spec) => ({
                ...spec,
                defs: nonOriginDefs.filter((def) => spec.keys.has(def.key)),
                nestedGroups: (spec.nested ?? [])
                  .map((sub) => ({
                    ...sub,
                    defs: nonOriginDefs.filter((def) => sub.keys.has(def.key)),
                  }))
                  .filter((sub) => sub.defs.length > 0),
              }))
              .filter((spec) => spec.defs.length > 0 || spec.nestedGroups.length > 0)
          : []
        const skyNestedKeySet = skyNestedSpecs
          ? new Set(
              skyNestedSpecs.flatMap((spec) => [
                ...spec.keys,
                ...(spec.nested ?? []).flatMap((sub) => [...sub.keys]),
              ]),
            )
          : null
        const isSkyCloudGroup = schemaType === "sky" && group.group === "云"
        const skyCloudTrailingDefs = isSkyCloudGroup
          ? nonOriginDefs.filter((def) => SKY_CLOUD_TRAILING_KEYS.has(def.key))
          : []
        const isSkyAtmoGroup = schemaType === "sky" && group.group === "大气散射"
        const skyRayleighDefs = isSkyAtmoGroup
          ? nonOriginDefs.filter((def) => SKY_RAYLEIGH_KEYS.has(def.key))
          : []
        const skyMieDefs = isSkyAtmoGroup
          ? nonOriginDefs.filter((def) => SKY_MIE_KEYS.has(def.key))
          : []
        const hasSkyScatteringTabs =
          isSkyAtmoGroup && (skyRayleighDefs.length > 0 || skyMieDefs.length > 0)
        const remainingBodyDefs =
          compassSubDefs.length > 0
            ? []
            : sceneSubboxKeySet
              ? nonOriginDefs.filter((def) => !sceneSubboxKeySet.has(def.key))
              : skyNestedKeySet
                ? nonOriginDefs.filter(
                    (def) =>
                      !skyNestedKeySet.has(def.key) &&
                      (!isSkyCloudGroup || !SKY_CLOUD_TRAILING_KEYS.has(def.key)),
                  )
                : hasSkyScatteringTabs
                  ? nonOriginDefs.filter(
                      (def) => !SKY_RAYLEIGH_KEYS.has(def.key) && !SKY_MIE_KEYS.has(def.key),
                    )
                  : nonOriginDefs
        const originSubKey = `${sectionKey}::origin-subbox`
        const originSubOpen = openSections[originSubKey] ?? true
        const compassSubKey = `${sectionKey}::compass-subbox`
        const compassSubOpen =
          openSections[compassSubKey] ?? Boolean(options["show-compass"])
        const renderOptionRow = (def: KitOptionDefinition) => (
          <div key={def.key}>
            <KitOptionRow
              idPrefix={idPrefix}
              def={def}
              sourceType={schemaType}
              rawVal={resolveOptionRawValue(def, options)}
              disabled={bodyDisabled || Boolean(isOptionDisabled?.(def.key))}
              defsByKey={defsMap}
              effectiveOptions={options}
              privateFields={[]}
              dataConditions={[]}
              onPatch={onPatch}
            />
            {renderAfterOptionKey?.(group.group, def.key)}
          </div>
        )
        const resetGroupOptions = () => {
          if (disabled) return
          const entries: Array<[string, unknown]> = []
          const resetDefs =
            schemaType === "sky"
              ? Array.from(defsMap.values()).filter(
                  (def) => !def.nested && !def.hidden && def.group === group.group,
                )
              : group.options
          for (const def of resetDefs) {
            if (schemaType !== "sky" && isOptionDisabled?.(def.key)) continue
            const fallback =
              schemaType === "animation" &&
              def.key === "animation-to" &&
              isOptionDisabled?.("animation-count-frame")
                ? options["animation-count-frame"]
                : (def.defaultValue ?? SCHEMA_RESET_FALLBACK_DEFAULTS[schemaType]?.[def.key])
            if (fallback !== undefined) {
              entries.push([def.key, fallback])
            }
          }
          if (schemaType === "sky" && group.group === "基础设置") {
            entries.push(["sky-textures-cluster", []])
          }
          if (entries.length === 0) return
          if (onBatchPatch) {
            onBatchPatch(entries)
          } else {
            for (const [key, fallback] of entries) {
              onPatch(key, fallback)
            }
          }
        }

        return (
          <InspectorSection
            key={sectionKey}
            title={group.group}
            tooltip={headerToggle?.tooltip}
            open={isOpen}
            onOpenChange={(nextOpen) => onToggleSection(sectionKey, nextOpen)}
            dimmed={Boolean(headerToggle && !toggleChecked)}
            onReset={resetGroupOptions}
            switchControl={
              headerToggle
                ? {
                    checked: toggleChecked,
                    disabled: disabled || Boolean(isOptionDisabled?.(headerToggle.key)),
                    ariaLabel: `${group.group}开关`,
                    onCheckedChange: (checked) => onPatch(headerToggle.key, checked),
                  }
                : undefined
            }
          >
            <div className={cn("panel-body", bodyDisabled && "pointer-events-none")}>
              {renderGroupBanner?.(group.group)}
              {originSubDefs.length > 0 && (
                <div className="mx-2 my-1.5 rounded-[2px] border border-border/80 bg-background/40">
                  <button
                    type="button"
                    onClick={() => onToggleSection(originSubKey, !originSubOpen)}
                    className={cn(
                      "flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-card/60",
                      originSubOpen && "border-b border-border/60",
                    )}
                  >
                    <ChevronDown
                      className={cn(
                        "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                        !originSubOpen && "-rotate-90",
                      )}
                      aria-hidden="true"
                    />
                    <span>选择设置</span>
                  </button>
                  {originSubOpen && (
                    <div className="py-1">{originSubDefs.map(renderOptionRow)}</div>
                  )}
                </div>
              )}
              {beforeCompassDefs.map(renderOptionRow)}
              {compassSubDefs.length > 0 && (
                <div
                  data-testid="scene-compass-subbox"
                  className="mx-2 my-1.5 rounded-[2px] border border-border/80 bg-background/40"
                >
                  <button
                    type="button"
                    aria-expanded={compassSubOpen}
                    onClick={() => onToggleSection(compassSubKey, !compassSubOpen)}
                    className={cn(
                      "flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-card/60",
                      compassSubOpen && "border-b border-border/60",
                    )}
                  >
                    <ChevronDown
                      className={cn(
                        "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                        !compassSubOpen && "-rotate-90",
                      )}
                      aria-hidden="true"
                    />
                    <span>指北针</span>
                  </button>
                  <div
                    className={cn("py-1", !compassSubOpen && "hidden")}
                    hidden={!compassSubOpen}
                  >
                    {compassSubDefs.map(renderOptionRow)}
                  </div>
                </div>
              )}
              {afterCompassDefs.map(renderOptionRow)}
              {remainingBodyDefs.map(renderOptionRow)}
              {sceneSubboxGroups.map((sub) => {
                const subKey = `${sectionKey}::${sub.id}`
                const subOpen = openSections[subKey] ?? true
                return (
                  <div
                    key={subKey}
                    data-testid={`${group.group === "空间位置检测" ? "spatial" : "scene"}-subbox-${sub.id}`}
                    className="panel-subgroup mx-2 my-1.5 rounded-[2px] border border-border/80 bg-background/40"
                  >
                    <button
                      type="button"
                      aria-expanded={subOpen}
                      onClick={() => onToggleSection(subKey, !subOpen)}
                      className={cn(
                        "flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-card/60",
                        subOpen && "border-b border-border/60",
                      )}
                    >
                      <ChevronDown
                        className={cn(
                          "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                          !subOpen && "-rotate-90",
                        )}
                        aria-hidden="true"
                      />
                      <span>{sub.title}</span>
                    </button>
                    {subOpen && <div className="py-1">{sub.defs.map(renderOptionRow)}</div>}
                  </div>
                )
              })}
              {skyNestedGroups.map((sub) => {
                const subKey = `${sectionKey}::sky-${sub.id}`
                const subOpen = openSections[subKey] ?? sub.defaultOpen
                return (
                  <div
                    key={subKey}
                    data-testid={`sky-subbox-${sub.id}`}
                    className="mx-0 my-1 rounded-[2px] border border-border/80 bg-background/40"
                  >
                    <button
                      type="button"
                      aria-expanded={subOpen}
                      onClick={() => onToggleSection(subKey, !subOpen)}
                      className={cn(
                        "flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-card/60",
                        subOpen && "border-b border-border/60",
                      )}
                    >
                      <ChevronDown
                        className={cn(
                          "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                          !subOpen && "-rotate-90",
                        )}
                        aria-hidden="true"
                      />
                      <span>{sub.title}</span>
                    </button>
                    {subOpen && (
                      <div className="flex flex-col gap-1.5 px-1.5 py-1.5">
                        {sub.defs.map(renderOptionRow)}
                        {sub.nestedGroups.map((nested) => {
                          const nestedKey = `${subKey}::${nested.id}`
                          const nestedOpen = openSections[nestedKey] ?? nested.defaultOpen
                          return (
                            <div
                              key={nestedKey}
                              data-testid={`sky-subbox-${nested.id}`}
                              className="mx-0 my-0.5 rounded-[2px] border border-border/70 bg-background/50"
                            >
                              <button
                                type="button"
                                aria-expanded={nestedOpen}
                                onClick={() => onToggleSection(nestedKey, !nestedOpen)}
                                className={cn(
                                  "flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-card/60",
                                  nestedOpen && "border-b border-border/60",
                                )}
                              >
                                <ChevronDown
                                  className={cn(
                                    "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                                    !nestedOpen && "-rotate-90",
                                  )}
                                  aria-hidden="true"
                                />
                                <span>{nested.title}</span>
                              </button>
                              {nestedOpen && (
                                <div className="flex flex-col gap-1.5 px-1.5 py-1.5">
                                  {nested.defs.map(renderOptionRow)}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
              {skyCloudTrailingDefs.map(renderOptionRow)}
              {hasSkyScatteringTabs && (
                <div
                  data-testid="sky-subbox-scattering-tabs"
                  className="mx-0 my-1 rounded-[2px] border border-border/80 bg-background/40"
                >
                  <div
                    role="tablist"
                    aria-label="大气散射类型"
                    className="grid grid-cols-2 border-b border-border/60 bg-card/40"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={skyScatteringTab === "rayleigh"}
                      onClick={() => setSkyScatteringTab("rayleigh")}
                      className={cn(
                        "h-7 text-xs font-medium transition-colors",
                        skyScatteringTab === "rayleigh"
                          ? "border-b-2 border-primary text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      瑞利散射
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={skyScatteringTab === "mie"}
                      onClick={() => setSkyScatteringTab("mie")}
                      className={cn(
                        "h-7 border-l border-border/60 text-xs font-medium transition-colors",
                        skyScatteringTab === "mie"
                          ? "border-b-2 border-primary text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      米氏散射
                    </button>
                  </div>
                  <div className="flex flex-col gap-1.5 px-1.5 py-1.5">
                    {(skyScatteringTab === "rayleigh" ? skyRayleighDefs : skyMieDefs).map(
                      renderOptionRow,
                    )}
                  </div>
                </div>
              )}
              {renderGroupFooter?.(group.group)}
            </div>
          </InspectorSection>
        )
      })}
    </div>
  )
}

/* ============================================================================
 * P01 Scene Adapter
 * ========================================================================== */

export function twinSceneToP01Options(scene: TwinSceneDocument): Record<string, unknown> {
  const ss = scene.sceneSettings ?? createDefaultTwinSceneSettings()
  const wo = ss.worldOrigin ?? {}
  const dn = ss.dayNight ?? {}
  const l3d = ss.light3d ?? {}
  const q = ss.quality ?? {}
  const pp = ss.postProcess ?? {}
  const comp = ss.compass ?? {}

  const presets =
    wo.presets && wo.presets.length > 0
      ? wo.presets
      : [{ name: "位置1", lon: wo.lon ?? 120, lat: wo.lat ?? 30.28, alt: wo.alt ?? 5.1 }]
  const presetCluster: Record<string, unknown> = {
    indexes: presets.map((_, i) => `preset-${i}`),
  }
  presets.forEach((p, i) => {
    presetCluster[`preset-${i}`] = {
      "preset-origin-name": p.name,
      "preset-origin-point": [p.lon, p.lat, p.alt],
    }
  })

  return {
    "independent-origin-enable": Boolean(wo.adaptive),
    "origin-current": wo.activePresetIndex ?? 0,
    "independent-origin-point": [wo.lon ?? 120, wo.lat ?? 30.28, wo.alt ?? 5.1],
    "child-selection-exclusive": Boolean(ss.childSelectionExclusive),
    "use-cesium-camera": Boolean(ss.useCesiumCamera),
    "active-camera": ss.useCesiumCamera
      ? "__cesium__"
      : (ss.mainCameraId ?? scene.cameras?.[0]?.id ?? "cam-main"),
    "viewport-shading": ss.viewportShading ?? "rendered",
    "marker-scale": 1,
    "marker-scale-custom": ss.plotScale ?? 1,
    "mini-axis": Boolean(ss.axisHelper),
    "show-compass": Boolean(comp.visible),
    "compass-offset": comp.offset ?? [20, 20],
    "compass-size": comp.size ?? [48, 48],
    "compass-background-image": comp.backgroundImage ?? "",
    "compass-needle-image": comp.needleImage ?? "",
    "compass-scale-compensation": Boolean(comp.scaleCompensation),
    "scene-mode": ss.sceneMode ?? "only3d",

    "day-night-switching-mode":
      dn.mode === "elapsed" || dn.mode === "pass"
        ? "pass"
        : dn.mode === "system"
          ? "system"
          : "custom",
    daytime: dn.hour ?? 8,
    "time-scale": dn.cycleMinutes ?? 60,
    "time-zone": dn.timezone ?? 8,

    "origin-adaptive-enable": Boolean(wo.adaptive),
    "adaptive-origin-altitude": wo.alt ?? 5.1,
    "adaptive-origin-point": [wo.lon ?? 120, wo.lat ?? 30.28, wo.alt ?? 5.1],
    "origin-point-index": wo.activePresetIndex ?? 0,
    "preset-origin-cluster": presetCluster,

    "fast3d-mode":
      l3d.mode === "on"
        ? "always"
        : l3d.mode === "mobileOnly"
          ? "mobile"
          : l3d.mode === "promptBeforeLoad"
            ? "choose"
            : l3d.mode === "autoByPerformance"
              ? "performance"
              : "never",
    "fast3d-cache-bytes":
      l3d.cacheBytes !== undefined && l3d.cacheBytes >= 1024 * 1024
        ? Math.max(256, Math.min(2048, Math.round(l3d.cacheBytes / (1024 * 1024))))
        : (l3d.cacheBytes ?? 512),
    "gpu-scores":
      l3d.minGpuScore !== undefined && l3d.minGpuScore > 100
        ? Math.max(0, Math.min(100, Math.round(l3d.minGpuScore / 100)))
        : (l3d.minGpuScore ?? 0),
    "anti-aliasing": q.aa === "taa" ? "TAA" : q.aa === "none" ? "none" : "MSAA",
    samples: String(q.msaaSamples ?? 4),
    "output-reference": q.resolutionMode === "screen" ? "screen" : "widget",
    "output-ratio": q.resolutionScale ?? 1,
    "PrePass-position-type": q.highPosPrecision ? "high" : "low",
    "PrePass-color-type": q.highColorPrecision ? "high" : "low",
    "PrePass-depth-type": q.highDepthPrecision ? "high" : "low",

    contrast: pp.contrast ?? 1,
    saturation: pp.saturation ?? 0,
    hue: pp.hue ?? 0,
    density: pp.hueIntensity ?? 0,
    brightness: pp.brightness ?? 0,
    "tone-mapping-type": pp.toneMapping === "none" ? "" : "ACES",
    vignette: Boolean(pp.vignette?.enabled),
    "vignette-weight": pp.vignette?.weight ?? 10,
    "vignette-color": pp.vignette?.color ?? "#000000",
    dithering: Boolean(pp.dithering?.enabled),
    "dithering-intensity": pp.dithering?.intensity ?? 0.12,
    "color-grading": Boolean(pp.colorGrading?.enabled),
    "grading-texture": pp.colorGrading?.lutUrl ?? "",
    "grading-texture-level": pp.colorGrading?.intensity ?? 1,

    "exposure-mode":
      pp.exposure?.mode === "histogramAuto"
        ? "histogram"
        : pp.exposure?.mode === "basicAuto"
          ? "basic"
          : "manual",
    exposure: pp.exposure?.value ?? 1,
    "exposure-compensation": pp.exposure?.compensation ?? 0,
    "exposure-speedUp": pp.exposure?.speedUp ?? 3,
    "exposure-speedDown": pp.exposure?.speedDown ?? 1,
    "exposure-lowPercent": pp.exposure?.lowPercent ?? 10,
    "exposure-highPercent": pp.exposure?.highPercent ?? 90,

    bloom: Boolean(pp.bloom?.enabled),
    "bloom-weight": pp.bloom?.weight ?? 1,
    "bloom-texture-ratio": pp.bloom?.textureRatio ?? 1,
    "bloom-level": (() => {
      const defaultKernels = [pp.bloom?.kernel ?? 0.3, 0.3, 0.3, 0.3, 0.3, 0.3]
      const layers = pp.bloom?.layers
      const cluster: Record<string, unknown> = {
        indexes: ["层1", "层2", "层3", "层4", "层5", "层6"],
      }
      for (let i = 0; i < 6; i += 1) {
        const key = `层${i + 1}`
        const saved = layers?.[i]
        cluster[key] = {
          "bloom-level-kernel": saved?.kernel ?? defaultKernels[i]!,
          "bloom-level-tint": saved?.tint ?? pp.bloom?.tint ?? [0.3465, 0.3465, 0.3465],
        }
      }
      return cluster
    })(),
    "bloom-level-kernel": pp.bloom?.kernel ?? 0.3,
    "bloom-level-tint": pp.bloom?.tint ?? [0.3465, 0.3465, 0.3465],

    glow: Boolean(pp.glow?.enabled),
    "glow-intensity": pp.glow?.intensity ?? 1,
    "glow-main-texture-ratio": pp.glow?.mainTextureRatio ?? 0.5,

    SSR: Boolean(pp.ssr?.enabled),
    "SSR-strength": pp.ssr?.strength ?? 5,
    "SSR-reflection-energy-attenuation": pp.ssr?.attenuation ?? 1,
    "SSR-blur-strength": pp.ssr?.blurStrength ?? 0.03,
    "SSR-high-precision-edge": Boolean(pp.ssr?.highPrecisionEdge),

    ao: Boolean(pp.ao?.enabled),
    "ao-mode": pp.ao?.mode === "gtao" ? "gtao" : "ssao",
    "ssao-strength": pp.ao?.ssaoStrength ?? 1,
    "ssao-radius": pp.ao?.ssaoRadius ?? 1,
    "gtao-maxDistance": pp.ao?.gtaoMaxDistance ?? 10,
    "gtao-maxPixel": pp.ao?.gtaoMaxPixel ?? 10,
    "gtao-darkFactor": pp.ao?.gtaoDarkFactor ?? 1,
    "gtao-rayMarchSegment": pp.ao?.gtaoSteps ?? 6,

    motionBlur: Boolean(pp.motionBlur?.enabled),
    "motion-blur-strength": pp.motionBlur?.strength ?? 1,
    "motion-blur-samples": pp.motionBlur?.samples ?? 32,
    "motion-blur-object": Boolean(pp.motionBlur?.perObject),

    depthOfField: Boolean(pp.dof?.enabled),
    "depth-of-field-factor": pp.dof?.factor ?? 10,
    "depth-of-field-focus-distance": pp.dof?.focusDistance ?? 2000,
    "depth-of-field-blur-level": pp.dof?.blurLevel ?? "medium",

    heatDistortion: Boolean(pp.heatDistortion?.enabled),
    "heat-distortion-strength": pp.heatDistortion?.strength ?? 1,
    "heat-distortion-density": pp.heatDistortion?.density ?? 1,
    "heat-distortion-frequency": pp.heatDistortion?.frequency ?? 1,

    "disable-pre-pass-renderer": Boolean(q.disablePrepass),
    "preset-ssr": Boolean(q.preloadSsr),
    "preset-volumetric-system": q.preloadVolumetricLight ?? true,
    "preset-gtao": Boolean(q.preloadAo),
    "preset-contact-shadow": Boolean(q.preloadContactShadow),
    "shader-warmup-file": q.warmupFile ?? "",
  }
}

export function applyP01OptionPatch(
  scene: TwinSceneDocument,
  key: string,
  value: unknown,
): TwinSceneDocument {
  const prevSs = scene.sceneSettings ?? createDefaultTwinSceneSettings()
  const ss = {
    ...prevSs,
    worldOrigin: { ...prevSs.worldOrigin },
    dayNight: { ...prevSs.dayNight },
    light3d: { ...prevSs.light3d },
    quality: { ...prevSs.quality },
    compass: { ...prevSs.compass },
    postProcess: {
      ...prevSs.postProcess,
      vignette: { ...prevSs.postProcess?.vignette },
      dithering: { ...prevSs.postProcess?.dithering },
      colorGrading: { ...prevSs.postProcess?.colorGrading },
      exposure: { ...prevSs.postProcess?.exposure },
      bloom: { ...prevSs.postProcess?.bloom },
      glow: { ...prevSs.postProcess?.glow },
      ssr: { ...prevSs.postProcess?.ssr },
      ao: { ...prevSs.postProcess?.ao },
      motionBlur: { ...prevSs.postProcess?.motionBlur },
      dof: { ...prevSs.postProcess?.dof },
      heatDistortion: { ...prevSs.postProcess?.heatDistortion },
    },
  }

  switch (key) {
    case "independent-origin-enable":
    case "origin-adaptive-enable":
      ss.worldOrigin.adaptive = Boolean(value)
      break
    case "independent-origin-point":
    case "adaptive-origin-point": {
      const [lon, lat, alt] = asVec3(value, [120, 30.28, 5.1])
      ss.worldOrigin.lon = lon
      ss.worldOrigin.lat = lat
      ss.worldOrigin.alt = alt
      break
    }
    case "adaptive-origin-altitude":
      ss.worldOrigin.alt = asNum(value, 5.1)
      break
    case "origin-current":
    case "origin-point-index":
      ss.worldOrigin.activePresetIndex = Math.max(0, Math.round(asNum(value, 0)))
      break
    case "child-selection-exclusive":
      ss.childSelectionExclusive = Boolean(value)
      break
    case "use-cesium-camera":
      ss.useCesiumCamera = Boolean(value)
      break
    case "active-camera": {
      const camVal = asStr(value)
      if (camVal === "__cesium__") {
        ss.useCesiumCamera = true
      } else if (camVal) {
        ss.useCesiumCamera = false
        ss.mainCameraId = camVal
      }
      break
    }
    case "viewport-shading":
      if (value === "wireframe" || value === "solid" || value === "rendered") {
        ss.viewportShading = value
      }
      break
    case "scene-mode":
      ss.sceneMode = value === "hybrid25d" ? "hybrid25d" : "only3d"
      break
    case "marker-scale":
    case "marker-scale-custom":
      ss.plotScale = asNum(value, 1)
      break
    case "mini-axis":
      ss.axisHelper = Boolean(value)
      break
    case "show-compass":
      ss.compass.visible = Boolean(value)
      break
    case "compass-offset":
      ss.compass.offset = asVec2(value, [20, 20])
      break
    case "compass-size":
      ss.compass.size = asVec2(value, [48, 48])
      break
    case "compass-background-image":
      ss.compass.backgroundImage = typeof value === "string" ? value : ""
      break
    case "compass-needle-image":
      ss.compass.needleImage = typeof value === "string" ? value : ""
      break
    case "compass-scale-compensation":
      ss.compass.scaleCompensation = Boolean(value)
      break

    case "day-night-switching-mode":
      ss.dayNight.mode =
        value === "pass" || value === "elapsed"
          ? "elapsed"
          : value === "system"
            ? "system"
            : "manual"
      break
    case "daytime":
      ss.dayNight.hour = Math.max(0, Math.min(24, asNum(value, 8)))
      break
    case "time-scale":
      ss.dayNight.cycleMinutes = asNum(value, 60)
      break
    case "time-zone":
      ss.dayNight.timezone = Math.round(asNum(value, 8))
      break

    case "fast3d-mode":
      ss.light3d.mode =
        value === "always"
          ? "on"
          : value === "mobile"
            ? "mobileOnly"
            : value === "choose"
              ? "promptBeforeLoad"
              : value === "performance"
                ? "autoByPerformance"
                : "off"
      break
    case "fast3d-cache-bytes": {
      const raw = asNum(value, 512)
      ss.light3d.cacheBytes =
        raw >= 1024 * 1024
          ? Math.max(64, Math.min(2048, Math.round(raw / (1024 * 1024))))
          : Math.max(0, Math.round(raw))
      break
    }
    case "gpu-scores": {
      const raw = asNum(value, 0)
      ss.light3d.minGpuScore =
        raw > 100
          ? Math.max(0, Math.min(100, Math.round(raw / 100)))
          : Math.max(0, Math.min(100, Math.round(raw)))
      break
    }
    case "anti-aliasing":
      ss.quality.aa = value === "TAA" ? "taa" : value === "none" ? "none" : "msaa"
      break
    case "samples":
      ss.quality.msaaSamples = Math.max(1, Math.min(8, Math.round(asNum(value, 4))))
      break
    case "output-reference":
      ss.quality.resolutionMode = value === "screen" ? "screen" : "component"
      break
    case "output-ratio":
      ss.quality.resolutionScale = asNum(value, 1)
      break
    case "PrePass-position-type":
      ss.quality.highPosPrecision = value === "high"
      break
    case "PrePass-color-type":
      ss.quality.highColorPrecision = value === "high"
      break
    case "PrePass-depth-type":
      ss.quality.highDepthPrecision = value === "high"
      break
    case "disable-pre-pass-renderer":
      ss.quality.disablePrepass = Boolean(value)
      break
    case "preset-ssr":
      ss.quality.preloadSsr = Boolean(value)
      break
    case "preset-volumetric-system":
      ss.quality.preloadVolumetricLight = Boolean(value)
      break
    case "preset-gtao":
      ss.quality.preloadAo = Boolean(value)
      break
    case "preset-contact-shadow":
      ss.quality.preloadContactShadow = Boolean(value)
      break
    case "shader-warmup-file":
      ss.quality.warmupFile = typeof value === "string" ? value : ""
      break

    case "contrast":
      ss.postProcess.contrast = asNum(value, 1)
      break
    case "saturation":
      ss.postProcess.saturation = asNum(value, 0)
      break
    case "hue":
      ss.postProcess.hue = asNum(value, 0)
      break
    case "density":
      ss.postProcess.hueIntensity = asNum(value, 0)
      break
    case "brightness":
      ss.postProcess.brightness = asNum(value, 0)
      break
    case "tone-mapping-type":
      ss.postProcess.toneMapping = value === "" || value === "none" ? "none" : "aces"
      break
    case "vignette":
      ss.postProcess.vignette.enabled = Boolean(value)
      break
    case "vignette-weight":
      ss.postProcess.vignette.weight = asNum(value, 10)
      break
    case "vignette-color":
      ss.postProcess.vignette.color = asStr(value) ?? "#000000"
      break
    case "dithering":
      ss.postProcess.dithering.enabled = Boolean(value)
      break
    case "dithering-intensity":
      ss.postProcess.dithering.intensity = asNum(value, 0.12)
      break
    case "color-grading":
      ss.postProcess.colorGrading.enabled = Boolean(value)
      break
    case "grading-texture":
      ss.postProcess.colorGrading.lutUrl = typeof value === "string" ? value : ""
      break
    case "grading-texture-level":
      ss.postProcess.colorGrading.intensity = asNum(value, 1)
      break
    case "exposure-mode":
      ss.postProcess.exposure.mode =
        value === "histogram"
          ? "histogramAuto"
          : value === "basic"
            ? "basicAuto"
            : "manual"
      break
    case "exposure":
      ss.postProcess.exposure.value = asNum(value, 1)
      break
    case "exposure-compensation":
      ss.postProcess.exposure.compensation = asNum(value, 0)
      break
    case "exposure-speedUp":
      ss.postProcess.exposure.speedUp = asNum(value, 3)
      break
    case "exposure-speedDown":
      ss.postProcess.exposure.speedDown = asNum(value, 1)
      break
    case "exposure-lowPercent":
      ss.postProcess.exposure.lowPercent = asNum(value, 10)
      break
    case "exposure-highPercent":
      ss.postProcess.exposure.highPercent = asNum(value, 90)
      break
    case "bloom":
      ss.postProcess.bloom.enabled = Boolean(value)
      break
    case "bloom-weight":
      ss.postProcess.bloom.weight = asNum(value, 1)
      break
    case "bloom-texture-ratio":
      ss.postProcess.bloom.textureRatio = asNum(value, 1)
      break
    case "bloom-level": {
      if (value && typeof value === "object") {
        const rec = value as Record<string, unknown>
        const idxs = Array.isArray(rec.indexes)
          ? rec.indexes.map((x) => String(x))
          : Object.keys(rec).filter((k) => k !== "indexes")
        const parsedLayers = idxs.map((idKey) => {
          const item =
            rec[idKey] && typeof rec[idKey] === "object"
              ? (rec[idKey] as Record<string, unknown>)
              : {}
          return {
            kernel: Math.max(0, Math.min(64, asNum(item["bloom-level-kernel"], ss.postProcess.bloom.kernel ?? 0.3))),
            tint: normalizeRgbTintToHex(item["bloom-level-tint"], ss.postProcess.bloom.tint ?? "#585858"),
          }
        })
        if (parsedLayers.length > 0) {
          ss.postProcess.bloom.layers = parsedLayers
          ss.postProcess.bloom.kernel = parsedLayers[0]!.kernel
          ss.postProcess.bloom.tint = parsedLayers[0]!.tint
        }
      }
      break
    }
    case "bloom-level-kernel":
      ss.postProcess.bloom.kernel = asNum(value, 0.3)
      break
    case "bloom-level-tint":
      ss.postProcess.bloom.tint = normalizeRgbTintToHex(value, "#585858")
      break
    case "glow":
      ss.postProcess.glow.enabled = Boolean(value)
      break
    case "glow-intensity":
      ss.postProcess.glow.intensity = asNum(value, 1)
      break
    case "glow-main-texture-ratio":
      ss.postProcess.glow.mainTextureRatio = asNum(value, 0.5)
      break
    case "SSR":
      ss.postProcess.ssr.enabled = Boolean(value)
      break
    case "SSR-strength":
      ss.postProcess.ssr.strength = asNum(value, 5)
      break
    case "SSR-reflection-energy-attenuation":
      ss.postProcess.ssr.attenuation = asNum(value, 1)
      break
    case "SSR-blur-strength":
      ss.postProcess.ssr.blurStrength = asNum(value, 0.03)
      break
    case "SSR-high-precision-edge":
      ss.postProcess.ssr.highPrecisionEdge = Boolean(value)
      break
    case "ao":
      ss.postProcess.ao.enabled = Boolean(value)
      break
    case "ao-mode":
      ss.postProcess.ao.mode = value === "gtao" ? "gtao" : "ssao"
      break
    case "ssao-strength":
      ss.postProcess.ao.ssaoStrength = asNum(value, 1)
      break
    case "ssao-radius":
      ss.postProcess.ao.ssaoRadius = asNum(value, 1)
      break
    case "gtao-maxDistance":
      ss.postProcess.ao.gtaoMaxDistance = asNum(value, 10)
      break
    case "gtao-maxPixel":
      ss.postProcess.ao.gtaoMaxPixel = asNum(value, 10)
      break
    case "gtao-darkFactor":
      ss.postProcess.ao.gtaoDarkFactor = asNum(value, 1)
      break
    case "gtao-rayMarchSegment":
      ss.postProcess.ao.gtaoSteps = Math.max(1, Math.round(asNum(value, 6)))
      break
    case "motionBlur":
      ss.postProcess.motionBlur.enabled = Boolean(value)
      break
    case "motion-blur-strength":
      ss.postProcess.motionBlur.strength = asNum(value, 1)
      break
    case "motion-blur-samples":
      ss.postProcess.motionBlur.samples = Math.max(1, Math.round(asNum(value, 32)))
      break
    case "motion-blur-object":
      ss.postProcess.motionBlur.perObject = Boolean(value)
      break
    case "depthOfField":
      ss.postProcess.dof.enabled = Boolean(value)
      break
    case "depth-of-field-factor":
      ss.postProcess.dof.factor = asNum(value, 10)
      break
    case "depth-of-field-focus-distance":
      ss.postProcess.dof.focusDistance = asNum(value, 2000)
      break
    case "depth-of-field-blur-level":
      ss.postProcess.dof.blurLevel =
        value === "low" ? "low" : value === "high" ? "high" : "medium"
      break
    case "heatDistortion":
      ss.postProcess.heatDistortion.enabled = Boolean(value)
      break
    case "heat-distortion-strength":
      ss.postProcess.heatDistortion.strength = asNum(value, 1)
      break
    case "heat-distortion-density":
      ss.postProcess.heatDistortion.density = asNum(value, 1)
      break
    case "heat-distortion-frequency":
      ss.postProcess.heatDistortion.frequency = asNum(value, 1)
      break
    case "preset-origin-cluster": {
      if (value && typeof value === "object") {
        const rec = value as Record<string, unknown>
        const idxs = Array.isArray(rec.indexes) ? rec.indexes : []
        ss.worldOrigin.presets = idxs.map((idKey, i) => {
          const item = (rec[String(idKey)] ?? {}) as Record<string, unknown>
          const pt = asVec3(item["preset-origin-point"], [120, 30.28, 0])
          return {
            name: asStr(item["preset-origin-name"]) ?? `原点 ${i + 1}`,
            lon: pt[0],
            lat: pt[1],
            alt: pt[2],
          }
        })
      }
      break
    }
    default:
      break
  }

  return {
    ...scene,
    sceneSettings: ss,
  }
}

/* ============================================================================
 * P02 Sky Adapter
 * ========================================================================== */

export function twinSkyToP02Options(scene: TwinSceneDocument): Record<string, unknown> {
  const sky = scene.sky ?? createDefaultTwinSkySettings()
  const sun = sky.sun ?? {}
  const amb = sky.ambient ?? {}
  const ibl = sky.ibl ?? {}
  const clouds = sky.clouds ?? {}
  const fog = sky.fog ?? {}
  const atmo = sky.atmosphere ?? {}
  const weather = sky.weather ?? {}
  const birds = sky.birds ?? {}
  const night = sky.nightSky ?? {}

  const iblValue =
    ibl.source === "sky" || (!ibl.source && !ibl.url) ? "sky" : (ibl.url ?? "")
  const rawRes = Number(sun.shadowResolution ?? 4096)
  const normShadowRes = rawRes <= 1024 ? "1024" : rawRes <= 2048 ? "2048" : "4096"
  const normCascades = Math.min(4, Math.max(2, Math.round(Number(sun.cascades ?? 3) || 3)))
  const rawCirrus = String(clouds.cirrusType ?? "0").trim().toLowerCase()
  const normCirrusType =
    rawCirrus === "0.5" || rawCirrus === "floccus" || rawCirrus === "patch"
      ? "0.5"
      : rawCirrus === "1" || rawCirrus === "dot" || rawCirrus === "spot" || rawCirrus === "spotted"
        ? "1"
        : "0"
  const normCloudControl = clouds.controlMode === "advanced" ? "advanced" : "simple"

  return {
    "sky-type": sky.type === "static" ? "static" : "dynamic3d",
    "sky-color": sky.skyColor ?? "#000000",
    "sky-alpha": sky.skyAlpha ?? 1,
    "sky-texture-type":
      sky.skyTextureType === "multi" || sky.skyTextureType === "cube" ? "multi" : "single",
    "sky-texture": sky.hdriUrl ?? "",
    "sky-texture-intensity": sky.skyMapIntensity ?? 1,
    "lensflare-intensity": sky.lensFlareIntensity ?? 1,

    "sun-intensity": sun.intensity ?? 5,
    "sun-affect-sky": sun.affectSky ?? true,
    "sun-diffuse": sun.color ?? "#ffffff",
    "auto-sun-diffuse": sun.atmosphereTint ?? true,
    "sun-azimuth": sun.azimuthDeg ?? 0,
    "sun-shadowEnabled": sun.shadowsEnabled ?? true,
    "sun-shadowGenerator-type":
      sun.shadowType === "standard" ? "ShadowGenerator" : "CascadedShadowGenerator",
    "sun-cascadedShadow-rangeMode":
      sun.shadowRangeMode === "areaBox" ? "area-box" : "default",
    "sun-shadowGenerator-numCascades": normCascades,
    "sun-shadowMapSize": normShadowRes,
    "sun-shadow-darkness": sun.shadowStrength ?? 1,
    "sun-shadow-bias": sun.shadowBias ?? 0.0005,
    "sun-shadow-bias2": sun.shadowBias2 ?? 0.00005,
    "sun-shadow-normal-bias": sun.shadowNormalBias ?? 0.0001,
    "sun-shadow-normal-bias2": sun.shadowNormalBias2 ?? 0.0001,
    "sun-shadow-rangeMode":
      sun.shadowRangeMode === "manualFrustum"
        ? "manual-frustum"
        : sun.shadowRangeMode === "areaBox"
          ? "area-box"
          : "auto-update",
    "sun-shadow-autoCalcShadowZBounds": Boolean(sun.autoCalcShadowZBounds),
    "sun-shadow-areaCenter": sun.shadowAreaCenter ?? [0, 0, 0],
    "sun-shadow-areaSize": sun.shadowAreaSize ?? [200, 200, 200],
    "sun-shadow-frustumSize": sun.shadowFrustumSize ?? 1024,
    "sun-shadow-refresh-rate": sun.refreshInterval ?? 1,
    "sun-shadow-lambda": sun.shadowLambda ?? 1,
    "sun-shadow-mesh-culling": Boolean(sun.cullOutsideFrustum),
    "sun-shadow-max-building-height": sun.maxBuildingHeight ?? 100,
    "sun-shadow-fill-light-color": sun.sunShadowFillLightColor ?? "#000000",
    "light-shaft-bloom-enable": Boolean(sun.godRays?.enabled),
    "light-shaft-bloom-scale": sun.godRays?.intensity ?? 0.5,
    "light-shaft-max-brightness": sun.godRays?.maxBrightness ?? 2,
    "light-shaft-bloom-tint": sun.godRays?.color ?? "#ffffff",
    "contact-shadow-enable": Boolean(sun.contactShadows?.enabled),
    "contact-shadow-darkness": sun.contactShadows?.intensity ?? 0.2,
    "contact-shadow-step-count": sun.contactShadows?.stepCount ?? 8,
    "contact-shadow-ray-length": sun.contactShadows?.rayLength ?? 500,
    "ambient-intensity": amb.intensity ?? 0.1,
    "ambient-diffuseColor": amb.topColor ?? "#ffffff",
    "ambient-groundColor": amb.bottomColor ?? "#222222",
    "enviroment-texture": iblValue,
    "enviroment-texture-rotationY": ibl.rotationDeg ?? 0,
    "enviroment-reflection-intensity": ibl.reflectionIntensity ?? 1,
    "enviroment-diffuse-intensity": ibl.diffuseIntensity ?? 0,

    "global-wind-speed": weather.windSpeed ?? 25,
    "global-wind-direction": weather.windDirDeg ?? 0,
    "select-weather":
      weather.weatherType === "rain" || weather.weatherType === "snow"
        ? weather.weatherType
        : "none",
    "rainfall-strength": weather.rainIntensity ?? 1,
    "ponding-strength": weather.puddleIntensity ?? 0,
    "lightning-frequency": weather.lightningFrequency ?? 1,
    "snowfall-strength": weather.snowIntensity ?? 1,
    "snow-cover-strength": weather.snowAccumulation ?? 0,

    starry: night.starry ?? 0.7,
    "lunar-phase": night.lunarPhase ?? 0,
    "moon-scale": night.moonScale ?? 1,

    cloud: clouds.enabled ?? false,
    "cloud-quality":
      clouds.quality === "high" ? "2" : clouds.quality === "medium" ? "1" : "0",
    "num-primary-steps": clouds.primarySteps ?? 48,
    "num-light-steps": clouds.lightSteps ?? 8,
    "lowest-cloud-altitude": clouds.altitudeM ?? 1500,
    "cloud-thickness": clouds.thicknessM ?? 4000,
    "cloud-control": normCloudControl,
    "sky-cloudy": clouds.coverage ?? 0.5,
    "use-density-map": Boolean(clouds.useCloudMap),
    "density-map": clouds.densityMapUrl ?? "",
    "density-multiplier": clouds.density ?? 0.35,
    "shape-coverage": clouds.coverage ?? 0.6,
    "shape-scale": clouds.repeat ?? 3.5,
    "erosion-factor": clouds.erosionStrength ?? 1,
    "erosion-scale": clouds.erosionRepeat ?? 80,
    "cirrus-cloudy": clouds.cirrusRatio ?? 1,
    "cirrus-type": normCirrusType,
    "cirrus-rain": clouds.cirrusDensity ?? 1,
    "scattering-tint": clouds.scatterColor ?? "#000000",
    "cloud-standalone-wind-control": clouds.independentWind ?? true,
    "cloud-wind-speed": clouds.windSpeedKmh ?? 50,
    "cloud-wind-direction": clouds.windDirDeg ?? 0,
    "cloud-shadow": Boolean(clouds.castShadows),

    "fog-density": fog.density ?? 0,
    "fog-height-falloff": fog.heightFalloff ?? 0.2,
    "fog-height-offset": fog.heightOffset ?? 0,
    "fog-max-opacity": fog.maxOpacity ?? 1,
    "fog-start-distance": fog.startDistance ?? 0,
    "fog-cutoff-distance": fog.endDistance ?? 0,
    "fog-max-observer-height": fog.maxViewAltitudeM ?? 65536,
    "fog-color": fog.color ?? "#000000",
    "auto-fog-color": fog.affectByAtmosphere ?? true,
    "sun-affects-fog-color": fog.affectBySun ?? true,
    "fog-directional-inscattering-exponent": fog.sunScatterExponent ?? 2,
    "fog-directional-inscattering-start-distance": fog.sunScatterStart ?? 0,
    "fog2-density": fog.secondaryDensity ?? 0,
    "fog2-height-falloff": fog.secondaryFalloff ?? 0.2,
    "fog2-height-offset": fog.secondaryOffset ?? 0,
    "volumetric-fog-enable": Boolean(fog.volumetricEnabled),
    "volumetric-fog-extinction-scale": (fog.volumetricExtinctionRange ?? 500) / 500,
    "volumetric-fog-color": fog.volumetricColor ?? "#ffffff",

    "ground-tint": atmo.groundColor ?? "#000000",
    "aerial-perspective": atmo.aerialPerspective ?? true,
    "multi-scattering-factor": atmo.multiScattering ?? 1,
    "rayleigh-exponential-distribution": atmo.rayleighExponent ?? 8,
    "rayleigh-scattering-scale": atmo.rayleighScale ?? 0.0331,
    "mie-exponential-distribution": atmo.mieExponent ?? 1.2,
    "mie-scattering-scale": atmo.mieScale ?? 0.003996,
    "mie-absorption-scale": atmo.mieAbsorptionScale ?? 0.00444,
    "mie-anisotropy": atmo.anisotropy ?? 0.8,

    birds: Boolean(birds.enabled),
    "birds-position": birds.position ?? [0, 150, 0],
    "birds-position-range": birds.positionRange ?? [500, 50, 500],
    "birds-number": birds.count ?? 30,

    "allow-pick": Boolean(sky.allowPick),
    "pick-distance": sky.pickDistance ?? 200,
  }
}

export function applyP02OptionPatch(
  scene: TwinSceneDocument,
  key: string,
  value: unknown,
  options?: { explicitCloudWindOff?: boolean },
): TwinSceneDocument {
  const prev = scene.sky ?? createDefaultTwinSkySettings()
  const sky = {
    ...prev,
    sun: {
      ...prev.sun,
      godRays: { ...prev.sun?.godRays },
      contactShadows: { ...prev.sun?.contactShadows },
    },
    ambient: { ...prev.ambient },
    ibl: { ...prev.ibl },
    clouds: { ...prev.clouds },
    fog: { ...prev.fog },
    atmosphere: { ...prev.atmosphere },
    weather: { ...prev.weather },
    birds: { ...prev.birds },
    nightSky: { ...prev.nightSky },
  }

  switch (key) {
    case "sky-type":
      sky.type = value === "static" ? "static" : "dynamic"
      break
    case "sky-color":
      sky.skyColor = asStr(value) ?? "#131820"
      break
    case "sky-alpha":
      sky.skyAlpha = asNum(value, 1)
      break
    case "sky-texture-type":
      sky.skyTextureType = asStr(value) ?? "single"
      break
    case "sky-texture":
      sky.hdriUrl = typeof value === "string" ? value : ""
      break
    case "sky-textures-cluster":
      if (Array.isArray(value)) {
        sky.skyTexturesCluster = value.slice(0, 6).map((v) => (typeof v === "string" ? v : ""))
      }
      break
    case "sky-texture-intensity":
      sky.skyMapIntensity = asNum(value, 1)
      break
    case "lensflare-intensity":
      sky.lensFlareIntensity = asNum(value, 0)
      break

    case "sun-intensity":
      sky.sun.intensity = asNum(value, 1)
      break
    case "sun-affect-sky":
      sky.sun.affectSky = Boolean(value)
      break
    case "sun-diffuse":
      sky.sun.color = asStr(value) ?? "#ffffff"
      break
    case "auto-sun-diffuse":
      sky.sun.atmosphereTint = Boolean(value)
      break
    case "sun-azimuth":
      sky.sun.azimuthDeg = asNum(value, 45)
      break
    case "sun-shadowEnabled":
      sky.sun.shadowsEnabled = Boolean(value)
      break
    case "sun-shadowGenerator-type":
      sky.sun.shadowType = value === "ShadowGenerator" ? "standard" : "cascaded"
      break
    case "sun-cascadedShadow-rangeMode":
    case "sun-shadow-rangeMode":
      sky.sun.shadowRangeMode =
        value === "manual-frustum"
          ? "manualFrustum"
          : value === "area-box"
            ? "areaBox"
            : value === "auto-update"
              ? "autoUpdate"
              : "default"
      break
    case "sun-shadowGenerator-numCascades":
      sky.sun.cascades = Math.max(1, Math.round(asNum(value, 3)))
      break
    case "sun-shadowMapSize":
      sky.sun.shadowResolution = Math.max(256, Math.round(asNum(value, 2048)))
      break
    case "sun-shadow-darkness":
      sky.sun.shadowStrength = asNum(value, 1)
      break
    case "sun-shadow-bias":
      sky.sun.shadowBias = asNum(value, 0.0005)
      break
    case "sun-shadow-bias2":
      sky.sun.shadowBias2 = asNum(value, 0.00005)
      break
    case "sun-shadow-normal-bias":
      sky.sun.shadowNormalBias = asNum(value, 0.0001)
      break
    case "sun-shadow-normal-bias2":
      sky.sun.shadowNormalBias2 = asNum(value, 0.0001)
      break
    case "sun-shadow-autoCalcShadowZBounds":
      sky.sun.autoCalcShadowZBounds = Boolean(value)
      break
    case "sun-shadow-areaCenter":
      sky.sun.shadowAreaCenter = asVec3(value, [0, 0, 0])
      break
    case "sun-shadow-areaSize":
      sky.sun.shadowAreaSize = asVec3(value, [200, 200, 200])
      break
    case "sun-shadow-frustumSize":
      sky.sun.shadowFrustumSize = asNum(value, 1024)
      break
    case "sun-shadow-refresh-rate":
      sky.sun.refreshInterval = Math.round(asNum(value, 1))
      break
    case "sun-shadow-lambda":
      sky.sun.shadowLambda = asNum(value, 1)
      break
    case "sun-shadow-mesh-culling":
      sky.sun.cullOutsideFrustum = Boolean(value)
      break
    case "sun-shadow-max-building-height":
      sky.sun.maxBuildingHeight = asNum(value, 100)
      break
    case "sun-shadow-fill-light-color":
      sky.sun.sunShadowFillLightColor = asStr(value) ?? "#ffffff"
      break
    case "light-shaft-bloom-enable":
      sky.sun.godRays.enabled = Boolean(value)
      break
    case "light-shaft-bloom-scale":
      sky.sun.godRays.intensity = asNum(value, 0.5)
      break
    case "light-shaft-max-brightness":
      sky.sun.godRays.maxBrightness = asNum(value, 2)
      break
    case "light-shaft-bloom-tint":
      sky.sun.godRays.color = asStr(value) ?? "#ffffff"
      break
    case "contact-shadow-enable":
      sky.sun.contactShadows.enabled = Boolean(value)
      break
    case "contact-shadow-darkness":
      sky.sun.contactShadows.intensity = asNum(value, 0.2)
      break
    case "contact-shadow-step-count":
      sky.sun.contactShadows.stepCount = Math.round(asNum(value, 8))
      break
    case "contact-shadow-ray-length":
      sky.sun.contactShadows.rayLength = asNum(value, 500)
      break
    case "ambient-intensity":
      sky.ambient.intensity = asNum(value, 0.5)
      break
    case "ambient-diffuseColor":
      sky.ambient.topColor = asStr(value) ?? "#ffffff"
      break
    case "ambient-groundColor":
      sky.ambient.bottomColor = asStr(value) ?? "#222222"
      break
    case "enviroment-texture": {
      const s = typeof value === "string" ? value.trim() : ""
      if (s.toLowerCase() === "sky") {
        sky.ibl.source = "sky"
        sky.ibl.url = undefined
      } else {
        sky.ibl.source = "url"
        sky.ibl.url = s
      }
      break
    }
    case "enviroment-texture-rotationY":
      sky.ibl.rotationDeg = asNum(value, 0)
      break
    case "enviroment-reflection-intensity":
      sky.ibl.reflectionIntensity = asNum(value, 1)
      break
    case "enviroment-diffuse-intensity":
      sky.ibl.diffuseIntensity = asNum(value, 1)
      break

    case "global-wind-speed":
      sky.weather.windSpeed = asNum(value, 25)
      break
    case "global-wind-direction":
      sky.weather.windDirDeg = asNum(value, 0)
      break
    case "select-weather":
      sky.weather.weatherType = value === "rain" ? "rain" : value === "snow" ? "snow" : "none"
      break
    case "rainfall-strength":
      sky.weather.rainIntensity = asNum(value, 1)
      break
    case "ponding-strength":
      sky.weather.puddleIntensity = asNum(value, 0)
      break
    case "lightning-frequency":
      sky.weather.lightningFrequency = asNum(value, 1)
      break
    case "snowfall-strength":
      sky.weather.snowIntensity = asNum(value, 1)
      break
    case "snow-cover-strength":
      sky.weather.snowAccumulation = asNum(value, 0)
      break

    case "starry":
      sky.nightSky.starry = asNum(value, 0.7)
      break
    case "lunar-phase":
      sky.nightSky.lunarPhase = asNum(value, 0)
      break
    case "moon-scale":
      sky.nightSky.moonScale = asNum(value, 1)
      break

    case "cloud":
      sky.clouds.enabled = Boolean(value)
      break
    case "cloud-quality":
      sky.clouds.quality = value === "2" ? "high" : value === "1" ? "medium" : "low"
      break
    case "num-primary-steps":
      sky.clouds.primarySteps = Math.round(asNum(value, 48))
      break
    case "num-light-steps":
      sky.clouds.lightSteps = Math.round(asNum(value, 8))
      break
    case "lowest-cloud-altitude":
      sky.clouds.altitudeM = asNum(value, 1500)
      break
    case "cloud-thickness":
      sky.clouds.thicknessM = asNum(value, 4000)
      break
    case "cloud-control":
      sky.clouds.controlMode = asStr(value) ?? "simple"
      break
    case "sky-cloudy":
    case "shape-coverage":
      sky.clouds.coverage = asNum(value, 0.6)
      break
    case "use-density-map":
      sky.clouds.useCloudMap = Boolean(value)
      break
    case "density-map":
      sky.clouds.densityMapUrl = typeof value === "string" ? value : ""
      break
    case "density-multiplier":
      sky.clouds.density = asNum(value, 0.35)
      break
    case "shape-scale":
      sky.clouds.repeat = asNum(value, 3.5)
      break
    case "erosion-factor":
      sky.clouds.erosionStrength = asNum(value, 0.35)
      break
    case "erosion-scale":
      sky.clouds.erosionRepeat = asNum(value, 80)
      break
    case "cirrus-cloudy":
      sky.clouds.cirrusRatio = asNum(value, 0.2)
      break
    case "cirrus-type":
      sky.clouds.cirrusType = asStr(value) ?? "0"
      break
    case "cirrus-rain":
      sky.clouds.cirrusDensity = asNum(value, 0.2)
      break
    case "scattering-tint":
      sky.clouds.scatterColor = asStr(value) ?? "#c8d8f0"
      break
    case "cloud-standalone-wind-control":
      sky.clouds.independentWind = Boolean(value)
      break
    case "cloud-wind-speed": {
      const speed = asNum(value, 50)
      sky.clouds.windSpeedKmh = speed
      if (speed > 0 && !options?.explicitCloudWindOff) {
        sky.clouds.independentWind = true
      }
      break
    }
    case "cloud-wind-direction":
      sky.clouds.windDirDeg = asNum(value, 0)
      break
    case "cloud-shadow":
      sky.clouds.castShadows = Boolean(value)
      break

    case "fog-density": {
      const d = asNum(value, 0)
      sky.fog.density = d
      sky.fog.enabled =
        d > 0 || (sky.fog.secondaryDensity ?? 0) > 0 || Boolean(sky.fog.volumetricEnabled)
      break
    }
    case "fog-height-falloff":
      sky.fog.heightFalloff = asNum(value, 0.2)
      break
    case "fog-height-offset":
      sky.fog.heightOffset = asNum(value, 0)
      break
    case "fog-max-opacity":
      sky.fog.maxOpacity = asNum(value, 1)
      break
    case "fog-start-distance": {
      const startDist = Math.max(0, asNum(value, 0))
      sky.fog.startDistance = startDist
      if ((sky.fog.endDistance ?? 0) > 0 && (sky.fog.endDistance ?? 0) < startDist) {
        sky.fog.endDistance = startDist
      }
      break
    }
    case "fog-cutoff-distance": {
      const rawCutoff = Math.max(0, asNum(value, 0))
      const startDist = sky.fog.startDistance ?? 0
      // Official ShanHaiBi spec: 0 means cutoff distance is disabled.
      sky.fog.endDistance = rawCutoff === 0 ? 0 : Math.max(startDist, rawCutoff)
      break
    }
    case "fog-max-observer-height":
      sky.fog.maxViewAltitudeM = asNum(value, 65536)
      break
    case "fog-color":
      sky.fog.color = asStr(value) ?? "#b8cce0"
      break
    case "auto-fog-color":
      sky.fog.affectByAtmosphere = Boolean(value)
      break
    case "sun-affects-fog-color":
      sky.fog.affectBySun = Boolean(value)
      break
    case "fog-directional-inscattering-exponent":
      sky.fog.sunScatterExponent = asNum(value, 2)
      break
    case "fog-directional-inscattering-start-distance":
      sky.fog.sunScatterStart = asNum(value, 0)
      break
    case "fog2-density": {
      const d2 = asNum(value, 0)
      sky.fog.secondaryDensity = d2
      sky.fog.enabled =
        (sky.fog.density ?? 0) > 0 || d2 > 0 || Boolean(sky.fog.volumetricEnabled)
      break
    }
    case "fog2-height-falloff":
      sky.fog.secondaryFalloff = asNum(value, 0.2)
      break
    case "fog2-height-offset":
      sky.fog.secondaryOffset = asNum(value, 0)
      break
    case "volumetric-fog-enable":
      sky.fog.volumetricEnabled = Boolean(value)
      sky.fog.enabled =
        Boolean(value) || (sky.fog.density ?? 0) > 0 || (sky.fog.secondaryDensity ?? 0) > 0
      break
    case "volumetric-fog-extinction-scale":
      sky.fog.volumetricExtinctionRange = asNum(value, 1) * 500
      break
    case "volumetric-fog-color":
      sky.fog.volumetricColor = asStr(value) ?? "#ffffff"
      break

    case "ground-tint":
      sky.atmosphere.groundColor = asStr(value) ?? "#2a303a"
      break
    case "aerial-perspective":
      sky.atmosphere.aerialPerspective = Boolean(value)
      break
    case "multi-scattering-factor":
      sky.atmosphere.multiScattering = asNum(value, 1)
      break
    case "rayleigh-exponential-distribution":
      sky.atmosphere.rayleighExponent = asNum(value, 8)
      break
    case "rayleigh-scattering-scale":
      sky.atmosphere.rayleighScale = asNum(value, 0.0331)
      break
    case "mie-exponential-distribution":
      sky.atmosphere.mieExponent = asNum(value, 1.2)
      break
    case "mie-scattering-scale":
      sky.atmosphere.mieScale = asNum(value, 0.003996)
      break
    case "mie-absorption-scale":
      sky.atmosphere.mieAbsorptionScale = asNum(value, 0.00444)
      break
    case "mie-anisotropy":
      sky.atmosphere.anisotropy = asNum(value, 0.8)
      break

    case "birds":
      sky.birds.enabled = Boolean(value)
      break
    case "birds-position":
      sky.birds.position = asVec3(value, [0, 150, 0])
      break
    case "birds-position-range":
      sky.birds.positionRange = asVec3(value, [500, 50, 500])
      break
    case "birds-number":
      sky.birds.count = Math.max(0, Math.round(asNum(value, 30)))
      break

    case "allow-pick":
      sky.allowPick = Boolean(value)
      break
    case "pick-distance":
      sky.pickDistance = asNum(value, 200)
      break
    default:
      break
  }

  return {
    ...scene,
    sky,
  }
}

/* ============================================================================
 * Camera Adapter (P07 / P08 / P39)
 * ========================================================================== */

function cameraKindCnLabel(kind: TwinCameraKind): string {
  switch (kind) {
    case "follow":
      return "跟随相机"
    case "walk":
      return "漫游相机"
    case "fps":
      return "第一人称相机"
    case "thirdPerson":
      return "第三人称相机"
    case "cesium":
      return "Cesium相机"
    case "arcRotate":
    default:
      return "鸟瞰相机"
  }
}

function cameraSchemaTypeForKind(kind: TwinCameraKind): string {
  switch (kind) {
    case "walk":
      return "walk-camera"
    case "follow":
      return "follow-camera"
    case "thirdPerson":
      return "third-person-camera"
    case "fps":
      return "fps-camera"
    case "cesium":
      return "cesium-camera"
    case "arcRotate":
    default:
      return "arc-rotate-camera"
  }
}

export function parseWalkPathCsvLines(text: string): TwinVector3[] {
  const result: TwinVector3[] = []
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = trimmed.split(/[,\s;]+/).filter(Boolean)
    if (parts.length >= 3) {
      const x = Number(parts[0])
      const y = Number(parts[1])
      const z = Number(parts[2])
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        result.push([x, y, z])
      }
    }
  }
  return result
}

function formatWalkPathCsvLines(points: readonly TwinVector3[]): string {
  return points.map((pt) => `${pt[0]}, ${pt[1]}, ${pt[2]}`).join("\n")
}

export function findCameraMetaNode(
  nodes: readonly TwinSceneNode[] | undefined,
  cameraId: string,
): TwinSceneNode | undefined {
  return (nodes ?? []).find((n) => n.id === `__cam_meta_${cameraId}`)
}

export function upsertCameraMetaProps(
  nodes: readonly TwinSceneNode[] | undefined,
  cameraId: string,
  patch: Record<string, unknown>,
): TwinSceneNode[] {
  const metaId = `__cam_meta_${cameraId}`
  const list = nodes ?? []
  const existing = list.find((n) => n.id === metaId)
  if (existing) {
    return list.map((n) =>
      n.id === metaId ? { ...n, props: { ...n.props, ...patch } } : n,
    )
  }
  return [
    ...list,
    {
      id: metaId,
      kind: "transformGroup",
      name: metaId,
      visible: false,
      selectable: false,
      props: patch,
    },
  ]
}

export function twinCameraToOptions(
  cam: TwinCameraDef,
  metaNode?: TwinSceneNode,
): Record<string, unknown> {
  const pos = cam.pose?.position ?? [11, 8.5, 13]
  const target = cam.pose?.target ?? [0, 0.7, 0]
  const dx = pos[0] - target[0]
  const dy = pos[1] - target[1]
  const dz = pos[2] - target[2]
  const radius = Math.max(0.1, Math.hypot(dx, dy, dz))
  const alphaDeg = Number(((Math.atan2(dz, dx) * 180) / Math.PI).toFixed(2))
  const betaDeg = Number(((Math.acos(Math.max(-1, Math.min(1, dy / radius))) * 180) / Math.PI).toFixed(2))
  const meta = metaNode?.props ?? {}
  const defaultFar = cam.kind === "follow" ? 10_000 : cam.kind === "fps" ? 1000 : 5000
  const resolvedZDist: TwinVector2 = cam.zDistance ?? [cam.near ?? 1, cam.far ?? defaultFar]
  const fovDisplay =
    cam.kind === "arcRotate"
      ? (cam.viewSize ?? Number(((cam.fov ?? 45) / 45).toFixed(2)))
      : cam.kind === "walk" || cam.kind === "fps"
        ? (cam.viewSize ?? Number((((cam.fov ?? 45) / 45) * 0.8).toFixed(2)))
        : (cam.fov ?? 45)

  const presets = cam.presets ?? []
  const presetCluster: Record<string, unknown> = {
    indexes: presets.map((p, i) => p.id || `preset-${i + 1}`),
  }
  presets.forEach((p, i) => {
    const pid = p.id || `preset-${i + 1}`
    presetCluster[pid] = {
      "preset-perspective-name": p.name,
      "preset-perspective": [...p.position, ...p.target, p.fov ?? cam.fov ?? 45],
      position: p.position,
      target: p.target,
      fov: p.fov ?? cam.fov ?? 45,
      durationSec: p.durationSec ?? 0.8,
    }
  })

  return {
    enable: cam.enabled !== false && !meta.cameraHidden,
    "show-at-night": Boolean(meta.showAtNight ?? meta["show-at-night"]),
    "camera-mode": cam.ortho ? "ortho" : "perspective",
    "ortho-width": cam.orthoWidth ?? 1920,
    fov: fovDisplay,
    "z-distance": resolvedZDist,
    "view-size": cam.viewSize ?? asNum(meta.viewSize ?? meta["view-size"], cam.kind === "arcRotate" ? 1 : 0.8),
    "screen-offset": cam.screenOffset ?? [0, 0],
    "preheat-on-init": Boolean(cam.preheatOnInit),
    "earth-perspective": Boolean(cam.earthPerspective),
    "perspective-vector": cam.perspectiveVector ?? [120, 30.28, 1000],
    "perspective-radius": [
      cam.limits?.minRadius ?? 1,
      cam.limits?.maxRadius ?? (cam.kind === "thirdPerson" ? 100 : 10_000_000),
    ],
    "perspective-beta": [cam.limits?.minBetaDeg ?? 1, cam.limits?.maxBetaDeg ?? 85],
    "perspective-alpha": [cam.limits?.minAlphaDeg ?? -360, cam.limits?.maxAlphaDeg ?? 360],
    "perspective-alpha-rotation": Boolean(cam.autoRotate?.enabled),
    "perspective-alpha-rotation-speed": Number(((cam.autoRotate?.speed ?? 0.5) / 5).toFixed(2)),
    "operation-setting": cam.inertia?.customControls ? "custom" : "default",
    "wheel-delta-percentage": (cam.inertia?.wheelSensitivity ?? 1) / 50,
    inertia: cam.inertia?.zoomInertia ?? (cam.kind === "thirdPerson" ? 0.8 : 0.9),
    "base-panning-sensibility": cam.inertia?.panSensitivity ?? 1,
    "panning-inertia": cam.inertia?.panInertia ?? 0.9,
    "angular-sensibility": asVec2(
      meta.angularSensibility ?? meta["angular-sensibility"],
      [
        Math.round(100 / Math.max(0.01, 1 - Math.min(0.99, cam.inertia?.rotationDampingX ?? 0.9))),
        Math.round(100 / Math.max(0.01, 1 - Math.min(0.99, cam.inertia?.rotationDampingY ?? 0.9))),
      ],
    ),
    "camera-alpha": alphaDeg,
    "camera-beta": betaDeg,
    "camera-radius": Number(radius.toFixed(2)),
    "camera-target": target.map((v) => Number(v.toFixed(3))) as TwinVector3,
    position: (
      cam.kind === "thirdPerson"
        ? asVec3(meta.modelPosition ?? meta["model-position"], [0, 0, 0])
        : pos
    ).map((v) => Number(v.toFixed(3))) as TwinVector3,
    rotation: (cam.rotationDeg ?? [0, 0, 0]).map((v) => Number(v.toFixed(3))) as TwinVector3,
    speed:
      cam.kind === "walk" || cam.kind === "fps"
        ? Number(((cam.speed ?? 6) / 6).toFixed(2))
        : cam.kind === "thirdPerson"
          ? (cam.speed ?? 2.3)
          : (cam.speed ?? 5),
    "angular-speed": cam.angularSpeed ?? 1,
    "vertical-angular-speed": asNum(
      meta.verticalAngularSpeed ?? meta["vertical-angular-speed"],
      cam.angularSpeed ?? 1,
    ),
    "panning-speed": cam.panningSpeed ?? 1,
    wheelPrecision: cam.wheelPrecision ?? (cam.kind === "follow" ? 5 : 3),
    "wheel-fov": Boolean(cam.wheelFov),
    "limit-up-move": cam.limitUpMove ?? true,
    "arrow-key-control": cam.arrowKeyControl ?? true,
    "sync-rotation":
      meta.syncRotation !== undefined
        ? Boolean(meta.syncRotation)
        : meta["sync-rotation"] !== undefined
          ? Boolean(meta["sync-rotation"])
          : true,
    "sync-target-rotation":
      meta.syncTargetRotation !== undefined
        ? Boolean(meta.syncTargetRotation)
        : meta["sync-target-rotation"] !== undefined
          ? Boolean(meta["sync-target-rotation"])
          : false,
    "radial-lock": Boolean(meta.radialLock ?? meta["radial-lock"]),
    "focus-offset": asVec3(meta.focusOffset ?? meta["focus-offset"], [0, 1.5, 0]),
    "collider-offset": asVec3(meta.colliderOffset ?? meta["collider-offset"], [0, 1, 0]),
    gravity: cam.collision?.gravity ?? (cam.kind !== "walk"),
    collision: cam.collision?.enabled ?? true,
    "enable-jumping": cam.collision?.jump ?? true,
    "pointer-lock": cam.collision?.lockPointer ?? (cam.kind === "fps"),
    "collision-ellipsoid-size":
      cam.collision?.size ??
      (cam.kind === "thirdPerson"
        ? defaultThirdPersonColliderSize(cam.presetAvatar)
        : [0.5, 1.8, 0.5]),
    "follow-target": cam.followTargetId ?? "",
    "follow-target-select": cam.followTargetId ?? "",
    "follow-distance": cam.followDistance ?? 10,
    "follow-distance-limit-enabled": cam.followDistanceLimits !== undefined,
    "follow-distance-limits": cam.followDistanceLimits ?? [0, 10_000],
    "follow-height-offset": cam.followHeightOffset ?? 10,
    "follow-height-limit-enabled": cam.followHeightOffsetLimits !== undefined,
    "follow-height-offset-limits": cam.followHeightOffsetLimits ?? [0, 10_000],
    "follow-rotation": cam.followRotationDeg ?? 180,
    "follow-rotation-limit-enabled": cam.followRotationLimits !== undefined,
    "follow-rotation-limits": cam.followRotationLimits ?? [-180, 180],
    "preset-avatar":
      cam.presetAvatar === "avatar-1"
        ? "robot"
        : cam.presetAvatar === "avatar-2"
          ? "staff"
          : cam.presetAvatar === "avatar-3"
            ? "ambulance"
            : cam.presetAvatar === "avatar-4"
              ? "sedan-black"
              : cam.presetAvatar === "avatar-5"
                ? "balloon"
                : cam.presetAvatar ?? "robot",
    "show-collider": Boolean(cam.spatialDetection),
    "camera-distance-check": Boolean(cam.cameraDistanceCheck),
    "check-camera": cam.checkCamera || "__main__",
    "perspective-init": cam.initialPresetId ?? "",
    "preset-perspectives": presetCluster,
    "fast3d-index": cam.fast3dIndex ?? -1,
    "light3d-prerender-url": cam.light3dPrerenderUrl ?? "",
    "fast3d-snapshots": (() => {
      const snaps = cam.fast3dSnapshots ?? []
      const cluster: Record<string, unknown> = { indexes: snaps.map((_, i) => `snap-${i + 1}`) }
      snaps.forEach((snap, idx) => {
        cluster[`snap-${idx + 1}`] = {
          "snapshot-name": snap.name,
          "snapshot-images": snap.images,
          "snapshot-viewpoint": snap.viewpoint ?? "",
        }
      })
      return cluster
    })(),
    "walk-path": cam.walkPath ?? [],
    "patrol-speed": cam.speed ?? 5,
    "patrol-loop": Boolean(meta.patrolLoop),
    "patrol-playing": Boolean(meta.patrolPlaying),
  }
}

export function applyCameraOptionPatch(
  cam: TwinCameraDef,
  key: string,
  value: unknown,
): TwinCameraDef {
  const next: TwinCameraDef = {
    ...cam,
    pose: cam.pose
      ? { position: [...cam.pose.position], target: [...cam.pose.target] }
      : { position: [11, 8.5, 13], target: [0, 0.7, 0] },
    limits: { ...cam.limits },
    inertia: { ...cam.inertia },
    autoRotate: { ...cam.autoRotate },
    collision: {
      enabled: Boolean(cam.collision?.enabled),
      size: cam.collision?.size ? [...cam.collision.size] : [0.8, 1.8, 0.8],
      gravity: cam.collision?.gravity ?? true,
      jump: cam.collision?.jump ?? true,
      lockPointer: Boolean(cam.collision?.lockPointer),
    },
  }

  switch (key) {
    case "enable":
      next.enabled = Boolean(value)
      break
    case "camera-mode":
      next.ortho = value === "ortho"
      break
    case "ortho-width":
      next.orthoWidth = Math.max(0.05, asNum(value, 1920))
      break
    case "fov": {
      const rawFovOrSize = asNum(value, cam.kind === "arcRotate" ? 1 : 0.8)
      if (rawFovOrSize <= 3.2) {
        const clampedSize = Math.max(0.01, Math.min(2.8, rawFovOrSize))
        next.viewSize = clampedSize
        const baseScale = cam.kind === "arcRotate" ? 1 : 0.8
        next.fov = Math.max(1, Math.min(179, Number(((clampedSize / baseScale) * 45).toFixed(2))))
      } else {
        next.fov = Math.max(1, Math.min(179, rawFovOrSize))
      }
      break
    }
    case "z-distance": {
      const [n, f] = asVec2(value, [1, 5000])
      next.near = Math.max(0.01, n)
      next.far = Math.max(next.near + 1, f)
      next.zDistance = [next.near, next.far]
      break
    }
    case "view-size":
      next.viewSize = Math.max(0.01, asNum(value, cam.kind === "arcRotate" ? 1 : 0.8))
      break
    case "screen-offset":
      next.screenOffset = asVec2(value, [0, 0])
      break
    case "preheat-on-init":
      next.preheatOnInit = Boolean(value)
      break
    case "earth-perspective":
      next.earthPerspective = Boolean(value)
      break
    case "perspective-vector":
      if (Array.isArray(value)) next.perspectiveVector = value.map((v) => asNum(v, 0))
      break
    case "perspective-radius": {
      if (Array.isArray(value)) {
        const [minR, maxR] = asVec2(value, [1, 5000])
        next.limits!.minRadius = Math.max(0.05, minR)
        next.limits!.maxRadius = Math.max(next.limits!.minRadius, maxR)
      } else {
        next.followDistance = Math.max(0.5, asNum(value, 6))
      }
      break
    }
    case "perspective-beta": {
      const [minB, maxB] = asVec2(value, [2, 89])
      next.limits!.minBetaDeg = Math.max(0.5, Math.min(179.5, minB))
      next.limits!.maxBetaDeg = Math.max(next.limits!.minBetaDeg, Math.min(179.5, maxB))
      break
    }
    case "perspective-alpha": {
      const [minA, maxA] = asVec2(value, [-360, 360])
      next.limits!.minAlphaDeg = minA
      next.limits!.maxAlphaDeg = Math.max(minA, maxA)
      break
    }
    case "perspective-alpha-rotation":
      next.autoRotate!.enabled = Boolean(value)
      if (next.autoRotate!.enabled && next.autoRotate!.speed === undefined) {
        next.autoRotate!.speed = 0.5
      }
      break
    case "perspective-alpha-rotation-speed":
      next.autoRotate!.speed = asNum(value, 0.1) * 5
      break
    case "operation-setting":
      next.inertia!.customControls = value === "custom"
      break
    case "wheel-delta-percentage":
      next.inertia!.wheelSensitivity = Math.max(0.05, asNum(value, 0.02) * 50)
      break
    case "inertia":
      next.inertia!.zoomInertia = Math.max(0, Math.min(0.99, asNum(value, 0.9)))
      break
    case "base-panning-sensibility":
      next.inertia!.panSensitivity = Math.max(0.05, asNum(value, 1))
      break
    case "panning-inertia":
      next.inertia!.panInertia = Math.max(0, Math.min(0.99, asNum(value, 0.9)))
      break
    case "angular-sensibility": {
      const [sx, sy] = asVec2(value, [1000, 1000])
      next.inertia!.rotationDampingX = Math.max(0, Math.min(0.99, Number((1 - 100 / Math.max(100, sx)).toFixed(4))))
      next.inertia!.rotationDampingY = Math.max(0, Math.min(0.99, Number((1 - 100 / Math.max(100, sy)).toFixed(4))))
      break
    }
    case "position":
      if (cam.kind !== "thirdPerson") {
        next.pose!.position = asVec3(value, next.pose!.position)
      }
      break
    case "camera-target":
      next.pose!.target = asVec3(value, next.pose!.target)
      break
    case "rotation": {
      const nextRot = asVec3(value, [0, 0, 0])
      next.rotationDeg = nextRot
      if (cam.kind === "walk" || cam.kind === "fps") {
        const pos = next.pose!.position
        const tgt = next.pose!.target
        const focusDist = Math.max(
          1,
          Math.hypot(tgt[0] - pos[0], tgt[1] - pos[1], tgt[2] - pos[2]),
        )
        const pitch = (nextRot[0] * Math.PI) / 180
        const yaw = (nextRot[1] * Math.PI) / 180
        const cp = Math.cos(pitch)
        next.pose!.target = [
          Number((pos[0] - Math.sin(yaw) * cp * focusDist).toFixed(3)),
          Number((pos[1] + Math.sin(pitch) * focusDist).toFixed(3)),
          Number((pos[2] - Math.cos(yaw) * cp * focusDist).toFixed(3)),
        ]
      }
      break
    }
    case "camera-alpha":
    case "camera-beta":
    case "camera-radius": {
      const cur = twinCameraToOptions(cam)
      const alpha = (key === "camera-alpha" ? asNum(value, 45) : asNum(cur["camera-alpha"], 45)) * (Math.PI / 180)
      const beta = Math.max(
        0.02,
        Math.min(Math.PI - 0.02, (key === "camera-beta" ? asNum(value, 55) : asNum(cur["camera-beta"], 55)) * (Math.PI / 180)),
      )
      const r = Math.max(0.1, key === "camera-radius" ? asNum(value, 18) : asNum(cur["camera-radius"], 18))
      const t = next.pose!.target
      next.pose!.position = [
        Number((t[0] + r * Math.sin(beta) * Math.cos(alpha)).toFixed(3)),
        Number((t[1] + r * Math.cos(beta)).toFixed(3)),
        Number((t[2] + r * Math.sin(beta) * Math.sin(alpha)).toFixed(3)),
      ]
      break
    }
    case "speed": {
      const val = asNum(value, cam.kind === "thirdPerson" ? 2.3 : 1)
      next.speed =
        cam.kind === "walk" || cam.kind === "fps"
          ? Math.max(0.1, val * 6)
          : Math.max(0, val)
      break
    }
    case "angular-speed":
      next.angularSpeed = asNum(value, 1)
      break
    case "panning-speed":
      next.panningSpeed = asNum(value, 1)
      break
    case "wheelPrecision":
      next.wheelPrecision = asNum(value, 3)
      break
    case "wheel-fov":
      next.wheelFov = Boolean(value)
      break
    case "limit-up-move":
      next.limitUpMove = Boolean(value)
      break
    case "arrow-key-control":
      next.arrowKeyControl = Boolean(value)
      break
    case "collision":
      next.collision!.enabled = Boolean(value)
      break
    case "gravity":
      next.collision!.gravity = Boolean(value)
      break
    case "enable-jumping":
      next.collision!.jump = Boolean(value)
      break
    case "pointer-lock":
      next.collision!.lockPointer = Boolean(value)
      break
    case "collision-ellipsoid-size": {
      if (Array.isArray(value) && value.length === 2) {
        const r = asNum(value[0], 0.4)
        const h = asNum(value[1], 2)
        next.collision!.size = [r, h, r]
      } else {
        next.collision!.size = asVec3(
          value,
          cam.kind === "thirdPerson"
            ? defaultThirdPersonColliderSize(cam.presetAvatar)
            : [0.5, 1.8, 0.5],
        )
      }
      break
    }
    case "follow-target":
    case "follow-target-select":
      next.followTargetId = typeof value === "string" ? value : ""
      break
    case "follow-distance":
      next.followDistance = asNum(value, 10)
      break
    case "follow-distance-limit-enabled":
      next.followDistanceLimits = value
        ? (next.followDistanceLimits ?? [0, 10_000])
        : undefined
      break
    case "follow-distance-limits":
      next.followDistanceLimits = asVec2(value, [0, 10_000])
      break
    case "follow-height-offset":
      next.followHeightOffset = asNum(value, 10)
      break
    case "follow-height-limit-enabled":
      next.followHeightOffsetLimits = value
        ? (next.followHeightOffsetLimits ?? [0, 10_000])
        : undefined
      break
    case "follow-height-offset-limits":
      next.followHeightOffsetLimits = asVec2(value, [0, 10_000])
      break
    case "follow-rotation":
      next.followRotationDeg = asNum(value, 180)
      break
    case "follow-rotation-limit-enabled":
      next.followRotationLimits = value
        ? (next.followRotationLimits ?? [-180, 180])
        : undefined
      break
    case "follow-rotation-limits":
      next.followRotationLimits = asVec2(value, [-180, 180])
      break
    case "preset-avatar":
      next.presetAvatar = asStr(value) ?? "robot"
      break
    case "show-collider":
      next.spatialDetection = Boolean(value)
      break
    case "camera-distance-check":
      next.cameraDistanceCheck = Boolean(value)
      break
    case "check-camera":
      next.checkCamera = asStr(value)
      break
    case "perspective-init":
      next.initialPresetId = asStr(value)
      break
    case "preset-perspectives": {
      const basePos = next.pose?.position ?? [11, 8.5, 13]
      const baseTarget = next.pose?.target ?? [0, 0.7, 0]
      const parsePresetItem = (
        item: Record<string, unknown>,
        idx: number,
        fallbackId: string,
      ) => {
        const name =
          asStr(item["preset-perspective-name"] ?? item.name) ?? `预设视角 ${idx + 1}`
        const durationSec = Math.max(0, asNum(item.durationSec ?? item.duration, 0.8))
        let position: TwinVector3 = [...basePos]
        let target: TwinVector3 = [...baseTarget]
        let fov: number | undefined = typeof item.fov === "number" ? item.fov : cam.fov

        if (Array.isArray(item.position) && Array.isArray(item.target)) {
          position = asVec3(item.position, basePos)
          target = asVec3(item.target, baseTarget)
        } else if (Array.isArray(item["preset-perspective"])) {
          const vec = item["preset-perspective"].map((v) => asNum(v, 0))
          if (vec.length >= 6) {
            position = [vec[0]!, vec[1]!, vec[2]!]
            target = [vec[3]!, vec[4]!, vec[5]!]
            if (vec.length >= 7 && vec[6]! > 0) {
              fov = vec[6]!
            }
          } else if (vec.length === 4) {
            const r = Math.max(0.1, vec[0] || 18)
            const alpha = vec[1] || 0.78
            const beta = Math.max(0.02, Math.min(Math.PI - 0.02, vec[2] || 0.95))
            position = [
              Number((baseTarget[0] + r * Math.sin(beta) * Math.cos(alpha)).toFixed(3)),
              Number((baseTarget[1] + r * Math.cos(beta)).toFixed(3)),
              Number((baseTarget[2] + r * Math.sin(beta) * Math.sin(alpha)).toFixed(3)),
            ]
          } else if (vec.length >= 3) {
            position = [vec[0]!, vec[1]!, vec[2]!]
          }
        }
        return {
          id: asStr(item.id) ?? fallbackId,
          name,
          position,
          target,
          durationSec,
          ...(fov !== undefined ? { fov } : {}),
        }
      }

      if (Array.isArray(value)) {
        next.presets = value
          .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
          .map((item, idx) => parsePresetItem(item, idx, `preset-${idx + 1}`))
      } else if (value && typeof value === "object") {
        const rec = value as Record<string, unknown>
        const idxs = Array.isArray(rec.indexes)
          ? rec.indexes.map((x) => String(x))
          : Object.keys(rec).filter((k) => k !== "indexes")
        next.presets = idxs.map((idKey, idx) => {
          const rawItem = rec[idKey]
          const item =
            rawItem && typeof rawItem === "object"
              ? (rawItem as Record<string, unknown>)
              : {}
          return parsePresetItem(item, idx, idKey || `preset-${idx + 1}`)
        })
      }
      break
    }
    case "walk-path": {
      if (Array.isArray(value)) {
        next.walkPath = value.map((pt) => asVec3(pt, [0, 0, 0]))
      } else if (typeof value === "string") {
        next.walkPath = parseWalkPathCsvLines(value)
      }
      break
    }
    case "patrol-speed":
      next.speed = Math.max(0.1, asNum(value, 5))
      break
    case "fast3d-index": {
      const nextIdx = Math.trunc(asNum(value, -1))
      next.fast3dIndex = nextIdx
      const snapImg =
        nextIdx >= 0 ? next.fast3dSnapshots?.[nextIdx]?.images?.[0]?.trim() : undefined
      if (snapImg) {
        next.light3dPrerenderUrl = snapImg
      }
      break
    }
    case "light3d-prerender-url":
      next.light3dPrerenderUrl = asStr(value)
      break
    case "fast3d-snapshots": {
      const parseSnapEntry = (item: Record<string, unknown>, idx: number) => {
        const imgsRaw = item["snapshot-images"] ?? item.images
        const images = Array.isArray(imgsRaw)
          ? imgsRaw.map((u) => asStr(u)).filter((u): u is string => Boolean(u))
          : []
        const viewpoint = asStr(item["snapshot-viewpoint"] ?? item.viewpoint)
        return {
          name: asStr(item["snapshot-name"] ?? item.name) ?? `视角${idx + 1}`,
          images,
          ...(viewpoint ? { viewpoint } : {}),
        }
      }
      if (Array.isArray(value)) {
        next.fast3dSnapshots = value
          .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
          .map(parseSnapEntry)
      } else if (value && typeof value === "object") {
        const rec = value as Record<string, unknown>
        const idxs = Array.isArray(rec.indexes)
          ? rec.indexes.map((x) => String(x))
          : Object.keys(rec).filter((k) => k !== "indexes")
        next.fast3dSnapshots = idxs.map((idKey, idx) => {
          const rawItem = rec[idKey]
          return parseSnapEntry(
            rawItem && typeof rawItem === "object" ? (rawItem as Record<string, unknown>) : {},
            idx,
          )
        })
      }
      break
    }
    default:
      break
  }

  return next
}

/* ============================================================================
 * Material Adapter (pbr-material / water-material / ao-region)
 * ========================================================================== */

const NAMED_TO_ALPHA_MODE_OPTION: Record<string, string> = {
  disable: "0",
  add: "1",
  combine: "2",
  subtract: "3",
  multiply: "4",
  maximized: "5",
  oneOne: "6",
  preMultiplied: "7",
  preMultipliedPorterDuff: "8",
  interpolate: "9",
  screenMode: "10",
}

function normalizeAlphaModeOption(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? ""
  if (/^(10|[0-9])$/.test(trimmed)) return trimmed
  return NAMED_TO_ALPHA_MODE_OPTION[trimmed] ?? "2"
}

function extractWaterColorHex(value: unknown, fallback = "#1b6b84"): string {
  if (typeof value === "string" && value.trim()) return value.trim()
  if (value && typeof value === "object") {
    const rec = value as { color?: unknown; stops?: unknown }
    if (typeof rec.color === "string" && rec.color.trim()) return rec.color.trim()
    if (Array.isArray(rec.stops) && rec.stops.length > 0) {
      const first = rec.stops[0] as { color?: unknown } | undefined
      if (typeof first?.color === "string" && first.color.trim()) return first.color.trim()
    }
  }
  return fallback
}

function asOptVec2(value: unknown): TwinVector2 | undefined {
  if (Array.isArray(value) && value.length >= 2) {
    const x = Number(value[0])
    const y = Number(value[1])
    if (Number.isFinite(x) && Number.isFinite(y)) return [x, y]
  }
  return undefined
}

const DIRECT_MATERIAL_PROP_KEYS = new Set([
  "albedo-video-style",
  "loop-start-time",
  "protocal-type",
  "hls-address",
  "rtsp-address",
  "flv-address",
  "rtsp-transport-protocol",
  "albedo-texture-text",
  "albedo-texture-text-font",
  "albedo-texture-text-repeat",
  "albedo-texture-canvas-widget",
  "albedo-texture-widget",
  "metallic-texture-level",
  "emissive-video-style",
  "emissive-loop-start-time",
  "emissive-protocal-type",
  "emissive-hls-address",
  "emissive-rtsp-address",
  "emissive-flv-address",
  "emissive-rtsp-transport-protocol",
  "emissive-texture-text",
  "emissive-texture-text-font",
  "emissive-texture-text-repeat",
  "emissive-texture-uvSet",
  "emissive-texture-level",
  "lightmap-texture-uvSet",
  "lightmap-texture-level",
  "use-lightmap-as-shadowmap",
  "opacity-video-style",
  "opacity-loop-start-time",
  "opacity-texture-uvSet",
  "opacity-texture-level",
  "opacity-getAlphaFromRGB",
  "force-depth-write-when-reflect",
  "reflection-texture-rotationY",
  "reflection-intensity",
  "diffuse-intensity",
  "reflection-at-daytime",
  "compute-irradiance-fragment",
  "reflection-box",
  "reflection-box-size",
  "reflectance-texture-uvSet",
  "ao-texture-uvSet",
  "ambient-impact-analytical",
  "refraction-box",
  "refraction-box-size",
  "refraction-link-alpha",
  "zOffset-unit",
  "depth-function",
])

export function twinMaterialToOptions(mat: TwinMaterialDef): Record<string, unknown> {
  if (mat.kind === "aoRegion") {
    const ao = mat.aoRegion ?? {}
    return {
      enable: true,
      center: ao.center ?? [0, 0, 0],
      size: ao.size ?? [100, 100, 100],
      intensity: ao.intensity ?? 1,
      radius: ao.radius ?? 2,
    }
  }
  const p = mat.pbr ?? {}
  const w = mat.water ?? {}
  const mp = mat.props ?? {}
  const baseUvScale: TwinVector2 = p.albedoUvScale ?? [1, 1]
  const baseUvOffset: TwinVector2 = p.albedoUvOffset ?? [0, 0]
  const slotScale = (slotKey: string): TwinVector2 =>
    asOptVec2(mp[`${slotKey}-uvScale`]) ?? baseUvScale
  const slotOffset = (slotKey: string): TwinVector2 =>
    asOptVec2(mp[`${slotKey}-uvOffset`]) ?? baseUvOffset

  const depthWriteOpt =
    typeof mp["depth-write"] === "string"
      ? mp["depth-write"]
      : p.depthWrite === false
        ? "disable-depth-write"
        : "default-depth-write"

  const out: Record<string, unknown> = {
    "material-lib": mat.kind === "water" ? "lake" : "origin",
    ior: p.ior ?? 1.5,
    unlit: Boolean(p.unlit),
    disableLighting: Boolean(p.disableLighting),
    backFaceCulling: p.backfaceCulling ?? true,
    "separate-culling-pass": Boolean(p.twoSidedLighting),
    "receive-video-fusion": p.receiveVideoFusion !== false,
    "plugin-snow-cover": Boolean(p.receiveSnow),
    "plugin-ponding": Boolean(p.receiveWater),
    "receive-ao-area": p.receiveAoRegion !== false,

    "albedo-color": p.albedoColor ?? "#ffffff",
    "albedo-color-for-water": w.refractionColor ?? p.albedoColor ?? "#1b6b84",
    "albedo-texture": p.albedoTextureUrl ?? "",
    "albedo-texture-uvScale": slotScale("albedo-texture"),
    "albedo-texture-uvOffset": slotOffset("albedo-texture"),
    "albedo-texture-uvSet": p.albedoUvSet ?? 0,
    "albedo-texture-has-alpha": Boolean(p.albedoAlphaChannel),
    "albedo-strength":
      typeof mp["albedo-strength"] === "number" ? mp["albedo-strength"] : (p.albedoStrength ?? 1),
    "albedo-texture-level":
      typeof mp["albedo-texture-level"] === "number"
        ? mp["albedo-texture-level"]
        : (p.albedoStrength ?? 1),

    roughness: p.roughness ?? 0.5,
    metallic: p.metallic ?? 0,
    "metallic-texture": p.roughnessMetallicTextureUrl ?? "",
    "metallic-texture-uvScale": slotScale("metallic-texture"),
    "metallic-texture-uvOffset": slotOffset("metallic-texture"),
    "metallic-texture-uvSet": p.roughnessMetallicUvSet ?? 0,
    "metallic-texture-level": asNum(mp["metallic-texture-level"], 1),

    "bump-texture": p.normalTextureUrl ?? "",
    "bump-texture-uvScale": slotScale("bump-texture"),
    "bump-texture-uvOffset": slotOffset("bump-texture"),
    "bump-texture-uvSet": p.normalUvSet ?? 0,
    "bump-texture-level": p.normalStrength ?? 1,
    "bump-texture-space": p.normalSpace ?? "tangent",
    "bump-texture-rotation": Math.round(
      (Math.atan2(w.flowDir?.[1] ?? 0, w.flowDir?.[0] ?? 1) * 180) / Math.PI,
    ),

    "emissive-color": p.emissiveColor ?? "#000000",
    "emissive-at-night": Boolean(p.emissiveNightOnly),
    "emissive-intensity": p.emissiveIntensity ?? 1,
    "glow-intensity": p.emissiveIntensity ?? 1,
    "emissive-texture": p.emissiveTextureUrl ?? "",
    "emissive-texture-uvScale": slotScale("emissive-texture"),
    "emissive-texture-uvOffset": slotOffset("emissive-texture"),
    "emissive-texture-uvSet": Math.round(asNum(mp["emissive-texture-uvSet"], 0)),
    "emissive-texture-level": asNum(mp["emissive-texture-level"], 1),

    "lightmap-texture": p.lightmapTextureUrl ?? "",
    "lightmap-at-night": Boolean(p.lightmapNightOnly),
    "lightmap-texture-uvScale": slotScale("lightmap-texture"),
    "lightmap-texture-uvOffset": slotOffset("lightmap-texture"),
    "lightmap-texture-uvSet": Math.round(asNum(mp["lightmap-texture-uvSet"], 0)),
    "lightmap-texture-level": asNum(mp["lightmap-texture-level"], 1),
    "use-lightmap-as-shadowmap": Boolean(mp["use-lightmap-as-shadowmap"]),

    "material-alpha": p.alpha ?? 1,
    "opacity-texture-transparency-mode":
      p.transparencyMode === "opaque"
        ? "0"
        : p.transparencyMode === "alphaTest"
          ? "1"
          : p.transparencyMode === "alphaBlend"
            ? "2"
            : p.transparencyMode === "alphaTestAndBlend"
              ? "3"
              : "adaptive",
    "opacity-texture-alpha-mode": normalizeAlphaModeOption(p.alphaMode),
    "opacity-texture": p.alphaTextureUrl ?? "",
    "opacity-texture-uvScale": slotScale("opacity-texture"),
    "opacity-texture-uvOffset": slotOffset("opacity-texture"),
    "opacity-texture-uvSet": Math.round(asNum(mp["opacity-texture-uvSet"], 0)),
    "opacity-texture-level": asNum(mp["opacity-texture-level"], 1),
    "opacity-getAlphaFromRGB": Boolean(mp["opacity-getAlphaFromRGB"]),
    alphaCutOff:
      (p as { alphaCutoff?: number; alphaCutOff?: number }).alphaCutOff ??
      (p as { alphaCutoff?: number }).alphaCutoff ??
      0.5,

    "ssr-enabled": Boolean(p.ssrEnabled),
    "force-depth-write-when-reflect": Boolean(mp["force-depth-write-when-reflect"]),
    "reflectance-color":
      typeof mp.reflectanceColor === "string"
        ? mp.reflectanceColor
        : typeof mp["reflectance-color"] === "string"
          ? mp["reflectance-color"]
          : (p.reflectivityColor ?? "#ffffff"),
    "reflection-color":
      typeof mp.reflectionColor === "string"
        ? mp.reflectionColor
        : typeof mp["reflection-color"] === "string"
          ? mp["reflection-color"]
          : (p.reflectivityColor ?? "#ffffff"),
    "reflection-texture": typeof mp.reflectionTextureUrl === "string" ? mp.reflectionTextureUrl : "",
    "reflection-texture-rotationY": asNum(mp["reflection-texture-rotationY"], 0),
    "reflection-intensity": asNum(mp["reflection-intensity"], 1),
    "diffuse-intensity": asNum(mp["diffuse-intensity"], 1),
    "reflection-at-daytime": Boolean(mp["reflection-at-daytime"]),
    "compute-irradiance-fragment": Boolean(mp["compute-irradiance-fragment"]),
    "reflection-box": Boolean(mp["reflection-box"]),
    "reflection-box-size": asVec3(mp["reflection-box-size"], [1000, 1000, 1000]),
    "f0-factor": p.f0Coeff ?? 0.04,
    "reflectance-texture":
      typeof mp.reflectanceTextureUrl === "string" ? mp.reflectanceTextureUrl : "",
    "reflectance-texture-uvScale": slotScale("reflectance-texture"),
    "reflectance-texture-uvOffset": slotOffset("reflectance-texture"),
    "reflectance-texture-uvSet": Math.round(asNum(mp["reflectance-texture-uvSet"], 0)),
    "specular-intensity": asNum(mp.specularIntensity ?? mp["specular-intensity"], 1),

    "ao-texture": p.aoTextureUrl ?? "",
    "ao-texture-uvScale": slotScale("ao-texture"),
    "ao-texture-uvOffset": slotOffset("ao-texture"),
    "ao-texture-uvSet": Math.round(asNum(mp["ao-texture-uvSet"], 0)),
    "ao-strength": asNum(mp.aoStrength, 1),
    "ambient-impact-analytical": asNum(mp["ambient-impact-analytical"], 1),

    "tint-color": p.sssColor ?? "#ffffff",
    refraction: Boolean(mp.refractionEnabled ?? mp.refraction),
    "refraction-enabled": Boolean(mp.refractionEnabled ?? mp.refraction),
    "refraction-texture":
      typeof mp.refractionTextureUrl === "string" ? mp.refractionTextureUrl : "scene-opaque",
    "refraction-intensity": asNum(mp.refractionIntensity, 0.3),
    "refraction-box": Boolean(mp["refraction-box"]),
    "refraction-box-size": asVec3(mp["refraction-box-size"], [100, 100, 100]),
    "refraction-link-alpha": Boolean(mp["refraction-link-alpha"]),

    "zOffset-factor": p.depthOffset ?? 0,
    "zOffset-unit": asNum(mp["zOffset-unit"], 0),
    "depth-function": typeof mp["depth-function"] === "string" ? mp["depth-function"] : "0",
    "depth-write": depthWriteOpt,

    "waveshape-type": w.waveshapeType ?? "gerstner",
    "water-type": w.waterType ?? "ocean",
    "use-vertex-displacement": Boolean(w.useVertexDisplacement),
    "crest-foam-strength": w.crestFoamStrength ?? 1,
    "bankside-foam-strength": w.banksideFoamStrength ?? 1,
    "bankside-foam-thickness": w.foamWidth ?? 1,
    "wave-strength": w.waveStrength ?? [1, 1, 1],
    "enable-foam": w.foamEnabled ?? true,
    "refraction-color": w.refractionColor ?? "#008099",
    "scattering-color": w.scatterColor ?? "#338c8c",
    "absorption-distance": w.maxTransparentDepth ?? 15,
    wireframe: typeof mp.wireframe === "boolean" ? mp.wireframe : Boolean(w.wireframe),
    "foam-width": w.foamWidth ?? 0.6,
    "bump-texture-animation-speed": w.animSpeed ?? 1,
    "use-flowmap": Boolean(w.useFlowMap),
    flowmap: w.flowMapUrl ?? "",
    "flowmap-uvScale": w.flowUvScale ?? [1, 1],
    "flowmap-uvOffset": w.flowUvOffset ?? [0, 0],
    "bump-texture-mix-level": w.mainDirRatio ?? 0.7,
    "glow-auto-adapt":
      typeof mp["glow-auto-adapt"] === "boolean"
        ? mp["glow-auto-adapt"]
        : Boolean(w.adaptiveBloom),
    "depth-effect-factor": w.depthAlphaFactor ?? 0.5,
    "material-alpha-for-water": p.alpha ?? 1,
  }

  for (const propKey of DIRECT_MATERIAL_PROP_KEYS) {
    if (mp[propKey] !== undefined && out[propKey] === undefined) {
      out[propKey] = mp[propKey]
    }
  }
  return out
}

export function applyMaterialOptionPatch(
  mat: TwinMaterialDef,
  key: string,
  value: unknown,
): TwinMaterialDef {
  if (mat.kind === "aoRegion") {
    const ao = { ...mat.aoRegion }
    if (key === "center") ao.center = asVec3(value, [0, 0, 0])
    else if (key === "size") ao.size = asVec3(value, [100, 100, 100])
    else if (key === "intensity") ao.intensity = asNum(value, 1)
    else if (key === "radius") ao.radius = asNum(value, 2)
    return { ...mat, aoRegion: ao }
  }

  const pbr = { ...mat.pbr }
  const water = { ...mat.water }
  const nextProps: Record<string, unknown> = { ...mat.props }
  const commitResult = (overrideKind?: TwinMaterialKind, overrideWater?: TwinMaterialDef["water"]) => {
    const finalKind = overrideKind ?? mat.kind
    const hasProps = Object.keys(nextProps).length > 0
    return {
      ...mat,
      kind: finalKind,
      pbr,
      ...(finalKind === "water" ? { water: overrideWater ?? water } : {}),
      ...(hasProps ? { props: nextProps } : {}),
    }
  }

  if (key.endsWith("-texture-uvScale")) {
    const v2 = asVec2(value, [1, 1])
    nextProps[key] = v2
    if (
      key === "albedo-texture-uvScale" ||
      (mat.kind === "water" && key === "bump-texture-uvScale") ||
      mat.pbr?.albedoUvScale === undefined
    ) {
      pbr.albedoUvScale = v2
    }
    return commitResult()
  }
  if (key.endsWith("-texture-uvOffset")) {
    const v2 = asVec2(value, [0, 0])
    nextProps[key] = v2
    if (
      key === "albedo-texture-uvOffset" ||
      (mat.kind === "water" && key === "bump-texture-uvOffset") ||
      mat.pbr?.albedoUvOffset === undefined
    ) {
      pbr.albedoUvOffset = v2
    }
    return commitResult()
  }

  switch (key) {
    case "material-lib": {
      const nextKind: TwinMaterialKind =
        value === "lake" || value === "ocean" || value === "water" ? "water" : "pbr"
      const nextWater =
        nextKind === "water"
          ? {
              foamWidth: water.foamWidth ?? 0.6,
              animSpeed: water.animSpeed ?? 1,
              flowDir: water.flowDir ?? ([1, 0] as TwinVector2),
              depthAlphaFactor: water.depthAlphaFactor ?? 0.5,
              waveshapeType: water.waveshapeType ?? "normalMap",
              waterType: water.waterType ?? "ocean",
              ...water,
            }
          : undefined
      return commitResult(nextKind, nextWater)
    }
    case "ior":
      pbr.ior = asNum(value, 1.5)
      break
    case "unlit":
      pbr.unlit = Boolean(value)
      pbr.lit = !pbr.unlit && !pbr.disableLighting
      break
    case "disableLighting":
      pbr.disableLighting = Boolean(value)
      pbr.lit = !pbr.unlit && !pbr.disableLighting
      break
    case "backFaceCulling":
      pbr.backfaceCulling = Boolean(value)
      break
    case "separate-culling-pass":
      pbr.twoSidedLighting = Boolean(value)
      break
    case "receive-video-fusion":
      pbr.receiveVideoFusion = Boolean(value)
      break
    case "plugin-snow-cover":
      pbr.receiveSnow = Boolean(value)
      break
    case "plugin-ponding":
      pbr.receiveWater = Boolean(value)
      break
    case "receive-ao-area":
      pbr.receiveAoRegion = Boolean(value)
      break
    case "albedo-color":
      pbr.albedoColor = asStr(value) ?? "#ffffff"
      break
    case "albedo-color-for-water": {
      const hex = extractWaterColorHex(value, "#1b6b84")
      water.refractionColor = hex
      pbr.albedoColor = hex
      break
    }
    case "albedo-texture":
      pbr.albedoTextureUrl = typeof value === "string" ? value : ""
      break
    case "albedo-texture-uvSet":
      pbr.albedoUvSet = Math.round(asNum(value, 0))
      break
    case "albedo-texture-has-alpha":
      pbr.albedoAlphaChannel = Boolean(value)
      break
    case "albedo-strength": {
      const strength = asNum(value, 1)
      nextProps["albedo-strength"] = strength
      const texLvl =
        typeof nextProps["albedo-texture-level"] === "number"
          ? nextProps["albedo-texture-level"]
          : 1
      pbr.albedoStrength = Number((strength * texLvl).toFixed(4))
      break
    }
    case "albedo-texture-level": {
      const lvl = asNum(value, 1)
      nextProps["albedo-texture-level"] = lvl
      const baseStr =
        typeof nextProps["albedo-strength"] === "number" ? nextProps["albedo-strength"] : 1
      pbr.albedoStrength = Number((lvl * baseStr).toFixed(4))
      break
    }
    case "roughness":
      pbr.roughness = Math.max(0, Math.min(1, asNum(value, 0.5)))
      break
    case "metallic":
      pbr.metallic = Math.max(0, Math.min(1, asNum(value, 0)))
      break
    case "metallic-texture":
      pbr.roughnessMetallicTextureUrl = typeof value === "string" ? value : ""
      break
    case "metallic-texture-uvSet":
      pbr.roughnessMetallicUvSet = Math.round(asNum(value, 0))
      break
    case "bump-texture":
      pbr.normalTextureUrl = typeof value === "string" ? value : ""
      break
    case "bump-texture-uvSet":
      pbr.normalUvSet = Math.round(asNum(value, 0))
      break
    case "bump-texture-level":
      pbr.normalStrength = asNum(value, 1)
      break
    case "bump-texture-space":
      pbr.normalSpace = value === "object" ? "object" : "tangent"
      break
    case "bump-texture-rotation":
      if (Array.isArray(value)) {
        water.flowDir = asVec2(value, [1, 0])
      } else {
        const rad = (asNum(value, 0) * Math.PI) / 180
        water.flowDir = [
          Number(Math.cos(rad).toFixed(4)),
          Number(Math.sin(rad).toFixed(4)),
        ]
      }
      break
    case "emissive-color":
      pbr.emissiveColor = asStr(value) ?? "#000000"
      break
    case "emissive-at-night":
      pbr.emissiveNightOnly = Boolean(value)
      break
    case "emissive-intensity":
    case "glow-intensity":
      pbr.emissiveIntensity = Math.max(0, asNum(value, 1))
      break
    case "emissive-texture":
      pbr.emissiveTextureUrl = typeof value === "string" ? value : ""
      break
    case "lightmap-texture":
      pbr.lightmapTextureUrl = typeof value === "string" ? value : ""
      break
    case "lightmap-at-night":
      pbr.lightmapNightOnly = Boolean(value)
      break
    case "material-alpha":
      pbr.alpha = Math.max(0, Math.min(1, asNum(value, 1)))
      break
    case "opacity-texture-transparency-mode":
      pbr.transparencyMode =
        value === "0"
          ? "opaque"
          : value === "1"
            ? "alphaTest"
            : value === "2"
              ? "alphaBlend"
              : value === "3"
                ? "alphaTestAndBlend"
                : "adaptive"
      break
    case "opacity-texture-alpha-mode":
      pbr.alphaMode = normalizeAlphaModeOption(asStr(value))
      break
    case "opacity-texture":
      pbr.alphaTextureUrl = typeof value === "string" ? value : ""
      break
    case "alphaCutOff":
    case "alpha-cutoff":
    case "alphaCutoff": {
      const clampedCutoff = Math.max(0, Math.min(1, asNum(value, 0.5)))
      const pbrExt = pbr as { alphaCutoff?: number; alphaCutOff?: number }
      pbrExt.alphaCutoff = clampedCutoff
      delete pbrExt.alphaCutOff
      break
    }
    case "ssr-enabled":
      pbr.ssrEnabled = Boolean(value)
      break
    case "reflectance-color": {
      const hex = asStr(value) ?? "#ffffff"
      nextProps.reflectanceColor = hex
      pbr.reflectivityColor = hex
      break
    }
    case "reflection-color": {
      const hex = asStr(value) ?? "#ffffff"
      nextProps.reflectionColor = hex
      if (nextProps.reflectanceColor === undefined) {
        pbr.reflectivityColor = hex
      }
      break
    }
    case "reflection-texture":
      nextProps.reflectionTextureUrl = typeof value === "string" ? value : ""
      break
    case "reflectance-texture":
      nextProps.reflectanceTextureUrl = typeof value === "string" ? value : ""
      break
    case "specular-intensity":
      nextProps.specularIntensity = Math.max(0, asNum(value, 1))
      break
    case "f0-factor":
      pbr.f0Coeff = asNum(value, 0.04)
      break
    case "ao-texture":
      pbr.aoTextureUrl = typeof value === "string" ? value : ""
      break
    case "ao-strength":
      nextProps.aoStrength = Math.max(0, asNum(value, 1))
      break
    case "tint-color":
      pbr.sssColor = asStr(value) ?? "#ffffff"
      break
    case "refraction":
    case "refraction-enabled":
      nextProps.refractionEnabled = Boolean(value)
      break
    case "refraction-texture":
      nextProps.refractionTextureUrl = typeof value === "string" ? value : "scene-opaque"
      break
    case "refraction-intensity":
      nextProps.refractionIntensity = Math.max(0, Math.min(1, asNum(value, 0.3)))
      break
    case "zOffset-factor":
      pbr.depthOffset = asNum(value, 0)
      break
    case "depth-write": {
      const dwMode =
        value === "disable-depth-write" || value === "force-depth-write"
          ? value
          : "default-depth-write"
      nextProps["depth-write"] = dwMode
      pbr.depthWrite = dwMode !== "disable-depth-write"
      break
    }
    case "waveshape-type":
      water.waveshapeType =
        value === "normalMap" || value === "fft" ? value : "gerstner"
      if (water.waveshapeType === "normalMap" && pbr.normalTextureUrl === undefined) {
        pbr.normalTextureUrl = "builtin://water-bump"
        if (pbr.normalStrength === undefined) pbr.normalStrength = 1
      }
      break
    case "water-type":
      water.waterType =
        value === "river" || value === "stream" || value === "pool" ? value : "ocean"
      break
    case "use-vertex-displacement":
      water.useVertexDisplacement = Boolean(value)
      break
    case "crest-foam-strength":
      water.crestFoamStrength = asNum(value, 1)
      break
    case "bankside-foam-strength":
      water.banksideFoamStrength = asNum(value, 1)
      break
    case "bankside-foam-thickness":
      water.foamWidth = asNum(value, 1)
      break
    case "wave-strength":
      water.waveStrength = asVec3(value, [1, 1, 1])
      break
    case "enable-foam":
      water.foamEnabled = Boolean(value)
      break
    case "refraction-color":
      water.refractionColor = asStr(value) ?? "#1b6b84"
      break
    case "scattering-color":
      water.scatterColor = asStr(value) ?? "#0e4d64"
      break
    case "absorption-distance":
      water.maxTransparentDepth = asNum(value, 15)
      break
    case "wireframe":
      nextProps.wireframe = Boolean(value)
      water.wireframe = Boolean(value)
      break
    case "foam-width":
      water.foamWidth = asNum(value, 0.6)
      break
    case "bump-texture-animation-speed":
      water.animSpeed = asNum(value, 1)
      break
    case "use-flowmap":
      water.useFlowMap = Boolean(value)
      break
    case "flowmap":
      water.flowMapUrl = typeof value === "string" ? value : ""
      break
    case "flowmap-uvScale":
      water.flowUvScale = asVec2(value, [1, 1])
      break
    case "flowmap-uvOffset":
      water.flowUvOffset = asVec2(value, [0, 0])
      break
    case "bump-texture-mix-level":
      water.mainDirRatio = asNum(value, 0.7)
      break
    case "glow-auto-adapt":
      nextProps["glow-auto-adapt"] = Boolean(value)
      water.adaptiveBloom = Boolean(value)
      break
    case "depth-effect-factor":
      water.depthAlphaFactor = asNum(value, 0.5)
      break
    case "material-alpha-for-water":
      pbr.alpha = Math.max(0, Math.min(1, asNum(value, 1)))
      break
    default:
      if (DIRECT_MATERIAL_PROP_KEYS.has(key)) {
        nextProps[key] = value
      }
      break
  }

  return commitResult()
}

/* ============================================================================
 * Structured Data Helpers (Zero JSON)
 * ========================================================================== */

interface EditableOutflowPoint {
  position: TwinVector3
  radius: number
  flowRate: number
}

interface EditableFlattenZone {
  id: string
  name: string
  polygon: TwinVector3[]
  heightOffset: number
}

interface EditableMonomerZone {
  id: string
  name: string
  polygon: TwinVector3[]
  overlayColor: string
  cull: boolean
  flatten: boolean
  heightOffset: number
  listenHover: boolean
  cullPrecision: number
}

interface EditableMarkerItem {
  key: string
  name: string
  position: TwinVector3
  lonLatAlt: TwinVector3
  useGeo: boolean
  stateId: string
}

interface EditableHeatmapPoint {
  position: TwinVector3
  lonLatAlt: TwinVector3
  useGeo: boolean
  value: number
}

function readOutflowPoints(raw: unknown): EditableOutflowPoint[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
    .map((o) => ({
      position: asVec3(o.position, [0, 1, 0]),
      radius: asNum(o.radius, 2),
      flowRate: asNum(o.flowRate, 5),
    }))
}

function readFlattenZones(raw: unknown): EditableFlattenZone[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((z): z is Record<string, unknown> => Boolean(z && typeof z === "object"))
    .map((z, idx) => ({
      id: asStr(z.id) ?? `flatten-${idx + 1}`,
      name: asStr(z.name) ?? `压平区域 ${idx + 1}`,
      polygon: Array.isArray(z.polygon)
        ? z.polygon.map((p) => asVec3(p, [0, 0, 0]))
        : [
            [-10, 0, -10],
            [10, 0, -10],
            [10, 0, 10],
            [-10, 0, 10],
          ],
      heightOffset: asNum(z.heightOffset, 0),
    }))
}

function readMonomerZones(raw: unknown): EditableMonomerZone[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
    .map((m, idx) => ({
      id: asStr(m.id) ?? `monomer-${idx + 1}`,
      name: asStr(m.name) ?? `单体化区块 ${idx + 1}`,
      polygon: Array.isArray(m.polygon)
        ? m.polygon.map((p) => asVec3(p, [0, 0, 0]))
        : [
            [-10, 0, -10],
            [10, 0, -10],
            [10, 0, 10],
            [-10, 0, 10],
          ],
      overlayColor: asStr(m.overlayColor) ?? "#38bdf8",
      cull: Boolean(m.cull),
      flatten: Boolean(m.flatten),
      heightOffset: asNum(m.heightOffset, 0),
      listenHover: m.listenHover !== false,
      cullPrecision: asNum(m.cullPrecision, 1),
    }))
}

function readMarkerItems(raw: unknown): EditableMarkerItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === "object"))
    .map((it, idx) => ({
      key: asStr(it.key) ?? `m-${idx + 1}`,
      name: asStr(it.name) ?? `标记 ${idx + 1}`,
      position: asVec3(it.position, [0, 0, 0]),
      lonLatAlt: asVec3(it.lonLatAlt, [0, 0, 0]),
      useGeo: Boolean(it.useGeo),
      stateId: asStr(it.stateId) ?? "default",
    }))
}

function readHeatmapPoints(raw: unknown): EditableHeatmapPoint[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((pt): pt is Record<string, unknown> => Boolean(pt && typeof pt === "object"))
    .map((pt) => ({
      position: asVec3(pt.position, [0, 0, 0]),
      lonLatAlt: asVec3(pt.lonLatAlt, [0, 0, 0]),
      useGeo: Boolean(pt.useGeo),
      value: asNum(pt.value, 1),
    }))
}

function formatPolygonPointsText(raw: unknown): string {
  if (typeof raw === "string") return raw
  if (!Array.isArray(raw)) return ""
  return raw
    .map((pt) => {
      if (Array.isArray(pt) && pt.length >= 2) {
        return pt.length >= 3
          ? `${asNum(pt[0], 0)}, ${asNum(pt[2], 0)}`
          : `${asNum(pt[0], 0)}, ${asNum(pt[1], 0)}`
      }
      if (pt && typeof pt === "object") {
        const obj = pt as { x?: unknown; y?: unknown; z?: unknown }
        const x = asNum(obj.x, 0)
        const z = obj.z !== undefined ? asNum(obj.z, 0) : asNum(obj.y, 0)
        return `${x}, ${z}`
      }
      return ""
    })
    .filter(Boolean)
    .join("; ")
}

function parsePolygonPointsText(raw: unknown): TwinVector2[] {
  if (Array.isArray(raw)) {
    return raw
      .map((pt): TwinVector2 | null => {
        if (Array.isArray(pt) && pt.length >= 2) {
          const x = Number(pt[0])
          const z = pt.length >= 3 ? Number(pt[2]) : Number(pt[1])
          return Number.isFinite(x) && Number.isFinite(z) ? [x, z] : null
        }
        if (pt && typeof pt === "object") {
          const obj = pt as { x?: unknown; y?: unknown; z?: unknown }
          const x = Number(obj.x)
          const z = obj.z !== undefined ? Number(obj.z) : Number(obj.y)
          return Number.isFinite(x) && Number.isFinite(z) ? [x, z] : null
        }
        return null
      })
      .filter((pt): pt is TwinVector2 => pt !== null)
  }
  if (typeof raw !== "string") return []
  const text = raw.trim()
  if (!text) return []

  const segments = text.includes("\n") || text.includes(";")
    ? text.split(/[\r\n;]+/).map((s) => s.trim()).filter(Boolean)
    : []

  if (segments.length > 0) {
    const out: TwinVector2[] = []
    for (const seg of segments) {
      const nums = seg
        .split(/[,\s，]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n))
      if (nums.length >= 3) {
        out.push([nums[0]!, nums[2]!])
      } else if (nums.length >= 2) {
        out.push([nums[0]!, nums[1]!])
      }
    }
    return out
  }

  const flatNums = text
    .split(/[,\s，]+/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n))
  const out: TwinVector2[] = []
  for (let i = 0; i + 1 < flatNums.length; i += 2) {
    out.push([flatNums[i]!, flatNums[i + 1]!])
  }
  return out
}

function formatMarkerCsvLines(items: EditableMarkerItem[]): string {
  return items
    .map((it) =>
      it.useGeo
        ? `${it.key}, ${it.name}, ${it.lonLatAlt[0]}, ${it.lonLatAlt[1]}, ${it.lonLatAlt[2]}`
        : `${it.key}, ${it.name}, ${it.position[0]}, ${it.position[1]}, ${it.position[2]}`,
    )
    .join("\n")
}

function validateAndParseMarkerCsv(text: string): {
  items: EditableMarkerItem[]
  error: string | null
  warning: string | null
} {
  if (text.includes("，")) {
    return {
      items: [],
      error: "检测到中文全角逗号，请使用英文逗号分隔坐标",
      warning: null,
    }
  }

  const result: EditableMarkerItem[] = []
  const seenKeys = new Set<string>()
  const duplicateKeys: string[] = []
  const lines = text.split(/\r?\n/)
  let headerCols: string[] | null = null

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (!trimmed) continue
    const parts = trimmed
      .split(/[,;\t]+/)
      .map((p) => p.trim())
      .filter(Boolean)
    const spaceParts = parts.length > 1 ? parts : trimmed.split(/\s+/).filter(Boolean)

    if (
      result.length === 0 &&
      !headerCols &&
      spaceParts.some((p) => /^(key|mark-key|id|name|名称|x|y|z|lon|lng|lat|alt)$/i.test(p))
    ) {
      headerCols = spaceParts.map((p) => p.toLowerCase())
      continue
    }

    if (headerCols) {
      const colVal = (names: string[]): string | undefined => {
        const idx = headerCols!.findIndex((c) => names.includes(c))
        return idx >= 0 && idx < spaceParts.length ? spaceParts[idx] : undefined
      }
      const keyCol = colVal(["mark-key", "key", "id"])
      const nameCol = colVal(["name", "名称", "label"])
      const lonCol = colVal(["lon", "lng", "longitude"])
      const latCol = colVal(["lat", "latitude"])
      const altCol = colVal(["alt", "altitude", "height"])
      const xCol = colVal(["x"])
      const yCol = colVal(["y"])
      const zCol = colVal(["z"])

      const isGeo = lonCol !== undefined && latCol !== undefined
      const c0 = Number(isGeo ? lonCol : xCol)
      const c1 = Number(isGeo ? latCol : (yCol ?? 0))
      const c2 = Number(isGeo ? (altCol ?? 0) : zCol)
      if (Number.isFinite(c0) && Number.isFinite(c1) && Number.isFinite(c2)) {
        const itemKey = keyCol || `m-${result.length + 1}`
        if (keyCol) {
          if (seenKeys.has(keyCol) && !duplicateKeys.includes(keyCol)) {
            duplicateKeys.push(keyCol)
          }
          seenKeys.add(keyCol)
        }
        result.push({
          key: itemKey,
          name: nameCol || `标记 ${result.length + 1}`,
          position: isGeo ? [0, 0, 0] : [c0, c1, c2],
          lonLatAlt: isGeo ? [c0, c1, c2] : [0, 0, 0],
          useGeo: isGeo,
          stateId: "default",
        })
        continue
      }
    }

    if (spaceParts.length >= 5) {
      const k = spaceParts[0]!
      const n = spaceParts[1]!
      const x = Number(spaceParts[2])
      const y = Number(spaceParts[3])
      const z = Number(spaceParts[4])
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        if (seenKeys.has(k) && !duplicateKeys.includes(k)) {
          duplicateKeys.push(k)
        }
        seenKeys.add(k)
        result.push({
          key: k,
          name: n,
          position: [x, y, z],
          lonLatAlt: [0, 0, 0],
          useGeo: false,
          stateId: "default",
        })
        continue
      }
    }

    if (spaceParts.length >= 4) {
      const x = Number(spaceParts[1])
      const y = Number(spaceParts[2])
      const z = Number(spaceParts[3])
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        const maybeKey = spaceParts.length >= 5 ? spaceParts[4]! : undefined
        if (maybeKey) {
          if (seenKeys.has(maybeKey) && !duplicateKeys.includes(maybeKey)) {
            duplicateKeys.push(maybeKey)
          }
          seenKeys.add(maybeKey)
        }
        result.push({
          key: maybeKey || `m-${result.length + 1}`,
          name: spaceParts[0]!,
          position: [x, y, z],
          lonLatAlt: [0, 0, 0],
          useGeo: false,
          stateId: "default",
        })
      }
    } else if (spaceParts.length === 3) {
      const x = Number(spaceParts[0])
      const y = Number(spaceParts[1])
      const z = Number(spaceParts[2])
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        result.push({
          key: `m-${result.length + 1}`,
          name: `标记 ${result.length + 1}`,
          position: [x, y, z],
          lonLatAlt: [0, 0, 0],
          useGeo: false,
          stateId: "default",
        })
      }
    }
  }

  return {
    items: result,
    error: null,
    warning:
      duplicateKeys.length > 0
        ? `检测到重复 标记ID (duplicate mark-key): ${duplicateKeys.join(", ")}`
        : null,
  }
}

function formatFenceCsvLines(points: TwinVector3[]): string {
  return points.map((pt) => `${pt[0]}, ${pt[1]}, ${pt[2]}`).join("\n")
}

function validateAndParseFenceCsv(text: string): {
  points: TwinVector3[]
  error: string | null
} {
  if (text.includes("，")) {
    return {
      points: [],
      error: "围栏坐标格式错误：检测到中文全角逗号，请使用英文逗号分隔坐标",
    }
  }
  const points: TwinVector3[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (!trimmed) continue
    const parts = trimmed
      .split(/[,;\t]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const tokens = parts.length > 1 ? parts : trimmed.split(/\s+/).filter(Boolean)
    if (tokens.length !== 2 && tokens.length !== 3) {
      return {
        points: [],
        error: `围栏坐标格式错误：第 ${i + 1} 行应为 "X, Y, Z" 或 "X, Z" 数值元组`,
      }
    }
    const nums = tokens.map((t) => Number(t))
    if (nums.some((n) => !Number.isFinite(n))) {
      return {
        points: [],
        error: `围栏坐标格式错误：第 ${i + 1} 行包含非数字坐标`,
      }
    }
    points.push(
      nums.length === 3 ? [nums[0]!, nums[1]!, nums[2]!] : [nums[0]!, 0, nums[1]!],
    )
  }
  if (points.length > 0 && points.length < 2) {
    return {
      points: [],
      error: "围栏坐标格式错误：围栏至少需要 2 个坐标点",
    }
  }
  return { points, error: null }
}

function formatHeatmapCsvLines(points: EditableHeatmapPoint[]): string {
  const hasGeo = points.some((pt) => pt.useGeo)
  const rows = points.map((pt) =>
    pt.useGeo
      ? `${pt.lonLatAlt[0]}, ${pt.lonLatAlt[1]}, ${pt.lonLatAlt[2]}, ${pt.value}`
      : `${pt.position[0]}, ${pt.position[1]}, ${pt.position[2]}, ${pt.value}`,
  )
  return hasGeo ? ["lon,lat,alt,value", ...rows].join("\n") : rows.join("\n")
}

export function parseHeatmapCsvLines(text: string): EditableHeatmapPoint[] {
  const result: EditableHeatmapPoint[] = []
  const lines = text.split(/\r?\n/)
  let headerMode: "geo" | "cartesian" | null = null
  let geoHasAlt = true

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = trimmed.split(/[,\s;]+/).filter(Boolean)
    if (parts.length < 3) continue
    const a = Number(parts[0])
    const b = Number(parts[1])
    const c = Number(parts[2])
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) {
      const lower = trimmed.toLowerCase()
      if (
        lower.includes("lon") ||
        lower.includes("lng") ||
        lower.includes("lat") ||
        lower.includes("经度") ||
        lower.includes("纬度")
      ) {
        headerMode = "geo"
        geoHasAlt =
          lower.includes("alt") ||
          lower.includes("height") ||
          lower.includes("elev") ||
          lower.includes("高") ||
          parts.length >= 4
      } else if (lower.includes("x") && lower.includes("y")) {
        headerMode = "cartesian"
      }
      continue
    }

    const looksGeo =
      headerMode === "geo" ||
      (headerMode === null &&
        Math.abs(a) <= 180 &&
        Math.abs(b) <= 90 &&
        (Math.abs(a) > 60 || Math.abs(b) > 10))

    if (looksGeo) {
      const hasFour = parts.length >= 4 && Number.isFinite(Number(parts[3]))
      const alt = hasFour || geoHasAlt ? (hasFour ? c : 0) : 0
      const val = hasFour ? Number(parts[3]) : c
      result.push({
        position: [0, 0, 0],
        lonLatAlt: [a, b, alt],
        useGeo: true,
        value: Number.isFinite(val) ? val : 1,
      })
    } else {
      const val = parts.length >= 4 ? Number(parts[3]) : 1
      result.push({
        position: [a, b, c],
        lonLatAlt: [0, 0, 0],
        useGeo: false,
        value: Number.isFinite(val) ? val : 1,
      })
    }
  }
  return result
}

/* ============================================================================
 * Node Adapter
 * ========================================================================== */

function mapEmitterShapeToSchema(v: unknown): string {
  switch (typeof v === "string" ? v.trim().toLowerCase() : "") {
    case "box":
      return "Box"
    case "cone":
      return "Cone"
    case "cylinder":
      return "Cylinder"
    case "hemisphere":
    case "hemispheric":
      return "Hemispheric"
    case "sphere":
      return "Sphere"
    case "mesh":
    case "point":
      return "Point"
    default:
      return "Point"
  }
}

export function twinNodeToSchemaOptions(node: TwinSceneNode): Record<string, unknown> {
  const props = node.props ?? {}
  const lodRaw = props["lod-radius"] ?? props.lodDistance
  const lodScalar = Array.isArray(lodRaw) ? asNum(lodRaw[0], 500) : asNum(lodRaw, 500)
  const markerAutoSelectRaw = props.autoSelect ?? props["auto-select-way"]
  const markerAutoSelect =
    markerAutoSelectRaw === "carousel"
      ? "carousel"
      : markerAutoSelectRaw === "distance"
        ? "distance"
        : markerAutoSelectRaw === undefined &&
            Boolean(props.distanceEnable ?? props["distance-enable"])
          ? "distance"
          : "none"
  const markerLodDist = parseMarkerLodDistance(
    props.lodDistance ?? props["mark-display-diatance-range"],
    5000,
  )
  const markerLodCheck = Boolean(props["mark-lod-check"] ?? markerLodDist > 0)
  const markerDisplayRange = Array.isArray(props["mark-display-diatance-range"])
    ? [
        asNum(props["mark-display-diatance-range"][0], 0),
        props.lodDistance !== undefined
          ? markerLodDist
          : asNum(props["mark-display-diatance-range"][1], markerLodDist),
      ]
    : [0, markerLodDist]
  return {
    ...props,
    enable:
      node.kind === "panorama" ||
      node.kind === "spotLight" ||
      node.kind === "pointLight" ||
      isLightsFolderNode(node)
        ? props.enable !== undefined
          ? Boolean(props.enable)
          : props.enabled !== undefined
            ? Boolean(props.enabled)
            : (node.visible ?? true)
        : (node.visible ?? true),
    visible: node.visible ?? true,
    "show-at-night":
      node.nightOnly !== undefined
        ? Boolean(node.nightOnly)
        : props["show-at-night"] !== undefined
          ? Boolean(props["show-at-night"])
          : props.nightOnly !== undefined
            ? Boolean(props.nightOnly)
            : node.kind === "spotLight" || node.kind === "pointLight",
    pickable: node.selectable ?? true,
    "is-pickable": node.selectable ?? true,
    "highlight-on-pick": Boolean(node.highlightOnPick),
    "highlight-color": node.highlightColor ?? "#38bdf8",
    castShadows: node.castShadows ?? true,
    receiveShadows: node.receiveShadows ?? true,
    opacity:
      node.kind === "gisImagery"
        ? asNum(props.opacity ?? node.opacity, 1)
        : node.kind === "water" ||
            node.kind === "terrain" ||
            node.kind === "materialBrush" ||
            (node.kind === "primitive" &&
              (props.shape === "ground" || props.shape === "plane"))
          ? Math.round(asNum(node.opacity ?? props.opacity, 1) * 100)
          : (node.opacity ?? 1),
    collision: Boolean(node.collision),
    "camera-frustum-check": isFrustumTriggerAllowedForNode(node)
      ? Boolean(node.frustumCheck ?? props["camera-frustum-check"])
      : false,
    "check-frustum-camera": (() => {
      const rawCam = asStr(props["check-frustum-camera"] ?? props.checkFrustumCamera)
      if (!rawCam || rawCam === "activeCamera") return "__main__"
      return rawCam
    })(),
    "always-select-as-active-mesh": Boolean(
      props["always-select-as-active-mesh"] ??
        props.alwaysSelectAsActiveMesh ??
        props["always-render"] ??
        props.alwaysRender ??
        props.disableFrustumCulling,
    ),
    "always-render": Boolean(
      props["always-render"] ??
        props.alwaysRender ??
        props["always-select-as-active-mesh"] ??
        props.alwaysSelectAsActiveMesh ??
        props.disableFrustumCulling,
    ),
    "camera-enter-check": Boolean(
      props["camera-enter-check"] ?? props.cameraEnterCheck ?? props.room,
    ),
    room: Boolean(props.room ?? props["camera-enter-check"] ?? props.cameraEnterCheck),
    "hide-inside-when-outside": Boolean(
      props["hide-inside-when-outside"] ?? props.hideInsideWhenOutside,
    ),
    "hide-outside-when-inside": Boolean(
      props["hide-outside-when-inside"] ?? props.hideOutsideWhenInside,
    ),
    position: node.position ?? [0, 0, 0],
    rotation: node.rotationDeg ?? [0, 0, 0],
    scaling: node.scale ?? [1, 1, 1],
    offset: asVec3(
      node.kind === "water" &&
        (props.waterKind === "lake" || props.waterKind === "pool") &&
        props.centerMode !== "self" &&
        props.centerMode !== "world"
        ? (node.position ?? props.offset)
        : (props.offset ?? node.position),
      node.kind === "water" && (props.waterKind === "lake" || props.waterKind === "pool")
        ? [0, 1, 0]
        : [0, 0, 0],
    ),
    "independent-origin-enable": Boolean(node.independentOrigin?.enabled),
    "origin-current": asNum(props.originPresetIndex ?? props["origin-current"], 0),
    "independent-origin-point": [
      node.independentOrigin?.lon ?? 120,
      node.independentOrigin?.lat ?? 30.28,
      node.independentOrigin?.alt ?? 0,
    ],
    "camera-distance-check": Boolean(node.distanceCheck?.enabled),
    "distance-near": node.distanceCheck?.nearM ?? 10,
    "distance-far": node.distanceCheck?.farM ?? 50,
    "display-distance-range": [
      node.distanceCheck?.nearM ?? 10,
      node.distanceCheck?.farM ?? 50,
    ],
    "check-camera": node.distanceCheck?.cameraId || "__main__",
    "check-target": props["check-target"] ?? node.distanceCheck?.cameraId ?? "camera",
    panel: Boolean(node.popup?.enabled),
    markPanel: Boolean(node.popup?.enabled),
    "panel-enable": Boolean(node.popup?.enabled),
    "panel-uid": node.popup?.panelUid ?? "",
    "mark-panel-uid": node.popup?.panelUid ?? "",
    "mark-panel-preview": Boolean(props["mark-panel-preview"] ?? props.markPanelPreview),
    "panel-way":
      node.popup?.mode === "2dFixed"
        ? "2D_static"
        : node.popup?.mode === "2dFollow"
          ? "2D"
          : "3D",
    "mark-panel-way":
      node.popup?.mode === "2dFixed"
        ? "2D_static"
        : node.popup?.mode === "2dFollow"
          ? "2D"
          : "3D",
    "panel-size-3D": node.popup?.size ?? [280, 160],
    "mark-panel-size": node.popup?.size ?? [240, 140],
    "panel-offset-3D": node.popup?.offset ?? [0, 1.5, 0],
    "mark-panel-offset": node.popup?.offset ?? [0, 10, 0],
    "panel-face-mode":
      node.popup?.faceMode === "always"
        ? "all"
        : node.popup?.faceMode === "none"
          ? "normal"
          : "y",
    "panel-show-mode":
      node.popup?.showMode === "hover"
        ? "hover-show"
        : node.popup?.showMode === "all"
          ? "all-show"
          : node.popup?.showMode === "carousel"
            ? "carousel"
            : "click",
    model: props.gltfUrl ?? props.modelUrl ?? "",
    "source-model-url": props["source-model-url"] ?? props.sourceModelUrl ?? props.modelUrl ?? "",
    "thinInstance-matrices-json": props["thinInstance-matrices-json"] ?? props.matricesJsonUrl ?? "",
    "lod-distance": props["lod-distance"] ?? props.lodDistance ?? 500,
    "exclude-from-shallow-water": Boolean(
      props["exclude-from-shallow-water"] ?? props.skipShallowWater,
    ),
    "receive-ao-area": Boolean(
      props["receive-ao-area"] ?? props.receiveAoRegion ?? props.receiveAoArea ?? true,
    ),
    "receive-video-fusion": Boolean(
      props["receive-video-fusion"] ?? props.receiveVideoFusion ?? true,
    ),
    clip: Boolean(props.clip ?? props.clippingEnabled ?? Boolean(props.clippingTargetId)),
    "affect-targets":
      node.kind === "videoFusion"
        ? Array.isArray(props.targetNodeIds)
          ? props.targetNodeIds.map((id) => String(id).trim()).filter(Boolean).join(", ")
          : (asStr(props["affect-targets"] ?? props.targetId) ?? "")
        : (asStr(props.clippingTargetId ?? props["affect-targets"]) ?? ""),
    "auto-select-way": markerAutoSelect,
    "carousel-duration": Math.max(
      0.25,
      asNum(props.carouselIntervalSec ?? props["carousel-duration"] ?? props["mark-panel-carousel-time"], 5),
    ),
    "carousel-loop": Boolean(props.carouselLoop ?? props["carousel-loop"] ?? true),
    "carousel-display": Boolean(
      props.carouselDisplay ?? props["carousel-display"] ?? markerAutoSelect === "carousel",
    ),
    "distance-enable": Boolean(
      props.distanceEnable ?? props["distance-enable"] ?? markerAutoSelect === "distance",
    ),
    distance: Math.max(0.5, asNum(props.autoSelectDistanceM ?? props.distance, 40)),
    "hide-others-when-select": Boolean(
      props.hideUnselectedOnSelect ?? props["hide-others-when-select"] ?? false,
    ),
    "coexist-active": Boolean(props.simultaneousSelect ?? props["coexist-active"] ?? false),
    "cancel-click-enable": Boolean(props.clickToDeselect ?? props["cancel-click-enable"] ?? true),
    "position-tween": Boolean(props.positionTween ?? props["position-tween"] ?? true),
    "disable-click": Boolean(
      props.disableClick ?? props["disable-click"] ?? node.selectable === false,
    ),
    "mark-lod-check": markerLodCheck,
    "mark-display-diatance-range": markerDisplayRange,
    "polygon-points": formatPolygonPointsText(props.polygonPoints ?? props["polygon-points"]),
    "box-size": Array.isArray(props["box-size"])
      ? props["box-size"]
      : [
          asNum(props.width, node.scale?.[0] ?? 1),
          asNum(props.height, node.scale?.[1] ?? 1),
          asNum(props.depth, node.scale?.[2] ?? 1),
        ],
    "ground-size": Array.isArray(props["ground-size"])
      ? props["ground-size"]
      : node.kind === "water"
        ? [asNum(props.sizeX, 1000), asNum(props.sizeZ, 1000)]
        : [asNum(props.width, 1000), asNum(props.depth, 1000)],
    "ground-subdivisions": props["ground-subdivisions"] ?? props.subdivisions ?? 100,
    "curve-polygon": Boolean(props["curve-polygon"] ?? props.useCurve),
    waveType: props.waveType ?? props.waveKind ?? props["wave-kind"] ?? "gerstner",
    waterKind: props.waterKind ?? "ocean",
    hasSurfaceWaterMaterial: Boolean(
      node.kind === "water" && (Boolean(node.materialId) || props.isLibraryModel === true),
    ),
    "width-scale": props["width-scale"] ?? props.widthRatio ?? 1,
    smooth: props.smooth ?? props.smoothness ?? 0.5,
    close: Boolean(props.close ?? props.closed),
    "custom-SSR-depth": Boolean(props["custom-SSR-depth"]),
    ssrThickness: props.ssrThickness ?? 10,
    "cloud-density": props.cloudDensity ?? props["cloud-density"] ?? 1,
    "cloud-scale": props.cloudScale ?? props["cloud-scale"] ?? 3,
    "cloud-speed": props.cloudSpeed ?? props["cloud-speed"] ?? 0.5,
    "cloud-color": props.cloudColor ?? props["cloud-color"] ?? "#8FBBFF66",
    "density-map": props.densityMapUrl ?? props["density-map"] ?? "",
    "light-gizmo-scaling": asNum(props["light-gizmo-scaling"] ?? props.auxScale ?? props.gizmoScale, 1),
    "affected-area": Boolean(props["affected-area"] ?? props.showInfluenceArea ?? props["show-influence-area"]),
    intensity: props.intensity ?? (node.kind === "spotLight" || node.kind === "pointLight" ? 1 : 10),
    tyndallIntensity:
      props.tyndallIntensity ?? props["tyndall-intensity"] ?? (props.volumetricGodRay ? 1 : 0),
    diffuseColor: props.color ?? props.diffuseColor ?? "#ffffff",
    range: props.rangeM ?? props.range ?? (node.kind === "spotLight" || node.kind === "pointLight" ? 10 : 30),
    "origin-radius": props.lightRadius ?? props["origin-radius"] ?? 1,
    "target-radius": props.coneRadius ?? props["target-radius"] ?? 5,
    "volumetric-god-ray": Boolean(props.volumetricGodRay ?? props["volumetric-god-ray"]),
    "sync-rotation":
      props.syncRotation !== undefined
        ? Boolean(props.syncRotation)
        : props["sync-rotation"] !== undefined
          ? Boolean(props["sync-rotation"])
          : true,
    "foam-width": props["foam-width"] ?? props.foamWidth ?? 1,
    "flow-dir": props["flow-dir"] ?? props.flowDir ?? [1, 0],
    "wave-kind": props["wave-kind"] ?? props.waveKind ?? props.waveType ?? "gerstner",
    "water-size": Array.isArray(props["water-size"])
      ? props["water-size"]
      : [asNum(props.sizeX, 50), asNum(props.sizeZ, 50)],
    "sim-width": props["sim-width"] ?? props.simWidth ?? props.width ?? 64,
    "simulation-range-width":
      props["simulation-range-width"] ?? props.simWidth ?? props.width ?? 64,
    "sim-length": props["sim-length"] ?? props.simLength ?? props.length ?? 64,
    "simulation-range-height":
      props["simulation-range-height"] ?? props.simLength ?? props.length ?? 64,
    "simulation-precision": props["simulation-precision"] ?? props.precision ?? 1,
    "update-speed": props["update-speed"] ?? props.updateSpeed ?? props.speed ?? (node.kind === "particleSystem" ? 0.01 : 5),
    "update-times-per-frame":
      props["update-times-per-frame"] ?? props.updateSpeed ?? props.speed ?? 5,
    "shallow-water-alpha-index":
      props["shallow-water-alpha-index"] ?? props.alphaIndex ?? Number.MAX_VALUE,
    "heatmap-enabled": Boolean(props["heatmap-enabled"] ?? props.heatmapEnabled),
    "heatmap-max-speed": props["heatmap-max-speed"] ?? props.heatmapMaxSpeed ?? 1,
    "heatmap-start-color": props["heatmap-start-color"] ?? props.heatmapStartColor ?? "#0000ff",
    "heatmap-end-color": props["heatmap-end-color"] ?? props.heatmapEndColor ?? "#ff0000",
    running: props.running ?? true,
    "foam-enabled": props["foam-enabled"] ?? props.foamEnabled ?? true,
    "enable-foam": props["enable-foam"] ?? props.foamEnabled ?? true,
    "refraction-color": props["refraction-color"] ?? props.refractionColor ?? "#008099",
    "scatter-color": props["scatter-color"] ?? props.scatterColor ?? "#338c8c",
    "max-transparent-depth":
      props["max-transparent-depth"] ?? props.maxTransparentDepth ?? 15,
    "water-produce-range-size": props["water-produce-range-size"] ?? [10, 10],
    "water-producer-ignore-y": Boolean(props["water-producer-ignore-y"]),
    "water-producer-rise-height": props["water-producer-rise-height"] ?? 0.01,
    "flow-rate": props["flow-rate"] ?? props.flowRate ?? 5,
    "heightmap-update-frequency": props["heightmap-update-frequency"] ?? 0.4,
    "gis-capture": props["gis-capture"] ?? "",
    "water-mask-texture": props["water-mask-texture"] ?? "",
    "water-capture-mesh": props["water-capture-mesh"] ?? "",
    "mix-terrain-texture": props["mix-terrain-texture"] ?? "",
    "allow-unhighlight-on-pick": props["allow-unhighlight-on-pick"] ?? true,
    "vertex-color": props["vertex-color"] ?? "#ffffff",
    "panel-rotation-3D": props["panel-rotation-3D"] ?? [0, 0, 0],
    "panel-use-ancestor-rotation": Boolean(props["panel-use-ancestor-rotation"]),
    "texture-size": String(props["texture-size"] ?? props.textureSize ?? "1024"),
    ...(node.kind === "terrain"
      ? {
          width: asNum(props.width, 1000),
          height: asNum(props.height ?? props.depth, 1000),
          subdivisions: asNum(props.subdivisions, 100),
          heightmapMaxHeight: asNum(props.heightmapMaxHeight ?? props.heightScale ?? props.maxHeight, 100),
          "terrain-json-path": props["terrain-json-path"] ?? "",
        }
      : {}),
    "target-id": props["target-id"] ?? props.targetNodeId ?? props.target ?? node.parentId ?? "",
    waypoints: Array.isArray(props.waypoints) ? props.waypoints : [],
    "trail-kind": props["trail-kind"] ?? props.trailKind ?? "pipe",
    "trail-size": props["trail-size"] ?? props.trailSize ?? 0.5,
    "passed-texture": props["passed-texture"] ?? props.passedTextureUrl ?? "",
    "unpassed-texture": props["unpassed-texture"] ?? props.unpassedTextureUrl ?? "",
    "play-animation": props["play-animation"] ?? props.playAnimation ?? props.playing ?? true,
    "animation-loop": props["animation-loop"] ?? props.animationLoop ?? props.loopAnim ?? true,
    "animation-speed": props["animation-speed"] ?? props.animationSpeed ?? props.speed ?? 1,
    "animation-subframes": Boolean(
      props["animation-subframes"] ?? props.animationSubframes ?? props.subframes ?? true,
    ),
    "animation-count-frame":
      props["animation-count-frame"] ?? props.animationCountFrame ?? props.countFrame ?? props.fps ?? 30,
    "animation-from":
      props["animation-from"] ?? props.animationFrom ?? props.from ?? props.startFrame ?? 0,
    "animation-to":
      props["animation-to"] ?? props.animationTo ?? props.to ?? props.endFrame ?? 0,
    "start-frame": props["start-frame"] ?? props.startFrame ?? 0,
    "end-frame": props["end-frame"] ?? props.endFrame ?? 100,
    "target-building": props["target-building"] ?? props.targetBuildingId ?? props.target ?? "",
    "initial-expand": Boolean(props["initial-expand"] ?? props.initialExpand),
    "expand-speed": props["expand-speed"] ?? props.expandSpeed ?? 5,
    "collapse-speed": props["collapse-speed"] ?? props.collapseSpeed ?? 5,
    "expand-distance": props["expand-distance"] ?? props.expandDistance ?? 2,
    "select-mode": props["select-mode"] ?? props.selectMode ?? "verticalLift",
    "select-speed": props["select-speed"] ?? props.selectSpeed ?? 5,
    "reset-speed": props["reset-speed"] ?? props.resetSpeed ?? 5,
    "select-distance": props["select-distance"] ?? props.selectDistance ?? 5,
    "easing-kind": props["easing-kind"] ?? props.easing ?? "expOut",
    "target-group": props["target-group"] ?? props.targetGroupId ?? props.target ?? "",
    "explode-speed": props["explode-speed"] ?? props.explodeSpeed ?? 5,
    "gather-speed": props["gather-speed"] ?? props.gatherSpeed ?? 5,
    "distance-factor": props["distance-factor"] ?? props.distanceFactor ?? 1,
    "fence-height": props["fence-height"] ?? props.height ?? 4,
    "straight-fence": Boolean(props["straight-fence"] ?? props.straight),
    "fence-y": props["fence-y"] ?? props.yOffset ?? 0,
    fenceTube: Boolean(props.fenceTube ?? props.hasPipe),
    "tube-size": props["tube-size"] ?? props.pipeRadius ?? 0.15,
    curvature: props.curvature ?? props["flyline-curvature"] ?? 0.35,
    "brush-radius": props["brush-radius"] ?? props.brushRadius ?? 5,
    "lod-radius": lodScalar,
    "exceed-culled": Boolean(props["exceed-culled"] ?? props.exceedCulled),
    "tree-sway-frequency": props["tree-sway-frequency"] ?? props.swayFrequency ?? 1,
    "tree-standalone-wind-control": Boolean(
      props["tree-standalone-wind-control"] ?? props.standaloneWind,
    ),
    "tree-wind-speed": props["tree-wind-speed"] ?? props.windSpeed ?? 25,
    "tree-wind-direction": props["tree-wind-direction"] ?? props.windDirection ?? 0,
    "independent-lighting": Boolean(props["independent-lighting"] ?? props.independentLighting),
    "skip-levels": props["skip-levels"] ?? props.skipLevels ?? true,
    "terrain-url": props["terrain-url"] ?? props.url ?? "",
    "tileset-url": props["tileset-url"] ?? props.url ?? "",
    // GIS Imagery
    provider: props.provider ?? "urlTemplate",
    urlTemplate: props.urlTemplate ?? props.url ?? props.imageAddress ?? "",
    projection: props.projection ?? "webMercator",
    maxLod: props.maxLod ?? props.maxZoom ?? 18,
    brightness: props.brightness ?? 1,
    contrast: props.contrast ?? 1,
    saturation: props.saturation ?? 1,
    hue: props.hue ?? 0,
    wmtsLayer: props.wmtsLayer ?? "",
    wmtsStyle: props.wmtsStyle ?? "default",
    wmtsTileMatrixSet: props.wmtsTileMatrixSet ?? "w",
    westDeg: props.westDeg ?? -180,
    southDeg: props.southDeg ?? -85,
    eastDeg: props.eastDeg ?? 180,
    northDeg: props.northDeg ?? 85,
    // Heatmap
    "render-mode":
      props.mode === "bar3d" || props["render-mode"] === "bar" ? "bar" : "heatmap",
    "heatmap-max-height": props["heatmap-max-height"] ?? props.maxHeight ?? 10,
    "heatmap-bar-max-height": props["heatmap-bar-max-height"] ?? props.maxHeight ?? 10,
    "heatmap-circle-size": props["heatmap-circle-size"] ?? props.radius ?? 10,
    "heatmap-level": props["heatmap-level"] ?? props.intensity ?? 1,
    "heatmap-divisions": props["heatmap-divisions"] ?? props.precision ?? 24,
    "heatmap-scale": props["heatmap-scale"] ?? props.precision ?? 1,
    "heatmap-wireframe": Boolean(props["heatmap-wireframe"] ?? props.wireframe),
    "max-value-multiplier": props["max-value-multiplier"] ?? props.maxThreshold ?? 100,
    // Particle System
    "use-gpu": props["use-gpu"] ?? props.useGpu ?? true,
    capacity: props.capacity ?? 1000,
    "emitter-type": mapEmitterShapeToSchema(props["emitter-type"] ?? props.emitterShape),
    "enable-fluid-renderer": Boolean(props["enable-fluid-renderer"] ?? props.fluidRender),
    "emit-rate": props["emit-rate"] ?? props.emitRate ?? 50,
    "particle-texture": props["particle-texture"] ?? props.textureUrl ?? "",
    "min-emit-power": props["min-emit-power"] ?? props.minPower ?? 1,
    "max-emit-power": props["max-emit-power"] ?? props.maxPower ?? 3,
    "min-size": props["min-size"] ?? props.minSize ?? 0.1,
    "max-size": props["max-size"] ?? props.maxSize ?? 0.5,
    "min-life-time": props["min-life-time"] ?? props.minLife ?? 0.5,
    "max-life-time": props["max-life-time"] ?? props.maxLife ?? 2,
    color1: props.color1 ?? props.colorStart ?? "#ffab40",
    color2: props.color2 ?? props.colorEnd ?? "#ff3d00",
    // Video Fusion
    "fusion-kind": props["fusion-kind"] ?? props.kind ?? "projection",
    "video-url": props["video-url"] ?? props.videoUrl ?? "",
    "video-size": Array.isArray(props["video-size"])
      ? props["video-size"]
      : Array.isArray(props.size)
        ? props.size
        : [16, 9],
    "depth-bias": props["depth-bias"] ?? props.depthBias ?? 0.001,
    "alpha-map": props["alpha-map"] ?? props.alphaMapUrl ?? "",
    // Physics Simulation
    "enable-physics": node.physics
      ? Boolean(node.physics.enabled)
      : Boolean(props.enablePhysics ?? props["enable-physics"]),
    dynamic:
      node.physics?.dynamic !== undefined ? Boolean(node.physics.dynamic) : Boolean(props.dynamic ?? true),
    "disable-sync":
      node.physics?.disableSync !== undefined
        ? Boolean(node.physics.disableSync)
        : Boolean(props.disableSync ?? props["disable-sync"] ?? true),
    mass: node.physics?.mass ?? asNum(props.mass, 0),
    shape: node.physics?.shape ?? asStr(props.physicsShape) ?? "box",
  }
}

export function applyNodeSchemaOptionPatch(
  node: TwinSceneNode,
  key: string,
  value: unknown,
): TwinSceneNode {
  const next: TwinSceneNode = {
    ...node,
    props: { ...node.props, [key]: value },
    independentOrigin: node.independentOrigin ? { ...node.independentOrigin } : undefined,
    distanceCheck: node.distanceCheck ? { ...node.distanceCheck } : undefined,
    popup: node.popup ? { ...node.popup } : undefined,
  }

  switch (key) {
    case "enable": {
      const enabled = Boolean(value)
      if (
        node.kind === "panorama" ||
        node.kind === "spotLight" ||
        node.kind === "pointLight" ||
        isLightsFolderNode(node)
      ) {
        next.props!.enable = enabled
        next.props!.enabled = enabled
        break
      }
      next.visible = enabled
      if (node.kind === "gisImagery" || node.kind === "gisTerrain") {
        next.props!.enable = enabled
        next.props!.enabled = enabled
      }
      break
    }
    case "light-gizmo-scaling": {
      const s = Math.max(0.05, Math.min(50, asNum(value, 1)))
      next.props!["light-gizmo-scaling"] = s
      next.props!.auxScale = s
      next.props!.gizmoScale = s
      break
    }
    case "affected-area": {
      const show = Boolean(value)
      next.props!["affected-area"] = show
      next.props!.showInfluenceArea = show
      next.props!["show-influence-area"] = show
      break
    }
    case "visible":
      next.visible = Boolean(value)
      break
    case "show-at-night":
      next.nightOnly = Boolean(value)
      if (node.kind === "spotLight" || node.kind === "pointLight") {
        next.props!.nightOnly = Boolean(value)
        next.props!["show-at-night"] = Boolean(value)
      }
      break
    case "sync-rotation":
      next.props!["sync-rotation"] = Boolean(value)
      next.props!.syncRotation = Boolean(value)
      next.props!.followPathRotation = Boolean(value)
      break
    case "pickable":
    case "is-pickable":
      next.selectable = Boolean(value)
      break
    case "highlight-on-pick":
      next.highlightOnPick = Boolean(value)
      break
    case "highlight-color":
      next.highlightColor = asStr(value)
      break
    case "castShadows":
      next.castShadows = Boolean(value)
      break
    case "receiveShadows":
      next.receiveShadows = Boolean(value)
      break
    case "opacity": {
      const isSurfacePct =
        node.kind === "water" ||
        node.kind === "terrain" ||
        node.kind === "materialBrush" ||
        (node.kind === "primitive" &&
          (node.props?.shape === "ground" || node.props?.shape === "plane"))
      const rawNum = asNum(value, isSurfacePct ? 100 : 1)
      const unitVal = isSurfacePct ? (rawNum > 1 ? rawNum / 100 : rawNum) : rawNum
      const clamped = Math.max(0, Math.min(1, unitVal))
      next.opacity = clamped
      next.props!.opacity = clamped
      break
    }
    case "clip":
    case "clippingEnabled": {
      const enabled = Boolean(value)
      next.props!.clip = enabled
      next.props!.clippingEnabled = enabled
      if (!enabled) {
        next.props!.clippingTargetId = ""
      } else {
        const savedTarget = asStr(next.props!["affect-targets"]) ?? ""
        if (savedTarget) next.props!.clippingTargetId = savedTarget
      }
      break
    }
    case "affect-targets": {
      if (node.kind === "videoFusion") {
        const targetIds = Array.isArray(value)
          ? value.map((v) => String(v).trim()).filter(Boolean)
          : typeof value === "string"
            ? value
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean)
            : []
        next.props!.targetNodeIds = targetIds
        next.props!["affect-targets"] = targetIds.join(", ")
      } else {
        const targetIdVal = typeof value === "string" ? value.trim() : ""
        next.props!["affect-targets"] = targetIdVal
        if (next.props!.clip !== false) {
          next.props!.clippingTargetId = targetIdVal
          if (targetIdVal) {
            next.props!.clip = true
            next.props!.clippingEnabled = true
          }
        }
      }
      break
    }
    case "collision":
      next.collision = Boolean(value)
      break
    case "camera-frustum-check": {
      const enabled = isFrustumTriggerAllowedForNode(node) ? Boolean(value) : false
      next.frustumCheck = enabled
      next.props!["camera-frustum-check"] = enabled
      break
    }
    case "check-frustum-camera": {
      const camId = asStr(value) ?? "__main__"
      next.props!["check-frustum-camera"] = camId
      next.props!.checkFrustumCamera = camId
      break
    }
    case "always-select-as-active-mesh":
    case "always-render": {
      const alwaysActive = Boolean(value)
      next.props!["always-select-as-active-mesh"] = alwaysActive
      next.props!.alwaysSelectAsActiveMesh = alwaysActive
      next.props!["always-render"] = alwaysActive
      next.props!.alwaysRender = alwaysActive
      next.props!.disableFrustumCulling = alwaysActive
      break
    }
    case "camera-enter-check": {
      const enabled = Boolean(value)
      const hideInside = Boolean(
        next.props!["hide-inside-when-outside"] ?? next.props!.hideInsideWhenOutside ?? false,
      )
      const hideOutside = Boolean(
        next.props!["hide-outside-when-inside"] ?? next.props!.hideOutsideWhenInside ?? false,
      )
      next.props!["camera-enter-check"] = enabled
      next.props!.cameraEnterCheck = enabled
      next.props!.room = enabled
      next.props!["room-inside-culling"] = hideInside
      next.props!["room-outside-culling"] = hideOutside
      next.props!["room-sky-culling"] = false
      next.props!["room-foliage-culling"] = false
      break
    }
    case "room": {
      const enabled = Boolean(value)
      next.props!["camera-enter-check"] = enabled
      next.props!.cameraEnterCheck = enabled
      next.props!.room = enabled
      break
    }
    case "hide-inside-when-outside": {
      const hideInside = Boolean(value)
      next.props!["hide-inside-when-outside"] = hideInside
      next.props!.hideInsideWhenOutside = hideInside
      next.props!["room-inside-culling"] = hideInside
      break
    }
    case "hide-outside-when-inside": {
      const hideOutside = Boolean(value)
      next.props!["hide-outside-when-inside"] = hideOutside
      next.props!.hideOutsideWhenInside = hideOutside
      next.props!["room-outside-culling"] = hideOutside
      break
    }
    case "position":
      next.position = asVec3(value, [0, 0, 0])
      break
    case "rotation":
      next.rotationDeg = asVec3(value, [0, 0, 0])
      break
    case "scaling":
      next.scale = asVec3(value, [1, 1, 1])
      break
    case "offset": {
      const nextOffset = asVec3(value, [0, 0, 0])
      const prevOffset = asVec3(
        next.props!.offset ?? next.position,
        next.kind === "water" &&
          (next.props!.waterKind === "lake" || next.props!.waterKind === "pool")
          ? [0, 1, 0]
          : [0, 0, 0],
      )
      next.props!.offset = nextOffset
      const isOffsetTransformWater =
        next.kind === "water" &&
        (next.props!.waterKind === "lake" || next.props!.waterKind === "pool")
      if (isOffsetTransformWater) {
        const cm = next.props!.centerMode
        const dx = nextOffset[0] - prevOffset[0]
        const dy = nextOffset[1] - prevOffset[1]
        const dz = nextOffset[2] - prevOffset[2]
        if (cm === "self") {
          const curPos = next.position ?? [0, 0, 0]
          next.position = [
            Number((curPos[0] + dx).toFixed(4)),
            Number((curPos[1] + dy).toFixed(4)),
            Number((curPos[2] + dz).toFixed(4)),
          ]
        } else if (cm === "world" && Array.isArray(next.props!.points)) {
          next.props!.points = (next.props!.points as TwinVector3[]).map((pt) => [
            Number(((Number(pt[0]) || 0) + dx).toFixed(4)),
            Number(((Number(pt[1]) || 0) + dy).toFixed(4)),
            Number(((Number(pt[2]) || 0) + dz).toFixed(4)),
          ])
        } else {
          next.position = [...nextOffset]
        }
      }
      break
    }
    case "independent-origin-enable":
      next.independentOrigin = {
        ...next.independentOrigin,
        enabled: Boolean(value),
      }
      break
    case "origin-current": {
      const idx = Math.max(0, Math.round(asNum(value, 0)))
      next.props!.originPresetIndex = idx
      break
    }
    case "independent-origin-point": {
      const [lon, lat, alt] = asVec3(value, [120, 30.28, 0])
      next.independentOrigin = {
        ...next.independentOrigin,
        enabled: next.independentOrigin?.enabled ?? true,
        lon,
        lat,
        alt,
      }
      break
    }
    case "camera-distance-check": {
      const enabled = Boolean(value)
      next.distanceCheck = {
        ...next.distanceCheck,
        enabled,
        ...(enabled
          ? {
              nearM: next.distanceCheck?.nearM ?? 10,
              farM: next.distanceCheck?.farM ?? 50,
              cameraId: next.distanceCheck?.cameraId || "__main__",
            }
          : {}),
      }
      break
    }
    case "distance-near":
      next.distanceCheck = {
        ...next.distanceCheck,
        enabled: next.distanceCheck?.enabled ?? true,
        nearM: asNum(value, 10),
      }
      break
    case "distance-far":
      next.distanceCheck = {
        ...next.distanceCheck,
        enabled: next.distanceCheck?.enabled ?? true,
        farM: asNum(value, 50),
      }
      break
    case "display-distance-range": {
      const [nearM, farM] = asVec2(value, [10, 50])
      next.distanceCheck = {
        ...next.distanceCheck,
        enabled: next.distanceCheck?.enabled ?? true,
        nearM,
        farM,
      }
      break
    }
    case "check-camera":
      next.distanceCheck = {
        ...next.distanceCheck,
        cameraId: asStr(value),
      }
      break
    case "panel":
    case "markPanel":
    case "panel-enable":
      next.popup = { ...next.popup, enabled: Boolean(value) }
      break
    case "panel-uid":
    case "mark-panel-uid":
      next.popup = { ...next.popup, enabled: next.popup?.enabled ?? true, panelUid: asStr(value) }
      break
    case "panel-way":
    case "mark-panel-way":
      next.popup = {
        ...next.popup,
        mode: value === "2D_static" ? "2dFixed" : value === "2D" ? "2dFollow" : "3dFollow",
      }
      break
    case "panel-size-3D":
    case "mark-panel-size-3D":
    case "mark-panel-size":
      next.popup = { ...next.popup, size: asVec2(value, [240, 140]) }
      break
    case "panel-offset-3D":
    case "mark-panel-offset":
      next.popup = { ...next.popup, offset: asVec3(value, [0, 1.5, 0]) }
      break
    case "panel-face-mode":
    case "mark-panel-face-mode":
      next.popup = {
        ...next.popup,
        faceMode: value === "all" ? "always" : value === "normal" ? "none" : "verticalOnly",
      }
      break
    case "panel-show-mode":
    case "mark-panel-show-mode":
      next.popup = {
        ...next.popup,
        showMode:
          value === "hover-show"
            ? "hover"
            : value === "all-show"
              ? "all"
              : value === "carousel"
                ? "carousel"
                : "click",
      }
      break
    case "model":
      if (typeof value === "string") {
        next.props!.gltfUrl = value
        next.props!.modelUrl = value
      }
      break
    case "cloud-density":
      next.props!.cloudDensity = asNum(value, 1)
      break
    case "cloud-scale":
      next.props!.cloudScale = asNum(value, 3)
      break
    case "cloud-speed":
      next.props!.cloudSpeed = asNum(value, 0.5)
      break
    case "cloud-color":
      next.props!.cloudColor = asStr(value) ?? "#8FBBFF66"
      break
    case "density-map":
      next.props!.densityMapUrl = typeof value === "string" ? value : ""
      break
    case "intensity":
      next.props!.intensity = asNum(value, 1)
      break
    case "tyndallIntensity": {
      const v = Math.max(0, asNum(value, 0))
      next.props!.tyndallIntensity = v
      next.props!["tyndall-intensity"] = v
      next.props!.volumetricGodRay = v > 0
      break
    }
    case "diffuseColor": {
      const col = asStr(value) ?? "#ffffff"
      next.props!.color = col
      next.props!.diffuseColor = col
      break
    }
    case "range": {
      const r = asNum(value, 10)
      next.props!.rangeM = r
      next.props!.range = r
      break
    }
    case "origin-radius": {
      const r = Math.max(0.05, asNum(value, 1))
      next.props!.lightRadius = r
      next.props!["origin-radius"] = r
      break
    }
    case "target-radius": {
      const r = Math.max(0.1, asNum(value, 5))
      next.props!.coneRadius = r
      next.props!["target-radius"] = r
      break
    }
    case "volumetric-god-ray":
      next.props!.volumetricGodRay = Boolean(value)
      break
    case "box-size": {
      const [w, h, d] = asVec3(value, [1, 1, 1])
      next.props!.width = w
      next.props!.height = h
      next.props!.depth = d
      break
    }
    case "ground-size": {
      const [w, d] = asVec2(value, [1000, 1000])
      const prevGs = asOptVec2(node.props?.["ground-size"])
      const prevW = typeof node.props?.width === "number" ? node.props.width : undefined
      const prevD = typeof node.props?.depth === "number" ? node.props.depth : undefined
      const ratioW =
        prevGs && prevW !== undefined && prevGs[0] > 1e-4 && Math.abs(prevW - prevGs[0]) > 1e-3
          ? prevW / prevGs[0]
          : 1
      const ratioD =
        prevGs && prevD !== undefined && prevGs[1] > 1e-4 && Math.abs(prevD - prevGs[1]) > 1e-3
          ? prevD / prevGs[1]
          : 1
      next.props!["ground-size"] = [w, d]
      next.props!.width = Number((w * ratioW).toFixed(4))
      next.props!.depth = Number((d * ratioD).toFixed(4))
      if (node.kind === "water") {
        next.props!.sizeX = w
        next.props!.sizeZ = d
      }
      break
    }
    case "ground-subdivisions": {
      const sub = Math.max(1, Math.trunc(asNum(value, 100)))
      next.props!["ground-subdivisions"] = sub
      next.props!.subdivisions = sub
      break
    }
    case "exclude-from-shallow-water":
      next.props!.skipShallowWater = Boolean(value)
      break
    case "receive-ao-area":
      next.props!.receiveAoRegion = Boolean(value)
      break
    case "receive-video-fusion":
      next.props!.receiveVideoFusion = Boolean(value)
      break
    case "source-model-url": {
      const url = typeof value === "string" ? value : ""
      next.props!.sourceModelUrl = url
      next.props!.modelUrl = url
      break
    }
    case "thinInstance-matrices-json":
      next.props!.matricesJsonUrl = typeof value === "string" ? value : ""
      break
    case "lod-distance":
    case "lod-radius": {
      const dist = asNum(value, 200)
      next.props!.lodDistance = dist
      next.props![key] = dist
      if (node.kind === "vegetationBrush") {
        next.props!.cullDistance = dist
      }
      break
    }
    case "exceed-culled":
      next.props!.exceedCulled = Boolean(value)
      break
    case "tree-sway-frequency":
      next.props!.swayFrequency = asNum(value, 1)
      break
    case "tree-standalone-wind-control":
      next.props!.standaloneWind = Boolean(value)
      break
    case "tree-wind-speed":
      next.props!.windSpeed = asNum(value, 25)
      break
    case "tree-wind-direction":
      next.props!.windDirection = asNum(value, 0)
      break
    case "curve-polygon":
      next.props!.useCurve = Boolean(value)
      next.props!["curve-polygon"] = Boolean(value)
      break
    case "waveType":
    case "wave-kind": {
      const wv =
        value === "fft" ? "fft" : value === "normalMap" ? "normalMap" : "gerstner"
      next.props!.waveKind = wv
      next.props!.waveType = wv
      break
    }
    case "waterKind":
      next.props!.waterKind = asStr(value) ?? "ocean"
      break
    case "width-scale": {
      const r = Math.max(0.05, Math.min(20, asNum(value, 1)))
      next.props!.widthRatio = r
      next.props!["width-scale"] = r
      if (Array.isArray(next.props!.widths) && next.props!.widths.length > 0) {
        const numeric = (next.props!.widths as unknown[]).map((w) => {
          const n = Number(w)
          return Number.isFinite(n) && n > 0 ? n : 10
        })
        const mean = Math.max(0.5, numeric.reduce((acc, w) => acc + w, 0) / numeric.length)
        const scale = (r * 10) / mean
        next.props!.widths = numeric.map((w) =>
          Number(Math.max(0.5, Math.min(200, w * scale)).toFixed(2)),
        )
      }
      break
    }
    case "smooth": {
      const sm = asNum(value, 0.5)
      next.props!.smoothness = sm
      next.props!.smooth = sm
      break
    }
    case "close": {
      const closed = Boolean(value)
      next.props!.closed = closed
      next.props!.close = closed
      break
    }
    case "foam-width":
      next.props!.foamWidth = asNum(value, 1)
      break
    case "flow-dir":
      next.props!.flowDir = asVec2(value, [1, 0])
      break
    case "water-size": {
      const [wx, wz] = asVec2(value, [50, 50])
      next.props!.sizeX = wx
      next.props!.sizeZ = wz
      break
    }
    case "sim-width":
    case "simulation-range-width": {
      const w = asNum(value, 64)
      next.props!.simWidth = w
      next.props!.width = w
      next.props!["simulation-range-width"] = w
      break
    }
    case "sim-length":
    case "simulation-range-height": {
      const l = asNum(value, 64)
      next.props!.simLength = l
      next.props!.length = l
      next.props!["simulation-range-height"] = l
      break
    }
    case "simulation-precision":
    case "precision": {
      const prec = Math.max(0.01, asNum(value, 1))
      next.props!.precision = prec
      next.props!["simulation-precision"] = prec
      break
    }
    case "update-speed":
    case "update-times-per-frame": {
      const spd = asNum(value, node.kind === "particleSystem" ? 0.01 : 5)
      next.props!.updateSpeed = spd
      next.props!.speed = spd
      next.props!["update-times-per-frame"] = spd
      break
    }
    case "shallow-water-alpha-index":
      next.props!.alphaIndex = asNum(value, 0)
      break
    case "heatmap-enabled":
      next.props!.heatmapEnabled = Boolean(value)
      break
    case "heatmap-max-speed":
      next.props!.heatmapMaxSpeed = asNum(value, 1)
      break
    case "heatmap-start-color":
      next.props!.heatmapStartColor = asStr(value) ?? "#0000ff"
      break
    case "heatmap-end-color":
      next.props!.heatmapEndColor = asStr(value) ?? "#ff0000"
      break
    case "running":
      next.props!.running = Boolean(value)
      break
    case "foam-enabled":
    case "enable-foam":
      next.props!.foamEnabled = Boolean(value)
      next.props!["enable-foam"] = Boolean(value)
      break
    case "refraction-color":
      next.props!.refractionColor = asStr(value) ?? "#008099"
      break
    case "scatter-color":
      next.props!.scatterColor = asStr(value) ?? "#338c8c"
      break
    case "max-transparent-depth":
      next.props!.maxTransparentDepth = asNum(value, 15)
      break
    case "texture-size":
      next.props!.textureSize = String(value ?? "1024")
      next.props!["texture-size"] = String(value ?? "1024")
      break
    case "width":
      next.props!.width = asNum(value, 1000)
      break
    case "height":
      next.props!.height = asNum(value, 1000)
      if (node.kind === "terrain") {
        next.props!.depth = asNum(value, 1000)
      }
      break
    case "subdivisions":
      next.props!.subdivisions = Math.max(1, Math.trunc(asNum(value, 100)))
      break
    case "water-produce-range-size":
      next.props!["water-produce-range-size"] = asVec2(value, [10, 10])
      break
    case "water-producer-ignore-y":
      next.props!["water-producer-ignore-y"] = Boolean(value)
      break
    case "water-producer-rise-height":
      next.props!["water-producer-rise-height"] = Math.max(0, asNum(value, 0.01))
      break
    case "flow-rate":
      next.props!["flow-rate"] = asNum(value, 5)
      next.props!.flowRate = asNum(value, 5)
      break
    case "heightmap-update-frequency":
      next.props!["heightmap-update-frequency"] = Math.max(0, asNum(value, 0.4))
      break
    case "gis-capture":
      next.props!["gis-capture"] = typeof value === "string" ? value : ""
      break
    case "heightmapMaxHeight": {
      const mh = Math.max(0.1, asNum(value, 100))
      next.props!.heightmapMaxHeight = mh
      next.props!.heightScale = mh
      next.props!.maxHeight = mh
      next.props!.heightmapScaleOverride = true
      break
    }
    case "terrain-json-path": {
      const jsonPath = typeof value === "string" ? value : ""
      next.props!["terrain-json-path"] = jsonPath
      if (jsonPath.trim()) {
        next.props!.heightmapUrl = ""
      }
      break
    }
    case "water-mask-texture":
      next.props!["water-mask-texture"] = typeof value === "string" ? value : ""
      break
    case "water-capture-mesh":
      next.props!["water-capture-mesh"] = typeof value === "string" ? value : ""
      break
    case "mix-terrain-texture":
      next.props!["mix-terrain-texture"] = typeof value === "string" ? value : ""
      break
    case "allow-unhighlight-on-pick":
      next.props!["allow-unhighlight-on-pick"] = Boolean(value)
      break
    case "vertex-color":
      next.props!["vertex-color"] = asStr(value) ?? "#ffffff"
      break
    case "panel-rotation-3D":
      next.props!["panel-rotation-3D"] = asVec3(value, [0, 0, 0])
      break
    case "panel-use-ancestor-rotation":
      next.props!["panel-use-ancestor-rotation"] = Boolean(value)
      break
    case "target-id": {
      const targetIdVal = typeof value === "string" ? value : ""
      next.props!.targetNodeId = targetIdVal
      next.props!["target-id"] = targetIdVal
      if (next.props?.kitPieceType === "animation" || next.props?.kitPieceType === "animation-player") {
        if (targetIdVal) {
          next.parentId = targetIdVal
        } else {
          delete next.parentId
        }
      }
      break
    }
    case "waypoints":
      next.props!.waypoints = Array.isArray(value) ? value : []
      break
    case "trail-kind":
      next.props!.trailKind = value === "plane" ? "plane" : "pipe"
      break
    case "trail-size":
      next.props!.trailSize = asNum(value, 0.5)
      break
    case "passed-texture":
      next.props!.passedTextureUrl = typeof value === "string" ? value : ""
      break
    case "unpassed-texture":
      next.props!.unpassedTextureUrl = typeof value === "string" ? value : ""
      break
    case "play-animation": {
      const playing = Boolean(value)
      next.props!.playing = playing
      next.props!.playAnimation = playing
      next.props!["play-animation"] = playing
      break
    }
    case "animation-loop": {
      const loopAnim = Boolean(value)
      next.props!.loopAnim = loopAnim
      next.props!.animationLoop = loopAnim
      next.props!["animation-loop"] = loopAnim
      break
    }
    case "animation-speed": {
      const speed = asNum(value, 1)
      next.props!.speed = speed
      next.props!.animationSpeed = speed
      next.props!["animation-speed"] = speed
      break
    }
    case "animation-subframes": {
      const subframes = Boolean(value)
      next.props!.subframes = subframes
      next.props!.animationSubframes = subframes
      next.props!["animation-subframes"] = subframes
      break
    }
    case "animation-count-frame": {
      if (node.props?.totalFramesLocked || node.props?.isLibraryModel) {
        return node
      }
      const countFrame = asNum(value, 30)
      next.props!["animation-count-frame"] = countFrame
      next.props!.animationCountFrame = countFrame
      next.props!.countFrame = countFrame
      break
    }
    case "animation-from": {
      const lockedMax =
        next.props!.totalFramesLocked || next.props!.isLibraryModel
          ? asNum(
              next.props!["animation-count-frame"] ??
                next.props!.animationCountFrame ??
                next.props!.countFrame,
              Number.POSITIVE_INFINITY,
            )
          : Number.POSITIVE_INFINITY
      const fromFrame = Math.min(lockedMax, Math.max(0, asNum(value, 0)))
      next.props!["animation-from"] = fromFrame
      next.props!.animationFrom = fromFrame
      next.props!.startFrame = fromFrame
      next.props!.from = fromFrame
      const curTo = asNum(
        next.props!["animation-to"] ??
          next.props!.animationTo ??
          next.props!.to ??
          next.props!.endFrame,
        fromFrame,
      )
      if (curTo < fromFrame) {
        next.props!["animation-to"] = fromFrame
        next.props!.animationTo = fromFrame
        next.props!.endFrame = fromFrame
        next.props!.to = fromFrame
      }
      break
    }
    case "animation-to": {
      const startFrame = asNum(
        next.props!["animation-from"] ??
          next.props!.animationFrom ??
          next.props!.from ??
          next.props!.startFrame,
        0,
      )
      const lockedMax =
        next.props!.totalFramesLocked || next.props!.isLibraryModel
          ? asNum(
              next.props!["animation-count-frame"] ??
                next.props!.animationCountFrame ??
                next.props!.countFrame,
              Number.POSITIVE_INFINITY,
            )
          : Number.POSITIVE_INFINITY
      const toFrame = Math.min(lockedMax, Math.max(startFrame, asNum(value, 0)))
      next.props!["animation-to"] = toFrame
      next.props!.animationTo = toFrame
      next.props!.endFrame = toFrame
      next.props!.to = toFrame
      break
    }
    case "start-frame":
      next.props!.startFrame = asNum(value, 0)
      break
    case "end-frame":
      next.props!.endFrame = asNum(value, 100)
      break
    case "target-building":
      next.props!.targetBuildingId = typeof value === "string" ? value : ""
      break
    case "initial-expand":
      next.props!.initialExpand = Boolean(value)
      break
    case "expand-speed":
      next.props!.expandSpeed = asNum(value, 5)
      break
    case "collapse-speed":
      next.props!.collapseSpeed = asNum(value, 5)
      break
    case "expand-distance":
      next.props!.expandDistance = asNum(value, 2)
      break
    case "select-mode":
      next.props!.selectMode = value === "drawerPull" ? "drawerPull" : "verticalLift"
      break
    case "select-speed":
      next.props!.selectSpeed = asNum(value, 5)
      break
    case "reset-speed":
      next.props!.resetSpeed = asNum(value, 5)
      break
    case "select-distance":
      next.props!.selectDistance = asNum(value, 5)
      break
    case "easing-kind":
      next.props!.easing =
        value === "none" || value === "expIn" || value === "expInOut" ? value : "expOut"
      break
    case "target-group":
      next.props!.targetGroupId = typeof value === "string" ? value : ""
      break
    case "explode-speed":
      next.props!.explodeSpeed = asNum(value, 5)
      break
    case "gather-speed":
      next.props!.gatherSpeed = asNum(value, 5)
      break
    case "distance-factor":
      next.props!.distanceFactor = asNum(value, 1)
      break
    case "fence-height":
      next.props!.height = asNum(value, 4)
      break
    case "straight-fence":
      next.props!.straight = Boolean(value)
      break
    case "fence-y":
      next.props!.yOffset = asNum(value, 0)
      break
    case "fenceTube":
      next.props!.hasPipe = Boolean(value)
      break
    case "tube-size":
      next.props!.pipeRadius = asNum(value, 0.15)
      break
    case "curvature": {
      const curv = asNum(value, 0.35)
      next.props!.curvature = curv
      if (Array.isArray(next.props!.pairs)) {
        next.props!.pairs = next.props!.pairs.map((pair) =>
          pair && typeof pair === "object"
            ? { ...(pair as Record<string, unknown>), curvature: curv }
            : pair,
        )
      }
      break
    }
    case "brush-radius":
      next.props!.brushRadius = asNum(value, 5)
      break
    case "independent-lighting":
      next.props!.independentLighting = Boolean(value)
      break
    case "skip-levels":
      next.props!.skipLevels = Boolean(value)
      break
    case "terrain-url":
    case "tileset-url":
      next.props!.url = typeof value === "string" ? value : ""
      break
    // GIS Imagery & Terrain
    case "serviceMode": {
      const mode = value === "custom" ? "custom" : "test"
      next.props!.serviceMode = mode
      if (node.kind === "gisImagery") {
        const defaultTestUrl = "/kits/whaletwin/assets/gis-base-arcgis-120-30.webp"
        const curUrl =
          typeof next.props!.urlTemplate === "string" ? next.props!.urlTemplate.trim() : ""
        if (mode === "test") {
          if (curUrl && curUrl !== defaultTestUrl) {
            next.props!.customUrlTemplate = curUrl
          }
          next.props!.urlTemplate = defaultTestUrl
          next.props!.url = defaultTestUrl
          next.props!.imageAddress = defaultTestUrl
          if ("image-address" in next.props!) delete next.props!["image-address"]
          if ("baseMapUrl" in next.props!) delete next.props!.baseMapUrl
        } else {
          const savedCustom =
            typeof next.props!.customUrlTemplate === "string"
              ? next.props!.customUrlTemplate.trim()
              : ""
          if (savedCustom && (!curUrl || curUrl === defaultTestUrl)) {
            next.props!.urlTemplate = savedCustom
            const isTileTemplate =
              /\{(?:z|x|y|reverseY|quadkey|bbox|s|TileMatrix|TileCol|TileRow)\}/i.test(savedCustom)
            if (!isTileTemplate) {
              next.props!.url = savedCustom
              next.props!.imageAddress = savedCustom
            } else {
              if ("url" in next.props!) delete next.props!.url
              if ("imageAddress" in next.props!) delete next.props!.imageAddress
            }
          }
        }
      }
      break
    }
    case "level0TilesX":
    case "level0TilesY":
      next.props![key] = Math.max(1, Math.min(16, Math.trunc(asNum(value, 1))))
      break
    case "requestVertexNormals":
    case "requestWaterMask":
      next.props![key] = Boolean(value)
      break
    case "exaggeration":
      next.props!.exaggeration = Math.max(0.05, Math.min(50, asNum(value, 1)))
      break
    case "provider":
      next.props!.provider = asStr(value) ?? "urlTemplate"
      break
    case "urlTemplate":
    case "url-template":
    case "url":
    case "imageAddress":
    case "image-address": {
      const url = typeof value === "string" ? value : ""
      next.props!.urlTemplate = url
      if (node.kind === "gisTerrain") {
        next.props!["url-template"] = url
        next.props!.url = url
        break
      }
      const isTileTemplate =
        /\{(?:z|x|y|reverseY|quadkey|bbox|s|TileMatrix|TileCol|TileRow)\}/i.test(url)
      if (!isTileTemplate) {
        next.props!.url = url
        next.props!.imageAddress = url
      } else {
        if ("url" in next.props!) delete next.props!.url
        if ("imageAddress" in next.props!) delete next.props!.imageAddress
      }
      if ("image-address" in next.props!) delete next.props!["image-address"]
      if ("baseMapUrl" in next.props!) delete next.props!.baseMapUrl
      break
    }
    case "flattenPolygons": {
      const enabled = Boolean(value)
      next.props!.flattenPolygons = enabled
      if (!enabled && Array.isArray(next.props!.flattenZones)) {
        next.props!.flattenZones = (next.props!.flattenZones as Array<{ id?: string }>).filter(
          (z) => z?.id !== "auto-flatten-pad",
        )
      }
      break
    }
    case "flattenHeight": {
      const h = asNum(value, 0)
      next.props!.flattenHeight = h
      if (Array.isArray(next.props!.flattenZones)) {
        next.props!.flattenZones = (
          next.props!.flattenZones as Array<Record<string, unknown>>
        ).map((z) => (z?.id === "auto-flatten-pad" ? { ...z, heightOffset: h } : z))
      }
      break
    }
    case "projection": {
      const proj = asStr(value) ?? "webMercator"
      next.props!.projection = proj
      if (proj === "webMercator") {
        if (next.props!.southDeg !== undefined) {
          next.props!.southDeg = Math.max(-85, Math.min(85, asNum(next.props!.southDeg, -85)))
        }
        if (next.props!.northDeg !== undefined) {
          next.props!.northDeg = Math.max(-85, Math.min(85, asNum(next.props!.northDeg, 85)))
        }
      }
      break
    }
    case "maxLod":
    case "maxZoom": {
      const lod = Math.max(0, Math.trunc(asNum(value, 18)))
      next.props!.maxLod = lod
      next.props!.maxZoom = lod
      break
    }
    case "brightness":
      next.props!.brightness = asNum(value, 1)
      break
    case "contrast":
      next.props!.contrast = asNum(value, 1)
      break
    case "saturation":
      next.props!.saturation = asNum(value, 1)
      break
    case "hue":
      next.props!.hue = asNum(value, 0)
      break
    case "wmtsLayer":
      next.props!.wmtsLayer = typeof value === "string" ? value : ""
      break
    case "wmtsStyle":
      next.props!.wmtsStyle = typeof value === "string" ? value : "default"
      break
    case "wmtsTileMatrixSet":
      next.props!.wmtsTileMatrixSet = typeof value === "string" ? value : "w"
      break
    case "westDeg":
      next.props!.westDeg = asNum(value, -180)
      break
    case "southDeg": {
      const isWebMercator = (asStr(next.props!.projection) ?? "webMercator") === "webMercator"
      const rawSouth = asNum(value, -85)
      next.props!.southDeg = isWebMercator
        ? Math.max(-85, Math.min(85, rawSouth))
        : Math.max(-90, Math.min(90, rawSouth))
      break
    }
    case "eastDeg":
      next.props!.eastDeg = asNum(value, 180)
      break
    case "northDeg": {
      const isWebMercator = (asStr(next.props!.projection) ?? "webMercator") === "webMercator"
      const rawNorth = asNum(value, 85)
      next.props!.northDeg = isWebMercator
        ? Math.max(-85, Math.min(85, rawNorth))
        : Math.max(-90, Math.min(90, rawNorth))
      break
    }
    case "clippingTargetId": {
      const targetId = asStr(value) ?? ""
      next.props!["affect-targets"] = targetId
      next.props!.clippingTargetId = targetId
      break
    }
    // Marker Manager V2
    case "auto-select-way": {
      const mode = value === "distance" ? "distance" : value === "carousel" ? "carousel" : "none"
      next.props!.autoSelect = mode
      next.props!["auto-select-way"] = mode
      break
    }
    case "carousel-duration":
    case "mark-panel-carousel-time": {
      const sec = Math.max(0.25, asNum(value, 5))
      next.props!.carouselIntervalSec = sec
      next.props!["carousel-duration"] = sec
      break
    }
    case "carousel-loop": {
      const loop = Boolean(value)
      next.props!.carouselLoop = loop
      next.props!["carousel-loop"] = loop
      break
    }
    case "carousel-display": {
      const display = Boolean(value)
      next.props!.carouselDisplay = display
      next.props!["carousel-display"] = display
      break
    }
    case "distance-enable": {
      const enabled = Boolean(value)
      next.props!.distanceEnable = enabled
      next.props!["distance-enable"] = enabled
      if (enabled) {
        next.props!.autoSelect = "distance"
        next.props!["auto-select-way"] = "distance"
      }
      break
    }
    case "distance": {
      const dist = Math.max(0.5, asNum(value, 40))
      next.props!.autoSelectDistanceM = dist
      next.props!.distance = dist
      break
    }
    case "hide-others-when-select": {
      const hide = Boolean(value)
      next.props!.hideUnselectedOnSelect = hide
      next.props!["hide-others-when-select"] = hide
      break
    }
    case "coexist-active": {
      const coexist = Boolean(value)
      next.props!.simultaneousSelect = coexist
      next.props!["coexist-active"] = coexist
      break
    }
    case "cancel-click-enable": {
      const cancelClick = Boolean(value)
      next.props!.clickToDeselect = cancelClick
      next.props!["cancel-click-enable"] = cancelClick
      break
    }
    case "position-tween": {
      const tween = Boolean(value)
      next.props!.positionTween = tween
      next.props!["position-tween"] = tween
      break
    }
    case "disable-click": {
      const disabled = Boolean(value)
      next.props!.disableClick = disabled
      next.props!["disable-click"] = disabled
      next.selectable = !disabled
      break
    }
    case "mark-lod-check": {
      const enabled = Boolean(value)
      next.props!["mark-lod-check"] = enabled
      if (!enabled) {
        next.props!.lodDistance = 0
      } else {
        const rangeDist = parseMarkerLodDistance(
          next.props!["mark-display-diatance-range"] ?? next.props!.lodDistance,
          5000,
        )
        next.props!.lodDistance = rangeDist > 0 ? rangeDist : 5000
      }
      break
    }
    case "mark-display-diatance-range": {
      const dist = Math.max(0, parseMarkerLodDistance(value, 5000))
      next.props!["mark-display-diatance-range"] = value
      const lodEnabled = next.props!["mark-lod-check"] !== false
      next.props!.lodDistance = lodEnabled ? dist : 0
      break
    }
    case "polygon-points":
    case "polygonPoints": {
      const pts = parsePolygonPointsText(value)
      next.props!.polygonPoints = pts
      next.props!["polygon-points"] = formatPolygonPointsText(value)
      break
    }
    // Heatmap
    case "render-mode":
      next.props!.mode = value === "bar" || value === "bar3d" ? "bar3d" : "heatmap"
      break
    case "heatmap-max-height":
    case "heatmap-bar-max-height": {
      const h = asNum(value, 10)
      next.props!.maxHeight = h
      next.props![key] = h
      break
    }
    case "heatmap-circle-size":
      next.props!.radius = asNum(value, 10)
      break
    case "heatmap-level":
      next.props!.intensity = asNum(value, 1)
      break
    case "heatmap-divisions":
    case "heatmap-scale":
      next.props!.precision = asNum(value, 24)
      break
    case "heatmap-wireframe":
      next.props!.wireframe = Boolean(value)
      break
    case "max-value-multiplier":
      next.props!.maxThreshold = asNum(value, 100)
      break
    case "heatmap-circle-color": {
      if (Array.isArray(value)) {
        next.props!.gradientColors = value.map((c) => String(c))
      } else if (value && typeof value === "object") {
        const rec = value as { colors?: Array<{ color?: unknown }> }
        if (Array.isArray(rec.colors)) {
          next.props!.gradientColors = rec.colors
            .map((entry) => (typeof entry?.color === "string" ? entry.color : ""))
            .filter(Boolean)
        }
      }
      break
    }
    // Particle System
    case "use-gpu":
      next.props!.useGpu = Boolean(value)
      break
    case "capacity":
      next.props!.capacity = Math.max(1, Math.trunc(asNum(value, 1000)))
      break
    case "emitter-type": {
      const lower = typeof value === "string" ? value.trim().toLowerCase() : ""
      next.props!.emitterShape =
        lower === "box"
          ? "box"
          : lower === "cone"
            ? "cone"
            : lower === "cylinder"
              ? "cylinder"
              : lower === "hemispheric" || lower === "hemisphere"
                ? "hemisphere"
                : lower === "sphere"
                  ? "sphere"
                  : "point"
      break
    }
    case "enable-fluid-renderer":
      next.props!.fluidRender = Boolean(value)
      break
    case "emit-rate":
      next.props!.emitRate = Math.max(0, Math.trunc(asNum(value, 50)))
      break
    case "particle-texture":
      next.props!.textureUrl = typeof value === "string" ? value : ""
      break
    case "min-emit-power":
      next.props!.minPower = asNum(value, 1)
      break
    case "max-emit-power":
      next.props!.maxPower = asNum(value, 3)
      break
    case "min-size":
      next.props!.minSize = asNum(value, 0.1)
      break
    case "max-size":
      next.props!.maxSize = asNum(value, 0.5)
      break
    case "min-life-time":
      next.props!.minLife = asNum(value, 0.5)
      break
    case "max-life-time":
      next.props!.maxLife = asNum(value, 2)
      break
    case "color1":
      next.props!.colorStart = asStr(value) ?? "#ffab40"
      break
    case "color2":
      next.props!.colorEnd = asStr(value) ?? "#ff3d00"
      break
    // Video Fusion
    case "fusion-kind": {
      const fusionKind = value === "plane" ? "plane" : "projection"
      next.props!.kind = fusionKind
      next.props!["fusion-kind"] = fusionKind
      break
    }
    case "video-url":
    case "videoUrl": {
      const url = typeof value === "string" ? value : ""
      next.props!.videoUrl = url
      next.props!["video-url"] = url
      break
    }
    case "video-size": {
      const size = asVec2(value, [16, 9])
      next.props!.size = size
      next.props!["video-size"] = size
      break
    }
    case "depth-bias": {
      const depthBias = asNum(value, 0.001)
      next.props!.depthBias = depthBias
      next.props!["depth-bias"] = depthBias
      break
    }
    case "alpha-map":
    case "alphaMapUrl": {
      const url = typeof value === "string" ? value : ""
      next.props!.alphaMapUrl = url
      next.props!["alpha-map"] = url
      break
    }
    // 全景天空 (摄影半球)
    case "panorama-texture-type": {
      const mode = value === "multi" || value === "cube" ? "multi" : "single"
      next.props!.textureMode = mode
      next.props!["panorama-texture-type"] = mode
      break
    }
    case "panorama-type-video": {
      const media = value === "video" || value === true ? "video" : "image"
      next.props!.mediaType = media
      next.props!["panorama-type-video"] = media
      break
    }
    case "panorama-texture": {
      const url = typeof value === "string" ? value : ""
      next.props!.textureUrl = url
      next.props!["panorama-texture"] = url
      break
    }
    case "panorama-texture-video": {
      const url = typeof value === "string" ? value : ""
      next.props!.videoUrl = url
      next.props!["panorama-texture-video"] = url
      break
    }
    case "panorama-color": {
      const col = asStr(value) ?? "#FFFFFFFF"
      next.props!.panoramaColor = col
      next.props!["panorama-color"] = col
      break
    }
    case "skybox-color": {
      const col = asStr(value) ?? "#000000"
      next.props!.skyboxColor = col
      next.props!["skybox-color"] = col
      break
    }
    case "panorama-texture-intensity": {
      const val = Math.max(0, Math.min(100, asNum(value, 1)))
      next.props!.intensity = val
      next.props!["panorama-texture-intensity"] = val
      break
    }
    case "follow-camera": {
      const camId = asStr(value) ?? ""
      next.props!.followCameraId = camId
      next.props!["follow-camera"] = camId
      break
    }
    case "allow-pick": {
      const allow = Boolean(value)
      next.props!.allowPick = allow
      next.props!["allow-pick"] = allow
      break
    }
    case "enable-physics": {
      const enabled = Boolean(value)
      next.physics = {
        enabled,
        dynamic: node.physics?.dynamic ?? Boolean(node.props?.dynamic ?? true),
        disableSync:
          node.physics?.disableSync ??
          Boolean(node.props?.disableSync ?? node.props?.["disable-sync"] ?? true),
        mass: node.physics?.mass ?? asNum(node.props?.mass, 0),
        shape: node.physics?.shape ?? (asStr(node.props?.physicsShape) || "box"),
      }
      next.props!.enablePhysics = enabled
      next.props!["enable-physics"] = enabled
      break
    }
    case "dynamic": {
      const dyn = Boolean(value)
      next.physics = {
        enabled: node.physics?.enabled ?? Boolean(node.props?.enablePhysics ?? node.props?.["enable-physics"]),
        dynamic: dyn,
        disableSync:
          node.physics?.disableSync ??
          Boolean(node.props?.disableSync ?? node.props?.["disable-sync"] ?? true),
        mass: node.physics?.mass ?? asNum(node.props?.mass, 0),
        shape: node.physics?.shape ?? (asStr(node.props?.physicsShape) || "box"),
      }
      next.props!.dynamic = dyn
      break
    }
    case "disable-sync": {
      const ds = Boolean(value)
      next.physics = {
        enabled: node.physics?.enabled ?? Boolean(node.props?.enablePhysics ?? node.props?.["enable-physics"]),
        dynamic: node.physics?.dynamic ?? Boolean(node.props?.dynamic ?? true),
        disableSync: ds,
        mass: node.physics?.mass ?? asNum(node.props?.mass, 0),
        shape: node.physics?.shape ?? (asStr(node.props?.physicsShape) || "box"),
      }
      next.props!.disableSync = ds
      next.props!["disable-sync"] = ds
      break
    }
    case "mass": {
      const m = Math.max(0, asNum(value, 0))
      next.physics = {
        enabled: node.physics?.enabled ?? Boolean(node.props?.enablePhysics ?? node.props?.["enable-physics"]),
        dynamic: node.physics?.dynamic ?? Boolean(node.props?.dynamic ?? true),
        disableSync:
          node.physics?.disableSync ??
          Boolean(node.props?.disableSync ?? node.props?.["disable-sync"] ?? true),
        mass: m,
        shape: node.physics?.shape ?? (asStr(node.props?.physicsShape) || "box"),
      }
      next.props!.mass = m
      break
    }
    case "shape": {
      if (node.kind !== "primitive" || node.physics !== undefined || node.props?.enablePhysics !== undefined || node.props?.["enable-physics"] !== undefined) {
        const s = asStr(value) || "box"
        next.physics = {
          enabled: node.physics?.enabled ?? Boolean(node.props?.enablePhysics ?? node.props?.["enable-physics"]),
          dynamic: node.physics?.dynamic ?? Boolean(node.props?.dynamic ?? true),
          disableSync:
            node.physics?.disableSync ??
            Boolean(node.props?.disableSync ?? node.props?.["disable-sync"] ?? true),
          mass: node.physics?.mass ?? asNum(node.props?.mass, 0),
          shape: s,
        }
        next.props!.physicsShape = s
      }
      break
    }
    default:
      break
  }

  return next
}

/** Applies multiple schema option patches sequentially against the latest node state (prevents stale-closure clamping on section resets). */
export function applyNodeSchemaOptionBatchPatch(
  node: TwinSceneNode,
  entries: ReadonlyArray<readonly [string, unknown]>,
): TwinSceneNode {
  let working = node
  for (const [key, value] of entries) {
    working = applyNodeSchemaOptionPatch(working, key, value)
  }
  return working
}

function inferNodeKindFromLayer(layer: EditableLayer): TwinNodeKind {
  if (layer.nodeKind) return layer.nodeKind
  if (layer.presetId === "3d-sensor-tower") return "marker"
  if (layer.presetId === "3d-water-basin") return "water"
  if (layer.presetId === "3d-green-belt") return "vegetationBrush"
  if (layer.presetId === "3d-beacon-node") return "pointLight"
  return "primitive"
}

const NODE_TRANSFORM_SKIP_KEYS = new Set([
  "position",
  "rotation",
  "scaling",
  "enable",
  "visible",
  "waypoints",
])

const WALK_PATROL_SKIP_KEYS = new Set([
  "walk-path",
  "patrol-loop",
  "patrol-speed",
  "patrol-playing",
])

/* ============================================================================
 * Main Component
 * ========================================================================== */

export function TwinNodeInspector({
  scene,
  selectedTarget,
  selectedLayer,
  boards,
  activeStateId = "default",
  disabled = false,
  liveTransform,
  onSelectTarget,
  onTwinSubTabChange,
  onUpdateScene,
  onUpdateLayer,
  onDeleteTarget,
  onFlyToPreset,
  onStartWalkPatrol,
  onStartSurfaceAuthoring,
  surfaceAuthoring,
  onStartParticleAuthoring,
  onStartPathAuthoring,
  onImportMap3dGeoJson,
  onDrillDownMap3dRegion,
  onDrillUpMap3d,
  onGenerateMap3dShowcase,
  onReplaceSceneModel,
  onExpandSceneSubmeshes,
  onCreateModelPath,
  onSyncModelPath,
  onEditEnclosure,
  onSprayVegetationCluster,
  onCaptureLight3dSnapshot,
}: TwinNodeInspectorProps) {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({})
  const [rootTab, setRootTab] = useState<"scene" | "sky">("scene")
  const [csvDrafts, setCsvDrafts] = useState<Record<string, string>>({})
  const [explicitCloudWindOff, setExplicitCloudWindOff] = useState(false)
  const [walkPatrolLoop, setWalkPatrolLoop] = useState<Record<string, boolean>>({})
  const [walkPatrolPlaying, setWalkPatrolPlaying] = useState<Record<string, boolean>>({})
  const [flattenValidationError, setFlattenValidationError] = useState<string | null>(null)
  const flyToRafRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (flyToRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(flyToRafRef.current)
      }
    }
  }, [])

  const e2WarningActive = useMemo(() => computeE2AutoExposureWarning(scene), [scene])
  const sunIntensity = scene.sky?.sun?.intensity ?? 1

  const setSectionOpen = (key: string, open: boolean) => {
    setOpenSections((prev) => ({ ...prev, [key]: open }))
  }

  const applyRecommendedE2 = () => {
    onUpdateScene((prev) => {
      const prevSky = prev.sky ?? createDefaultTwinSkySettings()
      return {
        ...prev,
        sky: {
          ...prevSky,
          sun: {
            ...prevSky.sun,
            intensity: 10000,
            affectSky: true,
          },
          ibl: {
            ...prevSky.ibl,
            source: "sky",
            url: undefined,
          },
        },
      }
    })
  }

  // Resolve effective target: if selectedTarget is null but selectedLayer exists, inspect that cuboid/node
  const effectiveTarget: TwinSelectedTarget =
    selectedTarget ?? (selectedLayer ? { kind: "cuboid", id: selectedLayer.id } : null)

  const enrichDynamicPieceDefs = (
    rawDefs: readonly KitOptionDefinition[],
    optsMap: Record<string, unknown>,
    excludeNodeId?: string,
    cameraForPresets?: TwinCameraDef,
  ): KitOptionDefinition[] => {
    const cameras = scene.cameras?.length ? scene.cameras : [createDefaultTwinCamera()]
    const woPresets = scene.sceneSettings?.worldOrigin?.presets ?? []
    const woOptions =
      woPresets.length > 0
        ? woPresets.map((p, i) => ({ label: p.name, value: i }))
        : [{ label: "位置1", value: 0 }]
    const camFastSnapshots = cameraForPresets?.fast3dSnapshots ?? []
    const fast3dOptions = cameraForPresets
      ? [
          { label: "请选择...", value: -1 },
          ...camFastSnapshots.map((snap, idx) => ({
            label: snap.name || `视角${idx + 1}`,
            value: idx,
          })),
        ]
      : [{ label: "无轻3D快照", value: "" }]
    const targetOptionsMap = new Map<string, string>()
    for (const n of scene.nodes ?? []) {
      if (
        n.id !== excludeNodeId &&
        !n.id.startsWith("__cam_meta_") &&
        n.id !== "__scene_meta__" &&
        n.id !== "__sky_meta__" &&
        n.props?.kitPieceType !== "walk-patrol" &&
        !n.props?.isBuiltinGroup
      ) {
        targetOptionsMap.set(n.id, `${n.name || n.id} (${n.kind})`)
      }
    }
    for (const c of scene.cuboids ?? []) {
      if (c.id && c.id !== excludeNodeId && !targetOptionsMap.has(c.id)) {
        targetOptionsMap.set(c.id, c.name || c.id)
      }
    }
    const buildNodeTargetOptions = (currentValue: string) => {
      const opts = [
        { label: "未绑定（无）", value: "" },
        ...Array.from(targetOptionsMap.entries()).map(([value, label]) => ({ label, value })),
      ]
      if (currentValue && !targetOptionsMap.has(currentValue)) {
        opts.push({ label: currentValue, value: currentValue })
      }
      return opts
    }
    const camSelectOpts = cameras.map((c) => ({ label: c.name || c.id, value: c.id }))
    const distanceTargetOptsMap = new Map<string, string>()
    distanceTargetOptsMap.set("__main__", "主相机")
    for (const c of cameras) {
      distanceTargetOptsMap.set(c.id, c.name || c.id)
    }
    for (const n of scene.nodes ?? []) {
      if (
        n.id !== excludeNodeId &&
        !n.id.startsWith("__cam_meta_") &&
        n.id !== "__scene_meta__" &&
        n.id !== "__sky_meta__" &&
        n.props?.kitPieceType !== "walk-patrol" &&
        !n.props?.isBuiltinGroup &&
        !distanceTargetOptsMap.has(n.id)
      ) {
        distanceTargetOptsMap.set(n.id, `${n.name || n.id} (场景物体)`)
      }
    }
    const distanceTargetOpts = Array.from(distanceTargetOptsMap.entries()).map(([value, label]) => ({
      label,
      value,
    }))
    const frustumCamOpts = [
      { label: "主相机", value: "__main__" },
      ...camSelectOpts,
    ]

    return rawDefs.map((def) => {
      if (def.key === "active-camera") {
        return {
          ...def,
          options: [...camSelectOpts, { label: "Cesium相机", value: "__cesium__" }],
        }
      }
      if (def.key === "origin-current" || def.key === "origin-point-index") {
        return { ...def, options: woOptions }
      }
      if (def.key === "check-camera") {
        return { ...def, options: distanceTargetOpts }
      }
      if (def.key === "check-frustum-camera") {
        return { ...def, options: frustumCamOpts }
      }
      if (def.key === "follow-camera") {
        return { ...def, options: camSelectOpts }
      }
      if (def.key === "fast3d-index") {
        return { ...def, options: fast3dOptions }
      }
      if (def.key === "perspective-init" && cameraForPresets) {
        const presets = cameraForPresets.presets ?? []
        return {
          ...def,
          options: [
            { label: "当前视角", value: "" },
            ...presets.map((p) => ({ label: p.name, value: p.id })),
          ],
        }
      }
      if (
        def.key === "target-id" ||
        def.key === "target-building" ||
        def.key === "target-group" ||
        def.key === "affect-targets" ||
        def.key === "follow-mesh" ||
        def.key === "follow-target-select"
      ) {
        const curVal = asStr(optsMap[def.key]) ?? ""
        return {
          ...def,
          type: "select" as const,
          options: buildNodeTargetOptions(curVal),
        }
      }
      return def
    })
  }

  // --- P01 Scene Inspector ---
  const renderSceneP01 = () => {
    const p01Opts = twinSceneToP01Options(scene)
    const defs = enrichDynamicPieceDefs(kitPieceOptionDefinitionsFor("scene"), p01Opts)
    const { groups, defsMap } = groupDefinitions(defs, p01Opts)

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <div className="element-info flex flex-col gap-0.5 border-b border-border bg-background px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">场景</span>
            {(() => {
              const sceneDocUrl = getTwinSceneManualUrl()
              if (!sceneDocUrl) return null
              return (
                <a
                  href={sceneDocUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded-[2px] bg-primary px-1.5 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  查看教程
                </a>
              )
            })()}
          </div>
          <span className="text-[11px] leading-4 text-muted-foreground">场景 | v4.7.14</span>
        </div>

        <SchemaGroupList
          idPrefix="twin-p01-scene"
          schemaType="scene"
          groups={groups}
          defsMap={defsMap}
          options={p01Opts}
          disabled={disabled}
          openSections={openSections}
          onToggleSection={setSectionOpen}
          onPatch={(key, val) => onUpdateScene((prev) => applyP01OptionPatch(prev, key, val))}
          renderGroupBanner={(groupName) => {
            if (groupName === "曝光" && e2WarningActive) {
              return (
                <E2AutoExposureAlert
                  sunIntensity={sunIntensity}
                  disabled={disabled}
                  onApplyRecommended={applyRecommendedE2}
                />
              )
            }
            if (
              (groupName === "场景效果" || groupName === "渲染") &&
              scene.sceneSettings?.quality?.disablePrepass
            ) {
              return (
                <Alert variant="destructive" className="mx-2 my-1 px-2.5 py-2 text-xs">
                  <AlertCircle className="size-3.5" aria-hidden="true" />
                  <AlertTitle className="text-xs">PrePassRenderer 已禁用</AlertTitle>
                  <AlertDescription className="text-[11px]">
                    已完全禁用 PrePassRenderer：SSR、GTAO、接触阴影与体积聚光灯将被覆盖关闭
                  </AlertDescription>
                </Alert>
              )
            }
            return null
          }}
        />
      </div>
    )
  }

  // --- P02 Sky Inspector ---
  const renderSkyP02 = () => {
    const p02Opts = twinSkyToP02Options(scene)
    const defs = enrichDynamicPieceDefs(kitPieceOptionDefinitionsFor("sky"), p02Opts)
    const { groups, defsMap } = groupDefinitions(defs, p02Opts)
    const groundE1Risk =
      (scene.nodes ?? []).some(
        (n) =>
          n.kind === "primitive" &&
          (n.props?.shape === "plane" || n.props?.shape === "ground") &&
          Math.abs(n.position?.[1] ?? 0) > 1e-4 &&
          n.castShadows !== false &&
          n.props?.castShadows !== false,
      ) ||
      (scene.cuboids ?? []).some((c) => {
        const ext =
          "nodeExt" in c && typeof c.nodeExt === "object" && c.nodeExt !== null
            ? (c.nodeExt as Record<string, unknown>)
            : undefined
        return (
          (c.presetId === "3d-ground" || ext?.shape === "ground") &&
          Math.abs(c.center?.[1] ?? 0) > 1e-4 &&
          ext?.castShadows === true
        )
      })

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <div className="element-info flex flex-col gap-0.5 border-b border-border bg-background px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">天空与环境</span>
            {(() => {
              const skyDocUrl = getTwinSkyManualUrl()
              if (!skyDocUrl) return null
              return (
                <a
                  href={skyDocUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded-[2px] bg-primary px-1.5 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  查看教程
                </a>
              )
            })()}
          </div>
          <span className="text-[11px] leading-4 text-muted-foreground">天空 | v4.7.14</span>
        </div>

        <SchemaGroupList
          idPrefix="twin-p02-sky"
          schemaType="sky"
          groups={groups}
          defsMap={defsMap}
          options={p02Opts}
          disabled={disabled}
          openSections={openSections}
          onToggleSection={setSectionOpen}
          isOptionDisabled={(key) =>
            !p02Opts["sun-shadowEnabled"] && SKY_SUN_SHADOW_DEPENDENT_KEYS.has(key)
          }
          onPatch={(key, val) => {
            if (key === "cloud-standalone-wind-control") {
              setExplicitCloudWindOff(!val)
            }
            onUpdateScene((prev) =>
              applyP02OptionPatch(prev, key, val, { explicitCloudWindOff }),
            )
          }}
          onBatchPatch={(entries) => {
            onUpdateScene((prev) =>
              entries.reduce(
                (acc, [key, val]) =>
                  applyP02OptionPatch(acc, key, val, { explicitCloudWindOff }),
                prev,
              ),
            )
          }}
          renderAfterOptionKey={(groupName, optionKey) => {
            if (
              groupName === "基础设置" &&
              optionKey === "sky-texture-type" &&
              p02Opts["sky-type"] === "static" &&
              p02Opts["sky-texture-type"] === "multi"
            ) {
              return (
                <StaticSkyCubeCluster
                  faces={scene.sky?.skyTexturesCluster ?? []}
                  disabled={disabled}
                  onChangeFaces={(nextFaces) =>
                    onUpdateScene((prev) =>
                      applyP02OptionPatch(prev, "sky-textures-cluster", nextFaces),
                    )
                  }
                />
              )
            }
            return null
          }}
          renderGroupBanner={(groupName) => {
            if (groupName === "基础设置") {
              if (!e2WarningActive) return null
              return (
                <E2AutoExposureAlert
                  sunIntensity={sunIntensity}
                  disabled={disabled}
                  onApplyRecommended={applyRecommendedE2}
                />
              )
            }
            if (groupName === "全局光照") {
              if (!e2WarningActive && !groundE1Risk) return null
              return (
                <>
                  {e2WarningActive && (
                    <E2AutoExposureAlert
                      sunIntensity={sunIntensity}
                      disabled={disabled}
                      onApplyRecommended={applyRecommendedE2}
                    />
                  )}
                  {groundE1Risk && (
                    <Alert variant="destructive" className="mx-2 my-1 px-2.5 py-2 text-xs">
                      <AlertTriangle className="size-3.5" aria-hidden="true" />
                      <AlertTitle className="text-xs">自阴影摩尔纹风险（E1）</AlertTitle>
                      <AlertDescription className="text-[11px]">
                        地面 Y != 0 且开启产生阴影可能导致自阴影摩尔纹（E1）
                      </AlertDescription>
                    </Alert>
                  )}
                </>
              )
            }
            return null
          }}
        />
      </div>
    )
  }

  // --- Null target: Tabs switching between 场景 P01 & 天空 P02 ---
  if (!effectiveTarget) {
    return (
      <Tabs
        value={rootTab}
        onValueChange={(v) => setRootTab(v === "sky" ? "sky" : "scene")}
        className="flex w-full min-w-0 flex-col gap-0"
      >
        <div className="border-b border-border bg-card px-2 py-1.5">
          <TabsList className="grid h-7 w-full grid-cols-2">
            <TabsTrigger value="scene" className="h-5 text-xs">
              场景
            </TabsTrigger>
            <TabsTrigger value="sky" className="h-5 text-xs">
              天空
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="scene" className="mt-0">
          {renderSceneP01()}
        </TabsContent>
        <TabsContent value="sky" className="mt-0">
          {renderSkyP02()}
        </TabsContent>
      </Tabs>
    )
  }

  if (effectiveTarget.kind === "scene") {
    return renderSceneP01()
  }

  if (effectiveTarget.kind === "sky") {
    return renderSkyP02()
  }

  // --- Camera Target ---
  if (effectiveTarget.kind === "camera") {
    const cameras = scene.cameras?.length ? scene.cameras : [createDefaultTwinCamera()]
    const cam = cameras.find((c) => c.id === effectiveTarget.id) ?? cameras[0]!
    const camMetaNode = findCameraMetaNode(scene.nodes, cam.id)
    const schemaType = cameraSchemaTypeForKind(cam.kind)
    const camOpts = twinCameraToOptions(cam, camMetaNode)
    const defs = enrichDynamicPieceDefs(
      kitPieceOptionDefinitionsFor(schemaType),
      camOpts,
      undefined,
      cam,
    )
    const { groups, defsMap } = groupDefinitions(
      defs,
      camOpts,
      cam.kind === "walk" || cam.kind === "thirdPerson" ? WALK_PATROL_SKIP_KEYS : undefined,
    )
    const pose = cam.pose ?? { position: [11, 8.5, 13], target: [0, 0.7, 0] }
    const presets = cam.presets ?? []
    const walkPath = cam.walkPath ?? []
    const walkDraftKey = `walk:${cam.id}`
    const walkTextVal = csvDrafts[walkDraftKey] ?? formatWalkPathCsvLines(walkPath)
    const isLoopPatrol = Boolean(walkPatrolLoop[cam.id] ?? camMetaNode?.props?.patrolLoop)
    const isPlayingPatrol = Boolean(walkPatrolPlaying[cam.id] ?? camMetaNode?.props?.patrolPlaying)

    const patchCamera = (updater: (prevCam: TwinCameraDef) => TwinCameraDef) => {
      onUpdateScene((prev) => {
        const list = prev.cameras?.length ? prev.cameras : [createDefaultTwinCamera()]
        return {
          ...prev,
          cameras: list.map((item) => (item.id === cam.id ? updater(item) : item)),
        }
      })
    }

    const handlePatchCameraOption = (key: string, val: unknown) => {
      onUpdateScene((prev) => {
        const list = prev.cameras?.length ? prev.cameras : [createDefaultTwinCamera()]
        const metaPatch: Record<string, unknown> = {}
        const nextCameras = list.map((item) => {
          if (item.id !== cam.id) return item
          const patched = applyCameraOptionPatch(item, key, val)
          if (key === "preset-avatar" && item.kind === "thirdPerson") {
            const avatarId = asStr(val) ?? "robot"
            const tpCfg = defaultThirdPersonPresetConfig(avatarId)
            metaPatch.focusOffset = [...tpCfg.focusOffset]
            metaPatch.colliderOffset = [...tpCfg.colliderOffset]
            const curMeta = findCameraMetaNode(prev.nodes, cam.id)
            const curModelPos = asVec3(
              curMeta?.props?.modelPosition ?? curMeta?.props?.["model-position"],
              [0, 0, 0],
            )
            const prevElev = defaultThirdPersonPresetConfig(item.presetAvatar).initialElevation ?? 0
            const nextElev = tpCfg.initialElevation ?? 0
            let nextPose = patched.pose
            if (
              (nextElev > 0 && curModelPos[1] <= 0.01) ||
              (prevElev !== nextElev && Math.abs(curModelPos[1] - prevElev) <= 0.01)
            ) {
              const nextModelPos: TwinVector3 = [curModelPos[0], nextElev, curModelPos[2]]
              metaPatch.modelPosition = nextModelPos
              const baseTarget = patched.pose?.target ?? [
                nextModelPos[0] + tpCfg.focusOffset[0],
                nextModelPos[1] + tpCfg.focusOffset[1],
                nextModelPos[2] + tpCfg.focusOffset[2],
              ]
              const basePos = patched.pose?.position ?? [
                baseTarget[0],
                Math.max(0.5, nextModelPos[1] + tpCfg.followHeightOffset),
                baseTarget[2] + tpCfg.followDistance,
              ]
              nextPose = {
                position: [
                  basePos[0],
                  Math.max(0.5, nextModelPos[1] + tpCfg.followHeightOffset),
                  basePos[2],
                ],
                target: [
                  baseTarget[0],
                  nextModelPos[1] + tpCfg.focusOffset[1],
                  baseTarget[2],
                ],
              }
            }
            return {
              ...patched,
              pose: nextPose,
              speed: tpCfg.speed,
              followDistance: tpCfg.followDistance,
              followHeightOffset: tpCfg.followHeightOffset,
              inertia: { ...patched.inertia, zoomInertia: tpCfg.zoomInertia },
              collision: {
                enabled: patched.collision?.enabled ?? true,
                gravity: tpCfg.gravity,
                jump: patched.collision?.jump ?? true,
                lockPointer: Boolean(patched.collision?.lockPointer),
                size: [...tpCfg.colliderSize] as TwinVector3,
              },
            }
          }
          return patched
        })
        switch (key) {
          case "angular-sensibility":
            metaPatch.angularSensibility = asVec2(val, [1000, 1000])
            break
          case "view-size":
            metaPatch.viewSize = Math.max(0.01, asNum(val, cam.kind === "arcRotate" ? 1 : 0.8))
            break
          case "fov": {
            const rawFovOrSize = asNum(val, cam.kind === "arcRotate" ? 1 : 0.8)
            if (rawFovOrSize <= 3.2) {
              metaPatch.viewSize = Math.max(0.01, Math.min(2.8, rawFovOrSize))
            }
            break
          }
          case "perspective-radius":
            if (!Array.isArray(val)) metaPatch.perspectiveRadius = Math.max(0.5, asNum(val, 6))
            break
          case "sync-target-rotation":
            metaPatch.syncTargetRotation = Boolean(val)
            break
          case "sync-rotation":
            metaPatch.syncRotation = Boolean(val)
            break
          case "vertical-angular-speed":
            metaPatch.verticalAngularSpeed = asNum(val, 1)
            break
          case "radial-lock":
            metaPatch.radialLock = Boolean(val)
            break
          case "focus-offset":
            metaPatch.focusOffset = asVec3(val, [0, 1.5, 0])
            break
          case "collider-offset":
            metaPatch.colliderOffset = asVec3(val, [0, 1, 0])
            break
          case "show-at-night":
            metaPatch.showAtNight = Boolean(val)
            break
          case "enable":
            metaPatch.cameraHidden = !val
            break
          case "position":
            if (cam.kind === "thirdPerson") {
              metaPatch.modelPosition = asVec3(val, [0, 0, 0])
            }
            break
          default:
            break
        }
        const nextNodes =
          Object.keys(metaPatch).length > 0
            ? upsertCameraMetaProps(prev.nodes, cam.id, metaPatch)
            : prev.nodes
        return {
          ...prev,
          cameras: nextCameras,
          ...(nextNodes !== prev.nodes ? { nodes: nextNodes } : {}),
        }
      })
    }

    const handleCapturePreset = () => {
      const nextIdx = presets.length + 1
      let uniqueIdx = nextIdx
      const existingIds = new Set(presets.map((p) => p.id))
      while (existingIds.has(`preset-${uniqueIdx}`)) {
        uniqueIdx += 1
      }
      const nextPreset = {
        id: `preset-${uniqueIdx}`,
        name: `预设视角 ${nextIdx}`,
        position: [...pose.position] as TwinVector3,
        target: [...pose.target] as TwinVector3,
        durationSec: 0.8,
        fov: cam.fov ?? 45,
      }
      patchCamera((c) => ({
        ...c,
        presets: [...(c.presets ?? []), nextPreset],
      }))
    }

    const triggerPresetFlyTo = (preset: NonNullable<TwinCameraDef["presets"]>[number]) => {
      const durationSec = Math.max(0.2, preset.durationSec ?? 0.8)
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:fly-to-camera-preset", {
            detail: { cameraId: cam.id, presetId: preset.id, durationSec },
          }),
        )
      }
      if (onFlyToPreset) {
        onFlyToPreset(cam.id, preset.id, durationSec)
        return
      }
      if (typeof requestAnimationFrame !== "function") {
        patchCamera((c) => ({
          ...c,
          pose: { position: [...preset.position], target: [...preset.target] },
          ...(preset.fov !== undefined ? { fov: preset.fov } : {}),
        }))
        return
      }
      if (flyToRafRef.current !== null) {
        cancelAnimationFrame(flyToRafRef.current)
        flyToRafRef.current = null
      }
      const startPos: TwinVector3 = [...pose.position]
      const startTarget: TwinVector3 = [...pose.target]
      const startFov = cam.fov ?? 45
      const endFov = preset.fov ?? startFov
      const durationMs = durationSec * 1000
      let startTime: number | null = null
      const stepFrame = (now: number) => {
        if (startTime === null) startTime = now
        const rawT = Math.min(1, Math.max(0, (now - startTime) / durationMs))
        const ease =
          rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2
        const lerp3 = (a: TwinVector3, b: TwinVector3): TwinVector3 => [
          a[0] + (b[0] - a[0]) * ease,
          a[1] + (b[1] - a[1]) * ease,
          a[2] + (b[2] - a[2]) * ease,
        ]
        patchCamera((c) => ({
          ...c,
          pose: {
            position: lerp3(startPos, preset.position),
            target: lerp3(startTarget, preset.target),
          },
          ...(preset.fov !== undefined ? { fov: startFov + (endFov - startFov) * ease } : {}),
        }))
        if (rawT < 1) {
          flyToRafRef.current = requestAnimationFrame(stepFrame)
        } else {
          flyToRafRef.current = null
        }
      }
      flyToRafRef.current = requestAnimationFrame(stepFrame)
    }

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <div className="element-info flex flex-col gap-1 border-b border-border bg-background px-3 py-2.5">
          <div className="flex items-center justify-between gap-1.5">
            <span
              className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground"
              title={cam.name}
            >
              {cam.name}
            </span>
            {(() => {
              const camDocUrl = getTwinCameraManualUrl(cam.kind)
              if (!camDocUrl) return null
              return (
                <a
                  href={camDocUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="查看官方文档"
                  title="查看官方文档"
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              )
            })()}
            {canDeleteTwinCamera(cam, cameras) && onDeleteTarget && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label="删除相机"
                onClick={() => onDeleteTarget({ kind: "camera", id: cam.id })}
              >
                <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </Button>
            )}
          </div>
          <span className="text-[11px] leading-4 text-muted-foreground">
            {cameraKindCnLabel(cam.kind)} | v4.7.14
          </span>
        </div>

        <SchemaGroupList
          idPrefix={`twin-cam-${cam.id}`}
          schemaType={schemaType}
          groups={groups}
          defsMap={defsMap}
          options={camOpts}
          disabled={disabled}
          openSections={openSections}
          onToggleSection={setSectionOpen}
          onPatch={handlePatchCameraOption}
          renderGroupBanner={(groupName) => {
            if (groupName !== "视角设置") return null
            const liveViewportPose = (
              scene as TwinSceneDocument & { camera?: TwinCameraPose }
            ).camera
            return (
              <div className="mb-1 flex items-center justify-end px-2 pt-0.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  aria-label="获取当前视角"
                  className="h-5 rounded-[2px] px-2 text-[10px]"
                  onClick={() => {
                    const srcPose = liveViewportPose ?? pose
                    patchCamera((c) => ({
                      ...c,
                      pose: {
                        position: [...srcPose.position],
                        target: [...srcPose.target],
                      },
                    }))
                  }}
                >
                  当前视角
                </Button>
              </div>
            )
          }}
          renderGroupFooter={(groupName) =>
            groupName === "视角设置" && cam.kind !== "follow" ? (
              <div className="mt-1.5 flex flex-col gap-1.5 rounded-[2px] border border-border/70 bg-card/40 p-1.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-medium text-[var(--editor-text-regular)]">
                    预设视角 ({presets.length})
                  </span>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="outline"
                    disabled={disabled}
                    aria-label="添加预设视角"
                    title="添加预设视角"
                    className="h-5 w-5 rounded-[2px]"
                    onClick={handleCapturePreset}
                  >
                    <Plus className="size-3" aria-hidden="true" />
                  </Button>
                </div>
                {presets.length === 0 ? (
                  <div className="rounded-[2px] border border-dashed border-border/60 px-2 py-2 text-center text-[11px] text-muted-foreground">
                    未设置，请点击右上角加号添加
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {presets.map((preset, idx) => {
                      const label = preset.name || `预设视角 ${idx + 1}`
                      const updatePresetAt = (
                        updater: (
                          item: NonNullable<TwinCameraDef["presets"]>[number],
                        ) => NonNullable<TwinCameraDef["presets"]>[number],
                      ) =>
                        patchCamera((c) => ({
                          ...c,
                          presets: (c.presets ?? []).map((item, pi) =>
                            pi === idx ? updater(item) : item,
                          ),
                        }))
                      return (
                        <div
                          key={preset.id}
                          className="flex flex-col gap-1 rounded-[2px] border border-border/60 bg-background/50 p-1.5"
                        >
                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              size="xs"
                              variant="secondary"
                              disabled={disabled}
                              className="h-6 min-w-0 flex-1 justify-start truncate rounded-[2px] px-2 text-[11px]"
                              onClick={() => triggerPresetFlyTo(preset)}
                            >
                              {label}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={disabled}
                              aria-label={`获取当前视角-${label}`}
                              className="h-6 shrink-0 rounded-[2px] px-1.5 text-[10px]"
                              onClick={() =>
                                updatePresetAt((item) => ({
                                  ...item,
                                  position: [...pose.position],
                                  target: [...pose.target],
                                  fov: cam.fov ?? item.fov ?? 45,
                                }))
                              }
                            >
                              获取当前视角
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={disabled}
                              aria-label={`删除${label}`}
                              onClick={() =>
                                patchCamera((c) => ({
                                  ...c,
                                  presets: (c.presets ?? []).filter((_, pi) => pi !== idx),
                                }))
                              }
                            >
                              <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
                            </Button>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span className="w-11 shrink-0 text-[10px] text-muted-foreground">
                              视角名称
                            </span>
                            <Input
                              value={preset.name}
                              disabled={disabled}
                              aria-label={`视角名称-${label}`}
                              className="h-5 min-w-0 flex-1 rounded-[2px] px-1.5 text-[11px]"
                              onChange={(e) => {
                                const nextName = e.target.value
                                updatePresetAt((item) => ({ ...item, name: nextName }))
                              }}
                            />
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span className="w-11 shrink-0 text-[10px] text-muted-foreground">
                              相机位置
                            </span>
                            <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
                              {(["X", "Y", "Z"] as const).map((axis, axisIdx) => (
                                <ValidatedNumberInput
                                  key={`${preset.id}-pos-${axis}`}
                                  id={`twin-cam-${cam.id}-preset-${idx}-pos-${axisIdx}`}
                                  value={Number((preset.position[axisIdx] ?? 0).toFixed(2))}
                                  min={-MAX_COORDINATE}
                                  max={MAX_COORDINATE}
                                  step={0.5}
                                  disabled={disabled}
                                  prefix={axis}
                                  ariaLabel={`${label} 位置 ${axis}`}
                                  onCommit={(v) =>
                                    updatePresetAt((item) => {
                                      const nextPos: TwinVector3 = [...item.position]
                                      nextPos[axisIdx] = v
                                      return { ...item, position: nextPos }
                                    })
                                  }
                                />
                              ))}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span className="w-11 shrink-0 text-[10px] text-muted-foreground">
                              观察目标
                            </span>
                            <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
                              {(["X", "Y", "Z"] as const).map((axis, axisIdx) => (
                                <ValidatedNumberInput
                                  key={`${preset.id}-tgt-${axis}`}
                                  id={`twin-cam-${cam.id}-preset-${idx}-tgt-${axisIdx}`}
                                  value={Number((preset.target[axisIdx] ?? 0).toFixed(2))}
                                  min={-MAX_COORDINATE}
                                  max={MAX_COORDINATE}
                                  step={0.5}
                                  disabled={disabled}
                                  prefix={axis}
                                  ariaLabel={`${label} 目标 ${axis}`}
                                  onCommit={(v) =>
                                    updatePresetAt((item) => {
                                      const nextTarget: TwinVector3 = [...item.target]
                                      nextTarget[axisIdx] = v
                                      return { ...item, target: nextTarget }
                                    })
                                  }
                                />
                              ))}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            ) : groupName === "模型" &&
              cam.kind === "thirdPerson" &&
              cam.collision?.enabled !== false ? (
              <div className="mt-1.5 flex items-center justify-end gap-1.5">
                <HelpTip content={SHANHAIBI_TOOLTIPS.thirdPersonAutoUpdateEllipsoidSize} />
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  className="h-6 rounded-[2px] px-2 text-[11px]"
                  onClick={() =>
                    onUpdateScene((prev) => {
                      const list = prev.cameras?.length ? prev.cameras : [createDefaultTwinCamera()]
                      const tpCfg = defaultThirdPersonPresetConfig(cam.presetAvatar)
                      return {
                        ...prev,
                        cameras: list.map((c) =>
                          c.id === cam.id
                            ? {
                                ...c,
                                collision: {
                                  enabled: true,
                                  gravity: c.collision?.gravity ?? tpCfg.gravity,
                                  jump: c.collision?.jump ?? true,
                                  lockPointer: Boolean(c.collision?.lockPointer),
                                  size: [...tpCfg.colliderSize] as TwinVector3,
                                },
                              }
                            : c,
                        ),
                        nodes: upsertCameraMetaProps(prev.nodes, cam.id, {
                          colliderOffset: [...tpCfg.colliderOffset],
                        }),
                      }
                    })
                  }
                >
                  自动更新碰撞检测大小
                </Button>
              </div>
            ) : groupName === "轻3D" ? (
              <div className="mt-1.5 flex flex-col gap-1.5 rounded-[2px] border border-border/70 bg-card/40 p-1.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-medium text-[var(--editor-text-regular)]">
                    预渲染快照 ({cam.fast3dSnapshots?.length ?? 0})
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    data-testid="light3d-prerender-current"
                    aria-label="预渲染当前视角"
                    className="h-5 gap-1 rounded-[2px] px-1.5 text-[10px]"
                    onClick={() => {
                      const captureFallback = () => {
                        if (typeof document === "undefined") return undefined
                        const el = document.querySelector<HTMLCanvasElement>(".editor-shell canvas, canvas")
                        if (el && el.width > 0 && el.height > 0) {
                          try {
                            const url = el.toDataURL("image/webp", 0.85)
                            if (url.startsWith("data:image/")) return url
                          } catch {
                            return undefined
                          }
                        }
                        return undefined
                      }
                      void Promise.resolve(onCaptureLight3dSnapshot?.() ?? captureFallback()).then(
                        (captured) => {
                          const dataUrl =
                            typeof captured === "string" &&
                            captured.startsWith("data:image/") &&
                            captured.length > 160
                              ? captured
                              : undefined
                          if (!dataUrl) {
                            if (typeof window !== "undefined") {
                              window.dispatchEvent(
                                new CustomEvent("dt:editor-toast", {
                                  detail: {
                                    message:
                                      "当前 3D 视口截图失败或画布尚未就绪，未生成轻 3D 预渲染快照",
                                  },
                                }),
                              )
                            }
                            return
                          }
                          const viewpoint = formatLight3dViewpoint({
                            position: [...pose.position],
                            target: [...pose.target],
                            fov: cam.fov ?? 45,
                          })
                          patchCamera((c) => {
                            const prevSnaps = c.fast3dSnapshots ?? []
                            const nextIndex = prevSnaps.length
                            const matchedPreset = (c.presets ?? []).find(
                              (p) =>
                                Math.hypot(
                                  p.position[0] - pose.position[0],
                                  p.position[1] - pose.position[1],
                                  p.position[2] - pose.position[2],
                                ) < 0.5 &&
                                Math.hypot(
                                  p.target[0] - pose.target[0],
                                  p.target[1] - pose.target[1],
                                  p.target[2] - pose.target[2],
                                ) < 0.5,
                            )
                            const snapName = matchedPreset?.name || `视角${nextIndex + 1}`
                            return {
                              ...c,
                              fast3dIndex: nextIndex,
                              light3dPrerenderUrl: dataUrl,
                              fast3dSnapshots: [
                                ...prevSnaps,
                                {
                                  name: snapName,
                                  images: [dataUrl],
                                  viewpoint,
                                },
                              ],
                            }
                          })
                        },
                      )
                    }}
                  >
                    <Sparkles className="size-2.5" aria-hidden="true" />
                    预渲染当前视角
                  </Button>
                </div>
                {(cam.fast3dSnapshots?.length ?? 0) > 0 && (
                  <div className="flex flex-col gap-1">
                    {(cam.fast3dSnapshots ?? []).map((snap, idx) => {
                      const activeIdx =
                        typeof cam.fast3dIndex === "number" && cam.fast3dIndex >= 0
                          ? cam.fast3dIndex
                          : 0
                      const isActiveSnap = activeIdx === idx
                      const thumbUrl = snap.images?.[0]
                      return (
                        <div
                          key={`${snap.name}-${idx}`}
                          className={cn(
                            "flex items-center gap-1.5 rounded-[2px] border px-1.5 py-1",
                            isActiveSnap
                              ? "border-primary/60 bg-primary/10"
                              : "border-border/60 bg-background/60",
                          )}
                        >
                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt={snap.name || `视角${idx + 1}`}
                              className="h-7 w-11 shrink-0 rounded-[2px] border border-border/60 object-cover"
                            />
                          ) : (
                            <div className="flex h-7 w-11 shrink-0 items-center justify-center rounded-[2px] border border-border/60 bg-muted text-[9px] text-muted-foreground">
                              无图
                            </div>
                          )}
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              const vp = parseLight3dViewpoint(snap.viewpoint)
                              patchCamera((c) => ({
                                ...c,
                                fast3dIndex: idx,
                                ...(thumbUrl ? { light3dPrerenderUrl: thumbUrl } : {}),
                                ...(vp
                                  ? {
                                      pose: {
                                        position: [...vp.position],
                                        target: [...vp.target],
                                      },
                                      ...(vp.fov !== undefined ? { fov: vp.fov } : {}),
                                    }
                                  : {}),
                              }))
                            }}
                            className="min-w-0 flex-1 truncate text-left text-[11px] font-medium text-foreground hover:text-primary"
                          >
                            {snap.name || `视角${idx + 1}`}
                          </button>
                          {isActiveSnap && (
                            <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[9px]">
                              生效
                            </Badge>
                          )}
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={disabled}
                            title="重新预渲染此视角"
                            aria-label={`重新预渲染-${snap.name || `视角${idx + 1}`}`}
                            onClick={() => {
                              const captureFallback = (): string | undefined => {
                                if (typeof document === "undefined") return undefined
                                const el = document.querySelector<HTMLCanvasElement>(
                                  ".editor-shell canvas, canvas",
                                )
                                if (el && el.width > 0 && el.height > 0) {
                                  try {
                                    const url = el.toDataURL("image/webp", 0.85)
                                    if (url.startsWith("data:image/")) return url
                                  } catch {
                                    return undefined
                                  }
                                }
                                return undefined
                              }
                              void Promise.resolve(
                                onCaptureLight3dSnapshot?.() ?? captureFallback(),
                              ).then((captured) => {
                                const dataUrl =
                                  typeof captured === "string" &&
                                  captured.startsWith("data:image/") &&
                                  captured.length > 160
                                    ? captured
                                    : undefined
                                if (!dataUrl) {
                                  if (typeof window !== "undefined") {
                                    window.dispatchEvent(
                                      new CustomEvent("dt:editor-toast", {
                                        detail: {
                                          message:
                                            "重新捕获 3D 视口快照失败，已保留原快照与视角",
                                        },
                                      }),
                                    )
                                  }
                                  return
                                }
                                const viewpoint = formatLight3dViewpoint({
                                  position: [...pose.position],
                                  target: [...pose.target],
                                  fov: cam.fov ?? 45,
                                })
                                patchCamera((c) => ({
                                  ...c,
                                  ...(isActiveSnap ? { light3dPrerenderUrl: dataUrl } : {}),
                                  fast3dSnapshots: (c.fast3dSnapshots ?? []).map((s, si) =>
                                    si === idx
                                      ? {
                                          ...s,
                                          images: [dataUrl],
                                          viewpoint,
                                        }
                                      : s,
                                  ),
                                }))
                              })
                            }}
                          >
                            <RotateCcw className="size-3 text-muted-foreground" aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={disabled}
                            aria-label={`删除轻3D快照-${snap.name || `视角${idx + 1}`}`}
                            onClick={() =>
                              patchCamera((c) => {
                                const nextSnaps = (c.fast3dSnapshots ?? []).filter(
                                  (_, si) => si !== idx,
                                )
                                const nextFastIdx =
                                  nextSnaps.length === 0
                                    ? -1
                                    : Math.min(
                                        Math.max(0, c.fast3dIndex ?? 0),
                                        nextSnaps.length - 1,
                                      )
                                return {
                                  ...c,
                                  fast3dSnapshots: nextSnaps,
                                  fast3dIndex: nextFastIdx,
                                  light3dPrerenderUrl:
                                    nextFastIdx >= 0
                                      ? nextSnaps[nextFastIdx]?.images?.[0] ?? ""
                                      : "",
                                }
                              })
                            }
                          >
                            <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            ) : null
          }
        />

        {(cam.kind === "walk" || cam.kind === "thirdPerson") && (
          <InspectorSection
            title="巡视路径"
            open={openSections["cam-walk-patrol"] ?? (cam.kind === "walk")}
            onOpenChange={(o) => setSectionOpen("cam-walk-patrol", o)}
            onReset={() => {
              setCsvDrafts((prev) => ({ ...prev, [walkDraftKey]: "" }))
              setWalkPatrolLoop((prev) => ({ ...prev, [cam.id]: false }))
              patchCamera((c) => ({ ...c, walkPath: [] }))
            }}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-1.5">
              <PropertyRow
                label="巡视路径"
                htmlFor={`twin-walk-path-${cam.id}`}
                disabled={disabled}
                stacked
              >
                <div className="mb-1 flex items-center justify-end">
                  <Badge variant="outline" className="h-4 px-1 text-[10px]">
                    {walkPath.length} 路径点
                  </Badge>
                </div>
                <Textarea
                  id={`twin-walk-path-${cam.id}`}
                  value={walkTextVal}
                  disabled={disabled}
                  aria-label="巡视路径"
                  rows={3}
                  placeholder={"x,y,z\n-8,3,8\n0,4,0\n8,3,-6"}
                  className="min-h-[60px] rounded-[2px] font-mono text-[11px]"
                  onChange={(e) => {
                    const raw = e.target.value
                    setCsvDrafts((prev) => ({ ...prev, [walkDraftKey]: raw }))
                    const parsed = parseWalkPathCsvLines(raw)
                    if (parsed.length > 0 || raw.trim().length === 0) {
                      patchCamera((c) => ({ ...c, walkPath: parsed }))
                    }
                  }}
                  onBlur={() => {
                    const parsed = parseWalkPathCsvLines(walkTextVal)
                    patchCamera((c) => ({ ...c, walkPath: parsed }))
                  }}
                />
              </PropertyRow>

              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => {
                    const last = walkPath[walkPath.length - 1] ?? pose.position
                    const next: TwinVector3[] = [...walkPath, [last[0] + 5, last[1], last[2]]]
                    setCsvDrafts((prev) => ({
                      ...prev,
                      [walkDraftKey]: formatWalkPathCsvLines(next),
                    }))
                    patchCamera((c) => ({ ...c, walkPath: next }))
                  }}
                >
                  添加路径点
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => {
                    const capturedPt: TwinVector3 = [
                      Number(pose.position[0].toFixed(2)),
                      Number(pose.position[1].toFixed(2)),
                      Number(pose.position[2].toFixed(2)),
                    ]
                    const next: TwinVector3[] = [...walkPath, capturedPt]
                    setCsvDrafts((prev) => ({
                      ...prev,
                      [walkDraftKey]: formatWalkPathCsvLines(next),
                    }))
                    patchCamera((c) => ({ ...c, walkPath: next }))
                  }}
                >
                  拾取当前视角为关键帧
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={isPlayingPatrol ? "secondary" : "default"}
                  disabled={
                    disabled ||
                    (Object.prototype.hasOwnProperty.call(csvDrafts, walkDraftKey)
                      ? parseWalkPathCsvLines(walkTextVal).length
                      : walkPath.length) < 2
                  }
                  onClick={() => {
                    const parsed = parseWalkPathCsvLines(walkTextVal)
                    const effectivePath = parsed.length > 0 ? parsed : walkPath
                    if (effectivePath.length < 2) return
                    setWalkPatrolPlaying((prev) => ({ ...prev, [cam.id]: true }))
                    patchCamera((c) => ({
                      ...c,
                      walkPath: effectivePath,
                      speed: Math.max(1, c.speed ?? 5),
                      ...(effectivePath.length >= 2
                        ? {
                            pose: {
                              position: [...effectivePath[0]!] as TwinVector3,
                              target: [...effectivePath[1]!] as TwinVector3,
                            },
                          }
                        : {}),
                    }))
                    onStartWalkPatrol?.(cam.id, isLoopPatrol)
                  }}
                >
                  播放巡视动画
                </Button>
              </div>
              {(Object.prototype.hasOwnProperty.call(csvDrafts, walkDraftKey)
                ? parseWalkPathCsvLines(walkTextVal).length
                : walkPath.length) < 2 && (
                <Alert variant="destructive" className="px-2.5 py-1.5 text-xs">
                  <AlertCircle className="size-3.5" aria-hidden="true" />
                  <AlertDescription className="text-[11px]">
                    至少需要 2 个路径点才能播放漫游巡视动画
                  </AlertDescription>
                </Alert>
              )}

              <PropertyRow
                label="循环巡视"
                htmlFor={`twin-walk-loop-${cam.id}`}
                disabled={disabled}
                roleDescriptor={{
                  optionKey: "walk-loop",
                  valueKind: "boolean",
                  currentValue: isLoopPatrol,
                  defaultValue: false,
                  onApplyValue: (val) =>
                    setWalkPatrolLoop((prev) => ({ ...prev, [cam.id]: Boolean(val) })),
                }}
                onReset={() => setWalkPatrolLoop((prev) => ({ ...prev, [cam.id]: false }))}
              >
                <Switch
                  id={`twin-walk-loop-${cam.id}`}
                  size="sm"
                  checked={isLoopPatrol}
                  disabled={disabled}
                  aria-label="循环巡视"
                  onCheckedChange={(checked) =>
                    setWalkPatrolLoop((prev) => ({ ...prev, [cam.id]: checked }))
                  }
                />
              </PropertyRow>
            </FieldGroup>
          </InspectorSection>
        )}

        <InspectorSection
          title="相机位姿"
          open={openSections["cam-pose"] ?? false}
          onOpenChange={(o) => setSectionOpen("cam-pose", o)}
          onReset={() =>
            patchCamera((c) => ({
              ...c,
              pose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
            }))
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-1.5">
            <PropertyRow label="相机位置 (m)" disabled={disabled} stacked>
              <div className="grid grid-cols-3 gap-1">
                {(["X", "Y", "Z"] as const).map((axis, idx) => (
                  <ValidatedNumberInput
                    key={`cam-pos-${axis}`}
                    id={`twin-cam-${cam.id}-pos-${idx}`}
                    value={Number(pose.position[idx].toFixed(2))}
                    min={-MAX_COORDINATE}
                    max={MAX_COORDINATE}
                    step={0.5}
                    disabled={disabled}
                    prefix={axis}
                    ariaLabel={`相机位置 ${axis}`}
                    onCommit={(val) =>
                      patchCamera((c) => {
                        const nextPos: TwinVector3 = [...(c.pose?.position ?? [11, 8.5, 13])]
                        nextPos[idx] = val
                        return {
                          ...c,
                          pose: {
                            position: nextPos,
                            target: c.pose?.target ?? [0, 0.7, 0],
                          },
                        }
                      })
                    }
                  />
                ))}
              </div>
            </PropertyRow>
            <PropertyRow label="观察目标 (m)" disabled={disabled} stacked>
              <div className="grid grid-cols-3 gap-1">
                {(["X", "Y", "Z"] as const).map((axis, idx) => (
                  <ValidatedNumberInput
                    key={`cam-target-${axis}`}
                    id={`twin-cam-${cam.id}-target-${idx}`}
                    value={Number(pose.target[idx].toFixed(2))}
                    min={-MAX_COORDINATE}
                    max={MAX_COORDINATE}
                    step={0.5}
                    disabled={disabled}
                    prefix={axis}
                    ariaLabel={`观察目标 ${axis}`}
                    onCommit={(val) =>
                      patchCamera((c) => {
                        const nextTarget: TwinVector3 = [...(c.pose?.target ?? [0, 0.7, 0])]
                        nextTarget[idx] = val
                        return {
                          ...c,
                          pose: {
                            position: c.pose?.position ?? [11, 8.5, 13],
                            target: nextTarget,
                          },
                        }
                      })
                    }
                  />
                ))}
              </div>
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  // --- Material Target (including `非水体材质` / `地形材质` proxy nodes) ---
  const proxyMaterialNode =
    effectiveTarget.kind === "node"
      ? (scene.nodes ?? []).find(
          (n) => n.id === effectiveTarget.id && typeof n.props?.proxyMaterialId === "string",
        )
      : undefined
  const resolvedMaterialTargetId =
    effectiveTarget.kind === "material"
      ? effectiveTarget.id
      : typeof proxyMaterialNode?.props?.proxyMaterialId === "string"
        ? proxyMaterialNode.props.proxyMaterialId
        : null
  if (resolvedMaterialTargetId) {
    const materials = scene.materials ?? []
    const mat = materials.find((m) => m.id === resolvedMaterialTargetId)
    if (!mat) {
      return (
        <div className="p-3 text-xs text-muted-foreground">
          未找到选中的材质，请在左侧材质列表中重新选择。
          <div className="mt-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onSelectTarget({ kind: "scene" })}
            >
              返回场景设置
            </Button>
          </div>
        </div>
      )
    }

    const refCount = countMaterialReferences(scene.nodes, scene.cuboids, mat.id)
    const schemaType =
      mat.kind === "water"
        ? "water-material"
        : mat.kind === "aoRegion"
          ? "ao-region"
          : "pbr-material"
    const matOpts = twinMaterialToOptions(mat)
    const isShallowWaterMat =
      mat.kind === "water" &&
      (mat.props?.isShallowWaterMaterial === true ||
        (scene.nodes ?? []).some(
          (n) => n.kind === "shallowWater" && n.materialId === mat.id,
        ))
    const isSurfaceWaterV2Mat =
      mat.kind === "water" &&
      (mat.props?.isSurfaceWaterV2 === true ||
        isShallowWaterMat ||
        (scene.nodes ?? []).some(
          (n) =>
            n.materialId === mat.id &&
            (n.kind === "water" || n.kind === "shallowWater" || n.kind === "materialBrush"),
        ))
    const rawMatDefs = enrichDynamicPieceDefs(kitPieceOptionDefinitionsFor(schemaType), matOpts)
    const SURFACE_WATER_REFLECTION_KEYS = new Set([
      "ssr-enabled",
      "ssr-distance",
      "force-depth-write-when-reflect",
      "reflection-color",
      "reflection-texture",
      "reflection-texture-rotationY",
      "reflection-intensity",
      "diffuse-intensity",
      "reflection-at-daytime",
      "compute-irradiance-fragment",
      "reflection-box",
      "reflection-box-size",
      "f0-factor",
      "reflectance-color",
      "reflectance-texture",
      "reflectance-texture-uvScale",
      "reflectance-texture-uvOffset",
      "reflectance-texture-uvSet",
      "specular-intensity",
    ])
    const SURFACE_WATER_NORMAL_KEYS = new Set([
      "bump-texture",
      "bump-texture-uvScale",
      "bump-texture-uvOffset",
      "bump-texture-uvSet",
      "bump-texture-level",
      "bump-texture-space",
      "bump-texture-animation-speed",
      "bump-texture-rotation",
      "use-flowmap",
      "flowmap",
      "flowmap-uvScale",
      "flowmap-uvOffset",
      "bump-texture-mix-level",
    ])
    const SURFACE_WATER_WAVE_BASIC_KEYS = new Set([
      "waveshape-type",
      "water-type",
      "use-vertex-displacement",
      "crest-foam-strength",
      "bankside-foam-strength",
      "bankside-foam-thickness",
      "wave-strength",
      "refraction-color",
      "scattering-color",
      "absorption-distance",
    ])
    const SHALLOW_WATER_BASIC_KEYS = new Set([
      "enable-foam",
      "refraction-color",
      "scattering-color",
      "absorption-distance",
    ])
    const PROXY_PBR_EXCLUDED_KEYS = new Set([
      "independent-origin-enable",
      "origin-current",
      "independent-origin-point",
      "child-selection-exclusive",
      "material-lib",
      "albedo-color",
      "albedo-texture",
      "albedo-video-style",
      "loop-start-time",
      "protocal-type",
      "hls-address",
      "rtsp-address",
      "flv-address",
      "rtsp-transport-protocol",
      "albedo-texture-text",
      "albedo-texture-text-font",
      "albedo-texture-text-repeat",
      "albedo-texture-canvas-widget",
      "albedo-texture-widget",
      "albedo-texture-uvSet",
      "albedo-texture-has-alpha",
      "bump-texture",
      "bump-texture-uvSet",
      "bump-texture-space",
    ])
    const PROXY_PBR_ALWAYS_VISIBLE_KEYS = new Set([
      "albedo-texture-uvScale",
      "albedo-texture-uvOffset",
      "albedo-texture-level",
      "bump-texture-uvScale",
      "bump-texture-uvOffset",
      "bump-texture-level",
    ])
    const waterWaveshapeMode = asStr(matOpts["waveshape-type"]) ?? "gerstner"
    const defs = isSurfaceWaterV2Mat
      ? rawMatDefs.filter((d) => {
          if (isShallowWaterMat) {
            return (
              SHALLOW_WATER_BASIC_KEYS.has(d.key) ||
              SURFACE_WATER_REFLECTION_KEYS.has(d.key) ||
              d.key === "wireframe"
            )
          }
          if (waterWaveshapeMode === "normalMap") {
            return (
              SURFACE_WATER_WAVE_BASIC_KEYS.has(d.key) ||
              SURFACE_WATER_NORMAL_KEYS.has(d.key) ||
              SURFACE_WATER_REFLECTION_KEYS.has(d.key) ||
              d.key === "wireframe"
            )
          }
          return (
            SURFACE_WATER_WAVE_BASIC_KEYS.has(d.key) ||
            SURFACE_WATER_REFLECTION_KEYS.has(d.key) ||
            d.key === "wireframe"
          )
        })
      : proxyMaterialNode && schemaType === "pbr-material"
        ? rawMatDefs
            .filter((d) => !PROXY_PBR_EXCLUDED_KEYS.has(d.key))
            .map((d) =>
              PROXY_PBR_ALWAYS_VISIBLE_KEYS.has(d.key) ? { ...d, visibleWhen: undefined } : d,
            )
        : schemaType === "pbr-material" && !rawMatDefs.some((d) => d.key === "alphaCutOff")
          ? [
              ...rawMatDefs,
              {
                key: "alphaCutOff",
                label: "裁切阈值",
                group: "透明度",
                tab: "style",
                type: "number",
                defaultValue: 0.5,
                min: 0,
                max: 1,
                step: 0.01,
              } satisfies KitOptionDefinition,
            ]
          : rawMatDefs
    const { groups: rawMatGroups, defsMap } = groupDefinitions(defs, matOpts)
    const SURFACE_WATER_GROUP_ORDER = ["基础设置", "法线", "反射", "调试"]
    const groups = isSurfaceWaterV2Mat
      ? [
          ...SURFACE_WATER_GROUP_ORDER.map((name) =>
            rawMatGroups.find((g) => g.group === name),
          ).filter((g): g is KitOptionGroup => Boolean(g)),
          ...rawMatGroups.filter((g) => !SURFACE_WATER_GROUP_ORDER.includes(g.group)),
        ]
      : rawMatGroups

    const patchMaterial = (updater: (prevMat: TwinMaterialDef) => TwinMaterialDef) => {
      onUpdateScene((prev) => {
        let updatedMat: TwinMaterialDef | undefined
        const nextMaterials = (prev.materials ?? []).map((item) => {
          if (item.id !== mat.id) return item
          updatedMat = updater(item)
          return updatedMat
        })
        const nextWaveshape =
          updatedMat?.kind === "water" ? updatedMat.water?.waveshapeType : undefined
        const prevWave = mat.kind === "water" ? mat.water?.waveshapeType : undefined
        const nextWave =
          nextWaveshape === "fft"
            ? "fft"
            : nextWaveshape === "gerstner" || nextWaveshape === "normalMap"
              ? "gerstner"
              : undefined
        const shouldSyncWave = Boolean(nextWave && nextWaveshape !== prevWave)
        const shouldSyncShallowMat = Boolean(
          isShallowWaterMat && updatedMat?.kind === "water" && updatedMat.water,
        )
        const shouldSyncProxyName = Boolean(
          proxyMaterialNode && updatedMat && updatedMat.name !== mat.name,
        )
        const shallowMatPatch =
          shouldSyncShallowMat && updatedMat?.water
            ? {
                foamEnabled: updatedMat.water.foamEnabled ?? true,
                "enable-foam": updatedMat.water.foamEnabled ?? true,
                refractionColor: updatedMat.water.refractionColor ?? "#008099",
                "refraction-color": updatedMat.water.refractionColor ?? "#008099",
                scatterColor: updatedMat.water.scatterColor ?? "#338c8c",
                "scatter-color": updatedMat.water.scatterColor ?? "#338c8c",
                maxTransparentDepth: updatedMat.water.maxTransparentDepth ?? 15,
                "max-transparent-depth": updatedMat.water.maxTransparentDepth ?? 15,
              }
            : null
        const nextNodes =
          shouldSyncWave || shouldSyncShallowMat || shouldSyncProxyName
            ? (prev.nodes ?? []).map((n) => {
                if (proxyMaterialNode && n.id === proxyMaterialNode.id && updatedMat) {
                  return { ...n, name: updatedMat.name }
                }
                if (shouldSyncWave && nextWave && n.kind === "water" && n.materialId === mat.id) {
                  return {
                    ...n,
                    props: {
                      ...n.props,
                      waveKind: nextWave,
                      waveType: nextWave,
                    },
                  }
                }
                if (shallowMatPatch && n.kind === "shallowWater" && n.materialId === mat.id) {
                  return {
                    ...n,
                    props: {
                      ...n.props,
                      ...shallowMatPatch,
                    },
                  }
                }
                return n
              })
            : prev.nodes
        const nextCuboids =
          shouldSyncWave || shouldSyncShallowMat
            ? (prev.cuboids ?? []).map((c) => {
                const rec = c as EditableLayer
                if (rec.materialId !== mat.id) return rec
                return {
                  ...rec,
                  nodeExt: {
                    ...rec.nodeExt,
                    ...(shouldSyncWave && nextWave ? { waveKind: nextWave, waveType: nextWave } : {}),
                    ...shallowMatPatch,
                  },
                }
              })
            : prev.cuboids
        return {
          ...prev,
          materials: nextMaterials,
          ...(nextNodes !== prev.nodes ? { nodes: nextNodes } : {}),
          ...(nextCuboids !== prev.cuboids ? { cuboids: nextCuboids } : {}),
        }
      })
    }

    const boundNodes = listNodesUsingMaterial(scene.nodes, mat.id)
    const removable = isMaterialRemovable(mat, scene.nodes)

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <div className="element-info flex flex-col gap-1 border-b border-border bg-background px-3 py-2.5">
          <div className="flex items-center justify-between gap-1.5">
            <span
              className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground"
              title={mat.name}
            >
              {mat.name}
            </span>
            {mat.kind === "water" && (
              <a
                href="https://www.shanhaibi.com/docs/v1/gm17ptb54wr6vaps/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded-[2px] bg-primary px-1.5 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90"
              >
                查看教程
              </a>
            )}
            <span className="shrink-0 text-[11px] text-muted-foreground">引用 {refCount}</span>
            {onDeleteTarget && removable && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label="删除材质"
                onClick={() => onDeleteTarget({ kind: "material", id: mat.id })}
              >
                <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </Button>
            )}
          </div>
          <span className="text-[11px] leading-4 text-muted-foreground">
            {proxyMaterialNode
              ? `${proxyMaterialNode.name} | v4.7.14`
              : `${isShallowWaterMat ? "浅水模拟材质" : mat.kind === "water" ? "水体材质" : "PBR材质"} | v4.7.14`}
          </span>
          <Select
            value={mat.kind === "water" ? "water" : "pbr"}
            disabled={
              disabled ||
              Boolean(mat.props?.isSurfaceWaterV2) ||
              Boolean(mat.props?.isSurfaceProxyMaterial) ||
              Boolean(proxyMaterialNode)
            }
            onValueChange={(nextKind) =>
              patchMaterial((m) =>
                applyMaterialOptionPatch(m, "material-lib", nextKind === "water" ? "lake" : "origin"),
              )
            }
          >
            <SelectTrigger
              size="sm"
              aria-label="材质类型"
              className="h-6 w-full rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="pbr" className="text-xs">PBR 通用材质</SelectItem>
              <SelectItem value="water" className="text-xs">水体材质</SelectItem>
            </SelectContent>
          </Select>
          {mat.kind === "pbr" && (
            <div className="flex flex-wrap items-center justify-end gap-1 pt-0.5">
              {proxyMaterialNode && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  className="h-6 rounded-[2px] px-2 text-[11px]"
                  onClick={() => {
                    let createdId: string | null = null
                    let errMsg: string | null = null
                    onUpdateScene((prev) => {
                      const res = appendTerrainMaterialLayer(prev, proxyMaterialNode.id)
                      if (!res.ok) {
                        errMsg = res.error
                        return prev
                      }
                      createdId = res.createdLayerId
                      return res.nextScene
                    })
                    if (createdId) {
                      onSelectTarget({ kind: "node", id: createdId })
                    } else if (errMsg && typeof window !== "undefined") {
                      window.dispatchEvent(
                        new CustomEvent("dt:editor-toast", { detail: { message: errMsg } }),
                      )
                    }
                  }}
                >
                  <Plus className="mr-1 size-3 text-emerald-400" aria-hidden="true" />
                  添加材质层
                </Button>
              )}
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                className="h-6 rounded-[2px] px-2 text-[11px]"
                onClick={() => {
                  patchMaterial((m) => normalizeMaxDccMaterialDef(m, false).material)
                  if (typeof window !== "undefined") {
                    window.dispatchEvent(
                      new CustomEvent("dt:editor-toast", {
                        detail: { message: "已将当前材质参数归一化为标准 PBR（IOR / 粗糙度 / 金属度）" },
                      }),
                    )
                  }
                }}
              >
                <Sparkles className="size-3 text-amber-400" data-icon="inline-start" aria-hidden="true" />
                MAX转标准PBR材质
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                className="h-6 rounded-[2px] px-2 text-[11px]"
                title="下载 3ds Max MaxScript（.ms），在 3ds Max 中运行可将 V-Ray / Corona / Standard 材质一键转为 PhysicalMaterial PBR 后导出 GLB"
                onClick={() => {
                  const scriptText = generateMaxToPbrMaxScript()
                  const blob = new Blob([scriptText], { type: "text/plain;charset=utf-8" })
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement("a")
                  a.href = url
                  a.download = "shanhaibi_max_to_pbr.ms"
                  document.body.appendChild(a)
                  a.click()
                  document.body.removeChild(a)
                  URL.revokeObjectURL(url)
                  if (typeof window !== "undefined") {
                    window.dispatchEvent(
                      new CustomEvent("dt:editor-toast", {
                        detail: {
                          message:
                            "已下载 shanhaibi_max_to_pbr.ms：请在 3ds Max 运行该脚本转 PhysicalMaterial 后导出 GLB",
                        },
                      }),
                    )
                  }
                }}
              >
                <Download data-icon="inline-start" aria-hidden="true" />
                下载 3ds Max 脚本 (.ms)
              </Button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[11px]">
            <span className="shrink-0 text-muted-foreground">使用该材质的组件：</span>
            {boundNodes.length === 0 ? (
              <span className="text-muted-foreground/80">暂无关联组件</span>
            ) : (
              boundNodes.map((bn) => (
                <Button
                  key={bn.id}
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={disabled}
                  onClick={() => {
                    onTwinSubTabChange?.("scene")
                    onSelectTarget({ kind: "node", id: bn.id })
                  }}
                  className="h-5 max-w-[140px] truncate rounded-[2px] px-1.5 text-[10px]"
                >
                  {bn.name || bn.id}
                </Button>
              ))
            )}
          </div>
        </div>

        <SchemaGroupList
          idPrefix={`twin-mat-${mat.id}`}
          schemaType={schemaType}
          groups={groups}
          defsMap={defsMap}
          options={matOpts}
          disabled={disabled}
          openSections={openSections}
          onToggleSection={setSectionOpen}
          onPatch={(key, val) => patchMaterial((m) => applyMaterialOptionPatch(m, key, val))}
        />
      </div>
    )
  }

  // --- Node or Cuboid Target ---
  const targetId = effectiveTarget.id
  const matchedNode =
    effectiveTarget.kind === "node"
      ? (scene.nodes ?? []).find((n) => n.id === targetId)
      : (scene.nodes ?? []).find(
          (n) => n.id === targetId || n.props?.sourceLayerId === targetId,
        )
  const pairedLayerId =
    effectiveTarget.kind === "cuboid"
      ? targetId
      : typeof matchedNode?.props?.sourceLayerId === "string"
        ? matchedNode.props.sourceLayerId
        : undefined
  const matchedCuboid =
    (selectedLayer && (selectedLayer.id === targetId || selectedLayer.id === pairedLayerId)
      ? selectedLayer
      : undefined) ??
    ((scene.cuboids ?? []).find(
      (c) => c.id === (pairedLayerId ?? targetId),
    ) as EditableLayer | undefined)

  if (!matchedNode && !matchedCuboid) {
    return (
      <div className="p-3 text-xs text-muted-foreground">
        当前未选中任何三维对象。
        <div className="mt-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onSelectTarget({ kind: "scene" })}
          >
            查看场景设置
          </Button>
        </div>
      </div>
    )
  }

  const effectiveLayerId = matchedCuboid?.id ?? pairedLayerId
  const displayName = matchedNode?.name ?? matchedCuboid?.name ?? "三维对象"
  const isVisible = matchedNode ? matchedNode.visible !== false : !matchedCuboid?.hidden
  const isLocked = Boolean(matchedCuboid?.locked)
  const displayCenter: TwinVector3 =
    effectiveLayerId && liveTransform?.id === effectiveLayerId
      ? liveTransform.center
      : matchedCuboid
        ? matchedCuboid.center
        : (matchedNode?.position ?? [0, 0, 0])
  const displaySize: TwinVector3 =
    effectiveLayerId && liveTransform?.id === effectiveLayerId
      ? liveTransform.size
      : matchedCuboid
        ? matchedCuboid.size
        : (matchedNode?.scale ?? [1, 1, 1])
  const isLiveTarget = Boolean(
    liveTransform &&
      (liveTransform.id === effectiveLayerId ||
        (matchedNode && liveTransform.id === matchedNode.id)),
  )
  const displayRotationEuler: Vector | undefined =
    isLiveTarget && liveTransform?.rotationEuler ? liveTransform.rotationEuler : undefined
  const displayRotationY = displayRotationEuler
    ? displayRotationEuler[1]
    : isLiveTarget && liveTransform?.rotation !== undefined
      ? liveTransform.rotation
      : matchedCuboid
        ? (matchedCuboid.rotation ?? 0)
        : (matchedNode?.rotationDeg?.[1] ?? 0)

  const nodeKind: TwinNodeKind = matchedNode
    ? matchedNode.kind
    : inferNodeKindFromLayer(matchedCuboid!)
  const nodeProps = matchedNode?.props ?? matchedCuboid?.nodeExt
  const schemaType =
    matchedNode && isLightsFolderNode(matchedNode)
      ? "volumetric-layer"
      : resolve3dNodeSchemaType(nodeKind, nodeProps)

  const baseSyntheticNode: TwinSceneNode = matchedNode ?? {
    id: matchedCuboid!.id,
    name: displayName,
    kind: nodeKind,
    visible: !matchedCuboid!.hidden,
    position: matchedCuboid!.center,
    scale: matchedCuboid!.size,
    rotationDeg: [
      matchedCuboid!.rotateX ?? 0,
      matchedCuboid!.rotation ?? 0,
      matchedCuboid!.rotateY ?? 0,
    ],
    materialId: matchedCuboid!.materialId,
    castShadows:
      typeof matchedCuboid!.nodeExt?.castShadows === "boolean"
        ? matchedCuboid!.nodeExt.castShadows
        : matchedCuboid!.presetId === "3d-ground"
          ? false
          : true,
    receiveShadows:
      typeof matchedCuboid!.nodeExt?.receiveShadows === "boolean"
        ? matchedCuboid!.nodeExt.receiveShadows
        : true,
    opacity: matchedCuboid!.opacity,
    props: matchedCuboid!.nodeExt,
  }
  const syntheticNode: TwinSceneNode = isLiveTarget
    ? {
        ...baseSyntheticNode,
        position: liveTransform!.center,
        ...(displayRotationEuler ? { rotationDeg: displayRotationEuler } : {}),
      }
    : baseSyntheticNode

  const materialId = matchedNode?.materialId ?? matchedCuboid?.materialId ?? ""
  const materials = scene.materials ?? []
  const linkedMaterial = materials.find((m) => m.id === materialId)

  const nodeOpts = twinNodeToSchemaOptions(syntheticNode)
  if (nodeKind === "water" && linkedMaterial?.water) {
    if (nodeProps?.["foam-width"] === undefined && nodeProps?.foamWidth === undefined) {
      nodeOpts["foam-width"] = linkedMaterial.water.foamWidth ?? 0.6
    }
    if (nodeProps?.["flow-dir"] === undefined && nodeProps?.flowDir === undefined) {
      nodeOpts["flow-dir"] = linkedMaterial.water.flowDir ?? [1, 0]
    }
  }

  const rawNodeDefsBase = kitPieceOptionDefinitionsFor(schemaType)
  const rawNodeDefsWithPoly =
    schemaType === "polygon-plane" && !rawNodeDefsBase.some((d) => d.key === "polygon-points")
      ? [
          ...rawNodeDefsBase,
          {
            key: "polygon-points",
            label: "顶点列表",
            group: "几何参数",
            tab: "style",
            type: "text",
            defaultValue: "",
          } satisfies KitOptionDefinition,
        ]
      : rawNodeDefsBase
  const physicsCapable = isPhysicsCapableGw(syntheticNode)
  const ancestorPhysicsLocked = hasAncestorEnablePhysics(syntheticNode, scene.nodes ?? [])
  const unboundConstraintLocked = hasUnboundConstraintChild(syntheticNode, scene.nodes ?? [])
  const physicsEnabledNow = isPhysicsEnabledOnNode(syntheticNode)
  const physicsMeshShapeAllowed = isMeshForPhysicsShape(syntheticNode)
  const fallbackPhysicsDefs: KitOptionDefinition[] = [
    { key: "enable-physics", label: "启用物理仿真", group: "物理仿真", tab: "style", type: "boolean", defaultValue: false },
    { key: "dynamic", label: "是否动态", tooltip: SHANHAIBI_TOOLTIPS.physicsDynamic, group: "物理仿真", tab: "style", type: "boolean", defaultValue: true, visibleWhen: { key: "enable-physics", equals: true } },
    { key: "disable-sync", label: "禁用同步", tooltip: SHANHAIBI_TOOLTIPS.physicsDisableSync, group: "物理仿真", tab: "style", type: "boolean", defaultValue: true, visibleWhen: { key: "enable-physics", equals: true } },
    { key: "mass", label: "质量", group: "物理仿真", tab: "style", type: "number", defaultValue: 0, min: 0, max: 10000, step: 0.5, visibleWhen: { key: "enable-physics", equals: true } },
    {
      key: "shape",
      label: "形状",
      group: "物理仿真",
      tab: "style",
      type: "select",
      defaultValue: "box",
      options: [
        { label: "盒子", value: "box" },
        { label: "凸包", value: "convex-hull" },
        { label: "网格", value: "mesh" },
      ],
      visibleWhen: { key: "enable-physics", equals: true },
    },
  ]
  const rawNodeDefs =
    physicsCapable && !rawNodeDefsWithPoly.some((d) => d.key === "enable-physics")
      ? [...rawNodeDefsWithPoly, ...fallbackPhysicsDefs]
      : rawNodeDefsWithPoly
  const cameras = scene.cameras?.length ? scene.cameras : [createDefaultTwinCamera()]
  const activeCameraPose: TwinCameraPose | undefined =
    cameras.find((c) => c.id === scene.sceneSettings?.mainCameraId)?.pose ??
    cameras[0]?.pose ??
    (scene as TwinSceneDocument & { camera?: TwinCameraPose }).camera
  const isWebMercatorProjection = (asStr(nodeOpts.projection) ?? "webMercator") === "webMercator"
  const enrichedNodeDefs = enrichDynamicPieceDefs(rawNodeDefs, nodeOpts, targetId)
  const nodeDefs = enrichedNodeDefs
    .filter((def) => {
      if (schemaType === "animation" && def.key === "target-id") {
        return false
      }
      if (def.group === "物理仿真") {
        if (!physicsCapable) return false
        if (def.key === "disable-sync" && !physicsEnabledNow) return false
      }
      return true
    })
    .map((def) => {
      if (def.group === "物理仿真" && def.key === "shape" && !physicsMeshShapeAllowed && def.options) {
        return {
          ...def,
          options: def.options.filter(
            (opt) => opt.value !== "convex-hull" && opt.value !== "convexHull" && opt.value !== "mesh",
          ),
        }
      }
    if (
      def.key === "check-target" ||
      def.key === "check-camera" ||
      def.key === "check-frustum-camera"
    ) {
      return {
        ...def,
        options: [
          { label: "主相机", value: "__main__" },
          ...cameras.map((c) => ({ label: c.name || c.id, value: c.id })),
        ],
      }
    }
    if (def.key === "targetMaterialId") {
      const matOpts = [
        { label: "默认", value: "" },
        ...materials.map((m) => ({ label: `${m.name || m.id} (${m.kind})`, value: m.id })),
      ]
      return {
        ...def,
        options: matOpts,
      }
    }
    if (def.key === "origin-current") {
      const woPresets = scene.sceneSettings?.worldOrigin?.presets ?? []
      return {
        ...def,
        options:
          woPresets.length > 0
            ? woPresets.map((p, i) => ({ label: p.name || `位置${i + 1}`, value: i }))
            : [{ label: "位置1", value: 0 }],
      }
    }
    if ((def.key === "southDeg" || def.key === "northDeg") && isWebMercatorProjection) {
      return {
        ...def,
        min: -85,
        max: 85,
      }
    }
    if (
      schemaType === "animation" &&
      Boolean(nodeProps?.totalFramesLocked || nodeProps?.isLibraryModel)
    ) {
      if (def.key === "play-animation") {
        const defaultPlay =
          typeof nodeProps?.defaultPlayAnimation === "boolean"
            ? nodeProps.defaultPlayAnimation
            : true
        return { ...def, defaultValue: defaultPlay }
      }
      const lockedMax = asNum(nodeOpts["animation-count-frame"], 0)
      if (lockedMax > 0) {
        if (def.key === "animation-count-frame") {
          return { ...def, defaultValue: lockedMax }
        }
        if (def.key === "animation-from") {
          return { ...def, min: 0, max: lockedMax }
        }
        if (def.key === "animation-to") {
          return { ...def, defaultValue: lockedMax, min: 0, max: lockedMax }
        }
      }
    }
    return def
  })
  const isPureGroundPlaneNode = schemaType === "ground" && !matchedCuboid
  const isNativeShanhaibiSurfaceNode =
    schemaType === "water" ||
    schemaType === "shallow-water" ||
    schemaType === "water-producer" ||
    schemaType === "terrain" ||
    schemaType === "material-brush" ||
    schemaType === "terrain-material-layer"
  const isNativeShanhaibiLightNode =
    schemaType === "volumetric-spot-light" ||
    schemaType === "point-light" ||
    schemaType === "volumetric-layer"
  const isNativeShanhaibiSchemaNode =
    isNativeShanhaibiSurfaceNode || isNativeShanhaibiLightNode
  const { groups: rawNodeGroups, defsMap: nodeDefsMap } = groupDefinitions(
    nodeDefs,
    nodeOpts,
    isPureGroundPlaneNode || isNativeShanhaibiSchemaNode ? undefined : NODE_TRANSFORM_SKIP_KEYS,
  )
  const priorityNodeGroupSet = new Set(["平面", "裁切平面", "几何参数", "光源参数", "体积光源", "模型设置"])
  const shanhaibiGroundGroupOrder = [
    "基础设置",
    "平面",
    "裁切平面",
    "变换",
    "面板",
    "物理仿真",
    "空间位置检测",
  ]
  const shanhaibiTerrainGroupOrder = [
    "基础设置",
    "地形",
    "变换",
    "面板",
    "物理仿真",
    "空间位置检测",
  ]
  const shanhaibiLightGroupOrder =
    schemaType === "volumetric-layer"
      ? ["基础设置", "辅助"]
      : ["基础设置", "体积光源", "变换", "物理仿真", "空间位置检测"]
  const nodeGroups = isPureGroundPlaneNode
    ? [
        ...shanhaibiGroundGroupOrder
          .map((name) => rawNodeGroups.find((g) => g.group === name))
          .filter((g): g is KitOptionGroup => Boolean(g)),
        ...rawNodeGroups.filter(
          (g) =>
            !shanhaibiGroundGroupOrder.includes(g.group) &&
            g.group !== "数据关联" &&
            g.group !== "关联绑定",
        ),
      ]
    : schemaType === "terrain"
      ? [
          ...shanhaibiTerrainGroupOrder
            .map((name) => rawNodeGroups.find((g) => g.group === name))
            .filter((g): g is KitOptionGroup => Boolean(g)),
          ...rawNodeGroups.filter(
            (g) =>
              !shanhaibiTerrainGroupOrder.includes(g.group) &&
              g.group !== "数据关联" &&
              g.group !== "关联绑定",
          ),
        ]
      : isNativeShanhaibiLightNode
      ? [
          ...shanhaibiLightGroupOrder
            .map((name) => rawNodeGroups.find((g) => g.group === name))
            .filter((g): g is KitOptionGroup => Boolean(g)),
          ...rawNodeGroups.filter(
            (g) =>
              !shanhaibiLightGroupOrder.includes(g.group) &&
              g.group !== "数据关联" &&
              g.group !== "关联绑定" &&
              g.group !== "relationship",
          ),
        ]
      : [
          ...rawNodeGroups.filter((g) => priorityNodeGroupSet.has(g.group)),
          ...rawNodeGroups.filter((g) => !priorityNodeGroupSet.has(g.group)),
        ]

  const commitLayerAndNodePatch = (opts: {
    layerPatch?: Partial<EditableLayer>
    nodeExtPatch?: Record<string, unknown>
    nodeUpdater?: (node: TwinSceneNode) => TwinSceneNode
    sceneUpdater?: (prev: TwinSceneDocument) => TwinSceneDocument
  }) => {
    if (effectiveLayerId && (opts.layerPatch || opts.nodeExtPatch) && onUpdateLayer) {
      const mergedLayerPatch: Partial<EditableLayer> = {
        ...opts.layerPatch,
        ...(opts.nodeExtPatch
          ? { nodeExt: { ...matchedCuboid?.nodeExt, ...opts.layerPatch?.nodeExt, ...opts.nodeExtPatch } }
          : {}),
      }
      onUpdateLayer(effectiveLayerId, mergedLayerPatch)
    }
    onUpdateScene((prev) => {
      let nextCuboids = prev.cuboids
      if (effectiveLayerId && (opts.layerPatch || opts.nodeExtPatch) && Array.isArray(prev.cuboids)) {
        nextCuboids = prev.cuboids.map((c) => {
          if (c.id !== effectiveLayerId) return c
          return {
            ...c,
            ...opts.layerPatch,
            ...(opts.nodeExtPatch
              ? {
                  nodeExt: {
                    ...(c as EditableLayer).nodeExt,
                    ...opts.layerPatch?.nodeExt,
                    ...opts.nodeExtPatch,
                  },
                }
              : {}),
          }
        })
      }
      let nextNodes = prev.nodes
      if (matchedNode && opts.nodeUpdater && Array.isArray(prev.nodes)) {
        nextNodes = prev.nodes.map((n) =>
          n.id === matchedNode.id ? opts.nodeUpdater!(n) : n,
        )
      }
      const nextDoc: TwinSceneDocument = {
        ...prev,
        ...(nextCuboids !== prev.cuboids ? { cuboids: nextCuboids } : {}),
        ...(nextNodes !== prev.nodes ? { nodes: nextNodes } : {}),
      }
      const afterUpdater = opts.sceneUpdater ? opts.sceneUpdater(nextDoc) : nextDoc
      const afterWater =
        matchedNode?.props?.kitPieceType === "water-producer" && opts.nodeUpdater
          ? syncShallowWaterFromProducerNode(afterUpdater, matchedNode.id)
          : afterUpdater
      return matchedNode && isPlottingNode(matchedNode) && opts.nodeUpdater && Array.isArray(afterWater.nodes)
        ? syncPlottingManagerPayloads(afterWater)
        : afterWater
    })
  }

  const commitNodeName = (nextName: string) => {
    const autoMatId = effectiveLayerId ? `mat-${effectiveLayerId}` : ""
    const cleanNextBase = nextName.replace(/\s*\([^)]*\)\s*$/, "").trim() || nextName
    commitLayerAndNodePatch({
      layerPatch: { name: nextName },
      nodeUpdater: (n) => ({ ...n, name: nextName }),
      sceneUpdater:
        autoMatId && materialId === autoMatId && cleanNextBase
          ? (prevDoc) => ({
              ...prevDoc,
              materials: (prevDoc.materials ?? []).map((m) =>
                m.id === autoMatId ? { ...m, name: `${cleanNextBase}材质` } : m,
              ),
            })
          : undefined,
    })
  }

  const commitPropsPatch = (
    propPatch: Record<string, unknown>,
    extPatch?: Record<string, unknown>,
    sceneUpdater?: (prev: TwinSceneDocument) => TwinSceneDocument,
  ) => {
    commitLayerAndNodePatch({
      layerPatch: matchedCuboid
        ? {
            nodeExt: {
              ...matchedCuboid.nodeExt,
              ...propPatch,
              ...extPatch,
            },
          }
        : undefined,
      nodeUpdater: (n) => ({
        ...n,
        props: {
          ...n.props,
          ...propPatch,
          ...extPatch,
        },
      }),
      sceneUpdater:
        sceneUpdater ??
        (nodeKind === "shallowWater" && propPatch.outflowPoints !== undefined && matchedNode
          ? (doc) => syncShallowWaterProducersFromOutflow(doc, matchedNode.id, propPatch.outflowPoints)
          : undefined),
    })
  }

  const isNonDefaultState = Boolean(activeStateId && activeStateId !== "default")
  const stateVisibleKey = `state:${activeStateId}:visible`
  const stateMaterialKey = `state:${activeStateId}:materialId`
  const stateColorKey = `state:${activeStateId}:color`
  const stateOpacityKey = `state:${activeStateId}:opacity`
  const effectiveVisible =
    isNonDefaultState && typeof nodeProps?.[stateVisibleKey] === "boolean"
      ? Boolean(nodeProps[stateVisibleKey])
      : isVisible
  const effectiveMaterialId =
    isNonDefaultState && typeof nodeProps?.[stateMaterialKey] === "string"
      ? (nodeProps[stateMaterialKey] as string)
      : materialId
  const effectiveColorHex =
    isNonDefaultState && typeof nodeProps?.[stateColorKey] === "string"
      ? (nodeProps[stateColorKey] as string)
      : matchedCuboid
        ? colorHex(matchedCuboid.color)
        : asStr(nodeProps?.color) ?? "#38bdf8"
  const effectiveOpacity =
    isNonDefaultState && typeof nodeProps?.[stateOpacityKey] === "number"
      ? (nodeProps[stateOpacityKey] as number)
      : (matchedNode?.opacity ?? matchedCuboid?.opacity ?? 1)

  const transformDisabled = disabled || isLocked

  const clipTargetId = asStr(nodeOpts["affect-targets"]) ?? ""
  const clipTargetNode = clipTargetId
    ? (scene.nodes ?? []).find(
        (n) => n.id === clipTargetId || n.props?.sourceLayerId === clipTargetId,
      )
    : undefined
  const clipTargetCuboid = clipTargetId
    ? (scene.cuboids ?? []).find((c) => c.id === clipTargetId)
    : undefined
  const clipTargetIsTransformGroup = Boolean(
    clipTargetId &&
      (clipTargetNode?.kind === "transformGroup" ||
        (clipTargetCuboid &&
          (("nodeKind" in clipTargetCuboid && clipTargetCuboid.nodeKind === "transformGroup") ||
            ("nodeExt" in clipTargetCuboid &&
              typeof clipTargetCuboid.nodeExt === "object" &&
              clipTargetCuboid.nodeExt !== null &&
              "kind" in clipTargetCuboid.nodeExt &&
              clipTargetCuboid.nodeExt.kind === "transformGroup")))),
  )
  const polygonPointsCount = parsePolygonPointsText(
    nodeProps?.polygonPoints ?? nodeOpts["polygon-points"],
  ).length
  const isOver1kmOriginRisk =
    Math.hypot(displayCenter[0], displayCenter[1], displayCenter[2]) > 1000 &&
    !matchedNode?.independentOrigin?.enabled &&
    !scene.sceneSettings?.worldOrigin?.adaptive
  const isGroundCuboid =
    Boolean(matchedCuboid) &&
    (matchedCuboid!.presetId === "3d-ground" || nodeProps?.shape === "ground")
  const isGroundE1Risk =
    Math.abs(displayCenter[1]) > 1e-4 &&
    ((schemaType === "ground" &&
      matchedNode?.castShadows !== false &&
      nodeProps?.castShadows !== false) ||
      (isGroundCuboid &&
        (nodeProps?.castShadows === true || matchedNode?.castShadows === true)))
  const hasVideoFusionMismatch = (() => {
    if (nodeKind !== "videoFusion") return false
    const targetIds = Array.isArray(nodeProps?.targetNodeIds)
      ? nodeProps.targetNodeIds.map((id) => String(id))
      : []
    const checkNodeUnreceivable = (n: TwinSceneNode) => {
      if (n.props?.receiveVideoFusion === false || n.props?.["receive-video-fusion"] === false) {
        return true
      }
      const m = n.materialId ? materials.find((item) => item.id === n.materialId) : undefined
      return m?.kind === "pbr" && m.pbr?.receiveVideoFusion === false
    }
    if (targetIds.length > 0) {
      return targetIds.some((tid) => {
        const n = (scene.nodes ?? []).find(
          (item) => item.id === tid || item.props?.sourceLayerId === tid,
        )
        return n ? checkNodeUnreceivable(n) : false
      })
    }
    return (scene.nodes ?? []).some(
      (n) => (n.kind === "primitive" || n.kind === "gltfModel") && checkNodeUnreceivable(n),
    )
  })()

  const isPanoramaFolder =
    nodeKind === "transformGroup" &&
    (nodeProps?.folderRole === "panorama" ||
      syntheticNode.id === "group-panorama" ||
      syntheticNode.name === "全景层")
  if (isPanoramaFolder) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <div className="element-info flex flex-col gap-0.5 border-b border-border bg-card px-2.5 py-2">
          <div
            className="truncate text-xs font-medium text-foreground"
            title={syntheticNode.name || "全景层"}
          >
            {syntheticNode.name || "全景层"}
          </div>
          <div className="truncate text-[10px] text-muted-foreground">
            全景 | v4.7.14
          </div>
        </div>
      </div>
    )
  }

  if (nodeKind === "panorama") {
    return (
      <PanoramaSkyInspector
        node={syntheticNode}
        cameras={cameras}
        mainCameraId={scene.sceneSettings?.mainCameraId}
        activeStateId={activeStateId}
        disabled={disabled}
        onPatchNode={(updater) =>
          commitLayerAndNodePatch({
            nodeUpdater: updater,
          })
        }
        onDelete={onDeleteTarget}
      />
    )
  }

  if (nodeProps?.kitPieceType === "ao-region") {
    return (
      <AoRegionInspector
        node={syntheticNode}
        selectedLayer={selectedLayer ?? undefined}
        activeStateId={activeStateId}
        disabled={disabled}
        onPatchNode={(updater) => commitLayerAndNodePatch({ nodeUpdater: updater })}
        onPatchLayer={(patch) => {
          if (effectiveLayerId && onUpdateLayer) {
            onUpdateLayer(effectiveLayerId, patch)
          }
        }}
        onDelete={onDeleteTarget}
      />
    )
  }

  if (nodeProps?.kitPieceType === "decal") {
    return (
      <DecalInspector
        scene={scene}
        node={syntheticNode}
        linkedMaterial={linkedMaterial}
        selectedLayer={selectedLayer ?? undefined}
        activeStateId={activeStateId}
        disabled={disabled}
        onPatchNode={(updater) => commitLayerAndNodePatch({ nodeUpdater: updater })}
        onPatchMaterial={
          linkedMaterial
            ? (matUpdater) =>
                onUpdateScene((prev) => ({
                  ...prev,
                  materials: (prev.materials ?? []).map((m) =>
                    m.id === linkedMaterial.id ? matUpdater(m) : m,
                  ),
                }))
            : undefined
        }
        onPatchLayer={(patch) => {
          if (effectiveLayerId && onUpdateLayer) {
            onUpdateLayer(effectiveLayerId, patch)
          }
        }}
        onDelete={onDeleteTarget}
      />
    )
  }

  if (matchedNode?.props?.kitPieceType === "walk-patrol") {
    const pProps = matchedNode.props ?? {}
    const patrolCamId = asStr(pProps.cameraId) ?? ""
    const parentWalkCam = (scene.cameras ?? []).find((c) => c.id === patrolCamId)
    const playAnimation = Boolean(pProps.playAnimation ?? pProps["play-animation"])
    const animationLoop = Boolean(pProps.animationLoop ?? pProps["animation-loop"])
    const syncRotation =
      pProps.syncRotation !== undefined
        ? Boolean(pProps.syncRotation)
        : pProps["sync-rotation"] !== undefined
          ? Boolean(pProps["sync-rotation"])
          : true
    const animationSpeed = asNum(
      pProps.animationSpeed ?? pProps["animation-speed"],
      parentWalkCam?.speed ?? 5,
    )
    const totalFrames = Math.max(
      1,
      Math.trunc(asNum(pProps.totalFrames ?? pProps["total-frames"], 120)),
    )
    const startFrame = Math.max(
      0,
      Math.trunc(asNum(pProps.startFrame ?? pProps["start-frame"], 0)),
    )
    const endFrame = Math.max(
      startFrame + 1,
      Math.trunc(asNum(pProps.endFrame ?? pProps["end-frame"], totalFrames)),
    )
    const updatePatrolProps = (patch: Record<string, unknown>, nextCamSpeed?: number) => {
      onUpdateScene((prev) => {
        let nextNodes = (prev.nodes ?? []).map((n) =>
          n.id === matchedNode.id ? { ...n, props: { ...n.props, ...patch } } : n,
        )
        if (patrolCamId && patch.syncRotation !== undefined) {
          nextNodes = upsertCameraMetaProps(nextNodes, patrolCamId, {
            syncRotation: Boolean(patch.syncRotation),
          })
        }
        const nextCameras =
          nextCamSpeed !== undefined && patrolCamId
            ? (prev.cameras ?? []).map((c) =>
                c.id === patrolCamId ? { ...c, speed: nextCamSpeed } : c,
              )
            : prev.cameras
        return {
          ...prev,
          ...(nextCameras ? { cameras: nextCameras } : {}),
          nodes: nextNodes,
        }
      })
    }

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <div className="flex items-center justify-between gap-1.5 border-b border-border bg-card px-2.5 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Camera className="size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
            <span className="truncate text-xs font-medium text-foreground">
              {matchedNode.name || "巡视动画"}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Badge variant="outline" className="h-4 px-1 font-mono text-[9px]">
              walk-patrol
            </Badge>
            {onDeleteTarget && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label="删除巡视动画"
                onClick={() => onDeleteTarget(effectiveTarget)}
              >
                <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
        <InspectorSection
          title="巡视动画"
          open={openSections["walk-patrol"] ?? true}
          onOpenChange={(o) => setSectionOpen("walk-patrol", o)}
          onReset={() =>
            updatePatrolProps(
              {
                playAnimation: false,
                animationLoop: false,
                syncRotation: true,
                animationSpeed: 1,
                totalFrames: 300,
                endFrame: 300,
              },
              1,
            )
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-1.5">
            <PropertyRow
              label="组件名称"
              htmlFor={`walk-patrol-name-${matchedNode.id}`}
              disabled={disabled}
            >
              <Input
                id={`walk-patrol-name-${matchedNode.id}`}
                value={matchedNode.name}
                disabled={disabled}
                aria-label="组件名称"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => {
                  const nextName = e.target.value
                  commitLayerAndNodePatch({ nodeUpdater: (n) => ({ ...n, name: nextName }) })
                }}
              />
            </PropertyRow>
            <PropertyRow
              label="播放动画"
              htmlFor={`walk-patrol-play-${matchedNode.id}`}
              disabled={disabled}
              onReset={() => updatePatrolProps({ playAnimation: false })}
            >
              <Switch
                id={`walk-patrol-play-${matchedNode.id}`}
                size="sm"
                checked={playAnimation}
                disabled={disabled}
                aria-label="播放动画"
                onCheckedChange={(checked) => {
                  updatePatrolProps({ playAnimation: checked })
                  if (checked && patrolCamId) {
                    onStartWalkPatrol?.(patrolCamId, animationLoop)
                  }
                }}
              />
            </PropertyRow>
            <PropertyRow
              label="循环播放"
              htmlFor={`walk-patrol-loop-${matchedNode.id}`}
              disabled={disabled}
              onReset={() => updatePatrolProps({ animationLoop: false })}
            >
              <Switch
                id={`walk-patrol-loop-${matchedNode.id}`}
                size="sm"
                checked={animationLoop}
                disabled={disabled}
                aria-label="循环播放"
                onCheckedChange={(checked) => updatePatrolProps({ animationLoop: checked })}
              />
            </PropertyRow>
            <PropertyRow
              label="跟随路径旋转"
              htmlFor={`walk-patrol-sync-rot-${matchedNode.id}`}
              disabled={disabled}
              onReset={() => updatePatrolProps({ syncRotation: true })}
            >
              <Switch
                id={`walk-patrol-sync-rot-${matchedNode.id}`}
                size="sm"
                checked={syncRotation}
                disabled={disabled}
                aria-label="跟随路径旋转"
                onCheckedChange={(checked) => updatePatrolProps({ syncRotation: checked })}
              />
            </PropertyRow>
            <PropertyRow
              label="播放速度"
              htmlFor={`walk-patrol-speed-${matchedNode.id}`}
              disabled={disabled}
              onReset={() => updatePatrolProps({ animationSpeed: 1 }, 1)}
            >
              <ValidatedNumberInput
                id={`walk-patrol-speed-${matchedNode.id}`}
                ariaLabel="播放速度"
                value={animationSpeed}
                min={0.1}
                max={100}
                step={0.5}
                disabled={disabled}
                onCommit={(v) => updatePatrolProps({ animationSpeed: v }, v)}
              />
            </PropertyRow>
            <PropertyRow
              label="总帧数"
              htmlFor={`walk-patrol-total-${matchedNode.id}`}
              disabled={disabled}
              onReset={() => updatePatrolProps({ totalFrames: 300, endFrame: Math.min(endFrame, 300) })}
            >
              <ValidatedNumberInput
                id={`walk-patrol-total-${matchedNode.id}`}
                ariaLabel="总帧数"
                value={totalFrames}
                min={10}
                max={100000}
                step={10}
                disabled={disabled}
                onCommit={(v) =>
                  updatePatrolProps({
                    totalFrames: Math.max(10, Math.trunc(v)),
                    endFrame: Math.min(endFrame, Math.max(10, Math.trunc(v))),
                  })
                }
              />
            </PropertyRow>
            <PropertyRow
              label="起始帧数"
              htmlFor={`walk-patrol-start-${matchedNode.id}`}
              disabled={disabled}
              onReset={() => updatePatrolProps({ startFrame: 0 })}
            >
              <ValidatedNumberInput
                id={`walk-patrol-start-${matchedNode.id}`}
                ariaLabel="起始帧数"
                value={startFrame}
                min={0}
                max={Math.max(0, totalFrames - 1)}
                step={1}
                disabled={disabled}
                onCommit={(v) => {
                  const sf = Math.max(0, Math.min(totalFrames - 1, Math.trunc(v)))
                  updatePatrolProps({
                    startFrame: sf,
                    endFrame: Math.max(sf + 1, endFrame),
                  })
                }}
              />
            </PropertyRow>
            <PropertyRow
              label="结束帧数"
              htmlFor={`walk-patrol-end-${matchedNode.id}`}
              disabled={disabled}
              onReset={() => updatePatrolProps({ endFrame: totalFrames })}
            >
              <ValidatedNumberInput
                id={`walk-patrol-end-${matchedNode.id}`}
                ariaLabel="结束帧数"
                value={endFrame}
                min={startFrame + 1}
                max={totalFrames}
                step={1}
                disabled={disabled}
                onCommit={(v) =>
                  updatePatrolProps({
                    endFrame: Math.max(startFrame + 1, Math.min(totalFrames, Math.trunc(v))),
                  })
                }
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  if (
    nodeKind === "pathAnimation" ||
    nodeKind === "layerAnimation" ||
    nodeKind === "explodeAnimation" ||
    nodeKind === "carouselAnimation" ||
    nodeKind === "particleSystem" ||
    nodeProps?.kitPieceType === "physics-constraint"
  ) {
    return (
      <EffectNodeInspector
        node={syntheticNode}
        allNodes={scene.nodes ?? []}
        originPresets={scene.sceneSettings?.worldOrigin?.presets ?? []}
        cameras={cameras}
        activeCameraPose={activeCameraPose}
        selectedLayer={selectedLayer ?? undefined}
        activeStateId={activeStateId}
        disabled={disabled}
        onPatchNode={(updater) => commitLayerAndNodePatch({ nodeUpdater: updater })}
        onPatchLayer={(patch) => {
          if (effectiveLayerId && onUpdateLayer) {
            onUpdateLayer(effectiveLayerId, patch)
          }
        }}
        onDelete={onDeleteTarget}
        onSelectTarget={onSelectTarget}
        onUpdateScene={onUpdateScene}
        onStartParticleAuthoring={onStartParticleAuthoring}
        onStartPathAuthoring={onStartPathAuthoring}
      />
    )
  }

  const attachedFxChildren = (scene.nodes ?? []).filter(
    (n) =>
      (n.parentId === matchedNode?.id &&
        (n.kind === "pathAnimation" ||
          n.kind === "layerAnimation" ||
          n.kind === "explodeAnimation" ||
          n.props?.kitPieceType === "physics-constraint" ||
          n.props?.kitPieceType === "animation")) ||
      (matchedNode &&
        n.kind === "pathAnimation" &&
        (n.props?.targetNodeId === matchedNode.id || n.props?.["target-id"] === matchedNode.id)),
  )

  if (isPlottingNode(syntheticNode)) {
    return (
      <PlottingNodeInspector
        scene={scene}
        node={syntheticNode}
        selectedLayer={selectedLayer ?? undefined}
        boards={boards}
        disabled={disabled}
        onPatchNode={(updater) => commitLayerAndNodePatch({ nodeUpdater: updater })}
        onPatchLayer={(patch) => {
          if (effectiveLayerId && onUpdateLayer) {
            onUpdateLayer(effectiveLayerId, patch)
          }
        }}
        onApplyMarkerSchemaPatch={(key, val) =>
          commitLayerAndNodePatch({
            nodeUpdater: (prev) => applyNodeSchemaOptionPatch(prev, key, val),
          })
        }
        onAddChildInstance={(managerId) =>
          onUpdateScene((prev) =>
            addPlottingChildInstance(
              prev,
              managerId,
              () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            ).nextScene,
          )
        }
        onDelete={onDeleteTarget}
      />
    )
  }

  if (isMap3dAnyNode(syntheticNode)) {
    return (
      <Map3dNodeInspector
        key={syntheticNode.id}
        scene={scene}
        node={syntheticNode}
        selectedLayer={selectedLayer}
        boards={boards}
        activeStateId={activeStateId}
        liveTransform={liveTransform}
        disabled={disabled}
        onSelectTarget={onSelectTarget}
        onTwinSubTabChange={onTwinSubTabChange}
        onUpdateScene={onUpdateScene}
        onUpdateLayer={onUpdateLayer}
        onDeleteTarget={onDeleteTarget}
        onImportMap3dGeoJson={onImportMap3dGeoJson}
        onDrillDownMap3dRegion={onDrillDownMap3dRegion}
        onDrillUpMap3d={onDrillUpMap3d}
        onGenerateMap3dShowcase={onGenerateMap3dShowcase}
      />
    )
  }

  if (isModelRelatedNode(syntheticNode)) {
    return (
      <ModelNodeInspector
        scene={scene}
        node={syntheticNode}
        selectedLayer={selectedLayer}
        boards={boards}
        liveTransform={liveTransform}
        disabled={disabled}
        onSelectTarget={onSelectTarget}
        onTwinSubTabChange={onTwinSubTabChange}
        onUpdateScene={onUpdateScene}
        onUpdateLayer={onUpdateLayer}
        onDeleteTarget={onDeleteTarget}
        onReplaceSceneModel={onReplaceSceneModel}
        onExpandSceneSubmeshes={onExpandSceneSubmeshes}
        onCreateModelPath={onCreateModelPath}
        onSyncModelPath={onSyncModelPath}
        onEditEnclosure={onEditEnclosure}
        onSprayVegetationCluster={onSprayVegetationCluster}
      />
    )
  }

  if (isFunctionalAreasFolderNode(syntheticNode)) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <div className="element-info flex flex-col gap-1 border-b border-border bg-background px-3 py-2.5">
          <div className="flex items-center justify-between gap-1.5">
            <span
              className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground"
              title={displayName}
            >
              {displayName}
            </span>
            {onDeleteTarget && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label="删除功能区域组"
                className="opacity-65 hover:opacity-100"
                onClick={() => onDeleteTarget(effectiveTarget)}
              >
                <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </Button>
            )}
          </div>
          <span className="text-[11px] leading-4 text-muted-foreground">
            子组件组 | v4.7.14
          </span>
        </div>
        <InspectorSection
          title="基本设置"
          open={openSections["functional-areas-folder-basic"] ?? true}
          onOpenChange={(o) => setSectionOpen("functional-areas-folder-basic", o)}
        >
          <div className="px-2.5 py-2 text-[11px] text-muted-foreground">
            功能区域子组件组容器，用于统一管理 AO 区域等功能体积节点。
          </div>
        </InspectorSection>
      </div>
    )
  }

  if (
    syntheticNode.kind === "transformGroup" &&
    (syntheticNode.props?.folderRole === "gis" || syntheticNode.id === "group-gis")
  ) {
    const gisProps = syntheticNode.props ?? {}
    const readBool = (k: string, fallback = false) =>
      typeof gisProps[k] === "boolean" ? (gisProps[k] as boolean) : fallback
    const readStr = (k: string, fallback = "") =>
      typeof gisProps[k] === "string" ? (gisProps[k] as string) : fallback
    const readNum = (k: string, fallback: number) =>
      typeof gisProps[k] === "number" && Number.isFinite(gisProps[k] as number)
        ? (gisProps[k] as number)
        : fallback
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <div className="element-info flex flex-col gap-1 border-b border-border bg-background px-3 py-2.5">
          <span
            className="min-w-0 truncate text-[13px] font-medium text-foreground"
            title={displayName}
          >
            {displayName}
          </span>
          <span className="text-[11px] leading-4 text-muted-foreground">
            GIS层 | v4.7.14
          </span>
        </div>

        <InspectorSection
          title="基础设置"
          open={openSections["gis-folder-basic"] ?? true}
          onOpenChange={(o) => setSectionOpen("gis-folder-basic", o)}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="是否显示" disabled={disabled}>
              <Switch
                size="sm"
                checked={syntheticNode.visible !== false && readBool("enable", true)}
                disabled={disabled}
                aria-label="显示GIS层"
                onCheckedChange={(visible) => {
                  onUpdateScene((prev) => ({
                    ...prev,
                    nodes: (prev.nodes ?? []).map((n) =>
                      n.id === syntheticNode.id
                        ? { ...n, visible, props: { ...n.props, enable: visible } }
                        : n,
                    ),
                  }))
                }}
              />
            </PropertyRow>
            <ColorPickerRow
              id="gis-folder-globe-color"
              label="地球颜色"
              value={readStr("globeColor", "#0b1628")}
              fallbackHex="#0b1628"
              disabled={disabled}
              onChange={(globeColor) => commitPropsPatch({ globeColor })}
            />
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="全局Token"
          open={openSections["gis-folder-token"] ?? true}
          onOpenChange={(o) => setSectionOpen("gis-folder-token", o)}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="Cesium Token" disabled={disabled}>
              <Input
                value={readStr("cesiumToken", "")}
                placeholder="输入 Cesium Ion Token"
                disabled={disabled}
                aria-label="Cesium Token"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
                onChange={(e) => commitPropsPatch({ cesiumToken: e.target.value })}
              />
            </PropertyRow>
            <PropertyRow label="ArcGIS Token" disabled={disabled}>
              <Input
                value={readStr("arcgisToken", "")}
                placeholder="输入 ArcGIS API Token"
                disabled={disabled}
                aria-label="ArcGIS Token"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
                onChange={(e) => commitPropsPatch({ arcgisToken: e.target.value })}
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="Cesium 设置"
          open={openSections["gis-folder-cesium"] ?? true}
          onOpenChange={(o) => setSectionOpen("gis-folder-cesium", o)}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            {(
              [
                ["地形产生遮挡", "depthTestAgainstTerrain"],
                ["启用阴影", "shadows"],
                ["估算法向", "enableLighting"],
                ["显示线框", "wireframe"],
                ["infoBox", "infoBox"],
                ["selectionIndicator", "selectionIndicator"],
                ["启用分割线", "splitEnabled"],
                ["坐标转换兼容", "coordCompat"],
              ] as const
            ).map(([label, key]) => (
              <PropertyRow key={key} label={label} disabled={disabled}>
                <Switch
                  size="sm"
                  checked={readBool(key, false)}
                  disabled={disabled}
                  aria-label={`GIS层 ${label}`}
                  onCheckedChange={(v) => commitPropsPatch({ [key]: v })}
                />
              </PropertyRow>
            ))}
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="地图滤镜"
          open={openSections["gis-folder-filter"] ?? false}
          onOpenChange={(o) => setSectionOpen("gis-folder-filter", o)}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="使用滤镜" disabled={disabled}>
              <Switch
                size="sm"
                checked={readBool("useFilter", false)}
                disabled={disabled}
                aria-label="GIS层使用滤镜"
                onCheckedChange={(useFilter) => commitPropsPatch({ useFilter })}
              />
            </PropertyRow>
            {(
              [
                ["灰度", "filterGrayscale", 0, 0, 100, "%"],
                ["反转", "filterInvert", 0, 0, 100, "%"],
                ["深褐色", "filterSepia", 0, 0, 100, "%"],
                ["色相旋转", "filterHueRotate", 0, 0, 360, "°"],
                ["饱和度", "filterSaturate", 100, 0, 300, "%"],
                ["线性乘法", "filterBrightness", 100, 0, 300, "%"],
                ["对比度", "filterContrast", 100, 0, 300, "%"],
              ] as const
            ).map(([label, key, defVal, minV, maxV, unit]) => {
              const rawVal = readNum(key, defVal)
              const val =
                key === "filterHueRotate" ? (((rawVal % 360) + 360) % 360) : rawVal
              const filterCtrlDisabled = disabled || !readBool("useFilter", false)
              return (
                <PropertyRow key={key} label={label} disabled={filterCtrlDisabled}>
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <Slider
                      min={minV}
                      max={maxV}
                      step={1}
                      disabled={filterCtrlDisabled}
                      value={[val]}
                      onValueChange={([v]) => commitPropsPatch({ [key]: v ?? val })}
                      className="min-w-0 flex-1"
                    />
                    <Input
                      type="number"
                      min={minV}
                      max={maxV}
                      step={1}
                      value={val}
                      disabled={filterCtrlDisabled}
                      aria-label={`GIS层滤镜 ${label}`}
                      className="h-5 w-14 shrink-0 rounded-[2px] px-1 text-right text-[11px]"
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n)) {
                          commitPropsPatch({ [key]: Math.max(minV, Math.min(maxV, n)) })
                        }
                      }}
                    />
                    <span className="w-4 shrink-0 text-[10px] text-muted-foreground">{unit}</span>
                  </div>
                </PropertyRow>
              )
            })}
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  if (
    syntheticNode.kind === "transformGroup" &&
    (syntheticNode.props?.folderRole === "surface" || syntheticNode.id === "group-surface")
  ) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <div className="element-info flex flex-col gap-1 border-b border-border bg-background px-3 py-2.5">
          <span
            className="min-w-0 truncate text-[13px] font-medium text-foreground"
            title={displayName}
          >
            {displayName}
          </span>
          <span className="text-[11px] leading-4 text-muted-foreground">
            子组件组 | v4.7.14
          </span>
        </div>
        <InspectorSection
          title="基本设置"
          open={openSections["surface-folder-basic"] ?? true}
          onOpenChange={(o) => setSectionOpen("surface-folder-basic", o)}
        >
          <div className="px-2.5 py-2 text-[11px] text-muted-foreground">
            地表子组件组容器，用于统一管理海洋、湖泊、泳池、河流、浅水模拟、材质笔刷与地形节点。
          </div>
        </InspectorSection>
      </div>
    )
  }

  const waterKindSubtitle =
    schemaType === "water"
      ? nodeProps?.waterKind === "lake"
        ? "湖泊"
        : nodeProps?.waterKind === "pool"
          ? "泳池"
          : nodeProps?.waterKind === "river"
            ? "河流"
            : "海洋"
      : pieceSchemaCnLabel(schemaType)

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      {/* Unified Shanhaibi Identity + Material Header Block */}
      <div className="element-info flex flex-col gap-1 border-b border-border bg-background px-3 py-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <span
            className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground"
            title={displayName}
          >
            {displayName}
          </span>
          {onDeleteTarget &&
            (!matchedNode ||
              canDeleteTwinNode(matchedNode, null, scene.nodes ?? [], surfaceAuthoring)) && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label="删除节点"
              className="opacity-65 hover:opacity-100"
              onClick={() => onDeleteTarget(effectiveTarget)}
            >
              <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
            </Button>
          )}
        </div>
        <span className="text-[11px] leading-4 text-muted-foreground">
          {waterKindSubtitle} | v4.7.14
        </span>
        {(() => {
          if (
            nodeKind === "terrain" ||
            nodeKind === "water" ||
            nodeKind === "shallowWater" ||
            nodeKind === "materialBrush"
          ) {
            return null
          }
          const canAssignMeshMaterial = isMaterialAssignableNode(syntheticNode, scene.materials)
          if (!linkedMaterial && !canAssignMeshMaterial) return null
          const selectableMaterials = (scene.materials ?? []).filter(
            (m) => !isInternalHiddenMaterial(m, scene.nodes),
          )
          const currentMatLocked =
            linkedMaterial !== undefined && isMaterialUnableToReplace(linkedMaterial, scene.nodes)
          const assignMaterialIdToNode = (nextMatId: string) => {
            const resolvedId = nextMatId === "__none__" ? undefined : nextMatId
            if (isNonDefaultState) {
              commitPropsPatch({ [stateMaterialKey]: resolvedId ?? "" })
              return
            }
            commitLayerAndNodePatch({
              layerPatch: { materialId: resolvedId },
              nodeUpdater: (n) => ({ ...n, materialId: resolvedId }),
            })
          }
          const handleCreateIndependentMaterial = () => {
            if (!linkedMaterial) return
            const nextId = nextClonedMaterialId()
            const cloned = cloneIndependentMaterialForNode(
              scene.materials ?? [],
              linkedMaterial,
              nextId,
            )
            if (effectiveLayerId && onUpdateLayer && !isNonDefaultState) {
              onUpdateLayer(effectiveLayerId, { materialId: cloned.id })
            }
            onUpdateScene((prev) => ({
              ...prev,
              materials: [...(prev.materials ?? []), cloned],
              ...(prev.nodes
                ? {
                    nodes: prev.nodes.map((n) => {
                      if (!matchedNode || n.id !== matchedNode.id) return n
                      if (isNonDefaultState) {
                        return { ...n, props: { ...n.props, [stateMaterialKey]: cloned.id } }
                      }
                      return { ...n, materialId: cloned.id }
                    }),
                  }
                : {}),
              ...(effectiveLayerId && !isNonDefaultState && Array.isArray(prev.cuboids)
                ? {
                    cuboids: prev.cuboids.map((c) =>
                      c.id === effectiveLayerId ? { ...c, materialId: cloned.id } : c,
                    ),
                  }
                : {}),
            }))
          }

          const disabledMatIds = new Set(
            selectableMaterials
              .filter((m) => isMaterialUnableToReplace(m, scene.nodes))
              .map((m) => m.id),
          )

          return (
            <ModelMaterialHeaderBar
              className="border-b-0 bg-transparent px-0 py-0 pt-1"
              definition={{
                supportsIndependentMaterialClone:
                  Boolean(linkedMaterial) &&
                  canAssignMeshMaterial &&
                  !currentMatLocked &&
                  syntheticNode.kind !== "instancedMesh",
                supportsSharedMaterialSync: syntheticNode.kind === "instancedMesh",
              }}
              currentMaterial={linkedMaterial}
              selectableMaterials={selectableMaterials}
              disabledMaterialIds={disabledMatIds}
              lockedReadOnly={!canAssignMeshMaterial || currentMatLocked}
              emptyPlaceholder="未绑定材质"
              onAssignMaterial={assignMaterialIdToNode}
              onCloneIndependentMaterial={
                linkedMaterial ? handleCreateIndependentMaterial : undefined
              }
              onJumpToMaterial={(matId) => {
                onTwinSubTabChange?.("material")
                onSelectTarget({ kind: "material", id: matId })
              }}
              disabled={disabled}
            />
          )
        })()}
      </div>

      {schemaType === "animation" && matchedNode && (() => {
        const animTargetId = asStr(nodeOpts["target-id"]) ?? ""
        const isLibraryEmbeddedAnim = Boolean(matchedNode.props?.isLibraryModel)
        const animCandidates = (scene.nodes ?? []).filter(
          (n) =>
            n.id !== matchedNode.id &&
            !n.id.startsWith("__cam_meta_") &&
            n.id !== "__scene_meta__" &&
            n.id !== "__sky_meta__" &&
            n.props?.kitPieceType !== "walk-patrol" &&
            n.props?.kitPieceType !== "animation" &&
            !n.props?.isBuiltinGroup,
        )
        const selectedAnimTarget = animCandidates.find((n) => n.id === animTargetId)
        return (
          <div
            data-testid="animation-target-bar"
            className="flex items-center gap-1.5 border-b border-border bg-card px-2.5 py-1.5"
          >
            <span className="w-16 shrink-0 text-[11px] text-muted-foreground">关联物体</span>
            <Select
              value={animTargetId || "__none__"}
              disabled={disabled || isLibraryEmbeddedAnim}
              onValueChange={(nextVal) => {
                if (isLibraryEmbeddedAnim) return
                const resolvedId = nextVal === "__none__" ? "" : nextVal
                commitLayerAndNodePatch({
                  nodeUpdater: (n) => applyNodeSchemaOptionPatch(n, "target-id", resolvedId),
                  sceneUpdater: (prevDoc) => ({
                    ...prevDoc,
                    nodes: (prevDoc.nodes ?? []).map((n) => {
                      if (n.id === matchedNode.id) return n
                      const hadChild =
                        Array.isArray(n.children) && n.children.includes(matchedNode.id)
                      const shouldHave = Boolean(resolvedId && n.id === resolvedId)
                      if (shouldHave && !hadChild) {
                        return { ...n, children: [...(n.children ?? []), matchedNode.id] }
                      }
                      if (!shouldHave && hadChild) {
                        return {
                          ...n,
                          children: (n.children ?? []).filter((cid) => cid !== matchedNode.id),
                        }
                      }
                      return n
                    }),
                  }),
                })
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label="关联物体"
                className="h-6 min-w-0 flex-1 rounded-[2px] text-xs"
              >
                <SelectValue placeholder="未绑定">
                  {selectedAnimTarget
                    ? selectedAnimTarget.name || selectedAnimTarget.id
                    : animTargetId || "未绑定（无）"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">未绑定（无）</SelectItem>
                {animCandidates.map((n) => (
                  <SelectItem key={n.id} value={n.id}>
                    {n.name || n.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedAnimTarget && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label="跳转到关联物体"
                onClick={() => onSelectTarget({ kind: "node", id: selectedAnimTarget.id })}
              >
                <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </Button>
            )}
          </div>
        )
      })()}

      {attachedFxChildren.length > 0 && (
        <div
          data-testid="parent-fx-relations"
          className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/15 px-2.5 py-1.5 text-[11px]"
        >
          <span className="flex items-center gap-1 text-muted-foreground">
            <Link2 className="size-3 text-amber-400" />
            关联动效：
          </span>
          {attachedFxChildren.map((fx) => (
            <Button
              key={fx.id}
              type="button"
              size="xs"
              variant="outline"
              className="h-5 px-1.5 text-[10px]"
              onClick={() => onSelectTarget({ kind: "node", id: fx.id })}
            >
              {fx.name}
            </Button>
          ))}
        </div>
      )}

      {!isPureGroundPlaneNode && !isNativeShanhaibiSchemaNode && schemaType !== "animation" && (
      <>
      {/* 基本属性 */}
      <InspectorSection
        title="基本属性"
        open={openSections["node-basic"] ?? true}
        onOpenChange={(o) => setSectionOpen("node-basic", o)}
        onReset={() => {
          if (isNonDefaultState) {
            commitPropsPatch({ [stateVisibleKey]: true })
            return
          }
          const defaultName = defaultTwinPresetName(matchedCuboid?.presetId ?? selectedLayer?.presetId)
          if (defaultName && defaultName !== displayName) {
            commitNodeName(defaultName)
          }
          commitLayerAndNodePatch({
            layerPatch: { hidden: false, locked: false },
            nodeUpdater: (n) => ({
              ...n,
              visible: true,
              ...(n.kind === "gisImagery" || n.kind === "gisTerrain"
                ? { props: { ...n.props, enable: true, enabled: true } }
                : {}),
            }),
          })
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-1.5">
          <PropertyRow label="组件名称" htmlFor="twin-node-name" disabled={disabled}>
            <Input
              id="twin-node-name"
              value={displayName}
              maxLength={120}
              disabled={disabled}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => commitNodeName(e.target.value)}
            />
          </PropertyRow>

          {(() => {
            const visibleLabel =
              nodeKind === "spotLight" ||
              nodeKind === "pointLight" ||
              schemaType === "volumetric-spot-light"
                ? "是否生效"
                : "显示组件"
            return (
              <PropertyRow
                label={visibleLabel}
                htmlFor="twin-node-visible"
                disabled={disabled}
                onReset={() => {
                  if (isNonDefaultState) {
                    commitPropsPatch({ [stateVisibleKey]: true })
                    return
                  }
                  commitLayerAndNodePatch({
                    layerPatch: { hidden: false },
                    nodeUpdater: (n) => ({
                      ...n,
                      visible: true,
                      ...(n.kind === "spotLight" ||
                      n.kind === "pointLight" ||
                      n.kind === "gisImagery" ||
                      n.kind === "gisTerrain"
                        ? { props: { ...n.props, enable: true, enabled: true } }
                        : {}),
                    }),
                  })
                }}
              >
                <Switch
                  id="twin-node-visible"
                  size="sm"
                  checked={effectiveVisible}
                  disabled={disabled}
                  aria-label={visibleLabel}
                  onCheckedChange={(visible) => {
                    if (isNonDefaultState) {
                      commitPropsPatch({ [stateVisibleKey]: visible })
                      return
                    }
                    commitLayerAndNodePatch({
                      layerPatch: { hidden: !visible },
                      nodeUpdater: (n) => ({
                        ...n,
                        visible,
                        ...(n.kind === "spotLight" ||
                        n.kind === "pointLight" ||
                        n.kind === "gisImagery" ||
                        n.kind === "gisTerrain"
                          ? { props: { ...n.props, enable: visible, enabled: visible } }
                          : {}),
                      }),
                    })
                  }}
                />
              </PropertyRow>
            )
          })()}

          <PropertyRow
            label="锁定组件"
            htmlFor="twin-node-locked"
            disabled={disabled}
            onReset={() => commitLayerAndNodePatch({ layerPatch: { locked: false } })}
          >
            <Switch
              id="twin-node-locked"
              size="sm"
              checked={isLocked}
              disabled={disabled}
              aria-label="锁定组件"
              onCheckedChange={(locked) =>
                commitLayerAndNodePatch({
                  layerPatch: { locked },
                })
              }
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      {/* 位置与尺寸 (preserving X/Y/Z ValidatedNumberInput for T1-02-05) */}
      <InspectorSection
        title="位置与尺寸"
        open={openSections["node-transform"] ?? true}
        onOpenChange={(o) => setSectionOpen("node-transform", o)}
        locked={isLocked}
        onReset={() => {
          if (transformDisabled) return
          const defaultSize = matchedCuboid ? defaultTwinLayerSize(matchedCuboid.presetId) : null
          commitLayerAndNodePatch({
            layerPatch: {
              center: [0, 0, 0],
              rotation: 0,
              ...(defaultSize ? { size: defaultSize } : {}),
            },
            nodeUpdater: (n) => ({
              ...n,
              position: [0, 0, 0],
              rotationDeg: [0, 0, 0],
              ...(!matchedCuboid ? { scale: [1, 1, 1] } : {}),
            }),
          })
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-1.5">
          <PropertyRow
            label="中心坐标（m）"
            disabled={transformDisabled}
            stacked
            onReset={() =>
              commitLayerAndNodePatch({
                layerPatch: { center: [0, 0, 0] },
                nodeUpdater: (n) => ({ ...n, position: [0, 0, 0] }),
              })
            }
          >
            <div className="grid grid-cols-3 gap-1">
              {(["X", "Y", "Z"] as const).map((axis, idx) => (
                <ValidatedNumberInput
                  key={`node-pos-${axis}`}
                  id={`twin-node-pos-${axis.toLowerCase()}`}
                  value={Number(displayCenter[idx].toFixed(3))}
                  min={-MAX_COORDINATE}
                  max={MAX_COORDINATE}
                  step="any"
                  disabled={transformDisabled}
                  prefix={axis}
                  suffix="m"
                  ariaLabel={`位置 ${axis}`}
                  onCommit={(val) => {
                    const nextCenter: TwinVector3 = [...displayCenter]
                    nextCenter[idx] = val
                    commitLayerAndNodePatch({
                      layerPatch: { center: nextCenter },
                      nodeUpdater: (n) => ({ ...n, position: nextCenter }),
                    })
                  }}
                />
              ))}
            </div>
          </PropertyRow>

          <PropertyRow
            label={matchedCuboid ? "组件尺寸（m）" : "节点缩放"}
            disabled={transformDisabled}
            stacked
            onReset={() =>
              commitLayerAndNodePatch({
                layerPatch: matchedCuboid ? { size: [1, 1, 1] } : undefined,
                nodeUpdater: (n) => ({
                  ...n,
                  scale: matchedCuboid ? (n.scale ?? [1, 1, 1]) : [1, 1, 1],
                }),
              })
            }
          >
            <div className="grid grid-cols-3 gap-1">
              {(matchedCuboid ? (["W", "H", "D"] as const) : (["SX", "SY", "SZ"] as const)).map(
                (label, idx) => (
                  <ValidatedNumberInput
                    key={`node-size-${label}`}
                    id={`twin-node-size-${idx}`}
                    value={Number(displaySize[idx].toFixed(3))}
                    min={matchedCuboid ? 0.001 : 0.01}
                    max={MAX_COORDINATE}
                    step="any"
                    disabled={transformDisabled}
                    prefix={label}
                    suffix={matchedCuboid ? "m" : undefined}
                    ariaLabel={`尺寸 ${label}`}
                    onCommit={(val) => {
                      const nextSize: TwinVector3 = [...displaySize]
                      nextSize[idx] = val
                      commitLayerAndNodePatch({
                        layerPatch: matchedCuboid ? { size: nextSize } : undefined,
                        nodeUpdater: (n) => ({
                          ...n,
                          scale: matchedCuboid ? (n.scale ?? [1, 1, 1]) : nextSize,
                        }),
                      })
                    }}
                  />
                ),
              )}
            </div>
          </PropertyRow>

          <PropertyRow
            label="旋转角度"
            htmlFor="twin-node-rot-y"
            disabled={transformDisabled}
            onReset={() =>
              commitLayerAndNodePatch({
                layerPatch: { rotation: 0 },
                nodeUpdater: (n) => {
                  const prevRot = n.rotationDeg ?? [0, 0, 0]
                  return { ...n, rotationDeg: [prevRot[0], 0, prevRot[2]] }
                },
              })
            }
          >
            <ValidatedNumberInput
              id="twin-node-rot-y"
              value={Math.round(displayRotationY * 10) / 10}
              min={-360}
              max={360}
              step={1}
              disabled={transformDisabled}
              suffix="°"
              ariaLabel="旋转角度"
              onCommit={(deg) =>
                commitLayerAndNodePatch({
                  layerPatch: { rotation: deg },
                  nodeUpdater: (n) => {
                    const prevRot = n.rotationDeg ?? [0, 0, 0]
                    return { ...n, rotationDeg: [prevRot[0], deg, prevRot[2]] }
                  },
                })
              }
            />
          </PropertyRow>
          {!isNonDefaultState &&
            schemaType !== "water-producer" &&
            (nodeKind === "gltfModel" ||
              nodeKind === "transformGroup" ||
              nodeKind === "primitive" ||
              nodeKind === "instancedMesh") && (() => {
              const curLonLatAlt = enuToLonLatAlt(
                displayCenter,
                scene.sceneSettings?.worldOrigin,
              )
              return (
                <PropertyRow
                  label="GIS 经纬度定位"
                  disabled={transformDisabled}
                  stacked
                >
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        ["Lon", "°", 0, -180, 180, 0.0001],
                        ["Lat", "°", 1, -89.9, 89.9, 0.0001],
                        ["Alt", "m", 2, -10000, 50000, 1],
                      ] as const
                    ).map(([prefix, suffix, idx, minVal, maxVal, stepVal]) => (
                      <ValidatedNumberInput
                        key={`node-gis-llh-${prefix}`}
                        id={`twin-node-gis-${prefix.toLowerCase()}`}
                        value={Number(curLonLatAlt[idx].toFixed(idx === 2 ? 2 : 6))}
                        min={minVal}
                        max={maxVal}
                        step={stepVal}
                        disabled={transformDisabled}
                        prefix={prefix}
                        suffix={suffix}
                        ariaLabel={`GIS ${prefix}`}
                        onCommit={(val) => {
                          const nextLlh: TwinVector3 = [...curLonLatAlt]
                          nextLlh[idx] = val
                          commitLayerAndNodePatch({
                            nodeUpdater: (n) =>
                              alignModelNodeToGisLonLat(
                                n,
                                {
                                  lon: nextLlh[0],
                                  lat: nextLlh[1],
                                  alt: nextLlh[2],
                                },
                                scene.sceneSettings?.worldOrigin,
                              ),
                          })
                        }}
                      />
                    ))}
                  </div>
                </PropertyRow>
              )
            })()}
          {isOver1kmOriginRisk && (
            <Alert variant="destructive" className="px-2.5 py-2 text-xs">
              <AlertTriangle className="size-3.5" aria-hidden="true" />
              <AlertTitle className="text-xs">世界坐标偏移较大</AlertTitle>
              <AlertDescription className="text-[11px]">
                世界坐标偏移超过 1km，建议启用独立原点或校准世界原点
              </AlertDescription>
            </Alert>
          )}
          {isGroundE1Risk && (
            <Alert variant="destructive" className="px-2.5 py-2 text-xs">
              <AlertTriangle className="size-3.5" aria-hidden="true" />
              <AlertTitle className="text-xs">自阴影摩尔纹风险（E1）</AlertTitle>
              <AlertDescription className="text-[11px]">
                地面 Y != 0 且开启产生阴影可能导致自阴影摩尔纹（E1）
              </AlertDescription>
            </Alert>
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 材质与外观 */}
      {nodeKind !== "gisImagery" && isMaterialAssignableNode(syntheticNode, materials) && (
      <InspectorSection
        title="材质与外观"
        open={openSections["node-appearance"] ?? true}
        onOpenChange={(o) => setSectionOpen("node-appearance", o)}
        onReset={() => {
          if (isNonDefaultState) {
            commitPropsPatch({ [stateOpacityKey]: 1 })
            return
          }
          commitLayerAndNodePatch({
            layerPatch: { opacity: 1 },
            nodeUpdater: (n) => ({ ...n, opacity: 1 }),
          })
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-1.5">
          <PropertyRow
            label="绑定材质"
            htmlFor="twin-node-material-select"
            disabled={disabled}
          >
            <Select
              value={effectiveMaterialId || "__none__"}
              disabled={disabled}
              onValueChange={(val) => {
                const nextMatId = val === "__none__" ? undefined : val
                if (isNonDefaultState) {
                  commitPropsPatch({ [stateMaterialKey]: nextMatId ?? "" })
                  return
                }
                commitLayerAndNodePatch({
                  layerPatch: { materialId: nextMatId },
                  nodeUpdater: (n) => ({ ...n, materialId: nextMatId }),
                })
              }}
            >
              <SelectTrigger
                id="twin-node-material-select"
                size="sm"
                aria-label="绑定材质"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__" className="text-xs">
                  无（使用默认外观）
                </SelectItem>
                {materials.map((m) => (
                  <SelectItem key={m.id} value={m.id} className="text-xs">
                    {m.name} ({m.kind})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </PropertyRow>

          {!isNonDefaultState && effectiveMaterialId && materials.some((m) => m.id === effectiveMaterialId) && (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => onSelectTarget({ kind: "material", id: effectiveMaterialId })}
                className="h-6 rounded-[2px] px-2 text-[11px]"
              >
                <Palette className="mr-1 size-3" aria-hidden="true" />
                编辑当前材质
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => {
                  const baseMat = materials.find((m) => m.id === effectiveMaterialId)
                  if (!baseMat) return
                  const existingNames = new Set(materials.map((m) => m.name))
                  const existingIds = new Set(materials.map((m) => m.id))
                  let copyName = `${baseMat.name} 副本`
                  let nameIdx = 2
                  while (existingNames.has(copyName)) {
                    copyName = `${baseMat.name} 副本 ${nameIdx}`
                    nameIdx += 1
                  }
                  const baseId = `mat-${Date.now().toString(36)}`
                  let copyId = baseId
                  let idIdx = 2
                  while (existingIds.has(copyId)) {
                    copyId = `${baseId}-${idIdx}`
                    idIdx += 1
                  }
                  const clonedMat: TwinMaterialDef = {
                    ...structuredClone(baseMat),
                    id: copyId,
                    name: copyName,
                  }
                  commitLayerAndNodePatch({
                    layerPatch: { materialId: copyId },
                    nodeUpdater: (n) => ({ ...n, materialId: copyId }),
                    sceneUpdater: (prev) => ({
                      ...prev,
                      materials: [...(prev.materials ?? []), clonedMat],
                    }),
                  })
                  onSelectTarget({ kind: "material", id: copyId })
                }}
                className="h-6 rounded-[2px] px-2 text-[11px]"
              >
                <Copy className="mr-1 size-3" aria-hidden="true" />
                复制为独立材质
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => {
                  onUpdateScene((prev) => convertMaxOrDccMaterialsToStandardPbr(prev, matchedNode?.id).scene)
                }}
                className="h-6 rounded-[2px] px-2 text-[11px]"
              >
                <Sparkles className="mr-1 size-3 text-amber-400" aria-hidden="true" />
                MAX转PBR
              </Button>
            </div>
          )}

          {matchedCuboid && (
            <ColorPickerRow
              id="twin-node-cuboid-color"
              label="基础色"
              value={effectiveColorHex}
              fallbackHex="#38bdf8"
              disabled={disabled}
              onChange={(hex) => {
                if (isNonDefaultState) {
                  commitPropsPatch({ [stateColorKey]: hex })
                  return
                }
                commitLayerAndNodePatch({
                  layerPatch: { color: hexToRgb(hex) },
                })
              }}
            />
          )}

          <PropertyRow
            label="不透明度"
            htmlFor="twin-node-opacity"
            disabled={disabled}
            onReset={() => {
              if (isNonDefaultState) {
                commitPropsPatch({ [stateOpacityKey]: 1 })
                return
              }
              commitLayerAndNodePatch({
                layerPatch: { opacity: 1 },
                nodeUpdater: (n) => ({ ...n, opacity: 1 }),
              })
            }}
          >
            <ValidatedNumberInput
              id="twin-node-opacity"
              value={Math.round(effectiveOpacity * 100)}
              min={0}
              max={100}
              step={1}
              integer
              suffix="%"
              disabled={disabled}
              ariaLabel="不透明度"
              onCommit={(pct) => {
                const op = Math.max(0, Math.min(1, pct / 100))
                if (isNonDefaultState) {
                  commitPropsPatch({ [stateOpacityKey]: op })
                  return
                }
                commitLayerAndNodePatch({
                  layerPatch: { opacity: op },
                  nodeUpdater: (n) => ({ ...n, opacity: op }),
                })
              }}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
      )}

      <Separator />
      </>
      )}

      {/* Dynamic Schema-Driven Groups */}
      {(() => {
        const handleSingleSchemaPatch = (key: string, val: unknown) => {
          if (
            matchedNode &&
            nodeDefsMap.get(key)?.group === "物理仿真" &&
            (key === "enable-physics" ||
              key === "dynamic" ||
              key === "disable-sync" ||
              key === "mass" ||
              key === "shape")
          ) {
            onUpdateScene((prev) => ({
              ...prev,
              nodes: applyNodePhysicsPatch(prev.nodes ?? [], matchedNode.id, {
                ...(key === "enable-physics" ? { enabled: Boolean(val) } : {}),
                ...(key === "dynamic" ? { dynamic: Boolean(val) } : {}),
                ...(key === "disable-sync" ? { disableSync: Boolean(val) } : {}),
                ...(key === "mass" ? { mass: asNum(val, 0) } : {}),
                ...(key === "shape" ? { shape: asStr(val) ?? "box" } : {}),
              }),
            }))
            return
          }
          const isWaterProp =
            nodeKind === "water" &&
            (key === "foam-width" || key === "flow-dir" || key === "waveType" || key === "wave-kind")
          const isShallowWaterMatProp =
            nodeKind === "shallowWater" &&
            (key === "refraction-color" ||
              key === "scatter-color" ||
              key === "max-transparent-depth" ||
              key === "enable-foam")
          const isAoOrVideoProp = key === "receive-ao-area" || key === "receive-video-fusion"
          const isAnimTargetBind =
            (schemaType === "animation" && key === "target-id") ||
            (schemaType === "ground" && key === "affect-targets")
          const rawBindTarget = isAnimTargetBind && typeof val === "string" ? val.trim() : ""
          const resolvedAnimTargetNodeId =
            isAnimTargetBind && rawBindTarget
              ? ((scene.nodes ?? []).find(
                  (n) => n.id === rawBindTarget || n.props?.sourceLayerId === rawBindTarget,
                )?.id ?? rawBindTarget)
              : rawBindTarget
          let clampedVal: unknown = isAnimTargetBind ? resolvedAnimTargetNodeId : val
          if ((key === "southDeg" || key === "northDeg") && isWebMercatorProjection) {
            clampedVal = Math.max(-85, Math.min(85, asNum(val, key === "southDeg" ? -85 : 85)))
          }
          const effectiveVal = clampedVal
          const autoWaterMatId = isWaterProp && !materialId ? `mat-water-${syntheticNode.id}` : materialId
          const groundSizePatch =
            key === "ground-size" && matchedCuboid
              ? (() => {
                  const [gw, gd] = asVec2(effectiveVal, [1000, 1000])
                  return {
                    size: [gw, matchedCuboid.size[1] || 0.02, gd] as TwinVector3,
                  }
                })()
              : undefined
          const nativeSurfaceLayerPatch: Partial<EditableLayer> | undefined =
            matchedCuboid && isNativeShanhaibiSchemaNode
              ? key === "enable" || key === "visible"
                ? { hidden: !effectiveVal }
                : key === "position"
                  ? { center: asVec3(effectiveVal, matchedCuboid.center) }
                  : key === "rotation"
                    ? { rotation: asVec3(effectiveVal, [0, matchedCuboid.rotation ?? 0, 0])[1] }
                    : undefined
              : undefined
          commitLayerAndNodePatch({
            layerPatch:
              matchedCuboid && ((isWaterProp && !materialId) || groundSizePatch || nativeSurfaceLayerPatch)
                ? {
                    ...(isWaterProp && !materialId ? { materialId: autoWaterMatId } : {}),
                    ...groundSizePatch,
                    ...nativeSurfaceLayerPatch,
                  }
                : undefined,
            nodeExtPatch: matchedCuboid ? { [key]: effectiveVal } : undefined,
            nodeUpdater: (n) => {
              let patched = applyNodeSchemaOptionPatch(n, key, effectiveVal)
              if (key === "origin-current") {
                const idx = Math.max(0, Math.round(asNum(effectiveVal, 0)))
                const preset = (scene.sceneSettings?.worldOrigin?.presets ?? [])[idx]
                if (preset) {
                  patched = {
                    ...patched,
                    independentOrigin: {
                      enabled: n.independentOrigin?.enabled ?? false,
                      lon: preset.lon,
                      lat: preset.lat,
                      alt: preset.alt,
                    },
                  }
                }
              }
              return isWaterProp && !n.materialId
                ? { ...patched, materialId: autoWaterMatId }
                : patched
            },
            sceneUpdater:
              isWaterProp ||
              isShallowWaterMatProp ||
              isAoOrVideoProp ||
              (schemaType === "animation" && key === "target-id")
                ? (prevDoc) => {
                    if (schemaType === "animation" && key === "target-id" && matchedNode) {
                      const prevNodes = prevDoc.nodes ?? []
                      const childId = matchedNode.id
                      const nextNodes = prevNodes.map((n) => {
                        if (n.id === childId) return n
                        const hadChild = Array.isArray(n.children) && n.children.includes(childId)
                        const shouldHave = Boolean(resolvedAnimTargetNodeId && n.id === resolvedAnimTargetNodeId)
                        if (shouldHave && !hadChild) {
                          return { ...n, children: [...(n.children ?? []), childId] }
                        }
                        if (!shouldHave && hadChild) {
                          return {
                            ...n,
                            children: (n.children ?? []).filter((cid) => cid !== childId),
                          }
                        }
                        return n
                      })
                      return { ...prevDoc, nodes: nextNodes }
                    }
                    const prevMats = prevDoc.materials ?? []
                    if (isWaterProp) {
                      const existing = prevMats.find((m) => m.id === autoWaterMatId)
                      const nextWaveShape =
                        val === "fft" ? "fft" : val === "normalMap" ? "normalMap" : "gerstner"
                      const nextWater = {
                        ...(existing?.water ?? { foamWidth: 0.6, animSpeed: 1, flowDir: [1, 0] }),
                        ...(key === "foam-width"
                          ? { foamWidth: asNum(val, 0.6) }
                          : key === "flow-dir"
                            ? { flowDir: asVec2(val, [1, 0]) }
                            : { waveshapeType: nextWaveShape as "gerstner" | "fft" | "normalMap" }),
                      }
                      const nextMats = existing
                        ? prevMats.map((m) =>
                            m.id === existing.id ? { ...m, kind: "water" as const, water: nextWater } : m,
                          )
                        : [
                            ...prevMats,
                            {
                              id: autoWaterMatId,
                              name: `${displayName} 水体材质`,
                              kind: "water" as const,
                              water: nextWater,
                            },
                          ]
                      return { ...prevDoc, materials: nextMats }
                    }
                    if (isShallowWaterMatProp && materialId) {
                      const nextMats = prevMats.map((m) => {
                        if (m.id !== materialId) return m
                        return {
                          ...m,
                          water: {
                            ...m.water,
                            ...(key === "refraction-color"
                              ? { refractionColor: asStr(val) ?? "#008099" }
                              : key === "scatter-color"
                                ? { scatterColor: asStr(val) ?? "#338c8c" }
                                : key === "max-transparent-depth"
                                  ? { maxTransparentDepth: asNum(val, 15) }
                                  : { foamEnabled: Boolean(val) }),
                          },
                        }
                      })
                      return { ...prevDoc, materials: nextMats }
                    }
                    if (isAoOrVideoProp && materialId) {
                      const nextMats = prevMats.map((m) => {
                        if (m.id !== materialId || m.kind !== "pbr") return m
                        return {
                          ...m,
                          pbr: {
                            ...m.pbr,
                            ...(key === "receive-ao-area"
                              ? { receiveAoRegion: Boolean(val) }
                              : { receiveVideoFusion: Boolean(val) }),
                          },
                        }
                      })
                      return { ...prevDoc, materials: nextMats }
                    }
                    return prevDoc
                  }
                : undefined,
          })
        }
        const hasSpecialSideEffect = (key: string) =>
          (matchedNode &&
            nodeDefsMap.get(key)?.group === "物理仿真" &&
            (key === "enable-physics" ||
              key === "dynamic" ||
              key === "disable-sync" ||
              key === "mass" ||
              key === "shape")) ||
          (nodeKind === "water" && (key === "foam-width" || key === "flow-dir")) ||
          key === "receive-ao-area" ||
          key === "receive-video-fusion" ||
          (schemaType === "animation" && key === "target-id") ||
          (schemaType === "ground" && key === "affect-targets") ||
          key === "origin-current" ||
          key === "ground-size" ||
          (isNativeShanhaibiSchemaNode &&
            (key === "enable" || key === "visible" || key === "position" || key === "rotation"))
        const handleBatchSchemaPatch = (entries: Array<[string, unknown]>) => {
          if (entries.some(([key]) => hasSpecialSideEffect(key))) {
            for (const [key, val] of entries) {
              handleSingleSchemaPatch(key, val)
            }
            return
          }
          const normalizedEntries: Array<[string, unknown]> = entries.map(([key, val]) => {
            if ((key === "southDeg" || key === "northDeg") && isWebMercatorProjection) {
              return [key, Math.max(-85, Math.min(85, asNum(val, key === "southDeg" ? -85 : 85)))]
            }
            return [key, val]
          })
          const batchExt: Record<string, unknown> = {}
          for (const [key, val] of normalizedEntries) {
            batchExt[key] = val
          }
          commitLayerAndNodePatch({
            nodeExtPatch: matchedCuboid ? batchExt : undefined,
            nodeUpdater: (n) => applyNodeSchemaOptionBatchPatch(n, normalizedEntries),
          })
        }
        return (
      <SchemaGroupList
        idPrefix={`twin-node-${targetId}`}
        schemaType={schemaType}
        groups={nodeGroups}
        defsMap={nodeDefsMap}
        options={nodeOpts}
        disabled={transformDisabled}
        openSections={openSections}
        onToggleSection={setSectionOpen}
        onPatch={handleSingleSchemaPatch}
        onBatchPatch={handleBatchSchemaPatch}
        isOptionDisabled={(key) =>
          (key === "enable-physics" && ancestorPhysicsLocked) ||
          (key === "dynamic" && unboundConstraintLocked) ||
          (schemaType === "animation" &&
            key === "animation-count-frame" &&
            Boolean(nodeProps?.totalFramesLocked || nodeProps?.isLibraryModel))
        }
        renderGroupBanner={(groupName) => {
          const clipGroupName =
            nodeDefsMap.get("affect-targets")?.group ?? nodeDefsMap.get("clip")?.group
          const polyGroupName = nodeDefsMap.get("polygon-points")?.group ?? nodeGroups[0]?.group
          const shadowGroupName = nodeDefsMap.get("castShadows")?.group
          const firstGroupName = nodeGroups[0]?.group
          return (
            <>
              {groupName === "物理仿真" && ancestorPhysicsLocked && (
                <Alert className="mx-2 my-1 border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs">
                  <AlertCircle className="size-3.5 text-amber-400" aria-hidden="true" />
                  <AlertDescription className="text-[11px] text-amber-300">
                    父级已启用物理仿真，当前子节点不可单独开启
                  </AlertDescription>
                </Alert>
              )}
              {groupName === "物理仿真" && !ancestorPhysicsLocked && unboundConstraintLocked && (
                <Alert className="mx-2 my-1 border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs">
                  <AlertCircle className="size-3.5 text-amber-400" aria-hidden="true" />
                  <AlertDescription className="text-[11px] text-amber-300">
                    存在未绑定目标物体的约束，已锁定为静态物体
                  </AlertDescription>
                </Alert>
              )}
              {schemaType === "ground" &&
                clipTargetIsTransformGroup &&
                groupName === (clipGroupName ?? firstGroupName) && (
                  <Alert variant="destructive" className="mx-2 my-1 px-2.5 py-2 text-xs">
                    <AlertCircle className="size-3.5" aria-hidden="true" />
                    <AlertTitle className="text-xs">裁切目标类型不兼容（E5）</AlertTitle>
                    <AlertDescription className="text-[11px]">
                      裁切目标必须为网格模型（不能为模型组/变换组）
                    </AlertDescription>
                  </Alert>
                )}
              {((nodeKind === "primitive" && nodeProps?.shape === "polygonPlane") ||
                schemaType === "polygon-plane") &&
                groupName === polyGroupName && (
                  <div className="mx-2 my-1 flex flex-col gap-1.5">
                    {polygonPointsCount < 3 && (
                      <Alert variant="destructive" className="px-2.5 py-2 text-xs">
                        <AlertCircle className="size-3.5" aria-hidden="true" />
                        <AlertDescription className="text-[11px]">
                          多边形平面至少需要 3 个顶点（当前 {polygonPointsCount} 个）
                        </AlertDescription>
                      </Alert>
                    )}
                    {onStartSurfaceAuthoring && (
                      <div className="flex items-center justify-between gap-2 rounded border border-border/60 bg-muted/20 px-2 py-1">
                        <span className="text-[11px] text-muted-foreground">
                          画布交互点位绘制（当前 {polygonPointsCount} 点）
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="default"
                          disabled={transformDisabled}
                          onClick={() =>
                            onStartSurfaceAuthoring(matchedNode?.id ?? effectiveLayerId ?? targetId)
                          }
                        >
                          编辑顶点
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              {isGroundE1Risk && groupName === shadowGroupName && (
                <Alert variant="destructive" className="mx-2 my-1 px-2.5 py-2 text-xs">
                  <AlertTriangle className="size-3.5" aria-hidden="true" />
                  <AlertDescription className="text-[11px]">
                    地面 Y != 0 且开启产生阴影可能导致自阴影摩尔纹（E1）
                  </AlertDescription>
                </Alert>
              )}
              {nodeKind === "videoFusion" &&
                hasVideoFusionMismatch &&
                groupName === firstGroupName && (
                  <Alert className="mx-2 my-1 px-2.5 py-2 text-xs">
                    <AlertCircle className="size-3.5" aria-hidden="true" />
                    <AlertDescription className="text-[11px]">
                      提示：目标网格或材质未启用「接收视频融合」，请在对应网格/材质属性中开启「接收视频融合」
                    </AlertDescription>
                  </Alert>
                )}
            </>
          )
        }}
        renderGroupFooter={(groupName) => {
          if (groupName === "模拟" && nodeKind === "shallowWater") {
            const swRunning = nodeProps?.running !== false
            return (
              <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2 pt-1">
                <Button
                  type="button"
                  size="xs"
                  variant={swRunning ? "default" : "outline"}
                  disabled={transformDisabled || swRunning}
                  onClick={() => commitPropsPatch({ running: true })}
                >
                  开始模拟
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={!swRunning ? "default" : "outline"}
                  disabled={transformDisabled || !swRunning}
                  onClick={() => commitPropsPatch({ running: false })}
                >
                  暂停模拟
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={transformDisabled}
                  onClick={() => {
                    commitPropsPatch({
                      running: true,
                      resetTick: asNum(nodeProps?.resetTick, 0) + 1,
                      updateCount: 0,
                    })
                    if (typeof window !== "undefined" && matchedNode?.id) {
                      window.dispatchEvent(
                        new CustomEvent("dt:shallow-water-update", {
                          detail: { nodeId: matchedNode.id, updateCount: 0 },
                        }),
                      )
                    }
                  }}
                >
                  重置模拟
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={transformDisabled}
                  onClick={() =>
                    commitPropsPatch({
                      gisDepthCaptured: true,
                      gisDepthCapturedTick: asNum(nodeProps?.gisDepthCapturedTick, 0) + 1,
                    })
                  }
                >
                  截取GIS深度
                </Button>
              </div>
            )
          }
          if (groupName === "材质笔刷" && nodeKind === "materialBrush") {
            return (
              <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2 pt-1">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={transformDisabled}
                  onClick={() => {
                    const nextTick = asNum(nodeProps?.terrainCapturedTick, 0) + 1
                    commitPropsPatch({
                      terrainCaptured: true,
                      terrainCapturedTick: nextTick,
                      "water-capture-mesh": `captured-terrain-${nextTick}`,
                    })
                  }}
                >
                  截取地形
                </Button>
              </div>
            )
          }
          return groupName === "物理仿真" && physicsEnabledNow ? (
            <div className="px-2.5 pb-2 pt-1">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => commitPropsPatch({ physicsResetNonce: Date.now() })}
              >
                <RotateCcw className="mr-1 size-3" aria-hidden="true" />
                重置物理模拟
              </Button>
            </div>
          ) : null
        }}
      />
        )
      })()}

      {/* Interactive Mode Controls */}
      {nodeKind === "water" &&
        (nodeProps?.waterKind === "lake" ||
          nodeProps?.waterKind === "pool" ||
          nodeProps?.waterKind === "river") &&
        (() => {
          const pts = Array.isArray(nodeProps?.points)
            ? (nodeProps.points as TwinVector3[])
            : []
          const minPts = nodeProps?.waterKind === "river" ? 2 : 3
          return (
            <InspectorSection
              title="水体点位编辑"
              open={openSections["water-points-actions"] ?? true}
              onOpenChange={(o) => setSectionOpen("water-points-actions", o)}
              onReset={() => commitPropsPatch({ points: [] })}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline" className="h-4 px-1 text-[10px]">
                  {pts.length} 个点 / 至少 {minPts} 点
                </Badge>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={transformDisabled}
                  onClick={() => onStartSurfaceAuthoring?.(matchedNode?.id ?? effectiveLayerId ?? targetId)}
                >
                  进入点位绘制
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={transformDisabled}
                  onClick={() => {
                    const idx = pts.length
                    const nextPt: TwinVector3 = [
                      displayCenter[0] + idx * 8,
                      nodeProps?.waterKind === "river" ? 0 : 1,
                      displayCenter[2] + (idx % 2) * 8,
                    ]
                    commitPropsPatch({ points: [...pts, nextPt] })
                  }}
                >
                  添加点位
                </Button>
                {pts.length > 0 && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={transformDisabled}
                    onClick={() => commitPropsPatch({ points: [] })}
                  >
                    清空点位
                  </Button>
                )}
              </div>
            </InspectorSection>
          )
        })()}

      {nodeKind === "shallowWater" && (() => {
        const running = nodeProps?.running !== false
        const outflows = readOutflowPoints(nodeProps?.outflowPoints ?? nodeProps?.["outflow-points"])
        const gisCaptured = Boolean(nodeProps?.gisDepthCaptured)
        return (
          <InspectorSection
            title="浅水模拟控制"
            open={openSections["shallow-water-actions"] ?? true}
            onOpenChange={(o) => setSectionOpen("shallow-water-actions", o)}
            onReset={() =>
              commitPropsPatch({
                running: true,
                resetTick: asNum(nodeProps?.resetTick, 0) + 1,
              })
            }
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className="h-4 px-1 text-[10px]">
                {running ? "模拟中" : "已暂停"}
              </Badge>
              <Button
                type="button"
                size="xs"
                variant={running ? "default" : "outline"}
                disabled={transformDisabled || running}
                onClick={() => commitPropsPatch({ running: true })}
              >
                开始模拟
              </Button>
              <Button
                type="button"
                size="xs"
                variant={!running ? "secondary" : "outline"}
                disabled={transformDisabled || !running}
                onClick={() => commitPropsPatch({ running: false })}
              >
                暂停模拟
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={transformDisabled}
                onClick={() => {
                  commitPropsPatch({
                    running: true,
                    resetTick: asNum(nodeProps?.resetTick, 0) + 1,
                    updateCount: 0,
                  })
                  if (typeof window !== "undefined" && matchedNode?.id) {
                    window.dispatchEvent(
                      new CustomEvent("dt:shallow-water-update", {
                        detail: { nodeId: matchedNode.id, updateCount: 0 },
                      }),
                    )
                  }
                }}
              >
                重置模拟
              </Button>
              <Button
                type="button"
                size="xs"
                variant={gisCaptured ? "secondary" : "outline"}
                disabled={transformDisabled}
                onClick={() =>
                  commitPropsPatch({
                    gisDepthCaptured: true,
                    gisDepthCapturedTick: asNum(nodeProps?.gisDepthCapturedTick, 0) + 1,
                  })
                }
              >
                截取GIS深度
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={transformDisabled}
                onClick={() => {
                  const offsetX = (outflows.length % 4) * 6 - 3
                  const next = [
                    ...outflows,
                    {
                      position: [offsetX, 1, 0] as TwinVector3,
                      radius: 10,
                      flowRate: 5,
                    },
                  ]
                  commitPropsPatch({ outflowPoints: next })
                }}
              >
                添加出水点
              </Button>
            </div>
            {gisCaptured && (
              <p className="text-[11px] text-emerald-400">已截取GIS深度数据</p>
            )}
            {outflows.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-1">
                {outflows.map((pt, idx) => (
                  <div
                    key={`outflow-${idx}`}
                    className="flex flex-col gap-1 rounded-[2px] border border-border bg-card p-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium">出水点 {idx + 1}</span>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`删除出水点 ${idx + 1}`}
                        disabled={transformDisabled}
                        onClick={() =>
                          commitPropsPatch({
                            outflowPoints: outflows.filter((_, i) => i !== idx),
                          })
                        }
                      >
                        <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
                      </Button>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {(["X", "Y", "Z"] as const).map((axis, ai) => (
                        <ValidatedNumberInput
                          id={`twin-outflow-${targetId}-${idx}-${axis}`}
                          key={`outflow-${idx}-${axis}`}
                          value={pt.position[ai]}
                          min={-MAX_COORDINATE}
                          max={MAX_COORDINATE}
                          step={0.5}
                          prefix={axis}
                          disabled={transformDisabled}
                          ariaLabel={`出水点 ${idx + 1} ${axis}`}
                          onCommit={(v) => {
                            const pos: TwinVector3 = [...pt.position] as TwinVector3
                            pos[ai] = v
                            const next = outflows.map((item, i) =>
                              i === idx ? { ...item, position: pos } : item,
                            )
                            commitPropsPatch({ outflowPoints: next })
                          }}
                        />
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      <ValidatedNumberInput
                        id={`twin-outflow-${targetId}-${idx}-radius`}
                        value={pt.radius}
                        min={0.1}
                        max={200}
                        step={0.5}
                        prefix="半径"
                        disabled={transformDisabled}
                        ariaLabel={`出水点 ${idx + 1} 半径`}
                        onCommit={(v) => {
                          const next = outflows.map((item, i) =>
                            i === idx ? { ...item, radius: v } : item,
                          )
                          commitPropsPatch({ outflowPoints: next })
                        }}
                      />
                      <ValidatedNumberInput
                        id={`twin-outflow-${targetId}-${idx}-flow`}
                        value={pt.flowRate}
                        min={0.1}
                        max={500}
                        step={0.5}
                        prefix="流量"
                        disabled={transformDisabled}
                        ariaLabel={`出水点 ${idx + 1} 流量`}
                        onCommit={(v) => {
                          const next = outflows.map((item, i) =>
                            i === idx ? { ...item, flowRate: v } : item,
                          )
                          commitPropsPatch({ outflowPoints: next })
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </InspectorSection>
        )
      })()}

      {nodeKind === "materialBrush" && (() => {
        const brushActive = Boolean(nodeProps?.brushActive)
        const eraseMode =
          Boolean(nodeProps?.eraseMode) || nodeProps?.materialToolMode === "erase"
        const strokes = Array.isArray(nodeProps?.strokes)
          ? (nodeProps.strokes as Array<{ points?: TwinVector3[]; radius?: number; strength?: number }>)
          : []
        const radius = asNum(nodeProps?.brushRadius ?? nodeProps?.["brush-radius"], 2)
        const brushStrength = Math.min(
          1,
          Math.max(0.05, asNum(nodeProps?.brushStrength ?? nodeProps?.strength, 1)),
        )
        const targetMaterialId = asStr(nodeProps?.targetMaterialId) ?? ""
        const ownWaterMatId = matchedNode?.materialId
        const activeChannel: "water" | "layer" =
          nodeProps?.activeBrushChannel === "water" ? "water" : "layer"
        const selectableBrushMaterials = materials.filter(
          (m) => m.kind === "pbr" || (ownWaterMatId !== undefined && m.id === ownWaterMatId),
        )
        const selectMatValue =
          targetMaterialId && selectableBrushMaterials.some((m) => m.id === targetMaterialId)
            ? targetMaterialId
            : activeChannel === "water" &&
                ownWaterMatId &&
                selectableBrushMaterials.some((m) => m.id === ownWaterMatId)
              ? ownWaterMatId
              : "__default__"
        return (
          <InspectorSection
            title="材质笔刷绘制"
            open={openSections["material-brush-actions"] ?? true}
            onOpenChange={(o) => setSectionOpen("material-brush-actions", o)}
            onReset={() =>
              commitPropsPatch({
                targetMaterialId: "",
                activeBrushChannel: "layer",
                brushStrength: 1,
                strength: 1,
                brushActive: false,
                eraseMode: false,
                materialToolMode: "move",
                strokes: [],
                strokeChannels: [],
                strokeMaterialIds: [],
              })
            }
          >
            <div className="flex flex-col gap-1.5">
              {selectableBrushMaterials.length > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-xs text-muted-foreground">绘制材质</span>
                  <Select
                    value={selectMatValue}
                    disabled={transformDisabled}
                    onValueChange={(val) => {
                      const nextMatId = val === "__default__" ? "" : val
                      const isWaterSelection =
                        ownWaterMatId !== undefined && nextMatId === ownWaterMatId
                      commitPropsPatch({
                        targetMaterialId: nextMatId,
                        activeBrushChannel: isWaterSelection ? "water" : "layer",
                      })
                    }}
                  >
                    <SelectTrigger
                      aria-label="材质笔刷目标材质"
                      className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                    >
                      <SelectValue placeholder="默认地表贴花材质">
                        {selectMatValue === "__default__"
                          ? "默认材质"
                          : (selectableBrushMaterials.find((m) => m.id === selectMatValue)?.name ??
                            selectMatValue)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__default__" className="text-xs">
                        默认材质
                      </SelectItem>
                      {selectableBrushMaterials.map((m) => (
                        <SelectItem key={m.id} value={m.id} className="text-xs">
                          {m.name || m.id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="shrink-0 text-xs text-muted-foreground">笔刷强度</span>
                <ValidatedNumberInput
                  id={`${syntheticNode.id}-brush-strength`}
                  ariaLabel="笔刷强度"
                  value={brushStrength}
                  min={0.05}
                  max={1}
                  step={0.05}
                  disabled={transformDisabled}
                  onCommit={(v) => commitPropsPatch({ brushStrength: v, strength: v })}
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline" className="h-4 px-1 text-[10px]">
                  {strokes.length} 笔触
                </Badge>
                <Button
                  type="button"
                  size="xs"
                  variant={brushActive && !eraseMode ? "default" : "outline"}
                  disabled={transformDisabled}
                  onClick={() =>
                    commitPropsPatch({
                      brushActive: !(brushActive && !eraseMode),
                      eraseMode: false,
                      materialToolMode: brushActive && !eraseMode ? "move" : "paint",
                    })
                  }
                >
                  {brushActive && !eraseMode ? "停止绘制" : "开始绘制"}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={brushActive && eraseMode ? "default" : "outline"}
                  disabled={transformDisabled}
                  onClick={() =>
                    commitPropsPatch({
                      brushActive: !(brushActive && eraseMode),
                      eraseMode: !(brushActive && eraseMode),
                      materialToolMode: brushActive && eraseMode ? "move" : "erase",
                    })
                  }
                >
                  {brushActive && eraseMode ? "退出擦除" : "橡皮擦"}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={transformDisabled}
                  onClick={() => {
                    const offset = strokes.length * 2
                    const next = [
                      ...strokes,
                      {
                        points: [
                          [displayCenter[0] + offset, displayCenter[1], displayCenter[2]],
                          [displayCenter[0] + offset + 4, displayCenter[1], displayCenter[2] + 2],
                        ] as TwinVector3[],
                        radius,
                        strength: brushStrength,
                      },
                    ]
                    const prevChRaw = Array.isArray(nodeProps?.strokeChannels)
                      ? (nodeProps.strokeChannels as unknown[])
                      : []
                    const prevMatRaw = Array.isArray(nodeProps?.strokeMaterialIds)
                      ? (nodeProps.strokeMaterialIds as unknown[])
                      : []
                    const resolvedMatId =
                      activeChannel === "water" ? (ownWaterMatId ?? targetMaterialId) : targetMaterialId
                    const nextChannels = [
                      ...strokes.map((_, idx) =>
                        prevChRaw[idx] === "water" || prevChRaw[idx] === "layer"
                          ? (prevChRaw[idx] as "water" | "layer")
                          : activeChannel,
                      ),
                      activeChannel,
                    ]
                    const nextMatIds = [
                      ...strokes.map((_, idx) =>
                        typeof prevMatRaw[idx] === "string"
                          ? (prevMatRaw[idx] as string)
                          : resolvedMatId,
                      ),
                      resolvedMatId,
                    ]
                    commitPropsPatch({
                      strokes: next,
                      strokeChannels: nextChannels,
                      strokeMaterialIds: nextMatIds,
                    })
                  }}
                >
                  添加笔触
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={transformDisabled}
                  onClick={() => {
                    const nextTick = asNum(nodeProps?.terrainCapturedTick, 0) + 1
                    commitPropsPatch({
                      terrainCaptured: true,
                      terrainCapturedTick: nextTick,
                      "water-capture-mesh": `captured-terrain-${nextTick}`,
                    })
                  }}
                >
                  截取地形
                </Button>
                {strokes.length > 0 && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={transformDisabled}
                    onClick={() =>
                      commitPropsPatch({ strokes: [], strokeChannels: [], strokeMaterialIds: [] })
                    }
                  >
                    清空笔触
                  </Button>
                )}
              </div>
            </div>
          </InspectorSection>
        )
      })()}

      {nodeKind === "vegetationBrush" && (() => {
        const paintActive = Boolean(nodeProps?.paintActive)
        const vegMode =
          nodeProps?.vegetationToolMode === "add" ||
          nodeProps?.vegetationToolMode === "erase" ||
          nodeProps?.vegetationToolMode === "brush"
            ? nodeProps.vegetationToolMode
            : "brush"
        const exceedCulled = Boolean(
          nodeProps?.["exceed-culled"] ?? nodeProps?.exceedCulled ?? false,
        )
        const instances = Array.isArray(nodeProps?.instances)
          ? (nodeProps.instances as Array<{
              position: TwinVector3
              rotationYDeg: number
              scale: number
              modelUrl: string
            }>)
          : []
        const vegModelUrl = asStr(nodeProps?.modelUrl ?? nodeProps?.gltfUrl) ?? ""
        const sizeMin = asNum(nodeProps?.sizeMin, 0.8)
        const sizeMax = asNum(nodeProps?.sizeMax, 1.2)
        const brushRadius = asNum(nodeProps?.brushRadius ?? nodeProps?.["brush-radius"], 5)
        return (
          <InspectorSection
            title="植被笔刷绘制"
            open={openSections["vegetation-brush-actions"] ?? true}
            onOpenChange={(o) => setSectionOpen("vegetation-brush-actions", o)}
            onReset={() =>
              commitPropsPatch({
                "exceed-culled": false,
                exceedCulled: false,
                paintActive: false,
                vegetationToolMode: "brush",
                instances: [],
              })
            }
          >
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">远离后剔除</span>
                <Switch
                  size="sm"
                  checked={exceedCulled}
                  disabled={transformDisabled}
                  aria-label="远离后剔除"
                  onCheckedChange={(checked) =>
                    commitPropsPatch({ "exceed-culled": checked, exceedCulled: checked })
                  }
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline" className="h-4 px-1 text-[10px]">
                  {instances.length} 株
                </Badge>
                <Button
                  type="button"
                  size="xs"
                  variant={paintActive && vegMode === "add" ? "default" : "outline"}
                  disabled={transformDisabled}
                  onClick={() =>
                    commitPropsPatch({
                      paintActive: !(paintActive && vegMode === "add"),
                      vegetationToolMode: "add",
                    })
                  }
                >
                  单个添加
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={paintActive && vegMode === "brush" ? "default" : "outline"}
                  disabled={transformDisabled}
                  onClick={() =>
                    commitPropsPatch({
                      paintActive: !(paintActive && vegMode === "brush"),
                      vegetationToolMode: "brush",
                    })
                  }
                >
                  {paintActive && vegMode === "brush" ? "停止绘制" : "绘制植被"}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={paintActive && vegMode === "erase" ? "default" : "outline"}
                  disabled={transformDisabled}
                  onClick={() =>
                    commitPropsPatch({
                      paintActive: !(paintActive && vegMode === "erase"),
                      vegetationToolMode: "erase",
                    })
                  }
                >
                  橡皮擦
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={transformDisabled}
                  onClick={() => {
                    const baseIdx = instances.length
                    const added = Array.from({ length: 5 }, (_, k) => {
                      const angle = ((baseIdx + k) * 72 * Math.PI) / 180
                      const dist = ((k + 1) / 5) * Math.max(1, brushRadius * 0.6)
                      const s = sizeMin + ((sizeMax - sizeMin) * ((k % 3) + 1)) / 3
                      return {
                        position: [
                          Number((displayCenter[0] + Math.cos(angle) * dist).toFixed(2)),
                          displayCenter[1],
                          Number((displayCenter[2] + Math.sin(angle) * dist).toFixed(2)),
                        ] as TwinVector3,
                        rotationYDeg: ((baseIdx + k) * 47) % 360,
                        scale: Number(s.toFixed(2)),
                        modelUrl: vegModelUrl,
                      }
                    })
                    commitPropsPatch({ instances: [...instances, ...added] })
                  }}
                >
                  喷洒植被簇
                </Button>
                {instances.length > 0 && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={transformDisabled}
                    onClick={() => commitPropsPatch({ instances: [] })}
                  >
                    清空植被
                  </Button>
                )}
              </div>
            </div>
          </InspectorSection>
        )
      })()}

      {nodeKind === "gisTerrain" && (() => {
        const terrainEditActive = Boolean(nodeProps?.terrainEditActive)
        const flattenZones = readFlattenZones(nodeProps?.flattenZones ?? nodeProps?.["flatten-zones"])
        return (
          <InspectorSection
            title="地形压平编辑"
            open={openSections["terrain-flatten-actions"] ?? true}
            onOpenChange={(o) => setSectionOpen("terrain-flatten-actions", o)}
            onReset={() => {
              setFlattenValidationError(null)
              commitPropsPatch({ terrainEditActive: false, flattenPolygons: false, flattenZones: [] })
            }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className="h-4 px-1 text-[10px]">
                {flattenZones.length} 区域
              </Badge>
              <Button
                type="button"
                size="xs"
                variant={terrainEditActive ? "secondary" : "default"}
                disabled={transformDisabled}
                onClick={() => {
                  setFlattenValidationError(null)
                  if (!terrainEditActive && flattenZones.length === 0) {
                    commitPropsPatch({
                      terrainEditActive: true,
                      flattenZones: [
                        {
                          id: "flatten-1",
                          name: "压平区域 1",
                          polygon: [],
                          heightOffset: 0,
                        },
                      ],
                    })
                  } else {
                    commitPropsPatch({ terrainEditActive: !terrainEditActive })
                  }
                }}
              >
                {terrainEditActive ? "退出地形编辑" : "地形编辑"}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={transformDisabled}
                onClick={() => {
                  setFlattenValidationError(null)
                  const cx = displayCenter[0]
                  const cy = displayCenter[1]
                  const cz = displayCenter[2]
                  const defaultPoly: TwinVector3[] = [
                    [cx - 10, cy, cz - 10],
                    [cx + 10, cy, cz - 10],
                    [cx + 10, cy, cz + 10],
                    [cx - 10, cy, cz + 10],
                  ]
                  if (flattenZones.length === 1 && flattenZones[0]!.polygon.length === 0) {
                    commitPropsPatch({
                      flattenZones: [{ ...flattenZones[0]!, polygon: defaultPoly }],
                      terrainEditActive: true,
                    })
                    return
                  }
                  const idx = flattenZones.length + 1
                  const next = [
                    ...flattenZones,
                    {
                      id: `flatten-${idx}`,
                      name: `压平区域 ${idx}`,
                      polygon: defaultPoly,
                      heightOffset: 0,
                    },
                  ]
                  commitPropsPatch({ flattenZones: next, terrainEditActive: true })
                }}
              >
                添加压平区域
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={transformDisabled}
                onClick={() => {
                  if (flattenZones.length === 0 || flattenZones.some((z) => z.polygon.length < 3)) {
                    setFlattenValidationError("地形压平多边形至少需要 3 个顶点，无法完成压平")
                    return
                  }
                  setFlattenValidationError(null)
                  commitPropsPatch({ terrainEditActive: false })
                }}
              >
                完成压平
              </Button>
            </div>
            {flattenValidationError && (
              <Alert variant="destructive" className="px-2.5 py-2 text-xs">
                <AlertCircle className="size-3.5" aria-hidden="true" />
                <AlertDescription className="text-[11px]">{flattenValidationError}</AlertDescription>
              </Alert>
            )}
            {flattenZones.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-1">
                {flattenZones.map((zone, zi) => (
                  <div
                    key={zone.id}
                    className="flex flex-col gap-1 rounded-[2px] border border-border bg-card p-1.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <Input
                        value={zone.name}
                        disabled={transformDisabled}
                        aria-label={`压平区域 ${zi + 1} 名称`}
                        className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                        onChange={(e) => {
                          const next = flattenZones.map((z, i) =>
                            i === zi ? { ...z, name: e.target.value } : z,
                          )
                          commitPropsPatch({ flattenZones: next })
                        }}
                      />
                      <Badge variant="outline" className="h-4 px-1 text-[10px]">
                        {zone.polygon.length} 顶点
                      </Badge>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`删除压平区域 ${zi + 1}`}
                        disabled={transformDisabled}
                        onClick={() =>
                          commitPropsPatch({
                            flattenZones: flattenZones.filter((_, i) => i !== zi),
                          })
                        }
                      >
                        <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
                      </Button>
                    </div>
                    <ValidatedNumberInput
                      id={`twin-flatten-${targetId}-${zi}-height`}
                      value={zone.heightOffset}
                      min={-1000}
                      max={1000}
                      step={0.5}
                      prefix="高程"
                      disabled={transformDisabled}
                      ariaLabel={`压平区域 ${zi + 1} 高度偏移`}
                      onCommit={(v) => {
                        const next = flattenZones.map((z, i) =>
                          i === zi ? { ...z, heightOffset: v } : z,
                        )
                        commitPropsPatch({ flattenZones: next })
                      }}
                    />
                    <div className="flex flex-col gap-1 pt-0.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] text-muted-foreground">多边形顶点</span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="h-5 px-1 text-[10px]"
                          disabled={transformDisabled}
                          onClick={() => {
                            const last = zone.polygon[zone.polygon.length - 1] ?? [
                              displayCenter[0],
                              displayCenter[1],
                              displayCenter[2],
                            ]
                            const nextPoly: TwinVector3[] = [
                              ...zone.polygon,
                              [last[0] + 5, last[1], last[2] + 5],
                            ]
                            if (nextPoly.length >= 3) setFlattenValidationError(null)
                            commitPropsPatch({
                              flattenZones: flattenZones.map((z, i) =>
                                i === zi ? { ...z, polygon: nextPoly } : z,
                              ),
                            })
                          }}
                        >
                          <Plus className="mr-0.5 size-2.5" aria-hidden="true" />
                          添加顶点
                        </Button>
                      </div>
                      {zone.polygon.map((pt, vi) => (
                        <div key={`${zone.id}-v-${vi}`} className="flex items-center gap-1">
                          <span className="w-8 shrink-0 font-mono text-[10px] text-muted-foreground">
                            V{vi + 1}
                          </span>
                          <TwinDraftNumberInput
                            key={`${zone.id}-v-${vi}-x`}
                            step="any"
                            value={Number(pt[0].toFixed(2))}
                            ariaLabel={`压平区域 ${zi + 1} 顶点 ${vi + 1} X`}
                            disabled={transformDisabled}
                            className="h-5 flex-1 rounded-[2px] px-1 font-mono text-[10px]"
                            onCommit={(xVal) => {
                              const nextPoly = zone.polygon.map((p, idx) =>
                                idx === vi ? ([xVal, p[1], p[2]] as TwinVector3) : p,
                              )
                              commitPropsPatch({
                                flattenZones: flattenZones.map((z, i) =>
                                  i === zi ? { ...z, polygon: nextPoly } : z,
                                ),
                              })
                            }}
                          />
                          <TwinDraftNumberInput
                            key={`${zone.id}-v-${vi}-z`}
                            step="any"
                            value={Number(pt[2].toFixed(2))}
                            ariaLabel={`压平区域 ${zi + 1} 顶点 ${vi + 1} Z`}
                            disabled={transformDisabled}
                            className="h-5 flex-1 rounded-[2px] px-1 font-mono text-[10px]"
                            onCommit={(zVal) => {
                              const nextPoly = zone.polygon.map((p, idx) =>
                                idx === vi ? ([p[0], p[1], zVal] as TwinVector3) : p,
                              )
                              commitPropsPatch({
                                flattenZones: flattenZones.map((z, i) =>
                                  i === zi ? { ...z, polygon: nextPoly } : z,
                                ),
                              })
                            }}
                          />
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={`删除压平区域 ${zi + 1} 顶点 ${vi + 1}`}
                            disabled={transformDisabled}
                            onClick={() => {
                              const nextPoly = zone.polygon.filter((_, idx) => idx !== vi)
                              commitPropsPatch({
                                flattenZones: flattenZones.map((z, i) =>
                                  i === zi ? { ...z, polygon: nextPoly } : z,
                                ),
                              })
                            }}
                          >
                            <X className="size-2.5 text-muted-foreground" aria-hidden="true" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </InspectorSection>
        )
      })()}

      {nodeKind === "tiles3d" && (() => {
        const monomers = readMonomerZones(nodeProps?.monomers)
        const patchMonomers = (next: EditableMonomerZone[]) => commitPropsPatch({ monomers: next })
        return (
          <InspectorSection
            title="单体化区块"
            open={openSections["tiles3d-monomers"] ?? true}
            onOpenChange={(o) => setSectionOpen("tiles3d-monomers", o)}
            onReset={() => patchMonomers([])}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className="h-4 px-1 text-[10px]">
                {monomers.length} 个
              </Badge>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={transformDisabled}
                onClick={() => {
                  const idx = monomers.length + 1
                  patchMonomers([
                    ...monomers,
                    {
                      id: `monomer-${idx}`,
                      name: `单体化区块 ${idx}`,
                      polygon: [
                        [-10, 0, -10],
                        [10, 0, -10],
                        [10, 0, 10],
                        [-10, 0, 10],
                      ],
                      overlayColor: "#38bdf8",
                      cull: false,
                      flatten: false,
                      heightOffset: 0,
                      listenHover: true,
                      cullPrecision: 1,
                    },
                  ])
                }}
              >
                绘制单体化区块
              </Button>
            </div>
            {monomers.length > 0 && (
              <div className="flex flex-col gap-2 pt-1">
                {monomers.map((mono, mi) => (
                  <div
                    key={mono.id}
                    className="flex flex-col gap-1.5 rounded-[2px] border border-border bg-card p-1.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <Input
                        value={mono.name}
                        disabled={transformDisabled}
                        aria-label={`单体化 ${mi + 1} 名称`}
                        className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                        onChange={(e) =>
                          patchMonomers(
                            monomers.map((m, i) => (i === mi ? { ...m, name: e.target.value } : m)),
                          )
                        }
                      />
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`删除单体化 ${mi + 1}`}
                        disabled={transformDisabled}
                        onClick={() => patchMonomers(monomers.filter((_, i) => i !== mi))}
                      >
                        <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
                      </Button>
                    </div>
                    <ColorPickerRow
                      id={`mono-color-${mono.id}`}
                      label="覆盖物颜色"
                      value={mono.overlayColor}
                      fallbackHex="#38bdf8"
                      disabled={transformDisabled}
                      onChange={(hex) =>
                        patchMonomers(
                          monomers.map((m, i) => (i === mi ? { ...m, overlayColor: hex } : m)),
                        )
                      }
                    />
                    <div className="flex items-center justify-between text-xs">
                      <span>监听鼠标移动事件</span>
                      <Switch
                        checked={mono.listenHover}
                        disabled={transformDisabled}
                        aria-label="监听鼠标移动事件"
                        onCheckedChange={(checked) =>
                          patchMonomers(
                            monomers.map((m, i) => (i === mi ? { ...m, listenHover: checked } : m)),
                          )
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span>是否压平</span>
                      <Switch
                        checked={mono.flatten}
                        disabled={transformDisabled}
                        aria-label="是否压平"
                        onCheckedChange={(checked) =>
                          patchMonomers(
                            monomers.map((m, i) => (i === mi ? { ...m, flatten: checked } : m)),
                          )
                        }
                      />
                    </div>
                    {mono.flatten && (
                      <ValidatedNumberInput
                        id={`twin-mono-${targetId}-${mi}-height`}
                        value={mono.heightOffset}
                        min={-1000}
                        max={1000}
                        step={0.5}
                        prefix="高度"
                        disabled={transformDisabled}
                        ariaLabel={`单体化 ${mi + 1} 压平高度偏移`}
                        onCommit={(v) =>
                          patchMonomers(
                            monomers.map((m, i) => (i === mi ? { ...m, heightOffset: v } : m)),
                          )
                        }
                      />
                    )}
                    <div className="flex items-center justify-between text-xs">
                      <span>开启裁剪</span>
                      <Switch
                        checked={mono.cull}
                        disabled={transformDisabled}
                        aria-label="开启裁剪"
                        onCheckedChange={(checked) =>
                          patchMonomers(
                            monomers.map((m, i) => (i === mi ? { ...m, cull: checked } : m)),
                          )
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="shrink-0">单体化剔除精度</span>
                      <ValidatedNumberInput
                        id={`twin-mono-${targetId}-${mi}-cull-precision`}
                        value={mono.cullPrecision}
                        min={0.01}
                        max={10}
                        step={0.05}
                        disabled={transformDisabled}
                        ariaLabel={`单体化剔除精度 ${mi + 1}`}
                        onCommit={(v) =>
                          patchMonomers(
                            monomers.map((m, i) =>
                              i === mi
                                ? { ...m, cullPrecision: Math.max(0.01, Math.min(10, v)) }
                                : m,
                            ),
                          )
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </InspectorSection>
        )
      })()}

      {nodeKind === "marker" && (() => {
        const items = readMarkerItems(nodeProps?.items)
        const draftKey = `${targetId}:marker`
        const textVal = csvDrafts[draftKey] ?? formatMarkerCsvLines(items)
        const csvCheck = validateAndParseMarkerCsv(textVal)
        return (
          <InspectorSection
            title="坐标数据"
            open={openSections["marker-csv-data"] ?? true}
            onOpenChange={(o) => setSectionOpen("marker-csv-data", o)}
            onReset={() => {
              setCsvDrafts((prev) => ({ ...prev, [draftKey]: "" }))
              commitPropsPatch({ items: [] })
            }}
          >
            <div className="flex items-center justify-between">
              <p className="text-[11px] text-muted-foreground">
                每行一个标记（ID, 名称, X, Y, Z 或 名称, X, Y, Z）：
              </p>
              <Badge variant="outline" className="h-4 px-1 text-[10px]">
                {items.length} 点
              </Badge>
            </div>
            <Textarea
              value={textVal}
              disabled={transformDisabled}
              aria-label="坐标数据"
              rows={3}
              placeholder="m-1, 站点A, 10, 0, -5"
              className="min-h-[60px] rounded-[2px] font-mono text-[11px]"
              onChange={(e) =>
                setCsvDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))
              }
            />
            {csvCheck.error && (
              <Alert variant="destructive" className="px-2.5 py-1.5 text-xs">
                <AlertCircle className="size-3.5" aria-hidden="true" />
                <AlertDescription className="text-[11px]">{csvCheck.error}</AlertDescription>
              </Alert>
            )}
            {!csvCheck.error && csvCheck.warning && (
              <Alert variant="destructive" className="px-2.5 py-1.5 text-xs">
                <AlertTriangle className="size-3.5" aria-hidden="true" />
                <AlertDescription className="text-[11px]">{csvCheck.warning}</AlertDescription>
              </Alert>
            )}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={transformDisabled || Boolean(csvCheck.error)}
              onClick={() => {
                const parsed = validateAndParseMarkerCsv(textVal)
                if (parsed.error) return
                commitPropsPatch({ items: parsed.items })
              }}
            >
              应用坐标数据
            </Button>
          </InspectorSection>
        )
      })()}

      {nodeKind === "fence" && (() => {
        const points = Array.isArray(nodeProps?.points)
          ? (nodeProps.points as unknown[]).map((p) => asVec3(p, [0, 0, 0]))
          : []
        const draftKey = `${targetId}:fence`
        const textVal = csvDrafts[draftKey] ?? formatFenceCsvLines(points)
        const fenceCheck = validateAndParseFenceCsv(textVal)
        return (
          <InspectorSection
            title="围栏坐标"
            open={openSections["fence-csv-data"] ?? true}
            onOpenChange={(o) => setSectionOpen("fence-csv-data", o)}
            onReset={() => {
              setCsvDrafts((prev) => ({ ...prev, [draftKey]: "" }))
              commitPropsPatch({ points: [] })
            }}
          >
            <div className="flex items-center justify-between">
              <p className="text-[11px] text-muted-foreground">
                每行一个顶点（X, Y, Z）：
              </p>
              <Badge variant="outline" className="h-4 px-1 text-[10px]">
                {points.length} 点
              </Badge>
            </div>
            <Textarea
              value={textVal}
              disabled={transformDisabled}
              aria-label="围栏坐标"
              rows={3}
              placeholder="-10, 0, -10&#10;10, 0, -10&#10;10, 0, 10"
              className="min-h-[60px] rounded-[2px] font-mono text-[11px]"
              onChange={(e) =>
                setCsvDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))
              }
            />
            {fenceCheck.error && (
              <Alert variant="destructive" className="px-2.5 py-1.5 text-xs">
                <AlertCircle className="size-3.5" aria-hidden="true" />
                <AlertDescription className="text-[11px]">{fenceCheck.error}</AlertDescription>
              </Alert>
            )}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={transformDisabled || Boolean(fenceCheck.error)}
              onClick={() => {
                const parsed = validateAndParseFenceCsv(textVal)
                if (parsed.error) return
                commitPropsPatch({ points: parsed.points })
              }}
            >
              应用围栏坐标
            </Button>
          </InspectorSection>
        )
      })()}

      {nodeKind === "flyline" && (() => {
        const rawPairs = Array.isArray(nodeProps?.pairs) ? nodeProps.pairs : []
        const firstRaw =
          rawPairs[0] && typeof rawPairs[0] === "object"
            ? (rawPairs[0] as Record<string, unknown>)
            : null
        const startPos = asVec3(firstRaw?.start ?? nodeProps?.start, [-2, 0, 0])
        const endPos = asVec3(firstRaw?.end ?? nodeProps?.end, [2, 0, 0])
        const curvature = asNum(firstRaw?.curvature ?? nodeProps?.curvature, 0.4)
        const speed = asNum(firstRaw?.speed ?? nodeProps?.uvSpeed, 1.5)
        const isZeroLength =
          Math.hypot(
            endPos[0] - startPos[0],
            endPos[1] - startPos[1],
            endPos[2] - startPos[2],
          ) < 1e-4
        const updateFirstPair = (patch: { start?: TwinVector3; end?: TwinVector3 }) => {
          const basePair = firstRaw
            ? { ...firstRaw }
            : { id: "pair-1", start: startPos, end: endPos, curvature, speed }
          const nextFirst = {
            ...basePair,
            start: patch.start ?? startPos,
            end: patch.end ?? endPos,
          }
          const nextPairs = rawPairs.length > 0 ? [nextFirst, ...rawPairs.slice(1)] : [nextFirst]
          commitPropsPatch({ pairs: nextPairs })
        }
        return (
          <InspectorSection
            title="飞线起止点"
            open={openSections["flyline-endpoints"] ?? true}
            onOpenChange={(o) => setSectionOpen("flyline-endpoints", o)}
            onReset={() => updateFirstPair({ start: [-2, 0, 0], end: [2, 0, 0] })}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-1.5">
              <PropertyRow label="起始位置" disabled={transformDisabled} stacked>
                <div className="grid grid-cols-3 gap-1">
                  {(["X", "Y", "Z"] as const).map((axis, idx) => (
                    <ValidatedNumberInput
                      key={`flyline-start-${axis}`}
                      id={`twin-flyline-${targetId}-start-${axis.toLowerCase()}`}
                      value={Number(startPos[idx].toFixed(3))}
                      min={-MAX_COORDINATE}
                      max={MAX_COORDINATE}
                      step="any"
                      disabled={transformDisabled}
                      prefix={axis}
                      suffix="m"
                      ariaLabel={`起始位置 ${axis}`}
                      onCommit={(val) => {
                        const nextStart: TwinVector3 = [...startPos]
                        nextStart[idx] = val
                        updateFirstPair({ start: nextStart })
                      }}
                    />
                  ))}
                </div>
              </PropertyRow>
              <PropertyRow label="结束位置" disabled={transformDisabled} stacked>
                <div className="grid grid-cols-3 gap-1">
                  {(["X", "Y", "Z"] as const).map((axis, idx) => (
                    <ValidatedNumberInput
                      key={`flyline-end-${axis}`}
                      id={`twin-flyline-${targetId}-end-${axis.toLowerCase()}`}
                      value={Number(endPos[idx].toFixed(3))}
                      min={-MAX_COORDINATE}
                      max={MAX_COORDINATE}
                      step="any"
                      disabled={transformDisabled}
                      prefix={axis}
                      suffix="m"
                      ariaLabel={`结束位置 ${axis}`}
                      onCommit={(val) => {
                        const nextEnd: TwinVector3 = [...endPos]
                        nextEnd[idx] = val
                        updateFirstPair({ end: nextEnd })
                      }}
                    />
                  ))}
                </div>
              </PropertyRow>
              {isZeroLength && (
                <Alert className="px-2.5 py-1.5 text-xs">
                  <AlertTriangle className="size-3.5" aria-hidden="true" />
                  <AlertDescription className="text-[11px]">
                    飞线起点与终点重合（零长度），将跳过飞线网格生成
                  </AlertDescription>
                </Alert>
              )}
            </FieldGroup>
          </InspectorSection>
        )
      })()}

      {nodeKind === "heatmap" && (() => {
        const points = readHeatmapPoints(nodeProps?.points)
        const draftKey = `${targetId}:heatmap`
        const textVal = csvDrafts[draftKey] ?? formatHeatmapCsvLines(points)
        return (
          <InspectorSection
            title="热力数据"
            open={openSections["heatmap-csv-data"] ?? true}
            onOpenChange={(o) => setSectionOpen("heatmap-csv-data", o)}
            onReset={() => {
              setCsvDrafts((prev) => ({ ...prev, [draftKey]: "" }))
              commitPropsPatch({ points: [] })
            }}
          >
            <div className="flex items-center justify-between">
              <p className="text-[11px] text-muted-foreground">
                每行一个采样点（X, Y, Z, 热力值）：
              </p>
              <Badge variant="outline" className="h-4 px-1 text-[10px]">
                {points.length} 点
              </Badge>
            </div>
            <Textarea
              value={textVal}
              disabled={transformDisabled}
              aria-label="热力数据"
              rows={3}
              placeholder="0, 0, 0, 80"
              className="min-h-[60px] rounded-[2px] font-mono text-[11px]"
              onChange={(e) =>
                setCsvDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))
              }
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={transformDisabled}
              onClick={() => {
                const parsed = parseHeatmapCsvLines(textVal)
                commitPropsPatch({ points: parsed })
              }}
            >
              应用热力数据
            </Button>
          </InspectorSection>
        )
      })()}
    </div>
  )
}
