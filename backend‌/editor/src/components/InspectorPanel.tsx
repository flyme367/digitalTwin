import { createPortal } from "react-dom"
import { ChartDataEditor } from "@/components/ChartDataEditor"
import { DataFilterConfigFields } from "@/components/inspector/DataFilterConfigFields"
import { ChartScriptFilePicker } from "@/components/inspector/ChartScriptFilePicker"
import { ExtensionDataFieldsSection } from "@/components/inspector/ExtensionDataFieldsSection"
import { ShanhaibiBoardHeaderIcon } from "@/components/BoardIcons"
import { KitDataEditor } from "@/components/KitDataEditor"
import { ControlConfigPanel } from "@/components/inspector/ControlConfigPanel"
import { KitConfigPanel } from "@/components/inspector/KitConfigPanel"
import { applyKitOptionPatch } from "@/kits/runtime"
import { MediaConfigPanel } from "@/components/inspector/MediaConfigPanel"
import { MEDIA_WIDGET_META } from "@/media/catalog"
import { StateMenuPopover } from "@/components/inspector/StateMenuPopover"
import { TextConfigPanel } from "@/components/inspector/TextConfigPanel"
import { TwinNodeInspector } from "@/components/inspector/TwinNodeInspector"
import { ObjectTargetPicker } from "@/components/inspector/ObjectTargetPicker"
import { ReadingDialog } from "@/components/modals/ReadingDialog"
import type { ReadingEdit } from "@/lib/twinMeasurements"
import { SceneViewDialog } from "@/components/modals/SceneViewDialog"
import { VIEW_ACTION, missingViewTargets, sceneViewForRule, type SceneViewEdit } from "@/lib/twinSceneViews"
import { createTargetCatalog, isObjectEffect, isVisibilityAction, resolveInteractionTarget, type TargetCatalog } from "@/lib/twinTargets"
import { InteractionBatchModal } from "@/components/modals/InteractionBatchModal"
import {
  StateManagerModal,
  type StateManagerCommitPayload,
} from "@/components/modals/StateManagerModal"
import {
  buildAutoSwitchConfigList,
  buildLayerComponentStatesCommitPatch,
  buildLayerSectionLockPatch,
  clearLayerStateOverrideKeys,
  collectConditionFieldOptions,
  extractLayerRowsForStateEval,
  getLayerActiveComponentStateId,
  getLayerComponentStates,
  getLayerStateConfigs,
  isLayerGeometryStateSynced,
  nextCopiedStateName,
  resolveBoardStateView,
  type BoardStateOverridesMap,
  type StateConfigEntry,
} from "@/lib/componentStates"
import { buildConditionContext, evaluateStateConditions } from "@/lib/data/operations"
import { controlForLayer } from "@/controls/catalog"
import {
  CONTROL_INTERACTION_SPECS,
  controlActionsForWidgetType,
  controlTriggersForWidgetType,
} from "@/controls/controlInteractions"
import { getTwinCameraManualUrl, kitComponentMeta } from "@/kits/optionSchema"
import { resolveKitStateLayer } from "@/kits/runtime"
import { collectLayerAncestors, isBoardGroupPanel } from "@/lib/layerHierarchy"
import { WHALETWIN_OFFICIAL_TUTORIAL_URL } from "@/lib/whaleTwinPresets"
import { textPresetForLayer } from "@/text/catalog"
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  Crosshair,
  Database,
  Diamond,
  Eraser,
  ExternalLink,
  FunnelPlus,
  LayoutGrid,
  Link2,
  List,
  Maximize2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  SquarePen,
  Star,
  Terminal,
  Trash2,
  Unlink2,
  Upload,
  X,
  LogIn,
  LogOut,
  Share2,
  Zap,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { FormulaVariableInput } from "@/components/inspector/FormulaVariableInput"
import { SelectionTransferStyleSection } from "@/components/inspector/SelectionTransferStyleSection"
import { Input } from "@/components/ui/input"
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Slider } from "@/components/ui/slider"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

const MAX_EXTENSION_FILE_PROP_BYTES = 2 * 1024 * 1024

function dispatchLuaExtensionEvent(name: string, detail: Record<string, unknown>) {
  if (typeof window === "undefined") return
  window.dispatchEvent(new CustomEvent(name, { detail }))
}

function ExtensionFilePropInput({
  value,
  accept,
  placeholder,
  disabled,
  ariaLabel,
  onChange,
}: {
  value: string
  accept?: string
  placeholder: string
  disabled: boolean
  ariaLabel: string
  onChange: (nextValue: string) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [sizeError, setSizeError] = useState("")
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <div className="flex min-w-0 items-center gap-1">
        <Input
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={ariaLabel}
          className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
          onChange={(e) => {
            if (sizeError) setSizeError("")
            onChange(e.target.value)
          }}
        />
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ""
            if (!file) return
            if (file.size > MAX_EXTENSION_FILE_PROP_BYTES) {
              setSizeError("文件超过 2MB 上限")
              return
            }
            setSizeError("")
            const reader = new FileReader()
            reader.onload = () => {
              if (typeof reader.result === "string") {
                onChange(reader.result)
              }
            }
            reader.readAsDataURL(file)
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          disabled={disabled}
          title="选择本地文件"
          aria-label={`选择文件 ${ariaLabel}`}
          className="size-6 shrink-0 rounded-[2px]"
          onClick={() => inputRef.current?.click()}
        >
          <Upload className="size-3" aria-hidden="true" />
        </Button>
        {value ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            title="清除文件"
            aria-label={`清除文件 ${ariaLabel}`}
            className="size-6 shrink-0 rounded-[2px]"
            onClick={() => {
              if (sizeError) setSizeError("")
              onChange("")
            }}
          >
            <X className="size-3" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      {sizeError ? (
        <span role="alert" className="text-[10px] text-destructive">
          {sizeError}
        </span>
      ) : null}
    </div>
  )
}

function resolveInspectorDraftNumber(
  raw: string,
  cur: { value: number; fallback?: number; min?: number; max?: number; integer?: boolean },
): number | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return cur.fallback !== undefined && !Object.is(cur.fallback, cur.value) ? cur.fallback : null
  }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return null
  let next = cur.integer ? Math.trunc(parsed) : parsed
  if (cur.min !== undefined) next = Math.max(cur.min, next)
  if (cur.max !== undefined) next = Math.min(cur.max, next)
  const normalized = next === 0 ? 0 : next
  return Object.is(normalized, cur.value) ? null : normalized
}

function InspectorDraftNumberInput({
  value,
  fallback,
  min,
  max,
  step = "any",
  integer = false,
  disabled,
  ariaLabel,
  placeholder,
  className,
  onCommit,
}: {
  value: number
  fallback?: number
  min?: number
  max?: number
  step?: string | number
  integer?: boolean
  disabled?: boolean
  ariaLabel?: string
  placeholder?: string
  className?: string
  onCommit: (next: number) => void
}) {
  const safeValue = Number.isFinite(value) ? value : (fallback ?? 0)
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const latestRef = useRef({ value: safeValue, fallback, min, max, integer, onCommit })
  const committedRef = useRef(false)

  useEffect(() => {
    latestRef.current = { value: safeValue, fallback, min, max, integer, onCommit }
  })

  const commit = () => {
    if (committedRef.current) return
    const pending = draftRef.current
    if (pending === null) return
    committedRef.current = true
    draftRef.current = null
    setDraft(null)
    const next = resolveInspectorDraftNumber(pending, latestRef.current)
    if (next !== null) latestRef.current.onCommit(next)
  }

  useEffect(() => {
    return () => {
      if (!committedRef.current && draftRef.current !== null) {
        const pending = draftRef.current
        draftRef.current = null
        const next = resolveInspectorDraftNumber(pending, latestRef.current)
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
      disabled={disabled}
      aria-label={ariaLabel}
      placeholder={placeholder}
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
        if (integer && !Number.isInteger(parsed)) return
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
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  boardHeight,
  boardHeightPx,
  boardPixelsPerUnit,
  boardWidth,
  boardWidthPx,
} from "@/lib/boardGeometry"
import { defaultBoardLayerSize, defaultLayerPresetName } from "@/lib/presetDefaults"
import {
  DEFAULT_BOARD_SETTINGS,
  DEFAULT_EDITOR_STATES,
  colorHex,
  hexToRgb,
  isWhaleTwinLayer,
  type BoardBackgroundFillMode,
  type BoardCarouselAnimation,
  type BoardDataSource,
  type BoardDisplayMode,
  type BoardLayoutMode,
  type BoardSettings,
  type DevScriptEntry,
  type EditableLayer,
  type EditableScene,
  type EditorStateItem,
  type EditorStateMode,
  type InspectorTab,
  type InteractionDataCondition,
  type InteractionExecutionOrder,
  type InteractionRule,
  type InteractionSettingField,
  type InteractionTextField,
  type TwinSelectedTarget,
  type WidgetConfig,
  type WidgetTextAlign,
} from "@/lib/editorTypes"
import { OFFICIAL_3D_SUBCOMPONENT_COUNT } from "@/lib/twin3dCatalog"
import {
  createDefaultTwinSceneSettings,
  type DevScriptHook,
  type TwinCameraDef,
  type TwinDataBinding,
  type TwinDataBindingMode,
  type TwinExtensionScript,
  type TwinInteractionRule,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import {
  CESIUM_CAMERA_MAIN_GUARD_WARNING,
  DEFAULT_LUA54_EXTENSION_TEMPLATE,
  OFFICIAL_LUA54_SCRIPT_TEMPLATES,
  applyTwinExtensionHook,
  detectCesiumCameraApiCall,
  extractExtensionCustomPropertyDefs,
  extractScriptOriginSuggestion,
  insertLuaSnippetSmart,
  isSceneMainCameraCesium,
  normalizeBoundFieldList,
  parseTwinExtensionHook,
  parseTwinExtensionSettingsJson,
  stripTwinExtensionHookPragma,
  validateExtensionScriptSyntax,
} from "@/lib/cesiumCompatBridge"
import type { BoundFieldRef } from "@/lib/shanhaibiScriptRuntime"
import { applyOptionPropertyValue } from "@/lib/optionRoleRuntime"
import { validateLua54SyntaxAsync } from "@/lib/luaScriptHost"

const LuaCodeMirrorEditor = lazy(() =>
  import("@/components/inspector/LuaCodeMirrorEditor").then((m) => ({
    default: m.LuaCodeMirrorEditor,
  })),
)
const ScriptCodeEditorModal = lazy(() =>
  import("@/components/modals/ScriptCodeEditorModal").then((m) => ({
    default: m.ScriptCodeEditorModal,
  })),
)
const WhaleMap2dInspectorSection = lazy(() =>
  import("@/components/inspector/WhaleMap2dInspectorSection").then((m) => ({
    default: m.WhaleMap2dInspectorSection,
  })),
)
const Map2dDataTab = lazy(() =>
  import("@/components/inspector/whaleMap2d/Map2dDataTab").then((m) => ({
    default: m.Map2dDataTab,
  })),
)
import {
  normalizeChineseCommaString,
  resolveBindingSourceTables,
  validateTwinPlottingE8,
  type TwinE8Diagnostic,
} from "@/lib/twinDataBinding"
import { formatPlottingTsv, getKitPieceType } from "@/lib/twinPlottingAuthoring"
import {
  MAP3D_COLOR_RAMPS,
  collectMap3dElementUids,
  computeMap3dNodeWorldBounds,
  countMap3dDescendantMeshes,
  evaluateMap3dNameDataControl,
  findMap3dRootForNode,
  isMap3dAnyNode,
  isMap3dMeshNode,
  isMap3dRootNode,
  isMap3dSubGroupNode,
  isMap3dSubNode,
  type Map3dColorRampPreset,
} from "@/lib/twinMap3dAuthoring"
import { ModelByNameDataControlCard } from "@/components/model"
import {
  isLibraryModelPieceNode,
  isModelPathNode,
} from "@/lib/twinModelAuthoring"
import { isFrustumTriggerAllowedForNode } from "@/lib/twinSurfaceAuthoring"
import {
  isAnimationsFolderNode,
  isFunctionalAreasFolderNode,
  isLightsFolderNode,
  isParticlesFolderNode,
  isPhysicsConstraintNode,
} from "@/lib/twinFxSceneAuthoring"
import {
  resetModelNodeSectionDefaults,
  resolveNodeModelRoleDefinition,
} from "@/lib/twinModelRoleRegistry"
import {
  interactionTextFields, interactionUrl, PLAYABLE_LAYER_ACTIONS, POINTER_INTERACTION_TRIGGERS,
  MEDIA_INTERACTION_ACTIONS, isMediaInteractionAction, MEDIA_ACTION_LABELS,
  parseWidgetCustomMediaCommand,
  mediaCodeSnippets, parseCameraActionTarget, parseFocusObjectActionTarget,
  isTwin3dFxAction, parseTwin3dFxActionTarget,
} from "@/lib/layerInteractions"
import { applyStateAwareLayerPatch, resolveStateLayer } from "@/lib/dataEngine"
import type { EngineTelemetry } from "@/lib/twinRenderer"
import {
  IMAGE_UPLOAD_ACCEPT,
  MEDIA_UPLOAD_ACCEPT,
  formatBytes,
  isVideoFile,
  uploadImageAsDataUrl,
  uploadImageAsObjectUrl,
} from "@/lib/imageUpload"
import type { Vector } from "@/lib/projects"
import { cn } from "@/lib/utils"
import {
  ChartConfigPanel,
  SubGroup,
} from "@/components/inspector/ChartConfigPanel"
import { OutlineMapInspector } from "@/components/inspector/whaleMap2d/OutlineMapInspector"
import type { WhaleMap2dPlotTool } from "@/components/WhaleMap2dEditHud"
import {
  CHINA_ADMIN_TOTAL_NODE_COUNT,
  computeLayerTreeChildCount,
  isOutlineMapPreset,
  isWhaleMap2dTilePreset,
  readWhaleMap2dConfig,
  resolveWhaleMap2dTargetMeta,
  writeWhaleMap2dConfigPatch,
  type Map2dSelectedTarget,
} from "@/lib/whaleMap2dRuntime"
import { getChartKitInfo } from "@/components/inspector/chartKitMeta"
import {
  behaviorFilesApi,
  type DataColumnSchema,
  type DataColumnType,
  type DataConditionDef,
  type DataConnectorType,
  type DataSourceDef,
  type ProjectParamItem,
  type ProjectSettings,
} from "@/lib/api"
import { CONNECTOR_CATALOG, getConnectorMeta } from "@/lib/dataEngine"
import {
  ColorPickerRow,
  DEFAULT_BOARD_BACKGROUND,
  HelpTip,
  InspectorSection,
  InspectorStateSectionProvider,
  MAX_COORDINATE,
  MIN_POSITIVE_F32,
  PropertyRow,
  SHANHAIBI_TOOLTIPS,
  ValidatedNumberInput,
  type PropertyQuickAction,
} from "@/components/inspector/primitives"
import {
  DynamicDataFieldsSection,
  collectAllDataSourceFields,
} from "@/components/inspector/DynamicDataFieldsSection"
import {
  OptionRoleProvider,
  buildPropertyDataSourceDef,
} from "@/components/inspector/OptionRoleMenu"
import type {
  BoardFluidAlignX,
  BoardFluidAlignY,
  BoardFluidDirection,
  BoardFluidGapMode,
  LayerFieldMapping,
  OptionRoleMetaMap,
} from "@/lib/editorTypes"
import {
  BoardLayoutModeProvider,
  SHANHAIBI_RESPONSIVE_X_OPTIONS,
  SHANHAIBI_RESPONSIVE_Y_OPTIONS,
  normalizeResponsiveX,
  normalizeResponsiveY,
  resolveLayerParentLayoutMode,
  useIsInsideFluidContainer,
} from "@/lib/boardResponsiveLayout"

const MIN_BOARD_DIMENSION = 1
const MAX_BOARD_DIMENSION = 16_384

type AxisSpec = {
  index: 0 | 1 | 2
  label: string
  min: number
  max: number
  minUnit: number
  maxUnit: number
  suffix: string
  integer?: boolean
  toDisplay: (unit: number) => number
  fromDisplay: (display: number) => number
}

const SCENE_POSITION_AXES: AxisSpec[] = [
  {
    index: 0,
    label: "X",
    min: -MAX_COORDINATE,
    max: MAX_COORDINATE,
    minUnit: -MAX_COORDINATE,
    maxUnit: MAX_COORDINATE,
    suffix: "m",
    toDisplay: (u) => u,
    fromDisplay: (d) => d,
  },
  {
    index: 1,
    label: "Y",
    min: -MAX_COORDINATE,
    max: MAX_COORDINATE,
    minUnit: -MAX_COORDINATE,
    maxUnit: MAX_COORDINATE,
    suffix: "m",
    toDisplay: (u) => u,
    fromDisplay: (d) => d,
  },
  {
    index: 2,
    label: "Z",
    min: -MAX_COORDINATE,
    max: MAX_COORDINATE,
    minUnit: -MAX_COORDINATE,
    maxUnit: MAX_COORDINATE,
    suffix: "m",
    toDisplay: (u) => u,
    fromDisplay: (d) => d,
  },
]

const SCENE_SIZE_AXES: AxisSpec[] = [
  {
    index: 0,
    label: "宽",
    min: MIN_POSITIVE_F32,
    max: MAX_COORDINATE,
    minUnit: MIN_POSITIVE_F32,
    maxUnit: MAX_COORDINATE,
    suffix: "m",
    toDisplay: (u) => u,
    fromDisplay: (d) => d,
  },
  {
    index: 1,
    label: "高",
    min: MIN_POSITIVE_F32,
    max: MAX_COORDINATE,
    minUnit: MIN_POSITIVE_F32,
    maxUnit: MAX_COORDINATE,
    suffix: "m",
    toDisplay: (u) => u,
    fromDisplay: (d) => d,
  },
  {
    index: 2,
    label: "深",
    min: MIN_POSITIVE_F32,
    max: MAX_COORDINATE,
    minUnit: MIN_POSITIVE_F32,
    maxUnit: MAX_COORDINATE,
    suffix: "m",
    toDisplay: (u) => u,
    fromDisplay: (d) => d,
  },
]

const BOARD_POSITION_AXES: AxisSpec[] = [
  {
    index: 0,
    label: "X",
    min: -boardWidthPx / 2,
    max: boardWidthPx / 2,
    minUnit: -boardWidth / 2,
    maxUnit: boardWidth / 2,
    suffix: "px",
    integer: true,
    toDisplay: (u) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d) =>
      Math.max(-boardWidth / 2, Math.min(boardWidth / 2, d / boardPixelsPerUnit)),
  },
  {
    index: 2,
    label: "Y",
    min: -boardHeightPx / 2,
    max: boardHeightPx / 2,
    minUnit: -boardHeight / 2,
    maxUnit: boardHeight / 2,
    suffix: "px",
    integer: true,
    toDisplay: (u) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d) =>
      Math.max(
        -boardHeight / 2,
        Math.min(boardHeight / 2, d / boardPixelsPerUnit)
      ),
  },
]

const BOARD_SIZE_AXES: AxisSpec[] = [
  {
    index: 0,
    label: "宽",
    min: 1,
    max: boardWidthPx,
    minUnit: MIN_POSITIVE_F32,
    maxUnit: boardWidth,
    suffix: "px",
    integer: true,
    toDisplay: (u) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d) =>
      Math.max(MIN_POSITIVE_F32, Math.min(boardWidth, d / boardPixelsPerUnit)),
  },
  {
    index: 2,
    label: "高",
    min: 1,
    max: boardHeightPx,
    minUnit: MIN_POSITIVE_F32,
    maxUnit: boardHeight,
    suffix: "px",
    integer: true,
    toDisplay: (u) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d) =>
      Math.max(MIN_POSITIVE_F32, Math.min(boardHeight, d / boardPixelsPerUnit)),
  },
]

const INSPECTOR_TABS: { value: InspectorTab; label: string }[] = [
  { value: "style", label: "样式" },
  { value: "interaction", label: "交互" },
  { value: "data", label: "数据" },
  { value: "code", label: "代码" },
]

const DISPLAY_MODE_OPTIONS: { value: BoardDisplayMode; label: string }[] = [
  { value: "contain", label: "等比缩放（长边填充，短边留空）" },
  { value: "cover", label: "等比缩放（短边填充，长边滚动）" },
  { value: "responsive", label: "响应式自适应" },
  { value: "original", label: "原始尺寸" },
  { value: "stretch", label: "拉伸填充" },
]

const CAROUSEL_ANIMATION_OPTIONS: {
  value: BoardCarouselAnimation
  label: string
}[] = [
  { value: "none", label: "无动画" },
  { value: "fade", label: "淡入淡出" },
  { value: "slide-x", label: "水平平移" },
  { value: "slide-y", label: "垂直平移" },
]

const BOARD_TRIGGER_OPTIONS = [
  { value: "data-condition", label: "满足数据条件时" },
  { value: "board-enter", label: "全屏播放/切到当前看板时" },
  { value: "custom-event", label: "接收到二次开发中的事件" },
] as const

const LAYER_TRIGGER_OPTIONS = [
  { value: "data-condition", label: "满足数据条件时" },
  { value: "element-click", label: "点击元素" },
  { value: "click", label: "点击组件时" },
  { value: "dblclick", label: "双击组件时" },
  { value: "mouseenter", label: "鼠标移入时" },
  { value: "mouseleave", label: "鼠标移出时" },
  { value: "componentEnter", label: "入场" },
  { value: "componentLeave", label: "离场" },
  { value: "custom-event", label: "接收到二次开发中的事件" },
] as const

/** 山海鲸 v4.7.14 图表组件交互触发选项（精确 7 项） */
export const CHART_LAYER_TRIGGER_OPTIONS = [
  { value: "click", label: "点击" },
  { value: "mouseenter", label: "鼠标移入时" },
  { value: "mouseleave", label: "鼠标移出时" },
  { value: "componentEnter", label: "入场" },
  { value: "componentLeave", label: "离场" },
  { value: "element-click", label: "点击元素" },
  { value: "custom-event", label: "接收到二次开发中的事件" },
] as const

/** 山海鲸 v4.7.14 图表组件交互动作白名单（5 分组共 15 项） */
export const CHART_INTERACTION_ACTION_VALUES = [
  "switch-state",
  "update-setting",
  "control-popup",
  "widget-custom",
  "refresh-data",
  "fullscreen-control",
  "update-param",
  "guest-logout",
  "payload-write",
  "navigate-board",
  "open-url",
  "emit-event",
  "trigger-dev-event",
  "run-script",
  "noop",
] as const

const CHART_INTERACTION_ACTION_SET = new Set<string>(CHART_INTERACTION_ACTION_VALUES)

export const MAP_2D_LAYER_TRIGGER_OPTIONS = [
  { value: "click", label: "点击" },
  { value: "mouseenter", label: "鼠标移入时" },
  { value: "mouseleave", label: "鼠标移出时" },
  { value: "componentEnter", label: "入场" },
  { value: "componentLeave", label: "离场" },
  { value: "mapRegionSelect", label: "选中区域" },
  { value: "mapRegionUnselect", label: "取消选中区域" },
  { value: "mapMarkerClick", label: "点击标记" },
  { value: "mapFlylineClick", label: "点击飞线" },
  { value: "mapAreaClick", label: "点击地图区域时" },
  { value: "mapDrillDown", label: "地图下钻" },
  { value: "mapDrillUp", label: "返回上一级" },
  { value: "mapLevelChange", label: "层级切换" },
  { value: "data-condition", label: "满足数据条件时" },
  { value: "custom-event", label: "接收到二次开发中的事件" },
] as const

export const TWIN_3D_BASE_TRIGGERS = [
  { value: "objectClick", label: "点击" },
  { value: "objectSelect", label: "选中时" },
  { value: "objectDeselect", label: "取消选中时" },
  { value: "objectHoverEnter", label: "鼠标移入时" },
  { value: "objectHoverLeave", label: "鼠标移出时" },
  { value: "distanceNear", label: "距离检测对象靠近时" },
  { value: "distanceFar", label: "距离检测对象远离时" },
  { value: "custom-event", label: "接收到二次开发中的事件" },
] as const

export const TWIN_3D_MARKER_TRIGGERS = [
  { value: "markerClick", label: "点击标记点" },
  { value: "markerSelect", label: "选中标记点" },
  { value: "markerDeselect", label: "取消选中标记点" },
] as const

export const TWIN_3D_PRIMITIVE_TRIGGERS = [
  { value: "frustumEnter", label: "当前物体进入相机可视范围" },
  { value: "frustumExit", label: "当前物体离开相机可视范围" },
] as const

export const TWIN_3D_CAMERA_TRIGGERS = [
  { value: "cameraFocusNearVertical", label: "垂直方向靠近焦点时" },
  { value: "cameraFocusFarVertical", label: "垂直方向远离焦点时" },
  { value: "custom-event", label: "接收到二次开发中的事件" },
] as const

export const TWIN_3D_ACTION_ITEMS = [
  { value: "switch-camera", label: "切换相机" },
  { value: "camera-preset-flyto", label: "视角变换动画" },
  { value: "focus-object-view", label: "切换到物体视角" },
  { value: "select-node", label: "选中物体" },
  { value: "unselect-node", label: "取消选中物体" },
  { value: "set-node-opacity", label: "修改物体透明度" },
  { value: "highlight-node", label: "高亮物体" },
  { value: "select-marker", label: "选中标记" },
  { value: "deselect-marker", label: "取消选中标记" },
  { value: "switch-marker-view", label: "切换到标记视角" },
  { value: "shallow-water-start", label: "开始模拟" },
  { value: "shallow-water-pause", label: "暂停模拟" },
  { value: "shallow-water-reset", label: "重置模拟" },
  { value: "shallow-water-capture-gis", label: "截取 GIS 深度" },
  { value: "animation-play", label: "播放动画" },
  { value: "animation-go-frame", label: "跳转帧数" },
  { value: "enable-layer-animation", label: "开启分层动画" },
  { value: "disable-layer-animation", label: "关闭分层动画" },
  { value: "recover-layer-animation", label: "分层复原" },
  { value: "enable-boom-animation", label: "开启爆炸动画" },
  { value: "disable-boom-animation", label: "关闭爆炸动画" },
  { value: "reset-particle", label: "重置粒子动画" },
  { value: "reset-physics", label: "重置物理模拟" },
] as const

export const TWIN_3D_FX_TRIGGERS = {
  pathAnimation: [
    { value: "animationState", label: "动画状态为" },
    { value: "pathAnimationEnd", label: "动画结束" },
  ],
  layerAnimation: [
    { value: "layerAnimationSelect", label: "选中分层动画" },
    { value: "layerAnimationEnable", label: "分层动画开启" },
    { value: "layerAnimationDisable", label: "分层动画关闭" },
    { value: "layerAnimationFloorSelect", label: "选中分层时" },
  ],
  explodeAnimation: [
    { value: "boomAnimationEnable", label: "爆炸动画开启" },
    { value: "boomAnimationDisable", label: "爆炸动画关闭" },
  ],
  carouselAnimation: [{ value: "carouselAnimationEnd", label: "轮播动画结束" }],
} as const

export const DEV_SCRIPT_HOOK_OPTIONS: { value: DevScriptHook; label: string }[] = [
  { value: "mounted", label: "挂载时 (mounted)" },
  { value: "ready", label: "就绪时 (ready)" },
  { value: "update", label: "更新时 (update)" },
  { value: "destroy", label: "销毁时 (destroy)" },
  { value: "dataChange", label: "数据变化时 (dataChange)" },
  { value: "click", label: "点击时 (click)" },
  { value: "custom", label: "自定义事件 (custom)" },
]

export { isFrustumTriggerAllowedForNode }

export function resolveTwinFrustumCheckChecked(
  node?: (Pick<TwinSceneNode, "frustumCheck"> & { props?: Record<string, unknown> }) | null,
): boolean {
  return node?.frustumCheck === true || node?.props?.["camera-frustum-check"] === true
}

export function getTwin3dTriggerOptions(
  activeTwinNode?: TwinSceneNode | null,
  allNodes?: readonly TwinSceneNode[],
  selectedTwinTarget?: TwinSelectedTarget | null,
  cameras?: readonly TwinCameraDef[],
): { value: string; label: string }[] {
  if (selectedTwinTarget?.kind === "camera") {
    const cam = cameras?.find((c) => c.id === selectedTwinTarget.id)
    if (cam?.kind === "follow" || cam?.kind === "thirdPerson") {
      return [{ value: "custom-event", label: "接收到二次开发中的事件" }]
    }
    return [...TWIN_3D_CAMERA_TRIGGERS]
  }
  if (selectedTwinTarget?.kind === "scene") {
    return [
      { value: "objectClick", label: "点击" },
      { value: "objectHoverEnter", label: "鼠标移入时" },
      { value: "objectHoverLeave", label: "鼠标移出时" },
      { value: "light3dMode", label: "是否使用轻3D" },
      { value: "custom-event", label: "接收到二次开发中的事件" },
    ]
  }
  if (selectedTwinTarget?.kind === "sky" || selectedTwinTarget?.kind === "material") {
    return [
      { value: "objectClick", label: "点击" },
      { value: "objectHoverEnter", label: "鼠标移入时" },
      { value: "objectHoverLeave", label: "鼠标移出时" },
      { value: "custom-event", label: "接收到二次开发中的事件" },
    ]
  }
  if (
    activeTwinNode &&
    (activeTwinNode.props?.isBuiltinGroup === true ||
      typeof activeTwinNode.props?.folderRole === "string" ||
      activeTwinNode.props?.kitPieceType === "piece-group" ||
      activeTwinNode.props?.kitPieceType === "pbr-material-proxy" ||
      activeTwinNode.props?.kitPieceType === "terrain-material-layer" ||
      activeTwinNode.props?.kitPieceType === "model-manager-v2" ||
      activeTwinNode.props?.kitPieceType === "model-path" ||
      activeTwinNode.props?.kitPieceType === "tree-manager" ||
      activeTwinNode.props?.kitPieceType === "vegetation-group" ||
      activeTwinNode.kind === "vegetationBrush" ||
      activeTwinNode.kind === "particleSystem" ||
      isPhysicsConstraintNode(activeTwinNode))
  ) {
    return [
      { value: "objectClick", label: "点击" },
      { value: "objectHoverEnter", label: "鼠标移入时" },
      { value: "objectHoverLeave", label: "鼠标移出时" },
      { value: "custom-event", label: "接收到二次开发中的事件" },
    ]
  }
  // Exact live ShanHaiBi v4.7.14 trigger lists for FX animations
  if (activeTwinNode?.kind === "pathAnimation" || activeTwinNode?.props?.kitPieceType === "animation") {
    return [
      { value: "objectClick", label: "点击" },
      { value: "objectHoverEnter", label: "鼠标移入时" },
      { value: "objectHoverLeave", label: "鼠标移出时" },
      ...TWIN_3D_FX_TRIGGERS.pathAnimation,
      { value: "custom-event", label: "接收到二次开发中的事件" },
    ]
  }
  if (activeTwinNode?.kind === "layerAnimation") {
    return [
      ...TWIN_3D_FX_TRIGGERS.layerAnimation,
      { value: "custom-event", label: "接收到二次开发中的事件" },
    ]
  }
  if (activeTwinNode?.kind === "explodeAnimation") {
    return [
      { value: "objectClick", label: "点击" },
      { value: "objectHoverEnter", label: "鼠标移入时" },
      { value: "objectHoverLeave", label: "鼠标移出时" },
      ...TWIN_3D_FX_TRIGGERS.explodeAnimation,
      { value: "custom-event", label: "接收到二次开发中的事件" },
    ]
  }
  if (activeTwinNode?.kind === "carouselAnimation") {
    return [
      ...TWIN_3D_FX_TRIGGERS.carouselAnimation,
      { value: "custom-event", label: "接收到二次开发中的事件" },
    ]
  }
  const distanceCheckActive =
    !activeTwinNode ||
    Boolean(
      activeTwinNode.distanceCheck?.enabled ||
        activeTwinNode.props?.["camera-distance-check"] === true,
    )
  const opts: { value: string; label: string }[] = TWIN_3D_BASE_TRIGGERS.filter((item) => {
    if (item.value === "distanceNear" || item.value === "distanceFar") {
      return distanceCheckActive
    }
    return true
  })
  const includeMarker =
    activeTwinNode?.kind === "marker" ||
    (!activeTwinNode && Boolean(allNodes?.some((n) => n.kind === "marker"))) ||
    !activeTwinNode
  if (includeMarker) {
    opts.push(...TWIN_3D_MARKER_TRIGGERS)
  }
  if (activeTwinNode?.kind === "marker") {
    opts.push(
      { value: "markerHover", label: "鼠标移入标记" },
      { value: "markerUnhover", label: "鼠标移出标记" },
      { value: "carouselEnd", label: "轮播结束" },
    )
  } else if (
    activeTwinNode?.kind === "flyline" ||
    activeTwinNode?.kind === "fence" ||
    activeTwinNode?.kind === "pipeline" ||
    activeTwinNode?.kind === "streamer" ||
    activeTwinNode?.kind === "polygon"
  ) {
    opts.push(
      { value: "markerClick", label: "点击标绘项" },
      { value: "markerSelect", label: "选中标绘项" },
      { value: "markerDeselect", label: "取消选中标绘项" },
      { value: "markerHover", label: "鼠标移入标绘项" },
    )
  }
  if (isFrustumTriggerAllowedForNode(activeTwinNode)) {
    opts.push(...TWIN_3D_PRIMITIVE_TRIGGERS)
  }
  if (activeTwinNode?.kind === "shallowWater") {
    opts.push({ value: "shallowWaterUpdate", label: "浅水模拟更新" })
  }
  if (!activeTwinNode) {
    opts.push(
      ...TWIN_3D_FX_TRIGGERS.pathAnimation,
      ...TWIN_3D_FX_TRIGGERS.layerAnimation,
      ...TWIN_3D_FX_TRIGGERS.explodeAnimation,
      ...TWIN_3D_FX_TRIGGERS.carouselAnimation,
    )
  }
  return opts
}

/** 山海鲸 v4.7.14 媒体图层精确触发事件（按 kind 1:1 匹配实机）。 */
function mediaTriggerOptionsFor(layer: EditableLayer): { value: string; label: string }[] {
  const kind = layer.media?.kind
  const opts: { value: string; label: string }[] = []
  if (kind === "audio") {
    opts.push({ value: "audioNodeReached", label: "到达节点时" })
  }
  opts.push(
    { value: "click", label: "点击" },
    { value: "mouseenter", label: "鼠标移入时" },
    { value: "mouseleave", label: "鼠标移出时" },
    { value: "componentEnter", label: "入场" },
    { value: "componentLeave", label: "离场" },
  )
  if (kind === "image") {
    opts.push(
      { value: "select", label: "选中" },
      { value: "unselect", label: "取消选中" },
    )
  } else if (kind === "video" || kind === "audio") {
    opts.push({ value: "videoEnded", label: "视频播放完" })
  } else if (kind === "carousel") {
    opts.push(
      { value: "carouselImageClick", label: "图片点击" },
      { value: "carouselImageShow", label: "图片显示时" },
    )
  }
  opts.push({ value: "custom-event", label: "接收到二次开发中的事件" })
  return opts
}

/** 山海鲸 v4.7.14 媒体 `组件自定义` 动作列表（按 kind 1:1 匹配实机）。 */
function mediaActionsFor(kind: string | undefined): { value: string; label: string }[] {
  if (kind === "video") {
    return [
      { value: "seekTimeMedia", label: "改变当前播放时刻" },
      { value: "pauseMedia", label: "暂停播放" },
      { value: "playMedia", label: "开始播放" },
      { value: "stopMedia", label: "停止播放" },
    ]
  }
  if (kind === "audio") {
    return [
      { value: "seekTimeMedia", label: "改变当前播放时刻" },
      { value: "pauseMedia", label: "暂停播放" },
      { value: "playMedia", label: "开启播放" },
      { value: "stopMedia", label: "停止播放" },
    ]
  }
  if (kind === "carousel") {
    return [{ value: "switchCarouselImage", label: "切换轮播图片" }]
  }
  return []
}

const CONDITION_OPERATOR_OPTIONS: {
  value: InteractionDataCondition["operator"]
  label: string
}[] = [
  { value: "eq", label: "==" },
  { value: "neq", label: "!=" },
  { value: "gt", label: ">" },
  { value: "gte", label: ">=" },
  { value: "lt", label: "<" },
  { value: "lte", label: "<=" },
  { value: "contains", label: "包含" },
]

const INTERACTION_ACTION_GROUPS = [
  {
    groupLabel: "组件控制",
    items: [
      { value: "switch-state", label: "切换状态" },
      { value: "update-setting", label: "修改设置" },
      { value: "show-layer", label: "显示组件" },
      { value: "hide-layer", label: "隐藏组件" },
      { value: "toggle-layer", label: "切换组件显示" },
      { value: "control-popup", label: "控制弹窗" },
      { value: "widget-custom", label: "组件自定义" },
      { value: "control-carousel", label: "控制轮播" },
    ],
  },
  {
    groupLabel: "三维控制",
    items: [...TWIN_3D_ACTION_ITEMS],
  },
  {
    groupLabel: "项目控制",
    items: [
      { value: "refresh-data", label: "刷新数据" },
      { value: "fullscreen-control", label: "全屏播放控制" },
      { value: "update-param", label: "修改项目参数" },
      { value: "guest-logout", label: "访客退出登录" },
      { value: "payload-write", label: "Payload写入内置数据源" },
      { value: "clear-payload", label: "清空内置数据源" },
    ],
  },
  {
    groupLabel: "导航跳转",
    items: [
      { value: "navigate-board", label: "子看板跳转" },
      { value: "open-url", label: "打开链接" },
    ],
  },
  {
    groupLabel: "事件与开发",
    items: [
      { value: "emit-event", label: "传递事件" },
      { value: "trigger-dev-event", label: "触发二次开发中的事件" },
      { value: "run-script", label: "执行脚本" },
    ],
  },
  {
    groupLabel: "高级/其他",
    items: [{ value: "noop", label: "空动作" }],
  },
] as const

export const TRIGGER_LABEL_MAP: Record<string, string> = {
  ...Object.fromEntries(
    Object.values(CONTROL_INTERACTION_SPECS).flatMap((spec) =>
      spec.triggers.map((t) => [t.value, t.label]),
    ),
  ),
  "data-condition": "满足数据条件时",
  "board-enter": "全屏播放/切到当前看板时",
  "custom-event": "接收到二次开发中的事件",
  "element-click": "点击元素",
  click: "点击组件时",
  dblclick: "双击组件时",
  mouseenter: "鼠标移入时",
  mouseleave: "鼠标移出时",
  componentEnter: "入场",
  componentLeave: "离场",
  appear: "入场",
  disappear: "离场",
  select: "选中",
  unselect: "取消选中",
  custom: "接收到二次开发中的事件",
  resetTrigger: "重置时",
  ClickRowV2Trigger: "点击行时",
  videoEnded: "视频播放完",
  carouselImageClick: "图片点击",
  carouselImageShow: "图片显示时",
  audioNodeReached: "到达节点时",
  mediaPlay: "开始播放时",
  mediaPause: "暂停播放时",
  mediaEnded: "播放结束时",
  pageChange: "翻页/切换时",
  componentSelected: "被选中时",
  componentUnselected: "取消选中时",
  objectClick: "点击",
  objectSelect: "选中时",
  objectDeselect: "取消选中时",
  objectHoverEnter: "鼠标移入时",
  objectHoverLeave: "鼠标移出时",
  light3dMode: "是否使用轻3D",
  sceneReady: "场景加载完成",
  markerClick: "点击标记点",
  markerSelect: "选中标记点",
  markerDeselect: "取消选中标记点",
  distanceNear: "距离检测对象靠近时",
  distanceFar: "距离检测对象远离时",
  frustumEnter: "当前物体进入相机可视范围",
  frustumExit: "当前物体离开相机可视范围",
  shallowWaterUpdate: "浅水模拟更新",
  cameraFocusNearVertical: "垂直方向靠近焦点时",
  cameraFocusFarVertical: "垂直方向远离焦点时",
  animationStart: "开始播放",
  pathAnimationEnd: "动画结束",
  layerAnimationEnable: "分层动画开启",
  layerAnimationDisable: "分层动画关闭",
  layerAnimationInStart: "选中分层动画开始",
  layerAnimationInEnd: "选中分层动画结束",
  layerAnimationOutStart: "取消选中分层动画开始",
  layerAnimationOutEnd: "取消选中分层动画结束",
  boomAnimationEnable: "爆炸动画开启",
  boomAnimationDisable: "爆炸动画关闭",
  carouselAnimationEnd: "轮播动画结束",
  mapRegionSelect: "选中区域",
  mapRegionUnselect: "取消选中区域",
  mapMarkerClick: "点击标记",
  mapFlylineClick: "点击飞线",
  mapAreaClick: "点击地图区域时",
  mapDrillDown: "地图下钻",
  mapDrillUp: "返回上一级",
  mapLevelChange: "层级切换",
}

const ACTION_LABEL_MAP: Record<string, string> = {
  ...Object.fromEntries(
    Object.values(CONTROL_INTERACTION_SPECS).flatMap((spec) =>
      spec.actions.map((a) => [`control-custom:${a.value}`, a.label]),
    ),
  ),
  ...MEDIA_ACTION_LABELS,
  ...Object.fromEntries(
    INTERACTION_ACTION_GROUPS.flatMap((g) => g.items.map((i) => [i.value, i.label])),
  ),
}

type InteractionDraft = {
  name: string
  trigger: string
  triggerThreshold?: number
  dataConditionId: string
  eventName: string
  action: string
  target: string
  targetStateId: string
  settingField?: InteractionSettingField
  order: InteractionExecutionOrder
  delayMs: number
  actionPayload: string
  openMode: "blank" | "self"
  chartClickObject?: "element" | "component"
  allItems?: string
  cancelTrigger?: boolean
  excludeTransparent?: boolean
  audioNodeName?: string
}

function createEmptyInteractionDraft(
  overrides?: Partial<InteractionDraft>
): InteractionDraft {
  return {
    name: "",
    trigger: "click",
    triggerThreshold: undefined,
    chartClickObject: "element",
    allItems: "",
    cancelTrigger: false,
    excludeTransparent: false,
    audioNodeName: "",
    dataConditionId: "",
    eventName: "",
    action: "switch-state",
    target: "",
    targetStateId: "",
    order: "parallel",
    delayMs: 0,
    actionPayload: "",
    openMode: "blank",
    ...overrides,
  }
}

const DATA_SOURCE_TYPE_OPTIONS = CONNECTOR_CATALOG.map((item) => ({
  value: item.type,
  label: item.label,
}))

type PerformanceMemory = {
  usedJSHeapSize: number
  totalJSHeapSize: number
  jsHeapSizeLimit: number
}

type MemorySnapshot = {
  usedMb: number
  totalMb: number
  limitMb: number
}

export type InspectorBoardRef = {
  id: string
  name: string
  scene?: {
    cuboids?: readonly {
      id?: string
      name?: string
      category?: string
      presetId?: string
      parentId?: string
      groupId?: string | null
      size?: readonly number[]
    }[]
  }
}

type InteractionPicker = (x: number, y: number, layersOnly: boolean) => Promise<string | undefined> | undefined

export type InspectorPanelProps = {
  pickInteractionTarget?: InteractionPicker
  onSaveReading?: (edit: ReadingEdit) => void
  ownerSlotId?: string
  onCommitSceneView?: (edit: SceneViewEdit) => void
  onOpenStationTour?: () => void
  hostLayers?: readonly EditableLayer[]
  projectId?: string
  onSeedBehaviorFile?: (relativePath: string, content: string) => void
  boardId?: string
  boardRole?: "board" | "fore" | "back"
  boards?: InspectorBoardRef[]
  boardName: string
  scene: EditableScene
  settings: BoardSettings
  selectedLayer: EditableLayer | null
  resolvedLayers?: EditableLayer[]
  activeTab: InspectorTab
  onTabChange: (tab: InspectorTab) => void
  stateMode: EditorStateMode
  onStateModeChange: (mode: EditorStateMode) => void
  states?: EditorStateItem[]
  onStatesChange?: (states: EditorStateItem[]) => void
  onSyncStatesToServer?: (commit: {
    scope: "board" | "component"
    boardId: string
    layerId?: string
    states: EditorStateItem[]
    activeStateId: string
    stateConfigs: Record<string, StateConfigEntry>
    boardStateOverrides?: Record<string, unknown>
    copiedFromByNewId: Record<string, string>
  }) => void
  focusSection?: "background" | null
  focusSectionKey?: number
  grid: boolean
  onGridChange: (enabled: boolean) => void
  rulers: boolean
  onRulersChange: (enabled: boolean) => void
  disabled?: boolean
  onSelectBoard: () => void
  onSelectLayer?: (id: string) => void
  onConnectPipe?: (
    fromLayerId: string,
    toLayerId: string,
    options?: { pipeStyle?: "water" | "power" | "dual"; routeMode?: "straight" | "iso" | "iso-alt" | "ortho-h" | "ortho-v" | "curve" },
  ) => void
  onUpdateSettings: (patch: Partial<BoardSettings>) => void
  onBackgroundChange: (color: string | null) => void
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  onRefreshData?: () => void
  onPreviewInteraction?: (layerId: string, rule: InteractionRule) => void
  onCaptureCover?: () => string | null
  /** 图层级组件封面截屏（WebGPU 画布经 DataURL 裁剪，异步）。 */
  onCaptureWidgetCover?: (layerId: string) => Promise<string | undefined>
  onEnterTwin3D?: (id: string) => void
  onCameraChange?: (camera: { position: Vector; target: Vector }) => void
  liveTransform?: { id: string; center: Vector; size: Vector; rotation?: number } | null
  engineTelemetry?: EngineTelemetry | null
  dataSources?: DataSourceDef[]
  onDataSourcesChange?: (sources: DataSourceDef[]) => void
  onSyncPublicTableSchema?: (
    sourceId: string,
    tableId: string,
    columnSchemas: DataColumnSchema[],
    columnTypes: Record<string, DataColumnType>,
    nextSources: DataSourceDef[],
  ) => void
  projectDataConditions?: DataConditionDef[]
  onProjectDataConditionsChange?: (conditions: DataConditionDef[]) => void
  projectParams?: ProjectParamItem[]
  boardInteractions?: InteractionRule[]
  onBoardInteractionsChange?: (rules: InteractionRule[]) => void
  onSyncInteractionsToServer?: (commit: {
    scope: "board" | "component"
    boardId: string
    layerId?: string
    interactions: InteractionRule[]
  }) => void
  projectSettings?: ProjectSettings
  onUpdateProjectSettings?: (patch: Partial<ProjectSettings>) => void
  onOpenDataSourceModal?: (mode: "add" | "edit", sourceId?: string) => void
  onOpenDataConditionsModal?: () => void
  selectedTwinTarget?: TwinSelectedTarget
  onSelectTwinTarget?: (target: TwinSelectedTarget) => void
  onTwinSubTabChange?: (tab: "scene" | "material" | "helper") => void
  onUpdateTwinScene?: (updater: (prev: TwinSceneDocument) => TwinSceneDocument, label?: string) => void
  onDeleteTwinTarget?: (target: TwinSelectedTarget) => void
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
  onInject2dElevatorCompanion?: (params: {
    activeFloor: number
    passengerStatus: "up" | "down" | "stopped"
    expanded: boolean
    animationStyle: "lift" | "drawer"
  }) => void
  isTwinEditMode?: boolean
  plottingDiagnostics?: readonly { layerId: string; nodeId: string; code: number; message: string }[]
  editingMap2dId?: string | null
  selectedMap2dTarget?: Map2dSelectedTarget
  liveMap2dCamera?: { center: [number, number]; zoom: number } | null
  onSelectMap2dTarget?: (target: Map2dSelectedTarget) => void
  onCaptureMap2dCamera?: (layerId: string) => { center: [number, number]; zoom: number } | null
  onJumpToMap2dPreset?: (layerId: string, center: [number, number], zoom: number) => void
  onDrillToMap2dRegion?: (layerId: string, adcode: string, name: string) => void
  onOpenMap2dImageryImport?: (layerId: string) => void
  onSelectMap2dTool?: (tool: WhaleMap2dPlotTool) => void
}

function makeLocalId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function readMemorySnapshot(): MemorySnapshot | null {
  const perf = performance as Performance & { memory?: PerformanceMemory }
  if (!perf.memory) return null
  const toMb = (bytes: number) => Math.max(0, Math.round(bytes / (1024 * 1024)))
  return {
    usedMb: toMb(perf.memory.usedJSHeapSize),
    totalMb: toMb(perf.memory.totalJSHeapSize),
    limitMb: toMb(perf.memory.jsHeapSizeLimit),
  }
}

function captureCanvasDataUrl(): string | null {
  const canvas = document.querySelector("canvas")
  if (!(canvas instanceof HTMLCanvasElement) || canvas.width === 0 || canvas.height === 0) {
    return null
  }
  try {
    return canvas.toDataURL("image/png")
  } catch {
    return null
  }
}

type UploadUiState = {
  boardId: string | undefined
  uploading: boolean
  error: string
  summary: string
}

const IDLE_UPLOAD_UI = {
  uploading: false,
  error: "",
  summary: "",
}

function readBoardUploadUi(state: UploadUiState, boardId: string | undefined) {
  return state.boardId === boardId ? state : IDLE_UPLOAD_UI
}

function BoardStyleTab({
  boardId,
  boardRole = "board",
  subBoardCount,
  isBoard,
  scene,
  settings,
  focusSection,
  focusSectionKey,
  grid: _grid,
  onGridChange,
  rulers: _rulers,
  onRulersChange,
  disabled,
  onUpdateSettings,
  onBackgroundChange,
  onCaptureCover,
  onQuickAction,
}: {
  boardId?: string
  boardRole?: "board" | "fore" | "back"
  subBoardCount?: number
  isBoard: boolean
  scene: EditableScene
  settings: BoardSettings
  focusSection?: "background" | null
  focusSectionKey?: number
  grid: boolean
  onGridChange: (enabled: boolean) => void
  rulers: boolean
  onRulersChange: (enabled: boolean) => void
  disabled: boolean
  onUpdateSettings: (patch: Partial<BoardSettings>) => void
  onBackgroundChange: (color: string | null) => void
  onCaptureCover?: () => string | null
  /** 图层级组件封面截屏（WebGPU 画布经 DataURL 裁剪，异步）。 */
  onCaptureWidgetCover?: (layerId: string) => Promise<string | undefined>
  onQuickAction: (action: PropertyQuickAction, field: string) => void
}) {
  const focusTrigger = `${focusSection ?? ""}:${focusSectionKey ?? 0}`
  const [basicOpen, setBasicOpen] = useState(true)
  const [carouselOpen, setCarouselOpen] = useState(Boolean(settings.carouselEnabled))
  const [backgroundOpen, setBackgroundOpen] = useState(
    focusSection === "background" || Boolean(settings.backgroundEnabled)
  )
  const [prevFocusTrigger, setPrevFocusTrigger] = useState(focusTrigger)
  const [coverOpen, setCoverOpen] = useState(false)

  const [lockedSections, setLockedSections] = useState<Record<string, boolean>>({})
  const [bgUploadState, setBgUploadState] = useState<UploadUiState>({
    boardId,
    ...IDLE_UPLOAD_UI,
  })
  const [coverUploadState, setCoverUploadState] = useState<UploadUiState>({
    boardId,
    ...IDLE_UPLOAD_UI,
  })

  const {
    uploading: bgMediaUploading,
    error: bgMediaError,
    summary: bgMediaSummary,
  } = readBoardUploadUi(bgUploadState, boardId)
  const {
    uploading: coverUploading,
    error: coverError,
    summary: coverSummary,
  } = readBoardUploadUi(coverUploadState, boardId)

  const bgMediaInputRef = useRef<HTMLInputElement>(null)
  const bgAudioInputRef = useRef<HTMLInputElement>(null)
  const coverFileInputRef = useRef<HTMLInputElement>(null)
  const bgUploadSeqRef = useRef(0)
  const coverUploadSeqRef = useRef(0)
  const activeBoardIdRef = useRef(boardId)

  if (focusTrigger !== prevFocusTrigger) {
    setPrevFocusTrigger(focusTrigger)
    if (focusSection === "background") {
      setBackgroundOpen(true)
    }
  }

  useEffect(() => {
    activeBoardIdRef.current = boardId
    bgUploadSeqRef.current += 1
    coverUploadSeqRef.current += 1
  }, [boardId])

  function toggleSectionLock(key: string) {
    setLockedSections((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  async function handleBackgroundMediaChange(file: File) {
    const seq = ++bgUploadSeqRef.current
    const uploadBoardId = activeBoardIdRef.current

    if (isVideoFile(file)) {
      setBgUploadState({ boardId: uploadBoardId, ...IDLE_UPLOAD_UI })
      onUpdateSettings({
        backgroundMediaName: file.name,
        backgroundMediaUrl: URL.createObjectURL(file),
      })
      return
    }

    setBgUploadState({
      boardId: uploadBoardId,
      uploading: true,
      error: "",
      summary: "",
    })
    const maxDim = Math.min(4096, Math.max(1920, settings.widthPx, settings.heightPx))
    try {
      const converted = await uploadImageAsObjectUrl(file, { maxDim })
      if (seq !== bgUploadSeqRef.current || activeBoardIdRef.current !== uploadBoardId) {
        URL.revokeObjectURL(converted.objectUrl)
        return
      }
      onUpdateSettings({
        backgroundMediaName: converted.filename,
        backgroundMediaUrl: converted.objectUrl,
      })
      const reductionText =
        converted.reduction > 0 ? ` · 压缩 ${converted.reduction.toFixed(1)}%` : ""
      setBgUploadState({
        boardId: uploadBoardId,
        uploading: false,
        error: "",
        summary: `WebP ${converted.width}×${converted.height} · ${formatBytes(converted.size)}${reductionText}`,
      })
    } catch (error) {
      if (seq !== bgUploadSeqRef.current || activeBoardIdRef.current !== uploadBoardId) {
        return
      }
      setBgUploadState({
        boardId: uploadBoardId,
        uploading: false,
        error: error instanceof Error ? error.message : "图片转换失败",
        summary: "",
      })
    }
  }

  async function handleCoverFileChange(file: File) {
    const seq = ++coverUploadSeqRef.current
    const uploadBoardId = activeBoardIdRef.current
    setCoverUploadState({
      boardId: uploadBoardId,
      uploading: true,
      error: "",
      summary: "",
    })
    try {
      const converted = await uploadImageAsDataUrl(file, { maxDim: 1920 })
      if (seq !== coverUploadSeqRef.current || activeBoardIdRef.current !== uploadBoardId) {
        return
      }
      onUpdateSettings({ coverDataUrl: converted.dataUrl })
      const reductionText =
        converted.reduction > 0 ? ` · 压缩 ${converted.reduction.toFixed(1)}%` : ""
      setCoverUploadState({
        boardId: uploadBoardId,
        uploading: false,
        error: "",
        summary: `WebP ${converted.width}×${converted.height} · ${formatBytes(converted.size)}${reductionText}`,
      })
    } catch (error) {
      if (seq !== coverUploadSeqRef.current || activeBoardIdRef.current !== uploadBoardId) {
        return
      }
      setCoverUploadState({
        boardId: uploadBoardId,
        uploading: false,
        error: error instanceof Error ? error.message : "封面图片转换失败",
        summary: "",
      })
    }
  }

  const isSubBoard = boardRole === "board"
  const singleSubBoardOnly = subBoardCount !== undefined && subBoardCount <= 1
  const basicDisabled = disabled || Boolean(lockedSections.basic)
  const carouselDisabled =
    disabled || singleSubBoardOnly || Boolean(lockedSections.carousel) || !settings.carouselEnabled
  const backgroundDisabled =
    disabled || Boolean(lockedSections.background) || !settings.backgroundEnabled
  const coverDisabled = disabled || Boolean(lockedSections.cover)

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      <InspectorSection
        title="基本设置"
        open={basicOpen}
        onOpenChange={setBasicOpen}
        locked={Boolean(lockedSections.basic)}
        onToggleLock={() => toggleSectionLock("basic")}
        onReset={() => {
          onUpdateSettings({
            widthPx: DEFAULT_BOARD_SETTINGS.widthPx,
            heightPx: DEFAULT_BOARD_SETTINGS.heightPx,
            displayMode: DEFAULT_BOARD_SETTINGS.displayMode,
            fillColor: DEFAULT_BOARD_SETTINGS.fillColor,
            layoutMode: DEFAULT_BOARD_SETTINGS.layoutMode,
            fluidDirection: DEFAULT_BOARD_SETTINGS.fluidDirection,
            fluidGapMode: DEFAULT_BOARD_SETTINGS.fluidGapMode,
            fluidGapPx: DEFAULT_BOARD_SETTINGS.fluidGapPx,
            fluidAlignX: DEFAULT_BOARD_SETTINGS.fluidAlignX,
            fluidAlignY: DEFAULT_BOARD_SETTINGS.fluidAlignY,
            fluidPadding: DEFAULT_BOARD_SETTINGS.fluidPadding,
          })
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-1.5">
          <PropertyRow
            label="子看板尺寸"
            htmlFor="board-width-px"
            disabled={basicDisabled}
            onQuickAction={(act) => onQuickAction(act, "子看板尺寸")}
            onReset={() =>
              onUpdateSettings({
                widthPx: DEFAULT_BOARD_SETTINGS.widthPx,
                heightPx: DEFAULT_BOARD_SETTINGS.heightPx,
              })
            }
            roleDescriptor={{
              optionKey: "size",
              optionPaths: ["size"],
              valueKind: "vector2",
              vectorLabels: ["宽", "高"],
              vectorFieldNames: ["width", "height"],
              unitSuffix: "px",
              currentValue: [settings.widthPx, settings.heightPx],
              defaultValue: [DEFAULT_BOARD_SETTINGS.widthPx, DEFAULT_BOARD_SETTINGS.heightPx],
              onApplyValue: (val) => {
                if (Array.isArray(val) && val.length >= 2) {
                  const nextW = Math.round(
                    Math.max(MIN_BOARD_DIMENSION, Math.min(MAX_BOARD_DIMENSION, Number(val[0]) || DEFAULT_BOARD_SETTINGS.widthPx)),
                  )
                  const nextH = Math.round(
                    Math.max(MIN_BOARD_DIMENSION, Math.min(MAX_BOARD_DIMENSION, Number(val[1]) || DEFAULT_BOARD_SETTINGS.heightPx)),
                  )
                  onUpdateSettings({ widthPx: nextW, heightPx: nextH })
                }
              },
            }}
          >
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
              <ValidatedNumberInput
                id="board-width-px"
                value={settings.widthPx}
                min={MIN_BOARD_DIMENSION}
                max={MAX_BOARD_DIMENSION}
                step={1}
                integer
                disabled={basicDisabled}
                suffix="px"
                ariaLabel="子看板宽度"
                onCommit={(widthPx) => onUpdateSettings({ widthPx })}
              />
              <ValidatedNumberInput
                id="board-height-px"
                value={settings.heightPx}
                min={MIN_BOARD_DIMENSION}
                max={MAX_BOARD_DIMENSION}
                step={1}
                integer
                disabled={basicDisabled}
                suffix="px"
                ariaLabel="子看板高度"
                onCommit={(heightPx) => onUpdateSettings({ heightPx })}
              />
            </div>
          </PropertyRow>

          <PropertyRow
            label="全屏显示模式"
            htmlFor="board-display-mode"
            disabled={basicDisabled}
            onQuickAction={(act) => onQuickAction(act, "全屏显示模式")}
            onReset={() =>
              onUpdateSettings({
                displayMode: DEFAULT_BOARD_SETTINGS.displayMode,
              })
            }
            roleDescriptor={{
              optionKey: "full-screen-mode",
              optionPaths: ["full-screen-mode"],
              valueKind: "select",
              selectOptions: DISPLAY_MODE_OPTIONS,
              currentValue: settings.displayMode,
              defaultValue: DEFAULT_BOARD_SETTINGS.displayMode,
              onApplyValue: (val) => {
                if (typeof val === "string") {
                  onUpdateSettings({ displayMode: val as BoardDisplayMode })
                }
              },
            }}
          >
            <Select
              value={settings.displayMode}
              disabled={basicDisabled}
              onValueChange={(value) =>
                onUpdateSettings({ displayMode: value as BoardDisplayMode })
              }
            >
              <SelectTrigger
                id="board-display-mode"
                size="sm"
                className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  {DISPLAY_MODE_OPTIONS.map((option) => (
                    <SelectItem
                      key={option.value}
                      value={option.value}
                      className="text-xs"
                    >
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>

          {isSubBoard && (
            <ColorPickerRow
              id="board-fill-color"
              label="填充颜色"
              tooltip={SHANHAIBI_TOOLTIPS.boardFillColor}
              value={settings.fillColor ?? "#000000"}
              fallbackHex="#000000"
              allowGradient={false}
              disabled={basicDisabled}
              canReset={Boolean(settings.fillColor && settings.fillColor !== "#000000")}
              onChange={(hex) => onUpdateSettings({ fillColor: hex })}
              onReset={() => onUpdateSettings({ fillColor: "#000000" })}
              onQuickAction={(act) => onQuickAction(act, "填充颜色")}
              roleDescriptor={{
                optionKey: "fill-color",
                optionPaths: ["fill-color"],
                valueKind: "color",
                currentValue: settings.fillColor ?? "#000000",
                defaultValue: "#000000",
                onApplyValue: (val) => {
                  if (typeof val === "string") onUpdateSettings({ fillColor: val })
                },
              }}
            />
          )}

          <PropertyRow
            label="内部组件布局"
            disabled={basicDisabled}
            onQuickAction={(act) => onQuickAction(act, "内部组件布局")}
            onReset={() =>
              onUpdateSettings({
                layoutMode: DEFAULT_BOARD_SETTINGS.layoutMode,
              })
            }
            roleDescriptor={{
              optionKey: "layout-type",
              optionPaths: ["layout-type"],
              valueKind: "select",
              selectOptions: [
                { value: "static", label: "静态布局" },
                { value: "fluid", label: "流式布局" },
              ],
              currentValue: settings.layoutMode,
              defaultValue: DEFAULT_BOARD_SETTINGS.layoutMode,
              onApplyValue: (val) => {
                if (val === "static" || val === "fluid") {
                  onUpdateSettings({ layoutMode: val as BoardLayoutMode })
                }
              },
            }}
          >
            <ToggleGroup
              type="single"
              value={settings.layoutMode}
              disabled={basicDisabled}
              spacing={0}
              aria-label="内部组件布局"
              className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-card p-0"
              onValueChange={(value) => {
                if (value === "static" || value === "fluid") {
                  onUpdateSettings({ layoutMode: value as BoardLayoutMode })
                }
              }}
            >
              <ToggleGroupItem
                value="static"
                size="sm"
                className="h-6 flex-1 rounded-none border-r border-input bg-card px-1 text-xs text-card-foreground first:rounded-l-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
              >
                静态布局
              </ToggleGroupItem>
              <ToggleGroupItem
                value="fluid"
                size="sm"
                className="h-6 flex-1 rounded-none bg-card px-1 text-xs text-card-foreground last:rounded-r-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
              >
                流式布局
              </ToggleGroupItem>
            </ToggleGroup>
          </PropertyRow>

          {settings.layoutMode === "fluid" && (
            <SubGroup title="流式布局" defaultOpen>
              <PropertyRow
                label="排列方向"
                disabled={basicDisabled}
                onQuickAction={(act) => onQuickAction(act, "排列方向")}
                onReset={() => onUpdateSettings({ fluidDirection: "vertical" })}
                roleDescriptor={{
                  optionKey: "fluid-direction",
                  optionPaths: ["fluid-direction"],
                  valueKind: "select",
                  selectOptions: [
                    { value: "horizontal", label: "横向" },
                    { value: "vertical", label: "纵向" },
                  ],
                  currentValue: settings.fluidDirection ?? "vertical",
                  defaultValue: "vertical",
                  onApplyValue: (val) => {
                    if (val === "horizontal" || val === "vertical") {
                      onUpdateSettings({ fluidDirection: val as BoardFluidDirection })
                    }
                  },
                }}
              >
                <ToggleGroup
                  type="single"
                  value={settings.fluidDirection ?? "vertical"}
                  disabled={basicDisabled}
                  spacing={0}
                  aria-label="排列方向"
                  className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-card p-0"
                  onValueChange={(val) => {
                    if (val === "horizontal" || val === "vertical") {
                      onUpdateSettings({ fluidDirection: val as BoardFluidDirection })
                    }
                  }}
                >
                  <ToggleGroupItem
                    value="horizontal"
                    size="sm"
                    className="h-6 flex-1 rounded-none border-r border-input bg-card px-1 text-xs text-card-foreground first:rounded-l-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
                  >
                    横向
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="vertical"
                    size="sm"
                    className="h-6 flex-1 rounded-none bg-card px-1 text-xs text-card-foreground last:rounded-r-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
                  >
                    纵向
                  </ToggleGroupItem>
                </ToggleGroup>
              </PropertyRow>

              <PropertyRow
                label="间隔"
                disabled={basicDisabled}
                onQuickAction={(act) => onQuickAction(act, "间隔")}
                onReset={() => onUpdateSettings({ fluidGapMode: "fixed", fluidGapPx: 10 })}
                roleDescriptor={{
                  optionKey: "fluid-gap",
                  optionPaths: ["fluid-gap"],
                  valueKind: "number",
                  unitSuffix: "px",
                  currentValue: settings.fluidGapPx ?? 10,
                  defaultValue: 10,
                  onApplyValue: (val) => {
                    const n = Number(val)
                    if (Number.isFinite(n)) onUpdateSettings({ fluidGapPx: Math.max(0, Math.round(n)) })
                  },
                }}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <ToggleGroup
                    type="single"
                    value={settings.fluidGapMode ?? "fixed"}
                    disabled={basicDisabled}
                    spacing={0}
                    aria-label="间隔模式"
                    className="h-6 w-full rounded-[2px] border border-input bg-card p-0"
                    onValueChange={(val) => {
                      if (val === "fixed" || val === "auto") {
                        onUpdateSettings({ fluidGapMode: val as BoardFluidGapMode })
                      }
                    }}
                  >
                    <ToggleGroupItem
                      value="fixed"
                      size="sm"
                      className="h-6 flex-1 rounded-none border-r border-input bg-card px-1 text-xs text-card-foreground first:rounded-l-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
                    >
                      固定
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="auto"
                      size="sm"
                      className="h-6 flex-1 rounded-none bg-card px-1 text-xs text-card-foreground last:rounded-r-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
                    >
                      自适应
                    </ToggleGroupItem>
                  </ToggleGroup>
                  {(settings.fluidGapMode ?? "fixed") === "fixed" && (
                    <ValidatedNumberInput
                      id="board-fluid-gap-px"
                      value={settings.fluidGapPx ?? 10}
                      min={0}
                      max={2000}
                      step={1}
                      integer
                      disabled={basicDisabled}
                      suffix="px"
                      ariaLabel="流式布局间隔"
                      onCommit={(fluidGapPx) => onUpdateSettings({ fluidGapPx })}
                    />
                  )}
                </div>
              </PropertyRow>

              <PropertyRow
                label="内部组件对齐"
                disabled={basicDisabled}
                onQuickAction={(act) => onQuickAction(act, "内部组件对齐")}
                onReset={() => onUpdateSettings({ fluidAlignX: "left", fluidAlignY: "top" })}
                roleDescriptor={{
                  optionKey: "fluid-align",
                  optionPaths: ["fluid-align"],
                  valueKind: "string",
                  currentValue: `${settings.fluidAlignX ?? "left"}:${settings.fluidAlignY ?? "top"}`,
                  defaultValue: "left:top",
                }}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <ToggleGroup
                    type="single"
                    value={settings.fluidAlignX ?? "left"}
                    disabled={basicDisabled}
                    spacing={0}
                    aria-label="内部组件水平对齐"
                    className="h-6 w-full rounded-[2px] border border-input bg-card p-0"
                    onValueChange={(val) => {
                      if (val === "left" || val === "center" || val === "right") {
                        onUpdateSettings({ fluidAlignX: val as BoardFluidAlignX })
                      }
                    }}
                  >
                    <ToggleGroupItem
                      value="left"
                      size="sm"
                      className="h-6 flex-1 rounded-none border-r border-input bg-card px-1 text-xs text-card-foreground first:rounded-l-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
                    >
                      靠左
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="center"
                      size="sm"
                      className="h-6 flex-1 rounded-none border-r border-input bg-card px-1 text-xs text-card-foreground data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
                    >
                      居中
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="right"
                      size="sm"
                      className="h-6 flex-1 rounded-none bg-card px-1 text-xs text-card-foreground last:rounded-r-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
                    >
                      靠右
                    </ToggleGroupItem>
                  </ToggleGroup>
                  <ToggleGroup
                    type="single"
                    value={settings.fluidAlignY ?? "top"}
                    disabled={basicDisabled}
                    spacing={0}
                    aria-label="内部组件垂直对齐"
                    className="h-6 w-full rounded-[2px] border border-input bg-card p-0"
                    onValueChange={(val) => {
                      if (val === "top" || val === "middle" || val === "bottom") {
                        onUpdateSettings({ fluidAlignY: val as BoardFluidAlignY })
                      }
                    }}
                  >
                    <ToggleGroupItem
                      value="top"
                      size="sm"
                      className="h-6 flex-1 rounded-none border-r border-input bg-card px-1 text-xs text-card-foreground first:rounded-l-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
                    >
                      靠上
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="middle"
                      size="sm"
                      className="h-6 flex-1 rounded-none border-r border-input bg-card px-1 text-xs text-card-foreground data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
                    >
                      居中
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="bottom"
                      size="sm"
                      className="h-6 flex-1 rounded-none bg-card px-1 text-xs text-card-foreground last:rounded-r-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
                    >
                      靠下
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>
              </PropertyRow>

              <PropertyRow
                label="内边距"
                disabled={basicDisabled}
                onQuickAction={(act) => onQuickAction(act, "内边距")}
                onReset={() => onUpdateSettings({ fluidPadding: [2, 2, 2, 2] })}
                roleDescriptor={{
                  optionKey: "fluid-padding",
                  optionPaths: ["fluid-padding"],
                  valueKind: "vector4",
                  vectorLabels: ["上", "下", "左", "右"],
                  vectorFieldNames: ["top", "bottom", "left", "right"],
                  unitSuffix: "px",
                  currentValue: settings.fluidPadding ?? [2, 2, 2, 2],
                  defaultValue: [2, 2, 2, 2],
                  onApplyValue: (val) => {
                    if (Array.isArray(val) && val.length >= 4) {
                      onUpdateSettings({
                        fluidPadding: [
                          Math.max(0, Math.round(Number(val[0]) || 0)),
                          Math.max(0, Math.round(Number(val[1]) || 0)),
                          Math.max(0, Math.round(Number(val[2]) || 0)),
                          Math.max(0, Math.round(Number(val[3]) || 0)),
                        ],
                      })
                    }
                  },
                }}
              >
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                  {(["上", "下", "左", "右"] as const).map((side, idx) => {
                    const pad = settings.fluidPadding ?? [2, 2, 2, 2]
                    return (
                      <ValidatedNumberInput
                        key={side}
                        id={`board-fluid-pad-${idx}`}
                        value={pad[idx] ?? 2}
                        min={0}
                        max={2000}
                        step={1}
                        integer
                        disabled={basicDisabled}
                        prefix={side}
                        suffix="px"
                        ariaLabel={`流式内边距${side}`}
                        onCommit={(next) => {
                          const updated: [number, number, number, number] = [
                            pad[0] ?? 2,
                            pad[1] ?? 2,
                            pad[2] ?? 2,
                            pad[3] ?? 2,
                          ]
                          updated[idx] = next
                          onUpdateSettings({ fluidPadding: updated })
                        }}
                      />
                    )
                  })}
                </div>
              </PropertyRow>
            </SubGroup>
          )}
        </FieldGroup>
      </InspectorSection>

      {isSubBoard && (
        <InspectorSection
          title="子看板轮播"
          open={carouselOpen}
          onOpenChange={setCarouselOpen}
          dimmed={singleSubBoardOnly || !settings.carouselEnabled}
          tooltip={SHANHAIBI_TOOLTIPS.boardCarouselAnimate}
          locked={Boolean(lockedSections.carousel)}
          menuDisabled={singleSubBoardOnly}
          onToggleLock={() => toggleSectionLock("carousel")}
          onReset={() =>
            onUpdateSettings({
              carouselEnabled: DEFAULT_BOARD_SETTINGS.carouselEnabled,
              carouselAnimation: DEFAULT_BOARD_SETTINGS.carouselAnimation,
              carouselDurationSec: DEFAULT_BOARD_SETTINGS.carouselDurationSec,
              carouselIntervalSec: DEFAULT_BOARD_SETTINGS.carouselIntervalSec,
            })
          }
          switchControl={{
            checked: !singleSubBoardOnly && settings.carouselEnabled,
            disabled: disabled || singleSubBoardOnly || Boolean(lockedSections.carousel),
            ariaLabel: "启用子看板轮播",
            onCheckedChange: (carouselEnabled) => {
              if (carouselEnabled) setCarouselOpen(true)
              onUpdateSettings({ carouselEnabled })
            },
          }}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-1.5">
            <PropertyRow
              label="轮播动画"
              htmlFor="board-carousel-animation"
              disabled={carouselDisabled}
              onQuickAction={(act) => onQuickAction(act, "轮播动画")}
              onReset={() =>
                onUpdateSettings({
                  carouselAnimation: DEFAULT_BOARD_SETTINGS.carouselAnimation,
                })
              }
              roleDescriptor={{
                optionKey: "carousel-animation",
                optionPaths: ["carousel-animation"],
                valueKind: "select",
                selectOptions: CAROUSEL_ANIMATION_OPTIONS,
                currentValue: settings.carouselAnimation ?? "none",
                defaultValue: DEFAULT_BOARD_SETTINGS.carouselAnimation ?? "none",
                onApplyValue: (val) => {
                  if (typeof val === "string") {
                    onUpdateSettings({ carouselAnimation: val as BoardCarouselAnimation })
                  }
                },
              }}
            >
              <Select
                value={settings.carouselAnimation ?? "none"}
                disabled={carouselDisabled}
                onValueChange={(value) =>
                  onUpdateSettings({
                    carouselAnimation: value as BoardCarouselAnimation,
                  })
                }
              >
                <SelectTrigger
                  id="board-carousel-animation"
                  size="sm"
                  className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectGroup>
                    {CAROUSEL_ANIMATION_OPTIONS.map((option) => (
                      <SelectItem
                        key={option.value}
                        value={option.value}
                        className="text-xs"
                      >
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>

            <PropertyRow
              label="动画持续时间"
              htmlFor="board-carousel-duration"
              disabled={carouselDisabled}
              onQuickAction={(act) => onQuickAction(act, "动画持续时间")}
              onReset={() =>
                onUpdateSettings({
                  carouselDurationSec: DEFAULT_BOARD_SETTINGS.carouselDurationSec,
                })
              }
              roleDescriptor={{
                optionKey: "carousel-duration",
                optionPaths: ["carousel-duration"],
                valueKind: "number",
                unitSuffix: "秒",
                currentValue: settings.carouselDurationSec ?? 1,
                defaultValue: DEFAULT_BOARD_SETTINGS.carouselDurationSec ?? 1,
                onApplyValue: (val) => {
                  const n = Number(val)
                  if (Number.isFinite(n)) {
                    onUpdateSettings({ carouselDurationSec: Math.max(0, Math.min(60, n)) })
                  }
                },
              }}
            >
              <ValidatedNumberInput
                id="board-carousel-duration"
                value={settings.carouselDurationSec ?? 1}
                min={0}
                max={60}
                step={0.1}
                disabled={carouselDisabled}
                suffix="秒"
                ariaLabel="动画持续时间"
                onCommit={(carouselDurationSec) =>
                  onUpdateSettings({ carouselDurationSec })
                }
              />
            </PropertyRow>

            <PropertyRow
              label="页面停留时间"
              htmlFor="board-carousel-interval"
              disabled={carouselDisabled}
              onQuickAction={(act) => onQuickAction(act, "页面停留时间")}
              onReset={() =>
                onUpdateSettings({
                  carouselIntervalSec: DEFAULT_BOARD_SETTINGS.carouselIntervalSec,
                })
              }
              roleDescriptor={{
                optionKey: "carousel-interval",
                optionPaths: ["carousel-interval"],
                valueKind: "number",
                unitSuffix: "秒",
                currentValue: settings.carouselIntervalSec,
                defaultValue: DEFAULT_BOARD_SETTINGS.carouselIntervalSec,
                onApplyValue: (val) => {
                  const n = Number(val)
                  if (Number.isFinite(n)) {
                    onUpdateSettings({ carouselIntervalSec: Math.round(Math.max(1, Math.min(3600, n))) })
                  }
                },
              }}
            >
              <ValidatedNumberInput
                id="board-carousel-interval"
                value={settings.carouselIntervalSec}
                min={1}
                max={3600}
                step={1}
                integer
                disabled={carouselDisabled}
                suffix="秒"
                ariaLabel="页面停留时间"
                onCommit={(carouselIntervalSec) =>
                  onUpdateSettings({ carouselIntervalSec })
                }
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>
      )}

      <InspectorSection
        title="背景设置"
        open={backgroundOpen}
        onOpenChange={setBackgroundOpen}
        dimmed={!settings.backgroundEnabled}
        locked={Boolean(lockedSections.background)}
        onToggleLock={() => toggleSectionLock("background")}
        onReset={() => {
          bgUploadSeqRef.current += 1
          setBgUploadState({ boardId, ...IDLE_UPLOAD_UI })
          onUpdateSettings({
            backgroundEnabled: DEFAULT_BOARD_SETTINGS.backgroundEnabled,
            backgroundMediaName: "",
            backgroundMediaUrl: "",
            backgroundFillMode: DEFAULT_BOARD_SETTINGS.backgroundFillMode,
            backgroundNinePatchEnabled: false,
            backgroundNinePatch: [10, 10, 10, 10],
            backgroundBlurPx: DEFAULT_BOARD_SETTINGS.backgroundBlurPx,
            backgroundAudioName: "",
            backgroundAudioVolume: DEFAULT_BOARD_SETTINGS.backgroundAudioVolume,
          })
          onBackgroundChange(null)
          onGridChange(!isBoard)
          onRulersChange(isBoard)
        }}
        switchControl={{
          checked: settings.backgroundEnabled,
          disabled: disabled || Boolean(lockedSections.background),
          ariaLabel: "启用背景设置",
          onCheckedChange: (backgroundEnabled) => {
            if (backgroundEnabled) setBackgroundOpen(true)
            onUpdateSettings({ backgroundEnabled })
          },
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-1.5">
          <ColorPickerRow
            id="board-bg-setting-color"
            label="背景颜色"
            value={scene.background}
            fallbackHex={DEFAULT_BOARD_BACKGROUND}
            disabled={backgroundDisabled}
            canReset={Boolean(scene.background)}
            onChange={(hex) => onBackgroundChange(hex)}
            onReset={() => onBackgroundChange(null)}
            onQuickAction={(act) => onQuickAction(act, "背景颜色")}
            roleDescriptor={{
              optionKey: "background-color",
              optionPaths: ["background-color"],
              valueKind: "color",
              currentValue: scene.background ?? DEFAULT_BOARD_BACKGROUND,
              defaultValue: DEFAULT_BOARD_BACKGROUND,
              onApplyValue: (val) => {
                if (typeof val === "string") onBackgroundChange(val)
              },
            }}
          />

          <PropertyRow
            label="背景图/视频"
            disabled={backgroundDisabled}
            onQuickAction={(act) => onQuickAction(act, "背景图/视频")}
            onReset={() => {
              bgUploadSeqRef.current += 1
              setBgUploadState({ boardId, ...IDLE_UPLOAD_UI })
              onUpdateSettings({
                backgroundMediaName: "",
                backgroundMediaUrl: "",
              })
            }}
            roleDescriptor={{
              optionKey: "background-image",
              optionPaths: ["background-image"],
              valueKind: "string",
              currentValue: settings.backgroundMediaUrl ?? "",
              defaultValue: "",
              onApplyValue: (val) => {
                const url = String(val ?? "")
                onUpdateSettings({
                  backgroundMediaUrl: url,
                  backgroundMediaName: url ? (settings.backgroundMediaName || "自定义背景") : "",
                })
              },
            }}
          >
            <FieldContent className="min-w-0 flex-1 gap-1">
              <div className="flex min-w-0 items-center gap-1">
                <input
                  ref={bgMediaInputRef}
                  type="file"
                  accept={IMAGE_UPLOAD_ACCEPT}
                  className="sr-only"
                  disabled={backgroundDisabled || bgMediaUploading}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ""
                    if (!file) return
                    void handleBackgroundMediaChange(file)
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={backgroundDisabled || bgMediaUploading}
                  className="h-6 min-w-0 flex-1 justify-between rounded-[2px] px-2 font-normal text-muted-foreground"
                  onClick={() => bgMediaInputRef.current?.click()}
                >
                  <span className={cn("truncate", settings.backgroundMediaName && "text-foreground")}>
                    {bgMediaUploading
                      ? "转换 WebP 中..."
                      : settings.backgroundMediaName || "点击选择文件"}
                  </span>
                  {bgMediaUploading ? (
                    <Spinner className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  )}
                </Button>
                {settings.backgroundMediaName && !bgMediaUploading && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={backgroundDisabled}
                    aria-label="清除背景媒体"
                    onClick={() => {
                      bgUploadSeqRef.current += 1
                      setBgUploadState({ boardId, ...IDLE_UPLOAD_UI })
                      onUpdateSettings({
                        backgroundMediaName: "",
                        backgroundMediaUrl: "",
                      })
                    }}
                  >
                    <X aria-hidden="true" />
                  </Button>
                )}
              </div>
              {bgMediaError && (
                <FieldError className="text-[11px]">{bgMediaError}</FieldError>
              )}
              {!bgMediaError && bgMediaSummary && settings.backgroundMediaName && (
                <FieldDescription className="truncate text-[11px]">
                  {bgMediaSummary}
                </FieldDescription>
              )}
            </FieldContent>
          </PropertyRow>

          <PropertyRow
            label="填充方式"
            disabled={backgroundDisabled}
            onQuickAction={(act) => onQuickAction(act, "填充方式")}
            onReset={() =>
              onUpdateSettings({
                backgroundFillMode: DEFAULT_BOARD_SETTINGS.backgroundFillMode,
              })
            }
            roleDescriptor={{
              optionKey: "background-fill-type",
              optionPaths: ["background-fill-type"],
              valueKind: "select",
              selectOptions: [
                { value: "stretch", label: "拉伸" },
                { value: "tile", label: "平铺" },
                { value: "none", label: "不填充" },
              ],
              currentValue: settings.backgroundFillMode ?? "tile",
              defaultValue: DEFAULT_BOARD_SETTINGS.backgroundFillMode ?? "tile",
              onApplyValue: (val) => {
                if (val === "stretch" || val === "tile" || val === "none") {
                  onUpdateSettings({ backgroundFillMode: val as BoardBackgroundFillMode })
                }
              },
            }}
          >
            <ToggleGroup
              type="single"
              value={settings.backgroundFillMode ?? "tile"}
              disabled={backgroundDisabled}
              spacing={0}
              aria-label="填充方式"
              className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-card p-0"
              onValueChange={(value) => {
                if (value === "stretch" || value === "tile" || value === "none") {
                  onUpdateSettings({
                    backgroundFillMode: value as BoardBackgroundFillMode,
                  })
                }
              }}
            >
              <ToggleGroupItem
                value="stretch"
                size="sm"
                className="h-6 flex-1 rounded-none border-r border-input bg-card px-1 text-xs text-card-foreground first:rounded-l-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
              >
                拉伸
              </ToggleGroupItem>
              <ToggleGroupItem
                value="tile"
                size="sm"
                className="h-6 flex-1 rounded-none border-r border-input bg-card px-1 text-xs text-card-foreground data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
              >
                平铺
              </ToggleGroupItem>
              <ToggleGroupItem
                value="none"
                size="sm"
                className="h-6 flex-1 rounded-none bg-card px-1 text-xs text-card-foreground last:rounded-r-[1px] data-[state=on]:!border-primary data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"
              >
                不填充
              </ToggleGroupItem>
            </ToggleGroup>
          </PropertyRow>

          {(settings.backgroundFillMode ?? "tile") === "stretch" && (
            <>
              <PropertyRow
                label="是否使用点九"
                htmlFor="board-bg-use-nine-patch"
                disabled={backgroundDisabled}
                onQuickAction={(act) => onQuickAction(act, "是否使用点九")}
                onReset={() => onUpdateSettings({ backgroundNinePatchEnabled: false })}
                roleDescriptor={{
                  optionKey: "use-nine-patch",
                  optionPaths: ["use-nine-patch"],
                  valueKind: "boolean",
                  currentValue: Boolean(settings.backgroundNinePatchEnabled),
                  defaultValue: false,
                  onApplyValue: (val) => onUpdateSettings({ backgroundNinePatchEnabled: Boolean(val) }),
                }}
              >
                <Switch
                  id="board-bg-use-nine-patch"
                  size="sm"
                  checked={Boolean(settings.backgroundNinePatchEnabled)}
                  disabled={backgroundDisabled}
                  aria-label="是否使用点九"
                  onCheckedChange={(backgroundNinePatchEnabled) =>
                    onUpdateSettings({ backgroundNinePatchEnabled })
                  }
                />
              </PropertyRow>

              {settings.backgroundNinePatchEnabled && (
                <PropertyRow
                  label="点九设置"
                  disabled={backgroundDisabled}
                  onQuickAction={(act) => onQuickAction(act, "点九设置")}
                  onReset={() => onUpdateSettings({ backgroundNinePatch: [10, 10, 10, 10] })}
                  roleDescriptor={{
                    optionKey: "nine-patch",
                    optionPaths: ["nine-patch"],
                    valueKind: "vector4",
                    vectorLabels: ["上", "右", "下", "左"],
                    vectorFieldNames: ["top", "right", "bottom", "left"],
                    unitSuffix: "px",
                    currentValue: settings.backgroundNinePatch ?? [10, 10, 10, 10],
                    defaultValue: [10, 10, 10, 10],
                    onApplyValue: (val) => {
                      if (Array.isArray(val) && val.length >= 4) {
                        onUpdateSettings({
                          backgroundNinePatch: [
                            Math.max(0, Math.round(Number(val[0]) || 0)),
                            Math.max(0, Math.round(Number(val[1]) || 0)),
                            Math.max(0, Math.round(Number(val[2]) || 0)),
                            Math.max(0, Math.round(Number(val[3]) || 0)),
                          ],
                        })
                      }
                    },
                  }}
                >
                  <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                    {(["上", "右", "下", "左"] as const).map((side, idx) => {
                      const currentNine = settings.backgroundNinePatch ?? [10, 10, 10, 10]
                      return (
                        <ValidatedNumberInput
                          key={side}
                          id={`board-bg-nine-${idx}`}
                          value={currentNine[idx] ?? 10}
                          min={0}
                          max={4096}
                          step={1}
                          integer
                          disabled={backgroundDisabled}
                          prefix={side}
                          suffix="px"
                          ariaLabel={`点九${side}`}
                          onCommit={(next) => {
                            const updated: [number, number, number, number] = [
                              currentNine[0] ?? 10,
                              currentNine[1] ?? 10,
                              currentNine[2] ?? 10,
                              currentNine[3] ?? 10,
                            ]
                            updated[idx] = next
                            onUpdateSettings({ backgroundNinePatch: updated })
                          }}
                        />
                      )
                    })}
                  </div>
                </PropertyRow>
              )}
            </>
          )}

          <PropertyRow
            label="背景模糊"
            htmlFor="board-bg-blur"
            disabled={backgroundDisabled}
            onQuickAction={(act) => onQuickAction(act, "背景模糊")}
            onReset={() =>
              onUpdateSettings({
                backgroundBlurPx: DEFAULT_BOARD_SETTINGS.backgroundBlurPx,
              })
            }
            roleDescriptor={{
              optionKey: "background-blur",
              optionPaths: ["background-blur"],
              valueKind: "number",
              unitSuffix: "px",
              currentValue: settings.backgroundBlurPx ?? 0,
              defaultValue: DEFAULT_BOARD_SETTINGS.backgroundBlurPx ?? 0,
              onApplyValue: (val) => {
                const n = Number(val)
                if (Number.isFinite(n)) {
                  onUpdateSettings({ backgroundBlurPx: Math.round(Math.max(0, Math.min(100, n))) })
                }
              },
            }}
          >
            <ValidatedNumberInput
              id="board-bg-blur"
              value={settings.backgroundBlurPx ?? 0}
              min={0}
              max={100}
              step={1}
              integer
              disabled={backgroundDisabled}
              suffix="px"
              ariaLabel="背景模糊像素"
              onCommit={(backgroundBlurPx) =>
                onUpdateSettings({ backgroundBlurPx })
              }
            />
          </PropertyRow>

          <SubGroup title="背景音乐" tooltip={SHANHAIBI_TOOLTIPS.boardBackgroundMusic} defaultOpen>
            <PropertyRow
              label="音频文件"
              disabled={backgroundDisabled}
              onQuickAction={(act) => onQuickAction(act, "音频文件")}
              onReset={() => onUpdateSettings({ backgroundAudioName: "" })}
              roleDescriptor={{
                optionKey: "background-music",
                optionPaths: ["background-music"],
                valueKind: "string",
                currentValue: settings.backgroundAudioName ?? "",
                defaultValue: "",
                onApplyValue: (val) => onUpdateSettings({ backgroundAudioName: String(val ?? "") }),
              }}
            >
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <input
                  ref={bgAudioInputRef}
                  type="file"
                  accept="audio/*"
                  className="sr-only"
                  disabled={backgroundDisabled}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (!file) return
                    onUpdateSettings({ backgroundAudioName: file.name })
                    event.target.value = ""
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={backgroundDisabled}
                  className="h-6 min-w-0 flex-1 justify-between rounded-[2px] px-2 font-normal text-muted-foreground"
                  onClick={() => bgAudioInputRef.current?.click()}
                >
                  <span className={cn("truncate", settings.backgroundAudioName && "text-foreground")}>
                    {settings.backgroundAudioName || "点击选择文件"}
                  </span>
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                </Button>
                {settings.backgroundAudioName && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={backgroundDisabled}
                    aria-label="清除音频"
                    onClick={() => onUpdateSettings({ backgroundAudioName: "" })}
                  >
                    <X aria-hidden="true" />
                  </Button>
                )}
              </div>
            </PropertyRow>

            <PropertyRow
              label="音量"
              disabled={backgroundDisabled}
              onQuickAction={(act) => onQuickAction(act, "音量")}
              onReset={() =>
                onUpdateSettings({
                  backgroundAudioVolume: DEFAULT_BOARD_SETTINGS.backgroundAudioVolume,
                })
              }
              roleDescriptor={{
                optionKey: "background-music-volume",
                optionPaths: ["background-music-volume"],
                valueKind: "number",
                currentValue: settings.backgroundAudioVolume ?? 80,
                defaultValue: DEFAULT_BOARD_SETTINGS.backgroundAudioVolume ?? 80,
                onApplyValue: (val) => {
                  const n = Number(val)
                  if (Number.isFinite(n)) {
                    onUpdateSettings({ backgroundAudioVolume: Math.round(Math.max(0, Math.min(100, n))) })
                  }
                },
              }}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Slider
                  value={[settings.backgroundAudioVolume ?? 80]}
                  min={0}
                  max={100}
                  step={1}
                  disabled={backgroundDisabled}
                  aria-label="背景音乐音量"
                  className="min-w-0 flex-1"
                  onValueChange={([volume]) =>
                    onUpdateSettings({ backgroundAudioVolume: volume })
                  }
                />
              </div>
            </PropertyRow>
          </SubGroup>
        </FieldGroup>
      </InspectorSection>

      <InspectorSection
        title="封面设置"
        open={coverOpen}
        onOpenChange={setCoverOpen}
        locked={Boolean(lockedSections.cover)}
        onToggleLock={() => toggleSectionLock("cover")}
        onReset={() => {
          coverUploadSeqRef.current += 1
          setCoverUploadState({ boardId, ...IDLE_UPLOAD_UI })
          onUpdateSettings({
            coverEnabled: DEFAULT_BOARD_SETTINGS.coverEnabled,
            coverDataUrl: "",
          })
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow
            label="封面"
            disabled={coverDisabled}
            onQuickAction={(act) => onQuickAction(act, "封面")}
            onReset={() => {
              coverUploadSeqRef.current += 1
              setCoverUploadState({ boardId, ...IDLE_UPLOAD_UI })
              onUpdateSettings({ coverDataUrl: "" })
            }}
            roleDescriptor={{
              optionKey: "cover",
              optionPaths: ["cover"],
              valueKind: "string",
              currentValue: settings.coverDataUrl ?? "",
              defaultValue: "",
              onApplyValue: (val) => onUpdateSettings({ coverDataUrl: String(val ?? "") }),
            }}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <input
                ref={coverFileInputRef}
                type="file"
                accept={IMAGE_UPLOAD_ACCEPT}
                className="sr-only"
                disabled={coverDisabled || coverUploading}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ""
                  if (!file) return
                  void handleCoverFileChange(file)
                }}
              />
              <button
                type="button"
                disabled={coverDisabled || coverUploading}
                onClick={() => coverFileInputRef.current?.click()}
                className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-[2px] border border-border bg-[#0b0d12] text-muted-foreground transition-colors hover:border-ring hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                {coverUploading ? (
                  <span className="flex flex-col items-center gap-1 text-[11px]">
                    <Spinner className="size-4" aria-hidden="true" />
                    <span>正在转为 WebP...</span>
                  </span>
                ) : settings.coverDataUrl ? (
                  <img
                    src={settings.coverDataUrl}
                    alt="看板封面预览"
                    className="size-full object-cover"
                  />
                ) : null}
              </button>
              {coverError && (
                <FieldError className="text-[11px]">{coverError}</FieldError>
              )}
              {!coverError && coverSummary && settings.coverDataUrl && (
                <FieldDescription className="truncate text-[11px]">
                  {coverSummary}
                </FieldDescription>
              )}
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={coverDisabled || coverUploading}
                  className="h-7 flex-1 rounded-[2px] font-normal"
                  onClick={() => {
                    coverUploadSeqRef.current += 1
                    setCoverUploadState({ boardId, ...IDLE_UPLOAD_UI })
                    const url = onCaptureCover?.() ?? captureCanvasDataUrl()
                    if (url) {
                      onUpdateSettings({ coverDataUrl: url })
                    }
                  }}
                >
                  截屏
                </Button>
                {settings.coverDataUrl && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="清除封面"
                    disabled={coverDisabled || coverUploading}
                    onClick={() => {
                      coverUploadSeqRef.current += 1
                      setCoverUploadState({ boardId, ...IDLE_UPLOAD_UI })
                      onUpdateSettings({ coverDataUrl: "" })
                    }}
                  >
                    <X aria-hidden="true" />
                  </Button>
                )}
              </div>
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}

function LayerStyleTab({
  layer,
  isBoard,
  disabled,
  liveTransform,
  boardLayers,
  boardPixelSize,
  onSelectLayer,
  onConnectPipe,
  onUpdateLayer,
  onCaptureWidgetCover,
  editingMap2dId,
  selectedMap2dTarget,
  liveMap2dCamera,
  onCaptureMap2dCamera,
  onJumpToMap2dPreset,
  onDrillToMap2dRegion,
  onOpenMap2dImageryImport,
  onSelectMap2dTool,
}: {
  layer: EditableLayer
  isBoard: boolean
  disabled: boolean
  liveTransform?: { id: string; center: Vector; size: Vector; rotation?: number } | null
  boardLayers?: EditableLayer[]
  boardPixelSize?: [number, number]
  onSelectLayer?: (id: string) => void
  onConnectPipe?: (
    fromLayerId: string,
    toLayerId: string,
    options?: { pipeStyle?: "water" | "power" | "dual"; routeMode?: "straight" | "iso" | "iso-alt" | "ortho-h" | "ortho-v" | "curve" },
  ) => void
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  onCaptureWidgetCover?: (layerId: string) => Promise<string | undefined>
  editingMap2dId?: string | null
  selectedMap2dTarget?: Map2dSelectedTarget
  liveMap2dCamera?: { center: [number, number]; zoom: number } | null
  onCaptureMap2dCamera?: (layerId: string) => { center: [number, number]; zoom: number } | null
  onJumpToMap2dPreset?: (layerId: string, center: [number, number], zoom: number) => void
  onDrillToMap2dRegion?: (layerId: string, adcode: string, name: string) => void
  onOpenMap2dImageryImport?: (layerId: string) => void
  onSelectMap2dTool?: (tool: WhaleMap2dPlotTool) => void
}) {
  const isInsideFluid = useIsInsideFluidContainer()
  const isMap2dOuter = isBoard && layer.category === "map" && editingMap2dId !== layer.id
  const isWhaleTwinMapWidget = Boolean(
    isBoard &&
      isWhaleTwinLayer(layer) &&
      (layer.presetId === "3d-whaletwin-realistic-map" ||
        layer.presetId === "3d-whaletwin-tech-map" ||
        layer.twinScene?.nodes?.some((n) => isMap3dRootNode(n))),
  )
  const [basicOpen, setBasicOpen] = useState(true)
  const [map2dRenderOpen, setMap2dRenderOpen] = useState(true)
  const [transformOpen, setTransformOpen] = useState(!isMap2dOuter)
  const [responsiveOpen, setResponsiveOpen] = useState(!isWhaleTwinMapWidget && !isMap2dOuter)
  const [borderOpen, setBorderOpen] = useState(!isWhaleTwinMapWidget && !isMap2dOuter)
  const [bgOpen, setBgOpen] = useState(!isWhaleTwinMapWidget && !isMap2dOuter)
  const [coverOpen, setCoverOpen] = useState(!isWhaleTwinMapWidget && !isMap2dOuter)
  const [appearanceOpen, setAppearanceOpen] = useState(true)
  const [widgetConfigOpen, setWidgetConfigOpen] = useState(true)
  const [topoSectionOpen, setTopoSectionOpen] = useState(true)
  const [lockedSections, setLockedSections] = useState<Record<string, boolean>>({})
  const [whaleBgUrlMode, setWhaleBgUrlMode] = useState(false)
  const [whaleBgUrlDraft, setWhaleBgUrlDraft] = useState("")
  const whaleBgInputRef = useRef<HTMLInputElement>(null)

  const transformDisabled =
    disabled || Boolean(layer.locked) || Boolean(lockedSections.transform)
  const basicDisabled = disabled || Boolean(lockedSections.basic)
  const responsiveDisabled =
    disabled || Boolean(layer.locked) || Boolean(lockedSections.responsive)
  const borderDisabled =
    disabled || Boolean(layer.locked) || Boolean(lockedSections.border)
  const bgDisabled =
    disabled || Boolean(layer.locked) || Boolean(lockedSections.bg)
  const appearanceDisabled =
    disabled || Boolean(layer.locked) || Boolean(lockedSections.appearance)
  const widgetConfigDisabled =
    disabled || Boolean(layer.locked) || Boolean(lockedSections.widgetConfig)
  const kitConfigDisabled = disabled || Boolean(layer.locked)

  const positionAxes = isBoard ? BOARD_POSITION_AXES : SCENE_POSITION_AXES
  const sizeAxes = isBoard ? BOARD_SIZE_AXES : SCENE_SIZE_AXES
  const layerColorHex = colorHex(layer.color)
  const displayCenter = liveTransform?.id === layer.id ? liveTransform.center : layer.center
  const displaySize = liveTransform?.id === layer.id ? liveTransform.size : layer.size
  const displayRotation =
    liveTransform?.id === layer.id && liveTransform.rotation !== undefined
      ? liveTransform.rotation
      : (layer.rotation ?? 0)
  const widgetConfig: WidgetConfig = layer.widgetConfig ?? {}
  const latestWidgetConfigRef = useRef<WidgetConfig | undefined>(layer.widgetConfig)
  const latestMap2dCfgRef = useRef<ReturnType<typeof readWhaleMap2dConfig> | null>(
    layer.category === "map" ? readWhaleMap2dConfig(layer) : null,
  )
  useEffect(() => {
    latestWidgetConfigRef.current = layer.widgetConfig
    latestMap2dCfgRef.current = layer.category === "map" ? readWhaleMap2dConfig(layer) : null
  }, [layer])
  const opacityPercent = Math.round((layer.opacity ?? 1) * 100)

  const invalidCoordinates =
    positionAxes.some(
      (axis) =>
        !Number.isFinite(displayCenter[axis.index]) ||
        displayCenter[axis.index] < axis.minUnit ||
        displayCenter[axis.index] > axis.maxUnit
    ) ||
    sizeAxes.some(
      (axis) =>
        !Number.isFinite(displaySize[axis.index]) ||
        displaySize[axis.index] < axis.minUnit ||
        displaySize[axis.index] > axis.maxUnit
    )

  function updateVector(
    field: "center" | "size",
    index: 0 | 1 | 2,
    nextVal: number
  ) {
    const current = field === "center" ? displayCenter : displaySize
    if (current[index] === nextVal) return
    const next: Vector = [...current]
    next[index] = nextVal
    onUpdateLayer(layer.id, { [field]: next })
  }

  function updateWidgetConfig(patch: Partial<WidgetConfig>) {
    const next = { ...latestWidgetConfigRef.current, ...patch }
    latestWidgetConfigRef.current = next
    onUpdateLayer(layer.id, {
      widgetConfig: next,
    })
  }

  function toggleSectionLock(key: string) {
    setLockedSections((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  if (layer.kit) {
    const isTopologyLayer =
      layer.category === "topology" ||
      Boolean(layer.presetId?.startsWith("topo-")) ||
      layer.kit.familyId === "topology" ||
      Boolean(widgetConfig.topologyRole)
    const kitOpts = (layer.kit.source?.options ?? {}) as Record<string, unknown>
    const isGraphicalTopology = layer.kit.widgetType === "widget.basic.graphical"
    const topoFillHex =
      (typeof kitOpts.graphicalColor === "string" && kitOpts.graphicalColor) ||
      (typeof kitOpts["background-color"] === "string" && kitOpts["background-color"]) ||
      layer.panelBackground ||
      "#0e2948"
    const topoStrokeHex =
      (typeof kitOpts.strokeColor === "string" && kitOpts.strokeColor) ||
      (typeof kitOpts["border-color"] === "string" && kitOpts["border-color"]) ||
      layer.borderColor ||
      "#2e8fff"
    const topoTextValue =
      widgetConfig.content ??
      (typeof kitOpts.text === "string" ? kitOpts.text : undefined) ??
      layer.name ??
      ""

    const applyTopologyPatch = (
      optPatch: Record<string, unknown>,
      extra?: Partial<Omit<EditableLayer, "id">>,
    ) => {
      const derived = applyKitOptionPatch(layer, optPatch)
      onUpdateLayer(layer.id, {
        kit: derived.kit,
        color: extra?.color ?? derived.color,
        opacity: derived.opacity,
        rotation: derived.rotation,
        borderRadius: derived.borderRadius,
        borderWidth: extra?.borderWidth ?? derived.borderWidth,
        borderColor:
          extra && "borderColor" in extra
            ? (extra.borderColor ?? null)
            : (derived.borderColor ?? null),
        panelBackground:
          extra && "panelBackground" in extra
            ? (extra.panelBackground ?? null)
            : (derived.panelBackground ?? null),
        fontSize: derived.fontSize,
        category: "topology",
        presetId: layer.presetId,
        widgetConfig: {
          ...derived.widgetConfig,
          topologyRole: widgetConfig.topologyRole,
          topologyShape: widgetConfig.topologyShape,
          ...extra?.widgetConfig,
        },
        ...(extra?.name !== undefined ? { name: extra.name } : {}),
      })
    }

    return (
      <>
        {isTopologyLayer && (
          <InspectorSection
            title="拓扑节点"
            open={topoSectionOpen}
            onOpenChange={setTopoSectionOpen}
          >
            <div className="panel-body">
              <PropertyRow
                label="节点文本"
                htmlFor={`topo-text-${layer.id}`}
                disabled={kitConfigDisabled}
              >
                <Input
                  id={`topo-text-${layer.id}`}
                  value={topoTextValue}
                  disabled={kitConfigDisabled}
                  className="h-6 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => {
                    const nextText = e.target.value
                    applyTopologyPatch(
                      layer.kit?.widgetType === "widget.basic.text" ? { text: nextText } : {},
                      {
                        ...(nextText.trim() ? { name: nextText } : {}),
                        widgetConfig: { content: nextText, title: nextText },
                      },
                    )
                  }}
                />
              </PropertyRow>
              <ColorPickerRow
                id={`topo-fill-${layer.id}`}
                label="填充颜色"
                value={topoFillHex}
                fallbackHex="#0e2948"
                disabled={kitConfigDisabled}
                onChange={(hex) =>
                  applyTopologyPatch(
                    isGraphicalTopology
                      ? { graphicalColor: hex, graphicalBackground: hex, showBackground: true }
                      : { background: true, "background-color": hex },
                    { panelBackground: hex },
                  )
                }
              />
              <ColorPickerRow
                id={`topo-stroke-${layer.id}`}
                label="描边颜色"
                value={topoStrokeHex}
                fallbackHex="#2e8fff"
                disabled={kitConfigDisabled}
                onChange={(hex) => {
                  const width = Math.max(1, layer.borderWidth ?? 2)
                  applyTopologyPatch(
                    isGraphicalTopology
                      ? { strokeColor: hex, strokeWidth: width }
                      : { border: true, "border-style": "solid", "border-color": hex, "border-width": width },
                    { borderColor: hex, borderWidth: width },
                  )
                }}
              />
              <PropertyRow
                label="流动动画"
                htmlFor={`topo-flow-${layer.id}`}
                disabled={kitConfigDisabled}
              >
                <div className="flex w-full items-center gap-1.5">
                  <select
                    id={`topo-flow-${layer.id}`}
                    value={layer.widgetConfig?.topologyConnector?.flowDirection ?? "stopped"}
                    disabled={kitConfigDisabled}
                    className="h-6 flex-1 rounded-[2px] border border-border bg-background px-1 text-[11px]"
                    onChange={(e) => {
                      const flowDirection = e.target.value as "forward" | "reverse" | "stopped"
                      const prev = layer.widgetConfig?.topologyConnector ?? {}
                      const nextTopo = {
                        ...prev,
                        flowDirection,
                        flowEnabled: flowDirection !== "stopped",
                        flowSpeed: prev.flowSpeed ?? 1,
                      }
                      applyTopologyPatch(
                        { __dt_topo_conn: JSON.stringify(nextTopo) },
                        { widgetConfig: { ...layer.widgetConfig, topologyConnector: nextTopo } },
                      )
                    }}
                  >
                    <option value="stopped">停止</option>
                    <option value="forward">正向流动</option>
                    <option value="reverse">反向流动</option>
                  </select>
                  <Input
                    type="number"
                    min={0}
                    max={20}
                    step={0.5}
                    aria-label="流动速度"
                    value={layer.widgetConfig?.topologyConnector?.flowSpeed ?? 1}
                    disabled={kitConfigDisabled}
                    className="h-6 w-14 rounded-[2px] px-1 text-[11px]"
                    onChange={(e) => {
                      const speed = Math.max(0, Number(e.target.value) || 0)
                      const prev = layer.widgetConfig?.topologyConnector ?? {}
                      const nextTopo = {
                        ...prev,
                        flowSpeed: speed,
                        flowEnabled: speed > 0 && prev.flowDirection !== "stopped",
                      }
                      applyTopologyPatch(
                        { __dt_topo_conn: JSON.stringify(nextTopo) },
                        { widgetConfig: { ...layer.widgetConfig, topologyConnector: nextTopo } },
                      )
                    }}
                  />
                </div>
              </PropertyRow>
            </div>
          </InspectorSection>
        )}
        <KitConfigPanel
          key={layer.id}
          layer={layer}
          boardLayers={boardLayers}
          boardPixelSize={boardPixelSize}
          disabled={kitConfigDisabled}
          liveTransform={liveTransform}
          onUpdateLayer={
            isTopologyLayer
              ? (id, patch) =>
                  onUpdateLayer(id, {
                    ...patch,
                    category: "topology",
                    ...(layer.presetId ? { presetId: layer.presetId } : {}),
                  })
              : onUpdateLayer
          }
          onSelectLayer={onSelectLayer}
          onConnectPipe={onConnectPipe}
          onCaptureCover={onCaptureWidgetCover}
        />
      </>
    )
  }

  if ((isBoard || layer.chart) && controlForLayer(layer)) {
    return (
      <ControlConfigPanel
        key={layer.id}
        layer={layer}
        disabled={kitConfigDisabled}
        onUpdateLayer={onUpdateLayer}
        onCaptureCover={onCaptureWidgetCover}
      />
    )
  }

  if ((isBoard || layer.chart) && layer.media) {
    return (
      <MediaConfigPanel
        key={layer.id}
        layer={layer}
        disabled={kitConfigDisabled}
        onUpdateLayer={onUpdateLayer}
        onCaptureCover={onCaptureWidgetCover}
      />
    )
  }

  if ((isBoard || layer.chart) && textPresetForLayer(layer)) {
    return (
      <TextConfigPanel
        key={layer.id}
        layer={layer}
        disabled={kitConfigDisabled}
        onUpdateLayer={onUpdateLayer}
        onCaptureCover={onCaptureWidgetCover}
      />
    )
  }

  const renderWhaleTailSections = () => {
    const aspectRatioLocked = Boolean(widgetConfig.lockAspectRatio)
    const whaleBorderEnabled =
      widgetConfig.showBorder !== undefined
        ? Boolean(widgetConfig.showBorder)
        : (layer.borderWidth ?? 0) > 0 && layer.borderStyle !== "none"
    const whaleBorderBodyDisabled = borderDisabled || !whaleBorderEnabled
    const whaleBgEnabled =
      widgetConfig.showBackground !== undefined
        ? Boolean(widgetConfig.showBackground)
        : Boolean(
            layer.panelBackground ||
              layer.panelBackgroundImage ||
              (layer.panelBackgroundBlur ?? widgetConfig.backdropBlurPx ?? 0) > 0,
          )
    const whaleBgBodyDisabled = bgDisabled || !whaleBgEnabled
    const whaleBgFillMode: BoardBackgroundFillMode =
      layer.panelBackgroundFillMode ??
      (widgetConfig.backgroundFillMode === "stretch" ||
      widgetConfig.backgroundFillMode === "tile" ||
      widgetConfig.backgroundFillMode === "none"
        ? widgetConfig.backgroundFillMode
        : "tile")
    const whaleBgBlurPx = layer.panelBackgroundBlur ?? widgetConfig.backdropBlurPx ?? 0

    const commitWhaleSizeAxis = (axis: AxisSpec, displayVal: number) => {
      const nextUnit = axis.fromDisplay(displayVal)
      if (!aspectRatioLocked || sizeAxes.length < 2) {
        updateVector("size", axis.index, nextUnit)
        return
      }
      const otherAxis = sizeAxes.find((item) => item.index !== axis.index)
      const curUnit = displaySize[axis.index]
      if (!otherAxis || !Number.isFinite(curUnit) || Math.abs(curUnit) < 1e-6) {
        updateVector("size", axis.index, nextUnit)
        return
      }
      const ratio = nextUnit / curUnit
      const nextVec: Vector = [...displaySize]
      nextVec[axis.index] = nextUnit
      const rawOtherDisplay = otherAxis.toDisplay(displaySize[otherAxis.index] * ratio)
      const clampedOtherDisplay = Math.max(
        otherAxis.min,
        Math.min(otherAxis.max, otherAxis.integer ? Math.round(rawOtherDisplay) : rawOtherDisplay),
      )
      nextVec[otherAxis.index] = otherAxis.fromDisplay(clampedOtherDisplay)
      onUpdateLayer(layer.id, { size: nextVec })
    }

    return (
      <>
        {/* 2. 大小&位置（流式布局容器下隐藏） */}
        {!isInsideFluid && (
        <InspectorSection
          title="大小&位置"
          open={transformOpen}
          onOpenChange={setTransformOpen}
          locked={Boolean(lockedSections.transform)}
          onToggleLock={() => toggleSectionLock("transform")}
          onReset={() => {
            if (!transformDisabled) {
              const defaultSize = defaultBoardLayerSize(layer)
              onUpdateLayer(layer.id, {
                center: [0, 0, 0],
                rotation: 0,
                rotateX: 0,
                rotateY: 0,
                ...(defaultSize ? { size: defaultSize } : {}),
              })
            }
          }}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-1.5 [--panel-label-w:68px]">
            <PropertyRow label="组件大小" disabled={transformDisabled}>
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                  {sizeAxes.map((axis) => (
                    <ValidatedNumberInput
                      key={`size-${axis.index}`}
                      id={`layer-size-${axis.index}`}
                      value={axis.toDisplay(displaySize[axis.index])}
                      min={axis.min}
                      max={axis.max}
                      step={axis.integer ? 1 : "any"}
                      integer={axis.integer}
                      disabled={transformDisabled}
                      prefix={axis.label}
                      suffix={axis.suffix}
                      ariaLabel={`尺寸 ${axis.label}`}
                      className="[&>[data-slot=input-group-addon]]:px-0.5 [&>[data-slot=input-group-addon]]:text-[10px] [&>input]:px-0.5 [&>input]:text-[11px]"
                      onCommit={(val) => commitWhaleSizeAxis(axis, val)}
                    />
                  ))}
                </div>
                <Button
                  type="button"
                  variant={aspectRatioLocked ? "secondary" : "ghost"}
                  size="icon-xs"
                  disabled={transformDisabled}
                  aria-label="锁定宽高比"
                  title={aspectRatioLocked ? "解除宽高比锁定" : "锁定宽高比"}
                  className="size-5 shrink-0"
                  onClick={() => updateWidgetConfig({ lockAspectRatio: !aspectRatioLocked })}
                >
                  {aspectRatioLocked ? (
                    <Link2 className="size-3 text-primary" aria-hidden="true" />
                  ) : (
                    <Unlink2 className="size-3 text-muted-foreground" aria-hidden="true" />
                  )}
                </Button>
              </div>
            </PropertyRow>
            {invalidCoordinates && (
              <FieldError className="pl-[68px] text-[11px]">
                坐标或尺寸超出合法范围
              </FieldError>
            )}

            <PropertyRow label="组件位置" disabled={transformDisabled}>
              <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                {positionAxes.map((axis) => (
                  <ValidatedNumberInput
                    key={`pos-${axis.index}`}
                    id={`layer-pos-${axis.index}`}
                    value={axis.toDisplay(displayCenter[axis.index])}
                    min={axis.min}
                    max={axis.max}
                    step={axis.integer ? 1 : "any"}
                    integer={axis.integer}
                    disabled={transformDisabled}
                    prefix={axis.label}
                    suffix={axis.suffix}
                    ariaLabel={`位置 ${axis.label}`}
                    className="[&>[data-slot=input-group-addon]]:px-0.5 [&>[data-slot=input-group-addon]]:text-[10px] [&>input]:px-0.5 [&>input]:text-[11px]"
                    onCommit={(val) =>
                      updateVector("center", axis.index, axis.fromDisplay(val))
                    }
                  />
                ))}
              </div>
            </PropertyRow>

            <PropertyRow label="组件旋转" disabled={transformDisabled}>
              <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
                <ValidatedNumberInput
                  id="layer-rotate-x"
                  value={Math.round((layer.rotateX ?? 0) * 10) / 10}
                  min={-180}
                  max={180}
                  step={1}
                  disabled={transformDisabled}
                  prefix="X"
                  suffix="°"
                  ariaLabel="组件旋转 X"
                  onCommit={(rotateX) => onUpdateLayer(layer.id, { rotateX })}
                />
                <ValidatedNumberInput
                  id="layer-rotate-y"
                  value={Math.round((layer.rotateY ?? 0) * 10) / 10}
                  min={-180}
                  max={180}
                  step={1}
                  disabled={transformDisabled}
                  prefix="Y"
                  suffix="°"
                  ariaLabel="组件旋转 Y"
                  onCommit={(rotateY) => onUpdateLayer(layer.id, { rotateY })}
                />
                <ValidatedNumberInput
                  id="layer-rotation"
                  value={Math.round(displayRotation * 10) / 10}
                  min={-360}
                  max={360}
                  step={1}
                  disabled={transformDisabled}
                  prefix="Z"
                  suffix="°"
                  ariaLabel="组件旋转 Z"
                  onCommit={(rotation) => onUpdateLayer(layer.id, { rotation })}
                />
              </div>
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>
        )}

        {/* 3. 响应式布局（流式布局容器下隐藏，静态布局下五态对齐山海鲸） */}
        {!isInsideFluid && (
        <InspectorSection
          title="响应式布局"
          open={responsiveOpen}
          onOpenChange={setResponsiveOpen}
          locked={Boolean(lockedSections.responsive)}
          onToggleLock={() => toggleSectionLock("responsive")}
          onReset={() => {
            if (!responsiveDisabled) {
              updateWidgetConfig({
                fluidWidthType: "left",
                fluidHeightType: "top",
              })
            }
          }}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-1.5">
            <PropertyRow label="横向布局" htmlFor="layer-fluid-width" disabled={responsiveDisabled}>
              <Select
                value={normalizeResponsiveX(widgetConfig.fluidWidthType)}
                disabled={responsiveDisabled}
                onValueChange={(val) =>
                  updateWidgetConfig({
                    fluidWidthType: val as NonNullable<WidgetConfig["fluidWidthType"]>,
                  })
                }
              >
                <SelectTrigger
                  id="layer-fluid-width"
                  size="sm"
                  aria-label="横向布局"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SHANHAIBI_RESPONSIVE_X_OPTIONS.map(([value, label]) => (
                    <SelectItem key={value} value={value} className="text-xs">{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PropertyRow>

            <PropertyRow label="纵向布局" htmlFor="layer-fluid-height" disabled={responsiveDisabled}>
              <Select
                value={normalizeResponsiveY(widgetConfig.fluidHeightType)}
                disabled={responsiveDisabled}
                onValueChange={(val) =>
                  updateWidgetConfig({
                    fluidHeightType: val as NonNullable<WidgetConfig["fluidHeightType"]>,
                  })
                }
              >
                <SelectTrigger
                  id="layer-fluid-height"
                  size="sm"
                  aria-label="纵向布局"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SHANHAIBI_RESPONSIVE_Y_OPTIONS.map(([value, label]) => (
                    <SelectItem key={value} value={value} className="text-xs">{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>
        )}

        {/* 4. 边框设置 */}
        <InspectorSection
          title="边框设置"
          open={borderOpen}
          onOpenChange={setBorderOpen}
          locked={Boolean(lockedSections.border)}
          onToggleLock={() => toggleSectionLock("border")}
          dimmed={!whaleBorderEnabled}
          switchControl={{
            checked: whaleBorderEnabled,
            disabled: borderDisabled,
            ariaLabel: "边框设置开关",
            onCheckedChange: (checked) =>
              onUpdateLayer(layer.id, {
                borderWidth: checked
                  ? layer.borderWidth && layer.borderWidth > 0
                    ? layer.borderWidth
                    : 1
                  : layer.borderWidth ?? 0,
                borderStyle:
                  checked && layer.borderStyle === "none" ? "solid" : (layer.borderStyle ?? "solid"),
                widgetConfig: { ...widgetConfig, showBorder: checked },
              }),
          }}
          onReset={() => {
            if (!borderDisabled) {
              onUpdateLayer(layer.id, {
                borderColor: null,
                borderWidth: 0,
                borderRadius: 0,
                borderStyle: "solid",
                widgetConfig: { ...widgetConfig, showBorder: false },
              })
            }
          }}
        >
          <FieldGroup
            className={cn(
              "gap-1.5 px-2.5 py-1.5",
              whaleBorderBodyDisabled && "pointer-events-none opacity-50",
            )}
          >
            <ColorPickerRow
              id="layer-border-color"
              label="边框颜色"
              value={layer.borderColor}
              fallbackHex="#2e3a4b"
              disabled={whaleBorderBodyDisabled}
              canReset={Boolean(layer.borderColor)}
              onChange={(borderColor) =>
                onUpdateLayer(layer.id, {
                  borderColor,
                  borderWidth:
                    layer.borderWidth && layer.borderWidth > 0 ? layer.borderWidth : 1,
                })
              }
              onReset={() =>
                onUpdateLayer(layer.id, { borderColor: null, borderWidth: 0 })
              }
            />

            <PropertyRow label="边框宽度" htmlFor="layer-border-width" disabled={whaleBorderBodyDisabled}>
              <ValidatedNumberInput
                id="layer-border-width"
                value={layer.borderWidth ?? 0}
                min={0}
                max={24}
                step={0.5}
                disabled={whaleBorderBodyDisabled}
                suffix="px"
                ariaLabel="边框宽度"
                onCommit={(borderWidth) =>
                  onUpdateLayer(layer.id, { borderWidth })
                }
              />
            </PropertyRow>
            <PropertyRow label="圆角半径" htmlFor="layer-border-radius" disabled={whaleBorderBodyDisabled}>
              <ValidatedNumberInput
                id="layer-border-radius"
                value={layer.borderRadius ?? 0}
                min={0}
                max={200}
                step={1}
                integer
                disabled={whaleBorderBodyDisabled}
                suffix="px"
                ariaLabel="圆角半径"
                onCommit={(borderRadius) =>
                  onUpdateLayer(layer.id, { borderRadius })
                }
              />
            </PropertyRow>
            <PropertyRow label="边框样式" disabled={whaleBorderBodyDisabled}>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={layer.borderStyle ?? "solid"}
                disabled={whaleBorderBodyDisabled}
                className="flex-1"
                onValueChange={(value) => {
                  if (value === "solid" || value === "dashed" || value === "dotted" || value === "none") {
                    onUpdateLayer(layer.id, { borderStyle: value })
                  }
                }}
              >
                <ToggleGroupItem value="solid" className="h-6 flex-1 text-[11px]">实线</ToggleGroupItem>
                <ToggleGroupItem value="dashed" className="h-6 flex-1 text-[11px]">虚线</ToggleGroupItem>
                <ToggleGroupItem value="dotted" className="h-6 flex-1 text-[11px]">点状线</ToggleGroupItem>
                <ToggleGroupItem value="none" className="h-6 flex-1 text-[11px]">无边框</ToggleGroupItem>
              </ToggleGroup>
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        {/* 5. 背景设置 */}
        <InspectorSection
          title="背景设置"
          open={bgOpen}
          onOpenChange={setBgOpen}
          locked={Boolean(lockedSections.bg)}
          onToggleLock={() => toggleSectionLock("bg")}
          dimmed={!whaleBgEnabled}
          switchControl={{
            checked: whaleBgEnabled,
            disabled: bgDisabled,
            ariaLabel: "背景设置开关",
            onCheckedChange: (checked) =>
              onUpdateLayer(layer.id, {
                widgetConfig: { ...widgetConfig, showBackground: checked },
              }),
          }}
          onReset={() => {
            if (!bgDisabled) {
              setWhaleBgUrlMode(false)
              setWhaleBgUrlDraft("")
              onUpdateLayer(layer.id, {
                panelBackground: null,
                panelBackgroundImage: undefined,
                panelBackgroundFillMode: "tile",
                panelBackgroundBlur: 0,
                widgetConfig: {
                  ...widgetConfig,
                  showBackground: false,
                  backgroundFillMode: "tile",
                  backdropBlurPx: 0,
                },
              })
            }
          }}
        >
          <FieldGroup
            className={cn(
              "gap-2 px-2.5 py-2",
              whaleBgBodyDisabled && "pointer-events-none opacity-50",
            )}
          >
            <ColorPickerRow
              id="layer-panel-bg"
              label="背景颜色"
              value={layer.panelBackground}
              fallbackHex="#141923"
              disabled={whaleBgBodyDisabled}
              canReset={Boolean(layer.panelBackground)}
              onChange={(panelBackground) =>
                onUpdateLayer(layer.id, { panelBackground })
              }
              onReset={() => onUpdateLayer(layer.id, { panelBackground: null })}
            />

            <PropertyRow label="背景图/视频" disabled={whaleBgBodyDisabled}>
              <input
                ref={whaleBgInputRef}
                type="file"
                accept={MEDIA_UPLOAD_ACCEPT}
                className="hidden"
                onChange={async (event) => {
                  const file = event.target.files?.[0]
                  if (!file) return
                  try {
                    const mediaUrl = isVideoFile(file)
                      ? (await uploadImageAsObjectUrl(file)).objectUrl
                      : (await uploadImageAsDataUrl(file, { maxDim: 1920 })).dataUrl
                    setWhaleBgUrlMode(false)
                    onUpdateLayer(layer.id, {
                      panelBackgroundImage: mediaUrl,
                      panelBackgroundFillMode: layer.panelBackgroundFillMode ?? "tile",
                      widgetConfig: { ...widgetConfig, showBackground: true },
                    })
                  } finally {
                    event.target.value = ""
                  }
                }}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex min-w-0 items-center gap-1">
                  <Select
                    value={whaleBgUrlMode ? "__url__" : "__file__"}
                    disabled={whaleBgBodyDisabled}
                    onValueChange={(mode) => {
                      if (mode === "__url__") {
                        setWhaleBgUrlMode(true)
                        setWhaleBgUrlDraft(
                          layer.panelBackgroundImage &&
                            !layer.panelBackgroundImage.startsWith("data:")
                            ? layer.panelBackgroundImage
                            : "",
                        )
                      } else {
                        setWhaleBgUrlMode(false)
                        whaleBgInputRef.current?.click()
                      }
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="选择背景图或视频"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue>
                        {whaleBgUrlMode
                          ? "输入网络链接"
                          : layer.panelBackgroundImage
                            ? "重新选择文件"
                            : "点击选择文件"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__file__" className="text-xs">
                        点击选择文件
                      </SelectItem>
                      <SelectItem value="__url__" className="text-xs">
                        输入网络链接
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  {layer.panelBackgroundImage ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={whaleBgBodyDisabled}
                      aria-label="清除背景图或视频"
                      onClick={() => {
                        setWhaleBgUrlDraft("")
                        onUpdateLayer(layer.id, { panelBackgroundImage: undefined })
                      }}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
                {whaleBgUrlMode && (
                  <Input
                    type="url"
                    value={whaleBgUrlDraft}
                    disabled={whaleBgBodyDisabled}
                    placeholder="https://... 输入图片或视频链接"
                    aria-label="背景图或视频网络链接"
                    className="h-6 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => setWhaleBgUrlDraft(e.target.value)}
                    onBlur={() => {
                      const trimmed = whaleBgUrlDraft.trim()
                      onUpdateLayer(layer.id, {
                        panelBackgroundImage: trimmed || undefined,
                        panelBackgroundFillMode: layer.panelBackgroundFillMode ?? "tile",
                        widgetConfig: { ...widgetConfig, showBackground: true },
                      })
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.currentTarget.blur()
                      }
                    }}
                  />
                )}
              </div>
            </PropertyRow>

            <PropertyRow label="填充方式" disabled={whaleBgBodyDisabled}>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={whaleBgFillMode}
                disabled={whaleBgBodyDisabled}
                className="flex-1"
                onValueChange={(value) => {
                  if (value === "stretch" || value === "tile" || value === "none") {
                    onUpdateLayer(layer.id, {
                      panelBackgroundFillMode: value,
                      widgetConfig: { ...widgetConfig, backgroundFillMode: value },
                    })
                  }
                }}
              >
                <ToggleGroupItem value="stretch" className="h-6 flex-1 text-[11px]">拉伸</ToggleGroupItem>
                <ToggleGroupItem value="tile" className="h-6 flex-1 text-[11px]">平铺</ToggleGroupItem>
                <ToggleGroupItem value="none" className="h-6 flex-1 text-[11px]">不填充</ToggleGroupItem>
              </ToggleGroup>
            </PropertyRow>

            <PropertyRow label="背景模糊" htmlFor="layer-backdrop-blur" disabled={whaleBgBodyDisabled}>
              <ValidatedNumberInput
                id="layer-backdrop-blur"
                value={whaleBgBlurPx}
                min={0}
                max={60}
                step={1}
                integer
                disabled={whaleBgBodyDisabled}
                suffix="px"
                ariaLabel="背景模糊"
                onCommit={(blurPx) =>
                  onUpdateLayer(layer.id, {
                    panelBackgroundBlur: blurPx,
                    widgetConfig: { ...widgetConfig, backdropBlurPx: blurPx },
                  })
                }
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        {/* 6. 组件封面 (1:1 山海鲸：左列 截图 ? + 右列 预览图与通栏 截屏 按钮) */}
        <InspectorSection
          title="组件封面"
          open={coverOpen}
          onOpenChange={setCoverOpen}
          locked={Boolean(lockedSections.cover)}
          onToggleLock={() => toggleSectionLock("cover")}
          onReset={() => {
            if (!appearanceDisabled) {
              onUpdateLayer(layer.id, {
                coverDataUrl: undefined,
                widgetConfig: { ...widgetConfig, coverDataUrl: undefined },
              })
            }
          }}
        >
          <div className="flex items-start gap-2 px-2.5 py-2">
            <span className="inline-flex w-[var(--panel-label-w,76px)] shrink-0 items-center gap-1 pt-0.5 text-xs text-[var(--editor-text-regular)]">
              <span>截图</span>
              <HelpTip content={SHANHAIBI_TOOLTIPS.widgetCover} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              {widgetConfig.coverDataUrl || layer.coverDataUrl ? (
                <img
                  src={widgetConfig.coverDataUrl || layer.coverDataUrl}
                  alt="组件封面预览"
                  className="h-[72px] w-full rounded-[2px] border border-border bg-[#16181c] object-cover"
                />
              ) : (
                <div className="flex h-[72px] w-full items-center justify-center rounded-[2px] border border-border bg-[#16181c] text-[11px] text-muted-foreground">
                  暂无封面截图
                </div>
              )}
              {onCaptureWidgetCover && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={appearanceDisabled}
                  aria-label="截屏"
                  className="h-7 w-full rounded-[2px] text-xs"
                  onClick={async () => {
                    const url = await onCaptureWidgetCover(layer.id)
                    if (url) {
                      onUpdateLayer(layer.id, {
                        coverDataUrl: url,
                        widgetConfig: { ...widgetConfig, coverDataUrl: url },
                      })
                    }
                  }}
                >
                  截屏
                </Button>
              )}
              {(widgetConfig.coverDataUrl || layer.coverDataUrl) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={appearanceDisabled}
                  className="h-6 w-full rounded-[2px] text-[11px] text-muted-foreground"
                  onClick={() =>
                    onUpdateLayer(layer.id, {
                      coverDataUrl: undefined,
                      widgetConfig: { ...widgetConfig, coverDataUrl: undefined },
                    })
                  }
                >
                  清除封面
                </Button>
              )}
            </div>
          </div>
        </InspectorSection>
      </>
    )
  }

  if (isBoard && isWhaleTwinLayer(layer)) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        {/* 0. 山海鲸鲸孪生组件身份头 */}
        <div className="element-info flex flex-col gap-0.5 border-b border-border bg-background px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span
              className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground"
              title={layer.name || "3D空场景"}
            >
              {layer.name || "3D空场景"}
            </span>
            <a
              href={WHALETWIN_OFFICIAL_TUTORIAL_URL}
              target="_blank"
              rel="noreferrer"
              className="flex h-6 shrink-0 items-center rounded-[2px] bg-primary px-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              查看教程
            </a>
          </div>

          <span className="truncate text-[11px] leading-4 text-muted-foreground">
            鲸孪生 | v4.7.14
          </span>
        </div>

        {/* 1. 基本设置 */}
        <InspectorSection
          title="基本设置"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          locked={Boolean(lockedSections.basic)}
          onToggleLock={() => toggleSectionLock("basic")}
          onReset={() => {
            if (!basicDisabled) {
              const defaultName = defaultLayerPresetName(layer)
              onUpdateLayer(layer.id, {
                ...(defaultName ? { name: defaultName } : {}),
                opacity: 1,
                hidden: false,
                locked: false,
                widgetConfig: {
                  ...widgetConfig,
                  mouseThrough: false,
                  shouldLoad: true,
                },
              })
            }
          }}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-1.5">
            <PropertyRow label="不透明度" htmlFor="layer-opacity" disabled={basicDisabled}>
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Slider
                  min={0}
                  max={100}
                  step={1}
                  value={[opacityPercent]}
                  disabled={basicDisabled}
                  onValueChange={([pct]) =>
                    onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
                  }
                  className="min-w-0 flex-1"
                />
                <div className="w-16 shrink-0">
                  <ValidatedNumberInput
                    id="layer-opacity"
                    value={opacityPercent}
                    min={0}
                    max={100}
                    step={1}
                    integer
                    suffix="%"
                    disabled={basicDisabled}
                    ariaLabel="不透明度"
                    onCommit={(pct) =>
                      onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
                    }
                  />
                </div>
              </div>
            </PropertyRow>

            <PropertyRow
              label="鼠标穿透"
              tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
              htmlFor="layer-mouse-through"
              disabled={basicDisabled}
            >
              <Switch
                id="layer-mouse-through"
                size="sm"
                checked={Boolean(widgetConfig.mouseThrough)}
                disabled={basicDisabled}
                aria-label="鼠标穿透"
                onCheckedChange={(mouseThrough) => updateWidgetConfig({ mouseThrough })}
              />
            </PropertyRow>

            <PropertyRow label="是否加载" htmlFor="layer-should-load" disabled={basicDisabled}>
              <Switch
                id="layer-should-load"
                size="sm"
                checked={widgetConfig.shouldLoad !== false}
                disabled={basicDisabled}
                aria-label="是否加载"
                onCheckedChange={(shouldLoad) => updateWidgetConfig({ shouldLoad })}
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        {renderWhaleTailSections()}
      </div>
    )
  }

  if (isMap2dOuter) {
    const isOutline = isOutlineMapPreset(layer.presetId)
    const mapCfg = readWhaleMap2dConfig(layer)
    const renderPct = Math.round(Math.max(10, Math.min(100, (mapCfg.renderResolution ?? 1) * 100)))
    const mapTutorialUrl = "https://www.shanhaibi.com/docs/v1/vnhlhkfz4sy9/"
    const mapSubtitle = (() => {
      switch (layer.presetId) {
        case "map-china":
          return "中国地图V3 | v0.1.0"
        case "map-world":
          return "世界地图V3 | v0.1.0"
        case "map-usa":
          return "美国地图V3 | v0.1.0"
        case "map-custom":
          return "自定义地图V3 | v0.1.0"
        case "map-world-1":
          return "世界地图一 | v0.1.0"
        case "map-world-2":
          return "世界地图二 | v0.1.0"
        default:
          return "二维孪生 | v4.7.14"
      }
    })()

    const commitMap2dCfg = (
      updater: (prev: ReturnType<typeof readWhaleMap2dConfig>) => ReturnType<typeof readWhaleMap2dConfig>,
    ) => {
      const base = latestMap2dCfgRef.current ?? mapCfg
      const next = updater(base)
      latestMap2dCfgRef.current = next
      updateWidgetConfig(writeWhaleMap2dConfigPatch(latestWidgetConfigRef.current, next))
    }

    return (
      <div
        data-testid={isOutline ? "map2d-outline-outer-inspector" : "map2d-gis-outer-inspector"}
        className="flex w-full min-w-0 flex-col gap-px bg-background"
      >
        {/* 0. 山海鲸 2D 地图组件身份头 */}
        <div className="element-info flex flex-col gap-0.5 border-b border-border bg-background px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span
              className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground"
              title={layer.name || "电子地图"}
            >
              {layer.name || "电子地图"}
            </span>
            <a
              href={mapTutorialUrl}
              target="_blank"
              rel="noreferrer"
              className="flex h-6 shrink-0 items-center rounded-[2px] bg-primary px-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              查看教程
            </a>
          </div>
          <span className="truncate text-[11px] leading-4 text-muted-foreground">
            {mapSubtitle}
          </span>
        </div>

        {isOutline ? (
          <OutlineMapInspector
            presetId={layer.presetId}
            cfg={mapCfg}
            disabled={widgetConfigDisabled}
            outerMode={true}
            layerOpacity={layer.opacity ?? 1}
            mouseThrough={Boolean(widgetConfig.mouseThrough)}
            popupCandidates={(boardLayers ?? []).filter(
              (item) =>
                item.id !== layer.id &&
                (item.presetId === "kit-popup" ||
                  item.kit?.widgetType === "widget.group.popup" ||
                  item.name?.includes("弹窗")),
            )}
            onUpdateOpacity={(opacity) =>
              onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, opacity)) })
            }
            onUpdateMouseThrough={(mouseThrough) => updateWidgetConfig({ mouseThrough })}
            onDrillToRegion={
              onDrillToMap2dRegion
                ? (adcode, name) => onDrillToMap2dRegion(layer.id, adcode, name)
                : undefined
            }
            onCommit={commitMap2dCfg}
          />
        ) : (
          <>
            {/* 1. 基本设置 */}
            <InspectorSection
              title="基本设置"
              open={basicOpen}
              onOpenChange={setBasicOpen}
              locked={Boolean(lockedSections.basic)}
              onToggleLock={() => toggleSectionLock("basic")}
              onReset={() => {
                if (!basicDisabled) {
                  onUpdateLayer(layer.id, {
                    opacity: 1,
                    widgetConfig: { ...widgetConfig, mouseThrough: false },
                  })
                }
              }}
            >
              <FieldGroup className="gap-1.5 px-2.5 py-1.5">
                <PropertyRow label="不透明度" htmlFor="map2d-opacity" disabled={basicDisabled}>
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Slider
                      min={0}
                      max={100}
                      step={1}
                      value={[opacityPercent]}
                      disabled={basicDisabled}
                      onValueChange={([pct]) =>
                        onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
                      }
                      className="min-w-0 flex-1"
                    />
                    <div className="w-16 shrink-0">
                      <ValidatedNumberInput
                        id="map2d-opacity"
                        value={opacityPercent}
                        min={0}
                        max={100}
                        step={1}
                        integer
                        suffix="%"
                        disabled={basicDisabled}
                        ariaLabel="不透明度"
                        onCommit={(pct) =>
                          onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
                        }
                      />
                    </div>
                  </div>
                </PropertyRow>
                <PropertyRow
                  label="鼠标穿透"
                  tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
                  htmlFor="map2d-mouse-through"
                  disabled={basicDisabled}
                >
                  <Switch
                    id="map2d-mouse-through"
                    size="sm"
                    checked={Boolean(widgetConfig.mouseThrough)}
                    disabled={basicDisabled}
                    aria-label="鼠标穿透"
                    onCheckedChange={(mouseThrough) => updateWidgetConfig({ mouseThrough })}
                  />
                </PropertyRow>
              </FieldGroup>
            </InspectorSection>

            {/* 2. 渲染设置 */}
            <InspectorSection
              title="渲染设置"
              open={map2dRenderOpen}
              onOpenChange={setMap2dRenderOpen}
              onReset={() => {
                if (!widgetConfigDisabled) {
                  commitMap2dCfg((prev) => ({ ...prev, renderResolution: 1 }))
                }
              }}
            >
              <FieldGroup className="gap-1.5 px-2.5 py-1.5">
                <PropertyRow
                  label="地图渲染比例"
                  tooltip="调节电子地图画布渲染清晰度比例（10%–100%），降低比例可提升高分辨率大屏流畅度。"
                  htmlFor="map2d-render-scale"
                  disabled={widgetConfigDisabled}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Slider
                      min={10}
                      max={100}
                      step={5}
                      value={[renderPct]}
                      disabled={widgetConfigDisabled}
                      onValueChange={([pct]) =>
                        commitMap2dCfg((prev) => ({
                          ...prev,
                          renderResolution: Math.max(0.1, Math.min(1, (pct ?? 100) / 100)),
                        }))
                      }
                      className="min-w-0 flex-1"
                    />
                    <div className="w-16 shrink-0">
                      <ValidatedNumberInput
                        id="map2d-render-scale"
                        value={renderPct}
                        min={10}
                        max={100}
                        step={5}
                        integer
                        suffix="%"
                        disabled={widgetConfigDisabled}
                        ariaLabel="地图渲染比例"
                        onCommit={(pct) =>
                          commitMap2dCfg((prev) => ({
                            ...prev,
                            renderResolution: Math.max(0.1, Math.min(1, pct / 100)),
                          }))
                        }
                      />
                    </div>
                  </div>
                </PropertyRow>
              </FieldGroup>
            </InspectorSection>
          </>
        )}

        {renderWhaleTailSections()}
      </div>
    )
  }

  if (layer.category === "map" && editingMap2dId === layer.id) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <Suspense fallback={<div className="p-3 text-xs text-muted-foreground">正在加载地图属性面板…</div>}>
          <WhaleMap2dInspectorSection
            key={layer.id}
            layer={layer}
            boardLayers={boardLayers ?? []}
            disabled={widgetConfigDisabled}
            isEditing={true}
            selectedTarget={selectedMap2dTarget}
            liveCamera={liveMap2dCamera}
            hideInternalBreadcrumb={true}
            onUpdateWidgetConfig={updateWidgetConfig}
            onCaptureCamera={
              onCaptureMap2dCamera ? () => onCaptureMap2dCamera(layer.id) : undefined
            }
            onJumpToPreset={
              onJumpToMap2dPreset
                ? (center, zoom) => onJumpToMap2dPreset(layer.id, center, zoom)
                : undefined
            }
            onDrillToRegion={
              onDrillToMap2dRegion
                ? (adcode, name) => onDrillToMap2dRegion(layer.id, adcode, name)
                : undefined
            }
            onOpenImageryImport={
              onOpenMap2dImageryImport
                ? () => onOpenMap2dImageryImport(layer.id)
                : undefined
            }
            onSelectTool={onSelectMap2dTool}
          />
        </Suspense>
      </div>
    )
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      <InspectorSection
        title="基本属性"
        open={basicOpen}
        onOpenChange={setBasicOpen}
        locked={Boolean(lockedSections.basic)}
        onToggleLock={() => toggleSectionLock("basic")}
        onReset={() => {
          if (!basicDisabled) {
            const defaultName = defaultLayerPresetName(layer)
            onUpdateLayer(layer.id, {
              ...(defaultName ? { name: defaultName } : {}),
              hidden: false,
              locked: false,
              ...(isWhaleTwinLayer(layer)
                ? { widgetConfig: { ...widgetConfig, shouldLoad: true } }
                : {}),
            })
          }
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-1.5">
          <PropertyRow label="组件名称" htmlFor="layer-name-input" disabled={basicDisabled}>
            <Input
              id="layer-name-input"
              value={layer.name ?? ""}
              placeholder={isBoard ? "矩形" : "方块"}
              maxLength={120}
              disabled={basicDisabled}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(event) =>
                onUpdateLayer(layer.id, { name: event.target.value })
              }
            />
          </PropertyRow>
          <PropertyRow label="显示组件" htmlFor="layer-visible-switch" disabled={basicDisabled}>
            <Switch
              id="layer-visible-switch"
              size="sm"
              checked={!layer.hidden}
              disabled={basicDisabled}
              onCheckedChange={(visible) =>
                onUpdateLayer(layer.id, { hidden: !visible })
              }
            />
          </PropertyRow>
          <PropertyRow label="锁定组件" htmlFor="layer-locked-switch" disabled={basicDisabled}>
            <Switch
              id="layer-locked-switch"
              size="sm"
              checked={Boolean(layer.locked)}
              disabled={basicDisabled}
              onCheckedChange={(locked) => onUpdateLayer(layer.id, { locked })}
            />
          </PropertyRow>
          {isBoard && isWhaleTwinLayer(layer) && (
            <PropertyRow label="是否加载" htmlFor="layer-should-load" disabled={basicDisabled}>
              <Switch
                id="layer-should-load"
                size="sm"
                checked={widgetConfig.shouldLoad !== false}
                disabled={basicDisabled}
                aria-label="是否加载"
                onCheckedChange={(shouldLoad) => updateWidgetConfig({ shouldLoad })}
              />
            </PropertyRow>
          )}
        </FieldGroup>
      </InspectorSection>

      {!(isBoard && isInsideFluid) && (
      <InspectorSection
        title="位置与尺寸"
        open={transformOpen}
        onOpenChange={setTransformOpen}
        locked={Boolean(lockedSections.transform)}
        onToggleLock={() => toggleSectionLock("transform")}
        onReset={() => {
          if (!transformDisabled) {
            const defaultSize = isBoard ? defaultBoardLayerSize(layer) : null
            onUpdateLayer(layer.id, {
              center: [0, 0, 0],
              rotation: 0,
              ...(defaultSize ? { size: defaultSize } : {}),
              ...(isWhaleTwinLayer(layer) ? { rotateX: 0, rotateY: 0 } : {}),
            })
          }
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-1.5">
          <PropertyRow label={isBoard ? "位置" : "中心坐标（m）"} disabled={transformDisabled} stacked={!isBoard}>
            <div
              className={cn(
                "grid min-w-0 flex-1",
                isBoard ? "grid-cols-2 gap-1.5" : "grid-cols-3 gap-1"
              )}
            >
              {positionAxes.map((axis) => (
                <ValidatedNumberInput
                  key={`pos-${axis.index}`}
                  id={`layer-pos-${axis.index}`}
                  value={axis.toDisplay(displayCenter[axis.index])}
                  min={axis.min}
                  max={axis.max}
                  step={axis.integer ? 1 : "any"}
                  integer={axis.integer}
                  disabled={transformDisabled}
                  prefix={axis.label}
                  suffix={axis.suffix}
                  ariaLabel={`位置 ${axis.label}`}
                  onCommit={(val) =>
                    updateVector("center", axis.index, axis.fromDisplay(val))
                  }
                />
              ))}
            </div>
          </PropertyRow>

          <PropertyRow label={isBoard ? "尺寸" : "组件尺寸（m）"} disabled={transformDisabled} stacked={!isBoard}>
            <div
              className={cn(
                "grid min-w-0 flex-1",
                isBoard ? "grid-cols-2 gap-1.5" : "grid-cols-3 gap-1"
              )}
            >
              {sizeAxes.map((axis) => (
                <ValidatedNumberInput
                  key={`size-${axis.index}`}
                  id={`layer-size-${axis.index}`}
                  value={axis.toDisplay(displaySize[axis.index])}
                  min={axis.min}
                  max={axis.max}
                  step={axis.integer ? 1 : "any"}
                  integer={axis.integer}
                  disabled={transformDisabled}
                  prefix={axis.label}
                  suffix={axis.suffix}
                  ariaLabel={`尺寸 ${axis.label}`}
                  onCommit={(val) =>
                    updateVector("size", axis.index, axis.fromDisplay(val))
                  }
                />
              ))}
            </div>
          </PropertyRow>
          {invalidCoordinates && (
            <FieldError className="pl-[100px] text-[11px]">
              坐标或尺寸超出合法范围
            </FieldError>
          )}

          <PropertyRow label="旋转角度" htmlFor="layer-rotation" disabled={transformDisabled}>
            <ValidatedNumberInput
              id="layer-rotation"
              value={Math.round(displayRotation * 10) / 10}
              min={-360}
              max={360}
              step={1}
              disabled={transformDisabled}
              suffix="°"
              ariaLabel="旋转角度"
              onCommit={(rotation) => onUpdateLayer(layer.id, { rotation })}
            />
          </PropertyRow>

          {isBoard && isWhaleTwinLayer(layer) && (
            <>
              <PropertyRow label="3D旋转 X" htmlFor="layer-rotate-x" disabled={transformDisabled}>
                <ValidatedNumberInput
                  id="layer-rotate-x"
                  value={Math.round((layer.rotateX ?? 0) * 10) / 10}
                  min={-85}
                  max={85}
                  step={1}
                  disabled={transformDisabled}
                  suffix="°"
                  ariaLabel="3D旋转 X"
                  onCommit={(rotateX) => onUpdateLayer(layer.id, { rotateX })}
                />
              </PropertyRow>
              <PropertyRow label="3D旋转 Y" htmlFor="layer-rotate-y" disabled={transformDisabled}>
                <ValidatedNumberInput
                  id="layer-rotate-y"
                  value={Math.round((layer.rotateY ?? 0) * 10) / 10}
                  min={-85}
                  max={85}
                  step={1}
                  disabled={transformDisabled}
                  suffix="°"
                  ariaLabel="3D旋转 Y"
                  onCommit={(rotateY) => onUpdateLayer(layer.id, { rotateY })}
                />
              </PropertyRow>
            </>
          )}
        </FieldGroup>
      </InspectorSection>
      )}

      <InspectorSection
        title="外观样式"
        open={appearanceOpen}
        onOpenChange={setAppearanceOpen}
        locked={Boolean(lockedSections.appearance)}
        onToggleLock={() => toggleSectionLock("appearance")}
        onReset={() => {
          if (!appearanceDisabled) {
            onUpdateLayer(layer.id, {
              color: [0, 0.54, 1],
              opacity: 1,
              panelBackground: null,
              borderColor: null,
              borderWidth: 0,
              borderRadius: 0,
              fontSize: 14,
            })
          }
        }}
      >
        <FieldGroup className="gap-2.5 px-2.5 py-2">
          <ColorPickerRow
            id="layer-fill-color"
            label="主色 / 强调"
            value={layerColorHex}
            fallbackHex="#0089ff"
            allowGradient={false}
            disabled={appearanceDisabled}
            onChange={(hex) => {
              const options = layer.chart?.data.chart
              const chartOptions =
                options && typeof options === "object" && !Array.isArray(options)
                  ? (options as Record<string, unknown>)
                  : undefined
              const colors =
                chartOptions && Array.isArray(chartOptions.colors)
                  ? [...chartOptions.colors]
                  : undefined
              if (colors) colors[0] = hex
              onUpdateLayer(layer.id, {
                color: hexToRgb(hex),
                ...(layer.chart && colors
                  ? {
                      chart: {
                        ...layer.chart,
                        data: {
                          ...layer.chart.data,
                          chart: { ...chartOptions, colors },
                        },
                      },
                    }
                  : {}),
              })
            }}
          />

          <PropertyRow label="不透明度" htmlFor="layer-opacity" disabled={appearanceDisabled}>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Slider
                min={0}
                max={100}
                step={1}
                value={[opacityPercent]}
                disabled={appearanceDisabled}
                onValueChange={([pct]) =>
                  onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
                }
                className="min-w-0 flex-1"
              />
              <div className="w-16 shrink-0">
                <ValidatedNumberInput
                  id="layer-opacity"
                  value={opacityPercent}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  suffix="%"
                  disabled={appearanceDisabled}
                  ariaLabel="不透明度"
                  onCommit={(pct) =>
                    onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
                  }
                />
              </div>
            </div>
          </PropertyRow>

          {isBoard && isWhaleTwinLayer(layer) && (
            <>
              <PropertyRow
                label="鼠标穿透"
                tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
                htmlFor="layer-mouse-through"
                disabled={appearanceDisabled}
              >
                <Switch
                  id="layer-mouse-through"
                  size="sm"
                  checked={Boolean(widgetConfig.mouseThrough)}
                  disabled={appearanceDisabled}
                  aria-label="鼠标穿透"
                  onCheckedChange={(mouseThrough) => updateWidgetConfig({ mouseThrough })}
                />
              </PropertyRow>
              <PropertyRow
                label="组件封面"
                tooltip={SHANHAIBI_TOOLTIPS.widgetCover}
                disabled={appearanceDisabled}
                stacked
              >
                <div className="flex flex-col gap-1.5">
                  {(widgetConfig.coverDataUrl || layer.coverDataUrl) && (
                    <img
                      src={widgetConfig.coverDataUrl || layer.coverDataUrl}
                      alt="组件封面"
                      className="h-20 w-full rounded-[2px] border border-border object-cover"
                    />
                  )}
                  <div className="flex items-center gap-1.5">
                    {onCaptureWidgetCover && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={appearanceDisabled}
                        className="flex-1 rounded-[2px]"
                        onClick={async () => {
                          const url = await onCaptureWidgetCover(layer.id)
                          if (url) {
                            onUpdateLayer(layer.id, {
                              coverDataUrl: url,
                              widgetConfig: { ...widgetConfig, coverDataUrl: url },
                            })
                          }
                        }}
                      >
                        截取封面
                      </Button>
                    )}
                    {(widgetConfig.coverDataUrl || layer.coverDataUrl) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={appearanceDisabled}
                        className="rounded-[2px]"
                        onClick={() =>
                          onUpdateLayer(layer.id, {
                            coverDataUrl: undefined,
                            widgetConfig: { ...widgetConfig, coverDataUrl: undefined },
                          })
                        }
                      >
                        清除封面
                      </Button>
                    )}
                  </div>
                </div>
              </PropertyRow>
            </>
          )}

          {isBoard && (
            <>
              <ColorPickerRow
                id="layer-panel-bg"
                label="面板底色"
                value={layer.panelBackground}
                fallbackHex="#141923"
                disabled={appearanceDisabled}
                canReset={Boolean(layer.panelBackground)}
                onChange={(panelBackground) =>
                  onUpdateLayer(layer.id, { panelBackground })
                }
                onReset={() => onUpdateLayer(layer.id, { panelBackground: null })}
              />

              <ColorPickerRow
                id="layer-border-color"
                label="边框颜色"
                value={layer.borderColor}
                fallbackHex="#2e3a4b"
                disabled={appearanceDisabled}
                canReset={Boolean(layer.borderColor)}
                onChange={(borderColor) =>
                  onUpdateLayer(layer.id, {
                    borderColor,
                    borderWidth: layer.borderWidth && layer.borderWidth > 0 ? layer.borderWidth : 1,
                  })
                }
                onReset={() =>
                  onUpdateLayer(layer.id, { borderColor: null, borderWidth: 0 })
                }
              />

              <PropertyRow label="边框宽度" htmlFor="layer-border-width" disabled={appearanceDisabled}>
                <ValidatedNumberInput
                  id="layer-border-width"
                  value={layer.borderWidth ?? 0}
                  min={0}
                  max={24}
                  step={0.5}
                  disabled={appearanceDisabled}
                  suffix="px"
                  ariaLabel="边框宽度"
                  onCommit={(borderWidth) =>
                    onUpdateLayer(layer.id, { borderWidth })
                  }
                />
              </PropertyRow>
              <PropertyRow label="圆角半径" htmlFor="layer-border-radius" disabled={appearanceDisabled}>
                <ValidatedNumberInput
                  id="layer-border-radius"
                  value={layer.borderRadius ?? 0}
                  min={0}
                  max={200}
                  step={1}
                  integer
                  disabled={appearanceDisabled}
                  suffix="px"
                  ariaLabel="圆角半径"
                  onCommit={(borderRadius) =>
                    onUpdateLayer(layer.id, { borderRadius })
                  }
                />
              </PropertyRow>

              {(layer.category === "text" ||
                layer.category === "control" ||
                layer.category === "suite") && (
                <PropertyRow label="基础字号" htmlFor="layer-font-size" disabled={appearanceDisabled}>
                  <ValidatedNumberInput
                    id="layer-font-size"
                    value={layer.fontSize ?? 14}
                    min={8}
                    max={72}
                    step={1}
                    integer
                    disabled={appearanceDisabled}
                    suffix="px"
                    ariaLabel="基础字号"
                    onCommit={(fontSize) =>
                      onUpdateLayer(layer.id, { fontSize })
                    }
                  />
                </PropertyRow>
              )}
            </>
          )}
        </FieldGroup>
      </InspectorSection>

      {(isBoard || layer.chart) && (
        <InspectorSection
              title="组件配置"
              open={widgetConfigOpen}
              onOpenChange={setWidgetConfigOpen}
              locked={Boolean(lockedSections.widgetConfig)}
              onToggleLock={() => toggleSectionLock("widgetConfig")}
              onReset={() => {
                if (!widgetConfigDisabled) {
                  onUpdateLayer(layer.id, { widgetConfig: undefined })
                }
              }}
            >
              <FieldGroup className="gap-1.5 px-2.5 py-1.5">
                {(layer.presetId === "text-title" ||
                  layer.presetId === "text-kpi" ||
                  layer.presetId === "text-clock" ||
                  layer.presetId === "control-switch" ||
                  layer.category === "media" ||
                  layer.category === "map" ||
                  layer.category === "topology" ||
                  layer.category === "suite") && (
                  <PropertyRow label="标题文本" htmlFor="wc-title" disabled={widgetConfigDisabled}>
                    <Input
                      id="wc-title"
                      value={widgetConfig.title ?? ""}
                      placeholder={layer.name ?? "输入标题"}
                      disabled={widgetConfigDisabled}
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                      onChange={(e) => updateWidgetConfig({ title: e.target.value })}
                    />
                  </PropertyRow>
                )}

                {layer.category === "map" && (
                  <Suspense fallback={<div className="p-2 text-xs text-muted-foreground">正在加载地图配置…</div>}>
                    <WhaleMap2dInspectorSection
                      key={layer.id}
                      layer={layer}
                      boardLayers={boardLayers ?? []}
                      disabled={widgetConfigDisabled}
                      isEditing={editingMap2dId === layer.id}
                      selectedTarget={editingMap2dId === layer.id ? selectedMap2dTarget : null}
                      onUpdateWidgetConfig={updateWidgetConfig}
                      onCaptureCamera={
                        onCaptureMap2dCamera ? () => onCaptureMap2dCamera(layer.id) : undefined
                      }
                      onJumpToPreset={
                        onJumpToMap2dPreset
                          ? (center, zoom) => onJumpToMap2dPreset(layer.id, center, zoom)
                          : undefined
                      }
                      onDrillToRegion={
                        onDrillToMap2dRegion
                          ? (adcode, name) => onDrillToMap2dRegion(layer.id, adcode, name)
                          : undefined
                      }
                      onOpenImageryImport={
                        onOpenMap2dImageryImport
                          ? () => onOpenMap2dImageryImport(layer.id)
                          : undefined
                      }
                    />
                  </Suspense>
                )}

                {layer.presetId === "text-title" && (
                  <>
                    <PropertyRow label="副标题" htmlFor="wc-subtitle" disabled={widgetConfigDisabled}>
                  <Input
                    id="wc-subtitle"
                    value={widgetConfig.subtitle ?? ""}
                    placeholder="DIGITAL TWIN"
                    disabled={widgetConfigDisabled}
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => updateWidgetConfig({ subtitle: e.target.value })}
                  />
                </PropertyRow>
                <PropertyRow label="对齐方式" disabled={widgetConfigDisabled}>
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    size="sm"
                    value={widgetConfig.textAlign ?? "center"}
                    disabled={widgetConfigDisabled}
                    onValueChange={(value) => {
                      if (value) {
                        updateWidgetConfig({ textAlign: value as WidgetTextAlign })
                      }
                    }}
                    className="flex-1"
                  >
                    <ToggleGroupItem value="left" className="h-6 flex-1 text-[11px]">
                      左
                    </ToggleGroupItem>
                    <ToggleGroupItem value="center" className="h-6 flex-1 text-[11px]">
                      中
                    </ToggleGroupItem>
                    <ToggleGroupItem value="right" className="h-6 flex-1 text-[11px]">
                      右
                    </ToggleGroupItem>
                  </ToggleGroup>
                </PropertyRow>
              </>
            )}

            {layer.presetId === "text-kpi" && (
              <>
                <PropertyRow label="核心数值" htmlFor="wc-value" disabled={widgetConfigDisabled}>
                  <Input
                    id="wc-value"
                    value={widgetConfig.value ?? ""}
                    placeholder="12,840"
                    disabled={widgetConfigDisabled}
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => updateWidgetConfig({ value: e.target.value })}
                  />
                </PropertyRow>
                <PropertyRow label="单位" htmlFor="wc-unit" disabled={widgetConfigDisabled}>
                  <Input
                    id="wc-unit"
                    value={widgetConfig.unit ?? ""}
                    placeholder="台 / %"
                    disabled={widgetConfigDisabled}
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => updateWidgetConfig({ unit: e.target.value })}
                  />
                </PropertyRow>
                <PropertyRow label="同比趋势" htmlFor="wc-trend" disabled={widgetConfigDisabled}>
                  <Input
                    id="wc-trend"
                    value={widgetConfig.trend ?? ""}
                    placeholder="+8.4%"
                    disabled={widgetConfigDisabled}
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => updateWidgetConfig({ trend: e.target.value })}
                  />
                </PropertyRow>
              </>
            )}

            {layer.presetId === "text-marquee" && (
              <PropertyRow label="播报内容" htmlFor="wc-marquee" disabled={widgetConfigDisabled} stacked>
                <Textarea
                  id="wc-marquee"
                  rows={2}
                  value={widgetConfig.content ?? ""}
                  placeholder="请输入实时播报文本…"
                  disabled={widgetConfigDisabled}
                  className="min-h-14 rounded-[2px] px-1.5 py-1 text-xs"
                  onChange={(e) => updateWidgetConfig({ content: e.target.value })}
                />
              </PropertyRow>
            )}

            {layer.presetId === "text-clock" && (
              <PropertyRow label="时间格式" htmlFor="wc-time-format" disabled={widgetConfigDisabled}>
                <Select
                  value={widgetConfig.timeFormat ?? "YYYY-MM-DD HH:mm:ss"}
                  disabled={widgetConfigDisabled}
                  onValueChange={(timeFormat) => updateWidgetConfig({ timeFormat })}
                >
                  <SelectTrigger
                    id="wc-time-format"
                    size="sm"
                    className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="end">
                    <SelectGroup>
                      <SelectItem value="YYYY-MM-DD HH:mm:ss" className="text-xs">
                        YYYY-MM-DD HH:mm:ss
                      </SelectItem>
                      <SelectItem value="HH:mm:ss" className="text-xs">
                        HH:mm:ss
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </PropertyRow>
            )}

            {(layer.presetId === "control-tabs" || layer.presetId === "control-select") && (
              <>
                <PropertyRow label="选项列表（每行一项）" htmlFor="wc-options" disabled={widgetConfigDisabled} stacked>
                  <Textarea
                    id="wc-options"
                    rows={3}
                    value={(widgetConfig.options ?? ["选项一", "选项二", "选项三"]).join("\n")}
                    disabled={widgetConfigDisabled}
                    className="min-h-16 rounded-[2px] px-1.5 py-1 text-xs"
                    onChange={(e) =>
                      updateWidgetConfig({
                        options: e.target.value
                          .split("\n")
                          .map((item) => item.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </PropertyRow>
                <PropertyRow label="默认选中" htmlFor="wc-active-option" disabled={widgetConfigDisabled}>
                  <ValidatedNumberInput
                    id="wc-active-option"
                    value={widgetConfig.activeOption ?? 0}
                    min={0}
                    max={Math.max(0, (widgetConfig.options?.length ?? 3) - 1)}
                    step={1}
                    integer
                    disabled={widgetConfigDisabled}
                    ariaLabel="默认选中索引"
                    onCommit={(activeOption) => updateWidgetConfig({ activeOption })}
                  />
                </PropertyRow>
              </>
            )}

            {layer.presetId === "control-button" && (
              <PropertyRow label="按钮文字" htmlFor="wc-button-text" disabled={widgetConfigDisabled}>
                <Input
                  id="wc-button-text"
                  value={widgetConfig.buttonText ?? ""}
                  placeholder="确认执行"
                  disabled={widgetConfigDisabled}
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => updateWidgetConfig({ buttonText: e.target.value })}
                />
              </PropertyRow>
            )}

            {layer.presetId === "control-switch" && (
              <PropertyRow label="默认开启状态" htmlFor="wc-switch-checked" disabled={widgetConfigDisabled}>
                <Switch
                  id="wc-switch-checked"
                  size="sm"
                  checked={widgetConfig.checked ?? true}
                  disabled={widgetConfigDisabled}
                  onCheckedChange={(checked) => updateWidgetConfig({ checked })}
                />
              </PropertyRow>
            )}
          </FieldGroup>
        </InspectorSection>
      )}
    </div>
  )
}

function InteractionTabSection({
  isBoard,
  isTwin3dMode,
  selectedTwinTarget,
  activeTwinNode,
  onUpdateTwinScene,
  boardName,
  boards,
  scene,
  selectedLayer,
  states,
  boardStates,
  rules,
  dataConditions,
  disabled,
  locked,
  open,
  onOpenChange,
  onToggleLock,
  onReset,
  popoverOpen,
  onPopoverOpenChange,
  draft,
  draftError,
  onDraftChange,
  onOpenCreate,
  onOpenEdit,
  onSaveDraft,
  onAddCondition,
  onToggleRuleEnabled,
  onDuplicateRule,
  onDeleteRule,
  onTestRule,
  onBatchSetEnabled,
  onBatchDelete,
  onReplaceRules,
  pickInteractionTarget,
  hostLayers,
  ownerSlotId,
  onCommitSceneView,
  onOpenStationTour,
  objectTargets,
  onReorderRule,
  onToggleRuleOrder,
  projectParams = [],
  dataSources,
}: {
  isBoard: boolean
  isTwin3dMode: boolean
  selectedTwinTarget?: TwinSelectedTarget | null
  activeTwinNode?: TwinSceneNode
  onUpdateTwinScene?: (updater: (prev: TwinSceneDocument) => TwinSceneDocument, label?: string) => void
  boardName: string
  boards?: InspectorBoardRef[]
  scene: EditableScene
  selectedLayer: EditableLayer | null
  states: EditorStateItem[]
  boardStates?: EditorStateItem[]
  rules: InteractionRule[]
  dataConditions: InteractionDataCondition[]
  disabled: boolean
  locked: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onToggleLock: () => void
  onReset: () => void
  popoverOpen: boolean
  onPopoverOpenChange: (open: boolean) => void
  draft: InteractionDraft
  draftError: string
  onDraftChange: (updater: (prev: InteractionDraft) => InteractionDraft) => void
  onOpenCreate: () => void
  onOpenEdit: (rule: InteractionRule) => void
  onSaveDraft: () => void
  onAddCondition: (cond: Omit<InteractionDataCondition, "id">) => InteractionDataCondition
  onToggleRuleEnabled: (ruleId: string, enabled: boolean) => void
  onDuplicateRule: (rule: InteractionRule) => void
  onDeleteRule: (ruleId: string) => void
  onTestRule: (rule: InteractionRule) => void
  onBatchSetEnabled: (ruleIds: string[], enabled: boolean) => void
  onBatchDelete: (ruleIds: string[]) => void
  hostLayers?: readonly EditableLayer[]
  objectTargets: TargetCatalog
  pickInteractionTarget?: InteractionPicker
  ownerSlotId?: string
  onCommitSceneView?: (edit: SceneViewEdit) => void
  onOpenStationTour?: () => void
  onReplaceRules?: (nextRules: InteractionRule[]) => void
  onReorderRule?: (ruleId: string, direction: "up" | "down") => void
  onToggleRuleOrder?: (ruleId: string) => void
  projectParams?: readonly ProjectParamItem[]
  dataSources?: readonly DataSourceDef[]
}) {
  const [picking, setPicking] = useState<"start" | "retry" | null>(null)
  const pickVersion = useRef(0)
  const stopPicking = () => {
    pickVersion.current++
    setPicking(null)
  }
  const boardPopup = !isTwin3dMode && draft.action === "control-popup"
  const pickButton = pickInteractionTarget && (
    <Button type="button" size="icon-xs" variant="outline" aria-label="从画布拾取" title="从画布拾取"
      onClick={() => setPicking("start")}><Crosshair /></Button>
  )
  const [viewDialog, setViewDialog] = useState<{ rule?: InteractionRule } | null>(null)
  const viewLayers = isTwin3dMode ? (hostLayers ?? []) : scene.cuboids
  const viewSource = isTwin3dMode ? activeTwinNode : selectedLayer
  const ownerSlot = viewLayers.find(l => l.id === ownerSlotId)
  const canEditViews = viewSource && onCommitSceneView && (isTwin3dMode
    ? ownerSlot?.twinScene?.nodes?.some(node => node.id === viewSource.id)
    : isBoard && viewLayers.some(l => l.twinScene?.nodes?.length))
  const editAction = (rule: InteractionRule) => {
    if (rule.action === VIEW_ACTION) {
      if (canEditViews) setViewDialog({ rule })
      return
    }
    onOpenEdit(rule)
  }
  const [batchMode, setBatchMode] = useState(false)
  const [batchModalOpen, setBatchModalOpen] = useState(false)
  const [selectedRuleIds, setSelectedRuleIds] = useState<string[]>([])
  const [creatingCondition, setCreatingCondition] = useState(false)
  const [condField, setCondField] = useState("value")
  const [condOperator, setCondOperator] =
    useState<InteractionDataCondition["operator"]>("gt")
  const [condValue, setCondValue] = useState("0")

  const playable = false // Unlocked: single-line text can author all actions & target any layer property per hv3ktg
  // 山海鲸媒体图层：专属触发事件（播放态/翻页/选中）+ 媒体自定义动作
  const mediaLayer = isBoard && selectedLayer?.category === "media" && Boolean(selectedLayer.media)
  const mediaTriggerOptions = selectedLayer ? mediaTriggerOptionsFor(selectedLayer) : []
  const legacyDirectMediaActions = mediaLayer && isMediaInteractionAction(draft.action)
    ? MEDIA_INTERACTION_ACTIONS.map((action) => ({ value: action, label: MEDIA_ACTION_LABELS[action] }))
    : []
  // 山海鲸控件图层：28 类控件的专属自定义触发器与自定义动作
  const controlWidgetType = selectedLayer?.kit?.widgetType
  const isMap2dLayer =
    isBoard &&
    Boolean(
      selectedLayer?.category === "map" ||
        (controlWidgetType && controlWidgetType.includes("map") && controlWidgetType !== "widget.map.gis2d") ||
        (selectedLayer?.chart?.kind && selectedLayer.chart.kind.toLowerCase().includes("map")),
    )
  const isChartLayer = isBoard && Boolean(selectedLayer?.chart) && !isMap2dLayer
  const controlCustomTriggers = controlTriggersForWidgetType(controlWidgetType)
  const controlCustomActions = controlActionsForWidgetType(controlWidgetType)
  const controlTriggerOptions = (() => {
    if (controlCustomTriggers.length === 0) return LAYER_TRIGGER_OPTIONS
    const isButtonsMenu = controlWidgetType === "widget.group.buttons-v2"
    const seen = new Set<string>()
    const merged: { value: string; label: string }[] = []
    if (!isButtonsMenu) {
      seen.add("click")
      merged.push({ value: "click", label: "点击" })
    }
    for (const item of controlCustomTriggers) {
      if (item.value === "appear" || item.value === "disappear") continue
      if (seen.has(item.value)) continue
      seen.add(item.value)
      merged.push(item)
    }
    const commonControlTail: { value: string; label: string }[] = [
      { value: "mouseenter", label: "鼠标移入时" },
      { value: "mouseleave", label: "鼠标移出时" },
      { value: "componentEnter", label: "入场" },
      { value: "componentLeave", label: "离场" },
      { value: "custom-event", label: "接收到二次开发中的事件" },
    ]
    for (const item of commonControlTail) {
      if (seen.has(item.value)) continue
      seen.add(item.value)
      merged.push(item)
    }
    return merged
  })()
  const twin3dTriggerOptions = isTwin3dMode
    ? getTwin3dTriggerOptions(activeTwinNode, scene.nodes, selectedTwinTarget, scene.cameras)
    : []
  const baseTriggerOptions = isTwin3dMode
    ? twin3dTriggerOptions
    : mediaLayer
      ? mediaTriggerOptions
      : isMap2dLayer
        ? MAP_2D_LAYER_TRIGGER_OPTIONS
        : isChartLayer
          ? CHART_LAYER_TRIGGER_OPTIONS
          : playable
            ? LAYER_TRIGGER_OPTIONS.filter((item) =>
                POINTER_INTERACTION_TRIGGERS.some((trigger) => trigger === item.value),
              )
            : selectedLayer
              ? controlCustomTriggers.length > 0
                ? controlTriggerOptions
                : LAYER_TRIGGER_OPTIONS
              : BOARD_TRIGGER_OPTIONS
  const isDisallowedFrustumDraft =
    isTwin3dMode &&
    (draft.trigger === "frustumEnter" || draft.trigger === "frustumExit") &&
    !isFrustumTriggerAllowedForNode(activeTwinNode)
  const triggerOptions: readonly { value: string; label: string }[] =
    draft.trigger &&
    !isDisallowedFrustumDraft &&
    !baseTriggerOptions.some((opt) => opt.value === draft.trigger)
      ? [
          ...baseTriggerOptions,
          { value: draft.trigger, label: TRIGGER_LABEL_MAP[draft.trigger] ?? draft.trigger },
        ]
      : baseTriggerOptions
  const showTwinActionGroup =
    isTwin3dMode || scene.cuboids.some((layer) => isWhaleTwinLayer(layer))
  const isControlLayer = isBoard && Boolean(controlWidgetType)
  const CONTROL_ACTION_VALUES = new Set([
    "show-layer", "hide-layer", "toggle-layer",
    "set-node-opacity", "select-node", "unselect-node", "highlight-node", "camera-preset-flyto",
    "switch-state",
    "update-setting",
    "control-popup",
    "widget-custom",
    "refresh-data",
    "fullscreen-control",
    "update-param",
    "guest-logout",
    "payload-write",
    "navigate-board",
    "open-url",
    "emit-event",
    "trigger-dev-event",
    "run-script",
    "noop",
  ])
  const filteredBaseActionGroups = isControlLayer
    ? INTERACTION_ACTION_GROUPS.filter((group) => showTwinActionGroup || group.groupLabel !== "三维控制")
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => CONTROL_ACTION_VALUES.has(item.value)),
        }))
        .filter((group) => group.items.length > 0)
    : INTERACTION_ACTION_GROUPS.filter(
        (group) => showTwinActionGroup || group.groupLabel !== "三维控制",
      )
  const actionGroups = legacyDirectMediaActions.length > 0
    ? [{
        groupLabel: "媒体（兼容）",
        items: legacyDirectMediaActions,
      }, ...filteredBaseActionGroups]
    : controlCustomActions.length > 0
      ? [{
          groupLabel: "控件自定义",
          items: controlCustomActions.map((item) => ({
            value: `control-custom:${item.value}`,
            label: item.label,
          })),
        }, ...filteredBaseActionGroups]
      : isChartLayer
        ? filteredBaseActionGroups
            .map((group) => ({
              ...group,
              items: group.items.filter(
                (item) => CHART_INTERACTION_ACTION_SET.has(item.value) || item.value === draft.action,
              ),
            }))
            .filter((group) => group.items.length > 0)
        : filteredBaseActionGroups.map((group) => ({
            ...group,
            items: group.items.filter((item) =>
              playable ? PLAYABLE_LAYER_ACTIONS.some((action) => action === item.value) : true,
            ),
          }))
  const targetLayers = playable && draft.action === "update-setting"
    ? scene.cuboids.filter((layer) => interactionTextFields(layer).length > 0)
    : mediaLayer && isMediaInteractionAction(draft.action)
    // 媒体动作只能作用于带 media 的图层
    ? scene.cuboids.filter((layer) => Boolean(layer.media))
    : scene.cuboids
  const selfTargetAvailable = !playable || targetLayers.some((layer) => layer.id === selectedLayer?.id)
  const selectedTarget = draft.target === "__self__" ? selectedLayer : targetLayers.find((layer) => layer.id === draft.target)
  const settingFields = interactionTextFields(selectedTarget ?? undefined)
  const targetStateOptions: EditorStateItem[] = (() => {
    if (isTwin3dMode) {
      const stateMap = new Map<string, EditorStateItem>()
      for (const st of states) {
        stateMap.set(st.id, st)
      }
      if (!stateMap.has("default")) {
        stateMap.set("default", { id: "default", name: "默认状态", builtin: true })
      }
      const targetNode =
        draft.target && draft.target !== "__self__" && draft.target !== "__board__"
          ? (scene.nodes ?? []).find((n) => n.id === draft.target)
          : activeTwinNode
      const nodeProps = targetNode?.props ?? selectedLayer?.nodeExt
      if (nodeProps) {
        for (const [k, v] of Object.entries(nodeProps)) {
          const match = /^state:([^:]+):label$/.exec(k)
          if (match && typeof v === "string" && v.trim()) {
            const sid = match[1]!
            if (!stateMap.has(sid)) {
              stateMap.set(sid, { id: sid, name: v.trim(), builtin: sid === "default" })
            }
          }
        }
        if (Array.isArray(nodeProps.states)) {
          for (const rawSt of nodeProps.states as Array<Record<string, unknown>>) {
            const sid = typeof rawSt?.stateId === "string" ? rawSt.stateId.trim() : ""
            const sname = typeof rawSt?.label === "string" ? rawSt.label.trim() : sid
            if (sid && !stateMap.has(sid)) {
              stateMap.set(sid, { id: sid, name: sname || sid, builtin: sid === "default" })
            }
          }
        }
      }
      if (draft.targetStateId && !stateMap.has(draft.targetStateId)) {
        stateMap.set(draft.targetStateId, {
          id: draft.targetStateId,
          name: draft.targetStateId,
          builtin: false,
        })
      }
      return Array.from(stateMap.values())
    }
    if (draft.target === "__board__") {
      return boardStates && boardStates.length > 0 ? boardStates : states
    }
    if (selectedTarget) {
      const targetCompStates = getLayerComponentStates(selectedTarget)
      if (targetCompStates.length > 0) return targetCompStates
    }
    return boardStates && boardStates.length > 0 ? boardStates : states
  })()
  const actionDisabled = disabled || locked
  const chartCategoryItems = (() => {
    if (!selectedLayer?.chart) return []
    const dataRec = (selectedLayer.chart.data ?? {}) as Record<string, unknown>
    const rows = Array.isArray(dataRec.rows) ? dataRec.rows : []
    const colNames = (dataRec.chartColumnNames ?? dataRec.tBarColumnNames ?? {}) as Record<string, unknown>
    const inputCols = ((dataRec.chartInput as Record<string, unknown> | undefined)?.columns ?? {}) as Record<string, unknown>
    const fieldsObj = (dataRec.tBarFields ?? dataRec.chartFields ?? {}) as Record<string, unknown>
    const catKey =
      (typeof inputCols.name === "string" && inputCols.name) ||
      (typeof fieldsObj.category === "string" && fieldsObj.category) ||
      (typeof colNames.name === "string" && colNames.name) ||
      "name"
    const seen = new Set<string>(["all", "series", "category"])
    const items: string[] = []
    for (const row of rows) {
      if (!row || typeof row !== "object") continue
      const rec = row as Record<string, unknown>
      const rawVal = rec[catKey] ?? rec.name ?? rec.category ?? rec.label
      if (rawVal === null || rawVal === undefined) continue
      const str = String(rawVal).trim()
      if (!str || seen.has(str)) continue
      seen.add(str)
      items.push(str)
      if (items.length >= 50) break
    }
    return items
  })()

  const visibleSelectedIds = selectedRuleIds.filter((id) =>
    rules.some((rule) => rule.id === id)
  )
  const allSelected =
    rules.length > 0 && visibleSelectedIds.length === rules.length

  // 山海鲸：入场/离场动画走独立页签（编号卡片），其余触发保持分组列表
  const [eventTab, setEventTab] = useState<"enter" | "leave">("enter")
  // 图表预设的交互以 event 字段存储（componentEnter/componentLeave），套件导入规则用 appear/disappear
  const ruleTrigger = (rule: InteractionRule) =>
    (rule as InteractionRule & { event?: string }).event ?? rule.trigger
  const isEnterTrigger = (trigger: string) =>
    trigger === "componentEnter" || trigger === "appear"
  const isLeaveTrigger = (trigger: string) =>
    trigger === "componentLeave" || trigger === "disappear"
  const entranceRules = rules.filter((rule) => isEnterTrigger(ruleTrigger(rule)))
  const leaveRules = rules.filter((rule) => isLeaveTrigger(ruleTrigger(rule)))
  const otherRules = rules.filter((rule) => {
    const trigger = ruleTrigger(rule)
    return !isEnterTrigger(trigger) && !isLeaveTrigger(trigger)
  })
  const effectiveEventTab: "enter" | "leave" =
    eventTab === "enter" && entranceRules.length === 0 && leaveRules.length > 0
      ? "leave"
      : eventTab === "leave" && leaveRules.length === 0 && entranceRules.length > 0
        ? "enter"
        : eventTab

  const groupedTriggers: { trigger: string; items: InteractionRule[] }[] = []
  for (const rule of otherRules) {
    const trigger = ruleTrigger(rule)
    const existing = groupedTriggers.find((g) => g.trigger === trigger)
    if (existing) {
      existing.items.push(rule)
    } else {
      groupedTriggers.push({ trigger, items: [rule] })
    }
  }

  function handleSaveCondition() {
    const field = condField.trim() || "value"
    const value = condValue.trim() || "0"
    const opLabel =
      CONDITION_OPERATOR_OPTIONS.find((op) => op.value === condOperator)?.label ??
      condOperator
    const created = onAddCondition({
      name: `${field} ${opLabel} ${value}`,
      field,
      operator: condOperator,
      value,
    })
    onDraftChange((d) => ({ ...d, dataConditionId: created.id }))
    setCreatingCondition(false)
  }

  function resolveTargetLabel(target: string): string {
    if (!target) return ""
    if (target === "__self__") return "当前组件"
    if (target === "__board__") return boardName
    if (target === "__all__") return "全部匹配动效"
    if (target.includes("::")) {
      const sepIdx = target.indexOf("::")
      const slotId = target.slice(0, sepIdx).trim()
      const nodeId = target.slice(sepIdx + 2).trim()
      const slotLayer = scene.cuboids.find((item) => item.id === slotId)
      const subNode = slotLayer?.twinScene?.nodes?.find((item) => item.id === nodeId)
      const slotName = slotLayer?.name?.trim() || slotId
      const nodeName =
        nodeId === "__all__" ? "全部匹配动效" : subNode?.name?.trim() || nodeId
      return slotLayer ? `${slotName} · ${nodeName}` : nodeName
    }
    const foundLayer = scene.cuboids.find((item) => item.id === target)
    if (foundLayer) {
      return foundLayer.name?.trim() || (isBoard ? "矩形" : "方块")
    }
    const foundNode = scene.nodes?.find((item) => item.id === target)
    if (foundNode) {
      return foundNode.name?.trim() || foundNode.id
    }
    for (const layer of scene.cuboids) {
      const subNode = layer.twinScene?.nodes?.find((item) => item.id === target)
      if (subNode) return subNode.name?.trim() || subNode.id
      const subCam = layer.twinScene?.cameras?.find((item) => item.id === target)
      if (subCam) return subCam.name?.trim() || subCam.id
    }
    const foundCam = scene.cameras?.find((item) => item.id === target)
    if (foundCam) {
      return foundCam.name?.trim() || foundCam.id
    }
    const foundBoard = boards?.find((item) => item.id === target)
    if (foundBoard) return foundBoard.name
    return target
  }

  function parseMarkerViewDraftPayload(
    rawPayload: string | undefined,
    fallbackTarget?: string,
  ): {
    isJson: boolean
    markerId: string
    distance: number
    alpha: number
    beta: number
    durationSec: number
    switchMode: "fly" | "instant"
    slotId?: string
  } {
    const trimmed = (rawPayload ?? "").trim()
    const cleanTarget =
      fallbackTarget && fallbackTarget !== "__board__" && fallbackTarget !== "__self__"
        ? fallbackTarget
        : ""
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return {
            isJson: true,
            markerId:
              typeof parsed.markerId === "string" && parsed.markerId.trim()
                ? parsed.markerId.trim()
                : cleanTarget,
            distance:
              typeof parsed.distance === "number" && Number.isFinite(parsed.distance)
                ? parsed.distance
                : 100,
            alpha:
              typeof parsed.alpha === "number" && Number.isFinite(parsed.alpha)
                ? parsed.alpha
                : 0,
            beta:
              typeof parsed.beta === "number" && Number.isFinite(parsed.beta)
                ? parsed.beta
                : 75,
            durationSec:
              typeof parsed.durationSec === "number" && Number.isFinite(parsed.durationSec)
                ? parsed.durationSec
                : 1,
            switchMode: parsed.switchMode === "instant" ? "instant" : "fly",
            ...(typeof parsed.slotId === "string" && parsed.slotId.trim()
              ? { slotId: parsed.slotId.trim() }
              : {}),
          }
        }
      } catch {
        // fall through to plain string
      }
    }
    return {
      isJson: false,
      markerId: trimmed || cleanTarget,
      distance: 100,
      alpha: 0,
      beta: 75,
      durationSec: 1,
      switchMode: "fly",
    }
  }

  function formatRuleSubtitle(rule: InteractionRule): string {
    if (rule.action === VIEW_ACTION) {
      const scopedRule = ownerSlot ? { ...rule, target: ownerSlot.id } : rule
      const view = sceneViewForRule(viewLayers, scopedRule)
      if (!view) return "场景视图已失效，请重新绑定"
      const missing = missingViewTargets(viewLayers, scopedRule.target, view)
      return "切换场景视图 · " + view.name + (missing.length ? " · " + missing.length + " 项已失效" : "")
    }
    const actionLabel = ACTION_LABEL_MAP[rule.action] ?? rule.action
    if (rule.action === "switch-state") {
      const targetLayer =
        rule.target === "__board__"
          ? null
          : rule.target === "__self__"
            ? selectedLayer
            : scene.cuboids.find((item) => item.id === rule.target) ?? null
      const normalizedTargetState = rule.targetStateId || "default"
      const targetStatesList = targetLayer
        ? getLayerComponentStates(targetLayer)
        : (boardStates && boardStates.length > 0 ? boardStates : states)
      const stateName =
        targetStatesList.find((s) => s.id === normalizedTargetState)?.name ||
        states.find((s) => s.id === rule.targetStateId)?.name ||
        (isTwin3dMode ? rule.targetStateId || "默认状态" : "默认状态")
      const targetName = resolveTargetLabel(rule.target)
      return targetName
        ? `${actionLabel} · ${targetName} → ${stateName}`
        : `${actionLabel} · ${stateName}`
    }
    if (rule.action === "switch-camera" || rule.action === "camera-preset-flyto") {
      const parsed = parseCameraActionTarget(rule)
      const camera = twinCameras.find(c => c.id === parsed.cameraId)
      const preset = camera?.presets?.find(p => p.id === parsed.presetId)
      const cameraName = camera ? camera.name || camera.id : "相机已失效"
      const presetName = preset ? preset.name || preset.id : parsed.presetId ? "视角已失效" : ""
      return [actionLabel, cameraName, presetName].filter(Boolean).join(" · ")
    }
    if (
      rule.action === "select-marker" ||
      rule.action === "deselect-marker" ||
      rule.action === "switch-marker-view"
    ) {
      if (
        rule.action === "switch-marker-view" &&
        (rule.actionPayload ?? "").trim().startsWith("{")
      ) {
        const parsedView = parseMarkerViewDraftPayload(rule.actionPayload, rule.target)
        const resolvedLabel =
          (parsedView.markerId ? resolveTargetLabel(parsedView.markerId) : "") ||
          resolveTargetLabel(rule.target)
        const angleBadge = `(${parsedView.distance}m, ${parsedView.beta}°)`
        return resolvedLabel
          ? `${actionLabel} · ${resolvedLabel} ${angleBadge}`
          : `${actionLabel} ${angleBadge}`
      }
      const markerLabel = rule.actionPayload || resolveTargetLabel(rule.target)
      return markerLabel ? `${actionLabel} · ${markerLabel}` : actionLabel
    }
    if (isTwin3dMode && rule.action === "control-popup") {
      const panelLabel = rule.target || "3D弹窗"
      return [actionLabel, panelLabel, rule.actionPayload].filter(Boolean).join(" · ")
    }
    if (rule.action === "navigate-board" && rule.target) {
      return `${actionLabel} · ${resolveTargetLabel(rule.target)}`
    }
    if (rule.action === "open-url" && rule.actionPayload) {
      return `${actionLabel} · ${rule.actionPayload}`
    }
    if (playable && rule.action === "update-setting") {
      const target = rule.target === "__self__" ? selectedLayer : scene.cuboids.find((layer) => layer.id === rule.target)
      const field = interactionTextFields(target ?? undefined).find((option) => option.value === rule.settingField)
      return ["修改文本", resolveTargetLabel(rule.target), field?.label].filter(Boolean).join(" · ")
    }
    if (isVisibilityAction(rule.action) || rule.action === "control-popup") {
      const name = rule.target === "__self__" ? "当前对象" : objectTargets.display(rule.target)
      return `${actionLabel} · ${name}`
    }
    if (
      (rule.action === "emit-event" || rule.action === "trigger-dev-event") &&
      rule.eventName
    ) {
      return `${actionLabel} · ${rule.eventName}`
    }
    if (rule.action === "focus-object-view") {
      const targetName = resolveTargetLabel(rule.target)
      return targetName ? `${actionLabel} · ${targetName}` : actionLabel
    }
    if (isTwin3dFxAction(rule.action)) {
      const targetName = resolveTargetLabel(rule.target)
      const parsedFx = parseTwin3dFxActionTarget(rule)
      const detail =
        rule.action === "animation-go-frame" && parsedFx.frame !== undefined
          ? `第 ${parsedFx.frame} 帧`
          : rule.action === "animation-play" && parsedFx.mode
            ? parsedFx.mode
            : rule.action === "set-node-opacity"
              ? (() => {
                  const trimmed = parsedFx.rawPayload.trim()
                  const n = trimmed === "" ? 100 : Number(trimmed)
                  if (!Number.isFinite(n)) return ""
                  const pct = n > 0 && n < 1 ? Math.round(n * 100) : Math.max(0, Math.min(100, Math.round(n)))
                  return `${pct}%`
                })()
              : rule.action === "highlight-node" && parsedFx.rawPayload.trim().startsWith("#")
                ? parsedFx.rawPayload.trim()
                : ""
      return [actionLabel, targetName, detail].filter(Boolean).join(" · ")
    }
    return actionLabel
  }

  const isTwinSpecialAction =
    draft.action === "switch-camera" ||
    draft.action === "camera-preset-flyto" ||
    draft.action === "focus-object-view" ||
    draft.action === "select-marker" ||
    draft.action === "deselect-marker" ||
    draft.action === "switch-marker-view" ||
    isTwin3dFxAction(draft.action) ||
    (isTwin3dMode && (draft.action === "control-popup" || draft.action === "switch-state"))

  const showTargetWidgetPicker = isTwinSpecialAction
    ? false
    : playable
      ? ["update-setting", "show-layer", "hide-layer", "toggle-layer", "control-popup"].includes(draft.action)
      : (
      draft.action === "switch-state" ||
      draft.action === "update-setting" ||
      draft.action === "show-layer" ||
      draft.action === "hide-layer" ||
      draft.action === "toggle-layer" ||
      draft.action === "control-popup" ||
      draft.action === "widget-custom" ||
      draft.action === "control-carousel" ||
      draft.action === "refresh-data" ||
      draft.action === "fullscreen-control" ||
      draft.action === "update-param" ||
      draft.action === "payload-write" ||
      draft.action === "clear-payload")

  const whaleLayersOnBoard = isTwin3dMode
    ? []
    : scene.cuboids.filter((layer) => isWhaleTwinLayer(layer) && Boolean(layer.twinScene))
  const multiWhaleSlots = whaleLayersOnBoard.length > 1

  const twinCameras = (() => {
    const out: Array<NonNullable<typeof scene.cameras>[number]> = []
    const seen = new Set<string>()
    for (const cam of scene.cameras ?? []) {
      if (!seen.has(cam.id)) {
        seen.add(cam.id)
        out.push(cam)
      }
    }
    for (const wl of whaleLayersOnBoard) {
      for (const cam of wl.twinScene?.cameras ?? []) {
        if (!seen.has(cam.id)) {
          seen.add(cam.id)
          out.push(
            multiWhaleSlots
              ? { ...cam, name: `${wl.name || wl.id} · ${cam.name || cam.id}` }
              : cam,
          )
        }
      }
    }
    return out
  })()

  const twinScopedNodes = (() => {
    const out: Array<{
      slotId: string
      slotName: string
      targetValue: string
      displayLabel: string
      node: TwinSceneNode
    }> = []
    for (const n of scene.nodes ?? []) {
      out.push({
        slotId: "",
        slotName: "",
        targetValue: n.id,
        displayLabel: n.name || n.id,
        node: n,
      })
    }
    for (const wl of whaleLayersOnBoard) {
      const sName = wl.name?.trim() || wl.id
      for (const n of wl.twinScene?.nodes ?? []) {
        out.push({
          slotId: wl.id,
          slotName: sName,
          targetValue: `${wl.id}::${n.id}`,
          displayLabel: multiWhaleSlots ? `${sName} · ${n.name || n.id}` : n.name || n.id,
          node: n,
        })
      }
    }
    return out
  })()

  const twinMarkerEntries = twinScopedNodes.filter((entry) => entry.node.kind === "marker")
  const twinSelectableSceneNodes = twinScopedNodes
    .filter(
      ({ node: n }) =>
        !n.id.startsWith("__cam_meta_") &&
        n.id !== "__scene_meta__" &&
        n.id !== "__sky_meta__" &&
        n.props?.kitPieceType !== "walk-patrol" &&
        !n.props?.isBuiltinGroup &&
        n.kind !== "panorama" &&
        n.kind !== "pathAnimation",
    )
    .map((entry) => ({
      id: entry.targetValue,
      name: entry.displayLabel,
      rawNodeId: entry.node.id,
    }))

  const twinFxTargetEntries = twinScopedNodes.filter(({ node: n }) => {
    if (
      n.id.startsWith("__cam_meta_") ||
      n.id === "__scene_meta__" ||
      n.id === "__sky_meta__" ||
      n.props?.isBuiltinGroup
    ) {
      return false
    }
    switch (draft.action) {
      case "enable-layer-animation":
      case "disable-layer-animation":
      case "recover-layer-animation":
        return n.kind === "layerAnimation"
      case "enable-boom-animation":
      case "disable-boom-animation":
        return n.kind === "explodeAnimation"
      case "reset-particle":
        return n.kind === "particleSystem"
      case "reset-physics":
        return Boolean(
          n.physics?.enabled ||
            n.props?.enablePhysics ||
            n.props?.["enable-physics"] ||
            n.props?.physicsEnabled ||
            n.kind === "gltfModel" ||
            n.kind === "primitive",
        )
      case "shallow-water-start":
      case "shallow-water-pause":
      case "shallow-water-reset":
      case "shallow-water-capture-gis":
        return n.kind === "shallowWater"
      case "select-node":
      case "unselect-node":
      case "set-node-opacity":
      case "highlight-node":
        return (
          n.props?.kitPieceType !== "pbr-material-proxy" &&
          n.props?.kitPieceType !== "terrain-material-layer" &&
          n.kind !== "panorama"
        )
      case "animation-play":
      case "animation-go-frame":
        return (
          n.kind === "pathAnimation" ||
          n.kind === "carouselAnimation" ||
          n.kind === "gltfModel" ||
          n.props?.kitPieceType === "animation" ||
          n.props?.kitPieceType === "animation-player"
        )
      default:
        return false
    }
  })

  const twinPopupPanelUids = (() => {
    const uids = new Set<string>()
    for (const { node } of twinScopedNodes) {
      const uid =
        node.popup?.panelUid?.trim() ||
        (typeof node.props?.["mark-panel-uid"] === "string"
          ? node.props["mark-panel-uid"].trim()
          : "")
      if (uid) uids.add(uid)
    }
    return Array.from(uids)
  })()
  const cameraTarget = draft.action === "switch-camera" || draft.action === "camera-preset-flyto"
    ? parseCameraActionTarget(draft) : undefined
  const activeCameraForSwitch = twinCameras.find(c => c.id === cameraTarget?.cameraId)

  return (
    <InspectorSection
      title="交互设置"
      open={open}
      onOpenChange={onOpenChange}
      locked={locked}
      onToggleLock={onToggleLock}
      onReset={() => {
        setBatchMode(false)
        setSelectedRuleIds([])
        onReset()
      }}
    >
      <div className="flex flex-col gap-2 px-2.5 pt-2.5 pb-2">
        {onOpenStationTour && selectedLayer && !selectedLayer.twinScene && (
          <Button size="sm" variant="outline" type="button" className="text-xs"
            disabled={actionDisabled} onClick={onOpenStationTour}>巡航时间轴</Button>
        )}
        {canEditViews && viewSource && onCommitSceneView && <>
          <Button size="sm" variant="outline" type="button" className="text-xs"
            disabled={actionDisabled} onClick={() => setViewDialog({})}>
            <Plus data-icon="inline-start" /> 场景视图
          </Button>
          {viewDialog && <SceneViewDialog layers={viewLayers} source={viewSource} ownerSlotId={ownerSlotId}
            rules={rules} editing={viewDialog.rule} onClose={() => setViewDialog(null)}
            onCommit={onCommitSceneView} />}
        </>}
        <Popover
          open={popoverOpen}
          onOpenChange={(next) => {
            if (!next) stopPicking()
            if (!next) setCreatingCondition(false)
            onPopoverOpenChange(next)
          }}
        >
          <PopoverAnchor asChild>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="default"
                disabled={actionDisabled}
                className="h-8 flex-1 rounded-[2px] bg-primary text-xs font-medium text-primary-foreground hover:bg-primary/90"
                onClick={() => {
                  setCreatingCondition(false)
                  onOpenCreate()
                }}
              >
                <Plus data-icon="inline-start" aria-hidden="true" />
                添加交互
              </Button>
              <Button
                type="button"
                variant={batchModalOpen || batchMode ? "secondary" : "outline"}
                disabled={actionDisabled}
                aria-label="批量设置交互"
                title="批量设置交互"
                className="h-8 w-11 shrink-0 rounded-[2px] border-input bg-background"
                onClick={() => {
                  if (onReplaceRules) {
                    setBatchModalOpen(true)
                  } else {
                    setBatchMode((v) => !v)
                    setSelectedRuleIds([])
                  }
                }}
              >
                <SquarePen aria-hidden="true" />
              </Button>
            </div>
          </PopoverAnchor>

          <PopoverContent
            side="left"
            align="start"
            sideOffset={0}
            sticky="always"
            collisionPadding={10}
            style={picking ? { opacity: 0, pointerEvents: "none" } : undefined}
            onEscapeKeyDown={event => {
              if (picking) {
                event.preventDefault()
                stopPicking()
              }
            }}
            onPointerDownOutside={(event) => {
              if (picking) event.preventDefault()
              const target = event.target as HTMLElement | null
              if (target?.closest('[data-slot="select-content"]')) {
                event.preventDefault()
              }
            }}
            className="relative max-h-[var(--radix-popover-content-available-height)] w-[380px] max-w-[95vw] gap-0 overflow-y-auto rounded-[4px] border border-input bg-background p-0 shadow-2xl"
          >
            {popoverOpen && picking && createPortal(
              <button type="button" className="fixed inset-0 z-[200] cursor-crosshair bg-transparent"
                aria-label="点击画布拾取目标，按 Esc 取消"
                onPointerDown={e => e.preventDefault()}
                onClick={async e => {
                  const version = ++pickVersion.current
                  const id = await pickInteractionTarget?.(e.clientX, e.clientY, boardPopup)?.catch(() => undefined)
                  if (pickVersion.current !== version) return
                  const target = id && resolveInteractionTarget(objectTargets, { action: draft.action, target: id })
                  if (!target) {
                    setPicking("retry")
                    return
                  }
                  onDraftChange(prev => ({ ...prev, target }))
                  stopPicking()
                }}>
                <span className="absolute top-16 left-1/2 -translate-x-1/2 rounded-md border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-md">
                  {picking === "retry" ? "未命中可用目标，请重新点选" : "点击画布中的目标"} · Esc 取消
                </span>
              </button>, document.body)}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-3 -right-[6px] size-3 rotate-45 border-t border-r border-input bg-background"
            />

            <div className="px-5 pt-4 pb-3.5">
              <div className="mb-3 flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Diamond className="size-3.5 text-foreground" aria-hidden="true" />
                <span>名称</span>
              </div>
              <Field
                orientation="horizontal"
                className="*:data-[slot=field-label]:flex-none"
              >
                <FieldLabel
                  htmlFor="interact-rule-name"
                  className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                >
                  名称
                </FieldLabel>
                <Input
                  id="interact-rule-name"
                  placeholder="默认名称"
                  value={draft.name}
                  maxLength={80}
                  className="h-8 min-w-0 flex-1 rounded-[2px] border-input bg-background px-2.5 text-xs"
                  onChange={(event) =>
                    onDraftChange((d) => ({ ...d, name: event.target.value }))
                  }
                />
              </Field>
            </div>

            <Separator />

            <div className="px-5 py-3.5">
              <div className="mb-3 flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Zap className="size-3.5 text-foreground" aria-hidden="true" />
                <span>事件</span>
              </div>
              <FieldGroup className="gap-3">
                <Field
                  orientation="horizontal"
                  className="*:data-[slot=field-label]:flex-none"
                >
                  <FieldLabel
                    htmlFor="interact-trigger-select"
                    className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                  >
                    触发
                  </FieldLabel>
                  <Select
                    value={draft.trigger}
                    onValueChange={(trigger) =>
                      onDraftChange((d) => ({ ...d, trigger }))
                    }
                  >
                    <SelectTrigger
                      id="interact-trigger-select"
                      className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        {triggerOptions.map((option) => (
                          <SelectItem
                            key={option.value}
                            value={option.value}
                            className="text-xs"
                          >
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>

                {mediaLayer && draft.trigger === "click" && selectedLayer?.media?.kind === "image" && (
                  <Field
                    orientation="horizontal"
                    className="*:data-[slot=field-label]:flex-none"
                  >
                    <div className="w-[72px] shrink-0" />
                    <label
                      htmlFor="interact-media-exclude-transparent"
                      className="flex cursor-pointer items-center gap-2 text-xs text-card-foreground"
                    >
                      <Checkbox
                        id="interact-media-exclude-transparent"
                        checked={draft.excludeTransparent === true}
                        disabled={actionDisabled}
                        onCheckedChange={(checked) =>
                          onDraftChange((d) => ({ ...d, excludeTransparent: checked === true }))
                        }
                      />
                      <span>排除空白区域</span>
                    </label>
                  </Field>
                )}

                {mediaLayer && draft.trigger === "audioNodeReached" && selectedLayer?.media?.kind === "audio" && (
                  <Field
                    orientation="horizontal"
                    className="*:data-[slot=field-label]:flex-none"
                  >
                    <FieldLabel
                      htmlFor="interact-audio-node-name"
                      className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                    >
                      节点名称
                    </FieldLabel>
                    <Select
                      value={draft.audioNodeName || selectedLayer.media.audioNodes?.[0]?.name || ""}
                      disabled={actionDisabled}
                      onValueChange={(audioNodeName) =>
                        onDraftChange((d) => ({ ...d, audioNodeName }))
                      }
                    >
                      <SelectTrigger
                        id="interact-audio-node-name"
                        aria-label="节点名称"
                        className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                      >
                        <SelectValue placeholder="请选择节点..." />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          {(selectedLayer.media.audioNodes && selectedLayer.media.audioNodes.length > 0
                            ? selectedLayer.media.audioNodes
                            : [{ id: "node-1", name: "节点1", timeSec: 0 }]
                          ).map((node) => (
                            <SelectItem key={node.id} value={node.name} className="text-xs">
                              {node.name} ({node.timeSec}秒)
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}

                {!mediaLayer && (draft.trigger === "click" || draft.trigger === "dblclick" || draft.trigger === "element-click") && (
                  <>
                    {isChartLayer && draft.trigger === "click" ? (
                      <Field
                        orientation="horizontal"
                        className="*:data-[slot=field-label]:flex-none"
                      >
                        <FieldLabel
                          htmlFor="interact-click-target"
                          className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                        >
                          点击对象
                        </FieldLabel>
                        <Select
                          value={draft.chartClickObject ?? "element"}
                          disabled={actionDisabled}
                          onValueChange={(value) =>
                            onDraftChange((d) => ({
                              ...d,
                              chartClickObject: value as "element" | "component",
                              ...(value === "element" && !d.allItems ? { allItems: "all" } : {}),
                            }))
                          }
                        >
                          <SelectTrigger
                            id="interact-click-target"
                            className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                          >
                            <SelectValue placeholder="请选择..." />
                          </SelectTrigger>
                          <SelectContent position="popper" align="end">
                            <SelectGroup>
                              <SelectItem value="element" className="text-xs">组件内元素</SelectItem>
                              <SelectItem value="component" className="text-xs">组件</SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>
                    ) : draft.trigger !== "element-click" ? (
                      <Field
                        orientation="horizontal"
                        className="*:data-[slot=field-label]:flex-none"
                      >
                        <FieldLabel
                          htmlFor="interact-click-target"
                          className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                        >
                          点击对象
                        </FieldLabel>
                        <Select
                          value={draft.target || "__self__"}
                          disabled={actionDisabled}
                          onValueChange={(value) =>
                            onDraftChange((d) => ({ ...d, target: value }))
                          }
                        >
                          <SelectTrigger
                            id="interact-click-target"
                            className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                          >
                            <SelectValue placeholder="请选择..." />
                          </SelectTrigger>
                          <SelectContent position="popper" align="end">
                            <SelectGroup>
                              <SelectItem value="__self__" className="text-xs">当前组件</SelectItem>
                              {targetLayers.map((layer) => (
                                <SelectItem key={layer.id} value={layer.id} className="text-xs">
                                  {layer.name ?? layer.id}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>
                    ) : null}
                    {!(isChartLayer && draft.trigger === "click" && draft.chartClickObject === "component") ? (
                      <>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-all-items"
                            className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                          >
                            {draft.trigger === "element-click" ? "点击对象" : "所有项"}
                          </FieldLabel>
                          <Select
                            value={draft.allItems || (draft.trigger === "element-click" || isChartLayer ? "all" : "")}
                            disabled={actionDisabled}
                            onValueChange={(value) =>
                              onDraftChange((d) => ({ ...d, allItems: value }))
                            }
                          >
                            <SelectTrigger
                              id="interact-all-items"
                              className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                            >
                              <SelectValue placeholder="请选择..." />
                            </SelectTrigger>
                            <SelectContent position="popper" align="end">
                              <SelectGroup>
                                <SelectItem value="all" className="text-xs">所有项</SelectItem>
                                {chartCategoryItems.map((cat) => (
                                  <SelectItem key={cat} value={cat} className="text-xs">
                                    {cat}
                                  </SelectItem>
                                ))}
                                <SelectItem value="series" className="text-xs">按系列</SelectItem>
                                <SelectItem value="category" className="text-xs">按类目</SelectItem>
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        </Field>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-cancel-trigger"
                            className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                          >
                            取消时触发
                          </FieldLabel>
                          <Switch
                            id="interact-cancel-trigger"
                            size="sm"
                            checked={draft.cancelTrigger === true}
                            disabled={actionDisabled}
                            onCheckedChange={(value) =>
                              onDraftChange((d) => ({ ...d, cancelTrigger: value }))
                            }
                          />
                        </Field>
                      </>
                    ) : null}
                  </>
                )}
                {draft.trigger === "data-condition" && (
                  <>
                    <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-data-condition-select"
                        className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                      >
                        数据条件
                      </FieldLabel>
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <Select
                          value={draft.dataConditionId}
                          onValueChange={(dataConditionId) =>
                            onDraftChange((d) => ({ ...d, dataConditionId }))
                          }
                        >
                          <SelectTrigger
                            id="interact-data-condition-select"
                            className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                          >
                            <SelectValue placeholder="请选择..." />
                          </SelectTrigger>
                          <SelectContent position="popper" align="end">
                            <SelectGroup>
                              {dataConditions.length === 0 ? (
                                <SelectItem
                                  value="__none__"
                                  disabled
                                  className="text-xs"
                                >
                                  暂无条件，请点击右侧新建
                                </SelectItem>
                              ) : (
                                dataConditions.map((cond) => (
                                  <SelectItem
                                    key={cond.id}
                                    value={cond.id}
                                    className="text-xs"
                                  >
                                    {cond.name}
                                  </SelectItem>
                                ))
                              )}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                        <Button
                          type="button"
                          variant={creatingCondition ? "secondary" : "outline"}
                          size="icon-sm"
                          aria-label="新建数据条件"
                          title="新建数据条件"
                          className="size-8 shrink-0 rounded-[2px] border-input bg-background"
                          onClick={() => setCreatingCondition((v) => !v)}
                        >
                          <FunnelPlus aria-hidden="true" />
                        </Button>
                      </div>
                    </Field>

                    {creatingCondition && (
                      <div className="ml-[72px] flex flex-col gap-2 rounded-[2px] border border-border bg-card p-2.5">
                        <div className="grid grid-cols-[1fr_74px_74px] gap-1.5">
                          <Input
                            value={condField}
                            placeholder="字段名"
                            aria-label="条件字段名"
                            className="h-7 rounded-[2px] px-2 text-xs"
                            onChange={(event) => setCondField(event.target.value)}
                          />
                          <Select
                            value={condOperator}
                            onValueChange={(val) =>
                              setCondOperator(
                                val as InteractionDataCondition["operator"]
                              )
                            }
                          >
                            <SelectTrigger
                              size="sm"
                              aria-label="比较符"
                              className="h-7 rounded-[2px] text-xs"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent position="popper" align="end">
                              <SelectGroup>
                                {CONDITION_OPERATOR_OPTIONS.map((op) => (
                                  <SelectItem
                                    key={op.value}
                                    value={op.value}
                                    className="text-xs"
                                  >
                                    {op.label}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                          <Input
                            value={condValue}
                            placeholder="阈值"
                            aria-label="条件阈值"
                            className="h-7 rounded-[2px] px-2 text-xs"
                            onChange={(event) => setCondValue(event.target.value)}
                          />
                        </div>
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => setCreatingCondition(false)}
                          >
                            取消
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            onClick={handleSaveCondition}
                          >
                            保存条件
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                )}

                {(draft.trigger === "custom-event" || draft.trigger === "custom") && (
                  <Field
                    orientation="horizontal"
                    className="*:data-[slot=field-label]:flex-none"
                  >
                    <FieldLabel
                      htmlFor="interact-trigger-event-name"
                      className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                    >
                      事件名称
                    </FieldLabel>
                    <Input
                      id="interact-trigger-event-name"
                      placeholder="输入二次开发事件名"
                      value={draft.eventName}
                      className="h-8 min-w-0 flex-1 rounded-[2px] border-input bg-background px-2.5 text-xs"
                      onChange={(event) =>
                        onDraftChange((d) => ({
                          ...d,
                          eventName: event.target.value,
                        }))
                      }
                    />
                  </Field>
                )}

                {isTwin3dMode &&
                  (draft.trigger === "distanceNear" || draft.trigger === "distanceFar") &&
                  activeTwinNode &&
                  onUpdateTwinScene && (
                    <div className="flex flex-col gap-2 rounded-[2px] border border-border bg-card p-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-foreground">
                          距离 (m) · distanceCheck
                        </span>
                        <Switch
                          size="sm"
                          aria-label="启用距离检测"
                          checked={activeTwinNode.distanceCheck?.enabled !== false}
                          onCheckedChange={(enabled) =>
                            onUpdateTwinScene((prev) => ({
                              ...prev,
                              nodes: (prev.nodes ?? []).map((n) =>
                                n.id === activeTwinNode.id
                                  ? {
                                      ...n,
                                      distanceCheck: {
                                        enabled,
                                        nearM: n.distanceCheck?.nearM ?? 10,
                                        farM: n.distanceCheck?.farM ?? 50,
                                        cameraId: n.distanceCheck?.cameraId || "__main__",
                                      },
                                    }
                                  : n,
                              ),
                            }), "更新距离检测")
                          }
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <ValidatedNumberInput
                          id="interact-distance-near"
                          ariaLabel="近距阈值(m)"
                          value={activeTwinNode.distanceCheck?.nearM ?? 10}
                          min={0}
                          max={100000}
                          step={1}
                          suffix="m 近"
                          onCommit={(nearM) =>
                            onUpdateTwinScene((prev) => ({
                              ...prev,
                              nodes: (prev.nodes ?? []).map((n) =>
                                n.id === activeTwinNode.id
                                  ? {
                                      ...n,
                                      distanceCheck: {
                                        enabled: n.distanceCheck?.enabled ?? true,
                                        nearM,
                                        farM: Math.max(nearM, n.distanceCheck?.farM ?? 50),
                                        cameraId: n.distanceCheck?.cameraId || "__main__",
                                      },
                                    }
                                  : n,
                              ),
                            }), "更新近距阈值")
                          }
                        />
                        <ValidatedNumberInput
                          id="interact-distance-far"
                          ariaLabel="远距阈值(m)"
                          value={activeTwinNode.distanceCheck?.farM ?? 50}
                          min={0}
                          max={100000}
                          step={1}
                          suffix="m 远"
                          onCommit={(farM) =>
                            onUpdateTwinScene((prev) => ({
                              ...prev,
                              nodes: (prev.nodes ?? []).map((n) =>
                                n.id === activeTwinNode.id
                                  ? {
                                      ...n,
                                      distanceCheck: {
                                        enabled: n.distanceCheck?.enabled ?? true,
                                        nearM: Math.min(farM, n.distanceCheck?.nearM ?? 10),
                                        farM,
                                        cameraId: n.distanceCheck?.cameraId || "__main__",
                                      },
                                    }
                                  : n,
                              ),
                            }), "更新远距阈值")
                          }
                        />
                      </div>
                      <Select
                        value={activeTwinNode.distanceCheck?.cameraId || "__main__"}
                        onValueChange={(cameraId) =>
                          onUpdateTwinScene((prev) => ({
                            ...prev,
                            nodes: (prev.nodes ?? []).map((n) =>
                              n.id === activeTwinNode.id
                                ? {
                                    ...n,
                                    distanceCheck: {
                                      enabled: n.distanceCheck?.enabled ?? true,
                                      nearM: n.distanceCheck?.nearM ?? 10,
                                      farM: n.distanceCheck?.farM ?? 50,
                                      cameraId,
                                    },
                                  }
                                : n,
                            ),
                          }), "更新距离检测对象")
                        }
                      >
                        <SelectTrigger aria-label="距离检测参考相机" className="h-7 rounded-[2px] text-xs">
                          <SelectValue placeholder="选择检测对象..." />
                        </SelectTrigger>
                        <SelectContent position="popper" align="end">
                          <SelectGroup>
                            <SelectItem value="__main__" className="text-xs">
                              主相机
                            </SelectItem>
                            {twinCameras.map((cam) => (
                              <SelectItem key={cam.id} value={cam.id} className="text-xs">
                                {cam.name || cam.id}
                              </SelectItem>
                            ))}
                            {twinSelectableSceneNodes
                              .filter((n) => n.id !== activeTwinNode.id)
                              .map((n) => (
                                <SelectItem key={n.id} value={n.id} className="text-xs">
                                  {n.name || n.id} (场景物体)
                                </SelectItem>
                              ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                {isTwin3dMode &&
                  (draft.trigger === "frustumEnter" || draft.trigger === "frustumExit") &&
                  isFrustumTriggerAllowedForNode(activeTwinNode) &&
                  activeTwinNode &&
                  onUpdateTwinScene && (
                    <div className="flex flex-col gap-2 rounded-[2px] border border-border bg-card p-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-card-foreground">
                          启用可视范围检测 (frustumCheck)
                        </span>
                        <Switch
                          id="interact-frustum-check"
                          size="sm"
                          checked={resolveTwinFrustumCheckChecked(activeTwinNode)}
                          onCheckedChange={(frustumCheck) =>
                            onUpdateTwinScene((prev) => ({
                              ...prev,
                              nodes: (prev.nodes ?? []).map((n) =>
                                n.id === activeTwinNode.id
                                  ? {
                                      ...n,
                                      frustumCheck,
                                      props: {
                                        ...n.props,
                                        "camera-frustum-check": frustumCheck,
                                      },
                                    }
                                  : n,
                              ),
                            }), "更新视锥检测")
                          }
                        />
                      </div>
                      <Select
                        value={draft.trigger === "frustumExit" ? "exit" : "enter"}
                        onValueChange={(timing) => {
                          const nextTrigger = timing === "exit" ? "frustumExit" : "frustumEnter"
                          onDraftChange((d) => ({ ...d, trigger: nextTrigger }))
                          onUpdateTwinScene((prev) => ({
                            ...prev,
                            nodes: (prev.nodes ?? []).map((n) =>
                              n.id === activeTwinNode.id
                                ? {
                                    ...n,
                                    frustumCheck: true,
                                    props: {
                                      ...n.props,
                                      "camera-frustum-check": true,
                                      "frustum-trigger-timing": timing,
                                    },
                                  }
                                : n,
                            ),
                          }), "更新视锥触发时机")
                        }}
                      >
                        <SelectTrigger aria-label="触发时机" className="h-7 rounded-[2px] text-xs">
                          <SelectValue placeholder="触发时机..." />
                        </SelectTrigger>
                        <SelectContent position="popper" align="end">
                          <SelectGroup>
                            <SelectItem value="enter" className="text-xs">
                              当前物体进入相机可视范围
                            </SelectItem>
                            <SelectItem value="exit" className="text-xs">
                              当前物体离开相机可视范围
                            </SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      <Select
                        value={
                          typeof activeTwinNode.props?.["check-frustum-camera"] === "string" &&
                          activeTwinNode.props["check-frustum-camera"].trim() &&
                          activeTwinNode.props["check-frustum-camera"].trim() !== "activeCamera"
                            ? activeTwinNode.props["check-frustum-camera"]
                            : "__main__"
                        }
                        onValueChange={(camId) =>
                          onUpdateTwinScene((prev) => ({
                            ...prev,
                            nodes: (prev.nodes ?? []).map((n) =>
                              n.id === activeTwinNode.id
                                ? {
                                    ...n,
                                    props: {
                                      ...n.props,
                                      "check-frustum-camera": camId,
                                      checkFrustumCamera: camId,
                                    },
                                  }
                                : n,
                            ),
                          }), "更新视锥检测相机")
                        }
                      >
                        <SelectTrigger aria-label="检测相机" className="h-7 rounded-[2px] text-xs">
                          <SelectValue placeholder="选择检测相机..." />
                        </SelectTrigger>
                        <SelectContent position="popper" align="end">
                          <SelectGroup>
                            <SelectItem value="__main__" className="text-xs">
                              主相机
                            </SelectItem>
                            {twinCameras.map((cam) => (
                              <SelectItem key={cam.id} value={cam.id} className="text-xs">
                                {cam.name || cam.id}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                {isTwin3dMode &&
                  (draft.trigger === "cameraFocusNearVertical" ||
                    draft.trigger === "cameraFocusFarVertical") && (
                    <div className="flex flex-col gap-2 rounded-[2px] border border-border bg-card p-2.5">
                      <Field
                        orientation="horizontal"
                        className="*:data-[slot=field-label]:flex-none"
                      >
                        <FieldLabel
                          htmlFor="interact-camera-vertical-threshold"
                          className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                        >
                          距离 (m)
                        </FieldLabel>
                        <ValidatedNumberInput
                          id="interact-camera-vertical-threshold"
                          ariaLabel="垂直焦点检测距离(m)"
                          value={draft.triggerThreshold ?? 10}
                          min={0}
                          max={100000}
                          step={1}
                          suffix="m"
                          onCommit={(val) =>
                            onDraftChange((d) => ({
                              ...d,
                              triggerThreshold: Math.max(0, val),
                            }))
                          }
                        />
                      </Field>
                    </div>
                  )}
              </FieldGroup>
            </div>

            <Separator />

            <div className="px-5 py-3.5">
              <div className="mb-3 flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Star className="size-3.5 text-foreground" aria-hidden="true" />
                <span>动作</span>
              </div>
              <FieldGroup className="gap-3">
                <Field
                  orientation="horizontal"
                  className="*:data-[slot=field-label]:flex-none"
                >
                  <FieldLabel
                    htmlFor="interact-action-select"
                    className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                  >
                    动作
                  </FieldLabel>
                  <Select
                    value={draft.action}
                    onValueChange={(action) => onDraftChange((previous) => {
                      if (!playable) {
                        if (isVisibilityAction(action)) {
                          const valid = resolveInteractionTarget(objectTargets, { action, target: previous.target })
                          return { ...previous, action, target: valid ?? activeTwinNode?.id ?? "", actionPayload: "" }
                        }
                        if (action === "switch-camera") {
                          return {
                            ...previous,
                            action,
                            target: twinCameras[0]?.id ?? "",
                            actionPayload: "",
                          }
                        }
                        if (action === "camera-preset-flyto") {
                          const defaultCam = twinCameras[0]
                          const defaultPresetId = defaultCam?.presets?.[0]?.id
                          return {
                            ...previous,
                            action,
                            target: defaultCam?.id ?? "",
                            actionPayload: JSON.stringify({
                              cameraId: defaultCam?.id ?? "",
                              ...(defaultPresetId ? { presetId: defaultPresetId } : {}),
                              durationSec: 0.8,
                              easing: "easeOut",
                            }),
                          }
                        }
                        if (action === "focus-object-view") {
                          const defaultNodeId = activeTwinNode?.id ?? twinSelectableSceneNodes[0]?.id ?? "__self__"
                          return {
                            ...previous,
                            action,
                            target: activeTwinNode ? "__self__" : defaultNodeId,
                            actionPayload: JSON.stringify({
                              nodeId: defaultNodeId,
                              durationSec: 0.8,
                            }),
                          }
                        }
                        if (
                          action === "select-marker" ||
                          action === "deselect-marker" ||
                          action === "switch-marker-view"
                        ) {
                          const firstMarker = twinMarkerEntries[0]?.node
                          const firstItemKey =
                            firstMarker && Array.isArray(firstMarker.props?.items)
                              ? ((firstMarker.props.items[0] as Record<string, unknown> | undefined)?.key as string | undefined)
                              : undefined
                          return {
                            ...previous,
                            action,
                            target: isTwin3dMode ? "__board__" : (selectedLayer?.id ?? "__board__"),
                            actionPayload: firstItemKey || firstMarker?.id || "",
                          }
                        }
                        if (isTwin3dMode && action === "control-popup") {
                          return {
                            ...previous,
                            action,
                            target: twinPopupPanelUids[0] ?? "",
                            actionPayload: "toggle",
                          }
                        }
                        if (isTwin3dFxAction(action)) {
                          return {
                            ...previous,
                            action,
                            target: "__all__",
                            actionPayload:
                              action === "set-node-opacity"
                                ? "100"
                                : action === "highlight-node"
                                  ? "#ffff00"
                                  : "",
                          }
                        }
                        if (isTwin3dMode && action === "switch-state") {
                          return {
                            ...previous,
                            action,
                            target: activeTwinNode?.id ?? "__self__",
                            targetStateId: previous.targetStateId || "default",
                          }
                        }
                        return { ...previous, action }
                      }
                      const fields = interactionTextFields(selectedLayer ?? undefined)
                      const target = action === "navigate-board" || action === "open-url"
                        || (action === "update-setting" && !fields.length) ? "" : "__self__"
                      return { ...previous, action, target, settingField: fields[0]?.value, actionPayload: "" }
                    })}
                  >
                    <SelectTrigger
                      id="interact-action-select"
                      className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      {actionGroups.map((group) => (
                        <SelectGroup key={group.groupLabel}>
                          <SelectLabel>{group.groupLabel}</SelectLabel>
                          {group.items.map((item) => (
                            <SelectItem
                              key={item.value}
                              value={item.value}
                              className="text-xs"
                            >
                              {playable && item.value === "update-setting" ? "修改文本" : item.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                {(isVisibilityAction(draft.action) || boardPopup) && (
                  <Field orientation="horizontal">
                    <FieldLabel htmlFor="interact-target-select" className="w-[72px] flex-none justify-end pr-2">
                      目标对象
                    </FieldLabel>
                    <ObjectTargetPicker id="interact-target-select" ariaLabel="目标对象"
                      catalog={objectTargets} action={draft.action} target={draft.target}
                      self={Boolean(isTwin3dMode ? activeTwinNode : selectedLayer)}
                      onChange={target => onDraftChange(d => ({ ...d, target }))} />
                    {pickButton}
                  </Field>
                )}
                {showTargetWidgetPicker && !isVisibilityAction(draft.action) && !boardPopup && (
                  <Field
                    orientation="horizontal"
                    className="*:data-[slot=field-label]:flex-none"
                  >
                    <div className="flex w-[72px] flex-none items-center justify-end gap-0.5 overflow-visible pr-2">
                      {!playable && <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label="拾取当前组件"
                        title="拾取当前组件"
                        className="shrink-0"
                        onClick={() =>
                          onDraftChange((d) => ({
                            ...d,
                            target: selectedLayer?.id ?? "__self__",
                          }))
                        }
                      >
                        <Crosshair aria-hidden="true" />
                      </Button>}
                      <FieldLabel
                        htmlFor="interact-target-select"
                        className="shrink-0 whitespace-nowrap text-xs font-normal text-card-foreground"
                      >
                        目标组件
                      </FieldLabel>
                    </div>
                    <Select
                      value={draft.target}
                      onValueChange={(target) => onDraftChange((previous) => {
                        const layer =
                          target === "__board__"
                            ? null
                            : target === "__self__"
                              ? selectedLayer
                              : targetLayers.find((item) => item.id === target) ?? null
                        const fields = interactionTextFields(layer ?? undefined)
                        let nextTargetStateId = previous.targetStateId
                        if (previous.action === "switch-state") {
                          const nextStates =
                            target === "__board__"
                              ? (boardStates && boardStates.length > 0 ? boardStates : states)
                              : layer
                                ? getLayerComponentStates(layer)
                                : states
                          if (!nextStates.some((s) => s.id === nextTargetStateId)) {
                            nextTargetStateId =
                              nextStates.find((s) => s.id !== "default")?.id ??
                              nextStates[0]?.id ??
                              "default"
                          }
                        }
                        return {
                          ...previous,
                          target,
                          ...(previous.action === "switch-state"
                            ? { targetStateId: nextTargetStateId }
                            : {}),
                          ...(playable ? { settingField: fields[0]?.value } : {}),
                        }
                      })}
                    >
                      <SelectTrigger
                        id="interact-target-select"
                        className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                      >
                        <SelectValue placeholder="请选择..." />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          {selfTargetAvailable && <SelectItem value="__self__" className="text-xs">
                            当前组件
                          </SelectItem>}
                          {(!playable || draft.action === "switch-state") && (
                            <SelectItem value="__board__" className="text-xs">
                              {boardName}
                            </SelectItem>
                          )}
                          {targetLayers.filter((layer) => !playable || layer.id !== selectedLayer?.id).map((layer, index) => {
                            const label =
                              layer.name?.trim() ||
                              `${isBoard ? "矩形" : "方块"} ${index + 1}`
                            return (
                              <SelectItem
                                key={layer.id}
                                value={layer.id}
                                className="text-xs"
                              >
                                {label}
                              </SelectItem>
                            )
                          })}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}

                {(draft.action === "switch-camera" || draft.action === "camera-preset-flyto") && (
                  <>
                    <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-twin-camera-select"
                        className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                      >
                        目标相机
                      </FieldLabel>
                      <Select
                        value={activeCameraForSwitch?.id || ""}
                        onValueChange={(cameraId) =>
                          onDraftChange((d) => {
                            const parsed = parseCameraActionTarget({
                              target: d.target,
                              actionPayload: d.actionPayload,
                            })
                            return {
                              ...d,
                              target: cameraId,
                              actionPayload:
                                d.action === "camera-preset-flyto"
                                  ? JSON.stringify({
                                      cameraId,
                                      durationSec: parsed.durationSec ?? 0.8,
                                      easing: parsed.easing ?? "easeOut",
                                    })
                                  : "",
                            }
                          })
                        }
                      >
                        <SelectTrigger
                          id="interact-twin-camera-select"
                          className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                        >
                          <SelectValue placeholder="请选择相机..." />
                        </SelectTrigger>
                        <SelectContent position="popper" align="end">
                          <SelectGroup>
                            {twinCameras.map((cam) => (
                              <SelectItem key={cam.id} value={cam.id} className="text-xs">
                                {cam.name || cam.id}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>
                    {activeCameraForSwitch?.presets && activeCameraForSwitch.presets.length > 0 && (
                      <Field
                        orientation="horizontal"
                        className="*:data-[slot=field-label]:flex-none"
                      >
                        <FieldLabel
                          htmlFor="interact-twin-camera-preset"
                          className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                        >
                          预设视角
                        </FieldLabel>
                        <Select
                          value={cameraTarget?.presetId || "__none__"}
                          onValueChange={(val) =>
                            onDraftChange((d) => {
                              const nextPresetId = val === "__none__" ? "" : val
                              if (d.action === "camera-preset-flyto") {
                                const parsed = parseCameraActionTarget({
                                  target: d.target,
                                  actionPayload: d.actionPayload,
                                })
                                return {
                                  ...d,
                                  target: parsed.cameraId,
                                  actionPayload: JSON.stringify({
                                    cameraId: parsed.cameraId,
                                    ...(nextPresetId ? { presetId: nextPresetId } : {}),
                                    durationSec: parsed.durationSec ?? 0.8,
                                    easing: parsed.easing ?? "easeOut",
                                  }),
                                }
                              }
                              return { ...d, target: activeCameraForSwitch.id, actionPayload: nextPresetId }
                            })
                          }
                        >
                          <SelectTrigger
                            id="interact-twin-camera-preset"
                            className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                          >
                            <SelectValue placeholder="默认视角" />
                          </SelectTrigger>
                          <SelectContent position="popper" align="end">
                            <SelectGroup>
                              <SelectItem value="__none__" className="text-xs">
                                仅切换相机
                              </SelectItem>
                              {activeCameraForSwitch.presets.map((preset) => (
                                <SelectItem key={preset.id} value={preset.id} className="text-xs">
                                  {preset.name || preset.id}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>
                    )}
                    {draft.action === "camera-preset-flyto" && (
                      <>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-flyto-duration"
                            className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                          >
                            过渡时长(s)
                          </FieldLabel>
                          <ValidatedNumberInput
                            id="interact-flyto-duration"
                            ariaLabel="过渡时长(s)"
                            value={
                              parseCameraActionTarget({
                                target: draft.target,
                                actionPayload: draft.actionPayload,
                              }).durationSec ?? 0.8
                            }
                            min={0}
                            max={30}
                            step={0.1}
                            suffix="s"
                            onCommit={(durationSec) =>
                              onDraftChange((d) => {
                                const parsed = parseCameraActionTarget({
                                  target: d.target,
                                  actionPayload: d.actionPayload,
                                })
                                return {
                                  ...d,
                                  target: parsed.cameraId,
                                  actionPayload: JSON.stringify({
                                    cameraId: parsed.cameraId,
                                    ...(parsed.presetId ? { presetId: parsed.presetId } : {}),
                                    durationSec,
                                    easing: parsed.easing ?? "easeOut",
                                  }),
                                }
                              })
                            }
                          />
                        </Field>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-flyto-easing"
                            className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                          >
                            缓动方式
                          </FieldLabel>
                          <Select
                            value={
                              parseCameraActionTarget({
                                target: draft.target,
                                actionPayload: draft.actionPayload,
                              }).easing ?? "easeOut"
                            }
                            onValueChange={(easing) =>
                              onDraftChange((d) => {
                                const parsed = parseCameraActionTarget({
                                  target: d.target,
                                  actionPayload: d.actionPayload,
                                })
                                return {
                                  ...d,
                                  target: parsed.cameraId,
                                  actionPayload: JSON.stringify({
                                    cameraId: parsed.cameraId,
                                    ...(parsed.presetId ? { presetId: parsed.presetId } : {}),
                                    durationSec: parsed.durationSec ?? 0.8,
                                    easing,
                                  }),
                                }
                              })
                            }
                          >
                            <SelectTrigger
                              id="interact-flyto-easing"
                              aria-label="缓动方式"
                              className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent position="popper" align="end">
                              <SelectGroup>
                                <SelectItem value="none" className="text-xs">无</SelectItem>
                                <SelectItem value="easeIn" className="text-xs">指数进入</SelectItem>
                                <SelectItem value="easeOut" className="text-xs">指数离开</SelectItem>
                                <SelectItem value="easeInOut" className="text-xs">指数进入并离开</SelectItem>
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        </Field>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-flyto-delay"
                            className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                          >
                            延时(ms)
                          </FieldLabel>
                          <ValidatedNumberInput
                            id="interact-flyto-delay"
                            ariaLabel="延时(ms)"
                            value={draft.delayMs ?? 0}
                            min={0}
                            max={60000}
                            step={50}
                            suffix="ms"
                            onCommit={(delayMs) =>
                              onDraftChange((d) => ({
                                ...d,
                                delayMs: Math.max(0, Math.round(delayMs)),
                              }))
                            }
                          />
                        </Field>
                      </>
                    )}
                  </>
                )}

                {draft.action === "focus-object-view" && (
                  <>
                    <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-focus-object-select"
                        className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                      >
                        目标物体
                      </FieldLabel>
                      <Select
                        value={draft.target || "__self__"}
                        onValueChange={(nodeId) =>
                          onDraftChange((d) => {
                            const parsed = parseFocusObjectActionTarget(
                              { target: d.target, actionPayload: d.actionPayload },
                              nodeId === "__self__" ? activeTwinNode?.id ?? "__self__" : nodeId,
                            )
                            return {
                              ...d,
                              target: nodeId,
                              actionPayload: JSON.stringify({
                                nodeId:
                                  nodeId === "__self__"
                                    ? activeTwinNode?.id ?? "__self__"
                                    : nodeId,
                                durationSec: parsed.durationSec ?? 0.8,
                              }),
                            }
                          })
                        }
                      >
                        <SelectTrigger
                          id="interact-focus-object-select"
                          className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                        >
                          <SelectValue placeholder="选择目标物体..." />
                        </SelectTrigger>
                        <SelectContent position="popper" align="end">
                          <SelectGroup>
                            <SelectItem value="__self__" className="text-xs">
                              当前触发物体
                            </SelectItem>
                            {twinSelectableSceneNodes.map((n) => (
                              <SelectItem key={n.id} value={n.id} className="text-xs">
                                {n.name || n.id}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-focus-duration"
                        className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                      >
                        过渡时长(s)
                      </FieldLabel>
                      <ValidatedNumberInput
                        id="interact-focus-duration"
                        ariaLabel="过渡时长(s)"
                        value={
                          parseFocusObjectActionTarget(
                            { target: draft.target, actionPayload: draft.actionPayload },
                            activeTwinNode?.id ?? "__self__",
                          ).durationSec ?? 0.8
                        }
                        min={0}
                        max={30}
                        step={0.1}
                        suffix="s"
                        onCommit={(durationSec) =>
                          onDraftChange((d) => ({
                            ...d,
                            actionPayload: JSON.stringify({
                              nodeId:
                                d.target && d.target !== "__self__"
                                  ? d.target
                                  : activeTwinNode?.id ?? "__self__",
                              durationSec,
                            }),
                          }))
                        }
                      />
                    </Field>
                  </>
                )}

                {(draft.action === "select-marker" ||
                  draft.action === "deselect-marker" ||
                  draft.action === "switch-marker-view") && (() => {
                  const parsedView =
                    draft.action === "switch-marker-view"
                      ? parseMarkerViewDraftPayload(draft.actionPayload, draft.target)
                      : null
                  const markerFieldValue = parsedView ? parsedView.markerId : draft.actionPayload
                  const buildNextMarkerPayload = (
                    d: InteractionDraft,
                    patch: Partial<{
                      markerId: string
                      distance: number
                      alpha: number
                      beta: number
                      durationSec: number
                      switchMode: "fly" | "instant"
                    }>,
                    forceJson = false,
                  ): string => {
                    const current = parseMarkerViewDraftPayload(d.actionPayload, d.target)
                    const nextMarkerId = patch.markerId !== undefined ? patch.markerId : current.markerId
                    if (!forceJson && !current.isJson) {
                      return nextMarkerId
                    }
                    return JSON.stringify({
                      ...(current.slotId ? { slotId: current.slotId } : {}),
                      markerId: nextMarkerId,
                      durationSec: patch.durationSec ?? current.durationSec,
                      distance: patch.distance ?? current.distance,
                      alpha: patch.alpha ?? current.alpha,
                      beta: patch.beta ?? current.beta,
                      switchMode: patch.switchMode ?? current.switchMode,
                    })
                  }
                  return (
                  <>
                    {twinMarkerEntries.length > 0 && (
                      <Field
                        orientation="horizontal"
                        className="*:data-[slot=field-label]:flex-none"
                      >
                        <FieldLabel
                          htmlFor="interact-twin-marker-select"
                          className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                        >
                          标记节点
                        </FieldLabel>
                        <Select
                          value={markerFieldValue}
                          onValueChange={(markerKeyOrId) => {
                            const matchedEntry = twinMarkerEntries.find(({ node }) => {
                              if (node.id === markerKeyOrId) return true
                              const items = Array.isArray(node.props?.items)
                                ? (node.props.items as Array<Record<string, unknown>>)
                                : []
                              return items.some(
                                (it, idx) =>
                                  (typeof it.key === "string" && it.key.trim()
                                    ? it.key.trim()
                                    : `${node.id}-item-${idx + 1}`) === markerKeyOrId,
                              )
                            })
                            const resolvedSlotTarget = isTwin3dMode
                              ? "__board__"
                              : matchedEntry?.slotId ||
                                (selectedLayer && isWhaleTwinLayer(selectedLayer)
                                  ? selectedLayer.id
                                  : whaleLayersOnBoard[0]?.id ?? "__board__")
                            onDraftChange((d) => ({
                              ...d,
                              target: resolvedSlotTarget,
                              actionPayload:
                                d.action === "switch-marker-view"
                                  ? buildNextMarkerPayload(d, { markerId: markerKeyOrId })
                                  : markerKeyOrId,
                            }))
                          }}
                        >
                          <SelectTrigger
                            id="interact-twin-marker-select"
                            className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                          >
                            <SelectValue placeholder="选择标记点..." />
                          </SelectTrigger>
                          <SelectContent position="popper" align="end">
                            <SelectGroup>
                              {twinMarkerEntries.flatMap(({ node, displayLabel, slotId }) => {
                                const items = Array.isArray(node.props?.items)
                                  ? (node.props.items as Array<Record<string, unknown>>)
                                  : []
                                if (items.length === 0) {
                                  return [
                                    <SelectItem
                                      key={`${slotId}:${node.id}`}
                                      value={node.id}
                                      className="text-xs"
                                    >
                                      {displayLabel}
                                    </SelectItem>,
                                  ]
                                }
                                return items.map((it, idx) => {
                                  const key =
                                    typeof it.key === "string" && it.key.trim()
                                      ? it.key.trim()
                                      : `${node.id}-item-${idx + 1}`
                                  const label =
                                    typeof it.name === "string" && it.name.trim() ? it.name : key
                                  return (
                                    <SelectItem
                                      key={`${slotId}:${node.id}:${key}`}
                                      value={key}
                                      className="text-xs"
                                    >
                                      {displayLabel} · {label}
                                    </SelectItem>
                                  )
                                })
                              })}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>
                    )}
                    <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-twin-marker-key"
                        className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                      >
                        标记键名
                      </FieldLabel>
                      <Input
                        id="interact-twin-marker-key"
                        placeholder="输入 markerId / mark-key"
                        value={markerFieldValue}
                        className="h-8 min-w-0 flex-1 rounded-[2px] border-input bg-background px-2.5 text-xs"
                        onChange={(event) => {
                          const nextVal = event.target.value
                          onDraftChange((d) => ({
                            ...d,
                            target:
                              d.target ||
                              (isTwin3dMode
                                ? "__board__"
                                : selectedLayer && isWhaleTwinLayer(selectedLayer)
                                  ? selectedLayer.id
                                  : whaleLayersOnBoard[0]?.id ?? "__board__"),
                            actionPayload:
                              d.action === "switch-marker-view"
                                ? buildNextMarkerPayload(d, { markerId: nextVal })
                                : nextVal,
                          }))
                        }}
                      />
                    </Field>
                    {parsedView && (
                      <>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-marker-view-distance"
                            className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                          >
                            距离
                          </FieldLabel>
                          <ValidatedNumberInput
                            id="interact-marker-view-distance"
                            ariaLabel="视角距离(m)"
                            value={parsedView.distance}
                            min={0}
                            max={100000}
                            step={1}
                            suffix="m"
                            onCommit={(distance) =>
                              onDraftChange((d) => ({
                                ...d,
                                actionPayload: buildNextMarkerPayload(d, { distance }, true),
                              }))
                            }
                          />
                        </Field>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-marker-view-alpha"
                            className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                          >
                            水平角度
                          </FieldLabel>
                          <ValidatedNumberInput
                            id="interact-marker-view-alpha"
                            ariaLabel="水平角度(°)"
                            value={parsedView.alpha}
                            min={0}
                            max={360}
                            step={1}
                            suffix="°"
                            onCommit={(alpha) =>
                              onDraftChange((d) => ({
                                ...d,
                                actionPayload: buildNextMarkerPayload(d, { alpha }, true),
                              }))
                            }
                          />
                        </Field>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-marker-view-beta"
                            className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                          >
                            垂直角度
                          </FieldLabel>
                          <ValidatedNumberInput
                            id="interact-marker-view-beta"
                            ariaLabel="垂直角度(°)"
                            value={parsedView.beta}
                            min={0}
                            max={90}
                            step={1}
                            suffix="°"
                            onCommit={(beta) =>
                              onDraftChange((d) => ({
                                ...d,
                                actionPayload: buildNextMarkerPayload(d, { beta }, true),
                              }))
                            }
                          />
                        </Field>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-marker-view-mode"
                            className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                          >
                            切换方式
                          </FieldLabel>
                          <Select
                            value={parsedView.switchMode}
                            onValueChange={(val) =>
                              onDraftChange((d) => ({
                                ...d,
                                actionPayload: buildNextMarkerPayload(
                                  d,
                                  { switchMode: val === "instant" ? "instant" : "fly" },
                                  true,
                                ),
                              }))
                            }
                          >
                            <SelectTrigger
                              id="interact-marker-view-mode"
                              aria-label="切换方式"
                              className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent position="popper" align="end">
                              <SelectGroup>
                                <SelectItem value="fly" className="text-xs">
                                  平滑飞行
                                </SelectItem>
                                <SelectItem value="instant" className="text-xs">
                                  立即切换
                                </SelectItem>
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        </Field>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-marker-view-duration"
                            className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                          >
                            动画时长
                          </FieldLabel>
                          <ValidatedNumberInput
                            id="interact-marker-view-duration"
                            ariaLabel="动画时长(s)"
                            value={parsedView.durationSec}
                            min={0}
                            max={30}
                            step={0.1}
                            suffix="s"
                            disabled={parsedView.switchMode === "instant"}
                            onCommit={(durationSec) =>
                              onDraftChange((d) => ({
                                ...d,
                                actionPayload: buildNextMarkerPayload(d, { durationSec }, true),
                              }))
                            }
                          />
                        </Field>
                      </>
                    )}
                  </>
                  )
                })()}

                {isTwin3dFxAction(draft.action) && (
                  <>
                    <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-twin-fx-target"
                        className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                      >
                        {draft.action.startsWith("shallow-water-")
                          ? "浅水模拟"
                          : draft.action === "select-node" ||
                              draft.action === "unselect-node" ||
                              draft.action === "set-node-opacity" ||
                              draft.action === "highlight-node"
                            ? "目标物体"
                            : "目标动效"}
                      </FieldLabel>
                      {isObjectEffect(draft.action) ? (<>
                        <ObjectTargetPicker id="interact-twin-fx-target" ariaLabel="目标物体"
                          catalog={objectTargets} action={draft.action} target={draft.target || "__all__"}
                          onChange={target => onDraftChange(d => ({ ...d, target }))} />
                        {pickButton}
                      </>) : <Select
                        value={draft.target || "__all__"}
                        onValueChange={(targetVal) =>
                          onDraftChange((d) => ({
                            ...d,
                            target: targetVal,
                          }))
                        }
                      >
                        <SelectTrigger
                          id="interact-twin-fx-target"
                          className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                        >
                          <SelectValue placeholder="选择三维目标节点..." />
                        </SelectTrigger>
                        <SelectContent position="popper" align="end">
                          <SelectGroup>
                            <SelectItem value="__all__" className="text-xs">
                              全部匹配节点
                            </SelectItem>
                            {twinFxTargetEntries.map((entry) => (
                              <SelectItem
                                key={entry.targetValue}
                                value={entry.targetValue}
                                className="text-xs"
                              >
                                {entry.displayLabel}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>}
                    </Field>

                    {draft.action === "set-node-opacity" && (
                      <Field
                        orientation="horizontal"
                        className="*:data-[slot=field-label]:flex-none"
                      >
                        <FieldLabel
                          htmlFor="interact-twin-node-opacity"
                          className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                        >
                          不透明度
                        </FieldLabel>
                        <ValidatedNumberInput
                          id="interact-twin-node-opacity"
                          ariaLabel="不透明度(%)"
                          value={(() => {
                            const trimmed = draft.actionPayload.trim()
                            if (!trimmed) return 100
                            const n = Number(trimmed)
                            if (!Number.isFinite(n)) return 100
                            return n > 0 && n < 1
                              ? Math.round(n * 100)
                              : Math.max(0, Math.min(100, Math.round(n)))
                          })()}
                          min={0}
                          max={100}
                          step={5}
                          suffix="%"
                          onCommit={(v) =>
                            onDraftChange((d) => ({ ...d, actionPayload: String(Math.max(0, Math.min(100, Math.round(v)))) }))
                          }
                        />
                      </Field>
                    )}

                    {draft.action === "highlight-node" && (
                      <Field
                        orientation="horizontal"
                        className="*:data-[slot=field-label]:flex-none"
                      >
                        <FieldLabel
                          htmlFor="interact-twin-node-highlight-color"
                          className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                        >
                          高亮颜色
                        </FieldLabel>
                        <Input
                          id="interact-twin-node-highlight-color"
                          type="color"
                          value={
                            draft.actionPayload.trim().startsWith("#")
                              ? draft.actionPayload.trim()
                              : "#ffff00"
                          }
                          onChange={(e) =>
                            onDraftChange((d) => ({ ...d, actionPayload: e.target.value }))
                          }
                          className="h-8 w-16 rounded-[2px] border-input bg-background p-1"
                        />
                      </Field>
                    )}

                    {draft.action === "animation-play" && (
                      <>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-twin-anim-mode"
                            className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                          >
                            播放控制
                          </FieldLabel>
                          <Select
                            value={
                              parseTwin3dFxActionTarget({
                                target: draft.target,
                                actionPayload: draft.actionPayload,
                              }).mode ?? "play"
                            }
                            onValueChange={(mode) =>
                              onDraftChange((d) => {
                                const parsed = parseTwin3dFxActionTarget({
                                  target: d.target,
                                  actionPayload: d.actionPayload,
                                })
                                return {
                                  ...d,
                                  actionPayload: parsed.clip
                                    ? JSON.stringify({ mode, clip: parsed.clip })
                                    : mode,
                                }
                              })
                            }
                          >
                            <SelectTrigger
                              id="interact-twin-anim-mode"
                              className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent position="popper" align="end">
                              <SelectGroup>
                                <SelectItem value="play" className="text-xs">
                                  播放 (play)
                                </SelectItem>
                                <SelectItem value="pause" className="text-xs">
                                  暂停 (pause)
                                </SelectItem>
                                <SelectItem value="toggle" className="text-xs">
                                  切换播放/暂停 (toggle)
                                </SelectItem>
                                <SelectItem value="restart" className="text-xs">
                                  从头重播 (restart)
                                </SelectItem>
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        </Field>
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-twin-anim-clip"
                            className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                          >
                            动画片段
                          </FieldLabel>
                          <Input
                            id="interact-twin-anim-clip"
                            placeholder="默认当前片段（可选填 glTF 片段名）"
                            value={
                              parseTwin3dFxActionTarget({
                                target: draft.target,
                                actionPayload: draft.actionPayload,
                              }).clip ?? ""
                            }
                            className="h-8 min-w-0 flex-1 rounded-[2px] border-input bg-background px-2.5 text-xs"
                            onChange={(event) => {
                              const nextClip = event.target.value.trim()
                              onDraftChange((d) => {
                                const parsed = parseTwin3dFxActionTarget({
                                  target: d.target,
                                  actionPayload: d.actionPayload,
                                })
                                const mode = parsed.mode ?? "play"
                                return {
                                  ...d,
                                  actionPayload: nextClip
                                    ? JSON.stringify({ mode, clip: nextClip })
                                    : mode,
                                }
                              })
                            }}
                          />
                        </Field>
                      </>
                    )}

                    {draft.action === "animation-go-frame" && (
                      <Field
                        orientation="horizontal"
                        className="*:data-[slot=field-label]:flex-none"
                      >
                        <FieldLabel
                          htmlFor="interact-twin-go-frame"
                          className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                        >
                          目标帧数
                        </FieldLabel>
                        <ValidatedNumberInput
                          id="interact-twin-go-frame"
                          ariaLabel="目标帧数"
                          value={
                            parseTwin3dFxActionTarget({
                              target: draft.target,
                              actionPayload: draft.actionPayload,
                            }).frame ?? 0
                          }
                          min={0}
                          max={100000}
                          step={1}
                          onCommit={(frame) =>
                            onDraftChange((d) => ({
                              ...d,
                              actionPayload: String(Math.max(0, Math.round(frame))),
                            }))
                          }
                        />
                      </Field>
                    )}
                  </>
                )}

                {draft.action === "control-popup" && (
                  <>
                    {isTwin3dMode && <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-twin-popup-uid"
                        className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                      >
                        弹窗UID
                      </FieldLabel>
                      <Input
                        id="interact-twin-popup-uid"
                        placeholder={twinPopupPanelUids[0] || "输入 3D 弹窗 panelUid"}
                        list="twin-popup-panel-uids"
                        value={draft.target}
                        className="h-8 min-w-0 flex-1 rounded-[2px] border-input bg-background px-2.5 text-xs"
                        onChange={(event) =>
                          onDraftChange((d) => ({ ...d, target: event.target.value }))
                        }
                      />
                      {twinPopupPanelUids.length > 0 && (
                        <datalist id="twin-popup-panel-uids">
                          {twinPopupPanelUids.map((uid) => (
                            <option key={uid} value={uid}>
                              {uid}
                            </option>
                          ))}
                        </datalist>
                      )}
                    </Field>}
                    <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-twin-popup-mode"
                        className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                      >
                        弹窗动作
                      </FieldLabel>
                      <Select
                        value={
                          draft.actionPayload === "open" ||
                          draft.actionPayload === "close" ||
                          draft.actionPayload === "toggle"
                            ? draft.actionPayload
                            : "toggle"
                        }
                        onValueChange={(mode) =>
                          onDraftChange((d) => ({ ...d, actionPayload: mode }))
                        }
                      >
                        <SelectTrigger
                          id="interact-twin-popup-mode"
                          className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper" align="end">
                          <SelectGroup>
                            <SelectItem value="open" className="text-xs">
                              打开弹窗 (open)
                            </SelectItem>
                            <SelectItem value="close" className="text-xs">
                              关闭弹窗 (close)
                            </SelectItem>
                            <SelectItem value="toggle" className="text-xs">
                              切换弹窗 (toggle)
                            </SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>
                  </>
                )}

                {isTwin3dMode && draft.action === "switch-state" && (
                  <Field
                    orientation="horizontal"
                    className="*:data-[slot=field-label]:flex-none"
                  >
                    <FieldLabel
                      htmlFor="interact-twin-state-target"
                      className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                    >
                      三维对象
                    </FieldLabel>
                    <Select
                      value={draft.target || "__self__"}
                      onValueChange={(target) => onDraftChange((d) => ({ ...d, target }))}
                    >
                      <SelectTrigger
                        id="interact-twin-state-target"
                        className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                      >
                        <SelectValue placeholder="当前对象" />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          <SelectItem value="__self__" className="text-xs">
                            当前对象
                          </SelectItem>
                          {(scene.nodes ?? []).map((n) => (
                            <SelectItem key={n.id} value={n.id} className="text-xs">
                              {n.name || n.id}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}

                {draft.action === "switch-state" && (
                  <Field
                    orientation="horizontal"
                    className="*:data-[slot=field-label]:flex-none"
                  >
                    <FieldLabel
                      htmlFor="interact-state-select"
                      className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                    >
                      状态
                    </FieldLabel>
                    <Select
                      value={draft.targetStateId || (targetStateOptions[0]?.id ?? "default")}
                      onValueChange={(targetStateId) =>
                        onDraftChange((d) => ({ ...d, targetStateId }))
                      }
                    >
                      <SelectTrigger
                        id="interact-state-select"
                        className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                      >
                        <SelectValue placeholder="请选择状态" />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          {targetStateOptions.map((st) => (
                            <SelectItem
                              key={st.id}
                              value={st.id}
                              className="text-xs"
                            >
                              {st.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}

                {draft.action === "navigate-board" && (
                  <Field
                    orientation="horizontal"
                    className="*:data-[slot=field-label]:flex-none"
                  >
                    <FieldLabel
                      htmlFor="interact-board-select"
                      className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                    >
                      目标看板
                    </FieldLabel>
                    <Select
                      value={draft.target}
                      onValueChange={(target) =>
                        onDraftChange((d) => ({ ...d, target }))
                      }
                    >
                      <SelectTrigger
                        id="interact-board-select"
                        className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                      >
                        <SelectValue placeholder="请选择看板..." />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          {boards && boards.length > 0 ? (
                            boards.map((b) => (
                              <SelectItem
                                key={b.id}
                                value={b.id}
                                className="text-xs"
                              >
                                {b.name}
                              </SelectItem>
                            ))
                          ) : (
                            <SelectItem value="__board__" className="text-xs">
                              {boardName}
                            </SelectItem>
                          )}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}

                {draft.action === "open-url" && (
                  <>
                    <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-url-input"
                        className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                      >
                        链接地址
                      </FieldLabel>
                      <FormulaVariableInput
                        id="interact-url-input"
                        placeholder="https://... 或 {:param}"
                        value={draft.actionPayload}
                        layer={selectedLayer}
                        projectParams={projectParams}
                        dataSources={dataSources}
                        className="h-8 min-w-0 flex-1 rounded-[2px] border-input bg-background px-2.5 text-xs"
                        onChange={(actionPayload) =>
                          onDraftChange((d) => ({
                            ...d,
                            actionPayload,
                          }))
                        }
                      />
                    </Field>
                    <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-open-mode"
                        className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                      >
                        打开方式
                      </FieldLabel>
                      <Select
                        value={draft.openMode}
                        onValueChange={(openMode) =>
                          onDraftChange((d) => ({
                            ...d,
                            openMode: openMode as "blank" | "self",
                          }))
                        }
                      >
                        <SelectTrigger
                          id="interact-open-mode"
                          className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper" align="end">
                          <SelectGroup>
                            <SelectItem value="blank" className="text-xs">
                              新窗口打开
                            </SelectItem>
                            <SelectItem value="self" className="text-xs">
                              当前窗口打开
                            </SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>
                  </>
                )}

                {draft.action === "run-script" && (
                  <Field
                    orientation="horizontal"
                    className="items-start *:data-[slot=field-label]:flex-none"
                  >
                    <FieldLabel
                      htmlFor="interact-script-textarea"
                      className="w-[72px] justify-end pt-1.5 pr-2 text-right text-xs font-normal text-card-foreground"
                    >
                      脚本内容
                    </FieldLabel>
                    <Textarea
                      id="interact-script-textarea"
                      rows={3}
                      placeholder="-- 在此编写 Lua 5.4 动作脚本"
                      value={draft.actionPayload}
                      spellCheck={false}
                      className="min-h-20 min-w-0 flex-1 rounded-[2px] font-mono text-xs"
                      onChange={(event) =>
                        onDraftChange((d) => ({
                          ...d,
                          actionPayload: event.target.value,
                        }))
                      }
                    />
                  </Field>
                )}

                {(draft.action === "emit-event" ||
                  draft.action === "trigger-dev-event") && (
                  <Field
                    orientation="horizontal"
                    className="*:data-[slot=field-label]:flex-none"
                  >
                    <FieldLabel
                      htmlFor="interact-action-event-name"
                      className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                    >
                      事件名称
                    </FieldLabel>
                    <Input
                      id="interact-action-event-name"
                      placeholder="输入事件名"
                      value={draft.eventName}
                      className="h-8 min-w-0 flex-1 rounded-[2px] border-input bg-background px-2.5 text-xs"
                      onChange={(event) =>
                        onDraftChange((d) => ({
                          ...d,
                          eventName: event.target.value,
                        }))
                      }
                    />
                  </Field>
                )}

                {playable && draft.action === "update-setting" && <>
                  <Field orientation="horizontal">
                    <FieldLabel htmlFor="interact-setting-field">文本字段</FieldLabel>
                    <Select value={draft.settingField ?? ""} disabled={settingFields.length === 0}
                      onValueChange={(settingField) => onDraftChange((previous) => ({ ...previous, settingField: settingField as InteractionTextField }))}>
                      <SelectTrigger id="interact-setting-field" className="flex-1">
                        <SelectValue placeholder="请先选择文本组件" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {settingFields.map((field) => <SelectItem key={field.value} value={field.value}>{field.label}</SelectItem>)}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field orientation="horizontal">
                    <FieldLabel htmlFor="interact-setting-value">改为</FieldLabel>
                    <Textarea id="interact-setting-value" rows={2} maxLength={4096} className="flex-1"
                      value={draft.actionPayload} onChange={(event) => {
                        const actionPayload = event.target.value
                        onDraftChange((previous) => ({ ...previous, actionPayload }))
                      }} />
                  </Field>
                </>}

                {!playable && draft.action === "update-setting" && (
                  <Field
                    orientation="horizontal"
                    className="*:data-[slot=field-label]:flex-none"
                  >
                    <FieldLabel
                      htmlFor="interact-general-setting-field"
                      className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                    >
                      设置项
                    </FieldLabel>
                    <Select
                      value={draft.settingField || "opacity"}
                      onValueChange={(settingField) =>
                        onDraftChange((d) => ({
                          ...d,
                          settingField: settingField as InteractionSettingField,
                        }))
                      }
                    >
                      <SelectTrigger
                        id="interact-general-setting-field"
                        className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                      >
                        <SelectValue placeholder="请选择设置项..." />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          <SelectLabel>样式</SelectLabel>
                          <SelectItem value="opacity" className="text-xs">不透明度</SelectItem>
                          <SelectItem value="hidden" className="text-xs">显隐状态</SelectItem>
                          <SelectItem value="title" className="text-xs">文本/标题</SelectItem>
                          <SelectItem value="backgroundColor" className="text-xs">背景颜色</SelectItem>
                        </SelectGroup>
                        <SelectGroup>
                          <SelectLabel>数据</SelectLabel>
                          <SelectItem value="dataFilterValue" className="text-xs">筛选条件值</SelectItem>
                        </SelectGroup>
                        <SelectGroup>
                          <SelectLabel>代码</SelectLabel>
                          <SelectItem value="scriptParam" className="text-xs">二次开发配置项</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}

                {draft.action === "widget-custom" && selectedTarget?.media && (() => {
                  const customOptions = mediaActionsFor(selectedTarget.media.kind)
                  const parsedCustom = parseWidgetCustomMediaCommand(draft.actionPayload)
                  const activeCustomAction = parsedCustom?.mediaAction ?? ""
                  const activeCustomValue = parsedCustom?.value ?? ""
                  const commitMediaCustom = (nextAction: string, nextValue?: string) => {
                    onDraftChange((d) => ({
                      ...d,
                      actionPayload: JSON.stringify({
                        mediaAction: nextAction,
                        ...(nextValue !== undefined && nextValue !== "" ? { value: nextValue } : {}),
                      }),
                    }))
                  }
                  return (
                    <>
                      <Field
                        orientation="horizontal"
                        className="*:data-[slot=field-label]:flex-none"
                      >
                        <FieldLabel
                          htmlFor="interact-media-custom-action"
                          className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                        >
                          自定义动作
                        </FieldLabel>
                        <Select
                          value={activeCustomAction || undefined}
                          disabled={actionDisabled || customOptions.length === 0}
                          onValueChange={(nextAction) =>
                            commitMediaCustom(
                              nextAction,
                              nextAction === "seekTimeMedia"
                                ? "0"
                                : nextAction === "switchCarouselImage"
                                  ? "0"
                                  : undefined,
                            )
                          }
                        >
                          <SelectTrigger
                            id="interact-media-custom-action"
                            aria-label="自定义动作"
                            className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                          >
                            <SelectValue placeholder={customOptions.length === 0 ? "暂无自定义动作" : "请选择..."} />
                          </SelectTrigger>
                          <SelectContent position="popper" align="end">
                            <SelectGroup>
                              {customOptions.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value} className="text-xs">
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>
                      {activeCustomAction === "seekTimeMedia" && (
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-media-seek-sec"
                            className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                          >
                            播放时刻
                          </FieldLabel>
                          <ValidatedNumberInput
                            id="interact-media-seek-sec"
                            ariaLabel="播放时刻(秒)"
                            value={Number(activeCustomValue) || 0}
                            min={0}
                            max={86400}
                            step={0.5}
                            suffix="秒"
                            onCommit={(sec) => commitMediaCustom("seekTimeMedia", String(sec))}
                          />
                        </Field>
                      )}
                      {activeCustomAction === "switchCarouselImage" && (
                        <Field
                          orientation="horizontal"
                          className="*:data-[slot=field-label]:flex-none"
                        >
                          <FieldLabel
                            htmlFor="interact-media-slide-target"
                            className="w-[72px] justify-end pr-2 text-right text-xs font-normal text-card-foreground"
                          >
                            切换目标
                          </FieldLabel>
                          <Input
                            id="interact-media-slide-target"
                            aria-label="切换轮播图片目标"
                            placeholder="索引(0起) 或 prev / next"
                            value={activeCustomValue}
                            className="h-8 min-w-0 flex-1 rounded-[2px] border-input bg-background px-2.5 text-xs"
                            onChange={(event) => commitMediaCustom("switchCarouselImage", event.target.value)}
                          />
                        </Field>
                      )}
                    </>
                  )
                })()}

                {!playable && showTargetWidgetPicker && !isVisibilityAction(draft.action) && !boardPopup && draft.action !== "switch-state" && !(draft.action === "widget-custom" && Boolean(selectedTarget?.media)) && (
                  <div className="flex flex-col gap-1.5">
                    <Field
                      orientation="horizontal"
                      className="*:data-[slot=field-label]:flex-none"
                    >
                      <FieldLabel
                        htmlFor="interact-action-payload"
                        className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                      >
                        参数配置
                      </FieldLabel>
                      <FormulaVariableInput
                        id="interact-action-payload"
                        placeholder={
                          draft.action === "update-param"
                            ? "例如: selected={:payload.row.name} 或 count={:count}+1"
                            : "静态值 / 动态值公式 {:payload.*}"
                        }
                        value={draft.actionPayload}
                        layer={selectedLayer}
                        projectParams={projectParams}
                        dataSources={dataSources}
                        className="h-8 min-w-0 flex-1 rounded-[2px] border-input bg-background px-2.5 text-xs"
                        onChange={(actionPayload) =>
                          onDraftChange((d) => ({
                            ...d,
                            actionPayload,
                          }))
                        }
                      />
                    </Field>
                    {(draft.action === "update-param" || draft.action === "update-setting") && (
                      <div className="ml-[72px] flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/40 p-1.5 text-[10px]">
                        <div className="flex items-center justify-between gap-1 text-muted-foreground">
                          <span>动态值模式</span>
                          <div className="inline-flex overflow-hidden rounded-[2px] border border-border bg-background">
                            {[
                              { id: "keep", label: "保持不变" },
                              { id: "current", label: "当前组件值" },
                              { id: "formula", label: "自定义公式" },
                            ].map((modeOpt) => {
                              const val = draft.actionPayload.trim()
                              const isCurrentToken = /^(?:[^\s=]+\s*=\s*)?\{:payload(?:\.[^}]+|\[[^\]]+\])+\}$/.test(val)
                              const isCurrent =
                                modeOpt.id === "keep"
                                  ? !val
                                  : modeOpt.id === "current"
                                    ? isCurrentToken
                                    : val.includes("{:") && !isCurrentToken
                              return (
                                <button
                                  key={modeOpt.id}
                                  type="button"
                                  aria-pressed={isCurrent}
                                  className={cn(
                                    "px-1.5 py-0.5 text-[10px] transition-colors",
                                    isCurrent
                                      ? "bg-primary text-primary-foreground"
                                      : "text-muted-foreground hover:text-foreground",
                                  )}
                                  onClick={() =>
                                    onDraftChange((d) => ({
                                      ...d,
                                      actionPayload:
                                        modeOpt.id === "keep"
                                          ? ""
                                          : modeOpt.id === "current"
                                            ? d.action === "update-param"
                                              ? "selected={:payload.value}"
                                              : "{:payload.value}"
                                            : d.action === "update-param"
                                              ? "result={:payload.rowNumber}+{:payload.colIndex}"
                                              : "第{:payload.rowNumber}行：{:payload.value}",
                                    }))
                                  }
                                >
                                  {modeOpt.label}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          {(selectedLayer?.kit?.widgetType?.includes("table") || selectedLayer?.presetId === "text-table"
                            ? [
                                { label: "行号", tpl: "{:payload.rowNumber}" },
                                { label: "行索引", tpl: "{:payload._index}" },
                                { label: "列号", tpl: "{:payload.colIndex}" },
                                { label: "当前值", tpl: "{:payload.value}" },
                                { label: "整行JSON", tpl: "{:payload.row}" },
                              ]
                            : [
                                { label: "行号", tpl: "{:payload.rowIndex}" },
                                { label: "列号", tpl: "{:payload.colIndex}" },
                                { label: "类目", tpl: "{:payload.category}" },
                                { label: "当前值", tpl: "{:payload.value}" },
                                { label: "字段name", tpl: "{:payload.row.name}" },
                                { label: "参数自增", tpl: "{:count} + 1" },
                              ]
                          ).map((item) => (
                            <button
                              key={item.tpl}
                              type="button"
                              title={item.tpl}
                              className="rounded-[2px] border border-border bg-secondary/50 px-1.5 py-0.5 font-mono text-[10px] text-foreground hover:border-primary hover:text-primary"
                              onClick={() =>
                                onDraftChange((d) => ({
                                  ...d,
                                  actionPayload:
                                    d.action === "update-param"
                                      ? d.actionPayload.includes("=")
                                        ? `${d.actionPayload.split("=")[0]}=${item.tpl}`
                                        : `selected=${item.tpl}`
                                      : item.tpl,
                                }))
                              }
                            >
                              {item.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {!playable && <Field
                  orientation="horizontal"
                  className="*:data-[slot=field-label]:flex-none"
                >
                  <FieldLabel
                    htmlFor="interact-order-select"
                    className="w-[72px] justify-end pr-2 text-xs font-normal text-card-foreground"
                  >
                    顺序
                  </FieldLabel>
                  <Select
                    value={draft.order}
                    onValueChange={(order) =>
                      onDraftChange((d) => ({
                        ...d,
                        order: order as InteractionExecutionOrder,
                      }))
                    }
                  >
                    <SelectTrigger
                      id="interact-order-select"
                      className="h-8 min-w-0 flex-1 rounded-[2px] text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        <SelectItem value="parallel" className="text-xs">
                          与上一动作同时
                        </SelectItem>
                        <SelectItem value="sequential" className="text-xs">
                          在上一动作之后
                        </SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>}
              </FieldGroup>
            </div>

            {draftError && <FieldError role="alert" className="px-5 py-2">{draftError}</FieldError>}
            <Separator />

            <div className="flex items-center justify-center gap-4 px-5 py-4">
              <Button
                type="button"
                variant="outline"
                className="h-8 w-[124px] rounded-[2px]"
                onClick={() => onPopoverOpenChange(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="default"
                className="h-8 w-[124px] rounded-[2px] bg-primary text-primary-foreground hover:bg-primary/90"
                onClick={() => {
                  setCreatingCondition(false)
                  onSaveDraft()
                }}
              >
                确认
              </Button>
            </div>
          </PopoverContent>
        </Popover>

        {batchMode && rules.length > 0 && (
          <div className="flex items-center justify-between gap-1 rounded-[2px] border border-border bg-card px-1.5 py-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="px-1.5 text-[11px]"
              onClick={() =>
                setSelectedRuleIds(
                  allSelected ? [] : rules.map((rule) => rule.id)
                )
              }
            >
              {allSelected ? "取消" : "全选"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={visibleSelectedIds.length === 0}
              className="px-1.5 text-[11px]"
              onClick={() => onBatchSetEnabled(visibleSelectedIds, true)}
            >
              启用
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={visibleSelectedIds.length === 0}
              className="px-1.5 text-[11px]"
              onClick={() => onBatchSetEnabled(visibleSelectedIds, false)}
            >
              禁用
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={visibleSelectedIds.length === 0}
              className="px-1.5 text-[11px] text-destructive hover:text-destructive"
              onClick={() => {
                onBatchDelete(visibleSelectedIds)
                setSelectedRuleIds([])
              }}
            >
              删除
            </Button>
          </div>
        )}

        {(entranceRules.length > 0 || leaveRules.length > 0) && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5">
              {([["enter", "入场", entranceRules], ["leave", "离场", leaveRules]] as const).map(
                ([key, label, items]) => (
                  <button
                    key={key}
                    type="button"
                    disabled={items.length === 0 && effectiveEventTab !== key}
                    className={[
                      "flex h-8 min-w-[86px] flex-1 items-center justify-center gap-1 rounded-[2px] border px-2 text-xs transition-colors",
                      effectiveEventTab === key
                        ? "border-primary text-primary"
                        : "border-input bg-background text-muted-foreground hover:text-foreground",
                      items.length === 0 && effectiveEventTab !== key ? "opacity-40" : "",
                    ].join(" ")}
                    onClick={() => setEventTab(key)}
                  >
                    {key === "enter" ? (
                      <LogIn aria-hidden="true" className="size-3.5" />
                    ) : (
                      <LogOut aria-hidden="true" className="size-3.5" />
                    )}
                    {label}
                  </button>
                ),
              )}
            </div>
            {(() => {
              const items = effectiveEventTab === "enter" ? entranceRules : leaveRules
              const label = effectiveEventTab === "enter" ? "入场" : "离场"
              return (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                    <span className="h-px flex-1 bg-border" />
                    {label}
                    <span className="h-px flex-1 bg-border" />
                  </div>
                  {items.map((rule, index) => {
                    const targetLabel =
                      rule.target === "__self__" || !rule.target
                        ? "无"
                        : scene.cuboids.find((item) => item.id === rule.target)?.name ?? "无"
                    return (
                      <ContextMenu key={rule.id}>
                        <ContextMenuTrigger asChild>
                          <div className="flex min-w-0 items-center gap-1.5 rounded-[2px] border border-border bg-card px-2 py-1.5 transition-colors hover:bg-secondary/50">
                            <Share2 aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                            <button
                              type="button"
                              disabled={actionDisabled}
                              className="flex min-w-0 flex-1 flex-col text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                              onClick={() => editAction(rule)}
                            >
                              <span className="truncate text-xs font-medium text-foreground">
                                {index + 1}. {rule.name?.trim() || label}
                              </span>
                              <span className="truncate text-[11px] text-muted-foreground">
                                目标组件: {targetLabel}
                              </span>
                            </button>
                            <Switch
                              size="sm"
                              checked={rule.enabled}
                              disabled={actionDisabled}
                              aria-label={`启用 ${rule.name?.trim() || label}`}
                              onCheckedChange={(enabled) => onToggleRuleEnabled(rule.id, enabled)}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              disabled={actionDisabled}
                              aria-label={`复制 ${rule.name?.trim() || label}`}
                              onClick={() => onDuplicateRule(rule)}
                            >
                              <Copy aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              disabled={actionDisabled}
                              aria-label={`删除 ${rule.name?.trim() || label}`}
                              onClick={() => onDeleteRule(rule.id)}
                            >
                              <X aria-hidden="true" />
                            </Button>
                          </div>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                          <ContextMenuItem onSelect={() => onDuplicateRule(rule)}>复制交互</ContextMenuItem>
                          <ContextMenuItem onSelect={() => onTestRule(rule)}>预览交互</ContextMenuItem>
                          <ContextMenuItem className="text-destructive" onSelect={() => onDeleteRule(rule.id)}>
                            删除
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    )
                  })}
                </div>
              )
            })()}
          </div>
        )}

        {groupedTriggers.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {groupedTriggers.map((group) => (
              <div
                key={group.trigger}
                className="flex flex-col overflow-hidden rounded-[2px] border border-border bg-card"
              >
                <div className="truncate bg-secondary/60 px-2 py-1 text-[11px] font-medium text-muted-foreground">
                  {isChartLayer && group.trigger === "click"
                    ? "点击"
                    : (TRIGGER_LABEL_MAP[group.trigger] ?? group.trigger)}
                </div>
                {group.items.map((rule) => {
                  const title = rule.name?.trim() || (rule.action === VIEW_ACTION ? (ownerSlot?.name || objectTargets.display(rule.target)) : isVisibilityAction(rule.action)
                    ? objectTargets.resolve(rule.target)?.label || resolveTargetLabel(rule.target)
                    : ACTION_LABEL_MAP[rule.action] ?? rule.action)
                  const checked = visibleSelectedIds.includes(rule.id)
                  return (
                    <ContextMenu key={rule.id}>
                      <ContextMenuTrigger asChild>
                        <div className="flex min-w-0 items-center gap-1.5 border-t border-border px-2 py-1.5 transition-colors hover:bg-secondary/50">
                          {batchMode && (
                            <Checkbox
                              checked={checked}
                              disabled={actionDisabled}
                              aria-label={`选择 ${title}`}
                              onCheckedChange={(value) => {
                                const isChecked = value === true
                                setSelectedRuleIds((prev) =>
                                  isChecked
                                    ? [...prev, rule.id]
                                    : prev.filter((id) => id !== rule.id)
                                )
                              }}
                            />
                          )}
                          <button
                            type="button"
                            disabled={actionDisabled}
                            className="flex min-w-0 flex-1 flex-col text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                            onClick={() => editAction(rule)}
                          >
                            <span className="truncate text-xs font-medium text-foreground">
                              {title}
                            </span>
                            <span className="truncate text-[11px] text-muted-foreground">
                              {isChartLayer && rule.trigger === "click"
                                ? `${rule.chartClickObject === "component" ? "组件" : "组件内元素"} · ${formatRuleSubtitle(rule)}`
                                : formatRuleSubtitle(rule)}
                            </span>
                          </button>
                          {onToggleRuleOrder ? (
                            <button
                              type="button"
                              disabled={actionDisabled}
                              title={rule.order === "sequential" ? "当前：在上一动作之后（点击切换）" : "当前：与上一动作同时（点击切换）"}
                              onClick={() => onToggleRuleOrder(rule.id)}
                              className="shrink-0 rounded-[2px] border border-border px-1 py-0.5 text-[10px] text-muted-foreground hover:border-ring hover:text-foreground"
                            >
                              {rule.order === "sequential" ? "之后" : "同时"}
                            </button>
                          ) : null}
                          {onReorderRule && group.items.length > 1 ? (
                            <div className="flex items-center">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                disabled={actionDisabled}
                                aria-label={`上移 ${title}`}
                                onClick={() => onReorderRule(rule.id, "up")}
                              >
                                <ArrowUp className="size-3" aria-hidden="true" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                disabled={actionDisabled}
                                aria-label={`下移 ${title}`}
                                onClick={() => onReorderRule(rule.id, "down")}
                              >
                                <ArrowDown className="size-3" aria-hidden="true" />
                              </Button>
                            </div>
                          ) : null}
                          <Switch
                            size="sm"
                            checked={rule.enabled}
                            disabled={actionDisabled}
                            aria-label={`启用 ${title}`}
                            onCheckedChange={(enabled) =>
                              onToggleRuleEnabled(rule.id, enabled)
                            }
                          />
                        </div>
                      </ContextMenuTrigger>
                      <ContextMenuContent>
                        <ContextMenuGroup>
                          <ContextMenuItem onSelect={() => onTestRule(rule)}>
                            {playable && rule.action === "open-url" ? "在预览中测试" : "测试执行"}
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={actionDisabled}
                            onSelect={() =>
                              onToggleRuleEnabled(rule.id, !rule.enabled)
                            }
                          >
                            {rule.enabled ? "禁用" : "启用"}
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={actionDisabled}
                            onSelect={() => onDuplicateRule(rule)}
                          >
                            复制交互
                          </ContextMenuItem>
                        </ContextMenuGroup>
                        <ContextMenuSeparator />
                        <ContextMenuGroup>
                          <ContextMenuItem
                            variant="destructive"
                            disabled={actionDisabled}
                            onSelect={() => onDeleteRule(rule.id)}
                          >
                            删除
                          </ContextMenuItem>
                        </ContextMenuGroup>
                      </ContextMenuContent>
                    </ContextMenu>
                  )
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      {onReplaceRules ? (
        <InteractionBatchModal
          open={batchModalOpen}
          onOpenChange={setBatchModalOpen}
          rules={rules}
          triggerOptions={triggerOptions}
          actionGroups={actionGroups.map((g) => ({
            group: g.groupLabel,
            items: g.items,
          }))}
          targetLayers={targetLayers}
          objectTargets={objectTargets}
          projectParams={projectParams}
          dataSources={dataSources}
          currentLayer={selectedLayer}
          boardName={boardName}
          boardStates={boardStates && boardStates.length > 0 ? boardStates : states}
          boards={boards}
          dataConditions={dataConditions}
          disabled={actionDisabled}
          onPlayRule={onTestRule}
          onCommit={onReplaceRules}
        />
      ) : null}
    </InspectorSection>
  )
}

function TelemetryFooter({
  visibleCount,
  totalCount,
  engineTelemetry,
  isTwin3dContext = false,
  subcomponentCount = OFFICIAL_3D_SUBCOMPONENT_COUNT,
}: {
  visibleCount: number
  totalCount: number
  engineTelemetry?: EngineTelemetry | null
  isTwin3dContext?: boolean
  subcomponentCount?: number
}) {
  const [rafFps, setRafFps] = useState<number | null>(null)
  const [memory, setMemory] = useState<MemorySnapshot | null>(() =>
    readMemorySnapshot()
  )

  useEffect(() => {
    let rafId = 0
    let frames = 0
    let lastSample = performance.now()

    function tick(now: number) {
      frames += 1
      const elapsed = now - lastSample
      if (elapsed >= 500) {
        const nextFps = Math.max(1, Math.round((frames * 1000) / elapsed))
        setRafFps((prev) => (prev === nextFps ? prev : nextFps))
        const nextMem = readMemorySnapshot()
        setMemory((prev) =>
          prev &&
          nextMem &&
          prev.usedMb === nextMem.usedMb &&
          prev.totalMb === nextMem.totalMb &&
          prev.limitMb === nextMem.limitMb
            ? prev
            : nextMem,
        )
        frames = 0
        lastSample = now
      }
      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(rafId)
  }, [])

  const displayFps =
    engineTelemetry && engineTelemetry.fps > 0
      ? Math.round(engineTelemetry.fps)
      : rafFps
  const displayVisible = engineTelemetry?.visibleLayers ?? visibleCount
  const displayTotal = engineTelemetry?.totalLayers ?? totalCount
  const memoryLabel = memory
    ? `${memory.usedMb} / ${memory.totalMb} / ${memory.limitMb} MB`
    : "-- / -- / -- MB"

  return (
    <footer
      aria-label="运行状态遥测"
      className={cn(
        "grid shrink-0 grid-cols-[1fr_auto] items-center gap-x-2 border-t border-border bg-card px-2 py-1 text-[11px] leading-tight text-card-foreground tabular-nums",
        isTwin3dContext ? "min-h-10" : "h-10",
      )}
    >
      <div className="min-w-0 truncate">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="cursor-default truncate">
              内存：{memoryLabel}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top">
            {memory
              ? "JS 堆内存（已用 / 已分配 / 上限 MB）"
              : "当前浏览器未暴露 performance.memory 接口"}
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="text-right">FPS：{displayFps ?? "--"}</div>
      <div className="min-w-0 truncate">
        组件数: {displayVisible} / {displayTotal}
        {isTwin3dContext ? ` · 子组件数: ${subcomponentCount}` : ""}
      </div>
      <div className="text-right text-muted-foreground">4.7.14</div>
    </footer>
  )
}

export function resolveActiveTwinNodeId(
  scene: EditableScene,
  selectedTwinTarget: TwinSelectedTarget,
  selectedLayer: EditableLayer | null,
): string | undefined {
  if (selectedTwinTarget?.kind === "scene") return undefined
  if (selectedTwinTarget?.kind === "sky") return "__sky__"
  if (selectedTwinTarget?.kind === "camera") return selectedTwinTarget.id
  if (selectedTwinTarget?.kind === "material") return selectedTwinTarget.id
  if (selectedTwinTarget?.kind === "node") return selectedTwinTarget.id
  if (selectedTwinTarget?.kind === "cuboid" || (!selectedTwinTarget && selectedLayer)) {
    const lid = selectedTwinTarget?.kind === "cuboid" ? selectedTwinTarget.id : selectedLayer?.id
    if (lid) {
      const matched = (scene.nodes ?? []).find(
        (n) =>
          n.id === lid ||
          (n.props as Record<string, unknown> | undefined)?.sourceLayerId === lid,
      )
      return matched?.id ?? lid
    }
  }
  return undefined
}

export function scopeTwinRulesForTarget(
  interactions: readonly TwinInteractionRule[] | undefined,
  activeTwinNodeId?: string,
): InteractionRule[] {
  return (interactions ?? [])
    .filter((r) => {
      const rTarget = r.targetNodeId?.trim() || "__scene__"
      return activeTwinNodeId
        ? rTarget === activeTwinNodeId
        : rTarget === "__scene__" || rTarget === "__all__" || !r.targetNodeId
    })
    .map((r) => ({
      id: r.id,
      ...(r.name ? { name: r.name } : {}),
      enabled: r.enabled,
      trigger: r.trigger,
      ...(typeof r.triggerThreshold === "number" && Number.isFinite(r.triggerThreshold)
        ? { triggerThreshold: r.triggerThreshold }
        : {}),
      ...(r.dataConditionId ? { dataConditionId: r.dataConditionId } : {}),
      ...(r.eventName ? { eventName: r.eventName } : {}),
      action: r.action,
      target: r.target,
      ...(r.targetStateId ? { targetStateId: r.targetStateId } : {}),
      order: r.order === "sequential" ? "sequential" : "parallel",
      delayMs: r.delayMs ?? 0,
      ...(r.actionPayload ? { actionPayload: r.actionPayload } : {}),
    }))
}

export function mergeScopedTwinRules(
  prevInteractions: readonly TwinInteractionRule[] | undefined,
  activeTwinNodeId: string | undefined,
  nextScopedRules: readonly InteractionRule[],
): TwinInteractionRule[] {
  const scopeId = activeTwinNodeId ?? "__scene__"
  const preserved = (prevInteractions ?? []).filter((r) => {
    const rTarget = r.targetNodeId?.trim() || "__scene__"
    return activeTwinNodeId
      ? rTarget !== scopeId
      : rTarget !== "__scene__" && rTarget !== "__all__" && Boolean(r.targetNodeId)
  })
  const mapped: TwinInteractionRule[] = nextScopedRules.map((r) => ({
    id: r.id,
    ...(r.name ? { name: r.name } : {}),
    enabled: r.enabled,
    trigger: r.trigger,
    ...(typeof r.triggerThreshold === "number" && Number.isFinite(r.triggerThreshold)
      ? { triggerThreshold: r.triggerThreshold }
      : {}),
    targetNodeId: scopeId,
    action: r.action,
    target: r.target,
    ...(r.eventName ? { eventName: r.eventName } : {}),
    ...(r.actionPayload ? { actionPayload: r.actionPayload } : {}),
    delayMs: r.delayMs ?? 0,
    ...(r.order ? { order: r.order } : {}),
    ...(r.dataConditionId ? { dataConditionId: r.dataConditionId } : {}),
    ...(r.targetStateId ? { targetStateId: r.targetStateId } : {}),
  }))
  return [...preserved, ...mapped]
}

export function scopeTwinExtensionsForTarget(
  extensions: readonly TwinExtensionScript[] | undefined,
  activeTwinNodeId?: string,
): DevScriptEntry[] {
  return (extensions ?? [])
    .filter((ext) => {
      const eTarget = ext.targetNodeId?.trim() || "__scene__"
      return activeTwinNodeId
        ? eTarget === activeTwinNodeId
        : eTarget === "__scene__" || !ext.targetNodeId
    })
    .map((ext) => {
      const settingsJson = parseTwinExtensionSettingsJson(ext)
      return {
        id: ext.id,
        name: ext.name,
        hook: parseTwinExtensionHook(ext),
        enabled: ext.enabled,
        code: stripTwinExtensionHookPragma(ext.code),
        ...(settingsJson ? { settingsJson } : {}),
      }
    })
}

export function mergeScopedTwinExtensions(
  prevExtensions: readonly TwinExtensionScript[] | undefined,
  activeTwinNodeId: string | undefined,
  nextScopedScripts: readonly DevScriptEntry[],
): TwinExtensionScript[] {
  const scopeId = activeTwinNodeId ?? "__scene__"
  const preserved = (prevExtensions ?? []).filter((ext) => {
    const eTarget = ext.targetNodeId?.trim() || "__scene__"
    return activeTwinNodeId
      ? eTarget !== scopeId
      : eTarget !== "__scene__" && Boolean(ext.targetNodeId)
  })
  const mapped: TwinExtensionScript[] = nextScopedScripts.map((s) => {
    const applied = applyTwinExtensionHook(
      {
        id: s.id,
        ...(activeTwinNodeId ? { targetNodeId: activeTwinNodeId } : {}),
        name: s.name,
        hook: s.hook,
        enabled: s.enabled,
        code: s.code,
        ...(s.settingsJson ? { settingsJson: s.settingsJson } : {}),
      },
      s.hook ?? "mounted",
    )
    const { settingsJson: _omitSettings, ...twinExt } = applied
    void _omitSettings
    return twinExt
  })
  return [...preserved, ...mapped]
}

const E8_NORMALIZE_PROP_FIELDS = [
  "position",
  "independentOrigin",
  "mark-offset",
  "mark-rotation",
  "mark-size",
  "coordinate-data",
  "mark-location-data",
  "start-coordinate-data",
  "end-coordinate-data",
  "points",
] as const

export function normalizeTwinSceneChineseCommas(prev: TwinSceneDocument): TwinSceneDocument {
  const normVal = (val: unknown): unknown => {
    if (typeof val === "string") return normalizeChineseCommaString(val).text
    if (Array.isArray(val)) return val.map(normVal)
    return val
  }
  const nextNodes = (prev.nodes ?? []).map((node) => {
    let changed = false
    const nextNode: TwinSceneNode = { ...node }
    if (node.position) {
      const normPos = normVal(node.position) as TwinSceneNode["position"]
      nextNode.position = normPos
      changed = true
    }
    if (node.independentOrigin) {
      const normOrigin = normVal(node.independentOrigin) as TwinSceneNode["independentOrigin"]
      nextNode.independentOrigin = normOrigin
      changed = true
    }
    if (node.props && typeof node.props === "object") {
      const nextProps: Record<string, unknown> = { ...node.props }
      for (const field of E8_NORMALIZE_PROP_FIELDS) {
        if (nextProps[field] !== undefined) {
          nextProps[field] = normVal(nextProps[field])
          changed = true
        }
      }
      if (Array.isArray(nextProps.items)) {
        nextProps.items = (nextProps.items as Array<Record<string, unknown>>).map((item) => {
          if (!item || typeof item !== "object") return item
          return {
            ...item,
            ...(item.position !== undefined ? { position: normVal(item.position) } : {}),
            ...(item.lonLatAlt !== undefined ? { lonLatAlt: normVal(item.lonLatAlt) } : {}),
            ...(item["coordinate-data"] !== undefined
              ? { "coordinate-data": normVal(item["coordinate-data"]) }
              : {}),
          }
        })
        changed = true
      }
      nextNode.props = nextProps
    }
    return changed ? nextNode : node
  })
  return { ...prev, nodes: nextNodes }
}

function resolveTwinPieceDisplayTitle(
  selectedTwinTarget: TwinSelectedTarget | undefined,
  activeTwinNode: TwinSceneNode | undefined,
  scene: EditableScene,
): string {
  if (selectedTwinTarget?.kind === "scene") return "场景"
  if (selectedTwinTarget?.kind === "sky") return "天空"
  if (selectedTwinTarget?.kind === "camera") {
    const cam = scene.cameras?.find((c) => c.id === selectedTwinTarget.id)
    switch (cam?.kind) {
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
  if (selectedTwinTarget?.kind === "material") {
    const mat = scene.materials?.find((m) => m.id === selectedTwinTarget.id)
    if (mat?.props?.isShallowWaterMaterial) return "浅水模拟材质"
    if (mat?.kind === "water") return "水体材质"
    if (mat?.kind === "aoRegion") return "AO区域"
    return "PBR材质"
  }
  if (!activeTwinNode) return "场景"
  if (isMap3dRootNode(activeTwinNode)) return "场景模型"
  if (isMap3dSubGroupNode(activeTwinNode)) return "模型组"
  if (isMap3dMeshNode(activeTwinNode)) return "网格模型"
  if (activeTwinNode.kind === "marker") return "标记组"
  if (activeTwinNode.kind === "water") {
    switch (activeTwinNode.props?.waterKind) {
      case "lake":
        return "湖泊"
      case "pool":
        return "泳池"
      case "river":
        return "河流"
      case "ocean":
      default:
        return "海洋"
    }
  }
  if (activeTwinNode.kind === "shallowWater") return "浅水模拟"
  if (activeTwinNode.kind === "materialBrush") return "材质笔刷"
  if (activeTwinNode.kind === "terrain") return "地形"
  if (
    activeTwinNode.kind === "primitive" &&
    (activeTwinNode.props?.shape === "ground" || activeTwinNode.props?.shape === "plane")
  ) {
    return "平面"
  }
  if (activeTwinNode.kind === "panorama") return "摄影半球"
  if (isLightsFolderNode(activeTwinNode)) return "灯光"
  if (
    isFunctionalAreasFolderNode(activeTwinNode) ||
    isAnimationsFolderNode(activeTwinNode) ||
    isParticlesFolderNode(activeTwinNode)
  ) {
    return "子组件组"
  }
  if (
    activeTwinNode.kind === "transformGroup" &&
    (activeTwinNode.props?.folderRole === "surface" || activeTwinNode.id === "group-surface")
  ) {
    return "子组件组"
  }
  if (
    activeTwinNode.kind === "transformGroup" &&
    (activeTwinNode.props?.folderRole === "panorama" ||
      activeTwinNode.id === "group-panorama" ||
      activeTwinNode.name === "全景层")
  ) {
    return "全景"
  }
  if (activeTwinNode.kind === "pathAnimation") return "动画"
  if (activeTwinNode.kind === "layerAnimation") return "分层动画"
  if (activeTwinNode.kind === "explodeAnimation") return "爆炸动画"
  if (activeTwinNode.kind === "carouselAnimation") return "轮播动画"
  if (activeTwinNode.kind === "particleSystem") {
    return activeTwinNode.props?.particleRole === "particle" ||
      activeTwinNode.props?.particleRole === "particle-data"
      ? "子组件"
      : "粒子组"
  }
  if (activeTwinNode.kind === "spotLight") return "聚光灯"
  if (activeTwinNode.kind === "pointLight") return "点光源"
  const pieceType = activeTwinNode.props?.kitPieceType
  if (pieceType === "model-manager-v2" || pieceType === "model-piece-v2") return "库模型"
  if (pieceType === "piece-group") return "内联节点"
  if (pieceType === "inline-library-mesh") {
    return activeTwinNode.props?.inlineMeshKind === "inline-library-model"
      ? "内联库模型节点"
      : "内联库高性能模型"
  }
  if (pieceType === "inline-primitive-leaf") return "图元节点"
  if (pieceType === "model-path") return "模型路径"
  if (pieceType === "enclosure") return "圈地"
  if (pieceType === "enclosure-wall") return "围墙"
  if (pieceType === "tree-manager" || activeTwinNode.kind === "vegetationBrush") return "植被笔刷"
  if (pieceType === "vegetation-group") return "子组件组"
  if (pieceType === "source-mesh-group") return "源网格组"
  if (pieceType === "thin-instance" || activeTwinNode.kind === "instancedMesh") {
    return "网格模型实例"
  }
  if (pieceType === "water-producer") return "出水点"
  if (pieceType === "pbr-material-proxy") return activeTwinNode.name || "地形材质"
  if (pieceType === "terrain-material-layer") return activeTwinNode.name || "地形材质层"
  if (pieceType === "animation") return "动画"
  if (pieceType === "ao-region") return "AO区域"
  if (pieceType === "decal") return "贴花"
  if (pieceType === "physics-constraint") {
    switch (activeTwinNode.props?.constraintType) {
      case "ballAndSocket":
        return "球和套接约束"
      case "distance":
        return "距离约束"
      case "prismatic":
        return "棱柱约束"
      case "slider":
        return "滑动约束"
      case "hinge":
      default:
        return "铰链约束"
    }
  }
  if (activeTwinNode.kind === "gltfModel" || pieceType === "gltf") return "场景模型"
  if (
    activeTwinNode.kind === "transformGroup" &&
    (activeTwinNode.props?.folderRole === "models" || activeTwinNode.id === "group-models")
  ) {
    return "模型层"
  }
  if (activeTwinNode.kind === "transformGroup" && !activeTwinNode.props?.folderRole) {
    return "模型组"
  }
  if (activeTwinNode.kind === "primitive") {
    if (pieceType === "mesh" || activeTwinNode.props?.gltfSubMesh === true) {
      return "网格模型(Mesh)"
    }
    switch (activeTwinNode.props?.shape) {
      case "box":
        return "立方体"
      case "sphere":
        return "球体"
      case "cylinder":
        return "圆柱体"
      case "cone":
        return "圆锥体"
      case "polygonPlane":
        return "多边形平面"
      case "curvedPatch":
        return "曲线面片"
      default:
        return "网格模型(Mesh)"
    }
  }
  return activeTwinNode.name || activeTwinNode.id
}

function TwinSceneDataTab({
  hostLayers = [],
  onSaveReading,
  scene,
  selectedTwinTarget,
  activeTwinNodeId,
  activeTwinNode,
  dataSources,
  projectDataConditions,
  plottingDiagnostics,
  disabled,
  dataOpen,
  onDataOpenChange,
  dataLocked,
  onToggleDataLock,
  onUpdateTwinScene,
  onOpenDataSourceModal,
  onOpenDataConditionsModal,
  onRefreshData,
}: {
  scene: EditableScene
  selectedTwinTarget?: TwinSelectedTarget
  activeTwinNodeId?: string
  activeTwinNode?: TwinSceneNode
  dataSources: DataSourceDef[]
  projectDataConditions: DataConditionDef[]
  hostLayers?: readonly EditableLayer[]
  onSaveReading?: (edit: ReadingEdit) => void
  plottingDiagnostics: readonly { layerId: string; nodeId: string; code: number; message: string }[]
  disabled: boolean
  dataOpen: boolean
  onDataOpenChange: (open: boolean) => void
  dataLocked: boolean
  onToggleDataLock: () => void
  onUpdateTwinScene?: (updater: (prev: TwinSceneDocument) => TwinSceneDocument, label?: string) => void
  onOpenDataSourceModal?: (mode: "add" | "edit", sourceId?: string) => void
  onOpenDataConditionsModal?: () => void
  onRefreshData?: () => void
}) {
  const nodes = scene.nodes ?? []
  const [readingId, setReadingId] = useState("")
  const allBindings = scene.dataBindings ?? []
  const scopedBindings = activeTwinNodeId
    ? allBindings.filter((b) => b.targetNodeId === activeTwinNodeId)
    : allBindings

  const e8Diagnostics: TwinE8Diagnostic[] = validateTwinPlottingE8({
    ...scene,
    nodes: activeTwinNodeId ? nodes.filter((n) => n.id === activeTwinNodeId) : nodes,
    dataBindings: scopedBindings,
  })
  const hasChineseComma = e8Diagnostics.some((d) => d.code === "chineseComma")
  const duplicateMarkerDiags = e8Diagnostics.filter((d) => d.code === "duplicateMarkerKey")

  const commitBindings = (nextScoped: TwinDataBinding[], label = "更新三维数据绑定") => {
    if (!onUpdateTwinScene) return
    onUpdateTwinScene((prev) => {
      const prevBindings = prev.dataBindings ?? []
      const nextAll = activeTwinNodeId
        ? [...prevBindings.filter((b) => b.targetNodeId !== activeTwinNodeId), ...nextScoped]
        : nextScoped
      return { ...prev, dataBindings: nextAll }
    }, label)
  }

  const updateBinding = (bindingId: string, updater: (prev: TwinDataBinding) => TwinDataBinding) => {
    commitBindings(
      scopedBindings.map((b) => (b.id === bindingId ? updater(b) : b)),
      "修改三维数据绑定",
    )
  }

  const updateFieldMap = (bindingId: string, key: string, value: string) => {
    updateBinding(bindingId, (b) => {
      const nextMap = { ...b.fieldMap }
      if (key === "key") delete nextMap["mark-key"]
      if (key === "markerKeyFilter" && nextMap.readingMode) nextMap.monitorKey = value.trim()
      if (value) nextMap[key] = value
      else delete nextMap[key]
      return { ...b, fieldMap: nextMap }
    })
  }

  const handleAddBinding = () => {
    const defaultNodeId = activeTwinNodeId ?? nodes[0]?.id ?? ""
    const created: TwinDataBinding = {
      id: makeLocalId("tdb"),
      targetNodeId: defaultNodeId,
      mode: "space",
      sourceId: dataSources[0]?.id ?? "",
      fieldMap: {},
      tweenMs: 300,
      microScript: "",
    }
    commitBindings([...scopedBindings, created], "添加三维数据绑定")
  }

  const actionDisabled = disabled || dataLocked
  const relField =
    typeof activeTwinNode?.props?.["relationship-field"] === "string"
      ? (activeTwinNode.props["relationship-field"] as string)
      : ""
  const relValue =
    typeof activeTwinNode?.props?.["relationship-value"] === "string"
      ? (activeTwinNode.props["relationship-value"] as string)
      : ""

  const updateNodeDataProp = (key: string, val: unknown) => {
    if (!onUpdateTwinScene || !activeTwinNode) return
    onUpdateTwinScene(
      (prev) => ({
        ...prev,
        nodes: (prev.nodes ?? []).map((n) =>
          n.id === activeTwinNode.id
            ? {
                ...n,
                props: {
                  ...n.props,
                  [key]: val,
                },
              }
            : n,
        ),
      }),
      "更新节点数据字段",
    )
  }

  const updateNodeDataProps = (patch: Record<string, unknown>) => {
    if (!onUpdateTwinScene || !activeTwinNode) return
    onUpdateTwinScene(
      (prev) => ({
        ...prev,
        nodes: (prev.nodes ?? []).map((n) =>
          n.id === activeTwinNode.id
            ? {
                ...n,
                props: {
                  ...n.props,
                  ...patch,
                },
              }
            : n,
        ),
      }),
      "更新节点数据字段",
    )
  }

  const updateNodeRelationship = (key: "relationship-field" | "relationship-value", val: string) => {
    updateNodeDataProp(key, val)
  }

  const [panoDataSubTab, setPanoDataSubTab] = useState<"public" | "own">("own")
  const [map3dByNameOpen, setMap3dByNameOpen] = useState(true)
  const [map3dValueMapOpen, setMap3dValueMapOpen] = useState(true)
  const [map3dRelOpen, setMap3dRelOpen] = useState(true)
  const [map3dLinkageOpen, setMap3dLinkageOpen] = useState(true)
  const [map3dSelectionOpen, setMap3dSelectionOpen] = useState(true)
  const [map3dFilterOpen, setMap3dFilterOpen] = useState(true)
  const [extraDataSectionsOpen, setExtraDataSectionsOpen] = useState<Record<string, boolean>>({})
  const isExtraDataOpen = (key: string) => extraDataSectionsOpen[key] ?? true
  const setExtraDataOpen = (key: string, open: boolean) =>
    setExtraDataSectionsOpen((prev) => ({ ...prev, [key]: open }))
  const isPanoramaOrFolder = Boolean(
    activeTwinNode &&
      (activeTwinNode.kind === "panorama" ||
        (activeTwinNode.kind === "transformGroup" &&
          (activeTwinNode.props?.folderRole === "panorama" ||
            activeTwinNode.id === "group-panorama" ||
            activeTwinNode.name === "全景层"))),
  )

  if (activeTwinNode && isMap3dAnyNode(activeTwinNode)) {
    const mapRoot = findMap3dRootForNode(activeTwinNode, nodes) ?? activeTwinNode
    const rootProps = mapRoot.props ?? {}
    const updateMapRootProp = (key: string, val: unknown) => {
      if (!onUpdateTwinScene) return
      onUpdateTwinScene(
        (prev) => ({
          ...prev,
          nodes: (prev.nodes ?? []).map((n) =>
            n.id === mapRoot.id
              ? {
                  ...n,
                  props: {
                    ...n.props,
                    [key]: val,
                  },
                }
              : n,
          ),
        }),
        "更新 3D 地图数据配置",
      )
    }

    const updateMapRootProps = (patch: Record<string, unknown>) => {
      if (!onUpdateTwinScene) return
      onUpdateTwinScene(
        (prev) => ({
          ...prev,
          nodes: (prev.nodes ?? []).map((n) =>
            n.id === mapRoot.id
              ? {
                  ...n,
                  props: {
                    ...n.props,
                    ...patch,
                  },
                }
              : n,
          ),
        }),
        "更新 3D 地图数据配置",
      )
    }

    const visNameField =
      typeof rootProps.controlVisibleNameField === "string" ? rootProps.controlVisibleNameField : ""
    const visValField =
      typeof rootProps.controlVisibleValueField === "string"
        ? rootProps.controlVisibleValueField
        : ""
    const colNameField =
      typeof rootProps.controlColorNameField === "string" ? rootProps.controlColorNameField : ""
    const colValField =
      typeof rootProps.controlColorValueField === "string" ? rootProps.controlColorValueField : ""
    const valNameField =
      typeof rootProps.controlValueNameField === "string" ? rootProps.controlValueNameField : ""
    const valField =
      typeof rootProps.controlValueField === "string" ? rootProps.controlValueField : ""
    const valLabel =
      typeof rootProps.controlValueLabel === "string" ? rootProps.controlValueLabel : ""
    const choroplethEnabled = rootProps.controlValueChoroplethEnabled === true
    const rampPreset: Map3dColorRampPreset =
      rootProps.controlColorRampPreset === "heat" ||
      rootProps.controlColorRampPreset === "emerald" ||
      rootProps.controlColorRampPreset === "gold" ||
      rootProps.controlColorRampPreset === "custom"
        ? rootProps.controlColorRampPreset
        : "ocean"
    const colorSteps =
      typeof rootProps.controlColorSteps === "number" && Number.isFinite(rootProps.controlColorSteps)
        ? Math.max(0, Math.min(8, Math.trunc(rootProps.controlColorSteps)))
        : 0
    const valueLiftMax =
      typeof rootProps.controlValueLiftMax === "number" &&
      Number.isFinite(rootProps.controlValueLiftMax)
        ? rootProps.controlValueLiftMax
        : 0
    const popupInjectEnabled = rootProps.controlPopupInjectEnabled !== false
    const selectedPublicSourceId =
      typeof rootProps.publicDataSourceId === "string" && rootProps.publicDataSourceId.trim()
        ? rootProps.publicDataSourceId.trim()
        : (dataSources[0]?.id ?? "")
    const rampPreviewColors =
      rampPreset === "custom"
        ? [
            typeof rootProps.controlValueColorLow === "string"
              ? rootProps.controlValueColorLow
              : "#0c4a6e",
            typeof rootProps.controlValueColorMid === "string"
              ? rootProps.controlValueColorMid
              : "#0284c7",
            typeof rootProps.controlValueColorHigh === "string"
              ? rootProps.controlValueColorHigh
              : "#38bdf8",
          ]
        : MAP3D_COLOR_RAMPS[rampPreset].colors

    const dataScope: "public" | "own" = rootProps.dataSourceScope === "public" ? "public" : "own"
    const filterMode =
      typeof activeTwinNode.props?.dataFilterMode === "string"
        ? activeTwinNode.props.dataFilterMode
        : typeof activeTwinNode.props?.["filter-condition"] === "string"
          ? activeTwinNode.props["filter-condition"]
          : "no-condition"
    const map3dFilterEnabled =
      activeTwinNode.props?.dataFilterEnabled !== undefined
        ? Boolean(activeTwinNode.props.dataFilterEnabled)
        : activeTwinNode.props?.filter !== undefined
          ? Boolean(activeTwinNode.props.filter)
          : filterMode !== "no-condition"
    const conditionField =
      typeof activeTwinNode.props?.dataConditionField === "string"
        ? activeTwinNode.props.dataConditionField
        : ""
    const broadcastEnabled = Boolean(
      activeTwinNode.props?.linkageBroadcastEnabled ?? activeTwinNode.props?.["linkage-out"],
    )
    const receiveEnabled = Boolean(
      activeTwinNode.props?.linkageReceiveEnabled ?? activeTwinNode.props?.["linkage-in"],
    )
    const rowCarousel = Boolean(rootProps.rowCarouselEnabled)
    const ownDataJson =
      typeof rootProps.ownDataJson === "string"
        ? rootProps.ownDataJson
        : "[\n  {\n    \"name\": \"\",\n    \"visible\": true,\n    \"color\": \"#38bdf8\"\n  }\n]"
    const matchedOverrides = evaluateMap3dNameDataControl(nodes, mapRoot)
    const activeRegionName =
      typeof activeTwinNode.props?.mapSubRegionName === "string" &&
      activeTwinNode.props.mapSubRegionName.trim()
        ? activeTwinNode.props.mapSubRegionName.trim()
        : isMap3dSubNode(activeTwinNode)
          ? activeTwinNode.name
          : ""
    const activeNodeOverride =
      matchedOverrides.get(activeTwinNode.id) ??
      (isMap3dSubGroupNode(activeTwinNode)
        ? nodes
            .filter((n) => n.parentId === activeTwinNode.id)
            .map((n) => matchedOverrides.get(n.id))
            .find((ov) => Boolean(ov))
        : undefined)

    const addCurrentRegionDataRow = () => {
      if (!onUpdateTwinScene || !activeRegionName) return
      let existingRows: Record<string, unknown>[] = []
      try {
        const parsed = JSON.parse(ownDataJson)
        if (Array.isArray(parsed)) {
          existingRows = parsed.filter(
            (r): r is Record<string, unknown> => Boolean(r && typeof r === "object"),
          )
        }
      } catch {
        existingRows = []
      }
      const keyField = valNameField || colNameField || visNameField || "name"
      const nextRows = existingRows.filter(
        (r) => String(r[keyField] ?? "").trim() !== "" && String(r[keyField] ?? "").trim() !== activeRegionName,
      )
      nextRows.push({
        [keyField]: activeRegionName,
        [valField || "value"]: 860,
        [visValField || "visible"]: true,
        ...(colValField ? { [colValField]: "#38bdf8" } : {}),
        等级: "重点区域",
      })
      onUpdateTwinScene(
        (prev) => ({
          ...prev,
          nodes: (prev.nodes ?? []).map((n) =>
            n.id === mapRoot.id
              ? {
                  ...n,
                  props: {
                    ...n.props,
                    dataSourceScope: "own",
                    controlVisibleNameField: visNameField || keyField,
                    controlVisibleValueField: visValField || "visible",
                    controlValueNameField: valNameField || keyField,
                    controlValueField: valField || "value",
                    controlValueLabel: valLabel || "综合指标",
                    controlValueChoroplethEnabled: true,
                    controlPopupInjectEnabled: true,
                    ownDataJson: JSON.stringify(nextRows, null, 2),
                  },
                }
              : n,
          ),
        }),
        `添加区域 ${activeRegionName} 数据行`,
      )
    }

    const fillSampleMapData = () => {
      const sampleNames = Array.from(
        new Set(
          nodes
            .filter(
              (n) =>
                isMap3dSubGroupNode(n) &&
                typeof n.props?.mapSubRegionName === "string" &&
                findMap3dRootForNode(n, nodes)?.id === mapRoot.id,
            )
            .map((n) => String(n.props!.mapSubRegionName)),
        ),
      ).slice(0, 8)
      const sampleMetrics = [980, 820, 690, 540, 410, 320, 210, 130]
      const sampleTiers = ["核心区", "高增长", "增长区", "稳健区", "潜力区", "监测区", "基础区", "生态区"]
      const sampleRows = (sampleNames.length > 0 ? sampleNames : [mapRoot.name]).map(
        (regionName, idx) => ({
          name: regionName,
          value: sampleMetrics[idx % sampleMetrics.length] ?? 300,
          visible: true,
          状态: sampleTiers[idx % sampleTiers.length],
        }),
      )
      if (!onUpdateTwinScene) return
      onUpdateTwinScene(
        (prev) => ({
          ...prev,
          nodes: (prev.nodes ?? []).map((n) =>
            n.id === mapRoot.id
              ? {
                  ...n,
                  props: {
                    ...n.props,
                    dataSourceScope: "own",
                    controlVisibleNameField: visNameField || "name",
                    controlVisibleValueField: visValField || "visible",
                    controlValueNameField: valNameField || "name",
                    controlValueField: valField || "value",
                    controlValueLabel: valLabel || "综合指数",
                    controlValueChoroplethEnabled: true,
                    controlColorRampPreset: rampPreset,
                    controlValueLiftMax: valueLiftMax > 0 ? valueLiftMax : 0.14,
                    controlPopupInjectEnabled: true,
                    ownDataJson: JSON.stringify(sampleRows, null, 2),
                  },
                }
              : n,
          ),
        }),
        "填充 3D 地图数据驱动热力与抬升示例",
      )
    }

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        {isMap3dSubNode(activeTwinNode) && activeRegionName && (
          <div className="flex flex-col gap-1.5 border-b border-border bg-card px-2.5 py-2">
            <div className="flex items-center justify-between gap-1.5">
              <span className="truncate text-xs font-medium text-foreground">
                当前区域：{activeRegionName}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={actionDisabled}
                className="h-5 shrink-0 rounded-[2px] px-1.5 text-[10px]"
                onClick={addCurrentRegionDataRow}
              >
                绑定当前区域数据
              </Button>
            </div>
            {activeNodeOverride ? (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-primary">
                <span>已命中数据驱动：</span>
                {activeNodeOverride.color && (
                  <span className="inline-flex items-center gap-1 font-mono">
                    <span
                      className="inline-block size-2.5 rounded-[2px] border border-border"
                      style={{ backgroundColor: activeNodeOverride.color }}
                    />
                    {activeNodeOverride.color}
                  </span>
                )}
                {activeNodeOverride.metricValue !== undefined && (
                  <Badge variant="outline" className="h-4 px-1 font-mono text-[10px]">
                    {activeNodeOverride.metricLabel ?? "数值"}: {String(activeNodeOverride.metricValue)}
                  </Badge>
                )}
                {activeNodeOverride.liftY !== undefined && activeNodeOverride.liftY > 0 && (
                  <Badge variant="outline" className="h-4 px-1 font-mono text-[10px]">
                    +{activeNodeOverride.liftY}
                  </Badge>
                )}
                {activeNodeOverride.visible !== undefined && (
                  <Badge variant="outline" className="h-4 px-1 text-[10px]">
                    {activeNodeOverride.visible ? "显示" : "隐藏"}
                  </Badge>
                )}
              </div>
            ) : (
              <span className="text-[11px] text-muted-foreground">
                未命中「由名称控制」规则，可点击上方按钮快速生成该区域数据行
              </span>
            )}
          </div>
        )}
        <InspectorSection
          title="由名称控制"
          open={map3dByNameOpen}
          onOpenChange={setMap3dByNameOpen}
          locked={dataLocked}
          onToggleLock={onToggleDataLock}
          onReset={() =>
            updateMapRootProps({
              controlVisibleNameField: "",
              controlVisibleValueField: "",
              controlColorNameField: "",
              controlColorValueField: "",
            })
          }
        >
          <div className="flex flex-col gap-2 px-2.5 py-2">
            <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/70 bg-card/40 p-2">
              <span className="text-[11px] font-medium text-muted-foreground">控制显示</span>
              <FieldGroup className="gap-1.5">
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[68px] text-xs font-normal">物体名称</FieldLabel>
                  <Input
                    value={visNameField}
                    disabled={actionDisabled}
                    aria-label="控制显示-物体名称字段"
                    placeholder="拖入或输入字段 (如 name)"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => updateMapRootProp("controlVisibleNameField", e.target.value)}
                  />
                </Field>
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[68px] text-xs font-normal">是否显示</FieldLabel>
                  <Input
                    value={visValField}
                    disabled={actionDisabled}
                    aria-label="控制显示-是否显示字段"
                    placeholder="拖入或输入字段 (如 visible)"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => updateMapRootProp("controlVisibleValueField", e.target.value)}
                  />
                </Field>
              </FieldGroup>
            </div>

            <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/70 bg-card/40 p-2">
              <span className="text-[11px] font-medium text-muted-foreground">控制颜色</span>
              <FieldGroup className="gap-1.5">
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[68px] text-xs font-normal">物体名称</FieldLabel>
                  <Input
                    value={colNameField}
                    disabled={actionDisabled}
                    aria-label="控制颜色-物体名称字段"
                    placeholder="拖入或输入字段 (如 name)"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => updateMapRootProp("controlColorNameField", e.target.value)}
                  />
                </Field>
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[68px] text-xs font-normal">物体颜色</FieldLabel>
                  <Input
                    value={colValField}
                    disabled={actionDisabled}
                    aria-label="控制颜色-物体颜色字段"
                    placeholder="拖入或输入字段 (如 color)"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => updateMapRootProp("controlColorValueField", e.target.value)}
                  />
                </Field>
              </FieldGroup>
            </div>

            {matchedOverrides.size > 0 && (
              <div className="flex items-center justify-between rounded-[2px] bg-primary/10 px-2 py-1 text-[11px] text-primary">
                <span>已生效匹配子元素</span>
                <Badge variant="outline" className="h-4 px-1 font-mono text-[10px]">
                  {matchedOverrides.size} 项
                </Badge>
              </div>
            )}
          </div>
        </InspectorSection>

        <InspectorSection
          title="数值映射（热力设色 / 抬升）"
          open={map3dValueMapOpen}
          onOpenChange={setMap3dValueMapOpen}
          onReset={() =>
            updateMapRootProps({
              controlValueNameField: "",
              controlValueField: "",
              controlValueLabel: "",
              controlValueChoroplethEnabled: false,
              controlColorRampPreset: "ocean",
              controlColorSteps: 0,
              controlValueColorLow: "#0c4a6e",
              controlValueColorMid: "#0284c7",
              controlValueColorHigh: "#38bdf8",
              controlValueLiftMax: 0,
              controlPopupInjectEnabled: true,
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal">区域名称字段</FieldLabel>
              <Input
                value={valNameField}
                disabled={actionDisabled}
                aria-label="数值映射-区域名称字段"
                placeholder="默认 name（支持简称模糊匹配）"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateMapRootProp("controlValueNameField", e.target.value)}
              />
            </Field>
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal">数值字段</FieldLabel>
              <Input
                value={valField}
                disabled={actionDisabled}
                aria-label="数值映射-数值字段"
                placeholder="如 value / gdp"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateMapRootProp("controlValueField", e.target.value)}
              />
            </Field>
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal">指标显示名</FieldLabel>
              <Input
                value={valLabel}
                disabled={actionDisabled}
                aria-label="数值映射-指标显示名"
                placeholder="如 综合指数 / 产值(亿)"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateMapRootProp("controlValueLabel", e.target.value)}
              />
            </Field>
            <Field orientation="horizontal" className="justify-between">
              <FieldLabel className="text-xs font-normal">分段热力设色</FieldLabel>
              <Switch
                size="sm"
                checked={choroplethEnabled}
                disabled={actionDisabled}
                aria-label="分段热力设色"
                onCheckedChange={(v) => updateMapRootProp("controlValueChoroplethEnabled", v)}
              />
            </Field>
            {choroplethEnabled && (
              <>
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[72px] text-xs font-normal">色带方案</FieldLabel>
                  <Select
                    value={rampPreset}
                    disabled={actionDisabled}
                    onValueChange={(val) => updateMapRootProp("controlColorRampPreset", val)}
                  >
                    <SelectTrigger
                      aria-label="分段设色色带方案"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="ocean" className="text-xs">
                          科技青蓝
                        </SelectItem>
                        <SelectItem value="heat" className="text-xs">
                          热力橙红
                        </SelectItem>
                        <SelectItem value="emerald" className="text-xs">
                          生态翠绿
                        </SelectItem>
                        <SelectItem value="gold" className="text-xs">
                          尊贵鎏金
                        </SelectItem>
                        <SelectItem value="custom" className="text-xs">
                          自定义色带
                        </SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                <div
                  className="h-2 w-full rounded-[2px] border border-border/60"
                  style={{
                    background: `linear-gradient(90deg, ${rampPreviewColors.join(", ")})`,
                  }}
                />
                {rampPreset === "custom" && (
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        ["controlValueColorLow", "低值色", "#0c4a6e"],
                        ["controlValueColorMid", "中值色", "#0284c7"],
                        ["controlValueColorHigh", "高值色", "#38bdf8"],
                      ] as const
                    ).map(([propKey, lbl, fallback]) => (
                      <label
                        key={propKey}
                        className="flex items-center gap-1 rounded-[2px] border border-border bg-card px-1.5 py-0.5 text-[10px]"
                      >
                        <input
                          type="color"
                          disabled={actionDisabled}
                          aria-label={lbl}
                          value={
                            typeof rootProps[propKey] === "string" &&
                            String(rootProps[propKey]).startsWith("#")
                              ? String(rootProps[propKey])
                              : fallback
                          }
                          className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0"
                          onChange={(e) => updateMapRootProp(propKey, e.target.value)}
                        />
                        <span className="truncate text-muted-foreground">{lbl}</span>
                      </label>
                    ))}
                  </div>
                )}
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[72px] text-xs font-normal">色阶分段</FieldLabel>
                  <Select
                    value={String(colorSteps)}
                    disabled={actionDisabled}
                    onValueChange={(val) => updateMapRootProp("controlColorSteps", Number(val))}
                  >
                    <SelectTrigger
                      aria-label="色阶分段"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="0" className="text-xs">
                          连续渐变
                        </SelectItem>
                        <SelectItem value="3" className="text-xs">
                          3 段分级
                        </SelectItem>
                        <SelectItem value="4" className="text-xs">
                          4 段分级
                        </SelectItem>
                        <SelectItem value="5" className="text-xs">
                          5 段分级
                        </SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              </>
            )}
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal">数值抬升</FieldLabel>
              <InspectorDraftNumberInput
                step="any"
                min={0}
                max={2}
                value={valueLiftMax}
                fallback={0}
                disabled={actionDisabled}
                ariaLabel="数值抬升最大高度"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-xs"
                onCommit={(next) => updateMapRootProp("controlValueLiftMax", next)}
              />
            </Field>
            <Field orientation="horizontal" className="justify-between">
              <FieldLabel className="text-xs font-normal">自动注入面板指标</FieldLabel>
              <Switch
                size="sm"
                checked={popupInjectEnabled}
                disabled={actionDisabled}
                aria-label="自动注入面板指标"
                onCheckedChange={(v) => updateMapRootProp("controlPopupInjectEnabled", v)}
              />
            </Field>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="联动字段绑定"
          open={map3dRelOpen}
          onOpenChange={setMap3dRelOpen}
          onReset={() =>
            updateNodeDataProps({
              "relationship-field": "",
              "relationship-value": "",
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal">联动字段</FieldLabel>
              <Input
                value={relField}
                disabled={actionDisabled}
                aria-label="联动字段"
                placeholder="请输入联动字段"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeRelationship("relationship-field", e.target.value)}
              />
            </Field>
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal">联动值</FieldLabel>
              <Input
                value={relValue}
                disabled={actionDisabled}
                aria-label="联动值"
                placeholder="请输入联动值"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeRelationship("relationship-value", e.target.value)}
              />
            </Field>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="数据联动"
          open={map3dLinkageOpen}
          onOpenChange={setMap3dLinkageOpen}
          onReset={() =>
            updateNodeDataProps({
              linkageBroadcastEnabled: false,
              "linkage-out": false,
              linkageReceiveEnabled: false,
              "linkage-in": false,
              "linkage-advanced": false,
              "linkage-mode": "blacklist",
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <PropertyRow label="联动其他组件" switchRow disabled={actionDisabled} hideRoleMenu>
              <Switch
                size="sm"
                checked={broadcastEnabled}
                disabled={actionDisabled}
                aria-label="联动其他组件"
                onCheckedChange={(v) =>
                  updateNodeDataProps({
                    linkageBroadcastEnabled: v,
                    "linkage-out": v,
                  })
                }
              />
            </PropertyRow>
            <PropertyRow label="受其他组件联动" switchRow disabled={actionDisabled} hideRoleMenu>
              <Switch
                size="sm"
                checked={receiveEnabled}
                disabled={actionDisabled}
                aria-label="受其他组件联动"
                onCheckedChange={(v) =>
                  updateNodeDataProps({
                    linkageReceiveEnabled: v,
                    "linkage-in": v,
                  })
                }
              />
            </PropertyRow>
            {(broadcastEnabled || receiveEnabled) && (
              <>
                <Field orientation="horizontal" className="justify-between">
                  <FieldLabel className="text-xs font-normal">高级设置</FieldLabel>
                  <Switch
                    size="sm"
                    checked={Boolean(activeTwinNode.props?.["linkage-advanced"])}
                    disabled={actionDisabled}
                    aria-label="数据联动高级设置"
                    onCheckedChange={(v) => updateNodeDataProp("linkage-advanced", v)}
                  />
                </Field>
                {Boolean(activeTwinNode.props?.["linkage-advanced"]) && (
                  <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                    <FieldLabel className="w-[72px] text-xs font-normal">选择模式</FieldLabel>
                    <Select
                      value={
                        activeTwinNode.props?.["linkage-mode"] === "whitelist"
                          ? "whitelist"
                          : "blacklist"
                      }
                      disabled={actionDisabled}
                      onValueChange={(val) => updateNodeDataProp("linkage-mode", val)}
                    >
                      <SelectTrigger
                        aria-label="联动选择模式"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="blacklist" className="text-xs">
                            黑名单模式
                          </SelectItem>
                          <SelectItem value="whitelist" className="text-xs">
                            白名单模式
                          </SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              </>
            )}
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="选中传递"
          open={map3dSelectionOpen}
          onOpenChange={setMap3dSelectionOpen}
          onReset={() =>
            updateNodeDataProps({
              "selection-out": false,
              "selection-in": false,
              "selection-advanced": false,
              "selection-mode": "blacklist",
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <PropertyRow
              label="传递给其他组件"
              tooltip={SHANHAIBI_TOOLTIPS.elementDataSelectionOut}
              switchRow
              disabled={actionDisabled}
              hideRoleMenu
            >
              <Switch
                size="sm"
                checked={Boolean(activeTwinNode.props?.["selection-out"])}
                disabled={actionDisabled}
                aria-label="传递给其他组件"
                onCheckedChange={(v) => updateNodeDataProp("selection-out", v)}
              />
            </PropertyRow>
            <PropertyRow
              label="接收其他组件传递"
              tooltip={SHANHAIBI_TOOLTIPS.elementDataSelectionIn}
              switchRow
              disabled={actionDisabled}
              hideRoleMenu
            >
              <Switch
                size="sm"
                checked={Boolean(activeTwinNode.props?.["selection-in"])}
                disabled={actionDisabled}
                aria-label="接收其他组件传递"
                onCheckedChange={(v) => updateNodeDataProp("selection-in", v)}
              />
            </PropertyRow>
            {(Boolean(activeTwinNode.props?.["selection-out"]) ||
              Boolean(activeTwinNode.props?.["selection-in"])) && (
              <>
                <Field orientation="horizontal" className="justify-between">
                  <FieldLabel className="text-xs font-normal">高级设置</FieldLabel>
                  <Switch
                    size="sm"
                    checked={Boolean(activeTwinNode.props?.["selection-advanced"])}
                    disabled={actionDisabled}
                    aria-label="选中传递高级设置"
                    onCheckedChange={(v) => updateNodeDataProp("selection-advanced", v)}
                  />
                </Field>
                {Boolean(activeTwinNode.props?.["selection-advanced"]) && (
                  <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                    <FieldLabel className="w-[72px] text-xs font-normal">选择模式</FieldLabel>
                    <Select
                      value={
                        activeTwinNode.props?.["selection-mode"] === "whitelist"
                          ? "whitelist"
                          : "blacklist"
                      }
                      disabled={actionDisabled}
                      onValueChange={(val) => updateNodeDataProp("selection-mode", val)}
                    >
                      <SelectTrigger
                        aria-label="选中传递选择模式"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="blacklist" className="text-xs">
                            黑名单模式
                          </SelectItem>
                          <SelectItem value="whitelist" className="text-xs">
                            白名单模式
                          </SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              </>
            )}
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="数据筛选"
          open={map3dFilterOpen}
          onOpenChange={setMap3dFilterOpen}
          dimmed={!map3dFilterEnabled}
          switchControl={{
            checked: map3dFilterEnabled,
            disabled: actionDisabled,
            ariaLabel: "数据筛选开关",
            onCheckedChange: (checked) => {
              const nextMode = checked
                ? filterMode !== "no-condition"
                  ? filterMode
                  : "data-row"
                : "no-condition"
              updateNodeDataProps({
                dataFilterEnabled: checked,
                filter: checked,
                dataFilterMode: nextMode,
                "filter-condition": nextMode,
              })
            },
          }}
          onReset={() =>
            updateNodeDataProps({
              dataFilterEnabled: false,
              filter: false,
              dataFilterMode: "no-condition",
              "filter-condition": "no-condition",
              dataFilterConditionId: "",
              "filter-condition-select": "",
              "filter-data-row-num": 1,
              "filter-data-start-rows-num": 1,
              "filter-data-rows": 10,
              "filter-table-field": "",
              "filter-table-field-condition": "=",
              "filter-table-field-value": "",
              dataConditionField: "",
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal">筛选条件</FieldLabel>
              <Select
                value={filterMode}
                disabled={actionDisabled}
                onValueChange={(val) =>
                  updateNodeDataProps({
                    dataFilterEnabled: val !== "no-condition",
                    filter: val !== "no-condition",
                    dataFilterMode: val,
                    "filter-condition": val,
                  })
                }
              >
                <SelectTrigger
                  aria-label="筛选条件"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="no-condition" className="text-xs">
                      不筛选
                    </SelectItem>
                    <SelectItem value="data-row" className="text-xs">
                      筛选数据源指定行
                    </SelectItem>
                    <SelectItem value="data-rows" className="text-xs">
                      筛选数据源指定条数
                    </SelectItem>
                    <SelectItem value="data-condition" className="text-xs">
                      选择数据条件
                    </SelectItem>
                    <SelectItem value="direct-judgment" className="text-xs">
                      直接判断
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            {filterMode === "data-row" && (
              <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                <FieldLabel className="w-[72px] text-xs font-normal">筛选行号</FieldLabel>
                <InspectorDraftNumberInput
                  step={1}
                  min={1}
                  integer
                  value={Math.max(1, Math.trunc(Number(activeTwinNode.props?.["filter-data-row-num"] ?? 1) || 1))}
                  fallback={1}
                  disabled={actionDisabled}
                  ariaLabel="筛选行号"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                  onCommit={(next) => updateNodeDataProp("filter-data-row-num", next)}
                />
              </Field>
            )}
            {filterMode === "data-rows" && (
              <>
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[72px] text-xs font-normal">筛选起始行号</FieldLabel>
                  <InspectorDraftNumberInput
                    step={1}
                    min={1}
                    integer
                    value={Math.max(1, Math.trunc(Number(activeTwinNode.props?.["filter-data-start-rows-num"] ?? 1) || 1))}
                    fallback={1}
                    disabled={actionDisabled}
                    ariaLabel="筛选起始行号"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onCommit={(next) => updateNodeDataProp("filter-data-start-rows-num", next)}
                  />
                </Field>
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[72px] text-xs font-normal">筛选条数</FieldLabel>
                  <InspectorDraftNumberInput
                    step={1}
                    min={1}
                    integer
                    value={Math.max(1, Math.trunc(Number(activeTwinNode.props?.["filter-data-rows"] ?? 1) || 1))}
                    fallback={1}
                    disabled={actionDisabled}
                    ariaLabel="筛选条数"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onCommit={(next) => updateNodeDataProp("filter-data-rows", next)}
                  />
                </Field>
              </>
            )}
            {filterMode === "data-condition" && projectDataConditions.length > 0 && (
              <Select
                value={String(activeTwinNode.props?.dataFilterConditionId ?? "__none__")}
                disabled={actionDisabled}
                onValueChange={(val) => {
                  const nextId = val === "__none__" ? "" : val
                  updateNodeDataProps({
                    dataFilterConditionId: nextId,
                    "filter-condition-select": nextId,
                  })
                }}
              >
                <SelectTrigger aria-label="选择筛选条件" className="h-6 rounded-[2px] text-xs">
                  <SelectValue placeholder="选择数据条件..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="__none__" className="text-xs">
                      未选择
                    </SelectItem>
                    {projectDataConditions.map((cond) => (
                      <SelectItem key={cond.id} value={cond.id} className="text-xs">
                        {cond.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}
            {filterMode === "direct-judgment" && (
              <div className="grid grid-cols-3 gap-1">
                <Input
                  value={String(activeTwinNode.props?.["filter-table-field"] ?? "")}
                  disabled={actionDisabled}
                  aria-label="直接判断字段"
                  placeholder="字段"
                  className="h-6 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => updateNodeDataProp("filter-table-field", e.target.value)}
                />
                <Select
                  value={String(activeTwinNode.props?.["filter-table-field-condition"] ?? "=")}
                  disabled={actionDisabled}
                  onValueChange={(val) => updateNodeDataProp("filter-table-field-condition", val)}
                >
                  <SelectTrigger
                    aria-label="直接判断条件"
                    className="h-6 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="=" className="text-xs">等于</SelectItem>
                      <SelectItem value="!=" className="text-xs">不等于</SelectItem>
                      <SelectItem value=">" className="text-xs">大于</SelectItem>
                      <SelectItem value="<" className="text-xs">小于</SelectItem>
                      <SelectItem value=">=" className="text-xs">大于等于</SelectItem>
                      <SelectItem value="<=" className="text-xs">小于等于</SelectItem>
                      <SelectItem value="⊃" className="text-xs">包含</SelectItem>
                      <SelectItem value="!⊃" className="text-xs">不包含</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <Input
                  value={String(activeTwinNode.props?.["filter-table-field-value"] ?? "")}
                  disabled={actionDisabled}
                  aria-label="直接判断值"
                  placeholder="值"
                  className="h-6 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => updateNodeDataProp("filter-table-field-value", e.target.value)}
                />
              </div>
            )}
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal">数据条件字段</FieldLabel>
              <Input
                value={conditionField}
                disabled={actionDisabled}
                aria-label="数据条件字段"
                placeholder="拖入数据字段"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeDataProp("dataConditionField", e.target.value)}
              />
            </Field>
          </FieldGroup>
        </InspectorSection>

        <div className="flex flex-col border-t border-border bg-card">
          <div className="grid h-8 grid-cols-2 border-b border-border px-2">
            <button
              type="button"
              onClick={() => updateMapRootProp("dataSourceScope", "public")}
              className={cn(
                "h-full border-b-2 text-xs transition-colors",
                dataScope === "public"
                  ? "border-primary font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              看板公共数据
            </button>
            <button
              type="button"
              onClick={() => updateMapRootProp("dataSourceScope", "own")}
              className={cn(
                "h-full border-b-2 text-xs transition-colors",
                dataScope === "own"
                  ? "border-primary font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              组件自有数据
            </button>
          </div>

          {dataScope === "own" ? (
            <div className="flex flex-col gap-2 bg-background px-2.5 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs">开启数据逐条轮播</span>
                <Switch
                  size="sm"
                  checked={rowCarousel}
                  disabled={actionDisabled}
                  aria-label="开启数据逐条轮播"
                  onCheckedChange={(v) => updateMapRootProp("rowCarouselEnabled", v)}
                />
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs">数据</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={actionDisabled}
                  className="h-5 rounded-[2px] px-1.5 text-[10px]"
                  onClick={fillSampleMapData}
                >
                  填充示例数据
                </Button>
              </div>
              <Textarea
                value={ownDataJson}
                disabled={actionDisabled}
                aria-label="组件自有数据"
                spellCheck={false}
                rows={8}
                className="min-h-36 rounded-[2px] px-2 py-1.5 font-mono text-[11px]"
                onChange={(e) => updateMapRootProp("ownDataJson", e.target.value)}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-2 bg-background px-2.5 py-2">
              {dataSources.length === 0 ? (
                <div className="rounded-[2px] border border-dashed border-border py-3 text-center text-[11px] text-muted-foreground">
                  暂无公共数据，点击下方添加数据
                </div>
              ) : (
                dataSources.map((ds) => {
                  const isActiveSource = ds.id === selectedPublicSourceId
                  return (
                    <button
                      key={ds.id}
                      type="button"
                      disabled={actionDisabled}
                      onClick={() => updateMapRootProp("publicDataSourceId", ds.id)}
                      className={cn(
                        "flex w-full items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1.5 text-left text-xs transition-colors",
                        isActiveSource
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border bg-card text-foreground hover:border-primary/50",
                      )}
                    >
                      <span className="truncate font-medium">{ds.name}</span>
                      <Badge variant="outline" className="h-4 px-1 text-[10px]">
                        {isActiveSource ? "已绑定" : (ds.connectorType ?? ds.type)}
                      </Badge>
                    </button>
                  )
                })
              )}
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={actionDisabled}
                  className="h-6 flex-1 rounded-[2px] border-dashed"
                  onClick={() => onOpenDataSourceModal?.("add")}
                >
                  <Database data-icon="inline-start" aria-hidden="true" />
                  添加数据
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={disabled}
                  className="h-6 rounded-[2px]"
                  onClick={() => onRefreshData?.()}
                >
                  <RefreshCw data-icon="inline-start" aria-hidden="true" />
                  刷新数据
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  if (isPanoramaOrFolder && activeTwinNode) {
    const filterMode =
      typeof activeTwinNode.props?.dataFilterMode === "string"
        ? activeTwinNode.props.dataFilterMode
        : "no-condition"
    const conditionField =
      typeof activeTwinNode.props?.dataConditionField === "string"
        ? activeTwinNode.props.dataConditionField
        : ""
    const rowCarousel = Boolean(activeTwinNode.props?.rowCarouselEnabled)
    const ownDataJson =
      typeof activeTwinNode.props?.ownDataJson === "string"
        ? activeTwinNode.props.ownDataJson
        : "[\n  {\n    \n  }\n]"
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <InspectorSection
          title="数据联动"
          open={dataOpen}
          onOpenChange={onDataOpenChange}
          locked={dataLocked}
          onToggleLock={onToggleDataLock}
          onReset={() =>
            updateNodeDataProps({
              dataFilterMode: "no-condition",
              dataFilterConditionId: "",
              dataConditionField: "",
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                数据筛选
              </FieldLabel>
              <Select
                value={filterMode}
                disabled={actionDisabled}
                onValueChange={(val) => updateNodeDataProp("dataFilterMode", val)}
              >
                <SelectTrigger
                  aria-label="数据筛选"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="no-condition" className="text-xs">不筛选</SelectItem>
                  <SelectItem value="data-row" className="text-xs">筛选数据源指定行</SelectItem>
                  <SelectItem value="data-rows" className="text-xs">筛选数据源指定条数</SelectItem>
                  <SelectItem value="data-condition" className="text-xs">选择数据条件</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            {filterMode === "data-condition" && projectDataConditions.length > 0 && (
              <Select
                value={String(activeTwinNode.props?.dataFilterConditionId ?? "__none__")}
                disabled={actionDisabled}
                onValueChange={(val) => {
                  const nextId = val === "__none__" ? "" : val
                  updateNodeDataProps({
                    dataFilterConditionId: nextId,
                    "filter-condition-select": nextId,
                  })
                }}
              >
                <SelectTrigger aria-label="选择筛选条件" className="h-6 rounded-[2px] text-xs">
                  <SelectValue placeholder="选择数据条件..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__" className="text-xs">未选择</SelectItem>
                  {projectDataConditions.map((cond) => (
                    <SelectItem key={cond.id} value={cond.id} className="text-xs">
                      {cond.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                数据条件字段
              </FieldLabel>
              <Input
                value={conditionField}
                disabled={actionDisabled}
                aria-label="数据条件字段"
                placeholder="请输入字段名"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeDataProp("dataConditionField", e.target.value)}
              />
            </Field>
          </FieldGroup>
        </InspectorSection>

        <div className="flex flex-col border-t border-border bg-card">
          <div className="grid h-8 grid-cols-2 border-b border-border px-2">
            <button
              type="button"
              onClick={() => setPanoDataSubTab("public")}
              className={cn(
                "h-full border-b-2 text-xs transition-colors",
                panoDataSubTab === "public"
                  ? "border-primary font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              看板公共数据
            </button>
            <button
              type="button"
              onClick={() => setPanoDataSubTab("own")}
              className={cn(
                "h-full border-b-2 text-xs transition-colors",
                panoDataSubTab === "own"
                  ? "border-primary font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              组件自有数据
            </button>
          </div>

          {panoDataSubTab === "own" ? (
            <div className="flex flex-col gap-2 bg-background px-2.5 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[var(--editor-text-regular)]">开启数据逐条轮播</span>
                <Switch
                  size="sm"
                  checked={rowCarousel}
                  disabled={actionDisabled}
                  aria-label="开启数据逐条轮播"
                  onCheckedChange={(v) => updateNodeDataProp("rowCarouselEnabled", v)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-xs text-[var(--editor-text-regular)]">数据</span>
                <Textarea
                  value={ownDataJson}
                  disabled={actionDisabled}
                  aria-label="组件自有数据"
                  spellCheck={false}
                  rows={8}
                  className="min-h-36 rounded-[2px] px-2 py-1.5 font-mono text-[11px]"
                  onChange={(e) => updateNodeDataProp("ownDataJson", e.target.value)}
                />
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2 bg-background px-2.5 py-2">
              {dataSources.length === 0 ? (
                <div className="rounded-[2px] border border-dashed border-border py-3 text-center text-[11px] text-muted-foreground">
                  暂无公共数据，点击下方添加数据
                </div>
              ) : (
                dataSources.map((ds) => (
                  <div
                    key={ds.id}
                    className="flex items-center justify-between gap-1.5 rounded-[2px] border border-border bg-card px-2 py-1.5 text-xs"
                  >
                    <span className="truncate font-medium text-foreground">{ds.name}</span>
                    <Badge variant="outline" className="h-4 px-1 text-[10px]">
                      {ds.connectorType ?? ds.type}
                    </Badge>
                  </div>
                ))
              )}
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={actionDisabled}
                  className="h-6 flex-1 rounded-[2px] border-dashed"
                  onClick={() => onOpenDataSourceModal?.("add")}
                >
                  <Database data-icon="inline-start" aria-hidden="true" />
                  添加数据
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={disabled}
                  className="h-6 rounded-[2px]"
                  onClick={() => onRefreshData?.()}
                >
                  <RefreshCw data-icon="inline-start" aria-hidden="true" />
                  刷新数据
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  const isShanhaibiMarkerGroup =
    activeTwinNode?.kind === "marker" &&
    Boolean(
      activeTwinNode.props?.shanhaibiMarkerGroup ||
        activeTwinNode.props?.emptyMarkerCluster ||
        getKitPieceType(activeTwinNode) === "marker-manager-v2",
    )

  if (isShanhaibiMarkerGroup && activeTwinNode) {
    const markerProps = activeTwinNode.props ?? {}
    const filterMode =
      typeof markerProps.dataFilterMode === "string" ? markerProps.dataFilterMode : "no-condition"
    const filterEnabled =
      markerProps.dataFilterEnabled !== undefined
        ? Boolean(markerProps.dataFilterEnabled)
        : filterMode !== "no-condition"
    const conditionField =
      typeof markerProps.dataConditionField === "string" ? markerProps.dataConditionField : ""
    const broadcastEnabled = Boolean(
      markerProps.linkageBroadcastEnabled ?? markerProps["linkage-out"],
    )
    const receiveEnabled = Boolean(markerProps.linkageReceiveEnabled ?? markerProps["linkage-in"])
    const dataScope = markerProps.dataSourceScope === "own" ? "own" : "public"
    const selectedPublicSourceId =
      typeof markerProps.publicDataSourceId === "string" ? markerProps.publicDataSourceId : ""
    const rowCarousel = Boolean(markerProps.rowCarouselEnabled)
    const ownDataJson =
      typeof markerProps.ownDataJson === "string"
        ? markerProps.ownDataJson
        : '[\n  {\n    "id": "hz",\n    "name": "杭州市",\n    "location": "120.155,30.274,0"\n  }\n]'
    const manualItems = Array.isArray(markerProps.items)
      ? (markerProps.items as Array<Record<string, unknown>>)
      : []

    const markerLayerFields: { key: string; label: string; placeholder: string }[] = [
      { key: "mark-key", label: "标记ID", placeholder: "拖入数据字段" },
      { key: "mark-name", label: "标记名称", placeholder: "拖入数据字段" },
      { key: "mark-location-data", label: "位置", placeholder: "拖入数据字段" },
      { key: "mark-location-rotation", label: "旋转", placeholder: "拖入数据字段" },
      { key: "mark-location-scaling", label: "缩放", placeholder: "拖入数据字段" },
      { key: "mark-location-follow-mesh", label: "跟随物体", placeholder: "拖入数据字段" },
      { key: "mark-sync-rotation", label: "是否跟随路径旋转", placeholder: "拖入数据字段" },
    ]

    const addFreeMarkerItem = () => {
      if (!onUpdateTwinScene) return
      const nextIdx = manualItems.length + 1
      const nextItem: Record<string, unknown> = {
        key: `${activeTwinNode.id}-free-${nextIdx}`,
        name: `标记${nextIdx}`,
        position: [0, 2.2, 0],
        rotation: [0, 0, 0],
        scaling: [1, 1, 1],
      }
      updateNodeDataProp("items", [...manualItems, nextItem])
    }

    const fillSampleMarkerData = () => {
      if (!onUpdateTwinScene) return
      const hasAnhui = nodes.some(
        (n) =>
          n.props?.map3dPresetId === "3d-map-50" ||
          (typeof n.name === "string" && n.name.includes("安徽")),
      )
      const hasZhejiang = nodes.some(
        (n) =>
          n.props?.map3dPresetId === "3d-map-64" ||
          (typeof n.name === "string" && n.name.includes("浙江")),
      )
      const sampleRows = hasAnhui && !hasZhejiang
        ? [
            { id: "hf", name: "合肥市", location: "117.227,31.820,0" },
            { id: "wh", name: "芜湖市", location: "118.433,31.352,0" },
            { id: "hs", name: "黄山市", location: "118.337,29.714,0" },
          ]
        : [
            { id: "hz", name: "杭州市", location: "120.155,30.274,0" },
            { id: "nb", name: "宁波市", location: "121.550,29.874,0" },
            { id: "wz", name: "温州市", location: "120.699,27.994,0" },
          ]
      const coordType = hasAnhui || hasZhejiang ? "geo" : "space"
      const finalRows =
        coordType === "geo"
          ? sampleRows
          : [
              { id: "m1", name: "标记1", location: "0,2.2,0" },
              { id: "m2", name: "标记2", location: "12,2.2,-8" },
            ]
      onUpdateTwinScene(
        (prev) => ({
          ...prev,
          nodes: (prev.nodes ?? []).map((n) =>
            n.id === activeTwinNode.id
              ? {
                  ...n,
                  visible: true,
                  props: {
                    ...n.props,
                    enable: true,
                    emptyMarkerCluster: false,
                    dataSourceScope: "own",
                    "mark-location-type": coordType,
                    "mark-key": "id",
                    "mark-name": "name",
                    "mark-location-data": "location",
                    ownDataJson: JSON.stringify(finalRows, null, 2),
                  },
                }
              : n,
          ),
        }),
        "填充标记组示例数据",
      )
    }

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background">
        <InspectorSection
          title="自由标记层"
          open={isExtraDataOpen("free-marker")}
          onOpenChange={(open) => setExtraDataOpen("free-marker", open)}
          onReset={() => updateNodeDataProp("items", [])}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                复制数据
              </FieldLabel>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={actionDisabled}
                className="h-6 flex-1 rounded-[2px] text-[11px]"
                onClick={() => {
                  const tsv = formatPlottingTsv({ schemaVersion: 2, nodes }, activeTwinNode.id)
                  updateNodeDataProp("copy-free-mark-data", tsv)
                  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(tsv).catch(() => {})
                  }
                }}
              >
                <Copy className="mr-1 size-3" aria-hidden="true" />
                复制自由标记数据
              </Button>
            </Field>
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="text-[11px] text-muted-foreground">
                自由标记数：{manualItems.length}
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={actionDisabled}
                className="h-5 rounded-[2px] px-1.5 text-[11px]"
                onClick={addFreeMarkerItem}
              >
                + 新增自由标记点
              </Button>
            </div>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="数据标记层"
          open={isExtraDataOpen("data-marker")}
          onOpenChange={(open) => setExtraDataOpen("data-marker", open)}
          onReset={() =>
            updateNodeDataProps({
              "mark-location-type": "space",
              "mark-key": "",
              "mark-name": "",
              "mark-location-data": "",
              "mark-location-rotation": "",
              "mark-location-scaling": "",
              "mark-location-follow-mesh": "",
              "mark-sync-rotation": "",
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                坐标类型
              </FieldLabel>
              <Select
                value={String(markerProps["mark-location-type"] ?? "space")}
                disabled={actionDisabled}
                onValueChange={(v) => updateNodeDataProp("mark-location-type", v)}
              >
                <SelectTrigger
                  aria-label="标记组坐标类型"
                  size="sm"
                  className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="space" className="text-xs">
                    空间坐标
                  </SelectItem>
                  <SelectItem value="geo" className="text-xs">
                    经纬度坐标
                  </SelectItem>
                </SelectContent>
              </Select>
            </Field>
            {markerLayerFields.map((field) => (
              <Field
                key={field.key}
                orientation="horizontal"
                className="*:data-[slot=field-label]:flex-none"
              >
                <FieldLabel className="w-[72px] truncate text-xs font-normal text-[var(--editor-text-regular)]">
                  {field.label}
                </FieldLabel>
                <Input
                  value={String(markerProps[field.key] ?? "")}
                  disabled={actionDisabled}
                  aria-label={`数据标记层-${field.label}`}
                  placeholder={field.placeholder}
                  className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => updateNodeDataProp(field.key, e.target.value)}
                />
              </Field>
            ))}
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="数据联动"
          open={map3dLinkageOpen}
          onOpenChange={setMap3dLinkageOpen}
          onReset={() =>
            updateNodeDataProps({
              linkageBroadcastEnabled: false,
              "linkage-out": false,
              linkageReceiveEnabled: false,
              "linkage-in": false,
              "linkage-advanced": false,
              "linkage-mode": "blacklist",
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <PropertyRow label="联动其他组件" switchRow disabled={actionDisabled} hideRoleMenu>
              <Switch
                size="sm"
                checked={broadcastEnabled}
                disabled={actionDisabled}
                aria-label="联动其他组件"
                onCheckedChange={(v) =>
                  updateNodeDataProps({
                    linkageBroadcastEnabled: v,
                    "linkage-out": v,
                  })
                }
              />
            </PropertyRow>
            <PropertyRow label="受其他组件联动" switchRow disabled={actionDisabled} hideRoleMenu>
              <Switch
                size="sm"
                checked={receiveEnabled}
                disabled={actionDisabled}
                aria-label="受其他组件联动"
                onCheckedChange={(v) =>
                  updateNodeDataProps({
                    linkageReceiveEnabled: v,
                    "linkage-in": v,
                  })
                }
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="选中传递"
          open={map3dSelectionOpen}
          onOpenChange={setMap3dSelectionOpen}
          onReset={() =>
            updateNodeDataProps({
              "selection-out": false,
              "selection-in": false,
              "selection-advanced": false,
              "selection-mode": "blacklist",
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <PropertyRow
              label="传递给其他组件"
              tooltip={SHANHAIBI_TOOLTIPS.elementDataSelectionOut}
              switchRow
              disabled={actionDisabled}
              hideRoleMenu
            >
              <Switch
                size="sm"
                checked={Boolean(markerProps["selection-out"])}
                disabled={actionDisabled}
                aria-label="传递给其他组件"
                onCheckedChange={(v) => updateNodeDataProp("selection-out", v)}
              />
            </PropertyRow>
            <PropertyRow
              label="接收其他组件传递"
              tooltip={SHANHAIBI_TOOLTIPS.elementDataSelectionIn}
              switchRow
              disabled={actionDisabled}
              hideRoleMenu
            >
              <Switch
                size="sm"
                checked={Boolean(markerProps["selection-in"])}
                disabled={actionDisabled}
                aria-label="接收其他组件传递"
                onCheckedChange={(v) => updateNodeDataProp("selection-in", v)}
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="数据筛选"
          open={map3dFilterOpen}
          onOpenChange={setMap3dFilterOpen}
          dimmed={!filterEnabled}
          switchControl={{
            checked: filterEnabled,
            disabled: actionDisabled,
            ariaLabel: "数据筛选开关",
            onCheckedChange: (checked) => {
              const nextMode = checked
                ? filterMode !== "no-condition"
                  ? filterMode
                  : "data-row"
                : "no-condition"
              updateNodeDataProps({
                dataFilterEnabled: checked,
                filter: checked,
                dataFilterMode: nextMode,
                "filter-condition": nextMode,
              })
            },
          }}
          onReset={() =>
            updateNodeDataProps({
              dataFilterEnabled: false,
              filter: false,
              dataFilterMode: "no-condition",
              "filter-condition": "no-condition",
              "filter-table-field": "",
              "filter-table-field-condition": "=",
              "filter-table-field-value": "",
              dataConditionField: "",
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal">筛选条件</FieldLabel>
              <Select
                value={filterMode}
                disabled={actionDisabled}
                onValueChange={(val) =>
                  updateNodeDataProps({
                    dataFilterMode: val,
                    "filter-condition": val,
                    dataFilterEnabled: val !== "no-condition",
                    filter: val !== "no-condition",
                  })
                }
              >
                <SelectTrigger
                  aria-label="筛选条件"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="no-condition" className="text-xs">
                      不筛选
                    </SelectItem>
                    <SelectItem value="data-row" className="text-xs">
                      筛选数据源指定行
                    </SelectItem>
                    <SelectItem value="data-rows" className="text-xs">
                      筛选数据源指定条数
                    </SelectItem>
                    <SelectItem value="data-condition" className="text-xs">
                      选择数据条件
                    </SelectItem>
                    <SelectItem value="direct-judgment" className="text-xs">
                      直接判断
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            {filterMode === "direct-judgment" && (
              <div className="grid grid-cols-3 gap-1">
                <Input
                  value={String(markerProps["filter-table-field"] ?? "")}
                  disabled={actionDisabled}
                  aria-label="直接判断字段"
                  placeholder="字段"
                  className="h-6 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => updateNodeDataProp("filter-table-field", e.target.value)}
                />
                <Select
                  value={String(markerProps["filter-table-field-condition"] ?? "=")}
                  disabled={actionDisabled}
                  onValueChange={(val) => updateNodeDataProp("filter-table-field-condition", val)}
                >
                  <SelectTrigger
                    aria-label="直接判断条件"
                    className="h-6 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="=" className="text-xs">等于</SelectItem>
                      <SelectItem value="!=" className="text-xs">不等于</SelectItem>
                      <SelectItem value=">" className="text-xs">大于</SelectItem>
                      <SelectItem value="<" className="text-xs">小于</SelectItem>
                      <SelectItem value=">=" className="text-xs">大于等于</SelectItem>
                      <SelectItem value="<=" className="text-xs">小于等于</SelectItem>
                      <SelectItem value="⊃" className="text-xs">包含</SelectItem>
                      <SelectItem value="!⊃" className="text-xs">不包含</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <Input
                  value={String(markerProps["filter-table-field-value"] ?? "")}
                  disabled={actionDisabled}
                  aria-label="直接判断值"
                  placeholder="值"
                  className="h-6 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => updateNodeDataProp("filter-table-field-value", e.target.value)}
                />
              </div>
            )}
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal">数据条件字段</FieldLabel>
              <Input
                value={conditionField}
                disabled={actionDisabled}
                aria-label="数据条件字段"
                placeholder="拖入数据字段"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeDataProp("dataConditionField", e.target.value)}
              />
            </Field>
          </FieldGroup>
        </InspectorSection>

        <div className="flex flex-col border-t border-border bg-card">
          <div className="grid h-8 grid-cols-2 border-b border-border px-2">
            <button
              type="button"
              onClick={() => updateNodeDataProp("dataSourceScope", "public")}
              className={cn(
                "h-full border-b-2 text-xs transition-colors",
                dataScope === "public"
                  ? "border-primary font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              看板公共数据
            </button>
            <button
              type="button"
              onClick={() => updateNodeDataProp("dataSourceScope", "own")}
              className={cn(
                "h-full border-b-2 text-xs transition-colors",
                dataScope === "own"
                  ? "border-primary font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              组件自有数据
            </button>
          </div>

          {dataScope === "own" ? (
            <div className="flex flex-col gap-2 bg-background px-2.5 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs">开启数据逐条轮播</span>
                <Switch
                  size="sm"
                  checked={rowCarousel}
                  disabled={actionDisabled}
                  aria-label="开启数据逐条轮播"
                  onCheckedChange={(v) => updateNodeDataProp("rowCarouselEnabled", v)}
                />
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs">数据</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={actionDisabled}
                  className="h-5 rounded-[2px] px-1.5 text-[10px]"
                  onClick={fillSampleMarkerData}
                >
                  填充示例数据
                </Button>
              </div>
              <Textarea
                value={ownDataJson}
                disabled={actionDisabled}
                aria-label="组件自有数据"
                spellCheck={false}
                rows={8}
                className="min-h-36 rounded-[2px] px-2 py-1.5 font-mono text-[11px]"
                onChange={(e) => updateNodeDataProp("ownDataJson", e.target.value)}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-2 bg-background px-2.5 py-2">
              {dataSources.length === 0 ? (
                <div className="rounded-[2px] border border-dashed border-border py-3 text-center text-[11px] text-muted-foreground">
                  暂无公共数据，点击下方添加数据
                </div>
              ) : (
                dataSources.map((ds) => {
                  const isActiveSource = ds.id === selectedPublicSourceId
                  return (
                    <button
                      key={ds.id}
                      type="button"
                      disabled={actionDisabled}
                      onClick={() => updateNodeDataProp("publicDataSourceId", ds.id)}
                      className={cn(
                        "flex w-full items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1.5 text-left text-xs transition-colors",
                        isActiveSource
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border bg-card text-foreground hover:border-primary/50",
                      )}
                    >
                      <span className="truncate font-medium">{ds.name}</span>
                      <Badge variant="outline" className="h-4 px-1 text-[10px]">
                        {isActiveSource ? "已绑定" : (ds.connectorType ?? ds.type)}
                      </Badge>
                    </button>
                  )
                })
              )}
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={actionDisabled}
                  className="h-6 flex-1 rounded-[2px] border-dashed"
                  onClick={() => onOpenDataSourceModal?.("add")}
                >
                  <Database data-icon="inline-start" aria-hidden="true" />
                  添加数据
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={disabled}
                  className="h-6 rounded-[2px]"
                  onClick={() => onRefreshData?.()}
                >
                  <RefreshCw data-icon="inline-start" aria-hidden="true" />
                  刷新数据
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      {activeTwinNode?.kind === "pathAnimation" && (
        <InspectorSection
          title="数据层"
          open={isExtraDataOpen("path-data")}
          onOpenChange={(open) => setExtraDataOpen("path-data", open)}
          onReset={() =>
            updateNodeDataProps({
              dataCoordType: "lonLat",
              pathDataKind: "historyPos",
              dataPosField: "",
              dataClosedField: "",
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                坐标类型
              </FieldLabel>
              <Select
                value={String(activeTwinNode.props?.dataCoordType ?? "lonLat")}
                disabled={actionDisabled}
                onValueChange={(v) => updateNodeDataProp("dataCoordType", v)}
              >
                <SelectTrigger size="sm" aria-label="坐标类型" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue>
                    {String(activeTwinNode.props?.dataCoordType ?? "lonLat") === "space"
                      ? "空间坐标"
                      : "经纬度坐标"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="lonLat" className="text-xs">经纬度坐标</SelectItem>
                  <SelectItem value="space" className="text-xs">空间坐标</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                数据类型
              </FieldLabel>
              <Select
                value={
                  String(activeTwinNode.props?.pathDataKind ?? "historyPos") === "realtimePos"
                    ? "realtimePos"
                    : "historyPos"
                }
                disabled={actionDisabled}
                onValueChange={(v) => updateNodeDataProp("pathDataKind", v)}
              >
                <SelectTrigger size="sm" aria-label="数据类型" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue>
                    {String(activeTwinNode.props?.pathDataKind ?? "historyPos") === "realtimePos"
                      ? "实时位置数据"
                      : "历史位置数据"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="historyPos" className="text-xs">历史位置数据</SelectItem>
                  <SelectItem value="realtimePos" className="text-xs">实时位置数据</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                {String(activeTwinNode.props?.pathDataKind ?? "historyPos") === "realtimePos"
                  ? "实时位置数据"
                  : "历史轨迹数据"}
              </FieldLabel>
              <Input
                aria-label={
                  String(activeTwinNode.props?.pathDataKind ?? "historyPos") === "realtimePos"
                    ? "实时位置数据"
                    : "历史轨迹数据"
                }
                value={String(activeTwinNode.props?.dataPosField ?? "")}
                disabled={actionDisabled}
                placeholder="拖入或输入字段"
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeDataProp("dataPosField", e.target.value)}
              />
            </Field>
            {String(activeTwinNode.props?.pathDataKind ?? "historyPos") !== "realtimePos" && (
              <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                  是否闭合
                </FieldLabel>
                <Input
                  aria-label="是否闭合"
                  value={String(activeTwinNode.props?.dataClosedField ?? "")}
                  disabled={actionDisabled}
                  placeholder="闭合控制字段"
                  className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => updateNodeDataProp("dataClosedField", e.target.value)}
                />
              </Field>
            )}
          </FieldGroup>
        </InspectorSection>
      )}

      {activeTwinNode?.kind === "particleSystem" &&
        activeTwinNode.props?.particleRole !== "particle" &&
        activeTwinNode.props?.particleRole !== "particle-data" && (
        <InspectorSection
          title="数据粒子层"
          open={isExtraDataOpen("particle-data")}
          onOpenChange={(open) => setExtraDataOpen("particle-data", open)}
          onReset={() =>
            updateNodeDataProps({
              dataCoordType: "lonLat",
              dataPosField: "",
              dataNameField: "",
              dataKeyField: "",
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                坐标类型
              </FieldLabel>
              <Select
                value={String(activeTwinNode.props?.dataCoordType ?? "lonLat")}
                disabled={actionDisabled}
                onValueChange={(v) => updateNodeDataProp("dataCoordType", v)}
              >
                <SelectTrigger size="sm" aria-label="坐标类型" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue>
                    {String(activeTwinNode.props?.dataCoordType ?? "lonLat") === "space"
                      ? "空间坐标"
                      : "经纬度坐标"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="lonLat" className="text-xs">经纬度坐标</SelectItem>
                  <SelectItem value="space" className="text-xs">空间坐标</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                位置
              </FieldLabel>
              <Input
                aria-label="位置"
                value={String(activeTwinNode.props?.dataPosField ?? "")}
                disabled={actionDisabled}
                placeholder="坐标字段"
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeDataProp("dataPosField", e.target.value)}
              />
            </Field>
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                粒子名字
              </FieldLabel>
              <Input
                aria-label="粒子名字"
                value={String(activeTwinNode.props?.dataNameField ?? "")}
                disabled={actionDisabled}
                placeholder="粒子名字字段"
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeDataProp("dataNameField", e.target.value)}
              />
            </Field>
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                粒子key
              </FieldLabel>
              <Input
                aria-label="粒子key"
                value={String(activeTwinNode.props?.dataKeyField ?? "")}
                disabled={actionDisabled}
                placeholder="唯一 Key 字段"
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeDataProp("dataKeyField", e.target.value)}
              />
            </Field>
          </FieldGroup>
        </InspectorSection>
      )}

      {(() => {
        if (!activeTwinNode) return null
        const kitType = getKitPieceType(activeTwinNode)
        const plottingDataSpecs: Record<
          string,
          {
            title: string
            coordKey: string
            fields: { key: string; label: string; placeholder?: string }[]
            allowCopyTsv?: boolean
          }
        > = {
          marker: {
            title: "数据标记层",
            coordKey: "mark-location-type",
            allowCopyTsv: true,
            fields: [
              { key: "mark-key", label: "标记ID", placeholder: "id 字段" },
              { key: "mark-name", label: "标记名称", placeholder: "name 字段" },
              { key: "mark-location-data", label: "位置", placeholder: "x,y,z / lon,lat" },
              { key: "mark-location-rotation", label: "旋转", placeholder: "rx,ry,rz" },
              { key: "mark-location-scaling", label: "缩放", placeholder: "sx,sy,sz" },
              { key: "mark-location-follow-mesh", label: "跟随物体", placeholder: "目标网格ID字段" },
              { key: "mark-sync-rotation", label: "是否跟随路径旋转", placeholder: "布尔控制字段" },
            ],
          },
          flyline: {
            title: "飞线数据层",
            coordKey: "flyline-location-type",
            fields: [
              { key: "flyline-key", label: "飞线ID", placeholder: "id 字段" },
              { key: "flyline_start_location", label: "起始位置", placeholder: "起点坐标字段" },
              { key: "flyline_end_location", label: "结束位置", placeholder: "终点坐标字段" },
              { key: "flyine_animation_speed", label: "动画速度", placeholder: "速度字段" },
              { key: "flyine-curvature", label: "飞线曲率", placeholder: "曲率字段" },
            ],
          },
          fence: {
            title: "围栏数据层",
            coordKey: "fence-location-type",
            fields: [
              { key: "fence-key", label: "围栏ID", placeholder: "id 字段" },
              { key: "fence-points", label: "数据", placeholder: "经过点列表字段" },
              { key: "fence-position", label: "位置", placeholder: "位置字段" },
              { key: "fence-close", label: "是否闭合", placeholder: "闭合标志字段" },
            ],
          },
          pipeline: {
            title: "管道数据层",
            coordKey: "tube-location-type",
            fields: [
              { key: "tube-key", label: "管道ID", placeholder: "id 字段" },
              { key: "tube-location", label: "数据", placeholder: "管点序列字段" },
              { key: "tube-position", label: "位置", placeholder: "位置字段" },
            ],
          },
          streamer: {
            title: "流光数据层",
            coordKey: "light-trail-location-type",
            fields: [
              { key: "light-trail-key", label: "流光ID", placeholder: "id 字段" },
              { key: "light-trail-points", label: "数据", placeholder: "经过点序列字段" },
              { key: "light-trail-position", label: "位置", placeholder: "位置字段" },
              { key: "light-trail-close", label: "是否闭合", placeholder: "闭合标志字段" },
            ],
          },
          polygon: {
            title: "多边形数据层",
            coordKey: "polygon-location-type",
            fields: [
              { key: "polygon-key", label: "多边形ID", placeholder: "id 字段" },
              { key: "polygon-points", label: "数据", placeholder: "轮廓点序列字段" },
              { key: "polygon-position", label: "位置", placeholder: "位置字段" },
            ],
          },
          heatmap: {
            title: "热力图数据层",
            coordKey: "heatmap-location-type",
            fields: [
              { key: "heatmap_location", label: "位置", placeholder: "点位坐标字段" },
              { key: "heatmap_value", label: "热度", placeholder: "热力数值字段" },
            ],
          },
          videoFusion: {
            title: "投影视频融合数据层",
            coordKey: "fusion-location-type",
            fields: [
              { key: "fusion-location-data", label: "位置", placeholder: "摄像机位坐标字段" },
              { key: "video-hls-address", label: "视频地址", placeholder: "HLS/视频流字段" },
              { key: "fusion-name", label: "融合名称", placeholder: "name 字段" },
              { key: "fusion-key", label: "融合Key", placeholder: "key 字段" },
            ],
          },
        }
        const specKey =
          kitType === "marker-manager-v2"
            ? "marker"
            : kitType === "flyline-manager"
              ? "flyline"
              : kitType === "fence-manager"
                ? "fence"
                : kitType === "tube-marker-manager"
                  ? "pipeline"
                  : kitType === "light-trail-manager"
                    ? "streamer"
                    : kitType === "polygon-manager"
                      ? "polygon"
                      : kitType === "fusion-manager-v2"
                        ? "videoFusion"
                        : plottingDataSpecs[activeTwinNode.kind]
                          ? activeTwinNode.kind
                          : null
        const spec = specKey ? plottingDataSpecs[specKey] : undefined
        if (!spec) return null
        return (
          <InspectorSection
            title={spec.title}
            open={isExtraDataOpen(`plotting:${specKey ?? "default"}`)}
            onOpenChange={(open) =>
              setExtraDataOpen(`plotting:${specKey ?? "default"}`, open)
            }
            onReset={() =>
              updateNodeDataProps({
                [spec.coordKey]: "space",
                ...Object.fromEntries(spec.fields.map((f) => [f.key, ""])),
              })
            }
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                  坐标类型
                </FieldLabel>
                <Select
                  value={String(activeTwinNode.props?.[spec.coordKey] ?? "space")}
                  disabled={actionDisabled}
                  onValueChange={(v) => updateNodeDataProp(spec.coordKey, v)}
                >
                  <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="space" className="text-xs">空间坐标</SelectItem>
                    <SelectItem value="geo" className="text-xs">经纬度坐标</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              {spec.fields.map((field) => (
                <Field
                  key={field.key}
                  orientation="horizontal"
                  className="*:data-[slot=field-label]:flex-none"
                >
                  <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                    {field.label}
                  </FieldLabel>
                  <Input
                    value={String(activeTwinNode.props?.[field.key] ?? "")}
                    disabled={actionDisabled}
                    placeholder={field.placeholder ?? "拖入或输入字段"}
                    className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => updateNodeDataProp(field.key, e.target.value)}
                  />
                </Field>
              ))}
              {spec.allowCopyTsv && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={actionDisabled}
                  className="mt-1 h-6 w-full rounded-[2px] text-[11px]"
                  onClick={() => {
                    const tsv = formatPlottingTsv({ schemaVersion: 2, nodes }, activeTwinNode.id)
                    updateNodeDataProp("copy-free-mark-data", tsv)
                    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(tsv).catch(() => {})
                    }
                  }}
                >
                  <Copy className="mr-1 size-3" aria-hidden="true" />
                  复制自由标记数据
                </Button>
              )}
            </FieldGroup>
          </InspectorSection>
        )
      })()}

      {activeTwinNode &&
        (activeTwinNode.kind === "layerAnimation" ||
          activeTwinNode.kind === "spotLight" ||
          activeTwinNode.kind === "pointLight" ||
          activeTwinNode.kind === "water" ||
          activeTwinNode.kind === "shallowWater" ||
          activeTwinNode.kind === "terrain" ||
          activeTwinNode.kind === "materialBrush" ||
          activeTwinNode.kind === "gltfModel" ||
          (activeTwinNode.kind === "primitive" && activeTwinNode.props?.shape === "ground") ||
          activeTwinNode.props?.kitPieceType === "water-producer" ||
          activeTwinNode.props?.kitPieceType === "ao-region" ||
          isLibraryModelPieceNode(activeTwinNode)) && (
        <InspectorSection
          title="联动字段绑定"
          open={isExtraDataOpen("linkage-field-bind")}
          onOpenChange={(open) => setExtraDataOpen("linkage-field-bind", open)}
          onReset={() =>
            updateNodeDataProps({
              linkageField: "",
              "relationship-field": "",
              "relationship-value": "",
              rowCarouselEnabled: false,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                联动字段
              </FieldLabel>
              <Input
                value={String(
                  activeTwinNode.props?.linkageField ??
                    activeTwinNode.props?.["relationship-field"] ??
                    "",
                )}
                disabled={actionDisabled}
                aria-label="联动字段"
                placeholder="拖入或输入联动字段"
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  updateNodeDataProps({
                    linkageField: e.target.value,
                    "relationship-field": e.target.value,
                  })
                }
              />
            </Field>
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                联动值
              </FieldLabel>
              <Input
                value={String(activeTwinNode.props?.["relationship-value"] ?? "")}
                disabled={actionDisabled}
                aria-label="联动值"
                placeholder="请输入联动值"
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeDataProp("relationship-value", e.target.value)}
              />
            </Field>
            {activeTwinNode.props?.kitPieceType === "ao-region" && (
              <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                  逐条轮播
                </FieldLabel>
                <div className="flex flex-1 items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">开启数据逐条轮播</span>
                  <Switch
                    size="sm"
                    checked={Boolean(activeTwinNode.props?.rowCarouselEnabled)}
                    disabled={actionDisabled}
                    aria-label="开启数据逐条轮播"
                    onCheckedChange={(v) => updateNodeDataProp("rowCarouselEnabled", v)}
                  />
                </div>
              </Field>
            )}
          </FieldGroup>
        </InspectorSection>
      )}

      {(() => {
        if (activeTwinNode?.kind === "marker") return null
        const activeMaterial =
          !activeTwinNode && selectedTwinTarget?.kind === "material"
            ? (scene.materials ?? []).find((m) => m.id === selectedTwinTarget.id)
            : undefined
        const hiddenMetaNodeId =
          !activeTwinNode && !activeMaterial
            ? selectedTwinTarget?.kind === "sky"
              ? "__sky_meta__"
              : selectedTwinTarget?.kind === "camera"
                ? `__cam_meta_${selectedTwinTarget.id}`
                : "__scene_meta__"
            : undefined
        const hiddenMetaNode = hiddenMetaNodeId
          ? (scene.nodes ?? []).find((n) => n.id === hiddenMetaNodeId)
          : undefined

        const targetProps: Record<string, unknown> = activeTwinNode
          ? (activeTwinNode.props ?? {})
          : activeMaterial
            ? (activeMaterial.props ?? {})
            : (hiddenMetaNode?.props ?? {})
        const updateTargetDataProps = (patch: Record<string, unknown>) => {
          if (activeTwinNode) {
            updateNodeDataProps(patch)
            return
          }
          if (activeMaterial) {
            if (!onUpdateTwinScene) return
            onUpdateTwinScene(
              (prev) => ({
                ...prev,
                materials: (prev.materials ?? []).map((m) =>
                  m.id === activeMaterial.id
                    ? { ...m, props: { ...m.props, ...patch } }
                    : m,
                ),
              }),
              "更新材质数据配置",
            )
            return
          }
          if (!hiddenMetaNodeId || !onUpdateTwinScene) return
          onUpdateTwinScene((prev) => {
            const existing = (prev.nodes ?? []).find((n) => n.id === hiddenMetaNodeId)
            const nextMeta: TwinSceneNode = existing
              ? { ...existing, props: { ...existing.props, ...patch } }
              : {
                  id: hiddenMetaNodeId,
                  kind: "transformGroup",
                  name: hiddenMetaNodeId,
                  visible: false,
                  selectable: false,
                  props: patch,
                }
            return {
              ...prev,
              nodes: existing
                ? (prev.nodes ?? []).map((n) => (n.id === hiddenMetaNodeId ? nextMeta : n))
                : [...(prev.nodes ?? []), nextMeta],
            }
          }, "更新场景数据配置")
        }
        const updateTargetDataProp = (key: string, val: unknown) => {
          updateTargetDataProps({ [key]: val })
        }

        const linkageOut = Boolean(
          targetProps.linkageBroadcastEnabled ?? targetProps["linkage-out"],
        )
        const linkageIn = Boolean(
          targetProps.linkageReceiveEnabled ?? targetProps["linkage-in"],
        )
        const filterEnabled = Boolean(
          targetProps.dataFilterEnabled ?? targetProps.filter,
        )
        const filterMode =
          typeof targetProps.dataFilterMode === "string"
            ? targetProps.dataFilterMode
            : typeof targetProps["filter-condition"] === "string"
              ? targetProps["filter-condition"]
              : "no-condition"
        const conditionField =
          typeof targetProps.dataConditionField === "string"
            ? targetProps.dataConditionField
            : ""
        const defaultScope: "public" | "own" =
          activeTwinNode && isModelPathNode(activeTwinNode) ? "own" : "public"
        const dataScope: "public" | "own" =
          targetProps.dataSourceScope === "own"
            ? "own"
            : targetProps.dataSourceScope === "public"
              ? "public"
              : defaultScope
        const selectedPublicSourceId =
          typeof targetProps.publicDataSourceId === "string" &&
          targetProps.publicDataSourceId.trim()
            ? targetProps.publicDataSourceId.trim()
            : (dataSources[0]?.id ?? "")
        const rowCarousel = Boolean(targetProps.rowCarouselEnabled)
        const ownDataJson =
          typeof targetProps.ownDataJson === "string"
            ? targetProps.ownDataJson
            : "[\n  {\n    \n  }\n]"

        return (
          <>
            <InspectorSection
              title="数据联动"
              open={map3dLinkageOpen}
              onOpenChange={setMap3dLinkageOpen}
              onReset={() =>
                updateTargetDataProps({
                  linkageBroadcastEnabled: false,
                  "linkage-out": false,
                  linkageReceiveEnabled: false,
                  "linkage-in": false,
                })
              }
            >
              <FieldGroup className="gap-1.5 px-2.5 py-2">
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[88px] text-xs font-normal text-[var(--editor-text-regular)]">
                    联动其他组件
                  </FieldLabel>
                  <div className="flex flex-1 justify-end">
                    <Switch
                      size="sm"
                      checked={linkageOut}
                      disabled={actionDisabled}
                      aria-label="联动其他组件"
                      onCheckedChange={(v) =>
                        updateTargetDataProps({
                          linkageBroadcastEnabled: v,
                          "linkage-out": v,
                        })
                      }
                    />
                  </div>
                </Field>
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[88px] text-xs font-normal text-[var(--editor-text-regular)]">
                    受其他组件联动
                  </FieldLabel>
                  <div className="flex flex-1 justify-end">
                    <Switch
                      size="sm"
                      checked={linkageIn}
                      disabled={actionDisabled}
                      aria-label="受其他组件联动"
                      onCheckedChange={(v) =>
                        updateTargetDataProps({
                          linkageReceiveEnabled: v,
                          "linkage-in": v,
                        })
                      }
                    />
                  </div>
                </Field>
              </FieldGroup>
            </InspectorSection>

            <InspectorSection
              title="数据筛选"
              open={map3dFilterOpen}
              onOpenChange={setMap3dFilterOpen}
              dimmed={!filterEnabled}
              switchControl={{
                checked: filterEnabled,
                disabled: actionDisabled,
                ariaLabel: "数据筛选开关",
                onCheckedChange: (checked) =>
                  updateTargetDataProps({
                    dataFilterEnabled: checked,
                    filter: checked,
                  }),
              }}
              onReset={() =>
                updateTargetDataProps({
                  dataFilterEnabled: false,
                  filter: false,
                  dataFilterMode: "no-condition",
                  "filter-condition": "no-condition",
                  dataFilterConditionId: "",
                  "filter-condition-select": "",
                  "filter-data-row-num": 1,
                  "filter-data-start-rows-num": 1,
                  "filter-data-rows": 10,
                  "filter-table-field": "",
                  "filter-table-field-condition": "=",
                  "filter-table-field-value": "",
                  dataConditionField: "",
                })
              }
            >
              <FieldGroup className="gap-2 px-2.5 py-2">
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                    筛选条件
                  </FieldLabel>
                  <Select
                    value={filterMode}
                    disabled={actionDisabled}
                    onValueChange={(val) =>
                      updateTargetDataProps({
                        dataFilterEnabled: val !== "no-condition",
                        filter: val !== "no-condition",
                        dataFilterMode: val,
                        "filter-condition": val,
                      })
                    }
                  >
                    <SelectTrigger
                      aria-label="筛选条件"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="no-condition" className="text-xs">
                          不筛选
                        </SelectItem>
                        <SelectItem value="data-row" className="text-xs">
                          筛选数据源指定行
                        </SelectItem>
                        <SelectItem value="data-rows" className="text-xs">
                          筛选数据源指定条数
                        </SelectItem>
                        <SelectItem value="data-condition" className="text-xs">
                          选择数据条件
                        </SelectItem>
                        <SelectItem value="direct-judgment" className="text-xs">
                          直接判断
                        </SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                {filterMode === "data-row" && (
                  <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                    <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                      筛选行号
                    </FieldLabel>
                    <InspectorDraftNumberInput
                      step={1}
                      min={1}
                      integer
                      value={Math.max(1, Math.trunc(Number(targetProps["filter-data-row-num"] ?? 1) || 1))}
                      fallback={1}
                      disabled={actionDisabled}
                      ariaLabel="筛选行号"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                      onCommit={(next) => updateTargetDataProp("filter-data-row-num", next)}
                    />
                  </Field>
                )}
                {filterMode === "data-rows" && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <InspectorDraftNumberInput
                      step={1}
                      min={1}
                      integer
                      value={Math.max(1, Math.trunc(Number(targetProps["filter-data-start-rows-num"] ?? 1) || 1))}
                      fallback={1}
                      disabled={actionDisabled}
                      ariaLabel="起始行"
                      placeholder="起始行"
                      className="h-6 rounded-[2px] px-1.5 text-xs"
                      onCommit={(next) => updateTargetDataProp("filter-data-start-rows-num", next)}
                    />
                    <InspectorDraftNumberInput
                      step={1}
                      min={1}
                      integer
                      value={Math.max(1, Math.trunc(Number(targetProps["filter-data-rows"] ?? 10) || 10))}
                      fallback={10}
                      disabled={actionDisabled}
                      ariaLabel="筛选条数"
                      placeholder="条数"
                      className="h-6 rounded-[2px] px-1.5 text-xs"
                      onCommit={(next) => updateTargetDataProp("filter-data-rows", next)}
                    />
                  </div>
                )}
                {filterMode === "data-condition" && projectDataConditions.length > 0 && (
                  <Select
                    value={String(targetProps.dataFilterConditionId ?? "__none__")}
                    disabled={actionDisabled}
                    onValueChange={(val) => {
                      const nextId = val === "__none__" ? "" : val
                      updateTargetDataProps({
                        dataFilterConditionId: nextId,
                        "filter-condition-select": nextId,
                      })
                    }}
                  >
                    <SelectTrigger aria-label="选择筛选条件" className="h-6 rounded-[2px] text-xs">
                      <SelectValue placeholder="选择数据条件..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="__none__" className="text-xs">
                          未选择
                        </SelectItem>
                        {projectDataConditions.map((cond) => (
                          <SelectItem key={cond.id} value={cond.id} className="text-xs">
                            {cond.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
                {filterMode === "direct-judgment" && (
                  <div className="grid grid-cols-3 gap-1">
                    <Input
                      value={String(targetProps["filter-table-field"] ?? "")}
                      disabled={actionDisabled}
                      aria-label="直接判断字段"
                      placeholder="字段"
                      className="h-6 rounded-[2px] px-1.5 text-xs"
                      onChange={(e) => updateTargetDataProp("filter-table-field", e.target.value)}
                    />
                    <Select
                      value={String(targetProps["filter-table-field-condition"] ?? "=")}
                      disabled={actionDisabled}
                      onValueChange={(val) => updateTargetDataProp("filter-table-field-condition", val)}
                    >
                      <SelectTrigger
                        aria-label="直接判断条件"
                        className="h-6 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="=" className="text-xs">
                            等于
                          </SelectItem>
                          <SelectItem value="!=" className="text-xs">
                            不等于
                          </SelectItem>
                          <SelectItem value=">" className="text-xs">
                            大于
                          </SelectItem>
                          <SelectItem value="<" className="text-xs">
                            小于
                          </SelectItem>
                          <SelectItem value=">=" className="text-xs">
                            大于等于
                          </SelectItem>
                          <SelectItem value="<=" className="text-xs">
                            小于等于
                          </SelectItem>
                          <SelectItem value="⊃" className="text-xs">
                            包含
                          </SelectItem>
                          <SelectItem value="!⊃" className="text-xs">
                            不包含
                          </SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <Input
                      value={String(targetProps["filter-table-field-value"] ?? "")}
                      disabled={actionDisabled}
                      aria-label="直接判断值"
                      placeholder="值"
                      className="h-6 rounded-[2px] px-1.5 text-xs"
                      onChange={(e) => updateTargetDataProp("filter-table-field-value", e.target.value)}
                    />
                  </div>
                )}
                <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                  <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                    数据条件字段
                  </FieldLabel>
                  <Input
                    value={conditionField}
                    disabled={actionDisabled}
                    aria-label="数据条件字段"
                    placeholder="拖入数据字段"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => updateTargetDataProp("dataConditionField", e.target.value)}
                  />
                </Field>
              </FieldGroup>
            </InspectorSection>

            <div className="flex flex-col border-t border-border bg-card">
              <div className="grid h-8 grid-cols-2 border-b border-border px-2">
                <button
                  type="button"
                  onClick={() => updateTargetDataProp("dataSourceScope", "public")}
                  className={cn(
                    "h-full border-b-2 text-xs transition-colors",
                    dataScope === "public"
                      ? "border-primary font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  看板公共数据
                </button>
                <button
                  type="button"
                  onClick={() => updateTargetDataProp("dataSourceScope", "own")}
                  className={cn(
                    "h-full border-b-2 text-xs transition-colors",
                    dataScope === "own"
                      ? "border-primary font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  组件自有数据
                </button>
              </div>

              {dataScope === "own" ? (
                <div className="flex flex-col gap-2 bg-background px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-[var(--editor-text-regular)]">开启数据逐条轮播</span>
                    <Switch
                      size="sm"
                      checked={rowCarousel}
                      disabled={actionDisabled}
                      aria-label="开启数据逐条轮播"
                      onCheckedChange={(v) => updateTargetDataProp("rowCarouselEnabled", v)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="text-xs text-[var(--editor-text-regular)]">数据</span>
                    <Textarea
                      value={ownDataJson}
                      disabled={actionDisabled}
                      aria-label="组件自有数据"
                      spellCheck={false}
                      rows={8}
                      className="min-h-36 rounded-[2px] px-2 py-1.5 font-mono text-[11px]"
                      onChange={(e) => updateTargetDataProp("ownDataJson", e.target.value)}
                    />
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2 bg-background px-2.5 py-2">
                  {dataSources.length === 0 ? (
                    <div className="rounded-[2px] border border-dashed border-border py-3 text-center text-[11px] text-muted-foreground">
                      暂无公共数据，点击下方添加数据
                    </div>
                  ) : (
                    dataSources.map((ds) => {
                      const isActiveSource = ds.id === selectedPublicSourceId
                      return (
                        <button
                          key={ds.id}
                          type="button"
                          disabled={actionDisabled}
                          onClick={() => updateTargetDataProp("publicDataSourceId", ds.id)}
                          className={cn(
                            "flex w-full items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1.5 text-left text-xs transition-colors",
                            isActiveSource
                              ? "border-primary bg-primary/10 text-foreground"
                              : "border-border bg-card text-foreground hover:border-primary/50",
                          )}
                        >
                          <span className="truncate font-medium">{ds.name}</span>
                          <Badge variant="outline" className="h-4 px-1 text-[10px]">
                            {isActiveSource ? "已绑定" : (ds.connectorType ?? ds.type)}
                          </Badge>
                        </button>
                      )
                    })
                  )}
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={actionDisabled}
                      className="h-6 flex-1 rounded-[2px] border-dashed"
                      onClick={() => onOpenDataSourceModal?.("add")}
                    >
                      <Database data-icon="inline-start" aria-hidden="true" />
                      添加数据
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      disabled={disabled}
                      className="h-6 rounded-[2px]"
                      onClick={() => onRefreshData?.()}
                    >
                      <RefreshCw data-icon="inline-start" aria-hidden="true" />
                      刷新数据
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </>
        )
      })()}

      {activeTwinNode &&
        !(
          activeTwinNode.kind === "layerAnimation" ||
          activeTwinNode.kind === "spotLight" ||
          activeTwinNode.kind === "pointLight" ||
          activeTwinNode.kind === "water" ||
          activeTwinNode.kind === "shallowWater" ||
          activeTwinNode.kind === "terrain" ||
          activeTwinNode.kind === "materialBrush" ||
          activeTwinNode.kind === "gltfModel" ||
          activeTwinNode.props?.kitPieceType === "water-producer" ||
          activeTwinNode.props?.kitPieceType === "ao-region" ||
          isLibraryModelPieceNode(activeTwinNode)
        ) && (
        <InspectorSection
          title="数据关联"
          open={isExtraDataOpen("data-relationship")}
          onOpenChange={(open) => setExtraDataOpen("data-relationship", open)}
          onReset={() =>
            updateNodeDataProps({
              "relationship-field": "",
              "relationship-value": "",
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel
                htmlFor="twin-rel-field"
                className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]"
              >
                关联字段
              </FieldLabel>
              <Input
                id="twin-rel-field"
                value={relField}
                disabled={actionDisabled}
                aria-label="关联字段"
                placeholder="如 id / buildingCode"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeRelationship("relationship-field", e.target.value)}
              />
            </Field>
            <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
              <FieldLabel
                htmlFor="twin-rel-value"
                className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]"
              >
                关联值
              </FieldLabel>
              <Input
                id="twin-rel-value"
                value={relValue}
                disabled={actionDisabled}
                aria-label="关联值"
                placeholder="对应记录匹配值"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateNodeRelationship("relationship-value", e.target.value)}
              />
            </Field>
          </FieldGroup>
        </InspectorSection>
      )}

      <InspectorSection
        title="三维数据绑定"
        open={dataOpen}
        onOpenChange={onDataOpenChange}
        locked={dataLocked}
        onToggleLock={onToggleDataLock}
        onReset={() => commitBindings([], "清空三维数据绑定")}
      >
      <div className="flex flex-col gap-2.5 px-2.5 py-2">
        {hasChineseComma && (
          <Alert variant="destructive" className="py-2 text-xs">
            <CircleAlert aria-hidden="true" />
            <AlertTitle className="text-xs">检测到中文逗号 (，)</AlertTitle>
            <AlertDescription className="flex flex-col gap-1.5 text-[11px]">
              <span>
                {e8Diagnostics
                  .filter((d) => d.code === "chineseComma")
                  .map((d) => d.message)
                  .slice(0, 2)
                  .join(" ")}
              </span>
              {onUpdateTwinScene && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={actionDisabled}
                  className="h-6 w-fit rounded-[2px] text-[11px]"
                  onClick={() =>
                    onUpdateTwinScene(
                      (prev) => normalizeTwinSceneChineseCommas(prev),
                      "规范化中文逗号为英文逗号",
                    )
                  }
                >
                  规范化为英文逗号
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}

        {duplicateMarkerDiags.length > 0 && (
          <Alert variant="destructive" className="py-2 text-xs">
            <CircleAlert aria-hidden="true" />
            <AlertTitle className="text-xs">重复 mark-key 警告</AlertTitle>
            <AlertDescription className="text-[11px]">
              {duplicateMarkerDiags.map((d) => d.message).join("；")}
            </AlertDescription>
          </Alert>
        )}

        {plottingDiagnostics.length > 0 && (
          <Alert variant="destructive" className="py-2 text-xs">
            <CircleAlert aria-hidden="true" />
            <AlertTitle className="text-xs">引擎标绘诊断</AlertTitle>
            <AlertDescription className="text-[11px]">
              {plottingDiagnostics.map((d) => d.message || `${d.nodeId}: code ${d.code}`).join("；")}
            </AlertDescription>
          </Alert>
        )}

        {activeTwinNode &&
          resolveNodeModelRoleDefinition(activeTwinNode)?.sections.includes("data-by-name") && (() => {
          const modelProps = activeTwinNode.props ?? {}
          const updateModelDataProps = (patch: Record<string, string>) => {
            if (!onUpdateTwinScene) return
            onUpdateTwinScene(
              (prev) => ({
                ...prev,
                nodes: (prev.nodes ?? []).map((n) =>
                  n.id === activeTwinNode.id
                    ? { ...n, props: { ...n.props, ...patch } }
                    : n,
                ),
              }),
              "更新场景模型由名称控制字段",
            )
          }
          const resetModelDataProps = () => {
            if (!onUpdateTwinScene) return
            onUpdateTwinScene(
              (prev) => ({
                ...prev,
                nodes: (prev.nodes ?? []).map((n) =>
                  n.id === activeTwinNode.id
                    ? resetModelNodeSectionDefaults(n, "data-by-name")
                    : n,
                ),
              }),
              "恢复场景模型由名称控制默认配置",
            )
          }
          return (
            <ModelByNameDataControlCard
              open={map3dByNameOpen}
              onOpenChange={setMap3dByNameOpen}
              locked={dataLocked}
              onToggleLock={onToggleDataLock}
              controlVisibleNameField={
                typeof modelProps.controlVisibleNameField === "string"
                  ? modelProps.controlVisibleNameField
                  : typeof modelProps["visible-mesh-name"] === "string"
                    ? modelProps["visible-mesh-name"]
                    : ""
              }
              controlVisibleValueField={
                typeof modelProps.controlVisibleValueField === "string"
                  ? modelProps.controlVisibleValueField
                  : typeof modelProps["visible-mesh-value"] === "string"
                    ? modelProps["visible-mesh-value"]
                    : ""
              }
              controlColorNameField={
                typeof modelProps.controlColorNameField === "string"
                  ? modelProps.controlColorNameField
                  : typeof modelProps["color-mesh-name"] === "string"
                    ? modelProps["color-mesh-name"]
                    : ""
              }
              controlColorValueField={
                typeof modelProps.controlColorValueField === "string"
                  ? modelProps.controlColorValueField
                  : typeof modelProps["color-mesh-value"] === "string"
                    ? modelProps["color-mesh-value"]
                    : ""
              }
              onPatchFields={updateModelDataProps}
              onResetFields={resetModelDataProps}
              disabled={actionDisabled}
            />
          )
        })()}

        {scopedBindings.map((binding, idx) => {
          const targetNode = nodes.find((n) => n.id === binding.targetNodeId) ?? activeTwinNode
          const fm = binding.fieldMap ?? {}
          const isGeo = binding.mode === "lonLatAlt"
          const isGltf = targetNode?.kind === "gltfModel"
          const bindingTables = binding.sourceId
            ? resolveBindingSourceTables(binding.sourceId, { dataSources })
            : []
          const activeBindingTable =
            bindingTables.find((t) => t.id === fm.tableId || t.name === fm.tableId) ??
            bindingTables[0]
          const bindingColumns = Array.from(
            new Set((activeBindingTable?.rows ?? []).slice(0, 50).flatMap((r) => Object.keys(r))),
          )
          const colsListId = `twin-bind-cols-${binding.id}`
          return (
            <div
              key={binding.id}
              className="flex flex-col gap-2 rounded-[2px] border border-border bg-card p-2"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="truncate text-[11px] font-medium text-foreground">
                  绑定 #{idx + 1} · {targetNode?.name || binding.targetNodeId || "未指定节点"}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={actionDisabled}
                  aria-label="删除三维数据绑定"
                  onClick={() =>
                    commitBindings(
                      scopedBindings.filter((b) => b.id !== binding.id),
                      "删除三维数据绑定",
                    )
                  }
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>

              {!activeTwinNodeId && (
                <Select
                  value={binding.targetNodeId}
                  disabled={actionDisabled}
                  onValueChange={(targetNodeId) =>
                    updateBinding(binding.id, (b) => ({ ...b, targetNodeId }))
                  }
                >
                  <SelectTrigger aria-label="目标三维节点" className="h-7 rounded-[2px] text-xs">
                    <SelectValue placeholder="选择目标节点..." />
                  </SelectTrigger>
                  <SelectContent position="popper" align="end">
                    <SelectGroup>
                      {nodes.map((n) => (
                        <SelectItem key={n.id} value={n.id} className="text-xs">
                          {n.name || n.id} ({n.kind})
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              )}

              <div className="grid grid-cols-2 gap-1.5">
                <Select
                  value={binding.mode}
                  disabled={actionDisabled}
                  onValueChange={(mode) =>
                    updateBinding(binding.id, (b) => ({
                      ...b,
                      mode: mode as TwinDataBindingMode,
                    }))
                  }
                >
                  <SelectTrigger aria-label="坐标绑定模式" className="h-7 rounded-[2px] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="end">
                    <SelectGroup>
                      <SelectItem value="space" className="text-xs">
                        空间坐标 (x,z,y)
                      </SelectItem>
                      <SelectItem value="lonLatAlt" className="text-xs">
                        经纬度 (lon,lat,alt)
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>

                <Select
                  value={binding.sourceId ?? ""}
                  disabled={actionDisabled}
                  onValueChange={(sourceId) =>
                    updateBinding(binding.id, (b) => {
                      const nextFm = { ...b.fieldMap }
                      if (sourceId !== b.sourceId) delete nextFm.tableId
                      return { ...b, sourceId, fieldMap: nextFm }
                    })
                  }
                >
                  <SelectTrigger aria-label="三维绑定数据源" className="h-7 rounded-[2px] text-xs">
                    <SelectValue placeholder="选择数据源..." />
                  </SelectTrigger>
                  <SelectContent position="popper" align="end">
                    <SelectGroup>
                      {dataSources.map((ds) => (
                        <SelectItem key={ds.id} value={ds.id} className="text-xs">
                          {ds.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>

              {bindingTables.length > 0 && (
                <div className="grid grid-cols-1 gap-1">
                  {bindingTables.length > 1 && (
                    <Select
                      value={activeBindingTable?.id ?? ""}
                      disabled={actionDisabled}
                      onValueChange={(tableId) => updateFieldMap(binding.id, "tableId", tableId)}
                    >
                      <SelectTrigger aria-label="三维绑定数据表" className="h-7 rounded-[2px] text-xs">
                        <SelectValue placeholder="选择数据表 / Sheet..." />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          {bindingTables.map((tbl) => (
                            <SelectItem key={tbl.id} value={tbl.id} className="text-xs">
                              {tbl.name || tbl.id}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  )}
                  {bindingColumns.length > 0 && (
                    <datalist id={colsListId}>
                      {bindingColumns.map((col) => (
                        <option key={col} value={col}>
                          {col}
                        </option>
                      ))}
                    </datalist>
                  )}
                </div>
              )}

              {targetNode?.kind === "marker" && onSaveReading && <>
                <Button size="sm" variant="outline" type="button" disabled={actionDisabled}
                  className="text-xs" onClick={() => setReadingId(binding.id)}>
                  测点读数与报警
                </Button>
                {(fm.readingMode === "sample" || fm.readingMode === "source") &&
                  <p className="text-[11px] text-muted-foreground">
                    {fm.readingMode === "sample" ? "模拟输入" : "读取 " + fm.readingField} · {fm.monitorKey || "全部测点"}
                    {fm.unit ? " · " + fm.unit : ""}
                  </p>}
                {readingId === binding.id && <ReadingDialog
                  node={targetNode} nodes={nodes} binding={binding} dataSources={dataSources} hostLayers={hostLayers}
                  onClose={() => setReadingId("")} onSave={onSaveReading} />}
                <Input className="h-7 text-xs" disabled={actionDisabled}
                  list={bindingColumns.length > 0 ? colsListId : undefined}
                  aria-label="只显示测点编号" title="只显示指定测点编号，留空显示全部"
                  placeholder="只显示测点编号（留空显示全部）" value={fm.markerKeyFilter ?? ""}
                  onChange={e => updateFieldMap(binding.id, "markerKeyFilter", e.target.value)} />
                {binding.mode === "space" && <div className="flex gap-1">
                  <Input aria-label="标记点复合坐标字段" className="h-7 flex-1 text-xs" placeholder="复合坐标字段"
                    list={bindingColumns.length > 0 ? colsListId : undefined}
                    disabled={actionDisabled} value={fm.coord ?? fm["mark-location-data"] ?? ""}
                    onChange={e => updateFieldMap(binding.id, "coord", e.target.value)} />
                  <Select value={fm.axisOrder || "xzy"} disabled={actionDisabled}
                    onValueChange={v => updateFieldMap(binding.id, "axisOrder", v)}>
                    <SelectTrigger aria-label="坐标轴顺序" className="h-7 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectGroup>
                      <SelectItem value="xyz">X, Y, Z</SelectItem>
                      <SelectItem value="xzy">X, Z, Y</SelectItem>
                    </SelectGroup></SelectContent>
                  </Select>
                </div>}
              </>}

              {targetNode?.kind === "flyline" ? (
                <>
                  <div className="grid grid-cols-2 gap-1">
                    <Input
                      value={fm.startCoord ?? ""}
                      list={bindingColumns.length > 0 ? colsListId : undefined}
                      disabled={actionDisabled}
                      aria-label="起点坐标字段"
                      placeholder={isGeo ? "起点字段 (lon,lat,alt)" : "起点字段 (x,z,y)"}
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                      onChange={(e) => updateFieldMap(binding.id, "startCoord", e.target.value)}
                    />
                    <Input
                      value={fm.endCoord ?? ""}
                      list={bindingColumns.length > 0 ? colsListId : undefined}
                      disabled={actionDisabled}
                      aria-label="终点坐标字段"
                      placeholder={isGeo ? "终点字段 (lon,lat,alt)" : "终点字段 (x,z,y)"}
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                      onChange={(e) => updateFieldMap(binding.id, "endCoord", e.target.value)}
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    <Input
                      value={fm.key ?? ""}
                      list={bindingColumns.length > 0 ? colsListId : undefined}
                      disabled={actionDisabled}
                      aria-label="飞线ID字段"
                      placeholder="id / key"
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                      onChange={(e) => updateFieldMap(binding.id, "key", e.target.value)}
                    />
                    <Input
                      value={fm.speed ?? ""}
                      list={bindingColumns.length > 0 ? colsListId : undefined}
                      disabled={actionDisabled}
                      aria-label="飞线速度字段"
                      placeholder="speed 字段"
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                      onChange={(e) => updateFieldMap(binding.id, "speed", e.target.value)}
                    />
                    <Input
                      value={fm.curvature ?? ""}
                      list={bindingColumns.length > 0 ? colsListId : undefined}
                      disabled={actionDisabled}
                      aria-label="飞线曲率字段"
                      placeholder="curvature 字段"
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                      onChange={(e) => updateFieldMap(binding.id, "curvature", e.target.value)}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-1">
                    {isGeo ? (
                      <>
                        <Input
                          value={fm.lon ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="经度字段"
                          placeholder="lon 字段"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "lon", e.target.value)}
                        />
                        <Input
                          value={fm.lat ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="纬度字段"
                          placeholder="lat 字段"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "lat", e.target.value)}
                        />
                        <Input
                          value={fm.alt ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="高度字段"
                          placeholder="alt 字段"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "alt", e.target.value)}
                        />
                      </>
                    ) : (
                      <>
                        <Input
                          value={fm.x ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="X坐标字段"
                          placeholder="x 字段"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "x", e.target.value)}
                        />
                        <Input
                          value={fm.z ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="Z坐标字段"
                          placeholder="z 字段"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "z", e.target.value)}
                        />
                        <Input
                          value={fm.y ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="Y坐标字段"
                          placeholder="y 字段"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "y", e.target.value)}
                        />
                      </>
                    )}
                  </div>

                  {targetNode?.kind === "heatmap" ? (
                    <div className="grid grid-cols-2 gap-1">
                      <Input
                        value={fm.coord ?? ""}
                        list={bindingColumns.length > 0 ? colsListId : undefined}
                        disabled={actionDisabled}
                        aria-label="复合位置字段"
                        placeholder="复合位置字段 (如 位置)"
                        className="h-6 rounded-[2px] px-1.5 text-[11px]"
                        onChange={(e) => updateFieldMap(binding.id, "coord", e.target.value)}
                      />
                      <Input
                        value={fm.value ?? ""}
                        list={bindingColumns.length > 0 ? colsListId : undefined}
                        disabled={actionDisabled}
                        aria-label="热度数值字段"
                        placeholder="热度字段 (如 热度 / value)"
                        className="h-6 rounded-[2px] px-1.5 text-[11px]"
                        onChange={(e) => updateFieldMap(binding.id, "value", e.target.value)}
                      />
                    </div>
                  ) : targetNode?.kind === "polygon" ||
                    targetNode?.kind === "fence" ||
                    targetNode?.kind === "pipeline" ||
                    targetNode?.kind === "streamer" ? (
                    <div className="grid grid-cols-3 gap-1">
                      <Input
                        value={fm.coord ?? ""}
                        list={bindingColumns.length > 0 ? colsListId : undefined}
                        disabled={actionDisabled}
                        aria-label="路径点坐标字段"
                        placeholder="复合坐标 (位置)"
                        className="h-6 rounded-[2px] px-1.5 text-[11px]"
                        onChange={(e) => updateFieldMap(binding.id, "coord", e.target.value)}
                      />
                      <Input
                        value={fm.name ?? ""}
                        list={bindingColumns.length > 0 ? colsListId : undefined}
                        disabled={actionDisabled}
                        aria-label="区域名称字段"
                        placeholder="名称 (name)"
                        className="h-6 rounded-[2px] px-1.5 text-[11px]"
                        onChange={(e) => updateFieldMap(binding.id, "name", e.target.value)}
                      />
                      <Input
                        value={fm.value ?? ""}
                        list={bindingColumns.length > 0 ? colsListId : undefined}
                        disabled={actionDisabled}
                        aria-label="指标数值字段"
                        placeholder="数值 (value)"
                        className="h-6 rounded-[2px] px-1.5 text-[11px]"
                        onChange={(e) => updateFieldMap(binding.id, "value", e.target.value)}
                      />
                    </div>
                  ) : targetNode?.kind === "marker" || !targetNode ? (
                    <div className="grid grid-cols-3 gap-1">
                      <Input
                        value={fm.key ?? fm["mark-key"] ?? ""}
                        list={bindingColumns.length > 0 ? colsListId : undefined}
                        disabled={actionDisabled}
                        aria-label="mark-key 字段"
                        placeholder="mark-key"
                        className="h-6 rounded-[2px] px-1.5 text-[11px]"
                        onChange={(e) => updateFieldMap(binding.id, "key", e.target.value)}
                      />
                      <Input
                        value={fm.name ?? ""}
                        list={bindingColumns.length > 0 ? colsListId : undefined}
                        disabled={actionDisabled}
                        aria-label="名称字段"
                        placeholder="label / name"
                        className="h-6 rounded-[2px] px-1.5 text-[11px]"
                        onChange={(e) => updateFieldMap(binding.id, "name", e.target.value)}
                      />
                      <Input
                        value={fm.state ?? ""}
                        list={bindingColumns.length > 0 ? colsListId : undefined}
                        disabled={actionDisabled}
                        aria-label="状态字段"
                        placeholder="state"
                        className="h-6 rounded-[2px] px-1.5 text-[11px]"
                        onChange={(e) => updateFieldMap(binding.id, "state", e.target.value)}
                      />
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1 rounded-[2px] border border-border/70 bg-background/50 p-1.5">
                      <span className="text-[10px] font-medium text-muted-foreground">
                        动态数据项字段映射（旋转 / 缩放 / 透明度 0-100 / 颜色 / 显隐）
                      </span>
                      <div className="grid grid-cols-3 gap-1">
                        <Input
                          value={fm.coord ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="复合坐标字段"
                          placeholder="复合坐标 (coord)"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "coord", e.target.value)}
                        />
                        <Input
                          value={fm.rotation ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="旋转字段"
                          placeholder="旋转 (rx,ry,rz)"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "rotation", e.target.value)}
                        />
                        <Input
                          value={fm.scale ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="缩放字段"
                          placeholder="缩放 (s / x,y,z)"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "scale", e.target.value)}
                        />
                        <Input
                          value={fm.opacity ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="不透明度字段"
                          placeholder="不透明度 (0-100)"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "opacity", e.target.value)}
                        />
                        <Input
                          value={fm.color ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="颜色字段"
                          placeholder="颜色 (#hex)"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "color", e.target.value)}
                        />
                        <Input
                          value={fm.visible ?? ""}
                          list={bindingColumns.length > 0 ? colsListId : undefined}
                          disabled={actionDisabled}
                          aria-label="显隐字段"
                          placeholder="显隐 (visible)"
                          className="h-6 rounded-[2px] px-1.5 text-[11px]"
                          onChange={(e) => updateFieldMap(binding.id, "visible", e.target.value)}
                        />
                      </div>
                    </div>
                  )}
                </>
              )}

              {isGltf && (
                <div className="flex flex-col gap-1 rounded-[2px] border border-border/70 bg-background/50 p-1.5">
                  <span className="text-[10px] font-medium text-muted-foreground">
                    GLTF 子网格按名称绑定 (by-name)
                  </span>
                  <div className="grid grid-cols-2 gap-1">
                    <Input
                      value={fm["visible-mesh-name"] ?? ""}
                      list={bindingColumns.length > 0 ? colsListId : undefined}
                      disabled={actionDisabled}
                      aria-label="显隐网格名"
                      placeholder="visible-mesh-name"
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                      onChange={(e) =>
                        updateFieldMap(binding.id, "visible-mesh-name", e.target.value)
                      }
                    />
                    <Input
                      value={fm["visible-mesh-value"] ?? ""}
                      list={bindingColumns.length > 0 ? colsListId : undefined}
                      disabled={actionDisabled}
                      aria-label="显隐字段/值"
                      placeholder="visible-mesh-value"
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                      onChange={(e) =>
                        updateFieldMap(binding.id, "visible-mesh-value", e.target.value)
                      }
                    />
                    <Input
                      value={fm["color-mesh-name"] ?? ""}
                      list={bindingColumns.length > 0 ? colsListId : undefined}
                      disabled={actionDisabled}
                      aria-label="着色网格名"
                      placeholder="color-mesh-name"
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                      onChange={(e) =>
                        updateFieldMap(binding.id, "color-mesh-name", e.target.value)
                      }
                    />
                    <Input
                      value={fm["color-mesh-value"] ?? ""}
                      list={bindingColumns.length > 0 ? colsListId : undefined}
                      disabled={actionDisabled}
                      aria-label="着色字段/值"
                      placeholder="color-mesh-value"
                      className="h-6 rounded-[2px] px-1.5 text-[11px]"
                      onChange={(e) =>
                        updateFieldMap(binding.id, "color-mesh-value", e.target.value)
                      }
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center gap-1.5">
                <span className="shrink-0 text-[11px] text-muted-foreground">补间动画</span>
                <ValidatedNumberInput
                  id={`twin-tween-${binding.id}`}
                  ariaLabel="补间动画时长(ms)"
                  value={binding.tweenMs ?? 300}
                  min={0}
                  max={10000}
                  step={50}
                  integer
                  suffix="ms"
                  disabled={actionDisabled}
                  onCommit={(tweenMs) =>
                    updateBinding(binding.id, (b) => ({ ...b, tweenMs }))
                  }
                />
              </div>

              <Textarea
                value={binding.microScript ?? ""}
                disabled={actionDisabled}
                aria-label="微处理脚本"
                placeholder="// 微处理脚本: 可用 {:data} / {:value}，例如 return {:value};"
                spellCheck={false}
                className="min-h-14 rounded-[2px] px-1.5 py-1 font-mono text-[11px]"
                onChange={(e) =>
                  updateBinding(binding.id, (b) => ({ ...b, microScript: e.target.value }))
                }
              />

              <div className="flex flex-col gap-1 border-t border-border/60 pt-1.5">
                <span className="text-[10px] font-medium text-muted-foreground">
                  筛选联动 / 选中传递 / 条件样式
                </span>
                <div className="grid grid-cols-3 gap-1">
                  <Select
                    value={fm.linkageMode || "none"}
                    disabled={actionDisabled}
                    onValueChange={(val) =>
                      updateFieldMap(binding.id, "linkageMode", val === "none" ? "" : val)
                    }
                  >
                    <SelectTrigger aria-label="筛选联动模式" className="h-6 rounded-[2px] text-[11px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        <SelectItem value="none" className="text-xs">
                          无联动
                        </SelectItem>
                        <SelectItem value="whitelist" className="text-xs">
                          白名单
                        </SelectItem>
                        <SelectItem value="blacklist" className="text-xs">
                          黑名单
                        </SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <Input
                    value={fm.linkageSourceId ?? ""}
                    disabled={actionDisabled}
                    aria-label="联动源ID"
                    placeholder="联动源ID"
                    className="h-6 rounded-[2px] px-1.5 text-[11px]"
                    onChange={(e) => updateFieldMap(binding.id, "linkageSourceId", e.target.value)}
                  />
                  <Input
                    value={fm.linkageField ?? ""}
                    disabled={actionDisabled}
                    aria-label="联动字段"
                    placeholder="联动字段"
                    className="h-6 rounded-[2px] px-1.5 text-[11px]"
                    onChange={(e) => updateFieldMap(binding.id, "linkageField", e.target.value)}
                  />
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <Input
                    value={fm.selectionParam ?? ""}
                    disabled={actionDisabled}
                    aria-label="选中传递参数名"
                    placeholder="选中传递参数名"
                    className="h-6 rounded-[2px] px-1.5 text-[11px]"
                    onChange={(e) => updateFieldMap(binding.id, "selectionParam", e.target.value)}
                  />
                  <Input
                    value={fm.selectionField ?? ""}
                    disabled={actionDisabled}
                    aria-label="选中传递字段"
                    placeholder="传递字段 (默认name)"
                    className="h-6 rounded-[2px] px-1.5 text-[11px]"
                    onChange={(e) => updateFieldMap(binding.id, "selectionField", e.target.value)}
                  />
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <Select
                    value={fm.styleConditionId || "__none__"}
                    disabled={actionDisabled}
                    onValueChange={(val) =>
                      updateFieldMap(binding.id, "styleConditionId", val === "__none__" ? "" : val)
                    }
                  >
                    <SelectTrigger aria-label="条件样式条件" className="h-6 rounded-[2px] text-[11px]">
                      <SelectValue placeholder="条件样式..." />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        <SelectItem value="__none__" className="text-xs">
                          无条件样式
                        </SelectItem>
                        {projectDataConditions.map((c) => (
                          <SelectItem key={c.id} value={c.id} className="text-xs">
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <Input
                    value={fm.styleState ?? ""}
                    disabled={actionDisabled}
                    aria-label="条件触发状态"
                    placeholder="触发状态 (如 alarm)"
                    className="h-6 rounded-[2px] px-1.5 text-[11px]"
                    onChange={(e) => updateFieldMap(binding.id, "styleState", e.target.value)}
                  />
                </div>
              </div>
            </div>
          )
        })}

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={actionDisabled || !onUpdateTwinScene}
            className="h-7 flex-1 rounded-[2px] border-dashed"
            onClick={handleAddBinding}
          >
            <Plus data-icon="inline-start" aria-hidden="true" />
            添加三维数据绑定
          </Button>
          {onOpenDataSourceModal && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={actionDisabled}
              className="h-7 rounded-[2px]"
              onClick={() => onOpenDataSourceModal("add")}
            >
              <Database data-icon="inline-start" aria-hidden="true" />
              连接数据
            </Button>
          )}
          {onOpenDataConditionsModal && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              className="h-7 rounded-[2px]"
              onClick={onOpenDataConditionsModal}
            >
              <SlidersHorizontal data-icon="inline-start" aria-hidden="true" />
              数据条件
            </Button>
          )}
          {onRefreshData && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={disabled}
              className="h-7 rounded-[2px]"
              onClick={() => onRefreshData()}
            >
              <RefreshCw data-icon="inline-start" aria-hidden="true" />
              刷新
            </Button>
          )}
        </div>
      </div>
    </InspectorSection>
    </div>
  )
}

export function InspectorPanel({
  pickInteractionTarget,
  onSaveReading,
  ownerSlotId,
  onCommitSceneView,
  onOpenStationTour,
  hostLayers,
  projectId,
  onSeedBehaviorFile,
  boardId,
  boardRole = "board",
  boards,
  boardName,
  scene,
  settings,
  selectedLayer,
  resolvedLayers: _resolvedLayers,
  activeTab,
  onTabChange,
  stateMode,
  onStateModeChange,
  states: controlledStates,
  onStatesChange,
  onSyncStatesToServer,
  focusSection = null,
  focusSectionKey,
  grid,
  onGridChange,
  rulers,
  onRulersChange,
  disabled = false,
  onSelectBoard,
  onSelectLayer,
  onConnectPipe,
  onUpdateSettings,
  onBackgroundChange,
  onUpdateLayer,
  onRefreshData,
  onPreviewInteraction,
  onCaptureCover,
  onCaptureWidgetCover,
  onEnterTwin3D: _onEnterTwin3D,
  onCameraChange,
  liveTransform,
  engineTelemetry,
  dataSources: controlledDataSources,
  onDataSourcesChange,
  onSyncPublicTableSchema,
  projectDataConditions = [],
  onProjectDataConditionsChange: _onProjectDataConditionsChange,
  projectParams = [],
  boardInteractions,
  onBoardInteractionsChange,
  onSyncInteractionsToServer,
  projectSettings,
  onUpdateProjectSettings,
  onOpenDataSourceModal,
  onOpenDataConditionsModal,
  selectedTwinTarget = null,
  onSelectTwinTarget,
  onTwinSubTabChange,
  onUpdateTwinScene,
  onDeleteTwinTarget,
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
  onInject2dElevatorCompanion,
  isTwinEditMode,
  plottingDiagnostics = [],
  editingMap2dId = null,
  selectedMap2dTarget = null,
  liveMap2dCamera = null,
  onSelectMap2dTarget,
  onCaptureMap2dCamera,
  onJumpToMap2dPreset,
  onDrillToMap2dRegion,
  onOpenMap2dImageryImport,
  onSelectMap2dTool,
}: InspectorPanelProps) {
  const isBoard = scene.view === "board"
  const isTwin3dMode = Boolean(isTwinEditMode) || !isBoard
  const objectTargets = useMemo(() => createTargetCatalog(
    isTwin3dMode ? (hostLayers ?? []) : scene.cuboids,
    isTwin3dMode ? (scene.nodes ?? []) : undefined,
  ), [isTwin3dMode, hostLayers, scene.cuboids, scene.nodes])

  const [internalStates, setInternalStates] = useState<EditorStateItem[]>(
    DEFAULT_EDITOR_STATES
  )
  const states = controlledStates ?? internalStates
  const updateStates = onStatesChange ?? setInternalStates
  const [statePopoverOpen, setStatePopoverOpen] = useState(false)
  const [statePinned, setStatePinned] = useState(false)

  const [interactionOpen, setInteractionOpen] = useState(true)
  const [interactionLocked, setInteractionLocked] = useState(false)
  const [rulesByKey, setRulesByKey] = useState<Record<string, InteractionRule[]>>({})
  const [dataConditions, setDataConditions] = useState<InteractionDataCondition[]>([])
  const [interactPopoverOpen, setInteractPopoverOpen] = useState(false)
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null)
  const [interactionError, setInteractionError] = useState("")
  const [interactDraft, setInteractDraft] = useState<InteractionDraft>(() =>
    createEmptyInteractionDraft()
  )

  const [dataOpen, setDataOpen] = useState(true)
  const [dataLocked, setDataLocked] = useState(false)
  const [whaleDataSectionsOpen, setWhaleDataSectionsOpen] = useState<Record<string, boolean>>({})
  const isWhaleDataOpen = (key: string) => whaleDataSectionsOpen[key] ?? true
  const setWhaleDataOpen = (key: string, open: boolean) =>
    setWhaleDataSectionsOpen((prev) => ({ ...prev, [key]: open }))
  const [internalDataSources, setInternalDataSources] = useState<BoardDataSource[]>([])

  const [codeOpen, setCodeOpen] = useState(true)
  const [codeLocked, setCodeLocked] = useState(false)
  const [codeLayout, setCodeLayout] = useState<"list" | "tabs">("list")
  const [chartCodeLayout, setChartCodeLayout] = useState<"list" | "tabs">("tabs")
  const [liveShallowWaterCounts, setLiveShallowWaterCounts] = useState<Record<string, number>>({})

  useEffect(() => {
    if (typeof window === "undefined") return
    const onShallowWaterUpdate = (evt: Event) => {
      const detail = (evt as CustomEvent<{ nodeId?: unknown; updateCount?: unknown }>).detail
      const nodeId = typeof detail?.nodeId === "string" ? detail.nodeId : ""
      if (!nodeId) return
      const nextCount = Math.max(0, Math.trunc(Number(detail?.updateCount ?? 0) || 0))
      setLiveShallowWaterCounts((prev) =>
        prev[nodeId] === nextCount ? prev : { ...prev, [nodeId]: nextCount },
      )
    }
    window.addEventListener("dt:shallow-water-update", onShallowWaterUpdate)
    return () => window.removeEventListener("dt:shallow-water-update", onShallowWaterUpdate)
  }, [])
  const [activeScriptIdx, setActiveScriptIdx] = useState(0)
  const [moreOpen, setMoreOpen] = useState(true)
  const [scriptsByKey, setScriptsByKey] = useState<
    Record<string, DevScriptEntry[]>
  >({})
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [luaSyntaxErrors, setLuaSyntaxErrors] = useState<Record<string, string | null>>({})
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null)
  const [collapsedCustomPropsByScriptId, setCollapsedCustomPropsByScriptId] = useState<
    Record<string, boolean>
  >({})
  const [reloadFeedback, setReloadFeedback] = useState<{
    scriptId: string
    tone: "success" | "warn"
    text: string
  } | null>(null)
  const reloadFeedbackTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (reloadFeedbackTimerRef.current !== null) {
        window.clearTimeout(reloadFeedbackTimerRef.current)
        reloadFeedbackTimerRef.current = null
      }
    }
  }, [])
  const triggerScriptReload = (script: DevScriptEntry) => {
    dispatchLuaExtensionEvent("dt:lua-ext-reload", {
      announce: true,
      scriptName: script.name,
      scriptEnabled: script.enabled,
    })
    setReloadFeedback(
      script.enabled
        ? { scriptId: script.id, tone: "success", text: "已重载并运行" }
        : {
            scriptId: script.id,
            tone: "warn",
            text: "当前脚本已禁用，未执行；开启「是否启用」后运行",
          },
    )
    if (reloadFeedbackTimerRef.current !== null) {
      window.clearTimeout(reloadFeedbackTimerRef.current)
    }
    reloadFeedbackTimerRef.current = window.setTimeout(() => {
      setReloadFeedback((prev) => (prev?.scriptId === script.id ? null : prev))
      reloadFeedbackTimerRef.current = null
    }, 3200)
  }

  const effectiveDataSources: DataSourceDef[] = controlledDataSources ?? (internalDataSources as DataSourceDef[])
  const updateEffectiveDataSources = (next: DataSourceDef[]) => {
    if (onDataSourcesChange) {
      onDataSourcesChange(next)
    } else {
      setInternalDataSources(next as BoardDataSource[])
    }
    window.dispatchEvent(new CustomEvent("dt:data-sources-updated", { detail: { sources: next } }))
  }

  const handleUpdatePublicTableSchema = (
    sourceId: string,
    tableId: string,
    columnSchemas: DataColumnSchema[],
    columnTypes: Record<string, DataColumnType>,
  ) => {
    const nextSources = effectiveDataSources.map((ds) => {
      if (ds.id !== sourceId) return ds
      const baseTables =
        ds.tables && ds.tables.length > 0
          ? ds.tables
          : [{ id: tableId, name: ds.name || "table" }]
      return {
        ...ds,
        tables: baseTables.map((t) =>
          t.id === tableId ? { ...t, columnSchemas, columnTypes } : t,
        ),
      }
    })
    updateEffectiveDataSources(nextSources)
    onSyncPublicTableSchema?.(sourceId, tableId, columnSchemas, columnTypes, nextSources)
  }

  const [stateModalState, setStateModalState] = useState<{
    open: boolean
    selectedId: string
    startWithNew: boolean
  }>({ open: false, selectedId: "default", startWithNew: false })

  const boardStateConfigs = ((projectSettings as Record<string, unknown> | undefined)?.stateConfigs ?? {}) as Record<
    string,
    StateConfigEntry
  >
  const allBoardStateOverrides = (
    (projectSettings as Record<string, unknown> | undefined)?.boardStateOverrides ?? {}
  ) as Record<string, BoardStateOverridesMap>
  const currentBoardKey = boardId ?? "__board__"
  const currentBoardStateOverrides: BoardStateOverridesMap =
    allBoardStateOverrides[currentBoardKey] ?? {}
  const resolvedBoardView = resolveBoardStateView(
    settings,
    scene.background,
    stateMode,
    currentBoardStateOverrides,
  )
  const resolvedBoardScene: EditableScene =
    !selectedLayer && !isTwin3dMode && stateMode !== "default" && resolvedBoardView.background !== scene.background
      ? { ...scene, background: resolvedBoardView.background }
      : scene

  // Merge project data conditions with inline interaction conditions
  const mergedConditions: InteractionDataCondition[] = [
    ...projectDataConditions.map((c) => ({
      id: c.id,
      name: c.name,
      field: c.field,
      operator: c.operator,
      value: c.value,
    })),
    ...dataConditions.filter((dc) => !projectDataConditions.some((pc) => pc.id === dc.id)),
  ]

  const isComponentStateScope = Boolean(selectedLayer && !isTwin3dMode)
  const activeComponentStateId = isComponentStateScope
    ? getLayerActiveComponentStateId(selectedLayer)
    : "default"

  // Per-state layer resolution for non-default state editing (uses component's own active state,
  // falling back to board stateMode if legacy board-keyed override exists)
  const stateResolvedLayer = selectedLayer
    ? resolveStateLayer(
        selectedLayer,
        activeComponentStateId !== "default" ? activeComponentStateId : stateMode,
      )
    : null

  const activeTwinNodeId = isTwin3dMode
    ? resolveActiveTwinNodeId(scene, selectedTwinTarget, selectedLayer)
    : undefined
  const activeTwinNode = activeTwinNodeId
    ? (scene.nodes ?? []).find((n) => n.id === activeTwinNodeId)
    : undefined

  const targetId = isTwin3dMode
    ? (activeTwinNodeId ?? selectedLayer?.id ?? boardId ?? "scene")
    : (selectedLayer?.id ?? boardId ?? "board")
  const ruleKey = `${targetId}:${stateMode}`
  const interactionLayer = isTwin3dMode ? null : selectedLayer
  const rules = isTwin3dMode
    ? scopeTwinRulesForTarget(scene.interactions, activeTwinNodeId)
    : selectedLayer
      ? (stateResolvedLayer?.interactions ?? selectedLayer.interactions ?? [])
      : (boardInteractions ?? rulesByKey[ruleKey] ?? [])

  const isOuterWhaleTwin =
    !isTwin3dMode && Boolean(selectedLayer && isWhaleTwinLayer(selectedLayer) && !selectedLayer.kit)
  const isChartCode = !isTwin3dMode && Boolean(selectedLayer?.chart)
  const effectiveCodeLayout = isChartCode ? chartCodeLayout : codeLayout
  const updateCodeLayout = isChartCode ? setChartCodeLayout : setCodeLayout
  const persistedLayerScripts = selectedLayer?.chart
    ? ((selectedLayer.chart.data as Record<string, unknown>).tBarScripts as DevScriptEntry[] | undefined)
    : ((selectedLayer?.widgetConfig as Record<string, unknown> | undefined)?.tBarScripts as DevScriptEntry[] | undefined)
  const outerWhaleWrapperScripts = isOuterWhaleTwin
    ? scopeTwinExtensionsForTarget(selectedLayer?.twinScene?.extensions, "__wrapper__")
    : []
  const scripts = isTwin3dMode
    ? scopeTwinExtensionsForTarget(scene.extensions, activeTwinNodeId)
    : isOuterWhaleTwin
      ? outerWhaleWrapperScripts.length > 0
        ? outerWhaleWrapperScripts
        : Array.isArray(persistedLayerScripts)
          ? persistedLayerScripts
          : []
      : Array.isArray(persistedLayerScripts)
        ? persistedLayerScripts
        : !selectedLayer && Array.isArray(scene.extensions)
          ? scopeTwinExtensionsForTarget(scene.extensions, "__board__")
          : (scriptsByKey[targetId] ?? [])

  const luaScriptsSerialized = JSON.stringify(
    scripts.map((s) => ({ id: s.id, code: s.code })),
  )

  useEffect(() => {
    if (luaScriptsSerialized === "[]") {
      const clearTimer = setTimeout(() => {
        setLuaSyntaxErrors((prev) => (Object.keys(prev).length === 0 ? prev : {}))
      }, 0)
      return () => {
        clearTimeout(clearTimer)
      }
    }
    let cancelled = false
    const luaTargets = JSON.parse(luaScriptsSerialized) as Array<{ id: string; code: string }>
    const timer = setTimeout(() => {
      void Promise.all(
        luaTargets.map(async (s) => [s.id, await validateLua54SyntaxAsync(s.code)] as const),
      )
        .then((entries) => {
          if (cancelled) return
          setLuaSyntaxErrors(Object.fromEntries(entries))
        })
        .catch(() => {
          // Ignore transient Worker validation rejections; user can re-trigger on next edit.
        })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [luaScriptsSerialized])

  const persistScripts = (updater: (prev: DevScriptEntry[]) => DevScriptEntry[]) => {
    const next = updater(scripts)
    if (isTwin3dMode) {
      if (onUpdateTwinScene) {
        onUpdateTwinScene(
          (prev) => ({
            ...prev,
            extensions: mergeScopedTwinExtensions(prev.extensions, activeTwinNodeId, next),
          }),
          "更新三维脚本",
        )
      }
      return
    }
    if (isOuterWhaleTwin && selectedLayer) {
      const prevTwin = selectedLayer.twinScene ?? { view: "scene" as const, cuboids: [] }
      const nextWidgetCfg = { ...(selectedLayer.widgetConfig as Record<string, unknown> | undefined) }
      delete nextWidgetCfg.tBarScripts
      onUpdateLayer(selectedLayer.id, {
        widgetConfig: nextWidgetCfg as EditableLayer["widgetConfig"],
        twinScene: {
          ...prevTwin,
          extensions: mergeScopedTwinExtensions(prevTwin.extensions, "__wrapper__", next),
        },
      })
      return
    }
    if (selectedLayer?.chart) {
      onUpdateLayer(selectedLayer.id, {
        chart: {
          ...selectedLayer.chart,
          data: { ...selectedLayer.chart.data, tBarScripts: next },
        },
      })
    } else if (selectedLayer) {
      onUpdateLayer(selectedLayer.id, {
        widgetConfig: { ...selectedLayer.widgetConfig, tBarScripts: next } as EditableLayer["widgetConfig"],
      })
    } else {
      if (onUpdateTwinScene) {
        onUpdateTwinScene(
          (prev) => ({
            ...prev,
            extensions: mergeScopedTwinExtensions(prev.extensions, "__board__", next),
          }),
          "更新看板脚本",
        )
      } else {
        setScriptsByKey((prev) => ({ ...prev, [targetId]: next }))
      }
    }
  }

  const resetScriptCustomProps = (scriptId: string) => {
    persistScripts((prev) =>
      prev.map((s) => (s.id === scriptId ? { ...s, settingsJson: "{}" } : s)),
    )
    dispatchLuaExtensionEvent("dt:lua-ext-reload", { announce: false })
  }

  // 监听 OptionRoleMenu「调用代码示例 -> 插入脚本」事件，将代码一键插入到当前二开脚本中
  const persistScriptsRef = useRef(persistScripts)
  const scriptsRef = useRef(scripts)
  const activeScriptIdxRef = useRef(activeScriptIdx)
  const onTabChangeRef = useRef(onTabChange)
  const isChartCodeRef = useRef(isChartCode)
  useEffect(() => {
    persistScriptsRef.current = persistScripts
    scriptsRef.current = scripts
    activeScriptIdxRef.current = activeScriptIdx
    onTabChangeRef.current = onTabChange
    isChartCodeRef.current = isChartCode
  })

  useEffect(() => {
    const onInsertSnippet = (ev: Event) => {
      const detail = (ev as CustomEvent<{ code?: string; label?: string }>).detail
      const snippetCode = detail?.code?.trim()
      if (!snippetCode) return
      const curList = scriptsRef.current
      if (curList.length === 0) {
        const newId = makeLocalId("script")
        const generatedCode = insertLuaSnippetSmart("", snippetCode, "statement", detail?.label)
        persistScriptsRef.current((prev) => [
          ...prev,
          {
            id: newId,
            name: isChartCodeRef.current ? "配置1" : "脚本 1",
            enabled: true,
            hook: "mounted",
            code: generatedCode,
          },
        ])
        setActiveScriptIdx(0)
        onTabChangeRef.current("code")
        setEditingScriptId(newId)
        return
      }
      const idx = Math.max(0, Math.min(activeScriptIdxRef.current, curList.length - 1))
      const target = curList[idx]!
      const nextCode = insertLuaSnippetSmart(
        target.code,
        snippetCode,
        "statement",
        detail?.label,
      )
      persistScriptsRef.current((prev) =>
        prev.map((s) => (s.id === target.id ? { ...s, code: nextCode } : s)),
      )
      onTabChangeRef.current("code")
      setEditingScriptId(target.id)
    }
    window.addEventListener("dt:lua-insert-snippet", onInsertSnippet)
    return () => {
      window.removeEventListener("dt:lua-insert-snippet", onInsertSnippet)
    }
  }, [])

  const updateScriptCustomProp = (scriptId: string, propName: string, nextVal: unknown) => {
    persistScripts((prev) =>
      prev.map((s) => {
        if (s.id !== scriptId) return s
        let parsed: Record<string, unknown> = {}
        if (s.settingsJson) {
          try {
            const raw = JSON.parse(s.settingsJson) as unknown
            if (raw && typeof raw === "object" && !Array.isArray(raw)) {
              parsed = raw as Record<string, unknown>
            }
          } catch {
            // ignore invalid settingsJson
          }
        }
        return {
          ...s,
          settingsJson: JSON.stringify({ ...parsed, [propName]: nextVal }),
        }
      }),
    )
    dispatchLuaExtensionEvent("dt:lua-ext-prop-changed", {
      scriptId,
      name: propName,
      value: nextVal,
    })
  }

  const handleStateAwareUpdateLayer = (id: string, patch: Partial<Omit<EditableLayer, "id">>) => {
    const activeTargetState = isComponentStateScope
      ? (activeComponentStateId !== "default" ? activeComponentStateId : stateMode)
      : stateMode
    if (
      activeTargetState === "default" ||
      !selectedLayer ||
      selectedLayer.id !== id
    ) {
      onUpdateLayer(id, patch)
      return
    }
    const applied = applyStateAwareLayerPatch(selectedLayer, activeTargetState, patch, {
      syncGeometryAcrossStates: isLayerGeometryStateSynced(selectedLayer),
    })
    onUpdateLayer(id, applied)
  }

  const fieldMappings: LayerFieldMapping[] =
    stateResolvedLayer?.widgetConfig?.fieldMappings ??
    selectedLayer?.widgetConfig?.fieldMappings ??
    []

  const updateLayerFieldMappings = (
    updater: (prev: LayerFieldMapping[]) => LayerFieldMapping[],
  ) => {
    if (!selectedLayer) return
    const nextMappings = updater(fieldMappings)
    handleStateAwareUpdateLayer(selectedLayer.id, {
      widgetConfig: {
        ...(stateResolvedLayer?.widgetConfig ?? selectedLayer.widgetConfig),
        fieldMappings: nextMappings,
      },
    })
  }

  const allAvailableSourceFields = useMemo(
    () => collectAllDataSourceFields(effectiveDataSources),
    [effectiveDataSources],
  )

  const selectedLayerName = selectedLayer
    ? selectedLayer.name?.trim() || (isBoard ? "矩形" : "方块")
    : ""
  const selectedAncestors = selectedLayer
    ? collectLayerAncestors(scene.cuboids, selectedLayer.id)
    : []
  const componentStateItems: EditorStateItem[] = isComponentStateScope
    ? getLayerComponentStates(selectedLayer)
    : []
  const twinNodeStateItems: EditorStateItem[] = (() => {
    if (!isTwin3dMode) return states
    const map = new Map<string, EditorStateItem>()
    for (const st of states) {
      map.set(st.id, st)
    }
    const props = activeTwinNode?.props ?? selectedLayer?.nodeExt
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        const match = /^state:([^:]+):label$/.exec(k)
        if (match && typeof v === "string" && v.trim()) {
          const sid = match[1]!
          if (!map.has(sid)) {
            map.set(sid, { id: sid, name: v.trim(), builtin: sid === "default" })
          }
        }
      }
      if (Array.isArray(props.states)) {
        for (const rawSt of props.states as Array<Record<string, unknown>>) {
          const sid = typeof rawSt?.stateId === "string" ? rawSt.stateId.trim() : ""
          const sname = typeof rawSt?.label === "string" ? rawSt.label.trim() : sid
          if (sid && !map.has(sid)) {
            map.set(sid, { id: sid, name: sname || sid, builtin: sid === "default" })
          }
        }
      }
    }
    return Array.from(map.values())
  })()
  const allBoardDataConditionFields = (
    (projectSettings as Record<string, unknown> | undefined)?.boardDataConditionFields ?? {}
  ) as Record<string, string>
  const currentBoardDataConditionField = allBoardDataConditionFields[currentBoardKey] ?? ""
  const updateBoardDataConditionField = (nextValue: string) => {
    if (!onUpdateProjectSettings) return
    onUpdateProjectSettings({
      boardDataConditionFields: {
        ...allBoardDataConditionFields,
        [currentBoardKey]: nextValue,
      },
    } as Partial<ProjectSettings>)
  }

  const effectiveStates = isComponentStateScope ? componentStateItems : twinNodeStateItems
  const effectiveStateMode = isComponentStateScope ? activeComponentStateId : stateMode
  const effectiveStateConfigs: Record<string, StateConfigEntry> = isComponentStateScope
    ? getLayerStateConfigs(selectedLayer)
    : boardStateConfigs
  const conditionFieldOptions = collectConditionFieldOptions({
    layer: selectedLayer,
    dataSources: effectiveDataSources,
    boardConditionFields: currentBoardDataConditionField
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
  })
  const totalCount = scene.cuboids.length
  const visibleCount = scene.cuboids.filter((layer) => !layer.hidden).length
  const kitMetadata = selectedLayer?.chart
    ? getChartKitInfo(
        selectedLayer.chart.kind,
        selectedLayer.kit?.widgetType && !selectedLayer.chart.data.kitType
          ? { ...selectedLayer.chart.data, kitType: selectedLayer.kit.widgetType }
          : selectedLayer.chart.data,
        selectedLayer.name ?? "",
      )
    : selectedLayer?.kit
      ? (() => {
          const meta = kitComponentMeta(selectedLayer.kit.widgetType)
          return {
            title: meta.name,
            version: meta.version || null,
            manual: meta.manualUrl || null,
          }
        })()
      : null
  const isActivePanoramaFolder = Boolean(
    activeTwinNode &&
      activeTwinNode.kind === "transformGroup" &&
      (activeTwinNode.props?.folderRole === "panorama" ||
        activeTwinNode.id === "group-panorama" ||
        activeTwinNode.name === "全景层"),
  )
  const elementUidJson = (() => {
    if (isTwin3dMode && activeTwinNode?.kind === "panorama") {
      const outerTwinId =
        boardId && boardId.includes("::") ? boardId.split("::").pop() : boardId
      const parts = [
        ...(outerTwinId ? [outerTwinId] : []),
        ...(activeTwinNode.parentId ? [activeTwinNode.parentId] : []),
        activeTwinNode.id,
      ]
      return JSON.stringify(parts)
    }
    if (isTwin3dMode && isActivePanoramaFolder && activeTwinNode) {
      const outerTwinId =
        boardId && boardId.includes("::") ? boardId.split("::").pop() : boardId
      const parts = [
        ...(outerTwinId ? [outerTwinId] : []),
        activeTwinNode.id,
      ]
      return JSON.stringify(parts)
    }
    if (isTwin3dMode && activeTwinNode && isMap3dAnyNode(activeTwinNode)) {
      return JSON.stringify(collectMap3dElementUids(activeTwinNode.id, scene.nodes ?? []))
    }
    if (
      isTwin3dMode &&
      !activeTwinNode &&
      (selectedTwinTarget?.kind === "scene" || selectedTwinTarget?.kind === "sky")
    ) {
      const boardSegments =
        boardId && boardId.includes("::")
          ? boardId.split("::").filter(Boolean)
          : boardId
            ? [boardId]
            : []
      if (boardSegments.length > 0) {
        return JSON.stringify([...boardSegments, selectedTwinTarget.kind])
      }
    }
    if (isBoard && !isTwin3dMode && selectedLayer && boardId) {
      return `[${JSON.stringify(boardId)}, ${JSON.stringify(selectedLayer.id)}]`
    }
    return JSON.stringify([activeTwinNodeId ?? targetId])
  })()

  function commitDerivedKitLayer(nextLayer: EditableLayer) {
    onUpdateLayer(nextLayer.id, {
      kit: nextLayer.kit,
      color: nextLayer.color,
      opacity: nextLayer.opacity,
      rotation: nextLayer.rotation,
      borderRadius: nextLayer.borderRadius,
      borderWidth: nextLayer.borderWidth,
      borderColor: nextLayer.borderColor ?? null,
      panelBackground: nextLayer.panelBackground ?? null,
      fontSize: nextLayer.fontSize,
      widgetConfig: nextLayer.widgetConfig,
      interactions: nextLayer.interactions,
      chart: nextLayer.chart,
      control: nextLayer.control,
      media: nextLayer.media,
    })
  }

  function commitComponentStatesPatch(
    layer: EditableLayer,
    payload: StateManagerCommitPayload,
  ) {
    const patch = buildLayerComponentStatesCommitPatch(layer, payload)
    if (layer.kit && patch.kit) {
      const targetUid = payload.activeStateId === "default" ? "" : payload.activeStateId
      const resolvedKit = resolveKitStateLayer(
        { ...layer, ...patch },
        targetUid,
      )
      commitDerivedKitLayer(resolvedKit)
      return
    }
    onUpdateLayer(layer.id, patch)
  }

  function handleSelectState(nextId: string) {
    if (isComponentStateScope && selectedLayer) {
      commitComponentStatesPatch(selectedLayer, {
        states: componentStateItems,
        activeStateId: nextId,
        stateConfigs: getLayerStateConfigs(selectedLayer),
        copiedFromByNewId: new Map(),
      })
      return
    }
    onStateModeChange(nextId)
  }

  function handleCommitStatesModal(payload: StateManagerCommitPayload) {
    const copiedObj = Object.fromEntries(payload.copiedFromByNewId.entries())
    if (isComponentStateScope && selectedLayer) {
      commitComponentStatesPatch(selectedLayer, payload)
      if (boardId) {
        onSyncStatesToServer?.({
          scope: "component",
          boardId,
          layerId: selectedLayer.id,
          states: payload.states,
          activeStateId: payload.activeStateId,
          stateConfigs: payload.stateConfigs,
          copiedFromByNewId: copiedObj,
        })
      }
      return
    }

    // Board / Twin 3D state commit
    updateStates(payload.states)
    let nextAllBoardOverrides: Record<string, unknown> | undefined
    let cleanedBoardConfigs: Record<string, StateConfigEntry> = {}
    if (onUpdateProjectSettings) {
      const validIds = new Set(payload.states.map((s) => s.id))
      const nextBoardOverrides: BoardStateOverridesMap = {}
      for (const st of payload.states) {
        if (st.id === "default") continue
        const copySrc = payload.copiedFromByNewId.get(st.id)
        if (copySrc && copySrc !== "default" && currentBoardStateOverrides[copySrc]) {
          nextBoardOverrides[st.id] = structuredClone(currentBoardStateOverrides[copySrc])
        } else if (currentBoardStateOverrides[st.id]) {
          nextBoardOverrides[st.id] = currentBoardStateOverrides[st.id]!
        }
      }
      const cleanedConfigs: Record<string, StateConfigEntry> = {}
      for (const [sid, cfg] of Object.entries(payload.stateConfigs)) {
        if (validIds.has(sid) && cfg) cleanedConfigs[sid] = cfg
      }
      cleanedBoardConfigs = cleanedConfigs
      nextAllBoardOverrides = {
        ...allBoardStateOverrides,
        [currentBoardKey]: nextBoardOverrides,
      }
      onUpdateProjectSettings({
        stateConfigs: cleanedConfigs,
        boardStateOverrides: nextAllBoardOverrides,
      } as Partial<ProjectSettings>)
    }
    if (boardId) {
      onSyncStatesToServer?.({
        scope: "board",
        boardId,
        states: payload.states,
        activeStateId: payload.activeStateId,
        stateConfigs: cleanedBoardConfigs,
        boardStateOverrides: nextAllBoardOverrides,
        copiedFromByNewId: copiedObj,
      })
    }
    if (isTwin3dMode && (activeTwinNode || selectedLayer)) {
      const syncLabels = (rec: Record<string, unknown> | undefined) => {
        const out: Record<string, unknown> = {}
        const validIds = new Set(payload.states.map((s) => s.id))
        if (rec) {
          for (const [k, v] of Object.entries(rec)) {
            const match = /^state:([^:]+):/.exec(k)
            if (match && !validIds.has(match[1]!)) continue
            out[k] = v
          }
        }
        for (const st of payload.states) {
          if (st.id !== "default") out[`state:${st.id}:label`] = st.name
        }
        return out
      }
      if (selectedLayer) {
        onUpdateLayer(selectedLayer.id, { nodeExt: syncLabels(selectedLayer.nodeExt) })
      }
      if (activeTwinNode && onUpdateTwinScene) {
        onUpdateTwinScene(
          (prev) => ({
            ...prev,
            nodes: (prev.nodes ?? []).map((n) =>
              n.id === activeTwinNode.id ? { ...n, props: syncLabels(n.props) } : n,
            ),
          }),
          "更新三维节点状态",
        )
      }
    }
    if (payload.activeStateId) {
      onStateModeChange(payload.activeStateId)
    }
  }

  function handleDuplicateState(item: EditorStateItem) {
    const copyId = makeLocalId("state")
    const copyName = nextCopiedStateName(effectiveStates, item.name)
    const nextStates: EditorStateItem[] = [
      ...effectiveStates,
      { id: copyId, name: copyName, builtin: false },
    ]
    const nextConfigs: Record<string, StateConfigEntry> = { ...effectiveStateConfigs }
    if (effectiveStateConfigs[item.id]) {
      nextConfigs[copyId] = { ...effectiveStateConfigs[item.id] }
    }
    const copiedMap = new Map<string, string>([[copyId, item.id]])
    handleCommitStatesModal({
      states: nextStates,
      activeStateId: copyId,
      stateConfigs: nextConfigs,
      copiedFromByNewId: copiedMap,
    })
  }

  function handleDeleteState(id: string) {
    if (id === "default") return
    const nextStates = effectiveStates.filter((item) => item.id !== id || item.builtin)
    const nextConfigs: Record<string, StateConfigEntry> = { ...effectiveStateConfigs }
    delete nextConfigs[id]
    const nextActiveId =
      effectiveStateMode === id ? (nextStates[0]?.id ?? "default") : effectiveStateMode
    handleCommitStatesModal({
      states: nextStates,
      activeStateId: nextActiveId,
      stateConfigs: nextConfigs,
      copiedFromByNewId: new Map(),
    })
  }

  function handleToggleGeometryStateSync() {
    if (!isComponentStateScope || !selectedLayer) return
    const nextLocked = !isLayerGeometryStateSynced(selectedLayer)
    onUpdateLayer(
      selectedLayer.id,
      buildLayerSectionLockPatch(selectedLayer, "size-position", nextLocked),
    )
  }

  function handleResetSectionInState(sectionTitle: string) {
    if (effectiveStateMode === "default") return
    if (!selectedLayer && !isTwin3dMode && onUpdateProjectSettings) {
      const curOv = currentBoardStateOverrides[stateMode]
      if (!curOv) return
      const nextOv = { ...curOv }
      if (sectionTitle === "基本设置") {
        for (const k of [
          "widthPx",
          "heightPx",
          "displayMode",
          "fillColor",
          "layoutMode",
          "fluidDirection",
          "fluidGapMode",
          "fluidGapPx",
          "fluidAlignX",
          "fluidAlignY",
          "fluidPadding",
        ] as const) {
          delete nextOv[k]
        }
      } else if (sectionTitle === "背景设置") {
        for (const k of [
          "background",
          "backgroundEnabled",
          "backgroundMediaName",
          "backgroundMediaUrl",
          "backgroundFillMode",
          "backgroundNinePatchEnabled",
          "backgroundNinePatch",
          "backgroundBlurPx",
          "backgroundAudioName",
          "backgroundAudioVolume",
        ] as const) {
          delete nextOv[k]
        }
      } else {
        for (const k of Object.keys(nextOv) as Array<keyof typeof nextOv>) {
          delete nextOv[k]
        }
      }
      onUpdateProjectSettings({
        boardStateOverrides: {
          ...allBoardStateOverrides,
          [currentBoardKey]: {
            ...currentBoardStateOverrides,
            [stateMode]: nextOv,
          },
        },
      } as Partial<ProjectSettings>)
      return
    }

    if (isComponentStateScope && selectedLayer) {
      let patch: Partial<Omit<EditableLayer, "id">> | null = null
      if (sectionTitle === "大小&位置") {
        patch = clearLayerStateOverrideKeys(selectedLayer, effectiveStateMode, {
          topLevel: ["center", "size", "rotation"],
        })
      } else if (sectionTitle === "边框设置") {
        patch = clearLayerStateOverrideKeys(selectedLayer, effectiveStateMode, {
          topLevel: ["borderColor", "borderWidth", "borderRadius"],
          widgetConfig: ["showBorder"],
        })
      } else if (sectionTitle === "背景设置") {
        patch = clearLayerStateOverrideKeys(selectedLayer, effectiveStateMode, {
          topLevel: ["panelBackground"],
          widgetConfig: ["showBackground", "backgroundFillMode", "backdropBlurPx"],
        })
      } else if (sectionTitle === "字体设置") {
        patch = clearLayerStateOverrideKeys(selectedLayer, effectiveStateMode, {
          topLevel: ["fontSize", "color"],
          widgetConfig: [
            "fontFamily",
            "fontSize",
            "fontSpacing",
            "fontIndent",
            "italic",
            "textAlign",
            "vAlign",
            "glowColor",
            "glowBlur",
            "glowOffsetX",
            "glowOffsetY",
            "shadowColor",
            "shadowBlur",
            "shadowOffsetX",
            "shadowOffsetY",
          ],
        })
      } else if (sectionTitle === "基本设置") {
        patch = clearLayerStateOverrideKeys(selectedLayer, effectiveStateMode, {
          topLevel: ["opacity", "color"],
          widgetConfig: ["content", "title", "subtitle", "value", "unit", "trend", "mouseThrough", "textOverflow"],
        })
      } else {
        const container = selectedLayer.chart
          ? (selectedLayer.chart.data as Record<string, unknown>)
          : ((selectedLayer.widgetConfig ?? {}) as Record<string, unknown>)
        const rawOv = (container.stateOverrides as Record<string, Record<string, unknown>> | undefined)?.[
          effectiveStateMode
        ]
        if (rawOv) {
          patch = clearLayerStateOverrideKeys(selectedLayer, effectiveStateMode, {
            topLevel: Object.keys(rawOv).filter(
              (k) => !["chart", "widgetConfig", "control", "media"].includes(k),
            ),
            chart:
              rawOv.chart && typeof rawOv.chart === "object"
                ? Object.keys(rawOv.chart as Record<string, unknown>)
                : undefined,
            widgetConfig:
              rawOv.widgetConfig && typeof rawOv.widgetConfig === "object"
                ? Object.keys(rawOv.widgetConfig as Record<string, unknown>)
                : undefined,
            control:
              rawOv.control && typeof rawOv.control === "object"
                ? Object.keys(rawOv.control as Record<string, unknown>)
                : undefined,
            media:
              rawOv.media && typeof rawOv.media === "object"
                ? Object.keys(rawOv.media as Record<string, unknown>)
                : undefined,
          })
        }
      }
      if (patch) {
        onUpdateLayer(selectedLayer.id, patch)
      }
    }
  }

  function openNewInteractionPopover(overrides?: Partial<InteractionDraft>) {
    setEditingRuleId(null)
    setInteractionError("")
    if (isTwin3dMode) {
      const defaultTrigger =
        selectedTwinTarget?.kind === "camera"
          ? "cameraFocusNearVertical"
          : activeTwinNode?.kind === "marker"
            ? "markerClick"
            : "objectClick"
      setInteractDraft(
        createEmptyInteractionDraft({
          trigger: defaultTrigger,
          ...(defaultTrigger === "cameraFocusNearVertical" ? { triggerThreshold: 10 } : {}),
          action: "switch-state",
          target: activeTwinNodeId ?? "__self__",
          targetStateId: effectiveStates[0]?.id ?? "default",
          ...overrides,
        }),
      )
      setInteractPopoverOpen(true)
      return
    }
    const isStandaloneText = Boolean(
      interactionLayer && interactionLayer.category === "text" && !interactionLayer.kit,
    )
    const field = isStandaloneText
      ? interactionTextFields(interactionLayer ?? undefined)[0]
      : undefined
    setInteractDraft(createEmptyInteractionDraft(interactionLayer ? {
      trigger: "click",
      chartClickObject: interactionLayer.chart ? "element" : undefined,
      allItems: interactionLayer.chart ? "all" : "",
      action: field ? "update-setting" : "switch-state",
      target: "__self__",
      settingField: field?.value,
      ...overrides,
    } : overrides))
    setInteractPopoverOpen(true)
  }

  function openEditInteractionPopover(rule: InteractionRule) {
    setEditingRuleId(rule.id)
    setInteractionError("")
    const rawTrigger = (rule as InteractionRule & { event?: string }).event ?? rule.trigger
    const normalizedTrigger =
      rawTrigger === "appear"
        ? "componentEnter"
        : rawTrigger === "disappear"
          ? "componentLeave"
          : rawTrigger === "custom"
            ? "custom-event"
            : rawTrigger
    setInteractDraft(
      createEmptyInteractionDraft({
        name: rule.name ?? "",
        trigger: normalizedTrigger,
        triggerThreshold: rule.triggerThreshold,
        dataConditionId: rule.dataConditionId ?? "",
        eventName: rule.eventName ?? "",
        action: rule.action,
        target: rule.target,
        targetStateId: rule.targetStateId ?? "",
        settingField: rule.settingField,
        order: rule.order ?? "parallel",
        delayMs: rule.delayMs ?? 0,
        actionPayload: rule.actionPayload ?? "",
        openMode: rule.openMode ?? "blank",
        chartClickObject: rule.chartClickObject ?? "element",
        allItems: rule.allItems ?? "",
        cancelTrigger: rule.cancelTrigger === true,
        excludeTransparent: rule.excludeTransparent === true,
        audioNodeName: rule.audioNodeName ?? "",
      })
    )
    setInteractPopoverOpen(true)
  }

  function handleSaveInteractionDraft() {
    const resolvedTarget = resolveInteractionTarget(objectTargets, interactDraft)
    if (resolvedTarget === undefined) {
      setInteractionError("请选择有效的组件或三维物体。")
      return
    }
    if (interactDraft.action === "switch-camera" || interactDraft.action === "camera-preset-flyto") {
      const { cameraId, presetId } = parseCameraActionTarget(interactDraft)
      const cameras = [...(scene.cameras ?? []), ...scene.cuboids.flatMap(l => l.twinScene?.cameras ?? [])]
      const camera = cameras.find(c => c.id === cameraId)
      if (!camera || (presetId && !camera.presets?.some(p => p.id === presetId))) {
        setInteractionError("请重新选择有效的相机和预设视角。")
        return
      }
    }
    if (isTwin3dMode) {
      if (
        (interactDraft.trigger === "frustumEnter" || interactDraft.trigger === "frustumExit") &&
        !isFrustumTriggerAllowedForNode(activeTwinNode)
      ) {
        setInteractionError("当前节点不支持进入/离开相机可视范围检测。")
        return
      }
      if (
        (interactDraft.action === "select-marker" ||
          interactDraft.action === "deselect-marker" ||
          interactDraft.action === "switch-marker-view") &&
        !interactDraft.actionPayload.trim() &&
        (!interactDraft.target ||
          interactDraft.target === "__board__" ||
          interactDraft.target === "__self__")
      ) {
        setInteractionError("请选择或输入标记点 ID。")
        return
      }
    }
    if (interactionLayer && interactionLayer.category === "text" && !interactionLayer.kit) {
      const { action, trigger, target, settingField, actionPayload } = interactDraft
      const targetLayer = target === "__self__" ? interactionLayer : scene.cuboids.find((item) => item.id === target)
      let error = ""
      if (action === "update-setting" && !interactionTextFields(targetLayer).some((field) => field.value === settingField)) {
        error = "请选择目标文本组件和要修改的字段。"
      } else if (action === "navigate-board" && !boards?.some((board) => board.id === target)) {
        error = "请选择目标看板。"
      } else if (action === "open-url" && (!interactionUrl(actionPayload))) {
        error = "打开链接需要填写完整的 HTTP 或 HTTPS 地址。"
      } else if (!trigger || !action) {
        error = "请选择触发事件和动作。"
      }
      if (error) {
        setInteractionError(error)
        return
      }
    } else if (interactionLayer?.media && isMediaInteractionAction(interactDraft.action)) {
      if (interactDraft.action === "gotoMedia" && !(Number(interactDraft.actionPayload) >= 0)) {
        setInteractionError("跳转项/页需填写非负整数（从 0 开始）。")
        return
      }
    } else if (interactDraft.action === "open-url" && interactDraft.actionPayload && !interactionUrl(interactDraft.actionPayload)) {
      setInteractionError("打开链接需要填写完整的 HTTP 或 HTTPS 地址。")
      return
    }
    const trimmedName = interactDraft.name.trim()
    const isChartClickComponent =
      Boolean(interactionLayer?.chart) &&
      interactDraft.trigger === "click" &&
      interactDraft.chartClickObject === "component"
    const isClickKind =
      interactDraft.trigger === "element-click" ||
      (interactDraft.trigger === "click" && !isChartClickComponent)
    const ruleData: Omit<InteractionRule, "id" | "enabled"> = {
      name: trimmedName || undefined,
      trigger: interactDraft.trigger,
      ...(interactDraft.trigger === "cameraFocusNearVertical" ||
      interactDraft.trigger === "cameraFocusFarVertical"
        ? {
            triggerThreshold: Math.max(0, Number(interactDraft.triggerThreshold ?? 10) || 0),
          }
        : {}),
      dataConditionId:
        interactDraft.trigger === "data-condition"
          ? interactDraft.dataConditionId || undefined
          : undefined,
      eventName:
        interactDraft.trigger === "custom-event" ||
        interactDraft.trigger === "custom" ||
        interactDraft.action === "emit-event" ||
        interactDraft.action === "trigger-dev-event"
          ? interactDraft.eventName.trim() || undefined
          : undefined,
      action: interactDraft.action,
      target: resolvedTarget,
      targetStateId:
        interactDraft.action === "switch-state"
          ? interactDraft.targetStateId || effectiveStates[0]?.id || "default"
          : undefined,
      settingField: interactDraft.action === "update-setting" ? interactDraft.settingField : undefined,
      order: interactDraft.order,
      delayMs: Math.max(0, Math.round(interactDraft.delayMs ?? 0)),
      actionPayload: interactDraft.actionPayload || undefined,
      openMode:
        interactDraft.action === "open-url" ? interactDraft.openMode : undefined,
      chartClickObject:
        Boolean(interactionLayer?.chart) && interactDraft.trigger === "click"
          ? (interactDraft.chartClickObject ?? "element")
          : undefined,
      allItems:
        isClickKind && interactDraft.allItems
          ? interactDraft.allItems
          : undefined,
      cancelTrigger:
        isClickKind ? interactDraft.cancelTrigger === true : undefined,
      excludeTransparent:
        interactionLayer?.media?.kind === "image" && interactDraft.trigger === "click"
          ? interactDraft.excludeTransparent === true
          : undefined,
      audioNodeName:
        interactionLayer?.media?.kind === "audio" && interactDraft.trigger === "audioNodeReached"
          ? interactDraft.audioNodeName?.trim() || interactionLayer.media.audioNodes?.[0]?.name || undefined
          : undefined,
    }

    const autoCameraId =
      isTwin3dMode &&
      (ruleData.trigger === "cameraFocusNearVertical" ||
        ruleData.trigger === "cameraFocusFarVertical")
        ? selectedTwinTarget?.kind === "camera"
          ? selectedTwinTarget.id
          : activeTwinNodeId
        : undefined
    const autoCameraUpdater = autoCameraId
      ? (
          cam: NonNullable<TwinSceneDocument["cameras"]>[number],
        ): NonNullable<TwinSceneDocument["cameras"]>[number] =>
          cam.id === autoCameraId ? { ...cam, cameraDistanceCheck: true } : cam
      : undefined

    const autoNodeUpdater =
      isTwin3dMode && activeTwinNode
        ? (ruleData.trigger === "distanceNear" || ruleData.trigger === "distanceFar") &&
          activeTwinNode.distanceCheck?.enabled !== true
          ? (node: TwinSceneNode): TwinSceneNode => ({
              ...node,
              distanceCheck: {
                enabled: true,
                nearM: node.distanceCheck?.nearM ?? 10,
                farM: node.distanceCheck?.farM ?? 50,
                cameraId: node.distanceCheck?.cameraId || "__main__",
              },
            })
          : (ruleData.trigger === "frustumEnter" || ruleData.trigger === "frustumExit") &&
              isFrustumTriggerAllowedForNode(activeTwinNode)
            ? (node: TwinSceneNode): TwinSceneNode => ({
                ...node,
                frustumCheck: true,
                props: {
                  ...node.props,
                  "camera-frustum-check": true,
                  "frustum-trigger-timing": ruleData.trigger === "frustumExit" ? "exit" : "enter",
                },
              })
            : undefined
        : undefined

    if (editingRuleId) {
      updateRules(
        (previous) => previous.map((rule) => rule.id === editingRuleId ? { ...rule, ...ruleData } : rule),
        autoNodeUpdater,
        autoCameraUpdater,
      )
    } else {
      const nextRule: InteractionRule = {
        id: makeLocalId("rule"),
        enabled: true,
        ...ruleData,
      }
      updateRules((previous) => [...previous, nextRule], autoNodeUpdater, autoCameraUpdater)
    }
    setInteractPopoverOpen(false)
    setEditingRuleId(null)
  }

  function handleUpdateRule(ruleId: string, patch: Partial<InteractionRule>) {
    updateRules((previous) => previous.map((rule) => rule.id === ruleId ? { ...rule, ...patch } : rule))
  }

  function handleDuplicateRule(rule: InteractionRule) {
    const copy: InteractionRule = {
      ...rule,
      id: makeLocalId("rule"),
      name: `${rule.name?.trim() || "默认名称"} 副本`,
    }
    updateRules((previous) => [...previous, copy])
  }

  function handleRemoveRule(ruleId: string) {
    updateRules((previous) => previous.filter((rule) => rule.id !== ruleId))
  }

  function handleReorderRule(ruleId: string, direction: "up" | "down") {
    updateRules((previous) => {
      const idx = previous.findIndex((r) => r.id === ruleId)
      if (idx < 0) return previous
      const nextIdx = direction === "up" ? idx - 1 : idx + 1
      if (nextIdx < 0 || nextIdx >= previous.length) return previous
      const copy = [...previous]
      const [moved] = copy.splice(idx, 1)
      copy.splice(nextIdx, 0, moved!)
      return copy
    })
  }

  function handleToggleRuleOrder(ruleId: string) {
    updateRules((previous) =>
      previous.map((rule) =>
        rule.id === ruleId
          ? { ...rule, order: rule.order === "sequential" ? "parallel" : "sequential" }
          : rule
      )
    )
  }

  function updateRules(
    update: (previous: InteractionRule[]) => InteractionRule[],
    autoNodeUpdater?: (node: TwinSceneNode) => TwinSceneNode,
    autoCameraUpdater?: (
      cam: NonNullable<TwinSceneDocument["cameras"]>[number],
    ) => NonNullable<TwinSceneDocument["cameras"]>[number],
  ) {
    if (disabled || interactionLocked || selectedLayer?.locked) return
    const nextRules = update(rules)
    if (isTwin3dMode) {
      if (onUpdateTwinScene) {
        onUpdateTwinScene(
          (prev) => ({
            ...prev,
            ...(autoNodeUpdater && activeTwinNodeId
              ? {
                  nodes: (prev.nodes ?? []).map((n) =>
                    n.id === activeTwinNodeId ? autoNodeUpdater(n) : n,
                  ),
                }
              : {}),
            ...(autoCameraUpdater
              ? {
                  cameras: (prev.cameras ?? []).map((c) => autoCameraUpdater(c)),
                }
              : {}),
            interactions: mergeScopedTwinRules(prev.interactions, activeTwinNodeId, nextRules),
          }),
          "更新三维交互",
        )
      }
      window.dispatchEvent(
        new CustomEvent("dt:interactions-updated", {
          detail: { targetId, interactions: nextRules },
        }),
      )
      return
    }
    if (interactionLayer) {
      if (interactionLayer.kit?.interactionsByState) {
        const activeKey = interactionLayer.kit.activeStateId ?? ""
        onUpdateLayer(interactionLayer.id, {
          interactions: nextRules,
          kit: {
            ...interactionLayer.kit,
            interactionsByState: {
              ...interactionLayer.kit.interactionsByState,
              [activeKey]: nextRules,
            },
          },
        })
      } else {
        onUpdateLayer(interactionLayer.id, { interactions: nextRules })
      }
      if (boardId) {
        onSyncInteractionsToServer?.({
          scope: "component",
          boardId,
          layerId: interactionLayer.id,
          interactions: nextRules,
        })
      }
    } else if (onBoardInteractionsChange) {
      onBoardInteractionsChange(nextRules)
      if (boardId) {
        onSyncInteractionsToServer?.({
          scope: "board",
          boardId,
          interactions: nextRules,
        })
      }
    } else {
      setRulesByKey((previous) => ({ ...previous, [ruleKey]: nextRules }))
    }
    window.dispatchEvent(
      new CustomEvent("dt:interactions-updated", {
        detail: { targetId, interactions: nextRules },
      })
    )
  }

  function handleTestRule(rule: InteractionRule) {
    if (interactionLayer) {
      onPreviewInteraction?.(interactionLayer.id, rule)
    } else if (rule.action === "switch-state" && rule.targetStateId) {
      onStateModeChange(rule.targetStateId)
    } else if (rule.action === "refresh-data") {
      onRefreshData?.()
    }
  }

  function handleAddCondition(
    input: Omit<InteractionDataCondition, "id">
  ): InteractionDataCondition {
    const created: InteractionDataCondition = {
      id: makeLocalId("cond"),
      ...input,
    }
    setDataConditions((prev) => [...prev, created])
    return created
  }

  function handleAddScript(
    initialCode?: string,
    initialName?: string,
  ) {
    let chartIndex = scripts.length + 1
    while (scripts.some((script) => script.name === `配置${chartIndex}`)) chartIndex += 1
    const defaultCode = isChartCode ? "" : DEFAULT_LUA54_EXTENSION_TEMPLATE
    const nextScript: DevScriptEntry = {
      id: makeLocalId("script"),
      name: initialName ?? (isChartCode ? `配置${chartIndex}` : `脚本 ${scripts.length + 1}`),
      hook: "mounted",
      enabled: true,
      code: initialCode ?? defaultCode,
    }
    persistScripts((prev) => [...prev, nextScript])
    setActiveScriptIdx(scripts.length)
    setCodeOpen(true)
  }

  function handleCreateScriptFile(script: DevScriptEntry) {
    const existingPaths = new Set(
      scripts.map((s) => s.fileName?.trim()).filter((p): p is string => Boolean(p)),
    )
    let fileIndex = scripts.length + 1
    while (existingPaths.has(`code/script_${fileIndex}.lua`)) {
      fileIndex += 1
    }
    const relativePath = `code/script_${fileIndex}.lua`
    const content = script.code.trim() ? script.code : DEFAULT_LUA54_EXTENSION_TEMPLATE
    persistScripts((prev) =>
      prev.map((s) => {
        if (s.id !== script.id) return s
        return {
          ...s,
          fileName: relativePath,
          code: content,
        }
      }),
    )
    if (projectId) {
      if (onSeedBehaviorFile) {
        onSeedBehaviorFile(relativePath, content)
      } else {
        void behaviorFilesApi.upsert(projectId, relativePath, { content }).catch(() => {})
      }
    }
    setEditingScriptId(script.id)
  }

  function handleCopyChartScript() {
    const active = scripts[Math.min(activeScriptIdx, scripts.length - 1)]
    if (!active) return
    const usedNames = new Set(scripts.map((script) => script.name))
    let index = scripts.length + 1
    while (usedNames.has(`配置${index}`)) index += 1
    const copy = { ...active, id: makeLocalId("script"), name: `配置${index}` }
    persistScripts((prev) => [...prev, copy])
    setActiveScriptIdx(scripts.length)
  }

  function handleRemoveScript(scriptId: string) {
    const removedIndex = scripts.findIndex((script) => script.id === scriptId)
    if (removedIndex < 0) return
    persistScripts((prev) => {
      const remaining = prev.filter((script) => script.id !== scriptId)
      return isChartCode && remaining.every((script) => /^配置\d+$/.test(script.name))
        ? remaining.map((script, index) => ({ ...script, name: `配置${index + 1}` }))
        : remaining
    })
    setActiveScriptIdx((current) => Math.max(0, current > removedIndex ? current - 1 : Math.min(current, scripts.length - 2)))
  }

  function handleQuickAction(
    action: PropertyQuickAction,
    field: string
  ) {
    if (action === "conditional") {
      onTabChange("interaction")
      openNewInteractionPopover({
        trigger: "data-condition",
        name: `${field} 条件样式`,
      })
      return
    }
    if (action === "propDataSource") {
      onTabChange("data")
      onOpenDataSourceModal?.("add")
      return
    }
    if (action === "dataField") {
      onTabChange("data")
      return
    }
    if (action === "snippet") {
      onTabChange("code")
      if (selectedLayer?.media) {
        const [first] = mediaCodeSnippets(selectedLayer.id, selectedLayer.media.kind)
        handleAddScript(
          `-- ${first.title}\n${first.code}`,
          `${first.title} 示例`
        )
        return
      }
      const rootField = field.split(".")[0]
      handleAddScript(
        `-- 修改属性: ${field}\nlocal opt = self.element:get_option()\nself.element:set_option({ ${rootField} = opt and opt.${rootField} or nil })`,
        `${field} 示例`
      )
      return
    }
    onTabChange("code")
    handleAddScript(
      `-- 属性更新: ${field}\nself.element:set_option(${JSON.stringify(field)}, nil)`,
      `${field} 示例`
    )
  }

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur))
      }, 1400)
    } catch {
      setCopiedId(null)
    }
  }

  const asideRef = useRef<HTMLElement | null>(null)
  const parsedElementUids: string[] = (() => {
    try {
      const parsed = JSON.parse(elementUidJson)
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((item) => String(item))
      }
    } catch {
      // fallback
    }
    return [activeTwinNodeId ?? targetId]
  })()

  const roleEntityId =
    isTwin3dMode && activeTwinNode
      ? activeTwinNode.id
      : selectedLayer
        ? selectedLayer.id
        : (boardId ?? "board")

  const roleEntityName =
    isTwin3dMode && activeTwinNode
      ? (activeTwinNode.name?.trim() || activeTwinNode.id)
      : selectedLayer
        ? selectedLayerName
        : boardName

  const activeOptionRoleMeta: OptionRoleMetaMap =
    isTwin3dMode && activeTwinNode
      ? ((activeTwinNode.props?.optionRoleMeta as OptionRoleMetaMap | undefined) ?? {})
      : selectedLayer
        ? (selectedLayer.widgetConfig?.optionRoleMeta ?? {})
        : (settings.optionRoleMeta ?? {})

  function syncBoardDiyDataSources(nextSettings: BoardSettings, nextBackground: string | null | undefined) {
    const diyMap = nextSettings.optionRoleMeta?.diyConnections
    if (!diyMap || Object.keys(diyMap).length === 0) return
    const boardValuesByKey: Record<string, { val: unknown; fields?: readonly string[] }> = {
      size: { val: [nextSettings.widthPx, nextSettings.heightPx], fields: ["width", "height"] },
      "full-screen-mode": { val: nextSettings.displayMode },
      "fill-color": { val: nextSettings.fillColor ?? "#000000" },
      "layout-type": { val: nextSettings.layoutMode },
      "carousel-animation": { val: nextSettings.carouselAnimation ?? "none" },
      "carousel-duration": { val: nextSettings.carouselDurationSec ?? 1 },
      "carousel-interval": { val: nextSettings.carouselIntervalSec },
      "background-color": { val: nextBackground ?? DEFAULT_BOARD_BACKGROUND },
      "background-image": { val: nextSettings.backgroundMediaUrl ?? "" },
      "background-fill-type": { val: nextSettings.backgroundFillMode ?? "tile" },
      "use-nine-patch": { val: Boolean(nextSettings.backgroundNinePatchEnabled) },
      "nine-patch": {
        val: nextSettings.backgroundNinePatch ?? [10, 10, 10, 10],
        fields: ["top", "right", "bottom", "left"],
      },
      "background-blur": { val: nextSettings.backgroundBlurPx ?? 0 },
      "background-music": { val: nextSettings.backgroundAudioName ?? "" },
      "background-music-volume": { val: nextSettings.backgroundAudioVolume ?? 80 },
      cover: { val: nextSettings.coverDataUrl ?? "" },
    }
    let changed = false
    const nextSources = effectiveDataSources.map((ds) => {
      const matchedPair = Object.entries(diyMap).find(([, entry]) => entry.dataSourceId === ds.id)
      if (!matchedPair) return ds
      const [optKey, matchedEntry] = matchedPair
      const mapped = boardValuesByKey[optKey]
      if (!mapped) return ds
      const fresh = buildPropertyDataSourceDef({
        dataSourceId: matchedEntry.dataSourceId,
        ownerName: boardName,
        label: matchedEntry.label,
        currentValue: mapped.val,
        vectorFieldNames: mapped.fields,
      })
      if (fresh.sampleJson === ds.sampleJson) return ds
      changed = true
      return { ...ds, sampleJson: fresh.sampleJson, tables: fresh.tables }
    })
    if (changed) {
      updateEffectiveDataSources(nextSources)
    }
  }

  function handleBoardSettingsUpdate(patch: Partial<BoardSettings>) {
    if (!selectedLayer && !isTwin3dMode && stateMode !== "default" && onUpdateProjectSettings) {
      const nextBoardOverrides: BoardStateOverridesMap = {
        ...currentBoardStateOverrides,
        [stateMode]: {
          ...currentBoardStateOverrides[stateMode],
          ...patch,
        },
      }
      onUpdateProjectSettings({
        boardStateOverrides: {
          ...allBoardStateOverrides,
          [currentBoardKey]: nextBoardOverrides,
        },
      } as Partial<ProjectSettings>)
      syncBoardDiyDataSources({ ...resolvedBoardView.settings, ...patch }, resolvedBoardView.background)
      return
    }
    onUpdateSettings(patch)
    syncBoardDiyDataSources({ ...settings, ...patch }, scene.background)
  }

  function handleBoardBackgroundUpdate(hex: string | null) {
    if (!selectedLayer && !isTwin3dMode && stateMode !== "default" && onUpdateProjectSettings) {
      const nextBoardOverrides: BoardStateOverridesMap = {
        ...currentBoardStateOverrides,
        [stateMode]: {
          ...currentBoardStateOverrides[stateMode],
          background: hex ?? undefined,
        },
      }
      onUpdateProjectSettings({
        boardStateOverrides: {
          ...allBoardStateOverrides,
          [currentBoardKey]: nextBoardOverrides,
        },
      } as Partial<ProjectSettings>)
      syncBoardDiyDataSources(resolvedBoardView.settings, hex)
      return
    }
    onBackgroundChange(hex)
    syncBoardDiyDataSources(settings, hex)
  }

  function handleUpdateOptionRoleMeta(updater: (prev: OptionRoleMetaMap) => OptionRoleMetaMap) {
    if (isTwin3dMode && activeTwinNode && onUpdateTwinScene) {
      onUpdateTwinScene(
        (prevDoc) => ({
          ...prevDoc,
          nodes: (prevDoc.nodes ?? []).map((n) => {
            if (n.id !== activeTwinNode.id) return n
            const prevMeta = (n.props?.optionRoleMeta as OptionRoleMetaMap | undefined) ?? {}
            return {
              ...n,
              props: {
                ...n.props,
                optionRoleMeta: updater(prevMeta),
              },
            }
          }),
        }),
        "更新属性扩展配置",
      )
      return
    }
    if (selectedLayer) {
      const prevMeta = selectedLayer.widgetConfig?.optionRoleMeta ?? {}
      const nextMeta = updater(prevMeta)
      onUpdateLayer(selectedLayer.id, {
        widgetConfig: {
          ...selectedLayer.widgetConfig,
          optionRoleMeta: nextMeta,
        },
      })
      return
    }
    const prevMeta = settings.optionRoleMeta ?? {}
    const nextMeta = updater(prevMeta)
    onUpdateSettings({ optionRoleMeta: nextMeta })
  }

  function applyBoundOptionRoleValue(optionKey: string, value: unknown) {
    if (!selectedLayer && !isTwin3dMode) {
      switch (optionKey) {
        case "size": {
          if (Array.isArray(value) && value.length >= 2) {
            const widthPx = Math.round(Math.max(MIN_BOARD_DIMENSION, Math.min(MAX_BOARD_DIMENSION, Number(value[0]) || settings.widthPx)))
            const heightPx = Math.round(Math.max(MIN_BOARD_DIMENSION, Math.min(MAX_BOARD_DIMENSION, Number(value[1]) || settings.heightPx)))
            handleBoardSettingsUpdate({ widthPx, heightPx })
          } else if (typeof value === "number" && Number.isFinite(value)) {
            const widthPx = Math.round(Math.max(MIN_BOARD_DIMENSION, Math.min(MAX_BOARD_DIMENSION, value)))
            handleBoardSettingsUpdate({ widthPx })
          }
          return
        }
        case "full-screen-mode":
          if (typeof value === "string") handleBoardSettingsUpdate({ displayMode: value as BoardDisplayMode })
          return
        case "fill-color":
          if (typeof value === "string") handleBoardSettingsUpdate({ fillColor: value })
          return
        case "layout-type":
          if (value === "static" || value === "fluid") handleBoardSettingsUpdate({ layoutMode: value as BoardLayoutMode })
          return
        case "carousel-animation":
          if (typeof value === "string") handleBoardSettingsUpdate({ carouselAnimation: value as BoardCarouselAnimation })
          return
        case "carousel-duration":
          if (Number.isFinite(Number(value))) handleBoardSettingsUpdate({ carouselDurationSec: Number(value) })
          return
        case "carousel-interval":
          if (Number.isFinite(Number(value))) handleBoardSettingsUpdate({ carouselIntervalSec: Math.max(1, Math.round(Number(value))) })
          return
        case "background-color":
          if (typeof value === "string") handleBoardBackgroundUpdate(value)
          return
        case "background-image":
          handleBoardSettingsUpdate({ backgroundMediaUrl: String(value ?? "") })
          return
        case "background-fill-type":
          if (value === "stretch" || value === "tile" || value === "none") {
            handleBoardSettingsUpdate({ backgroundFillMode: value as BoardBackgroundFillMode })
          }
          return
        case "use-nine-patch":
          handleBoardSettingsUpdate({ backgroundNinePatchEnabled: Boolean(value) })
          return
        case "background-blur":
          if (Number.isFinite(Number(value))) handleBoardSettingsUpdate({ backgroundBlurPx: Math.max(0, Math.round(Number(value))) })
          return
        case "background-music-volume":
          if (Number.isFinite(Number(value))) handleBoardSettingsUpdate({ backgroundAudioVolume: Math.max(0, Math.min(100, Math.round(Number(value)))) })
          return
        case "cover":
          handleBoardSettingsUpdate({ coverDataUrl: String(value ?? "") })
          return
        default:
          return
      }
    }
    if (selectedLayer) {
      const nextLayer = applyOptionPropertyValue(selectedLayer, optionKey, value)
      if (nextLayer !== selectedLayer) {
        const patch: Partial<EditableLayer> = {}
        if (nextLayer.opacity !== selectedLayer.opacity) patch.opacity = nextLayer.opacity
        if (nextLayer.hidden !== selectedLayer.hidden) patch.hidden = nextLayer.hidden
        if (nextLayer.panelBackground !== selectedLayer.panelBackground) {
          patch.panelBackground = nextLayer.panelBackground
        }
        if (nextLayer.fontSize !== selectedLayer.fontSize) patch.fontSize = nextLayer.fontSize
        if (nextLayer.borderColor !== selectedLayer.borderColor) patch.borderColor = nextLayer.borderColor
        if (nextLayer.borderWidth !== selectedLayer.borderWidth) patch.borderWidth = nextLayer.borderWidth
        if (nextLayer.borderRadius !== selectedLayer.borderRadius) patch.borderRadius = nextLayer.borderRadius
        if (nextLayer.rotation !== selectedLayer.rotation) patch.rotation = nextLayer.rotation
        if (nextLayer.widgetConfig !== selectedLayer.widgetConfig) {
          patch.widgetConfig = nextLayer.widgetConfig
        }
        if (nextLayer.chart !== selectedLayer.chart) patch.chart = nextLayer.chart
        if (nextLayer.kit !== selectedLayer.kit) patch.kit = nextLayer.kit
        if (nextLayer.media !== selectedLayer.media) patch.media = nextLayer.media
        if (Object.keys(patch).length > 0) {
          onUpdateLayer(selectedLayer.id, patch)
        }
      }
    }
  }

  const dynamicFieldsNode = (
    <>
      <DynamicDataFieldsSection
        meta={activeOptionRoleMeta}
        dataSources={effectiveDataSources}
        disabled={disabled || dataLocked}
        title={selectedLayer?.kit ? "属性动态数据字段" : "动态数据字段"}
        onUpdateMeta={handleUpdateOptionRoleMeta}
        onApplyBoundFieldValue={applyBoundOptionRoleValue}
      />
      <ExtensionDataFieldsSection
        scripts={scripts}
        dataSources={effectiveDataSources}
        disabled={disabled || dataLocked}
        onUpdateFieldBinding={(scriptId, propName, nextFields) =>
          updateScriptCustomProp(scriptId, propName, nextFields as BoundFieldRef[])
        }
      />
    </>
  )

  return (
    <TooltipProvider delayDuration={300}>
      <aside
        ref={asideRef}
        aria-label="属性检查器"
        className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden border-l border-border bg-background text-foreground"
      >
        <OptionRoleProvider
          inStyleTab={activeTab === "style"}
          entityId={roleEntityId}
          entityName={roleEntityName}
          elementUids={parsedElementUids}
          meta={activeOptionRoleMeta}
          onUpdateMeta={handleUpdateOptionRoleMeta}
          dataSources={effectiveDataSources}
          onDataSourcesChange={updateEffectiveDataSources}
          dataConditions={projectDataConditions}
          onOpenDataConditionsModal={onOpenDataConditionsModal}
          onNavigateToDataTab={() => onTabChange("data")}
          asideRef={asideRef}
        >
        <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border bg-background px-2.5 text-xs">
          {isTwin3dMode || !selectedLayer ? (
            isTwin3dMode ? (
              (() => {
                type Crumb = { label: string; target: TwinSelectedTarget }
                const crumbs: Crumb[] = []
                if (!selectedTwinTarget || selectedTwinTarget.kind === "scene") {
                  return (
                    <>
                      <Box className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <button
                        type="button"
                        className="min-w-0 truncate text-muted-foreground transition-colors hover:text-foreground"
                        title={boardName}
                        onClick={() => {
                          onSelectBoard()
                          onSelectTwinTarget?.({ kind: "scene" })
                        }}
                      >
                        {boardName}
                      </button>
                      <span className="shrink-0 text-muted-foreground" aria-hidden="true">&gt;</span>
                      <span className="min-w-0 truncate font-medium text-foreground">场景</span>
                    </>
                  )
                }
                if (selectedTwinTarget.kind === "sky") {
                  crumbs.push({ label: "天空", target: { kind: "sky" } })
                } else if (selectedTwinTarget.kind === "camera") {
                  const cam = (scene.cameras ?? []).find((c) => c.id === selectedTwinTarget.id)
                  crumbs.push({
                    label: cam?.name || "相机",
                    target: { kind: "camera", id: selectedTwinTarget.id },
                  })
                } else if (selectedTwinTarget.kind === "material") {
                  const mat = (scene.materials ?? []).find((m) => m.id === selectedTwinTarget.id)
                  crumbs.push({
                    label: mat?.name || "材质",
                    target: { kind: "material", id: selectedTwinTarget.id },
                  })
                } else if (activeTwinNode) {
                  const nodeById = new Map((scene.nodes ?? []).map((n) => [n.id, n]))
                  const chain: TwinSceneNode[] = []
                  const seen = new Set<string>()
                  let cur: TwinSceneNode | undefined = activeTwinNode
                  while (cur && !seen.has(cur.id) && chain.length < 16) {
                    seen.add(cur.id)
                    chain.unshift(cur)
                    cur = cur.parentId ? nodeById.get(cur.parentId) : undefined
                  }
                  for (const item of chain) {
                    crumbs.push({
                      label: item.name || item.id,
                      target: { kind: "node", id: item.id },
                    })
                  }
                }
                const lastIdx = crumbs.length - 1
                const activeLocked = Boolean(
                  activeTwinNode && activeTwinNode.props?.locked === true,
                )
                return (
                  <>
                    <Box className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <button
                      type="button"
                      className="min-w-0 truncate text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      title={boardName}
                      onClick={() => {
                        onSelectBoard()
                        onSelectTwinTarget?.({ kind: "scene" })
                      }}
                    >
                      {boardName}
                    </button>
                    <span className="shrink-0 text-muted-foreground" aria-hidden="true">&gt;</span>
                    <button
                      type="button"
                      className="min-w-0 truncate text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onSelectTwinTarget?.({ kind: "scene" })}
                    >
                      场景
                    </button>
                    {crumbs.map((crumb, idx) => (
                      <span key={`${crumb.label}-${idx}`} className="contents">
                        <span className="shrink-0 text-muted-foreground" aria-hidden="true">&gt;</span>
                        {idx === lastIdx ? (
                          <span
                            className="min-w-0 truncate font-medium text-foreground"
                            title={crumb.label}
                          >
                            {crumb.label}
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="min-w-0 truncate text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            title={crumb.label}
                            onClick={() => onSelectTwinTarget?.(crumb.target)}
                          >
                            {crumb.label}
                          </button>
                        )}
                      </span>
                    ))}
                    {activeLocked && (
                      <Badge variant="outline" className="ml-auto shrink-0">
                        已锁定
                      </Badge>
                    )}
                  </>
                )
              })()
            ) : (
              <>
                <ShanhaibiBoardHeaderIcon className="text-muted-foreground" />
                <span
                  className="truncate font-medium text-foreground"
                  title={boardName}
                >
                  {boardName}
                </span>
              </>
            )
          ) : isBoard && editingMap2dId && selectedLayer && selectedLayer.id === editingMap2dId ? (
            (() => {
              const mapCfg = readWhaleMap2dConfig(selectedLayer)
              const targetMeta = resolveWhaleMap2dTargetMeta(selectedMap2dTarget, mapCfg.markers, {
                theme: mapCfg.theme,
                imageryProtocol: mapCfg.imageryProtocol,
                elements: mapCfg.elements,
              })
              return (
                <div
                  data-testid="whalemap-2d-inspector-breadcrumb"
                  className="flex min-w-0 flex-1 items-center gap-1"
                >
                  <Box
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <button
                    type="button"
                    className="min-w-0 truncate text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    title={selectedLayerName}
                    onClick={() => onSelectMap2dTarget?.({ kind: "scene" })}
                  >
                    {selectedLayerName}
                  </button>
                  <span className="shrink-0 text-muted-foreground" aria-hidden="true">
                    &gt;
                  </span>
                  <span
                    className="min-w-0 truncate font-medium text-sky-400"
                    title={targetMeta.label}
                  >
                    {targetMeta.label}
                  </span>
                </div>
              )
            })()
          ) : (
            <>
              {isBoard ? (
                <ShanhaibiBoardHeaderIcon className="text-muted-foreground" />
              ) : (
                <Box
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              )}
              <button
                type="button"
                className="min-w-0 truncate text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title={boardName}
                onClick={onSelectBoard}
              >
                {boardName}
              </button>
              {selectedAncestors.map((ancestor) => {
                const ancestorLabel = ancestor.name?.trim() || ancestor.id
                return (
                  <span key={ancestor.id} className="contents">
                    <span className="shrink-0 text-muted-foreground" aria-hidden="true">
                      &gt;
                    </span>
                    <button
                      type="button"
                      className="min-w-0 truncate text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      title={ancestorLabel}
                      onClick={() => onSelectLayer?.(ancestor.id)}
                    >
                      {ancestorLabel}
                    </button>
                  </span>
                )
              })}
              <span className="shrink-0 text-muted-foreground" aria-hidden="true">
                &gt;
              </span>
              <span
                className="min-w-0 truncate font-medium text-foreground"
                title={selectedLayerName}
              >
                {selectedLayerName}
              </span>
              {selectedLayer.locked && (
                <Badge variant="outline" className="ml-auto shrink-0">
                  已锁定
                </Badge>
              )}
            </>
          )}
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(value) => onTabChange(value as InspectorTab)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <div className="flex h-9 shrink-0 items-center justify-between gap-1 overflow-hidden border-b border-border px-1.5">
            <TabsList
              variant="line"
              className="h-9 shrink-0 !gap-0 bg-transparent p-0"
            >
              {INSPECTOR_TABS.map((tab) => (
                <TabsTrigger
                  key={tab.value}
                  value={tab.value}
                  className="h-9 w-[38px] flex-none rounded-none border-b-2 border-transparent bg-transparent px-0 text-xs text-muted-foreground after:bg-primary group-data-horizontal/tabs:after:bottom-0 data-[state=active]:!text-foreground data-[state=active]:after:opacity-100"
                >
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>

            <StateMenuPopover
              scope={isComponentStateScope ? "component" : "board"}
              targetLabel={isComponentStateScope ? selectedLayerName : boardName}
              states={effectiveStates}
              activeStateId={effectiveStateMode}
              stateConfigs={effectiveStateConfigs}
              boardStates={states}
              disabled={disabled}
              open={statePopoverOpen}
              onOpenChange={setStatePopoverOpen}
              pinned={statePinned}
              onPinnedChange={setStatePinned}
              onSelectState={handleSelectState}
              onRequestCreateState={() =>
                setStateModalState({
                  open: true,
                  selectedId: effectiveStateMode,
                  startWithNew: true,
                })
              }
              onRequestEditState={(stateId) =>
                setStateModalState({
                  open: true,
                  selectedId: stateId,
                  startWithNew: false,
                })
              }
              onDuplicateState={handleDuplicateState}
              onDeleteState={handleDeleteState}
            />
          </div>

          {activeTab === "data" && selectedLayer?.chart && stateResolvedLayer ? (
            <TabsContent
              value="data"
              className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-xs"
            >
              {dynamicFieldsNode}
              <ChartDataEditor
                key={`${stateResolvedLayer.id}:data`}
                layer={stateResolvedLayer}
                disabled={disabled || Boolean(selectedLayer.locked)}
                onUpdateLayer={handleStateAwareUpdateLayer}
                dataSources={effectiveDataSources}
                dataConditions={projectDataConditions}
                allLayers={scene.cuboids}
                onOpenDataSourceModal={onOpenDataSourceModal}
                onOpenDataConditionsModal={onOpenDataConditionsModal}
                onUpdatePublicTableSchema={handleUpdatePublicTableSchema}
              />
            </TabsContent>
          ) : activeTab === "data" && selectedLayer?.kit && stateResolvedLayer ? (
            <TabsContent
              value="data"
              className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-xs"
            >
              {dynamicFieldsNode}
              <KitDataEditor
                key={`${stateResolvedLayer.id}:data`}
                layer={stateResolvedLayer}
                disabled={disabled || Boolean(selectedLayer.locked)}
                onUpdateLayer={handleStateAwareUpdateLayer}
                dataSources={effectiveDataSources}
                dataConditions={projectDataConditions}
                allLayers={scene.cuboids}
                onOpenDataSourceModal={onOpenDataSourceModal}
                onOpenDataConditionsModal={onOpenDataConditionsModal}
                onUpdatePublicTableSchema={handleUpdatePublicTableSchema}
              />
            </TabsContent>
          ) : null}

          <ScrollArea
            className={cn(
              "min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full",
              activeTab === "data" && (selectedLayer?.chart || selectedLayer?.kit) && "hidden",
            )}
          >
            <TabsContent
              value="style"
              className="flex w-full min-w-0 flex-col overflow-x-hidden text-xs"
            >
              <InspectorStateSectionProvider
                value={{
                  activeStateId: effectiveStateMode,
                  isNonDefaultState: effectiveStateMode !== "default",
                  geometryStateSynced: isLayerGeometryStateSynced(selectedLayer),
                  onToggleGeometryStateSync:
                    isComponentStateScope && selectedLayer
                      ? handleToggleGeometryStateSync
                      : undefined,
                  onResetSectionInState:
                    effectiveStateMode !== "default" ? handleResetSectionInState : undefined,
                }}
              >
              <BoardLayoutModeProvider
                layoutMode={
                  isBoard
                    ? resolveLayerParentLayoutMode(settings.layoutMode, selectedLayer, scene.cuboids)
                    : "static"
                }
              >
              {!isBoard ? (
                (() => {
                  const twinSceneDoc: TwinSceneDocument = {
                    ...scene,
                    schemaVersion: scene.schemaVersion ?? 2,
                  }
                  return (
                    <TwinNodeInspector
                      scene={twinSceneDoc}
                      selectedTarget={
                        selectedTwinTarget ??
                        (selectedLayer ? { kind: "cuboid", id: selectedLayer.id } : null)
                      }
                      selectedLayer={stateResolvedLayer ?? selectedLayer}
                      boards={boards}
                      activeStateId={effectiveStateMode}
                      disabled={disabled}
                      liveTransform={liveTransform}
                      onSelectTarget={(target) => onSelectTwinTarget?.(target)}
                      onTwinSubTabChange={onTwinSubTabChange}
                      onUpdateScene={(updater) => {
                        if (onUpdateTwinScene) {
                          onUpdateTwinScene(updater)
                        } else {
                          const next = updater(twinSceneDoc)
                          const nextBg = next.sceneSettings?.background
                          if (nextBg !== undefined && nextBg !== scene.background) {
                            onBackgroundChange(nextBg)
                          }
                          const nextCam = next.cameras?.[0]?.pose
                          if (nextCam && onCameraChange) {
                            onCameraChange(nextCam)
                          }
                        }
                      }}
                      onUpdateLayer={handleStateAwareUpdateLayer}
                      onDeleteTarget={onDeleteTwinTarget}
                      onFlyToPreset={onFlyToPreset}
                      onStartWalkPatrol={onStartWalkPatrol}
                      onStartSurfaceAuthoring={onStartSurfaceAuthoring}
                      surfaceAuthoring={surfaceAuthoring}
                      onStartParticleAuthoring={onStartParticleAuthoring}
                      onStartPathAuthoring={onStartPathAuthoring}
                      onImportMap3dGeoJson={onImportMap3dGeoJson}
                      onDrillDownMap3dRegion={onDrillDownMap3dRegion}
                      onDrillUpMap3d={onDrillUpMap3d}
                      onGenerateMap3dShowcase={onGenerateMap3dShowcase}
                      onReplaceSceneModel={onReplaceSceneModel}
                      onExpandSceneSubmeshes={onExpandSceneSubmeshes}
                      onCreateModelPath={onCreateModelPath}
                      onSyncModelPath={onSyncModelPath}
                      onEditEnclosure={onEditEnclosure}
                      onSprayVegetationCluster={onSprayVegetationCluster}
                      onInject2dElevatorCompanion={onInject2dElevatorCompanion}
                      onCaptureLight3dSnapshot={
                        onCaptureCover ? () => onCaptureCover() ?? undefined : undefined
                      }
                    />
                  )
                })()
              ) : !selectedLayer ? (
                <BoardStyleTab
                  boardId={boardId}
                  boardRole={boardRole}
                  subBoardCount={boards?.length}
                  isBoard={isBoard}
                  scene={resolvedBoardScene}
                  settings={resolvedBoardView.settings}
                  focusSection={focusSection}
                  focusSectionKey={focusSectionKey}
                  grid={grid}
                  onGridChange={onGridChange}
                  rulers={rulers}
                  onRulersChange={onRulersChange}
                  disabled={disabled}
                  onUpdateSettings={handleBoardSettingsUpdate}
                  onBackgroundChange={handleBoardBackgroundUpdate}
                  onCaptureCover={onCaptureCover}
                  onCaptureWidgetCover={onCaptureWidgetCover}
                  onQuickAction={handleQuickAction}
                />
              ) : !stateResolvedLayer ? null : (
                <>
                  {stateResolvedLayer.chart ? (
                    <ChartConfigPanel
                      key={`${stateResolvedLayer.id}:${effectiveStateMode}`}
                      layer={stateResolvedLayer}
                      disabled={disabled}
                      liveTransform={liveTransform}
                      parentPanel={scene.cuboids.find((item) => item.id === stateResolvedLayer.parentId && isBoardGroupPanel(item))}
                      boardPixelSize={[settings.widthPx, settings.heightPx]}
                      onUpdateLayer={handleStateAwareUpdateLayer}
                      onCaptureWidgetCover={onCaptureWidgetCover}
                      dataConditions={projectDataConditions}
                      onOpenDataConditionsModal={onOpenDataConditionsModal}
                      onQuickAction={(action, field) => handleQuickAction(action, field)}
                    />
                  ) : (
                    <LayerStyleTab
                      key={`${stateResolvedLayer.id}:${effectiveStateMode}`}
                      layer={stateResolvedLayer}
                      isBoard={isBoard}
                      disabled={disabled}
                      liveTransform={liveTransform}
                      boardLayers={scene.cuboids}
                      boardPixelSize={[settings.widthPx, settings.heightPx]}
                      onSelectLayer={onSelectLayer}
                      onConnectPipe={onConnectPipe}
                      onUpdateLayer={handleStateAwareUpdateLayer}
                      onCaptureWidgetCover={onCaptureWidgetCover}
                      editingMap2dId={editingMap2dId}
                      selectedMap2dTarget={selectedMap2dTarget}
                      liveMap2dCamera={liveMap2dCamera}
                      onCaptureMap2dCamera={onCaptureMap2dCamera}
                      onJumpToMap2dPreset={onJumpToMap2dPreset}
                      onDrillToMap2dRegion={onDrillToMap2dRegion}
                      onOpenMap2dImageryImport={onOpenMap2dImageryImport}
                      onSelectMap2dTool={onSelectMap2dTool}
                    />
                  )}
                  <SelectionTransferStyleSection
                    key={`sel-highlight:${stateResolvedLayer.id}`}
                    layer={stateResolvedLayer}
                    disabled={disabled}
                    onUpdateLayer={handleStateAwareUpdateLayer}
                  />
                </>
              )}
              </BoardLayoutModeProvider>
              </InspectorStateSectionProvider>
            </TabsContent>

            <TabsContent
              value="interaction"
              className="flex w-full min-w-0 flex-col gap-px overflow-x-hidden bg-background text-xs"
            >
              <InteractionTabSection
                isBoard={isBoard}
                isTwin3dMode={isTwin3dMode}
                selectedTwinTarget={selectedTwinTarget}
                activeTwinNode={activeTwinNode}
                onUpdateTwinScene={onUpdateTwinScene}
                boardName={boardName}
                boards={boards}
                scene={scene}
                selectedLayer={selectedLayer}
                states={effectiveStates}
                boardStates={states}
                rules={rules}
                dataConditions={mergedConditions}
                disabled={disabled || Boolean(selectedLayer?.locked)}
                locked={interactionLocked}
                open={interactionOpen}
                onOpenChange={setInteractionOpen}
                onToggleLock={() => setInteractionLocked((v) => !v)}
                onReset={() => updateRules(() => [])}
                popoverOpen={interactPopoverOpen}
                onPopoverOpenChange={setInteractPopoverOpen}
                draft={interactDraft}
                draftError={interactionError}
                onDraftChange={(update) => { setInteractionError(""); setInteractDraft(update) }}
                onOpenCreate={() => openNewInteractionPopover()}
                onOpenEdit={openEditInteractionPopover}
                onSaveDraft={handleSaveInteractionDraft}
                onAddCondition={handleAddCondition}
                onToggleRuleEnabled={(ruleId, enabled) =>
                  handleUpdateRule(ruleId, { enabled })
                }
                onDuplicateRule={handleDuplicateRule}
                onDeleteRule={handleRemoveRule}
                onTestRule={handleTestRule}
                onBatchSetEnabled={(ruleIds, enabled) =>
                  updateRules((previous) => previous.map((rule) => ruleIds.includes(rule.id) ? { ...rule, enabled } : rule))
                }
                onBatchDelete={(ruleIds) =>
                  updateRules((previous) => previous.filter((rule) => !ruleIds.includes(rule.id)))
                }
                objectTargets={objectTargets}
                pickInteractionTarget={pickInteractionTarget}
                hostLayers={hostLayers}
                ownerSlotId={ownerSlotId}
                onCommitSceneView={onCommitSceneView}
                onOpenStationTour={onOpenStationTour}
                onReplaceRules={(nextRules) => updateRules(() => nextRules)}
                onReorderRule={handleReorderRule}
                onToggleRuleOrder={handleToggleRuleOrder}
                projectParams={projectParams}
                dataSources={controlledDataSources}
              />
            </TabsContent>

            {!(activeTab === "data" && (selectedLayer?.chart || selectedLayer?.kit)) ? (
            <TabsContent
              value="data"
              className="flex w-full min-w-0 flex-col gap-px overflow-x-hidden bg-background text-xs"
            >
              {dynamicFieldsNode}
              {isTwin3dMode ? (
                <TwinSceneDataTab
                  hostLayers={hostLayers}
                  onSaveReading={onSaveReading}
                  scene={scene}
                  selectedTwinTarget={selectedTwinTarget}
                  activeTwinNodeId={activeTwinNodeId}
                  activeTwinNode={activeTwinNode}
                  dataSources={effectiveDataSources}
                  projectDataConditions={projectDataConditions}
                  plottingDiagnostics={plottingDiagnostics}
                  disabled={disabled}
                  dataOpen={dataOpen}
                  onDataOpenChange={setDataOpen}
                  dataLocked={dataLocked}
                  onToggleDataLock={() => setDataLocked((v) => !v)}
                  onUpdateTwinScene={onUpdateTwinScene}
                  onOpenDataSourceModal={onOpenDataSourceModal}
                  onOpenDataConditionsModal={onOpenDataConditionsModal}
                  onRefreshData={onRefreshData}
                />
              ) : !selectedLayer ? (
                <>
                <InspectorSection
                  title="数据条件字段"
                  open={isWhaleDataOpen("board-condition-fields")}
                  onOpenChange={(open) => setWhaleDataOpen("board-condition-fields", open)}
                  onReset={() => updateBoardDataConditionField("")}
                >
                  <div className="flex flex-col gap-1.5 px-2.5 py-2">
                    <Input
                      value={currentBoardDataConditionField}
                      disabled={disabled || dataLocked}
                      aria-label="看板数据条件字段"
                      placeholder="输入或点击下方字段（逗号分隔）"
                      className="h-6 rounded-[2px] px-1.5 text-xs"
                      onChange={(e) => updateBoardDataConditionField(e.target.value)}
                    />
                    {conditionFieldOptions.tableFields.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {conditionFieldOptions.tableFields.slice(0, 8).map((field) => (
                          <button
                            key={field}
                            type="button"
                            disabled={disabled || dataLocked}
                            onClick={() => {
                              const current = currentBoardDataConditionField
                                .split(/[,，\n]/)
                                .map((s) => s.trim())
                                .filter(Boolean)
                              if (!current.includes(field)) {
                                updateBoardDataConditionField([...current, field].join(", "))
                              }
                            }}
                            className="rounded-[2px] border border-border bg-secondary/40 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:border-primary hover:text-primary"
                          >
                            + {field}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </InspectorSection>
                <InspectorSection
                  title="看板公共数据"
                  open={dataOpen}
                  onOpenChange={setDataOpen}
                  locked={dataLocked}
                  onToggleLock={() => setDataLocked((v) => !v)}
                  onReset={() => updateEffectiveDataSources([])}
                >
                  <div className="flex flex-col gap-2.5 px-2.5 py-2">
                    {effectiveDataSources.map((ds, index) => {
                      const effectiveType = ds.connectorType ?? ds.type
                      const connectorMeta = getConnectorMeta(effectiveType)
                      const hasKnownOption = DATA_SOURCE_TYPE_OPTIONS.some((option) => option.value === effectiveType)
                      const tableCount = Math.max(1, ds.tables?.length ?? 0)
                      const refreshSummary = ds.refreshSec > 0 ? `${ds.refreshSec}s 周期` : "手动刷新"
                      return (
                      <div
                        key={ds.id}
                        className="flex flex-col gap-1.5 rounded-[2px] border border-border bg-card p-2"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <Input
                            value={ds.name}
                            disabled={disabled || dataLocked}
                            aria-label={`数据源 ${index + 1} 名称`}
                            className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                            onChange={(event) => {
                              const name = event.target.value
                              updateEffectiveDataSources(
                                effectiveDataSources.map((item) =>
                                  item.id === ds.id ? { ...item, name } : item
                                )
                              )
                            }}
                          />
                          {onOpenDataSourceModal ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              disabled={disabled || dataLocked}
                              aria-label={`配置数据源 ${ds.name}`}
                              title="配置数据源"
                              onClick={() => onOpenDataSourceModal("edit", ds.id)}
                            >
                              <SquarePen aria-hidden="true" />
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={disabled || dataLocked}
                            aria-label={`删除数据源 ${ds.name}`}
                            onClick={() =>
                              updateEffectiveDataSources(
                                effectiveDataSources.filter((item) => item.id !== ds.id)
                              )
                            }
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        </div>

                        <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                          <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">
                            {connectorMeta.categoryLabel}
                          </Badge>
                          <span>{tableCount} 表</span>
                          <span>·</span>
                          <span>只读</span>
                          <span>·</span>
                          <span>{refreshSummary}</span>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5">
                          <Select
                            value={effectiveType}
                            disabled={disabled || dataLocked}
                            onValueChange={(nextType) =>
                              updateEffectiveDataSources(
                                effectiveDataSources.map((item) =>
                                  item.id === ds.id
                                    ? {
                                        ...item,
                                        type: nextType as DataSourceDef["type"],
                                        connectorType: nextType as DataConnectorType,
                                      }
                                    : item
                                )
                              )
                            }
                          >
                            <SelectTrigger
                              size="sm"
                              aria-label={`数据源 ${index + 1} 类型`}
                              className="h-6 min-w-0 rounded-[2px] text-xs data-[size=sm]:h-6"
                            >
                              <SelectValue>{connectorMeta.label || effectiveType}</SelectValue>
                            </SelectTrigger>
                            <SelectContent position="popper" align="end">
                              <SelectGroup>
                                {!hasKnownOption ? (
                                  <SelectItem value={effectiveType} className="text-xs">
                                    {connectorMeta.label || effectiveType}
                                  </SelectItem>
                                ) : null}
                                {DATA_SOURCE_TYPE_OPTIONS.map((option) => (
                                  <SelectItem
                                    key={option.value}
                                    value={option.value}
                                    className="text-xs"
                                  >
                                    {option.label}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>

                          <ValidatedNumberInput
                            id={`ds-refresh-${ds.id}`}
                            value={ds.refreshSec}
                            min={0}
                            max={3600}
                            step={1}
                            integer
                            disabled={disabled || dataLocked}
                            suffix="秒"
                            ariaLabel="数据源刷新周期"
                            onCommit={(refreshSec) =>
                              updateEffectiveDataSources(
                                effectiveDataSources.map((item) =>
                                  item.id === ds.id
                                    ? { ...item, refreshSec }
                                    : item
                                )
                              )
                            }
                          />
                        </div>

                        <Input
                          value={ds.endpoint}
                          disabled={disabled || dataLocked}
                          placeholder={
                            effectiveType === "api" || effectiveType === "websocket" || effectiveType === "webhook"
                              ? "https://api.example.com/metrics"
                              : "数据源标识或路径"
                          }
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onChange={(event) => {
                            const endpoint = event.target.value
                            updateEffectiveDataSources(
                              effectiveDataSources.map((item) => {
                                if (item.id !== ds.id) return item
                                const itemType = String(item.connectorType ?? item.type).toLowerCase()
                                if (
                                  item.endpoint !== endpoint &&
                                  (itemType === "webhook" || itemType === "api" || itemType === "websocket")
                                ) {
                                  const nextCfg = { ...item.config }
                                  delete nextCfg.cachedData
                                  delete nextCfg.lastFetchedAt
                                  delete nextCfg.lastError
                                  if (itemType === "webhook") {
                                    const m = /\/api\/webhooks\/([^/?#]+)\/([^/?#]+)/i.exec(endpoint.trim())
                                    if (m) {
                                      try {
                                        nextCfg.projectId = decodeURIComponent(m[1]!)
                                        nextCfg.channel = decodeURIComponent(m[2]!)
                                      } catch {
                                        // keep raw endpoint if percent-decoding fails
                                      }
                                    } else {
                                      delete nextCfg.channel
                                    }
                                  }
                                  return {
                                    ...item,
                                    endpoint,
                                    sampleJson: "[]",
                                    tables: item.tables?.map((t) => ({ ...t, rows: [] })),
                                    config: nextCfg,
                                  }
                                }
                                return { ...item, endpoint }
                              })
                            )
                          }}
                        />
                        <Textarea
                          value={ds.sampleJson}
                          disabled={disabled || dataLocked}
                          spellCheck={false}
                          className="min-h-16 rounded-[2px] px-1.5 py-1 font-mono text-[11px]"
                          onChange={(event) => {
                            const sampleJson = event.target.value
                            updateEffectiveDataSources(
                              effectiveDataSources.map((item) =>
                                item.id === ds.id
                                  ? { ...item, sampleJson }
                                  : item
                              )
                            )
                          }}
                        />
                      </div>
                      )
                    })}

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={disabled || dataLocked}
                        className="h-7 flex-1 rounded-[2px] border-dashed"
                        onClick={() => {
                          if (onOpenDataSourceModal) {
                            onOpenDataSourceModal("add")
                            return
                          }
                          updateEffectiveDataSources([
                            ...effectiveDataSources,
                            {
                              id: makeLocalId("ds"),
                              name: `数据源 ${effectiveDataSources.length + 1}`,
                              type: "json",
                              endpoint: "",
                              refreshSec: 10,
                              sampleJson: '[\n  { "name": "指标A", "value": 120 }\n]',
                              updatedAt: new Date().toLocaleTimeString(),
                            },
                          ])
                        }}
                      >
                        <Database data-icon="inline-start" aria-hidden="true" />
                        连接数据
                      </Button>
                      {onOpenDataConditionsModal ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={disabled}
                          className="h-7 rounded-[2px]"
                          onClick={onOpenDataConditionsModal}
                        >
                          <SlidersHorizontal data-icon="inline-start" aria-hidden="true" />
                          数据条件
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={disabled}
                        className="h-7 rounded-[2px]"
                        onClick={() => {
                          onRefreshData?.()
                        }}
                      >
                        <RefreshCw data-icon="inline-start" aria-hidden="true" />
                        刷新数据
                      </Button>
                    </div>
                  </div>
                </InspectorSection>
                </>
              ) : selectedLayer.chart || selectedLayer.kit ? null : selectedLayer.category === "map" ? (
                <Suspense
                  fallback={
                    <div className="p-3 text-xs text-muted-foreground">正在加载地图数据配置…</div>
                  }
                >
                  <Map2dDataTab
                    layer={selectedLayer}
                    isEditing={editingMap2dId === selectedLayer.id}
                    selectedTarget={editingMap2dId === selectedLayer.id ? selectedMap2dTarget : null}
                    dataSources={effectiveDataSources}
                    projectDataConditions={projectDataConditions}
                    disabled={disabled || dataLocked}
                    onUpdateLayer={onUpdateLayer}
                    onOpenDataSourceModal={onOpenDataSourceModal}
                    onOpenDataConditionsModal={onOpenDataConditionsModal}
                    onRefreshData={onRefreshData}
                  />
                </Suspense>
              ) : isOuterWhaleTwin ? (
                <div className="flex w-full min-w-0 flex-col gap-px bg-background">
                  <InspectorSection
                    title="数据联动"
                    open={isWhaleDataOpen("linkage")}
                    onOpenChange={(open) => setWhaleDataOpen("linkage", open)}
                    onReset={() =>
                      onUpdateLayer(selectedLayer.id, {
                        widgetConfig: {
                          ...selectedLayer.widgetConfig,
                          linkageOut: false,
                          linkageIn: false,
                          linkageMode: "whitelist",
                          linkageField: "",
                        },
                      })
                    }
                  >
                    <FieldGroup className="gap-1.5 px-2.5 py-2">
                      <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                        <FieldLabel
                          htmlFor="whale-linkage-out"
                          className="w-[112px] text-xs font-normal text-[var(--editor-text-regular)]"
                        >
                          联动其他组件
                        </FieldLabel>
                        <Switch
                          id="whale-linkage-out"
                          size="sm"
                          checked={Boolean(selectedLayer.widgetConfig?.linkageOut)}
                          disabled={disabled || dataLocked}
                          aria-label="联动其他组件"
                          onCheckedChange={(linkageOut) =>
                            onUpdateLayer(selectedLayer.id, {
                              widgetConfig: { ...selectedLayer.widgetConfig, linkageOut },
                            })
                          }
                        />
                      </Field>
                      <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                        <FieldLabel
                          htmlFor="whale-linkage-in"
                          className="w-[112px] text-xs font-normal text-[var(--editor-text-regular)]"
                        >
                          受其他组件联动
                        </FieldLabel>
                        <Switch
                          id="whale-linkage-in"
                          size="sm"
                          checked={Boolean(selectedLayer.widgetConfig?.linkageIn)}
                          disabled={disabled || dataLocked}
                          aria-label="受其他组件联动"
                          onCheckedChange={(linkageIn) =>
                            onUpdateLayer(selectedLayer.id, {
                              widgetConfig: { ...selectedLayer.widgetConfig, linkageIn },
                            })
                          }
                        />
                      </Field>
                      {(selectedLayer.widgetConfig?.linkageIn ||
                        selectedLayer.widgetConfig?.linkageOut) && (
                        <div className="grid grid-cols-2 gap-1.5 pt-1">
                          <Select
                            value={selectedLayer.widgetConfig?.linkageMode ?? "whitelist"}
                            disabled={disabled || dataLocked}
                            onValueChange={(val) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: {
                                  ...selectedLayer.widgetConfig,
                                  linkageMode: val as "whitelist" | "blacklist",
                                },
                              })
                            }
                          >
                            <SelectTrigger aria-label="联动模式" className="h-6 rounded-[2px] text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="whitelist" className="text-xs">白名单</SelectItem>
                              <SelectItem value="blacklist" className="text-xs">黑名单</SelectItem>
                            </SelectContent>
                          </Select>
                          <Input
                            value={selectedLayer.widgetConfig?.linkageField ?? ""}
                            disabled={disabled || dataLocked}
                            aria-label="联动关联字段"
                            placeholder="关联字段 (如 id)"
                            className="h-6 rounded-[2px] px-1.5 text-xs"
                            onChange={(e) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: {
                                  ...selectedLayer.widgetConfig,
                                  linkageField: e.target.value,
                                },
                              })
                            }
                          />
                        </div>
                      )}
                    </FieldGroup>
                  </InspectorSection>

                  <InspectorSection
                    title="数据筛选"
                    open={isWhaleDataOpen("filter")}
                    onOpenChange={(open) => setWhaleDataOpen("filter", open)}
                    dimmed={
                      selectedLayer.widgetConfig?.dataFilterEnabled !== undefined
                        ? !selectedLayer.widgetConfig.dataFilterEnabled
                        : (selectedLayer.widgetConfig?.dataFilterMode ?? "no-condition") ===
                          "no-condition"
                    }
                    switchControl={{
                      checked:
                        selectedLayer.widgetConfig?.dataFilterEnabled !== undefined
                          ? Boolean(selectedLayer.widgetConfig.dataFilterEnabled)
                          : (selectedLayer.widgetConfig?.dataFilterMode ?? "no-condition") !==
                            "no-condition",
                      disabled: disabled || dataLocked,
                      ariaLabel: "数据筛选开关",
                      onCheckedChange: (checked) =>
                        onUpdateLayer(selectedLayer.id, {
                          widgetConfig: {
                            ...selectedLayer.widgetConfig,
                            dataFilterEnabled: checked,
                            dataFilterMode: checked
                              ? selectedLayer.widgetConfig?.dataFilterMode &&
                                selectedLayer.widgetConfig.dataFilterMode !== "no-condition"
                                ? selectedLayer.widgetConfig.dataFilterMode
                                : "data-row"
                              : "no-condition",
                          },
                        }),
                    }}
                    onReset={() =>
                      onUpdateLayer(selectedLayer.id, {
                        widgetConfig: {
                          ...selectedLayer.widgetConfig,
                          dataFilterEnabled: false,
                          dataFilterMode: "no-condition",
                        },
                      })
                    }
                  >
                    <FieldGroup
                      className={cn(
                        "gap-1.5 px-2.5 py-2",
                        (selectedLayer.widgetConfig?.dataFilterEnabled !== undefined
                          ? !selectedLayer.widgetConfig.dataFilterEnabled
                          : (selectedLayer.widgetConfig?.dataFilterMode ?? "no-condition") ===
                            "no-condition") && "pointer-events-none opacity-50",
                      )}
                    >
                      <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                        <FieldLabel className="w-[72px] text-xs font-normal text-[var(--editor-text-regular)]">
                          筛选方式
                        </FieldLabel>
                        <Select
                          value={selectedLayer.widgetConfig?.dataFilterMode ?? "no-condition"}
                          disabled={disabled || dataLocked}
                          onValueChange={(val) =>
                            onUpdateLayer(selectedLayer.id, {
                              widgetConfig: {
                                ...selectedLayer.widgetConfig,
                                dataFilterEnabled: val !== "no-condition",
                                dataFilterMode: val as NonNullable<WidgetConfig["dataFilterMode"]>,
                              },
                            })
                          }
                        >
                          <SelectTrigger
                            aria-label="筛选方式"
                            className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="no-condition" className="text-xs">不筛选</SelectItem>
                            <SelectItem value="data-row" className="text-xs">筛选数据源指定行</SelectItem>
                            <SelectItem value="data-rows" className="text-xs">筛选数据源指定条数</SelectItem>
                            <SelectItem value="data-condition" className="text-xs">选择数据条件</SelectItem>
                            <SelectItem value="direct-judge" className="text-xs">直接判断</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>
                      {selectedLayer.widgetConfig?.dataFilterMode === "data-condition" && (
                        <Select
                          value={selectedLayer.widgetConfig?.dataFilterConditionId || "__none__"}
                          disabled={disabled || dataLocked}
                          onValueChange={(val) =>
                            onUpdateLayer(selectedLayer.id, {
                              widgetConfig: {
                                ...selectedLayer.widgetConfig,
                                dataFilterConditionId: val === "__none__" ? "" : val,
                              },
                            })
                          }
                        >
                          <SelectTrigger aria-label="筛选数据条件" className="h-6 rounded-[2px] text-xs">
                            <SelectValue placeholder="选择数据条件..." />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__none__" className="text-xs">未选择</SelectItem>
                            {projectDataConditions.map((cond) => (
                              <SelectItem key={cond.id} value={cond.id} className="text-xs">
                                {cond.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      {selectedLayer.widgetConfig?.dataFilterMode === "data-row" && (
                        <Input
                          value={selectedLayer.widgetConfig?.dataFilterValue ?? String(selectedLayer.widgetConfig?.dataFilterRowNum ?? 1)}
                          disabled={disabled || dataLocked}
                          aria-label="筛选行号"
                          placeholder="起始行号（从 1 开始）"
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onChange={(e) => {
                            const num = Math.max(1, Math.round(Number(e.target.value) || 1))
                            onUpdateLayer(selectedLayer.id, {
                              widgetConfig: {
                                ...selectedLayer.widgetConfig,
                                dataFilterValue: e.target.value,
                                dataFilterRowNum: num,
                              },
                            })
                          }}
                        />
                      )}
                      {selectedLayer.widgetConfig?.dataFilterMode === "data-rows" && (
                        <div className="grid grid-cols-2 gap-1.5">
                          <Input
                            type="number"
                            min={1}
                            value={selectedLayer.widgetConfig?.dataFilterStartRowNum ?? 1}
                            disabled={disabled || dataLocked}
                            aria-label="筛选起始行"
                            placeholder="起始行"
                            className="h-6 rounded-[2px] px-1.5 text-xs"
                            onChange={(e) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: {
                                  ...selectedLayer.widgetConfig,
                                  dataFilterStartRowNum: Math.max(1, Math.round(Number(e.target.value) || 1)),
                                },
                              })
                            }
                          />
                          <Input
                            type="number"
                            min={0}
                            value={selectedLayer.widgetConfig?.dataFilterRowsCount ?? (Number(selectedLayer.widgetConfig?.dataFilterValue) || 10)}
                            disabled={disabled || dataLocked}
                            aria-label="筛选读取条数"
                            placeholder="条数"
                            className="h-6 rounded-[2px] px-1.5 text-xs"
                            onChange={(e) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: {
                                  ...selectedLayer.widgetConfig,
                                  dataFilterRowsCount: Math.max(0, Math.round(Number(e.target.value) || 0)),
                                  dataFilterValue: e.target.value,
                                },
                              })
                            }
                          />
                        </div>
                      )}
                      {selectedLayer.widgetConfig?.dataFilterMode === "direct-judge" && (
                        <div className="grid grid-cols-[minmax(0,1fr)_68px_minmax(0,1fr)] gap-1">
                          <Input
                            value={selectedLayer.widgetConfig?.dataFilterField ?? ""}
                            disabled={disabled || dataLocked}
                            aria-label="直接判断字段"
                            placeholder="字段名"
                            className="h-6 rounded-[2px] px-1.5 text-xs"
                            onChange={(e) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: {
                                  ...selectedLayer.widgetConfig,
                                  dataFilterField: e.target.value,
                                },
                              })
                            }
                          />
                          <Select
                            value={selectedLayer.widgetConfig?.dataFilterOperator ?? "eq"}
                            disabled={disabled || dataLocked}
                            onValueChange={(val) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: {
                                  ...selectedLayer.widgetConfig,
                                  dataFilterOperator: val,
                                },
                              })
                            }
                          >
                            <SelectTrigger aria-label="直接判断运算符" className="h-6 rounded-[2px] px-1 text-xs data-[size=sm]:h-6">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="eq" className="text-xs">=</SelectItem>
                              <SelectItem value="neq" className="text-xs">!=</SelectItem>
                              <SelectItem value="gt" className="text-xs">&gt;</SelectItem>
                              <SelectItem value="gte" className="text-xs">&gt;=</SelectItem>
                              <SelectItem value="lt" className="text-xs">&lt;</SelectItem>
                              <SelectItem value="lte" className="text-xs">&lt;=</SelectItem>
                              <SelectItem value="contains" className="text-xs">包含</SelectItem>
                              <SelectItem value="notContains" className="text-xs">不含</SelectItem>
                            </SelectContent>
                          </Select>
                          <Input
                            value={selectedLayer.widgetConfig?.dataFilterValue ?? ""}
                            disabled={disabled || dataLocked}
                            aria-label="直接判断值"
                            placeholder="值"
                            className="h-6 rounded-[2px] px-1.5 text-xs"
                            onChange={(e) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: {
                                  ...selectedLayer.widgetConfig,
                                  dataFilterValue: e.target.value,
                                },
                              })
                            }
                          />
                        </div>
                      )}
                    </FieldGroup>
                  </InspectorSection>

                  <InspectorSection
                    title="数据条件字段"
                    open={isWhaleDataOpen("conditionFields")}
                    onOpenChange={(open) => setWhaleDataOpen("conditionFields", open)}
                    onReset={() =>
                      onUpdateLayer(selectedLayer.id, {
                        widgetConfig: {
                          ...selectedLayer.widgetConfig,
                          dataConditionField: "",
                        },
                      })
                    }
                  >
                    <div className="flex flex-col gap-1.5 px-2.5 py-2">
                      <Input
                        value={selectedLayer.widgetConfig?.dataConditionField ?? ""}
                        disabled={disabled || dataLocked}
                        aria-label="数据条件字段"
                        placeholder="拖入数据字段"
                        className="h-6 rounded-[2px] px-1.5 text-xs"
                        onChange={(e) =>
                          onUpdateLayer(selectedLayer.id, {
                            widgetConfig: {
                              ...selectedLayer.widgetConfig,
                              dataConditionField: e.target.value,
                            },
                          })
                        }
                      />
                      {projectDataConditions.length === 0 ? (
                        <div className="rounded-[2px] border border-dashed border-border py-2.5 text-center text-[11px] text-muted-foreground">
                          暂无数据条件
                        </div>
                      ) : (
                        projectDataConditions.map((cond) => (
                          <div
                            key={cond.id}
                            className="flex items-center justify-between rounded-[2px] border border-border bg-card px-2 py-1 text-[11px]"
                          >
                            <span className="truncate font-medium text-foreground">{cond.name}</span>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {cond.field} {cond.operator} {cond.value}
                            </span>
                          </div>
                        ))
                      )}
                      {onOpenDataConditionsModal && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={disabled}
                          className="h-6 w-full rounded-[2px]"
                          onClick={onOpenDataConditionsModal}
                        >
                          <SlidersHorizontal data-icon="inline-start" aria-hidden="true" />
                          管理数据条件
                        </Button>
                      )}
                    </div>
                  </InspectorSection>

                  <InspectorSection
                    title="看板公共数据"
                    open={dataOpen}
                    onOpenChange={setDataOpen}
                    locked={dataLocked}
                    onToggleLock={() => setDataLocked((v) => !v)}
                    onReset={() => updateEffectiveDataSources([])}
                  >
                    <div className="flex flex-col gap-2 px-2.5 py-2">
                      {effectiveDataSources.length === 0 ? (
                        <div className="rounded-[2px] border border-dashed border-border py-2.5 text-center text-[11px] text-muted-foreground">
                          暂无公共数据，点击下方添加数据
                        </div>
                      ) : (
                        effectiveDataSources.map((ds) => (
                          <div
                            key={ds.id}
                            className="flex items-center justify-between gap-1.5 rounded-[2px] border border-border bg-card px-2 py-1.5 text-xs"
                          >
                            <span className="truncate font-medium text-foreground">{ds.name}</span>
                            <Badge variant="outline" className="h-4 px-1 text-[10px]">
                              {ds.connectorType ?? ds.type}
                            </Badge>
                          </div>
                        ))
                      )}
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={disabled || dataLocked}
                          className="h-6 flex-1 rounded-[2px] border-dashed"
                          onClick={() => onOpenDataSourceModal?.("add")}
                        >
                          <Database data-icon="inline-start" aria-hidden="true" />
                          添加数据
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="xs"
                          disabled={disabled}
                          className="h-6 rounded-[2px]"
                          onClick={() => onRefreshData?.()}
                        >
                          <RefreshCw data-icon="inline-start" aria-hidden="true" />
                          刷新数据
                        </Button>
                      </div>
                    </div>
                  </InspectorSection>
                </div>
              ) : (
                <>
                  {selectedLayer.media ? (
                    <InspectorSection
                      title="数据联动"
                      open={isWhaleDataOpen("media-linkage")}
                      onOpenChange={(open) => setWhaleDataOpen("media-linkage", open)}
                      onReset={() =>
                        onUpdateLayer(selectedLayer.id, {
                          widgetConfig: {
                            ...selectedLayer.widgetConfig,
                            linkageOut: false,
                            linkageIn: false,
                            linkageMode: "whitelist",
                            linkageField: "",
                          },
                        })
                      }
                    >
                      <FieldGroup className="gap-1.5 px-2.5 py-2">
                        <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                          <FieldLabel htmlFor="media-linkage-out" className="w-[112px] text-xs font-normal text-[var(--editor-text-regular)]">
                            联动其他组件
                          </FieldLabel>
                          <Switch
                            id="media-linkage-out"
                            size="sm"
                            checked={Boolean(selectedLayer.widgetConfig?.linkageOut)}
                            disabled={disabled || dataLocked}
                            aria-label="联动其他组件"
                            onCheckedChange={(linkageOut) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: { ...selectedLayer.widgetConfig, linkageOut },
                              })
                            }
                          />
                        </Field>
                        <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
                          <FieldLabel htmlFor="media-linkage-in" className="w-[112px] text-xs font-normal text-[var(--editor-text-regular)]">
                            受其他组件联动
                          </FieldLabel>
                          <Switch
                            id="media-linkage-in"
                            size="sm"
                            checked={Boolean(selectedLayer.widgetConfig?.linkageIn)}
                            disabled={disabled || dataLocked}
                            aria-label="受其他组件联动"
                            onCheckedChange={(linkageIn) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: { ...selectedLayer.widgetConfig, linkageIn },
                              })
                            }
                          />
                        </Field>
                      </FieldGroup>
                    </InspectorSection>
                  ) : null}
                  {selectedLayer.control || selectedLayer.media ? (
                    <InspectorSection
                      title="选中传递"
                      open={isWhaleDataOpen("control-selection")}
                      onOpenChange={(open) => setWhaleDataOpen("control-selection", open)}
                      onReset={() =>
                        onUpdateLayer(selectedLayer.id, {
                          widgetConfig: {
                            ...selectedLayer.widgetConfig,
                            selectionOut: false,
                            selectionIn: false,
                            selectionAdvanced: false,
                            selectionMode: "blacklist",
                          },
                        })
                      }
                    >
                      <div className="panel-body">
                        <PropertyRow
                          label="传递给其他组件"
                          tooltip={SHANHAIBI_TOOLTIPS.elementDataSelectionOut}
                          switchRow
                          disabled={disabled || dataLocked}
                        >
                          <Switch
                            size="sm"
                            checked={Boolean(selectedLayer.widgetConfig?.selectionOut)}
                            disabled={disabled || dataLocked}
                            aria-label="传递给其他组件"
                            onCheckedChange={(selectionOut) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: { ...selectedLayer.widgetConfig, selectionOut },
                              })
                            }
                          />
                        </PropertyRow>
                        <PropertyRow
                          label="接收其他组件传递"
                          tooltip={SHANHAIBI_TOOLTIPS.elementDataSelectionIn}
                          switchRow
                          disabled={disabled || dataLocked}
                        >
                          <Switch
                            size="sm"
                            checked={Boolean(selectedLayer.widgetConfig?.selectionIn)}
                            disabled={disabled || dataLocked}
                            aria-label="接收其他组件传递"
                            onCheckedChange={(selectionIn) =>
                              onUpdateLayer(selectedLayer.id, {
                                widgetConfig: { ...selectedLayer.widgetConfig, selectionIn },
                              })
                            }
                          />
                        </PropertyRow>
                        <PropertyRow label="高级设置" disabled={disabled || dataLocked}>
                          <div className="ml-auto">
                            <Switch
                              size="sm"
                              checked={Boolean(selectedLayer.widgetConfig?.selectionAdvanced)}
                              disabled={disabled || dataLocked}
                              aria-label="选中传递高级设置"
                              onCheckedChange={(selectionAdvanced) =>
                                onUpdateLayer(selectedLayer.id, {
                                  widgetConfig: { ...selectedLayer.widgetConfig, selectionAdvanced },
                                })
                              }
                            />
                          </div>
                        </PropertyRow>
                        {selectedLayer.widgetConfig?.selectionAdvanced ? (
                          <SubGroup title="传递组件选择 - 选中传递" defaultOpen>
                            <PropertyRow label="选择模式" disabled={disabled || dataLocked}>
                              <fieldset
                                aria-label="选中传递选择模式"
                                className="m-0 grid h-6 min-w-0 flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-[#383b42] bg-[#161719] p-0"
                              >
                                {(
                                  [
                                    ["blacklist", "黑名单模式"],
                                    ["whitelist", "白名单模式"],
                                  ] as const
                                ).map(([modeVal, modeLabel]) => {
                                  const active =
                                    (selectedLayer.widgetConfig?.selectionMode ?? "blacklist") === modeVal
                                  return (
                                    <button
                                      key={modeVal}
                                      type="button"
                                      disabled={disabled || dataLocked}
                                      aria-pressed={active}
                                      onClick={() =>
                                        onUpdateLayer(selectedLayer.id, {
                                          widgetConfig: {
                                            ...selectedLayer.widgetConfig,
                                            selectionMode: modeVal,
                                          },
                                        })
                                      }
                                      className={cn(
                                        "flex items-center justify-center text-[11px] transition-colors",
                                        active
                                          ? "bg-[#0e88ff] font-medium text-white"
                                          : "text-[#c7cbd1] hover:bg-[#26282e]",
                                      )}
                                    >
                                      {modeLabel}
                                    </button>
                                  )
                                })}
                              </fieldset>
                            </PropertyRow>
                          </SubGroup>
                        ) : null}
                      </div>
                    </InspectorSection>
                  ) : null}
                  {selectedLayer.media ? (
                    <InspectorSection
                      title="数据筛选"
                      open={isWhaleDataOpen("media-filter")}
                      onOpenChange={(open) => setWhaleDataOpen("media-filter", open)}
                      dimmed={
                        selectedLayer.widgetConfig?.dataFilterEnabled !== undefined
                          ? !selectedLayer.widgetConfig.dataFilterEnabled
                          : (selectedLayer.widgetConfig?.dataFilterMode ?? "no-condition") === "no-condition"
                      }
                      switchControl={{
                        checked:
                          selectedLayer.widgetConfig?.dataFilterEnabled !== undefined
                            ? Boolean(selectedLayer.widgetConfig.dataFilterEnabled)
                            : (selectedLayer.widgetConfig?.dataFilterMode ?? "no-condition") !== "no-condition",
                        disabled: disabled || dataLocked,
                        ariaLabel: "数据筛选开关",
                        onCheckedChange: (checked) =>
                          onUpdateLayer(selectedLayer.id, {
                            widgetConfig: {
                              ...selectedLayer.widgetConfig,
                              dataFilterEnabled: checked,
                              dataFilterMode: checked
                                ? selectedLayer.widgetConfig?.dataFilterMode && selectedLayer.widgetConfig.dataFilterMode !== "no-condition"
                                  ? selectedLayer.widgetConfig.dataFilterMode
                                  : "data-row"
                                : "no-condition",
                            },
                          }),
                      }}
                      onReset={() =>
                        onUpdateLayer(selectedLayer.id, {
                          widgetConfig: {
                            ...selectedLayer.widgetConfig,
                            dataFilterEnabled: false,
                            dataFilterMode: "no-condition",
                          },
                        })
                      }
                    >
                      <DataFilterConfigFields
                        widgetConfig={selectedLayer.widgetConfig}
                        dataSources={effectiveDataSources ?? []}
                        dataConditions={projectDataConditions ?? []}
                        disabled={disabled || dataLocked}
                        modeAriaLabel="筛选方式"
                        onPatch={(patch) =>
                          onUpdateLayer(selectedLayer.id, {
                            widgetConfig: {
                              ...selectedLayer.widgetConfig,
                              ...patch,
                            },
                          })
                        }
                      />
                    </InspectorSection>
                  ) : null}
                <InspectorSection
                  title="数据条件字段"
                  open={isWhaleDataOpen("layer-condition-fields")}
                  onOpenChange={(open) => setWhaleDataOpen("layer-condition-fields", open)}
                  onReset={() =>
                    onUpdateLayer(selectedLayer.id, {
                      widgetConfig: {
                        ...selectedLayer.widgetConfig,
                        dataConditionField: "",
                      },
                    })
                  }
                >
                  <div className="flex flex-col gap-1.5 px-2.5 py-2">
                    <Input
                      value={selectedLayer.widgetConfig?.dataConditionField ?? ""}
                      disabled={disabled || dataLocked}
                      aria-label="组件数据条件字段"
                      placeholder="拖入或输入数据条件字段（逗号分隔）"
                      className="h-6 rounded-[2px] px-1.5 text-xs"
                      onChange={(e) =>
                        onUpdateLayer(selectedLayer.id, {
                          widgetConfig: {
                            ...selectedLayer.widgetConfig,
                            dataConditionField: e.target.value,
                          },
                        })
                      }
                    />
                    {conditionFieldOptions.tableFields.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {conditionFieldOptions.tableFields.slice(0, 8).map((field) => (
                          <button
                            key={field}
                            type="button"
                            disabled={disabled || dataLocked}
                            onClick={() => {
                              const prev = (selectedLayer.widgetConfig?.dataConditionField ?? "")
                                .split(/[,，\n]/)
                                .map((s) => s.trim())
                                .filter(Boolean)
                              if (!prev.includes(field)) {
                                onUpdateLayer(selectedLayer.id, {
                                  widgetConfig: {
                                    ...selectedLayer.widgetConfig,
                                    dataConditionField: [...prev, field].join(", "),
                                  },
                                })
                              }
                            }}
                            className="rounded-[2px] border border-border bg-secondary/40 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:border-primary hover:text-primary"
                          >
                            + {field}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {onOpenDataConditionsModal ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={disabled}
                        className="h-6 w-full rounded-[2px]"
                        onClick={onOpenDataConditionsModal}
                      >
                        <SlidersHorizontal data-icon="inline-start" aria-hidden="true" />
                        数据条件
                      </Button>
                    ) : null}
                  </div>
                </InspectorSection>
                <InspectorSection
                  title={
                    (selectedLayer.media || selectedLayer.category === "text") &&
                    Object.keys(activeOptionRoleMeta?.relatedFields ?? {}).length > 0
                      ? "字段绑定"
                      : "动态数据字段"
                  }
                  open={dataOpen}
                  onOpenChange={setDataOpen}
                  locked={dataLocked}
                  onToggleLock={() => setDataLocked((v) => !v)}
                  onReset={() => updateLayerFieldMappings(() => [])}
                >
                  <div className="flex flex-col gap-2.5 px-2.5 py-2">
                    {selectedLayer.media && (
                      <div className="flex items-center gap-1.5 rounded-[2px] border border-border bg-card px-2 py-1.5">
                        <span className="min-w-0 flex-1 text-[11px] text-muted-foreground">
                          媒体地址绑定：源字段值将替换组件媒体地址{selectedLayer.media.kind === "carousel" || selectedLayer.media.kind === "carouselVideo" ? "（多行记录自动聚合为轮播地址列表）" : ""}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={disabled || dataLocked}
                          className="h-6 shrink-0 rounded-[2px] px-2 text-[11px]"
                          onClick={() =>
                            updateLayerFieldMappings((prev) => [
                              ...prev,
                              {
                                id: makeLocalId("map"),
                                sourceId: allAvailableSourceFields[0]?.sourceId,
                                tableId: allAvailableSourceFields[0]?.tableId,
                                sourceField: allAvailableSourceFields[0]?.token ?? "",
                                targetProp: "media.srcs",
                                defaultValue: "",
                              },
                            ])
                          }
                        >
                          绑定媒体地址
                        </Button>
                      </div>
                    )}

                    {(selectedLayer.presetId === "text-table" ||
                      selectedLayer.presetId === "text-table-index" ||
                      selectedLayer.presetId === "text-report" ||
                      selectedLayer.presetId === "text-word-cloud") && (() => {
                      const binding = stateResolvedLayer?.widgetConfig?.dataBinding
                      const boundSource = effectiveDataSources.find((d) => d.id === binding?.sourceId)
                      const boundTables = boundSource?.tables ?? []
                      const activeTbl =
                        boundTables.find((t) => t.id === binding?.tableId || t.name === binding?.tableId) ??
                        boundTables[0]
                      const tblCols = (() => {
                        const set = new Set<string>()
                        if (Array.isArray(activeTbl?.columns)) {
                          for (const c of activeTbl.columns) {
                            const n = typeof c === "string" ? c : (c as { name?: string })?.name
                            if (n) set.add(n)
                          }
                        }
                        for (const r of activeTbl?.rows ?? []) {
                          if (r && typeof r === "object") {
                            for (const k of Object.keys(r as Record<string, unknown>)) set.add(k)
                          }
                        }
                        return [...set]
                      })()
                      const patchBinding = (
                        patch: Partial<NonNullable<WidgetConfig["dataBinding"]>>,
                      ) => {
                        handleStateAwareUpdateLayer(selectedLayer.id, {
                          widgetConfig: {
                            ...(stateResolvedLayer?.widgetConfig ?? selectedLayer.widgetConfig),
                            dataBinding: {
                              ...binding,
                              ...patch,
                            },
                          },
                        })
                      }
                      return (
                        <div className="flex flex-col gap-1.5 rounded-[2px] border border-border bg-card p-2">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-medium text-foreground">
                              {selectedLayer.presetId === "text-word-cloud"
                                ? "词云外部数据表绑定"
                                : "表格外部数据表绑定"}
                            </span>
                            {binding?.sourceId ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={disabled || dataLocked}
                                className="h-5 px-1.5 text-[10px] text-muted-foreground"
                                onClick={() =>
                                  handleStateAwareUpdateLayer(selectedLayer.id, {
                                    widgetConfig: {
                                      ...(stateResolvedLayer?.widgetConfig ?? selectedLayer.widgetConfig),
                                      dataBinding: undefined,
                                    },
                                  })
                                }
                              >
                                解绑
                              </Button>
                            ) : null}
                          </div>
                          <Select
                            value={binding?.sourceId || "__none__"}
                            disabled={disabled || dataLocked}
                            onValueChange={(val) => {
                              if (val === "__none__") {
                                handleStateAwareUpdateLayer(selectedLayer.id, {
                                  widgetConfig: {
                                    ...(stateResolvedLayer?.widgetConfig ?? selectedLayer.widgetConfig),
                                    dataBinding: undefined,
                                  },
                                })
                                return
                              }
                              const ds = effectiveDataSources.find((d) => d.id === val)
                              const firstTbl = ds?.tables?.[0]
                              const firstCols = firstTbl?.rows?.[0]
                                ? Object.keys(firstTbl.rows[0] as Record<string, unknown>)
                                : (firstTbl?.columns ?? []).map((c) =>
                                    typeof c === "string" ? c : String((c as { name?: string })?.name ?? ""),
                                  )
                              patchBinding({
                                sourceId: val,
                                tableId: firstTbl?.id,
                                columns: undefined,
                                ...(selectedLayer.presetId === "text-word-cloud"
                                  ? {
                                      wordField: firstCols[0] ?? "",
                                      weightField: firstCols[1] ?? "",
                                    }
                                  : {}),
                              })
                            }}
                          >
                            <SelectTrigger
                              aria-label="绑定外部数据源"
                              className="h-6 w-full rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                            >
                              <SelectValue placeholder="选择公共数据源..." />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none__" className="text-xs">不绑定（使用静态数据）</SelectItem>
                              {effectiveDataSources.map((ds) => (
                                <SelectItem key={ds.id} value={ds.id} className="text-xs">
                                  {ds.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {boundTables.length > 1 && (
                            <Select
                              value={activeTbl?.id ?? ""}
                              disabled={disabled || dataLocked}
                              onValueChange={(tid) => {
                                const nextTbl = boundTables.find((t) => t.id === tid)
                                const nextCols = nextTbl?.rows?.[0]
                                  ? Object.keys(nextTbl.rows[0] as Record<string, unknown>)
                                  : []
                                patchBinding({
                                  tableId: tid,
                                  columns: undefined,
                                  ...(selectedLayer.presetId === "text-word-cloud"
                                    ? {
                                        wordField: nextCols[0] ?? "",
                                        weightField: nextCols[1] ?? "",
                                      }
                                    : {}),
                                })
                              }}
                            >
                              <SelectTrigger
                                aria-label="绑定数据表或工作表"
                                className="h-6 w-full rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                              >
                                <SelectValue placeholder="选择数据表 / Sheet" />
                              </SelectTrigger>
                              <SelectContent>
                                {boundTables.map((t) => (
                                  <SelectItem key={t.id} value={t.id} className="text-xs">
                                    {t.name}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                          {selectedLayer.presetId === "text-word-cloud" && tblCols.length > 0 && (
                            <div className="grid grid-cols-2 gap-1.5">
                              <Select
                                value={binding?.wordField || tblCols[0] || ""}
                                disabled={disabled || dataLocked}
                                onValueChange={(v) => patchBinding({ wordField: v })}
                              >
                                <SelectTrigger
                                  aria-label="词集字段"
                                  className="h-6 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                                >
                                  <SelectValue placeholder="词集字段" />
                                </SelectTrigger>
                                <SelectContent>
                                  {tblCols.map((col) => (
                                    <SelectItem key={col} value={col} className="text-xs">
                                      词: {col}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <Select
                                value={binding?.weightField || tblCols[1] || ""}
                                disabled={disabled || dataLocked}
                                onValueChange={(v) => patchBinding({ weightField: v })}
                              >
                                <SelectTrigger
                                  aria-label="词频字段"
                                  className="h-6 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                                >
                                  <SelectValue placeholder="词频字段" />
                                </SelectTrigger>
                                <SelectContent>
                                  {tblCols.map((col) => (
                                    <SelectItem key={col} value={col} className="text-xs">
                                      频: {col}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          )}
                        </div>
                      )
                    })()}

                    {fieldMappings.map((mapping) => (
                      <div
                        key={mapping.id}
                        className="flex flex-col gap-1.5 rounded-[2px] border border-border bg-card p-2"
                      >
                        <div className="flex items-center gap-1">
                          <Input
                            value={mapping.sourceField}
                            disabled={disabled || dataLocked}
                            placeholder="源字段 (如 数据源.表.列)"
                            aria-label="映射源字段"
                            className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                            onChange={(event) => {
                              const sourceField = event.target.value
                              const matched = allAvailableSourceFields.find(
                                (f) => f.token === sourceField || f.fieldName === sourceField,
                              )
                              updateLayerFieldMappings((prev) =>
                                prev.map((m) =>
                                  m.id === mapping.id
                                    ? {
                                        ...m,
                                        sourceField,
                                        sourceId: matched?.sourceId ?? m.sourceId,
                                        tableId: matched?.tableId ?? m.tableId,
                                      }
                                    : m,
                                ),
                              )
                            }}
                          />
                          {allAvailableSourceFields.length > 0 && (
                            <Popover>
                              <PopoverTrigger asChild>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="icon-xs"
                                  disabled={disabled || dataLocked}
                                  title="从公共数据源选择字段"
                                  aria-label="选择数据源字段"
                                  className="size-6 shrink-0 rounded-[2px]"
                                >
                                  <ExternalLink className="size-3" aria-hidden="true" />
                                </Button>
                              </PopoverTrigger>
                              <PopoverContent align="end" className="w-56 p-1">
                                <div className="flex max-h-48 flex-col overflow-y-auto">
                                  {allAvailableSourceFields.map((f) => (
                                    <button
                                      key={`${f.sourceId}:${f.tableId ?? f.tableName ?? ""}:${f.fieldName}`}
                                      type="button"
                                      onClick={() =>
                                        updateLayerFieldMappings((prev) =>
                                          prev.map((m) =>
                                            m.id === mapping.id
                                              ? {
                                                  ...m,
                                                  sourceField: f.token,
                                                  sourceId: f.sourceId,
                                                  tableId: f.tableId,
                                                }
                                              : m,
                                          ),
                                        )
                                      }
                                      className="flex items-center justify-between rounded-[2px] px-2 py-1 text-left text-xs hover:bg-secondary"
                                    >
                                      <span className="truncate">{f.token}</span>
                                      <span className="ml-2 shrink-0 font-mono text-[10px] text-muted-foreground">
                                        {String(f.sampleVal ?? "")}
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              </PopoverContent>
                            </Popover>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={disabled || dataLocked}
                            aria-label="删除字段映射"
                            onClick={() =>
                              updateLayerFieldMappings((prev) =>
                                prev.filter((m) => m.id !== mapping.id),
                              )
                            }
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <Input
                            value={mapping.targetProp}
                            disabled={disabled || dataLocked}
                            placeholder="绑定属性 (如 value/title/media.srcs)"
                            aria-label="映射目标属性"
                            list={`dt-target-props-${selectedLayer.id}`}
                            className="h-6 rounded-[2px] px-1.5 text-xs"
                            onChange={(event) => {
                              const targetProp = event.target.value
                              updateLayerFieldMappings((prev) =>
                                prev.map((m) =>
                                  m.id === mapping.id ? { ...m, targetProp } : m,
                                ),
                              )
                            }}
                          />
                          <Input
                            value={mapping.defaultValue ?? ""}
                            disabled={disabled || dataLocked}
                            placeholder="默认值"
                            aria-label="映射默认值"
                            className="h-6 rounded-[2px] px-1.5 text-xs"
                            onChange={(event) => {
                              const defaultValue = event.target.value
                              updateLayerFieldMappings((prev) =>
                                prev.map((m) =>
                                  m.id === mapping.id ? { ...m, defaultValue } : m,
                                ),
                              )
                            }}
                          />
                        </div>
                      </div>
                    ))}
                    <datalist id={`dt-target-props-${selectedLayer.id}`}>
                      {selectedLayer.media ? (
                        <>
                          <option value="media.srcs">媒体地址</option>
                          <option value="image-selected">选中图片</option>
                          <option value="contrast">对比度</option>
                          <option value="saturate">饱和度</option>
                          <option value="brightness">亮度</option>
                        </>
                      ) : (
                        <>
                          <option value="value">数值</option>
                          <option value="title">标题</option>
                          <option value="unit">单位</option>
                          <option value="trend">变化幅度</option>
                          <option value="content">文本内容</option>
                          <option value="text">文本</option>
                          <option value="color">文字颜色</option>
                          <option value="fontSize">字号</option>
                        </>
                      )}
                    </datalist>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={disabled || dataLocked}
                      className="h-7 w-full rounded-[2px] border-dashed"
                      onClick={() => {
                        const defaultTarget = selectedLayer.media
                          ? "media.srcs"
                          : selectedLayer.presetId === "text-metric" ||
                              selectedLayer.presetId === "text-flip-counter" ||
                              selectedLayer.presetId === "text-change-up" ||
                              selectedLayer.presetId === "text-change-down"
                            ? "value"
                            : "content"
                        updateLayerFieldMappings((prev) => [
                          ...prev,
                          {
                            id: makeLocalId("field"),
                            sourceId: allAvailableSourceFields[0]?.sourceId,
                            tableId: allAvailableSourceFields[0]?.tableId,
                            sourceField: allAvailableSourceFields[0]?.token ?? "value",
                            targetProp: defaultTarget,
                            defaultValue: "",
                          },
                        ])
                      }}
                    >
                      <Plus data-icon="inline-start" aria-hidden="true" />
                      添加字段映射
                    </Button>
                  </div>
                </InspectorSection>
                {(selectedLayer.media || selectedLayer.category === "text" || selectedLayer.control) ? (
                  <InspectorSection
                    title="看板公共数据"
                    open={isWhaleDataOpen("media-public-data")}
                    onOpenChange={(open) => setWhaleDataOpen("media-public-data", open)}
                    onReset={() => updateEffectiveDataSources([])}
                  >
                    <div className="flex flex-col gap-2 px-2.5 py-2">
                      <div className="grid grid-cols-2 overflow-hidden rounded-[2px] border border-border text-[11px]">
                        <span className="bg-primary/15 px-2 py-1 text-center font-medium text-primary">看板公共数据</span>
                        <span className="bg-card px-2 py-1 text-center text-muted-foreground">组件自有数据</span>
                      </div>
                      {effectiveDataSources.length === 0 ? (
                        <div className="rounded-[2px] border border-dashed border-border py-2.5 text-center text-[11px] text-muted-foreground">
                          暂无公共数据，点击下方添加数据
                        </div>
                      ) : (
                        effectiveDataSources.map((ds) => (
                          <div
                            key={ds.id}
                            className="flex items-center justify-between gap-1.5 rounded-[2px] border border-border bg-card px-2 py-1.5 text-xs"
                          >
                            <span className="truncate font-medium text-foreground">{ds.name}</span>
                            <Badge variant="outline" className="h-4 px-1 text-[10px]">
                              {ds.connectorType ?? ds.type}
                            </Badge>
                          </div>
                        ))
                      )}
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={disabled || dataLocked}
                          className="h-6 flex-1 rounded-[2px] border-dashed"
                          onClick={() => onOpenDataSourceModal?.("add")}
                        >
                          <Database data-icon="inline-start" aria-hidden="true" />
                          添加数据
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="xs"
                          disabled={disabled}
                          className="h-6 rounded-[2px]"
                          onClick={() => onRefreshData?.()}
                        >
                          <RefreshCw data-icon="inline-start" aria-hidden="true" />
                          刷新数据
                        </Button>
                      </div>
                    </div>
                  </InspectorSection>
                ) : null}
                </>
              )}
            </TabsContent>
            ) : null}

            <TabsContent
              value="code"
              className="flex w-full min-w-0 flex-col gap-px overflow-x-hidden bg-background text-xs"
            >
              <InspectorSection
                title="二次开发"
                open={codeOpen}
                onOpenChange={setCodeOpen}
                locked={codeLocked}
                onToggleLock={() => setCodeLocked((v) => !v)}
                onReset={() => {
                  persistScripts(() => [])
                }}
                headerAction={
                  <div className="flex items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="选项卡布局"
                      title="选项卡布局"
                      className={cn(effectiveCodeLayout === "tabs" && "text-primary")}
                      onClick={() => updateCodeLayout("tabs")}
                    >
                      <LayoutGrid aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="列表布局"
                      title="列表布局"
                      className={cn(effectiveCodeLayout === "list" && "text-primary")}
                      onClick={() => updateCodeLayout("list")}
                    >
                      <List aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={disabled || codeLocked || scripts.length === 0}
                      aria-label="清理脚本"
                      title="清理"
                      onClick={() => {
                        persistScripts(() => [])
                        setActiveScriptIdx(0)
                      }}
                    >
                      <Eraser aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={disabled || codeLocked}
                      aria-label="添加脚本"
                      title="添加脚本"
                      onClick={() => handleAddScript()}
                    >
                      <Plus aria-hidden="true" />
                    </Button>
                    {isChartCode ? (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          disabled={disabled || codeLocked || scripts.length === 0}
                          aria-label="复制脚本配置"
                          title="复制脚本配置"
                          onClick={handleCopyChartScript}
                        >
                          <Copy aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          disabled={disabled || codeLocked || scripts.length === 0}
                          aria-label="删除当前脚本配置"
                          title="删除"
                          onClick={() => {
                            const active = scripts[Math.min(activeScriptIdx, scripts.length - 1)]
                            if (active) handleRemoveScript(active.id)
                          }}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </>
                    ) : null}
                  </div>
                }
              >
                <div className="flex flex-col gap-2 px-2.5 py-2">
                  <div className="flex items-center gap-1.5">
                    <span className="shrink-0 text-[11px] text-muted-foreground">官方模板</span>
                    <Select
                      value="__pick__"
                      disabled={disabled || codeLocked}
                      onValueChange={(tplId) => {
                        if (!tplId || tplId === "__pick__") return
                        const tpl = OFFICIAL_LUA54_SCRIPT_TEMPLATES.find((t) => t.id === tplId)
                        if (!tpl) return
                        const newEntry: DevScriptEntry = {
                          id: makeLocalId("script"),
                          name: tpl.name.replace(/^\[Lua 5\.4\]\s*/, ""),
                          enabled: true,
                          hook: tpl.hook,
                          code: tpl.code,
                        }
                        persistScripts((prev) => {
                          const next = [...prev, newEntry]
                          setActiveScriptIdx(next.length - 1)
                          return next
                        })
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="插入官方二开模板"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-[11px] data-[size=sm]:h-6"
                      >
                        <SelectValue placeholder="一键添加官方二开示例脚本..." />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectGroup>
                          <SelectItem value="__pick__" className="text-xs">
                            一键添加官方二开示例脚本...
                          </SelectItem>
                        </SelectGroup>
                        {(["入门基础", "图表与数据", "交互与网络", "3D 孪生"] as const).map(
                          (cat) => {
                            const items = OFFICIAL_LUA54_SCRIPT_TEMPLATES.filter(
                              (t) => (t.category ?? "入门基础") === cat,
                            )
                            if (items.length === 0) return null
                            return (
                              <SelectGroup key={cat}>
                                <SelectLabel className="px-2 py-1 text-[10px] text-muted-foreground">
                                  {cat}
                                </SelectLabel>
                                {items.map((tpl) => (
                                  <SelectItem key={tpl.id} value={tpl.id} className="text-xs">
                                    {tpl.name}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            )
                          },
                        )}
                      </SelectContent>
                    </Select>
                  </div>

                  {scripts.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 rounded-[2px] border border-dashed border-border px-2 py-3.5 text-center text-xs text-muted-foreground">
                      <span>未设置，请点击右上角加号添加</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={disabled || codeLocked}
                        aria-label="新建 Lua 5.4 脚本"
                        className="h-6 rounded-[2px] px-2 text-[11px] text-foreground"
                        onClick={() =>
                          handleAddScript(DEFAULT_LUA54_EXTENSION_TEMPLATE)
                        }
                      >
                        <Plus aria-hidden="true" />
                        新建 Lua 5.4 脚本
                      </Button>
                      <div className="flex w-full flex-col gap-1 pt-1">
                        <span className="text-[10px] text-muted-foreground">或一键载入常用场景模板：</span>
                        <div className="grid grid-cols-2 gap-1">
                          {(isTwin3dMode
                            ? [
                                { id: "lua54-ext-lifecycle", label: "生命周期" },
                                { id: "lua54-ext-custom-props", label: "自定义面板" },
                                { id: "lua54-iot-alarm-linkage", label: "IoT 告警" },
                                { id: "lua54-ext-advanced", label: "3D 克隆通信" },
                              ]
                            : isChartCode
                              ? [
                                  { id: "lua54-ext-echarts", label: "ECharts 二开" },
                                  { id: "lua54-ext-data-linkage", label: "数据与联动" },
                                  { id: "lua54-ext-custom-props", label: "自定义面板" },
                                  { id: "lua54-ext-events", label: "鼠标事件" },
                                ]
                              : selectedLayer?.kit?.widgetType === "widget.basic.iframe"
                                ? [
                                    { id: "lua54-ext-iframe-bridge", label: "iFrame 通信" },
                                    { id: "lua54-ext-custom-props", label: "自定义面板" },
                                    { id: "lua54-ext-events", label: "鼠标事件" },
                                    { id: "lua54-ext-fetch-url", label: "请求 URL" },
                                  ]
                                : [
                                    { id: "lua54-ext-lifecycle", label: "生命周期" },
                                    { id: "lua54-ext-custom-props", label: "自定义面板" },
                                    { id: "lua54-ext-events", label: "鼠标事件" },
                                    { id: "lua54-ext-fetch-url", label: "请求 URL" },
                                  ]
                          ).map((starter) => (
                            <Button
                              key={starter.id}
                              type="button"
                              variant="secondary"
                              size="xs"
                              disabled={disabled || codeLocked}
                              className="h-6 rounded-[2px] px-1.5 text-[10px]"
                              onClick={() => {
                                const tpl = OFFICIAL_LUA54_SCRIPT_TEMPLATES.find(
                                  (t) => t.id === starter.id,
                                )
                                if (!tpl) return
                                const entry: DevScriptEntry = {
                                  id: makeLocalId("script"),
                                  name: starter.label,
                                  enabled: true,
                                  hook: tpl.hook,
                                  code: tpl.code,
                                }
                                persistScripts((prev) => {
                                  const next = [...prev, entry]
                                  setActiveScriptIdx(next.length - 1)
                                  return next
                                })
                              }}
                            >
                              {starter.label}
                            </Button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      {effectiveCodeLayout === "tabs" ? (
                        <div className="flex flex-wrap gap-1 border-b border-border pb-1.5">
                          {scripts.map((s, idx) => (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => setActiveScriptIdx(idx)}
                              className={cn(
                                "rounded-[2px] border px-2 py-0.5 text-[11px]",
                                Math.min(activeScriptIdx, scripts.length - 1) === idx
                                  ? "border-primary bg-primary/15 text-primary"
                                  : "border-border bg-card text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {s.name}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {(effectiveCodeLayout === "tabs"
                        ? [scripts[Math.min(activeScriptIdx, scripts.length - 1)]!]
                        : scripts
                      ).map((script) => {
                        const syntaxError =
                          validateExtensionScriptSyntax(script.code) ??
                          luaSyntaxErrors[script.id] ??
                          null
                        const isCesiumMainCamera = isTwin3dMode
                          ? isSceneMainCameraCesium(scene.sceneSettings, scene.cameras)
                          : isSceneMainCameraCesium(
                              selectedLayer?.twinScene?.sceneSettings ?? scene.sceneSettings,
                              selectedLayer?.twinScene?.cameras ?? scene.cameras,
                            )
                        const showCesiumCameraGuard =
                          !isCesiumMainCamera &&
                          detectCesiumCameraApiCall(script.code)
                        return (
                        <div
                          key={script.id}
                          className="flex flex-col gap-1.5 rounded-[2px] border border-border bg-card p-2"
                        >
                          <div className="flex items-center gap-1">
                            <Input
                              value={script.name}
                              disabled={disabled || codeLocked}
                              aria-label="脚本名称"
                              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                              onChange={(event) => {
                                const name = event.target.value
                                persistScripts((prev) =>
                                  prev.map((s) => (s.id === script.id ? { ...s, name } : s))
                                )
                              }}
                            />
                            <div className="flex shrink-0 items-center gap-1">
                              <span className="text-[11px] text-muted-foreground">是否启用</span>
                              <Switch
                                size="sm"
                                checked={script.enabled}
                                disabled={disabled || codeLocked}
                                aria-label={`启用${script.name}`}
                                onCheckedChange={(enabled) => {
                                  persistScripts((prev) =>
                                    prev.map((s) => (s.id === script.id ? { ...s, enabled } : s)),
                                  )
                                  dispatchLuaExtensionEvent("dt:lua-ext-enabled", {
                                    scriptId: script.id,
                                    enabled,
                                  })
                                }}
                              />
                            </div>
                          </div>

                          <ChartScriptFilePicker
                            key={`${targetId}:${script.id}`}
                            projectId={projectId}
                            script={script}
                            disabled={disabled || codeLocked}
                            onSeedFile={onSeedBehaviorFile}
                            onCreateFile={() => handleCreateScriptFile(script)}
                            onEditCode={() => setEditingScriptId(script.id)}
                            onReloadScript={() => triggerScriptReload(script)}
                            onChange={(next) =>
                              persistScripts((prev) =>
                                prev.map((item) => (item.id === next.id ? next : item)),
                              )
                            }
                          />

                          {!isChartCode ? (
                            <div className="flex items-center gap-1.5">
                              <span className="shrink-0 text-[11px] text-muted-foreground">
                                时机
                              </span>
                              <Select
                                value={script.hook ?? "mounted"}
                                disabled={disabled || codeLocked}
                                onValueChange={(hook) =>
                                  persistScripts((prev) =>
                                    prev.map((s) =>
                                      s.id === script.id
                                        ? { ...s, hook: hook as DevScriptHook }
                                        : s,
                                    ),
                                  )
                                }
                              >
                                <SelectTrigger
                                  size="sm"
                                  aria-label="脚本生命周期时机"
                                  className="h-6 min-w-0 flex-1 rounded-[2px] text-[11px] data-[size=sm]:h-6"
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent position="popper" align="end">
                                  <SelectGroup>
                                    {DEV_SCRIPT_HOOK_OPTIONS.map((opt) => (
                                      <SelectItem key={opt.value} value={opt.value} className="text-xs">
                                        {opt.label}
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                </SelectContent>
                              </Select>
                            </div>
                          ) : null}

                          <div
                            data-testid="lua-code-quick-bar"
                            className="flex items-center justify-between gap-1 pt-0.5"
                          >
                            <div className="flex min-w-0 items-center gap-1">
                              <span className="text-[10px] text-muted-foreground">
                                Lua 5.4 代码
                              </span>
                              {!script.enabled ? (
                                <span className="rounded-[2px] border border-amber-500/40 bg-amber-500/15 px-1 text-[9px] text-amber-300">
                                  已禁用
                                </span>
                              ) : null}
                            </div>
                            <div className="flex items-center gap-0.5">
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={disabled || codeLocked}
                                title={
                                  script.enabled
                                    ? "立即重载并运行当前脚本"
                                    : "脚本当前已禁用，开启「是否启用」后可运行"
                                }
                                aria-label="重载并运行脚本"
                                className={cn(
                                  "h-5 gap-1 rounded-[2px] px-1.5 text-[10px]",
                                  script.enabled
                                    ? "text-emerald-400 hover:text-emerald-300"
                                    : "text-amber-400/90 hover:text-amber-300",
                                )}
                                onClick={() => triggerScriptReload(script)}
                              >
                                <Play className="size-2.5" aria-hidden="true" />
                                重载
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                title="打开调试窗查看二次开发输出"
                                aria-label="查看调试输出"
                                className="h-5 gap-1 rounded-[2px] px-1.5 text-[10px]"
                                onClick={() =>
                                  dispatchLuaExtensionEvent("dt:open-debug-panel", {
                                    channel: "dev",
                                  })
                                }
                              >
                                <Terminal className="size-2.5" aria-hidden="true" />
                                输出
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={disabled || codeLocked}
                                title="在弹窗大编辑器中编辑（含模板、代码片段与 API 速查）"
                                aria-label="大屏编辑代码"
                                className="h-5 gap-1 rounded-[2px] px-1.5 text-[10px]"
                                onClick={() => setEditingScriptId(script.id)}
                              >
                                <Maximize2 className="size-2.5" aria-hidden="true" />
                                放大
                              </Button>
                            </div>
                          </div>

                          {reloadFeedback?.scriptId === script.id ? (
                            <output
                              data-testid="lua-reload-feedback"
                              className={cn(
                                "flex items-center justify-between gap-1.5 rounded-[2px] border px-1.5 py-1 text-[10px]",
                                reloadFeedback.tone === "warn"
                                  ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                                  : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
                              )}
                            >
                              <span className="min-w-0 truncate">{reloadFeedback.text}</span>
                              {reloadFeedback.tone === "warn" && !script.enabled ? (
                                <button
                                  type="button"
                                  disabled={disabled || codeLocked}
                                  className="shrink-0 rounded-[2px] border border-amber-400/50 bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
                                  onClick={() => {
                                    persistScripts((prev) =>
                                      prev.map((s) =>
                                        s.id === script.id ? { ...s, enabled: true } : s,
                                      ),
                                    )
                                    dispatchLuaExtensionEvent("dt:lua-ext-enabled", {
                                      scriptId: script.id,
                                      enabled: true,
                                    })
                                    dispatchLuaExtensionEvent("dt:lua-ext-reload", {
                                      announce: true,
                                      scriptName: script.name,
                                      scriptEnabled: true,
                                    })
                                    setReloadFeedback({
                                      scriptId: script.id,
                                      tone: "success",
                                      text: "已启用并重新运行",
                                    })
                                  }}
                                >
                                  启用并运行
                                </button>
                              ) : null}
                            </output>
                          ) : null}

                          {syntaxError && (
                            <Alert variant="destructive" className="py-1.5">
                              <CircleAlert aria-hidden="true" />
                              <AlertTitle className="text-[11px]">
                                脚本语法错误 (SyntaxError)
                              </AlertTitle>
                              <AlertDescription className="text-[11px]">
                                {`语法解析失败: ${syntaxError}`}
                              </AlertDescription>
                            </Alert>
                          )}

                          {(() => {
                            const customPropDefs = extractExtensionCustomPropertyDefs(
                              script.code,
                            )
                            if (customPropDefs.length === 0) {
                              if (isChartCode && script.fileName?.trim()) {
                                return (
                                  <div className="rounded-[2px] border border-border/80 bg-background/60 px-2 py-1.5 text-[11px] text-muted-foreground">
                                    自定义设置项({script.fileName.trim()})
                                  </div>
                                )
                              }
                              return null
                            }
                            const customPropsExpanded =
                              collapsedCustomPropsByScriptId[script.id] !== true
                            let parsedSettings: Record<string, unknown> = {}
                            if (script.settingsJson) {
                              try {
                                const raw = JSON.parse(script.settingsJson) as unknown
                                if (raw && typeof raw === "object" && !Array.isArray(raw)) {
                                  parsedSettings = raw as Record<string, unknown>
                                }
                              } catch {
                                // ignore invalid settingsJson
                              }
                            }
                            const updateCustomPropValue = (propName: string, nextVal: unknown) => {
                              updateScriptCustomProp(script.id, propName, nextVal)
                            }
                            const elementTargetOptions: Array<{ value: string; label: string }> = []
                            for (const c of scene.cuboids ?? []) {
                              if (!isTwin3dMode && c.id === selectedLayer?.id) continue
                              elementTargetOptions.push({
                                value: c.id,
                                label: c.name ?? c.id,
                              })
                            }
                            if (isTwin3dMode) {
                              for (const n of scene.nodes ?? []) {
                                if (
                                  n.id.startsWith("__cam_meta_") ||
                                  n.id === "__scene_meta__" ||
                                  n.id === "__sky_meta__" ||
                                  n.id === activeTwinNodeId
                                ) {
                                  continue
                                }
                                elementTargetOptions.push({
                                  value: n.id,
                                  label: `[3D] ${n.name || n.id}`,
                                })
                              }
                            } else {
                              for (const c of scene.cuboids ?? []) {
                                const ed = c as EditableLayer
                                for (const n of ed.twinScene?.nodes ?? []) {
                                  if (
                                    n.id.startsWith("__cam_meta_") ||
                                    n.id === "__scene_meta__" ||
                                    n.id === "__sky_meta__"
                                  ) {
                                    continue
                                  }
                                  elementTargetOptions.push({
                                    value: `${c.id}::${n.id}`,
                                    label: `[${c.name || "鲸孪生"}] ${n.name || n.id}`,
                                  })
                                }
                              }
                            }
                            return (
                              <div
                                data-testid="extension-custom-props-panel"
                                className="flex flex-col gap-1.5 rounded-[2px] border border-border/80 bg-background/60 p-2"
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <button
                                    type="button"
                                    aria-expanded={customPropsExpanded}
                                    aria-label="展开或折叠自定义设置项"
                                    onClick={() =>
                                      setCollapsedCustomPropsByScriptId((prev) => ({
                                        ...prev,
                                        [script.id]: customPropsExpanded,
                                      }))
                                    }
                                    className="flex min-w-0 flex-1 items-center gap-1 rounded-[2px] py-0.5 text-left text-[11px] font-medium text-foreground hover:text-primary"
                                  >
                                    {customPropsExpanded ? (
                                      <ChevronDown
                                        className="size-3 shrink-0 text-muted-foreground"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <ChevronRight
                                        className="size-3 shrink-0 text-muted-foreground"
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span className="truncate">
                                      {script.fileName?.trim()
                                        ? `自定义设置项(${script.fileName.trim()})`
                                        : "自定义设置项"}
                                    </span>
                                    <span className="shrink-0 rounded-[2px] bg-secondary/70 px-1 text-[9px] font-normal text-muted-foreground">
                                      {`${customPropDefs.length} 项`}
                                    </span>
                                  </button>
                                  {Object.keys(parsedSettings).length > 0 ? (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-xs"
                                      disabled={disabled || codeLocked}
                                      title="重置自定义属性为脚本默认值"
                                      aria-label="重置自定义属性"
                                      className="size-5 shrink-0"
                                      onClick={() => resetScriptCustomProps(script.id)}
                                    >
                                      <RotateCcw className="size-3" aria-hidden="true" />
                                    </Button>
                                  ) : null}
                                </div>
                                {customPropsExpanded && customPropDefs.map((def) => {
                                  const rawVal = parsedSettings[def.name]
                                  const displayLabel = def.label || def.name
                                  const propDisabled = disabled || codeLocked || Boolean(def.readonly)
                                  const labelNode = (
                                    <span
                                      className="flex w-24 shrink-0 items-center gap-1 truncate text-[11px] text-muted-foreground"
                                      title={`${displayLabel} (${def.name})`}
                                    >
                                      <span className="truncate">{displayLabel}</span>
                                      {def.readonly ? (
                                        <span className="shrink-0 rounded-[2px] border border-border px-1 text-[9px]">
                                          只读
                                        </span>
                                      ) : null}
                                    </span>
                                  )
                                  if (def.kind === "element") {
                                    const boundId = typeof rawVal === "string" ? rawVal : ""
                                    return (
                                      <div key={def.name} className="flex items-center gap-1.5">
                                        {labelNode}
                                        <Select
                                          value={boundId || "__none__"}
                                          disabled={propDisabled}
                                          onValueChange={(val) =>
                                            updateCustomPropValue(
                                              def.name,
                                              val === "__none__" ? "" : val,
                                            )
                                          }
                                        >
                                          <SelectTrigger
                                            size="sm"
                                            aria-label={`绑定组件 ${def.name}`}
                                            className="h-6 min-w-0 flex-1 rounded-[2px] text-[11px] data-[size=sm]:h-6"
                                          >
                                            <SelectValue placeholder="选择目标组件..." />
                                          </SelectTrigger>
                                          <SelectContent position="popper" align="end">
                                            <SelectGroup>
                                              <SelectItem value="__none__" className="text-xs">
                                                未选择
                                              </SelectItem>
                                              {elementTargetOptions.map((opt) => (
                                                <SelectItem
                                                  key={opt.value}
                                                  value={opt.value}
                                                  className="text-xs"
                                                >
                                                  {opt.label}
                                                </SelectItem>
                                              ))}
                                            </SelectGroup>
                                          </SelectContent>
                                        </Select>
                                      </div>
                                    )
                                  }
                                  if (def.kind === "elementArray") {
                                    const boundList = Array.isArray(rawVal)
                                      ? rawVal.map(String).filter(Boolean)
                                      : typeof rawVal === "string" && rawVal.trim()
                                        ? rawVal
                                            .split(",")
                                            .map((x) => x.trim())
                                            .filter(Boolean)
                                        : []
                                    return (
                                      <div key={def.name} className="flex flex-col gap-1">
                                        <div className="flex items-center gap-1.5">
                                          {labelNode}
                                          <Select
                                            value="__add__"
                                            disabled={propDisabled}
                                            onValueChange={(val) => {
                                              if (!val || val === "__add__") return
                                              if (!boundList.includes(val)) {
                                                updateCustomPropValue(def.name, [...boundList, val])
                                              }
                                            }}
                                          >
                                            <SelectTrigger
                                              size="sm"
                                              aria-label={`添加数组元素 ${def.name}`}
                                              className="h-6 min-w-0 flex-1 rounded-[2px] text-[11px] data-[size=sm]:h-6"
                                            >
                                              <SelectValue placeholder="添加目标组件..." />
                                            </SelectTrigger>
                                            <SelectContent position="popper" align="end">
                                              <SelectGroup>
                                                <SelectItem value="__add__" className="text-xs">
                                                  添加目标组件...
                                                </SelectItem>
                                                {elementTargetOptions.map((opt) => (
                                                  <SelectItem
                                                    key={opt.value}
                                                    value={opt.value}
                                                    className="text-xs"
                                                  >
                                                    {opt.label}
                                                  </SelectItem>
                                                ))}
                                              </SelectGroup>
                                            </SelectContent>
                                          </Select>
                                        </div>
                                        {boundList.length > 0 ? (
                                          <div className="flex flex-wrap gap-1 pl-24">
                                            {boundList.map((id) => {
                                              const labelText =
                                                elementTargetOptions.find((o) => o.value === id)
                                                  ?.label ?? id
                                              return (
                                                <Badge
                                                  key={id}
                                                  variant="secondary"
                                                  className="gap-1 rounded-[2px] px-1.5 py-0 text-[10px]"
                                                >
                                                  <span className="max-w-28 truncate">{labelText}</span>
                                                  <button
                                                    type="button"
                                                    disabled={propDisabled}
                                                    aria-label={`移除 ${id}`}
                                                    onClick={() =>
                                                      updateCustomPropValue(
                                                        def.name,
                                                        boundList.filter((x) => x !== id),
                                                      )
                                                    }
                                                  >
                                                    <X className="size-2.5" aria-hidden="true" />
                                                  </button>
                                                </Badge>
                                              )
                                            })}
                                          </div>
                                        ) : null}
                                      </div>
                                    )
                                  }
                                  if (def.kind === "decimal" || def.kind === "number") {
                                    const numVal =
                                      typeof rawVal === "number" && Number.isFinite(rawVal)
                                        ? rawVal
                                        : typeof def.defaultValue === "number" &&
                                            Number.isFinite(def.defaultValue)
                                          ? def.defaultValue
                                          : 0
                                    const isInt = def.valueType === "int"
                                    const effStep = def.step ?? (isInt ? 1 : 0.1)
                                    const hasSliderRange =
                                      def.min !== undefined &&
                                      def.max !== undefined &&
                                      def.max > def.min
                                    const showInput = def.showInput !== false
                                    return (
                                      <div key={def.name} className="flex items-center gap-1.5">
                                        {labelNode}
                                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                          {hasSliderRange ? (
                                            <Slider
                                              min={def.min!}
                                              max={def.max!}
                                              step={effStep}
                                              disabled={propDisabled}
                                              aria-label={`滑块属性 ${def.name}`}
                                              value={[
                                                Math.max(def.min!, Math.min(def.max!, numVal)),
                                              ]}
                                              onValueChange={([v]) => {
                                                if (v !== undefined) {
                                                  updateCustomPropValue(def.name, v)
                                                }
                                              }}
                                              className="min-w-0 flex-1"
                                            />
                                          ) : null}
                                          {showInput ? (
                                            <div
                                              className={hasSliderRange ? "shrink-0" : "min-w-0 flex-1"}
                                              style={
                                                def.inputWidth
                                                  ? { width: `${def.inputWidth}px` }
                                                  : hasSliderRange
                                                    ? { width: "68px" }
                                                    : undefined
                                              }
                                            >
                                              <ValidatedNumberInput
                                                id={`ext-prop-${script.id}-${def.name}`}
                                                value={numVal}
                                                min={def.min ?? -1_000_000}
                                                max={def.max ?? 1_000_000}
                                                step={effStep}
                                                integer={isInt}
                                                suffix={def.unit}
                                                disabled={propDisabled}
                                                ariaLabel={`数值属性 ${def.name}`}
                                                onCommit={(v) => updateCustomPropValue(def.name, v)}
                                              />
                                            </div>
                                          ) : null}
                                          {!showInput && def.unit ? (
                                            <span className="shrink-0 text-[10px] text-muted-foreground">
                                              {def.unit}
                                            </span>
                                          ) : null}
                                        </div>
                                      </div>
                                    )
                                  }
                                  if (def.kind === "vector") {
                                    const defVec = Array.isArray(def.defaultValue)
                                      ? def.defaultValue.map((x) => Number(x) || 0)
                                      : [0, 0, 0]
                                    const curVec = Array.isArray(rawVal)
                                      ? defVec.map((fallback, idx) =>
                                          Number.isFinite(Number(rawVal[idx]))
                                            ? Number(rawVal[idx])
                                            : fallback,
                                        )
                                      : defVec
                                    const gridCols =
                                      curVec.length === 2
                                        ? "grid-cols-2"
                                        : curVec.length === 4
                                          ? "grid-cols-4"
                                          : "grid-cols-3"
                                    return (
                                      <div key={def.name} className="flex items-center gap-1.5">
                                        {labelNode}
                                        <div className={cn("grid min-w-0 flex-1 gap-1", gridCols)}>
                                          {curVec.map((cell, idx) => {
                                            const genLabel =
                                              !def.hideGeneric && def.generics?.[idx]
                                                ? (def.generics[idx]!.label || def.generics[idx]!.key)
                                                : undefined
                                            return (
                                              <ValidatedNumberInput
                                                id={`ext-prop-${script.id}-${def.name}-${idx}`}
                                                key={`${def.name}-${idx}`}
                                                value={cell}
                                                min={def.min ?? -1_000_000}
                                                max={def.max ?? 1_000_000}
                                                step={def.step ?? 0.1}
                                                prefix={genLabel}
                                                suffix={def.unit}
                                                disabled={propDisabled}
                                                ariaLabel={`向量属性 ${def.name}[${idx}]`}
                                                onCommit={(v) => {
                                                  const nextVec = [...curVec]
                                                  nextVec[idx] = v
                                                  updateCustomPropValue(def.name, nextVec)
                                                }}
                                              />
                                            )
                                          })}
                                        </div>
                                      </div>
                                    )
                                  }
                                  if (def.kind === "select" && def.options && def.options.length > 0) {
                                    if (def.isMultiple) {
                                      const selectedVals = Array.isArray(rawVal)
                                        ? rawVal.map(String)
                                        : typeof rawVal === "string" && rawVal
                                          ? rawVal.split(",").map((x) => x.trim()).filter(Boolean)
                                          : Array.isArray(def.defaultValue)
                                            ? def.defaultValue.map(String)
                                            : []
                                      return (
                                        <div key={def.name} className="flex flex-col gap-1">
                                          <div className="flex items-center gap-1.5">
                                            {labelNode}
                                            <Select
                                              value="__add__"
                                              disabled={propDisabled}
                                              onValueChange={(val) => {
                                                if (!val || val === "__add__") return
                                                if (!selectedVals.includes(val)) {
                                                  const matched = def.options?.find(
                                                    (o) => String(o.value) === val,
                                                  )
                                                  const prevRaw = Array.isArray(rawVal)
                                                    ? rawVal
                                                    : Array.isArray(def.defaultValue)
                                                      ? def.defaultValue
                                                      : []
                                                  updateCustomPropValue(def.name, [
                                                    ...prevRaw,
                                                    matched ? matched.value : val,
                                                  ])
                                                }
                                              }}
                                            >
                                              <SelectTrigger
                                                size="sm"
                                                aria-label={`多选属性 ${def.name}`}
                                                className="h-6 min-w-0 flex-1 rounded-[2px] text-[11px] data-[size=sm]:h-6"
                                              >
                                                <SelectValue placeholder="添加选项..." />
                                              </SelectTrigger>
                                              <SelectContent position="popper" align="end">
                                                <SelectGroup>
                                                  <SelectItem value="__add__" className="text-xs">
                                                    添加选项...
                                                  </SelectItem>
                                                  {def.options.map((opt) => (
                                                    <SelectItem
                                                      key={String(opt.value)}
                                                      value={String(opt.value)}
                                                      className="text-xs"
                                                    >
                                                      {opt.label}
                                                    </SelectItem>
                                                  ))}
                                                </SelectGroup>
                                              </SelectContent>
                                            </Select>
                                          </div>
                                          {selectedVals.length > 0 ? (
                                            <div className="flex flex-wrap gap-1 pl-24">
                                              {selectedVals.map((valStr) => {
                                                const optLabel =
                                                  def.options?.find(
                                                    (o) => String(o.value) === valStr,
                                                  )?.label ?? valStr
                                                return (
                                                  <Badge
                                                    key={valStr}
                                                    variant="secondary"
                                                    className="gap-1 rounded-[2px] px-1.5 py-0 text-[10px]"
                                                  >
                                                    <span className="max-w-28 truncate">{optLabel}</span>
                                                    <button
                                                      type="button"
                                                      disabled={propDisabled}
                                                      aria-label={`移除选项 ${valStr}`}
                                                      onClick={() => {
                                                        const prevRaw = Array.isArray(rawVal)
                                                          ? rawVal
                                                          : Array.isArray(def.defaultValue)
                                                            ? def.defaultValue
                                                            : selectedVals
                                                        updateCustomPropValue(
                                                          def.name,
                                                          prevRaw.filter((x) => String(x) !== valStr),
                                                        )
                                                      }}
                                                    >
                                                      <X className="size-2.5" aria-hidden="true" />
                                                    </button>
                                                  </Badge>
                                                )
                                              })}
                                            </div>
                                          ) : null}
                                        </div>
                                      )
                                    }
                                    const curStr =
                                      rawVal !== undefined && rawVal !== null
                                        ? String(rawVal)
                                        : String(def.defaultValue ?? def.options[0]!.value)
                                    return (
                                      <div key={def.name} className="flex items-center gap-1.5">
                                        {labelNode}
                                        <Select
                                          value={curStr}
                                          disabled={propDisabled}
                                          onValueChange={(val) => {
                                            const matched = def.options?.find(
                                              (o) => String(o.value) === val,
                                            )
                                            updateCustomPropValue(
                                              def.name,
                                              matched ? matched.value : val,
                                            )
                                          }}
                                        >
                                          <SelectTrigger
                                            size="sm"
                                            aria-label={`下拉属性 ${def.name}`}
                                            className="h-6 min-w-0 flex-1 rounded-[2px] text-[11px] data-[size=sm]:h-6"
                                          >
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent position="popper" align="end">
                                            <SelectGroup>
                                              {def.options.map((opt) => (
                                                <SelectItem
                                                  key={String(opt.value)}
                                                  value={String(opt.value)}
                                                  className="text-xs"
                                                >
                                                  {opt.label}
                                                </SelectItem>
                                              ))}
                                            </SelectGroup>
                                          </SelectContent>
                                        </Select>
                                      </div>
                                    )
                                  }
                                  if (def.kind === "color") {
                                    const curColor =
                                      typeof rawVal === "string" && rawVal.trim()
                                        ? rawVal
                                        : typeof def.defaultValue === "string" && def.defaultValue
                                          ? def.defaultValue
                                          : "#38bdf8"
                                    const hexPickerValue = /^#[0-9a-fA-F]{6}$/.test(curColor)
                                      ? curColor
                                      : "#38bdf8"
                                    return (
                                      <div key={def.name} className="flex items-center gap-1.5">
                                        {labelNode}
                                        <input
                                          type="color"
                                          value={hexPickerValue}
                                          disabled={propDisabled}
                                          aria-label={`颜色选择器 ${def.name}`}
                                          className="h-6 w-7 shrink-0 cursor-pointer rounded-[2px] border border-border bg-transparent p-0.5"
                                          onChange={(e) =>
                                            updateCustomPropValue(def.name, e.target.value)
                                          }
                                        />
                                        <Input
                                          value={curColor}
                                          disabled={propDisabled}
                                          aria-label={`颜色属性 ${def.name}`}
                                          className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                                          onChange={(e) =>
                                            updateCustomPropValue(def.name, e.target.value)
                                          }
                                        />
                                      </div>
                                    )
                                  }
                                  if (def.kind === "boolean") {
                                    const curBool =
                                      typeof rawVal === "boolean"
                                        ? rawVal
                                        : Boolean(def.defaultValue)
                                    return (
                                      <div
                                        key={def.name}
                                        className="flex items-center justify-between gap-1.5"
                                      >
                                        {labelNode}
                                        <Switch
                                          size="sm"
                                          checked={curBool}
                                          disabled={propDisabled}
                                          aria-label={`布尔属性 ${def.name}`}
                                          onCheckedChange={(v) =>
                                            updateCustomPropValue(def.name, v)
                                          }
                                        />
                                      </div>
                                    )
                                  }
                                  if (def.kind === "paragraph") {
                                    const curPara =
                                      typeof rawVal === "string"
                                        ? rawVal
                                        : String(def.defaultValue ?? "")
                                    return (
                                      <div key={def.name} className="flex flex-col gap-1">
                                        {labelNode}
                                        <Textarea
                                          rows={def.rows ?? 3}
                                          value={curPara}
                                          disabled={propDisabled}
                                          aria-label={`多行文本属性 ${def.name}`}
                                          className="min-h-12 rounded-[2px] px-1.5 py-1 text-xs"
                                          onChange={(e) =>
                                            updateCustomPropValue(def.name, e.target.value)
                                          }
                                        />
                                      </div>
                                    )
                                  }
                                  if (def.kind === "field") {
                                    const boundFields = normalizeBoundFieldList(
                                      rawVal !== undefined ? rawVal : def.defaultValue,
                                    )
                                    const boundCount = boundFields.length
                                    const countRange =
                                      def.minFields !== undefined && def.maxFields !== undefined
                                        ? ` (${def.minFields}~${def.maxFields})`
                                        : def.minFields !== undefined
                                          ? ` (至少${def.minFields})`
                                          : def.maxFields !== undefined
                                            ? ` (最多${def.maxFields})`
                                            : ""
                                    return (
                                      <div key={def.name} className="flex flex-col gap-1">
                                        <div className="flex items-center gap-1.5">
                                          {labelNode}
                                          <div className="flex min-w-0 flex-1 items-center justify-between gap-1">
                                            <span className="truncate text-[11px] text-muted-foreground">
                                              {`已绑 ${boundCount} 个${countRange}`}
                                            </span>
                                            <Button
                                              type="button"
                                              variant="outline"
                                              size="xs"
                                              disabled={disabled}
                                              className="h-6 shrink-0 rounded-[2px] px-1.5 text-[11px]"
                                              onClick={() => onTabChange("data")}
                                            >
                                              前往配置字段
                                            </Button>
                                          </div>
                                        </div>
                                        {boundFields.length > 0 ? (
                                          <div className="flex flex-wrap gap-1 pl-24">
                                            {boundFields.map((bf, idx) => (
                                              <Badge
                                                key={`${bf.field}:${idx}`}
                                                variant="secondary"
                                                className="max-w-32 truncate rounded-[2px] px-1.5 py-0 text-[10px]"
                                                title={bf.field}
                                              >
                                                {bf.field}
                                              </Badge>
                                            ))}
                                          </div>
                                        ) : null}
                                      </div>
                                    )
                                  }
                                  if (def.kind === "file") {
                                    const curFile =
                                      typeof rawVal === "string"
                                        ? rawVal
                                        : rawVal &&
                                            typeof rawVal === "object" &&
                                            typeof (rawVal as { url?: unknown }).url === "string"
                                          ? String((rawVal as { url: string }).url)
                                          : typeof def.defaultValue === "string"
                                            ? def.defaultValue
                                            : ""
                                    const filePlaceholder = def.accept
                                      ? `资源 URL (${def.accept})`
                                      : "资源 URL 或 data:..."
                                    return (
                                      <div key={def.name} className="flex items-center gap-1.5">
                                        {labelNode}
                                        <ExtensionFilePropInput
                                          value={curFile}
                                          accept={def.accept}
                                          placeholder={filePlaceholder}
                                          disabled={propDisabled}
                                          ariaLabel={`文件属性 ${def.name}`}
                                          onChange={(nextUrl) =>
                                            updateCustomPropValue(def.name, nextUrl)
                                          }
                                        />
                                      </div>
                                    )
                                  }
                                  if (def.kind === "font") {
                                    const activeFontObj =
                                      rawVal && typeof rawVal === "object" && !Array.isArray(rawVal)
                                        ? (rawVal as Record<string, unknown>)
                                        : def.defaultValue &&
                                            typeof def.defaultValue === "object" &&
                                            !Array.isArray(def.defaultValue)
                                          ? (def.defaultValue as Record<string, unknown>)
                                          : null
                                    if (activeFontObj) {
                                      const useLegacyKeys =
                                        !("family" in activeFontObj) && "fontFamily" in activeFontObj
                                      const useLegacySize =
                                        !("size" in activeFontObj) && "fontSize" in activeFontObj
                                      const useLegacyWeight =
                                        !("bold" in activeFontObj) && "fontWeight" in activeFontObj
                                      const family = String(
                                        activeFontObj.family ??
                                          activeFontObj.fontFamily ??
                                          "sans-serif",
                                      )
                                      const fontSize =
                                        Number(activeFontObj.size ?? activeFontObj.fontSize ?? 14) ||
                                        14
                                      const fontWeight =
                                        activeFontObj.bold === true ||
                                        activeFontObj.fontWeight === "bold"
                                          ? "bold"
                                          : "normal"
                                      const fontColor = String(activeFontObj.color ?? "#ffffff")
                                      const patchFont = (patch: Record<string, unknown>) =>
                                        updateCustomPropValue(def.name, {
                                          ...activeFontObj,
                                          ...patch,
                                        })
                                      return (
                                        <div key={def.name} className="flex flex-col gap-1">
                                          <div className="flex items-center gap-1.5">
                                            {labelNode}
                                            <Input
                                              value={family}
                                              disabled={propDisabled}
                                              aria-label={`字体族 ${def.name}`}
                                              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                                              onChange={(e) =>
                                                patchFont(
                                                  useLegacyKeys
                                                    ? { fontFamily: e.target.value }
                                                    : { family: e.target.value },
                                                )
                                              }
                                            />
                                          </div>
                                          <div className="grid grid-cols-3 gap-1 pl-24">
                                            <ValidatedNumberInput
                                              id={`ext-prop-${script.id}-${def.name}-size`}
                                              value={fontSize}
                                              min={8}
                                              max={200}
                                              step={1}
                                              integer
                                              suffix="px"
                                              disabled={propDisabled}
                                              ariaLabel={`字号 ${def.name}`}
                                              onCommit={(v) =>
                                                patchFont(useLegacySize ? { fontSize: v } : { size: v })
                                              }
                                            />
                                            <Select
                                              value={fontWeight}
                                              disabled={propDisabled}
                                              onValueChange={(w) =>
                                                patchFont(
                                                  useLegacyWeight
                                                    ? { fontWeight: w }
                                                    : { bold: w === "bold" },
                                                )
                                              }
                                            >
                                              <SelectTrigger
                                                size="sm"
                                                aria-label={`字重 ${def.name}`}
                                                className="h-6 rounded-[2px] text-[11px] data-[size=sm]:h-6"
                                              >
                                                <SelectValue />
                                              </SelectTrigger>
                                              <SelectContent position="popper" align="end">
                                                <SelectGroup>
                                                  <SelectItem value="normal" className="text-xs">
                                                    常规
                                                  </SelectItem>
                                                  <SelectItem value="bold" className="text-xs">
                                                    粗体
                                                  </SelectItem>
                                                </SelectGroup>
                                              </SelectContent>
                                            </Select>
                                            <div className="flex items-center gap-1">
                                              <input
                                                type="color"
                                                value={
                                                  /^#[0-9a-fA-F]{6}$/.test(fontColor)
                                                    ? fontColor
                                                    : "#ffffff"
                                                }
                                                disabled={propDisabled}
                                                aria-label={`字体取色器 ${def.name}`}
                                                className="h-6 w-6 shrink-0 cursor-pointer rounded-[2px] border border-border bg-transparent p-0.5"
                                                onChange={(e) =>
                                                  patchFont({ color: e.target.value })
                                                }
                                              />
                                              <Input
                                                value={fontColor}
                                                disabled={propDisabled}
                                                aria-label={`字体颜色 ${def.name}`}
                                                className="h-6 min-w-0 flex-1 rounded-[2px] px-1 text-xs"
                                                onChange={(e) =>
                                                  patchFont({ color: e.target.value })
                                                }
                                              />
                                            </div>
                                          </div>
                                        </div>
                                      )
                                    }
                                  }
                                  const curStr =
                                    typeof rawVal === "string"
                                      ? rawVal
                                      : String(def.defaultValue ?? "")
                                  const placeholder =
                                    def.kind === "font" ? "14px sans-serif" : ""
                                  return (
                                    <div key={def.name} className="flex items-center gap-1.5">
                                      {labelNode}
                                      <Input
                                        value={curStr}
                                        placeholder={placeholder}
                                        disabled={propDisabled}
                                        aria-label={`文本属性 ${def.name}`}
                                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                                        onChange={(e) =>
                                          updateCustomPropValue(def.name, e.target.value)
                                        }
                                      />
                                    </div>
                                  )
                                })}
                              </div>
                            )
                          })()}

                          {showCesiumCameraGuard && (
                            <Alert className="border-amber-500/40 bg-amber-500/10 py-1.5 text-amber-200">
                              <AlertTriangle className="text-amber-400" aria-hidden="true" />
                              <AlertTitle className="text-[11px] text-amber-300">
                                主相机非 Cesium相机
                              </AlertTitle>
                              <AlertDescription className="text-[11px] text-amber-200/90">
                                {CESIUM_CAMERA_MAIN_GUARD_WARNING}
                              </AlertDescription>
                            </Alert>
                          )}

                          {(() => {
                            const suggested = extractScriptOriginSuggestion(script.code)
                            if (!suggested) return null
                            const curSettings = isTwin3dMode
                              ? scene.sceneSettings
                              : (selectedLayer?.twinScene?.sceneSettings ?? scene.sceneSettings)
                            const curWo = curSettings?.worldOrigin
                            const diff =
                              Math.abs((curWo?.lon ?? 120.1551) - suggested.lon) +
                              Math.abs((curWo?.lat ?? 30.2741) - suggested.lat)
                            if (diff < 0.02) return null
                            return (
                              <Alert className="border-sky-500/40 bg-sky-500/10 py-1.5 text-sky-100">
                                <AlertTriangle className="text-sky-400" aria-hidden="true" />
                                <AlertTitle className="text-[11px] text-sky-300">
                                  原点经纬度校准建议
                                </AlertTitle>
                                <AlertDescription className="flex flex-col gap-1.5 text-[11px] text-sky-100/90">
                                  <span>
                                    {`脚本核心坐标 (${suggested.lon.toFixed(4)}°, ${suggested.lat.toFixed(4)}°) 与当前场景原点存在偏移，同步原点可避免光影与天空错配。`}
                                  </span>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    disabled={disabled || codeLocked}
                                    className="h-6 w-fit rounded-[2px] border-sky-400/40 text-[11px] text-sky-200 hover:bg-sky-500/20"
                                    onClick={() => {
                                      const patchSettings = (prevDoc: TwinSceneDocument) => {
                                        const ps = prevDoc.sceneSettings ?? createDefaultTwinSceneSettings()
                                        const pwo = ps.worldOrigin ?? {
                                          adaptive: false,
                                          lon: suggested.lon,
                                          lat: suggested.lat,
                                          alt: suggested.alt,
                                          activePresetIndex: 0,
                                          presets: [{ name: "位置1", lon: suggested.lon, lat: suggested.lat, alt: suggested.alt }],
                                        }
                                        return {
                                          ...prevDoc,
                                          sceneSettings: {
                                            ...ps,
                                            worldOrigin: {
                                              ...pwo,
                                              lon: suggested.lon,
                                              lat: suggested.lat,
                                              alt: suggested.alt,
                                            },
                                          },
                                        }
                                      }
                                      if (isTwin3dMode && onUpdateTwinScene) {
                                        onUpdateTwinScene(patchSettings, "同步脚本坐标至场景原点")
                                      } else if (selectedLayer?.twinScene) {
                                        const patchedDoc = patchSettings(
                                          selectedLayer.twinScene as unknown as TwinSceneDocument,
                                        )
                                        onUpdateLayer(selectedLayer.id, {
                                          twinScene: {
                                            ...selectedLayer.twinScene,
                                            sceneSettings: patchedDoc.sceneSettings,
                                          },
                                        })
                                      } else if (onUpdateTwinScene) {
                                        onUpdateTwinScene(patchSettings, "同步脚本坐标至场景原点")
                                      }
                                    }}
                                  >
                                    一键同步脚本坐标为场景原点
                                  </Button>
                                </AlertDescription>
                              </Alert>
                            )
                          })()}

                          <Suspense fallback={<div className="h-32 rounded border border-border bg-muted/20 p-2 text-xs text-muted-foreground">正在加载代码编辑器…</div>}>
                            <LuaCodeMirrorEditor
                              key={script.id}
                              value={script.code}
                              disabled={disabled || codeLocked}
                              sceneNodeIds={
                                (isTwin3dMode
                                  ? scene.nodes
                                  : (selectedLayer?.twinScene?.nodes ?? scene.nodes)
                                )
                                  ?.map((n) => n.id)
                                  .filter(
                                    (id) =>
                                      Boolean(id) &&
                                      id !== "__scene_meta__" &&
                                      id !== "__sky_meta__" &&
                                      !id.startsWith("__cam_meta_"),
                                  ) ?? []
                              }
                              onChange={(code) => {
                                persistScripts((prev) =>
                                  prev.map((s) => (s.id === script.id ? { ...s, code } : s)),
                                )
                              }}
                              onBlur={(code) => {
                                if (code !== script.code) {
                                  persistScripts((prev) =>
                                    prev.map((s) => (s.id === script.id ? { ...s, code } : s)),
                                  )
                                }
                              }}
                            />
                          </Suspense>

                          <div className="flex items-center justify-end gap-1">
                            <Button
                              type="button"
                              variant="secondary"
                              size="xs"
                              onClick={() => copyText(script.id, script.code)}
                            >
                              {copiedId === script.id ? (
                                <Check data-icon="inline-start" aria-hidden="true" />
                              ) : (
                                <Copy data-icon="inline-start" aria-hidden="true" />
                              )}
                              {copiedId === script.id ? "已复制" : "复制"}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={disabled || codeLocked}
                              onClick={() => handleRemoveScript(script.id)}
                            >
                              <Trash2 data-icon="inline-start" aria-hidden="true" />
                              删除
                            </Button>
                          </div>
                        </div>
                        )
                      })}
                      <div className="flex items-center justify-end pt-0.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={disabled || codeLocked}
                          aria-label="新建 Lua 5.4 脚本"
                          className="h-6 rounded-[2px] px-2 text-[11px]"
                          onClick={() =>
                            handleAddScript(DEFAULT_LUA54_EXTENSION_TEMPLATE)
                          }
                        >
                          <Plus aria-hidden="true" />
                          新建 Lua 5.4 脚本
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              </InspectorSection>

              <InspectorSection
                title="更多"
                open={moreOpen}
                onOpenChange={setMoreOpen}
              >
                <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-2 px-2.5 py-2 text-xs">
                  <dt className="text-muted-foreground">名称</dt>
                  <dd className="truncate font-medium text-foreground">
                    {isTwin3dMode
                      ? resolveTwinPieceDisplayTitle(selectedTwinTarget, activeTwinNode, scene)
                      : selectedLayer
                        ? isWhaleTwinLayer(selectedLayer)
                          ? kitMetadata?.title || "鲸孪生"
                          : selectedLayer.media
                            ? MEDIA_WIDGET_META[selectedLayer.media.kind]?.typeLabel ?? selectedLayerName
                            : kitMetadata?.title || selectedLayerName
                        : "看板"}
                  </dd>
                  <dt className="text-muted-foreground">版本</dt>
                  <dd className="tabular-nums text-card-foreground">
                    {isTwin3dMode || (selectedLayer && isWhaleTwinLayer(selectedLayer)) ? (
                      "4.7.14"
                    ) : selectedLayer?.media ? (
                      MEDIA_WIDGET_META[selectedLayer.media.kind]?.version ?? "0.1.0"
                    ) : kitMetadata ? (
                      kitMetadata.version ?? "-"
                    ) : !selectedLayer ? (
                      <span className="inline-flex h-5 items-center rounded-[2px] border border-primary/30 bg-primary/15 px-1.5 text-[11px] text-primary">
                        0.0.1
                      </span>
                    ) : (
                      "1.0.0"
                    )}
                  </dd>
                  <dt className="text-muted-foreground">elementUID</dt>
                  <dd className="flex min-w-0 items-center gap-1">
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-[11px] text-card-foreground"
                      title={elementUidJson}
                    >
                      {elementUidJson}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="复制 elementUID"
                      onClick={() => copyText("uid", elementUidJson)}
                    >
                      {copiedId === "uid" ? (
                        <Check aria-hidden="true" />
                      ) : (
                        <Copy aria-hidden="true" />
                      )}
                    </Button>
                  </dd>
                  {isTwin3dMode && activeTwinNode && (() => {
                    const isMapNode = isMap3dAnyNode(activeTwinNode)
                    const isLibraryPiece = isLibraryModelPieceNode(activeTwinNode)
                    const isSurfaceMeshNode =
                      activeTwinNode.kind === "water" ||
                      activeTwinNode.kind === "shallowWater" ||
                      activeTwinNode.kind === "terrain" ||
                      activeTwinNode.kind === "materialBrush" ||
                      activeTwinNode.props?.kitPieceType === "water-producer"
                    const isPrimitiveMeshHost = activeTwinNode.kind === "primitive"
                    const isGltfSubMeshNode =
                      activeTwinNode.props?.gltfSubMesh === true ||
                      activeTwinNode.props?.kitPieceType === "mesh"
                    const isSceneModelRoot =
                      activeTwinNode.kind === "gltfModel" &&
                      !isLibraryPiece &&
                      !isGltfSubMeshNode
                    const isShallowWater = activeTwinNode.kind === "shallowWater"
                    const distEnabled = Boolean(
                      activeTwinNode.distanceCheck?.enabled ??
                        activeTwinNode.props?.["camera-distance-check"] ??
                        activeTwinNode.props?.distanceDetectEnabled,
                    )
                    const isSceneLightNode =
                      activeTwinNode.kind === "spotLight" || activeTwinNode.kind === "pointLight"
                    const isAoRegionNode = activeTwinNode.props?.kitPieceType === "ao-region"
                    const showMeshCount =
                      isMapNode ||
                      isLibraryPiece ||
                      isSurfaceMeshNode ||
                      isPrimitiveMeshHost ||
                      isGltfSubMeshNode ||
                      isSceneModelRoot ||
                      isSceneLightNode ||
                      isAoRegionNode
                    if (!showMeshCount && !distEnabled) return null
                    const targetRef = String(
                      activeTwinNode.props?.["check-camera"] ??
                        activeTwinNode.props?.distanceDetectTargetId ??
                        activeTwinNode.distanceCheck?.cameraId ??
                        "__main_camera__",
                    )
                    const allNodesList = scene.nodes ?? []
                    const nodeRoot = isMapNode
                      ? (findMap3dRootForNode(activeTwinNode, allNodesList) ?? activeTwinNode)
                      : activeTwinNode
                    const regionBounds = isMapNode
                      ? computeMap3dNodeWorldBounds(activeTwinNode.id, allNodesList)
                      : null
                    const nPos: [number, number, number] = regionBounds?.center ??
                      nodeRoot.position ?? [0, 0, 0]
                    const subRegionName =
                      typeof activeTwinNode.props?.mapSubRegionName === "string"
                        ? activeTwinNode.props.mapSubRegionName
                        : ""
                    let refPos: [number, number, number] = scene.camera?.position ??
                      scene.cameras?.[0]?.pose?.position ?? [0, 12, 30]
                    if (targetRef === "__main_camera__" || targetRef === "activeCamera") {
                      const mainCamId = scene.sceneSettings?.mainCameraId
                      const mainCam =
                        (mainCamId
                          ? scene.cameras?.find((c) => c.id === mainCamId)
                          : undefined) ?? scene.cameras?.[0]
                      if (mainCam?.pose?.position) refPos = mainCam.pose.position
                    } else if (targetRef.startsWith("cam:")) {
                      const camId = targetRef.slice(4)
                      const foundCam = scene.cameras?.find((c) => c.id === camId)
                      if (foundCam?.pose?.position) refPos = foundCam.pose.position
                    } else if (targetRef.startsWith("node:")) {
                      const otherId = targetRef.slice(5)
                      const otherBounds = computeMap3dNodeWorldBounds(otherId, allNodesList)
                      const foundNode = allNodesList.find((n) => n.id === otherId)
                      if (otherBounds) refPos = otherBounds.center
                      else if (foundNode?.position) refPos = foundNode.position
                    } else {
                      const foundCam = scene.cameras?.find((c) => c.id === targetRef)
                      const foundNode = allNodesList.find((n) => n.id === targetRef)
                      if (foundCam?.pose?.position) refPos = foundCam.pose.position
                      else if (foundNode?.position) refPos = foundNode.position
                    }
                    const computedDist = Math.hypot(
                      nPos[0] - refPos[0],
                      nPos[1] - refPos[1],
                      nPos[2] - refPos[2],
                    )
                    const rvtProps =
                      activeTwinNode.props?.rvt_properties ?? activeTwinNode.props?.dataAttributes
                    let libraryPieceMeshCount = 1
                    if (isLibraryPiece) {
                      const seenIds = new Set<string>([activeTwinNode.id])
                      const queue: string[] = [activeTwinNode.id]
                      const descendants: TwinSceneNode[] = []
                      while (queue.length > 0) {
                        const parentId = queue.shift()!
                        for (const candidate of allNodesList) {
                          if (candidate.parentId !== parentId || seenIds.has(candidate.id)) continue
                          seenIds.add(candidate.id)
                          queue.push(candidate.id)
                          descendants.push(candidate)
                        }
                      }
                      const parentIdsWithInlineChildren = new Set<string>()
                      for (const desc of descendants) {
                        const dkpt = desc.props?.kitPieceType
                        if (
                          (dkpt === "inline-primitive-leaf" || dkpt === "inline-library-mesh") &&
                          desc.parentId
                        ) {
                          parentIdsWithInlineChildren.add(desc.parentId)
                        }
                      }
                      let leafMeshCount = 0
                      for (const desc of descendants) {
                        const dkpt = desc.props?.kitPieceType
                        if (dkpt === "inline-primitive-leaf") {
                          leafMeshCount += 1
                        } else if (
                          dkpt === "inline-library-mesh" &&
                          !parentIdsWithInlineChildren.has(desc.id)
                        ) {
                          leafMeshCount += 1
                        }
                      }
                      libraryPieceMeshCount = leafMeshCount > 0 ? leafMeshCount : 1
                    }
                    const sceneModelDescendantMeshCount = isSceneModelRoot
                      ? allNodesList.filter(
                          (candidate) =>
                            candidate.id !== activeTwinNode.id &&
                            (candidate.parentId === activeTwinNode.id ||
                              candidate.props?.gltfRootId === activeTwinNode.id) &&
                            (candidate.props?.gltfSubMesh === true ||
                              candidate.props?.kitPieceType === "mesh" ||
                              candidate.kind === "gltfModel"),
                        ).length
                      : 0
                    const computedMeshCount = isMapNode
                      ? isMap3dMeshNode(activeTwinNode)
                        ? 1
                        : countMap3dDescendantMeshes(activeTwinNode.id, allNodesList)
                      : isLibraryPiece
                        ? libraryPieceMeshCount
                        : activeTwinNode.kind === "spotLight"
                          ? 2
                          : activeTwinNode.kind === "pointLight"
                            ? 1
                            : isAoRegionNode
                              ? 0
                              : isSurfaceMeshNode
                                ? 1
                                : isSceneModelRoot
                                  ? sceneModelDescendantMeshCount
                                  : 0
                    return (
                      <>
                        {isMapNode && isMap3dSubNode(activeTwinNode) && subRegionName && (
                          <>
                            <dt className="text-muted-foreground">区域名称</dt>
                            <dd className="truncate text-card-foreground">{subRegionName}</dd>
                          </>
                        )}
                        {distEnabled && (
                          <>
                            <dt className="text-muted-foreground">检测物体距离</dt>
                            <dd className="tabular-nums text-card-foreground">
                              {computedDist.toFixed(2)}
                            </dd>
                          </>
                        )}
                        {showMeshCount && (
                          <>
                            <dt className="text-muted-foreground">mesh数量</dt>
                            <dd className="tabular-nums text-card-foreground">
                              {computedMeshCount}
                            </dd>
                            {isShallowWater && (
                              <>
                                <dt className="text-muted-foreground">更新次数</dt>
                                <dd
                                  data-shallow-update-count
                                  className="tabular-nums text-card-foreground"
                                >
                                  {Math.max(
                                    0,
                                    Math.trunc(
                                      Number(
                                        liveShallowWaterCounts[activeTwinNode.id] ??
                                          activeTwinNode.props?.updateCount ??
                                          0,
                                      ) || 0,
                                    ),
                                  )}
                                </dd>
                              </>
                            )}
                            {isMapNode && rvtProps !== undefined && rvtProps !== null && (
                              <>
                                <dt className="text-muted-foreground">数据参数</dt>
                                <dd className="truncate font-mono text-[11px] text-card-foreground">
                                  {typeof rvtProps === "string"
                                    ? rvtProps
                                    : JSON.stringify(rvtProps)}
                                </dd>
                              </>
                            )}
                          </>
                        )}
                      </>
                    )
                  })()}
                  {isTwin3dMode && selectedTwinTarget?.kind === "camera" && (() => {
                    const selectedCam = scene.cameras?.find((c) => c.id === selectedTwinTarget.id)
                    if (!selectedCam) return null
                    const cameraDocUrl = getTwinCameraManualUrl(selectedCam.kind)
                    return (
                      <>
                        <dt className="text-muted-foreground">mesh数量</dt>
                        <dd className="tabular-nums text-card-foreground">0</dd>
                        {cameraDocUrl && (
                          <>
                            <dt className="text-muted-foreground">教程文档</dt>
                            <dd>
                              <a
                                href={cameraDocUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-primary underline-offset-2 hover:underline"
                              >
                                查看相机文档
                              </a>
                            </dd>
                          </>
                        )}
                      </>
                    )
                  })()}
                </dl>
              </InspectorSection>
            </TabsContent>
          </ScrollArea>
        </Tabs>

        <TelemetryFooter
          visibleCount={visibleCount}
          totalCount={totalCount}
          engineTelemetry={engineTelemetry}
          isTwin3dContext={
            !isBoard ||
            Boolean(selectedLayer && isWhaleTwinLayer(selectedLayer)) ||
            Boolean(
              selectedLayer &&
                selectedLayer.category === "map" &&
                isWhaleMap2dTilePreset(selectedLayer.presetId),
            )
          }
          subcomponentCount={
            !isBoard
              ? (scene.nodes ?? []).filter(
                  (n) =>
                    !n.id.startsWith("__cam_meta_") &&
                    n.id !== "__scene_meta__" &&
                    n.id !== "__sky_meta__",
                ).length + scene.cuboids.length || OFFICIAL_3D_SUBCOMPONENT_COUNT
              : selectedLayer &&
                  selectedLayer.category === "map" &&
                  isWhaleMap2dTilePreset(selectedLayer.presetId)
                ? computeLayerTreeChildCount({
                    cfg: readWhaleMap2dConfig(selectedLayer),
                    adminTotal: CHINA_ADMIN_TOTAL_NODE_COUNT,
                    loadedDistrictsByCity: {},
                  })
                : selectedLayer?.twinScene
                  ? (selectedLayer.twinScene.nodes ?? []).filter(
                      (n) =>
                        !n.id.startsWith("__cam_meta_") &&
                        n.id !== "__scene_meta__" &&
                        n.id !== "__sky_meta__",
                    ).length +
                      (selectedLayer.twinScene.cuboids?.length ?? 0) ||
                    OFFICIAL_3D_SUBCOMPONENT_COUNT
                  : OFFICIAL_3D_SUBCOMPONENT_COUNT
          }
        />
        </OptionRoleProvider>

        {/* 山海鲸 1:1 组件状态 / 看板状态管理弹窗 (图2 / step_201_shot_2) */}
        <StateManagerModal
          open={stateModalState.open}
          onOpenChange={(open) =>
            setStateModalState((prev) => ({ ...prev, open }))
          }
          scope={isComponentStateScope ? "component" : "board"}
          states={effectiveStates}
          activeStateId={effectiveStateMode}
          liveMatchedStateId={
            stateModalState.open
              ? (() => {
                  const ctx = buildConditionContext({
                    dataSources: effectiveDataSources,
                    dataConditions: projectDataConditions,
                    projectParams,
                  })
                  const evalRows =
                    isComponentStateScope && selectedLayer
                      ? extractLayerRowsForStateEval(selectedLayer, [], effectiveDataSources)
                      : []
                  const list = buildAutoSwitchConfigList(effectiveStates, effectiveStateConfigs)
                  return evaluateStateConditions(list, evalRows, ctx) ?? undefined
                })()
              : undefined
          }
          initialSelectedStateId={stateModalState.selectedId}
          startWithNewState={stateModalState.startWithNew}
          stateConfigs={effectiveStateConfigs}
          boardStates={states}
          projectDataConditions={projectDataConditions}
          dataSources={effectiveDataSources}
          conditionFieldOptions={conditionFieldOptions}
          disabled={disabled}
          onOpenDataConditionsModal={onOpenDataConditionsModal}
          onCommit={handleCommitStatesModal}
        />

        {(() => {
          const editingScript = editingScriptId
            ? scripts.find((s) => s.id === editingScriptId) ?? null
            : null
          const modalSceneNodeIds =
            (isTwin3dMode ? scene.nodes : (selectedLayer?.twinScene?.nodes ?? scene.nodes))
              ?.map((n) => n.id)
              .filter(
                (id) =>
                  Boolean(id) &&
                  id !== "__scene_meta__" &&
                  id !== "__sky_meta__" &&
                  !id.startsWith("__cam_meta_"),
              ) ?? []
          const modalBoardElements = (scene.cuboids ?? []).map((layer) => ({
            id: layer.id,
            name: layer.name || layer.id,
            kindLabel: layer.chart?.kind ?? layer.kit?.widgetType ?? layer.category,
          }))
          const modalDataFields: Array<{
            token: string
            fieldName: string
            sourceName: string
          }> = []
          for (const ds of effectiveDataSources) {
            const firstTable = ds.tables?.[0]
            const firstRow = firstTable?.rows?.[0]
            const cols =
              firstTable?.columns && firstTable.columns.length > 0
                ? firstTable.columns
                : firstRow && typeof firstRow === "object"
                  ? Object.keys(firstRow)
                  : (() => {
                      if (!ds.sampleJson) return []
                      try {
                        const parsed: unknown = JSON.parse(ds.sampleJson)
                        return Array.isArray(parsed) && parsed[0] && typeof parsed[0] === "object"
                          ? Object.keys(parsed[0] as Record<string, unknown>)
                          : []
                      } catch {
                        return []
                      }
                    })()
            for (const col of cols) {
              modalDataFields.push({
                token: `${ds.name}.${col}`,
                fieldName: col,
                sourceName: ds.name,
              })
            }
          }
          return editingScript ? (
            <Suspense fallback={null}>
              <ScriptCodeEditorModal
                open
                scriptKey={editingScript.id}
                onOpenChange={(open) => {
                  if (!open) setEditingScriptId(null)
                }}
              title={editingScript.name || "编辑二开脚本"}
              fileName={editingScript.fileName}
              initialCode={editingScript.code}
              scriptEnabled={editingScript.enabled}
              disabled={disabled || codeLocked}
              sceneNodeIds={modalSceneNodeIds}
              boardElements={modalBoardElements}
              dataSourceFields={modalDataFields}
              projectParams={projectParams.map((p) => ({ key: p.key, value: p.value }))}
              onRename={(nextName) => {
                persistScripts((prev) =>
                  prev.map((s) => (s.id === editingScript.id ? { ...s, name: nextName } : s)),
                )
              }}
              onToggleEnabled={(enabled) => {
                persistScripts((prev) =>
                  prev.map((s) => (s.id === editingScript.id ? { ...s, enabled } : s)),
                )
                dispatchLuaExtensionEvent("dt:lua-ext-enabled", {
                  scriptId: editingScript.id,
                  enabled,
                })
              }}
              onSave={async (nextCode, opts) => {
                const relPath = editingScript.fileName?.trim()
                if (projectId && relPath) {
                  await behaviorFilesApi.upsert(projectId, relPath, { content: nextCode })
                }
                const nextName = opts?.name?.trim() || editingScript.name
                const effectiveEnabled = opts?.enabled ?? editingScript.enabled
                persistScripts((prev) =>
                  prev.map((s) =>
                    s.id === editingScript.id
                      ? { ...s, name: nextName, code: nextCode, enabled: effectiveEnabled }
                      : s,
                  ),
                )
                if (opts?.enabled !== undefined && opts.enabled !== editingScript.enabled) {
                  dispatchLuaExtensionEvent("dt:lua-ext-enabled", {
                    scriptId: editingScript.id,
                    enabled: effectiveEnabled,
                  })
                }
                dispatchLuaExtensionEvent("dt:lua-ext-reload", {
                  announce: true,
                  scriptName: nextName,
                  scriptEnabled: effectiveEnabled,
                })
              }}
              />
            </Suspense>
          ) : null
        })()}
      </aside>
    </TooltipProvider>
  )
}
