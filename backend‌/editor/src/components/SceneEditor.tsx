import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent,
} from "react"
import { CheckCircle2, CircleAlert, X } from "lucide-react"
import { mediaKindForPreset, defaultMediaState, type MediaKind, type MediaState } from "@/media/catalog"
import { saveBoardMedia } from "@/media/boardMedia"
import {
  executeChartInteractionAction,
  executeInteractionRulesWithOrder,
  matchChartElementRules,
  type ChartElementEventPayload,
  type TwinCanvasHost,
} from "@/lib/twinRenderer"
import { ShanhaibiWarningTriangleIcon } from "@/components/BoardIcons"
import type { WhaleMap2dPlotTool } from "@/components/WhaleMap2dEditHud"
import type { WhaleMap2dDraftPoint } from "@/components/WhaleMap2dViewportOverlay"
import {
  extractWhaleMap2dEffectiveRows,
  hydrateWhaleMap2dLayerData,
  buildWorldReliefGroupLayers,
  createMap2dDrillTracker,
  createShanHaiBiInitialGisConfig,
  isWhaleMap2dLayer,
  isWhaleMap2dTilePreset,
  readWhaleMap2dConfig,
  writeWhaleMap2dConfigPatch,
  type Map2dSelectedTarget,
  type WhaleMapMilitaryPlotKind,
} from "@/lib/whaleMap2dRuntime"
import {
  buildSelectionTransferLayerPatch,
  buildSelectionWithdrawLayerPatch,
  filterNonChartRowsByLinkage,
  propagateSelectionTransfer,
  resolveLinkedImageLayer,
  resolveLinkedTableLayer,
} from "@/lib/linkageSelectionRuntime"
import { applyWidgetConfigRowFilter, evaluateOptionRoleOverrides } from "@/lib/optionRoleRuntime"
import { sanitizeCssColorOrGradient } from "@/lib/cssPaint"
import { BoardTabs } from "@/components/BoardTabs"
import {
  StationDeviceDialog, StationEnvironmentDialog, StationPipePanel, StationPositionDialog,
  type StationPositionEdit, type StationTool,
} from "@/components/TwinStationTools"
import { StationTourDialog } from "@/components/modals/StationTourDialog"
import { applyEquipment } from "@/lib/twinStationEquipment"
import { createStationAssetNode, STATION_ASSET_PRESETS } from "@/lib/twinStationAssets"
import { isStationPoint, nodeSpace, norm3, snapMetres, stationPortProps, stationPorts, sub3 } from "@/lib/twinStationGeometry"
import {
  activePipeRun, closestPipeJunction, newPipeRun, pipeDraftScenePoints, pipeNetworkPoints, pipeOwner, PIPE_MAX_POINTS,
  readPipeNetwork, STATION_PIPE_STEEL, updatePipeRun, withPipeNetwork, type PipeDraft,
  isPipePortSource, syncPipePorts, type PipePort,
} from "@/lib/twinStationPipes"
import { applyStationEnvironment, packageDevice, repositionPort } from "@/lib/twinStationScene"
import { applyLayout } from "@/lib/twinStationLayout"
import { commitStationTour } from "@/lib/twinStationTour"
import { ComponentRail } from "@/components/ComponentRail"
import type { CanvasLoadingStage } from "@/components/CanvasLoadingOverlay"
import { EditorShellSkeleton } from "@/components/EditorSkeletons"
import { EditorToolbar, type ToolbarHistoryEntry } from "@/components/EditorToolbar"
import {
  EditorViewport,
  cameraPosesApproxEqual,
  formatFxDiagnosticMessage,
  resolveSceneMainCameraPose,
  type EditorViewportBootStatus,
} from "@/components/EditorViewport"
import { InspectorPanel } from "@/components/InspectorPanel"
import { LayerList } from "@/components/LayerList"
import {
  extractGlbPbrMaterials,
  registerGlbPbrMaterialsOnScene,
  type ExtractedGlbPbrResult,
} from "@/lib/glbMaterialExtractor"
import type { AiModelGenerateSubmitPayload } from "@/components/AIModelGenerateDialog"
import type { ModelImportSubmitPayload } from "@/components/ModelImportDialog"
import type {
  GisImportKind,
  GisImportSubmitPayload,
} from "@/components/GisImportDialog"
import type { ModelManifest } from "@/lib/modelImport"

const StationEquipmentDialog = lazy(() => import("@/components/modals/StationEquipmentDialog"))
const StationLayoutDialog = lazy(() => import("@/components/modals/StationLayoutDialog"))
const StationLedgerDialog = lazy(() => import("@/components/modals/StationLedgerDialog"))
const StationLogicDialog = lazy(() => import("@/components/modals/StationLogicDialog"))
const AIModelGenerateDialog = lazy(() =>
  import("@/components/AIModelGenerateDialog").then((m) => ({
    default: m.AIModelGenerateDialog,
  })),
)
const ModelImportDialog = lazy(() =>
  import("@/components/ModelImportDialog").then((m) => ({
    default: m.ModelImportDialog,
  })),
)
const GisImportDialog = lazy(() =>
  import("@/components/GisImportDialog").then((m) => ({
    default: m.GisImportDialog,
  })),
)
const Map2dImageryImportDialog = lazy(() =>
  import("@/components/Map2dImageryImportDialog").then((m) => ({
    default: m.Map2dImageryImportDialog,
  })),
)
const GeoJsonImportDialog = lazy(() =>
  import("@/components/GeoJsonImportDialog").then((m) => ({
    default: m.GeoJsonImportDialog,
  })),
)
const DataConditionsModal = lazy(() =>
  import("@/components/modals/DataConditionsModal").then((m) => ({
    default: m.DataConditionsModal,
  })),
)
import {
  addLibraryModelPieceAt,
  applyMacroLibraryCameraFraming,
  applyVegetationStrokeAction,
  applyVegetationToolAction,
  createLibraryModelFromPreset,
  createModelPathChild,
  createRailEnclosureFromPreset,
  currentAddTimestampMs,
  DEFAULT_LIBRARY_PLACEMENT_OPTIONS,
  ensureVegetationSpeciesBrush,
  expandImportedModelManifest,
  expandSceneModelSubmeshesWithManifest,
  isEnclosureNode,
  isLibraryModelCatalogPreset,
  isLibraryModelManagerNode,
  isLibraryModelPieceNode,
  isModelGroupNode,
  isModelPathNode,
  isOriginAtBaseLibraryPreset,
  isRailEnclosureCatalogPreset,
  isTransientModelBrushPropPatch,
  isVegetationBrushNode,
  isVegetationCatalogPreset,
  removeLastLibraryModelPiece,
  removeModelPathNodeCascade,
  replaceSceneModelPreservingChildOverrides,
  resolveLibraryModelSpawnCenter,
  resolveNextLibraryPlacementTransform,
  resolveTwin3dDeleteSelection,
  shouldGuardDuplicatePresetAdd,
  syncModelPathChildren,
  type LibraryPlacementOptions,
  type ModelTransformGizmoMode,
  type ModelViewportToolMode,
} from "@/lib/twinModelAuthoring"
import {
  ProjectPreview,
  exitPreviewFullscreen,
  requestPreviewFullscreen,
} from "@/components/ProjectPreview"
import type { AssetBoardRole } from "@/components/modals/AssetCheckModal"
import {
  DataSourceModal,
  collectUsedSourceTableKeys,
  mergeLiveCacheIntoDataSource,
} from "@/components/modals/DataSourceModal"
import {
  DataRefreshManager,
  applyDataSourceReplacement,
  boardHasRowCarousel,
  buildConditionContext,
  computeDataSourceConfigFingerprint,
  evaluateStateConditions,
  extractLinkageBroadcastInfo,
  findResolvedTableByIdOrName,
  hydrateParamsFromSearch,
  isEmptyWebhookPollPayload,
  mergeStreamLiveTables,
  normalizeRequestConcurrency,
  resolveLayerChartState,
  resolveStaticSourceTables,
  type ActiveLinkageSelection,
  type ResolvedTable,
} from "@/lib/dataEngine"
import {
  buildAutoSwitchConfigList,
  extractLayerRowsForStateEval,
  resolveBoardStateView,
  resolveLayerWithStateAndHydration,
  type BoardStateOverridesMap,
  type StateConfigEntry,
} from "@/lib/componentStates"
import {
  resolveSceneWithTwinDataBindingsForSession,
  disposeTwinBindingTweenSession,
} from "@/lib/twinDataBinding"
import { Alert, AlertDescription } from "@/components/ui/alert"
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
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { TooltipProvider } from "@/components/ui/tooltip"
import { SUPPORTED_3D_ASSET_ACCEPT, validateAssetFileInput } from "@/lib/assetValidator"
import { applyFluidBoardLayout, applyFluidGroupLayouts } from "@/lib/boardResponsiveLayout"
import {
  resolveLayerTwinScene,
  syncTwinSceneBackToCityBuilderKit,
} from "@/lib/cityBuilderTwinSync"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  isInternalTwinMetaNodeId,
  type TwinCameraDef,
  type TwinCameraKind,
  type TwinMaterialDef,
  type TwinMaterialKind,
  type TwinSceneDocument,
  type TwinSceneNode,
  type TwinViewportShading,
} from "@/lib/twinSceneTypes"
import {
  assetTemplatesApi,
  behaviorFilesApi,
  dataConditionsApi,
  dataProxyApi,
  deploymentApi,
  projectDataSourcesApi,
  projectInteractionsApi,
  projectStatesApi,
  projectsApi,
  type AssetCategory,
  type AssetTemplate,
  type DataConditionDef,
  type DataSourceDef,
  type ProjectSaveExtras,
  type ProjectSettings,
  type ProjectWithExtras,
} from "@/lib/api"
import {
  JsExtensionHost,
  detectScriptLanguage,
} from "@/lib/jsExtensionRuntime"
import {
  reattachTopologyConnectors,
  snapConnectorEndpointsToPorts,
  isTopologyConnectorLayer,
} from "@/lib/topologyRuntime"
import {
  LuaScriptWorkerHost,
  collectChangedBoundRowsLuaTelemetry,
  collectLua54ExtensionScriptsFromScene,
  collectLuaNodeSnapshotsFromScene,
  type LuaExtensionScriptMeta,
} from "@/lib/luaScriptHost"
import {
  LuaExtensionBridge,
  wrapLuaWorkerHostDispatch,
} from "@/lib/luaExtensionBridge"
import {
  buildClonedLayerEntry,
  buildExtendedLayerOptionPatch,
  buildLuaSceneNodesSnapshot,
  readExtendedLayerOption,
  readExtensionFileContent,
  resolveExtensionDataForLayer,
  resolveExtensionFieldDataForLayer,
} from "@/lib/luaExtensionAdapterHelpers"
import type { LinkageConditionItem } from "@/lib/shanhaibiScriptRuntime"
import { boardHeight, boardPixelsPerUnit, boardWidth } from "@/lib/boardGeometry"
import { presetBoardSize } from "@/lib/presetDefaults"
import { kitById, loadKitTemplate } from "@/kits/catalog"
import { importKitToLayers } from "@/kits/importer"
import {
  createConnectedPipeLayer,
  syncConnectedPipeBounds,
  type PipeRouteMode,
  type PipeStyleKind,
} from "@/kits/pipeConnect"
import {
  collectKitDescendantIds,
  deriveLayerFromKitSource,
  hydrateKitLayerPublicData,
} from "@/kits/runtime"
import { buildTopologyLayersForPreset } from "@/lib/topologyCatalog"
import { loadWorkspaceSettings, recordLocalHistorySnapshot } from "@/lib/workspaceSettings"
import {
  replaceProjectResourceInBoards,
  type ProjectResourceEntry,
} from "@/lib/projectResourceCheck"
import type { KitCatalogEntry } from "@/kits/types"
import { EMPTY_GUIDE_LINES, type GuideLines } from "@/lib/canvasGuides"
import {
  applyBoardLayerDisplayName,
  buildCopiedBoardLayers,
  type BoardContextRole,
  type CanvasSelectLayerBoard,
} from "@/lib/canvasContextMenu"
import type { Row } from "@/lib/data/tableParser"
import { matchEditorShortcut } from "@/lib/editorShortcuts"
import { layerDeletionTargets } from "@/lib/layerDeletion"
import { collectLayerDescendants, expandLayerSelection, isBoardGroupPanel, resolveLayerEffectiveStates, resolveLayerParents, splitLayersForBoardMove } from "@/lib/layerHierarchy"
import {
  boardPanelContentTranslation,
  moveLayersIntoBoardPanel,
  reparentAndReorderBoardLayer,
  ungroupBoardPanels,
  wrapLayersInBoardPanel,
  type BoardLayerDropPosition,
} from "@/lib/boardGroupPanels"
import {
  extractStyleControlStyles,
  extractStyleKitOptions,
  extractStyleWidgetConfig,
} from "@/lib/layerStyleCopy"
import {
  resolveMap2dInteractionTriggers,
  resolveMap2dLinkageBindingForDrill,
  resolveMap2dLinkageBindingForRegion,
} from "@/lib/boardLifecycleTriggers"
import {
  CLIPBOARD_STORAGE_KEY,
  cloneLayersForPaste,
  collectClipboardDataDependencies,
  computeSelectAllIds,
  groupSelectedLayers,
  moveLayersIntoGroup,
  prepareCrossProjectPasteResult,
  readClipboardFromIndexedDb,
  readPersistedClipboard,
  renameLayerGroup,
  shouldPromptCrossProjectDataSourcePaste,
  ungroupSelectedLayers,
  wrapLayersInGroup,
  writePersistedClipboard,
  type EditorClipboardPayload,
} from "@/lib/layerGroups"
import { newControl } from "@/controls/catalog"
import {
  PRACTICE_2D_ELEV_MENU_ID,
  PRACTICE_2D_ELEV_STATUS_ID,
  build2dElevatorCompanionLayers,
  injectBuildingFloorAndElevatorTemplate,
} from "@/lib/twinPracticeTemplates"
import {
  controlEntryToKitCatalogEntry,
  loadControlTemplate,
} from "@/controls/referenceCatalog"
import { textDefaults } from "@/text/catalog"
import {
  CHART_PRESETS,
  COMPONENT_CATEGORIES,
  COMPONENT_PRESETS,
  DEFAULT_BOARD_SETTINGS,
  DEFAULT_EDITOR_STATES,
  colorHex,
  computeAlignedCenters,
  computeDistributedCenters,
  createDefaultTwinScene,
  isWhaleTwinLayer,
  isWhaleTwinPreset,
  type AlignmentAction,
  type BoardSettings,
  type ComponentCategoryId,
  type ComponentPreset,
  type ComponentPresetTheme,
  type DebugLogEntry,
  type DistributeAction,
  type EditableBoard,
  type EditableLayer,
  type EditableScene,
  type EditorStateItem,
  type EditorStateMode,
  type EditorZoom,
  type InspectorTab,
  type InteractionRule,
  type LayerOrderAction,
  type Twin3DPreset,
  type TwinSelectedTarget,
} from "@/lib/editorTypes"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import {
  buildTwinFxOrSceneCreationResult,
  canDeleteTwinCamera,
  canDeleteTwinNode,
  capturePathAnimationFrameBaseline,
  cleanupOrphanedAoRegionMaterials,
  createAutoClipAnimationChildNode,
  createChildParticleNode,
  isTwinFxOrScenePreset,
  restorePathAuthoringBaseline,
  syncAoRegionMaterialsFromNodes,
  syncParticleChildrenFromManager,
  syncPathAnimationFramesOnWaypointsChange,
  type ParticleAuthoringState,
  type PathAuthoringState,
} from "@/lib/twinFxSceneAuthoring"
import {
  applyMap3dDrillDownInScene,
  applyMap3dLookAtCamera,
  applyMap3dOriginDecision,
  buildGeoJsonMap3dCreationResult,
  buildMap3dLinkedShowcaseForeboard,
  buildSampleMap3dPoiRows,
  buildSampleMap3dTimelineRows,
  buildTwinMap3dCreationResult,
  enforceMap3dExclusiveSelection,
  findLegacyMap3dUpgradeTargets,
  findMap3dRootForNode,
  getMap3dDrillStack,
  isMap3dPreset,
  isMap3dSubGroupNode,
  loadMap3dDrillDownGeoPack,
  loadMap3dGeoPack,
  parseGeoJsonToMap3dFeatures,
  resolveAdminRegionAdcode,
  resolveMap3dAdcode,
  upgradeLegacyMap3dInScene,
  type Map3dDrillStackEntry,
  type Map3dGeoPack,
  type Map3dOriginPromptState,
} from "@/lib/twinMap3dAuthoring"
import { findInteractionNode } from "@/lib/twinTargets"
import { acknowledgeAlarms, needsReadingClock, saveReadingSettings, type AlarmBook, type AlarmEvent, type ReadingEdit } from "@/lib/twinMeasurements"
import { readAlarmHistory, recoverAlarmEvents, writeAlarmHistory } from "@/lib/twinAlarmHistory"
import { commitSceneView, VIEW_ACTION } from "@/lib/twinSceneViews"
import {
  applyTwin3dFxActionToBoardScene,
  cloneLayerInteractions,
  isMediaInteractionAction,
  isTwin3dFxAction,
  type Twin3dFxAction,
} from "@/lib/layerInteractions"
import {
  DEFAULT_TERRAIN_BRUSH_SIZE,
  DEFAULT_TERRAIN_BRUSH_SOFTNESS,
  DEFAULT_TERRAIN_BRUSH_STRENGTH,
  TERRAIN_CREATE_DEFAULTS,
  adjustRiverAuthoringWidth,
  appendShallowWaterProducer,
  appendSurfaceAuthoringPoint,
  applyLiveSurfaceAuthoringPreview,
  attachNodeToRoleFolderCore,
  buildTwinSurfaceCreationResult,
  cancelSurfaceAuthoring,
  clearLiveSurfaceAuthoringPreview,
  defaultRibbonWidthForKind,
  isEphemeralBrushToolPatch,
  isMaterialAssignableNode,
  isMaterialRemovable,
  isMaterialUnableToReplace,
  isOpenPathAuthoringKind,
  isRibbonAuthoringKind,
  isSurfaceWaterTarget,
  isTerrainBrushMaterialTarget,
  isTwinSurfacePresetId,
  parseTerrainCreateConfigDraft,
  popSurfaceAuthoringPoint,
  reconcileRiverDraftWidths,
  removeSurfaceAuthoringPoint,
  removeTwinNodesCascade,
  resampleTerrainBrushStroke,
  resolveEffectiveTerrainSculptAction,
  resolveTerrainSculptMode,
  resolveTwinSurfaceSpawnCenter,
  resolveWaterAuthoringShortcutAction,
  resyncShallowWaterOutflowPoints,
  shouldOpenTerrainCreateModal,
  shouldStartInteractivePointWater,
  validateAndCommitSurfaceAuthoring,
  type MaterialPaintState,
  type SurfaceAuthoringState,
  type SurfacePointAuthoringKind,
} from "@/lib/twinSurfaceAuthoring"
import {
  MILITARY_PLOT_SPECS,
  PLOTTING_MANAGER_CHILD_MAP,
  addPlottingChildInstance,
  applyPlottingAuthoringHoverPreview,
  buildTwinPlottingCreationResult,
  canRemovePlottingNode,
  cleanupDanglingFollowMeshRefs,
  getKitPieceType,
  insertPlottingMidpointHandleWorld,
  isMilitaryPlotSymbolNode,
  isPlottingChildNode,
  isPlottingManagerNode,
  placeInitialPointPlottingNode,
  syncPlottingManagerPayloads,
  updatePlottingControlHandleWorld,
  validateAndCommitPlottingAuthoring,
  type PlottingAuthoringState,
} from "@/lib/twinPlottingAuthoring"
import {
  hasTemporaryProjectAssets,
  persistCuboidAssets,
  persistProjectAssets,
  persistTwinCameraAssets,
} from "@/lib/projectAssets"
import { TwinAssetDialog } from "@/components/modals/TwinAssetDialog"
import { collectTwinAsset, instantiateTwinAsset, isTwinAssetBundle, type TwinAssetBundle } from "@/lib/twinAssetBundle"
import type { Project, ProjectBoard, Scene, Vector } from "@/lib/projects"
import { compilePublishedProject, compilePublishedProjectBytes } from "@/lib/publishedProject"
import { upgradeTwinScene } from "@/lib/twinSceneMigration"
import type { EngineTelemetry } from "@/lib/twinRenderer"
import type { FxDiagnosticCode } from "@/lib/generated/canvas-event/fx-diagnostic-code"
import { chartPaletteNode } from "@/vendor/data-wind/data/chartCatalog"

const MAX_CUBOIDS = 512
const MAX_HISTORY = 80
const MAX_LOGS = 200
const MIN_POSITIVE_F32 = 2 ** -149
const LEFT_WIDTH_DEFAULT = 160
const LEFT_WIDTH_MIN = 140
const LEFT_WIDTH_MAX = 320
const RIGHT_WIDTH_DEFAULT = 288
const RIGHT_WIDTH_MIN = 240
const RIGHT_WIDTH_MAX = 420
const AUTO_SAVE_STORAGE_KEY = "AUTO_SAVE"

function readAutoSavePreference(otherSettings?: ProjectSettings["otherSettings"]): {
  enabled: boolean
  intervalMin: number
} {
  const normalizeInterval = (raw: unknown): number =>
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.min(60, Math.max(1, Math.round(raw)))
      : 1

  if (typeof otherSettings?.autoSaveProject === "boolean") {
    return {
      enabled: otherSettings.autoSaveProject,
      intervalMin: normalizeInterval(otherSettings.autoSaveInterval),
    }
  }
  try {
    const raw = window.localStorage.getItem(AUTO_SAVE_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as {
        autoSaveProject?: unknown
        autoSaveInterval?: unknown
      }
      if (parsed && typeof parsed === "object") {
        return {
          enabled: parsed.autoSaveProject === true,
          intervalMin: normalizeInterval(parsed.autoSaveInterval),
        }
      }
    }
  } catch {
    // Ignore storage read errors in restricted contexts.
  }
  return { enabled: false, intervalMin: 1 }
}

type ActiveRole = "board" | "fore" | "back"

type SceneEditorProps = {
  project: ProjectWithExtras
  onBack: () => void
  onSave: (
    boards: ProjectBoard[],
    name: string,
    extras?: ProjectSaveExtras,
  ) => Promise<ProjectWithExtras | Project>
  onDraftRevisionSynced?: (nextRevision: string) => void
  onProjectRestored?: (project: ProjectWithExtras) => void
  onPublish: (project: ProjectWithExtras) => void
}

const REMOTE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const LAYER_DELETE_SKIP_CONFIRM_KEY = "dt:skip-layer-delete-confirm"

function readSkipDeleteConfirm(): boolean {
  if (typeof window !== "undefined") {
    try {
      if (
        window.localStorage.getItem(LAYER_DELETE_SKIP_CONFIRM_KEY) === "true" ||
        window.localStorage.getItem("DELETE_CONFIRM") === "false"
      ) {
        return true
      }
    } catch {
      // Ignore storage read restrictions.
    }
  }
  return false
}

/** Actions natively executed by LayerInteractions.run() in preview mode on layer-click. */
const PREVIEW_LAYER_CLICK_HOST_ACTIONS = new Set([
  VIEW_ACTION,
  "navigate-board",
  "open-url",
  "select-marker",
  "deselect-marker",
  "switch-marker-view",
  "switch-camera",
  "camera-preset-flyto",
  "focus-object-view",
  "fly-to",
  "control-popup",
  "show-layer",
  "hide-layer",
  "toggle-layer",
  "componentCustom",
])

/** Preview-mode chart component click rules handled outside LayerInteractions (mirrors publishedBoard.ts). */
export function matchChartComponentClickRules(
  layer: Pick<EditableLayer, "id" | "chart" | "interactions">,
  getTargetLayer?: (targetId: string) => EditableLayer | undefined,
): InteractionRule[] {
  if (!layer.chart || !Array.isArray(layer.interactions)) return []
  return layer.interactions.filter((rule) => {
    if (!rule || !rule.enabled) return false
    if (rule.trigger !== "click" || rule.chartClickObject === "element") return false
    // Actions already executed natively by LayerInteractions in preview mode are deferred to host.
    if (
      PREVIEW_LAYER_CLICK_HOST_ACTIONS.has(rule.action) ||
      isMediaInteractionAction(rule.action) ||
      isTwin3dFxAction(rule.action) ||
      rule.action.endsWith("Media")
    ) {
      return false
    }
    if (rule.action === "update-setting") {
      const targetId = !rule.target || rule.target === "__self__" ? layer.id : rule.target
      const targetLayer = getTargetLayer?.(targetId)
      return targetLayer?.category !== "text"
    }
    return true
  })
}

export type CopiedBoardStylePayload = {
  settings: Pick<
    BoardSettings,
    | "widthPx"
    | "heightPx"
    | "displayMode"
    | "layoutMode"
    | "fillColor"
    | "backgroundEnabled"
    | "backgroundMediaName"
    | "backgroundMediaUrl"
    | "backgroundFillMode"
    | "backgroundBlurPx"
    | "backgroundAudioName"
    | "backgroundAudioVolume"
  >
  background: string | null | undefined
}

export function createForeboardFromActive(
  projectId: string,
  activeSettings?: Partial<BoardSettings>,
): EditableBoard {
  const widthPx = activeSettings?.widthPx ?? DEFAULT_BOARD_SETTINGS.widthPx
  const heightPx = activeSettings?.heightPx ?? DEFAULT_BOARD_SETTINGS.heightPx
  return {
    id: `${projectId}-fore`,
    name: "前景看板",
    scene: { view: "board", cuboids: [], background: null },
    settings: {
      ...DEFAULT_BOARD_SETTINGS,
      widthPx,
      heightPx,
      backgroundEnabled: false,
      backgroundFillMode: "stretch",
    },
  }
}

export function createBackboardWithSubBoardsUpdate(
  projectId: string,
  boards: readonly EditableBoard[],
  activeSettings?: Partial<BoardSettings>,
): { backboard: EditableBoard; updatedBoards: EditableBoard[] } {
  const widthPx = activeSettings?.widthPx ?? DEFAULT_BOARD_SETTINGS.widthPx
  const heightPx = activeSettings?.heightPx ?? DEFAULT_BOARD_SETTINGS.heightPx
  const backboard: EditableBoard = {
    id: `${projectId}-back`,
    name: "背景看板",
    scene: { view: "board", cuboids: [] },
    settings: {
      ...DEFAULT_BOARD_SETTINGS,
      widthPx,
      heightPx,
      backgroundEnabled: true,
      backgroundFillMode: "stretch",
    },
  }
  const updatedBoards = boards.map((board) => ({
    ...board,
    settings: {
      ...(board.settings ?? DEFAULT_BOARD_SETTINGS),
      backgroundEnabled: false,
    },
  }))
  return { backboard, updatedBoards }
}

export function nextSubBoardName(boards: readonly Pick<EditableBoard, "name">[]): string {
  const names = new Set(boards.map((item) => item.name))
  const usesShanhaibiPrefix =
    boards.length > 0 && boards.every((item) => /^子看板\d+$/.test(item.name.trim()))
  const makeName = (n: number) => (usesShanhaibiPrefix ? `子看板${n}` : `看板 ${n}`)
  let number = 1
  while (names.has(makeName(number))) number += 1
  return makeName(number)
}

type HistoryMeta = {
  id: string
  label: string
  time: string
}

type HistorySnapshot = HistoryMeta & {
  boards: EditableBoard[]
  activeId: string
  selection?: string | string[]
  foreboard: EditableBoard | null
  backboard: EditableBoard | null
  activeRole: ActiveRole
  interactions?: InteractionRule[]
}

type ResizerDrag = {
  side: "left" | "right"
  pointerId: number
  startX: number
  startWidth: number
}

function newObjectId(): string {
  return crypto.getRandomValues(new Uint32Array(4)).join("-")
}

function nowTimeLabel(): string {
  return new Date().toTimeString().slice(0, 8)
}

function createLogEntry(
  channel: DebugLogEntry["channel"],
  level: DebugLogEntry["level"],
  message: string,
): DebugLogEntry {
  return {
    id: newObjectId(),
    time: nowTimeLabel(),
    channel,
    level,
    message,
  }
}

function toComponentCategory(value?: string): ComponentCategoryId | undefined {
  if (!value) return undefined
  return COMPONENT_CATEGORIES.some((item) => item.id === value)
    ? (value as ComponentCategoryId)
    : undefined
}

function editableScene(scene: Scene | null, isNestedTwin = false): EditableScene {
  const ids = new Set<string>()
  const isSceneView = isNestedTwin || scene?.view === "scene"
  const objectLabel = isSceneView ? "模型" : "组件"
  const cuboids: EditableLayer[] = (scene?.cuboids ?? []).map((cuboid, index) => {
    const existingId = cuboid.id
    const id = typeof existingId === "string" && existingId && !ids.has(existingId) ? existingId : newObjectId()
    ids.add(id)
    const twinScene =
      !isNestedTwin && cuboid.twinScene
        ? editableScene(cuboid.twinScene, true)
        : !isNestedTwin && isWhaleTwinPreset(cuboid.presetId)
          ? editableScene(createDefaultTwinScene(cuboid.presetId), true)
          : undefined
    return {
      ...cuboid,
      id,
      category: toComponentCategory(cuboid.category),
      name: typeof cuboid.name === "string" && cuboid.name.trim() ? cuboid.name : `${objectLabel} ${index + 1}`,
      twinScene: twinScene ?? (cuboid.twinScene === null ? null : undefined),
    }
  })

  // Shanhaibi architecture: top-level boards are ALWAYS 2D 看板图层.
  // Any legacy pure-3D project (`view: "scene"`) is seamlessly wrapped inside a full-board 鲸孪生组件.
  if (!isNestedTwin && scene?.view === "scene") {
    const embeddedTwin: EditableScene = upgradeTwinScene({
      view: "scene",
      camera: scene.camera ?? { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      background: scene.background ?? "#131820",
      ...(scene.schemaVersion !== undefined ? { schemaVersion: scene.schemaVersion } : {}),
      ...(scene.sceneSettings !== undefined ? { sceneSettings: scene.sceneSettings } : {}),
      ...(scene.sky !== undefined ? { sky: scene.sky } : {}),
      ...(scene.cameras !== undefined ? { cameras: scene.cameras } : {}),
      ...(scene.materials !== undefined ? { materials: scene.materials } : {}),
      ...(scene.nodes !== undefined ? { nodes: scene.nodes } : {}),
      ...(scene.interactions !== undefined ? { interactions: scene.interactions } : {}),
      ...(scene.dataBindings !== undefined ? { dataBindings: scene.dataBindings } : {}),
      ...(scene.extensions !== undefined ? { extensions: scene.extensions } : {}),
      cuboids,
    })
    return {
      view: "board",
      background: "#1c222a",
      settings: scene.settings,
      foreboard: scene.foreboard,
      backboard: scene.backboard,
      cuboids: [
        {
          id: "whaletwin-main",
          name: "鲸孪生场景",
          category: "3d",
          presetId: "3d-whaletwin",
          center: [0, 0, 0],
          size: [boardWidth, 1, boardHeight],
          color: [0.0, 0.54, 1.0],
          twinScene: embeddedTwin,
        },
      ],
    }
  }

  return upgradeTwinScene({
    ...scene,
    view: isNestedTwin ? "scene" : "board",
    ...(isNestedTwin ? {} : { camera: undefined }),
    cuboids,
  })
}

function sanitizeSixHex(color: string | null | undefined): string | undefined {
  return sanitizeCssColorOrGradient(color)
}

function sanitizeHexRgba(color: string | null | undefined): string | undefined {
  return sanitizeCssColorOrGradient(color)
}

export function serializeSceneData(scene: EditableScene, settings?: BoardSettings): Scene {
  const fillColor = sanitizeSixHex(settings?.fillColor)
  const serializedSettings = settings
    ? {
        ...settings,
        ...(fillColor ? { fillColor } : { fillColor: "#000000" }),
      }
    : undefined
  const safeBackground = sanitizeSixHex(scene.background)
  return {
    ...(scene.view ? { view: scene.view } : {}),
    ...(scene.view === "scene" && scene.camera !== undefined ? { camera: scene.camera } : {}),
    ...(scene.background === null ? { background: null } : safeBackground ? { background: safeBackground } : {}),
    ...(serializedSettings ? { settings: serializedSettings } : {}),
    ...(scene.schemaVersion !== undefined ? { schemaVersion: scene.schemaVersion } : {}),
    ...(scene.sceneSettings !== undefined ? { sceneSettings: scene.sceneSettings } : {}),
    ...(scene.sky !== undefined ? { sky: scene.sky } : {}),
    ...(scene.cameras !== undefined ? { cameras: scene.cameras } : {}),
    ...(scene.materials !== undefined ? { materials: scene.materials } : {}),
    ...(scene.nodes !== undefined ? { nodes: scene.nodes } : {}),
    ...(scene.interactions !== undefined ? { interactions: scene.interactions } : {}),
    ...(scene.dataBindings !== undefined ? { dataBindings: scene.dataBindings } : {}),
    ...(scene.extensions !== undefined ? { extensions: scene.extensions } : {}),
    cuboids: scene.cuboids.map((layer) => {
      const borderColor = sanitizeHexRgba(layer.borderColor)
      const panelBackground = sanitizeHexRgba(layer.panelBackground)
      return {
        ...(layer.id ? { id: layer.id } : {}),
        ...(layer.name !== undefined ? { name: layer.name } : {}),
        ...(layer.parentId ? { parentId: layer.parentId } : {}),
        ...(layer.groupId ? { groupId: layer.groupId } : {}),
        ...(layer.groupName ? { groupName: layer.groupName } : {}),
        ...(layer.groupStack?.length ? { groupStack: layer.groupStack } : {}),
        center: layer.center,
        size: layer.size,
        color: layer.color,
        ...(layer.hidden !== undefined ? { hidden: layer.hidden } : {}),
        ...(layer.locked !== undefined ? { locked: layer.locked } : {}),
        ...(layer.category !== undefined ? { category: layer.category } : {}),
        ...(layer.presetId !== undefined ? { presetId: layer.presetId } : {}),
        ...(layer.rotation !== undefined && layer.rotation !== 0 ? { rotation: layer.rotation } : {}),
        ...(layer.rotateX !== undefined && layer.rotateX !== 0 ? { rotateX: layer.rotateX } : {}),
        ...(layer.rotateY !== undefined && layer.rotateY !== 0 ? { rotateY: layer.rotateY } : {}),
        ...(layer.coverDataUrl !== undefined && layer.coverDataUrl !== ""
          ? { coverDataUrl: layer.coverDataUrl }
          : {}),
        ...(layer.opacity !== undefined && layer.opacity !== 1 ? { opacity: layer.opacity } : {}),
        ...(layer.borderRadius !== undefined && layer.borderRadius !== 0 ? { borderRadius: layer.borderRadius } : {}),
        ...(layer.borderWidth !== undefined && layer.borderWidth !== 0 ? { borderWidth: layer.borderWidth } : {}),
        ...(layer.borderStyle !== undefined ? { borderStyle: layer.borderStyle } : {}),
        ...(borderColor ? { borderColor } : {}),
        ...(panelBackground ? { panelBackground } : {}),
        ...(layer.panelBackgroundImage !== undefined && layer.panelBackgroundImage !== ""
          ? { panelBackgroundImage: layer.panelBackgroundImage }
          : {}),
        ...(layer.panelBackgroundFillMode !== undefined
          ? { panelBackgroundFillMode: layer.panelBackgroundFillMode }
          : {}),
        ...(layer.panelBackgroundBlur !== undefined && layer.panelBackgroundBlur !== 0
          ? { panelBackgroundBlur: layer.panelBackgroundBlur }
          : {}),
        ...(layer.panelBackgroundNinePatch !== undefined
          ? { panelBackgroundNinePatch: layer.panelBackgroundNinePatch }
          : {}),
        ...(Array.isArray(layer.panelBackgroundNinePatchInsets)
          ? { panelBackgroundNinePatchInsets: layer.panelBackgroundNinePatchInsets }
          : {}),
        ...(layer.fontSize !== undefined && layer.fontSize !== 14 ? { fontSize: layer.fontSize } : {}),
        ...(layer.widgetConfig !== undefined ? { widgetConfig: layer.widgetConfig } : {}),
        ...(layer.interactions?.length ? { interactions: layer.interactions } : {}),
        ...(layer.chart !== undefined ? { chart: layer.chart } : {}),
        ...(layer.control !== undefined ? { control: layer.control } : {}),
        ...(layer.media !== undefined ? { media: layer.media } : {}),
        ...(layer.twinScene !== undefined ? { twinScene: layer.twinScene ? serializeSceneData(layer.twinScene, layer.twinScene.settings) : null } : {}),
        ...(layer.kit !== undefined ? { kit: layer.kit } : {}),
        ...(layer.nodeKind !== undefined ? { nodeKind: layer.nodeKind } : {}),
        ...(layer.materialId !== undefined ? { materialId: layer.materialId } : {}),
        ...(layer.nodeExt !== undefined ? { nodeExt: layer.nodeExt } : {}),
      }
    }),
  }
}

function toProjectBoards(
  editableBoards: EditableBoard[],
  foreboard?: EditableBoard | null,
  backboard?: EditableBoard | null,
): ProjectBoard[] {
  const serializedFore = foreboard ? serializeSceneData(foreboard.scene, foreboard.settings) : null
  const serializedBack = backboard ? serializeSceneData(backboard.scene, backboard.settings) : null
  return editableBoards.map(({ id, name, scene, settings }) => {
    const base = serializeSceneData(scene, settings)
    return {
      id,
      name,
      scene: {
        ...base,
        foreboard: serializedFore,
        backboard: serializedBack,
      },
    }
  })
}

function placeLayer2D(objects: EditableLayer[], size: Vector): Vector {
  const [width, , height] = size
  const stepX = Math.max(1.2, width * 0.8)
  const stepY = Math.max(1, height * 0.8)
  const maxX = Math.max(0, (boardWidth - width) / 2)
  const maxY = Math.max(0, (boardHeight - height) / 2)

  for (const row of [0, -1, 1, -2, 2, -3, 3, -4, 4]) {
    for (const column of [0, -1, 1, -2, 2, -3, 3, -4, 4]) {
      const x = Number(Math.max(-maxX, Math.min(maxX, column * stepX)).toFixed(2))
      const y = Number(Math.max(-maxY, Math.min(maxY, row * stepY)).toFixed(2))
      const overlaps = objects.some(({ center, size: otherSize }) => (
        Math.abs(center[0] - x) < (otherSize[0] + width) / 2 &&
        Math.abs(center[2] - y) < (otherSize[2] + height) / 2
      ))
      if (!overlaps) return [x, 0, y]
    }
  }

  const offset = (objects.length % 12) * 0.25
  const x = Number(Math.max(-maxX, Math.min(maxX, -maxX * 0.5 + offset)).toFixed(2))
  const y = Number(Math.max(-maxY, Math.min(maxY, -maxY * 0.5 + offset)).toFixed(2))
  return [x, 0, y]
}

function placeLayer3D(objects: EditableLayer[], size: Vector): Vector {
  const columns = [0, 2, -2, 4, -4]
  const y = Number((size[1] / 2).toFixed(2))
  const blockingObjects = objects.filter(
    (cuboid) => cuboid.presetId !== "3d-ground" && cuboid.presetId !== "3d-water",
  )
  for (let index = 0; index < MAX_CUBOIDS; index += 1) {
    const x = columns[index % columns.length]
    const z = -Math.floor(index / columns.length) * 2
    const occupied = blockingObjects.some(
      (cuboid) => Math.abs(cuboid.center[0] - x) < 0.5 && Math.abs(cuboid.center[2] - z) < 0.5,
    )
    if (!occupied) return [x, y, z]
  }
  return [0, y, 0]
}

function uniqueLayerName(layers: readonly { name?: string }[], baseName: string): string {
  const existing = new Set(layers.map((layer) => layer.name?.trim()).filter(Boolean))
  if (!existing.has(baseName)) return baseName
  let index = 2
  while (existing.has(`${baseName} ${index}`)) {
    index += 1
  }
  return `${baseName} ${index}`
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT"
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function presetSizeForView(preset: ComponentPreset, isBoard: boolean): Vector {
  if (!isBoard) return [...preset.defaultSize3D]
  return presetBoardSize(preset)
}

function parseStoredLayerBoard(
  raw: unknown,
  fallbackId: string,
  fallbackName: string,
): EditableBoard | null {
  if (!raw || typeof raw !== "object") return null
  const candidate = raw as { id?: unknown; name?: unknown; scene?: unknown; settings?: unknown }
  if (!candidate.scene || typeof candidate.scene !== "object") return null
  const id = typeof candidate.id === "string" && candidate.id ? candidate.id : fallbackId
  const name = typeof candidate.name === "string" && candidate.name.trim() ? candidate.name : fallbackName
  const parsedScene = editableScene(candidate.scene as Scene)
  const settings =
    candidate.settings && typeof candidate.settings === "object"
      ? { ...DEFAULT_BOARD_SETTINGS, ...(candidate.settings as Partial<BoardSettings>) }
      : { ...DEFAULT_BOARD_SETTINGS }
  return { id, name, scene: { ...parsedScene, view: "board" }, settings }
}

export function createImportedModelLayerAndNode(params: {
  fileName: string
  assetUrl: string
  modelId: string
  existingCuboids: EditableLayer[]
  customName?: string
  placeAtOrigin?: boolean
  explicitCenter?: Vector
  defaultSize?: Vector
}): { modelLayer: EditableLayer; modelNode: TwinSceneNode } {
  const baseName =
    params.customName?.trim() || params.fileName.replace(/\.[^.]+$/, "") || "导入模型"
  const name = uniqueLayerName(params.existingCuboids, baseName)
  const size: Vector = params.defaultSize ? [...params.defaultSize] : [1.5, 1.5, 1.5]
  const center: Vector = params.explicitCenter
    ? [
        clamp(params.explicitCenter[0], -10_000, 10_000),
        clamp(params.explicitCenter[1], -10_000, 10_000),
        clamp(params.explicitCenter[2], -10_000, 10_000),
      ]
    : params.placeAtOrigin
      ? [0, 0, 0]
      : (() => {
          const placed = placeLayer3D(params.existingCuboids, size)
          return [placed[0], 0, placed[2]]
        })()
  const modelLayer: EditableLayer = {
    id: params.modelId,
    name,
    category: "3d",
    presetId: "3d-equipment",
    center,
    size,
    color: [0.24, 0.68, 0.82],
    widgetConfig: { title: params.fileName, content: params.assetUrl },
    nodeKind: "gltfModel",
    nodeExt: {
      modelUrl: params.assetUrl,
      gltfUrl: params.assetUrl,
      fileName: params.fileName,
      isImportedGroup: true,
    },
  }
  const modelNode: TwinSceneNode = {
    id: `node-${params.modelId}`,
    name,
    kind: "gltfModel",
    visible: true,
    selectable: true,
    highlightOnPick: true,
    position: [...center],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      modelUrl: params.assetUrl,
      gltfUrl: params.assetUrl,
      fileName: params.fileName,
      sourceLayerId: params.modelId,
      isImportedGroup: true,
    },
  }
  return { modelLayer, modelNode }
}

export function isImportedGltfModelGroup(
  layer: EditableLayer | undefined,
  nodes?: readonly TwinSceneNode[] | null,
): boolean {
  if (!layer) return false
  const matchedNode = nodes?.find(
    (n) => n.id === layer.id || n.props?.sourceLayerId === layer.id,
  )
  if (isLibraryModelPieceNode(matchedNode)) {
    return false
  }
  if (isModelGroupNode(matchedNode)) {
    return true
  }
  const isGltf = layer.nodeKind === "gltfModel" || matchedNode?.kind === "gltfModel"
  if (!isGltf) return false
  if (layer.nodeExt?.isLibraryModel || matchedNode?.props?.isLibraryModel) {
    return Boolean(
      layer.nodeExt?.isImportedGroup ||
        matchedNode?.props?.isImportedGroup ||
        (matchedNode?.children?.length ?? 0) > 0,
    )
  }
  return Boolean(
    layer.nodeExt?.isImportedGroup ||
      matchedNode?.props?.isImportedGroup ||
      (matchedNode?.children?.length ?? 0) > 0 ||
      layer.nodeExt?.fileName ||
      matchedNode?.props?.fileName,
  )
}

export type AltCloneParams = {
  id: string
  startCenter: Vector
  startSize: Vector
  startRotation?: number
  targetCenter: Vector
  targetSize: Vector
  targetRotation?: number
}

export function applyAltCloneToTwinScene(
  currentScene: EditableScene,
  params: AltCloneParams,
  generateId: () => string = newObjectId,
): {
  nextScene: EditableScene
  clonedId: string | null
  blockedReason: string | null
} {
  const source = currentScene.cuboids.find((l) => l.id === params.id)
  if (!source) {
    return { nextScene: currentScene, clonedId: null, blockedReason: null }
  }

  const restoreSourceCuboids = (cuboids: EditableLayer[]) =>
    cuboids.map((l) =>
      l.id === params.id
        ? {
            ...l,
            center: [...params.startCenter] as Vector,
            size: [...params.startSize] as Vector,
            ...(params.startRotation !== undefined ? { rotation: params.startRotation } : {}),
          }
        : l,
    )

  const restoreSourceNodes = (nodes: TwinSceneNode[] | undefined) =>
    nodes?.map((n) =>
      n.id === params.id || n.props?.sourceLayerId === params.id
        ? {
            ...n,
            position: [...params.startCenter] as Vector,
            ...(params.startRotation !== undefined
              ? {
                  rotationDeg: [
                    n.rotationDeg?.[0] ?? 0,
                    params.startRotation,
                    n.rotationDeg?.[2] ?? 0,
                  ] as Vector,
                }
              : {}),
          }
        : n,
    )

  if (isImportedGltfModelGroup(source, currentScene.nodes)) {
    return {
      nextScene: {
        ...currentScene,
        cuboids: restoreSourceCuboids(currentScene.cuboids),
        ...(currentScene.nodes ? { nodes: restoreSourceNodes(currentScene.nodes) } : {}),
      },
      clonedId: null,
      blockedReason: "gewaktfaernrm9wb",
    }
  }

  const cloneId = generateId()
  const baseName = source.name?.trim() || "模型"
  const clonedName = uniqueLayerName(currentScene.cuboids, `${baseName} 副本`)
  const clonedSource = structuredClone(source)
  const clonedLayer: EditableLayer = {
    ...clonedSource,
    id: cloneId,
    name: clonedName,
    center: [...params.targetCenter] as Vector,
    size: [...params.targetSize] as Vector,
    rotation: params.targetRotation ?? source.rotation,
    locked: false,
  }

  const sourceNode = currentScene.nodes?.find(
    (n) => n.id === params.id || n.props?.sourceLayerId === params.id,
  )
  const clonedNode: TwinSceneNode | null = sourceNode
    ? {
        ...structuredClone(sourceNode),
        id: `node-${cloneId}`,
        name: clonedName,
        position: [...params.targetCenter] as Vector,
        ...(params.targetRotation !== undefined
          ? {
              rotationDeg: [
                sourceNode.rotationDeg?.[0] ?? 0,
                params.targetRotation,
                sourceNode.rotationDeg?.[2] ?? 0,
              ] as Vector,
            }
          : {}),
        props: {
          ...structuredClone(sourceNode.props ?? {}),
          sourceLayerId: cloneId,
        },
      }
    : null

  const restoredCuboids = restoreSourceCuboids(currentScene.cuboids)
  const restoredNodes = restoreSourceNodes(currentScene.nodes)
  const nextNodesWithClone =
    restoredNodes || clonedNode
      ? [
          ...(restoredNodes ?? []).map((n) =>
            clonedNode?.parentId && n.id === clonedNode.parentId
              ? { ...n, children: [...(n.children ?? []), clonedNode.id] }
              : n,
          ),
          ...(clonedNode ? [clonedNode] : []),
        ]
      : undefined

  return {
    nextScene: {
      ...currentScene,
      cuboids: [...restoredCuboids, clonedLayer],
      ...(nextNodesWithClone ? { nodes: nextNodesWithClone } : {}),
    },
    clonedId: cloneId,
    blockedReason: null,
  }
}

function attachNodeToRoleFolder(
  nodes: TwinSceneNode[],
  childNode: TwinSceneNode,
  role: "models" | "shapes" | "plotting" | "lights" | "panorama" | "surface",
  createIfMissing = false,
): { nodes: TwinSceneNode[]; attachedNode: TwinSceneNode } {
  return attachNodeToRoleFolderCore(nodes, childNode, role, createIfMissing)
}

export function syncPairedTwinNodesForLayerPatch(
  nodes: TwinSceneNode[] | undefined,
  id: string,
  prevLayer: EditableLayer | undefined,
  patch: Partial<Omit<EditableLayer, "id">>,
): TwinSceneNode[] | undefined {
  if (!nodes || nodes.length === 0) return nodes
  let anyChanged = false
  const nextNodes = nodes.map((n) => {
    const isMatch = n.id === id || n.props?.sourceLayerId === id
    if (!isMatch) return n
    let next: TwinSceneNode = n
    let changed = false
    const migratedCuboid = typeof n.props?.legacyPresetId === "string"

    if (patch.center !== undefined) {
      next = {
        ...next,
        position: [...patch.center] as Vector,
        ...(next.props?.kitPieceType === "ao-region"
          ? { props: { ...next.props, center: [...patch.center] } }
          : {}),
      }
      changed = true
    }
    if (
      patch.rotation !== undefined ||
      patch.rotateX !== undefined ||
      patch.rotateY !== undefined
    ) {
      const prevRot = n.rotationDeg ?? [
        prevLayer?.rotateX ?? 0,
        (migratedCuboid ? -1 : 1) * (prevLayer?.rotation ?? 0),
        prevLayer?.rotateY ?? 0,
      ]
      next = {
        ...next,
        rotationDeg: [
          patch.rotateX ?? prevRot[0],
          patch.rotation === undefined ? prevRot[1] : (migratedCuboid ? -1 : 1) * patch.rotation,
          patch.rotateY ?? prevRot[2],
        ],
      }
      changed = true
    }
    if (patch.size !== undefined) {
      const sz = patch.size
      const primShape =
        n.kind === "primitive" && typeof n.props?.shape === "string"
          ? n.props.shape
          : "box"
      if (n.kind === "primitive" && primShape !== "polygonPlane" && primShape !== "curvedPatch") {
        if (primShape === "sphere" || primShape === "cylinder" || primShape === "cone") {
          next = {
            ...next,
            props: {
              ...next.props,
              radius: Math.max(0.05, Math.max(sz[0], sz[2]) * 0.5),
              height: Math.max(0.05, sz[1]),
            },
          }
        } else {
          const w = Math.max(0.01, sz[0])
          const h = Math.max(0.01, sz[1])
          const d = Math.max(0.01, sz[2])
          next = {
            ...next,
            props: {
              ...next.props,
              width: w,
              height: h,
              depth: d,
              ...(primShape === "ground" ? { "ground-size": `${w},${d}` } : {}),
              ...(primShape === "box" ? { "box-size": `${w},${h},${d}` } : {}),
            },
          }
        }
        changed = true
      } else if (next.props?.kitPieceType === "ao-region") {
        next = {
          ...next,
          scale: [1, 1, 1],
          props: {
            ...next.props,
            size: [Math.max(0.1, sz[0]), Math.max(0.1, sz[1]), Math.max(0.1, sz[2])],
          },
        }
        changed = true
      } else if (prevLayer) {
        const prevScale = n.scale ?? [1, 1, 1]
        const rx = sz[0] / Math.max(1e-4, prevLayer.size[0])
        const ry = sz[1] / Math.max(1e-4, prevLayer.size[1])
        const rz = sz[2] / Math.max(1e-4, prevLayer.size[2])
        const scaleAxis = (base: number, ratio: number) => {
          const sign = base < 0 ? -1 : 1
          return sign * clamp(Math.abs(base) * ratio, 0.01, 10_000)
        }
        next = {
          ...next,
          scale: [
            scaleAxis(prevScale[0], rx),
            scaleAxis(prevScale[1], ry),
            scaleAxis(prevScale[2], rz),
          ],
        }
        changed = true
      } else {
        const prevScale = n.scale ?? [1, 1, 1]
        const baseX = Math.max(0.01, Math.abs(prevScale[0]))
        const baseY = Math.max(0.01, Math.abs(prevScale[1]))
        const baseZ = Math.max(0.01, Math.abs(prevScale[2]))
        const rx = sz[0] / baseX
        const ry = sz[1] / baseY
        const rz = sz[2] / baseZ
        if (
          Math.abs(rx - 1) > 1e-3 ||
          Math.abs(ry - 1) > 1e-3 ||
          Math.abs(rz - 1) > 1e-3
        ) {
          const scaleAxis = (base: number, ratio: number) => {
            const sign = base < 0 ? -1 : 1
            return sign * clamp(Math.max(0.01, Math.abs(base)) * ratio, 0.01, 10_000)
          }
          next = {
            ...next,
            scale: [
              scaleAxis(prevScale[0], rx),
              scaleAxis(prevScale[1], ry),
              scaleAxis(prevScale[2], rz),
            ],
          }
          changed = true
        }
      }
    }
    if (patch.hidden !== undefined) {
      next = { ...next, visible: !patch.hidden }
      changed = true
    }
    if (patch.locked !== undefined) {
      next = {
        ...next,
        ...(migratedCuboid ? { selectable: !patch.locked } : {}),
        props: { ...next.props, locked: patch.locked },
      }
      changed = true
    }
    if (migratedCuboid && patch.color !== undefined) {
      next = { ...next, props: { ...next.props, color: colorHex(patch.color) } }
      changed = true
    }
    if (migratedCuboid && patch.opacity !== undefined) {
      next = { ...next, opacity: Math.max(patch.opacity, 0.05) }
      changed = true
    }
    if (patch.name !== undefined) {
      next = { ...next, name: patch.name }
      changed = true
    }

    if (changed) {
      anyChanged = true
      return next
    }
    return n
  })
  return anyChanged ? syncPlottingManagerPayloads({ nodes: nextNodes }).nodes : nodes
}

export function syncTwinCameraForLayerPatch(
  cameras: TwinCameraDef[] | undefined,
  id: string,
  patch: Partial<Omit<EditableLayer, "id">>,
): TwinCameraDef[] | undefined {
  if (!cameras || cameras.length === 0) return cameras
  let anyChanged = false
  const nextCameras = cameras.map((cam) => {
    if (cam.id !== id || (cam.kind !== "walk" && cam.kind !== "fps")) return cam
    const prevPos = cam.pose?.position ?? [11, 8.5, 13]
    const prevTgt = cam.pose?.target ?? [0, 0.7, 0]
    let nextPos: [number, number, number] = [...prevPos]
    let nextTgt: [number, number, number] = [...prevTgt]
    let nextRot: [number, number, number] | undefined = cam.rotationDeg
      ? [...cam.rotationDeg]
      : undefined
    let changed = false

    if (patch.center !== undefined) {
      const dx = patch.center[0] - prevPos[0]
      const dy = patch.center[1] - prevPos[1]
      const dz = patch.center[2] - prevPos[2]
      nextPos = [patch.center[0], patch.center[1], patch.center[2]]
      nextTgt = [prevTgt[0] + dx, prevTgt[1] + dy, prevTgt[2] + dz]
      changed = true
    }

    if (
      patch.rotation !== undefined ||
      patch.rotateX !== undefined ||
      patch.rotateY !== undefined
    ) {
      const baseRot = nextRot ?? [0, 0, 0]
      const rx = patch.rotateX ?? baseRot[0]
      const ry = patch.rotation ?? baseRot[1]
      const rz = patch.rotateY ?? baseRot[2]
      nextRot = [rx, ry, rz]
      const focusDist = Math.max(
        1,
        Math.hypot(nextTgt[0] - nextPos[0], nextTgt[1] - nextPos[1], nextTgt[2] - nextPos[2]),
      )
      const yaw = (ry * Math.PI) / 180
      const pitch = (rx * Math.PI) / 180
      const cp = Math.cos(pitch)
      const fwdX = -Math.sin(yaw) * cp
      const fwdY = Math.sin(pitch)
      const fwdZ = -Math.cos(yaw) * cp
      nextTgt = [
        Number((nextPos[0] + fwdX * focusDist).toFixed(3)),
        Number((nextPos[1] + fwdY * focusDist).toFixed(3)),
        Number((nextPos[2] + fwdZ * focusDist).toFixed(3)),
      ]
      changed = true
    }

    if (!changed) return cam
    anyChanged = true
    return {
      ...cam,
      pose: { position: nextPos, target: nextTgt },
      ...(nextRot ? { rotationDeg: nextRot } : {}),
    }
  })
  return anyChanged ? nextCameras : cameras
}

function attachImportedModelWithClip(
  baseNodes: TwinSceneNode[],
  modelNode: TwinSceneNode,
  fileName: string,
  assetUrl: string,
  manifest?: ModelManifest,
  existingMaterials?: readonly TwinMaterialDef[],
  makeId: () => string = newObjectId,
  extractedGlb?: ExtractedGlbPbrResult | null,
): {
  nodes: TwinSceneNode[]
  attachedNode: TwinSceneNode
  createdMaterials: TwinMaterialDef[]
} {
  const isGltf = /\.(glb|gltf)$/i.test(fileName) || /gltf/i.test(assetUrl)
  let rootWithExtras: TwinSceneNode = modelNode
  let extraChildNodes: TwinSceneNode[] = []
  let createdMaterials: TwinMaterialDef[] = []

  if (manifest) {
    const expanded = expandImportedModelManifest({
      rootNodeId: modelNode.id,
      rootName: modelNode.name,
      assetUrl,
      manifest,
      existingMaterials,
      makeId,
    })
    createdMaterials = expanded.createdMaterials
    extraChildNodes = expanded.childNodes
    rootWithExtras = {
      ...modelNode,
      children: [...(modelNode.children ?? []), ...expanded.rootChildIds],
      props: {
        ...modelNode.props,
        ...expanded.rootPropsPatch,
      },
    }
  }

  const animationClips =
    manifest?.animationClips && manifest.animationClips.length > 0
      ? manifest.animationClips
      : extractedGlb?.animationClips && extractedGlb.animationClips.length > 0
        ? extractedGlb.animationClips
        : []

  if (!isGltf || animationClips.length === 0) {
    const routed = attachNodeToRoleFolder(baseNodes, rootWithExtras, "models")
    return {
      nodes: [...routed.nodes, ...extraChildNodes],
      attachedNode: routed.attachedNode,
      createdMaterials,
    }
  }
  const clipNode = createAutoClipAnimationChildNode(
    rootWithExtras,
    () => `${rootWithExtras.id}-clip`,
    animationClips,
  )
  const modelWithClip: TwinSceneNode = {
    ...rootWithExtras,
    children: rootWithExtras.children?.includes(clipNode.id)
      ? rootWithExtras.children
      : [clipNode.id, ...(rootWithExtras.children ?? [])],
  }
  const { nodes: routedNodes, attachedNode } = attachNodeToRoleFolder(
    baseNodes,
    modelWithClip,
    "models",
  )
  return {
    nodes: [...routedNodes, clipNode, ...extraChildNodes],
    attachedNode,
    createdMaterials,
  }
}

export function applyImportedModelToScene(params: {
  fileName: string
  assetUrl: string
  modelId: string
  isTwinEditMode: boolean
  currentScene: EditableScene
  existingTwin?: EditableLayer | null
  whalePreset?: ComponentPreset | null
  whaleId?: string
  manifest?: ModelManifest
  extractedGlb?: ExtractedGlbPbrResult | null
  makeId?: () => string
  customName?: string
  placeAtOrigin?: boolean
  explicitCenter?: Vector
  defaultSize?: Vector
}): {
  nextScene: EditableScene
  modelLayer: EditableLayer
  modelNode: TwinSceneNode
  editingTwinId?: string
  createdNewWhaleTwin: boolean
} {
  const makeId = params.makeId ?? newObjectId
  const registerFallbackMaterials = <T extends EditableScene>(
    target: T,
    rootNodeId: string,
    alreadyCreated: number,
  ): T => {
    if (alreadyCreated > 0 || !params.extractedGlb || params.extractedGlb.materials.length === 0) {
      return target
    }
    return registerGlbPbrMaterialsOnScene({
      scene: target,
      targetNodeId: rootNodeId,
      modelUrl: params.assetUrl,
      extracted: params.extractedGlb,
      makeId,
    }).nextScene
  }
  if (params.isTwinEditMode) {
    const { modelLayer, modelNode } = createImportedModelLayerAndNode({
      fileName: params.fileName,
      assetUrl: params.assetUrl,
      modelId: params.modelId,
      existingCuboids: params.currentScene.cuboids,
      customName: params.customName,
      placeAtOrigin: params.placeAtOrigin,
      explicitCenter: params.explicitCenter,
      defaultSize: params.defaultSize,
    })
    const { nodes: nextNodes, attachedNode, createdMaterials } = attachImportedModelWithClip(
      params.currentScene.nodes ?? [],
      modelNode,
      params.fileName,
      params.assetUrl,
      params.manifest,
      params.currentScene.materials,
      makeId,
      params.extractedGlb,
    )
    const nextScene = registerFallbackMaterials(
      {
        ...params.currentScene,
        cuboids: [...params.currentScene.cuboids, modelLayer],
        nodes: nextNodes,
        ...(createdMaterials.length > 0
          ? { materials: [...(params.currentScene.materials ?? []), ...createdMaterials] }
          : {}),
      },
      attachedNode.id,
      createdMaterials.length,
    )
    return {
      nextScene,
      modelLayer,
      modelNode: nextScene.nodes?.find((n) => n.id === attachedNode.id) ?? attachedNode,
      createdNewWhaleTwin: false,
    }
  }

  if (params.existingTwin) {
    const baseTwin =
      params.existingTwin.twinScene ??
      editableScene(createDefaultTwinScene(params.existingTwin.presetId), true)
    const { modelLayer, modelNode } = createImportedModelLayerAndNode({
      fileName: params.fileName,
      assetUrl: params.assetUrl,
      modelId: params.modelId,
      existingCuboids: baseTwin.cuboids,
      customName: params.customName,
      placeAtOrigin: params.placeAtOrigin,
    })
    const { nodes: nextNodes, attachedNode, createdMaterials } = attachImportedModelWithClip(
      baseTwin.nodes ?? [],
      modelNode,
      params.fileName,
      params.assetUrl,
      params.manifest,
      baseTwin.materials,
      makeId,
      params.extractedGlb,
    )
    const nextTwin: EditableScene = registerFallbackMaterials(
      {
        ...baseTwin,
        view: "scene",
        cuboids: [...baseTwin.cuboids, modelLayer],
        nodes: nextNodes,
        ...(createdMaterials.length > 0
          ? { materials: [...(baseTwin.materials ?? []), ...createdMaterials] }
          : {}),
      },
      attachedNode.id,
      createdMaterials.length,
    )
    return {
      nextScene: {
        ...params.currentScene,
        cuboids: params.currentScene.cuboids.map((l) =>
          l.id === params.existingTwin?.id ? { ...l, twinScene: nextTwin } : l,
        ),
      },
      modelLayer,
      modelNode: nextTwin.nodes?.find((n) => n.id === attachedNode.id) ?? attachedNode,
      editingTwinId: params.existingTwin.id,
      createdNewWhaleTwin: false,
    }
  }

  const whaleId = params.whaleId ?? `whale-${params.modelId}`
  const baseTwin = editableScene(createDefaultTwinScene("3d-whaletwin"), true)
  const { modelLayer, modelNode } = createImportedModelLayerAndNode({
    fileName: params.fileName,
    assetUrl: params.assetUrl,
    modelId: params.modelId,
    existingCuboids: baseTwin.cuboids,
    customName: params.customName,
    placeAtOrigin: params.placeAtOrigin,
  })
  const { nodes: nextNodes, attachedNode, createdMaterials } = attachImportedModelWithClip(
    baseTwin.nodes ?? [],
    modelNode,
    params.fileName,
    params.assetUrl,
    params.manifest,
    baseTwin.materials,
    makeId,
    params.extractedGlb,
  )
  const builtTwin: EditableScene = registerFallbackMaterials(
    {
      ...baseTwin,
      view: "scene",
      cuboids: [...baseTwin.cuboids, modelLayer],
      nodes: nextNodes,
      ...(createdMaterials.length > 0
        ? { materials: [...(baseTwin.materials ?? []), ...createdMaterials] }
        : {}),
    },
    attachedNode.id,
    createdMaterials.length,
  )
  const whaleLayer: EditableLayer = {
    id: whaleId,
    name: uniqueLayerName(params.currentScene.cuboids, params.whalePreset?.name ?? "3D空场景"),
    category: "3d",
    presetId: "3d-whaletwin",
    center: [0, 0, 0],
    size: [boardWidth, 1, boardHeight],
    color: params.whalePreset?.defaultColor ? [...params.whalePreset.defaultColor] : [0, 0.54, 1],
    twinScene: builtTwin,
  }
  return {
    nextScene: {
      ...params.currentScene,
      cuboids: [...params.currentScene.cuboids, whaleLayer],
    },
    modelLayer,
    modelNode: builtTwin.nodes?.find((n) => n.id === attachedNode.id) ?? attachedNode,
    editingTwinId: whaleId,
    createdNewWhaleTwin: true,
  }
}

export type ActiveTwinBrushTarget = {
  brushKind: "vegetationBrush" | "materialBrush" | "terrainSculpt"
  nodeId?: string
  layerId?: string
  /** Optional child `terrain-material-layer` node ID holding active brush parameters. */
  brushPropsNodeId?: string
  /** For `materialBrush`, tracks whether painting targets the water material or non-water layer channel. */
  brushChannel?: "water" | "layer"
  /** For `materialBrush`, resolved material ID matching `brushChannel` (water material vs non-water proxy material). */
  targetMaterialId?: string
}

export function resolveActiveTwinBrushTarget(
  scene: EditableScene,
  isTwinEditMode: boolean,
  selectedTwinTarget: TwinSelectedTarget,
  selectedIds: readonly string[],
): ActiveTwinBrushTarget | null {
  if (!isTwinEditMode) return null
  const allNodes = scene.nodes ?? []
  if (selectedTwinTarget?.kind === "material") {
    const brushOwner = allNodes.find(
      (n) => n.kind === "materialBrush" && n.materialId === selectedTwinTarget.id,
    )
    if (brushOwner && Boolean(brushOwner.props?.brushActive)) {
      const ownerLayer = scene.cuboids.find(
        (c) =>
          c.id === brushOwner.id ||
          (typeof brushOwner.props?.sourceLayerId === "string" &&
            c.id === brushOwner.props.sourceLayerId),
      )
      return {
        brushKind: "materialBrush",
        nodeId: brushOwner.id,
        ...(ownerLayer ? { layerId: ownerLayer.id } : {}),
        brushChannel: "water",
        ...(brushOwner.materialId ? { targetMaterialId: brushOwner.materialId } : {}),
      }
    }
    return null
  }
  const targetId =
    selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
      ? selectedTwinTarget.id
      : selectedIds[0]
  if (!targetId) return null
  const matchedNode = allNodes.find(
    (n) => n.id === targetId || n.props?.sourceLayerId === targetId,
  )
  const matchedCuboid = scene.cuboids.find(
    (c) =>
      c.id === targetId ||
      (typeof matchedNode?.props?.sourceLayerId === "string" &&
        c.id === matchedNode.props.sourceLayerId),
  )
  const kind = matchedNode?.kind ?? matchedCuboid?.nodeKind
  const props = matchedNode?.props ?? matchedCuboid?.nodeExt
  if (kind === "vegetationBrush" && Boolean(props?.paintActive)) {
    return {
      brushKind: "vegetationBrush",
      ...(matchedNode ? { nodeId: matchedNode.id } : {}),
      ...(matchedCuboid ? { layerId: matchedCuboid.id } : {}),
    }
  }
  if (kind === "materialBrush" && Boolean(props?.brushActive)) {
    return {
      brushKind: "materialBrush",
      ...(matchedNode ? { nodeId: matchedNode.id } : {}),
      ...(matchedCuboid ? { layerId: matchedCuboid.id } : {}),
    }
  }
  if (kind === "terrain" && Boolean(props?.brushActive)) {
    return {
      brushKind: "terrainSculpt",
      ...(matchedNode ? { nodeId: matchedNode.id } : {}),
      ...(matchedCuboid ? { layerId: matchedCuboid.id } : {}),
    }
  }
  if (matchedNode?.props?.kitPieceType === "terrain-material-layer") {
    const byId = new Map(allNodes.map((n) => [n.id, n]))
    let cur: TwinSceneNode | undefined = matchedNode.parentId
      ? byId.get(matchedNode.parentId)
      : undefined
    const seen = new Set<string>([matchedNode.id])
    let enclosingProxyMaterialId: string | undefined =
      typeof matchedNode.props?.proxyMaterialId === "string" && matchedNode.props.proxyMaterialId
        ? matchedNode.props.proxyMaterialId
        : undefined
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      if (
        !enclosingProxyMaterialId &&
        cur.props?.kitPieceType === "pbr-material-proxy" &&
        typeof cur.props.proxyMaterialId === "string" &&
        cur.props.proxyMaterialId
      ) {
        enclosingProxyMaterialId = cur.props.proxyMaterialId
      }
      if (cur.kind === "terrain" || cur.kind === "materialBrush") {
        const layerBrushActive =
          Boolean(props?.brushActive) || (cur.kind === "materialBrush" && Boolean(cur.props?.brushActive))
        if (!layerBrushActive) break
        const ownerLayer = scene.cuboids.find(
          (c) =>
            c.id === cur!.id ||
            (typeof cur!.props?.sourceLayerId === "string" &&
              c.id === cur!.props.sourceLayerId),
        )
        let resolvedLayerMatId: string | undefined
        if (cur.kind === "materialBrush") {
          const fallbackProxy = !enclosingProxyMaterialId
            ? allNodes.find(
                (n) => n.parentId === cur!.id && n.props?.kitPieceType === "pbr-material-proxy",
              )
            : undefined
          resolvedLayerMatId =
            enclosingProxyMaterialId ??
            (typeof fallbackProxy?.props?.proxyMaterialId === "string" &&
            fallbackProxy.props.proxyMaterialId
              ? fallbackProxy.props.proxyMaterialId
              : typeof cur.props?.targetMaterialId === "string" &&
                  cur.props.targetMaterialId &&
                  cur.props.targetMaterialId !== cur.materialId
                ? cur.props.targetMaterialId
                : undefined)
        }
        return {
          brushKind: cur.kind === "terrain" ? "terrainSculpt" : "materialBrush",
          nodeId: cur.id,
          ...(ownerLayer ? { layerId: ownerLayer.id } : {}),
          ...(props?.brushActive ? { brushPropsNodeId: matchedNode.id } : {}),
          ...(cur.kind === "materialBrush"
            ? {
                brushChannel: "layer" as const,
                ...(resolvedLayerMatId ? { targetMaterialId: resolvedLayerMatId } : {}),
              }
            : {}),
        }
      }
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
  }
  return null
}

export function applyTwinBrushPaintToScene(
  current: EditableScene,
  target: ActiveTwinBrushTarget,
  worldCenter: Vector,
  points?: readonly Vector[],
  options?: {
    ctrlKey?: boolean
    shiftKey?: boolean
    sampleGroundY?: (x: number, z: number) => number | undefined
  },
): EditableScene {
  const matchedNode = target.nodeId
    ? (current.nodes ?? []).find((n) => n.id === target.nodeId)
    : target.layerId
      ? (current.nodes ?? []).find(
          (n) => n.id === target.layerId || n.props?.sourceLayerId === target.layerId,
        )
      : undefined
  const matchedCuboid = target.layerId
    ? current.cuboids.find((c) => c.id === target.layerId)
    : undefined
  if (!matchedNode && !matchedCuboid) return current

  const brushPropsNode = target.brushPropsNodeId
    ? (current.nodes ?? []).find((n) => n.id === target.brushPropsNodeId)
    : undefined
  const baseProps = matchedNode?.props ?? matchedCuboid?.nodeExt ?? {}
  const props = brushPropsNode?.props ? { ...baseProps, ...brushPropsNode.props } : baseProps
  if (target.brushKind === "vegetationBrush") {
    const explicitVegMode = props.vegetationToolMode
    if (
      matchedNode &&
      (explicitVegMode === "add" || explicitVegMode === "brush" || explicitVegMode === "erase")
    ) {
      const strokePoints: [number, number, number][] =
        points && points.length > 0
          ? points.map((pt) => [pt[0], pt[1], pt[2]])
          : [[worldCenter[0], worldCenter[1], worldCenter[2]]]
      return applyVegetationStrokeAction({
        scene: current,
        brushNodeId: matchedNode.id,
        strokePoints,
        overrideMode: explicitVegMode,
        sampleGroundY: options?.sampleGroundY,
      })
    }
    const prevInstances = Array.isArray(props.instances)
      ? (props.instances as Array<Record<string, unknown>>)
      : []
    const modelUrl =
      typeof props.modelUrl === "string" && props.modelUrl.trim()
        ? props.modelUrl.trim()
        : typeof props.gltfUrl === "string"
          ? props.gltfUrl.trim()
          : ""
    const sizeMin = Number.isFinite(Number(props.sizeMin)) ? Number(props.sizeMin) : 0.8
    const sizeMax = Number.isFinite(Number(props.sizeMax)) ? Number(props.sizeMax) : 1.2
    const rotMinDeg = Number.isFinite(Number(props.rotMinDeg)) ? Number(props.rotMinDeg) : 0
    const rotMaxDeg = Number.isFinite(Number(props.rotMaxDeg)) ? Number(props.rotMaxDeg) : 360
    const samplePts = points && points.length > 0 ? points : [worldCenter]
    const added = samplePts.map((pt, offsetIdx) => {
      const idx = prevInstances.length + offsetIdx
      const scaleSpan = Math.max(0, sizeMax - sizeMin)
      const scale = Number((sizeMin + scaleSpan * (((idx % 3) + 1) / 3)).toFixed(2))
      const rotSpan = rotMaxDeg - rotMinDeg
      const rotationYDeg =
        rotSpan > 0
          ? Math.round(rotMinDeg + (((idx * 47) % 360) / 360) * rotSpan)
          : rotMinDeg
      return {
        position: [
          Number(pt[0].toFixed(2)),
          Number(pt[1].toFixed(2)),
          Number(pt[2].toFixed(2)),
        ] as Vector,
        rotationYDeg,
        scale,
        modelUrl,
      }
    })
    const nextInstances = [...prevInstances, ...added]
    return {
      ...current,
      ...(matchedCuboid
        ? {
            cuboids: current.cuboids.map((c) =>
              c.id === matchedCuboid.id
                ? { ...c, nodeExt: { ...c.nodeExt, instances: nextInstances } }
                : c,
            ),
          }
        : {}),
      ...(matchedNode
        ? {
            nodes: (current.nodes ?? []).map((n) =>
              n.id === matchedNode.id
                ? { ...n, props: { ...n.props, instances: nextInstances } }
                : n,
            ),
          }
        : {}),
    }
  }

  if (target.brushKind === "terrainSculpt") {
    const isMaterialLayerPaint = brushPropsNode?.props?.kitPieceType === "terrain-material-layer"
    const prevStamps = Array.isArray(props.sculptStamps)
      ? (props.sculptStamps as unknown[]).filter((v): v is number => typeof v === "number" && Number.isFinite(v))
      : []
    const prevLayerPaintStamps = Array.isArray(baseProps.layerPaintStamps)
      ? (baseProps.layerPaintStamps as unknown[]).filter(
          (v): v is number => typeof v === "number" && Number.isFinite(v),
        )
      : []
    const brushSize = Number.isFinite(Number(props.brushSize))
      ? Math.max(0.5, Number(props.brushSize))
      : DEFAULT_TERRAIN_BRUSH_SIZE
    const radius = Number((brushSize * 0.5).toFixed(2))
    const strength = Number.isFinite(Number(props.brushStrength))
      ? Math.max(0, Number(props.brushStrength))
      : DEFAULT_TERRAIN_BRUSH_STRENGTH
    const softness = Number.isFinite(Number(props.brushSoftness))
      ? Math.max(0.05, Math.min(1, Number(props.brushSoftness)))
      : DEFAULT_TERRAIN_BRUSH_SOFTNESS
    const shapeId = props.brushShape === "square" ? 1 : 0
    const rawPts = points && points.length > 0 ? points : [worldCenter]
    const sampledPts = resampleTerrainBrushStroke(
      rawPts,
      Math.max(0.8, radius * 0.38),
      24,
    )
    const nextStamps = [...prevStamps]
    const nextLayerPaintStamps = [...prevLayerPaintStamps]

    let stampValue = 0
    let opShapeCode = shapeId
    if (!isMaterialLayerPaint) {
      const sculptMode = resolveTerrainSculptMode(props)
      const action = resolveEffectiveTerrainSculptAction(sculptMode, options)
      if (action === "smooth") {
        stampValue = Number(Math.min(1, Math.max(0.18, strength * 0.35)).toFixed(3))
        opShapeCode = shapeId === 1 ? 3 : 2
      } else if (action === "flatten" || action === "flattenZero") {
        const targetY =
          action === "flattenZero"
            ? 0
            : Number.isFinite(worldCenter[1])
              ? worldCenter[1]
              : 0
        stampValue = Number(targetY.toFixed(3))
        opShapeCode = shapeId === 1 ? 5 : 4
      } else if (action === "holeCarve" || action === "holeRestore") {
        stampValue = action === "holeRestore" ? -1 : 1
        opShapeCode = shapeId === 1 ? 7 : 6
      } else {
        let strokeLen = 0
        for (let i = 1; i < sampledPts.length; i += 1) {
          const a = sampledPts[i - 1]!
          const b = sampledPts[i]!
          strokeLen += Math.hypot(b[0] - a[0], b[2] - a[2])
        }
        const overlap =
          sampledPts.length <= 1
            ? 1
            : Math.min(2.6, Math.max(1, sampledPts.length / Math.max(1, strokeLen / Math.max(1, radius) + 1)))
        const sign = action === "lower" ? -1 : 1
        stampValue = Number(((sign * strength * 4.5) / overlap).toFixed(3))
        opShapeCode = shapeId
      }
    }

    let layerIndex = 0
    if (isMaterialLayerPaint && brushPropsNode) {
      const siblingLayers = (current.nodes ?? []).filter(
        (n) =>
          n.parentId === brushPropsNode.parentId &&
          n.props?.kitPieceType === "terrain-material-layer",
      )
      const idx = siblingLayers.findIndex((n) => n.id === brushPropsNode.id)
      layerIndex = idx >= 0 ? idx : 0
    }
    const paintStrength = Number(
      ((options?.ctrlKey ? -1 : 1) * Math.min(1, Math.max(0.05, strength * 0.5))).toFixed(3),
    )
    for (const p of sampledPts) {
      const px = Number(p[0].toFixed(2))
      const pz = Number(p[2].toFixed(2))
      nextStamps.push(px, pz, radius, stampValue, softness, opShapeCode)
      if (isMaterialLayerPaint) {
        nextLayerPaintStamps.push(px, pz, radius, paintStrength, softness, shapeId, layerIndex)
      }
    }
    const terrainPatch: Record<string, unknown> = {
      sculptStamps: nextStamps,
      ...(isMaterialLayerPaint ? { layerPaintStamps: nextLayerPaintStamps } : {}),
    }
    return {
      ...current,
      ...(matchedCuboid
        ? {
            cuboids: current.cuboids.map((c) =>
              c.id === matchedCuboid.id
                ? { ...c, nodeExt: { ...c.nodeExt, ...terrainPatch } }
                : c,
            ),
          }
        : {}),
      ...(matchedNode
        ? {
            nodes: (current.nodes ?? []).map((n) =>
              n.id === matchedNode.id
                ? { ...n, props: { ...n.props, ...terrainPatch } }
                : n,
            ),
          }
        : {}),
    }
  }

  const prevStrokes = Array.isArray(props.strokes)
    ? (props.strokes as Array<Record<string, unknown>>)
    : []
  const rawRadius = props.brushRadius ?? props["brush-radius"]
  const radius = Number.isFinite(Number(rawRadius)) && Number(rawRadius) > 0 ? Number(rawRadius) : 2
  const rawStrength = Number(props.brushStrength ?? props.strength)
  const absStrength =
    Number.isFinite(rawStrength) && rawStrength > 0
      ? Number(Math.min(1, Math.max(0.05, rawStrength)).toFixed(2))
      : 1
  const eraseMode = Boolean(props.eraseMode) || props.materialToolMode === "erase"
  const fallbackPrevChannel: "water" | "layer" =
    baseProps.activeBrushChannel === "water" ? "water" : "layer"
  const effectiveChannel: "water" | "layer" = target.brushChannel ?? fallbackPrevChannel
  const fallbackPrevMatId =
    fallbackPrevChannel === "water"
      ? (matchedNode?.materialId ?? "")
      : typeof baseProps.targetMaterialId === "string"
        ? baseProps.targetMaterialId
        : ""
  const effectiveMaterialId =
    target.targetMaterialId ??
    (effectiveChannel === "water"
      ? (matchedNode?.materialId ?? "")
      : typeof baseProps.targetMaterialId === "string"
        ? baseProps.targetMaterialId
        : "")
  const rawPrevChannels = Array.isArray(baseProps.strokeChannels)
    ? (baseProps.strokeChannels as unknown[])
    : []
  const rawPrevMatIds = Array.isArray(baseProps.strokeMaterialIds)
    ? (baseProps.strokeMaterialIds as unknown[])
    : []
  const prevEntries = prevStrokes.map((stroke, idx) => {
    const ch =
      rawPrevChannels[idx] === "water" || rawPrevChannels[idx] === "layer"
        ? (rawPrevChannels[idx] as "water" | "layer")
        : fallbackPrevChannel
    const mid =
      typeof rawPrevMatIds[idx] === "string"
        ? (rawPrevMatIds[idx] as string)
        : ch === "water"
          ? (matchedNode?.materialId ?? "")
          : fallbackPrevMatId
    return { stroke, channel: ch, materialId: mid }
  })
  const channelSyncPatch: Record<string, unknown> = {
    ...(target.brushChannel ? { activeBrushChannel: target.brushChannel } : {}),
    ...(target.targetMaterialId ? { targetMaterialId: target.targetMaterialId } : {}),
  }
  const nodePropsRec = matchedNode?.props
  const cuboidExtRec = matchedCuboid?.nodeExt
  const needsChannelSync =
    (target.brushChannel !== undefined &&
      ((nodePropsRec !== undefined && nodePropsRec.activeBrushChannel !== target.brushChannel) ||
        (cuboidExtRec !== undefined && cuboidExtRec.activeBrushChannel !== target.brushChannel))) ||
    (target.targetMaterialId !== undefined &&
      ((nodePropsRec !== undefined && nodePropsRec.targetMaterialId !== target.targetMaterialId) ||
        (cuboidExtRec !== undefined && cuboidExtRec.targetMaterialId !== target.targetMaterialId)))
  const hasSameChannelPositive = prevEntries.some(
    (entry) => entry.channel === effectiveChannel && Number(entry.stroke.strength ?? 1) >= 0,
  )
  if (eraseMode && (prevStrokes.length === 0 || !hasSameChannelPositive)) {
    if (!needsChannelSync) {
      return current
    }
    return {
      ...current,
      ...(matchedCuboid
        ? {
            cuboids: current.cuboids.map((c) =>
              c.id === matchedCuboid.id
                ? { ...c, nodeExt: { ...c.nodeExt, ...channelSyncPatch } }
                : c,
            ),
          }
        : {}),
      ...(matchedNode
        ? {
            nodes: (current.nodes ?? []).map((n) =>
              n.id === matchedNode.id
                ? { ...n, props: { ...n.props, ...channelSyncPatch } }
                : n,
            ),
          }
        : {}),
    }
  }
  const basePts: Vector[] =
    points && points.length >= 2
      ? points.map(
          (p) =>
            [Number(p[0].toFixed(2)), Number(p[1].toFixed(2)), Number(p[2].toFixed(2))] as Vector,
        )
      : [
          [
            Number(worldCenter[0].toFixed(2)),
            Number(worldCenter[1].toFixed(2)),
            Number(worldCenter[2].toFixed(2)),
          ] as Vector,
          [
            Number((worldCenter[0] + 0.5).toFixed(2)),
            Number(worldCenter[1].toFixed(2)),
            Number((worldCenter[2] + 0.5).toFixed(2)),
          ] as Vector,
        ]
  const filteredEntries = eraseMode
    ? prevEntries.filter((entry) => {
        if (entry.channel !== effectiveChannel) return true
        const st = entry.stroke
        const stPts = Array.isArray(st.points) ? (st.points as Vector[]) : []
        const stRad = Number.isFinite(Number(st.radius)) ? Number(st.radius) : radius
        if (stPts.length === 0 || Number(st.strength ?? 1) < 0) return true
        const fullyCovered = stPts.every((sp) =>
          basePts.some((ep) => Math.hypot(sp[0] - ep[0], sp[2] - ep[2]) + stRad <= radius * 0.95),
        )
        return !fullyCovered
      })
    : prevEntries
  const nextEntries = [
    ...filteredEntries,
    {
      stroke: { points: basePts, radius, strength: eraseMode ? -absStrength : absStrength },
      channel: effectiveChannel,
      materialId: effectiveMaterialId,
    },
  ]
  const nextStrokes = nextEntries.map((e) => e.stroke)
  const nextStrokeChannels = nextEntries.map((e) => e.channel)
  const nextStrokeMaterialIds = nextEntries.map((e) => e.materialId)
  const brushStrokePatch: Record<string, unknown> = {
    ...channelSyncPatch,
    strokes: nextStrokes,
    strokeChannels: nextStrokeChannels,
    strokeMaterialIds: nextStrokeMaterialIds,
  }
  return {
    ...current,
    ...(matchedCuboid
      ? {
          cuboids: current.cuboids.map((c) =>
            c.id === matchedCuboid.id
              ? { ...c, nodeExt: { ...c.nodeExt, ...brushStrokePatch } }
              : c,
          ),
        }
      : {}),
    ...(matchedNode
      ? {
          nodes: (current.nodes ?? []).map((n) =>
            n.id === matchedNode.id
              ? { ...n, props: { ...n.props, ...brushStrokePatch } }
              : n,
          ),
        }
      : {}),
  }
}

export function reconcileTwinTargetAfterHistoryJump(
  restoredTwinScene: EditableScene,
  currentTarget: TwinSelectedTarget,
  restoredSelectionIds: readonly string[],
): TwinSelectedTarget {
  const nodes = restoredTwinScene.nodes ?? []
  const materials = restoredTwinScene.materials ?? []
  const cameras = restoredTwinScene.cameras ?? []
  const firstId = restoredSelectionIds[0]
  if (firstId) {
    if (restoredTwinScene.cuboids.some((c) => c.id === firstId)) {
      const pairedNode = nodes.find((n) => n.props?.sourceLayerId === firstId)
      return pairedNode ? { kind: "node", id: pairedNode.id } : { kind: "cuboid", id: firstId }
    }
    if (nodes.some((n) => n.id === firstId)) {
      return { kind: "node", id: firstId }
    }
  }
  if (!currentTarget) return { kind: "scene" }
  if (currentTarget.kind === "scene" || currentTarget.kind === "sky") return currentTarget
  if (currentTarget.kind === "material") {
    return materials.some((m) => m.id === currentTarget.id) ? currentTarget : { kind: "scene" }
  }
  if (currentTarget.kind === "node") {
    return nodes.some((n) => n.id === currentTarget.id) ? currentTarget : { kind: "scene" }
  }
  if (currentTarget.kind === "cuboid") {
    return restoredTwinScene.cuboids.some((c) => c.id === currentTarget.id)
      ? currentTarget
      : { kind: "scene" }
  }
  if (currentTarget.kind === "camera") {
    return cameras.some((c) => c.id === currentTarget.id) ? currentTarget : { kind: "scene" }
  }
  return { kind: "scene" }
}

export function resolvePreviewStartBoardId(
  boards: readonly { id: string }[],
  demoBoardIds?: readonly string[],
): string | undefined {
  const firstConfigured = Array.isArray(demoBoardIds)
    ? demoBoardIds.find((id) => boards.some((b) => b.id === id))
    : undefined
  return firstConfigured ?? boards[0]?.id
}

export function resolveEditorViewportTarget(params: {
  preview: boolean
  isTwinEditMode: boolean
  editingBoard: EditableBoard
  editingTwinLayer: EditableLayer | null
  resolvedScene: EditableScene
  boundRowsByNode: ReadonlyMap<string, Row[]>
  previewActiveBoard?: EditableBoard | null
  previewBoundRowsByNode?: ReadonlyMap<string, Row[]>
}): {
  boardId: string
  boardName: string
  scene: EditableScene
  boundRowsByNode: ReadonlyMap<string, Row[]>
} {
  if (params.preview && params.previewActiveBoard) {
    return {
      boardId: params.previewActiveBoard.id,
      boardName: params.previewActiveBoard.name,
      scene: params.previewActiveBoard.scene,
      boundRowsByNode: params.previewBoundRowsByNode ?? params.boundRowsByNode,
    }
  }
  return {
    boardId:
      params.isTwinEditMode && params.editingTwinLayer
        ? `${params.editingBoard.id}::${params.editingTwinLayer.id}`
        : params.editingBoard.id,
    boardName:
      params.isTwinEditMode && params.editingTwinLayer
        ? (params.editingTwinLayer.name ?? "鲸孪生")
        : params.editingBoard.name,
    scene: params.resolvedScene,
    boundRowsByNode: params.boundRowsByNode,
  }
}

export type SceneEditorSwitchStateDeps = {
  preview: boolean
  activeSceneIs3d: boolean
  previewLookupLayers: readonly { id: string }[]
  switchNodeState?: (slotId: string, nodeId: string, stateName: string) => unknown
  setPreviewLayerStateOverride: (targetLayerId: string, nextState: string) => void
  clearPreviewLayerStateOverrides: () => void
  setStateMode: (nextState: string) => void
}

export function applyChartSwitchStateCallback(
  stateId: string,
  targetLayerId: string | undefined,
  deps: Pick<
    SceneEditorSwitchStateDeps,
    "preview" | "previewLookupLayers" | "setPreviewLayerStateOverride" | "clearPreviewLayerStateOverrides" | "setStateMode"
  >,
) {
  const nextState = stateId || "default"
  if (targetLayerId && targetLayerId !== "__board__" && targetLayerId !== "__scene__") {
    if (deps.preview && deps.previewLookupLayers.some((l) => l.id === targetLayerId)) {
      deps.setPreviewLayerStateOverride(targetLayerId, nextState)
    }
    return
  }
  deps.clearPreviewLayerStateOverrides()
  deps.setStateMode(nextState)
}

export function dispatchViewportSwitchState(
  stateId: string,
  targetLayerId: string | undefined,
  deps: SceneEditorSwitchStateDeps,
) {
  const nextState = stateId || "default"
  if (
    deps.activeSceneIs3d &&
    targetLayerId &&
    targetLayerId !== "__board__" &&
    targetLayerId !== "__scene__" &&
    targetLayerId !== "__all__" &&
    targetLayerId !== "*"
  ) {
    deps.switchNodeState?.("", targetLayerId, nextState)
    return
  }
  if (
    deps.preview &&
    targetLayerId &&
    targetLayerId !== "__board__" &&
    targetLayerId !== "__scene__" &&
    targetLayerId !== "__all__" &&
    targetLayerId !== "*"
  ) {
    if (targetLayerId.includes("::")) {
      const sepIdx = targetLayerId.indexOf("::")
      const slotId = targetLayerId.slice(0, sepIdx).trim()
      const nodeId = targetLayerId.slice(sepIdx + 2).trim()
      if (nodeId && nodeId !== "__scene__" && nodeId !== "__all__" && nodeId !== "*") {
        deps.switchNodeState?.(slotId, nodeId, nextState)
      }
      return
    }
    if (!deps.previewLookupLayers.some((l) => l.id === targetLayerId)) {
      deps.switchNodeState?.("", targetLayerId, nextState)
      return
    }
  }
  applyChartSwitchStateCallback(nextState, targetLayerId, deps)
}

export function shouldPersistCameraChange(commit: boolean): boolean {
  return commit
}

export function resolveInitialCameraPose(
  basePose: { position: Vector; target: Vector },
  kind: TwinCameraKind,
): { position: Vector; target: Vector } {
  if (kind !== "fps") return basePose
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

export const TWIN_DATA_PROP_KEYS = [
  "linkageBroadcastEnabled",
  "linkage-out",
  "linkageReceiveEnabled",
  "linkage-in",
  "linkage-advanced",
  "linkage-mode",
  "selection-out",
  "selection-in",
  "selection-advanced",
  "selection-mode",
  "dataFilterEnabled",
  "filter",
  "dataFilterMode",
  "filter-condition",
  "dataFilterConditionId",
  "filter-condition-select",
  "dataFilterValue",
  "filter-data-row-num",
  "filter-data-start-rows-num",
  "filter-data-rows",
  "filter-table-field",
  "filter-table-field-condition",
  "filter-table-field-value",
  "dataConditionField",
  "dataSourceScope",
  "publicDataSourceId",
  "rowCarouselEnabled",
  "ownDataJson",
  "linkageField",
  "relationship-field",
  "relationship-value",
  "controlVisibleNameField",
  "controlVisibleValueField",
  "controlColorNameField",
  "controlColorValueField",
  "controlValueNameField",
  "controlValueField",
  "controlValueLabel",
  "controlValueChoroplethEnabled",
  "controlColorRampPreset",
  "controlColorSteps",
  "controlValueColorLow",
  "controlValueColorMid",
  "controlValueColorHigh",
  "controlValueLiftMax",
  "controlPopupInjectEnabled",
  "dataCoordType",
  "pathDataKind",
  "dataPosField",
  "dataClosedField",
  "dataNameField",
  "dataKeyField",
] as const

function resolveTwinCameraDisplayLabel(cam: { name?: string; kind?: TwinCameraKind }): string {
  return cam.kind === "arcRotate" && (!cam.name || cam.name === "主相机")
    ? "鸟瞰相机"
    : (cam.name ?? "相机")
}

export function isTwinDataTargetLocked(
  scene: Pick<TwinSceneDocument, "nodes" | "cameras" | "cuboids">,
  targetId: string,
): boolean {
  if (isInternalTwinMetaNodeId(targetId)) return true
  const nodes = scene.nodes ?? []
  const targetNode = nodes.find((n) => n.id === targetId)
  if (targetNode) {
    const byId = new Map(nodes.map((n) => [n.id, n]))
    const visited = new Set<string>()
    let cur: TwinSceneNode | undefined = targetNode
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id)
      if (cur.props?.locked === true) return true
      const sourceLayerId = cur.props?.sourceLayerId
      if (typeof sourceLayerId === "string") {
        const paired = scene.cuboids?.find((c) => c.id === sourceLayerId) as
          | { locked?: boolean }
          | undefined
        if (paired?.locked === true) return true
      }
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
    return false
  }
  const targetCam = scene.cameras?.find((c) => c.id === targetId)
  if (!targetCam) return false
  const camFolderMeta = nodes.find((n) => n.id === "__cam_meta___folder__")
  if (camFolderMeta?.props?.locked === true) return true
  const camMeta = nodes.find((n) => n.id === `__cam_meta_${targetCam.id}`)
  return camMeta?.props?.locked === true
}

export function extractTwinDataProps(
  scene: Pick<TwinSceneDocument, "nodes" | "cameras">,
  targetId: string,
): { label: string; props: Record<string, unknown> } {
  if (isInternalTwinMetaNodeId(targetId)) {
    return { label: targetId, props: {} }
  }
  const targetNode = scene.nodes?.find((n) => n.id === targetId)
  const targetCam = !targetNode
    ? scene.cameras?.find((c) => c.id === targetId)
    : undefined
  const sourceProps =
    targetNode?.props ??
    (targetCam
      ? scene.nodes?.find((n) => n.id === `__cam_meta_${targetCam.id}`)?.props
      : undefined) ??
    {}
  const captured: Record<string, unknown> = {}
  for (const key of TWIN_DATA_PROP_KEYS) {
    if (sourceProps[key] !== undefined) {
      captured[key] = structuredClone(sourceProps[key])
    }
  }
  const label =
    targetNode?.name ?? (targetCam ? resolveTwinCameraDisplayLabel(targetCam) : targetId)
  return { label, props: captured }
}

function replaceTwinDataProps(
  existingProps: Record<string, unknown> | undefined,
  copiedProps: Record<string, unknown>,
): Record<string, unknown> {
  const nextProps: Record<string, unknown> = { ...existingProps }
  for (const key of TWIN_DATA_PROP_KEYS) {
    delete nextProps[key]
  }
  for (const key of TWIN_DATA_PROP_KEYS) {
    if (copiedProps[key] !== undefined) {
      nextProps[key] = structuredClone(copiedProps[key])
    }
  }
  return nextProps
}

export function applyTwinDataPropsToScene(
  prev: TwinSceneDocument,
  targetId: string,
  copiedProps: Record<string, unknown>,
): TwinSceneDocument {
  if (isInternalTwinMetaNodeId(targetId)) return prev
  if (isTwinDataTargetLocked(prev, targetId)) return prev
  const targetNode = prev.nodes?.find((n) => n.id === targetId)
  if (targetNode) {
    return {
      ...prev,
      nodes: (prev.nodes ?? []).map((n) =>
        n.id === targetNode.id
          ? { ...n, props: replaceTwinDataProps(n.props, copiedProps) }
          : n,
      ),
    }
  }
  const targetCam = prev.cameras?.find((c) => c.id === targetId)
  if (!targetCam) return prev
  const metaId = `__cam_meta_${targetCam.id}`
  const existingMeta = (prev.nodes ?? []).find((n) => n.id === metaId)
  const nextProps = replaceTwinDataProps(existingMeta?.props, copiedProps)
  if (!existingMeta && Object.keys(nextProps).length === 0) {
    return prev
  }
  const nextMeta: TwinSceneNode = existingMeta
    ? { ...existingMeta, props: nextProps }
    : {
        id: metaId,
        kind: "transformGroup",
        name: metaId,
        visible: false,
        selectable: false,
        props: nextProps,
      }
  return {
    ...prev,
    nodes: existingMeta
      ? (prev.nodes ?? []).map((n) => (n.id === metaId ? nextMeta : n))
      : [...(prev.nodes ?? []), nextMeta],
  }
}

export function SceneEditor({
  project,
  onBack,
  onSave,
  onDraftRevisionSynced,
  onProjectRestored,
  onPublish,
}: SceneEditorProps) {
  const [initialSetup] = useState(() => {
    const initialBoards: EditableBoard[] = project.boards?.length
      ? project.boards.map((item) => ({
          ...item,
          scene: editableScene(item.scene),
          settings: { ...DEFAULT_BOARD_SETTINGS, ...item.scene?.settings },
        }))
      : [
          {
            id: project.id,
            name: "看板 1",
            scene: editableScene(project.scene),
            settings: { ...DEFAULT_BOARD_SETTINGS, ...project.scene?.settings },
          },
        ]
    const home = project.boards?.[0]?.scene ?? project.scene
    const savedFore = home?.foreboard
    const savedBack = home?.backboard
    const foreboard = savedFore
      ? parseStoredLayerBoard(
          { id: `${project.id}-fore`, name: "前景看板", scene: savedFore, settings: savedFore.settings },
          `${project.id}-fore`,
          "前景看板",
        )
      : null
    const backboard = savedBack
      ? parseStoredLayerBoard(
          { id: `${project.id}-back`, name: "背景看板", scene: savedBack, settings: savedBack.settings },
          `${project.id}-back`,
          "背景看板",
        )
      : null

    const initialActiveId =
      project.activeBoardId && initialBoards.some((b) => b.id === project.activeBoardId)
        ? project.activeBoardId
        : initialBoards[0].id
    const initialSettings: ProjectSettings = {
      ...project.settings,
      ...project.projectSettings,
      planTier:
        project.projectSettings?.planTier ??
        project.settings?.planTier ??
        "basic",
      ...(project.deployment &&
      !project.projectSettings?.deployment &&
      !project.settings?.deployment
        ? { deployment: project.deployment }
        : {}),
    }
    const initialDataSources: DataSourceDef[] =
      project.dataSources ?? initialSettings.dataSources ?? []
    const initialDataConditions: DataConditionDef[] =
      project.dataConditions ?? initialSettings.dataConditions ?? []
    const initialInteractions: InteractionRule[] =
      project.interactions ?? initialSettings.interactions ?? []
    const initialStates: EditorStateItem[] =
      project.states?.length
        ? project.states
        : initialSettings.states?.length
          ? initialSettings.states
          : DEFAULT_EDITOR_STATES

    return {
      saved: {
        name: project.name,
        boards: initialBoards,
        foreboard,
        backboard,
        projectSettings: initialSettings,
        dataSources: initialDataSources,
        dataConditions: initialDataConditions,
        interactions: initialInteractions,
        states: initialStates,
      },
      initialActiveId,
      foreboard,
      backboard,
    }
  })

  const [saved, setSaved] = useState(initialSetup.saved)
  const latestServerRevisionRef = useRef<string | null>(project.draftRevision ?? null)
  const metadataSyncChainRef = useRef<Promise<void>>(Promise.resolve())
  useEffect(() => {
    if (project.draftRevision) {
      latestServerRevisionRef.current = project.draftRevision
    }
  }, [project.draftRevision])

  function enqueueMetadataSync(
    task: (expectedRevision: string | undefined) => Promise<{ draftRevision?: string | null } | null>,
    onSuccess?: () => void,
  ) {
    if (!REMOTE_UUID_RE.test(project.id)) return
    metadataSyncChainRef.current = metadataSyncChainRef.current
      .then(async () => {
        const res = await task(latestServerRevisionRef.current ?? undefined)
        if (res?.draftRevision) {
          latestServerRevisionRef.current = res.draftRevision
          onDraftRevisionSynced?.(res.draftRevision)
        }
        onSuccess?.()
      })
      .catch((cause) => {
        const msg = cause instanceof Error ? cause.message : "同步数据条件或状态到服务端失败"
        appendLog("system", "error", msg)
      })
  }
  const [boards, setBoards] = useState<EditableBoard[]>(initialSetup.saved.boards)
  const [foreboard, setForeboard] = useState<EditableBoard | null>(initialSetup.foreboard)
  const [backboard, setBackboard] = useState<EditableBoard | null>(initialSetup.backboard)
  const [activeId, setActiveId] = useState(initialSetup.initialActiveId)
  const [activeRole, setActiveRole] = useState<ActiveRole>("board")
  const [editingTwinId, setEditingTwinId] = useState<string | null>(null)
  const [editingMap2dId, setEditingMap2dId] = useState<string | null>(null)
  const map2dDrillTrackerRef = useRef(createMap2dDrillTracker())
  const [selectedMap2dTarget, setSelectedMap2dTarget] = useState<Map2dSelectedTarget>(null)
  const [liveMap2dCamera, setLiveMap2dCamera] = useState<{
    layerId: string
    center: [number, number]
    zoom: number
  } | null>(null)
  const [activeMap2dPlotTool, setActiveMap2dPlotTool] = useState<WhaleMap2dPlotTool>("select")
  const [activeMap2dMilitaryKind, setActiveMap2dMilitaryKind] =
    useState<WhaleMapMilitaryPlotKind>("attack-arrow")
  const [map2dDraftPoints, setMap2dDraftPoints] = useState<WhaleMap2dDraftPoint[]>([])
  const [map2dImageryDialogTargetId, setMap2dImageryDialogTargetId] = useState<string | null>(null)
  const [projectSettings, setProjectSettings] = useState<ProjectSettings>(
    initialSetup.saved.projectSettings,
  )
  const externalDeployment =
    project.projectSettings?.deployment ?? project.deployment ?? project.settings?.deployment
  const projectSettingsRef = useRef(projectSettings)
  useLayoutEffect(() => {
    projectSettingsRef.current = projectSettings
  }, [projectSettings])
  const prevExternalDeploymentRef = useRef(externalDeployment)
  useEffect(() => {
    if (!externalDeployment || prevExternalDeploymentRef.current === externalDeployment) return
    prevExternalDeploymentRef.current = externalDeployment
    const current = projectSettingsRef.current
    if (current.deployment === externalDeployment) return
    const updated: ProjectSettings = { ...current, deployment: externalDeployment }
    setProjectSettings(updated)
    setSaved((prev) => ({
      ...prev,
      projectSettings:
        prev.projectSettings === current
          ? updated
          : { ...prev.projectSettings, deployment: externalDeployment },
    }))
  }, [externalDeployment])
  const [dataSources, setDataSources] = useState<DataSourceDef[]>(initialSetup.saved.dataSources)
  const needsCredentialsToastShownRef = useRef(false)
  const [dataConditions, setDataConditions] = useState<DataConditionDef[]>(
    initialSetup.saved.dataConditions,
  )
  const [interactions, setInteractions] = useState<InteractionRule[]>(
    initialSetup.saved.interactions,
  )
  const [states, setStates] = useState<EditorStateItem[]>(initialSetup.saved.states)
  const [dataSourceModalState, setDataSourceModalState] = useState<{
    open: boolean
    mode: "add" | "edit"
    sourceId?: string
    initialTab?: "add" | "replace"
  }>({ open: false, mode: "add" })
  const [dataConditionsModalOpen, setDataConditionsModalOpen] = useState(false)
  const [liveSourceCache, setLiveSourceCache] = useState<
    Record<
      string,
      {
        rawPayload: unknown
        tables: ResolvedTable[]
        updatedAt: string
        error?: string | null
        configFingerprint?: string
      }
    >
  >({})
  const [linkageSelections, setLinkageSelections] = useState<ActiveLinkageSelection[]>([])
  const [rowCarouselTick, setRowCarouselTick] = useState(0)
  const [previewActiveBoardId, setPreviewActiveBoardId] = useState<string | null>(null)
  const [previewInitialBoardId, setPreviewInitialBoardId] = useState<string | null>(null)
  const [previewNotice, setPreviewNotice] = useState<string | null>(null)
  const [plottingDiagnostics, setPlottingDiagnostics] = useState<
    Array<{ layerId: string; nodeId: string; code: number; message: string }>
  >([])
  const [twinTweenTick, setTwinTweenTick] = useState(0)
  const twinTweenSessionId = useId()
  useEffect(() => () => disposeTwinBindingTweenSession(twinTweenSessionId), [twinTweenSessionId])
  // Hoisted refs/state referenced by earlier `function` handlers so React Compiler preserves ref/setter identity.
  const engineHostRef = useRef<TwinCanvasHost | null>(null)
  const [engineHost, setEngineHost] = useState<TwinCanvasHost | null>(null)
  const [engineReady, setEngineReady] = useState(false)
  const editLuaWorkerRef = useRef<LuaScriptWorkerHost | null>(null)
  const editLuaBridgeRef = useRef<LuaExtensionBridge | null>(null)
  const editLuaReplWorkerRef = useRef<LuaScriptWorkerHost | null>(null)
  const editLuaReplBridgeRef = useRef<LuaExtensionBridge | null>(null)
  const [editLuaReloadRequestTick, setEditLuaReloadRequestTick] = useState(0)
  const pendingImmediateReloadRef = useRef(false)
  const editLuaBoundSigsRef = useRef<Map<string, string>>(new Map())
  const editLuaDataSigsRef = useRef<Map<string, string>>(new Map())
  const [editEchartsOverlayLayerIds, setEditEchartsOverlayLayerIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const editEchartsByScriptRef = useRef<Map<string, Set<string>>>(new Map())
  const disposedEchartsScriptsRef = useRef<Set<string>>(new Set())
  const effectiveProjectParamsRef = useRef<NonNullable<ProjectSettings["params"]>>([])
  const lastChartElementKeyRef = useRef<Map<string, string>>(new Map())
  const recentChartLayerClickRef = useRef<Set<string>>(new Set())
  const resolvedSceneRef = useRef<EditableScene>({ view: "board", cuboids: [] })
  const makeChartInteractionCallbacksRef = useRef<(() => ReturnType<typeof makeChartInteractionCallbacks>) | null>(null)
  const editLuaBundleRef = useRef<{
    sources: ReturnType<typeof collectLua54ExtensionScriptsFromScene>["sources"]
    scriptMeta: Record<string, LuaExtensionScriptMeta>
  }>({ sources: [], scriptMeta: {} })
  const [previewParamOverrides, setPreviewParamOverrides] = useState<Record<string, string>>({})
  const [previewPayloadOverrides, setPreviewPayloadOverrides] = useState<Record<string, unknown>>({})
  const [previewLayerPatches, setPreviewLayerPatches] = useState<
    Record<string, Partial<Omit<EditableLayer, "id">>>
  >({})
  const [previewLayerStateOverrides, setPreviewLayerStateOverrides] = useState<Record<string, string>>({})

  const active = boards.find((item) => item.id === activeId) ?? boards[0]
  const resolvedRole: ActiveRole =
    activeRole === "fore" && foreboard
      ? "fore"
      : activeRole === "back" && backboard
        ? "back"
        : "board"
  const editingBoard =
    resolvedRole === "fore" && foreboard
      ? foreboard
      : resolvedRole === "back" && backboard
        ? backboard
        : active
  const boardScene = editingBoard.scene
  const editingTwinLayer = editingTwinId
    ? boardScene.cuboids.find((layer) => layer.id === editingTwinId && isWhaleTwinLayer(layer)) ?? null
    : null
  const isTwinEditMode = Boolean(editingTwinLayer)
  const editingMap2dLayer = editingMap2dId
    ? boardScene.cuboids.find(
        (layer) =>
          layer.id === editingMap2dId &&
          layer.category === "map" &&
          isWhaleMap2dTilePreset(layer.presetId),
      ) ?? null
    : null
  const activeEditingMap2dId = editingMap2dLayer?.id ?? null
  const scene: EditableScene = useMemo(
    () => (editingTwinLayer ? resolveLayerTwinScene(editingTwinLayer) : boardScene),
    [editingTwinLayer, boardScene],
  )
  const boardSettings = editingBoard.settings ?? DEFAULT_BOARD_SETTINGS

  const [name, setName] = useState(initialSetup.saved.name)
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    scene.cuboids[0]?.id ? [scene.cuboids[0].id] : []
  )
  const [componentDrawerOpen, setComponentDrawerOpen] = useState(false)
  const [selectedTwinTarget, setSelectedTwinTarget] = useState<TwinSelectedTarget>(null)
  const [scopedMaterialPaint, setScopedMaterialPaint] = useState<
    (MaterialPaintState & { scopeKey: string }) | null
  >(null)
  const lastSelectedMeshNodeIdRef = useRef<string | null>(null)
  const materialPaintScopeKey = `${active.id}:${editingTwinId ?? ""}`
  const activeMaterialPaint: MaterialPaintState | null = useMemo(() => {
    if (!isTwinEditMode || !scopedMaterialPaint) return null
    if (scopedMaterialPaint.scopeKey !== materialPaintScopeKey) return null
    if (!(scene.materials ?? []).some((m) => m.id === scopedMaterialPaint.materialId)) {
      return null
    }
    return {
      materialId: scopedMaterialPaint.materialId,
      materialName: scopedMaterialPaint.materialName,
      swatch: scopedMaterialPaint.swatch,
    }
  }, [isTwinEditMode, materialPaintScopeKey, scene.materials, scopedMaterialPaint])
  const setActiveMaterialPaint = useCallback(
    (next: MaterialPaintState | null) => {
      setScopedMaterialPaint(next ? { ...next, scopeKey: materialPaintScopeKey } : null)
    },
    [materialPaintScopeKey],
  )
  const [surfaceAuthoring, setSurfaceAuthoring] = useState<SurfaceAuthoringState | null>(null)
  const stationScopeKey = `${editingTwinId ?? ""}:${editingBoard.id}`
  const [stationToolEntry, setStationToolEntry] = useState<{
    scope: string
    tool: Exclude<StationTool, "pipe"> | null
  }>({ scope: stationScopeKey, tool: null })
  const [stationPipeDraftEntry, setStationPipeDraftEntry] = useState<{
    scope: string
    draft: PipeDraft | null
  }>({ scope: stationScopeKey, draft: null })
  const stationTool = stationToolEntry.scope === stationScopeKey ? stationToolEntry.tool : null
  const stationPipeDraft =
    stationPipeDraftEntry.scope === stationScopeKey ? stationPipeDraftEntry.draft : null
  const setStationTool = useCallback(
    (next: Exclude<StationTool, "pipe"> | null) => {
      setStationToolEntry({ scope: stationScopeKey, tool: next })
    },
    [stationScopeKey],
  )
  const setStationPipeDraft = useCallback(
    (
      next:
        | PipeDraft
        | null
        | ((prev: PipeDraft | null) => PipeDraft | null),
    ) => {
      setStationPipeDraftEntry((prev) => {
        const current = prev.scope === stationScopeKey ? prev.draft : null
        const resolved = typeof next === "function" ? next(current) : next
        return { scope: stationScopeKey, draft: resolved }
      })
    },
    [stationScopeKey],
  )
  const [plottingAuthoring, setPlottingAuthoring] = useState<PlottingAuthoringState | null>(null)
  const [pathAuthoring, setPathAuthoring] = useState<PathAuthoringState | null>(null)
  const [particleAuthoring, setParticleAuthoring] = useState<ParticleAuthoringState | null>(null)
  const [terrainCreateModal, setTerrainCreateModal] = useState<{
    open: boolean
    preset: Twin3DPreset | null
    pendingCenter?: Vector
    width: string
    height: string
    subdivisions: string
  }>({
    open: false,
    preset: null,
    pendingCenter: undefined,
    width: String(TERRAIN_CREATE_DEFAULTS.width),
    height: String(TERRAIN_CREATE_DEFAULTS.height),
    subdivisions: String(TERRAIN_CREATE_DEFAULTS.subdivisions),
  })
  const [gisImportModal, setGisImportModal] = useState<{
    open: boolean
    kind: GisImportKind
  }>({
    open: false,
    kind: "imagery",
  })
  const activeTwinBrushTarget = useMemo(
    () => resolveActiveTwinBrushTarget(scene, isTwinEditMode, selectedTwinTarget, selectedIds),
    [isTwinEditMode, scene, selectedIds, selectedTwinTarget],
  )
  const activeTerrainEditTarget = useMemo(() => {
    if (!isTwinEditMode) return null
    const targetId =
      selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
        ? selectedTwinTarget.id
        : selectedIds[0]
    if (!targetId) return null
    const matchedNode = (scene.nodes ?? []).find(
      (n) => n.id === targetId || n.props?.sourceLayerId === targetId,
    )
    const matchedCuboid = scene.cuboids.find(
      (c) =>
        c.id === targetId ||
        (typeof matchedNode?.props?.sourceLayerId === "string" &&
          c.id === matchedNode.props.sourceLayerId),
    )
    const kind = matchedNode?.kind ?? matchedCuboid?.nodeKind
    const props = matchedNode?.props ?? matchedCuboid?.nodeExt
    if ((kind !== "gisTerrain" && kind !== "terrain") || !props?.terrainEditActive) {
      return null
    }
    const rawZones = Array.isArray(props?.flattenZones ?? props?.["flatten-zones"])
      ? ((props?.flattenZones ?? props?.["flatten-zones"]) as Array<Record<string, unknown>>)
      : []
    const hasOpenDraft =
      rawZones.length === 0 ||
      rawZones.some((z) => Array.isArray(z?.polygon) && z.polygon.length < 3)
    if (!hasOpenDraft) return null
    return {
      nodeId: matchedNode?.id,
      layerId: matchedCuboid?.id,
    }
  }, [isTwinEditMode, scene.cuboids, scene.nodes, selectedIds, selectedTwinTarget])

  useEffect(() => {
    if (!isTwinEditMode) {
      lastSelectedMeshNodeIdRef.current = null
      return
    }
    const candidateId =
      selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
        ? selectedTwinTarget.id
        : undefined
    if (!candidateId) return
    const matchedNode = (scene.nodes ?? []).find(
      (n) => n.id === candidateId || n.props?.sourceLayerId === candidateId,
    )
    if (matchedNode && isMaterialAssignableNode(matchedNode, scene.materials)) {
      lastSelectedMeshNodeIdRef.current = matchedNode.id
    } else if (!matchedNode && scene.cuboids.some((c) => c.id === candidateId)) {
      lastSelectedMeshNodeIdRef.current = candidateId
    }
  }, [isTwinEditMode, scene.cuboids, scene.materials, scene.nodes, selectedTwinTarget])

  const selection = selectedIds[0]
  const setSelection = useCallback((idOrIds: string | string[] | undefined) => {
    if (Array.isArray(idOrIds)) {
      setSelectedIds(idOrIds)
      return
    }
    setSelectedIds(idOrIds ? [idOrIds] : [])
  }, [setSelectedIds])
  const [liveTransform, setLiveTransform] = useState<{
    id: string
    center: Vector
    size: Vector
    rotation?: number
    rotationEuler?: Vector
  } | null>(null)
  const [engineTelemetry, setEngineTelemetry] = useState<EngineTelemetry | null>(null)
  const [debugHudOpen, setDebugHudOpen] = useState(false)
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("style")
  const [stateMode, setStateMode] = useState<EditorStateMode>("default")
  const [focusSection, setFocusSection] = useState<"background" | null>(null)
  const [focusSectionKey, setFocusSectionKey] = useState(0)
  const [zoom, setZoom] = useState<EditorZoom>("fit")
  const [fitPercent, setFitPercent] = useState(100)
  const [grid, setGrid] = useState<boolean | null>(null)
  const [rulers, setRulers] = useState(true)
  const guidesVisible = boardSettings.guidesVisible ?? true
  const guidesLocked = boardSettings.guidesLocked ?? false
  const customGuides: GuideLines = boardSettings.customGuides ?? EMPTY_GUIDE_LINES
  const hasCustomGuides = customGuides.vertical.length > 0 || customGuides.horizontal.length > 0
  const [preview, setPreview] = useState(false)
  const [previewInteraction, setPreviewInteraction] = useState<{ layerId: string; rule: InteractionRule }>()

  const effectiveProjectParams = useMemo(() => {
    const base = hydrateParamsFromSearch(
      projectSettings.params ?? [],
      typeof window !== "undefined" ? window.location.search : "",
    )
    if (!preview) return base
    const entries = Object.entries(previewParamOverrides)
    if (entries.length === 0) return base
    const next = [...base]
    for (const [key, value] of entries) {
      const idx = next.findIndex((p) => p.key === key)
      if (idx >= 0) next[idx] = { ...next[idx]!, value }
      else next.push({ key, value, type: "string" })
    }
    return next
  }, [preview, projectSettings.params, previewParamOverrides])
  const [pending, setPending] = useState<"save" | "publish" | null>(null)
  const [error, setError] = useState("")
  const [infoToast, setInfoToast] = useState("")
  const [showDiscard, setShowDiscard] = useState(false)
  const [deleteConfirmIds, setDeleteConfirmIds] = useState<string[] | null>(null)
  const [skipDeleteConfirm, setSkipDeleteConfirm] = useState<boolean>(() => readSkipDeleteConfirm())
  const [skipDeleteConfirmDraft, setSkipDeleteConfirmDraft] = useState(false)
  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [twinSubTab, setTwinSubTab] = useState<"scene" | "material" | "helper">("scene")
  const [renameOpen, setRenameOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [saveAsOpen, setSaveAsOpen] = useState(false)
  const [assetRefreshKey, setAssetRefreshKey] = useState(0)
  const [pendingTwinAsset, setPendingTwinAsset] = useState<{
    bundle: TwinAssetBundle
    name: string
    center?: Vector
  } | null>(null)
  const assetContext = useMemo(() => ({
    scene, slotId: editingTwinLayer?.id,
    hostLayers: editingTwinLayer ? boardScene.cuboids : [],
    sources: dataSources, conditions: dataConditions,
  }), [scene, editingTwinLayer, boardScene.cuboids, dataSources, dataConditions])
  const [pendingMap3dOriginPrompt, setPendingMap3dOriginPrompt] =
    useState<Map3dOriginPromptState | null>(null)
  const map3dOriginDecisionHandledRef = useRef(false)
  const [replaceMap3dTargetNodeId, setReplaceMap3dTargetNodeId] = useState<string | null>(null)
  const [map3dGeoJsonDialogOpen, setMap3dGeoJsonDialogOpen] = useState(false)
  const [modelImportDialogOpen, setModelImportDialogOpen] = useState(false)
  const [aiModelGenerateDialogOpen, setAiModelGenerateDialogOpen] = useState(false)
  const [customAiPresets, setCustomAiPresets] = useState<Twin3DPreset[]>([])
  const [replaceModelTargetNodeId, setReplaceModelTargetNodeId] = useState<string | null>(null)
  const [modelTransformGizmo, setModelTransformGizmo] =
    useState<ModelTransformGizmoMode>("translate")
  const [modelViewportTool, setModelViewportTool] = useState<ModelViewportToolMode>("none")
  const [activeModelPathId, setActiveModelPathId] = useState<string | null>(null)
  const modelPathPreDraftRef = useRef<{
    pathId: string
    parentId: string
    sceneSnapshot: EditableScene
  } | null>(null)
  const pathAnimPreDraftRef = useRef<{
    pathId: string
    isNewDraft: boolean
    parentTarget: TwinSelectedTarget
    sceneSnapshot: EditableScene
    label: string
  } | null>(null)
  const [libraryPlacementOptions, setLibraryPlacementOptions] =
    useState<LibraryPlacementOptions>(DEFAULT_LIBRARY_PLACEMENT_OPTIONS)
  const [draggingPresetPreview, setDraggingPresetPreview] = useState<{
    id: string
    name: string
    defaultSize3D: Vector
    subCategory?: string
  } | null>(null)
  const [pendingImportFiles, setPendingImportFiles] = useState<File[] | null>(null)

  const [past, setPast] = useState<HistorySnapshot[]>([])
  const [future, setFuture] = useState<HistorySnapshot[]>([])
  const [currentHistoryMeta, setCurrentHistoryMeta] = useState<HistoryMeta>(() => ({
    id: newObjectId(),
    label: "初始状态",
    time: nowTimeLabel(),
  }))
  const [clipboard, setClipboard] = useState<EditorClipboardPayload | null>(() =>
    readPersistedClipboard(),
  )
  const [copiedStyle, setCopiedStyle] = useState<{
    color: Vector
    opacity?: number
    borderColor?: string | null
    borderWidth?: number
    borderRadius?: number
    borderStyle?: EditableLayer["borderStyle"]
    fontSize?: number
    panelBackground?: string | null
    panelBackgroundImage?: string
    panelBackgroundFillMode?: EditableLayer["panelBackgroundFillMode"]
    panelBackgroundBlur?: number
    panelBackgroundNinePatch?: boolean
    panelBackgroundNinePatchInsets?: [number, number, number, number]
    rotateX?: number
    rotateY?: number
    mediaKind?: MediaKind
    mediaStyle?: Partial<MediaState>
    controlStyle?: { boxStyle?: unknown; selectStyle?: unknown }
    kitOptions?: Record<string, unknown>
    widgetConfig?: Partial<NonNullable<EditableLayer["widgetConfig"]>>
    chartOptions?: Record<string, unknown>
    copiedAt?: number
  } | null>(null)
  const [copiedLayerInteractions, setCopiedLayerInteractions] = useState<InteractionRule[] | null>(null)
  const lastCopyKindRef = useRef<
    "layer" | "layerStyle" | "layerInteraction" | "boardStyle" | "boardInteraction"
  >("layer")
  const lastLocalCopyAtRef = useRef<number>(0)

  useEffect(() => {
    let active = true
    const hydrateClipboard = () => {
      const persisted = readPersistedClipboard()
      if (persisted) setClipboard(persisted)
      if (
        !persisted ||
        (persisted.hasDataFieldOrConditionRefs &&
          (!persisted.referencedDataSources || persisted.referencedDataSources.length === 0))
      ) {
        void readClipboardFromIndexedDb().then((idbPayload) => {
          if (!active || !idbPayload) return
          setClipboard((prev) => {
            if (!prev) return idbPayload
            const prevAt = prev.copiedAt ?? 0
            const idbAt = idbPayload.copiedAt ?? 0
            if (idbAt > prevAt) return idbPayload
            if (
              idbAt === prevAt &&
              (idbPayload.referencedDataSources?.length ?? 0) > (prev.referencedDataSources?.length ?? 0)
            ) {
              return idbPayload
            }
            return prev
          })
        })
      }
    }
    hydrateClipboard()
    const syncPersistedClipboard = (event: StorageEvent) => {
      if (event.key !== CLIPBOARD_STORAGE_KEY && event.key !== null) return
      hydrateClipboard()
    }
    window.addEventListener("storage", syncPersistedClipboard)
    return () => {
      active = false
      window.removeEventListener("storage", syncPersistedClipboard)
    }
  }, [])
  const [pendingCrossProjectPaste, setPendingCrossProjectPaste] = useState<{
    pastedLayers: EditableLayer[]
    payload: EditorClipboardPayload
  } | null>(null)
  const [copiedBoardStyle, setCopiedBoardStyle] = useState<CopiedBoardStylePayload | null>(null)
  const [copiedBoardInteractions, setCopiedBoardInteractions] = useState<InteractionRule[] | null>(null)
  const [copiedTwinData, setCopiedTwinData] = useState<{
    label: string
    props: Record<string, unknown>
  } | null>(null)
  const [leftWidth, setLeftWidth] = useState(LEFT_WIDTH_DEFAULT)
  const [rightWidth, setRightWidth] = useState(RIGHT_WIDTH_DEFAULT)
  const [activeResizer, setActiveResizer] = useState<"left" | "right" | null>(null)
  const [debugLogs, setDebugLogs] = useState<DebugLogEntry[]>(() => [
    createLogEntry("system", "info", `已加载项目「${project.name}」`),
  ])

  const allowLeave = useRef(false)
  const saveInFlight = useRef(false)
  const activeSavePromise = useRef<Promise<boolean> | null>(null)
  const uploadedAssets = useRef(new Map<string, string>())
  const resizerDrag = useRef<ResizerDrag | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const modelFileInputRef = useRef<HTMLInputElement | null>(null)
  const map3dGeoJsonInputRef = useRef<HTMLInputElement | null>(null)
  const pendingDragRef = useRef<{
    presetId: string
    theme: ComponentPresetTheme
    assetTemplate?: AssetTemplate
  } | null>(null)
  const lastUiPresetAddRef = useRef<{ id: string; atMs: number } | null>(null)
  const autoSaveRef = useRef<() => Promise<boolean>>(() => Promise.resolve(false))

  const dirty =
    boards !== saved.boards ||
    foreboard !== saved.foreboard ||
    backboard !== saved.backboard ||
    name !== saved.name ||
    projectSettings !== saved.projectSettings ||
    dataSources !== saved.dataSources ||
    dataConditions !== saved.dataConditions ||
    interactions !== saved.interactions ||
    states !== saved.states
  const hasTemporaryAssets = useMemo(() => hasTemporaryProjectAssets(project), [project])
  const needsSave = dirty || hasTemporaryAssets || project.scene === null
  const board = scene.view === "board"
  const objectLabel = board ? "矩形" : "方块"
  const showGrid = grid ?? !board
  const selectedIndex = scene.cuboids.findIndex((cuboid) => cuboid.id === selection)
  const selected = selectedIndex >= 0 ? scene.cuboids[selectedIndex] : undefined
  const selectedLayers = useMemo(
    () => scene.cuboids.filter((layer) => selectedIds.includes(layer.id)),
    [scene.cuboids, selectedIds],
  )
  const boardEffectiveStates = useMemo(
    () => board ? resolveLayerEffectiveStates(scene.cuboids) : null,
    [board, scene.cuboids],
  )
  const allSelectedLocked =
    selectedLayers.length > 0 && selectedLayers.every((layer) => Boolean(boardEffectiveStates?.get(layer.id)?.locked ?? layer.locked))
  const unlockedSelectedLayers = useMemo(
    () => selectedLayers.filter((layer) => !(boardEffectiveStates?.get(layer.id)?.locked ?? layer.locked)),
    [selectedLayers, boardEffectiveStates],
  )
  const canGroup = unlockedSelectedLayers.length >= 2
  const canUngroup = unlockedSelectedLayers.some((layer) => Boolean(layer.groupId) || isBoardGroupPanel(layer))
  const invalidName = !name.trim()
  const atCapacity = scene.cuboids.length >= MAX_CUBOIDS
  const activeLibraryManagerNode = useMemo(
    () =>
      selectedTwinTarget?.kind === "node"
        ? (scene.nodes ?? []).find(
            (n) => n.id === selectedTwinTarget.id && isLibraryModelManagerNode(n),
          )
        : undefined,
    [scene.nodes, selectedTwinTarget],
  )

  const timeline: HistorySnapshot[] = [
    ...past,
    {
      ...currentHistoryMeta,
      boards,
      activeId,
      selection: selectedIds.length > 1 ? selectedIds : selection,
      foreboard,
      backboard,
      activeRole: resolvedRole,
      interactions,
    },
    ...future.slice().reverse(),
  ]
  const historyEntries: ToolbarHistoryEntry[] = timeline.map((entry, index) => ({
    id: entry.id,
    label: entry.label,
    time: entry.time,
    current: index === past.length,
  }))

  const appendLog = useCallback(
    (channel: DebugLogEntry["channel"], level: DebugLogEntry["level"], message: string) => {
      const entry = createLogEntry(channel, level, message)
      setDebugLogs((current) => [...current.slice(-(MAX_LOGS - 1)), entry])
      if (channel === "dev" && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("dt:lua-dev-log", { detail: entry }))
      }
    },
    [setDebugLogs],
  )

  const showToast = useCallback((message: string) => {
    setInfoToast(message)
  }, [setInfoToast])

  const invalidPipe = isTwinEditMode ? scene.nodes?.find(n => n.props?.stationPipeIssue) : undefined
  const pipeNotice = invalidPipe ? invalidPipe.name + "保留了上次的路径。" + invalidPipe.props?.stationPipeIssue : ""
  useEffect(() => {
    if (!pipeNotice) return
    const timer = window.setTimeout(() => showToast(pipeNotice), 250)
    return () => window.clearTimeout(timer)
  }, [pipeNotice, showToast])

  const evictStaleLiveCacheForSources = useCallback((nextSources: readonly DataSourceDef[]) => {
    const nextFpById = new Map<string, string>()
    const nextSourceById = new Map<string, DataSourceDef>()
    const validIds = new Set<string>()
    const validNames = new Set<string>()
    for (const ds of nextSources) {
      nextFpById.set(ds.id, computeDataSourceConfigFingerprint(ds))
      nextSourceById.set(ds.id, ds)
      validIds.add(ds.id)
      validNames.add(ds.name)
    }
    setLiveSourceCache((prev) => {
      let changed = false
      const next: typeof prev = {}
      for (const [id, entry] of Object.entries(prev)) {
        const fp = nextFpById.get(id)
        const nextDs = nextSourceById.get(id)
        const entryTime = Date.parse(entry.updatedAt)
        const dsFetchedTime =
          typeof nextDs?.config?.lastFetchedAt === "string"
            ? Date.parse(nextDs.config.lastFetchedAt)
            : Number.NaN
        const dsImportedTime =
          typeof nextDs?.lastImportedAt === "string"
            ? Date.parse(nextDs.lastImportedAt)
            : Number.NaN
        const isNewerCommit =
          Number.isFinite(entryTime) &&
          ((Number.isFinite(dsFetchedTime) && dsFetchedTime > entryTime) ||
            (Number.isFinite(dsImportedTime) && dsImportedTime > entryTime))
        if (
          fp === undefined ||
          (entry.configFingerprint !== undefined && entry.configFingerprint !== fp) ||
          isNewerCommit
        ) {
          changed = true
          continue
        }
        next[id] = entry
      }
      return changed ? next : prev
    })
    setPreviewPayloadOverrides((prev) => {
      if (Object.keys(prev).length === 0) return prev
      let changed = false
      const next: typeof prev = {}
      for (const [key, val] of Object.entries(prev)) {
        if (validIds.has(key) || validNames.has(key)) {
          next[key] = val
        } else {
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [setLiveSourceCache, setPreviewPayloadOverrides])

  const applyDataSourcesChange = useCallback(
    (nextSources: DataSourceDef[]) => {
      setDataSources(nextSources)
      evictStaleLiveCacheForSources(nextSources)
    },
    [evictStaleLiveCacheForSources, setDataSources],
  )

  // M4 数据源与数据条件弹窗同步事件钩子
  useEffect(() => {
    function handleDataSourcesUpdated(event: Event) {
      const detail = (event as CustomEvent<DataSourceDef[] | { sources?: DataSourceDef[] } | undefined>).detail
      if (Array.isArray(detail)) {
        applyDataSourcesChange(detail)
      } else if (detail && Array.isArray(detail.sources)) {
        applyDataSourcesChange(detail.sources)
      }
    }
    function handleDataConditionsUpdated(event: Event) {
      const detail = (event as CustomEvent<DataConditionDef[] | { conditions?: DataConditionDef[] } | undefined>).detail
      if (Array.isArray(detail)) {
        setDataConditions(detail)
      } else if (detail && Array.isArray(detail.conditions)) {
        setDataConditions(detail.conditions)
      }
    }
    function handleInteractionsUpdated(event: Event) {
      const detail = (event as CustomEvent<InteractionRule[] | { targetId?: string; interactions?: InteractionRule[] } | undefined>).detail
      if (Array.isArray(detail)) {
        setInteractions(detail)
      } else if (detail && Array.isArray(detail.interactions) && (!detail.targetId || detail.targetId === editingBoard.id)) {
        setInteractions(detail.interactions)
      }
    }
    function handleOpenDataSourceModal(event: Event) {
      event.preventDefault()
      const detail = (
        event as CustomEvent<
          { mode?: "add" | "edit"; sourceId?: string; initialTab?: "add" | "replace" } | undefined
        >
      ).detail
      setDataSourceModalState({
        open: true,
        mode: detail?.mode === "edit" ? "edit" : "add",
        sourceId: detail?.sourceId,
        initialTab: detail?.initialTab,
      })
    }
    function handleOpenDataConditionsModal(event: Event) {
      event.preventDefault()
      setDataConditionsModalOpen(true)
    }
    function handleEditorToast(event: Event) {
      const msg = (event as CustomEvent<{ message?: string }>).detail?.message
      if (typeof msg === "string" && msg.trim()) {
        showToast(msg)
      }
    }
    window.addEventListener("dt:data-sources-updated", handleDataSourcesUpdated)
    window.addEventListener("dt:data-conditions-updated", handleDataConditionsUpdated)
    window.addEventListener("dt:interactions-updated", handleInteractionsUpdated)
    window.addEventListener("dt:open-data-source-modal", handleOpenDataSourceModal)
    window.addEventListener("dt:open-data-conditions-modal", handleOpenDataConditionsModal)
    window.addEventListener("dt:editor-toast", handleEditorToast)
    return () => {
      window.removeEventListener("dt:data-sources-updated", handleDataSourcesUpdated)
      window.removeEventListener("dt:data-conditions-updated", handleDataConditionsUpdated)
      window.removeEventListener("dt:interactions-updated", handleInteractionsUpdated)
      window.removeEventListener("dt:open-data-source-modal", handleOpenDataSourceModal)
      window.removeEventListener("dt:open-data-conditions-modal", handleOpenDataConditionsModal)
      window.removeEventListener("dt:editor-toast", handleEditorToast)
    }
  }, [editingBoard.id, applyDataSourcesChange, showToast])

  const sourceFingerprintsById = useMemo(() => {
    const map = new Map<string, string>()
    for (const ds of dataSources) {
      map.set(ds.id, computeDataSourceConfigFingerprint(ds))
    }
    return map
  }, [dataSources])

  // M4 数据引擎刷新调度与实时数据拉取
  useEffect(() => {
    const requestConcurrency = normalizeRequestConcurrency(
      projectSettings.otherSettings?.requestConcurrency ??
        projectSettings.requestConcurrency ??
        0,
    )
    const manager = new DataRefreshManager(
      (res) => {
        setLiveSourceCache((prev) => {
          const prunedPrev: typeof prev = {}
          for (const [id, entry] of Object.entries(prev)) {
            const entryFp = sourceFingerprintsById.get(id)
            if (entryFp !== undefined && (!entry.configFingerprint || entry.configFingerprint === entryFp)) {
              prunedPrev[id] = entry
            }
          }
          const sourceDef = dataSources.find((s) => s.id === res.sourceId)
          const fp = sourceDef ? sourceFingerprintsById.get(sourceDef.id) : undefined
          const prevEntry = prunedPrev[res.sourceId]
          const conn = String(sourceDef?.connectorType ?? sourceDef?.type ?? "").toLowerCase()
          const isStream =
            conn === "webhook" || conn === "websocket" || conn === "postmessage"
          if (isStream && prevEntry) {
            if (res.error) {
              return {
                ...prunedPrev,
                [res.sourceId]: {
                  rawPayload: prevEntry.rawPayload,
                  tables: prevEntry.tables,
                  updatedAt: res.updatedAt,
                  error: res.error,
                  configFingerprint: fp,
                },
              }
            }
            if (
              isEmptyWebhookPollPayload(res.rawPayload) &&
              prevEntry.tables.some((t) => t.rows.length > 0)
            ) {
              return {
                ...prunedPrev,
                [res.sourceId]: {
                  rawPayload: prevEntry.rawPayload,
                  tables: prevEntry.tables,
                  updatedAt: res.updatedAt,
                  error: null,
                  configFingerprint: fp,
                },
              }
            }
            return {
              ...prunedPrev,
              [res.sourceId]: {
                rawPayload: res.rawPayload,
                tables: mergeStreamLiveTables(prevEntry.tables, res.tables, sourceDef?.tables),
                updatedAt: res.updatedAt,
                error: null,
                configFingerprint: fp,
              },
            }
          }
          return {
            ...prunedPrev,
            [res.sourceId]: {
              rawPayload: res.rawPayload,
              tables: res.tables,
              updatedAt: res.updatedAt,
              error: res.error ?? null,
              configFingerprint: fp,
            },
          }
        })
      },
      {
        concurrencyLimit: requestConcurrency,
        playbackOnly: true,
        isPlayback: preview,
      },
    )
    manager.syncSources(dataSources, {
      projectParams: effectiveProjectParams,
      autoRefresh: true,
      playbackOnly: true,
      isPlayback: preview,
      requestConcurrency,
      runInitial: dataSources.length > 0,
    })
    const onRefresh = () => {
      void manager.refreshAll()
    }
    window.addEventListener("dt:refresh-data", onRefresh)
    return () => {
      window.removeEventListener("dt:refresh-data", onRefresh)
      manager.dispose()
    }
  }, [
    dataSources,
    sourceFingerprintsById,
    preview,
    effectiveProjectParams,
    projectSettings.otherSettings?.requestConcurrency,
    projectSettings.requestConcurrency,
  ])

  const autoSavePref = useMemo(
    () => readAutoSavePreference(projectSettings.otherSettings),
    [projectSettings.otherSettings],
  )
  const canAutoSaveRef = useRef(false)
  useEffect(() => {
    canAutoSaveRef.current = dirty && !invalidName
  }, [dirty, invalidName])

  // 1:1 对齐山海鲸：默认关闭自动保存（autoSaveProject = false），开启时按设定的分钟周期静默保存。
  useEffect(() => {
    if (!autoSavePref.enabled) return
    const intervalMs = autoSavePref.intervalMin * 60_000
    const timer = window.setInterval(() => {
      if (canAutoSaveRef.current) {
        void autoSaveRef.current()
      }
    }, intervalMs)
    return () => window.clearInterval(timer)
  }, [autoSavePref.enabled, autoSavePref.intervalMin])

  useEffect(() => {
    if (!dirty) return
    function guard(event: BeforeUnloadEvent) {
      if (allowLeave.current) return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener("beforeunload", guard)
    return () => window.removeEventListener("beforeunload", guard)
  }, [dirty])

  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => setError(""), 3000)
    return () => window.clearTimeout(timer)
  }, [error])

  useEffect(() => {
    if (!infoToast) return
    const timer = window.setTimeout(() => setInfoToast(""), 3000)
    return () => window.clearTimeout(timer)
  }, [infoToast])

  // Auto-upgrade any previously saved legacy Voronoi/thumbnail 3D maps in place to real GeoJSON + 4K/DEM
  // both in top-level 3D edit mode (`scene`) and inside embedded WhaleTwin layers on 2D boards (`c.twinScene`).
  const previewSceneTransientRef = useRef<
    (updater: (currentScene: EditableScene) => EditableScene) => void
  >(() => {})
  const replaceSceneRef = useRef<
    (
      updater: (currentScene: EditableScene) => EditableScene,
      label?: string,
      nextSelection?: string | string[],
    ) => void
  >(() => {})
  useLayoutEffect(() => {
    previewSceneTransientRef.current = previewSceneTransient
    replaceSceneRef.current = replaceScene
  })
  useEffect(() => {
    if (preview) return
    function handleEditorTwin3dFx(evt: Event) {
      const detail = (
        evt as CustomEvent<
          | {
              action?: string
              slotId?: string
              nodeId?: string
              payload?: string
              event?: { layerId?: string }
            }
          | undefined
        >
      ).detail
      if (!detail?.action || !isTwin3dFxAction(detail.action)) return
      const action: Twin3dFxAction = detail.action
      const target = detail.slotId
        ? `${detail.slotId}::${detail.nodeId || "__all__"}`
        : detail.nodeId || ""
      replaceSceneRef.current((current) => {
        const res = applyTwin3dFxActionToBoardScene(
          current,
          action,
          {
            target,
            ...(detail.payload !== undefined ? { actionPayload: detail.payload } : {}),
          },
          detail.event?.layerId ?? "",
        )
        return res.changed ? res.scene : current
      }, `执行三维动作 ${action}`)
    }
    window.addEventListener("dt:twin-3d-fx", handleEditorTwin3dFx)
    return () => window.removeEventListener("dt:twin-3d-fx", handleEditorTwin3dFx)
  }, [preview])
  const legacyMap3dTargetsKey = useMemo(() => {
    const entries: string[] = []
    for (const t of findLegacyMap3dUpgradeTargets(scene)) {
      entries.push(`top:${t.rootId}:${t.adcode}`)
    }
    for (const c of scene.cuboids) {
      if (!c.twinScene) continue
      for (const t of findLegacyMap3dUpgradeTargets(c.twinScene as unknown as EditableScene)) {
        entries.push(`layer:${c.id}:${t.rootId}:${t.adcode}`)
      }
    }
    return entries.join(",")
  }, [scene])
  useEffect(() => {
    if (!legacyMap3dTargetsKey) return
    const uniqueAdcodes = Array.from(
      new Set(
        legacyMap3dTargetsKey
          .split(",")
          .map((item) => {
            const parts = item.split(":")
            return Number(parts[parts.length - 1])
          })
          .filter((code) => Number.isFinite(code) && code > 0),
      ),
    )
    if (uniqueAdcodes.length === 0) return
    let cancelled = false
    void Promise.all(
      uniqueAdcodes.map(async (code) => [code, await loadMap3dGeoPack(code)] as const),
    ).then((entries) => {
      if (cancelled) return
      const geoPacks = new Map<number, Map3dGeoPack>()
      for (const [code, pack] of entries) {
        if (pack) geoPacks.set(code, pack)
      }
      if (geoPacks.size === 0) return
      const idSeed = newObjectId()
      let seq = 0
      previewSceneTransientRef.current((current) => {
        const topRes = upgradeLegacyMap3dInScene({
          scene: current,
          geoPacks,
          makeId: () => `${idSeed}-upg-${++seq}`,
        })
        let anyEmbeddedUpgraded = false
        const nextCuboids = topRes.scene.cuboids.map((cuboid) => {
          if (!cuboid.twinScene) return cuboid
          const embeddedRes = upgradeLegacyMap3dInScene({
            scene: cuboid.twinScene as unknown as EditableScene,
            geoPacks,
            makeId: () => `${idSeed}-upg-${++seq}`,
          })
          if (embeddedRes.upgradedCount === 0) return cuboid
          anyEmbeddedUpgraded = true
          return {
            ...cuboid,
            twinScene: embeddedRes.scene as unknown as typeof cuboid.twinScene,
          }
        })
        if (topRes.upgradedCount === 0 && !anyEmbeddedUpgraded) {
          return current
        }
        return anyEmbeddedUpgraded
          ? { ...topRes.scene, cuboids: nextCuboids }
          : topRes.scene
      })
    })
    return () => {
      cancelled = true
    }
  }, [legacyMap3dTargetsKey])

  const latestSceneContextRef = useRef({
    projectId: project.id,
    boardKey: `${resolvedRole}:${editingBoard.id}:${isTwinEditMode ? "3d" : "2d"}`,
    board,
    boardSettings,
    cuboids: scene.cuboids,
  })
  useEffect(() => {
    latestSceneContextRef.current = {
      projectId: project.id,
      boardKey: `${resolvedRole}:${editingBoard.id}:${isTwinEditMode ? "3d" : "2d"}`,
      board,
      boardSettings,
      cuboids: scene.cuboids,
    }
  }, [project.id, resolvedRole, editingBoard.id, isTwinEditMode, board, boardSettings, scene.cuboids])

  // Track latest committed/pending snapshot state across synchronous multi-commit event handlers
  // (e.g. section reset calling onUpdateSettings and onBackgroundChange in the same tick).
  const commitLiveStateRef = useRef<{
    boards: EditableBoard[]
    foreboard: EditableBoard | null
    backboard: EditableBoard | null
    activeId: string
    activeRole: ActiveRole
    selection: string | string[] | undefined
    interactions: InteractionRule[]
    currentHistoryMeta: HistoryMeta
  } | null>(null)
  useLayoutEffect(() => {
    commitLiveStateRef.current = {
      boards,
      foreboard,
      backboard,
      activeId,
      activeRole: resolvedRole,
      selection: selectedIds.length > 1 ? selectedIds : selection,
      interactions,
      currentHistoryMeta,
    }
  })

  function readLiveCommitState() {
    return (
      commitLiveStateRef.current ?? {
        boards,
        foreboard,
        backboard,
        activeId,
        activeRole: resolvedRole,
        selection: selectedIds.length > 1 ? selectedIds : selection,
        interactions,
        currentHistoryMeta,
      }
    )
  }

  function resolveLiveBoardTarget() {
    const live = readLiveCommitState()
    const targetBoardId =
      (live.boards.find((item) => item.id === live.activeId) ?? live.boards[0])?.id ?? active.id
    return { live, targetBoardId }
  }

  function commitSnapshot(
    next: {
      boards?: EditableBoard[]
      foreboard?: EditableBoard | null
      backboard?: EditableBoard | null
      activeId?: string
      activeRole?: ActiveRole
      selection?: string | string[]
      interactions?: InteractionRule[]
    },
    label: string,
  ) {
    const live = readLiveCommitState()
    const nextMeta: HistoryMeta = {
      id: newObjectId(),
      label,
      time: nowTimeLabel(),
    }
    const nextBoards = next.boards !== undefined ? next.boards : live.boards
    const nextForeboard =
      "foreboard" in next && next.foreboard !== undefined ? next.foreboard : live.foreboard
    const nextBackboard =
      "backboard" in next && next.backboard !== undefined ? next.backboard : live.backboard
    const nextActiveId = next.activeId !== undefined ? next.activeId : live.activeId
    const rawNextRole = next.activeRole !== undefined ? next.activeRole : live.activeRole
    const nextResolvedRole: ActiveRole =
      rawNextRole === "fore" && nextForeboard
        ? "fore"
        : rawNextRole === "back" && nextBackboard
          ? "back"
          : "board"
    const nextSelection = "selection" in next ? next.selection : live.selection
    const nextInteractions = next.interactions !== undefined ? next.interactions : live.interactions
    commitLiveStateRef.current = {
      boards: nextBoards,
      foreboard: nextForeboard,
      backboard: nextBackboard,
      activeId: nextActiveId,
      activeRole: nextResolvedRole,
      selection: nextSelection,
      interactions: nextInteractions,
      currentHistoryMeta: nextMeta,
    }

    setPast((prev) => [
      ...prev.slice(-(MAX_HISTORY - 1)),
      {
        ...live.currentHistoryMeta,
        boards: live.boards,
        activeId: live.activeId,
        selection: live.selection,
        foreboard: live.foreboard,
        backboard: live.backboard,
        activeRole: live.activeRole,
        interactions: live.interactions,
      },
    ])
    setFuture([])
    setCurrentHistoryMeta(nextMeta)
    if (next.boards !== undefined) {
      setBoards(next.boards)
    }
    if ("foreboard" in next && next.foreboard !== undefined) {
      setForeboard(next.foreboard)
    }
    if ("backboard" in next && next.backboard !== undefined) {
      setBackboard(next.backboard)
    }
    if (next.interactions !== undefined) {
      setInteractions(next.interactions)
    }
    if (next.activeId !== undefined) {
      if (next.activeId !== live.activeId) {
        setError("")
      }
      setActiveId(next.activeId)
    }
    if (next.activeRole !== undefined) {
      if (next.activeRole !== live.activeRole) {
        setError("")
      }
      setActiveRole(next.activeRole)
    }
    if ("selection" in next) {
      setSelection(next.selection)
    }
  }

  function commitBoards(
    updater: (current: EditableBoard[]) => EditableBoard[],
    label: string,
    nextState?: { activeId?: string; selection?: string | string[] },
  ) {
    const live = readLiveCommitState()
    commitSnapshot(
      {
        boards: updater(live.boards),
        ...(nextState?.activeId !== undefined ? { activeId: nextState.activeId } : {}),
        ...(nextState && "selection" in nextState ? { selection: nextState.selection } : {}),
      },
      label,
    )
  }

  function jumpToHistory(targetIndex: number) {
    if (targetIndex < 0 || targetIndex >= timeline.length || targetIndex === past.length) return
    const target = timeline[targetIndex]
    const nextMeta = { id: target.id, label: target.label, time: target.time }
    const targetInteractions = target.interactions ?? readLiveCommitState().interactions
    commitLiveStateRef.current = {
      boards: target.boards,
      foreboard: target.foreboard,
      backboard: target.backboard,
      activeId: target.activeId,
      activeRole: target.activeRole,
      selection: target.selection,
      interactions: targetInteractions,
      currentHistoryMeta: nextMeta,
    }
    setPast(timeline.slice(0, targetIndex))
    setFuture(timeline.slice(targetIndex + 1).reverse())
    setCurrentHistoryMeta(nextMeta)
    setBoards(target.boards)
    setForeboard(target.foreboard)
    setBackboard(target.backboard)
    setActiveId(target.activeId)
    setActiveRole(target.activeRole)
    setSelection(target.selection)
    if (target.interactions !== undefined) {
      setInteractions(target.interactions)
    }
    if (editingTwinId) {
      const targetBoard =
        target.activeRole === "fore" && target.foreboard
          ? target.foreboard
          : target.activeRole === "back" && target.backboard
            ? target.backboard
            : target.boards.find((item) => item.id === target.activeId) ?? target.boards[0]
      const targetTwinLayer = targetBoard?.scene.cuboids.find(
        (layer) => layer.id === editingTwinId && isWhaleTwinLayer(layer),
      )
      if (targetTwinLayer) {
        const restoredTwinScene = resolveLayerTwinScene(targetTwinLayer)
        const restoredSelectionIds = Array.isArray(target.selection)
          ? target.selection
          : target.selection
            ? [target.selection]
            : []
        setSelectedTwinTarget((prev) =>
          reconcileTwinTargetAfterHistoryJump(restoredTwinScene, prev, restoredSelectionIds),
        )
        if (
          surfaceAuthoring &&
          !(restoredTwinScene.nodes ?? []).some((n) => n.id === surfaceAuthoring.nodeId)
        ) {
          setSurfaceAuthoring(null)
        }
        if (pathAuthoring) {
          pathAnimPreDraftRef.current = null
          setPathAuthoring(null)
        }
      } else {
        setSelectedTwinTarget(null)
        if (surfaceAuthoring) setSurfaceAuthoring(null)
        if (pathAuthoring) {
          pathAnimPreDraftRef.current = null
          setPathAuthoring(null)
        }
      }
    }
    appendLog("system", "info", `已回溯到历史节点「${target.label}」`)
  }

  function undo() {
    if (isTwinEditMode && surfaceAuthoring) {
      if (surfaceAuthoring.draftPoints.length > 0) {
        applySurfaceAuthoringUpdate(popSurfaceAuthoringPoint(surfaceAuthoring))
      } else {
        cancelActiveSurfaceAuthoring()
      }
      return
    }
    if (isTwinEditMode && pathAuthoring) {
      const baselineCount =
        pathAuthoring.initialWaypoints?.length ?? (pathAuthoring.isNewDraft ? 1 : 0)
      if (pathAuthoring.waypoints.length > baselineCount) {
        const nextWaypoints = pathAuthoring.waypoints.slice(0, -1)
        const nextAuthoring: PathAuthoringState = {
          ...pathAuthoring,
          waypoints: nextWaypoints,
        }
        setPathAuthoring(nextAuthoring)
        const applyPop = (prev: TwinSceneDocument): TwinSceneDocument => {
          if (nextAuthoring.kind === "walk-camera") {
            return {
              ...prev,
              cameras: (prev.cameras ?? []).map((c) =>
                c.id === nextAuthoring.id ? { ...c, walkPath: nextWaypoints } : c,
              ),
            }
          }
          return {
            ...prev,
            nodes: (prev.nodes ?? []).map((n) =>
              n.id === nextAuthoring.id
                ? {
                    ...n,
                    props: {
                      ...n.props,
                      ...(n.kind === "pathAnimation"
                        ? syncPathAnimationFramesOnWaypointsChange(n.props, nextWaypoints)
                        : { waypoints: nextWaypoints }),
                    },
                  }
                : n,
            ),
          }
        }
        if (pathAnimPreDraftRef.current?.pathId === nextAuthoring.id) {
          replaceSceneWithoutHistory((current) => {
            const nextDoc = applyPop({ schemaVersion: 2, ...current } as TwinSceneDocument)
            return {
              ...current,
              cameras: nextDoc.cameras,
              nodes: nextDoc.nodes,
            }
          })
        } else {
          handleUpdateTwinScene(applyPop, "撤销路径点")
        }
      } else {
        cancelActivePathAuthoring()
      }
      return
    }
    if (past.length === 0) return
    jumpToHistory(past.length - 1)
  }

  function redo() {
    if (future.length === 0) return
    jumpToHistory(past.length + 1)
  }

  function selectIds(ids: string[]) {
    if (isTwinEditMode && ids.length > 0) {
      const firstId = ids[0]
      if (firstId === "__sky__") {
        selectTwinTarget({ kind: "sky" })
        return
      }
      const matchedCamId = firstId.startsWith("__cam__:")
        ? firstId.slice("__cam__:".length)
        : (scene.cameras ?? []).some((c) => c.id === firstId)
          ? firstId
          : undefined
      if (matchedCamId) {
        selectTwinTarget({ kind: "camera", id: matchedCamId })
        return
      }
    }
    setSelectedIds(ids)
    if (isTwinEditMode) {
      const firstId = ids[0]
      let nextIsManager = false
      if (!firstId) {
        setSelectedTwinTarget((prev) =>
          prev &&
          (prev.kind === "scene" ||
            prev.kind === "sky" ||
            prev.kind === "camera" ||
            prev.kind === "material")
            ? prev
            : { kind: "scene" },
        )
      } else if (scene.cuboids.some((c) => c.id === firstId)) {
        // Resolve paired `TwinSceneNode` so clicking a 3D model on the canvas stays 100% synced
        // with the left LayerList tree and right TwinNodeInspector (1:1 ShanHaiBi behavior).
        const pairedNode = scene.nodes?.find((n) => n.props?.sourceLayerId === firstId)
        if (pairedNode) {
          setSelectedTwinTarget({ kind: "node", id: pairedNode.id })
          nextIsManager = isLibraryModelManagerNode(pairedNode)
        } else {
          setSelectedTwinTarget({ kind: "cuboid", id: firstId })
        }
      } else {
        const matchedNode = scene.nodes?.find((n) => n.id === firstId)
        if (matchedNode) {
          setSelectedTwinTarget({ kind: "node", id: firstId })
          nextIsManager = isLibraryModelManagerNode(matchedNode)
        }
      }
      if (modelViewportTool === "library-add" && !nextIsManager) {
        setModelViewportTool("none")
      }
    }
    setLiveTransform(null)
    setFocusSection(null)
  }

  function selectLayer(id?: string) {
    selectIds(id ? [id] : [])
  }

  function selectTwinTarget(target: TwinSelectedTarget) {
    setSelectedTwinTarget(target)
    setLiveTransform(null)
    setFocusSection(null)
    if (surfaceAuthoring) {
      const staysOnSurface =
        (target?.kind === "node" && target.id === surfaceAuthoring.nodeId) ||
        (target?.kind === "cuboid" && target.id === surfaceAuthoring.layerId)
      if (!staysOnSurface) {
        const cancelled = cancelActiveSurfaceAuthoring({
          preserveSelection: true,
          nextTarget: target,
        })
        if (cancelled.targetRemoved) {
          setSelectedTwinTarget({ kind: "scene" })
          setSelectedIds([])
          return
        }
      }
    }
    if (modelViewportTool === "library-add") {
      const targetNode =
        target?.kind === "node" ? scene.nodes?.find((n) => n.id === target.id) : undefined
      if (!isLibraryModelManagerNode(targetNode)) {
        setModelViewportTool("none")
      }
    }
    if (
      !target ||
      target.kind === "scene" ||
      target.kind === "sky" ||
      target.kind === "camera" ||
      target.kind === "material"
    ) {
      setSelectedIds([])
      return
    }
    if (target.kind === "node") {
      const matchedNode = scene.nodes?.find((n) => n.id === target.id)
      if (matchedNode?.props?.isBuiltinGroup === true || matchedNode?.kind === "panorama") {
        setSelectedIds([])
        return
      }
      const pairedId =
        typeof matchedNode?.props?.sourceLayerId === "string"
          ? matchedNode.props.sourceLayerId
          : undefined
      const resolvedId =
        pairedId && scene.cuboids.some((c) => c.id === pairedId)
          ? pairedId
          : target.id
      setSelectedIds([resolvedId])
      return
    }
    setSelectedIds([target.id])
  }

  function runPreviewMapTrigger(layerId: string, triggerName: string, payload: Record<string, unknown>) {
    const cb = makeChartInteractionCallbacks()
    const target = cb.getLayer(layerId)
    if (!target || !Array.isArray(target.interactions)) return
    const rules = target.interactions.filter((r) => r.enabled && r.trigger === triggerName)
    if (rules.length === 0) return
    const event: ChartElementEventPayload = {
      layerId,
      seriesIndex: 0,
      dataIndex: 0,
      category: typeof payload.name === "string" ? payload.name : layerId,
      row: payload,
    }
    void executeInteractionRulesWithOrder(rules, (rule) => {
      executeChartInteractionAction(rule, event, {
        ...cb,
        getProjectParams: () =>
          Object.fromEntries(effectiveProjectParamsRef.current.map((p) => [p.key, String(p.value ?? "")])),
      })
    })
  }

  function openBackgroundSettings() {
    selectLayer(undefined)
    setInspectorTab("style")
    setFocusSection("background")
    setFocusSectionKey((current) => current + 1)
  }

  function selectBoard(boardId: string) {
    if (boardId === active.id && resolvedRole === "board" && !editingTwinId) return
    setError("")
    setEditingTwinId(null)
    setActiveRole("board")
    setActiveId(boardId)
    setFocusSection(null)
    setSelection(boards.find((item) => item.id === boardId)?.scene.cuboids[0]?.id)
  }

  function createForeboard() {
    setEditingTwinId(null)
    if (foreboard) {
      setError("")
      setActiveRole("fore")
      setFocusSection(null)
      setSelection(foreboard.scene.cuboids[0]?.id)
      return
    }
    const created = createForeboardFromActive(project.id, active.settings)
    commitSnapshot({ foreboard: created, activeRole: "fore", selection: undefined }, "新建前景看板")
    appendLog("system", "info", "已创建前景看板")
  }

  function selectForeboard() {
    setEditingTwinId(null)
    if (!foreboard) {
      createForeboard()
      return
    }
    if (resolvedRole === "fore") return
    setError("")
    setActiveRole("fore")
    setFocusSection(null)
    setSelection(foreboard.scene.cuboids[0]?.id)
  }

  function deleteForeboard() {
    if (!foreboard) return
    const nextRole: ActiveRole = resolvedRole === "fore" ? "board" : resolvedRole
    const nextSelection = resolvedRole === "fore" ? active.scene.cuboids[0]?.id : selection
    commitSnapshot({ foreboard: null, activeRole: nextRole, selection: nextSelection }, "删除前景看板")
    appendLog("system", "warn", "已删除前景看板")
  }

  function createBackboard() {
    setEditingTwinId(null)
    if (backboard) {
      setError("")
      setActiveRole("back")
      setFocusSection(null)
      setSelection(backboard.scene.cuboids[0]?.id)
      return
    }
    const { backboard: created, updatedBoards } = createBackboardWithSubBoardsUpdate(
      project.id,
      boards,
      active.settings,
    )
    commitSnapshot(
      { boards: updatedBoards, backboard: created, activeRole: "back", selection: undefined },
      "新建背景看板",
    )
    appendLog("system", "info", "已创建背景看板")
  }

  function selectBackboard() {
    setEditingTwinId(null)
    if (!backboard) {
      createBackboard()
      return
    }
    if (resolvedRole === "back") return
    setError("")
    setActiveRole("back")
    setFocusSection(null)
    setSelection(backboard.scene.cuboids[0]?.id)
  }

  function deleteBackboard() {
    if (!backboard) return
    const nextRole: ActiveRole = resolvedRole === "back" ? "board" : resolvedRole
    const nextSelection = resolvedRole === "back" ? active.scene.cuboids[0]?.id : selection
    const restoredBoards = boards.map((item) => {
      const nextSettings: BoardSettings = {
        ...(item.settings ?? DEFAULT_BOARD_SETTINGS),
        backgroundEnabled: true,
      }
      return {
        ...item,
        settings: nextSettings,
        scene: {
          ...item.scene,
          settings: nextSettings,
        },
      }
    })
    commitSnapshot(
      { boards: restoredBoards, backboard: null, activeRole: nextRole, selection: nextSelection },
      "删除背景看板",
    )
    appendLog("system", "warn", "已删除背景看板")
  }

  function replaceScene(
    updater: (currentScene: EditableScene) => EditableScene,
    label = "更新画布",
    nextSelection?: string | string[],
    options?: { addHostLayers?: EditableLayer[]; editBoard?: boolean },
  ) {
    let changed = false
    const applyTarget = (currentBoardScene: EditableScene): EditableScene => {
      if (!editingTwinLayer || options?.editBoard) {
        const nextScene = syncPipePorts(currentBoardScene, updater(currentBoardScene), newObjectId)
        if (nextScene !== currentBoardScene) changed = true
        return nextScene
      }
      let layerChanged = false
      const nextCuboids = currentBoardScene.cuboids.map((layer) => {
        if (layer.id !== editingTwinLayer.id) return layer
        const baseTwin = resolveLayerTwinScene(layer)
        const nextTwin = syncPipePorts(baseTwin, updater(baseTwin), newObjectId)
        if (nextTwin === baseTwin) return layer
        layerChanged = true
        return {
          ...layer,
          twinScene: { ...nextTwin, view: "scene" as const },
        }
      })
      if (!layerChanged) return currentBoardScene
      changed = true
      return {
        ...currentBoardScene,
        cuboids: options?.addHostLayers?.length ? [...nextCuboids, ...options.addHostLayers] : nextCuboids,
      }
    }
    const { live, targetBoardId } = resolveLiveBoardTarget()
    if (live.activeRole === "fore" && live.foreboard) {
      const nextScene = applyTarget(live.foreboard.scene)
      if (!changed && nextSelection === undefined) return
      commitSnapshot(
        {
          foreboard: { ...live.foreboard, scene: nextScene },
          ...(nextSelection !== undefined ? { selection: nextSelection } : {}),
        },
        label,
      )
      return
    }
    if (live.activeRole === "back" && live.backboard) {
      const nextScene = applyTarget(live.backboard.scene)
      if (!changed && nextSelection === undefined) return
      commitSnapshot(
        {
          backboard: { ...live.backboard, scene: nextScene },
          ...(nextSelection !== undefined ? { selection: nextSelection } : {}),
        },
        label,
      )
      return
    }
    const nextBoards = live.boards.map((item) => {
      if (item.id !== targetBoardId) return item
      const nextScene = applyTarget(item.scene)
      return nextScene === item.scene ? item : { ...item, scene: nextScene }
    })
    if (!changed && nextSelection === undefined) return
    commitSnapshot(
      {
        boards: nextBoards,
        ...(nextSelection !== undefined ? { selection: nextSelection } : {}),
      },
      label,
    )
  }

  /**
   * Mutates the active scene + `commitLiveStateRef` in place without pushing an Undo entry
   * or wiping Redo history — used for ephemeral brush tool UI settings (`[ ]`, `Shift+wheel`,
   * `1-5`, `B`, shape/softness/strength spinbuttons) so Undo stays focused on real geometry edits.
   */
  function replaceSceneWithoutHistory(updater: (currentScene: EditableScene) => EditableScene) {
    let changed = false
    const applyTarget = (currentBoardScene: EditableScene): EditableScene => {
      if (!editingTwinLayer) {
        const nextScene = syncPipePorts(currentBoardScene, updater(currentBoardScene), newObjectId)
        if (nextScene !== currentBoardScene) changed = true
        return nextScene
      }
      let layerChanged = false
      const nextCuboids = currentBoardScene.cuboids.map((layer) => {
        if (layer.id !== editingTwinLayer.id) return layer
        const baseTwin = resolveLayerTwinScene(layer)
        const nextTwin = syncPipePorts(baseTwin, updater(baseTwin), newObjectId)
        if (nextTwin === baseTwin) return layer
        layerChanged = true
        return {
          ...layer,
          twinScene: { ...nextTwin, view: "scene" as const },
        }
      })
      if (!layerChanged) return currentBoardScene
      changed = true
      return {
        ...currentBoardScene,
        cuboids: nextCuboids,
      }
    }
    const { live, targetBoardId } = resolveLiveBoardTarget()
    if (live.activeRole === "fore" && live.foreboard) {
      const nextScene = applyTarget(live.foreboard.scene)
      if (!changed) return
      const nextFore = { ...live.foreboard, scene: nextScene }
      commitLiveStateRef.current = { ...live, foreboard: nextFore }
      setForeboard(nextFore)
      return
    }
    if (live.activeRole === "back" && live.backboard) {
      const nextScene = applyTarget(live.backboard.scene)
      if (!changed) return
      const nextBack = { ...live.backboard, scene: nextScene }
      commitLiveStateRef.current = { ...live, backboard: nextBack }
      setBackboard(nextBack)
      return
    }
    const nextBoards = live.boards.map((item) => {
      if (item.id !== targetBoardId) return item
      const nextScene = applyTarget(item.scene)
      return nextScene === item.scene ? item : { ...item, scene: nextScene }
    })
    if (!changed) return
    commitLiveStateRef.current = { ...live, boards: nextBoards }
    setBoards(nextBoards)
  }

  function previewSceneTransient(updater: (currentScene: EditableScene) => EditableScene) {
    const applyTarget = (currentBoardScene: EditableScene): EditableScene => {
      if (!editingTwinLayer) {
        return syncPipePorts(currentBoardScene, updater(currentBoardScene), newObjectId)
      }
      return {
        ...currentBoardScene,
        cuboids: currentBoardScene.cuboids.map((layer) => {
          if (layer.id !== editingTwinLayer.id) return layer
          const baseTwin = resolveLayerTwinScene(layer)
          return {
            ...layer,
            twinScene: { ...syncPipePorts(baseTwin, updater(baseTwin), newObjectId), view: "scene" },
          }
        }),
      }
    }
    if (resolvedRole === "fore" && foreboard) {
      setForeboard((prev) => (prev ? { ...prev, scene: applyTarget(prev.scene) } : prev))
      return
    }
    if (resolvedRole === "back" && backboard) {
      setBackboard((prev) => (prev ? { ...prev, scene: applyTarget(prev.scene) } : prev))
      return
    }
    setBoards((current) =>
      current.map((item) =>
        item.id === active.id ? { ...item, scene: applyTarget(item.scene) } : item,
      ),
    )
  }

  function updateBoardSettings(patch: Partial<BoardSettings>, customLabel?: string) {
    const { live, targetBoardId } = resolveLiveBoardTarget()
    const sizeSyncPatch: Partial<BoardSettings> = {}
    if (patch.widthPx !== undefined) sizeSyncPatch.widthPx = patch.widthPx
    if (patch.heightPx !== undefined) sizeSyncPatch.heightPx = patch.heightPx
    const hasSizeSync = Object.keys(sizeSyncPatch).length > 0
    if (live.activeRole === "fore" && live.foreboard) {
      const nextForeSettings = { ...(live.foreboard.settings ?? DEFAULT_BOARD_SETTINGS), ...patch }
      commitSnapshot(
        {
          foreboard: {
            ...live.foreboard,
            settings: nextForeSettings,
            scene: { ...live.foreboard.scene, settings: nextForeSettings },
          },
        },
        customLabel ?? "修改前景看板设置",
      )
      return
    }
    if (live.activeRole === "back" && live.backboard) {
      const nextBackSettings = { ...(live.backboard.settings ?? DEFAULT_BOARD_SETTINGS), ...patch }
      commitSnapshot(
        {
          backboard: {
            ...live.backboard,
            settings: nextBackSettings,
            scene: { ...live.backboard.scene, settings: nextBackSettings },
          },
        },
        customLabel ?? "修改背景看板设置",
      )
      return
    }
    const nextBoards = live.boards.map((item) => {
      if (item.id !== targetBoardId) return item
      const nextSettings = { ...(item.settings ?? DEFAULT_BOARD_SETTINGS), ...patch }
      return {
        ...item,
        settings: nextSettings,
        scene: { ...item.scene, settings: nextSettings },
      }
    })
    const nextForeboard =
      hasSizeSync && live.foreboard
        ? (() => {
            const nextSettings = { ...(live.foreboard.settings ?? DEFAULT_BOARD_SETTINGS), ...sizeSyncPatch }
            return {
              ...live.foreboard,
              settings: nextSettings,
              scene: { ...live.foreboard.scene, settings: nextSettings },
            }
          })()
        : undefined
    const nextBackboard =
      hasSizeSync && live.backboard
        ? (() => {
            const nextSettings = { ...(live.backboard.settings ?? DEFAULT_BOARD_SETTINGS), ...sizeSyncPatch }
            return {
              ...live.backboard,
              settings: nextSettings,
              scene: { ...live.backboard.scene, settings: nextSettings },
            }
          })()
        : undefined
    commitSnapshot(
      {
        boards: nextBoards,
        ...(nextForeboard ? { foreboard: nextForeboard } : {}),
        ...(nextBackboard ? { backboard: nextBackboard } : {}),
      },
      customLabel ?? "修改看板设置",
    )
  }

  function insertBoard(nextBoard: EditableBoard, index: number, label: string) {
    commitSnapshot(
      {
        boards: (() => {
          const next = boards.slice()
          next.splice(index, 0, nextBoard)
          return next
        })(),
        activeId: nextBoard.id,
        activeRole: "board",
        selection: nextBoard.scene.cuboids[0]?.id,
      },
      label,
    )
  }

  function addBoard() {
    const createdName = nextSubBoardName(boards)
    const created: EditableBoard = {
      id: crypto.randomUUID(),
      name: createdName,
      scene: { view: "board", cuboids: [] },
      settings: {
        ...DEFAULT_BOARD_SETTINGS,
        widthPx: active.settings?.widthPx ?? DEFAULT_BOARD_SETTINGS.widthPx,
        heightPx: active.settings?.heightPx ?? DEFAULT_BOARD_SETTINGS.heightPx,
        backgroundEnabled: !backboard,
      },
    }
    insertBoard(created, boards.length, `新建子看板「${created.name}」`)
    appendLog("system", "info", `新建子看板「${created.name}」`)
  }

  function duplicateBoard(id: string) {
    const index = boards.findIndex((item) => item.id === id)
    if (index < 0) return
    const source = boards[index]
    const nextName = `${Array.from(source.name).slice(0, 117).join("")} 副本`
    const clonedIds = new Map(source.scene.cuboids.map((layer) => [layer.id, newObjectId()]))
    const clonedGroupIds = new Map<string, string>()
    const remapGroupId = (gid: string | null | undefined): string | null | undefined => {
      if (!gid) return gid
      const existing = clonedGroupIds.get(gid)
      if (existing) return existing
      const next = newObjectId()
      clonedGroupIds.set(gid, next)
      return next
    }
    const clonedKitUids = new Map<string, string>()
    const remapKitUid = (uid: string | undefined): string | undefined => {
      if (!uid) return uid
      const existing = clonedKitUids.get(uid)
      if (existing) return existing
      const next = newObjectId()
      clonedKitUids.set(uid, next)
      return next
    }
    for (const layer of source.scene.cuboids) {
      if (layer.kit?.sourceUid) remapKitUid(layer.kit.sourceUid)
      if (layer.kit?.source?.uid) remapKitUid(layer.kit.source.uid)
    }
    const clonedCuboids = source.scene.cuboids.map((layer) => {
      const clonedLayer = structuredClone(layer)
      const nextId = clonedIds.get(layer.id) ?? layer.id
      const nextParentId =
        clonedLayer.parentId && clonedIds.has(clonedLayer.parentId)
          ? clonedIds.get(clonedLayer.parentId)
          : clonedLayer.parentId
      const nextGroupId = remapGroupId(clonedLayer.groupId)
      const nextGroupStack = Array.isArray(clonedLayer.groupStack)
        ? clonedLayer.groupStack.map((entry) => ({
            ...entry,
            id: remapGroupId(entry.id) ?? entry.id,
          }))
        : clonedLayer.groupStack
      if (clonedLayer.kit) {
        if (clonedLayer.kit.sourceUid) {
          clonedLayer.kit.sourceUid = remapKitUid(clonedLayer.kit.sourceUid)
        }
        if (clonedLayer.kit.parentUid && clonedKitUids.has(clonedLayer.kit.parentUid)) {
          clonedLayer.kit.parentUid = clonedKitUids.get(clonedLayer.kit.parentUid)
        }
        if (clonedLayer.kit.source?.uid) {
          clonedLayer.kit.source.uid = remapKitUid(clonedLayer.kit.source.uid) ?? clonedLayer.kit.source.uid
        }
      }
      return {
        ...clonedLayer,
        id: nextId,
        ...(nextParentId !== undefined ? { parentId: nextParentId } : {}),
        ...(nextGroupId !== undefined ? { groupId: nextGroupId } : {}),
        ...(nextGroupStack !== undefined ? { groupStack: nextGroupStack } : {}),
        interactions: cloneLayerInteractions(layer.interactions, clonedIds),
      }
    })
    const clonedSettings = structuredClone(source.settings ?? DEFAULT_BOARD_SETTINGS)
    insertBoard(
      {
        ...source,
        id: crypto.randomUUID(),
        name: nextName,
        scene: { ...structuredClone(source.scene), cuboids: clonedCuboids, settings: clonedSettings },
        settings: clonedSettings,
      },
      index + 1,
      `复制子看板「${source.name}」`,
    )
    appendLog("system", "info", `已复制子看板「${source.name}」`)
  }

  function renameBoard(id: string, nextName: string) {
    if (boards.find((item) => item.id === id)?.name === nextName) return
    commitBoards(
      (current) => current.map((item) => (item.id === id ? { ...item, name: nextName } : item)),
      `重命名看板「${nextName}」`,
    )
  }

  function deleteBoard(id: string) {
    const index = boards.findIndex((item) => item.id === id)
    if (index < 0 || boards.length === 1) return
    const targetName = boards[index].name
    const nextBoards = boards.filter((item) => item.id !== id)
    const nextActiveId = id === active.id ? nextBoards[Math.min(index, nextBoards.length - 1)].id : activeId
    const nextSelection =
      id === active.id
        ? nextBoards.find((item) => item.id === nextActiveId)?.scene.cuboids[0]?.id
        : selection
    commitBoards(() => nextBoards, `删除子看板「${targetName}」`, {
      activeId: nextActiveId,
      selection: nextSelection,
    })
    appendLog("system", "warn", `已删除子看板「${targetName}」`)
  }

  function moveBoard(id: string, target: number) {
    const index = boards.findIndex((item) => item.id === id)
    if (index < 0 || index === target || target < 0 || target >= boards.length) return
    commitBoards(
      (current) => {
        const next = current.slice()
        next.splice(index, 1)
        next.splice(target, 0, current[index])
        return next
      },
      "调整子看板顺序",
    )
  }

  async function handleAddControlTemplate(preset: ComponentPreset, explicitCenter?: Vector) {
    const entry = preset.controlTemplate
    if (!entry || !board) return
    const targetProjectId = project.id
    const targetBoardKey = `${resolvedRole}:${editingBoard.id}:${isTwinEditMode ? "3d" : "2d"}`
    try {
      const template = await loadControlTemplate(entry)
      const latest = latestSceneContextRef.current
      if (
        latest.projectId !== targetProjectId ||
        latest.boardKey !== targetBoardKey ||
        !latest.board
      ) {
        return
      }
      const kitEntry = controlEntryToKitCatalogEntry(entry)
      const defaultCenter = explicitCenter ?? placeLayer2D(latest.cuboids, presetSizeForView(preset, true))
      const imported = importKitToLayers(kitEntry, template, {
        boardWidthPx: latest.boardSettings.widthPx,
        boardHeightPx: latest.boardSettings.heightPx,
        center: defaultCenter,
        existingLayers: latest.cuboids,
      })
      if (imported.length === 0) {
        setError(`控件「${preset.name}」未包含可用图层`)
        return
      }
      if (latest.cuboids.length + imported.length > MAX_CUBOIDS) {
        setError("添加该控件后将超出单个看板 512 个图层上限")
        appendLog("system", "warn", `添加控件「${preset.name}」失败：超出 512 个图层上限`)
        return
      }
      const rootLayer = imported.find((layer) => !layer.kit?.parentUid) ?? imported[0]
      const newLayers = imported.map((layer) =>
        layer.id === rootLayer.id
          ? {
              ...layer,
              category: "control" as const,
              presetId: preset.id,
              ...(preset.controlKind && !layer.control
                ? { control: newControl(preset.controlKind) }
                : {}),
            }
          : layer,
      )
      replaceScene(
        (current) => ({ ...current, cuboids: [...current.cuboids, ...newLayers] }),
        `添加控件「${preset.name}」`,
        [rootLayer.id],
      )
      showToast("模板添加完成！")
      appendLog(
        "dev",
        "info",
        `已添加控件「${preset.name}」(${entry.id}，共 ${newLayers.length} 个图层)`,
      )
    } catch (cause) {
      if (latestSceneContextRef.current.projectId !== targetProjectId) return
      const message = cause instanceof Error ? cause.message : "加载控件模板失败"
      setError(message)
      appendLog("system", "error", `添加控件「${preset.name}」失败：${message}`)
    }
  }

  function insertTwinSurfacePreset(
    preset: Twin3DPreset,
    explicitCenter?: Vector,
    terrainConfig?: { width: number; height: number; subdivisions: number },
  ) {
    if (atCapacity) return
    if (shouldOpenTerrainCreateModal(preset.id, Boolean(terrainConfig))) {
      setTerrainCreateModal({
        open: true,
        preset,
        pendingCenter: explicitCenter ? ([...explicitCenter] as Vector) : undefined,
        width: String(TERRAIN_CREATE_DEFAULTS.width),
        height: String(TERRAIN_CREATE_DEFAULTS.height),
        subdivisions: String(TERRAIN_CREATE_DEFAULTS.subdivisions),
      })
      return
    }
    const size = presetSizeForView(preset, false)
    const center: Vector = resolveTwinSurfaceSpawnCenter(
      preset.id,
      explicitCenter,
      placeLayer3D(scene.cuboids, size),
      size[1],
    )
    const layerId = newObjectId()
    const rootNodeId = `node-${layerId}`
    const prevAuthoring = surfaceAuthoring

    const isInteractivePointWater = shouldStartInteractivePointWater(preset.id)
    const interactiveClick = explicitCenter === undefined || isInteractivePointWater

    const applyCreateSurface = (current: EditableScene): EditableScene => {
      const baseScene = prevAuthoring?.isNewNode
        ? cancelSurfaceAuthoring(current, prevAuthoring).nextScene
        : current
      const res = buildTwinSurfaceCreationResult({
        sceneNodes: baseScene.nodes ?? [],
        sceneMaterials: baseScene.materials ?? [],
        sceneCuboids: baseScene.cuboids,
        preset,
        layerId,
        layerSize: size,
        center,
        interactiveClick,
        makeId: newObjectId,
        terrainConfig,
        buildLayer: ({ id, name: layerName, center: layerCenter, size: lSize, materialId, nodeExt }) => ({
          id,
          name: layerName,
          category: preset.category,
          presetId: preset.id,
          center: layerCenter,
          size: lSize,
          color: [...preset.defaultColor],
          ...(materialId ? { materialId } : {}),
          nodeKind: preset.nodeKind,
          nodeExt,
        }),
      })
      return {
        ...baseScene,
        cuboids: [...baseScene.cuboids, res.layer],
        nodes: res.routedNodes,
        materials: [...(baseScene.materials ?? []), ...res.newMaterials],
      }
    }

    if (isInteractivePointWater) {
      // Insert temporary drafting node without polluting Undo history; commit pushes a single
      // atomic Undo step and cancel cleanly strips the draft with zero orphan history entries.
      replaceSceneWithoutHistory(applyCreateSurface)
      setSelectedIds([layerId])
      const waterKind =
        preset.id === "3d-water-river"
          ? "river"
          : preset.id === "3d-water-pool"
            ? "pool"
            : "lake"
      setSurfaceAuthoring({
        nodeId: rootNodeId,
        layerId,
        waterKind,
        minPoints: waterKind === "river" ? 2 : 3,
        offset: waterKind === "river" ? [0, 0, 0] : [0, 1, 0],
        centerMode: "keep",
        ...(waterKind === "river" ? { riverToolMode: "position" as const, draftWidths: [] } : {}),
        draftPoints: [],
        isNewNode: true,
      })
    } else {
      if (prevAuthoring?.isNewNode) {
        replaceSceneWithoutHistory((current) => cancelSurfaceAuthoring(current, prevAuthoring).nextScene)
      }
      replaceScene(applyCreateSurface, `添加组件「${preset.name}」`, layerId)
      setSurfaceAuthoring(null)
    }

    setSelectedTwinTarget({ kind: "node", id: rootNodeId })
    showToast("模板添加完成！")
    appendLog("dev", "info", `已添加地表组件「${preset.name}」(${preset.id})`)
  }

  function startSurfaceAuthoringForNode(targetId: string) {
    const matched = (scene.nodes ?? []).find(
      (n) => n.id === targetId || n.props?.sourceLayerId === targetId,
    )
    if (!matched) return
    const isWater =
      matched.kind === "water" &&
      (matched.props?.waterKind === "lake" ||
        matched.props?.waterKind === "pool" ||
        matched.props?.waterKind === "river")
    const isPolygonPlane =
      matched.kind === "primitive" && matched.props?.shape === "polygonPlane"
    const isCurvedPatch =
      matched.kind === "primitive" && matched.props?.shape === "curvedPatch"
    const isParametricLine =
      matched.kind === "parametricLine" && matched.props?.kitPieceType !== "model-path"
    if (!isWater && !isPolygonPlane && !isCurvedPatch && !isParametricLine) return
    const wkRaw: SurfacePointAuthoringKind = isPolygonPlane
      ? "polygonPlane"
      : isCurvedPatch
        ? "curvedPatch"
        : isParametricLine
          ? "parametricLine"
          : (matched.props?.waterKind as "lake" | "pool" | "river")
    const rawLineType = matched.props?.lineType ?? matched.props?.lineKind
    const parametricLineKind: "solid" | "dashed" | "segments" | undefined = isParametricLine
      ? rawLineType === "dashed"
        ? "dashed"
        : rawLineType === "segments" || rawLineType === "segmentGroup"
          ? "segments"
          : "solid"
      : undefined
    let existingPts: Array<readonly number[]> = []
    if (
      isParametricLine &&
      parametricLineKind === "segments" &&
      Array.isArray(matched.props?.segments) &&
      matched.props.segments.length > 0
    ) {
      const flattened: Array<readonly number[]> = []
      for (const seg of matched.props.segments as Array<{ start?: unknown; end?: unknown }>) {
        if (Array.isArray(seg?.start) && Array.isArray(seg?.end)) {
          flattened.push(seg.start as number[], seg.end as number[])
        }
      }
      existingPts = flattened
    }
    if (existingPts.length === 0) {
      existingPts = Array.isArray(matched.props?.points)
        ? (matched.props.points as Array<readonly number[]>)
        : Array.isArray(matched.props?.polygonPoints)
          ? (matched.props.polygonPoints as Array<readonly number[]>)
          : []
    }
    const parsedPolyTextY = (() => {
      if (typeof matched.props?.["polygon-points"] !== "string") return undefined
      const first = matched.props["polygon-points"].split(";")[0]?.trim()
      if (!first) return undefined
      const parts = first.split(",").map((v) => Number(v.trim()))
      return parts.length >= 3 && Number.isFinite(parts[1]) ? parts[1] : undefined
    })()
    const basePos = matched.position ?? [0, 0, 0]
    const savedOffset = Array.isArray(matched.props?.offset) && matched.props.offset.length >= 3
      ? ([
          Number(matched.props.offset[0]) || 0,
          Number(matched.props.offset[1]) || 0,
          Number(matched.props.offset[2]) || 0,
        ] as Vector)
      : undefined
    const defaultOffset: Vector =
      wkRaw === "river"
        ? [0, 0, 0]
        : wkRaw === "curvedPatch"
          ? [0, 0.1, 0]
          : wkRaw === "parametricLine"
            ? [0, 0.2, 0]
            : [0, 1, 0]
    const savedCenterMode = matched.props?.centerMode
    const initialCenterMode =
      savedCenterMode === "self" || savedCenterMode === "world" ? savedCenterMode : "keep"
    // Preserve moved node transforms when re-entering edit mode so handles sit on the live mesh
    // and committing never teleports a moved surface/ribbon/line back to its original creation offset.
    const worldPointLocalY =
      existingPts[0] !== undefined &&
      existingPts[0].length >= 3 &&
      Number.isFinite(Number(existingPts[0][1]))
        ? Number(existingPts[0][1])
        : parsedPolyTextY !== undefined
          ? parsedPolyTextY
          : (savedOffset?.[1] ?? defaultOffset[1])
    const initialOffset: Vector =
      initialCenterMode === "keep"
        ? [Number(basePos[0]) || 0, Number(basePos[1]) || 0, Number(basePos[2]) || 0]
        : initialCenterMode === "self"
          ? [
              savedOffset?.[0] ?? defaultOffset[0],
              Number(basePos[1]) || 0,
              savedOffset?.[2] ?? defaultOffset[2],
            ]
          : [
              savedOffset?.[0] ?? defaultOffset[0],
              (Number(basePos[1]) || 0) + worldPointLocalY,
              savedOffset?.[2] ?? defaultOffset[2],
            ]
    const worldPts = existingPts.map((pt) => {
      const px = Number(pt[0]) || 0
      const pz = pt.length >= 3 ? (Number(pt[2]) || 0) : (Number(pt[1]) || 0)
      return [
        px + basePos[0] - initialOffset[0],
        initialOffset[1],
        pz + basePos[2] - initialOffset[2],
      ] as Vector
    })
    const defRibbonW = defaultRibbonWidthForKind(wkRaw)
    const existingWidths = Array.isArray(matched.props?.widths)
      ? (matched.props.widths as unknown[]).map((w) => {
          const n = Number(w)
          return Number.isFinite(n) && n > 0 ? n : defRibbonW
        })
      : undefined
    const savedWidthRatio = Number(matched.props?.widthRatio ?? matched.props?.["width-scale"] ?? 1)
    const initialDraftWidths = isRibbonAuthoringKind(wkRaw)
      ? reconcileRiverDraftWidths(existingWidths, savedWidthRatio, worldPts.length, defRibbonW)
      : undefined
    setSurfaceAuthoring({
      nodeId: matched.id,
      layerId:
        typeof matched.props?.sourceLayerId === "string"
          ? matched.props.sourceLayerId
          : matched.id,
      waterKind: wkRaw,
      ...(parametricLineKind ? { parametricLineKind } : {}),
      minPoints: isOpenPathAuthoringKind(wkRaw) ? 2 : 3,
      offset: initialOffset,
      centerMode: initialCenterMode,
      ...(isRibbonAuthoringKind(wkRaw)
        ? { riverToolMode: "position" as const, draftWidths: initialDraftWidths }
        : {}),
      draftPoints: worldPts,
      selectedPointIndex: worldPts.length > 0 ? worldPts.length - 1 : undefined,
      isNewNode: false,
      initialSnapshot: {
        position: [...(matched.position ?? [0, 0, 0])] as Vector,
        props: { ...matched.props },
      },
    })
  }

  function applySurfaceAuthoringUpdate(next: SurfaceAuthoringState | null) {
    if (!next) {
      setSurfaceAuthoring(null)
      return
    }
    const hasMinPts = next.draftPoints.length >= next.minPoints
    if (hasMinPts) {
      const tagged: SurfaceAuthoringState = { ...next, livePreviewApplied: true }
      setSurfaceAuthoring(tagged)
      replaceSceneWithoutHistory(
        (current) => applyLiveSurfaceAuthoringPreview(current, tagged).nextScene,
      )
    } else if (next.livePreviewApplied) {
      const cleared: SurfaceAuthoringState = { ...next, livePreviewApplied: false }
      setSurfaceAuthoring(cleared)
      replaceSceneWithoutHistory((current) => clearLiveSurfaceAuthoringPreview(current, next))
    } else {
      setSurfaceAuthoring(next)
    }
  }

  function cancelActiveSurfaceAuthoring(options?: {
    preserveSelection?: boolean
    nextTarget?: TwinSelectedTarget
  }): { removed: boolean; targetRemoved: boolean } {
    const active = surfaceAuthoring
    if (!active) return { removed: false, targetRemoved: false }
    setSurfaceAuthoring(null)
    if (!active.isNewNode) {
      if (active.initialSnapshot && active.livePreviewApplied) {
        replaceSceneWithoutHistory((current) => cancelSurfaceAuthoring(current, active).nextScene)
      }
      return { removed: false, targetRemoved: false }
    }
    let removed = false
    let targetRemoved = false
    replaceSceneWithoutHistory((current) => {
      const res = cancelSurfaceAuthoring(current, { ...active, livePreviewApplied: true })
      removed = res.removedNewNode
      if (removed && options?.nextTarget) {
        const nt = options.nextTarget
        if (nt.kind === "node") {
          targetRemoved = !(res.nextScene.nodes ?? []).some((n) => n.id === nt.id)
        } else if (nt.kind === "cuboid") {
          targetRemoved = !res.nextScene.cuboids.some((c) => c.id === nt.id)
        } else if (nt.kind === "material") {
          targetRemoved = !(res.nextScene.materials ?? []).some((m) => m.id === nt.id)
        }
      }
      return res.nextScene
    })
    if (removed && !options?.preserveSelection) {
      setSelectedTwinTarget({ kind: "scene" })
      setSelectedIds([])
    }
    return { removed, targetRemoved }
  }

  function commitSurfaceAuthoring() {
    if (!surfaceAuthoring) return
    const check = validateAndCommitSurfaceAuthoring(scene, surfaceAuthoring)
    if (!check.ok) {
      showToast(check.error)
      appendLog("system", "warn", check.error)
      return
    }
    const active = surfaceAuthoring
    const commitLabel =
      active.waterKind === "polygonPlane"
        ? "完成多边形平面点位绘制"
        : active.waterKind === "curvedPatch"
          ? "完成曲线面片点位绘制"
          : active.waterKind === "parametricLine"
            ? "完成参数化线条点位绘制"
            : "完成水体点位绘制"
    if (active.isNewNode) {
      // Capture final committed scene, synchronously restore pre-draft base scene without history,
      // then push ONE atomic Undo entry transitioning cleanly from pre-draft -> committed water.
      let committedScene: EditableScene | null = null
      replaceSceneWithoutHistory((current) => {
        const res = validateAndCommitSurfaceAuthoring(current, active)
        if (res.ok) {
          committedScene = res.nextScene
        }
        return cancelSurfaceAuthoring(current, { ...active, livePreviewApplied: true }).nextScene
      })
      if (committedScene) {
        const nextSnapshot = committedScene
        replaceScene(() => nextSnapshot, commitLabel, active.layerId)
      }
    } else {
      if (active.initialSnapshot && active.livePreviewApplied) {
        replaceSceneWithoutHistory((current) => cancelSurfaceAuthoring(current, active).nextScene)
      }
      replaceScene(
        (current) => {
          const res = validateAndCommitSurfaceAuthoring(current, active)
          return res.ok ? res.nextScene : current
        },
        commitLabel,
      )
    }
    setSurfaceAuthoring(null)
    showToast("点位绘制完成")
  }

  function startPlottingAuthoringForNode(nodeId: string) {
    const target = (scene.nodes ?? []).find((n) => n.id === nodeId)
    if (!target) return
    const resolvedTarget =
      isPlottingChildNode(target) && target.parentId
        ? (scene.nodes ?? []).find((n) => n.id === target.parentId) ?? target
        : target
    const pieceType = getKitPieceType(resolvedTarget)
    if (isMilitaryPlotSymbolNode(resolvedTarget)) {
      const sym = MILITARY_PLOT_SPECS[pieceType] ? pieceType : "military-attack-arrow"
      const spec = MILITARY_PLOT_SPECS[sym]
      setPlottingAuthoring({
        targetNodeId: resolvedTarget.id,
        pieceType: sym,
        placementKind: "military",
        minPoints: spec.minPoints,
        maxPoints: spec.maxPoints,
        completionMode: spec.completionMode,
        draftPoints: [],
        continuousPointMode: false,
        presetName: resolvedTarget.name,
        replaceInitialOnFirstPick: true,
      })
      setSelectedIds([])
      showToast(`已进入「${resolvedTarget.name}」控制点绘制（需 ${spec.minPoints} 点以上）`)
      return
    }
    if (resolvedTarget.kind === "heatmap") {
      setPlottingAuthoring({
        targetNodeId: resolvedTarget.id,
        pieceType: pieceType || "heatmap",
        placementKind: "point",
        minPoints: 1,
        maxPoints: 1,
        completionMode: "single-click",
        draftPoints: [],
        continuousPointMode: false,
        presetName: resolvedTarget.name,
        replaceInitialOnFirstPick: true,
      })
      setSelectedIds([])
      showToast(`已在视口开启「${resolvedTarget.name}」位置放置`)
      return
    }
    const mgrSpec = PLOTTING_MANAGER_CHILD_MAP[pieceType]
    if (!mgrSpec) return
    const isTwoPointFlyline = pieceType === "flyline-manager"
    setPlottingAuthoring({
      targetNodeId: resolvedTarget.id,
      pieceType,
      placementKind: mgrSpec.placementKind,
      minPoints: mgrSpec.minPoints,
      maxPoints: isTwoPointFlyline ? 2 : Number.MAX_SAFE_INTEGER,
      completionMode:
        mgrSpec.placementKind === "point"
          ? "single-click"
          : isTwoPointFlyline
            ? "fixed-count"
            : "double-click",
      draftPoints: [],
      continuousPointMode: mgrSpec.placementKind === "point",
      presetName: resolvedTarget.name,
      replaceInitialOnFirstPick: false,
    })
    setSelectedIds([])
    showToast(
      mgrSpec.placementKind === "point"
        ? `已在视口开启「${resolvedTarget.name}」点位放置`
        : isTwoPointFlyline
          ? `已在视口开启「${resolvedTarget.name}」起点→终点方向绘制`
          : `已在视口开启「${resolvedTarget.name}」路径绘制（双击或右键完成）`,
    )
  }

  function handlePlottingHoverPreview(worldPos: Vector) {
    if (!plottingAuthoring) return
    previewSceneTransient((current) =>
      applyPlottingAuthoringHoverPreview(current, plottingAuthoring, [
        worldPos[0],
        worldPos[1],
        worldPos[2],
      ]),
    )
  }

  function handlePlottingControlHandleDrag(
    nodeId: string,
    handleIndex: number,
    worldPos: Vector,
    commit: boolean,
  ) {
    const pt: [number, number, number] = [worldPos[0], worldPos[1], worldPos[2]]
    if (commit) {
      replaceScene(
        (current) => updatePlottingControlHandleWorld(current, nodeId, handleIndex, pt),
        "调整标绘方向与控制点",
      )
    } else {
      previewSceneTransient((current) =>
        updatePlottingControlHandleWorld(current, nodeId, handleIndex, pt),
      )
    }
  }

  function handlePlottingMidpointInsert(
    nodeId: string,
    afterIndex: number,
    worldPos: Vector,
  ): number | null {
    const pt: [number, number, number] = [worldPos[0], worldPos[1], worldPos[2]]
    let inserted: number | null = null
    replaceScene((current) => {
      const res = insertPlottingMidpointHandleWorld(current, nodeId, afterIndex, pt)
      if (!res) return current
      inserted = res.insertedIndex
      return res.nextScene
    }, "插入标绘控制点")
    return inserted
  }

  function handlePlottingPointPick(worldPos: Vector) {
    if (!plottingAuthoring) return
    const pt: [number, number, number] = [
      Number(worldPos[0].toFixed(3)),
      Number(worldPos[1].toFixed(3)),
      Number(worldPos[2].toFixed(3)),
    ]
    if (
      plottingAuthoring.placementKind === "point" &&
      plottingAuthoring.completionMode === "single-click"
    ) {
      const activeAuth = plottingAuthoring
      if (activeAuth.replaceInitialOnFirstPick) {
        replaceScene(
          (current) => placeInitialPointPlottingNode(current, activeAuth.targetNodeId, pt),
          "放置标绘点位",
          [activeAuth.targetNodeId],
        )
        if (activeAuth.continuousPointMode) {
          setPlottingAuthoring({ ...activeAuth, replaceInitialOnFirstPick: false })
        } else {
          setPlottingAuthoring(null)
          selectTwinTarget({ kind: "node", id: activeAuth.targetNodeId })
        }
        showToast("已放置标绘点位，可拖拽或旋转调整方向")
        return
      }

      const childSeed = newObjectId()
      let createdChildId: string | null = null
      replaceScene(
        (current) => {
          const added = addPlottingChildInstance(
            current,
            activeAuth.targetNodeId,
            () => childSeed,
            pt,
          )
          createdChildId = added.childNode?.id ?? null
          return added.nextScene
        },
        "放置标绘点位",
      )
      if (!activeAuth.continuousPointMode) {
        setPlottingAuthoring(null)
        selectTwinTarget({ kind: "node", id: createdChildId ?? activeAuth.targetNodeId })
      }
      if (createdChildId) {
        showToast("已放置标绘点位")
      }
      return
    }

    const nextPoints = [...plottingAuthoring.draftPoints, pt]
    if (
      plottingAuthoring.completionMode === "fixed-count" &&
      nextPoints.length >= plottingAuthoring.maxPoints
    ) {
      const completedState: PlottingAuthoringState = {
        ...plottingAuthoring,
        draftPoints: nextPoints.slice(0, plottingAuthoring.maxPoints),
      }
      const commitSeed = newObjectId()
      let seq = 0
      const check = validateAndCommitPlottingAuthoring(
        scene,
        completedState,
        () => `${commitSeed}-${++seq}`,
      )
      if (!check.ok) {
        showToast(check.error)
        return
      }
      replaceScene(
        (current) => {
          let innerSeq = 0
          const res = validateAndCommitPlottingAuthoring(
            current,
            completedState,
            () => `${commitSeed}-${++innerSeq}`,
          )
          return res.ok ? syncPlottingManagerPayloads(res.nextScene) : current
        },
        check.message,
        [completedState.targetNodeId],
      )
      setPlottingAuthoring(null)
      selectTwinTarget({ kind: "node", id: completedState.targetNodeId })
      showToast(check.message)
      return
    }

    if (nextPoints.length > plottingAuthoring.maxPoints) {
      showToast(`最多只能添加 ${plottingAuthoring.maxPoints} 个控制点`)
      return
    }
    setPlottingAuthoring({ ...plottingAuthoring, draftPoints: nextPoints })
  }

  function commitPlottingAuthoring() {
    if (!plottingAuthoring) return
    const commitSeed = newObjectId()
    let checkSeq = 0
    const check = validateAndCommitPlottingAuthoring(
      scene,
      plottingAuthoring,
      () => `${commitSeed}-${++checkSeq}`,
    )
    if (!check.ok) {
      showToast(check.error)
      appendLog("system", "warn", check.error)
      return
    }
    const activeAuth = plottingAuthoring
    replaceScene(
      (current) => {
        let innerSeq = 0
        const res = validateAndCommitPlottingAuthoring(
          current,
          activeAuth,
          () => `${commitSeed}-${++innerSeq}`,
        )
        return res.ok ? syncPlottingManagerPayloads(res.nextScene) : current
      },
      check.message,
      [activeAuth.targetNodeId],
    )
    setPlottingAuthoring(null)
    selectTwinTarget({ kind: "node", id: activeAuth.targetNodeId })
    showToast(check.message)
  }

  function handleAddShallowWaterProducer(targetId: string) {
    replaceScene(
      (current) => appendShallowWaterProducer(current, targetId, newObjectId).nextScene,
      "添加出水点",
    )
    showToast("已添加出水点")
  }

  function handlePatchSurfaceNodeById(
    targetId: string,
    patch: Record<string, unknown>,
    label = "更新地表属性",
  ) {
    if (!targetId) return
    const applyPatch = (current: EditableScene): EditableScene => {
      const matchedNode = (current.nodes ?? []).find(
        (n) => n.id === targetId || n.props?.sourceLayerId === targetId,
      )
      const layerId =
        typeof matchedNode?.props?.sourceLayerId === "string"
          ? matchedNode.props.sourceLayerId
          : targetId
      return {
        ...current,
        nodes: matchedNode
          ? (current.nodes ?? []).map((n) =>
              n.id === matchedNode.id ? { ...n, props: { ...n.props, ...patch } } : n,
            )
          : current.nodes,
        cuboids: current.cuboids.map((c) =>
          c.id === layerId ? { ...c, nodeExt: { ...c.nodeExt, ...patch } } : c,
        ),
      }
    }
    if (isEphemeralBrushToolPatch(patch)) {
      replaceSceneWithoutHistory(applyPatch)
      return
    }
    replaceScene(applyPatch, label)
  }

  function handlePatchSelectedSurfaceProps(
    patch: Record<string, unknown>,
    label = "更新地表属性",
  ) {
    const targetId =
      selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
        ? selectedTwinTarget.id
        : selectedIds[0]
    if (!targetId) return
    handlePatchSurfaceNodeById(targetId, patch, label)
  }

  function startMaterialPaintById(materialId: string) {
    const mat = (scene.materials ?? []).find((m) => m.id === materialId)
    if (!mat || isMaterialUnableToReplace(mat, scene.nodes)) return
    setSelectedTwinTarget({ kind: "material", id: mat.id })
    setActiveMaterialPaint({
      materialId: mat.id,
      materialName: mat.name,
      swatch: mat.pbr?.albedoColor ?? (mat.kind === "water" ? "#0ea5e9" : "#38bdf8"),
    })
    showToast(`已进入「${mat.name}」材质赋予模式，点击场景物体即可赋予（右键/Esc退出）`)
  }

  function applyMaterialToTwinTarget(materialId: string, targetId: string) {
    const mat = (scene.materials ?? []).find((m) => m.id === materialId)
    if (!mat) return
    if (isMaterialUnableToReplace(mat, scene.nodes)) {
      showToast("当前材质不支持赋予替换")
      return
    }
    const matchedNode = (scene.nodes ?? []).find(
      (n) => n.id === targetId || n.props?.sourceLayerId === targetId,
    )
    const matchedCuboid = scene.cuboids.find(
      (c) =>
        c.id === targetId ||
        (typeof matchedNode?.props?.sourceLayerId === "string" &&
          c.id === matchedNode.props.sourceLayerId),
    )
    if (matchedNode) {
      if (isSurfaceWaterTarget(matchedNode)) {
        showToast("当前选中物体不支持材质替换！")
        appendLog("system", "warn", "当前选中物体不支持材质替换！")
        return
      }
      if (matchedNode.kind === "transformGroup") {
        showToast("请在左侧图层中选择需要替换的材质")
        appendLog("system", "warn", "请在左侧图层中选择需要替换的材质")
        return
      }
      if (!isMaterialAssignableNode(matchedNode, scene.materials)) {
        showToast("当前选中物体没有材质可替换")
        appendLog("system", "warn", "当前选中物体没有材质可替换")
        return
      }
    }
    if (!matchedNode && !matchedCuboid) return
    const resolvedLayerId =
      matchedCuboid?.id ??
      (typeof matchedNode?.props?.sourceLayerId === "string"
        ? matchedNode.props.sourceLayerId
        : undefined)
    const targetName = matchedNode?.name ?? matchedCuboid?.name ?? targetId
    replaceScene(
      (current) => ({
        ...current,
        ...(current.nodes
          ? {
              nodes: current.nodes.map((n) =>
                matchedNode && n.id === matchedNode.id ? { ...n, materialId } : n,
              ),
            }
          : {}),
        cuboids: resolvedLayerId
          ? current.cuboids.map((c) =>
              c.id === resolvedLayerId ? { ...c, materialId } : c,
            )
          : current.cuboids,
      }),
      `赋予材质「${mat.name}」`,
    )
    showToast(`已为「${targetName}」赋予材质「${mat.name}」`)
    appendLog("dev", "info", `已为「${targetName}」(${targetId}) 赋予材质「${mat.name}」`)
  }

  function stationPickedNode() {
    const id = selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
      ? selectedTwinTarget.id : undefined
    const nodes = scene.nodes ?? []
    const selected = nodes.find(n => n.id === id || n.props?.sourceLayerId === id && id !== undefined)
    return pipeOwner(nodes, selected?.id) ?? selected
  }

  function openStationTool(tool: StationTool) {
    if (tool !== "pipe") {
      if (stationPipeDraft?.picking) setStationPipeDraft({ ...stationPipeDraft, picking: false })
      setStationTool(tool)
      return
    }
    if (stationPipeDraft) return
    setStationTool(null)
    const owner = pipeOwner(scene.nodes ?? [], stationPickedNode()?.id)
    const existing = readPipeNetwork(owner)
    const networkId = owner?.id ?? newObjectId()
    const network = existing ?? {
      name: uniqueLayerName(scene.nodes ?? [], "管网"),
      runs: [newPipeRun("main", "主管")],
    }
    const first = network.runs[0]
    setStationPipeDraft({
      networkId, network, runId: first.id, picking: !existing,
      error: typeof owner?.props?.stationPipeIssue === "string" ? owner.props.stationPipeIssue : undefined,
      planeY: first.points[0] ? nodeSpace(scene.nodes ?? [], networkId).toWorld(first.points[0])[1] : .45,
      gridStep: scene.sceneSettings?.grid?.step || .5,
      snap: scene.sceneSettings?.grid?.enabled ?? false,
    })
  }

  function addStationPipePoint(position: Vector | null, typed = false) {
    setStationPipeDraft(draft => {
      if (!draft) return draft
      if (!position || !isStationPoint(position)) return { ...draft, error: "未拾取到当前高程。请调整到俯视角度或输入坐标。" }
      const run = activePipeRun(draft)
      if (!run || run.points.length >= PIPE_MAX_POINTS) return { ...draft, error: "这一段管线的点数已达上限。" }
      const nodes = scene.nodes ?? []
      const space = nodeSpace(nodes, draft.networkId)
      const local = space.toLocal(position)
      if (draft.attachTo) {
        const parent = draft.network.runs.find(candidate => candidate.id === draft.attachTo)
        try {
          const line = pipeNetworkPoints(draft.network).get(draft.attachTo)
          const fit = parent && line ? closestPipeJunction(line, parent, local) : undefined
          if (!fit || fit.distance > Math.max(.65, (parent?.diameter ?? .3) * 2.5)) {
            return { ...draft, error: "请在主管直管段附近选择接点。" }
          }
          return { ...updatePipeRun(draft, { points: [fit.point], junction: fit.junction }), attachTo: undefined }
        } catch (cause) {
          return { ...draft, error: cause instanceof Error ? cause.message : "无法读取这个接点。" }
        }
      }
      let target = position
      let portLink: PipePort | undefined
      if (draft.snap && !typed) {
        const step = draft.gridStep
        target = [snapMetres(position[0], step), position[1], snapMetres(position[2], step)]
        let best = Math.min(1, step)
        for (const node of nodes) {
          if (node.visible === false || node.id === draft.networkId) continue
          const ports = stationPorts(node)
          if (!ports.length) continue
          const portSpace = nodeSpace(nodes, node.id)
          for (const [index,port] of ports.entries()) {
            const at = portSpace.toWorld(port.point)
            const distance = norm3(sub3(position, at))
            if (distance < best) {
              best = distance
              target = at
              portLink = isPipePortSource(node) ? { nodeId: node.id, name: port.name, index } : undefined
            }
          }
        }
      }
      const point = space.toLocal(target)
      const previous = run.points.at(run.endPort ? -2 : -1)
      if ((previous && norm3(sub3(point, previous)) < .02) ||
        (run.endPort && norm3(sub3(point, run.points.at(-1)!)) < .02)) {
        return { ...draft, error: "选点与上一点重合，请调整坐标或网格步长。" }
      }
      if (run.endPort) {
        return updatePipeRun(draft, { points: [...run.points.slice(0, -1), point, run.points.at(-1)!] })
      }
      return updatePipeRun(draft, {
        points: [...run.points, point],
        ...(portLink && (run.points.length ? { endPort: portLink } : { startPort: portLink })),
      })
    })
  }

  function saveStationPipe() {
    const draft = stationPipeDraft
    if (!draft) return
    const partId = newObjectId()
    const apply = (current: EditableScene) => {
      let index = 0
      return {
        ...current,
        nodes: withPipeNetwork(current.nodes ?? [], draft.networkId, draft.network, () => partId + "-" + ++index),
        materials: current.materials?.some(mat => mat.id === STATION_PIPE_STEEL.id)
          ? current.materials : [...(current.materials ?? []), STATION_PIPE_STEEL],
      }
    }
    try {
      apply(scene)
      replaceScene(apply, "保存参数化管网", [])
      setSelectedTwinTarget({ kind: "node", id: draft.networkId })
      setStationPipeDraft(null)
      showToast("管网已保存")
    } catch (cause) {
      setStationPipeDraft({ ...draft, error: cause instanceof Error ? cause.message : "无法生成管网。" })
    }
  }

  function saveStationPosition(edit: StationPositionEdit) {
    const apply = (current: EditableScene): EditableScene => {
      let nodes = current.nodes ?? []
      let cuboids = current.cuboids
      if (edit.nodeId) {
        nodes = nodes.map(node => {
          if (node.id !== edit.nodeId) return node
          const props = edit.addPort ? { ...node.props, ...stationPortProps([...stationPorts(node), edit.addPort]) } : node.props
          const layerId = typeof node.props?.sourceLayerId === "string" ? node.props.sourceLayerId : undefined
          if (layerId && edit.position) cuboids = cuboids.map(layer => layer.id === layerId ? { ...layer, center: edit.position! } : layer)
          return { ...node, position: edit.position ?? node.position, scale: edit.scale ?? node.scale, props }
        })
      }
      if (edit.nodeId && edit.align) {
        const { sourcePort, targetId, targetPort } = edit.align
        const aligned = repositionPort(nodes, edit.nodeId, sourcePort, targetId, targetPort)
        nodes = nodes.map(node => node.id === aligned.id ? { ...node, position: aligned.position } : node)
        const node = nodes.find(item => item.id === aligned.id)
        if (node?.props?.sourceLayerId) cuboids = cuboids.map(layer => layer.id === node.props?.sourceLayerId
          ? { ...layer, center: aligned.position } : layer)
      }
      return { ...current, nodes, cuboids, sceneSettings: {
        ...current.sceneSettings, grid: { enabled: edit.showGrid, step: edit.step, size: edit.gridSize },
      } }
    }
    try {
      const checked = apply({
        ...scene,
        cuboids: [...scene.cuboids],
        nodes: scene.nodes ? [...scene.nodes] : undefined,
      })
      if (!checked) return
      replaceScene(apply, "设置米制网格与接口")
      setStationTool(null)
      showToast(edit.align ? "接口位置已对齐" : "尺寸与吸附已更新")
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "无法对齐接口")
    }
  }

  function addPreset(
    preset: ComponentPreset,
    explicitCenter?: Vector,
    sourceTheme?: ComponentPresetTheme,
    hitTargetId?: string,
    options?: { continuousPlacement?: boolean },
  ) {
    if (board && preset.controlTemplate) {
      void handleAddControlTemplate(preset, explicitCenter)
      return
    }
    if (atCapacity) return
    const is3DModelPreset = preset.category === "3d" && !isWhaleTwinPreset(preset.id)
    if (board && is3DModelPreset) {
      setError("二维看板图层不能直接添加 3D 模型，请先进入鲸孪生组件的 3D 模型图层")
      return
    }
    if (!board && !is3DModelPreset) {
      setError("二维组件请退出 3D 编辑后添加到看板图层")
      return
    }
    if (!board && is3DModelPreset) {
      const twinPreset = preset as Partial<Twin3DPreset>
      if (STATION_ASSET_PRESETS.some(item => item.id === preset.id)) {
        const gridStep = scene.sceneSettings?.grid?.enabled ? scene.sceneSettings.grid.step : undefined
        const point: Vector = explicitCenter ?? [scene.camera?.target[0] ?? 0, 0, scene.camera?.target[2] ?? 0]
        const position: Vector = gridStep && gridStep > 0
          ? [snapMetres(point[0], gridStep), point[1], snapMetres(point[2], gridStep)] : point
        const model = createStationAssetNode(newObjectId(), preset.id, position, uniqueLayerName(scene.nodes ?? [], preset.name))
        if (!model) return
        replaceScene(current => ({ ...current, nodes: [...(current.nodes ?? []), model] }), "添加场站模型", [])
        setSelectedTwinTarget({ kind: "node", id: model.id })
        setModelViewportTool("none")
        showToast("已添加「" + model.name + "」")
        return
      }
      if (isTwinSurfacePresetId(preset.id)) {
        if (modelViewportTool === "library-add") {
          setModelViewportTool("none")
        }
        insertTwinSurfacePreset(twinPreset as Twin3DPreset, explicitCenter)
        return
      }
      if (isVegetationCatalogPreset(twinPreset)) {
        const idSeed = newObjectId()
        let checkSeq = 0
        const dropPoint = explicitCenter
          ? ([explicitCenter[0], explicitCenter[1], explicitCenter[2]] as [number, number, number])
          : undefined
        const previewRes = ensureVegetationSpeciesBrush({
          scene,
          preset: twinPreset as Twin3DPreset,
          makeId: () => `${idSeed}-${++checkSeq}`,
          ...(dropPoint ? { initialPoint: dropPoint } : {}),
        })
        if (previewRes.reusedExistingSpecies) {
          if (dropPoint) {
            replaceScene(
              (current) => {
                let innerSeq = 0
                return ensureVegetationSpeciesBrush({
                  scene: current,
                  preset: twinPreset as Twin3DPreset,
                  makeId: () => `${idSeed}-${++innerSeq}`,
                  initialPoint: dropPoint,
                }).nextScene
              },
              `种植植被「${preset.name}」`,
              [previewRes.brushLayerId],
            )
          }
          setSelectedTwinTarget({ kind: "node", id: previewRes.brushNode.id })
          setSelectedIds([previewRes.brushLayerId])
          setModelViewportTool("vegetation-add")
          showToast(`已选中植被笔刷「${previewRes.brushNode.name}」`)
          return
        }
        replaceScene(
          (current) => {
            let innerSeq = 0
            return ensureVegetationSpeciesBrush({
              scene: current,
              preset: twinPreset as Twin3DPreset,
              makeId: () => `${idSeed}-${++innerSeq}`,
              ...(dropPoint ? { initialPoint: dropPoint } : {}),
            }).nextScene
          },
          `添加植被笔刷「${preset.name}」`,
          [previewRes.brushLayerId],
        )
        setSelectedTwinTarget({ kind: "node", id: previewRes.brushNode.id })
        setSelectedIds([previewRes.brushLayerId])
        setModelViewportTool("vegetation-add")
        showToast(
          dropPoint
            ? `已添加并种植「${preset.name}」，可继续点击或切换笔刷模式绘制`
            : `已添加植被笔刷「${preset.name}」，点击场景放置或切换笔刷模式绘制`,
        )
        appendLog("dev", "info", `已添加植被笔刷「${preset.name}」(${preset.id})`)
        return
      }
      if (isRailEnclosureCatalogPreset(twinPreset)) {
        const railSize = presetSizeForView(preset, false)
        const idSeed = newObjectId()
        let checkSeq = 0
        const previewRes = createRailEnclosureFromPreset({
          scene,
          preset: twinPreset as Twin3DPreset,
          size: railSize,
          makeId: () => `${idSeed}-${++checkSeq}`,
          attachToModelsFolder: (nodes, node) => attachNodeToRoleFolder(nodes, node, "models"),
        })
        replaceScene(
          (current) => {
            let innerSeq = 0
            return createRailEnclosureFromPreset({
              scene: current,
              preset: twinPreset as Twin3DPreset,
              size: railSize,
              makeId: () => `${idSeed}-${++innerSeq}`,
              attachToModelsFolder: (nodes, node) => attachNodeToRoleFolder(nodes, node, "models"),
            }).nextScene
          },
          `添加圈地「${preset.name}」`,
        )
        setSelectedTwinTarget({ kind: "node", id: previewRes.enclosureNode.id })
        setSelectedIds([previewRes.enclosureNode.id])
        setActiveModelPathId(previewRes.enclosureNode.id)
        setModelViewportTool("library-path")
        showToast(`已进入「${preset.name}」绘制模式，点击场景添加控制点，点击「完成」结束`)
        appendLog("dev", "info", `已添加圈地「${preset.name}」(${preset.id})`)
        return
      }
      if (twinPreset.subCategory === "AI建模" && twinPreset.assetUrl) {
        const aiAssetUrl = twinPreset.assetUrl
        const aiSize = presetSizeForView(preset, false)
        const aiFileName =
          aiAssetUrl.split("/").pop()?.trim() || `${preset.name}.glb`
        const modelId = newObjectId()
        const idSeed = newObjectId()
        const dropCenter: Vector | undefined = explicitCenter
          ? [explicitCenter[0], explicitCenter[1], explicitCenter[2]]
          : undefined
        let previewSeq = 0
        const previewRes = applyImportedModelToScene({
          fileName: aiFileName,
          assetUrl: aiAssetUrl,
          modelId,
          isTwinEditMode: true,
          currentScene: scene,
          makeId: () => `${idSeed}-${++previewSeq}`,
          customName: preset.name,
          placeAtOrigin: !dropCenter,
          explicitCenter: dropCenter,
          defaultSize: aiSize,
        })
        replaceScene(
          (current) => {
            let innerSeq = 0
            return applyImportedModelToScene({
              fileName: aiFileName,
              assetUrl: aiAssetUrl,
              modelId,
              isTwinEditMode: true,
              currentScene: current,
              makeId: () => `${idSeed}-${++innerSeq}`,
              customName: preset.name,
              placeAtOrigin: !dropCenter,
              explicitCenter: dropCenter,
              defaultSize: aiSize,
            }).nextScene
          },
          `导入示例模型「${preset.name}」`,
          [previewRes.modelLayer.id],
        )
        setSelectedTwinTarget({ kind: "node", id: previewRes.modelNode.id })
        setSelectedIds([previewRes.modelLayer.id])
        setModelViewportTool("none")
        void hydrateModelGlbMaterialsAsync(
          previewRes.modelNode.id,
          aiAssetUrl,
          preset.id,
        )
        const isBuiltInDemo = Boolean(twinPreset.nodeProps?.aiSampleKind)
        showToast(
          isBuiltInDemo
            ? `已导入示例模型「${preset.name}」`
            : `已添加AI模型「${preset.name}」`,
        )
        appendLog("dev", "info", `已添加 AI 建模场景模型「${preset.name}」(${preset.id})`)
        return
      }
      if (isLibraryModelCatalogPreset(twinPreset)) {
        const libSize = presetSizeForView(preset, false)
        const originAtBase = isOriginAtBaseLibraryPreset(twinPreset)
        const libCenter = resolveLibraryModelSpawnCenter({
          size: libSize,
          explicitCenter,
          placedCenter: explicitCenter ? [0, 0, 0] : placeLayer3D(scene.cuboids, libSize),
          originAtBase,
        })
        const idSeed = newObjectId()
        let checkSeq = 0
        const previewRes = createLibraryModelFromPreset({
          scene,
          preset: twinPreset as Twin3DPreset,
          center: libCenter,
          size: libSize,
          makeId: () => `${idSeed}-${++checkSeq}`,
          attachToModelsFolder: (nodes, node) => attachNodeToRoleFolder(nodes, node, "models"),
        })
        const enterContinuousPlacement =
          Boolean(options?.continuousPlacement) && explicitCenter === undefined
        replaceScene(
          (current) => {
            let innerSeq = 0
            const created = createLibraryModelFromPreset({
              scene: current,
              preset: twinPreset as Twin3DPreset,
              center: libCenter,
              size: libSize,
              makeId: () => `${idSeed}-${++innerSeq}`,
              attachToModelsFolder: (nodes, node) => attachNodeToRoleFolder(nodes, node, "models"),
            }).nextScene
            return applyMacroLibraryCameraFraming({
              scene: created,
              center: libCenter,
              size: libSize,
            })
          },
          `添加库模型「${preset.name}」`,
          enterContinuousPlacement ? [] : [previewRes.pieceLayer.id],
        )
        if (enterContinuousPlacement) {
          setSelectedTwinTarget({ kind: "node", id: previewRes.managerNode.id })
          setSelectedIds([])
          setModelViewportTool("library-add")
        } else {
          // Shanhaibi 1:1 parity: double-click / drag-drop adds ONE instance and selects it
          // with the transform gizmo ready — never traps the user in continuous placement mode
          // where the next canvas click spawns a second stray model.
          setSelectedTwinTarget({ kind: "node", id: previewRes.pieceNode.id })
          setSelectedIds([previewRes.pieceLayer.id])
          setModelViewportTool("none")
        }
        const placedModelUrl =
          typeof previewRes.managerNode.props?.modelUrl === "string"
            ? previewRes.managerNode.props.modelUrl.trim()
            : ""
        const placedSubtreeHasMaterials = (previewRes.nextScene.nodes ?? []).some(
          (n) =>
            (n.id === previewRes.pieceNode.id ||
              n.props?.gltfRootId === previewRes.pieceNode.id) &&
            (Boolean(n.materialId) ||
              (Array.isArray(n.props?.boundMaterialIds) &&
                (n.props.boundMaterialIds as unknown[]).length > 0)),
        )
        const hadStaticMaterials =
          (previewRes.nextScene.materials?.length ?? 0) > (scene.materials?.length ?? 0) ||
          placedSubtreeHasMaterials
        if (placedModelUrl && !hadStaticMaterials) {
          void hydrateModelGlbMaterialsAsync(
            previewRes.pieceNode.id,
            placedModelUrl,
            preset.id,
          )
        }
        showToast(
          enterContinuousPlacement
            ? `已添加库模型「${preset.name}」，点击场景可继续放置实例`
            : `已添加库模型「${preset.name}」`,
        )
        appendLog("dev", "info", `已添加库模型「${preset.name}」(${preset.id})`)
        return
      }
      if (modelViewportTool === "library-add") {
        setModelViewportTool("none")
      }
      if (twinPreset.itemKind === "material") {
        if (preset.id === "3d-mat-ao-region" || twinPreset.materialPreset?.kind === "aoRegion") {
          const aoRegion = twinPreset.materialPreset?.aoRegion as
            | { size?: unknown; intensity?: unknown; radius?: unknown }
            | undefined
          const size: Vector =
            Array.isArray(aoRegion?.size) && aoRegion.size.length === 3
              ? [Number(aoRegion.size[0]), Number(aoRegion.size[1]), Number(aoRegion.size[2])]
              : [100, 100, 100]
          const center: Vector = explicitCenter
            ? [
                clamp(explicitCenter[0], -10_000, 10_000),
                clamp(explicitCenter[1], -10_000, 10_000),
                clamp(explicitCenter[2], -10_000, 10_000),
              ]
            : [0, 0, 0]
          const aoPreset: Twin3DPreset = {
            ...(twinPreset as Twin3DPreset),
            nodeKind: "primitive",
            nodeProps: {
              ...twinPreset.nodeProps,
              kitPieceType: "ao-region",
              size,
              intensity: typeof aoRegion?.intensity === "number" ? aoRegion.intensity : 1.0,
              radius: typeof aoRegion?.radius === "number" ? aoRegion.radius : 2.0,
            },
          }
          const idPool = [newObjectId(), newObjectId(), newObjectId()]
          const runBuild = (targetScene: EditableScene) => {
            let cursor = 0
            return buildTwinFxOrSceneCreationResult({
              scene: targetScene,
              preset: aoPreset,
              selectedTwinTarget,
              selectedIds,
              size,
              center,
              interactiveClick: explicitCenter === undefined,
              defaultCameraPose: createDefaultTwinCamera().pose ?? {
                position: [11, 8.5, 13],
                target: [0, 0.7, 0],
              },
              makeId: () => {
                const id = idPool[cursor] ?? newObjectId()
                cursor += 1
                return id
              },
              buildLayer: ({ id, name: lName, center: lCenter, size: lSize, materialId, nodeExt }) => ({
                id,
                name: lName,
                category: preset.category,
                presetId: preset.id,
                center: lCenter,
                size: lSize,
                color: [...preset.defaultColor],
                ...(materialId ? { materialId } : {}),
                nodeKind: "primitive",
                nodeExt,
              }),
            })
          }
          const previewRes = runBuild(scene)
          if (previewRes.ok) {
            replaceScene(
              (current) => {
                const committed = runBuild(current)
                return committed.ok ? committed.nextScene : current
              },
              previewRes.message,
              previewRes.selectedLayerIds,
            )
            setSelectedTwinTarget(previewRes.selectedTwinTarget)
            setTwinSubTab("scene")
            setActiveMaterialPaint(null)
            showToast(previewRes.message)
            appendLog("dev", "info", `${previewRes.message} (${preset.id})`)
            return
          }
        }

        const matId = `mat-${newObjectId()}`
        const existingNames = new Set((scene.materials ?? []).map((m) => m.name))
        let matName = preset.name
        let suffix = 2
        while (existingNames.has(matName)) {
          matName = `${preset.name} ${suffix}`
          suffix += 1
        }
        const newMat: TwinMaterialDef = {
          id: matId,
          name: matName,
          kind: (twinPreset.materialPreset?.kind ?? "pbr") as TwinMaterialKind,
          ...(twinPreset.materialPreset?.pbr
            ? { pbr: structuredClone(twinPreset.materialPreset.pbr) as TwinMaterialDef["pbr"] }
            : {}),
          ...(twinPreset.materialPreset?.water
            ? { water: structuredClone(twinPreset.materialPreset.water) as TwinMaterialDef["water"] }
            : {}),
          ...(twinPreset.materialPreset?.aoRegion
            ? { aoRegion: structuredClone(twinPreset.materialPreset.aoRegion) as TwinMaterialDef["aoRegion"] }
            : {}),
        }

        const isDecalPreset =
          twinPreset.subCategory === "贴花" || Boolean(twinPreset.tags?.includes("贴花"))
        if (isDecalPreset) {
          const decalMat: TwinMaterialDef = {
            ...newMat,
            props: {
              ...newMat.props,
              isDecalMaterial: true,
              unableReplace: true,
            },
          }
          const decalNodeId = `node-${newObjectId()}`
          const layerId = newObjectId()
          const existingNodeNames = new Set((scene.nodes ?? []).map((n) => n.name))
          let decalName = preset.name
          let decalSuffix = 2
          while (existingNodeNames.has(decalName)) {
            decalName = `${preset.name} ${decalSuffix}`
            decalSuffix += 1
          }
          const rawPos = explicitCenter
            ? [
                clamp(explicitCenter[0], -10_000, 10_000),
                0.03,
                clamp(explicitCenter[2], -10_000, 10_000),
              ]
            : placeLayer3D(scene.cuboids, [3, 0.05, 3])
          const decalPos: [number, number, number] = [rawPos[0], 0.03, rawPos[2]]
          const decalOpacityPct = Math.round(
            clamp((decalMat.pbr?.alpha ?? 1) * 100, 0, 100),
          )
          const decalNode: TwinSceneNode = {
            id: decalNodeId,
            name: decalName,
            kind: "primitive",
            visible: true,
            selectable: true,
            castShadows: false,
            receiveShadows: true,
            opacity: decalOpacityPct / 100,
            materialId: matId,
            position: decalPos,
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            props: {
              kitPieceType: "decal",
              sourceLayerId: layerId,
              shape: "plane",
              radius: 1.5,
              width: 3,
              height: 0.05,
              depth: 3,
              subdivisions: 1,
              targetMeshId: "",
              decalTextureUrl: decalMat.pbr?.albedoTextureUrl ?? "",
              decalNormalTextureUrl: decalMat.pbr?.normalTextureUrl ?? "",
              decalOpacity: decalOpacityPct,
              showSideStretch: true,
              helperColor: "#ffee00",
            },
          }
          const decalLayer: EditableLayer = {
            id: layerId,
            name: decalName,
            category: preset.category,
            presetId: preset.id,
            center: decalPos,
            size: [3, 0.05, 3],
            color: [...preset.defaultColor],
            materialId: matId,
            nodeKind: "primitive",
            nodeExt: { kitPieceType: "decal" },
          }
          replaceScene(
            (current) => {
              const attached = attachNodeToRoleFolderCore(
                current.nodes ?? [],
                decalNode,
                "decals",
                true,
              )
              return {
                ...current,
                materials: [...(current.materials ?? []), decalMat],
                nodes: attached.nodes,
                cuboids: [...current.cuboids, decalLayer],
              }
            },
            `添加贴花「${decalName}」`,
            [layerId],
          )
          setSelectedTwinTarget({ kind: "node", id: decalNodeId })
          setActiveMaterialPaint(null)
          showToast(`已添加贴花「${decalName}」`)
          appendLog("dev", "info", `已添加 3D 贴花「${decalName}」(${preset.id})`)
          return
        }

        const findCandidateNode = (candidateId: string | undefined) =>
          candidateId
            ? (scene.nodes ?? []).find(
                (n) => n.id === candidateId || n.props?.sourceLayerId === candidateId,
              )
            : undefined
        const hitNode = findCandidateNode(hitTargetId)
        const selectedNodeForGuard =
          selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
            ? findCandidateNode(selectedTwinTarget.id)
            : undefined
        const selectedMatForGuard =
          selectedTwinTarget?.kind === "material"
            ? (scene.materials ?? []).find((m) => m.id === selectedTwinTarget.id)
            : undefined
        const guardNode = hitNode ?? selectedNodeForGuard
        const isSelectedMatBoundToWater =
          Boolean(selectedMatForGuard) &&
          (isSurfaceWaterTarget(undefined, selectedMatForGuard) ||
            isMaterialUnableToReplace(selectedMatForGuard, scene.nodes) ||
            (scene.nodes ?? []).some(
              (n) => n.materialId === selectedMatForGuard?.id && isSurfaceWaterTarget(n),
            ))
        if (isSurfaceWaterTarget(guardNode) || (!hitNode && isSelectedMatBoundToWater)) {
          showToast("当前选中物体不支持材质替换！")
          appendLog("system", "warn", "当前选中物体不支持材质替换！")
          return
        }

        if (guardNode && isTerrainBrushMaterialTarget(guardNode)) {
          const isTerrainChildLayer = guardNode.props?.kitPieceType === "terrain-material-layer"
          const terrainLayerContainer = isTerrainChildLayer
            ? (scene.nodes ?? []).find((n) => n.id === guardNode.parentId) ?? guardNode
            : guardNode.props?.kitPieceType === "pbr-material-proxy"
              ? guardNode
              : (scene.nodes ?? []).find(
                  (n) =>
                    n.parentId === guardNode.id &&
                    n.props?.kitPieceType === "pbr-material-proxy",
                ) ?? guardNode
          if (isTerrainChildLayer) {
            const oldProxyMatId =
              typeof guardNode.props?.proxyMaterialId === "string"
                ? guardNode.props.proxyMaterialId
                : undefined
            replaceScene(
              (current) => ({
                ...current,
                materials: [
                  ...(current.materials ?? []).filter((m) => m.id !== oldProxyMatId),
                  newMat,
                ],
                nodes: (current.nodes ?? []).map((n) =>
                  n.id === guardNode.id
                    ? {
                        ...n,
                        name: matName,
                        props: {
                          ...n.props,
                          proxyMaterialId: matId,
                          "albedo-texture": newMat.pbr?.albedoTextureUrl ?? "",
                          "bump-texture": newMat.pbr?.normalTextureUrl ?? "",
                        },
                      }
                    : n,
                ),
              }),
              `替换地形材质层「${matName}」`,
              [],
            )
            setSelectedTwinTarget({ kind: "node", id: guardNode.id })
            setActiveMaterialPaint(null)
            showToast(`已替换地形材质层为「${matName}」`)
            return
          }
          const existingTerrainLayers = (scene.nodes ?? []).filter(
            (n) =>
              n.parentId === terrainLayerContainer.id &&
              n.props?.kitPieceType === "terrain-material-layer",
          )
          if (existingTerrainLayers.length >= 32) {
            showToast("已达到最大材质数量限制")
            appendLog("system", "warn", "已达到最大材质数量限制")
            return
          }
          const newLayerNodeId = `node-${newObjectId()}`
          const terrainLayerNode: TwinSceneNode = {
            id: newLayerNodeId,
            name: matName,
            kind: "transformGroup",
            parentId: terrainLayerContainer.id,
            visible: true,
            selectable: true,
            position: [0, 0, 0],
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            props: {
              kitPieceType: "terrain-material-layer",
              proxyMaterialId: matId,
              "albedo-texture": newMat.pbr?.albedoTextureUrl ?? "",
              "bump-texture": newMat.pbr?.normalTextureUrl ?? "",
              "texture-uvScale": [1, 1],
            },
          }
          replaceScene(
            (current) => ({
              ...current,
              materials: [...(current.materials ?? []), newMat],
              nodes: [
                ...(current.nodes ?? []).map((n) =>
                  n.id === terrainLayerContainer.id
                    ? { ...n, children: [...(n.children ?? []), newLayerNodeId] }
                    : n,
                ),
                terrainLayerNode,
              ],
            }),
            `添加地形材质层「${matName}」`,
            [],
          )
          setSelectedTwinTarget({ kind: "node", id: newLayerNodeId })
          setActiveMaterialPaint(null)
          showToast(`已向「${terrainLayerContainer.name}」添加材质层「${matName}」`)
          return
        }

        const resolveTarget = (candidateId: string | undefined) => {
          if (!candidateId) return null
          const matchedNode = (scene.nodes ?? []).find(
            (n) => n.id === candidateId || n.props?.sourceLayerId === candidateId,
          )
          const matchedCuboid = scene.cuboids.find(
            (c) =>
              c.id === candidateId ||
              (typeof matchedNode?.props?.sourceLayerId === "string" &&
                c.id === matchedNode.props.sourceLayerId),
          )
          if (matchedNode && !isMaterialAssignableNode(matchedNode, scene.materials)) {
            return null
          }
          if (!matchedNode && !matchedCuboid) return null
          return {
            nodeId: matchedNode?.id,
            layerId:
              matchedCuboid?.id ??
              (typeof matchedNode?.props?.sourceLayerId === "string"
                ? matchedNode.props.sourceLayerId
                : undefined),
            name: matchedNode?.name ?? matchedCuboid?.name ?? candidateId,
          }
        }

        const hitResolved = resolveTarget(hitTargetId)
        const selectedCandidate =
          selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid"
            ? selectedTwinTarget.id
            : selectedTwinTarget?.kind === "material"
              ? lastSelectedMeshNodeIdRef.current ?? undefined
              : undefined
        const resolvedTarget = hitResolved ?? resolveTarget(selectedCandidate)

        replaceScene(
          (current) => ({
            ...current,
            materials: [...(current.materials ?? []), newMat],
            ...(resolvedTarget
              ? {
                  nodes: current.nodes?.map((n) =>
                    resolvedTarget.nodeId && n.id === resolvedTarget.nodeId
                      ? { ...n, materialId: matId }
                      : n,
                  ),
                  cuboids: resolvedTarget.layerId
                    ? current.cuboids.map((c) =>
                        c.id === resolvedTarget.layerId ? { ...c, materialId: matId } : c,
                      )
                    : current.cuboids,
                }
              : {}),
          }),
          `添加材质预设「${matName}」`,
          [],
        )
        setSelectedTwinTarget({ kind: "material", id: matId })
        if (hitResolved) {
          setActiveMaterialPaint(null)
          showToast(`已将材质「${matName}」赋予「${hitResolved.name}」`)
        } else {
          setActiveMaterialPaint({
            materialId: matId,
            materialName: matName,
            swatch: newMat.pbr?.albedoColor ?? (newMat.kind === "water" ? "#0ea5e9" : "#38bdf8"),
          })
          showToast(
            resolvedTarget
              ? `已添加材质「${matName}」并赋予「${resolvedTarget.name}」，点击场景物体可继续赋予（右键/Esc退出）`
              : `已添加材质「${matName}」，点击场景物体即可赋予（右键/Esc退出）`,
          )
        }
        appendLog("dev", "info", `已添加 3D 材质预设「${matName}」(${preset.id})`)
        return
      }
      if (twinPreset.itemKind === "sky") {
        const hdriUrl = twinPreset.assetUrl
        replaceScene(
          (current) => {
            const baseSky = current.sky ?? createDefaultTwinSkySettings()
            return {
              ...current,
              sky: {
                ...baseSky,
                type: "static",
                hdriUrl: hdriUrl ?? baseSky.hdriUrl,
                ibl: {
                  ...baseSky.ibl,
                  source: hdriUrl ? "url" : baseSky.ibl?.source ?? "sky",
                  url: hdriUrl ?? baseSky.ibl?.url,
                },
              },
            }
          },
          `应用天空预设「${preset.name}」`,
          [],
        )
        setSelectedTwinTarget({ kind: "sky" })
        showToast(`已应用天空预设「${preset.name}」`)
        appendLog("dev", "info", `已应用 3D 天空预设「${preset.name}」(${preset.id})`)
        return
      }
      if (isTwinFxOrScenePreset(twinPreset)) {
        const effectiveTarget: TwinSelectedTarget =
          hitTargetId?.startsWith("__cam__:")
            ? { kind: "camera", id: hitTargetId.slice("__cam__:".length) }
            : hitTargetId
              ? { kind: "node", id: hitTargetId }
              : selectedTwinTarget
        const size = presetSizeForView(preset, false)
        const isAoPreset = twinPreset.nodeProps?.kitPieceType === "ao-region"
        const preserveSurfaceY =
          isAoPreset ||
          twinPreset.nodeKind === "spotLight" ||
          twinPreset.nodeKind === "pointLight" ||
          twinPreset.itemKind === "camera"
        const center: Vector = explicitCenter
          ? [
              clamp(explicitCenter[0], -10_000, 10_000),
              preserveSurfaceY
                ? clamp(explicitCenter[1], -10_000, 10_000)
                : Number((size[1] / 2).toFixed(2)),
              clamp(explicitCenter[2], -10_000, 10_000),
            ]
          : isAoPreset
            ? [0, 0, 0]
            : placeLayer3D(scene.cuboids, size)
        const idPool = [newObjectId(), newObjectId(), newObjectId()]
        const runBuild = (targetScene: EditableScene) => {
          let cursor = 0
          return buildTwinFxOrSceneCreationResult({
            scene: targetScene,
            preset: preset as Twin3DPreset,
            selectedTwinTarget: effectiveTarget,
            selectedIds,
            size,
            center,
            interactiveClick: explicitCenter === undefined && !hitTargetId,
            defaultCameraPose: createDefaultTwinCamera().pose ?? {
              position: [11, 8.5, 13],
              target: [0, 0.7, 0],
            },
            makeId: () => {
              const id = idPool[cursor] ?? newObjectId()
              cursor += 1
              return id
            },
            buildLayer: ({ id, name: lName, center: lCenter, size: lSize, materialId, nodeExt }) => ({
              id,
              name: lName,
              category: preset.category,
              presetId: preset.id,
              center: lCenter,
              size: lSize,
              color: [...preset.defaultColor],
              ...(materialId ? { materialId } : {}),
              nodeKind: twinPreset.nodeKind,
              nodeExt,
            }),
          })
        }
        const previewRes = runBuild(scene)
        if (!previewRes.ok) {
          showToast(previewRes.error)
          appendLog("system", "warn", previewRes.error)
          return
        }
        if (previewRes.pathAuthoring?.isNewDraft) {
          pathAnimPreDraftRef.current = {
            pathId: previewRes.pathAuthoring.id,
            isNewDraft: true,
            parentTarget: effectiveTarget,
            sceneSnapshot: scene,
            label: previewRes.message,
          }
          replaceSceneWithoutHistory((current) => {
            const committed = runBuild(current)
            return committed.ok ? committed.nextScene : current
          })
          setSelectedTwinTarget(previewRes.selectedTwinTarget)
          setPathAuthoring(previewRes.pathAuthoring)
          setParticleAuthoring(previewRes.particleAuthoring ?? null)
          showToast(previewRes.message)
          appendLog("dev", "info", `${previewRes.message} (${preset.id})`)
          return
        }
        replaceScene(
          (current) => {
            const committed = runBuild(current)
            return committed.ok ? committed.nextScene : current
          },
          previewRes.message,
          previewRes.selectedLayerIds,
        )
        setSelectedTwinTarget(previewRes.selectedTwinTarget)
        setPathAuthoring(previewRes.pathAuthoring ?? null)
        setParticleAuthoring(previewRes.particleAuthoring ?? null)
        showToast(previewRes.message)
        appendLog("dev", "info", `${previewRes.message} (${preset.id})`)
        return
      }
      if (twinPreset.itemKind === "camera") {
        const camId = `cam-${newObjectId()}`
        const camKind = (twinPreset.cameraPreset?.kind as TwinCameraKind) ?? "arcRotate"
        const defaultCam = createDefaultTwinCamera()
        const basePose =
          scene.camera ?? defaultCam.pose ?? { position: [11, 8.5, 13], target: [0, 0.7, 0] }
        const newCam: TwinCameraDef = {
          ...defaultCam,
          id: camId,
          name: preset.name,
          kind: camKind,
          pose: resolveInitialCameraPose(basePose, camKind),
          ...(twinPreset.cameraPreset?.presetAvatar
            ? { presetAvatar: twinPreset.cameraPreset.presetAvatar }
            : {}),
        }
        replaceScene(
          (current) => ({
            ...current,
            cameras: [...(current.cameras ?? [createDefaultTwinCamera()]), newCam],
            sceneSettings: {
              ...(current.sceneSettings ?? createDefaultTwinSceneSettings()),
              mainCameraId: camId,
            },
          }),
          `添加相机「${preset.name}」`,
          [],
        )
        setSelectedTwinTarget({ kind: "camera", id: camId })
        showToast(`已添加相机「${preset.name}」`)
        appendLog("dev", "info", `已添加 3D 相机「${preset.name}」(${preset.id})`)
        return
      }
      if (twinPreset.nodeKind === "panorama") {
        const panoId = `pano-${newObjectId()}`
        const panoName = preset.name
        replaceScene(
          (current) => {
            const followCamId =
              current.sceneSettings?.mainCameraId ?? current.cameras?.[0]?.id ?? "cam-main"
            const newNode: TwinSceneNode = {
              id: panoId,
              name: panoName,
              kind: "panorama",
              visible: true,
              selectable: true,
              highlightOnPick: false,
              position: [0, 0, 0],
              rotationDeg: [0, 0, 0],
              scale: [1, 1, 1],
              props: {
                ...twinPreset.nodeProps,
                followCameraId: followCamId,
                "follow-camera": followCamId,
              },
            }
            const routed = attachNodeToRoleFolder(
              current.nodes ?? [],
              newNode,
              "panorama",
              true,
            )
            return {
              ...current,
              nodes: routed.nodes,
            }
          },
          `添加全景天空「${panoName}」`,
          [],
        )
        setSelectedTwinTarget({ kind: "node", id: panoId })
        setSelectedIds([])
        showToast("模板添加完成！")
        appendLog("dev", "info", `已添加全景天空「${panoName}」(${preset.id})`)
        return
      }
      if (twinPreset.twinCategory === "marker") {
        const plotSeed = newObjectId()
        let checkSeq = 0
        const previewRes = buildTwinPlottingCreationResult(
          scene,
          twinPreset,
          () => `${plotSeed}-${++checkSeq}`,
          explicitCenter as [number, number, number] | undefined,
        )
        const activeAuthoring = explicitCenter !== undefined ? null : previewRes.plottingAuthoring
        replaceScene(
          (current) => {
            let innerSeq = 0
            return buildTwinPlottingCreationResult(
              current,
              twinPreset,
              () => `${plotSeed}-${++innerSeq}`,
              explicitCenter as [number, number, number] | undefined,
            ).nextScene
          },
          `添加标绘「${previewRes.createdNode.name}」`,
          activeAuthoring ? [] : [previewRes.createdNode.id],
        )
        setSelectedTwinTarget({ kind: "node", id: previewRes.createdNode.id })
        setSelectedIds(activeAuthoring ? [] : [previewRes.createdNode.id])
        setPlottingAuthoring(activeAuthoring)
        showToast(
          activeAuthoring
            ? `已选择标绘「${previewRes.createdNode.name}」，移动鼠标预览并在画布点击放置/控制方向`
            : `已放置标绘「${previewRes.createdNode.name}」`,
        )
        appendLog("dev", "info", `已添加标绘组件「${previewRes.createdNode.name}」(${preset.id})`)
        return
      }
      if (isMap3dPreset(twinPreset)) {
        const mapPreset = twinPreset as Twin3DPreset
        const targetAdcode = resolveMap3dAdcode(mapPreset)
        const idSeed = newObjectId()
        const centerArg = explicitCenter as [number, number, number] | undefined
        const commitMap3d = (geoPack: Map3dGeoPack | null) => {
          let checkSeq = 0
          const previewRes = buildTwinMap3dCreationResult({
            scene,
            preset: mapPreset,
            makeId: () => `${idSeed}-${++checkSeq}`,
            explicitCenter: centerArg,
            geoPack,
          })
          replaceScene(
            (current) => {
              let innerSeq = 0
              const built = buildTwinMap3dCreationResult({
                scene: current,
                preset: mapPreset,
                makeId: () => `${idSeed}-${++innerSeq}`,
                explicitCenter: centerArg,
                geoPack,
              })
              const framed = applyMap3dLookAtCamera(built.nextScene, built.rootNode.id)
              return framed.ok ? framed.nextScene : built.nextScene
            },
            `添加 3D 地图「${previewRes.rootNode.name}」`,
            [previewRes.layer.id],
          )
          setSelectedTwinTarget({ kind: "node", id: previewRes.rootNode.id })
          map3dOriginDecisionHandledRef.current = false
          setPendingMap3dOriginPrompt(previewRes.originPrompt)
          appendLog("dev", "info", `已添加 3D 地图「${previewRes.rootNode.name}」(${preset.id})`)
        }
        if (typeof targetAdcode === "number" && targetAdcode > 0) {
          void loadMap3dGeoPack(targetAdcode).then((geoPack) => commitMap3d(geoPack))
        } else {
          commitMap3d(null)
        }
        return
      }
    }
    const selectedPanel = board && preset.chartEntry && selectedLayers.length === 1
      ? (isBoardGroupPanel(selectedLayers[0])
          ? selectedLayers[0]
          : scene.cuboids.find((layer) => layer.id === selectedLayers[0]?.parentId && isBoardGroupPanel(layer)))
      : undefined
    const isWhale = board && isWhaleTwinPreset(preset.id)
    const size = presetSizeForView(preset, board)
    const center: Vector = explicitCenter
      ? board
        ? [
            clamp(explicitCenter[0], -boardWidth / 2 + size[0] / 2, boardWidth / 2 - size[0] / 2),
            0,
            clamp(explicitCenter[2], -boardHeight / 2 + size[2] / 2, boardHeight / 2 - size[2] / 2),
          ]
        : [
            clamp(explicitCenter[0], -10_000, 10_000),
            Number((size[1] / 2).toFixed(2)),
            clamp(explicitCenter[2], -10_000, 10_000),
          ]
      : board
        ? selectedPanel
          ? [
              selectedPanel.center[0] - selectedPanel.size[0] / 2 + size[0] / 2,
              selectedPanel.center[1],
              selectedPanel.center[2] - selectedPanel.size[2] / 2 + size[2] / 2,
            ]
          : isWhale && preset.defaultSize2D[0] >= 1920 && preset.defaultSize2D[1] >= 1080
          ? [0, 0, 0]
          : placeLayer2D(scene.cuboids, size)
        : placeLayer3D(scene.cuboids, size)

    const resolvedChartTheme: "dark" | "light" =
      sourceTheme === "light" ? "light" : "dark"

    if (board && (preset.id === "map-world-1" || preset.id === "map-world-2")) {
      const worldReliefCenter: [number, number, number] = selectedPanel ? center : [0, 0, 0]
      const generated = buildWorldReliefGroupLayers(preset.id, newObjectId(), {
        center: worldReliefCenter,
        toWorldSize: (w, h) => [
          Number((w / boardPixelsPerUnit).toFixed(3)),
          1,
          Number((h / boardPixelsPerUnit).toFixed(3)),
        ],
      })
      const canFitAll = scene.cuboids.length + generated.length <= MAX_CUBOIDS
      if (canFitAll) {
        const root = generated[0]!
        replaceScene(
          (current) => ({ ...current, cuboids: [...current.cuboids, ...generated] }),
          `添加${preset.name}`,
          [root.id],
        )
        appendLog("system", "info", `已添加「${root.name}」（动态云影浮雕视频背景 + 透明轮廓世界地图分组面板）`)
        return
      }
    }

    if (board && preset.topologyEntry) {
      const generated = buildTopologyLayersForPreset({
        preset,
        center,
        size,
        generateId: newObjectId,
        uniqueName: (candidate) => uniqueLayerName(scene.cuboids, candidate),
        deriveLayer: deriveLayerFromKitSource,
        toWorldSize: (w, h) => [
          Number((w / boardPixelsPerUnit).toFixed(3)),
          1,
          Number((h / boardPixelsPerUnit).toFixed(3)),
        ],
      })
      const canFitAll = scene.cuboids.length + generated.length <= MAX_CUBOIDS
      const layersToAdd = canFitAll ? generated : generated.slice(0, 1)
      if (layersToAdd.length > 0) {
        const root = layersToAdd[0]!
        replaceScene(
          (current) => ({ ...current, cuboids: [...current.cuboids, ...layersToAdd] }),
          `添加${preset.name}`,
          [root.id],
        )
        appendLog(
          "system",
          "info",
          layersToAdd.length > 1
            ? `已添加拓扑模板「${root.name}」（含 ${layersToAdd.length - 1} 个节点）`
            : `已添加拓扑组件「${root.name}」`,
        )
      }
      return
    }

    const twinPreset = !board ? (preset as Partial<Twin3DPreset>) : undefined
    const nodeKind = twinPreset?.nodeKind ?? (!board ? "primitive" : undefined)
    const nodeExt = !board
      ? {
          ...(twinPreset?.assetUrl
            ? { gltfUrl: twinPreset.assetUrl, modelUrl: twinPreset.assetUrl }
            : {}),
          ...twinPreset?.nodeProps,
          isLibraryModel: true,
        }
      : undefined
    const layerId = newObjectId()
    const layerName = uniqueLayerName(scene.cuboids, preset.name)

    const isPrimitivePreset = !board && preset.id.startsWith("3d-primitive-")
    const autoMatId = isPrimitivePreset ? `mat-${layerId}` : undefined

    const layer: EditableLayer = {
      id: layerId,
      name: layerName,
      category: preset.category,
      presetId: preset.id,
      ...(selectedPanel ? { parentId: selectedPanel.id } : {}),
      center,
      size,
      color: [...preset.defaultColor],
      ...(autoMatId ? { materialId: autoMatId } : {}),
      ...(nodeKind ? { nodeKind } : {}),
      ...(nodeExt ? { nodeExt } : {}),
      ...(isWhale ? { twinScene: editableScene(createDefaultTwinScene(preset.id), true) } : {}),
      ...(preset.controlKind && board ? { control: newControl(preset.controlKind) } : {}),
      ...(board && isWhaleMap2dTilePreset(preset.id)
        ? {
            widgetConfig: writeWhaleMap2dConfigPatch(
              undefined,
              createShanHaiBiInitialGisConfig(preset.id),
            ),
          }
        : {}),
      ...(preset.textEntry && board ? { widgetConfig: textDefaults(preset.textEntry), fontSize: preset.textEntry.fontSize } : {}),
      ...(preset.chartEntry && board ? (() => {
        const node = chartPaletteNode(preset.chartEntry, resolvedChartTheme)
        // 山海鲸：图表自带 入场/离场 动画交互（event 字段映射为规则的 trigger）
        const chartInteractions = (node.interactions ?? []).flatMap((item) => {
          const raw = item as Record<string, unknown> & {
            id: string
            name?: string
            event?: string
            action?: string
            target?: string
            durationMs?: number
            animation?: string
            easing?: string
            animationStack?: boolean
            componentCommand?: string
          }
          const trigger = typeof raw.event === "string" && raw.event ? raw.event : undefined
          if (!trigger || typeof raw.action !== "string" || !raw.action) return []
          return [{
            id: raw.id,
            enabled: true,
            delayMs: 0,
            name: raw.name,
            trigger,
            action: raw.action,
            target: typeof raw.target === "string" && raw.target ? raw.target : "__self__",
            durationMs: typeof raw.durationMs === "number" ? raw.durationMs : undefined,
            animation: raw.animation,
            easing: raw.easing,
            animationStack: raw.animationStack,
            ...(raw.action === "componentCustom" && raw.componentCommand ? { actionPayload: raw.componentCommand } : {}),
          }]
        })
        return {
          chart: { kind: preset.chartEntry.kind, data: node.data ?? {} },
          ...(chartInteractions.length ? { interactions: chartInteractions } : {}),
        }
      })() : {}),
      ...(mediaKindForPreset(preset.id) && board
        ? { media: defaultMediaState(mediaKindForPreset(preset.id)!, []) }
        : {}),
    }

    const pairedNode: TwinSceneNode | null = !board
      ? {
          id: `node-${layerId}`,
          name: layerName,
          kind: nodeKind ?? "primitive",
          visible: true,
          selectable: true,
          highlightOnPick: true,
          ...(autoMatId ? { materialId: autoMatId } : {}),
          position: [...center] as Vector,
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            ...nodeExt,
            sourceLayerId: layerId,
          },
        }
      : null

    const drawBarSpec: {
      waterKind: SurfacePointAuthoringKind
      minPoints: number
      offset: Vector
      parametricLineKind?: "solid" | "dashed" | "segments"
    } | null = !board && pairedNode
      ? preset.id === "3d-primitive-polygon-plane"
        ? { waterKind: "polygonPlane", minPoints: 3, offset: [0, 1, 0] }
        : preset.id === "3d-primitive-curved-patch"
          ? { waterKind: "curvedPatch", minPoints: 2, offset: [0, 0.1, 0] }
          : preset.id === "3d-param-solid-line"
            ? { waterKind: "parametricLine", parametricLineKind: "solid", minPoints: 2, offset: [0, 0.2, 0] }
            : preset.id === "3d-param-dashed-line"
              ? { waterKind: "parametricLine", parametricLineKind: "dashed", minPoints: 2, offset: [0, 0.2, 0] }
              : preset.id === "3d-param-line-segments"
                ? { waterKind: "parametricLine", parametricLineKind: "segments", minPoints: 2, offset: [0, 0.2, 0] }
                : null
      : null
    const entersSurfaceDrawBar = Boolean(drawBarSpec)
    if (entersSurfaceDrawBar && pairedNode && drawBarSpec) {
      pairedNode.props = {
        ...pairedNode.props,
        surfaceAuthoringHidden: true,
        points: [],
        ...(drawBarSpec.waterKind === "polygonPlane" || drawBarSpec.waterKind === "curvedPatch"
          ? { polygonPoints: [] }
          : {}),
        ...(drawBarSpec.waterKind === "parametricLine" && drawBarSpec.parametricLineKind === "segments"
          ? { segments: [] }
          : {}),
      }
      if (layer.nodeExt) {
        layer.nodeExt = {
          ...layer.nodeExt,
          surfaceAuthoringHidden: true,
          points: [],
          ...(drawBarSpec.waterKind === "polygonPlane" || drawBarSpec.waterKind === "curvedPatch"
            ? { polygonPoints: [] }
            : {}),
          ...(drawBarSpec.waterKind === "parametricLine" && drawBarSpec.parametricLineKind === "segments"
            ? { segments: [] }
            : {}),
        }
      }
    }
    const prevAuthoringBeforeAdd = surfaceAuthoring
    const applyGenericAdd = (current: EditableScene): EditableScene => {
      let baseScene = current
      if (prevAuthoringBeforeAdd?.isNewNode) {
        baseScene = cancelSurfaceAuthoring(baseScene, {
          ...prevAuthoringBeforeAdd,
          livePreviewApplied: true,
        }).nextScene
      }
      let nextPairedNode = pairedNode
      let nextNodes = baseScene.nodes ?? []
      let nextMaterials = baseScene.materials ?? []
      if (autoMatId && nextPairedNode) {
        const cleanBase = layerName.replace(/\s*\([^)]*\)\s*$/, "").trim() || layerName
        const existingMatNames = new Set(nextMaterials.map((m) => m.name))
        let autoMatName = `${cleanBase}材质`
        let matSuffix = 2
        while (existingMatNames.has(autoMatName)) {
          autoMatName = `${cleanBase}材质 ${matSuffix}`
          matSuffix += 1
        }
        nextMaterials = [
          ...nextMaterials,
          {
            id: autoMatId,
            name: autoMatName,
            kind: "pbr",
            pbr: {
              ior: 1.51,
              backfaceCulling: true,
              receiveVideoFusion: true,
              receiveSnow: true,
              receiveWater: true,
              receiveAoRegion: true,
              albedoColor: colorHex(preset.defaultColor),
              albedoUvScale: [1, 1],
              albedoUvOffset: [0, 0],
              albedoStrength: 1.0,
              roughness: 0.55,
              metallic: 0.1,
              alpha: 1.0,
            },
          },
        ]
      }
      if (nextPairedNode && preset.id === "3d-fx-gltf-clip") {
        const selectedNodeId =
          selectedTwinTarget?.kind === "node"
            ? selectedTwinTarget.id
            : selectedTwinTarget?.kind === "cuboid"
              ? selectedTwinTarget.id
              : selectedIds[0]
        const selectedGltf = selectedNodeId
          ? nextNodes.find(
              (n) =>
                n.kind === "gltfModel" &&
                (n.id === selectedNodeId || n.props?.sourceLayerId === selectedNodeId),
            )
          : undefined
        const fallbackGltf = [...nextNodes].reverse().find((n) => n.kind === "gltfModel")
        const targetGltf = selectedGltf ?? fallbackGltf
        if (targetGltf) {
          nextPairedNode = {
            ...nextPairedNode,
            parentId: targetGltf.id,
            props: {
              ...nextPairedNode.props,
              targetNodeId: targetGltf.id,
              "target-id": targetGltf.id,
            },
          }
          const prevChildren = Array.isArray(targetGltf.children) ? targetGltf.children : []
          if (!prevChildren.includes(nextPairedNode.id)) {
            nextNodes = nextNodes.map((n) =>
              n.id === targetGltf.id
                ? { ...n, children: [...prevChildren, nextPairedNode!.id] }
                : n,
            )
          }
        }
      }
      if (nextPairedNode && !nextPairedNode.parentId) {
        const isLightNode = nodeKind === "spotLight" || nodeKind === "pointLight"
        const isGisNode =
          twinPreset?.twinCategory === "gis" ||
          nodeKind === "gisVector" ||
          nodeKind === "gisImagery" ||
          nodeKind === "gisTerrain" ||
          nodeKind === "tiles3d"
        const isPlottingNode =
          twinPreset?.twinCategory === "marker" ||
          nodeKind === "marker" ||
          nodeKind === "flyline" ||
          nodeKind === "fence" ||
          nodeKind === "pipeline" ||
          nodeKind === "streamer" ||
          nodeKind === "polygon" ||
          nodeKind === "heatmap" ||
          nodeKind === "videoFusion" ||
          nodeKind === "militaryPlot"
        const targetRole: "shapes" | "lights" | "plotting" | "models" | null = isPrimitivePreset
          ? "shapes"
          : isLightNode
            ? "lights"
            : isPlottingNode
              ? "plotting"
              : nodeKind === "gltfModel" ||
                  nodeKind === "instancedMesh" ||
                  twinPreset?.twinCategory === "model"
                ? "models"
                : null
        if (isGisNode) {
          let workingNodes = [...nextNodes]
          let gisFolder = workingNodes.find(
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
            const panoIdx = workingNodes.findIndex(
              (n) =>
                n.kind === "transformGroup" &&
                (n.props?.folderRole === "panorama" ||
                  n.id === "group-panorama" ||
                  n.name === "全景层"),
            )
            workingNodes =
              panoIdx >= 0
                ? [...workingNodes.slice(0, panoIdx), gisFolder, ...workingNodes.slice(panoIdx)]
                : [...workingNodes, gisFolder]
          }
          const folderId = gisFolder.id
          const attachedNode: TwinSceneNode = { ...nextPairedNode, parentId: folderId }
          workingNodes = workingNodes.map((n) => {
            if (n.id !== folderId) return n
            const prevChildren = Array.isArray(n.children) ? n.children : []
            return {
              ...n,
              ...(prevChildren.includes(attachedNode.id)
                ? {}
                : { children: [...prevChildren, attachedNode.id] }),
              ...(n.props?.collapsed
                ? { props: { ...n.props, collapsed: false } }
                : {}),
            }
          })
          return {
            ...baseScene,
            cuboids: [...baseScene.cuboids, layer],
            nodes: [...workingNodes, attachedNode],
            ...(nextMaterials !== (baseScene.materials ?? []) ? { materials: nextMaterials } : {}),
          }
        }
        if (targetRole) {
          const routed = attachNodeToRoleFolder(
            nextNodes,
            nextPairedNode,
            targetRole,
            targetRole === "lights",
          )
          return {
            ...baseScene,
            cuboids: [...baseScene.cuboids, layer],
            nodes: routed.nodes,
            ...(nextMaterials !== (baseScene.materials ?? []) ? { materials: nextMaterials } : {}),
          }
        }
      }
      return {
        ...baseScene,
        cuboids: [...baseScene.cuboids, layer],
        ...(nextPairedNode ? { nodes: [...nextNodes, nextPairedNode] } : {}),
        ...(nextMaterials !== (baseScene.materials ?? []) ? { materials: nextMaterials } : {}),
      }
    }
    if (entersSurfaceDrawBar) {
      replaceSceneWithoutHistory(applyGenericAdd)
    } else {
      if (prevAuthoringBeforeAdd?.isNewNode) {
        setSurfaceAuthoring(null)
      }
      replaceScene(applyGenericAdd, `添加组件「${layer.name}」`, layer.id)
    }
    if (!board) {
      const isGisPaired =
        pairedNode !== null &&
        (twinPreset?.twinCategory === "gis" ||
          nodeKind === "gisVector" ||
          nodeKind === "gisImagery" ||
          nodeKind === "gisTerrain" ||
          nodeKind === "tiles3d")
      setSelectedTwinTarget(
        (entersSurfaceDrawBar || isGisPaired) && pairedNode
          ? { kind: "node", id: pairedNode.id }
          : { kind: "cuboid", id: layer.id },
      )
      setSelectedIds([layer.id])
      if (entersSurfaceDrawBar && pairedNode && drawBarSpec) {
        setSurfaceAuthoring({
          nodeId: pairedNode.id,
          layerId: layer.id,
          waterKind: drawBarSpec.waterKind,
          ...(drawBarSpec.parametricLineKind
            ? { parametricLineKind: drawBarSpec.parametricLineKind }
            : {}),
          minPoints: drawBarSpec.minPoints,
          offset: [...drawBarSpec.offset] as Vector,
          centerMode: "keep",
          ...(isRibbonAuthoringKind(drawBarSpec.waterKind)
            ? { riverToolMode: "position" as const, draftWidths: [] }
            : {}),
          draftPoints: [],
          isNewNode: true,
        })
      }
      if (
        pairedNode?.kind === "gltfModel" &&
        typeof (pairedNode.props?.modelUrl ?? pairedNode.props?.gltfUrl) === "string"
      ) {
        void expandSceneModelSubmeshesAsync(
          pairedNode.id,
          String(pairedNode.props?.modelUrl ?? pairedNode.props?.gltfUrl),
          false,
        )
      }
    }
    showToast("模板添加完成！")
    appendLog("dev", "info", `已添加组件「${layer.name}」(${preset.id})`)
  }

  async function hydrateModelGlbMaterialsAsync(
    targetNodeId: string,
    assetUrl: string,
    presetId?: string,
  ) {
    const cleanUrl = assetUrl.trim()
    const isModelUrl =
      /\.(glb|gltf|obj3)(\?|#|$)/i.test(cleanUrl) ||
      /^\/api\/projects\/[^/]+\/assets\/[^/?#]+$/i.test(cleanUrl)
    if (!cleanUrl || !isModelUrl) return
    const targetProjectId = latestSceneContextRef.current.projectId
    const targetBoardId = active.id
    const targetRole = resolvedRole
    const targetTwinLayerId = editingTwinLayer?.id ?? null
    try {
      const response = await fetch(cleanUrl)
      if (!response.ok) return
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (latestSceneContextRef.current.projectId !== targetProjectId) return
      const extracted = extractGlbPbrMaterials(bytes)
      if (!extracted || extracted.materials.length === 0) return
      const seed = newObjectId()
      const applyToTwinScene = (candidate: EditableScene): EditableScene => {
        const targetNode = (candidate.nodes ?? []).find((n) => n.id === targetNodeId)
        if (!targetNode) {
          return candidate
        }
        const prevMatIds = new Set((candidate.materials ?? []).map((m) => m.id))
        let seq = 0
        const hydrated = registerGlbPbrMaterialsOnScene({
          scene: candidate,
          targetNodeId,
          modelUrl: cleanUrl,
          presetId,
          extracted,
          makeId: () => `${seed}-${++seq}`,
        }).nextScene
        const isLibNode =
          isLibraryModelPieceNode(targetNode) ||
          isLibraryModelManagerNode(targetNode) ||
          isVegetationBrushNode(targetNode)
        if (!isLibNode) return hydrated
        return {
          ...hydrated,
          materials: (hydrated.materials ?? []).map((m) =>
            prevMatIds.has(m.id)
              ? m
              : {
                  ...m,
                  props: {
                    ...m.props,
                    ...(isVegetationBrushNode(targetNode)
                      ? { isVegetationInternalMaterial: true }
                      : { isLibraryInternalMaterial: true }),
                  },
                },
          ),
        }
      }
      const applyToBoardScene = (boardSceneCandidate: EditableScene): EditableScene => {
        if (!targetTwinLayerId) {
          return applyToTwinScene(boardSceneCandidate)
        }
        let changed = false
        const nextCuboids = boardSceneCandidate.cuboids.map((layer) => {
          if (layer.id !== targetTwinLayerId) return layer
          const baseTwin = resolveLayerTwinScene(layer)
          const nextTwin = applyToTwinScene(baseTwin)
          if (nextTwin === baseTwin) return layer
          changed = true
          return { ...layer, twinScene: { ...nextTwin, view: "scene" as const } }
        })
        return changed ? { ...boardSceneCandidate, cuboids: nextCuboids } : boardSceneCandidate
      }
      const applyToBoard = (b: EditableBoard): EditableBoard => {
        if (b.id !== targetBoardId) return b
        const nextScene = applyToBoardScene(b.scene)
        return nextScene === b.scene ? b : { ...b, scene: nextScene }
      }
      const patchBoardList = (list: EditableBoard[]): EditableBoard[] => {
        let changed = false
        const nextList = list.map((b) => {
          const updated = applyToBoard(b)
          if (updated !== b) changed = true
          return updated
        })
        return changed ? nextList : list
      }
      const patchEntry = <
        T extends {
          boards: EditableBoard[]
          foreboard: EditableBoard | null
          backboard: EditableBoard | null
        },
      >(
        entry: T,
      ): T => {
        if (targetRole === "fore" && entry.foreboard) {
          const nextFore = applyToBoard(entry.foreboard)
          return nextFore === entry.foreboard ? entry : { ...entry, foreboard: nextFore }
        }
        if (targetRole === "back" && entry.backboard) {
          const nextBack = applyToBoard(entry.backboard)
          return nextBack === entry.backboard ? entry : { ...entry, backboard: nextBack }
        }
        const nextBoards = patchBoardList(entry.boards)
        return nextBoards === entry.boards ? entry : { ...entry, boards: nextBoards }
      }

      if (targetRole === "fore") {
        setForeboard((prev) => (prev ? applyToBoard(prev) : prev))
      } else if (targetRole === "back") {
        setBackboard((prev) => (prev ? applyToBoard(prev) : prev))
      } else {
        setBoards((prev) => patchBoardList(prev))
      }
      if (commitLiveStateRef.current) {
        commitLiveStateRef.current = patchEntry(commitLiveStateRef.current)
      }
      setPast((prev) => prev.map((entry) => patchEntry(entry)))
      setFuture((prev) => prev.map((entry) => patchEntry(entry)))
    } catch {
      // Ignore fetch errors for optional background PBR material hydration
    }
  }

  async function expandSceneModelSubmeshesAsync(
    rootNodeId: string,
    explicitAssetUrl?: string,
    notifyOnComplete = true,
  ) {
    const targetProjectId = latestSceneContextRef.current.projectId
    const rootNode = (scene.nodes ?? []).find((n) => n.id === rootNodeId)
    const assetUrl =
      explicitAssetUrl ||
      (typeof rootNode?.props?.modelUrl === "string" ? rootNode.props.modelUrl : "") ||
      (typeof rootNode?.props?.gltfUrl === "string" ? rootNode.props.gltfUrl : "")
    if (!assetUrl) return
    const fileNameHint =
      typeof rootNode?.props?.fileName === "string" ? rootNode.props.fileName : undefined
    const applyAsyncSceneUpdate = (
      updater: (currentScene: EditableScene) => EditableScene,
      historyLabel: string,
    ) => {
      if (notifyOnComplete) {
        replaceSceneRef.current(updater, historyLabel)
      } else {
        previewSceneTransientRef.current(updater)
      }
    }
    try {
      const { inspectModelManifestFromUrl } = await import("@/lib/modelImport")
      const outcome = await inspectModelManifestFromUrl(assetUrl, fileNameHint)
      if (latestSceneContextRef.current.projectId !== targetProjectId) return
      if (outcome.kind === "encrypted-b8") {
        applyAsyncSceneUpdate(
          (current) => ({
            ...current,
            nodes: (current.nodes ?? []).map((n) =>
              n.id === rootNodeId ? { ...n, props: { ...n.props, encryptedGlb: true } } : n,
            ),
          }),
          "标记加密保护场景模型",
        )
        if (notifyOnComplete) {
          showToast("该 GLB 为官方加密保护资源（B8），不支持解包展开子网格")
        }
        return
      }
      const { manifest } = outcome
      let expandedCount = 0
      const seed = newObjectId()
      applyAsyncSceneUpdate((current) => {
        let seq = 0
        const res = expandSceneModelSubmeshesWithManifest({
          scene: current,
          rootNodeId,
          manifest,
          makeId: () => `${seed}-${++seq}`,
        })
        expandedCount = res.expandedCount
        return res.nextScene
      }, "解析场景模型子网格层级")
      if (notifyOnComplete) {
        showToast(
          expandedCount > 0
            ? `已解析子网格层级（共 ${expandedCount} 个子节点）`
            : "该场景模型已是单网格或已完成展开",
        )
      }
    } catch (cause) {
      if (notifyOnComplete) {
        const msg = cause instanceof Error ? cause.message : "解析模型子网格失败"
        showToast(msg)
      }
    }
  }

  function insertTwinAsset(bundle: TwinAssetBundle, name: string, center: Vector | undefined,
    includeLogic: boolean, links: Map<string, string>) {
    const { root, append } = instantiateTwinAsset(bundle, { name, center, includeLogic, links, nextId: newObjectId })
    replaceScene(append, `复用三维资产「${name}」`, [])
    setSelectedTwinTarget({ kind: "node", id: root.id })
    setSelectedIds([])
    setPendingTwinAsset(null)
    showToast(`已添加「${name}」`)
  }

  function insertAssetTemplate(asset: AssetTemplate, explicitCenter?: Vector) {
    if (atCapacity) return
    const payload = asset.payload ?? {}
    if (!board && payload.__twinBundle) {
      const bundle = payload.__twinBundle
      if (!isTwinAssetBundle(bundle)) {
        setError("三维资产格式不完整或版本不兼容")
        return
      }
      const base = asset.name.trim() || "三维资产"
      const names = new Set(scene.nodes?.map(n => n.name))
      let name = base
      for (let i = 2; names.has(name); i++) name = `${base} ${i}`
      if (bundle.interactions.length || bundle.dataBindings.length || bundle.references.length) {
        setPendingTwinAsset({ bundle, name, center: explicitCenter })
      } else {
        insertTwinAsset(bundle, name, explicitCenter, false, new Map())
      }
      return
    }
    if (!board && payload.__twinCamera && typeof payload.__twinCamera === "object") {
      const srcCam = structuredClone(payload.__twinCamera) as TwinCameraDef
      const camId = `cam-${newObjectId()}`
      const existingNames = new Set((scene.cameras ?? []).map((c) => c.name))
      let nextName = asset.name?.trim() || srcCam.name || "未命名相机"
      let suffix = 2
      while (existingNames.has(nextName)) {
        nextName = `${asset.name?.trim() || srcCam.name} ${suffix}`
        suffix += 1
      }
      const nextCam: TwinCameraDef = {
        ...srcCam,
        id: camId,
        name: nextName,
      }
      const metaProps =
        payload.__twinCameraMeta && typeof payload.__twinCameraMeta === "object"
          ? {
              ...(structuredClone(payload.__twinCameraMeta) as Record<string, unknown>),
              cameraId: camId,
            }
          : undefined
      replaceScene(
        (current) => ({
          ...current,
          cameras: [...(current.cameras ?? []), nextCam],
          ...(metaProps
            ? {
                nodes: [
                  ...(current.nodes ?? []),
                  {
                    id: `__cam_meta_${camId}`,
                    kind: "transformGroup",
                    name: `__cam_meta_${camId}`,
                    visible: false,
                    selectable: false,
                    props: metaProps,
                  },
                ],
              }
            : {}),
        }),
        `添加相机资产模板「${nextName}」`,
        [],
      )
      setSelectedTwinTarget({ kind: "camera", id: camId })
      setSelectedIds([])
      showToast("模板添加完成！")
      appendLog("dev", "info", `已从资产库添加相机「${nextName}」`)
      return
    }
    if (!board && payload.__twinNode && typeof payload.__twinNode === "object") {
      const srcNode = structuredClone(payload.__twinNode) as TwinSceneNode
      const nodeId = `${srcNode.kind === "panorama" ? "pano" : "node"}-${newObjectId()}`
      const existingNames = new Set((scene.nodes ?? []).map((n) => n.name))
      let nextName = asset.name?.trim() || srcNode.name || "未命名组件"
      let suffix = 2
      while (existingNames.has(nextName)) {
        nextName = `${asset.name?.trim() || srcNode.name} ${suffix}`
        suffix += 1
      }
      const nextNode: TwinSceneNode = {
        ...srcNode,
        id: nodeId,
        name: nextName,
        visible: true,
      }
      replaceScene(
        (current) => {
          if (nextNode.kind === "panorama") {
            const routed = attachNodeToRoleFolder(current.nodes ?? [], nextNode, "panorama", true)
            return { ...current, nodes: routed.nodes }
          }
          return { ...current, nodes: [...(current.nodes ?? []), nextNode] }
        },
        `添加资产模板「${nextName}」`,
        [],
      )
      setSelectedTwinTarget({ kind: "node", id: nodeId })
      setSelectedIds([])
      showToast("模板添加完成！")
      appendLog("dev", "info", `已从资产库添加「${nextName}」`)
      return
    }
    const is3DModelAsset = asset.category === "3d" && !isWhaleTwinPreset(asset.presetId ?? undefined)
    if (board && is3DModelAsset) {
      setError("二维看板图层不能直接添加 3D 模型，请先进入鲸孪生组件的 3D 模型图层")
      return
    }
    if (!board && !is3DModelAsset) {
      setError("二维组件请退出 3D 编辑后添加到看板图层")
      return
    }
    const rawSize = Array.isArray(payload.size) && payload.size.length === 3
      ? (payload.size as Vector)
      : board
        ? ([3.6, 1, 2.2] as Vector)
        : ([1.5, 1.5, 1.5] as Vector)
    const size: Vector = board
      ? [
          clamp(Number(rawSize[0]) || 3.6, 0.25, boardWidth),
          1,
          clamp(Number(rawSize[2]) || 2.2, 0.25, boardHeight),
        ]
      : [
          clamp(Number(rawSize[0]) || 1.5, 0.1, 10_000),
          clamp(Number(rawSize[1]) || 1.5, 0.1, 10_000),
          clamp(Number(rawSize[2]) || 1.5, 0.1, 10_000),
        ]
    const center: Vector = explicitCenter
      ? board
        ? [
            clamp(explicitCenter[0], -boardWidth / 2 + size[0] / 2, boardWidth / 2 - size[0] / 2),
            0,
            clamp(explicitCenter[2], -boardHeight / 2 + size[2] / 2, boardHeight / 2 - size[2] / 2),
          ]
        : [
            clamp(explicitCenter[0], -10_000, 10_000),
            Number((size[1] / 2).toFixed(2)),
            clamp(explicitCenter[2], -10_000, 10_000),
          ]
      : board
        ? placeLayer2D(scene.cuboids, size)
        : placeLayer3D(scene.cuboids, size)
    const color: Vector = Array.isArray(payload.color) && payload.color.length === 3
      ? [
          clamp(Number(payload.color[0]) || 0, 0, 1),
          clamp(Number(payload.color[1]) || 0.54, 0, 1),
          clamp(Number(payload.color[2]) || 1, 0, 1),
        ]
      : [0.42, 0.74, 1]

    const clonedPayload = structuredClone(payload) as Partial<EditableLayer>
    const layerId = newObjectId()
    const layer: EditableLayer = {
      ...clonedPayload,
      id: layerId,
      name: uniqueLayerName(scene.cuboids, asset.name),
      category: toComponentCategory(asset.category) ?? clonedPayload.category,
      presetId: asset.presetId ?? clonedPayload.presetId,
      center,
      size,
      color,
      locked: false,
      hidden: false,
    }
    replaceScene(
      (current) => ({ ...current, cuboids: [...current.cuboids, layer] }),
      `添加资产模板「${layer.name}」`,
      layer.id,
    )
    showToast("模板添加完成！")
    appendLog("dev", "info", `已从资产库添加「${layer.name}」`)
  }

  async function capture3dAssetThumbnail(): Promise<string | undefined> {
    try {
      await engineHostRef.current?.waitForAssetsReady?.(2000)
      const raw = engineHostRef.current?.captureDataUrl("image/png")
      if (!raw || !raw.startsWith("data:image/")) return undefined
      if (typeof document === "undefined" || typeof Image === "undefined") return raw
      const img = await new Promise<HTMLImageElement | null>((resolve) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = () => resolve(null)
        el.src = raw
      })
      if (!img || img.width <= 0 || img.height <= 0) return raw
      const maxW = 480
      const maxH = 270
      const scale = Math.min(1, maxW / img.width, maxH / img.height)
      const w = Math.max(1, Math.round(img.width * scale))
      const h = Math.max(1, Math.round(img.height * scale))
      const canvas = document.createElement("canvas")
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext("2d")
      if (!ctx) return raw
      ctx.drawImage(img, 0, 0, w, h)
      const webp = canvas.toDataURL("image/webp", 0.82)
      return webp.startsWith("data:image/") && webp.length > 64 ? webp : raw
    } catch {
      return undefined
    }
  }

  async function saveLayerToAssetLibrary(layerId: string, folderId?: string | null) {
    const twinNode = !board ? scene.nodes?.find(n => n.id === layerId || n.props?.sourceLayerId === layerId) : undefined
    const target = !twinNode ? scene.cuboids.find(l => l.id === layerId) : undefined
    const twinCamera = !target && !twinNode ? scene.cameras?.find((c) => c.id === layerId) : undefined
    if (!target && !twinNode && !twinCamera) return
    const targetFolderId =
      folderId && folderId !== "all" && folderId !== "root" ? folderId : undefined
    if (!target && !twinNode && twinCamera) {
      let clonedCam = structuredClone(twinCamera) as TwinCameraDef
      try {
        clonedCam = await persistTwinCameraAssets(clonedCam, uploadedAssets.current)
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : "上传相机关联素材失败"
        setError(msg)
        appendLog("system", "error", msg)
        return
      }
      const camMeta = scene.nodes?.find((n) => n.id === `__cam_meta_${twinCamera.id}`)
      const clonedMeta = camMeta?.props ? (structuredClone(camMeta.props) as Record<string, unknown>) : undefined
      const avatarId = clonedCam.presetAvatar
      const thumbUrl = avatarId
        ? `/kits/scene/thumbs/3d-cam-third-person-${avatarId}.webp`
        : undefined
      const capturedThumb = !thumbUrl ? await capture3dAssetThumbnail() : undefined
      try {
        await assetTemplatesApi.create({
          name: twinCamera.name?.trim() || "未命名相机",
          ...(targetFolderId ? { folderId: targetFolderId } : {}),
          category: "3d",
          subCategory: "相机",
          presetId: avatarId ? `3d-cam-third-person-${avatarId}` : undefined,
          description: `3d · ${twinCamera.name || twinCamera.id}`,
          ...(thumbUrl ? { thumbnailUrl: thumbUrl } : {}),
          ...(capturedThumb ? { thumbnailDataUrl: capturedThumb } : {}),
          payload: {
            __twinCamera: clonedCam,
            ...(clonedMeta ? { __twinCameraMeta: clonedMeta } : {}),
          },
        })
        setAssetRefreshKey((k) => k + 1)
        showToast("已保存到资产库！")
        appendLog("system", "info", `已将相机「${twinCamera.name || twinCamera.id}」保存到资产库`)
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : "保存到资产库失败"
        setError(msg)
        appendLog("system", "error", msg)
      }
      return
    }
    if (!target && twinNode) {
      const bundle = collectTwinAsset(twinNode.id, assetContext)
      try {
        const [persisted] = await persistProjectAssets([{
          id: "__asset__", name: "三维资产", scene: {
            nodes: bundle.nodes, cuboids: bundle.cuboids, materials: bundle.materials,
          },
        }], uploadedAssets.current)
        bundle.nodes = persisted.scene.nodes ?? bundle.nodes
        bundle.materials = persisted.scene.materials ?? bundle.materials
        bundle.cuboids = (persisted.scene.cuboids ?? bundle.cuboids) as EditableLayer[]
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : "上传节点关联素材失败"
        setError(msg)
        appendLog("system", "error", msg)
        return
      }
      const cloned = bundle.nodes[0]
      const presetId =
        typeof cloned.props?.presetId === "string" ? cloned.props.presetId : undefined
      const capturedThumb = await capture3dAssetThumbnail()
      const thumbUrl =
        !capturedThumb && cloned.kind === "panorama"
          ? `/kits/panorama/${presetId || "clear"}-thumb.webp`
          : undefined
      try {
        await assetTemplatesApi.create({
          name: twinNode.name?.trim() || "未命名资产",
          ...(targetFolderId ? { folderId: targetFolderId } : {}),
          category: "3d",
          subCategory: cloned.kind === "panorama" ? "全景天空" : undefined,
          presetId: presetId ? `3d-panorama-${presetId}` : undefined,
          description: `3d · ${twinNode.name || twinNode.id}`,
          ...(capturedThumb ? { thumbnailDataUrl: capturedThumb } : {}),
          ...(thumbUrl ? { thumbnailUrl: thumbUrl } : {}),
          payload: cloned.kind === "panorama" && bundle.nodes.length === 1 &&
            !bundle.interactions.length && !bundle.dataBindings.length && !bundle.references.length
            ? { __twinNode: cloned } : { __twinBundle: bundle },
        })
        setAssetRefreshKey((k) => k + 1)
        showToast("已保存到资产库！")
        appendLog("system", "info", `已将组件「${twinNode.name || twinNode.id}」保存到资产库`)
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : "保存到资产库失败"
        setError(msg)
        appendLog("system", "error", msg)
      }
      return
    }
    if (!target) return
    let persistedTarget = structuredClone(target) as EditableLayer
    try {
      persistedTarget = (await persistCuboidAssets(
        persistedTarget,
        uploadedAssets.current,
      )) as EditableLayer
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : "上传组件关联素材失败"
      setError(msg)
      appendLog("system", "error", msg)
      return
    }
    const payload: Record<string, unknown> = structuredClone(persistedTarget) as unknown as Record<string, unknown>
    delete payload.id
    payload.center = persistedTarget.center.map((n) => clamp(Number(n) || 0, -10_000, 10_000))
    payload.size = persistedTarget.size.map((n) => clamp(Number(n) || 1, 0.01, 10_000))
    payload.color = persistedTarget.color.map((n) => clamp(Number(n) || 0, 0, 1))

    const category: AssetCategory =
      (persistedTarget.category as AssetCategory | undefined) ?? (board ? "chart" : "3d")

    let thumbnailDataUrl: string | undefined
    let thumbnailUrl: string | undefined
    try {
      const captured = await captureWidgetCover(target.id)
      if (captured && /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(captured)) {
        thumbnailDataUrl = captured
      }
    } catch {
      // ignore widget capture failure
    }
    if (!thumbnailDataUrl && target.presetId) {
      const matchedChart = CHART_PRESETS.find((p) => p.id === target.presetId)
      if (matchedChart?.chartEntry?.thumbnail) {
        thumbnailUrl = `/chart-thumbs/${matchedChart.chartEntry.thumbnail}.webp`
      }
    }

    try {
      await assetTemplatesApi.create({
        name: target.name?.trim() || "未命名资产",
        ...(targetFolderId ? { folderId: targetFolderId } : {}),
        category,
        subCategory: undefined,
        presetId: target.presetId,
        description: `${category} · ${target.name ?? target.id}`,
        ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        payload,
      })
      setAssetRefreshKey((k) => k + 1)
      showToast("已保存到资产库！")
      appendLog("system", "info", `已将组件「${target.name ?? target.id}」保存到资产库`)
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : "保存到资产库失败"
      setError(msg)
      appendLog("system", "error", msg)
    }
  }

  function dropPresetAt(presetId: string, center: Vector, hitTargetId?: string) {
    const pendingDrag = pendingDragRef.current
    pendingDragRef.current = null
    setDraggingPresetPreview(null)
    if (presetId.startsWith("__asset__:")) {
      const assetId = presetId.slice("__asset__:".length).trim()
      if (!assetId) {
        showToast("加载资产模板失败")
        appendLog("system", "warn", "拖拽添加资产模板失败：无效的资产 ID")
        return
      }
      if (pendingDrag?.assetTemplate && pendingDrag.assetTemplate.id === assetId) {
        insertAssetTemplate(pendingDrag.assetTemplate, center)
        return
      }
      void assetTemplatesApi
        .list()
        .then((items) => {
          const found = items.find((item) => item.id === assetId)
          if (!found) {
            showToast("加载资产模板失败")
            appendLog("system", "warn", `未找到资产模板「${assetId}」`)
            return
          }
          insertAssetTemplate(found, center)
        })
        .catch((cause) => {
          const msg = cause instanceof Error ? cause.message : "未知错误"
          showToast("加载资产模板失败")
          appendLog("system", "error", `加载资产模板失败：${msg}`)
        })
      return
    }
    const preset =
      (isTwinEditMode
        ? TWIN_3D_PRESETS.find((item) => item.id === presetId) ??
          customAiPresets.find((item) => item.id === presetId)
        : COMPONENT_PRESETS.find((item) => item.id === presetId)) ??
      COMPONENT_PRESETS.find((item) => item.id === presetId) ??
      TWIN_3D_PRESETS.find((item) => item.id === presetId) ??
      customAiPresets.find((item) => item.id === presetId)
    if (!preset) return
    const nowMs = currentAddTimestampMs()
    if (shouldGuardDuplicatePresetAdd(lastUiPresetAddRef.current, preset.id, nowMs)) return
    lastUiPresetAddRef.current = { id: preset.id, atMs: nowMs }
    addPreset(preset, center, pendingDrag?.theme, hitTargetId)
  }

  async function handleAddKit(entry: KitCatalogEntry, explicitCenter?: Vector) {
    if (!board) {
      setError("二维套件请退出 3D 编辑后添加到看板图层")
      return
    }
    const targetProjectId = project.id
    const targetBoardKey = `${resolvedRole}:${editingBoard.id}:${isTwinEditMode ? "3d" : "2d"}`
    try {
      const template = await loadKitTemplate(entry)
      const latest = latestSceneContextRef.current
      if (
        latest.projectId !== targetProjectId ||
        latest.boardKey !== targetBoardKey ||
        !latest.board
      ) {
        return
      }
      const newLayers = importKitToLayers(entry, template, {
        boardWidthPx: latest.boardSettings.widthPx,
        boardHeightPx: latest.boardSettings.heightPx,
        center: explicitCenter,
        existingLayers: latest.cuboids,
      })
      if (newLayers.length === 0) {
        setError(`套件「${entry.label}」未包含可用图层`)
        return
      }
      if (latest.cuboids.length + newLayers.length > MAX_CUBOIDS) {
        setError("添加该套件后将超出单个看板 512 个图层上限")
        appendLog("system", "warn", `添加套件「${entry.label}」失败：超出 512 个图层上限`)
        return
      }
      const rootLayer = newLayers.find((layer) => !layer.kit?.parentUid) ?? newLayers[0]
      replaceScene(
        (current) => ({ ...current, cuboids: [...current.cuboids, ...newLayers] }),
        `添加套件「${entry.label}」`,
        [rootLayer.id],
      )
      showToast("模板添加完成！")
      appendLog(
        "dev",
        "info",
        `已添加套件「${entry.label}」(${entry.id}，共 ${newLayers.length} 个图层)`,
      )
    } catch (cause) {
      if (latestSceneContextRef.current.projectId !== targetProjectId) return
      const message = cause instanceof Error ? cause.message : "加载套件失败"
      setError(message)
      appendLog("system", "error", `添加套件「${entry.label}」失败：${message}`)
    }
  }

  function handleDropKitAt(kitId: string, center: Vector) {
    const entry = kitById(kitId)
    if (!entry) return
    void handleAddKit(entry, center)
  }

  function findTargetWhaleTwin(explicitId?: string): EditableLayer | undefined {
    if (explicitId) {
      return boardScene.cuboids.find((layer) => layer.id === explicitId && isWhaleTwinLayer(layer))
    }
    if (!isTwinEditMode && selected && isWhaleTwinLayer(selected)) {
      return selected
    }
    for (let i = boardScene.cuboids.length - 1; i >= 0; i -= 1) {
      if (isWhaleTwinLayer(boardScene.cuboids[i])) {
        return boardScene.cuboids[i]
      }
    }
    return undefined
  }

  function enterMap2dEdit(layerId: string) {
    const targetLayer = scene.cuboids.find((l) => l.id === layerId)
    if (
      !targetLayer ||
      targetLayer.category !== "map" ||
      !isWhaleMap2dTilePreset(targetLayer.presetId)
    ) {
      return
    }
    setEditingTwinId(null)
    setEditingMap2dId(layerId)
    setSelectedMap2dTarget({ kind: "scene" })
    setActiveMap2dPlotTool("select")
    setMap2dDraftPoints([])
    selectIds([layerId])
    engineHostRef.current?.map2dSetEditingLayer(layerId)
    const rawCam = engineHostRef.current?.map2dGetCameraJson(layerId)
    if (rawCam && rawCam !== "{}") {
      try {
        const cam = JSON.parse(rawCam) as { lon?: number; lat?: number; zoom?: number }
        if (
          typeof cam.lon === "number" &&
          typeof cam.lat === "number" &&
          typeof cam.zoom === "number"
        ) {
          setLiveMap2dCamera({
            layerId,
            center: [cam.lon, cam.lat],
            zoom: cam.zoom,
          })
        }
      } catch {
        setLiveMap2dCamera(null)
      }
    } else {
      setLiveMap2dCamera(null)
    }
    appendLog("system", "info", `已进入鲸地图「${targetLayer.name || layerId}」编辑模式（右键返回上一级，滚轮缩放，拖拽平移）`)
  }

  function enterTwin3D(layerId?: string) {
    const target = findTargetWhaleTwin(layerId)
    if (!target) {
      setError("请先插入鲸孪生组件")
      appendLog("system", "warn", "进入 3D 编辑失败：请先插入鲸孪生组件")
      return
    }
    const resolvedTwin = resolveLayerTwinScene(target)
    if (!target.twinScene) {
      const patchScene = (currentBoardScene: EditableScene): EditableScene => ({
        ...currentBoardScene,
        cuboids: currentBoardScene.cuboids.map((l) =>
          l.id === target.id ? { ...l, twinScene: resolvedTwin } : l,
        ),
      })
      if (resolvedRole === "fore" && foreboard) {
        setForeboard((prev) => (prev ? { ...prev, scene: patchScene(prev.scene) } : prev))
      } else if (resolvedRole === "back" && backboard) {
        setBackboard((prev) => (prev ? { ...prev, scene: patchScene(prev.scene) } : prev))
      } else {
        setBoards((prev) =>
          prev.map((item) =>
            item.id === active.id ? { ...item, scene: patchScene(item.scene) } : item,
          ),
        )
      }
    }
    setError("")
    setEditingMap2dId(null)
    setActiveMap2dPlotTool("select")
    engineHostRef.current?.map2dSetEditingLayer("")
    setEditingTwinId(target.id)
    const firstModelId = resolvedTwin.cuboids.find(
      (c) => !c.hidden && !c.locked && c.presetId !== "3d-ground"
    )?.id
    const firstUserNode = (resolvedTwin.nodes ?? []).find(
      (n) =>
        !n.props?.isBuiltinGroup &&
        n.id !== "node-ground-default" &&
        n.props?.shape !== "ground",
    )
    setSelectedIds(firstModelId ? [firstModelId] : [])
    setSelectedTwinTarget(
      firstModelId
        ? { kind: "cuboid", id: firstModelId }
        : firstUserNode
          ? { kind: "node", id: firstUserNode.id }
          : { kind: "scene" },
    )
    setLiveTransform(null)
    setFocusSection(null)
    appendLog("system", "info", `已进入鲸孪生「${target.name ?? target.id}」3D 模型图层`)
  }

  function exitTwin3D() {
    if (!editingTwinId) return
    const prevId = editingTwinId
    if (
      editingTwinLayer &&
      editingTwinLayer.kit?.widgetType === "widget.3d.city-builder"
    ) {
      const resolvedTwin = resolveLayerTwinScene(editingTwinLayer)
      const nextKit = syncTwinSceneBackToCityBuilderKit(editingTwinLayer, resolvedTwin)
      const patchBoard = (currentBoardScene: EditableScene): EditableScene => ({
        ...currentBoardScene,
        cuboids: currentBoardScene.cuboids.map((l) =>
          l.id === editingTwinLayer.id
            ? { ...l, twinScene: resolvedTwin, kit: nextKit }
            : l,
        ),
      })
      if (resolvedRole === "fore" && foreboard) {
        setForeboard((prev) => (prev ? { ...prev, scene: patchBoard(prev.scene) } : prev))
      } else if (resolvedRole === "back" && backboard) {
        setBackboard((prev) => (prev ? { ...prev, scene: patchBoard(prev.scene) } : prev))
      } else {
        setBoards((prev) =>
          prev.map((item) =>
            item.id === active.id ? { ...item, scene: patchBoard(item.scene) } : item,
          ),
        )
      }
    }
    setEditingTwinId(null)
    setSelectedTwinTarget(null)
    setSurfaceAuthoring(null)
    setPathAuthoring(null)
    setParticleAuthoring(null)
    setModelViewportTool("none")
    setActiveModelPathId(null)
    setSelectedIds([prevId])
    setLiveTransform(null)
    setFocusSection(null)
    appendLog("system", "info", "已退出 3D 编辑，返回看板图层")
  }

  function add3D() {
    if (isTwinEditMode) {
      const modelPreset = TWIN_3D_PRESETS[0]
      if (modelPreset) addPreset(modelPreset)
      return
    }
    const whalePreset = COMPONENT_PRESETS.find((item) => item.id === "3d-whaletwin")
    if (whalePreset) {
      addPreset(whalePreset)
    }
  }

  function importModel3D(replaceNodeId?: string) {
    setReplaceModelTargetNodeId(replaceNodeId ?? null)
    setModelImportDialogOpen(true)
  }

  async function executeAiModelGenerate(
    payload: AiModelGenerateSubmitPayload,
  ): Promise<string | null> {
    if (atCapacity) {
      return "已达到图层数量上限"
    }
    let assetUrl = ""
    try {
      const asciiUploadFilename =
        payload.optimized.filename.replace(/[^\x20-\x7e]+/g, "_").replace(/^_+|_+$/g, "") ||
        "ai_model.glb"
      const uploaded = await projectsApi.uploadAsset(
        new Blob([payload.optimized.bytes.slice().buffer as ArrayBuffer], {
          type: payload.optimized.mimeType,
        }),
        asciiUploadFilename.endsWith(".glb") ? asciiUploadFilename : `${asciiUploadFilename}.glb`,
      )
      assetUrl = uploaded.url
    } catch (cause) {
      const errMsg = cause instanceof Error ? cause.message : "上传 AI 生成模型失败"
      setError(errMsg)
      appendLog("system", "error", errMsg)
      return errMsg
    }

    const baseName = payload.modelName.trim() || "AI模型"
    const modelId = newObjectId()
    const idSeed = newObjectId()
    const inTwinEdit = Boolean(isTwinEditMode && editingTwinLayer)
    const existingTwin = inTwinEdit ? null : findTargetWhaleTwin()
    const whalePreset = COMPONENT_PRESETS.find((item) => item.id === "3d-whaletwin")
    const whaleId = newObjectId()

    let previewSeq = 0
    const previewRes = applyImportedModelToScene({
      fileName: payload.optimized.filename,
      assetUrl,
      modelId,
      isTwinEditMode: inTwinEdit,
      currentScene: inTwinEdit ? scene : boardScene,
      existingTwin,
      whalePreset,
      whaleId,
      manifest: payload.optimized.manifest,
      makeId: () => `${idSeed}-${++previewSeq}`,
      customName: baseName,
      placeAtOrigin: true,
    })

    replaceScene(
      (current) => {
        let innerSeq = 0
        return applyImportedModelToScene({
          fileName: payload.optimized.filename,
          assetUrl,
          modelId,
          isTwinEditMode: inTwinEdit,
          currentScene: current,
          existingTwin: inTwinEdit
            ? null
            : (current.cuboids.find((l) => l.id === existingTwin?.id) ?? null),
          whalePreset,
          whaleId,
          manifest: payload.optimized.manifest,
          makeId: () => `${idSeed}-${++innerSeq}`,
          customName: baseName,
          placeAtOrigin: true,
        }).nextScene
      },
      `AI生成 3D 模型「${baseName}」`,
      inTwinEdit ? previewRes.modelLayer.id : undefined,
    )

    if (!inTwinEdit) {
      setEditingTwinId(previewRes.editingTwinId ?? whaleId)
    }
    setSelectedIds([previewRes.modelLayer.id])
    setSelectedTwinTarget({ kind: "node", id: previewRes.modelNode.id })

    const bMin = payload.optimized.manifest.boundsMin
    const bMax = payload.optimized.manifest.boundsMax
    const size3D: [number, number, number] = [
      Number(Math.max(0.4, bMax[0] - bMin[0]).toFixed(2)),
      Number(Math.max(0.4, bMax[1] - bMin[1]).toFixed(2)),
      Number(Math.max(0.4, bMax[2] - bMin[2]).toFixed(2)),
    ]
    const newAiPreset: Twin3DPreset = {
      id: `3d-ai-custom-${modelId}`,
      name: baseName,
      category: "3d",
      twinCategory: "model",
      subGroup: "基础模型",
      subCategory: "AI建模",
      assetUrl,
      thumbnailUrl: payload.thumbnailDataUrl || undefined,
      themes: ["dark", "light", "asset"],
      description: `AI生成三维模型（${baseName} · ${payload.targetFaces} 面）`,
      defaultSize2D: [220, 200, 1],
      defaultSize3D: size3D,
      defaultColor: [0.36, 0.68, 0.94],
      itemKind: "node",
      nodeKind: "gltfModel",
      nodeProps: {
        gltfUrl: assetUrl,
        modelUrl: assetUrl,
        originAtBase: true,
        aiGenerated: true,
        aiGenerationKind: payload.generationKind,
        aiTargetFaces: payload.targetFaces,
      },
      tags: ["AI建模", "AI生成", baseName],
    }
    setCustomAiPresets((prev) => [...prev, newAiPreset])

    window.setTimeout(() => {
      engineHostRef.current?.focusMarkerView?.("", previewRes.modelNode.id, 0.7)
    }, 80)
    showToast(`AI生成模型「${baseName}」已完成并添加到场景`)
    appendLog(
      "system",
      "info",
      `AI生成模型「${baseName}」(${payload.generationKind}, ${payload.targetFaces} 面) -> ${assetUrl}`,
    )
    return null
  }

  function handleCreateModelPath(parentId: string) {
    const idSeed = newObjectId()
    let checkSeq = 0
    const previewRes = createModelPathChild({
      scene,
      parentId,
      makeId: () => `${idSeed}-${++checkSeq}`,
    })
    if (!previewRes.pathNode) return
    modelPathPreDraftRef.current = {
      pathId: previewRes.pathNode.id,
      parentId,
      sceneSnapshot: scene,
    }
    replaceSceneWithoutHistory((current) => {
      let innerSeq = 0
      return createModelPathChild({
        scene: current,
        parentId,
        makeId: () => `${idSeed}-${++innerSeq}`,
      }).nextScene
    })
    setSelectedTwinTarget({ kind: "node", id: previewRes.pathNode.id })
    setActiveModelPathId(previewRes.pathNode.id)
    const parent = (scene.nodes ?? []).find((n) => n.id === parentId)
    setModelViewportTool(
      parent?.kind === "vegetationBrush" ? "vegetation-path" : "library-path",
    )
    showToast("已创建模型路径，点击画布添加路径点，点击「完成」结束绘制")
  }

  function handleStartEditModelPath(pathNodeId: string) {
    const allNodes = scene.nodes ?? []
    const pathNode = allNodes.find((n) => n.id === pathNodeId)
    if (!pathNode) return
    modelPathPreDraftRef.current = null
    const parent = pathNode.parentId ? allNodes.find((n) => n.id === pathNode.parentId) : undefined
    setSelectedTwinTarget({ kind: "node", id: pathNode.id })
    setActiveModelPathId(pathNode.id)
    setModelViewportTool(parent?.kind === "vegetationBrush" ? "vegetation-path" : "library-path")
  }

  function finishModelPath(cancel: boolean) {
    const pathId = activeModelPathId
    const draftOrigin = modelPathPreDraftRef.current
    if (!cancel && pathId) {
      const targetNode = (scene.nodes ?? []).find((n) => n.id === pathId)
      const pts = Array.isArray(targetNode?.props?.points) ? targetNode.props.points : []
      if (pts.length < 2) {
        showToast("至少需要2个点")
        return
      }
      if (draftOrigin && draftOrigin.pathId === pathId) {
        const completedScene = scene
        modelPathPreDraftRef.current = null
        setActiveModelPathId(null)
        setModelViewportTool("none")
        replaceSceneWithoutHistory(() => draftOrigin.sceneSnapshot)
        replaceScene(() => completedScene, "添加模型路径")
        showToast("已完成模型路径绘制")
        return
      }
    }
    setActiveModelPathId(null)
    setModelViewportTool("none")
    if (cancel && pathId) {
      if (draftOrigin && draftOrigin.pathId === pathId) {
        modelPathPreDraftRef.current = null
        replaceSceneWithoutHistory(() => draftOrigin.sceneSnapshot)
        setSelectedTwinTarget({ kind: "node", id: draftOrigin.parentId })
        showToast("已取消路径绘制")
        return
      }
      replaceScene((current) => {
        const allNodes = current.nodes ?? []
        const target = allNodes.find((n) => n.id === pathId)
        const pts = Array.isArray(target?.props?.points) ? target.props.points : []
        if (pts.length > 0) return current
        const dropIds = new Set<string>([pathId])
        const queue = [pathId]
        while (queue.length > 0) {
          const curId = queue.pop()!
          for (const candidate of allNodes) {
            if (candidate.parentId === curId && !dropIds.has(candidate.id)) {
              dropIds.add(candidate.id)
              queue.push(candidate.id)
            }
          }
        }
        return {
          ...current,
          nodes: allNodes
            .filter((n) => !dropIds.has(n.id))
            .map((n) =>
              n.children?.some((cid) => dropIds.has(cid))
                ? { ...n, children: n.children.filter((cid) => !dropIds.has(cid)) }
                : n,
            ),
        }
      }, "取消空模型路径")
    }
    modelPathPreDraftRef.current = null
    showToast(cancel ? "已取消路径绘制" : "已完成模型路径绘制")
  }

  function cancelModelPlacement(): boolean {
    if (
      activeModelPathId &&
      selectedTwinTarget?.kind === "node" &&
      selectedTwinTarget.id === activeModelPathId
    ) {
      finishModelPath(true)
      return true
    }
    if (activeModelPathId) {
      setActiveModelPathId(null)
      setModelViewportTool("none")
      return true
    }
    if (modelViewportTool !== "none") {
      setModelViewportTool("none")
      showToast("已取消模型放置")
      return true
    }
    return false
  }

  function handleUpdatePathAuthoring(next: PathAuthoringState | null) {
    if (next) {
      if (!next.isNewDraft && pathAnimPreDraftRef.current?.pathId !== next.id) {
        pathAnimPreDraftRef.current = {
          pathId: next.id,
          isNewDraft: false,
          parentTarget: selectedTwinTarget,
          sceneSnapshot: scene,
          label: "编辑路径动画",
        }
      }
      setPathAuthoring(next)
      return
    }
    pathAnimPreDraftRef.current = null
    setPathAuthoring(null)
  }

  function cancelActivePathAuthoring() {
    if (!pathAuthoring) return
    const draft = pathAnimPreDraftRef.current
    if (draft && draft.pathId === pathAuthoring.id) {
      pathAnimPreDraftRef.current = null
      setPathAuthoring(null)
      replaceSceneWithoutHistory(() => draft.sceneSnapshot)
      if (draft.isNewDraft) {
        setSelectedTwinTarget(draft.parentTarget)
      }
      showToast("已取消路径绘制")
      return
    }
    if (pathAuthoring.initialWaypoints || pathAuthoring.initialOffset) {
      handleUpdateTwinScene(
        (prev) => restorePathAuthoringBaseline(prev, pathAuthoring),
        "取消路径编辑",
      )
    }
    pathAnimPreDraftRef.current = null
    setPathAuthoring(null)
    showToast("已取消路径编辑")
  }

  function commitActivePathAuthoring() {
    if (!pathAuthoring) return
    const draft = pathAnimPreDraftRef.current
    if (draft && draft.pathId === pathAuthoring.id) {
      const completedScene = scene
      pathAnimPreDraftRef.current = null
      setPathAuthoring(null)
      if (completedScene !== draft.sceneSnapshot) {
        replaceSceneWithoutHistory(() => draft.sceneSnapshot)
        replaceScene(() => completedScene, draft.label)
      }
      showToast(draft.isNewDraft ? "已完成路径绘制" : "已完成路径编辑")
      return
    }
    pathAnimPreDraftRef.current = null
    setPathAuthoring(null)
  }

  function handleDraftUpdatePathOffset(nodeId: string, nextOffset: Vector) {
    const updater = (prev: TwinSceneDocument): TwinSceneDocument => ({
      ...prev,
      nodes: (prev.nodes ?? []).map((n) =>
        n.id === nodeId ? { ...n, props: { ...n.props, offset: [...nextOffset] } } : n,
      ),
    })
    if (pathAnimPreDraftRef.current?.pathId === nodeId) {
      replaceSceneWithoutHistory((current) => {
        const nextDoc = updater({ schemaVersion: 2, ...current } as TwinSceneDocument)
        return { ...current, nodes: nextDoc.nodes }
      })
    } else {
      handleUpdateTwinScene(updater, "调整路径偏移")
    }
  }

  function cancelAuthoringOnEscape(): boolean {
    if (surfaceAuthoring) {
      cancelActiveSurfaceAuthoring()
      return true
    }
    if (particleAuthoring) {
      setParticleAuthoring(null)
      return true
    }
    if (pathAuthoring) {
      cancelActivePathAuthoring()
      return true
    }
    return cancelModelPlacement()
  }

  function popSurfaceAuthoringPointOnBackspace(): boolean {
    if (!isTwinEditMode || !surfaceAuthoring || surfaceAuthoring.draftPoints.length === 0) {
      return false
    }
    applySurfaceAuthoringUpdate(popSurfaceAuthoringPoint(surfaceAuthoring))
    return true
  }

  function handleSurfaceAuthoringKey(event: KeyboardEvent): boolean {
    if (!isTwinEditMode || !surfaceAuthoring) return false
    const act = resolveWaterAuthoringShortcutAction(event.key, surfaceAuthoring, {
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
    })
    if (!act) return false
    if (act.type === "commit") {
      commitSurfaceAuthoring()
      return true
    }
    if (act.type === "cancel") {
      cancelActiveSurfaceAuthoring()
      return true
    }
    if (act.type === "removePoint") {
      applySurfaceAuthoringUpdate(removeSurfaceAuthoringPoint(surfaceAuthoring, act.pointIndex))
      return true
    }
    if (act.type === "setRiverMode") {
      applySurfaceAuthoringUpdate({ ...surfaceAuthoring, riverToolMode: act.mode })
      return true
    }
    if (act.type === "adjustRiverWidth") {
      const curW =
        surfaceAuthoring.draftWidths?.[act.pointIndex] ??
        defaultRibbonWidthForKind(surfaceAuthoring.waterKind)
      applySurfaceAuthoringUpdate(
        adjustRiverAuthoringWidth(surfaceAuthoring, act.pointIndex, curW + act.deltaM),
      )
      return true
    }
    return false
  }

  function handleUndoLastLibraryPiece(managerId: string) {
    const preview = removeLastLibraryModelPiece(scene, managerId)
    if (!preview.removedName) return
    replaceScene(
      (current) => removeLastLibraryModelPiece(current, managerId).nextScene,
      `撤销放置「${preview.removedName}」`,
    )
    showToast(`已撤销放置「${preview.removedName}」`)
  }

  async function executeModelImport(payload: ModelImportSubmitPayload): Promise<string | null> {
    const { optimized } = payload
    const targetReplaceId = replaceModelTargetNodeId
    if (atCapacity && !targetReplaceId) {
      return "已达到图层数量上限"
    }

    for (const warning of optimized.manifest.warnings) {
      appendLog("system", "warn", warning)
    }

    let assetUrl = ""
    try {
      const uploaded = await projectsApi.uploadAsset(
        new Blob([optimized.bytes.slice().buffer as ArrayBuffer], { type: optimized.mimeType }),
        optimized.filename,
      )
      assetUrl = uploaded.url
    } catch (cause) {
      const errMsg = cause instanceof Error ? cause.message : "上传优化后 3D 模型失败"
      setError(errMsg)
      appendLog("system", "error", errMsg)
      return errMsg
    }

    const idSeed = newObjectId()

    if (targetReplaceId) {
      let preservedCount = 0
      replaceScene(
        (current) => {
          let seq = 0
          const res = replaceSceneModelPreservingChildOverrides({
            scene: current,
            rootNodeId: targetReplaceId,
            fileName: optimized.filename,
            assetUrl,
            manifest: optimized.manifest,
            makeId: () => `${idSeed}-${++seq}`,
          })
          preservedCount = res.preservedCount
          return res.nextScene
        },
        `替换场景模型「${optimized.filename}」`,
      )
      setSelectedTwinTarget({ kind: "node", id: targetReplaceId })
      showToast(
        preservedCount > 0
          ? `已替换场景模型并保留 ${preservedCount} 个同名子节点配置`
          : `已替换场景模型「${optimized.filename}」`,
      )
      appendLog(
        "system",
        "info",
        `已替换场景模型「${optimized.filename}」，保留 ${preservedCount} 个同名子节点配置`,
      )
      return null
    }

    const baseName =
      payload.customName?.trim() || optimized.filename.replace(/\.[^.]+$/, "") || "导入模型"
    const modelId = newObjectId()
    const inTwinEdit = Boolean(isTwinEditMode && editingTwinLayer)
    const existingTwin = inTwinEdit ? null : findTargetWhaleTwin()
    const whalePreset = COMPONENT_PRESETS.find((item) => item.id === "3d-whaletwin")
    const whaleId = newObjectId()

    let previewSeq = 0
    const previewRes = applyImportedModelToScene({
      fileName: optimized.filename,
      assetUrl,
      modelId,
      isTwinEditMode: inTwinEdit,
      currentScene: inTwinEdit ? scene : boardScene,
      existingTwin,
      whalePreset,
      whaleId,
      manifest: optimized.manifest,
      makeId: () => `${idSeed}-${++previewSeq}`,
      customName: payload.customName,
      placeAtOrigin: payload.placeAtOrigin,
    })

    replaceScene(
      (current) => {
        let innerSeq = 0
        return applyImportedModelToScene({
          fileName: optimized.filename,
          assetUrl,
          modelId,
          isTwinEditMode: inTwinEdit,
          currentScene: current,
          existingTwin: inTwinEdit
            ? null
            : (current.cuboids.find((l) => l.id === existingTwin?.id) ?? null),
          whalePreset,
          whaleId,
          manifest: optimized.manifest,
          makeId: () => `${idSeed}-${++innerSeq}`,
          customName: payload.customName,
          placeAtOrigin: payload.placeAtOrigin,
        }).nextScene
      },
      `导入 3D 模型「${baseName}」`,
      inTwinEdit ? previewRes.modelLayer.id : undefined,
    )

    if (!inTwinEdit) {
      setEditingTwinId(previewRes.editingTwinId ?? whaleId)
    }
    setSelectedIds([previewRes.modelLayer.id])
    setSelectedTwinTarget({ kind: "node", id: previewRes.modelNode.id })
    if (payload.focusCameraOnImport) {
      window.setTimeout(() => {
        engineHostRef.current?.focusMarkerView?.("", previewRes.modelNode.id, 0.7)
      }, 80)
    }
    showToast(
      `模型「${baseName}」导入完成（${optimized.manifest.nodes.length} 节点 / ${optimized.manifest.stats.optimizedTriangles} 面）`,
    )
    appendLog(
      "system",
      "info",
      `WASM 优化导入「${optimized.filename}」：${optimized.manifest.nodes.length} 节点，${optimized.manifest.instanceGroups.length} 共享实例组`,
    )
    return null
  }

  function importMap3dGeoJson(replaceNodeId?: string) {
    setReplaceMap3dTargetNodeId(replaceNodeId ?? null)
    setMap3dGeoJsonDialogOpen(true)
  }

  async function handleDrillDownMap3dRegion(regionNode: TwinSceneNode) {
    const allNodes = scene.nodes ?? []
    const rootNode = findMap3dRootForNode(regionNode, allNodes)
    if (!rootNode) return
    const subName =
      typeof regionNode.props?.mapSubRegionName === "string" &&
      regionNode.props.mapSubRegionName.trim()
        ? regionNode.props.mapSubRegionName.trim()
        : regionNode.name
    const parentStack = getMap3dDrillStack(rootNode)
    const parentAdcode = parentStack[parentStack.length - 1]?.adcode ?? resolveMap3dAdcode(rootNode)
    const targetAdcode = resolveAdminRegionAdcode(subName, parentAdcode) ?? 0
    if (parentAdcode && targetAdcode && targetAdcode === parentAdcode) {
      showToast(`已在「${subName}」层级`)
      return
    }
    showToast(`正在加载「${subName}」下级行政区...`)
    const geoPack = await loadMap3dDrillDownGeoPack({
      adcode: targetAdcode,
      regionName: subName,
      allNodes,
      regionNode,
      parentAdcode,
    })
    if (!geoPack) {
      showToast(`未能加载「${subName}」边界数据`)
      return
    }
    const nextEntry: Map3dDrillStackEntry = {
      adcode: targetAdcode,
      name: subName,
      regionKey: geoPack.regionKey || subName,
      ...(geoPack.albedoTextureUrl ? { albedoTextureUrl: geoPack.albedoTextureUrl } : {}),
      ...(geoPack.normalTextureUrl ? { normalTextureUrl: geoPack.normalTextureUrl } : {}),
      ...(geoPack.demTextureUrl ? { demTextureUrl: geoPack.demTextureUrl } : {}),
    }
    const nextStack = [...parentStack, nextEntry]
    replaceScene((cur) => {
      const res = applyMap3dDrillDownInScene({
        scene: cur,
        rootId: rootNode.id,
        targetAdcode,
        targetName: subName,
        geoPack,
        nextStack,
        makeId: newObjectId,
      })
      return res.scene
    }, `3D 地图下钻至「${subName}」`)
    selectTwinTarget({ kind: "node", id: rootNode.id })
    window.setTimeout(() => {
      engineHostRef.current?.focusMarkerView?.("", rootNode.id, 0.7)
    }, 60)
    showToast(`已下钻至「${subName}」（${geoPack.features.length} 个下级区域）`)
    appendLog("system", "info", `3D 地图已下钻至「${subName}」(${targetAdcode || "local"})`)
  }

  async function handleDrillUpMap3d(rootNode: TwinSceneNode, targetIndex: number) {
    const stack = getMap3dDrillStack(rootNode)
    const clampedIdx = Math.max(0, Math.min(stack.length - 1, targetIndex))
    const targetEntry = stack[clampedIdx]
    if (!targetEntry || clampedIdx === stack.length - 1) return
    const nextStack = stack.slice(0, clampedIdx + 1)
    const parentAdcode = clampedIdx > 0 ? stack[clampedIdx - 1]?.adcode : undefined
    showToast(`正在返回「${targetEntry.name}」...`)
    const geoPack = await loadMap3dDrillDownGeoPack({
      adcode: targetEntry.adcode,
      regionName: targetEntry.regionKey || targetEntry.name,
      parentAdcode,
    })
    if (!geoPack) {
      showToast(`未能恢复「${targetEntry.name}」边界数据`)
      return
    }
    replaceScene((cur) => {
      const res = applyMap3dDrillDownInScene({
        scene: cur,
        rootId: rootNode.id,
        targetAdcode: targetEntry.adcode,
        targetName: targetEntry.name,
        geoPack,
        nextStack,
        makeId: newObjectId,
      })
      return res.scene
    }, `3D 地图返回「${targetEntry.name}」`)
    selectTwinTarget({ kind: "node", id: rootNode.id })
    window.setTimeout(() => {
      engineHostRef.current?.focusMarkerView?.("", rootNode.id, 0.7)
    }, 60)
    showToast(`已返回「${targetEntry.name}」`)
  }

  function handleGenerateMap3dShowcase(mapRoot: TwinSceneNode) {
    const allNodes = scene.nodes ?? []
    const timelineRows = buildSampleMap3dTimelineRows(mapRoot, allNodes)
    const samplePois = buildSampleMap3dPoiRows(mapRoot, allNodes)
    const showcaseProps: Record<string, unknown> = {
      timelineEnabled: true,
      timelineField: "year",
      timelineAutoPlay: true,
      timelineLoop: true,
      timelineIntervalSec: 2.2,
      dataSourceScope: "own",
      ownDataJson: JSON.stringify(timelineRows, null, 2),
      controlValueNameField: "name",
      controlValueField: "value",
      controlValueLabel: "综合指数",
      controlValueChoroplethEnabled: true,
      controlColorRampPreset: "ocean",
      controlValueLiftMax: 0.16,
      controlPopupInjectEnabled: true,
      regionLabelsVisible: true,
      regionLabelShowValue: true,
      regionLabelDeclutter: true,
      regionVizBarsEnabled: true,
      regionVizBarMaxHeight: 1.05,
      regionVizFlylinesEnabled: true,
      regionVizRipplesEnabled: true,
      regionVizRippleTopN: 3,
      regionVizHoloBaseEnabled: true,
      regionVizBorderFlowEnabled: true,
      showRegionLegend: true,
      map3dPoiEnabled: true,
      map3dPoiShowLabels: true,
      map3dPoiJson: JSON.stringify(samplePois, null, 2),
      map3dHeatmapEnabled: true,
      map3dLinkageBroadcastEnabled: true,
      map3dReverseLinkageEnabled: true,
    }
    const patchNodesForShowcase = (prevNodes: readonly TwinSceneNode[]): TwinSceneNode[] => {
      const byId = new Map<string, TwinSceneNode>()
      for (const n of prevNodes) byId.set(n.id, n)
      const belongsToRoot = (n: TwinSceneNode): boolean => {
        let cur: TwinSceneNode | undefined = n.parentId ? byId.get(n.parentId) : undefined
        for (let i = 0; i < 12 && cur; i += 1) {
          if (cur.id === mapRoot.id) return true
          cur = cur.parentId && cur.parentId !== cur.id ? byId.get(cur.parentId) : undefined
        }
        return false
      }
      return prevNodes.map((n) => {
        if (n.id === mapRoot.id) {
          return {
            ...n,
            selectable: true,
            highlightOnPick: true,
            props: { ...n.props, ...showcaseProps },
          }
        }
        if (isMap3dSubGroupNode(n) && belongsToRoot(n)) {
          return { ...n, selectable: true, highlightOnPick: true }
        }
        return n
      })
    }

    const upgradedRoot: TwinSceneNode = {
      ...mapRoot,
      selectable: true,
      highlightOnPick: true,
      props: { ...mapRoot.props, ...showcaseProps },
    }
    const pairedLayerId =
      typeof mapRoot.props?.sourceLayerId === "string" ? mapRoot.props.sourceLayerId : undefined

    const patchTargetScene = (cur: EditableScene): EditableScene => ({
      ...cur,
      nodes: patchNodesForShowcase(cur.nodes ?? []),
      cuboids: (cur.cuboids ?? []).map((layer) => {
        if (editingTwinId && layer.id === editingTwinId && layer.twinScene) {
          return {
            ...layer,
            twinScene: {
              ...layer.twinScene,
              nodes: patchNodesForShowcase(layer.twinScene.nodes ?? []),
            },
          }
        }
        if (pairedLayerId && layer.id === pairedLayerId) {
          return {
            ...layer,
            selectable: true,
            highlightOnPick: true,
            nodeExt: { ...layer.nodeExt, ...showcaseProps },
          }
        }
        return layer
      }),
    })

    const nextBoards = boards.map((b) =>
      b.id === active.id ? { ...b, scene: patchTargetScene(b.scene) } : b,
    )
    const nextForeboard = buildMap3dLinkedShowcaseForeboard({
      projectId: project.id,
      mapRoot: upgradedRoot,
      allNodes,
      boardSettings: active.settings,
      existingForeboard: foreboard,
    })

    commitSnapshot(
      {
        boards: nextBoards,
        foreboard: nextForeboard,
      },
      "一键生成 2D+3D 联动态势大屏",
    )
    showToast("已生成「前景看板」2D联动图表并开启5年时间轴动态演进（点击预览即可交互）")
    appendLog("system", "info", "已装配 3D 地图 + 前景 2D 图表双向联动态势大屏")
  }

  async function executeMap3dGeoJsonImport(
    file: File,
    extrudeHeight?: number,
  ): Promise<string | null> {
    if (atCapacity && !replaceMap3dTargetNodeId) {
      return "已达到图层数量上限"
    }
    const targetReplaceId = replaceMap3dTargetNodeId

    let rawText = ""
    try {
      rawText = await file.text()
    } catch (cause) {
      const errMsg = cause instanceof Error ? cause.message : "读取 GeoJSON 文件失败"
      setError(errMsg)
      appendLog("system", "error", errMsg)
      return errMsg
    }

    const baseName = file.name.replace(/\.(geo)?json$/i, "").trim() || "导入GeoJSON地图"
    const parsed = parseGeoJsonToMap3dFeatures(rawText, baseName)
    if (!parsed.ok) {
      setError(parsed.error)
      appendLog("system", "error", parsed.error)
      return parsed.error
    }

    const prepareTargetScene = (
      src: EditableScene,
    ): { target: EditableScene; style: "tech" | "realistic" } => {
      if (!targetReplaceId || !src.nodes) {
        return { target: src, style: "tech" }
      }
      const oldNode = src.nodes.find((n) => n.id === targetReplaceId)
      const prevStyle = oldNode?.props?.map3dStyle === "realistic" ? "realistic" : "tech"
      const cascaded = removeTwinNodesCascade(src.nodes, [targetReplaceId]).nodes ?? []
      const remainingNodeIds = new Set(cascaded.map((n) => n.id))
      const removedNodes = src.nodes.filter((n) => !remainingNodeIds.has(n.id))
      const oldPairedLayerId =
        typeof oldNode?.props?.sourceLayerId === "string" ? oldNode.props.sourceLayerId : undefined
      const cleanedCuboids = oldPairedLayerId
        ? src.cuboids.filter((c) => c.id !== oldPairedLayerId)
        : src.cuboids
      const cleanedMaterials = cleanupOrphanedAoRegionMaterials(
        removedNodes,
        cascaded,
        src.materials,
      )
      return {
        target: {
          ...src,
          cuboids: cleanedCuboids,
          nodes: cascaded,
          ...(cleanedMaterials ? { materials: cleanedMaterials } : {}),
        },
        style: prevStyle,
      }
    }

    const idSeed = newObjectId()
    let checkSeq = 0
    const initialPrep = prepareTargetScene(scene)
    const previewRes = buildGeoJsonMap3dCreationResult({
      scene: initialPrep.target,
      parsed,
      fileName: file.name,
      makeId: () => `${idSeed}-${++checkSeq}`,
      style: initialPrep.style,
      extrudeHeight,
    })

    setReplaceMap3dTargetNodeId(null)
    replaceScene(
      (current) => {
        let innerSeq = 0
        const innerPrep = prepareTargetScene(current)
        const built = buildGeoJsonMap3dCreationResult({
          scene: innerPrep.target,
          parsed,
          fileName: file.name,
          makeId: () => `${idSeed}-${++innerSeq}`,
          style: innerPrep.style,
          extrudeHeight,
        })
        const framed = applyMap3dLookAtCamera(built.nextScene, built.rootNode.id)
        return framed.ok ? framed.nextScene : built.nextScene
      },
      targetReplaceId
        ? `替换 3D 地图 GeoJSON「${previewRes.rootNode.name}」`
        : `导入 GeoJSON 3D 地图「${previewRes.rootNode.name}」`,
      [previewRes.layer.id],
    )
    setSelectedTwinTarget({ kind: "node", id: previewRes.rootNode.id })
    map3dOriginDecisionHandledRef.current = false
    setPendingMap3dOriginPrompt(previewRes.originPrompt)
    appendLog("dev", "info", `已导入 GeoJSON 3D 地图「${previewRes.rootNode.name}」(${file.name})`)
    return null
  }

  async function handleMap3dGeoJsonFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return
    await executeMap3dGeoJsonImport(file)
  }

  async function handleModelFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file || atCapacity) return

    const rawBytes = new Uint8Array(await file.arrayBuffer())
    const validation = validateAssetFileInput({ name: file.name, size: file.size }, rawBytes, {
      allowMultipart: true,
    })
    if (!validation.ok) {
      const errMsg = validation.error ?? "不支持的 3D 模型或资源文件格式"
      setError(errMsg)
      appendLog("system", "error", errMsg)
      return
    }
    for (const warning of validation.warnings) {
      showToast(warning)
      appendLog("system", "warn", warning)
    }

    const uploadBytes = validation.normalizedBytes ?? rawBytes
    const extractedGlb = extractGlbPbrMaterials(uploadBytes)
    let assetUrl = ""
    try {
      const uploadFileName = validation.normalizedFileName ?? file.name
      const uploaded = await projectsApi.uploadAsset(
        new Blob([uploadBytes.slice().buffer as ArrayBuffer], { type: validation.mimeType }),
        uploadFileName,
      )
      assetUrl = uploaded.url
    } catch (cause) {
      const errMsg = cause instanceof Error ? cause.message : "上传 3D 模型失败"
      setError(errMsg)
      appendLog("system", "error", errMsg)
      return
    }

    const baseName = file.name.replace(/\.[^.]+$/, "") || "导入模型"
    const modelId = newObjectId()
    const inTwinEdit = Boolean(isTwinEditMode && editingTwinLayer)
    const existingTwin = inTwinEdit ? null : findTargetWhaleTwin()
    const whalePreset = COMPONENT_PRESETS.find((item) => item.id === "3d-whaletwin")
    const whaleId = newObjectId()
    const previewRes = applyImportedModelToScene({
      fileName: file.name,
      assetUrl,
      modelId,
      isTwinEditMode: inTwinEdit,
      currentScene: inTwinEdit ? scene : boardScene,
      existingTwin,
      whalePreset,
      whaleId,
      extractedGlb,
    })

    replaceScene(
      (current) =>
        applyImportedModelToScene({
          fileName: file.name,
          assetUrl,
          modelId,
          isTwinEditMode: inTwinEdit,
          currentScene: current,
          existingTwin: inTwinEdit
            ? null
            : (current.cuboids.find((l) => l.id === existingTwin?.id) ?? null),
          whalePreset,
          whaleId,
          extractedGlb,
        }).nextScene,
      `导入 3D 模型「${baseName}」`,
      inTwinEdit ? previewRes.modelLayer.id : undefined,
    )

    if (!inTwinEdit) {
      setEditingTwinId(previewRes.editingTwinId ?? whaleId)
    }
    setSelectedIds([previewRes.modelLayer.id])
    setSelectedTwinTarget({ kind: "cuboid", id: previewRes.modelLayer.id })
    showToast("模板添加完成！")
    appendLog(
      "system",
      "info",
      previewRes.createdNewWhaleTwin
        ? `已创建鲸孪生场景并导入模型「${file.name}」`
        : `已导入 3D 模型「${file.name}」`,
    )
  }

  function updateLayer(id: string, patch: Partial<Omit<EditableLayer, "id">>, label = "修改组件属性") {
    replaceScene(
      (current) => {
        const prev = current.cuboids.find((layer) => layer.id === id)
        const isPhysicalPanel = Boolean(prev && board && isBoardGroupPanel(prev))
        const descendantIds = prev && isPhysicalPanel
          ? new Set(collectLayerDescendants(current.cuboids, id))
          : prev?.kit
          ? new Set(collectKitDescendantIds(current.cuboids, id))
          : null
        const cascadeHidden = !isPhysicalPanel && patch.hidden !== undefined
        const cascadeLocked = !isPhysicalPanel && patch.locked !== undefined
        const [dx, dz] = prev && isPhysicalPanel
          ? boardPanelContentTranslation(prev, patch)
          : [
              prev && patch.center !== undefined ? patch.center[0] - prev.center[0] : 0,
              prev && patch.center !== undefined ? patch.center[2] - prev.center[2] : 0,
            ]
        const cascadeMove =
          Boolean(descendantIds && descendantIds.size > 0) &&
          (patch.center !== undefined || (isPhysicalPanel && patch.size !== undefined)) &&
          (Math.abs(dx) > 1e-9 || Math.abs(dz) > 1e-9)

        const nextNodes =
          current.view === "scene" || isTwinEditMode
            ? syncPairedTwinNodesForLayerPatch(current.nodes, id, prev, patch)
            : current.nodes
        const nextCameras =
          current.view === "scene" || isTwinEditMode
            ? syncTwinCameraForLayerPatch(current.cameras, id, patch)
            : current.cameras
        const nextMaterials =
          nextNodes !== current.nodes
            ? syncAoRegionMaterialsFromNodes(nextNodes, current.materials)
            : current.materials
        const matchedNode = !prev ? current.nodes?.find((n) => n.id === id) : undefined
        const pairedCuboidId =
          typeof matchedNode?.props?.sourceLayerId === "string"
            ? matchedNode.props.sourceLayerId
            : undefined

        const mappedCuboids = current.cuboids.map((layer) => {
          if (layer.id === id || (pairedCuboidId !== undefined && layer.id === pairedCuboidId)) {
            return { ...layer, ...patch }
          }
          if (!descendantIds || !descendantIds.has(layer.id)) {
            return layer
          }
          let next = layer
          let changed = false
          if (cascadeHidden && next.hidden !== patch.hidden) {
            next = { ...next, hidden: patch.hidden }
            changed = true
          }
          if (cascadeLocked && next.locked !== patch.locked) {
            next = { ...next, locked: patch.locked }
            changed = true
          }
          if (cascadeMove && (isPhysicalPanel || !layer.locked)) {
            next = {
              ...next,
              center: [
                clamp(layer.center[0] + dx, -10_000, 10_000),
                layer.center[1],
                clamp(layer.center[2] + dz, -10_000, 10_000),
              ],
            }
            changed = true
          }
          return changed ? next : layer
        })

        const withPipeBounds = syncConnectedPipeBounds(mappedCuboids)
        const withTopo =
          patch.center !== undefined || patch.size !== undefined || patch.rotation !== undefined
            ? (() => {
                const updatedLayer = withPipeBounds.find((l) => l.id === id)
                if (updatedLayer && isTopologyConnectorLayer(updatedLayer)) {
                  const snapped = snapConnectorEndpointsToPorts(updatedLayer, withPipeBounds)
                  return snapped === updatedLayer
                    ? withPipeBounds
                    : withPipeBounds.map((l) => (l.id === id ? snapped : l))
                }
                return reattachTopologyConnectors(withPipeBounds, [id])
              })()
            : withPipeBounds

        return {
          ...current,
          ...(nextNodes !== current.nodes ? { nodes: nextNodes } : {}),
          ...(nextCameras !== current.cameras ? { cameras: nextCameras } : {}),
          ...(nextMaterials !== current.materials ? { materials: nextMaterials } : {}),
          cuboids: withTopo,
        }
      },
      label,
    )
  }

  function batchUpdateLayers(
    updates: { id: string; patch: Partial<Omit<EditableLayer, "id">> }[],
    label = "批量更新组件",
  ) {
    if (updates.length === 0) return
    const patchMap = new Map(updates.map((u) => [u.id, u.patch]))
    replaceScene(
      (current) => {
        let nextNodes = current.nodes
        if (current.view === "scene" || isTwinEditMode) {
          for (const { id, patch } of updates) {
            const prev = current.cuboids.find((l) => l.id === id)
            nextNodes = syncPairedTwinNodesForLayerPatch(nextNodes, id, prev, patch)
          }
        }
        const nextMaterials =
          nextNodes !== current.nodes
            ? syncAoRegionMaterialsFromNodes(nextNodes, current.materials)
            : current.materials
        const mappedCuboids = current.cuboids.map((layer) => {
          const patch = patchMap.get(layer.id)
          return patch ? { ...layer, ...patch } : layer
        })
        return {
          ...current,
          ...(nextNodes !== current.nodes ? { nodes: nextNodes } : {}),
          ...(nextMaterials !== current.materials ? { materials: nextMaterials } : {}),
          cuboids: syncConnectedPipeBounds(mappedCuboids),
        }
      },
      label,
    )
  }

  function handleConnectPipe(
    fromLayerId: string,
    toLayerId: string,
    options?: { pipeStyle?: PipeStyleKind; routeMode?: PipeRouteMode },
  ) {
    if (!fromLayerId || !toLayerId || fromLayerId === toLayerId) return
    let createdId = ""
    let toastMsg = ""
    replaceScene((current) => {
      if (current.cuboids.length >= 512) {
        toastMsg = "画布图层已达上限（512），无法新增流动管线"
        return current
      }
      const fromIdx = current.cuboids.findIndex((l) => l.id === fromLayerId)
      const toIdx = current.cuboids.findIndex((l) => l.id === toLayerId)
      if (fromIdx < 0 || toIdx < 0) return current
      const fromLayer = current.cuboids[fromIdx]
      const toLayer = current.cuboids[toIdx]
      const pipeLayer = createConnectedPipeLayer(fromLayer, toLayer, {
        pipeStyle: options?.pipeStyle ?? "water",
        routeMode: options?.routeMode ?? "iso",
        existingLayers: current.cuboids,
      })
      createdId = pipeLayer.id
      toastMsg = `已创建流动管线：${fromLayer.name ?? fromLayer.id} → ${toLayer.name ?? toLayer.id}`
      const insertAt = Math.min(fromIdx, toIdx)
      const nextCuboids = current.cuboids.slice()
      nextCuboids.splice(insertAt, 0, pipeLayer)
      return {
        ...current,
        cuboids: nextCuboids,
      }
    }, "添加流动管线连接")
    if (createdId) {
      setSelectedIds([createdId])
      setLiveTransform(null)
    }
    if (toastMsg) {
      showToast(toastMsg)
    }
  }

  function resizeLayer(
    id: string,
    nextCenter: Vector,
    nextSize: Vector,
    nextRotation?: number,
    label?: string,
    nextRotationEuler?: Vector,
  ) {
    const clampedSize: Vector = board
      ? [
          clamp(nextSize[0], MIN_POSITIVE_F32, boardWidth),
          nextSize[1],
          clamp(nextSize[2], MIN_POSITIVE_F32, boardHeight),
        ]
      : [
          clamp(nextSize[0], 0.001, 10_000),
          clamp(nextSize[1], 0.001, 10_000),
          clamp(nextSize[2], 0.001, 10_000),
        ]
    const clampedCenter: Vector = board
      ? [
          clamp(nextCenter[0], -boardWidth / 2, boardWidth / 2),
          nextCenter[1],
          clamp(nextCenter[2], -boardHeight / 2, boardHeight / 2),
        ]
      : [
          clamp(nextCenter[0], -10_000, 10_000),
          clamp(nextCenter[1], -10_000, 10_000),
          clamp(nextCenter[2], -10_000, 10_000),
        ]
    const patch: Partial<Omit<EditableLayer, "id">> = {
      center: clampedCenter,
      size: clampedSize,
      ...(nextRotationEuler
        ? {
            rotateX: Number(clamp(nextRotationEuler[0], -360, 360).toFixed(1)),
            rotation: Number(clamp(nextRotationEuler[1], -360, 360).toFixed(1)),
            rotateY: Number(clamp(nextRotationEuler[2], -360, 360).toFixed(1)),
          }
        : nextRotation !== undefined && Number.isFinite(nextRotation)
          ? { rotation: Number(clamp(nextRotation, -360, 360).toFixed(1)) }
          : {}),
    }
    updateLayer(id, patch, label || "调整组件尺寸")
  }

  function expandCentersWithPanelDescendants(
    cuboids: readonly EditableLayer[],
    nextCentersById: ReadonlyMap<string, Vector>,
    clampToBounds: boolean,
  ): Map<string, Vector> {
    const expanded = new Map<string, Vector>()
    const clampPos = (pos: Vector): Vector =>
      clampToBounds
        ? board
          ? [
              clamp(pos[0], -boardWidth / 2, boardWidth / 2),
              pos[1],
              clamp(pos[2], -boardHeight / 2, boardHeight / 2),
            ]
          : [
              clamp(pos[0], -10_000, 10_000),
              clamp(pos[1], -10_000, 10_000),
              clamp(pos[2], -10_000, 10_000),
            ]
        : pos
    for (const [id, pos] of nextCentersById) {
      expanded.set(id, clampPos(pos))
    }
    if (!board) return expanded
    const byId = new Map(cuboids.map((layer) => [layer.id, layer]))
    for (const [id, nextPos] of nextCentersById) {
      const movedLayer = byId.get(id)
      if (!movedLayer) continue
      const clampedNext = expanded.get(id) ?? nextPos
      const dx = clampedNext[0] - movedLayer.center[0]
      const dz = clampedNext[2] - movedLayer.center[2]
      if (Math.abs(dx) < 1e-6 && Math.abs(dz) < 1e-6) continue
      const descendants = isBoardGroupPanel(movedLayer)
        ? collectLayerDescendants(cuboids, movedLayer.id)
        : movedLayer.kit
          ? collectKitDescendantIds(cuboids, movedLayer.id)
          : new Set<string>()
      for (const descId of descendants) {
        if (expanded.has(descId)) continue
        const desc = byId.get(descId)
        if (!desc) continue
        expanded.set(descId, [
          Number((desc.center[0] + dx).toFixed(3)),
          desc.center[1],
          Number((desc.center[2] + dz).toFixed(3)),
        ])
      }
    }
    return expanded
  }

  function handleMultiMoveLayers(moves: { id: string; center: Vector }[], label: string) {
    if (moves.length === 0) return
    const rawMap = new Map(moves.map((m) => [m.id, m.center]))
    replaceScene(
      (current) => {
        const effectiveStates = board ? resolveLayerEffectiveStates(current.cuboids) : null
        const unlockedMap = new Map<string, Vector>()
        for (const [id, pos] of rawMap) {
          const layer = current.cuboids.find((item) => item.id === id)
          if (!layer) continue
          if (effectiveStates?.get(id)?.locked ?? layer.locked) continue
          unlockedMap.set(id, pos)
        }
        if (unlockedMap.size === 0) return current
        const finalCenters = expandCentersWithPanelDescendants(current.cuboids, unlockedMap, true)
        let nextNodes = current.nodes
        const nextCuboids = current.cuboids.map((layer) => {
          const next = finalCenters.get(layer.id)
          if (!next) return layer
          if (current.view === "scene" || isTwinEditMode) {
            nextNodes = syncPairedTwinNodesForLayerPatch(nextNodes, layer.id, layer, {
              center: next,
            })
          }
          return { ...layer, center: next }
        })
        return {
          ...current,
          ...(nextNodes !== current.nodes ? { nodes: nextNodes } : {}),
          cuboids: nextCuboids,
        }
      },
      label,
    )
  }

  const syncSceneCameraPose = <T extends EditableScene>(
    currentTwin: T,
    camera: { position: Vector; target: Vector },
  ): T => {
    const cams = currentTwin.cameras
    if (!cams || cams.length === 0) return { ...currentTwin, camera }
    const mainId = currentTwin.sceneSettings?.mainCameraId
    const idx = mainId ? cams.findIndex((c) => c.id === mainId) : 0
    const targetIdx = idx >= 0 ? idx : 0
    return {
      ...currentTwin,
      camera,
      cameras: cams.map((c, i) => (i === targetIdx ? { ...c, pose: camera } : c)),
    }
  }

  function handleCameraChange(camera: { position: Vector; target: Vector }, commit: boolean) {
    if (!editingTwinLayer || !shouldPersistCameraChange(commit)) return
    replaceScene((current) => syncSceneCameraPose(current, camera), "调整三维视角")
  }

  function handleEmbeddedCameraChange(
    layerId: string,
    camera: { position: Vector; target: Vector },
  ) {
    if (editingTwinLayer) return
    const syncLayerCamera = (layer: EditableLayer): EditableLayer => {
      if (layer.id !== layerId || !isWhaleTwinLayer(layer)) return layer
      const baseTwin = resolveLayerTwinScene(layer)
      const currentPose = resolveSceneMainCameraPose(baseTwin)
      if (currentPose && cameraPosesApproxEqual(currentPose, camera)) return layer
      const nextTwin = { ...syncSceneCameraPose(baseTwin, camera), view: "scene" as const }
      const nextKit = syncTwinSceneBackToCityBuilderKit(layer, nextTwin)
      return {
        ...layer,
        twinScene: nextTwin,
        ...(nextKit !== layer.kit ? { kit: nextKit } : {}),
      }
    }
    const { live } = resolveLiveBoardTarget()
    const currentScene =
      live.activeRole === "fore" && live.foreboard
        ? live.foreboard.scene
        : live.activeRole === "back" && live.backboard
          ? live.backboard.scene
          : (live.boards.find((b) => b.id === live.activeId) ?? live.boards[0])?.scene
    const targetInActive = currentScene?.cuboids.find((l) => l.id === layerId && isWhaleTwinLayer(l))
    if (targetInActive) {
      const currentPose = resolveSceneMainCameraPose(resolveLayerTwinScene(targetInActive))
      if (currentPose && cameraPosesApproxEqual(currentPose, camera)) return
      replaceScene(
        (current) => ({
          ...current,
          cuboids: current.cuboids.map(syncLayerCamera),
        }),
        "调整三维视角",
      )
      return
    }
    if (live.activeRole === "board" && live.backboard) {
      const targetInBack = live.backboard.scene.cuboids.find(
        (l) => l.id === layerId && isWhaleTwinLayer(l),
      )
      if (!targetInBack) return
      const currentPose = resolveSceneMainCameraPose(resolveLayerTwinScene(targetInBack))
      if (currentPose && cameraPosesApproxEqual(currentPose, camera)) return
      commitSnapshot(
        {
          backboard: {
            ...live.backboard,
            scene: {
              ...live.backboard.scene,
              cuboids: live.backboard.scene.cuboids.map(syncLayerCamera),
            },
          },
        },
        "调整三维视角",
      )
    }
  }

  function handleGroupSelection() {
    if (board && !isTwinEditMode) {
      if (selectedIds.length === 0) return
      handleWrapInGroup(selectedIds)
      return
    }
    const grouped = groupSelectedLayers(scene.cuboids, selectedIds, newObjectId)
    if (!grouped) return
    replaceScene(
      (current) => {
        const res = groupSelectedLayers(current.cuboids, selectedIds, () => grouped.groupId)
        return res ? { ...current, cuboids: res.layers } : current
      },
      `合并到${grouped.groupName}`,
      grouped.memberIds,
    )
    appendLog("system", "info", `已将 ${grouped.memberIds.length} 个组件合并到「${grouped.groupName}」`)
  }

  function handleUngroupSelection(targetIds: string[] = selectedIds) {
    const panels = board ? ungroupBoardPanels(scene.cuboids, targetIds) : null
    if (panels) {
      replaceScene((current) => {
        const result = ungroupBoardPanels(current.cuboids, targetIds)
        return result ? { ...current, cuboids: result.layers } : current
      }, "取消分组", [])
      appendLog("system", "info", "已取消所选组件分组")
      return
    }
    const ungrouped = ungroupSelectedLayers(scene.cuboids, targetIds)
    if (!ungrouped) return
    replaceScene(
      (current) => {
        const res = ungroupSelectedLayers(current.cuboids, targetIds)
        return res ? { ...current, cuboids: res.layers } : current
      },
      "取消分组",
    )
    appendLog("system", "info", "已取消所选组件分组")
  }

  function duplicateLayer(id: string) {
    const index = scene.cuboids.findIndex((layer) => layer.id === id)
    if (index < 0 || atCapacity) return
    const source = scene.cuboids[index]
    const baseName = source.name?.trim() || `${objectLabel} ${index + 1}`
    const duplicatedName = `${Array.from(baseName).slice(0, 117).join("")} 副本`
    const descIds = board && !isTwinEditMode
      ? collectLayerDescendants(scene.cuboids, id)
      : source.kit ? collectKitDescendantIds(scene.cuboids, id) : []

    if (descIds.length === 0) {
      const duplicateId = newObjectId()
      const nextUid = source.kit?.sourceUid ? newObjectId() : undefined
      const cloned = structuredClone(source)
      const duplicate: EditableLayer = {
        ...cloned,
        id: duplicateId,
        interactions: cloneLayerInteractions(cloned.interactions, new Map([[source.id, duplicateId]])),
        name: duplicatedName,
        center: board
          ? [
              Math.min(boardWidth / 2, source.center[0] + 0.4),
              source.center[1],
              Math.min(boardHeight / 2, source.center[2] + 0.4),
            ]
          : [source.center[0] + 0.5, source.center[1], source.center[2] + 0.5],
        locked: false,
        ...(cloned.kit && nextUid
          ? {
              kit: {
                ...cloned.kit,
                sourceUid: nextUid,
                label: duplicatedName,
                source: cloned.kit.source
                  ? { ...cloned.kit.source, uid: nextUid, name: duplicatedName }
                  : cloned.kit.source,
              },
            }
          : {}),
      }
      const cuboids = scene.cuboids.slice()
      cuboids.splice(index + 1, 0, duplicate)
      replaceScene((current) => ({ ...current, cuboids }), `复制组件「${baseName}」`, duplicate.id)
      return
    }

    const subtreeSet = new Set([id, ...descIds])
    const subtreeIndices: number[] = []
    const subtreeLayers: EditableLayer[] = []
    scene.cuboids.forEach((layer, idx) => {
      if (subtreeSet.has(layer.id)) {
        subtreeIndices.push(idx)
        subtreeLayers.push(layer)
      }
    })
    if (scene.cuboids.length + subtreeLayers.length > MAX_CUBOIDS) {
      setError("复制该容器后将超出单个看板 512 个图层上限")
      appendLog("system", "warn", `复制容器「${baseName}」失败：超出 512 个图层上限`)
      return
    }

    const idMap = new Map<string, string>()
    const uidMap = new Map<string, string>()
    for (const item of subtreeLayers) {
      idMap.set(item.id, newObjectId())
      if (item.kit?.sourceUid && !uidMap.has(item.kit.sourceUid)) {
        uidMap.set(item.kit.sourceUid, newObjectId())
      }
    }
    const remapGroup = !source.kit?.parentUid
    const groupRemap = new Map<string, string>()
    if (remapGroup) {
      for (const item of subtreeLayers) {
        if (item.groupId && !groupRemap.has(item.groupId)) {
          groupRemap.set(item.groupId, newObjectId())
        }
      }
    }

    const dx = board ? 0.4 : 0.5
    const dz = board ? 0.4 : 0.5
    const clonedSubtree: EditableLayer[] = subtreeLayers.map((item) => {
      const cloned = structuredClone(item)
      const nextId = idMap.get(item.id) ?? newObjectId()
      const isRoot = item.id === id
      const nextName = isRoot ? duplicatedName : cloned.name
      const nextGroupId =
        remapGroup && cloned.groupId
          ? (groupRemap.get(cloned.groupId) ?? cloned.groupId)
          : cloned.groupId
      const nextGroupName =
        remapGroup && isRoot && cloned.groupName ? duplicatedName : cloned.groupName
      const remappedKit = cloned.kit
        ? (() => {
            const nextSourceUid = cloned.kit.sourceUid
              ? (uidMap.get(cloned.kit.sourceUid) ?? cloned.kit.sourceUid)
              : undefined
            const nextParentUid = cloned.kit.parentUid
              ? (uidMap.get(cloned.kit.parentUid) ?? cloned.kit.parentUid)
              : undefined
            const nextInteractionsByState = cloned.kit.interactionsByState
              ? Object.fromEntries(
                  Object.entries(cloned.kit.interactionsByState).map(([k, rules]) => [
                    k,
                    cloneLayerInteractions(rules, idMap) ?? [],
                  ]),
                )
              : undefined
            const nextSource = cloned.kit.source
              ? {
                  ...cloned.kit.source,
                  ...(nextSourceUid ? { uid: nextSourceUid } : {}),
                  ...(isRoot ? { name: duplicatedName } : {}),
                }
              : cloned.kit.source
            return {
              ...cloned.kit,
              ...(isRoot ? { label: duplicatedName } : {}),
              ...(nextSourceUid ? { sourceUid: nextSourceUid } : {}),
              ...(nextParentUid ? { parentUid: nextParentUid } : {}),
              ...(nextInteractionsByState ? { interactionsByState: nextInteractionsByState } : {}),
              source: nextSource,
            }
          })()
        : undefined

      return {
        ...cloned,
        id: nextId,
        ...(cloned.parentId ? { parentId: idMap.get(cloned.parentId) ?? cloned.parentId } : {}),
        name: nextName,
        ...(nextGroupId ? { groupId: nextGroupId } : {}),
        ...(nextGroupName ? { groupName: nextGroupName } : {}),
        interactions: cloneLayerInteractions(cloned.interactions, idMap),
        center: [
          clamp(cloned.center[0] + dx, -10_000, 10_000),
          cloned.center[1],
          clamp(cloned.center[2] + dz, -10_000, 10_000),
        ],
        locked: false,
        ...(remappedKit ? { kit: remappedKit } : {}),
      }
    })

    const cuboids = scene.cuboids.slice()
    const insertAt = (subtreeIndices[subtreeIndices.length - 1] ?? index) + 1
    cuboids.splice(insertAt, 0, ...clonedSubtree)
    const clonedRootId = idMap.get(id) ?? clonedSubtree[0].id
    replaceScene((current) => ({ ...current, cuboids }), `复制组件「${baseName}」`, [clonedRootId])
  }

  function cleanupRemovedPhysicsBodyRefs(
    nodes: NonNullable<EditableScene["nodes"]>,
    removedIds: ReadonlySet<string>,
  ): NonNullable<EditableScene["nodes"]> {
    if (removedIds.size === 0) return nodes
    const unboundParents = new Set<string>()
    let nextNodes = nodes.map((n) => {
      if (n.props?.kitPieceType !== "physics-constraint") return n
      const bodyA =
        n.constraint?.bodyANodeId ??
        (typeof n.props?.bodyANodeId === "string"
          ? n.props.bodyANodeId
          : typeof n.props?.["body-a-id"] === "string"
            ? n.props["body-a-id"]
            : "")
      if (!bodyA || !removedIds.has(bodyA)) return n
      if (n.parentId) unboundParents.add(n.parentId)
      return {
        ...n,
        constraint: n.constraint
          ? { ...n.constraint, bodyANodeId: "" }
          : {
              constraintType:
                typeof n.props?.constraintType === "string" ? n.props.constraintType : "hinge",
              bodyANodeId: "",
              bodyBNodeId: n.parentId ?? "",
              minAngleDeg: typeof n.props?.minAngle === "number" ? n.props.minAngle : 0,
              maxAngleDeg: typeof n.props?.maxAngle === "number" ? n.props.maxAngle : 0,
              distance: typeof n.props?.distance === "number" ? n.props.distance : 0,
              enabled: true,
            },
        props: {
          ...n.props,
          bodyANodeId: "",
          "body-a-id": "",
        },
      }
    })
    if (unboundParents.size > 0) {
      nextNodes = nextNodes.map((n) => {
        if (!unboundParents.has(n.id)) return n
        return {
          ...n,
          ...(n.physics ? { physics: { ...n.physics, dynamic: false } } : {}),
          props: {
            ...n.props,
            dynamic: false,
          },
        }
      })
    }
    return nextNodes
  }

  function removeLayers(ids: string[]) {
    const targets = layerDeletionTargets(scene.cuboids, ids, isTwinEditMode)
    if (targets.length === 0) return
    const targetIds = new Set(targets.map((layer) => layer.id))
    let blockedReason: string | undefined
    if (isTwinEditMode && scene.nodes) {
      for (const n of scene.nodes) {
        const pairedId =
          typeof n.props?.sourceLayerId === "string" && targetIds.has(n.props.sourceLayerId)
            ? n.props.sourceLayerId
            : targetIds.has(n.id)
              ? n.id
              : null
        if (!pairedId) continue
        const plotCheck = canRemovePlottingNode(n)
        const canDel =
          plotCheck.allowed &&
          canDeleteTwinNode(n, pathAuthoring, scene.nodes, surfaceAuthoring)
        if (!canDel) {
          targetIds.delete(pairedId)
          if (!blockedReason) {
            blockedReason = !plotCheck.allowed
              ? (plotCheck.reason ?? "当前节点不允许删除")
              : pathAuthoring && pathAuthoring.kind === "node" && !canDeleteTwinNode(n, pathAuthoring, scene.nodes, null) && canDeleteTwinNode(n, null, scene.nodes, null)
                ? "绘制路径动画期间不可删除该节点"
                : surfaceAuthoring && surfaceAuthoring.nodeId === n.id
                  ? "编辑水体点位期间不可删除该节点"
                  : undefined
          }
        }
      }
      if (targetIds.size === 0) {
        if (blockedReason) showToast(blockedReason)
        return
      }
    }
    let cuboids = scene.cuboids.filter((layer) => !targetIds.has(layer.id))
    let nextNodes = scene.nodes
    let nextMaterials = scene.materials
    if (isTwinEditMode && scene.nodes) {
      const matchedRootIds = scene.nodes
        .filter(
          (n) =>
            (targetIds.has(n.id) ||
              (typeof n.props?.sourceLayerId === "string" && targetIds.has(n.props.sourceLayerId))) &&
            canDeleteTwinNode(n, pathAuthoring, scene.nodes, surfaceAuthoring),
        )
        .map((n) => n.id)
      nextNodes = removeTwinNodesCascade(scene.nodes, matchedRootIds).nodes
      const remainingNodeIds = new Set((nextNodes ?? []).map((n) => n.id))
      const removedNodes = scene.nodes.filter((n) => !remainingNodeIds.has(n.id))
      const removedNodeIdSet = new Set(removedNodes.map((n) => n.id))
      const cascadedCuboids = new Set<string>()
      for (const rn of removedNodes) {
        if (typeof rn.props?.sourceLayerId === "string" && rn.props.sourceLayerId) {
          cascadedCuboids.add(rn.props.sourceLayerId)
        }
      }
      if (cascadedCuboids.size > 0) {
        cuboids = cuboids.filter((layer) => !cascadedCuboids.has(layer.id))
      }
      if (nextNodes) {
        nextNodes = cleanupRemovedPhysicsBodyRefs(nextNodes, removedNodeIdSet)
      }
      nextMaterials = cleanupOrphanedAoRegionMaterials(removedNodes, nextNodes, scene.materials)
      if (pathAuthoring && !remainingNodeIds.has(pathAuthoring.id)) {
        pathAnimPreDraftRef.current = null
        setPathAuthoring(null)
      }
      if (particleAuthoring && !remainingNodeIds.has(particleAuthoring.managerId)) {
        setParticleAuthoring(null)
      }
      if (activeModelPathId && !remainingNodeIds.has(activeModelPathId)) {
        setActiveModelPathId(null)
      }
      const removedStopsViewportTool =
        (activeLibraryManagerNode && !remainingNodeIds.has(activeLibraryManagerNode.id)) ||
        (activeModelPathId && !remainingNodeIds.has(activeModelPathId)) ||
        removedNodes.some((n) => isVegetationBrushNode(n) || isEnclosureNode(n))
      if (modelViewportTool !== "none" && removedStopsViewportTool) {
        setModelViewportTool("none")
      }
    }
    const nextSelection = isTwinEditMode ? [] : cuboids[0]?.id ? [cuboids[0].id] : []
    const label =
      targets.length === 1
        ? `删除组件「${targets[0].name ?? targets[0].id}」`
        : `删除 ${targets.length} 个组件`
    replaceScene(
      (current) => ({
        ...current,
        cuboids,
        ...(nextNodes !== current.nodes ? { nodes: nextNodes } : {}),
        ...(nextMaterials !== current.materials ? { materials: nextMaterials } : {}),
      }),
      label,
      nextSelection,
    )
    if (isTwinEditMode) {
      setSelectedTwinTarget({ kind: "scene" })
    }
    appendLog("system", "info", `已${label}`)
  }

  function requestDeleteLayers(ids: string[]) {
    if (
      isTwinEditMode &&
      ids.length === 0 &&
      (selectedTwinTarget?.kind === "scene" || selectedTwinTarget?.kind === "sky")
    ) {
      return
    }
    const deletableIds = new Set(
      layerDeletionTargets(scene.cuboids, ids, isTwinEditMode).map((item) => item.id),
    )
    const unlockedIds = ids.filter((id) => deletableIds.has(id))
    if (unlockedIds.length === 0) return
    if (skipDeleteConfirm || readSkipDeleteConfirm()) {
      removeLayers(unlockedIds)
      return
    }
    setSkipDeleteConfirmDraft(false)
    setDeleteConfirmIds(unlockedIds)
  }

  function confirmDeleteLayers() {
    if (!deleteConfirmIds || deleteConfirmIds.length === 0) {
      setDeleteConfirmIds(null)
      return
    }
    if (skipDeleteConfirmDraft) {
      setSkipDeleteConfirm(true)
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(LAYER_DELETE_SKIP_CONFIRM_KEY, "true")
          window.localStorage.setItem("DELETE_CONFIRM", "false")
        } catch {
          // Ignore storage write restrictions.
        }
      }
    }
    const ids = deleteConfirmIds
    setDeleteConfirmIds(null)
    removeLayers(ids)
  }

  function moveLayer(id: string, target: number) {
    const index = scene.cuboids.findIndex((layer) => layer.id === id)
    const layer = scene.cuboids[index]
    const effLocked = board
      ? (resolveLayerEffectiveStates(scene.cuboids).get(id)?.locked ?? Boolean(layer?.locked))
      : Boolean(layer?.locked)
    if (!layer || effLocked || index === target || target < 0 || target >= scene.cuboids.length) return
    const expandedIds = board && !isTwinEditMode
      ? expandLayerSelection(scene.cuboids, [id]).map((l) => l.id)
      : [id]
    if (expandedIds.length > 1) {
      const movingSet = new Set(expandedIds)
      const moving = scene.cuboids.filter((l) => movingSet.has(l.id))
      const rest = scene.cuboids.filter((l) => !movingSet.has(l.id))
      const insertAt = Math.max(0, Math.min(rest.length, target > index ? target - moving.length + 1 : target))
      const cuboids = [...rest.slice(0, insertAt), ...moving, ...rest.slice(insertAt)]
      replaceScene((current) => ({ ...current, cuboids }), `调整图层顺序「${layer.name ?? layer.id}」`)
      return
    }
    const cuboids = scene.cuboids.slice()
    cuboids.splice(index, 1)
    cuboids.splice(target, 0, layer)
    replaceScene((current) => ({ ...current, cuboids }), `调整图层顺序「${layer.name ?? layer.id}」`)
  }

  function reorderBoardLayer(
    draggedId: string,
    targetId: string | null,
    position: BoardLayerDropPosition,
  ) {
    const dragged = scene.cuboids.find((l) => l.id === draggedId)
    if (!dragged) return
    const prevParentId = dragged.parentId
    replaceScene((current) => {
      const next = reparentAndReorderBoardLayer(current.cuboids, draggedId, targetId, position)
      return next === current.cuboids ? current : { ...current, cuboids: next }
    }, position === "inside"
      ? `拖入分组「${dragged.name ?? dragged.id}」`
      : targetId === null && prevParentId
        ? `移出分组「${dragged.name ?? dragged.id}」`
        : `调整图层顺序「${dragged.name ?? dragged.id}」`)
  }

  function moveLayers(ids: string[], action: "top" | "bottom" | "up" | "down") {
    if (ids.length === 0) return
    const effectiveStates = board ? resolveLayerEffectiveStates(scene.cuboids) : null
    const unlockedInputIds = ids.filter(
      (id) => !(effectiveStates?.get(id)?.locked ?? Boolean(scene.cuboids.find((l) => l.id === id)?.locked)),
    )
    if (unlockedInputIds.length === 0) return
    const expandedIds = board && !isTwinEditMode
      ? expandLayerSelection(scene.cuboids, unlockedInputIds).map((l) => l.id)
      : unlockedInputIds
    const unlockedSet = new Set(expandedIds)
    if (unlockedSet.size === 0) return
    const isFluid = board && boardSettings.layoutMode === "fluid"
    const effectiveAction: "top" | "bottom" | "up" | "down" = isFluid
      ? action === "top"
        ? "bottom"
        : action === "bottom"
          ? "top"
          : action === "up"
            ? "down"
            : "up"
      : action
    const cuboids = scene.cuboids.slice()
    let next: typeof cuboids
    if (effectiveAction === "top") {
      next = [
        ...cuboids.filter((l) => !unlockedSet.has(l.id)),
        ...cuboids.filter((l) => unlockedSet.has(l.id)),
      ]
    } else if (effectiveAction === "bottom") {
      next = [
        ...cuboids.filter((l) => unlockedSet.has(l.id)),
        ...cuboids.filter((l) => !unlockedSet.has(l.id)),
      ]
    } else if (effectiveAction === "up") {
      next = cuboids
      for (let i = next.length - 2; i >= 0; i -= 1) {
        if (unlockedSet.has(next[i]!.id) && !unlockedSet.has(next[i + 1]!.id)) {
          const tmp = next[i]!
          next[i] = next[i + 1]!
          next[i + 1] = tmp
        }
      }
    } else {
      next = cuboids
      for (let i = 1; i < next.length; i += 1) {
        if (unlockedSet.has(next[i]!.id) && !unlockedSet.has(next[i - 1]!.id)) {
          const tmp = next[i]!
          next[i] = next[i - 1]!
          next[i - 1] = tmp
        }
      }
    }
    if (next.every((l, idx) => l.id === scene.cuboids[idx]?.id)) return
    const labelMap = { top: "置于顶层", bottom: "置于底层", up: "上移一层", down: "下移一层" } as const
    replaceScene((current) => ({ ...current, cuboids: next }), `批量${labelMap[action]}`)
  }

  function copySelected() {
    const directTargets = selectedIds.length > 0
      ? scene.cuboids.filter((layer) => selectedIds.includes(layer.id))
      : selected
        ? [selected]
        : []
    const targets = board && !isTwinEditMode
      ? expandLayerSelection(scene.cuboids, directTargets.map((layer) => layer.id))
      : directTargets
    if (targets.length === 0) return
    const deps = collectClipboardDataDependencies(targets, dataSources)
    const copiedAt = Date.now()
    lastLocalCopyAtRef.current = copiedAt
    lastCopyKindRef.current = "layer"
    const payload: EditorClipboardPayload = {
      mode: board ? "2d" : "3d",
      layers: targets.map((layer) => structuredClone(layer)),
      sourceProjectId: project.id,
      copiedAt,
      referencedDataSources: deps.referencedDataSources,
      hasDataFieldOrConditionRefs: deps.hasDataFieldOrConditionRefs,
    }
    setClipboard(payload)
    const persistRes = writePersistedClipboard(payload)
    const message = persistRes.quotaExceeded
      ? `已复制组件（体积超过 5MB，跨标签页已切换至 IndexedDB 剪贴板）`
      : targets.length === 1
        ? `已复制组件「${targets[0].name ?? targets[0].id}」`
        : `已复制 ${targets.length} 个组件`
    showToast(message)
    appendLog("system", "info", message)
  }

  function commitPastedLayers(finalLayers: EditableLayer[]) {
    if (finalLayers.length === 0) return
    replaceScene(
      (current) => ({ ...current, cuboids: [...current.cuboids, ...finalLayers] }),
      finalLayers.length === 1
        ? `粘贴组件「${finalLayers[0].name}」`
        : `粘贴 ${finalLayers.length} 个组件`,
    )
    setSelectedIds(finalLayers.map((l) => l.id))
    appendLog("system", "info", `已粘贴 ${finalLayers.length} 个组件`)
  }

  function finalizeCrossProjectPaste(includeDataSources: boolean) {
    if (!pendingCrossProjectPaste) return
    const { pastedLayers, payload } = pendingCrossProjectPaste
    setPendingCrossProjectPaste(null)
    const result = prepareCrossProjectPasteResult({
      pastedLayers,
      payload,
      existingDataSources: dataSources,
      includeDataSources,
    })
    if (includeDataSources && result.nextDataSources !== dataSources) {
      setDataSources(result.nextDataSources)
      if (project.id) {
        enqueueMetadataSync(
          async (expectedRevision) =>
            projectDataSourcesApi.replaceAll(project.id, {
              expectedRevision,
              dataSources: result.nextDataSources,
            }),
          () => {
            setSaved((prev) => ({
              ...prev,
              dataSources: result.nextDataSources,
            }))
          },
        )
      }
    }
    commitPastedLayers(result.layers)
  }

  function pasteBoardStyle() {
    if (!copiedBoardStyle) return
    const { fillColor, ...sharedSettings } = copiedBoardStyle.settings
    const patchSettings: Partial<BoardSettings> =
      resolvedRole === "board"
        ? { ...sharedSettings, ...(fillColor !== undefined ? { fillColor } : {}) }
        : sharedSettings
    if (resolvedRole === "fore" && foreboard) {
      commitSnapshot(
        {
          foreboard: {
            ...foreboard,
            scene: { ...foreboard.scene, background: copiedBoardStyle.background },
            settings: { ...(foreboard.settings ?? DEFAULT_BOARD_SETTINGS), ...patchSettings },
          },
        },
        "粘贴前景看板样式",
      )
    } else if (resolvedRole === "back" && backboard) {
      commitSnapshot(
        {
          backboard: {
            ...backboard,
            scene: { ...backboard.scene, background: copiedBoardStyle.background },
            settings: { ...(backboard.settings ?? DEFAULT_BOARD_SETTINGS), ...patchSettings },
          },
        },
        "粘贴背景看板样式",
      )
    } else {
      commitBoards(
        (current) =>
          current.map((item) =>
            item.id === active.id
              ? {
                  ...item,
                  scene: { ...item.scene, background: copiedBoardStyle.background },
                  settings: { ...(item.settings ?? DEFAULT_BOARD_SETTINGS), ...patchSettings },
                }
              : item,
          ),
        "粘贴看板样式",
      )
    }
    showToast(`已粘贴看板样式到「${editingBoard.name}」`)
    appendLog("system", "info", `已粘贴看板样式到「${editingBoard.name}」`)
  }

  function pasteBoardInteraction() {
    if (!copiedBoardInteractions) return
    const cloned = copiedBoardInteractions.map((rule) => ({
      ...structuredClone(rule),
      id: newObjectId(),
    }))
    const live = readLiveCommitState()
    commitSnapshot(
      { interactions: [...live.interactions, ...cloned] },
      "粘贴看板交互配置",
    )
    showToast(`已粘贴看板交互配置到「${editingBoard.name}」`)
    appendLog("system", "info", `已粘贴看板交互配置到「${editingBoard.name}」`)
  }

  function pasteLayerInteractionTo(id: string) {
    if (!copiedLayerInteractions) return
    const target = scene.cuboids.find((layer) => layer.id === id)
    const effectiveLocked = board ? Boolean(resolveLayerEffectiveStates(scene.cuboids).get(id)?.locked) : false
    if (!target || target.locked || effectiveLocked) return
    const cloned = copiedLayerInteractions.map((rule) => ({
      ...structuredClone(rule),
      id: newObjectId(),
    }))
    updateLayer(
      id,
      { interactions: [...(target.interactions ?? []), ...cloned] },
      "粘贴交互",
    )
    showToast(`已粘贴交互配置到「${target.name ?? id}」`)
  }

  function pasteLayerStyleTo(idOrIds: string | string[]) {
    if (!copiedStyle) return
    const ids = Array.isArray(idOrIds) ? idOrIds : [idOrIds]
    const effectiveStates = board ? resolveLayerEffectiveStates(scene.cuboids) : null
    const validTargets = ids
      .map((id) => scene.cuboids.find((layer) => layer.id === id))
      .filter((target): target is EditableLayer => {
        if (!target || target.locked) return false
        if (effectiveStates?.get(target.id)?.locked) return false
        return true
      })
    if (validTargets.length === 0) return
    const targetIdSet = new Set(validTargets.map((t) => t.id))
    replaceScene(
      (current) => ({
        ...current,
        cuboids: current.cuboids.map((target) => {
          if (!targetIdSet.has(target.id)) return target
          return {
            ...target,
            color: [...copiedStyle.color] as Vector,
            ...(copiedStyle.opacity !== undefined ? { opacity: copiedStyle.opacity } : {}),
            ...(copiedStyle.borderColor !== undefined ? { borderColor: copiedStyle.borderColor } : {}),
            ...(copiedStyle.borderWidth !== undefined ? { borderWidth: copiedStyle.borderWidth } : {}),
            ...(copiedStyle.borderRadius !== undefined ? { borderRadius: copiedStyle.borderRadius } : {}),
            ...(copiedStyle.borderStyle !== undefined ? { borderStyle: copiedStyle.borderStyle } : {}),
            ...(copiedStyle.fontSize !== undefined ? { fontSize: copiedStyle.fontSize } : {}),
            ...(copiedStyle.panelBackground !== undefined ? { panelBackground: copiedStyle.panelBackground } : {}),
            ...(copiedStyle.panelBackgroundImage !== undefined ? { panelBackgroundImage: copiedStyle.panelBackgroundImage } : {}),
            ...(copiedStyle.panelBackgroundFillMode !== undefined ? { panelBackgroundFillMode: copiedStyle.panelBackgroundFillMode } : {}),
            ...(copiedStyle.panelBackgroundBlur !== undefined ? { panelBackgroundBlur: copiedStyle.panelBackgroundBlur } : {}),
            ...(copiedStyle.panelBackgroundNinePatch !== undefined ? { panelBackgroundNinePatch: copiedStyle.panelBackgroundNinePatch } : {}),
            ...(copiedStyle.panelBackgroundNinePatchInsets !== undefined ? { panelBackgroundNinePatchInsets: [...copiedStyle.panelBackgroundNinePatchInsets] as [number, number, number, number] } : {}),
            ...(copiedStyle.rotateX !== undefined ? { rotateX: copiedStyle.rotateX } : {}),
            ...(copiedStyle.rotateY !== undefined ? { rotateY: copiedStyle.rotateY } : {}),
            ...(copiedStyle.mediaStyle && target.media && copiedStyle.mediaKind === target.media.kind
              ? {
                  media: {
                    ...target.media,
                    ...structuredClone(copiedStyle.mediaStyle),
                    srcs: target.media.srcs,
                    srcNames: target.media.srcNames,
                    selectedSrc: target.media.selectedSrc,
                    coverDataUrl: target.media.coverDataUrl,
                    ...(target.media.kind === "monitor"
                      ? {
                          hlsSrc: target.media.hlsSrc,
                          rtspSrc: target.media.rtspSrc,
                          rtmpSrc: target.media.rtmpSrc,
                          flvSrc: target.media.flvSrc,
                        }
                      : {}),
                  },
                }
              : {}),
            ...(copiedStyle.controlStyle && target.control
              ? {
                  control: {
                    ...target.control,
                    ...(copiedStyle.controlStyle.boxStyle !== undefined
                      ? { boxStyle: structuredClone(copiedStyle.controlStyle.boxStyle) as typeof target.control.boxStyle }
                      : {}),
                    ...(copiedStyle.controlStyle.selectStyle !== undefined
                      ? { selectStyle: structuredClone(copiedStyle.controlStyle.selectStyle) as typeof target.control.selectStyle }
                      : {}),
                  },
                }
              : {}),
            ...(copiedStyle.widgetConfig
              ? {
                  widgetConfig: {
                    ...target.widgetConfig,
                    ...structuredClone(copiedStyle.widgetConfig),
                  },
                }
              : {}),
            ...(copiedStyle.chartOptions && target.chart
              ? {
                  chart: {
                    ...target.chart,
                    data: {
                      ...target.chart.data,
                      chart: {
                        ...(target.chart.data.chart as Record<string, unknown> | undefined),
                        ...structuredClone(copiedStyle.chartOptions),
                      },
                    },
                  },
                }
              : {}),
            ...(copiedStyle.kitOptions && target.kit?.source
              ? {
                  kit: {
                    ...target.kit,
                    source: {
                      ...target.kit.source,
                      options: {
                        ...(target.kit.source.options as Record<string, unknown> | undefined),
                        ...structuredClone(copiedStyle.kitOptions),
                      },
                    },
                  },
                }
              : {}),
          }
        }),
      }),
      "粘贴样式",
    )
    showToast(
      validTargets.length === 1
        ? `已粘贴样式到「${validTargets[0]!.name ?? validTargets[0]!.id}」`
        : `已粘贴样式到 ${validTargets.length} 个组件`,
    )
  }

  function pasteLayerClipboard(): boolean {
    const persisted = readPersistedClipboard()
    const effectiveClipboard =
      persisted &&
      (!clipboard ||
        (persisted.copiedAt ?? 0) > (clipboard.copiedAt ?? 0) ||
        ((persisted.copiedAt ?? 0) === (clipboard.copiedAt ?? 0) &&
          (persisted.referencedDataSources?.length ?? 0) >= (clipboard.referencedDataSources?.length ?? 0)))
        ? persisted
        : clipboard ?? persisted
    if (!effectiveClipboard || effectiveClipboard.layers.length === 0 || atCapacity) return false
    const currentMode: "2d" | "3d" = board ? "2d" : "3d"
    if (effectiveClipboard.mode !== currentMode) {
      setError(
        currentMode === "2d"
          ? "二维看板图层不能粘贴 3D 模型，请先进入鲸孪生组件的 3D 模型图层"
          : "3D 模型图层不能粘贴二维看板组件，请退出 3D 编辑后再粘贴",
      )
      return true
    }
    const pastedLayers = cloneLayersForPaste(effectiveClipboard.layers, scene.cuboids, {
      isBoard: board,
      boardWidth,
      boardHeight,
      maxLayers: MAX_CUBOIDS,
      defaultLabel: objectLabel,
      generateId: newObjectId,
      uniqueName: uniqueLayerName,
      cloneInteractions: cloneLayerInteractions,
    })
    if (pastedLayers.length === 0) return false

    if (shouldPromptCrossProjectDataSourcePaste(effectiveClipboard, project.id)) {
      setPendingCrossProjectPaste({ pastedLayers, payload: effectiveClipboard })
      return true
    }
    commitPastedLayers(pastedLayers)
    return true
  }

  function pasteClipboard(): boolean {
    const persisted = readPersistedClipboard()
    const persistedAt = persisted?.copiedAt ?? 0
    if (persisted && persisted.layers.length > 0 && persistedAt > lastLocalCopyAtRef.current) {
      return pasteLayerClipboard()
    }
    if (lastCopyKindRef.current === "layerStyle" && copiedStyle) {
      const targetIds = selectedIds.length > 0 ? selectedIds : selected ? [selected.id] : []
      if (targetIds.length > 0) {
        pasteLayerStyleTo(targetIds)
        return true
      }
      return false
    }
    if (lastCopyKindRef.current === "layerInteraction" && copiedLayerInteractions) {
      if (selected) {
        pasteLayerInteractionTo(selected.id)
        return true
      }
      return false
    }
    if (lastCopyKindRef.current === "boardStyle" && copiedBoardStyle) {
      if (!selected) {
        pasteBoardStyle()
        return true
      }
      return false
    }
    if (lastCopyKindRef.current === "boardInteraction" && copiedBoardInteractions) {
      if (!selected) {
        pasteBoardInteraction()
        return true
      }
      return false
    }
    return pasteLayerClipboard()
  }

  function deleteSelected() {
    if (isTwinEditMode) {
      const plan = resolveTwin3dDeleteSelection({
        scene,
        selectedIds,
        selectedTwinTarget,
        canDeleteNode: (node) => {
          const plotCheck = canRemovePlottingNode(node)
          if (!plotCheck.allowed) {
            return { allowed: false, reason: plotCheck.reason ?? "当前节点不允许删除" }
          }
          if (!canDeleteTwinNode(node, pathAuthoring, scene.nodes, surfaceAuthoring)) {
            return {
              allowed: false,
              reason:
                pathAuthoring &&
                pathAuthoring.kind === "node" &&
                !canDeleteTwinNode(node, pathAuthoring, scene.nodes, null) &&
                canDeleteTwinNode(node, null, scene.nodes, null)
                  ? "绘制路径动画期间不可删除该节点"
                  : surfaceAuthoring && surfaceAuthoring.nodeId === node.id
                    ? "编辑水体点位期间不可删除该节点"
                    : undefined,
            }
          }
          return { allowed: true }
        },
      })
      if (plan.kind === "noop") return
      if (plan.kind === "blocked") {
        if (plan.reason) showToast(plan.reason)
        return
      }
      if (plan.kind === "camera") {
        handleDeleteTwinTarget({ kind: "camera", id: plan.id })
        return
      }
      if (plan.kind === "material") {
        handleDeleteTwinTarget({ kind: "material", id: plan.id })
        return
      }
      if (plan.kind === "model-path") {
        handleDeleteTwinTarget({ kind: "node", id: plan.id })
        return
      }
      const singleNode =
        plan.nodeIds.length === 1
          ? (scene.nodes ?? []).find((n) => n.id === plan.nodeIds[0])
          : undefined
      const singleNodeOwnsOnlyCuboid =
        plan.cuboidIds.length === 0 ||
        (plan.cuboidIds.length === 1 && singleNode?.props?.sourceLayerId === plan.cuboidIds[0])
      if (plan.nodeIds.length === 1 && singleNodeOwnsOnlyCuboid) {
        handleDeleteTwinTarget({ kind: "node", id: plan.nodeIds[0]! })
        return
      }
      if (plan.nodeIds.length === 0 && plan.cuboidIds.length >= 1) {
        removeLayers(plan.cuboidIds)
        return
      }
      // Atomic 3D multi-select delete (undoable via Ctrl+Z, no 2D confirm dialog).
      const removeIds = new Set<string>(plan.nodeIds)
      let added = true
      while (added) {
        added = false
        for (const candidate of scene.nodes ?? []) {
          const generatedByRemovedPath =
            typeof candidate.props?.generatedByPathId === "string" &&
            removeIds.has(candidate.props.generatedByPathId)
          if (
            !removeIds.has(candidate.id) &&
            ((candidate.parentId && removeIds.has(candidate.parentId)) || generatedByRemovedPath)
          ) {
            removeIds.add(candidate.id)
            added = true
          }
        }
      }
      const removedModelPathIds = (scene.nodes ?? [])
        .filter((n) => removeIds.has(n.id) && isModelPathNode(n))
        .map((n) => n.id)
      const pairedCuboidIds = new Set<string>(plan.cuboidIds)
      for (const candidate of scene.nodes ?? []) {
        if (removeIds.has(candidate.id) && typeof candidate.props?.sourceLayerId === "string") {
          pairedCuboidIds.add(candidate.props.sourceLayerId)
        }
      }
      if (pathAuthoring && removeIds.has(pathAuthoring.id)) {
        pathAnimPreDraftRef.current = null
        setPathAuthoring(null)
      }
      if (particleAuthoring && removeIds.has(particleAuthoring.managerId)) {
        setParticleAuthoring(null)
      }
      if (plottingAuthoring && removeIds.has(plottingAuthoring.targetNodeId)) {
        setPlottingAuthoring(null)
      }
      if (surfaceAuthoring && removeIds.has(surfaceAuthoring.nodeId)) setSurfaceAuthoring(null)
      if (activeModelPathId && removeIds.has(activeModelPathId)) setActiveModelPathId(null)
      const removedStopsViewportTool =
        (activeLibraryManagerNode && removeIds.has(activeLibraryManagerNode.id)) ||
        (activeModelPathId && removeIds.has(activeModelPathId)) ||
        (scene.nodes ?? []).some(
          (n) => removeIds.has(n.id) && (isVegetationBrushNode(n) || isEnclosureNode(n)),
        )
      if (modelViewportTool !== "none" && removedStopsViewportTool) {
        setModelViewportTool("none")
      }
      const planNodeIdSet = new Set(plan.nodeIds)
      const unpairedCuboidCount = plan.cuboidIds.filter(
        (cid) => !(scene.nodes ?? []).some((n) => planNodeIdSet.has(n.id) && n.props?.sourceLayerId === cid),
      ).length
      const deleteCount = plan.nodeIds.length + unpairedCuboidCount
      replaceScene(
        (current) => {
          let workingScene = current
          for (const mpId of removedModelPathIds) {
            workingScene = removeModelPathNodeCascade(workingScene, mpId)
          }
          const removedList = (workingScene.nodes ?? []).filter((n) => removeIds.has(n.id))
          const survivingNodes = (workingScene.nodes ?? [])
            .filter((n) => !removeIds.has(n.id))
            .map((n) =>
              Array.isArray(n.children) && n.children.some((cid) => removeIds.has(cid))
                ? { ...n, children: n.children.filter((cid) => !removeIds.has(cid)) }
                : n,
            )
          const nextNodes = cleanupRemovedPhysicsBodyRefs(survivingNodes, removeIds)
          const nextMaterials = cleanupOrphanedAoRegionMaterials(
            removedList,
            nextNodes,
            workingScene.materials,
          )
          const cleanedDoc = cleanupDanglingFollowMeshRefs(
            { ...workingScene, nodes: nextNodes },
            removeIds,
          )
          const syncedDoc = syncPlottingManagerPayloads(cleanedDoc)
          return {
            ...workingScene,
            cuboids: workingScene.cuboids.filter((c) => !pairedCuboidIds.has(c.id)),
            nodes: syncedDoc.nodes,
            ...(nextMaterials !== workingScene.materials ? { materials: nextMaterials } : {}),
          }
        },
        `删除 ${deleteCount} 个模型对象`,
        [],
      )
      setSelectedTwinTarget({ kind: "scene" })
      appendLog("system", "info", `已删除 ${deleteCount} 个模型对象`)
      return
    }
    const ids = selectedIds.length > 0 ? selectedIds : selected ? [selected.id] : []
    requestDeleteLayers(ids)
  }

  function mergeDataParticleChildrenForUi(
    baseNodes: readonly TwinSceneNode[] | undefined,
    dataNodes: readonly TwinSceneNode[] | undefined,
  ): TwinSceneNode[] {
    const raw = [...(baseNodes ?? [])]
    if (!dataNodes || dataNodes.length === 0) return raw
    const dataByParent = new Map<string, TwinSceneNode[]>()
    for (const dn of dataNodes) {
      if (dn.kind === "particleSystem" && dn.props?.particleRole === "particle-data" && dn.parentId) {
        const arr = dataByParent.get(dn.parentId) ?? []
        arr.push(dn)
        dataByParent.set(dn.parentId, arr)
      }
    }
    if (dataByParent.size === 0) return raw
    const existingIds = new Set(raw.map((n) => n.id))
    const out: TwinSceneNode[] = []
    for (const n of raw) {
      const childrenData = dataByParent.get(n.id)
      if (!childrenData) {
        out.push(n)
        continue
      }
      const nextChildIds = [
        ...(n.children ?? []),
        ...childrenData.map((d) => d.id).filter((id) => !(n.children ?? []).includes(id)),
      ]
      out.push({ ...n, children: nextChildIds })
      for (const d of childrenData) {
        if (!existingIds.has(d.id)) {
          out.push(d)
        }
      }
    }
    return out
  }

  function handleSaveReading(edit: ReadingEdit) {
    if (!editingTwinLayer) return
    const layers = edit.newLayers
    for (const layer of layers ?? []) {
      layer.name = uniqueLayerName(boardScene.cuboids, layer.name || "测点组件")
    }
    replaceScene(current => saveReadingSettings(current, edit), "配置测点显示与报警", undefined, { addHostLayers: layers })
    if (layers?.length) showToast(`已在看板添加 ${layers.length} 个联动组件，可退出三维编辑后调整布局`)
  }

  function handleUpdateTwinScene(
    updater: (prev: TwinSceneDocument) => TwinSceneDocument,
    label = "更新三维场景",
  ) {
    if (!editingTwinLayer) {
      // DEF-BOARD-19: allow 2D board-level Lua 5.4 extensions (`__board__`) to persist on `board.scene.extensions`.
      replaceScene(
        (current) =>
          updater({
            ...current,
            schemaVersion: current.schemaVersion ?? 2,
          }) as EditableScene,
        label,
      )
      return
    }
    const transformScene = (current: EditableScene): EditableScene => {
      const curRawNodes = current.nodes ?? []
      const rawIds = new Set(curRawNodes.map((n) => n.id))
      const resolvedDataNodes = (resolvedScene.nodes ?? []).filter(
        (n) =>
          n.kind === "particleSystem" &&
          n.props?.particleRole === "particle-data" &&
          !rawIds.has(n.id),
      )
      const inputNodes = mergeDataParticleChildrenForUi(curRawNodes, resolvedDataNodes)
      const rawUpdatedDoc = updater({
        ...current,
        nodes: inputNodes,
        schemaVersion: current.schemaVersion ?? 2,
      })

      // Extract user overrides on virtual `particle-data` nodes into manager `dataChildOverrides`
      const rawById = new Map(curRawNodes.map((n) => [n.id, n]))
      const dataOverrideByMgr = new Map<string, Record<string, Record<string, unknown>>>()
      const virtualIds = new Set(resolvedDataNodes.map((n) => n.id))
      for (const n of rawUpdatedDoc.nodes ?? []) {
        if (!virtualIds.has(n.id) || !n.parentId) continue
        const origData = resolvedDataNodes.find((d) => d.id === n.id)
        if (!origData) continue
        const key =
          typeof n.props?.dataParticleKey === "string"
            ? n.props.dataParticleKey
            : n.id
        const changed =
          n.visible !== origData.visible ||
          n.props?.emitting !== origData.props?.emitting ||
          n.props?.followMeshId !== origData.props?.followMeshId ||
          JSON.stringify(n.rotationDeg ?? [0, 0, 0]) !==
            JSON.stringify(origData.rotationDeg ?? [0, 0, 0])
        if (changed) {
          const perMgr = dataOverrideByMgr.get(n.parentId) ?? {}
          perMgr[key] = {
            visible: n.visible,
            emitting: n.props?.emitting !== false,
            followMeshId: typeof n.props?.followMeshId === "string" ? n.props.followMeshId : "",
            rotationDeg: [...(n.rotationDeg ?? [0, 0, 0])],
          }
          dataOverrideByMgr.set(n.parentId, perMgr)
        }
      }

      let cleanNodes = (rawUpdatedDoc.nodes ?? [])
        .filter((n) => !virtualIds.has(n.id))
        .map((n) => {
          const nextChildren = n.children?.filter((cid) => !virtualIds.has(cid))
          const overridePatch = dataOverrideByMgr.get(n.id)
          if (!overridePatch && nextChildren?.length === n.children?.length) return n
          const prevOverrides =
            n.props?.dataChildOverrides && typeof n.props.dataChildOverrides === "object"
              ? (n.props.dataChildOverrides as Record<string, unknown>)
              : {}
          return {
            ...n,
            ...(nextChildren ? { children: nextChildren } : {}),
            ...(overridePatch
              ? {
                  props: {
                    ...n.props,
                    dataChildOverrides: { ...prevOverrides, ...overridePatch },
                  },
                }
              : {}),
          }
        })

      // Sync any edited `particle-manager` bodies down to existing `自由粒子` children
      const changedMgrIds: string[] = []
      for (const n of cleanNodes) {
        if (
          n.kind === "particleSystem" &&
          n.props?.particleRole !== "particle" &&
          n.props?.particleRole !== "particle-data"
        ) {
          const prevN = rawById.get(n.id)
          if (prevN && prevN.props !== n.props) {
            changedMgrIds.push(n.id)
          }
        }
      }
      for (const mgrId of changedMgrIds) {
        cleanNodes = syncParticleChildrenFromManager(cleanNodes, mgrId)
      }

      const nextDoc = syncPlottingManagerPayloads({
        ...rawUpdatedDoc,
        nodes: cleanNodes,
      })
      const mainCamId = nextDoc.sceneSettings?.mainCameraId
      const mainCam =
        nextDoc.cameras?.find((c) => c.id === mainCamId) ?? nextDoc.cameras?.[0]
      const syncedMaterials = syncAoRegionMaterialsFromNodes(nextDoc.nodes, nextDoc.materials)
      return {
        ...current,
        ...nextDoc,
        ...(syncedMaterials !== nextDoc.materials ? { materials: syncedMaterials } : {}),
        view: "scene",
        ...(nextDoc.sceneSettings?.background !== undefined
          ? { background: nextDoc.sceneSettings.background }
          : {}),
        ...(mainCam?.pose ? { camera: mainCam.pose } : {}),
        cuboids: (nextDoc.cuboids as EditableLayer[] | undefined) ?? current.cuboids,
      }
    }

    // Keep all right-inspector edits inside the active `路径动画` draft so Cancel/Esc leaves
    // zero Undo pollution and inspector waypoint/closed edits stay synchronized with canvas clicks.
    const inActivePathDraft = Boolean(
      pathAuthoring && pathAnimPreDraftRef.current?.pathId === pathAuthoring.id,
    )
    if (inActivePathDraft && pathAuthoring) {
      const previewNext = transformScene(scene)
      replaceSceneWithoutHistory(transformScene)
      if (pathAuthoring.kind === "node") {
        const updatedPathNode = (previewNext.nodes ?? []).find((n) => n.id === pathAuthoring.id)
        if (updatedPathNode) {
          const rawWps = updatedPathNode.props?.waypoints
          const syncedWps: Vector[] = Array.isArray(rawWps)
            ? rawWps
                .filter(
                  (pt): pt is Vector =>
                    Array.isArray(pt) &&
                    pt.length >= 3 &&
                    Number.isFinite(Number(pt[0])) &&
                    Number.isFinite(Number(pt[1])) &&
                    Number.isFinite(Number(pt[2])),
                )
                .map((pt) => [Number(pt[0]), Number(pt[1]), Number(pt[2])])
            : pathAuthoring.waypoints
          const syncedClosed = Boolean(
            updatedPathNode.props?.closed ??
              updatedPathNode.props?.closedLoop ??
              updatedPathNode.props?.["closed-loop"] ??
              updatedPathNode.props?.["path-close-data"] ??
              false,
          )
          setPathAuthoring((prev) =>
            prev && prev.id === pathAuthoring.id
              ? { ...prev, waypoints: syncedWps, closed: syncedClosed }
              : prev,
          )
        }
      } else {
        const updatedCam = (previewNext.cameras ?? []).find((c) => c.id === pathAuthoring.id)
        if (updatedCam?.walkPath) {
          setPathAuthoring((prev) =>
            prev && prev.id === pathAuthoring.id
              ? { ...prev, waypoints: updatedCam.walkPath!.map((pt) => [...pt] as Vector) }
              : prev,
          )
        }
      }
      return
    }
    replaceScene(transformScene, label)
  }

  function handleDeleteTwinTarget(target: TwinSelectedTarget) {
    if (!target || target.kind === "scene" || target.kind === "sky") {
      return
    }
    if (target.kind === "cuboid") {
      if (isTwinEditMode) {
        removeLayers([target.id])
      } else {
        requestDeleteLayers([target.id])
      }
      return
    }
    if (target.kind === "node") {
      const node = scene.nodes?.find((n) => n.id === target.id)
      if (!node || node.props?.locked) return
      const removeCheck = canRemovePlottingNode(node)
      if (!removeCheck.allowed) {
        showToast(removeCheck.reason ?? "当前节点不允许删除")
        return
      }
      if (!canDeleteTwinNode(node, pathAuthoring, scene.nodes, surfaceAuthoring)) {
        if (
          pathAuthoring &&
          pathAuthoring.kind === "node" &&
          !canDeleteTwinNode(node, pathAuthoring, scene.nodes, null) &&
          canDeleteTwinNode(node, null, scene.nodes, null)
        ) {
          showToast("绘制路径动画期间不可删除该节点")
        } else if (surfaceAuthoring && surfaceAuthoring.nodeId === node.id) {
          showToast("编辑水体点位期间不可删除该节点")
        }
        return
      }
      const pairedId =
        typeof node.props?.sourceLayerId === "string" ? node.props.sourceLayerId : undefined
      if (pairedId && scene.cuboids.some((c) => c.id === pairedId)) {
        const paired = scene.cuboids.find((c) => c.id === pairedId)
        if (paired?.locked) return
        removeLayers([pairedId])
        setSelectedTwinTarget({ kind: "scene" })
        return
      }
      if (isModelPathNode(node)) {
        if (activeModelPathId === node.id) {
          setActiveModelPathId(null)
        }
        if (modelViewportTool === "library-path" || modelViewportTool === "vegetation-path") {
          setModelViewportTool("none")
        }
        replaceScene(
          (current) => removeModelPathNodeCascade(current, node.id),
          `删除模型路径「${node.name}」`,
          [],
        )
        setSelectedTwinTarget({ kind: "scene" })
        return
      }
      const removeIds = new Set<string>([node.id])
      let added = true
      while (added) {
        added = false
        for (const candidate of scene.nodes ?? []) {
          if (candidate.parentId && removeIds.has(candidate.parentId) && !removeIds.has(candidate.id)) {
            removeIds.add(candidate.id)
            added = true
          }
        }
      }
      const pairedCuboidIds = new Set<string>()
      for (const candidate of scene.nodes ?? []) {
        if (removeIds.has(candidate.id) && typeof candidate.props?.sourceLayerId === "string") {
          pairedCuboidIds.add(candidate.props.sourceLayerId)
        }
      }
      if (pathAuthoring && removeIds.has(pathAuthoring.id)) {
        pathAnimPreDraftRef.current = null
        setPathAuthoring(null)
      }
      if (particleAuthoring && removeIds.has(particleAuthoring.managerId)) {
        setParticleAuthoring(null)
      }
      if (plottingAuthoring && removeIds.has(plottingAuthoring.targetNodeId)) {
        setPlottingAuthoring(null)
      }
      if (surfaceAuthoring && removeIds.has(surfaceAuthoring.nodeId)) {
        setSurfaceAuthoring(null)
      }
      if (activeModelPathId && removeIds.has(activeModelPathId)) {
        setActiveModelPathId(null)
      }
      const removedStopsViewportTool =
        (activeLibraryManagerNode && removeIds.has(activeLibraryManagerNode.id)) ||
        (activeModelPathId && removeIds.has(activeModelPathId)) ||
        (scene.nodes ?? []).some(
          (n) => removeIds.has(n.id) && (isVegetationBrushNode(n) || isEnclosureNode(n)),
        )
      if (modelViewportTool !== "none" && removedStopsViewportTool) {
        setModelViewportTool("none")
      }
      const deletedWasPlottingChild = isPlottingChildNode(node)
      const deletedParentManagerId = deletedWasPlottingChild ? node.parentId : undefined
      const deletedPanoramaParentId = node.kind === "panorama" ? node.parentId : undefined
      const deletedProducerParentId =
        node.props?.kitPieceType === "water-producer" ? node.parentId : undefined
      replaceScene(
        (current) => {
          const removedList = (current.nodes ?? []).filter((n) => removeIds.has(n.id))
          const survivingNodes = (current.nodes ?? [])
            .filter((n) => !removeIds.has(n.id))
            .map((n) =>
              Array.isArray(n.children) && n.children.some((cid) => removeIds.has(cid))
                ? { ...n, children: n.children.filter((cid) => !removeIds.has(cid)) }
                : n,
            )
          let nextNodes = cleanupRemovedPhysicsBodyRefs(survivingNodes, removeIds)
          if (
            deletedPanoramaParentId &&
            !nextNodes.some((n) => n.parentId === deletedPanoramaParentId)
          ) {
            nextNodes = nextNodes.filter(
              (n) =>
                !(
                  n.id === deletedPanoramaParentId &&
                  n.kind === "transformGroup" &&
                  (n.props?.folderRole === "panorama" ||
                    n.id === "group-panorama" ||
                    n.name === "全景层")
                ),
            )
          }
          if (
            deletedWasPlottingChild &&
            deletedParentManagerId &&
            !nextNodes.some((n) => n.parentId === deletedParentManagerId && isPlottingChildNode(n))
          ) {
            nextNodes = nextNodes.map((n) =>
              n.id === deletedParentManagerId && isPlottingManagerNode(n)
                ? {
                    ...n,
                    props: {
                      ...n.props,
                      items: [],
                      pairs: [],
                      points: [],
                    },
                  }
                : n,
            )
          }
          const nextMaterials = cleanupOrphanedAoRegionMaterials(
            removedList,
            nextNodes,
            current.materials,
          )
          const cleanedDoc = cleanupDanglingFollowMeshRefs(
            {
              ...current,
              nodes: nextNodes,
            },
            removeIds,
          )
          const syncedDoc = syncPlottingManagerPayloads(cleanedDoc)
          const baseNextScene: EditableScene = {
            ...current,
            cuboids:
              pairedCuboidIds.size > 0
                ? current.cuboids.filter((c) => !pairedCuboidIds.has(c.id))
                : current.cuboids,
            nodes: syncedDoc.nodes,
            ...(nextMaterials !== current.materials ? { materials: nextMaterials } : {}),
          }
          return deletedProducerParentId
            ? resyncShallowWaterOutflowPoints(baseNextScene, deletedProducerParentId)
            : baseNextScene
        },
        `删除节点「${node.name}」`,
        [],
      )
      setSelectedTwinTarget({ kind: "scene" })
      return
    }
    if (target.kind === "camera") {
      if (pathAuthoring?.kind === "walk-camera" && pathAuthoring.id === target.id) {
        setPathAuthoring(null)
      }
      const cams = scene.cameras ?? []
      const targetCam = cams.find((c) => c.id === target.id)
      if (!canDeleteTwinCamera(targetCam, cams)) {
        showToast("默认鸟瞰相机不可删除")
        return
      }
      const nextCams = cams.filter((c) => c.id !== target.id)
      const fallbackMainCam =
        nextCams.find((c) => c.id === "cam-main") ?? nextCams[0]
      const fallbackMainId = fallbackMainCam?.id ?? "cam-main"
      replaceScene(
        (current) => {
          const deletingMain = current.sceneSettings?.mainCameraId === target.id
          return {
            ...current,
            cameras: (current.cameras ?? []).filter((c) => c.id !== target.id),
            nodes: (current.nodes ?? []).filter(
              (n) =>
                n.id !== `__cam_meta_${target.id}` &&
                n.id !== `patrol-${target.id}` &&
                n.props?.cameraId !== target.id,
            ),
            ...(deletingMain && fallbackMainCam?.pose
              ? {
                  camera: {
                    position: [...fallbackMainCam.pose.position],
                    target: [...fallbackMainCam.pose.target],
                  },
                }
              : {}),
            sceneSettings: deletingMain
              ? { ...current.sceneSettings, mainCameraId: fallbackMainId }
              : current.sceneSettings,
          }
        },
        `删除相机「${targetCam?.name ?? target.id}」`,
        [],
      )
      setSelectedTwinTarget({ kind: "scene" })
      return
    }
    if (target.kind === "material") {
      const mat = (scene.materials ?? []).find((m) => m.id === target.id)
      if (!isMaterialRemovable(mat, scene.nodes)) {
        showToast("当前材质不支持直接删除")
        return
      }
      replaceScene(
        (current) => ({
          ...current,
          materials: (current.materials ?? []).filter((m) => m.id !== target.id),
          nodes: current.nodes?.map((n) =>
            n.materialId === target.id ? { ...n, materialId: undefined } : n,
          ),
          cuboids: current.cuboids.map((c) =>
            c.materialId === target.id ? { ...c, materialId: undefined } : c,
          ),
        }),
        "删除材质",
        [],
      )
      setSelectedTwinTarget({ kind: "scene" })
    }
  }

  function handleViewportShadingChange(shading: TwinViewportShading) {
    if (!isTwinEditMode) return
    const labelMap: Record<TwinViewportShading, string> = {
      wireframe: "切换为线框着色",
      solid: "切换为实体着色",
      rendered: "切换为渲染着色",
    }
    replaceScene(
      (current) => ({
        ...current,
        sceneSettings: {
          ...(current.sceneSettings ?? createDefaultTwinSceneSettings()),
          viewportShading: shading,
        },
      }),
      labelMap[shading],
    )
  }

  function handleAltCloneLayer(params: AltCloneParams) {
    if (!isTwinEditMode) return
    const result = applyAltCloneToTwinScene(scene, params)
    if (result.blockedReason === "gewaktfaernrm9wb") {
      if (editingTwinLayer) {
        const patchBoard = (currentBoardScene: EditableScene): EditableScene => ({
          ...currentBoardScene,
          cuboids: currentBoardScene.cuboids.map((l) =>
            l.id === editingTwinLayer.id
              ? { ...l, twinScene: { ...result.nextScene, view: "scene" } }
              : l,
          ),
        })
        if (resolvedRole === "fore" && foreboard) {
          setForeboard((prev) => (prev ? { ...prev, scene: patchBoard(prev.scene) } : prev))
        } else if (resolvedRole === "back" && backboard) {
          setBackboard((prev) => (prev ? { ...prev, scene: patchBoard(prev.scene) } : prev))
        } else {
          setBoards((prev) =>
            prev.map((item) =>
              item.id === active.id ? { ...item, scene: patchBoard(item.scene) } : item,
            ),
          )
        }
      }
      const msg =
        "导入的 GLTF 模型组不支持 Alt+拖拽直接克隆 (gewaktfaernrm9wb)，请使用资源库模型或单独复制节点"
      showToast(msg)
      appendLog("system", "warn", msg)
      return
    }
    if (!result.clonedId) return
    const clonedId = result.clonedId
    replaceScene(
      (current) => applyAltCloneToTwinScene(current, params, () => clonedId).nextScene,
      "Alt+拖拽克隆三维对象",
      [clonedId],
    )
    setSelectedTwinTarget({ kind: "cuboid", id: clonedId })
    showToast("已克隆三维对象")
    appendLog("system", "info", "已通过 Alt+拖拽克隆三维对象")
  }

  function selectAll() {
    const { ids, scope } = computeSelectAllIds(scene.cuboids, selectedIds)
    if (ids.length === 0) {
      selectIds([])
      return
    }
    setSelectedIds(ids)
    appendLog(
      "system",
      "info",
      scope === "group" ? `已全选分组内 ${ids.length} 个图层` : `已全选 ${ids.length} 个图层`,
    )
  }

  function handleLayerOrder(action: LayerOrderAction) {
    const unlockedTargets = unlockedSelectedLayers.filter((layer) =>
      scene.cuboids.some((item) => item.id === layer.id),
    )
    if (unlockedTargets.length === 0) return
    const isFluid = board && boardSettings.layoutMode === "fluid"
    const effectiveAction: LayerOrderAction = isFluid
      ? action === "top"
        ? "bottom"
        : action === "bottom"
          ? "top"
          : action === "up"
            ? "down"
            : "up"
      : action

    if (unlockedTargets.length === 1) {
      const target = unlockedTargets[0]!
      const index = scene.cuboids.findIndex((item) => item.id === target.id)
      if (index < 0) return
      const last = scene.cuboids.length - 1
      const targetMap: Record<LayerOrderAction, number> = {
        top: last,
        bottom: 0,
        up: Math.min(last, index + 1),
        down: Math.max(0, index - 1),
      }
      moveLayer(target.id, targetMap[effectiveAction])
      return
    }

    const expandedOrderIds =
      board && !isTwinEditMode
        ? expandLayerSelection(scene.cuboids, unlockedTargets.map((item) => item.id)).map((l) => l.id)
        : unlockedTargets.map((item) => item.id)
    const moveSet = new Set(expandedOrderIds)
    const cuboids = scene.cuboids.slice()
    if (effectiveAction === "top") {
      const kept = cuboids.filter((item) => !moveSet.has(item.id))
      const moved = cuboids.filter((item) => moveSet.has(item.id))
      const next = [...kept, ...moved]
      if (next.every((item, idx) => item.id === cuboids[idx]?.id)) return
      replaceScene((current) => ({ ...current, cuboids: next }), "置于顶层")
      return
    }
    if (effectiveAction === "bottom") {
      const kept = cuboids.filter((item) => !moveSet.has(item.id))
      const moved = cuboids.filter((item) => moveSet.has(item.id))
      const next = [...moved, ...kept]
      if (next.every((item, idx) => item.id === cuboids[idx]?.id)) return
      replaceScene((current) => ({ ...current, cuboids: next }), "置于底层")
      return
    }
    let changed = false
    if (effectiveAction === "up") {
      for (let i = cuboids.length - 2; i >= 0; i -= 1) {
        if (moveSet.has(cuboids[i]!.id) && !moveSet.has(cuboids[i + 1]!.id)) {
          const tmp = cuboids[i]!
          cuboids[i] = cuboids[i + 1]!
          cuboids[i + 1] = tmp
          changed = true
        }
      }
    } else {
      for (let i = 1; i < cuboids.length; i += 1) {
        if (moveSet.has(cuboids[i]!.id) && !moveSet.has(cuboids[i - 1]!.id)) {
          const tmp = cuboids[i]!
          cuboids[i] = cuboids[i - 1]!
          cuboids[i - 1] = tmp
          changed = true
        }
      }
    }
    if (!changed) return
    replaceScene(
      (current) => ({ ...current, cuboids }),
      effectiveAction === "up" ? "上移一层" : "下移一层",
    )
  }

  function handleAlign(action: AlignmentAction) {
    const targets = selectedLayers.length > 0 ? selectedLayers : selected ? [selected] : []
    const unlockedTargets = targets.filter(
      (layer) => !(boardEffectiveStates?.get(layer.id)?.locked ?? layer.locked),
    )
    if (unlockedTargets.length === 0) return
    if (
      board &&
      (action === "center-h" || action === "center-v") &&
      unlockedTargets.length === 1
    ) {
      const only = unlockedTargets[0]!
      const parents = resolveLayerParents(scene.cuboids)
      const parentId = parents.get(only.id)
      const parent = parentId ? scene.cuboids.find((l) => l.id === parentId) : undefined
      if (parent && isBoardGroupPanel(parent)) {
        const nextCenter: Vector =
          action === "center-h"
            ? [Number(parent.center[0].toFixed(3)), only.center[1], only.center[2]]
            : [only.center[0], only.center[1], Number(parent.center[2].toFixed(3))]
        replaceScene(
          (current) => {
            const expanded = expandCentersWithPanelDescendants(
              current.cuboids,
              new Map([[only.id, nextCenter]]),
              false,
            )
            return {
              ...current,
              cuboids: current.cuboids.map((layer) => {
                const pos = expanded.get(layer.id)
                return pos ? { ...layer, center: pos } : layer
              }),
            }
          },
          action === "center-h" ? "水平居中" : "垂直居中",
        )
        return
      }
    }
    const aligned = computeAlignedCenters(unlockedTargets, action, board, boardWidth, boardHeight)
    if (aligned.size === 0) return
    replaceScene(
      (current) => {
        const expanded = expandCentersWithPanelDescendants(current.cuboids, aligned, false)
        return {
          ...current,
          cuboids: current.cuboids.map((layer) => {
            const nextCenter = expanded.get(layer.id)
            return nextCenter ? { ...layer, center: nextCenter } : layer
          }),
        }
      },
      "对齐组件",
    )
  }

  function handleDistribute(action: DistributeAction) {
    const unlockedSelected = unlockedSelectedLayers.filter(
      (layer) => !(boardEffectiveStates?.get(layer.id)?.hidden ?? layer.hidden),
    )
    if (unlockedSelected.length < 3) return

    const distributed = computeDistributedCenters(unlockedSelected, action)
    if (distributed.size === 0) return

    replaceScene(
      (current) => {
        const expanded = expandCentersWithPanelDescendants(current.cuboids, distributed, false)
        return {
          ...current,
          cuboids: current.cuboids.map((layer) => {
            const nextCenter = expanded.get(layer.id)
            return nextCenter ? { ...layer, center: nextCenter } : layer
          }),
        }
      },
      "等距排列组件",
    )
    appendLog("system", "info", `已按 ${action} 等距排列 ${distributed.size} 个组件`)
  }

  async function handleReplaceProjectAsset(
    entry: ProjectResourceEntry,
    file: File,
  ): Promise<string | null> {
    let nextUrl: string | null = null
    try {
      const uploaded = await projectsApi.uploadAsset(file, file.name)
      nextUrl = uploaded.url
    } catch {
      nextUrl = await new Promise<string | null>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null)
        reader.onerror = () => resolve(null)
        reader.readAsDataURL(file)
      })
    }
    if (!nextUrl) {
      showToast("素材上传失败，请重试")
      return null
    }
    const result = replaceProjectResourceInBoards(
      boards,
      foreboard,
      backboard,
      entry.locator,
      nextUrl,
    )
    if (!result.replaced) {
      showToast("未找到可替换的素材引用")
      return null
    }
    commitSnapshot(
      {
        boards: result.boards,
        foreboard: result.foreboard,
        backboard: result.backboard,
      },
      `替换素材「${entry.resourceName}」`,
    )
    showToast("素材替换成功")
    appendLog("system", "info", `已替换素材「${entry.resourceName}」`)
    return nextUrl
  }

  function setCanvasView(mode: "2d" | "3d") {
    if (mode === "3d") {
      enterTwin3D()
      return
    }
    exitTwin3D()
  }

  function aiAddTitleSuite() {
    const titlePreset = COMPONENT_PRESETS.find((item) => item.id === "text-single")
    if (titlePreset) {
      addPreset(titlePreset)
    }
  }

  function aiCenterSelected() {
    if (!selected || selected.locked) return
    updateLayer(selected.id, { center: [0, selected.center[1], 0] }, "居中组件")
    appendLog("system", "info", `已将组件「${selected.name ?? selected.id}」居中`)
  }

  function aiAddSampleChart() {
    const chartPreset = COMPONENT_PRESETS.find((item) => item.chartEntry?.thumbnail === "grouped-2")
    if (chartPreset) {
      addPreset(chartPreset)
    }
  }

  function openAddDataModal() {
    const ev = new CustomEvent("dt:open-data-source-modal", {
      cancelable: true,
      detail: {
        mode: "add",
        initialTab: "add" as const,
        projectId: project.id,
        boardId: editingBoard.id,
        layerId: selection ?? null,
        dataSources,
        dataConditions,
        params: projectSettings.params ?? [],
      },
    })
    window.dispatchEvent(ev)
    if (!ev.defaultPrevented) {
      selectLayer(undefined)
      setInspectorTab("data")
      setFocusSection(null)
    }
  }

  function openEditDataModal() {
    const ev = new CustomEvent("dt:open-data-source-modal", {
      cancelable: true,
      detail: {
        mode: "edit",
        sourceId: dataSources[0]?.id,
        projectId: project.id,
        boardId: editingBoard.id,
        layerId: selection ?? null,
        dataSources,
        dataConditions,
        params: projectSettings.params ?? [],
      },
    })
    window.dispatchEvent(ev)
    if (!ev.defaultPrevented) {
      setInspectorTab("data")
      setFocusSection(null)
    }
  }

  function openReplaceDataModal() {
    const ev = new CustomEvent("dt:open-data-source-modal", {
      cancelable: true,
      detail: {
        mode: "edit",
        initialTab: "replace" as const,
        projectId: project.id,
        boardId: editingBoard.id,
        layerId: selection ?? null,
        dataSources,
        dataConditions,
        params: projectSettings.params ?? [],
      },
    })
    window.dispatchEvent(ev)
    if (!ev.defaultPrevented) {
      setDataSourceModalState({
        open: true,
        mode: "edit",
        initialTab: "replace",
      })
    }
  }

  function openDataConditionsModal() {
    const ev = new CustomEvent("dt:open-data-conditions-modal", {
      cancelable: true,
      detail: {
        projectId: project.id,
        boardId: editingBoard.id,
        layerId: selection ?? null,
        dataSources,
        dataConditions,
        params: projectSettings.params ?? [],
      },
    })
    window.dispatchEvent(ev)
    if (!ev.defaultPrevented) {
      setInspectorTab("data")
      setFocusSection(null)
    }
  }

  function refreshData() {
    window.dispatchEvent(
      new CustomEvent("dt:refresh-data", {
        detail: {
          projectId: project.id,
          boardId: editingBoard.id,
          layerId: selection ?? null,
          dataSources,
          timestamp: new Date().toISOString(),
        },
      }),
    )
    showToast("数据刷新成功")
    appendLog("dev", "info", `已刷新看板「${editingBoard.name}」数据源`)
    appendLog("system", "info", `已触发数据源刷新（${nowTimeLabel()}）`)
  }

  function jumpToLayer(boardId: string, role: AssetBoardRole, layerId?: string) {
    setEditingTwinId(null)
    setActiveRole(role)
    if (role === "board" && boards.some((b) => b.id === boardId)) {
      setActiveId(boardId)
    }
    setFocusSection(null)
    setSelectedIds(layerId ? [layerId] : [])
  }

  function runDebugCommand(command: string) {
    const trimmed = command.trim()
    if (!trimmed) return

    if (trimmed === "clear") {
      setDebugLogs([])
      return
    }
    if (trimmed === "help") {
      appendLog(
        "dev",
        "info",
        "可用命令: help | boards | layers | scripts | reload | clear | 直接输入 Lua 5.4 语句或 `= 表达式`（如 `= element.name`、`element:set_option(\"text\", \"你好\")`）",
      )
      return
    }
    if (trimmed === "boards") {
      const boardList = boards
        .map((item) => (item.id === active.id && resolvedRole === "board" ? `${item.name}*` : item.name))
        .join("、")
      const extras = [
        foreboard ? (resolvedRole === "fore" ? "前景看板*" : "前景看板") : null,
        backboard ? (resolvedRole === "back" ? "背景看板*" : "背景看板") : null,
      ]
        .filter(Boolean)
        .join("、")
      appendLog(
        "dev",
        "info",
        `子看板: ${boardList}${extras ? ` | 辅助看板: ${extras}` : ""} (当前: ${resolvedRole})`,
      )
      return
    }
    if (trimmed === "layers") {
      const names = scene.cuboids
        .map((layer, index) => layer.name?.trim() || `${objectLabel} ${index + 1}`)
        .join("、")
      appendLog("dev", "info", `「${editingBoard.name}」共 ${scene.cuboids.length} 个图层${names ? `: ${names}` : ""}`)
      return
    }
    if (trimmed === "scripts") {
      const metas = Object.values(editLuaBundleRef.current.scriptMeta)
      if (metas.length === 0) {
        appendLog("dev", "info", "当前看板暂无 Lua 5.4 二开脚本（选中组件 -> 右侧「代码」选项卡添加）")
        return
      }
      const layerNameById = new Map(
        resolvedScene.cuboids.map((l) => [l.id, l.name?.trim() || l.id]),
      )
      const summary = metas
        .map((m) => {
          const targetLabel = m.elementId ? (layerNameById.get(m.elementId) ?? m.elementId) : "看板"
          return `${m.name || m.scriptId}(${m.enabled ? "启用" : "禁用"} -> ${targetLabel})`
        })
        .join("；")
      appendLog("dev", "info", `当前看板共 ${metas.length} 个二开脚本: ${summary}`)
      return
    }
    if (trimmed === "reload") {
      pendingImmediateReloadRef.current = true
      setEditLuaReloadRequestTick((n) => n + 1)
      appendLog("dev", "info", "已重新加载并执行当前看板 Lua 5.4 二开脚本")
      return
    }

    appendLog("dev", "info", `> ${trimmed}`)
    const targetLayerId =
      (isTwinEditMode &&
      (selectedTwinTarget?.kind === "node" || selectedTwinTarget?.kind === "cuboid")
        ? selectedTwinTarget.id
        : "") ||
      selectedIds[0] ||
      ""
    const isExplicitExpr = trimmed.startsWith("=")
    const exprBody = isExplicitExpr ? trimmed.slice(1).trim() : null
    if (isExplicitExpr && !exprBody) {
      appendLog("dev", "warn", "请输入 Lua 表达式，例如: = element.name 或 = 1 + 2")
      return
    }
    const luaSnippet =
      exprBody !== null
        ? `local __r = table.pack(${exprBody})\nconsole.log(table.unpack(__r, 1, __r.n))`
        : trimmed

    const activeBridge = editLuaBridgeRef.current ?? ensureEditLuaReplBridge()
    if (!activeBridge) {
      appendLog("dev", "warn", "当前运行环境不支持 Web Worker，无法执行 Lua 5.4 调试指令")
      return
    }
    activeBridge.runInlineScript(luaSnippet, {
      targetId: targetLayerId,
      name: "REPL",
      allowExpressionFallback: !isExplicitExpr,
    })
  }

  function openHistoryLog() {
    appendLog("system", "info", `当前历史记录：可撤销 ${past.length} 步，可恢复 ${future.length} 步`)
  }

  function exportProjectBinary(deployment: boolean) {
    const projectName = name.trim() || project.name
    const blob = compilePublishedProject({
      ...project,
      name: projectName,
      boards: toProjectBoards(boards, foreboard, backboard),
      projectSettings,
      settings: projectSettings,
      ...(projectSettings.deployment ? { deployment: projectSettings.deployment } : {}),
      mode: deployment ? "published" : "editor",
      exportedAtMs: Date.now(),
    })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    const safeName = projectName.replace(/[\\/:*?"<>|]/g, "-") || "project"
    anchor.download = deployment ? `${safeName}-deploy.dtpj` : `${safeName}.dtpj`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    appendLog("system", "info", deployment ? "已导出 DTPJ 部署包" : "已导出 DTPJ 项目包")
  }

  function buildSaveExtras(override?: {
    activeBoardId?: string
    projectSettings?: ProjectSettings
    historySnapshotUrl?: string | null
    coverUrl?: string | null
  }): ProjectSaveExtras {
    return {
      activeBoardId: override?.activeBoardId ?? active.id,
      projectSettings: override?.projectSettings ?? projectSettings,
      dataSources,
      dataConditions,
      interactions,
      states,
      ...(override?.historySnapshotUrl !== undefined
        ? { historySnapshotUrl: override.historySnapshotUrl }
        : {}),
      ...(override?.coverUrl !== undefined ? { coverUrl: override.coverUrl } : {}),
    }
  }

  async function handleExportDtpj(opts: {
    portable?: import("@/lib/portableProject").PortableOptions
    convertDynamicToStatic: boolean
    filename: string
  }): Promise<void> {
    const schemaBoards = await persistProjectAssets(
      toProjectBoards(boards, foreboard, backboard),
      uploadedAssets.current,
    )
    const nextSettings: ProjectSettings = {
      ...projectSettings,
      activeBoardId: active.id,
      dataSources,
      dataConditions,
      interactions,
      states,
    }
    const dtpjSnapshot = compilePublishedProjectBytes({
      ...project,
      name: name.trim() || project.name,
      boards: schemaBoards,
      scene: schemaBoards[0]?.scene ?? null,
      settings: nextSettings,
      projectSettings: nextSettings,
      activeBoardId: active.id,
      dataSources,
      dataConditions,
      interactions,
      states,
      mode: "editor",
    })
    await projectsApi.exportDtpj(project.id, {
      convertDynamicToStatic: opts.convertDynamicToStatic,
      filename: opts.filename,
      portable: opts.portable,
      dtpjSnapshot,
    })
    recordLocalHistorySnapshot({
      projectId: project.id,
      label: `导出项目文件：${name.trim() || project.name}`,
      boardCount: schemaBoards.length,
      revision: latestServerRevisionRef.current ?? project.draftRevision,
    })
    appendLog("system", "info", `已导出项目文件：${opts.filename}`)
    showToast("已导出项目文件")
  }

  useEffect(() => {
    if (needsCredentialsToastShownRef.current) return
    if (!dataSources.some((ds) => ds._needsCredentials)) return
    needsCredentialsToastShownRef.current = true
    const timer = window.setTimeout(() => {
      showToast("部分动态数据源在导出时已脱敏凭据，请在「数据 → 编辑数据」中补填密码或 Token。")
    }, 0)
    return () => window.clearTimeout(timer)
  }, [dataSources, showToast])

  async function handleSaveAs(nextName: string): Promise<ProjectWithExtras | null> {
    const schemaBoards = await persistProjectAssets(
      toProjectBoards(boards, foreboard, backboard),
      uploadedAssets.current,
    )
    const created = await projectsApi.saveAs(project.id, {
      name: nextName,
      boards: schemaBoards,
      settings: {
        ...projectSettings,
        activeBoardId: active.id,
        dataSources,
        dataConditions,
        interactions,
        states,
      },
    })
    appendLog("system", "info", `已另存为新项目「${created.name}」`)
    showToast("项目另存为成功！")
    return created
  }

  async function handleExportDeployment() {
    try {
      const schemaBoards = await persistProjectAssets(
        toProjectBoards(boards, foreboard, backboard),
        uploadedAssets.current,
      )
      await deploymentApi.download(project.id, {
        name: name.trim() || project.name,
        boards: schemaBoards,
        settings: {
          ...projectSettings,
          activeBoardId: active.id,
          dataSources,
          dataConditions,
          interactions,
          states,
        },
        ...(projectSettings.deployment ? { deployment: projectSettings.deployment } : {}),
      })
      appendLog("system", "info", "已导出部署文件")
      showToast("已导出部署文件")
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : "导出部署文件失败"
      setError(msg)
      appendLog("system", "error", msg)
    }
  }

  async function handleSaveProjectSettings(nextSettings: ProjectSettings, nextProjectName?: string) {
    setProjectSettings(nextSettings)
    if (nextProjectName) {
      setName(nextProjectName)
    }
    await save("save", {
      projectSettings: nextSettings,
      ...(nextProjectName ? { name: nextProjectName } : {}),
      force: true,
    })
    showToast("项目设置已保存")
  }

  async function save(
    action: "save" | "publish",
    override?: {
      name?: string
      projectSettings?: ProjectSettings
      force?: boolean
      silent?: boolean
    },
  ): Promise<boolean> {
    if (override?.force) {
      while (saveInFlight.current && activeSavePromise.current) {
        await activeSavePromise.current
      }
    }
    const targetName = (override?.name ?? name).trim()
    const shouldSave = needsSave || Boolean(override?.force)
    if (saveInFlight.current || !targetName || (action === "save" && !shouldSave)) return false
    saveInFlight.current = true
    if (!override?.silent) {
      setError("")
    }
    setPending(action)
    const run = (async () => {
      try {
        await metadataSyncChainRef.current
        let current: ProjectWithExtras = project
        let latestBoards = toProjectBoards(boards, foreboard, backboard)
        let resolvedCoverUrl: string | undefined = undefined
        let historySnapshotUrl: string | null | undefined = undefined
        if (shouldSave) {
          const schemaBoards = await persistProjectAssets(latestBoards, uploadedAssets.current)
          latestBoards = schemaBoards
          try {
            const uploadCoverDataUri = async (dataUri: string, filenamePrefix: string): Promise<string | undefined> => {
              const cached = uploadedAssets.current.get(dataUri)
              if (cached && cached.startsWith("/api/project-assets/")) return cached
              const resp = await fetch(dataUri)
              const blob = await resp.blob()
              if (blob.size <= 0 || blob.size > 4 * 1024 * 1024) return undefined
              const ext = blob.type === "image/svg+xml" ? "svg" : "webp"
              const uploaded = await projectsApi.uploadAsset(blob, `${filenamePrefix}.${ext}`)
              if (uploaded.url.startsWith("/api/project-assets/")) {
                uploadedAssets.current.set(dataUri, uploaded.url)
                return uploaded.url
              }
              return undefined
            }
            for (let bi = 0; bi < schemaBoards.length; bi += 1) {
              const boardItem = schemaBoards[bi]
              const boardCover = boardItem?.scene?.settings?.coverDataUrl?.trim() ?? ""
              if (boardCover.startsWith("data:image/")) {
                const uploadedUrl = await uploadCoverDataUri(boardCover, `board-cover-${bi}`)
                if (uploadedUrl && boardItem?.scene?.settings) {
                  boardItem.scene.settings.coverDataUrl = uploadedUrl
                }
              }
            }
            const manualCover = schemaBoards[0]?.scene?.settings?.coverDataUrl?.trim() ?? ""
            if (manualCover.startsWith("/api/project-assets/")) {
              resolvedCoverUrl = manualCover
            } else {
              const autoCover = captureBoardCover()
              if (autoCover.startsWith("data:image/")) {
                const uploadedUrl = await uploadCoverDataUri(autoCover, "project-cover")
                if (uploadedUrl) resolvedCoverUrl = uploadedUrl
              }
            }
          } catch {
            // Cover upload is best-effort and must never fail project save.
          }
          if (loadWorkspaceSettings().saveHistorySnapshot && resolvedCoverUrl) {
            historySnapshotUrl = resolvedCoverUrl
          }
        }
        const extras = buildSaveExtras({
          projectSettings: override?.projectSettings,
          ...(resolvedCoverUrl !== undefined ? { coverUrl: resolvedCoverUrl } : {}),
          ...(historySnapshotUrl !== undefined ? { historySnapshotUrl } : {}),
        })
        if (shouldSave) {
          current = await onSave(latestBoards, targetName, extras)
          if (current.draftRevision) {
            latestServerRevisionRef.current = current.draftRevision
          }
          setSaved({
            boards,
            foreboard,
            backboard,
            name: current.name,
            projectSettings: extras.projectSettings ?? projectSettings,
            dataSources,
            dataConditions,
            interactions,
            states,
          })
          const savedName = current.name
          setName((latest) => (latest === name || override?.name ? savedName : latest))
          recordLocalHistorySnapshot({
            projectId: current.id,
            label: `${savedName} · ${action === "publish" ? "发布前保存" : "保存快照"}`,
            boardCount: latestBoards.length,
            revision: current.draftRevision ?? null,
          })
        }
        if (action === "publish") {
          onPublish({
            ...current,
            boards: latestBoards,
            ...extras,
            ...(extras.projectSettings?.deployment
              ? { deployment: extras.projectSettings.deployment }
              : {}),
          })
        }
        return true
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "无法保存项目，请重试。"
        appendLog("system", "error", message)
        if (!override?.silent) {
          setError(message)
        }
        return false
      } finally {
        saveInFlight.current = false
        activeSavePromise.current = null
        setPending(null)
      }
    })()
    activeSavePromise.current = run
    return run
  }

  function startResize(side: "left" | "right", event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    resizerDrag.current = {
      side,
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: side === "left" ? leftWidth : rightWidth,
    }
    setActiveResizer(side)
  }

  function moveResize(event: PointerEvent<HTMLButtonElement>) {
    const drag = resizerDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const delta = event.clientX - drag.startX
    if (drag.side === "left") {
      setLeftWidth(clamp(drag.startWidth + delta, LEFT_WIDTH_MIN, LEFT_WIDTH_MAX))
    } else {
      setRightWidth(clamp(drag.startWidth - delta, RIGHT_WIDTH_MIN, RIGHT_WIDTH_MAX))
    }
  }

  function finishResize(event: PointerEvent<HTMLButtonElement>) {
    const drag = resizerDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    resizerDrag.current = null
    setActiveResizer(null)
  }

  function toggleSelectedHidden() {
    const targets = selectedLayers.length > 0 ? selectedLayers : selected ? [selected] : []
    if (targets.length === 0) return
    const effectiveStates = board ? resolveLayerEffectiveStates(scene.cuboids) : null
    const nextHidden = targets.some((layer) => !(effectiveStates?.get(layer.id)?.hidden ?? layer.hidden))
    const idSet = new Set<string>()
    for (const target of targets) {
      idSet.add(target.id)
      if (target.kit && !(board && isBoardGroupPanel(target))) {
        const descendants = collectKitDescendantIds(scene.cuboids, target.id)
        for (const descId of descendants) {
          idSet.add(descId)
        }
      }
    }
    const label =
      targets.length === 1
        ? nextHidden
          ? "隐藏组件"
          : "显示组件"
        : nextHidden
          ? `隐藏 ${targets.length} 个组件`
          : `显示 ${targets.length} 个组件`
    replaceScene(
      (current) => ({
        ...current,
        cuboids: current.cuboids.map((layer) =>
          idSet.has(layer.id) ? { ...layer, hidden: nextHidden } : layer,
        ),
      }),
      label,
    )
    appendLog("system", "info", `已${label}`)
  }

  function toggleSelectedLocked() {
    const targets = selectedLayers.length > 0 ? selectedLayers : selected ? [selected] : []
    if (targets.length === 0) return
    const effectiveStates = board ? resolveLayerEffectiveStates(scene.cuboids) : null
    const nextLocked = targets.some((layer) => !(effectiveStates?.get(layer.id)?.locked ?? layer.locked))
    const idSet = new Set<string>()
    for (const target of targets) {
      idSet.add(target.id)
      if (target.kit && !(board && isBoardGroupPanel(target))) {
        const descendants = collectKitDescendantIds(scene.cuboids, target.id)
        for (const descId of descendants) {
          idSet.add(descId)
        }
      }
    }
    const label =
      targets.length === 1
        ? nextLocked
          ? "锁定图层"
          : "解锁图层"
        : nextLocked
          ? `锁定 ${targets.length} 个图层`
          : `解锁 ${targets.length} 个图层`
    replaceScene(
      (current) => ({
        ...current,
        cuboids: current.cuboids.map((layer) =>
          idSet.has(layer.id) ? { ...layer, locked: nextLocked } : layer,
        ),
      }),
      label,
    )
    appendLog("system", "info", `已${label}`)
  }

  function nudgeSelected(dx: number, dz: number) {
    const targets = selectedLayers.length > 0 ? selectedLayers : selected ? [selected] : []
    if (targets.length === 0) return
    const expandedSet = new Set<string>()
    const physicalDescendants = new Set<string>()
    const effectiveStates = board ? resolveLayerEffectiveStates(scene.cuboids) : null
    for (const target of targets) {
      if (target.locked || effectiveStates?.get(target.id)?.locked) continue
      expandedSet.add(target.id)
      if (board && isBoardGroupPanel(target)) {
        for (const descId of collectLayerDescendants(scene.cuboids, target.id)) {
          expandedSet.add(descId)
          physicalDescendants.add(descId)
        }
      } else if (target.kit) {
        for (const descId of collectKitDescendantIds(scene.cuboids, target.id)) {
          expandedSet.add(descId)
        }
      }
    }
    if (expandedSet.size === 0) return
    replaceScene(
      (current) => ({
        ...current,
        cuboids: current.cuboids.map((layer) => {
          if (!expandedSet.has(layer.id) || (layer.locked && !physicalDescendants.has(layer.id))) return layer
          return {
            ...layer,
            center: [
              clamp(layer.center[0] + dx, -10_000, 10_000),
              layer.center[1],
              clamp(layer.center[2] + dz, -10_000, 10_000),
            ],
          }
        }),
      }),
      "微调组件位置",
    )
  }

  function toggleGuidesVisible(next?: boolean) {
    const value = next ?? !guidesVisible
    if (value === guidesVisible) return
    const label = value ? "显示辅助线" : "隐藏辅助线"
    updateBoardSettings({ guidesVisible: value }, label)
    showToast(`已${label}`)
    appendLog("system", "info", `已${label}`)
  }

  function toggleGuidesLocked(next?: boolean) {
    const value = next ?? !guidesLocked
    if (value === guidesLocked) return
    const label = value ? "锁定辅助线" : "解锁辅助线"
    updateBoardSettings({ guidesLocked: value }, label)
    showToast(`已${label}`)
    appendLog("system", "info", `已${label}`)
  }

  function handleCustomGuidesChange(nextGuides: GuideLines, label = "编辑辅助线") {
    updateBoardSettings({ customGuides: nextGuides }, label)
  }

  function handleAddCenterGuides() {
    if (guidesLocked || !guidesVisible) return
    const cx = Math.round(boardSettings.widthPx / 2)
    const cy = Math.round(boardSettings.heightPx / 2)
    const nextGuides: GuideLines = {
      vertical: customGuides.vertical.includes(cx) ? customGuides.vertical : [...customGuides.vertical, cx],
      horizontal: customGuides.horizontal.includes(cy) ? customGuides.horizontal : [...customGuides.horizontal, cy],
    }
    updateBoardSettings({ customGuides: nextGuides }, "添加中心参考线")
    showToast("已添加中心参考线")
  }

  function handleClearGuides() {
    if (guidesLocked || !hasCustomGuides) return
    updateBoardSettings({ customGuides: { vertical: [], horizontal: [] } }, "清空辅助线")
    showToast("已清空辅助线")
  }

  function saveViaShortcut() {
    if (saveInFlight.current || !name.trim()) return
    if (!needsSave) {
      showToast("所有更改均已保存")
      return
    }
    void save("save").then((ok) => {
      if (ok) showToast("项目已保存")
    })
  }

  const activeTwinCamera = isTwinEditMode
    ? ((scene.sceneSettings?.mainCameraId
        ? scene.cameras?.find((c) => c.id === scene.sceneSettings?.mainCameraId)
        : undefined) ?? scene.cameras?.[0])
    : undefined
  const suppressEscapeForFpsPointerLock = Boolean(
    (activeTwinCamera?.kind === "fps" || activeTwinCamera?.kind === "walk") &&
      activeTwinCamera.collision?.lockPointer,
  )
  const lastPointerUnlockAtRef = useRef(0)

  const shortcutHandlersRef = useRef({
    busy: pending !== null,
    save: saveViaShortcut,
    openSaveAs: () => setSaveAsOpen(true),
    openRename: () => setRenameOpen(true),
    openSettings: () => setSettingsOpen(true),
    openComponentSearch: () => window.dispatchEvent(new CustomEvent("dt:open-component-search")),
    addBoard,
    undo,
    redo,
    copySelected,
    pasteClipboard,
    deleteSelected,
    selectAll,
    refreshData,
    openEditData: openEditDataModal,
    fitZoom: () => setZoom("fit"),
    groupSelection: handleGroupSelection,
    ungroupSelection: handleUngroupSelection,
    toggleHidden: toggleSelectedHidden,
    toggleLocked: toggleSelectedLocked,
    nudgeSelected,
    isBoard: board,
    toggleGuidesVisible: () => toggleGuidesVisible(),
    toggleGuidesLocked: () => toggleGuidesLocked(),
    toggleDebugHud: () => setDebugHudOpen((open) => !open),
    suppressEscapeForFpsPointerLock,
    cancelAuthoringOnEscape,
    popSurfaceAuthoringPointOnBackspace,
    drillUpMap2dOnBackspace: (): boolean => {
      const target = activeEditingMap2dId
        ? scene.cuboids.find((l) => l.id === activeEditingMap2dId)
        : selected && isWhaleMap2dLayer(selected)
          ? selected
          : undefined
      if (!target || !isWhaleMap2dLayer(target)) return false
      const cfg = readWhaleMap2dConfig(target)
      const rootAdcode = cfg.regionScope && cfg.regionScope !== "china" ? cfg.regionScope : "100000"
      const isDrilled = Boolean(cfg.activeAdcode && cfg.activeAdcode !== rootAdcode)
      if (!isDrilled) return false
      map2dDrillTrackerRef.current.armBackDrillUp(target.id)
      engineHostRef.current?.map2dDrillBack(target.id)
      return true
    },
    handleSurfaceAuthoringKey,
    exitTwin3D,
  })

  useEffect(() => {
    shortcutHandlersRef.current = {
      busy: pending !== null,
      save: saveViaShortcut,
      openSaveAs: () => setSaveAsOpen(true),
      openRename: () => setRenameOpen(true),
      openSettings: () => setSettingsOpen(true),
      openComponentSearch: () => window.dispatchEvent(new CustomEvent("dt:open-component-search")),
      addBoard,
      undo,
      redo,
      copySelected,
      pasteClipboard,
      deleteSelected,
      selectAll,
      refreshData,
      openEditData: openEditDataModal,
      fitZoom: () => setZoom("fit"),
      groupSelection: handleGroupSelection,
      ungroupSelection: handleUngroupSelection,
      toggleHidden: toggleSelectedHidden,
      toggleLocked: toggleSelectedLocked,
      nudgeSelected,
      isBoard: board,
      toggleGuidesVisible: () => toggleGuidesVisible(),
      toggleGuidesLocked: () => toggleGuidesLocked(),
      toggleDebugHud: () => setDebugHudOpen((open) => !open),
      suppressEscapeForFpsPointerLock,
      cancelAuthoringOnEscape,
      popSurfaceAuthoringPointOnBackspace,
      drillUpMap2dOnBackspace: (): boolean => {
        const target = activeEditingMap2dId
          ? scene.cuboids.find((l) => l.id === activeEditingMap2dId)
          : selected && isWhaleMap2dLayer(selected)
            ? selected
            : undefined
        if (!target || !isWhaleMap2dLayer(target)) return false
        const cfg = readWhaleMap2dConfig(target)
        const rootAdcode = cfg.regionScope && cfg.regionScope !== "china" ? cfg.regionScope : "100000"
        const isDrilled = Boolean(cfg.activeAdcode && cfg.activeAdcode !== rootAdcode)
        if (!isDrilled) return false
        map2dDrillTrackerRef.current.armBackDrillUp(target.id)
        engineHostRef.current?.map2dDrillBack(target.id)
        return true
      },
      handleSurfaceAuthoringKey,
      exitTwin3D,
    }
  })

  useEffect(() => {
    let escapeBlockedOnCapture = false
    const ESCAPE_OVERLAY_SELECTOR =
      '[role="menu"], [data-slot="context-menu-content"], [data-slot="dropdown-menu-content"], [role="dialog"], [role="alertdialog"], dialog[open], [data-slot="popover-content"], [role="listbox"]'

    function handlePointerLockChange() {
      if (!document.pointerLockElement) {
        lastPointerUnlockAtRef.current = Date.now()
      }
    }

    function handleKeyDownCapture(event: KeyboardEvent) {
      if (event.key === "Escape") {
        escapeBlockedOnCapture =
          Boolean(document.pointerLockElement) ||
          Date.now() - lastPointerUnlockAtRef.current < 500 ||
          shortcutHandlersRef.current.suppressEscapeForFpsPointerLock ||
          Boolean(document.querySelector(ESCAPE_OVERLAY_SELECTOR))
      } else {
        escapeBlockedOnCapture = false
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      const handlers = shortcutHandlersRef.current
      const action = matchEditorShortcut(event)
      if (!action) {
        if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
        if (isEditableTarget(event.target)) return
        const hasOpenDialog =
          (event.target instanceof Element &&
            Boolean(event.target.closest('[role="dialog"], [role="alertdialog"], dialog[open]'))) ||
          Boolean(document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]'))
        if (hasOpenDialog || handlers.busy) return
        const interactiveWidget =
          event.target instanceof Element &&
          Boolean(
            event.target.closest(
              '[role="slider"], [role="listbox"], [role="menu"], [role="menuitem"], [role="option"], [role="tree"], [role="tablist"], [role="combobox"]',
            ),
          )
        if (interactiveWidget) return
        const step = handlers.isBoard
          ? (event.shiftKey ? 10 : 1) / boardPixelsPerUnit
          : event.shiftKey
            ? 1
            : 0.1
        if (event.key === "ArrowLeft") {
          event.preventDefault()
          handlers.nudgeSelected(-step, 0)
        } else if (event.key === "ArrowRight") {
          event.preventDefault()
          handlers.nudgeSelected(step, 0)
        } else if (event.key === "ArrowUp") {
          event.preventDefault()
          handlers.nudgeSelected(0, -step)
        } else if (event.key === "ArrowDown") {
          event.preventDefault()
          handlers.nudgeSelected(0, step)
        }
        return
      }

      if (action === "save") {
        event.preventDefault()
        if (!handlers.busy) handlers.save()
        return
      }

      const hasOpenDialog =
        (event.target instanceof Element &&
          Boolean(event.target.closest('[role="dialog"], [role="alertdialog"], dialog[open]'))) ||
        Boolean(document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]'))
      if (hasOpenDialog) return

      if (action === "search-components") {
        const insideCatalog =
          event.target instanceof Element &&
          Boolean(event.target.closest('section[aria-label="组件库"]'))
        if (!isEditableTarget(event.target) || insideCatalog) {
          event.preventDefault()
          handlers.openComponentSearch()
        }
        return
      }

      if (isEditableTarget(event.target)) return

      if (action === "toggle-3d-debug-hud") {
        event.preventDefault()
        handlers.toggleDebugHud()
        return
      }

      if (action === "escape") {
        const escapeBlocked =
          escapeBlockedOnCapture ||
          event.defaultPrevented ||
          Boolean(document.pointerLockElement) ||
          Date.now() - lastPointerUnlockAtRef.current < 500 ||
          handlers.suppressEscapeForFpsPointerLock ||
          Boolean(document.querySelector(ESCAPE_OVERLAY_SELECTOR))
        escapeBlockedOnCapture = false
        if (escapeBlocked) return
        if (handlers.cancelAuthoringOnEscape()) {
          event.preventDefault()
          return
        }
        handlers.exitTwin3D()
        return
      }

      if (handlers.busy) return

      if (handlers.handleSurfaceAuthoringKey(event)) {
        event.preventDefault()
        return
      }

      switch (action) {
        case "new-board":
          event.preventDefault()
          handlers.addBoard()
          break
        case "save-as":
          event.preventDefault()
          handlers.openSaveAs()
          break
        case "rename":
          event.preventDefault()
          handlers.openRename()
          break
        case "settings":
          event.preventDefault()
          handlers.openSettings()
          break
        case "edit-data":
          event.preventDefault()
          handlers.openEditData()
          break
        case "refresh-data":
          event.preventDefault()
          handlers.refreshData()
          break
        case "undo":
          event.preventDefault()
          handlers.undo()
          break
        case "redo":
          event.preventDefault()
          handlers.redo()
          break
        case "copy": {
          const textSelection = window.getSelection()?.toString() ?? ""
          if (textSelection.length > 0) return
          event.preventDefault()
          handlers.copySelected()
          break
        }
        case "paste": {
          if (handlers.pasteClipboard()) {
            event.preventDefault()
          }
          break
        }
        case "delete":
          if (event.key === "Backspace" && handlers.popSurfaceAuthoringPointOnBackspace()) {
            event.preventDefault()
            break
          }
          if (event.key === "Backspace" && handlers.drillUpMap2dOnBackspace()) {
            event.preventDefault()
            break
          }
          event.preventDefault()
          handlers.deleteSelected()
          break
        case "select-all":
          event.preventDefault()
          handlers.selectAll()
          break
        case "toggle-widget-visibility":
        case "toggle-selected-visibility":
          event.preventDefault()
          handlers.toggleHidden()
          break
        case "group":
          event.preventDefault()
          handlers.groupSelection()
          break
        case "ungroup":
          event.preventDefault()
          handlers.ungroupSelection()
          break
        case "toggle-guides":
          event.preventDefault()
          handlers.toggleGuidesVisible()
          break
        case "toggle-guides-lock":
          event.preventDefault()
          handlers.toggleGuidesLocked()
          break
        case "toggle-selected-lock":
          event.preventDefault()
          handlers.toggleLocked()
          break
        case "fit-zoom":
          event.preventDefault()
          handlers.fitZoom()
          break
      }
    }

    document.addEventListener("pointerlockchange", handlePointerLockChange)
    window.addEventListener("keydown", handleKeyDownCapture, true)
    window.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("pointerlockchange", handlePointerLockChange)
      window.removeEventListener("keydown", handleKeyDownCapture, true)
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [])

  // 山海鲸官方文档「图片」1. 提示：在 2D 看板中 Ctrl+V 粘贴剪贴板本地图片，保持原始分辨率创建图片组件
  const handleClipboardImagePasteRef = useRef<(file: File) => Promise<void>>(async () => {})
  useEffect(() => {
    handleClipboardImagePasteRef.current = async (file: File) => {
      if (!board || atCapacity) return
      try {
        const record = await saveBoardMedia(file)
        let widthPx = 200
        let heightPx = 200
        if (typeof createImageBitmap === "function") {
          const bitmap = await createImageBitmap(file)
          widthPx = Math.max(16, Math.min(3840, bitmap.width || 200))
          heightPx = Math.max(16, Math.min(2160, bitmap.height || 200))
          bitmap.close?.()
        }
        const layerId = newObjectId()
        const nextLayer: EditableLayer = {
          id: layerId,
          name: uniqueLayerName(scene.cuboids, "图片"),
          category: "media",
          presetId: "media-image",
          color: [1, 1, 1],
          opacity: 1,
          center: [0, 0, 0],
          size: [widthPx / boardPixelsPerUnit, 1, heightPx / boardPixelsPerUnit],
          rotation: 0,
          rotateX: 0,
          rotateY: 0,
          media: {
            ...defaultMediaState("image", [`dt-media://${record.id}`]),
            srcNames: [record.name],
          },
        }
        replaceScene(
          (cur) => ({ ...cur, cuboids: [...cur.cuboids, nextLayer] }),
          "粘贴本地图片",
          layerId,
        )
        showToast(`已粘贴图片「${record.name}」 (${widthPx}×${heightPx}px)`)
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : "粘贴图片失败")
      }
    }
  })

  useEffect(() => {
    function handleWindowPaste(event: ClipboardEvent) {
      if (!shortcutHandlersRef.current.isBoard) return
      if (isEditableTarget(event.target)) return
      const files = Array.from(event.clipboardData?.files ?? [])
      let imageFile = files.find((file) => file.type.startsWith("image/"))
      if (!imageFile && event.clipboardData?.items) {
        for (const item of Array.from(event.clipboardData.items)) {
          if (item.kind === "file" && item.type.startsWith("image/")) {
            imageFile = item.getAsFile() ?? undefined
            if (imageFile) break
          }
        }
      }
      if (!imageFile) return
      event.preventDefault()
      void handleClipboardImagePasteRef.current(imageFile)
    }
    window.addEventListener("paste", handleWindowPaste)
    return () => window.removeEventListener("paste", handleWindowPaste)
  }, [])

  useEffect(() => {
    function handleWindowDragEnd() {
      pendingDragRef.current = null
    }
    window.addEventListener("dragend", handleWindowDragEnd)
    return () => window.removeEventListener("dragend", handleWindowDragEnd)
  }, [])

  const [initialViewportSettled, setInitialViewportSettled] = useState(false)
  const [initialBootStage, setInitialBootStage] = useState<CanvasLoadingStage>("opening")
  const handleViewportBootStatusChange = useCallback((status: EditorViewportBootStatus) => {
    setEngineReady(Boolean(status.ready))
    if (status.stage) {
      setInitialBootStage(status.stage)
    }
    if (status.ready || Boolean(status.error) || status.deferBootForPrompt) {
      setInitialViewportSettled(true)
    }
  }, [setEngineReady])
  const hasPrepassLightConflict = useMemo(() => {
    if (!isTwinEditMode || !scene.sceneSettings?.quality?.disablePrepass) return false
    const hasNodeLight = (scene.nodes ?? []).some(
      (n) => (n.kind === "spotLight" || n.kind === "pointLight") && n.visible !== false,
    )
    const hasCuboidLight = scene.cuboids.some(
      (c) => (c.nodeKind === "spotLight" || c.nodeKind === "pointLight") && !c.hidden,
    )
    return hasNodeLight || hasCuboidLight
  }, [isTwinEditMode, scene.cuboids, scene.nodes, scene.sceneSettings?.quality?.disablePrepass])
  const prevPrepassLightConflictRef = useRef(false)
  useEffect(() => {
    if (hasPrepassLightConflict && !prevPrepassLightConflictRef.current) {
      const msg =
        "已禁用 PrePassRenderer：聚光灯/点光源将受 Forward 管线限制，体积光/延迟渲染效果不可用"
      showToast(msg)
      appendLog("system", "warn", msg)
    }
    prevPrepassLightConflictRef.current = hasPrepassLightConflict
  }, [appendLog, hasPrepassLightConflict, showToast])


  /** 图层级组件封面截屏：宿主 WebGPU 画布按图层视口裁剪。 */
  async function captureWidgetCover(layerId: string): Promise<string | undefined> {
    await engineHostRef.current?.waitForAssetsReady?.(2500)
    return engineHostRef.current?.captureWidgetDataUrl(layerId)
  }

  function captureBoardCover(): string {
    try {
      const canvas = canvasRef.current ?? document.querySelector<HTMLCanvasElement>(".editor-shell canvas")
      if (canvas && canvas.width > 0 && canvas.height > 0) {
        const dataUrl = canvas.toDataURL("image/webp", 0.85)
        if (dataUrl.startsWith("data:image/") && dataUrl.length > 64) {
          return dataUrl
        }
      }
    } catch {
      // Fallback to SVG cover preview when WebGL canvas is tainted or unavailable
    }

    const escapeXml = (text: string) =>
      text.replace(/[<>&'"]/g, (ch) =>
        ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === "&" ? "&amp;" : ch === "'" ? "&apos;" : "&quot;",
      )
    const bg = escapeXml(scene.background ?? "#1c222a")
    const label = escapeXml(editingBoard.name)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270"><rect width="480" height="270" fill="${bg}"/><rect x="16" y="16" width="448" height="238" rx="4" fill="none" stroke="#0089ff" stroke-opacity="0.35" stroke-width="1"/><text x="240" y="135" fill="#cccccc" font-family="sans-serif" font-size="18" text-anchor="middle" dominant-baseline="middle">${label}</text></svg>`
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  }

  const previewBoards = useMemo(
    () => toProjectBoards(boards, foreboard, backboard),
    [boards, foreboard, backboard],
  )
  const serializedForeboard = useMemo(
    () => (foreboard ? (toProjectBoards([foreboard])[0] ?? null) : null),
    [foreboard],
  )
  const serializedBackboard = useMemo(
    () => (backboard ? (toProjectBoards([backboard])[0] ?? null) : null),
    [backboard],
  )

  useEffect(() => {
    autoSaveRef.current = () => save("save", { silent: true })
  })

  const effectiveDataSources = useMemo(
    () =>
      dataSources.map((ds) => {
        if (preview) {
          const hasById = Object.hasOwn(previewPayloadOverrides, ds.id)
          const hasByName = Object.hasOwn(previewPayloadOverrides, ds.name)
          if (hasById || hasByName) {
            const payload = hasById ? previewPayloadOverrides[ds.id] : previewPayloadOverrides[ds.name]
            return {
              ...ds,
              sampleJson: JSON.stringify(payload),
              config: { ...ds.config, cachedData: payload },
            }
          }
        }
        const live = liveSourceCache[ds.id]
        const fp = sourceFingerprintsById.get(ds.id)
        const liveMatches =
          Boolean(live) && (!live?.configFingerprint || !fp || live.configFingerprint === fp)
        return live && liveMatches ? mergeLiveCacheIntoDataSource(ds, live) : ds
      }),
    [dataSources, liveSourceCache, sourceFingerprintsById, preview, previewPayloadOverrides],
  )

  // Collect layers across ALL project boards (active + sibling boards + foreboard/backboard)
  // so DataSourceModal's used-source badges and ReplaceDataSourceView cover the full project (`DEF-DATA-07`).
  const allProjectLayers = useMemo(() => {
    const combined: EditableLayer[] = [...scene.cuboids]
    for (const b of boards) {
      if (b.id === activeId && activeRole === "board") continue
      if (Array.isArray(b.scene?.cuboids)) {
        combined.push(...b.scene.cuboids)
      }
    }
    if (foreboard && activeRole !== "fore" && Array.isArray(foreboard.scene?.cuboids)) {
      combined.push(...foreboard.scene.cuboids)
    }
    if (backboard && activeRole !== "back" && Array.isArray(backboard.scene?.cuboids)) {
      combined.push(...backboard.scene.cuboids)
    }
    return combined
  }, [scene.cuboids, boards, foreboard, backboard, activeId, activeRole])

  const usedSourceTableKeys = useMemo(
    () => collectUsedSourceTableKeys(allProjectLayers, effectiveDataSources, dataConditions),
    [allProjectLayers, effectiveDataSources, dataConditions],
  )

  const resolvedTablesBySourceId = useMemo(() => {
    const map = new Map<string, ResolvedTable[]>()
    for (const ds of effectiveDataSources) {
      const hasPreviewOverride =
        preview &&
        (Object.hasOwn(previewPayloadOverrides, ds.id) || Object.hasOwn(previewPayloadOverrides, ds.name))
      const live = liveSourceCache[ds.id]
      const fp = sourceFingerprintsById.get(ds.id)
      const liveMatches =
        Boolean(live) && (!live?.configFingerprint || !fp || live.configFingerprint === fp)
      if (!hasPreviewOverride && liveMatches && live?.tables?.length) {
        map.set(ds.id, live.tables)
      } else {
        map.set(ds.id, resolveStaticSourceTables(ds))
      }
    }
    return map
  }, [effectiveDataSources, liveSourceCache, sourceFingerprintsById, preview, previewPayloadOverrides])

  const conditionContext = useMemo(
    () =>
      buildConditionContext({
        dataSources: effectiveDataSources,
        resolvedTablesBySourceId,
        dataConditions,
        projectParams: effectiveProjectParams,
      }),
    [effectiveDataSources, resolvedTablesBySourceId, dataConditions, effectiveProjectParams],
  )

  const { effectiveStateMode, defaultStateRows } = useMemo(() => {
    const stateConfigsObj = ((projectSettings as Record<string, unknown>).stateConfigs ?? {}) as Record<
      string,
      StateConfigEntry
    >

    // Resolve default rows from selected/active chart layer or primary data source
    const activeChartLayer =
      (selection ? scene.cuboids.find((l) => l.id === selection && Boolean(l.chart)) : undefined) ??
      scene.cuboids.find((l) => Boolean(l.chart))
    let rows: Record<string, unknown>[] = []
    if (activeChartLayer?.chart) {
      const cd = activeChartLayer.chart.data as Record<string, unknown>
      if (cd.sourceMode === "public" || cd.dataSourceMode === "public") {
        const rawPubId = typeof cd.publicSourceId === "string" && cd.publicSourceId ? cd.publicSourceId : undefined
        const effSrcId =
          rawPubId &&
          (resolvedTablesBySourceId.has(rawPubId) || effectiveDataSources.some((d) => d.id === rawPubId))
            ? rawPubId
            : effectiveDataSources[0]?.id
        const ds = effSrcId ? effectiveDataSources.find((d) => d.id === effSrcId) : undefined
        const tables = effSrcId ? resolvedTablesBySourceId.get(effSrcId) : undefined
        const pubTableId = typeof cd.publicTableId === "string" ? cd.publicTableId : undefined
        const table =
          (tables?.length ? findResolvedTableByIdOrName(tables, pubTableId, ds) : undefined) ??
          (ds ? findResolvedTableByIdOrName(resolveStaticSourceTables(ds), pubTableId, ds) : undefined)
        if (table) rows = table.rows
      } else if (Array.isArray(cd.rows)) {
        rows = cd.rows.filter(
          (r): r is Record<string, unknown> => r !== null && typeof r === "object" && !Array.isArray(r),
        )
      }
    }
    if (rows.length === 0 && effectiveDataSources[0]) {
      rows =
        resolvedTablesBySourceId.get(effectiveDataSources[0].id)?.[0]?.rows ??
        resolveStaticSourceTables(effectiveDataSources[0])[0]?.rows ??
        []
    }

    if (stateMode !== "default" || stateConfigsObj[stateMode]?.locked) {
      return { effectiveStateMode: stateMode, defaultStateRows: rows }
    }

    const list = buildAutoSwitchConfigList(states, stateConfigsObj)
    return {
      effectiveStateMode: evaluateStateConditions(list, rows, conditionContext) ?? stateMode,
      defaultStateRows: rows,
    }
  }, [states, projectSettings, conditionContext, stateMode, selection, scene.cuboids, effectiveDataSources, resolvedTablesBySourceId])

  const allBoardStateOverrides = useMemo(
    () =>
      (
        (projectSettings as Record<string, unknown>).boardStateOverrides ?? {}
      ) as Record<string, BoardStateOverridesMap>,
    [projectSettings],
  )
  const resolvedEditorBoardView = useMemo(
    () =>
      resolveBoardStateView(
        boardSettings,
        scene.background,
        effectiveStateMode,
        allBoardStateOverrides[editingBoard.id],
      ),
    [boardSettings, scene.background, effectiveStateMode, allBoardStateOverrides, editingBoard.id],
  )

  const {
    resolvedScene,
    missingSlotLayerIds,
    linkedByLayerMap,
    boundRowsByNode,
    hasActiveTwinTweens,
  } = useMemo(() => {
    const missing = new Set<string>()
    const linkedMap = new Map<string, number[]>()
    const nextCuboids =
      scene.cuboids.length === 0
        ? scene.cuboids
        : scene.cuboids.map((layer) => {
      const res = resolveLayerWithStateAndHydration({
        layer,
        boardStateId: effectiveStateMode,
        preferEditorActiveState: true,
        defaultStateRows,
        dataSources: effectiveDataSources,
        resolvedTablesBySourceId,
        conditionContext,
        hydrateLayer: (stateLayer) => {
          if (stateLayer.chart) {
            const resolved = resolveLayerChartState(stateLayer, {
              dataSources: effectiveDataSources,
              resolvedTablesBySourceId,
              dataConditions,
              projectParams: projectSettings.params ?? [],
              linkageSelections,
              allLayers: scene.cuboids,
            })
            return {
              layer: { ...stateLayer, chart: resolved.chartState },
              effectiveRows: resolved.resolvedRows,
              alreadyFiltered: true,
              missingRequiredSlots: resolved.missingRequiredSlots,
              linked: resolved.linked,
            }
          }
          const withKitData = stateLayer.kit
            ? hydrateKitLayerPublicData(stateLayer, effectiveDataSources, resolvedTablesBySourceId, conditionContext)
            : stateLayer
          if (withKitData.category === "map") {
            const mapCtx = {
              dataSources: effectiveDataSources,
              resolvedTablesBySourceId,
              linkageSelections,
              conditionContext,
            }
            const mapHydrated = hydrateWhaleMap2dLayerData(withKitData, mapCtx)
            const mapBindings = readWhaleMap2dConfig(mapHydrated).dataBindings
            const hasMapBindings = Boolean(
              mapBindings &&
                Object.values(mapBindings).some((v) => typeof v === "string" && v.trim().length > 0),
            )
            if (hasMapBindings) {
              return {
                layer: mapHydrated,
                effectiveRows: extractWhaleMap2dEffectiveRows(mapHydrated, mapCtx),
                alreadyFiltered: true,
              }
            }
            const rawRows = extractLayerRowsForStateEval(
              mapHydrated,
              defaultStateRows,
              effectiveDataSources,
              resolvedTablesBySourceId,
            )
            const filteredRows = applyWidgetConfigRowFilter(mapHydrated, rawRows, {
              dataSources: effectiveDataSources,
              resolvedTablesBySourceId,
              dataConditions,
              conditionContext,
            })
            return {
              layer: mapHydrated,
              effectiveRows: [...filteredRows],
              alreadyFiltered: true,
            }
          }
          const withLinkedImg = resolveLinkedImageLayer(
            withKitData,
            linkageSelections,
            scene.cuboids,
            effectiveDataSources,
            resolvedTablesBySourceId,
          )
          const hydrated = resolveLinkedTableLayer(withLinkedImg, linkageSelections, scene.cuboids)
          const rawRows = extractLayerRowsForStateEval(
            hydrated,
            defaultStateRows,
            effectiveDataSources,
            resolvedTablesBySourceId,
          )
          const { rows: linkageFilteredRows } = filterNonChartRowsByLinkage(
            hydrated,
            rawRows,
            linkageSelections,
            scene.cuboids,
          )
          const filteredRows = applyWidgetConfigRowFilter(hydrated, linkageFilteredRows, {
            dataSources: effectiveDataSources,
            resolvedTablesBySourceId,
            dataConditions,
            conditionContext,
          })
          return {
            layer: hydrated,
            effectiveRows: [...filteredRows],
            alreadyFiltered: true,
          }
        },
        evaluateOptionRoles: (hydratedLayer, effectiveRows, alreadyFiltered, layerConditionContext) =>
          evaluateOptionRoleOverrides(hydratedLayer, {
            dataSources: effectiveDataSources,
            resolvedTablesBySourceId,
            dataConditions,
            conditionContext: layerConditionContext,
            layerRows: effectiveRows,
            layerRowsAlreadyFiltered: alreadyFiltered,
          }),
      })
      if (res.missingRequiredSlots) missing.add(layer.id)
      if (res.linked && res.linked.length > 0) linkedMap.set(layer.id, res.linked)
      return res.layer
    })
    const twinRes = resolveSceneWithTwinDataBindingsForSession(
      {
        ...scene,
        ...(resolvedEditorBoardView.background !== undefined
          ? { background: resolvedEditorBoardView.background }
          : {}),
        cuboids: nextCuboids,
      },
      {
        dataSources: effectiveDataSources,
        resolvedTablesBySourceId,
        dataConditions,
        projectParams: projectSettings.params ?? [],
        linkageSelections,
        allLayers: nextCuboids,
      },
      twinTweenSessionId,
      twinTweenTick,
    )
    const fluidAppliedScene =
      board && !isTwinEditMode && resolvedEditorBoardView.settings.layoutMode === "fluid"
        ? {
            ...twinRes.scene,
            cuboids: applyFluidBoardLayout(twinRes.scene.cuboids, resolvedEditorBoardView.settings),
          }
        : twinRes.scene
    const groupAppliedScene = board && !isTwinEditMode
      ? { ...fluidAppliedScene, cuboids: applyFluidGroupLayouts(fluidAppliedScene.cuboids, resolvedEditorBoardView.settings.widthPx, resolvedEditorBoardView.settings.heightPx) }
      : fluidAppliedScene
    return {
      resolvedScene: groupAppliedScene,
      missingSlotLayerIds: missing,
      linkedByLayerMap: linkedMap,
      boundRowsByNode: twinRes.boundRowsByNode,
      hasActiveTwinTweens: twinRes.activeTweens,
    }
  }, [scene, board, isTwinEditMode, resolvedEditorBoardView, effectiveDataSources, resolvedTablesBySourceId, dataConditions, projectSettings.params, linkageSelections, effectiveStateMode, conditionContext, defaultStateRows, twinTweenSessionId, twinTweenTick])

  const resolvedSceneCuboids = resolvedScene.cuboids
  const twinUiScene = useMemo(() => {
    if (!isTwinEditMode) return scene
    const hasDataParticles = (resolvedScene.nodes ?? []).some(
      (n) => n.kind === "particleSystem" && n.props?.particleRole === "particle-data",
    )
    if (!hasDataParticles) return scene
    return {
      ...scene,
      nodes: mergeDataParticleChildrenForUi(scene.nodes, resolvedScene.nodes),
    }
  }, [isTwinEditMode, scene, resolvedScene.nodes])

  const currentPreviewEditableBoard = useMemo(() => {
    if (!preview) return active
    return (
      (previewActiveBoardId ? boards.find((b) => b.id === previewActiveBoardId) : undefined) ??
      active
    )
  }, [preview, previewActiveBoardId, boards, active])

  const [previewAlarmBook, setPreviewAlarmBook] = useState<AlarmBook>(() => new Map())
  const storedPreviewAlarms = useMemo(() => preview ? readAlarmHistory(project.id, "preview") : undefined, [preview, project.id])
  const {
    resolvedPreviewBoards,
    nextAlarmBook,
    resolvedPreviewForeboard,
    resolvedPreviewBackboard,
    previewLinkedByLayerMap,
    previewLookupLayers,
    previewResolvedBoard,
    previewBoundRowsByNode,
    hasActivePreviewTwinTweens,
  } = useMemo(() => {
    const linkedMap = new Map<string, number[]>()
    if (!preview) {
      return {
        nextAlarmBook: previewAlarmBook.size ? new Map() : previewAlarmBook,
        resolvedPreviewBoards: previewBoards,
        resolvedPreviewForeboard: serializedForeboard,
        resolvedPreviewBackboard: serializedBackboard,
        previewLinkedByLayerMap: linkedMap,
        previewLookupLayers: resolvedSceneCuboids,
        previewResolvedBoard: null as EditableBoard | null,
        previewBoundRowsByNode: new Map<string, Row[]>(),
        hasActivePreviewTwinTweens: false,
      }
    }
    const applyPreviewNodePatches = (
      nodes: TwinSceneNode[] | undefined,
      slotPrefix?: string,
    ): TwinSceneNode[] | undefined => {
      if (!nodes || nodes.length === 0) return nodes
      let mutated = false
      const next = nodes.map((n) => {
        const key = slotPrefix ? `${slotPrefix}::${n.id}` : n.id
        const hiddenVal = previewLayerPatches[key]?.hidden
        if (hiddenVal === undefined) return n
        const nextVisible = !hiddenVal
        if ((n.visible !== false) === nextVisible) return n
        mutated = true
        return { ...n, visible: nextVisible }
      })
      return mutated ? next : nodes
    }
    const applyPreviewPatch = (layer: EditableLayer): EditableLayer => {
      const patch = previewLayerPatches[layer.id]
      const patchedTwinNodes = layer.twinScene?.nodes
        ? applyPreviewNodePatches(layer.twinScene.nodes, layer.id)
        : undefined
      const twinChanged = Boolean(patchedTwinNodes && patchedTwinNodes !== layer.twinScene?.nodes)
      if (!patch && !twinChanged) return layer
      return {
        ...layer,
        ...patch,
        ...(patch?.widgetConfig
          ? { widgetConfig: { ...layer.widgetConfig, ...patch.widgetConfig } }
          : {}),
        ...(twinChanged && layer.twinScene
          ? { twinScene: { ...layer.twinScene, nodes: patchedTwinNodes } }
          : {}),
      }
    }
    const resolveBoard = (
      b: EditableBoard,
    ): {
      board: EditableBoard
      boundRowsByNode: Map<string, Row[]>
      alarmEvents: readonly AlarmEvent[]
      activeTweens: boolean
    } => {
      const patchedCuboids = b.scene.cuboids.map(applyPreviewPatch)
      const patchedTopNodes = applyPreviewNodePatches(b.scene.nodes)
      const resolvedCuboids = patchedCuboids.map((layer) => {
        const res = resolveLayerWithStateAndHydration({
          layer,
          boardStateId: effectiveStateMode,
          manualLayerStateId: previewLayerStateOverrides[layer.id],
          defaultStateRows,
          dataSources: effectiveDataSources,
          resolvedTablesBySourceId,
          conditionContext,
          hydrateLayer: (stateLayer) => {
            if (stateLayer.chart) {
              const resolved = resolveLayerChartState(stateLayer, {
                dataSources: effectiveDataSources,
                resolvedTablesBySourceId,
                dataConditions,
                projectParams: effectiveProjectParams,
                linkageSelections,
                allLayers: patchedCuboids,
                rowCarouselTick,
              })
              return {
                layer: { ...stateLayer, chart: resolved.chartState },
                effectiveRows: resolved.resolvedRows,
                alreadyFiltered: true,
                missingRequiredSlots: resolved.missingRequiredSlots,
                linked: resolved.linked,
              }
            }
            const withKitData = stateLayer.kit
              ? hydrateKitLayerPublicData(stateLayer, effectiveDataSources, resolvedTablesBySourceId, conditionContext)
              : stateLayer
            if (withKitData.category === "map") {
              const mapCtx = {
                dataSources: effectiveDataSources,
                resolvedTablesBySourceId,
                linkageSelections,
                conditionContext,
              }
              const mapHydrated = hydrateWhaleMap2dLayerData(withKitData, mapCtx)
              const mapBindings = readWhaleMap2dConfig(mapHydrated).dataBindings
              const hasMapBindings = Boolean(
                mapBindings &&
                  Object.values(mapBindings).some((v) => typeof v === "string" && v.trim().length > 0),
              )
              if (hasMapBindings) {
                return {
                  layer: mapHydrated,
                  effectiveRows: extractWhaleMap2dEffectiveRows(mapHydrated, mapCtx),
                  alreadyFiltered: true,
                }
              }
              const rawRows = extractLayerRowsForStateEval(
                mapHydrated,
                defaultStateRows,
                effectiveDataSources,
                resolvedTablesBySourceId,
              )
              const filteredRows = applyWidgetConfigRowFilter(mapHydrated, rawRows, {
                dataSources: effectiveDataSources,
                resolvedTablesBySourceId,
                dataConditions,
                conditionContext,
              })
              return {
                layer: mapHydrated,
                effectiveRows: [...filteredRows],
                alreadyFiltered: true,
              }
            }
            const withLinkedImg = resolveLinkedImageLayer(
              withKitData,
              linkageSelections,
              patchedCuboids,
              effectiveDataSources,
              resolvedTablesBySourceId,
            )
            const hydrated = resolveLinkedTableLayer(withLinkedImg, linkageSelections, patchedCuboids)
            const rawRows = extractLayerRowsForStateEval(
              hydrated,
              defaultStateRows,
              effectiveDataSources,
              resolvedTablesBySourceId,
            )
            const { rows: linkageFilteredRows } = filterNonChartRowsByLinkage(
              hydrated,
              rawRows,
              linkageSelections,
              patchedCuboids,
            )
            const filteredRows = applyWidgetConfigRowFilter(hydrated, linkageFilteredRows, {
              dataSources: effectiveDataSources,
              resolvedTablesBySourceId,
              dataConditions,
              conditionContext,
            })
            return {
              layer: hydrated,
              effectiveRows: [...filteredRows],
              alreadyFiltered: true,
            }
          },
          evaluateOptionRoles: (hydratedLayer, effectiveRows, alreadyFiltered, layerConditionContext) =>
            evaluateOptionRoleOverrides(hydratedLayer, {
              dataSources: effectiveDataSources,
              resolvedTablesBySourceId,
              dataConditions,
              conditionContext: layerConditionContext,
              layerRows: effectiveRows,
              layerRowsAlreadyFiltered: alreadyFiltered,
            }),
        })
        if (res.linked && res.linked.length > 0) linkedMap.set(layer.id, res.linked)
        return res.layer
      })
      const baseBoardSettings = {
        ...DEFAULT_BOARD_SETTINGS,
        ...b.scene.settings,
        ...b.settings,
      }
      const previewBoardView = resolveBoardStateView(
        baseBoardSettings,
        b.scene.background,
        effectiveStateMode,
        allBoardStateOverrides[b.id],
      )
      const twinRes = resolveSceneWithTwinDataBindingsForSession(
        {
          ...b.scene,
          ...(patchedTopNodes ? { nodes: patchedTopNodes } : {}),
          ...(previewBoardView.background !== undefined ? { background: previewBoardView.background } : {}),
          settings: previewBoardView.settings,
          cuboids: resolvedCuboids,
        },
        {
          dataSources: effectiveDataSources,
          resolvedTablesBySourceId,
          dataConditions,
          projectParams: effectiveProjectParams,
          linkageSelections,
          allLayers: resolvedCuboids,
          alarmEvents: previewAlarmBook.get(b.id) ?? recoverAlarmEvents(storedPreviewAlarms?.get(b.id), b.scene),
        },
        twinTweenSessionId,
        twinTweenTick,
      )
      const bSettings = previewBoardView.settings
      return {
        board: {
          ...b,
          settings: bSettings,
          scene: twinRes.scene,
        },
        boundRowsByNode: twinRes.boundRowsByNode,
        alarmEvents: twinRes.alarmEvents,
        activeTweens: twinRes.activeTweens,
      }
    }
    const nextEditableEntries = boards.map(resolveBoard)
    const nextEditable = nextEditableEntries.map((entry) => entry.board)
    const resolvedForeEntry = foreboard ? resolveBoard(foreboard) : null
    const resolvedBackEntry = backboard ? resolveBoard(backboard) : null
    const entries = [...nextEditableEntries, resolvedForeEntry, resolvedBackEntry]
    const updates = entries.flatMap(entry =>
      entry?.alarmEvents.length && entry.alarmEvents !== previewAlarmBook.get(entry.board.id)
        ? [[entry.board.id, entry.alarmEvents] as const] : [])
    const nextAlarmBook = updates.length ? new Map([...previewAlarmBook, ...updates]) : previewAlarmBook
    const nextForeboard = resolvedForeEntry?.board ?? null
    const nextBackboard = resolvedBackEntry?.board ?? null
    const activeResolvedEntry =
      nextEditableEntries.find((entry) => entry.board.id === currentPreviewEditableBoard.id) ??
      nextEditableEntries[0]
    const activeResolved = activeResolvedEntry?.board ?? null
    const mergedPreviewBoundRowsByNode = new Map<string, Row[]>()
    for (const [k, v] of resolvedBackEntry?.boundRowsByNode ?? []) {
      mergedPreviewBoundRowsByNode.set(k, v)
    }
    for (const [k, v] of activeResolvedEntry?.boundRowsByNode ?? []) {
      mergedPreviewBoundRowsByNode.set(k, v)
    }
    for (const [k, v] of resolvedForeEntry?.boundRowsByNode ?? []) {
      mergedPreviewBoundRowsByNode.set(k, v)
    }
    const lookupLayers: EditableLayer[] = [
      ...(activeResolved?.scene.cuboids ?? []),
      ...(nextForeboard?.scene.cuboids ?? []),
      ...(nextBackboard?.scene.cuboids ?? []),
    ]
    return {
      nextAlarmBook,
      resolvedPreviewBoards: toProjectBoards(nextEditable, nextForeboard, nextBackboard),
      resolvedPreviewForeboard: nextForeboard ? (toProjectBoards([nextForeboard])[0] ?? null) : null,
      resolvedPreviewBackboard: nextBackboard ? (toProjectBoards([nextBackboard])[0] ?? null) : null,
      previewLinkedByLayerMap: linkedMap,
      previewLookupLayers: lookupLayers,
      previewResolvedBoard: activeResolved,
      previewBoundRowsByNode: mergedPreviewBoundRowsByNode,
      hasActivePreviewTwinTweens: entries.some(entry => entry?.activeTweens),
    }
  }, [preview, previewAlarmBook, storedPreviewAlarms, previewBoards, serializedForeboard, serializedBackboard, resolvedSceneCuboids, boards, foreboard, backboard, currentPreviewEditableBoard.id, previewLayerPatches, previewLayerStateOverrides, effectiveDataSources, resolvedTablesBySourceId, dataConditions, effectiveProjectParams, linkageSelections, effectiveStateMode, conditionContext, defaultStateRows, allBoardStateOverrides, rowCarouselTick, twinTweenSessionId, twinTweenTick])

  // Reconcile only event transitions, before the user can acknowledge a new alarm.
  if (nextAlarmBook !== previewAlarmBook) setPreviewAlarmBook(nextAlarmBook)

  useEffect(() => {
    if (preview && !writeAlarmHistory(project.id, "preview", nextAlarmBook)) {
      const warning = window.requestAnimationFrame(() => showToast("本机存储不可用，报警记录仅保留在本次预览。"))
      return () => window.cancelAnimationFrame(warning)
    }
  }, [preview, project.id, nextAlarmBook, showToast])

  const readingClock = [scene, currentPreviewEditableBoard.scene, foreboard?.scene, backboard?.scene].some(needsReadingClock)
  useEffect(() => {
    if (!readingClock) return
    const timer = window.setInterval(() => setTwinTweenTick(tick => tick + 1), 1000)
    return () => window.clearInterval(timer)
  }, [readingClock])

  useEffect(() => {
    if (!hasActiveTwinTweens && !hasActivePreviewTwinTweens) return
    const rafId = window.requestAnimationFrame(() => {
      setTwinTweenTick((t) => t + 1)
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [hasActiveTwinTweens, hasActivePreviewTwinTweens, twinTweenTick])

  useEffect(() => {
    if (!preview) {
      lastChartElementKeyRef.current.clear()
      return
    }
    const hasCarousel =
      boardHasRowCarousel(currentPreviewEditableBoard.scene) ||
      boardHasRowCarousel(foreboard?.scene) ||
      boardHasRowCarousel(backboard?.scene)
    if (!hasCarousel) return
    const timer = window.setInterval(() => {
      setRowCarouselTick((t) => t + 1)
    }, 1200)
    return () => window.clearInterval(timer)
  }, [preview, currentPreviewEditableBoard.scene, foreboard?.scene, backboard?.scene])

  useEffect(() => {
    effectiveProjectParamsRef.current = effectiveProjectParams
    const dict: Record<string, string> = {}
    for (const p of effectiveProjectParams) {
      if (p.key) dict[p.key] = String(p.value ?? "")
    }
    engineHostRef.current?.setProjectParams(dict)
  }, [effectiveProjectParams, engineHost])

  useEffect(() => {
    if (!preview) return
    const timers: number[] = []
    const idxByLayer = new Map<string, number>()
    const previewScenes = [
      currentPreviewEditableBoard.scene.cuboids,
      ...(foreboard ? [foreboard.scene.cuboids] : []),
      ...(backboard ? [backboard.scene.cuboids] : []),
    ]
    for (const sceneCuboids of previewScenes) {
      for (const layer of sceneCuboids) {
        if (!layer.chart) continue
        const resolved = resolveLayerChartState(layer, {
          dataSources: effectiveDataSources,
          resolvedTablesBySourceId,
          dataConditions,
          projectParams: effectiveProjectParamsRef.current,
          allLayers: sceneCuboids,
        })
        const info = extractLinkageBroadcastInfo(layer, resolved.resolvedRows)
        if (!info) continue
        const timer = window.setInterval(() => {
          const prevIdx = idxByLayer.get(info.layerId) ?? -1
          const nextIdx = prevIdx + 1
          if (nextIdx >= info.categories.length && !info.loop) {
            window.clearInterval(timer)
            return
          }
          const catIdx = nextIdx % info.categories.length
          idxByLayer.set(info.layerId, catIdx)
          const categoryValue = info.categories[catIdx]!
          setLinkageSelections((prev) => {
            const withoutLayer = prev.filter((s) => s.sourceLayerId !== info.layerId)
            return [
              ...withoutLayer,
              {
                sourceLayerId: info.layerId,
                sourceMode: info.sourceMode,
                publicSourceId: info.publicSourceId,
                publicTableId: info.publicTableId,
                categoryField: info.categoryField,
                categoryValue,
                seriesIndex: 0,
                dataIndex: catIdx,
              },
            ]
          })
          if (info.selectionPass?.enabled && info.selectionPass.paramName) {
            const paramKey = info.selectionPass.paramName
            setPreviewParamOverrides((prev) => ({ ...prev, [paramKey]: categoryValue }))
          }
        }, info.intervalMs)
        timers.push(timer)
      }
    }
    return () => {
      for (const t of timers) window.clearInterval(t)
    }
  }, [preview, currentPreviewEditableBoard.scene.cuboids, foreboard, backboard, effectiveDataSources, resolvedTablesBySourceId, dataConditions])

  const updateLayerRef = useRef(updateLayer)
  const previewLookupLayersRef = useRef(previewLookupLayers)
  const previewLayerPatchesRef = useRef(previewLayerPatches)
  const previewLookupNodesRef = useRef<TwinSceneNode[]>(
    previewResolvedBoard?.scene.nodes ?? scene.nodes ?? [],
  )
  useLayoutEffect(() => {
    updateLayerRef.current = updateLayer
    previewLookupLayersRef.current = previewLookupLayers
    previewLayerPatchesRef.current = previewLayerPatches
    previewLookupNodesRef.current = previewResolvedBoard?.scene.nodes ?? scene.nodes ?? []
  })

  const makeChartInteractionCallbacks = useCallback(() => ({
    switchState: (stateId: string, targetLayerId?: string) => {
      applyChartSwitchStateCallback(stateId, targetLayerId, {
        preview,
        previewLookupLayers: previewLookupLayersRef.current,
        setPreviewLayerStateOverride: (id, nextState) =>
          setPreviewLayerStateOverrides((prev) => ({
            ...prev,
            [id]: nextState,
          })),
        clearPreviewLayerStateOverrides: () => setPreviewLayerStateOverrides({}),
        setStateMode,
      })
    },
    getLayer: (targetId: string) => {
      const direct = previewLookupLayersRef.current.find((l) => l.id === targetId)
      if (direct) return direct
      const hit = findInteractionNode(previewLookupLayersRef.current, targetId, previewLookupNodesRef.current)
      if (!hit) return undefined
      const hidden = previewLayerPatchesRef.current[hit.target]?.hidden ?? (hit.node.visible === false)
      return { id: targetId, hidden } as EditableLayer
    },
    updateLayer: (targetId: string, patch: Partial<Omit<EditableLayer, "id">>) => {
      if (preview) {
        const layers = previewLookupLayersRef.current
        const key = patch.hidden === undefined || layers.some(layer => layer.id === targetId)
          ? targetId : findInteractionNode(layers, targetId, previewLookupNodesRef.current)?.target
        if (!key) return
        setPreviewLayerPatches((prev) => {
          const existing = prev[key] ?? {}
          return {
            ...prev,
            [key]: {
              ...existing,
              ...patch,
              ...(patch.widgetConfig || existing.widgetConfig
                ? { widgetConfig: { ...existing.widgetConfig, ...patch.widgetConfig } }
                : {}),
              ...(patch.kit || existing.kit
                ? { kit: { ...existing.kit, ...patch.kit } as EditableLayer["kit"] }
                : {}),
              ...(patch.control || existing.control
                ? { control: { ...existing.control, ...patch.control } as EditableLayer["control"] }
                : {}),
            },
          }
        })
        return
      }
      updateLayerRef.current(targetId, patch, "交互动作更新组件")
    },
    navigateBoard: (boardId: string) => {
      const target =
        boards.find((b) => b.id === boardId) ?? boards.find((b) => b.name === boardId)
      if (!target) return
      if (preview) {
        setPreviewActiveBoardId(target.id)
      } else {
        setActiveId(target.id)
      }
    },
    refreshData: () => window.dispatchEvent(new CustomEvent("dt:refresh-data")),
    updateParam: (key: string, value: string) => {
      if (preview) {
        setPreviewParamOverrides((prev) => ({ ...prev, [key]: value }))
        return
      }
      setProjectSettings((prev) => {
        const params = [...(prev.params ?? [])]
        const idx = params.findIndex((p) => p.key === key)
        if (idx >= 0) params[idx] = { ...params[idx]!, value }
        else params.push({ key, value, type: "string" })
        return { ...prev, params }
      })
    },
    payloadWrite: (sourceId: string, payload: unknown) => {
      if (!sourceId) return
      if (preview) {
        setPreviewPayloadOverrides((prev) => ({ ...prev, [sourceId]: payload }))
        return
      }
      setDataSources((prev) =>
        prev.map((ds) =>
          ds.id === sourceId || ds.name === sourceId
            ? {
                ...ds,
                sampleJson: JSON.stringify(payload),
                config: { ...ds.config, cachedData: payload },
              }
            : ds,
        ),
      )
      setLiveSourceCache((prev) => {
        if (!Object.hasOwn(prev, sourceId)) return prev
        const next = { ...prev }
        delete next[sourceId]
        return next
      })
    },
    clearPayload: (sourceId: string) => {
      if (!sourceId) return
      if (preview) {
        setPreviewPayloadOverrides((prev) => ({ ...prev, [sourceId]: [] }))
        return
      }
      setDataSources((prev) =>
        prev.map((ds) =>
          ds.id === sourceId || ds.name === sourceId
            ? { ...ds, sampleJson: "[]", config: { ...ds.config, cachedData: [] } }
            : ds,
        ),
      )
      setLiveSourceCache((prev) => {
        if (!Object.hasOwn(prev, sourceId)) return prev
        const next = { ...prev }
        delete next[sourceId]
        return next
      })
    },
    triggerTwin3dFx: (
      action: Twin3dFxAction,
      rule: { target?: string; actionPayload?: string },
    ) => {
      if (preview) {
        window.dispatchEvent(
          new CustomEvent("dt:twin-3d-fx", {
            detail: {
              action,
              nodeId: rule.target ?? "",
              payload: rule.actionPayload,
            },
          }),
        )
        return
      }
      replaceSceneRef.current((current) => {
        const res = applyTwin3dFxActionToBoardScene(current, action, {
          target: rule.target ?? "",
          ...(rule.actionPayload !== undefined ? { actionPayload: rule.actionPayload } : {}),
        })
        return res.changed ? res.scene : current
      }, `执行三维动作 ${action}`)
    },
    runScript: (code: string, event: ChartElementEventPayload, rule: InteractionRule) => {
      editLuaBridgeRef.current?.runInlineScript(code, {
        targetId: event.layerId,
        event,
        rule,
      })
    },
  }), [
    boards,
    preview,
    setPreviewLayerStateOverrides,
    setStateMode,
    setPreviewLayerPatches,
    setPreviewActiveBoardId,
    setActiveId,
    setPreviewParamOverrides,
    setProjectSettings,
    setPreviewPayloadOverrides,
    setDataSources,
    setLiveSourceCache,
  ])

  const shouldDeferRuleToHost = useCallback((rule: InteractionRule, _eventLayerId: string) => {
    if (!preview) return false
    return (
      rule.action === VIEW_ACTION ||
      rule.action === "show-layer" ||
      rule.action === "hide-layer" ||
      rule.action === "toggle-layer" ||
      rule.action === "componentCustom" ||
      rule.action.endsWith("Media")
    )
  }, [preview])

  const handleChartElementClick = useCallback(
    (event: { layerId: string; seriesIndex: number; dataIndex: number; category: string; numericValue?: number }) => {
      const layer = previewLookupLayersRef.current.find((item) => item.id === event.layerId)
      if (!layer) return
      const chartData = (layer.chart?.data ?? {}) as Record<string, unknown>

      // 1. 数据联动
      const linkageCfg = chartData.linkage as { broadcastEnabled?: boolean } | undefined
      if (linkageCfg?.broadcastEnabled) {
        const sourceMode = chartData.sourceMode === "public" || chartData.dataSourceMode === "public" ? "public" : "local"
        const publicSourceId = typeof chartData.publicSourceId === "string" ? chartData.publicSourceId : undefined
        const publicTableId = typeof chartData.publicTableId === "string" ? chartData.publicTableId : undefined
        const fieldBindings = (chartData.fieldBindings ?? {}) as Record<string, Array<{ field?: string }>>
        const chartFieldsObj = (chartData.chartFields ?? chartData.tBarFields ?? {}) as Record<string, unknown>
        const chartInputCols = ((chartData.chartInput as Record<string, unknown> | undefined)?.columns ?? {}) as Record<string, unknown>
        const colNames = (chartData.chartColumnNames ?? {}) as Record<string, unknown>
        const rowsArr = Array.isArray(chartData.rows) ? chartData.rows : []
        const firstRow = rowsArr[0] && typeof rowsArr[0] === "object" ? (rowsArr[0] as Record<string, unknown>) : undefined
        const categoryField =
          (typeof fieldBindings.name?.[0]?.field === "string" && fieldBindings.name[0].field) ||
          (typeof chartFieldsObj.category === "string" && chartFieldsObj.category) ||
          (typeof chartInputCols.name === "string" && chartInputCols.name) ||
          (firstRow && Object.hasOwn(firstRow, "name") ? "name" : undefined) ||
          (typeof colNames.name === "string" ? colNames.name : "name")
        setLinkageSelections((prev) => {
          const exists = prev.find((s) => s.sourceLayerId === layer.id && s.categoryValue === event.category)
          const withoutLayer = prev.filter((s) => s.sourceLayerId !== layer.id)
          if (exists) return withoutLayer
          return [
            ...withoutLayer,
            {
              sourceLayerId: layer.id,
              sourceMode,
              publicSourceId,
              publicTableId,
              categoryField,
              categoryValue: event.category,
              seriesIndex: event.seriesIndex,
              dataIndex: event.dataIndex,
            },
          ]
        })
      }

      // 2. 选中传递 -> 写入项目参数（预览内写入临时覆盖，不脏化项目）
      const selPass = chartData.selectionPass as { enabled?: boolean; paramName?: string; field?: string } | undefined
      if (selPass?.enabled && selPass.paramName) {
        const paramKey = selPass.paramName
        if (preview) {
          setPreviewParamOverrides((prev) => ({ ...prev, [paramKey]: event.category }))
        } else {
          setProjectSettings((prev) => {
            const params = [...(prev.params ?? [])]
            const existingIdx = params.findIndex((p) => p.key === paramKey)
            if (existingIdx >= 0) {
              params[existingIdx] = { ...params[existingIdx]!, value: event.category }
            } else {
              params.push({ key: paramKey, value: event.category, type: "string" })
            }
            return { ...prev, params }
          })
        }
      }

      // 3. 点击元素 / 点击组件 交互规则（支持 allItems、cancelTrigger、order 及全量 20 种动作）
      const clickKey = `${event.seriesIndex}:${event.dataIndex}:${event.category}`
      const prevKey = lastChartElementKeyRef.current.get(event.layerId)
      const cancelled = prevKey === clickKey
      if (cancelled) {
        lastChartElementKeyRef.current.delete(event.layerId)
      } else {
        lastChartElementKeyRef.current.set(event.layerId, clickKey)
      }

      const alreadyRanLayerClick = recentChartLayerClickRef.current.has(event.layerId)
      const matched = matchChartElementRules(layer.interactions, event.category, cancelled).filter(
        (rule) =>
          !shouldDeferRuleToHost(rule, event.layerId) &&
          !(alreadyRanLayerClick && rule.trigger === "click" && rule.chartClickObject !== "element"),
      )
      const callbacks = makeChartInteractionCallbacksRef.current?.()
      if (!callbacks) return
      void executeInteractionRulesWithOrder(matched, (rule) => {
        executeChartInteractionAction(rule, event, callbacks, { cancelled })
      })
    },
    [
      preview,
      shouldDeferRuleToHost,
      setLinkageSelections,
      setPreviewParamOverrides,
      setProjectSettings,
    ],
  )

  const handleChartElementCancel = useCallback(
    (event: {
      layerId: string
      seriesIndex: number
      dataIndex: number
      category: string
      categories?: string[]
    }) => {
      lastChartElementKeyRef.current.delete(event.layerId)
      const layer = previewLookupLayersRef.current.find((item) => item.id === event.layerId)
      if (!layer) return
      const matched = matchChartElementRules(
        layer.interactions,
        event.categories ?? event.category,
        true,
      ).filter((rule) => !shouldDeferRuleToHost(rule, event.layerId))
      const callbacks = makeChartInteractionCallbacksRef.current?.()
      if (!callbacks) return
      void executeInteractionRulesWithOrder(matched, (rule) => {
        executeChartInteractionAction(rule, event, callbacks, { cancelled: true })
      })
    },
    [shouldDeferRuleToHost],
  )

  const handleChartLayerClick = useCallback(
    (event: { layerId: string; value?: string }) => {
      if (!preview) return
      const layer = previewLookupLayersRef.current.find((item) => item.id === event.layerId)
      if (!layer) return
      const now = Date.now()
      const owner = [currentPreviewEditableBoard, foreboard, backboard].find(board =>
        board?.scene.cuboids.some(l => l.id === event.layerId))
      if (owner) setPreviewAlarmBook(current => acknowledgeAlarms(current, event.layerId, now, owner.id))
      if (!layer.chart) return
      recentChartLayerClickRef.current.add(event.layerId)
      queueMicrotask(() => {
        recentChartLayerClickRef.current.delete(event.layerId)
      })
      const callbacks = makeChartInteractionCallbacksRef.current?.()
      if (!callbacks) return
      const matched = matchChartComponentClickRules(layer, callbacks.getLayer)
      if (matched.length === 0) return
      const payload = {
        layerId: event.layerId,
        seriesIndex: 0,
        dataIndex: 0,
        category: event.value || event.layerId,
      }
      void executeInteractionRulesWithOrder(matched, (rule) => {
        executeChartInteractionAction(rule, payload, callbacks)
      })
    },
    [preview, currentPreviewEditableBoard, foreboard, backboard],
  )

  const deleteConfirmTargetNames = (deleteConfirmIds ?? []).map((id) => {
    const found = scene.cuboids.find((l) => l.id === id)
    return found?.name?.trim() || id
  })

  const baseViewportTarget = resolveEditorViewportTarget({
    preview,
    isTwinEditMode,
    editingBoard,
    editingTwinLayer,
    resolvedScene,
    boundRowsByNode,
    previewActiveBoard: previewResolvedBoard,
    previewBoundRowsByNode,
  })
  const viewportTarget = useMemo(() => {
    if (preview || editEchartsOverlayLayerIds.size === 0 || !baseViewportTarget.scene.cuboids) {
      return baseViewportTarget
    }
    return {
      ...baseViewportTarget,
      scene: {
        ...baseViewportTarget.scene,
        cuboids: baseViewportTarget.scene.cuboids.map((layer) => {
          if (!editEchartsOverlayLayerIds.has(layer.id) || !layer.chart) return layer
          const prevChart =
            (layer.chart.data.chart as Record<string, unknown> | undefined) ?? {}
          if (prevChart.__echartsOverlayActive === true) return layer
          return {
            ...layer,
            chart: {
              ...layer.chart,
              data: {
                ...layer.chart.data,
                chart: { ...prevChart, __echartsOverlayActive: true },
              },
            },
          }
        }),
      },
    }
  }, [baseViewportTarget, editEchartsOverlayLayerIds, preview])

  const editLuaBundle = preview
    ? { sources: [], scriptMeta: {} as Record<string, LuaExtensionScriptMeta> }
    : collectLua54ExtensionScriptsFromScene(resolvedScene, { extensionsOnly: true })
  const editLuaSourcesKey = useMemo(() => {
    if (editLuaBundle.sources.length === 0) return ""
    return JSON.stringify(
      editLuaBundle.sources.map((s) => ({
        id: s.id,
        name: s.name,
        targetNodeId: s.targetNodeId ?? "",
        code: s.code,
      })),
    )
  }, [editLuaBundle.sources])
  const [editLuaLoadState, setEditLuaLoadState] = useState<{ key: string; nonce: number }>(() => ({
    key: editLuaSourcesKey,
    nonce: 0,
  }))
  useEffect(() => {
    const forced = pendingImmediateReloadRef.current
    if (!forced && editLuaSourcesKey === editLuaLoadState.key) return
    const delayMs = forced || !editLuaSourcesKey || !editLuaLoadState.key ? 0 : 360
    const timer = window.setTimeout(() => {
      const shouldForce = pendingImmediateReloadRef.current
      pendingImmediateReloadRef.current = false
      setEditLuaLoadState((prev) => ({
        key: editLuaSourcesKey,
        nonce: shouldForce ? prev.nonce + 1 : prev.nonce,
      }))
    }, delayMs)
    return () => {
      window.clearTimeout(timer)
    }
  }, [editLuaLoadState.key, editLuaReloadRequestTick, editLuaSourcesKey])
  useEffect(() => {
    const onReload = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          announce?: boolean
          scriptName?: string
          scriptEnabled?: boolean
        }>
      ).detail
      pendingImmediateReloadRef.current = true
      setEditLuaReloadRequestTick((n) => n + 1)
      if (detail?.announce) {
        if (detail.scriptEnabled === false) {
          appendLog(
            "dev",
            "warn",
            detail.scriptName
              ? `脚本「${detail.scriptName}」当前已禁用，已保存配置但未执行（开启「是否启用」后运行）`
              : "当前脚本处于禁用状态，已保存配置但未执行（开启「是否启用」后运行）",
          )
        } else {
          appendLog(
            "dev",
            "info",
            detail.scriptName
              ? `已重载并运行脚本「${detail.scriptName}」`
              : "已重载并运行当前看板 Lua 5.4 二开脚本",
          )
        }
      }
    }
    window.addEventListener("dt:lua-ext-reload", onReload)
    return () => {
      window.removeEventListener("dt:lua-ext-reload", onReload)
    }
  }, [appendLog])
  const boundRowsByNodeRef = useRef(boundRowsByNode)
  const editingBoardRef = useRef(editingBoard)
  const projectNameRef = useRef(name)
  const projectParamsRef = useRef(effectiveProjectParams)
  useLayoutEffect(() => {
    editLuaBundleRef.current = editLuaBundle
    resolvedSceneRef.current = resolvedScene
    boundRowsByNodeRef.current = boundRowsByNode
    editingBoardRef.current = editingBoard
    projectNameRef.current = name
    projectParamsRef.current = effectiveProjectParams
    makeChartInteractionCallbacksRef.current = makeChartInteractionCallbacks
  })

  // Listen for interaction noop payload logs and write full JSON to 系统信息输出
  useEffect(() => {
    if (typeof window === "undefined") return
    const onNoopPayload = (ev: Event) => {
      const detail = (ev as CustomEvent<{ payloadJson?: string; event?: unknown }>).detail
      const jsonStr =
        typeof detail?.payloadJson === "string"
          ? detail.payloadJson
          : JSON.stringify(detail?.event ?? detail ?? {})
      appendLog("system", "info", `[交互Payload] ${jsonStr}`)
    }
    window.addEventListener("dt:noop-payload", onNoopPayload)
    return () => window.removeEventListener("dt:noop-payload", onNoopPayload)
  }, [appendLog])

  const applyExtensionLinkageSelection = useCallback(
    (
      targetLayerId: string | undefined,
      conditions: readonly LinkageConditionItem[],
      sourceLayerId: string,
    ) => {
      if (conditions.length === 0) return
      const effSourceId = sourceLayerId || targetLayerId || "__script__"
      const layersList = previewLookupLayersRef.current ?? resolvedSceneRef.current.cuboids ?? []
      const srcLayer = layersList.find((l) => l.id === effSourceId)
      const srcData = ((srcLayer?.chart?.data ?? {}) as Record<string, unknown>)
      const sourceMode: "local" | "public" =
        srcData.sourceMode === "public" || srcData.dataSourceMode === "public" ? "public" : "local"
      const rowObj: Record<string, unknown> = {}
      for (const cond of conditions) {
        rowObj[cond.name] = cond.value
      }
      setLinkageSelections((prev) => [
        ...prev.filter((s) => s.sourceLayerId !== effSourceId),
        ...conditions.map((cond) => ({
          sourceLayerId: effSourceId,
          sourceMode,
          ...(typeof srcData.publicSourceId === "string"
            ? { publicSourceId: srcData.publicSourceId }
            : {}),
          ...(typeof srcData.publicTableId === "string"
            ? { publicTableId: srcData.publicTableId }
            : {}),
          categoryField: cond.name,
          categoryValue: String(cond.value ?? ""),
          row: rowObj,
        })),
      ])
    },
    [setLinkageSelections],
  )

  const withdrawExtensionLinkageSelection = useCallback(
    (targetLayerId: string | undefined, sourceLayerId: string, names?: readonly string[]) => {
      const effSourceId = sourceLayerId || targetLayerId || "__script__"
      setLinkageSelections((prev) => {
        if (names && names.length > 0) {
          const dropSet = new Set(names)
          return prev.filter(
            (s) =>
              !(s.sourceLayerId === effSourceId && s.categoryField && dropSet.has(s.categoryField)),
          )
        }
        return prev.filter((s) => s.sourceLayerId !== effSourceId)
      })
    },
    [setLinkageSelections],
  )

  const buildEditLuaHostAdapter = useCallback(
    (getBridge: () => LuaExtensionBridge | null) => ({
      getProjectSnapshot: () => ({
        id: editingBoardRef.current.id,
        name: projectNameRef.current || "山海鲸可视化项目",
        title: projectNameRef.current || "山海鲸可视化项目",
        currentBoardId: editingBoardRef.current.id,
        currentBoardName: editingBoardRef.current.name,
        variables: Object.fromEntries(
          (projectParamsRef.current ?? []).map((p) => [p.key, p.value]),
        ),
      }),
      getSceneNodesSnapshot: () =>
        buildLuaSceneNodesSnapshot(resolvedSceneRef.current.cuboids ?? [], {
          boundRowsByNode: boundRowsByNodeRef.current,
          nodes3d: resolvedSceneRef.current.nodes,
        }),
      readLayerOption: (targetId: string, path: string[]) => {
        const layer = resolvedSceneRef.current.cuboids.find((l) => l.id === targetId)
        return readExtendedLayerOption(layer, path)
      },
      writeLayerOption: (targetId: string, path: string[], value: unknown) => {
        const layer = resolvedSceneRef.current.cuboids.find((l) => l.id === targetId)
        if (!layer) return
        const prevVal = readExtendedLayerOption(layer, path)
        const patch = buildExtendedLayerOptionPatch(layer, path, value)
        if (!patch) return
        makeChartInteractionCallbacksRef.current?.().updateLayer(targetId, patch)
        getBridge()?.notifyOptionChanged(targetId, path, value, prevVal)
      },
      map2dDrillTo: (targetId: string, adcode: string, name?: string) => {
        const cb = makeChartInteractionCallbacksRef.current?.()
        if (!cb) return
        const target = cb.getLayer(targetId)
        if (target) {
          const cfg = readWhaleMap2dConfig(target)
          cb.updateLayer(targetId, {
            widgetConfig: writeWhaleMap2dConfigPatch(target.widgetConfig, {
              ...cfg,
              activeAdcode: adcode,
              activeAdcodeName: name?.trim() || undefined,
            }),
          })
        }
        engineHostRef.current?.map2dDrillTo(targetId, adcode, name ?? "")
      },
      map2dDrillUp: (targetId: string) => {
        engineHostRef.current?.map2dDrillBack(targetId)
      },
      map2dFlyTo: (targetId: string, lon: number, lat: number, zoom: number, durationMs: number) => {
        engineHostRef.current?.map2dFlyTo(targetId, lon, lat, zoom, durationMs)
      },
      setVariable: (varName: string, val: unknown) => {
        makeChartInteractionCallbacksRef.current?.().updateParam(varName, String(val ?? ""))
      },
      applyLinkage: (targetId: string, conditions: LinkageConditionItem[]) => {
        applyExtensionLinkageSelection(
          targetId,
          conditions,
          targetId === "__project__" ? "__script__" : targetId,
        )
      },
      withdrawLinkage: (targetId: string, names?: string[]) => {
        withdrawExtensionLinkageSelection(
          targetId,
          targetId === "__project__" ? "__script__" : targetId,
          names,
        )
      },
      applySelection: (targetId: string, selection: unknown) => {
        const layers = resolvedSceneRef.current.cuboids ?? []
        const layer = layers.find((l) => l.id === targetId)
        if (!layer) return
        const selectionRecord =
          selection && typeof selection === "object"
            ? (selection as Record<string, unknown>)
            : { value: selection }
        const cb = makeChartInteractionCallbacksRef.current?.()
        if (!cb) return
        cb.updateLayer(targetId, {
          widgetConfig: {
            ...layer.widgetConfig,
            activeSelectionTransfer: selectionRecord,
          } as EditableLayer["widgetConfig"],
        })
        const propagated = propagateSelectionTransfer({
          sourceLayer: layer,
          selection: selectionRecord,
          allLayers: layers,
          dataSources: effectiveDataSources,
          resolvedTablesBySourceId,
          forceAllowOutgoing: true,
        })
        for (const [recvId, transfer] of propagated.selectionTransferByLayerId) {
          const recv = layers.find((l) => l.id === recvId)
          if (!recv) continue
          const tabIdx = propagated.tabIndexByLayerId.get(recvId)
          const rowIdx = propagated.activeRowIndexByLayerId.get(recvId)
          const keyVal = propagated.activeKeyByLayerId.get(recvId)
          const mapFocus = propagated.mapFocusQueryByLayerId.get(recvId)
          cb.updateLayer(
            recvId,
            buildSelectionTransferLayerPatch(recv, {
              transfer,
              tabIdx,
              rowIdx,
              keyVal,
              mapFocus,
            }),
          )
        }
      },
      withdrawSelection: (targetId: string) => {
        const layers = resolvedSceneRef.current.cuboids ?? []
        const layer = layers.find((l) => l.id === targetId)
        if (!layer) return
        const cb = makeChartInteractionCallbacksRef.current?.()
        if (!cb) return
        cb.updateLayer(targetId, {
          widgetConfig: {
            ...layer.widgetConfig,
            activeSelectionTransfer: undefined,
          } as EditableLayer["widgetConfig"],
        })
        const propagated = propagateSelectionTransfer({
          sourceLayer: layer,
          selection: null,
          allLayers: layers,
          forceAllowOutgoing: true,
        })
        for (const recvId of propagated.selectionTransferByLayerId.keys()) {
          const recv = layers.find((l) => l.id === recvId)
          if (!recv) continue
          cb.updateLayer(
            recvId,
            buildSelectionWithdrawLayerPatch(recv, {
              tabCleared: propagated.tabIndexByLayerId.get(recvId) === null,
              rowCleared: propagated.activeRowIndexByLayerId.get(recvId) === null,
              keyCleared: propagated.activeKeyByLayerId.get(recvId) === null,
            }),
          )
        }
      },
      emitElementEvent: (targetId: string, eventName: string, payload: unknown) => {
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("dt:dev-event", {
              detail: { eventName, payload, layerId: targetId || "__board__" },
            }),
          )
        }
      },
      readData: (
        targetId: string,
        path: string[],
        opts?: { dataFormat?: string; callbackOnDataChanged?: boolean },
      ) => {
        const layer = resolvedSceneRef.current.cuboids.find((l) => l.id === targetId)
        return resolveExtensionDataForLayer(layer, path, opts, boundRowsByNodeRef.current)
      },
      readFieldData: (
        targetId: string,
        fields: Parameters<typeof resolveExtensionFieldDataForLayer>[1],
        _propNames: string[],
        opts?: { dataFormat?: string; callbackOnDataChanged?: boolean },
      ) => {
        const layer = resolvedSceneRef.current.cuboids.find((l) => l.id === targetId)
        return resolveExtensionFieldDataForLayer(layer, fields, opts, boundRowsByNodeRef.current)
      },
      readFile: (file: unknown, filePath: string, format: "text" | "json" | "dataUrl") =>
        readExtensionFileContent(file, filePath, format),
      callLayerEcharts: (targetId: string, method: string, args: unknown[], scriptId?: string) => {
        if (method === "setOption") {
          if (scriptId) {
            let owned = editEchartsByScriptRef.current.get(scriptId)
            if (!owned) {
              owned = new Set<string>()
              editEchartsByScriptRef.current.set(scriptId, owned)
            }
            owned.add(targetId)
            disposedEchartsScriptsRef.current.delete(scriptId)
          }
          setEditEchartsOverlayLayerIds((prev) => {
            if (prev.has(targetId)) return prev
            const next = new Set(prev)
            next.add(targetId)
            return next
          })
        }
        engineHostRef.current?.callLayerEcharts(targetId, method, args)
      },
      getIframeElement: (targetId: string) => engineHostRef.current?.getIframeElement(targetId) ?? null,
      cloneElement: (targetId: string, newName?: string) => {
        const layer = resolvedSceneRef.current.cuboids.find((l) => l.id === targetId)
        if (!layer) return null
        const cloned = buildClonedLayerEntry(layer, newName)
        return {
          id: cloned.id,
          key: cloned.id,
          name: cloned.name || cloned.id,
          type: cloned.kit?.widgetType ?? cloned.chart?.kind ?? cloned.control?.kind ?? "layer",
          visible: !cloned.hidden,
          options: {},
        }
      },
      removeElement: (targetId: string) => {
        const layer = resolvedSceneRef.current.cuboids.find((l) => l.id === targetId)
        if (!layer) return false
        makeChartInteractionCallbacksRef.current?.().updateLayer(targetId, { hidden: true })
        return true
      },
      switchBoard: (boardTarget: string) => {
        makeChartInteractionCallbacksRef.current?.().navigateBoard?.(boardTarget)
      },
      switchState: (stateId: string, targetId?: string) =>
        makeChartInteractionCallbacksRef.current?.().switchState(stateId || "default", targetId),
      proxyFetch: async (req: {
        url: string
        method?: string
        headers?: Record<string, string>
        body?: string
        timeoutMs?: number
      }) => {
        const method = (["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(
          (req.method ?? "GET").toUpperCase(),
        )
          ? (req.method ?? "GET").toUpperCase()
          : "GET") as "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
        const resp = await dataProxyApi.execute({
          url: req.url,
          method,
          headers: req.headers,
          body: req.body,
          timeoutMs: req.timeoutMs,
        })
        const bodyText =
          typeof resp.bodyText === "string"
            ? resp.bodyText
            : resp.bodyJson !== undefined
              ? JSON.stringify(resp.bodyJson)
              : ""
        return {
          ok: resp.status >= 200 && resp.status < 300,
          status: resp.status,
          headers: resp.headers ?? {},
          bodyText,
        }
      },
    }),
    [
      applyExtensionLinkageSelection,
      effectiveDataSources,
      resolvedTablesBySourceId,
      withdrawExtensionLinkageSelection,
      setEditEchartsOverlayLayerIds,
    ],
  )

  const ensureEditLuaReplBridge = useCallback((): LuaExtensionBridge | null => {
    if (editLuaReplBridgeRef.current) return editLuaReplBridgeRef.current
    if (typeof Worker === "undefined") return null
    let replBridge: LuaExtensionBridge | null = null
    const replWorker = new LuaScriptWorkerHost({
      fixedHz: 2,
      getNodeSnapshots: () => collectLuaNodeSnapshotsFromScene(resolvedSceneRef.current),
      getCanvasHost: () => engineHostRef.current,
      onExtensionRpc: (rpc) => {
        replBridge?.handleRpc(rpc)
      },
      onLog: (log) => {
        const level: DebugLogEntry["level"] =
          log.level === "error" ? "error" : log.level === "warn" ? "warn" : "info"
        appendLog("dev", level, `[REPL] ${log.message}`)
      },
      onError: (err) => {
        appendLog("dev", "error", `[REPL] (${err.errorKind}) ${err.message}`)
      },
    })
    replBridge = new LuaExtensionBridge(
      wrapLuaWorkerHostDispatch(replWorker),
      buildEditLuaHostAdapter(() => replBridge),
    )
    editLuaReplWorkerRef.current = replWorker
    editLuaReplBridgeRef.current = replBridge
    return replBridge
  }, [appendLog, buildEditLuaHostAdapter])

  useEffect(() => {
    return () => {
      editLuaReplBridgeRef.current?.dispose()
      editLuaReplBridgeRef.current = null
      editLuaReplWorkerRef.current?.dispose()
      editLuaReplWorkerRef.current = null
    }
  }, [])

  // 编辑态 Lua 5.4 Extension 运行时（仅执行 isExtension === true 脚本，日志仅输出到“调试窗 -> 二次开发输出”）。
  useEffect(() => {
    const echartsByScript = editEchartsByScriptRef.current
    const disposedEchartsScripts = disposedEchartsScriptsRef.current
    engineHostRef.current?.clearLayerEcharts()
    echartsByScript.clear()
    disposedEchartsScripts.clear()
    const clearOverlayTimer = window.setTimeout(() => {
      setEditEchartsOverlayLayerIds((prev) => (prev.size === 0 ? prev : new Set()))
    }, 0)
    editLuaBoundSigsRef.current.clear()
    editLuaDataSigsRef.current.clear()
    if (
      preview ||
      !editLuaLoadState.key ||
      !engineHost ||
      !engineReady ||
      typeof Worker === "undefined"
    ) {
      editLuaBridgeRef.current?.notifyLifecyclePhase("destroy")
      editLuaBridgeRef.current?.dispose()
      editLuaBridgeRef.current = null
      editLuaWorkerRef.current?.dispose()
      editLuaWorkerRef.current = null
      return () => {
        window.clearTimeout(clearOverlayTimer)
      }
    }

    const { sources, scriptMeta } = editLuaBundleRef.current
    let bridge: LuaExtensionBridge | null = null
    const workerHost = new LuaScriptWorkerHost({
      fixedHz: 5,
      getNodeSnapshots: () => collectLuaNodeSnapshotsFromScene(resolvedSceneRef.current),
      getCanvasHost: () => engineHostRef.current,
      onExtensionRpc: (rpc) => {
        bridge?.handleRpc(rpc)
      },
      onLog: (log) => {
        const level: DebugLogEntry["level"] =
          log.level === "error" ? "error" : log.level === "warn" ? "warn" : "info"
        const displayName = log.scriptId.startsWith("__inline_action:")
          ? "REPL"
          : scriptMeta[log.scriptId]?.name || log.scriptId
        appendLog("dev", level, `[${displayName}] ${log.message}`)
      },
      onError: (err) => {
        const displayName = err.scriptId.startsWith("__inline_action:")
          ? "REPL"
          : scriptMeta[err.scriptId]?.name || err.scriptId
        appendLog("dev", "error", `[${displayName}] (${err.errorKind}) ${err.message}`)
      },
    })

    bridge = new LuaExtensionBridge(
      wrapLuaWorkerHostDispatch(workerHost),
      buildEditLuaHostAdapter(() => bridge),
    )

    const luaSources = sources.filter((s) => detectScriptLanguage(s.code) !== "js")
    const jsSources = sources.filter((s) => detectScriptLanguage(s.code) === "js")
    const editJsHost =
      jsSources.length > 0
        ? new JsExtensionHost({
            adapter: {
              getElement: () => null,
              project: null,
              applyLinkageSelection: (targetId, conditions, srcId) =>
                applyExtensionLinkageSelection(targetId, conditions, srcId),
              withdrawLinkageSelection: (targetId, srcId, names) =>
                withdrawExtensionLinkageSelection(targetId, srcId, names),
              setProjectParam: (key, value) => {
                setProjectSettings((prev) => ({
                  ...prev,
                  params: [
                    ...(prev.params ?? []).filter((p) => p.key !== key),
                    { key, value },
                  ],
                }))
              },
              getProjectParam: (key) =>
                projectParamsRef.current.find((p) => p.key === key)?.value,
            },
            onLog: (log) => appendLog("dev", log.level, `[JS:${log.scriptId}] ${log.message}`),
            onError: (err) => appendLog("dev", "error", `[JS:${err.scriptId}] ${err.message}`),
          })
        : null
    if (editJsHost) {
      for (const jsSrc of jsSources) {
        editJsHost.loadScript(jsSrc.id, jsSrc.code, jsSrc.targetNodeId)
      }
    }
    editLuaBridgeRef.current = bridge
    workerHost.loadScripts(luaSources)
    const extIds = Object.values(scriptMeta)
      .filter((m) => m.isExtension)
      .map((m) => m.scriptId)
    bridge.syncAll(scriptMeta)
    if (extIds.length > 0) {
      bridge.startLifecycle(extIds)
    }
    const latestRows = boundRowsByNodeRef.current
    if (latestRows.size > 0) {
      const initSamples = collectChangedBoundRowsLuaTelemetry(latestRows, editLuaBoundSigsRef.current)
      for (const s of initSamples) {
        workerHost.pushTelemetry(s)
      }
    }
    workerHost.start()
    editLuaWorkerRef.current = workerHost

    const onExtPropChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ scriptId?: string; name?: string; value?: unknown }>).detail
      if (detail?.scriptId && detail.name) {
        bridge?.notifyPropertyChanged(detail.scriptId, detail.name, detail.value)
      }
    }
    const onExtEnabledChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ scriptId?: string; enabled?: boolean }>).detail
      if (!detail?.scriptId || typeof detail.enabled !== "boolean") return
      if (!detail.enabled) {
        const ownedLayers = editEchartsByScriptRef.current.get(detail.scriptId)
        if (ownedLayers && ownedLayers.size > 0) {
          const layersToDispose: string[] = []
          for (const lid of ownedLayers) {
            const stillOwnedByOther = Array.from(editEchartsByScriptRef.current.entries()).some(
              ([otherSid, otherSet]) =>
                otherSid !== detail.scriptId &&
                otherSet.has(lid) &&
                editLuaBundleRef.current.scriptMeta[otherSid]?.enabled !== false,
            )
            if (!stillOwnedByOther) {
              layersToDispose.push(lid)
            }
          }
          if (layersToDispose.length > 0) {
            disposedEchartsScriptsRef.current.add(detail.scriptId)
            for (const lid of layersToDispose) {
              engineHostRef.current?.disposeLayerEcharts(lid)
            }
            setEditEchartsOverlayLayerIds((prev) => {
              let changed = false
              const next = new Set(prev)
              for (const lid of layersToDispose) {
                if (next.delete(lid)) changed = true
              }
              return changed ? next : prev
            })
          }
        }
        bridge?.notifyEnabledChanged(detail.scriptId, false)
        return
      }
      if (disposedEchartsScriptsRef.current.delete(detail.scriptId)) {
        pendingImmediateReloadRef.current = true
        setEditLuaReloadRequestTick((n) => n + 1)
        return
      }
      bridge?.notifyEnabledChanged(detail.scriptId, true)
    }
    window.addEventListener("dt:lua-ext-prop-changed", onExtPropChanged)
    window.addEventListener("dt:lua-ext-enabled", onExtEnabledChanged)

    return () => {
      editJsHost?.dispose()
      window.clearTimeout(clearOverlayTimer)
      window.removeEventListener("dt:lua-ext-prop-changed", onExtPropChanged)
      window.removeEventListener("dt:lua-ext-enabled", onExtEnabledChanged)
      engineHostRef.current?.clearLayerEcharts()
      echartsByScript.clear()
      setEditEchartsOverlayLayerIds((prev) => (prev.size === 0 ? prev : new Set()))
      bridge?.notifyLifecyclePhase("destroy")
      bridge?.dispose()
      if (editLuaBridgeRef.current === bridge) {
        editLuaBridgeRef.current = null
      }
      workerHost.dispose()
      if (editLuaWorkerRef.current === workerHost) {
        editLuaWorkerRef.current = null
      }
    }
  }, [
    appendLog,
    applyExtensionLinkageSelection,
    buildEditLuaHostAdapter,
    editLuaLoadState.key,
    editLuaLoadState.nonce,
    editingBoard.id,
    engineHost,
    engineReady,
    preview,
    withdrawExtensionLinkageSelection,
  ])

  useEffect(() => {
    if (preview || !editLuaSourcesKey || !editLuaWorkerRef.current) return
    const samples = collectChangedBoundRowsLuaTelemetry(boundRowsByNode, editLuaBoundSigsRef.current)
    for (const s of samples) {
      editLuaWorkerRef.current.pushTelemetry(s)
    }
    if (editLuaBridgeRef.current) {
      for (const [nodeId, rows] of boundRowsByNode.entries()) {
        const sig = JSON.stringify(rows)
        if (editLuaDataSigsRef.current.get(nodeId) !== sig) {
          editLuaDataSigsRef.current.set(nodeId, sig)
          editLuaBridgeRef.current.notifyDataChanged(nodeId, rows, rows)
        }
      }
    }
  }, [boundRowsByNode, editLuaSourcesKey, preview])

  useEffect(() => {
    if (preview || !editLuaSourcesKey || !editLuaBridgeRef.current) return
    editLuaBridgeRef.current.syncWatchedOptionsFromAdapter()
  }, [resolvedScene.cuboids, editLuaSourcesKey, preview])

  const twinEditPopupForeboard = useMemo<EditableBoard | null>(() => {
    if (!isTwinEditMode) return null
    const popupUids = new Set<string>()
    for (const n of scene.nodes ?? []) {
      const uid =
        (typeof n.popup?.panelUid === "string" && n.popup.panelUid.trim()) ||
        (typeof n.props?.["panel-uid"] === "string" && n.props["panel-uid"].trim()) ||
        (typeof n.props?.["mark-panel-uid"] === "string" && n.props["mark-panel-uid"].trim()) ||
        ""
      if (uid) popupUids.add(uid)
    }
    if (popupUids.size === 0) return null
    const candidateBoards: EditableBoard[] = [
      editingBoard,
      ...boards.filter((b) => b.id !== editingBoard.id),
      ...(foreboard ? [foreboard] : []),
      ...(backboard ? [backboard] : []),
    ]
    const collected: EditableLayer[] = []
    const addedIds = new Set<string>()
    for (const uid of popupUids) {
      const tail = uid.split(/[/:,]/).pop()?.trim() || uid
      for (const b of candidateBoards) {
        const layers = b.scene.cuboids ?? []
        const root = layers.find((l) => l.id === uid || l.id === tail)
        if (!root) continue
        const owned = new Set<string>([root.id])
        let changed = true
        while (changed) {
          changed = false
          for (const l of layers) {
            if (owned.has(l.id)) continue
            if (
              (l.parentId && owned.has(l.parentId)) ||
              (l.groupId && l.groupId === root.id)
            ) {
              owned.add(l.id)
              changed = true
            }
          }
        }
        for (const l of layers) {
          if (!owned.has(l.id) || addedIds.has(l.id)) continue
          addedIds.add(l.id)
          collected.push(l.id === root.id ? { ...l, hidden: true } : l)
        }
        break
      }
    }
    if (collected.length === 0) return null
    return {
      id: "__twin-edit-popup-foreboard__",
      name: "弹窗层",
      view: "board",
      settings: editingBoard.settings,
      scene: {
        ...editingBoard.scene,
        cuboids: collected,
      },
    }
  }, [backboard, boards, editingBoard, foreboard, isTwinEditMode, scene.nodes])

  const moveTargetBoards = [
    ...(foreboard && editingBoard.id !== foreboard.id
      ? [{ id: foreboard.id, name: foreboard.name }]
      : []),
    ...boards
      .filter((b) => b.id !== editingBoard.id)
      .map((b) => ({ id: b.id, name: b.name })),
    ...(backboard && editingBoard.id !== backboard.id
      ? [{ id: backboard.id, name: backboard.name }]
      : []),
  ]
  const copyTargetBoards = [
    ...(foreboard ? [{ id: foreboard.id, name: foreboard.name }] : []),
    ...boards.map((b) => ({ id: b.id, name: b.name })),
    ...(backboard ? [{ id: backboard.id, name: backboard.name }] : []),
  ]
  const selectLayerBoards: CanvasSelectLayerBoard[] =
    board && !isTwinEditMode
      ? [
          ...(foreboard
            ? [{ role: "fore" as const, id: foreboard.id, name: foreboard.name, layers: foreboard.scene.cuboids }]
            : []),
          { role: "board" as const, id: active.id, name: active.name, layers: active.scene.cuboids },
          ...(backboard
            ? [{ role: "back" as const, id: backboard.id, name: backboard.name, layers: backboard.scene.cuboids }]
            : []),
        ]
      : []

  const handleReloadLayer = (id: string) => {
    const target = scene.cuboids.find((layer) => layer.id === id)
    if (!target) return
    if (target.chart) {
      engineHostRef.current?.reloadChart(id)
      return
    }
    if (target.media) {
      engineHostRef.current?.reloadMedia(id)
      appendLog("system", "info", `已重新加载媒体图层「${target.name ?? id}」`)
      showToast(`已重新加载「${target.name ?? id}」`)
      return
    }
    const prev = target.widgetConfig?.shouldLoad !== false
    updateLayer(id, {
      widgetConfig: { ...target.widgetConfig, shouldLoad: prev },
    })
  }

  function handleWrapInGroup(ids: string[]) {
    if (board) {
      if (atCapacity) {
        showToast("组件数量已达到上限")
        return
      }
      const groupId = newObjectId()
      const result = wrapLayersInBoardPanel(scene.cuboids, ids, groupId)
      if (!result) return
      replaceScene((cur) => {
        const next = wrapLayersInBoardPanel(cur.cuboids, ids, groupId)
        return next ? { ...cur, cuboids: next.layers } : cur
      }, "成组「分组面板」", groupId)
      return groupId
    }
    const res = wrapLayersInGroup(scene.cuboids, ids, newObjectId)
    if (!res) return
    replaceScene((cur) => ({ ...cur, cuboids: res.layers }), `成组「${res.groupName}」`)
    setSelectedIds(res.memberIds)
  }

  const handleMoveToGroup = (ids: string[], gid: string, gname: string) => {
    if (isBoardGroupPanel(scene.cuboids.find((layer) => layer.id === gid))) {
      replaceScene((cur) => {
        const next = moveLayersIntoBoardPanel(cur.cuboids, ids, gid)
        return next === cur.cuboids ? cur : { ...cur, cuboids: next }
      }, `移入到分组「${gname}」`)
      return
    }
    const next = moveLayersIntoGroup(scene.cuboids, ids, gid, gname)
    replaceScene((cur) => ({ ...cur, cuboids: next }), `移入到分组「${gname}」`)
  }

  const handleMoveLayersToBoard = (ids: string[], targetBoardId: string, nextName?: string) => {
    const destinationBoard =
      boards.find((item) => item.id === targetBoardId) ??
      (foreboard?.id === targetBoardId ? foreboard : undefined) ??
      (backboard?.id === targetBoardId ? backboard : undefined)
    const destinationRole: ActiveRole | undefined = boards.some((item) => item.id === targetBoardId)
      ? "board"
      : foreboard?.id === targetBoardId ? "fore" : backboard?.id === targetBoardId ? "back" : undefined
    if (!destinationBoard || !destinationRole || targetBoardId === editingBoard.id) return
    const selected = new Set(ids)
    const split = board
      ? splitLayersForBoardMove(scene.cuboids, ids)
      : {
          moving: scene.cuboids.filter((layer) => selected.has(layer.id) && !layer.locked),
          remaining: scene.cuboids.filter((layer) => !selected.has(layer.id) || layer.locked),
        }
    const trimmedNextName = ids.length === 1 ? nextName?.trim() : undefined
    const moving = split.moving.map((layer) => {
      const detached =
        board &&
        (layer.groupId !== undefined ||
          layer.groupName !== undefined ||
          layer.groupStack !== undefined)
          ? { ...layer, groupId: undefined, groupName: undefined, groupStack: undefined }
          : layer
      return trimmedNextName && detached.id === ids[0]
        ? applyBoardLayerDisplayName(detached, trimmedNextName)
        : detached
    })
    if (moving.length === 0) return
    if (destinationBoard.scene.cuboids.length + moving.length > MAX_CUBOIDS) {
      showToast("组件数量已达到上限")
      return
    }
    const remaining = split.remaining
    const nextBoards = boards.map((b) => {
      if (b.id === editingBoard.id && resolvedRole === "board") {
        return { ...b, scene: { ...b.scene, cuboids: remaining } }
      }
      if (b.id === targetBoardId) {
        return { ...b, scene: { ...b.scene, cuboids: [...b.scene.cuboids, ...moving] } }
      }
      return b
    })
    const nextFore =
      foreboard && editingBoard.id === foreboard.id && resolvedRole === "fore"
        ? { ...foreboard, scene: { ...foreboard.scene, cuboids: remaining } }
        : foreboard && targetBoardId === foreboard.id
          ? { ...foreboard, scene: { ...foreboard.scene, cuboids: [...foreboard.scene.cuboids, ...moving] } }
          : foreboard
    const nextBack =
      backboard && editingBoard.id === backboard.id && resolvedRole === "back"
        ? { ...backboard, scene: { ...backboard.scene, cuboids: remaining } }
        : backboard && targetBoardId === backboard.id
          ? { ...backboard, scene: { ...backboard.scene, cuboids: [...backboard.scene.cuboids, ...moving] } }
          : backboard
    commitSnapshot(
      {
        boards: nextBoards,
        ...(nextFore !== foreboard ? { foreboard: nextFore } : {}),
        ...(nextBack !== backboard ? { backboard: nextBack } : {}),
        ...(board ? {
          ...(destinationRole === "board" ? { activeId: targetBoardId } : {}),
          activeRole: destinationRole,
          selection: undefined,
        } : {}),
      },
      "移动组件到其他看板",
    )
    setSelectedIds([])
    setFocusSection(null)
    showToast(`已移动 ${moving.length} 个组件`)
  }

  const handleCopyLayersToBoard = (ids: string[], targetBoardId: string, customName?: string) => {
    const destinationBoard =
      boards.find((item) => item.id === targetBoardId) ??
      (foreboard?.id === targetBoardId ? foreboard : undefined) ??
      (backboard?.id === targetBoardId ? backboard : undefined)
    const destinationRole: ActiveRole | undefined = boards.some((item) => item.id === targetBoardId)
      ? "board"
      : foreboard?.id === targetBoardId ? "fore" : backboard?.id === targetBoardId ? "back" : undefined
    if (!destinationBoard || !destinationRole) return
    if (ids.length === 0 || !ids.some((id) => scene.cuboids.some((layer) => layer.id === id))) {
      return
    }
    const isSameBoard = targetBoardId === editingBoard.id && destinationRole === resolvedRole
    const copied = buildCopiedBoardLayers({
      sourceLayers: scene.cuboids,
      targetBoardLayers: destinationBoard.scene.cuboids,
      targetIds: ids,
      isSameBoard,
      customName,
      maxLayers: MAX_CUBOIDS,
      defaultLabel: objectLabel,
      generateId: newObjectId,
      uniqueName: uniqueLayerName,
      cloneInteractions: cloneLayerInteractions,
    })
    if (!copied || copied.cloned.length === 0) {
      showToast("组件数量已达到上限")
      return
    }
    const nextTargetCuboids = [...destinationBoard.scene.cuboids, ...copied.cloned]
    const nextBoards =
      destinationRole === "board"
        ? boards.map((b) =>
            b.id === targetBoardId ? { ...b, scene: { ...b.scene, cuboids: nextTargetCuboids } } : b,
          )
        : boards
    const nextFore =
      destinationRole === "fore" && foreboard
        ? { ...foreboard, scene: { ...foreboard.scene, cuboids: nextTargetCuboids } }
        : foreboard
    const nextBack =
      destinationRole === "back" && backboard
        ? { ...backboard, scene: { ...backboard.scene, cuboids: nextTargetCuboids } }
        : backboard
    const primaryCopiedId = copied.clonedRootIds[0] ?? copied.cloned[0]?.id
    commitSnapshot(
      {
        boards: nextBoards,
        ...(nextFore !== foreboard ? { foreboard: nextFore } : {}),
        ...(nextBack !== backboard ? { backboard: nextBack } : {}),
        ...(destinationRole === "board" ? { activeId: targetBoardId } : {}),
        activeRole: destinationRole,
        selection: primaryCopiedId,
      },
      isSameBoard ? "复制组件" : "复制组件到其他看板",
    )
    setSelectedIds(copied.clonedRootIds.length > 0 ? copied.clonedRootIds : primaryCopiedId ? [primaryCopiedId] : [])
    setFocusSection(null)
    showToast(
      copied.clonedRootIds.length === 1
        ? `已复制组件「${copied.cloned.find((l) => l.id === primaryCopiedId)?.name ?? primaryCopiedId ?? ""}」`
        : `已复制 ${copied.clonedRootIds.length} 个组件`,
    )
  }

  const handleCopyLayerInteraction = (id: string) => {
    const target = scene.cuboids.find((layer) => layer.id === id)
    if (!target) return
    lastCopyKindRef.current = "layerInteraction"
    setCopiedLayerInteractions(structuredClone(target.interactions ?? []))
    showToast(`已复制「${target.name ?? id}」交互配置`)
    appendLog("system", "info", `已复制图层「${target.name ?? id}」交互配置`)
  }

  const handleCopyLayerStyle = (id: string) => {
    const target = scene.cuboids.find((layer) => layer.id === id)
    if (!target) return
    const copiedAt = Date.now()
    lastLocalCopyAtRef.current = copiedAt
    lastCopyKindRef.current = "layerStyle"
    const rawChartOpts = target.chart?.data?.chart
    const chartOptions =
      rawChartOpts && typeof rawChartOpts === "object" && !Array.isArray(rawChartOpts)
        ? (() => {
            const clonedOpts = structuredClone(rawChartOpts as Record<string, unknown>)
            delete clonedOpts.variant
            delete clonedOpts.kitType
            delete clonedOpts.horizontalPreset
            delete clonedOpts.streamMode
            return clonedOpts
          })()
        : undefined
    const mediaStyle = target.media
      ? (() => {
          const cloned = structuredClone(target.media) as Partial<MediaState>
          delete cloned.srcs
          delete cloned.srcNames
          delete cloned.selectedSrc
          delete cloned.coverDataUrl
          delete cloned.hlsSrc
          delete cloned.rtspSrc
          delete cloned.rtmpSrc
          delete cloned.flvSrc
          return cloned
        })()
      : undefined
    const controlStyle = extractStyleControlStyles(target.control)
    setCopiedStyle({
      color: [...target.color] as Vector,
      opacity: target.opacity,
      borderColor: target.borderColor ?? null,
      borderWidth: target.borderWidth,
      borderRadius: target.borderRadius,
      borderStyle: target.borderStyle,
      fontSize: target.fontSize,
      panelBackground: target.panelBackground ?? null,
      ...(target.panelBackgroundImage !== undefined ? { panelBackgroundImage: target.panelBackgroundImage } : {}),
      ...(target.panelBackgroundFillMode !== undefined ? { panelBackgroundFillMode: target.panelBackgroundFillMode } : {}),
      ...(target.panelBackgroundBlur !== undefined ? { panelBackgroundBlur: target.panelBackgroundBlur } : {}),
      ...(target.panelBackgroundNinePatch !== undefined ? { panelBackgroundNinePatch: target.panelBackgroundNinePatch } : {}),
      ...(Array.isArray(target.panelBackgroundNinePatchInsets) ? { panelBackgroundNinePatchInsets: [...target.panelBackgroundNinePatchInsets] as [number, number, number, number] } : {}),
      rotateX: target.rotateX,
      rotateY: target.rotateY,
      ...(target.media ? { mediaKind: target.media.kind, mediaStyle } : {}),
      ...(controlStyle ? { controlStyle } : {}),
      kitOptions: extractStyleKitOptions(
        target.kit?.source?.options as Record<string, unknown> | undefined,
      ),
      widgetConfig: extractStyleWidgetConfig(target.widgetConfig),
      ...(chartOptions ? { chartOptions } : {}),
      copiedAt,
    })
    showToast(`已复制「${target.name ?? id}」样式`)
    appendLog("system", "info", `已复制图层「${target.name ?? id}」样式`)
  }

  const handleSelectBoardLayer = (role: BoardContextRole, targetBoardId: string, layerId: string) => {
    if (role === resolvedRole && targetBoardId === editingBoard.id) {
      selectLayer(layerId)
      return
    }
    if (role === "fore" && !foreboard) return
    if (role === "back" && !backboard) return
    if (role === "board" && !boards.some((item) => item.id === targetBoardId)) return
    setError("")
    setEditingTwinId(null)
    setActiveRole(role)
    if (role === "board") setActiveId(targetBoardId)
    setFocusSection(null)
    setSelectedIds([layerId])
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div
        className="editor-shell flex h-dvh w-screen flex-col overflow-hidden border-l-4 border-border bg-background text-foreground"
      >
        <input
          ref={modelFileInputRef}
          type="file"
          accept={SUPPORTED_3D_ASSET_ACCEPT}
          className="hidden"
          onChange={(event) => void handleModelFileSelected(event)}
        />
        <input
          ref={map3dGeoJsonInputRef}
          type="file"
          accept=".geojson,.json,application/geo+json,application/json"
          className="hidden"
          onChange={(event) => void handleMap3dGeoJsonFileSelected(event)}
        />
        <EditorToolbar
          projectId={project.id}
          name={name}
          board={board}
          boardCount={boards.length}
          boards={boards}
          foreboard={foreboard}
          backboard={backboard}
          dataSources={dataSources}
          projectSettings={projectSettings}
          isTwinEditMode={isTwinEditMode}
          selectedIsWhaleTwin={!isTwinEditMode && Boolean(selected && isWhaleTwinLayer(selected))}
          dirty={dirty}
          invalidName={invalidName}
          pending={pending}
          atCapacity={atCapacity}
          canUndo={past.length > 0}
          canRedo={future.length > 0}
          historyEntries={historyEntries}
          hasSelection={Boolean(selected)}
          selectedCount={selectedIds.length > 0 ? selectedIds.length : selected ? 1 : 0}
          unlockedSelectedCount={unlockedSelectedLayers.length}
          visibleUnlockedSelectedCount={
            unlockedSelectedLayers.filter(
              (layer) => !(boardEffectiveStates?.get(layer.id)?.hidden ?? layer.hidden),
            ).length
          }
          canPaste={
            Boolean(clipboard && clipboard.layers.length > 0) ||
            Boolean(copiedStyle && selected) ||
            Boolean(copiedLayerInteractions && selected) ||
            Boolean(copiedBoardStyle && !selected) ||
            Boolean(copiedBoardInteractions && !selected)
          }
          canGroup={canGroup}
          canUngroup={canUngroup}
          selectedLocked={Boolean(selected && (boardEffectiveStates?.get(selected.id)?.locked ?? selected.locked))}
          allSelectedLocked={allSelectedLocked}
          grid={showGrid}
          rulers={rulers}
          guidesVisible={guidesVisible}
          guidesLocked={guidesLocked}
          hasCustomGuides={hasCustomGuides}
          renameOpen={renameOpen}
          onRenameOpenChange={setRenameOpen}
          settingsOpen={settingsOpen}
          onSettingsOpenChange={setSettingsOpen}
          saveAsOpen={saveAsOpen}
          onSaveAsOpenChange={setSaveAsOpen}
          onName={setName}
          onSaveProjectSettings={handleSaveProjectSettings}
          onSaveAs={handleSaveAs}
          onExportDtpj={handleExportDtpj}
          getExportProject={() => ({
            name, boards: toProjectBoards(boards, foreboard, backboard), dataSources, projectSettings,
          })}
          onJumpToLayer={jumpToLayer}
          onReplaceAsset={handleReplaceProjectAsset}
          onRestoredHistory={(restored) => {
            allowLeave.current = true
            showToast("历史版本还原成功")
            onProjectRestored?.(restored)
          }}
          onSave={() => {
            void save("save", { force: true }).then((ok) => {
              if (ok) showToast("项目已保存")
            })
          }}
          onBack={() => {
            if (!saveInFlight.current) {
              if (dirty) setShowDiscard(true)
              else onBack()
            }
          }}
          onAddBoard={addBoard}
          onExport={() => exportProjectBinary(false)}
          onExportDeployment={() => void handleExportDeployment()}
          onCanvasSettings={() => {
            selectLayer(undefined)
            setInspectorTab("style")
            setFocusSection(null)
          }}
          onOpenDataTab={() => {
            setInspectorTab("data")
            setFocusSection(null)
          }}
          onAddData={openAddDataModal}
          onEditData={openEditDataModal}
          onReplaceData={openReplaceDataModal}
          onOpenDataConditions={openDataConditionsModal}
          onRefreshData={refreshData}
          onUndo={undo}
          onRedo={redo}
          onJumpHistory={jumpToHistory}
          onCopy={copySelected}
          onPaste={pasteClipboard}
          onDelete={deleteSelected}
          onSelectAll={selectAll}
          onGroupSelection={handleGroupSelection}
          onUngroupSelection={handleUngroupSelection}
          onLayerOrder={handleLayerOrder}
          onAlign={handleAlign}
          onDistribute={handleDistribute}
          onToggleGrid={(checked) => setGrid(checked)}
          onToggleRulers={(checked) => setRulers(checked)}
          onToggleGuidesVisible={(checked) => toggleGuidesVisible(checked)}
          onToggleGuidesLocked={(checked) => toggleGuidesLocked(checked)}
          onAddCenterGuides={handleAddCenterGuides}
          onClearGuides={handleClearGuides}
          onOpenHistory={openHistoryLog}
          onAdd3D={add3D}
          onSelectCanvas={setCanvasView}
          onImportModel={() => importModel3D()}
          onAiAddTitleSuite={aiAddTitleSuite}
          onAiCenterSelected={aiCenterSelected}
          onAiAddSampleChart={aiAddSampleChart}
          onFit={() => setZoom("fit")}
          onPreview={() => {
            setPreviewInitialBoardId(active.id)
            setPreviewActiveBoardId(active.id)
            setPreviewNotice(null)
            setPreview(true)
            requestPreviewFullscreen()
          }}
          onPreviewHome={() => {
            const homeId = boards[0].id
            setPreviewInitialBoardId(homeId)
            setPreviewActiveBoardId(homeId)
            setPreviewNotice(`已从首页「${boards[0].name}」进入预览`)
            setPreview(true)
            requestPreviewFullscreen()
          }}
          onPreviewFromStart={() => {
            const startId =
              resolvePreviewStartBoardId(boards, projectSettings.demoOrder?.boardIds) ??
              boards[0].id
            const startName = boards.find((b) => b.id === startId)?.name ?? boards[0].name
            setPreviewInitialBoardId(startId)
            setPreviewActiveBoardId(startId)
            setPreviewNotice(`已从起始页「${startName}」进入预览`)
            setPreview(true)
            requestPreviewFullscreen()
          }}
          onLogoutGuest={() => {
            showToast("已清除本地访客会话")
            appendLog("system", "info", "已清除本地访客会话状态")
          }}
          onPublish={() => void save("publish")}
        />

        {error ? (
          <div className="fixed top-4 left-1/2 z-50 w-max max-w-[min(460px,calc(100vw-32px))] -translate-x-1/2">
            <Alert
              variant="destructive"
              className="items-center rounded-[4px] border-destructive/40 bg-card/95 py-2 pr-8 pl-3 text-xs shadow-lg backdrop-blur-sm"
            >
              <CircleAlert aria-hidden="true" />
              <AlertDescription className="text-xs leading-snug text-destructive">
                {error}
              </AlertDescription>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="关闭提示"
                onClick={() => setError("")}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X aria-hidden="true" />
              </Button>
            </Alert>
          </div>
        ) : infoToast ? (
          <output
            aria-live="polite"
            className="pointer-events-auto fixed top-1 left-1/2 z-50 block max-h-7 w-max max-w-[min(460px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden"
          >
            <Alert className="h-7 items-center rounded-[4px] border-primary/40 bg-card/95 py-0 pr-8 pl-2.5 text-xs shadow-sm backdrop-blur-sm *:[svg]:translate-y-0">
              <CheckCircle2 className="size-3.5 text-primary" aria-hidden="true" />
              <AlertDescription className="truncate text-xs leading-none text-foreground">
                {infoToast}
              </AlertDescription>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="关闭提示"
                onClick={() => setInfoToast("")}
                className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X aria-hidden="true" />
              </Button>
            </Alert>
          </output>
        ) : null}

        <main className="flex min-h-0 flex-1 overflow-hidden">
          <div
            className="h-full min-h-0 shrink-0 overflow-hidden"
            style={{ width: leftCollapsed ? 28 : leftWidth }}
          >
            <LayerList
              layers={scene.cuboids}
              selectedId={selection}
              selectedIds={selectedIds}
              board={board}
              boardName={editingBoard.name}
              projectName={name || project.name}
              currentBoardId={editingBoard.id}
              isTwinEditMode={isTwinEditMode}
              twinName={editingTwinLayer?.name}
              twinScene={
                isTwinEditMode
                  ? {
                      ...twinUiScene,
                      schemaVersion: twinUiScene.schemaVersion ?? 2,
                    }
                  : null
              }
              selectedTwinTarget={isTwinEditMode ? selectedTwinTarget : null}
              disabled={pending !== null}
              atCapacity={atCapacity}
              canPasteLayer={Boolean(clipboard)}
              canPasteStyle={Boolean(copiedStyle)}
              canPasteLayerInteraction={Boolean(copiedLayerInteractions)}
              canPasteBoardStyle={Boolean(copiedBoardStyle)}
              canPasteBoardInteraction={Boolean(copiedBoardInteractions)}
              canPasteTwinData={Boolean(copiedTwinData)}
              moveTargetBoards={moveTargetBoards}
              copyTargetBoards={copyTargetBoards}
              collapsed={leftCollapsed}
              onToggleCollapse={() => setLeftCollapsed((c) => !c)}
              twinSubTab={twinSubTab}
              onTwinSubTabChange={setTwinSubTab}
              onDrillDownMap3dRegion={(regionNode) => {
                void handleDrillDownMap3dRegion(regionNode)
              }}
              onDrillUpMap3d={(rootNode, targetIndex) => {
                void handleDrillUpMap3d(rootNode, targetIndex)
              }}
              onSelect={selectLayer}
              onSelectIds={selectIds}
              onSelectTwinTarget={selectTwinTarget}
              onUpdateTwinScene={handleUpdateTwinScene}
              onDeleteTwinTarget={handleDeleteTwinTarget}
              activeMaterialPaint={isTwinEditMode ? activeMaterialPaint : null}
              onStartMaterialPaint={startMaterialPaintById}
              onAssignMaterialToNode={(nodeId, matId) => applyMaterialToTwinTarget(matId, nodeId)}
              onDropPresetOnNode={(nodeId, presetId) => dropPresetAt(presetId, [0, 0, 0], nodeId)}
              onDropPresetOnCamera={(cameraId, presetId) =>
                dropPresetAt(presetId, [0, 0, 0], `__cam__:${cameraId}`)
              }
              pathAuthoring={isTwinEditMode ? pathAuthoring : null}
              surfaceAuthoring={isTwinEditMode ? surfaceAuthoring : null}
              onUpdate={(id, patch) => updateLayer(id, patch)}
              onReloadLayer={handleReloadLayer}
              onReloadChart={(id) => engineHostRef.current?.reloadChart(id)}
              onBatchUpdate={batchUpdateLayers}
              onDuplicate={duplicateLayer}
              onPasteLayer={pasteLayerClipboard}
              onRemove={(id) => requestDeleteLayers([id])}
              onRemoveMany={(ids) => requestDeleteLayers(ids)}
              onMove={moveLayer}
              onReorderLayer={reorderBoardLayer}
              onMoveMany={moveLayers}
              onEnterTwin3D={enterTwin3D}
              onExitTwin3D={exitTwin3D}
              onEnterMap2dEdit={enterMap2dEdit}
              onGroupSelection={handleGroupSelection}
              onWrapInGroup={handleWrapInGroup}
              onMoveToGroup={handleMoveToGroup}
              onRenameGroup={(gid, nextName) => {
                const next = renameLayerGroup(scene.cuboids, gid, nextName)
                replaceScene((cur) => ({ ...cur, cuboids: next }), `重命名分组「${nextName}」`)
              }}
              onMoveLayersToBoard={handleMoveLayersToBoard}
              onCopyLayersToBoard={handleCopyLayersToBoard}
              onUngroupSelection={handleUngroupSelection}
              onCopyBoardStyle={() => {
                const cur = editingBoard.settings ?? DEFAULT_BOARD_SETTINGS
                lastCopyKindRef.current = "boardStyle"
                setCopiedBoardStyle({
                  settings: {
                    widthPx: cur.widthPx,
                    heightPx: cur.heightPx,
                    displayMode: cur.displayMode,
                    layoutMode: cur.layoutMode,
                    fillColor: cur.fillColor,
                    backgroundEnabled: cur.backgroundEnabled,
                    backgroundMediaName: cur.backgroundMediaName,
                    backgroundMediaUrl: cur.backgroundMediaUrl,
                    backgroundFillMode: cur.backgroundFillMode,
                    backgroundBlurPx: cur.backgroundBlurPx,
                    backgroundAudioName: cur.backgroundAudioName,
                    backgroundAudioVolume: cur.backgroundAudioVolume,
                  },
                  background: editingBoard.scene.background,
                })
                showToast(`已复制「${editingBoard.name}」看板样式`)
                appendLog("system", "info", `已复制「${editingBoard.name}」看板样式`)
              }}
              onPasteBoardStyle={pasteBoardStyle}
              onCopyBoardInteraction={() => {
                lastCopyKindRef.current = "boardInteraction"
                setCopiedBoardInteractions(structuredClone(interactions))
                showToast(`已复制「${editingBoard.name}」交互配置`)
                appendLog("system", "info", `已复制「${editingBoard.name}」交互配置`)
              }}
              onPasteBoardInteraction={pasteBoardInteraction}
              onCopyTwinData={(targetId) => {
                const extracted = extractTwinDataProps(scene, targetId)
                setCopiedTwinData(extracted)
                showToast(`已复制「${extracted.label}」数据配置`)
                appendLog("system", "info", `已复制「${extracted.label}」数据配置`)
              }}
              onPasteTwinData={(targetId) => {
                if (!copiedTwinData) return
                if (isInternalTwinMetaNodeId(targetId)) return
                const targetNode = scene.nodes?.find((n) => n.id === targetId)
                const targetCam = !targetNode
                  ? scene.cameras?.find((c) => c.id === targetId)
                  : undefined
                if (!targetNode && !targetCam) return
                if (isTwinDataTargetLocked(scene, targetId)) return
                const label =
                  targetNode?.name ??
                  (targetCam ? resolveTwinCameraDisplayLabel(targetCam) : targetId)
                const pastedProps = copiedTwinData.props
                handleUpdateTwinScene(
                  (prev) => applyTwinDataPropsToScene(prev, targetId, pastedProps),
                  `粘贴数据配置到「${label}」`,
                )
                showToast(`已粘贴数据配置到「${label}」`)
                appendLog("system", "info", `已粘贴数据配置到「${label}」`)
              }}
              onCopyLayerInteraction={handleCopyLayerInteraction}
              onPasteLayerInteraction={pasteLayerInteractionTo}
              onCopyLayerStyle={handleCopyLayerStyle}
              onPasteLayerStyle={pasteLayerStyleTo}
              onSaveToAssetLibrary={(id) => void saveLayerToAssetLibrary(id)}
              onReplaceSceneModel={(nodeId) => importModel3D(nodeId)}
              onExpandSceneSubmeshes={(nodeId) => void expandSceneModelSubmeshesAsync(nodeId, undefined, true)}
              onCreateModelPath={handleCreateModelPath}
              onSyncModelPath={(pathNodeId) => {
                const seed = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`
                let seq = 0
                replaceScene(
                  (current) => syncModelPathChildren(current, pathNodeId, () => `${seed}-${++seq}`),
                  "同步模型路径实例",
                )
              }}
              onSprayVegetationCluster={(brushNodeId) => {
                replaceScene(
                  (current) =>
                    applyVegetationToolAction({
                      scene: current,
                      brushNodeId,
                      worldPoint: [0, 0, 0],
                      overrideMode: "brush",
                    }),
                  "喷洒植被簇",
                )
              }}
              editingMap2dLayer={editingMap2dLayer}
              selectedMap2dTarget={selectedMap2dTarget}
              onSelectMap2dTarget={setSelectedMap2dTarget}
              onSelectMap2dTool={(tool) => {
                setActiveMap2dPlotTool(tool)
                setMap2dDraftPoints([])
              }}
              onSelectMap2dRegion={(adcode, name) => {
                if (!activeEditingMap2dId) return
                const cb = makeChartInteractionCallbacks()
                const target = cb.getLayer(activeEditingMap2dId)
                if (target) {
                  const cfg = readWhaleMap2dConfig(target)
                  cb.updateLayer(activeEditingMap2dId, {
                    widgetConfig: writeWhaleMap2dConfigPatch(target.widgetConfig, {
                      ...cfg,
                      activeAdcode: adcode,
                      activeAdcodeName: name.trim() || undefined,
                      focusedCenter: undefined,
                    }),
                  })
                }
                engineHostRef.current?.map2dDrillTo(activeEditingMap2dId, adcode, name)
              }}
              onUpdateMap2dLayerConfig={(layerId, nextWc) => {
                makeChartInteractionCallbacks().updateLayer(layerId, { widgetConfig: nextWc })
              }}
              onExitMap2dEdit={() => {
                setEditingMap2dId(null)
                setSelectedMap2dTarget(null)
                setActiveMap2dPlotTool("select")
                setMap2dDraftPoints([])
                engineHostRef.current?.map2dSetEditingLayer("")
              }}
            />
          </div>

          {!leftCollapsed && (
            <button
              type="button"
              aria-label="调整左侧图层面板宽度"
              data-active={activeResizer === "left" || undefined}
              className="editor-resizer border-0 p-0"
              onPointerDown={(event) => startResize("left", event)}
              onPointerMove={moveResize}
              onPointerUp={finishResize}
              onPointerCancel={finishResize}
              onLostPointerCapture={finishResize}
            />
          )}

          <ComponentRail
            key={isTwinEditMode ? "rail-3d" : "rail-2d"}
            mode={isTwinEditMode ? "3d" : "2d"}
            disabled={pending !== null}
            atCapacity={atCapacity}
            hasSelectedLayer={Boolean(
              selected?.id ??
                (isTwinEditMode &&
                selectedTwinTarget &&
                (selectedTwinTarget.kind === "node" || selectedTwinTarget.kind === "camera")
                  ? selectedTwinTarget.id
                  : null),
            )}
            assetRefreshKey={assetRefreshKey}
            onAddPreset={(preset, sourceTheme, options) => {
              const nowMs = currentAddTimestampMs()
              if (shouldGuardDuplicatePresetAdd(lastUiPresetAddRef.current, preset.id, nowMs)) return
              lastUiPresetAddRef.current = { id: preset.id, atMs: nowMs }
              addPreset(preset, undefined, sourceTheme, undefined, options)
            }}
            onAddKit={handleAddKit}
            onAddAssetTemplate={(asset) => insertAssetTemplate(asset)}
            onSaveSelectedToAssetLibrary={(folderId) => {
              const targetId =
                selected?.id ??
                (isTwinEditMode &&
                selectedTwinTarget &&
                (selectedTwinTarget.kind === "node" || selectedTwinTarget.kind === "camera")
                  ? selectedTwinTarget.id
                  : null)
              if (targetId) void saveLayerToAssetLibrary(targetId, folderId)
            }}
            onImportModel={() => importModel3D()}
            onImportModelFiles={(files) => {
              setReplaceModelTargetNodeId(null)
              setPendingImportFiles(files)
              setModelImportDialogOpen(true)
            }}
            onOpenAiModelGenerate={() => setAiModelGenerateDialogOpen(true)}
            customAiPresets={customAiPresets}
            onImportMap3dGeoJson={() => importMap3dGeoJson()}
            onImportGis={(kind) => setGisImportModal({ open: true, kind })}
            onNotify={showToast}
            onDragPresetStart={(presetId, theme, assetTemplate) => {
              pendingDragRef.current = { presetId, theme, assetTemplate }
              if (isTwinEditMode) {
                const matchedPreset =
                  TWIN_3D_PRESETS.find((item) => item.id === presetId) ??
                  customAiPresets.find((item) => item.id === presetId)
                if (matchedPreset) {
                  setDraggingPresetPreview({
                    id: matchedPreset.id,
                    name: matchedPreset.name,
                    defaultSize3D: matchedPreset.defaultSize3D,
                    subCategory: matchedPreset.subCategory,
                  })
                } else if (assetTemplate) {
                  const rawSize =
                    Array.isArray(assetTemplate.payload?.size) &&
                    assetTemplate.payload.size.length === 3
                      ? (assetTemplate.payload.size as Vector)
                      : ([1.5, 1.5, 1.5] as Vector)
                  setDraggingPresetPreview({
                    id: presetId,
                    name: assetTemplate.name,
                    defaultSize3D: rawSize,
                    subCategory: assetTemplate.subCategory ?? undefined,
                  })
                }
              }
            }}
            onDragPresetEnd={() => {
              pendingDragRef.current = null
              setDraggingPresetPreview(null)
            }}
            onDrawerOpenChange={setComponentDrawerOpen}
            editingMap2dId={activeEditingMap2dId}
            liveMap2dCameraCenter={
              liveMap2dCamera && liveMap2dCamera.layerId === activeEditingMap2dId
                ? liveMap2dCamera.center
                : null
            }
            onCommitMap2dConfig={(updater) => {
              if (!activeEditingMap2dId) return
              const cb = makeChartInteractionCallbacks()
              const target = cb.getLayer(activeEditingMap2dId)
              if (!target) return
              const nextCfg = updater(readWhaleMap2dConfig(target))
              cb.updateLayer(activeEditingMap2dId, {
                widgetConfig: writeWhaleMap2dConfigPatch(target.widgetConfig, nextCfg),
              })
            }}
            onSelectMap2dTool={(tool) => {
              setActiveMap2dPlotTool(tool)
              setMap2dDraftPoints([])
            }}
            onSelectMap2dMilitaryKind={setActiveMap2dMilitaryKind}
            onSelectMap2dTarget={setSelectedMap2dTarget}
            onOpenMap2dImageryImport={() => {
              if (activeEditingMap2dId) setMap2dImageryDialogTargetId(activeEditingMap2dId)
            }}
          />

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <EditorViewport
              onHostReady={(host) => {
                const changed = engineHostRef.current !== host
                engineHostRef.current = host
                setEngineHost(host)
                if (changed) {
                  setEngineReady(Boolean(host?.getBackend()))
                }
              }}
              suppressLoadingOverlay={!initialViewportSettled}
              onBootStatusChange={handleViewportBootStatusChange}
              viewportShading={
                isTwinEditMode ? (scene.sceneSettings?.viewportShading ?? "rendered") : "rendered"
              }
              onViewportShadingChange={handleViewportShadingChange}
              previewActive={preview}
              suppressLight3dPrompt={!preview}
              boardId={viewportTarget.boardId}
              boardName={viewportTarget.boardName}
              scene={viewportTarget.scene}
              settings={
                preview
                  ? (previewResolvedBoard?.settings ?? resolvedEditorBoardView.settings)
                  : resolvedEditorBoardView.settings
              }
              conditionContext={conditionContext}
              linkedByLayer={preview ? previewLinkedByLayerMap : linkedByLayerMap}
              missingSlotLayerIds={missingSlotLayerIds}
              onChartElementClick={handleChartElementClick}
              onChartElementCancel={handleChartElementCancel}
              onChartLayerClick={handleChartLayerClick}
              onWidgetPointerEvent={(ev) => {
                if (preview || !editLuaBridgeRef.current) return
                const eventName =
                  ev.kind === "layer-mouseenter"
                    ? "mouseenter"
                    : ev.kind === "layer-mouseleave"
                      ? "mouseleave"
                      : "click"
                editLuaBridgeRef.current.dispatchElementEvent(ev.layerId, eventName, ev)
              }}
              boundRowsByNode={viewportTarget.boundRowsByNode}
              onControlPopup={(targetId, payload, meta) => {
                const mode = (payload ?? "").trim().toLowerCase()
                const cb = makeChartInteractionCallbacks()
                const targetLayer = targetId ? cb.getLayer(targetId) : undefined
                if (targetLayer && !isWhaleTwinLayer(targetLayer) && !targetLayer.twinScene) {
                  const nextHidden =
                    mode === "close" || mode === "hide"
                      ? true
                      : mode === "open" || mode === "show"
                        ? false
                        : !targetLayer.hidden
                  cb.updateLayer(targetId, { hidden: nextHidden })
                }
                window.dispatchEvent(
                  new CustomEvent("dt:control-popup", { detail: { targetId, payload, ...meta } }),
                )
              }}
              onSwitchState={(stateId, targetLayerId) => {
                dispatchViewportSwitchState(stateId, targetLayerId, {
                  preview,
                  activeSceneIs3d: preview
                    ? viewportTarget.scene.view === "scene"
                    : isTwinEditMode,
                  previewLookupLayers: previewLookupLayersRef.current,
                  switchNodeState: (slotId, nodeId, stateName) =>
                    engineHostRef.current?.switchNodeState?.(slotId, nodeId, stateName),
                  setPreviewLayerStateOverride: (id, nextState) =>
                    setPreviewLayerStateOverrides((prev) => ({
                      ...prev,
                      [id]: nextState,
                    })),
                  clearPreviewLayerStateOverrides: () => setPreviewLayerStateOverrides({}),
                  setStateMode,
                })
              }}
              onToggleLayerVisibility={(layerId, hidden) => {
                makeChartInteractionCallbacks().updateLayer(layerId, { hidden })
              }}
              onPatchMapWidgetConfig={(layerId, nextWc) => {
                makeChartInteractionCallbacks().updateLayer(layerId, { widgetConfig: nextWc })
              }}
              editingMap2dId={activeEditingMap2dId}
              activeMap2dPlotTool={activeMap2dPlotTool}
              map2dDraftPoints={map2dDraftPoints}
              onAddMap2dDraftPoint={(pt) => setMap2dDraftPoints((prev) => [...prev, pt])}
              onUndoMap2dDraft={() => setMap2dDraftPoints((prev) => prev.slice(0, -1))}
              onCancelMap2dDraft={() => {
                setMap2dDraftPoints([])
                setActiveMap2dPlotTool("select")
              }}
              onFinishMap2dDraft={() => {
                if (!editingMap2dId || map2dDraftPoints.length < 2) return
                const pts = map2dDraftPoints.map((p) => [p.lon, p.lat] as [number, number])
                const cb = makeChartInteractionCallbacks()
                const target = cb.getLayer(editingMap2dId)
                if (target) {
                  const cfg = readWhaleMap2dConfig(target)
                  const idSuffix = Date.now().toString(36)
                  let nextCfg = cfg
                  if (activeMap2dPlotTool === "flyline") {
                    nextCfg = {
                      ...cfg,
                      flylines: [
                        ...cfg.flylines,
                        {
                          id: `fl-${idSuffix}`,
                          name: `飞线 ${cfg.flylines.length + 1}`,
                          from: pts[0]!,
                          to: pts[pts.length - 1]!,
                          color: "#38bdf8",
                          curvature: 0.24,
                          speed: 1,
                        },
                      ],
                    }
                  } else if (activeMap2dPlotTool === "polyline") {
                    nextCfg = {
                      ...cfg,
                      polylines: [
                        ...(cfg.polylines ?? []),
                        {
                          id: `pl-${idSuffix}`,
                          name: `线段 ${(cfg.polylines?.length ?? 0) + 1}`,
                          points: pts,
                          color: "#22d3ee",
                          width: 2.5,
                          pattern: "arrow",
                          speed: 1,
                        },
                      ],
                    }
                  } else if (activeMap2dPlotTool === "polygon" && pts.length >= 3) {
                    nextCfg = {
                      ...cfg,
                      shapes: [
                        ...(cfg.shapes ?? []),
                        {
                          id: `sh-${idSuffix}`,
                          name: `多边形 ${(cfg.shapes?.length ?? 0) + 1}`,
                          kind: "polygon",
                          points: pts,
                          fillColor: "#38bdf833",
                          strokeColor: "#38bdf8",
                          strokeWidth: 1.8,
                        },
                      ],
                    }
                  } else if (activeMap2dPlotTool === "military") {
                    nextCfg = {
                      ...cfg,
                      militaryPlots: [
                        ...(cfg.militaryPlots ?? []),
                        {
                          id: `mp-${idSuffix}`,
                          name: `军标 ${(cfg.militaryPlots?.length ?? 0) + 1}`,
                          kind: activeMap2dMilitaryKind,
                          points: pts,
                          fillColor: "#ef444455",
                          strokeColor: "#f87171",
                          animate: true,
                        },
                      ],
                    }
                  } else if (activeMap2dPlotTool === "path-anim") {
                    nextCfg = {
                      ...cfg,
                      pathAnimations: [
                        ...(cfg.pathAnimations ?? []),
                        {
                          id: `pa-${idSuffix}`,
                          name: `轨迹 ${(cfg.pathAnimations?.length ?? 0) + 1}`,
                          points: pts,
                          showTrack: true,
                          loopPlay: true,
                          speed: 1,
                          color: "#facc15",
                        },
                      ],
                    }
                  }
                  cb.updateLayer(editingMap2dId, {
                    widgetConfig: writeWhaleMap2dConfigPatch(target.widgetConfig, nextCfg),
                  })
                }
                setMap2dDraftPoints([])
                setActiveMap2dPlotTool("select")
              }}
              onCommitMap2dMultiVertex={(layerId, tool, points) => {
                const cb = makeChartInteractionCallbacks()
                const target = cb.getLayer(layerId)
                if (target && tool === "flyline" && points.length >= 2) {
                  const cfg = readWhaleMap2dConfig(target)
                  cb.updateLayer(layerId, {
                    widgetConfig: writeWhaleMap2dConfigPatch(target.widgetConfig, {
                      ...cfg,
                      flylines: [
                        ...cfg.flylines,
                        {
                          id: `fl-${Date.now().toString(36)}`,
                          name: `飞线 ${cfg.flylines.length + 1}`,
                          from: points[0]!,
                          to: points[1]!,
                          color: "#38bdf8",
                          curvature: 0.24,
                          speed: 1,
                        },
                      ],
                    }),
                  })
                }
                setMap2dDraftPoints([])
              }}
              onExitMap2dEdit={() => {
                setEditingMap2dId(null)
                setSelectedMap2dTarget(null)
                setLiveMap2dCamera(null)
                setActiveMap2dPlotTool("select")
                setMap2dDraftPoints([])
                engineHostRef.current?.map2dSetEditingLayer("")
              }}
              onSelectMap2dPlotTool={(tool) => {
                setActiveMap2dPlotTool(tool)
                setMap2dDraftPoints([])
              }}
              onSelectMap2dRegion={(layerId, adcode, name) => {
                const cb = makeChartInteractionCallbacks()
                const target = cb.getLayer(layerId)
                if (target) {
                  const cfg = readWhaleMap2dConfig(target)
                  const nextCfg = {
                    ...cfg,
                    activeAdcode: adcode,
                    activeAdcodeName: name.trim() || undefined,
                    focusedCenter: undefined,
                  }
                  cb.updateLayer(layerId, {
                    widgetConfig: writeWhaleMap2dConfigPatch(target.widgetConfig, nextCfg),
                  })
                }
                engineHostRef.current?.map2dDrillTo(layerId, adcode, name)
              }}
              onMap2dEvent={(layerId, payload) => {
                if (payload.event === "drillChanged" && typeof payload.adcode === "string") {
                  const cb = makeChartInteractionCallbacks()
                  const target = cb.getLayer(layerId)
                  if (target) {
                    const cfg = readWhaleMap2dConfig(target)
                    const nextName =
                      typeof payload.name === "string" && payload.name.trim()
                        ? payload.name.trim()
                        : undefined
                    if (
                      cfg.activeAdcode !== payload.adcode ||
                      (nextName !== undefined && cfg.activeAdcodeName !== nextName)
                    ) {
                      cb.updateLayer(layerId, {
                        widgetConfig: writeWhaleMap2dConfigPatch(target.widgetConfig, {
                          ...cfg,
                          activeAdcode: payload.adcode,
                          activeAdcodeName: nextName,
                        }),
                      })
                    }
                  }
                  const evName = map2dDrillTrackerRef.current.onDrillChanged(
                    layerId,
                    typeof payload.depth === "number" ? payload.depth : 0,
                  )
                  if (evName) {
                    editLuaBridgeRef.current?.dispatchElementEvent(layerId, evName, payload)
                  }
                  const mapTriggers = resolveMap2dInteractionTriggers(payload, evName)
                  if (preview && mapTriggers.length > 0) {
                    for (const trig of mapTriggers) {
                      runPreviewMapTrigger(layerId, trig, payload)
                    }
                  }
                  const targetForLink = cb.getLayer(layerId)
                  const linkName = typeof payload.name === "string" ? payload.name.trim() : ""
                  if (targetForLink?.widgetConfig?.linkageOut) {
                    const mCfg = readWhaleMap2dConfig(targetForLink)
                    const depth = typeof payload.depth === "number" ? payload.depth : 0
                    const binding = resolveMap2dLinkageBindingForDrill(depth, mCfg.dataBindings)
                    if (!binding || !linkName) {
                      setLinkageSelections((prev) => prev.filter((s) => s.sourceLayerId !== layerId))
                    } else {
                      setLinkageSelections((prev) => [
                        ...prev.filter((s) => s.sourceLayerId !== layerId),
                        {
                          sourceLayerId: layerId,
                          sourceMode: binding.publicSourceId ? "public" : "local",
                          ...(binding.publicSourceId ? { publicSourceId: binding.publicSourceId } : {}),
                          ...(binding.publicTableId ? { publicTableId: binding.publicTableId } : {}),
                          categoryField: binding.field,
                          categoryValue: linkName,
                        },
                      ])
                    }
                  }
                } else if (payload.event === "backClicked") {
                  map2dDrillTrackerRef.current.armBackDrillUp(layerId)
                } else if (payload.event === "regionSelected") {
                  editLuaBridgeRef.current?.dispatchElementEvent(layerId, "map-region-click", payload)
                  if (preview) {
                    for (const trig of resolveMap2dInteractionTriggers(payload)) {
                      runPreviewMapTrigger(layerId, trig, payload)
                    }
                  }
                  const targetForLink = makeChartInteractionCallbacks().getLayer(layerId)
                  const regionName = typeof payload.name === "string" ? payload.name.trim() : ""
                  if (targetForLink?.widgetConfig?.linkageOut) {
                    if (!regionName) {
                      setLinkageSelections((prev) => prev.filter((s) => s.sourceLayerId !== layerId))
                    } else {
                      const mCfg = readWhaleMap2dConfig(targetForLink)
                      const binding = resolveMap2dLinkageBindingForRegion(
                        mCfg.activeAdcode,
                        mCfg.dataBindings,
                      )
                      setLinkageSelections((prev) => [
                        ...prev.filter((s) => s.sourceLayerId !== layerId),
                        {
                          sourceLayerId: layerId,
                          sourceMode: binding.publicSourceId ? "public" : "local",
                          ...(binding.publicSourceId ? { publicSourceId: binding.publicSourceId } : {}),
                          ...(binding.publicTableId ? { publicTableId: binding.publicTableId } : {}),
                          categoryField: binding.field,
                          categoryValue: regionName,
                        },
                      ])
                    }
                  }
                } else if (payload.event === "markerClicked") {
                  if (preview) {
                    for (const trig of resolveMap2dInteractionTriggers(payload)) {
                      runPreviewMapTrigger(layerId, trig, payload)
                    }
                  }
                  if (activeEditingMap2dId === layerId) {
                    const markerId =
                      typeof payload.markerId === "string"
                        ? payload.markerId
                        : typeof payload.marker_id === "string"
                          ? payload.marker_id
                          : ""
                    if (markerId) {
                      setSelectedMap2dTarget({ kind: "marker", id: markerId })
                    }
                  }
                  editLuaBridgeRef.current?.dispatchElementEvent(layerId, "map-marker-click", payload)
                } else if (payload.event === "elementClicked") {
                  if (preview) {
                    for (const trig of resolveMap2dInteractionTriggers(payload)) {
                      runPreviewMapTrigger(layerId, trig, payload)
                    }
                  }
                  if (activeEditingMap2dId === layerId) {
                    const elementId =
                      typeof payload.elementId === "string"
                        ? payload.elementId
                        : typeof payload.element_id === "string"
                          ? payload.element_id
                          : ""
                    if (elementId) {
                      setSelectedMap2dTarget({ kind: "element", id: elementId })
                    }
                  }
                  editLuaBridgeRef.current?.dispatchElementEvent(layerId, "map-element-click", payload)
                } else if (payload.event === "cameraChanged") {
                  const rawCenter = payload.center
                  const rawZoom = payload.zoom
                  if (
                    Array.isArray(rawCenter) &&
                    rawCenter.length >= 2 &&
                    typeof rawCenter[0] === "number" &&
                    typeof rawCenter[1] === "number" &&
                    typeof rawZoom === "number" &&
                    Number.isFinite(rawCenter[0]) &&
                    Number.isFinite(rawCenter[1]) &&
                    Number.isFinite(rawZoom)
                  ) {
                    const lon = rawCenter[0]
                    const lat = rawCenter[1]
                    const zoom = rawZoom
                    setLiveMap2dCamera((prev) =>
                      prev &&
                      prev.layerId === layerId &&
                      Math.abs(prev.zoom - zoom) < 0.005 &&
                      Math.abs(prev.center[0] - lon) < 0.002 &&
                      Math.abs(prev.center[1] - lat) < 0.002
                        ? prev
                        : { layerId, center: [lon, lat], zoom },
                    )
                  }
                }
              }}
              onOpenMap2dImageryImport={() => {
                if (editingMap2dId) setMap2dImageryDialogTargetId(editingMap2dId)
              }}
              onLayerSelected3d={({ nodeId, ids }) => {
                if (!isTwinEditMode) return
                if (nodeId === "__sky__" || ids[0] === "__sky__") {
                  setSelectedTwinTarget({ kind: "sky" })
                  selectIds([])
                  return
                }
                const rawHitId = nodeId || ids[0]
                if (rawHitId) {
                  const matchedCamId = rawHitId.startsWith("__cam__:")
                    ? rawHitId.slice("__cam__:".length)
                    : (scene.cameras ?? []).some((c) => c.id === rawHitId)
                      ? rawHitId
                      : undefined
                  if (matchedCamId) {
                    setSelectedTwinTarget({ kind: "camera", id: matchedCamId })
                    selectIds([])
                    return
                  }
                }
                if (nodeId) {
                  setSelectedTwinTarget({ kind: "node", id: nodeId })
                } else if (ids[0]) {
                  setSelectedTwinTarget(
                    scene.cuboids.some((c) => c.id === ids[0])
                      ? { kind: "cuboid", id: ids[0] }
                      : { kind: "node", id: ids[0] },
                  )
                }
                if (ids.length > 0) {
                  selectIds(enforceMap3dExclusiveSelection(ids, scene.nodes ?? []))
                }
              }}
              onSwitchCamera={(cameraId, presetId, durationSec, easing) => {
                const host = engineHostRef.current
                if (!host) return
                if (presetId) {
                  host.flyToCameraPreset(cameraId, presetId, durationSec ?? 0.8, easing)
                } else if (cameraId) {
                  host.setActiveCamera(cameraId)
                }
              }}
              onMarkerAction={(action, nodeId, markerKey, durationSec) => {
                const host = engineHostRef.current
                if (!host) return
                const activeSceneIs3d = preview
                  ? viewportTarget.scene.view === "scene"
                  : isTwinEditMode
                const slotId = activeSceneIs3d ? "" : nodeId
                const markerId =
                  action === "deselect-marker" ? (markerKey ?? "") : (markerKey || nodeId)
                if (action === "select-marker") {
                  host.selectMarker?.(slotId, markerId)
                } else if (action === "deselect-marker") {
                  host.deselectMarker?.(slotId, markerId)
                } else if (action === "switch-marker-view") {
                  host.focusMarkerView?.(slotId, markerId, durationSec)
                }
              }}
              onPlottingDiagnostic={(diag) => {
                setPlottingDiagnostics((prev) => [...prev.slice(-19), diag])
                appendLog(
                  "system",
                  "warn",
                  diag.message || `标绘诊断 (${diag.nodeId}): code=${diag.code}`,
                )
              }}
              onFxDiagnostic={(diag: {
                layerId: string
                nodeId: string
                code: FxDiagnosticCode
                message: string
              }) => {
                const msg = formatFxDiagnosticMessage(diag.code, diag.message)
                if (!msg) return
                showToast(msg)
                appendLog("system", "warn", msg)
              }}
              onUpdateParam={(key, value) => {
                makeChartInteractionCallbacks().updateParam(key, value)
              }}
              onRefreshData={() => {
                void refreshData()
              }}
              onNavigateBoard={(boardId) => {
                makeChartInteractionCallbacks().navigateBoard(boardId)
              }}
              onDrillUpMap3d={(rootNode, targetIndex) => {
                void handleDrillUpMap3d(rootNode, targetIndex)
              }}
              activeRole={resolvedRole}
              foreboard={
                isTwinEditMode
                  ? twinEditPopupForeboard
                  : resolvedRole === "board"
                    ? foreboard
                    : resolvedRole === "back"
                      ? active
                      : null
              }
              backboard={
                isTwinEditMode
                  ? null
                  : resolvedRole === "board"
                    ? backboard
                    : resolvedRole === "fore"
                      ? active
                      : null
              }
              selectedIndex={selectedIndex >= 0 ? selectedIndex : undefined}
              selectedIds={selectedIds}
              widthPx={boardSettings.widthPx}
              heightPx={boardSettings.heightPx}
              zoom={zoom}
              grid={showGrid}
              rulers={rulers}
              guidesVisible={guidesVisible}
              guidesLocked={guidesLocked}
              customGuides={customGuides}
              disabled={pending !== null}
              canvasRef={canvasRef}
              isTwinEditMode={isTwinEditMode}
              componentDrawerOpen={componentDrawerOpen}
              twinEditName={editingTwinLayer?.name}
              activeBrushMode={activeTwinBrushTarget?.brushKind ?? null}
              onTwinBrushPaintAt={(worldCenter, points, brushOpts) => {
                if (!activeTwinBrushTarget) return
                let historyLabel = "绘制材质笔触"
                if (activeTwinBrushTarget.brushKind === "vegetationBrush") {
                  historyLabel = "绘制植被实例"
                } else if (activeTwinBrushTarget.brushKind === "terrainSculpt") {
                  if (activeTwinBrushTarget.brushPropsNodeId) {
                    historyLabel = "绘制地形材质层"
                  } else {
                    const targetNode = (scene.nodes ?? []).find(
                      (n) => n.id === activeTwinBrushTarget.nodeId,
                    )
                    const action = resolveEffectiveTerrainSculptAction(
                      resolveTerrainSculptMode(targetNode?.props),
                      brushOpts,
                    )
                    const actionLabelMap: Record<typeof action, string> = {
                      raise: "地形隆起雕刻",
                      lower: "地形下凹雕刻",
                      smooth: "地形平滑",
                      flatten: "地形压平",
                      flattenZero: "地形压平归零",
                      holeCarve: "地形挖洞透空",
                      holeRestore: "填补地形洞口",
                    }
                    historyLabel = actionLabelMap[action]
                  }
                }
                replaceScene(
                  (current) =>
                    applyTwinBrushPaintToScene(
                      current,
                      activeTwinBrushTarget,
                      worldCenter,
                      points,
                      brushOpts,
                    ),
                  historyLabel,
                )
              }}
              terrainPickingActive={Boolean(activeTerrainEditTarget)}
              onTerrainVertexPick={(worldCenter) => {
                if (!activeTerrainEditTarget) return
                const pt: [number, number, number] = [
                  Number(worldCenter[0].toFixed(2)),
                  0,
                  Number(worldCenter[2].toFixed(2)),
                ]
                replaceScene((current) => {
                  const matchedNode = activeTerrainEditTarget.nodeId
                    ? (current.nodes ?? []).find((n) => n.id === activeTerrainEditTarget.nodeId)
                    : undefined
                  const matchedCuboid = activeTerrainEditTarget.layerId
                    ? current.cuboids.find((c) => c.id === activeTerrainEditTarget.layerId)
                    : undefined
                  const rawProps = matchedNode?.props ?? matchedCuboid?.nodeExt ?? {}
                  const rawZones = Array.isArray(rawProps.flattenZones ?? rawProps["flatten-zones"])
                    ? ((rawProps.flattenZones ?? rawProps["flatten-zones"]) as Array<{
                        id?: string
                        name?: string
                        polygon?: unknown[]
                        heightOffset?: number
                      }>)
                    : []
                  const nextZones =
                    rawZones.length === 0
                      ? [
                          {
                            id: "flatten-1",
                            name: "压平区域 1",
                            polygon: [pt],
                            heightOffset: 0,
                          },
                        ]
                      : rawZones.map((z, idx) => {
                          const isLast = idx === rawZones.length - 1
                          const poly = Array.isArray(z.polygon) ? z.polygon : []
                          if (poly.length < 3 || isLast) {
                            if (poly.length < 3) {
                              return { ...z, polygon: [...poly, pt] }
                            }
                          }
                          return z
                        })
                  return {
                    ...current,
                    ...(matchedCuboid
                      ? {
                          cuboids: current.cuboids.map((c) =>
                            c.id === matchedCuboid.id
                              ? { ...c, nodeExt: { ...c.nodeExt, flattenZones: nextZones } }
                              : c,
                          ),
                        }
                      : {}),
                    ...(matchedNode
                      ? {
                          nodes: (current.nodes ?? []).map((n) =>
                            n.id === matchedNode.id
                              ? { ...n, props: { ...n.props, flattenZones: nextZones } }
                              : n,
                          ),
                        }
                      : {}),
                  }
                }, "添加地形压平顶点")
              }}
              selectedIsWhaleTwin={!isTwinEditMode && Boolean(selected && isWhaleTwinLayer(selected))}
              selectedTwinTarget={isTwinEditMode ? selectedTwinTarget : null}
              activeMaterialPaint={isTwinEditMode ? activeMaterialPaint : null}
              onPaintMaterialAtNode={(nodeId, matId) => applyMaterialToTwinTarget(matId, nodeId)}
              onExitMaterialPaint={() => setActiveMaterialPaint(null)}
              surfaceAuthoring={surfaceAuthoring}
              onUpdateSurfaceAuthoring={applySurfaceAuthoringUpdate}
              onCancelSurfaceAuthoring={() => {
                cancelActiveSurfaceAuthoring()
              }}
              onCommitSurfaceAuthoring={commitSurfaceAuthoring}
              onTwin3dFxAction={(action, rule) => {
                replaceScene((current) => {
                  const res = applyTwin3dFxActionToBoardScene(current, action, {
                    target: rule.target ?? "",
                    ...(rule.actionPayload !== undefined
                      ? { actionPayload: rule.actionPayload }
                      : {}),
                  })
                  return res.changed ? res.scene : current
                }, `执行三维动作 ${action}`)
              }}
              onStartSurfaceAuthoring={startSurfaceAuthoringForNode}
              onSurfacePointPick={(worldPos) => {
                if (!surfaceAuthoring) return
                applySurfaceAuthoringUpdate(appendSurfaceAuthoringPoint(surfaceAuthoring, worldPos))
              }}
              plottingAuthoring={plottingAuthoring}
              onUpdatePlottingAuthoring={(next) => {
                setPlottingAuthoring(next)
                if (!next && plottingAuthoring?.targetNodeId) {
                  selectTwinTarget({ kind: "node", id: plottingAuthoring.targetNodeId })
                }
              }}
              onCommitPlottingAuthoring={commitPlottingAuthoring}
              onStartPlottingAuthoring={startPlottingAuthoringForNode}
              onPlottingPointPick={handlePlottingPointPick}
              onPlottingHoverPreview={handlePlottingHoverPreview}
              onPlottingControlHandleDrag={handlePlottingControlHandleDrag}
              onPlottingMidpointInsert={handlePlottingMidpointInsert}
              pathAuthoring={isTwinEditMode ? pathAuthoring : null}
              onUpdatePathAuthoring={handleUpdatePathAuthoring}
              onCancelPathAuthoring={cancelActivePathAuthoring}
              onCommitPathAuthoring={commitActivePathAuthoring}
              onDraftUpdatePathOffset={handleDraftUpdatePathOffset}
              particleAuthoring={isTwinEditMode ? particleAuthoring : null}
              onUpdateParticleAuthoring={setParticleAuthoring}
              onParticlePointPick={(worldPos) => {
                if (!particleAuthoring) return
                const pt: [number, number, number] = [worldPos[0], worldPos[1], worldPos[2]]
                const childIdSeed = newObjectId()
                const createdChildId = `node-${childIdSeed}`
                let createdName = "自由粒子"
                replaceScene((current) => {
                  const manager = (current.nodes ?? []).find(
                    (n) => n.id === particleAuthoring.managerId,
                  )
                  if (!manager) return current
                  const childRes = createChildParticleNode({
                    parentManager: manager,
                    scene: current,
                    center: pt,
                    size: [1.2, 1.2, 1.2],
                    makeId: () => childIdSeed,
                    buildLayer: ({ id, name: lName, center: lCenter, size: lSize, nodeExt }) => ({
                      id,
                      name: lName,
                      category: "3d",
                      center: lCenter,
                      size: lSize,
                      color: [1, 0.72, 0.28],
                      nodeKind: "particleSystem",
                      nodeExt,
                    }),
                  })
                  createdName = childRes.childNode.name
                  return childRes.nextScene
                }, "放置自由粒子")
                setSelectedTwinTarget({ kind: "node", id: createdChildId })
                showToast(`已放置「${createdName}」`)
              }}
              onUpdateTwinScene={handleUpdateTwinScene}
              onPathPointPick={(worldPos) => {
                if (!pathAuthoring) return
                const activePathNode =
                  pathAuthoring.kind === "node"
                    ? (scene.nodes ?? []).find((n) => n.id === pathAuthoring.id)
                    : undefined
                const rawOff = activePathNode?.props?.offset
                const off: [number, number, number] =
                  Array.isArray(rawOff) && rawOff.length >= 3
                    ? [Number(rawOff[0]) || 0, Number(rawOff[1]) || 0, Number(rawOff[2]) || 0]
                    : [0, 0, 0]
                const pt: [number, number, number] =
                  pathAuthoring.kind === "node"
                    ? [worldPos[0] - off[0], worldPos[1] - off[1], worldPos[2] - off[2]]
                    : [worldPos[0], worldPos[1], worldPos[2]]
                const nextWaypoints = [...pathAuthoring.waypoints, pt]
                const nextAuthoring: PathAuthoringState = {
                  ...pathAuthoring,
                  waypoints: nextWaypoints,
                }
                setPathAuthoring(nextAuthoring)
                const applyPointUpdate = (prev: TwinSceneDocument): TwinSceneDocument => {
                  if (nextAuthoring.kind === "walk-camera") {
                    return {
                      ...prev,
                      cameras: (prev.cameras ?? []).map((c) =>
                        c.id === nextAuthoring.id ? { ...c, walkPath: nextWaypoints } : c,
                      ),
                    }
                  }
                  return {
                    ...prev,
                    nodes: (prev.nodes ?? []).map((n) =>
                      n.id === nextAuthoring.id
                        ? {
                            ...n,
                            props: {
                              ...n.props,
                              ...(n.kind === "pathAnimation"
                                ? syncPathAnimationFramesOnWaypointsChange(n.props, nextWaypoints)
                                : { waypoints: nextWaypoints }),
                            },
                          }
                        : n,
                    ),
                  }
                }
                if (pathAnimPreDraftRef.current?.pathId === nextAuthoring.id) {
                  replaceSceneWithoutHistory((current) => {
                    const nextDoc = applyPointUpdate({
                      schemaVersion: 2,
                      ...current,
                    } as TwinSceneDocument)
                    return {
                      ...current,
                      cameras: nextDoc.cameras,
                      nodes: nextDoc.nodes,
                    }
                  })
                } else {
                  handleUpdateTwinScene(applyPointUpdate, "添加路径点")
                }
              }}
              onAddShallowWaterProducer={handleAddShallowWaterProducer}
              onPatchSelectedSurfaceProps={handlePatchSelectedSurfaceProps}
              onPatchSurfaceNodeById={handlePatchSurfaceNodeById}
              onEnterTwin3D={enterTwin3D}
              onExitTwin3D={exitTwin3D}
              debugHudOpen={debugHudOpen}
              onToggleDebugHud={() => setDebugHudOpen((open) => !open)}
              onLight3dChoice={(enableLight3d) => {
                const nextMode = enableLight3d ? "on" : "off"
                if (isTwinEditMode) {
                  replaceScene(
                    (current) => ({
                      ...current,
                      sceneSettings: {
                        ...(current.sceneSettings ?? createDefaultTwinSceneSettings()),
                        light3d: {
                          ...(current.sceneSettings?.light3d ?? createDefaultTwinSceneSettings().light3d),
                          mode: nextMode,
                        },
                      },
                    }),
                    enableLight3d ? "启用轻 3D 模式" : "切换为完整 3D 模式",
                  )
                } else {
                  const twinLayer = findTargetWhaleTwin()
                  if (twinLayer?.twinScene) {
                    const baseSettings = twinLayer.twinScene.sceneSettings ?? createDefaultTwinSceneSettings()
                    updateLayer(
                      twinLayer.id,
                      {
                        twinScene: {
                          ...twinLayer.twinScene,
                          sceneSettings: {
                            ...baseSettings,
                            light3d: {
                              ...baseSettings.light3d,
                              mode: nextMode,
                            },
                          },
                        },
                      },
                      enableLight3d ? "启用轻 3D 模式" : "切换为完整 3D 模式",
                    )
                  }
                }
              }}
              onSelect={selectLayer}
              onSelectIds={selectIds}
              onMoveLayer={(id, center) => updateLayer(id, { center }, "移动组件")}
              onMultiMoveLayers={handleMultiMoveLayers}
              onResizeLayer={resizeLayer}
              onAltCloneLayer={handleAltCloneLayer}
              modelTransformGizmoMode={modelTransformGizmo}
              onModelTransformGizmoModeChange={setModelTransformGizmo}
              modelViewportToolMode={modelViewportTool}
              onModelViewportToolModeChange={setModelViewportTool}
              libraryPlacementOptions={libraryPlacementOptions}
              onLibraryPlacementOptionsChange={setLibraryPlacementOptions}
              onUndoLastLibraryPiece={handleUndoLastLibraryPiece}
              draggingPresetPreview={draggingPresetPreview}
              onDropModelFiles={(files) => {
                setReplaceModelTargetNodeId(null)
                setPendingImportFiles(files)
                setModelImportDialogOpen(true)
              }}
              activeModelPathId={
                activeModelPathId &&
                selectedTwinTarget?.kind === "node" &&
                selectedTwinTarget.id === activeModelPathId
                  ? activeModelPathId
                  : null
              }
              onCreateModelPath={handleCreateModelPath}
              onStartEditModelPath={handleStartEditModelPath}
              onPatchModelNodeProps={(nodeId, patch, label = "更新模型属性", syncPath = false) => {
                const seed = newObjectId()
                const applyPatch = (current: EditableScene): EditableScene => {
                  const updated: EditableScene = {
                    ...current,
                    nodes: (current.nodes ?? []).map((n) =>
                      n.id === nodeId ? { ...n, props: { ...n.props, ...patch } } : n,
                    ),
                    cuboids: current.cuboids.map((c) => {
                      const paired = (current.nodes ?? []).find(
                        (n) => n.id === nodeId && n.props?.sourceLayerId === c.id,
                      )
                      return paired || c.id === nodeId
                        ? { ...c, nodeExt: { ...c.nodeExt, ...patch } }
                        : c
                    }),
                  }
                  if (syncPath) {
                    let seq = 0
                    return syncModelPathChildren(updated, nodeId, () => `${seed}-${++seq}`)
                  }
                  return updated
                }
                if (
                  (!syncPath && isTransientModelBrushPropPatch(patch)) ||
                  modelPathPreDraftRef.current?.pathId === nodeId
                ) {
                  replaceSceneWithoutHistory(applyPatch)
                } else {
                  replaceScene(applyPatch, label)
                }
              }}
              onFinishModelPath={finishModelPath}
              onCancelModelGroundPick={() => {
                cancelModelPlacement()
              }}
              modelGroundPickActive={
                isTwinEditMode &&
                ((modelViewportTool === "library-add" && Boolean(activeLibraryManagerNode)) ||
                  modelViewportTool === "library-path" ||
                  modelViewportTool === "vegetation-path" ||
                  Boolean(
                    activeModelPathId &&
                      selectedTwinTarget?.kind === "node" &&
                      selectedTwinTarget.id === activeModelPathId,
                  ))
              }
              onModelGroundPick={(worldPos) => {
                const seed = newObjectId()
                const livePathId =
                  activeModelPathId &&
                  selectedTwinTarget?.kind === "node" &&
                  selectedTwinTarget.id === activeModelPathId
                    ? activeModelPathId
                    : null
                if (livePathId) {
                  const pt: [number, number, number] = [
                    Number(worldPos[0].toFixed(2)),
                    Number((worldPos[1] ?? 0).toFixed(2)),
                    Number(worldPos[2].toFixed(2)),
                  ]
                  const appendWaypoint = (current: EditableScene): EditableScene => {
                    const nextNodes = (current.nodes ?? []).map((n) => {
                      if (n.id !== livePathId) return n
                      const prevPts = Array.isArray(n.props?.points)
                        ? (n.props.points as [number, number, number][])
                        : []
                      return {
                        ...n,
                        props: { ...n.props, points: [...prevPts, pt] },
                      }
                    })
                    let seq = 0
                    return syncModelPathChildren(
                      { ...current, nodes: nextNodes },
                      livePathId,
                      () => `${seed}-${++seq}`,
                    )
                  }
                  if (modelPathPreDraftRef.current?.pathId === livePathId) {
                    replaceSceneWithoutHistory(appendWaypoint)
                  } else {
                    replaceScene(appendWaypoint, "添加模型路径点")
                  }
                  return
                }
                if (modelViewportTool === "library-add") {
                  const manager = activeLibraryManagerNode
                  if (manager) {
                    const defSize: [number, number, number] =
                      Array.isArray(manager.props?.defaultSize) &&
                      manager.props.defaultSize.length >= 3
                        ? [
                            Number(manager.props.defaultSize[0]) || 1.8,
                            Number(manager.props.defaultSize[1]) || 3,
                            Number(manager.props.defaultSize[2]) || 1.8,
                          ]
                        : [1.8, 3, 1.8]
                    const originAtBase = manager.props?.originAtBase === true
                    const nextTransform = resolveNextLibraryPlacementTransform({
                      worldPos: [worldPos[0], worldPos[1], worldPos[2]],
                      defaultSize: defSize,
                      originAtBase,
                      options: libraryPlacementOptions,
                    })
                    replaceScene((current) => {
                      let seq = 0
                      return addLibraryModelPieceAt({
                        scene: current,
                        managerId: manager.id,
                        position: nextTransform.position,
                        rotationDeg: nextTransform.rotationDeg,
                        scale: nextTransform.scale,
                        makeId: () => `${seed}-${++seq}`,
                      }).nextScene
                    }, `放置库模型「${manager.name}」`)
                  }
                }
              }}
              onModelPathPointDrag={(pathNodeId, pointIndex, worldPos, commit) => {
                const seed = newObjectId()
                const nextPt: [number, number, number] = [
                  Number(worldPos[0].toFixed(2)),
                  Number((worldPos[1] ?? 0).toFixed(2)),
                  Number(worldPos[2].toFixed(2)),
                ]
                const mutate = (current: EditableScene): EditableScene => {
                  const nextNodes = (current.nodes ?? []).map((n) => {
                    if (n.id !== pathNodeId) return n
                    const prevPts = Array.isArray(n.props?.points)
                      ? [...(n.props.points as [number, number, number][])]
                      : Array.isArray(n.props?.waypoints)
                        ? [...(n.props.waypoints as [number, number, number][])]
                        : []
                    if (pointIndex < 0 || pointIndex >= prevPts.length) return n
                    prevPts[pointIndex] = nextPt
                    return { ...n, props: { ...n.props, points: prevPts, waypoints: prevPts } }
                  })
                  let seq = 0
                  return syncModelPathChildren(
                    { ...current, nodes: nextNodes },
                    pathNodeId,
                    () => `${seed}-${++seq}`,
                  )
                }
                if (commit) {
                  if (modelPathPreDraftRef.current?.pathId === pathNodeId) {
                    replaceSceneWithoutHistory(mutate)
                  } else {
                    replaceScene(mutate, "调整模型路径控制点")
                  }
                } else {
                  previewSceneTransient(mutate)
                }
              }}
              onModelPathPointInsert={(pathNodeId, afterIndex, worldPos) => {
                const seed = newObjectId()
                const nextPt: [number, number, number] = [
                  Number(worldPos[0].toFixed(2)),
                  Number((worldPos[1] ?? 0).toFixed(2)),
                  Number(worldPos[2].toFixed(2)),
                ]
                const mutate = (current: EditableScene): EditableScene => {
                  const nextNodes = (current.nodes ?? []).map((n) => {
                    if (n.id !== pathNodeId) return n
                    const prevPts = Array.isArray(n.props?.points)
                      ? [...(n.props.points as [number, number, number][])]
                      : Array.isArray(n.props?.waypoints)
                        ? [...(n.props.waypoints as [number, number, number][])]
                        : []
                    const insertAt = Math.max(0, Math.min(prevPts.length, afterIndex + 1))
                    prevPts.splice(insertAt, 0, nextPt)
                    return { ...n, props: { ...n.props, points: prevPts, waypoints: prevPts } }
                  })
                  let seq = 0
                  return syncModelPathChildren(
                    { ...current, nodes: nextNodes },
                    pathNodeId,
                    () => `${seed}-${++seq}`,
                  )
                }
                if (modelPathPreDraftRef.current?.pathId === pathNodeId) {
                  replaceSceneWithoutHistory(mutate)
                } else {
                  replaceScene(mutate, "插入模型路径点")
                }
              }}
              onModelPathPointRemove={(pathNodeId, pointIndex) => {
                const seed = newObjectId()
                const mutate = (current: EditableScene): EditableScene => {
                  const nextNodes = (current.nodes ?? []).map((n) => {
                    if (n.id !== pathNodeId) return n
                    const prevPts = Array.isArray(n.props?.points)
                      ? [...(n.props.points as [number, number, number][])]
                      : Array.isArray(n.props?.waypoints)
                        ? [...(n.props.waypoints as [number, number, number][])]
                        : []
                    if (prevPts.length <= 2 || pointIndex < 0 || pointIndex >= prevPts.length) {
                      return n
                    }
                    prevPts.splice(pointIndex, 1)
                    return { ...n, props: { ...n.props, points: prevPts, waypoints: prevPts } }
                  })
                  let seq = 0
                  return syncModelPathChildren(
                    { ...current, nodes: nextNodes },
                    pathNodeId,
                    () => `${seed}-${++seq}`,
                  )
                }
                if (modelPathPreDraftRef.current?.pathId === pathNodeId) {
                  replaceSceneWithoutHistory(mutate)
                } else {
                  replaceScene(mutate, "删除模型路径点")
                }
              }}
              onLiveTransform={setLiveTransform}
              onCameraChange={handleCameraChange}
              onEmbeddedCameraChange={handleEmbeddedCameraChange}
              onTelemetry={setEngineTelemetry}
              onStationTool={isTwinEditMode && !editingTwinLayer?.locked ? openStationTool : undefined}
              stationPipe={isTwinEditMode && stationPipeDraft ? {
                planeY: stationPipeDraft.planeY, picking: stationPipeDraft.picking,
                activeId: stationPipeDraft.runId, paths: pipeDraftScenePoints(stationPipeDraft, scene.nodes ?? []),
                onPoint: point => addStationPipePoint(point),
              } : undefined}
              stationPanel={isTwinEditMode && stationPipeDraft && <StationPipePanel draft={stationPipeDraft} nodes={scene.nodes ?? []}
                update={patch => setStationPipeDraft(draft => draft && { ...draft, ...patch })}
                patchRun={patch => setStationPipeDraft(draft => draft && updatePipeRun(draft, patch))}
                append={addStationPipePoint}
                branch={() => setStationPipeDraft(draft => {
                  if (!draft) return draft
                  const parent = activePipeRun(draft)
                  if (!parent || parent.points.length < 2) return draft
                  const id = newObjectId()
                  const run = newPipeRun(id, "支线 " + draft.network.runs.length, parent)
                  return { ...draft, runId: id, attachTo: parent.id, picking: true, error: undefined,
                    network: { ...draft.network, runs: [...draft.network.runs, run] },
                  }
                })}
                finish={saveStationPipe} close={() => setStationPipeDraft(null)} />}
              onDropPresetAt={dropPresetAt}
              onDropKitAt={handleDropKitAt}
              onZoomChange={setZoom}
              onFitPercentChange={setFitPercent}
              onToggleRulers={() => setRulers((current) => !current)}
              onToggleGuidesVisible={() => toggleGuidesVisible()}
              onToggleGuidesLocked={() => toggleGuidesLocked()}
              onCustomGuidesChange={handleCustomGuidesChange}
              canPaste={Boolean(clipboard)}
              canGroup={canGroup}
              canUngroup={canUngroup}
              onCopy={copySelected}
              onPaste={pasteClipboard}
              onGroupSelection={handleGroupSelection}
              onUngroupSelection={handleUngroupSelection}
              onLayerOrder={handleLayerOrder}
              onAlign={handleAlign}
              onToggleLock={toggleSelectedLocked}
              onToggleHidden={toggleSelectedHidden}
              onDelete={deleteSelected}
              onFit={() => setZoom("fit")}
              onToggleGrid={() => setGrid(!showGrid)}
              onOpenBackgroundSettings={openBackgroundSettings}
              projectName={name || project.name}
              atCapacity={atCapacity}
              moveTargetBoards={moveTargetBoards}
              copyTargetBoards={copyTargetBoards}
              selectLayerBoards={selectLayerBoards}
              onReloadLayer={handleReloadLayer}
              onRenameLayer={(id, nextName) => updateLayer(id, { name: nextName })}
              onRemoveMany={(ids) => requestDeleteLayers(ids)}
              onBatchUpdateLayers={batchUpdateLayers}
              onReorderLayer={moveLayer}
              onMoveLayersToBoard={handleMoveLayersToBoard}
              onCopyLayersToBoard={handleCopyLayersToBoard}
              onDuplicateLayer={duplicateLayer}
              onCopyLayerInteraction={handleCopyLayerInteraction}
              onCopyLayerStyle={handleCopyLayerStyle}
              onSaveToAssetLibrary={(id) => void saveLayerToAssetLibrary(id)}
              onWrapInGroup={handleWrapInGroup}
              onMoveToGroup={handleMoveToGroup}
              onSelectBoardLayer={handleSelectBoardLayer}
              underlayLayers={
                resolvedRole === "board"
                  ? backboard?.scene.cuboids
                  : resolvedRole === "fore"
                    ? active.scene.cuboids
                    : undefined
              }
              underlayBackground={
                resolvedRole === "board"
                  ? backboard?.scene.background
                  : resolvedRole === "fore"
                    ? (active.scene.background ?? backboard?.scene.background)
                    : undefined
              }
              underlayOpacity={resolvedRole === "board" ? 1 : resolvedRole === "fore" ? 0.45 : undefined}
              overlayLayers={
                resolvedRole === "board"
                  ? foreboard?.scene.cuboids
                  : resolvedRole === "back"
                    ? active.scene.cuboids
                    : undefined
              }
              overlayOpacity={resolvedRole === "board" ? 1 : resolvedRole === "back" ? 0.35 : undefined}
            />
            <BoardTabs
              boards={previewBoards}
              activeId={active.id}
              disabled={pending !== null}
              zoom={zoom}
              fitPercent={fitPercent}
              debugLogs={debugLogs}
              foreboard={serializedForeboard}
              backboard={serializedBackboard}
              activeRole={resolvedRole}
              onSelect={selectBoard}
              onAdd={addBoard}
              onRename={renameBoard}
              onDuplicate={duplicateBoard}
              onDelete={deleteBoard}
              onMove={moveBoard}
              onZoom={setZoom}
              onFocusForeground={selectForeboard}
              onFocusBackground={selectBackboard}
              onCreateForeboard={createForeboard}
              onSelectForeboard={selectForeboard}
              onDeleteForeboard={deleteForeboard}
              onCreateBackboard={createBackboard}
              onSelectBackboard={selectBackboard}
              onDeleteBackboard={deleteBackboard}
              onClearDebugLogs={() => setDebugLogs([])}
              onRunDebugCommand={runDebugCommand}
              onWarnMessage={(msg) => appendLog("system", "warn", msg)}
            />
          </div>

          <button
            type="button"
            aria-label="调整右侧属性面板宽度"
            data-active={activeResizer === "right" || undefined}
            className="editor-resizer border-0 p-0"
            onPointerDown={(event) => startResize("right", event)}
            onPointerMove={moveResize}
            onPointerUp={finishResize}
            onPointerCancel={finishResize}
            onLostPointerCapture={finishResize}
          />

          <div className="h-full min-h-0 min-w-0 shrink-0 overflow-hidden" style={{ width: rightWidth }}>
            <InspectorPanel
              projectId={project.id}
              onSeedBehaviorFile={(relativePath, content) =>
                enqueueMetadataSync((expectedRevision) =>
                  behaviorFilesApi.upsert(project.id, relativePath, { content, expectedRevision }),
                )
              }
              boardId={isTwinEditMode && editingTwinLayer ? `${editingBoard.id}::${editingTwinLayer.id}` : editingBoard.id}
              boardRole={isTwinEditMode ? "board" : resolvedRole}
              boards={boards.map((b) => ({ id: b.id, name: b.name, scene: b.scene }))}
              boardName={isTwinEditMode && editingTwinLayer ? (editingTwinLayer.name ?? "鲸孪生") : editingBoard.name}
              scene={twinUiScene}
              hostLayers={isTwinEditMode ? editingBoard.scene.cuboids : undefined}
              ownerSlotId={isTwinEditMode ? editingTwinLayer?.id : undefined}
              onSaveReading={isTwinEditMode ? handleSaveReading : undefined}
              pickInteractionTarget={(x, y, layersOnly) => {
                const rect = canvasRef.current?.getBoundingClientRect()
                if (!rect || x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return
                return engineHostRef.current?.pickInteractionTarget(x - rect.left, y - rect.top, layersOnly)
              }}
              onOpenStationTour={!isTwinEditMode && boardScene.cuboids.some(layer => layer.twinScene && !layer.locked)
                ? () => openStationTool("tour") : undefined}
              onCommitSceneView={edit => {
                const ruleId = newObjectId()
                replaceScene(current => commitSceneView(current, edit, ruleId),
                  edit.remove ? "删除场景视图" : "绑定场景视图", undefined, { editBoard: true })
              }}
              settings={boardSettings}
              selectedLayer={selected ?? null}
              resolvedLayers={resolvedScene.cuboids}
              activeTab={inspectorTab}
              onTabChange={(tab) => {
                setInspectorTab(tab)
                setFocusSection(null)
              }}
              stateMode={effectiveStateMode}
              onStateModeChange={setStateMode}
              states={states}
              onStatesChange={setStates}
              onSyncStatesToServer={(commit) => {
                if (commit.scope === "component") {
                  const layerPersisted =
                    Boolean(commit.layerId) &&
                    saved.boards.some((b) =>
                      b.scene.cuboids.some((layer) => layer.id === commit.layerId),
                    )
                  if (!layerPersisted) return
                }
                enqueueMetadataSync(
                  (expectedRevision) =>
                    projectStatesApi.commit(project.id, {
                      scope: commit.scope,
                      boardId: commit.boardId,
                      layerId: commit.layerId,
                      expectedRevision,
                      states: commit.states,
                      activeStateId: commit.activeStateId,
                      stateConfigs: commit.stateConfigs,
                      boardStateOverrides: commit.boardStateOverrides,
                      copiedFromByNewId: commit.copiedFromByNewId,
                    }),
                  () => {
                    if (commit.scope === "board") {
                      setSaved((prev) => ({
                        ...prev,
                        states: commit.states,
                        projectSettings: {
                          ...prev.projectSettings,
                          stateConfigs: commit.stateConfigs,
                          ...(commit.boardStateOverrides !== undefined
                            ? { boardStateOverrides: commit.boardStateOverrides }
                            : {}),
                        },
                      }))
                    }
                  },
                )
              }}
              focusSection={focusSection}
              focusSectionKey={focusSectionKey}
              grid={showGrid}
              onGridChange={(enabled) => setGrid(enabled)}
              rulers={rulers}
              onRulersChange={(enabled) => setRulers(enabled)}
              disabled={pending !== null}
              onSelectBoard={() => {
                selectLayer(undefined)
                setFocusSection(null)
              }}
              onSelectLayer={(id) => {
                setSelectedIds([id])
                setLiveTransform(null)
                setFocusSection(null)
              }}
              onConnectPipe={handleConnectPipe}
              onUpdateSettings={updateBoardSettings}
              onBackgroundChange={(background) =>
                replaceScene((current) => ({ ...current, background }), "修改画布背景")
              }
              onUpdateLayer={(id, patch) => {
                if (id === activeEditingMap2dId && patch.widgetConfig) {
                  const prevLayer = scene.cuboids.find((l) => l.id === id)
                  if (prevLayer) {
                    const prevCfg = readWhaleMap2dConfig(prevLayer)
                    const nextCfg = readWhaleMap2dConfig({
                      ...prevLayer,
                      widgetConfig: patch.widgetConfig,
                    })
                    const prevCenter = prevCfg.center ?? [105.95, 36.75]
                    const nextCenter = nextCfg.center ?? [105.95, 36.75]
                    if (
                      prevCfg.zoom !== nextCfg.zoom ||
                      prevCenter[0] !== nextCenter[0] ||
                      prevCenter[1] !== nextCenter[1]
                    ) {
                      setLiveMap2dCamera({
                        layerId: id,
                        center: [nextCenter[0], nextCenter[1]],
                        zoom: nextCfg.zoom,
                      })
                    }
                  }
                }
                updateLayer(id, patch)
              }}
              onRefreshData={refreshData}
              onPreviewInteraction={(layerId, rule) => {
                setPreviewInteraction(rule.action === "open-url" ? undefined : { layerId, rule })
                setPreview(true)
                requestPreviewFullscreen()
              }}
              onCaptureCover={captureBoardCover}
              onCaptureWidgetCover={captureWidgetCover}
              onEnterTwin3D={enterTwin3D}
              editingMap2dId={activeEditingMap2dId}
              selectedMap2dTarget={selectedMap2dTarget}
              liveMap2dCamera={
                liveMap2dCamera && liveMap2dCamera.layerId === activeEditingMap2dId
                  ? { center: liveMap2dCamera.center, zoom: liveMap2dCamera.zoom }
                  : null
              }
              onSelectMap2dTarget={setSelectedMap2dTarget}
              onCaptureMap2dCamera={(layerId) => {
                const raw = engineHostRef.current?.map2dGetCameraJson(layerId)
                if (!raw || raw === "{}") return null
                try {
                  const cam = JSON.parse(raw) as { lon?: number; lat?: number; zoom?: number }
                  if (
                    typeof cam.lon === "number" &&
                    typeof cam.lat === "number" &&
                    typeof cam.zoom === "number"
                  ) {
                    return { center: [cam.lon, cam.lat], zoom: cam.zoom }
                  }
                } catch {
                  return null
                }
                return null
              }}
              onJumpToMap2dPreset={(layerId, center, zoom) => {
                engineHostRef.current?.map2dFlyTo(layerId, center[0], center[1], zoom, 500)
              }}
              onDrillToMap2dRegion={(layerId, adcode, name) => {
                const cb = makeChartInteractionCallbacks()
                const target = cb.getLayer(layerId)
                if (target) {
                  const cfg = readWhaleMap2dConfig(target)
                  cb.updateLayer(layerId, {
                    widgetConfig: writeWhaleMap2dConfigPatch(target.widgetConfig, {
                      ...cfg,
                      activeAdcode: adcode,
                      activeAdcodeName: name.trim() || undefined,
                      focusedCenter: undefined,
                    }),
                  })
                }
                engineHostRef.current?.map2dDrillTo(layerId, adcode, name)
              }}
              onOpenMap2dImageryImport={(layerId) => setMap2dImageryDialogTargetId(layerId)}
              onSelectMap2dTool={(tool) => {
                setActiveMap2dPlotTool(tool)
                setMap2dDraftPoints([])
              }}
              onCameraChange={(camera) => handleCameraChange(camera, true)}
              liveTransform={liveTransform}
              engineTelemetry={engineTelemetry}
              dataSources={effectiveDataSources}
              onDataSourcesChange={applyDataSourcesChange}
              onSyncPublicTableSchema={(
                sourceId,
                tableId,
                columnSchemas,
                columnTypes,
                nextSources,
              ) => {
                enqueueMetadataSync(
                  (expectedRevision) =>
                    projectDataSourcesApi.updateTableSchema(project.id, sourceId, tableId, {
                      expectedRevision,
                      columnSchemas,
                      columnTypes,
                    }),
                  () => {
                    setSaved((prev) => ({
                      ...prev,
                      dataSources: nextSources,
                    }))
                  },
                )
              }}
              projectDataConditions={dataConditions}
              onProjectDataConditionsChange={setDataConditions}
              projectParams={projectSettings.params ?? []}
              boardInteractions={isTwinEditMode ? undefined : interactions}
              onBoardInteractionsChange={isTwinEditMode ? undefined : setInteractions}
              onSyncInteractionsToServer={
                isTwinEditMode
                  ? undefined
                  : (commit) => {
                      if (commit.scope === "component") {
                        const layerPersisted =
                          Boolean(commit.layerId) &&
                          saved.boards.some((b) =>
                            b.scene.cuboids.some((layer) => layer.id === commit.layerId),
                          )
                        if (!layerPersisted) return
                      }
                      enqueueMetadataSync(
                        (expectedRevision) =>
                          projectInteractionsApi.commit(project.id, {
                            scope: commit.scope,
                            boardId: commit.boardId,
                            layerId: commit.layerId,
                            expectedRevision,
                            interactions: commit.interactions,
                          }),
                        () => {
                          if (commit.scope === "board") {
                            setSaved((prev) => ({
                              ...prev,
                              interactions: commit.interactions,
                            }))
                          }
                        },
                      )
                    }
              }
              isTwinEditMode={isTwinEditMode}
              plottingDiagnostics={plottingDiagnostics}
              projectSettings={projectSettings}
              onUpdateProjectSettings={(patch) => setProjectSettings((prev) => ({ ...prev, ...patch }))}
              onOpenDataSourceModal={(mode, sourceId) =>
                setDataSourceModalState({
                  open: true,
                  mode,
                  sourceId,
                  initialTab: mode === "add" ? "add" : undefined,
                })
              }
              onOpenDataConditionsModal={() => setDataConditionsModalOpen(true)}
              selectedTwinTarget={isTwinEditMode ? selectedTwinTarget : null}
              onSelectTwinTarget={selectTwinTarget}
              onTwinSubTabChange={setTwinSubTab}
              onDrillDownMap3dRegion={(regionNode) => {
                void handleDrillDownMap3dRegion(regionNode)
              }}
              onDrillUpMap3d={(rootNode, targetIndex) => {
                void handleDrillUpMap3d(rootNode, targetIndex)
              }}
              onGenerateMap3dShowcase={handleGenerateMap3dShowcase}
              onUpdateTwinScene={handleUpdateTwinScene}
              onDeleteTwinTarget={handleDeleteTwinTarget}
              onImportMap3dGeoJson={(replaceNodeId) => importMap3dGeoJson(replaceNodeId)}
              onReplaceSceneModel={(nodeId) => importModel3D(nodeId)}
              onExpandSceneSubmeshes={(nodeId) => void expandSceneModelSubmeshesAsync(nodeId, undefined, true)}
              onCreateModelPath={handleCreateModelPath}
              onSyncModelPath={(pathNodeId) => {
                const seed = newObjectId()
                replaceScene((current) => {
                  let seq = 0
                  return syncModelPathChildren(current, pathNodeId, () => `${seed}-${++seq}`)
                }, "同步模型路径实例")
              }}
              onEditEnclosure={(enclosureId) => {
                setSelectedTwinTarget({ kind: "node", id: enclosureId })
                setSelectedIds([enclosureId])
                setActiveModelPathId(enclosureId)
                setModelViewportTool("library-path")
                showToast("已进入圈地路径编辑模式，点击画布继续添加或拖拽控制点")
              }}
              onSprayVegetationCluster={(brushNodeId) => {
                replaceScene(
                  (current) =>
                    applyVegetationToolAction({
                      scene: current,
                      brushNodeId,
                      worldPoint: [0, 0, 0],
                      overrideMode: "brush",
                    }),
                  "喷洒植被簇",
                )
              }}
              onInject2dElevatorCompanion={({ activeFloor, passengerStatus, expanded, animationStyle }) => {
                const [statusLayer, menuLayer] = build2dElevatorCompanionLayers({
                  activeFloor,
                  passengerStatus,
                  expanded,
                })
                const patchParentScene = (parentScene: EditableScene): EditableScene => {
                  const filtered = parentScene.cuboids.filter(
                    (l) => l.id !== PRACTICE_2D_ELEV_STATUS_ID && l.id !== PRACTICE_2D_ELEV_MENU_ID,
                  )
                  const patchedCuboids = filtered.map((l) => {
                    if (editingTwinLayer && l.id === editingTwinLayer.id) {
                      const baseTwin = resolveLayerTwinScene(l)
                      return {
                        ...l,
                        twinScene: {
                          ...injectBuildingFloorAndElevatorTemplate(baseTwin, {
                            animationStyle,
                            expanded,
                            activeFloor,
                            passengerStatus,
                          }),
                          view: "scene" as const,
                        },
                      }
                    }
                    return l
                  })
                  return {
                    ...parentScene,
                    cuboids: [...patchedCuboids, statusLayer, menuLayer],
                  }
                }
                if (resolvedRole === "fore" && foreboard) {
                  commitSnapshot(
                    { foreboard: { ...foreboard, scene: patchParentScene(foreboard.scene) } },
                    "同步生成 2D+3D 电梯联动组件",
                  )
                } else if (resolvedRole === "back" && backboard) {
                  commitSnapshot(
                    { backboard: { ...backboard, scene: patchParentScene(backboard.scene) } },
                    "同步生成 2D+3D 电梯联动组件",
                  )
                } else {
                  commitBoards(
                    (current) =>
                      current.map((b) =>
                        b.id === active.id ? { ...b, scene: patchParentScene(b.scene) } : b,
                      ),
                    "同步生成 2D+3D 电梯联动组件",
                  )
                }
                showToast("已同步生成 2D+3D 电梯联动看板组件，进入预览点击 2D 楼层即可控制 3D 电梯")
              }}
              onStartSurfaceAuthoring={startSurfaceAuthoringForNode}
              surfaceAuthoring={isTwinEditMode ? surfaceAuthoring : null}
              onStartParticleAuthoring={(managerId, managerName) => {
                pathAnimPreDraftRef.current = null
                setPathAuthoring(null)
                setParticleAuthoring({ managerId, managerName })
                showToast(`进入自由粒子放置模式（${managerName}），左键点击场景放置`)
              }}
              onStartPathAuthoring={(node) => {
                const rawWps = Array.isArray(node.props?.waypoints)
                  ? (node.props.waypoints as [number, number, number][])
                  : []
                const rawOff = node.props?.offset
                const initOff: [number, number, number] =
                  Array.isArray(rawOff) &&
                  rawOff.length >= 3 &&
                  Number.isFinite(Number(rawOff[0])) &&
                  Number.isFinite(Number(rawOff[1])) &&
                  Number.isFinite(Number(rawOff[2]))
                    ? [Number(rawOff[0]), Number(rawOff[1]), Number(rawOff[2])]
                    : [0, 0, 0]
                setParticleAuthoring(null)
                handleUpdatePathAuthoring({
                  kind: "node",
                  id: node.id,
                  waypoints: rawWps,
                  closed: Boolean(
                    node.props?.closed ??
                      node.props?.closedLoop ??
                      node.props?.["closed-loop"],
                  ),
                  initialWaypoints: rawWps.map((p) => [...p] as [number, number, number]),
                  initialOffset: initOff,
                  ...(node.kind === "pathAnimation"
                    ? capturePathAnimationFrameBaseline(node.props)
                    : {}),
                })
                showToast(`进入路径点绘制模式（${node.name}），左键加点，右键结束`)
              }}
              onFlyToPreset={(cameraId, presetId, durationSec) => {
                engineHostRef.current?.flyToCameraPreset(cameraId, presetId, durationSec ?? 1.0)
              }}
              onStartWalkPatrol={(cameraId, loopPatrol) => {
                const host = engineHostRef.current
                if (!host) return
                if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
                  window.requestAnimationFrame(() => {
                    engineHostRef.current?.startWalkPatrol(cameraId, loopPatrol)
                  })
                } else {
                  host.startWalkPatrol(cameraId, loopPatrol)
                }
              }}
            />
          </div>
        </main>

        {preview && (
          <ProjectPreview
            name={name}
            boards={resolvedPreviewBoards}
            host={engineHost}
            hostReady={engineReady}
            initialId={previewInitialBoardId ?? active.id}
            previewNotice={previewNotice}
            externalBoardId={previewActiveBoardId ?? undefined}
            onActiveBoardChange={setPreviewActiveBoardId}
            foreboard={resolvedPreviewForeboard}
            backboard={resolvedPreviewBackboard}
            demoOrder={projectSettings.demoOrder}
            projectParams={effectiveProjectParams}
            initialInteractionTest={previewInteraction}
            conditionContext={conditionContext}
            linkedByLayer={previewLinkedByLayerMap}
            boundRowsByNode={previewBoundRowsByNode}
            onSwitchState={(stateId, targetLayerId) =>
              makeChartInteractionCallbacks().switchState(stateId, targetLayerId)
            }
            onRefreshData={refreshData}
            onUpdateLayer={(layerId, patch) =>
              makeChartInteractionCallbacks().updateLayer(layerId, patch)
            }
            onUpdateParam={(key, value) =>
              makeChartInteractionCallbacks().updateParam(key, value)
            }
            onPayloadWrite={(sourceId, payload) =>
              makeChartInteractionCallbacks().payloadWrite(sourceId, payload)
            }
            onClearPayload={(sourceId) =>
              makeChartInteractionCallbacks().clearPayload(sourceId)
            }
            onApplyLinkage={applyExtensionLinkageSelection}
            onWithdrawLinkage={withdrawExtensionLinkageSelection}
            onClose={() => {
              exitPreviewFullscreen()
              setPreview(false)
              setPreviewInteraction(undefined)
              setPreviewActiveBoardId(null)
              setPreviewInitialBoardId(null)
              setPreviewNotice(null)
              setPreviewParamOverrides({})
              setPreviewPayloadOverrides({})
              setPreviewLayerPatches({})
              setPreviewLayerStateOverrides({})
              setRowCarouselTick(0)
              setLinkageSelections([])
              lastChartElementKeyRef.current.clear()
            }}
          />
        )}

        <AlertDialog
          open={Boolean(deleteConfirmIds && deleteConfirmIds.length > 0)}
          onOpenChange={(open) => {
            if (!open) setDeleteConfirmIds(null)
          }}
        >
          <AlertDialogContent className="w-[426px] max-w-[calc(100vw-2rem)] gap-0 rounded-[2px] border border-border bg-card p-0 shadow-2xl sm:max-w-[426px]">
            <div className="flex items-center justify-between px-5 pt-4 pb-2">
              <AlertDialogTitle className="text-base font-normal text-foreground">
                删除提醒
              </AlertDialogTitle>
              <AlertDialogCancel
                aria-label="取消"
                onClick={() => setDeleteConfirmIds(null)}
                className="mt-0 size-6 border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-transparent hover:text-foreground"
              >
                <X className="size-4" aria-hidden="true" />
              </AlertDialogCancel>
            </div>

            <div className="flex items-center gap-3 px-8 py-6">
              <ShanhaibiWarningTriangleIcon />
              <AlertDialogDescription className="text-[13px] text-card-foreground">
                {deleteConfirmTargetNames.length === 1
                  ? `是否删除${deleteConfirmTargetNames[0]}？`
                  : `是否删除选中的 ${deleteConfirmTargetNames.length} 个组件？`}
              </AlertDialogDescription>
            </div>

            <div className="flex items-center justify-between px-5 pt-2 pb-4">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none hover:text-card-foreground">
                <input
                  type="checkbox"
                  checked={skipDeleteConfirmDraft}
                  onChange={(e) => setSkipDeleteConfirmDraft(e.target.checked)}
                  className="size-3.5 rounded-[2px] border border-input bg-transparent accent-primary"
                />
                <span>不再提示</span>
              </label>
              <AlertDialogAction
                onClick={confirmDeleteLayers}
                className="h-8 min-w-[68px] rounded-[2px] bg-primary px-4 text-xs font-normal text-primary-foreground hover:bg-primary/90"
              >
                确定
              </AlertDialogAction>
            </div>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog
          open={pendingCrossProjectPaste !== null}
          onOpenChange={(open) => {
            if (!open && pendingCrossProjectPaste) {
              setPendingCrossProjectPaste(null)
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>跨大屏粘贴提示</AlertDialogTitle>
              <AlertDialogDescription>
                当前粘贴组件已设置数据字段/数据条件，是否粘贴相关数据源？
              </AlertDialogDescription>
              {pendingCrossProjectPaste ? (() => {
                const refs = pendingCrossProjectPaste.payload.referencedDataSources ?? []
                const existingIdSet = new Set(dataSources.map((d) => d.id))
                const collidingCount = refs.filter((d) => existingIdSet.has(d.id)).length
                return (
                  <div className="mt-2 space-y-1 rounded border border-border bg-muted/40 px-2.5 py-2 text-[11px] text-muted-foreground">
                    {refs.length > 0 ? (
                      <div>
                        将随组件复制 <span className="font-medium text-foreground">{refs.length}</span> 个数据源：
                        {refs.slice(0, 4).map((d) => d.name).join("、")}
                        {refs.length > 4 ? ` 等 ${refs.length} 项` : ""}
                        {collidingCount > 0 ? `（其中 ${collidingCount} 项与当前项目 ID 同名，将自动重命名防串源）` : ""}
                      </div>
                    ) : null}
                    <div>原项目的本地数据条件与跨看板交互引用将自动剥离。</div>
                  </div>
                )
              })() : null}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => finalizeCrossProjectPaste(false)}>
                否
              </AlertDialogCancel>
              <AlertDialogAction onClick={() => finalizeCrossProjectPaste(true)}>
                确认
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={showDiscard} onOpenChange={setShowDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle>
              <AlertDialogDescription>返回项目列表后，当前项目未保存的修改会丢失。</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>继续编辑</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  allowLeave.current = true
                  onBack()
                }}
              >
                放弃修改
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog
          open={pendingMap3dOriginPrompt !== null}
          onOpenChange={(open) => {
            if (!open && pendingMap3dOriginPrompt && !map3dOriginDecisionHandledRef.current) {
              map3dOriginDecisionHandledRef.current = true
              const prompt = pendingMap3dOriginPrompt
              setPendingMap3dOriginPrompt(null)
              replaceScene(
                (current) => applyMap3dOriginDecision(current, prompt, false),
                `保持当前原点（${prompt.mapName}）`,
              )
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>创建原点确认</AlertDialogTitle>
              <AlertDialogDescription>
                {pendingMap3dOriginPrompt
                  ? `是否根据模型-${pendingMap3dOriginPrompt.mapName}位置信息创建新的原点？`
                  : ""}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel
                onClick={() => {
                  if (!pendingMap3dOriginPrompt) return
                  map3dOriginDecisionHandledRef.current = true
                  const prompt = pendingMap3dOriginPrompt
                  setPendingMap3dOriginPrompt(null)
                  replaceScene(
                    (current) => applyMap3dOriginDecision(current, prompt, false),
                    `保持当前原点（${prompt.mapName}）`,
                  )
                }}
              >
                取消
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  if (!pendingMap3dOriginPrompt) return
                  map3dOriginDecisionHandledRef.current = true
                  const prompt = pendingMap3dOriginPrompt
                  setPendingMap3dOriginPrompt(null)
                  replaceScene(
                    (current) => {
                      const applied = applyMap3dOriginDecision(current, prompt, true)
                      const framed = applyMap3dLookAtCamera(applied, prompt.mapNodeId)
                      return framed.ok ? framed.nextScene : applied
                    },
                    `创建原点「${prompt.mapName}」`,
                  )
                  showToast(`已创建并绑定原点「${prompt.mapName}」`)
                }}
              >
                确认
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {map3dGeoJsonDialogOpen && (
          <Suspense fallback={null}>
            <GeoJsonImportDialog
              open={map3dGeoJsonDialogOpen}
              onOpenChange={(open) => {
                setMap3dGeoJsonDialogOpen(open)
                if (!open) setReplaceMap3dTargetNodeId(null)
              }}
              isReplacing={replaceMap3dTargetNodeId !== null}
              onImport={({ file, height }) => executeMap3dGeoJsonImport(file, height)}
            />
          </Suspense>
        )}
        {aiModelGenerateDialogOpen && (
          <Suspense fallback={null}>
            <AIModelGenerateDialog
              open={aiModelGenerateDialogOpen}
              onOpenChange={setAiModelGenerateDialogOpen}
              onGenerate={executeAiModelGenerate}
            />
          </Suspense>
        )}
        {stationTool === "logic" && isTwinEditMode && editingTwinLayer && (
          <Suspense fallback={null}>
            <StationLogicDialog scene={scene} selectedId={stationPickedNode()?.id} newId={newObjectId}
              projectId={project.id} boardId={editingBoard.id} slotId={editingTwinLayer.id}
              hostLayers={boardScene.cuboids} dataSources={effectiveDataSources} resolvedTablesBySourceId={resolvedTablesBySourceId}
              onClose={() => setStationTool(null)} onSave={(bindings, layers) => {
                if (boardScene.cuboids.length + layers.length > MAX_CUBOIDS) throw Error("当前看板没有空间添加联动组件。")
                const changes = new Map(bindings.map(b => [b.id, b]))
                for (const layer of layers) layer.name = uniqueLayerName(boardScene.cuboids, layer.name || "报警组件")
                replaceScene(current => ({
                  ...current, dataBindings: current.dataBindings?.map(b => changes.get(b.id) ?? b),
                }), "更新联动与报警", undefined, { addHostLayers: layers })
                setStationTool(null)
                showToast(layers.length ? "已添加联动组件，可退出三维编辑后调整布局" : "已更新联动规则")
              }} />
          </Suspense>
        )}
        {stationTool === "ledger" && isTwinEditMode && (
          <Suspense fallback={null}>
            <StationLedgerDialog scene={scene} selectedId={stationPickedNode()?.id} newId={newObjectId}
              dataSources={effectiveDataSources} resolvedTablesBySourceId={resolvedTablesBySourceId}
              onClose={() => setStationTool(null)} onSave={(next, count) => {
                replaceScene(() => next, "更新设备台账", [])
                setStationTool(null)
                showToast("已更新 " + count + " 个测点")
              }} />
          </Suspense>
        )}
        {stationTool === "layout" && isTwinEditMode && (
          <Suspense fallback={null}>
            <StationLayoutDialog scene={scene} selectedId={stationPickedNode()?.id} newId={newObjectId}
              onClose={() => setStationTool(null)} onSave={edit => {
                replaceScene(current => applyLayout(current, edit), "应用场站布局", [])
                setStationTool(null)
                showToast("已更新场站布局")
              }} />
          </Suspense>
        )}
        {stationTool === "equipment" && isTwinEditMode && (
          <Suspense fallback={null}>
            <StationEquipmentDialog scene={scene} selected={stationPickedNode()} onClose={() => setStationTool(null)}
              onSave={edit => {
                const id = edit.target?.id ?? newObjectId()
                const name = edit.target ? edit.name : uniqueLayerName(scene.nodes ?? [], edit.name)
                const apply = (current: EditableScene) => applyEquipment(current, id, { ...edit, name })
                apply(scene)
                replaceScene(apply, edit.target ? "调整设备参数" : "添加参数化设备", [])
                setSelectedTwinTarget({ kind: "node", id })
                setStationTool(null)
                showToast(edit.target ? "已更新设备与接口" : "已添加参数化设备")
              }} />
          </Suspense>
        )}
        {stationTool === "device" && isTwinEditMode && <StationDeviceDialog scene={scene}
          selectedId={stationPickedNode()?.id} onClose={() => setStationTool(null)}
          onSave={fields => {
            const id = newObjectId()
            const options = { ...fields, id, markerId: fields.markerId || newObjectId(), bindingId: newObjectId() }
            const apply = (current: EditableScene) => packageDevice(current, options)
            try {
              apply(scene)
              replaceScene(apply, "封装设备与测点", [])
              setSelectedTwinTarget({ kind: "node", id })
              setStationTool(null)
              showToast("设备已封装，可保存至资产库")
            } catch (cause) { showToast(cause instanceof Error ? cause.message : "无法封装设备") }
          }} />}
        {stationTool === "position" && isTwinEditMode && <StationPositionDialog scene={scene}
          selected={stationPickedNode()} onClose={() => setStationTool(null)} onSave={saveStationPosition} />}
        {stationTool === "environment" && isTwinEditMode && <StationEnvironmentDialog scene={scene}
          onClose={() => setStationTool(null)} onSave={edit => {
            const id = newObjectId()
            replaceScene(current => applyStationEnvironment(current, edit, () => id), "应用场站环境预设")
            setStationTool(null)
            showToast("场站环境已更新")
          }} />}
        {stationTool === "tour" && <StationTourDialog layers={boardScene.cuboids}
          initialSlotId={editingTwinLayer?.id}
          initialSourceId={!isTwinEditMode && selected && !selected.twinScene ? selected.id : undefined}
          currentPose={isTwinEditMode ? scene.camera ?? undefined : undefined} close={() => setStationTool(null)}
          save={tour => {
            if (!tour.sourceId && boardScene.cuboids.length >= MAX_CUBOIDS) throw Error("当前看板没有空间添加播放按钮。")
            const id = newObjectId()
            const apply = (current: EditableScene) => commitStationTour(current, tour, () => id)
            apply(boardScene)
            replaceScene(apply, "编辑巡航时间轴", undefined, { editBoard: true })
            setStationTool(null)
            showToast("巡航已保存，预览时点击播放组件")
          }} />}
        {pendingTwinAsset && (
          <TwinAssetDialog context={assetContext} bundle={pendingTwinAsset.bundle} initialName={pendingTwinAsset.name}
            dataSources={dataSources}
            onCancel={() => setPendingTwinAsset(null)}
            onInsert={(bundle, name, includeLogic, links) =>
              insertTwinAsset(bundle, name, pendingTwinAsset.center, includeLogic, links)} />
        )}
        {modelImportDialogOpen && (
          <Suspense fallback={null}>
            <ModelImportDialog
              open={modelImportDialogOpen}
              onOpenChange={(open) => {
                setModelImportDialogOpen(open)
                if (!open) {
                  setReplaceModelTargetNodeId(null)
                  setPendingImportFiles(null)
                }
              }}
              isReplacing={replaceModelTargetNodeId !== null}
              replacingNodeName={
                replaceModelTargetNodeId
                  ? (scene.nodes ?? []).find((n) => n.id === replaceModelTargetNodeId)?.name
                  : undefined
              }
              initialFiles={pendingImportFiles}
              onInitialFilesConsumed={() => setPendingImportFiles(null)}
              onImport={executeModelImport}
            />
          </Suspense>
        )}
        <DataSourceModal
          open={dataSourceModalState.open}
          onOpenChange={(open) => setDataSourceModalState((prev) => ({ ...prev, open }))}
          mode={dataSourceModalState.mode}
          initialSourceId={dataSourceModalState.sourceId}
          initialTab={dataSourceModalState.initialTab}
          dataSources={effectiveDataSources}
          projectParams={projectSettings.params ?? []}
          projectId={project.id}
          projectSettings={projectSettings}
          onUpdateProjectSettings={(next) => setProjectSettings(next)}
          layers={allProjectLayers}
          dataConditions={dataConditions}
          usedSourceTableKeys={usedSourceTableKeys}
          onSave={(nextSources) => applyDataSourcesChange(nextSources)}
          onCommitAll={(payload) => {
            applyDataSourcesChange(payload.dataSources)
            if (payload.replacementPlan && payload.replacementPlan.length > 0) {
              const plan = payload.replacementPlan
              const activeRes = applyDataSourceReplacement({
                layers: scene.cuboids,
                plan,
                sources: effectiveDataSources,
                stateConfigs: (projectSettings as Record<string, unknown>).stateConfigs as
                  | Record<string, unknown>
                  | undefined,
              })
              replaceScene(
                (current) => ({ ...current, cuboids: activeRes.layers }),
                "替换数据源",
              )
              setBoards((prev) =>
                prev.map((b) => {
                  if (b.id === activeId && activeRole === "board") {
                    return { ...b, scene: { ...b.scene, cuboids: activeRes.layers } }
                  }
                  const otherRes = applyDataSourceReplacement({
                    layers: b.scene.cuboids,
                    plan,
                    sources: effectiveDataSources,
                  })
                  return otherRes.replacedLayerCount > 0
                    ? { ...b, scene: { ...b.scene, cuboids: otherRes.layers } }
                    : b
                }),
              )
              if (foreboard) {
                if (activeRole === "fore") {
                  setForeboard((prev) =>
                    prev ? { ...prev, scene: { ...prev.scene, cuboids: activeRes.layers } } : prev,
                  )
                } else {
                  const fbRes = applyDataSourceReplacement({
                    layers: foreboard.scene.cuboids,
                    plan,
                    sources: effectiveDataSources,
                  })
                  if (fbRes.replacedLayerCount > 0) {
                    setForeboard((prev) =>
                      prev ? { ...prev, scene: { ...prev.scene, cuboids: fbRes.layers } } : prev,
                    )
                  }
                }
              }
              if (backboard) {
                if (activeRole === "back") {
                  setBackboard((prev) =>
                    prev ? { ...prev, scene: { ...prev.scene, cuboids: activeRes.layers } } : prev,
                  )
                } else {
                  const bbRes = applyDataSourceReplacement({
                    layers: backboard.scene.cuboids,
                    plan,
                    sources: effectiveDataSources,
                  })
                  if (bbRes.replacedLayerCount > 0) {
                    setBackboard((prev) =>
                      prev ? { ...prev, scene: { ...prev.scene, cuboids: bbRes.layers } } : prev,
                    )
                  }
                }
              }
              if (activeRes.stateConfigs !== undefined) {
                setProjectSettings((prev) => ({
                  ...prev,
                  stateConfigs: activeRes.stateConfigs,
                } as typeof prev))
              }
            }
            if (payload.dataConditions) {
              setDataConditions(payload.dataConditions)
            }
            if (payload.connectionHistory) {
              setProjectSettings((prev) => ({
                ...prev,
                connectionHistory: payload.connectionHistory,
              }))
            }
            enqueueMetadataSync(
              async (expectedRevision) => {
                const saveRes = await projectDataSourcesApi.replaceAll(project.id, {
                  expectedRevision,
                  dataSources: payload.dataSources,
                  ...(payload.connectionHistory
                    ? { connectionHistory: payload.connectionHistory }
                    : {}),
                })
                if (payload.replacementPlan && payload.replacementPlan.length > 0) {
                  return projectDataSourcesApi.applyReplacement(project.id, {
                    expectedRevision: saveRes.draftRevision,
                    plan: payload.replacementPlan,
                  })
                }
                return saveRes
              },
              () => {
                setSaved((prev) => ({
                  ...prev,
                  dataSources: payload.dataSources,
                  ...(payload.dataConditions ? { dataConditions: payload.dataConditions } : {}),
                  ...(payload.connectionHistory
                    ? {
                        projectSettings: {
                          ...prev.projectSettings,
                          connectionHistory: payload.connectionHistory,
                        },
                      }
                    : {}),
                }))
              },
            )
          }}
          onNotify={(message, variant) => {
            if (variant === "error") setError(message)
            else showToast(message)
          }}
          onOpenPlanSettings={() => {
            setDataSourceModalState((prev) => ({ ...prev, open: false }))
            setSettingsOpen(true)
          }}
        />

        {dataConditionsModalOpen && (
          <Suspense fallback={null}>
            <DataConditionsModal
              open={dataConditionsModalOpen}
              onOpenChange={setDataConditionsModalOpen}
              dataConditions={dataConditions}
              dataConditionFolders={projectSettings.dataConditionFolders ?? []}
              dataSources={effectiveDataSources}
              projectParams={projectSettings.params ?? []}
              onSave={(nextConditions, nextFolders) => {
                setDataConditions(nextConditions)
                if (Array.isArray(nextFolders)) {
                  setProjectSettings((prev) => ({
                    ...prev,
                    dataConditionFolders: nextFolders,
                  }))
                }
                showToast("保存成功")
                enqueueMetadataSync(
                  (expectedRevision) =>
                    dataConditionsApi.replace(project.id, {
                      expectedRevision,
                      dataConditions: nextConditions,
                      dataConditionFolders: nextFolders ?? projectSettings.dataConditionFolders ?? [],
                    }),
                  () => {
                    setSaved((prev) => ({
                      ...prev,
                      dataConditions: nextConditions,
                      projectSettings: {
                        ...prev.projectSettings,
                        ...(Array.isArray(nextFolders) ? { dataConditionFolders: nextFolders } : {}),
                      },
                    }))
                  },
                )
              }}
            />
          </Suspense>
        )}

        {Boolean(map2dImageryDialogTargetId) && (
          <Suspense fallback={null}>
            <Map2dImageryImportDialog
              open={Boolean(map2dImageryDialogTargetId)}
              initialConfig={readWhaleMap2dConfig(
                map2dImageryDialogTargetId
                  ? scene.cuboids.find((l) => l.id === map2dImageryDialogTargetId && l.category === "map")
                  : undefined,
              )}
              onOpenChange={(open) => {
                if (!open) setMap2dImageryDialogTargetId(null)
              }}
              onImport={(patch) => {
                if (!map2dImageryDialogTargetId) return
                const cb = makeChartInteractionCallbacks()
                const target = cb.getLayer(map2dImageryDialogTargetId)
                if (!target) return
                const nextCfg = { ...readWhaleMap2dConfig(target), ...patch }
                cb.updateLayer(map2dImageryDialogTargetId, {
                  widgetConfig: writeWhaleMap2dConfigPatch(target.widgetConfig, nextCfg),
                })
                setMap2dImageryDialogTargetId(null)
              }}
            />
          </Suspense>
        )}

        {gisImportModal.open && (
          <Suspense fallback={null}>
            <GisImportDialog
              key={`${gisImportModal.kind}-${gisImportModal.open ? 1 : 0}`}
              open={gisImportModal.open}
              initialKind={gisImportModal.kind}
              currentOrigin={scene.sceneSettings?.worldOrigin}
              onOpenChange={(open) => setGisImportModal((prev) => ({ ...prev, open }))}
              onSubmit={(payload: GisImportSubmitPayload) => {
                if (payload.alignWorldOrigin) {
                  replaceScene((current) => ({
                    ...current,
                    sceneSettings: {
                      ...current.sceneSettings,
                      worldOrigin: {
                        ...current.sceneSettings?.worldOrigin,
                        lon: payload.originLon,
                        lat: payload.originLat,
                        alt: payload.originAlt,
                      },
                    },
                  }))
                }
                const basePreset =
                  COMPONENT_PRESETS.find((p) => p.id === payload.presetId) ??
                  TWIN_3D_PRESETS.find((p) => p.id === payload.presetId)
                if (basePreset) {
                  const nextTilesetUrl =
                    typeof payload.nodeProps.tilesetUrl === "string" &&
                    payload.nodeProps.tilesetUrl.trim()
                      ? payload.nodeProps.tilesetUrl.trim()
                      : undefined
                  const customized: ComponentPreset = {
                    ...basePreset,
                    name: payload.name,
                    ...(nextTilesetUrl && "assetUrl" in basePreset ? { assetUrl: nextTilesetUrl } : {}),
                    ...("nodeProps" in basePreset
                      ? {
                          nodeProps: {
                            ...(basePreset as Twin3DPreset).nodeProps,
                            ...payload.nodeProps,
                          },
                        }
                      : {}),
                  } as ComponentPreset
                  addPreset(customized)
                }
              }}
            />
          </Suspense>
        )}

        <Dialog
          open={terrainCreateModal.open}
          onOpenChange={(open) =>
            setTerrainCreateModal((prev) =>
              open ? { ...prev, open: true } : { ...prev, open: false, preset: null, pendingCenter: undefined },
            )
          }
        >
          <DialogContent
            className="w-[300px] gap-0 rounded-none border-0 bg-[#1e1e1e] p-[16px] text-white shadow-[0_12px_32px_4px_rgba(0,0,0,0.36),0_8px_20px_0_rgba(0,0,0,0.72)] sm:max-w-[300px]"
            showCloseButton
          >
            <DialogHeader className="pb-[14px] text-left">
              <DialogTitle className="text-[14px] font-normal leading-[20px] text-white">地形</DialogTitle>
            </DialogHeader>
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault()
                const preset = terrainCreateModal.preset
                const pendingCenter = terrainCreateModal.pendingCenter
                const parsed = parseTerrainCreateConfigDraft({
                  width: terrainCreateModal.width,
                  height: terrainCreateModal.height,
                  subdivisions: terrainCreateModal.subdivisions,
                })
                setTerrainCreateModal((prev) => ({
                  ...prev,
                  open: false,
                  preset: null,
                  pendingCenter: undefined,
                }))
                if (preset) {
                  insertTwinSurfacePreset(preset, pendingCenter, parsed)
                }
              }}
            >
              <div className="flex flex-col gap-3 py-1 text-xs">
                <label htmlFor="terrain-create-width" className="flex items-center justify-between gap-2">
                  <span className="w-[80px] shrink-0 text-[#cccccc]">宽度</span>
                  <Input
                    id="terrain-create-width"
                    type="number"
                    min={0.1}
                    step="any"
                    placeholder="宽度"
                    aria-label="地形宽度"
                    value={terrainCreateModal.width}
                    onChange={(e) =>
                      setTerrainCreateModal((prev) => ({ ...prev, width: e.target.value }))
                    }
                    className="h-8 flex-1 rounded-none border-[#545556] bg-transparent px-2.5 font-mono text-xs text-[#cccccc]"
                  />
                </label>
                <label htmlFor="terrain-create-height" className="flex items-center justify-between gap-2">
                  <span className="w-[80px] shrink-0 text-[#cccccc]">高度</span>
                  <Input
                    id="terrain-create-height"
                    type="number"
                    min={0.1}
                    step="any"
                    placeholder="高度"
                    aria-label="地形高度"
                    value={terrainCreateModal.height}
                    onChange={(e) =>
                      setTerrainCreateModal((prev) => ({ ...prev, height: e.target.value }))
                    }
                    className="h-8 flex-1 rounded-none border-[#545556] bg-transparent px-2.5 font-mono text-xs text-[#cccccc]"
                  />
                </label>
                <label htmlFor="terrain-create-subdivisions" className="flex items-center justify-between gap-2">
                  <span className="w-[80px] shrink-0 text-[#cccccc]">分段数</span>
                  <Input
                    id="terrain-create-subdivisions"
                    type="number"
                    min={1}
                    step={1}
                    placeholder="分段数"
                    aria-label="地形分段数"
                    value={terrainCreateModal.subdivisions}
                    onChange={(e) =>
                      setTerrainCreateModal((prev) => ({ ...prev, subdivisions: e.target.value }))
                    }
                    className="h-8 flex-1 rounded-none border-[#545556] bg-transparent px-2.5 font-mono text-xs text-[#cccccc]"
                  />
                </label>
              </div>
              <DialogFooter className="pt-[16px] sm:justify-end">
                <Button
                  type="submit"
                  size="sm"
                  className="h-[32px] rounded-[2px] bg-[#0089ff] px-4 text-white hover:bg-[#1a96ff]"
                >
                  确定
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        {!initialViewportSettled && (
          <EditorShellSkeleton stage={initialBootStage} />
        )}
      </div>
    </TooltipProvider>
  )
}
