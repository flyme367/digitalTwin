import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  AlertCircle,
  ArrowRight,
  ArrowRightLeft,
  ChevronDown,
  CircleX,
  FileCode2,
  FolderOpen,
  Link2,
  Lock,
  Unlink2,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { GroupFlowControls } from "@/components/inspector/GroupFlowControls"
import {
  columnTextFontFamilies,
  columnTextFontFamilyOption,
} from "@/vendor/data-wind/data/columnChart"

const KIT_EXTRA_FONT_FAMILIES = [
  { value: "庞门正道标题体", label: "庞门正道标题体" },
  { value: "DIN", label: "DIN" },
  { value: "思源黑体", label: "思源黑体" },
  { value: "阿里妈妈刀隶体", label: "阿里妈妈刀隶体" },
  { value: "阿里妈妈数黑体", label: "阿里妈妈数黑体" },
  { value: "等线", label: "等线" },
  { value: "Aa机甲黑", label: "Aa机甲黑" },
] as const

const KIT_FONT_FAMILY_OPTIONS = [...columnTextFontFamilies, ...KIT_EXTRA_FONT_FAMILIES]
import {
  ColorPickerRow,
  InspectorSection,
  MIN_POSITIVE_F32,
  PanelOptionRow,
  PropertyRow,
  SHANHAIBI_TOOLTIPS,
  SectionCaret,
  ValidatedNumberInput,
  normalizeSixHex,
} from "@/components/inspector/primitives"
import type { OptionRoleDescriptor } from "@/components/inspector/OptionRoleMenu"
import {
  ResponsiveConstraintsPreview,
  SHANHAIBI_RESPONSIVE_X_OPTIONS,
  SHANHAIBI_RESPONSIVE_Y_OPTIONS,
  normalizeResponsiveX,
  normalizeResponsiveY,
  useIsInsideFluidContainer,
} from "@/lib/boardResponsiveLayout"
import {
  isCssGradientString,
  kitValueToCssColorOrGradient,
  parseCssPaint,
  rgbaToHexa,
} from "@/lib/cssPaint"
import { defaultBoardLayerSize } from "@/lib/presetDefaults"
import { uploadJsonAssetFile } from "@/lib/projectAssets"
import { projectsApi } from "@/lib/projects"
import { normalizeRgbTintToHex, normalizeTintToRgbTuple } from "@/lib/twinSceneTypes"
import { kitAssetUrl } from "@/kits/catalog"
import {
  isKitOptionVisible,
  kitComponentMeta,
  kitIsCanonicalOptionHidden,
  kitOptionDefinitionsFor,
  kitOptionGroupsFor,
  kitPieceOptionDefinitionsFor,
  kitWeatherCities,
  type KitOptionGroup,
} from "@/kits/optionSchema"
import {
  findPipesConnectedToLayer,
  isEquipment25dLayer,
  isPipeFlowLayer,
  type PipeRouteMode,
  type PipeStyleKind,
} from "@/kits/pipeConnect"
import {
  applyKitOptionPatch,
  applyKitPieceOptionPatch,
  kitBoolean,
  kitColorAlpha,
  kitFileUrl,
  kitGroupLockState,
  kitNumber,
  kitPieceAt,
  kitRecord,
  kitString,
  kitTextFont,
  kitWidgetKind,
} from "@/kits/runtime"
import type { KitOptionChoice, KitOptionDefinition, ReferenceKitPiece } from "@/kits/types"
import { KIT_WEATHER_TYPE } from "@/kits/weather"
import type { DataConditionDef } from "@/lib/api"
import {
  boardHeight,
  boardHeightPx,
  boardPixelsPerUnit,
  boardWidth,
  boardWidthPx,
} from "@/lib/boardGeometry"
import { syncCityBuilderKitToTwinScene } from "@/lib/cityBuilderTwinSync"
import { resizeBoardPanel } from "@/lib/boardGroupPanels"
import type { EditableLayer } from "@/lib/editorTypes"
import { isBoardGroupPanel } from "@/lib/layerHierarchy"
import { IMAGE_UPLOAD_ACCEPT, uploadImageAsDataUrl } from "@/lib/imageUpload"
import type { Vector } from "@/lib/projects"
import { cn } from "@/lib/utils"

export interface KitConfigPanelProps {
  layer: EditableLayer
  boardLayers?: EditableLayer[]
  boardPixelSize?: [number, number]
  disabled?: boolean
  tab?: "style"
  liveTransform?: { id: string; center: Vector; size: Vector; rotation?: number } | null
  dataConditions?: DataConditionDef[]
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  onSelectLayer?: (id: string) => void
  onConnectPipe?: (
    fromLayerId: string,
    toLayerId: string,
    options?: { pipeStyle?: PipeStyleKind; routeMode?: PipeRouteMode },
  ) => void
  onCaptureCover?: (layerId: string) => Promise<string | undefined>
}

const CANONICAL_EXCLUDED_STYLE_GROUPS = new Set([
  "基本设置",
  "展示设置",
  "大小&位置",
  "响应式布局",
  "边框设置",
  "背景设置",
  "组件封面",
])

const BASIC_DEDUP_KEYS = new Set([
  "opacity",
  "no-events",
  "container-layout",
  "disable-cache",
])

const COMMON_SIZE_KEYS = new Set(["size", "width-mode", "height-mode", "position", "rotate"])
const COMMON_RESPONSIVE_KEYS = new Set(["responsive-x", "responsive-y"])
const COMMON_BORDER_KEYS = new Set([
  "border",
  "border-color",
  "border-width",
  "border-radius",
  "border-style",
])
const COMMON_BACKGROUND_KEYS = new Set([
  "background",
  "background-color",
  "background-image",
  "background-fill-type",
  "use-nine-patch",
  "nine-patch",
  "background-image-scale",
  "background-image-position",
  "background-blur",
])
const COMMON_COVER_KEYS = new Set(["cover-path"])

const PAIR_JSON_KEYS = new Set([
  "button-size",
  "reset-icon-offset",
  "main-element-position",
  "main-element-size",
  "monitor-scale",
  "title-size",
  "title-position",
  "node-name-offset",
  "icon-offset",
  "text-tilt",
  "text-position-relative",
  "layout",
  "spacing",
  "item-size",
  "list-display-count-grid",
  "confirm-button-size",
  "panel-layout-custom-offset",
  "follow-mouse-offset",
])

const QUAD_JSON_KEYS = new Set([
  "dropdown-drop-padding",
  "dropdown-select-padding",
  "padding",
  "text-padding",
  "cell-padding",
  "date-padding",
])

const VEC3_JSON_KEYS = new Set([
  "position",
  "rotation",
  "scaling",
  "box-size",
  "independent-origin-point",
  "adaptive-origin-point",
  "preset-origin-point",
  "birds-position",
  "birds-position-range",
  "sun-shadow-areaCenter",
  "sun-shadow-areaSize",
  "camera-target",
  "collision-ellipsoid-size",
  "center",
  "size",
  "offset",
  "reflection-box-size",
  "refraction-box-size",
  "perspective-vector",
  "outletPosition",
  "focus-offset",
  "collider-offset",
])

const RANGE_JSON_KEYS = new Set([
  "display-distance-range",
  "map-zoom-interval",
  "z-distance",
  "perspective-radius",
  "perspective-beta",
  "perspective-alpha",
  "follow-distance-limits",
  "follow-height-offset-limits",
  "follow-rotation-limits",
])

const VEC2_JSON_KEYS = new Set([
  "ground-size",
  "compass-offset",
  "compass-size",
  "screen-offset",
  "angular-sensibility",
  "video-size",
])

const CAMERA_SLIDER_KEYS = new Set([
  "fov",
  "view-size",
  "speed",
  "angular-speed",
  "vertical-angular-speed",
  "panning-speed",
  "inertia",
  "panning-inertia",
  "wheel-delta-percentage",
  "base-panning-sensibility",
  "wheelPrecision",
])

const SCENE_SLIDER_KEYS = new Set([
  "contrast",
  "saturation",
  "hue",
  "density",
  "brightness",
  "exposure",
  "bloom-weight",
  "bloom-texture-ratio",
  "bloom-level-kernel",
  "glow-intensity",
  "glow-main-texture-ratio",
  "SSR-strength",
  "SSR-reflection-energy-attenuation",
  "SSR-blur-strength",
  "ssao-strength",
  "ssao-radius",
  "motion-blur-strength",
  "motion-blur-samples",
  "depth-of-field-factor",
  "depth-of-field-focus-distance",
  "heat-distortion-strength",
  "heat-distortion-density",
  "heat-distortion-frequency",
])

const SKY_SLIDER_KEYS = new Set([
  "sky-alpha",
  "sky-texture-intensity",
  "lensflare-intensity",
  "sun-intensity",
  "sun-azimuth",
  "sun-shadow-darkness",
  "sun-shadow-bias",
  "sun-shadow-bias2",
  "sun-shadow-normal-bias",
  "sun-shadow-normal-bias2",
  "sun-shadow-refresh-rate",
  "sun-shadow-lambda",
  "sun-shadow-max-building-height",
  "light-shaft-bloom-scale",
  "light-shaft-max-brightness",
  "contact-shadow-darkness",
  "contact-shadow-step-count",
  "contact-shadow-ray-length",
  "ambient-intensity",
  "enviroment-reflection-intensity",
  "enviroment-diffuse-intensity",
  "enviroment-texture-rotationY",
  "global-wind-speed",
  "global-wind-direction",
  "rainfall-strength",
  "ponding-strength",
  "lightning-frequency",
  "snowfall-strength",
  "snow-cover-strength",
  "starry",
  "lunar-phase",
  "moon-scale",
  "sky-cloudy",
  "density-multiplier",
  "shape-coverage",
  "shape-scale",
  "erosion-factor",
  "erosion-scale",
  "cirrus-cloudy",
  "cirrus-rain",
  "cloud-wind-speed",
  "cloud-wind-direction",
  "fog-density",
  "fog-height-falloff",
  "fog-max-opacity",
  "fog-directional-inscattering-exponent",
  "fog2-density",
  "fog2-height-falloff",
  "volumetric-fog-extinction-scale",
  "multi-scattering-factor",
  "rayleigh-exponential-distribution",
  "rayleigh-scattering-scale",
  "mie-exponential-distribution",
  "mie-scattering-scale",
  "mie-absorption-scale",
  "mie-anisotropy",
])

const SKY_SEGMENTED_RADIO_KEYS = new Set([
  "sky-type",
  "sky-texture-type",
  "sun-shadowGenerator-type",
  "sun-cascadedShadow-rangeMode",
  "sun-shadowGenerator-numCascades",
  "sun-shadowMapSize",
  "sun-shadow-rangeMode",
  "select-weather",
  "cloud-quality",
  "cloud-control",
  "cirrus-type",
])

const CONTROL_SEGMENTED_RADIO_KEYS = new Set([
  "animation-type",
  "background-fill-type",
  "bar-direction",
  "border-click-style",
  "border-default-style",
  "border-hover-style",
  "border-style",
  "button-option-setting",
  "button-position-vertical",
  "carousel-loop-type",
  "carousel-type",
  "container-layout",
  "data-select",
  "data-max-type",
  "dropdown-background-image-type",
  "dropdown-default-type",
  "dropdown-drop-option-background-image-type",
  "dropdown-option-background-image-type",
  "dropdown-option-setting",
  "icon-position",
  "input-mode",
  "input-text-align",
  "item-default-image-fill",
  "item-selected-image-fill",
  "layout-setting",
  "line-border-style",
  "list-dot-shape",
  "list-page-direction",
  "list-scroll-direction",
  "options-border-style",
  "options-drop-border-style",
  "overflow",
  "page-button-type",
  "select-default-type",
  "swatch-shape",
  "text-Type",
  "text-align",
  "text-arrangement",
  "text-overflow",
  "text-position",
  "text-vertical",
  "time-begin-mode",
  "timing-mode",
  "tree-border-style",
  "tree-option-setting",
  "weather-direction",
  "wind-type",
])

const NUMBER_UNIT_SUFFIX: Record<string, string> = {
  "camera-alpha": "°",
  "camera-beta": "°",
  "perspective-alpha-rotation-speed": "°",
  "camera-radius": "米",
  "depth-of-field-focus-distance": "毫米",
  "sun-azimuth": "°",
  "sun-shadow-frustumSize": "米",
  "sun-shadow-max-building-height": "米",
  "enviroment-texture-rotationY": "°",
  "global-wind-speed": "千米 / 小时",
  "global-wind-direction": "°",
  "lowest-cloud-altitude": "米",
  "cloud-thickness": "米",
  "cloud-wind-speed": "km/h",
  "cloud-wind-direction": "°",
  "fog-max-observer-height": "米",
  "fog-directional-inscattering-start-distance": "米",
  "pick-distance": "米",
}

const RANGE_UNIT_SUFFIX: Record<string, string> = {
  "z-distance": "米",
  "perspective-radius": "米",
  "follow-distance-limits": "米",
  "follow-height-offset-limits": "米",
  "perspective-beta": "°",
  "follow-rotation-limits": "°",
}

const RESPONSIVE_X_OPTIONS = SHANHAIBI_RESPONSIVE_X_OPTIONS

const RESPONSIVE_Y_OPTIONS = SHANHAIBI_RESPONSIVE_Y_OPTIONS

const POSITION_AXES = [
  {
    index: 0 as const,
    label: "X",
    suffix: "px",
    min: -boardWidthPx,
    max: boardWidthPx,
    toDisplay: (u: number) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d: number) => Math.max(-10_000, Math.min(10_000, d / boardPixelsPerUnit)),
  },
  {
    index: 2 as const,
    label: "Y",
    suffix: "px",
    min: -boardHeightPx,
    max: boardHeightPx,
    toDisplay: (u: number) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d: number) => Math.max(-10_000, Math.min(10_000, d / boardPixelsPerUnit)),
  },
] as const

const SIZE_AXES = [
  {
    index: 0 as const,
    label: "W",
    suffix: "px",
    min: 1,
    max: 16_384,
    toDisplay: (u: number) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d: number) =>
      Math.max(MIN_POSITIVE_F32, Math.min(Math.max(boardWidth, 16_384 / boardPixelsPerUnit), d / boardPixelsPerUnit)),
  },
  {
    index: 2 as const,
    label: "H",
    suffix: "px",
    min: 1,
    max: 16_384,
    toDisplay: (u: number) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d: number) =>
      Math.max(MIN_POSITIVE_F32, Math.min(Math.max(boardHeight, 16_384 / boardPixelsPerUnit), d / boardPixelsPerUnit)),
  },
] as const

function formatHexWithAlpha(colorOrGradient: unknown, alpha: number, fallback = "#38bdf8"): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1))
  const parsed = parseCssPaint(colorOrGradient)
  if (parsed && (parsed.kind === "linear" || parsed.kind === "radial")) {
    const stopParts = parsed.stops
      .map((s) => `${rgbaToHexa({ ...s.rgba, a: clamped })} ${Math.round(s.position * 100)}%`)
      .join(", ")
    return parsed.kind === "radial"
      ? `radial-gradient(circle, ${stopParts})`
      : `linear-gradient(${Math.round(parsed.angleDeg)}deg, ${stopParts})`
  }
  const normalized =
    (typeof colorOrGradient === "string" ? normalizeSixHex(colorOrGradient) : null) ??
    normalizeSixHex(fallback) ??
    "#38BDF8"
  if (clamped >= 0.995) return normalized.toLowerCase()
  const alphaByte = Math.round(clamped * 255)
    .toString(16)
    .padStart(2, "0")
  return `${normalized.toLowerCase()}${alphaByte}`
}

/** Preserve CSS gradients and `#RRGGBBAA` alpha chosen inside `ColorPickerPopover`. */
function resolveKitPickerColorOutput(picked: string, fallback = "#38bdf8"): string {
  const trimmed = picked.trim()
  if (isCssGradientString(trimmed)) return trimmed
  const parsed = parseCssPaint(trimmed)
  if (parsed && parsed.kind === "solid") {
    return formatHexWithAlpha(rgbaToHexa(parsed.rgba), parsed.rgba.a, fallback)
  }
  return formatHexWithAlpha(trimmed, 1, fallback)
}

interface SimpleFieldRef {
  uid: string
  alias: string
}

function isNinePatchOptionKey(key: string): boolean {
  return key.includes("nine-patch") && !key.includes("use-nine-patch")
}

export function isOptionVisible(
  def: KitOptionDefinition,
  effectiveOptions: Record<string, unknown>,
  defsByKey: ReadonlyMap<string, KitOptionDefinition>,
): boolean {
  if (!isKitOptionVisible(def, effectiveOptions, defsByKey)) return false
  if (isNinePatchOptionKey(def.key)) {
    const useKey = def.key.replace("nine-patch", "use-nine-patch")
    const useDef = defsByKey.get(useKey)
    if (useDef) {
      const enabled =
        effectiveOptions[useKey] !== undefined
          ? Boolean(effectiveOptions[useKey])
          : Boolean(useDef.defaultValue)
      if (!enabled) return false
    }
  }
  return true
}

function isNumericVec3Value(
  value: unknown,
  fallback: unknown,
): value is [number, number, number] {
  const sample = Array.isArray(value) ? value : Array.isArray(fallback) ? fallback : null
  return (
    Array.isArray(sample) &&
    sample.length === 3 &&
    typeof sample[0] === "number" &&
    typeof sample[1] === "number" &&
    typeof sample[2] === "number"
  )
}

function isNumericPairValue(value: unknown, fallback: unknown): value is [number, number] {
  const sample = Array.isArray(value) ? value : Array.isArray(fallback) ? fallback : null
  return (
    Array.isArray(sample) &&
    sample.length === 2 &&
    typeof sample[0] === "number" &&
    typeof sample[1] === "number"
  )
}

function isNumericQuadValue(
  value: unknown,
  fallback: unknown,
): value is [number, number, number, number] {
  const sample = Array.isArray(value) ? value : Array.isArray(fallback) ? fallback : null
  return (
    Array.isArray(sample) &&
    sample.length === 4 &&
    typeof sample[0] === "number" &&
    typeof sample[1] === "number" &&
    typeof sample[2] === "number" &&
    typeof sample[3] === "number"
  )
}

function pieceChildren(piece: ReferenceKitPiece): ReferenceKitPiece[] {
  if (Array.isArray(piece.pieces)) return piece.pieces
  if (Array.isArray(piece.pieceData)) return piece.pieceData
  return []
}

function findPieceAndPathByType(
  pieces: ReferenceKitPiece[],
  targetType: string,
  basePath: number[] = [],
): { piece: ReferenceKitPiece; path: number[] } | undefined {
  for (let i = 0; i < pieces.length; i += 1) {
    const p = pieces[i]!
    const nextPath = [...basePath, i]
    const pType = kitString(p.type ?? p.widgetType)
    if (pType === targetType) {
      return { piece: p, path: nextPath }
    }
    const children = pieceChildren(p)
    if (children.length > 0) {
      const found = findPieceAndPathByType(children, targetType, nextPath)
      if (found) return found
    }
  }
  return undefined
}

function safeJsonText(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2)
  } catch {
    return "{}"
  }
}

export function resolveOptionRawValue(
  def: KitOptionDefinition,
  effectiveOptions: Record<string, unknown>,
): unknown {
  if (effectiveOptions[def.key] !== undefined) return effectiveOptions[def.key]
  if (def.type === "font" && def.key.endsWith("2")) {
    const legacyKey = def.key.slice(0, -1)
    if (effectiveOptions[legacyKey] !== undefined) return effectiveOptions[legacyKey]
  }
  return def.defaultValue
}

export function findSectionHeaderToggle(group: KitOptionGroup): KitOptionDefinition | undefined {
  const exact = group.options.find(
    (opt) => opt.type === "boolean" && opt.label === group.group,
  )
  if (exact) return exact
  const first = group.options[0]
  if (!first || first.type !== "boolean") return undefined
  if (
    first.key === "animation-display" ||
    first.key === "animation-displays" ||
    first.key === "carousel-display"
  ) {
    return first
  }
  return undefined
}

function isContainerWidget(widgetType: string): boolean {
  return (
    widgetType === "widget.group.panel" ||
    widgetType === "widget.group.panel-tab" ||
    widgetType === "widget.group.tab"
  )
}

function extractStringListOption(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item ?? "").trim()).filter(Boolean)
  }
  if (typeof raw === "string") {
    return raw
      .split(/[\n,，]/)
      .map((item) => item.trim())
      .filter(Boolean)
  }
  return []
}

function resolveDynamicSelectChoices(
  def: KitOptionDefinition,
  sourceType: string,
  effectiveOptions: Record<string, unknown>,
  privateFields: readonly SimpleFieldRef[],
  dataConditions: readonly DataConditionDef[],
): KitOptionChoice[] | undefined {
  if (sourceType === "widget.basic.dropdown-v2" && def.key === "dropdown-default-value") {
    const items = extractStringListOption(effectiveOptions["dropdown-value-text-option"])
    return [
      { label: "默认", value: "___default___" },
      ...items.map((item) => ({ label: item, value: item })),
    ]
  }
  if (
    (sourceType === "widget.group.buttons" || sourceType === "widget.group.buttons-v2") &&
    (def.key === "selected-key" || def.key === "item-key")
  ) {
    const fromNames = extractStringListOption(effectiveOptions["button-name-option"])
    const rawList = Array.isArray(effectiveOptions["last-button-list"])
      ? effectiveOptions["last-button-list"]
      : []
    const choices: KitOptionChoice[] = [
      { label: def.key === "item-key" ? "全部菜单项" : "不选中", value: "" },
    ]
    if (fromNames.length > 0) {
      for (let idx = 0; idx < fromNames.length; idx++) {
        const name = fromNames[idx]!
        choices.push({ label: name, value: `${name}-${idx}` })
      }
    } else if (rawList.length > 0) {
      for (let idx = 0; idx < rawList.length; idx++) {
        const entry = rawList[idx] as Record<string, unknown> | undefined
        const label =
          typeof entry?.label === "string" && entry.label.trim()
            ? entry.label.trim()
            : typeof entry?.value === "string" && entry.value.trim()
              ? entry.value.trim()
              : `选项${idx + 1}`
        const val =
          typeof entry?.key === "string" && entry.key.trim()
            ? entry.key.trim()
            : `${label}-${idx}`
        choices.push({ label, value: val })
      }
    }
    return choices
  }
  if (def.key === "select-condition" || def.key === "new-filter-condition-select") {
    return [
      { label: "未选择", value: "" },
      ...dataConditions.map((cond) => ({ label: cond.name, value: cond.id })),
    ]
  }
  if (def.key === "condition-field" || def.key === "linkage-key") {
    return [
      { label: "未选择", value: "" },
      ...privateFields.map((field) => ({ label: field.alias, value: field.uid })),
    ]
  }
  if (def.key === "axis-value-field") {
    return [
      { label: "默认数值字段", value: "" },
      ...privateFields.map((field) => ({ label: field.alias, value: field.uid })),
    ]
  }
  if (def.key === "category_spotlight") {
    return [
      { label: "默认首项", value: "default" },
      ...privateFields.map((field) => ({ label: field.alias, value: field.uid })),
    ]
  }
  if (def.key === "sort-object") {
    return [
      { label: "请选择", value: "toChoose" },
      ...privateFields.map((field) => ({ label: field.alias, value: field.uid })),
    ]
  }
  if (Array.isArray(def.options) && def.options.length > 0) {
    return def.options
  }
  return undefined
}

function NinePatchInputs({
  idPrefix,
  label,
  value,
  disabled,
  onChange,
}: {
  idPrefix: string
  label: string
  value: unknown
  disabled: boolean
  onChange: (next: { top: number; right: number; bottom: number; left: number }) => void
}) {
  const rec = kitRecord(value) ?? {}
  const insets = {
    top: Math.round(kitNumber(rec.top, 0) * 10) / 10,
    right: Math.round(kitNumber(rec.right, 0) * 10) / 10,
    bottom: Math.round(kitNumber(rec.bottom, 0) * 10) / 10,
    left: Math.round(kitNumber(rec.left, 0) * 10) / 10,
  }
  const sides = [
    ["top", "上"],
    ["right", "右"],
    ["bottom", "下"],
    ["left", "左"],
  ] as const

  return (
    <div className="grid w-full grid-cols-2 gap-1">
      {sides.map(([sideKey, sideLabel]) => (
        <ValidatedNumberInput
          key={sideKey}
          id={`${idPrefix}-${sideKey}`}
          value={insets[sideKey]}
          min={0}
          max={100}
          step={1}
          prefix={sideLabel}
          suffix="%"
          disabled={disabled}
          ariaLabel={`${label} ${sideLabel}`}
          onCommit={(nextVal) => onChange({ ...insets, [sideKey]: nextVal })}
        />
      ))}
    </div>
  )
}

function KeyValueMapEditor({
  idPrefix,
  value,
  disabled,
  onChange,
}: {
  idPrefix: string
  value: unknown
  disabled: boolean
  onChange: (next: Record<string, string>) => void
}) {
  const rec = kitRecord(value) ?? {}
  const entries = Object.entries(rec)

  function updateEntry(oldKey: string, nextKey: string, nextVal: string) {
    const out: Record<string, string> = {}
    for (const [k, v] of entries) {
      if (k === oldKey) {
        if (nextKey) out[nextKey] = nextVal
      } else {
        out[k] = typeof v === "string" ? v : v == null ? "" : String(v)
      }
    }
    onChange(out)
  }

  function addEntry() {
    let idx = entries.length + 1
    let candidate = `项${idx}`
    while (candidate in rec) {
      idx += 1
      candidate = `项${idx}`
    }
    const out: Record<string, string> = {}
    for (const [k, v] of entries) {
      out[k] = typeof v === "string" ? v : v == null ? "" : String(v)
    }
    out[candidate] = ""
    onChange(out)
  }

  return (
    <div className="flex w-full flex-col gap-1">
      {entries.map(([entryKey, entryVal], idx) => {
        const strVal = typeof entryVal === "string" ? entryVal : entryVal == null ? "" : String(entryVal)
        return (
          <div key={`${idPrefix}-kv-${idx}`} className="flex items-center gap-1">
            <Input
              id={`${idPrefix}-kv-k-${idx}`}
              value={entryKey}
              disabled={disabled}
              placeholder="选项"
              aria-label={`键 ${idx + 1}`}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(event) => updateEntry(entryKey, event.target.value, strVal)}
            />
            <Input
              id={`${idPrefix}-kv-v-${idx}`}
              value={strVal}
              disabled={disabled}
              placeholder="联动值"
              aria-label={`值 ${idx + 1}`}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(event) => updateEntry(entryKey, entryKey, event.target.value)}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label={`删除 ${entryKey}`}
              onClick={() => {
                const out: Record<string, string> = {}
                for (const [k, v] of entries) {
                  if (k !== entryKey) {
                    out[k] = typeof v === "string" ? v : v == null ? "" : String(v)
                  }
                }
                onChange(out)
              }}
            >
              <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
            </Button>
          </div>
        )
      })}
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={disabled}
        onClick={addEntry}
        className="h-6 w-full rounded-[2px] border-dashed text-[11px]"
      >
        <Plus className="size-3" aria-hidden="true" />
        添加项
      </Button>
    </div>
  )
}

function parseClusterState(raw: unknown): {
  indexes: string[]
  items: Record<string, Record<string, unknown>>
} {
  const rec = kitRecord(raw)
  if (rec && Array.isArray(rec.indexes)) {
    const indexes = rec.indexes.map((id) => String(id)).filter(Boolean)
    const items: Record<string, Record<string, unknown>> = {}
    for (const id of indexes) {
      items[id] = kitRecord(rec[id]) ?? {}
    }
    return { indexes, items }
  }
  if (Array.isArray(raw)) {
    const indexes: string[] = []
    const items: Record<string, Record<string, unknown>> = {}
    raw.forEach((entry, idx) => {
      const id = `idx-${idx}`
      indexes.push(id)
      items[id] = kitRecord(entry) ?? {}
    })
    return { indexes, items }
  }
  return { indexes: [], items: {} }
}

function makeClusterItemId(): string {
  return `idx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function ClusterOptionEditor({
  idPrefix,
  def,
  sourceType,
  rawVal,
  disabled,
  defsByKey,
  rootOptions,
  privateFields,
  dataConditions,
  depth,
  onChange,
}: {
  idPrefix: string
  def: KitOptionDefinition
  sourceType: string
  rawVal: unknown
  disabled: boolean
  defsByKey: ReadonlyMap<string, KitOptionDefinition>
  rootOptions: Record<string, unknown>
  privateFields: readonly SimpleFieldRef[]
  dataConditions: readonly DataConditionDef[]
  depth: number
  onChange: (next: Record<string, unknown>) => void
}) {
  const cluster = useMemo(() => parseClusterState(rawVal), [rawVal])
  const [selectedIdx, setSelectedIdx] = useState(0)
  const safeIdx = cluster.indexes.length > 0 ? Math.min(selectedIdx, cluster.indexes.length - 1) : 0
  const activeId = cluster.indexes[safeIdx]
  const activeItem = useMemo(
    () => (activeId ? (cluster.items[activeId] ?? {}) : {}),
    [activeId, cluster.items],
  )

  const childDefs = useMemo(() => {
    const keys = def.children ?? []
    const out: KitOptionDefinition[] = []
    for (const childKey of keys) {
      const childDef = defsByKey.get(childKey)
      if (childDef) out.push(childDef)
    }
    return out
  }, [def.children, defsByKey])

  const mergedContext = useMemo(
    () => ({ ...rootOptions, ...activeItem }),
    [rootOptions, activeItem],
  )
  const visibleChildDefs = useMemo(
    () => childDefs.filter((child) => isOptionVisible(child, mergedContext, defsByKey)),
    [childDefs, mergedContext, defsByKey],
  )

  function emitCluster(
    nextIndexes: string[],
    nextItems: Record<string, Record<string, unknown>>,
  ) {
    const baseRec = kitRecord(rawVal) ?? {}
    const out: Record<string, unknown> = { ...baseRec, indexes: nextIndexes }
    for (const id of nextIndexes) {
      out[id] = nextItems[id] ?? {}
    }
    onChange(out)
  }

  function handleAddClusterItem() {
    const newId = makeClusterItemId()
    const nextIndexes = [...cluster.indexes, newId]
    const nextItems = { ...cluster.items, [newId]: {} }
    setSelectedIdx(nextIndexes.length - 1)
    emitCluster(nextIndexes, nextItems)
  }

  function handleRemoveClusterItem(removeIndex: number) {
    const removeId = cluster.indexes[removeIndex]
    if (!removeId) return
    const nextIndexes = cluster.indexes.filter((_, idx) => idx !== removeIndex)
    const nextItems = { ...cluster.items }
    delete nextItems[removeId]
    if (selectedIdx >= nextIndexes.length) {
      setSelectedIdx(Math.max(0, nextIndexes.length - 1))
    }
    const baseRec = kitRecord(rawVal) ?? {}
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(baseRec)) {
      if (k !== removeId && k !== "indexes") out[k] = v
    }
    out.indexes = nextIndexes
    for (const id of nextIndexes) {
      out[id] = nextItems[id] ?? {}
    }
    onChange(out)
  }

  function handlePatchChild(childKey: string, nextVal: unknown) {
    if (!activeId) return
    const nextItems = {
      ...cluster.items,
      [activeId]: {
        ...activeItem,
        [childKey]: nextVal,
      },
    }
    emitCluster(cluster.indexes, nextItems)
  }

  function itemTabLabel(id: string, idx: number): string {
    const rec = cluster.items[id] ?? {}
    const named =
      kitString(rec["node-name"]).trim() ||
      kitString(rec["item-key"]).trim().replace(/-\d+$/, "")
    return named ? `${idx + 1}·${named}` : `项 ${idx + 1}`
  }

  return (
    <div className="flex w-full flex-col gap-1.5 rounded-[2px] border border-border/70 bg-card/30 p-1.5">
      <div className="flex items-center justify-between gap-1">
        <span
          data-disabled={disabled || undefined}
          className="truncate text-[11px] font-medium text-[var(--editor-text-regular)] data-[disabled=true]:opacity-50"
        >
          {def.label}
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={disabled}
          onClick={handleAddClusterItem}
          className="h-5 rounded-[2px] px-1.5 text-[10px]"
        >
          <Plus className="size-2.5" aria-hidden="true" />
          添加
        </Button>
      </div>

      {cluster.indexes.length === 0 ? (
        <span className="py-1 text-center text-[11px] text-muted-foreground">
          暂无配置项，点击右上角添加
        </span>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1 border-b border-border/60 pb-1">
            {cluster.indexes.map((id, idx) => {
              const isActive = idx === safeIdx
              return (
                <div
                  key={id}
                  className={cn(
                    "inline-flex h-5 max-w-[110px] items-center gap-0.5 rounded-[2px] border px-1 text-[10px]",
                    isActive
                      ? "border-primary bg-primary/15 font-medium text-primary"
                      : "border-border bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => setSelectedIdx(idx)}
                    className="min-w-0 truncate text-left"
                  >
                    {itemTabLabel(id, idx)}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`删除 ${itemTabLabel(id, idx)}`}
                    onClick={() => handleRemoveClusterItem(idx)}
                    className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground hover:text-destructive"
                  >
                    <X className="size-2.5" aria-hidden="true" />
                  </button>
                </div>
              )
            })}
          </div>
          <div className="flex flex-col gap-1.5">
            {visibleChildDefs.map((childDef) => (
              <KitOptionRow
                key={`${activeId}-${childDef.key}`}
                idPrefix={`${idPrefix}-${activeId}`}
                def={childDef}
                sourceType={sourceType}
                rawVal={resolveOptionRawValue(childDef, activeItem)}
                disabled={disabled}
                defsByKey={defsByKey}
                effectiveOptions={mergedContext}
                privateFields={privateFields}
                dataConditions={dataConditions}
                depth={depth + 1}
                onPatch={handlePatchChild}
              />
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function FieldTypeEditor({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string
  value: unknown
  disabled: boolean
  onChange: (next: unknown) => void
}) {
  const fieldNames = useMemo(() => {
    if (typeof value === "string") return value
    if (Array.isArray(value)) {
      return value
        .map((item) => {
          const rec = kitRecord(item)
          if (rec && Array.isArray(rec.uid)) {
            return rec.uid.map((part) => String(part)).join(".")
          }
          return typeof item === "string" ? item : ""
        })
        .filter(Boolean)
        .join(", ")
    }
    return ""
  }, [value])

  return (
    <Input
      id={id}
      value={fieldNames}
      disabled={disabled}
      placeholder="字段名 (如 f_value)"
      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-xs"
      onChange={(event) => {
        const parts = event.target.value
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean)
        onChange(
          parts.map((part) => ({
            summary: "",
            uid: part.split(".").filter(Boolean),
            __opt_type: "field",
          })),
        )
      }}
    />
  )
}

function ArrayOptionEditor({
  idPrefix,
  items,
  isPalette,
  disabled,
  onChange,
}: {
  idPrefix: string
  items: unknown[]
  isPalette: boolean
  disabled: boolean
  onChange: (next: unknown[]) => void
}) {
  const sampleType = isPalette
    ? "color"
    : typeof items[0] === "number"
      ? "number"
      : "string"

  function handleAddItem() {
    const nextItem =
      sampleType === "color" ? "#38bdf8" : sampleType === "number" ? 0 : ""
    onChange([...items, nextItem])
  }

  return (
    <div className="flex w-full flex-col gap-1">
      {items.map((item, idx) => {
        const itemKey = `${idPrefix}-arr-${idx}`
        return (
          <div key={itemKey} className="flex items-center gap-1">
            {isPalette || (typeof item === "string" && (/^#[\da-f]{3,8}$/i.test(item.trim()) || isCssGradientString(item))) ? (
              <>
                <ColorPickerRow
                  id={itemKey}
                  label={`项 ${idx + 1}`}
                  compact
                  value={kitValueToCssColorOrGradient(item, "#38bdf8")}
                  fallbackHex="#38bdf8"
                  disabled={disabled}
                  onChange={(hex) => {
                    const next = items.slice()
                    next[idx] = resolveKitPickerColorOutput(hex, "#38bdf8")
                    onChange(next)
                  }}
                />
                <div className="w-16 shrink-0">
                  <ValidatedNumberInput
                    id={`${itemKey}-alpha`}
                    value={Math.round(kitColorAlpha(item, 1) * 100)}
                    min={0}
                    max={100}
                    step={1}
                    integer
                    disabled={disabled}
                    suffix="%"
                    ariaLabel={`项 ${idx + 1} 透明度`}
                    onCommit={(pct) => {
                      const next = items.slice()
                      next[idx] = formatHexWithAlpha(item, pct / 100, "#38bdf8")
                      onChange(next)
                    }}
                  />
                </div>
              </>
            ) : typeof item === "number" ? (
              <div className="min-w-0 flex-1">
                <ValidatedNumberInput
                  id={itemKey}
                  value={item}
                  min={-100_000}
                  max={100_000}
                  disabled={disabled}
                  ariaLabel={`项 ${idx + 1}`}
                  onCommit={(num) => {
                    const next = items.slice()
                    next[idx] = num
                    onChange(next)
                  }}
                />
              </div>
            ) : typeof item === "string" ? (
              <Input
                id={itemKey}
                value={item}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(event) => {
                  const next = items.slice()
                  next[idx] = event.target.value
                  onChange(next)
                }}
              />
            ) : (
              <span className="min-w-0 flex-1 truncate rounded-[2px] border border-border bg-muted/30 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {safeJsonText(item)}
              </span>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label={`删除第 ${idx + 1} 项`}
              onClick={() => onChange(items.filter((_, i) => i !== idx))}
            >
              <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
            </Button>
          </div>
        )
      })}
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={disabled}
        onClick={handleAddItem}
        className="h-6 w-full rounded-[2px] border-dashed text-[11px]"
      >
        <Plus className="size-3" aria-hidden="true" />
        添加项
      </Button>
    </div>
  )
}

const KitActiveRoleContext = createContext<Partial<OptionRoleDescriptor> | null>(null)

export function OptionRowShell({
  htmlFor,
  label,
  tooltip,
  optionKey,
  disabled,
  switchRow = false,
  wideLabel = false,
  controlClassName,
  roleDescriptor,
  onReset,
  children,
}: {
  htmlFor?: string
  label: string
  tooltip?: string
  optionKey: string
  disabled: boolean
  switchRow?: boolean
  wideLabel?: boolean
  controlClassName?: string
  roleDescriptor?: Partial<OptionRoleDescriptor>
  onReset?: () => void
  children: ReactNode
}) {
  const inherited = useContext(KitActiveRoleContext)
  const effectiveRoleDescriptor =
    roleDescriptor ?? (inherited?.optionKey === optionKey ? inherited : { optionKey, optionPaths: [optionKey] })

  return (
    <PanelOptionRow
      htmlFor={htmlFor}
      label={label}
      tooltip={tooltip}
      labelTitle={label}
      optionKey={optionKey}
      disabled={disabled}
      switchRow={switchRow}
      wideLabel={wideLabel}
      controlClassName={controlClassName}
      roleDescriptor={effectiveRoleDescriptor}
      onReset={onReset ?? effectiveRoleDescriptor.onReset}
    >
      {children}
    </PanelOptionRow>
  )
}

export function KitOptionRow(props: {
  idPrefix: string
  def: KitOptionDefinition
  sourceType: string
  rawVal: unknown
  disabled: boolean
  defsByKey: ReadonlyMap<string, KitOptionDefinition>
  effectiveOptions: Record<string, unknown>
  privateFields: readonly SimpleFieldRef[]
  dataConditions: readonly DataConditionDef[]
  depth?: number
  onPatch: (key: string, nextValue: unknown) => void
}) {
  const { def, rawVal, onPatch } = props
  const currentVal = rawVal !== undefined ? rawVal : def.defaultValue
  const selectOptions =
    def.options && def.options.length > 0
      ? def.options.map((opt) => ({ value: String(opt.value), label: opt.label }))
      : undefined
  const descriptor: Partial<OptionRoleDescriptor> = {
    optionKey: def.key,
    optionPaths: [def.key],
    currentValue: currentVal,
    defaultValue: def.defaultValue,
    selectOptions,
    onApplyValue: (next) => {
      if (def.options && def.options.length > 0 && typeof next === "string") {
        const matched = def.options.find((opt) => String(opt.value) === next)
        onPatch(def.key, matched ? matched.value : next)
        return
      }
      onPatch(def.key, next)
    },
    onReset: () => onPatch(def.key, def.defaultValue),
  }

  return (
    <KitActiveRoleContext.Provider value={descriptor}>
      <KitOptionRowInner {...props} />
    </KitActiveRoleContext.Provider>
  )
}

export function daytimeHourToDialAngle(hour: number): number {
  const norm = (((Number.isFinite(hour) ? hour : 8) % 24) + 24) % 24
  return ((norm - 12) / 24) * Math.PI * 2 - Math.PI / 2
}

export function dialOffsetToDaytimeHour(dx: number, dy: number, snapMinutes = 1): number {
  const angle = Math.atan2(dy, dx)
  const raw = (((angle + Math.PI / 2) / (Math.PI * 2)) * 24 + 12) % 24
  const norm = ((raw % 24) + 24) % 24
  const step =
    Number.isFinite(snapMinutes) && snapMinutes > 0
      ? Math.min(60, Math.max(1, Math.round(snapMinutes)))
      : 1
  const totalMins = (Math.round((norm * 60) / step) * step) % (24 * 60)
  return Number((totalMins / 60).toFixed(4))
}

export function formatDaytimeHHMM(hour: number): string {
  const clamped = Number.isFinite(hour) ? Math.max(0, Math.min(24, hour)) : 8
  if (Math.abs(clamped - 24) < 1e-4) return "24:00"
  const totalMins = Math.round(clamped * 60)
  if (totalMins >= 24 * 60) return "00:00"
  const hh = Math.floor(totalMins / 60)
  const mm = totalMins % 60
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`
}

const DIAL_VIEWBOX_SIZE = 220
const DIAL_CX = DIAL_VIEWBOX_SIZE / 2
const DIAL_CY = DIAL_VIEWBOX_SIZE / 2
const DIAL_FACE_R = 95
const DIAL_ORBIT_R = 59
const DIAL_GLOBE_R = 28

const DIAL_BEZEL_TICKS = Array.from({ length: 48 }, (_, index) => {
  const hour = index * 0.5
  const angle = daytimeHourToDialAngle(hour)
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const isCardinal = index % 12 === 0
  const isMajor3h = !isCardinal && index % 6 === 0
  const isHour = !isCardinal && !isMajor3h && index % 2 === 0
  const innerR = isCardinal ? 90.5 : isMajor3h ? 93.5 : isHour ? 96 : 98.5
  const outerR = isCardinal ? 102.5 : 101.5
  const strokeWidth = isCardinal ? 1.6 : isMajor3h ? 1.15 : isHour ? 0.85 : 0.6
  return {
    key: `tick-${index}`,
    hour,
    isCardinal,
    isMajor3h,
    strokeWidth,
    x1: Number((DIAL_CX + cos * innerR).toFixed(2)),
    y1: Number((DIAL_CY + sin * innerR).toFixed(2)),
    x2: Number((DIAL_CX + cos * outerR).toFixed(2)),
    y2: Number((DIAL_CY + sin * outerR).toFixed(2)),
  }
})

const DIAL_CARDINAL_MARKS = [
  { hour: 12, label: "12", x: DIAL_CX, y: DIAL_CY - 81.5 },
  { hour: 18, label: "18", x: DIAL_CX + 81.5, y: DIAL_CY },
  { hour: 0, label: "00", x: DIAL_CX, y: DIAL_CY + 81.5 },
  { hour: 6, label: "06", x: DIAL_CX - 81.5, y: DIAL_CY },
] as const

const DIAL_INTERMEDIATE_MARKS = [
  { hour: 15, label: "15" },
  { hour: 21, label: "21" },
  { hour: 3, label: "03" },
  { hour: 9, label: "09" },
].map(({ hour, label }) => {
  const angle = daytimeHourToDialAngle(hour)
  return {
    hour,
    label,
    x: Number((DIAL_CX + Math.cos(angle) * 81.5).toFixed(2)),
    y: Number((DIAL_CY + Math.sin(angle) * 81.5).toFixed(2)),
  }
})

const DIAL_QUICK_PRESETS = [
  { hour: 6, label: "日出", hhmm: "06:00" },
  { hour: 12, label: "正午", hhmm: "12:00" },
  { hour: 18, label: "日落", hhmm: "18:00" },
  { hour: 0, label: "午夜", hhmm: "00:00" },
] as const

const DEFAULT_DAYTIME_TOOLTIP =
  "24小时制太阳轨道表盘：上方正午12:00、下方午夜00:00、左右为日出06:00与日落18:00。默认按15分钟吸附，按住Shift可精确到1分钟；上方输入框为十进制小时（如 18.5 H = 18:30）。"

const DIAL_NIGHT_STARS = [
  { id: "s1", cx: 52, cy: 132, r: 0.85, baseOpacity: 0.72 },
  { id: "s2", cx: 41, cy: 151, r: 0.6, baseOpacity: 0.52 },
  { id: "s3", cx: 64, cy: 162, r: 0.95, baseOpacity: 0.78 },
  { id: "s4", cx: 54, cy: 176, r: 0.65, baseOpacity: 0.48 },
  { id: "s5", cx: 78, cy: 181, r: 0.8, baseOpacity: 0.64 },
  { id: "s6", cx: 83, cy: 147, r: 0.6, baseOpacity: 0.5 },
  { id: "s7", cx: 92, cy: 169, r: 0.7, baseOpacity: 0.56 },
  { id: "s8", cx: 168, cy: 132, r: 0.85, baseOpacity: 0.7 },
  { id: "s9", cx: 179, cy: 151, r: 0.6, baseOpacity: 0.5 },
  { id: "s10", cx: 156, cy: 162, r: 0.95, baseOpacity: 0.76 },
  { id: "s11", cx: 166, cy: 176, r: 0.65, baseOpacity: 0.48 },
  { id: "s12", cx: 142, cy: 181, r: 0.8, baseOpacity: 0.62 },
  { id: "s13", cx: 137, cy: 147, r: 0.6, baseOpacity: 0.52 },
  { id: "s14", cx: 128, cy: 169, r: 0.7, baseOpacity: 0.55 },
] as const

const DIAL_SUN_RAYS = Array.from({ length: 8 }, (_, index) => {
  const rayAngle = (index * Math.PI) / 4
  const cos = Math.cos(rayAngle)
  const sin = Math.sin(rayAngle)
  const innerR = 9.0
  const outerR = index % 2 === 0 ? 12.0 : 10.7
  return {
    key: `sun-ray-${index}`,
    x1: Number((cos * innerR).toFixed(2)),
    y1: Number((sin * innerR).toFixed(2)),
    x2: Number((cos * outerR).toFixed(2)),
    y2: Number((sin * outerR).toFixed(2)),
  }
})

function formatDaytimePeriodLabel(hour: number): string {
  const norm = (((Number.isFinite(hour) ? hour : 8) % 24) + 24) % 24
  if (norm < 4.5 || norm >= 22) return "深夜"
  if (norm < 6.5) return "拂晓"
  if (norm < 9) return "清晨"
  if (norm < 11.5) return "上午"
  if (norm < 13.5) return "正午"
  if (norm < 16.5) return "午后"
  if (norm < 18.5) return "黄昏"
  return "夜晚"
}

function circularHourDistance(a: number, b: number): number {
  const diff = Math.abs((((a - b) % 24) + 24) % 24)
  return Math.min(diff, 24 - diff)
}

export function DaytimeOrbitDial({
  id,
  label,
  tooltip,
  optionKey,
  value,
  disabled,
  wideLabel,
  onChange,
}: {
  id: string
  label: string
  tooltip?: string
  optionKey: string
  value: number
  disabled: boolean
  wideLabel?: boolean
  onChange: (nextHour: number) => void
}) {
  const dialRef = useRef<HTMLButtonElement | null>(null)
  const draggingRef = useRef(false)
  const [hoverHour, setHoverHour] = useState<number | null>(null)
  const clampedHour = Number.isFinite(value) ? Math.max(0, Math.min(24, value)) : 8
  const angle = daytimeHourToDialAngle(clampedHour)
  const isDay = clampedHour >= 6 && clampedHour < 18
  const elevation = -Math.sin(angle)
  const twilightStrength = Math.exp(-((elevation * 3.8) ** 2))
  const isGoldenHorizon = isDay && twilightStrength >= 0.45

  const cosA = Math.cos(angle)
  const sinA = Math.sin(angle)
  const orbX = DIAL_CX + cosA * DIAL_ORBIT_R
  const orbY = DIAL_CY + sinA * DIAL_ORBIT_R
  const globeEdgeX = DIAL_CX + cosA * (DIAL_GLOBE_R + 2)
  const globeEdgeY = DIAL_CY + sinA * (DIAL_GLOBE_R + 2)
  const trailStartAngle = angle - (54 * Math.PI) / 180
  const trailStartX = DIAL_CX + Math.cos(trailStartAngle) * DIAL_ORBIT_R
  const trailStartY = DIAL_CY + Math.sin(trailStartAngle) * DIAL_ORBIT_R
  const lightFx = 50 + cosA * 32
  const lightFy = 50 + sinA * 32
  const orbGradX = Number(((orbX / DIAL_VIEWBOX_SIZE) * 100).toFixed(1))
  const orbGradY = Number(((orbY / DIAL_VIEWBOX_SIZE) * 100).toFixed(1))
  const starOpacityScale = isDay ? 0.2 : 0.52 + 0.48 * Math.max(0, -elevation)

  const accentColor = isDay ? (isGoldenHorizon ? "#fb923c" : "#fbbf24") : "#60a5fa"
  const glowCoreColor = isDay ? (isGoldenHorizon ? "#fed7aa" : "#fef08a") : "#e0f2fe"
  const skyTopColor = isDay
    ? isGoldenHorizon
      ? "#323d57"
      : "#2b4f82"
    : "#192944"
  const skyHorizonColor = isDay
    ? isGoldenHorizon
      ? "#212c42"
      : "#1e3a63"
    : "#131f35"
  const horizonGlowOpacity = Number((0.18 + twilightStrength * 0.34).toFixed(3))
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "_")
  const formatted = formatDaytimeHHMM(clampedHour)
  const periodLabel = formatDaytimePeriodLabel(clampedHour)
  const hoverAngle = hoverHour !== null ? daytimeHourToDialAngle(hoverHour) : null
  const hoverX = hoverAngle !== null ? DIAL_CX + Math.cos(hoverAngle) * DIAL_ORBIT_R : 0
  const hoverY = hoverAngle !== null ? DIAL_CY + Math.sin(hoverAngle) * DIAL_ORBIT_R : 0
  const hoverFormatted = hoverHour !== null ? formatDaytimeHHMM(hoverHour) : null

  const resolveHourFromClientPoint = (
    clientX: number,
    clientY: number,
    fineMode: boolean,
  ): number | null => {
    const dial = dialRef.current
    if (!dial) return null
    const rect = dial.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    const dx = clientX - (rect.left + rect.width / 2)
    const dy = clientY - (rect.top + rect.height / 2)
    if (dx * dx + dy * dy < 4) return null
    return dialOffsetToDaytimeHour(dx, dy, fineMode ? 1 : 15)
  }

  return (
    <div className="flex flex-col">
      <OptionRowShell
        htmlFor={id}
        label={label}
        tooltip={tooltip ?? DEFAULT_DAYTIME_TOOLTIP}
        optionKey={optionKey}
        disabled={disabled}
        wideLabel={wideLabel}
      >
        <ValidatedNumberInput
          id={id}
          value={Number(clampedHour.toFixed(2))}
          min={0}
          max={24}
          step={0.01}
          disabled={disabled}
          suffix="H"
          ariaLabel={label}
          onCommit={(next) => onChange(Math.max(0, Math.min(24, next)))}
        />
      </OptionRowShell>
      <div className="flex flex-col items-center gap-2 px-1.5 pb-2.5 pt-2">
        <button
          ref={dialRef}
          type="button"
          disabled={disabled}
          aria-label={`${label}轨道表盘 ${formatted}`}
          data-testid="daytime-orbit-dial"
          data-daytime-hhmm={formatted}
          className={cn(
            "group relative flex aspect-square w-[208px] max-w-full select-none items-center justify-center rounded-full border-0 bg-transparent p-0 outline-none ring-1 ring-white/5 transition-shadow focus-visible:ring-1 focus-visible:ring-primary",
            disabled
              ? "cursor-not-allowed opacity-50"
              : "cursor-grab hover:ring-primary/35 active:cursor-grabbing",
          )}
          onKeyDown={(event) => {
            if (disabled) return
            const step = event.shiftKey ? 1 : 0.25
            if (event.key === "ArrowRight" || event.key === "ArrowUp") {
              event.preventDefault()
              onChange(Number(((((clampedHour + step) % 24) + 24) % 24).toFixed(4)))
            } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
              event.preventDefault()
              onChange(Number(((((clampedHour - step) % 24) + 24) % 24).toFixed(4)))
            } else if (event.key === "Home") {
              event.preventDefault()
              onChange(6)
            } else if (event.key === "End") {
              event.preventDefault()
              onChange(18)
            }
          }}
          onPointerDown={(event) => {
            if (disabled || event.button !== 0) return
            draggingRef.current = true
            setHoverHour(null)
            try {
              event.currentTarget.setPointerCapture(event.pointerId)
            } catch {
              /* synthetic pointer events may not have active pointerId */
            }
            const nextHour = resolveHourFromClientPoint(
              event.clientX,
              event.clientY,
              event.shiftKey || event.altKey,
            )
            if (nextHour !== null) onChange(nextHour)
          }}
          onPointerMove={(event) => {
            if (disabled) return
            const nextHour = resolveHourFromClientPoint(
              event.clientX,
              event.clientY,
              event.shiftKey || event.altKey,
            )
            if (draggingRef.current) {
              if (nextHour !== null) onChange(nextHour)
              return
            }
            setHoverHour(nextHour)
          }}
          onPointerUp={(event) => {
            draggingRef.current = false
            try {
              if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId)
              }
            } catch {
              /* ignore */
            }
          }}
          onPointerCancel={() => {
            draggingRef.current = false
            setHoverHour(null)
          }}
          onPointerLeave={() => {
            if (!draggingRef.current) setHoverHour(null)
          }}
        >
          <svg
            viewBox={`0 0 ${DIAL_VIEWBOX_SIZE} ${DIAL_VIEWBOX_SIZE}`}
            width={208}
            height={208}
            aria-hidden="true"
            className="pointer-events-none block h-full w-full"
          >
            <defs>
              <clipPath id={`${safeId}-face-clip`}>
                <circle cx={DIAL_CX} cy={DIAL_CY} r={DIAL_FACE_R} />
              </clipPath>
              <clipPath id={`${safeId}-globe-clip`}>
                <circle cx={DIAL_CX} cy={DIAL_CY} r={DIAL_GLOBE_R} />
              </clipPath>
              <linearGradient id={`${safeId}-bezel`} x1="18%" y1="8%" x2="82%" y2="92%">
                <stop offset="0%" stopColor="#1e2430" />
                <stop offset="50%" stopColor="#131720" />
                <stop offset="100%" stopColor="#0c0f16" />
              </linearGradient>
              <linearGradient id={`${safeId}-sky-bg`} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor={skyTopColor} />
                <stop offset="100%" stopColor={skyHorizonColor} />
              </linearGradient>
              <linearGradient id={`${safeId}-night-bg`} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#0b1120" />
                <stop offset="100%" stopColor="#060911" />
              </linearGradient>
              <radialGradient id={`${safeId}-ambient-aura`} cx={`${orbGradX}%`} cy={`${orbGradY}%`} r="52%">
                <stop offset="0%" stopColor={accentColor} stopOpacity={isDay ? "0.24" : "0.20"} />
                <stop offset="55%" stopColor={accentColor} stopOpacity="0.06" />
                <stop offset="100%" stopColor={accentColor} stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${safeId}-horizon-glow`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={isDay ? "#fbbf24" : "#fb923c"} stopOpacity="0.45" />
                <stop offset="55%" stopColor="#94a3b8" stopOpacity="0.18" />
                <stop offset="100%" stopColor="#94a3b8" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${safeId}-globe`} cx={`${lightFx}%`} cy={`${lightFy}%`} r="66%">
                <stop offset="0%" stopColor={isDay ? "#a3bce0" : "#6781ad"} />
                <stop offset="44%" stopColor={isDay ? "#3a4b68" : "#243047"} />
                <stop offset="82%" stopColor="#121824" />
                <stop offset="100%" stopColor="#0b0f17" />
              </radialGradient>
              <radialGradient id={`${safeId}-orb-glow`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={glowCoreColor} stopOpacity="0.92" />
                <stop offset="42%" stopColor={accentColor} stopOpacity="0.42" />
                <stop offset="100%" stopColor={accentColor} stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${safeId}-sun`} cx="38%" cy="35%" r="65%">
                <stop offset="0%" stopColor="#fffef2" />
                <stop offset="55%" stopColor="#fde047" />
                <stop offset="100%" stopColor={isGoldenHorizon ? "#ea580c" : "#f59e0b"} />
              </radialGradient>
              <linearGradient id={`${safeId}-moon`} x1="12%" y1="8%" x2="88%" y2="92%">
                <stop offset="0%" stopColor="#ffffff" />
                <stop offset="55%" stopColor="#dbeafe" />
                <stop offset="100%" stopColor="#7dd3fc" />
              </linearGradient>
              <linearGradient
                id={`${safeId}-trail`}
                gradientUnits="userSpaceOnUse"
                x1={trailStartX}
                y1={trailStartY}
                x2={orbX}
                y2={orbY}
              >
                <stop offset="0%" stopColor={accentColor} stopOpacity="0" />
                <stop offset="55%" stopColor={accentColor} stopOpacity="0.3" />
                <stop offset="100%" stopColor={accentColor} stopOpacity="0.88" />
              </linearGradient>
              <linearGradient
                id={`${safeId}-ray`}
                gradientUnits="userSpaceOnUse"
                x1={orbX}
                y1={orbY}
                x2={globeEdgeX}
                y2={globeEdgeY}
              >
                <stop offset="0%" stopColor={accentColor} stopOpacity="0.58" />
                <stop offset="100%" stopColor={accentColor} stopOpacity="0.08" />
              </linearGradient>
            </defs>

            {/* Outer instrument housing & beveled bezel */}
            <circle
              cx={DIAL_CX}
              cy={DIAL_CY}
              r={107}
              fill={`url(#${safeId}-bezel)`}
              stroke="rgba(148, 163, 184, 0.24)"
              strokeWidth={1}
            />
            <circle
              cx={DIAL_CX}
              cy={DIAL_CY}
              r={103.5}
              fill="none"
              stroke="rgba(255, 255, 255, 0.06)"
              strokeWidth={0.75}
            />

            {/* Clipped celestial sky/night face */}
            <g clipPath={`url(#${safeId}-face-clip)`}>
              <rect
                x={0}
                y={0}
                width={DIAL_VIEWBOX_SIZE}
                height={DIAL_CY}
                fill={`url(#${safeId}-sky-bg)`}
              />
              <rect
                x={0}
                y={DIAL_CY}
                width={DIAL_VIEWBOX_SIZE}
                height={DIAL_CY}
                fill={`url(#${safeId}-night-bg)`}
              />
              <circle cx={DIAL_CX} cy={DIAL_CY} r={DIAL_FACE_R} fill={`url(#${safeId}-ambient-aura)`} />
              <ellipse
                cx={DIAL_CX}
                cy={DIAL_CY}
                rx={DIAL_FACE_R}
                ry={20}
                fill={`url(#${safeId}-horizon-glow)`}
                opacity={horizonGlowOpacity}
              />
              {DIAL_NIGHT_STARS.map((star) => (
                <circle
                  key={star.id}
                  cx={star.cx}
                  cy={star.cy}
                  r={star.r}
                  fill="#e2e8f0"
                  opacity={Number((star.baseOpacity * starOpacityScale).toFixed(3))}
                />
              ))}
            </g>

            {/* Inner face rim & secondary compass guide rings */}
            <circle
              cx={DIAL_CX}
              cy={DIAL_CY}
              r={DIAL_FACE_R}
              fill="none"
              stroke="rgba(148, 163, 184, 0.16)"
              strokeWidth={0.75}
            />
            <circle
              cx={DIAL_CX}
              cy={DIAL_CY}
              r={72}
              fill="none"
              stroke="rgba(148, 163, 184, 0.10)"
              strokeWidth={0.75}
            />
            <circle
              cx={DIAL_CX}
              cy={DIAL_CY}
              r={44}
              fill="none"
              stroke="rgba(148, 163, 184, 0.08)"
              strokeWidth={0.75}
            />

            {/* Horizon axis (06:00 sunrise <-> 18:00 sunset) */}
            <line
              x1={DIAL_CX - 70}
              y1={DIAL_CY}
              x2={DIAL_CX + 70}
              y2={DIAL_CY}
              stroke="rgba(148, 163, 184, 0.22)"
              strokeWidth={0.85}
              strokeDasharray="2 3"
            />
            <line
              x1={DIAL_CX}
              y1={DIAL_CY - 70}
              x2={DIAL_CX}
              y2={DIAL_CY + 70}
              stroke="rgba(148, 163, 184, 0.10)"
              strokeWidth={0.75}
              strokeDasharray="2 4"
            />
            <circle cx={DIAL_CX - 72} cy={DIAL_CY} r={1.6} fill="#fbbf24" opacity={0.72} />
            <circle cx={DIAL_CX + 72} cy={DIAL_CY} r={1.6} fill="#fb923c" opacity={0.72} />
            <text
              x={30}
              y={99}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={7}
              fill="rgba(253, 224, 71, 0.65)"
            >
              日出
            </text>
            <text
              x={190}
              y={99}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={7}
              fill="rgba(251, 146, 60, 0.65)"
            >
              日落
            </text>
            <text
              x={DIAL_CX}
              y={73}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={7.5}
              fill="rgba(253, 224, 71, 0.38)"
            >
              昼
            </text>
            <text
              x={DIAL_CX}
              y={147}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={7.5}
              fill="rgba(147, 197, 253, 0.34)"
            >
              夜
            </text>

            {/* 48 precision 24H graduated ticks */}
            {DIAL_BEZEL_TICKS.map((tick) => {
              const nearCurrent = circularHourDistance(clampedHour, tick.hour) <= 0.26
              const stroke = nearCurrent
                ? accentColor
                : tick.isCardinal
                  ? tick.hour === 12
                    ? "rgba(253, 224, 71, 0.72)"
                    : tick.hour === 0
                      ? "rgba(147, 197, 253, 0.68)"
                      : "rgba(253, 186, 116, 0.68)"
                  : tick.isMajor3h
                    ? "rgba(203, 213, 225, 0.48)"
                    : "rgba(148, 163, 184, 0.28)"
              return (
                <line
                  key={tick.key}
                  x1={tick.x1}
                  y1={tick.y1}
                  x2={tick.x2}
                  y2={tick.y2}
                  stroke={stroke}
                  strokeWidth={nearCurrent ? Math.max(tick.strokeWidth, 1.5) : tick.strokeWidth}
                  strokeLinecap="round"
                />
              )
            })}

            {/* Intermediate 3H numerals & Cardinal hour numerals */}
            {DIAL_INTERMEDIATE_MARKS.map((mark) => {
              const isActive = circularHourDistance(clampedHour, mark.hour) <= 0.9
              return (
                <text
                  key={`inter-${mark.label}`}
                  x={mark.x}
                  y={mark.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={8}
                  fontWeight={isActive ? 600 : 500}
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                  fill={isActive ? accentColor : "rgba(148, 163, 184, 0.55)"}
                >
                  {mark.label}
                </text>
              )
            })}
            {DIAL_CARDINAL_MARKS.map((mark) => {
              const isActive = circularHourDistance(clampedHour, mark.hour) <= 1.25
              return (
                <text
                  key={mark.label}
                  x={mark.x}
                  y={mark.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={9.5}
                  fontWeight={isActive ? 700 : 600}
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                  fill={isActive ? accentColor : "rgba(203, 213, 225, 0.68)"}
                >
                  {mark.label}
                </text>
              )
            })}

            {/* Dual-tone celestial orbital ring (day gold / night blue) & luminous trail */}
            <path
              d={`M ${DIAL_CX - DIAL_ORBIT_R} ${DIAL_CY} A ${DIAL_ORBIT_R} ${DIAL_ORBIT_R} 0 0 1 ${DIAL_CX + DIAL_ORBIT_R} ${DIAL_CY}`}
              fill="none"
              stroke="rgba(251, 191, 36, 0.34)"
              strokeWidth={1.25}
            />
            <path
              d={`M ${DIAL_CX + DIAL_ORBIT_R} ${DIAL_CY} A ${DIAL_ORBIT_R} ${DIAL_ORBIT_R} 0 0 1 ${DIAL_CX - DIAL_ORBIT_R} ${DIAL_CY}`}
              fill="none"
              stroke="rgba(96, 165, 250, 0.28)"
              strokeWidth={1.25}
            />
            <path
              d={`M ${trailStartX.toFixed(2)} ${trailStartY.toFixed(2)} A ${DIAL_ORBIT_R} ${DIAL_ORBIT_R} 0 0 1 ${orbX.toFixed(2)} ${orbY.toFixed(2)}`}
              fill="none"
              stroke={`url(#${safeId}-trail)`}
              strokeWidth={2.2}
              strokeLinecap="round"
            />
            {hoverHour !== null && !disabled && (
              <circle
                cx={hoverX}
                cy={hoverY}
                r={3.2}
                fill="rgba(248, 250, 252, 0.22)"
                stroke="rgba(248, 250, 252, 0.72)"
                strokeWidth={0.9}
                strokeDasharray="1.5 1.5"
              />
            )}

            {/* Sightline beam from sun/moon to globe */}
            <line
              x1={orbX}
              y1={orbY}
              x2={globeEdgeX}
              y2={globeEdgeY}
              stroke={`url(#${safeId}-ray)`}
              strokeWidth={1.35}
              strokeLinecap="round"
            />

            {/* Central 3D shaded scene globe with latitude/longitude wireframe */}
            <circle
              cx={DIAL_CX}
              cy={DIAL_CY}
              r={DIAL_GLOBE_R + 2.5}
              fill="none"
              stroke={accentColor}
              strokeOpacity={0.18}
              strokeWidth={1.5}
            />
            <g clipPath={`url(#${safeId}-globe-clip)`}>
              <circle cx={DIAL_CX} cy={DIAL_CY} r={DIAL_GLOBE_R} fill={`url(#${safeId}-globe)`} />
              <line
                x1={DIAL_CX - DIAL_GLOBE_R}
                y1={DIAL_CY}
                x2={DIAL_CX + DIAL_GLOBE_R}
                y2={DIAL_CY}
                stroke="rgba(255, 255, 255, 0.08)"
                strokeWidth={0.6}
              />
              <ellipse
                cx={DIAL_CX}
                cy={DIAL_CY - 12}
                rx={25}
                ry={4.5}
                fill="none"
                stroke="rgba(255, 255, 255, 0.07)"
                strokeWidth={0.6}
              />
              <ellipse
                cx={DIAL_CX}
                cy={DIAL_CY + 12}
                rx={25}
                ry={4.5}
                fill="none"
                stroke="rgba(255, 255, 255, 0.07)"
                strokeWidth={0.6}
              />
              <ellipse
                cx={DIAL_CX}
                cy={DIAL_CY}
                rx={11}
                ry={DIAL_GLOBE_R}
                fill="none"
                stroke="rgba(255, 255, 255, 0.07)"
                strokeWidth={0.6}
              />
              <ellipse
                cx={DIAL_CX}
                cy={DIAL_CY}
                rx={21}
                ry={DIAL_GLOBE_R}
                fill="none"
                stroke="rgba(255, 255, 255, 0.06)"
                strokeWidth={0.6}
              />
            </g>
            <circle
              cx={DIAL_CX}
              cy={DIAL_CY}
              r={DIAL_GLOBE_R}
              fill="none"
              stroke="rgba(255, 255, 255, 0.14)"
              strokeWidth={0.85}
            />

            {/* Orbiting Sun / Moon Handle */}
            <circle cx={orbX} cy={orbY} r={19} fill={`url(#${safeId}-orb-glow)`} />
            {isDay ? (
              <g transform={`translate(${orbX.toFixed(2)}, ${orbY.toFixed(2)})`}>
                {DIAL_SUN_RAYS.map((ray) => (
                  <line
                    key={ray.key}
                    x1={ray.x1}
                    y1={ray.y1}
                    x2={ray.x2}
                    y2={ray.y2}
                    stroke="#fde68a"
                    strokeOpacity={0.82}
                    strokeWidth={1.1}
                    strokeLinecap="round"
                  />
                ))}
                <circle
                  cx={0}
                  cy={0}
                  r={7}
                  fill={`url(#${safeId}-sun)`}
                  stroke="#fef9c3"
                  strokeWidth={0.85}
                />
              </g>
            ) : (
              <g transform={`translate(${(orbX + 1.6).toFixed(2)}, ${orbY.toFixed(2)}) rotate(-18)`}>
                <path
                  d="M 2.4 -7.0 A 7.4 7.4 0 1 0 2.4 7.0 A 8.23 8.23 0 0 1 2.4 -7.0 Z"
                  fill={`url(#${safeId}-moon)`}
                  stroke="#f8fafc"
                  strokeWidth={0.55}
                  strokeLinejoin="round"
                />
                <circle cx={4.0} cy={-3.4} r={0.9} fill="#e0f2fe" opacity={0.92} />
                <circle cx={5.4} cy={1.2} r={0.55} fill="#bae6fd" opacity={0.72} />
              </g>
            )}
          </svg>
        </button>
        <div className="relative inline-flex items-center justify-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-border/80 bg-card/85 px-3 py-1 shadow-xs">
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full"
              style={{
                backgroundColor: accentColor,
                boxShadow: `0 0 6px ${accentColor}`,
              }}
            />
            <span className="text-[11px] font-medium text-muted-foreground">{periodLabel}</span>
            <span aria-hidden="true" className="h-3 w-px bg-border/80" />
            <span
              data-testid="daytime-orbit-readout"
              className="font-mono text-[13px] font-semibold tracking-wider tabular-nums text-foreground"
            >
              {formatted}
            </span>
          </div>
          {hoverFormatted !== null && !disabled && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-full ml-1.5 whitespace-nowrap rounded bg-muted/85 px-1 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground"
            >
              → {hoverFormatted}
            </span>
          )}
        </div>
        <div className="grid w-full max-w-[208px] grid-cols-4 gap-1">
          {DIAL_QUICK_PRESETS.map((preset) => {
            const isActive = circularHourDistance(clampedHour, preset.hour) <= 0.26
            return (
              <button
                key={preset.hour}
                type="button"
                disabled={disabled}
                data-testid={`daytime-preset-${preset.hour}`}
                title={`${preset.label} ${preset.hhmm}`}
                aria-pressed={isActive}
                onClick={() => onChange(preset.hour)}
                className={cn(
                  "h-5 rounded-[3px] border text-[10px] font-medium transition-colors",
                  isActive
                    ? "border-primary/60 bg-primary/15 text-foreground"
                    : "border-border/60 bg-card/60 text-muted-foreground hover:border-border hover:text-foreground",
                  disabled && "cursor-not-allowed opacity-50",
                )}
              >
                {preset.label}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

const SKY_HDR_ACCEPT = ".hdr,.dds,.jpg,.jpeg,.png,.webp,image/*"
const SKY_IBL_ACCEPT = ".hdr,.dds"
const SKY_CLOUD_MAP_ACCEPT = ".png,.jpg,.jpeg,.webp,image/*"

async function uploadSkyRawAssetFile(file: File): Promise<string> {
  const isHdrOrDds = /\.(hdr|dds)$/i.test(file.name)
  if (!isHdrOrDds) {
    const uploaded = await uploadImageAsDataUrl(file, { maxDim: 1920 })
    return uploaded.dataUrl
  }
  try {
    const uploaded = await projectsApi.uploadAsset(file, file.name)
    if (uploaded?.url) return uploaded.url
  } catch (err) {
    // Only fall back to an object URL when offline / fetch is unavailable; surface real
    // server validation errors (e.g. invalid .hdr/.dds header or 413 size limit) to the user.
    if (!(err instanceof TypeError)) {
      throw err
    }
  }
  return URL.createObjectURL(file)
}

function SkyEnvTextureControl({
  id,
  label,
  value,
  disabled,
  allowSkyMode,
  accept,
  placeholder,
  onChange,
}: {
  id: string
  label: string
  value: string
  disabled: boolean
  allowSkyMode: boolean
  accept: string
  placeholder: string
  onChange: (next: string) => void
}) {
  const isSkyMode =
    allowSkyMode && (value.trim().toLowerCase() === "sky" || value.trim().toLowerCase() === "/sky")
  const [urlMode, setUrlMode] = useState(false)
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const urlInputRef = useRef<HTMLInputElement>(null)

  const trimmed = value.trim()
  const hasValue = trimmed.length > 0 && !isSkyMode
  const showUrlInput = !isSkyMode && (urlMode || (allowSkyMode && trimmed.length === 0))
  const isExternalHttpUrl = /^https?:\/\//i.test(trimmed)

  return (
    <div
      data-testid={allowSkyMode ? "sky-ibl-texture-picker" : `sky-file-picker-${id}`}
      className={cn(
        "file_item flex h-6 min-w-0 flex-1 items-center gap-1 rounded-[2px] border border-input bg-background px-1.5 transition-colors hover:border-ring",
        disabled && "cursor-not-allowed opacity-50",
      )}
      title={isSkyMode ? "天空" : hasValue ? trimmed : "点击选择文件"}
    >
      <input
        ref={fileRef}
        type="file"
        accept={accept}
        className="hidden"
        onChange={async (event) => {
          const file = event.target.files?.[0]
          if (!file) return
          setUploading(true)
          try {
            const uploadedUrl = await uploadSkyRawAssetFile(file)
            setUrlMode(false)
            onChange(uploadedUrl)
          } catch (err) {
            const msg = err instanceof Error ? err.message : "贴图上传失败"
            window.dispatchEvent(
              new CustomEvent("dt:editor-toast", { detail: { message: msg } }),
            )
          } finally {
            setUploading(false)
            event.target.value = ""
          }
        }}
      />

      {hasValue && (
        <button
          type="button"
          disabled={disabled}
          aria-label={`清除${label}`}
          title="清除"
          onClick={(e) => {
            e.stopPropagation()
            setUrlMode(false)
            onChange(allowSkyMode ? "sky" : "")
          }}
          className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none"
        >
          <CircleX className="size-3.5" aria-hidden="true" />
        </button>
      )}

      {showUrlInput ? (
        <input
          ref={urlInputRef}
          id={id}
          type="text"
          value={trimmed}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={label}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" || e.key === "Enter") {
              e.preventDefault()
              setUrlMode(false)
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
      ) : (
        <button
          id={id}
          type="button"
          disabled={disabled || uploading}
          aria-label={isSkyMode ? `${label}：天空` : `上传${label}`}
          onClick={() => {
            if (isExternalHttpUrl) {
              setUrlMode(true)
              setTimeout(() => urlInputRef.current?.focus(), 0)
            } else {
              fileRef.current?.click()
            }
          }}
          className={cn(
            "h-full min-w-0 flex-1 truncate text-left text-xs outline-none",
            isSkyMode || hasValue ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {uploading ? "上传中..." : isSkyMode ? "天空" : hasValue ? trimmed : "点击选择文件"}
        </button>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={`${label}输入方式`}
            className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none"
          >
            <ChevronDown className="size-3" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {allowSkyMode && (
            <DropdownMenuItem
              onSelect={() => {
                setUrlMode(false)
                onChange("sky")
              }}
            >
              天空
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() => {
              setUrlMode(true)
              if (isSkyMode) onChange("")
              setTimeout(() => urlInputRef.current?.focus(), 0)
            }}
          >
            输入网络链接
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setUrlMode(false)
              fileRef.current?.click()
            }}
          >
            选择本地文件
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function KitOptionRowInner({
  idPrefix,
  def,
  sourceType,
  rawVal,
  disabled,
  defsByKey,
  effectiveOptions,
  privateFields,
  dataConditions,
  depth = 0,
  onPatch,
}: {
  idPrefix: string
  def: KitOptionDefinition
  sourceType: string
  rawVal: unknown
  disabled: boolean
  defsByKey: ReadonlyMap<string, KitOptionDefinition>
  effectiveOptions: Record<string, unknown>
  privateFields: readonly SimpleFieldRef[]
  dataConditions: readonly DataConditionDef[]
  depth?: number
  onPatch: (key: string, nextValue: unknown) => void
}) {
  const inputId = `${idPrefix}-${def.key}`
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const isCameraSource = Boolean(sourceType?.endsWith("-camera"))
  const wideLabel = isCameraSource && def.label.length > 6
  const isWeatherCity = sourceType === KIT_WEATHER_TYPE && def.key === "data-city"

  if (isWeatherCity) {
    const currentAdcode = Math.round(kitNumber(rawVal, 110000))
    const hasCity = kitWeatherCities.some((city) => city.adcode === currentAdcode)
    return (
      <OptionRowShell
        htmlFor={inputId}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
      >
        <Select
          value={String(currentAdcode)}
          disabled={disabled}
          onValueChange={(next) => onPatch(def.key, Number(next))}
        >
          <SelectTrigger
            id={inputId}
            size="sm"
            aria-label={def.label}
            className="h-6 w-full rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
          >
            <SelectValue placeholder="选择城市" />
          </SelectTrigger>
          <SelectContent className="max-h-64">
            {!hasCity && (
              <SelectItem value={String(currentAdcode)} className="text-xs">
                {currentAdcode}
              </SelectItem>
            )}
            {kitWeatherCities.map((city) => (
              <SelectItem key={city.adcode} value={String(city.adcode)} className="text-xs">
                {city.province === city.name
                  ? city.name
                  : `${city.province} · ${city.name}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </OptionRowShell>
    )
  }

  if (isNinePatchOptionKey(def.key)) {
    return (
      <OptionRowShell
        htmlFor={`${inputId}-top`}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
      >
        <NinePatchInputs
          idPrefix={inputId}
          label={def.label}
          value={rawVal}
          disabled={disabled}
          onChange={(next) => onPatch(def.key, next)}
        />
      </OptionRowShell>
    )
  }

  if (Array.isArray(def.children) && def.children.length > 0 && depth < 3) {
    return (
      <ClusterOptionEditor
        idPrefix={inputId}
        def={def}
        sourceType={sourceType}
        rawVal={rawVal}
        disabled={disabled}
        defsByKey={defsByKey}
        rootOptions={effectiveOptions}
        privateFields={privateFields}
        dataConditions={dataConditions}
        depth={depth}
        onChange={(next) => onPatch(def.key, next)}
      />
    )
  }

  if (def.type === "boolean") {
    return (
      <OptionRowShell
        htmlFor={inputId}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
        switchRow
      >
        <Switch
          id={inputId}
          size="sm"
          checked={Boolean(rawVal)}
          disabled={disabled}
          aria-label={def.label}
          onCheckedChange={(checked) => onPatch(def.key, checked)}
        />
      </OptionRowShell>
    )
  }

  if (def.type === "number") {
    const numericVal = kitNumber(rawVal, kitNumber(def.defaultValue, 0))
    if (sourceType === "scene" && def.key === "daytime") {
      return (
        <DaytimeOrbitDial
          id={inputId}
          label={def.label}
          tooltip={def.tooltip}
          optionKey={def.key}
          value={numericVal}
          disabled={disabled}
          wideLabel={wideLabel}
          onChange={(nextHour) => onPatch(def.key, nextHour)}
        />
      )
    }
    const isUnboundedAlphaIndex =
      def.key === "alphaIndex" || def.key === "shallow-water-alpha-index"
    const minVal =
      typeof def.min === "number" ? def.min : isUnboundedAlphaIndex ? -Number.MAX_VALUE : -100_000
    const maxVal =
      typeof def.max === "number" ? def.max : isUnboundedAlphaIndex ? Number.MAX_VALUE : 100_000
    const unitSuffix = def.unit ?? NUMBER_UNIT_SUFFIX[def.key]
    const showCameraSlider =
      sourceType?.endsWith("-camera") &&
      CAMERA_SLIDER_KEYS.has(def.key) &&
      typeof def.min === "number" &&
      typeof def.max === "number" &&
      def.max > def.min &&
      def.max - def.min <= 20
    const showWaterMaterialSlider =
      sourceType === "water-material" &&
      typeof def.min === "number" &&
      typeof def.max === "number" &&
      def.max > def.min &&
      (def.key === "crest-foam-strength" ||
        def.key === "bankside-foam-strength" ||
        def.key === "bankside-foam-thickness" ||
        def.key === "f0-factor" ||
        def.key === "specular-intensity" ||
        def.key === "bump-texture-level" ||
        def.key === "bump-texture-mix-level")
    const showSchemaSlider =
      typeof def.min === "number" &&
      typeof def.max === "number" &&
      def.max > def.min &&
      ((sourceType === "scene" && SCENE_SLIDER_KEYS.has(def.key)) ||
        (sourceType === "sky" && SKY_SLIDER_KEYS.has(def.key)) ||
        (sourceType === "animation" && def.key === "animation-speed"))
    if (showCameraSlider || showSchemaSlider || showWaterMaterialSlider) {
      // Official ShanHaiBi v4.7.14: `sun-intensity` slider spans 0..10 while spinbutton allows up to 100000 for auto-exposure.
      const sliderMin = def.min!
      const sliderMax = sourceType === "sky" && def.key === "sun-intensity" ? 10 : def.max!
      const clampedSlider = Math.max(sliderMin, Math.min(sliderMax, numericVal))
      const sliderGridCols =
        unitSuffix && unitSuffix.length >= 5
          ? "grid-cols-[minmax(0,1fr)_6.75rem]"
          : unitSuffix && unitSuffix.length >= 3
            ? "grid-cols-[minmax(0,1fr)_5.5rem]"
            : "grid-cols-[minmax(0,1fr)_4.5rem]"
      return (
        <OptionRowShell
          htmlFor={inputId}
          label={def.label}
          tooltip={def.tooltip}
          optionKey={def.key}
          disabled={disabled}
          wideLabel={wideLabel}
        >
          <div className={cn("grid w-full items-center gap-2", sliderGridCols)}>
            <Slider
              min={sliderMin}
              max={sliderMax}
              step={def.step ?? 0.01}
              value={[clampedSlider]}
              disabled={disabled}
              aria-label={`${def.label}滑块`}
              onValueChange={([v]) => onPatch(def.key, Number(v.toFixed(6)))}
              className="min-w-0 flex-1"
            />
            <ValidatedNumberInput
              id={inputId}
              value={numericVal}
              min={minVal}
              max={maxVal}
              step={def.step ?? "any"}
              disabled={disabled}
              suffix={unitSuffix}
              ariaLabel={def.label}
              onCommit={(next) => onPatch(def.key, next)}
            />
          </div>
        </OptionRowShell>
      )
    }
    return (
      <OptionRowShell
        htmlFor={inputId}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
        wideLabel={wideLabel}
      >
        <ValidatedNumberInput
          id={inputId}
          value={numericVal}
          min={minVal}
          max={maxVal}
          step={def.step ?? "any"}
          disabled={disabled}
          suffix={unitSuffix}
          ariaLabel={def.label}
          onCommit={(next) => onPatch(def.key, next)}
        />
      </OptionRowShell>
    )
  }

  if (def.type === "color") {
    const colorDisplayValue = kitValueToCssColorOrGradient(rawVal, "#38bdf8")
    const alpha = kitColorAlpha(rawVal, 1)
    return (
      <OptionRowShell
        htmlFor={inputId}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
      >
        <ColorPickerRow
          id={inputId}
          label={def.label}
          compact
          value={colorDisplayValue}
          fallbackHex="#38bdf8"
          disabled={disabled}
          onChange={(nextHex) => onPatch(def.key, resolveKitPickerColorOutput(nextHex, "#38bdf8"))}
        />
        <div className="w-16 shrink-0">
          <ValidatedNumberInput
            id={`${inputId}-alpha`}
            value={Math.round(alpha * 100)}
            min={0}
            max={100}
            step={1}
            integer
            disabled={disabled}
            suffix="%"
            ariaLabel={`${def.label}透明度`}
            onCommit={(pct) => onPatch(def.key, formatHexWithAlpha(rawVal, pct / 100, "#38bdf8"))}
          />
        </div>
      </OptionRowShell>
    )
  }

  if (def.type === "select") {
    const baseChoices = resolveDynamicSelectChoices(
      def,
      sourceType,
      effectiveOptions,
      privateFields,
      dataConditions,
    )
    if (baseChoices && baseChoices.length > 0) {
      const hasCurrent =
        rawVal === undefined ||
        rawVal === null ||
        baseChoices.some(
          (choice) => choice.value === rawVal || String(choice.value) === String(rawVal),
        )
      const choices: KitOptionChoice[] =
        !hasCurrent &&
        (typeof rawVal === "string" || typeof rawVal === "number" || typeof rawVal === "boolean") &&
        String(rawVal).length > 0
          ? [...baseChoices, { label: String(rawVal), value: rawVal }]
          : baseChoices
      const matchedIdx = choices.findIndex((choice) => choice.value === rawVal)
      const fallbackIdx = choices.findIndex(
        (choice) => String(choice.value) === String(rawVal),
      )
      const activeIdx = matchedIdx >= 0 ? matchedIdx : fallbackIdx
      const normalizedRadioKey = def.key.split(",").pop() ?? def.key
      const useSegmentedRadios =
        (isCameraSource && def.key === "camera-mode") ||
        (sourceType === "sky" && SKY_SEGMENTED_RADIO_KEYS.has(def.key)) ||
        CONTROL_SEGMENTED_RADIO_KEYS.has(def.key) ||
        CONTROL_SEGMENTED_RADIO_KEYS.has(normalizedRadioKey)
      if (useSegmentedRadios) {
        const selectedIdx = activeIdx >= 0 ? activeIdx : 0
        const totalLabelUnits = choices.reduce((sum, choice) => {
          let units = 0
          for (const ch of choice.label) {
            units += ch.charCodeAt(0) > 0x7f ? 1 : 0.6
          }
          return sum + units
        }, 0)
        const stacked = choices.length >= 3 && totalLabelUnits > 10.5
        return (
          <OptionRowShell
            label={def.label}
            tooltip={def.tooltip}
            optionKey={def.key}
            disabled={disabled}
            wideLabel={wideLabel}
          >
            <div
              role="radiogroup"
              aria-label={def.label}
              className={cn(
                "flex w-full gap-px overflow-hidden rounded-[2px] border border-input bg-input",
                stacked ? "flex-col" : "flex-wrap",
              )}
            >
              {choices.map((choice, idx) => {
                const isActive = idx === selectedIdx
                return (
                  <label
                    key={`${def.key}-${idx}`}
                    htmlFor={`${inputId}-${idx}`}
                    title={choice.label}
                    className={cn(
                      "relative flex h-[22px] cursor-pointer items-center justify-center text-[11px] transition-colors select-none whitespace-nowrap",
                      stacked
                        ? "w-full px-1.5"
                        : "min-w-fit max-w-full flex-auto px-1",
                      disabled && "pointer-events-none opacity-50",
                      isActive
                        ? "bg-[#1677ff] font-medium text-white"
                        : "bg-background text-[var(--editor-text-regular)] hover:bg-muted",
                    )}
                  >
                    <input
                      id={`${inputId}-${idx}`}
                      type="radio"
                      name={inputId}
                      checked={isActive}
                      disabled={disabled}
                      onChange={() => onPatch(def.key, choice.value)}
                      className="appearance-none absolute inset-0 m-0 size-full cursor-pointer border-0 bg-transparent outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed"
                    />
                    <span className="pointer-events-none relative z-10 truncate">{choice.label}</span>
                  </label>
                )
              })}
            </div>
          </OptionRowShell>
        )
      }
      return (
        <OptionRowShell
          htmlFor={inputId}
          label={def.label}
          tooltip={def.tooltip}
          optionKey={def.key}
          disabled={disabled}
          wideLabel={wideLabel}
        >
          <Select
            value={activeIdx >= 0 ? String(activeIdx) : undefined}
            disabled={disabled}
            onValueChange={(idxStr) => {
              const choice = choices[Number(idxStr)]
              if (choice) onPatch(def.key, choice.value)
            }}
          >
            <SelectTrigger
              id={inputId}
              size="sm"
              aria-label={def.label}
              className="h-6 w-full rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
            >
              <SelectValue placeholder="请选择" />
            </SelectTrigger>
            <SelectContent className="max-h-60">
              {choices.map((choice, idx) => (
                <SelectItem key={`${def.key}-${idx}`} value={String(idx)} className="text-xs">
                  {choice.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </OptionRowShell>
      )
    }
  }

  if (def.type === "file") {
    const rawStr = typeof rawVal === "string" ? rawVal.trim() : ""
    const fileUrl =
      def.key === "enviroment-texture" && rawStr.toLowerCase() === "sky"
        ? "sky"
        : kitFileUrl(rawVal)
    if (
      sourceType === "sky" &&
      (def.key === "enviroment-texture" || def.key === "sky-texture" || def.key === "density-map")
    ) {
      const allowSkyMode = def.key === "enviroment-texture"
      const accept =
        def.key === "enviroment-texture"
          ? SKY_IBL_ACCEPT
          : def.key === "density-map"
            ? SKY_CLOUD_MAP_ACCEPT
            : SKY_HDR_ACCEPT
      const placeholder =
        def.key === "enviroment-texture"
          ? "请输入网络链接 (.hdr / .dds)"
          : def.key === "density-map"
            ? "请输入云图网络链接 (.png / .jpg / .webp)"
            : "请输入网络链接 (.hdr / .dds / 图片)"
      return (
        <OptionRowShell
          htmlFor={inputId}
          label={def.label}
          tooltip={def.tooltip}
          optionKey={def.key}
          disabled={disabled}
        >
          <SkyEnvTextureControl
            id={inputId}
            label={def.label}
            value={fileUrl}
            disabled={disabled}
            allowSkyMode={allowSkyMode}
            accept={accept}
            placeholder={placeholder}
            onChange={(nextUrl) => onPatch(def.key, nextUrl)}
          />
        </OptionRowShell>
      )
    }
    const isJsonFileField =
      def.key === "terrain-json-path" ||
      def.key === "terrainJsonPath" ||
      def.key === "matricesJsonUrl" ||
      def.key === "geojsonUrl"
    const isPreviewableImage =
      !isJsonFileField &&
      Boolean(fileUrl) &&
      (/^data:image\//i.test(fileUrl) || /\.(webp|png|jpe?g|svg|gif)(\?.*)?$/i.test(fileUrl))
    return (
      <OptionRowShell
        htmlFor={inputId}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={isJsonFileField ? ".json,application/json" : IMAGE_UPLOAD_ACCEPT}
          className="hidden"
          onChange={async (event) => {
            const file = event.target.files?.[0]
            if (!file) return
            try {
              if (isJsonFileField) {
                const isTerrainJson =
                  def.key === "terrain-json-path" || def.key === "terrainJsonPath"
                const uploadedUrl = await uploadJsonAssetFile(file, {
                  validateTerrainHeightfield: isTerrainJson,
                  ...(isTerrainJson ? { wrapTopLevelArrayKey: "heights" } : {}),
                })
                onPatch(def.key, uploadedUrl)
              } else {
                const dataUrl = await uploadImageAsDataUrl(file, { maxDim: 1920 })
                onPatch(def.key, dataUrl)
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : "文件上传失败"
              window.dispatchEvent(
                new CustomEvent("dt:editor-toast", { detail: { message: msg } }),
              )
            } finally {
              event.target.value = ""
            }
          }}
        />
        {isPreviewableImage && (
          <img
            src={kitAssetUrl(fileUrl)}
            alt=""
            loading="lazy"
            className="size-6 shrink-0 rounded-[2px] border border-border bg-card object-contain"
          />
        )}
        <Input
          id={inputId}
          value={fileUrl}
          disabled={disabled}
          placeholder={isJsonFileField ? "/api/project-assets/... (.json)" : "/kits/assets/..."}
          className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
          onChange={(event) => onPatch(def.key, event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          disabled={disabled}
          title={isJsonFileField ? "上传本地 JSON 文件" : "上传本地贴图"}
          aria-label={`上传${def.label}`}
          onClick={() => fileInputRef.current?.click()}
          className="size-6 shrink-0 rounded-[2px]"
        >
          <Upload className="size-3" aria-hidden="true" />
        </Button>
        {fileUrl && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            title={isJsonFileField ? "清除文件" : "清除贴图"}
            aria-label={`清除${def.label}`}
            onClick={() => onPatch(def.key, "")}
            className="size-6 shrink-0 rounded-[2px]"
          >
            <X className="size-3" aria-hidden="true" />
          </Button>
        )}
      </OptionRowShell>
    )
  }

  if (def.type === "font") {
    const rawRec = kitRecord(rawVal) ?? {}
    const font = kitTextFont(rawVal, 14, "#e2e8f0")
    const fontColorRaw = rawRec.color ?? font.color ?? "#e2e8f0"
    const fontColorDisplay = kitValueToCssColorOrGradient(fontColorRaw, "#e2e8f0")
    const fontAlpha = font.colorAlpha
    const updateFont = (patch: Record<string, unknown>) => {
      onPatch(def.key, {
        ...rawRec,
        family: font.family,
        size: font.size,
        color: isCssGradientString(fontColorRaw)
          ? fontColorRaw
          : formatHexWithAlpha(fontColorRaw, fontAlpha, "#e2e8f0"),
        bold: font.bold,
        italic: font.italic,
        underline: font.underline,
        ...patch,
      })
    }
    const fontStyleValues = [
      ...(font.bold ? ["bold"] : []),
      ...(font.italic ? ["italic"] : []),
      ...(font.underline ? ["underline"] : []),
    ]

    return (
      <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/40 p-1.5">
        <div className="flex items-center justify-between gap-1">
          <FieldLabel
            htmlFor={`${inputId}-family`}
            data-disabled={disabled || undefined}
            className="text-[11px] font-medium text-[var(--editor-text-regular)] data-[disabled=true]:opacity-50"
          >
            {def.label}
          </FieldLabel>
          <ToggleGroup
            type="multiple"
            variant="outline"
            size="sm"
            spacing={0.5}
            aria-label={`${def.label}样式`}
            disabled={disabled}
            value={fontStyleValues}
            onValueChange={(nextValues) =>
              updateFont({
                bold: nextValues.includes("bold"),
                italic: nextValues.includes("italic"),
                underline: nextValues.includes("underline"),
              })
            }
          >
            <ToggleGroupItem
              value="bold"
              aria-label={`${def.label}加粗`}
              className="h-5 w-5 min-w-0 rounded-[2px] px-0 text-[11px] font-bold"
            >
              B
            </ToggleGroupItem>
            <ToggleGroupItem
              value="italic"
              aria-label={`${def.label}斜体`}
              className="h-5 w-5 min-w-0 rounded-[2px] px-0 text-[11px] italic"
            >
              I
            </ToggleGroupItem>
            <ToggleGroupItem
              value="underline"
              aria-label={`${def.label}下划线`}
              className="h-5 w-5 min-w-0 rounded-[2px] px-0 text-[11px] underline"
            >
              U
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] gap-1">
          {(() => {
            const cleanFamily = font.family.trim().replace(/^["']+|["']+$/g, "")
            const normalizedFontFamily = cleanFamily
              ? KIT_EXTRA_FONT_FAMILIES.some((opt) => opt.value === cleanFamily)
                ? cleanFamily
                : columnTextFontFamilyOption(cleanFamily)
              : "sans-serif"
            return (
              <Select
                value={normalizedFontFamily}
                disabled={disabled}
                onValueChange={(nextFamily) => updateFont({ family: nextFamily })}
              >
                <SelectTrigger
                  id={`${inputId}-family`}
                  size="sm"
                  aria-label={`${def.label}字体`}
                  className="h-6 w-full min-w-0 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue placeholder="系统默认字体" />
                </SelectTrigger>
                <SelectContent position="popper" align="end" className="max-h-60">
                  <SelectGroup>
                    {normalizedFontFamily &&
                      !KIT_FONT_FAMILY_OPTIONS.some((opt) => opt.value === normalizedFontFamily) && (
                        <SelectItem value={normalizedFontFamily} className="text-xs">
                          {normalizedFontFamily}
                        </SelectItem>
                      )}
                    {KIT_FONT_FAMILY_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value} className="text-xs">
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )
          })()}
          <ValidatedNumberInput
            id={`${inputId}-size`}
            value={font.size}
            min={6}
            max={240}
            step={1}
            integer
            disabled={disabled}
            suffix="px"
            ariaLabel={`${def.label}字号`}
            onCommit={(size) => updateFont({ size })}
          />
        </div>
        <div className="flex items-center gap-1">
          <ColorPickerRow
            id={`${inputId}-color`}
            label={`${def.label}颜色`}
            compact
            value={fontColorDisplay}
            fallbackHex="#e2e8f0"
            disabled={disabled}
            onChange={(nextHex) =>
              updateFont({ color: resolveKitPickerColorOutput(nextHex, "#e2e8f0") })
            }
          />
          <div className="w-16 shrink-0">
            <ValidatedNumberInput
              id={`${inputId}-alpha`}
              value={Math.round(fontAlpha * 100)}
              min={0}
              max={100}
              step={1}
              integer
              disabled={disabled}
              suffix="%"
              ariaLabel={`${def.label}颜色透明度`}
              onCommit={(pct) =>
                updateFont({ color: formatHexWithAlpha(fontColorRaw, pct / 100, "#e2e8f0") })
              }
            />
          </div>
        </div>
      </div>
    )
  }

  if (isNumericQuadValue(rawVal, def.defaultValue) || (def.type === "json" && QUAD_JSON_KEYS.has(def.key))) {
    const currentQuad = Array.isArray(rawVal)
      ? rawVal
      : Array.isArray(def.defaultValue)
        ? def.defaultValue
        : [0, 0, 0, 0]
    const vals = [0, 1, 2, 3].map((i) => kitNumber(currentQuad[i], 0)) as [
      number,
      number,
      number,
      number,
    ]
    const labels = ["上", "右", "下", "左"] as const
    return (
      <OptionRowShell
        htmlFor={`${inputId}-q0`}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
        controlClassName="grid grid-cols-2 gap-1"
      >
        {labels.map((side, idx) => (
          <ValidatedNumberInput
            key={side}
            id={`${inputId}-q${idx}`}
            value={vals[idx]}
            min={-1000}
            max={1000}
            prefix={side}
            disabled={disabled}
            ariaLabel={`${def.label} ${side}`}
            onCommit={(nextVal) => {
              const next = [...vals] as [number, number, number, number]
              next[idx] = nextVal
              onPatch(def.key, next)
            }}
          />
        ))}
      </OptionRowShell>
    )
  }

  if (sourceType === "third-person-camera" && def.key === "collision-ellipsoid-size") {
    const currentArr = Array.isArray(rawVal)
      ? rawVal
      : Array.isArray(def.defaultValue)
        ? def.defaultValue
        : [0.4, 2, 0.4]
    const rVal = kitNumber(currentArr[0], 0.4)
    const hVal = kitNumber(currentArr[1], 2)
    return (
      <OptionRowShell
        htmlFor={`${inputId}-x`}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
        wideLabel={wideLabel}
        controlClassName="grid grid-cols-2 gap-1"
      >
        <ValidatedNumberInput
          id={`${inputId}-x`}
          value={rVal}
          min={0.05}
          max={1_000_000}
          step={0.1}
          disabled={disabled}
          ariaLabel={`${def.label} X`}
          onCommit={(nextR) => onPatch(def.key, [nextR, hVal, nextR])}
        />
        <ValidatedNumberInput
          id={`${inputId}-y`}
          value={hVal}
          min={0.05}
          max={1_000_000}
          step={0.1}
          disabled={disabled}
          ariaLabel={`${def.label} Y`}
          onCommit={(nextH) => onPatch(def.key, [rVal, nextH, rVal])}
        />
      </OptionRowShell>
    )
  }

  if (
    isNumericVec3Value(rawVal, def.defaultValue) ||
    (def.type === "json" && VEC3_JSON_KEYS.has(def.key) && !isNumericPairValue(rawVal, def.defaultValue))
  ) {
    const currentVec3 = Array.isArray(rawVal)
      ? rawVal
      : Array.isArray(def.defaultValue)
        ? def.defaultValue
        : def.key === "scaling"
          ? [1, 1, 1]
          : [0, 0, 0]
    const vals = [0, 1, 2].map((i) => kitNumber(currentVec3[i], def.key === "scaling" ? 1 : 0)) as [
      number,
      number,
      number,
    ]
    const axes = ["X", "Y", "Z"] as const
    return (
      <OptionRowShell
        htmlFor={`${inputId}-x`}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
        wideLabel={wideLabel}
        controlClassName="grid grid-cols-3 gap-1"
      >
        {axes.map((axis, idx) => (
          <ValidatedNumberInput
            key={axis}
            id={`${inputId}-${axis.toLowerCase()}`}
            value={vals[idx]}
            min={-1_000_000}
            max={1_000_000}
            prefix={isCameraSource ? undefined : axis}
            disabled={disabled}
            ariaLabel={`${def.label} ${axis}`}
            onCommit={(nextVal) => {
              const next = [...vals] as [number, number, number]
              next[idx] = nextVal
              onPatch(def.key, next)
            }}
          />
        ))}
      </OptionRowShell>
    )
  }

  if (
    isNumericPairValue(rawVal, def.defaultValue) ||
    (def.type === "json" &&
      (PAIR_JSON_KEYS.has(def.key) ||
        VEC2_JSON_KEYS.has(def.key) ||
        RANGE_JSON_KEYS.has(def.key) ||
        def.key.endsWith("uvScale") ||
        def.key.endsWith("uvOffset")))
  ) {
    const currentPair = Array.isArray(rawVal)
      ? rawVal
      : Array.isArray(def.defaultValue)
        ? def.defaultValue
        : def.key.endsWith("uvScale")
          ? [1, 1]
          : [0, 0]
    const xVal = kitNumber(currentPair[0], def.key.endsWith("uvScale") ? 1 : 0)
    const yVal = kitNumber(currentPair[1], def.key.endsWith("uvScale") ? 1 : 0)
    const isRangeKey = RANGE_JSON_KEYS.has(def.key)
    const [ariaA, ariaB]: [string, string] =
      def.key === "layout" || def.key === "list-display-count-grid"
        ? ["行", "列"]
        : isRangeKey
          ? ["最小", "最大"]
          : def.key.toLowerCase().includes("size")
            ? ["W", "H"]
            : ["X", "Y"]
    return (
      <OptionRowShell
        htmlFor={`${inputId}-x`}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
        wideLabel={wideLabel}
        controlClassName={
          isRangeKey
            ? "grid grid-cols-[minmax(0,0.72fr)_minmax(0,1.28fr)] gap-1"
            : "grid grid-cols-2 gap-1"
        }
      >
        <ValidatedNumberInput
          id={`${inputId}-x`}
          value={xVal}
          min={-100_000_000}
          max={100_000_000}
          prefix={isRangeKey ? undefined : ariaA}
          suffix={RANGE_UNIT_SUFFIX[def.key]}
          disabled={disabled}
          ariaLabel={`${def.label} ${ariaA}`}
          onCommit={(nextX) => onPatch(def.key, [nextX, yVal])}
        />
        <ValidatedNumberInput
          id={`${inputId}-y`}
          value={yVal}
          min={-100_000_000}
          max={100_000_000}
          prefix={isRangeKey ? undefined : ariaB}
          suffix={RANGE_UNIT_SUFFIX[def.key]}
          disabled={disabled}
          ariaLabel={`${def.label} ${ariaB}`}
          onCommit={(nextY) => onPatch(def.key, [xVal, nextY])}
        />
      </OptionRowShell>
    )
  }

  if (Array.isArray(rawVal) || def.type === "palette") {
    const items = Array.isArray(rawVal)
      ? rawVal
      : Array.isArray(def.defaultValue)
        ? def.defaultValue
        : []
    const firstItem = items[0]
    const firstInteractiveId =
      items.length > 0 &&
      (def.type === "palette" ||
        typeof firstItem === "number" ||
        typeof firstItem === "string")
        ? `${inputId}-arr-0`
        : undefined
    return (
      <div className="flex flex-col gap-1">
        {firstInteractiveId ? (
          <FieldLabel
            htmlFor={firstInteractiveId}
            data-disabled={disabled || undefined}
            className="text-xs font-normal text-[var(--editor-text-regular)] data-[disabled=true]:opacity-50"
          >
            {def.label}
          </FieldLabel>
        ) : (
          <span
            data-disabled={disabled || undefined}
            className="text-xs font-normal text-[var(--editor-text-regular)] data-[disabled=true]:opacity-50"
          >
            {def.label}
          </span>
        )}
        <ArrayOptionEditor
          idPrefix={inputId}
          items={items}
          isPalette={def.type === "palette"}
          disabled={disabled}
          onChange={(next) => onPatch(def.key, next)}
        />
      </div>
    )
  }

  if (def.type === "field") {
    return (
      <OptionRowShell
        htmlFor={inputId}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
      >
        <FieldTypeEditor
          id={inputId}
          value={rawVal}
          disabled={disabled}
          onChange={(next) => onPatch(def.key, next)}
        />
      </OptionRowShell>
    )
  }

  if (def.key === "bloom-level-tint") {
    const rgb = normalizeTintToRgbTuple(rawVal, [0.3465, 0.3465, 0.3465])
    const hexVal = normalizeRgbTintToHex(rawVal ?? rgb, "#ffffff")
    const channels = ["R", "G", "B"] as const
    return (
      <OptionRowShell
        htmlFor={`${inputId}-r`}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
        controlClassName="flex flex-col gap-1"
      >
        <div className="flex items-center gap-1">
          <ColorPickerRow
            id={`${inputId}-color`}
            label={`${def.label}颜色`}
            compact
            value={hexVal}
            fallbackHex="#ffffff"
            disabled={disabled}
            onChange={(nextHex) => onPatch(def.key, normalizeRgbTintToHex(nextHex, "#ffffff"))}
          />
        </div>
        <div className="grid grid-cols-3 gap-1">
          {channels.map((ch, idx) => (
            <ValidatedNumberInput
              key={ch}
              id={`${inputId}-${ch.toLowerCase()}`}
              value={rgb[idx]}
              min={0}
              max={1}
              step={0.01}
              prefix={ch}
              disabled={disabled}
              ariaLabel={`${def.label} ${ch}`}
              onCommit={(nextVal) => {
                const next = [...rgb] as [number, number, number]
                next[idx] = Math.max(0, Math.min(1, nextVal))
                onPatch(def.key, normalizeRgbTintToHex(next, "#ffffff"))
              }}
            />
          ))}
        </div>
      </OptionRowShell>
    )
  }

  if (def.type === "json") {
    return (
      <div className="flex flex-col gap-1">
        <span
          data-disabled={disabled || undefined}
          className="text-xs font-normal text-[var(--editor-text-regular)] data-[disabled=true]:opacity-50"
        >
          {def.label}
        </span>
        <KeyValueMapEditor
          idPrefix={inputId}
          value={rawVal}
          disabled={disabled}
          onChange={(next) => onPatch(def.key, next)}
        />
      </div>
    )
  }

  const isFolderOption =
    def.key === "iframe-folder" ||
    Boolean(
      def.defaultValue &&
        typeof def.defaultValue === "object" &&
        (def.defaultValue as Record<string, unknown>).__opt_type === "folder",
    )
  if (isFolderOption) {
    return (
      <OptionRowShell
        htmlFor={inputId}
        label={def.label}
        tooltip={def.tooltip}
        optionKey={def.key}
        disabled={disabled}
      >
        <IframeFolderControl
          id={inputId}
          value={rawVal}
          disabled={disabled}
          onChange={(next) => onPatch(def.key, next)}
        />
      </OptionRowShell>
    )
  }

  const textVal =
    typeof rawVal === "string"
      ? rawVal
      : rawVal === undefined || rawVal === null
        ? ""
        : typeof rawVal === "object"
          ? ""
          : String(rawVal)

  return (
    <OptionRowShell
      htmlFor={inputId}
      label={def.label}
      tooltip={def.tooltip}
      optionKey={def.key}
      disabled={disabled}
    >
      <Input
        id={inputId}
        value={textVal}
        disabled={disabled}
        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
        onChange={(event) => onPatch(def.key, event.target.value)}
      />
    </OptionRowShell>
  )
}

const DEFAULT_IFRAME_DEMO_HTML = `<!doctype html>
<html>
<head>
    <meta charset="utf-8">
    <meta http-equiv="X-UA-Compatible" content="IE=edge">
    <meta name="viewport" content="initial-scale=1.0, user-scalable=no, width=device-width">
    <title>iframe二开示例</title>
    <style>
        body { overflow: hidden; }
        * { font-size: 20px; }
        .container { padding: 50px; }
        .container .box1 { display: flex; }
        #msg-input { height: 40px; line-height: 40px; width: 100%; }
        #send-btn { margin-left: 10px; width: 100px; }
        .container textarea { width: 100%; height: 680px; margin-top: 50px; }
    </style>
</head>
<body>
<div class="container">
    <div class="box1">
        <input id="msg-input" type="text" name="msg" value="输入消息">
        <input id="send-btn" type="button" value="发送" onclick="sendMessage()">
    </div>
    <textarea id="content" readonly></textarea>
</div>
<script type="text/javascript">
    window.addEventListener("message", (ev) => {
        const msg = ev.data && ev.data.msg;
        if (msg) {
            const textarea = document.getElementById("content");
            const value = textarea.value;
            textarea.value = value ? value + "\\n" + msg : msg;
        }
    });
    function sendMessage() {
        const msg = document.getElementById("msg-input").value;
        window.parent.postMessage({ msg: msg }, "*");
    }
</script>
</body>
</html>`

const MAX_IFRAME_FOLDER_FILE_BYTES = 2 * 1024 * 1024
const IFRAME_FOLDER_TEXT_EXT_RE = /\.(html?|css|m?js|cjs|ts|json|svg|txt|xml)$/i

interface IframeFolderValue {
  __opt_type?: string
  relativeDir?: string
  relativePath?: string
  html?: string
  files?: Record<string, string>
}

function IframeFolderControl({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string
  value: unknown
  disabled?: boolean
  onChange: (next: IframeFolderValue) => void
}) {
  const dirInputRef = useRef<HTMLInputElement | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [draftHtml, setDraftHtml] = useState("")

  const folder: IframeFolderValue =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as IframeFolderValue)
      : {}
  const existingFiles =
    folder.files && typeof folder.files === "object" && !Array.isArray(folder.files)
      ? folder.files
      : {}
  const currentDir = typeof folder.relativeDir === "string" ? folder.relativeDir.trim() : ""
  const currentRelPath =
    typeof folder.relativePath === "string" ? folder.relativePath.trim() : ""
  const currentHtml =
    typeof folder.html === "string" && folder.html
      ? folder.html
      : currentRelPath && typeof existingFiles[currentRelPath] === "string"
        ? existingFiles[currentRelPath]
        : typeof existingFiles["index.html"] === "string"
          ? existingFiles["index.html"]
          : ""
  const fileCount = Object.keys(existingFiles).length
  const summaryText =
    currentDir || currentRelPath
      ? `${currentDir || currentRelPath}${fileCount > 0 ? ` (${fileCount} 个文件)` : ""}`
      : currentHtml
        ? "已内联 HTML 源码"
        : "未选择文件夹"
  const hasContent = Boolean(currentDir || currentRelPath || currentHtml || fileCount > 0)

  async function handleFolderSelect(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return
    const nextFiles: Record<string, string> = {}
    let detectedDir = ""
    for (const file of Array.from(fileList)) {
      if (file.size > MAX_IFRAME_FOLDER_FILE_BYTES) continue
      const rawRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
      const parts = rawRel.split("/").filter(Boolean)
      if (!detectedDir && parts.length > 1) {
        detectedDir = parts[0] ?? ""
      }
      const normalizedPath = parts.length > 1 ? parts.slice(1).join("/") : parts.join("/")
      if (!normalizedPath || !IFRAME_FOLDER_TEXT_EXT_RE.test(normalizedPath)) continue
      try {
        nextFiles[normalizedPath] = await file.text()
      } catch {
        // skip unreadable file
      }
    }
    const keys = Object.keys(nextFiles)
    if (keys.length === 0) return
    const entryPath =
      (nextFiles["index.html"] !== undefined ? "index.html" : undefined) ??
      keys.find((k) => /\.html?$/i.test(k)) ??
      keys[0]!
    onChange({
      __opt_type: "folder",
      relativeDir: detectedDir || "iframe-folder",
      relativePath: entryPath,
      html: nextFiles[entryPath] ?? "",
      files: nextFiles,
    })
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1">
        <Input
          id={id}
          readOnly
          disabled={disabled}
          value={summaryText}
          title={summaryText}
          aria-label="文件夹地址"
          className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-[11px] text-muted-foreground"
        />
        <input
          ref={dirInputRef}
          type="file"
          multiple
          className="hidden"
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          onChange={(event) => {
            void handleFolderSelect(event.target.files)
            event.target.value = ""
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={disabled}
          aria-label="选择文件夹"
          className="h-6 shrink-0 rounded-[2px] px-1.5 text-[11px]"
          onClick={() => dirInputRef.current?.click()}
        >
          <FolderOpen className="size-3" aria-hidden="true" />
          <span>选择文件夹</span>
        </Button>
      </div>

      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="secondary"
          size="xs"
          disabled={disabled}
          aria-label="编辑网页代码"
          className="h-6 flex-1 rounded-[2px] px-2 text-[11px]"
          onClick={() => {
            setDraftHtml(currentHtml || DEFAULT_IFRAME_DEMO_HTML)
            setEditorOpen(true)
          }}
        >
          <FileCode2 className="size-3" aria-hidden="true" />
          <span>编辑网页代码</span>
        </Button>
        {hasContent ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label="清空网页文件夹"
            title="清空"
            className="size-6 shrink-0 rounded-[2px]"
            onClick={() =>
              onChange({
                __opt_type: "folder",
                relativeDir: "",
                relativePath: "",
              })
            }
          >
            <X className="size-3" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="sm:max-w-2xl gap-3">
          <DialogHeader>
            <DialogTitle className="text-sm">编辑 iFrame 网页代码</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              内联 HTML（默认内置官方 postMessage 双向通信示例）将在预览和运行态中注入 iframe。
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={draftHtml}
            disabled={disabled}
            spellCheck={false}
            aria-label="iFrame HTML 源码"
            className="min-h-[340px] max-h-[60vh] resize-y rounded-[2px] font-mono text-xs leading-5"
            onChange={(event) => setDraftHtml(event.target.value)}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setEditorOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={disabled}
              onClick={() => {
                const entryPath = currentRelPath || "index.html"
                onChange({
                  __opt_type: "folder",
                  relativeDir: currentDir || "iframe-demo",
                  relativePath: entryPath,
                  html: draftHtml,
                  files: {
                    ...existingFiles,
                    [entryPath]: draftHtml,
                  },
                })
                setEditorOpen(false)
              }}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function PieceTreeRow({
  piece,
  path,
  depth,
  selectedKey,
  onSelectPath,
}: {
  piece: ReferenceKitPiece
  path: number[]
  depth: number
  selectedKey: string
  onSelectPath: (path: number[]) => void
}) {
  const children = pieceChildren(piece)
  const hasChildren = children.length > 0
  const [expanded, setExpanded] = useState(depth < 1)
  const pathKey = path.join(".")
  const isSelected = pathKey === selectedKey
  const pieceType = kitString(piece.type ?? piece.widgetType, "piece")
  const pieceLabel = kitString(piece.name, pieceType)
  const lockState = kitGroupLockState(piece)

  return (
    <div>
      <div
        style={{ paddingLeft: `${depth * 10 + 4}px` }}
        className={cn(
          "flex items-center gap-1 rounded-[2px] py-0.5 pr-1.5 text-xs transition-colors",
          isSelected
            ? "bg-primary/15 text-primary"
            : "text-card-foreground hover:bg-secondary",
        )}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? `折叠 ${pieceLabel}` : `展开 ${pieceLabel}`}
            onClick={() => setExpanded((prev) => !prev)}
            className="flex size-4 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <SectionCaret open={expanded} />
          </button>
        ) : (
          <span className="size-4 shrink-0" />
        )}
        <button
          type="button"
          aria-pressed={isSelected}
          aria-label={
            lockState.locked
              ? `选择节点 ${pieceLabel}（已锁定）`
              : `选择节点 ${pieceLabel}`
          }
          onClick={() => onSelectPath(path)}
          className="flex min-w-0 flex-1 items-center justify-between gap-1 rounded-[2px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="truncate">{pieceLabel}</span>
          <span className="flex shrink-0 items-center gap-1">
            {lockState.locked && (
              <Lock className="size-2.5 text-muted-foreground" aria-hidden="true" />
            )}
            <Badge variant="outline" className="h-4 px-1 font-mono text-[9px]">
              {pieceType}
            </Badge>
          </span>
        </button>
      </div>
      {hasChildren && expanded && (
        <div>
          {children.map((child, idx) => (
            <PieceTreeRow
              key={`${pathKey}.${idx}`}
              piece={child}
              path={[...path, idx]}
              depth={depth + 1}
              selectedKey={selectedKey}
              onSelectPath={onSelectPath}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function KitConfigPanel({
  layer,
  boardLayers = [],
  boardPixelSize,
  disabled = false,
  liveTransform,
  dataConditions = [],
  onUpdateLayer,
  onSelectLayer,
  onConnectPipe,
  onCaptureCover,
}: KitConfigPanelProps) {
  const kit = layer.kit
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({})
  const [lockedSections, setLockedSections] = useState<Record<string, boolean>>({})
  const [piecesOpen, setPiecesOpen] = useState(true)
  const [selectedPiecePath, setSelectedPiecePath] = useState<number[]>([0])
  const [quickPipeTargetId, setQuickPipeTargetId] = useState<string>("")
  const [quickPipeStyle, setQuickPipeStyle] = useState<PipeStyleKind>("water")
  const [quickPipeRoute, setQuickPipeRoute] = useState<PipeRouteMode>("iso")
  const backgroundInputRef = useRef<HTMLInputElement | null>(null)
  const mountedRef = useRef(true)
  const latestLayerRef = useRef(layer)

  useEffect(() => {
    latestLayerRef.current = layer
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const source = kit?.source
  const sourceType = kit ? kit.widgetType || kitWidgetKind(kit.source) : ""
  const meta = useMemo(() => kitComponentMeta(sourceType), [sourceType])

  const allDefs = useMemo(
    () => (sourceType ? kitOptionDefinitionsFor(sourceType) : []),
    [sourceType],
  )
  const defsByKey = useMemo(
    () => new Map(allDefs.map((def) => [def.key, def])),
    [allDefs],
  )
  const styleOptionGroups = useMemo(
    () => (sourceType ? kitOptionGroupsFor(sourceType, "style") : []),
    [sourceType],
  )

  const privateFields = useMemo<SimpleFieldRef[]>(() => {
    const privateRec = kitRecord(source?.privateData)
    if (!privateRec || !Array.isArray(privateRec.fields)) return []
    return privateRec.fields.map((rawField, idx) => {
      const rec = kitRecord(rawField) ?? {}
      const uid = kitString(rec.uid ?? rec.name, `f_${idx + 1}`)
      const alias = kitString(rec.alias ?? rec.name, uid)
      return { uid, alias }
    })
  }, [source?.privateData])

  const effectiveOptions = useMemo<Record<string, unknown>>(() => {
    if (!source) return {}
    const baseOpts = kitRecord(source.options) ?? {}
    const stateKey = kit?.activeStateId ?? kitString(source.state)
    const stateOverlay =
      stateKey && source.statesOptions ? kitRecord(source.statesOptions[stateKey]) : undefined
    return stateOverlay ? { ...baseOpts, ...stateOverlay } : baseOpts
  }, [source, kit?.activeStateId])

  const visibleStyleGroups = useMemo(() => {
    const out: KitOptionGroup[] = []
    for (const group of styleOptionGroups) {
      const visible = group.options.filter((def) =>
        isOptionVisible(def, effectiveOptions, defsByKey),
      )
      if (visible.length > 0) {
        out.push({ ...group, options: visible })
      }
    }
    return out
  }, [styleOptionGroups, effectiveOptions, defsByKey])

  const rootPieces = useMemo(
    () => (source ? pieceChildren(source) : []),
    [source],
  )
  const selectedPiece = useMemo(
    () => (source && rootPieces.length > 0 ? kitPieceAt(source, selectedPiecePath) : undefined),
    [source, rootPieces.length, selectedPiecePath],
  )
  const selectedPieceType = selectedPiece
    ? kitString(selectedPiece.type ?? selectedPiece.widgetType)
    : ""
  const pieceOptionState = useMemo(() => {
    if (!selectedPieceType) {
      return {
        groups: [] as KitOptionGroup[],
        defsMap: new Map<string, KitOptionDefinition>(),
      }
    }
    const defs = kitPieceOptionDefinitionsFor(selectedPieceType)
    const defsMap = new Map(defs.map((d) => [d.key, d]))
    const pieceOpts = kitRecord(selectedPiece?.options) ?? {}
    const buckets = new Map<string, KitOptionGroup>()
    for (const def of defs) {
      if (def.nested || !isOptionVisible(def, pieceOpts, defsMap)) continue
      const key = `${def.tab}::${def.group}`
      let bucket = buckets.get(key)
      if (!bucket) {
        bucket = { group: def.group, tab: def.tab, options: [] }
        buckets.set(key, bucket)
      }
      bucket.options.push(def)
    }
    return { groups: [...buckets.values()], defsMap }
  }, [selectedPieceType, selectedPiece?.options])

  if (!kit || !source) return null

  function isSectionOpen(key: string, defaultOpen = false): boolean {
    return openSections[key] ?? defaultOpen
  }

  function setSectionOpen(key: string, open: boolean) {
    setOpenSections((prev) => ({ ...prev, [key]: open }))
  }

  function isSectionLocked(key: string): boolean {
    return Boolean(lockedSections[key])
  }

  function toggleSectionLock(key: string) {
    setLockedSections((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  function dispatchDerivedLayer(
    nextLayer: EditableLayer,
    extraPatch?: Partial<Omit<EditableLayer, "id">>,
  ) {
    const mergedWidgetConfig = extraPatch?.widgetConfig
      ? { ...nextLayer.widgetConfig, ...extraPatch.widgetConfig }
      : nextLayer.widgetConfig
    const syncedTwinScene =
      nextLayer.kit?.widgetType === "widget.3d.city-builder"
        ? syncCityBuilderKitToTwinScene(nextLayer)
        : undefined
    onUpdateLayer(layer.id, {
      kit: nextLayer.kit,
      color: nextLayer.color,
      opacity: nextLayer.opacity,
      rotation: nextLayer.rotation,
      borderRadius: nextLayer.borderRadius,
      borderWidth: nextLayer.borderWidth,
      borderColor: nextLayer.borderColor ?? null,
      panelBackground: nextLayer.panelBackground ?? null,
      fontSize: nextLayer.fontSize,
      widgetConfig: mergedWidgetConfig,
      chart: nextLayer.chart,
      control: nextLayer.control,
      media: nextLayer.media,
      ...(syncedTwinScene ? { twinScene: syncedTwinScene } : {}),
      ...extraPatch,
      ...(mergedWidgetConfig ? { widgetConfig: mergedWidgetConfig } : {}),
    })
  }

  function applyOptionUpdates(
    patch: Record<string, unknown>,
    extraPatch?: Partial<Omit<EditableLayer, "id">>,
  ) {
    const nextLayer = applyKitOptionPatch(layer, patch)
    dispatchDerivedLayer(nextLayer, extraPatch)
  }

  function handleOptionPatch(key: string, nextValue: unknown) {
    applyOptionUpdates({ [key]: nextValue })
  }

  function handlePieceOptionPatch(key: string, nextValue: unknown) {
    const nextLayer = applyKitPieceOptionPatch(layer, selectedPiecePath, {
      [key]: nextValue,
    })
    dispatchDerivedLayer(nextLayer)
  }

  function resetOptionDefs(defs: readonly KitOptionDefinition[]) {
    if (defs.length === 0) return
    const patch: Record<string, unknown> = {}
    for (const def of defs) {
      patch[def.key] = def.defaultValue
    }
    applyOptionUpdates(patch)
  }

  const isInsideFluid = useIsInsideFluidContainer()
  const basicGroup = visibleStyleGroups.find((group) => group.group === "基本设置")
  const basicExtraDefs = (basicGroup?.options ?? []).filter(
    (def) => !BASIC_DEDUP_KEYS.has(def.key) &&
      !(isBoardGroupPanel(layer) && def.key === "panel-scale" && effectiveOptions["use-panel-scale"] !== true),
  )
  const displayGroup = visibleStyleGroups.find((group) => group.group === "展示设置")
  const sizeExtraDefs = (
    visibleStyleGroups.find((group) => group.group === "大小&位置")?.options ?? []
  ).filter((def) => !COMMON_SIZE_KEYS.has(def.key))
  const responsiveExtraDefs = (
    visibleStyleGroups.find((group) => group.group === "响应式布局")?.options ?? []
  ).filter((def) => !COMMON_RESPONSIVE_KEYS.has(def.key))
  const borderExtraDefs = (
    visibleStyleGroups.find((group) => group.group === "边框设置")?.options ?? []
  ).filter((def) => !COMMON_BORDER_KEYS.has(def.key))
  const backgroundExtraDefs = (
    visibleStyleGroups.find((group) => group.group === "背景设置")?.options ?? []
  ).filter((def) => !COMMON_BACKGROUND_KEYS.has(def.key))
  const coverExtraDefs = (
    visibleStyleGroups.find((group) => group.group === "组件封面")?.options ?? []
  ).filter((def) => !COMMON_COVER_KEYS.has(def.key))
  const middleStyleGroups = visibleStyleGroups.filter(
    (group) => !CANONICAL_EXCLUDED_STYLE_GROUPS.has(group.group),
  )
  const hasNoEventsInMiddle = middleStyleGroups.some((group) =>
    group.options.some((def) => def.key === "no-events"),
  )

  const showCanonicalBorder =
    !kitIsCanonicalOptionHidden(sourceType, "border") || borderExtraDefs.length > 0
  const showCanonicalBackground =
    !kitIsCanonicalOptionHidden(sourceType, "background") || backgroundExtraDefs.length > 0

  const opacityPercent = Math.round((layer.opacity ?? 1) * 100)
  const mouseThrough = Boolean(effectiveOptions["no-events"] ?? layer.widgetConfig?.mouseThrough)
  const containerLayout = kitString(effectiveOptions["container-layout"], "static")
  const disableCache = kitBoolean(effectiveOptions["disable-cache"], false)

  const displayCenter = liveTransform?.id === layer.id ? liveTransform.center : layer.center
  const displaySize = liveTransform?.id === layer.id ? liveTransform.size : layer.size
  const physicalGroup = isBoardGroupPanel(layer)
  const groupParent = physicalGroup
    ? boardLayers.find((item) => item.id === layer.parentId && isBoardGroupPanel(item))
    : undefined
  const groupAspectLocked = effectiveOptions["aspect-locked"] !== false
  const groupPixelsPerUnit = (index: 0 | 2) => index === 0
    ? (boardPixelSize?.[0] ?? boardWidthPx) / boardWidth
    : (boardPixelSize?.[1] ?? boardHeightPx) / boardHeight
  const groupOrigin = (index: 0 | 2) => groupParent
    ? groupParent.center[index] - groupParent.size[index] / 2
    : -(index === 0 ? boardWidth : boardHeight) / 2
  const displayRotation =
    liveTransform?.id === layer.id && liveTransform.rotation !== undefined
      ? liveTransform.rotation
      : (layer.rotation ?? 0)

  const updateVector = (field: "center" | "size", index: 0 | 2, nextVal: number) => {
    const current = field === "center" ? displayCenter : displaySize
    if (current[index] === nextVal) return
    if (physicalGroup && field === "size") {
      onUpdateLayer(layer.id, resizeBoardPanel(displayCenter, displaySize, index, nextVal, groupAspectLocked))
      return
    }
    const next: Vector = [...current]
    next[index] = nextVal
    onUpdateLayer(layer.id, { [field]: next })
  }

  const responsiveX = kitString(effectiveOptions["responsive-x"], "left")
  const rawResponsiveY = kitString(effectiveOptions["responsive-y"], "top")
  const responsiveY = rawResponsiveY === "center" ? "middle" : rawResponsiveY

  const borderEnabled =
    effectiveOptions.border !== undefined
      ? Boolean(effectiveOptions.border)
      : Boolean((layer.borderWidth ?? 0) > 0 && layer.borderColor)
  const borderColorRaw =
    effectiveOptions["border-color"] ??
    effectiveOptions["border-default-color"] ??
    layer.borderColor ??
    "#cccccc"
  const borderColorHex = kitValueToCssColorOrGradient(borderColorRaw, "#cccccc")
  const borderColorAlpha = kitColorAlpha(borderColorRaw, 1)
  const borderWidth = kitNumber(
    effectiveOptions["border-width"] ?? effectiveOptions["border-size"] ?? layer.borderWidth,
    0,
  )
  const borderStyle = kitString(
    effectiveOptions["border-style"] ?? kit.borderStyle,
    borderWidth > 0 ? "solid" : "none",
  )
  const borderRadius = kitNumber(
    effectiveOptions["border-radius"] ?? layer.borderRadius,
    0,
  )

  const bgEnabled =
    effectiveOptions.background !== undefined
      ? Boolean(effectiveOptions.background)
      : Boolean(
          layer.panelBackground ||
            kit.panelBackgroundImage ||
            kit.bgImage ||
            effectiveOptions["background-color"] ||
            effectiveOptions["bg-color"] ||
            effectiveOptions["background-image"],
        )
  const bgColorRaw =
    effectiveOptions["background-color"] ??
    effectiveOptions["bg-color"] ??
    layer.panelBackground
  const bgColorHex = bgColorRaw ? kitValueToCssColorOrGradient(bgColorRaw, "#141923") : null
  const bgColorAlpha = bgColorRaw ? kitColorAlpha(bgColorRaw, 1) : 1
  const bgImageUrl = kitFileUrl(
    effectiveOptions["background-image"] ??
      kit.panelBackgroundImage ??
      kit.bgImage ??
      "",
  )
  const bgFitRaw = kitString(
    effectiveOptions["background-fill-type"] ??
      effectiveOptions["fill-style"] ??
      kit.panelBackgroundFillMode ??
      kit.bgFit,
    "stretch",
  )
  const bgFitMode: "stretch" | "tile" | "none" =
    bgFitRaw === "tile" || bgFitRaw === "none" ? bgFitRaw : "stretch"
  const bgUseNinePatch = kitBoolean(effectiveOptions["use-nine-patch"], false)
  const bgNinePatch = effectiveOptions["nine-patch"] ?? kit.ninePatch
  const bgImageScale = kitNumber(effectiveOptions["background-image-scale"], 100)
  const bgImagePositionRaw = Array.isArray(effectiveOptions["background-image-position"])
    ? effectiveOptions["background-image-position"]
    : [0, 0]
  const bgImagePosX = kitNumber(bgImagePositionRaw[0], 0)
  const bgImagePosY = kitNumber(bgImagePositionRaw[1], 0)
  const bgBlur = kitNumber(effectiveOptions["background-blur"] ?? kit.bgBlur, 0)

  const coverUrl = kitFileUrl(effectiveOptions["cover-path"] ?? kit.thumbnail ?? "")

  const basicLocked = isSectionLocked("basic")
  const basicDisabled = disabled || basicLocked
  const sizeLocked = isSectionLocked("size-position")
  const sizeDisabled = disabled || sizeLocked
  const responsiveLocked = isSectionLocked("responsive")
  const responsiveDisabled = disabled || responsiveLocked
  const borderLocked = isSectionLocked("border")
  const borderDisabled = disabled || borderLocked || !borderEnabled
  const bgLocked = isSectionLocked("background")
  const bgDisabled = disabled || bgLocked || !bgEnabled
  const coverLocked = isSectionLocked("cover")
  const coverDisabled = disabled || coverLocked

  const displayToggle = displayGroup ? findSectionHeaderToggle(displayGroup) : undefined
  const displayToggleChecked = displayToggle
    ? Boolean(
        effectiveOptions[displayToggle.key] !== undefined
          ? effectiveOptions[displayToggle.key]
          : displayToggle.defaultValue,
      )
    : true
  const displayBodyDefs = displayGroup
    ? displayToggle
      ? displayGroup.options.filter((def) => def.key !== displayToggle.key)
      : displayGroup.options
    : []
  const displayLocked = isSectionLocked("display")
  const displayBodyDisabled = disabled || displayLocked || !displayToggleChecked

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      {/* 1. 山海鲸组件身份头 */}
      <div className="flex flex-col gap-1 border-b border-border bg-card px-2.5 py-2">
        <div className="flex items-center justify-between gap-1.5">
          <Input
            value={layer.name ?? ""}
            maxLength={120}
            disabled={disabled}
            aria-label="组件名称"
            className="h-6 min-w-0 flex-1 rounded-[2px] border-transparent bg-transparent px-1 text-[13px] font-medium text-foreground hover:border-border focus-visible:border-ring focus-visible:bg-background"
            onChange={(event) => {
              const nextName = event.target.value
              onUpdateLayer(layer.id, {
                name: nextName,
                kit: {
                  ...kit,
                  label: nextName,
                  source: {
                    ...source,
                    name: nextName,
                  },
                },
              })
            }}
          />
          {meta.docUrl && (
            <a
              href={meta.docUrl}
              target="_blank"
              rel="noreferrer"
              className="flex h-6 shrink-0 items-center rounded-[2px] bg-primary px-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              查看教程
            </a>
          )}
        </div>

        <span className="truncate px-1 text-[11px] leading-4 text-muted-foreground">
          {meta.name} | v{meta.version}
        </span>
      </div>

      {/* 2. 基本设置 */}
      <InspectorSection
        title="基本设置"
        open={isSectionOpen("basic", true)}
        onOpenChange={(nextOpen) => setSectionOpen("basic", nextOpen)}
        locked={basicLocked}
        onToggleLock={() => toggleSectionLock("basic")}
        onReset={() => {
          const resetPatch: Record<string, unknown> = {
            opacity: 1,
            "no-events": false,
          }
          if (isContainerWidget(sourceType)) {
            resetPatch["container-layout"] = "static"
          }
          if (sourceType === "widget.basic.image") {
            resetPatch["disable-cache"] = false
          }
          for (const def of basicExtraDefs) {
            resetPatch[def.key] = def.defaultValue
          }
          applyOptionUpdates(resetPatch, {
            opacity: 1,
            widgetConfig: { ...layer.widgetConfig, mouseThrough: false },
          })
        }}
      >
        <div className={cn("panel-body", basicDisabled && "pointer-events-none")}>
          <PropertyRow
            label="不透明度"
            htmlFor={`kit-${layer.id}-opacity`}
            disabled={basicDisabled}
            onReset={() => applyOptionUpdates({ opacity: 1 }, { opacity: 1 })}
            roleDescriptor={{
              optionKey: "opacity",
              optionPaths: ["opacity"],
              valueKind: "number",
              currentValue: opacityPercent,
              defaultValue: 100,
              unitSuffix: "%",
              onApplyValue: (val) => {
                const pct = Number(val)
                if (Number.isFinite(pct)) {
                  const nextOpacity = Math.max(0, Math.min(1, pct / 100))
                  applyOptionUpdates({ opacity: nextOpacity }, { opacity: nextOpacity })
                }
              },
              onReset: () => applyOptionUpdates({ opacity: 1 }, { opacity: 1 }),
            }}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Slider
                min={0}
                max={100}
                step={1}
                value={[opacityPercent]}
                disabled={basicDisabled}
                aria-label="不透明度"
                onValueChange={([pct]) => {
                  const nextOpacity = Math.max(0, Math.min(1, pct / 100))
                  applyOptionUpdates({ opacity: nextOpacity }, { opacity: nextOpacity })
                }}
                className="min-w-0 flex-1"
              />
              <div className="w-16 shrink-0">
                <ValidatedNumberInput
                  id={`kit-${layer.id}-opacity`}
                  value={opacityPercent}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  suffix="%"
                  disabled={basicDisabled}
                  ariaLabel="不透明度"
                  onCommit={(pct) => {
                    const nextOpacity = Math.max(0, Math.min(1, pct / 100))
                    applyOptionUpdates({ opacity: nextOpacity }, { opacity: nextOpacity })
                  }}
                />
              </div>
            </div>
          </PropertyRow>

          {!hasNoEventsInMiddle && (
            <OptionRowShell
              htmlFor={`kit-${layer.id}-no-events`}
              label="鼠标穿透"
              tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
              optionKey="no-events"
              disabled={basicDisabled}
              switchRow
            >
              <Switch
                id={`kit-${layer.id}-no-events`}
                size="sm"
                checked={mouseThrough}
                disabled={basicDisabled}
                aria-label="鼠标穿透"
                onCheckedChange={(checked) =>
                  applyOptionUpdates(
                    { "no-events": checked },
                    { widgetConfig: { ...layer.widgetConfig, mouseThrough: checked } },
                  )
                }
              />
            </OptionRowShell>
          )}

          {isContainerWidget(sourceType) && (
            <PropertyRow
              label="内部组件布局"
              htmlFor={`kit-${layer.id}-container-layout`}
              disabled={basicDisabled}
            >
              {isBoardGroupPanel(layer) ? (
                <ToggleGroup
                  id={`kit-${layer.id}-container-layout`}
                  type="single"
                  aria-label="内部组件布局"
                  value={containerLayout === "fluid" ? "fluid" : "static"}
                  disabled={basicDisabled}
                  onValueChange={(value) => { if (value) handleOptionPatch("container-layout", value) }}
                  className="flex min-w-0 flex-1 justify-end gap-0"
                >
                  <ToggleGroupItem value="static" className="h-6 rounded-none px-2 text-xs data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground">静态布局</ToggleGroupItem>
                  <ToggleGroupItem value="fluid" className="h-6 rounded-none px-2 text-xs data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground">流式布局</ToggleGroupItem>
                </ToggleGroup>
              ) : (
                <Select
                  value={containerLayout === "fluid" ? "fluid" : "static"}
                  disabled={basicDisabled}
                  onValueChange={(value) => handleOptionPatch("container-layout", value)}
                >
                  <SelectTrigger
                    id={`kit-${layer.id}-container-layout`}
                    size="sm"
                    aria-label="内部组件布局"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="end">
                    <SelectGroup>
                      <SelectItem value="static" className="text-xs">静态布局</SelectItem>
                      <SelectItem value="fluid" className="text-xs">流式布局</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              )}
            </PropertyRow>
          )}

          {isBoardGroupPanel(layer) && containerLayout === "fluid" && (
            <GroupFlowControls options={effectiveOptions} disabled={basicDisabled} onChange={handleOptionPatch} />
          )}

          {basicExtraDefs.map((def) => (
            <KitOptionRow
              key={def.key}
              idPrefix={`kit-${layer.id}`}
              def={def}
              sourceType={sourceType}
              rawVal={resolveOptionRawValue(def, effectiveOptions)}
              disabled={basicDisabled}
              defsByKey={defsByKey}
              effectiveOptions={effectiveOptions}
              privateFields={privateFields}
              dataConditions={dataConditions}
              onPatch={handleOptionPatch}
            />
          ))}

          {sourceType === "widget.basic.image" && (
            <OptionRowShell
              htmlFor={`kit-${layer.id}-disable-cache`}
              label="禁用缓存"
              optionKey="disable-cache"
              disabled={basicDisabled}
              switchRow
            >
              <Switch
                id={`kit-${layer.id}-disable-cache`}
                size="sm"
                checked={disableCache}
                disabled={basicDisabled}
                aria-label="禁用缓存"
                onCheckedChange={(checked) => handleOptionPatch("disable-cache", checked)}
              />
            </OptionRowShell>
          )}
        </div>
      </InspectorSection>

      {/* 2.5 2.5D 流动管线组件连线管理（支持管线绑定起止组件 + 设备一键创建流动连线） */}
      {sourceType === "widget.25d.equipment" && (() => {
        const isPipe = isPipeFlowLayer(layer)
        const isEquip = isEquipment25dLayer(layer)
        if (!isPipe && !isEquip) return null

        const candidates = boardLayers
          .filter((item) => {
            if (item.id === layer.id || item.hidden || isPipeFlowLayer(item)) return false
            if (item.kit?.widgetType === "widget.25d.equipment") {
              const eqKey = kitString(kitRecord(item.kit.source.options)?.["equipment-type"], "")
                .trim()
                .toLowerCase()
              if (eqKey === "iso-grid" || eqKey === "grid" || eqKey === "网格底板") return false
            }
            return true
          })
          .sort((a, b) => {
            const aEq = isEquipment25dLayer(a) ? 0 : 1
            const bEq = isEquipment25dLayer(b) ? 0 : 1
            if (aEq !== bEq) return aEq - bEq
            return (a.name ?? a.id).localeCompare(b.name ?? b.id, "zh-CN")
          })

        const pipeSecKey = "style::pipe-connect"
        const pipeSecLocked = isSectionLocked(pipeSecKey)
        const pipeDisabled = disabled || pipeSecLocked

        if (isPipe) {
          const fromId = kitString(effectiveOptions["from-layer"], "").trim()
          const toId = kitString(effectiveOptions["to-layer"], "").trim()
          const fromAnchor = kitString(effectiveOptions["from-anchor"], "auto")
          const toAnchor = kitString(effectiveOptions["to-anchor"], "auto")
          const fromExists = candidates.some((c) => c.id === fromId)
          const toExists = candidates.some((c) => c.id === toId)
          const isBound = Boolean(fromId && toId && fromId !== toId && fromExists && toExists)

          return (
            <InspectorSection
              title="组件连线绑定"
              open={isSectionOpen(pipeSecKey, true)}
              onOpenChange={(nextOpen) => setSectionOpen(pipeSecKey, nextOpen)}
              locked={pipeSecLocked}
              onToggleLock={() => toggleSectionLock(pipeSecKey)}
              onReset={() =>
                applyOptionUpdates({
                  "from-layer": "",
                  "to-layer": "",
                  "from-anchor": "auto",
                  "to-anchor": "auto",
                })
              }
            >
              <div className={cn("panel-body", pipeDisabled && "pointer-events-none")}>
                <PropertyRow label="起点组件" htmlFor={`kit-${layer.id}-from-layer`} disabled={pipeDisabled}>
                  <Select
                    value={fromExists ? fromId : "__free__"}
                    disabled={pipeDisabled}
                    onValueChange={(val) =>
                      applyOptionUpdates({ "from-layer": val === "__free__" ? "" : val })
                    }
                  >
                    <SelectTrigger
                      id={`kit-${layer.id}-from-layer`}
                      size="sm"
                      aria-label="起点组件"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue placeholder="选择起点组件" />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        <SelectItem value="__free__" className="text-xs text-muted-foreground">
                          自由定位（不绑定）
                        </SelectItem>
                        {candidates.map((cand) => (
                          <SelectItem key={cand.id} value={cand.id} className="text-xs">
                            {cand.name?.trim() || cand.id}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </PropertyRow>

                <PropertyRow label="终点组件" htmlFor={`kit-${layer.id}-to-layer`} disabled={pipeDisabled}>
                  <Select
                    value={toExists ? toId : "__free__"}
                    disabled={pipeDisabled}
                    onValueChange={(val) =>
                      applyOptionUpdates({ "to-layer": val === "__free__" ? "" : val })
                    }
                  >
                    <SelectTrigger
                      id={`kit-${layer.id}-to-layer`}
                      size="sm"
                      aria-label="终点组件"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue placeholder="选择终点组件" />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        <SelectItem value="__free__" className="text-xs text-muted-foreground">
                          自由定位（不绑定）
                        </SelectItem>
                        {candidates.map((cand) => (
                          <SelectItem
                            key={cand.id}
                            value={cand.id}
                            disabled={cand.id === fromId}
                            className="text-xs"
                          >
                            {cand.name?.trim() || cand.id}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </PropertyRow>

                <div className="flex items-center gap-1.5 pt-0.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={pipeDisabled || (!fromId && !toId)}
                    onClick={() =>
                      applyOptionUpdates({
                        "from-layer": toId,
                        "to-layer": fromId,
                        "from-anchor": toAnchor,
                        "to-anchor": fromAnchor,
                      })
                    }
                    className="h-6 flex-1 rounded-[2px] px-2 text-[11px]"
                  >
                    <ArrowRightLeft className="mr-1 size-3" aria-hidden="true" />
                    互换起止点
                  </Button>
                  {fromExists && onSelectLayer && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={pipeDisabled}
                      onClick={() => onSelectLayer(fromId)}
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                    >
                      定位起点
                    </Button>
                  )}
                  {toExists && onSelectLayer && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={pipeDisabled}
                      onClick={() => onSelectLayer(toId)}
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                    >
                      定位终点
                    </Button>
                  )}
                </div>

                <div className="rounded-[2px] border border-border/60 bg-muted/30 px-2 py-1 text-[11px] leading-relaxed text-muted-foreground">
                  {isBound ? (
                    <span className="flex items-center gap-1.5 text-cyan-400">
                      <Link2 className="size-3 shrink-0" aria-hidden="true" />
                      已自动吸附组件端点 · 拖拽任一设备管线实时跟随
                    </span>
                  ) : (
                    <span>请选择起点与终点组件，即可在任意两个组件间建立零断口实时跟随流动管线。</span>
                  )}
                </div>
              </div>
            </InspectorSection>
          )
        }

        // 2.5D 设备模式：列出当前关联管线 + 一键新建连接至目标组件的流动管线
        const connectedPipes = findPipesConnectedToLayer(boardLayers, layer.id)
        const resolvedQuickTarget =
          candidates.some((c) => c.id === quickPipeTargetId)
            ? quickPipeTargetId
            : (candidates[0]?.id ?? "")

        return (
          <InspectorSection
            title={`管线连接 (${connectedPipes.length})`}
            open={isSectionOpen(pipeSecKey, true)}
            onOpenChange={(nextOpen) => setSectionOpen(pipeSecKey, nextOpen)}
            locked={pipeSecLocked}
            onToggleLock={() => toggleSectionLock(pipeSecKey)}
            onReset={() => {
              setQuickPipeTargetId("")
              setQuickPipeStyle("water")
              setQuickPipeRoute("iso")
            }}
          >
            <div className={cn("panel-body", pipeDisabled && "pointer-events-none")}>
              {connectedPipes.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {connectedPipes.map(({ pipe, direction, peerLayer }) => (
                    <div
                      key={pipe.id}
                      className="flex items-center justify-between gap-1.5 rounded-[2px] border border-border/60 bg-muted/20 px-2 py-1 text-[11px]"
                    >
                      <span className="flex min-w-0 items-center gap-1 truncate">
                        <Badge
                          variant="outline"
                          className={cn(
                            "h-4 shrink-0 rounded-[2px] px-1 text-[10px]",
                            direction === "out"
                              ? "border-cyan-500/50 text-cyan-400"
                              : "border-sky-500/50 text-sky-400",
                          )}
                        >
                          {direction === "out" ? "流出" : "流入"}
                        </Badge>
                        <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="truncate text-foreground">
                          {peerLayer?.name?.trim() || pipe.name || pipe.id}
                        </span>
                      </span>
                      {onSelectLayer && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={pipeDisabled}
                          onClick={() => onSelectLayer(pipe.id)}
                          className="h-5 shrink-0 rounded-[2px] px-1.5 text-[10px] text-cyan-400 hover:text-cyan-300"
                        >
                          编辑管线
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  暂未连接流动管线，可选择目标组件一键创建连线。
                </p>
              )}

              {onConnectPipe && candidates.length > 0 && (
                <div className="mt-1 flex flex-col gap-1.5 border-t border-border/50 pt-2">
                  <PropertyRow label="连接至" htmlFor={`kit-${layer.id}-quick-target`} disabled={pipeDisabled}>
                    <Select
                      value={resolvedQuickTarget}
                      disabled={pipeDisabled}
                      onValueChange={setQuickPipeTargetId}
                    >
                      <SelectTrigger
                        id={`kit-${layer.id}-quick-target`}
                        size="sm"
                        aria-label="连接目标组件"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                      >
                        <SelectValue placeholder="选择目标组件" />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          {candidates.map((cand) => (
                            <SelectItem key={cand.id} value={cand.id} className="text-xs">
                              {cand.name?.trim() || cand.id}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </PropertyRow>

                  <div className="grid grid-cols-2 gap-1.5">
                    <Select
                      value={quickPipeStyle}
                      disabled={pipeDisabled}
                      onValueChange={(v) => setQuickPipeStyle(v as PipeStyleKind)}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="管线样式"
                        className="h-6 min-w-0 rounded-[2px] px-1.5 text-[11px] data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          <SelectItem value="water" className="text-xs">3D工艺水管</SelectItem>
                          <SelectItem value="power" className="text-xs">电光青电力线</SelectItem>
                          <SelectItem value="dual" className="text-xs">双层加压管道</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <Select
                      value={quickPipeRoute}
                      disabled={pipeDisabled}
                      onValueChange={(v) => setQuickPipeRoute(v as PipeRouteMode)}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="管线路由"
                        className="h-6 min-w-0 rounded-[2px] px-1.5 text-[11px] data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          <SelectItem value="iso" className="text-xs">2.5D折线</SelectItem>
                          <SelectItem value="straight" className="text-xs">直线连接</SelectItem>
                          <SelectItem value="ortho-h" className="text-xs">直角折线</SelectItem>
                          <SelectItem value="curve" className="text-xs">平滑曲线</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>

                  <Button
                    type="button"
                    size="xs"
                    disabled={pipeDisabled || !resolvedQuickTarget}
                    onClick={() =>
                      onConnectPipe(layer.id, resolvedQuickTarget, {
                        pipeStyle: quickPipeStyle,
                        routeMode: quickPipeRoute,
                      })
                    }
                    className="h-6 w-full rounded-[2px] bg-cyan-600 text-[11px] text-white hover:bg-cyan-500"
                  >
                    <Plus className="mr-1 size-3" aria-hidden="true" />
                    添加流动管线连接
                  </Button>
                </div>
              )}
            </div>
          </InspectorSection>
        )
      })()}

      {/* 3. 组件专属中间配置段 */}
      {middleStyleGroups.map((group) => {
        const groupKey = `style::${group.group}`
        const lockedNow = isSectionLocked(groupKey)
        const headerToggle = findSectionHeaderToggle(group)
        const toggleChecked = headerToggle
          ? Boolean(
              effectiveOptions[headerToggle.key] !== undefined
                ? effectiveOptions[headerToggle.key]
                : headerToggle.defaultValue,
            )
          : true
        const bodyDefs = headerToggle
          ? group.options.filter((def) => def.key !== headerToggle.key)
          : group.options
        const bodyDisabled = disabled || lockedNow || !toggleChecked

        return (
          <InspectorSection
            key={groupKey}
            title={group.group}
            tooltip={headerToggle?.tooltip}
            open={isSectionOpen(groupKey, group.group === "渲染设置" || group.group === "基础设置")}
            onOpenChange={(nextOpen) => setSectionOpen(groupKey, nextOpen)}
            locked={lockedNow}
            onToggleLock={() => toggleSectionLock(groupKey)}
            dimmed={Boolean(headerToggle && !toggleChecked)}
            switchControl={
              headerToggle
                ? {
                    checked: toggleChecked,
                    disabled,
                    ariaLabel: `${group.group}开关`,
                    onCheckedChange: (checked) => handleOptionPatch(headerToggle.key, checked),
                  }
                : undefined
            }
            onReset={() => resetOptionDefs(group.options)}
          >
            <div className={cn("panel-body", bodyDisabled && "pointer-events-none")}>
              {bodyDefs.map((def) => (
                <KitOptionRow
                  key={def.key}
                  idPrefix={`kit-${layer.id}`}
                  def={def}
                  sourceType={sourceType}
                  rawVal={resolveOptionRawValue(def, effectiveOptions)}
                  disabled={bodyDisabled}
                  defsByKey={defsByKey}
                  effectiveOptions={effectiveOptions}
                  privateFields={privateFields}
                  dataConditions={dataConditions}
                  onPatch={handleOptionPatch}
                />
              ))}
            </div>
          </InspectorSection>
        )
      })}

      {/* 4. 展示设置 */}
      {displayGroup && (
        <InspectorSection
          title="展示设置"
          open={isSectionOpen("display", false)}
          onOpenChange={(nextOpen) => setSectionOpen("display", nextOpen)}
          locked={displayLocked}
          onToggleLock={() => toggleSectionLock("display")}
          dimmed={Boolean(displayToggle && !displayToggleChecked)}
          switchControl={
            displayToggle
              ? {
                  checked: displayToggleChecked,
                  disabled,
                  ariaLabel: "展示设置开关",
                  onCheckedChange: (checked) => handleOptionPatch(displayToggle.key, checked),
                }
              : undefined
          }
          onReset={() => resetOptionDefs(displayGroup.options)}
        >
          <div className={cn("panel-body", displayBodyDisabled && "pointer-events-none")}>
            {displayBodyDefs.map((def) => (
              <KitOptionRow
                key={def.key}
                idPrefix={`kit-${layer.id}`}
                def={def}
                sourceType={sourceType}
                rawVal={resolveOptionRawValue(def, effectiveOptions)}
                disabled={displayBodyDisabled}
                defsByKey={defsByKey}
                effectiveOptions={effectiveOptions}
                privateFields={privateFields}
                dataConditions={dataConditions}
                onPatch={handleOptionPatch}
              />
            ))}
          </div>
        </InspectorSection>
      )}

      {/* 5. 大小&位置（父容器为流式布局时隐藏，对齐山海鲸 v4.7.14） */}
      {!isInsideFluid && (
      <>
      <InspectorSection
        title="大小&位置"
        open={isSectionOpen("size-position", false)}
        onOpenChange={(nextOpen) => setSectionOpen("size-position", nextOpen)}
        locked={sizeLocked}
        onToggleLock={() => toggleSectionLock("size-position")}
        onReset={() => {
          const defaultSize = defaultBoardLayerSize(layer)
          onUpdateLayer(layer.id, {
            center: [0, 0, 0],
            rotation: 0,
            ...(defaultSize ? { size: defaultSize } : {}),
            kit: {
              ...kit,
              source: {
                ...source,
                rotate: [0, 0, 0],
              },
            },
          })
        }}
      >
        <div className={cn("panel-body", sizeDisabled && "pointer-events-none")}>
          <PropertyRow
            label="组件大小"
            htmlFor={`kit-${layer.id}-size-0`}
            disabled={sizeDisabled}
          >
            <div className="flex min-w-0 flex-1 items-center gap-1">
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
              {SIZE_AXES.map((axis) => (
                <ValidatedNumberInput
                  key={`kit-size-${axis.index}`}
                  id={`kit-${layer.id}-size-${axis.index}`}
                  value={physicalGroup ? Math.round(displaySize[axis.index] * groupPixelsPerUnit(axis.index)) : axis.toDisplay(displaySize[axis.index])}
                  min={axis.min}
                  max={physicalGroup ? 16384 : axis.max}
                  step={1}
                  integer
                  prefix={axis.label}
                  suffix={axis.suffix}
                  disabled={sizeDisabled}
                  ariaLabel={`组件大小 ${axis.label}`}
                  onCommit={(val) => updateVector("size", axis.index, physicalGroup ? val / groupPixelsPerUnit(axis.index) : axis.fromDisplay(val))}
                />
              ))}
            </div>
            {physicalGroup && (
              <button
                type="button"
                aria-label="锁定尺寸比例"
                aria-pressed={groupAspectLocked}
                disabled={sizeDisabled}
                className="flex size-6 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
                onClick={() => handleOptionPatch("aspect-locked", !groupAspectLocked)}
              >
                {groupAspectLocked ? <Link2 className="size-3.5" /> : <Unlink2 className="size-3.5" />}
              </button>
            )}
            </div>
          </PropertyRow>

          <PropertyRow
            label="组件位置"
            htmlFor={`kit-${layer.id}-pos-0`}
            disabled={sizeDisabled}
          >
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
              {POSITION_AXES.map((axis) => (
                <ValidatedNumberInput
                  key={`kit-pos-${axis.index}`}
                  id={`kit-${layer.id}-pos-${axis.index}`}
                  value={physicalGroup ? Math.round((displayCenter[axis.index] - displaySize[axis.index] / 2 - groupOrigin(axis.index)) * groupPixelsPerUnit(axis.index)) : axis.toDisplay(displayCenter[axis.index])}
                  min={physicalGroup ? -16384 : axis.min}
                  max={physicalGroup ? 16384 : axis.max}
                  step={1}
                  integer
                  prefix={axis.label}
                  suffix={axis.suffix}
                  disabled={sizeDisabled}
                  ariaLabel={`组件位置 ${axis.label}`}
                  onCommit={(val) => updateVector("center", axis.index, physicalGroup
                    ? groupOrigin(axis.index) + displaySize[axis.index] / 2 + val / groupPixelsPerUnit(axis.index)
                    : axis.fromDisplay(val))}
                />
              ))}
            </div>
          </PropertyRow>

          <PropertyRow
            label="组件旋转"
            htmlFor={`kit-${layer.id}-rotation`}
            disabled={sizeDisabled}
          >
            <ValidatedNumberInput
              id={`kit-${layer.id}-rotation`}
              value={Math.round(displayRotation * 10) / 10}
              min={-360}
              max={360}
              step={1}
              prefix="Z"
              suffix="°"
              disabled={sizeDisabled}
              ariaLabel="组件旋转"
              onCommit={(rotation) =>
                onUpdateLayer(layer.id, {
                  rotation,
                  kit: {
                    ...kit,
                    source: {
                      ...source,
                      rotate: [0, 0, rotation],
                    },
                  },
                })
              }
            />
          </PropertyRow>

          {sizeExtraDefs.map((def) => (
            <KitOptionRow
              key={def.key}
              idPrefix={`kit-${layer.id}`}
              def={def}
              sourceType={sourceType}
              rawVal={resolveOptionRawValue(def, effectiveOptions)}
              disabled={sizeDisabled}
              defsByKey={defsByKey}
              effectiveOptions={effectiveOptions}
              privateFields={privateFields}
              dataConditions={dataConditions}
              onPatch={handleOptionPatch}
            />
          ))}
        </div>
      </InspectorSection>

      {/* 6. 响应式布局 */}
      <InspectorSection
        title="响应式布局"
        open={isSectionOpen("responsive", false)}
        onOpenChange={(nextOpen) => setSectionOpen("responsive", nextOpen)}
        locked={responsiveLocked}
        onToggleLock={() => toggleSectionLock("responsive")}
        onReset={() => applyOptionUpdates({ "responsive-x": "left", "responsive-y": "top" })}
      >
        <div className={cn("panel-body", responsiveDisabled && "pointer-events-none")}>
          <PropertyRow
            label="横向布局"
            htmlFor={`kit-${layer.id}-resp-x`}
            disabled={responsiveDisabled}
          >
            <Select
              value={normalizeResponsiveX(responsiveX)}
              disabled={responsiveDisabled}
              onValueChange={(value) => handleOptionPatch("responsive-x", value)}
            >
              <SelectTrigger
                id={`kit-${layer.id}-resp-x`}
                size="sm"
                aria-label="横向布局"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  {RESPONSIVE_X_OPTIONS.map(([value, label]) => (
                    <SelectItem key={value} value={value} className="text-xs">
                      {label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>

          <PropertyRow
            label="纵向布局"
            htmlFor={`kit-${layer.id}-resp-y`}
            disabled={responsiveDisabled}
          >
            <Select
              value={normalizeResponsiveY(responsiveY)}
              disabled={responsiveDisabled}
              onValueChange={(value) => handleOptionPatch("responsive-y", value)}
            >
              <SelectTrigger
                id={`kit-${layer.id}-resp-y`}
                size="sm"
                aria-label="纵向布局"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  {RESPONSIVE_Y_OPTIONS.map(([value, label]) => (
                    <SelectItem key={value} value={value} className="text-xs">
                      {label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>

          <div className="px-2.5 pb-1.5">
            <ResponsiveConstraintsPreview modeX={responsiveX} modeY={responsiveY} />
          </div>

          {responsiveExtraDefs.map((def) => (
            <KitOptionRow
              key={def.key}
              idPrefix={`kit-${layer.id}`}
              def={def}
              sourceType={sourceType}
              rawVal={resolveOptionRawValue(def, effectiveOptions)}
              disabled={responsiveDisabled}
              defsByKey={defsByKey}
              effectiveOptions={effectiveOptions}
              privateFields={privateFields}
              dataConditions={dataConditions}
              onPatch={handleOptionPatch}
            />
          ))}
        </div>
      </InspectorSection>
      </>
      )}

      {/* 7. 边框设置 */}
      {showCanonicalBorder && (
        <InspectorSection
          title="边框设置"
          open={isSectionOpen("border", false)}
          onOpenChange={(nextOpen) => setSectionOpen("border", nextOpen)}
          locked={borderLocked}
          onToggleLock={() => toggleSectionLock("border")}
          dimmed={!borderEnabled}
          switchControl={{
            checked: borderEnabled,
            disabled,
            ariaLabel: "边框设置开关",
            onCheckedChange: (checked) => {
              if (!checked) {
                handleOptionPatch("border", false)
                return
              }
              applyOptionUpdates({
                border: true,
                ...(effectiveOptions["border-color"] ? {} : { "border-color": borderColorHex }),
                ...(borderWidth > 0 ? {} : { "border-width": 1 }),
                ...(borderStyle === "none" ? { "border-style": "solid" } : {}),
              })
            },
          }}
          onReset={() => {
            const patch: Record<string, unknown> = {
              border: false,
              "border-color": "#cccccc",
              "border-width": 0,
              "border-style": "none",
              "border-radius": 0,
            }
            for (const def of borderExtraDefs) patch[def.key] = def.defaultValue
            applyOptionUpdates(patch)
          }}
        >
          <div className={cn("panel-body", borderDisabled && "pointer-events-none")}>
            <OptionRowShell
              htmlFor={`kit-${layer.id}-border-color`}
              label="边框颜色"
              optionKey="border-color"
              disabled={borderDisabled}
            >
              <div className="min-w-0 flex-1">
                <ColorPickerRow
                  id={`kit-${layer.id}-border-color`}
                  label="边框颜色"
                  compact
                  value={borderColorHex}
                  fallbackHex="#cccccc"
                  disabled={borderDisabled}
                  onChange={(hex) =>
                    applyOptionUpdates({
                      border: true,
                      "border-color": resolveKitPickerColorOutput(hex, "#cccccc"),
                      ...(borderWidth > 0 ? {} : { "border-width": 1 }),
                    })
                  }
                />
              </div>
              <div className="w-16 shrink-0">
                <ValidatedNumberInput
                  id={`kit-${layer.id}-border-alpha`}
                  value={Math.round(borderColorAlpha * 100)}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  suffix="%"
                  disabled={borderDisabled}
                  ariaLabel="边框颜色透明度"
                  onCommit={(pct) =>
                    handleOptionPatch("border-color", formatHexWithAlpha(borderColorRaw, pct / 100, "#cccccc"))
                  }
                />
              </div>
            </OptionRowShell>

            <PropertyRow
              label="边框宽度"
              htmlFor={`kit-${layer.id}-border-width`}
              disabled={borderDisabled}
            >
              <ValidatedNumberInput
                id={`kit-${layer.id}-border-width`}
                value={borderWidth}
                min={0}
                max={24}
                step={0.5}
                suffix="px"
                disabled={borderDisabled}
                ariaLabel="边框宽度"
                onCommit={(width) => applyOptionUpdates({ border: true, "border-width": width })}
              />
            </PropertyRow>

            <PropertyRow label="边框样式" disabled={borderDisabled}>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={borderStyle}
                disabled={borderDisabled}
                aria-label="边框样式"
                className="flex-1"
                onValueChange={(value) => {
                  if (value) applyOptionUpdates({ border: true, "border-style": value })
                }}
              >
                <ToggleGroupItem value="solid" className="h-6 flex-1 text-[11px]">实线</ToggleGroupItem>
                <ToggleGroupItem value="dashed" className="h-6 flex-1 text-[11px]">虚线</ToggleGroupItem>
                <ToggleGroupItem value="dotted" className="h-6 flex-1 text-[11px]">点状线</ToggleGroupItem>
                <ToggleGroupItem value="none" className="h-6 flex-1 text-[11px]">无边框</ToggleGroupItem>
              </ToggleGroup>
            </PropertyRow>

            <PropertyRow
              label="圆角半径"
              htmlFor={`kit-${layer.id}-border-radius`}
              disabled={borderDisabled}
            >
              <ValidatedNumberInput
                id={`kit-${layer.id}-border-radius`}
                value={borderRadius}
                min={0}
                max={200}
                step={1}
                integer
                suffix="px"
                disabled={borderDisabled}
                ariaLabel="圆角半径"
                onCommit={(radius) => handleOptionPatch("border-radius", radius)}
              />
            </PropertyRow>

            {borderExtraDefs.map((def) => (
              <KitOptionRow
                key={def.key}
                idPrefix={`kit-${layer.id}`}
                def={def}
                sourceType={sourceType}
                rawVal={resolveOptionRawValue(def, effectiveOptions)}
                disabled={borderDisabled}
                defsByKey={defsByKey}
                effectiveOptions={effectiveOptions}
                privateFields={privateFields}
                dataConditions={dataConditions}
                onPatch={handleOptionPatch}
              />
            ))}
          </div>
        </InspectorSection>
      )}

      {/* 8. 背景设置 */}
      {showCanonicalBackground && (
        <InspectorSection
          title="背景设置"
          open={isSectionOpen("background", false)}
          onOpenChange={(nextOpen) => setSectionOpen("background", nextOpen)}
          locked={bgLocked}
          onToggleLock={() => toggleSectionLock("background")}
          dimmed={!bgEnabled && backgroundExtraDefs.length === 0}
          switchControl={{
            checked: bgEnabled,
            disabled,
            ariaLabel: "背景设置开关",
            onCheckedChange: (checked) => handleOptionPatch("background", checked),
          }}
          onReset={() => {
            const patch: Record<string, unknown> = {
              background: false,
              "background-color": "#FFFFFF00",
              "background-image": "",
              "background-fill-type": "stretch",
              "use-nine-patch": false,
              "nine-patch": { top: 0, right: 0, bottom: 0, left: 0 },
              "background-image-scale": 100,
              "background-image-position": [0, 0],
              "background-blur": 0,
            }
            for (const def of backgroundExtraDefs) patch[def.key] = def.defaultValue
            applyOptionUpdates(patch)
          }}
        >
          <div className="panel-body">
            <div className={cn("flex flex-col gap-2", bgDisabled && "pointer-events-none")}>
              <OptionRowShell
                htmlFor={`kit-${layer.id}-bg-color`}
                label="背景颜色"
                optionKey="background-color"
                disabled={bgDisabled}
              >
                <div className="min-w-0 flex-1">
                  <ColorPickerRow
                    id={`kit-${layer.id}-bg-color`}
                    label="背景颜色"
                    compact
                    value={bgColorHex}
                    fallbackHex="#141923"
                    disabled={bgDisabled}
                    canReset={Boolean(bgColorHex)}
                    onChange={(hex) =>
                      applyOptionUpdates({
                        background: true,
                        "background-color": resolveKitPickerColorOutput(hex, "#141923"),
                      })
                    }
                    onReset={() => handleOptionPatch("background-color", "#FFFFFF00")}
                  />
                </div>
                <div className="w-16 shrink-0">
                  <ValidatedNumberInput
                    id={`kit-${layer.id}-bg-alpha`}
                    value={Math.round(bgColorAlpha * 100)}
                    min={0}
                    max={100}
                    step={1}
                    integer
                    suffix="%"
                    disabled={bgDisabled}
                    ariaLabel="背景颜色透明度"
                    onCommit={(pct) =>
                      applyOptionUpdates({
                        background: true,
                        "background-color": formatHexWithAlpha(bgColorRaw ?? "#141923", pct / 100, "#141923"),
                      })
                    }
                  />
                </div>
              </OptionRowShell>

              <PropertyRow
                label="背景图/视频"
                htmlFor={`kit-${layer.id}-bg-file-btn`}
                disabled={bgDisabled}
              >
                <input
                  ref={backgroundInputRef}
                  type="file"
                  accept={IMAGE_UPLOAD_ACCEPT}
                  className="hidden"
                  onChange={async (event) => {
                    const file = event.target.files?.[0]
                    if (!file) return
                    try {
                      const dataUrl = await uploadImageAsDataUrl(file, { maxDim: 1920 })
                      applyOptionUpdates({
                        background: true,
                        "background-image": dataUrl,
                      })
                    } finally {
                      event.target.value = ""
                    }
                  }}
                />
                {bgImageUrl && /\.(webp|png|jpe?g|svg|gif)(\?.*)?$/i.test(bgImageUrl) && (
                  <img
                    src={kitAssetUrl(bgImageUrl)}
                    alt=""
                    loading="lazy"
                    className="size-6 shrink-0 rounded-[2px] border border-border bg-card object-contain"
                  />
                )}
                <button
                  id={`kit-${layer.id}-bg-file-btn`}
                  type="button"
                  disabled={bgDisabled}
                  aria-label="选择背景图/视频"
                  title={bgImageUrl || "点击选择文件"}
                  className="flex h-6 min-w-0 flex-1 items-center justify-between gap-1 rounded-[2px] border border-input bg-background px-1.5 text-xs text-muted-foreground transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  onClick={() => backgroundInputRef.current?.click()}
                >
                  <span className="truncate">
                    {bgImageUrl
                      ? bgImageUrl.startsWith("data:")
                        ? "已选择图片"
                        : bgImageUrl.split("/").pop() || "重新选择文件"
                      : "点击选择文件"}
                  </span>
                  <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
                {bgImageUrl ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={bgDisabled}
                    aria-label="清除背景图片"
                    onClick={() => handleOptionPatch("background-image", "")}
                  >
                    <X aria-hidden="true" />
                  </Button>
                ) : null}
              </PropertyRow>

              <PropertyRow label="填充方式" disabled={bgDisabled}>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  value={bgFitMode}
                  disabled={bgDisabled}
                  aria-label="背景填充方式"
                  className="flex-1"
                  onValueChange={(value) => {
                    if (value) {
                      applyOptionUpdates({
                        background: true,
                        "background-fill-type": value,
                      })
                    }
                  }}
                >
                  <ToggleGroupItem value="stretch" className="h-6 flex-1 text-[11px]">拉伸</ToggleGroupItem>
                  <ToggleGroupItem value="tile" className="h-6 flex-1 text-[11px]">平铺</ToggleGroupItem>
                  <ToggleGroupItem value="none" className="h-6 flex-1 text-[11px]">不填充</ToggleGroupItem>
                </ToggleGroup>
              </PropertyRow>

              {bgFitMode === "stretch" ? (
                <>
                  <OptionRowShell
                    htmlFor={`kit-${layer.id}-use-nine-patch`}
                    label="是否使用点九"
                    optionKey="use-nine-patch"
                    disabled={bgDisabled}
                    switchRow
                  >
                    <Switch
                      id={`kit-${layer.id}-use-nine-patch`}
                      size="sm"
                      checked={bgUseNinePatch}
                      disabled={bgDisabled}
                      aria-label="是否使用点九"
                      onCheckedChange={(checked) =>
                        applyOptionUpdates({ background: true, "use-nine-patch": checked })
                      }
                    />
                  </OptionRowShell>
                  {bgUseNinePatch && (
                    <OptionRowShell
                      htmlFor={`kit-${layer.id}-nine-patch-top`}
                      label="点九编辑"
                      optionKey="nine-patch"
                      disabled={bgDisabled}
                    >
                      <NinePatchInputs
                        idPrefix={`kit-${layer.id}-nine-patch`}
                        label="点九编辑"
                        value={bgNinePatch}
                        disabled={bgDisabled}
                        onChange={(next) =>
                          applyOptionUpdates({
                            background: true,
                            "use-nine-patch": true,
                            "nine-patch": next,
                          })
                        }
                      />
                    </OptionRowShell>
                  )}
                </>
              ) : (
                <>
                  <PropertyRow
                    label="图片比例"
                    htmlFor={`kit-${layer.id}-bg-scale`}
                    disabled={bgDisabled}
                  >
                    <ValidatedNumberInput
                      id={`kit-${layer.id}-bg-scale`}
                      value={bgImageScale}
                      min={1}
                      max={1000}
                      step={1}
                      suffix="%"
                      disabled={bgDisabled}
                      ariaLabel="图片比例"
                      onCommit={(scale) =>
                        applyOptionUpdates({ background: true, "background-image-scale": scale })
                      }
                    />
                  </PropertyRow>
                  <OptionRowShell
                    htmlFor={`kit-${layer.id}-bg-pos-x`}
                    label="图片位置"
                    optionKey="background-image-position"
                    disabled={bgDisabled}
                    controlClassName="grid grid-cols-2 gap-1"
                  >
                    <ValidatedNumberInput
                      id={`kit-${layer.id}-bg-pos-x`}
                      value={bgImagePosX}
                      min={-10_000}
                      max={10_000}
                      prefix="X"
                      disabled={bgDisabled}
                      ariaLabel="图片位置 X"
                      onCommit={(nextX) =>
                        applyOptionUpdates({
                          background: true,
                          "background-image-position": [nextX, bgImagePosY],
                        })
                      }
                    />
                    <ValidatedNumberInput
                      id={`kit-${layer.id}-bg-pos-y`}
                      value={bgImagePosY}
                      min={-10_000}
                      max={10_000}
                      prefix="Y"
                      disabled={bgDisabled}
                      ariaLabel="图片位置 Y"
                      onCommit={(nextY) =>
                        applyOptionUpdates({
                          background: true,
                          "background-image-position": [bgImagePosX, nextY],
                        })
                      }
                    />
                  </OptionRowShell>
                </>
              )}

              <PropertyRow
                label="背景模糊"
                htmlFor={`kit-${layer.id}-bg-blur`}
                disabled={bgDisabled}
              >
                <ValidatedNumberInput
                  id={`kit-${layer.id}-bg-blur`}
                  value={bgBlur}
                  min={0}
                  max={64}
                  step={1}
                  suffix="px"
                  disabled={bgDisabled}
                  ariaLabel="背景模糊"
                  onCommit={(blur) =>
                    applyOptionUpdates({ background: true, "background-blur": blur })
                  }
                />
              </PropertyRow>
            </div>

            {backgroundExtraDefs.length > 0 && (
              <div
                className={cn(
                  "flex flex-col gap-2",
                  (disabled || bgLocked) && "pointer-events-none",
                )}
              >
                {backgroundExtraDefs.map((def) => (
                  <KitOptionRow
                    key={def.key}
                    idPrefix={`kit-${layer.id}`}
                    def={def}
                    sourceType={sourceType}
                    rawVal={resolveOptionRawValue(def, effectiveOptions)}
                    disabled={disabled || bgLocked}
                    defsByKey={defsByKey}
                    effectiveOptions={effectiveOptions}
                    privateFields={privateFields}
                    dataConditions={dataConditions}
                    onPatch={handleOptionPatch}
                  />
                ))}
              </div>
            )}
          </div>
        </InspectorSection>
      )}

      {/* 9. 组件封面 */}
      <InspectorSection
        title="组件封面"
        open={isSectionOpen("cover", false)}
        onOpenChange={(nextOpen) => setSectionOpen("cover", nextOpen)}
        locked={coverLocked}
        onToggleLock={() => toggleSectionLock("cover")}
        onReset={() => {
          const patch: Record<string, unknown> = { "cover-path": "" }
          for (const def of coverExtraDefs) patch[def.key] = def.defaultValue
          applyOptionUpdates(patch, { kit: { ...kit, thumbnail: undefined } })
        }}
      >
        <div className={cn("panel-body", coverDisabled && "pointer-events-none")}>
          <PropertyRow label="截图" tooltip={SHANHAIBI_TOOLTIPS.widgetCover} disabled={coverDisabled}>
            <div className="ml-auto flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={coverDisabled}
                className="h-6 rounded-[2px] px-2 text-xs"
                onClick={() => {
                  const saveCover = (dataUrl: string) => {
                    const current = latestLayerRef.current
                    const curKit = current.kit
                    if (!curKit) return
                    const nextLayer = applyKitOptionPatch(current, { "cover-path": dataUrl })
                    onUpdateLayer(current.id, {
                      kit: nextLayer.kit
                        ? { ...nextLayer.kit, thumbnail: dataUrl }
                        : { ...curKit, thumbnail: dataUrl },
                    })
                  }
                  const fallbackCanvasCapture = () => {
                    const canvas = document.querySelector("canvas")
                    if (!(canvas instanceof HTMLCanvasElement) || canvas.width === 0 || canvas.height === 0) return
                    try {
                      saveCover(canvas.toDataURL("image/png"))
                    } catch {
                      // 画布被跨域污染时忽略截屏
                    }
                  }
                  if (onCaptureCover) {
                    const capturedLayerId = layer.id
                    void Promise.resolve(onCaptureCover(capturedLayerId))
                      .then((captured) => {
                        if (!mountedRef.current || latestLayerRef.current.id !== capturedLayerId) return
                        if (typeof captured === "string" && captured.length > 0) {
                          saveCover(captured)
                        } else {
                          fallbackCanvasCapture()
                        }
                      })
                      .catch(() => {
                        if (mountedRef.current && latestLayerRef.current.id === capturedLayerId) {
                          fallbackCanvasCapture()
                        }
                      })
                    return
                  }
                  fallbackCanvasCapture()
                }}
              >
                截取当前画面
              </Button>
              {coverUrl ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="清除封面"
                  disabled={coverDisabled}
                  onClick={() =>
                    applyOptionUpdates(
                      { "cover-path": "" },
                      { kit: { ...kit, thumbnail: undefined } },
                    )
                  }
                >
                  <X aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          </PropertyRow>
          {coverUrl ? (
            <div className="overflow-hidden rounded-[2px] border border-border bg-muted/20 p-1">
              <img
                src={kitAssetUrl(coverUrl)}
                alt="组件封面预览"
                className="max-h-24 w-full object-contain"
              />
            </div>
          ) : null}
          {coverExtraDefs.map((def) => (
            <KitOptionRow
              key={def.key}
              idPrefix={`kit-${layer.id}`}
              def={def}
              sourceType={sourceType}
              rawVal={resolveOptionRawValue(def, effectiveOptions)}
              disabled={coverDisabled}
              defsByKey={defsByKey}
              effectiveOptions={effectiveOptions}
              privateFields={privateFields}
              dataConditions={dataConditions}
              onPatch={handleOptionPatch}
            />
          ))}
        </div>
      </InspectorSection>

      {/* 10. 3D / 二维孪生 节点树（仅当存在 pieces 时渲染） */}
      {rootPieces.length > 0 && sourceType !== "widget.map.gis2d" && (
        <InspectorSection
          title={
            sourceType === "widget.map.gis2d"
              ? `二维孪生图层 (${rootPieces.length})`
              : `3D 节点树 (${rootPieces.length})`
          }
          open={piecesOpen}
          onOpenChange={setPiecesOpen}
        >
          <div className="flex flex-col gap-2 px-2.5 py-2">
            <ScrollArea className="max-h-44 rounded-[2px] border border-border bg-card/40 [&_[data-slot=scroll-area-viewport]>div]:block! [&_[data-slot=scroll-area-viewport]>div]:w-full">
              <div className="p-1">
                {rootPieces.map((piece, idx) => (
                  <PieceTreeRow
                    key={`piece-${idx}`}
                    piece={piece}
                    path={[idx]}
                    depth={0}
                    selectedKey={selectedPiecePath.join(".")}
                    onSelectPath={setSelectedPiecePath}
                  />
                ))}
              </div>
            </ScrollArea>

            {selectedPiece && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="truncate font-medium text-foreground">
                    {kitString(selectedPiece.name, selectedPieceType || "节点属性")}
                  </span>
                  {selectedPieceType && (
                    <Badge variant="outline" className="h-4 px-1 font-mono text-[9px]">
                      {selectedPieceType}
                    </Badge>
                  )}
                </div>

                {pieceOptionState.groups.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    当前节点暂无可配置属性
                  </p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {pieceOptionState.groups.map((group) => {
                      const pieceKey = `piece::${selectedPiecePath.join(".")}::${group.tab}::${group.group}`
                      const isGroupOpen = openSections[pieceKey] ?? true
                      const pieceOpts = kitRecord(selectedPiece.options) ?? {}
                      const sceneEntry = findPieceAndPathByType(rootPieces, "scene")
                      const skyEntry = findPieceAndPathByType(rootPieces, "sky")
                      const expMode = kitString(sceneEntry?.piece.options?.["exposure-mode"], "manual")
                      const sunIntensity = kitNumber(skyEntry?.piece.options?.["sun-intensity"], 5)
                      const showE2Alert =
                        (expMode === "basic" || expMode === "histogram") &&
                        sunIntensity < 1000 &&
                        ((selectedPieceType === "scene" && group.group === "曝光") ||
                          (selectedPieceType === "sky" &&
                            (group.group === "基础设置" || group.group === "全局光照")))
                      return (
                        <Collapsible
                          key={pieceKey}
                          open={isGroupOpen}
                          onOpenChange={(nextOpen) => setSectionOpen(pieceKey, nextOpen)}
                          className="rounded-[2px] border border-border"
                        >
                          <CollapsibleTrigger asChild>
                            <button
                              type="button"
                              className="flex h-7 w-full items-center gap-1.5 bg-card px-2 text-left text-[11px] font-medium text-card-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              <SectionCaret open={isGroupOpen} />
                              <span className="truncate">{group.group}</span>
                            </button>
                          </CollapsibleTrigger>
                          <CollapsibleContent className="border-t border-border bg-background">
                            <div className={cn("panel-body", disabled && "pointer-events-none")}>
                              {showE2Alert && (
                                <Alert
                                  data-testid="e2-auto-exposure-warning"
                                  className="mb-1.5 rounded-[2px] border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-amber-200"
                                >
                                  <AlertCircle className="size-3.5 text-amber-400" aria-hidden="true" />
                                  <AlertTitle className="text-[11px] font-medium text-amber-300">
                                    自动曝光亮度过低风险
                                  </AlertTitle>
                                  <AlertDescription className="flex flex-col gap-1.5 text-[11px] leading-snug text-amber-200/90">
                                    <span>
                                      当前自动曝光下太阳光强度 ({sunIntensity}) 小于 1000 易导致画面偏暗；建议设置太阳光强度 ≈ 10000、开启影响天空并使用天空环境贴图。
                                    </span>
                                    {skyEntry && (
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="outline"
                                        disabled={disabled}
                                        className="h-6 self-start rounded-[2px] border-amber-500/40 bg-amber-500/15 px-2 text-[11px] text-amber-200 hover:bg-amber-500/25"
                                        onClick={() => {
                                          const nextLayer = applyKitPieceOptionPatch(
                                            layer,
                                            skyEntry.path,
                                            {
                                              "sun-intensity": 10000,
                                              "sun-affect-sky": true,
                                              "enviroment-texture": "sky",
                                            },
                                          )
                                          dispatchDerivedLayer(nextLayer)
                                        }}
                                      >
                                        应用推荐参数 (10000)
                                      </Button>
                                    )}
                                  </AlertDescription>
                                </Alert>
                              )}
                              {group.options.map((def) => (
                                <KitOptionRow
                                  key={def.key}
                                  idPrefix={`piece-${layer.id}-${selectedPiecePath.join("-")}`}
                                  def={def}
                                  sourceType={selectedPieceType}
                                  rawVal={resolveOptionRawValue(def, pieceOpts)}
                                  disabled={disabled}
                                  defsByKey={pieceOptionState.defsMap}
                                  effectiveOptions={pieceOpts}
                                  privateFields={privateFields}
                                  dataConditions={dataConditions}
                                  onPatch={handlePieceOptionPatch}
                                />
                              ))}
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </InspectorSection>
      )}
    </div>
  )
}
