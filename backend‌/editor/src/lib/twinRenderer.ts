import { Builder, ByteBuffer } from "flatbuffers"
import fontUrl from "@/vendor/data-wind/fonts/NotoSansSC-Subset.otf?url"
import { encodeChartSnapshot } from "@/charts/wire"
import { encodeControlSnapshot } from "@/controls/wire"
import { controlForLayer } from "@/controls/catalog"
import { UnifiedControlOverlay } from "@/controls/unifiedOverlay"
import { isMediaKind } from "@/media/catalog"
import { isDtMediaUrl } from "@/media/boardMedia"
import { isBuiltinMediaSample } from "@/media/mediaSamples"
import { encodeMediaSnapshot } from "@/media/wire"
import {
  MediaRuntimeManager,
  computeMediaAutoSizePx,
  foreshortenMediaRectSize,
  mediaCanvasFilter,
  type MediaLayerLike,
  type MediaRuntimeHost,
} from "@/media/mediaRuntime"
import { Map2dAssetPump, type Map2dWasmBridge } from "@/lib/map2dAssetPump"
import { boardHeight, boardPixelsPerUnit, boardWidth } from "@/lib/boardGeometry"
import { cssPaintPrimaryRgbaBytes, isCssGradientString } from "@/lib/cssPaint"
import { isBoardGroupPanel, resolveLayerEffectiveStates } from "@/lib/layerHierarchy"
import {
  CanvasVideoTextures,
  extractProjectAssetMime,
  invalidateStaticImageUpload,
  isBinaryAssetUrl,
  isNonImageMediaUrl,
  isTrailingSlashDirectoryUrl,
  isVideoTextureUrl,
  needsStaticImageUpload,
  syncCanvasImages,
  uploadStaticImageToSurface,
  type StaticImageUploadMode,
  type StaticImageUploadOptions,
} from "@/lib/canvasImages"
import { VIEW_ACTION } from "@/lib/twinSceneViews"
import {
  LayerInteractions,
  evaluateSafeArithmeticExpression,
  interpolateParamTemplate,
  isMediaInteractionAction,
  isTwin3dFxAction,
  parseCameraActionTarget,
  parseFlyToActionTarget,
  parseFocusObjectActionTarget,
  parseMarkerActionTarget,
  parseTwin3dFxActionTarget,
  pointerInteractionTrigger,
  ruleMatchesMediaTrigger,
  type ChartElementEventPayload,
  type Twin3dFxAction,
} from "@/lib/layerInteractions"
import { applyOptionPropertyValue } from "@/lib/optionRoleRuntime"
export {
  evaluateSafeArithmeticExpression,
  interpolateParamTemplate,
  type ChartElementEventPayload,
}
import {
  evaluateLight3dPolicy,
  probeRuntimeCapabilities,
  type RuntimeCapabilityReport,
} from "@/lib/gpuCapabilities"
import { isBlockedTestImageryUrl } from "@/lib/testImageryPolicy"
import {
  hasControlCharsOrBackslash,
  hasEncodedOrLiteralTraversal,
  hasUnsafeUriScheme,
  hasUrlTemplatePlaceholders,
  isBuiltinEngineResourceUri,
  isBuiltinSchemeUri,
  isRelativeEngineResourcePrefix,
  isSafeDataImageUri,
  isSafeWireUrl,
  isUrlPropKey,
  isValidBuiltinEngineUri,
  optSafeAssetUrl,
  optSafeMediaStreamUrl,
  optSafeWireUrl,
} from "@/lib/urlSafety"
export {
  hasUrlTemplatePlaceholders,
  isBuiltinEngineResourceUri,
  isSafeDataImageUri,
  isSafeWireUrl,
  isValidBuiltinEngineUri,
  optSafeAssetUrl,
  optSafeMediaStreamUrl,
  optSafeWireUrl,
}
import type { TwinLight3dSettings } from "@/lib/twinSceneTypes"
import {
  ActiveRole,
  BackgroundFillMode,
  BoardSettings as FbsBoardSettings,
  CameraPose as FbsCameraPose,
  CameraPoseT,
  CanvasBoard as FbsCanvasBoard,
  CanvasDocumentSnapshot,
  CanvasLayer,
  CarouselAnimation,
  DisplayMode,
  LayoutMode,
  RenderMode,
  Rgb,
  Rgba,
  SceneView,
  TextAlign,
  TextReportCellStyle as FbsTextReportCellStyle,
  TextReportMerge as FbsTextReportMerge,
  TextRow as FbsTextRow,
  TextWord as FbsTextWord,
  TwinAlphaBlendMode,
  TwinAmbientLightSettingsT,
  TwinAntiAliasingMode,
  TwinAoMode,
  TwinAoRegionConfigT,
  TwinAoSettingsT,
  TwinAtmosphereSettingsT,
  TwinAutoRotateSettingsT,
  TwinBirdFlockSettingsT,
  TwinBloomSettingsT,
  TwinCameraCollisionT,
  TwinCameraDefT,
  TwinCameraInertiaT,
  TwinCameraKind,
  TwinCameraLimitsT,
  TwinCameraPresetViewT,
  TwinCloudQuality,
  TwinColorGradingSettingsT,
  TwinCompassSettingsT,
  TwinContactShadowsSettingsT,
  TwinDataBindingMode,
  TwinDataBindingT,
  TwinDayNightMode,
  TwinDayNightSettingsT,
  TwinDistanceCheckT,
  TwinDitheringSettingsT,
  TwinDofBlurLevel,
  TwinDofSettingsT,
  TwinExposureMode,
  TwinExposureSettingsT,
  TwinExtensionScriptT,
  TwinFaceCameraMode,
  TwinFieldMapEntryT,
  TwinFogSettingsT,
  TwinGlowSettingsT,
  TwinGodRaysSettingsT,
  TwinGridSettingsT,
  TwinHeatDistortionSettingsT,
  TwinIblSettingsT,
  TwinIblSource,
  TwinIndependentOriginT,
  TwinInteractionRuleT,
  TwinLight3dMode,
  TwinLight3dSettingsT,
  TwinMaterialDefT,
  TwinMaterialKind,
  TwinMotionBlurSettingsT,
  TwinNightSkySettingsT,
  TwinNodeExtT,
  TwinNodeKind as FbsTwinNodeKind,
  TwinNodePopupT,
  TwinNormalSpace,
  TwinPbrMaterialConfigT,
  TwinPopupMode,
  TwinPopupShowMode,
  TwinPostProcessSettingsT,
  TwinPropBoolT,
  TwinPropEntryT,
  TwinPropFloatListT,
  TwinPropFloatT,
  TwinPropIntT,
  TwinPropStrListT,
  TwinPropStrT,
  TwinPropValue,
  TwinPropVec3T,
  TwinRenderQualitySettingsT,
  TwinResolutionMode,
  TwinSceneDimensionMode,
  TwinSceneDocumentT,
  TwinSceneNodeT,
  TwinSceneSettingsT,
  TwinShadowKind,
  TwinShadowRangeMode,
  TwinSkySettingsT,
  TwinSkyType,
  TwinSsrSettingsT,
  TwinSunSettingsT,
  TwinFast3dSnapshotT,
  TwinToneMappingKind,
  TwinTransparencyMode,
  TwinVignetteSettingsT,
  TwinViewportShading,
  TwinVolumetricCloudSettingsT,
  TwinWaterMaterialConfigT,
  TwinWaterSurfaceType,
  TwinWaterWaveshape,
  TwinWeatherKind,
  TwinWeatherSettingsT,
  TwinWorldOriginPresetT,
  TwinWorldOriginSettingsT,
  Vec2,
  Vec2T,
  Vec3,
  Vec3T,
  WidgetBorderStyle,
  WidgetCategory,
  WidgetConfig as FbsWidgetConfig,
  WidgetStyle,
} from "@/lib/generated/canvas-document/canvas_document"
import type { KitConditionContext } from "@/vendor/data-wind/data/dataConditions"
import {
  CanvasEventSnapshot,
  EventKind,
  FxDiagnosticCode,
  PlottingDiagnosticKind,
  TelemetryWarningCode,
} from "@/lib/generated/canvas-event/canvas_event"
export { FxDiagnosticCode, PlottingDiagnosticKind }
import { colorHex, DEFAULT_BOARD_SETTINGS } from "@/lib/boardRuntimeDefaults"
import type {
  BoardBackgroundFillMode,
  BoardCarouselAnimation,
  BoardDisplayMode,
  BoardLayoutMode,
  BoardSettings,
  ComponentCategoryId,
  EditableLayer,
  EditableScene,
  EditorZoom,
  InteractionRule,
  WidgetConfig,
  WidgetTextAlign,
} from "@/lib/editorTypes"
import type { Cuboid, Scene, Vector } from "@/lib/projects"
import { inferLayerCategory, upgradeTwinScene } from "@/lib/twinSceneMigration"
import {
  encodeTwinConstraintConfig,
  encodeTwinNodePayload,
  encodeTwinPhysicsConfig,
} from "@/lib/twinSceneWire"
import {
  hasTwinV2Fields,
  isInternalTwinMetaNodeId,
  type TwinAoRegionConfig,
  type TwinCameraDef,
  type TwinDataBinding,
  type TwinExtensionScript,
  type TwinInteractionRule,
  type TwinMaterialDef,
  type TwinPbrMaterialConfig,
  type TwinSceneDocument,
  type TwinSceneNode,
  type TwinSceneSettings,
  type TwinSkySettings,
  type TwinWaterMaterialConfig,
} from "@/lib/twinSceneTypes"
import {
  collectKitTextureUrls,
  kitFileUrl,
  resolveKitParentLayerId,
  type KitClickOptions,
} from "@/kits/runtime"
import { encodeKitSnapshot } from "@/kits/wire"

export type TwinRenderMode = "editor" | "preview" | "published"
export type TwinActiveRole = "board" | "fore" | "back"
export type TwinGraphicsBackend = "webgpu" | "webgl2"
export type GizmoMode = "orbit" | "translate" | "rotate" | "scale"
export type GizmoSpace = "global" | "local"
export type CameraViewPreset =
  | "perspective"
  | "right"
  | "left"
  | "top"
  | "bottom"
  | "front"
  | "back"

const KIT_CROSS_KIND_DEDUPE_MS = 350

/** 将 `widgetInteraction` 的 `kind/value` 规范化为 `handleKitLayerClick` 载荷。 */
export function resolveKitWidgetClickOptions(
  layer: EditableLayer,
  kind: string,
  value: string,
): KitClickOptions | string | null {
  if (kind === "kit") return value.trim() || "click"
  if (kind === "layer-click" || kind === "button") return {}
  if (
    kind === "menuHorizontal" ||
    kind === "menuVertical" ||
    kind === "select" ||
    kind === "dropdown"
  ) {
    return value ? { itemKey: value } : {}
  }
  if (kind === "tabs") {
    const opts = layer.widgetConfig?.options ?? []
    const idx = opts.indexOf(value)
    return idx >= 0 ? { tabIndex: idx, itemKey: value } : { itemKey: value }
  }
  return null
}

/** 防止单次点击同时触发 Bevy `kit`/`button` 与 `pointer_up` `layer-click` 造成双切换。 */
export function createKitClickDeduper() {
  const recentByLayer = new Map<string, { kind: "kit" | "button" | "layer-click"; ts: number }>()
  return {
    consume(
      layerId: string,
      incomingKind: "kit" | "button" | "layer-click",
      value = "",
    ): { skipKit: boolean; skipRules: boolean } {
      const now = Date.now()
      const prev = recentByLayer.get(layerId)
      if (prev && prev.kind !== incomingKind && now - prev.ts <= KIT_CROSS_KIND_DEDUPE_MS) {
        recentByLayer.delete(layerId)
        const isIndexedKitCmd =
          incomingKind === "kit" &&
          (value.startsWith("tab:") || value.startsWith("item:") || value.startsWith("page:"))
        return { skipKit: !isIndexedKitCmd, skipRules: true }
      }
      recentByLayer.set(layerId, { kind: incomingKind, ts: now })
      return { skipKit: false, skipRules: false }
    },
    clear() {
      recentByLayer.clear()
    },
  }
}

/**
 * Mirrors Rust `surface.rs::runtime_layer_hit` for 2D board clicks so `TwinCanvasHost.pointerUp`
 * does not fire a premature `canvasOutsideClick` while Bevy's WASM frame is still draining
 * `layer-click`/`kit`/`button` events for a visible interactive 2D layer under the pointer.
 * Returns `false` when the pointer hits empty canvas or a topmost 3D / 2D-map viewport (where
 * background clicks do not emit `layer-click`).
 */
export function hasInteractive2dLayerAtPoint(
  doc: TwinDocumentInput | undefined,
  latestViewport: ViewportMetrics | undefined,
  canvasRect: { width: number; height: number } | undefined,
  x: number,
  y: number,
): boolean {
  if (!doc || doc.activeBoard?.scene?.view === "scene") return false
  if (
    canvasRect &&
    (x < 0 || x > canvasRect.width || y < 0 || y > canvasRect.height)
  ) {
    return false
  }
  const activeBoard = doc.activeBoard
  const activeSettings = activeBoard.settings ?? activeBoard.scene.settings
  const activeBwPx = Math.max(1, activeSettings?.widthPx ?? boardWidth * boardPixelsPerUnit)
  const activeBhPx = Math.max(1, activeSettings?.heightPx ?? boardHeight * boardPixelsPerUnit)
  const resolveViewport = (board: TwinBoardInput): ViewportMetrics | undefined => {
    if (latestViewport) return latestViewport
    if (!canvasRect || canvasRect.width <= 0 || canvasRect.height <= 0) return undefined
    const settings = board.settings ?? board.scene.settings
    const bwPx = Math.max(1, settings?.widthPx ?? boardWidth * boardPixelsPerUnit)
    const bhPx = Math.max(1, settings?.heightPx ?? boardHeight * boardPixelsPerUnit)
    const mode = settings?.displayMode ?? "contain"
    let scaleX = 1
    let scaleY = 1
    let originX = 0
    let originY = 0
    if (mode === "stretch") {
      scaleX = Math.max(0.01, canvasRect.width / bwPx)
      scaleY = Math.max(0.01, canvasRect.height / bhPx)
    } else if (mode === "cover") {
      const s = Math.max(0.01, Math.max(canvasRect.width / bwPx, canvasRect.height / bhPx))
      scaleX = s
      scaleY = s
      originX = (canvasRect.width - bwPx * s) / 2
      originY = (canvasRect.height - bhPx * s) / 2
    } else if (mode === "original") {
      originX = (canvasRect.width - bwPx) / 2
      originY = (canvasRect.height - bhPx) / 2
    } else {
      const s = Math.max(0.01, Math.min(canvasRect.width / bwPx, canvasRect.height / bhPx))
      scaleX = s
      scaleY = s
      originX = (canvasRect.width - bwPx * s) / 2
      originY = (canvasRect.height - bhPx * s) / 2
    }
    return {
      originX,
      originY,
      scaleX,
      scaleY,
      fitPercent: scaleX * 100,
      zoomPercent: scaleX * 100,
      zoomIsFit: true,
    }
  }
  const activeViewport = resolveViewport(activeBoard)
  if (!activeViewport || activeViewport.scaleX <= 0 || activeViewport.scaleY <= 0) return false
  const boardX = (x - activeViewport.originX) / activeViewport.scaleX
  const boardY = (y - activeViewport.originY) / activeViewport.scaleY
  if (boardX < 0 || boardX > activeBwPx || boardY < 0 || boardY > activeBhPx) {
    return false
  }
  const boards = [
    doc.activeRole !== "fore" ? doc.foreboard : undefined,
    activeBoard,
    doc.activeRole !== "back" ? doc.backboard : undefined,
  ].filter((b): b is TwinBoardInput => Boolean(b?.scene?.cuboids?.length))
  for (const board of boards) {
    const viewport = resolveViewport(board)
    if (!viewport) continue
    const cuboids = board.scene.cuboids as EditableLayer[]
    const byId = new Map<string, EditableLayer>()
    for (const l of cuboids) byId.set(l.id, l)
    const isEffectivelyHidden = (layer: EditableLayer): boolean => {
      if (layer.hidden) return true
      let curPid = layer.parentId
      const seen = new Set<string>([layer.id])
      while (curPid && !seen.has(curPid)) {
        seen.add(curPid)
        const parent = byId.get(curPid)
        if (!parent) break
        if (parent.hidden) return true
        curPid = parent.parentId
      }
      return false
    }
    for (let i = cuboids.length - 1; i >= 0; i -= 1) {
      const layer = cuboids[i]!
      if (isEffectivelyHidden(layer)) continue
      if ((layer.opacity ?? 1) <= 0.005) continue
      if (layer.widgetConfig?.mouseThrough || layer.media?.passThrough === true) continue
      const kitOpts = layer.kit?.source?.options as Record<string, unknown> | undefined
      if (kitOpts?.["no-events"] === true) continue
      const layerRect = computeWidgetViewportRect(board, layer, viewport)
      if (!layerRect || layerRect.width <= 0 || layerRect.height <= 0) continue
      const cx = layerRect.left + layerRect.width / 2
      const cy = layerRect.top + layerRect.height / 2
      const rad = -((layer.rotation ?? 0) * Math.PI) / 180
      const rx = x - cx
      const ry = y - cy
      const dx = rad !== 0 ? rx * Math.cos(rad) - ry * Math.sin(rad) : rx
      const dy = rad !== 0 ? rx * Math.sin(rad) + ry * Math.cos(rad) : ry
      if (Math.abs(dx) <= layerRect.width / 2 && Math.abs(dy) <= layerRect.height / 2) {
        if (
          Boolean(layer.twinScene) ||
          layer.category === "3d" ||
          layer.category === "map" ||
          layer.media?.allowZoom === true
        ) {
          return false
        }
        return true
      }
    }
  }
  return false
}

export type ViewportMetrics = {
  originX: number
  originY: number
  scaleX: number
  scaleY: number
  fitPercent: number
  zoomPercent: number
  zoomIsFit: boolean
}

export type EngineTelemetry = {
  fps: number
  visibleLayers: number
  totalLayers: number
  drawCalls?: number
  vertices?: number
  maxTexturePx?: number
  gpuTier?: string
  light3dActive?: boolean
  originDistanceM?: number
  mercatorClamped?: boolean
  memoryMb?: number
  warnings?: string[]
  warningCodes?: TelemetryWarningCode[]
  backend?: TwinGraphicsBackend
  prepassActive?: boolean
  highCostFxCount?: number
}

export type TwinCanvasEvent =
  | { type: "selectionChanged"; ids: string[] }
  | {
      type: "layerTransformPreview"
      id: string
      center: Vector
      size: Vector
      rotation?: number
      rotationEuler?: Vector
    }
  | {
      type: "layerTransformCommitted"
      id: string
      center: Vector
      size: Vector
      rotation?: number
      rotationEuler?: Vector
      label: string
    }
  | { type: "multiMoveCommitted"; moves: { id: string; center: Vector }[]; label: string }
  | { type: "cameraChanged"; position: Vector; target: Vector; commit: boolean }
  | ({ type: "viewportChanged" } & ViewportMetrics)
  | { type: "contextMenu"; clientX: number; clientY: number; layerId: string | null }
  | ({ type: "telemetry" } & EngineTelemetry)
  | { type: "widgetInteraction"; layerId: string; kind: string; value: string }
  | {
      type: "chartElementClicked"
      layerId: string
      seriesIndex: number
      dataIndex: number
      category: string
      numericValue?: number
    }
  | {
      type: "chartElementClickCancelled"
      layerId: string
      seriesIndex: number
      dataIndex: number
      category: string
      categories?: string[]
    }
  | { type: "canvasOutsideClick" }
  | { type: "layerSelected"; layerId: string; nodeId?: string; ids: string[] }
  | {
      type: "objectClicked"
      layerId: string
      nodeId: string
      hitPoint?: Vector
      button?: number
      monomerId?: string
      payload?: Record<string, unknown>
    }
  | { type: "objectHoverEnter"; layerId: string; nodeId: string; monomerId?: string; payload?: Record<string, unknown> }
  | { type: "objectHoverLeave"; layerId: string; nodeId: string; monomerId?: string; payload?: Record<string, unknown> }
  | {
      type: "markerClicked"
      layerId: string
      nodeId: string
      markerId: string
      markerKey?: string
      markerState?: string
      payload?: Record<string, unknown>
    }
  | {
      type: "markerSelected"
      layerId: string
      nodeId: string
      markerId: string
      markerKey?: string
      markerState?: string
      payload?: Record<string, unknown>
    }
  | {
      type: "markerDeselected"
      layerId: string
      nodeId: string
      markerId: string
      markerKey?: string
      payload?: Record<string, unknown>
    }
  | {
      type: "distanceNear"
      layerId: string
      nodeId: string
      distanceM: number
      payload?: Record<string, unknown>
    }
  | {
      type: "distanceFar"
      layerId: string
      nodeId: string
      distanceM: number
      payload?: Record<string, unknown>
    }
  | { type: "frustumEnter"; layerId: string; nodeId: string; payload?: Record<string, unknown> }
  | { type: "frustumExit"; layerId: string; nodeId: string; payload?: Record<string, unknown> }
  | {
      type: "shallowWaterUpdate"
      layerId: string
      nodeId: string
      updateCount: number
      payload?: Record<string, unknown>
    }
  | {
      type: "telemetryUpdated"
      fps: number
      visibleLayers: number
      totalLayers: number
      drawCalls: number
      vertices: number
      maxTexturePx: number
      gpuTier: string
      light3dActive: boolean
      originDistanceM: number
      mercatorClamped?: boolean
      memoryMb?: number
      warnings: string[]
      warningCodes?: TelemetryWarningCode[]
      prepassActive?: boolean
      highCostFxCount?: number
      payload?: Record<string, unknown>
    }
  | { type: "presetViewReached"; cameraId: string; presetId: string }
  | { type: "walkPatrolFinished"; cameraId: string }
  | { type: "pointerLockChanged"; cameraId: string; locked: boolean }
  | {
      type: "plottingDiagnostic"
      layerId: string
      nodeId: string
      code: PlottingDiagnosticKind
      message: string
    }
  | {
      type: "fxDiagnostic"
      layerId?: string
      code: FxDiagnosticCode
      nodeId?: string
      message?: string
    }
  | { type: "cameraFocusNearVertical"; cameraId: string; distanceM: number; prevDistanceM?: number }
  | { type: "cameraFocusFarVertical"; cameraId: string; distanceM: number; prevDistanceM?: number }
  | { type: "assetLoadProgress"; loading: number; loaded: number; failed: number; revision: number }

export type TwinBoardInput = {
  id: string
  name: string
  scene: Scene | EditableScene
  settings?: BoardSettings
}

export type TwinDocumentInput = {
  mode: TwinRenderMode
  activeRole?: TwinActiveRole
  activeBoard: TwinBoardInput
  foreboard?: TwinBoardInput | null
  backboard?: TwinBoardInput | null
  selectedIds?: string[]
  showGrid?: boolean
  showRulers?: boolean
  zoom?: EditorZoom
  panOffset?: [number, number]
  theme?: "dark" | "light"
  conditionContext?: KitConditionContext
  linkedByLayer?: ReadonlyMap<string, unknown>
}

export type CanvasWire = {
  snapshot: Uint8Array
  mediaUrls: ReadonlyMap<string, string>
  binaryAssetUrls?: ReadonlyMap<string, string>
}

/** Real boot milestones reported while the canvas engine is starting. */
export type TwinLoadStage = "checking" | "downloading" | "building"

export type TwinAssetFetchState = "fetching" | "registered" | "fetch_failed"

export type TwinAssetFetchEntry = {
  state: TwinAssetFetchState
  bytesLoaded?: number
  bytesTotal?: number
}

export type TwinAssetProgress = {
  total: number
  fetched: number
  decoded: number
  failed: number
  loading: number
  settled: number
  percent: number
  allReady: boolean
  bytesLoaded: number
  bytesTotal: number
}

/**
 * Computes combined fetch + engine-decode progress for the active binary asset batch.
 * Prevents fake 100% completion while Rust reports decode state `0` (queued) or `1` (decoding),
 * and treats both `fetch_failed` and Rust state `3` (failed) as settled so completion never stalls.
 */
function nonNegFinite(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
}

const BYTES_PROGRESS_STEP = Math.floor((1024 * 1024) / 10)
const SMALL_BYTES_PROGRESS_THRESHOLD = 1024 * 1024 * 0.05

export function computeBatchAssetProgress(
  batchKeys: readonly string[],
  fetchStates: ReadonlyMap<string, TwinAssetFetchEntry>,
  resolveRustDecodeState?: (key: string) => number,
  prevPercent = 0,
): TwinAssetProgress {
  const total = batchKeys.length
  if (total === 0) {
    return {
      total: 0,
      fetched: 0,
      decoded: 0,
      failed: 0,
      loading: 0,
      settled: 0,
      percent: 100,
      allReady: true,
      bytesLoaded: 0,
      bytesTotal: 0,
    }
  }
  let fetched = 0
  let decoded = 0
  let failed = 0
  let bytesLoaded = 0
  let knownBytesTotal = 0
  let hasUnknownBytesTotal = false
  let weightedUnits = 0
  for (const key of batchKeys) {
    const info = fetchStates.get(key)
    const state = info?.state ?? "fetching"
    const bLoaded = nonNegFinite(info?.bytesLoaded)
    const bTotal = nonNegFinite(info?.bytesTotal)
    bytesLoaded += bLoaded
    if (bTotal > 0 && bTotal >= bLoaded) {
      knownBytesTotal += bTotal
    } else if (bTotal > 0 || state !== "fetch_failed" || bLoaded > 0) {
      hasUnknownBytesTotal = true
    }

    if (state === "fetch_failed") {
      failed += 1
      weightedUnits += 1
      continue
    }
    if (state === "registered") {
      fetched += 1
      const rustState = resolveRustDecodeState ? resolveRustDecodeState(key) : 0
      if (rustState === 2) {
        decoded += 1
        weightedUnits += 1
      } else if (rustState === 3) {
        failed += 1
        weightedUnits += 1
      } else if (rustState === 1) {
        weightedUnits += 0.72
      } else {
        weightedUnits += 0.55
      }
    } else if (bTotal > 0) {
      weightedUnits += Math.min(0.49, (bLoaded / bTotal) * 0.49)
    } else if (bLoaded > 0) {
      weightedUnits += 0.15
    }
  }
  const settled = decoded + failed
  const loading = Math.max(0, total - settled)
  const allReady = settled >= total
  const rawPercent = allReady
    ? 100
    : Math.min(99, Math.max(0, Math.round((weightedUnits / total) * 100)))
  const percent = allReady ? 100 : Math.max(Math.min(99, Math.round(prevPercent)), rawPercent)
  const bytesTotal = hasUnknownBytesTotal ? 0 : knownBytesTotal
  return {
    total,
    fetched,
    decoded,
    failed,
    loading,
    settled,
    percent,
    allReady,
    bytesLoaded,
    bytesTotal,
  }
}

export type TwinHostStatus = {
  ready: boolean
  /** Current boot milestone; only present while `ready` is false and there is no error. */
  stage?: TwinLoadStage
  backend?: TwinGraphicsBackend
  canvas?: HTMLCanvasElement
  error?: string
  assetWarning?: string
  assetProgress?: TwinAssetProgress
  allAssetsReady?: boolean
  capabilities?: RuntimeCapabilityReport
  light3dActive?: boolean
  light3dPromptRequired?: boolean
  plottingDiagnostic?: {
    layerId: string
    nodeId: string
    code: PlottingDiagnosticKind
    message: string
  }
  fxDiagnostic?: {
    layerId?: string
    nodeId?: string
    code: FxDiagnosticCode
    message?: string
  }
}

type RawTwinCanvas = {
  update_document(snapshot: Uint8Array): void
  reload_chart?(id: string): boolean
  update_control(id: string, snapshot: Uint8Array): void
  update_media_runtime?(id: string, snapshot: Uint8Array): void
  update_kit?(id: string, snapshot: Uint8Array): void
  register_image(key: string, rgba: Uint8Array, width: number, height: number): void
  register_external_video?(key: string, video: HTMLVideoElement, premultipliedAlpha: boolean): void
  register_external_canvas?(key: string, canvas: HTMLCanvasElement, premultipliedAlpha: boolean): void
  register_external_bitmap?(key: string, bitmap: ImageBitmap, premultipliedAlpha: boolean): void
  pointer_down(x: number, y: number, button: number, shift: boolean, ctrl: boolean, space: boolean): void
  pointer_move(x: number, y: number, shift: boolean, space: boolean): void
  pointer_move_delta?(dx: number, dy: number): void
  pointer_up(x: number, y: number, commit: boolean): void
  pointer_leave(): void
  wheel(x: number, y: number, dx: number, dy: number, ctrl: boolean, shift: boolean): void
  set_zoom(fit: boolean, percent: number): void
  center_viewport(): void
  set_gizmo_mode?(mode: number): void
  set_gizmo_space?(local: boolean): void
  set_gizmo_snap?(enabled: boolean): void
  set_2d_guides?(visible: boolean, vertical: Float32Array, horizontal: Float32Array): void
  frame_selected?(): void
  set_camera_view?(preset: number): void
  trigger_board_transition(prevSnapshot: Uint8Array, animation: number, durationSec: number): void
  key_down?(code: string, ctrl: boolean, shift: boolean, alt: boolean): void
  key_up?(code: string): void
  set_pointer_lock?(locked: boolean): void
  set_gpu_score?(score: number): void
  register_binary_asset?(key: string, mime: string, bytes: Uint8Array): void
  begin_binary_asset_upload?(key: string, mime: string, expectedBytes: number): number
  append_binary_asset_chunk?(uploadId: number, chunk: Uint8Array): void
  commit_binary_asset_upload?(uploadId: number, mimeOverride?: string): void
  abort_binary_asset_upload?(uploadId: number): void
  binary_asset_decode_state?(key: string): number
  asset_decode_stats?(): Uint32Array | number[]
  set_active_camera?(cameraId: string): void
  fly_to_camera_preset?(cameraId: string, presetId: string, durationSec: number): void
  fly_to_camera_preset_eased?(
    cameraId: string,
    presetId: string,
    durationSec: number,
    easing: string,
  ): void
  startWalkPatrol?(cameraId: string, loopPatrol: boolean): void
  start_walk_patrol?(cameraId: string, loopPatrol: boolean): void
  set_cesium_camera_pose?(
    posX: number,
    posY: number,
    posZ: number,
    targetX: number,
    targetY: number,
    targetZ: number,
  ): void
  select_3d_nodes?(slotId: string, nodeIdsCsv: string): void
  patch_3d_nodes?(slotId: string, nodeIds: string[], flags: Uint32Array, values: Float32Array): number
  register_realtime_symbols?(dtdfBytes: Uint8Array): number
  apply_realtime_telemetry?(dtdfBytes: Uint8Array): number
  connect_realtime?(
    configJson: string,
    onFrame?: (dtdfBytes: Uint8Array) => void,
    onStatus?: (state: string, transport: string, detail: string) => void,
  ): void
  disconnect_realtime?(): void
  send_realtime_subscribe?(subscribeJson: string): void
  send_realtime_control_action?(
    requestId: string,
    action: string,
    sourceId?: string,
    targetId?: string,
    payloadJson?: string,
  ): void
  send_realtime_remote_room?(roomId: string, role: string, payloadJson: string): void
  realtime_stats?(): Uint32Array
  select_marker?(slotId: string, markerId: string): void
  deselect_marker?(slotId: string, markerId: string): void
  focus_marker_view?(slotId: string, markerId: string, durationSec: number): void
  switch_node_state?(slotId: string, nodeId: string, stateName: string): void
  pick_interaction_target?(x: number, y: number, layersOnly: boolean): Promise<string | undefined>
  pick_3d_node_at?(x: number, y: number, includeNonSelectable: boolean): string | undefined
  pick_3d_terrain_point?(
    x: number,
    y: number,
    includeHoles: boolean,
  ): Float32Array | number[] | undefined
  sample_3d_terrain_heights?(
    xzPairs: Float32Array,
    includeHoles: boolean,
  ): Float32Array | number[]
  sample_3d_terrain_surface_points?(
    xzPairs: Float32Array,
    normalBias: number,
    includeHoles: boolean,
  ): Float32Array | number[]
  terrain_collider_revision?(): number
  snapshot_lua_tick_batch?(
    slotId: string,
    tickSeq: bigint,
    dtSec: number,
    elapsedSec: number,
  ): Uint8Array
  apply_lua_command_batch?(bytes: Uint8Array): number
  attach_lua_worker?(worker: Worker): void
  detach_lua_worker?(): void
  send_lua_input_batch?(bytes: Uint8Array): void
  sync_lua_scripts_from_scene?(slotId: string): number
  dispatch_lua_tick_to_worker?(
    slotId: string,
    tickSeq: bigint,
    dtSec: number,
    elapsedSec: number,
  ): number
  free(): void
} & Map2dWasmBridge

type TwinWebModule = {
  default(input: { module_or_path: URL }): Promise<unknown>
  uses_webgpu?: () => boolean
  TwinCanvas: {
    register_font(bytes: Uint8Array): void
    cancel_create?(canvas: HTMLCanvasElement): boolean
    create(
      canvas: HTMLCanvasElement,
      snapshot: Uint8Array,
      onEvent: (bytes: Uint8Array) => void
    ): Promise<RawTwinCanvas>
  }
}

const MAX_COORD = 10_000
const MIN_POSITIVE = 1e-3
const MAX_CAMERA_POS = 1_000_000

let fontPromise: Promise<Uint8Array> | undefined
const modulePromises: Partial<Record<TwinGraphicsBackend, Promise<TwinWebModule["TwinCanvas"]>>> = {}

async function loadFontBytes(): Promise<Uint8Array> {
  if (!fontPromise) {
    fontPromise = fetch(fontUrl)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`字体文件无法加载（${response.status}）`)
        }
        return new Uint8Array(await response.arrayBuffer())
      })
      .catch((error: unknown) => {
        fontPromise = undefined
        throw error
      })
  }
  return fontPromise
}

const DEFAULT_WEBGPU_ADAPTER_TIMEOUT_MS = 5000
const WEBGPU_STARTUP_TIMEOUT_MS = 10_000

export async function supportsWebGpu(timeoutMs = DEFAULT_WEBGPU_ADAPTER_TIMEOUT_MS): Promise<boolean> {
  type ProbeGpuDevice = { destroy?: () => void }
  type ProbeGpuAdapter = { requestDevice?: () => Promise<ProbeGpuDevice | null> }
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<ProbeGpuAdapter | null> } }).gpu
  if (!gpu?.requestAdapter) return false
  const boundedMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_WEBGPU_ADAPTER_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  let expired = false
  try {
    const probe = (async (): Promise<boolean> => {
      const adapter = await gpu.requestAdapter()
      if (!adapter || expired || typeof adapter.requestDevice !== "function") return false
      const device = await adapter.requestDevice()
      if (!device) return false
      try {
        device.destroy?.()
      } catch {
        // ignore device destroy errors
      }
      return !expired
    })().catch(() => false)
    return await Promise.race([
      probe,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          expired = true
          resolve(false)
        }, boundedMs)
      }),
    ])
  } catch {
    return false
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function loadBackendModule(backend: TwinGraphicsBackend): Promise<TwinWebModule["TwinCanvas"]> {
  const cached = modulePromises[backend]
  if (cached) return cached

  const baseName = backend === "webgpu" ? "digitaltwin_web" : "digitaltwin_web_webgl2"
  const cbParam =
    typeof window !== "undefined" && window.location?.search
      ? new URLSearchParams(window.location.search).get("cb")
      : null
  const cbSuffix = cbParam ? `&cb=${encodeURIComponent(cbParam)}` : ""
  const entry = new URL(`/publish/pkg/${baseName}.js?twin=33${cbSuffix}`, window.location.origin).href
  const binary = new URL(`/publish/pkg/${baseName}_bg.wasm?twin=33${cbSuffix}`, window.location.origin)

  const pending = Promise.all([
    import(/* @vite-ignore */ entry) as Promise<TwinWebModule>,
    loadFontBytes(),
  ])
    .then(async ([mod, fontBytes]) => {
      await mod.default({ module_or_path: binary })
      mod.TwinCanvas.register_font(fontBytes)
      return mod.TwinCanvas
    })
    .catch((error: unknown) => {
      delete modulePromises[backend]
      throw error
    })

  modulePromises[backend] = pending
  return pending
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

function parseHexRgbaBytes(value: string | null | undefined): [number, number, number, number] | null {
  if (typeof value !== "string") return null
  const hex = value.trim().replace(/^#/, "")
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    return [
      Number.parseInt(hex[0] + hex[0], 16),
      Number.parseInt(hex[1] + hex[1], 16),
      Number.parseInt(hex[2] + hex[2], 16),
      255,
    ]
  }
  if (/^[0-9a-f]{4}$/i.test(hex)) {
    return [
      Number.parseInt(hex[0] + hex[0], 16),
      Number.parseInt(hex[1] + hex[1], 16),
      Number.parseInt(hex[2] + hex[2], 16),
      Number.parseInt(hex[3] + hex[3], 16),
    ]
  }
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
      255,
    ]
  }
  if (/^[0-9a-f]{8}$/i.test(hex)) {
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
      Number.parseInt(hex.slice(6, 8), 16),
    ]
  }
  return null
}

function parseColorRgbaBytes(value: string | null | undefined): [number, number, number, number] | null {
  const hex = parseHexRgbaBytes(value)
  if (hex) return hex
  if (typeof value !== "string") return null
  const match = value
    .trim()
    .match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i)
  if (!match) return null
  const alphaRaw = match[4] !== undefined ? Number(match[4]) : 1
  if (!Number.isFinite(alphaRaw)) return null
  return [
    clamp(Math.round(Number(match[1])), 0, 255),
    clamp(Math.round(Number(match[2])), 0, 255),
    clamp(Math.round(Number(match[3])), 0, 255),
    clamp(Math.round((alphaRaw <= 1 ? alphaRaw : alphaRaw / 255) * 255), 0, 255),
  ]
}

/** Computes whether the chart's actual backdrop (panel fill composited over board fill) is light. */
export function resolveChartBackdropIsLight(
  layer: EditableLayer,
  settings: BoardSettings,
  sceneBackground?: string | null,
): boolean {
  const fillRgba = parseColorRgbaBytes(settings.fillColor) ?? [0, 0, 0, 255]
  const bgRgba =
    settings.backgroundEnabled && sceneBackground != null
      ? (parseColorRgbaBytes(sceneBackground) ?? [0x1c, 0x22, 0x2a, 255])
      : fillRgba
  const bgAlpha = bgRgba[3] / 255
  const boardR = bgRgba[0] * bgAlpha + fillRgba[0] * (1 - bgAlpha)
  const boardG = bgRgba[1] * bgAlpha + fillRgba[1] * (1 - bgAlpha)
  const boardB = bgRgba[2] * bgAlpha + fillRgba[2] * (1 - bgAlpha)

  const chartDataRec =
    layer.chart?.data && typeof layer.chart.data === "object"
      ? (layer.chart.data as Record<string, unknown>)
      : undefined
  const chartOptsRec =
    chartDataRec?.chart && typeof chartDataRec.chart === "object" && !Array.isArray(chartDataRec.chart)
      ? (chartDataRec.chart as Record<string, unknown>)
      : undefined
  const bgEnabled = chartOptsRec?.showBackground !== false && layer.widgetConfig?.showBackground !== false
  const rawPanelBg =
    typeof layer.panelBackground === "string" && layer.panelBackground.trim()
      ? layer.panelBackground
      : typeof chartOptsRec?.panelBackground === "string"
        ? chartOptsRec.panelBackground
        : undefined
  const panelRgba = bgEnabled ? parseColorRgbaBytes(rawPanelBg) : null
  const panelAlpha = panelRgba ? panelRgba[3] / 255 : 0
  const r = panelRgba ? panelRgba[0] * panelAlpha + boardR * (1 - panelAlpha) : boardR
  const g = panelRgba ? panelRgba[1] * panelAlpha + boardG * (1 - panelAlpha) : boardG
  const b = panelRgba ? panelRgba[2] * panelAlpha + boardB * (1 - panelAlpha) : boardB
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.55
}

function mapRenderMode(mode: TwinRenderMode): RenderMode {
  if (mode === "preview") return RenderMode.Preview
  if (mode === "published") return RenderMode.Published
  return RenderMode.Editor
}

function mapActiveRole(role: TwinActiveRole | undefined): ActiveRole {
  if (role === "fore") return ActiveRole.Fore
  if (role === "back") return ActiveRole.Back
  return ActiveRole.Board
}

function mapDisplayMode(mode: BoardDisplayMode): DisplayMode {
  switch (mode) {
    case "cover":
      return DisplayMode.Cover
    case "responsive":
      return DisplayMode.Responsive
    case "original":
      return DisplayMode.Original
    case "stretch":
      return DisplayMode.Stretch
    default:
      return DisplayMode.Contain
  }
}

function mapLayoutMode(mode: BoardLayoutMode): LayoutMode {
  return mode === "fluid" ? LayoutMode.Fluid : LayoutMode.Static
}

function mapBgFillMode(mode: BoardBackgroundFillMode | undefined): BackgroundFillMode {
  if (mode === "stretch") return BackgroundFillMode.Stretch
  if (mode === "none") return BackgroundFillMode.None
  return BackgroundFillMode.Tile
}

function mapCarouselAnimation(anim: BoardCarouselAnimation | string | undefined): CarouselAnimation {
  if (anim === "fade") return CarouselAnimation.Fade
  if (anim === "slide-x") return CarouselAnimation.SlideX
  if (anim === "slide-y") return CarouselAnimation.SlideY
  return CarouselAnimation.None
}

function mapCategory(category: Exclude<ComponentCategoryId, "all"> | "shape"): WidgetCategory {
  switch (category) {
    case "chart":
      return WidgetCategory.Chart
    case "text":
      return WidgetCategory.Text
    case "media":
      return WidgetCategory.Media
    case "control":
      return WidgetCategory.Control
    case "map":
      return WidgetCategory.Map
    case "3d":
      return WidgetCategory.ThreeD
    case "topology":
      return WidgetCategory.Topology
    case "suite":
      return WidgetCategory.Suite
    default:
      return WidgetCategory.Shape
  }
}

function mapTextAlign(align: WidgetTextAlign | undefined): TextAlign {
  if (align === "left") return TextAlign.Left
  if (align === "right") return TextAlign.Right
  return TextAlign.Center
}

function mapWidgetBorderStyle(style: unknown): WidgetBorderStyle {
  if (style === "dashed") return WidgetBorderStyle.Dashed
  if (style === "dotted") return WidgetBorderStyle.Dotted
  if (style === "none") return WidgetBorderStyle.None
  return WidgetBorderStyle.Solid
}

function isMainVisualKitLayer(layer: EditableLayer): boolean {
  return Boolean(layer.kit && (layer.kit.widgetType || "").startsWith("widget.basic.main-video"))
}

function asVec2T(raw: readonly number[] | undefined, fallback: [number, number]): Vec2T {
  const x = Number(raw?.[0])
  const y = Number(raw?.[1])
  return new Vec2T(
    Number.isFinite(x) ? x : fallback[0],
    Number.isFinite(y) ? y : fallback[1],
  )
}

function asVec3T(raw: readonly number[] | undefined, fallback: [number, number, number]): Vec3T {
  const x = Number(raw?.[0])
  const y = Number(raw?.[1])
  const z = Number(raw?.[2])
  return new Vec3T(
    Number.isFinite(x) ? x : fallback[0],
    Number.isFinite(y) ? y : fallback[1],
    Number.isFinite(z) ? z : fallback[2],
  )
}

function clampFinite(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === "number" ? raw : Number(raw)
  return Number.isFinite(n) ? clamp(n, min, max) : fallback
}

function safeColor(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  if (/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) return trimmed
  const lower = trimmed.toLowerCase()
  if ((lower.startsWith("rgb(") || lower.startsWith("rgba(")) && lower.endsWith(")")) {
    return trimmed
  }
  return fallback
}

function safeOptColor(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null
  const trimmed = raw.trim()
  if (/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) return trimmed
  const lower = trimmed.toLowerCase()
  if ((lower.startsWith("rgb(") || lower.startsWith("rgba(")) && lower.endsWith(")")) {
    return trimmed
  }
  return null
}

function optStr(raw: unknown): string | null {
  return typeof raw === "string" && raw.length > 0 ? raw : null
}

function mapTwinNodeKind(raw: string | undefined): FbsTwinNodeKind {
  switch (raw) {
    case "gltfModel":
      return FbsTwinNodeKind.GltfModel
    case "primitive":
      return FbsTwinNodeKind.Primitive
    case "instancedMesh":
      return FbsTwinNodeKind.InstancedMesh
    case "parametricLine":
      return FbsTwinNodeKind.ParametricLine
    case "gisImagery":
      return FbsTwinNodeKind.GisImagery
    case "gisTerrain":
      return FbsTwinNodeKind.GisTerrain
    case "tiles3d":
      return FbsTwinNodeKind.Tiles3d
    case "gisVector":
      return FbsTwinNodeKind.GisVector
    case "water":
      return FbsTwinNodeKind.Water
    case "shallowWater":
      return FbsTwinNodeKind.ShallowWater
    case "terrain":
      return FbsTwinNodeKind.Terrain
    case "vegetationBrush":
      return FbsTwinNodeKind.VegetationBrush
    case "materialBrush":
      return FbsTwinNodeKind.MaterialBrush
    case "marker":
      return FbsTwinNodeKind.Marker
    case "flyline":
      return FbsTwinNodeKind.Flyline
    case "fence":
      return FbsTwinNodeKind.Fence
    case "pipeline":
      return FbsTwinNodeKind.Pipeline
    case "streamer":
      return FbsTwinNodeKind.Streamer
    case "polygon":
      return FbsTwinNodeKind.Polygon
    case "heatmap":
      return FbsTwinNodeKind.Heatmap
    case "videoFusion":
      return FbsTwinNodeKind.VideoFusion
    case "militaryPlot":
      return FbsTwinNodeKind.MilitaryPlot
    case "pathAnimation":
      return FbsTwinNodeKind.PathAnimation
    case "layerAnimation":
      return FbsTwinNodeKind.LayerAnimation
    case "explodeAnimation":
      return FbsTwinNodeKind.ExplodeAnimation
    case "carouselAnimation":
      return FbsTwinNodeKind.CarouselAnimation
    case "particleSystem":
      return FbsTwinNodeKind.ParticleSystem
    case "spotLight":
      return FbsTwinNodeKind.SpotLight
    case "pointLight":
      return FbsTwinNodeKind.PointLight
    case "volumetricCloud":
      return FbsTwinNodeKind.VolumetricCloud
    case "panorama":
      return FbsTwinNodeKind.Panorama
    default:
      return FbsTwinNodeKind.TransformGroup
  }
}

function encodeTwinExtraPropValue(
  key: string,
  val: unknown,
  entries: TwinPropEntryT[],
  depth = 0,
): void {
  if (val === undefined || val === null || depth > 8) return
  if (typeof val === "boolean") {
    entries.push(new TwinPropEntryT(key, TwinPropValue.TwinPropBool, new TwinPropBoolT(val)))
  } else if (typeof val === "number") {
    if (!Number.isFinite(val)) return
    if (Number.isSafeInteger(val)) {
      entries.push(
        new TwinPropEntryT(key, TwinPropValue.TwinPropInt, new TwinPropIntT(BigInt(val))),
      )
    } else {
      entries.push(new TwinPropEntryT(key, TwinPropValue.TwinPropFloat, new TwinPropFloatT(val)))
    }
  } else if (typeof val === "string") {
    if (isUrlPropKey(key) ? !isSafeWireUrl(val) : hasUnsafeUriScheme(val)) return
    entries.push(new TwinPropEntryT(key, TwinPropValue.TwinPropStr, new TwinPropStrT(val)))
  } else if (Array.isArray(val)) {
    if (
      val.length === 3 &&
      val.every((x) => typeof x === "number" && Number.isFinite(x))
    ) {
      entries.push(
        new TwinPropEntryT(
          key,
          TwinPropValue.TwinPropVec3,
          new TwinPropVec3T(new Vec3T(val[0] as number, val[1] as number, val[2] as number)),
        ),
      )
    } else if (val.every((x) => typeof x === "string")) {
      const safeItems = (val as string[]).filter((item) =>
        isUrlPropKey(key) ? isSafeWireUrl(item) : !hasUnsafeUriScheme(item),
      )
      entries.push(
        new TwinPropEntryT(key, TwinPropValue.TwinPropStrList, new TwinPropStrListT(safeItems)),
      )
    } else if (val.every((x) => typeof x === "number" && Number.isFinite(x))) {
      entries.push(
        new TwinPropEntryT(
          key,
          TwinPropValue.TwinPropFloatList,
          new TwinPropFloatListT(val as number[]),
        ),
      )
    } else {
      const flatNums: number[] = []
      const flatColors: string[] = []
      const isAllowedStr = (s: string) =>
        isUrlPropKey(key) ? isSafeWireUrl(s) : !hasUnsafeUriScheme(s)
      for (const item of val) {
        if (Array.isArray(item)) {
          for (const n of item) {
            if (typeof n === "number" && Number.isFinite(n)) flatNums.push(n)
            else if (typeof n === "string" && n.trim() && isAllowedStr(n.trim())) flatColors.push(n.trim())
          }
        } else if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>
          const col = rec.color ?? rec.hex ?? rec.fill
          if (typeof col === "string" && col.trim() && isAllowedStr(col.trim())) flatColors.push(col.trim())
          if (typeof rec.x === "number" && Number.isFinite(rec.x)) flatNums.push(rec.x)
          if (typeof rec.y === "number" && Number.isFinite(rec.y)) flatNums.push(rec.y)
          if (typeof rec.z === "number" && Number.isFinite(rec.z)) flatNums.push(rec.z)
        }
      }
      if (flatColors.length > 0) {
        entries.push(
          new TwinPropEntryT(key, TwinPropValue.TwinPropStrList, new TwinPropStrListT(flatColors)),
        )
      } else if (flatNums.length === 3) {
        entries.push(
          new TwinPropEntryT(
            key,
            TwinPropValue.TwinPropVec3,
            new TwinPropVec3T(new Vec3T(flatNums[0]!, flatNums[1]!, flatNums[2]!)),
          ),
        )
      } else if (flatNums.length > 0) {
        entries.push(
          new TwinPropEntryT(
            key,
            TwinPropValue.TwinPropFloatList,
            new TwinPropFloatListT(flatNums),
          ),
        )
      }
    }
  } else if (typeof val === "object") {
    const rec = val as Record<string, unknown>
    if (
      typeof rec.x === "number" &&
      Number.isFinite(rec.x) &&
      typeof rec.y === "number" &&
      Number.isFinite(rec.y)
    ) {
      const z = typeof rec.z === "number" && Number.isFinite(rec.z) ? rec.z : 0
      entries.push(
        new TwinPropEntryT(
          key,
          TwinPropValue.TwinPropVec3,
          new TwinPropVec3T(new Vec3T(rec.x, rec.y, z)),
        ),
      )
    } else if (depth < 6) {
      const childKeys: string[] = []
      let idx = 0
      for (const [subKey, subVal] of Object.entries(rec)) {
        if (
          subKey === "__proto__" ||
          subKey === "constructor" ||
          subKey === "prototype" ||
          subVal === undefined ||
          subVal === null
        ) {
          continue
        }
        const beforeLen = entries.length
        const childSlotKey = `__dtval:${key}:${idx}`
        encodeTwinExtraPropValue(childSlotKey, subVal, entries, depth + 1)
        if (entries.length > beforeLen) {
          childKeys.push(subKey)
          idx += 1
        }
      }
      entries.push(
        new TwinPropEntryT(
          `__dtmap:${key}`,
          TwinPropValue.TwinPropStrList,
          new TwinPropStrListT(childKeys),
        ),
      )
    }
  }
}

function encodeTwinExtraProps(
  props: Record<string, unknown> | undefined,
  skipKeys?: ReadonlySet<string>,
): TwinPropEntryT[] {
  if (!props) return []
  const entries: TwinPropEntryT[] = []
  for (const [key, val] of Object.entries(props)) {
    if (skipKeys?.has(key) || key.startsWith("__dtmap:") || key.startsWith("__dtval:")) continue
    encodeTwinExtraPropValue(key, val, entries, 0)
  }
  return entries
}

const NODE_EXT_SKIP_KEYS = new Set(["nodeKind", "materialId"])

function packTwinNodeExt(builder: Builder, layer: EditableLayer): number {
  if (!layer.nodeKind && !layer.materialId && !layer.nodeExt) return 0
  const hasNodeKind = layer.nodeKind !== undefined
  const nodeKind = mapTwinNodeKind(layer.nodeKind)
  const extRec =
    layer.nodeExt && typeof layer.nodeExt === "object" && !Array.isArray(layer.nodeExt)
      ? layer.nodeExt
      : undefined
  const materialId =
    layer.materialId ?? (typeof extRec?.materialId === "string" ? extRec.materialId : null)
  const [payloadType, payload] = encodeTwinNodePayload(layer.nodeKind, extRec, layer.center)
  const extraProps = encodeTwinExtraProps(extRec, NODE_EXT_SKIP_KEYS)
  const extObj = new TwinNodeExtT(
    hasNodeKind,
    nodeKind,
    materialId || null,
    payloadType,
    payload,
    extraProps,
  )
  return extObj.pack(builder)
}

function mapDayNightMode(raw: string | undefined): TwinDayNightMode {
  if (raw === "pass" || raw === "elapsed") return TwinDayNightMode.Elapsed
  if (raw === "system") return TwinDayNightMode.System
  return TwinDayNightMode.Manual
}

function mapViewportShading(raw: string | undefined): TwinViewportShading {
  if (raw === "wireframe") return TwinViewportShading.Wireframe
  if (raw === "solid") return TwinViewportShading.Solid
  return TwinViewportShading.Rendered
}

function mapSceneDimMode(raw: string | undefined): TwinSceneDimensionMode {
  return raw === "hybrid25d" ? TwinSceneDimensionMode.Hybrid25d : TwinSceneDimensionMode.Only3d
}

function mapLight3dMode(raw: string | undefined): TwinLight3dMode {
  if (raw === "on") return TwinLight3dMode.On
  if (raw === "mobileOnly") return TwinLight3dMode.MobileOnly
  if (raw === "promptBeforeLoad") return TwinLight3dMode.PromptBeforeLoad
  if (raw === "autoByPerformance") return TwinLight3dMode.AutoByPerformance
  return TwinLight3dMode.Off
}

function mapAaMode(raw: string | undefined): TwinAntiAliasingMode {
  if (raw === "none") return TwinAntiAliasingMode.None
  if (raw === "taa") return TwinAntiAliasingMode.Taa
  return TwinAntiAliasingMode.Msaa
}

function mapResMode(raw: string | undefined): TwinResolutionMode {
  return raw === "screen" ? TwinResolutionMode.Screen : TwinResolutionMode.Component
}

function mapToneMapping(raw: string | undefined): TwinToneMappingKind {
  return raw === "none" ? TwinToneMappingKind.None : TwinToneMappingKind.Aces
}

function mapExposureMode(raw: string | undefined): TwinExposureMode {
  if (raw === "basicAuto") return TwinExposureMode.BasicAuto
  if (raw === "histogramAuto") return TwinExposureMode.HistogramAuto
  return TwinExposureMode.Manual
}

function mapAoMode(raw: string | undefined): TwinAoMode {
  if (raw === "ssao") return TwinAoMode.Ssao
  if (raw === "gtao") return TwinAoMode.Gtao
  return TwinAoMode.Off
}

function mapDofBlur(raw: string | undefined): TwinDofBlurLevel {
  if (raw === "low") return TwinDofBlurLevel.Low
  if (raw === "high") return TwinDofBlurLevel.High
  return TwinDofBlurLevel.Medium
}

function mapSkyType(raw: string | undefined): TwinSkyType {
  return raw === "static" ? TwinSkyType.Static : TwinSkyType.Dynamic
}

function mapShadowKind(raw: string | undefined): TwinShadowKind {
  return raw === "standard" ? TwinShadowKind.Standard : TwinShadowKind.Cascaded
}

function mapIblSource(raw: string | undefined): TwinIblSource {
  if (raw === "file") return TwinIblSource.File
  if (raw === "url") return TwinIblSource.Url
  if (raw === "texture") return TwinIblSource.Texture
  return TwinIblSource.Sky
}

function mapCloudQuality(raw: string | undefined): TwinCloudQuality {
  if (raw === "low") return TwinCloudQuality.Low
  if (raw === "high") return TwinCloudQuality.High
  return TwinCloudQuality.Medium
}

function mapWeatherKind(raw: string | undefined): TwinWeatherKind {
  if (raw === "rain") return TwinWeatherKind.Rain
  if (raw === "snow") return TwinWeatherKind.Snow
  return TwinWeatherKind.None
}

function mapCameraKind(raw: string | undefined): TwinCameraKind {
  if (raw === "follow") return TwinCameraKind.Follow
  if (raw === "walk") return TwinCameraKind.Walk
  if (raw === "fps") return TwinCameraKind.Fps
  if (raw === "thirdPerson") return TwinCameraKind.ThirdPerson
  if (raw === "cesium") return TwinCameraKind.Cesium
  return TwinCameraKind.ArcRotate
}

function mapMaterialKind(raw: string | undefined): TwinMaterialKind {
  if (raw === "water") return TwinMaterialKind.Water
  if (raw === "aoRegion") return TwinMaterialKind.AoRegion
  return TwinMaterialKind.Pbr
}

function mapShadowRangeMode(raw: string | undefined): TwinShadowRangeMode {
  if (raw === "manualFrustum") return TwinShadowRangeMode.ManualFrustum
  if (raw === "autoUpdate") return TwinShadowRangeMode.AutoUpdate
  if (raw === "areaBox") return TwinShadowRangeMode.AreaBox
  return TwinShadowRangeMode.Default
}

function normalizeFovDeg(raw: unknown, fallback = 45): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return fallback
  const deg = n <= 3.2 ? (n * 180) / Math.PI : n
  return clamp(deg, 1, 179)
}

const NODE_ASSET_PROP_KEYS = [
  "modelUrl",
  "gltfUrl",
  "sourceModelUrl",
  "url",
  "imageAddress",
  "image-address",
  "baseMapUrl",
  "path",
  "tilesetUrl",
  "splatUrl",
  "geojsonUrl",
  "heightmapUrl",
  "terrain-json-path",
  "terrainJsonPath",
  "textureUrl",
  "baseTextureUrl",
  "emissiveTextureUrl",
  "alphaTextureUrl",
  "roughMetalTextureUrl",
  "passedTextureUrl",
  "unpassedTextureUrl",
  "bumpTextureUrl",
  "opacityTextureUrl",
  "decalTextureUrl",
  "decalNormalTextureUrl",
  "reflectionTextureUrl",
  "reflectanceTextureUrl",
  "refractionTextureUrl",
  "alphaMapUrl",
  "albedo-texture",
  "emissive-texture",
  "opacity-texture",
  "metallic-texture",
  "bump-texture",
  "alpha-map",
  "tube-emissive-texture",
  "mark-texture",
  "mark-gltf-template",
  "gltf-template-path",
  "densityMapUrl",
  "density_map_url",
  "density-map",
  "mapDemUrl",
  "matricesJsonUrl",
  "videoUrl",
  "video-address",
  "video-hls-address",
  "hlsUrl",
  "panorama-texture",
  "panorama-texture-video",
  "cubePx",
  "cubePy",
  "cubePz",
  "cubeNx",
  "cubeNy",
  "cubeNz",
] as const

function tileToWebMercatorBbox(z: number, x: number, y: number): [number, number, number, number] {
  const n = Math.pow(2, z)
  const half = 20_037_508.342_789_244
  const span = (half * 2) / n
  const west = -half + x * span
  const east = west + span
  const north = half - y * span
  const south = north - span
  return [west, south, east, north]
}

export function normalizeGisImageryTemplate(
  raw: string,
  props?: Record<string, unknown>,
): string {
  const trimmed = raw.trim()
  if (!trimmed || hasUrlTemplatePlaceholders(trimmed)) return trimmed
  const lower = trimmed.toLowerCase()
  const provider =
    typeof props?.provider === "string" ? props.provider.trim().toLowerCase() : ""
  if (lower.includes("/mapserver") && !lower.includes("/tile/")) {
    return `${trimmed.replace(/\/+$/, "")}/tile/{z}/{y}/{x}`
  }
  if (lower.includes("/iserver/services/") && lower.includes("/maps/")) {
    const base = trimmed.replace(/\/+$/, "")
    return `${base}/zxyTileImage.png?z={z}&x={x}&y={y}`
  }
  if (lower.includes("/wmts") || provider === "wmts") {
    const sep = trimmed.includes("?") ? "&" : "?"
    const layer = encodeURIComponent(
      String(props?.wmtsLayer ?? props?.layer ?? "img").trim() || "img",
    )
    const style = encodeURIComponent(
      String(props?.wmtsStyle ?? props?.style ?? "default").trim() || "default",
    )
    const matrixSet = encodeURIComponent(
      String(props?.wmtsTileMatrixSet ?? props?.tileMatrixSet ?? "w").trim() || "w",
    )
    const fmt = encodeURIComponent(
      String(props?.format ?? "tiles").trim() || "tiles",
    )
    return `${trimmed}${sep}SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=${style}&TILEMATRIXSET=${matrixSet}&FORMAT=${fmt}&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`
  }
  if (lower.includes("/wms") || provider === "wms") {
    const sep = trimmed.includes("?") ? "&" : "?"
    const layers = encodeURIComponent(
      String(props?.layers ?? props?.layer ?? "default").trim() || "default",
    )
    return `${trimmed}${sep}SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1&LAYERS=${layers}&STYLES=&FORMAT=image/png&TRANSPARENT=true&SRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox}`
  }
  return trimmed
}

export async function resolveCesiumIonEndpoint(
  assetId: string | number,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ url: string; accessToken?: string }> {
  const id = String(assetId).trim()
  const token = accessToken.trim()
  if (!id || !token) throw new Error("Cesium Ion 资产 ID 或 accessToken 缺失")
  const endpointUrl = `https://api.cesium.com/v1/assets/${encodeURIComponent(id)}/endpoint?access_token=${encodeURIComponent(token)}`
  let resp: Response
  try {
    resp = await fetchImpl(endpointUrl)
  } catch (directErr) {
    if (fetchImpl === fetch) {
      resp = await fetch(`/api/asset-proxy?url=${encodeURIComponent(endpointUrl)}`).catch(() => {
        throw directErr
      })
    } else {
      throw directErr
    }
  }
  if (!resp.ok) throw new Error(`Cesium Ion endpoint HTTP ${resp.status}`)
  const body = (await resp.json()) as { url?: unknown; accessToken?: unknown }
  const url = typeof body.url === "string" ? body.url.trim() : ""
  if (!url) throw new Error("Cesium Ion endpoint 响应缺少 url")
  return {
    url,
    accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
  }
}

function resolveTileSubdomain(template: string, x: number, y: number): string {
  const lower = template.toLowerCase()
  const hash = Math.abs(Math.trunc(x) + Math.trunc(y))
  if (
    lower.includes("tianditu") ||
    lower.includes("://t{s}.") ||
    lower.includes("//t{s}.") ||
    lower.includes("mt{s}.")
  ) {
    return String(hash % 8)
  }
  if (lower.includes("0{s}.") || lower.includes("autonavi")) {
    return String((hash % 4) + 1)
  }
  const letters = ["a", "b", "c", "d"] as const
  return letters[hash % letters.length]!
}

export function expandGisTileUrlTemplate(
  template: string,
  z: number,
  x: number,
  y: number,
): string {
  const reverseY = Math.max(0, (1 << z) - 1 - y)
  const [westProj, southProj, eastProj, northProj] = tileToWebMercatorBbox(z, x, y)
  const bbox = `${westProj},${southProj},${eastProj},${northProj}`
  const subdomain = resolveTileSubdomain(template, x, y)
  return template
    .replace(/\{z\}/gi, String(z))
    .replace(/\{level\}/gi, String(z))
    .replace(/\{x\}/gi, String(x))
    .replace(/\{col\}/gi, String(x))
    .replace(/\{y\}/gi, String(y))
    .replace(/\{row\}/gi, String(y))
    .replace(/\{reverseY\}/gi, String(reverseY))
    .replace(/\{TileMatrix\}/gi, String(z))
    .replace(/\{TileCol\}/gi, String(x))
    .replace(/\{TileRow\}/gi, String(y))
    .replace(/\{westProjected\}/gi, String(westProj))
    .replace(/\{southProjected\}/gi, String(southProj))
    .replace(/\{eastProjected\}/gi, String(eastProj))
    .replace(/\{northProjected\}/gi, String(northProj))
    .replace(/\{bbox\}/gi, bbox)
    .replace(/\{s\}/gi, subdomain)
}

function lonLatToSlippyTile(lonDeg: number, latDeg: number, z: number): [number, number] {
  const n = Math.pow(2, z)
  const clampedLon = Math.max(-180, Math.min(180, lonDeg))
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, latDeg))
  const x = Math.min(n - 1, Math.max(0, Math.floor(((clampedLon + 180) / 360) * n)))
  const latRad = (clampedLat * Math.PI) / 180
  const mercY = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2
  const y = Math.min(n - 1, Math.max(0, Math.floor(mercY * n)))
  return [x, y]
}

function resolveGisFocusLonLat(
  props: Record<string, unknown>,
  worldOrigin?: { lon?: number; lat?: number } | null,
): [number, number] {
  const mc = props.mapCenter ?? props["map-center"]
  if (Array.isArray(mc) && mc.length >= 2) {
    const lon = Number(mc[0])
    const lat = Number(mc[1])
    if (Number.isFinite(lon) && Number.isFinite(lat)) return [lon, lat]
  }
  const west = Number(props.westDeg)
  const east = Number(props.eastDeg)
  const south = Number(props.southDeg)
  const north = Number(props.northDeg)
  if (
    Number.isFinite(west) &&
    Number.isFinite(east) &&
    Number.isFinite(south) &&
    Number.isFinite(north) &&
    Math.abs(east - west) < 60 &&
    Math.abs(north - south) < 60
  ) {
    return [(west + east) * 0.5, (south + north) * 0.5]
  }
  const oLon = Number(worldOrigin?.lon)
  const oLat = Number(worldOrigin?.lat)
  if (Number.isFinite(oLon) && Number.isFinite(oLat)) return [oLon, oLat]
  return [120.0, 30.0]
}

const WGS84_RADIUS_M = 6_378_137

export function enuToLonLat(
  eastM: number,
  southM: number,
  worldOrigin?: { lon?: number; lat?: number } | null,
): [number, number] {
  const originLon = Number.isFinite(Number(worldOrigin?.lon)) ? Number(worldOrigin?.lon) : 120.0
  const originLat = Number.isFinite(Number(worldOrigin?.lat)) ? Number(worldOrigin?.lat) : 30.0
  if (!Number.isFinite(eastM) || !Number.isFinite(southM)) return [originLon, originLat]
  const northM = -southM
  const latDeg = Math.max(
    -85.05112878,
    Math.min(85.05112878, originLat + (northM / WGS84_RADIUS_M) * (180 / Math.PI)),
  )
  const cosLat = Math.max(1e-4, Math.cos((Math.max(-85, Math.min(85, originLat)) * Math.PI) / 180))
  const lonDeg = Math.max(
    -180,
    Math.min(180, originLon + (eastM / (WGS84_RADIUS_M * cosLat)) * (180 / Math.PI)),
  )
  return [lonDeg, latDeg]
}

export function cameraAltitudeToGisZoom(distanceM: number, maxLod: number): number {
  const cap = Math.max(2, Math.min(18, Math.trunc(maxLod)))
  const eff = Number.isFinite(distanceM) ? Math.max(20, distanceM) : 10_000
  const rawZ = Math.round(Math.log2(40_075_016 / (eff * 2.2)))
  return Math.max(2, Math.min(cap, rawZ))
}

function collectGisImageryTileUrls(
  props: Record<string, unknown>,
  mediaUrls: Map<string, string>,
  templateAliases?: Map<string, string>,
  worldOrigin?: { lon?: number; lat?: number } | null,
  dynamicCameraFocus?: { lon: number; lat: number; zoom: number } | null,
) {
  const rawTemplate =
    (typeof props.urlTemplate === "string" && props.urlTemplate.trim()) ||
    (typeof props.url === "string" && props.url.trim()) ||
    (typeof props.imageAddress === "string" && props.imageAddress.trim()) ||
    (typeof props["image-address"] === "string" && props["image-address"].trim()) ||
    ""
  const normalizedTemplate = normalizeGisImageryTemplate(rawTemplate, props)
  if (!normalizedTemplate || !hasUrlTemplatePlaceholders(normalizedTemplate) || isBlockedTestImageryUrl(normalizedTemplate)) return
  if (
    !/\{(?:z|x|y|level|row|col|reverseY|TileMatrix|TileCol|TileRow|westProjected|southProjected|eastProjected|northProjected|bbox)\}/i.test(
      normalizedTemplate,
    )
  ) {
    return
  }
  const maxLodRaw = Number(props.maxLod ?? props.maxZoom ?? 18)
  const maxLod = Number.isFinite(maxLodRaw) ? Math.max(0, Math.min(18, Math.trunc(maxLodRaw))) : 13
  const targetZoom = dynamicCameraFocus
    ? Math.min(maxLod, Math.max(2, Math.trunc(dynamicCameraFocus.zoom)))
    : Math.min(maxLod, 12)
  const [focusLon, focusLat] = dynamicCameraFocus
    ? [dynamicCameraFocus.lon, dynamicCameraFocus.lat]
    : resolveGisFocusLonLat(props, worldOrigin)

  const coords: Array<[number, number, number]> = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [1, 0, 1],
    [1, 1, 1],
  ]
  const seenCoords = new Set<string>(coords.map(([z, x, y]) => `${z}/${x}/${y}`))
  const zoomLadder = dynamicCameraFocus
    ? [4, 8, Math.max(2, targetZoom - 2), Math.max(2, targetZoom - 1), targetZoom]
    : [4, 8, targetZoom]
  for (const z of zoomLadder) {
    if (z <= 1 || z > maxLod) continue
    const [cx, cy] = lonLatToSlippyTile(focusLon, focusLat, z)
    const key = `${z}/${cx}/${cy}`
    if (!seenCoords.has(key)) {
      seenCoords.add(key)
      coords.push([z, cx, cy])
    }
    if (z === targetZoom) {
      const limit = Math.pow(2, z)
      for (const dy of [-1, 0, 1]) {
        for (const dx of [-1, 0, 1]) {
          const nx = (cx + dx + limit) % limit
          const ny = Math.max(0, Math.min(limit - 1, cy + dy))
          const nKey = `${z}/${nx}/${ny}`
          if (!seenCoords.has(nKey)) {
            seenCoords.add(nKey)
            coords.push([z, nx, ny])
          }
        }
      }
    }
  }
  for (const [z, x, y] of coords) {
    const concrete = expandGisTileUrlTemplate(normalizedTemplate, z, x, y)
    if (!hasUrlTemplatePlaceholders(concrete)) {
      registerImageUrlIfValid(concrete, mediaUrls)
      if (z === 0 && templateAliases && !templateAliases.has(rawTemplate)) {
        templateAliases.set(rawTemplate, concrete)
      }
    }
  }
}

const CPU_REQUIRED_3D_NODE_KINDS = new Set([
  "terrain",
  "gisTerrain",
  "panorama",
  "pipeline",
  "flyline",
  "fence",
  "streamer",
  "polygon",
  "pathAnimation",
  "heatmap",
  "particleSystem",
  "videoFusion",
])

const LINEAR_3D_PROP_KEYS = new Set([
  "heightmapUrl",
  "mapDemUrl",
  "normalTextureUrl",
  "bumpTextureUrl",
  "bump-texture",
  "decalNormalTextureUrl",
  "roughMetalTextureUrl",
  "metallic-texture",
  "alphaTextureUrl",
  "alpha-map",
  "opacityTextureUrl",
  "opacity-texture",
])

const CPU_READBACK_LINEAR_3D_PROP_KEYS = new Set([
  "heightmapUrl",
  "mapDemUrl",
])

const CPU_READBACK_SRGB_3D_PROP_KEYS = new Set([
  "panorama-texture",
  "cubePx",
  "cubePy",
  "cubePz",
  "cubeNx",
  "cubeNy",
  "cubeNz",
])

const SRGB_3D_PROP_KEYS = new Set([
  "albedo-texture",
  "emissive-texture",
  "baseTextureUrl",
  "emissiveTextureUrl",
  "decalTextureUrl",
  "mark-texture",
  "particle-texture",
  "passed-texture",
  "unpassed-texture",
  "tube-emissive-texture",
  "textureUrl",
  "passedTextureUrl",
  "unpassedTextureUrl",
])

/**
 * Prop keys that map to linear-space or CPU-readback textures on any 3D node
 * (kept in exact parity with `asset_hub.rs::collect_scene_texture_intents`).
 */
const CPU_REQUIRED_3D_PROP_KEYS = new Set([
  ...LINEAR_3D_PROP_KEYS,
  ...CPU_READBACK_SRGB_3D_PROP_KEYS,
])

const STRAIGHT_ALPHA_3D_PROP_KEYS = new Set([
  "decalTextureUrl",
  "mark-texture",
])

const CPU_INTENT_SRGB = 1 << 0
const CPU_INTENT_LINEAR = 1 << 1
const CPU_INTENT_READBACK = 1 << 2

function isNonIdentityGisLayerFilter(props: Record<string, unknown> | null | undefined): boolean {
  if (!props || typeof props !== "object") return false
  const enabled = Boolean(props.useFilter ?? props["use-filter"] ?? props.filterEnabled)
  if (!enabled) return false
  const readClamped = (raw: unknown, lo: number, hi: number, fallback: number): number => {
    const n = typeof raw === "number" ? raw : Number(raw)
    if (!Number.isFinite(n)) return fallback
    return Math.min(hi, Math.max(lo, n))
  }
  const gs = readClamped(props.filterGrayscale ?? props.grayscale, 0, 100, 0)
  const inv = readClamped(props.filterInvert ?? props.invert, 0, 100, 0)
  const sep = readClamped(props.filterSepia ?? props.sepia, 0, 100, 0)
  const rawHue = Number(props.filterHueRotate ?? props.hueRotate ?? props["hue-rotate"] ?? 0)
  const hue = Number.isFinite(rawHue) ? (((rawHue % 360) + 360) % 360) : 0
  const hueDist = Math.min(hue, 360 - hue)
  const sat = readClamped(props.filterSaturate ?? props.saturate, 0, 300, 100)
  const bri = readClamped(props.filterBrightness ?? props.brightness, 0, 300, 100)
  const con = readClamped(props.filterContrast ?? props.contrast, 0, 300, 100)
  return (
    gs >= 1e-2 ||
    inv >= 1e-2 ||
    sep >= 1e-2 ||
    hueDist >= 1e-2 ||
    Math.abs(sat - 100) >= 1e-2 ||
    Math.abs(bri - 100) >= 1e-2 ||
    Math.abs(con - 100) >= 1e-2
  )
}

function sceneHasActiveGisLayerFilter(
  nodes: ReadonlyArray<{ id?: string; kind?: string; props?: Record<string, unknown> }> | undefined,
): boolean {
  if (!nodes || nodes.length === 0) return false
  for (const node of nodes) {
    if (
      node.kind === "transformGroup" &&
      (node.id === "group-gis" ||
        node.props?.folderRole === "gis" ||
        node.props?.kitPieceType === "gis-layer")
    ) {
      if (isNonIdentityGisLayerFilter(node.props)) return true
    }
  }
  return false
}

function isNonIdentityGisColorAdjust(
  props: Record<string, unknown>,
  gisLayerHasFilter = false,
  nodeOpacity = 1,
): boolean {
  if (gisLayerHasFilter || Boolean(props.isTestImagery)) return true
  const readClamped = (raw: unknown, lo: number, hi: number, fallback: number): number => {
    const n = typeof raw === "number" ? raw : Number(raw)
    if (!Number.isFinite(n)) return fallback
    return Math.min(hi, Math.max(lo, n))
  }
  const op = readClamped(props.opacity, 0, 1, 1) * readClamped(nodeOpacity, 0, 1, 1)
  const b = readClamped(props.brightness, 0, 4, 1)
  const c = readClamped(props.contrast, 0, 4, 1)
  const h = readClamped(props.hue, -360, 360, 0)
  const s = readClamped(props.saturation, 0, 4, 1)
  return (
    op < 0.99 ||
    Math.abs(b - 1) >= 1e-3 ||
    Math.abs(c - 1) >= 1e-3 ||
    Math.abs(h) >= 1e-2 ||
    Math.abs(s - 1) >= 1e-3
  )
}

export function collectDynamicGisCameraTilesWithCpuHints(
  input: TwinDocumentInput,
  cameraPosition: readonly number[],
  cameraTarget: readonly number[],
  docHints?: DocumentImageUploadHints,
): {
  tiles: Map<string, string>
  cpuRequiredKeys: Set<string>
  straightAlphaKeys: Set<string>
  cpuReadbackKeys: Set<string>
} {
  const out = new Map<string, string>()
  const cpuRequiredKeys = new Set<string>()
  const straightAlphaKeys = new Set<string>()
  const cpuReadbackKeys = new Set<string>()
  const px = Number(cameraPosition[0] ?? 0)
  const py = Number(cameraPosition[1] ?? 100)
  const pz = Number(cameraPosition[2] ?? 0)
  const tx = Number(cameraTarget[0] ?? 0)
  const ty = Number(cameraTarget[1] ?? 0)
  const tz = Number(cameraTarget[2] ?? 0)
  const distM = Math.max(20, Math.abs(py - ty), Math.hypot(px - tx, py - ty, pz - tz))

  const visitBoard = (board: TwinBoardInput | null | undefined, depth: number) => {
    if (!board || depth > 4) return
    const worldOrigin = board.scene.sceneSettings?.worldOrigin
    const [focusLon, focusLat] = enuToLonLat(tx, tz, worldOrigin)
    const gisLayerHasFilter = sceneHasActiveGisLayerFilter(board.scene.nodes)
    const collectForImageryProps = (props: Record<string, unknown>, nodeOpacity = 1) => {
      const maxLodRaw = Number(props.maxLod ?? props.maxZoom ?? 18)
      const maxLod = Number.isFinite(maxLodRaw) ? Math.max(2, Math.min(18, Math.trunc(maxLodRaw))) : 16
      const zoom = cameraAltitudeToGisZoom(distM, maxLod)
      const layerTiles = new Map<string, string>()
      collectGisImageryTileUrls(props, layerTiles, undefined, worldOrigin, {
        lon: focusLon,
        lat: focusLat,
        zoom,
      })
      const needsCpu = isNonIdentityGisColorAdjust(props, gisLayerHasFilter, nodeOpacity)
      for (const [k, v] of layerTiles) {
        out.set(k, v)
        if (needsCpu) {
          cpuRequiredKeys.add(k)
          cpuRequiredKeys.add(v)
          cpuReadbackKeys.add(k)
          cpuReadbackKeys.add(v)
        } else {
          straightAlphaKeys.add(k)
          straightAlphaKeys.add(v)
        }
      }
    }
    for (const node of board.scene.nodes ?? []) {
      if (node.kind === "gisImagery" && node.visible !== false && node.props && typeof node.props === "object") {
        collectForImageryProps(node.props, typeof node.opacity === "number" ? node.opacity : 1)
      }
    }
    for (const layer of board.scene.cuboids ?? []) {
      const editable = layer as EditableLayer
      if (
        editable.nodeKind === "gisImagery" &&
        !editable.hidden &&
        editable.nodeExt &&
        typeof editable.nodeExt === "object"
      ) {
        collectForImageryProps(editable.nodeExt)
      }
      if (editable.twinScene && !editable.hidden) {
        visitBoard(
          {
            id: `${editable.id}-twin`,
            name: editable.name ?? editable.id,
            scene: { ...editable.twinScene, view: "scene" },
            settings: editable.twinScene.settings,
          },
          depth + 1,
        )
      }
    }
  }

  visitBoard(input.activeBoard, 0)
  visitBoard(input.foreboard, 0)
  visitBoard(input.backboard, 0)

  // Reconcile dynamic GIS tiles against active document 2D and CPU-required keys so a zoomed-in
  // tile URL colliding with an active 2D widget promotes to CPU instead of flipping `gpu-premul`
  // -> `gpu-straight`.
  if (out.size > 0) {
    const resolvedHints = docHints ?? collectDocumentImageUploadHints(input)
    for (const [k, v] of out) {
      if (
        resolvedHints.cpuRequiredKeys.has(k) ||
        resolvedHints.cpuRequiredKeys.has(v) ||
        resolvedHints.twoDKeys.has(k) ||
        resolvedHints.twoDKeys.has(v)
      ) {
        cpuRequiredKeys.add(k)
        cpuRequiredKeys.add(v)
      }
      if (resolvedHints.cpuReadbackKeys.has(k) || resolvedHints.cpuReadbackKeys.has(v)) {
        cpuReadbackKeys.add(k)
        cpuReadbackKeys.add(v)
      }
    }
  }
  for (const k of cpuRequiredKeys) {
    straightAlphaKeys.delete(k)
  }
  return { tiles: out, cpuRequiredKeys, straightAlphaKeys, cpuReadbackKeys }
}

export function computeDynamicGisCameraTileUrls(
  input: TwinDocumentInput,
  cameraPosition: readonly number[],
  cameraTarget: readonly number[],
): Map<string, string> {
  return collectDynamicGisCameraTilesWithCpuHints(input, cameraPosition, cameraTarget).tiles
}

function collectDocumentGisTemplateAliases(input: TwinDocumentInput): Map<string, string> {
  const aliases = new Map<string, string>()
  const dummyMedia = new Map<string, string>()
  const scanBoard = (board: TwinBoardInput | null | undefined, depth: number) => {
    if (!board || depth > 4) return
    const worldOrigin = board.scene.sceneSettings?.worldOrigin
    for (const node of board.scene.nodes ?? []) {
      if (node.kind === "gisImagery" && node.props && typeof node.props === "object") {
        collectGisImageryTileUrls(node.props, dummyMedia, aliases, worldOrigin)
      } else if (node.kind === "gisTerrain" && node.props && typeof node.props === "object") {
        const rawUrl =
          (typeof node.props.url === "string" && node.props.url.trim()) ||
          (typeof node.props.urlTemplate === "string" && node.props.urlTemplate.trim()) ||
          (typeof node.props.heightmapUrl === "string" && node.props.heightmapUrl.trim()) ||
          ""
        if (rawUrl && hasUrlTemplatePlaceholders(rawUrl)) {
          const [lon, lat] = resolveGisFocusLonLat(node.props, worldOrigin)
          const z = Math.max(0, Math.min(14, Math.trunc(Number(node.props.terrainZoom ?? 10) || 10)))
          const [tx, ty] = lonLatToSlippyTile(lon, lat, z)
          const concrete = expandGisTileUrlTemplate(rawUrl, z, tx, ty)
          if (!hasUrlTemplatePlaceholders(concrete)) {
            aliases.set(rawUrl, concrete)
          }
        }
      }
    }
    for (const layer of board.scene.cuboids ?? []) {
      const editable = layer as EditableLayer
      if (editable.nodeKind === "gisImagery" && editable.nodeExt && typeof editable.nodeExt === "object") {
        collectGisImageryTileUrls(editable.nodeExt, dummyMedia, aliases, worldOrigin)
      }
      if (editable.twinScene) {
        scanBoard(
          {
            id: `${editable.id}-twin`,
            name: editable.name ?? editable.id,
            scene: { ...editable.twinScene, view: "scene" },
            settings: editable.twinScene.settings,
          },
          depth + 1,
        )
      }
    }
  }
  scanBoard(input.activeBoard, 0)
  scanBoard(input.foreboard, 0)
  scanBoard(input.backboard, 0)
  return aliases
}

export type DocumentImageUploadHints = {
  /** Keys/URLs requiring CPU RGBA decoding (mipmaps, linear space, heightmaps, panorama, graded GIS, or 2D+3D alpha overlap). */
  cpuRequiredKeys: Set<string>
  /** 3D-only StandardMaterial keys eligible for zero-copy straight-alpha `ImageBitmap` upload (`premultipliedAlpha = false`). */
  straightAlphaKeys: Set<string>
  /** URLs referenced by 2D `egui` widgets/backgrounds/compass/kits/media backgrounds (keyed by URL). */
  twoDKeys: Set<string>
  /** Keys requiring an sRGB (`Rgba8UnormSrgb`) texture in Rust `BinaryAssetHub`. */
  srgbKeys: Set<string>
  /** Keys requiring a linear (`Rgba8Unorm`) texture in Rust `BinaryAssetHub`. */
  linearKeys: Set<string>
  /** Keys requiring `MAIN_WORLD` CPU pixel readback in Rust `BinaryAssetHub` (terrain/DEM, panorama, graded GIS). */
  cpuReadbackKeys: Set<string>
}

function resolveRequiredCpuIntentMask(
  key: string,
  hints: Pick<DocumentImageUploadHints, "srgbKeys" | "linearKeys" | "cpuReadbackKeys">,
): number {
  let mask = 0
  if (hints.srgbKeys.has(key)) mask |= CPU_INTENT_SRGB
  if (hints.linearKeys.has(key)) mask |= CPU_INTENT_LINEAR
  if (hints.cpuReadbackKeys.has(key)) mask |= CPU_INTENT_READBACK
  if ((mask & (CPU_INTENT_SRGB | CPU_INTENT_LINEAR)) === 0) {
    mask |= CPU_INTENT_SRGB
  }
  return mask
}

/**
 * Classifies static image URLs across `input` into:
 * - `cpuRequiredKeys`: 3D PBR/water mipmaps & linear textures, heightmaps/DEMs, panorama cubemap
 *   sources, scrolling 3D plotting textures, non-identity color-graded GIS imagery, linear/CPU
 *   node `extra_props` on any 3D node, and any URL shared between 2D `egui` and 3D straight-alpha.
 * - `straightAlphaKeys`: 3D-only `StandardMaterial` static images (identity-graded GIS imagery
 *   tiles/aliases, 3D `marker` icons, `decalTextureUrl`) that upload zero-copy with straight alpha.
 * - `twoDKeys` / `srgbKeys` / `linearKeys` / `cpuReadbackKeys`: exact parity with Rust
 *   `BinaryAssetHub::sync_scene_texture_intents` so dynamic GIS streaming and live material/node
 *   reassignments stay synchronized with Bevy's texture spaces and `RenderAssetUsages`.
 *
 * All other static images (2D UI, backgrounds, icons, cloud density maps) upload zero-copy via
 * `createImageBitmap(..., { premultiplyAlpha: "premultiply" }) -> register_external_bitmap(..., true)`.
 */
export function collectDocumentImageUploadHints(
  input: Pick<TwinDocumentInput, "activeBoard" | "foreboard" | "backboard"> & {
    extraBoards?: ReadonlyArray<TwinBoardInput | null | undefined>
  },
): DocumentImageUploadHints {
  const cpuUrls = new Map<string, string>()
  const cpuAliases = new Map<string, string>()
  const straight3dUrls = new Map<string, string>()
  const straight3dAliases = new Map<string, string>()
  const twoDUrls = new Map<string, string>()
  const srgbUrls = new Map<string, string>()
  const linearUrls = new Map<string, string>()
  const readbackUrls = new Map<string, string>()

  const addCpuUrl = (url: unknown) => {
    registerImageUrlIfValid(url, cpuUrls)
  }
  const addTwoDUrl = (url: unknown) => {
    registerImageUrlIfValid(url, twoDUrls)
  }
  const addSrgbUrl = (url: unknown) => {
    registerImageUrlIfValid(url, srgbUrls)
    if (typeof url === "string" && isBinaryTextureImageUrl(url, url)) {
      registerBinaryUrlIfValid(url, srgbUrls)
    }
  }
  const addLinearUrl = (url: unknown) => {
    registerImageUrlIfValid(url, linearUrls)
    if (typeof url === "string" && isBinaryTextureImageUrl(url, url)) {
      registerBinaryUrlIfValid(url, linearUrls)
    }
  }
  const addReadbackUrl = (url: unknown) => {
    registerImageUrlIfValid(url, readbackUrls)
    if (typeof url === "string" && isBinaryTextureImageUrl(url, url)) {
      registerBinaryUrlIfValid(url, readbackUrls)
    }
  }
  const addMapToMap = (src: ReadonlyMap<string, string>, dst: Map<string, string>) => {
    for (const [k, v] of src) {
      if (!dst.has(k)) dst.set(k, v)
    }
  }
  const collectNodeImageHints = (
    kind: string | undefined,
    props: Record<string, unknown> | null | undefined,
    worldOrigin: TwinBoardInput["scene"]["sceneSettings"] extends infer S
      ? S extends { worldOrigin?: infer W }
        ? W
        : undefined
      : undefined,
    gisLayerHasFilter = false,
    nodeOpacity = 1,
  ) => {
    if (!props || typeof props !== "object") return
    for (const [propKey, propVal] of Object.entries(props)) {
      if (CPU_REQUIRED_3D_PROP_KEYS.has(propKey)) {
        addCpuUrl(propVal)
      }
      if (LINEAR_3D_PROP_KEYS.has(propKey)) {
        addLinearUrl(propVal)
      }
      if (CPU_READBACK_LINEAR_3D_PROP_KEYS.has(propKey)) {
        addReadbackUrl(propVal)
      }
      if (CPU_READBACK_SRGB_3D_PROP_KEYS.has(propKey)) {
        addSrgbUrl(propVal)
        addReadbackUrl(propVal)
      }
      if (SRGB_3D_PROP_KEYS.has(propKey)) {
        addSrgbUrl(propVal)
      }
      if (STRAIGHT_ALPHA_3D_PROP_KEYS.has(propKey)) {
        registerImageUrlIfValid(propVal, straight3dUrls)
      }
    }
    if (!kind) return
    if (kind === "gisImagery") {
      const concreteStaticUrls: unknown[] = [
        props.urlTemplate,
        props.url,
        props.imageAddress,
        props["image-address"],
        props.baseMapUrl,
      ].filter(
        (u) => typeof u === "string" && u.trim().length > 0 && !hasUrlTemplatePlaceholders(u),
      )
      if (isNonIdentityGisColorAdjust(props, gisLayerHasFilter, nodeOpacity)) {
        const gradedTiles = new Map<string, string>()
        const gradedAliases = new Map<string, string>()
        collectGisImageryTileUrls(props, gradedTiles, gradedAliases, worldOrigin)
        for (const u of concreteStaticUrls) {
          registerImageUrlIfValid(u, gradedTiles)
        }
        addMapToMap(gradedTiles, cpuUrls)
        addMapToMap(gradedAliases, cpuAliases)
        addMapToMap(gradedTiles, srgbUrls)
        addMapToMap(gradedAliases, srgbUrls)
        addMapToMap(gradedTiles, readbackUrls)
        addMapToMap(gradedAliases, readbackUrls)
      } else {
        collectGisImageryTileUrls(props, straight3dUrls, straight3dAliases, worldOrigin)
        for (const u of concreteStaticUrls) {
          registerImageUrlIfValid(u, straight3dUrls)
        }
      }
      return
    }
    if (CPU_REQUIRED_3D_NODE_KINDS.has(kind)) {
      const nodeAssets = new Map<string, string>()
      collectRecordAssetUrls(props, nodeAssets)
      addMapToMap(nodeAssets, cpuUrls)
      if (kind === "terrain" || kind === "gisTerrain") {
        addMapToMap(nodeAssets, linearUrls)
        addMapToMap(nodeAssets, readbackUrls)
      } else if (kind === "panorama") {
        addMapToMap(nodeAssets, srgbUrls)
        addMapToMap(nodeAssets, readbackUrls)
      } else if (kind === "heatmap") {
        addMapToMap(nodeAssets, linearUrls)
        addMapToMap(nodeAssets, readbackUrls)
      } else if (kind === "pipeline" || kind === "videoFusion") {
        if (props) {
          for (const linKey of ["alphaMapUrl", "alpha-map", "alpha-texture", "opacityTextureUrl", "opacity-texture", "roughnessMetallicTextureUrl", "rough-metal-texture", "bumpTextureUrl", "bump-texture"]) {
            addLinearUrl(props[linKey])
          }
        }
        for (const [k, v] of nodeAssets) {
          if (!linearUrls.has(k)) srgbUrls.set(k, v)
        }
        addMapToMap(nodeAssets, readbackUrls)
      } else {
        addMapToMap(nodeAssets, srgbUrls)
      }
      return
    }
    if (kind === "marker") {
      collectRecordAssetUrls(props, straight3dUrls)
    }
  }
  const scanBoard = (board: TwinBoardInput | null | undefined, depth: number) => {
    if (!board || depth > 4) return
    const settings = board.settings ?? board.scene.settings
    addTwoDUrl(settings?.backgroundMediaUrl)

    const scene = upgradeTwinScene(board.scene)
    const worldOrigin = scene.sceneSettings?.worldOrigin
    if (hasTwinV2Fields(scene)) {
      if (scene.sceneSettings?.compass?.visible) {
        addTwoDUrl(scene.sceneSettings.compass.backgroundImage)
        addTwoDUrl(scene.sceneSettings.compass.needleImage)
      }
      addSrgbUrl(scene.sky?.clouds?.densityMapUrl)
      for (const u of [
        scene.sky?.hdriUrl,
        scene.sky?.ibl?.url,
        ...(scene.sky?.skyTexturesCluster ?? []),
      ]) {
        addCpuUrl(u)
        addSrgbUrl(u)
        addReadbackUrl(u)
      }
      for (const mat of scene.materials ?? []) {
        if (mat.pbr) {
          for (const u of [
            mat.pbr.albedoTextureUrl,
            mat.pbr.emissiveTextureUrl,
            mat.pbr.lightmapTextureUrl,
          ]) {
            addCpuUrl(u)
            addSrgbUrl(u)
          }
          for (const u of [
            mat.pbr.roughnessMetallicTextureUrl,
            mat.pbr.normalTextureUrl,
            mat.pbr.alphaTextureUrl,
            mat.pbr.aoTextureUrl,
          ]) {
            addCpuUrl(u)
            addLinearUrl(u)
          }
        }
        if (mat.water?.flowMapUrl) {
          addCpuUrl(mat.water.flowMapUrl)
          addLinearUrl(mat.water.flowMapUrl)
        }
        if (mat.props && typeof mat.props === "object") {
          collectRecordAssetUrls(mat.props, cpuUrls)
          for (const [propKey, propVal] of Object.entries(mat.props)) {
            if (LINEAR_3D_PROP_KEYS.has(propKey)) addLinearUrl(propVal)
            if (SRGB_3D_PROP_KEYS.has(propKey)) addSrgbUrl(propVal)
          }
        }
      }
      const gisLayerHasFilter = sceneHasActiveGisLayerFilter(scene.nodes)
      for (const node of scene.nodes ?? []) {
        collectNodeImageHints(
          node.kind,
          node.props,
          worldOrigin,
          gisLayerHasFilter,
          typeof node.opacity === "number" ? node.opacity : 1,
        )
      }
    }
    const boardGisLayerHasFilter = sceneHasActiveGisLayerFilter(scene.nodes)
    for (const layer of board.scene.cuboids ?? []) {
      const editable = layer as EditableLayer & {
        panelBackgroundImage?: unknown
      }
      const wc = editable.widgetConfig as (WidgetConfig & { panelBackgroundImage?: unknown }) | undefined
      addTwoDUrl(editable.coverDataUrl)
      addTwoDUrl(wc?.coverDataUrl)
      addTwoDUrl(editable.panelBackgroundImage)
      addTwoDUrl(wc?.panelBackgroundImage)
      addTwoDUrl(editable.kit?.panelBackgroundImage)
      addTwoDUrl(editable.kit?.bgImage)
      addTwoDUrl(editable.media?.backgroundSrc)
      if (!editable.nodeKind && !editable.twinScene) {
        addTwoDUrl(wc?.content)
        if (editable.kit) {
          for (const u of collectKitTextureUrls(editable)) {
            addTwoDUrl(u)
          }
        }
      }
      collectNodeImageHints(
        editable.nodeKind,
        editable.nodeExt,
        worldOrigin,
        boardGisLayerHasFilter,
        typeof editable.opacity === "number" ? editable.opacity : 1,
      )
      if (editable.twinScene) {
        scanBoard(
          {
            id: `${editable.id}-twin`,
            name: editable.name ?? editable.id,
            scene: { ...editable.twinScene, view: "scene" },
            settings: editable.twinScene.settings,
          },
          depth + 1,
        )
      }
    }
  }
  scanBoard(input.activeBoard, 0)
  scanBoard(input.foreboard, 0)
  scanBoard(input.backboard, 0)
  for (const extra of input.extraBoards ?? []) {
    scanBoard(extra, 0)
  }

  const cpuRequiredKeys = new Set<string>()
  for (const [k, v] of cpuUrls) {
    cpuRequiredKeys.add(k)
    cpuRequiredKeys.add(v)
  }
  for (const [k, v] of cpuAliases) {
    cpuRequiredKeys.add(k)
    cpuRequiredKeys.add(v)
  }

  const twoDKeys = new Set<string>()
  for (const [k, v] of twoDUrls) {
    twoDKeys.add(k)
    twoDKeys.add(v)
  }

  const srgbKeys = new Set<string>()
  for (const [k, v] of srgbUrls) {
    srgbKeys.add(k)
    srgbKeys.add(v)
  }
  for (const k of twoDKeys) {
    srgbKeys.add(k)
  }

  const linearKeys = new Set<string>()
  for (const [k, v] of linearUrls) {
    linearKeys.add(k)
    linearKeys.add(v)
  }

  const cpuReadbackKeys = new Set<string>()
  for (const [k, v] of readbackUrls) {
    cpuReadbackKeys.add(k)
    cpuReadbackKeys.add(v)
  }

  const straightAlphaKeys = new Set<string>()
  const addStraightOrPromoteCpu = (k: string, v: string) => {
    srgbKeys.add(k)
    srgbKeys.add(v)
    if (cpuRequiredKeys.has(k) || cpuRequiredKeys.has(v)) return
    if (twoDKeys.has(k) || twoDKeys.has(v)) {
      // Shared between 2D premultiplied egui and 3D straight-alpha StandardMaterial: route to CPU
      // so both consumers receive their exact alpha convention without dark fringes.
      cpuRequiredKeys.add(k)
      cpuRequiredKeys.add(v)
      return
    }
    straightAlphaKeys.add(k)
    straightAlphaKeys.add(v)
  }
  for (const [k, v] of straight3dUrls) {
    addStraightOrPromoteCpu(k, v)
  }
  for (const [k, v] of straight3dAliases) {
    addStraightOrPromoteCpu(k, v)
  }
  for (const k of cpuRequiredKeys) {
    straightAlphaKeys.delete(k)
  }

  return { cpuRequiredKeys, straightAlphaKeys, twoDKeys, srgbKeys, linearKeys, cpuReadbackKeys }
}

/**
 * Collects image keys/URLs in `input` that require CPU RGBA decoding (3D PBR/water mipmaps &
 * linear textures, heightmaps/DEMs, panorama cubemap sources, scrolling 3D plotting textures,
 * non-identity color-graded GIS imagery tiles, and 2D/3D shared alpha textures).
 */
export function collectDocumentCpuRequiredImageKeys(
  input: Pick<TwinDocumentInput, "activeBoard" | "foreboard" | "backboard">,
): Set<string> {
  return collectDocumentImageUploadHints(input).cpuRequiredKeys
}

function shouldSkipAssetRegistration(raw: string, trimmed: string): boolean {
  return (
    !trimmed ||
    raw !== trimmed ||
    hasControlCharsOrBackslash(raw) ||
    hasUnsafeUriScheme(raw) ||
    (/^data:/i.test(trimmed) && !isSafeDataImageUri(trimmed)) ||
    trimmed.startsWith("//") ||
    hasEncodedOrLiteralTraversal(trimmed) ||
    isBuiltinSchemeUri(trimmed) ||
    isRelativeEngineResourcePrefix(trimmed) ||
    isBuiltinEngineResourceUri(trimmed) ||
    isTrailingSlashDirectoryUrl(trimmed) ||
    hasUrlTemplatePlaceholders(trimmed) ||
    isBlockedTestImageryUrl(trimmed)
  )
}

function registerImageUrlIfValid(url: unknown, mediaUrls: Map<string, string>) {
  if (typeof url !== "string") return
  const trimmed = url.trim()
  if (shouldSkipAssetRegistration(url, trimmed)) {
    return
  }
  const isDataImage = /^data:image\//i.test(trimmed)
  if (isDataImage && !isSafeDataImageUri(trimmed)) {
    return
  }
  const looksLikeUrl =
    isDataImage ||
    /^blob:/i.test(trimmed) ||
    trimmed.includes("/") ||
    trimmed.includes(".") ||
    trimmed.includes(":")
  if (!looksLikeUrl) return
  if ((!isNonImageMediaUrl(trimmed) || isDataImage) && !mediaUrls.has(trimmed)) {
    mediaUrls.set(trimmed, trimmed)
  }
}

function registerBinaryUrlIfValid(
  url: unknown,
  binaryUrls: Map<string, string>,
  opts?: { allowOctetStream?: boolean; allowTextLut?: boolean },
) {
  if (typeof url !== "string") return
  const trimmed = url.trim()
  if (shouldSkipAssetRegistration(url, trimmed)) {
    return
  }
  if (isBinaryAssetUrl(trimmed, opts) && !binaryUrls.has(trimmed)) {
    binaryUrls.set(trimmed, trimmed)
  }
}

function registerTextureOrBinaryUrl(
  url: unknown,
  mediaUrls: Map<string, string>,
  binaryUrls?: Map<string, string>,
  opts?: { allowOctetStream?: boolean; allowTextLut?: boolean },
) {
  if (typeof url !== "string") return
  const trimmed = url.trim()
  if (shouldSkipAssetRegistration(url, trimmed)) {
    return
  }
  if (isBinaryAssetUrl(trimmed, opts)) {
    if (binaryUrls) registerBinaryUrlIfValid(trimmed, binaryUrls, opts)
    return
  }
  if (isVideoTextureUrl(trimmed)) {
    if (!mediaUrls.has(trimmed)) mediaUrls.set(trimmed, trimmed)
    return
  }
  registerImageUrlIfValid(trimmed, mediaUrls)
}

function collectRecordAssetUrls(
  p: Record<string, unknown>,
  mediaUrls: Map<string, string>,
  binaryUrls?: Map<string, string>,
) {
  for (const key of NODE_ASSET_PROP_KEYS) {
    if (
      binaryUrls &&
      (key === "terrain-json-path" || key === "terrainJsonPath") &&
      typeof p[key] === "string"
    ) {
      const trimmed = (p[key] as string).trim()
      if (!shouldSkipAssetRegistration(p[key] as string, trimmed) && /^blob:/i.test(trimmed)) {
        if (!binaryUrls.has(trimmed)) binaryUrls.set(trimmed, trimmed)
        continue
      }
    }
    registerTextureOrBinaryUrl(p[key], mediaUrls, binaryUrls, { allowOctetStream: true })
  }
  for (const [key, val] of Object.entries(p)) {
    if (
      /^body:\d+:(?:textureUrl|texture-url)$/i.test(key) ||
      key === "particle-texture" ||
      key === "passed-texture" ||
      key === "unpassed-texture"
    ) {
      registerTextureOrBinaryUrl(val, mediaUrls, binaryUrls, { allowOctetStream: true })
    }
  }
  if (Array.isArray(p.matricesJsonUrls) && binaryUrls) {
    for (const u of p.matricesJsonUrls) {
      registerBinaryUrlIfValid(u, binaryUrls, { allowOctetStream: true })
    }
  }
  if (Array.isArray(p.states)) {
    for (const st of p.states) {
      if (st && typeof st === "object") {
        registerTextureOrBinaryUrl(
          (st as Record<string, unknown>).bodyUrl,
          mediaUrls,
          binaryUrls,
          { allowOctetStream: true },
        )
        registerTextureOrBinaryUrl(
          (st as Record<string, unknown>).iconUrl,
          mediaUrls,
          binaryUrls,
          { allowOctetStream: true },
        )
      }
    }
  }
  if (Array.isArray(p.instances) && binaryUrls) {
    for (const inst of p.instances) {
      if (inst && typeof inst === "object") {
        registerBinaryUrlIfValid((inst as Record<string, unknown>).modelUrl, binaryUrls, {
          allowOctetStream: true,
        })
      }
    }
  }
  const panoCluster = p["panorama-textures-cluster"]
  if (panoCluster && typeof panoCluster === "object" && !Array.isArray(panoCluster)) {
    for (const face of ["px", "py", "pz", "nx", "ny", "nz"] as const) {
      const entry = (panoCluster as Record<string, unknown>)[face]
      if (typeof entry === "string") {
        registerTextureOrBinaryUrl(entry, mediaUrls, binaryUrls, { allowOctetStream: true })
      } else if (entry && typeof entry === "object") {
        registerTextureOrBinaryUrl(
          (entry as Record<string, unknown>)["panorama-texture-multi"],
          mediaUrls,
          binaryUrls,
          { allowOctetStream: true },
        )
      }
    }
  }
}

const TRANSPARENT_1X1_PLACEHOLDER_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

const LIGHT3D_RETAINED_NODE_KINDS = new Set<string>([
  "marker",
  "flyline",
  "fence",
  "pipeline",
  "streamer",
  "polygon",
  "heatmap",
  "videoFusion",
  "militaryPlot",
  "transformGroup",
  "spotLight",
  "pointLight",
  "panorama",
])

function isValidLight3dSnapshotUrl(url: unknown): url is string {
  if (typeof url !== "string") return false
  const trimmed = url.trim()
  return trimmed.length > 0 && trimmed !== TRANSPARENT_1X1_PLACEHOLDER_PNG
}

export function sceneHasValidLight3dSnapshot(doc: TwinSceneDocument): boolean {
  for (const cam of doc.cameras ?? []) {
    if (isValidLight3dSnapshotUrl(cam.light3dPrerenderUrl)) return true
    for (const snap of cam.fast3dSnapshots ?? []) {
      if ((snap.images ?? []).some((u) => isValidLight3dSnapshotUrl(u))) return true
    }
  }
  return false
}

function collectTwinSceneAssetUrls(
  doc: TwinSceneDocument,
  mediaUrls: Map<string, string>,
  binaryUrls: Map<string, string>,
) {
  // DEF-TWIN-03 + DEF-TWIN-02: when Light-3D is forced on AND a valid snapshot exists,
  // skip downloading heavy culled 3D model/terrain binary assets while retaining plotting overlays.
  const cullHeavyForLight3d =
    doc.sceneSettings?.light3d?.mode === "on" && sceneHasValidLight3dSnapshot(doc)
  const retainedMaterialIds = cullHeavyForLight3d
    ? new Set(
        (doc.nodes ?? [])
          .filter((n) => LIGHT3D_RETAINED_NODE_KINDS.has(n.kind) && typeof n.materialId === "string")
          .map((n) => n.materialId as string),
      )
    : undefined

  if (doc.sceneSettings?.compass?.visible) {
    registerImageUrlIfValid(doc.sceneSettings.compass.backgroundImage, mediaUrls)
    registerImageUrlIfValid(doc.sceneSettings.compass.needleImage, mediaUrls)
  }
  registerBinaryUrlIfValid(doc.sceneSettings?.quality?.warmupFile, binaryUrls, {
    allowOctetStream: true,
  })
  registerBinaryUrlIfValid(doc.sceneSettings?.postProcess?.colorGrading?.lutUrl, binaryUrls, {
    allowOctetStream: true,
    allowTextLut: true,
  })

  if (!cullHeavyForLight3d) {
    registerBinaryUrlIfValid(doc.sky?.hdriUrl, binaryUrls, { allowOctetStream: true })
    registerImageUrlIfValid(doc.sky?.hdriUrl, mediaUrls)
    registerBinaryUrlIfValid(doc.sky?.ibl?.url, binaryUrls, { allowOctetStream: true })
    registerImageUrlIfValid(doc.sky?.ibl?.url, mediaUrls)
    registerBinaryUrlIfValid(doc.sky?.clouds?.densityMapUrl, binaryUrls, { allowOctetStream: true })
    registerImageUrlIfValid(doc.sky?.clouds?.densityMapUrl, mediaUrls)
    for (const u of doc.sky?.skyTexturesCluster ?? []) {
      registerBinaryUrlIfValid(u, binaryUrls, { allowOctetStream: true })
      registerImageUrlIfValid(u, mediaUrls)
    }
  }

  for (const cam of doc.cameras ?? []) {
    if (isValidLight3dSnapshotUrl(cam.light3dPrerenderUrl)) {
      registerImageUrlIfValid(cam.light3dPrerenderUrl, mediaUrls)
    }
    if (
      !cullHeavyForLight3d &&
      cam.presetAvatar &&
      isBinaryAssetUrl(cam.presetAvatar, { allowOctetStream: true })
    ) {
      registerBinaryUrlIfValid(cam.presetAvatar, binaryUrls, { allowOctetStream: true })
    }
    for (const snap of cam.fast3dSnapshots ?? []) {
      for (const img of snap.images ?? []) {
        if (isValidLight3dSnapshotUrl(img)) {
          registerImageUrlIfValid(img, mediaUrls)
        }
      }
    }
  }

  for (const mat of doc.materials ?? []) {
    if (retainedMaterialIds && !retainedMaterialIds.has(mat.id)) {
      continue
    }
    if (mat.pbr) {
      for (const u of [
        mat.pbr.albedoTextureUrl,
        mat.pbr.roughnessMetallicTextureUrl,
        mat.pbr.normalTextureUrl,
        mat.pbr.emissiveTextureUrl,
        mat.pbr.lightmapTextureUrl,
        mat.pbr.alphaTextureUrl,
        mat.pbr.aoTextureUrl,
      ]) {
        registerTextureOrBinaryUrl(u, mediaUrls, binaryUrls, { allowOctetStream: true })
      }
    }
    if (mat.water?.flowMapUrl) {
      registerTextureOrBinaryUrl(mat.water.flowMapUrl, mediaUrls, binaryUrls, {
        allowOctetStream: true,
      })
    }
    if (mat.props && typeof mat.props === "object") {
      collectRecordAssetUrls(mat.props, mediaUrls, binaryUrls)
    }
  }

  for (const node of doc.nodes ?? []) {
    if (cullHeavyForLight3d && !LIGHT3D_RETAINED_NODE_KINDS.has(node.kind)) {
      continue
    }
    const p = node.props
    if (node.kind === "panorama") {
      const rec = p && typeof p === "object" ? p : {}
      const rawMode = typeof rec.textureMode === "string"
        ? rec.textureMode
        : typeof rec["panorama-texture-type"] === "string"
          ? rec["panorama-texture-type"]
          : "single"
      const rawMedia = rec.mediaType ?? rec["panorama-type-video"]
      if (rawMode !== "cube" && rawMode !== "multi" && rawMedia !== "video" && rawMedia !== true) {
        const explicitTex =
          typeof rec.textureUrl === "string" && rec.textureUrl.trim() && !rec.textureUrl.startsWith("resources/")
            ? rec.textureUrl.trim()
            : typeof rec["panorama-texture"] === "string" &&
                rec["panorama-texture"].trim() &&
                !rec["panorama-texture"].startsWith("resources/")
              ? rec["panorama-texture"].trim()
              : ""
        if (!explicitTex && rec["panorama-texture"] !== "") {
          const presetId =
            typeof rec.presetId === "string" && rec.presetId.trim()
              ? rec.presetId.trim()
              : typeof rec.preset === "string" && rec.preset.trim()
                ? rec.preset.trim()
                : "clear"
          registerImageUrlIfValid(`/kits/panorama/${presetId}.webp`, mediaUrls)
        }
      }
    }
    if (!p || typeof p !== "object") continue
    if (p.isMap3d === true) continue
    collectRecordAssetUrls(p, mediaUrls, binaryUrls)
    if (node.kind === "gisImagery") {
      collectGisImageryTileUrls(p, mediaUrls, undefined, doc.sceneSettings?.worldOrigin)
    } else if (node.kind === "gisTerrain") {
      const rawTerrainUrl =
        (typeof p.url === "string" && p.url.trim()) ||
        (typeof p.urlTemplate === "string" && p.urlTemplate.trim()) ||
        (typeof p.heightmapUrl === "string" && p.heightmapUrl.trim()) ||
        ""
      if (rawTerrainUrl && hasUrlTemplatePlaceholders(rawTerrainUrl)) {
        const [lon, lat] = resolveGisFocusLonLat(p, doc.sceneSettings?.worldOrigin)
        const z = Math.max(0, Math.min(14, Math.trunc(Number(p.terrainZoom ?? 10) || 10)))
        const [tx, ty] = lonLatToSlippyTile(lon, lat, z)
        const concrete = expandGisTileUrlTemplate(rawTerrainUrl, z, tx, ty)
        if (!hasUrlTemplatePlaceholders(concrete)) {
          registerImageUrlIfValid(concrete, mediaUrls)
        }
      }
    }
  }
}

export function collectDocumentBinaryAssetUrls(input: TwinDocumentInput): Map<string, string> {
  const mediaUrls = new Map<string, string>()
  const binaryUrls = new Map<string, string>()
  const collectBoard = (board: TwinBoardInput | null | undefined, depth: number) => {
    if (!board) return
    const scene = upgradeTwinScene(board.scene)
    if (hasTwinV2Fields(scene)) {
      collectTwinSceneAssetUrls({ ...scene, schemaVersion: 2 }, mediaUrls, binaryUrls)
    }
    for (const layer of board.scene.cuboids ?? []) {
      const editable = layer as EditableLayer
      if (editable.kit) {
        const isScene3dKit = (editable.kit.widgetType || "") === "widget.3d.city-builder"
        try {
          const encoded = encodeKitSnapshot(editable)
          if (encoded) {
            for (const [key, url] of encoded.binaryAssetUrls) {
              if (key && url && !shouldSkipAssetRegistration(url, url.trim()) && !binaryUrls.has(key)) {
                binaryUrls.set(key, url)
              }
            }
          }
        } catch {
          // ignore malformed kit layers during binary URL scan
        }
        for (const url of collectKitTextureUrls(editable)) {
          registerBinaryUrlIfValid(url, binaryUrls, { allowOctetStream: isScene3dKit })
        }
      }
      if (editable.presetId === "3d-equipment" || editable.widgetConfig?.content) {
        registerBinaryUrlIfValid(editable.widgetConfig?.content, binaryUrls, {
          allowOctetStream: editable.presetId === "3d-equipment",
        })
      }
      if (
        editable.nodeExt &&
        typeof editable.nodeExt === "object" &&
        !Array.isArray(editable.nodeExt) &&
        editable.nodeExt.isMap3d !== true
      ) {
        collectRecordAssetUrls(editable.nodeExt, mediaUrls, binaryUrls)
      }
      if (depth === 0 && layer.twinScene) {
        collectBoard(
          {
            id: `${layer.id ?? "layer"}-twin`,
            name: layer.name ?? layer.id ?? "3D 场景",
            scene: { ...layer.twinScene, view: "scene" },
            settings: layer.twinScene.settings,
          },
          depth + 1,
        )
      }
    }
  }
  collectBoard(input.activeBoard, 0)
  collectBoard(input.foreboard, 0)
  collectBoard(input.backboard, 0)
  return binaryUrls
}

function buildTwinSceneSettingsT(
  ss: TwinSceneSettings | undefined,
  mediaUrls?: Map<string, string>,
): TwinSceneSettingsT {
  const wo = ss?.worldOrigin
  const worldOrigin = new TwinWorldOriginSettingsT(
    Boolean(wo?.adaptive),
    clampFinite(wo?.lon, 120.0, -180, 180),
    clampFinite(wo?.lat, 30.28, -90, 90),
    clampFinite(wo?.alt, 0.0, -12_000, 100_000),
    wo?.activePresetIndex !== undefined,
    Math.trunc(clampFinite(wo?.activePresetIndex, 0, 0, 1024)),
    (wo?.presets ?? []).map(
      (p) =>
        new TwinWorldOriginPresetT(
          p.name || "默认原点",
          clampFinite(p.lon, 120.0, -180, 180),
          clampFinite(p.lat, 30.28, -90, 90),
          clampFinite(p.alt, 0.0, -12_000, 100_000),
        ),
    ),
  )

  const dn = ss?.dayNight
  const dayNight = new TwinDayNightSettingsT(
    mapDayNightMode(dn?.mode),
    clampFinite(dn?.hour, 12.0, 0, 24),
    clampFinite(dn?.cycleMinutes, 10.0, 0.001, 1440),
    Math.trunc(clampFinite(dn?.timezone, 8, -12, 14)),
  )

  const l3d = ss?.light3d
  const light3d = new TwinLight3dSettingsT(
    mapLight3dMode(l3d?.mode),
    Math.trunc(clampFinite(l3d?.minGpuScore, 0, 0, 10_000)),
    BigInt(Math.max(0, Math.trunc(clampFinite(l3d?.cacheBytes, 512, 0, 10_000_000_000)))),
  )

  const q = ss?.quality
  const msaaRaw = Math.trunc(clampFinite(q?.msaaSamples, 8, 1, 8))
  const msaaSamples = msaaRaw === 1 || msaaRaw === 2 || msaaRaw === 4 || msaaRaw === 8 ? msaaRaw : 8
  const quality = new TwinRenderQualitySettingsT(
    mapAaMode(q?.aa),
    msaaSamples,
    mapResMode(q?.resolutionMode),
    clampFinite(q?.resolutionScale, 1.0, 0.1, 4.0),
    Boolean(q?.highPosPrecision),
    Boolean(q?.highColorPrecision),
    Boolean(q?.disablePrepass),
    Boolean(q?.preloadSsr),
    q?.preloadVolumetricLight ?? true,
    Boolean(q?.preloadAo),
    Boolean(q?.preloadContactShadow),
    optSafeWireUrl(q?.warmupFile),
    Boolean(q?.highDepthPrecision),
  )

  const pp = ss?.postProcess
  const postProcess = new TwinPostProcessSettingsT(
    clampFinite(pp?.contrast, 1.0, 0, 5),
    clampFinite(pp?.saturation, 0.0, -100, 100),
    clampFinite(pp?.hue, 0.0, 0, 360),
    clampFinite(pp?.hueIntensity, 0.0, -100, 100),
    clampFinite(pp?.brightness, 0.0, -100, 100),
    mapToneMapping(pp?.toneMapping ?? "none"),
    new TwinVignetteSettingsT(
      Boolean(pp?.vignette?.enabled),
      clampFinite(pp?.vignette?.weight, 10.0, 0, 100),
      safeColor(pp?.vignette?.color, "#000000"),
    ),
    new TwinDitheringSettingsT(
      Boolean(pp?.dithering?.enabled),
      clampFinite(pp?.dithering?.intensity, 0.12, 0, 10),
    ),
    new TwinColorGradingSettingsT(
      Boolean(pp?.colorGrading?.enabled),
      optSafeWireUrl(pp?.colorGrading?.lutUrl),
      clampFinite(pp?.colorGrading?.intensity, 1.0, 0, 10),
    ),
    new TwinExposureSettingsT(
      mapExposureMode(pp?.exposure?.mode),
      clampFinite(pp?.exposure?.value, 1.0, 0, 100),
      clampFinite(pp?.exposure?.compensation, 0.0, -20, 20),
      clampFinite(pp?.exposure?.speedUp, 3.0, 0, 100),
      clampFinite(pp?.exposure?.speedDown, 1.0, 0, 100),
      clampFinite(pp?.exposure?.lowPercent, 10.0, 0, 100),
      clampFinite(pp?.exposure?.highPercent, 90.0, 0, 100),
    ),
    new TwinBloomSettingsT(
      Boolean(pp?.bloom?.enabled),
      clampFinite(pp?.bloom?.weight, 1.0, 0, 10),
      clampFinite(pp?.bloom?.textureRatio, 1.0, 0.05, 1),
      clampFinite(pp?.bloom?.kernel, 0.3, 0, 512),
      safeOptColor(pp?.bloom?.tint),
    ),
    new TwinGlowSettingsT(
      Boolean(pp?.glow?.enabled),
      clampFinite(pp?.glow?.intensity, 1.0, 0, 10),
      clampFinite(pp?.glow?.mainTextureRatio, 0.5, 0.05, 1),
    ),
    new TwinSsrSettingsT(
      Boolean(pp?.ssr?.enabled),
      clampFinite(pp?.ssr?.strength, 5.0, 0, 10),
      clampFinite(pp?.ssr?.attenuation, 1.0, 0, 10),
      clampFinite(pp?.ssr?.blurStrength, 0.03, 0, 10),
      Boolean(pp?.ssr?.highPrecisionEdge),
    ),
    new TwinAoSettingsT(
      Boolean(pp?.ao?.enabled),
      mapAoMode(pp?.ao?.mode),
      clampFinite(pp?.ao?.ssaoStrength, 1.0, 0, 10),
      clampFinite(pp?.ao?.ssaoRadius, 1.0, 0.01, 100),
      clampFinite(pp?.ao?.gtaoMaxDistance, 10.0, 0.01, 1000),
      clampFinite(pp?.ao?.gtaoMaxPixel, 10.0, 1, 512),
      clampFinite(pp?.ao?.gtaoDarkFactor, 1.0, 0, 5),
      Math.trunc(clampFinite(pp?.ao?.gtaoSteps, 6, 1, 64)),
    ),
    new TwinMotionBlurSettingsT(
      Boolean(pp?.motionBlur?.enabled),
      clampFinite(pp?.motionBlur?.strength, 1.0, 0, 10),
      Math.trunc(clampFinite(pp?.motionBlur?.samples, 32, 1, 64)),
      Boolean(pp?.motionBlur?.perObject),
    ),
    new TwinDofSettingsT(
      Boolean(pp?.dof?.enabled),
      clampFinite(pp?.dof?.factor, 10.0, 0.1, 32),
      clampFinite(pp?.dof?.focusDistance, 2000.0, 0.01, 1_000_000),
      mapDofBlur(pp?.dof?.blurLevel),
    ),
    new TwinHeatDistortionSettingsT(
      Boolean(pp?.heatDistortion?.enabled),
      clampFinite(pp?.heatDistortion?.strength, 1.0, 0, 5),
      clampFinite(pp?.heatDistortion?.density, 1.0, 0, 100),
      clampFinite(pp?.heatDistortion?.frequency, 1.0, 0, 100),
    ),
  )

  const comp = ss?.compass
  const compBg = optSafeWireUrl(comp?.backgroundImage)
  const compNeedle = optSafeWireUrl(comp?.needleImage)
  if (mediaUrls) {
    registerImageUrlIfValid(compBg, mediaUrls)
    registerImageUrlIfValid(compNeedle, mediaUrls)
  }
  const compass = new TwinCompassSettingsT(
    Boolean(comp?.visible),
    asVec2T(comp?.offset, [20, 20]),
    asVec2T(comp?.size, [48, 48]),
    compBg,
    compNeedle,
    comp?.scaleCompensation !== false,
  )

  const grid = new TwinGridSettingsT(
    Boolean(ss?.grid?.enabled),
    clampFinite(ss?.grid?.size, 100, 1, 100_000),
    clampFinite(ss?.grid?.step, 10, 0.01, 10_000),
  )

  return new TwinSceneSettingsT(
    worldOrigin,
    dayNight,
    optStr(ss?.mainCameraId),
    Boolean(ss?.useCesiumCamera),
    mapViewportShading(ss?.viewportShading),
    mapSceneDimMode(ss?.sceneMode),
    light3d,
    quality,
    postProcess,
    compass,
    ss?.axisHelper !== false,
    clampFinite(ss?.plotScale, 1.0, 0.01, 1000),
    grid,
    safeOptColor(ss?.background),
    Boolean(ss?.childSelectionExclusive),
  )
}

function buildTwinSkySettingsT(sky: TwinSkySettings | undefined): TwinSkySettingsT {
  const sun = sky?.sun
  const sunT = new TwinSunSettingsT(
    clampFinite(sun?.intensity, 5.0, 0, 100_000),
    safeColor(sun?.color, "#ffffff"),
    clampFinite(sun?.azimuthDeg, 0.0, -360, 360),
    sun?.affectSky !== false,
    sun?.atmosphereTint !== false,
    sun?.shadowsEnabled !== false,
    mapShadowKind(sun?.shadowType),
    Math.trunc(clampFinite(sun?.cascades, 3, 1, 4)),
    Math.trunc(clampFinite(sun?.shadowResolution, 4096, 256, 8192)),
    clampFinite(sun?.shadowStrength, 1.0, 0, 1),
    clampFinite(sun?.shadowBias, 0.0005, 0, 1),
    Boolean(sun?.spatialAdaptive),
    clampFinite(sun?.spatialSizeM, 200.0, 1, 100_000),
    Math.trunc(clampFinite(sun?.refreshInterval, 1, 0, 60)),
    Boolean(sun?.cullOutsideFrustum),
    clampFinite(sun?.maxBuildingHeight, 100.0, 0, 10_000),
    new TwinGodRaysSettingsT(
      Boolean(sun?.godRays?.enabled),
      clampFinite(sun?.godRays?.intensity, 0.5, 0, 10),
      clampFinite(sun?.godRays?.maxBrightness, 2.0, 0, 20),
      safeColor(sun?.godRays?.color, "#ffffff"),
    ),
    new TwinContactShadowsSettingsT(
      Boolean(sun?.contactShadows?.enabled),
      clampFinite(sun?.contactShadows?.intensity, 0.2, 0, 1),
      Math.trunc(clampFinite(sun?.contactShadows?.stepCount, 8, 1, 100)),
      clampFinite(sun?.contactShadows?.rayLength, 500.0, 0, 10_000),
    ),
    clampFinite(sun?.shadowBias2, 0.00005, 0, 1),
    clampFinite(sun?.shadowNormalBias, 0.0001, 0, 1),
    clampFinite(sun?.shadowNormalBias2, 0.0001, 0, 1),
    mapShadowRangeMode(sun?.shadowRangeMode),
    Boolean(sun?.autoCalcShadowZBounds),
    asVec3T(sun?.shadowAreaCenter, [0, 0, 0]),
    sun?.shadowAreaSize ? asVec3T(sun.shadowAreaSize, [0, 0, 0]) : null,
    clampFinite(sun?.shadowFrustumSize, 1024.0, 1, 100_000),
    clampFinite(sun?.shadowLambda, 1.0, 0, 10),
    safeOptColor(sun?.sunShadowFillLightColor),
  )

  const amb = sky?.ambient
  const ambientT = new TwinAmbientLightSettingsT(
    clampFinite(amb?.intensity, 0.1, 0, 100),
    safeColor(amb?.topColor, "#ffffff"),
    safeColor(amb?.bottomColor, "#222222"),
  )

  const ibl = sky?.ibl
  const iblT = new TwinIblSettingsT(
    mapIblSource(ibl?.source),
    optSafeAssetUrl(ibl?.url),
    clampFinite(ibl?.reflectionIntensity, 1.0, 0, 100),
    clampFinite(ibl?.diffuseIntensity, 0.0, 0, 100),
    clampFinite(ibl?.rotationDeg, 0.0, -360, 360),
  )

  const cl = sky?.clouds
  const cloudsT = new TwinVolumetricCloudSettingsT(
    Boolean(cl?.enabled),
    mapCloudQuality(cl?.quality),
    Math.trunc(clampFinite(cl?.primarySteps, 48, 4, 1024)),
    Math.trunc(clampFinite(cl?.lightSteps, 8, 1, 64)),
    optStr(cl?.cloudType),
    optStr(cl?.controlMode),
    Boolean(cl?.useCloudMap),
    clampFinite(cl?.density, 0.35, 0, 1),
    clampFinite(cl?.coverage, 0.5, 0, 1),
    clampFinite(cl?.repeat, 3.5, 0.01, 100),
    clampFinite(cl?.erosionStrength, 1.0, 0, 1),
    clampFinite(cl?.erosionRepeat, 80.0, 0.01, 100),
    clampFinite(cl?.altitudeM, 1500.0, 0, 100_000),
    clampFinite(cl?.thicknessM, 4000.0, 1, 50_000),
    safeColor(cl?.color, "#ffffff"),
    safeColor(cl?.scatterColor, "#000000"),
    clampFinite(cl?.cirrusRatio, 1.0, 0, 1),
    optStr(cl?.cirrusType),
    clampFinite(cl?.cirrusDensity, 1.0, 0, 2),
    cl?.independentWind !== false,
    clampFinite(cl?.windSpeedKmh, 50.0, 0, 500),
    clampFinite(cl?.windDirDeg, 0.0, -360, 360),
    Boolean(cl?.castShadows),
    optSafeAssetUrl(cl?.densityMapUrl),
  )

  const fg = sky?.fog
  const fogT = new TwinFogSettingsT(
    Boolean(fg?.enabled),
    clampFinite(fg?.density, 0.0, 0, 1),
    clampFinite(fg?.heightFalloff, 0.2, 0, 10),
    clampFinite(fg?.heightOffset, 0.0, -10_000, 10_000),
    clampFinite(fg?.maxOpacity, 1.0, 0, 1),
    clampFinite(fg?.startDistance, 0.0, 0, 1_000_000),
    clampFinite(fg?.endDistance, 0.0, 0, 1_000_000),
    clampFinite(fg?.maxViewAltitudeM, 65536.0, 1, 1_000_000),
    safeColor(fg?.color, "#000000"),
    fg?.affectByAtmosphere !== false,
    fg?.affectBySun !== false,
    clampFinite(fg?.sunScatterExponent, 2.0, 0, 128),
    clampFinite(fg?.sunScatterStart, 0.0, 0, 1_000_000),
    clampFinite(fg?.secondaryDensity, 0.0, 0, 1),
    clampFinite(fg?.secondaryFalloff, 0.2, 0, 10),
    clampFinite(fg?.secondaryOffset, 0.0, -10_000, 10_000),
    Boolean(fg?.volumetricEnabled),
    clampFinite(fg?.volumetricExtinctionRange, 500.0, 1, 100_000),
    safeColor(fg?.volumetricColor, "#ffffff"),
  )

  const atm = sky?.atmosphere
  const atmosphereT = new TwinAtmosphereSettingsT(
    safeColor(atm?.groundColor, "#000000"),
    atm?.aerialPerspective !== false,
    clampFinite(atm?.multiScattering, 1.0, 0, 10),
    clampFinite(atm?.rayleighExponent, 8.0, 0.01, 80),
    clampFinite(atm?.rayleighScale, 0.0331, 0, 10),
    clampFinite(atm?.mieExponent, 1.2, 0.01, 12),
    clampFinite(atm?.mieScale, 0.003996, 0, 10),
    clampFinite(atm?.anisotropy, 0.8, -1, 1),
    clampFinite(atm?.mieAbsorptionScale, 0.00444, 0, 10),
  )

  const we = sky?.weather
  const weatherT = new TwinWeatherSettingsT(
    clampFinite(we?.windSpeed, 25.0, 0, 500),
    clampFinite(we?.windDirDeg, 0.0, -360, 360),
    mapWeatherKind(we?.weatherType),
    clampFinite(we?.rainIntensity, 1.0, 0, 10),
    clampFinite(we?.puddleIntensity, 0.0, 0, 1),
    clampFinite(we?.lightningFrequency, 1.0, 0, 100),
    clampFinite(we?.snowIntensity, 1.0, 0, 10),
    clampFinite(we?.snowAccumulation, 0.0, 0, 1),
  )

  const bd = sky?.birds
  const birdsT = new TwinBirdFlockSettingsT(
    Boolean(bd?.enabled),
    asVec3T(bd?.position, [0, 150, 0]),
    clampFinite(bd?.range, 30.0, 0.1, 10_000),
    Math.trunc(clampFinite(bd?.count, 30, 0, 10_000)),
    asVec3T(bd?.positionRange, [500, 50, 500]),
  )

  const ns = sky?.nightSky
  const nightSkyT = new TwinNightSkySettingsT(
    clampFinite(ns?.starry, 0.7, 0, 1),
    clampFinite(ns?.lunarPhase, 0.0, -100, 100),
    clampFinite(ns?.moonScale, 1.0, 0.01, 100),
  )

  const rawCluster = sky?.skyTexturesCluster ?? []
  const hasBlankCubeSlots =
    rawCluster.length === 6 &&
    rawCluster.some((u) => typeof u === "string" && u.trim().length === 0)
  let cluster: string[]
  if (hasBlankCubeSlots) {
    const mapped = rawCluster.map((u) => {
      if (typeof u !== "string" || u.trim().length === 0) return ""
      return optSafeAssetUrl(u) ?? ""
    })
    cluster = mapped.some((u) => u.length > 0) ? mapped : []
  } else {
    cluster = rawCluster
      .map((u) => optSafeAssetUrl(u))
      .filter((u): u is string => u !== null)
  }

  return new TwinSkySettingsT(
    mapSkyType(sky?.type),
    optSafeAssetUrl(sky?.hdriUrl),
    safeOptColor(sky?.skyColor),
    clampFinite(sky?.skyAlpha, 1.0, 0, 1),
    optStr(sky?.skyTextureType),
    clampFinite(sky?.skyMapIntensity, 1.0, 0, 100),
    clampFinite(sky?.lensFlareIntensity, 1.0, 0, 1),
    sunT,
    ambientT,
    iblT,
    cloudsT,
    fogT,
    atmosphereT,
    weatherT,
    birdsT,
    cluster,
    nightSkyT,
    Boolean(sky?.allowPick),
    clampFinite(sky?.pickDistance, 200.0, 0, 100_000),
  )
}

function buildTwinCameraT(cam: TwinCameraDef, idx: number): TwinCameraDefT {
  const id = (cam.id || "").trim() || `cam-${idx + 1}`
  const p = cam.pose?.position ?? [11, 8.5, 13]
  const t = cam.pose?.target ?? [0, 0.7, 0]
  const pose = new CameraPoseT(
    new Vec3T(
      clampFinite(p[0], 11, -MAX_CAMERA_POS, MAX_CAMERA_POS),
      clampFinite(p[1], 8.5, -MAX_CAMERA_POS, MAX_CAMERA_POS),
      clampFinite(p[2], 13, -MAX_CAMERA_POS, MAX_CAMERA_POS),
    ),
    new Vec3T(
      clampFinite(t[0], 0, -MAX_CAMERA_POS, MAX_CAMERA_POS),
      clampFinite(t[1], 0.7, -MAX_CAMERA_POS, MAX_CAMERA_POS),
      clampFinite(t[2], 0, -MAX_CAMERA_POS, MAX_CAMERA_POS),
    ),
  )
  const zNearHint = cam.zDistance?.[0]
  const zFarHint = cam.zDistance?.[1]
  const near = clampFinite(cam.near ?? zNearHint, 0.1, 0.001, 10_000)
  const far = Math.max(near + 1, clampFinite(cam.far ?? zFarHint, 10_000, near + 1, 10_000_000))
  const fov = normalizeFovDeg(cam.fov, 45)

  const lim = cam.limits
  const limits = new TwinCameraLimitsT(
    clampFinite(lim?.minRadius, 0.5, 0.001, 100_000),
    clampFinite(lim?.maxRadius, 5000, 0.1, 10_000_000),
    clampFinite(lim?.minBetaDeg, 2, -180, 180),
    clampFinite(lim?.maxBetaDeg, 88, -180, 180),
    clampFinite(lim?.minAlphaDeg, -360, -3600, 3600),
    clampFinite(lim?.maxAlphaDeg, 360, -3600, 3600),
  )

  const iner = cam.inertia
  const normalizeDamping = (raw: number | undefined, fallback: number): number => {
    if (raw === undefined || !Number.isFinite(raw) || raw < 0) return fallback
    if (raw <= 1) return clampFinite(raw, fallback, 0, 1)
    return clampFinite(1 - 100 / raw, fallback, 0.1, 0.98)
  }
  const inertia = new TwinCameraInertiaT(
    Boolean(iner?.customControls),
    clampFinite(iner?.wheelSensitivity, 1, 0.01, 100),
    clampFinite(iner?.zoomInertia, 0.85, 0, 1),
    clampFinite(iner?.panSensitivity, 1, 0.01, 100),
    clampFinite(iner?.panInertia, 0.85, 0, 1),
    normalizeDamping(iner?.rotationDampingX, 0.85),
    normalizeDamping(iner?.rotationDampingY, 0.85),
  )

  const ar = cam.autoRotate
  const autoRotate = new TwinAutoRotateSettingsT(
    Boolean(ar?.enabled),
    clampFinite(ar?.speed, 0.3, -100, 100),
  )

  const presets = (cam.presets ?? []).map(
    (pv, pIdx) =>
      new TwinCameraPresetViewT(
        pv.id || `preset-${pIdx + 1}`,
        pv.name || `视角 ${pIdx + 1}`,
        asVec3T(pv.position, [11, 8.5, 13]),
        asVec3T(pv.target, [0, 0.7, 0]),
        Math.max(0, clampFinite(pv.durationSec, 1, 0, 3600)),
        pv.fov !== undefined ? normalizeFovDeg(pv.fov, 45) : 0.0,
        pv.fov !== undefined,
        pv.rotationDeg ? asVec3T(pv.rotationDeg, [0, 0, 0]) : null,
        Boolean(pv.rotationDeg),
      ),
  )

  const walkPath = (cam.walkPath ?? []).map((pt) => asVec3T(pt, [0, 0, 0]))
  const col = cam.collision
  const collision = col
    ? new TwinCameraCollisionT(
        Boolean(col.enabled),
        asVec3T(col.size, [0.8, 1.8, 0.8]),
        col.gravity !== false,
        col.jump !== false,
        Boolean(col.lockPointer),
      )
    : null

  const zDistRaw = cam.zDistance ?? [Math.max(0.01, near), Math.max(near + 1, far)]
  const zNear = clampFinite(zDistRaw[0], near, 0.001, 10_000)
  const zFar = Math.max(zNear + 0.1, clampFinite(zDistRaw[1], far, zNear + 0.1, 10_000_000))

  const fast3dSnapshots = (cam.fast3dSnapshots ?? []).map(
    (s) =>
      new TwinFast3dSnapshotT(
        s.name || "snapshot",
        (s.images ?? [])
          .map((u) => optSafeWireUrl(u))
          .filter((u): u is string => u !== null),
        optStr(s.viewpoint),
      ),
  )

  return new TwinCameraDefT(
    id,
    cam.name || "相机",
    mapCameraKind(cam.kind),
    optSafeWireUrl(cam.presetAvatar),
    pose,
    Boolean(cam.ortho),
    cam.orthoWidth !== undefined,
    cam.orthoWidth !== undefined ? clampFinite(cam.orthoWidth, 40, 0.01, 10_000_000) : 40,
    fov,
    near,
    far,
    limits,
    inertia,
    autoRotate,
    presets,
    optStr(cam.initialPresetId),
    walkPath,
    collision,
    clampFinite(cam.speed, 5, 0, 10_000),
    optStr(cam.followTargetId),
    optSafeWireUrl(cam.light3dPrerenderUrl),
    Boolean(cam.spatialDetection),
    clampFinite(cam.followDistance, 10.0, 0, 100_000),
    cam.followDistanceLimits ? asVec2T(cam.followDistanceLimits, [1, 100]) : null,
    clampFinite(cam.followHeightOffset, 3.0, -10_000, 10_000),
    cam.followHeightOffsetLimits ? asVec2T(cam.followHeightOffsetLimits, [0, 50]) : null,
    clampFinite(cam.followRotationDeg, 0.0, -360, 360),
    cam.followRotationLimits ? asVec2T(cam.followRotationLimits, [-180, 180]) : null,
    clampFinite(cam.viewSize, 0.8, 0.01, 1.0),
    new Vec2T(zNear, zFar),
    asVec2T(cam.screenOffset, [0, 0]),
    Boolean(cam.preheatOnInit),
    Boolean(cam.earthPerspective),
    (cam.perspectiveVector ?? []).filter((v) => Number.isFinite(v)),
    cam.fast3dIndex !== undefined ? Math.trunc(cam.fast3dIndex) : -1,
    fast3dSnapshots,
    Boolean(cam.wheelFov),
    cam.limitUpMove !== false,
    cam.arrowKeyControl !== false,
    clampFinite(cam.angularSpeed, 1.0, 0, 100),
    clampFinite(cam.panningSpeed, 1.0, 0, 100),
    clampFinite(cam.wheelPrecision, 3.0, 0, 100),
    asVec3T(cam.rotationDeg, [0, 0, 0]),
    Boolean(cam.cameraDistanceCheck),
    optStr(cam.checkCamera),
  )
}

function mapNormalSpace(raw: string | undefined): TwinNormalSpace {
  return raw === "object" ? TwinNormalSpace.Object_ : TwinNormalSpace.Tangent
}

function mapTransparencyMode(raw: string | undefined): TwinTransparencyMode {
  switch (raw) {
    case "alphaTest":
      return TwinTransparencyMode.AlphaTest
    case "alphaBlend":
      return TwinTransparencyMode.AlphaBlend
    case "alphaTestAndBlend":
      return TwinTransparencyMode.AlphaTestAndBlend
    default:
      return TwinTransparencyMode.Opaque
  }
}

export function mapAlphaBlendMode(raw: string | undefined): TwinAlphaBlendMode {
  switch (raw) {
    case "0":
    case "disable":
      return TwinAlphaBlendMode.Disable
    case "1":
    case "add":
      return TwinAlphaBlendMode.Add
    case "2":
    case "combine":
      return TwinAlphaBlendMode.Combine
    case "3":
    case "subtract":
      return TwinAlphaBlendMode.Subtract
    case "4":
    case "multiply":
      return TwinAlphaBlendMode.Multiply
    case "5":
    case "maximized":
      return TwinAlphaBlendMode.Maximized
    case "6":
    case "oneOne":
      return TwinAlphaBlendMode.OneOne
    case "7":
    case "8":
    case "preMultiplied":
    case "preMultipliedPorterDuff":
      return TwinAlphaBlendMode.PreMultiplied
    case "9":
    case "interpolate":
      return TwinAlphaBlendMode.Interpolate
    case "10":
    case "screenMode":
      return TwinAlphaBlendMode.ScreenMode
    default:
      return TwinAlphaBlendMode.Combine
  }
}

export function buildTwinPbrT(p: TwinPbrMaterialConfig): TwinPbrMaterialConfigT {
  const pExt = p as TwinPbrMaterialConfig & { alphaCutOff?: number; alphaCutoff?: number }
  const resolvedEmissiveColor = safeColor(p.emissiveColor, "#000000")
  const defaultEmissiveIntensity =
    Boolean(p.emissiveTextureUrl?.trim()) || resolvedEmissiveColor.toLowerCase() !== "#000000"
      ? 1.0
      : 0.0
  const transparencyMode =
    p.transparencyMode === "adaptive" || p.transparencyMode === undefined
      ? Boolean(p.albedoAlphaChannel) ||
        Boolean(p.alphaTextureUrl?.trim()) ||
        (typeof p.alpha === "number" && Number.isFinite(p.alpha) && p.alpha < 0.999)
        ? TwinTransparencyMode.AlphaBlend
        : TwinTransparencyMode.Opaque
      : mapTransparencyMode(p.transparencyMode)
  return new TwinPbrMaterialConfigT(
    p.lit !== false,
    clampFinite(p.ior, 1.5, 0.1, 5.0),
    Boolean(p.unlit),
    Boolean(p.disableLighting),
    p.backfaceCulling !== false,
    Boolean(p.twoSidedLighting),
    p.receiveVideoFusion !== false,
    p.receiveSnow !== false,
    p.receiveWater !== false,
    p.receiveAoRegion !== false,
    safeColor(p.albedoColor, "#ffffff"),
    optSafeWireUrl(p.albedoTextureUrl),
    asVec2T(p.albedoUvScale, [1, 1]),
    asVec2T(p.albedoUvOffset, [0, 0]),
    Math.trunc(clampFinite(p.albedoUvSet, 0, 0, 8)),
    clampFinite(p.albedoStrength, 1.0, 0, 100),
    Boolean(p.albedoAlphaChannel),
    clampFinite(p.roughness, 0.5, 0, 1),
    clampFinite(p.metallic, 0.0, 0, 1),
    optSafeWireUrl(p.roughnessMetallicTextureUrl),
    Math.trunc(clampFinite(p.roughnessMetallicUvSet, 0, 0, 8)),
    optSafeWireUrl(p.normalTextureUrl),
    Math.trunc(clampFinite(p.normalUvSet, 0, 0, 8)),
    clampFinite(p.normalStrength, 1.0, 0, 100),
    mapNormalSpace(p.normalSpace),
    resolvedEmissiveColor,
    Boolean(p.emissiveNightOnly),
    optSafeWireUrl(p.emissiveTextureUrl),
    clampFinite(p.emissiveIntensity, defaultEmissiveIntensity, 0, 1000),
    optSafeWireUrl(p.lightmapTextureUrl),
    Boolean(p.lightmapNightOnly),
    clampFinite(p.alpha, 1.0, 0, 1),
    transparencyMode,
    mapAlphaBlendMode(p.alphaMode),
    optSafeWireUrl(p.alphaTextureUrl),
    Boolean(p.ssrEnabled),
    safeColor(p.reflectivityColor, "#ffffff"),
    clampFinite(p.f0Coeff, 0.04, 0, 1),
    optSafeWireUrl(p.aoTextureUrl),
    safeOptColor(p.sssColor),
    clampFinite(p.depthOffset, 0.0, -1000, 1000),
    p.depthWrite !== false,
    clampFinite(pExt.alphaCutOff ?? pExt.alphaCutoff, 0.5, 0, 1),
  )
}

export function buildTwinWaterT(w: TwinWaterMaterialConfig): TwinWaterMaterialConfigT {
  const waveshape =
    w.waveshapeType === "fft"
      ? TwinWaterWaveshape.Fft
      : w.waveshapeType === "normalMap"
        ? TwinWaterWaveshape.NormalMap
        : TwinWaterWaveshape.Gerstner
  const surfaceType =
    w.waterType === "river"
      ? TwinWaterSurfaceType.River
      : w.waterType === "stream"
        ? TwinWaterSurfaceType.Stream
        : w.waterType === "pool"
          ? TwinWaterSurfaceType.Pool
          : TwinWaterSurfaceType.Ocean
  return new TwinWaterMaterialConfigT(
    Boolean(w.wireframe),
    clampFinite(w.foamWidth, 0.6, 0, 100),
    clampFinite(w.animSpeed, 1.0, 0, 100),
    asVec2T(w.flowDir, [1, 0]),
    Boolean(w.useFlowMap),
    optSafeWireUrl(w.flowMapUrl),
    asVec2T(w.flowUvScale, [1, 1]),
    asVec2T(w.flowUvOffset, [0, 0]),
    clampFinite(w.mainDirRatio, 0.7, 0, 1),
    w.adaptiveBloom !== false,
    clampFinite(w.depthAlphaFactor, 0.5, 0, 100),
    safeColor(w.refractionColor, "#1b6b84"),
    safeColor(w.scatterColor, "#0e4d64"),
    clampFinite(w.maxTransparentDepth, 12.0, 0, 1000),
    waveshape,
    surfaceType,
    Boolean(w.useVertexDisplacement),
    clampFinite(w.crestFoamStrength, 1.0, 0, 2),
    clampFinite(w.banksideFoamStrength, 1.0, 0, 2),
    asVec3T(w.waveStrength, [1, 1, 1]),
    w.foamEnabled !== false,
  )
}

function buildTwinAoRegionT(a: TwinAoRegionConfig): TwinAoRegionConfigT {
  return new TwinAoRegionConfigT(
    asVec3T(a.center, [0, 0, 0]),
    asVec3T(a.size, [10, 10, 10]),
    Math.max(0, clampFinite(a.intensity, 1.0, 0, 100)),
    Math.max(0.01, clampFinite(a.radius, 5.0, 0.01, 10_000)),
  )
}

function buildTwinMaterialT(m: TwinMaterialDef, idx: number): TwinMaterialDefT {
  return new TwinMaterialDefT(
    (m.id || "").trim() || `mat-${idx + 1}`,
    m.name || "材质",
    mapMaterialKind(m.kind),
    m.pbr ? buildTwinPbrT(m.pbr) : null,
    m.water ? buildTwinWaterT(m.water) : null,
    m.aoRegion ? buildTwinAoRegionT(m.aoRegion) : null,
    encodeTwinExtraProps(m.props),
  )
}

function mapPopupMode(raw: string | undefined): TwinPopupMode {
  if (raw === "3dFollow" || raw === "threeDFollow" || raw === "follow3d") {
    return TwinPopupMode.ThreeDFollow
  }
  if (raw === "2dFixed" || raw === "twoDFixed") return TwinPopupMode.TwoDFixed
  return TwinPopupMode.TwoDFollow
}

function mapFaceCameraMode(raw: string | undefined): TwinFaceCameraMode {
  if (raw === "verticalOnly" || raw === "y") return TwinFaceCameraMode.VerticalOnly
  if (raw === "always" || raw === "all") return TwinFaceCameraMode.Always
  return TwinFaceCameraMode.None
}

function mapPopupShowMode(raw: string | undefined): TwinPopupShowMode {
  if (raw === "hover") return TwinPopupShowMode.Hover
  if (raw === "all") return TwinPopupShowMode.All
  if (raw === "carousel") return TwinPopupShowMode.Carousel
  return TwinPopupShowMode.Click
}

function buildTwinNodeT(n: TwinSceneNode, idx: number): TwinSceneNodeT {
  const id = (n.id || "").trim() || `node-${idx + 1}`
  const io = n.independentOrigin
  const independentOrigin = io
    ? new TwinIndependentOriginT(
        Boolean(io.enabled),
        clampFinite(io.lon, 120, -180, 180),
        clampFinite(io.lat, 30.28, -90, 90),
        clampFinite(io.alt, 0, -12_000, 100_000),
      )
    : null
  const pop = n.popup
  const popup = pop
    ? new TwinNodePopupT(
        Boolean(pop.enabled),
        optStr(pop.panelUid),
        mapPopupMode(pop.mode),
        asVec2T(pop.size, [280, 160]),
        asVec3T(pop.offset, [0, 1.5, 0]),
        pop.faceMode !== undefined,
        mapFaceCameraMode(pop.faceMode),
        mapPopupShowMode(pop.showMode),
        Boolean(pop.syncHoverClick),
      )
    : null
  const dc = n.distanceCheck
  const distanceCheck = dc
    ? new TwinDistanceCheckT(
        Boolean(dc.enabled),
        clampFinite(dc.nearM, 50, 0, 1_000_000),
        clampFinite(dc.farM, 200, 0, 1_000_000),
        optStr(dc.cameraId),
      )
    : null
  const [payloadType, payload] = encodeTwinNodePayload(n.kind, n.props, n.position, n.nightOnly)
  const clampedPos = new Vec3T(
    clampFinite(n.position?.[0], 0, -MAX_CAMERA_POS, MAX_CAMERA_POS),
    clampFinite(n.position?.[1], 0, -MAX_CAMERA_POS, MAX_CAMERA_POS),
    clampFinite(n.position?.[2], 0, -MAX_CAMERA_POS, MAX_CAMERA_POS),
  )
  const clampedRot = new Vec3T(
    clampFinite(n.rotationDeg?.[0], 0, -MAX_CAMERA_POS, MAX_CAMERA_POS),
    clampFinite(n.rotationDeg?.[1], 0, -MAX_CAMERA_POS, MAX_CAMERA_POS),
    clampFinite(n.rotationDeg?.[2], 0, -MAX_CAMERA_POS, MAX_CAMERA_POS),
  )
  const clampScaleAxis = (raw: unknown, fallback: number): number => {
    const v = clampFinite(raw, fallback, -MAX_CAMERA_POS, MAX_CAMERA_POS)
    return v === 0 ? 0.0001 : v
  }
  const clampedScale = new Vec3T(
    clampScaleAxis(n.scale?.[0], 1),
    clampScaleAxis(n.scale?.[1], 1),
    clampScaleAxis(n.scale?.[2], 1),
  )
  return new TwinSceneNodeT(
    id,
    n.name || id,
    optStr(n.parentId),
    mapTwinNodeKind(n.kind),
    n.visible !== false,
    Boolean(n.nightOnly),
    n.selectable !== false,
    Boolean(n.highlightOnPick),
    safeOptColor(n.highlightColor),
    clampedPos,
    clampedRot,
    clampedScale,
    independentOrigin,
    optStr(n.materialId),
    n.castShadows !== false,
    n.receiveShadows !== false,
    clampFinite(n.opacity, 1.0, 0, 1),
    Boolean(n.collision),
    popup,
    distanceCheck,
    Boolean(n.frustumCheck),
    n.children ?? [],
    payloadType,
    payload,
    encodeTwinExtraProps(n.props),
    encodeTwinPhysicsConfig(n),
    encodeTwinConstraintConfig(n),
  )
}

function buildTwinInteractionT(r: TwinInteractionRule, idx: number): TwinInteractionRuleT {
  const hasThreshold = typeof r.triggerThreshold === "number" && Number.isFinite(r.triggerThreshold)
  return new TwinInteractionRuleT(
    (r.id || "").trim() || `int-${idx + 1}`,
    optStr(r.name),
    r.enabled !== false,
    r.trigger || "objectClick",
    optStr(r.targetNodeId),
    r.action || "fly-to",
    r.target || "",
    optStr(r.eventName),
    optStr(r.actionPayload),
    Math.trunc(clampFinite(r.delayMs, 0, 0, 600_000)),
    optStr(r.order),
    optStr(r.dataConditionId),
    optStr(r.targetStateId),
    hasThreshold,
    hasThreshold ? r.triggerThreshold! : 0,
  )
}

function buildTwinDataBindingT(b: TwinDataBinding, idx: number): TwinDataBindingT {
  const fieldMap = Object.entries(b.fieldMap ?? {}).map(([k, v]) => new TwinFieldMapEntryT(k, v))
  return new TwinDataBindingT(
    (b.id || "").trim() || `db-${idx + 1}`,
    b.targetNodeId || "",
    b.mode === "lonLatAlt" ? TwinDataBindingMode.LonLatAlt : TwinDataBindingMode.Space,
    optStr(b.sourceId),
    fieldMap,
    Math.trunc(clampFinite(b.tweenMs, 300, 0, 600_000)),
    optStr(b.microScript),
  )
}

function buildTwinExtensionT(e: TwinExtensionScript, idx: number): TwinExtensionScriptT {
  return new TwinExtensionScriptT(
    (e.id || "").trim() || `ext-${idx + 1}`,
    optStr(e.targetNodeId),
    e.name || "onMounted",
    e.enabled !== false,
    e.code || "",
  )
}

function packTwinSceneDocument(
  builder: Builder,
  doc: TwinSceneDocument,
  mediaUrls?: Map<string, string>,
  binaryAssetUrls?: Map<string, string>,
): number {
  if (mediaUrls && binaryAssetUrls) {
    collectTwinSceneAssetUrls(doc, mediaUrls, binaryAssetUrls)
  }
  const sceneSettings = buildTwinSceneSettingsT(doc.sceneSettings, mediaUrls)
  const sky = buildTwinSkySettingsT(doc.sky)
  const cameras = (doc.cameras ?? []).slice(0, 64).map(buildTwinCameraT)
  const materials = (doc.materials ?? []).slice(0, 512).map(buildTwinMaterialT)
  const nodes = (doc.nodes ?? []).slice(0, 2048).map(buildTwinNodeT)
  const interactions = (doc.interactions ?? []).slice(0, 2048).map(buildTwinInteractionT)
  const dataBindings = (doc.dataBindings ?? []).slice(0, 2048).map(buildTwinDataBindingT)
  const extensions = (doc.extensions ?? []).slice(0, 2048).map(buildTwinExtensionT)

  const docObj = new TwinSceneDocumentT(
    2,
    sceneSettings,
    sky,
    cameras,
    materials,
    nodes,
    [],
    interactions,
    dataBindings,
    extensions,
  )
  return docObj.pack(builder)
}

function packLayer(
  builder: Builder,
  raw: Cuboid | EditableLayer,
  index: number,
  mediaUrls: Map<string, string>,
  settings: BoardSettings,
  depth = 0,
  docTheme?: "dark" | "light",
  conditionContext?: KitConditionContext,
  linkedByLayer?: ReadonlyMap<string, unknown>,
  allLayers: readonly (Cuboid | EditableLayer)[] = [],
  binaryAssetUrls?: Map<string, string>,
  boardWorldOrigin?: { lon?: number; lat?: number } | null,
  effectiveLockedIds?: ReadonlySet<string>,
  sceneBackground?: string | null,
) {
  const layer = raw as EditableLayer
  const id = layer.id || `layer-${index}`
  const name = layer.name || `图层 ${index + 1}`
  const category = inferLayerCategory(layer)
  const hex = colorHex(layer.color)

  const chartDataRec = layer.chart?.data && typeof layer.chart.data === "object"
    ? (layer.chart.data as Record<string, unknown>)
    : undefined
  const chartOptsRec = chartDataRec?.chart && typeof chartDataRec.chart === "object" && !Array.isArray(chartDataRec.chart)
    ? (chartDataRec.chart as Record<string, unknown>)
    : undefined

  let chartBytes: Uint8Array | undefined
  let controlBytes: Uint8Array | undefined
  let mediaBytes: Uint8Array | undefined
  let kitBytes: Uint8Array | undefined
  if (layer.kit) {
    try {
      const encoded = encodeKitSnapshot(layer)
      if (encoded) {
        kitBytes = encoded.snapshot
        for (const [key, url] of encoded.mediaUrls) {
          if (
            key &&
            url &&
            !shouldSkipAssetRegistration(url, url.trim()) &&
            (!isNonImageMediaUrl(url) || isVideoTextureUrl(url)) &&
            !mediaUrls.has(key)
          ) {
            mediaUrls.set(key, url)
          }
        }
        if (binaryAssetUrls) {
          for (const [key, url] of encoded.binaryAssetUrls) {
            if (key && url && !shouldSkipAssetRegistration(url, url.trim()) && !binaryAssetUrls.has(key)) {
              binaryAssetUrls.set(key, url)
            }
          }
        }
      }
    } catch {
      kitBytes = undefined
    }
  }
  const isMainVisualKit = isMainVisualKitLayer(layer)
  const ctrl = controlForLayer(layer)
  if (layer.chart) {
    try {
      const layerTheme =
        chartOptsRec?.theme === "light" || chartOptsRec?.theme === "dark"
          ? chartOptsRec.theme
          : chartDataRec?.theme === "light" || chartDataRec?.theme === "dark"
            ? chartDataRec.theme
            : docTheme
      chartBytes = encodeChartSnapshot({
        id, name, color: hex, chart: layer.chart,
        animationEnabled: layer.widgetConfig?.animate,
        designSize: [layer.size[0] * settings.widthPx / boardWidth, layer.size[2] * settings.heightPx / boardHeight],
        backdropIsLight: resolveChartBackdropIsLight(layer, settings, sceneBackground),
        ...(layerTheme ? { theme: layerTheme } : {}),
        ...(conditionContext ? { conditionContext } : {}),
        ...(linkedByLayer?.has(id) ? { linked: linkedByLayer.get(id) } : {}),
      }, mediaUrls)
    } catch {
      chartBytes = undefined
    }
  } else if ((!kitBytes || isMainVisualKit) && layer.media && isMediaKind(layer.media.kind)) {
    try {
      const sanitizeMediaUrl = (raw: unknown): string => {
        if (typeof raw !== "string") return ""
        const trimmed = raw.trim()
        return trimmed && !shouldSkipAssetRegistration(raw, trimmed) ? trimmed : ""
      }
      const sanitizeStreamMediaUrl = (raw: unknown): string => optSafeMediaStreamUrl(raw) ?? ""
      const rawMedia = layer.media
      const isStaticImageMedia = rawMedia.kind === "image" || rawMedia.kind === "carousel"
      const srcs = (rawMedia.srcs ?? []).slice(0, 24).map((src) =>
        isStaticImageMedia ? sanitizeMediaUrl(src) : sanitizeStreamMediaUrl(src),
      )
      const selectedSrc = isStaticImageMedia
        ? sanitizeMediaUrl(rawMedia.selectedSrc)
        : sanitizeStreamMediaUrl(rawMedia.selectedSrc)
      const prevArrowSrc = isStaticImageMedia
        ? sanitizeMediaUrl(rawMedia.prevArrowSrc)
        : sanitizeStreamMediaUrl(rawMedia.prevArrowSrc)
      const nextArrowSrc = isStaticImageMedia
        ? sanitizeMediaUrl(rawMedia.nextArrowSrc)
        : sanitizeStreamMediaUrl(rawMedia.nextArrowSrc)
      const backgroundSrc = sanitizeStreamMediaUrl(rawMedia.backgroundSrc)
      const sanitizedMedia = {
        ...rawMedia,
        srcs,
        selectedSrc,
        prevArrowSrc,
        nextArrowSrc,
        backgroundSrc,
      }
      mediaBytes = encodeMediaSnapshot({ id, media: sanitizedMedia })
      const canPreloadStaticImage = (url: string): boolean =>
        Boolean(url) &&
        !isNonImageMediaUrl(url) &&
        !isDtMediaUrl(url) &&
        !isBuiltinMediaSample(url)
      // 静态纹理槽位：主图 / 选中态 / 轮播各卡 / 自定义箭头 / 背景图（动态帧、禁用缓存、后期滤镜、dt-media 与背景视频由 MediaRuntimeManager 推送）
      const hasImageFilter = mediaCanvasFilter(rawMedia.postProcess) !== "none"
      if (rawMedia.kind === "image") {
        if (rawMedia.disableCache !== true && !hasImageFilter) {
          if (canPreloadStaticImage(srcs[0] ?? "")) mediaUrls.set(id, srcs[0]!)
          if (rawMedia.showSelected && canPreloadStaticImage(selectedSrc)) {
            mediaUrls.set(`${id}::selected`, selectedSrc)
          }
        }
      } else if (rawMedia.kind === "carousel") {
        srcs.forEach((src, idx) => {
          if (canPreloadStaticImage(src)) mediaUrls.set(`${id}::slide:${idx}`, src)
        })
        if (canPreloadStaticImage(prevArrowSrc)) mediaUrls.set(`${id}::arrow:prev`, prevArrowSrc)
        if (canPreloadStaticImage(nextArrowSrc)) mediaUrls.set(`${id}::arrow:next`, nextArrowSrc)
      }
      const hasBgBlur = Number.isFinite(rawMedia.backgroundBlur) && Number(rawMedia.backgroundBlur) > 0.05
      if (rawMedia.showBackground === true && !hasBgBlur && canPreloadStaticImage(backgroundSrc)) {
        mediaUrls.set(`${id}::bg`, backgroundSrc)
      }
    } catch {
      mediaBytes = undefined
    }
  } else if (ctrl && !kitBytes) {
    try {
      const selHighlight =
        layer.widgetConfig?.activeSelectionTransfer &&
        typeof layer.widgetConfig.selectionHighlightColor === "string" &&
        layer.widgetConfig.selectionHighlightColor.trim()
          ? layer.widgetConfig.selectionHighlightColor.trim()
          : hex
      controlBytes = encodeControlSnapshot({ id, name, color: selHighlight, control: ctrl })
    } catch {
      controlBytes = undefined
    }
  }

  const wc: WidgetConfig = layer.widgetConfig ?? {}
  const fallbackOptions = Array.isArray(ctrl?.items)
    ? ctrl.items.map((item) => String(item.label ?? "")).filter(Boolean)
    : []
  const options = wc.options ?? fallbackOptions

  const safeWireText = (v: unknown): string => {
    if (v === null || v === undefined) return ""
    return typeof v === "string" ? v : String(v)
  }

  const wcTitle = safeWireText(wc.title ?? (ctrl && ctrl.kind !== "button" ? ctrl.label : undefined))
  const wcTitleOff = wcTitle ? builder.createString(wcTitle) : 0
  const wcSubStr = safeWireText(wc.subtitle)
  const wcSubOff = wcSubStr ? builder.createString(wcSubStr) : 0
  const wcVal = safeWireText(wc.value ?? ctrl?.value)
  const wcValOff = wcVal ? builder.createString(wcVal) : 0
  const wcUnit = safeWireText(wc.unit ?? ctrl?.unit)
  const wcUnitOff = wcUnit ? builder.createString(wcUnit) : 0
  const wcTrendStr = safeWireText(wc.trend)
  const wcTrendOff = wcTrendStr ? builder.createString(wcTrendStr) : 0
  const rawWcContent = safeWireText(wc.content)
  const sanitizedWcContent =
    layer.presetId === "3d-equipment"
      ? (optSafeWireUrl(rawWcContent) ?? "")
      : rawWcContent
  if (
    binaryAssetUrls &&
    sanitizedWcContent &&
    (layer.presetId === "3d-equipment" || isBinaryAssetUrl(sanitizedWcContent))
  ) {
    registerBinaryUrlIfValid(sanitizedWcContent, binaryAssetUrls, {
      allowOctetStream: layer.presetId === "3d-equipment",
    })
  }
  const wcContentOff = sanitizedWcContent ? builder.createString(sanitizedWcContent) : 0
  const wcBtn = safeWireText(wc.buttonText ?? (ctrl?.kind === "button" ? ctrl.label : undefined))
  const wcBtnOff = wcBtn ? builder.createString(wcBtn) : 0
  const wcTfStr = safeWireText(wc.timeFormat)
  const wcTfOff = wcTfStr ? builder.createString(wcTfStr) : 0
  const optsVecOff = options.length > 0
    ? FbsWidgetConfig.createOptionsVector(
        builder,
        options.map((opt) => builder.createString(safeWireText(opt)))
      )
    : 0

  const columns = Array.isArray(wc.textColumns) ? wc.textColumns.slice(0, 32) : []
  const columnOffsets = columns.map((column) => builder.createString(String(column).slice(0, 512)))
  const columnsOff = columnOffsets.length ? FbsWidgetConfig.createTextColumnsVector(builder, columnOffsets) : 0
  const rows = Array.isArray(wc.textRows) ? wc.textRows.slice(0, 512) : []
  const rowOffsets = rows.filter(Array.isArray).map((row) => {
    const cells = row.slice(0, 32).map((cell) => builder.createString(String(cell).slice(0, 512)))
    const cellsOff = FbsTextRow.createCellsVector(builder, cells)
    return FbsTextRow.createTextRow(builder, cellsOff)
  })
  const rowsOff = rowOffsets.length ? FbsWidgetConfig.createTextRowsVector(builder, rowOffsets) : 0
  const words = Array.isArray(wc.textWords) ? wc.textWords.slice(0, 128) : []
  const wordOffsets = words.filter((word) => word && typeof word.label === "string").map((word) => {
    const label = builder.createString(word.label.slice(0, 512))
    const weight = Number.isFinite(word.weight) ? Math.max(0, Math.min(1e12, word.weight)) : 0
    return FbsTextWord.createTextWord(builder, label, weight)
  })
  const wordsOff = wordOffsets.length ? FbsWidgetConfig.createTextWordsVector(builder, wordOffsets) : 0

  const kitOpts = (layer.kit?.source?.options as Record<string, unknown> | undefined) ?? undefined
  const mouseThrough = wc.mouseThrough === true || kitOpts?.["no-events"] === true
  const shouldLoad = wc.shouldLoad !== false && kitOpts?.shouldLoad !== false
  const coverRaw = optSafeWireUrl(wc.coverDataUrl ?? (layer as Cuboid).coverDataUrl) ?? ""
  if (coverRaw) {
    registerImageUrlIfValid(coverRaw, mediaUrls)
  }
  const coverOff = coverRaw ? builder.createString(coverRaw) : 0

  const fontFamilyOff = wc.fontFamily ? builder.createString(wc.fontFamily.slice(0, 128)) : 0
  const textOverflowOff = wc.textOverflow ? builder.createString(wc.textOverflow.slice(0, 32)) : 0
  const vAlignOff = wc.vAlign ? builder.createString(wc.vAlign.slice(0, 32)) : 0
  const animTypeOff = wc.animationType ? builder.createString(wc.animationType.slice(0, 32)) : 0
  const unitPosOff = wc.unitPosition ? builder.createString(wc.unitPosition.slice(0, 32)) : 0
  const numPrefixOff = wc.numberFormat?.prefix ? builder.createString(wc.numberFormat.prefix.slice(0, 32)) : 0
  const numSuffixOff = wc.numberFormat?.suffix ? builder.createString(wc.numberFormat.suffix.slice(0, 32)) : 0
  const trendUpIconOff = wc.trendUpIcon ? builder.createString(wc.trendUpIcon.slice(0, 16)) : 0
  const trendFlatIconOff = wc.trendFlatIcon ? builder.createString(wc.trendFlatIcon.slice(0, 16)) : 0
  const trendDownIconOff = wc.trendDownIcon ? builder.createString(wc.trendDownIcon.slice(0, 16)) : 0
  const tblCfg = wc.tableConfig
  const tblIdxHeaderOff = tblCfg?.indexHeader ? builder.createString(tblCfg.indexHeader.slice(0, 64)) : 0
  const tblSummaryLabelOff = tblCfg?.summaryLabel ? builder.createString(tblCfg.summaryLabel.slice(0, 64)) : 0
  const tblActionLabelOff = tblCfg?.actionColumnLabel ? builder.createString(tblCfg.actionColumnLabel.slice(0, 64)) : 0
  const tblColAlignsOff =
    tblCfg?.colAligns && tblCfg.colAligns.length > 0
      ? FbsWidgetConfig.createTableColAlignsVector(
          builder,
          tblCfg.colAligns.slice(0, 32).map((a) => mapTextAlign(a)),
        )
      : 0
  const reportMerges = wc.reportConfig?.mergedCells ?? []
  const reportMergeOffsets = reportMerges.slice(0, 256).map((m) =>
    FbsTextReportMerge.createTextReportMerge(
      builder,
      Math.max(0, Math.trunc(m.row)),
      Math.max(0, Math.trunc(m.col)),
      Math.max(1, Math.trunc(m.rowSpan)),
      Math.max(1, Math.trunc(m.colSpan)),
    ),
  )
  const reportMergesOff = reportMergeOffsets.length
    ? FbsWidgetConfig.createReportMergesVector(builder, reportMergeOffsets)
    : 0
  const reportCellStylesEntries = Object.entries(wc.reportConfig?.cellStyles ?? {})
  const reportCellStyleOffsets = reportCellStylesEntries
    .slice(0, 512)
    .map(([key, st]) => {
      const [rStr, cStr] = key.split(",")
      const r = Number(rStr)
      const c = Number(cStr)
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0) return 0
      const bgBytes = parseColorRgbaBytes(st.bg)
      const colorBytes = parseColorRgbaBytes(st.color)
      FbsTextReportCellStyle.startTextReportCellStyle(builder)
      FbsTextReportCellStyle.addRow(builder, r)
      FbsTextReportCellStyle.addCol(builder, c)
      if (bgBytes) {
        FbsTextReportCellStyle.addBg(builder, Rgba.createRgba(builder, bgBytes[0], bgBytes[1], bgBytes[2], bgBytes[3]))
      }
      if (colorBytes) {
        FbsTextReportCellStyle.addColor(builder, Rgba.createRgba(builder, colorBytes[0], colorBytes[1], colorBytes[2], colorBytes[3]))
      }
      FbsTextReportCellStyle.addBold(builder, Boolean(st.bold))
      FbsTextReportCellStyle.addTextAlign(builder, mapTextAlign(st.align ?? "center"))
      return FbsTextReportCellStyle.endTextReportCellStyle(builder)
    })
    .filter((off) => off !== 0)
  const reportCellStylesOff = reportCellStyleOffsets.length
    ? FbsWidgetConfig.createReportCellStylesVector(builder, reportCellStyleOffsets)
    : 0
  const wcCloud = wc.wordCloudConfig
  const cloudColorBytes = (wcCloud?.colors ?? [])
    .slice(0, 32)
    .map((c) => parseColorRgbaBytes(c))
    .filter((b): b is [number, number, number, number] => Boolean(b))
  let cloudColorsOff = 0
  if (cloudColorBytes.length > 0) {
    FbsWidgetConfig.startCloudColorsVector(builder, cloudColorBytes.length)
    for (let i = cloudColorBytes.length - 1; i >= 0; i--) {
      const b = cloudColorBytes[i]!
      Rgba.createRgba(builder, b[0], b[1], b[2], b[3])
    }
    cloudColorsOff = builder.endVector()
  }
  const cloudShapeOff = wcCloud?.shape ? builder.createString(wcCloud.shape.slice(0, 32)) : 0
  const cloudAngleOff = wcCloud?.angleMode ? builder.createString(wcCloud.angleMode.slice(0, 32)) : 0

  const glowRgba = parseColorRgbaBytes(wc.glowColor)
  const shadowRgba = parseColorRgbaBytes(wc.shadowColor)
  const textColorRgba = parseColorRgbaBytes(wc.textColor)
  const titleColorRgba = parseColorRgbaBytes(wc.titleColor)
  const unitColorRgba = parseColorRgbaBytes(wc.unitColor)
  const trendUpRgba = parseColorRgbaBytes(wc.trendUpColor)
  const trendFlatRgba = parseColorRgbaBytes(wc.trendFlatColor)
  const trendDownRgba = parseColorRgbaBytes(wc.trendDownColor)
  const tblHeaderBgRgba = parseColorRgbaBytes(tblCfg?.headerBg)
  const tblHeaderColorRgba = parseColorRgbaBytes(tblCfg?.headerColor)
  const tblRowBgRgba = parseColorRgbaBytes(tblCfg?.rowBg)
  const tblOddRowBgRgba = parseColorRgbaBytes(tblCfg?.oddRowBg)
  const tblRowColorRgba = parseColorRgbaBytes(tblCfg?.rowColor)
  const tblBorderColorRgba = parseColorRgbaBytes(tblCfg?.borderColor)
  const flipCardBgRgba = parseColorRgbaBytes(wc.flipConfig?.cardBg)
  const flipCardBorderRgba = parseColorRgbaBytes(wc.flipConfig?.cardBorderColor)
  const chartSelPassRec =
    layer.chart?.data && typeof layer.chart.data === "object"
      ? (layer.chart.data as Record<string, unknown>).selectionPass
      : undefined
  const selHighlightRaw =
    (typeof wc.selectionHighlightColor === "string" && wc.selectionHighlightColor.trim()) ||
    (chartSelPassRec &&
    typeof chartSelPassRec === "object" &&
    typeof (chartSelPassRec as Record<string, unknown>).highlightColor === "string"
      ? String((chartSelPassRec as Record<string, unknown>).highlightColor).trim()
      : "")
  const selectionHighlightRgba = parseColorRgbaBytes(selHighlightRaw)

  FbsWidgetConfig.startWidgetConfig(builder)
  if (wcTitleOff) FbsWidgetConfig.addTitle(builder, wcTitleOff)
  if (wcSubOff) FbsWidgetConfig.addSubtitle(builder, wcSubOff)
  if (wcValOff) FbsWidgetConfig.addValue(builder, wcValOff)
  if (wcUnitOff) FbsWidgetConfig.addUnit(builder, wcUnitOff)
  if (wcTrendOff) FbsWidgetConfig.addTrend(builder, wcTrendOff)
  if (wcContentOff) FbsWidgetConfig.addContent(builder, wcContentOff)
  FbsWidgetConfig.addTextAlign(builder, mapTextAlign(wc.textAlign))
  if (optsVecOff) FbsWidgetConfig.addOptions(builder, optsVecOff)
  FbsWidgetConfig.addActiveOption(
    builder,
    Math.max(0, Math.trunc(wc.activeOption ?? ctrl?.active ?? 0))
  )
  FbsWidgetConfig.addChecked(builder, wc.checked ?? ctrl?.checked ?? true)
  if (wcBtnOff) FbsWidgetConfig.addButtonText(builder, wcBtnOff)
  if (wcTfOff) FbsWidgetConfig.addTimeFormat(builder, wcTfOff)
  FbsWidgetConfig.addAnimate(builder, wc.animate ?? true)
  if (columnsOff) FbsWidgetConfig.addTextColumns(builder, columnsOff)
  if (rowsOff) FbsWidgetConfig.addTextRows(builder, rowsOff)
  if (wordsOff) FbsWidgetConfig.addTextWords(builder, wordsOff)
  FbsWidgetConfig.addTextShowValue(builder, wc.textShowValue === true)
  FbsWidgetConfig.addMouseThrough(builder, mouseThrough)
  FbsWidgetConfig.addShouldLoad(builder, shouldLoad)
  if (coverOff) FbsWidgetConfig.addCoverMediaKey(builder, coverOff)
  if (fontFamilyOff) FbsWidgetConfig.addFontFamily(builder, fontFamilyOff)
  if (wc.fontSpacing) FbsWidgetConfig.addFontSpacing(builder, clamp(wc.fontSpacing, 0, 40))
  if (wc.fontIndent) FbsWidgetConfig.addFontIndent(builder, clamp(wc.fontIndent, 0, 200))
  if (wc.italic) FbsWidgetConfig.addItalic(builder, true)
  if (textOverflowOff) FbsWidgetConfig.addTextOverflow(builder, textOverflowOff)
  if (vAlignOff) FbsWidgetConfig.addVAlign(builder, vAlignOff)
  if (glowRgba) FbsWidgetConfig.addGlowColor(builder, Rgba.createRgba(builder, glowRgba[0], glowRgba[1], glowRgba[2], glowRgba[3]))
  if (wc.glowBlur) FbsWidgetConfig.addGlowBlur(builder, clamp(wc.glowBlur, 0, 60))
  if (wc.glowOffsetX) FbsWidgetConfig.addGlowOffsetX(builder, clamp(wc.glowOffsetX, -100, 100))
  if (wc.glowOffsetY) FbsWidgetConfig.addGlowOffsetY(builder, clamp(wc.glowOffsetY, -100, 100))
  if (shadowRgba) FbsWidgetConfig.addShadowColor(builder, Rgba.createRgba(builder, shadowRgba[0], shadowRgba[1], shadowRgba[2], shadowRgba[3]))
  if (wc.shadowBlur) FbsWidgetConfig.addShadowBlur(builder, clamp(wc.shadowBlur, 0, 60))
  if (wc.shadowOffsetX) FbsWidgetConfig.addShadowOffsetX(builder, clamp(wc.shadowOffsetX, -100, 100))
  if (wc.shadowOffsetY) FbsWidgetConfig.addShadowOffsetY(builder, clamp(wc.shadowOffsetY, -100, 100))
  if (wc.playAnimation === true) FbsWidgetConfig.addPlayAnimation(builder, true)
  if (animTypeOff) FbsWidgetConfig.addAnimationType(builder, animTypeOff)
  if (wc.animationDurationSec) FbsWidgetConfig.addAnimationDurationSec(builder, clamp(wc.animationDurationSec, 0, 60))
  if (wc.animationDelaySec) FbsWidgetConfig.addAnimationDelaySec(builder, clamp(wc.animationDelaySec, 0, 60))
  if (wc.animationLoop === false) FbsWidgetConfig.addAnimationLoop(builder, false)
  if (wc.lineHeight) FbsWidgetConfig.addLineHeight(builder, clamp(wc.lineHeight, 0.5, 4))
  if (textColorRgba) FbsWidgetConfig.addTextColor(builder, Rgba.createRgba(builder, textColorRgba[0], textColorRgba[1], textColorRgba[2], textColorRgba[3]))
  if (titleColorRgba) FbsWidgetConfig.addTitleColor(builder, Rgba.createRgba(builder, titleColorRgba[0], titleColorRgba[1], titleColorRgba[2], titleColorRgba[3]))
  if (wc.titleFontSize) FbsWidgetConfig.addTitleFontSize(builder, clamp(wc.titleFontSize, 6, 120))
  if (unitColorRgba) FbsWidgetConfig.addUnitColor(builder, Rgba.createRgba(builder, unitColorRgba[0], unitColorRgba[1], unitColorRgba[2], unitColorRgba[3]))
  if (wc.unitFontSize) FbsWidgetConfig.addUnitFontSize(builder, clamp(wc.unitFontSize, 6, 120))
  if (unitPosOff) FbsWidgetConfig.addUnitPosition(builder, unitPosOff)
  if (wc.numberFormat?.useGrouping) FbsWidgetConfig.addNumberGrouping(builder, true)
  if (wc.numberFormat?.decimals !== undefined && Number.isFinite(wc.numberFormat.decimals)) {
    FbsWidgetConfig.addNumberDecimals(builder, Math.max(-1, Math.min(8, Math.trunc(wc.numberFormat.decimals))))
  }
  if (numPrefixOff) FbsWidgetConfig.addNumberPrefix(builder, numPrefixOff)
  if (numSuffixOff) FbsWidgetConfig.addNumberSuffix(builder, numSuffixOff)
  if (trendUpRgba) FbsWidgetConfig.addTrendUpColor(builder, Rgba.createRgba(builder, trendUpRgba[0], trendUpRgba[1], trendUpRgba[2], trendUpRgba[3]))
  if (trendFlatRgba) FbsWidgetConfig.addTrendFlatColor(builder, Rgba.createRgba(builder, trendFlatRgba[0], trendFlatRgba[1], trendFlatRgba[2], trendFlatRgba[3]))
  if (trendDownRgba) FbsWidgetConfig.addTrendDownColor(builder, Rgba.createRgba(builder, trendDownRgba[0], trendDownRgba[1], trendDownRgba[2], trendDownRgba[3]))
  if (trendUpIconOff) FbsWidgetConfig.addTrendUpIcon(builder, trendUpIconOff)
  if (trendFlatIconOff) FbsWidgetConfig.addTrendFlatIcon(builder, trendFlatIconOff)
  if (trendDownIconOff) FbsWidgetConfig.addTrendDownIcon(builder, trendDownIconOff)
  if (tblIdxHeaderOff) FbsWidgetConfig.addTableIndexHeader(builder, tblIdxHeaderOff)
  if (tblCfg?.indexStart !== undefined) FbsWidgetConfig.addTableIndexStart(builder, Math.trunc(tblCfg.indexStart))
  if (tblCfg?.indexWidth) FbsWidgetConfig.addTableIndexWidth(builder, clamp(tblCfg.indexWidth, 0, 240))
  if (tblHeaderBgRgba) FbsWidgetConfig.addTableHeaderBg(builder, Rgba.createRgba(builder, tblHeaderBgRgba[0], tblHeaderBgRgba[1], tblHeaderBgRgba[2], tblHeaderBgRgba[3]))
  if (tblHeaderColorRgba) FbsWidgetConfig.addTableHeaderColor(builder, Rgba.createRgba(builder, tblHeaderColorRgba[0], tblHeaderColorRgba[1], tblHeaderColorRgba[2], tblHeaderColorRgba[3]))
  if (tblRowBgRgba) FbsWidgetConfig.addTableRowBg(builder, Rgba.createRgba(builder, tblRowBgRgba[0], tblRowBgRgba[1], tblRowBgRgba[2], tblRowBgRgba[3]))
  if (tblOddRowBgRgba) FbsWidgetConfig.addTableOddRowBg(builder, Rgba.createRgba(builder, tblOddRowBgRgba[0], tblOddRowBgRgba[1], tblOddRowBgRgba[2], tblOddRowBgRgba[3]))
  if (tblRowColorRgba) FbsWidgetConfig.addTableRowColor(builder, Rgba.createRgba(builder, tblRowColorRgba[0], tblRowColorRgba[1], tblRowColorRgba[2], tblRowColorRgba[3]))
  if (tblBorderColorRgba) FbsWidgetConfig.addTableBorderColor(builder, Rgba.createRgba(builder, tblBorderColorRgba[0], tblBorderColorRgba[1], tblBorderColorRgba[2], tblBorderColorRgba[3]))
  if (tblCfg?.showGrid) FbsWidgetConfig.addTableShowGrid(builder, true)
  if (tblCfg?.showSummary) FbsWidgetConfig.addTableShowSummary(builder, true)
  if (tblSummaryLabelOff) FbsWidgetConfig.addTableSummaryLabel(builder, tblSummaryLabelOff)
  if (tblCfg?.showCheckbox) FbsWidgetConfig.addTableShowCheckbox(builder, true)
  if (tblActionLabelOff) FbsWidgetConfig.addTableActionLabel(builder, tblActionLabelOff)
  if (tblCfg?.pageSize) FbsWidgetConfig.addTablePageSize(builder, Math.max(0, Math.trunc(tblCfg.pageSize)))
  if (tblCfg?.currentPage) FbsWidgetConfig.addTableCurrentPage(builder, Math.max(0, Math.trunc(tblCfg.currentPage)))
  const explicitActiveRow = (wc as Record<string, unknown>).tableActiveRow
  let resolvedActiveRow =
    typeof explicitActiveRow === "number" && Number.isFinite(explicitActiveRow)
      ? Math.trunc(explicitActiveRow)
      : -1
  if (resolvedActiveRow < 0 && wc.activeSelectionTransfer && typeof wc.activeSelectionTransfer === "object") {
    const selEntries = Object.entries(wc.activeSelectionTransfer as Record<string, unknown>).filter(
      ([, v]) => v !== undefined && v !== null && String(v).trim() !== "",
    )
    const rows = Array.isArray(wc.textRows) ? wc.textRows : []
    const cols = Array.isArray(wc.textColumns) ? wc.textColumns : []
    if (selEntries.length > 0 && rows.length > 0 && cols.length > 0) {
      const idx = rows.findIndex((cells) =>
        selEntries.some(([k, v]) => {
          const valStr = String(v)
          const ci = cols.indexOf(k)
          if (ci >= 0) return String(cells[ci] ?? "") === valStr
          return cells.some((c) => String(c ?? "") === valStr)
        }),
      )
      if (idx >= 0) resolvedActiveRow = idx
    }
  }
  if (resolvedActiveRow >= 0) FbsWidgetConfig.addTableActiveRow(builder, resolvedActiveRow)
  if (selectionHighlightRgba) {
    FbsWidgetConfig.addSelectionHighlightColor(
      builder,
      Rgba.createRgba(
        builder,
        selectionHighlightRgba[0],
        selectionHighlightRgba[1],
        selectionHighlightRgba[2],
        selectionHighlightRgba[3],
      ),
    )
  }
  if (tblColAlignsOff) FbsWidgetConfig.addTableColAligns(builder, tblColAlignsOff)
  if (reportMergesOff) FbsWidgetConfig.addReportMerges(builder, reportMergesOff)
  if (reportCellStylesOff) FbsWidgetConfig.addReportCellStyles(builder, reportCellStylesOff)
  if (cloudColorsOff) FbsWidgetConfig.addCloudColors(builder, cloudColorsOff)
  if (cloudShapeOff) FbsWidgetConfig.addCloudShape(builder, cloudShapeOff)
  if (wcCloud?.padding) FbsWidgetConfig.addCloudPadding(builder, clamp(wcCloud.padding, 0, 40))
  if (wcCloud?.showTooltip === false) FbsWidgetConfig.addCloudShowTooltip(builder, false)
  if (cloudAngleOff) FbsWidgetConfig.addCloudAngleMode(builder, cloudAngleOff)
  if (flipCardBgRgba) FbsWidgetConfig.addFlipCardBg(builder, Rgba.createRgba(builder, flipCardBgRgba[0], flipCardBgRgba[1], flipCardBgRgba[2], flipCardBgRgba[3]))
  if (flipCardBorderRgba) FbsWidgetConfig.addFlipCardBorder(builder, Rgba.createRgba(builder, flipCardBorderRgba[0], flipCardBorderRgba[1], flipCardBorderRgba[2], flipCardBorderRgba[3]))
  if (wc.flipConfig?.cardRadius) FbsWidgetConfig.addFlipCardRadius(builder, clamp(wc.flipConfig.cardRadius, 0, 40))
  if (wc.flipConfig?.cardGap) FbsWidgetConfig.addFlipCardGap(builder, clamp(wc.flipConfig.cardGap, 0, 40))
  if (wc.flipConfig?.animDurationMs !== undefined) {
    FbsWidgetConfig.addFlipAnimDurationMs(builder, Math.max(0, Math.min(5000, Math.trunc(wc.flipConfig.animDurationMs))))
  }
  if (wc.flipConfig?.showCard === false) FbsWidgetConfig.addFlipShowCard(builder, false)
  const widgetConfigOff = FbsWidgetConfig.endWidgetConfig(builder)

  const layerExt = layer as EditableLayer & {
    borderStyle?: unknown
    panelBackgroundImage?: unknown
    panelBackgroundFillMode?: unknown
    panelBackgroundBlur?: unknown
  }
  const wcExt = wc as WidgetConfig & {
    borderStyle?: unknown
    panelBackgroundImage?: unknown
    panelBackgroundFillMode?: unknown
    panelBackgroundBlur?: unknown
  }
  const borderEnabled = chartOptsRec?.showBorder !== false && wc.showBorder !== false
  const rawBorderStyle = borderEnabled
    ? (layerExt.borderStyle ?? chartOptsRec?.borderStyle ?? wcExt.borderStyle ?? layer.kit?.borderStyle)
    : "none"
  const bgEnabled = chartOptsRec?.showBackground !== false && wc.showBackground !== false
  const rawBgImage = bgEnabled
    ? (layerExt.panelBackgroundImage ??
      chartOptsRec?.panelBackgroundImage ??
      wcExt.panelBackgroundImage ??
      layer.kit?.panelBackgroundImage ??
      layer.kit?.bgImage)
    : ""
  const rawBgImageStr =
    typeof rawBgImage === "string" &&
    rawBgImage.length > 0 &&
    rawBgImage === rawBgImage.trim() &&
    !hasControlCharsOrBackslash(rawBgImage) &&
    isSafeWireUrl(rawBgImage)
      ? rawBgImage
      : ""
  const resolvedBgImageKey =
    rawBgImageStr &&
    (layer.kit || rawBgImageStr.startsWith("./kits/") || rawBgImageStr.startsWith("kits/"))
      ? (isBuiltinEngineResourceUri(rawBgImageStr) ? rawBgImageStr : kitFileUrl(rawBgImageStr))
      : rawBgImageStr
  const isBuiltinBgKey = Boolean(resolvedBgImageKey && isBuiltinEngineResourceUri(resolvedBgImageKey))
  const bgImageKey =
    resolvedBgImageKey &&
    (isBuiltinBgKey || !shouldSkipAssetRegistration(resolvedBgImageKey, resolvedBgImageKey.trim()))
      ? resolvedBgImageKey
      : ""
  if (bgImageKey && !isBuiltinBgKey) {
    mediaUrls.set(bgImageKey, bgImageKey)
  }
  if (layer.kit) {
    const isScene3dKit = (layer.kit.widgetType || "") === "widget.3d.city-builder"
    for (const url of collectKitTextureUrls(layer)) {
      if (!url || shouldSkipAssetRegistration(url, url.trim())) continue
      if (isBinaryAssetUrl(url, { allowOctetStream: isScene3dKit })) {
        if (binaryAssetUrls) {
          registerBinaryUrlIfValid(url, binaryAssetUrls, { allowOctetStream: isScene3dKit })
        }
      } else if (isVideoTextureUrl(url)) {
        if (!mediaUrls.has(url)) mediaUrls.set(url, url)
      } else if (!isNonImageMediaUrl(url) && !mediaUrls.has(url)) {
        mediaUrls.set(url, url)
      }
    }
  }
  const rawBgFillModeRaw =
    layerExt.panelBackgroundFillMode ??
    chartOptsRec?.panelBackgroundFillMode ??
    wcExt.panelBackgroundFillMode ??
    (wc.backgroundFillMode === "stretch" ||
    wc.backgroundFillMode === "tile" ||
    wc.backgroundFillMode === "none"
      ? wc.backgroundFillMode
      : undefined) ??
    layer.kit?.panelBackgroundFillMode ??
    layer.kit?.bgFit
  const rawBgFillMode = rawBgFillModeRaw === "center" ? "none" : rawBgFillModeRaw
  const rawNinePatchFlag =
    chartOptsRec?.panelBackgroundNinePatch ??
    (layerExt as { panelBackgroundNinePatch?: unknown }).panelBackgroundNinePatch ??
    (wcExt as { panelBackgroundNinePatch?: unknown }).panelBackgroundNinePatch
  const ninePatchEnabled =
    bgEnabled && rawBgFillMode === "stretch" && (rawNinePatchFlag === true || Boolean(layer.kit?.ninePatch))
  const rawNinePatchInsets =
    chartOptsRec?.panelBackgroundNinePatchInsets ??
    (layerExt as { panelBackgroundNinePatchInsets?: unknown }).panelBackgroundNinePatchInsets ??
    (wcExt as { panelBackgroundNinePatchInsets?: unknown }).panelBackgroundNinePatchInsets
  const resolvedNinePatch: [number, number, number, number] = Array.isArray(rawNinePatchInsets)
    ? [
        clamp(Number(rawNinePatchInsets[0] ?? 10) || 0, 0, 2000),
        clamp(Number(rawNinePatchInsets[1] ?? 10) || 0, 0, 2000),
        clamp(Number(rawNinePatchInsets[2] ?? 10) || 0, 0, 2000),
        clamp(Number(rawNinePatchInsets[3] ?? 10) || 0, 0, 2000),
      ]
    : layer.kit?.ninePatch
      ? [
          clamp(Number(layer.kit.ninePatch.top ?? 0) || 0, 0, 2000),
          clamp(Number(layer.kit.ninePatch.right ?? 0) || 0, 0, 2000),
          clamp(Number(layer.kit.ninePatch.bottom ?? 0) || 0, 0, 2000),
          clamp(Number(layer.kit.ninePatch.left ?? 0) || 0, 0, 2000),
        ]
      : [10, 10, 10, 10]
  const rawBgBlur = Number(
    layerExt.panelBackgroundBlur ??
    chartOptsRec?.panelBackgroundBlur ??
    wcExt.panelBackgroundBlur ??
    wc.backdropBlurPx ??
    layer.kit?.panelBackgroundBlur ??
    layer.kit?.bgBlur ??
    0
  )
  const bgMediaKeyOff = bgImageKey ? builder.createString(bgImageKey) : 0
  const panelBgGradientCss =
    bgEnabled && isCssGradientString(layer.panelBackground) ? layer.panelBackground.trim() : ""
  const panelBgGradientOff = panelBgGradientCss ? builder.createString(panelBgGradientCss) : 0

  const borderRgba = borderEnabled ? cssPaintPrimaryRgbaBytes(layer.borderColor) : null
  const parsedPanelRgba = bgEnabled ? cssPaintPrimaryRgbaBytes(layer.panelBackground) : null
  const panelRgba =
    parsedPanelRgba ?? (layer.kit?.transparentBg === true ? ([0, 0, 0, 0] as const) : null)
  WidgetStyle.startWidgetStyle(builder)
  WidgetStyle.addRotationDeg(builder, clamp(layer.rotation ?? 0, -360, 360))
  WidgetStyle.addOpacity(builder, clamp(layer.opacity ?? 1, 0, 1))
  WidgetStyle.addBorderRadius(builder, clamp(layer.borderRadius ?? 0, 0, 200))
  WidgetStyle.addBorderWidth(builder, borderEnabled ? clamp(layer.borderWidth ?? 0, 0, 24) : 0)
  if (borderRgba) {
    WidgetStyle.addBorderColor(
      builder,
      Rgba.createRgba(builder, borderRgba[0], borderRgba[1], borderRgba[2], borderRgba[3])
    )
  }
  if (panelRgba) {
    WidgetStyle.addPanelBackground(
      builder,
      Rgba.createRgba(builder, panelRgba[0], panelRgba[1], panelRgba[2], panelRgba[3])
    )
  }
  const effectiveFontSize =
    typeof wc.fontSize === "number" && Number.isFinite(wc.fontSize)
      ? wc.fontSize
      : (layer.fontSize ?? 14)
  WidgetStyle.addFontSize(builder, clamp(effectiveFontSize, 6, 120))
  WidgetStyle.addBorderStyle(builder, mapWidgetBorderStyle(rawBorderStyle))
  if (bgMediaKeyOff) WidgetStyle.addPanelBackgroundMediaKey(builder, bgMediaKeyOff)
  WidgetStyle.addPanelBackgroundFillMode(
    builder,
    mapBgFillMode(typeof rawBgFillMode === "string" ? (rawBgFillMode as BoardBackgroundFillMode) : undefined)
  )
  WidgetStyle.addPanelBackgroundBlurPx(builder, bgEnabled ? clamp(rawBgBlur, 0, 200) : 0)
  WidgetStyle.addRotateXDeg(builder, clamp((layer as Cuboid).rotateX ?? 0, -360, 360))
  WidgetStyle.addRotateYDeg(builder, clamp((layer as Cuboid).rotateY ?? 0, -360, 360))
  if (ninePatchEnabled) {
    WidgetStyle.addPanelBackgroundNinePatchEnabled(builder, true)
    WidgetStyle.addPanelBackgroundNinePatchTop(builder, resolvedNinePatch[0])
    WidgetStyle.addPanelBackgroundNinePatchRight(builder, resolvedNinePatch[1])
    WidgetStyle.addPanelBackgroundNinePatchBottom(builder, resolvedNinePatch[2])
    WidgetStyle.addPanelBackgroundNinePatchLeft(builder, resolvedNinePatch[3])
  }
  if (panelBgGradientOff) {
    WidgetStyle.addPanelBackgroundGradientCss(builder, panelBgGradientOff)
  }
  const styleOff = WidgetStyle.endWidgetStyle(builder)

  const idOff = builder.createString(id)
  const nameOff = builder.createString(name)
  const groupIdOff = layer.groupId ? builder.createString(layer.groupId) : 0
  const presetIdOff = layer.presetId ? builder.createString(layer.presetId) : 0
  const explicitPanelParent = layer.parentId &&
    (isBoardGroupPanel(layer) || isBoardGroupPanel(allLayers.find((candidate) => candidate.id === layer.parentId) as EditableLayer | undefined))
  const parentId = explicitPanelParent ? layer.parentId : layer.kit
    ? resolveKitParentLayerId(allLayers as readonly EditableLayer[], layer)
    : (typeof layer.parentId === "string" && layer.parentId.length > 0 ? layer.parentId : undefined)
  const parentIdOff = parentId ? builder.createString(parentId) : 0
  const chartVecOff =
    chartBytes && chartBytes.length > 0
      ? CanvasLayer.createChartSnapshotVector(builder, chartBytes)
      : 0
  const ctrlVecOff =
    controlBytes && controlBytes.length > 0
      ? CanvasLayer.createControlSnapshotVector(builder, controlBytes)
      : 0
  const mediaVecOff =
    mediaBytes && mediaBytes.length > 0
      ? CanvasLayer.createMediaSnapshotVector(builder, mediaBytes)
      : 0
  const kitVecOff =
    kitBytes && kitBytes.length > 0
      ? CanvasLayer.createKitSnapshotVector(builder, kitBytes)
      : 0
  const twinSceneOff =
    depth === 0 && layer.twinScene
      ? packBoard(
          builder,
          {
            id: `${id}-twin`,
            name,
            scene: { ...layer.twinScene, view: "scene" },
            settings: layer.twinScene.settings,
          },
          mediaUrls,
          depth + 1,
          docTheme,
          conditionContext,
          linkedByLayer,
          binaryAssetUrls,
        )
      : 0
  if (
    layer.nodeExt &&
    typeof layer.nodeExt === "object" &&
    !Array.isArray(layer.nodeExt) &&
    layer.nodeExt.isMap3d !== true
  ) {
    collectRecordAssetUrls(layer.nodeExt, mediaUrls, binaryAssetUrls)
    if (layer.nodeKind === "gisImagery") {
      collectGisImageryTileUrls(layer.nodeExt, mediaUrls, undefined, boardWorldOrigin)
    }
  }
  const nodeExtOff = packTwinNodeExt(builder, layer)

  CanvasLayer.startCanvasLayer(builder)
  CanvasLayer.addId(builder, idOff)
  CanvasLayer.addName(builder, nameOff)
  if (groupIdOff) CanvasLayer.addGroupId(builder, groupIdOff)
  CanvasLayer.addCategory(builder, mapCategory(category))
  if (presetIdOff) CanvasLayer.addPresetId(builder, presetIdOff)
  CanvasLayer.addCenter(
    builder,
    Vec3.createVec3(
      builder,
      clamp(layer.center[0] ?? 0, -MAX_COORD, MAX_COORD),
      clamp(layer.center[1] ?? 0, -MAX_COORD, MAX_COORD),
      clamp(layer.center[2] ?? 0, -MAX_COORD, MAX_COORD)
    )
  )
  CanvasLayer.addSize(
    builder,
    Vec3.createVec3(
      builder,
      clamp(layer.size[0] ?? 1, MIN_POSITIVE, MAX_COORD),
      clamp(layer.size[1] ?? 1, MIN_POSITIVE, MAX_COORD),
      clamp(layer.size[2] ?? 1, MIN_POSITIVE, MAX_COORD)
    )
  )
  CanvasLayer.addColor(
    builder,
    Rgb.createRgb(
      builder,
      clamp(layer.color[0] ?? 0, 0, 1),
      clamp(layer.color[1] ?? 0, 0, 1),
      clamp(layer.color[2] ?? 0, 0, 1)
    )
  )
  CanvasLayer.addHidden(builder, Boolean(layer.hidden))
  CanvasLayer.addLocked(builder, Boolean(layer.locked || effectiveLockedIds?.has(id)))
  CanvasLayer.addStyle(builder, styleOff)
  CanvasLayer.addWidgetConfig(builder, widgetConfigOff)
  CanvasLayer.addHasChart(builder, Boolean(layer.chart))
  if (chartVecOff) CanvasLayer.addChartSnapshot(builder, chartVecOff)
  if (ctrlVecOff) CanvasLayer.addControlSnapshot(builder, ctrlVecOff)
  if (mediaVecOff) CanvasLayer.addMediaSnapshot(builder, mediaVecOff)
  if (twinSceneOff) CanvasLayer.addTwinScene(builder, twinSceneOff)
  if (kitVecOff) CanvasLayer.addKitSnapshot(builder, kitVecOff)
  if (parentIdOff) CanvasLayer.addParentId(builder, parentIdOff)
  if (nodeExtOff) CanvasLayer.addNodeExt(builder, nodeExtOff)
  return CanvasLayer.endCanvasLayer(builder)
}

function packBoard(
  builder: Builder,
  board: TwinBoardInput,
  mediaUrls: Map<string, string>,
  depth = 0,
  docTheme?: "dark" | "light",
  conditionContext?: KitConditionContext,
  linkedByLayer?: ReadonlyMap<string, unknown>,
  binaryAssetUrls?: Map<string, string>,
  isForeboard = false,
) {
  const settings: BoardSettings = {
    ...DEFAULT_BOARD_SETTINGS,
    ...(board.settings ?? board.scene.settings),
  }

  const rawBgUrl = typeof settings.backgroundMediaUrl === "string" ? settings.backgroundMediaUrl : ""
  const mediaUrl = rawBgUrl.trim()
  const isBgDataUri = /^data:/i.test(mediaUrl)
  const backgroundMediaKey =
    settings.backgroundEnabled &&
    mediaUrl &&
    !shouldSkipAssetRegistration(rawBgUrl, mediaUrl) &&
    (!isBgDataUri || isSafeDataImageUri(mediaUrl))
      ? mediaUrl
      : null
  if (backgroundMediaKey) {
    mediaUrls.set(backgroundMediaKey, backgroundMediaKey)
  }

  const bgGradientCss =
    typeof board.scene.background === "string" && isCssGradientString(board.scene.background)
      ? board.scene.background.trim()
      : null
  const bgRgba =
    board.scene.background === null || (isForeboard && board.scene.background === undefined)
      ? null
      : (cssPaintPrimaryRgbaBytes(board.scene.background) ?? (isForeboard ? null : [0x1c, 0x22, 0x2a, 255]))
  const fillRgba = cssPaintPrimaryRgbaBytes(settings.fillColor) ?? [0, 0, 0, 255]

  const mediaKeyOff = backgroundMediaKey ? builder.createString(backgroundMediaKey) : 0
  const bgGradientCssOff = bgGradientCss ? builder.createString(bgGradientCss) : 0
  const boardNinePatchEnabled = Boolean(settings.backgroundNinePatchEnabled)
  const boardNinePatch = Array.isArray(settings.backgroundNinePatch)
    ? settings.backgroundNinePatch
    : ([10, 10, 10, 10] as const)
  FbsBoardSettings.startBoardSettings(builder)
  FbsBoardSettings.addWidthPx(builder, clamp(settings.widthPx, 1, 16_384))
  FbsBoardSettings.addHeightPx(builder, clamp(settings.heightPx, 1, 16_384))
  FbsBoardSettings.addDisplayMode(builder, mapDisplayMode(settings.displayMode))
  FbsBoardSettings.addLayoutMode(builder, mapLayoutMode(settings.layoutMode))
  FbsBoardSettings.addFillColor(
    builder,
    Rgba.createRgba(builder, fillRgba[0], fillRgba[1], fillRgba[2], fillRgba[3])
  )
  FbsBoardSettings.addBackgroundEnabled(builder, settings.backgroundEnabled)
  if (bgRgba) {
    FbsBoardSettings.addBackgroundColor(
      builder,
      Rgba.createRgba(builder, bgRgba[0], bgRgba[1], bgRgba[2], bgRgba[3])
    )
  }
  if (mediaKeyOff) FbsBoardSettings.addBackgroundMediaKey(builder, mediaKeyOff)
  FbsBoardSettings.addBackgroundFillMode(builder, mapBgFillMode(settings.backgroundFillMode))
  FbsBoardSettings.addBackgroundBlurPx(builder, clamp(settings.backgroundBlurPx ?? 0, 0, 200))
  FbsBoardSettings.addCarouselEnabled(builder, settings.carouselEnabled)
  FbsBoardSettings.addCarouselAnimation(builder, mapCarouselAnimation(settings.carouselAnimation))
  FbsBoardSettings.addCarouselDurationSec(builder, clamp(settings.carouselDurationSec ?? 1, 0, 60))
  FbsBoardSettings.addCarouselIntervalSec(
    builder,
    clamp(settings.carouselIntervalSec ?? 3, 1, 3600)
  )
  if (boardNinePatchEnabled) {
    FbsBoardSettings.addBackgroundNinePatchEnabled(builder, true)
    FbsBoardSettings.addBackgroundNinePatchTop(builder, clamp(Number(boardNinePatch[0]) || 0, 0, 4096))
    FbsBoardSettings.addBackgroundNinePatchRight(builder, clamp(Number(boardNinePatch[1]) || 0, 0, 4096))
    FbsBoardSettings.addBackgroundNinePatchBottom(builder, clamp(Number(boardNinePatch[2]) || 0, 0, 4096))
    FbsBoardSettings.addBackgroundNinePatchLeft(builder, clamp(Number(boardNinePatch[3]) || 0, 0, 4096))
  }
  if (bgGradientCssOff) {
    FbsBoardSettings.addBackgroundGradientCss(builder, bgGradientCssOff)
  }
  const settingsOff = FbsBoardSettings.endBoardSettings(builder)

  let camOff = 0
  if (board.scene.view === "scene" && board.scene.camera) {
    const p = board.scene.camera.position
    const t = board.scene.camera.target
    FbsCameraPose.startCameraPose(builder)
    FbsCameraPose.addPosition(builder, Vec3.createVec3(builder, p[0], p[1], p[2]))
    FbsCameraPose.addTarget(builder, Vec3.createVec3(builder, t[0], t[1], t[2]))
    camOff = FbsCameraPose.endCameraPose(builder)
  }

  const rawLayers = (board.scene.cuboids ?? []).slice(0, 512)
  const tabParents = new Map<string, { labels: string[]; activeIndex: number }>()
  for (const l of rawLayers as EditableLayer[]) {
    const wt = l.kit?.widgetType
    if ((wt === "widget.group.panel-tab" || wt === "widget.group.tab") && l.kit?.sourceUid) {
      const labels = Array.isArray(l.widgetConfig?.options)
        ? l.widgetConfig.options
        : Array.isArray(l.kit.source?.widgets)
          ? l.kit.source.widgets.map((w, i) => (typeof w?.name === "string" && w.name ? w.name : `标签${i + 1}`))
          : []
      tabParents.set(`${l.groupId ?? ""}::${l.kit.sourceUid}`, {
        labels,
        activeIndex: l.kit.activeTabIndex ?? l.widgetConfig?.activeOption ?? 0,
      })
    }
  }
  const hiddenTabChildUids = new Set<string>()
  const layers = (rawLayers as EditableLayer[]).map((l) => {
    if (!l.kit?.parentUid) return l
    const parent = tabParents.get(`${l.groupId ?? ""}::${l.kit.parentUid}`)
    if (!parent || parent.labels.length === 0) return l
    const siblings = (rawLayers as EditableLayer[]).filter(
      (s) => (s.groupId ?? "") === (l.groupId ?? "") && s.kit?.parentUid === l.kit?.parentUid,
    )
    const tabCount = Math.max(1, parent.labels.length)
    if (siblings.length !== tabCount) return l
    const activeIdx = parent.activeIndex % tabCount
    const myPos = siblings.findIndex((s) => s.id === l.id)
    const expectedVisible = myPos === activeIdx
    if (!expectedVisible) {
      if (l.kit.sourceUid) hiddenTabChildUids.add(`${l.groupId ?? ""}::${l.kit.sourceUid}`)
      return { ...l, hidden: true }
    }
    return l
  }).map((l) => {
    if (l.hidden || !l.kit?.parentUid) return l
    if (hiddenTabChildUids.has(`${l.groupId ?? ""}::${l.kit.parentUid}`)) {
      return { ...l, hidden: true }
    }
    return l
  })
  const effectiveStates = resolveLayerEffectiveStates(layers as EditableLayer[])
  const effectiveLockedIds = new Set(
    [...effectiveStates].filter(([, state]) => state.locked).map(([id]) => id),
  )
  const layerOffsets = layers.map((layer, idx) =>
    packLayer(
      builder,
      layer,
      idx,
      mediaUrls,
      settings,
      depth,
      docTheme,
      conditionContext,
      linkedByLayer,
      layers,
      binaryAssetUrls,
      board.scene.sceneSettings?.worldOrigin,
      effectiveLockedIds,
      board.scene.background,
    )
  )
  const layersVecOff = FbsCanvasBoard.createLayersVector(builder, layerOffsets)

  const idOff = builder.createString(board.id || "board-1")
  const nameOff = builder.createString(board.name || "子看板1")
  let twinSceneOff = 0
  const scene = upgradeTwinScene(board.scene)
  if (hasTwinV2Fields(scene)) {
    twinSceneOff = packTwinSceneDocument(builder, { ...scene, schemaVersion: 2 }, mediaUrls, binaryAssetUrls)
  }

  FbsCanvasBoard.startCanvasBoard(builder)
  FbsCanvasBoard.addId(builder, idOff)
  FbsCanvasBoard.addName(builder, nameOff)
  FbsCanvasBoard.addView(
    builder,
    board.scene.view === "scene" ? SceneView.Scene : SceneView.Board
  )
  if (camOff) FbsCanvasBoard.addCamera(builder, camOff)
  FbsCanvasBoard.addSettings(builder, settingsOff)
  FbsCanvasBoard.addLayers(builder, layersVecOff)
  if (twinSceneOff) FbsCanvasBoard.addTwinScene(builder, twinSceneOff)
  return FbsCanvasBoard.endCanvasBoard(builder)
}

export function encodeBoardStackWire(board: TwinBoardInput) {
  const builder = new Builder(2048)
  const mediaUrls = new Map<string, string>()
  const binaryAssetUrls = new Map<string, string>()
  const boardOff = packBoard(builder, board, mediaUrls, 0, undefined, undefined, undefined, binaryAssetUrls)
  CanvasDocumentSnapshot.startCanvasDocumentSnapshot(builder)
  CanvasDocumentSnapshot.addActiveBoard(builder, boardOff)
  const root = CanvasDocumentSnapshot.endCanvasDocumentSnapshot(builder)
  CanvasDocumentSnapshot.finishCanvasDocumentSnapshotBuffer(builder, root)
  return {
    snapshot: builder.asUint8Array(),
    mediaUrls,
    binaryAssetUrls,
  }
}

export function serializeCanvasDocument(input: TwinDocumentInput) {
  const builder = new Builder(4096)
  const mediaUrls = new Map<string, string>()
  const binaryAssetUrls = new Map<string, string>()

  const activeBoardOff = packBoard(
    builder,
    input.activeBoard,
    mediaUrls,
    0,
    input.theme,
    input.conditionContext,
    input.linkedByLayer,
    binaryAssetUrls,
    input.activeRole === "fore",
  )
  const foreboardOff = input.foreboard
    ? packBoard(
        builder,
        input.foreboard,
        mediaUrls,
        0,
        input.theme,
        input.conditionContext,
        input.linkedByLayer,
        binaryAssetUrls,
        true,
      )
    : 0
  const backboardOff = input.backboard
    ? packBoard(
        builder,
        input.backboard,
        mediaUrls,
        0,
        input.theme,
        input.conditionContext,
        input.linkedByLayer,
        binaryAssetUrls,
      )
    : 0
  const mergedSelectedIds = new Set<string>(input.selectedIds ?? [])
  if (input.mode !== "editor") {
    const collectRuntimeSelectedNodes = (nodes: readonly { id?: string; props?: Record<string, unknown> }[] | undefined) => {
      if (!Array.isArray(nodes)) return
      for (const node of nodes) {
        if (
          typeof node?.id === "string" &&
          node.id &&
          (node.props?.selected === true || node.props?.highlighted === true)
        ) {
          mergedSelectedIds.add(node.id)
        }
      }
    }
    for (const brd of [input.activeBoard, input.foreboard, input.backboard]) {
      if (!brd?.scene) continue
      collectRuntimeSelectedNodes(brd.scene.nodes)
      for (const layer of brd.scene.cuboids ?? []) {
        collectRuntimeSelectedNodes(layer?.twinScene?.nodes)
      }
    }
  }
  const selOffsets = Array.from(mergedSelectedIds).map((id) => builder.createString(id))
  const selVecOff = CanvasDocumentSnapshot.createSelectedIdsVector(builder, selOffsets)

  const zoomIsFit = input.zoom === "fit" || input.zoom === undefined
  const zoomPercent = zoomIsFit ? 100 : clamp(input.zoom as number, 3, 400)
  const pan = input.panOffset ?? [0, 0]

  CanvasDocumentSnapshot.startCanvasDocumentSnapshot(builder)
  CanvasDocumentSnapshot.addMode(builder, mapRenderMode(input.mode))
  CanvasDocumentSnapshot.addActiveRole(builder, mapActiveRole(input.activeRole))
  CanvasDocumentSnapshot.addActiveBoard(builder, activeBoardOff)
  if (foreboardOff) CanvasDocumentSnapshot.addForeboard(builder, foreboardOff)
  if (backboardOff) CanvasDocumentSnapshot.addBackboard(builder, backboardOff)
  CanvasDocumentSnapshot.addSelectedIds(builder, selVecOff)
  CanvasDocumentSnapshot.addShowGrid(builder, input.showGrid ?? true)
  CanvasDocumentSnapshot.addShowRulers(builder, input.showRulers ?? true)
  CanvasDocumentSnapshot.addZoomIsFit(builder, zoomIsFit)
  CanvasDocumentSnapshot.addZoomPercent(builder, zoomPercent)
  CanvasDocumentSnapshot.addPanOffset(builder, Vec2.createVec2(builder, pan[0], pan[1]))
  const root = CanvasDocumentSnapshot.endCanvasDocumentSnapshot(builder)
  CanvasDocumentSnapshot.finishCanvasDocumentSnapshotBuffer(builder, root)

  return {
    snapshot: builder.asUint8Array(),
    mediaUrls,
    binaryAssetUrls,
  }
}

function collectMediaLayers(input: TwinDocumentInput): MediaLayerLike[] {
  const boards = [input.activeBoard, input.foreboard, input.backboard]
  const layers: MediaLayerLike[] = []
  for (const board of boards) {
    const cuboids = board?.scene.cuboids
    if (!Array.isArray(cuboids)) continue
    const effective = resolveLayerEffectiveStates(cuboids as EditableLayer[])
    for (const layer of cuboids) {
      if (layer && typeof layer === "object" && "media" in layer && (layer as { media?: unknown }).media) {
        const candidate = layer as EditableLayer
        const isMainVisualKit = isMainVisualKitLayer(candidate)
        if (candidate.kit && !isMainVisualKit && encodeKitSnapshot(candidate)) continue
        const id = String(layer.id ?? "")
        const hidden = Boolean(candidate.hidden || effective.get(id)?.hidden)
        layers.push({ id, media: candidate.media, hidden })
      }
    }
  }
  return layers
}

export function decodeCanvasEvent(bytes: Uint8Array): TwinCanvasEvent | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8) return null
  const bb = new ByteBuffer(bytes)
  if (!CanvasEventSnapshot.bufferHasIdentifier(bb)) return null
  const snap = CanvasEventSnapshot.getRootAsCanvasEventSnapshot(bb)

  const readVec3 = (
    fn: (target?: import("@/lib/generated/canvas-event/event-vec3").EventVec3) => import("@/lib/generated/canvas-event/event-vec3").EventVec3 | null
  ): Vector => {
    const v = fn.call(snap)
    return v ? [v.x(), v.y(), v.z()] : [0, 0, 0]
  }

  const readOptVec3 = (
    fn: (target?: import("@/lib/generated/canvas-event/event-vec3").EventVec3) => import("@/lib/generated/canvas-event/event-vec3").EventVec3 | null
  ): Vector | undefined => {
    const v = fn.call(snap)
    return v ? [v.x(), v.y(), v.z()] : undefined
  }

  switch (snap.kind()) {
    case EventKind.SelectionChanged: {
      const ids: string[] = []
      for (let i = 0; i < snap.idsLength(); i += 1) {
        const s = snap.ids(i)
        if (s !== null) ids.push(s)
      }
      return { type: "selectionChanged", ids }
    }
    case EventKind.LayerTransformPreview: {
      const rotationEuler = readOptVec3(snap.rotationEuler)
      return {
        type: "layerTransformPreview",
        id: snap.layerId() ?? "",
        center: readVec3(snap.center),
        size: readVec3(snap.size),
        ...(snap.hasRotation() ? { rotation: snap.rotationDeg() } : {}),
        ...(rotationEuler ? { rotationEuler } : {}),
      }
    }
    case EventKind.LayerTransformCommitted: {
      const rotationEuler = readOptVec3(snap.rotationEuler)
      return {
        type: "layerTransformCommitted",
        id: snap.layerId() ?? "",
        center: readVec3(snap.center),
        size: readVec3(snap.size),
        ...(snap.hasRotation() ? { rotation: snap.rotationDeg() } : {}),
        ...(rotationEuler ? { rotationEuler } : {}),
        label: snap.label() ?? "",
      }
    }
    case EventKind.MultiMoveCommitted: {
      const moves: { id: string; center: Vector }[] = []
      for (let i = 0; i < snap.movesLength(); i += 1) {
        const item = snap.moves(i)
        if (!item) continue
        const c = item.center()
        moves.push({
          id: item.id() ?? "",
          center: c ? [c.x(), c.y(), c.z()] : [0, 0, 0],
        })
      }
      return { type: "multiMoveCommitted", moves, label: snap.label() ?? "" }
    }
    case EventKind.CameraChanged:
      return {
        type: "cameraChanged",
        position: readVec3(snap.cameraPosition),
        target: readVec3(snap.cameraTarget),
        commit: snap.commit(),
      }
    case EventKind.ViewportChanged:
      return {
        type: "viewportChanged",
        originX: snap.originX(),
        originY: snap.originY(),
        scaleX: snap.scaleX(),
        scaleY: snap.scaleY(),
        fitPercent: snap.fitPercent(),
        zoomPercent: snap.zoomPercent(),
        zoomIsFit: snap.zoomIsFit(),
      }
    case EventKind.ContextMenu:
      return {
        type: "contextMenu",
        clientX: snap.clientX(),
        clientY: snap.clientY(),
        layerId: snap.layerId(),
      }
    case EventKind.Telemetry:
      return {
        type: "telemetry",
        fps: snap.fps(),
        visibleLayers: snap.visibleLayers(),
        totalLayers: snap.totalLayers(),
      }
    case EventKind.WidgetInteraction:
      return {
        type: "widgetInteraction",
        layerId: snap.layerId() ?? "",
        kind: snap.interactionKind() ?? "",
        value: snap.interactionValue() ?? "",
      }
    case EventKind.ChartElementClicked:
      return {
        type: "chartElementClicked",
        layerId: snap.layerId() ?? "",
        seriesIndex: snap.seriesIndex(),
        dataIndex: snap.dataIndex(),
        category: snap.category() ?? "",
        ...(snap.hasNumericValue() ? { numericValue: snap.numericValue() } : {}),
      }
    case EventKind.LayerSelected: {
      const ids: string[] = []
      for (let i = 0; i < snap.idsLength(); i += 1) {
        const s = snap.ids(i)
        if (s !== null) ids.push(s)
      }
      const nodeId = snap.nodeId()
      return {
        type: "layerSelected",
        layerId: snap.layerId() ?? "",
        ...(nodeId ? { nodeId } : {}),
        ids,
      }
    }
    case EventKind.ObjectClicked: {
      const hitPoint = readOptVec3(snap.hitPoint) ?? readOptVec3(snap.center)
      const button = snap.hasButton() ? snap.button() : undefined
      const monomerId = snap.monomerId() || undefined
      const payload: Record<string, unknown> = {}
      if (button !== undefined) payload.button = button
      if (monomerId !== undefined) payload.monomerId = monomerId
      return {
        type: "objectClicked",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
        ...(hitPoint ? { hitPoint } : {}),
        ...(button !== undefined ? { button } : {}),
        ...(monomerId !== undefined ? { monomerId } : {}),
        ...(Object.keys(payload).length > 0 ? { payload } : {}),
      }
    }
    case EventKind.ObjectHoverEnter: {
      const monomerId = snap.monomerId() || undefined
      return {
        type: "objectHoverEnter",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
        ...(monomerId ? { monomerId, payload: { monomerId } } : {}),
      }
    }
    case EventKind.ObjectHoverLeave: {
      const monomerId = snap.monomerId() || undefined
      return {
        type: "objectHoverLeave",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
        ...(monomerId ? { monomerId, payload: { monomerId } } : {}),
      }
    }
    case EventKind.MarkerClicked: {
      const markerKey = snap.markerKey() || undefined
      const markerState = snap.markerState() || undefined
      const payload: Record<string, unknown> = {}
      if (markerKey !== undefined) payload.markerKey = markerKey
      if (markerState !== undefined) payload.markerState = markerState
      return {
        type: "markerClicked",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
        markerId: snap.markerId() ?? "",
        ...(markerKey ? { markerKey } : {}),
        ...(markerState ? { markerState } : {}),
        ...(Object.keys(payload).length > 0 ? { payload } : {}),
      }
    }
    case EventKind.MarkerSelected: {
      const markerKey = snap.markerKey() || undefined
      const markerState = snap.markerState() || undefined
      const payload: Record<string, unknown> = {}
      if (markerKey !== undefined) payload.markerKey = markerKey
      if (markerState !== undefined) payload.markerState = markerState
      return {
        type: "markerSelected",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
        markerId: snap.markerId() ?? "",
        ...(markerKey ? { markerKey } : {}),
        ...(markerState ? { markerState } : {}),
        ...(Object.keys(payload).length > 0 ? { payload } : {}),
      }
    }
    case EventKind.MarkerDeselected: {
      const markerKey = snap.markerKey() || undefined
      return {
        type: "markerDeselected",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
        markerId: snap.markerId() ?? "",
        ...(markerKey ? { markerKey, payload: { markerKey } } : {}),
      }
    }
    case EventKind.DistanceNear: {
      return {
        type: "distanceNear",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
        distanceM: snap.distanceM(),
      }
    }
    case EventKind.DistanceFar: {
      return {
        type: "distanceFar",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
        distanceM: snap.distanceM(),
      }
    }
    case EventKind.FrustumEnter: {
      return {
        type: "frustumEnter",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
      }
    }
    case EventKind.FrustumExit: {
      return {
        type: "frustumExit",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
      }
    }
    case EventKind.TelemetryUpdated: {
      const warnings: string[] = []
      for (let i = 0; i < snap.warningsLength(); i += 1) {
        const w = snap.warnings(i)
        if (w !== null) warnings.push(w)
      }
      const warningCodes: TelemetryWarningCode[] = []
      for (let i = 0; i < snap.warningCodesLength(); i += 1) {
        const c = snap.warningCodes(i)
        if (c !== null) warningCodes.push(c)
      }
      const mercatorClamped = snap.mercatorClamped()
      const memoryMb = snap.memoryMb()
      return {
        type: "telemetryUpdated",
        fps: snap.fps(),
        visibleLayers: snap.visibleLayers(),
        totalLayers: snap.totalLayers(),
        drawCalls: snap.drawCalls(),
        vertices: snap.vertices(),
        maxTexturePx: snap.maxTexturePx(),
        gpuTier: snap.gpuTier() ?? "",
        light3dActive: snap.light3dActive(),
        originDistanceM: snap.originDistanceM(),
        mercatorClamped,
        memoryMb,
        warnings,
        warningCodes,
        prepassActive: snap.prepassActive(),
        highCostFxCount: snap.highCostFxCount(),
      }
    }
    case EventKind.PresetViewReached: {
      return {
        type: "presetViewReached",
        cameraId: snap.cameraId() ?? "",
        presetId: snap.presetId() ?? "",
      }
    }
    case EventKind.WalkPatrolFinished: {
      return {
        type: "walkPatrolFinished",
        cameraId: snap.cameraId() ?? "",
      }
    }
    case EventKind.PointerLockChanged: {
      return {
        type: "pointerLockChanged",
        cameraId: snap.cameraId() ?? "",
        locked: snap.pointerLocked(),
      }
    }
    case EventKind.PlottingDiagnostic: {
      return {
        type: "plottingDiagnostic",
        layerId: snap.layerId() ?? "",
        nodeId: snap.nodeId() ?? "",
        code: snap.diagnosticCode(),
        message: snap.diagnosticMessage() ?? "",
      }
    }
    case EventKind.FxDiagnostic: {
      const layerId = snap.layerId() || undefined
      const nodeId = snap.nodeId() || undefined
      const message = snap.diagnosticMessage() || undefined
      return {
        type: "fxDiagnostic",
        code: snap.fxDiagnosticCode(),
        ...(layerId ? { layerId } : {}),
        ...(nodeId ? { nodeId } : {}),
        ...(message ? { message } : {}),
      }
    }
    case EventKind.CameraFocusNearVertical: {
      return {
        type: "cameraFocusNearVertical",
        cameraId: snap.cameraId() ?? "",
        distanceM: snap.distanceM(),
        ...(snap.hasPrevDistance() ? { prevDistanceM: snap.prevDistanceM() } : {}),
      }
    }
    case EventKind.CameraFocusFarVertical: {
      return {
        type: "cameraFocusFarVertical",
        cameraId: snap.cameraId() ?? "",
        distanceM: snap.distanceM(),
        ...(snap.hasPrevDistance() ? { prevDistanceM: snap.prevDistanceM() } : {}),
      }
    }
    case EventKind.AssetLoadProgress: {
      return {
        type: "assetLoadProgress",
        loading: snap.assetsLoading(),
        loaded: snap.assetsLoaded(),
        failed: snap.assetsFailed(),
        revision: Number(snap.assetsRevision()),
      }
    }
    default:
      return null
  }
}

export type ChartInteractionCallbacks = {
  switchState?: (stateId: string, targetLayerId?: string) => void
  updateLayer?: (layerId: string, patch: Partial<EditableLayer>) => void
  getLayer?: (layerId: string) => EditableLayer | undefined
  navigateBoard?: (boardId: string) => void
  refreshData?: (sourceId?: string) => void
  updateParam?: (key: string, value: string) => void
  payloadWrite?: (sourceId: string, payload: unknown) => void
  clearPayload?: (sourceId: string) => void
  openUrl?: (url: string, openMode?: "blank" | "self") => void
  controlPopup?: (targetId: string, payload?: string) => void
  controlCarousel?: (targetId: string, payload?: string) => void
  widgetCustom?: (targetId: string, payload?: string) => void
  fullscreenControl?: (payload?: string) => void
  guestLogout?: () => void
  emitEvent?: (eventName: string, payload: unknown) => void
  triggerDevEvent?: (eventName: string, payload: unknown, layerId: string, implicitSelf?: boolean) => void
  runScript?: (code: string, event: ChartElementEventPayload, rule: InteractionRule) => void
  onLog?: (msg: string) => void
  selectMarker?: (slotId: string, markerId: string) => void
  deselectMarker?: (slotId: string, markerId: string) => void
  switchMarkerView?: (slotId: string, markerId: string, durationSec?: number) => void
  focusObjectView?: (slotId: string, nodeId: string, durationSec?: number) => void
  switchCamera?: (
    cameraId: string,
    presetId?: string,
    durationSec?: number,
    easing?: string,
  ) => void
  triggerTwin3dFx?: (
    action: Twin3dFxAction,
    rule: Pick<InteractionRule, "target" | "actionPayload">,
  ) => void
  getProjectParams?: () => Record<string, string>
  logNoopPayload?: (event: ChartElementEventPayload) => void
}

export function matchChartElementRules(
  rules: readonly InteractionRule[] | undefined,
  category: string | readonly string[],
  cancelled: boolean,
): InteractionRule[] {
  if (!Array.isArray(rules)) return []
  const cats = Array.isArray(category) ? category : [category]
  return rules.filter((rule) => {
    if (!rule || !rule.enabled) return false
    if (
      rule.trigger !== "chartElementClick" &&
      rule.trigger !== "element-click" &&
      rule.trigger !== "click"
    ) {
      return false
    }
    if (rule.trigger === "click" && rule.chartClickObject === "component") {
      return false
    }
    const targetItem = rule.allItems
    if (
      targetItem &&
      targetItem !== "all" &&
      targetItem !== "series" &&
      targetItem !== "category" &&
      !cats.includes(targetItem)
    ) {
      return false
    }
    if (cancelled && rule.cancelTrigger !== true) {
      return false
    }
    return true
  })
}

export function executeInteractionRulesWithOrder(
  rules: readonly InteractionRule[],
  runOne: (rule: InteractionRule) => void | Promise<void>,
  options?: { honorDelayMs?: boolean; signal?: AbortSignal },
): Promise<void> | void {
  const honorDelay = options?.honorDelayMs !== false
  const signal = options?.signal
  const hasSequential = rules.some((r) => r.order === "sequential")
  const hasDelay = honorDelay && rules.some((r) => Number(r.delayMs ?? 0) > 0)
  if (!hasSequential && !hasDelay) {
    for (const rule of rules) {
      if (signal?.aborted) return
      void runOne(rule)
    }
    return
  }
  const waitDelay = (ms: number): Promise<boolean> => {
    if (ms <= 0) return Promise.resolve(!signal?.aborted)
    if (signal?.aborted) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer)
        resolve(false)
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort)
        resolve(!signal?.aborted)
      }, ms)
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }
  return (async () => {
    const pendingParallel: Promise<void>[] = []
    for (const rule of rules) {
      if (signal?.aborted) return
      const delayMs = honorDelay ? Math.max(0, Number(rule.delayMs ?? 0)) : 0
      if (rule.order === "sequential") {
        if (pendingParallel.length > 0) {
          await Promise.all(pendingParallel.splice(0, pendingParallel.length))
          if (signal?.aborted) return
        }
        if (delayMs > 0) {
          const ok = await waitDelay(delayMs)
          if (!ok) return
        } else {
          await Promise.resolve()
          if (signal?.aborted) return
        }
        await runOne(rule)
      } else if (delayMs > 0) {
        pendingParallel.push(
          waitDelay(delayMs).then(async (ok) => {
            if (!ok) return
            await runOne(rule)
          }),
        )
      } else {
        const res = runOne(rule)
        if (res && typeof (res as Promise<void>).then === "function") {
          pendingParallel.push(res as Promise<void>)
        }
      }
    }
    if (pendingParallel.length > 0) {
      await Promise.all(pendingParallel)
    }
  })()
}

export function executeChartInteractionAction(
  rule: InteractionRule,
  event: ChartElementEventPayload,
  callbacks: ChartInteractionCallbacks = {},
  options?: { cancelled?: boolean },
): { handled: boolean; action: string } {
  const targetId = !rule.target || rule.target === "__self__" ? event.layerId : rule.target
  const dispatchCustom = (name: string, detail: Record<string, unknown>) => {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent(name, { detail }))
    }
  }

  switch (rule.action) {
    case "switch-state": {
      const nextState = options?.cancelled
        ? "default"
        : rule.targetStateId || rule.actionPayload || "default"
      if (callbacks.switchState) {
        callbacks.switchState(nextState, targetId)
      } else {
        dispatchCustom("dt:switch-state", { stateId: nextState, targetId, event })
      }
      return { handled: true, action: rule.action }
    }
    case "update-setting": {
      const targetLayer = callbacks.getLayer?.(targetId)
      const paramsMap = callbacks.getProjectParams?.()
      const resolvedPayload = rule.actionPayload
        ? interpolateParamTemplate(rule.actionPayload, event, paramsMap)
        : undefined
      if (targetLayer && callbacks.updateLayer) {
        if (rule.settingField) {
          const applied = applyOptionPropertyValue(
            targetLayer,
            rule.settingField,
            resolvedPayload ?? event.category,
          )
          const patch: Partial<EditableLayer> = {}
          if (applied.hidden !== targetLayer.hidden) patch.hidden = applied.hidden
          if (applied.opacity !== targetLayer.opacity) patch.opacity = applied.opacity
          if (applied.panelBackground !== targetLayer.panelBackground) {
            patch.panelBackground = applied.panelBackground
          }
          if (applied.fontSize !== targetLayer.fontSize) patch.fontSize = applied.fontSize
          if (applied.borderColor !== targetLayer.borderColor) patch.borderColor = applied.borderColor
          if (applied.borderWidth !== targetLayer.borderWidth) patch.borderWidth = applied.borderWidth
          if (applied.borderRadius !== targetLayer.borderRadius) patch.borderRadius = applied.borderRadius
          if (applied.rotation !== targetLayer.rotation) patch.rotation = applied.rotation
          if (applied.widgetConfig !== targetLayer.widgetConfig) {
            patch.widgetConfig = {
              ...applied.widgetConfig,
              ...(rule.settingField === "dataFilterValue" || rule.settingField === "scriptParam"
                ? { [rule.settingField]: resolvedPayload ?? event.category }
                : {}),
            }
          }
          if (applied.kit !== targetLayer.kit) patch.kit = applied.kit
          if (applied.chart !== targetLayer.chart) patch.chart = applied.chart
          if (Object.keys(patch).length > 0) {
            callbacks.updateLayer(targetId, patch)
          }
        } else if (resolvedPayload && targetLayer.chart) {
          try {
            const parsed = JSON.parse(resolvedPayload) as Record<string, unknown>
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              const nestedData =
                parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
                  ? (parsed.data as Record<string, unknown>)
                  : undefined
              const nestedChart =
                parsed.chart && typeof parsed.chart === "object" && !Array.isArray(parsed.chart)
                  ? (parsed.chart as Record<string, unknown>)
                  : undefined
              callbacks.updateLayer(targetId, {
                chart: {
                  ...targetLayer.chart,
                  data: {
                    ...targetLayer.chart.data,
                    ...nestedData,
                    chart: {
                      ...(targetLayer.chart.data.chart as Record<string, unknown> | undefined),
                      ...(nestedData?.chart && typeof nestedData.chart === "object" && !Array.isArray(nestedData.chart)
                        ? (nestedData.chart as Record<string, unknown>)
                        : undefined),
                      ...(nestedChart ?? (!nestedData && !nestedChart ? parsed : undefined)),
                    },
                  },
                },
              })
            }
          } catch {
            // ignore non-json setting payload
          }
        } else if (resolvedPayload) {
          try {
            const parsed = JSON.parse(resolvedPayload) as Record<string, unknown>
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              callbacks.updateLayer(targetId, {
                widgetConfig: { ...targetLayer.widgetConfig, ...parsed },
              })
            }
          } catch {
            // ignore non-json setting payload
          }
        }
      }
      return { handled: true, action: rule.action }
    }
    case "show-layer":
    case "hide-layer":
    case "toggle-layer": {
      const targetLayer = callbacks.getLayer?.(targetId)
      const currentHidden = targetLayer?.hidden === true
      const nextHidden =
        rule.action === "toggle-layer" ? !currentHidden : rule.action === "hide-layer"
      if (callbacks.updateLayer) {
        callbacks.updateLayer(targetId, { hidden: nextHidden })
      } else {
        dispatchCustom("dt:layer-visibility", { targetId, hidden: nextHidden })
      }
      return { handled: true, action: rule.action }
    }
    case "control-popup": {
      if (callbacks.controlPopup) {
        callbacks.controlPopup(targetId, rule.actionPayload)
      } else {
        const targetLayer = callbacks.getLayer?.(targetId)
        if (targetLayer && callbacks.updateLayer) {
          const mode = (rule.actionPayload ?? "").trim().toLowerCase()
          const nextHidden = mode === "close" || mode === "hide" ? true : mode === "open" || mode === "show" ? false : !targetLayer.hidden
          callbacks.updateLayer(targetId, { hidden: nextHidden })
        }
        dispatchCustom("dt:control-popup", { targetId, payload: rule.actionPayload, event })
      }
      return { handled: true, action: rule.action }
    }
    case "widget-custom":
    case "componentCustom": {
      if (callbacks.widgetCustom) {
        callbacks.widgetCustom(targetId, rule.actionPayload)
      } else {
        const targetLayer = callbacks.getLayer?.(targetId)
        if (targetLayer?.chart && callbacks.updateLayer && (rule.actionPayload === "playChart" || rule.id === "chart-play")) {
          const opts = (targetLayer.chart.data.chart ?? {}) as Record<string, unknown>
          const rev = Number(opts.racingPlayRevision ?? 0) + 1
          callbacks.updateLayer(targetId, {
            chart: {
              ...targetLayer.chart,
              data: {
                ...targetLayer.chart.data,
                chart: { ...opts, playAnimation: true, racingPlayRevision: rev },
              },
            },
          })
        }
        dispatchCustom("dt:widget-custom", { targetId, payload: rule.actionPayload, event })
      }
      return { handled: true, action: rule.action }
    }
    case "control-carousel": {
      const rawTarget = (rule.target ?? "").trim()
      const sourceLayer = callbacks.getLayer?.(event.layerId)
      const carouselTargetId =
        !rawTarget || rawTarget === "__self__"
          ? (sourceLayer?.chart ? event.layerId : "__board__")
          : rawTarget
      if (callbacks.controlCarousel) {
        callbacks.controlCarousel(carouselTargetId, rule.actionPayload)
      } else {
        const targetLayer = callbacks.getLayer?.(carouselTargetId)
        if (targetLayer?.chart && callbacks.updateLayer) {
          const dataObj = targetLayer.chart.data as Record<string, unknown>
          const mode = (rule.actionPayload ?? "").trim().toLowerCase()
          const nextCarousel =
            mode === "stop" || mode === "pause"
              ? false
              : mode === "start" || mode === "play"
                ? true
                : !(dataObj.tBarRowCarousel === true)
          callbacks.updateLayer(carouselTargetId, {
            chart: {
              ...targetLayer.chart,
              data: { ...targetLayer.chart.data, tBarRowCarousel: nextCarousel },
            },
          })
        }
        dispatchCustom("dt:control-carousel", {
          targetId: carouselTargetId,
          payload: rule.actionPayload,
          event,
        })
      }
      return { handled: true, action: rule.action }
    }
    case "refresh-data": {
      const sourceId = rule.actionPayload?.trim() || (rule.target && rule.target !== "__self__" && rule.target !== "__board__" ? rule.target : undefined)
      if (callbacks.refreshData) {
        callbacks.refreshData(sourceId)
      } else {
        dispatchCustom("dt:refresh-data", { sourceId, event })
      }
      return { handled: true, action: rule.action }
    }
    case "fullscreen-control": {
      if (callbacks.fullscreenControl) {
        callbacks.fullscreenControl(rule.actionPayload)
      } else {
        if (typeof document !== "undefined") {
          const mode = (rule.actionPayload ?? "").trim().toLowerCase()
          if (mode === "exit" && document.fullscreenElement) {
            void document.exitFullscreen?.().catch(() => {})
          } else if (mode === "enter" && !document.fullscreenElement) {
            void document.documentElement?.requestFullscreen?.().catch(() => {})
          } else if (document.fullscreenElement) {
            void document.exitFullscreen?.().catch(() => {})
          } else {
            void document.documentElement?.requestFullscreen?.().catch(() => {})
          }
        }
        dispatchCustom("dt:fullscreen-control", { payload: rule.actionPayload, event })
      }
      return { handled: true, action: rule.action }
    }
    case "update-param": {
      const raw = (rule.actionPayload ?? "").trim()
      const eqIdx = raw.indexOf("=")
      const trimmedTarget = (rule.target ?? "").trim()
      const paramsMap = callbacks.getProjectParams?.()
      const hasConcreteTarget = Boolean(
        trimmedTarget && !["__self__", "__board__", "__scene__"].includes(trimmedTarget),
      )
      let paramKey: string
      let paramVal: string
      if (eqIdx > 0) {
        paramKey = raw.slice(0, eqIdx).trim()
        paramVal = interpolateParamTemplate(raw.slice(eqIdx + 1).trim(), event, paramsMap)
      } else if (
        raw.includes("{:") ||
        raw.includes("{{") ||
        /\{[A-Za-z_][\w-]*:[^{}\r\n]*\}/.test(raw)
      ) {
        paramKey = hasConcreteTarget ? trimmedTarget : rule.settingField || "selectedCategory"
        paramVal = interpolateParamTemplate(raw, event, paramsMap)
      } else if (hasConcreteTarget) {
        paramKey = trimmedTarget
        paramVal = raw || event.category
      } else {
        paramKey = raw || rule.settingField || "selectedCategory"
        paramVal = event.category
      }
      if (callbacks.updateParam) {
        callbacks.updateParam(paramKey, paramVal)
      } else {
        dispatchCustom("dt:update-param", { key: paramKey, value: paramVal, event })
      }
      return { handled: true, action: rule.action }
    }
    case "select-marker": {
      const { slotId, markerId } = parseMarkerActionTarget(
        rule,
        event.layerId,
        event.category,
      )
      if (callbacks.selectMarker) {
        callbacks.selectMarker(slotId, markerId)
      } else {
        dispatchCustom("dt:select-marker", { slotId, markerId, event })
      }
      return { handled: true, action: rule.action }
    }
    case "deselect-marker": {
      const { slotId, markerId } = parseMarkerActionTarget(rule, event.layerId, "")
      if (callbacks.deselectMarker) {
        callbacks.deselectMarker(slotId, markerId)
      } else {
        dispatchCustom("dt:deselect-marker", { slotId, markerId, event })
      }
      return { handled: true, action: rule.action }
    }
    case "switch-marker-view": {
      const { slotId, markerId, durationSec } = parseMarkerActionTarget(
        rule,
        event.layerId,
        event.category,
      )
      if (callbacks.switchMarkerView) {
        callbacks.switchMarkerView(slotId, markerId, durationSec)
      } else {
        dispatchCustom("dt:switch-marker-view", {
          slotId,
          markerId,
          ...(durationSec !== undefined ? { durationSec } : {}),
          event,
        })
      }
      return { handled: true, action: rule.action }
    }
    case "switch-camera":
    case "camera-preset-flyto": {
      const { cameraId, presetId, durationSec: parsedDur, easing } = parseCameraActionTarget(rule)
      const durationSec =
        parsedDur ?? (rule.action === "camera-preset-flyto" && presetId ? 1.2 : undefined)
      if (callbacks.switchCamera) {
        callbacks.switchCamera(cameraId, presetId, durationSec, easing)
      } else {
        dispatchCustom("dt:switch-camera", {
          cameraId,
          ...(presetId ? { presetId } : {}),
          ...(durationSec !== undefined ? { durationSec } : {}),
          ...(easing ? { easing } : {}),
          event,
        })
      }
      return { handled: true, action: rule.action }
    }
    case "focus-object-view": {
      const { slotId, nodeId, durationSec } = parseFocusObjectActionTarget(
        rule,
        event.category || event.layerId,
      )
      if (callbacks.focusObjectView) {
        callbacks.focusObjectView(slotId, nodeId, durationSec)
      } else {
        dispatchCustom("dt:focus-object-view", {
          slotId,
          nodeId,
          ...(durationSec !== undefined ? { durationSec } : {}),
          event,
        })
      }
      return { handled: true, action: rule.action }
    }
    case "fly-to": {
      const slotLayer = event.layerId ? callbacks.getLayer?.(event.layerId) : undefined
      const twinScene = slotLayer?.twinScene
      const fallbackMarkerId =
        (typeof event.row?.markerId === "string" && event.row.markerId) ||
        (typeof event.row?.markerKey === "string" && event.row.markerKey) ||
        (typeof event.row?.nodeId === "string" && event.row.nodeId) ||
        event.category ||
        ""
      const parsed = parseFlyToActionTarget(rule, {
        slotId: twinScene ? event.layerId : "",
        fallbackMarkerId,
        twinCameras: twinScene?.cameras,
        twinNodes: twinScene?.nodes,
        resolveSlotLayer: (id) => Boolean(callbacks.getLayer?.(id)?.twinScene),
      })
      if (parsed.kind === "camera") {
        if (callbacks.switchCamera) {
          callbacks.switchCamera(parsed.cameraId, parsed.presetId, parsed.durationSec)
        } else {
          dispatchCustom("dt:switch-camera", {
            cameraId: parsed.cameraId,
            ...(parsed.presetId ? { presetId: parsed.presetId } : {}),
            durationSec: parsed.durationSec,
            event,
          })
        }
      } else if (callbacks.switchMarkerView) {
        callbacks.switchMarkerView(parsed.slotId, parsed.markerId, parsed.durationSec)
      } else {
        dispatchCustom("dt:switch-marker-view", {
          slotId: parsed.slotId,
          markerId: parsed.markerId,
          durationSec: parsed.durationSec,
          event,
        })
      }
      return { handled: true, action: rule.action }
    }
    case "guest-logout": {
      if (callbacks.guestLogout) {
        callbacks.guestLogout()
      } else {
        if (typeof window !== "undefined") {
          try {
            window.localStorage.removeItem("dt:guest-session")
            window.sessionStorage.removeItem("dt:guest-session")
          } catch {
            // ignore storage failure
          }
        }
        dispatchCustom("dt:guest-logout", { event })
      }
      return { handled: true, action: rule.action }
    }
    case "payload-write": {
      const sourceId = (rule.target && rule.target !== "__self__" && rule.target !== "__board__" ? rule.target : "") || (rule.actionPayload ?? "").trim()
      let nextPayload: unknown = {
        category: event.category,
        seriesIndex: event.seriesIndex,
        dataIndex: event.dataIndex,
        value: event.numericValue,
      }
      if (rule.actionPayload) {
        try {
          nextPayload = JSON.parse(rule.actionPayload)
        } catch {
          // keep event payload object when actionPayload is source id or plain text
        }
      }
      if (callbacks.payloadWrite) {
        callbacks.payloadWrite(sourceId, nextPayload)
      } else {
        dispatchCustom("dt:payload-write", { sourceId, payload: nextPayload, event })
      }
      return { handled: true, action: rule.action }
    }
    case "clear-payload": {
      const sourceId = (rule.target && rule.target !== "__self__" && rule.target !== "__board__" ? rule.target : "") || (rule.actionPayload ?? "").trim()
      if (callbacks.clearPayload) {
        callbacks.clearPayload(sourceId)
      } else {
        dispatchCustom("dt:clear-payload", { sourceId, event })
      }
      return { handled: true, action: rule.action }
    }
    case "navigate-board": {
      if (rule.target) {
        if (callbacks.navigateBoard) {
          callbacks.navigateBoard(rule.target)
        } else {
          dispatchCustom("dt:navigate-board", { boardId: rule.target, event })
        }
      }
      return { handled: true, action: rule.action }
    }
    case "open-url": {
      if (rule.actionPayload) {
        const resolvedUrl = interpolateParamTemplate(
          rule.actionPayload,
          event,
          callbacks.getProjectParams?.(),
        )
        if (callbacks.openUrl) {
          callbacks.openUrl(resolvedUrl, rule.openMode)
        } else if (typeof window !== "undefined") {
          try {
            const parsed = new URL(resolvedUrl.trim())
            if (parsed.protocol === "http:" || parsed.protocol === "https:") {
              if (rule.openMode === "self") {
                window.location.assign(parsed.href)
              } else {
                window.open(parsed.href, "_blank", "noopener,noreferrer")
              }
            }
          } catch {
            // ignore invalid url
          }
        }
      }
      return { handled: true, action: rule.action }
    }
    case "emit-event": {
      const eventName = rule.eventName?.trim() || "chart-element-click"
      const resolvedEventPayload = rule.actionPayload
        ? interpolateParamTemplate(rule.actionPayload, event, callbacks.getProjectParams?.())
        : event
      if (callbacks.emitEvent) {
        callbacks.emitEvent(eventName, resolvedEventPayload)
      } else {
        dispatchCustom("dt:interaction-event", { eventName, payload: resolvedEventPayload, event })
      }
      return { handled: true, action: rule.action }
    }
    case "trigger-dev-event": {
      const eventName = rule.eventName?.trim() || "chart-element-click"
      const resolvedDevPayload = rule.actionPayload
        ? interpolateParamTemplate(rule.actionPayload, event, callbacks.getProjectParams?.())
        : event
      const implicitSelf = !rule.target || rule.target === "__self__"
      const resolvedTargetId = implicitSelf ? event.layerId : rule.target
      if (callbacks.triggerDevEvent) {
        callbacks.triggerDevEvent(eventName, resolvedDevPayload, resolvedTargetId, implicitSelf)
      } else {
        dispatchCustom("dt:dev-event", {
          eventName,
          payload: resolvedDevPayload,
          layerId: resolvedTargetId,
          ...(implicitSelf ? { implicitSelf: true } : {}),
          event,
        })
      }
      return { handled: true, action: rule.action }
    }
    case "run-script": {
      if (rule.actionPayload?.trim()) {
        if (callbacks.runScript) {
          callbacks.runScript(rule.actionPayload, event, rule)
        } else {
          dispatchCustom("dt:run-script", { targetId, payload: rule.actionPayload, event })
        }
      }
      return { handled: true, action: rule.action }
    }
    case "animation-play":
    case "animation-go-frame":
    case "enable-layer-animation":
    case "disable-layer-animation":
    case "recover-layer-animation":
    case "enable-boom-animation":
    case "disable-boom-animation":
    case "reset-particle":
    case "reset-physics":
    case "shallow-water-start":
    case "shallow-water-pause":
    case "shallow-water-reset":
    case "shallow-water-capture-gis":
    case "select-node":
    case "unselect-node":
    case "set-node-opacity":
    case "highlight-node": {
      const resolvedFxPayload = rule.actionPayload
        ? interpolateParamTemplate(rule.actionPayload, event, callbacks.getProjectParams?.())
        : undefined
      const effectiveRule = {
        target: rule.target,
        ...(resolvedFxPayload !== undefined ? { actionPayload: resolvedFxPayload } : {}),
      }
      const parsedFx = parseTwin3dFxActionTarget(effectiveRule, event.layerId)
      if (callbacks.triggerTwin3dFx) {
        callbacks.triggerTwin3dFx(rule.action, effectiveRule)
      } else {
        dispatchCustom("dt:twin-3d-fx", {
          action: rule.action,
          slotId: parsedFx.slotId,
          nodeId: parsedFx.nodeId,
          payload: resolvedFxPayload,
          event,
        })
      }
      return { handled: true, action: rule.action }
    }
    case "noop": {
      callbacks.logNoopPayload?.(event)
      dispatchCustom("dt:noop-payload", { payloadJson: JSON.stringify(event), event })
      return { handled: true, action: "noop" }
    }
    default: {
      if (typeof rule.action === "string" && rule.action.startsWith("control-custom:")) {
        const command = rule.action.slice("control-custom:".length).trim()
        const resolvedPayload = rule.actionPayload
          ? interpolateParamTemplate(rule.actionPayload, event, callbacks.getProjectParams?.())
          : ""
        if (
          (command === "openPopup"
            || command === "closePopup"
            || command === "hide-popup"
            || command === "toggle-popup")
          && callbacks.controlPopup
        ) {
          const popupMode =
            command === "openPopup"
              ? "open"
              : command === "toggle-popup"
                ? "toggle"
                : "close"
          callbacks.controlPopup(targetId, popupMode)
          return { handled: true, action: rule.action }
        }
        if (callbacks.widgetCustom) {
          callbacks.widgetCustom(
            targetId,
            resolvedPayload ? `${command}:${resolvedPayload}` : command,
          )
          return { handled: true, action: rule.action }
        }
        dispatchCustom("dt:control-custom", {
          targetId,
          command,
          payload: resolvedPayload,
          event,
        })
        return { handled: true, action: rule.action }
      }
      return { handled: false, action: rule.action }
    }
  }
}

function normalizeSceneLight3d(
  scene: Scene | EditableScene,
  capabilities: RuntimeCapabilityReport,
): Scene | EditableScene {
  let nextScene = scene
  const topLight3d = scene.sceneSettings?.light3d
  if (topLight3d && (topLight3d.mode === "mobileOnly" || topLight3d.mode === "autoByPerformance")) {
    const decision = evaluateLight3dPolicy(topLight3d, capabilities)
    // Preserve `"autoByPerformance"` when initial GPU score passes so Rust's runtime
    // `set_gpu_score` + 30-frame `<24 FPS` hysteresis latch stays active (`DEF-TWIN-20`).
    const effectiveMode = decision.active
      ? "on"
      : topLight3d.mode === "autoByPerformance"
        ? "autoByPerformance"
        : "off"
    if (effectiveMode !== topLight3d.mode) {
      nextScene = {
        ...nextScene,
        sceneSettings: {
          ...nextScene.sceneSettings,
          light3d: { ...topLight3d, mode: effectiveMode },
        },
      }
    }
  }
  const cuboids = nextScene.cuboids
  if (Array.isArray(cuboids) && cuboids.some((c) => c.twinScene?.sceneSettings?.light3d)) {
    let anyChanged = false
    const nextCuboids = cuboids.map((layer) => {
      if (!layer.twinScene) return layer
      const normalizedTwin = normalizeSceneLight3d(layer.twinScene, capabilities)
      if (normalizedTwin === layer.twinScene) return layer
      anyChanged = true
      return { ...layer, twinScene: normalizedTwin as EditableScene }
    })
    if (anyChanged) {
      nextScene = { ...nextScene, cuboids: nextCuboids as EditableScene["cuboids"] }
    }
  }
  return nextScene
}

export function normalizeInputLight3d(
  input: TwinDocumentInput,
  capabilities?: RuntimeCapabilityReport,
): TwinDocumentInput {
  if (!capabilities) return input
  const nextActiveScene = normalizeSceneLight3d(input.activeBoard.scene, capabilities)
  if (nextActiveScene === input.activeBoard.scene) return input
  return {
    ...input,
    activeBoard: {
      ...input.activeBoard,
      scene: nextActiveScene,
    },
  }
}

export function inferBinaryAssetMime(url: string, headerMime?: string | null): string {
  const cleanHeader = headerMime?.split(";")[0]?.trim()
  if (cleanHeader && cleanHeader !== "application/octet-stream") return cleanHeader
  const apiMime = extractProjectAssetMime(url)
  if (apiMime && apiMime !== "application/octet-stream") return apiMime
  const path = url.split(/[?#]/)[0]?.toLowerCase() ?? ""
  if (path.endsWith(".glb") || path.endsWith(".obj3")) return "model/gltf-binary"
  if (path.endsWith(".gltf")) return "model/gltf+json"
  if (path.endsWith(".fbx")) return "model/fbx"
  if (path.endsWith(".obj")) return "model/obj"
  if (path.endsWith(".stl")) return "model/stl"
  if (path.endsWith(".ply")) return "model/ply"
  if (path.endsWith(".splat")) return "model/splat"
  if (path.endsWith(".hdr")) return "image/vnd.radiance"
  if (path.endsWith(".exr")) return "image/x-exr"
  if (path.endsWith(".ktx2")) return "image/ktx2"
  if (path.endsWith(".dds")) return "image/vnd-ms.dds"
  if (path.endsWith(".3dl")) return "text/plain"
  if (path.endsWith(".cube")) return "text/plain"
  if (path.endsWith(".geojson")) return "application/geo+json"
  if (path.endsWith(".json")) return "application/json"
  if (path.endsWith(".shp")) return "application/x-esri-shape"
  if (path.endsWith(".mvt") || path.endsWith(".pbf")) return "application/vnd.mapbox-vector-tile"
  if (path.endsWith(".gml")) return "application/gml+xml"
  if (path.endsWith(".xml")) return "application/xml"
  if (path.endsWith(".b3dm")) return "application/x-3dtiles-b3dm"
  if (path.endsWith(".pnts")) return "application/x-3dtiles-pnts"
  if (path.endsWith(".i3dm")) return "application/x-3dtiles-i3dm"
  if (path.endsWith(".cmpt")) return "application/x-3dtiles-cmpt"
  return "application/octet-stream"
}

export function normalizeObj3Header(bytes: Uint8Array): { bytes: Uint8Array; normalized: boolean } {
  if (
    bytes.length >= 20 &&
    bytes[0] === 0x6f &&
    bytes[1] === 0x62 &&
    bytes[2] === 0x6a &&
    bytes[3] === 0x33 &&
    bytes[4] === 0x02 &&
    bytes[5] === 0x00 &&
    bytes[6] === 0x00 &&
    bytes[7] === 0x00
  ) {
    bytes[0] = 0x67 // 'g'
    bytes[1] = 0x6c // 'l'
    bytes[2] = 0x54 // 'T'
    bytes[3] = 0x46 // 'F'
    return { bytes, normalized: true }
  }
  return { bytes, normalized: false }
}

const MAX_TILESET_PREFETCH_DEPTH = 8
const MAX_TILESET_PREFETCH_COUNT = 256

export function resolveTileRelativeUri(baseUrl: string, childUri: string): string {
  const child = childUri.trim()
  if (
    !child ||
    child.startsWith("/") ||
    child.startsWith("http://") ||
    child.startsWith("https://") ||
    child.startsWith("mem://") ||
    child.startsWith("data:")
  ) {
    return child
  }
  const cleanBase = baseUrl.split(/[?#]/)[0]?.trim() ?? baseUrl.trim()
  const slashIdx = cleanBase.lastIndexOf("/")
  const dir = slashIdx >= 0 ? cleanBase.slice(0, slashIdx) : ""
  const cleanChild = child.replace(/^\.\//, "")
  return dir ? `${dir}/${cleanChild}` : cleanChild
}

export function collectTilesetChildUris(
  tilesetJson: unknown,
  baseUrl: string,
  depth = 0,
  visited = new Set<string>(),
  out: Array<{ uri: string; depth: number }> = [],
): Array<{ uri: string; depth: number }> {
  if (!tilesetJson || typeof tilesetJson !== "object" || depth > MAX_TILESET_PREFETCH_DEPTH) {
    return out
  }
  const rec = tilesetJson as Record<string, unknown>
  const rootNode = rec.root && typeof rec.root === "object" ? rec.root : rec

  const visitTile = (tileObj: unknown, curDepth: number) => {
    if (!tileObj || typeof tileObj !== "object" || curDepth > MAX_TILESET_PREFETCH_DEPTH) return
    if (out.length >= MAX_TILESET_PREFETCH_COUNT) return
    const t = tileObj as Record<string, unknown>

    const pushContentUri = (rawContent: unknown) => {
      if (!rawContent || typeof rawContent !== "object") return
      const c = rawContent as Record<string, unknown>
      const rawUri = typeof c.uri === "string" ? c.uri : typeof c.url === "string" ? c.url : ""
      if (!rawUri) return
      const resolved = resolveTileRelativeUri(baseUrl, rawUri)
      if (!resolved || visited.has(resolved) || out.length >= MAX_TILESET_PREFETCH_COUNT) return
      visited.add(resolved)
      out.push({ uri: resolved, depth: curDepth })
    }

    pushContentUri(t.content)
    if (Array.isArray(t.contents)) {
      for (const c of t.contents) pushContentUri(c)
    }
    if (Array.isArray(t.children)) {
      for (const child of t.children) {
        visitTile(child, curDepth + 1)
      }
    }
  }

  visitTile(rootNode, depth)
  return out
}

function looksLikeTilesetJsonUrlOrMime(url: string, mime: string): boolean {
  const path = url.split(/[?#]/)[0]?.toLowerCase() ?? ""
  return mime === "application/json" || path.endsWith(".json")
}

function isBinaryTextureImageUrl(key: string, url: string): boolean {
  for (const raw of [key, url]) {
    const clean = raw.split(/[?#]/)[0]?.toLowerCase() ?? ""
    if (
      clean.endsWith(".ktx2") ||
      clean.endsWith(".png") ||
      clean.endsWith(".jpg") ||
      clean.endsWith(".jpeg") ||
      clean.endsWith(".webp") ||
      /\/image\/(?:ktx2|png|jpe?g|webp)$/.test(clean)
    ) {
      return true
    }
  }
  return false
}

const STREAM_BINARY_CHUNK_MAX_BYTES = 512 * 1024
const MAX_STREAM_BINARY_ASSET_BYTES = 128 * 1024 * 1024
const MAX_CONCURRENT_BINARY_UPLOADS = 4

type BinaryAssetProgressHooks = {
  onFetchStart?: (key: string) => void
  onFetchBytes?: (key: string, loaded: number, total: number) => void
  onRegistered?: (key: string, finalBytes?: number) => void
  onFetchFailed?: (key: string) => void
}

function formatAssetSizeLimitError(bytes: number, maxBytes: number): Error {
  const actualMiB = (bytes / (1024 * 1024)).toFixed(1)
  const maxMiB = Math.round(maxBytes / (1024 * 1024))
  return new Error(`二进制资源大小（${actualMiB} MiB）超过 ${maxMiB} MiB 上限`)
}

/**
 * Reads a `Response` body with a hard byte limit even when `Content-Length` is missing,
 * chunked, or compressed smaller than the decoded payload.
 */
export async function readResponseBytesBounded(
  resp: Response,
  maxBytes: number,
  onBytes?: (loaded: number, total: number) => void,
  shouldAbort?: () => boolean,
): Promise<Uint8Array | null> {
  const contentLengthHeader = resp.headers.get("content-length")
  const parsedLength =
    contentLengthHeader !== null ? Number.parseInt(contentLengthHeader, 10) : 0
  const byteTotal = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : 0
  if (byteTotal > maxBytes) {
    await resp.body?.cancel().catch(() => undefined)
    throw formatAssetSizeLimitError(byteTotal, maxBytes)
  }

  if (resp.body && typeof resp.body.getReader === "function") {
    const reader = resp.body.getReader()
    const chunks: Uint8Array[] = []
    let loadedBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        if (shouldAbort?.()) {
          await reader.cancel().catch(() => undefined)
          return null
        }
        loadedBytes += value.byteLength
        if (loadedBytes > maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw formatAssetSizeLimitError(loadedBytes, maxBytes)
        }
        chunks.push(value)
        onBytes?.(loadedBytes, byteTotal)
      }
    } catch (err) {
      await reader.cancel().catch(() => undefined)
      throw err
    }
    const merged = new Uint8Array(loadedBytes)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return merged
  }

  const rawBytes = new Uint8Array(await resp.arrayBuffer())
  if (rawBytes.byteLength > maxBytes) {
    throw formatAssetSizeLimitError(rawBytes.byteLength, maxBytes)
  }
  onBytes?.(rawBytes.byteLength, rawBytes.byteLength)
  return rawBytes
}

/**
 * Runs a dynamic work queue with at most `maxConcurrent` active workers globally.
 * Tasks may return follow-up work items that are enqueued onto the SAME shared pool,
 * avoiding nested worker multiplication (`maxConcurrent^depth`) and parent-waits-on-child deadlocks.
 */
export async function runBoundedAssetQueue<T>(
  initial: readonly T[],
  maxConcurrent: number,
  worker: (item: T) => Promise<readonly T[] | void>,
  onError?: (item: T, err: unknown) => void,
): Promise<void> {
  if (initial.length === 0) return
  const queue: T[] = [...initial]
  let head = 0
  const concurrency = Math.max(1, Math.min(maxConcurrent, initial.length))
  let active = 0
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })

  const pump = () => {
    while (active < maxConcurrent && head < queue.length) {
      const item = queue[head++]!
      active += 1
      void (async () => {
        try {
          const next = await worker(item)
          if (next && next.length > 0) {
            queue.push(...next)
          }
        } catch (err: unknown) {
          onError?.(item, err)
        } finally {
          active -= 1
          if (head < queue.length) {
            pump()
          } else if (active === 0) {
            resolveDone()
          }
        }
      })()
    }
    if (active === 0 && head >= queue.length) {
      resolveDone()
    }
  }

  // Keep initial fan-out bounded by `concurrency` (same as `maxConcurrent`).
  if (concurrency > 0) {
    pump()
  }
  return done
}

function syncBinaryAssets(
  binaryAssetUrls: ReadonlyMap<string, string> | undefined,
  uploaded: Set<string>,
  current: () => RawTwinCanvas | undefined,
  onError?: (url: string, message: string) => void,
  onSuccess?: () => void,
  progressHooks?: BinaryAssetProgressHooks,
) {
  if (!binaryAssetUrls || binaryAssetUrls.size === 0) return
  const surface = current()
  if (!surface) return
  const supportsStreaming = Boolean(
    surface.begin_binary_asset_upload &&
      surface.append_binary_asset_chunk &&
      surface.commit_binary_asset_upload,
  )
  if (!surface.register_binary_asset && !supportsStreaming) return

  type AssetTask = { key: string; url: string; depth: number }
  const visitedTiles = new Set<string>()

  const fetchAndRegister = async (
    key: string,
    url: string,
    depth: number,
  ): Promise<AssetTask[]> => {
    let resp: Response
    try {
      resp = await fetch(url)
    } catch (directErr) {
      if (/^https?:\/\//i.test(url)) {
        const proxyUrl = `/api/asset-proxy?url=${encodeURIComponent(url)}`
        resp = await fetch(proxyUrl).catch(() => {
          throw directErr
        })
      } else {
        throw directErr
      }
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const contentType = resp.headers.get("content-type")?.toLowerCase() ?? ""
    const cleanUrl = url.split(/[?#]/)[0]?.toLowerCase() ?? ""
    if (
      (cleanUrl.endsWith(".glb") ||
        cleanUrl.endsWith(".gltf") ||
        cleanUrl.endsWith(".obj3") ||
        cleanUrl.endsWith(".fbx")) &&
      contentType.includes("text/html")
    ) {
      throw new Error(`期望模型二进制资源，实际返回 ${contentType}`)
    }

    const initialMime = inferBinaryAssetMime(url, contentType)
    const contentLengthHeader = resp.headers.get("content-length")
    const parsedLength =
      contentLengthHeader !== null ? Number.parseInt(contentLengthHeader, 10) : 0
    const byteTotal = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : 0
    if (byteTotal > MAX_STREAM_BINARY_ASSET_BYTES) {
      await resp.body?.cancel().catch(() => undefined)
      throw formatAssetSizeLimitError(byteTotal, MAX_STREAM_BINARY_ASSET_BYTES)
    }
    const needsTilesetParse =
      depth <= MAX_TILESET_PREFETCH_DEPTH &&
      looksLikeTilesetJsonUrlOrMime(url, initialMime)

    if (
      supportsStreaming &&
      !needsTilesetParse &&
      resp.body &&
      typeof resp.body.getReader === "function"
    ) {
      const expectedBytes = byteTotal > 0 ? byteTotal : 0
      if (current() !== surface) {
        uploaded.delete(key)
        await resp.body.cancel().catch(() => undefined)
        return []
      }
      let uploadId: number
      try {
        uploadId = surface.begin_binary_asset_upload!(key, initialMime, expectedBytes)
      } catch (err) {
        await resp.body.cancel().catch(() => undefined)
        throw err
      }
      const reader = resp.body.getReader()
      let loadedBytes = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue
          if (current() !== surface) {
            // Do not call abort_binary_asset_upload on a disposed/freed TwinCanvas pointer;
            // Drop for TwinCanvas already clears pending_uploads in Rust.
            uploaded.delete(key)
            await reader.cancel().catch(() => undefined)
            return []
          }
          loadedBytes += value.byteLength
          if (loadedBytes > MAX_STREAM_BINARY_ASSET_BYTES) {
            throw formatAssetSizeLimitError(loadedBytes, MAX_STREAM_BINARY_ASSET_BYTES)
          }
          if (value.byteLength <= STREAM_BINARY_CHUNK_MAX_BYTES) {
            surface.append_binary_asset_chunk!(uploadId, value)
          } else {
            for (
              let offset = 0;
              offset < value.byteLength;
              offset += STREAM_BINARY_CHUNK_MAX_BYTES
            ) {
              const end = Math.min(offset + STREAM_BINARY_CHUNK_MAX_BYTES, value.byteLength)
              surface.append_binary_asset_chunk!(uploadId, value.subarray(offset, end))
            }
          }
          if (depth === 0) {
            progressHooks?.onFetchBytes?.(key, loadedBytes, byteTotal)
          }
        }
        if (current() !== surface) {
          uploaded.delete(key)
          return []
        }
        surface.commit_binary_asset_upload!(uploadId, initialMime)
        if (depth === 0) {
          progressHooks?.onRegistered?.(key, loadedBytes)
        }
        onSuccess?.()
        return []
      } catch (err) {
        if (current() === surface) {
          try {
            surface.abort_binary_asset_upload?.(uploadId)
          } catch {
            // Ignore abort failures if surface was concurrently freed.
          }
        }
        await reader.cancel().catch(() => undefined)
        if (current() !== surface) {
          uploaded.delete(key)
          return []
        }
        throw err
      }
    }

    const rawBytes = await readResponseBytesBounded(
      resp,
      MAX_STREAM_BINARY_ASSET_BYTES,
      depth === 0
        ? (loaded, total) => progressHooks?.onFetchBytes?.(key, loaded, total)
        : undefined,
      () => current() !== surface,
    )
    if (!rawBytes) {
      uploaded.delete(key)
      return []
    }
    const { bytes, normalized } = normalizeObj3Header(rawBytes)
    const mime = normalized
      ? "model/gltf-binary"
      : initialMime
    if (current() !== surface) {
      uploaded.delete(key)
      return []
    }
    surface.register_binary_asset?.(key, mime, bytes)
    if (depth === 0) {
      progressHooks?.onRegistered?.(key, bytes.byteLength)
    }
    onSuccess?.()

    if (
      depth <= MAX_TILESET_PREFETCH_DEPTH &&
      looksLikeTilesetJsonUrlOrMime(url, mime)
    ) {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
        if (
          parsed &&
          typeof parsed === "object" &&
          ("root" in (parsed as Record<string, unknown>) ||
            "asset" in (parsed as Record<string, unknown>))
        ) {
          visitedTiles.add(url)
          const children = collectTilesetChildUris(parsed, url, depth + 1, visitedTiles)
          const followUps: AssetTask[] = []
          for (const child of children) {
            if (uploaded.has(child.uri) || current() !== surface) continue
            uploaded.add(child.uri)
            followUps.push({ key: child.uri, url: child.uri, depth: child.depth })
          }
          return followUps
        }
      } catch {
        // Non-tileset JSON (e.g., GeoJSON) skips recursive tileset child fetching.
      }
    }
    return []
  }

  const pendingEntries: AssetTask[] = []
  for (const [key, url] of binaryAssetUrls) {
    if (!key || !url || uploaded.has(key)) continue
    uploaded.add(key)
    progressHooks?.onFetchStart?.(key)
    pendingEntries.push({ key, url, depth: 0 })
  }
  if (pendingEntries.length === 0) return

  void runBoundedAssetQueue(
    pendingEntries,
    MAX_CONCURRENT_BINARY_UPLOADS,
    async (task) => {
      if (current() !== surface) {
        uploaded.delete(task.key)
        return []
      }
      return fetchAndRegister(task.key, task.url, task.depth)
    },
    (task, err) => {
      uploaded.delete(task.key)
      if (task.depth === 0) {
        progressHooks?.onFetchFailed?.(task.key)
        const msg = err instanceof Error ? err.message : "资源加载失败"
        onError?.(task.url, `资源加载失败（已回退默认渲染）：${task.url} (${msg})`)
      }
    },
  )
}

export type Twin3dNodeLivePatch = {
  nodeId: string
  position?: readonly [number, number, number]
  rotationDeg?: readonly [number, number, number]
  scale?: readonly [number, number, number]
  visible?: boolean
  opacity?: number
}

export type Twin3dLivePatchBatch = {
  slotId: string
  patches: Twin3dNodeLivePatch[]
}

const NODE_PATCH_POSITION = 1 << 0
const NODE_PATCH_ROTATION_DEG = 1 << 1
const NODE_PATCH_SCALE = 1 << 2
const NODE_PATCH_VISIBLE = 1 << 3
const NODE_PATCH_OPACITY = 1 << 4
const NODE_PATCH_VISIBLE_VALUE = 1 << 5

const LIVE_PATCH_SKIP_SCENE_KEYS = new Set(["nodes", "cuboids"])
const LIVE_PATCH_SMALL_OBJ_SCENE_KEYS = new Set(["camera", "cameras", "sceneSettings"])
const LIVE_PATCH_SKIP_NODE_KEYS = new Set([
  "position",
  "rotationDeg",
  "scale",
  "visible",
  "opacity",
])

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) return false
  const proto = Object.getPrototypeOf(val)
  return proto === Object.prototype || proto === null
}

function isSmallValueEqual(a: unknown, b: unknown, maxDepth: number): boolean {
  if (Object.is(a, b)) return true
  if (maxDepth < 0 || a === null || b === null) return false
  if (typeof a !== "object" || typeof b !== "object") return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length > 64) {
      return false
    }
    for (let i = 0; i < a.length; i++) {
      if (!isSmallValueEqual(a[i], b[i], maxDepth - 1)) return false
    }
    return true
  }
  if (!isPlainRecord(a) || !isPlainRecord(b)) return false
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length > 64 || keysB.length > 64) return false
  for (const k of keysA) {
    if (!isSmallValueEqual(a[k], b[k], maxDepth - 1)) return false
  }
  for (const k of keysB) {
    if (!(k in a) && b[k] !== undefined) return false
  }
  return true
}

function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true
  const arrA = a ?? []
  const arrB = b ?? []
  if (arrA.length !== arrB.length) return false
  for (let i = 0; i < arrA.length; i++) {
    if (arrA[i] !== arrB[i]) return false
  }
  return true
}

function sameLinkedByLayer(
  a: ReadonlyMap<string, unknown> | undefined,
  b: ReadonlyMap<string, unknown> | undefined,
): boolean {
  if (a === b) return true
  const sizeA = a?.size ?? 0
  const sizeB = b?.size ?? 0
  if (sizeA === 0 && sizeB === 0) return true
  if (!a || !b || sizeA !== sizeB) return false
  for (const [key, valA] of a) {
    if (!b.has(key)) return false
    const valB = b.get(key)
    if (!Object.is(valA, valB) && !isSmallValueEqual(valA, valB, 3)) return false
  }
  return true
}

function boardHasChartOrKitLayer(board: TwinBoardInput | null | undefined): boolean {
  if (!board?.scene?.cuboids?.length) return false
  for (const layer of board.scene.cuboids) {
    const ed = layer as EditableLayer
    if (ed.chart || ed.kit) return true
  }
  return false
}

function docHasChartOrKitLayer(doc: TwinDocumentInput): boolean {
  return (
    boardHasChartOrKitLayer(doc.activeBoard) ||
    boardHasChartOrKitLayer(doc.foreboard) ||
    boardHasChartOrKitLayer(doc.backboard)
  )
}

function sameOverlayLayerShallow(a: Cuboid, b: Cuboid): boolean {
  if (a === b) return true
  const recA = a as unknown as Record<string, unknown>
  const recB = b as unknown as Record<string, unknown>
  for (const k of Object.keys(recA)) {
    const va = recA[k]
    const vb = recB[k]
    if (Object.is(va, vb)) continue
    if (!isSmallValueEqual(va, vb, 3)) return false
  }
  for (const k of Object.keys(recB)) {
    if (!(k in recA) && recB[k] !== undefined) return false
  }
  return true
}

function sameOverlayBoardForLivePatch(
  a: TwinBoardInput | null | undefined,
  b: TwinBoardInput | null | undefined,
): boolean {
  if ((a ?? null) === (b ?? null)) return true
  if (!a || !b) return false
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    !isSmallValueEqual(a.settings, b.settings, 4)
  ) {
    return false
  }
  if (a.scene === b.scene) return true
  if (!sceneHeaderMatchesForLivePatch(a.scene, b.scene)) return false
  if (a.scene.nodes !== b.scene.nodes) return false
  const cubA = a.scene.cuboids ?? []
  const cubB = b.scene.cuboids ?? []
  if (cubA === cubB) return true
  if (cubA.length !== cubB.length) return false
  for (let i = 0; i < cubA.length; i++) {
    if (!sameOverlayLayerShallow(cubA[i]!, cubB[i]!)) return false
  }
  return true
}

function normalizeFiniteVec3(
  raw: unknown,
  fallback: readonly [number, number, number],
): readonly [number, number, number] | null {
  if (raw === undefined) return fallback
  if (!Array.isArray(raw) || raw.length !== 3) return null
  const x = raw[0]
  const y = raw[1]
  const z = raw[2]
  if (
    typeof x !== "number" ||
    !Number.isFinite(x) ||
    typeof y !== "number" ||
    !Number.isFinite(y) ||
    typeof z !== "number" ||
    !Number.isFinite(z)
  ) {
    return null
  }
  return [x, y, z]
}

function vec3Equal(a: readonly [number, number, number], b: readonly [number, number, number]): boolean {
  return Object.is(a[0], b[0]) && Object.is(a[1], b[1]) && Object.is(a[2], b[2])
}

function sceneHeaderMatchesForLivePatch(
  prevScene: Scene | EditableScene,
  nextScene: Scene | EditableScene,
): boolean {
  const prevRec = prevScene as Record<string, unknown>
  const nextRec = nextScene as Record<string, unknown>
  for (const k of Object.keys(prevRec)) {
    if (LIVE_PATCH_SKIP_SCENE_KEYS.has(k)) continue
    const a = prevRec[k]
    const b = nextRec[k]
    if (Object.is(a, b)) continue
    if (!LIVE_PATCH_SMALL_OBJ_SCENE_KEYS.has(k) || !isSmallValueEqual(a, b, 5)) {
      return false
    }
  }
  for (const k of Object.keys(nextRec)) {
    if (LIVE_PATCH_SKIP_SCENE_KEYS.has(k) || k in prevRec) continue
    if (nextRec[k] !== undefined) return false
  }
  return true
}

function twinSceneHeaderMatchesForLivePatch(
  prevTwin: Record<string, unknown>,
  nextTwin: Record<string, unknown>,
): boolean {
  for (const k of Object.keys(prevTwin)) {
    if (k === "nodes") continue
    const a = prevTwin[k]
    const b = nextTwin[k]
    if (Object.is(a, b)) continue
    if (!LIVE_PATCH_SMALL_OBJ_SCENE_KEYS.has(k) || !isSmallValueEqual(a, b, 5)) {
      return false
    }
  }
  for (const k of Object.keys(nextTwin)) {
    if (k === "nodes" || k in prevTwin) continue
    if (nextTwin[k] !== undefined) return false
  }
  return true
}

function extractTwinNodeListPatches(
  prevNodes: readonly TwinSceneNode[] | undefined,
  nextNodes: readonly TwinSceneNode[] | undefined,
): Twin3dNodeLivePatch[] | null {
  if (prevNodes === nextNodes) return []
  if (!Array.isArray(prevNodes) || !Array.isArray(nextNodes) || prevNodes.length !== nextNodes.length) {
    return null
  }
  const patches: Twin3dNodeLivePatch[] = []
  for (let i = 0; i < prevNodes.length; i++) {
    const a = prevNodes[i]
    const b = nextNodes[i]
    if (a === b) continue
    if (!isPlainRecord(a) || !isPlainRecord(b)) return null
    const recA = a as Record<string, unknown>
    const recB = b as Record<string, unknown>
    const idA = (typeof recA.id === "string" ? recA.id : "").trim() || `node-${i + 1}`
    const idB = (typeof recB.id === "string" ? recB.id : "").trim() || `node-${i + 1}`
    if (idA !== idB || isInternalTwinMetaNodeId(idB)) return null
    for (const k of Object.keys(recA)) {
      if (LIVE_PATCH_SKIP_NODE_KEYS.has(k)) continue
      const va = recA[k]
      const vb = recB[k]
      if (Object.is(va, vb)) continue
      if (
        k === "children" &&
        sameStringArray(va as readonly string[] | undefined, vb as readonly string[] | undefined)
      ) {
        continue
      }
      return null
    }
    for (const k of Object.keys(recB)) {
      if (LIVE_PATCH_SKIP_NODE_KEYS.has(k) || k in recA) continue
      if (recB[k] !== undefined) return null
    }

    const posA = normalizeFiniteVec3(a.position, [0, 0, 0])
    const posB = normalizeFiniteVec3(b.position, [0, 0, 0])
    const rotA = normalizeFiniteVec3(a.rotationDeg, [0, 0, 0])
    const rotB = normalizeFiniteVec3(b.rotationDeg, [0, 0, 0])
    const sclA = normalizeFiniteVec3(a.scale, [1, 1, 1])
    const sclB = normalizeFiniteVec3(b.scale, [1, 1, 1])
    if (!posA || !posB || !rotA || !rotB || !sclA || !sclB) return null

    const rawOpA = a.opacity === undefined ? 1.0 : a.opacity
    const rawOpB = b.opacity === undefined ? 1.0 : b.opacity
    if (
      typeof rawOpA !== "number" ||
      !Number.isFinite(rawOpA) ||
      typeof rawOpB !== "number" ||
      !Number.isFinite(rawOpB)
    ) {
      return null
    }
    const opA = Math.min(1, Math.max(0, rawOpA))
    const opB = Math.min(1, Math.max(0, rawOpB))
    const visA = a.visible !== false
    const visB = b.visible !== false

    const posChanged = !vec3Equal(posA, posB)
    if (posChanged && (b.kind === "videoFusion" || b.kind === "spotLight")) {
      return null
    }
    const rotChanged = !vec3Equal(rotA, rotB)
    const sclChanged = !vec3Equal(sclA, sclB)
    const visChanged = visA !== visB
    const opChanged = opA !== opB

    if (posChanged || rotChanged || sclChanged || visChanged || opChanged) {
      // `gisImagery`, `gisTerrain`, and `GIS层` folders bake scale/imagePosition into geometry,
      // reconcile draping visibility through `PendingImageryTile`/`PendingGisTerrain`/`GisLayerConfig`,
      // and may require GPU->CPU readback promotion when `opacity < 1`. Force full sync.
      const isGisFolder =
        b.kind === "transformGroup" &&
        (idB === "group-gis" ||
          (isPlainRecord(b.props) &&
            (b.props.folderRole === "gis" || b.props.kitPieceType === "gis-layer")))
      if (b.kind === "gisImagery" || b.kind === "gisTerrain" || isGisFolder) {
        return null
      }
      const patch: Twin3dNodeLivePatch = { nodeId: idB }
      if (posChanged) patch.position = posB
      if (rotChanged) patch.rotationDeg = rotB
      if (sclChanged) patch.scale = sclB
      if (visChanged) patch.visible = visB
      if (opChanged) patch.opacity = opB
      patches.push(patch)
    }
  }
  return patches
}

/**
 * Extracts per-slot `Twin3dNodeLivePatch` batches when two `TwinDocumentInput` snapshots differ
 * strictly in node `position`, `rotationDeg`, `scale`, `visible`, or `opacity`.
 * Returns `[]` if nothing changed, or `null` when a full `update_document` snapshot is required.
 */
export function extractTwin3dLivePatches(
  prev: TwinDocumentInput,
  next: TwinDocumentInput,
): Twin3dLivePatchBatch[] | null {
  if (prev === next) return []
  const needsConditionContext = docHasChartOrKitLayer(prev) || docHasChartOrKitLayer(next)
  if (
    prev.mode !== next.mode ||
    prev.activeRole !== next.activeRole ||
    prev.showGrid !== next.showGrid ||
    prev.showRulers !== next.showRulers ||
    prev.theme !== next.theme ||
    !sameLinkedByLayer(prev.linkedByLayer, next.linkedByLayer) ||
    !sameOverlayBoardForLivePatch(prev.foreboard, next.foreboard) ||
    !sameOverlayBoardForLivePatch(prev.backboard, next.backboard) ||
    !sameStringArray(prev.selectedIds, next.selectedIds) ||
    !isSmallValueEqual(prev.zoom, next.zoom, 4) ||
    !isSmallValueEqual(prev.panOffset, next.panOffset, 2) ||
    (needsConditionContext && !isSmallValueEqual(prev.conditionContext, next.conditionContext, 4)) ||
    prev.activeBoard.id !== next.activeBoard.id ||
    prev.activeBoard.name !== next.activeBoard.name ||
    !isSmallValueEqual(prev.activeBoard.settings, next.activeBoard.settings, 4)
  ) {
    return null
  }

  const prevScene = prev.activeBoard.scene
  const nextScene = next.activeBoard.scene
  if (prevScene === nextScene) return []
  if (!sceneHeaderMatchesForLivePatch(prevScene, nextScene)) return null

  const batches: Twin3dLivePatchBatch[] = []
  if (prevScene.nodes !== nextScene.nodes) {
    if (
      prevScene.view !== "scene" ||
      nextScene.view !== "scene" ||
      !hasTwinV2Fields(prevScene) ||
      !hasTwinV2Fields(nextScene)
    ) {
      return null
    }
    const patches = extractTwinNodeListPatches(prevScene.nodes, nextScene.nodes)
    if (patches === null) return null
    if (patches.length > 0) {
      batches.push({ slotId: "", patches })
    }
  }

  if (prevScene.cuboids !== nextScene.cuboids) {
    const prevCuboids = prevScene.cuboids
    const nextCuboids = nextScene.cuboids
    if (
      !Array.isArray(prevCuboids) ||
      !Array.isArray(nextCuboids) ||
      prevCuboids.length !== nextCuboids.length
    ) {
      return null
    }
    for (let i = 0; i < prevCuboids.length; i++) {
      const layerA = prevCuboids[i] as EditableLayer
      const layerB = nextCuboids[i] as EditableLayer
      if (layerA === layerB) continue
      const slotId = typeof layerB.id === "string" ? layerB.id.trim() : ""
      if (!slotId || layerA.id !== layerB.id || Boolean(layerB.hidden)) return null

      const recA = layerA as unknown as Record<string, unknown>
      const recB = layerB as unknown as Record<string, unknown>
      for (const k of Object.keys(recA)) {
        if (k === "twinScene") continue
        const va = recA[k]
        const vb = recB[k]
        if (!Object.is(va, vb) && !isSmallValueEqual(va, vb, 4)) return null
      }
      for (const k of Object.keys(recB)) {
        if (k !== "twinScene" && !(k in recA) && recB[k] !== undefined) return null
      }

      const twinA = layerA.twinScene
      const twinB = layerB.twinScene
      if (!isPlainRecord(twinA) || !isPlainRecord(twinB)) return null
      if (!hasTwinV2Fields(twinA) || !hasTwinV2Fields(twinB)) return null
      if (!twinSceneHeaderMatchesForLivePatch(twinA, twinB)) return null

      const patches = extractTwinNodeListPatches(twinA.nodes, twinB.nodes)
      if (patches === null) return null
      if (patches.length > 0) {
        batches.push({ slotId, patches })
      }
    }
  }

  return batches
}

export class TwinCanvasHost {
  private canvas: HTMLCanvasElement
  private readonly initialCanvasId: string
  private readonly onEvent: (event: TwinCanvasEvent) => void
  private readonly onStatus?: (status: TwinHostStatus) => void
  private readonly onNavigateBoard?: (id: string) => void
  onCanvasReplaced?: (nextCanvas: HTMLCanvasElement, prevCanvas: HTMLCanvasElement) => void
  private readonly layerInteractions = new LayerInteractions()
  private interactionEpoch = 0
  private readonly activeInteractionDelayTimers = new Set<ReturnType<typeof setTimeout>>()
  private readonly activeCameraDelayTimers = new Set<ReturnType<typeof setTimeout>>()
  private instance?: RawTwinCanvas
  private disposed = false
  private pendingCreate?: {
    backend: TwinGraphicsBackend
    canvas: HTMLCanvasElement
    ctor?: TwinWebModule["TwinCanvas"]
    cancelWait?: () => void
  }
  private pendingInput?: TwinDocumentInput
  private pendingWire?: CanvasWire
  private lastAppliedInput?: TwinDocumentInput
  private projectParamsRef: Record<string, string> = {}
  private uploadedImages = new Set<string>()
  private cesiumIonEndpointCache = new Map<string, Promise<{ url: string; accessToken?: string }>>()
  private uploadedCpuImages = new Set<string>()
  private uploadedImageModes = new Map<string, StaticImageUploadMode>()
  private uploadedCpuIntents = new Map<string, number>()
  private lastDocumentHints?: DocumentImageUploadHints
  private pendingSymbolDict?: Uint8Array
  private uploadedBinaryAssets = new Set<string>()
  private uploadedBinaryAssetIntents = new Map<string, number>()
  private gisCameraStreamTimer?: ReturnType<typeof setTimeout>
  private lastGisCameraStreamMs = 0
  private readonly videoTextures = new CanvasVideoTextures()
  private videoAssetWarning?: string
  private binaryAssetWarning?: string
  private latestViewport?: ViewportMetrics
  private backend?: TwinGraphicsBackend
  private capabilities?: RuntimeCapabilityReport
  private gizmoMode: GizmoMode = "translate"
  private gizmoSpace: GizmoSpace = "global"
  private gizmoSnap = false
  private guides2dState: { visible: boolean; vertical: number[]; horizontal: number[] } = {
    visible: true,
    vertical: [],
    horizontal: [],
  }
  private guides2dSyncedFor?: RawTwinCanvas
  private readonly controlSnapshots = new Map<string, Uint8Array>()
  private readonly controlOverlay: UnifiedControlOverlay
  private mediaRuntimeHostCache?: { instance: RawTwinCanvas; host: MediaRuntimeHost }
  private readonly mediaRuntime = new MediaRuntimeManager(
    () => {
      const instance = this.instance
      if (!instance) {
        this.mediaRuntimeHostCache = undefined
        return undefined
      }
      if (this.mediaRuntimeHostCache?.instance === instance) {
        return this.mediaRuntimeHostCache.host
      }
      const host: MediaRuntimeHost = {
        registerImage: (key, rgba, width, height) => instance.register_image(key, rgba, width, height),
        registerExternalVideo: instance.register_external_video
          ? (key, video, premultipliedAlpha) =>
              instance.register_external_video!(key, video, premultipliedAlpha)
          : undefined,
        registerExternalCanvas: instance.register_external_canvas
          ? (key, canvas, premultipliedAlpha) =>
              instance.register_external_canvas!(key, canvas, premultipliedAlpha)
          : undefined,
        registerExternalBitmap: instance.register_external_bitmap
          ? (key, bitmap, premultipliedAlpha) =>
              instance.register_external_bitmap!(key, bitmap, premultipliedAlpha)
          : undefined,
        updateMediaRuntime: (id, snapshot) => instance.update_media_runtime?.(id, snapshot),
        onNaturalSize: (id, size) => this.handleMediaNaturalSize(id, size),
      }
      this.mediaRuntimeHostCache = { instance, host }
      return host
    },
    (layerId, trigger, detail) => this.onMediaEvent(layerId, trigger, detail),
  )
  private readonly map2dPump = new Map2dAssetPump(() => this.instance)
  private readonly runtimeMediaSizes = new Map<string, Vector>()

  /** 图片 frameFollowsImage / 监控 autoSize：自然尺寸回调（返回 true 表示已由外部编辑器接管）。 */
  onMediaAutoSize?: (id: string, size: [number, number]) => boolean | void

  private handleMediaNaturalSize(id: string, size: [number, number]) {
    if (this.disposed) return
    const handled = this.onMediaAutoSize?.(id, size)
    if (handled === true || !this.pendingInput || this.pendingInput.mode === "editor") return
    const boards = [
      this.pendingInput.foreboard,
      this.pendingInput.activeBoard,
      this.pendingInput.backboard,
    ]
    for (const board of boards) {
      const layer = board?.scene.cuboids?.find((item) => item.id === id)
      if (!layer?.media) continue
      const curSize = this.runtimeMediaSizes.get(id) ?? layer.size
      const targetPx = computeMediaAutoSizePx(
        layer.media,
        [curSize[0] * boardPixelsPerUnit, curSize[2] * boardPixelsPerUnit],
        size,
      )
      if (!targetPx) return
      const nextSize: Vector = [
        targetPx[0] / boardPixelsPerUnit,
        curSize[1],
        targetPx[1] / boardPixelsPerUnit,
      ]
      this.runtimeMediaSizes.set(id, nextSize)
      this.applyUpdate(this.layerInteractions.apply(this.pendingInput))
      return
    }
  }

  private applyRuntimeMediaSizes(input: TwinDocumentInput): TwinDocumentInput {
    if (input.mode === "editor" || this.runtimeMediaSizes.size === 0) return input
    const patchBoard = <T extends TwinBoardInput | null | undefined>(board: T): T => {
      if (!board?.scene.cuboids?.length) return board
      let changed = false
      const cuboids = board.scene.cuboids.map((layer) => {
        const override = layer.id ? this.runtimeMediaSizes.get(layer.id) : undefined
        if (!override) return layer
        changed = true
        return { ...layer, size: override }
      })
      return (changed ? { ...board, scene: { ...board.scene, cuboids } } : board) as T
    }
    const activeBoard = patchBoard(input.activeBoard)
    const foreboard = patchBoard(input.foreboard)
    const backboard = patchBoard(input.backboard)
    if (activeBoard === input.activeBoard && foreboard === input.foreboard && backboard === input.backboard) {
      return input
    }
    return { ...input, activeBoard, foreboard, backboard }
  }

  /** 运行时控件交互观察者（预览弹层展示交互提示用）。 */
  private widgetNotice?: (kind: string, value: string) => void
  private readonly eventListeners = new Set<(event: TwinCanvasEvent) => void>()
  private activeAssetBatchKeys: string[] = []
  private readonly assetFetchStates = new Map<string, TwinAssetFetchEntry>()
  private assetBatchEpoch = 0
  private assetBatchReadyEmittedEpoch = -1
  private latestAssetProgress?: TwinAssetProgress
  private suppressInitialAssetStatus = false
  private readonly assetReadyWaiters = new Set<{
    resolve: (ready: boolean) => void
    timer: ReturnType<typeof setTimeout>
  }>()

  /** Waits until the active binary asset batch finishes fetching and decoding, or times out. */
  waitForAssetsReady(timeoutMs = 15_000): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false)
    if (!this.latestAssetProgress || this.latestAssetProgress.allReady) {
      return Promise.resolve(true)
    }
    return new Promise<boolean>((resolve) => {
      const entry = {
        resolve: (ready: boolean) => {
          clearTimeout(entry.timer)
          this.assetReadyWaiters.delete(entry)
          resolve(ready)
        },
        timer: setTimeout(() => {
          this.assetReadyWaiters.delete(entry)
          resolve(false)
        }, Math.max(0, timeoutMs)),
      }
      this.assetReadyWaiters.add(entry)
    })
  }

  private resolveAllAssetReadyWaiters(ready: boolean) {
    if (this.assetReadyWaiters.size === 0) return
    const waiters = [...this.assetReadyWaiters]
    this.assetReadyWaiters.clear()
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.resolve(ready)
    }
  }

  private buildAssetProgressStatusFields() {
    return this.latestAssetProgress
      ? {
          assetProgress: this.latestAssetProgress,
          allAssetsReady: this.latestAssetProgress.allReady,
        }
      : {}
  }

  private syncAssetBatchKeys(binaryAssetUrls: ReadonlyMap<string, string> | undefined) {
    const nextKeys: string[] = []
    if (binaryAssetUrls) {
      for (const [key, url] of binaryAssetUrls) {
        if (key && url) nextKeys.push(key)
      }
    }
    const prevSet = new Set(this.activeAssetBatchKeys)
    const changed =
      nextKeys.length !== this.activeAssetBatchKeys.length ||
      nextKeys.some((k) => !prevSet.has(k))
    if (changed) {
      this.activeAssetBatchKeys = nextKeys
      this.assetBatchEpoch += 1
      this.latestAssetProgress = undefined
    }
    this.recomputeAssetProgress(changed)
  }

  private recomputeAssetProgress(forceEmit = false) {
    if (this.disposed) return
    const surface = this.instance
    const resolveRustDecodeState =
      surface && typeof surface.binary_asset_decode_state === "function"
        ? (key: string) => surface.binary_asset_decode_state!(key)
        : () => 2
    const prev = this.latestAssetProgress
    const next = computeBatchAssetProgress(
      this.activeAssetBatchKeys,
      this.assetFetchStates,
      resolveRustDecodeState,
      prev?.percent ?? 0,
    )
    const changed =
      !prev ||
      prev.total !== next.total ||
      prev.settled !== next.settled ||
      prev.failed !== next.failed ||
      prev.percent !== next.percent ||
      prev.allReady !== next.allReady ||
      (prev.bytesTotal > 0) !== (next.bytesTotal > 0) ||
      (prev.bytesLoaded > 0) !== (next.bytesLoaded > 0) ||
      (prev.bytesLoaded >= SMALL_BYTES_PROGRESS_THRESHOLD) !==
        (next.bytesLoaded >= SMALL_BYTES_PROGRESS_THRESHOLD) ||
      Math.floor(prev.bytesLoaded / BYTES_PROGRESS_STEP) !==
        Math.floor(next.bytesLoaded / BYTES_PROGRESS_STEP) ||
      Math.floor(prev.bytesTotal / BYTES_PROGRESS_STEP) !==
        Math.floor(next.bytesTotal / BYTES_PROGRESS_STEP)
    this.latestAssetProgress = next
    if (next.allReady) {
      this.resolveAllAssetReadyWaiters(true)
      if (
        next.total > 0 &&
        this.assetBatchReadyEmittedEpoch !== this.assetBatchEpoch &&
        typeof window !== "undefined" &&
        typeof window.dispatchEvent === "function"
      ) {
        this.assetBatchReadyEmittedEpoch = this.assetBatchEpoch
        window.dispatchEvent(
          new CustomEvent("dt:all-assets-ready", {
            detail: { epoch: this.assetBatchEpoch, progress: next },
          }),
        )
      }
    }
    if ((changed || forceEmit) && this.instance && !this.suppressInitialAssetStatus) {
      const assetWarning = this.binaryAssetWarning ?? this.videoAssetWarning
      this.onStatus?.({
        ready: Boolean(this.instance),
        backend: this.backend,
        canvas: this.canvas,
        capabilities: this.capabilities,
        ...(assetWarning ? { assetWarning } : {}),
        assetProgress: next,
        allAssetsReady: next.allReady,
      })
    }
  }

  /** 注册运行时控件交互观察者（传 undefined 注销）。 */
  setWidgetNotice(notice: ((kind: string, value: string) => void) | undefined) {
    this.widgetNotice = notice
  }

  /** 订阅画布事件（供预览弹窗监听控件/图层点击与外部点击）。 */
  addEventListener(listener: (event: TwinCanvasEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  private dispatchHostEvent(event: TwinCanvasEvent) {
    this.onEvent(event)
    for (const listener of this.eventListeners) {
      listener(event)
    }
  }

  /** 解码器状态事件 → 交互规则触发（山海鲸媒体专属事件，含 audioNodeReached 节点名匹配）。 */
  private onMediaEvent = (layerId: string, trigger: string, detail?: Record<string, unknown>) => {
    if (this.disposed) return
    this.runLayerInteraction(layerId, trigger, undefined, detail)
  }

  private readonly onPointerLockChange = () => {
    if (this.disposed) return
    const locked =
      typeof document !== "undefined" && document.pointerLockElement === this.canvas
    this.instance?.set_pointer_lock?.(locked)
  }

  constructor(
    canvas: HTMLCanvasElement,
    initialInput: TwinDocumentInput,
    onEvent: (event: TwinCanvasEvent) => void,
    onStatus?: (status: TwinHostStatus) => void,
    onNavigateBoard?: (id: string) => void,
    initialWire?: CanvasWire,
    initialCapabilities?: RuntimeCapabilityReport,
    onCanvasReplaced?: (nextCanvas: HTMLCanvasElement, prevCanvas: HTMLCanvasElement) => void,
  ) {
    this.canvas = canvas
    this.initialCanvasId = canvas.id || ""
    this.pendingInput = initialInput
    this.pendingWire = initialWire
    this.onEvent = onEvent
    this.onStatus = onStatus
    this.onNavigateBoard = onNavigateBoard
    this.onCanvasReplaced = onCanvasReplaced
    this.controlOverlay = new UnifiedControlOverlay(canvas, this)
    this.controlOverlay.update(initialInput)
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("pointerlockchange", this.onPointerLockChange)
    }
    void this.init(initialInput, initialWire, initialCapabilities)
  }

  private lastChartElementKeyByLayer = new Map<string, string>()
  private clickHandledInBatch = new Set<string>()
  private clickedChartMetasByLayer = new Map<
    string,
    Map<string, { seriesIndex: number; dataIndex: number; category: string }>
  >()
  private downPos?: [number, number]
  private lastClickPos?: [number, number]
  private pendingEmptyClickSeq = 0
  private pendingOutsideClickSeq = 0

  private hasOpenOutsideClosablePopup(): boolean {
    const input = this.pendingInput
    if (!input) return false
    for (const board of [input.foreboard, input.activeBoard, input.backboard]) {
      for (const layer of board?.scene.cuboids ?? []) {
        if (
          !layer.hidden &&
          layer.kit?.widgetType === "widget.group.popup" &&
          layer.kit.closeOnOutside !== false
        ) {
          return true
        }
      }
    }
    return false
  }

  private runChartElementHostActions(
    event: ChartElementEventPayload & { categories?: readonly string[] },
    cancelled: boolean,
  ) {
    const input = this.pendingInput
    if (!input || input.mode === "editor") return
    const findLayer = (doc: TwinDocumentInput, id: string) =>
      [doc.foreboard, doc.activeBoard, doc.backboard]
        .flatMap((b) => b?.scene.cuboids ?? [])
        .find((l) => l.id === id)
    const layer = findLayer(input, event.layerId)
    const alreadyRanClick = this.clickHandledInBatch.has(event.layerId)
    const matched = matchChartElementRules(layer?.interactions, event.categories ?? event.category, cancelled).filter(
      (rule) => !(alreadyRanClick && rule.trigger === "click" && rule.chartClickObject !== "element"),
    )
    void executeInteractionRulesWithOrder(matched, (rule) => {
      const targetId = !rule.target || rule.target === "__self__" ? event.layerId : rule.target
      const currentInput = this.pendingInput ?? input
      const targetLayer = findLayer(currentInput, targetId)
      const handledByLayerInteractions = new Set([
        VIEW_ACTION,
        "navigate-board",
        "show-layer",
        "hide-layer",
        "toggle-layer",
        "componentCustom",
      ])
      if (
        handledByLayerInteractions.has(rule.action) ||
        isMediaInteractionAction(rule.action) ||
        isTwin3dFxAction(rule.action) ||
        rule.action.endsWith("Media") ||
        (rule.action === "update-setting" && targetLayer?.category === "text")
      ) {
        // DEF-BOARD-46: forward real clicked element event (category/value/row) to LayerInteractions.
        this.runLayerInteraction(event.layerId, rule.trigger, rule, { event })
        return
      }
      executeChartInteractionAction(
        rule,
        event,
        {
          getProjectParams: () => this.projectParamsRef,
          navigateBoard: (boardId) => {
            if (this.onNavigateBoard) {
              this.onNavigateBoard(boardId)
            } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
              window.dispatchEvent(new CustomEvent("dt:navigate-board", { detail: { boardId } }))
            }
          },
          getLayer: (id) => {
            const doc = this.pendingInput ?? input
            return findLayer(doc, id) as EditableLayer | undefined
          },
          updateLayer: (id, patch) => {
            const doc = this.pendingInput
            if (!doc || this.disposed) return
            const patchBoard = (board: TwinBoardInput): TwinBoardInput => {
              let changed = false
              const cuboids = (board.scene.cuboids ?? []).map((cuboid) => {
                if (cuboid.id !== id) return cuboid
                changed = true
                return { ...cuboid, ...patch } as typeof cuboid
              })
              return changed ? { ...board, scene: { ...board.scene, cuboids } } : board
            }
            const activeBoard = patchBoard(doc.activeBoard)
            const foreboard = doc.foreboard ? patchBoard(doc.foreboard) : doc.foreboard
            const backboard = doc.backboard ? patchBoard(doc.backboard) : doc.backboard
            if (activeBoard === doc.activeBoard && foreboard === doc.foreboard && backboard === doc.backboard) {
              return
            }
            this.update({ ...doc, activeBoard, foreboard, backboard })
          },
          selectMarker: (slotId, markerId) => {
            this.selectMarker(slotId, markerId)
          },
          deselectMarker: (slotId, markerId) => {
            this.deselectMarker(slotId, markerId)
          },
          switchMarkerView: (slotId, markerId, durationSec) => {
            this.focusMarkerView(slotId, markerId, durationSec)
          },
          switchCamera: (cameraId, presetId, durationSec, easing) => {
            if (presetId) {
              this.flyToCameraPreset(cameraId, presetId, durationSec ?? 1.0, easing)
            } else if (cameraId) {
              this.setActiveCamera(cameraId)
            }
          },
        },
        { cancelled },
      )
    })
  }

  private handleRawEvent = (bytes: Uint8Array) => {
    if (this.disposed) return
    const event = decodeCanvasEvent(bytes)
    if (!event) return
    if (event.type === "plottingDiagnostic") {
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new CustomEvent("dt:plotting-diagnostic", { detail: event }))
      }
      this.onStatus?.({
        ready: Boolean(this.instance),
        backend: this.backend,
        capabilities: this.capabilities,
        assetWarning: this.binaryAssetWarning ?? this.videoAssetWarning,
        ...this.buildAssetProgressStatusFields(),
        plottingDiagnostic: {
          layerId: event.layerId,
          nodeId: event.nodeId,
          code: event.code,
          message: event.message,
        },
      })
    }
    if (event.type === "fxDiagnostic") {
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new CustomEvent("dt:fx-diagnostic", { detail: event }))
      }
      this.onStatus?.({
        ready: Boolean(this.instance),
        backend: this.backend,
        capabilities: this.capabilities,
        assetWarning: this.binaryAssetWarning ?? this.videoAssetWarning,
        ...this.buildAssetProgressStatusFields(),
        fxDiagnostic: {
          ...(event.layerId ? { layerId: event.layerId } : {}),
          ...(event.nodeId ? { nodeId: event.nodeId } : {}),
          code: event.code,
          ...(event.message ? { message: event.message } : {}),
        },
      })
    }
    if (event.type === "assetLoadProgress") {
      this.recomputeAssetProgress()
    }
    if (event.type === "cameraChanged") {
      this.scheduleDynamicGisCameraTileStream(event.position, event.target, event.commit)
    }
    if (event.type === "viewportChanged") {
      this.latestViewport = {
        originX: event.originX,
        originY: event.originY,
        scaleX: event.scaleX,
        scaleY: event.scaleY,
        fitPercent: event.fitPercent,
        zoomPercent: event.zoomPercent,
        zoomIsFit: event.zoomIsFit,
      }
      this.controlOverlay.setViewport(this.latestViewport)
    }
    if (event.type === "widgetInteraction") {
      if (event.kind !== "shallowWaterUpdate") {
        const isPassiveMap2d =
          event.kind === "map2d" &&
          (event.value.includes('"event":"cameraChanged"') ||
            event.value.includes('"event":"drillChanged"'))
        if (
          event.kind !== "layer-mouseenter" &&
          event.kind !== "layer-mouseleave" &&
          !isPassiveMap2d
        ) {
          this.pendingOutsideClickSeq += 1
        }
        if (event.kind === "media") this.mediaRuntime.command(event.layerId, event.value)
        const trigger = pointerInteractionTrigger(event.kind)
        if (trigger === "click") {
          this.clickHandledInBatch.add(event.layerId)
          queueMicrotask(() => {
            this.clickHandledInBatch.delete(event.layerId)
          })
        }
        const clickDetail =
          trigger === "click"
            ? { opaque: this.isLastClickOpaqueForLayer(event.layerId) }
            : undefined
        if (trigger) this.runLayerInteraction(event.layerId, trigger, undefined, clickDetail, true)
        else this.widgetNotice?.(event.kind, event.value)
      }
    }
    if (event.type === "chartElementClicked") {
      this.pendingEmptyClickSeq += 1
      this.pendingOutsideClickSeq += 1
      const clickKey = `${event.seriesIndex}:${event.dataIndex}:${event.category}`
      const prevKey = this.lastChartElementKeyByLayer.get(event.layerId)
      const cancelled = prevKey === clickKey
      const meta = {
        seriesIndex: event.seriesIndex,
        dataIndex: event.dataIndex,
        category: event.category,
      }
      if (cancelled) {
        this.lastChartElementKeyByLayer.delete(event.layerId)
        const layerMetas = this.clickedChartMetasByLayer.get(event.layerId)
        if (layerMetas) {
          layerMetas.delete(event.category)
          if (layerMetas.size === 0) {
            this.clickedChartMetasByLayer.delete(event.layerId)
          }
        }
      } else {
        this.lastChartElementKeyByLayer.set(event.layerId, clickKey)
        const layerMetas = this.clickedChartMetasByLayer.get(event.layerId) ?? new Map()
        layerMetas.delete(event.category)
        layerMetas.set(event.category, meta)
        this.clickedChartMetasByLayer.set(event.layerId, layerMetas)
      }
      const doc = this.pendingInput
      const clickedLayer = doc
        ? [doc.foreboard, doc.activeBoard, doc.backboard]
            .flatMap((b) => b?.scene.cuboids ?? [])
            .find((l) => l.id === event.layerId)
        : undefined
      const rows = Array.isArray(clickedLayer?.chart?.data?.rows)
        ? clickedLayer.chart.data.rows
        : undefined
      const sourceIndices = doc?.linkedByLayer?.get(event.layerId)
      const position = Array.isArray(sourceIndices) ? sourceIndices.indexOf(event.dataIndex) : event.dataIndex
      let rawRow = rows?.[position]
      if (!rawRow && Array.isArray(sourceIndices) && rows) {
        // Flat sunburst inputs become a tree; a clicked descendant is not a top-level row.
        const pending: unknown[] = [...rows]
        const seen = new Set<object>()
        while (pending.length) {
          const item = pending.pop()
          if (!item || typeof item !== "object" || Array.isArray(item)) continue
          if (seen.has(item)) continue
          seen.add(item)
          const candidate = item as Record<string, unknown>
          if (Array.isArray(candidate.__chartSourceIndices) && candidate.__chartSourceIndices.includes(event.dataIndex)) {
            rawRow = candidate
            break
          }
          if (Array.isArray(candidate.children)) pending.push(...candidate.children)
        }
      }
      const row =
        rawRow !== null && typeof rawRow === "object" && !Array.isArray(rawRow)
          ? (rawRow as Record<string, unknown>)
          : undefined
      this.runChartElementHostActions(row ? { ...event, row } : event, cancelled)
    }
    if (event.type === "pointerLockChanged" && typeof document !== "undefined") {
      try {
        if (event.locked) {
          void Promise.resolve(this.canvas.requestPointerLock?.()).catch(() => {})
        } else if (document.pointerLockElement === this.canvas) {
          document.exitPointerLock?.()
        }
      } catch {
        // ignore pointer lock permission errors
      }
    }
    this.dispatchHostEvent(event)
  }

  private loadModule(backend: TwinGraphicsBackend): Promise<TwinWebModule["TwinCanvas"]> {
    return loadBackendModule(backend)
  }

  private cancelPendingCreate(target = this.pendingCreate) {
    if (!target) return
    if (this.pendingCreate === target) {
      this.pendingCreate = undefined
    }
    try {
      target.ctor?.cancel_create?.(target.canvas)
    } catch {
      // ignore cancel_create errors on mock/disposed modules
    }
    target.cancelWait?.()
  }

  private async createWithBackend(
    backend: TwinGraphicsBackend,
    snapshot: Uint8Array,
    pendingCreate?: {
      backend: TwinGraphicsBackend
      canvas: HTMLCanvasElement
      ctor?: TwinWebModule["TwinCanvas"]
      cancelWait?: () => void
    },
  ) {
    const pending = pendingCreate ?? {
      backend,
      canvas: this.canvas,
    }
    this.pendingCreate = pending
    try {
      this.emitLoadStage("downloading")
      const TwinCanvasCtor = await this.loadModule(backend)
      pending.ctor = TwinCanvasCtor
      if (this.disposed || this.pendingCreate !== pending) return undefined
      this.emitLoadStage("building")
      const instance = await TwinCanvasCtor.create(
        pending.canvas,
        snapshot,
        this.handleRawEvent,
      )
      if (this.disposed || this.pendingCreate !== pending) {
        instance.free()
        return undefined
      }
      return instance
    } finally {
      if (this.pendingCreate === pending) {
        this.pendingCreate = undefined
      }
    }
  }

  private async createWithBackendTimeout(
    backend: TwinGraphicsBackend,
    snapshot: Uint8Array,
    timeoutMs: number,
  ): Promise<RawTwinCanvas | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let expired = false
    const pending: {
      backend: TwinGraphicsBackend
      canvas: HTMLCanvasElement
      ctor?: TwinWebModule["TwinCanvas"]
      cancelWait?: () => void
    } = {
      backend,
      canvas: this.canvas,
    }
    const timeoutPromise = new Promise<never>((_, reject) => {
      pending.cancelWait = () => {
        expired = true
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        reject(new Error(`TwinCanvas (${backend}) 初始化已取消`))
      }
      timer = setTimeout(() => {
        timer = undefined
        pending.cancelWait = undefined
        expired = true
        this.cancelPendingCreate(pending)
        reject(new Error(`TwinCanvas (${backend}) 初始化超时`))
      }, timeoutMs)
    })
    const createPromise = this.createWithBackend(backend, snapshot, pending).then(
      (instance) => {
        if (expired || this.disposed) {
          instance?.free()
          return undefined
        }
        return instance
      },
      (error: unknown) => {
        if (expired || this.disposed) return undefined
        throw error
      },
    )
    try {
      return await Promise.race([createPromise, timeoutPromise])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      if (this.pendingCreate === pending) {
        this.pendingCreate = undefined
      }
    }
  }

  private replaceCanvasForFallback(): HTMLCanvasElement {
    const prevCanvas = this.canvas
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return prevCanvas
    }
    const nextCanvas = document.createElement("canvas")
    if (prevCanvas.className) {
      nextCanvas.className = prevCanvas.className
    }
    const ariaLabel = prevCanvas.getAttribute?.("aria-label")
    if (ariaLabel !== null && ariaLabel !== undefined && ariaLabel !== "") {
      nextCanvas.setAttribute?.("aria-label", ariaLabel)
    }
    const role = prevCanvas.getAttribute?.("role")
    if (role !== null && role !== undefined && role !== "") {
      nextCanvas.setAttribute?.("role", role)
    }
    const ariaHidden = prevCanvas.getAttribute?.("aria-hidden")
    if (ariaHidden !== null && ariaHidden !== undefined) {
      nextCanvas.setAttribute?.("aria-hidden", ariaHidden)
    }
    if (nextCanvas.style) {
      if (prevCanvas.style?.cssText) {
        nextCanvas.style.cssText = prevCanvas.style.cssText
      } else if (prevCanvas.style) {
        Object.assign(nextCanvas.style, prevCanvas.style)
      }
    }
    if (typeof prevCanvas.tabIndex === "number") {
      nextCanvas.tabIndex = prevCanvas.tabIndex
    }
    if (typeof prevCanvas.draggable === "boolean") {
      nextCanvas.draggable = prevCanvas.draggable
    }
    if (typeof prevCanvas.width === "number" && prevCanvas.width > 0) {
      nextCanvas.width = prevCanvas.width
    }
    if (typeof prevCanvas.height === "number" && prevCanvas.height > 0) {
      nextCanvas.height = prevCanvas.height
    }
    if (prevCanvas.dataset && nextCanvas.dataset) {
      for (const [key, val] of Object.entries(prevCanvas.dataset)) {
        if (key === "engine" || val === undefined) continue
        nextCanvas.dataset[key] = val
      }
    }
    if (nextCanvas.dataset && "engine" in nextCanvas.dataset) {
      delete nextCanvas.dataset.engine
    }
    nextCanvas.removeAttribute?.("data-engine")
    if (this.initialCanvasId) {
      nextCanvas.id = this.initialCanvasId
    }
    if (typeof prevCanvas.replaceWith === "function") {
      prevCanvas.replaceWith(nextCanvas)
    } else if (prevCanvas.parentNode && typeof prevCanvas.parentNode.replaceChild === "function") {
      prevCanvas.parentNode.replaceChild(nextCanvas, prevCanvas)
    }
    this.canvas = nextCanvas
    this.controlOverlay.setCanvas(nextCanvas)
    this.onCanvasReplaced?.(nextCanvas, prevCanvas)
    return nextCanvas
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas
  }

  getCapabilities(): RuntimeCapabilityReport | undefined {
    return this.capabilities
  }

  /** Reports a boot milestone to the loading UI. No-op once the engine is ready or disposed. */
  private emitLoadStage(stage: TwinLoadStage) {
    if (this.disposed || this.instance) return
    this.onStatus?.({
      ready: false,
      stage,
      ...(this.capabilities ? { capabilities: this.capabilities } : {}),
    })
  }

  private async init(
    initialInput: TwinDocumentInput,
    publishedWire?: CanvasWire,
    preProbedCapabilities?: RuntimeCapabilityReport,
  ) {
    try {
      if (!preProbedCapabilities) this.emitLoadStage("checking")
      const capabilities = preProbedCapabilities ?? (await probeRuntimeCapabilities())
      if (this.disposed) return
      this.capabilities = capabilities
      if (!capabilities.canRender3d) {
        const blockWarn = capabilities.warnings.find((w) => w.code === "no-3d-api")
        this.onStatus?.({
          ready: false,
          error:
            blockWarn?.message ??
            "当前浏览器不支持 WebGPU 或 WebGL2，无法渲染 3D 场景。请开启硬件加速或使用最新版 Chrome / Edge。",
          capabilities,
        })
        return
      }

      const scene = initialInput.activeBoard.scene
      let light3dSettings: TwinLight3dSettings | undefined = scene.sceneSettings?.light3d
      if (!light3dSettings) {
        for (const layer of scene.cuboids ?? []) {
          if (layer.twinScene?.sceneSettings?.light3d) {
            light3dSettings = layer.twinScene.sceneSettings.light3d
            break
          }
        }
      }
      const light3dPolicy = evaluateLight3dPolicy(light3dSettings, capabilities)
      const normalizedInput = normalizeInputLight3d(initialInput, capabilities)
      const initialWire =
        publishedWire && normalizedInput === initialInput
          ? publishedWire
          : serializeCanvasDocument(normalizedInput)
      const forceWebGl2 =
        typeof window !== "undefined" &&
        Boolean(window.location?.search) &&
        new URLSearchParams(window.location.search).get("renderer") === "webgl2"
      const preferWebGpu = capabilities.webgpuAvailable && !forceWebGl2
      let chosen: TwinGraphicsBackend = preferWebGpu ? "webgpu" : "webgl2"
      let instance: RawTwinCanvas | undefined

      try {
        instance =
          chosen === "webgpu"
            ? await this.createWithBackendTimeout("webgpu", initialWire.snapshot, WEBGPU_STARTUP_TIMEOUT_MS)
            : await this.createWithBackend(chosen, initialWire.snapshot)
      } catch (primaryError) {
        if (chosen === "webgpu" && !this.disposed) {
          this.replaceCanvasForFallback()
          chosen = "webgl2"
          instance = await this.createWithBackend("webgl2", initialWire.snapshot)
        } else {
          throw primaryError
        }
      }

      if (!instance || this.disposed) return
      this.instance = instance
      this.backend = chosen
      try {
        instance.set_gpu_score?.(Math.max(0, Math.min(100, Math.round(capabilities.gpuScore))))
      } catch {
        // ignore if WASM module predates set_gpu_score
      }
      if (this.pendingSymbolDict && instance.register_realtime_symbols) {
        const pendingDict = this.pendingSymbolDict
        this.pendingSymbolDict = undefined
        try {
          instance.register_realtime_symbols(pendingDict)
        } catch (err) {
          console.warn("deferred register_realtime_symbols failed", err)
        }
      }
      if (this.canvas.dataset) {
        this.canvas.dataset.engine = chosen
      } else {
        this.canvas.setAttribute?.("data-engine", chosen)
      }
      this.syncGizmoSettings()
      this.sync2dGuides()

      this.suppressInitialAssetStatus = true
      try {
        if (this.pendingInput) {
          this.redraw(this.pendingInput)
        } else {
          this.lastAppliedInput = normalizedInput
        }
      } finally {
        this.suppressInitialAssetStatus = false
      }
      this.map2dPump.start()
      this.onStatus?.({
        ready: true,
        backend: chosen,
        canvas: this.canvas,
        capabilities,
        light3dActive: light3dPolicy.active,
        light3dPromptRequired: light3dPolicy.promptRequired,
        ...this.buildAssetProgressStatusFields(),
      })
    } catch (error) {
      if (!this.disposed) {
        const message =
          error instanceof Error
            ? error.message
            : typeof error === "string"
              ? error
              : "画布渲染引擎初始化失败"
        this.onStatus?.({ ready: false, error: message, capabilities: this.capabilities })
      }
    }
  }

  private applyLive3dPatchBatches(batches: readonly Twin3dLivePatchBatch[]): boolean {
    const inst = this.instance
    if (!inst?.patch_3d_nodes || this.disposed) return false
    for (const batch of batches) {
      const resolvedSlotId = this.resolveDefaultTwinSlotId(batch.slotId)
      const applied = this.packAndSendLivePatches(inst, resolvedSlotId, batch.patches)
      if (applied !== batch.patches.length) {
        return false
      }
    }
    return true
  }

  /**
   * Attempts a zero-serialization partial 3D node update when `input` differs from the last
   * synced document solely in node `position`, `rotationDeg`, `scale`, `visible`, or `opacity`.
   * Returns `false` if a full `update_document` sync is still required.
   */
  tryPatch3dDocument(input: TwinDocumentInput): boolean {
    if (!this.instance?.patch_3d_nodes || this.disposed || !this.lastAppliedInput) return false
    const resolved = this.layerInteractions.apply(input)
    const normalizedInput = normalizeInputLight3d(resolved, this.capabilities)
    const batches = extractTwin3dLivePatches(this.lastAppliedInput, normalizedInput)
    if (batches === null) return false
    if (batches.length > 0 && !this.applyLive3dPatchBatches(batches)) {
      return false
    }
    this.pendingInput = input
    this.pendingWire = undefined
    this.lastAppliedInput = normalizedInput
    return true
  }

  private applyUpdate(input: TwinDocumentInput, savedWire?: CanvasWire) {
    if (!this.instance || this.disposed) return
    const sizedInput = this.applyRuntimeMediaSizes(input)
    // DEF-BOARD-45 & DEF-DATA-11: interpolate {:param}, {param:default}, and {{var}} inside static text & kit text layers across all modes.
    const hasParamToken = (s: string): boolean =>
      s.includes("{:") || s.includes("{{") || /\{[A-Za-z_][\w-]*:[^{}\r\n]*\}/.test(s)
    const paramInterpolatedInput = (() => {
            const params = this.projectParamsRef
            const mapBoard = (b: TwinBoardInput | null | undefined): TwinBoardInput | null | undefined => {
              if (!b?.scene.cuboids) return b
              let changed = false
              const cuboids = b.scene.cuboids.map((layer) => {
                const wc = layer.widgetConfig
                const isTextLike =
                  layer.category === "text" ||
                  Boolean(layer.presetId?.startsWith("text-")) ||
                  typeof (wc as Record<string, unknown> | undefined)?.textKind === "string"
                let nextLayer = layer
                if (wc && isTextLike) {
                  const patch: Record<string, unknown> = {}
                  for (const key of ["title", "subtitle", "value", "unit", "content"] as const) {
                    const val = wc[key]
                    if (typeof val === "string" && hasParamToken(val)) {
                      const nextVal = interpolateParamTemplate(
                        val,
                        { layerId: layer.id ?? "", seriesIndex: 0, dataIndex: 0, category: layer.id ?? "" },
                        params,
                      )
                      if (nextVal !== val) patch[key] = nextVal
                    }
                  }
                  if (Object.keys(patch).length > 0) {
                    changed = true
                    nextLayer = { ...nextLayer, widgetConfig: { ...wc, ...patch } }
                  }
                }
                const kitOpts = nextLayer.kit?.source?.options as Record<string, unknown> | undefined
                if (kitOpts && nextLayer.kit?.source) {
                  const kitPatch: Record<string, unknown> = {}
                  for (const k of ["text", "text-content", "title", "content", "value"] as const) {
                    const v = kitOpts[k]
                    if (typeof v === "string" && hasParamToken(v)) {
                      const nextVal = interpolateParamTemplate(
                        v,
                        { layerId: nextLayer.id ?? "", seriesIndex: 0, dataIndex: 0, category: nextLayer.id ?? "" },
                        params,
                      )
                      if (nextVal !== v) kitPatch[k] = nextVal
                    }
                  }
                  if (Object.keys(kitPatch).length > 0) {
                    changed = true
                    nextLayer = {
                      ...nextLayer,
                      kit: {
                        ...nextLayer.kit,
                        source: {
                          ...nextLayer.kit.source,
                          options: { ...kitOpts, ...kitPatch },
                        },
                      },
                    }
                  }
                }
                return nextLayer
              })
              return changed ? { ...b, scene: { ...b.scene, cuboids } } : b
            }
            const nextActive = mapBoard(sizedInput.activeBoard) ?? sizedInput.activeBoard
            const nextFore = mapBoard(sizedInput.foreboard)
            const nextBack = mapBoard(sizedInput.backboard)
            if (
              nextActive === sizedInput.activeBoard &&
              nextFore === sizedInput.foreboard &&
              nextBack === sizedInput.backboard
            ) {
              return sizedInput
            }
            return {
              ...sizedInput,
              activeBoard: nextActive,
              ...(nextFore !== undefined ? { foreboard: nextFore } : {}),
              ...(nextBack !== undefined ? { backboard: nextBack } : {}),
            }
          })()
    const normalizedInput = normalizeInputLight3d(paramInterpolatedInput, this.capabilities)
    if (!savedWire && this.lastAppliedInput && this.instance.patch_3d_nodes) {
      const batches = extractTwin3dLivePatches(this.lastAppliedInput, normalizedInput)
      if (batches !== null) {
        if (batches.length === 0 || this.applyLive3dPatchBatches(batches)) {
          this.lastAppliedInput = normalizedInput
          return
        }
      }
    }
    const wire =
      savedWire && normalizedInput === input
        ? savedWire
        : serializeCanvasDocument(normalizedInput)
    this.instance.update_document(wire.snapshot)
    this.lastAppliedInput = normalizedInput
    for (const [id, snapshot] of this.controlSnapshots) {
      try { this.instance.update_control(id, snapshot) } catch { this.controlSnapshots.delete(id) }
    }
    const binaryAssetUrls = wire.binaryAssetUrls ?? collectDocumentBinaryAssetUrls(normalizedInput)
    const hints = collectDocumentImageUploadHints(normalizedInput)
    this.lastDocumentHints = hints
    const aliases = collectDocumentGisTemplateAliases(normalizedInput)
    this.reconcileCpuUploadIntents(wire.mediaUrls.keys(), hints)
    this.reconcileCpuUploadIntents(aliases.keys(), hints)
    this.reconcileBinaryAssetIntents(binaryAssetUrls, hints)
    this.syncMedia(
      wire.mediaUrls,
      binaryAssetUrls,
      hints.cpuRequiredKeys,
      hints.straightAlphaKeys,
      hints.cpuReadbackKeys,
    )
    this.syncGisTemplateAliases(aliases, hints.cpuRequiredKeys, hints.straightAlphaKeys)
    this.syncCesiumIonAssets(normalizedInput, hints)
    this.recordCpuUploadIntents(wire.mediaUrls.keys(), hints)
    this.recordCpuUploadIntents(aliases.keys(), hints)
    this.recordBinaryAssetIntents(binaryAssetUrls, hints)
    this.mediaRuntime.sync(collectMediaLayers(normalizedInput), normalizedInput.mode !== "editor")
  }

  private reconcileBinaryAssetIntents(
    binaryAssetUrls: ReadonlyMap<string, string> | undefined,
    hints: Pick<DocumentImageUploadHints, "srgbKeys" | "linearKeys" | "cpuReadbackKeys">,
  ) {
    if (!binaryAssetUrls || binaryAssetUrls.size === 0) return
    for (const [key, url] of binaryAssetUrls) {
      if (!isBinaryTextureImageUrl(key, url)) continue
      if (!this.uploadedBinaryAssets.has(key)) {
        this.uploadedBinaryAssetIntents.delete(key)
        continue
      }
      const prevBits = this.uploadedBinaryAssetIntents.get(key) ?? CPU_INTENT_SRGB
      const neededBits = resolveRequiredCpuIntentMask(key, hints)
      if ((prevBits & neededBits) !== neededBits) {
        this.uploadedBinaryAssets.delete(key)
        this.uploadedBinaryAssetIntents.delete(key)
        this.assetFetchStates.delete(key)
      }
    }
  }

  private recordBinaryAssetIntents(
    binaryAssetUrls: ReadonlyMap<string, string> | undefined,
    hints: Pick<DocumentImageUploadHints, "srgbKeys" | "linearKeys" | "cpuReadbackKeys">,
  ) {
    if (!binaryAssetUrls || binaryAssetUrls.size === 0) return
    for (const [key, url] of binaryAssetUrls) {
      if (!isBinaryTextureImageUrl(key, url)) continue
      if (!this.uploadedBinaryAssets.has(key)) {
        this.uploadedBinaryAssetIntents.delete(key)
        continue
      }
      const neededBits = resolveRequiredCpuIntentMask(key, hints)
      const prevBits = this.uploadedBinaryAssetIntents.get(key)
      if (prevBits === undefined) {
        this.uploadedBinaryAssetIntents.set(key, neededBits)
      } else if ((prevBits & neededBits) !== neededBits) {
        this.uploadedBinaryAssetIntents.set(key, prevBits | neededBits)
      }
    }
  }

  private reconcileCpuUploadIntents(
    keys: Iterable<string>,
    hints: Pick<DocumentImageUploadHints, "srgbKeys" | "linearKeys" | "cpuReadbackKeys">,
  ) {
    for (const key of keys) {
      if (!this.uploadedImages.has(key) || !this.uploadedCpuImages.has(key)) {
        this.uploadedCpuIntents.delete(key)
        continue
      }
      const prevBits = this.uploadedCpuIntents.get(key) ?? CPU_INTENT_SRGB
      const neededBits = resolveRequiredCpuIntentMask(key, hints)
      if ((prevBits & neededBits) !== neededBits) {
        invalidateStaticImageUpload(key, this.uploadedImages, {
          uploadedCpuKeys: this.uploadedCpuImages,
          uploadedModes: this.uploadedImageModes,
        })
        this.uploadedCpuIntents.delete(key)
      }
    }
  }

  private recordCpuUploadIntents(
    keys: Iterable<string>,
    hints: Pick<DocumentImageUploadHints, "srgbKeys" | "linearKeys" | "cpuReadbackKeys">,
  ) {
    for (const key of keys) {
      if (!this.uploadedImages.has(key) || !this.uploadedCpuImages.has(key)) {
        this.uploadedCpuIntents.delete(key)
        continue
      }
      const neededBits = resolveRequiredCpuIntentMask(key, hints)
      const prevBits = this.uploadedCpuIntents.get(key)
      if (prevBits === undefined) {
        this.uploadedCpuIntents.set(key, neededBits)
      } else if ((prevBits & neededBits) !== neededBits) {
        this.uploadedCpuIntents.set(key, prevBits | neededBits)
      }
    }
  }

  private syncGisTemplateAliases(
    aliases: ReadonlyMap<string, string>,
    cpuRequiredKeys?: ReadonlySet<string>,
    straightAlphaKeys?: ReadonlySet<string>,
  ) {
    if (aliases.size === 0) return
    const getSurface = () => (this.disposed ? undefined : this.instance)
    if (!getSurface()) return
    const opts: StaticImageUploadOptions = {
      ...(cpuRequiredKeys ? { cpuRequiredKeys } : {}),
      ...(straightAlphaKeys ? { straightAlphaKeys } : {}),
      uploadedCpuKeys: this.uploadedCpuImages,
      uploadedModes: this.uploadedImageModes,
    }
    for (const [templateKey, concreteUrl] of aliases) {
      uploadStaticImageToSurface(templateKey, concreteUrl, this.uploadedImages, getSurface, opts)
    }
  }

  private syncCesiumIonAssets(input: TwinDocumentInput, hints: DocumentImageUploadHints) {
    const getSurface = () => (this.disposed ? undefined : this.instance)
    if (!getSurface()) return
    const opts: StaticImageUploadOptions = {
      cpuRequiredKeys: hints.cpuRequiredKeys,
      straightAlphaKeys: hints.straightAlphaKeys,
      uploadedCpuKeys: this.uploadedCpuImages,
      uploadedModes: this.uploadedImageModes,
    }
    const scanBoard = (board: TwinBoardInput | null | undefined, depth: number) => {
      if (!board || depth > 4) return
      const worldOrigin = board.scene.sceneSettings?.worldOrigin
      for (const node of board.scene.nodes ?? []) {
        const p = node.props
        if (!p || typeof p !== "object") continue
        if (node.kind !== "gisImagery" && node.kind !== "gisTerrain" && node.kind !== "tiles3d") {
          continue
        }
        const provider = typeof p.provider === "string" ? p.provider.trim().toLowerCase() : ""
        const rawUrl =
          (typeof p.urlTemplate === "string" && p.urlTemplate.trim()) ||
          (typeof p.url === "string" && p.url.trim()) ||
          ""
        const assetId =
          (typeof p.assetId === "string" || typeof p.assetId === "number"
            ? String(p.assetId).trim()
            : "") ||
          (/^ion:\/\/assets\/([^/]+)/i.exec(rawUrl)?.[1] ?? "")
        const accessToken =
          typeof p.accessToken === "string"
            ? p.accessToken.trim()
            : typeof p.token === "string"
              ? p.token.trim()
              : ""
        if ((provider !== "cesiumion" && !rawUrl.startsWith("ion://")) || !assetId || !accessToken) {
          continue
        }
        const cacheKey = `${assetId}:${accessToken}`
        const ionKey = rawUrl || `ion://assets/${assetId}/{z}/{x}/{y}.png`
        if (this.uploadedImages.has(ionKey) || this.uploadedBinaryAssets.has(ionKey)) {
          continue
        }
        let pending = this.cesiumIonEndpointCache.get(cacheKey)
        if (!pending) {
          pending = resolveCesiumIonEndpoint(assetId, accessToken).catch((err) => {
            this.cesiumIonEndpointCache.delete(cacheKey)
            throw err
          })
          this.cesiumIonEndpointCache.set(cacheKey, pending)
        }
        void pending
          .then(({ url, accessToken: epToken }) => {
            if (this.disposed || !getSurface()) return
            const authedUrl =
              epToken && !url.includes("access_token=")
                ? `${url}${url.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(epToken)}`
                : url
            if (node.kind === "tiles3d") {
              syncBinaryAssets(
                new Map([[ionKey, authedUrl]]),
                this.uploadedBinaryAssets,
                getSurface,
              )
              return
            }
            const normalized = normalizeGisImageryTemplate(authedUrl, p)
            const [lon, lat] = resolveGisFocusLonLat(p, worldOrigin)
            const z = node.kind === "gisTerrain" ? 10 : 4
            const [tx, ty] = lonLatToSlippyTile(lon, lat, z)
            const concrete = hasUrlTemplatePlaceholders(normalized)
              ? expandGisTileUrlTemplate(normalized, z, tx, ty)
              : normalized
            const tile0Key = `ion://assets/${assetId}/0/0/0.png`
            const tileOpts: StaticImageUploadOptions =
              node.kind === "gisTerrain"
                ? {
                    ...opts,
                    cpuRequiredKeys: new Set([
                      ...(opts.cpuRequiredKeys ?? []),
                      ionKey,
                      tile0Key,
                    ]),
                  }
                : opts
            uploadStaticImageToSurface(ionKey, concrete, this.uploadedImages, getSurface, tileOpts)
            uploadStaticImageToSurface(
              tile0Key,
              hasUrlTemplatePlaceholders(normalized)
                ? expandGisTileUrlTemplate(normalized, 0, 0, 0)
                : concrete,
              this.uploadedImages,
              getSurface,
              tileOpts,
            )
          })
          .catch(() => {
            // Surface warning only via existing asset error pipeline; ignore transient offline Ion lookups.
          })
      }
      for (const layer of board.scene.cuboids ?? []) {
        const editable = layer as EditableLayer
        if (editable.twinScene) {
          scanBoard(
            {
              id: `${editable.id}-twin`,
              name: editable.name ?? editable.id,
              scene: { ...editable.twinScene, view: "scene" },
              settings: editable.twinScene.settings,
            },
            depth + 1,
          )
        }
      }
    }
    scanBoard(input.activeBoard, 0)
    scanBoard(input.foreboard, 0)
    scanBoard(input.backboard, 0)
  }

  private emitAssetWarningStatus() {
    if (this.disposed) return
    const assetWarning = this.binaryAssetWarning ?? this.videoAssetWarning
    this.onStatus?.({
      ready: Boolean(this.instance),
      backend: this.backend,
      ...(assetWarning ? { assetWarning } : {}),
      ...this.buildAssetProgressStatusFields(),
      capabilities: this.capabilities,
    })
  }

  private syncMedia(
    mediaUrls: ReadonlyMap<string, string>,
    binaryAssetUrls?: ReadonlyMap<string, string>,
    cpuRequiredKeys?: ReadonlySet<string>,
    straightAlphaKeys?: ReadonlySet<string>,
    cpuReadbackKeys?: ReadonlySet<string>,
  ) {
    const getSurface = () => (this.disposed ? undefined : this.instance)
    syncCanvasImages(mediaUrls, this.uploadedImages, getSurface, cpuRequiredKeys, {
      ...(straightAlphaKeys ? { straightAlphaKeys } : {}),
      uploadedCpuKeys: this.uploadedCpuImages,
      uploadedModes: this.uploadedImageModes,
    })
    this.videoTextures.sync(
      mediaUrls,
      getSurface,
      (_url, msg) => {
        if (this.disposed) return
        console.warn(msg)
        this.videoAssetWarning = msg
        this.emitAssetWarningStatus()
      },
      () => {
        if (this.disposed || !this.videoAssetWarning) return
        this.videoAssetWarning = undefined
        this.emitAssetWarningStatus()
      },
      cpuReadbackKeys,
    )
    this.syncAssetBatchKeys(binaryAssetUrls)
    syncBinaryAssets(
      binaryAssetUrls,
      this.uploadedBinaryAssets,
      getSurface,
      (_url, msg) => {
        if (this.disposed) return
        console.error(msg)
        this.binaryAssetWarning = msg
        this.emitAssetWarningStatus()
      },
      () => {
        if (this.disposed) return
        this.binaryAssetWarning = undefined
        this.emitAssetWarningStatus()
      },
      {
        onFetchStart: (key) => {
          this.assetFetchStates.set(key, { state: "fetching", bytesLoaded: 0, bytesTotal: 0 })
          this.recomputeAssetProgress()
        },
        onFetchBytes: (key, loaded, total) => {
          const prev = this.assetFetchStates.get(key)
          if (prev?.state === "registered") return
          this.assetFetchStates.set(key, {
            state: "fetching",
            bytesLoaded: loaded,
            bytesTotal: total,
          })
          this.recomputeAssetProgress()
        },
        onRegistered: (key, finalBytes) => {
          const prev = this.assetFetchStates.get(key)
          const resolvedFinal = nonNegFinite(finalBytes)
          this.assetFetchStates.set(key, {
            state: "registered",
            bytesLoaded: resolvedFinal > 0 ? resolvedFinal : (prev?.bytesLoaded ?? 0),
            bytesTotal: resolvedFinal > 0 ? resolvedFinal : (prev?.bytesTotal ?? 0),
          })
          this.recomputeAssetProgress()
        },
        onFetchFailed: (key) => {
          const prev = this.assetFetchStates.get(key)
          this.assetFetchStates.set(key, {
            state: "fetch_failed",
            bytesLoaded: prev?.bytesLoaded ?? 0,
            bytesTotal: prev?.bytesTotal ?? 0,
          })
          this.recomputeAssetProgress()
        },
      },
    )
  }

  private clearPendingCameraDelayTimers() {
    for (const timer of this.activeCameraDelayTimers) {
      clearTimeout(timer)
      this.activeInteractionDelayTimers.delete(timer)
    }
    this.activeCameraDelayTimers.clear()
  }

  private clearPendingInteractionDelayTimers() {
    this.interactionEpoch += 1
    for (const timer of this.activeInteractionDelayTimers) {
      clearTimeout(timer)
    }
    this.activeInteractionDelayTimers.clear()
    this.activeCameraDelayTimers.clear()
  }

  update(input: TwinDocumentInput, wire?: CanvasWire) {
    if (this.disposed) return
    const boardChanged = Boolean(
      this.pendingInput && this.pendingInput.activeBoard.id !== input.activeBoard.id,
    )
    const returningToEditor = Boolean(
      input.mode === "editor" && this.pendingInput && this.pendingInput.mode !== "editor",
    )
    if (input.mode === "editor" || boardChanged) {
      this.lastChartElementKeyByLayer.clear()
      this.clickedChartMetasByLayer.clear()
    }
    if (returningToEditor || boardChanged) {
      this.clearPendingInteractionDelayTimers()
    }
    this.pendingInput = input
    this.pendingWire = wire
    this.redraw(input)
  }

  private redraw(input: TwinDocumentInput) {
    const resolved = this.layerInteractions.apply(input)
    const controls = this.controlOverlay.update(resolved)
    if (controls.reset) this.controlSnapshots.clear()
    else for (const id of this.controlSnapshots.keys()) if (!controls.ids.has(id)) this.controlSnapshots.delete(id)
    if (this.instance) {
      this.applyUpdate(resolved, resolved === input ? this.pendingWire : undefined)
    }
  }

  private applyLayerInteractionResult(
    input: TwinDocumentInput,
    result: ReturnType<LayerInteractions["run"]>,
    meta?: { fromHostPointerTrigger?: boolean; sourceLayerId?: string },
  ) {
    if (result.changed) this.redraw(input)
    const dispatchWin = (name: string, detail: Record<string, unknown>) => {
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent(name, {
            detail: {
              ...detail,
              ...(meta?.fromHostPointerTrigger ? { fromHostPointerTrigger: true } : {}),
              ...(meta?.sourceLayerId ? { sourceLayerId: meta.sourceLayerId } : {}),
            },
          }),
        )
      }
    }
    for (const effect of result.effects) {
      if (effect.type === "board") {
        if (this.onNavigateBoard) {
          this.onNavigateBoard(effect.id)
        } else {
          dispatchWin("dt:navigate-board", { boardId: effect.id })
        }
      } else if (effect.type === "media") {
        this.mediaRuntime.command(effect.targetId, effect.command)
      } else if (effect.type === "url") {
        if (effect.samePage) window.location.assign(effect.url.href)
        else window.open(effect.url.href, "_blank", "noopener,noreferrer")
      } else if (effect.type === "selectMarker") {
        this.selectMarker(effect.slotId, effect.markerId)
      } else if (effect.type === "deselectMarker") {
        this.deselectMarker(effect.slotId, effect.markerId)
      } else if (effect.type === "switchMarkerView") {
        this.focusMarkerView(effect.slotId, effect.markerId, effect.durationSec)
      } else if (effect.type === "switchCamera") {
        if (effect.presetId) {
          this.flyToCameraPreset(
            effect.cameraId,
            effect.presetId,
            effect.durationSec ?? 1.0,
            effect.easing,
          )
        } else if (effect.cameraId) {
          this.setActiveCamera(effect.cameraId)
        }
      } else if (effect.type === "focusObjectView") {
        this.focusMarkerView(effect.slotId, effect.nodeId, effect.durationSec ?? 0.8)
        dispatchWin("dt:focus-object-view", {
          slotId: effect.slotId,
          nodeId: effect.nodeId,
          ...(effect.durationSec !== undefined ? { durationSec: effect.durationSec } : {}),
        })
      } else if (effect.type === "switchNodeState") {
        this.switchNodeState(effect.slotId, effect.nodeId, effect.stateName)
        dispatchWin("dt:switch-state", {
          stateId: effect.stateName,
          targetId: effect.nodeId || effect.slotId,
        })
      } else if (effect.type === "controlPopup") {
        dispatchWin("dt:control-popup", { targetId: effect.targetId, payload: effect.payload })
      } else if (effect.type === "updateParam") {
        dispatchWin("dt:update-param", { key: effect.key, value: effect.value })
      } else if (effect.type === "twin3dFx") {
        dispatchWin("dt:twin-3d-fx", {
          action: effect.action,
          slotId: effect.slotId,
          nodeId: effect.nodeId,
          payload: effect.payload,
        })
      } else if (effect.type === "noop") {
        dispatchWin("dt:noop-payload", {
          payloadJson: JSON.stringify(effect.event),
          event: effect.event,
          sourceId: effect.sourceId,
        })
      } else if (effect.type === "emitEvent") {
        dispatchWin("dt:dev-event", {
          eventName: effect.eventName,
          payload: effect.payload,
          layerId: effect.targetId,
          ...(effect.implicitSelf ? { implicitSelf: true } : {}),
        })
      } else if (effect.type === "refreshData") {
        dispatchWin("dt:refresh-data", { targetId: effect.targetId })
      } else if (effect.type === "fullscreen") {
        if (typeof document !== "undefined") {
          const mode = effect.mode.trim().toLowerCase()
          if (mode === "exit" && document.fullscreenElement) {
            void document.exitFullscreen?.()
          } else if (mode === "enter" && !document.fullscreenElement) {
            void document.documentElement.requestFullscreen?.()
          } else if (document.fullscreenElement) {
            void document.exitFullscreen?.()
          } else {
            void document.documentElement.requestFullscreen?.()
          }
        }
      } else if (effect.type === "controlCarousel") {
        dispatchWin("dt:control-carousel", {
          ...(effect.targetId ? { targetId: effect.targetId } : {}),
          payload: effect.payload,
        })
      } else if (effect.type === "guestLogout") {
        dispatchWin("dt:guest-logout", {})
      } else if (effect.type === "payloadWrite") {
        dispatchWin("dt:payload-write", { sourceId: effect.key, payload: effect.value })
      } else if (effect.type === "clearPayload") {
        dispatchWin("dt:clear-payload", { sourceId: effect.key })
      } else if (effect.type === "runScript") {
        dispatchWin("dt:run-script", { targetId: effect.targetId, payload: effect.payload })
      } else if (effect.type === "controlCustom") {
        dispatchWin("dt:control-custom", {
          targetId: effect.targetId,
          command: effect.command,
          payload: effect.payload,
        })
      }
    }
  }

  private runLayerInteraction(
    layerId: string,
    trigger: string,
    testRule?: InteractionRule,
    detail?: Record<string, unknown>,
    fromHostPointerTrigger = false,
  ) {
    const input = this.pendingInput
    if (!input || this.disposed || input.mode === "editor") return
    const resultMeta = { fromHostPointerTrigger, sourceLayerId: layerId }
    const isCameraRule = (rule: InteractionRule) =>
      rule.action === VIEW_ACTION ||
      rule.action === "camera-preset-flyto" ||
      rule.action === "switch-camera" ||
      rule.action === "fly-to"
    const board = [input.foreboard, input.activeBoard, input.backboard].find((item) =>
      item?.scene.cuboids?.some((layer) => layer.id === layerId),
    )
    const source = board?.scene.cuboids?.find((layer) => layer.id === layerId)
    const explicitEvent =
      detail && detail.event && typeof detail.event === "object"
        ? (detail.event as ChartElementEventPayload)
        : undefined
    const ctx = {
      event: explicitEvent ?? {
        layerId,
        seriesIndex: 0,
        dataIndex: 0,
        category: source?.name ?? layerId,
      },
      projectParams: this.projectParamsRef,
      detail,
    }
    if (testRule) {
      if (isCameraRule(testRule) && (testRule.delayMs ?? 0) <= 0) {
        this.clearPendingCameraDelayTimers()
      }
      this.applyLayerInteractionResult(
        input,
        this.layerInteractions.run(input, layerId, trigger, testRule, ctx),
        resultMeta,
      )
      return
    }
    const matched = Array.isArray(source?.interactions)
      ? source.interactions.filter(
          (rule) =>
            rule?.enabled === true &&
            ruleMatchesMediaTrigger(rule, trigger, detail) &&
            !(trigger === "click" && Boolean(source.chart) && rule.chartClickObject === "element"),
        )
      : []
    if (!matched.length) return
    const needsScheduling = matched.some(
      (rule) => rule.order === "sequential" || (rule.delayMs ?? 0) > 0,
    )
    if (!needsScheduling) {
      if (matched.some((rule) => isCameraRule(rule))) {
        this.clearPendingCameraDelayTimers()
      }
      this.applyLayerInteractionResult(
        input,
        this.layerInteractions.run(input, layerId, trigger, undefined, ctx),
        resultMeta,
      )
      return
    }
    const capturedEpoch = this.interactionEpoch
    const executeWithDelay = (rule: InteractionRule): void | Promise<void> => {
      if (this.disposed || capturedEpoch !== this.interactionEpoch) return undefined
      const delayMs = rule.delayMs ?? 0
      const camRule = isCameraRule(rule)
      if (camRule && delayMs <= 0) {
        this.clearPendingCameraDelayTimers()
      }
      const runOne = () => {
        const currentInput = this.pendingInput
        if (this.disposed || !currentInput || currentInput.mode === "editor") return
        if (capturedEpoch !== this.interactionEpoch) return
        this.applyLayerInteractionResult(
          currentInput,
          this.layerInteractions.run(currentInput, layerId, trigger, rule, ctx),
          resultMeta,
        )
      }
      if (delayMs > 0) {
        return new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            this.activeInteractionDelayTimers.delete(timer)
            this.activeCameraDelayTimers.delete(timer)
            runOne()
            resolve()
          }, delayMs)
          this.activeInteractionDelayTimers.add(timer)
          if (camRule) this.activeCameraDelayTimers.add(timer)
        })
      }
      runOne()
      return undefined
    }
    void executeInteractionRulesWithOrder(matched, executeWithDelay, { honorDelayMs: false })
  }

  setProjectParams(params: Record<string, string>) {
    const prev = this.projectParamsRef
    const prevKeys = Object.keys(prev)
    const nextKeys = Object.keys(params)
    const changed =
      prevKeys.length !== nextKeys.length || nextKeys.some((k) => prev[k] !== params[k])
    this.projectParamsRef = params
    if (changed) {
      this.pendingWire = undefined
      if (this.pendingInput) {
        this.redraw(this.pendingInput)
      }
    }
  }

  testLayerInteraction(layerId: string, rule: InteractionRule) {
    this.runLayerInteraction(layerId, rule.trigger, rule)
  }

  updateControl(id: string, snapshot: Uint8Array) {
    if (this.disposed) return
    this.controlSnapshots.set(id, snapshot.slice())
    if (this.instance) {
      try { this.instance.update_control(id, snapshot) } catch (error) { console.error("控件更新失败", error) }
    }
  }

  reloadChart(id: string) {
    if (this.disposed) return
    this.instance?.reload_chart?.(id)
  }

  reloadMedia(id: string): boolean {
    if (this.disposed) return false
    return this.mediaRuntime.reload(id)
  }

  /**
   * 判断最近一次画布点击在指定图片图层上是否命中非透明像素（用于「排除空白区域」）。
   * 非图片图层或坐标缺失时默认返回 true。
   */
  isLastClickOpaqueForLayer(layerId: string): boolean {
    const clickPos = this.lastClickPos ?? this.downPos
    const activeDoc = this.lastAppliedInput ?? this.pendingInput
    if (!clickPos || !activeDoc) return true
    const hitBoard = [
      activeDoc.foreboard,
      activeDoc.activeBoard,
      activeDoc.backboard,
    ].find((item) => item?.scene.cuboids?.some((layer) => layer.id === layerId))
    const hitLayer = hitBoard?.scene.cuboids?.find((layer) => layer.id === layerId)
    if (!hitBoard || hitLayer?.media?.kind !== "image") return true
    let viewport = this.latestViewport
    let layerRect = viewport
      ? computeWidgetViewportRect(hitBoard, hitLayer, viewport)
      : undefined
    if (!layerRect) {
      const rect = this.canvas.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        const settings = hitBoard.settings ?? hitBoard.scene.settings
        const bwPx = Math.max(1, settings?.widthPx ?? boardWidth * boardPixelsPerUnit)
        const bhPx = Math.max(1, settings?.heightPx ?? boardHeight * boardPixelsPerUnit)
        const mode = settings?.displayMode ?? "contain"
        let scaleX = 1
        let scaleY = 1
        let originX = 0
        let originY = 0
        if (mode === "stretch") {
          scaleX = Math.max(0.01, rect.width / bwPx)
          scaleY = Math.max(0.01, rect.height / bhPx)
        } else if (mode === "cover") {
          const s = Math.max(0.01, Math.max(rect.width / bwPx, rect.height / bhPx))
          scaleX = s
          scaleY = s
          originX = (rect.width - bwPx * s) / 2
          originY = (rect.height - bhPx * s) / 2
        } else if (mode === "original") {
          originX = (rect.width - bwPx) / 2
          originY = (rect.height - bhPx) / 2
        } else {
          const s = Math.max(0.01, Math.min(rect.width / bwPx, rect.height / bhPx))
          scaleX = s
          scaleY = s
          originX = (rect.width - bwPx * s) / 2
          originY = (rect.height - bhPx * s) / 2
        }
        viewport = {
          originX,
          originY,
          scaleX,
          scaleY,
          fitPercent: scaleX * 100,
          zoomPercent: scaleX * 100,
          zoomIsFit: true,
        }
        layerRect = computeWidgetViewportRect(hitBoard, hitLayer, viewport)
      }
    }
    if (!layerRect || layerRect.width <= 0 || layerRect.height <= 0) return true
    const cx = layerRect.left + layerRect.width / 2
    const cy = layerRect.top + layerRect.height / 2
    const [drawW, drawH] = foreshortenMediaRectSize(
      layerRect.width,
      layerRect.height,
      hitLayer.rotateX ?? 0,
      hitLayer.rotateY ?? 0,
    )
    const rad = -((hitLayer.rotation ?? 0) * Math.PI) / 180
    const rx = clickPos[0] - cx
    const ry = clickPos[1] - cy
    const dx = rad !== 0 ? rx * Math.cos(rad) - ry * Math.sin(rad) : rx
    const dy = rad !== 0 ? rx * Math.sin(rad) + ry * Math.cos(rad) : ry
    const u = (dx + drawW / 2) / drawW
    const v = (dy + drawH / 2) / drawH
    if (u < 0 || u > 1 || v < 0 || v > 1) return false
    const sx = Math.max(0.01, viewport?.scaleX ?? 1)
    const sy = Math.max(0.01, viewport?.scaleY ?? 1)
    return this.mediaRuntime.isImageOpaqueAt(
      layerId,
      u,
      v,
      drawW / Math.max(1, drawH),
      [drawW / sx, drawH / sy],
    )
  }

  updateKit(id: string, snapshot: Uint8Array) {
    if (this.disposed) return
    if (this.instance) {
      try { this.instance.update_kit?.(id, snapshot) } catch (error) { console.error("套件更新失败", error) }
    }
  }

  controlChanged(id: string, kind: string, value: string | number | boolean | string[]) {
    if (this.disposed) return
    this.pendingOutsideClickSeq += 1
    this.dispatchHostEvent({ type: "widgetInteraction", layerId: id, kind,
      value: Array.isArray(value) ? value.join("、") : String(value) })
  }

  chartElementClicked(event: {
    layerId: string
    seriesIndex: number
    dataIndex: number
    category: string
    numericValue?: number
  }) {
    if (this.disposed) return
    this.pendingOutsideClickSeq += 1
    this.dispatchHostEvent({ type: "chartElementClicked", ...event })
  }

  pointerDown(x: number, y: number, button: number, shift: boolean, ctrl: boolean, space: boolean) {
    this.downPos = button === 0 ? [x, y] : undefined
    this.lastClickPos = undefined
    if (button === 0 && typeof document !== "undefined") {
      const scene3d = this.pendingInput?.activeBoard?.scene
      if (scene3d?.view === "scene") {
        const cams = scene3d.cameras ?? []
        const mainId = scene3d.sceneSettings?.mainCameraId
        const activeCam = (mainId ? cams.find((c) => c.id === mainId) : undefined) ?? cams[0]
        if (
          (activeCam?.kind === "fps" || activeCam?.kind === "walk") &&
          activeCam.collision?.lockPointer
        ) {
          try {
            void Promise.resolve(this.canvas.requestPointerLock?.()).catch(() => {})
          } catch {
            // ignore pointer lock errors in headless/restricted contexts
          }
        }
      }
    }
    this.instance?.pointer_down(x, y, button, shift, ctrl, space)
  }

  pointerMove(x: number, y: number, shift: boolean, space: boolean) {
    this.instance?.pointer_move(x, y, shift, space)
  }

  pointerMoveDelta(dx: number, dy: number) {
    this.instance?.pointer_move_delta?.(dx, dy)
  }

  pointerUp(x: number, y: number, commit = true) {
    const downPos = this.downPos
    this.downPos = undefined
    this.lastClickPos = commit && downPos ? [x, y] : undefined
    const seqBefore = ++this.pendingEmptyClickSeq
    const outsideSeqBefore = ++this.pendingOutsideClickSeq
    this.instance?.pointer_up(x, y, commit)
    const isShortClick =
      commit &&
      !this.disposed &&
      this.pendingInput?.mode !== "editor" &&
      Boolean(downPos) &&
      Math.hypot(x - downPos![0], y - downPos![1]) <= 4
    const shouldCheckChartCancel =
      isShortClick &&
      (this.lastChartElementKeyByLayer.size > 0 || this.clickedChartMetasByLayer.size > 0)
    const activeDoc = this.lastAppliedInput ?? this.pendingInput
    const hitInteractive2dLayer =
      isShortClick &&
      hasInteractive2dLayerAtPoint(
        activeDoc,
        this.latestViewport,
        this.canvas.getBoundingClientRect?.(),
        x,
        y,
      )
    const shouldCheckOutsidePopup =
      isShortClick && this.hasOpenOutsideClosablePopup() && !hitInteractive2dLayer
    if (shouldCheckChartCancel || shouldCheckOutsidePopup) {
      const seq = seqBefore
      const outsideSeq = outsideSeqBefore
      const flushEmptyClick = () => {
        if (this.disposed) return
        if (
          shouldCheckChartCancel &&
          this.pendingEmptyClickSeq === seq &&
          this.clickedChartMetasByLayer.size > 0
        ) {
          const pendingPayloads: Array<{
            layerId: string
            seriesIndex: number
            dataIndex: number
            category: string
            categories: string[]
          }> = []
          for (const [layerId, metaMap] of this.clickedChartMetasByLayer.entries()) {
            const metas = [...metaMap.values()]
            if (metas.length === 0) continue
            const primary = metas[metas.length - 1]!
            const categories = metas.map((m) => m.category)
            pendingPayloads.push({
              layerId,
              seriesIndex: primary.seriesIndex,
              dataIndex: primary.dataIndex,
              category: primary.category,
              categories,
            })
          }
          this.lastChartElementKeyByLayer.clear()
          this.clickedChartMetasByLayer.clear()
          for (const payload of pendingPayloads) {
            this.runChartElementHostActions(payload, true)
            this.dispatchHostEvent({
              type: "chartElementClickCancelled",
              layerId: payload.layerId,
              seriesIndex: payload.seriesIndex,
              dataIndex: payload.dataIndex,
              category: payload.category,
              categories: payload.categories,
            })
          }
        }
        if (shouldCheckOutsidePopup && this.pendingOutsideClickSeq === outsideSeq) {
          this.dispatchHostEvent({ type: "canvasOutsideClick" })
        }
      }
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(flushEmptyClick)
        })
      } else {
        setTimeout(flushEmptyClick, 32)
      }
    }
  }

  pointerLeave() {
    this.instance?.pointer_leave()
  }

  wheel(x: number, y: number, dx: number, dy: number, ctrl: boolean, shift: boolean) {
    this.instance?.wheel(x, y, dx, dy, ctrl, shift)
  }

  keyDown(code: string, ctrl: boolean, shift: boolean, alt: boolean) {
    this.instance?.key_down?.(code, ctrl, shift, alt)
  }

  keyUp(code: string) {
    this.instance?.key_up?.(code)
  }

  setPointerLock(locked: boolean) {
    this.instance?.set_pointer_lock?.(locked)
  }

  setActiveCamera(cameraId: string) {
    try {
      this.instance?.set_active_camera?.(cameraId)
    } catch (err) {
      console.warn("set_active_camera failed", err)
    }
  }

  flyToCameraPreset(
    cameraId: string,
    presetId: string,
    durationSec: number,
    easing?: string,
  ) {
    if (easing && typeof this.instance?.fly_to_camera_preset_eased === "function") {
      this.instance.fly_to_camera_preset_eased(cameraId, presetId, durationSec, easing)
      return
    }
    this.instance?.fly_to_camera_preset?.(cameraId, presetId, durationSec)
  }

  startWalkPatrol(cameraId: string, loopPatrol = true) {
    if (!this.instance || this.disposed) return
    try {
      const raw = this.instance as RawTwinCanvas & {
        startWalkPatrol?: (cameraId: string, loopPatrol: boolean) => void
        start_walk_patrol?: (cameraId: string, loopPatrol: boolean) => void
      }
      if (typeof raw.startWalkPatrol === "function") {
        raw.startWalkPatrol(cameraId, loopPatrol)
      } else {
        raw.start_walk_patrol?.(cameraId, loopPatrol)
      }
    } catch (err) {
      console.warn("startWalkPatrol failed", err)
    }
  }

  setCesiumCameraPose(
    posX: number,
    posY: number,
    posZ: number,
    targetX: number,
    targetY: number,
    targetZ: number,
  ) {
    this.instance?.set_cesium_camera_pose?.(posX, posY, posZ, targetX, targetY, targetZ)
  }

  private resolveDefaultTwinSlotId(preferredSlotId?: string): string {
    const trimmed = (preferredSlotId ?? "").trim()
    if (trimmed) return trimmed
    const activeScene = this.pendingInput?.activeBoard?.scene
    if (activeScene?.view === "scene") return ""
    const embedded = (activeScene?.cuboids ?? []).find((l) => !l.hidden && Boolean(l.twinScene))
    return embedded?.id ?? ""
  }

  selectMarker(slotId: string, markerId: string): boolean {
    if (!this.instance?.select_marker || this.disposed) return false
    try {
      this.instance.select_marker(this.resolveDefaultTwinSlotId(slotId), markerId)
      return true
    } catch (err) {
      console.warn("select_marker failed", err)
      return false
    }
  }

  deselectMarker(slotId = "", markerId = ""): boolean {
    if (!this.instance?.deselect_marker || this.disposed) return false
    try {
      this.instance.deselect_marker(this.resolveDefaultTwinSlotId(slotId), markerId)
      return true
    } catch (err) {
      console.warn("deselect_marker failed", err)
      return false
    }
  }

  select3dNodes(slotId: string, nodeIds: readonly string[]): boolean {
    const inst = this.instance
    if (!inst?.select_3d_nodes || this.disposed) return false
    try {
      inst.select_3d_nodes(this.resolveDefaultTwinSlotId(slotId), nodeIds.join(","))
      return true
    } catch (err) {
      console.warn("select_3d_nodes failed", err)
      return false
    }
  }

  private packAndSendLivePatches(
    inst: RawTwinCanvas,
    resolvedSlotId: string,
    patches: readonly Twin3dNodeLivePatch[],
  ): number {
    if (!inst.patch_3d_nodes || patches.length === 0) return 0
    const count = patches.length
    const nodeIds = Array.from({ length: count }, () => "")
    const flags = new Uint32Array(count)
    const values = new Float32Array(count * 10)
    for (let i = 0; i < count; i++) {
      const p = patches[i]
      nodeIds[i] = p.nodeId
      let flag = 0
      const base = i * 10
      if (p.position) {
        flag |= NODE_PATCH_POSITION
        values[base] = p.position[0]
        values[base + 1] = p.position[1]
        values[base + 2] = p.position[2]
      }
      if (p.rotationDeg) {
        flag |= NODE_PATCH_ROTATION_DEG
        values[base + 3] = p.rotationDeg[0]
        values[base + 4] = p.rotationDeg[1]
        values[base + 5] = p.rotationDeg[2]
      }
      if (p.scale) {
        flag |= NODE_PATCH_SCALE
        values[base + 6] = p.scale[0]
        values[base + 7] = p.scale[1]
        values[base + 8] = p.scale[2]
      }
      if (p.visible !== undefined) {
        flag |= NODE_PATCH_VISIBLE
        if (p.visible) flag |= NODE_PATCH_VISIBLE_VALUE
      }
      if (p.opacity !== undefined) {
        flag |= NODE_PATCH_OPACITY
        values[base + 9] = p.opacity
      }
      flags[i] = flag
    }
    try {
      return inst.patch_3d_nodes(resolvedSlotId, nodeIds, flags, values)
    } catch (err) {
      console.warn("patch_3d_nodes failed", err)
      return 0
    }
  }

  patch3dNodes(slotId: string, patches: readonly Twin3dNodeLivePatch[]): number {
    const inst = this.instance
    if (!inst?.patch_3d_nodes || this.disposed || patches.length === 0) return 0
    const applied = this.packAndSendLivePatches(inst, this.resolveDefaultTwinSlotId(slotId), patches)
    if (applied > 0) {
      this.lastAppliedInput = undefined
    }
    return applied
  }

  /** Publish-only fast lane: no-op when WASM was built without `publish-realtime`. */
  registerRealtimeSymbols(dtdfBytes: Uint8Array): number {
    if (this.disposed) return 0
    const inst = this.instance
    if (!inst) {
      // Buffer dictionaries that arrive before Bevy WASM finishes initializing.
      this.pendingSymbolDict = new Uint8Array(dtdfBytes)
      return 0
    }
    if (!inst.register_realtime_symbols) return 0
    try {
      return inst.register_realtime_symbols(dtdfBytes)
    } catch (err) {
      console.warn("register_realtime_symbols failed", err)
      return 0
    }
  }

  /** Publish-only zero-copy 3D telemetry lane: no-op when WASM lacks `publish-realtime`. */
  applyRealtimeTelemetry(dtdfBytes: Uint8Array): number {
    const inst = this.instance
    if (!inst?.apply_realtime_telemetry || this.disposed) return 0
    try {
      return inst.apply_realtime_telemetry(dtdfBytes)
    } catch (err) {
      console.warn("apply_realtime_telemetry failed", err)
      return 0
    }
  }

  /** Publish-only WASM transport availability check (always false in editor WASM builds). */
  hasRealtimeTransport(): boolean {
    return Boolean(!this.disposed && this.instance?.connect_realtime)
  }

  /** Publish-only WASM transport passthrough (`web-transport-wasm` + `tokio-tungstenite-wasm`). */
  connectRealtime(
    configJson: string,
    onFrame?: (dtdfBytes: Uint8Array) => void,
    onStatus?: (state: string, transport: string, detail: string) => void,
  ): boolean {
    const inst = this.instance
    if (!inst?.connect_realtime || this.disposed) return false
    try {
      inst.connect_realtime(configJson, onFrame, onStatus)
      return true
    } catch (err) {
      console.warn("connect_realtime failed", err)
      return false
    }
  }

  /** Publish-only WASM transport disconnect passthrough. */
  disconnectRealtime(): void {
    const inst = this.instance
    if (!inst?.disconnect_realtime) return
    try {
      inst.disconnect_realtime()
    } catch (err) {
      console.warn("disconnect_realtime failed", err)
    }
  }

  /** Publish-only WASM dynamic subscribe update passthrough. */
  sendRealtimeSubscribe(subscribeJson: string): boolean {
    const inst = this.instance
    if (!inst?.send_realtime_subscribe || this.disposed) return false
    try {
      inst.send_realtime_subscribe(subscribeJson)
      return true
    } catch (err) {
      console.warn("send_realtime_subscribe failed", err)
      return false
    }
  }

  /** Publish-only WASM ControlActionRequest (`"refresh"` / `"writeback"`) passthrough. */
  sendRealtimeControlAction(
    requestId: string,
    action: string,
    sourceId?: string,
    targetId?: string,
    payloadJson?: string,
  ): boolean {
    const inst = this.instance
    if (!inst?.send_realtime_control_action || this.disposed) return false
    try {
      inst.send_realtime_control_action(requestId, action, sourceId, targetId, payloadJson)
      return true
    } catch (err) {
      console.warn("send_realtime_control_action failed", err)
      return false
    }
  }

  /** Publish-only WASM RemoteRoomFrame passthrough. */
  sendRealtimeRemoteRoom(roomId: string, role: string, payloadJson: string): boolean {
    const inst = this.instance
    if (!inst?.send_realtime_remote_room || this.disposed) return false
    try {
      inst.send_realtime_remote_room(roomId, role, payloadJson)
      return true
    } catch (err) {
      console.warn("send_realtime_remote_room failed", err)
      return false
    }
  }

  /** Publish-only WASM realtime diagnostic counters: [symbolNodes, framesApplied, posesApplied, datagramsRx]. */
  getRealtimeStats(): number[] | null {
    const inst = this.instance
    if (!inst?.realtime_stats || this.disposed) return null
    try {
      return Array.from(inst.realtime_stats())
    } catch {
      return null
    }
  }

  focusMarkerView(slotId: string, markerId: string, durationSec = 0.6): boolean {
    if (!this.instance?.focus_marker_view || this.disposed) return false
    try {
      const dur = Number.isFinite(durationSec) && durationSec >= 0 ? durationSec : 0.6
      this.instance.focus_marker_view(this.resolveDefaultTwinSlotId(slotId), markerId, dur)
      return true
    } catch (err) {
      console.warn("focus_marker_view failed", err)
      return false
    }
  }

  switchNodeState(slotId: string, nodeId: string, stateName: string): boolean {
    if (!this.instance?.switch_node_state || this.disposed) return false
    try {
      this.instance.switch_node_state(this.resolveDefaultTwinSlotId(slotId), nodeId, stateName)
      return true
    } catch (err) {
      console.warn("switch_node_state failed", err)
      return false
    }
  }

  /**
   * Encodes active 3D scene node snapshots directly in Rust WASM into a flat binary `DTLB` v1
   * `TickBatch` buffer ready for zero-copy Transferable dispatch to the Wasmoon Lua 5.4 Worker.
   */
  snapshotLuaTickBatch(
    slotId: string,
    tickSeq: number,
    dtSec: number,
    elapsedSec: number,
  ): Uint8Array | null {
    if (!this.instance?.snapshot_lua_tick_batch || this.disposed) return null
    try {
      return this.instance.snapshot_lua_tick_batch(
        this.resolveDefaultTwinSlotId(slotId),
        BigInt(Math.max(0, Math.trunc(tickSeq))),
        dtSec,
        elapsedSec,
      )
    } catch (err) {
      console.warn("snapshot_lua_tick_batch failed", err)
      return null
    }
  }

  /**
   * Applies a flat binary `DTLB` v1 `CommandBatch` produced by the Wasmoon Lua 5.4 Web Worker
   * directly into Bevy `TwinSurfaceState` via the O(K) zero-rebuild fast path.
   *
   * Returns `null` when the loaded WASM build does not export `apply_lua_command_batch` so
   * callers can fall back cleanly to typed `patch3dNodes` / `switchNodeState` / `select3dNodes`.
   */
  applyLuaCommandBatch(bytes: Uint8Array): number | null {
    if (this.disposed || !this.instance?.apply_lua_command_batch) {
      return null
    }
    if (bytes.byteLength === 0) {
      return 0
    }
    try {
      const applied = this.instance.apply_lua_command_batch(bytes)
      if (applied > 0) {
        this.lastAppliedInput = undefined
      }
      return applied
    } catch (err) {
      console.warn("apply_lua_command_batch failed", err)
      return null
    }
  }

  /** Attaches a dedicated Wasmoon Lua 5.4 Web Worker directly to the Bevy WASM canvas bridge. */
  attachLuaWorker(worker: Worker): boolean {
    if (!this.instance?.attach_lua_worker || this.disposed) return false
    try {
      this.instance.attach_lua_worker(worker)
      return true
    } catch (err) {
      console.warn("attach_lua_worker failed", err)
      return false
    }
  }

  /** Detaches any Wasmoon Lua 5.4 Web Worker bound via `attachLuaWorker`. */
  detachLuaWorker(): void {
    if (!this.instance?.detach_lua_worker || this.disposed) return
    try {
      this.instance.detach_lua_worker()
    } catch (err) {
      console.warn("detach_lua_worker failed", err)
    }
  }

  getIframeElement(layerId: string): HTMLIFrameElement | null {
    return this.controlOverlay.getIframeElement(layerId)
  }

  callLayerEcharts(layerId: string, method: string, args: unknown[]): void {
    this.controlOverlay.callLayerEcharts(layerId, method, args)
  }

  disposeLayerEcharts(layerId: string): void {
    this.controlOverlay.disposeLayerEcharts(layerId)
  }

  clearLayerEcharts(): void {
    this.controlOverlay.clearLayerEcharts()
  }

  /** Forwards a raw `DTLB` v1 `ScriptInput` binary frame to the Worker attached via `attachLuaWorker`. */
  sendLuaInputBatch(bytes: Uint8Array): boolean {
    if (!this.instance?.send_lua_input_batch || this.disposed || bytes.byteLength === 0) {
      return false
    }
    try {
      this.instance.send_lua_input_batch(bytes)
      return true
    } catch (err) {
      console.warn("send_lua_input_batch failed", err)
      return false
    }
  }

  /** Extracts Lua 5.4 scripts from the active scene in Rust WASM and ships them to the attached Worker. */
  syncLuaScriptsFromScene(slotId = ""): number {
    if (!this.instance?.sync_lua_scripts_from_scene || this.disposed) return 0
    try {
      return this.instance.sync_lua_scripts_from_scene(this.resolveDefaultTwinSlotId(slotId))
    } catch (err) {
      console.warn("sync_lua_scripts_from_scene failed", err)
      return 0
    }
  }

  /** Snapshots live 3D nodes in Rust WASM and dispatches a zero-copy `TickBatch` to the attached Worker. */
  dispatchLuaTickToWorker(
    slotId: string,
    tickSeq: number,
    dtSec: number,
    elapsedSec: number,
  ): number {
    if (!this.instance?.dispatch_lua_tick_to_worker || this.disposed) return 0
    try {
      return this.instance.dispatch_lua_tick_to_worker(
        this.resolveDefaultTwinSlotId(slotId),
        BigInt(Math.max(0, Math.trunc(tickSeq))),
        dtSec,
        elapsedSec,
      )
    } catch (err) {
      console.warn("dispatch_lua_tick_to_worker failed", err)
      return 0
    }
  }

  async pickInteractionTarget(x: number, y: number, layersOnly = false): Promise<string | undefined> {
    if (!this.instance || this.disposed) return
    return this.instance.pick_interaction_target?.(x, y, layersOnly)
  }

  pick3dNodeAt(x: number, y: number, includeNonSelectable = false): string | null {
    if (!this.instance?.pick_3d_node_at || this.disposed) return null
    try {
      return this.instance.pick_3d_node_at(x, y, includeNonSelectable) ?? null
    } catch (err) {
      console.warn("pick_3d_node_at failed", err)
      return null
    }
  }

  pick3dTerrainPoint(
    x: number,
    y: number,
    includeHoles = false,
  ): [number, number, number] | null {
    if (!this.instance?.pick_3d_terrain_point || this.disposed) return null
    try {
      const hit = this.instance.pick_3d_terrain_point(x, y, includeHoles)
      if (!hit || hit.length < 3) return null
      const wx = Number(hit[0])
      const wy = Number(hit[1])
      const wz = Number(hit[2])
      if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return null
      return [wx, wy, wz]
    } catch (err) {
      console.warn("pick_3d_terrain_point failed", err)
      return null
    }
  }

  sample3dTerrainHeights(
    xzPairs: Float32Array | readonly number[],
    includeHoles = false,
  ): Float32Array | null {
    if (!this.instance?.sample_3d_terrain_heights || this.disposed || xzPairs.length < 2) {
      return null
    }
    try {
      const input = xzPairs instanceof Float32Array ? xzPairs : Float32Array.from(xzPairs)
      const res = this.instance.sample_3d_terrain_heights(input, includeHoles)
      if (!res || res.length === 0) return null
      return res instanceof Float32Array ? res : Float32Array.from(res)
    } catch (err) {
      console.warn("sample_3d_terrain_heights failed", err)
      return null
    }
  }

  sample3dTerrainSurfacePoints(
    xzPairs: Float32Array | readonly number[],
    normalBias = 0.22,
    includeHoles = false,
  ): Float32Array | null {
    if (this.disposed || xzPairs.length < 2) {
      return null
    }
    const input = xzPairs instanceof Float32Array ? xzPairs : Float32Array.from(xzPairs)
    if (this.instance?.sample_3d_terrain_surface_points) {
      try {
        const res = this.instance.sample_3d_terrain_surface_points(input, normalBias, includeHoles)
        if (res && res.length > 0) {
          return res instanceof Float32Array ? res : Float32Array.from(res)
        }
      } catch (err) {
        console.warn("sample_3d_terrain_surface_points failed", err)
      }
    }
    // Finite-difference normal fallback when running against an older WASM build or mock host
    const count = Math.floor(input.length / 2)
    const eps = 0.35
    const fdInput = new Float32Array(count * 10)
    for (let i = 0; i < count; i += 1) {
      const wx = input[i * 2]!
      const wz = input[i * 2 + 1]!
      const b = i * 10
      fdInput[b] = wx
      fdInput[b + 1] = wz
      fdInput[b + 2] = wx - eps
      fdInput[b + 3] = wz
      fdInput[b + 4] = wx + eps
      fdInput[b + 5] = wz
      fdInput[b + 6] = wx
      fdInput[b + 7] = wz - eps
      fdInput[b + 8] = wx
      fdInput[b + 9] = wz + eps
    }
    const heights = this.sample3dTerrainHeights(fdInput, includeHoles)
    if (!heights || heights.length < count * 5) return null
    const bias = Math.max(0, Math.min(10, Number.isFinite(normalBias) ? normalBias : 0.22))
    const out = new Float32Array(count * 4)
    for (let i = 0; i < count; i += 1) {
      const h0 = heights[i * 5]!
      if (!Number.isFinite(h0)) {
        out[i * 4] = Number.NaN
        out[i * 4 + 1] = Number.NaN
        out[i * 4 + 2] = Number.NaN
        out[i * 4 + 3] = Number.NaN
        continue
      }
      const wx = input[i * 2]!
      const wz = input[i * 2 + 1]!
      const hl = heights[i * 5 + 1]!
      const hr = heights[i * 5 + 2]!
      const hd = heights[i * 5 + 3]!
      const hu = heights[i * 5 + 4]!
      const dhDx =
        Number.isFinite(hl) && Number.isFinite(hr)
          ? (hr - hl) / (2 * eps)
          : Number.isFinite(hr)
            ? (hr - h0) / eps
            : Number.isFinite(hl)
              ? (h0 - hl) / eps
              : 0
      const dhDz =
        Number.isFinite(hd) && Number.isFinite(hu)
          ? (hu - hd) / (2 * eps)
          : Number.isFinite(hu)
            ? (hu - h0) / eps
            : Number.isFinite(hd)
              ? (h0 - hd) / eps
              : 0
      const len = Math.hypot(dhDx, 1, dhDz) || 1
      const nx = -dhDx / len
      const ny = 1 / len
      const nz = -dhDz / len
      out[i * 4] = wx + nx * bias
      out[i * 4 + 1] = h0 + ny * bias
      out[i * 4 + 2] = wz + nz * bias
      out[i * 4 + 3] = h0
    }
    return out
  }

  getTerrainColliderRevision(): number | null {
    if (!this.instance?.terrain_collider_revision || this.disposed) return null
    try {
      const rev = this.instance.terrain_collider_revision()
      return Number.isFinite(rev) ? rev : null
    } catch {
      return null
    }
  }

  setZoom(fit: boolean, percent: number) {
    this.instance?.set_zoom(fit, percent)
  }

  centerViewport() {
    this.instance?.center_viewport()
  }

  private syncGizmoSettings() {
    if (!this.instance) return
    const code =
      this.gizmoMode === "orbit"
        ? 0
        : this.gizmoMode === "rotate"
          ? 2
          : this.gizmoMode === "scale"
            ? 3
            : 1
    this.instance.set_gizmo_mode?.(code)
    this.instance.set_gizmo_space?.(this.gizmoSpace === "local")
    this.instance.set_gizmo_snap?.(this.gizmoSnap)
  }

  setGizmoMode(mode: GizmoMode) {
    this.gizmoMode = mode
    this.syncGizmoSettings()
  }

  setGizmoSpace(space: GizmoSpace) {
    this.gizmoSpace = space
    this.syncGizmoSettings()
  }

  setGizmoSnap(enabled: boolean) {
    this.gizmoSnap = enabled
    this.syncGizmoSettings()
  }

  private sync2dGuides() {
    if (!this.instance) return
    this.instance.set_2d_guides?.(
      this.guides2dState.visible,
      new Float32Array(this.guides2dState.vertical),
      new Float32Array(this.guides2dState.horizontal),
    )
    this.guides2dSyncedFor = this.instance
  }

  set2dGuides(visible: boolean, vertical: number[], horizontal: number[]) {
    const prev = this.guides2dState
    const unchanged =
      prev.visible === visible &&
      prev.vertical.length === vertical.length &&
      prev.horizontal.length === horizontal.length &&
      prev.vertical.every((v, i) => v === vertical[i]) &&
      prev.horizontal.every((h, i) => h === horizontal[i])
    if (unchanged && this.guides2dSyncedFor === this.instance) return
    this.guides2dState = {
      visible,
      vertical: vertical.slice(),
      horizontal: horizontal.slice(),
    }
    this.sync2dGuides()
  }

  supportsNative2dGuides(): boolean {
    return typeof this.instance?.set_2d_guides === "function"
  }

  frameSelected() {
    this.instance?.frame_selected?.()
  }

  setCameraView(preset: CameraViewPreset) {
    const map: Record<CameraViewPreset, number> = {
      perspective: 0,
      right: 1,
      left: 2,
      top: 3,
      bottom: 4,
      front: 5,
      back: 6,
    }
    this.instance?.set_camera_view?.(map[preset])
  }

  triggerTransition(prevBoard: TwinBoardInput, animation: string, durationSec: number, previousWire?: CanvasWire) {
    if (!this.instance || this.disposed) return
    const prev = previousWire ?? encodeBoardStackWire(prevBoard)
    this.instance.trigger_board_transition(
      prev.snapshot,
      mapCarouselAnimation(animation),
      durationSec
    )
    const hints = collectDocumentImageUploadHints({
      activeBoard: prevBoard,
      foreboard: this.lastAppliedInput?.foreboard,
      backboard: this.lastAppliedInput?.backboard,
      extraBoards: this.lastAppliedInput ? [this.lastAppliedInput.activeBoard] : undefined,
    })
    this.reconcileCpuUploadIntents(prev.mediaUrls.keys(), hints)
    this.reconcileBinaryAssetIntents(prev.binaryAssetUrls, hints)
    this.syncMedia(
      prev.mediaUrls,
      prev.binaryAssetUrls,
      hints.cpuRequiredKeys,
      hints.straightAlphaKeys,
      hints.cpuReadbackKeys,
    )
    this.recordCpuUploadIntents(prev.mediaUrls.keys(), hints)
    this.recordBinaryAssetIntents(prev.binaryAssetUrls, hints)
  }

  captureDataUrl(mimeType = "image/webp", quality = 0.85): string | undefined {
    try {
      const url = this.canvas.toDataURL(mimeType, quality)
      return url.startsWith("data:") ? url : undefined
    } catch {
      return undefined
    }
  }

  /**
   * 组件封面截屏：整画布 toDataURL 后按图层视口矩形裁剪（WebGPU 画布不能直接 drawImage，
   * 须经 Image 中转异步裁剪）。找不到图层或视口时返回 undefined。
   */
  async captureWidgetDataUrl(layerId: string): Promise<string | undefined> {
    const full = this.captureDataUrl("image/png")
    const input = this.pendingInput
    const metrics = this.getLatestViewport()
    if (!full) return undefined
    // 引擎尚未发出 ViewportChanged（首帧前/后台节流）：回退整画封面
    if (!input || !metrics) return this.captureDataUrl("image/webp", 0.85)
    let foundBoard: TwinBoardInput | undefined
    let layer: NonNullable<TwinBoardInput["scene"]["cuboids"]>[number] | undefined
    for (const board of [input.activeBoard, input.foreboard, input.backboard]) {
      if (!board) continue
      const match = (board.scene.cuboids ?? []).find((item) => item.id === layerId)
      if (match) {
        foundBoard = board
        layer = match
        break
      }
    }
    if (!foundBoard || !layer) return this.captureDataUrl("image/webp", 0.85)
    const rect = computeWidgetViewportRect(foundBoard, layer, metrics)
    const cssWidth = this.canvas.clientWidth || this.canvas.width
    const cssHeight = this.canvas.clientHeight || this.canvas.height
    return new Promise((resolve) => {
      const img = new Image()
      img.onload = () => {
        const crop = clampWidgetCropBounds(
          rect,
          img.naturalWidth || img.width,
          img.naturalHeight || img.height,
          cssWidth,
          cssHeight,
        )
        const t = document.createElement("canvas")
        t.width = crop.destWidth
        t.height = crop.destHeight
        const ctx = t.getContext("2d")
        if (!ctx) return resolve(undefined)
        ctx.drawImage(
          img,
          crop.sx,
          crop.sy,
          crop.sw,
          crop.sh,
          0,
          0,
          crop.destWidth,
          crop.destHeight,
        )
        resolve(t.toDataURL("image/webp", 0.85))
      }
      img.onerror = () => resolve(undefined)
      img.src = full
    })
  }

  getLatestViewport(): ViewportMetrics | undefined {
    return this.latestViewport
  }

  getBackend(): TwinGraphicsBackend | undefined {
    return this.backend
  }

  getDocumentInput(): TwinDocumentInput | undefined {
    return this.pendingInput
  }

  private scheduleDynamicGisCameraTileStream(
    position: readonly number[],
    target: readonly number[],
    commit: boolean,
  ) {
    if (this.disposed || !this.pendingInput || !this.instance) return
    const flush = () => {
      this.gisCameraStreamTimer = undefined
      if (this.disposed || !this.pendingInput || !this.instance) return
      this.lastGisCameraStreamMs = Date.now()
      const docHints = this.lastDocumentHints ?? collectDocumentImageUploadHints(this.pendingInput)
      const {
        tiles: dynamicTiles,
        cpuRequiredKeys,
        straightAlphaKeys,
        cpuReadbackKeys,
      } = collectDynamicGisCameraTilesWithCpuHints(
        this.pendingInput,
        position,
        target,
        docHints,
      )
      if (dynamicTiles.size === 0) return
      const tileIntentHints: Pick<
        DocumentImageUploadHints,
        "srgbKeys" | "linearKeys" | "cpuReadbackKeys"
      > = {
        srgbKeys: new Set([...docHints.srgbKeys, ...dynamicTiles.keys()]),
        linearKeys: docHints.linearKeys,
        cpuReadbackKeys,
      }
      this.reconcileCpuUploadIntents(dynamicTiles.keys(), tileIntentHints)
      const uploadOpts: StaticImageUploadOptions = {
        ...(cpuRequiredKeys.size > 0 ? { cpuRequiredKeys } : {}),
        ...(straightAlphaKeys.size > 0 ? { straightAlphaKeys } : {}),
        uploadedCpuKeys: this.uploadedCpuImages,
        uploadedModes: this.uploadedImageModes,
      }
      let hasNewOrUpgradedTile = false
      for (const [key, url] of dynamicTiles) {
        if (needsStaticImageUpload(key, url, this.uploadedImages, uploadOpts, this.instance)) {
          hasNewOrUpgradedTile = true
          break
        }
      }
      if (!hasNewOrUpgradedTile) return
      syncCanvasImages(
        dynamicTiles,
        this.uploadedImages,
        () => (this.disposed ? undefined : this.instance),
        cpuRequiredKeys.size > 0 ? cpuRequiredKeys : undefined,
        {
          ...(straightAlphaKeys.size > 0 ? { straightAlphaKeys } : {}),
          uploadedCpuKeys: this.uploadedCpuImages,
          uploadedModes: this.uploadedImageModes,
        },
      )
      this.recordCpuUploadIntents(dynamicTiles.keys(), tileIntentHints)
    }
    const elapsed = Date.now() - this.lastGisCameraStreamMs
    if (commit || elapsed >= 140) {
      if (this.gisCameraStreamTimer !== undefined) {
        clearTimeout(this.gisCameraStreamTimer)
        this.gisCameraStreamTimer = undefined
      }
      flush()
    } else if (this.gisCameraStreamTimer === undefined) {
      this.gisCameraStreamTimer = setTimeout(flush, 140 - elapsed)
    }
  }

  map2dFlyTo(layerId: string, lon: number, lat: number, zoom: number, durationMs = 500) {
    this.instance?.map2d_fly_to?.(layerId, lon, lat, zoom, durationMs)
  }

  map2dDrillTo(layerId: string, adcode: string, name: string) {
    this.instance?.map2d_drill_to?.(layerId, adcode, name)
  }

  map2dDrillBack(layerId: string): boolean {
    return this.instance?.map2d_drill_back?.(layerId) ?? false
  }

  map2dGetCameraJson(layerId: string): string {
    return this.instance?.map2d_get_camera_json?.(layerId) ?? "{}"
  }

  map2dPan(layerId: string, dx: number, dy: number) {
    this.instance?.map2d_pan?.(layerId, dx, dy)
  }

  map2dZoom(layerId: string, zoomDelta: number) {
    this.instance?.map2d_zoom?.(layerId, zoomDelta)
  }

  map2dSetEditingLayer(layerId: string) {
    this.instance?.map2d_set_editing_layer?.(layerId)
  }

  map2dUnproject(
    layerId: string,
    localX: number,
    localY: number,
    width: number,
    height: number,
  ): [number, number] | null {
    const raw = this.instance?.map2d_unproject?.(layerId, localX, localY, width, height)
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as unknown
      if (
        Array.isArray(parsed) &&
        parsed.length >= 2 &&
        typeof parsed[0] === "number" &&
        typeof parsed[1] === "number" &&
        Number.isFinite(parsed[0]) &&
        Number.isFinite(parsed[1])
      ) {
        return [parsed[0], parsed[1]]
      }
    } catch {
      return null
    }
    return null
  }

  dispose() {
    this.disposed = true
    this.clearPendingInteractionDelayTimers()
    if (this.gisCameraStreamTimer !== undefined) {
      clearTimeout(this.gisCameraStreamTimer)
      this.gisCameraStreamTimer = undefined
    }
    this.cancelPendingCreate()
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("pointerlockchange", this.onPointerLockChange)
    }
    this.eventListeners.clear()
    this.controlOverlay.dispose()
    this.mediaRuntime.dispose()
    this.map2dPump.dispose()
    this.videoTextures.dispose()
    this.controlSnapshots.clear()
    this.uploadedCpuIntents.clear()
    this.uploadedBinaryAssetIntents.clear()
    this.uploadedBinaryAssets.clear()
    this.assetFetchStates.clear()
    this.activeAssetBatchKeys = []
    this.latestAssetProgress = undefined
    this.resolveAllAssetReadyWaiters(false)
    this.lastDocumentHints = undefined
    this.pendingSymbolDict = undefined
    this.pendingInput = undefined
    this.pendingWire = undefined
    this.lastAppliedInput = undefined
    if (this.instance) {
      try {
        this.instance.disconnect_realtime?.()
      } catch {
        // ignore disconnect errors during teardown
      }
      this.instance.free()
      this.instance = undefined
    }
  }
}

export function computeWidgetViewportRect(
  board: TwinBoardInput,
  layer: Pick<Cuboid, "center" | "size">,
  metrics: ViewportMetrics,
): { left: number; top: number; width: number; height: number } {
  const settings = board.settings ?? board.scene.settings
  const boardW = Math.max(1, settings?.widthPx ?? 1920)
  const boardH = Math.max(1, settings?.heightPx ?? 1080)
  const sx = boardW / boardWidth
  const sy = boardH / boardHeight
  const [bx, , bz] = layer.center
  const [w, , h] = layer.size
  return {
    left: metrics.originX + (bx - w / 2 + boardWidth / 2) * sx * metrics.scaleX,
    top: metrics.originY + (bz - h / 2 + boardHeight / 2) * sy * metrics.scaleY,
    width: Math.max(4, Math.round(w * sx * metrics.scaleX)),
    height: Math.max(4, Math.round(h * sy * metrics.scaleY)),
  }
}

export function clampWidgetCropBounds(
  rect: { left: number; top: number; width: number; height: number },
  imgWidth: number,
  imgHeight: number,
  cssWidth = imgWidth,
  cssHeight = imgHeight,
): { sx: number; sy: number; sw: number; sh: number; destWidth: number; destHeight: number } {
  const safeImgW = Math.max(1, Math.round(imgWidth))
  const safeImgH = Math.max(1, Math.round(imgHeight))
  const dprX = cssWidth > 0 ? safeImgW / cssWidth : 1
  const dprY = cssHeight > 0 ? safeImgH / cssHeight : 1
  const rawLeft = Math.round(rect.left * dprX)
  const rawTop = Math.round(rect.top * dprY)
  const rawRight = Math.round((rect.left + rect.width) * dprX)
  const rawBottom = Math.round((rect.top + rect.height) * dprY)
  const sx = Math.max(0, Math.min(safeImgW - 1, rawLeft))
  const sy = Math.max(0, Math.min(safeImgH - 1, rawTop))
  const ex = Math.max(sx + 1, Math.min(safeImgW, rawRight))
  const ey = Math.max(sy + 1, Math.min(safeImgH, rawBottom))
  const sw = ex - sx
  const sh = ey - sy
  return {
    sx,
    sy,
    sw,
    sh,
    destWidth: Math.max(1, Math.round(sw / Math.max(1e-4, dprX))),
    destHeight: Math.max(1, Math.round(sh / Math.max(1e-4, dprY))),
  }
}
