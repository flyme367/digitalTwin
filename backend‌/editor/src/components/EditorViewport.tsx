import { TwinStationMenu, type StationTool } from "@/components/TwinStationTools"
import {
  Fragment,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type DragEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react"
import {
  AlertTriangle,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUp,
  ArrowUpToLine,
  BarChart3,
  Box,
  ChevronRight,
  Copy,
  CopyPlus,
  Cpu,
  Eye,
  EyeOff,
  Image,
  Layers,
  LayoutTemplate,
  Lock,
  LockOpen,
  MapPin,
  Network,
  Pencil,
  RectangleHorizontal,
  RotateCw,
  Ruler,
  Sliders,
  Sparkles,
  SquarePen,
  Trash2,
  Type,
  Ungroup,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react"
import {
  ShanhaibiCirclePlusIcon,
  ShanhaibiCopyDocumentIcon,
  ShanhaibiMediaAudioIcon,
  ShanhaibiMediaCarouselIcon,
  ShanhaibiMediaCarouselVideoIcon,
  ShanhaibiMediaImageIcon,
  ShanhaibiMediaMonitorIcon,
  ShanhaibiMediaPdfIcon,
  ShanhaibiMediaVideoIcon,
  ShanhaibiMoveWidgetIcon,
  ShanhaibiPlayArrowIcon,
  ShanhaibiSelectCheckIcon,
} from "@/components/BoardIcons"
import { RenameDialog } from "@/components/RenameDialog"
import {
  WidgetActionDialogs,
  type BoardTransferDialogState,
  type GroupMergeDialogState,
} from "@/components/contextMenu/WidgetActionDialogs"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Kbd } from "@/components/ui/kbd"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { boardHeight, boardPixelsPerUnit, boardWidth } from "@/lib/boardGeometry"
import { computeMediaAutoSizePx } from "@/media/mediaRuntime"
import {
  collectCanvasHitLayerGroups,
  defaultCopyWidgetName,
  expandBoardContextToggleIds,
  formatWidgetBatchLabel,
  hitTestCanvasContextLayer,
  isToggleBlockedByExternalAncestor,
  resolveBoardLayerGroupMenuState,
  type BoardContextRole,
  type CanvasSelectLayerBoard,
  type CanvasSelectLayerGroup,
  type CanvasSelectLayerNode,
} from "@/lib/canvasContextMenu"
import { listBoardLayerGroups } from "@/lib/layerGroups"
import {
  collectLayerDescendants,
  isBoardGroupPanel,
  resolveLayerEffectiveStates,
  resolveLayerParents,
} from "@/lib/layerHierarchy"
import {
  evaluateLight3dPolicy,
  probeRuntimeCapabilities,
  type RuntimeCapabilityReport,
} from "@/lib/gpuCapabilities"
import {
  applyWhaleTwinOneClickPerfOptimization,
  diagnoseWhaleTwinPerformanceBottlenecks,
  evaluateTelemetryThresholds,
} from "@/lib/telemetryDiagnostics"
import {
  computeCoordinateMeasurement,
  computePolygonAreaMeasurement,
  computePolylineDistanceMeasurement,
  type TwinSpatialMeasureMode,
} from "@/lib/twinSpatialMeasurement"
import {
  DEFAULT_BOARD_SETTINGS,
  isWhaleTwinLayer,
  type AlignmentAction,
  type BoardSettings,
  type ComponentCategoryId,
  type EditableBoard,
  type EditableLayer,
  type EditableScene,
  type EditorZoom,
  type LayerOrderAction,
  type WidgetConfig,
} from "@/lib/editorTypes"
import type { WhaleMap2dPlotTool } from "@/components/WhaleMap2dEditHud"
import { isWhaleMap2dTilePreset } from "@/lib/whaleMap2dRuntime"
import type { WhaleMap2dDraftPoint } from "@/components/WhaleMap2dViewportOverlay"

const WhaleMap2dEditHud = lazy(() =>
  import("@/components/WhaleMap2dEditHud").then((m) => ({
    default: m.WhaleMap2dEditHud,
  })),
)
const WhaleMap2dViewportOverlay = lazy(() =>
  import("@/components/WhaleMap2dViewportOverlay").then((m) => ({
    default: m.WhaleMap2dViewportOverlay,
  })),
)
import type { Scene, Vector } from "@/lib/projects"
import {
  TwinCanvasHost,
  executeChartInteractionAction,
  type ChartElementEventPayload,
  type ChartInteractionCallbacks,
  type EngineTelemetry,
  type TwinActiveRole,
  type TwinCanvasEvent,
  type TwinDocumentInput,
  type TwinHostStatus,
  type ViewportMetrics,
} from "@/lib/twinRenderer"
import type {
  TwinInteractionRule,
  TwinSceneDocumentFields,
  TwinSceneNode,
  TwinViewportShading,
} from "@/lib/twinSceneTypes"
import { TwinFxViewportToolbar } from "@/components/TwinFxViewportToolbar"
import { TwinSurfaceViewportToolbar } from "@/components/TwinSurfaceViewportToolbar"
import {
  ShbPositionIcon,
  ShbRotationIcon,
  ShbScalingIcon,
} from "@/components/TwinShanhaibiToolbarIcons"
import { TwinModelViewportToolbar } from "@/components/TwinModelViewportToolbar"
import { CanvasLoadingOverlay, type CanvasLoadingStage } from "@/components/CanvasLoadingOverlay"
import { formatAssetProgressBytes } from "@/lib/loaderLocale"
import {
  build3dCrosshairScreenLines,
  buildBrushFootprintWorldPoints,
  buildClosedLoopMidpoints,
  buildModelFootprintWorldPoints,
  classify3dDoubleClickAction,
  currentAddTimestampMs,
  DEFAULT_LIBRARY_PLACEMENT_OPTIONS,
  isSplinePathEditableNode,
  isVegetationBrushNode,
  normalizePlacementYawDeg,
  projectBrushPointsWithNormalBias,
  readModelPathConfig,
  readVegetationBrushToolParams,
  resolveModelInspectorRole,
  sampleModelPathCurvePolyline,
  snapWorldPositionToGrid,
  type LibraryPlacementOptions,
  type ModelTransformGizmoMode,
  type ModelViewportToolMode,
} from "@/lib/twinModelAuthoring"
import { resolveNodeModelRoleDefinition } from "@/lib/twinModelRoleRegistry"
import { TwinPlottingViewportToolbar } from "@/components/TwinPlottingViewportToolbar"
import {
  computeSmartAlignmentGuides,
  EMPTY_GUIDE_LINES,
  type GuideLines,
  type SmartGuideResult,
} from "@/lib/canvasGuides"
import { parseTwin3dFxActionTarget, type Twin3dFxAction } from "@/lib/layerInteractions"
import type { TwinSelectedTarget } from "@/lib/editorTypes"
import {
  getSceneTargetGizmoModes,
  restorePathAuthoringBaseline,
  type ParticleAuthoringState,
  type PathAuthoringState,
} from "@/lib/twinFxSceneAuthoring"
import type { TwinSceneDocument } from "@/lib/twinSceneTypes"
import {
  DEFAULT_TERRAIN_BRUSH_SIZE,
  DEFAULT_TERRAIN_BRUSH_SOFTNESS,
  adjustRiverAuthoringWidth,
  consumeBrushWheelDelta,
  defaultRibbonWidthForKind,
  insertSurfaceAuthoringPoint,
  isOpenPathAuthoringKind,
  isRibbonAuthoringKind,
  moveSurfaceAuthoringPoint,
  popSurfaceAuthoringPoint,
  resolveEffectiveTerrainSculptAction,
  resolveTerrainBrushShortcutPatch,
  resolveTerrainSculptMode,
  sampleCatmullRomRiverCorridor,
  stepTerrainBrushSize,
  type MaterialPaintState,
  type SurfaceAuthoringState,
} from "@/lib/twinSurfaceAuthoring"
import {
  getAllowedPlottingGizmoModes,
  getPlottingControlHandles,
  type PlottingAuthoringState,
  type PlottingGizmoMode,
} from "@/lib/twinPlottingAuthoring"
import { FxDiagnosticCode } from "@/lib/generated/canvas-event/fx-diagnostic-code"
import { evaluateDataCondition } from "@/lib/data/operations"
import type { Row } from "@/lib/data/tableParser"
import { resolveCanvasGroupSelection } from "@/lib/layerGroups"
import { twinInteractionRuleToLayerRule } from "@/lib/layerInteractions"
import { VIEW_ACTION } from "@/lib/twinSceneViews"
import { getMap3dDrillStack, isMap3dRootNode } from "@/lib/twinMap3dAuthoring"
import { resolveTwinSelectionPassParams } from "@/lib/twinDataBinding"
import {
  normalizeViewportWheelDeltas,
  resolveViewportWheelDispatch,
  safariGestureScaleToWheelDelta,
  type SafariGestureEvent,
} from "@/lib/viewportWheel"
import type { KitConditionContext } from "@/vendor/data-wind/data/dataConditions"
import { cn } from "@/lib/utils"

export { normalizeViewportWheelDeltas, resolveViewportWheelDispatch, safariGestureScaleToWheelDelta }

export type EditorViewportBootStatus = {
  ready: boolean
  stage?: CanvasLoadingStage
  error?: string
  deferBootForPrompt: boolean
}

export type EditorViewportProps = {
  boardId: string
  boardName?: string
  scene: EditableScene
  settings?: BoardSettings
  activeRole?: TwinActiveRole
  foreboard?: EditableBoard | null
  backboard?: EditableBoard | null
  selectedIndex?: number
  selectedIds?: string[]
  widthPx?: number
  heightPx?: number
  zoom: EditorZoom
  grid: boolean
  rulers: boolean
  guidesVisible?: boolean
  guidesLocked?: boolean
  customGuides?: GuideLines
  disabled: boolean
  canvasRef?: RefObject<HTMLCanvasElement | null>
  onSelect: (id?: string) => void
  onSelectIds?: (ids: string[]) => void
  onMoveLayer: (id: string, center: Vector) => void
  onMultiMoveLayers?: (moves: { id: string; center: Vector }[], label: string) => void
  onResizeLayer?: (
    id: string,
    center: Vector,
    size: Vector,
    rotation?: number,
    label?: string,
    rotationEuler?: Vector,
  ) => void
  /** 引擎宿主就绪回调（供组件封面截屏等使用）。 */
  onHostReady?: (host: TwinCanvasHost | null) => void
  /** 引擎启动状态变更回调（供外层整页骨架屏衔接至首帧就绪）。 */
  onBootStatusChange?: (status: EditorViewportBootStatus) => void
  /** 外层已渲染整页骨架屏加载遮罩时，避免视口内重复渲染第二份 CanvasLoadingOverlay。 */
  suppressLoadingOverlay?: boolean
  /** 预览弹层激活：主画布全屏化并切换为预览文档（单窗口复用）。 */
  previewActive?: boolean
  onLiveTransform?: (
    preview: {
      id: string
      center: Vector
      size: Vector
      rotation?: number
      rotationEuler?: Vector
    } | null
  ) => void
  onCameraChange?: (camera: { position: Vector; target: Vector }, commit: boolean) => void
  onEmbeddedCameraChange?: (
    layerId: string,
    camera: { position: Vector; target: Vector },
  ) => void
  onTelemetry?: (telemetry: EngineTelemetry) => void
  onDropPresetAt?: (presetId: string, center: Vector, hitTargetId?: string) => void
  onDropKitAt?: (kitId: string, center: Vector) => void
  onZoomChange: (zoom: EditorZoom) => void
  onFitPercentChange: (percent: number) => void
  onToggleRulers?: () => void
  onToggleGuidesVisible?: () => void
  onToggleGuidesLocked?: () => void
  onCustomGuidesChange?: (guides: GuideLines, label?: string) => void
  canPaste?: boolean
  canGroup?: boolean
  canUngroup?: boolean
  onCopy?: () => void
  onPaste?: () => void
  onGroupSelection?: () => void
  onUngroupSelection?: (ids?: string[]) => void
  onLayerOrder?: (action: LayerOrderAction) => void
  onAlign?: (action: AlignmentAction) => void
  onToggleLock?: () => void
  onToggleHidden?: () => void
  onDelete?: () => void
  onFit?: () => void
  onToggleGrid?: () => void
  onOpenBackgroundSettings?: () => void
  isTwinEditMode?: boolean
  /** True when the left ComponentRail flyout drawer (~740px) is open, auto-hiding passive HUD bars on narrow viewports. */
  componentDrawerOpen?: boolean
  /** Suppresses the promptBeforeLoad Light-3D modal inside the authoring Editor. */
  suppressLight3dPrompt?: boolean
  twinEditName?: string
  onStationTool?: (tool: StationTool) => void
  stationPipe?: {
    planeY: number
    picking: boolean
    paths: { id: string; points: Vector[] }[]
    activeId: string
    onPoint: (point: Vector | null) => void
  }
  stationPanel?: ReactNode
  activeBrushMode?: "vegetationBrush" | "materialBrush" | "terrainSculpt" | null
  onTwinBrushPaintAt?: (
    center: Vector,
    points?: Vector[],
    options?: {
      ctrlKey?: boolean
      shiftKey?: boolean
      sampleGroundY?: (x: number, z: number) => number | undefined
    },
  ) => void
  terrainPickingActive?: boolean
  onTerrainVertexPick?: (center: Vector) => void
  selectedTwinTarget?: TwinSelectedTarget
  activeMaterialPaint?: MaterialPaintState | null
  onPaintMaterialAtNode?: (nodeId: string, materialId: string) => void
  onExitMaterialPaint?: () => void
  surfaceAuthoring?: SurfaceAuthoringState | null
  onUpdateSurfaceAuthoring?: (next: SurfaceAuthoringState | null) => void
  onCancelSurfaceAuthoring?: () => void
  onCommitSurfaceAuthoring?: () => void
  onStartSurfaceAuthoring?: (nodeId: string) => void
  onSurfacePointPick?: (worldPos: Vector) => void
  plottingAuthoring?: PlottingAuthoringState | null
  onUpdatePlottingAuthoring?: (next: PlottingAuthoringState | null) => void
  onCommitPlottingAuthoring?: () => void
  onStartPlottingAuthoring?: (nodeId: string) => void
  onPlottingPointPick?: (worldPos: Vector) => void
  onPlottingHoverPreview?: (worldPos: Vector) => void
  onPlottingControlHandleDrag?: (
    nodeId: string,
    handleIndex: number,
    worldPos: Vector,
    commit: boolean,
  ) => void
  onPlottingMidpointInsert?: (
    nodeId: string,
    afterIndex: number,
    worldPos: Vector,
  ) => number | null
  pathAuthoring?: PathAuthoringState | null
  onUpdatePathAuthoring?: (next: PathAuthoringState | null) => void
  onCancelPathAuthoring?: () => void
  onCommitPathAuthoring?: () => void
  onDraftUpdatePathOffset?: (nodeId: string, nextOffset: Vector) => void
  onPathPointPick?: (worldPos: Vector) => void
  particleAuthoring?: ParticleAuthoringState | null
  onUpdateParticleAuthoring?: (next: ParticleAuthoringState | null) => void
  onParticlePointPick?: (worldPos: Vector) => void
  onUpdateTwinScene?: (updater: (prev: TwinSceneDocument) => TwinSceneDocument, label?: string) => void
  onAddShallowWaterProducer?: (targetId: string) => void
  onPatchSelectedSurfaceProps?: (patch: Record<string, unknown>, label?: string) => void
  onPatchSurfaceNodeById?: (
    nodeId: string,
    patch: Record<string, unknown>,
    label?: string,
  ) => void
  selectedIsWhaleTwin?: boolean
  onEnterTwin3D?: (id: string) => void
  onExitTwin3D?: () => void
  viewportShading?: TwinViewportShading
  onViewportShadingChange?: (shading: TwinViewportShading) => void
  debugHudOpen?: boolean
  onToggleDebugHud?: () => void
  onLight3dChoice?: (enableLight3d: boolean) => void
  underlayLayers?: EditableLayer[]
  underlayBackground?: string | null
  underlayOpacity?: number
  overlayLayers?: EditableLayer[]
  overlayOpacity?: number
  conditionContext?: KitConditionContext
  linkedByLayer?: ReadonlyMap<string, unknown>
  missingSlotLayerIds?: ReadonlySet<string>
  onChartElementClick?: (event: {
    layerId: string
    seriesIndex: number
    dataIndex: number
    category: string
    numericValue?: number
  }) => void
  onChartElementCancel?: (event: {
    layerId: string
    seriesIndex: number
    dataIndex: number
    category: string
    categories?: string[]
  }) => void
  onChartLayerClick?: (event: { layerId: string; value?: string }) => void
  onControlPopup?: (
    targetId: string,
    payload?: string,
    meta?: { nodeId?: string; layerId?: string; event?: EditorViewport3dDtevEvent },
  ) => void
  onSwitchState?: (stateId: string, targetLayerId?: string) => void
  onToggleLayerVisibility?: (layerId: string, hidden: boolean) => void
  onLayerSelected3d?: (event: { layerId: string; nodeId?: string; ids: string[] }) => void
  boundRowsByNode?: ReadonlyMap<string, Row[]>
  onSwitchCamera?: (
    cameraId: string,
    presetId?: string,
    durationSec?: number,
    easing?: string,
  ) => void
  onMarkerAction?: (
    action: "select-marker" | "deselect-marker" | "switch-marker-view",
    nodeId: string,
    markerKey?: string,
    durationSec?: number,
  ) => void
  onPlottingDiagnostic?: (diag: {
    layerId: string
    nodeId: string
    code: number
    message: string
  }) => void
  onFxDiagnostic?: (diag: {
    layerId: string
    nodeId: string
    code: FxDiagnosticCode
    message: string
  }) => void
  onUpdateParam?: (key: string, value: string) => void
  onRefreshData?: (sourceId?: string) => void
  onNavigateBoard?: (boardId: string) => void
  onPatchMapWidgetConfig?: (layerId: string, widgetConfig: WidgetConfig) => void
  editingMap2dId?: string | null
  activeMap2dPlotTool?: WhaleMap2dPlotTool
  map2dDraftPoints?: readonly WhaleMap2dDraftPoint[]
  onAddMap2dDraftPoint?: (pt: WhaleMap2dDraftPoint) => void
  onFinishMap2dDraft?: () => void
  onUndoMap2dDraft?: () => void
  onCancelMap2dDraft?: () => void
  onCommitMap2dMultiVertex?: (
    layerId: string,
    tool: WhaleMap2dPlotTool,
    points: Array<[number, number]>,
  ) => void
  onEnterMap2dEdit?: (layerId: string) => void
  onExitMap2dEdit?: () => void
  onSelectMap2dPlotTool?: (tool: WhaleMap2dPlotTool) => void
  onSelectMap2dRegion?: (
    layerId: string,
    adcode: string,
    name: string,
    pos?: readonly [number, number],
  ) => void
  onMap2dEvent?: (layerId: string, payload: Record<string, unknown>) => void
  onOpenMap2dImageryImport?: () => void
  onTwin3dFxAction?: (
    action: Twin3dFxAction,
    rule: { target?: string; actionPayload?: string },
  ) => void
  onDrillUpMap3d?: (rootNode: TwinSceneNode, targetIndex: number) => void
  modelTransformGizmoMode?: ModelTransformGizmoMode
  onModelTransformGizmoModeChange?: (mode: ModelTransformGizmoMode) => void
  modelViewportToolMode?: ModelViewportToolMode
  onModelViewportToolModeChange?: (mode: ModelViewportToolMode) => void
  activeModelPathId?: string | null
  onCreateModelPath?: (parentId: string) => void
  onStartEditModelPath?: (pathNodeId: string) => void
  onPatchModelNodeProps?: (
    nodeId: string,
    patch: Record<string, unknown>,
    label?: string,
    syncPath?: boolean,
  ) => void
  onFinishModelPath?: (cancel: boolean) => void
  modelGroundPickActive?: boolean
  onModelGroundPick?: (worldPos: Vector) => void
  onCancelModelGroundPick?: () => void
  onModelPathPointDrag?: (
    pathNodeId: string,
    pointIndex: number,
    worldPos: Vector,
    commit: boolean,
  ) => void
  onModelPathPointInsert?: (pathNodeId: string, afterIndex: number, worldPos: Vector) => void
  onModelPathPointRemove?: (pathNodeId: string, pointIndex: number) => void
  libraryPlacementOptions?: LibraryPlacementOptions
  onLibraryPlacementOptionsChange?: (next: LibraryPlacementOptions) => void
  onUndoLastLibraryPiece?: (managerId: string) => void
  draggingPresetPreview?: {
    id: string
    name: string
    defaultSize3D: Vector
    subCategory?: string
  } | null
  onDropModelFiles?: (files: File[]) => void
  onAltCloneLayer?: (params: {
    id: string
    startCenter: Vector
    startSize: Vector
    startRotation?: number
    targetCenter: Vector
    targetSize: Vector
    targetRotation?: number
  }) => void
  /** Passive pointer/click notification on 2D layers (e.g. edit-mode Extension runtime). */
  onWidgetPointerEvent?: (event: {
    kind: "layer-click" | "layer-mouseenter" | "layer-mouseleave"
    layerId: string
    value?: string
  }) => void
  projectName?: string
  atCapacity?: boolean
  moveTargetBoards?: Array<{ id: string; name: string }>
  copyTargetBoards?: Array<{ id: string; name: string }>
  selectLayerBoards?: CanvasSelectLayerBoard[]
  onReloadLayer?: (id: string) => void
  onRenameLayer?: (id: string, name: string) => void
  onRemoveMany?: (ids: string[]) => void
  onBatchUpdateLayers?: (
    updates: { id: string; patch: Partial<Pick<EditableLayer, "name" | "locked" | "hidden" | "widgetConfig">> }[],
    label?: string,
  ) => void
  onReorderLayer?: (id: string, target: number) => void
  onMoveLayersToBoard?: (ids: string[], targetBoardId: string, name?: string) => void
  onCopyLayersToBoard?: (ids: string[], targetBoardId: string, name?: string) => void
  onDuplicateLayer?: (id: string) => void
  onCopyLayerInteraction?: (id: string) => void
  onCopyLayerStyle?: (id: string) => void
  onSaveToAssetLibrary?: (id: string) => void
  onWrapInGroup?: (ids: string[]) => string | void
  onMoveToGroup?: (ids: string[], groupId: string, groupName: string) => void
  onSelectBoardLayer?: (role: BoardContextRole, boardId: string, layerId: string) => void
}

const VIEWPORT_LAYER_CATEGORY_ICONS: Record<Exclude<ComponentCategoryId, "all">, LucideIcon> = {
  chart: BarChart3,
  text: Type,
  media: Image,
  control: Sliders,
  map: MapPin,
  "3d": Box,
  topology: Network,
  suite: LayoutTemplate,
}

type ViewportLayerIconComponent = LucideIcon | ComponentType<{ className?: string }>

function getViewportLayerIcon(layer: EditableLayer): ViewportLayerIconComponent {
  const kind = layer.media?.kind
  if (kind === "image" || layer.presetId === "media-image") return ShanhaibiMediaImageIcon
  if (kind === "video" || layer.presetId === "media-video") return ShanhaibiMediaVideoIcon
  if (kind === "monitor" || layer.presetId === "media-monitor") return ShanhaibiMediaMonitorIcon
  if (kind === "carousel" || layer.presetId === "media-carousel") return ShanhaibiMediaCarouselIcon
  if (kind === "carouselVideo" || layer.presetId === "media-carousel-video") return ShanhaibiMediaCarouselVideoIcon
  if (kind === "pdf" || layer.presetId === "media-pdf") return ShanhaibiMediaPdfIcon
  if (kind === "audio" || layer.presetId === "media-audio") return ShanhaibiMediaAudioIcon
  if (layer.category && layer.category !== "all") {
    return VIEWPORT_LAYER_CATEGORY_ICONS[layer.category]
  }
  return RectangleHorizontal
}

function resolveViewportLayerName(layer: EditableLayer, index: number): string {
  return layer.name?.trim() || `图层 ${index + 1}`
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function roundToBoardPixel(value: number): number {
  return Math.round(value * boardPixelsPerUnit) / boardPixelsPerUnit
}

function isEditableTarget(target: EventTarget | null): boolean {
  const element =
    target instanceof HTMLElement
      ? target
      : target instanceof Node
        ? target.parentElement
        : null
  if (!element) return false
  if (element.isContentEditable) return true
  const tag = element.tagName
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT"
}

export function applySessionLight3dChoiceToScene(
  scene: EditableScene,
  choice: boolean | undefined,
): EditableScene {
  if (choice === undefined) return scene
  const targetMode = choice ? "on" : "off"
  let nextScene = scene
  if (scene.sceneSettings?.light3d?.mode === "promptBeforeLoad") {
    nextScene = {
      ...nextScene,
      sceneSettings: {
        ...nextScene.sceneSettings,
        light3d: { ...scene.sceneSettings.light3d, mode: targetMode },
      },
    }
  }
  if (nextScene.cuboids.some((l) => l.twinScene?.sceneSettings?.light3d?.mode === "promptBeforeLoad")) {
    nextScene = {
      ...nextScene,
      cuboids: nextScene.cuboids.map((layer) => {
        if (layer.twinScene?.sceneSettings?.light3d?.mode !== "promptBeforeLoad") return layer
        return {
          ...layer,
          twinScene: applySessionLight3dChoiceToScene(layer.twinScene, choice),
        }
      }),
    }
  }
  return nextScene
}

export type EditorViewport3dDtevEvent = Extract<
  TwinCanvasEvent,
  {
    type:
      | "layerSelected"
      | "objectClicked"
      | "objectHoverEnter"
      | "objectHoverLeave"
      | "markerClicked"
      | "markerSelected"
      | "markerDeselected"
      | "distanceNear"
      | "distanceFar"
      | "frustumEnter"
      | "frustumExit"
      | "shallowWaterUpdate"
      | "presetViewReached"
      | "walkPatrolFinished"
      | "pointerLockChanged"
      | "cameraFocusNearVertical"
      | "cameraFocusFarVertical"
  }
>

const VIEWPORT_DTEV_TRIGGER_MAP: Record<string, readonly string[]> = {
  layerSelected: ["layerSelected", "layer-selected", "select", "objectSelect"],
  objectClicked: ["objectClick", "object-click", "objectClicked", "click"],
  objectHoverEnter: ["objectHoverEnter", "object-hover-enter", "mouseenter"],
  objectHoverLeave: ["objectHoverLeave", "object-hover-leave", "mouseleave"],
  markerClicked: [
    "markerClick",
    "marker-click",
    "markerClicked",
    "objectClick",
    "object-click",
    "objectClicked",
    "click",
  ],
  markerSelected: ["markerSelect", "marker-select", "markerSelected"],
  markerDeselected: ["markerDeselect", "marker-deselect", "markerDeselected"],
  distanceNear: ["distanceNear", "distance-near"],
  distanceFar: ["distanceFar", "distance-far"],
  frustumEnter: ["frustumEnter", "frustum-enter"],
  frustumExit: ["frustumExit", "frustum-exit"],
  shallowWaterUpdate: ["shallowWaterUpdate", "shallow-water-update"],
  cameraFocusNearVertical: ["cameraFocusNearVertical"],
  cameraFocusFarVertical: ["cameraFocusFarVertical"],
}

const VIEWPORT_DTEV_CUSTOM_EVENT_MAP: Record<EditorViewport3dDtevEvent["type"], string> = {
  layerSelected: "dt:layer-selected",
  objectClicked: "dt:object-clicked",
  objectHoverEnter: "dt:object-hover-enter",
  objectHoverLeave: "dt:object-hover-leave",
  markerClicked: "dt:marker-clicked",
  markerSelected: "dt:marker-selected",
  markerDeselected: "dt:marker-deselected",
  distanceNear: "dt:distance-near",
  distanceFar: "dt:distance-far",
  frustumEnter: "dt:frustum-enter",
  frustumExit: "dt:frustum-exit",
  shallowWaterUpdate: "dt:shallow-water-update",
  presetViewReached: "dt:preset-view-reached",
  walkPatrolFinished: "dt:walk-patrol-finished",
  pointerLockChanged: "dt:pointer-lock-changed",
  cameraFocusNearVertical: "dt:camera-focus-near-vertical",
  cameraFocusFarVertical: "dt:camera-focus-far-vertical",
}

export type EditorViewportPopupOverlay = {
  panelUid: string
  nodeId: string
  markerKey?: string
  mode: "3dFollow" | "2dFollow" | "2dFixed"
  showMode: "all" | "carousel" | "hover" | "click"
  open: boolean
  size: [number, number]
  offset: [number, number, number]
}

export type EditorViewportDtevContext = {
  scene: EditableScene
  isBoard: boolean
  boundRowsByNode?: ReadonlyMap<string, Row[]>
  conditionContext?: KitConditionContext
  layerRows?: Row[]
  host?: TwinCanvasHost | null
  onSelect?: (id?: string) => void
  onSelectIds?: (ids: string[]) => void
  onLayerSelected3d?: (event: { layerId: string; nodeId?: string; ids: string[] }) => void
  onControlPopup?: (
    targetId: string,
    payload?: string,
    meta?: { nodeId?: string; layerId?: string; event?: EditorViewport3dDtevEvent },
  ) => void
  onSwitchState?: (stateId: string, targetLayerId?: string) => void
  onToggleLayerVisibility?: (layerId: string, hidden: boolean) => void
  onSwitchCamera?: (
    cameraId: string,
    presetId?: string,
    durationSec?: number,
    easing?: string,
  ) => void
  onMarkerAction?: (
    action: "select-marker" | "deselect-marker" | "switch-marker-view",
    nodeId: string,
    markerKey?: string,
    durationSec?: number,
  ) => void
  onUpdateParam?: (key: string, value: string) => void
  onRefreshData?: (sourceId?: string) => void
  onNavigateBoard?: (boardId: string) => void
  onPatchMapWidgetConfig?: (layerId: string, widgetConfig: WidgetConfig) => void
  onTwin3dFxAction?: (
    action: Twin3dFxAction,
    rule: { target?: string; actionPayload?: string },
  ) => void
  openPopups?: Map<string, boolean>
  activeMarkerByPanel?: Map<string, string>
  /** When true, `panelUid` resolves to a bound 2D board layer rendered natively in 3D space by Bevy Plan B. */
  isPlanBBoundLayer?: (panelUid: string) => boolean
  onPopupUpdate?: (popup: EditorViewportPopupOverlay) => void
  dispatchWindowEvent?: (name: string, detail: unknown) => void
  scopeKey?: string
}

function findTwinSceneForLayer(
  scene: EditableScene,
  layerId: string,
  nodeId?: string,
): TwinSceneDocumentFields | null {
  if (layerId) {
    const found = scene.cuboids.find((l) => l.id === layerId)
    if (found?.twinScene) return found.twinScene
  }
  if (
    nodeId &&
    !(scene.nodes ?? []).some((n) => n.id === nodeId) &&
    !(scene.cameras ?? []).some((c) => c.id === nodeId)
  ) {
    const embedded = scene.cuboids.find(
      (l) =>
        (l.twinScene?.nodes ?? []).some((n) => n.id === nodeId) ||
        (l.twinScene?.cameras ?? []).some((c) => c.id === nodeId),
    )
    if (embedded?.twinScene) return embedded.twinScene
  }
  return scene
}

function getViewportAcceptedTriggers(
  event: EditorViewport3dDtevEvent,
  nodes?: readonly TwinSceneNode[],
): readonly string[] {
  const nodeId = "nodeId" in event ? (event.nodeId ?? "") : ""
  if (
    event.type === "objectClicked" &&
    nodeId &&
    nodes?.some((n) => n.id === nodeId && n.kind === "marker")
  ) {
    return Array.from(
      new Set([
        ...(VIEWPORT_DTEV_TRIGGER_MAP.objectClicked ?? []),
        ...(VIEWPORT_DTEV_TRIGGER_MAP.markerClicked ?? []),
      ]),
    )
  }
  return VIEWPORT_DTEV_TRIGGER_MAP[event.type] ?? []
}

const lastSelected3dBySlot = new Map<string, Set<string>>()

function matchTwinRulesForViewport(
  rules: readonly TwinInteractionRule[] | undefined,
  event: EditorViewport3dDtevEvent,
  nodes?: readonly TwinSceneNode[],
  deselectedIds?: ReadonlySet<string>,
): TwinInteractionRule[] {
  const accepted = getViewportAcceptedTriggers(event, nodes)
  if (!Array.isArray(rules)) return []
  const nodeId = "nodeId" in event ? (event.nodeId ?? "") : ""
  const cameraId = "cameraId" in event ? (event.cameraId ?? "") : ""
  const markerId = "markerId" in event ? event.markerId : ""
  const markerKey = "markerKey" in event ? (event.markerKey ?? "") : ""
  const ids = event.type === "layerSelected" ? event.ids : []
  return rules.filter((rule) => {
    if (!rule || !rule.enabled) return false
    const targetNode = rule.targetNodeId?.trim()
    if (
      event.type === "layerSelected" &&
      (rule.trigger === "objectDeselect" ||
        rule.trigger === "object-deselect" ||
        rule.trigger === "unselect")
    ) {
      if (!deselectedIds || deselectedIds.size === 0) return false
      if (!targetNode || targetNode === "__all__" || targetNode === "*") return true
      return deselectedIds.has(targetNode)
    }
    if (accepted.length === 0 || !accepted.includes(rule.trigger)) return false
    if (
      (event.type === "cameraFocusNearVertical" || event.type === "cameraFocusFarVertical") &&
      typeof rule.triggerThreshold === "number" &&
      Number.isFinite(rule.triggerThreshold)
    ) {
      const prev =
        typeof event.prevDistanceM === "number" && Number.isFinite(event.prevDistanceM)
          ? event.prevDistanceM
          : undefined
      if (event.type === "cameraFocusNearVertical") {
        if (
          prev !== undefined
            ? !(prev > rule.triggerThreshold && event.distanceM <= rule.triggerThreshold)
            : event.distanceM > rule.triggerThreshold
        ) {
          return false
        }
      } else if (
        prev !== undefined
          ? !(prev <= rule.triggerThreshold && event.distanceM > rule.triggerThreshold)
          : event.distanceM <= rule.triggerThreshold
      ) {
        return false
      }
    }
    if (!targetNode || targetNode === "__all__" || targetNode === "*") return true
    return (
      targetNode === nodeId ||
      (cameraId !== "" && targetNode === cameraId) ||
      (markerId !== "" && targetNode === markerId) ||
      (markerKey !== "" && targetNode === markerKey) ||
      ids.includes(targetNode)
    )
  })
}

function resolveViewportPopupTransition(
  nodes: readonly TwinSceneNode[] | undefined,
  event: EditorViewport3dDtevEvent,
  _openPopups: ReadonlyMap<string, boolean>,
  activeMarkerByPanel?: Map<string, string>,
  deselectedIds?: ReadonlySet<string>,
): EditorViewportPopupOverlay | null {
  if (!Array.isArray(nodes)) return null
  let nodeId = "nodeId" in event ? (event.nodeId ?? "") : ""
  let closingFromDeselect = false
  if (event.type === "layerSelected" && deselectedIds && deselectedIds.size > 0) {
    const selectedNode = nodeId ? nodes.find((n) => n.id === nodeId) : undefined
    const selectedHasPopup = Boolean(
      selectedNode &&
        selectedNode.popup?.enabled !== false &&
        (selectedNode.popup?.panelUid?.trim() ||
          selectedNode.props?.["mark-panel-uid"] ||
          selectedNode.props?.["panel-uid"]),
    )
    if (!selectedHasPopup) {
      for (const did of deselectedIds) {
        const prevNode = nodes.find((n) => n.id === did)
        if (!prevNode || prevNode.popup?.enabled === false) continue
        const prevUid =
          prevNode.popup?.panelUid?.trim() ||
          String(prevNode.props?.["mark-panel-uid"] ?? prevNode.props?.["panel-uid"] ?? "").trim()
        if (prevUid) {
          nodeId = prevNode.id
          closingFromDeselect = true
          break
        }
      }
    }
  }
  if (!nodeId) return null
  const node = nodes.find((n) => n.id === nodeId)
  if (!node) return null

  const markerKey =
    ("markerKey" in event ? event.markerKey : undefined) ??
    ("markerId" in event ? event.markerId : undefined)
  let panelUid = node.popup?.panelUid?.trim()
  if (markerKey && node.props && Array.isArray(node.props.items)) {
    const item = (node.props.items as Array<Record<string, unknown>>).find(
      (it) => it && (it.key === markerKey || it.id === markerKey),
    )
    if (item && typeof item.popupPanelUid === "string" && item.popupPanelUid.trim()) {
      panelUid = item.popupPanelUid.trim()
    }
  }
  if (!panelUid && node.props) {
    const rawUid = node.props["mark-panel-uid"] ?? node.props["panel-uid"]
    if (typeof rawUid === "string" && rawUid.trim()) panelUid = rawUid.trim()
  }
  if (!panelUid || (node.popup && node.popup.enabled === false)) return null

  const rawMode =
    node.popup?.mode ??
    (typeof node.props?.["mark-panel-way"] === "string" ? node.props["mark-panel-way"] : undefined)
  const mode: EditorViewportPopupOverlay["mode"] =
    rawMode === "3dFollow" || rawMode === "threeDFollow" || rawMode === "3D"
      ? "3dFollow"
      : rawMode === "2dFixed" || rawMode === "twoDFixed" || rawMode === "2D_static"
        ? "2dFixed"
        : "2dFollow"
  const rawShow =
    node.popup?.showMode ??
    (typeof node.props?.["mark-panel-show-mode"] === "string"
      ? node.props["mark-panel-show-mode"]
      : undefined)
  const showMode: EditorViewportPopupOverlay["showMode"] =
    rawShow === "all" || rawShow === "all-show" || rawShow === "default-show"
      ? "all"
      : rawShow === "carousel" || rawShow === "carousel-show"
        ? "carousel"
        : rawShow === "hover" || rawShow === "hover-show"
          ? "hover"
          : "click"
  const syncHoverClick = Boolean(node.popup?.syncHoverClick)

  let open: boolean | null = null
  if (showMode === "all") open = true
  else if (showMode === "hover") {
    if (event.type === "objectHoverEnter") open = true
    else if (event.type === "objectHoverLeave") open = false
    else if (syncHoverClick && closingFromDeselect) open = false
    else if (syncHoverClick && (event.type === "markerSelected" || event.type === "objectClicked")) open = true
    else if (syncHoverClick && event.type === "markerDeselected") open = false
  } else if (showMode === "click") {
    if (closingFromDeselect) {
      open = false
    } else if (
      event.type === "markerSelected" ||
      event.type === "objectClicked" ||
      event.type === "markerClicked" ||
      (event.type === "layerSelected" && event.ids.includes(node.id))
    ) {
      open = true
      if (markerKey && activeMarkerByPanel) {
        activeMarkerByPanel.set(panelUid, markerKey)
      }
    } else if (event.type === "markerDeselected") {
      const currentOwner = activeMarkerByPanel?.get(panelUid)
      if (currentOwner && markerKey && currentOwner !== markerKey) {
        return null
      }
      open = false
      if (activeMarkerByPanel) {
        activeMarkerByPanel.delete(panelUid)
      }
    } else if (syncHoverClick && event.type === "objectHoverEnter") open = true
    else if (syncHoverClick && event.type === "objectHoverLeave") open = false
  } else if (showMode === "carousel") {
    if (event.type === "markerSelected") {
      open = true
      if (markerKey && activeMarkerByPanel) {
        activeMarkerByPanel.set(panelUid, markerKey)
      }
    } else if (event.type === "markerDeselected") {
      const currentOwner = activeMarkerByPanel?.get(panelUid)
      if (currentOwner && markerKey && currentOwner !== markerKey) {
        return null
      }
      open = false
      if (activeMarkerByPanel) {
        activeMarkerByPanel.delete(panelUid)
      }
    }
  }
  if (open === null) return null

  return {
    panelUid,
    nodeId: node.id,
    ...(markerKey ? { markerKey } : {}),
    mode,
    showMode,
    open,
    size: node.popup?.size ?? [280, 160],
    offset: node.popup?.offset ?? [0, 1.5, 0],
  }
}

type PendingViewportDelayEntry = {
  timer: ReturnType<typeof setTimeout>
  action: string
  scopeKey: string
}

const pendingViewportDelayTimers = new Set<PendingViewportDelayEntry>()
let viewportDispatchEpoch = 0

export function cancelEditorViewportDelayTimers(opts?: {
  scopeKey?: string
  actionFilter?: string
}): void {
  if (!opts?.scopeKey && !opts?.actionFilter) {
    viewportDispatchEpoch += 1
  }
  for (const entry of Array.from(pendingViewportDelayTimers)) {
    if (opts?.scopeKey && entry.scopeKey !== opts.scopeKey) continue
    if (opts?.actionFilter && entry.action !== opts.actionFilter) continue
    clearTimeout(entry.timer)
    pendingViewportDelayTimers.delete(entry)
  }
}

export function dispatchEditorViewport3dDtevEvent(
  event: TwinCanvasEvent,
  ctx: EditorViewportDtevContext,
): boolean {
  if (!(event.type in VIEWPORT_DTEV_CUSTOM_EVENT_MAP)) {
    return false
  }
  const dtev = event as EditorViewport3dDtevEvent
  const customEventName = VIEWPORT_DTEV_CUSTOM_EVENT_MAP[dtev.type]

  let deselectedIds: Set<string> | undefined
  if (dtev.type === "layerSelected") {
    const slotKey = dtev.layerId || "__scene__"
    const nextIdSet = new Set(dtev.ids.length > 0 ? dtev.ids : dtev.nodeId ? [dtev.nodeId] : [])
    const prevIdSet = lastSelected3dBySlot.get(slotKey)
    if (prevIdSet && prevIdSet.size > 0) {
      deselectedIds = new Set<string>()
      for (const prevId of prevIdSet) {
        if (!nextIdSet.has(prevId)) deselectedIds.add(prevId)
      }
    }
    lastSelected3dBySlot.set(slotKey, nextIdSet)
    ctx.onLayerSelected3d?.(dtev)
    if (!ctx.isBoard) {
      const nextIds = Array.from(nextIdSet)
      if (ctx.onSelectIds) ctx.onSelectIds(nextIds)
      else ctx.onSelect?.(nextIds[0])
    }
  }

  const layerId = "layerId" in dtev ? (dtev.layerId ?? "") : ""
  const nodeId = "nodeId" in dtev ? (dtev.nodeId ?? "") : ""
  const cameraId = "cameraId" in dtev ? (dtev.cameraId ?? "") : ""
  const twinDoc = findTwinSceneForLayer(ctx.scene, layerId, nodeId || cameraId)
  const layerObj = layerId ? ctx.scene.cuboids.find((l) => l.id === layerId) : undefined
  const markerKey = "markerKey" in dtev ? dtev.markerKey : undefined
  const markerId = "markerId" in dtev ? dtev.markerId : undefined
  const matchedNode = nodeId ? twinDoc?.nodes?.find((n) => n.id === nodeId) : undefined
  const boundRows = nodeId ? ctx.boundRowsByNode?.get(nodeId) : undefined
  const matchedBoundRow = (() => {
    if (boundRows && boundRows.length > 0) {
      const targetKey = markerKey || markerId
      if (targetKey) {
        const hit = boundRows.find(
          (r) => String(r.key ?? r["mark-key"] ?? r.id ?? r.name ?? "") === targetKey,
        )
        if (hit) return hit
      }
      return boundRows[0]
    }
    if (matchedNode && Array.isArray(matchedNode.props?.items)) {
      const items = matchedNode.props.items as Array<Record<string, unknown>>
      const targetKey = markerKey || markerId
      const item = targetKey
        ? items.find((it) => it && (it.key === targetKey || it.id === targetKey))
        : items[0]
      if (item && typeof item === "object") return item
    }
    return undefined
  })()
  const eventRow: Record<string, unknown> = {
    ...matchedBoundRow,
    ...(nodeId ? { nodeId } : {}),
    ...(cameraId ? { cameraId } : {}),
    ...(markerId ? { markerId } : {}),
    ...(markerKey ? { markerKey } : {}),
    ...("markerState" in dtev && dtev.markerState !== undefined
      ? { markerState: dtev.markerState }
      : {}),
    ...("monomerId" in dtev && dtev.monomerId !== undefined
      ? { monomerId: dtev.monomerId }
      : {}),
    ...("distanceM" in dtev && dtev.distanceM !== undefined
      ? { distanceM: dtev.distanceM }
      : {}),
    ...("updateCount" in dtev && dtev.updateCount !== undefined
      ? { updateCount: dtev.updateCount }
      : {}),
  }

  const callbacks: ChartInteractionCallbacks = {
    controlPopup: (targetId, payload) => {
      const meta = {
        ...(nodeId ? { nodeId } : {}),
        ...(layerId ? { layerId } : {}),
        event: dtev,
      }
      if (ctx.onControlPopup) {
        ctx.onControlPopup(targetId, payload, meta)
      } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:control-popup", { detail: { targetId, payload, ...meta } }),
        )
      }
    },
    switchState: (stateId, targetLayerId) => {
      if (ctx.onSwitchState) {
        ctx.onSwitchState(stateId, targetLayerId)
      } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:switch-state", { detail: { stateId, targetId: targetLayerId, event: dtev } }),
        )
      }
    },
    getLayer: (id) => {
      const direct = ctx.scene.cuboids.find((l) => l.id === id)
      if (direct) return direct
      const sepIdx = id.indexOf("::")
      const slotId = sepIdx >= 0 ? id.slice(0, sepIdx).trim() : ""
      const targetNodeId = sepIdx >= 0 ? id.slice(sepIdx + 2).trim() : id
      if (slotId) {
        const slotLayer = ctx.scene.cuboids.find((l) => l.id === slotId)
        const hit = slotLayer?.twinScene?.nodes?.find((n) => n.id === targetNodeId)
        if (hit) return { id, hidden: hit.visible === false } as EditableLayer
      }
      const twinHit =
        twinDoc?.nodes?.find((n) => n.id === targetNodeId) ??
        ctx.scene.nodes?.find((n) => n.id === targetNodeId)
      if (twinHit) return { id, hidden: twinHit.visible === false } as EditableLayer
      for (const l of ctx.scene.cuboids) {
        const hit = l.twinScene?.nodes?.find((n) => n.id === targetNodeId)
        if (hit) return { id, hidden: hit.visible === false } as EditableLayer
      }
      return undefined
    },
    updateLayer: (id, patch) => {
      if (patch.hidden !== undefined) {
        if (ctx.onToggleLayerVisibility) {
          ctx.onToggleLayerVisibility(id, patch.hidden)
        } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(
            new CustomEvent("dt:layer-visibility", { detail: { targetId: id, hidden: patch.hidden } }),
          )
        }
      }
    },
    switchCamera: (cameraId, presetId, durationSec, easing) => {
      if (ctx.onSwitchCamera) {
        ctx.onSwitchCamera(cameraId, presetId, durationSec, easing)
      } else if (ctx.host) {
        if (presetId) ctx.host.flyToCameraPreset(cameraId, presetId, durationSec ?? 0.8, easing)
        else if (cameraId) ctx.host.setActiveCamera(cameraId)
      }
    },
    selectMarker: (slotId, targetMarkerId) => {
      if (ctx.onMarkerAction) {
        ctx.onMarkerAction("select-marker", slotId, targetMarkerId)
      } else {
        ctx.host?.selectMarker?.(slotId, targetMarkerId)
      }
    },
    deselectMarker: (slotId, targetMarkerId) => {
      if (ctx.onMarkerAction) {
        ctx.onMarkerAction("deselect-marker", slotId, targetMarkerId)
      } else {
        ctx.host?.deselectMarker?.(slotId, targetMarkerId)
      }
    },
    switchMarkerView: (slotId, targetMarkerId, durationSec) => {
      if (ctx.onMarkerAction) {
        ctx.onMarkerAction("switch-marker-view", slotId, targetMarkerId, durationSec)
      } else {
        ctx.host?.focusMarkerView?.(slotId, targetMarkerId, durationSec)
      }
    },
    focusObjectView: (slotId, targetNodeId, durationSec) => {
      if (ctx.onMarkerAction) {
        ctx.onMarkerAction("switch-marker-view", slotId, targetNodeId, durationSec)
      } else {
        ctx.host?.focusMarkerView?.(slotId, targetNodeId, durationSec ?? 0.8)
      }
    },
    updateParam: ctx.onUpdateParam,
    refreshData: ctx.onRefreshData,
    navigateBoard: ctx.onNavigateBoard,
    triggerTwin3dFx: (action, rule) => {
      if (ctx.onTwin3dFxAction) {
        ctx.onTwin3dFxAction(action, rule)
      } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        const parsed = parseTwin3dFxActionTarget(rule, layerId || nodeId)
        window.dispatchEvent(
          new CustomEvent("dt:twin-3d-fx", {
            detail: {
              action,
              slotId: parsed.slotId || layerId,
              nodeId: parsed.nodeId,
              payload: rule.actionPayload,
              event: dtev,
            },
          }),
        )
      }
    },
  }

  const payload: ChartElementEventPayload = {
    layerId: layerId || nodeId,
    seriesIndex: 0,
    dataIndex: 0,
    category: markerKey ?? markerId ?? (nodeId || layerId),
    ...("distanceM" in dtev
      ? { numericValue: dtev.distanceM }
      : "updateCount" in dtev
        ? { numericValue: dtev.updateCount }
        : {}),
    row: eventRow,
  }

  const passParams = resolveTwinSelectionPassParams(
    twinDoc,
    {
      type: dtev.type,
      layerId,
      nodeId,
      markerId,
      markerKey,
    },
    ctx.boundRowsByNode ?? new Map(),
  )
  for (const param of passParams) {
    if (ctx.onUpdateParam) {
      ctx.onUpdateParam(param.key, param.value)
    } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(
        new CustomEvent("dt:update-param", { detail: { key: param.key, value: param.value, event: dtev } }),
      )
    }
  }

  const rawLayerRows = (layerObj?.chart?.data as Record<string, unknown> | undefined)?.rows
  const layerChartRows: Row[] = Array.isArray(rawLayerRows)
    ? rawLayerRows.filter(
        (r): r is Row => r !== null && typeof r === "object" && !Array.isArray(r),
      )
    : []
  const evalRowsForTwin: Row[] =
    boundRows && boundRows.length > 0
      ? boundRows
      : ctx.layerRows && ctx.layerRows.length > 0
        ? ctx.layerRows
        : layerChartRows
  const evalRowsForLayer: Row[] =
    ctx.layerRows && ctx.layerRows.length > 0
      ? ctx.layerRows
      : layerChartRows.length > 0
        ? layerChartRows
        : (boundRows ?? [])

  const isConditionMatched = (dataConditionId: string | undefined, rows: Row[]): boolean => {
    if (!dataConditionId) return true
    const cc = ctx.conditionContext
    const condDef = cc?.conditions.find((c) => c.id === dataConditionId)
    if (!cc || !condDef) return false
    return evaluateDataCondition(condDef, rows, cc).matched
  }

  const delayScopeKey = ctx.scopeKey ?? "__default__"
  const capturedDispatchEpoch = viewportDispatchEpoch
  const runAction = (rule: ReturnType<typeof twinInteractionRuleToLayerRule>) => {
    if (rule.action === VIEW_ACTION) {
      ctx.host?.testLayerInteraction(layerId, rule)
    } else {
      executeChartInteractionAction(rule, payload, callbacks)
    }
  }
  const scheduleDelayedRule = (ruleToRun: ReturnType<typeof twinInteractionRuleToLayerRule>) => {
    const entry: PendingViewportDelayEntry = {
      timer: undefined as unknown as ReturnType<typeof setTimeout>,
      action: ruleToRun.action,
      scopeKey: delayScopeKey,
    }
    entry.timer = setTimeout(() => {
      pendingViewportDelayTimers.delete(entry)
      if (capturedDispatchEpoch !== viewportDispatchEpoch) return
      runAction(ruleToRun)
    }, ruleToRun.delayMs)
    pendingViewportDelayTimers.add(entry)
  }

  const slotLayerId = layerObj?.twinScene ? layerId : undefined
  const matchedTwin = matchTwinRulesForViewport(
    twinDoc?.interactions,
    dtev,
    twinDoc?.nodes,
    deselectedIds,
  )
  for (const r of matchedTwin) {
    if (r.trigger !== "data-condition" && r.dataConditionId) {
      const twinRuleRows = r.targetNodeId ? ctx.boundRowsByNode?.get(r.targetNodeId) : undefined
      const rowsToEval = twinRuleRows && twinRuleRows.length > 0 ? twinRuleRows : evalRowsForTwin
      if (!isConditionMatched(r.dataConditionId, rowsToEval)) continue
    }
    const layerRule = twinInteractionRuleToLayerRule(
      r,
      slotLayerId,
      twinDoc?.nodes,
      twinDoc?.cameras,
    )
    if (layerRule.delayMs > 0) {
      scheduleDelayedRule(layerRule)
    } else {
      runAction(layerRule)
    }
  }

  const accepted = getViewportAcceptedTriggers(dtev, twinDoc?.nodes)
  const matchedLayer = (layerObj?.interactions ?? []).filter(
    (r) =>
      r &&
      r.enabled &&
      accepted.includes(r.trigger) &&
      (r.trigger === "data-condition" || isConditionMatched(r.dataConditionId, evalRowsForLayer)),
  )
  for (const r of matchedLayer) {
    if (r.delayMs > 0) {
      scheduleDelayedRule(r)
    } else {
      runAction(r)
    }
  }

  const popupMap = ctx.openPopups ?? new Map<string, boolean>()
  const popupUpdate = resolveViewportPopupTransition(
    twinDoc?.nodes,
    dtev,
    popupMap,
    ctx.activeMarkerByPanel,
    deselectedIds,
  )
  if (popupUpdate) {
    popupMap.set(popupUpdate.panelUid, popupUpdate.open)
    if (!ctx.isPlanBBoundLayer?.(popupUpdate.panelUid)) {
      callbacks.controlPopup?.(popupUpdate.panelUid, popupUpdate.open ? "open" : "close")
      ctx.onPopupUpdate?.(popupUpdate)
    }
  }

  if (ctx.dispatchWindowEvent) {
    ctx.dispatchWindowEvent(customEventName, { ...dtev, popupUpdate })
  } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(customEventName, { detail: { ...dtev, popupUpdate } }))
  }

  return true
}

function AxisRuler({
  axis,
  length,
  origin,
  scale,
  canCreateGuide = false,
  onStartCreateGuide,
}: {
  axis: "x" | "y"
  length: number
  origin: number
  scale: number
  canCreateGuide?: boolean
  onStartCreateGuide?: (event: PointerEvent<HTMLDivElement>) => void
}) {
  const major = [50, 100, 200, 400, 800, 1600, 3200].find((step) => step * scale >= 55) ?? 6400
  const step = major / 5
  const spacing = step * scale
  const first = spacing > 0 ? Math.ceil(-origin / spacing) : 0
  const last = spacing > 0 ? Math.floor((length - origin) / spacing) : -1
  const count = Math.max(0, last - first + 1)

  return (
    <div
      className={cn(
        axis === "x" ? "editor-ruler-x border-b border-border" : "editor-ruler-y border-r border-border",
        "bg-card select-none",
        canCreateGuide && (axis === "x" ? "cursor-ns-resize" : "cursor-ew-resize")
      )}
      title={canCreateGuide ? (axis === "x" ? "向下拖拽创建水平辅助线" : "向右拖拽创建垂直辅助线") : undefined}
      onPointerDown={canCreateGuide ? onStartCreateGuide : undefined}
      aria-hidden="true"
    >
      {Array.from({ length: count }, (_, index) => {
        const tick = first + index
        const position = origin + tick * spacing
        const isMajor = tick % 5 === 0
        return (
          <div
            key={tick}
            className="editor-ruler-tick"
            data-major={isMajor}
            data-origin={tick === 0}
            style={axis === "x" ? { left: position } : { top: position }}
          >
            {isMajor && <span>{tick * step}</span>}
          </div>
        )
      })}
    </div>
  )
}

export function formatFxDiagnosticMessage(
  code: FxDiagnosticCode,
  rawMessage?: string,
): string {
  switch (code) {
    case FxDiagnosticCode.ExplodeAnimZeroPivots:
      return "子部件共享同一原点 (0,0,0)，无法爆炸分离"
    case FxDiagnosticCode.BuildingAnimNoFloors:
      return "目标节点缺少 楼栋>楼层>物体 层级结构"
    case FxDiagnosticCode.GltfAnimInvalidRange:
      return rawMessage?.trim() || "GLTF 动画帧范围无效（结束帧不能小于起始帧）"
    case FxDiagnosticCode.ParticleInvalidCapacity:
      return rawMessage?.trim() || "粒子系统容量超出有效范围 (1..20000)，已自动钳位"
    case FxDiagnosticCode.GltfAnimMissingClip:
      return rawMessage?.trim() || "GLTF 模型缺少指定的动画剪辑"
    case FxDiagnosticCode.PathAnimInsufficientWaypoints:
      return rawMessage?.trim() || "路径动画至少需要 2 个路径点"
    case FxDiagnosticCode.LightInvalidRange:
      return rawMessage?.trim() || "光源照射范围参数无效"
    case FxDiagnosticCode.GltfLoadFailed:
      return rawMessage?.trim() || "GLB/GLTF 模型加载失败"
    default:
      return rawMessage?.trim() || ""
  }
}

export type FxDiagnosticHostEvent = {
  type: "fxDiagnostic"
  layerId?: string
  nodeId?: string
  code?: FxDiagnosticCode
  message?: string
}

export type ExtractedFxDiagnostic = {
  layerId: string
  nodeId: string
  code: FxDiagnosticCode
  message: string
}

export function extractFxDiagnosticEvent(
  event: TwinCanvasEvent | FxDiagnosticHostEvent,
): ExtractedFxDiagnostic | null {
  if (event.type !== "fxDiagnostic") return null
  const code = (event.code ?? FxDiagnosticCode.None) as FxDiagnosticCode
  if (code === FxDiagnosticCode.None && !event.message) return null
  return {
    layerId: event.layerId ?? "",
    nodeId: event.nodeId ?? "",
    code,
    message: formatFxDiagnosticMessage(code, event.message),
  }
}

export function resolveBoardDoubleClickWhaleLayer(params: {
  cuboids: readonly EditableLayer[]
  boardX: number
  boardY: number
  widthPx: number
  heightPx: number
  primarySelectedLayer?: EditableLayer
  selectedIds: readonly string[]
}): EditableLayer | undefined {
  const {
    cuboids,
    boardX,
    boardY,
    widthPx,
    heightPx,
    primarySelectedLayer,
    selectedIds,
  } = params
  const sx = Math.max(1e-4, widthPx / boardWidth)
  const sy = Math.max(1e-4, heightPx / boardHeight)
  let hitWhale: EditableLayer | undefined
  for (let i = cuboids.length - 1; i >= 0; i -= 1) {
    const layer = cuboids[i]
    if (layer.hidden || layer.widgetConfig?.mouseThrough) continue
    const left = (layer.center[0] - layer.size[0] / 2 + boardWidth / 2) * sx
    const top = (layer.center[2] - layer.size[2] / 2 + boardHeight / 2) * sy
    const w = layer.size[0] * sx
    const h = layer.size[2] * sy
    if (
      boardX >= left &&
      boardX <= left + w &&
      boardY >= top &&
      boardY <= top + h
    ) {
      if (!isWhaleTwinLayer(layer)) {
        return undefined
      }
      hitWhale = layer
      break
    }
  }
  if (hitWhale) return hitWhale
  if (primarySelectedLayer && isWhaleTwinLayer(primarySelectedLayer)) {
    return primarySelectedLayer
  }
  if (selectedIds[0]) {
    const selectedWhale = cuboids.find(
      (l) => l.id === selectedIds[0] && isWhaleTwinLayer(l),
    )
    if (selectedWhale) return selectedWhale
  }
  const visibleWhales = cuboids.filter((l) => !l.hidden && isWhaleTwinLayer(l))
  return visibleWhales.length === 1 ? visibleWhales[0] : undefined
}

export function shouldInterceptTwinBrushPointer(params: {
  board: boolean
  isTwinEditMode: boolean
  previewActive: boolean
  disabled: boolean
  activeBrushMode?: "vegetationBrush" | "materialBrush" | "terrainSculpt" | null
  button: number
  spacePressed: boolean
  altKey: boolean
}): boolean {
  return (
    !params.board &&
    params.isTwinEditMode &&
    !params.previewActive &&
    !params.disabled &&
    Boolean(params.activeBrushMode) &&
    params.button === 0 &&
    !params.spacePressed &&
    !params.altKey
  )
}

/** Guard pointer capture so embedded 3D board right-drag/click (button === 2) is not hijacked. */
export function shouldCaptureViewportPointer(button: number, board: boolean): boolean {
  return button === 0 || button === 1 || (!board && button === 2)
}

/** Prevent native browser text selection and selection-drag when dragging/orbiting the canvas. */
export function shouldPreventViewportNativeMouseDown(
  button: number,
  board: boolean,
  previewActive: boolean,
): boolean {
  return button === 0 || button === 1 || !board || previewActive
}

/** Recognize genuine preset drags without accepting arbitrary page text/tab `text/plain` drags. */
export function isViewportPresetDragTypes(
  dataTransfer: { types: readonly string[] },
  options: {
    board: boolean
    isTwinEditMode: boolean
    hasDropPresetHandler: boolean
    hasActivePresetDrag: boolean
  },
): boolean {
  if (!options.hasDropPresetHandler) return false
  if (dataTransfer.types.includes("application/x-dt-preset")) return true
  return (
    !options.board &&
    options.isTwinEditMode &&
    options.hasActivePresetDrag &&
    dataTransfer.types.includes("text/plain")
  )
}

function blurActiveElementOutsideCanvas(canvasEl: EventTarget | null): void {
  if (typeof document === "undefined") return
  const active = document.activeElement
  if (
    active instanceof HTMLElement &&
    active !== document.body &&
    active !== document.documentElement &&
    active !== canvasEl
  ) {
    active.blur()
  }
}

function clearDocumentTextSelection(): void {
  if (typeof window === "undefined" || typeof window.getSelection !== "function") return
  const selection = window.getSelection()
  if (selection && selection.rangeCount > 0) {
    selection.removeAllRanges()
  }
}

/** Cycle 3D transform gizmo modes matching Shanhaibi (`position -> rotation -> scaling`). */
export function nextShanhaibiGizmoMode(
  current: "translate" | "rotate" | "scale" | "orbit",
): "translate" | "rotate" | "scale" {
  if (current === "translate") return "rotate"
  if (current === "rotate") return "scale"
  return "translate"
}

function rotatePointAround2d(
  px: number,
  py: number,
  cx: number,
  cy: number,
  angleRad: number,
): [number, number] {
  if (Math.abs(angleRad) < 1e-6) return [px, py]
  const dx = px - cx
  const dy = py - cy
  const sin = Math.sin(angleRad)
  const cos = Math.cos(angleRad)
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos]
}

function layerViewportRect2d(
  layer: EditableLayer,
  widthPx: number,
  heightPx: number,
  viewportMetrics: Pick<ViewportMetrics, "originX" | "originY" | "scaleX" | "scaleY">,
) {
  const sx = Math.max(1e-4, widthPx / boardWidth)
  const sy = Math.max(1e-4, heightPx / boardHeight)
  const rectX = (layer.center[0] - layer.size[0] / 2 + boardWidth / 2) * sx
  const rectY = (layer.center[2] - layer.size[2] / 2 + boardHeight / 2) * sy
  const rectW = Math.max(1, layer.size[0] * sx)
  const rectH = Math.max(1, layer.size[2] * sy)
  const vpX = viewportMetrics.originX + rectX * viewportMetrics.scaleX
  const vpY = viewportMetrics.originY + rectY * viewportMetrics.scaleY
  const vpW = rectW * viewportMetrics.scaleX
  const vpH = rectH * viewportMetrics.scaleY
  return { vpX, vpY, vpW, vpH }
}

/** Hit-test Shanhaibi-style top drag handle bar for selected/hovered `3d-whaletwin*` layers. */
export function isPointOnWhaleTwinDragBar(params: {
  cuboids: readonly EditableLayer[]
  selectedIds: readonly string[]
  hoveredLayerId?: string | null
  localX: number
  localY: number
  widthPx: number
  heightPx: number
  viewportMetrics: Pick<ViewportMetrics, "originX" | "originY" | "scaleX" | "scaleY">
  stageWidth: number
  stageHeight: number
}): string | null {
  const {
    cuboids,
    selectedIds,
    hoveredLayerId = null,
    localX,
    localY,
    widthPx,
    heightPx,
    viewportMetrics,
    stageWidth,
    stageHeight,
  } = params
  if (localX < 0 || localY < 0 || localX > stageWidth || localY > stageHeight) {
    return null
  }
  const selectedSet = new Set(selectedIds)
  const matchesBar = (layer: EditableLayer): boolean => {
    if (layer.hidden || layer.locked || layer.widgetConfig?.mouseThrough || !isWhaleTwinLayer(layer)) {
      return false
    }
    const { vpX, vpY, vpW, vpH } = layerViewportRect2d(layer, widthPx, heightPx, viewportMetrics)
    const barH = clamp(30 * viewportMetrics.scaleY, 16, 30)
    const [lx, ly] = rotatePointAround2d(
      localX,
      localY,
      vpX + vpW / 2,
      vpY + vpH / 2,
      -((layer.rotation ?? 0) * Math.PI) / 180,
    )
    if (selectedIds.length === 1 && selectedIds[0] === layer.id) {
      const topHandles: Array<[number, number]> = [
        [vpX, vpY],
        [vpX + vpW / 2, vpY],
        [vpX + vpW, vpY],
      ]
      for (const [hx, hy] of topHandles) {
        if (Math.hypot(lx - hx, ly - hy) <= 8) {
          return false
        }
      }
    }
    return lx >= vpX && lx <= vpX + vpW && ly >= vpY - barH && ly <= vpY
  }

  for (let i = cuboids.length - 1; i >= 0; i -= 1) {
    const layer = cuboids[i]
    if (selectedSet.has(layer.id) && matchesBar(layer)) {
      return layer.id
    }
  }
  if (hoveredLayerId) {
    const hoveredLayer = cuboids.find((l) => l.id === hoveredLayerId)
    if (hoveredLayer && matchesBar(hoveredLayer)) {
      return hoveredLayer.id
    }
  }
  return null
}

function hitTestTopInteractiveBoardLayerId(params: {
  cuboids: readonly EditableLayer[]
  localX: number
  localY: number
  widthPx: number
  heightPx: number
  viewportMetrics: Pick<ViewportMetrics, "originX" | "originY" | "scaleX" | "scaleY">
}): string | null {
  const { cuboids, localX, localY, widthPx, heightPx, viewportMetrics } = params
  const boardX = (localX - viewportMetrics.originX) / Math.max(1e-4, viewportMetrics.scaleX)
  const boardY = (localY - viewportMetrics.originY) / Math.max(1e-4, viewportMetrics.scaleY)
  if (boardX < 0 || boardY < 0 || boardX > widthPx || boardY > heightPx) {
    return null
  }
  for (let i = cuboids.length - 1; i >= 0; i -= 1) {
    const layer = cuboids[i]
    if (layer.hidden || layer.locked || layer.widgetConfig?.mouseThrough) continue
    const { vpX, vpY, vpW, vpH } = layerViewportRect2d(layer, widthPx, heightPx, viewportMetrics)
    const [lx, ly] = rotatePointAround2d(
      localX,
      localY,
      vpX + vpW / 2,
      vpY + vpH / 2,
      -((layer.rotation ?? 0) * Math.PI) / 180,
    )
    if (lx >= vpX && lx <= vpX + vpW && ly >= vpY && ly <= vpY + vpH) {
      return layer.id
    }
  }
  return null
}

function isInteractiveWhaleTwinCandidate(layer?: EditableLayer | null): layer is EditableLayer {
  return Boolean(layer && !layer.hidden && isWhaleTwinLayer(layer) && layer.widgetConfig?.shouldLoad !== false)
}

function isPointInsideLayerViewportRect(
  layer: EditableLayer,
  localX: number,
  localY: number,
  widthPx: number,
  heightPx: number,
  viewportMetrics: Pick<ViewportMetrics, "originX" | "originY" | "scaleX" | "scaleY">,
): boolean {
  const { vpX, vpY, vpW, vpH } = layerViewportRect2d(layer, widthPx, heightPx, viewportMetrics)
  const [lx, ly] = rotatePointAround2d(
    localX,
    localY,
    vpX + vpW / 2,
    vpY + vpH / 2,
    -((layer.rotation ?? 0) * Math.PI) / 180,
  )
  return lx >= vpX && lx <= vpX + vpW && ly >= vpY && ly <= vpY + vpH
}

/**
 * Resolves the interactive `3d-whaletwin*` / `Scene3D` layer under `(localX, localY)` on a 2D
 * board, prioritizing explicitly selected WhaleTwin components even when covered by 2D overlays or
 * locked, and falling back to uncovered top/backboard WhaleTwin bodies.
 */
export function isPointOverInteractiveWhaleTwin(params: {
  cuboids: readonly EditableLayer[]
  backboardLayers?: readonly EditableLayer[]
  selectedIds: readonly string[]
  localX: number
  localY: number
  widthPx: number
  heightPx: number
  viewportMetrics: Pick<ViewportMetrics, "originX" | "originY" | "scaleX" | "scaleY">
}): string | null {
  const {
    cuboids,
    backboardLayers,
    selectedIds,
    localX,
    localY,
    widthPx,
    heightPx,
    viewportMetrics,
  } = params
  if (selectedIds.length > 0) {
    const selectedSet = new Set(selectedIds)
    for (const layers of [cuboids, backboardLayers ?? []]) {
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        const layer = layers[i]
        if (!layer || !selectedSet.has(layer.id) || !isInteractiveWhaleTwinCandidate(layer)) {
          continue
        }
        if (isPointInsideLayerViewportRect(layer, localX, localY, widthPx, heightPx, viewportMetrics)) {
          return layer.id
        }
      }
    }
  }
  const topActiveId = hitTestTopInteractiveBoardLayerId({
    cuboids,
    localX,
    localY,
    widthPx,
    heightPx,
    viewportMetrics,
  })
  if (topActiveId) {
    const topLayer = cuboids.find((l) => l.id === topActiveId)
    return isInteractiveWhaleTwinCandidate(topLayer) ? topLayer.id : null
  }
  if (backboardLayers && backboardLayers.length > 0) {
    const topBackId = hitTestTopInteractiveBoardLayerId({
      cuboids: backboardLayers,
      localX,
      localY,
      widthPx,
      heightPx,
      viewportMetrics,
    })
    if (topBackId) {
      const backLayer = backboardLayers.find((l) => l.id === topBackId)
      return isInteractiveWhaleTwinCandidate(backLayer) ? backLayer.id : null
    }
  }
  return null
}

export function resolve3dDropCenter(params: {
  localX: number
  localY: number
  width: number
  height: number
  cameraPose?: { position: Vector; target: Vector } | null
  fovDeg?: number
}): Vector {
  const w = Math.max(1, params.width)
  const h = Math.max(1, params.height)
  const ndcX = (params.localX / w) * 2 - 1
  const ndcY = 1 - (params.localY / h) * 2
  const pose = params.cameraPose
  if (pose) {
    const [px, py, pz] = pose.position
    const [tx, ty, tz] = pose.target
    const fx = tx - px
    const fy = ty - py
    const fz = tz - pz
    const fLen = Math.hypot(fx, fy, fz)
    if (fLen > 1e-4) {
      const fux = fx / fLen
      const fuy = fy / fLen
      const fuz = fz / fLen
      // right = normalize(forward x worldUp)
      let rx = -fuz
      let rz = fux
      const rLen = Math.hypot(rx, rz)
      if (rLen > 1e-4) {
        rx /= rLen
        rz /= rLen
        // up = right x forward
        const ux = -rz * fuy
        const uy = rz * fux - rx * fuz
        const uz = rx * fuy
        const fovRad = ((params.fovDeg ?? 45) * Math.PI) / 180
        const tanHalf = Math.tan(fovRad / 2)
        const aspect = w / h
        const dx = fux + rx * (ndcX * tanHalf * aspect) + ux * (ndcY * tanHalf)
        const dy = fuy + uy * (ndcY * tanHalf)
        const dz = fuz + rz * (ndcX * tanHalf * aspect) + uz * (ndcY * tanHalf)
        if (Math.abs(dy) > 1e-3 && (py > 0 ? dy < 0 : dy > 0)) {
          const t = -py / dy
          if (t > 0 && t < 500) {
            return [
              clamp(Number((px + dx * t).toFixed(2)), tx - 80, tx + 80),
              0,
              clamp(Number((pz + dz * t).toFixed(2)), tz - 80, tz + 80),
            ]
          }
        }
      }
    }
  }
  return [
    Number((ndcX * 8).toFixed(2)),
    0,
    Number((-ndcY * 8).toFixed(2)),
  ]
}

/**
 * Unclamped ray-vs-horizontal-plane (`y = planeY`) intersection for large terrains (up to 10 km).
 * Returns `null` when the camera ray points into the sky / fails to hit `planeY` in front of the
 * camera, preventing sky hovers/clicks from snapping to the world origin.
 */
export function tryResolve3dTerrainPlanePoint(params: {
  localX: number
  localY: number
  width: number
  height: number
  cameraPose?: { position: Vector; target: Vector } | null
  fovDeg?: number
  planeY?: number
  orthoWidth?: number
}): Vector | null {
  const w = Math.max(1, params.width)
  const h = Math.max(1, params.height)
  const ndcX = (params.localX / w) * 2 - 1
  const ndcY = 1 - (params.localY / h) * 2
  const planeY = Number.isFinite(params.planeY) ? params.planeY! : 0
  const pose = params.cameraPose
  if (!pose) return null
  const [px, py, pz] = pose.position
  const [tx, ty, tz] = pose.target
  const fx = tx - px
  const fy = ty - py
  const fz = tz - pz
  const fLen = Math.hypot(fx, fy, fz)
  if (fLen <= 1e-4) return null
  const fux = fx / fLen
  const fuy = fy / fLen
  const fuz = fz / fLen
  let rx = -fuz
  let rz = fux
  const rLen = Math.hypot(rx, rz)
  if (rLen <= 1e-4) return null
  rx /= rLen
  rz /= rLen
  const ux = -rz * fuy
  const uy = rz * fux - rx * fuz
  const uz = rx * fuy
  const fovRad = ((params.fovDeg ?? 45) * Math.PI) / 180
  const tanHalf = Math.tan(fovRad / 2)
  const aspect = w / h
  const ortho = params.orthoWidth !== undefined && params.orthoWidth > 0 ? params.orthoWidth : undefined
  const right = ortho === undefined ? ndcX * tanHalf * aspect : ndcX * ortho * .5
  const up = ortho === undefined ? ndcY * tanHalf : ndcY * ortho * .5 / aspect
  const ox = ortho === undefined ? px : px + rx * right + ux * up
  const oy = ortho === undefined ? py : py + uy * up
  const oz = ortho === undefined ? pz : pz + rz * right + uz * up
  const dx = ortho === undefined ? fux + rx * right + ux * up : fux
  const dy = ortho === undefined ? fuy + uy * up : fuy
  const dz = ortho === undefined ? fuz + rz * right + uz * up : fuz
  const relY = oy - planeY
  if (Math.abs(dy) > 1e-4 && (relY >= 0 ? dy < 0 : dy > 0)) {
    const t = -relY / dy
    if (t > 0 && t < 10_000) {
      return [
        clamp(Number((ox + dx * t).toFixed(2)), -5000, 5000),
        Number(planeY.toFixed(2)),
        clamp(Number((oz + dz * t).toFixed(2)), -5000, 5000),
      ]
    }
  }
  return null
}

/**
 * Unclamped ray-vs-horizontal-plane (`y = planeY`) fallback for large terrains (up to 10 km)
 * when WASM heightfield raycasting has no hit (e.g. cursor outside terrain or pre-WASM).
 */
export function resolve3dTerrainPlanePoint(params: {
  localX: number
  localY: number
  width: number
  height: number
  cameraPose?: { position: Vector; target: Vector } | null
  fovDeg?: number
  planeY?: number
}): Vector {
  return tryResolve3dTerrainPlanePoint(params) ?? resolve3dDropCenter(params)
}

const PLOTTING_PLACEMENT_CURSOR_STYLE =
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='8' fill='rgba(14,165,233,0.18)' stroke='%2338bdf8' stroke-width='1.6'/%3E%3Ccircle cx='16' cy='16' r='2' fill='%23facc15'/%3E%3Cpath d='M16 2v8M16 22v8M2 16h8M22 16h8' stroke='%23ffffff' stroke-width='1.8' stroke-linecap='round'/%3E%3C/svg%3E") 16 16, crosshair`

function encodeSvgCursorDataUri(svg: string): string {
  return svg
    .replace(/%/g, "%25")
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E")
    .replace(/#/g, "%23")
    .replace(/"/g, "%22")
}

const MODEL_PLACEMENT_CURSOR_SVG = [
  `<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'>`,
  `<defs>`,
  `<linearGradient id='t' x1='0%' y1='0%' x2='100%' y2='100%'><stop offset='0%' stop-color='#71717a'/><stop offset='55%' stop-color='#27272a'/><stop offset='100%' stop-color='#18181b'/></linearGradient>`,
  `<linearGradient id='l' x1='0%' y1='0%' x2='0%' y2='100%'><stop offset='0%' stop-color='#27272a'/><stop offset='100%' stop-color='#000000'/></linearGradient>`,
  `<linearGradient id='r' x1='0%' y1='0%' x2='100%' y2='100%'><stop offset='0%' stop-color='#09090b'/><stop offset='100%' stop-color='#000000'/></linearGradient>`,
  `<radialGradient id='sh' cx='50%' cy='50%' r='50%'><stop offset='0%' stop-color='#000' stop-opacity='.65'/><stop offset='65%' stop-color='#000' stop-opacity='.22'/><stop offset='100%' stop-color='#000' stop-opacity='0'/></radialGradient>`,
  `<linearGradient id='rim' x1='15%' y1='0%' x2='85%' y2='100%'><stop offset='0%' stop-color='#ffffff'/><stop offset='45%' stop-color='#d4d4d8' stop-opacity='.6'/><stop offset='100%' stop-color='#ffffff' stop-opacity='.85'/></linearGradient>`,
  `</defs>`,
  `<ellipse cx='16' cy='27' rx='9.5' ry='3.4' fill='url(#sh)'/>`,
  `<ellipse cx='16' cy='27' rx='5.2' ry='1.9' fill='none' stroke='#fff' stroke-opacity='.75' stroke-width='.9'/>`,
  `<ellipse cx='16' cy='27' rx='1.6' ry='.7' fill='#fff'/>`,
  `<path d='M16 4.5L25.5 9.8L16 15.1L6.5 9.8Z' fill='url(#t)'/>`,
  `<path d='M6.5 9.8L16 15.1V24.6L6.5 19.3Z' fill='url(#l)'/>`,
  `<path d='M16 15.1L25.5 9.8V19.3L16 24.6Z' fill='url(#r)'/>`,
  `<path d='M16 4.5L25.5 9.8V19.3L16 24.6L6.5 19.3V9.8Z' fill='none' stroke='url(#rim)' stroke-width='1.15' stroke-linejoin='round'/>`,
  `<path d='M7.2 10.2L16 15.1L24.8 10.2M16 15.1V24.1' fill='none' stroke='#fff' stroke-opacity='.82' stroke-width='.95' stroke-linecap='round' stroke-linejoin='round'/>`,
  `</svg>`,
].join("")

export const MODEL_PLACEMENT_CURSOR_STYLE = `url("data:image/svg+xml,${encodeSvgCursorDataUri(MODEL_PLACEMENT_CURSOR_SVG)}") 16 27, crosshair`

export interface ViewportStageCursorParams {
  board: boolean
  isTwinEditMode: boolean
  previewActive: boolean
  panning: boolean
  spacePressed: boolean
  hoveringWhaleDragBar: boolean
  spatialMeasureMode: TwinSpatialMeasureMode
  activeBrushMode: string | null | undefined
  terrainPickingActive: boolean
  modelGroundPickActive: boolean
  activeMaterialPaint: unknown
  plottingAuthoring: PlottingAuthoringState | null | undefined
  surfaceAuthoring: unknown
  pathAuthoring: unknown
  particleAuthoring: unknown
}

export interface ViewportStageCursorState {
  cursorClass: string
  cursorStyle?: string
  plottingCursorKind?: PlottingAuthoringState["placementKind"]
  modelPlacementCursor?: "obsidian-float-cube"
}

/**
 * Resolves viewport cursor styling with panning/space-grab taking priority over
 * custom SVG cursors (plotting, model-library floating obsidian cube) and generic crosshairs.
 */
export function resolveViewportStageCursor(
  params: ViewportStageCursorParams,
): ViewportStageCursorState {
  const {
    board,
    isTwinEditMode,
    previewActive,
    panning,
    spacePressed,
    hoveringWhaleDragBar,
    spatialMeasureMode,
    activeBrushMode,
    terrainPickingActive,
    modelGroundPickActive,
    activeMaterialPaint,
    plottingAuthoring,
    surfaceAuthoring,
    pathAuthoring,
    particleAuthoring,
  } = params
  if (previewActive) {
    return { cursorClass: "cursor-default" }
  }
  if (panning) {
    return { cursorClass: "cursor-grabbing" }
  }
  if (spacePressed) {
    return { cursorClass: "cursor-grab" }
  }
  if (!board && isTwinEditMode) {
    if (plottingAuthoring) {
      return {
        cursorClass: "cursor-crosshair",
        cursorStyle: PLOTTING_PLACEMENT_CURSOR_STYLE,
        plottingCursorKind: plottingAuthoring.placementKind,
      }
    }
    const otherToolActive =
      spatialMeasureMode !== "none" ||
      Boolean(activeBrushMode) ||
      terrainPickingActive ||
      Boolean(activeMaterialPaint) ||
      Boolean(surfaceAuthoring) ||
      Boolean(pathAuthoring) ||
      Boolean(particleAuthoring)
    if (modelGroundPickActive && !otherToolActive) {
      return {
        cursorClass: "cursor-crosshair",
        cursorStyle: MODEL_PLACEMENT_CURSOR_STYLE,
        modelPlacementCursor: "obsidian-float-cube",
      }
    }
  }
  if (
    !board &&
    (spatialMeasureMode !== "none" ||
      (isTwinEditMode &&
        (activeBrushMode ||
          terrainPickingActive ||
          modelGroundPickActive ||
          activeMaterialPaint ||
          Boolean(plottingAuthoring) ||
          Boolean(surfaceAuthoring) ||
          Boolean(pathAuthoring) ||
          Boolean(particleAuthoring))))
  ) {
    return { cursorClass: "cursor-crosshair" }
  }
  if (board && !previewActive && hoveringWhaleDragBar) {
    return { cursorClass: "cursor-move" }
  }
  return { cursorClass: "cursor-default" }
}

export function project3dWorldToViewport(params: {
  worldPos: readonly number[]
  width: number
  height: number
  cameraPose?: { position: Vector; target: Vector } | null
  fovDeg?: number
  orthoWidth?: number
}): { x: number; y: number } | null {
  const w = Math.max(1, params.width)
  const h = Math.max(1, params.height)
  const pose = params.cameraPose
  if (!pose) return null
  const [px, py, pz] = pose.position
  const [tx, ty, tz] = pose.target
  const fx = tx - px
  const fy = ty - py
  const fz = tz - pz
  const fLen = Math.hypot(fx, fy, fz)
  if (fLen <= 1e-4) return null
  const fux = fx / fLen
  const fuy = fy / fLen
  const fuz = fz / fLen
  let rx = -fuz
  let rz = fux
  const rLen = Math.hypot(rx, rz)
  if (rLen <= 1e-4) return null
  rx /= rLen
  rz /= rLen
  const ux = -rz * fuy
  const uy = rz * fux - rx * fuz
  const uz = rx * fuy

  const vx = (params.worldPos[0] ?? 0) - px
  const vy = (params.worldPos[1] ?? 0) - py
  const vz = (params.worldPos[2] ?? 0) - pz
  const depth = vx * fux + vy * fuy + vz * fuz
  if (depth <= 0.08) return null

  const fovRad = ((params.fovDeg ?? 45) * Math.PI) / 180
  const tanHalf = Math.tan(fovRad / 2)
  const aspect = w / h
  const rightProj = vx * rx + vz * rz
  const upProj = vx * ux + vy * uy + vz * uz
  const ortho = params.orthoWidth !== undefined && params.orthoWidth > 0 ? params.orthoWidth : undefined
  const ndcX = rightProj / (ortho === undefined ? depth * tanHalf * aspect : ortho * .5)
  const ndcY = upProj / (ortho === undefined ? depth * tanHalf : ortho * .5 / aspect)
  if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY) || Math.abs(ndcX) > 4 || Math.abs(ndcY) > 4) {
    return null
  }
  return {
    x: ((ndcX + 1) * 0.5) * w,
    y: ((1 - ndcY) * 0.5) * h,
  }
}

export interface LiveCameraPoseEntry {
  boardKey: string
  pose: { position: Vector; target: Vector }
  /** Scene main camera pose when the live gesture pose was emitted from Bevy. */
  baseScenePose: { position: Vector; target: Vector } | null
}

export function resolveSceneMainCameraPose(
  scene: Pick<EditableScene, "camera" | "cameras" | "sceneSettings"> | undefined,
): { position: Vector; target: Vector } | null {
  if (!scene) return null
  const mainId = scene.sceneSettings?.mainCameraId
  const mainCam =
    (mainId ? scene.cameras?.find((c) => c.id === mainId) : undefined) ?? scene.cameras?.[0]
  if (mainCam?.pose) {
    return {
      position: [...mainCam.pose.position] as Vector,
      target: [...mainCam.pose.target] as Vector,
    }
  }
  if (scene.camera) {
    return {
      position: [...scene.camera.position] as Vector,
      target: [...scene.camera.target] as Vector,
    }
  }
  return null
}

export function cameraPosesApproxEqual(
  a: { position: Vector; target: Vector } | null | undefined,
  b: { position: Vector; target: Vector } | null | undefined,
  eps = 1e-3,
): boolean {
  if (!a || !b) return false
  for (let i = 0; i < 3; i += 1) {
    if (Math.abs((a.position[i] ?? 0) - (b.position[i] ?? 0)) > eps) return false
    if (Math.abs((a.target[i] ?? 0) - (b.target[i] ?? 0)) > eps) return false
  }
  return true
}

/**
 * Determines whether an in-flight Bevy live gesture pose should still override `effectiveScene`'s
 * camera when encoding `DTCD`. Immediately yields (`null`) once React state catches up to the
 * gesture pose OR whenever `effectiveScene`'s camera changes externally (`定位`, `定位到物体`,
 * origin confirmation framing, camera inspector edits, Undo/Redo).
 */
export function resolveEngineCameraOverride(
  liveState: LiveCameraPoseEntry | null,
  currentBoardKey: string,
  sceneMainPose: { position: Vector; target: Vector } | null,
): { position: Vector; target: Vector } | null {
  if (!liveState || liveState.boardKey !== currentBoardKey) return null
  if (sceneMainPose && cameraPosesApproxEqual(sceneMainPose, liveState.pose)) {
    return null
  }
  if (
    sceneMainPose &&
    liveState.baseScenePose &&
    !cameraPosesApproxEqual(sceneMainPose, liveState.baseScenePose)
  ) {
    return null
  }
  return liveState.pose
}

export function EditorViewport(props: EditorViewportProps) {
  const {
  boardId,
  boardName = "子看板1",
  scene,
  settings,
  activeRole = "board",
  foreboard,
  backboard,
  selectedIndex,
  selectedIds,
  widthPx = DEFAULT_BOARD_SETTINGS.widthPx,
  heightPx = DEFAULT_BOARD_SETTINGS.heightPx,
  zoom,
  grid,
  rulers,
  guidesVisible = true,
  guidesLocked = false,
  customGuides: controlledCustomGuides,
  disabled,
  canvasRef,
  onSelect,
  onSelectIds,
  onMoveLayer,
  onMultiMoveLayers,
  onResizeLayer,
  onHostReady,
  onBootStatusChange,
  suppressLoadingOverlay = false,
  previewActive = false,
  onLiveTransform,
  onCameraChange,
  onEmbeddedCameraChange,
  onTelemetry,
  onDropPresetAt,
  onDropKitAt,
  onZoomChange,
  onFitPercentChange,
  onToggleRulers,
  onCustomGuidesChange,
  canGroup = false,
  canUngroup = false,
  onGroupSelection,
  onUngroupSelection,
  onLayerOrder,
  onToggleLock,
  onToggleHidden,
  onDelete,
  isTwinEditMode = false,
  componentDrawerOpen = false,
  suppressLight3dPrompt = false,
  twinEditName,
  onStationTool,
  stationPipe,
  stationPanel,
  activeBrushMode = null,
  onTwinBrushPaintAt,
  terrainPickingActive = false,
  onTerrainVertexPick,
  selectedTwinTarget,
  activeMaterialPaint = null,
  onPaintMaterialAtNode,
  onExitMaterialPaint,
  surfaceAuthoring = null,
  onUpdateSurfaceAuthoring,
  onCancelSurfaceAuthoring,
  onCommitSurfaceAuthoring,
  onStartSurfaceAuthoring,
  onSurfacePointPick,
  plottingAuthoring = null,
  onUpdatePlottingAuthoring,
  onCommitPlottingAuthoring,
  onStartPlottingAuthoring,
  onPlottingPointPick,
  onPlottingHoverPreview,
  onPlottingControlHandleDrag,
  onPlottingMidpointInsert,
  pathAuthoring = null,
  onUpdatePathAuthoring,
  onCancelPathAuthoring,
  onCommitPathAuthoring,
  onDraftUpdatePathOffset,
  onPathPointPick,
  particleAuthoring = null,
  onUpdateParticleAuthoring,
  onParticlePointPick,
  onUpdateTwinScene,
  onAddShallowWaterProducer,
  onPatchSelectedSurfaceProps,
  onPatchSurfaceNodeById,
  selectedIsWhaleTwin = false,
  onEnterTwin3D,
  onExitTwin3D,
  viewportShading = "rendered",
  onViewportShadingChange,
  debugHudOpen = false,
  onToggleDebugHud,
  onLight3dChoice,
  conditionContext,
  linkedByLayer,
  missingSlotLayerIds,
  onChartElementClick,
  onChartElementCancel,
  onChartLayerClick,
  onControlPopup,
  onSwitchState,
  onToggleLayerVisibility,
  onLayerSelected3d,
  boundRowsByNode,
  onSwitchCamera,
  onMarkerAction,
  onPlottingDiagnostic,
  onFxDiagnostic,
  onUpdateParam,
  onRefreshData,
  onNavigateBoard,
  onPatchMapWidgetConfig,
  editingMap2dId = null,
  activeMap2dPlotTool = "select",
  map2dDraftPoints = [],
  onAddMap2dDraftPoint,
  onFinishMap2dDraft,
  onUndoMap2dDraft,
  onCancelMap2dDraft,
  onCommitMap2dMultiVertex,
  onEnterMap2dEdit,
  onExitMap2dEdit,
  onSelectMap2dPlotTool,
  onSelectMap2dRegion,
  onMap2dEvent,
  onOpenMap2dImageryImport,
  onDrillUpMap3d,
  modelTransformGizmoMode = "translate",
  onModelTransformGizmoModeChange,
  modelViewportToolMode = "none",
  onModelViewportToolModeChange,
  activeModelPathId = null,
  onCreateModelPath,
  onStartEditModelPath,
  onPatchModelNodeProps,
  onFinishModelPath,
  modelGroundPickActive = false,
  onModelGroundPick,
  onCancelModelGroundPick,
  onModelPathPointDrag,
  onModelPathPointInsert,
  onModelPathPointRemove,
  libraryPlacementOptions,
  onLibraryPlacementOptionsChange,
  onUndoLastLibraryPiece,
  draggingPresetPreview = null,
  onDropModelFiles,
  onAltCloneLayer,
  onWidgetPointerEvent,
  projectName,
  atCapacity = false,
  moveTargetBoards = [],
  copyTargetBoards = [],
  selectLayerBoards,
  onReloadLayer,
  onRenameLayer,
  onRemoveMany,
  onBatchUpdateLayers,
  onReorderLayer,
  onMoveLayersToBoard,
  onCopyLayersToBoard,
  onDuplicateLayer,
  onCopyLayerInteraction,
  onCopyLayerStyle,
  onSaveToAssetLibrary,
  onWrapInGroup,
  onMoveToGroup,
  onSelectBoardLayer,
  } = props
  const openPopups3dRef = useRef<Map<string, boolean>>(new Map())
  const activePopupMarkers3dRef = useRef<Map<string, string>>(new Map())
  const [openPopups3d, setOpenPopups3d] = useState<Record<string, EditorViewportPopupOverlay>>({})
  const [twinHintHidden, setTwinHintHidden] = useState(false)
  const [twinHintNeverShow, setTwinHintNeverShow] = useState(() => {
    try {
      return window.localStorage.getItem("dt:hide-whaletwin-dblclick-hint") === "1"
    } catch {
      return false
    }
  })
  const viewportRootRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLElement>(null)
  const internalCanvasRef = useRef<HTMLCanvasElement>(null)
  const hostRef = useRef<TwinCanvasHost | null>(null)
  const onHostReadyRef = useRef<((host: TwinCanvasHost | null) => void) | undefined>(undefined)
  const onBootStatusChangeRef = useRef<((status: EditorViewportBootStatus) => void) | undefined>(undefined)
  const zoomFromEngineRef = useRef<EditorZoom | null>(null)
  const rightDownPosRef = useRef<{ x: number; y: number } | null>(null)
  const rightMovedRef = useRef(false)
  const pointerButtonsRef = useRef(0)
  const physicalModKeyPressedRef = useRef(false)
  const lastInteractedWhaleIdRef = useRef<string | null>(null)
  const gizmoSpaceRef = useRef<"global" | "local">("global")
  const [gizmoModeUi, setGizmoModeUi] = useState<"translate" | "rotate" | "scale" | "orbit">("translate")
  const gizmoModeRef = useRef<"translate" | "rotate" | "scale" | "orbit">("translate")
  const [gizmoSnapUi, setGizmoSnapUi] = useState(false)
  const gizmoSnapRef = useRef(false)
  const selectGizmoMode = useCallback((mode: "translate" | "rotate" | "scale" | "orbit") => {
    gizmoModeRef.current = mode
    setGizmoModeUi(mode)
    hostRef.current?.setGizmoMode(mode)
  }, [])
  const toggleGizmoSnap = useCallback(() => {
    const next = !gizmoSnapRef.current
    gizmoSnapRef.current = next
    setGizmoSnapUi(next)
    hostRef.current?.setGizmoSnap(next)
  }, [])
  const altDragRef = useRef<{
    id: string
    altHeld: boolean
    startCenter: Vector
    startSize: Vector
    startRotation?: number
  } | null>(null)
  const pendingAltPressRef = useRef(false)
  const brushStrokeRef = useRef<{
    start: Vector
    points: Vector[]
    ctrlKey: boolean
    shiftKey: boolean
  } | null>(null)
  const brushWheelAccumRef = useRef<{ accum: number; lastAtMs: number }>({ accum: 0, lastAtMs: 0 })
  const lastBrushClientPosRef = useRef<{ clientX: number; clientY: number } | null>(null)
  const [brushModifiers, setBrushModifiers] = useState<{ ctrlKey: boolean; shiftKey: boolean }>({
    ctrlKey: false,
    shiftKey: false,
  })
  const riverScaleDragRef = useRef<{
    pointIndex: number
    startX: number
    startWidth: number
  } | null>(null)
  const surfacePointDragRef = useRef<{
    pointIndex: number
    pointerId: number
  } | null>(null)
  const surfaceClickRef = useRef<{
    pointerId: number
    clientX: number
    clientY: number
    localX: number
    localY: number
    orbited: boolean
  } | null>(null)
  const lastSurfacePickAtRef = useRef<number>(0)
  const [surfaceAuthoringHoverPos, setSurfaceAuthoringHoverPos] = useState<Vector | null>(null)
  const paintClickRef = useRef<{
    pointerId: number
    clientX: number
    clientY: number
    localX: number
    localY: number
    orbited: boolean
  } | null>(null)
  const modelGroundPickRef = useRef<{
    pointerId: number
    clientX: number
    clientY: number
    localX: number
    localY: number
    orbited: boolean
  } | null>(null)

  const [size, setSize] = useState({ width: 0, height: 0 })
  const [spacePressed, setSpacePressed] = useState(false)
  const [panning, setPanning] = useState(false)
  const currentBoardKey = boardId ?? "__default__"
  const [liveCameraPoseState, setLiveCameraPoseState] = useState<LiveCameraPoseEntry | null>(null)
  const liveCameraPoseRef = useRef<LiveCameraPoseEntry | null>(null)
  const prevPointerDown3dSelRef = useRef<{ had: boolean; atMs: number }>({ had: false, atMs: 0 })
  const [plottingHoverState, setPlottingHoverState] = useState<{
    targetNodeId: string
    localX: number
    localY: number
    worldPos: Vector
  } | null>(null)
  const plottingHover =
    plottingAuthoring && plottingHoverState?.targetNodeId === plottingAuthoring.targetNodeId
      ? plottingHoverState
      : null
  const lastPreviewWorldRef = useRef<Vector | null>(null)
  const draggingPlottingHandleRef = useRef<{
    nodeId: string
    handleIndex: number
    pointerId: number
  } | null>(null)
  const [modelBrushHover, setModelBrushHover] = useState<{
    mode: "vegetationBrush" | "materialBrush" | "terrainSculpt"
    worldPos: Vector
    stroke: Vector[]
    paramsKey?: string
    hasTerrainSample?: boolean
    conformedCenter?: Vector
    centerGroundY?: number
    conformedOuter?: Vector[]
    conformedInner?: Vector[]
    conformedTrail?: Vector[]
  } | null>(null)
  const effectiveModelBrushHover =
    modelBrushHover && activeBrushMode && modelBrushHover.mode === activeBrushMode
      ? modelBrushHover
      : null
  const [modelPlaceHover, setModelPlaceHover] = useState<{
    localX: number
    localY: number
    worldPos: Vector
  } | null>(null)
  const [fxAuthoringHover, setFxAuthoringHover] = useState<{
    localX: number
    localY: number
    worldPos: Vector
  } | null>(null)
  const [dragPresetHover, setDragPresetHover] = useState<{
    localX: number
    localY: number
    worldPos: Vector
  } | null>(null)
  const [fileDragOver, setFileDragOver] = useState(false)
  const [spatialMeasureMode, setSpatialMeasureMode] = useState<TwinSpatialMeasureMode>("none")
  const [spatialMeasurePoints, setSpatialMeasurePoints] = useState<Vector[]>([])
  const [spatialMeasureFinished, setSpatialMeasureFinished] = useState(false)
  const [perfOptimizeSummary, setPerfOptimizeSummary] = useState<string | null>(null)
  const [modelPathHoverWorld, setModelPathHoverWorld] = useState<Vector | null>(null)
  const draggingModelPathHandleRef = useRef<{
    pathNodeId: string
    pointIndex: number
    pointerId: number
    startClientY: number
    startWaypoint: Vector
    altMode: boolean
    lastPos: Vector
  } | null>(null)
  const [hoveringWhaleDragBar, setHoveringWhaleDragBar] = useState(false)
  const lastHoveredWhaleIdRef = useRef<string | null>(null)
  const [hostStatus, setHostStatus] = useState<TwinHostStatus>({ ready: false })
  const [fxDiagnostics, setFxDiagnostics] = useState<
    Array<{ layerId: string; nodeId: string; code: FxDiagnosticCode; message: string }>
  >([])
  const [probedCapabilities, setProbedCapabilities] = useState<RuntimeCapabilityReport | null>(null)
  const [latestTelemetry, setLatestTelemetry] = useState<EngineTelemetry | null>(null)
  const [capBannerDismissed, setCapBannerDismissed] = useState(false)
  const [light3dPromptDismissed, setLight3dPromptDismissed] = useState(false)
  const [light3dUserChoice, setLight3dUserChoice] = useState<boolean | undefined>(undefined)
  const [contextLayerId, setContextLayerId] = useState<string | null>(null)
  const [contextMenuSnapshot, setContextMenuSnapshot] = useState<{
    layerId: string
    selectLayerGroups: CanvasSelectLayerGroup[]
  } | null>(null)
  const [renamingLayer, setRenamingLayer] = useState<{ id: string; name: string } | null>(null)
  const [transferBoardDialog, setTransferBoardDialog] = useState<BoardTransferDialogState | null>(null)
  const [moveGroupDialog, setMoveGroupDialog] = useState<GroupMergeDialogState | null>(null)
  const [viewportMetrics, setViewportMetrics] = useState<ViewportMetrics>(() => ({
    originX: 24,
    originY: 24,
    scaleX: 0.5,
    scaleY: 0.5,
    fitPercent: 50,
    zoomPercent: 50,
    zoomIsFit: true,
  }))
  // 山海鲸式拖动辅助线：预览期吸附线（看板 px），提交时应用吸附位置
  const [dragGuides, setDragGuides] = useState<SmartGuideResult | null>(null)
  const dragSnapRef = useRef<{ center: Vector; x: boolean; y: boolean } | null>(null)
  // 山海鲸式自定义辅助线（支持 BoardSettings 持久化受控，也保留本地兜底；支持标尺拖出、右键编辑/删除/清空、Ctrl+; 显隐、Ctrl+Alt+; 锁定）
  const [customGuidesByBoard, setCustomGuidesByBoard] = useState<Record<string, GuideLines>>({})
  const [draggingGuide, setDraggingGuide] = useState<{
    axis: "vertical" | "horizontal"
    index: number | null
    px: number
    insideStage: boolean
  } | null>(null)
  const [activeGuideEditor, setActiveGuideEditor] = useState<{
    axis: "vertical" | "horizontal"
    index: number
    draftPx: string
    left: number
    top: number
  } | null>(null)
  const customGuides = useMemo<GuideLines>(
    () =>
      controlledCustomGuides ??
      customGuidesByBoard[boardId] ?? EMPTY_GUIDE_LINES,
    [boardId, controlledCustomGuides, customGuidesByBoard]
  )
  const commitCustomGuides = useCallback(
    (updater: (current: GuideLines) => GuideLines, label?: string) => {
      const next = updater(customGuides)
      if (onCustomGuidesChange) {
        onCustomGuidesChange(next, label)
      } else {
        setCustomGuidesByBoard((prev) => ({ ...prev, [boardId]: next }))
      }
    },
    [boardId, customGuides, onCustomGuidesChange]
  )

  function handleSnapPreview(event: {
    id: string
    center: Vector
    size: Vector
  }) {
    if (!board || !guidesVisible || hostRef.current?.supportsNative2dGuides()) {
      setDragGuides(null)
      dragSnapRef.current = null
      return
    }
    const scale = Math.max(viewportMetrics.scaleX, 0.05)
    const threshold = 6 / scale
    const others = scene.cuboids.filter(
      (candidate) => candidate.id !== event.id && !candidate.hidden
    )
    const snap = computeSmartAlignmentGuides(
      event.center,
      event.size,
      others,
      threshold,
      {
        extraGuides: customGuides,
        boardSizePx: { widthPx, heightPx },
        mode: "move",
      }
    )
    dragSnapRef.current = {
      center: snap.snappedCenter,
      x: snap.snappedX,
      y: snap.snappedY,
    }
    setDragGuides(snap)
  }

  const board = scene.view === "board"
  useEffect(() => {
    if (!board) return
    hostRef.current?.set2dGuides(guidesVisible, customGuides.vertical, customGuides.horizontal)
  }, [board, customGuides, guidesVisible, hostStatus.ready])
  const has3dContent = !board || scene.cuboids.some((l) => isWhaleTwinLayer(l) || Boolean(l.twinScene))
  const light3dSettings = useMemo(() => {
    if (scene.sceneSettings?.light3d) return scene.sceneSettings.light3d
    for (const l of scene.cuboids) {
      if (l.twinScene?.sceneSettings?.light3d) return l.twinScene.sceneSettings.light3d
    }
    return undefined
  }, [scene.cuboids, scene.sceneSettings?.light3d])
  const light3dPromptSuppressed = Boolean(suppressLight3dPrompt || isTwinEditMode)
  const [initialPromptDefer] = useState(
    () => !light3dPromptSuppressed && has3dContent && light3dSettings?.mode === "promptBeforeLoad",
  )
  const deferBootForPrompt = Boolean(
    !light3dPromptSuppressed &&
      initialPromptDefer &&
      light3dUserChoice === undefined &&
      !light3dPromptDismissed,
  )
  const effectiveScene = useMemo(
    () => applySessionLight3dChoiceToScene(scene, light3dUserChoice),
    [light3dUserChoice, scene],
  )
  const sceneMainPose = useMemo(
    () => resolveSceneMainCameraPose(effectiveScene),
    [effectiveScene],
  )
  const liveCameraPose = useMemo(
    () => resolveEngineCameraOverride(liveCameraPoseState, currentBoardKey, sceneMainPose),
    [currentBoardKey, liveCameraPoseState, sceneMainPose],
  )
  useEffect(() => {
    if (
      liveCameraPoseRef.current &&
      resolveEngineCameraOverride(liveCameraPoseRef.current, currentBoardKey, sceneMainPose) === null
    ) {
      liveCameraPoseRef.current = null
    }
  }, [currentBoardKey, sceneMainPose])
  const effectiveSelectedIds = useMemo(() => {
    if (!board && isTwinEditMode && plottingAuthoring) {
      return []
    }
    if (
      !board &&
      isTwinEditMode &&
      selectedTwinTarget?.kind === "node" &&
      selectedTwinTarget.id
    ) {
      const targetNode = scene.nodes?.find((n) => n.id === selectedTwinTarget.id)
      if (
        targetNode?.props?.kitPieceType === "terrain-material-layer" ||
        targetNode?.props?.kitPieceType === "pbr-material-proxy"
      ) {
        return []
      }
    }
    if (selectedIds && selectedIds.length > 0) return selectedIds
    if (
      !board &&
      isTwinEditMode &&
      selectedTwinTarget?.kind === "node" &&
      selectedTwinTarget.id
    ) {
      const targetNode = scene.nodes?.find((n) => n.id === selectedTwinTarget.id)
      if (
        targetNode &&
        targetNode.kind !== "panorama" &&
        targetNode.props?.isBuiltinGroup !== true &&
        targetNode.props?.kitPieceType !== "terrain-material-layer" &&
        targetNode.props?.kitPieceType !== "pbr-material-proxy"
      ) {
        return [targetNode.id]
      }
    }
    if (
      !board &&
      isTwinEditMode &&
      selectedTwinTarget?.kind === "camera" &&
      selectedTwinTarget.id
    ) {
      const cam = scene.cameras?.find((c) => c.id === selectedTwinTarget.id)
      if (cam) {
        const mainCamId = scene.sceneSettings?.mainCameraId ?? scene.cameras?.[0]?.id
        const isMain = cam.id === mainCamId
        const camMeta = scene.nodes?.find((n) => n.id === `__cam_meta_${cam.id}`)
        const camHidden =
          !isMain && (cam.enabled === false || Boolean(camMeta?.props?.cameraHidden))
        const camLocked = !isMain && Boolean(camMeta?.props?.locked)
        if (!camHidden && !camLocked) {
          return [cam.id]
        }
      }
      return []
    }
    if (selectedIds) return selectedIds
    if (selectedIndex !== undefined && scene.cuboids[selectedIndex]) {
      return [scene.cuboids[selectedIndex].id]
    }
    return []
  }, [
    board,
    isTwinEditMode,
    plottingAuthoring,
    scene.cameras,
    scene.cuboids,
    scene.nodes,
    scene.sceneSettings?.mainCameraId,
    selectedIds,
    selectedIndex,
    selectedTwinTarget,
  ])

  const sceneTargetGizmoModes = useMemo<readonly PlottingGizmoMode[] | null>(() => {
    if (board || !isTwinEditMode) return null
    return getSceneTargetGizmoModes(effectiveScene, selectedTwinTarget, effectiveSelectedIds)
  }, [board, effectiveScene, effectiveSelectedIds, isTwinEditMode, selectedTwinTarget])

  const allowedGizmoModes = useMemo<readonly PlottingGizmoMode[] | null>(() => {
    if (board || !isTwinEditMode) return null
    if (sceneTargetGizmoModes !== null) {
      return sceneTargetGizmoModes
    }
    const targetId =
      selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
        ? selectedTwinTarget.id
        : effectiveSelectedIds[0]
    if (!targetId) return null
    const node = effectiveScene.nodes?.find(
      (n) =>
        n.id === targetId ||
        n.props?.cuboidId === targetId ||
        n.props?.sourceLayerId === targetId,
    )
    if (!node) return null
    if (
      node.props?.kitPieceType === "terrain-material-layer" ||
      node.props?.kitPieceType === "pbr-material-proxy" ||
      node.props?.kitPieceType === "inline-primitive-leaf" ||
      node.props?.isInlineContainer === true
    ) {
      return []
    }
    if (node.kind === "water") {
      return node.props?.waterKind === "lake" ||
        node.props?.waterKind === "pool" ||
        node.props?.waterKind === "river"
        ? ["translate"]
        : ["translate", "rotate", "scale"]
    }
    if (node.kind === "terrain" || node.kind === "shallowWater") {
      return ["translate"]
    }
    if (node.props?.kitPieceType === "water-producer") {
      return ["translate"]
    }
    if (node.kind === "materialBrush") {
      return ["translate", "scale"]
    }
    const modelRole = resolveModelInspectorRole(node)
    if (
      modelRole === "library-manager" ||
      modelRole === "vegetation-brush" ||
      modelRole === "vegetation-container" ||
      modelRole === "source-mesh-group" ||
      modelRole === "model-path" ||
      modelRole === "enclosure" ||
      modelRole === "enclosure-wall" ||
      modelRole === "library-inline-mesh"
    ) {
      return []
    }
    return getAllowedPlottingGizmoModes(node)
  }, [board, effectiveScene, effectiveSelectedIds, isTwinEditMode, sceneTargetGizmoModes, selectedTwinTarget])

  const hasGizmoSelection = useMemo(() => {
    if (board || !isTwinEditMode) return false
    if (surfaceAuthoring || activeModelPathId) return false
    if (allowedGizmoModes && allowedGizmoModes.length === 0) return false
    if (selectedTwinTarget?.kind === "camera") {
      const cam = effectiveScene.cameras?.find((c) => c.id === selectedTwinTarget.id)
      if (!cam || (cam.kind !== "walk" && cam.kind !== "fps")) return false
      const mainCamId =
        effectiveScene.sceneSettings?.mainCameraId ?? effectiveScene.cameras?.[0]?.id
      const isMain = cam.id === mainCamId
      const camMeta = effectiveScene.nodes?.find((n) => n.id === `__cam_meta_${cam.id}`)
      const camHidden =
        !isMain && (cam.enabled === false || Boolean(camMeta?.props?.cameraHidden))
      const camLocked = !isMain && Boolean(camMeta?.props?.locked)
      return !camHidden && !camLocked
    }
    const primaryId = effectiveSelectedIds[0]
    if (!primaryId) return false
    const layer = effectiveScene.cuboids.find((l) => l.id === primaryId)
    if (layer) {
      if (layer.hidden || layer.locked) return false
      const pairedNode = effectiveScene.nodes?.find(
        (n) =>
          n.id === primaryId ||
          n.props?.cuboidId === primaryId ||
          n.props?.sourceLayerId === primaryId,
      )
      if (pairedNode?.kind === "panorama") return false
      const roleDef = resolveNodeModelRoleDefinition(pairedNode)
      if (roleDef && roleDef.viewportToolbarKind !== "transform-gizmo") return false
      return true
    }
    const node = effectiveScene.nodes?.find((n) => n.id === primaryId)
    if (!node) return false
    const roleDef = resolveNodeModelRoleDefinition(node)
    if (roleDef && roleDef.viewportToolbarKind !== "transform-gizmo") return false
    return (
      node.visible !== false &&
      node.kind !== "panorama" &&
      node.props?.isBuiltinGroup !== true &&
      node.props?.locked !== true
    )
  }, [
    activeModelPathId,
    allowedGizmoModes,
    board,
    effectiveScene.cameras,
    effectiveScene.cuboids,
    effectiveScene.nodes,
    effectiveScene.sceneSettings?.mainCameraId,
    effectiveSelectedIds,
    isTwinEditMode,
    selectedTwinTarget,
    surfaceAuthoring,
  ])

  useEffect(() => {
    if (board || !isTwinEditMode) return
    if (!hasGizmoSelection) {
      hostRef.current?.setGizmoMode("orbit")
      return
    }
    if (allowedGizmoModes && allowedGizmoModes.length > 0) {
      if (
        (allowedGizmoModes.length === 1 && gizmoModeRef.current === "orbit") ||
        (gizmoModeRef.current !== "orbit" &&
          !allowedGizmoModes.includes(gizmoModeRef.current as PlottingGizmoMode)) ||
        (gizmoModeUi !== "orbit" && !allowedGizmoModes.includes(gizmoModeUi as PlottingGizmoMode))
      ) {
        selectGizmoMode(allowedGizmoModes[0])
        return
      }
    }
    hostRef.current?.setGizmoMode(gizmoModeRef.current)
    hostRef.current?.setGizmoSnap(gizmoSnapRef.current)
  }, [allowedGizmoModes, board, gizmoModeUi, gizmoSnapUi, hasGizmoSelection, isTwinEditMode, selectGizmoMode])

  const effectiveSettings = useMemo<BoardSettings>(
    () => ({
      ...DEFAULT_BOARD_SETTINGS,
      ...(settings ?? scene.settings),
      widthPx: Math.max(1, widthPx),
      heightPx: Math.max(1, heightPx),
    }),
    [heightPx, scene.settings, settings, widthPx]
  )

  const needsLiveCameraOverlay = useMemo(() => {
    if (board) return false
    if (spatialMeasureMode !== "none" || spatialMeasurePoints.length > 0) return true
    if (previewActive || disabled) return false
    if (
      plottingAuthoring ||
      modelGroundPickActive ||
      Boolean(draggingPresetPreview) ||
      Boolean(dragPresetHover) ||
      Boolean(activeBrushMode) ||
      Boolean(surfaceAuthoring) ||
      Boolean(activeModelPathId)
    ) {
      return true
    }
    const activeTargetId =
      selectedTwinTarget?.kind === "node"
        ? selectedTwinTarget.id
        : effectiveSelectedIds[0]
    const handleSet = getPlottingControlHandles(effectiveScene, activeTargetId)
    return Boolean(handleSet && handleSet.handles.length > 0)
  }, [
    activeBrushMode,
    activeModelPathId,
    board,
    disabled,
    dragPresetHover,
    draggingPresetPreview,
    effectiveScene,
    effectiveSelectedIds,
    modelGroundPickActive,
    plottingAuthoring,
    previewActive,
    selectedTwinTarget,
    spatialMeasureMode,
    spatialMeasurePoints.length,
    surfaceAuthoring,
  ])

  useLayoutEffect(() => {
    if (!needsLiveCameraOverlay) return
    const latest = liveCameraPoseRef.current
    if (
      latest &&
      resolveEngineCameraOverride(latest, currentBoardKey, sceneMainPose) !== null
    ) {
      setLiveCameraPoseState((prev) => (prev === latest ? prev : latest))
    }
  }, [currentBoardKey, needsLiveCameraOverlay, sceneMainPose])

  const documentInput = useMemo<TwinDocumentInput>(
    () => ({
      mode: "editor",
      activeRole,
      activeBoard: {
        id: boardId,
        name: boardName,
        scene: effectiveScene,
        settings: effectiveSettings,
      },
      foreboard: foreboard
        ? {
            id: foreboard.id,
            name: foreboard.name,
            scene: foreboard.scene,
            settings: foreboard.settings,
          }
        : null,
      backboard: backboard
        ? {
            id: backboard.id,
            name: backboard.name,
            scene: backboard.scene,
            settings: backboard.settings,
          }
        : null,
      selectedIds: effectiveSelectedIds,
      showGrid: grid,
      showRulers: rulers,
      zoom,
      conditionContext,
      linkedByLayer,
    }),
    [
      activeRole,
      backboard,
      boardId,
      boardName,
      conditionContext,
      effectiveScene,
      effectiveSelectedIds,
      effectiveSettings,
      foreboard,
      grid,
      linkedByLayer,
      rulers,
      zoom,
    ]
  )

  const resolvedBackboardLayers = activeRole !== "back" ? backboard?.scene.cuboids : undefined
  const resolvedForeboardLayers = foreboard?.scene.cuboids
  const callbacksRef = useRef({
    board,
    isTwinEditMode,
    previewActive,
    activeBrushMode,
    selectedTwinTarget,
    onPatchSelectedSurfaceProps,
    onPatchSurfaceNodeById,
    boardIdKey: currentBoardKey,
    scene: effectiveScene,
    layers: scene.cuboids,
    foreboardLayers: resolvedForeboardLayers,
    backboardLayers: resolvedBackboardLayers,
    widthPx,
    heightPx,
    viewportMetrics,
    selectedIds: effectiveSelectedIds,
    needsLiveCameraOverlay,
    onSelect,
    onSelectIds,
    onMoveLayer,
    onMultiMoveLayers,
    onResizeLayer,
    onLiveTransform,
    onSnapPreview: handleSnapPreview,
    onCameraChange,
    onEmbeddedCameraChange,
    onTelemetry,
    onZoomChange,
    onFitPercentChange,
    onChartElementClick,
    onChartElementCancel,
    onChartLayerClick,
    onControlPopup,
    onSwitchState,
    onToggleLayerVisibility,
    onMap2dEvent,
    onLayerSelected3d,
    boundRowsByNode,
    conditionContext,
    onSwitchCamera,
    onMarkerAction,
    onPlottingDiagnostic,
    onFxDiagnostic,
    onUpdateParam,
    onRefreshData,
    onNavigateBoard,
    onAltCloneLayer,
    onWidgetPointerEvent,
  })
  const setCanvasElement = useCallback(
    (node: HTMLCanvasElement | null) => {
      internalCanvasRef.current = node
      if (canvasRef) {
        canvasRef.current = node
      }
    },
    [canvasRef]
  )
  const setCanvasElementRef = useRef(setCanvasElement)
  const canvasDomHandlersRef = useRef<{
    onDragStart: (event: { preventDefault: () => void }) => void
    onDragOver: (event: DragEvent<HTMLElement>) => void
    onDrop: (event: DragEvent<HTMLElement>) => void
    onDoubleClick: (event: {
      target: EventTarget | null
      currentTarget: HTMLElement
      clientX: number
      clientY: number
    }) => void
    onContextMenu: (event: { preventDefault: () => void }) => void
    onMouseDown: (event: {
      button: number
      currentTarget: EventTarget | null
      preventDefault: () => void
    }) => void
    onPointerDown: (event: PointerEvent<HTMLElement>) => void
    onPointerMove: (event: PointerEvent<HTMLElement>) => void
    onPointerUp: (event: PointerEvent<HTMLElement>) => void
    onPointerCancel: (event: PointerEvent<HTMLElement>) => void
    onPointerLeave: () => void
  } | null>(null)

  const initialDocRef = useRef(documentInput)
  useLayoutEffect(() => {
    callbacksRef.current = {
      board,
      isTwinEditMode,
      previewActive,
      activeBrushMode,
      selectedTwinTarget,
      onPatchSelectedSurfaceProps,
      onPatchSurfaceNodeById,
      boardIdKey: currentBoardKey,
      scene: effectiveScene,
      layers: scene.cuboids,
      foreboardLayers: resolvedForeboardLayers,
      backboardLayers: resolvedBackboardLayers,
      widthPx,
      heightPx,
      viewportMetrics,
      selectedIds: effectiveSelectedIds,
      needsLiveCameraOverlay,
      onSelect, onSelectIds, onMoveLayer, onMultiMoveLayers, onResizeLayer,
      onLiveTransform, onSnapPreview: handleSnapPreview, onCameraChange, onEmbeddedCameraChange,
      onTelemetry, onZoomChange, onFitPercentChange, onChartElementClick, onChartElementCancel, onChartLayerClick,
      onControlPopup, onSwitchState, onToggleLayerVisibility, onMap2dEvent, onLayerSelected3d,
      boundRowsByNode, conditionContext, onSwitchCamera, onMarkerAction, onPlottingDiagnostic,
      onFxDiagnostic, onUpdateParam, onRefreshData, onNavigateBoard, onAltCloneLayer, onWidgetPointerEvent,
    }
    initialDocRef.current = documentInput
    setCanvasElementRef.current = setCanvasElement
    canvasDomHandlersRef.current = {
      onDragStart: handleCanvasDragStart,
      onDragOver: handleDragOver,
      onDrop: handleDrop,
      onDoubleClick: handleCanvasDoubleClick,
      onContextMenu: (event) => {
        if (!board || previewActive) {
          event.preventDefault()
        }
      },
      onMouseDown: handleCanvasMouseDown,
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: (event) => finishPointer(event, true),
      onPointerCancel: (event) => finishPointer(event, false),
      onPointerLeave: () => {
        lastBrushClientPosRef.current = null
        setPlottingHoverState(null)
        setModelBrushHover(null)
        setModelPathHoverWorld(null)
        setModelPlaceHover(null)
        if (pointerButtonsRef.current === 0) {
          setHoveringWhaleDragBar(false)
          lastHoveredWhaleIdRef.current = null
          hostRef.current?.pointerLeave()
        }
      },
    }
  })

  useEffect(() => {
    let cancelled = false
    void probeRuntimeCapabilities().then((report) => {
      if (cancelled) return
      setProbedCapabilities(report)
      if (!report.canRender3d) {
        const blockWarn = report.warnings.find((w) => w.code === "no-3d-api")
        setHostStatus((prev) =>
          prev.error
            ? prev
            : {
                ready: false,
                error:
                  blockWarn?.message ??
                  "当前浏览器不支持 WebGPU 或 WebGL2，无法渲染 3D 场景。请开启硬件加速或使用最新版 Chrome / Edge。",
                capabilities: report,
              },
        )
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (deferBootForPrompt) return
    const canvas = internalCanvasRef.current
    if (!canvas) return

    const handleEngineEvent = (event: TwinCanvasEvent) => {
      const cb = callbacksRef.current
      switch (event.type) {
        case "selectionChanged": {
          const resolvedIds = cb.board
            ? resolveCanvasGroupSelection(cb.layers, cb.selectedIds, event.ids)
            : event.ids
          if (!cb.board && pendingAltPressRef.current && resolvedIds[0]) {
            const targetLayer = cb.layers.find((l) => l.id === resolvedIds[0])
            if (targetLayer) {
              altDragRef.current = {
                id: targetLayer.id,
                altHeld: true,
                startCenter: [...targetLayer.center],
                startSize: [...targetLayer.size],
                startRotation: targetLayer.rotation,
              }
            }
            pendingAltPressRef.current = false
          }
          if (cb.onSelectIds) {
            cb.onSelectIds(resolvedIds)
          } else {
            cb.onSelect(resolvedIds[0])
          }
          break
        }
        case "layerTransformPreview":
          cb.onSnapPreview?.(event)
          cb.onLiveTransform?.({
            id: event.id,
            center: event.center,
            size: event.size,
            rotation: event.rotation,
            rotationEuler: event.rotationEuler,
          })
          break
        case "layerTransformCommitted": {
          cb.onLiveTransform?.(null)
          setDragGuides(null)
          const snap = dragSnapRef.current
          dragSnapRef.current = null
          pendingAltPressRef.current = false
          if (!cb.board && altDragRef.current?.altHeld && altDragRef.current.id === event.id) {
            const session = altDragRef.current
            altDragRef.current = null
            cb.onAltCloneLayer?.({
              id: event.id,
              startCenter: session.startCenter,
              startSize: session.startSize,
              startRotation: session.startRotation,
              targetCenter: event.center,
              targetSize: event.size,
              targetRotation: event.rotation,
            })
            break
          }
          altDragRef.current = null
          const center =
            snap && (snap.x || snap.y) ? snap.center : event.center
          if (cb.onResizeLayer) {
            cb.onResizeLayer(
              event.id,
              center,
              event.size,
              event.rotation,
              event.label,
              event.rotationEuler,
            )
          } else {
            cb.onMoveLayer(event.id, center)
          }
          break
        }
        case "multiMoveCommitted":
          cb.onLiveTransform?.(null)
          setDragGuides(null)
          dragSnapRef.current = null
          if (cb.onMultiMoveLayers) {
            cb.onMultiMoveLayers(event.moves, event.label)
          } else {
            for (const move of event.moves) {
              cb.onMoveLayer(move.id, move.center)
            }
          }
          break
        case "cameraChanged": {
          const nextPose = { position: event.position, target: event.target }
          const entry: LiveCameraPoseEntry = {
            boardKey: cb.boardIdKey,
            pose: nextPose,
            baseScenePose: resolveSceneMainCameraPose(cb.scene),
          }
          liveCameraPoseRef.current = entry
          if (cb.needsLiveCameraOverlay) {
            setLiveCameraPoseState(entry)
          }
          cb.onCameraChange?.(nextPose, event.commit)
          if (cb.board && !cb.previewActive && event.commit && cb.onEmbeddedCameraChange) {
            const allLayers = [...cb.layers, ...(cb.backboardLayers ?? [])]
            const findWhale = (id?: string | null) =>
              id
                ? allLayers.find((l) => isInteractiveWhaleTwinCandidate(l) && l.id === id)
                : undefined
            const targetLayer =
              findWhale(lastInteractedWhaleIdRef.current) ??
              cb.selectedIds.map((id) => findWhale(id)).find(Boolean) ??
              [...allLayers].reverse().find((l) => isInteractiveWhaleTwinCandidate(l))
            if (targetLayer) {
              cb.onEmbeddedCameraChange(targetLayer.id, nextPose)
            }
          }
          break
        }
        case "viewportChanged": {
          setViewportMetrics({
            originX: event.originX,
            originY: event.originY,
            scaleX: event.scaleX,
            scaleY: event.scaleY,
            fitPercent: event.fitPercent,
            zoomPercent: event.zoomPercent,
            zoomIsFit: event.zoomIsFit,
          })
          cb.onFitPercentChange(Math.round(event.fitPercent))
          const reportedZoom: EditorZoom = event.zoomIsFit
            ? "fit"
            : Number(event.zoomPercent.toFixed(1))
          zoomFromEngineRef.current = reportedZoom
          cb.onZoomChange(reportedZoom)
          break
        }
        case "contextMenu":
          if (!cb.board || cb.previewActive) {
            setContextLayerId(event.layerId)
          }
          break
        case "telemetry": {
          const nextTelemetry: EngineTelemetry = {
            fps: event.fps,
            visibleLayers: event.visibleLayers,
            totalLayers: event.totalLayers,
            backend: host.getBackend(),
          }
          setLatestTelemetry(nextTelemetry)
          cb.onTelemetry?.(nextTelemetry)
          break
        }
        case "telemetryUpdated": {
          const nextTelemetry: EngineTelemetry = {
            fps: event.fps,
            visibleLayers: event.visibleLayers,
            totalLayers: event.totalLayers,
            drawCalls: event.drawCalls,
            vertices: event.vertices,
            maxTexturePx: event.maxTexturePx,
            gpuTier: event.gpuTier,
            light3dActive: event.light3dActive,
            originDistanceM: event.originDistanceM,
            mercatorClamped: event.mercatorClamped,
            memoryMb: event.memoryMb,
            warnings: event.warnings,
            warningCodes: event.warningCodes,
            backend: host.getBackend(),
            prepassActive: event.prepassActive,
            highCostFxCount: event.highCostFxCount,
          }
          setLatestTelemetry(nextTelemetry)
          cb.onTelemetry?.(nextTelemetry)
          break
        }
        case "widgetInteraction":
          if (
            event.kind === "layer-click" ||
            event.kind === "layer-mouseenter" ||
            event.kind === "layer-mouseleave"
          ) {
            cb.onWidgetPointerEvent?.({
              kind: event.kind,
              layerId: event.layerId,
              value: event.value,
            })
          }
          if (event.kind === "layer-click") {
            cb.onChartLayerClick?.({ layerId: event.layerId, value: event.value })
          }
          if (event.kind === "map2d") {
            if (cb.previewActive) break
            try {
              const parsed = JSON.parse(event.value) as Record<string, unknown>
              if (
                (parsed.event === "markerClicked" ||
                  parsed.event === "elementClicked" ||
                  parsed.event === "regionSelected") &&
                typeof parsed.popupLayerId === "string" &&
                parsed.popupLayerId.trim()
              ) {
                cb.onToggleLayerVisibility?.(parsed.popupLayerId.trim(), false)
              }
              cb.onMap2dEvent?.(event.layerId, parsed)
            } catch {
              // ignore malformed map2d event payload
            }
          }
          if (event.kind === "shallowWaterUpdate") {
            const updateCount = Math.max(0, Math.trunc(Number(event.value) || 0))
            dispatchEditorViewport3dDtevEvent(
              {
                type: "shallowWaterUpdate",
                layerId: "",
                nodeId: event.layerId,
                updateCount,
              },
              {
                scene: cb.scene,
                isBoard: cb.board,
                scopeKey: cb.boardIdKey,
                boundRowsByNode: cb.boundRowsByNode,
                conditionContext: cb.conditionContext,
                host: hostRef.current,
                onSelect: cb.onSelect,
                onSelectIds: cb.onSelectIds,
                onLayerSelected3d: cb.onLayerSelected3d,
                onControlPopup: cb.onControlPopup,
                onSwitchState: cb.onSwitchState,
                onToggleLayerVisibility: cb.onToggleLayerVisibility,
                onSwitchCamera: cb.onSwitchCamera,
                onMarkerAction: cb.onMarkerAction,
                onUpdateParam: cb.onUpdateParam,
                onRefreshData: cb.onRefreshData,
                onNavigateBoard: cb.onNavigateBoard,
                openPopups: openPopups3dRef.current,
                activeMarkerByPanel: activePopupMarkers3dRef.current,
                isPlanBBoundLayer: (panelUid) => {
                  const rawUid = panelUid.trim()
                  const tailUid = rawUid.split(/[/:,]/).pop()?.trim() || rawUid
                  return (
                    Boolean(rawUid) &&
                    [
                      ...(cb.layers ?? []),
                      ...(cb.foreboardLayers ?? []),
                      ...(cb.backboardLayers ?? []),
                    ].some((l) => l.id === rawUid || l.id === tailUid)
                  )
                },
                onPopupUpdate: (popup) => {
                  const rawUid = popup.panelUid.trim()
                  const tailUid = rawUid.split(/[/:,]/).pop()?.trim() || rawUid
                  const handledByBevyPlanB =
                    Boolean(rawUid) &&
                    [
                      ...(cb.layers ?? []),
                      ...(cb.foreboardLayers ?? []),
                      ...(cb.backboardLayers ?? []),
                    ].some((l) => l.id === rawUid || l.id === tailUid)
                  if (handledByBevyPlanB) return
                  setOpenPopups3d((prev) => {
                    if (popup.open) {
                      return { ...prev, [popup.panelUid]: popup }
                    }
                    if (!(popup.panelUid in prev)) return prev
                    const next = { ...prev }
                    delete next[popup.panelUid]
                    return next
                  })
                },
              },
            )
          }
          break
        case "chartElementClicked":
          cb.onChartElementClick?.(event)
          break
        case "chartElementClickCancelled":
          cb.onChartElementCancel?.(event)
          break
        case "plottingDiagnostic":
          cb.onPlottingDiagnostic?.(event)
          break
        case "layerSelected":
        case "objectClicked":
        case "objectHoverEnter":
        case "objectHoverLeave":
        case "markerClicked":
        case "markerSelected":
        case "markerDeselected":
        case "distanceNear":
        case "distanceFar":
        case "frustumEnter":
        case "frustumExit":
        case "presetViewReached":
        case "walkPatrolFinished":
        case "pointerLockChanged":
        case "cameraFocusNearVertical":
        case "cameraFocusFarVertical":
          dispatchEditorViewport3dDtevEvent(event, {
            scene: cb.scene,
            isBoard: cb.board,
            scopeKey: cb.boardIdKey,
            boundRowsByNode: cb.boundRowsByNode,
            conditionContext: cb.conditionContext,
            host: hostRef.current,
            onSelect: cb.onSelect,
            onSelectIds: cb.onSelectIds,
            onLayerSelected3d: cb.onLayerSelected3d,
            onControlPopup: cb.onControlPopup,
            onSwitchState: cb.onSwitchState,
            onToggleLayerVisibility: cb.onToggleLayerVisibility,
            onSwitchCamera: cb.onSwitchCamera,
            onMarkerAction: cb.onMarkerAction,
            onUpdateParam: cb.onUpdateParam,
            onRefreshData: cb.onRefreshData,
            onNavigateBoard: cb.onNavigateBoard,
            openPopups: openPopups3dRef.current,
            activeMarkerByPanel: activePopupMarkers3dRef.current,
            isPlanBBoundLayer: (panelUid) => {
              const rawUid = panelUid.trim()
              const tailUid = rawUid.split(/[/:,]/).pop()?.trim() || rawUid
              return (
                Boolean(rawUid) &&
                [
                  ...(cb.layers ?? []),
                  ...(cb.foreboardLayers ?? []),
                  ...(cb.backboardLayers ?? []),
                ].some((l) => l.id === rawUid || l.id === tailUid)
              )
            },
            onPopupUpdate: (popup) => {
              const rawUid = popup.panelUid.trim()
              const tailUid = rawUid.split(/[/:,]/).pop()?.trim() || rawUid
              const handledByBevyPlanB =
                Boolean(rawUid) &&
                [
                  ...(cb.layers ?? []),
                  ...(cb.foreboardLayers ?? []),
                  ...(cb.backboardLayers ?? []),
                ].some((l) => l.id === rawUid || l.id === tailUid)
              if (handledByBevyPlanB) return
              setOpenPopups3d((prev) => {
                if (popup.open) {
                  return { ...prev, [popup.panelUid]: popup }
                }
                if (!(popup.panelUid in prev)) return prev
                const next = { ...prev }
                delete next[popup.panelUid]
                return next
              })
            },
          })
          break
      }

      const fxDiag = extractFxDiagnosticEvent(event)
      if (fxDiag) {
        if (fxDiag.code === FxDiagnosticCode.GltfLoadFailed) {
          console.error(`[fxDiagnostic] ${fxDiag.message}`, fxDiag)
        }
        setFxDiagnostics((prev) => {
          const next = prev.filter(
            (item) => !(item.code === fxDiag.code && item.nodeId === fxDiag.nodeId),
          )
          return [...next.slice(-9), fxDiag]
        })
        cb.onFxDiagnostic?.(fxDiag)
      }
    }

    const handleHostStatus = (next: TwinHostStatus) => {
      const maybeFx = (
        next as TwinHostStatus & {
          fxDiagnostic?: { layerId?: string; nodeId?: string; code?: FxDiagnosticCode; message?: string }
        }
      ).fxDiagnostic
      if (maybeFx && maybeFx.code !== undefined && maybeFx.code !== FxDiagnosticCode.None) {
        const fxDiag = {
          layerId: maybeFx.layerId ?? "",
          nodeId: maybeFx.nodeId ?? "",
          code: maybeFx.code,
          message: formatFxDiagnosticMessage(maybeFx.code, maybeFx.message),
        }
        setFxDiagnostics((prev) => {
          const filtered = prev.filter(
            (item) => !(item.code === fxDiag.code && item.nodeId === fxDiag.nodeId),
          )
          return [...filtered.slice(-9), fxDiag]
        })
        callbacksRef.current.onFxDiagnostic?.(fxDiag)
      }
      setHostStatus((prev) => {
        const preserveAssetWarning =
          next.assetWarning === undefined &&
          prev.assetWarning !== undefined &&
          (next.plottingDiagnostic !== undefined || Boolean(maybeFx))
        return preserveAssetWarning ? { ...next, assetWarning: prev.assetWarning } : next
      })
    }

    let activeCanvas = canvas
    const onNativeDragStart = (event: globalThis.DragEvent) =>
      canvasDomHandlersRef.current?.onDragStart(event)
    const onNativeDragOver = (event: globalThis.DragEvent) =>
      canvasDomHandlersRef.current?.onDragOver(event as unknown as DragEvent<HTMLElement>)
    const onNativeDrop = (event: globalThis.DragEvent) =>
      canvasDomHandlersRef.current?.onDrop(event as unknown as DragEvent<HTMLElement>)
    const onNativeDblClick = (event: globalThis.MouseEvent) =>
      canvasDomHandlersRef.current?.onDoubleClick(
        event as unknown as { target: EventTarget | null; currentTarget: HTMLElement; clientX: number; clientY: number },
      )
    const onNativeContextMenu = (event: globalThis.MouseEvent) =>
      canvasDomHandlersRef.current?.onContextMenu(event)
    const onNativeMouseDown = (event: globalThis.MouseEvent) =>
      canvasDomHandlersRef.current?.onMouseDown(event)
    const onNativePointerDown = (event: globalThis.PointerEvent) =>
      canvasDomHandlersRef.current?.onPointerDown(event as unknown as PointerEvent<HTMLElement>)
    const onNativePointerMove = (event: globalThis.PointerEvent) =>
      canvasDomHandlersRef.current?.onPointerMove(event as unknown as PointerEvent<HTMLElement>)
    const onNativePointerUp = (event: globalThis.PointerEvent) =>
      canvasDomHandlersRef.current?.onPointerUp(event as unknown as PointerEvent<HTMLElement>)
    const onNativePointerCancel = (event: globalThis.PointerEvent) =>
      canvasDomHandlersRef.current?.onPointerCancel(event as unknown as PointerEvent<HTMLElement>)
    const onNativePointerLeave = () => canvasDomHandlersRef.current?.onPointerLeave()

    const unbindReplacedCanvasListeners = (target: HTMLCanvasElement) => {
      if (target === canvas) return
      target.removeEventListener("dragstart", onNativeDragStart)
      target.removeEventListener("dragover", onNativeDragOver)
      target.removeEventListener("drop", onNativeDrop)
      target.removeEventListener("dblclick", onNativeDblClick)
      target.removeEventListener("contextmenu", onNativeContextMenu)
      target.removeEventListener("mousedown", onNativeMouseDown)
      target.removeEventListener("pointerdown", onNativePointerDown)
      target.removeEventListener("pointermove", onNativePointerMove)
      target.removeEventListener("pointerup", onNativePointerUp)
      target.removeEventListener("pointercancel", onNativePointerCancel)
      target.removeEventListener("pointerleave", onNativePointerLeave)
    }
    const bindReplacedCanvasListeners = (target: HTMLCanvasElement) => {
      target.addEventListener("dragstart", onNativeDragStart)
      target.addEventListener("dragover", onNativeDragOver)
      target.addEventListener("drop", onNativeDrop)
      target.addEventListener("dblclick", onNativeDblClick)
      target.addEventListener("contextmenu", onNativeContextMenu)
      target.addEventListener("mousedown", onNativeMouseDown)
      target.addEventListener("pointerdown", onNativePointerDown)
      target.addEventListener("pointermove", onNativePointerMove)
      target.addEventListener("pointerup", onNativePointerUp)
      target.addEventListener("pointercancel", onNativePointerCancel)
      target.addEventListener("pointerleave", onNativePointerLeave)
    }

    const host = new TwinCanvasHost(
      canvas,
      initialDocRef.current,
      handleEngineEvent,
      handleHostStatus,
      (boardId) => {
        if (callbacksRef.current.onNavigateBoard) {
          callbacksRef.current.onNavigateBoard(boardId)
        } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(new CustomEvent("dt:navigate-board", { detail: { boardId } }))
        }
      },
      undefined,
      undefined,
      (nextCanvas, prevCanvas) => {
        unbindReplacedCanvasListeners(prevCanvas)
        activeCanvas = nextCanvas
        setCanvasElementRef.current(nextCanvas)
        if (nextCanvas.dataset) {
          nextCanvas.dataset.engine = "pending"
        }
        bindReplacedCanvasListeners(nextCanvas)
      },
    )
    // 图片「外框跟随图片尺寸」与监控「自适应大小」：按像素空间精确换算回世界尺寸
    host.onMediaAutoSize = (id, [naturalW, naturalH]) => {
      if (!callbacksRef.current.onResizeLayer) return false
      const layer = initialDocRef.current.activeBoard.scene.cuboids?.find((item) => item.id === id)
      if (!layer || !naturalW || !naturalH) return false
      const curWPx = layer.size[0] * boardPixelsPerUnit
      const curHPx = layer.size[2] * boardPixelsPerUnit
      const targetPx = computeMediaAutoSizePx(layer.media, [curWPx, curHPx], [naturalW, naturalH])
      if (!targetPx) return true
      const [nextWPx, nextHPx] = targetPx
      callbacksRef.current.onResizeLayer(id, layer.center, [
        nextWPx / boardPixelsPerUnit,
        layer.size[1],
        nextHPx / boardPixelsPerUnit,
      ])
      return true
    }
    hostRef.current = host
    host.setGizmoSnap(gizmoSnapRef.current)
    onHostReadyRef.current?.(host)

    return () => {
      cancelEditorViewportDelayTimers({ scopeKey: callbacksRef.current.boardIdKey })
      unbindReplacedCanvasListeners(activeCanvas)
      host.dispose()
      hostRef.current = null
      onHostReadyRef.current?.(null)
    }
  }, [deferBootForPrompt])

  useEffect(() => {
    return () => {
      cancelEditorViewportDelayTimers({ scopeKey: currentBoardKey })
    }
  }, [currentBoardKey])

  useEffect(() => {
    const el = internalCanvasRef.current
    if (el) {
      el.dataset.engine = hostStatus.backend ?? "pending"
    }
  }, [hostStatus.backend])

  useEffect(() => {
    onHostReadyRef.current = onHostReady
    onHostReadyRef.current?.(hostRef.current)
  }, [onHostReady])

  useEffect(() => {
    onBootStatusChangeRef.current = onBootStatusChange
    onBootStatusChangeRef.current?.({
      ready: hostStatus.ready,
      stage: hostStatus.stage,
      error: hostStatus.error,
      deferBootForPrompt,
    })
  }, [
    onBootStatusChange,
    hostStatus.ready,
    hostStatus.stage,
    hostStatus.error,
    deferBootForPrompt,
  ])

  useEffect(() => {
    if (previewActive) return
    const host = hostRef.current
    if (!host) return
    // Merge `liveCameraPoseRef.current` inside the effect rather than subscribing to React
    // camera state during render: Bevy already owns the live orbit/pan/zoom pose, so echoing
    // `cameraChanged` events back into `host.update()` would re-encode heavy 3D map scenes on
    // every pointer move and snap the camera backward by 1-2 frames.
    const engineLivePose = board
      ? null
      : resolveEngineCameraOverride(liveCameraPoseRef.current, currentBoardKey, sceneMainPose)
    if (!engineLivePose) {
      host.update(documentInput)
      return
    }
    const baseScene = documentInput.activeBoard.scene
    const mainCamId = baseScene.sceneSettings?.mainCameraId
    const nextCameras = baseScene.cameras?.map((c, idx) => {
      const isMain = mainCamId ? c.id === mainCamId : idx === 0
      return isMain ? { ...c, pose: engineLivePose } : c
    })
    host.update({
      ...documentInput,
      activeBoard: {
        ...documentInput.activeBoard,
        scene: {
          ...baseScene,
          camera: engineLivePose,
          ...(nextCameras ? { cameras: nextCameras } : {}),
        },
      },
    })
  }, [board, currentBoardKey, documentInput, previewActive, sceneMainPose])

  const activeMainCameraId = !board ? effectiveScene.sceneSettings?.mainCameraId : undefined
  const prevMainCameraIdRef = useRef<string | undefined>(activeMainCameraId)
  useEffect(() => {
    if (board || previewActive) {
      prevMainCameraIdRef.current = activeMainCameraId
      return
    }
    if (activeMainCameraId && activeMainCameraId !== prevMainCameraIdRef.current) {
      prevMainCameraIdRef.current = activeMainCameraId
      hostRef.current?.setActiveCamera(activeMainCameraId)
    } else {
      prevMainCameraIdRef.current = activeMainCameraId
    }
  }, [activeMainCameraId, board, previewActive])

  useEffect(() => {
    if (board || previewActive) return
    const handleFocusObjectView = (event: Event) => {
      const detail = (
        event as CustomEvent<{ slotId?: string; nodeId?: string; durationSec?: number }>
      ).detail
      const nodeId = typeof detail?.nodeId === "string" ? detail.nodeId.trim() : ""
      if (!nodeId) return
      const slotId = typeof detail?.slotId === "string" ? detail.slotId : ""
      const durationSec =
        typeof detail?.durationSec === "number" && Number.isFinite(detail.durationSec)
          ? detail.durationSec
          : 0.45
      liveCameraPoseRef.current = null
      setLiveCameraPoseState(null)
      hostRef.current?.focusMarkerView(slotId, nodeId, durationSec)
    }
    window.addEventListener("dt:focus-object-view", handleFocusObjectView)
    return () => {
      window.removeEventListener("dt:focus-object-view", handleFocusObjectView)
    }
  }, [board, previewActive])

  useEffect(() => {
    const engineZoom = zoomFromEngineRef.current
    if (engineZoom !== null && engineZoom === zoom) {
      zoomFromEngineRef.current = null
      return
    }
    zoomFromEngineRef.current = null
    hostRef.current?.setZoom(zoom === "fit", typeof zoom === "number" ? zoom : 100)
  }, [zoom])

  useLayoutEffect(() => {
    const element = stageRef.current
    if (!element) return
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height }
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    function syncModifierState(ctrlKey: boolean, shiftKey: boolean) {
      setBrushModifiers((prev) =>
        prev.ctrlKey === ctrlKey && prev.shiftKey === shiftKey ? prev : { ctrlKey, shiftKey },
      )
    }
    function resolveSelectedBrushShortcutTarget() {
      const cb = callbacksRef.current
      const nodes = cb.scene.nodes ?? []
      if (cb.selectedTwinTarget?.kind === "material") {
        const selectedMatId = cb.selectedTwinTarget.id
        const owner = nodes.find(
          (n) => n.kind === "materialBrush" && n.materialId === selectedMatId,
        )
        return owner
          ? {
              targetNode: owner,
              isTerrain: false,
              isTerrainLayer: false,
              isMaterialBrush: true,
              isVegetationBrush: false,
            }
          : null
      }
      const tid =
        cb.selectedTwinTarget?.kind === "node" || cb.selectedTwinTarget?.kind === "cuboid"
          ? cb.selectedTwinTarget.id
          : cb.selectedIds[0]
      if (!tid) return null
      const matched = nodes.find((n) => n.id === tid || n.props?.sourceLayerId === tid)
      if (!matched) return null
      if (matched.kind === "terrain") {
        return {
          targetNode: matched,
          isTerrain: true,
          isTerrainLayer: false,
          isMaterialBrush: false,
          isVegetationBrush: false,
        }
      }
      if (matched.kind === "materialBrush") {
        return {
          targetNode: matched,
          isTerrain: false,
          isTerrainLayer: false,
          isMaterialBrush: true,
          isVegetationBrush: false,
        }
      }
      if (isVegetationBrushNode(matched)) {
        return {
          targetNode: matched,
          isTerrain: false,
          isTerrainLayer: false,
          isMaterialBrush: false,
          isVegetationBrush: true,
        }
      }
      if (matched.props?.kitPieceType === "terrain-material-layer") {
        const byId = new Map(nodes.map((n) => [n.id, n]))
        let cur = matched.parentId ? byId.get(matched.parentId) : undefined
        const seen = new Set<string>([matched.id])
        while (cur && !seen.has(cur.id)) {
          seen.add(cur.id)
          if (cur.kind === "materialBrush") {
            return {
              targetNode: cur,
              isTerrain: false,
              isTerrainLayer: false,
              isMaterialBrush: true,
              isVegetationBrush: false,
            }
          }
          if (cur.kind === "terrain") {
            return {
              targetNode: matched,
              isTerrain: false,
              isTerrainLayer: true,
              isMaterialBrush: false,
              isVegetationBrush: false,
            }
          }
          cur = cur.parentId ? byId.get(cur.parentId) : undefined
        }
        return {
          targetNode: matched,
          isTerrain: false,
          isTerrainLayer: true,
          isMaterialBrush: false,
          isVegetationBrush: false,
        }
      }
      return null
    }
    function handleKeyDown(event: KeyboardEvent) {
      syncModifierState(event.ctrlKey, event.shiftKey)
      if (isEditableTarget(event.target)) return
      const activeCam =
        scene.cameras?.find((c) => c.id === scene.sceneSettings?.mainCameraId) ??
        scene.cameras?.[0]
      const lockOrLocomotion =
        !board &&
        ((typeof document !== "undefined" && Boolean(document.pointerLockElement)) ||
          activeCam?.kind === "fps" ||
          activeCam?.kind === "walk" ||
          activeCam?.kind === "thirdPerson")
      if (event.code === "Space" && !event.repeat) {
        event.preventDefault()
        if (!lockOrLocomotion) {
          setSpacePressed(true)
          setHoveringWhaleDragBar(false)
        }
        return
      }
      if (board || disabled || event.ctrlKey || event.metaKey || event.altKey) {
        return
      }
      if (lockOrLocomotion) {
        return
      }
      if (isTwinEditMode) {
        const isBracketKey = event.code === "BracketLeft" || event.code === "BracketRight"
        if (!event.repeat || isBracketKey) {
          const hasOpenOverlay =
            typeof document !== "undefined" &&
            Boolean(
              document.querySelector(
                '[role="listbox"], [role="menu"], [role="dialog"], [role="alertdialog"], dialog[open]',
              ),
            )
          if (!hasOpenOverlay) {
            const brushCtx = resolveSelectedBrushShortcutTarget()
            if (brushCtx) {
              if (brushCtx.isVegetationBrush && isBracketKey) {
                const tool = readVegetationBrushToolParams(brushCtx.targetNode.props)
                const dir: 1 | -1 = event.code === "BracketRight" ? 1 : -1
                const nextR = stepTerrainBrushSize(tool.brushRadius, dir, 0.5, 100)
                const patch = { brushRadius: nextR, "brush-radius": nextR }
                event.preventDefault()
                const cb = callbacksRef.current
                if (cb.onPatchSurfaceNodeById) {
                  cb.onPatchSurfaceNodeById(brushCtx.targetNode.id, patch, "快捷键调整植被笔刷半径")
                } else {
                  cb.onPatchSelectedSurfaceProps?.(patch, "快捷键调整植被笔刷半径")
                }
                return
              }
              if (!brushCtx.isVegetationBrush) {
                const shortcutResult = resolveTerrainBrushShortcutPatch({
                  code: event.code,
                  shiftKey: event.shiftKey,
                  props: brushCtx.targetNode.props,
                  isTerrain: brushCtx.isTerrain,
                  isTerrainLayer: brushCtx.isTerrainLayer,
                  isMaterialBrush: brushCtx.isMaterialBrush,
                })
                if (shortcutResult) {
                  event.preventDefault()
                  const cb = callbacksRef.current
                  if (cb.onPatchSurfaceNodeById) {
                    cb.onPatchSurfaceNodeById(
                      brushCtx.targetNode.id,
                      shortcutResult.patch,
                      shortcutResult.label,
                    )
                  } else {
                    cb.onPatchSelectedSurfaceProps?.(shortcutResult.patch, shortcutResult.label)
                  }
                  return
                }
              }
            }
          }
        }
      }
      if (event.repeat) {
        return
      }
      switch (event.code) {
        case "Backspace": {
          if (isTwinEditMode && surfaceAuthoring && surfaceAuthoring.draftPoints.length > 0) {
            const hasOpenOverlay =
              typeof document !== "undefined" &&
              Boolean(
                document.querySelector(
                  '[role="listbox"], [role="menu"], [role="dialog"], [data-radix-popper-content-wrapper], [data-state="open"][data-slot="select-content"]',
                ),
              )
            if (event.defaultPrevented || hasOpenOverlay) break
            event.preventDefault()
            onUpdateSurfaceAuthoring?.(popSurfaceAuthoringPoint(surfaceAuthoring))
          }
          break
        }
        case "Escape": {
          if (isTwinEditMode && surfaceAuthoring) {
            const targetEl = event.target instanceof HTMLElement ? event.target : null
            const hasOpenOverlay =
              typeof document !== "undefined" &&
              Boolean(
                document.querySelector(
                  '[role="listbox"], [role="menu"], [role="dialog"], [data-radix-popper-content-wrapper], [data-state="open"][data-slot="select-content"]',
                ),
              )
            const inInteractiveOverlay = Boolean(
              targetEl &&
                (!targetEl.isConnected ||
                  targetEl.closest(
                    '[role="combobox"][aria-expanded="true"], [role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [role="dialog"], [data-radix-popper-content-wrapper]',
                  )),
            )
            if (event.defaultPrevented || hasOpenOverlay || inInteractiveOverlay) break
            event.preventDefault()
            if (onCancelSurfaceAuthoring) onCancelSurfaceAuthoring()
            else onUpdateSurfaceAuthoring?.(null)
          }
          break
        }
        case "Tab":
          if (!isTwinEditMode || !hasGizmoSelection) break
          event.preventDefault()
          event.stopPropagation()
          if (!allowedGizmoModes) {
            selectGizmoMode(nextShanhaibiGizmoMode(gizmoModeRef.current))
          } else if (allowedGizmoModes.length > 1) {
            const curIdx = allowedGizmoModes.indexOf(gizmoModeRef.current as PlottingGizmoMode)
            const nextMode =
              allowedGizmoModes[(curIdx + 1) % allowedGizmoModes.length] ?? allowedGizmoModes[0]
            if (nextMode) selectGizmoMode(nextMode)
          }
          break
        case "KeyQ":
          event.preventDefault()
          selectGizmoMode("orbit")
          break
        case "KeyW":
          if (allowedGizmoModes && !allowedGizmoModes.includes("translate")) break
          event.preventDefault()
          selectGizmoMode("translate")
          break
        case "KeyE":
          if (allowedGizmoModes && !allowedGizmoModes.includes("rotate")) break
          event.preventDefault()
          selectGizmoMode("rotate")
          break
        case "KeyR":
          if (allowedGizmoModes && !allowedGizmoModes.includes("scale")) break
          event.preventDefault()
          selectGizmoMode("scale")
          break
        case "KeyF":
          event.preventDefault()
          liveCameraPoseRef.current = null
          setLiveCameraPoseState(null)
          hostRef.current?.frameSelected()
          break
        case "KeyG": {
          event.preventDefault()
          const next = gizmoSpaceRef.current === "global" ? "local" : "global"
          gizmoSpaceRef.current = next
          hostRef.current?.setGizmoSpace(next)
          break
        }
      }
    }
    function handleKeyUp(event: KeyboardEvent) {
      syncModifierState(event.ctrlKey, event.shiftKey)
      if (event.code !== "Space") return
      setSpacePressed(false)
      if (board) {
        setPanning(false)
      }
    }
    function handleBlur() {
      syncModifierState(false, false)
      setSpacePressed(false)
      setPanning(false)
      setHoveringWhaleDragBar(false)
      lastHoveredWhaleIdRef.current = null
      altDragRef.current = null
      pendingAltPressRef.current = false
      brushStrokeRef.current = null
      riverScaleDragRef.current = null
      surfacePointDragRef.current = null
      surfaceClickRef.current = null
      paintClickRef.current = null
      modelGroundPickRef.current = null
    }
    if (previewActive) return
    window.addEventListener("keydown", handleKeyDown)
    window.addEventListener("keyup", handleKeyUp)
    window.addEventListener("blur", handleBlur)
    return () => {
      window.removeEventListener("keydown", handleKeyDown)
      window.removeEventListener("keyup", handleKeyUp)
      window.removeEventListener("blur", handleBlur)
    }
  }, [
    allowedGizmoModes,
    board,
    disabled,
    hasGizmoSelection,
    isTwinEditMode,
    onCancelSurfaceAuthoring,
    onUpdateSurfaceAuthoring,
    previewActive,
    scene.cameras,
    scene.sceneSettings?.mainCameraId,
    selectGizmoMode,
    surfaceAuthoring,
  ])

  useEffect(() => {
    if (disabled) {
      physicalModKeyPressedRef.current = false
      return
    }
    const forwardKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Control" || event.key === "Meta") {
        physicalModKeyPressedRef.current = true
      }
      if (isEditableTarget(event.target)) return
      hostRef.current?.keyDown(
        event.code,
        event.ctrlKey || event.metaKey,
        event.shiftKey,
        event.altKey,
      )
      if (!previewActive && event.code === "Escape" && activeMaterialPaint) {
        onExitMaterialPaint?.()
      }
      if (!previewActive && event.code === "Escape" && particleAuthoring) {
        onUpdateParticleAuthoring?.(null)
      }
      if (!previewActive && event.code === "Escape" && pathAuthoring) {
        if (onCancelPathAuthoring) {
          onCancelPathAuthoring()
        } else {
          if (pathAuthoring.initialWaypoints || pathAuthoring.initialOffset) {
            onUpdateTwinScene?.(
              (prev) => restorePathAuthoringBaseline(prev, pathAuthoring),
              "取消路径编辑",
            )
          }
          onUpdatePathAuthoring?.(null)
        }
      }
      if (!previewActive && event.code === "Escape" && document.pointerLockElement) {
        document.exitPointerLock?.()
      }
    }
    const forwardKeyUp = (event: KeyboardEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        physicalModKeyPressedRef.current = false
      }
      if (isEditableTarget(event.target)) return
      hostRef.current?.keyUp(event.code)
    }
    const clearModifierKeys = () => {
      physicalModKeyPressedRef.current = false
    }
    window.addEventListener("keydown", forwardKeyDown)
    window.addEventListener("keyup", forwardKeyUp)
    window.addEventListener("blur", clearModifierKeys)
    return () => {
      physicalModKeyPressedRef.current = false
      window.removeEventListener("keydown", forwardKeyDown)
      window.removeEventListener("keyup", forwardKeyUp)
      window.removeEventListener("blur", clearModifierKeys)
    }
  }, [
    activeMaterialPaint,
    disabled,
    onCancelPathAuthoring,
    onExitMaterialPaint,
    onUpdateParticleAuthoring,
    onUpdatePathAuthoring,
    onUpdateTwinScene,
    particleAuthoring,
    pathAuthoring,
    previewActive,
  ])

  useEffect(() => {
    const target = viewportRootRef.current ?? stageRef.current
    if (!target) return
    let lastGestureScale = 1
    const resolveWhaleHitAt = (localX: number, localY: number): string | null => {
      const cb = callbacksRef.current
      if (!cb.board || cb.previewActive) return null
      const vp = hostRef.current?.getLatestViewport() ?? cb.viewportMetrics
      return isPointOverInteractiveWhaleTwin({
        cuboids: cb.layers,
        backboardLayers: cb.backboardLayers,
        selectedIds: cb.selectedIds,
        localX,
        localY,
        widthPx: cb.widthPx,
        heightPx: cb.heightPx,
        viewportMetrics: vp,
      })
    }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      if (disabled) return
      const stage = stageRef.current
      if (!stage) return
      const rect = stage.getBoundingClientRect()
      const localX = event.clientX - rect.left
      const localY = event.clientY - rect.top
      const cb = callbacksRef.current
      if (
        !cb.board &&
        cb.isTwinEditMode &&
        !cb.previewActive &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (cb.activeBrushMode === "terrainSculpt" ||
          cb.activeBrushMode === "materialBrush" ||
          cb.activeBrushMode === "vegetationBrush")
      ) {
        // On macOS, Shift + vertical wheel frequently reports delta in deltaX rather than deltaY,
        // and trackpads emit dozens of tiny deltas per gesture. Accumulate smoothly across streams.
        const nowMs = Date.now()
        const prevAccum =
          nowMs - brushWheelAccumRef.current.lastAtMs > 260 ? 0 : brushWheelAccumRef.current.accum
        const { steps, nextAccum } = consumeBrushWheelDelta(prevAccum, event.deltaX, event.deltaY)
        brushWheelAccumRef.current = { accum: nextAccum, lastAtMs: nowMs }
        if (steps !== 0) {
          const dir: 1 | -1 = steps > 0 ? 1 : -1
          const nodes = cb.scene.nodes ?? []
          let targetNode: TwinSceneNode | undefined
          if (cb.selectedTwinTarget?.kind === "material") {
            const selectedMatId = cb.selectedTwinTarget.id
            targetNode = nodes.find(
              (n) => n.kind === "materialBrush" && n.materialId === selectedMatId,
            )
          } else {
            const tid =
              cb.selectedTwinTarget?.kind === "node" || cb.selectedTwinTarget?.kind === "cuboid"
                ? cb.selectedTwinTarget.id
                : cb.selectedIds[0]
            targetNode = tid
              ? nodes.find((n) => n.id === tid || n.props?.sourceLayerId === tid)
              : undefined
            if (
              cb.activeBrushMode === "materialBrush" &&
              targetNode?.props?.kitPieceType === "terrain-material-layer"
            ) {
              const byId = new Map(nodes.map((n) => [n.id, n]))
              let cur = targetNode.parentId ? byId.get(targetNode.parentId) : undefined
              const seen = new Set<string>([targetNode.id])
              while (cur && !seen.has(cur.id)) {
                seen.add(cur.id)
                if (cur.kind === "materialBrush") {
                  targetNode = cur
                  break
                }
                cur = cur.parentId ? byId.get(cur.parentId) : undefined
              }
            }
          }
          if (targetNode) {
            if (cb.activeBrushMode === "materialBrush" || cb.activeBrushMode === "vegetationBrush") {
              const isVeg = cb.activeBrushMode === "vegetationBrush"
              const curR = isVeg
                ? readVegetationBrushToolParams(targetNode.props).brushRadius
                : Number(targetNode.props?.brushRadius ?? targetNode.props?.["brush-radius"] ?? 2)
              const nextR = stepTerrainBrushSize(curR, dir, 0.5, 100)
              const patch = { brushRadius: nextR, "brush-radius": nextR }
              const label = isVeg ? "滚轮调整植被笔刷半径" : "滚轮调整材质笔刷大小"
              if (cb.onPatchSurfaceNodeById) {
                cb.onPatchSurfaceNodeById(targetNode.id, patch, label)
              } else {
                cb.onPatchSelectedSurfaceProps?.(patch, label)
              }
            } else {
              const curS = Number(targetNode.props?.brushSize ?? DEFAULT_TERRAIN_BRUSH_SIZE)
              const nextS = stepTerrainBrushSize(curS, dir, 0.5, 1000)
              const patch = { brushSize: nextS }
              if (cb.onPatchSurfaceNodeById) {
                cb.onPatchSurfaceNodeById(targetNode.id, patch, "滚轮调整地形笔刷大小")
              } else {
                cb.onPatchSelectedSurfaceProps?.(patch, "滚轮调整地形笔刷大小")
              }
            }
          }
        }
        return
      }
      const hitWhaleId = resolveWhaleHitAt(localX, localY)
      if (hitWhaleId) {
        lastInteractedWhaleIdRef.current = hitWhaleId
      }
      const dispatched = resolveViewportWheelDispatch({
        board: cb.board,
        previewActive: cb.previewActive,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        physicalModKeyPressed: physicalModKeyPressedRef.current,
        overInteractiveWhaleTwin: Boolean(hitWhaleId),
        viewportHeight: rect.height,
      })
      if (!dispatched.ctrl) {
        cancelEditorViewportDelayTimers({
          scopeKey: cb.boardIdKey,
          actionFilter: "camera-preset-flyto",
        })
      }
      hostRef.current?.wheel(
        localX,
        localY,
        dispatched.dx,
        dispatched.dy,
        dispatched.ctrl,
        dispatched.shift,
      )
    }
    const onGestureStart = (rawEvent: Event) => {
      rawEvent.preventDefault()
      const event = rawEvent as SafariGestureEvent
      lastGestureScale =
        typeof event.scale === "number" && Number.isFinite(event.scale) && event.scale > 0
          ? event.scale
          : 1
    }
    const onGestureChange = (rawEvent: Event) => {
      rawEvent.preventDefault()
      if (disabled) return
      const stage = stageRef.current
      if (!stage) return
      const event = rawEvent as SafariGestureEvent
      const nextScale =
        typeof event.scale === "number" && Number.isFinite(event.scale) && event.scale > 0
          ? event.scale
          : 1
      const dy = safariGestureScaleToWheelDelta(nextScale, lastGestureScale)
      lastGestureScale = nextScale
      if (Math.abs(dy) < 1e-4) return
      const rect = stage.getBoundingClientRect()
      const localX =
        typeof event.clientX === "number" && Number.isFinite(event.clientX)
          ? event.clientX - rect.left
          : rect.width * 0.5
      const localY =
        typeof event.clientY === "number" && Number.isFinite(event.clientY)
          ? event.clientY - rect.top
          : rect.height * 0.5
      const cb = callbacksRef.current
      const hitWhaleId = resolveWhaleHitAt(localX, localY)
      if (hitWhaleId) {
        lastInteractedWhaleIdRef.current = hitWhaleId
      }
      const zoomBoard = Boolean(cb.board && !cb.previewActive && !hitWhaleId)
      hostRef.current?.wheel(localX, localY, 0, dy, zoomBoard, false)
    }
    const onGestureEnd = (rawEvent: Event) => {
      rawEvent.preventDefault()
      lastGestureScale = 1
    }
    target.addEventListener("wheel", onWheel, { passive: false })
    target.addEventListener("gesturestart", onGestureStart as EventListener, { passive: false })
    target.addEventListener("gesturechange", onGestureChange as EventListener, { passive: false })
    target.addEventListener("gestureend", onGestureEnd as EventListener, { passive: false })
    return () => {
      target.removeEventListener("wheel", onWheel)
      target.removeEventListener("gesturestart", onGestureStart as EventListener)
      target.removeEventListener("gesturechange", onGestureChange as EventListener)
      target.removeEventListener("gestureend", onGestureEnd as EventListener)
    }
  }, [disabled])

  const boardPxFromClient = useCallback(
    (axis: "vertical" | "horizontal", clientX: number, clientY: number) => {
      const stage = stageRef.current
      if (!stage) return { px: 0, insideStage: false }
      const rect = stage.getBoundingClientRect()
      const vp = hostRef.current?.getLatestViewport() ?? viewportMetrics
      if (axis === "vertical") {
        const localX = clientX - rect.left
        const px = Math.round((localX - vp.originX) / Math.max(1e-4, vp.scaleX))
        return { px, insideStage: localX >= 0 && localX <= rect.width }
      }
      const localY = clientY - rect.top
      const px = Math.round((localY - vp.originY) / Math.max(1e-4, vp.scaleY))
      return { px, insideStage: localY >= 0 && localY <= rect.height }
    },
    [viewportMetrics]
  )

  const startGuideDrag = useCallback(
    (axis: "vertical" | "horizontal", index: number | null, event: PointerEvent<HTMLElement>) => {
      if (!board || disabled || previewActive || guidesLocked || event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      setActiveGuideEditor(null)
      const { px, insideStage } = boardPxFromClient(axis, event.clientX, event.clientY)
      setDraggingGuide({ axis, index, px, insideStage })
    },
    [board, boardPxFromClient, disabled, guidesLocked, previewActive]
  )

  const removeCustomGuide = useCallback(
    (axis: "vertical" | "horizontal", index: number) => {
      if (guidesLocked || disabled) return
      setActiveGuideEditor(null)
      commitCustomGuides(
        (current) => ({
          ...current,
          [axis]: current[axis].filter((_, idx) => idx !== index),
        }),
        "删除辅助线"
      )
    },
    [commitCustomGuides, disabled, guidesLocked]
  )

  const clearAllCustomGuides = useCallback(() => {
    if (guidesLocked || disabled) return
    setActiveGuideEditor(null)
    commitCustomGuides(() => ({ vertical: [], horizontal: [] }), "清空辅助线")
  }, [commitCustomGuides, disabled, guidesLocked])

  const openGuideContextEditor = useCallback(
    (axis: "vertical" | "horizontal", index: number, px: number, event: React.MouseEvent) => {
      if (guidesLocked || disabled || previewActive) return
      event.preventDefault()
      event.stopPropagation()
      const stage = stageRef.current
      const rect = stage?.getBoundingClientRect()
      const left = rect ? Math.min(Math.max(8, event.clientX - rect.left), Math.max(8, rect.width - 188)) : 16
      const top = rect ? Math.min(Math.max(8, event.clientY - rect.top), Math.max(8, rect.height - 132)) : 16
      setActiveGuideEditor({ axis, index, draftPx: String(px), left, top })
    },
    [disabled, guidesLocked, previewActive]
  )

  const commitGuideEditorPx = useCallback(() => {
    if (!activeGuideEditor || guidesLocked || disabled) return
    const trimmed = activeGuideEditor.draftPx.trim()
    if (!trimmed) {
      setActiveGuideEditor(null)
      return
    }
    const parsed = Math.round(Number(trimmed))
    if (!Number.isFinite(parsed) || parsed < -16_384 || parsed > 32_768) {
      setActiveGuideEditor(null)
      return
    }
    const { axis, index } = activeGuideEditor
    commitCustomGuides(
      (current) => {
        const list = current[axis].slice()
        if (index >= 0 && index < list.length) {
          list[index] = parsed
        }
        return { ...current, [axis]: list }
      },
      "编辑辅助线坐标"
    )
    setActiveGuideEditor(null)
  }, [activeGuideEditor, commitCustomGuides, disabled, guidesLocked])

  useEffect(() => {
    if (!draggingGuide) return
    const { axis, index } = draggingGuide
    const handleMove = (event: globalThis.PointerEvent) => {
      const { px, insideStage } = boardPxFromClient(axis, event.clientX, event.clientY)
      setDraggingGuide({ axis, index, px, insideStage })
    }
    const handleUp = (event: globalThis.PointerEvent) => {
      const { px, insideStage } = boardPxFromClient(axis, event.clientX, event.clientY)
      const label = insideStage
        ? index === null
          ? "添加辅助线"
          : "移动辅助线"
        : "删除辅助线"
      commitCustomGuides((current) => {
        const list = current[axis].slice()
        if (insideStage) {
          if (index === null) {
            if (!list.includes(px)) list.push(px)
          } else if (index >= 0 && index < list.length) {
            list[index] = px
          }
        } else if (index !== null && index >= 0 && index < list.length) {
          list.splice(index, 1)
        }
        return { ...current, [axis]: list }
      }, label)
      setDraggingGuide(null)
    }
    window.addEventListener("pointermove", handleMove)
    window.addEventListener("pointerup", handleUp)
    window.addEventListener("pointercancel", handleUp)
    return () => {
      window.removeEventListener("pointermove", handleMove)
      window.removeEventListener("pointerup", handleUp)
      window.removeEventListener("pointercancel", handleUp)
    }
  }, [boardPxFromClient, commitCustomGuides, draggingGuide])

  useEffect(() => {
    const el = stageRef.current
    if (!el || (board && !previewActive)) return
    const suppressContextMenu = (event: MouseEvent) => {
      if (isEditableTarget(event.target)) return
      event.preventDefault()
    }
    el.addEventListener("contextmenu", suppressContextMenu)
    return () => el.removeEventListener("contextmenu", suppressContextMenu)
  }, [board, previewActive])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const preventNativeSelectionOrDrag = (event: Event) => {
      if (isEditableTarget(event.target)) return
      event.preventDefault()
    }
    el.addEventListener("selectstart", preventNativeSelectionOrDrag)
    el.addEventListener("dragstart", preventNativeSelectionOrDrag)
    return () => {
      el.removeEventListener("selectstart", preventNativeSelectionOrDrag)
      el.removeEventListener("dragstart", preventNativeSelectionOrDrag)
    }
  }, [])

  const localCoords = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return { x: clientX - rect.left, y: clientY - rect.top }
  }

  const active3dCameraInfo = useMemo(() => {
    const mainCamId = scene.sceneSettings?.mainCameraId
    const activeCam =
      scene.cameras?.find((c) => c.id === mainCamId) ?? scene.cameras?.[0]
    return {
      pose: liveCameraPose ?? activeCam?.pose ?? scene.camera,
      fovDeg: activeCam?.fov ?? 45,
      orthoWidth: activeCam?.ortho ? activeCam.orthoWidth ?? 40 : undefined,
    }
  }, [liveCameraPose, scene.camera, scene.cameras, scene.sceneSettings?.mainCameraId])

  const projectClientTo3dGround = (clientX: number, clientY: number): Vector => {
    const rect = stageRef.current?.getBoundingClientRect()
    const { x, y } = localCoords(clientX, clientY)
    const mainCamId = scene.sceneSettings?.mainCameraId
    const activeCam =
      scene.cameras?.find((c) => c.id === mainCamId) ?? scene.cameras?.[0]
    const latestLivePose = resolveEngineCameraOverride(
      liveCameraPoseRef.current,
      currentBoardKey,
      sceneMainPose,
    )
    return resolve3dDropCenter({
      localX: x,
      localY: y,
      width: rect?.width ?? size.width,
      height: rect?.height ?? size.height,
      cameraPose: latestLivePose ?? activeCam?.pose ?? scene.camera,
      fovDeg: activeCam?.fov,
    })
  }

  const projectClientToSurfaceAuthoringPlane = (
    clientX: number,
    clientY: number,
    planeY: number,
  ): Vector | null => {
    const rect = stageRef.current?.getBoundingClientRect()
    const { x, y } = localCoords(clientX, clientY)
    const mainCamId = scene.sceneSettings?.mainCameraId
    const activeCam =
      scene.cameras?.find((c) => c.id === mainCamId) ?? scene.cameras?.[0]
    const latestLivePose = resolveEngineCameraOverride(
      liveCameraPoseRef.current,
      currentBoardKey,
      sceneMainPose,
    )
    return tryResolve3dTerrainPlanePoint({
      localX: x,
      localY: y,
      width: rect?.width ?? size.width,
      height: rect?.height ?? size.height,
      cameraPose: latestLivePose ?? activeCam?.pose ?? scene.camera,
      fovDeg: activeCam?.fov,
      planeY,
      orthoWidth: activeCam?.ortho ? activeCam.orthoWidth ?? 40 : undefined,
    })
  }

  const resolveActiveSurfaceBrushParams = (
    overrideMode: "vegetationBrush" | "materialBrush" | "terrainSculpt" | null | undefined = activeBrushMode,
  ) => {
    if (
      overrideMode !== "terrainSculpt" &&
      overrideMode !== "materialBrush" &&
      overrideMode !== "vegetationBrush"
    ) {
      return null
    }
    const nodes = effectiveScene.nodes ?? []
    if (overrideMode === "vegetationBrush") {
      const targetId =
        selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
          ? selectedTwinTarget.id
          : effectiveSelectedIds[0]
      const vegNode = targetId
        ? nodes.find(
            (n) =>
              isVegetationBrushNode(n) &&
              (n.id === targetId || n.props?.sourceLayerId === targetId),
          )
        : undefined
      if (!vegNode) return null
      const tool = readVegetationBrushToolParams(vegNode.props)
      const radius = Math.max(0.5, Math.min(200, tool.mode === "add" ? 1.5 : tool.brushRadius))
      const shape: "circle" | "square" = tool.mode === "add" ? "circle" : tool.brushShape
      const softness = tool.mode === "add" ? 0 : 0.45
      const innerRadius = radius * 0.55
      return {
        radius,
        innerRadius,
        shape,
        softness,
        includeHoles: false,
        isSelectedMaterialLayer: false,
      }
    }
    let surfaceNode: TwinSceneNode | undefined
    let isSelectedMaterialLayer = false
    if (selectedTwinTarget?.kind === "material") {
      surfaceNode = nodes.find(
        (n) => n.kind === "materialBrush" && n.materialId === selectedTwinTarget.id,
      )
    } else {
      const targetId =
        selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
          ? selectedTwinTarget.id
          : effectiveSelectedIds[0]
      surfaceNode = targetId
        ? nodes.find((n) => n.id === targetId || n.props?.sourceLayerId === targetId)
        : undefined
      if (surfaceNode?.props?.kitPieceType === "terrain-material-layer") {
        isSelectedMaterialLayer = true
        const byId = new Map(nodes.map((n) => [n.id, n]))
        let cur = surfaceNode.parentId ? byId.get(surfaceNode.parentId) : undefined
        const seen = new Set<string>([surfaceNode.id])
        while (cur && !seen.has(cur.id)) {
          seen.add(cur.id)
          if (cur.kind === "materialBrush") {
            surfaceNode = cur
            break
          }
          cur = cur.parentId ? byId.get(cur.parentId) : undefined
        }
      }
    }
    if (!surfaceNode) return null
    const isTerrainMode = overrideMode === "terrainSculpt"
    const isWaterChannel =
      !isTerrainMode &&
      !isSelectedMaterialLayer &&
      (selectedTwinTarget?.kind === "material" || surfaceNode.props?.activeBrushChannel === "water")
    const rawRadius = isTerrainMode
      ? Number(surfaceNode.props?.brushSize ?? DEFAULT_TERRAIN_BRUSH_SIZE) * 0.5
      : Number(surfaceNode.props?.brushRadius ?? surfaceNode.props?.["brush-radius"] ?? 2)
    const radius = Math.max(0.5, Math.min(500, Number.isFinite(rawRadius) ? rawRadius : 4))
    const shape: "circle" | "square" =
      !isWaterChannel && surfaceNode.props?.brushShape === "square" ? "square" : "circle"
    const softness = isWaterChannel
      ? 0
      : Math.max(
          0,
          Math.min(0.95, Number(surfaceNode.props?.brushSoftness ?? DEFAULT_TERRAIN_BRUSH_SOFTNESS) || 0),
        )
    const innerRadius = radius * Math.max(0.12, 1 - softness)
    const effectiveAction =
      isTerrainMode && !isSelectedMaterialLayer
        ? resolveEffectiveTerrainSculptAction(resolveTerrainSculptMode(surfaceNode.props), brushModifiers)
        : null
    const includeHoles = effectiveAction === "holeCarve" || effectiveAction === "holeRestore"
    return { radius, innerRadius, shape, softness, includeHoles, isSelectedMaterialLayer }
  }

  const sampleNormalBiasedBrushGeometry = (
    params: NonNullable<ReturnType<typeof resolveActiveSurfaceBrushParams>>,
    worldPos: Vector,
    stroke: Vector[],
  ) => {
    const normalBias = 0.22
    const denseSampling = {
      circleSegments: Math.max(64, Math.min(128, Math.ceil((2 * Math.PI * params.radius) / 0.9))),
      squareEdgeSubdivisions: Math.max(16, Math.min(32, Math.ceil((2 * params.radius) / 0.9))),
    }
    const baseOuter = buildBrushFootprintWorldPoints(
      worldPos,
      params.radius,
      params.shape,
      denseSampling,
    )
    const outerMids = buildClosedLoopMidpoints(baseOuter)
    const baseInner =
      params.softness > 0.02
        ? buildBrushFootprintWorldPoints(
            worldPos,
            params.innerRadius,
            params.shape,
            denseSampling,
          )
        : []
    const innerMids = baseInner.length >= 3 ? buildClosedLoopMidpoints(baseInner) : []
    const centerPt: [number, number, number] = [worldPos[0], worldPos[1], worldPos[2]]
    const allPts: [number, number, number][] = [
      centerPt,
      ...baseOuter,
      ...outerMids,
      ...baseInner,
      ...innerMids,
      ...stroke,
    ]
    const xzBuf = new Float32Array(allPts.length * 2)
    for (let i = 0; i < allPts.length; i += 1) {
      xzBuf[i * 2] = allPts[i]![0]
      xzBuf[i * 2 + 1] = allPts[i]![2]
    }
    const surfaceSamples = hostRef.current?.sample3dTerrainSurfacePoints(
      xzBuf,
      normalBias,
      params.includeHoles,
    )
    let hasTerrainSample = false
    if (surfaceSamples) {
      for (let i = 0; i < surfaceSamples.length; i += 4) {
        if (Number.isFinite(surfaceSamples[i + 1])) {
          hasTerrainSample = true
          break
        }
      }
    }
    const outerOffset = 1
    const outerMidOffset = outerOffset + baseOuter.length
    const innerOffset = outerMidOffset + outerMids.length
    const innerMidOffset = innerOffset + baseInner.length
    const trailOffset = innerMidOffset + innerMids.length

    const conformedCenter =
      projectBrushPointsWithNormalBias({
        points: [centerPt],
        surfaceSamples,
        pairOffset: 0,
        normalBias,
      })[0] ?? [worldPos[0], worldPos[1] + normalBias, worldPos[2]]
    const centerGroundSample = surfaceSamples?.[3]
    const centerGroundY =
      centerGroundSample !== undefined && Number.isFinite(centerGroundSample)
        ? centerGroundSample
        : worldPos[1]

    return {
      hasTerrainSample,
      conformedCenter,
      centerGroundY,
      conformedOuter: projectBrushPointsWithNormalBias({
        points: baseOuter,
        surfaceSamples,
        pairOffset: outerOffset,
        normalBias,
        closedLoop: true,
        midpointPairOffset: outerMidOffset,
      }),
      conformedInner: projectBrushPointsWithNormalBias({
        points: baseInner,
        surfaceSamples,
        pairOffset: innerOffset,
        normalBias,
        closedLoop: true,
        midpointPairOffset: innerMidOffset,
      }),
      conformedTrail: projectBrushPointsWithNormalBias({
        points: stroke,
        surfaceSamples,
        pairOffset: trailOffset,
        normalBias,
      }),
    }
  }

  const buildConformedSurfaceBrushHover = (
    mode: "vegetationBrush" | "materialBrush" | "terrainSculpt",
    worldPos: Vector,
    stroke: Vector[],
  ) => {
    const params = resolveActiveSurfaceBrushParams(mode)
    if (!params) {
      return { mode, worldPos, stroke }
    }
    const projected = sampleNormalBiasedBrushGeometry(params, worldPos, stroke)
    terrainColliderRevAtHoverRef.current = hostRef.current?.getTerrainColliderRevision() ?? null
    return {
      mode,
      worldPos,
      stroke,
      paramsKey: `${params.radius}|${params.shape}|${params.softness}|${params.includeHoles ? 1 : 0}`,
      ...projected,
    }
  }

  const activeSurfaceBrushParams = resolveActiveSurfaceBrushParams(activeBrushMode)
  const activeSurfaceBrushParamsKey = activeSurfaceBrushParams
    ? `${activeSurfaceBrushParams.radius}|${activeSurfaceBrushParams.shape}|${activeSurfaceBrushParams.softness}|${activeSurfaceBrushParams.includeHoles ? 1 : 0}`
    : null
  const activeTerrainGeometryKey = useMemo(() => {
    if (activeBrushMode !== "terrainSculpt") return null
    const nodes = effectiveScene.nodes ?? []
    const tid =
      selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
        ? selectedTwinTarget.id
        : effectiveSelectedIds[0]
    let matched = tid
      ? nodes.find((n) => n.id === tid || n.props?.sourceLayerId === tid)
      : undefined
    if (matched?.props?.kitPieceType === "terrain-material-layer") {
      const byId = new Map(nodes.map((n) => [n.id, n]))
      let cur = matched.parentId ? byId.get(matched.parentId) : undefined
      const seen = new Set<string>([matched.id])
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id)
        if (cur.kind === "terrain") {
          matched = cur
          break
        }
        cur = cur.parentId ? byId.get(cur.parentId) : undefined
      }
    }
    if (!matched || matched.kind !== "terrain") return null
    const p = matched.props ?? {}
    const stampsLen = Array.isArray(p.sculptStamps) ? p.sculptStamps.length : 0
    const zonesLen = Array.isArray(p.flattenZones) ? p.flattenZones.length : 0
    const pos = matched.position?.join(",") ?? ""
    const rot = matched.rotationDeg?.join(",") ?? ""
    const scl = matched.scale?.join(",") ?? ""
    return `${matched.id}|${String(p.terrainMode ?? "")}|${String(p.terrainSeed ?? 0)}|${stampsLen}|${zonesLen}|${String(p.heightmapUrl ?? "").length}|${String(p["terrain-json-path"] ?? "")}|${pos}|${rot}|${scl}`
  }, [activeBrushMode, effectiveScene.nodes, effectiveSelectedIds, selectedTwinTarget])

  const activeSurfaceBrushHoverRef = useRef(effectiveModelBrushHover)
  useLayoutEffect(() => {
    activeSurfaceBrushHoverRef.current = effectiveModelBrushHover
  })
  useEffect(() => {
    const hover = activeSurfaceBrushHoverRef.current
    if (
      !hover ||
      !activeBrushMode ||
      !activeSurfaceBrushParams ||
      !activeSurfaceBrushParamsKey ||
      hover.paramsKey === activeSurfaceBrushParamsKey
    ) {
      return
    }
    const projected = sampleNormalBiasedBrushGeometry(
      activeSurfaceBrushParams,
      hover.worldPos,
      hover.stroke,
    )
    setModelBrushHover({
      mode: activeBrushMode,
      worldPos: hover.worldPos,
      stroke: hover.stroke,
      paramsKey: activeSurfaceBrushParamsKey,
      ...projected,
    })
  }, [activeBrushMode, activeSurfaceBrushParams, activeSurfaceBrushParamsKey])

  const shouldIncludeTerrainHolesForBrush = (modifiers?: {
    ctrlKey?: boolean
    shiftKey?: boolean
  }): boolean => {
    if (activeBrushMode !== "terrainSculpt") return false
    const tid =
      selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
        ? selectedTwinTarget.id
        : effectiveSelectedIds[0]
    if (!tid) return false
    const matched = (effectiveScene.nodes ?? []).find(
      (n) => n.id === tid || n.props?.sourceLayerId === tid,
    )
    if (!matched || matched.kind !== "terrain") return false
    const action = resolveEffectiveTerrainSculptAction(
      resolveTerrainSculptMode(matched.props),
      modifiers ?? brushModifiers,
    )
    return action === "holeCarve" || action === "holeRestore"
  }

  const projectClientTo3dBrushSurface = (
    clientX: number,
    clientY: number,
    includeHoles = false,
  ): Vector | null => {
    const rect = stageRef.current?.getBoundingClientRect()
    const { x, y } = localCoords(clientX, clientY)
    const surfaceHit = hostRef.current?.pick3dTerrainPoint(x, y, includeHoles)
    if (surfaceHit) {
      return [
        Number(surfaceHit[0].toFixed(2)),
        Number(surfaceHit[1].toFixed(2)),
        Number(surfaceHit[2].toFixed(2)),
      ]
    }
    if (!includeHoles) {
      // If a ray passed through a carved hole with no solid terrain behind it, stay on the
      // terrain's 3D opening height rather than teleporting 100m+ behind the mountain to y = 0.
      const holeOpeningHit = hostRef.current?.pick3dTerrainPoint(x, y, true)
      if (holeOpeningHit) {
        return [
          Number(holeOpeningHit[0].toFixed(2)),
          Number(holeOpeningHit[1].toFixed(2)),
          Number(holeOpeningHit[2].toFixed(2)),
        ]
      }
    }
    const mainCamId = scene.sceneSettings?.mainCameraId
    const activeCam =
      scene.cameras?.find((c) => c.id === mainCamId) ?? scene.cameras?.[0]
    const latestLivePose = resolveEngineCameraOverride(
      liveCameraPoseRef.current,
      currentBoardKey,
      sceneMainPose,
    )
    return tryResolve3dTerrainPlanePoint({
      localX: x,
      localY: y,
      width: rect?.width ?? size.width,
      height: rect?.height ?? size.height,
      cameraPose: latestLivePose ?? activeCam?.pose ?? scene.camera,
      fovDeg: activeCam?.fov,
    })
  }

  const terrainColliderRevAtHoverRef = useRef<number | null>(null)
  const refreshBrushHoverFromLastClientRef = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    refreshBrushHoverFromLastClientRef.current = () => {
      if (brushStrokeRef.current || activeBrushMode !== "terrainSculpt") return
      const lastClient = lastBrushClientPosRef.current
      if (!lastClient) return
      const includeHoles = shouldIncludeTerrainHolesForBrush()
      const worldPos = projectClientTo3dBrushSurface(
        lastClient.clientX,
        lastClient.clientY,
        includeHoles,
      )
      if (!worldPos) {
        setModelBrushHover(null)
        return
      }
      setModelBrushHover(buildConformedSurfaceBrushHover(activeBrushMode, worldPos, []))
    }
  })

  useEffect(() => {
    if (!activeTerrainGeometryKey || activeBrushMode !== "terrainSculpt") return
    let rafId = 0
    let timerId = 0
    let frameCount = 0
    let settled = false
    const baselineRev =
      terrainColliderRevAtHoverRef.current ??
      hostRef.current?.getTerrainColliderRevision() ??
      null
    const syncWhenColliderUpdates = () => {
      const currentRev = hostRef.current?.getTerrainColliderRevision() ?? null
      if (baselineRev !== null && currentRev !== null && currentRev !== baselineRev) {
        settled = true
        refreshBrushHoverFromLastClientRef.current()
        return
      }
      frameCount += 1
      if (currentRev === null && frameCount === 2) {
        refreshBrushHoverFromLastClientRef.current()
      }
      if (!settled && frameCount < 30) {
        rafId = window.requestAnimationFrame(syncWhenColliderUpdates)
      }
    }
    rafId = window.requestAnimationFrame(syncWhenColliderUpdates)
    timerId = window.setTimeout(() => {
      if (!settled) {
        refreshBrushHoverFromLastClientRef.current()
      }
    }, 220)
    return () => {
      window.cancelAnimationFrame(rafId)
      window.clearTimeout(timerId)
    }
  }, [activeBrushMode, activeTerrainGeometryKey])

  function handleCanvasMouseDown(event: {
    button: number
    currentTarget: EventTarget | null
    preventDefault: () => void
  }) {
    if (disabled) return
    if (!shouldPreventViewportNativeMouseDown(event.button, board, previewActive)) {
      return
    }
    blurActiveElementOutsideCanvas(event.currentTarget)
    clearDocumentTextSelection()
    event.preventDefault()
  }

  function handleCanvasDragStart(event: { preventDefault: () => void }) {
    event.preventDefault()
  }

  function handlePointerDown(event: PointerEvent<HTMLElement>) {
    setActiveGuideEditor(null)
    if (disabled) return
    clearDocumentTextSelection()
    if (previewActive) {
      const pt = localCoords(event.clientX, event.clientY)
      pointerButtonsRef.current = event.buttons
      if (shouldCaptureViewportPointer(event.button, board)) {
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }
      hostRef.current?.pointerDown(pt.x, pt.y, event.button, event.shiftKey, event.ctrlKey || event.metaKey, false)
      return
    }
    if (!board && isTwinEditMode && stationPipe?.picking && event.button === 0 &&
      !spacePressed && !event.altKey) {
      // The drawing tool owns this click. Avoid picking the object behind the work plane.
      event.preventDefault()
      if (event.detail < 2) {
        stationPipe.onPoint(Number.isFinite(stationPipe.planeY)
          ? projectClientToSurfaceAuthoringPlane(event.clientX, event.clientY, stationPipe.planeY) : null)
      }
      return
    }
    if (!board && isTwinEditMode && particleAuthoring && event.button === 0 && !previewActive && !disabled) {
      const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
      onParticlePointPick?.(worldPos)
      return
    }
    if (
      !board &&
      spatialMeasureMode !== "none" &&
      event.button === 0 &&
      !spacePressed &&
      !event.altKey
    ) {
      if (
        event.detail >= 2 &&
        (spatialMeasureMode === "distance" || spatialMeasureMode === "area")
      ) {
        setSpatialMeasureFinished(true)
        return
      }
      const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
      if (spatialMeasureMode === "coordinate") {
        setSpatialMeasurePoints((prev) => [...prev, worldPos])
      } else if (spatialMeasureFinished) {
        setSpatialMeasurePoints([worldPos])
        setSpatialMeasureFinished(false)
      } else {
        setSpatialMeasurePoints((prev) => [...prev, worldPos])
      }
      return
    }
    if (!board && isTwinEditMode && pathAuthoring && event.button === 0) {
      const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
      onPathPointPick?.(worldPos)
      return
    }
    if (
      !board &&
      isTwinEditMode &&
      !previewActive &&
      !disabled &&
      plottingAuthoring &&
      event.button === 0 &&
      !spacePressed &&
      !event.altKey
    ) {
      if (
        event.detail >= 2 &&
        plottingAuthoring.completionMode === "double-click" &&
        plottingAuthoring.draftPoints.length >= plottingAuthoring.minPoints
      ) {
        onCommitPlottingAuthoring?.()
        return
      }
      const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
      onPlottingPointPick?.(worldPos)
      return
    }
    if (
      !board &&
      isTwinEditMode &&
      !previewActive &&
      !disabled &&
      surfaceAuthoring &&
      event.button === 0 &&
      !spacePressed &&
      !event.altKey
    ) {
      const { x: localX, y: localY } = localCoords(event.clientX, event.clientY)
      const stageW = size.width || stageRef.current?.clientWidth || 800
      const stageH = size.height || stageRef.current?.clientHeight || 600
      const projectedDraft = surfaceAuthoring.draftPoints.map((pt, idx) => {
        const proj = project3dWorldToViewport({
          worldPos: [
            pt[0] + surfaceAuthoring.offset[0],
            surfaceAuthoring.offset[1],
            pt[2] + surfaceAuthoring.offset[2],
          ],
          width: stageW,
          height: stageH,
          cameraPose: active3dCameraInfo.pose,
          fovDeg: active3dCameraInfo.fovDeg,
        })
        return proj ? { x: proj.x, y: proj.y, idx } : null
      })

      const isRibbonScaling =
        isRibbonAuthoringKind(surfaceAuthoring.waterKind) &&
        surfaceAuthoring.riverToolMode === "scaling" &&
        surfaceAuthoring.draftPoints.length > 0

      // 1. Check hit on an existing control vertex handle (12px screen radius) for drag or width scale.
      let hitVertexIdx = -1
      let hitVertexDist = 12
      for (const proj of projectedDraft) {
        if (!proj) continue
        const d = Math.hypot(proj.x - localX, proj.y - localY)
        if (d <= hitVertexDist) {
          hitVertexDist = d
          hitVertexIdx = proj.idx
        }
      }

      if (hitVertexIdx >= 0) {
        if (isRibbonScaling) {
          const curWidth =
            surfaceAuthoring.draftWidths?.[hitVertexIdx] ??
            defaultRibbonWidthForKind(surfaceAuthoring.waterKind)
          riverScaleDragRef.current = {
            pointIndex: hitVertexIdx,
            startX: event.clientX,
            startWidth: curWidth,
          }
          onUpdateSurfaceAuthoring?.({
            ...surfaceAuthoring,
            selectedPointIndex: hitVertexIdx,
          })
        } else {
          surfacePointDragRef.current = {
            pointIndex: hitVertexIdx,
            pointerId: event.pointerId,
          }
          onUpdateSurfaceAuthoring?.({
            ...surfaceAuthoring,
            selectedPointIndex: hitVertexIdx,
          })
        }
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId)
        } catch {
          /* ignore synthetic pointer capture errors */
        }
        return
      }

      // 2. Check hit on an edge midpoint '+' handle (10px screen radius) to insert & drag a vertex.
      const isSegmentPairsMode =
        surfaceAuthoring.waterKind === "parametricLine" &&
        surfaceAuthoring.parametricLineKind === "segments"
      if (!isRibbonScaling && !isSegmentPairsMode && surfaceAuthoring.draftPoints.length >= 2) {
        const nPts = surfaceAuthoring.draftPoints.length
        const isClosed = !isOpenPathAuthoringKind(surfaceAuthoring.waterKind) && nPts >= 3
        const edgeCount = isClosed ? nPts : nPts - 1
        let hitEdgeAfter = -1
        let hitEdgeDist = 10
        for (let i = 0; i < edgeCount; i += 1) {
          const a = projectedDraft[i]
          const b = projectedDraft[(i + 1) % nPts]
          if (!a || !b) continue
          const mx = (a.x + b.x) * 0.5
          const my = (a.y + b.y) * 0.5
          const d = Math.hypot(mx - localX, my - localY)
          if (d <= hitEdgeDist) {
            hitEdgeDist = d
            hitEdgeAfter = i
          }
        }
        if (hitEdgeAfter >= 0) {
          const worldPos = projectClientToSurfaceAuthoringPlane(
            event.clientX,
            event.clientY,
            surfaceAuthoring.offset[1],
          )
          if (worldPos) {
            const inserted = insertSurfaceAuthoringPoint(surfaceAuthoring, hitEdgeAfter, worldPos)
            surfacePointDragRef.current = {
              pointIndex: hitEdgeAfter + 1,
              pointerId: event.pointerId,
            }
            onUpdateSurfaceAuthoring?.(inserted)
            try {
              event.currentTarget.setPointerCapture?.(event.pointerId)
            } catch {
              /* ignore synthetic pointer capture errors */
            }
            return
          }
        }
      }

      // 3. In ribbon scaling mode, clicking anywhere near a control point drags that point's width.
      if (isRibbonScaling) {
        const worldPos = projectClientToSurfaceAuthoringPlane(
          event.clientX,
          event.clientY,
          surfaceAuthoring.offset[1],
        )
        if (!worldPos) return
        let nearestIdx = 0
        let bestDist = Number.POSITIVE_INFINITY
        for (let i = 0; i < surfaceAuthoring.draftPoints.length; i += 1) {
          const p = surfaceAuthoring.draftPoints[i]!
          const d = Math.hypot(
            p[0] + surfaceAuthoring.offset[0] - worldPos[0],
            p[2] + surfaceAuthoring.offset[2] - worldPos[2],
          )
          if (d < bestDist) {
            bestDist = d
            nearestIdx = i
          }
        }
        const curWidth =
          surfaceAuthoring.draftWidths?.[nearestIdx] ??
          defaultRibbonWidthForKind(surfaceAuthoring.waterKind)
        riverScaleDragRef.current = {
          pointIndex: nearestIdx,
          startX: event.clientX,
          startWidth: curWidth,
        }
        onUpdateSurfaceAuthoring?.({
          ...surfaceAuthoring,
          selectedPointIndex: nearestIdx,
        })
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId)
        } catch {
          /* ignore synthetic pointer capture errors */
        }
        return
      }

      // 4. Defer point placement to pointerup so left-drag >4px smoothly orbits the 3D camera!
      surfaceClickRef.current = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        localX,
        localY,
        orbited: false,
      }
      pointerButtonsRef.current = event.buttons
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId)
      } catch {
        /* ignore synthetic pointer capture errors */
      }
      return
    }
    if (
      !board &&
      isTwinEditMode &&
      !previewActive &&
      !disabled &&
      terrainPickingActive &&
      event.button === 0 &&
      !spacePressed &&
      !event.altKey
    ) {
      const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
      onTerrainVertexPick?.(worldPos)
      return
    }
    if (
      !board &&
      isTwinEditMode &&
      !previewActive &&
      !disabled &&
      modelGroundPickActive &&
      event.button === 0 &&
      !spacePressed &&
      !event.altKey
    ) {
      // Shanhaibi 1:1 placement UX: distinguish stationary click (<= 4px -> place model/point)
      // from left-drag (> 4px -> smoothly orbit camera without spawning a stray model).
      const { x: pickX, y: pickY } = localCoords(event.clientX, event.clientY)
      modelGroundPickRef.current = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        localX: pickX,
        localY: pickY,
        orbited: false,
      }
      pointerButtonsRef.current = event.buttons
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId)
      } catch {
        /* ignore synthetic pointer capture errors */
      }
      return
    }
    if (
      shouldInterceptTwinBrushPointer({
        board,
        isTwinEditMode,
        previewActive,
        disabled,
        activeBrushMode,
        button: event.button,
        spacePressed,
        altKey: event.altKey,
      })
    ) {
      lastBrushClientPosRef.current = { clientX: event.clientX, clientY: event.clientY }
      const includeHoles = shouldIncludeTerrainHolesForBrush({
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
      })
      const worldPos = projectClientTo3dBrushSurface(event.clientX, event.clientY, includeHoles)
      setBrushModifiers((prev) =>
        prev.ctrlKey === event.ctrlKey && prev.shiftKey === event.shiftKey
          ? prev
          : { ctrlKey: event.ctrlKey, shiftKey: event.shiftKey },
      )
      if (!worldPos) {
        setModelBrushHover(null)
        return
      }
      brushStrokeRef.current = {
        start: worldPos,
        points: [worldPos],
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
      }
      if (activeBrushMode) {
        setModelBrushHover(buildConformedSurfaceBrushHover(activeBrushMode, worldPos, [worldPos]))
      }
      pointerButtonsRef.current = event.buttons
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId)
      } catch {
        /* ignore synthetic pointer capture errors */
      }
      return
    }
    const { x, y } = localCoords(event.clientX, event.clientY)
    if (board && !previewActive && !spacePressed) {
      const vp = hostRef.current?.getLatestViewport() ?? viewportMetrics
      const hitWhaleId = isPointOverInteractiveWhaleTwin({
        cuboids: scene.cuboids,
        backboardLayers: resolvedBackboardLayers,
        selectedIds: effectiveSelectedIds,
        localX: x,
        localY: y,
        widthPx,
        heightPx,
        viewportMetrics: vp,
      })
      if (hitWhaleId) {
        lastInteractedWhaleIdRef.current = hitWhaleId
      }
    }
    if (
      !board &&
      isTwinEditMode &&
      !previewActive &&
      !disabled &&
      activeMaterialPaint &&
      event.button === 0 &&
      !spacePressed &&
      !event.altKey
    ) {
      paintClickRef.current = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        localX: x,
        localY: y,
        orbited: false,
      }
      pointerButtonsRef.current = event.buttons
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId)
      } catch {
        /* ignore synthetic pointer capture errors */
      }
      return
    }
    pointerButtonsRef.current = event.buttons
    if (event.button === 2) {
      rightDownPosRef.current = { x: event.clientX, y: event.clientY }
      rightMovedRef.current = false
    } else {
      rightDownPosRef.current = null
      rightMovedRef.current = false
    }
    if (board ? spacePressed && event.button === 0 : event.button === 1 || spacePressed) {
      setPanning(true)
    }
    if (spacePressed) {
      setHoveringWhaleDragBar(false)
    }
    if (shouldCaptureViewportPointer(event.button, board)) {
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId)
      } catch {
        /* ignore synthetic pointer capture errors */
      }
    }
    if (!board && isTwinEditMode && !activeBrushMode && event.button === 0 && event.altKey) {
      const targetLayer =
        primarySelectedLayer ??
        (effectiveSelectedIds[0]
          ? scene.cuboids.find((l) => l.id === effectiveSelectedIds[0])
          : undefined)
      if (targetLayer) {
        altDragRef.current = {
          id: targetLayer.id,
          altHeld: true,
          startCenter: [...targetLayer.center],
          startSize: [...targetLayer.size],
          startRotation: targetLayer.rotation,
        }
        pendingAltPressRef.current = false
      } else {
        altDragRef.current = null
        pendingAltPressRef.current = true
      }
    } else {
      altDragRef.current = null
      pendingAltPressRef.current = false
    }
    if (!board && isTwinEditMode && event.button === 0 && !spacePressed) {
      const nowMs = currentAddTimestampMs()
      if (effectiveSelectedIds.length > 0) {
        prevPointerDown3dSelRef.current = { had: true, atMs: nowMs }
      } else if (nowMs - prevPointerDown3dSelRef.current.atMs > 650) {
        prevPointerDown3dSelRef.current = { had: false, atMs: 0 }
      }
    }
    if (!board && isTwinEditMode && event.button === 0 && event.altKey) {
      // Ensure WASM surface knows Alt is held even if Alt was pressed while a toolbar input had focus.
      hostRef.current?.keyDown(
        "AltLeft",
        event.ctrlKey || event.metaKey,
        event.shiftKey,
        true,
      )
    }
    if (board && !previewActive && !editingMap2dId && !spacePressed && event.button === 2) {
      const vp = hostRef.current?.getLatestViewport() ?? viewportMetrics
      const stageWidth = size.width || stageRef.current?.clientWidth || 0
      const stageHeight = size.height || stageRef.current?.clientHeight || 0
      const contextHitId = hitTestCanvasContextLayer({
        layers: scene.cuboids,
        selectedIds: effectiveSelectedIds,
        hoveredLayerId: lastHoveredWhaleIdRef.current,
        localX: x,
        localY: y,
        widthPx,
        heightPx,
        viewportMetrics: vp,
        stageWidth,
        stageHeight,
        isWhaleTwin: isWhaleTwinLayer,
      })
      if (contextHitId) {
        // Let `onContextMenuCapture` own 2D right-click selection synchronously so `surface.rs`
        // (which skips locked layers in `hit_test_editor_2d_layers`) cannot emit a stale empty
        // `SelectionChanged([])` that wipes out selection of a locked layer or multi-selection.
        return
      }
    }
    hostRef.current?.pointerDown(
      x,
      y,
      event.button,
      event.shiftKey,
      event.ctrlKey || event.metaKey,
      spacePressed
    )
  }

  function handlePointerMove(event: PointerEvent<HTMLElement>) {
    if (disabled) return
    if (riverScaleDragRef.current && surfaceAuthoring) {
      const drag = riverScaleDragRef.current
      const deltaPx = event.clientX - drag.startX
      const nextWidth = Math.max(0.5, Math.min(200, drag.startWidth + deltaPx * 0.15))
      onUpdateSurfaceAuthoring?.(
        adjustRiverAuthoringWidth(surfaceAuthoring, drag.pointIndex, nextWidth),
      )
      return
    }
    if (surfacePointDragRef.current && surfaceAuthoring) {
      const drag = surfacePointDragRef.current
      const worldPos = projectClientToSurfaceAuthoringPlane(
        event.clientX,
        event.clientY,
        surfaceAuthoring.offset[1],
      )
      if (worldPos) {
        onUpdateSurfaceAuthoring?.(
          moveSurfaceAuthoringPoint(surfaceAuthoring, drag.pointIndex, worldPos),
        )
        setSurfaceAuthoringHoverPos(worldPos)
      }
      return
    }
    if (surfaceClickRef.current) {
      const sClick = surfaceClickRef.current
      const { x, y } = localCoords(event.clientX, event.clientY)
      if (!sClick.orbited && Math.hypot(event.clientX - sClick.clientX, event.clientY - sClick.clientY) > 4) {
        sClick.orbited = true
        hostRef.current?.pointerDown(
          sClick.localX,
          sClick.localY,
          0,
          event.shiftKey,
          event.ctrlKey || event.metaKey,
          false,
        )
      }
      if (sClick.orbited) {
        cancelEditorViewportDelayTimers({
          scopeKey: currentBoardKey,
          actionFilter: "camera-preset-flyto",
        })
        hostRef.current?.pointerMove(x, y, event.shiftKey, spacePressed)
      }
      return
    }
    if (!board && isTwinEditMode && !previewActive && surfaceAuthoring && event.buttons === 0) {
      const hoverWorld = projectClientToSurfaceAuthoringPlane(
        event.clientX,
        event.clientY,
        surfaceAuthoring.offset[1],
      )
      setSurfaceAuthoringHoverPos(hoverWorld)
    } else if (surfaceAuthoringHoverPos !== null && !surfaceAuthoring) {
      setSurfaceAuthoringHoverPos(null)
    }
    if (brushStrokeRef.current) {
      lastBrushClientPosRef.current = { clientX: event.clientX, clientY: event.clientY }
      const includeHoles = shouldIncludeTerrainHolesForBrush({
        ctrlKey: brushStrokeRef.current.ctrlKey,
        shiftKey: brushStrokeRef.current.shiftKey,
      })
      const worldPos = projectClientTo3dBrushSurface(event.clientX, event.clientY, includeHoles)
      if (!worldPos) return
      const pts = brushStrokeRef.current.points
      const last = pts[pts.length - 1]
      if (!last || Math.hypot(worldPos[0] - last[0], worldPos[2] - last[2]) >= 0.4) {
        pts.push(worldPos)
      }
      if (activeBrushMode) {
        setModelBrushHover(buildConformedSurfaceBrushHover(activeBrushMode, worldPos, [...pts]))
      }
      return
    }
    if (
      typeof document !== "undefined" &&
      internalCanvasRef.current !== null &&
      document.pointerLockElement === internalCanvasRef.current
    ) {
      if (event.movementX !== 0 || event.movementY !== 0) {
        hostRef.current?.pointerMoveDelta(event.movementX, event.movementY)
      }
      return
    }
    if (previewActive) {
      if (event.buttons !== 0) {
        cancelEditorViewportDelayTimers({
          scopeKey: currentBoardKey,
          actionFilter: "camera-preset-flyto",
        })
      }
      const pt = localCoords(event.clientX, event.clientY)
      hostRef.current?.pointerMove(pt.x, pt.y, event.shiftKey, false)
      return
    }
    const { x, y } = localCoords(event.clientX, event.clientY)
    if (draggingPlottingHandleRef.current) {
      const activeHandle = draggingPlottingHandleRef.current
      const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
      onPlottingControlHandleDrag?.(activeHandle.nodeId, activeHandle.handleIndex, worldPos, false)
      return
    }
    if (!board && isTwinEditMode && plottingAuthoring && !previewActive && !disabled) {
      const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
      setPlottingHoverState({
        targetNodeId: plottingAuthoring.targetNodeId,
        localX: x,
        localY: y,
        worldPos,
      })
      if (event.buttons === 0) {
        const prev = lastPreviewWorldRef.current
        if (
          !prev ||
          Math.hypot(worldPos[0] - prev[0], worldPos[2] - prev[2]) >= 0.04
        ) {
          lastPreviewWorldRef.current = worldPos
          onPlottingHoverPreview?.(worldPos)
        }
      }
    }
    if (!board && isTwinEditMode && !previewActive && !disabled) {
      if (activeBrushMode) {
        lastBrushClientPosRef.current = { clientX: event.clientX, clientY: event.clientY }
        const includeHoles = shouldIncludeTerrainHolesForBrush({
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
        })
        const worldPos = projectClientTo3dBrushSurface(event.clientX, event.clientY, includeHoles)
        setBrushModifiers((prev) =>
          prev.ctrlKey === event.ctrlKey && prev.shiftKey === event.shiftKey
            ? prev
            : { ctrlKey: event.ctrlKey, shiftKey: event.shiftKey },
        )
        setModelBrushHover(
          worldPos ? buildConformedSurfaceBrushHover(activeBrushMode, worldPos, []) : null,
        )
        setModelPlaceHover((prev) => (prev === null ? prev : null))
      } else if (activeModelPathId) {
        const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
        setModelPathHoverWorld(worldPos)
        setModelPlaceHover((prev) => (prev === null ? prev : null))
      } else if (modelGroundPickActive && modelViewportToolMode === "library-add") {
        const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
        setModelPlaceHover({ localX: x, localY: y, worldPos })
        setFxAuthoringHover((prev) => (prev === null ? prev : null))
      } else if (particleAuthoring || pathAuthoring) {
        const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
        setFxAuthoringHover({ localX: x, localY: y, worldPos })
        setModelPlaceHover((prev) => (prev === null ? prev : null))
      } else {
        setModelPlaceHover((prev) => (prev === null ? prev : null))
        setFxAuthoringHover((prev) => (prev === null ? prev : null))
      }
    }
    if (modelGroundPickRef.current) {
      const mClick = modelGroundPickRef.current
      if (
        !mClick.orbited &&
        Math.hypot(event.clientX - mClick.clientX, event.clientY - mClick.clientY) > 4
      ) {
        mClick.orbited = true
        hostRef.current?.pointerDown(
          mClick.localX,
          mClick.localY,
          0,
          event.shiftKey,
          event.ctrlKey || event.metaKey,
          false,
        )
      }
      if (mClick.orbited) {
        cancelEditorViewportDelayTimers({
          scopeKey: currentBoardKey,
          actionFilter: "camera-preset-flyto",
        })
        hostRef.current?.pointerMove(x, y, event.shiftKey, spacePressed)
      }
      return
    }
    if (paintClickRef.current) {
      const pClick = paintClickRef.current
      if (
        !pClick.orbited &&
        Math.hypot(event.clientX - pClick.clientX, event.clientY - pClick.clientY) > 4
      ) {
        pClick.orbited = true
        hostRef.current?.pointerDown(
          pClick.localX,
          pClick.localY,
          0,
          event.shiftKey,
          event.ctrlKey || event.metaKey,
          false,
        )
      }
      if (pClick.orbited) {
        cancelEditorViewportDelayTimers({
          scopeKey: currentBoardKey,
          actionFilter: "camera-preset-flyto",
        })
        hostRef.current?.pointerMove(x, y, event.shiftKey, spacePressed)
      }
      return
    }
    if (rightDownPosRef.current && (event.buttons & 2) !== 0) {
      if (
        Math.hypot(
          event.clientX - rightDownPosRef.current.x,
          event.clientY - rightDownPosRef.current.y
        ) > 4
      ) {
        rightMovedRef.current = true
      }
    }
    if (!board && isTwinEditMode && altDragRef.current && event.altKey) {
      altDragRef.current.altHeld = true
    }
    if (!board || spacePressed || panning) {
      setHoveringWhaleDragBar(false)
    } else if (!previewActive && !disabled && event.buttons === 0) {
      const vp = hostRef.current?.getLatestViewport() ?? viewportMetrics
      const stageWidth = size.width || stageRef.current?.clientWidth || 0
      const stageHeight = size.height || stageRef.current?.clientHeight || 0
      const hitBarId = isPointOnWhaleTwinDragBar({
        cuboids: scene.cuboids,
        selectedIds: effectiveSelectedIds,
        hoveredLayerId: lastHoveredWhaleIdRef.current,
        localX: x,
        localY: y,
        widthPx,
        heightPx,
        viewportMetrics: vp,
        stageWidth,
        stageHeight,
      })
      if (hitBarId) {
        lastHoveredWhaleIdRef.current = hitBarId
        setHoveringWhaleDragBar(true)
      } else {
        const hitLayerId = hitTestTopInteractiveBoardLayerId({
          cuboids: scene.cuboids,
          localX: x,
          localY: y,
          widthPx,
          heightPx,
          viewportMetrics: vp,
        })
        const hitLayer = hitLayerId
          ? scene.cuboids.find((l) => l.id === hitLayerId)
          : undefined
        lastHoveredWhaleIdRef.current =
          hitLayer && isWhaleTwinLayer(hitLayer) ? hitLayer.id : null
        setHoveringWhaleDragBar(false)
      }
    }
    if (event.buttons !== 0 && !board) {
      cancelEditorViewportDelayTimers({
        scopeKey: currentBoardKey,
        actionFilter: "camera-preset-flyto",
      })
    }
    hostRef.current?.pointerMove(x, y, event.shiftKey, spacePressed)
  }

  function finishPointer(event: PointerEvent<HTMLElement>, commit: boolean) {
    pointerButtonsRef.current = event.buttons
    setPanning(false)
    if (modelGroundPickRef.current) {
      const mClick = modelGroundPickRef.current
      modelGroundPickRef.current = null
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        /* ignore synthetic pointer release errors */
      }
      const { x, y } = localCoords(event.clientX, event.clientY)
      if (mClick.orbited) {
        hostRef.current?.pointerUp(x, y, commit && !disabled)
      } else if (commit && !disabled && modelGroundPickActive) {
        const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
        onModelGroundPick?.(worldPos)
      }
      return
    }
    if (paintClickRef.current) {
      const pClick = paintClickRef.current
      paintClickRef.current = null
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        /* ignore synthetic pointer release errors */
      }
      const { x, y } = localCoords(event.clientX, event.clientY)
      if (pClick.orbited) {
        hostRef.current?.pointerUp(x, y, commit && !disabled)
      } else if (commit && !disabled && activeMaterialPaint) {
        const hitId = hostRef.current?.pick3dNodeAt(x, y, true)
        if (hitId) {
          onPaintMaterialAtNode?.(hitId, activeMaterialPaint.materialId)
        }
      }
      return
    }
    if (
      !board &&
      isTwinEditMode &&
      activeMaterialPaint &&
      commit &&
      !disabled &&
      event.button === 2 &&
      !rightMovedRef.current
    ) {
      onExitMaterialPaint?.()
    }
    if (riverScaleDragRef.current) {
      riverScaleDragRef.current = null
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        /* ignore synthetic pointer release errors */
      }
      return
    }
    if (surfacePointDragRef.current) {
      surfacePointDragRef.current = null
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        /* ignore synthetic pointer release errors */
      }
      return
    }
    if (surfaceClickRef.current) {
      const sClick = surfaceClickRef.current
      surfaceClickRef.current = null
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        /* ignore synthetic pointer release errors */
      }
      const { x, y } = localCoords(event.clientX, event.clientY)
      if (sClick.orbited) {
        hostRef.current?.pointerUp(x, y, commit && !disabled)
      } else if (commit && !disabled && surfaceAuthoring) {
        const worldPos = projectClientToSurfaceAuthoringPlane(
          event.clientX,
          event.clientY,
          surfaceAuthoring.offset[1],
        )
        if (worldPos) {
          const nowMs = event.timeStamp
          const lastPt = surfaceAuthoring.draftPoints[surfaceAuthoring.draftPoints.length - 1]
          const isDblClickDup =
            lastPt !== undefined &&
            nowMs - lastSurfacePickAtRef.current < 350 &&
            Math.hypot(
              lastPt[0] + surfaceAuthoring.offset[0] - worldPos[0],
              lastPt[2] + surfaceAuthoring.offset[2] - worldPos[2],
            ) < 0.15
          if (!isDblClickDup) {
            lastSurfacePickAtRef.current = nowMs
            onSurfacePointPick?.(worldPos)
          }
        }
      }
      return
    }
    if (brushStrokeRef.current) {
      const stroke = brushStrokeRef.current
      brushStrokeRef.current = null
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        /* ignore synthetic pointer release errors */
      }
      if (commit && !disabled) {
        const host = hostRef.current
        const sampleGroundY = host
          ? (wx: number, wz: number): number | undefined => {
              const out = host.sample3dTerrainHeights(new Float32Array([wx, wz]), false)
              const h = out?.[0]
              return h !== undefined && Number.isFinite(h) ? h : undefined
            }
          : undefined
        onTwinBrushPaintAt?.(stroke.start, stroke.points, {
          ctrlKey: stroke.ctrlKey,
          shiftKey: stroke.shiftKey,
          sampleGroundY,
        })
      }
      if (activeBrushMode) {
        setModelBrushHover((prev) =>
          prev ? buildConformedSurfaceBrushHover(activeBrushMode, prev.worldPos, []) : null,
        )
      }
      return
    }
    if (draggingPlottingHandleRef.current) {
      const activeHandle = draggingPlottingHandleRef.current
      draggingPlottingHandleRef.current = null
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        /* ignore synthetic pointer release errors */
      }
      if (commit && !disabled) {
        const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
        onPlottingControlHandleDrag?.(activeHandle.nodeId, activeHandle.handleIndex, worldPos, true)
      }
      return
    }
    let suppressHostCommit = false
    if (
      !board &&
      isTwinEditMode &&
      plottingAuthoring &&
      commit &&
      !disabled &&
      event.button === 2 &&
      !rightMovedRef.current
    ) {
      if (
        plottingAuthoring.placementKind !== "point" &&
        plottingAuthoring.draftPoints.length >= plottingAuthoring.minPoints
      ) {
        onCommitPlottingAuthoring?.()
      } else {
        onUpdatePlottingAuthoring?.(null)
      }
      suppressHostCommit = true
    }
    if (
      !board &&
      isTwinEditMode &&
      surfaceAuthoring &&
      commit &&
      !disabled &&
      event.button === 2 &&
      !rightMovedRef.current &&
      surfaceAuthoring.draftPoints.length > 0
    ) {
      onUpdateSurfaceAuthoring?.(popSurfaceAuthoringPoint(surfaceAuthoring))
      suppressHostCommit = true
    }
    if (
      !board &&
      isTwinEditMode &&
      particleAuthoring &&
      commit &&
      !disabled &&
      event.button === 2 &&
      !rightMovedRef.current
    ) {
      onUpdateParticleAuthoring?.(null)
    }
    if (
      !board &&
      isTwinEditMode &&
      pathAuthoring &&
      commit &&
      !disabled &&
      event.button === 2 &&
      !rightMovedRef.current
    ) {
      if (onCommitPathAuthoring) {
        onCommitPathAuthoring()
      } else {
        onUpdatePathAuthoring?.(null)
      }
    }
    if (
      !board &&
      isTwinEditMode &&
      modelGroundPickActive &&
      commit &&
      !disabled &&
      event.button === 2 &&
      !rightMovedRef.current &&
      spatialMeasureMode === "none" &&
      !activeBrushMode &&
      !terrainPickingActive &&
      !activeMaterialPaint &&
      !plottingAuthoring &&
      !surfaceAuthoring &&
      !pathAuthoring &&
      !particleAuthoring
    ) {
      onCancelModelGroundPick?.()
      suppressHostCommit = true
    }
    if (!commit) {
      altDragRef.current = null
      pendingAltPressRef.current = false
    }
    const { x, y } = localCoords(event.clientX, event.clientY)
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      /* ignore synthetic pointer release errors */
    }
    if (
      !board &&
      isTwinEditMode &&
      commit &&
      event.button === 0 &&
      prevPointerDown3dSelRef.current.had &&
      effectiveSelectedIds.length > 0
    ) {
      prevPointerDown3dSelRef.current.atMs = currentAddTimestampMs()
    }
    hostRef.current?.pointerUp(x, y, commit && !disabled && !suppressHostCommit)
  }

  function handleCanvasDoubleClick(event: {
    target?: EventTarget | null
    currentTarget: HTMLElement
    clientX: number
    clientY: number
  }) {
    if (disabled || previewActive || (isTwinEditMode && stationPipe?.picking)) return
    if (
      event.target instanceof Element &&
      event.target.closest(
        'button, [role="toolbar"], [role="dialog"], [data-slot="dialog-content"], [data-gizmo-control], [data-render-control], .twin-popup, [data-popup-panel], [data-material-paint-bar]',
      )
    ) {
      return
    }
    if (board && onEnterTwin3D) {
      const rect = event.currentTarget.getBoundingClientRect()
      const vx = event.clientX - rect.left
      const vy = event.clientY - rect.top
      const vp = hostRef.current?.getLatestViewport() ?? viewportMetrics
      const boardX = (vx - vp.originX) / Math.max(1e-5, vp.scaleX)
      const boardY = (vy - vp.originY) / Math.max(1e-5, vp.scaleY)
      const activeLayer = resolveBoardDoubleClickWhaleLayer({
        cuboids: scene.cuboids,
        boardX,
        boardY,
        widthPx,
        heightPx,
        primarySelectedLayer,
        selectedIds: callbacksRef.current.selectedIds,
      })
      if (activeLayer) {
        onEnterTwin3D(activeLayer.id)
        return
      }
    }
    if (board && editingMap2dId) {
      const rect = event.currentTarget.getBoundingClientRect()
      const vx = event.clientX - rect.left
      const vy = event.clientY - rect.top
      const vp = hostRef.current?.getLatestViewport() ?? viewportMetrics
      const boardX = (vx - vp.originX) / Math.max(1e-5, vp.scaleX)
      const boardY = (vy - vp.originY) / Math.max(1e-5, vp.scaleY)
      const editLayer = scene.cuboids.find((layer) => layer.id === editingMap2dId)
      let insideEditLayer = false
      if (editLayer) {
        const lx = editLayer.center[0] * boardPixelsPerUnit + widthPx * 0.5
        const ly = editLayer.center[2] * boardPixelsPerUnit + heightPx * 0.5
        const hw = Math.abs(editLayer.size[0]) * 0.5 * boardPixelsPerUnit
        const hh = Math.abs(editLayer.size[2]) * 0.5 * boardPixelsPerUnit
        insideEditLayer =
          boardX >= lx - hw && boardX <= lx + hw && boardY >= ly - hh && boardY <= ly + hh
      }
      if (!insideEditLayer) {
        onExitMap2dEdit?.()
      }
      // Inside the editing map, leave double-click to WASM province drill-down instead of re-entering edit mode.
      return
    }
    if (board && onEnterMap2dEdit) {
      const rect = event.currentTarget.getBoundingClientRect()
      const vx = event.clientX - rect.left
      const vy = event.clientY - rect.top
      const vp = hostRef.current?.getLatestViewport() ?? viewportMetrics
      const boardX = (vx - vp.originX) / Math.max(1e-5, vp.scaleX)
      const boardY = (vy - vp.originY) / Math.max(1e-5, vp.scaleY)
      const hitMap = [...scene.cuboids].reverse().find((layer) => {
        if (
          layer.category !== "map" ||
          !isWhaleMap2dTilePreset(layer.presetId) ||
          layer.hidden ||
          layer.locked
        ) {
          return false
        }
        const lx = layer.center[0] * boardPixelsPerUnit + widthPx * 0.5
        const ly = layer.center[2] * boardPixelsPerUnit + heightPx * 0.5
        const hw = Math.abs(layer.size[0]) * 0.5 * boardPixelsPerUnit
        const hh = Math.abs(layer.size[2]) * 0.5 * boardPixelsPerUnit
        return boardX >= lx - hw && boardX <= lx + hw && boardY >= ly - hh && boardY <= ly + hh
      })
      if (hitMap) {
        onEnterMap2dEdit(hitMap.id)
        return
      }
    }
    if (!board && isTwinEditMode) {
      if (surfaceAuthoring && surfaceAuthoring.draftPoints.length >= surfaceAuthoring.minPoints) {
        onCommitSurfaceAuthoring?.()
        return
      }
      const { x, y } = localCoords(event.clientX, event.clientY)
      const hitId = hostRef.current?.pick3dNodeAt(x, y, true)
      const hasActiveAuthoringTool = Boolean(
        modelGroundPickActive ||
          activeMaterialPaint ||
          activeBrushMode ||
          terrainPickingActive ||
          plottingAuthoring ||
          surfaceAuthoring ||
          pathAuthoring ||
          particleAuthoring ||
          spatialMeasureMode !== "none",
      )
      const hadRecentSelection =
        effectiveSelectedIds.length > 0 ||
        (prevPointerDown3dSelRef.current.had &&
          currentAddTimestampMs() - prevPointerDown3dSelRef.current.atMs <= 650)
      prevPointerDown3dSelRef.current = { had: false, atMs: 0 }
      const action = classify3dDoubleClickAction({
        hitId,
        scene: effectiveScene,
        selectedIds: effectiveSelectedIds,
        hasActiveAuthoringTool,
        hadRecentSelection,
      })
      if (action.action === "focus") {
        liveCameraPoseRef.current = null
        setLiveCameraPoseState(null)
        if (action.needsSelect) {
          if (callbacksRef.current.onSelectIds) {
            callbacksRef.current.onSelectIds([action.targetId])
          } else {
            callbacksRef.current.onSelect(action.targetId)
          }
          hostRef.current?.focusMarkerView("", action.targetId, 0.35)
        } else {
          hostRef.current?.frameSelected()
        }
        return
      }
      if (action.action === "deselect") {
        if (callbacksRef.current.onSelectIds) {
          callbacksRef.current.onSelectIds([])
        } else {
          callbacksRef.current.onSelect(undefined)
        }
        return
      }
      if (action.action === "exit-3d" && onExitTwin3D) {
        onExitTwin3D()
      }
    }
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    if (previewActive || disabled) return
    if (!board && !isTwinEditMode) return
    const isMaterialDrag =
      !board &&
      isTwinEditMode &&
      event.dataTransfer.types.includes("application/x-dt-material-id")
    const isPreset = isViewportPresetDragTypes(event.dataTransfer, {
      board,
      isTwinEditMode,
      hasDropPresetHandler: Boolean(onDropPresetAt),
      hasActivePresetDrag: Boolean(draggingPresetPreview),
    })
    const isKit =
      board && Boolean(onDropKitAt) && event.dataTransfer.types.includes("application/x-dt-kit")
    const isFileDrag =
      !board &&
      isTwinEditMode &&
      Boolean(onDropModelFiles) &&
      event.dataTransfer.types.includes("Files") &&
      !isPreset &&
      !isKit &&
      !isMaterialDrag
    if (!isPreset && !isKit && !isMaterialDrag && !isFileDrag) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
    if (isFileDrag) {
      setFileDragOver(true)
      setDragPresetHover(null)
    } else if (!board && isTwinEditMode && isPreset && stageRef.current) {
      const latestCam = liveCameraPoseRef.current
      if (
        latestCam &&
        resolveEngineCameraOverride(latestCam, currentBoardKey, sceneMainPose) !== null
      ) {
        setLiveCameraPoseState((prev) => (prev === latestCam ? prev : latestCam))
      }
      const { x: localX, y: localY } = localCoords(event.clientX, event.clientY)
      const worldPos = projectClientTo3dGround(event.clientX, event.clientY)
      setDragPresetHover({ localX, localY, worldPos })
      setFileDragOver(false)
    }
  }

  function handleDragLeave(event: DragEvent<HTMLElement>) {
    const related = event.relatedTarget as Node | null
    if (related && event.currentTarget.contains(related)) return
    setDragPresetHover(null)
    setFileDragOver(false)
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    if (previewActive || disabled) return
    if (!board && !isTwinEditMode) return
    setDragPresetHover(null)
    setFileDragOver(false)
    const materialId =
      !board && isTwinEditMode ? event.dataTransfer.getData("application/x-dt-material-id") : ""
    const kitId = board && onDropKitAt ? event.dataTransfer.getData("application/x-dt-kit") : ""
    const presetId =
      !kitId && !materialId && onDropPresetAt
        ? event.dataTransfer.getData("application/x-dt-preset") ||
          (!board && isTwinEditMode && draggingPresetPreview
            ? event.dataTransfer.getData("text/plain")
            : "")
        : ""
    if (!kitId && !presetId && !materialId) {
      if (!board && isTwinEditMode && onDropModelFiles && event.dataTransfer.files.length > 0) {
        event.preventDefault()
        onDropModelFiles(Array.from(event.dataTransfer.files))
      }
      return
    }
    const stage = stageRef.current
    if (!stage) return
    event.preventDefault()

    const rect = stage.getBoundingClientRect()
    const localX = event.clientX - rect.left
    const localY = event.clientY - rect.top

    if (!board && isTwinEditMode) {
      const hitTargetId = hostRef.current?.pick3dNodeAt(localX, localY, true) ?? undefined
      if (materialId) {
        if (hitTargetId) {
          onPaintMaterialAtNode?.(hitTargetId, materialId)
        }
        return
      }
      // Use the live 3D camera pose (`projectClientTo3dGround`) so dropped models land
      // directly under the cursor even after orbiting/zooming the viewport.
      const center = projectClientTo3dGround(event.clientX, event.clientY)
      if (presetId && onDropPresetAt) {
        onDropPresetAt(presetId, center, hitTargetId)
      }
      return
    }

    const vp = hostRef.current?.getLatestViewport() ?? viewportMetrics
    const designW = Math.max(1, widthPx)
    const designH = Math.max(1, heightPx)
    const boardX = (localX - vp.originX) / Math.max(1e-4, vp.scaleX)
    const boardY = (localY - vp.originY) / Math.max(1e-4, vp.scaleY)

    const x = clamp(
      roundToBoardPixel((boardX / designW - 0.5) * boardWidth),
      -boardWidth / 2,
      boardWidth / 2
    )
    const z = clamp(
      roundToBoardPixel((boardY / designH - 0.5) * boardHeight),
      -boardHeight / 2,
      boardHeight / 2
    )
    const center: Vector = [x, 0, z]
    if (kitId && onDropKitAt) {
      onDropKitAt(kitId, center)
      return
    }
    if (presetId && onDropPresetAt) {
      onDropPresetAt(presetId, center)
    }
  }

  const resolvedContextLayerId = contextMenuSnapshot?.layerId ?? contextLayerId
  const contextLayerIndex = resolvedContextLayerId
    ? scene.cuboids.findIndex((layer) => layer.id === resolvedContextLayerId)
    : -1
  const contextLayer = contextLayerIndex >= 0 ? scene.cuboids[contextLayerIndex] : undefined

  const showRulers = board && rulers
  const primarySelectedLayer = effectiveSelectedIds[0]
    ? scene.cuboids.find((layer) => layer.id === effectiveSelectedIds[0])
    : undefined
  const capabilities = hostStatus.capabilities ?? probedCapabilities
  const light3dDecision = useMemo(() => {
    if (!capabilities) return null
    return evaluateLight3dPolicy(light3dSettings, capabilities, light3dUserChoice)
  }, [capabilities, light3dSettings, light3dUserChoice])
  const showLight3dPrompt = Boolean(
    !light3dPromptSuppressed &&
      has3dContent &&
      capabilities?.canRender3d &&
      light3dDecision?.promptRequired &&
      !light3dPromptDismissed,
  )
  const capabilityWarnings = useMemo(() => {
    const all = capabilities?.warnings ?? []
    if (!has3dContent) return []
    return all.filter((w) => w.severity === "warning")
  }, [capabilities?.warnings, has3dContent])
  const effectiveLight3dActive = Boolean(light3dDecision?.active || hostStatus.light3dActive)
  const hasPrepassLightConflict = useMemo(() => {
    const checkScene = (s?: Scene | null): boolean => {
      if (!s?.sceneSettings?.quality?.disablePrepass) return false
      const hasNodeLight = (s.nodes ?? []).some(
        (n) => (n.kind === "spotLight" || n.kind === "pointLight") && n.visible !== false,
      )
      const hasCuboidLight = (s.cuboids ?? []).some(
        (c) => (c.nodeKind === "spotLight" || c.nodeKind === "pointLight") && !c.hidden,
      )
      return hasNodeLight || hasCuboidLight
    }
    if (checkScene(effectiveScene)) return true
    return effectiveScene.cuboids.some((c) => checkScene(c.twinScene))
  }, [effectiveScene])
  const visibleFxDiagnostics = useMemo(() => {
    if (fxDiagnostics.length === 0) return []
    const activeNodeIds = new Set<string>()
    const activeNodesById = new Map<string, TwinSceneNode>()
    for (const n of effectiveScene.nodes ?? []) {
      activeNodeIds.add(n.id)
      activeNodesById.set(n.id, n)
    }
    for (const c of effectiveScene.cuboids) {
      activeNodeIds.add(c.id)
      for (const sn of c.twinScene?.nodes ?? []) {
        activeNodeIds.add(sn.id)
        activeNodesById.set(sn.id, sn)
      }
    }
    return fxDiagnostics.filter((d) => {
      if (d.nodeId && !activeNodeIds.has(d.nodeId)) return false
      if (d.code === FxDiagnosticCode.PathAnimInsufficientWaypoints) {
        if (pathAuthoring && pathAuthoring.kind === "node" && d.nodeId === pathAuthoring.id) {
          return false
        }
        const pathNode = d.nodeId ? activeNodesById.get(d.nodeId) : undefined
        if (pathNode?.kind === "pathAnimation") {
          const wps = Array.isArray(pathNode.props?.waypoints) ? pathNode.props.waypoints : []
          const isRealtime =
            pathNode.props?.pathDataKind === "realtimePos" ||
            pathNode.props?.movementTracksType === "realtime"
          if (wps.length >= (isRealtime ? 1 : 2)) {
            return false
          }
        }
      }
      return true
    })
  }, [effectiveScene, fxDiagnostics, pathAuthoring])
  const telemetryEval = useMemo(
    () => evaluateTelemetryThresholds(latestTelemetry, capabilities, scene, effectiveLight3dActive),
    [capabilities, effectiveLight3dActive, latestTelemetry, scene],
  )
  const perfBottlenecks = useMemo(
    () => diagnoseWhaleTwinPerformanceBottlenecks(scene, latestTelemetry),
    [latestTelemetry, scene],
  )
  const stageCursor = resolveViewportStageCursor({
    board,
    isTwinEditMode,
    previewActive,
    panning,
    spacePressed,
    hoveringWhaleDragBar,
    spatialMeasureMode,
    activeBrushMode,
    terrainPickingActive,
    modelGroundPickActive,
    activeMaterialPaint,
    plottingAuthoring,
    surfaceAuthoring,
    pathAuthoring,
    particleAuthoring,
  })

  return (
    <div
      ref={viewportRootRef}
      className={cn(
        "relative grid min-h-0 min-w-0 flex-1 overflow-hidden bg-background select-none",
        showRulers
          ? "grid-cols-[24px_minmax(0,1fr)] grid-rows-[25px_minmax(0,1fr)]"
          : "grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]"
      )}
    >
      {showRulers && (
        <>
          <button
            type="button"
            className="flex h-[25px] w-[24px] cursor-pointer items-center justify-center border-r border-b border-border bg-card text-[10px] text-muted-foreground select-none hover:text-foreground"
            title="居中画布"
            aria-label="居中画布"
            onClick={() => hostRef.current?.centerViewport()}
            onDoubleClick={onToggleRulers}
          >
            px
          </button>
          <AxisRuler
            axis="x"
            length={size.width}
            origin={viewportMetrics.originX}
            scale={viewportMetrics.scaleX}
            canCreateGuide={board && !disabled && !previewActive && guidesVisible && !guidesLocked}
            onStartCreateGuide={(event) => startGuideDrag("horizontal", null, event)}
          />
          <AxisRuler
            axis="y"
            length={size.height}
            origin={viewportMetrics.originY}
            scale={viewportMetrics.scaleY}
            canCreateGuide={board && !disabled && !previewActive && guidesVisible && !guidesLocked}
            onStartCreateGuide={(event) => startGuideDrag("vertical", null, event)}
          />
        </>
      )}

      <ContextMenu
        onOpenChange={(open) => {
          if (!open) {
            setContextMenuSnapshot(null)
            setContextLayerId(null)
          }
        }}
      >
        <ContextMenuTrigger asChild disabled={!board || previewActive}>
          <section
            ref={stageRef}
            data-brush-mode={!board && isTwinEditMode && activeBrushMode ? activeBrushMode : undefined}
            data-plotting-cursor={stageCursor.plottingCursorKind}
            data-model-placement-cursor={stageCursor.modelPlacementCursor}
            style={stageCursor.cursorStyle ? { cursor: stageCursor.cursorStyle } : undefined}
            onContextMenuCapture={(event) => {
              if (!board || previewActive) return
              if (editingMap2dId) {
                // In 鲸地图 edit mode, right-click belongs to WASM `右键返回` — suppress board widget context menu.
                event.preventDefault()
                event.stopPropagation()
                setContextMenuSnapshot(null)
                setContextLayerId(null)
                return
              }
              const targetElement =
                event.target instanceof Element
                  ? event.target
                  : event.target instanceof Node
                    ? event.target.parentElement
                    : null
              if (
                (targetElement && stageRef.current && !stageRef.current.contains(targetElement)) ||
                isEditableTarget(event.target) ||
                targetElement?.closest("[data-popup-open],.twin-popup")
              ) {
                // Stop React propagation so Radix ContextMenuTrigger never opens or cancels the native menu
                // on editable inputs, 3D popups/overlays, or portaled dialogs nested inside the stage subtree.
                event.stopPropagation()
                setContextMenuSnapshot(null)
                setContextLayerId(null)
                return
              }
              if (disabled) {
                event.preventDefault()
                event.stopPropagation()
                setContextMenuSnapshot(null)
                setContextLayerId(null)
                return
              }
              if (targetElement?.closest("[data-guide-line],[data-guide-editor]")) {
                return
              }
              setActiveGuideEditor(null)
              const stage = stageRef.current
              if (!stage) return
              const rect = stage.getBoundingClientRect()
              const localX = event.clientX - rect.left
              const localY = event.clientY - rect.top
              const vp = hostRef.current?.getLatestViewport() ?? viewportMetrics
              const hitId = hitTestCanvasContextLayer({
                layers: scene.cuboids,
                selectedIds: effectiveSelectedIds,
                hoveredLayerId: lastHoveredWhaleIdRef.current,
                localX,
                localY,
                widthPx,
                heightPx,
                viewportMetrics: vp,
                stageWidth: rect.width,
                stageHeight: rect.height,
                isWhaleTwin: isWhaleTwinLayer,
              })
              if (!hitId) {
                // ShanHaiBi 4.7.14 only displays WidgetContextMenu when right-clicking a widget.
                event.preventDefault()
                event.stopPropagation()
                setContextMenuSnapshot(null)
                setContextLayerId(null)
                return
              }
              if (!effectiveSelectedIds.includes(hitId)) {
                onSelect?.(hitId)
              }
              const currentRole: BoardContextRole =
                activeRole === "fore" || activeRole === "back" ? activeRole : "board"
              const boardsForSelect: CanvasSelectLayerBoard[] =
                selectLayerBoards && selectLayerBoards.length > 0
                  ? selectLayerBoards
                  : [{ role: currentRole, id: boardId, name: boardName, layers: scene.cuboids }]
              const selectLayerGroups = collectCanvasHitLayerGroups({
                boards: boardsForSelect,
                activeRole: currentRole,
                activeBoardId: boardId,
                activeLayerId: hitId,
                localX,
                localY,
                widthPx,
                heightPx,
                viewportMetrics: vp,
                resolveName: resolveViewportLayerName,
              })
              setContextMenuSnapshot({ layerId: hitId, selectLayerGroups })
              setContextLayerId(hitId)
            }}
            className={cn(
              "overflow-hidden bg-[#131415] outline-none select-none",
              previewActive ? "fixed inset-0 z-[70]" : "relative min-h-0 min-w-0",
              stationPipe?.picking && !panning && !spacePressed ? "cursor-crosshair" : stageCursor.cursorClass,
            )}
            aria-label={board ? "二维画布" : "三维画布"}
          >
            <canvas
              ref={setCanvasElement}
              draggable={false}
              data-engine={hostStatus.backend ?? "pending"}
              className="block h-full w-full touch-none outline-none select-none [cursor:inherit]"
              onDragStart={handleCanvasDragStart}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onDoubleClick={handleCanvasDoubleClick}
              onContextMenu={(event) => {
                if (!board || previewActive) {
                  event.preventDefault()
                }
              }}
              onMouseDown={handleCanvasMouseDown}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={(event) => finishPointer(event, true)}
              onPointerCancel={(event) => finishPointer(event, false)}
              onPointerLeave={() => {
                lastBrushClientPosRef.current = null
                setPlottingHoverState(null)
                setModelBrushHover(null)
                setModelPathHoverWorld(null)
                setModelPlaceHover(null)
                if (pointerButtonsRef.current === 0) {
                  setHoveringWhaleDragBar(false)
                  lastHoveredWhaleIdRef.current = null
                  hostRef.current?.pointerLeave()
                }
              }}
            />

            {board && missingSlotLayerIds && missingSlotLayerIds.size > 0 && (
              <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
                {scene.cuboids
                  .filter((layer) => !layer.hidden && layer.chart && missingSlotLayerIds.has(layer.id))
                  .map((layer) => {
                    const left = viewportMetrics.originX + (layer.center[0] - layer.size[0] / 2) * viewportMetrics.scaleX
                    const top = viewportMetrics.originY + (layer.center[2] - layer.size[2] / 2) * viewportMetrics.scaleY
                    const width = Math.max(40, layer.size[0] * viewportMetrics.scaleX)
                    const height = Math.max(24, layer.size[2] * viewportMetrics.scaleY)
                    return (
                      <div
                        key={`missing-slot-${layer.id}`}
                        className="absolute flex items-center justify-center bg-background/70 backdrop-blur-[1px]"
                        style={{ left, top, width, height }}
                      >
                        <span className="rounded-[2px] border border-border bg-card/95 px-2.5 py-1 text-xs font-medium text-muted-foreground shadow-sm">
                          未设置数据
                        </span>
                      </div>
                    )
                  })}
              </div>
            )}

            {board &&
              guidesVisible &&
              !previewActive &&
              (customGuides.vertical.length > 0 ||
                customGuides.horizontal.length > 0 ||
                draggingGuide !== null) && (
                <div
                  className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
                  data-guides-locked={guidesLocked ? "true" : "false"}
                >
                  {customGuides.vertical.map((px, idx) => {
                    const isActive = draggingGuide?.axis === "vertical" && draggingGuide.index === idx
                    const displayPx = isActive ? draggingGuide.px : px
                    const left = viewportMetrics.originX + displayPx * viewportMetrics.scaleX
                    return (
                      <div
                        key={`custom-v-${idx}`}
                        data-guide-line="vertical"
                        className={cn(
                          "absolute top-0 h-full w-2 -translate-x-1/2",
                          guidesLocked ? "pointer-events-none" : "pointer-events-auto cursor-ew-resize"
                        )}
                        style={{ left }}
                        title={guidesLocked ? `垂直辅助线 ${displayPx}px（已锁定）` : `垂直辅助线 ${displayPx}px（拖动调整，右键编辑，双击删除）`}
                        onPointerDown={(event) => startGuideDrag("vertical", idx, event)}
                        onContextMenu={(event) => openGuideContextEditor("vertical", idx, displayPx, event)}
                        onDoubleClick={() => removeCustomGuide("vertical", idx)}
                      >
                        <div
                          className={cn(
                            "mx-auto h-full w-px",
                            guidesLocked
                              ? "bg-[#fe4066]"
                              : isActive
                                ? "bg-[#faa861]"
                                : "bg-[#4f81ff]"
                          )}
                        />
                      </div>
                    )
                  })}
                  {customGuides.horizontal.map((px, idx) => {
                    const isActive = draggingGuide?.axis === "horizontal" && draggingGuide.index === idx
                    const displayPx = isActive ? draggingGuide.px : px
                    const top = viewportMetrics.originY + displayPx * viewportMetrics.scaleY
                    return (
                      <div
                        key={`custom-h-${idx}`}
                        data-guide-line="horizontal"
                        className={cn(
                          "absolute left-0 h-2 w-full -translate-y-1/2",
                          guidesLocked ? "pointer-events-none" : "pointer-events-auto cursor-ns-resize"
                        )}
                        style={{ top }}
                        title={guidesLocked ? `水平辅助线 ${displayPx}px（已锁定）` : `水平辅助线 ${displayPx}px（拖动调整，右键编辑，双击删除）`}
                        onPointerDown={(event) => startGuideDrag("horizontal", idx, event)}
                        onContextMenu={(event) => openGuideContextEditor("horizontal", idx, displayPx, event)}
                        onDoubleClick={() => removeCustomGuide("horizontal", idx)}
                      >
                        <div
                          className={cn(
                            "my-auto w-full h-px",
                            guidesLocked
                              ? "bg-[#fe4066]"
                              : isActive
                                ? "bg-[#faa861]"
                                : "bg-[#4f81ff]"
                          )}
                        />
                      </div>
                    )
                  })}
                  {draggingGuide && draggingGuide.index === null && draggingGuide.insideStage && (
                    draggingGuide.axis === "vertical" ? (
                      <div
                        className="absolute top-0 h-full w-px bg-[#faa861]"
                        style={{ left: viewportMetrics.originX + draggingGuide.px * viewportMetrics.scaleX }}
                      >
                        <span className="absolute top-2 left-1.5 rounded bg-card/90 px-1 py-0.5 text-[10px] text-[#faa861] tabular-nums shadow">
                          X: {draggingGuide.px}px
                        </span>
                      </div>
                    ) : (
                      <div
                        className="absolute left-0 h-px w-full bg-[#faa861]"
                        style={{ top: viewportMetrics.originY + draggingGuide.px * viewportMetrics.scaleY }}
                      >
                        <span className="absolute top-1.5 left-2 rounded bg-card/90 px-1 py-0.5 text-[10px] text-[#faa861] tabular-nums shadow">
                          Y: {draggingGuide.px}px
                        </span>
                      </div>
                    )
                  )}
                </div>
              )}

            {board && guidesVisible && !previewActive && !guidesLocked && activeGuideEditor && (
              <div
                data-guide-editor="true"
                className="pointer-events-auto absolute z-30 flex w-44 flex-col gap-1.5 rounded border border-border bg-popover p-2 text-xs text-popover-foreground shadow-lg"
                style={{ left: activeGuideEditor.left, top: activeGuideEditor.top }}
                onPointerDown={(event) => event.stopPropagation()}
                onContextMenu={(event) => {
                  if (!isEditableTarget(event.target)) {
                    event.preventDefault()
                  }
                  event.stopPropagation()
                }}
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                  <span>{activeGuideEditor.axis === "vertical" ? "垂直辅助线 (X)" : "水平辅助线 (Y)"}</span>
                  <button
                    type="button"
                    className="px-1 text-muted-foreground hover:text-foreground"
                    onClick={() => setActiveGuideEditor(null)}
                    aria-label="关闭辅助线菜单"
                  >
                    ×
                  </button>
                </div>
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    step="any"
                    aria-label="辅助线像素坐标"
                    value={activeGuideEditor.draftPx}
                    onChange={(event) =>
                      setActiveGuideEditor((prev) =>
                        prev ? { ...prev, draftPx: event.target.value } : null
                      )
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault()
                        commitGuideEditorPx()
                      } else if (event.key === "Escape") {
                        event.preventDefault()
                        setActiveGuideEditor(null)
                      }
                    }}
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs tabular-nums outline-none focus:border-primary"
                  />
                  <span className="text-[11px] text-muted-foreground">px</span>
                  <button
                    type="button"
                    onClick={commitGuideEditorPx}
                    className="h-6 rounded-[2px] bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:bg-primary/90"
                  >
                    确定
                  </button>
                </div>
                <div className="flex flex-col border-t border-border/60 pt-1">
                  <button
                    type="button"
                    onClick={() => removeCustomGuide(activeGuideEditor.axis, activeGuideEditor.index)}
                    className="rounded-[2px] px-1.5 py-1 text-left text-xs text-destructive hover:bg-secondary"
                  >
                    删除此辅助线
                  </button>
                  <button
                    type="button"
                    onClick={clearAllCustomGuides}
                    className="rounded-[2px] px-1.5 py-1 text-left text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    清空全部辅助线
                  </button>
                </div>
              </div>
            )}

            {board && guidesVisible && !previewActive && dragGuides && (
              <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
                {dragGuides.guides.map((guide, idx) =>
                  guide.axis === "vertical" ? (
                    <div
                      key={`smart-v-${idx}`}
                      className="absolute w-0 border-l border-[#ff0000]"
                      style={{
                        left: viewportMetrics.originX + guide.pos * viewportMetrics.scaleX,
                        top: viewportMetrics.originY + guide.start * viewportMetrics.scaleY,
                        height: Math.max(0, (guide.end - guide.start) * viewportMetrics.scaleY),
                      }}
                    />
                  ) : (
                    <div
                      key={`smart-h-${idx}`}
                      className="absolute h-0 border-t border-[#ff0000]"
                      style={{
                        left: viewportMetrics.originX + guide.start * viewportMetrics.scaleX,
                        top: viewportMetrics.originY + guide.pos * viewportMetrics.scaleY,
                        width: Math.max(0, (guide.end - guide.start) * viewportMetrics.scaleX),
                      }}
                    />
                  )
                )}
                {dragGuides.distanceLines.map((dist, idx) => {
                  const spanPx = Math.abs(dist.end - dist.start)
                  if (spanPx < 1) return null
                  const label = String(Math.round(spanPx))
                  if (dist.axis === "vertical") {
                    const left = viewportMetrics.originX + dist.start * viewportMetrics.scaleX
                    const top = viewportMetrics.originY + dist.perp * viewportMetrics.scaleY
                    const width = spanPx * viewportMetrics.scaleX
                    return (
                      <div
                        key={`dist-h-${idx}`}
                        className="absolute h-0 border-t border-dashed border-[#adadad]"
                        style={{ left, top, width }}
                      >
                        <div className="absolute left-1/2 -top-1 inline-flex h-[14px] -translate-x-1/2 -translate-y-full items-center rounded-[7px] bg-[#fb7055] px-[5px] text-[10.5px] leading-[14px] text-white tabular-nums">
                          {label}
                        </div>
                      </div>
                    )
                  }
                  const left = viewportMetrics.originX + dist.perp * viewportMetrics.scaleX
                  const top = viewportMetrics.originY + dist.start * viewportMetrics.scaleY
                  const height = spanPx * viewportMetrics.scaleY
                  return (
                    <div
                      key={`dist-v-${idx}`}
                      className="absolute w-0 border-l border-dashed border-[#adadad]"
                      style={{ left, top, height }}
                    >
                      <div className="absolute top-1/2 -left-1 inline-flex h-[14px] -translate-x-full -translate-y-1/2 items-center rounded-[7px] bg-[#fb7055] px-[5px] text-[10.5px] leading-[14px] text-white tabular-nums">
                        {label}
                      </div>
                    </div>
                  )
                })}
                {(() => {
                  const bottomPx = dragGuides.rectPx.y + dragGuides.rectPx.h
                  const hasCloseBottomDist = dragGuides.distanceLines.some(
                    (dist) =>
                      dist.axis === "horizontal" &&
                      Math.abs(dist.start - bottomPx) <= 2 &&
                      Math.abs(dist.end - dist.start) * viewportMetrics.scaleY < 28
                  )
                  return (
                    <div
                      className="absolute inline-flex h-6 -translate-x-1/2 items-center rounded-[3px] bg-[#fb7055] px-1.5 text-xs leading-6 text-white tabular-nums"
                      style={{
                        left:
                          viewportMetrics.originX +
                          (dragGuides.rectPx.x + dragGuides.rectPx.w * 0.5) * viewportMetrics.scaleX,
                        top:
                          viewportMetrics.originY +
                          bottomPx * viewportMetrics.scaleY +
                          (hasCloseBottomDist ? 29 : 5),
                      }}
                    >
                      {dragGuides.label}
                    </div>
                  )
                })()}
              </div>
            )}

            {board &&
              scene.cuboids.some((l) => l.category === "map" && !l.hidden) && (
                <Suspense fallback={null}>
                  <WhaleMap2dViewportOverlay
                    mapLayerRects={scene.cuboids
                      .filter((l) => l.category === "map" && !l.hidden)
                      .map((layer) => ({
                        layer,
                        ...layerViewportRect2d(layer, widthPx, heightPx, viewportMetrics),
                      }))}
                    editingMap2dId={editingMap2dId}
                    activePlotTool={activeMap2dPlotTool}
                    draftPoints={map2dDraftPoints}
                    onAddDraftPoint={onAddMap2dDraftPoint}
                    onCommitMultiVertex={onCommitMap2dMultiVertex}
                    unprojectScreen={(layerId, localX, localY, width, height) =>
                      hostRef.current?.map2dUnproject(layerId, localX, localY, width, height) ?? null
                    }
                    getCameraJson={(layerId) => hostRef.current?.map2dGetCameraJson(layerId)}
                    onPatchMapWidgetConfig={onPatchMapWidgetConfig}
                  />
                </Suspense>
              )}

            {board &&
              editingMap2dId &&
              (() => {
                const editLayer = scene.cuboids.find(
                  (l) =>
                    l.id === editingMap2dId &&
                    l.category === "map" &&
                    isWhaleMap2dTilePreset(l.presetId),
                )
                if (!editLayer) return null
                let activeAdcode = "100000"
                let activeAdcodeName: string | undefined
                let isDefaultImagery = true
                try {
                  const raw = editLayer.widgetConfig?.content
                  if (typeof raw === "string" && raw.trim().startsWith("{")) {
                    const obj = JSON.parse(raw) as {
                      __whaleMap2d?: {
                        activeAdcode?: string
                        activeAdcodeName?: string
                        imageryProtocol?: string
                      }
                    }
                    if (typeof obj.__whaleMap2d?.activeAdcode === "string" && obj.__whaleMap2d.activeAdcode) {
                      activeAdcode = obj.__whaleMap2d.activeAdcode
                    }
                    if (
                      typeof obj.__whaleMap2d?.activeAdcodeName === "string" &&
                      obj.__whaleMap2d.activeAdcodeName.trim()
                    ) {
                      activeAdcodeName = obj.__whaleMap2d.activeAdcodeName.trim()
                    }
                    if (
                      typeof obj.__whaleMap2d?.imageryProtocol === "string" &&
                      obj.__whaleMap2d.imageryProtocol !== "default"
                    ) {
                      isDefaultImagery = false
                    }
                  }
                } catch {
                  // ignore malformed JSON
                }
                const editMapRect = layerViewportRect2d(editLayer, widthPx, heightPx, viewportMetrics)
                return (
                  <Suspense fallback={null}>
                    <WhaleMap2dEditHud
                      layerName={editLayer.name ?? "电子地图"}
                      activeAdcode={activeAdcode}
                      activeAdcodeName={activeAdcodeName}
                      activeTool={activeMap2dPlotTool}
                      mapViewportRect={editMapRect}
                      showTestUrlNotice={isDefaultImagery}
                      draftVertexCount={map2dDraftPoints.length}
                      onFinishDraft={onFinishMap2dDraft}
                      onUndoDraft={onUndoMap2dDraft}
                      onCancelDraft={onCancelMap2dDraft}
                      onSelectTool={(tool) => onSelectMap2dPlotTool?.(tool)}
                      onSelectRegion={(adcode, name, pos) =>
                        onSelectMap2dRegion?.(editLayer.id, adcode, name, pos)
                      }
                      onExitEdit={() => onExitMap2dEdit?.()}
                      onOpenImageryImport={onOpenMap2dImageryImport}
                    />
                  </Suspense>
                )
              })()}

            {Object.values(openPopups3d).length > 0 && (
              <div className="pointer-events-none absolute top-12 left-4 z-25 flex flex-col gap-2">
                {Object.values(openPopups3d).map((popup) => (
                  <div
                    key={popup.panelUid}
                    data-testid="viewport-3d-popup"
                    data-popup-open="true"
                    data-popup-mode={popup.mode}
                    data-panel-uid={popup.panelUid}
                    onDoubleClick={(e) => e.stopPropagation()}
                    className="twin-popup pointer-events-auto rounded border border-sky-400/50 bg-card/95 px-3 py-2 text-xs shadow-lg backdrop-blur-sm"
                    style={{
                      minWidth: Math.min(260, Math.max(140, popup.size[0])),
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 font-medium text-foreground">
                      <span>
                        {popup.markerKey ?? popup.nodeId} ({popup.mode})
                      </span>
                      <button
                        type="button"
                        aria-label="关闭弹窗"
                        onClick={() => {
                          openPopups3dRef.current.set(popup.panelUid, false)
                          activePopupMarkers3dRef.current.delete(popup.panelUid)
                          setOpenPopups3d((prev) => {
                            if (!(popup.panelUid in prev)) return prev
                            const next = { ...prev }
                            delete next[popup.panelUid]
                            return next
                          })
                        }}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {isTwinEditMode && !previewActive && (
              <>
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  className="absolute inset-x-0 top-0 z-20 flex h-9 items-center justify-between gap-3 border-b border-amber-500/35 bg-[#12161d]/90 px-3 text-xs backdrop-blur-sm"
                >
                  <div className="flex min-w-0 items-center gap-2 text-card-foreground">
                    <Box className="size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                    <span className="truncate font-medium text-foreground">
                      3D 模型图层{twinEditName ? ` · ${twinEditName}` : ""}
                    </span>
                    <span className="hidden truncate text-muted-foreground sm:inline">
                      进入编辑状态会自动隐藏其他组件图层，双击空白区域退出编辑状态
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                  {onStationTool && <TwinStationMenu open={onStationTool} />}
                  {onExitTwin3D && (
                    <button
                      type="button"
                      onClick={onExitTwin3D}
                      className="shrink-0 rounded-[2px] bg-amber-600 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-amber-500"
                    >
                      退出编辑
                    </button>
                  )}
                  </div>
                </div>
                {stationPanel}
                {stationPipe && <div
                  aria-hidden="true" className="pointer-events-none absolute inset-0 z-[12] overflow-hidden">
                  {stationPipe.paths.map(path => {
                    const pts = path.points.map(worldPos => project3dWorldToViewport({
                      worldPos, width: size.width, height: size.height,
                      cameraPose: active3dCameraInfo.pose, fovDeg: active3dCameraInfo.fovDeg,
                      orthoWidth: active3dCameraInfo.orthoWidth,
                    }))
                    const active = path.id === stationPipe.activeId
                    return pts.map((point, i) => {
                      const prev = pts[i - 1]
                      if (!point) return null
                      return <Fragment key={path.id + "-" + i}>
                        {prev && <div className={active ? "absolute h-[3px] origin-left rounded bg-amber-300" : "absolute h-[2px] origin-left bg-teal-200"}
                          style={{ left: prev.x, top: prev.y,
                            width: Math.hypot(point.x - prev.x, point.y - prev.y),
                            transform: `rotate(${Math.atan2(point.y - prev.y, point.x - prev.x)}rad)` }} />}
                        <div className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-slate-800 bg-amber-100 px-1 font-mono text-[10px] text-slate-900"
                          style={{ left: point.x, top: point.y }}>{i + 1}</div>
                      </Fragment>
                    })
                  })}
                </div>}

                {(() => {
                  const drilledMapRoot = (scene.nodes ?? []).find(
                    (n) => isMap3dRootNode(n) && getMap3dDrillStack(n).length > 1,
                  )
                  if (!drilledMapRoot || !onDrillUpMap3d) return null
                  const drillStack = getMap3dDrillStack(drilledMapRoot)
                  return (
                    <div
                      aria-label="3D地图行政区下钻面包屑"
                      data-map3d-drill-breadcrumb="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onPointerUp={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className={cn(
                        "pointer-events-auto absolute left-4 z-20 flex flex-wrap items-center gap-1 rounded-[3px] border border-sky-400/35 bg-[#121720]/90 px-2.5 py-1 text-xs text-white shadow-lg backdrop-blur-md",
                        !previewActive && hasGizmoSelection ? "top-22" : "top-12",
                      )}
                    >
                      {drillStack.map((entry, idx) => (
                        <span
                          key={`${entry.adcode}-${idx}`}
                          className="inline-flex items-center gap-1"
                        >
                          {idx > 0 && (
                            <ChevronRight
                              className="size-3 text-slate-400"
                              aria-hidden="true"
                            />
                          )}
                          <button
                            type="button"
                            disabled={idx === drillStack.length - 1}
                            onClick={() => onDrillUpMap3d(drilledMapRoot, idx)}
                            className={
                              idx === drillStack.length - 1
                                ? "font-medium text-sky-300"
                                : "text-slate-200 hover:text-sky-300 hover:underline"
                            }
                          >
                            {entry.name}
                          </button>
                        </span>
                      ))}
                      <button
                        type="button"
                        onClick={() => onDrillUpMap3d(drilledMapRoot, drillStack.length - 2)}
                        className="ml-1.5 inline-flex items-center gap-1 rounded-[2px] border border-white/15 bg-white/10 px-1.5 py-0.5 text-[11px] text-white hover:bg-white/20"
                      >
                        <ArrowLeft className="size-3" aria-hidden="true" />
                        返回上级
                      </button>
                    </div>
                  )
                })()}

                {!previewActive && (
                  <div className="pointer-events-none absolute top-12 left-4 right-[122px] z-20 flex flex-wrap items-center gap-[8px]">
                    {hasGizmoSelection &&
                      !(sceneTargetGizmoModes !== null && sceneTargetGizmoModes.length <= 1) && (() => {
                        const selectedNodeForGizmo =
                          selectedTwinTarget?.kind === "node"
                            ? effectiveScene.nodes?.find((n) => n.id === selectedTwinTarget.id)
                            : undefined
                        const isHiddenSingleModeSurfaceTarget = Boolean(
                          selectedNodeForGizmo &&
                            (selectedNodeForGizmo.kind === "shallowWater" ||
                              selectedNodeForGizmo.kind === "terrain" ||
                              (selectedNodeForGizmo.kind === "water" &&
                                (selectedNodeForGizmo.props?.waterKind === "lake" ||
                                  selectedNodeForGizmo.props?.waterKind === "pool" ||
                                  selectedNodeForGizmo.props?.waterKind === "river"))),
                        )
                        if (isHiddenSingleModeSurfaceTarget) {
                          return null
                        }
                        const isSurfaceOrSceneHelperTarget =
                          sceneTargetGizmoModes !== null ||
                          selectedTwinTarget?.kind === "camera" ||
                          selectedNodeForGizmo?.kind === "water" ||
                          selectedNodeForGizmo?.kind === "shallowWater" ||
                          selectedNodeForGizmo?.kind === "materialBrush" ||
                          selectedNodeForGizmo?.kind === "terrain" ||
                          selectedNodeForGizmo?.kind === "spotLight" ||
                          selectedNodeForGizmo?.kind === "pointLight" ||
                          selectedNodeForGizmo?.props?.kitPieceType === "ao-region" ||
                          selectedNodeForGizmo?.props?.kitPieceType === "water-producer"
                        return (
                          <div
                            role="toolbar"
                            tabIndex={-1}
                            aria-label="三维变换工具"
                            data-gizmo-control="true"
                            onPointerDown={(e) => e.stopPropagation()}
                            onPointerUp={(e) => e.stopPropagation()}
                            onDoubleClick={(e) => e.stopPropagation()}
                            className="gizmo-button pointer-events-auto mr-[7px] inline-flex shrink-0 overflow-hidden rounded-[2px] bg-[linear-gradient(180deg,rgb(38,45,51)_0%,rgb(19,20,21)_100%)]"
                          >
                            {(
                              [
                                { id: "translate", label: "移动", title: "移动 (W / Tab)" },
                                { id: "rotate", label: "旋转", title: "旋转 (E / Tab)" },
                                { id: "scale", label: "缩放", title: "缩放 (R / Tab)" },
                              ] as const
                            )
                              .filter((mode) => !allowedGizmoModes || allowedGizmoModes.includes(mode.id))
                              .map((mode, idx) => {
                                const active = gizmoModeUi === mode.id
                                return (
                                  <button
                                    key={mode.id}
                                    type="button"
                                    aria-pressed={active}
                                    aria-label={mode.label}
                                    title={mode.title}
                                    data-gizmo-mode={mode.id}
                                    onClick={() => selectGizmoMode(mode.id)}
                                    className={cn(
                                      "flex h-[32px] w-[32px] min-w-[32px] items-center justify-center p-0 transition-colors duration-200",
                                      active
                                        ? "bg-[#0d70c5] text-white"
                                        : "bg-transparent text-[#cccccc] hover:bg-white/[0.06] hover:text-white",
                                      !active && idx > 0 && "shadow-[inset_1px_0_0_rgba(255,255,255,0.08)]",
                                    )}
                                  >
                                    {mode.id === "translate" && <ShbPositionIcon className="size-[18px]" />}
                                    {mode.id === "rotate" && <ShbRotationIcon className="size-[18px]" />}
                                    {mode.id === "scale" && <ShbScalingIcon className="size-[18px]" />}
                                  </button>
                                )
                              })}
                            {!isSurfaceOrSceneHelperTarget && (
                              <>
                                <button
                                  type="button"
                                  aria-pressed={gizmoSnapUi}
                                  aria-label="吸附对齐"
                                  title="吸附对齐 (拖拽时按住 Shift 也可临时吸附)"
                                  data-gizmo-snap={gizmoSnapUi ? "on" : "off"}
                                  onClick={toggleGizmoSnap}
                                  className={cn(
                                    "flex h-[32px] w-[32px] min-w-[32px] items-center justify-center shadow-[inset_1px_0_0_rgba(255,255,255,0.08)] transition-colors duration-200",
                                    gizmoSnapUi
                                      ? "bg-[#0d70c5] text-white"
                                      : "bg-transparent text-[#cccccc] hover:bg-white/[0.06] hover:text-white",
                                  )}
                                >
                                  <svg
                                    viewBox="0 0 24 24"
                                    className="size-[17px]"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.9"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    aria-hidden="true"
                                  >
                                    <path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15" />
                                    <path d="m5 8 4 4" />
                                    <path d="m12 15 4 4" />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  aria-label="聚焦选中模型"
                                  title="聚焦选中模型 (F)"
                                  data-gizmo-action="focus"
                                  onClick={() => {
                                    liveCameraPoseRef.current = null
                                    setLiveCameraPoseState(null)
                                    hostRef.current?.frameSelected()
                                  }}
                                  className="flex h-[32px] w-[32px] min-w-[32px] items-center justify-center bg-transparent text-[#cccccc] shadow-[inset_1px_0_0_rgba(255,255,255,0.08)] transition-colors duration-200 hover:bg-white/[0.06] hover:text-white"
                                >
                                  <svg
                                    viewBox="0 0 24 24"
                                    className="size-[17px]"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.9"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    aria-hidden="true"
                                  >
                                    <circle cx="12" cy="12" r="3" />
                                    <path d="M3 7V5a2 2 0 0 1 2-2h2" />
                                    <path d="M17 3h2a2 2 0 0 1 2 2v2" />
                                    <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
                                    <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
                                  </svg>
                                </button>
                              </>
                            )}
                          </div>
                        )
                      })()}
                    <TwinSurfaceViewportToolbar
                      scene={scene}
                      selectedTwinTarget={selectedTwinTarget}
                      surfaceAuthoring={surfaceAuthoring}
                      onUpdateSurfaceAuthoring={onUpdateSurfaceAuthoring}
                      onCancelSurfaceAuthoring={onCancelSurfaceAuthoring}
                      onCommitSurfaceAuthoring={onCommitSurfaceAuthoring}
                      onStartSurfaceAuthoring={onStartSurfaceAuthoring}
                      onAddShallowWaterProducer={onAddShallowWaterProducer}
                      onPatchSelectedSurfaceProps={onPatchSelectedSurfaceProps}
                      onPatchNodePropsById={onPatchSurfaceNodeById}
                      disabled={disabled}
                    />
                    <TwinFxViewportToolbar
                      scene={scene}
                      selectedTwinTarget={selectedTwinTarget ?? null}
                      pathAuthoring={pathAuthoring}
                      onChangePathAuthoring={(next) => onUpdatePathAuthoring?.(next)}
                      onCancelPathAuthoring={onCancelPathAuthoring}
                      onCommitPathAuthoring={onCommitPathAuthoring}
                      onDraftUpdatePathOffset={onDraftUpdatePathOffset}
                      particleAuthoring={particleAuthoring}
                      onChangeParticleAuthoring={(next) => onUpdateParticleAuthoring?.(next)}
                      onUpdateTwinScene={onUpdateTwinScene}
                      onStartWalkPatrol={(cameraId, loopPatrol) =>
                        hostRef.current?.startWalkPatrol(cameraId, loopPatrol)
                      }
                    />
                    {!board &&
                      isTwinEditMode &&
                      onModelTransformGizmoModeChange &&
                      onModelViewportToolModeChange &&
                      onCreateModelPath &&
                      onPatchModelNodeProps &&
                      onFinishModelPath && (
                        <TwinModelViewportToolbar
                          scene={scene}
                          selectedTwinTarget={selectedTwinTarget}
                          transformGizmoMode={modelTransformGizmoMode}
                          onTransformGizmoModeChange={(mode) => {
                            selectGizmoMode(mode)
                            onModelTransformGizmoModeChange(mode)
                          }}
                          toolMode={modelViewportToolMode}
                          onToolModeChange={onModelViewportToolModeChange}
                          activeModelPathId={activeModelPathId}
                          onCreateModelPath={onCreateModelPath}
                          onStartEditModelPath={onStartEditModelPath}
                          onPatchModelNodeProps={onPatchModelNodeProps}
                          onFinishModelPath={onFinishModelPath}
                          libraryPlacementOptions={libraryPlacementOptions}
                          onLibraryPlacementOptionsChange={onLibraryPlacementOptionsChange}
                          onUndoLastLibraryPiece={onUndoLastLibraryPiece}
                          showTransformGizmoBar={!hasGizmoSelection}
                          disabled={disabled}
                        />
                      )}
                  </div>
                )}

                {!board &&
                  !(
                    componentDrawerOpen &&
                    size.width < 940 &&
                    spatialMeasureMode === "none" &&
                    spatialMeasurePoints.length === 0
                  ) && (
                  <div
                    role="toolbar"
                    tabIndex={-1}
                    aria-label="三维空间测绘工具"
                    data-testid="twin-spatial-measure-toolbar"
                    data-render-control="true"
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    className="pointer-events-auto absolute top-[88px] right-3 z-20 inline-flex max-w-[calc(100%-24px)] items-center overflow-x-auto overflow-y-hidden whitespace-nowrap rounded-[2px] bg-[linear-gradient(180deg,rgb(38,45,51)_0%,rgb(19,20,21)_100%)] text-[11px] shadow-md"
                  >
                    <span className="flex h-8 shrink-0 items-center gap-1 whitespace-nowrap px-2 text-[#9ca3af]">
                      <Ruler className="size-3.5 shrink-0 text-sky-400" aria-hidden="true" />
                      测绘
                    </span>
                    {(
                      [
                        { id: "distance", label: "距离" },
                        { id: "area", label: "面积" },
                        { id: "coordinate", label: "坐标" },
                      ] as const
                    ).map((tool) => {
                      const active = spatialMeasureMode === tool.id
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          aria-pressed={active}
                          aria-label={`三维${tool.label}测量`}
                          onClick={() => {
                            if (active) {
                              setSpatialMeasureMode("none")
                            } else {
                              setSpatialMeasureMode(tool.id)
                              setSpatialMeasurePoints([])
                              setSpatialMeasureFinished(false)
                            }
                          }}
                          className={cn(
                            "flex h-8 shrink-0 items-center whitespace-nowrap px-2 font-medium transition-colors shadow-[inset_1px_0_0_rgba(255,255,255,0.08)]",
                            active
                              ? "bg-[#0d70c5] text-white"
                              : "text-[#c1c1c1] hover:bg-white/[0.06] hover:text-white",
                          )}
                        >
                          {tool.label}
                        </button>
                      )
                    })}
                    {(spatialMeasureMode !== "none" || spatialMeasurePoints.length > 0) && (
                      <button
                        type="button"
                        aria-label="清除三维测量"
                        title="清除并退出测量"
                        onClick={() => {
                          setSpatialMeasurePoints([])
                          setSpatialMeasureFinished(false)
                          setSpatialMeasureMode("none")
                        }}
                        className="flex size-8 shrink-0 items-center justify-center text-[#c1c1c1] shadow-[inset_1px_0_0_rgba(255,255,255,0.08)] hover:bg-white/[0.06] hover:text-white"
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}

                {!board && spatialMeasurePoints.length > 0 && (() => {
                  const stageW = size.width || 800
                  const stageH = size.height || 600
                  const projected = spatialMeasurePoints.map((pt) =>
                    project3dWorldToViewport({
                      worldPos: pt,
                      width: stageW,
                      height: stageH,
                      cameraPose: active3dCameraInfo.pose,
                      fovDeg: active3dCameraInfo.fovDeg,
                    }),
                  )
                  const visibleProjected = projected.filter(
                    (p): p is { x: number; y: number } => p !== null,
                  )
                  const distMetrics =
                    spatialMeasureMode === "distance"
                      ? computePolylineDistanceMeasurement(spatialMeasurePoints)
                      : null
                  const areaMetrics =
                    spatialMeasureMode === "area"
                      ? computePolygonAreaMeasurement(spatialMeasurePoints)
                      : null
                  const areaCentroidProj =
                    areaMetrics && spatialMeasurePoints.length >= 3
                      ? project3dWorldToViewport({
                          worldPos: areaMetrics.centroid,
                          width: stageW,
                          height: stageH,
                          cameraPose: active3dCameraInfo.pose,
                          fovDeg: active3dCameraInfo.fovDeg,
                        })
                      : null
                  return (
                    <div
                      data-testid="twin-spatial-measure-overlay"
                      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
                    >
                      <svg className="h-full w-full" aria-hidden="true">
                        {spatialMeasureMode === "area" && visibleProjected.length >= 3 && (
                          <polygon
                            points={visibleProjected.map((p) => `${p.x},${p.y}`).join(" ")}
                            fill="rgba(16, 185, 129, 0.22)"
                            stroke="#34d399"
                            strokeWidth={2}
                          />
                        )}
                        {(spatialMeasureMode === "distance" ||
                          (spatialMeasureMode === "area" && visibleProjected.length === 2)) &&
                          visibleProjected.length >= 2 && (
                            <polyline
                              points={visibleProjected.map((p) => `${p.x},${p.y}`).join(" ")}
                              fill="none"
                              stroke="#38bdf8"
                              strokeWidth={2.2}
                            />
                          )}
                        {visibleProjected.map((p, idx) => (
                          <circle
                            key={`measure-v-${idx}`}
                            cx={p.x}
                            cy={p.y}
                            r={4.5}
                            fill={spatialMeasureMode === "coordinate" ? "#f59e0b" : "#38bdf8"}
                            stroke="#0f172a"
                            strokeWidth={1.5}
                          />
                        ))}
                      </svg>
                      {distMetrics &&
                        distMetrics.vertices.map((v, idx) => {
                          const p = projected[idx]
                          if (!p) return null
                          return (
                            <div
                              key={`dist-lbl-${idx}`}
                              style={{ left: p.x + 8, top: p.y - 24 }}
                              className="absolute rounded border border-sky-400/50 bg-slate-950/90 px-1.5 py-0.5 font-mono text-[11px] text-sky-200 shadow"
                            >
                              {v.cumulativeLabel}
                            </div>
                          )
                        })}
                      {areaMetrics && areaCentroidProj && (
                        <div
                          style={{
                            left: areaCentroidProj.x,
                            top: areaCentroidProj.y,
                            transform: "translate(-50%, -50%)",
                          }}
                          className="absolute rounded border border-emerald-400/60 bg-slate-950/90 px-2 py-1 font-mono text-[11px] text-emerald-200 shadow-lg"
                        >
                          <div>面积: {areaMetrics.areaLabel}</div>
                          <div className="text-[10px] text-emerald-300/80">
                            周长: {areaMetrics.perimeterLabel}
                          </div>
                        </div>
                      )}
                      {spatialMeasureMode === "coordinate" &&
                        spatialMeasurePoints.map((pt, idx) => {
                          const p = projected[idx]
                          if (!p) return null
                          const coord = computeCoordinateMeasurement(
                            pt,
                            effectiveScene.sceneSettings?.worldOrigin,
                          )
                          return (
                            <div
                              key={`coord-lbl-${idx}`}
                              style={{ left: p.x + 10, top: p.y - 34 }}
                              className="absolute rounded border border-amber-400/60 bg-slate-950/92 px-2 py-1 font-mono text-[10px] leading-snug text-amber-100 shadow-lg"
                            >
                              <div>空间: {coord.enuLabel}</div>
                              <div className="text-sky-300">经纬: {coord.lonLatAltLabel}</div>
                            </div>
                          )
                        })}
                    </div>
                  )
                })()}

                {!previewActive &&
                  onViewportShadingChange &&
                  !(componentDrawerOpen && size.width < 780) && (
                  <div
                    role="toolbar"
                    tabIndex={-1}
                    aria-label="视口着色模式"
                    data-render-control="true"
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    className="render-option pointer-events-auto absolute top-12 right-[18px] z-20 inline-flex items-center overflow-hidden rounded-[2px] bg-[linear-gradient(180deg,rgb(38,45,51)_0%,rgb(19,20,21)_100%)]"
                  >
                    {(
                      [
                        { id: "wireframe", label: "线框" },
                        { id: "solid", label: "实体" },
                        { id: "rendered", label: "渲染" },
                      ] as const
                    ).map((opt, idx) => {
                      const active = viewportShading === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          aria-label={opt.label}
                          title={opt.label}
                          data-shading={opt.id}
                          onClick={() => onViewportShadingChange(opt.id)}
                          className={cn(
                            "option-item flex h-[32px] w-[32px] items-center justify-center p-[1px] transition-colors",
                            idx === 0 && "rounded-l-[2px]",
                            idx === 2 && "rounded-r-[2px]",
                            active
                              ? "bg-[#0d70c5] text-[#c1c1c1]"
                              : "bg-transparent text-[#c1c1c1] hover:bg-white/[0.06] hover:text-white",
                          )}
                        >
                          {opt.id === "wireframe" && (
                            <svg viewBox="0 0 256 256" className="size-5" fill="currentColor" aria-hidden="true">
                              <path d="M128 24a104 104 0 1 0 104 104A104.11 104.11 0 0 0 128 24m88 104c0 6-17 16.23-48.77 21.17c.51-7 .77-14.08.77-21.17c0-32.24-5.35-64.72-15.74-84.6A88.17 88.17 0 0 1 216 128m-88-88c8.15 0 24 31.06 24 88c0 8.24-.34 15.92-.93 23.07c-7.15.59-14.83.93-23.07.93c-56.94 0-88-15.85-88-24a88.17 88.17 0 0 1 88-88M43.4 152.26C63.28 162.65 95.76 168 128 168c7.09 0 14.19-.26 21.17-.77C144.23 199 134 216 128 216a88.17 88.17 0 0 1-84.6-63.74m108.86 60.34c6.29-12 10.73-28.67 13.26-47.08c18.41-2.53 35-7 47.08-13.26a88.4 88.4 0 0 1-60.34 60.34" />
                            </svg>
                          )}
                          {opt.id === "solid" && (
                            <svg viewBox="0 0 1024 1024" className="size-5" fill="currentColor" aria-hidden="true">
                              <path d="M62 512c0 248.528 201.472 450 450 450s450-201.472 450-450c0-248.528-201.472-450-450-450-248.528 0-450 201.472-450 450z" />
                            </svg>
                          )}
                          {opt.id === "rendered" && (
                            <svg
                              viewBox="0 0 16 16"
                              className="size-5"
                              fill="currentColor"
                              fillRule="evenodd"
                              clipRule="evenodd"
                              aria-hidden="true"
                            >
                              <path d="M13.5 8a5.5 5.5 0 1 1-11 0a5.5 5.5 0 0 1 11 0M15 8A7 7 0 1 1 1 8a7 7 0 0 1 14 0M8 4a.75.75 0 0 0 0 1.5A2.5 2.5 0 0 1 10.5 8A.75.75 0 1 0 12 8a4 4 0 0 0-4-4" />
                            </svg>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}

                {!previewActive && activeMaterialPaint && (
                  <div
                    data-material-paint-bar="true"
                    className="pointer-events-auto absolute top-11 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-[4px] border border-emerald-500/50 bg-card/95 px-3 py-1 text-xs shadow-lg backdrop-blur-sm"
                  >
                    <span
                      className="size-3 shrink-0 rounded-[2px] border border-border"
                      style={{ backgroundColor: activeMaterialPaint.swatch }}
                    />
                    <span className="font-medium text-foreground">
                      材质赋予模式 · {activeMaterialPaint.materialName}
                    </span>
                    <span className="hidden text-muted-foreground sm:inline">
                      点击物体赋予，右键 / Esc 退出
                    </span>
                    {onExitMaterialPaint && (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        onClick={onExitMaterialPaint}
                        className="h-5 rounded-[2px] px-2 text-[11px]"
                      >
                        退出赋予
                      </Button>
                    )}
                  </div>
                )}

                {!previewActive && (
                  <TwinPlottingViewportToolbar
                    scene={scene}
                    selectedTwinTarget={selectedTwinTarget}
                    plottingAuthoring={plottingAuthoring}
                    onUpdatePlottingAuthoring={onUpdatePlottingAuthoring}
                    onCommitPlottingAuthoring={onCommitPlottingAuthoring}
                    onStartPlottingAuthoring={onStartPlottingAuthoring}
                    disabled={disabled}
                  />
                )}
                {!board && !previewActive && !disabled && surfaceAuthoring && (() => {
                  const stageW = size.width || 800
                  const stageH = size.height || 600
                  const projectWorld = (w: Vector) =>
                    project3dWorldToViewport({
                      worldPos: w,
                      width: stageW,
                      height: stageH,
                      cameraPose: active3dCameraInfo.pose,
                      fovDeg: active3dCameraInfo.fovDeg,
                    })
                  const worldDraftPts: Vector[] = surfaceAuthoring.draftPoints.map((pt) => [
                    pt[0] + surfaceAuthoring.offset[0],
                    surfaceAuthoring.offset[1],
                    pt[2] + surfaceAuthoring.offset[2],
                  ])
                  const projectedByIdx = worldDraftPts.map((w, idx) => {
                    const projected = projectWorld(w)
                    return projected ? { x: projected.x, y: projected.y, idx } : null
                  })
                  const projectedPts = projectedByIdx.filter(
                    (p): p is { x: number; y: number; idx: number } => p !== null,
                  )
                  const isOpenPath = isOpenPathAuthoringKind(surfaceAuthoring.waterKind)
                  const isRibbon = isRibbonAuthoringKind(surfaceAuthoring.waterKind)
                  const isParametricLine = surfaceAuthoring.waterKind === "parametricLine"
                  const isSegmentPairs =
                    isParametricLine && surfaceAuthoring.parametricLineKind === "segments"
                  const isClosed = !isOpenPath && projectedPts.length >= 3
                  const pointsStr = projectedPts
                    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                    .join(" ")
                  const isRibbonScalingMode =
                    isRibbon && surfaceAuthoring.riverToolMode === "scaling"

                  // Projected 3D world-space Catmull-Rom corridor polygon (`±width/2`)
                  // and curved centerline matching `engine-rs`'s `build_river_ribbon_mesh_with_widths`.
                  let riverCorridorStr = ""
                  let riverCurveCenterStr = ""
                  let riverClosedLoop = false
                  if (isRibbon && worldDraftPts.length >= 2) {
                    const ribbonNode = (effectiveScene.nodes ?? []).find(
                      (n) => n.id === surfaceAuthoring.nodeId,
                    )
                    const ribbonSmoothness = Number(
                      ribbonNode?.props?.smoothness ?? ribbonNode?.props?.smooth ?? 0.5,
                    )
                    const ribbonUseCurve = ribbonNode?.props?.useCurve !== false
                    riverClosedLoop =
                      Boolean(ribbonNode?.props?.closed ?? ribbonNode?.props?.close) &&
                      worldDraftPts.length >= 3
                    const sampled = sampleCatmullRomRiverCorridor(
                      worldDraftPts,
                      surfaceAuthoring.draftWidths,
                      {
                        smoothness: ribbonSmoothness,
                        useCurve: ribbonUseCurve,
                        closed: riverClosedLoop,
                        defaultWidth: defaultRibbonWidthForKind(surfaceAuthoring.waterKind),
                      },
                    )
                    const leftScreen: string[] = []
                    const rightScreen: string[] = []
                    const centerScreen: string[] = []
                    for (let i = 0; i < sampled.centerline.length; i += 1) {
                      const pC = projectWorld(sampled.centerline[i]!)
                      if (pC) centerScreen.push(`${pC.x.toFixed(1)},${pC.y.toFixed(1)}`)
                      const pL = projectWorld(sampled.leftBank[i]!)
                      const pR = projectWorld(sampled.rightBank[i]!)
                      if (pL && pR) {
                        leftScreen.push(`${pL.x.toFixed(1)},${pL.y.toFixed(1)}`)
                        rightScreen.push(`${pR.x.toFixed(1)},${pR.y.toFixed(1)}`)
                      }
                    }
                    if (leftScreen.length >= 2) {
                      riverCorridorStr = [...leftScreen, ...rightScreen.reverse()].join(" ")
                    }
                    if (centerScreen.length >= 2) {
                      riverCurveCenterStr = centerScreen.join(" ")
                    }
                  }

                  // Hover rubber-band preview line + live metric segment length badge.
                  const showRubberband =
                    !isRibbonScalingMode &&
                    Boolean(surfaceAuthoringHoverPos) &&
                    (!isSegmentPairs || worldDraftPts.length % 2 === 1)
                  const hoverProj =
                    showRubberband && surfaceAuthoringHoverPos
                      ? projectWorld(surfaceAuthoringHoverPos)
                      : null
                  const lastWorldPt = worldDraftPts[worldDraftPts.length - 1]
                  const lastProjPt = projectedByIdx[projectedByIdx.length - 1] ?? null
                  const firstProjPt = projectedByIdx[0] ?? null
                  const hoverSegDistM =
                    hoverProj && lastWorldPt && surfaceAuthoringHoverPos
                      ? Math.hypot(
                          surfaceAuthoringHoverPos[0] - lastWorldPt[0],
                          surfaceAuthoringHoverPos[2] - lastWorldPt[2],
                        )
                      : null

                  // Interactive edge midpoint '+' indicators (insert vertex on drag/click).
                  const midpoints: { x: number; y: number; edgeIdx: number }[] = []
                  if (!isRibbonScalingMode && !isSegmentPairs && worldDraftPts.length >= 2) {
                    const nPts = worldDraftPts.length
                    const edgeCount = isClosed ? nPts : nPts - 1
                    for (let i = 0; i < edgeCount; i += 1) {
                      const a = projectedByIdx[i]
                      const b = projectedByIdx[(i + 1) % nPts]
                      if (a && b && Math.hypot(b.x - a.x, b.y - a.y) >= 28) {
                        midpoints.push({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, edgeIdx: i })
                      }
                    }
                  }

                  const isCurvedPatch = surfaceAuthoring.waterKind === "curvedPatch"
                  const corridorFill = isCurvedPatch
                    ? "rgba(129, 140, 248, 0.22)"
                    : "rgba(56, 189, 248, 0.16)"
                  const corridorStroke = isCurvedPatch
                    ? "rgba(129, 140, 248, 0.72)"
                    : "rgba(56, 189, 248, 0.58)"
                  const lineStroke = isParametricLine ? "#38bdf8" : "#f59e0b"
                  const lineDash = isParametricLine
                    ? surfaceAuthoring.parametricLineKind === "dashed"
                      ? "8 5"
                      : undefined
                    : "6 3"

                  return (
                    <div
                      data-testid="surface-authoring-overlay"
                      className="pointer-events-none absolute inset-0 z-18 overflow-hidden"
                    >
                      <svg className="h-full w-full" aria-hidden="true">
                        {riverCorridorStr && (
                          <polygon
                            points={riverCorridorStr}
                            fill={corridorFill}
                            stroke={corridorStroke}
                            strokeWidth={1.2}
                          />
                        )}
                        {isClosed ? (
                          <polygon
                            points={pointsStr}
                            fill="rgba(56, 189, 248, 0.14)"
                            stroke="#f59e0b"
                            strokeWidth={1.8}
                            strokeDasharray="6 3"
                          />
                        ) : isSegmentPairs ? (
                          Array.from({ length: Math.floor(projectedByIdx.length / 2) }, (_, pairIdx) => {
                            const a = projectedByIdx[pairIdx * 2]
                            const b = projectedByIdx[pairIdx * 2 + 1]
                            if (!a || !b) return null
                            return (
                              <line
                                key={`sa-seg-${pairIdx}`}
                                x1={a.x}
                                y1={a.y}
                                x2={b.x}
                                y2={b.y}
                                stroke="#38bdf8"
                                strokeWidth={2.2}
                              />
                            )
                          })
                        ) : riverCurveCenterStr ? (
                          <polyline
                            points={riverCurveCenterStr}
                            fill="none"
                            stroke={isCurvedPatch ? "#a5b4fc" : "#f59e0b"}
                            strokeWidth={1.8}
                            strokeDasharray="6 3"
                          />
                        ) : projectedPts.length >= 2 ? (
                          <polyline
                            points={pointsStr}
                            fill="none"
                            stroke={lineStroke}
                            strokeWidth={isParametricLine ? 2.2 : 1.8}
                            strokeDasharray={lineDash}
                          />
                        ) : null}
                        {hoverProj && lastProjPt && (
                          <g data-testid="surface-authoring-rubberband">
                            <line
                              x1={lastProjPt.x}
                              y1={lastProjPt.y}
                              x2={hoverProj.x}
                              y2={hoverProj.y}
                              stroke="#fbbf24"
                              strokeWidth={1.5}
                              strokeDasharray="4 4"
                              strokeOpacity={0.9}
                            />
                            {!isOpenPath &&
                              worldDraftPts.length >= 2 &&
                              firstProjPt && (
                                <line
                                  x1={hoverProj.x}
                                  y1={hoverProj.y}
                                  x2={firstProjPt.x}
                                  y2={firstProjPt.y}
                                  stroke="#38bdf8"
                                  strokeWidth={1.2}
                                  strokeDasharray="3 4"
                                  strokeOpacity={0.65}
                                />
                              )}
                            <circle
                              cx={hoverProj.x}
                              cy={hoverProj.y}
                              r={3.5}
                              fill="#38bdf8"
                              fillOpacity={0.85}
                              stroke="#ffffff"
                              strokeWidth={1}
                            />
                            {hoverSegDistM !== null && hoverSegDistM > 0.05 && (
                              <text
                                x={hoverProj.x + 10}
                                y={hoverProj.y - 8}
                                fill="#fde68a"
                                fontSize="11"
                                fontWeight={600}
                              >
                                {`${hoverSegDistM.toFixed(1)}m`}
                              </text>
                            )}
                          </g>
                        )}
                        {midpoints.map((mp) => (
                          <g key={`sa-mid-${mp.edgeIdx}`}>
                            <circle
                              cx={mp.x}
                              cy={mp.y}
                              r={4.2}
                              fill="rgba(15, 23, 42, 0.85)"
                              stroke="#38bdf8"
                              strokeWidth={1.2}
                            />
                            <line
                              x1={mp.x - 2.2}
                              y1={mp.y}
                              x2={mp.x + 2.2}
                              y2={mp.y}
                              stroke="#e0f2fe"
                              strokeWidth={1}
                            />
                            <line
                              x1={mp.x}
                              y1={mp.y - 2.2}
                              x2={mp.x}
                              y2={mp.y + 2.2}
                              stroke="#e0f2fe"
                              strokeWidth={1}
                            />
                          </g>
                        ))}
                        {projectedPts.map((pt) => {
                          const origIdx = pt.idx
                          const isSelectedPt =
                            (surfaceAuthoring.selectedPointIndex ??
                              surfaceAuthoring.draftPoints.length - 1) === origIdx
                          const ptWidth = surfaceAuthoring.draftWidths?.[origIdx]
                          const halfBarPx =
                            isRibbon && typeof ptWidth === "number"
                              ? Math.max(8, Math.min(72, ptWidth * 1.6))
                              : 0
                          return (
                            <g key={`sa-pt-${origIdx}`}>
                              {halfBarPx > 0 && (
                                <line
                                  x1={pt.x - halfBarPx}
                                  y1={pt.y}
                                  x2={pt.x + halfBarPx}
                                  y2={pt.y}
                                  stroke={isSelectedPt && isRibbonScalingMode ? "#fbbf24" : "#38bdf8"}
                                  strokeWidth={isSelectedPt && isRibbonScalingMode ? 2.4 : 1.5}
                                  strokeOpacity={0.88}
                                />
                              )}
                              {isSelectedPt && (
                                <circle
                                  cx={pt.x}
                                  cy={pt.y}
                                  r={8.5}
                                  fill="rgba(245, 158, 11, 0.22)"
                                  stroke="#fbbf24"
                                  strokeWidth={1}
                                />
                              )}
                              <circle
                                cx={pt.x}
                                cy={pt.y}
                                r={isSelectedPt ? 5.2 : 4.2}
                                fill={isSelectedPt ? "#fbbf24" : "#f59e0b"}
                                stroke="#fff7ed"
                                strokeWidth={1.4}
                              />
                              <text
                                x={pt.x + 8}
                                y={pt.y - 6}
                                fill="#f8fafc"
                                fontSize="11"
                                fontWeight={600}
                              >
                                {isRibbonScalingMode && typeof ptWidth === "number"
                                  ? `${origIdx + 1} (${ptWidth}m)`
                                  : origIdx + 1}
                              </text>
                            </g>
                          )
                        })}
                      </svg>
                    </div>
                  )
                })()}
                {!board && !previewActive && !disabled && plottingAuthoring && (() => {
                  const stageW = size.width || 800
                  const stageH = size.height || 600
                  const projectedDraft = plottingAuthoring.draftPoints.map((pt) =>
                    project3dWorldToViewport({
                      worldPos: pt,
                      width: stageW,
                      height: stageH,
                      cameraPose: active3dCameraInfo.pose,
                      fovDeg: active3dCameraInfo.fovDeg,
                    }),
                  )
                  const hoverScreen = plottingHover
                    ? { x: plottingHover.localX, y: plottingHover.localY }
                    : null
                  const lastWorld =
                    plottingAuthoring.draftPoints.length > 0
                      ? plottingAuthoring.draftPoints[plottingAuthoring.draftPoints.length - 1]
                      : null
                  const dirMetrics =
                    lastWorld && plottingHover
                      ? (() => {
                          const dx = plottingHover.worldPos[0] - lastWorld[0]
                          const dz = plottingHover.worldPos[2] - lastWorld[2]
                          const dist = Math.hypot(dx, dz)
                          const deg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360
                          return { dist, deg: Math.round(deg) }
                        })()
                      : null
                  const isMil = plottingAuthoring.placementKind === "military"
                  const isPoint = plottingAuthoring.placementKind === "point"
                  const isFixedTwo =
                    plottingAuthoring.completionMode === "fixed-count" &&
                    plottingAuthoring.maxPoints === 2
                  const accentStroke = isMil ? "#f87171" : "#38bdf8"
                  const stepHint = isPoint
                    ? plottingAuthoring.continuousPointMode
                      ? "连续放置：单击落点 · 右键/Esc 结束"
                      : "单击放置标绘位置 · 右键/Esc 取消"
                    : plottingAuthoring.draftPoints.length === 0
                      ? "单击确定起点 · 移动鼠标控制方向"
                      : isFixedTwo
                        ? "移动鼠标控制方向，单击确定终点"
                        : plottingAuthoring.draftPoints.length >= plottingAuthoring.minPoints
                          ? "单击继续加点 · 双击或右键完成绘制"
                          : `移动鼠标控制方向，还需 ${plottingAuthoring.minPoints - plottingAuthoring.draftPoints.length} 个点`

                  const validDraftScreen = projectedDraft.filter(
                    (p): p is { x: number; y: number } => p !== null,
                  )
                  const polyPoints = hoverScreen
                    ? [...validDraftScreen, hoverScreen]
                    : validDraftScreen
                  const isClosedPreview =
                    (plottingAuthoring.placementKind === "polygon" ||
                      plottingAuthoring.pieceType === "fence-manager" ||
                      plottingAuthoring.pieceType === "military-close-curve" ||
                      plottingAuthoring.pieceType === "military-gathering-place") &&
                    polyPoints.length >= 3

                  return (
                    <div
                      data-testid="plotting-cursor-indicator"
                      className="pointer-events-none absolute inset-0 z-18 overflow-hidden"
                    >
                      <svg className="h-full w-full" aria-hidden="true">
                        <defs>
                          <marker
                            id="dt-plot-arrow"
                            viewBox="0 0 10 10"
                            refX="8"
                            refY="5"
                            markerWidth="6.5"
                            markerHeight="6.5"
                            orient="auto-start-reverse"
                          >
                            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#facc15" />
                          </marker>
                        </defs>
                        {isClosedPreview && (
                          <polygon
                            points={polyPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                            fill={isMil ? "rgba(239,68,68,0.16)" : "rgba(56,189,248,0.14)"}
                            stroke={accentStroke}
                            strokeWidth="1.5"
                            strokeDasharray="5 4"
                          />
                        )}
                        {polyPoints.length >= 2 && (
                          <polyline
                            points={polyPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                            fill="none"
                            stroke={accentStroke}
                            strokeWidth="2"
                            strokeDasharray="6 4"
                            markerEnd="url(#dt-plot-arrow)"
                          />
                        )}
                        {projectedDraft.map((pt, idx) =>
                          pt ? (
                            <g key={`draft-pt-${idx}`} transform={`translate(${pt.x}, ${pt.y})`}>
                              <circle r="7" fill="rgba(15,23,42,0.9)" stroke={accentStroke} strokeWidth="2" />
                              <text
                                y="3"
                                textAnchor="middle"
                                fill="#f8fafc"
                                fontSize="9"
                                fontWeight="600"
                              >
                                {idx + 1}
                              </text>
                            </g>
                          ) : null,
                        )}
                        {hoverScreen && (
                          <g transform={`translate(${hoverScreen.x}, ${hoverScreen.y})`}>
                            <circle
                              r="14"
                              fill={isMil ? "rgba(239,68,68,0.14)" : "rgba(56,189,248,0.15)"}
                              stroke={accentStroke}
                              strokeWidth="1.5"
                              strokeDasharray="3 3"
                            />
                            <circle r="3.5" fill="#facc15" />
                          </g>
                        )}
                      </svg>
                      {hoverScreen && plottingHover && (
                        <div
                          data-testid="plotting-mouse-badge"
                          className="absolute flex flex-col gap-0.5 rounded-[4px] border border-sky-400/55 bg-[#0f172a]/92 px-2.5 py-1.5 text-[11px] text-slate-100 shadow-xl backdrop-blur-md"
                          style={{
                            left: Math.min(stageW - 235, Math.max(8, hoverScreen.x + 18)),
                            top: Math.min(stageH - 64, Math.max(44, hoverScreen.y + 16)),
                          }}
                        >
                          <div className="flex items-center gap-1.5 font-semibold">
                            <span
                              className={cn(
                                "inline-block size-2 rounded-full",
                                isMil ? "bg-red-400" : isPoint ? "bg-emerald-400" : "bg-sky-400",
                              )}
                            />
                            <span className="truncate max-w-[180px]">
                              {plottingAuthoring.presetName ?? "标绘绘制"}
                            </span>
                            {dirMetrics && dirMetrics.dist >= 0.05 && (
                              <span className="ml-1 rounded bg-amber-400/20 px-1 py-0.2 text-[10px] font-mono text-amber-300">
                                {dirMetrics.deg}° · {dirMetrics.dist.toFixed(1)}m
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-sky-200/90">{stepHint}</div>
                          <div className="font-mono text-[10px] text-slate-400">
                            X {plottingHover.worldPos[0].toFixed(1)} · Z {plottingHover.worldPos[2].toFixed(1)}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })()}
                {!board &&
                  !previewActive &&
                  !disabled &&
                  !plottingAuthoring &&
                  (() => {
                    const activeTargetId =
                      selectedTwinTarget?.kind === "node"
                        ? selectedTwinTarget.id
                        : effectiveSelectedIds[0]
                    const handleSet = getPlottingControlHandles(effectiveScene, activeTargetId)
                    if (!handleSet || handleSet.handles.length === 0) return null
                    const stageW = size.width || 800
                    const stageH = size.height || 600
                    const projected = handleSet.handles.map((h) => ({
                      handle: h,
                      screen: project3dWorldToViewport({
                        worldPos: h.worldPos,
                        width: stageW,
                        height: stageH,
                        cameraPose: active3dCameraInfo.pose,
                        fovDeg: active3dCameraInfo.fovDeg,
                      }),
                    }))
                    const validPts = projected.filter(
                      (item): item is { handle: (typeof handleSet.handles)[number]; screen: { x: number; y: number } } =>
                        item.screen !== null,
                    )
                    if (validPts.length === 0) return null

                    const targetNode = effectiveScene.nodes?.find((n) => n.id === handleSet.nodeId)
                    const originScreen =
                      handleSet.handles[0]?.role === "aim" && targetNode?.position
                        ? project3dWorldToViewport({
                            worldPos: targetNode.position,
                            width: stageW,
                            height: stageH,
                            cameraPose: active3dCameraInfo.pose,
                            fovDeg: active3dCameraInfo.fovDeg,
                          })
                        : null

                    const midpoints: Array<{ afterIndex: number; x: number; y: number }> = []
                    const allowMidpoints =
                      targetNode?.kind !== "flyline" &&
                      targetNode?.props?.kitPieceType !== "flyline-manager"
                    if (
                      allowMidpoints &&
                      validPts.length >= 2 &&
                      handleSet.handles[0]?.role !== "aim" &&
                      onPlottingMidpointInsert
                    ) {
                      const pairCount = handleSet.closed ? validPts.length : validPts.length - 1
                      for (let i = 0; i < pairCount; i += 1) {
                        const a = validPts[i]
                        const b = validPts[(i + 1) % validPts.length]
                        if (Math.hypot(b.screen.x - a.screen.x, b.screen.y - a.screen.y) >= 36) {
                          midpoints.push({
                            afterIndex: a.handle.index,
                            x: (a.screen.x + b.screen.x) * 0.5,
                            y: (a.screen.y + b.screen.y) * 0.5,
                          })
                        }
                      }
                    }

                    const lineCoords = handleSet.closed && validPts.length >= 3
                      ? [...validPts, validPts[0]]
                      : validPts

                    return (
                      <div
                        data-testid="plotting-control-handles"
                        className="pointer-events-none absolute inset-0 z-18 overflow-hidden"
                      >
                        <svg className="h-full w-full" aria-hidden="true">
                          <defs>
                            <marker
                              id="dt-handle-dir-arrow"
                              viewBox="0 0 10 10"
                              refX="8"
                              refY="5"
                              markerWidth="6"
                              markerHeight="6"
                              orient="auto-start-reverse"
                            >
                              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#facc15" />
                            </marker>
                          </defs>
                          {originScreen && validPts[0] && (
                            <line
                              x1={originScreen.x}
                              y1={originScreen.y}
                              x2={validPts[0].screen.x}
                              y2={validPts[0].screen.y}
                              stroke="#38bdf8"
                              strokeWidth="1.75"
                              strokeDasharray="5 4"
                              markerEnd="url(#dt-handle-dir-arrow)"
                            />
                          )}
                          {lineCoords.length >= 2 && (
                            <polyline
                              points={lineCoords
                                .map((p) => `${p.screen.x.toFixed(1)},${p.screen.y.toFixed(1)}`)
                                .join(" ")}
                              fill="none"
                              stroke="rgba(250,204,21,0.72)"
                              strokeWidth="1.6"
                              strokeDasharray="5 4"
                              markerEnd={!handleSet.closed ? "url(#dt-handle-dir-arrow)" : undefined}
                            />
                          )}
                        </svg>
                        {midpoints.map((mp) => (
                          <button
                            key={`mid-${mp.afterIndex}`}
                            type="button"
                            title="拖拽中点插入新控制点"
                            data-plotting-midpoint={mp.afterIndex}
                            onPointerDown={(e) => {
                              if (e.button !== 0) return
                              e.stopPropagation()
                              const worldPos = projectClientTo3dGround(e.clientX, e.clientY)
                              const inserted = onPlottingMidpointInsert?.(
                                handleSet.nodeId,
                                mp.afterIndex,
                                worldPos,
                              )
                              if (inserted !== null && inserted !== undefined) {
                                draggingPlottingHandleRef.current = {
                                  nodeId: handleSet.nodeId,
                                  handleIndex: inserted,
                                  pointerId: e.pointerId,
                                }
                                try {
                                  stageRef.current?.setPointerCapture?.(e.pointerId)
                                } catch {
                                  /* ignore synthetic pointer capture errors */
                                }
                              }
                            }}
                            className="pointer-events-auto absolute flex size-4 -translate-x-1/2 -translate-y-1/2 cursor-copy items-center justify-center rounded-full border border-sky-300/80 bg-slate-900/85 text-[10px] font-bold text-sky-300 shadow hover:scale-115 hover:bg-sky-600 hover:text-white"
                            style={{ left: mp.x, top: mp.y }}
                          >
                            +
                          </button>
                        ))}
                        {validPts.map(({ handle, screen }) => {
                          const isStart = handle.role === "start"
                          const isEndOrAim = handle.role === "end" || handle.role === "aim"
                          return (
                            <button
                              key={`handle-${handle.index}`}
                              type="button"
                              title={`拖拽${handle.label}调整位置与方向`}
                              data-plotting-handle={handle.index}
                              data-plotting-handle-role={handle.role}
                              onPointerDown={(e) => {
                                if (e.button !== 0) return
                                e.stopPropagation()
                                draggingPlottingHandleRef.current = {
                                  nodeId: handleSet.nodeId,
                                  handleIndex: handle.index,
                                  pointerId: e.pointerId,
                                }
                                try {
                                  stageRef.current?.setPointerCapture?.(e.pointerId)
                                } catch {
                                  /* ignore synthetic pointer capture errors */
                                }
                              }}
                              className={cn(
                                "pointer-events-auto absolute flex -translate-x-1/2 -translate-y-1/2 cursor-grab items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold shadow-md transition-transform hover:scale-110 active:cursor-grabbing",
                                isStart
                                  ? "border-emerald-300 bg-emerald-950/90 text-emerald-200"
                                  : isEndOrAim
                                    ? "border-amber-300 bg-amber-950/92 text-amber-200"
                                    : "border-sky-300 bg-slate-900/90 text-sky-100",
                              )}
                              style={{ left: screen.x, top: screen.y }}
                            >
                              <span
                                className={cn(
                                  "inline-block size-2 rounded-full",
                                  isStart
                                    ? "bg-emerald-400"
                                    : isEndOrAim
                                      ? "bg-amber-400"
                                      : "bg-sky-400",
                                )}
                              />
                              <span>{handle.label}</span>
                            </button>
                          )
                        })}
                      </div>
                    )
                  })()}
                {!board &&
                  isTwinEditMode &&
                  !previewActive &&
                  !disabled &&
                  activeBrushMode === "vegetationBrush" &&
                  effectiveModelBrushHover &&
                  (() => {
                    const targetId =
                      selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
                        ? selectedTwinTarget.id
                        : effectiveSelectedIds[0]
                    const vegNode = targetId
                      ? (effectiveScene.nodes ?? []).find(
                          (n) =>
                            isVegetationBrushNode(n) &&
                            (n.id === targetId || n.props?.sourceLayerId === targetId),
                        )
                      : undefined
                    if (!vegNode) return null
                    const tool = readVegetationBrushToolParams(vegNode.props)
                    const stageW = size.width || 800
                    const stageH = size.height || 600
                    const previewRadius = Math.max(
                      0.5,
                      Math.min(200, tool.mode === "add" ? 1.5 : tool.brushRadius),
                    )
                    const previewShape = tool.mode === "add" ? "circle" : tool.brushShape
                    const previewSoftness = tool.mode === "add" ? 0 : 0.45
                    const curVegParamsKey = `${previewRadius}|${previewShape}|${previewSoftness}|0`
                    const reuseVegConformed = effectiveModelBrushHover.paramsKey === curVegParamsKey
                    const outerWorld =
                      reuseVegConformed &&
                      effectiveModelBrushHover.conformedOuter &&
                      effectiveModelBrushHover.conformedOuter.length >= 3
                        ? effectiveModelBrushHover.conformedOuter
                        : buildBrushFootprintWorldPoints(
                            [
                              effectiveModelBrushHover.worldPos[0],
                              effectiveModelBrushHover.worldPos[1],
                              effectiveModelBrushHover.worldPos[2],
                            ],
                            previewRadius,
                            previewShape,
                          )
                    const innerWorld =
                      tool.mode !== "add"
                        ? reuseVegConformed &&
                          effectiveModelBrushHover.conformedInner &&
                          effectiveModelBrushHover.conformedInner.length >= 3
                          ? effectiveModelBrushHover.conformedInner
                          : buildBrushFootprintWorldPoints(
                              [
                                effectiveModelBrushHover.worldPos[0],
                                effectiveModelBrushHover.worldPos[1],
                                effectiveModelBrushHover.worldPos[2],
                              ],
                              previewRadius * 0.55,
                              previewShape,
                            )
                        : []
                    const trailWorld =
                      effectiveModelBrushHover.conformedTrail &&
                      effectiveModelBrushHover.conformedTrail.length >= 2
                        ? effectiveModelBrushHover.conformedTrail
                        : effectiveModelBrushHover.stroke
                    const projectPt = (pt: Vector) =>
                      project3dWorldToViewport({
                        worldPos: pt,
                        width: stageW,
                        height: stageH,
                        cameraPose: active3dCameraInfo.pose,
                        fovDeg: active3dCameraInfo.fovDeg,
                      })
                    const footprintScreen = outerWorld
                      .map(projectPt)
                      .filter((p): p is { x: number; y: number } => p !== null)
                    const innerScreen = innerWorld
                      .map(projectPt)
                      .filter((p): p is { x: number; y: number } => p !== null)
                    const groundHoverY =
                      effectiveModelBrushHover.centerGroundY ?? effectiveModelBrushHover.worldPos[1]
                    const centerWorld = effectiveModelBrushHover.conformedCenter ?? [
                      effectiveModelBrushHover.worldPos[0],
                      groundHoverY + 0.22,
                      effectiveModelBrushHover.worldPos[2],
                    ]
                    const centerScreen = projectPt(centerWorld)
                    const trailScreen = trailWorld
                      .map(projectPt)
                      .filter((p): p is { x: number; y: number } => p !== null)
                    const isErase = tool.mode === "erase"
                    const strokeColor = isErase ? "#fb7185" : "#34d399"
                    const fillColor = isErase ? "rgba(251,113,133,0.16)" : "rgba(52,211,153,0.16)"
                    const isTerrainConformed = Boolean(
                      effectiveModelBrushHover.hasTerrainSample &&
                        effectiveModelBrushHover.conformedOuter &&
                        effectiveModelBrushHover.conformedOuter.length >= 3,
                    )
                    const badgeLabel = isErase
                      ? `橡皮擦 · ${previewShape === "square" ? "方形" : "圆形"} R=${tool.brushRadius.toFixed(1)}m · Y=${groundHoverY.toFixed(1)}m`
                      : tool.mode === "add"
                        ? `单击放置植被 · Y=${groundHoverY.toFixed(1)}m`
                        : `${previewShape === "square" ? "方形" : "圆形"}笔刷 · R=${tool.brushRadius.toFixed(1)}m · 密度${Math.round(tool.paintDensity)}`

                    return (
                      <div
                        data-testid="vegetation-brush-preview"
                        data-brush-shape={previewShape}
                        data-brush-tool={tool.mode}
                        data-terrain-conformed={isTerrainConformed ? "true" : "false"}
                        data-normal-biased={isTerrainConformed ? "true" : "false"}
                        className="pointer-events-none absolute inset-0 z-18 overflow-hidden"
                      >
                        <svg className="h-full w-full" aria-hidden="true">
                          {trailScreen.length >= 2 && (
                            <polyline
                              points={trailScreen
                                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                .join(" ")}
                              fill="none"
                              stroke={strokeColor}
                              strokeWidth="2.5"
                              strokeOpacity="0.65"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          )}
                          {footprintScreen.length >= 3 && (
                            <>
                              <polygon
                                points={footprintScreen
                                  .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                  .join(" ")}
                                fill={fillColor}
                                stroke={strokeColor}
                                strokeWidth="4.2"
                                strokeOpacity="0.22"
                              />
                              <polygon
                                points={footprintScreen
                                  .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                  .join(" ")}
                                fill="none"
                                stroke={strokeColor}
                                strokeWidth="1.9"
                                strokeDasharray={isErase ? "4 3" : "6 3"}
                              />
                            </>
                          )}
                          {innerScreen.length >= 3 && (
                            <polygon
                              points={innerScreen
                                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                .join(" ")}
                              fill="none"
                              stroke={strokeColor}
                              strokeWidth="1.15"
                              strokeOpacity="0.65"
                              strokeDasharray="3 3"
                            />
                          )}
                          {centerScreen && (
                            <g transform={`translate(${centerScreen.x.toFixed(1)}, ${centerScreen.y.toFixed(1)})`}>
                              <line x1="-6" y1="0" x2="6" y2="0" stroke={strokeColor} strokeWidth="1.5" />
                              <line x1="0" y1="-6" x2="0" y2="6" stroke={strokeColor} strokeWidth="1.5" />
                              <circle r="2.5" fill={strokeColor} />
                            </g>
                          )}
                        </svg>
                        {centerScreen && (
                          <div
                            className={cn(
                              "absolute whitespace-nowrap rounded-[3px] border px-2 py-0.5 text-[10px] font-medium shadow-md backdrop-blur-sm",
                              isErase
                                ? "border-rose-400/60 bg-rose-950/90 text-rose-100"
                                : "border-emerald-400/60 bg-emerald-950/90 text-emerald-100",
                            )}
                            style={{
                              left: clamp(centerScreen.x + 14, 8, Math.max(8, stageW - 240)),
                              top: clamp(centerScreen.y - 26, 48, Math.max(48, stageH - 32)),
                            }}
                          >
                            {badgeLabel}
                          </div>
                        )}
                        <div
                          data-testid="vegetation-brush-shortcuts-hint"
                          className="pointer-events-none absolute bottom-3 left-1/2 z-18 -translate-x-1/2 whitespace-nowrap rounded-[4px] border border-white/10 bg-[#131415]/82 px-3 py-1 text-[11px] text-[#cbd5e1] shadow-md backdrop-blur-sm"
                        >
                          左键刷种/单点 · [ ] / Shift+滚轮 调半径 · Alt+左键 旋转视角 · Esc 退出绘制
                        </div>
                      </div>
                    )
                  })()}
                {!board &&
                  isTwinEditMode &&
                  !previewActive &&
                  !disabled &&
                  (activeBrushMode === "terrainSculpt" || activeBrushMode === "materialBrush") &&
                  effectiveModelBrushHover &&
                  (() => {
                    const nodes = effectiveScene.nodes ?? []
                    let surfaceNode: TwinSceneNode | undefined
                    let isSelectedMaterialLayer = false
                    if (selectedTwinTarget?.kind === "material") {
                      surfaceNode = nodes.find(
                        (n) => n.kind === "materialBrush" && n.materialId === selectedTwinTarget.id,
                      )
                    } else {
                      const targetId =
                        selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
                          ? selectedTwinTarget.id
                          : effectiveSelectedIds[0]
                      surfaceNode = targetId
                        ? nodes.find(
                            (n) => n.id === targetId || n.props?.sourceLayerId === targetId,
                          )
                        : undefined
                      if (surfaceNode?.props?.kitPieceType === "terrain-material-layer") {
                        isSelectedMaterialLayer = true
                        const byId = new Map(nodes.map((n) => [n.id, n]))
                        let cur = surfaceNode.parentId ? byId.get(surfaceNode.parentId) : undefined
                        const seen = new Set<string>([surfaceNode.id])
                        while (cur && !seen.has(cur.id)) {
                          seen.add(cur.id)
                          if (cur.kind === "materialBrush") {
                            surfaceNode = cur
                            break
                          }
                          cur = cur.parentId ? byId.get(cur.parentId) : undefined
                        }
                      }
                    }
                    if (!surfaceNode) return null
                    const isTerrainMode = activeBrushMode === "terrainSculpt"
                    const isWaterChannel =
                      !isTerrainMode &&
                      !isSelectedMaterialLayer &&
                      (selectedTwinTarget?.kind === "material" ||
                        surfaceNode.props?.activeBrushChannel === "water")
                    const rawRadius = isTerrainMode
                      ? Number(surfaceNode.props?.brushSize ?? 100) * 0.5
                      : Number(
                          surfaceNode.props?.brushRadius ?? surfaceNode.props?.["brush-radius"] ?? 2,
                        )
                    const previewRadius = Math.max(
                      0.5,
                      Math.min(500, Number.isFinite(rawRadius) ? rawRadius : 4),
                    )
                    const previewShape: "circle" | "square" =
                      !isWaterChannel && surfaceNode.props?.brushShape === "square" ? "square" : "circle"
                    const softness = isWaterChannel
                      ? 0
                      : Math.max(
                          0,
                          Math.min(0.95, Number(surfaceNode.props?.brushSoftness ?? 0.1) || 0),
                        )
                    const innerRadius = previewRadius * Math.max(0.12, 1 - softness)
                    const isErase =
                      Boolean(surfaceNode.props?.eraseMode) ||
                      surfaceNode.props?.materialToolMode === "erase"
                    const terrainAction =
                      isTerrainMode && !isSelectedMaterialLayer
                        ? resolveEffectiveTerrainSculptAction(
                            resolveTerrainSculptMode(surfaceNode.props),
                            brushModifiers,
                          )
                        : null
                    const previewIncludeHoles =
                      terrainAction === "holeCarve" || terrainAction === "holeRestore"
                    const stageW = size.width || 800
                    const stageH = size.height || 600
                    const curParamsKey = `${previewRadius}|${previewShape}|${softness}|${previewIncludeHoles ? 1 : 0}`
                    const reuseConformed = effectiveModelBrushHover.paramsKey === curParamsKey
                    const conformedOuter =
                      reuseConformed && effectiveModelBrushHover.conformedOuter
                        ? effectiveModelBrushHover.conformedOuter
                        : buildBrushFootprintWorldPoints(
                            effectiveModelBrushHover.worldPos,
                            previewRadius,
                            previewShape,
                          )
                    const conformedInner =
                      reuseConformed && effectiveModelBrushHover.conformedInner
                        ? effectiveModelBrushHover.conformedInner
                        : softness > 0.02
                          ? buildBrushFootprintWorldPoints(
                              effectiveModelBrushHover.worldPos,
                              innerRadius,
                              previewShape,
                            )
                          : []
                    const conformedTrail =
                      reuseConformed && effectiveModelBrushHover.conformedTrail
                        ? effectiveModelBrushHover.conformedTrail
                        : effectiveModelBrushHover.stroke
                    const projectPts = (pts: [number, number, number][]) =>
                      pts
                        .map((pt) =>
                          project3dWorldToViewport({
                            worldPos: pt,
                            width: stageW,
                            height: stageH,
                            cameraPose: active3dCameraInfo.pose,
                            fovDeg: active3dCameraInfo.fovDeg,
                          }),
                        )
                        .filter((p): p is { x: number; y: number } => p !== null)
                    const outerScreen = projectPts(conformedOuter)
                    const innerScreen = projectPts(conformedInner)
                    const centerScreen = project3dWorldToViewport({
                      worldPos:
                        reuseConformed && effectiveModelBrushHover.conformedCenter
                          ? effectiveModelBrushHover.conformedCenter
                          : effectiveModelBrushHover.worldPos,
                      width: stageW,
                      height: stageH,
                      cameraPose: active3dCameraInfo.pose,
                      fovDeg: active3dCameraInfo.fovDeg,
                    })
                    const trailScreen = projectPts(conformedTrail)

                    let strokeColor = "#0089ff"
                    let fillColor = "rgba(0,137,255,0.14)"
                    let badgeText = ""
                    let isHoleOutline = false
                    if (terrainAction) {
                      switch (terrainAction) {
                        case "raise":
                          strokeColor = "#0089ff"
                          fillColor = "rgba(0,137,255,0.15)"
                          badgeText = brushModifiers.ctrlKey ? "隆起 (Ctrl)" : "隆起"
                          break
                        case "lower":
                          strokeColor = "#f59e0b"
                          fillColor = "rgba(245,158,11,0.15)"
                          badgeText = brushModifiers.ctrlKey ? "下凹 (Ctrl)" : "下凹"
                          break
                        case "smooth":
                          strokeColor = "#a855f7"
                          fillColor = "rgba(168,85,247,0.15)"
                          badgeText = brushModifiers.shiftKey ? "平滑 (Shift)" : "平滑"
                          break
                        case "flatten":
                          strokeColor = "#06b6d4"
                          fillColor = "rgba(6,182,212,0.15)"
                          badgeText = "压平"
                          break
                        case "flattenZero":
                          strokeColor = "#14b8a6"
                          fillColor = "rgba(20,184,166,0.16)"
                          badgeText = "压平归零 (Ctrl)"
                          break
                        case "holeCarve":
                          strokeColor = "#f43f5e"
                          fillColor = "rgba(244,63,94,0.14)"
                          badgeText = "挖洞透空"
                          isHoleOutline = true
                          break
                        case "holeRestore":
                          strokeColor = "#10b981"
                          fillColor = "rgba(16,185,129,0.16)"
                          badgeText = "填补洞口 (Ctrl)"
                          break
                      }
                    } else if (isSelectedMaterialLayer && isTerrainMode) {
                      strokeColor = brushModifiers.ctrlKey ? "#fb7185" : "#22c55e"
                      fillColor = brushModifiers.ctrlKey
                        ? "rgba(251,113,133,0.14)"
                        : "rgba(34,197,94,0.14)"
                      badgeText = brushModifiers.ctrlKey ? "擦除材质层 (Ctrl)" : "绘制材质层"
                    } else if (isErase) {
                      strokeColor = "#fb7185"
                      fillColor = "rgba(251,113,133,0.12)"
                    } else if (isWaterChannel) {
                      strokeColor = "#38bdf8"
                      fillColor = "rgba(56,189,248,0.14)"
                    }
                    const hoverY = effectiveModelBrushHover.worldPos[1]

                    return (
                      <div
                        data-testid="surface-brush-preview"
                        data-brush-mode={activeBrushMode}
                        data-brush-shape={previewShape}
                        data-terrain-action={terrainAction ?? undefined}
                        className="pointer-events-none absolute inset-0 z-18 overflow-hidden"
                      >
                        <svg className="h-full w-full" aria-hidden="true">
                          {trailScreen.length >= 2 && (
                            <polyline
                              points={trailScreen
                                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                .join(" ")}
                              fill="none"
                              stroke={strokeColor}
                              strokeWidth="2.2"
                              strokeOpacity="0.65"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          )}
                          {outerScreen.length >= 3 && (
                            <polygon
                              points={outerScreen
                                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                .join(" ")}
                              fill={fillColor}
                              stroke={strokeColor}
                              strokeWidth="1.9"
                              strokeDasharray={isHoleOutline ? "6 4" : undefined}
                            />
                          )}
                          {innerScreen.length >= 3 && (
                            <polygon
                              points={innerScreen
                                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                .join(" ")}
                              fill="none"
                              stroke={strokeColor}
                              strokeWidth="1.1"
                              strokeOpacity="0.65"
                              strokeDasharray="4 3"
                            />
                          )}
                          {centerScreen && (
                            <g transform={`translate(${centerScreen.x.toFixed(1)}, ${centerScreen.y.toFixed(1)})`}>
                              <line x1="-5" y1="0" x2="5" y2="0" stroke={strokeColor} strokeWidth="1.4" />
                              <line x1="0" y1="-5" x2="0" y2="5" stroke={strokeColor} strokeWidth="1.4" />
                              <circle r="2" fill={strokeColor} />
                            </g>
                          )}
                        </svg>
                        {isTerrainMode && centerScreen && badgeText && (
                          <div
                            data-testid="terrain-brush-cursor-badge"
                            className="absolute whitespace-nowrap rounded-[3px] border border-white/20 bg-[#131415]/88 px-2 py-0.5 text-[10px] font-medium text-[#e5eaf2] shadow-md backdrop-blur-sm"
                            style={{
                              left: clamp(centerScreen.x + 14, 8, Math.max(8, stageW - 210)),
                              top: clamp(centerScreen.y - 26, 48, Math.max(48, stageH - 42)),
                              borderColor: `${strokeColor}99`,
                            }}
                          >
                            {badgeText} · R {previewRadius.toFixed(1)}m · Y {hoverY.toFixed(1)}m
                          </div>
                        )}
                      </div>
                    )
                  })()}
                {!board &&
                  isTwinEditMode &&
                  !previewActive &&
                  !disabled &&
                  activeBrushMode === "terrainSculpt" && (
                    <div
                      data-testid="terrain-brush-shortcuts-hint"
                      className="pointer-events-none absolute bottom-3 left-1/2 z-18 -translate-x-1/2 whitespace-nowrap rounded-[4px] border border-white/10 bg-[#131415]/82 px-3 py-1 text-[11px] text-[#cbd5e1] shadow-md backdrop-blur-sm"
                    >
                      {activeSurfaceBrushParams?.isSelectedMaterialLayer
                        ? "左键绘制材质层 · Ctrl 擦除 · [ ] / Shift+滚轮 调大小 · Shift+[ ] 调强度 · B 暂停/启用 · Alt+左键 旋转视角 · Ctrl/Cmd+Z 撤销"
                        : "左键雕刻 · Ctrl 反向/填补 · Shift 平滑 · [ ] / Shift+滚轮 调大小 · 1-5 切工具 · B 暂停/启用 · Alt+左键 旋转视角 · Ctrl/Cmd+Z 撤销"}
                    </div>
                  )}
                {!board &&
                  isTwinEditMode &&
                  !previewActive &&
                  !disabled &&
                  (() => {
                    const selectedPathId =
                      activeModelPathId ??
                      (selectedTwinTarget?.kind === "node"
                        ? selectedTwinTarget.id
                        : effectiveSelectedIds[0])
                    const pathNode = selectedPathId
                      ? (effectiveScene.nodes ?? []).find(
                          (n) => n.id === selectedPathId && isSplinePathEditableNode(n),
                        )
                      : undefined
                    if (!pathNode) return null
                    const cfg = readModelPathConfig(pathNode)
                    const stageW = size.width || 800
                    const stageH = size.height || 600
                    const curveWorld = sampleModelPathCurvePolyline(cfg)
                    const curveScreen = curveWorld
                      .map((pt) =>
                        project3dWorldToViewport({
                          worldPos: pt,
                          width: stageW,
                          height: stageH,
                          cameraPose: active3dCameraInfo.pose,
                          fovDeg: active3dCameraInfo.fovDeg,
                        }),
                      )
                      .filter((p): p is { x: number; y: number } => p !== null)

                    const handleScreens = cfg.waypoints.map((wp, idx) => ({
                      index: idx,
                      worldPos: [
                        wp[0] + cfg.offset[0],
                        wp[1] + cfg.offset[1],
                        wp[2] + cfg.offset[2],
                      ] as Vector,
                      screen: project3dWorldToViewport({
                        worldPos: [
                          wp[0] + cfg.offset[0],
                          wp[1] + cfg.offset[1],
                          wp[2] + cfg.offset[2],
                        ],
                        width: stageW,
                        height: stageH,
                        cameraPose: active3dCameraInfo.pose,
                        fovDeg: active3dCameraInfo.fovDeg,
                      }),
                    }))
                    const validHandles = handleScreens.filter(
                      (h): h is { index: number; worldPos: Vector; screen: { x: number; y: number } } =>
                        h.screen !== null,
                    )

                    const hoverScreen =
                      activeModelPathId === pathNode.id && modelPathHoverWorld
                        ? project3dWorldToViewport({
                            worldPos: [
                              modelPathHoverWorld[0] + cfg.offset[0],
                              modelPathHoverWorld[1] + cfg.offset[1],
                              modelPathHoverWorld[2] + cfg.offset[2],
                            ],
                            width: stageW,
                            height: stageH,
                            cameraPose: active3dCameraInfo.pose,
                            fovDeg: active3dCameraInfo.fovDeg,
                          })
                        : null
                    const lastHandle = validHandles[validHandles.length - 1]

                    const midpoints: Array<{ afterIndex: number; x: number; y: number; worldPos: Vector }> = []
                    if (validHandles.length >= 2 && onModelPathPointInsert) {
                      const pairCount = cfg.closed ? validHandles.length : validHandles.length - 1
                      for (let i = 0; i < pairCount; i += 1) {
                        const a = validHandles[i]!
                        const b = validHandles[(i + 1) % validHandles.length]!
                        if (Math.hypot(b.screen.x - a.screen.x, b.screen.y - a.screen.y) >= 34) {
                          midpoints.push({
                            afterIndex: a.index,
                            x: (a.screen.x + b.screen.x) * 0.5,
                            y: (a.screen.y + b.screen.y) * 0.5,
                            worldPos: [
                              (cfg.waypoints[a.index]![0] + cfg.waypoints[b.index]![0]) * 0.5,
                              (cfg.waypoints[a.index]![1] + cfg.waypoints[b.index]![1]) * 0.5,
                              (cfg.waypoints[a.index]![2] + cfg.waypoints[b.index]![2]) * 0.5,
                            ],
                          })
                        }
                      }
                    }

                    let pathLenM = 0
                    for (let i = 1; i < curveWorld.length; i += 1) {
                      const prev = curveWorld[i - 1]!
                      const cur = curveWorld[i]!
                      pathLenM += Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2])
                    }

                    return (
                      <div
                        data-testid="model-path-overlay"
                        data-path-line-type={cfg.lineType}
                        className="pointer-events-none absolute inset-0 z-18 overflow-hidden"
                      >
                        <div
                          data-testid="model-path-metrics-badge"
                          className="pointer-events-none absolute bottom-3 left-1/2 z-18 -translate-x-1/2 whitespace-nowrap rounded-[4px] border border-white/10 bg-[#131415]/84 px-3 py-1 text-[11px] text-[#cbd5e1] shadow-md backdrop-blur-sm"
                        >
                          {`路径控制点 ${cfg.waypoints.length} 个 · 总长 ${pathLenM.toFixed(1)}m · 拖拽移动 / Alt+拖拽调高 / 点击「+」插点 / 双击或右键删点`}
                        </div>
                        <svg className="h-full w-full" aria-hidden="true">
                          {curveScreen.length >= 2 && (
                            <polyline
                              points={curveScreen
                                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                .join(" ")}
                              fill="none"
                              stroke={cfg.lineType === "curve" ? "#38bdf8" : "#f59e0b"}
                              strokeWidth="2.2"
                              strokeDasharray="6 4"
                            />
                          )}
                          {lastHandle && hoverScreen && (
                            <line
                              x1={lastHandle.screen.x}
                              y1={lastHandle.screen.y}
                              x2={hoverScreen.x}
                              y2={hoverScreen.y}
                              stroke="#38bdf8"
                              strokeWidth="1.5"
                              strokeDasharray="4 4"
                              strokeOpacity="0.8"
                            />
                          )}
                        </svg>
                        {midpoints.map((mp) => (
                          <button
                            key={`mpath-mid-${mp.afterIndex}`}
                            type="button"
                            title="点击插入新路径控制点"
                            data-model-path-midpoint={mp.afterIndex}
                            onPointerDown={(e) => {
                              if (e.button !== 0) return
                              e.stopPropagation()
                              onModelPathPointInsert?.(pathNode.id, mp.afterIndex, mp.worldPos)
                            }}
                            className="pointer-events-auto absolute flex size-4 -translate-x-1/2 -translate-y-1/2 cursor-copy items-center justify-center rounded-full border border-sky-300/80 bg-slate-900/90 text-[10px] font-bold text-sky-200 shadow hover:scale-115 hover:bg-sky-600 hover:text-white"
                            style={{ left: mp.x, top: mp.y }}
                          >
                            +
                          </button>
                        ))}
                        {validHandles.map(({ index, screen }) => (
                          <button
                            key={`mpath-handle-${index}`}
                            type="button"
                            title="拖拽移动路径点 · 按住 Alt 垂直调节高度(Y) · 双击删除该点"
                            data-model-path-handle={index}
                            onPointerDown={(e) => {
                              if (e.button !== 0) return
                              e.stopPropagation()
                              const curWp = cfg.waypoints[index] ?? [0, 0, 0]
                              draggingModelPathHandleRef.current = {
                                pathNodeId: pathNode.id,
                                pointIndex: index,
                                pointerId: e.pointerId,
                                startClientY: e.clientY,
                                startWaypoint: [curWp[0], curWp[1], curWp[2]],
                                altMode: e.altKey,
                                lastPos: [curWp[0], curWp[1], curWp[2]],
                              }
                              try {
                                e.currentTarget.setPointerCapture?.(e.pointerId)
                              } catch {
                                /* ignore synthetic pointer capture errors */
                              }
                            }}
                            onPointerMove={(e) => {
                              const drag = draggingModelPathHandleRef.current
                              if (!drag || drag.pointerId !== e.pointerId) return
                              e.stopPropagation()
                              if (e.altKey) {
                                drag.altMode = true
                                const nextY = Number(
                                  (drag.startWaypoint[1] + (drag.startClientY - e.clientY) * 0.05).toFixed(3),
                                )
                                const nextPos: Vector = [
                                  drag.startWaypoint[0],
                                  nextY,
                                  drag.startWaypoint[2],
                                ]
                                drag.lastPos = nextPos
                                onModelPathPointDrag?.(
                                  drag.pathNodeId,
                                  drag.pointIndex,
                                  nextPos,
                                  false,
                                )
                                return
                              }
                              if (drag.altMode) {
                                const nextY = Number(
                                  (drag.startWaypoint[1] + (drag.startClientY - e.clientY) * 0.05).toFixed(3),
                                )
                                const nextPos: Vector = [
                                  drag.startWaypoint[0],
                                  nextY,
                                  drag.startWaypoint[2],
                                ]
                                drag.lastPos = nextPos
                                onModelPathPointDrag?.(
                                  drag.pathNodeId,
                                  drag.pointIndex,
                                  nextPos,
                                  false,
                                )
                                return
                              }
                              const wp = projectClientTo3dGround(e.clientX, e.clientY)
                              const nextPos: Vector = [
                                wp[0] - cfg.offset[0],
                                drag.startWaypoint[1],
                                wp[2] - cfg.offset[2],
                              ]
                              drag.lastPos = nextPos
                              onModelPathPointDrag?.(
                                drag.pathNodeId,
                                drag.pointIndex,
                                nextPos,
                                false,
                              )
                            }}
                            onPointerUp={(e) => {
                              const drag = draggingModelPathHandleRef.current
                              if (!drag || drag.pointerId !== e.pointerId) return
                              e.stopPropagation()
                              draggingModelPathHandleRef.current = null
                              try {
                                if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                                  e.currentTarget.releasePointerCapture(e.pointerId)
                                }
                              } catch {
                                /* ignore synthetic pointer release errors */
                              }
                              if (e.altKey || drag.altMode) {
                                const nextY = Number(
                                  (drag.startWaypoint[1] + (drag.startClientY - e.clientY) * 0.05).toFixed(3),
                                )
                                onModelPathPointDrag?.(
                                  drag.pathNodeId,
                                  drag.pointIndex,
                                  [drag.startWaypoint[0], nextY, drag.startWaypoint[2]],
                                  true,
                                )
                                return
                              }
                              const wp = projectClientTo3dGround(e.clientX, e.clientY)
                              onModelPathPointDrag?.(
                                drag.pathNodeId,
                                drag.pointIndex,
                                [
                                  wp[0] - cfg.offset[0],
                                  drag.startWaypoint[1],
                                  wp[2] - cfg.offset[2],
                                ],
                                true,
                              )
                            }}
                            onPointerCancel={(e) => {
                              if (draggingModelPathHandleRef.current?.pointerId === e.pointerId) {
                                draggingModelPathHandleRef.current = null
                              }
                            }}
                            onDoubleClick={(e) => {
                              e.stopPropagation()
                              if (cfg.waypoints.length > 2) {
                                onModelPathPointRemove?.(pathNode.id, index)
                              }
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              if (cfg.waypoints.length > 2) {
                                onModelPathPointRemove?.(pathNode.id, index)
                              }
                            }}
                            className={cn(
                              "pointer-events-auto absolute flex size-5 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded-full border text-[10px] font-bold shadow-md transition-transform hover:scale-110 active:cursor-grabbing",
                              index === 0
                                ? "border-emerald-300 bg-emerald-950/95 text-emerald-200"
                                : index === cfg.waypoints.length - 1
                                  ? "border-amber-300 bg-amber-950/95 text-amber-200"
                                  : "border-sky-300 bg-slate-900/95 text-sky-100",
                            )}
                            style={{ left: screen.x, top: screen.y }}
                          >
                            {index + 1}
                          </button>
                        ))}
                      </div>
                    )
                  })()}
                {!board &&
                  isTwinEditMode &&
                  !previewActive &&
                  !disabled &&
                  modelGroundPickActive &&
                  modelViewportToolMode === "library-add" &&
                  !activeModelPathId &&
                  modelPlaceHover &&
                  (() => {
                    const targetId =
                      selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
                        ? selectedTwinTarget.id
                        : effectiveSelectedIds[0]
                    const nodes = effectiveScene.nodes ?? []
                    const selectedNode = targetId
                      ? nodes.find((n) => n.id === targetId || n.props?.sourceLayerId === targetId)
                      : undefined
                    const manager =
                      selectedNode?.props?.kitPieceType === "model-manager-v2"
                        ? selectedNode
                        : selectedNode?.parentId
                          ? nodes.find(
                              (n) =>
                                n.id === selectedNode.parentId &&
                                n.props?.kitPieceType === "model-manager-v2",
                            )
                          : undefined
                    if (!manager) return null
                    const opts = libraryPlacementOptions ?? DEFAULT_LIBRARY_PLACEMENT_OPTIONS
                    const defSize: Vector =
                      Array.isArray(manager.props?.defaultSize) && manager.props.defaultSize.length >= 3
                        ? [
                            Number(manager.props.defaultSize[0]) || 1.8,
                            Number(manager.props.defaultSize[1]) || 3,
                            Number(manager.props.defaultSize[2]) || 1.8,
                          ]
                        : [1.8, 3, 1.8]
                    const snappedCenter = opts.gridSnap
                      ? snapWorldPositionToGrid(modelPlaceHover.worldPos, opts.snapStep)
                      : modelPlaceHover.worldPos
                    const yawDeg = opts.randomRotation
                      ? 0
                      : normalizePlacementYawDeg(opts.rotationDeg)
                    const footprint = buildModelFootprintWorldPoints({
                      center: snappedCenter,
                      size: defSize,
                      rotationDeg: yawDeg,
                      scale: opts.scale,
                    })
                    const stageW = size.width || 800
                    const stageH = size.height || 600
                    const footprintScreen = footprint.corners
                      .map((pt) =>
                        project3dWorldToViewport({
                          worldPos: pt,
                          width: stageW,
                          height: stageH,
                          cameraPose: active3dCameraInfo.pose,
                          fovDeg: active3dCameraInfo.fovDeg,
                        }),
                      )
                      .filter((p): p is { x: number; y: number } => p !== null)
                    const centerScreen = project3dWorldToViewport({
                      worldPos: snappedCenter,
                      width: stageW,
                      height: stageH,
                      cameraPose: active3dCameraInfo.pose,
                      fovDeg: active3dCameraInfo.fovDeg,
                    })
                    const forwardBaseScreen = project3dWorldToViewport({
                      worldPos: footprint.forwardBase,
                      width: stageW,
                      height: stageH,
                      cameraPose: active3dCameraInfo.pose,
                      fovDeg: active3dCameraInfo.fovDeg,
                    })
                    const forwardTipScreen = project3dWorldToViewport({
                      worldPos: footprint.forwardTip,
                      width: stageW,
                      height: stageH,
                      cameraPose: active3dCameraInfo.pose,
                      fovDeg: active3dCameraInfo.fovDeg,
                    })
                    const crosshairLines = build3dCrosshairScreenLines({
                      center: snappedCenter,
                      width: stageW,
                      height: stageH,
                      cameraPose: active3dCameraInfo.pose,
                      fovDeg: active3dCameraInfo.fovDeg,
                    })
                    const hudAnchor = centerScreen ?? {
                      x: modelPlaceHover.localX,
                      y: modelPlaceHover.localY,
                    }
                    const footprintW = (defSize[0] * opts.scale).toFixed(1)
                    const footprintD = (defSize[2] * opts.scale).toFixed(1)
                    return (
                      <div
                        data-testid="model-placement-preview"
                        className="pointer-events-none absolute inset-0 z-18 overflow-hidden"
                      >
                        <svg className="h-full w-full" aria-hidden="true">
                          <defs>
                            <marker
                              id="dt-model-forward-arrow"
                              viewBox="0 0 10 10"
                              refX="8"
                              refY="5"
                              markerWidth="6"
                              markerHeight="6"
                              orient="auto-start-reverse"
                            >
                              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#facc15" />
                            </marker>
                          </defs>
                          {crosshairLines.length > 0 && (
                            <g data-testid="model-placement-crosshair">
                              {crosshairLines.map((ln) => (
                                <line
                                  key={ln.axis}
                                  x1={ln.x1}
                                  y1={ln.y1}
                                  x2={ln.x2}
                                  y2={ln.y2}
                                  stroke={ln.axis === "y" ? "rgba(77,163,255,0.68)" : "rgba(56,189,248,0.78)"}
                                  strokeWidth={ln.axis === "y" ? "1.1" : "1.2"}
                                />
                              ))}
                            </g>
                          )}
                          {footprintScreen.length >= 3 && (
                            <polygon
                              points={footprintScreen
                                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                .join(" ")}
                              fill="rgba(56,189,248,0.14)"
                              stroke="#38bdf8"
                              strokeWidth="1.8"
                              strokeDasharray="6 3"
                            />
                          )}
                          {!opts.randomRotation && forwardBaseScreen && forwardTipScreen && (
                            <line
                              x1={forwardBaseScreen.x}
                              y1={forwardBaseScreen.y}
                              x2={forwardTipScreen.x}
                              y2={forwardTipScreen.y}
                              stroke="#facc15"
                              strokeWidth="2"
                              markerEnd="url(#dt-model-forward-arrow)"
                            />
                          )}
                          {centerScreen && (
                            <g
                              transform={`translate(${centerScreen.x.toFixed(1)}, ${centerScreen.y.toFixed(1)})`}
                            >
                              <circle
                                r="7"
                                fill="rgba(14,165,233,0.18)"
                                stroke="#38bdf8"
                                strokeWidth="1.4"
                              />
                              <circle r="3" fill="#facc15" />
                            </g>
                          )}
                        </svg>
                        <div
                          data-testid="model-placement-hud"
                          className="absolute flex flex-col gap-0.5 rounded-[4px] border border-sky-400/55 bg-[#0f172a]/92 px-2.5 py-1.5 text-[11px] text-slate-100 shadow-xl backdrop-blur-md"
                          style={{
                            left: clamp(hudAnchor.x + 18, 8, Math.max(8, stageW - 250)),
                            top: clamp(hudAnchor.y + 16, 44, Math.max(44, stageH - 76)),
                          }}
                        >
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                            <span className="max-w-[140px] truncate">{manager.name}</span>
                            <span className="rounded bg-sky-500/20 px-1 py-0.2 font-mono text-[10px] text-sky-300">
                              {footprintW}×{footprintD}m
                            </span>
                            <span className="rounded bg-amber-400/20 px-1 py-0.2 font-mono text-[10px] text-amber-300">
                              {opts.randomRotation ? "随机°" : `${yawDeg}°`}
                            </span>
                            {Math.abs(opts.scale - 1) > 1e-3 && (
                              <span className="rounded bg-emerald-500/20 px-1 py-0.2 font-mono text-[10px] text-emerald-300">
                                {opts.scale}x
                              </span>
                            )}
                            {opts.gridSnap && (
                              <span className="rounded bg-violet-500/25 px-1 py-0.2 text-[10px] text-violet-200">
                                吸附
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[10px] text-slate-300">
                            X {snappedCenter[0].toFixed(1)} · Z {snappedCenter[2].toFixed(1)}
                          </div>
                          <div className="text-[10px] text-sky-200/85">
                            左键放置 · Q/E 旋转 · G 吸附 · 右键/Esc 完成
                          </div>
                        </div>
                      </div>
                    )
                  })()}
                {!board &&
                  isTwinEditMode &&
                  !previewActive &&
                  !disabled &&
                  dragPresetHover &&
                  draggingPresetPreview &&
                  (() => {
                    const stageW = size.width || 800
                    const stageH = size.height || 600
                    const footprint = buildModelFootprintWorldPoints({
                      center: dragPresetHover.worldPos,
                      size: draggingPresetPreview.defaultSize3D,
                      rotationDeg: 0,
                      scale: 1,
                    })
                    const footprintScreen = footprint.corners
                      .map((pt) =>
                        project3dWorldToViewport({
                          worldPos: pt,
                          width: stageW,
                          height: stageH,
                          cameraPose: active3dCameraInfo.pose,
                          fovDeg: active3dCameraInfo.fovDeg,
                        }),
                      )
                      .filter((p): p is { x: number; y: number } => p !== null)
                    const centerScreen = project3dWorldToViewport({
                      worldPos: dragPresetHover.worldPos,
                      width: stageW,
                      height: stageH,
                      cameraPose: active3dCameraInfo.pose,
                      fovDeg: active3dCameraInfo.fovDeg,
                    })
                    const dragCrosshairLines = build3dCrosshairScreenLines({
                      center: dragPresetHover.worldPos,
                      width: stageW,
                      height: stageH,
                      cameraPose: active3dCameraInfo.pose,
                      fovDeg: active3dCameraInfo.fovDeg,
                    })
                    return (
                      <div
                        data-testid="model-drag-drop-preview"
                        className="pointer-events-none absolute inset-0 z-18 overflow-hidden ring-2 ring-inset ring-sky-400/50"
                      >
                        <svg className="h-full w-full" aria-hidden="true">
                          {dragCrosshairLines.length > 0 && (
                            <g data-testid="model-drag-crosshair">
                              {dragCrosshairLines.map((ln) => (
                                <line
                                  key={ln.axis}
                                  x1={ln.x1}
                                  y1={ln.y1}
                                  x2={ln.x2}
                                  y2={ln.y2}
                                  stroke={ln.axis === "y" ? "rgba(77,163,255,0.68)" : "rgba(56,189,248,0.78)"}
                                  strokeWidth={ln.axis === "y" ? "1.1" : "1.2"}
                                />
                              ))}
                            </g>
                          )}
                          {footprintScreen.length >= 3 && (
                            <polygon
                              points={footprintScreen
                                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                .join(" ")}
                              fill="rgba(56,189,248,0.16)"
                              stroke="#38bdf8"
                              strokeWidth="2"
                              strokeDasharray="6 4"
                            />
                          )}
                          {centerScreen && (
                            <circle
                              cx={centerScreen.x}
                              cy={centerScreen.y}
                              r="9"
                              fill="rgba(56,189,248,0.22)"
                              stroke="#38bdf8"
                              strokeWidth="1.8"
                            />
                          )}
                        </svg>
                        <div
                          className="absolute rounded-[4px] border border-sky-400/65 bg-slate-950/92 px-2.5 py-1 text-[11px] font-medium text-sky-100 shadow-lg backdrop-blur-md"
                          style={{
                            left: clamp(dragPresetHover.localX + 16, 8, Math.max(8, stageW - 240)),
                            top: clamp(dragPresetHover.localY + 16, 44, Math.max(44, stageH - 44)),
                          }}
                        >
                          松开落地「{draggingPresetPreview.name}」 · X{" "}
                          {dragPresetHover.worldPos[0].toFixed(1)} · Z{" "}
                          {dragPresetHover.worldPos[2].toFixed(1)}
                        </div>
                      </div>
                    )
                  })()}
                {!board &&
                  isTwinEditMode &&
                  !previewActive &&
                  !disabled &&
                  fileDragOver && (
                    <div
                      data-testid="model-file-drop-overlay"
                      className="pointer-events-none absolute inset-0 z-25 flex items-center justify-center bg-slate-950/55 p-6 backdrop-blur-[2px]"
                    >
                      <div className="flex max-w-md flex-col items-center gap-2.5 rounded-[6px] border-2 border-dashed border-sky-400 bg-slate-950/90 px-8 py-6 text-center shadow-2xl">
                        <Upload className="size-8 text-sky-400" aria-hidden="true" />
                        <p className="text-sm font-semibold text-white">松开以导入 3D 模型</p>
                        <p className="text-xs text-slate-300">
                          支持 .glb / .gltf (+ .bin) / .obj (+ .mtl) / .stl / .ply / 高斯泼溅
                        </p>
                      </div>
                    </div>
                  )}
                {!board &&
                  isTwinEditMode &&
                  !previewActive &&
                  !disabled &&
                  (particleAuthoring || pathAuthoring) &&
                  (() => {
                    const stageW = size.width || 800
                    const stageH = size.height || 600
                    const hoverWorld = fxAuthoringHover?.worldPos ?? null
                    const crosshairLines = hoverWorld
                      ? build3dCrosshairScreenLines({
                          center: hoverWorld,
                          width: stageW,
                          height: stageH,
                          cameraPose: active3dCameraInfo.pose,
                          fovDeg: active3dCameraInfo.fovDeg,
                        })
                      : []
                    const hoverScreen = hoverWorld
                      ? project3dWorldToViewport({
                          worldPos: hoverWorld,
                          width: stageW,
                          height: stageH,
                          cameraPose: active3dCameraInfo.pose,
                          fovDeg: active3dCameraInfo.fovDeg,
                        })
                      : null
                    const pathNode =
                      pathAuthoring?.kind === "node"
                        ? (scene.nodes ?? []).find((n) => n.id === pathAuthoring.id)
                        : undefined
                    const rawOff = pathNode?.props?.offset
                    const off: Vector =
                      Array.isArray(rawOff) && rawOff.length >= 3
                        ? [Number(rawOff[0]) || 0, Number(rawOff[1]) || 0, Number(rawOff[2]) || 0]
                        : [0, 0, 0]
                    const wpScreens = pathAuthoring
                      ? pathAuthoring.waypoints
                          .map((wp) =>
                            project3dWorldToViewport({
                              worldPos: [wp[0] + off[0], wp[1] + off[1], wp[2] + off[2]],
                              width: stageW,
                              height: stageH,
                              cameraPose: active3dCameraInfo.pose,
                              fovDeg: active3dCameraInfo.fovDeg,
                            }),
                          )
                          .filter((p): p is { x: number; y: number } => p !== null)
                      : []
                    const rawSmooth = Number(
                      pathNode?.props?.curveSmooth ?? pathNode?.props?.["curve-smooth"] ?? 1,
                    )
                    const curveSmooth = Number.isFinite(rawSmooth)
                      ? Math.max(0, Math.min(1, rawSmooth))
                      : 1
                    const smoothCurveScreens =
                      pathAuthoring && pathAuthoring.waypoints.length >= 3 && curveSmooth > 0.01
                        ? (() => {
                            const base = pathAuthoring.waypoints
                            const closedPath = Boolean(pathAuthoring.closed)
                            const n = base.length
                            const segCount = closedPath ? n : n - 1
                            const sub = 10
                            const worldPts: Vector[] = []
                            for (let seg = 0; seg < segCount; seg += 1) {
                              const p1 = base[seg]!
                              const p2 = base[(seg + 1) % n]!
                              const p0: Vector = closedPath
                                ? base[(seg + n - 1) % n]!
                                : seg === 0
                                  ? [2 * p1[0] - p2[0], 2 * p1[1] - p2[1], 2 * p1[2] - p2[2]]
                                  : base[seg - 1]!
                              const p3: Vector = closedPath
                                ? base[(seg + 2) % n]!
                                : seg + 2 >= n
                                  ? [2 * p2[0] - p1[0], 2 * p2[1] - p1[1], 2 * p2[2] - p1[2]]
                                  : base[seg + 2]!
                              worldPts.push([p1[0] + off[0], p1[1] + off[1], p1[2] + off[2]])
                              for (let s = 1; s < sub; s += 1) {
                                const t = s / sub
                                const t2 = t * t
                                const t3 = t2 * t
                                const pt: Vector = [0, 0, 0]
                                for (let k = 0; k < 3; k += 1) {
                                  const lin = p1[k]! + (p2[k]! - p1[k]!) * t
                                  const cr =
                                    0.5 *
                                    (2 * p1[k]! +
                                      (-p0[k]! + p2[k]!) * t +
                                      (2 * p0[k]! - 5 * p1[k]! + 4 * p2[k]! - p3[k]!) * t2 +
                                      (-p0[k]! + 3 * p1[k]! - 3 * p2[k]! + p3[k]!) * t3)
                                  pt[k] = lin + (cr - lin) * curveSmooth + off[k]!
                                }
                                worldPts.push(pt)
                              }
                            }
                            const last = closedPath ? base[0]! : base[n - 1]!
                            worldPts.push([last[0] + off[0], last[1] + off[1], last[2] + off[2]])
                            return worldPts
                              .map((pt) =>
                                project3dWorldToViewport({
                                  worldPos: pt,
                                  width: stageW,
                                  height: stageH,
                                  cameraPose: active3dCameraInfo.pose,
                                  fovDeg: active3dCameraInfo.fovDeg,
                                }),
                              )
                              .filter((p): p is { x: number; y: number } => p !== null)
                          })()
                        : []
                    const lastWpScreen = wpScreens[wpScreens.length - 1] ?? null
                    return (
                      <div
                        data-testid={
                          particleAuthoring
                            ? "fx-particle-placement-overlay"
                            : "fx-path-authoring-overlay"
                        }
                        className="pointer-events-none absolute inset-0 z-18 overflow-hidden"
                      >
                        <svg className="h-full w-full" aria-hidden="true">
                          {crosshairLines.length > 0 && (
                            <g data-testid="fx-authoring-crosshair">
                              {crosshairLines.map((ln) => (
                                <line
                                  key={ln.axis}
                                  x1={ln.x1}
                                  y1={ln.y1}
                                  x2={ln.x2}
                                  y2={ln.y2}
                                  stroke={
                                    ln.axis === "y"
                                      ? "rgba(77,163,255,0.72)"
                                      : "rgba(56,189,248,0.85)"
                                  }
                                  strokeWidth={ln.axis === "y" ? "1.1" : "1.25"}
                                />
                              ))}
                            </g>
                          )}
                          {wpScreens.length >= 2 && (
                            <polyline
                              points={wpScreens
                                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                .join(" ")}
                              fill="none"
                              stroke={smoothCurveScreens.length >= 2 ? "rgba(245,158,11,0.8)" : "#38bdf8"}
                              strokeWidth={smoothCurveScreens.length >= 2 ? "1.3" : "2"}
                            />
                          )}
                          {smoothCurveScreens.length >= 2 && (
                            <polyline
                              points={smoothCurveScreens
                                .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                                .join(" ")}
                              fill="none"
                              stroke="#38bdf8"
                              strokeWidth="2"
                            />
                          )}
                          {pathAuthoring?.closed && wpScreens.length >= 3 && (
                            <line
                              x1={wpScreens[wpScreens.length - 1]!.x}
                              y1={wpScreens[wpScreens.length - 1]!.y}
                              x2={wpScreens[0]!.x}
                              y2={wpScreens[0]!.y}
                              stroke={smoothCurveScreens.length >= 2 ? "rgba(245,158,11,0.8)" : "#38bdf8"}
                              strokeWidth={smoothCurveScreens.length >= 2 ? "1.3" : "2"}
                              strokeDasharray="5 4"
                            />
                          )}
                          {lastWpScreen && hoverScreen && (
                            <line
                              x1={lastWpScreen.x}
                              y1={lastWpScreen.y}
                              x2={hoverScreen.x}
                              y2={hoverScreen.y}
                              stroke="#38bdf8"
                              strokeWidth="1.6"
                              strokeDasharray="5 4"
                            />
                          )}
                          {wpScreens.map((p, idx) => (
                            <g key={idx} transform={`translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`}>
                              <circle
                                r="5"
                                fill={idx === 0 ? "#4ade80" : "#0089ff"}
                                stroke="#ffffff"
                                strokeWidth="1.5"
                              />
                            </g>
                          ))}
                          {hoverScreen && (
                            <g
                              transform={`translate(${hoverScreen.x.toFixed(1)}, ${hoverScreen.y.toFixed(1)})`}
                            >
                              <circle
                                r="6"
                                fill="rgba(0,137,255,0.22)"
                                stroke="#38bdf8"
                                strokeWidth="1.5"
                              />
                              <circle r="2.2" fill="#ffffff" />
                            </g>
                          )}
                        </svg>
                      </div>
                    )
                  })()}
              </>
            )}

            {!suppressLoadingOverlay && !hostStatus.ready && !hostStatus.error && (
              <CanvasLoadingOverlay
                deferBootForPrompt={deferBootForPrompt}
                stage={hostStatus.stage}
                assetProgress={hostStatus.assetProgress}
                isBoard={board}
                backendHint={
                  hostStatus.backend ??
                  (capabilities?.webgpuAvailable
                    ? "webgpu"
                    : capabilities?.webgl2Available
                      ? "webgl2"
                      : null)
                }
              />
            )}

            {hostStatus.ready &&
              !hostStatus.error &&
              hostStatus.assetProgress &&
              hostStatus.assetProgress.total > 0 &&
              !hostStatus.allAssetsReady && (
                <div
                  data-testid="viewport-asset-progress"
                  className="pointer-events-none absolute bottom-3 left-3 z-25 rounded-md border border-border/60 bg-card/90 px-2.5 py-1.5 text-xs text-muted-foreground tabular-nums shadow-sm backdrop-blur-sm"
                >
                  正在加载场景资源 {hostStatus.assetProgress.settled}/{hostStatus.assetProgress.total} ·{" "}
                  {hostStatus.assetProgress.percent}%
                  {formatAssetProgressBytes(
                    hostStatus.assetProgress.bytesLoaded,
                    hostStatus.assetProgress.bytesTotal,
                  )}
                </div>
              )}

            {hostStatus.error && (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-background/80 p-4 backdrop-blur-xs">
                <Alert variant="destructive" className="max-w-md shadow-lg">
                  <AlertTriangle />
                  <AlertTitle>3D 渲染环境不可用</AlertTitle>
                  <AlertDescription>{hostStatus.error}</AlertDescription>
                </Alert>
              </div>
            )}

            {!hostStatus.error && hostStatus.assetWarning && (
              <div
                data-testid="viewport-asset-warning"
                className="pointer-events-auto absolute right-3 bottom-12 z-30 max-w-md"
              >
                <Alert className="border-amber-500/40 bg-card/95 pr-8 shadow-md backdrop-blur-sm">
                  <AlertTriangle className="text-amber-500" />
                  <AlertTitle className="text-xs">模型/环境资源加载失败</AlertTitle>
                  <AlertDescription className="text-xs">{hostStatus.assetWarning}</AlertDescription>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label="关闭资源告警"
                    onClick={() => setHostStatus((prev) => ({ ...prev, assetWarning: undefined }))}
                    className="absolute top-1.5 right-1.5 text-muted-foreground hover:text-foreground"
                  >
                    <X />
                  </Button>
                </Alert>
              </div>
            )}

            {!hostStatus.error && hasPrepassLightConflict && (
              <div
                data-testid="prepass-light-conflict-alert"
                className="pointer-events-auto absolute bottom-12 left-3 z-30 max-w-md"
              >
                <Alert className="border-amber-500/40 bg-card/95 shadow-md backdrop-blur-sm">
                  <AlertTriangle className="text-amber-500" />
                  <AlertTitle className="text-xs">PrePass 渲染管线冲突</AlertTitle>
                  <AlertDescription className="text-xs">
                    已禁用 PrePassRenderer：聚光灯/点光源将受 Forward 管线限制，体积光/延迟渲染效果不可用
                  </AlertDescription>
                </Alert>
              </div>
            )}

            {!hostStatus.error && visibleFxDiagnostics.length > 0 && (
              <div
                data-testid="viewport-fx-diagnostic-alert"
                className="pointer-events-auto absolute right-3 bottom-12 z-30 flex max-w-md flex-col gap-1.5"
              >
                <Alert variant="destructive" className="border-destructive/40 bg-card/95 pr-8 shadow-md backdrop-blur-sm">
                  <AlertTriangle />
                  <AlertTitle className="text-xs">模型/动效诊断提示</AlertTitle>
                  <AlertDescription className="space-y-0.5 text-xs">
                    {visibleFxDiagnostics.map((d) => (
                      <p key={`${d.code}:${d.nodeId}`}>• {d.message}</p>
                    ))}
                  </AlertDescription>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label="关闭动效诊断提示"
                    onClick={() => setFxDiagnostics([])}
                    className="absolute top-1.5 right-1.5 text-muted-foreground hover:text-foreground"
                  >
                    <X />
                  </Button>
                </Alert>
              </div>
            )}

            {!hostStatus.error && !capBannerDismissed && capabilityWarnings.length > 0 && (
              <div className="pointer-events-auto absolute top-11 right-3 left-3 z-25 mx-auto max-w-2xl">
                <Alert className="border-amber-500/40 bg-card/95 shadow-md backdrop-blur-sm">
                  <AlertTriangle className="text-amber-500" />
                  <AlertTitle className="flex items-center gap-2 text-xs">
                    <span>3D 运行条件提示（{capabilityWarnings.length}）</span>
                    {capabilities?.gpuTier && (
                      <Badge variant="outline" className="text-[10px]">
                        GPU: {capabilities.gpuTier}
                      </Badge>
                    )}
                  </AlertTitle>
                  <AlertDescription className="mt-1 space-y-1 text-xs">
                    {capabilityWarnings.map((w) => (
                      <p key={w.code}>• {w.message}</p>
                    ))}
                  </AlertDescription>
                  <AlertAction className="flex items-center gap-1">
                    {!telemetryEval.light3dActive && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          setLight3dUserChoice(true)
                          if (light3dSettings?.mode !== "promptBeforeLoad") {
                            onLight3dChoice?.(true)
                          }
                          setCapBannerDismissed(true)
                        }}
                      >
                        启用轻 3D
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label="关闭运行条件提示"
                      onClick={() => setCapBannerDismissed(true)}
                    >
                      <X />
                    </Button>
                  </AlertAction>
                </Alert>
              </div>
            )}

            {debugHudOpen && (
              <Card
                size="sm"
                data-testid="debug-telemetry-hud"
                aria-label="3D 调试性能面板"
                className="pointer-events-auto absolute right-3 bottom-3 z-30 w-80 max-w-[calc(100%-24px)] border-border/80 bg-card/95 text-xs shadow-xl backdrop-blur-md"
              >
                <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
                  <CardTitle className="flex items-center gap-1.5 text-xs">
                    <Cpu className="size-3.5 text-sky-400" />
                    <span>3D 性能与诊断 HUD</span>
                    <Kbd>Ctrl+.</Kbd>
                  </CardTitle>
                  {onToggleDebugHud && (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label="关闭调试面板"
                      onClick={onToggleDebugHud}
                    >
                      <X />
                    </Button>
                  )}
                </CardHeader>
                <CardContent className="space-y-2 text-[11px]">
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono">
                    <span className="text-muted-foreground">FPS</span>
                    <span className={(latestTelemetry?.fps ?? 60) > 0 && (latestTelemetry?.fps ?? 60) < 30 ? "text-amber-400" : ""}>
                      {latestTelemetry ? latestTelemetry.fps.toFixed(1) : "--"}
                    </span>
                    <span className="text-muted-foreground">DrawCalls</span>
                    <span className={(latestTelemetry?.drawCalls ?? 0) > 1000 ? "text-amber-400" : ""}>
                      {latestTelemetry?.drawCalls ?? 0} / 1000
                    </span>
                    <span className="text-muted-foreground">Vertices</span>
                    <span className={(latestTelemetry?.vertices ?? 0) > 1_000_000 ? "text-amber-400" : ""}>
                      {(latestTelemetry?.vertices ?? 0).toLocaleString()} / 1,000,000
                    </span>
                    <span className="text-muted-foreground">MaxTexture</span>
                    <span className={(latestTelemetry?.maxTexturePx ?? 0) > 1024 ? "text-amber-400" : ""}>
                      {latestTelemetry?.maxTexturePx ?? 0}px / 1024px
                    </span>
                    <span className="text-muted-foreground">Memory</span>
                    <span>{(latestTelemetry?.memoryMb ?? 0).toFixed(1)} MB</span>
                    <span className="text-muted-foreground">GPU / Backend</span>
                    <span className="truncate" title={latestTelemetry?.gpuTier || capabilities?.gpuTier}>
                      {latestTelemetry?.gpuTier || capabilities?.gpuTier || "--"} ({hostStatus.backend ?? "--"})
                    </span>
                    <span className="text-muted-foreground">Pipeline</span>
                    <span>
                      {telemetryEval.pipeline === "deferredPrepass" ? "Deferred PrePass" : "Forward"} (FX:{telemetryEval.highCostFxCount})
                    </span>
                    <span className="text-muted-foreground">Light-3D</span>
                    <span>{telemetryEval.light3dActive ? "Active" : "Off"}</span>
                    <span className="text-muted-foreground">ENU Origin</span>
                    <span className={(latestTelemetry?.originDistanceM ?? 0) > 1000 ? "text-amber-400" : ""}>
                      {(latestTelemetry?.originDistanceM ?? 0).toFixed(1)}m
                    </span>
                    <span className="text-muted-foreground">Mercator ±85°</span>
                    <span>{latestTelemetry?.mercatorClamped ? "Clamped" : "OK"}</span>
                  </div>
                  {telemetryEval.warnings.length > 0 && (
                    <div className="space-y-1 border-t border-border/60 pt-1.5">
                      {telemetryEval.warnings.map((w) => (
                        <Badge
                          key={w.code}
                          variant={w.severity === "warn" ? "destructive" : "secondary"}
                          className="block w-full truncate text-[10px]"
                          title={w.message}
                        >
                          {w.message}
                        </Badge>
                      ))}
                    </div>
                  )}
                  <div className="space-y-1.5 border-t border-border/60 pt-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-foreground">
                        卡顿瓶颈诊断 ({perfBottlenecks.length})
                      </span>
                      {onUpdateTwinScene && !disabled && (
                        <Button
                          type="button"
                          size="xs"
                          variant="secondary"
                          data-testid="whaletwin-oneclick-perf-optimize"
                          className="h-6 gap-1 rounded-[2px] px-2 text-[10px]"
                          onClick={() => {
                            onUpdateTwinScene((prev) => {
                              const res = applyWhaleTwinOneClickPerfOptimization(prev)
                              setPerfOptimizeSummary(
                                res.appliedActions.length > 0
                                  ? res.appliedActions.join("；")
                                  : "当前场景已处于最优轻量配置",
                              )
                              return res.scene
                            }, "一键3D性能降载与实例合批")
                          }}
                        >
                          <Sparkles className="size-3 text-amber-400" aria-hidden="true" />
                          一键降载与合批
                        </Button>
                      )}
                    </div>
                    {perfBottlenecks.length > 0 ? (
                      <ul className="space-y-1 text-[10px] text-muted-foreground">
                        {perfBottlenecks.slice(0, 3).map((b) => (
                          <li key={b.id} className="leading-snug" title={b.recommendation}>
                            • <span className="text-amber-300">{b.title}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[10px] text-emerald-400">未检测到明显 CPU/GPU 卡顿瓶颈</p>
                    )}
                    {perfOptimizeSummary && (
                      <p className="rounded bg-emerald-500/12 px-1.5 py-1 text-[10px] text-emerald-300">
                        已执行：{perfOptimizeSummary}
                      </p>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            <AlertDialog
              open={showLight3dPrompt}
              onOpenChange={(open) => {
                if (!open) {
                  setLight3dPromptDismissed(true)
                  setLight3dUserChoice((prev) => (prev === undefined ? false : prev))
                }
              }}
            >
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>选择 3D 渲染模式</AlertDialogTitle>
                  <AlertDialogDescription>
                    当前项目配置了“加载前询问”轻 3D 策略。请选择以完整 PBR 3D 模式或轻量（Light-3D）模式加载场景。
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel
                    onClick={() => {
                      setLight3dUserChoice(false)
                      setLight3dPromptDismissed(true)
                    }}
                  >
                    使用完整 3D
                  </AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => {
                      setLight3dUserChoice(true)
                      setLight3dPromptDismissed(true)
                    }}
                  >
                    启用轻 3D 模式
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </section>
        </ContextMenuTrigger>

        <ContextMenuContent className="shb-context-menu" backdrop={board && Boolean(contextLayer)}>
          {previewActive || !contextLayer
            ? null
            : (() => {
                const effectiveStates = resolveLayerEffectiveStates(scene.cuboids)
                const parents = resolveLayerParents(scene.cuboids)
                const effectiveHidden =
                  effectiveStates.get(contextLayer.id)?.hidden ?? Boolean(contextLayer.hidden)
                const effectiveLocked =
                  effectiveStates.get(contextLayer.id)?.locked ?? Boolean(contextLayer.locked)
                const selectedSet = new Set(effectiveSelectedIds)
                const existingBoardGroups = listBoardLayerGroups(scene.cuboids)
                const layerById = new Map(scene.cuboids.map((item) => [item.id, item]))
                const nodeById = new Map(
                  scene.cuboids.map((item) => [
                    item.id,
                    {
                      layer: item,
                      descendants: collectLayerDescendants(scene.cuboids, item.id)
                        .map((id) => layerById.get(id))
                        .filter((found): found is EditableLayer => Boolean(found)),
                    },
                  ]),
                )
                const groupMenu = resolveBoardLayerGroupMenuState({
                  layer: contextLayer,
                  selectedSet,
                  existingBoardGroups,
                  nodeById,
                  effectiveStates,
                  board,
                  moveTargetBoards,
                  canGroup,
                  hasGroupSelection: Boolean(onGroupSelection),
                  hasMoveToGroup: Boolean(onMoveToGroup),
                  hasMoveLayersToBoard: Boolean(onMoveLayersToBoard),
                })
                const targetIds = groupMenu.targetIds
                const isMulti = targetIds.length > 1
                const lockBlockedByAncestor =
                  board &&
                  effectiveLocked &&
                  isToggleBlockedByExternalAncestor(
                    targetIds,
                    "locked",
                    effectiveStates,
                    parents,
                    layerById,
                  )
                const hideBlockedByAncestor =
                  board &&
                  effectiveHidden &&
                  isToggleBlockedByExternalAncestor(
                    targetIds,
                    "hidden",
                    effectiveStates,
                    parents,
                    layerById,
                  )
                const contextLayerName = resolveViewportLayerName(contextLayer, contextLayerIndex)
                const batchLabel = formatWidgetBatchLabel(
                  scene.cuboids,
                  targetIds,
                  contextLayerName,
                  resolveViewportLayerName,
                )
                const isTop = contextLayerIndex === scene.cuboids.length - 1
                const isBottom = contextLayerIndex === 0
                const useCopyDialog =
                  board && Boolean(onCopyLayersToBoard) && copyTargetBoards.length > 0
                const enterTwin =
                  board && !isTwinEditMode && isWhaleTwinLayer(contextLayer) && onEnterTwin3D
                    ? () => onEnterTwin3D(contextLayer.id)
                    : undefined
                const selectGroups = contextMenuSnapshot?.selectLayerGroups ?? []
                const currentRole: BoardContextRole =
                  activeRole === "fore" || activeRole === "back" ? activeRole : "board"
                const ActiveLayerIcon = getViewportLayerIcon(contextLayer)

                const toggleMenuHidden = () => {
                  if (onBatchUpdateLayers) {
                    const nextHidden = !effectiveHidden
                    onBatchUpdateLayers(
                      expandBoardContextToggleIds(targetIds, nodeById, board).map((id) => ({
                        id,
                        patch: { hidden: nextHidden },
                      })),
                      nextHidden ? "隐藏所选组件" : "显示所选组件",
                    )
                    return
                  }
                  onToggleHidden?.()
                }
                const toggleMenuLock = () => {
                  if (onBatchUpdateLayers) {
                    const nextLocked = !effectiveLocked
                    onBatchUpdateLayers(
                      expandBoardContextToggleIds(targetIds, nodeById, board).map((id) => ({
                        id,
                        patch: { locked: nextLocked },
                      })),
                      nextLocked ? "锁定所选组件" : "解锁所选组件",
                    )
                    return
                  }
                  onToggleLock?.()
                }
                const reorderContextLayer = (action: LayerOrderAction, targetIndex: number) => {
                  if (onLayerOrder && (isMulti || selectedSet.has(contextLayer.id))) {
                    onLayerOrder(action)
                    return
                  }
                  if (onReorderLayer) {
                    onReorderLayer(contextLayer.id, targetIndex)
                    return
                  }
                  onLayerOrder?.(action)
                }
                const selectHitNode = (
                  role: BoardContextRole,
                  targetBoardId: string,
                  targetLayerId: string,
                ) => {
                  if (onSelectBoardLayer && (role !== currentRole || targetBoardId !== boardId)) {
                    onSelectBoardLayer(role, targetBoardId, targetLayerId)
                    return
                  }
                  onSelect?.(targetLayerId)
                }
                const renderSelectNodes = (
                  role: BoardContextRole,
                  targetBoardId: string,
                  nodes: CanvasSelectLayerNode[],
                  depth: number,
                ) =>
                  nodes.map((node) => {
                    const NodeIcon = getViewportLayerIcon(node.layer)
                    return (
                      <div key={`${role}-${targetBoardId}-${node.layer.id}`}>
                        <ContextMenuItem
                          style={{ paddingLeft: 10 + depth * 12 }}
                          onSelect={() => selectHitNode(role, targetBoardId, node.layer.id)}
                        >
                          <span className="shb-select-layer-icon" aria-hidden="true">
                            <NodeIcon className="size-3" />
                          </span>
                          <span className="truncate">{node.name}</span>
                        </ContextMenuItem>
                        {node.children.length > 0 &&
                          renderSelectNodes(role, targetBoardId, node.children, depth + 1)}
                      </div>
                    )
                  })

                if (board && effectiveLocked) {
                  return (
                    <ContextMenuGroup>
                      <ContextMenuItem
                        disabled={
                          disabled || hideBlockedByAncestor || (!onBatchUpdateLayers && !onToggleHidden)
                        }
                        onSelect={toggleMenuHidden}
                      >
                        {effectiveHidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                        {effectiveHidden ? "显示" : "隐藏"}
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={
                          disabled || lockBlockedByAncestor || (!onBatchUpdateLayers && !onToggleLock)
                        }
                        onSelect={toggleMenuLock}
                      >
                        <LockOpen aria-hidden="true" />
                        解锁
                      </ContextMenuItem>
                    </ContextMenuGroup>
                  )
                }

                return (
                  <>
                    <ContextMenuGroup>
                      <ContextMenuItem
                        disabled={disabled || !onReloadLayer}
                        onSelect={() => onReloadLayer?.(contextLayer.id)}
                      >
                        <RotateCw aria-hidden="true" />
                        重新加载
                      </ContextMenuItem>
                    </ContextMenuGroup>
                    {enterTwin && (
                      <>
                        <ContextMenuSeparator />
                        <ContextMenuGroup>
                          <ContextMenuItem disabled={disabled} onSelect={enterTwin}>
                            <SquarePen aria-hidden="true" />
                            进入编辑
                          </ContextMenuItem>
                        </ContextMenuGroup>
                      </>
                    )}
                    <ContextMenuSeparator />
                    <ContextMenuGroup>
                      <ContextMenuItem
                        disabled={disabled || Boolean(contextLayer.locked) || !onRenameLayer}
                        onSelect={() =>
                          setRenamingLayer({ id: contextLayer.id, name: contextLayerName })
                        }
                      >
                        <Pencil aria-hidden="true" />
                        重命名
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={disabled || Boolean(contextLayer.locked) || (!onRemoveMany && !onDelete)}
                        onSelect={() => {
                          if (onRemoveMany) {
                            onRemoveMany(targetIds)
                            return
                          }
                          onDelete?.()
                        }}
                      >
                        <Trash2 aria-hidden="true" />
                        删除
                      </ContextMenuItem>
                    </ContextMenuGroup>
                    <ContextMenuSeparator />
                    <ContextMenuGroup>
                      <ContextMenuItem
                        disabled={
                          disabled || hideBlockedByAncestor || (!onBatchUpdateLayers && !onToggleHidden)
                        }
                        onSelect={toggleMenuHidden}
                      >
                        {effectiveHidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                        {effectiveHidden ? "显示" : "隐藏"}
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={
                          disabled || lockBlockedByAncestor || (!onBatchUpdateLayers && !onToggleLock)
                        }
                        onSelect={toggleMenuLock}
                      >
                        {effectiveLocked ? (
                          <LockOpen aria-hidden="true" />
                        ) : (
                          <Lock aria-hidden="true" />
                        )}
                        {effectiveLocked ? "解锁" : "锁定"}
                      </ContextMenuItem>
                    </ContextMenuGroup>
                    <ContextMenuSeparator />
                    <ContextMenuGroup>
                      <ContextMenuItem
                        disabled={disabled || !groupMenu.canMoveToBoard}
                        onSelect={() =>
                          setTransferBoardDialog({
                            mode: "move",
                            ids: targetIds,
                            sourceName: batchLabel,
                            name: batchLabel,
                            targetId: "",
                          })
                        }
                      >
                        <ShanhaibiMoveWidgetIcon />
                        移动组件
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={disabled || (!useCopyDialog && (atCapacity || !onDuplicateLayer))}
                        onSelect={() => {
                          if (useCopyDialog) {
                            setTransferBoardDialog({
                              mode: "copy",
                              ids: targetIds,
                              sourceName: batchLabel,
                              name: isMulti ? batchLabel : defaultCopyWidgetName(contextLayerName),
                              targetId: boardId || copyTargetBoards[0]?.id || "",
                            })
                            return
                          }
                          onDuplicateLayer?.(contextLayer.id)
                        }}
                      >
                        <CopyPlus aria-hidden="true" />
                        复制组件
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={disabled || !onCopyLayerInteraction}
                        onSelect={() => onCopyLayerInteraction?.(contextLayer.id)}
                      >
                        <Copy aria-hidden="true" />
                        复制交互
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={disabled || !onCopyLayerStyle}
                        onSelect={() => onCopyLayerStyle?.(contextLayer.id)}
                      >
                        <ShanhaibiCopyDocumentIcon />
                        复制样式
                      </ContextMenuItem>
                      <ContextMenuItem
                        aria-label="添加到资产库 (保存到资产库)"
                        disabled={disabled || !onSaveToAssetLibrary}
                        onSelect={() => {
                          if (!onSaveToAssetLibrary) return
                          for (const id of targetIds) {
                            onSaveToAssetLibrary(id)
                          }
                        }}
                      >
                        <span className="shb-menu-icon" aria-hidden="true">
                          <ShanhaibiCirclePlusIcon className="size-[14px]" />
                        </span>
                        添加到资产库
                      </ContextMenuItem>
                    </ContextMenuGroup>
                    <ContextMenuSeparator />
                    <ContextMenuGroup>
                      <ContextMenuItem
                        disabled={disabled || effectiveLocked || !onWrapInGroup}
                        onSelect={() => onWrapInGroup?.(targetIds)}
                      >
                        <Layers aria-hidden="true" />
                        成组
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={disabled || !groupMenu.canMoveToGroup}
                        onSelect={() =>
                          setMoveGroupDialog({
                            action: "move",
                            ids: targetIds,
                            sourceName: batchLabel,
                            groups: groupMenu.candidateGroups,
                            targetId: groupMenu.candidateGroups[0]?.id ?? "",
                          })
                        }
                      >
                        <Layers aria-hidden="true" />
                        移入到分组
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={disabled || !groupMenu.canMergeToGroup}
                        onSelect={() => {
                          if (!board) {
                            onGroupSelection?.()
                            return
                          }
                          setMoveGroupDialog({
                            action: "merge",
                            ids: targetIds,
                            sourceName: batchLabel,
                            groups: groupMenu.candidateGroups,
                            targetId: groupMenu.candidateGroups[0]?.id ?? "",
                          })
                        }}
                      >
                        <Layers aria-hidden="true" />
                        合并到分组
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={
                          disabled ||
                          effectiveLocked ||
                          !(
                            Boolean(contextLayer.groupId) ||
                            isBoardGroupPanel(contextLayer) ||
                            (selectedSet.has(contextLayer.id) && canUngroup)
                          ) ||
                          !onUngroupSelection
                        }
                        onSelect={() => onUngroupSelection?.(targetIds)}
                      >
                        <Ungroup aria-hidden="true" />
                        取消分组
                      </ContextMenuItem>
                    </ContextMenuGroup>
                    <ContextMenuSeparator />
                    <ContextMenuGroup>
                      {selectGroups.length > 0 && (
                        <ContextMenuSub>
                          <ContextMenuSubTrigger hideIndicator>
                            <Layers aria-hidden="true" />
                            <span>选择图层</span>
                            <span className="shb-select-layer-arrow" aria-hidden="true">
                              <ShanhaibiPlayArrowIcon />
                            </span>
                          </ContextMenuSubTrigger>
                          <ContextMenuPortal>
                            <ContextMenuSubContent
                              className="shb-context-menu-sub"
                              sideOffset={0}
                              alignOffset={-3}
                            >
                              <ContextMenuItem
                                style={{ paddingLeft: 10 }}
                                onSelect={() => selectHitNode(currentRole, boardId, contextLayer.id)}
                              >
                                <span className="shb-select-layer-check" aria-hidden="true">
                                  <ShanhaibiSelectCheckIcon />
                                </span>
                                <span className="shb-select-layer-icon" aria-hidden="true">
                                  <ActiveLayerIcon className="size-3" />
                                </span>
                                <span className="truncate">{contextLayerName}</span>
                              </ContextMenuItem>
                              {selectGroups.map((group) => {
                                const crumbLabel = group.crumbs.join(" > ")
                                return (
                                  <div key={`${group.role}-${group.boardId}`} className="w-full">
                                    <div className="shb-select-layer-label" title={crumbLabel}>
                                      {crumbLabel}
                                    </div>
                                    {renderSelectNodes(group.role, group.boardId, group.children, 0)}
                                  </div>
                                )
                              })}
                            </ContextMenuSubContent>
                          </ContextMenuPortal>
                        </ContextMenuSub>
                      )}
                      <ContextMenuItem
                        disabled={
                          disabled ||
                          (!isMulti && isTop) ||
                          (isMulti
                            ? targetIds.every(
                                (id) =>
                                  effectiveStates.get(id)?.locked ??
                                  Boolean(layerById.get(id)?.locked),
                              )
                            : effectiveLocked) ||
                          (!onReorderLayer && !onLayerOrder)
                        }
                        onSelect={() => reorderContextLayer("top", scene.cuboids.length - 1)}
                      >
                        <ArrowUpToLine aria-hidden="true" />
                        置于顶层
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={
                          disabled ||
                          (!isMulti && isBottom) ||
                          (isMulti
                            ? targetIds.every(
                                (id) =>
                                  effectiveStates.get(id)?.locked ??
                                  Boolean(layerById.get(id)?.locked),
                              )
                            : effectiveLocked) ||
                          (!onReorderLayer && !onLayerOrder)
                        }
                        onSelect={() => reorderContextLayer("bottom", 0)}
                      >
                        <ArrowDownToLine aria-hidden="true" />
                        置于底层
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={
                          disabled ||
                          (!isMulti && isTop) ||
                          (isMulti
                            ? targetIds.every(
                                (id) =>
                                  effectiveStates.get(id)?.locked ??
                                  Boolean(layerById.get(id)?.locked),
                              )
                            : effectiveLocked) ||
                          (!onReorderLayer && !onLayerOrder)
                        }
                        onSelect={() => reorderContextLayer("up", contextLayerIndex + 1)}
                      >
                        <ArrowUp aria-hidden="true" />
                        上移一层
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={
                          disabled ||
                          (!isMulti && isBottom) ||
                          (isMulti
                            ? targetIds.every(
                                (id) =>
                                  effectiveStates.get(id)?.locked ??
                                  Boolean(layerById.get(id)?.locked),
                              )
                            : effectiveLocked) ||
                          (!onReorderLayer && !onLayerOrder)
                        }
                        onSelect={() => reorderContextLayer("down", contextLayerIndex - 1)}
                      >
                        <ArrowDown aria-hidden="true" />
                        下移一层
                      </ContextMenuItem>
                    </ContextMenuGroup>
                  </>
                )
              })()}
        </ContextMenuContent>
      </ContextMenu>

      <WidgetActionDialogs
        projectName={projectName}
        boardName={boardName}
        moveTargetBoards={moveTargetBoards}
        copyTargetBoards={copyTargetBoards}
        transferDialog={transferBoardDialog}
        onTransferDialogChange={setTransferBoardDialog}
        onConfirmMoveToBoard={(ids, targetBoardId, nextName) => {
          onMoveLayersToBoard?.(ids, targetBoardId, nextName)
        }}
        onConfirmCopyToBoard={(ids, targetBoardId, nextName) => {
          onCopyLayersToBoard?.(ids, targetBoardId, nextName)
        }}
        groupDialog={moveGroupDialog}
        onGroupDialogChange={setMoveGroupDialog}
        onConfirmMoveToGroup={(action, ids, groupId, groupName) => {
          onMoveToGroup?.(ids, groupId, groupName)
          if (action === "merge") onSelect?.(groupId)
        }}
      />

      {renamingLayer && (
        <RenameDialog
          subject="图层"
          currentName={renamingLayer.name}
          onClose={() => setRenamingLayer(null)}
          onRename={(nextName) => {
            onRenameLayer?.(renamingLayer.id, nextName)
          }}
        />
      )}

      {(() => {
        const selectedIsWhaleMap2d = Boolean(
          primarySelectedLayer &&
            primarySelectedLayer.category === "map" &&
            isWhaleMap2dTilePreset(primarySelectedLayer.presetId),
        )
        const hintWhaleLayer =
          board && !isTwinEditMode && !editingMap2dId
            ? primarySelectedLayer
              ? selectedIsWhaleTwin || selectedIsWhaleMap2d
                ? primarySelectedLayer
                : undefined
              : scene.cuboids.find(
                  (l) =>
                    !l.hidden &&
                    (isWhaleTwinLayer(l) ||
                      (l.category === "map" && isWhaleMap2dTilePreset(l.presetId))),
                )
            : undefined
        if (!board || previewActive || !hintWhaleLayer || twinHintHidden || twinHintNeverShow) {
          return null
        }
        return (
          <div
            data-testid="whaletwin-dblclick-hint"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className={cn(
              "pointer-events-auto absolute top-0 right-0 z-20 flex h-9 items-center justify-between gap-4 bg-black/85 pr-3 pl-6 text-xs select-none",
              showRulers ? "left-[24px]" : "left-0",
            )}
          >
            <span className="truncate font-normal text-[#999999]">
              温馨提示：双击组件进入编辑状态
            </span>
            <div className="flex shrink-0 items-center gap-4">
              <button
                type="button"
                onClick={() => {
                  setTwinHintNeverShow(true)
                  try {
                    window.localStorage.setItem("dt:hide-whaletwin-dblclick-hint", "1")
                  } catch {
                    // ignore storage error
                  }
                }}
                className="inline-flex h-6 items-center justify-center rounded-[3px] border border-[#006dc8] px-5 text-xs leading-none font-normal whitespace-nowrap text-[#007ee5] transition-colors hover:border-[#0089ff] hover:bg-[#0070cc]/15 hover:text-[#33a1ff]"
              >
                不再提示
              </button>
              <button
                type="button"
                onClick={() => setTwinHintHidden(true)}
                className="inline-flex h-6 items-center justify-center rounded-[3px] border border-[#6b6b6b] px-5 text-xs leading-none font-normal whitespace-nowrap text-[#bfbfbf] transition-colors hover:border-[#8c8c8c] hover:bg-white/5 hover:text-white"
              >
                关闭提示
              </button>
            </div>
          </div>
        )
      })()}
    </div>
  )
}
